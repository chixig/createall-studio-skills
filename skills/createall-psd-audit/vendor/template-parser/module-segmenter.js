import { LOADED_MODULE_RULES as defaults, LOADED_SEMANTIC_TAXONOMY_RULES as taxonomy } from './rules-loader.js';
import { isSmartPhoto } from './raster-geometry.js';
const compact = (s) => s.replace(/[\s【】]/g, '');
const heading = (s) => s.replace(/[\s/\\[\]【】·•|-]/gu, '');
const mid = (b) => (b.top + b.bottom) / 2;
const byTop = (a, b) => a.top - b.top;
const rawBoxOf = (x) => 'canvasClippedBBox' in x ? x.canvasClippedBBox : x.bbox;
const boxOf = (x) => x.tightContentBBox ?? rawBoxOf(x);
function isPhoto(x, w, dag) {
    const b = boxOf(x);
    if ('kind' in x && x.kind === 'SMART_OBJECT' && !x.isClippingBase && !isSmartPhoto(x))
        return false;
    return (x.splitSubRects || b.width >= w * dag.minPhotoWidthRatio && b.height >= w * dag.minPhotoHeightRatio)
        && ('kind' in x ? x.isImageSlotCandidate || x.kind === 'CLIPPING_MASK_CONTAINER' || x.kind === 'SMART_OBJECT'
            : x.renderRole === 'STATIC' || x.renderRole === 'SLOT');
}
const overlap = (a, b) => a.top < b.bottom && b.top < a.bottom;
function rect(left, top, right, bottom) {
    return { left, top, right, bottom, width: right - left, height: bottom - top };
}
export function extractVisualCutCandidates(compositeRgba, width, height, rules = defaults) {
    if (!compositeRgba || width <= 0 || height <= 0 || compositeRgba.length < width * height * 4)
        return [];
    const v = rules.visual;
    const cols = v.sampleColumns - 2 * v.trimEdgeColumns;
    const offsets = Array.from({ length: cols }, (_, i) => 4 * Math.floor((i + v.trimEdgeColumns + 0.5) * width / v.sampleColumns));
    const minBand = Math.max(v.minFlatBandHeightPx, width * v.minFlatBandHeightRatio);
    const cuts = [];
    let start = -1;
    function closeBand(y) {
        if (start >= 0 && y - start >= minBand && (start > 0 || y < height)) {
            cuts.push({ y: Math.floor((start + y) / 2), kind: 'flat' });
        }
        start = -1;
    }
    for (let y = 0; y < height; y++) {
        const row = 4 * y * width;
        let r0 = 255, g0 = 255, b0 = 255, r1 = 0, g1 = 0, b1 = 0, jumps = 0;
        for (const dx of offsets) {
            const p = row + dx, q = p - 4 * width;
            const r = compositeRgba[p], g = compositeRgba[p + 1], b = compositeRgba[p + 2];
            r0 = Math.min(r0, r);
            g0 = Math.min(g0, g);
            b0 = Math.min(b0, b);
            r1 = Math.max(r1, r);
            g1 = Math.max(g1, g);
            b1 = Math.max(b1, b);
            if (y && Math.max(Math.abs(r - compositeRgba[q]), Math.abs(g - compositeRgba[q + 1]), Math.abs(b - compositeRgba[q + 2])) >= v.jumpChannelDiffMin)
                jumps++;
        }
        if (jumps / cols >= v.jumpColumnRatioMin) {
            closeBand(y);
            cuts.push({ y, kind: 'jump' });
        }
        if (Math.max(r1 - r0, g1 - g0, b1 - b0) <= v.flatChannelRangeMax) {
            if (start < 0)
                start = y;
        }
        else
            closeBand(y);
    }
    closeBand(height);
    const out = [];
    for (const cut of cuts.sort((a, b) => a.y - b.y)) {
        const last = out.at(-1);
        if (!last || cut.y - last.y > width * v.dedupeDistanceWidthRatio)
            out.push(cut);
        else if (cut.kind === 'flat' && last.kind === 'jump')
            out[out.length - 1] = cut;
    }
    return out;
}
export function checkPageCategoryConsistency(texts, groups, rules = defaults) {
    const guard = rules.categoryGuard;
    const apparel = new Set(), foreign = new Set();
    let conflictSources = 0, apparelSources = 0;
    function collect(s, re) {
        const value = compact(s);
        if (guard.apparelPattern.test(value)) {
            apparelSources++;
            for (const token of value.match(new RegExp(guard.apparelPattern.source, 'giu')) ?? [])
                apparel.add(token);
        }
        if (re.test(value)) {
            conflictSources++;
            for (const token of value.match(new RegExp(re.source, 'giu')) ?? [])
                foreign.add(token);
        }
    }
    for (const t of texts)
        collect(typeof t === 'string' ? t : t.text, rules.isolation.textPattern);
    for (const g of groups)
        collect(typeof g === 'string' ? g : g.layerName, rules.isolation.groupPattern);
    return {
        apparelEvidence: [...apparel], conflictEvidence: [...foreign], conflictSources,
        conflict: conflictSources >= guard.minConflictSources && foreign.size >= guard.minDistinctTerms
            && conflictSources >= apparelSources * guard.conflictToApparelRatio
    };
}
function duties(text, rules, group = false) {
    const value = heading(text);
    return rules.modules.filter(m => (group ? m.groupPattern : m.textPattern).test(value));
}
export function detectSharedComponents(texts, bucketB, bucketC, canvasW, canvasH, rules = defaults) {
    const cfg = rules.sharedComponents;
    const components = [];
    function add(kind, occurrences) {
        components.push({
            componentId: 'shared-' + (components.length + 1), kind, occurrences,
            sourceNodeIds: occurrences.flatMap(o => o.sourceNodeIds)
        });
    }
    const rows = [];
    for (const t of [...texts].sort((a, b) => byTop(a.bbox, b.bbox))) {
        if (heading(t.text).length > rules.dag.headingMaxLength || !duties(t.text, rules).length)
            continue;
        const last = rows.at(-1);
        if (last && Math.abs(mid(last[0].bbox) - mid(t.bbox)) <= cfg.rowTolerancePx)
            last.push(t);
        else
            rows.push([t]);
    }
    const menus = new Map();
    for (const row of rows) {
        const terms = new Set(row.flatMap(t => duties(t.text, rules).map(d => d.code)));
        if (terms.size < cfg.navMinTerms)
            continue;
        const key = [...terms].sort().join();
        const list = menus.get(key) ?? [];
        list.push({
            top: Math.min(...row.map(t => t.bbox.top)), bottom: Math.max(...row.map(t => t.bbox.bottom)),
            sourceNodeIds: row.map(t => t.layerId)
        });
        menus.set(key, list);
    }
    for (const menu of menus.values())
        if (menu.length >= cfg.navMinRows)
            add('NAV_BAR', menu);
    const dividers = [];
    const layers = [...bucketB, ...bucketC].filter(x => !('unitKind' in x &&
        ['COMPOSITE_DOCUMENT', 'STATIC_COMPOSED_SCENE', 'GROUP_MASKED_COMPOSITE'].includes(x.unitKind)));
    const background = (x) => ('kind' in x ? x.slotRole === 'BACKGROUND' : x.renderRole === 'BACKGROUND')
        || cfg.backdropPattern.test(x.layerName);
    function covered(x, b) {
        const inside = (p) => p.width > 0 && p.height > 0 && p.top >= b.top && p.bottom <= b.bottom;
        const ids = new Set(texts.filter(t => t.text.trim() && inside(t.canvasClippedBBox)).map(t => t.layerId));
        if (ids.size >= cfg.backdropMinTexts)
            return true;
        const positions = new Set();
        for (const p of layers) {
            if (p.layerId === x.layerId || p.clipBaseLayerId || background(p) || !isPhoto(p, canvasW, rules.dag))
                continue;
            const box = boxOf(p);
            if (inside(box))
                positions.add(box.left + ',' + box.top);
        }
        return positions.size >= cfg.backdropMinForegroundPositions;
    }
    const seen = new Set();
    for (const x of layers) {
        const b = boxOf(x);
        if (seen.has(x.layerId) || b.height <= 0)
            continue;
        const item = { top: b.top, bottom: b.bottom, sourceNodeIds: [x.layerId] };
        const wide = b.width >= canvasW * cfg.dividerMinWidthRatio;
        const long = b.width >= canvasW * cfg.longBackdropMinWidthRatio
            && (b.height >= Math.max(canvasW * cfg.longBackdropMinHeightWidths, canvasH * cfg.longBackdropMinCanvasRatio)
                || b.height >= canvasW * cfg.coveredBackdropMinHeightWidths && covered(x, b));
        if (long || wide && b.height >= canvasW * cfg.backdropMinHeightWidths && background(x)) {
            add('CONTINUOUS_BACKDROP', [item]);
        }
        else if (!x.splitSubRects && wide && b.height <= cfg.dividerMaxHeightRatio * canvasW)
            dividers.push(item);
        else
            continue;
        seen.add(x.layerId);
    }
    if (dividers.length)
        add('SECTION_DIVIDER', dividers);
    return components;
}
// PART、序号与中文标题是三个独立活字层。按位置配对，不依赖 PSD 图层遍历顺序。
function chapterRow(title, texts, rules) {
    const cfg = rules.structure, tolerance = rules.sharedComponents.rowTolerancePx;
    const box = title.canvasClippedBBox;
    const left = texts.filter(t => t.canvasClippedBBox.left < box.left
        && Math.abs(mid(t.canvasClippedBBox) - mid(box)) <= tolerance)
        .sort((a, b) => b.canvasClippedBBox.left - a.canvasClippedBBox.left);
    const number = left.find(t => cfg.chapterNumberPattern.test(compact(t.text)));
    if (!number)
        return;
    const prefix = left.find(t => t.canvasClippedBBox.left < number.canvasClippedBBox.left
        && Math.abs(mid(t.canvasClippedBBox) - mid(number.canvasClippedBBox)) <= tolerance
        && cfg.chapterPrefixPattern.test(compact(t.text)));
    return prefix ? [prefix, number, title] : undefined;
}
const tableEvidence = { M06: '多组属性刻度', M07: '尺码与测量维度', M08: '身高体重选码矩阵' };
// 尺码保留分词边界，不能从 MODEL、CM 或货号中抽出 M/L。
function tableDuty(raw, cfg) {
    const value = compact(raw);
    if (cfg.fittingPatterns.every(p => p.test(value)))
        return 'M08';
    if (cfg.scalePatterns.filter(p => p.test(value)).length >= cfg.scaleMinGroups)
        return 'M06';
    // 只归一化命中的词，英文单词、所有格和型号的边界与 localTables 的初筛一致。
    const sizes = raw.match(new RegExp(cfg.sizeTermPattern.source, 'giu')) ?? [];
    if (new Set(sizes.map(term => term.toUpperCase())).size >= cfg.sizeMinTerms)
        return 'M07';
    return undefined;
}
function localTables(texts, width, cfg) {
    const found = [];
    const rows = texts.filter(t => cfg.sizeTermPattern.test(t.text) || cfg.scaleTermPattern.test(t.text)
        || cfg.fittingPatterns.some(p => p.test(t.text)));
    // 逐个扩展到最短满足证据的窗口，再收掉不参与判断的前缀。
    let first = 0;
    for (let end = 0; end < rows.length; end++) {
        const last = rows[end].canvasClippedBBox;
        while (last.top - rows[first].canvasClippedBBox.top > width * cfg.clusterWindowWidths)
            first++;
        const match = (start) => tableDuty(rows.slice(start, end + 1).map(t => t.text).join(' '), cfg);
        const duty = match(first);
        if (!duty)
            continue;
        while (first < end && match(first + 1) === duty)
            first++;
        found.push({ duty, top: rows[first].canvasClippedBBox.top, bottom: last.bottom });
        first = end + 1;
    }
    return found;
}
function bodyDuty(texts, pictures, width, cfg) {
    const raw = texts.map(t => t.text).join(' ');
    const table = tableDuty(raw, cfg);
    if (table)
        return table;
    if (cfg.parameterPairPattern.test(raw))
        return 'M05';
    const color = taxonomy.subtypes.find(s => s.code === 'E15').pattern;
    const colors = new Set(raw.split(/[\s,，、/|]+/u).filter(s => color.test(s)));
    if (colors.size >= cfg.colorMinItems)
        return 'M09';
    if (cfg.detailPartPattern.test(raw) || pictures.some(x => cfg.detailPartPattern.test(x.layerName)))
        return 'M12';
    // 材质拼贴也有多张局部小图。无色名时只采信同排、等幅、互不遮盖的缩略图阵列。
    const thumbs = pictures.map(boxOf).filter(p => p.width < width * cfg.cardMaxWidthRatio).sort((a, b) => a.left - b.left);
    const similar = (a, b) => Math.min(a, b) >= cfg.thumbnailMinSimilarity * Math.max(a, b);
    for (const p of thumbs) {
        let count = 1, right = p.right;
        for (const q of thumbs) {
            if (q.left < right || !similar(p.width, q.width) || !similar(p.height, q.height)
                || Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) < cfg.thumbnailMinSimilarity * p.height)
                continue;
            right = q.right;
            if (++count >= cfg.thumbnailMinItems)
                return 'M09';
        }
    }
    return undefined;
}
function better(a, b) {
    for (let i = 0; i < a.length; i++)
        if (a[i] !== b[i])
            return a[i] > b[i];
    return false;
}
// 顶点是通过硬保护的候选。同一换题的多个落点互斥，边表示一个完整业务区间。
function bestPath(start, cuts, width, height, rules) {
    const cfg = rules.dag;
    const vertices = [{ ...start, position: 0, natural: 0, association: 0 }, ...cuts.sort((a, b) => a.position - b.position)];
    const scores = [[0, 0, 0, 0]];
    const prev = [-1];
    let end = 0;
    for (let i = 1; i < vertices.length; i++) {
        const v = vertices[i];
        let best;
        for (let j = 0; j < i; j++) {
            const u = vertices[j], s = scores[j];
            if (!s || u.y >= v.position || v.position >= height)
                continue;
            // 使用原始锚点间距，不能因落刀向上吸附留白而吞掉临界间距的横幅。
            if (u.duty === v.duty && (u.navigation || v.navigation || v.photoHint || v.y - u.y < width * cfg.repeatCutMinWidths))
                continue;
            const candidate = [s[0] + v.strength * cfg.topicWeight, s[1] - v.association * cfg.associationPenalty,
                s[2] - (v.uncertain ? cfg.orphanPenalty : 0), s[3] + v.natural * cfg.whitespaceWeight];
            if (!best || better(candidate, best)) {
                best = candidate;
                prev[i] = j;
            }
        }
        if (best) {
            scores[i] = best;
            if (better(best, scores[end]))
                end = i;
        }
    }
    const path = [];
    for (let i = end; i >= 0; i = prev[i])
        path.push(vertices[i]);
    return path.reverse();
}
function safeGaps(spans, height) {
    const gaps = [];
    let bottom = 0;
    for (const b of spans.sort(byTop)) {
        if (b.top >= bottom)
            gaps.push({ top: bottom, bottom: b.top });
        bottom = Math.max(bottom, b.bottom);
    }
    if (bottom < height)
        gaps.push({ top: bottom, bottom: height });
    return gaps;
}
function continuationCuts(top, bottom, points, limit) {
    const result = [];
    let from = top;
    while (bottom - from > limit) {
        const available = points.filter(y => y > from && y < bottom);
        const y = available.filter(y => y <= from + limit).at(-1) ?? available[0];
        if (y === undefined)
            break;
        result.push(y);
        from = y;
    }
    return result;
}
export function segmentSemanticModules(input, rules = defaults) {
    const { canvasWidth: w, canvasHeight: h, texts, bucketB, bucketC, groups = [], visualCandidates = [] } = input;
    const categoryCheck = checkPageCategoryConsistency(texts, groups, rules);
    const { dag, structure } = rules;
    const modules = [];
    const sharedComponents = categoryCheck.conflict ? [] : detectSharedComponents(texts, bucketB, bucketC, w, h, rules);
    function make(duty, bounds, evidence, uncertain, parentId = null) {
        const def = rules.modules.find(m => m.code === duty) ?? rules.isolation;
        const m = {
            moduleId: 'module-' + (modules.length + 1), parentId, order: modules.length,
            duty, dutyName: def.name, top: bounds.top, bottom: bounds.bottom, bounds, isEmbedded: parentId !== null,
            sharedComponentRefs: sharedComponents.filter(c => c.occurrences.some(o => overlap(o, bounds))).map(c => c.componentId),
            evidence, confidence: uncertain ? 0.5 : 0.9, subSliceBoundaries: [],
            reviewStatus: uncertain ? 'PENDING_CONFIRM' : 'CONFIRMED',
            pendingReasons: duty === 'X' ? ['CATEGORY_CONFLICT'] : uncertain ? ['LOW_CONFIDENCE_AMBIGUITY'] : [],
            counts: { EDITABLE: 0, FIXED: 0, DELETABLE: 0 }
        };
        modules.push(m);
        return m;
    }
    if (categoryCheck.conflict || h <= 0 || w <= 0) {
        if (categoryCheck.conflict)
            make('X', rect(0, 0, w, h), categoryCheck.conflictEvidence, true);
        return { categoryCheck, modules, sharedComponents };
    }
    const sharedIds = new Set(sharedComponents.flatMap(c => c.sourceNodeIds));
    const spans = [...(input.protectedIntervals ?? []), ...texts.map(t => t.canvasClippedBBox)];
    const photos = [];
    const anchors = [];
    const embedded = [];
    const window = w * dag.anchorWindowWidthRatio;
    const pictures = [...bucketB, ...bucketC].filter(x => !sharedIds.has(x.layerId)
        && !('unitKind' in x && x.unitKind === 'COMPOSITE_DOCUMENT') && !x.clipBaseLayerId);
    for (const x of pictures) {
        const b = boxOf(x);
        if (structure.protectedPattern.test(x.layerName) || ('kind' in x && x.smartObject?.semanticRole === 'SIZE_TABLE'))
            spans.push(b);
        if (!isPhoto(x, w, dag)) {
            // 跨过标题的大幅装饰即使不参与照片职责推断，也不能从中间截开。
            if ('kind' in x && x.kind === 'SMART_OBJECT' && x.isImageSlotCandidate)
                spans.push(x.canvasClippedBBox);
            continue;
        }
        photos.push(x);
        spans.push(b);
        const hint = duties(x.layerName, rules, true)[0];
        // 连续同类照片只是画廊成员，图层名可提示换题，不能单独证明新横幅。
        if (hint)
            anchors.push({ y: b.top, duty: hint.code, evidence: x.layerId, strength: hint.structureWeight, photoHint: true });
    }
    photos.sort((a, b) => byTop(boxOf(a), boxOf(b)));
    const main = photos.filter(x => boxOf(x).width >= w * dag.mainPhotoWidthRatio);
    const textsByY = [...texts].sort((a, b) => byTop(a.bbox, b.bbox) || a.bbox.left - b.bbox.left);
    const chapterParts = textsByY.filter(t => !sharedIds.has(t.layerId)
        && (structure.chapterPrefixPattern.test(compact(t.text)) || structure.chapterNumberPattern.test(compact(t.text))));
    const detailCaptions = textsByY.filter(t => structure.detailCaptionPattern.test(compact(t.text)));
    const firstCaption = detailCaptions[0];
    if (firstCaption && detailCaptions.length >= structure.repeatGalleryMin) {
        const card = [...main].reverse().map(boxOf).find(b => b.bottom <= firstCaption.bbox.top
            && firstCaption.bbox.top - b.bottom <= window);
        if (card)
            anchors.push({ duty: 'M12', y: card.top, strength: dag.topicWeight, evidence: '连续编号的部位图注' });
    }
    function cluster(duty, boxes, evidence) {
        const bounds = rect(Math.min(...boxes.map(b => b.left)), Math.min(...boxes.map(b => b.top)), Math.max(...boxes.map(b => b.right)), Math.max(...boxes.map(b => b.bottom)));
        spans.push(bounds);
        const host = main.map(boxOf).find(b => b.top < bounds.top && b.bottom > bounds.bottom);
        if (host)
            embedded.push({ duty, bounds, host, evidence });
        else
            anchors.push({ duty, y: bounds.top, strength: dag.topicWeight, evidence, uncertain: true });
    }
    const scenes = textsByY.filter(t => structure.scenePattern.test(compact(t.text)));
    for (const t of scenes) {
        const row = scenes.filter(u => Math.abs(u.bbox.top - t.bbox.top) <= rules.sharedComponents.rowTolerancePx);
        if (row[0] === t && new Set(row.map(u => u.text)).size >= structure.sceneMinItems) {
            cluster('M02', row.map(u => u.canvasClippedBBox), '同行运动场景图标矩阵');
        }
    }
    const labels = textsByY.filter(t => structure.calloutPattern.test(t.text) && t.text.length <= dag.headingMaxLength);
    for (const t of labels) {
        const row = labels.filter(u => u.bbox.top >= t.bbox.top && u.bbox.top - t.bbox.top < w * structure.calloutBandWidths);
        if (row.length >= structure.calloutMinItems && row.some(u => u.bbox.right < w / 2) && row.some(u => u.bbox.left > w / 2)) {
            cluster('M03', row.map(u => u.canvasClippedBBox), '主体两侧功能标注，需核验引线');
            break;
        }
    }
    for (const t of textsByY) {
        const value = heading(t.text), b = t.canvasClippedBBox;
        if (sharedIds.has(t.layerId) || value.length > dag.headingMaxLength)
            continue;
        if (taxonomy.detection.parameterValue.test(value))
            continue;
        const def = duties(value, rules)[0];
        if (!def)
            continue;
        if (def.code === 'M18' && taxonomy.detection.archivePrice.test(t.text)
            && !taxonomy.detection.promotion.test(value) && (taxonomy.detection.archiveField.test(t.text)
            || anchors.filter(a => a.heading && a.y <= b.top).at(-1)?.duty === 'M05'
            || groups.some(g => g.effectiveClippedBBox.top <= b.top && g.effectiveClippedBBox.bottom >= b.bottom
                && duties(g.layerName, rules, true)[0]?.code === 'M05')))
            continue;
        if (def.code === 'M09') {
            const ring = photos.map(boxOf).filter(p => p.width < w * structure.cardMaxWidthRatio
                && Math.abs(mid(p) - mid(b)) <= w * structure.ringRadiusRatio);
            if (ring.length >= structure.colorRingMinItems && ring.some(p => p.bottom < b.top) && ring.some(p => p.top > b.bottom)
                && ring.some(p => p.right < b.left) && ring.some(p => p.left > b.right)) {
                cluster('M09', [...ring, b], '环形色盘与中心色数说明');
                continue;
            }
        }
        const host = main.map(boxOf).find(p => p.top < b.top && p.bottom > b.bottom && p.height >= w * dag.mainPhotoWidthRatio);
        // 已有模特画廊，重复标题压在最后一幅全宽独照上，随后即为部位图阵。
        // 缺少视觉确认时保留两种解释，不能把独照直接当成已验收上身图。
        // 原图白边仍能证明标题与独照的排版关系，只在判别重复标题时用原框，不把白边加入保护区。
        const bannerHost = def.code === 'M10' && main.map(rawBoxOf).find(p => p.top < b.top
            && p.bottom > b.bottom && p.height >= w * dag.mainPhotoWidthRatio && b.top - p.top <= w * structure.tableGapRatio);
        if (bannerHost && anchors.some(a => a.duty === 'M10' && a.y < bannerHost.top)
            && anchors.some(a => a.duty === 'M12' && a.y >= bannerHost.bottom && a.y - bannerHost.bottom <= window)) {
            anchors.push({
                duty: 'M11', y: bannerHost.top, strength: def.structureWeight, uncertain: true,
                evidence: t.layerId + '：重复模特标题与独立商品图候选冲突'
            });
            continue;
        }
        if (def.code === 'M13' && host && b.width < w * structure.cardMaxWidthRatio) {
            const frame = pictures.map(boxOf).filter(p => p.width <= w * structure.cardMaxWidthRatio && p.top <= b.top
                && p.bottom >= b.bottom && p.left <= b.left && p.right >= b.right && p.height <= host.height)
                .sort((a, b) => b.height - a.height)[0];
            const button = textsByY.find(u => u.bbox.top >= b.bottom && u.bbox.bottom <= host.bottom
                && Math.abs(u.bbox.left - b.left) < window && duties(u.text, rules).some(m => m.code === 'M18'));
            if (embedded.some(e => e.duty === 'M13' && overlap(e.bounds, b)))
                continue;
            if (!frame && !button && !structure.protectedPattern.test(value)) {
                anchors.push({ y: b.top, duty: def.code, strength: def.structureWeight, evidence: t.layerId });
                continue;
            }
            const bounds = frame ?? rect(Math.max(0, b.left - window / 2), b.top, Math.min(w, b.right + window / 2), button?.bbox.bottom ?? Math.min(host.bottom, b.bottom + window));
            embedded.push({ duty: 'M13', bounds, host, evidence: t.layerId });
            if (button)
                embedded.push({ duty: 'M18', bounds: button.canvasClippedBBox, host, evidence: button.layerId });
            spans.push(bounds);
            anchors.push({ y: host.top, duty: 'M10', strength: dag.topicWeight, evidence: '主照内嵌搭配卡' });
            continue;
        }
        if (def.code === 'M18' && host)
            continue;
        if (!structure.headingPattern.test(value) && value.length > structure.shortLabelMaxLength && def.code !== 'M19')
            continue;
        const chapter = chapterRow(t, chapterParts, rules);
        if (!chapter && def.code === 'M04' && structure.materialLabelPattern.test(value)
            && (structure.cardCaptionPattern.test(t.text) || (t.effectiveFontSize ?? b.height) < w * structure.materialHeadingMinSizeRatio))
            continue;
        const strength = def.structureWeight + (structure.headingPattern.test(value) ? def.visualWeight : 0)
            + (1 - Math.abs(def.positionPrior - b.top / h));
        if (chapter) {
            const top = Math.min(...chapter.map(x => x.canvasClippedBBox.top));
            spans.push({ top, bottom: Math.max(...chapter.map(x => x.canvasClippedBBox.bottom)) });
            const chapterIds = chapter.map(x => x.layerId);
            anchors.push({ y: top, duty: def.code, evidence: chapterIds.join('+'), chapterIds, strength, heading: true });
        }
        else
            anchors.push({ y: b.top, duty: def.code, evidence: t.layerId, strength, heading: true });
    }
    for (const g of groups) {
        const b = g.effectiveClippedBBox;
        if (b.height <= 0 || b.width <= 0)
            continue;
        if (structure.protectedPattern.test(g.layerName))
            spans.push(b);
        const hints = duties(g.layerName, rules, true);
        const hint = hints[0];
        if (hint && b.width >= w * dag.mainPhotoWidthRatio && b.height >= w * dag.minPhotoHeightRatio
            && !anchors.some(a => a.y >= b.top && a.y < b.bottom)) {
            const standardGroup = g.parentId === null && hints.length === 1 && hint.exactGroupPattern.test(compact(g.layerName));
            anchors.push({ y: b.top, duty: hint.code, strength: 1, evidence: g.nodeId, uncertain: !standardGroup, standardGroup, heading: true });
        }
    }
    // 重复导航只作为一条换题线索。上移的选中项提供弱提示。
    for (const component of sharedComponents.filter(c => c.kind === 'NAV_BAR')) {
        for (const row of component.occurrences) {
            spans.push(row);
            const selected = textsByY.find(t => row.sourceNodeIds.includes(t.layerId));
            const hint = selected && duties(selected.text, rules)[0];
            if (hint && !anchors.some(a => Math.abs(a.y - row.top) < window)) {
                anchors.push({ y: row.top, duty: hint.code, strength: 1, evidence: component.componentId, uncertain: true, navigation: true });
            }
        }
    }
    const headings = anchors.filter(a => a.heading).sort((a, b) => a.y - b.y);
    for (const a of headings) {
        a.repeated = !a.chapterIds && headings.some(b => !b.chapterIds && b.duty === a.duty
            && Math.abs(a.y - b.y) >= w * dag.repeatAnchorMinWidths);
    }
    const headingIds = new Set(headings.flatMap(a => a.chapterIds ?? [a.evidence]));
    const body = textsByY.filter(t => !sharedIds.has(t.layerId) && !headingIds.has(t.layerId));
    for (const table of localTables(body, w, structure)) {
        if (headings.some(a => a.y > table.top && a.y < table.bottom))
            continue;
        spans.push(table);
        const nearby = w * structure.clusterWindowWidths;
        if (anchors.some(a => a.duty === table.duty && Math.abs(a.y - table.top) <= nearby))
            continue;
        // 通用横幅已给出本段起点，正文只用于重判，避免多切出一条空标题。
        const prior = headings.filter(a => a.y <= table.top).at(-1);
        if (prior?.repeated && table.top - prior.y <= nearby)
            continue;
        anchors.push({ y: table.top, duty: table.duty, evidence: tableEvidence[table.duty], strength: dag.topicWeight, uncertain: true });
    }
    // 同一表的行之间没有独立换题证据时，将其并为硬保护区。
    for (const a of anchors.filter(a => a.duty === 'M07' || a.duty === 'M08')) {
        let bottom = a.y;
        for (const t of textsByY) {
            const b = t.canvasClippedBBox;
            if (b.top < a.y)
                continue;
            if (b.top - bottom > w * structure.tableGapRatio || anchors.some(k => k.duty !== a.duty && k.y > a.y && k.y <= b.top))
                break;
            bottom = Math.max(bottom, b.bottom);
        }
        if (bottom > a.y)
            spans.push({ top: a.y, bottom });
    }
    // 尾部重复双窗、复用旧图注只能提示疑似标签区，不能证明图中内容。
    const terminal = photos.map(boxOf).filter(b => b.top >= h * structure.terminalPairMinTopRatio
        && b.width >= w * structure.terminalPairMinWidthRatio && b.width <= w * structure.terminalPairMaxWidthRatio);
    const tail = terminal.at(-1);
    if (tail && terminal.some(b => b !== tail && Math.abs(b.top - tail.top) <= rules.sharedComponents.rowTolerancePx
        && (b.right <= tail.left || b.left >= tail.right)) && texts.some(t => t.bbox.top >= tail.bottom
        && texts.some(u => u.bbox.bottom < tail.top && compact(u.text) === compact(t.text)))) {
        anchors.push({ y: tail.top, duty: 'M19', evidence: '末尾双图复用前段图注，需核验实拍凭证', strength: 4, uncertain: true });
    }
    // 一个标题连续套用于不同图阵时，以连续等幅独照为竞争解释。
    for (const a of anchors.filter(a => a.duty === 'M04')) {
        const next = main.filter(x => boxOf(x).top >= a.y).slice(0, structure.repeatGalleryMin);
        if (next.length === structure.repeatGalleryMin && boxOf(next[0]).top - a.y < window
            && next.every(x => boxOf(x).height === boxOf(next[0]).height && boxOf(x).height > w)
            && anchors.some(other => other.y < a.y && other.duty === a.duty)) {
            a.duty = 'M11';
            a.uncertain = true;
            a.evidence += '：重复材质标题与连续商品图阵冲突';
        }
    }
    const gaps = safeGaps(spans.filter(b => b.bottom > b.top), h);
    const safe = (y) => gaps.some(g => g.top <= y && y <= g.bottom);
    const points = new Map();
    for (const gap of gaps)
        points.set(Math.floor(mid(gap)), 1);
    for (const c of visualCandidates)
        if (safe(c.y))
            points.set(c.y, c.kind === 'flat' ? 3 : 2);
    for (const c of sharedComponents.filter(c => c.kind !== 'CONTINUOUS_BACKDROP')) {
        for (const r of c.occurrences)
            if (safe(r.top))
                points.set(r.top, 3);
    }
    const safePoints = [...points.keys()].sort((a, b) => a - b);
    anchors.sort((a, b) => a.y - b.y || b.strength - a.strength);
    const first = anchors.find(a => a.y <= window && (a.duty !== 'M18' || !main.some(x => boxOf(x).top <= a.y))
        && (a.y === 0 || a.duty === 'M01' || !main.some(x => boxOf(x).top < a.y && boxOf(x).bottom > a.y)));
    const start = first ?? { y: 0, duty: 'M01', strength: 0, evidence: '首区构图推断', uncertain: true };
    const cuts = [];
    const unresolved = [];
    for (const a of anchors) {
        if (a.y <= start.y)
            continue;
        const previous = cuts.at(-1) ?? start;
        if (previous.duty === a.duty && (a.chapterIds || a.navigation || a.photoHint || a.y - previous.y < w * dag.repeatAnchorMinWidths))
            continue;
        const choices = safePoints.filter(y => y > 0 && y <= a.y && a.y - y <= window);
        if (safe(a.y) && !choices.includes(a.y))
            choices.push(a.y);
        if (!choices.length) {
            // 标题压住上一张照片时只允许在整行之后落刀，保留竞争解释，禁止切入照片。
            const after = gaps.find(g => g.top > a.y && g.top - a.y <= w * structure.tableGapRatio);
            if (after) {
                cuts.push({
                    ...a, y: after.top, position: after.top, association: 1, natural: 0, uncertain: true,
                    evidence: a.evidence + '：标题与上区重叠，沿下一条安全缝分区'
                });
            }
            else
                unresolved.push(a);
            continue;
        }
        for (const position of choices) {
            const association = groups.filter(g => g.effectiveClippedBBox.top < position && position < g.effectiveClippedBBox.bottom
                && duties(g.layerName, rules, true).length).length;
            cuts.push({ ...a, position, association, natural: (points.get(position) ?? 0) - (a.y - position) / window });
        }
    }
    const path = bestPath(start, cuts, w, h, rules);
    for (let i = 0; i < path.length; i++) {
        const a = path[i], bottom = path[i + 1]?.position ?? h;
        const alternatives = unresolved.filter(u => u.y >= a.position && u.y < bottom && u.duty !== a.duty);
        const local = (b) => mid(b) >= a.position && mid(b) < bottom;
        const bodyHint = a.repeated || a.standardGroup ? bodyDuty(body.filter(t => local(t.canvasClippedBBox)), photos.filter(p => local(boxOf(p))), w, structure) : undefined;
        const duty = a.repeated ? bodyHint ?? a.duty : a.duty;
        const evidence = [a.evidence, ...alternatives.map(u => '无安全切口 ' + u.duty + ' ' + u.evidence)];
        const conflict = bodyHint !== undefined && bodyHint !== a.duty;
        if (conflict)
            evidence.push((a.repeated ? '重复标题 ' : '分组名称 ') + a.duty + ' 与段内内容 ' + bodyHint + ' 冲突，需核验');
        const uncertain = Boolean(a.uncertain || alternatives.length || conflict);
        const m = make(duty, rect(0, a.position, w, bottom), evidence, uncertain);
        if (a.standardGroup && !uncertain)
            m.confidence = structure.standardGroupConfidence;
        // 连续同职责 PART 是段内章节，先沿标题上方安全缝续切，长章节再走通用续切。
        let from = m.top;
        for (const chapter of headings) {
            if (!chapter.chapterIds || chapter.duty !== duty || chapter.y <= a.y || chapter.y >= bottom)
                continue;
            m.evidence.push(chapter.evidence);
            const seam = safePoints.filter(y => y > Math.max(from, a.y) && y <= chapter.y && chapter.y - y <= window).at(-1)
                ?? (safe(chapter.y) ? chapter.y : undefined);
            if (seam === undefined)
                continue;
            m.subSliceBoundaries.push(...continuationCuts(from, seam, safePoints, dag.subSliceThresholdPx), seam);
            from = seam;
        }
        m.subSliceBoundaries.push(...continuationCuts(from, m.bottom, safePoints, dag.subSliceThresholdPx));
    }
    for (const child of embedded) {
        const parent = modules.find(m => !m.isEmbedded && m.top <= child.host.top && m.bottom >= child.host.bottom);
        if (parent)
            make(child.duty, child.bounds, [child.evidence], child.duty !== 'M13' && child.duty !== 'M18', parent.moduleId);
    }
    return { categoryCheck, modules, sharedComponents };
}
//# sourceMappingURL=module-segmenter.js.map