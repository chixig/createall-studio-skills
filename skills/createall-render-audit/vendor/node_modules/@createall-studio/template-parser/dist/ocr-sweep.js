import crypto from 'node:crypto';
import { types as utilTypes } from 'node:util';
import { LOADED_FAKE_TEXT_RULES } from './rules-loader.js';
const LOW_CONFIDENCE_THRESHOLD = 0.55;
const BBOX_BOUNDS_TOLERANCE_PX = 2;
const BBOX_DIM_TOLERANCE_PX = 0.5;
const MIN_BOX_DIM_PX = 0.5;
const MAX_OCR_BOXES_PER_DOCUMENT = 20_000;
const MAX_SCAN_UNITS_PER_DOCUMENT = 5_000;
const MAX_CONTRIBUTORS_PER_UNIT = 5_000;
const MAX_TOTAL_CONTRIBUTORS_PER_DOCUMENT = 20_000;
const MAX_PROTOCOL_ISSUES = 2_000;
const VALID_OCR_SCAN_UNIT_KINDS = new Set([
    'STATIC_RASTER_LAYER',
    'COMPOSITE_DOCUMENT',
    'STATIC_COMPOSED_SCENE',
    'SMART_OBJECT_PIXELS',
    'CLIPPED_SLOT_SAMPLE',
    'MASKED_VECTOR_STATIC',
    'MASKED_TEXT_STATIC',
    'GROUP_MASKED_COMPOSITE',
    'MASKED_ADJUSTMENT_STATIC',
]);
const VALID_PIXEL_VERIFICATION_STATUSES = new Set([
    'VERIFIED',
    'SKIPPED_PIXEL_BUDGET',
    'CORRUPT_CHANNEL_DATA',
    'DECODE_FAILED',
]);
const VALID_PRIORITIES = new Set(['HIGH', 'MEDIUM', 'LOW']);
const MAX_CLUSTERING_PAIR_COMPARISONS = 2_000_000;
const MAX_CLUSTERING_SCAN_STEPS = 4_000_000;
const MAX_CLUSTER_EXPANDED_MEMBERS = 512;
const MAX_COMPONENT_CARTESIAN_PATHS = 128;
const SPATIAL_GRID_CELL_PX = 64;
/** R5-008 & R6-005：无显示意义的 Unicode 默认可忽略码点（含 \uFE0F 变体选择符、\u034F 组合字形连接符、零宽符等）、格式控制符 Cf、控制字符 Cc 与盲文空白 \u2800 */
const INVISIBLE_FORMAT_CHARS_REGEX = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\u2800]/gu;
const LINE_BREAK_OR_TAB_REGEX = /[\r\n\t\u0085\u2028\u2029]+/g;
const OLD_PROMOTION_PATTERNS = LOADED_FAKE_TEXT_RULES.oldPromotionPatterns;
const PRICE_SYMBOL_PATTERNS = LOADED_FAKE_TEXT_RULES.priceSymbolPatterns;
const SPEC_OR_SIZE_PATTERNS = LOADED_FAKE_TEXT_RULES.specOrSizePatterns;
/** R3-011：鞋服领域单字成分与尺码事实词，严禁静默判为 CLEAN（自 rules/fake-text-keywords.json 加载） */
const STANDALONE_FABRIC_CHAR_REGEX = LOADED_FAKE_TEXT_RULES.standaloneFabricCharRegex;
const STANDALONE_SIZE_CODE_REGEX = LOADED_FAKE_TEXT_RULES.standaloneSizeCodeRegex;
/** 覆盖全量 Unicode 字母与数字（包含中文、拉丁、日文假名 セール、韩文 할인 等，R2-005） */
const MEANINGFUL_CHAR_REGEX = /[\p{L}\p{N}]/gu;
/** 永不抛异常的诊断值格式化器（彻底拦截 { toString: null }、revoked Proxy、抛错 getPrototypeOf 等异常对象，R3-019） */
export function safeFormatDiagnosticValue(value) {
    try {
        if (value === null)
            return 'null';
        if (value === undefined)
            return 'undefined';
        const t = typeof value;
        if (t === 'string')
            return value;
        if (t === 'number' || t === 'boolean' || t === 'bigint' || t === 'symbol')
            return String(value);
        try {
            if (value instanceof Error) {
                const m = value.message;
                return typeof m === 'string' ? m : 'Error';
            }
        }
        catch {
            // Proxy getPrototypeOf / message getter trap -> fall through safely
        }
        try {
            return String(value);
        }
        catch {
            try {
                return JSON.stringify(value) ?? '[UnprintableObject]';
            }
            catch {
                return '[UnprintableObject]';
            }
        }
    }
    catch {
        return '[UnprintableObject]';
    }
}
/**
 * 默认离线启发式适配器：
 * 严禁在 template-parser 内直接裸调外部大模型 / OCR URL。
 */
export function createOfflineHeuristicOcrAdapter() {
    return {
        adapterId: 'offline-heuristic-default',
        mode: 'OFFLINE_HEURISTIC',
        async scanBucketCCandidates(_request) {
            return [];
        },
    };
}
/**
 * R6-003 & R6-005 统一可见文本规范化视图：
 * 先将换行/制表/行分隔符折叠为空格，再剥离默认可忽略码点、格式控制符 Cf、控制字符 Cc 与盲文空白 \u2800，
 * 供 PSD 活字空文本判定与 OCR 文本分类共享，避免两套不可见字符集合分叉。
 */
export function stripInvisibleForVisibilityCheck(raw) {
    return raw
        .replace(LINE_BREAK_OR_TAB_REGEX, ' ')
        .replace(INVISIBLE_FORMAT_CHARS_REGEX, '')
        .replace(/\s+/g, ' ')
        .trim();
}
/** 清除不可见默认可忽略/格式/控制字符 + NFKC 归一化 + 正向前瞻清除汉字/数字/货币符间的断行与空格（R5-008 & R6-005） */
export function normalizeOcrText(raw) {
    const cleaned = raw
        .replace(LINE_BREAK_OR_TAB_REGEX, ' ')
        .replace(INVISIBLE_FORMAT_CHARS_REGEX, '')
        .normalize('NFKC')
        .replace(LINE_BREAK_OR_TAB_REGEX, ' ')
        .replace(INVISIBLE_FORMAT_CHARS_REGEX, '');
    const collapsedSpaces = cleaned.replace(/\s+/g, ' ').trim();
    return collapsedSpaces
        .replace(/([\p{Script=Han}])\s+(?=[\p{Script=Han}0-9¥$])/gu, '$1')
        .replace(/([0-9¥$])\s+(?=[\p{Script=Han}])/gu, '$1')
        .replace(/([¥$])\s+(?=\d)/g, '$1')
        .replace(/(\d)\s+(?=\d)/g, '$1');
}
function matchPatterns(text, defs) {
    const matched = [];
    for (const def of defs) {
        if (def.regex.test(text)) {
            matched.push(def.label);
        }
    }
    return matched;
}
export function classifyOcrRecognizedText(text) {
    const normalized = normalizeOcrText(text);
    if (!normalized) {
        return { flagged: false, normalizedText: '', category: null, severity: 'MEDIUM', matchedPatterns: [] };
    }
    const promoHits = matchPatterns(normalized, OLD_PROMOTION_PATTERNS);
    const priceHits = matchPatterns(normalized, PRICE_SYMBOL_PATTERNS);
    const specHits = matchPatterns(normalized, SPEC_OR_SIZE_PATTERNS);
    if (promoHits.length > 0) {
        return {
            flagged: true,
            normalizedText: normalized,
            category: 'OLD_PROMOTION',
            severity: 'HIGH',
            matchedPatterns: [...promoHits, ...priceHits, ...specHits],
        };
    }
    if (priceHits.length > 0) {
        return {
            flagged: true,
            normalizedText: normalized,
            category: 'PRICE_SYMBOL',
            severity: 'HIGH',
            matchedPatterns: [...priceHits, ...specHits],
        };
    }
    if (specHits.length > 0) {
        return {
            flagged: true,
            normalizedText: normalized,
            category: 'SPEC_OR_SIZE_BAKED',
            severity: 'HIGH',
            matchedPatterns: specHits,
        };
    }
    // R3-011：单字面料成分（棉/麻/丝/绒/毛等）与单字尺码（S/M/L），含标点/括号/冒号/百分号包裹形式（棉：/【M】/（丝）/L./毛%）严禁漏报放行
    const strippedStandalone = normalized.replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '');
    if (strippedStandalone.length > 0 && STANDALONE_FABRIC_CHAR_REGEX.test(strippedStandalone)) {
        return {
            flagged: true,
            normalizedText: normalized,
            category: 'SPEC_OR_SIZE_BAKED',
            severity: 'HIGH',
            matchedPatterns: ['STANDALONE_FABRIC_CHAR'],
            forceHumanReviewOnly: true,
        };
    }
    if (strippedStandalone.length > 0 && STANDALONE_SIZE_CODE_REGEX.test(strippedStandalone)) {
        return {
            flagged: true,
            normalizedText: normalized,
            category: 'SPEC_OR_SIZE_BAKED',
            severity: 'MEDIUM',
            matchedPatterns: ['STANDALONE_SIZE_CODE'],
            forceHumanReviewOnly: true,
        };
    }
    // 对齐 v2.2.1 §1.2：凡检出 >= 2 有效字符词组均记入桶 C 假字扫雷清单交人工审核
    const meaningfulChars = normalized.match(MEANINGFUL_CHAR_REGEX) ?? [];
    if (meaningfulChars.length >= 2) {
        return {
            flagged: true,
            normalizedText: normalized,
            category: 'GENERAL_BAKED_TEXT',
            severity: 'MEDIUM',
            matchedPatterns: ['MULTI_CHAR_BAKED_TEXT'],
        };
    }
    return { flagged: false, normalizedText: normalized, category: null, severity: 'MEDIUM', matchedPatterns: [] };
}
function safeIsArray(v) {
    try {
        return Array.isArray(v);
    }
    catch {
        return false;
    }
}
/** R7-008 & R8-008：安全读取数组长度，直接拒绝任何 Proxy（彻底堵死虚假短 length 隐藏索引 0）、非数组、异常 getter 及非合法非负整数 length */
function readStrictArrayLength(raw) {
    if (utilTypes.isProxy(raw)) {
        return { ok: false, reason: 'PROXY_ARRAY_REJECTED' };
    }
    let isArr = false;
    try {
        isArr = Array.isArray(raw);
    }
    catch (err) {
        return { ok: false, reason: `ARRAY_CHECK_THREW:${safeFormatDiagnosticValue(err).slice(0, 80)}` };
    }
    if (!isArr) {
        return { ok: false, reason: 'NOT_ARRAY' };
    }
    let len;
    try {
        const desc = Object.getOwnPropertyDescriptor(raw, 'length');
        len = desc && 'value' in desc ? desc.value : raw.length;
    }
    catch (err) {
        return { ok: false, reason: `ARRAY_LENGTH_THREW:${safeFormatDiagnosticValue(err).slice(0, 80)}` };
    }
    if (typeof len !== 'number' || !Number.isInteger(len) || len < 0 || len > 0xffff_ffff) {
        return { ok: false, reason: `INVALID_ARRAY_LENGTH:${safeFormatDiagnosticValue(len).slice(0, 60)}` };
    }
    return { ok: true, length: len };
}
function isPlainObject(v) {
    if (utilTypes.isProxy(v))
        return false;
    try {
        return typeof v === 'object' && v !== null && !Array.isArray(v);
    }
    catch {
        return false;
    }
}
/** R6-020：严格校验 6 参数仿射变换矩阵，拒绝稀疏数组空槽、零矩阵及奇异退化二维变换（如 [1,1,1,1,0,0]） */
function parseAndValidatePixelToCanvas(raw) {
    const arrLen = readStrictArrayLength(raw);
    if (!arrLen.ok) {
        return { valid: false, reason: `PIXEL_TO_CANVAS_${arrLen.reason}` };
    }
    if (arrLen.length !== 6) {
        return { valid: false, reason: `PIXEL_TO_CANVAS_LENGTH_NOT_6:${arrLen.length}` };
    }
    const vals = [];
    for (let k = 0; k < 6; k += 1) {
        try {
            if (!Object.prototype.hasOwnProperty.call(raw, k)) {
                return { valid: false, reason: `PIXEL_TO_CANVAS_SPARSE_HOLE:${k}` };
            }
            const v = raw[k];
            if (typeof v !== 'number' || !Number.isFinite(v)) {
                return { valid: false, reason: `PIXEL_TO_CANVAS_NON_FINITE:${k}` };
            }
            vals.push(v);
        }
        catch {
            return { valid: false, reason: `PIXEL_TO_CANVAS_READ_THROW:${k}` };
        }
    }
    const [a, b, c, d, tx, ty] = vals;
    const maxLinear = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
    if (maxLinear <= 1e-9) {
        return { valid: false, reason: 'PIXEL_TO_CANVAS_ZERO_LINEAR_PART' };
    }
    const det = a * d - b * c;
    const normDet = Math.abs(det) / (maxLinear * maxLinear);
    if (!Number.isFinite(det) || Math.abs(det) <= 1e-12 || normDet <= 1e-9) {
        return { valid: false, reason: 'PIXEL_TO_CANVAS_SINGULAR_AFFINE_MATRIX' };
    }
    return { valid: true, matrix: [a, b, c, d, tx, ty] };
}
function clipConvexPolygonByHalfPlane(poly, isInside, intersect) {
    const n = poly.length;
    if (n === 0)
        return [];
    const out = [];
    for (let i = 0; i < n; i += 1) {
        const cur = poly[i];
        const prev = poly[(i + n - 1) % n];
        const curIn = isInside(cur);
        const prevIn = isInside(prev);
        if (curIn) {
            if (!prevIn)
                out.push(intersect(prev, cur));
            out.push(cur);
        }
        else if (prevIn) {
            out.push(intersect(prev, cur));
        }
    }
    return out;
}
function computePolygonArea(poly) {
    if (poly.length < 3)
        return 0;
    let sum = 0;
    for (let i = 0; i < poly.length; i += 1) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(sum) * 0.5;
}
/**
 * R7-013 & R8-015 & R9-021 & R9-022：通过逆仿射变换 + 精确半平面多边形裁剪（Sutherland-Hodgman），
 * 校验 T^{-1}(effectiveRectInCanvas)（即 canvasRect ∩ 真实画布）与非负局部象限 {lx >= 0, ly >= 0} 的真实正面积三方交集，
 * 并在原始声明 canvasRect 上校验画布像素尺度偏移；彻底消除画布外容差区假相交（R9-021）及 1~4 px² 真实交集误拒（R9-022）！
 */
