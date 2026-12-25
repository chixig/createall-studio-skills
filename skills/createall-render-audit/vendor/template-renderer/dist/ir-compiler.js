import { canonicalSha256 } from './hash.js';
import { RENDERER_RULES } from './rules-loader.js';
import { SUPPORTED_WIDTHS } from './types.js';
const { fontFallback, renderPolicy: { layout, autoQa } } = RENDERER_RULES;
const OFFLINE_LATIN_STACKS = [
    [/Impact/i, "'Impact', 'Arial Black', 'PingFang SC', sans-serif"],
    [/DIN|Condensed|Narrow/i, "'DIN Alternate', 'Avenir Next Condensed', 'Arial Narrow', 'PingFang SC', sans-serif"],
    [/Penumbra|Futura|Avenir|CenturyGothic|Montserrat/i, "'Futura', 'Avenir Next', 'Helvetica Neue', 'PingFang SC', sans-serif"],
    [/Verdana|Arial|Helvetica|Ebrima|Calibri|Tahoma/i, "'Helvetica Neue', 'Verdana', 'Arial', 'PingFang SC', sans-serif"],
    [/Elephant|Didot|Bodoni|Georgia|Times|Baskerville|ARDECODE/i, "'Didot', 'Baskerville', 'Georgia', 'Songti SC', serif"],
    [/Fixedsys|Courier|Consolas|Menlo/i, "'Menlo', 'Courier', 'PingFang SC', monospace"],
];
const ALL_OFFLINE_STACKS = new Set([
    ...Object.values(fontFallback.offlineLocalCssStacks),
    ...OFFLINE_LATIN_STACKS.map(([, stack]) => stack),
]);
export function isAllowedCssFontStack(stack) {
    return ALL_OFFLINE_STACKS.has(stack);
}
export function resolveOfflineCssStack(postscriptName, fallbackId) {
    for (const [pattern, stack] of OFFLINE_LATIN_STACKS) {
        if (pattern.test(postscriptName))
            return stack;
    }
    return fontFallback.offlineLocalCssStacks[fallbackId];
}
export function round2(n) {
    return Math.round(n * 100) / 100;
}
export function inferFontWeight(postscriptName) {
    if (/UltraLight|Thin|Hairline|Xian|CXH|g6/i.test(postscriptName))
        return 200;
    if (/Light|XiHei|SHS.*Light|Xi(?![a-z])/i.test(postscriptName))
        return 300;
    if (/Heavy|Black|Impact|ExtraBold|UltraBold|TeHei/i.test(postscriptName))
        return 800;
    if (/Bold|DHJW|ZHK|DHK|TH(?:-|$)/i.test(postscriptName))
        return 700;
    if (/SemiBold|DemiBold|CHJW|CuHei/i.test(postscriptName))
        return 600;
    if (/Medium|Zhong|b1gj|M(?:-|$)/i.test(postscriptName))
        return 500;
    return 400;
}
export function fontPreview(name, suggested, weight) {
    const mapping = fontFallback.commercial_to_open_mappings.find(rule => rule.postscript_prefixes.some(prefix => name.startsWith(prefix)));
    const direct = Object.keys(fontFallback.bundled_open_fonts).find(id => name.startsWith(id));
    const fallbackId = mapping?.primary ?? direct ?? suggested ?? fontFallback.default_unmatched.primary;
    const resolvedWeight = weight ?? inferFontWeight(name);
    const allowed = [...new Set([...fontFallback.bundled_open_fonts[fallbackId].weights, 200, 300, 400, 500, 600, 700, 800, 900])];
    const fontWeight = allowed.reduce((a, b) => Math.abs(b - resolvedWeight) < Math.abs(a - resolvedWeight) ? b : a);
    return { postscriptName: name, fallbackId, cssFontFamily: resolveOfflineCssStack(name, fallbackId),
        fontWeight, status: 'PREVIEW_SUBSTITUTED_UNCONFIRMED', requiresHumanConfirm: fontFallback.requires_human_confirm };
}
export function box(left, top, right, bottom) {
    return { left, top, right, bottom, width: right - left, height: bottom - top };
}
export function emptyComplexity() {
    return { highRiskLossCount: 0, smartObjectCount: 0, clippingMaskCount: 0, adjustmentLayerCount: 0,
        complexTextCount: 0, hasNonNormalBlend: false, hasCompositeOnlyBucketC: false };
}
export function dutyFor(index, options, role = 'CONTENT', source) {
    return { screenIndex: index, role, nonDegradable: false, mustBeIndependentAsset: false,
        ...source, ...options.screens?.find(s => s.screenIndex === index) };
}
export function createIr(options, meta, previews, fonts) {
    return {
        ...meta, irVersion: 'p03.ir.v1',
        templateCode: options.templateCode ?? `TPL-${meta.sourceType}-${meta.sourceDigest.slice(0, 16)}`,
        templateVersionId: options.templateVersionId ?? meta.sourceDigest,
        layoutMode: options.layoutMode ?? 'LONG_SCROLL', supportedWidthsPx: SUPPORTED_WIDTHS,
        screens: [], widthTrees: {}, tableStyleGenes: structuredClone(options.tableStyleGenes ?? []),
        requiredPostscriptFonts: [...new Set(fonts)].sort(),
        fontFallbackPolicy: { allowSilentReplacement: fontFallback.allow_silent_replacement,
            requiresHumanConfirm: fontFallback.requires_human_confirm, previewMappings: previews },
        sampleNodesFlaggedCount: 0, degradationSummary: { EDITABLE_DOM: 0, HYBRID_STATIC_BACKDROP: 0, STATIC_PROTECTED: 0 },
        irSha256: '',
    };
}
export function hashTemplateIR(ir) {
    const { irSha256: _hash, ...payload } = ir;
    return canonicalSha256(payload);
}
function compileTree(ir, source, width) {
    const contentWidth = width === 1200 ? layout.desktopContentWidthPx : width;
    const scale = contentWidth / ir.sourceCanvasWidth;
    const px = (n) => Math.round(n * scale);
    const prec = (n) => round2(n * scale);
    const size = (n) => Math.max(1, prec(n));
    const warnings = [];
    let cursor = 0;
    const screens = source.map((s) => {
        const top = cursor;
        // Snap shared edges once, including fractional mobile scales.
        cursor = Math.max(top + 1, px(s.sourceBottom));
        const nodes = s.nodes.map((n) => {
            const b = n.bbox;
            const x = px(b.left), y = px(b.top + s.sourceTop) - top;
            const bbox = box(x, y, Math.max(x + 1, px(b.right)), Math.max(y + 1, px(b.bottom + s.sourceTop) - top));
            if (n.kind !== 'TEXT')
                return { ...n, bbox };
            const fontSizePx = size(n.fontSizePx);
            const runs = n.runs.map(run => ({ ...run,
                effectiveFontSize: run.effectiveFontSize === null ? null : size(run.effectiveFontSize),
                leading: run.leading !== null && run.leading > 0 ? size(run.leading) : null,
                baselineShift: prec(run.baselineShift),
            }));
            if ([fontSizePx, ...runs.map(r => r.effectiveFontSize ?? fontSizePx)].some(v => v < autoQa.minFontSizeFloorPx)) {
                warnings.push(`FONT_BELOW_FLOOR:${n.layerId}`);
            }
            return { ...n, bbox, fontSizePx, lineHeightPx: size(n.lineHeightPx), runs,
                ...(n.boxWidthPx === undefined ? {} : { boxWidthPx: Math.max(1, prec(n.boxWidthPx)) }),
                ...(n.inkOffsetYPx === undefined ? {} : { inkOffsetYPx: prec(n.inkOffsetYPx) }),
            };
        });
        return { ...s, top, height: cursor - top, gapPx: px(s.gapPx), nodes,
            textNodes: nodes.filter((n) => n.kind === 'TEXT'),
            degradationReasons: [...s.degradationReasons] };
    });
    return { width, height: cursor, contentWidth, contentLeft: Math.floor((width - contentWidth) / 2), scale, screens, warnings };
}
export function compileIr(ir, screens) {
    if (ir.status === 'READY') {
        if (!screens.length || !Number.isSafeInteger(ir.sourceCanvasWidth) || ir.sourceCanvasWidth <= 0 ||
            !Number.isSafeInteger(ir.sourceCanvasHeight) || ir.sourceCanvasHeight <= 0)
            throw new Error('Invalid source canvas');
        for (const s of screens) {
            const { screenIndex, role, nonDegradable, mustBeIndependentAsset, expectedShotType, forbidCropFromFullBody, sameFashionModelRequired } = s;
            ir.screens.push({ screenIndex, role, nonDegradable, mustBeIndependentAsset, expectedShotType,
                forbidCropFromFullBody, sameFashionModelRequired });
            ir.degradationSummary[s.renderMode]++;
            ir.sampleNodesFlaggedCount += s.nodes.filter(n => 'isTemplateSample' in n && n.isTemplateSample).length;
        }
        for (const width of SUPPORTED_WIDTHS)
            ir.widthTrees[width] = compileTree(ir, screens, width);
    }
    ir.irSha256 = hashTemplateIR(ir);
    return ir;
}
//# sourceMappingURL=ir-compiler.js.map