#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  cropRgba,
  decodePngToRgba,
  downscaleRgbaIfNeeded,
  encodeRgbaToPng,
  normalizePixelDataToRgba8,
} from './png-codec.mjs';
import { buildVisualReviewHtml } from './render-html.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SKILL_ROOT = path.resolve(__dirname, '..');
const SKILL_POLICY_PATH = path.join(SKILL_ROOT, 'policy', 'vision-audit-policy.json');
const VENDOR_DIR = path.join(SKILL_ROOT, 'vendor');
const VENDOR_MANIFEST_PATH = path.join(VENDOR_DIR, 'bundle-manifest.json');

function parseArgs(argv) {
  const cmd = argv[0];
  const flags = {};
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return { cmd, flags };
}

function isValidCreateAllRepo(candidateDir) {
  if (!candidateDir) return false;
  return fs.existsSync(path.join(candidateDir, 'packages', 'template-parser', 'dist', 'index.js'));
}

function findRepoUpwards(startDir, maxLevels = 6) {
  let cur = path.resolve(startDir);
  for (let i = 0; i < maxLevels; i += 1) {
    if (isValidCreateAllRepo(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function hasStandaloneVendor() {
  return (
    fs.existsSync(path.join(VENDOR_DIR, 'template-parser', 'index.js')) &&
    fs.existsSync(path.join(VENDOR_DIR, 'node_modules', 'ag-psd', 'dist', 'index.js'))
  );
}

/**
 * Dual-mode engine discovery:
 *  1. --standalone forces bundled vendor engine (great for testing external bundle locally);
 *  2. --repo / CREATEALL_REPO env / upward cwd search -> DEV_LINKED (live link to createall-studio);
 *  3. Bundled vendor/ inside skill directory -> STANDALONE_BUNDLE (Mac/Windows zero-repo mode);
 *  4. Policy repoDefaultPath (only if present on current machine) -> DEV_LINKED.
 */
function resolveRuntimeContext(flags) {
  const basePolicy = JSON.parse(fs.readFileSync(SKILL_POLICY_PATH, 'utf8'));
  const bundleManifest = fs.existsSync(VENDOR_MANIFEST_PATH)
    ? JSON.parse(fs.readFileSync(VENDOR_MANIFEST_PATH, 'utf8'))
    : null;

  if (flags.standalone) {
    if (!hasStandaloneVendor()) {
      throw new Error(`未在 ${VENDOR_DIR} 找到独立引擎包，请先运行 pack-standalone.mjs 打包。`);
    }
    return {
      mode: 'STANDALONE_BUNDLE',
      repoRoot: null,
      vendorDir: VENDOR_DIR,
      bundleManifest,
      policy: basePolicy,
      policySourceLabel: 'STANDALONE_POLICY',
      policySourcePath: SKILL_POLICY_PATH,
    };
  }

  let repoRoot = null;
  if (flags.repo) {
    const explicit = path.resolve(String(flags.repo));
    if (!isValidCreateAllRepo(explicit)) {
      throw new Error(`--repo 指定的路径缺少 packages/template-parser/dist/index.js：${explicit}`);
    }
    repoRoot = explicit;
  } else if (process.env.CREATEALL_REPO && isValidCreateAllRepo(path.resolve(process.env.CREATEALL_REPO))) {
    repoRoot = path.resolve(process.env.CREATEALL_REPO);
  } else {
    repoRoot = findRepoUpwards(process.cwd());
  }

  if (!repoRoot && hasStandaloneVendor()) {
    return {
      mode: 'STANDALONE_BUNDLE',
      repoRoot: null,
      vendorDir: VENDOR_DIR,
      bundleManifest,
      policy: basePolicy,
      policySourceLabel: 'STANDALONE_POLICY',
      policySourcePath: SKILL_POLICY_PATH,
    };
  }

  if (!repoRoot && basePolicy.repoDefaultPath && isValidCreateAllRepo(basePolicy.repoDefaultPath)) {
    repoRoot = path.resolve(basePolicy.repoDefaultPath);
  }

  if (repoRoot) {
    const inRepoPolicyPath = path.join(
      repoRoot,
      basePolicy.inRepoPromotionPath || 'packages/template-parser/rules/vision-audit-policy.json',
    );
    const useInRepo = fs.existsSync(inRepoPolicyPath);
    return {
      mode: 'DEV_LINKED',
      repoRoot,
      vendorDir: hasStandaloneVendor() ? VENDOR_DIR : null,
      bundleManifest,
      policy: useInRepo ? JSON.parse(fs.readFileSync(inRepoPolicyPath, 'utf8')) : basePolicy,
      policySourceLabel: useInRepo ? 'IN_REPO_PROMOTED' : 'SKILL_POLICY',
      policySourcePath: useInRepo ? inRepoPolicyPath : SKILL_POLICY_PATH,
    };
  }

  throw new Error(
    '未找到 CreateAll Studio 代码仓，也未找到独立打包引擎（vendor/）。' +
      '若你是外部测试员，请使用打包后的 standalone zip；若你是开发者，请传入 --repo <createall-studio 路径> 或设置环境变量 CREATEALL_REPO。',
  );
}

async function importFile(absPath) {
  if (!fs.existsSync(absPath)) {
    throw new Error(`模块文件不存在：${absPath}`);
  }
  return import(pathToFileURL(absPath).href);
}

async function loadTemplateParser(ctx) {
  if (ctx.mode === 'DEV_LINKED') {
    return importFile(path.join(ctx.repoRoot, 'packages', 'template-parser', 'dist', 'index.js'));
  }
  return importFile(path.join(ctx.vendorDir, 'template-parser', 'index.js'));
}

async function loadAgPsd(ctx) {
  if (ctx.mode === 'DEV_LINKED') {
    const pkgJsonPath = path.join(ctx.repoRoot, 'packages', 'template-parser', 'package.json');
    try {
      const req = createRequire(pkgJsonPath);
      const resolved = req.resolve('ag-psd');
      return importFile(resolved);
    } catch {
      return importFile(path.join(ctx.repoRoot, 'node_modules', 'ag-psd', 'dist', 'index.js'));
    }
  }
  return importFile(path.join(ctx.vendorDir, 'node_modules', 'ag-psd', 'dist', 'index.js'));
}

function newestMtimeMs(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let newest = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === 'dist') continue;
      newest = Math.max(newest, newestMtimeMs(full));
    } else if (ent.isFile()) {
      const st = fs.statSync(full);
      if (st.mtimeMs > newest) newest = st.mtimeMs;
    }
  }
  return newest;
}

async function runDriftCheck(ctx) {
  if (ctx.mode !== 'DEV_LINKED' || !ctx.repoRoot) {
    return {
      mode: 'STANDALONE_BUNDLE',
      checkedAt: new Date().toISOString(),
      repoPath: null,
      policySource: ctx.policySourcePath,
      policySourceLabel: ctx.policySourceLabel,
      bundleManifest: ctx.bundleManifest,
      driftCount: 0,
      syncedCount: 0,
      checks: [],
    };
  }

  const { repoRoot, policy } = ctx;
  const checks = [];

  // 1. Build freshness for template-parser, model-gateway, agent-harness
  for (const pkg of ['template-parser', 'model-gateway', 'agent-harness']) {
    const srcNewest = newestMtimeMs(path.join(repoRoot, 'packages', pkg, 'src'));
    const distFile = path.join(repoRoot, 'packages', pkg, 'dist', 'index.js');
    const distMtime = fs.existsSync(distFile) ? fs.statSync(distFile).mtimeMs : 0;
    const synced = distMtime > 0 && distMtime >= srcNewest - 1000;
    checks.push({
      id: `BUILD-${pkg.toUpperCase()}`,
      title: `${pkg} 编译产物新鲜度`,
      status: synced ? 'SYNCED' : 'DRIFT',
      repoFile: `packages/${pkg}/dist/index.js`,
      detail: synced
        ? 'dist 与 src 同步（最新编译产物已生效）'
        : `src 晚于 dist 或缺少 dist，请在仓内执行 pnpm --filter @createall-studio/${pkg} build`,
    });
  }

  // 2. Inspect agent-harness p02-template-inspector.ts
  const inspectorPath = path.join(repoRoot, 'packages', 'agent-harness', 'src', 'p02-template-inspector.ts');
  if (fs.existsSync(inspectorPath)) {
    const src = fs.readFileSync(inspectorPath, 'utf8');

    const numCandidates = [];
    for (const m of src.matchAll(/(?:DEFAULT_OCR_MAX_TOKENS\s*=\s*|maxTokens\s*:\s*)(\d[\d_]*)/g)) {
      const n = Number(m[1].replaceAll('_', ''));
      if (Number.isFinite(n)) numCandidates.push(n);
    }
    const usesSharedPolicyMaxTok = /LOADED_VISION_AUDIT_POLICY\.gatewayDefaults\.maxTokens/.test(src);
    const currentMaxTok = usesSharedPolicyMaxTok
      ? policy.gatewayDefaults.maxTokens
      : numCandidates.length > 0
        ? Math.max(...numCandidates)
        : null;
    const targetMaxTok = policy.gatewayDefaults.maxTokens;
    const maxTokOk = currentMaxTok !== null && currentMaxTok >= targetMaxTok;
    checks.push({
      id: 'SYNC-01-MAX-TOKENS',
      title: '桶 C 视觉调用 maxTokens 预算',
      status: maxTokOk ? 'SYNCED' : 'DRIFT',
      repoFile: 'packages/agent-harness/src/p02-template-inspector.ts',
      detail: usesSharedPolicyMaxTok
        ? `系统已直读 rules/vision-audit-policy.json（maxTokens=${currentMaxTok} >= ${targetMaxTok}）`
        : maxTokOk
          ? `系统 DEFAULT_OCR_MAX_TOKENS=${currentMaxTok} 已满足策略要求 (>=${targetMaxTok})`
          : `系统当前 maxTokens=${currentMaxTok ?? '未检出'}，低于策略要求 ${targetMaxTok}`,
    });

    const hasUnitCrop = /PsdPixelSliceDecoder|cropUnitToVisionImage|ag-psd|cropRgba/i.test(src);
    checks.push({
      id: 'SYNC-02-UNIT-CROP-PROVIDER',
      title: '桶 C 默认按单元裁剪图像供给器',
      status: hasUnitCrop ? 'SYNCED' : 'DRIFT',
      repoFile: 'packages/agent-harness/src/p02-template-inspector.ts',
      detail: hasUnitCrop
        ? '已检测到 PsdPixelSliceDecoder 按 scanUnit 裁剪独立 PNG 切片逻辑'
        : '缺少按 scanUnit 裁剪独立 PNG 切片供给器',
    });

    const usesSharedPolicyPrompt = /LOADED_VISION_AUDIT_POLICY\.harnessOcrSystemPromptLines/.test(src);
    const hasRole = /businessRole/.test(src);
    const hasPrintExclude = /garmentPrintTexts/.test(src);
    const hasNormBox = /convertNormalizedSliceBoxToCanvasRect|box_2d|0[–-]1000/.test(src);
    const promptSynced = hasRole && hasPrintExclude && hasNormBox;
    const missingBits = [];
    if (!hasRole) missingBits.push('businessRole');
    if (!hasPrintExclude) missingBits.push('garmentPrintTexts');
    if (!hasNormBox) missingBits.push('0-1000 归一化坐标');
    checks.push({
      id: 'SYNC-05-PROMPT-SCHEMA-NORM-BBOX',
      title: '视觉 Prompt 业务角色、防误杀印花与归一化坐标',
      status: promptSynced ? 'SYNCED' : 'DRIFT',
      repoFile: 'packages/agent-harness/src/p02-template-inspector.ts',
      detail: usesSharedPolicyPrompt && promptSynced
        ? '系统已直读 rules/vision-audit-policy.json 提示词，并同步 garmentPrintTexts 防误杀与 0-1000 归一化坐标回算'
        : promptSynced
          ? '系统已同步 businessRole、garmentPrintTexts 防误杀与 0-1000 归一化坐标回算'
          : `系统尚未同步：${missingBits.join('、')}`,
    });
  }

  // 3. Check sanitized gateway route config (ZERO secret read/print)
  try {
    const mg = await importFile(path.join(repoRoot, 'packages', 'model-gateway', 'dist', 'index.js'));
    const envLoaded = mg.loadGatewayEnvConfig({ cwd: repoRoot });
    const sanitized = envLoaded.config ? envLoaded.config.toJSON() : null;
    const ocrAlias = sanitized?.taskModels?.OCR_CLOUD ?? sanitized?.visionModel ?? null;
    const visionAlias = sanitized?.visionModel ?? null;
    const ocrAliasStr = typeof ocrAlias === 'string' ? ocrAlias : JSON.stringify(ocrAlias);
    const avoided = (policy.gatewayDefaults.avoidModelAliases || []).some(
      (bad) => ocrAliasStr && ocrAliasStr.toLowerCase().includes(bad.toLowerCase()),
    );
    const preferred = policy.gatewayDefaults.preferredModelAlias;
    const hitsPreferred = ocrAliasStr && ocrAliasStr.toLowerCase().includes(preferred.toLowerCase());
    checks.push({
      id: 'SYNC-03-OCR-MODEL-ROUTE',
      title: 'ModelGateway OCR_CLOUD 路由模型',
      status: !avoided && hitsPreferred ? 'SYNCED' : 'DRIFT',
      repoFile: '.env.local (via ModelGateway sanitized config)',
      detail: !avoided && hitsPreferred
        ? `OCR_CLOUD 当前已路由至 ${ocrAliasStr}（VISION_UNDERSTANDING=${visionAlias ?? '-'}）`
        : `OCR_CLOUD 当前路由为 ${ocrAliasStr ?? '未知'}（策略推荐 ${preferred}）`,
    });
  } catch (err) {
    checks.push({
      id: 'SYNC-03-OCR-MODEL-ROUTE',
      title: 'ModelGateway OCR_CLOUD 路由模型',
      status: 'WARN',
      repoFile: 'packages/model-gateway/dist/index.js',
      detail: `无法读取脱敏网关配置：${err instanceof Error ? err.message : String(err)}`,
    });
  }

  // 4. Check pricing.ts AND dist/pricing.js for preferred model alias
  const pricingPath = path.join(repoRoot, 'packages', 'model-gateway', 'src', 'pricing.ts');
  const pricingDistPath = path.join(repoRoot, 'packages', 'model-gateway', 'dist', 'pricing.js');
  if (fs.existsSync(pricingPath)) {
    const pricingSrc = fs.readFileSync(pricingPath, 'utf8');
    const pricingDist = fs.existsSync(pricingDistPath) ? fs.readFileSync(pricingDistPath, 'utf8') : '';
    const preferred = policy.gatewayDefaults.preferredModelAlias;
    const hasSrcPrice = pricingSrc.includes(preferred);
    const hasDistPrice = pricingDist.includes(preferred);
    checks.push({
      id: 'SYNC-04-GATEWAY-PRICING',
      title: `网关单价表覆盖 ${preferred}`,
      status: hasSrcPrice && hasDistPrice ? 'SYNCED' : 'DRIFT',
      repoFile: 'packages/model-gateway/src/pricing.ts',
      detail: hasSrcPrice && hasDistPrice
        ? `src 与 dist 单价表均已收录 ${preferred}`
        : hasSrcPrice && !hasDistPrice
          ? `src/pricing.ts 已收录 ${preferred}，但 dist/pricing.js 尚未重编`
          : `pricing.ts 尚未收录 ${preferred}`,
    });
  }

  // 5. Policy promotion & rules/ directory integrity check
  const promoted = ctx.policySourceLabel === 'IN_REPO_PROMOTED';
  const rulesDir = path.join(repoRoot, 'packages', 'template-parser', 'rules');
  const requiredRuleFiles = [
    'bucket-rules.json',
    'font-rules.json',
    'fake-text-keywords.json',
    'vision-audit-policy.json',
    'module-rules.json',
    'semantic-taxonomy-rules.json',
  ];
  const missingRules = requiredRuleFiles.filter((f) => !fs.existsSync(path.join(rulesDir, f)));
  let bundleShaNote = '';
  try {
    const tp = await loadTemplateParser(ctx);
    if (tp.RULES_BUNDLE_SHA256) {
      bundleShaNote = `，RULES_BUNDLE_SHA256=${String(tp.RULES_BUNDLE_SHA256).slice(0, 12)}…`;
    }
  } catch {
    // ignore
  }
  checks.push({
    id: 'SYNC-06-RULES-SINGLE-SOURCE',
    title: '独立 rules/ 规则库与物理单源共享',
    status: promoted && missingRules.length === 0 ? 'SYNCED' : 'DRIFT',
    repoFile: 'packages/template-parser/rules/',
    detail: promoted && missingRules.length === 0
      ? `6 份核心规则文件完备，主系统与 Skill 已物理共用 ${policy.inRepoPromotionPath || 'packages/template-parser/rules/vision-audit-policy.json'}${bundleShaNote}`
      : `规则库未就绪或未切换单源（missing=${missingRules.join(',') || 'none'}，policySource=${ctx.policySourceLabel}）`,
  });

  const driftCount = checks.filter((c) => c.status === 'DRIFT').length;
  return {
    mode: 'DEV_LINKED',
    checkedAt: new Date().toISOString(),
    repoPath: repoRoot,
    policySource: ctx.policySourcePath,
    policySourceLabel: ctx.policySourceLabel,
    driftCount,
    syncedCount: checks.filter((c) => c.status === 'SYNCED').length,
    checks,
  };
}

function formatDriftMarkdown(report) {
  if (report.mode === 'STANDALONE_BUNDLE') {
    const bm = report.bundleManifest || {};
    return [
      '# CreateAll PSD Audit — 外部独立测试包状态',
      '',
      `- 运行模式：\`STANDALONE_BUNDLE\`（无需主代码仓，无需私有 API Key）`,
      `- 分发版本：\`${bm.bundleVersion || '1.0.0'}\`（打包于 ${bm.builtAt || '未知'}）`,
      `- 内置引擎：\`@createall-studio/template-parser ${bm.templateParserVersion || '-'}\` + \`ag-psd ${bm.agPsdVersion || '-'}\``,
      '- 说明：本包用于跨电脑离线/宿主视觉验收；验收完毕请点击 HTML 右上角「导出验收/整改单 (.md)」交回主开发仓合入。',
    ].join('\n');
  }
  const lines = [
    '# CreateAll Skill ↔ 系统联动漂移检查报告',
    '',
    `- 检查时间：${report.checkedAt}`,
    `- 系统代码仓：\`${report.repoPath}\``,
    `- 当前生效策略：\`${report.policySource}\` (${report.policySourceLabel})`,
    `- 汇总：**${report.driftCount} 项漂移待同步** / ${report.syncedCount} 项已同步`,
    '',
    '| 检查项 | 状态 | 系统目标文件 | 说明 |',
    '|---|---|---|---|',
  ];
  for (const c of report.checks) {
    lines.push(`| **${c.id}** ${c.title} | \`${c.status}\` | \`${c.repoFile}\` | ${c.detail} |`);
  }
  return lines.join('\n');
}

async function cmdDoctor(flags, ctx) {
  const checks = [];
  const majorNode = Number(process.versions.node.split('.')[0]);
  checks.push({
    name: 'Node.js 版本 (>=20)',
    ok: majorNode >= 20,
    detail: `v${process.versions.node} (${process.platform}/${process.arch})`,
  });

  checks.push({
    name: '运行模式与引擎定位',
    ok: true,
    detail: ctx.mode === 'DEV_LINKED'
      ? `DEV_LINKED → ${ctx.repoRoot}`
      : `STANDALONE_BUNDLE v${ctx.bundleManifest?.bundleVersion || '1.0.0'} (零仓库离线引擎)`,
  });

  try {
    const tp = await loadTemplateParser(ctx);
    const ok = typeof tp.inspectPsdFile === 'function' && typeof tp.classifyOcrRecognizedText === 'function';
    checks.push({ name: 'template-parser 解析引擎加载', ok, detail: ok ? 'inspectPsdFile + classifyOcrRecognizedText 可用' : '导出符号不完整' });
  } catch (err) {
    checks.push({ name: 'template-parser 解析引擎加载', ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  try {
    const agPsd = await loadAgPsd(ctx);
    const ok = typeof agPsd.readPsd === 'function';
    checks.push({ name: 'ag-psd 像素解码器加载', ok, detail: ok ? 'readPsd 可用（纯 JS 跨平台）' : '缺少 readPsd' });
  } catch (err) {
    checks.push({ name: 'ag-psd 像素解码器加载', ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  try {
    const px = new Uint8Array(4 * 4 * 4).fill(128);
    const png = encodeRgbaToPng(px, 4, 4);
    const dec = decodePngToRgba(png);
    const ok = dec.width === 4 && dec.height === 4 && dec.data[0] === 128;
    checks.push({ name: '纯 Node PNG 编解码自测', ok, detail: ok ? `4×4 往返校验通过 (${png.length}B)` : '像素不一致' });
  } catch (err) {
    checks.push({ name: '纯 Node PNG 编解码自测', ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  try {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'createall-中文路径自检-'));
    const f = path.join(tmpDir, '测试文件.txt');
    fs.writeFileSync(f, 'ok', 'utf8');
    const content = fs.readFileSync(f, 'utf8');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    checks.push({ name: '中文路径读写兼容', ok: content === 'ok', detail: '临时中文目录读写与清理通过' });
  } catch (err) {
    checks.push({ name: '中文路径读写兼容', ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  if (ctx.mode === 'DEV_LINKED') {
    try {
      const mg = await importFile(path.join(ctx.repoRoot, 'packages', 'model-gateway', 'dist', 'index.js'));
      const envLoaded = mg.loadGatewayEnvConfig({ cwd: ctx.repoRoot });
      const s = envLoaded.config?.toJSON();
      checks.push({
        name: '模式 B（CreateAll 网关）',
        ok: Boolean(envLoaded.liveConfigured),
        detail: envLoaded.liveConfigured
          ? `已就绪（OCR_CLOUD=${s?.taskModels?.OCR_CLOUD ?? s?.visionModel}）`
          : '未配置 .env.local（不影响模式 A 宿主看图）',
      });
    } catch {
      checks.push({ name: '模式 B（CreateAll 网关）', ok: true, detail: '未就绪（可正常使用模式 A 宿主看图）' });
    }
  } else {
    const hasExtKey = Boolean(process.env.CREATEALL_VISION_API_KEY || process.env.OPENAI_API_KEY);
    checks.push({
      name: '视觉扫雷通道',
      ok: true,
      detail: hasExtKey
        ? '模式 A（宿主自带视觉）可用 + 检测到外部视觉 API Key，模式 B 也可用'
        : '模式 A（宿主自带视觉，零 Key）开箱即用；如需模式 B 批量 API 扫雷请设 CREATEALL_VISION_API_KEY',
    });
  }

  const allOk = checks.every((c) => c.ok);
  if (flags.format === 'json') {
    console.log(JSON.stringify({ ok: allOk, mode: ctx.mode, checks }, null, 2));
  } else {
    console.log(`CreateAll PSD Audit 环境自检 (${allOk ? 'PASS' : 'FAIL'})`);
    for (const c of checks) {
      console.log(`  [${c.ok ? 'OK' : 'FAIL'}] ${c.name}: ${c.detail}`);
    }
  }
  if (!allOk) process.exit(1);
}

function indexAgPsdLayers(children, parentPath = '', byId = new Map(), byPath = new Map()) {
  if (!Array.isArray(children)) return { byId, byPath };
  for (const layer of children) {
    const name = typeof layer.name === 'string' && layer.name.length > 0 ? layer.name : '<unnamed>';
    const layerPath = parentPath ? `${parentPath}/${name}` : name;
    if (typeof layer.id === 'number') byId.set(layer.id, { layer, layerPath });
    if (!byPath.has(layerPath)) byPath.set(layerPath, { layer, layerPath });
    if (Array.isArray(layer.children) && layer.children.length > 0) {
      indexAgPsdLayers(layer.children, layerPath, byId, byPath);
    }
  }
  return { byId, byPath };
}

function priorityRank(p) {
  if (p === 'HIGH') return 3;
  if (p === 'MEDIUM') return 2;
  return 1;
}

function normalizeBoxFromVerdict(rt, sliceW, sliceH, canvasBBox) {
  let bboxNorm = null;
  let slicePixelBBox = null;

  const normArr = Array.isArray(rt.bboxNorm) ? rt.bboxNorm : Array.isArray(rt.box_2d) ? rt.box_2d : null;
  if (normArr && normArr.length === 4 && normArr.every((n) => Number.isFinite(Number(n)))) {
    const [rawYmin, rawXmin, rawYmax, rawXmax] = normArr.map((n) => Math.max(0, Math.min(1000, Math.round(Number(n)))));
    const ymin = Math.min(rawYmin, rawYmax);
    const ymax = Math.max(rawYmin, rawYmax);
    const xmin = Math.min(rawXmin, rawXmax);
    const xmax = Math.max(rawXmin, rawXmax);
    bboxNorm = [ymin, xmin, ymax, xmax];
    const left = Math.round((xmin / 1000) * sliceW);
    const top = Math.round((ymin / 1000) * sliceH);
    const right = Math.max(left + 1, Math.round((xmax / 1000) * sliceW));
    const bottom = Math.max(top + 1, Math.round((ymax / 1000) * sliceH));
    slicePixelBBox = { left, top, right, bottom, width: right - left, height: bottom - top };
  } else if (rt.bbox && typeof rt.bbox === 'object') {
    const b = rt.bbox;
    // Detect if caller returned 0-1000 normalized {left,top,right,bottom} vs raw pixels
    const rawL = Number(b.left ?? 0);
    const rawT = Number(b.top ?? 0);
    const rawR = Number(b.right ?? rawL + (b.width ?? 10));
    const rawB = Number(b.bottom ?? rawT + (b.height ?? 10));
    const likelyNormalized =
      (rt.coordinateSpace === 'NORMALIZED_0_1000') ||
      (rawR > sliceW && rawR <= 1000) ||
      (rawB > sliceH && rawB <= 1000);

    if (likelyNormalized) {
      const xmin = Math.max(0, Math.min(999, Math.round(rawL)));
      const ymin = Math.max(0, Math.min(999, Math.round(rawT)));
      const xmax = Math.max(xmin + 1, Math.min(1000, Math.round(rawR)));
      const ymax = Math.max(ymin + 1, Math.min(1000, Math.round(rawB)));
      bboxNorm = [ymin, xmin, ymax, xmax];
      const left = Math.round((xmin / 1000) * sliceW);
      const top = Math.round((ymin / 1000) * sliceH);
      const right = Math.max(left + 1, Math.round((xmax / 1000) * sliceW));
      const bottom = Math.max(top + 1, Math.round((ymax / 1000) * sliceH));
      slicePixelBBox = { left, top, right, bottom, width: right - left, height: bottom - top };
    } else {
      const left = Math.max(0, Math.min(sliceW - 1, Math.round(rawL)));
      const top = Math.max(0, Math.min(sliceH - 1, Math.round(rawT)));
      const right = Math.max(left + 1, Math.min(sliceW, Math.round(rawR)));
      const bottom = Math.max(top + 1, Math.min(sliceH, Math.round(rawB)));
      slicePixelBBox = { left, top, right, bottom, width: right - left, height: bottom - top };
      bboxNorm = [
        Math.round((top / Math.max(1, sliceH)) * 1000),
        Math.round((left / Math.max(1, sliceW)) * 1000),
        Math.round((bottom / Math.max(1, sliceH)) * 1000),
        Math.round((right / Math.max(1, sliceW)) * 1000),
      ];
    }
  }

  const canvasPixelBBox = slicePixelBBox && canvasBBox
    ? {
        left: canvasBBox.left + slicePixelBBox.left,
        top: canvasBBox.top + slicePixelBBox.top,
        right: canvasBBox.left + slicePixelBBox.right,
        bottom: canvasBBox.top + slicePixelBBox.bottom,
        width: slicePixelBBox.width,
        height: slicePixelBBox.height,
      }
    : null;

  return { bboxNorm, slicePixelBBox, canvasPixelBBox };
}

const CERTIFICATE_OR_REPORT_GUARD_REGEX =
  /(?:检测报告|质检报告|检验报告|报告编号|检测依据|判定依据|合格证|授权书|营业执照|GB\s*\/?T?\s*\d{3,5}|FZ\/T\s*\d{3,5})/i;

function resolveSafeRecommendedAction(businessRole, rawAction, recognizedTexts) {
  let hasPromoOrPrice = false;
  let hasCertificate = false;
  let hasSpec = false;

  for (const rt of recognizedTexts) {
    if (rt.p02Category === 'OLD_PROMOTION' || rt.p02Category === 'PRICE_SYMBOL') {
      hasPromoOrPrice = true;
    } else if (rt.p02Category === 'SPEC_OR_SIZE_BAKED') {
      hasSpec = true;
    }
    if (CERTIFICATE_OR_REPORT_GUARD_REGEX.test(rt.text || '')) {
      hasCertificate = true;
    }
  }

  let resolved = rawAction || null;
  if (!resolved && businessRole) {
    if (businessRole === 'PURE_PHOTO_SLOT' || businessRole === 'REPLACEABLE_MODEL_OR_PRODUCT_PHOTO') {
      resolved = 'REPLACE_IMAGE_SLOT';
    } else if (
      businessRole === 'BRAND_OR_SECTION_STATIC' ||
      businessRole === 'DECORATIVE_GRAPHIC' ||
      businessRole === 'PURE_DECORATION'
    ) {
      resolved = 'KEEP_STATIC';
    } else if (businessRole === 'SIZE_MEASUREMENT_DIAGRAM') {
      resolved = 'CONDITIONAL_KEEP';
    } else if (businessRole === 'BAKED_OLD_CERTIFICATE_OR_REPORT') {
      resolved = 'DELETE_OR_UPLOAD_NEW';
    } else if (businessRole === 'BAKED_SPEC_OR_CERTIFICATE') {
      resolved = hasCertificate ? 'DELETE_OR_UPLOAD_NEW' : 'REBUILD_DYNAMIC_MODULE';
    } else {
      resolved = 'ERASE_OR_REPLACE';
    }
  }

  if (hasCertificate && (resolved === 'KEEP_STATIC' || resolved === 'CONDITIONAL_KEEP' || !resolved)) {
    return 'DELETE_OR_UPLOAD_NEW';
  }
  if (hasPromoOrPrice && (resolved === 'KEEP_STATIC' || resolved === 'CONDITIONAL_KEEP' || resolved === 'REPLACE_IMAGE_SLOT')) {
    return 'ERASE_OR_REPLACE';
  }
  if (hasSpec && resolved === 'KEEP_STATIC') {
    return 'REBUILD_DYNAMIC_MODULE';
  }
  return resolved || 'ERASE_OR_REPLACE';
}

function tryParseModelJson(content) {
  const trimmed = String(content || '').trim();
  const candidates = [trimmed];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const c of candidates) {
    try {
      const data = JSON.parse(c);
      if (data && typeof data === 'object') return { ok: true, data };
    } catch {
      // continue
    }
  }
  return { ok: false, data: null };
}

async function cmdPrepare(flags, ctx) {
  if (!flags.out) {
    throw new Error('prepare 必须提供 --out <输出目录>');
  }
  const outDir = path.resolve(String(flags.out));
  fs.mkdirSync(path.join(outDir, 'slices'), { recursive: true });

  if (flags.rebuild) {
    if (ctx.mode !== 'DEV_LINKED' || !ctx.repoRoot) {
      throw new Error('--rebuild 仅在 DEV_LINKED 开发模式下可用');
    }
    console.log('Rebuilding @createall-studio/template-parser ...');
    execSync('pnpm --filter @createall-studio/template-parser build', { cwd: ctx.repoRoot, stdio: 'inherit' });
  }

  const tp = await loadTemplateParser(ctx);
  const { policy } = ctx;

  let inspection;
  let compositeRgba = null;
  let compositeDownscaled = false;
  let agLayerIndex = null;
  let title = '';
  let sourceMode = '';

  if (flags.psd) {
    const psdPath = path.resolve(String(flags.psd));
    if (!fs.existsSync(psdPath)) {
      throw new Error(`找不到 PSD 文件：${psdPath}`);
    }
    sourceMode = 'LIVE_PSD';
    title = path.basename(psdPath);
    inspection = await tp.inspectPsdFile(psdPath);

    if (inspection.status !== 'SPECIAL_FORMAT' && inspection.status !== 'PARSE_ERROR') {
      const agPsd = await loadAgPsd(ctx);
      const rawBuf = fs.readFileSync(psdPath);
      const parsedPixels = agPsd.readPsd(rawBuf, { useImageData: true });
      const normComp = normalizePixelDataToRgba8(parsedPixels.imageData);
      if (normComp) {
        compositeRgba = normComp;
        const preview = downscaleRgbaIfNeeded(normComp.data, normComp.width, normComp.height, {
          maxLongEdgePx: policy.sliceExtraction.maxCompositePreviewLongEdgePx ?? 14000,
          maxPixels: policy.sliceExtraction.maxCompositePreviewPixels ?? 14000000,
        });
        compositeDownscaled = preview.scale < 0.999;
        fs.writeFileSync(
          path.join(outDir, 'composite.png'),
          encodeRgbaToPng(preview.data, preview.width, preview.height),
        );
      }
      agLayerIndex = indexAgPsdLayers(parsedPixels.children);
    }
  } else if (flags['p02-json'] && flags.composite) {
    sourceMode = 'PRECOMPUTED_P02_JSON';
    const p02JsonPath = path.resolve(String(flags['p02-json']));
    const compPath = path.resolve(String(flags.composite));
    inspection = JSON.parse(fs.readFileSync(p02JsonPath, 'utf8'));
    title = path.basename(inspection.relativePath || inspection.filePath || p02JsonPath);
    const pngBytes = fs.readFileSync(compPath);
    fs.writeFileSync(path.join(outDir, 'composite.png'), pngBytes);
    compositeRgba = decodePngToRgba(pngBytes);
  } else {
    throw new Error('prepare 必须提供 --psd <path> 或成对提供 --p02-json <json> --composite <png>');
  }

  fs.writeFileSync(path.join(outDir, 'p02-inspection.json'), JSON.stringify(inspection, null, 2), 'utf8');

  const maxSlices = Number(flags['max-slices'] ?? policy.sliceExtraction.defaultMaxSlices ?? 16);
  const onlyPureRaster = Boolean(flags['only-pure-raster']);
  const cropSourceMode = String(flags['crop-source'] || 'auto');
  const minW = policy.sliceExtraction.minWidthPx ?? 24;
  const minH = policy.sliceExtraction.minHeightPx ?? 24;
  const maxSliceLongEdgePx = policy.sliceExtraction.maxSliceLongEdgePx ?? 1600;
  const maxSlicePixels = policy.sliceExtraction.maxSlicePixels ?? 2000000;

  const rawBucketC = inspection.buckets?.bucketC || [];
  const hasLayeredContent =
    (inspection.buckets?.bucketA?.length || 0) + (inspection.buckets?.bucketB?.length || 0) > 0;
  const candidates = rawBucketC.filter((c) => {
    if (hasLayeredContent && (c.unitKind === 'COMPOSITE_DOCUMENT' || c.layerId === 'DOCUMENT_COMPOSITE')) {
      return false;
    }
    const b = c.bbox;
    if (!b || b.width < minW || b.height < minH) return false;
    if (onlyPureRaster && (c.overlappingLiveTextCount || 0) > 0) return false;
    return true;
  });

  candidates.sort((a, b) => {
    if (policy.sliceExtraction.preferPureRasterFirst) {
      const aPure = (a.overlappingLiveTextCount || 0) === 0 ? 1 : 0;
      const bPure = (b.overlappingLiveTextCount || 0) === 0 ? 1 : 0;
      if (aPure !== bPure) return bPure - aPure;
    }
    const pr = priorityRank(b.priority) - priorityRank(a.priority);
    if (pr !== 0) return pr;
    return (b.areaPx || 0) - (a.areaPx || 0);
  });

  const slices = [];
  const compositeDedupByRect = new Map();

  for (let i = 0; i < candidates.length && slices.length < maxSlices; i += 1) {
    const c = candidates[i];
    const matchedLayerEntry = agLayerIndex
      ? (typeof c.sourceLayerId === 'number' ? agLayerIndex.byId.get(c.sourceLayerId) : null) ||
        agLayerIndex.byPath.get(c.layerPath)
      : null;
    const normLayerImg = normalizePixelDataToRgba8(matchedLayerEntry?.layer?.imageData);
    const preferLayerPixels =
      (cropSourceMode === 'layer' || (cropSourceMode === 'auto' && (c.overlappingLiveTextCount || 0) > 0)) &&
      Boolean(normLayerImg);

    const rectKey = `${c.bbox.left},${c.bbox.top},${c.bbox.right},${c.bbox.bottom}`;
    if (!preferLayerPixels && compositeRgba && compositeDedupByRect.has(rectKey)) {
      const existing = compositeDedupByRect.get(rectKey);
      existing.coveredUnitIds.push(c.unitId);
      existing.coveredLayerPaths.push(c.layerPath);
      continue;
    }

    const sliceId = `S${String(slices.length + 1).padStart(2, '0')}`;
    const safeLayer = String(c.layerId || `L${i}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const relPath = `slices/${sliceId}_${safeLayer}.png`;
    const absPath = path.join(outDir, relPath);

    let cropSource = 'UNAVAILABLE';
    let outW = c.bbox.width;
    let outH = c.bbox.height;

    if (preferLayerPixels && normLayerImg) {
      const flattened = cropRgba(
        normLayerImg.data,
        normLayerImg.width,
        normLayerImg.height,
        { left: 0, top: 0, right: normLayerImg.width, bottom: normLayerImg.height },
        { flattenOnWhite: true },
      );
      const scaled = downscaleRgbaIfNeeded(flattened.data, flattened.width, flattened.height, {
        maxLongEdgePx: maxSliceLongEdgePx,
        maxPixels: maxSlicePixels,
      });
      fs.writeFileSync(absPath, encodeRgbaToPng(scaled.data, scaled.width, scaled.height));
      outW = scaled.width;
      outH = scaled.height;
      cropSource = 'LAYER_PIXELS';
    } else if (compositeRgba) {
      const cropped = cropRgba(compositeRgba.data, compositeRgba.width, compositeRgba.height, c.bbox, {
        flattenOnWhite: true,
      });
      const scaled = downscaleRgbaIfNeeded(cropped.data, cropped.width, cropped.height, {
        maxLongEdgePx: maxSliceLongEdgePx,
        maxPixels: maxSlicePixels,
      });
      fs.writeFileSync(absPath, encodeRgbaToPng(scaled.data, scaled.width, scaled.height));
      outW = scaled.width;
      outH = scaled.height;
      cropSource = sourceMode === 'LIVE_PSD' ? 'COMPOSITE' : 'COMPOSITE_PNG';
    }

    const sliceRecord = {
      sliceId,
      unitId: c.unitId,
      coveredUnitIds: [c.unitId],
      coveredLayerPaths: [c.layerPath],
      layerId: c.layerId,
      layerName: c.layerName,
      layerPath: c.layerPath,
      priority: c.priority,
      overlappingLiveTextCount: c.overlappingLiveTextCount || 0,
      reasons: c.reasons || [],
      bbox: c.bbox,
      sliceRelPath: cropSource === 'UNAVAILABLE' ? null : relPath,
      sliceAbsPath: cropSource === 'UNAVAILABLE' ? null : absPath,
      sliceWidth: outW,
      sliceHeight: outH,
      cropSource,
    };
    slices.push(sliceRecord);
    if (!preferLayerPixels && compositeRgba) {
      compositeDedupByRect.set(rectKey, sliceRecord);
    }
  }

  const manifest = {
    schemaVersion: '1.1.0',
    generatedAt: new Date().toISOString(),
    title,
    sourceMode,
    runtimeMode: ctx.mode,
    status: inspection.status,
    specialFormatReason: inspection.specialFormatReason ?? null,
    policySourceLabel: ctx.policySourceLabel,
    coordinateSpace: policy.coordinateSpace,
    canvasWidth: inspection.header?.width ?? compositeRgba?.width ?? 0,
    canvasHeight: inspection.header?.height ?? compositeRgba?.height ?? 0,
    compositeRelPath: compositeRgba ? 'composite.png' : null,
    compositeDownscaled,
    totalBucketCCandidates: rawBucketC.length,
    extractedSlicesCount: slices.length,
    slices,
    hostVisionInstructions: {
      verdictsOutputPath: path.join(outDir, 'host-vision-verdicts.json'),
      coordinateSpace: policy.coordinateSpace,
      systemPrompt: policy.systemPromptLines.join('\n'),
    },
  };

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  await cmdRenderReport({ dir: outDir, 'embed-images': flags['embed-images'] }, ctx);

  console.log(
    JSON.stringify(
      {
        ok: true,
        command: 'prepare',
        runtimeMode: ctx.mode,
        title,
        status: inspection.status,
        canvas: `${manifest.canvasWidth}x${manifest.canvasHeight}`,
        bucketA: inspection.buckets?.bucketA?.length ?? 0,
        bucketB: inspection.buckets?.bucketB?.length ?? 0,
        bucketC: rawBucketC.length,
        extractedSlices: slices.length,
        policySource: ctx.policySourceLabel,
        outDir,
        htmlPath: path.join(outDir, 'visual-review.html'),
      },
      null,
      2,
    ),
  );
}

async function callOpenAiCompatibleVision({ baseUrl, apiKey, model, systemPrompt, userPrompt, imgB64, maxTokens, detail }) {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: userPrompt },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${imgB64}`, detail } },
          ],
        },
      ],
    }),
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
  }
  const json = await resp.json();
  const choice = json.choices?.[0];
  return {
    content: choice?.message?.content ?? '',
    finishReason: choice?.finish_reason ?? 'unknown',
    actualModelAlias: json.model ?? model,
    usage: json.usage
      ? {
          promptTokens: json.usage.prompt_tokens ?? 0,
          completionTokens: json.usage.completion_tokens ?? 0,
          totalTokens: json.usage.total_tokens ?? 0,
        }
      : null,
    costStatus: null,
    estimatedCostCny: null,
  };
}

async function cmdGatewayScan(flags, ctx) {
  const dir = path.resolve(String(flags.dir || ''));
  if (!flags.dir || !fs.existsSync(path.join(dir, 'manifest.json'))) {
    throw new Error('gateway-scan 需要有效的 --dir（包含 manifest.json）');
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const { policy } = ctx;
  const tp = await loadTemplateParser(ctx);

  const taskType = String(flags.task || policy.gatewayDefaults.taskType || 'OCR_CLOUD');
  const maxTokens = Number(flags['max-tokens'] ?? policy.gatewayDefaults.maxTokens ?? 8192);
  const concurrency = Math.max(1, Number(flags.concurrency ?? policy.gatewayDefaults.concurrency ?? 2));
  const limit = flags.limit ? Number(flags.limit) : manifest.slices.length;
  const targetSlices = manifest.slices.filter((s) => s.sliceAbsPath && fs.existsSync(s.sliceAbsPath)).slice(0, limit);

  let invokeVision;
  let evaluatorPrefix = '';

  if (ctx.mode === 'DEV_LINKED') {
    const mg = await importFile(path.join(ctx.repoRoot, 'packages', 'model-gateway', 'dist', 'index.js'));
    const envLoaded = mg.loadGatewayEnvConfig({ cwd: ctx.repoRoot });
    if (!envLoaded.liveConfigured) {
      throw new Error('CreateAll ModelGateway .env.local 未就绪；请配置后重试，或直接使用模式 A（宿主自带视觉）。');
    }
    const ledger = new mg.InMemoryCostLedger();
    const gateway = mg.ModelGateway.fromLoadedEnv(envLoaded, { costSinks: [ledger] });
    evaluatorPrefix = `gateway:${taskType}`;
    invokeVision = async (slice, imgB64, systemPrompt, userPrompt) => {
      const resp = await gateway.analyzeImage({
        image: {
          kind: 'base64',
          mimeType: 'image/png',
          data: imgB64,
          detail: policy.gatewayDefaults.imageDetail || 'high',
        },
        systemPrompt,
        prompt: userPrompt,
        maxTokens,
        responseFormat: policy.gatewayDefaults.responseFormat || 'json_object',
        requestContext: {
          taskType,
          nodeStage: `skill-audit:${slice.sliceId}`,
          costClass: 'EVAL',
        },
      });
      const entry = ledger.getEntries().find((e) => e.requestId === resp.requestId);
      return {
        content: resp.content,
        finishReason: resp.finishReason,
        actualModelAlias: entry?.modelAlias ?? 'unknown',
        usage: entry?.usage ?? null,
        costStatus: entry?.costStatus ?? null,
        estimatedCostCny: entry?.estimatedCostCny ?? null,
      };
    };
  } else {
    const apiKey = process.env.CREATEALL_VISION_API_KEY || process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error(
        '独立测试包未配置外部视觉 API Key。推荐直接使用模式 A（让当前宿主 Agent 自己看 slices/*.png 写 host-vision-verdicts.json，零 Key 零费用）；' +
          '若确需批量 API 扫雷，请设置环境变量 CREATEALL_VISION_API_KEY（及可选 CREATEALL_VISION_BASE_URL / CREATEALL_VISION_MODEL）。',
      );
    }
    const baseUrl = process.env.CREATEALL_VISION_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
    const model = String(flags.model || process.env.CREATEALL_VISION_MODEL || policy.gatewayDefaults.preferredModelAlias || 'gemini-3.8-flash');
    evaluatorPrefix = `external-api`;
    invokeVision = async (_slice, imgB64, systemPrompt, userPrompt) =>
      callOpenAiCompatibleVision({
        baseUrl,
        apiKey,
        model,
        systemPrompt,
        userPrompt,
        imgB64,
        maxTokens,
        detail: policy.gatewayDefaults.imageDetail || 'high',
      });
  }

  const systemPrompt = policy.systemPromptLines.join('\n');
  const verdicts = new Array(targetSlices.length);
  let cursor = 0;

  async function worker() {
    while (cursor < targetSlices.length) {
      const idx = cursor;
      cursor += 1;
      const slice = targetSlices[idx];
      const imgB64 = fs.readFileSync(slice.sliceAbsPath).toString('base64');
      const userPrompt = policy.userPromptTemplate
        .replaceAll('{{width}}', String(slice.sliceWidth))
        .replaceAll('{{height}}', String(slice.sliceHeight))
        .replaceAll('{{layerPath}}', slice.layerPath)
        .replaceAll('{{unitId}}', slice.unitId)
        .replaceAll('{{overlappingLiveTextCount}}', String(slice.overlappingLiveTextCount))
        .replaceAll('{{cropSource}}', slice.cropSource);

      const t0 = Date.now();
      try {
        const resp = await invokeVision(slice, imgB64, systemPrompt, userPrompt);
        const elapsedMs = Date.now() - t0;
        const parsed = tryParseModelJson(resp.content);

        if (!parsed.ok || resp.finishReason !== 'stop') {
          verdicts[idx] = {
            sliceId: slice.sliceId,
            unitId: slice.unitId,
            status: 'FAILED',
            finishReason: resp.finishReason,
            actualModelAlias: resp.actualModelAlias,
            elapsedMs,
            usage: resp.usage,
            costStatus: resp.costStatus,
            estimatedCostCny: resp.estimatedCostCny,
            summary: `模型返回不完整或非合法 JSON（finishReason=${resp.finishReason}）`,
            recognizedTexts: [],
            garmentPrintTexts: [],
          };
          console.log(`[${slice.sliceId}] FAILED finish=${resp.finishReason} ${elapsedMs}ms`);
          continue;
        }

        const d = parsed.data;
        const recognizedTexts = (Array.isArray(d.recognizedTexts) ? d.recognizedTexts : [])
          .filter((rt) => rt && typeof rt.text === 'string' && rt.text.trim().length > 0)
          .map((rt) => {
            const cleanText = rt.text.trim();
            const boxes = normalizeBoxFromVerdict(rt, slice.sliceWidth, slice.sliceHeight, slice.bbox);
            const cls = tp.classifyOcrRecognizedText(cleanText);
            return {
              text: cleanText,
              confidence: Number(rt.confidence ?? 0.9),
              bboxNorm: boxes.bboxNorm,
              slicePixelBBox: boxes.slicePixelBBox,
              canvasPixelBBox: boxes.canvasPixelBBox,
              p02Flagged: cls.flagged,
              p02Category: cls.flagged ? cls.category : null,
              p02Severity: cls.flagged ? cls.severity : null,
            };
          });

        const safeAction = resolveSafeRecommendedAction(
          d.businessRole || 'UNKNOWN',
          d.recommendedAction,
          recognizedTexts,
        );

        verdicts[idx] = {
          sliceId: slice.sliceId,
          unitId: slice.unitId,
          status: 'SUCCEEDED',
          finishReason: resp.finishReason,
          actualModelAlias: resp.actualModelAlias,
          elapsedMs,
          usage: resp.usage,
          costStatus: resp.costStatus,
          estimatedCostCny: resp.estimatedCostCny,
          businessRole: d.businessRole || 'UNKNOWN',
          recommendedAction: safeAction,
          hasOverlayBakedText: d.hasOverlayBakedText !== undefined ? Boolean(d.hasOverlayBakedText) : recognizedTexts.length > 0,
          canReplaceDirectlyAsImageSlot: safeAction === 'REPLACE_IMAGE_SLOT',
          riskLevel: d.riskLevel || (safeAction === 'REPLACE_IMAGE_SLOT' || safeAction === 'KEEP_STATIC' ? 'LOW' : 'HIGH'),
          garmentPrintTexts: Array.isArray(d.garmentPrintTexts) ? d.garmentPrintTexts : [],
          recognizedTexts,
          summary: String(d.summary || ''),
        };

        console.log(
          `[${slice.sliceId}] ${resp.actualModelAlias} | ${elapsedMs}ms | action=${safeAction} | role=${verdicts[idx].businessRole} | texts=${recognizedTexts.length} | tok=${resp.usage?.totalTokens ?? '?'} | cost=${typeof resp.estimatedCostCny === 'number' ? '¥' + resp.estimatedCostCny.toFixed(4) : resp.costStatus ?? '-'}`,
        );
      } catch (err) {
        verdicts[idx] = {
          sliceId: slice.sliceId,
          unitId: slice.unitId,
          status: 'FAILED',
          elapsedMs: Date.now() - t0,
          summary: `视觉扫描调用失败：${err instanceof Error ? err.message : String(err)}`,
          recognizedTexts: [],
          garmentPrintTexts: [],
        };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, targetSlices.length)) }, () => worker()));

  const aliases = [...new Set(verdicts.map((v) => v?.actualModelAlias).filter(Boolean))];
  const outPath = flags['out-file'] ? path.resolve(String(flags['out-file'])) : path.join(dir, 'vision-verdicts.json');
  const totalCostCny = verdicts.reduce((s, v) => s + (typeof v?.estimatedCostCny === 'number' ? v.estimatedCostCny : 0), 0);
  const pricedCount = verdicts.filter((v) => typeof v?.estimatedCostCny === 'number').length;

  const doc = {
    schemaVersion: '1.1.0',
    evaluator: `${evaluatorPrefix}:${aliases.join(',') || 'unknown'}`,
    taskType,
    maxTokens,
    coordinateSpace: policy.coordinateSpace,
    generatedAt: new Date().toISOString(),
    totals: {
      slicesScanned: verdicts.length,
      succeeded: verdicts.filter((v) => v?.status === 'SUCCEEDED').length,
      replaceableSlots: verdicts.filter((v) => v?.status === 'SUCCEEDED' && !v.hasOverlayBakedText && v.canReplaceDirectlyAsImageSlot).length,
      bakedTextSlices: verdicts.filter((v) => v?.status === 'SUCCEEDED' && v.hasOverlayBakedText).length,
      promptTokens: verdicts.reduce((s, v) => s + (v?.usage?.promptTokens || 0), 0),
      completionTokens: verdicts.reduce((s, v) => s + (v?.usage?.completionTokens || 0), 0),
      estimatedCostCny: pricedCount > 0 ? Number(totalCostCny.toFixed(6)) : null,
    },
    verdicts,
  };

  fs.writeFileSync(outPath, JSON.stringify(doc, null, 2), 'utf8');
  await cmdRenderReport({ dir, verdicts: outPath, 'embed-images': flags['embed-images'] }, ctx);

  console.log(JSON.stringify({ ok: true, command: 'gateway-scan', outPath, totals: doc.totals }, null, 2));
}

function hydrateVerdictMap(verdictsDoc, manifestSlices, classifyFn) {
  if (!verdictsDoc || !Array.isArray(verdictsDoc.verdicts)) return new Map();
  const sliceByUnit = new Map();
  for (const s of manifestSlices) {
    sliceByUnit.set(s.unitId, s);
    if (Array.isArray(s.coveredUnitIds)) {
      for (const uid of s.coveredUnitIds) sliceByUnit.set(uid, s);
    }
  }
  const sliceById = new Map(manifestSlices.map((s) => [s.sliceId, s]));
  const map = new Map();

  for (const v of verdictsDoc.verdicts) {
    if (!v) continue;
    const slice = (v.unitId && sliceByUnit.get(v.unitId)) || (v.sliceId && sliceById.get(v.sliceId));
    const keys = slice && Array.isArray(slice.coveredUnitIds) && slice.coveredUnitIds.length > 0
      ? slice.coveredUnitIds
      : [slice?.unitId || v.unitId || v.sliceId].filter(Boolean);
    if (keys.length === 0) continue;

    const normalizedTexts = (Array.isArray(v.recognizedTexts) ? v.recognizedTexts : []).map((rt) => {
      const cleanText = String(rt.text || '').trim();
      const boxes = slice
        ? normalizeBoxFromVerdict(rt, slice.sliceWidth, slice.sliceHeight, slice.bbox)
        : { bboxNorm: rt.bboxNorm ?? null, slicePixelBBox: rt.slicePixelBBox ?? null, canvasPixelBBox: rt.canvasPixelBBox ?? null };
      const cls = rt.p02Category !== undefined ? null : (classifyFn && cleanText ? classifyFn(cleanText) : null);
      return {
        ...rt,
        text: cleanText,
        bboxNorm: boxes.bboxNorm,
        slicePixelBBox: boxes.slicePixelBBox,
        canvasPixelBBox: boxes.canvasPixelBBox,
        p02Flagged: rt.p02Flagged ?? (cls ? cls.flagged : false),
        p02Category: rt.p02Category ?? (cls && cls.flagged ? cls.category : null),
        p02Severity: rt.p02Severity ?? (cls && cls.flagged ? cls.severity : null),
      };
    });

    const safeAction = resolveSafeRecommendedAction(v.businessRole, v.recommendedAction, normalizedTexts);
    const hydrated = {
      status: v.status || 'SUCCEEDED',
      ...v,
      recommendedAction: safeAction,
      recognizedTexts: normalizedTexts,
    };
    for (const k of keys) map.set(k, hydrated);
  }
  return map;
}

function resolveImgSrc(dir, relPath, embedImages) {
  if (!relPath) return null;
  if (!embedImages) return relPath;
  const abs = path.join(dir, relPath);
  if (!fs.existsSync(abs)) return relPath;
  const b64 = fs.readFileSync(abs).toString('base64');
  return `data:image/png;base64,${b64}`;
}

async function cmdRenderReport(flags, ctx) {
  const dir = path.resolve(String(flags.dir || ''));
  if (!flags.dir || !fs.existsSync(path.join(dir, 'manifest.json'))) {
    throw new Error('render-report 需要有效的 --dir（包含 manifest.json）');
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const inspection = JSON.parse(fs.readFileSync(path.join(dir, 'p02-inspection.json'), 'utf8'));
  const embedImages = Boolean(flags['embed-images']);

  let classifyFn = null;
  let buildSemanticManifestFn = null;
  try {
    const tp = await loadTemplateParser(ctx);
    classifyFn = tp.classifyOcrRecognizedText;
    buildSemanticManifestFn = typeof tp.buildSemanticManifest === 'function' ? tp.buildSemanticManifest : null;
  } catch {
    // optional
  }

  let primaryPath = flags.verdicts ? path.resolve(String(flags.verdicts)) : null;
  if (!primaryPath) {
    const autoGateway = path.join(dir, 'vision-verdicts.json');
    const autoHost = path.join(dir, 'host-vision-verdicts.json');
    if (fs.existsSync(autoGateway)) primaryPath = autoGateway;
    else if (fs.existsSync(autoHost)) primaryPath = autoHost;
  }
  const primaryDoc = primaryPath && fs.existsSync(primaryPath) ? JSON.parse(fs.readFileSync(primaryPath, 'utf8')) : null;

  const comparePath = flags.compare ? path.resolve(String(flags.compare)) : null;
  const compareDoc = comparePath && fs.existsSync(comparePath) ? JSON.parse(fs.readFileSync(comparePath, 'utf8')) : null;

  const primaryMap = hydrateVerdictMap(primaryDoc, manifest.slices, classifyFn);
  const compareMap = hydrateVerdictMap(compareDoc, manifest.slices, classifyFn);
  const sliceByUnit = new Map();
  for (const s of manifest.slices) {
    sliceByUnit.set(s.unitId, s);
    if (Array.isArray(s.coveredUnitIds)) {
      for (const uid of s.coveredUnitIds) sliceByUnit.set(uid, s);
    }
  }

  const bucketA = (inspection.buckets?.bucketA || []).map((a) => ({
    layerId: a.layerId,
    layerPath: a.layerPath,
    text: a.text,
    primaryFont: a.primaryFont,
    effectiveFontSize: a.effectiveFontSize,
    orientation: a.orientation,
    justification: a.justification,
    colorHex: a.color?.hex ?? null,
    bbox: a.canvasClippedBBox || a.bbox,
  }));

  const bucketB = (inspection.buckets?.bucketB || [])
    .filter((b) => b.kind !== 'CANVAS_BACKGROUND')
    .map((b) => ({
      layerId: b.layerId,
      layerName: b.layerName,
      layerPath: b.layerPath,
      kind: b.kind,
      slotRole: b.slotRole,
      isImageSlotCandidate: Boolean(b.isImageSlotCandidate),
      bbox: b.canvasClippedBBox || b.bbox,
    }));

  const hasLayeredContent =
    (inspection.buckets?.bucketA?.length || 0) + (inspection.buckets?.bucketB?.length || 0) > 0;
  const filteredBucketC = (inspection.buckets?.bucketC || []).filter((c) => {
    if (hasLayeredContent && (c.unitKind === 'COMPOSITE_DOCUMENT' || c.layerId === 'DOCUMENT_COMPOSITE')) {
      return false;
    }
    return true;
  });

  const bucketC = filteredBucketC.map((c) => {
    const sl = sliceByUnit.get(c.unitId);
    return {
      unitId: c.unitId,
      layerId: c.layerId,
      layerName: c.layerName,
      layerPath: c.layerPath,
      unitKind: c.unitKind || null,
      priority: c.priority,
      overlappingLiveTextCount: c.overlappingLiveTextCount || 0,
      reasons: c.reasons || [],
      bbox: c.bbox,
      sliceId: sl?.sliceId ?? null,
      sliceSrc: resolveImgSrc(dir, sl?.sliceRelPath ?? null, embedImages),
      sliceWidth: sl?.sliceWidth ?? c.bbox.width,
      sliceHeight: sl?.sliceHeight ?? c.bbox.height,
      cropSource: sl?.cropSource ?? null,
      primaryVerdict: primaryMap.get(c.unitId) ?? null,
      compareVerdict: compareMap.get(c.unitId) ?? null,
    };
  });

  // Build hydrated semantic scenarios (BRAND_OWN_PSD + EXTERNAL_REF_LINK_OR_IMAGE) with safe vision fusion
  const graphById = new Map((inspection.layerGraph || []).map((n) => [n.nodeId, n]));
  const textById = new Map((inspection.buckets?.bucketA || []).map((a) => [a.layerId, a.text]));
  const verdictByLayerId = new Map();
  for (const c of bucketC) {
    if (c.layerId && c.primaryVerdict) {
      verdictByLayerId.set(c.layerId, c.primaryVerdict);
    }
  }

  function hydrateSemanticScenario(manifestObj) {
    if (!manifestObj || !Array.isArray(manifestObj.objects)) return null;
    const objects = manifestObj.objects.map((o) => {
      const recipe = o.privateRecipe || {};
      const sourceNodeIds = Array.isArray(recipe.sourceNodeIds) ? recipe.sourceNodeIds : [];
      const layerNames = sourceNodeIds.map((id) => graphById.get(id)?.layerName).filter(Boolean);
      const layerPaths = sourceNodeIds.map((id) => graphById.get(id)?.layerPath).filter(Boolean);
      const contentTypes = sourceNodeIds.map((id) => graphById.get(id)?.contentType).filter(Boolean);
      const clipBaseId = (recipe.sources || []).find((s) => s?.clipBaseId)?.clipBaseId || null;
      const textPreview = sourceNodeIds.map((id) => textById.get(id)).filter(Boolean).join(' / ') || null;
      const matchedVerdict = sourceNodeIds.map((id) => verdictByLayerId.get(id)).find(Boolean) || null;
      const isPhotoSlot = o.class === 'EDITABLE' && /^E0[4-8]$/.test(String(o.subtype || ''));
      let visionWarning = null;
      if (isPhotoSlot && matchedVerdict) {
        if (matchedVerdict.hasOverlayBakedText || (Array.isArray(matchedVerdict.recognizedTexts) && matchedVerdict.recognizedTexts.length > 0)) {
          visionWarning = '原图含旧角标/压字，替换干净新 SKU 图即可，严禁沿用原图（仍属可编辑·图片槽位，非删除项）。';
        }
      }
      const displayTitle = textPreview
        ? textPreview.slice(0, 48)
        : (layerNames[layerNames.length - 1] || layerNames[0] || o.label || o.objectId);
      return {
        objectId: o.objectId,
        ownerModuleId: o.ownerModuleId,
        class: o.class,
        subtype: o.subtype,
        label: o.label,
        binding: o.binding,
        required: Boolean(o.required),
        reviewStatus: o.reviewStatus,
        pendingReasons: o.pendingReasons || [],
        actionOptions: o.actionOptions || [],
        bbox: recipe.bbox || null,
        operation: recipe.operation || null,
        sourceNodeIds,
        layerNames,
        layerPaths,
        contentTypes,
        clipBaseId,
        slotShape: o.slotShape || null,
        textPreview,
        displayTitle,
        visionWarning,
      };
    });
    return {
      sourceScenario: manifestObj.sourceScenario || 'BRAND_OWN_PSD',
      summary: manifestObj.summary || {},
      modules: manifestObj.modules || [],
      objects,
      rulesBundleSha256: manifestObj.rulesBundleSha256 || null,
      schemaVersion: manifestObj.schemaVersion || null,
    };
  }

  const semanticScenarios = {};
  if (inspection.semanticManifest) {
    semanticScenarios.BRAND_OWN_PSD = hydrateSemanticScenario(inspection.semanticManifest);
    if (buildSemanticManifestFn) {
      try {
        const extManifest = buildSemanticManifestFn(inspection, { sourceScenario: 'EXTERNAL_REF_LINK_OR_IMAGE' });
        semanticScenarios.EXTERNAL_REF_LINK_OR_IMAGE = hydrateSemanticScenario(extManifest);
      } catch {
        // optional
      }
    }
  }

  const fontEntries = (inspection.fontAudit?.entries || []).map((f) => ({
    postscriptName: f.postscriptName,
    displayName: f.displayName,
    status: f.status,
    visibleLayerCount: f.visibleLayerCount,
    recommendedPrimary: f.recommendedFallback?.primaryName ?? null,
    widthChangeRisk: f.widthChangeRisk ?? null,
  }));

  const lossItems = (inspection.lossReport?.items || []).slice(0, 30).map((it) => ({
    severity: it.severity,
    code: it.code,
    layerPath: it.layerPath,
    message: it.message,
  }));

  const driftReport = await runDriftCheck(ctx);
  const bm = ctx.bundleManifest || {};

  const html = buildVisualReviewHtml({
    title: manifest.title,
    generatedAt: new Date().toISOString(),
    canvasWidth: manifest.canvasWidth,
    canvasHeight: manifest.canvasHeight,
    compositeSrc: resolveImgSrc(dir, manifest.compositeRelPath, embedImages),
    compositeDownscaled: Boolean(manifest.compositeDownscaled),
    imagesEmbedded: embedImages,
    runtimeMeta: {
      mode: ctx.mode,
      bundleVersion: bm.bundleVersion ?? null,
      builtAt: bm.builtAt ?? null,
      templateParserVersion: bm.templateParserVersion ?? null,
      agPsdVersion: bm.agPsdVersion ?? null,
    },
    p02Summary: {
      schemaVersion: inspection.schemaVersion,
      semanticRulesVersion: inspection.semanticManifest?.rulesVersion ?? inspection.semanticManifest?.schemaVersion ?? null,
      status: inspection.status,
      admissionStatus: inspection.admission?.status ?? '-',
      bucketACount: bucketA.length,
      bucketBCount: bucketB.length,
      bucketCCount: bucketC.length,
      lossHigh: inspection.lossReport?.counts?.high ?? 0,
      lossMedium: inspection.lossReport?.counts?.medium ?? 0,
      lossLow: inspection.lossReport?.counts?.low ?? 0,
      fontsTotal: inspection.fontAudit?.totalFonts ?? 0,
      fontsLicenseMapped: inspection.fontAudit?.licenseRequiredMappedCount ?? 0,
      fontsUnmapped: inspection.fontAudit?.unmappedReviewRequiredCount ?? 0,
    },
    semanticScenarios,
    buckets: { bucketA, bucketB, bucketC },
    fontEntries,
    lossItems,
    primaryVerdictsMeta: primaryDoc ? { evaluator: primaryDoc.evaluator || 'primary' } : null,
    compareVerdictsMeta: compareDoc ? { evaluator: compareDoc.evaluator || 'compare' } : null,
    driftReport,
    policyMeta: {
      sourceLabel: ctx.policySourceLabel,
      coordinateSpace: ctx.policy.coordinateSpace,
    },
  });

  const outHtml = flags['out-html'] ? path.resolve(String(flags['out-html'])) : path.join(dir, 'visual-review.html');
  fs.writeFileSync(outHtml, html, 'utf8');
  if (flags.cmdExplicit) {
    console.log(JSON.stringify({ ok: true, command: 'render-report', outHtml, embedImages }, null, 2));
  }
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log([
      'CreateAll PSD Audit Skill CLI (Cross-platform Dual-Mode: Dev-Linked / Standalone Bundle)',
      '',
      'Usage (macOS / Windows / Linux, requires Node.js >= 20):',
      '  node scripts/run-audit.mjs doctor [--format json]',
      '  node scripts/run-audit.mjs prepare --psd <file.psd> --out <dir> [--max-slices 16] [--only-pure-raster] [--embed-images]',
      '  node scripts/run-audit.mjs prepare --p02-json <p02.json> --composite <comp.png> --out <dir> [--embed-images]',
      '  node scripts/run-audit.mjs gateway-scan --dir <dir> [--task OCR_CLOUD|VISION_UNDERSTANDING] [--max-tokens 8192] [--limit N] [--embed-images]',
      '  node scripts/run-audit.mjs render-report --dir <dir> [--verdicts <json>] [--compare <json2>] [--embed-images]',
      '  node scripts/run-audit.mjs drift-check [--repo <path>] [--format md|json] [--out <file>]',
    ].join('\n'));
    return;
  }

  const ctx = resolveRuntimeContext(flags);

  if (cmd === 'doctor') {
    await cmdDoctor(flags, ctx);
    return;
  }
  if (cmd === 'drift-check') {
    const report = await runDriftCheck(ctx);
    const format = String(flags.format || 'md');
    const text = format === 'json' ? JSON.stringify(report, null, 2) : formatDriftMarkdown(report);
    if (flags.out) fs.writeFileSync(path.resolve(String(flags.out)), text, 'utf8');
    console.log(text);
    return;
  }
  if (cmd === 'prepare') {
    await cmdPrepare(flags, ctx);
    return;
  }
  if (cmd === 'gateway-scan') {
    await cmdGatewayScan(flags, ctx);
    return;
  }
  if (cmd === 'render-report') {
    await cmdRenderReport({ ...flags, cmdExplicit: true }, ctx);
    return;
  }

  throw new Error(`未知子命令：${cmd}。请运行 --help 查看支持命令。`);
}

main().catch((err) => {
  console.error('[createall-psd-audit ERROR]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