function validatePixelToCanvasCompatibleWithRect(matrix, declaredCanvasRect, effectiveRectInCanvas) {
    const [a, b, c, d, tx, ty] = matrix;
    const det = a * d - b * c;
    if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) {
        return { ok: false, reason: 'PIXEL_TO_CANVAS_SINGULAR_AFFINE_MATRIX' };
    }
    const invPoint = (cx, cy) => {
        const dx = cx - tx;
        const dy = cy - ty;
        return [(d * dx - c * dy) / det, (-b * dx + a * dy) / det];
    };
    // R9-021：先对 canvasRect ∩ 实际画布（effectiveRectInCanvas）执行逆变换与非负局部象限裁剪，确保真实三方正面积交集！
    const effectivePrePoly = [
        invPoint(effectiveRectInCanvas.left, effectiveRectInCanvas.top),
        invPoint(effectiveRectInCanvas.right, effectiveRectInCanvas.top),
        invPoint(effectiveRectInCanvas.right, effectiveRectInCanvas.bottom),
        invPoint(effectiveRectInCanvas.left, effectiveRectInCanvas.bottom),
    ];
    for (const [lx, ly] of effectivePrePoly) {
        if (!Number.isFinite(lx) || !Number.isFinite(ly)) {
            return { ok: false, reason: 'PIXEL_TO_CANVAS_NON_FINITE_PREIMAGE' };
        }
    }
    // 精确将凸四边形裁剪至非负局部象限 {lx >= 0, ly >= 0}
    const clipX = clipConvexPolygonByHalfPlane(effectivePrePoly, (p) => p[0] >= 0, (p1, p2) => {
        const denom = p2[0] - p1[0];
        const t = Math.abs(denom) <= 1e-15 ? 0 : -p1[0] / denom;
        return [0, p1[1] + t * (p2[1] - p1[1])];
    });
    const clipXY = clipConvexPolygonByHalfPlane(clipX, (p) => p[1] >= 0, (p1, p2) => {
        const denom = p2[1] - p1[1];
        const t = Math.abs(denom) <= 1e-15 ? 0 : -p1[1] / denom;
        return [p1[0] + t * (p2[0] - p1[0]), 0];
    });
    // R9-022：纯正面积判定仅保留浮点极小容差 1e-6，绝不以 rectArea * 1e-4 相对门槛将 1~4 px² 真实交集误标为不相交！
    const localClippedArea = computePolygonArea(clipXY);
    const canvasClippedArea = localClippedArea * Math.abs(det);
    if (clipXY.length < 3 ||
        !Number.isFinite(canvasClippedArea) ||
        canvasClippedArea <= 1e-6) {
        return { ok: false, reason: 'PIXEL_TO_CANVAS_LOCAL_QUADRANT_DISJOINT_FROM_RECT' };
    }
    // 在原始声明 canvasRect 上按画布像素尺度校验局部原点偏移（避免大缩放因子把局部容差放大成数百画布像素）
    const declaredPrePoly = [
        invPoint(declaredCanvasRect.left, declaredCanvasRect.top),
        invPoint(declaredCanvasRect.right, declaredCanvasRect.top),
        invPoint(declaredCanvasRect.right, declaredCanvasRect.bottom),
        invPoint(declaredCanvasRect.left, declaredCanvasRect.bottom),
    ];
    let minLx = Infinity;
    let maxLx = -Infinity;
    let minLy = Infinity;
    let maxLy = -Infinity;
    for (const [lx, ly] of declaredPrePoly) {
        if (!Number.isFinite(lx) || !Number.isFinite(ly)) {
            return { ok: false, reason: 'PIXEL_TO_CANVAS_NON_FINITE_PREIMAGE' };
        }
        if (lx < minLx)
            minLx = lx;
        if (lx > maxLx)
            maxLx = lx;
        if (ly < minLy)
            minLy = ly;
        if (ly > maxLy)
            maxLy = ly;
    }
    const colNormX = Math.hypot(a, b);
    const colNormY = Math.hypot(c, d);
    const canvasMinShiftX = minLx * colNormX;
    const canvasMinShiftY = minLy * colNormY;
    const isAxisAligned = (Math.abs(b) <= 1e-9 && Math.abs(c) <= 1e-9) || (Math.abs(a) <= 1e-9 && Math.abs(d) <= 1e-9);
    if (isAxisAligned) {
        if (Math.abs(canvasMinShiftX) > BBOX_BOUNDS_TOLERANCE_PX ||
            Math.abs(canvasMinShiftY) > BBOX_BOUNDS_TOLERANCE_PX) {
            return { ok: false, reason: 'PIXEL_TO_CANVAS_AXIS_ORIGIN_SHIFT_OUT_OF_DOMAIN' };
        }
    }
    else {
        const diagLimit = Math.hypot(declaredCanvasRect.width, declaredCanvasRect.height) + BBOX_BOUNDS_TOLERANCE_PX;
        if (canvasMinShiftX > diagLimit ||
            canvasMinShiftY > diagLimit ||
            canvasMinShiftX < -diagLimit ||
            canvasMinShiftY < -diagLimit) {
            return { ok: false, reason: 'PIXEL_TO_CANVAS_ROTATED_ORIGIN_SHIFT_OUT_OF_DOMAIN' };
        }
    }
    return { ok: true };
}
/**
 * 严格校验原始坐标框（R3-007）：
 * - 强制 right > left 且 bottom > top（禁止 right === left 借容差伪装正宽度）；
 * - 强制 width > 0 且 height > 0，边长误差收紧至 <= 0.5px。
 */
function parseAndValidateBBoxStructure(raw) {
    if (!isPlainObject(raw)) {
        return { valid: false, reason: 'BBOX_NOT_OBJECT' };
    }
    let left;
    let top;
    let right;
    let bottom;
    let width;
    let height;
    try {
        left = raw['left'];
        top = raw['top'];
        right = raw['right'];
        bottom = raw['bottom'];
        width = raw['width'];
        height = raw['height'];
    }
    catch {
        return { valid: false, reason: 'BBOX_PROPERTY_READ_THREW' };
    }
    const nums = [left, top, right, bottom, width, height];
    if (nums.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
        return { valid: false, reason: 'NON_FINITE_BBOX_COORDINATE' };
    }
    const l = left;
    const t = top;
    const r = right;
    const b = bottom;
    const w = width;
    const h = height;
    if (r <= l || b <= t) {
        return { valid: false, reason: 'ZERO_OR_INVERTED_BBOX_EDGES' };
    }
    if (w <= 0 || h <= 0) {
        return { valid: false, reason: 'ZERO_OR_NEGATIVE_BBOX_AREA' };
    }
    if (r - l < MIN_BOX_DIM_PX || b - t < MIN_BOX_DIM_PX || w < MIN_BOX_DIM_PX || h < MIN_BOX_DIM_PX) {
        return { valid: false, reason: 'SUBPIXEL_DEGENERATE_BBOX' };
    }
    if (Math.abs(r - l - w) > BBOX_DIM_TOLERANCE_PX || Math.abs(b - t - h) > BBOX_DIM_TOLERANCE_PX) {
        return { valid: false, reason: 'INCONSISTENT_BBOX_DIMENSIONS' };
    }
    return {
        valid: true,
        bbox: { left: l, top: t, right: r, bottom: b, width: w, height: h },
    };
}
/**
 * 完整 2D 仿射坐标变换（R2-007 & R3-007）：
 * 拒绝变换/舍入后坍缩为零面积（width <= 0 || height <= 0）的无效框！
 */
function transformBoxToCanvas(rawBBox, unit, coordSpace) {
    if (coordSpace === 'CANVAS') {
        const left = Math.round(rawBBox.left);
        const top = Math.round(rawBBox.top);
        const right = Math.round(rawBBox.right);
        const bottom = Math.round(rawBBox.bottom);
        if (right <= left || bottom <= top) {
            return { valid: false, reason: 'ROUNDED_ZERO_AREA_CANVAS_BBOX' };
        }
        return {
            valid: true,
            bbox: { left, top, right, bottom, width: right - left, height: bottom - top },
        };
    }
    // R7-013：UNIT_LOCAL 识别框必须落在非负局部像素坐标定义域内，拒绝负坐标借极端平移矩阵反推回画布内！
    if (rawBBox.left < -BBOX_BOUNDS_TOLERANCE_PX ||
        rawBBox.top < -BBOX_BOUNDS_TOLERANCE_PX ||
        rawBBox.right <= 0 ||
        rawBBox.bottom <= 0) {
        return { valid: false, reason: 'UNIT_LOCAL_BBOX_NEGATIVE_DOMAIN' };
    }
    const [a, b, c, d, tx, ty] = unit.pixelToCanvas;
    const corners = [
        [rawBBox.left, rawBBox.top],
        [rawBBox.right, rawBBox.top],
        [rawBBox.left, rawBBox.bottom],
        [rawBBox.right, rawBBox.bottom],
    ];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of corners) {
        const cx = a * x + c * y + tx;
        const cy = b * x + d * y + ty;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
            return { valid: false, reason: 'NON_FINITE_TRANSFORMED_BBOX' };
        }
        if (cx < minX)
            minX = cx;
        if (cy < minY)
            minY = cy;
        if (cx > maxX)
            maxX = cx;
        if (cy > maxY)
            maxY = cy;
    }
    if (maxX - minX < MIN_BOX_DIM_PX || maxY - minY < MIN_BOX_DIM_PX) {
        return { valid: false, reason: 'DEGENERATE_TRANSFORMED_BBOX' };
    }
    const left = Math.round(minX);
    const top = Math.round(minY);
    const right = Math.round(maxX);
    const bottom = Math.round(maxY);
    if (right <= left || bottom <= top) {
        return { valid: false, reason: 'TRANSFORMED_ZERO_AREA_BBOX' };
    }
    return {
        valid: true,
        bbox: { left, top, right, bottom, width: right - left, height: bottom - top },
    };
}
/**
 * 校验画布坐标框既在容差范围内，又与画布及所属扫描单元存在严格正面积实交（R3-007：拒绝 [-2,0,-1,1] 等完全在单元外的框）。
 */
