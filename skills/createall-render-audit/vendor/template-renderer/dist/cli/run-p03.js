#!/usr/bin/env node
import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { FROZEN_P02_GOLDEN_MANIFEST, validateFrozenGoldenManifest } from '@createall-studio/template-parser';
import { createChromeSession } from '../cdp-chrome.js';
import { auditPsdWidth, preparePsdAssets } from '../psd-render-audit.js';
import { renderP03HtmlReport } from '../html-report.js';
import { irEvidence, reportMetrics } from '../p03-report-data.js';
import { psdInspectionToTemplateIR } from '../psd-adapter.js';
import { extractPsdScreenBackdrops } from '../psd-raster-extractor.js';
import { verifyWrittenSlices } from './audit.js';
import { completeDemos, longCopyDemo } from './demos.js';
import { assertSeparateRoots, checkedPath, loadInspection, outputRoot, outputWriter, readChecked, verifySummary } from './golden-input.js';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const widths = [750, 790];
const json = (value) => JSON.stringify(value, null, 2) + '\n';
async function runMember(chrome, write, out, corpus, p02, member) {
    const { entry, slug, previewRel } = member;
    const inspection = await loadInspection(p02, member);
    const ir = psdInspectionToTemplateIR(inspection, { templateCode: slug });
    const preview = 'previews/' + slug + '.jpg';
    const jpg = await readChecked(corpus, previewRel);
    if (jpg.toString('hex', 0, 3) !== 'ffd8ff')
        throw new Error('Expected original JPG: ' + previewRel);
    await write(preview, jpg);
    const common = { id: entry.id, slug, role: entry.role, relativePath: entry.relPath, format: entry.expectedFormat,
        width: entry.expectedWidth, height: entry.expectedHeight, difficulty: inspection.difficulty, preview };
    if (entry.expectedFormat === 'PSB') {
        if (ir.status !== 'SPECIAL_FORMAT' || ir.specialFormatReason !== 'PSB_FORMAT_DEFERRED_TO_SIDECAR' ||
            ir.screens.length || Object.keys(ir.widthTrees).length)
            throw new Error('PSB isolation failed');
        const sample = { ...common, ...irEvidence(ir), status: ir.status, specialFormatReason: ir.specialFormatReason,
            degradationSummary: ir.degradationSummary, desktop: null, renders: [] };
        return { sample };
    }
    if (inspection.status !== 'OK' || ir.status !== 'READY')
        throw new Error('PSD was not admitted: ' + slug);
    const desktop = ir.widthTrees[1200];
    if (!desktop || desktop.contentWidth !== 1000)
        throw new Error('Invalid desktop content width: ' + slug);
    const native = extractPsdScreenBackdrops(await readChecked(corpus, entry.relPath), ir, 750);
    const assets = await preparePsdAssets(native, out, `live/${slug}/assets`, write);
    const renders = [];
    let longCopy;
    for (const width of widths) {
        renders.push(await auditPsdWidth(ir, width, assets, chrome, write));
        if (entry.id === 'G01' && width === 750)
            longCopy = await longCopyDemo(chrome, write, ir, native, assets.browser);
    }
    const sample = { ...common, ...irEvidence(ir), status: ir.status, specialFormatReason: null,
        degradationSummary: ir.degradationSummary, desktop: { width: 1200, contentWidth: desktop.contentWidth,
            scale: desktop.scale, screenCount: desktop.screens.length }, renders };
    return { sample, longCopy };
}
async function verifyOutputs(out, samples, demos) {
    const metrics = reportMetrics(samples);
    if (metrics.psdCount !== 8 || metrics.specialFormatCount !== 1 || metrics.renderCount !== 16 ||
        !metrics.sliceCount || metrics.sliceCount !== metrics.within1024KbCount || metrics.cutViolations) {
        throw new Error('P03 totals failed verification');
    }
    for (const sample of samples) {
        if (sample.format === 'PSB') {
            const path = join(out, 'renders', sample.slug);
            const existing = await lstat(path).catch((error) => {
                if (error.code !== 'ENOENT')
                    throw error;
                return null;
            });
            if (existing)
                throw new Error('Unexpected PSB rendering directory: ' + path);
        }
        for (const run of sample.renders) {
            const names = new Set(run.slices.map(s => basename(s.file ?? '')));
            const files = await readdir(join(out, 'renders', sample.slug, String(run.width)));
            if (files.some(file => !names.has(file) && /\.jpe?g$/i.test(file))) {
                throw new Error('Stale slice detected. Choose a clean --out-dir.');
            }
            await verifyWrittenSlices(out, run.slices);
        }
    }
    for (const demo of [demos.longCopy.before, demos.longCopy.after, demos.figma])
        await verifyWrittenSlices(out, demo.slices);
    return metrics;
}
async function main() {
    const { values } = parseArgs({ options: {
            'corpus-root': { type: 'string', default: FROZEN_P02_GOLDEN_MANIFEST.defaultCorpusRootDir },
            'p02-dir': { type: 'string', default: join(repo, 'eval/reports/p02') },
            'out-dir': { type: 'string', default: join(repo, 'eval/reports/p03') },
            'chrome-path': { type: 'string' }, help: { type: 'boolean', short: 'h' },
        } });
    if (values.help) {
        console.log('report:p03 [--corpus-root DIR] [--p02-dir DIR] [--out-dir DIR] [--chrome-path FILE]');
        return;
    }
    const corpus = await realpath(values['corpus-root']), p02 = await realpath(values['p02-dir']);
    assertSeparateRoots(corpus, p02);
    const out = await outputRoot(values['out-dir'], corpus, p02);
    const validation = validateFrozenGoldenManifest(FROZEN_P02_GOLDEN_MANIFEST, corpus, { verifyRealPathOnDisk: true });
    if (!validation.canonicalBaselineMatched || !validation.physicalRealPathChecked)
        throw new Error('Unverified manifest');
    const summary = JSON.parse((await readChecked(p02, 'summary.json')).toString('utf8'));
    const members = verifySummary(summary, validation);
    for (const member of members) {
        await checkedPath(p02, member.jsonFile);
        try {
            await checkedPath(corpus, member.previewRel);
        }
        catch (error) {
            throw new Error('Missing or unsafe original preview JPG: ' + member.previewRel, { cause: error });
        }
    }
    const write = outputWriter(out);
    const samples = [];
    let longCopy, demos;
    const chrome = await createChromeSession({ executablePath: values['chrome-path'] });
    let primaryError;
    try {
        for (const member of members) {
            const result = await runMember(chrome, write, out, corpus, p02, member);
            samples.push(result.sample);
            if (result.longCopy)
                longCopy = result.longCopy;
            await write(member.jsonFile, json(result.sample));
            console.log(`[${member.entry.id}] ${member.slug} · ${result.sample.status} · ${result.sample.renders.map(r => r.width + 'px × ' + r.slices.length).join(' / ') || result.sample.specialFormatReason}`);
        }
        if (!longCopy)
            throw new Error('Missing G01 long copy demo');
        demos = await completeDemos(chrome, write, longCopy, 'G01');
    }
    catch (error) {
        primaryError = error;
        throw error;
    }
    finally {
        try {
            await chrome.close();
        }
        catch (closeError) {
            if (primaryError)
                console.error('Chrome cleanup warning after error:', closeError);
            else
                throw closeError;
        }
    }
    if (chrome.blockedRequests.length)
        throw new Error('Offline gate blocked requests: ' + chrome.blockedRequests.length);
    const totals = await verifyOutputs(out, samples, demos);
    const report = {
        schemaVersion: 'p03-batch.v1', generatedAt: new Date().toISOString(), manifestVersion: validation.sanitizedManifest.manifestVersion,
        manifestSha256: validation.manifestSha256, blindTestIsolationVerified: validation.canonicalBaselineMatched && validation.physicalRealPathChecked,
        physicalRealPathChecked: validation.physicalRealPathChecked, samples, demos, chromeCleanupVerified: true,
        blockedRequests: chrome.blockedRequests,
    };
    const html = renderP03HtmlReport(report);
    await write('summary.json', json({ ...report, totals }));
    await write('index.html', html);
    console.log(`P03 · ${totals.psdCount} PSD / ${totals.specialFormatCount} PSB · ${totals.renderCount} 次渲染 · ` +
        `${totals.within1024KbCount}/${totals.sliceCount} 片 ≤ 1024 KB · ${totals.cutViolations} 切字违规 · ` +
        `布局通过 ${totals.layoutQaPassedCount}/${totals.renderCount} · 发布通过 ${totals.publicationPassedCount}/${totals.renderCount} · ` +
        `${chrome.blockedRequests.length} 拦截请求 · Chrome 进程组已回收\n${join(out, 'index.html')}`);
}
main().catch((error) => {
    console.error('P03 batch failed', error);
    process.exitCode = 1;
});
//# sourceMappingURL=run-p03.js.map