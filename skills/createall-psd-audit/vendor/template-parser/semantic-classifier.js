import { LOADED_MODULE_RULES as layout, LOADED_SEMANTIC_TAXONOMY_RULES as taxonomy, RULES_BUNDLE_SHA256 } from './rules-loader.js';
import { isSmartPhoto } from './raster-geometry.js';
import { segmentSemanticModules } from './module-segmenter.js';
const definitions = new Map(taxonomy.subtypes.map(s => [s.code, s]));
const detect = taxonomy.detection;
const pre = taxonomy.internalPreprocess;
const geometry = taxonomy.rasterGeometry;
const compact = (text) => text.normalize('NFKC').replace(/[\s【】]/g, '');
const test = (code, value) => definitions.get(code).pattern.test(value);
const matchesDuty = (code, value) => layout.modules.some(m => m.code === code && m.textPattern.test(value));
const photoTypes = taxonomy.photoDefaults;
// 同一张拼版经不同蒙版裁出的局部并非全同照片，重复判断必须包含源层内的取景范围。
function clipDigest(b) {
    const box = b.canvasClippedBBox;
    return b.pixelDigest && [b.pixelDigest, b.bbox.width, b.bbox.height, box.left - b.bbox.left,
        box.top - b.bbox.top, box.width, box.height].join('/');
}
function preprocess(r) {
    const summary = {
        hidden: 0, clippedOut: 0, offCanvas: 0, zeroArea: 0,
        emptyPixels: 0, emptyText: 0, excluded: [], revealWarnings: []
    };
    const nodes = new Map(r.layerGraph.map(n => [n.nodeId, n]));
    const z = new Map(r.layerGraph.map((n, i) => [n.nodeId, i]));
    const excluded = new Set();
    function omit(id, reason) {
        if (excluded.has(id))
            return;
        excluded.add(id);
        summary[reason]++;
        summary.excluded.push({ nodeId: id, reason });
    }
    const emptyText = new Set(r.buckets.excludedTextLayers.filter(t => t.reason === 'EMPTY_TEXT').map(t => t.layerId));
    const emptyRaster = new Set(r.buckets.bucketB.filter(b => b.rasterDecision?.provenTextFreeReason === 'FULLY_TRANSPARENT'
        || b.smartObject?.nestedContentProvenBlank && b.smartObject.previewPixelsProvenBlank).map(b => b.layerId));
    for (const n of r.layerGraph) {
        if (n.isVirtualComposite || n.nodeKind === 'GROUP')
            continue;
        const v = n.visibility.status, id = n.nodeId;
        if (v === 'CLIPPED_OUT_OF_BASE')
            omit(id, 'clippedOut');
        else if (v !== 'VISIBLE' && v !== 'VISIBILITY_UNCERTAIN')
            omit(id, 'hidden');
        else if (emptyText.has(id))
            omit(id, 'emptyText');
        else if (emptyRaster.has(id))
            omit(id, 'emptyPixels');
        else if (!n.sourceBBox.width || !n.sourceBBox.height)
            omit(id, 'zeroArea');
        else if (!n.canvasClippedBBox.width || !n.canvasClippedBBox.height)
            omit(id, 'offCanvas');
        else if (!n.effectiveClippedBBox.width || !n.effectiveClippedBBox.height)
            omit(id, 'clippedOut');
    }
    for (const t of r.buckets.excludedTextLayers)
        omit(t.layerId, t.reason === 'EMPTY_TEXT' ? 'emptyText' :
            t.reason === 'CLIPPED_OUT_OF_BASE' ? 'clippedOut' : 'hidden');
    function visible(id, box) {
        if (box.width <= 0 || box.height <= 0)
            omit(id, 'zeroArea');
        if (box.right <= 0 || box.bottom <= 0 || box.left >= r.header.width || box.top >= r.header.height)
            omit(id, 'offCanvas');
        return !excluded.has(id);
    }
    const texts = r.buckets.bucketA.filter(t => {
        if (!t.text.trim())
            omit(t.layerId, 'emptyText');
        return visible(t.layerId, t.canvasClippedBBox);
    });
    const bucketB = r.buckets.bucketB.filter(b => b.kind !== 'ADJUSTMENT_LAYER' && visible(b.layerId, b.canvasClippedBBox));
    const bucketC = r.buckets.bucketC.filter(c => c.unitKind !== 'COMPOSITE_DOCUMENT' && visible(c.layerId, c.bbox));
    const groups = r.layerGraph.filter(n => n.nodeKind === 'GROUP' && ['VISIBLE', 'VISIBILITY_UNCERTAIN'].includes(n.visibility.status));
    const items = new Map();
    for (const t of texts)
        items.set(t.layerId, { id: t.layerId, ids: [t.layerId], text: t, name: t.layerName, path: t.layerPath, box: t.canvasClippedBBox });
    const bases = new Set(bucketB.filter(b => b.kind === 'CLIPPING_MASK_CONTAINER' || b.isClippingBase).map(b => b.layerId));
    const pictures = [...bucketB, ...bucketC];
    const baseOf = (x) => x.clipBaseLayerId ?? nodes.get(x.layerId)?.clipBaseId;
    const bounds = (x) => x.tightContentBBox ?? nodes.get(x.layerId)?.effectiveClippedBBox
        ?? ('kind' in x ? x.canvasClippedBBox : x.bbox);
    // 同一图层可能同时有桶 B 元素和桶 C 扫描单元，按图层去重后再算面积。
    const children = new Map();
    for (const x of pictures) {
        const base = baseOf(x);
        if (!base || !bases.has(base))
            continue;
        const group = children.get(base) ?? new Map();
        group.set(x.layerId, bounds(x));
        children.set(base, group);
    }
    const backgrounds = new Set();
    const frames = new Set();
    const independentPhotos = pictures.filter(x => !baseOf(x) && !nodes.get(x.layerId)?.isVirtualComposite
        && ('kind' in x ? (x.kind === 'SMART_OBJECT' && isSmartPhoto(x) || x.kind === 'CLIPPING_MASK_CONTAINER' && children.has(x.layerId)) && x.slotRole !== 'BACKGROUND'
            : (x.renderRole === 'STATIC' || x.renderRole === 'SLOT') && nodes.get(x.layerId)?.contentType === 'RASTER')
        && (x.splitSubRects || bounds(x).width >= r.header.width * layout.dag.minPhotoWidthRatio
            && bounds(x).height >= r.header.width * layout.dag.minPhotoHeightRatio));
    for (const x of bucketB) {
        const box = bounds(x), clipped = children.get(x.layerId);
        if (baseOf(x) || !clipped && x.kind !== 'VECTOR_SHAPE')
            continue;
        const wide = box.width >= r.header.width * detect.backdropMinWidthRatio;
        if (!wide && clipped)
            continue;
        const windows = clipped ? [...clipped.values()] : [];
        if (clipped && windows.reduce((sum, b) => sum + b.width * b.height, 0)
            >= box.width * box.height * detect.backdropMaxClippedAreaRatio)
            continue;
        const above = (id) => (z.get(id) ?? -1) > (z.get(x.layerId) ?? -1)
            && nodes.get(id)?.visibility.status === 'VISIBLE';
        const contains = (b) => b.left >= box.left && b.right <= box.right
            && b.top >= box.top && b.bottom <= box.bottom;
        const overlap = (b) => Math.max(0, Math.min(box.right, b.right) - Math.max(box.left, b.left))
            * Math.max(0, Math.min(box.bottom, b.bottom) - Math.max(box.top, b.top));
        let outside = 0;
        for (const t of texts) {
            const b = nodes.get(t.layerId)?.effectiveClippedBBox ?? t.canvasClippedBBox;
            if (above(t.layerId) && contains(b) && windows.every(p => b.left >= p.right || b.right <= p.left
                || b.top >= p.bottom || b.bottom <= p.top))
                outside++;
            if (outside >= detect.backdropMinForegroundTexts)
                break;
        }
        const covered = outside >= detect.backdropMinForegroundTexts;
        if (wide && (covered || !clipped && independentPhotos.some(p => above(p.layerId) && contains(bounds(p))))) {
            backgrounds.add(x.layerId);
        }
        else if (!clipped && !x.clippedChildCount && x.kind === 'VECTOR_SHAPE' && (covered
            || x.vectorStyle?.strokeEnabled && outside > 0 || independentPhotos.some(p => {
            const b = bounds(p);
            return above(p.layerId) && overlap(b) >= detect.framePhotoOverlapRatio * b.width * b.height;
        })))
            frames.add(x.layerId);
    }
    for (const x of pictures) {
        const base = baseOf(x);
        const detached = base != null && backgrounds.has(base);
        const id = base && !detached && bases.has(base) ? base : x.layerId;
        const box = x.layerId === id ? bounds(x) : nodes.get(id)?.effectiveClippedBBox ?? bounds(x);
        const item = items.get(id) ?? { id, ids: [id], box, name: x.layerName, path: x.layerPath };
        if (item.text)
            continue;
        if (detached)
            item.detachedFrom = base;
        if (backgrounds.has(id))
            item.screenBackground = true;
        if (frames.has(id))
            item.frame = true;
        if (!item.ids.includes(x.layerId))
            item.ids.push(x.layerId);
        if ('kind' in x) {
            if (!item.element || x.kind === 'SMART_OBJECT' || x.layerId === id && !item.element.smartObject)
                item.element = x;
            if (x.layerId === id) {
                item.box = bounds(x);
                if (bases.has(id))
                    item.maskBase = x;
            }
            else if (x.kind === 'CLIPPED_SLOT_CONTENT' || x.kind === 'SMART_OBJECT') {
                const role = x.smartObject?.semanticRole;
                if (x.rasterDecision?.pixelVerificationStatus === 'VERIFIED' && x.pixelDigest
                    && (!role || role === 'PHOTO' || role === 'UNKNOWN'))
                    item.clippedPhoto = true;
            }
            if (x.kind === 'CLIPPED_SLOT_CONTENT' || x.kind === 'SMART_OBJECT' && (x.layerId !== id || isSmartPhoto(x))) {
                const digest = clipDigest(x);
                if (digest)
                    (item.photoDigests ??= []).push(digest);
            }
        }
        else
            item.raster = x;
        if (x.layerId !== id) {
            item.name = x.layerName;
            item.path = x.layerPath;
        }
        items.set(id, item);
    }
    const detachedBases = new Set([...backgrounds].filter(id => children.has(id)));
    return { summary, nodes, z, texts, bucketB, bucketC, groups, items: [...items.values()], detachedBases };
}
function ownerFor(box, modules) {
    const y = (box.top + box.bottom) / 2, x = (box.left + box.right) / 2;
    return [...modules].reverse().find(m => m.isEmbedded && m.top <= y && y < m.bottom && m.bounds.left <= x && x < m.bounds.right
        && box.width <= m.bounds.width && box.height <= m.bounds.height)
        ?? modules.find(m => !m.isEmbedded && m.top <= y && y < m.bottom) ?? modules[0];
}
// 两张合成色窗可能表达五个独立 SKU。按色名位置建项，共用原图引用，禁止声称可独立抠图。
function bindColorWindows(items, modules) {
    const consumed = new Set();
    for (const m of modules.filter(m => m.duty === 'M09')) {
        const local = items.filter(x => ownerFor(x.box, modules) === m);
        const labels = local.filter(x => x.text && test('E15', compact(x.text.text)));
        for (const image of local.filter(x => !x.detachedFrom && !x.screenBackground && x.raster?.renderRole === 'STATIC')) {
            // 色名常排在紧框外的底部白边，绑定范围须保留整个原窗口。
            const b = image.raster?.bbox ?? image.box;
            const row = labels.filter(x => x.box.left >= b.left && x.box.right <= b.right
                && x.box.top >= b.top && x.box.top <= b.bottom && x.ids.length === 1);
            if (row.length < 2)
                continue;
            consumed.add(image.id);
            for (const label of row)
                label.ids.push(...image.ids);
        }
    }
    return items.filter(x => !consumed.has(x.id));
}
function localComponents(items, texts, width) {
    const result = new Map();
    const range = width * layout.structure.clusterWindowWidths;
    const align = width * detect.attributeAlignmentRatio;
    const row = layout.sharedComponents.rowTolerancePx;
    const ticks = texts.filter(t => detect.attributeTick.test(compact(t.text)));
    const icons = items.filter(isSmallIcon);
    const rows = [];
    for (const t of texts) {
        const heading = compact(t.text), b = t.canvasClippedBBox;
        const key = detect.attributeHeading.exec(heading)?.[1];
        if (key) {
            const values = ticks.filter(u => {
                const p = u.canvasClippedBBox;
                return p.left >= b.right && p.left - b.right <= width * detect.attributeMaxSideGapRatio
                    && Math.abs(p.top - b.top) <= row;
            });
            if (new Set(values.map(u => compact(u.text))).size >= detect.attributeMinTicks)
                rows.push({ key, t, b, values });
        }
        if (!detect.careHeading.test(heading))
            continue;
        const body = texts.filter(u => u !== t && u.canvasClippedBBox.top >= b.bottom
            && u.canvasClippedBBox.top - b.top <= range && Math.abs(u.canvasClippedBBox.left - b.left) <= align
            && detect.careBody.test(u.text));
        if (!body.length)
            continue;
        for (const u of [t, ...body])
            result.set(u.layerId, 'E17');
        for (const icon of icons)
            if (Math.abs(icon.box.top - b.top) <= row
                && icon.box.left >= b.right && icon.box.left - b.right <= width * detect.attributeMaxSideGapRatio)
                result.set(icon.id, 'E17');
    }
    for (const { t, b, values } of rows) {
        const neighbors = rows.filter(u => Math.abs(u.b.left - b.left) <= align && Math.abs(u.b.top - b.top) <= range);
        if (new Set(neighbors.map(u => u.key)).size < layout.structure.scaleMinGroups)
            continue;
        for (const u of [t, ...values])
            result.set(u.layerId, 'E12');
    }
    // 仅成排的同规格特性图标随上方明确的功能文案重建。孤立画刷仍归装饰。
    const similar = (a, b) => Math.min(a, b) >= detect.iconSizeSimilarity * Math.max(a, b);
    for (const icon of icons) {
        if (result.has(icon.id))
            continue;
        const b = icon.box;
        const peers = icons.filter(u => Math.abs(u.box.top - b.top) <= row
            && similar(u.box.width, b.width) && similar(u.box.height, b.height));
        if (new Set(peers.map(u => u.box.left)).size < detect.iconRowMinItems)
            continue;
        if (texts.some(t => t.canvasClippedBBox.bottom <= b.top && b.top - t.canvasClippedBBox.bottom <= align
            && layout.structure.calloutPattern.test(t.text)))
            result.set(icon.id, 'E12');
    }
    return result;
}
function isSmallIcon(item) {
    const b = item.element;
    return b?.kind === 'SMART_OBJECT' && !b.clipping && item.ids.length === 1
        && Math.max(item.box.width, item.box.height) <= detect.iconMaxSidePx
        && (!b.isImageSlotCandidate || (b.opaqueRatio ?? 1) < detect.iconMaxOpaqueRatio);
}
function shapeOf(item) {
    const base = item.maskBase, pixels = item.raster ?? item.element;
    const box = base?.canvasClippedBBox ?? item.raster?.bbox ?? item.element?.canvasClippedBBox ?? item.box;
    const aspect = Math.min(box.width, box.height) / Math.max(box.width, box.height);
    if (base && geometry.roundedName.test(base.layerName))
        return 'ROUNDED_RECT';
    if (base && geometry.circleName.test(base.layerName) && aspect >= geometry.ellipseMinAspect)
        return 'CIRCLE';
    const ratio = pixels?.opaqueRatio;
    if (!base && pixels?.transparentCorners === 4 && aspect >= geometry.circleMinAspect && ratio !== undefined
        && ratio >= geometry.circleMinOpaqueRatio && ratio <= geometry.circleMaxOpaqueRatio)
        return 'CIRCLE';
    if (!base && (pixels?.transparentCorners ?? 0) >= geometry.irregularMinCorners)
        return 'IRREGULAR';
    return 'RECTANGLE';
}
const imageCodes = new Set(['E04', 'E05', 'E06', 'E07', 'E08', 'E09', 'E10']);
function hasCopyNoise(words, value) {
    const raw = words.trim().slice(0, detect.noiseScanMaxChars);
    if (detect.sizeRowPattern.test(raw))
        return false;
    const compactValue = value.slice(0, detect.noiseScanMaxChars);
    const normalized = raw.split(detect.repeatSeparatorPattern).join('');
    return detect.repeatPattern.test(compactValue)
        || normalized !== compactValue && detect.repeatPattern.test(normalized)
        || detect.truncatedCopyPattern.test(raw)
        || detect.gluedWordPattern.test(raw);
}
function classify(item, module, ctx, uniformTable) {
    const { element: b, raster: c, box, text: t } = item;
    const { duty } = module;
    const defaults = taxonomy.scenarioDefaults[ctx.scenario];
    const external = ctx.scenario === 'EXTERNAL_REF_LINK_OR_IMAGE';
    const raw = t?.text ?? item.ids.map(id => ctx.ocr.get(id)).filter(Boolean).join(' ');
    const value = compact(raw || item.name);
    const label = compact(item.name);
    const path = compact(item.path);
    const reasons = new Set();
    const ownership = 'OWNERSHIP_OR_SCENARIO_UNKNOWN', ambiguity = 'LOW_CONFIDENCE_AMBIGUITY';
    const replaceOptions = taxonomy.scenarioDefaults.EXTERNAL_REF_LINK_OR_IMAGE.actionOptions;
    const dynamic = (code) => code.startsWith('E1') && code !== 'E10';
    function decide(code, operation, options) {
        if (uniformTable && code === 'E13')
            reasons.add(ambiguity);
        const remove = code.startsWith('D');
        const op = operation ?? (dynamic(code) ? 'rebuild' : t ? 'direct' : code.startsWith('F') ? 'protected' : 'replace');
        if (remove && !reasons.size)
            reasons.add(ambiguity);
        if ((remove || op === 'rebuild') && (!t || item.ids.length > 1) || op === 'protected' && code.startsWith('E'))
            reasons.add('UNVERIFIED_CLEAN_BACKDROP');
        if (code.startsWith('E') && (c?.pixelDigest && ctx.duplicateDigests.has(c.pixelDigest)
            || item.photoDigests?.some(hash => ctx.duplicateDigests.has(hash))))
            reasons.add(ambiguity);
        return {
            code, operation: op, reasons: [...reasons], options: options ? [...options] :
                remove ? ['KEEP', 'REMOVE'] : op === 'rebuild' ? ['REBUILD'] : ['KEEP', 'REPLACE_WITH_OWN']
        };
    }
    function asset(code) {
        if (external)
            reasons.add(ownership);
        return decide(code, undefined, external ? replaceOptions : undefined);
    }
    if (item.screenBackground && item.ids.length === 1)
        return decide('F06');
    const qr = !t && Math.min(box.width, box.height) >= detect.qrMinPx && Math.max(box.width, box.height) <= detect.qrMaxPx
        && Math.min(box.width, box.height) / Math.max(box.width, box.height) >= detect.qrMinAspect
        && (detect.qrHint.test(path) || ctx.texts.some(u => test('D03', compact(u.text))
            && Math.abs(u.bbox.top - box.top) < ctx.width * layout.dag.anchorWindowWidthRatio));
    const standaloneSmart = b?.kind === 'SMART_OBJECT' && !b.clipping && !item.maskBase && !item.detachedFrom;
    const photo = !t && !item.frame && (standaloneSmart ? isSmartPhoto(b) : !!item.detachedFrom || !!item.maskBase
        || b?.isImageSlotCandidate || c && (c.renderRole === 'STATIC' || c.renderRole === 'SLOT')
        && (c.splitSubRects || box.width >= ctx.width * layout.dag.minPhotoWidthRatio && box.height >= ctx.width * layout.dag.minPhotoHeightRatio));
    const evidence = !t && (duty === 'M19' && photo || test('E10', label));
    if (evidence) {
        const optional = item.ids.some(id => ctx.optionalEvidence.has(id));
        reasons.add(ownership);
        return decide(optional ? defaults.optionalEvidence : defaults.M19, 'replace', optional ? ['REMOVE', 'UPLOAD_EVIDENCE'] : ['UPLOAD_EVIDENCE']);
    }
    if (!t && (!standaloneSmart || photo) && detect.garmentPrint.test(label))
        return decide(photoTypes[duty] ?? 'E06', 'replace');
    if (qr || test('D03', value)) {
        reasons.add(ownership);
        return decide('D03', t ? 'direct' : 'protected', replaceOptions);
    }
    if (ctx.shared.get(item.id) === 'CONTINUOUS_BACKDROP')
        return decide('F06');
    if (ctx.shared.get(item.id) === 'SECTION_DIVIDER')
        return decide('F05');
    if (t && test('F05', value))
        return decide('F05');
    if (t && detect.localCategory.test(value) && !ctx.intimate) {
        reasons.add('CATEGORY_CONFLICT');
        return decide('D12', 'direct', ['CONFIRM_CATEGORY', 'KEEP', 'REMOVE']);
    }
    const brand = detect.brand.exec(raw)?.[1] ?? detect.brand.exec(label)?.[1];
    const watermark = detect.watermark.test(value) || detect.watermark.test(label);
    const differentBrand = ctx.tenant.length > 0 && (brand || watermark)
        && !ctx.tenant.some(n => compact(brand ?? value).toLowerCase().includes(n));
    const service = test('D05', value);
    const disclaimer = detect.disclaimer.test(value) && !service;
    const ownedDuty = duty === 'M15' || duty === 'M16' || duty === 'M17';
    const applicable = ownedDuty || watermark || !!brand || service || matchesDuty('M15', value) || matchesDuty('M16', value);
    if (external && applicable && !disclaimer)
        reasons.add(ownership);
    // 全同表中单独的三位数字（如 618）仍是待重建单元格，不走促销词分支。
    if (t && uniformTable && detect.sizeCellPattern.test(value))
        return decide('E13');
    // 已知键盘序列可以跨空格，通用辅音簇必须保留词界，不能把 CM KG XL 拼成一串。
    const words = (raw || item.name).normalize('NFKC');
    if (test('D09', value) || test('D09', words) || detect.keyboardCluster.test(words)
        || t && (hasCopyNoise(words, value)
            || value.replace(/[^a-z]/gi, '').length >= detect.englishPoemMinLetters)) {
        if (watermark)
            reasons.add(ownership);
        return decide('D09', undefined, external && applicable ? replaceOptions : undefined);
    }
    if (differentBrand || test('D04', value)) {
        reasons.add(ownership);
        return decide('D04', undefined, replaceOptions);
    }
    {
        const archive = (text) => (duty === 'M05' || detect.archiveField.test(text))
            && detect.archivePrice.test(text) && !detect.promotion.test(compact(text));
        const archivePrice = t && archive(raw);
        const nearPrice = t && detect.priceNumber.test(value) && ctx.texts.some(other => other !== t && !archive(other.text)
            && test('D01', compact(other.text))
            && Math.hypot(other.bbox.left - box.left, other.bbox.top - box.top) < ctx.width * detect.priceProximityRatio);
        if (!archivePrice && (test('D01', value) || nearPrice || t && detect.promotion.test(value))) {
            reasons.add('UNVERIFIED_CLEAN_BACKDROP');
            return decide('D01', undefined, external && applicable ? replaceOptions : undefined);
        }
        if (archivePrice || t && duty === 'M05' && detect.parameterValue.test(value))
            return decide('E01');
        if ((t || raw || applicable) && test('D02', value))
            return decide('D02', undefined, external && applicable ? replaceOptions : undefined);
        for (const code of ['D06', 'D07', 'D10', 'D11', 'D12', 'D13']) {
            if (test(code, value))
                return decide(code, undefined, external && applicable ? replaceOptions : undefined);
        }
    }
    if (watermark) {
        if (!ctx.tenant.length)
            reasons.add(ownership);
        return asset(defaults.watermark);
    }
    const component = ctx.local.get(item.id);
    if (component && (t || component === 'E17' || duty === 'M04'))
        return decide(component);
    if (t && detect.composition.test(value))
        return decide(duty === 'M05' ? 'E11' : 'E03');
    if (t && test('F02', value))
        return decide('F02');
    if (brand && !ctx.tenant.length)
        reasons.add(ownership);
    if (disclaimer)
        return decide(defaults.disclaimer);
    if (applicable && (!b || photo || !b.vectorStyle)) {
        if (service)
            return asset(defaults.M17);
        if (matchesDuty('M15', value))
            return asset(defaults.M15);
        if (matchesDuty('M16', value))
            return asset(defaults.M16);
        if (ownedDuty)
            return asset(defaults[duty]);
        if (external && brand)
            return asset(defaults.watermark);
    }
    if (t) {
        if (test('F01', value) || ctx.shared.get(item.id) === 'NAV_BAR')
            return decide('F01');
        if (test('F09', value))
            return decide('F09');
        if (detect.sequenceNumber.test(value) && !['M07', 'M08'].includes(duty))
            return decide('F03');
        if (duty === 'M09' && test('E15', value))
            return decide('E15');
        if (duty === 'M07' && (layout.structure.sizeTermPattern.test(raw)
            || detect.sizeText.test(raw) || detect.sizeRowPattern.test(raw)))
            return decide('E13');
        if (duty === 'M08')
            return decide('E14');
        if (duty === 'M06')
            return decide('E12');
        if (duty === 'M14')
            return decide('E17');
        if (duty === 'M05' && t.text.includes('\n'))
            return decide(detect.parameterStructure.test(raw) ? 'E11' : 'E01');
        if (duty === 'M05' && test('E03', value))
            return decide('E11');
        if (test('E03', value))
            return decide('E03');
        if (test('E01', value) || duty === 'M05')
            return decide('E01');
        if (duty === 'M18')
            return decide(defaults.M18[0]);
        return decide('E02');
    }
    const role = b?.smartObject?.semanticRole;
    if (role === 'MEASUREMENT_DIAGRAM' || test('F08', label)
        || role === 'SIZE_TABLE' && duty === 'M07' && detect.measurementSide.test(path)) {
        if (ctx.categoryChanged || detect.measurementWithData.test(value))
            return decide('E13', 'rebuild');
        return decide('F08');
    }
    if (role === 'SIZE_TABLE')
        return decide(duty === 'M08' ? 'E14' : 'E13', 'rebuild');
    if (item.frame && item.ids.length === 1)
        return decide('F04');
    if (standaloneSmart && (!photo || isSmallIcon(item))) {
        if (b.isImageSlotCandidate && (b.layerOpacity ?? 1) < geometry.smartMinOpacity
            && (b.opaqueRatio ?? 1) < geometry.overlayMaxOpaqueRatio)
            return decide('F06');
        return decide(test('F09', label) ? 'F09' : 'F05');
    }
    if (test('E14', path) && duty !== 'M07')
        return decide('E14', 'rebuild');
    if (duty !== 'M07' && test('E13', label) && !photo)
        return decide('E13', 'rebuild');
    if (test('E11', label))
        return decide('E11', 'rebuild');
    if (test('E16', label))
        return decide('E16', 'rebuild');
    if (test('F06', label) || b?.slotRole === 'BACKGROUND' || c?.renderRole === 'BACKGROUND')
        return decide('F06');
    if (test('D13', value))
        return decide('D13', 'protected');
    if (photo) {
        if (duty === 'M18')
            return decide('D13', 'protected');
        const explicit = ['E05', 'E06', 'E07', 'E08'].find(code => test(code, label));
        const largeColorPhoto = duty === 'M09' && (item.clippedPhoto || !!c || standaloneSmart)
            && Math.min(box.width, box.height) >= ctx.width * detect.largeColorPhotoMinSideRatio
            && box.width * box.height >= ctx.width * ctx.width * detect.largeColorPhotoAreaRatio;
        const code = largeColorPhoto ? 'E06' : explicit ?? photoTypes[duty] ?? 'E06';
        const clearClip = item.maskBase?.kind === 'CLIPPING_MASK_CONTAINER' && item.clippedPhoto && imageCodes.has(code)
            && !uniformTable && (!explicit || !photoTypes[duty] || explicit === photoTypes[duty]);
        if (!clearClip && module.confidence < layout.structure.lowConfidenceThreshold)
            reasons.add(ambiguity);
        return decide(code, code === 'E15' && c ? 'protected' : dynamic(code) ? 'rebuild' : c && (c.hasActiveEffects || c.pixelVerificationStatus !== 'VERIFIED')
            ? 'protected' : 'replace');
    }
    if (test('F05', label))
        return decide('F05');
    if (test('F07', label) || ['M06', 'M07', 'M08'].includes(duty))
        return decide('F07');
    if (test('F03', label))
        return decide('F03');
    return decide(test('F04', label) || b?.kind === 'VECTOR_SHAPE' ? 'F04' : 'F05');
}
function pending(o, reason) {
    if (!o.pendingReasons.includes(reason))
        o.pendingReasons.push(reason);
    o.reviewStatus = 'PENDING_CONFIRM';
    o.privateRecipe.releaseBlocked = true;
}
function markUniformSizeTables(entries, ctx) {
    const tables = new Map();
    const flagged = new Set();
    for (const { item, module } of entries) {
        if (module.duty !== 'M07' || ctx.shared.has(item.id))
            continue;
        const raw = item.text?.text ?? item.ids.map(id => ctx.ocr.get(id)).join(' ');
        for (const token of raw.normalize('NFKC').split(/[\s,，、/|;；]+/u)) {
            if (!detect.sizeCellPattern.test(token))
                continue;
            const values = tables.get(module) ?? [];
            values.push(token);
            tables.set(module, values);
        }
    }
    for (const [module, values] of tables) {
        if (values.length < detect.uniformSizeMinCells || new Set(values).size !== 1)
            continue;
        module.evidence.push(detect.uniformSizeWarning);
        module.reviewStatus = 'PENDING_CONFIRM';
        if (!module.pendingReasons.includes('LOW_CONFIDENCE_AMBIGUITY'))
            module.pendingReasons.push('LOW_CONFIDENCE_AMBIGUITY');
        flagged.add(module.moduleId);
    }
    return flagged;
}
function markFactConflicts(items, objects, ctx) {
    const facts = new Map();
    const brands = new Map();
    for (const item of items) {
        const o = objects.get(item.id);
        if (!o)
            continue;
        const raw = item.text?.text ?? item.ids.map(id => ctx.ocr.get(id)).join(' ');
        for (const match of compact(raw).matchAll(new RegExp(detect.composition.source, 'giu'))) {
            const key = match[2], list = facts.get(key) ?? [];
            list.push({ value: Number(match[1]), object: o });
            facts.set(key, list);
        }
        const brand = detect.brand.exec(raw)?.[1]?.toLowerCase();
        if (brand) {
            const group = brands.get(brand) ?? [];
            group.push(o);
            brands.set(brand, group);
        }
    }
    for (const list of facts.values()) {
        for (const fact of list)
            if (list.some(other => other.object !== fact.object
                && Math.abs(other.value - fact.value) >= detect.compositionDelta))
                pending(fact.object, 'CROSS_FIELD_FACT_CONFLICT');
    }
    if (brands.size > 1)
        for (const group of brands.values())
            for (const o of group)
                pending(o, 'CROSS_FIELD_FACT_CONFLICT');
}
function revealRisks(item, nodes, z) {
    const box = item.box;
    const baseName = (s) => compact(s).replace(pre.copySuffixPattern, '');
    const name = baseName(item.name);
    const source = nodes[z.get(item.id) ?? -1];
    const risks = [];
    for (const n of nodes) {
        if (n.nodeKind !== 'LEAF' || n.isVirtualComposite || item.ids.includes(n.nodeId))
            continue;
        const b = n.canvasClippedBBox;
        const duplicate = name.length > 0 && baseName(n.layerName) === name;
        // Photoshop 同层级从底到顶。复制标题可能跨组且组内 z 序不同。
        const copiedTitle = duplicate && source?.parentId !== n.parentId && pre.copySuffixPattern.test(compact(item.name));
        if (!copiedTitle && (z.get(n.nodeId) ?? 0) >= (z.get(item.id) ?? 0))
            continue;
        if (b.width <= 0 || b.height <= 0 || b.left >= box.right || box.left >= b.right)
            continue;
        const gap = duplicate ? pre.revealGapPx : 0;
        if (b.top >= box.bottom + gap || box.top >= b.bottom + gap)
            continue;
        if (duplicate || pre.revealPattern.test(n.layerName) || n.contentType === 'TEXT' && n.visibility.status !== 'VISIBLE') {
            risks.push(n.nodeId);
        }
    }
    return risks;
}
export function buildSemanticManifest(inspection, options = {}) {
    const { header, admission, sourceDigest } = inspection;
    const sourceScenario = options.sourceScenario ?? 'BRAND_OWN_PSD';
    const blocked = inspection.status !== 'OK' || header.width <= 0 || header.height <= 0;
    const visualCandidates = blocked ? [] : options.visualCandidates ?? inspection.semanticManifest?.visualCandidates ?? [];
    const { summary: internalPreprocess, nodes, z, texts, bucketB, bucketC, groups, items, detachedBases } = preprocess(inspection);
    const { modules, sharedComponents, categoryCheck } = segmentSemanticModules({
        canvasWidth: blocked ? 0 : header.width,
        canvasHeight: blocked ? 0 : header.height, texts: blocked ? [] : texts, groups: blocked ? [] : groups, visualCandidates,
        // 仅分离的剪贴窗口改由子图保护。普通底块仍保留原有版面边界，避免卡片内的小字触发换题。
        bucketB: bucketB.filter(b => !detachedBases.has(b.layerId)),
        bucketC: bucketC.filter(c => !detachedBases.has(c.layerId)),
        protectedIntervals: items.filter(item => item.detachedFrom).map(item => item.box)
    });
    const objects = [];
    const summary = { EDITABLE: 0, FIXED: 0, DELETABLE: 0, total: 0, pendingConfirm: 0 };
    const reasons = new Set(admission.blockers.map(b => b.code));
    if (blocked)
        reasons.add(inspection.status);
    if (!admission.rasterCoverageComplete)
        reasons.add('RASTER_COVERAGE_INCOMPLETE');
    if (!admission.ocrCoverageComplete)
        reasons.add('OCR_COVERAGE_INCOMPLETE');
    if (admission.status !== 'ELIGIBLE_FOR_CONFIRMATION')
        reasons.add(admission.status);
    if (categoryCheck.conflict)
        reasons.add('CATEGORY_CONFLICT');
    if (!blocked && !categoryCheck.conflict) {
        const seen = new Set(), duplicateDigests = new Set();
        for (const digest of [...bucketC.map(c => c.pixelDigest), ...items.flatMap(i => i.photoDigests ?? [])]) {
            if (!digest)
                continue;
            if (seen.has(digest))
                duplicateDigests.add(digest);
            seen.add(digest);
        }
        const ocr = new Map();
        for (const hit of inspection.bucketCOcrSweep.allPendingReviewHits) {
            ocr.set(hit.layerId, (ocr.get(hit.layerId) ?? '') + ' ' + hit.text);
        }
        const ctx = {
            scenario: sourceScenario, width: header.width, texts, duplicateDigests, ocr,
            local: localComponents(items, texts, header.width),
            tenant: (options.tenantBrandNames ?? []).map(n => compact(n).toLowerCase()).filter(Boolean),
            optionalEvidence: new Set(options.optionalEvidenceNodeIds),
            categoryChanged: options.categoryChanged === true,
            intimate: texts.some(t => detect.intimateApparel.test(t.text)),
            shared: new Map(sharedComponents.flatMap(c => c.sourceNodeIds.map(id => [id, c.kind])))
        };
        const byId = new Map();
        const entries = bindColorWindows(items, modules).map(item => ({ item, module: ownerFor(item.box, modules) }));
        const uniformTables = markUniformSizeTables(entries, ctx);
        for (const { item, module: m } of entries) {
            const decision = classify(item, m, ctx, uniformTables.has(m.moduleId));
            const def = definitions.get(decision.code);
            const required = def.class === 'EDITABLE';
            const o = {
                objectId: 'object-' + item.id, ownerModuleId: m.moduleId, class: def.class, subtype: def.code,
                ...(required && !item.text && imageCodes.has(def.code) ? { slotShape: shapeOf(item) } : {}),
                label: def.name, binding: required ? m.moduleId + '.' + def.code + '.' + item.id : null, required,
                reversible: def.reversible, reviewStatus: decision.reasons.length ? 'PENDING_CONFIRM' : 'CONFIRMED',
                pendingReasons: decision.reasons, actionOptions: decision.options,
                privateRecipe: {
                    sourceNodeIds: item.ids, sourceY: [item.box.top, item.box.bottom], bbox: item.box,
                    operation: decision.operation, cleanBackdropVerified: false, releaseBlocked: decision.reasons.length > 0,
                    revealRiskNodeIds: [], sources: item.ids.map(id => {
                        const node = nodes.get(id);
                        return {
                            nodeId: id, z: z.get(id) ?? -1, clipBaseId: node?.clipBaseId ?? item.detachedFrom ?? null,
                            bbox: node?.effectiveClippedBBox ?? item.box,
                            ...(item.text && id === item.id ? { textRange: [0, item.text.text.length], transform: item.text.transform } : {})
                        };
                    })
                },
            };
            if (pre.detectRevealRisk && (def.class === 'DELETABLE' || pre.copySuffixPattern.test(compact(item.name))
                && pre.revealPattern.test(item.name))) {
                const underlyingNodeIds = revealRisks(item, inspection.layerGraph, z);
                if (underlyingNodeIds.length) {
                    pending(o, 'REVEAL_HIDDEN_CONTENT_RISK');
                    o.privateRecipe.revealRiskNodeIds = underlyingNodeIds;
                    internalPreprocess.revealWarnings.push({ objectId: o.objectId, underlyingNodeIds });
                }
            }
            if (item.ids.some(id => nodes.get(id)?.visibility.status === 'VISIBILITY_UNCERTAIN'))
                pending(o, 'LOW_CONFIDENCE_AMBIGUITY');
            byId.set(item.id, o);
        }
        markFactConflicts(items, byId, ctx);
        for (const { item, module: m } of entries) {
            const o = byId.get(item.id);
            const panels = item.ids.length === 1 && !item.element && !item.text && !item.detachedFrom
                && item.raster?.unitKind === 'STATIC_RASTER_LAYER' && !item.raster.clipping
                && o.slotShape && o.subtype !== 'E10' && o.subtype !== 'E09'
                && o.privateRecipe.operation === 'replace' ? item.raster.splitSubRects : undefined;
            if (panels) {
                for (const [index, bbox] of panels.entries()) {
                    const suffix = '-' + (index + 1);
                    objects.push({ ...o, objectId: o.objectId + suffix, binding: o.binding + suffix, slotShape: 'RECTANGLE',
                        actionOptions: [...o.actionOptions], pendingReasons: [...o.pendingReasons],
                        privateRecipe: { ...o.privateRecipe, bbox, sourceY: [bbox.top, bbox.bottom], sourceNodeIds: [item.id],
                            sources: o.privateRecipe.sources.map(source => ({ ...source, bbox })), revealRiskNodeIds: [...o.privateRecipe.revealRiskNodeIds] } });
                }
            }
            else
                objects.push(o);
            m.counts[o.class] += panels?.length ?? 1;
            summary[o.class] += panels?.length ?? 1;
        }
        if (!objects.length)
            reasons.add('NO_SEMANTIC_OBJECTS');
    }
    summary.total = objects.length;
    for (const o of objects) {
        if (o.reviewStatus === 'PENDING_CONFIRM')
            summary.pendingConfirm++;
        for (const reason of o.pendingReasons)
            reasons.add(reason);
        if (o.required && o.privateRecipe.operation === 'protected')
            reasons.add('REQUIRED_EDIT_UNAVAILABLE');
    }
    for (const m of modules)
        for (const reason of m.pendingReasons)
            reasons.add(reason);
    return {
        schemaVersion: 'p02-semantic.v2.1', sourceDigest, rulesDigest: RULES_BUNDLE_SHA256,
        rulesVersion: taxonomy.schemaVersion, confirmationVersion: 0, sourceScenario,
        canvasWidth: header.width, canvasHeight: header.height, admissionStatus: admission.status,
        rasterCoverage: admission.rasterCoverage, ocrCoverageComplete: admission.ocrCoverageComplete,
        status: blocked ? 'BLOCKED' : categoryCheck.conflict ? 'CATEGORY_CONFLICT' : 'READY',
        categoryCheck, modules, sharedComponents, objects, internalPreprocess, summary, visualCandidates,
        releaseGate: { blocked: reasons.size > 0, reasons: [...reasons] }
    };
}
//# sourceMappingURL=semantic-classifier.js.map