function validateBoxWithinUnitAndCanvas(canvasBox, unit, canvasWidth, canvasHeight) {
    if (canvasBox.left < -BBOX_BOUNDS_TOLERANCE_PX ||
        canvasBox.top < -BBOX_BOUNDS_TOLERANCE_PX ||
        canvasBox.right > canvasWidth + BBOX_BOUNDS_TOLERANCE_PX ||
        canvasBox.bottom > canvasHeight + BBOX_BOUNDS_TOLERANCE_PX) {
        return { ok: false, code: 'INVALID_TEXT_BOX', reason: 'BBOX_OUT_OF_CANVAS_BOUNDS' };
    }
    const canvasInterW = Math.min(canvasBox.right, canvasWidth) - Math.max(canvasBox.left, 0);
    const canvasInterH = Math.min(canvasBox.bottom, canvasHeight) - Math.max(canvasBox.top, 0);
    if (canvasInterW <= 0 || canvasInterH <= 0) {
        return { ok: false, code: 'INVALID_TEXT_BOX', reason: 'BBOX_NO_INTERIOR_CANVAS_OVERLAP' };
    }
    const ur = unit.canvasRect;
    if (canvasBox.left < ur.left - BBOX_BOUNDS_TOLERANCE_PX ||
        canvasBox.top < ur.top - BBOX_BOUNDS_TOLERANCE_PX ||
        canvasBox.right > ur.right + BBOX_BOUNDS_TOLERANCE_PX ||
        canvasBox.bottom > ur.bottom + BBOX_BOUNDS_TOLERANCE_PX) {
        return { ok: false, code: 'BBOX_OUT_OF_UNIT_BOUNDS', reason: 'BBOX_OUT_OF_SCAN_UNIT_RECT' };
    }
    const unitInterW = Math.min(canvasBox.right, ur.right) - Math.max(canvasBox.left, ur.left);
    const unitInterH = Math.min(canvasBox.bottom, ur.bottom) - Math.max(canvasBox.top, ur.top);
    if (unitInterW <= 0 || unitInterH <= 0) {
        return { ok: false, code: 'BBOX_OUT_OF_UNIT_BOUNDS', reason: 'BBOX_NO_INTERIOR_UNIT_OVERLAP' };
    }
    return { ok: true };
}
/** 保留未舍入浮点归一化置信度（R3-018） */
function validateAndNormalizeConfidence(raw, scale) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        return { valid: false, reason: 'NON_FINITE_CONFIDENCE' };
    }
    if (scale === 'PERCENT_0_100') {
        if (raw < 0 || raw > 100) {
            return { valid: false, reason: `CONFIDENCE_OUT_OF_PERCENT_RANGE:${raw}` };
        }
        return { valid: true, normalized: raw / 100, rawNum: raw };
    }
    if (raw < 0 || raw > 1) {
        return { valid: false, reason: `CONFIDENCE_OUT_OF_UNIT_RANGE:${raw}` };
    }
    return { valid: true, normalized: raw, rawNum: raw };
}
function unionBBoxes(boxes) {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const b of boxes) {
        if (b.left < left)
            left = b.left;
        if (b.top < top)
            top = b.top;
        if (b.right > right)
            right = b.right;
        if (b.bottom > bottom)
            bottom = b.bottom;
    }
    const l = Math.round(left);
    const t = Math.round(top);
    const r = Math.round(right);
    const bo = Math.round(bottom);
    return {
        left: l,
        top: t,
        right: r,
        bottom: bo,
        width: Math.max(0, r - l),
        height: Math.max(0, bo - t),
    };
}
function toProvenance(b) {
    return {
        unitId: b.unitId,
        rawText: b.rawText,
        coordinateSpace: b.coordinateSpace,
        confidenceScale: b.confidenceScale,
        rawConfidence: b.rawConfidence,
        confidence: b.confidence,
        rawBBox: b.rawBBox,
        bbox: b.bbox,
    };
}
/** 严格按 UTF-16 码元序列比较（区别 'é' 与 'e\u0301' 等 Unicode 规范等价文本，杜绝 localeCompare 顺序依赖，R5-016） */
function compareCodeUnits(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}
function compareBoxTieBreak(a, b) {
    if (a.left !== b.left)
        return a.left < b.left ? 1 : -1;
    if (a.top !== b.top)
        return a.top < b.top ? 1 : -1;
    if (a.right !== b.right)
        return a.right < b.right ? 1 : -1;
    if (a.bottom !== b.bottom)
        return a.bottom < b.bottom ? 1 : -1;
    if (a.width !== b.width)
        return a.width < b.width ? 1 : -1;
    if (a.height !== b.height)
        return a.height < b.height ? 1 : -1;
    return 0;
}
function compareConfidenceDescDeterministic(aConf, aRawConf, aText, aRawBBox, aUnitId, aCoordSpace, aConfScale, bConf, bRawConf, bText, bRawBBox, bUnitId, bCoordSpace, bConfScale) {
    if (aConf !== bConf)
        return aConf > bConf ? 1 : -1;
    if (aRawConf !== bRawConf)
        return aRawConf > bRawConf ? 1 : -1;
    const cmp = compareCodeUnits(aText, bText);
    if (cmp !== 0)
        return cmp < 0 ? 1 : -1;
    const geo = compareBoxTieBreak(aRawBBox, bRawBBox);
    if (geo !== 0)
        return geo;
    const ucmp = compareCodeUnits(aUnitId, bUnitId);
    if (ucmp !== 0)
        return ucmp < 0 ? 1 : -1;
    // R9-025：置信度、文字与几何全等时按 coordinateSpace 与 confidenceScale 做完整确定性决胜，确保 CANVAS/UNIT_LOCAL 排列顺序无关！
    const cscmp = compareCodeUnits(aCoordSpace, bCoordSpace);
    if (cscmp !== 0)
        return cscmp < 0 ? 1 : -1;
    const scmp = compareCodeUnits(aConfScale, bConfScale);
    return scmp < 0 ? 1 : scmp > 0 ? -1 : 0;
}
/**
 * 空间哈希网格加速 + 几何同位聚合 + 投影交集与行/列核心带约束的抗抖动聚类（R3-006 / R5-015 / R5-016 / R5-019 / R7-007 / R7-012）：
 * - 横排强制要求严格正纵轴投影交集 + 行核心带约束，竖排强制要求严格正横轴投影交集 + 列核心带约束（彻底堵死斜向与跨行串联）；
 * - 同位候选槽位执行有界完整笛卡尔积枚举，超限时显式置 budgetExceeded=true 禁止静默判 CLEAN；
 * - 完整全局布局的方向抑制与歧义状态同步继承至单单元聚类与高置信子集聚类！
 */
