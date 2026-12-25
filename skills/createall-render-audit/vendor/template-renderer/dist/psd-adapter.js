import { box, compileIr, createIr, dutyFor, emptyComplexity, fontPreview } from './ir-compiler.js';
import { RENDERER_RULES } from './rules-loader.js';
const { degradation: limits, layout } = RENDERER_RULES.renderPolicy;
const SUPPORTED_EFFECT_KEYS = new Set(['solidFill', 'stroke', 'dropShadow']);
const TINY_SMART_OBJECT_MIN_SIDE = 32;
const TINY_SMART_OBJECT_MIN_AREA = 2500;
const SLIVER_OVERLAP_PX = 4;
const visible = (status) => status === 'VISIBLE' || status === 'VISIBILITY_UNCERTAIN';
const hasArea = (b) => Boolean(b && b.width > 0 && b.height > 0);
const intersects = (b, start, end) => b.bottom > start && b.top < end && b.width > 0 && b.height > 0;
const meaningfulOverlap = (b, start, end) => {
    if (!intersects(b, start, end))
        return false;
    const ov = Math.min(b.bottom, end) - Math.max(b.top, start);
    return ov > SLIVER_OVERLAP_PX || ov >= b.height * 0.25;
};
const nonNormal = (mode) => !['normal', 'pass through', 'passThrough'].includes(mode);
const isTinyBox = (b, canvasW, canvasH) => canvasW >= 100 && canvasH >= 100 &&
    Boolean(b && (Math.min(b.width, b.height) < TINY_SMART_OBJECT_MIN_SIDE || b.width * b.height < TINY_SMART_OBJECT_MIN_AREA));
const hasUnsupportedEffect = (effects) => effects.some(e => !SUPPORTED_EFFECT_KEYS.has(e));
const SUPPORTED_BLEND_MODES = new Set(['normal', 'pass through', 'passThrough', 'multiply', 'screen', 'overlay', 'darken', 'lighten']);
const stripTrailingBreaks = (s) => s.replace(/(?:[\r\n][ \t]*)+$/g, '');
function complex(t) {
    const nonBlankRuns = t.runs.filter(r => r.textSlice.trim().length > 0);
    const badRunColor = nonBlankRuns.some(r => !r.fillColor?.hex || r.colorOrigin === 'UNRESOLVED');
    return Math.abs(t.rotationDeg) > limits.complexTextRotationThresholdDeg || t.isSkewed || t.isMirrored ||
        t.isDegenerateTransform || Boolean(t.warpStyle && t.warpStyle !== 'none') || hasUnsupportedEffect(t.activeEffects) ||
        !t.color?.hex || t.colorOrigin === 'UNRESOLVED' || badRunColor ||
        t.styleRunMalformed || t.cssApproximationRisk || t.clipping || t.isClippingBase || nonNormal(t.blendMode);
}
function mergeIntervals(boxes) {
    const sorted = boxes
        .filter(b => b.height > 0 && b.width > 0)
        .map(b => ({ top: b.top, bottom: b.bottom }))
        .sort((a, b) => a.top - b.top);
    const merged = [];
    for (const item of sorted) {
        const last = merged.at(-1);
        if (last && item.top < last.bottom)
            last.bottom = Math.max(last.bottom, item.bottom);
        else
            merged.push(item);
    }
    return merged;
}
function pickPointInGap(lo, hi, target, soft) {
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    if (hi <= lo)
        return { y: Math.round(lo), avoidsSoft: !soft.some(s => s.top < lo && lo < s.bottom) };
    let free = [{ top: lo, bottom: hi }];
    for (const s of soft) {
        if (s.bottom <= lo || s.top >= hi)
            continue;
        const next = [];
        for (const f of free) {
            if (s.bottom <= f.top || s.top >= f.bottom) {
                next.push(f);
                continue;
            }
            if (s.top > f.top)
                next.push({ top: f.top, bottom: s.top });
            if (s.bottom < f.bottom)
                next.push({ top: s.bottom, bottom: f.bottom });
        }
        free = next;
        if (!free.length)
            break;
    }
    if (free.length) {
        let bestY = Math.round(clamp(target, free[0].top, free[0].bottom));
        let bestDist = Math.abs(bestY - target);
        for (const f of free) {
            const y = Math.round(clamp(target, f.top, f.bottom));
            const d = Math.abs(y - target);
            if (d < bestDist) {
                bestDist = d;
                bestY = y;
            }
        }
        return { y: bestY, avoidsSoft: true };
    }
    return { y: Math.round(clamp(target, lo, hi)), avoidsSoft: false };
}
/**
 * Splits a vertical canvas along natural gaps between merged hard blocks (text + bucketB + bucketC photos).
 * Overlapping or side-by-side elements form a single indivisible block so portraits and photo pairs are never halved.
 */
