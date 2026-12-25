import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkTaobao, saveSlices, strictPdd } from './cli/audit.js';
import { sha256 } from './hash.js';
import { buildPsdLiveView, renderHtmlFromTemplateIR } from './html-builder.js';
/** The raster is native PSD resolution. Both width trees reference the same encoded bytes. */
export async function preparePsdAssets(native, root, directory, write, embedded) {
    const paths = new Map(), backgrounds = new Map();
    async function add(bytes, digest) {
        const known = paths.get(digest);
        if (known)
            return known;
        const path = `${directory}/${digest}.png`;
        if (embedded)
            embedded[path] = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64');
        else
            await write(path, bytes);
        paths.set(digest, path);
        return path;
    }
    for (const b of native) {
        backgrounds.set(b.screenIndex, await add(b.png, sha256(b.png)));
        for (const layer of b.layers)
            await add(layer.png, layer.sha256);
    }
    const relative = (i, target) => {
        const file = target === 'backdrop' ? backgrounds.get(i) : paths.get(target.sha256);
        if (!file)
            throw new Error('Missing native layer asset on screen ' + i);
        return file;
    };
    const browser = (i, target) => {
        const path = relative(i, target);
        return embedded?.[path] ?? pathToFileURL(join(root, path)).href;
    };
    return { relative, browser, assetCount: paths.size,
        forWidth: (width) => native.map(b => b.width === width ? b : { ...b, width }) };
}
export async function auditPsdWidth(ir, width, assets, chrome, writeSlices) {
    const tree = ir.widthTrees[width], backdrops = assets.forWidth(width);
    if (!tree || tree.screens.length !== backdrops.length)
        throw new Error('Width tree screen mismatch');
    const fallbackReasons = {};
    for (const b of backdrops)
        if (b.fallbackReason)
            fallbackReasons[b.screenIndex] = b.fallbackReason;
    const screens = tree.screens.map(s => ({
        screenIndex: s.screenIndex, renderMode: s.renderMode, sourceTop: s.sourceTop, sourceBottom: s.sourceBottom,
        domTextCount: s.textNodes.filter(t => t.overlayMode === 'DOM_TEXT').length,
        protectedTextCount: s.textNodes.filter(t => t.overlayMode === 'BACKDROP_PROTECTED').length,
        degradationReasons: s.degradationReasons, fallbackReason: fallbackReasons[s.screenIndex] ?? null,
    }));
    const liveView = buildPsdLiveView(ir, { width, backdrops, assetUrlResolver: assets.relative });
    const base = { width, liveView, screens, fallbackScreens: Object.keys(fallbackReasons).map(Number), fallbackReasons };
    if (!chrome)
        return { ...base, qa: null, slices: [], cutViolations: null,
            sliceRulesDetailMaxKb: null, enforcedMaxKb: null, taobaoTmall: null };
    const html = renderHtmlFromTemplateIR(ir, { width, backdrops, assetUrlResolver: assets.browser });
    const result = await chrome.renderAndSliceWithChrome(html, { width, ...strictPdd });
    const { qa, cutViolations, sliceRulesDetailMaxKb, enforcedMaxKb } = result;
    if (qa.brokenImages.length || qa.screenBounds.length !== screens.length + 1) {
        throw new Error('Missing PSD content: ' + ir.templateCode + '/' + width);
    }
    const slices = await saveSlices(writeSlices, `renders/${ir.templateCode}/${width}`, width, result);
    return { ...base, qa, slices, cutViolations, sliceRulesDetailMaxKb, enforcedMaxKb, taobaoTmall: checkTaobao(slices) };
}
//# sourceMappingURL=psd-render-audit.js.map