function buildSpatialPhrases(boxes, includeSingleBoxes, crossUnitOnly, globalConstraints) {
    const phrasesByKey = new Map();
    let budgetExceeded = false;
    let pairComparisons = 0;
    let candidateScanSteps = 0;
    const upsertPhrase = (p) => {
        // R8-019 & R9-024：规范 JSON 元组显式区分 SINGLE 与 CROSS 类别及真实贡献单元集合，彻底杜绝真实 unitId='CROSS:S' 与跨单元 A+B 重合！
        const identityContributors = p.crossUnitReassembled
            ? [...p.contributorUnitIds].sort(compareCodeUnits)
            : [p.unitId];
        const key = JSON.stringify([
            p.crossUnitReassembled ? 'CROSS' : 'SINGLE',
            p.unitId,
            identityContributors,
            normalizeOcrText(p.rawText),
            p.bbox.left,
            p.bbox.top,
            p.bbox.right,
            p.bbox.bottom,
        ]);
        const existing = phrasesByKey.get(key);
        if (!existing) {
            phrasesByKey.set(key, p);
            return;
        }
        const cmp = compareConfidenceDescDeterministic(p.confidence, p.rawConfidence, p.rawText, p.rawBBox, p.unitId, p.coordinateSpace, p.confidenceScale, existing.confidence, existing.rawConfidence, existing.rawText, existing.rawBBox, existing.unitId, existing.coordinateSpace, existing.confidenceScale);
        const mergedAmbiguous = p.reassembledFromFragments && existing.reassembledFromFragments
            ? Boolean(p.axisAmbiguous || existing.axisAmbiguous)
            : Boolean(p.axisAmbiguous);
        if (cmp > 0) {
            phrasesByKey.set(key, { ...p, axisAmbiguous: mergedAmbiguous });
        }
        else if (cmp === 0) {
            if (p.reassembledFromFragments && existing.reassembledFromFragments) {
                phrasesByKey.set(key, { ...existing, axisAmbiguous: mergedAmbiguous });
            }
            else if (!p.axisAmbiguous && existing.axisAmbiguous) {
                phrasesByKey.set(key, p);
            }
        }
    };
    if (includeSingleBoxes) {
        for (const b of boxes) {
            upsertPhrase({
                unitId: b.unitId,
                contributorUnitIds: [b.unitId],
                layerId: b.layerId,
                layerPath: b.layerPath,
                coordinateSpace: b.coordinateSpace,
                confidenceScale: b.confidenceScale,
                rawText: b.rawText,
                rawBBox: b.rawBBox,
                bbox: b.bbox,
                confidence: b.confidence,
                rawConfidence: b.rawConfidence,
                sourceBoxCount: 1,
                sourceBoxes: [toProvenance(b)],
                contributorBoxIndices: [b.globalIndex],
                reassembledFromFragments: false,
                crossUnitReassembled: false,
            });
        }
    }
    const emptyConstraints = {
        suppressedHorizGroups: [],
        suppressedVertGroups: [],
        ambiguousHorizGroups: [],
        ambiguousVertGroups: [],
        budgetExceeded: false,
    };
    let computedLayoutConstraints = emptyConstraints;
    if (boxes.length < 2) {
        return { phrases: [...phrasesByKey.values()], budgetExceeded: false, layoutConstraints: emptyConstraints };
    }
    // 对单框做严格确定性去重（未舍入浮点 + rawConfidence + 原始 UTF-16 码元 + 含宽高的原始浮点几何，R5-016）
    const dedupSingle = new Map();
    for (const b of boxes) {
        const k = JSON.stringify([
            b.unitId,
            b.normalizedText,
            b.bbox.left,
            b.bbox.top,
            b.bbox.right,
            b.bbox.bottom,
        ]);
        const prev = dedupSingle.get(k);
        if (!prev ||
            compareConfidenceDescDeterministic(b.confidence, b.rawConfidence, b.rawText, b.rawBBox, b.unitId, b.coordinateSpace, b.confidenceScale, prev.confidence, prev.rawConfidence, prev.rawText, prev.rawBBox, prev.unitId, prev.coordinateSpace, prev.confidenceScale) > 0) {
            dedupSingle.set(k, b);
        }
    }
    const uniqueBoxes = [...dedupSingle.values()];
    const areHorizAdjacent = (aBox, bBox) => {
        const yOverlap = Math.min(aBox.bottom, bBox.bottom) - Math.max(aBox.top, bBox.top);
        // R5-015：横排必须存在严格正纵轴投影交集，彻底禁止无投影交集的斜向或跨行误组合！
        if (yOverlap <= 0)
            return false;
        const rawMinH = Math.max(1, Math.min(aBox.height, bBox.height));
        const rawMaxH = Math.max(1, Math.max(aBox.height, bBox.height));
        if (yOverlap < rawMinH * 0.15)
            return false;
        const minH = Math.max(6, rawMinH);
        const maxH = Math.max(6, rawMaxH);
        const minW = Math.max(4, Math.min(aBox.width, bBox.width));
        if (maxH / minH > 3.5)
            return false;
        const leftBox = aBox.left <= bBox.left ? aBox : bBox;
        const rightBox = aBox.left <= bBox.left ? bBox : aBox;
        const xGap = rightBox.left - leftBox.right;
        return xGap >= -minW * 0.5 && xGap <= maxH * 2.2;
    };
    const areVertAdjacent = (aBox, bBox) => {
        const xOverlap = Math.min(aBox.right, bBox.right) - Math.max(aBox.left, bBox.left);
        // R5-015：竖排必须存在严格正横轴投影交集！
        if (xOverlap <= 0)
            return false;
        const rawMinW = Math.max(1, Math.min(aBox.width, bBox.width));
        const rawMaxW = Math.max(1, Math.max(aBox.width, bBox.width));
        if (xOverlap < rawMinW * 0.15)
            return false;
        const minW = Math.max(6, rawMinW);
        const maxW = Math.max(6, rawMaxW);
        const minH = Math.max(6, Math.min(aBox.height, bBox.height));
        const maxH = Math.max(6, Math.max(aBox.height, bBox.height));
        if (maxW / minW > 3.5 || maxH / minH > 3.5)
            return false;
        const topBox = aBox.top <= bBox.top ? aBox : bBox;
        const bottomBox = aBox.top <= bBox.top ? bBox : aBox;
        const yGap = bottomBox.top - topBox.bottom;
        return yGap >= -minH * 0.4 && yGap <= maxH * 1.6;
    };
    const sortBoxDeterministic = (a, b, primaryAxis) => {
        const primary = primaryAxis === 'horiz'
            ? a.bbox.left - b.bbox.left ||
                a.bbox.top - b.bbox.top ||
                a.bbox.right - b.bbox.right ||
                a.bbox.bottom - b.bbox.bottom
            : a.bbox.top - b.bbox.top ||
                a.bbox.left - b.bbox.left ||
                a.bbox.bottom - b.bbox.bottom ||
                a.bbox.right - b.bbox.right;
        if (primary !== 0)
            return primary;
        const normCmp = compareCodeUnits(a.normalizedText, b.normalizedText);
        if (normCmp !== 0)
            return normCmp;
        const rawCmp = compareCodeUnits(a.rawText, b.rawText);
        if (rawCmp !== 0)
            return rawCmp;
        const unitCmp = compareCodeUnits(a.unitId, b.unitId);
        if (unitCmp !== 0)
            return unitCmp;
        const rawGeo = compareBoxTieBreak(b.rawBBox, a.rawBBox);
        if (rawGeo !== 0)
            return rawGeo;
        if (a.confidence !== b.confidence)
            return b.confidence - a.confidence;
        return b.rawConfidence - a.rawConfidence;
    };
    const runClusterPass = (subset) => {
        if (budgetExceeded || subset.length < 2)
            return;
        // R5-019 & R6-016：按画布整数几何归并同位变体，并在每个槽位内按确定性置信度降序排列（同位候选不拼接，作为替代路径评估）
        const clusterByGeo = new Map();
        for (const b of subset) {
            const gk = `${b.bbox.left},${b.bbox.top},${b.bbox.right},${b.bbox.bottom}`;
            let c = clusterByGeo.get(gk);
            if (!c) {
                c = { geoKey: gk, bbox: b.bbox, members: [] };
                clusterByGeo.set(gk, c);
            }
            c.members.push(b);
        }
        const baseClusters = [...clusterByGeo.values()];
        if (baseClusters.length < 2)
            return;
        for (const c of baseClusters) {
            c.members.sort((a, b) => {
                const cmp = compareConfidenceDescDeterministic(a.confidence, a.rawConfidence, a.rawText, a.rawBBox, a.unitId, a.coordinateSpace, a.confidenceScale, b.confidence, b.rawConfidence, b.rawText, b.rawBBox, b.unitId, b.coordinateSpace, b.confidenceScale);
                if (cmp !== 0)
                    return -cmp;
                return sortBoxDeterministic(a, b, 'horiz');
            });
        }
        const collectAxisComponents = (axis) => {
            const out = [];
            if (budgetExceeded)
                return out;
            const clusters = [...baseClusters].sort((a, b) => axis === 'horiz'
                ? a.bbox.left - b.bbox.left ||
                    a.bbox.top - b.bbox.top ||
                    a.bbox.right - b.bbox.right ||
                    a.bbox.bottom - b.bbox.bottom
                : a.bbox.top - b.bbox.top ||
                    a.bbox.left - b.bbox.left ||
                    a.bbox.bottom - b.bbox.bottom ||
                    a.bbox.right - b.bbox.right);
            const grid = new Map();
            const oversizedIndices = [];
            const clusterCellKeys = new Array(clusters.length);
            for (let i = 0; i < clusters.length; i += 1) {
                const b = clusters[i].bbox;
                const padX = Math.max(24, b.height * 2.5);
                const padY = Math.max(24, b.height * 1.8);
                const minCx = Math.floor((b.left - padX) / SPATIAL_GRID_CELL_PX);
                const maxCx = Math.floor((b.right + padX) / SPATIAL_GRID_CELL_PX);
                const minCy = Math.floor((b.top - padY) / SPATIAL_GRID_CELL_PX);
                const maxCy = Math.floor((b.bottom + padY) / SPATIAL_GRID_CELL_PX);
                const spanCells = (maxCx - minCx + 1) * (maxCy - minCy + 1);
                if (spanCells > 64) {
                    oversizedIndices.push(i);
                    clusterCellKeys[i] = [];
                    continue;
                }
                const keys = [];
                for (let cx = minCx; cx <= maxCx; cx += 1) {
                    for (let cy = minCy; cy <= maxCy; cy += 1) {
                        const ck = `${cx},${cy}`;
                        keys.push(ck);
                        let bucket = grid.get(ck);
                        if (!bucket) {
                            bucket = [];
                            grid.set(ck, bucket);
                        }
                        bucket.push(i);
                    }
                }
                clusterCellKeys[i] = keys;
            }
            const pred = axis === 'horiz' ? areHorizAdjacent : areVertAdjacent;
            const visited = new Uint8Array(clusters.length);
            const seenStamp = new Uint32Array(clusters.length);
            let curStamp = 0;
            for (let i = 0; i < clusters.length; i += 1) {
                if (budgetExceeded)
                    return out;
                if (visited[i])
                    continue;
                const seed = clusters[i];
                const queue = [i];
                visited[i] = 1;
                let componentMembers = seed.members.length;
                const compClusters = [];
                // R5-015：维护当前行/列核心投影交集带，阻断高字号桥接形成的跨行/跨列传递链！
                let bandStart = axis === 'horiz' ? seed.bbox.top : seed.bbox.left;
                let bandEnd = axis === 'horiz' ? seed.bbox.bottom : seed.bbox.right;
                let head = 0;
                while (head < queue.length) {
                    if (budgetExceeded)
                        return out;
                    const curIdx = queue[head];
                    head += 1;
                    const cur = clusters[curIdx];
                    compClusters.push(cur);
                    curStamp += 1;
                    if (curStamp >= 0xffff_fffe) {
                        seenStamp.fill(0);
                        curStamp = 1;
                    }
                    const checkCandidate = (j) => {
                        // R6-018：在 visited/seenStamp 早退前先计入实际候选扫描工作量，并在入队阶段立即拦截超大单分量！
                        candidateScanSteps += 1;
                        if (candidateScanSteps > MAX_CLUSTERING_SCAN_STEPS) {
                            budgetExceeded = true;
                            return;
                        }
                        if (visited[j] || seenStamp[j] === curStamp)
                            return;
                        seenStamp[j] = curStamp;
                        pairComparisons += 1;
                        if (pairComparisons > MAX_CLUSTERING_PAIR_COMPARISONS) {
                            budgetExceeded = true;
                            return;
                        }
                        const other = clusters[j];
                        const oStart = axis === 'horiz' ? other.bbox.top : other.bbox.left;
                        const oEnd = axis === 'horiz' ? other.bbox.bottom : other.bbox.right;
                        // 必须同时与当前邻接节点及整行/整列核心投影带保持严格正交集
                        if (Math.min(bandEnd, oEnd) <= Math.max(bandStart, oStart))
                            return;
                        if (pred(cur.bbox, other.bbox)) {
                            visited[j] = 1;
                            bandStart = Math.max(bandStart, oStart);
                            bandEnd = Math.min(bandEnd, oEnd);
                            queue.push(j);
                            componentMembers += other.members.length;
                            if (queue.length > MAX_CLUSTER_EXPANDED_MEMBERS ||
                                componentMembers > MAX_CLUSTER_EXPANDED_MEMBERS) {
                                budgetExceeded = true;
                                return;
                            }
                        }
                    };
                    for (const oi of oversizedIndices) {
                        checkCandidate(oi);
                        if (budgetExceeded)
                            return out;
                    }
                    const keys = clusterCellKeys[curIdx] ?? [];
                    if (keys.length === 0) {
                        for (let j = 0; j < clusters.length; j += 1) {
                            checkCandidate(j);
                            if (budgetExceeded)
                                return out;
                        }
                    }
                    else {
                        for (const ck of keys) {
                            const bucket = grid.get(ck);
                            if (!bucket)
                                continue;
                            for (const j of bucket) {
                                checkCandidate(j);
                                if (budgetExceeded)
                                    return out;
                            }
                        }
                    }
                }
                if (compClusters.length < 2)
                    continue;
                compClusters.sort((a, b) => axis === 'horiz'
                    ? a.bbox.left - b.bbox.left ||
                        a.bbox.top - b.bbox.top ||
                        a.bbox.right - b.bbox.right ||
                        a.bbox.bottom - b.bbox.bottom
                    : a.bbox.top - b.bbox.top ||
                        a.bbox.left - b.bbox.left ||
                        a.bbox.bottom - b.bbox.bottom ||
                        a.bbox.right - b.bbox.right);
                let minH = Infinity;
                let maxH = 0;
                let minW = Infinity;
                let maxW = 0;
                let gapSum = 0;
                let axisSizeSum = 0;
                for (let k = 0; k < compClusters.length; k += 1) {
                    const b = compClusters[k].bbox;
                    if (b.height < minH)
                        minH = b.height;
                    if (b.height > maxH)
                        maxH = b.height;
                    if (b.width < minW)
                        minW = b.width;
                    if (b.width > maxW)
                        maxW = b.width;
                    axisSizeSum += axis === 'horiz' ? b.width : b.height;
                    if (k > 0) {
                        const prev = compClusters[k - 1].bbox;
                        gapSum += axis === 'horiz' ? b.left - prev.right : b.top - prev.bottom;
                    }
                }
                out.push({
                    axis,
                    clusters: compClusters,
                    avgGap: gapSum / Math.max(1, compClusters.length - 1),
                    meanAxisSize: axisSizeSum / Math.max(1, compClusters.length),
                    heightSpread: maxH / Math.max(1, minH),
                    widthSpread: maxW / Math.max(1, minW),
                });
            }
            return out;
        };
        const emitSequence = (seq, axis, axisAmbiguous) => {
            if (seq.length < 2)
                return;
            const comp = [...seq].sort((a, b) => sortBoxDeterministic(a, b, axis));
            const unitIds = [...new Set(comp.map((c) => c.unitId))].sort(compareCodeUnits);
            if (crossUnitOnly && unitIds.length < 2)
                return;
            const joiner = axis === 'horiz' ? ' ' : '\n';
            const first = comp[0];
            const mergedBox = unionBBoxes(comp.map((c) => c.bbox));
            const coordSpaces = new Set(comp.map((c) => c.coordinateSpace));
            const confScales = new Set(comp.map((c) => c.confidenceScale));
            const groupCoordSpace = coordSpaces.size === 1 && unitIds.length === 1 ? first.coordinateSpace : 'MIXED';
            const groupConfScale = confScales.size === 1 ? first.confidenceScale : 'MIXED';
            const groupRawBBox = groupCoordSpace !== 'MIXED' ? unionBBoxes(comp.map((c) => c.rawBBox)) : mergedBox;
            let minConfBox = comp[0];
            for (let k = 1; k < comp.length; k += 1) {
                const cand = comp[k];
                if (cand.confidence < minConfBox.confidence ||
                    (cand.confidence === minConfBox.confidence && cand.rawConfidence < minConfBox.rawConfidence)) {
                    minConfBox = cand;
                }
            }
            upsertPhrase({
                unitId: unitIds.length === 1 ? first.unitId : `CROSS:${first.sectionId}`,
                contributorUnitIds: unitIds,
                layerId: first.layerId,
                layerPath: unitIds.length === 1
                    ? first.layerPath
                    : [...new Set(comp.map((c) => c.layerPath))].sort(compareCodeUnits).join(' + '),
                coordinateSpace: groupCoordSpace,
                confidenceScale: groupConfScale,
                rawText: comp.map((c) => c.rawText).join(joiner),
                rawBBox: groupRawBBox,
                bbox: mergedBox,
                confidence: minConfBox.confidence,
                rawConfidence: minConfBox.rawConfidence,
                sourceBoxCount: comp.length,
                sourceBoxes: comp.map(toProvenance),
                contributorBoxIndices: comp.map((c) => c.globalIndex),
                reassembledFromFragments: true,
                crossUnitReassembled: unitIds.length > 1,
                axisAmbiguous,
            });
        };
        const emitComponentPhrases = (compObj, axisAmbiguous) => {
            const slots = compObj.clusters;
            if (slots.length < 2)
                return;
            // R6-016 & R7-007：同位候选绝不串接；在有界预算 MAX_COMPONENT_CARTESIAN_PATHS 内执行完整笛卡尔积枚举，超预算时显式标 budgetExceeded=true 禁止静默判 CLEAN！
            let totalCombos = 1;
            let exceedsCap = false;
            for (const s of slots) {
                totalCombos *= s.members.length;
                if (totalCombos > MAX_COMPONENT_CARTESIAN_PATHS) {
                    exceedsCap = true;
                    break;
                }
            }
            let emitted = 0;
            const curSeq = new Array(slots.length);
            const dfs = (slotIdx) => {
                if (emitted >= MAX_COMPONENT_CARTESIAN_PATHS)
                    return;
                if (slotIdx === slots.length) {
                    emitSequence(curSeq, compObj.axis, axisAmbiguous);
                    emitted += 1;
                    return;
                }
                const members = slots[slotIdx].members;
                for (let m = 0; m < members.length && emitted < MAX_COMPONENT_CARTESIAN_PATHS; m += 1) {
                    curSeq[slotIdx] = members[m];
                    dfs(slotIdx + 1);
                }
            };
            dfs(0);
            if (exceedsCap) {
                budgetExceeded = true;
            }
        };
        const horizComps = collectAxisComponents('horiz');
        const vertComps = collectAxisComponents('vert');
        if (budgetExceeded)
            return;
        const horizByGeo = new Map();
        for (const h of horizComps) {
            for (const c of h.clusters)
                horizByGeo.set(c.geoKey, h);
        }
        const vertByGeo = new Map();
        for (const v of vertComps) {
            for (const c of v.clusters)
                vertByGeo.set(c.geoKey, v);
        }
        // R6-015 & R7-012：两阶段对称行列方向竞争 + 继承完整全局布局的方向抑制与歧义约束！
        const isDominatedByOrtho = (comp, orthoMap) => {
            const orthoSet = new Set();
            for (const c of comp.clusters) {
                const o = orthoMap.get(c.geoKey);
                if (!o)
                    return false;
                orthoSet.add(o);
            }
            const orthos = [...orthoSet];
            const orthoAllUniformSize = orthos.every((o) => o.heightSpread <= 1.25 && o.widthSpread <= 1.25);
            const minOrthoLen = Math.min(...orthos.map((o) => o.clusters.length));
            const orthoMeanGap = orthos.reduce((acc, o) => acc + o.avgGap, 0) / Math.max(1, orthos.length);
            // 1) 正交方向字号一致而本方向跨字号（例如 10px 行与 24px 行被纵向强拼）-> 清晰抑制
            if (orthoAllUniformSize && (comp.heightSpread > 1.25 || comp.widthSpread > 1.35)) {
                return true;
            }
            // 2) 正交方向行/列显著更长（例如 3+ 字横排两行被 2 字纵切）-> 清晰抑制
            if (minOrthoLen >= 3 && comp.clusters.length < minOrthoLen && orthoAllUniformSize) {
                return true;
            }
            // 3) 本方向间距显著大于正交方向字距（按字号尺度归一化阈值，典型多行横排明显大行距或双列竖排明显大列距）-> 清晰抑制
            if (orthoAllUniformSize &&
                comp.clusters.length <= minOrthoLen &&
                comp.avgGap > Math.max(0, orthoMeanGap) * 1.8 + Math.max(3, comp.meanAxisSize * 0.35)) {
                return true;
            }
            return false;
        };
        const suppressedHorizComps = [];
        const survivingHoriz = [];
        for (const h of horizComps) {
            if (isDominatedByOrtho(h, vertByGeo))
                suppressedHorizComps.push(h);
            else
                survivingHoriz.push(h);
        }
        const suppressedVertComps = [];
        const survivingVert = [];
        for (const v of vertComps) {
            if (isDominatedByOrtho(v, horizByGeo))
                suppressedVertComps.push(v);
            else
                survivingVert.push(v);
        }
        const survivingHorizKeys = new Set();
        for (const h of survivingHoriz) {
            for (const c of h.clusters)
                survivingHorizKeys.add(c.geoKey);
        }
        const survivingVertKeys = new Set();
        for (const v of survivingVert) {
            for (const c of v.clusters)
                survivingVertKeys.add(c.geoKey);
        }
        const ambiguousHorizComps = survivingHoriz.filter((h) => h.clusters.every((c) => survivingVertKeys.has(c.geoKey)));
        const ambiguousVertComps = survivingVert.filter((v) => v.clusters.every((c) => survivingHorizKeys.has(c.geoKey)));
        const isSubsetOfAny = (comp, groups) => {
            for (const g of groups) {
                if (comp.clusters.every((c) => g.has(c.geoKey)))
                    return true;
            }
            return false;
        };
        // 若本次是全量集合的首轮运行且未外部注入全局约束，则导出本轮求得的完整布局约束供后续高置信子集继承！
        const effectiveConstraints = globalConstraints ?? {
            suppressedHorizGroups: suppressedHorizComps.map((c) => new Set(c.clusters.map((x) => x.geoKey))),
            suppressedVertGroups: suppressedVertComps.map((c) => new Set(c.clusters.map((x) => x.geoKey))),
            ambiguousHorizGroups: ambiguousHorizComps.map((c) => new Set(c.clusters.map((x) => x.geoKey))),
            ambiguousVertGroups: ambiguousVertComps.map((c) => new Set(c.clusters.map((x) => x.geoKey))),
            budgetExceeded,
        };
        if (subset === uniqueBoxes) {
            computedLayoutConstraints = effectiveConstraints;
        }
        const activeSupHoriz = effectiveConstraints.suppressedHorizGroups;
        const activeSupVert = effectiveConstraints.suppressedVertGroups;
        const activeAmbHoriz = effectiveConstraints.ambiguousHorizGroups;
        const activeAmbVert = effectiveConstraints.ambiguousVertGroups;
        for (const h of survivingHoriz) {
            if (isSubsetOfAny(h, activeSupHoriz))
                continue;
            const localAmbiguous = h.clusters.every((c) => survivingVertKeys.has(c.geoKey));
            const inheritedAmbiguous = isSubsetOfAny(h, activeAmbHoriz);
            emitComponentPhrases(h, localAmbiguous || inheritedAmbiguous);
        }
        for (const v of survivingVert) {
            if (isSubsetOfAny(v, activeSupVert))
                continue;
            const localAmbiguous = v.clusters.every((c) => survivingHorizKeys.has(c.geoKey));
            const inheritedAmbiguous = isSubsetOfAny(v, activeAmbVert);
            emitComponentPhrases(v, localAmbiguous || inheritedAmbiguous);
        }
    };
    // 全量聚类（覆盖混合高低置信度拆字如 尺@0.95+码@0.20）+ 高置信独立聚类（继承完整布局方向限制，杜绝降低单个框置信度重新释放已被抑制的纵排组合！）
    runClusterPass(uniqueBoxes);
    const highConfOnly = uniqueBoxes.filter((b) => b.confidence >= LOW_CONFIDENCE_THRESHOLD);
    if (!budgetExceeded && highConfOnly.length >= 2 && highConfOnly.length < uniqueBoxes.length) {
        const inheritedForSub = globalConstraints ?? computedLayoutConstraints;
        // 子集运行使用完整布局求得的方向约束（防止丢失低置信框后破坏正交行结构）
        const prevGlobal = globalConstraints;
        globalConstraints = inheritedForSub;
        runClusterPass(highConfOnly);
        globalConstraints = prevGlobal;
    }
    return {
        phrases: [...phrasesByKey.values()],
        budgetExceeded,
        layoutConstraints: { ...computedLayoutConstraints, budgetExceeded },
    };
}
function computeDeterministicHitId(sourceDigest, unitId, crossUnitReassembled, contributorUnitIds, normalizedText, bbox) {
    // R8-019 & R9-024：JSON 元组同时编码单元类别（SINGLE/CROSS）、原始 unitId 及真实排序贡献单元集合，彻底阻断原始 unitId='CROSS:S' 与跨单元聚合冲突！
    const identityContributors = crossUnitReassembled
        ? [...contributorUnitIds].sort(compareCodeUnits)
        : [unitId];
    const raw = JSON.stringify([
        sourceDigest,
        crossUnitReassembled ? 'CROSS' : 'SINGLE',
        unitId,
        identityContributors,
        normalizedText,
        bbox.left,
        bbox.top,
        bbox.right,
        bbox.bottom,
    ]);
    return `OCR-${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12).toUpperCase()}`;
}
function categorySortRank(cat) {
    switch (cat) {
        case 'OLD_PROMOTION':
            return 0;
        case 'PRICE_SYMBOL':
            return 1;
        case 'SPEC_OR_SIZE_BAKED':
            return 2;
        case 'GENERAL_BAKED_TEXT':
            return 3;
    }
}
/** R6-017：最终命中数组完整确定性全序比较器，彻底消除 Map 插入顺序与输入换序影响 */
function compareOcrHitsDeterministic(a, b) {
    const sevDiff = (a.severity === 'HIGH' ? 0 : 1) - (b.severity === 'HIGH' ? 0 : 1);
    if (sevDiff !== 0)
        return sevDiff;
    const catDiff = categorySortRank(a.category) - categorySortRank(b.category);
    if (catDiff !== 0)
        return catDiff;
    const lcDiff = (a.lowConfidence ? 1 : 0) - (b.lowConfidence ? 1 : 0);
    if (lcDiff !== 0)
        return lcDiff;
    const actDiff = (a.actionRequired === 'ERASE_AND_REBUILD_BUCKET_A' ? 0 : 1) -
        (b.actionRequired === 'ERASE_AND_REBUILD_BUCKET_A' ? 0 : 1);
    if (actDiff !== 0)
        return actDiff;
    if (a.confidence !== b.confidence)
        return b.confidence - a.confidence;
    if (a.rawConfidence !== b.rawConfidence)
        return b.rawConfidence - a.rawConfidence;
    if (a.bbox.top !== b.bbox.top)
        return a.bbox.top - b.bbox.top;
    if (a.bbox.left !== b.bbox.left)
        return a.bbox.left - b.bbox.left;
    if (a.bbox.bottom !== b.bbox.bottom)
        return a.bbox.bottom - b.bbox.bottom;
    if (a.bbox.right !== b.bbox.right)
        return a.bbox.right - b.bbox.right;
    const normCmp = compareCodeUnits(a.normalizedText, b.normalizedText);
    if (normCmp !== 0)
        return normCmp;
    const rawCmp = compareCodeUnits(a.rawText, b.rawText);
    if (rawCmp !== 0)
        return rawCmp;
    const unitCmp = compareCodeUnits(a.unitId, b.unitId);
    if (unitCmp !== 0)
        return unitCmp;
    return compareCodeUnits(a.hitId, b.hitId);
}
function evaluateOcrUnitResultsInternal(params, capturedValidUnitIds) {
    const protocolIssues = [];
    let totalProtocolIssueCount = 0;
    let omittedProtocolIssueCount = 0;
    let budgetIssueRecorded = false;
    // R5-017：所有协议告警走统一有界入口；文档级 OCR_BUDGET_EXCEEDED 至多保留一条，同时独立记录总数与省略数！
    const pushProtocolIssue = (issue) => {
        if (issue.code === 'OCR_BUDGET_EXCEEDED') {
            if (budgetIssueRecorded)
                return;
            budgetIssueRecorded = true;
            totalProtocolIssueCount += 1;
            if (protocolIssues.length < MAX_PROTOCOL_ISSUES) {
                protocolIssues.push(issue);
            }
            else {
                protocolIssues[protocolIssues.length - 1] = issue;
                omittedProtocolIssueCount += 1;
            }
            return;
        }
        totalProtocolIssueCount += 1;
        if (protocolIssues.length < MAX_PROTOCOL_ISSUES) {
            protocolIssues.push(issue);
        }
        else {
            omittedProtocolIssueCount += 1;
        }
    };
    if (!isPlainObject(params)) {
        pushProtocolIssue({
            code: 'INVALID_RESULT_PAYLOAD',
            unitId: null,
            detail: 'evaluateOcrUnitResults 入参不是合法对象，拒绝判定为完整覆盖。',
        });
        return {
            ocrCoverageComplete: false,
            submittedUnitCount: 0,
            succeededUnitCount: 0,
            failedOrSkippedUnitCount: 0,
            missingUnitIds: [],
            protocolIssues,
            totalProtocolIssueCount,
            omittedProtocolIssueCount,
            hits: [],
            lowConfidenceHits: [],
            allPendingReviewHits: [],
        };
    }
    // R8-016：对 params 基础字段严格单次读取（含 sourceDigest！），彻底杜绝动态 getter 二次读取翻转来源一致性判定！
    let rawSourceDigest;
    let canvasWidthVal;
    let canvasHeightVal;
    try {
        rawSourceDigest = params['sourceDigest'];
        canvasWidthVal = params['canvasWidth'];
        canvasHeightVal = params['canvasHeight'];
    }
    catch (err) {
        pushProtocolIssue({
            code: 'INVALID_RESULT_PAYLOAD',
            unitId: null,
            detail: `读取 OCR 评估入参基础字段抛出异常：${safeFormatDiagnosticValue(err).slice(0, 160)}`,
        });
        return {
            ocrCoverageComplete: false,
            submittedUnitCount: 0,
            succeededUnitCount: 0,
            failedOrSkippedUnitCount: 0,
            missingUnitIds: [],
            protocolIssues,
            totalProtocolIssueCount,
            omittedProtocolIssueCount,
            hits: [],
            lowConfidenceHits: [],
            allPendingReviewHits: [],
        };
    }
    const sourceDigestValid = typeof rawSourceDigest === 'string' && rawSourceDigest.trim().length > 0;
    const sourceDigestVal = sourceDigestValid ? rawSourceDigest : '';
    if (!sourceDigestValid) {
        pushProtocolIssue({
            code: 'INVALID_RESULT_PAYLOAD',
            unitId: null,
            detail: '根文档 sourceDigest 缺失或非非空字符串，拒绝判定为完整覆盖。',
        });
    }
    const canvasBoundsValid = typeof canvasWidthVal === 'number' &&
        Number.isFinite(canvasWidthVal) &&
        canvasWidthVal > 0 &&
        typeof canvasHeightVal === 'number' &&
        Number.isFinite(canvasHeightVal) &&
        canvasHeightVal > 0;
    const safeCanvasWidth = canvasBoundsValid ? canvasWidthVal : 0;
    const safeCanvasHeight = canvasBoundsValid ? canvasHeightVal : 0;
    // R5-020 / R6-019 / R6-020：异常隔离地读取并快照 scanUnits，同时校验 canvasRect 画布实交、非稀疏数组及非退化仿射矩阵！
    let rawScanUnits = null;
    let scanUnitsInvalid = false;
    let scanUnitsReadFailed = false;
    try {
        rawScanUnits = params['scanUnits'];
    }
    catch (err) {
        scanUnitsInvalid = true;
        scanUnitsReadFailed = true;
        pushProtocolIssue({
            code: 'INVALID_RESULT_PAYLOAD',
            unitId: null,
            detail: `读取 scanUnits 属性抛出异常：${safeFormatDiagnosticValue(err).slice(0, 160)}`,
        });
    }
    const validatedUnits = [];
    const unitById = new Map();
    let ocrBudgetExceeded = false;
    let totalContributorsSeen = 0;
    if (!scanUnitsReadFailed) {
        const scanUnitsArr = readStrictArrayLength(rawScanUnits);
        if (!scanUnitsArr.ok) {
            scanUnitsInvalid = true;
            pushProtocolIssue({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId: null,
                detail: `提交的 scanUnits 清单数组结构非法（${scanUnitsArr.reason}），禁止判定为完整覆盖。`,
            });
        }
        else if (scanUnitsArr.length > MAX_SCAN_UNITS_PER_DOCUMENT) {
            // R8-018：遍历前直接按清单上限拦截，杜绝百万稀疏空槽或超大规模 scanUnits 消耗无界遍历工作量！
            scanUnitsInvalid = true;
            ocrBudgetExceeded = true;
            pushProtocolIssue({
                code: 'OCR_BUDGET_EXCEEDED',
                unitId: null,
                detail: `提交的 scanUnits 数量 (${scanUnitsArr.length}) 超出上限 ${MAX_SCAN_UNITS_PER_DOCUMENT}，拒绝遍历并禁止判 CLEAN。`,
            });
        }
        else {
            const unitsLen = scanUnitsArr.length;
            for (let idx = 0; idx < unitsLen; idx += 1) {
                let rawUnit;
                try {
                    if (!Object.prototype.hasOwnProperty.call(rawScanUnits, idx)) {
                        scanUnitsInvalid = true;
                        pushProtocolIssue({
                            code: 'INVALID_RESULT_PAYLOAD',
                            unitId: null,
                            detail: `scanUnits[${idx}] 为稀疏空槽，拒绝采信。`,
                        });
                        continue;
                    }
                    rawUnit = rawScanUnits[idx];
                }
                catch (err) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: null,
                        detail: `读取 scanUnits[${idx}] 抛出异常：${safeFormatDiagnosticValue(err).slice(0, 160)}`,
                    });
                    continue;
                }
                if (!isPlainObject(rawUnit)) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: null,
                        detail: `scanUnits[${idx}] 不是合法对象。`,
                    });
                    continue;
                }
                // R8-022：完整单次读取并核验全部扫描单元元数据，严禁静默改写非法 pixelDigest/unitKind/pixelVerificationStatus/priority！
                let uId;
                let rawCanvasRect;
                let rawP2c;
                let rawUnitSourceDigest;
                let rawPixelDigest;
                let rawSectionId;
                let rawSectioningMethod;
                let rawUnitKind;
                let rawPixelVerStatus;
                let rawPriority;
                let rawRenderRecipeVersion;
                let rawContributorNodeIds;
                let rawContributorLayerPaths;
                try {
                    uId = rawUnit['unitId'];
                    rawCanvasRect = rawUnit['canvasRect'];
                    rawP2c = rawUnit['pixelToCanvas'];
                    rawUnitSourceDigest = rawUnit['sourceDigest'];
                    rawPixelDigest = rawUnit['pixelDigest'];
                    rawSectionId = rawUnit['sectionId'];
                    rawSectioningMethod = rawUnit['sectioningMethod'];
                    rawUnitKind = rawUnit['unitKind'];
                    rawPixelVerStatus = rawUnit['pixelVerificationStatus'];
                    rawPriority = rawUnit['priority'];
                    rawRenderRecipeVersion = rawUnit['renderRecipeVersion'];
                    rawContributorNodeIds = rawUnit['contributorNodeIds'];
                    rawContributorLayerPaths = rawUnit['contributorLayerPaths'];
                }
                catch (err) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: null,
                        detail: `读取 scanUnits[${idx}] 属性抛出异常：${safeFormatDiagnosticValue(err).slice(0, 160)}`,
                    });
                    continue;
                }
                if (typeof uId !== 'string' || uId.trim().length === 0) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: null,
                        detail: `scanUnits[${idx}] 缺少非空字符串 unitId。`,
                    });
                    continue;
                }
                if (unitById.has(uId)) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'DUPLICATE_UNIT_ID',
                        unitId: uId,
                        detail: `提交清单 scanUnits 中包含重复 unitId "${uId}"。`,
                    });
                    continue;
                }
                // R7-014：校验扫描单元 sourceDigest 与根文档 sourceDigest 严格一致，杜绝跨文档串包！
                if (typeof rawUnitSourceDigest !== 'string' ||
                    rawUnitSourceDigest.trim().length === 0 ||
                    !sourceDigestValid ||
                    rawUnitSourceDigest !== sourceDigestVal) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 的 sourceDigest 与文档来源摘要不一致或缺失，禁止判为完整覆盖。`,
                    });
                    continue;
                }
                // R8-022：pixelDigest 仅允许显式 null 或非空字符串，拒绝 0 / {} / "" / undefined 静默转为 null！
                if (rawPixelDigest !== null &&
                    (typeof rawPixelDigest !== 'string' || rawPixelDigest.trim().length === 0)) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 的 pixelDigest 非法（仅允许显式 null 或非空字符串），拒绝静默改写。`,
                    });
                    continue;
                }
                const safePixelDigest = rawPixelDigest;
                if (typeof rawSectionId !== 'string' || rawSectionId.trim().length === 0) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 缺少合法非空 sectionId。`,
                    });
                    continue;
                }
                // R9-023：严格按 TypeScript 必填契约校验 sectioningMethod，缺失时禁止静默补写！
                if (rawSectioningMethod !== 'PROVISIONAL_FIXED_1200PX_BAND_PENDING_VALLEY_SPLIT') {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 缺失或含非法 sectioningMethod="${safeFormatDiagnosticValue(rawSectioningMethod)}"。`,
                    });
                    continue;
                }
                if (typeof rawUnitKind !== 'string' || !VALID_OCR_SCAN_UNIT_KINDS.has(rawUnitKind)) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 含非法 unitKind="${safeFormatDiagnosticValue(rawUnitKind)}"。`,
                    });
                    continue;
                }
                if (typeof rawPixelVerStatus !== 'string' || !VALID_PIXEL_VERIFICATION_STATUSES.has(rawPixelVerStatus)) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 含非法 pixelVerificationStatus="${safeFormatDiagnosticValue(rawPixelVerStatus)}"。`,
                    });
                    continue;
                }
                if (typeof rawPriority !== 'string' || !VALID_PRIORITIES.has(rawPriority)) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 含非法 priority="${safeFormatDiagnosticValue(rawPriority)}"。`,
                    });
                    continue;
                }
                // R9-023：严格按 TypeScript 必填契约校验 renderRecipeVersion，缺失时禁止静默补写！
                if (rawRenderRecipeVersion !== 'p02.v4') {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 缺失或含非法 renderRecipeVersion="${safeFormatDiagnosticValue(rawRenderRecipeVersion)}"。`,
                    });
                    continue;
                }
                const rectCheck = parseAndValidateBBoxStructure(rawCanvasRect);
                const p2cCheck = parseAndValidatePixelToCanvas(rawP2c);
                if (!rectCheck.valid || !p2cCheck.valid) {
                    scanUnitsInvalid = true;
                    const reasonDetail = !rectCheck.valid
                        ? `canvasRect=${rectCheck.reason}`
                        : !p2cCheck.valid
                            ? `pixelToCanvas=${p2cCheck.reason}`
                            : 'UNKNOWN';
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 几何定义非法（${reasonDetail}）。`,
                    });
                    continue;
                }
                let effectiveRectInCanvas = rectCheck.bbox;
                if (canvasBoundsValid) {
                    const ur = rectCheck.bbox;
                    const outOfCanvas = ur.left < -BBOX_BOUNDS_TOLERANCE_PX ||
                        ur.top < -BBOX_BOUNDS_TOLERANCE_PX ||
                        ur.right > safeCanvasWidth + BBOX_BOUNDS_TOLERANCE_PX ||
                        ur.bottom > safeCanvasHeight + BBOX_BOUNDS_TOLERANCE_PX;
                    const interLeft = Math.max(ur.left, 0);
                    const interTop = Math.max(ur.top, 0);
                    const interRight = Math.min(ur.right, safeCanvasWidth);
                    const interBottom = Math.min(ur.bottom, safeCanvasHeight);
                    const interW = interRight - interLeft;
                    const interH = interBottom - interTop;
                    if (outOfCanvas || interW <= 0 || interH <= 0) {
                        scanUnitsInvalid = true;
                        pushProtocolIssue({
                            code: 'INVALID_RESULT_PAYLOAD',
                            unitId: uId,
                            detail: `scanUnits[${idx}] ("${uId}") 的 canvasRect 越出画布或与画布无正面积实交，拒绝判为完整覆盖。`,
                        });
                        continue;
                    }
                    effectiveRectInCanvas = {
                        left: interLeft,
                        top: interTop,
                        right: interRight,
                        bottom: interBottom,
                        width: interW,
                        height: interH,
                    };
                }
                // R7-013 & R8-015 & R9-021 & R9-022：在 canvasRect ∩ 真实画布 上校验仿射变换与非负局部象限的真实三方正面积交集！
                const domainCompat = validatePixelToCanvasCompatibleWithRect(p2cCheck.matrix, rectCheck.bbox, effectiveRectInCanvas);
                if (!domainCompat.ok) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 的 pixelToCanvas 与真实画布内扫描区域不相容（${domainCompat.reason}），拒绝判为完整覆盖。`,
                    });
                    continue;
                }
                // R8-017 & R8-018：成对严格校验 contributorNodeIds 与 contributorLayerPaths（有界预算 + 零空槽 + 零吞错 + 等长配对！）
                const nodeIdsArr = readStrictArrayLength(rawContributorNodeIds);
                const layerPathsArr = readStrictArrayLength(rawContributorLayerPaths);
                if (!nodeIdsArr.ok || !layerPathsArr.ok) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 的贡献图层数组结构非法（nodeIds=${nodeIdsArr.ok ? 'ok' : nodeIdsArr.reason}, layerPaths=${layerPathsArr.ok ? 'ok' : layerPathsArr.reason}）。`,
                    });
                    continue;
                }
                if (nodeIdsArr.length > MAX_CONTRIBUTORS_PER_UNIT ||
                    layerPathsArr.length > MAX_CONTRIBUTORS_PER_UNIT ||
                    totalContributorsSeen + nodeIdsArr.length + layerPathsArr.length > MAX_TOTAL_CONTRIBUTORS_PER_DOCUMENT) {
                    scanUnitsInvalid = true;
                    ocrBudgetExceeded = true;
                    pushProtocolIssue({
                        code: 'OCR_BUDGET_EXCEEDED',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 的贡献图层元数据数量超出预算上限（${nodeIdsArr.length}/${layerPathsArr.length}），拒绝继续遍历。`,
                    });
                    break;
                }
                if (nodeIdsArr.length === 0 || nodeIdsArr.length !== layerPathsArr.length) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 的 contributorNodeIds(${nodeIdsArr.length}) 与 contributorLayerPaths(${layerPathsArr.length}) 为空或长度不配对。`,
                    });
                    continue;
                }
                totalContributorsSeen += nodeIdsArr.length + layerPathsArr.length;
                const safeNodeIds = [];
                const safeLayerPaths = [];
                let contributorsMalformed = false;
                for (let k = 0; k < nodeIdsArr.length; k += 1) {
                    try {
                        if (!Object.prototype.hasOwnProperty.call(rawContributorNodeIds, k) ||
                            !Object.prototype.hasOwnProperty.call(rawContributorLayerPaths, k)) {
                            contributorsMalformed = true;
                            break;
                        }
                        const nid = rawContributorNodeIds[k];
                        const lpath = rawContributorLayerPaths[k];
                        if (typeof nid !== 'string' || !nid.trim() || typeof lpath !== 'string' || !lpath.trim()) {
                            contributorsMalformed = true;
                            break;
                        }
                        safeNodeIds.push(nid);
                        safeLayerPaths.push(lpath);
                    }
                    catch {
                        contributorsMalformed = true;
                        break;
                    }
                }
                if (contributorsMalformed) {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `scanUnits[${idx}] ("${uId}") 的贡献图层节点与路径存在空槽、非法元素或读取异常，拒绝构造错配图层归属。`,
                    });
                    continue;
                }
                // R8-022：保留真实 pixelVerificationStatus；若非 VERIFIED，仍保留该单元以便检出假字，但显式记录未验证诊断并禁止宣称完整覆盖！
                const safePixelVerStatus = rawPixelVerStatus;
                if (safePixelVerStatus !== 'VERIFIED') {
                    scanUnitsInvalid = true;
                    pushProtocolIssue({
                        code: 'INVALID_RESULT_PAYLOAD',
                        unitId: uId,
                        detail: `扫描单元 "${uId}" 的 pixelVerificationStatus="${safePixelVerStatus}" 非 VERIFIED，无法声明已验证完整覆盖。`,
                    });
                }
                const safeUnit = {
                    unitId: uId,
                    sectionId: rawSectionId,
                    sectioningMethod: 'PROVISIONAL_FIXED_1200PX_BAND_PENDING_VALLEY_SPLIT',
                    unitKind: rawUnitKind,
                    pixelVerificationStatus: safePixelVerStatus,
                    sourceDigest: rawUnitSourceDigest,
                    pixelDigest: safePixelDigest,
                    contributorNodeIds: safeNodeIds,
                    contributorLayerPaths: safeLayerPaths,
                    canvasRect: rectCheck.bbox,
                    pixelToCanvas: p2cCheck.matrix,
                    priority: rawPriority,
                    renderRecipeVersion: 'p02.v4',
                };
                validatedUnits.push(safeUnit);
                unitById.set(uId, safeUnit);
                capturedValidUnitIds.push(uId);
            }
        }
    }
    const validUnitIds = validatedUnits.map((u) => u.unitId);
    if (!canvasBoundsValid) {
        pushProtocolIssue({
            code: 'INVALID_CANVAS_BOUNDS',
            unitId: null,
            detail: `画布尺寸非法（${safeFormatDiagnosticValue(canvasWidthVal)}×${safeFormatDiagnosticValue(canvasHeightVal)}），拒绝执行 OCR 校验与 CLEAN 判定。`,
        });
        return {
            ocrCoverageComplete: false,
            submittedUnitCount: validatedUnits.length,
            succeededUnitCount: 0,
            failedOrSkippedUnitCount: 0,
            missingUnitIds: validUnitIds,
            protocolIssues,
            totalProtocolIssueCount,
            omittedProtocolIssueCount,
            hits: [],
            lowConfidenceHits: [],
            allPendingReviewHits: [],
        };
    }
    let rawResults = null;
    let resultsReadThrew = false;
    try {
        rawResults = params['results'];
    }
    catch (err) {
        resultsReadThrew = true;
        pushProtocolIssue({
            code: 'INVALID_RESULT_PAYLOAD',
            unitId: null,
            detail: `读取 OCR 响应根数组抛出异常：${safeFormatDiagnosticValue(err).slice(0, 160)}`,
        });
    }
    const resultsArr = resultsReadThrew ? ({ ok: false, reason: 'READ_THREW' }) : readStrictArrayLength(rawResults);
    if (!resultsArr.ok) {
        if (!resultsReadThrew) {
            pushProtocolIssue({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId: null,
                detail: `OCR 响应根数组结构非法（${resultsArr.reason}），拒绝采信。`,
            });
        }
        return {
            ocrCoverageComplete: false,
            submittedUnitCount: validatedUnits.length,
            succeededUnitCount: 0,
            failedOrSkippedUnitCount: 0,
            missingUnitIds: validUnitIds,
            protocolIssues,
            totalProtocolIssueCount,
            omittedProtocolIssueCount,
            hits: [],
            lowConfidenceHits: [],
            allPendingReviewHits: [],
        };
    }
    const resultsLen = resultsArr.length;
    const seenUnitIds = new Set();
    const duplicateUnitIds = new Set();
    const succeededUnitIds = new Set();
    let failedOrSkippedUnitCount = 0;
    const allValidatedBoxes = [];
    const boxesByUnitId = new Map();
    let boxSeq = 0;
    let totalRawBoxesSeen = 0;
    const maxRootResults = MAX_OCR_BOXES_PER_DOCUMENT;
    let rootResultsSeen = 0;
    for (let rIdx = 0; rIdx < resultsLen; rIdx += 1) {
        if (rootResultsSeen >= maxRootResults) {
            ocrBudgetExceeded = true;
            pushProtocolIssue({
                code: 'OCR_BUDGET_EXCEEDED',
                unitId: null,
                detail: `OCR 回包根数组条目数超出上限 ${maxRootResults}，拒绝继续全量处理并禁止判 CLEAN。`,
            });
            break;
        }
        rootResultsSeen += 1;
        let rawResult;
        try {
            if (!Object.prototype.hasOwnProperty.call(rawResults, rIdx)) {
                pushProtocolIssue({
                    code: 'INVALID_RESULT_PAYLOAD',
                    unitId: null,
                    detail: `OCR 响应根数组 results[${rIdx}] 为稀疏空槽，拒绝采信。`,
                });
                continue;
            }
            rawResult = rawResults[rIdx];
        }
        catch (err) {
            pushProtocolIssue({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId: null,
                detail: `读取 results[${rIdx}] 抛出异常：${safeFormatDiagnosticValue(err).slice(0, 160)}`,
            });
            continue;
        }
        if (!isPlainObject(rawResult)) {
            pushProtocolIssue({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId: null,
                detail: 'OCR 单元回包不是合法对象。',
            });
            continue;
        }
        let rawResultUnitId;
        let status;
        let rawErrorCode;
        let returnedDigest;
        let rawScale;
        let rawCoordSpace;
        let recognizedRaw;
        let rawLayerId;
        let rawLayerPath;
        try {
            rawResultUnitId = rawResult['unitId'];
            status = rawResult['status'];
            rawErrorCode = rawResult['errorCode'];
            returnedDigest = rawResult['pixelDigest'];
            rawScale = rawResult['confidenceScale'];
            rawCoordSpace = rawResult['coordinateSpace'];
            recognizedRaw = rawResult['recognizedTexts'];
            rawLayerId = rawResult['layerId'];
            rawLayerPath = rawResult['layerPath'];
        }
        catch (err) {
            pushProtocolIssue({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId: null,
                detail: `读取 OCR 单元回包 results[${rIdx}] 属性抛出异常：${safeFormatDiagnosticValue(err).slice(0, 160)}`,
            });
            continue;
        }
        if (typeof rawResultUnitId !== 'string' || !rawResultUnitId.trim()) {
            pushProtocolIssue({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId: null,
                detail: 'OCR 单元回包缺少非空字符串 unitId。',
            });
            continue;
        }
        const unitId = rawResultUnitId;
        const unit = unitById.get(unitId);
        if (!unit) {
            pushProtocolIssue({
                code: 'UNKNOWN_UNIT_ID',
                unitId,
                detail: `OCR 响应包含未提交的未知扫描单元 ID "${unitId}"，已拒绝采信。`,
            });
            continue;
        }
        // R8-020：重复 unitId 记入 DUPLICATE_UNIT_ID 并禁止判为成功，同时仍提取后续冲突回包的全部假字证据，确保正反返回顺序产出完全一致的审核证据！
        let isDuplicateEntry = false;
        if (seenUnitIds.has(unitId)) {
            isDuplicateEntry = true;
            duplicateUnitIds.add(unitId);
            succeededUnitIds.delete(unitId);
            pushProtocolIssue({
                code: 'DUPLICATE_UNIT_ID',
                unitId,
                detail: `扫描单元 "${unitId}" 返回了重复结果，违反每单元恰好返回一次的不变量（仍合并全部冲突证据供审阅）。`,
            });
        }
        else {
            seenUnitIds.add(unitId);
        }
        if (status === 'FAILED' || status === 'SKIPPED' || status === 'TIMEOUT') {
            failedOrSkippedUnitCount += 1;
            pushProtocolIssue({
                code: 'UNIT_EXECUTION_FAILED',
                unitId,
                detail: `扫描单元 "${unitId}" 执行未成功（status=${status}, errorCode=${safeFormatDiagnosticValue(rawErrorCode ?? '')}）。`,
            });
            continue;
        }
        if (status !== 'SUCCEEDED') {
            pushProtocolIssue({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId,
                detail: `扫描单元 "${unitId}" 包含非法 status="${safeFormatDiagnosticValue(status)}"。`,
            });
            continue;
        }
        if (returnedDigest !== undefined &&
            returnedDigest !== null &&
            (typeof returnedDigest !== 'string' || returnedDigest.trim().length === 0)) {
            pushProtocolIssue({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId,
                detail: `扫描单元 "${unitId}" 的 pixelDigest 字段非法（仅允许省略、null 或非空字符串）。`,
            });
            continue;
        }
        if (typeof returnedDigest === 'string' && returnedDigest.length > 0 && unit.pixelDigest && returnedDigest !== unit.pixelDigest) {
            pushProtocolIssue({
                code: 'PIXEL_DIGEST_MISMATCH',
                unitId,
                detail: `扫描单元 "${unitId}" 回传 pixelDigest 与本次解析摘要不一致，疑似跨版本串包。`,
            });
            continue;
        }
        if (rawScale !== undefined && rawScale !== 'UNIT_INTERVAL' && rawScale !== 'PERCENT_0_100') {
            pushProtocolIssue({
                code: 'INVALID_CONFIDENCE_SCALE',
                unitId,
                detail: `扫描单元 "${unitId}" 含非法 confidenceScale="${safeFormatDiagnosticValue(rawScale)}"（仅允 UNIT_INTERVAL / PERCENT_0_100）。`,
            });
            continue;
        }
        const scale = rawScale ?? 'UNIT_INTERVAL';
        if (rawCoordSpace !== undefined && rawCoordSpace !== 'CANVAS' && rawCoordSpace !== 'UNIT_LOCAL') {
            pushProtocolIssue({
                code: 'INVALID_COORDINATE_SPACE',
                unitId,
                detail: `扫描单元 "${unitId}" 含非法 coordinateSpace="${safeFormatDiagnosticValue(rawCoordSpace)}"（仅允 CANVAS / UNIT_LOCAL）。`,
            });
            continue;
        }
        const coordSpace = rawCoordSpace ?? 'CANVAS';
        // R7-008：按自有索引严格快照 recognizedTexts，彻底绕开自定义 Symbol.iterator 与非法 length Proxy！
        const recArr = readStrictArrayLength(recognizedRaw);
        if (!recArr.ok) {
            pushProtocolIssue({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId,
                detail: `扫描单元 "${unitId}" 的 recognizedTexts 数组结构非法（${recArr.reason}），拒绝采信。`,
            });
            continue;
        }
        const layerId = (Array.isArray(unit.contributorNodeIds) ? unit.contributorNodeIds[0] : undefined) ??
            (typeof rawLayerId === 'string' ? rawLayerId : unitId);
        const layerPath = (Array.isArray(unit.contributorLayerPaths) ? unit.contributorLayerPaths[0] : undefined) ??
            (typeof rawLayerPath === 'string' ? rawLayerPath : unitId);
        const validBoxes = [];
        let unitHasPayloadError = false;
        for (let bIdx = 0; bIdx < recArr.length; bIdx += 1) {
            if (totalRawBoxesSeen >= MAX_OCR_BOXES_PER_DOCUMENT) {
                ocrBudgetExceeded = true;
                unitHasPayloadError = true;
                pushProtocolIssue({
                    code: 'OCR_BUDGET_EXCEEDED',
                    unitId: null,
                    detail: `文档 OCR 原始文本框总数（含无效项）超出上限 ${MAX_OCR_BOXES_PER_DOCUMENT}，拒绝继续全量处理并禁止判 CLEAN。`,
                });
                break;
            }
            totalRawBoxesSeen += 1;
            let rawBox;
            try {
                if (!Object.prototype.hasOwnProperty.call(recognizedRaw, bIdx)) {
                    unitHasPayloadError = true;
                    pushProtocolIssue({
                        code: 'INVALID_TEXT_BOX',
                        unitId,
                        detail: `扫描单元 "${unitId}" 的 recognizedTexts[${bIdx}] 为稀疏空槽，拒绝忽略。`,
                    });
                    continue;
                }
                rawBox = recognizedRaw[bIdx];
            }
            catch (err) {
                unitHasPayloadError = true;
                pushProtocolIssue({
                    code: 'INVALID_TEXT_BOX',
                    unitId,
                    detail: `读取扫描单元 "${unitId}" 的 recognizedTexts[${bIdx}] 抛出异常：${safeFormatDiagnosticValue(err).slice(0, 120)}`,
                });
                continue;
            }
            if (!isPlainObject(rawBox)) {
                unitHasPayloadError = true;
                pushProtocolIssue({
                    code: 'INVALID_TEXT_BOX',
                    unitId,
                    detail: `扫描单元 "${unitId}" 的 recognizedTexts 含非对象元素。`,
                });
                continue;
            }
            let rawText;
            let rawBoxBBox;
            let rawBoxConfidence;
            try {
                rawText = rawBox['text'];
                rawBoxBBox = rawBox['bbox'];
                rawBoxConfidence = rawBox['confidence'];
            }
            catch (err) {
                unitHasPayloadError = true;
                pushProtocolIssue({
                    code: 'INVALID_TEXT_BOX',
                    unitId,
                    detail: `读取扫描单元 "${unitId}" 的 recognizedTexts[${bIdx}] 属性抛出异常：${safeFormatDiagnosticValue(err).slice(0, 120)}`,
                });
                continue;
            }
            const normalizedRawText = typeof rawText === 'string' ? normalizeOcrText(rawText) : '';
            if (typeof rawText !== 'string' || normalizedRawText.length === 0) {
                unitHasPayloadError = true;
                pushProtocolIssue({
                    code: 'INVALID_TEXT_BOX',
                    unitId,
                    detail: `扫描单元 "${unitId}" 含非字符串、纯空白或仅含不可见格式控制字符的文本项，禁止静默忽略。`,
                });
                continue;
            }
            const boxStruct = parseAndValidateBBoxStructure(rawBoxBBox);
            if (!boxStruct.valid) {
                unitHasPayloadError = true;
                pushProtocolIssue({
                    code: 'INVALID_TEXT_BOX',
                    unitId,
                    detail: `扫描单元 "${unitId}" 含非法坐标框（${boxStruct.reason}）。`,
                });
                continue;
            }
            const transformed = transformBoxToCanvas(boxStruct.bbox, unit, coordSpace);
            if (!transformed.valid) {
                unitHasPayloadError = true;
                pushProtocolIssue({
                    code: 'INVALID_TEXT_BOX',
                    unitId,
                    detail: `扫描单元 "${unitId}" 坐标框变换后退化为零面积或非有限值（${transformed.reason}，coordSpace=${coordSpace}）。`,
                });
                continue;
            }
            const canvasBox = transformed.bbox;
            const boundsCheck = validateBoxWithinUnitAndCanvas(canvasBox, unit, safeCanvasWidth, safeCanvasHeight);
            if (!boundsCheck.ok) {
                unitHasPayloadError = true;
                pushProtocolIssue({
                    code: boundsCheck.code,
                    unitId,
                    detail: `扫描单元 "${unitId}" 坐标框越出画布或所属单元范围（${boundsCheck.reason}，coordSpace=${coordSpace}）。`,
                });
                continue;
            }
            const confVerdict = validateAndNormalizeConfidence(rawBoxConfidence, scale);
            if (!confVerdict.valid) {
                unitHasPayloadError = true;
                pushProtocolIssue({
                    code: 'INVALID_CONFIDENCE',
                    unitId,
                    detail: `扫描单元 "${unitId}" 含非法置信度（${confVerdict.reason}），禁止静默钳制。`,
                });
                continue;
            }
            boxSeq += 1;
            const vb = {
                globalIndex: boxSeq,
                unitId,
                sectionId: typeof unit.sectionId === 'string' ? unit.sectionId : 'S0',
                layerId,
                layerPath,
                coordinateSpace: coordSpace,
                confidenceScale: scale,
                rawText,
                normalizedText: normalizedRawText,
                confidence: confVerdict.normalized,
                rawConfidence: confVerdict.rawNum,
                rawBBox: boxStruct.bbox,
                bbox: canvasBox,
            };
            validBoxes.push(vb);
            allValidatedBoxes.push(vb);
        }
        const existingUnitBoxes = boxesByUnitId.get(unitId);
        if (existingUnitBoxes) {
            existingUnitBoxes.push(...validBoxes);
        }
        else {
            boxesByUnitId.set(unitId, validBoxes);
        }
        if (!unitHasPayloadError && !ocrBudgetExceeded && !isDuplicateEntry && !duplicateUnitIds.has(unitId)) {
            succeededUnitIds.add(unitId);
        }
    }
    // R7-012：先基于全文档完整几何集合求得统一的方向抑制与歧义约束，再向单单元内聚类、高置信子集及跨单元重组单向继承！
    const candidatePhrases = [];
    let globalLayoutConstraints;
    if (boxesByUnitId.size > 1 && allValidatedBoxes.length > 1) {
        const crossRes = buildSpatialPhrases(allValidatedBoxes, false, true);
        globalLayoutConstraints = crossRes.layoutConstraints;
        candidatePhrases.push(...crossRes.phrases);
        if (crossRes.budgetExceeded) {
            ocrBudgetExceeded = true;
            pushProtocolIssue({
                code: 'OCR_BUDGET_EXCEEDED',
                unitId: null,
                detail: `跨单元 OCR 空间聚类配对比较次数、候选路径数或单分量规模超出上限，评估未完成并禁止判 CLEAN。`,
            });
        }
    }
    // 同单元内空间聚类（单框 + 同行/同列重组，继承全局方向约束！）
    for (const unitBoxes of boxesByUnitId.values()) {
        const res = buildSpatialPhrases(unitBoxes, true, false, globalLayoutConstraints);
        candidatePhrases.push(...res.phrases);
        if (res.budgetExceeded) {
            ocrBudgetExceeded = true;
            pushProtocolIssue({
                code: 'OCR_BUDGET_EXCEEDED',
                unitId: null,
                detail: `OCR 空间聚类配对比较次数、候选路径数或单分量规模超出上限，评估未完成并禁止判 CLEAN。`,
            });
        }
    }
    const flaggedEntries = [];
    const consumedByReassembledHigh = new Set();
    for (const phrase of candidatePhrases) {
        const verdict = classifyOcrRecognizedText(phrase.rawText);
        if (!verdict.flagged || !verdict.category)
            continue;
        flaggedEntries.push({ phrase, verdict });
        if (phrase.reassembledFromFragments &&
            !phrase.axisAmbiguous &&
            verdict.severity === 'HIGH' &&
            phrase.confidence >= LOW_CONFIDENCE_THRESHOLD) {
            for (const idx of phrase.contributorBoxIndices) {
                consumedByReassembledHigh.add(idx);
            }
        }
    }
    const hitsById = new Map();
    for (const { phrase, verdict } of flaggedEntries) {
        if (!verdict.category)
            continue;
        if (!phrase.reassembledFromFragments &&
            verdict.category === 'GENERAL_BAKED_TEXT' &&
            phrase.contributorBoxIndices.every((idx) => consumedByReassembledHigh.has(idx))) {
            continue;
        }
        const hitId = computeDeterministicHitId(sourceDigestVal, phrase.unitId, phrase.crossUnitReassembled, phrase.contributorUnitIds, verdict.normalizedText, phrase.bbox);
        const lowConfidence = phrase.confidence < LOW_CONFIDENCE_THRESHOLD;
        const actionRequired = verdict.category === 'GENERAL_BAKED_TEXT' ||
            lowConfidence ||
            verdict.forceHumanReviewOnly ||
            phrase.axisAmbiguous
            ? 'HUMAN_REVIEW_REQUIRED'
            : 'ERASE_AND_REBUILD_BUCKET_A';
        const hit = {
            hitId,
            unitId: phrase.unitId,
            contributorUnitIds: phrase.contributorUnitIds,
            layerId: phrase.layerId,
            layerPath: phrase.layerPath,
            coordinateSpace: phrase.coordinateSpace,
            confidenceScale: phrase.confidenceScale,
            rawBBox: phrase.rawBBox,
            bbox: phrase.bbox,
            rawText: phrase.rawText.trim(),
            normalizedText: verdict.normalizedText,
            text: verdict.normalizedText,
            confidence: phrase.confidence,
            rawConfidence: phrase.rawConfidence,
            lowConfidence,
            sourceBoxCount: phrase.sourceBoxCount,
            sourceBoxes: phrase.sourceBoxes,
            reassembledFromFragments: phrase.reassembledFromFragments,
            crossUnitReassembled: phrase.crossUnitReassembled,
            category: verdict.category,
            severity: verdict.severity,
            matchedPatterns: verdict.matchedPatterns,
            clearedByHuman: false,
            actionRequired,
        };
        const prev = hitsById.get(hitId);
        if (!prev ||
            compareConfidenceDescDeterministic(hit.confidence, hit.rawConfidence, hit.rawText, hit.rawBBox, hit.unitId, hit.coordinateSpace, hit.confidenceScale, prev.confidence, prev.rawConfidence, prev.rawText, prev.rawBBox, prev.unitId, prev.coordinateSpace, prev.confidenceScale) > 0) {
            hitsById.set(hitId, hit);
        }
    }
    const hits = [];
    const lowConfidenceHits = [];
    for (const hit of hitsById.values()) {
        if (hit.lowConfidence)
            lowConfidenceHits.push(hit);
        else
            hits.push(hit);
    }
    hits.sort(compareOcrHitsDeterministic);
    lowConfidenceHits.sort(compareOcrHitsDeterministic);
    const missingUnitIds = [];
    for (const u of validatedUnits) {
        if (!seenUnitIds.has(u.unitId)) {
            missingUnitIds.push(u.unitId);
            pushProtocolIssue({
                code: 'MISSING_UNIT_RESULT',
                unitId: u.unitId,
                detail: `已提交的扫描单元 "${u.unitId}" 未在 OCR 响应中返回，禁止判定为 CLEAN。`,
            });
        }
    }
    const ocrCoverageComplete = !scanUnitsInvalid &&
        !ocrBudgetExceeded &&
        validatedUnits.length === succeededUnitIds.size &&
        missingUnitIds.length === 0 &&
        failedOrSkippedUnitCount === 0 &&
        totalProtocolIssueCount === 0;
    return {
        ocrCoverageComplete,
        submittedUnitCount: validatedUnits.length,
        succeededUnitCount: succeededUnitIds.size,
        failedOrSkippedUnitCount,
        missingUnitIds,
        protocolIssues,
        totalProtocolIssueCount,
        omittedProtocolIssueCount,
        hits,
        lowConfidenceHits,
        allPendingReviewHits: [...hits, ...lowConfidenceHits],
    };
}
/**
 * 公开 OCR 协议与假字评估入口（R3-019 / R5-020 / R6-019 / R6-020：顶层异常隔离 + 仅依赖已建立的安全快照构造失败回执，绝不再触碰原始入参或抛裸异常）。
 */
export function evaluateOcrUnitResults(params) {
    const capturedValidUnitIds = [];
    try {
        return evaluateOcrUnitResultsInternal(params, capturedValidUnitIds);
    }
    catch (err) {
        const safeUnitIds = [...capturedValidUnitIds];
        return {
            ocrCoverageComplete: false,
            submittedUnitCount: safeUnitIds.length,
            succeededUnitCount: 0,
            failedOrSkippedUnitCount: 0,
            missingUnitIds: safeUnitIds,
            protocolIssues: [
                {
                    code: 'INVALID_RESULT_PAYLOAD',
                    unitId: null,
                    detail: `OCR 回包评估捕获异常并已安全转为结构化失败：${safeFormatDiagnosticValue(err).slice(0, 200)}`,
                },
            ],
            totalProtocolIssueCount: 1,
            omittedProtocolIssueCount: 0,
            hits: [],
            lowConfidenceHits: [],
            allPendingReviewHits: [],
        };
    }
}
//# sourceMappingURL=ocr-sweep.js.map