function boundaries(height, hard, soft) {
    const { targetScreenMinHeightPx: min, targetScreenMaxHeightPx: max } = limits;
    const hardBlocks = mergeIntervals(hard);
    const softBlocks = mergeIntervals(soft);
    const gaps = [];
    if (hardBlocks.length) {
        if (hardBlocks[0].top > 0)
            gaps.push({ top: 0, bottom: Math.floor(hardBlocks[0].top) });
        for (let i = 0; i + 1 < hardBlocks.length; i++) {
            const gStart = Math.max(0, Math.ceil(hardBlocks[i].bottom));
            const gEnd = Math.min(height, Math.floor(hardBlocks[i + 1].top));
            if (gEnd >= gStart)
                gaps.push({ top: gStart, bottom: gEnd });
        }
        if (hardBlocks.at(-1).bottom < height)
            gaps.push({ top: Math.ceil(hardBlocks.at(-1).bottom), bottom: height });
    }
    else {
        gaps.push({ top: 0, bottom: height });
    }
    const edges = [0];
    let start = 0;
    while (height - start > max) {
        const lower = start + min;
        const upper = start + max;
        const target = Math.max(lower, Math.min(upper, height - min));
        const candidates = [];
        for (const g of gaps) {
            const lo = Math.max(g.top, lower);
            const hi = Math.min(g.bottom, upper);
            if (hi < lo)
                continue;
            // Clamp to tail-safe region when available inside the same gap.
            const safeHi = Math.min(hi, height - min);
            const tailSafe = safeHi >= lo;
            const chosen = tailSafe
                ? pickPointInGap(lo, safeHi, target, softBlocks)
                : pickPointInGap(lo, hi, target, softBlocks);
            if (chosen.y > start && chosen.y < height) {
                candidates.push({ y: chosen.y, width: g.bottom - g.top, avoidsSoft: chosen.avoidsSoft, tailSafe });
            }
        }
        let cut;
        if (candidates.length) {
            const tailPool = candidates.filter(c => c.tailSafe);
            const pool = tailPool.length ? tailPool : candidates;
            let best = pool[0];
            let bestScore = -Infinity;
            for (const s of pool) {
                const distPenalty = Math.abs(target - s.y) / Math.max(1, max);
                const gapBonus = Math.min(40, s.width) / 40 * 0.45;
                const softBonus = s.avoidsSoft ? 0.35 : 0;
                const score = softBonus + gapBonus - distPenalty;
                if (score > bestScore) {
                    bestScore = score;
                    best = s;
                }
            }
            cut = best.y;
        }
        else {
            // No safe gap inside [lower, upper]: find the merged hard block covering `upper` and keep it whole.
            const covering = hardBlocks.find(b => b.top < upper && upper < b.bottom);
            if (covering) {
                const blockEnd = Math.min(height, Math.ceil(covering.bottom));
                if (blockEnd > start)
                    cut = blockEnd;
            }
            else {
                const nextBlock = hardBlocks.find(b => b.bottom > upper);
                if (nextBlock)
                    cut = Math.min(height, Math.ceil(nextBlock.bottom));
            }
        }
        const next = cut ?? Math.min(height, upper);
        // If jumping leaves only a tiny fragment (< min) with no safe seam before it, merge into this final screen.
        if (next < height && height - next < min && !candidates.length) {
            start = height;
            edges.push(height);
            break;
        }
        start = next <= start ? Math.min(height, upper) : Math.min(height, next);
        edges.push(start);
    }
    if (start < height)
        edges.push(height);
    return edges;
}
export function psdInspectionToTemplateIR(inspection, options = {}) {
    if (inspection.schemaVersion !== 'p02.v4')
        throw new Error(`Unsupported schemaVersion: ${inspection.schemaVersion}`);
    const { header, buckets, lossReport, admission, sourceDigest, specialFormatReason, parseError, fontAudit } = inspection;
    const status = inspection.status === 'OK' ? 'READY' : inspection.status === 'SPECIAL_FORMAT' ? 'SPECIAL_FORMAT' : 'BLOCKED';
    const previews = fontAudit.entries.map(entry => fontPreview(entry.postscriptName, entry.recommendedFallback?.primaryId, entry.recommendedFallback?.recommendedWeight));
    const ir = createIr(options, { sourceType: 'PSD', sourceCanvasWidth: header.width, sourceCanvasHeight: header.height,
        sourceDigest, status, specialFormatReason, parseError, lossReport: structuredClone(lossReport),
        admission: structuredClone(admission) }, previews, fontAudit.requiredVisibleFonts);
    ir.layerCatalog = Object.fromEntries([
        ...buckets.bucketC.filter(c => c.layerId !== 'DOCUMENT_COMPOSITE').map(c => [c.layerId, { bucket: 'C', kind: c.unitKind, renderRole: c.renderRole }]),
        ...buckets.bucketB.filter(b => b.layerId !== 'DOCUMENT_COMPOSITE').map(b => [b.layerId, { bucket: 'B', kind: b.kind, slotRole: b.slotRole, isImageSlotCandidate: b.isImageSlotCandidate,
                renderRole: b.rasterDecision?.renderRole }]),
    ]);
    if (status !== 'READY')
        return compileIr(ir, []);
    if (!Number.isSafeInteger(header.height) || header.height <= 0)
        throw new Error('Invalid PSD height');
    const lookup = new Map(previews.map(p => [p.postscriptName, p]));
    const resolve = (name) => lookup.get(name ?? '') ?? fontPreview(name ?? '');
    const graph = inspection.layerGraph.filter(n => visible(n.visibility.status));
    const texts = buckets.bucketA.filter(t => visible(t.visibilityStatus));
    const elements = buckets.bucketB.filter(b => visible(b.visibilityStatus));
    const rasterUnits = buckets.bucketC.filter(c => c.layerId !== 'DOCUMENT_COMPOSITE' && c.unitKind !== 'COMPOSITE_DOCUMENT');
    // Build effectiveClippedBBox lookup so unclipped overflow bounds of clipped children never fuse screens or leak masks.
    const effectiveBounds = new Map();
    const graphById = new Map();
    for (const n of graph) {
        graphById.set(n.nodeId, n);
        effectiveBounds.set(n.nodeId, hasArea(n.effectiveClippedBBox) ? n.effectiveClippedBBox : n.canvasClippedBBox);
    }
    const layerBounds = new Map();
    for (const n of graph)
        layerBounds.set(n.nodeId, effectiveBounds.get(n.nodeId) ?? n.canvasClippedBBox);
    for (const n of texts)
        layerBounds.set(n.layerId, n.canvasClippedBBox);
    for (const n of elements) {
        const eff = effectiveBounds.get(n.layerId);
        layerBounds.set(n.layerId, hasArea(eff) ? eff : n.canvasClippedBBox);
    }
    for (const c of rasterUnits) {
        const eff = effectiveBounds.get(c.layerId);
        layerBounds.set(c.layerId, hasArea(eff) ? eff : c.bbox);
    }
    const effectiveBoxOf = (id, fallback) => {
        const eff = effectiveBounds.get(id);
        return hasArea(eff) ? eff : fallback;
    };
    const isFullCanvasBackdrop = (b) => b.height >= header.height * 0.85;
    const hard = [
        ...texts.map(t => t.canvasClippedBBox),
        ...elements
            .filter(e => e.kind !== 'CANVAS_BACKGROUND' && e.kind !== 'ADJUSTMENT_LAYER')
            .map(e => effectiveBoxOf(e.layerId, e.canvasClippedBBox))
            .filter(b => hasArea(b) && !isFullCanvasBackdrop(b)),
        ...graph
            .filter(n => n.nodeKind === 'LEAF' && (n.clippedChildIds.length > 0 || n.contentType === 'SMART_OBJECT'))
            .map(n => effectiveBoxOf(n.nodeId, n.canvasClippedBBox))
            .filter(b => hasArea(b) && !isFullCanvasBackdrop(b)),
        ...rasterUnits
            .map(c => effectiveBoxOf(c.layerId, c.bbox))
            .filter(b => hasArea(b) && !isFullCanvasBackdrop(b)),
    ].sort((a, b) => a.top - b.top);
    const soft = [
        ...hard,
        ...elements
            .filter(e => e.kind !== 'CANVAS_BACKGROUND' && e.kind !== 'ADJUSTMENT_LAYER')
            .map(e => effectiveBoxOf(e.layerId, e.canvasClippedBBox))
            .filter(b => hasArea(b) && !isFullCanvasBackdrop(b)),
    ];
    const edges = options.layoutMode === 'FIXED_CARD' ? [0, header.height] : boundaries(header.height, hard, soft);
    const screens = [];
    for (const [i, start] of edges.entries()) {
        const end = edges[i + 1];
        if (end === undefined)
            break;
        const inside = (b) => intersects(b, start, end);
        const hit = (b) => meaningfulOverlap(b, start, end);
        const a = texts.filter(t => inside(t.canvasClippedBBox));
        const b = elements.filter(e => {
            if (e.kind === 'ADJUSTMENT_LAYER' && e.clipBaseLayerId) {
                const baseRect = layerBounds.get(e.clipBaseLayerId);
                return Boolean(baseRect && hit(baseRect));
            }
            if (e.kind === 'ADJUSTMENT_LAYER' && !hasArea(e.canvasClippedBBox)) {
                return e.adjustmentScope === 'DOCUMENT_STACK';
            }
            return hit(effectiveBoxOf(e.layerId, e.canvasClippedBBox));
        });
        const relations = graph.filter(g => {
            if (g.contentType === 'ADJUSTMENT') {
                if (g.clipBaseId) {
                    const baseRect = layerBounds.get(g.clipBaseId);
                    return Boolean(baseRect && hit(baseRect));
                }
                return !hasArea(g.canvasClippedBBox) && !g.clipBaseId;
            }
            return hit(effectiveBoxOf(g.nodeId, g.canvasClippedBBox));
        });
        const stats = emptyComplexity();
        stats.complexTextCount = a.filter(complex).length;
        stats.highRiskLossCount = lossReport.items.filter(r => {
            if (!r.visible || r.severity !== 'HIGH')
                return false;
            if (r.code === 'FONT_SUBSTITUTES_USED' || r.code === 'SMART_OBJECT')
                return false;
            if (!r.layerId)
                return true;
            const bounds = layerBounds.get(r.layerId);
            if (!bounds)
                return false;
            if (r.code === 'SMART_OBJECT_FILTER' && isTinyBox(bounds, header.width, header.height))
                return false;
            if (r.code === 'NON_NORMAL_BLEND_MODE') {
                const node = graphById.get(r.layerId);
                if (node && SUPPORTED_BLEND_MODES.has(node.blendMode))
                    return false;
            }
            return hit(bounds);
        }).length;
        const smart = new Set(), masks = new Set(), adjustments = new Set();
        for (const g of relations) {
            const gb = effectiveBoxOf(g.nodeId, g.canvasClippedBBox);
            if (g.contentType === 'SMART_OBJECT' && !isTinyBox(gb, header.width, header.height))
                smart.add(g.nodeId);
            if (g.clippedChildIds.length) {
                // Only count clipping bases whose effective visible children actually overlap this screen.
                const hasVisibleChildHere = g.clippedChildIds.some(cid => {
                    const cb = layerBounds.get(cid);
                    return cb && hasArea(cb) && hit(cb);
                });
                if (hasVisibleChildHere)
                    masks.add(g.nodeId);
            }
            if (g.clipBaseId) {
                const baseNode = graphById.get(g.clipBaseId);
                const baseRect = layerBounds.get(g.clipBaseId);
                if (baseNode && baseRect && hit(baseRect))
                    masks.add(g.clipBaseId);
            }
            if (g.contentType === 'ADJUSTMENT') {
                if (g.clipBaseId) {
                    const baseRect = layerBounds.get(g.clipBaseId);
                    if (baseRect && hit(baseRect))
                        adjustments.add(g.nodeId);
                }
                else {
                    adjustments.add(g.nodeId);
                }
            }
        }
        for (const e of b) {
            const eb = effectiveBoxOf(e.layerId, e.canvasClippedBBox);
            if ((e.kind === 'SMART_OBJECT' || e.smartObject) && !isTinyBox(eb, header.width, header.height))
                smart.add(e.layerId);
            if ((e.isClippingBase || e.kind === 'CLIPPING_MASK_CONTAINER') && hit(eb))
                masks.add(e.layerId);
            if (e.clipBaseLayerId) {
                const baseRect = layerBounds.get(e.clipBaseLayerId);
                if (baseRect && hit(baseRect))
                    masks.add(e.clipBaseLayerId);
            }
        }
        for (const e of elements) {
            if (e.kind !== 'ADJUSTMENT_LAYER')
                continue;
            if (e.clipBaseLayerId) {
                const baseRect = layerBounds.get(e.clipBaseLayerId);
                if (baseRect && hit(baseRect))
                    adjustments.add(e.layerId);
            }
            else if (e.adjustmentScope === 'DOCUMENT_STACK' ||
                e.affectedNodeIds.some(id => {
                    const bounds = layerBounds.get(id);
                    return bounds && hit(bounds);
                })) {
                adjustments.add(e.layerId);
            }
            else if (hit(effectiveBoxOf(e.layerId, e.canvasClippedBBox))) {
                adjustments.add(e.layerId);
            }
        }
        stats.smartObjectCount = smart.size;
        stats.clippingMaskCount = masks.size;
        stats.adjustmentLayerCount = adjustments.size;
        stats.hasNonNormalBlend = [...a, ...b, ...relations].some(n => nonNormal(n.blendMode));
        // P02 also includes a document-wide OCR scan when all raster layers are available.
        stats.hasCompositeOnlyBucketC = admission.rasterCoverage !== 'LAYERED_COMPLETE' || !admission.rasterCoverageComplete;
        const reasons = [];
        if (lossReport.omittedBySeverity.high > 0)
            reasons.push('DOCUMENT_OMITTED_HIGH_LOSS');
        if (stats.complexTextCount >= limits.complexTextProtectedMinCount)
            reasons.push('COMPLEX_TEXT');
        if (stats.highRiskLossCount >= limits.screenHighRiskProtectedMinCount)
            reasons.push('HIGH_RISK_LOSS');
        if (stats.smartObjectCount >= limits.screenSmartObjectProtectedMinCount)
            reasons.push('SMART_OBJECTS');
        if (stats.clippingMaskCount >= limits.screenClippingMaskProtectedMinCount)
            reasons.push('CLIPPING_MASKS');
        if (stats.adjustmentLayerCount >= limits.adjustmentLayerProtectedMinCount)
            reasons.push('ADJUSTMENT_LAYER');
        if (stats.hasCompositeOnlyBucketC)
            reasons.push('COMPOSITE_ONLY');
        if (b.some(e => hasUnsupportedEffect(e.activeEffects)) || relations.some(g => hasUnsupportedEffect(g.effectiveActiveEffects))) {
            reasons.push('ACTIVE_EFFECTS');
        }
        let renderMode = reasons.length ? 'STATIC_PROTECTED' : 'EDITABLE_DOM';
        if (!reasons.length) {
            if (stats.smartObjectCount >= limits.smartObjectHybridMinCount)
                reasons.push('SMART_OBJECT_BACKDROP');
            if (stats.clippingMaskCount >= limits.clippingMaskHybridMinCount)
                reasons.push('CLIPPING_BACKDROP');
            if (stats.hasNonNormalBlend)
                reasons.push('BLEND_BACKDROP');
            if (reasons.length)
                renderMode = 'HYBRID_STATIC_BACKDROP';
        }
        const editable = renderMode !== 'STATIC_PROTECTED';
        const local = (r) => box(r.left, r.top - start, r.right, r.bottom - start);
        const nodes = a.map((t) => {
            const text = stripTrailingBreaks(t.text);
            const primarySize = (t.hasMixedFontSizes
                ? t.maxEffectiveFontSize ?? t.effectiveFontSize
                : t.effectiveFontSize ?? t.maxEffectiveFontSize) ?? t.runs[0]?.effectiveFontSize ?? layout.defaultFontSizePx;
            const isMultiline = /[\r\n]/.test(text);
            const font = resolve(t.primaryFont);
            const scaleY = Math.abs(t.scaleY) > 0.01 ? Math.abs(t.scaleY) : 1;
            function resolveLeading(rawLeading, fs) {
                if (isMultiline && rawLeading !== null && rawLeading !== undefined && rawLeading > 0) {
                    return Math.max(fs * 1.05, Math.min(rawLeading * scaleY, fs * 2.5));
                }
                return fs * layout.lineHeightRatio;
            }
            const lineHeightPx = resolveLeading(t.runs[0]?.leading, primarySize);
            const trimmedEnd = text.length;
            const mappedRuns = t.runs
                .filter(r => r.startUtf16 < trimmedEnd)
                .map(r => {
                const endUtf16 = Math.min(r.endUtf16, trimmedEnd);
                const textSlice = text.slice(r.startUtf16, endUtf16);
                const p = resolve(r.fontName);
                const runWeight = r.fauxBold ? Math.min(900, Math.max(600, p.fontWeight + 150)) : p.fontWeight;
                return {
                    ...r, endUtf16, textSlice,
                    leading: resolveLeading(r.leading, r.effectiveFontSize ?? primarySize),
                    fillColor: structuredClone(r.fillColor), cssFontFamily: p.cssFontFamily, fontWeight: runWeight,
                };
            });
            const firstRun = mappedRuns.find(r => r.textSlice.trim().length > 0) ?? mappedRuns[0];
            const fauxBold = Boolean(firstRun?.fauxBold);
            const fauxItalic = Boolean(firstRun?.fauxItalic);
            const nodeWeight = fauxBold ? Math.min(900, Math.max(600, font.fontWeight + 150)) : font.fontWeight;
            return {
                kind: 'TEXT', layerId: t.layerId, sourceLayerId: t.sourceLayerId, layerPath: t.layerPath,
                text, isTemplateSample: t.isTemplateSample,
                bbox: local(box(t.bbox.left, t.bbox.top, t.bbox.right, t.bbox.bottom)),
                fontPostscriptName: t.primaryFont,
                cssFontFamily: font.cssFontFamily, fontWeight: nodeWeight, fontSizePx: primarySize,
                lineHeightPx, colorHex: t.color?.hex ?? null,
                opacity: t.opacity * t.fillOpacity * (t.color?.a ?? 1), justification: t.justification, orientation: t.orientation,
                rotationDeg: t.rotationDeg, isSkewed: t.isSkewed, isMirrored: t.isMirrored, hasEffects: t.hasEffects,
                warpStyle: t.warpStyle, runs: mappedRuns,
                renderVisibleInDom: editable, overlayMode: editable ? 'DOM_TEXT' : 'BACKDROP_PROTECTED',
                fauxBold, fauxItalic, isPsdSource: true,
            };
        });
        for (const e of b) {
            // Spanning scenery is painted per band, but its logical identity has just one owner.
            if (effectiveBoxOf(e.layerId, e.canvasClippedBBox).top < start)
                continue;
            const base = { layerId: e.layerId, sourceLayerId: e.sourceLayerId, layerPath: e.layerPath,
                bbox: local(effectiveBoxOf(e.layerId, e.bbox)), opacity: e.opacity * e.fillOpacity };
            nodes.push(e.isImageSlotCandidate ? { ...base, kind: 'IMAGE', isTemplateSample: true } : { ...base, kind: 'STATIC' });
        }
        const background = b.find(e => e.kind === 'CANVAS_BACKGROUND')?.rasterDecision?.provenSolidColorHex;
        screens.push({ ...dutyFor(i + 1, options), sourceTop: start, sourceBottom: end,
            layoutKind: 'ABSOLUTE', gapPx: 0, backgroundHex: background ?? layout.backgroundHex, renderMode,
            complexity: stats, degradationReasons: reasons, nodes });
    }
    return compileIr(ir, screens);
}
//# sourceMappingURL=psd-adapter.js.map