#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { inflateSync } from 'node:zlib';
import { checkDrift, engineInfo, indexFile, isFile, requireNode20, resolveRuntime } from './runtime.mjs';

const print = value => console.log(JSON.stringify(value, null, 2));
const usage = [
  'node scripts/run-render-audit.mjs doctor [--chrome-path <file>] [--format json]',
  'node scripts/run-render-audit.mjs render --psd <file> --out <dir> [--preview <jpg>] [--widths 750,790]',
  '    [--embed-images] [--skip-slice] [--chrome-path <file>]',
  'node scripts/run-render-audit.mjs drift-check [--format md|json]',
  '所有子命令均可加 --repo <已构建的主仓目录>。',
].join('\n');
const string = { type: 'string' }, bool = { type: 'boolean' };
const options = {
  doctor: { 'chrome-path': string, format: string },
  render: { psd: string, out: string, preview: string, widths: string,
    'chrome-path': string, 'embed-images': bool, 'skip-slice': bool },
  'drift-check': { format: string },
};
const browserHelp = '请安装本机 Chrome、Edge 或 Chromium，或用 --chrome-path 指定浏览器可执行文件。仅做静态验收时可用 render --skip-slice。';

function parseWidths(value = '750,790') {
  const tokens = value.split(',').map(x => x.trim());
  if (tokens.some(x => !['750', '790'].includes(x))) throw new Error('--widths 仅支持 750、790 或 750,790。');
  return [...new Set(tokens.map(Number))];
}

// The renderer emits non-interlaced 8-bit RGBA, with filter byte 0 per row.
// Decode those bytes and compare every channel, rather than just checking the PNG signature.
function checkPng(engine, dir) {
  const pixels = Buffer.from([0, 47, 128, 255, 222, 1, 0, 128, 250, 90, 3, 0, 99, 130, 167, 255]);
  const file = path.join(dir, '像素往返.png');
  fs.writeFileSync(file, engine.encodePng(2, 2, pixels));
  const png = fs.readFileSync(file);
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]], [2, 2, 8, 6]);
  const parts = [];
  for (let pos = 8; pos < png.length;) {
    const end = pos + 8 + png.readUInt32BE(pos);
    assert.equal(engine.crc32(png.subarray(pos + 4, end)), png.readUInt32BE(end));
    if (png.toString('ascii', pos + 4, pos + 8) === 'IDAT') parts.push(png.subarray(pos + 8, end));
    pos = end + 4;
  }
  const rows = inflateSync(Buffer.concat(parts));
  assert.deepEqual(rows, Buffer.concat([Buffer.of(0), pixels.subarray(0, 8), Buffer.of(0), pixels.subarray(8)]));
}

