import { box, compileIr, createIr, dutyFor, emptyComplexity, fontPreview } from './ir-compiler.js';
import { hexColor, positive, safeAssetPath, sanitizeSvg } from './markup.js';
import { RENDERER_RULES } from './rules-loader.js';
const { layout } = RENDERER_RULES.renderPolicy;
function geometry(r) {
    if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.y) || r.x < 0 || r.y < 0)
        throw new Error('invalid_geometry');
    positive(r.width, 'width');
    positive(r.height, 'height');
}
function contains(parent, child) {
    return parent.x <= child.x && parent.y <= child.y &&
        child.x + child.width <= parent.x + parent.width && child.y + child.height <= parent.y + parent.height;
}
export function validateImageBinding(binding, frame) {
    safeAssetPath(binding.src);
    const { image, crop, protectedRegions } = binding;
    geometry(crop);
    if (!image)
        throw new Error('invalid_geometry');
    positive(image.width, 'image width');
    positive(image.height, 'image height');
    positive(frame.width, 'frame width');
    positive(frame.height, 'frame height');
    if (!contains({ ...image, x: 0, y: 0 }, crop))
        throw new Error('crop_outside_image');
    if (Math.abs(crop.width / crop.height - frame.width / frame.height) > 0.0001)
        throw new Error('crop_aspect_mismatch');
    if (!Array.isArray(protectedRegions) || !['head', 'product'].every(role => protectedRegions.some(r => r.role === role))) {
        throw new Error('protected_regions_required');
    }
    for (const region of protectedRegions) {
        geometry(region);
        if (!contains(crop, region))
            throw new Error(`protected_region_clipped:${region.role}`);
    }
}
export function figmaTemplateToTemplateIR(doc, binding, options = {}) {
    if (!doc.templateHash || (binding && binding.templateHash !== doc.templateHash))
        throw new Error('Wrong templateHash');
    if (binding && (!binding.values || typeof binding.values !== 'object' || Array.isArray(binding.values))) {
        throw new Error('Invalid binding values');
    }
    const ids = new Set(), slots = new Set(), fonts = new Set();
    for (const frame of doc.frames) {
        if (frame.type !== 'FRAME' || frame.width !== doc.width || !['AUTO_LAYOUT', 'ABSOLUTE'].includes(frame.layoutMode)) {
            throw new Error('Invalid FRAME');
        }
        positive(frame.height, 'frame height');
        for (const n of frame.children) {
            if (!n.id || ids.has(n.id))
                throw new Error(`Duplicate or missing node id: ${n.id}`);
            ids.add(n.id);
            if (n.slotId !== undefined) {
                if (!n.slotId || slots.has(n.slotId) || (n.type !== 'TEXT' && n.type !== 'IMAGE'))
                    throw new Error('Invalid slotId');
                slots.add(n.slotId);
            }
            if (n.type === 'TEXT' && n.fontPostscriptName)
                fonts.add(n.fontPostscriptName);
        }
    }
    for (const id of Object.keys(binding?.values ?? {}))
        if (!slots.has(id))
            throw new Error(`Unknown slot ${id}`);
    const ir = createIr({ templateCode: doc.templateCode, templateVersionId: doc.templateVersionId, ...options }, {
        sourceType: 'FIGMA', sourceDigest: doc.templateHash, sourceCanvasWidth: doc.width,
        sourceCanvasHeight: doc.frames.reduce((h, f) => h + f.height, 0), status: 'READY',
        admission: null, lossReport: null, specialFormatReason: null, parseError: null,
    }, [...fonts].map(name => fontPreview(name)), [...fonts]);
    let top = 0;
    const screens = doc.frames.map((frame, i) => {
        const sourceTop = top;
        top += frame.height;
        const gapPx = frame.gapPx ?? 0;
        if (!Number.isFinite(gapPx) || gapPx < 0)
            throw new Error('Invalid gap');
        const duty = dutyFor(i + 1, options, frame.role, frame.visualDuty);
        const nodes = frame.children.map((n) => {
            geometry(n.bbox);
            const { x, y, width, height } = n.bbox;
            const value = n.slotId && binding && Object.hasOwn(binding.values, n.slotId) ? binding.values[n.slotId] : undefined;
            const bound = value !== undefined;
            const base = { layerId: n.id, sourceLayerId: null, layerPath: `${frame.id}/${n.id}`, slotId: n.slotId,
                bbox: box(x, y, x + width, y + height), opacity: n.opacity ?? 1 };
            if (!(base.opacity >= 0 && base.opacity <= 1))
                throw new Error('Invalid opacity');
            switch (n.type) {
                case 'TEXT': {
                    if (bound && (typeof value !== 'string' || !value.trim()))
                        throw new Error('Invalid text binding');
                    const font = fontPreview(n.fontPostscriptName ?? '');
                    const fontSizePx = positive(n.fontSizePx ?? layout.defaultFontSizePx, 'fontSizePx');
                    return {
                        ...base, kind: 'TEXT', text: typeof value === 'string' ? value : n.text, isTemplateSample: !bound,
                        fontPostscriptName: n.fontPostscriptName ?? null, cssFontFamily: font.cssFontFamily,
                        fontWeight: positive(n.fontWeight ?? font.fontWeight, 'fontWeight'), fontSizePx,
                        lineHeightPx: positive(n.lineHeightPx ?? fontSizePx * layout.lineHeightRatio, 'lineHeightPx'),
                        colorHex: hexColor(n.colorHex ?? layout.textHex), justification: n.justification ?? 'left',
                        orientation: 'horizontal', rotationDeg: 0, isSkewed: false, isMirrored: false, hasEffects: false,
                        warpStyle: null, runs: [], renderVisibleInDom: true, overlayMode: 'DOM_TEXT',
                    };
                }
                case 'IMAGE': {
                    if (bound && (typeof value !== 'object' || value === null))
                        throw new Error('Expected protected image binding');
                    if (value !== undefined)
                        validateImageBinding(value, n.bbox);
                    const assetRef = value ? value.src : n.src === undefined ? undefined : safeAssetPath(n.src);
                    return { ...base, kind: 'IMAGE', assetRef, binding: structuredClone(value), isTemplateSample: !bound,
                        visualDuty: { ...(n.visualDuty ?? duty) } };
                }
                case 'VECTOR':
                case 'SVG': return { ...base, kind: 'STATIC', svgMarkup: sanitizeSvg(n.svgMarkup) };
                case 'COMPONENT':
                    if (n.componentId === 'CMP-01')
                        return { ...base, kind: 'COMPONENT', componentId: n.componentId, props: structuredClone(n.props) };
                    if (n.componentId === 'CMP-02')
                        return { ...base, kind: 'COMPONENT', componentId: n.componentId, props: structuredClone(n.props) };
                    throw new Error('Unknown component');
                default: throw new Error('Unknown Figma node');
            }
        });
        return { ...duty, sourceTop, sourceBottom: top, layoutKind: frame.layoutMode === 'AUTO_LAYOUT' ? 'FLOW' : 'ABSOLUTE',
            gapPx, backgroundHex: hexColor(frame.backgroundHex ?? layout.backgroundHex), renderMode: 'EDITABLE_DOM',
            complexity: emptyComplexity(), degradationReasons: [], nodes };
    });
    return compileIr(ir, screens);
}
//# sourceMappingURL=figma-adapter.js.map