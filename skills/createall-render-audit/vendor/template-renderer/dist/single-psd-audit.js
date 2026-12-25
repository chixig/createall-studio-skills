import { readFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { inspectPsdFile } from '@createall-studio/template-parser';
import { createChromeSession } from './cdp-chrome.js';
import { outputWriter } from './cli/golden-input.js';
import { renderP03HtmlReport } from './html-report.js';
import { irEvidence } from './p03-report-data.js';
import { psdInspectionToTemplateIR } from './psd-adapter.js';
import { extractPsdScreenBackdrops } from './psd-raster-extractor.js';
import { auditPsdWidth, preparePsdAssets } from './psd-render-audit.js';
function previewFormat(bytes) {
    if (bytes.toString('hex', 0, 8) === '89504e470d0a1a0a')
        return 'png';
    if (bytes.toString('hex', 0, 3) === 'ffd8ff')
        return 'jpeg';
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
        return 'webp';
    if (bytes.toString('ascii', 0, 4) === 'GIF8')
        return 'gif';
    throw new Error('Expected a PNG, JPEG, WebP or GIF preview');
}
function summarize(run) {
    const layers = run.liveView.screens.flatMap(s => s.layers);
    return { width: run.width, screenCount: run.screens.length,
        textCount: run.screens.reduce((n, s) => n + s.domTextCount, 0),
        imageSlotCount: layers.filter(l => l.slotKind === 'IMAGE_SLOT').length,
        decorationCount: layers.filter(l => l.slotKind === 'DECORATION').length,
        protectedScreenCount: run.screens.filter(s => s.renderMode === 'STATIC_PROTECTED').length,
        fallbackScreens: run.fallbackScreens, sliceCount: run.slices.length, cutViolations: run.cutViolations,
        maxSliceBytes: run.qa ? Math.max(...run.slices.map(s => s.byteLength)) : null,
        within1024Kb: run.qa ? run.slices.every(s => s.byteLength <= 1024 * 1024) : null,
        brokenImageCount: run.qa?.brokenImages.length ?? null, layoutQaPassed: run.qa?.layoutQaPassed ?? null };
}
export async function runSinglePsdRenderAudit(options) {
    const widths = [...new Set(options.widths ?? [750, 790])];
    const first = widths[0];
    if (!first || widths.some(w => w !== 750 && w !== 790))
        throw new Error('Expected at least one width of 750 or 790');
    const { psdPath, previewPath, runtimeMeta } = options;
    const out = resolve(options.outDir), write = outputWriter(out);
    const file = basename(psdPath), slug = basename(file, extname(file)).replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'PSD';
    const inspection = await inspectPsdFile(psdPath);
    const ir = psdInspectionToTemplateIR(inspection, { templateCode: slug });
    if (ir.status === 'BLOCKED')
        throw new Error('PSD inspection failed: ' + ir.parseError);
    const embeddedImages = options.embedImages ? {} : undefined;
    let preview = '', assetCount = 0;
    async function storePreview(bytes) {
        const type = previewFormat(bytes);
        preview = 'preview.' + (type === 'jpeg' ? 'jpg' : type);
        if (embeddedImages)
            embeddedImages[preview] = 'data:image/' + type + ';base64,' + bytes.toString('base64');
        else
            await write(preview, bytes);
    }
    if (previewPath)
        await storePreview(await readFile(previewPath));
    const renders = [];
    if (ir.status === 'READY') {
        let composite;
        const native = extractPsdScreenBackdrops(await readFile(psdPath), ir, first, {
            onCompositePng: previewPath ? undefined : png => { composite = png; },
        });
        if (composite) {
            await storePreview(composite);
            composite = undefined;
        }
        const assets = await preparePsdAssets(native, out, 'assets', write, embeddedImages);
        assetCount = assets.assetCount;
        const chrome = options.skipSlice ? undefined : await createChromeSession({ executablePath: options.chromePath });
        try {
            for (const width of widths)
                renders.push(await auditPsdWidth(ir, width, assets, chrome));
            if (chrome?.blockedRequests.length)
                throw new Error('Unexpected non-local requests during PSD render');
        }
        finally {
            await chrome?.close();
        }
    }
    const desktop = ir.widthTrees[1200];
    const sample = { ...irEvidence(ir), id: slug, slug, role: 'SINGLE', relativePath: file,
        format: inspection.header.format === 'PSB' ? 'PSB' : 'PSD', width: ir.sourceCanvasWidth, height: ir.sourceCanvasHeight,
        difficulty: inspection.difficulty, preview, status: ir.status, specialFormatReason: ir.specialFormatReason,
        degradationSummary: ir.degradationSummary, desktop: desktop ? { width: 1200, contentWidth: desktop.contentWidth,
            scale: desktop.scale, screenCount: desktop.screens.length } : null, renders };
    const summary = { status: sample.status, specialFormatReason: sample.specialFormatReason, sampleSlug: slug,
        reportPath: join(out, 'render-review.html'), manifestPath: join(out, 'manifest.json'), assetCount,
        embedImages: Boolean(embeddedImages), sliceStatus: ir.status === 'SPECIAL_FORMAT' ? 'NOT_APPLICABLE' :
            options.skipSlice ? 'SKIPPED' : 'AUDITED', renders: renders.map(summarize) };
    const manifest = { schemaVersion: 'p03-single.v1', generatedAt: new Date().toISOString(), ...summary,
        runtimeMeta, file, sourceDigest: ir.sourceDigest, irSha256: ir.irSha256, width: sample.width, height: sample.height,
        preview: preview ? (embeddedImages ? 'EMBEDDED' : preview) : null,
        audits: renders.map(({ liveView, ...audit }) => ({ ...audit, ...(embeddedImages ? {} : { liveView }) })) };
    await write('render-review.html', renderP03HtmlReport({ samples: [sample], embeddedImages }));
    await write('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
    return summary;
}
//# sourceMappingURL=single-psd-audit.js.map