async function doctor(ctx, flags) {
  const info = { ok: false, mode: ctx.mode, node: process.version, engines: engineInfo(ctx),
    bundleManifest: ctx.bundleManifest, checks: {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'createall-中文 自检-'));
  try {
    const engine = await import(pathToFileURL(ctx.entry).href);
    const parser = await import(pathToFileURL(indexFile(ctx.parser)).href);
    for (const fn of ['runSinglePsdRenderAudit', 'psdInspectionToTemplateIR', 'encodePng', 'resolveBrowserExecutablePath']) {
      assert.equal(typeof engine[fn], 'function', '缺少引擎导出 ' + fn);
    }
    const real = fs.realpathSync;
    assert.equal(real(engine.getRendererRulesDir()), real(path.join(ctx.renderer, 'rules')));
    assert.equal(real(parser.getTemplateParserRulesDir()), real(path.join(ctx.parser, 'rules')));
    if (ctx.mode === 'STANDALONE_BUNDLE') {
      const fromRenderer = createRequire(indexFile(ctx.renderer));
      assert.equal(real(fromRenderer.resolve('@createall-studio/template-parser')), real(indexFile(ctx.parser)));
      const drift = checkDrift(ctx);
      assert.ok(drift.ok, drift.issues.join(' / '));
    }
    info.checks.separateRules = true;
    checkPng(engine, dir);
    info.checks.pngRoundTrip = true;
    const { writePsdBuffer } = createRequire(indexFile(ctx.parser))('ag-psd');
    const imageData = { width: 64, height: 72, data: new Uint8ClampedArray(64 * 72 * 4).fill(255) };
    const psdPath = path.join(dir, '临时样本.psd');
    fs.writeFileSync(psdPath, writePsdBuffer({ width: 64, height: 72, imageData, children: [{ id: 1, name: '背景', imageData }] }));
    const ir = engine.psdInspectionToTemplateIR(await parser.inspectPsdFile(psdPath));
    assert.equal(ir.status, 'READY');
    const review = await engine.runSinglePsdRenderAudit({ psdPath, outDir: path.join(dir, '验收结果'),
      widths: [750], skipSlice: true, embedImages: true });
    assert.equal(review.status, 'READY');
    assert.ok(isFile(review.reportPath) && isFile(review.manifestPath));
    info.checks.chinesePath = true;
    info.checks.staticRender = true;
    try { info.browserPath = await engine.resolveBrowserExecutablePath(flags['chrome-path']); }
    catch (error) { throw new Error(browserHelp + ' ' + error.message); }
    info.checks.browserExecutable = true;
    info.webSocket = typeof globalThis.WebSocket === 'function' ? 'native' : 'bundled-loopback';
    info.ok = true;
  } catch (error) {
    info.error = error.message;
    process.exitCode = 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  info.status = info.ok ? 'PASS' : 'FAIL';
  print(info);
  if (flags.format !== 'json') console.log('CreateAll Render Audit 环境自检 (' + info.status + ')');
}

async function render(ctx, flags) {
  if (!flags.psd || !flags.out) throw new Error('render 需要 --psd <file> 和 --out <dir>。');
  const psdPath = path.resolve(flags.psd), outDir = path.resolve(flags.out);
  if (!isFile(psdPath)) throw new Error('找不到 PSD 文件 ' + psdPath);
  const previewPath = flags.preview && path.resolve(flags.preview);
  if (previewPath && !isFile(previewPath)) throw new Error('找不到预览图 ' + previewPath);
  const widths = parseWidths(flags.widths);
  const engine = await import(pathToFileURL(ctx.entry).href);
  if (!flags['skip-slice'] && typeof globalThis.WebSocket !== 'function') {
    globalThis.WebSocket = (await import('./local-websocket.mjs')).LocalWebSocket;
  }
  const runtimeMeta = { mode: ctx.mode, engineVersion: engineInfo(ctx).renderer.version,
    bundleVersion: ctx.mode === 'STANDALONE_BUNDLE' ? ctx.bundleManifest?.bundleVersion : undefined };
  // Let the renderer inspect the actual header before attempting to start Chrome (in particular for PSB).
  const result = await engine.runSinglePsdRenderAudit({ psdPath, outDir, previewPath, widths,
    embedImages: flags['embed-images'], skipSlice: flags['skip-slice'], chromePath: flags['chrome-path'], runtimeMeta });
  const { renders, reportPath: htmlPath, manifestPath, status, specialFormatReason, sliceStatus } = result;
  const slotCounts = {}, byWidth = {};
  for (const { width, textCount, imageSlotCount, decorationCount, protectedScreenCount, screenCount,
    fallbackScreens, ...audit } of renders) {
    slotCounts[width] = { textCount, imageSlotCount, decorationCount, protectedScreenCount, screenCount, fallbackScreens };
    byWidth[width] = audit;
  }
  print({ mode: ctx.mode, htmlPath, manifestPath, status, specialFormatReason, widths: renders.map(r => r.width),
    slotCounts, sliceAudit: { status: sliceStatus, byWidth } });
  if (status === 'SPECIAL_FORMAT') {
    console.log('格式已拦截，未生成分层或切片。请查看 ' + htmlPath);
    process.exitCode = 2;
  } else {
    console.log((sliceStatus === 'SKIPPED' ? '已跳过切图测量。' : '') + '请用 Chrome 或 Edge 打开验收页，逐宽度打卡并导出整改单。');
  }
}

function driftCheck(ctx, format) {
  const report = checkDrift(ctx);
  if (format === 'json') print(report);
  else {
    console.log('# 渲染规则核对 · ' + (report.ok ? 'PASS' : 'FAIL') + ' · ' + ctx.mode);
    if (report.scope === 'BUNDLE_ONLY') {
      console.log('仅核对独立包内容，未连接主仓。版本 ' + (ctx.bundleManifest?.bundleVersion ?? '未知') +
        '，打包时间 ' + (ctx.bundleManifest?.builtAt ?? '未知'));
      if (ctx.bundleManifest) {
        console.log('- 清单中的 renderer 入口 SHA-256 ' + ctx.bundleManifest.templateRendererIndexSha256);
        console.log('- 清单中的 parser 入口 SHA-256 ' + ctx.bundleManifest.templateParserIndexSha256);
      }
    }
    console.log('策略 v' + report.schemaVersion + ' · ' + report.updatedAt + ' · 已比较 ' + report.compared +
      ' 项 · 差异或缺件 ' + report.issues.length);
    for (const [name, item] of Object.entries(report.engines)) {
      console.log('- template-' + name + ' v' + item.version + ' · dist/index.js 修改时间 ' + item.indexModifiedAt +
        ' · SHA-256 ' + item.indexSha256);
    }
    for (const [name, hash] of Object.entries(report.rules)) console.log('- ' + name + ' ' + (hash ? '✓' : '缺失'));
    for (const issue of report.issues) console.log('- ' + issue);
    for (const item of report.fields.filter(f => !f.match)) {
      console.log('- ' + item.field + ' · 镜像 ' + JSON.stringify(item.mirror) + ' · 引擎 ' + JSON.stringify(item.source));
    }
  }
  if (!report.ok) process.exitCode = 1;
}

async function main() {
  requireNode20();
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || args.includes('--help')) { console.log(usage); return; }
  if (!Object.hasOwn(options, cmd)) throw new Error('未知命令。\n' + usage);
  const { values: flags } = parseArgs({ args, options: { ...options[cmd], repo: string } });
  for (const [key, value] of Object.entries(flags)) {
    if (typeof value === 'string' && !value.trim()) throw new Error('--' + key + ' 不能为空。');
  }
  if (flags.format && !(cmd === 'doctor' ? ['json'] : ['md', 'json']).includes(flags.format)) {
    throw new Error('不支持该 --format。\n' + usage);
  }
  const ctx = resolveRuntime(flags.repo);
  if (cmd === 'doctor') return doctor(ctx, flags);
  if (cmd === 'render') return render(ctx, flags);
  driftCheck(ctx, flags.format);
}

main().catch(error => {
  console.error('[createall-render-audit] ' + error.message);
  if (/Chrome executable missing|No local Chrome/.test(error.message)) console.error(browserHelp);
  if (/Chrome startup failed|Chrome CDP/.test(error.message)) {
    console.error('本次浏览器测量未完成。请检查本机浏览器的启动权限，或明确加 --skip-slice 仅做静态验收。');
  }
  process.exitCode = 1;
});
