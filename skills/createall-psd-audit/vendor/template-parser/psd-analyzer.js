import { buildSemanticManifest } from './semantic-classifier.js';
import { measureRasterGeometry } from './raster-geometry.js';
import { extractVisualCutCandidates } from './module-segmenter.js';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { types as utilTypes } from 'node:util';
import { getCompositeImageData, getLayerImageData, getLayerMaskImageData, getLayerRealMaskImageData, initializeCanvas, readPsd, } from 'ag-psd';
import { checkCompositeCompressionHeader, hasInvertedRawRect, validateRawCompositeIntegrity, validateRawLayerChannelsIntegrity, validateRawMaskChannelIntegrity, } from './channel-integrity.js';
import { auditRawPsdTextEngineData, } from './engine-data-audit.js';
import { buildFontAuditReport, validateAndSnapshotCustomFontRules, } from './font-policy.js';
import { readPsdHeaderFromBytes, readPsdHeaderFromFile } from './header.js';
import { createOfflineHeuristicOcrAdapter, evaluateOcrUnitResults, safeFormatDiagnosticValue, stripInvisibleForVisibilityCheck, } from './ocr-sweep.js';
import { LOADED_BUCKET_RULES, LOADED_SEMANTIC_TAXONOMY_RULES } from './rules-loader.js';
const COMPLEX_EFFECT_KEYS = LOADED_BUCKET_RULES.complexEffectKeys;
const SUSPICIOUS_RASTER_TEXT_NAME_REGEX = LOADED_BUCKET_RULES.suspiciousRasterTextNameRegex;
const SIZE_TABLE_NAME_REGEX = LOADED_BUCKET_RULES.sizeTableNameRegex;
const MEASUREMENT_DIAGRAM_REGEX = LOADED_BUCKET_RULES.measurementDiagramRegex;
const ART_TEXT_NAME_REGEX = LOADED_BUCKET_RULES.artTextNameRegex;
const CANVAS_BACKGROUND_NAME_REGEX = LOADED_BUCKET_RULES.canvasBackgroundNameRegex;
const DEFAULT_BUCKET_C_MIN_AREA_PX = LOADED_BUCKET_RULES.defaultBucketCMinAreaPx;
const DEFAULT_MAX_LOSS_ITEMS = LOADED_BUCKET_RULES.defaultMaxLossItems;
const MAX_PSD_FILE_BYTES = 1_536 * 1024 * 1024; // 1.5 GiB 单文件与 Buffer 统一读取上限（R2-018 & R3-020）
const MAX_TOTAL_LAYERS = 20_000; // 图层规模上限（R3-022）
const MAX_GROUP_DEPTH = 64; // 图层组嵌套深度上限（R3-022）
const MAX_EMBEDDED_INSPECT_DEPTH = 2;
const MAX_SINGLE_EMBEDDED_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_EMBEDDED_BYTES = 192 * 1024 * 1024;
const MAX_PIXEL_VERIFY_PIXELS = 25_000_000;
const MAX_CUMULATIVE_DECODED_PIXELS = 180_000_000;
const MAX_RETAINED_ALPHA_CACHE_PIXELS = 60_000_000;
const SECTION_BAND_HEIGHT_PX = LOADED_BUCKET_RULES.sectionBandHeightPx;
const PROVISIONAL_SECTIONING_METHOD = 'PROVISIONAL_FIXED_1200PX_BAND_PENDING_VALLEY_SPLIT';
const SAFE_REFLECT_APPLY = Reflect.apply;
let pureImageDataReady = false;
function ensurePureImageDataRuntime() {
    if (pureImageDataReady)
        return;
    const disabledCanvas = () => {
        throw new Error('Canvas rendering is disabled in template-parser; pure ImageData mode only');
    };
    const pureImageDataFactory = (width, height) => {
        const img = {
            width,
            height,
            colorSpace: 'srgb',
            data: new Uint8ClampedArray(width * height * 4),
        };
        return img;
    };
    initializeCanvas(disabledCanvas, pureImageDataFactory);
    pureImageDataReady = true;
}
function clamp(v, min, max) {
    if (!Number.isFinite(v))
        return min;
    return Math.max(min, Math.min(max, v));
}
function toHexByte(n) {
    return Math.round(clamp(n, 0, 255))
        .toString(16)
        .padStart(2, '0')
        .toUpperCase();
}
function rgbToHex(r, g, b) {
    return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}
const PIXEL_STATUS_SEVERITY = {
    VERIFIED: 0,
    SKIPPED_PIXEL_BUDGET: 1,
    DECODE_FAILED: 2,
    CORRUPT_CHANNEL_DATA: 3,
};
function worstPixelStatus(...statuses) {
    let worst = 'VERIFIED';
    for (const s of statuses) {
        if (s && PIXEL_STATUS_SEVERITY[s] > PIXEL_STATUS_SEVERITY[worst]) {
            worst = s;
        }
    }
    return worst;
}
/** 统一风险记账入口（R2-024 & R3-027：分析阶段与 OCR 阶段共用唯一记账口径） */
function appendLossRiskItem(lossCounts, allLossItems, item) {
    if (item.severity === 'INFO') {
        lossCounts.infoAllTotal += 1;
    }
    if (item.visible) {
        lossCounts.totalVisibleRisks += 1;
        if (item.severity === 'HIGH')
            lossCounts.high += 1;
        else if (item.severity === 'MEDIUM')
            lossCounts.medium += 1;
        else if (item.severity === 'LOW')
            lossCounts.low += 1;
        else
            lossCounts.info += 1;
    }
    else {
        lossCounts.hiddenRisks += 1;
    }
    allLossItems.push(item);
}
/** 流式计算大文件真实 SHA-256（低内存占用，解决 G09 sourceDigest 语义一致性，R3-028） */
function computeFileSha256Streaming(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fsSync.createReadStream(filePath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', (err) => reject(err));
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}
function hsbToRgbBytes(h, s, v) {
    const hn = ((h % 1) + 1) % 1;
    const sn = clamp(s, 0, 1);
    const vn = clamp(v, 0, 1);
    const h6 = hn * 6;
    const sector = Math.floor(h6) % 6;
    const f = h6 - Math.floor(h6);
    const p = vn * (1 - sn);
    const q = vn * (1 - sn * f);
    const t = vn * (1 - sn * (1 - f));
    let rf = vn;
    let gf = t;
    let bf = p;
    if (sector === 1) {
        rf = q;
        gf = vn;
        bf = p;
    }
    else if (sector === 2) {
        rf = p;
        gf = vn;
        bf = t;
    }
    else if (sector === 3) {
        rf = p;
        gf = q;
        bf = vn;
    }
    else if (sector === 4) {
        rf = t;
        gf = p;
        bf = vn;
    }
    else if (sector === 5) {
        rf = vn;
        gf = p;
        bf = q;
    }
    return [Math.round(rf * 255), Math.round(gf * 255), Math.round(bf * 255)];
}
export function resolveAgPsdColor(color) {
    if (!color)
        return null;
    if ('r' in color && 'g' in color && 'b' in color) {
        const r = Math.round(clamp(color.r, 0, 255));
        const g = Math.round(clamp(color.g, 0, 255));
        const b = Math.round(clamp(color.b, 0, 255));
        if ('a' in color) {
            const a = Number(clamp(color.a / 255, 0, 1).toFixed(4));
            return {
                colorSpace: 'RGBA',
                r,
                g,
                b,
                a,
                hex: rgbToHex(r, g, b),
                iccCalibrated: true,
                rawChannels: { r: color.r, g: color.g, b: color.b, a: color.a },
            };
        }
        return {
            colorSpace: 'RGB',
            r,
            g,
            b,
            a: 1,
            hex: rgbToHex(r, g, b),
            iccCalibrated: true,
        };
    }
    if ('fr' in color && 'fg' in color && 'fb' in color) {
        const r = Math.round(clamp(color.fr * 255, 0, 255));
        const g = Math.round(clamp(color.fg * 255, 0, 255));
        const b = Math.round(clamp(color.fb * 255, 0, 255));
        return {
            colorSpace: 'RGB',
            r,
            g,
            b,
            a: 1,
            hex: rgbToHex(r, g, b),
            iccCalibrated: true,
            rawChannels: { fr: color.fr, fg: color.fg, fb: color.fb },
        };
    }
    if ('c' in color && 'm' in color && 'y' in color && 'k' in color) {
        const c = clamp(color.c / 255, 0, 1);
        const m = clamp(color.m / 255, 0, 1);
        const y = clamp(color.y / 255, 0, 1);
        const k = clamp(color.k / 255, 0, 1);
        const r = Math.round(255 * (1 - c) * (1 - k));
        const g = Math.round(255 * (1 - m) * (1 - k));
        const b = Math.round(255 * (1 - y) * (1 - k));
        return {
            colorSpace: 'CMYK',
            r,
            g,
            b,
            a: 1,
            hex: rgbToHex(r, g, b),
            iccCalibrated: false,
            rawChannels: { c: color.c, m: color.m, y: color.y, k: color.k },
        };
    }
    if ('h' in color && 's' in color && 'b' in color) {
        const [r, g, b] = hsbToRgbBytes(color.h, color.s, color.b);
        return {
            colorSpace: 'HSB',
            r,
            g,
            b,
            a: 1,
            hex: rgbToHex(r, g, b),
            iccCalibrated: true,
            rawChannels: { h: color.h, s: color.s, b: color.b },
        };
    }
    if ('l' in color && 'a' in color && 'b' in color) {
        return {
            colorSpace: 'LAB',
            r: null,
            g: null,
            b: null,
            a: 1,
            hex: null,
            iccCalibrated: false,
            rawChannels: { l: color.l, a: color.a, b: color.b },
        };
    }
    if ('k' in color) {
        const v = Math.round(clamp(color.k, 0, 255));
        return {
            colorSpace: 'GRAYSCALE',
            r: v,
            g: v,
            b: v,
            a: 1,
            hex: rgbToHex(v, v, v),
            iccCalibrated: true,
            rawChannels: { k: color.k },
        };
    }
    return null;
}
function emptyBBox() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
}
function getSourceBBox(layer) {
    const left = Math.round(layer.left ?? 0);
    const top = Math.round(layer.top ?? 0);
    const right = Math.round(layer.right ?? left);
    const bottom = Math.round(layer.bottom ?? top);
    return {
        left,
        top,
        right,
        bottom,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
    };
}
function clipBBoxToCanvas(source, canvasWidth, canvasHeight) {
    const left = Math.max(0, Math.min(canvasWidth, source.left));
    const top = Math.max(0, Math.min(canvasHeight, source.top));
    const right = Math.max(left, Math.min(canvasWidth, source.right));
    const bottom = Math.max(top, Math.min(canvasHeight, source.bottom));
    return {
        left,
        top,
        right,
        bottom,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
    };
}
function intersectBBox(a, b) {
    const left = Math.max(a.left, b.left);
    const top = Math.max(a.top, b.top);
    const right = Math.min(a.right, b.right);
    const bottom = Math.min(a.bottom, b.bottom);
    if (right <= left || bottom <= top) {
        return { left, top, right: left, bottom: top, width: 0, height: 0 };
    }
    return {
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
    };
}
function unionNonEmptyBBoxes(boxes) {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const b of boxes) {
        if (b.width <= 0 || b.height <= 0)
            continue;
        if (b.left < left)
            left = b.left;
        if (b.top < top)
            top = b.top;
        if (b.right > right)
            right = b.right;
        if (b.bottom > bottom)
            bottom = b.bottom;
    }
    if (!Number.isFinite(left))
        return emptyBBox();
    return {
        left,
        top,
        right,
        bottom,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
    };
}
function computeUnionRectArea(rects) {
    const valid = rects.filter((r) => r.width > 0 && r.height > 0);
    if (valid.length === 0)
        return 0;
    if (valid.length === 1)
        return valid[0].width * valid[0].height;
    const xsSet = new Set();
    for (const r of valid) {
        xsSet.add(r.left);
        xsSet.add(r.right);
    }
    const xs = [...xsSet].sort((a, b) => a - b);
    let totalArea = 0;
    for (let i = 0; i < xs.length - 1; i += 1) {
        const x1 = xs[i];
        const x2 = xs[i + 1];
        const dx = x2 - x1;
        if (dx <= 0)
            continue;
        const yIntervals = [];
        for (const r of valid) {
            if (r.left <= x1 && r.right >= x2) {
                yIntervals.push([r.top, r.bottom]);
            }
        }
        if (yIntervals.length === 0)
            continue;
        yIntervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        let curStart = yIntervals[0][0];
        let curEnd = yIntervals[0][1];
        let coveredY = 0;
        for (let j = 1; j < yIntervals.length; j += 1) {
            const [s, e] = yIntervals[j];
            if (s <= curEnd) {
                if (e > curEnd)
                    curEnd = e;
            }
            else {
                coveredY += curEnd - curStart;
                curStart = s;
                curEnd = e;
            }
        }
        coveredY += curEnd - curStart;
        totalArea += dx * coveredY;
    }
    return totalArea;
}
function makeMaskBBox(mask) {
    if (mask.left === undefined &&
        mask.top === undefined &&
        mask.right === undefined &&
        mask.bottom === undefined) {
        return null;
    }
    const left = Math.round(mask.left ?? 0);
    const top = Math.round(mask.top ?? 0);
    const right = Math.round(mask.right ?? left);
    const bottom = Math.round(mask.bottom ?? top);
    return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}
function hasValidVectorMaskPaths(layer) {
    const vm = layer.vectorMask;
    if (!vm || vm.disable)
        return false;
    if (!Array.isArray(vm.paths) || vm.paths.length === 0)
        return false;
    return vm.paths.some((p) => Array.isArray(p.knots) && p.knots.length >= 2);
}
function isEffectInstanceActive(effect) {
    if (!effect)
        return false;
    if (effect.present === false)
        return false;
    if (effect.enabled === false)
        return false;
    if (typeof effect.opacity === 'number' && effect.opacity <= 0)
        return false;
    return true;
}
function extractEffects(effects, documentEffectsVisible) {
    if (!effects)
        return { rawPresent: [], effectiveActive: [] };
    const rawPresent = [];
    const enabledOwn = [];
    const checkArr = (key, arr) => {
        if (!arr || arr.length === 0)
            return;
        if (arr.some((e) => e.present !== false))
            rawPresent.push(key);
        if (!effects.disabled && arr.some((e) => isEffectInstanceActive(e)))
            enabledOwn.push(key);
    };
    const checkSingle = (key, obj) => {
        if (!obj)
            return;
        if (obj.present !== false)
            rawPresent.push(key);
        if (!effects.disabled && isEffectInstanceActive(obj))
            enabledOwn.push(key);
    };
    checkArr('dropShadow', effects.dropShadow);
    checkArr('innerShadow', effects.innerShadow);
    checkSingle('outerGlow', effects.outerGlow);
    checkSingle('innerGlow', effects.innerGlow);
    checkSingle('bevel', effects.bevel);
    checkArr('solidFill', effects.solidFill);
    checkSingle('satin', effects.satin);
    checkArr('stroke', effects.stroke);
    checkArr('gradientOverlay', effects.gradientOverlay);
    checkSingle('patternOverlay', effects.patternOverlay);
    return {
        rawPresent,
        effectiveActive: documentEffectsVisible ? enabledOwn : [],
    };
}
function isSubtleCssApproximableTextEffects(effects, activeEffects) {
    if (activeEffects.length === 0)
        return false;
    if (activeEffects.some((ef) => COMPLEX_EFFECT_KEYS.has(ef)))
        return false;
    if (activeEffects.every((ef) => ef === 'dropShadow')) {
        const shadows = (effects?.dropShadow ?? []).filter((s) => isEffectInstanceActive(s));
        return shadows.length <= 1;
    }
    return false;
}
function createEmptyEffectBreakdown() {
    return {
        dropShadow: 0,
        innerShadow: 0,
        outerGlow: 0,
        innerGlow: 0,
        bevel: 0,
        solidFill: 0,
        satin: 0,
        stroke: 0,
        gradientOverlay: 0,
        patternOverlay: 0,
    };
}
function createEmptyLossCounts() {
    return {
        high: 0,
        medium: 0,
        low: 0,
        info: 0,
        infoAllTotal: 0,
        totalVisibleRisks: 0,
        hiddenRisks: 0,
        smartObjectsVisible: 0,
        smartObjectsHidden: 0,
        smartObjectsWithFiltersVisible: 0,
        clippingMaskContainersVisible: 0,
        clippingMaskChildrenVisible: 0,
        layerEffectLayersVisible: 0,
        effectBreakdownVisible: createEmptyEffectBreakdown(),
        nonNormalBlendModesVisible: 0,
        blendModeBreakdownVisible: {},
        adjustmentLayersVisible: 0,
        adjustmentLayersHidden: 0,
        vectorMasksNonShapeVisible: 0,
        vectorShapeMasksVisible: 0,
        rasterMasksVisible: 0,
        realMasksVisible: 0,
        textWithEffectsOrWarpVisible: 0,
        textColorUnresolvedVisible: 0,
        textFontMissingVisible: 0,
        textSubstitutesUsedVisible: 0,
        verticalOrRotatedTextVisible: 0,
        bucketCOcrFakeTextHits: 0,
    };
}
function createEmptyLayerStats() {
    return {
        totalLayers: 0,
        groupCount: 0,
        visibleLeafLayers: 0,
        hiddenLeafLayers: 0,
        emptyPixelLayers: 0,
        bucketACount: 0,
        excludedTextCount: 0,
        bucketBCount: 0,
        bucketCCount: 0,
    };
}
function getSpecialFormatReason(header) {
    if (!header.valid)
        return 'INVALID_HEADER';
    if (header.format === 'PSB')
        return 'PSB_FORMAT_DEFERRED_TO_SIDECAR';
    if (header.bitsPerChannel !== 8)
        return 'NON_8BIT_DEPTH_DEFERRED';
    if (header.colorMode !== 'RGB')
        return 'NON_RGB_COLOR_MODE_DEFERRED';
    return null;
}
function computeOverallRiskLevel(status, counts, ocrStatus) {
    if (status === 'SPECIAL_FORMAT' || status === 'PARSE_ERROR')
        return 'BLOCKED';
    if (ocrStatus === 'FAKE_TEXT_FLAGGED' || ocrStatus === 'FAILED' || counts.bucketCOcrFakeTextHits > 0) {
        return 'BLOCKED';
    }
    if (counts.high > 0)
        return 'HIGH';
    if (counts.medium > 0 || ocrStatus === 'PARTIAL' || ocrStatus === 'REVIEW_REQUIRED')
        return 'MEDIUM';
    if (counts.low > 0)
        return 'LOW';
    return 'NONE';
}
function classifyDifficulty(status, header, bucketACount, counts) {
    if (status === 'SPECIAL_FORMAT')
        return 'SPECIAL_FORMAT';
    if (status === 'PARSE_ERROR')
        return 'PARSE_ERROR';
    if (bucketACount === 0 || (bucketACount <= 3 && header.height >= 4000)) {
        return 'DEAD_IMAGE_HEAVY';
    }
    if (counts.smartObjectsVisible >= 5 ||
        counts.layerEffectLayersVisible >= 15 ||
        counts.clippingMaskChildrenVisible >= 20 ||
        counts.adjustmentLayersVisible > 0 ||
        counts.nonNormalBlendModesVisible > 0) {
        return 'COMPLEX_MIXED';
    }
    return 'STANDARD_EDITABLE';
}
function isRealTextOnPath(text) {
    if (text.textOnPath)
        return true;
    return text.textPath?.data.type === 2;
}
function isPlacedTransformNonAffine(placed) {
    if (placed.nonAffineTransform && placed.nonAffineTransform.length >= 8)
        return true;
    if (placed.warp && placed.warp.style && placed.warp.style !== 'none')
        return true;
    const t = placed.transform;
    if (t && t.length >= 8) {
        const [x0, y0, x1, y1, x2, y2, x3, y3] = t;
        if (x0 !== undefined &&
            y0 !== undefined &&
            x1 !== undefined &&
            y1 !== undefined &&
            x2 !== undefined &&
            y2 !== undefined &&
            x3 !== undefined &&
            y3 !== undefined) {
            const dx = Math.abs(x0 + x2 - (x1 + x3));
            const dy = Math.abs(y0 + y2 - (y1 + y3));
            if (dx > 1.5 || dy > 1.5)
                return true;
        }
    }
    return false;
}
function extractSmartFilters(placed) {
    if (!placed.filter || !placed.filter.enabled)
        return [];
    const active = [];
    for (const f of placed.filter.list) {
        if (f.enabled !== false) {
            active.push({ type: f.type, enabled: true });
        }
    }
    return active;
}
function computeRawLayerDigest(layer) {
    const rawChannels = layer.rawData?.channels;
    if (!rawChannels || rawChannels.length === 0)
        return null;
    const h = crypto.createHash('sha256');
    let hadData = false;
    for (const ch of rawChannels) {
        h.update(`${ch.id}:${ch.compression}:`);
        if (ch.data && ch.data.byteLength > 0) {
            h.update(ch.data);
            hadData = true;
        }
    }
    return hadData ? h.digest('hex') : null;
}
function inspectPixelDataInCanvas(pixelData, sourceBBox, effectiveClippedBBox, fallbackRawDigest) {
    if (!pixelData ||
        pixelData.width <= 0 ||
        pixelData.height <= 0 ||
        !(pixelData.data instanceof Uint8ClampedArray || pixelData.data instanceof Uint8Array)) {
        return {
            decoded: false,
            isFullyTransparent: false,
            isUniformSolidColor: false,
            isUniformSemiTransparent: false,
            isUniformVisibleColor: false,
            visibleColorHex: null,
            visiblePixelBBox: null,
            isAllPixelsOpaque: false,
            solidColorHex: null,
            nonTransparentPixelCount: 0,
            inferredOpaqueColorHex: null,
            inferredOpaqueRgb: null,
            pixelDigest: fallbackRawDigest,
        };
    }
    const data = pixelData.data;
    const w = pixelData.width;
    const h = pixelData.height;
    const startX = Math.max(0, effectiveClippedBBox.left - sourceBBox.left);
    const startY = Math.max(0, effectiveClippedBBox.top - sourceBBox.top);
    const endX = Math.min(w, startX + effectiveClippedBBox.width);
    const endY = Math.min(h, startY + effectiveClippedBBox.height);
    if (endX <= startX || endY <= startY) {
        return {
            decoded: true,
            isFullyTransparent: true,
            isUniformSolidColor: true,
            isUniformSemiTransparent: false,
            isUniformVisibleColor: false,
            visibleColorHex: null,
            visiblePixelBBox: null,
            isAllPixelsOpaque: false,
            solidColorHex: null,
            nonTransparentPixelCount: 0,
            inferredOpaqueColorHex: null,
            inferredOpaqueRgb: null,
            pixelDigest: fallbackRawDigest,
        };
    }
    let nonTransparentCount = 0;
    let allPixelsOpaque = endX - startX >= effectiveClippedBBox.width && endY - startY >= effectiveClippedBBox.height;
    let maxAlpha = 0;
    let hasRefColor = false;
    let allR = 0;
    let allG = 0;
    let allB = 0;
    let allA = 0;
    let refR = 0;
    let refG = 0;
    let refB = 0;
    let hasAnyPixel = false;
    let uniformAll = true;
    let uniformEffectiveRgb = true;
    let hasVisColor = false;
    let visR = 0;
    let visG = 0;
    let visB = 0;
    let uniformVisibleRgb = true;
    let minVisX = w;
    let minVisY = h;
    let maxVisX = -1;
    let maxVisY = -1;
    for (let y = startY; y < endY; y += 1) {
        const rowOff = y * w * 4;
        for (let x = startX; x < endX; x += 1) {
            const idx = rowOff + x * 4;
            const a = data[idx + 3] ?? 0;
            if (a > maxAlpha)
                maxAlpha = a;
            if (!hasRefColor && a >= 250) {
                refR = data[idx] ?? 0;
                refG = data[idx + 1] ?? 0;
                refB = data[idx + 2] ?? 0;
                hasRefColor = true;
            }
        }
    }
    for (let y = startY; y < endY; y += 1) {
        const rowOff = y * w * 4;
        for (let x = startX; x < endX; x += 1) {
            const idx = rowOff + x * 4;
            const r = data[idx] ?? 0;
            const g = data[idx + 1] ?? 0;
            const b = data[idx + 2] ?? 0;
            const a = data[idx + 3] ?? 0;
            if (!hasAnyPixel) {
                allR = r;
                allG = g;
                allB = b;
                allA = a;
                hasAnyPixel = true;
            }
            else if (uniformAll && (r !== allR || g !== allG || b !== allB || a !== allA)) {
                uniformAll = false;
            }
            if (a < 255) {
                allPixelsOpaque = false;
            }
            if (a > 0) {
                nonTransparentCount += 1;
                if (x < minVisX)
                    minVisX = x;
                if (y < minVisY)
                    minVisY = y;
                if (x > maxVisX)
                    maxVisX = x;
                if (y > maxVisY)
                    maxVisY = y;
                if (!hasVisColor) {
                    visR = r;
                    visG = g;
                    visB = b;
                    hasVisColor = true;
                }
                else if (uniformVisibleRgb && (r !== visR || g !== visG || b !== visB)) {
                    uniformVisibleRgb = false;
                }
                if (hasRefColor && a >= 32 && uniformEffectiveRgb) {
                    if (Math.abs(r - refR) > 8 || Math.abs(g - refG) > 8 || Math.abs(b - refB) > 8) {
                        uniformEffectiveRgb = false;
                    }
                }
            }
        }
    }
    const digest = fallbackRawDigest ??
        crypto
            .createHash('sha256')
            .update(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
            .digest('hex');
    const isFullyTransparent = nonTransparentCount === 0;
    const isUniformSolidColor = !isFullyTransparent && uniformAll && allA === 255;
    const isUniformSemiTransparent = !isFullyTransparent && uniformAll && allA > 0 && allA < 255;
    const isUniformVisibleColor = !isFullyTransparent && hasVisColor && uniformVisibleRgb;
    const visiblePixelBBox = !isFullyTransparent && maxVisX >= minVisX && maxVisY >= minVisY
        ? {
            left: sourceBBox.left + minVisX,
            top: sourceBBox.top + minVisY,
            right: sourceBBox.left + maxVisX + 1,
            bottom: sourceBBox.top + maxVisY + 1,
            width: maxVisX - minVisX + 1,
            height: maxVisY - minVisY + 1,
        }
        : null;
    const canInferOpaqueTextColor = hasRefColor && maxAlpha >= 250 && uniformEffectiveRgb;
    return {
        decoded: true,
        isFullyTransparent,
        isUniformSolidColor,
        isUniformSemiTransparent,
        isUniformVisibleColor,
        visibleColorHex: isUniformVisibleColor ? rgbToHex(visR, visG, visB) : null,
        visiblePixelBBox,
        isAllPixelsOpaque: hasAnyPixel && allPixelsOpaque,
        solidColorHex: isUniformSolidColor || isUniformSemiTransparent ? rgbToHex(allR, allG, allB) : null,
        nonTransparentPixelCount: nonTransparentCount,
        inferredOpaqueColorHex: canInferOpaqueTextColor ? rgbToHex(refR, refG, refB) : null,
        inferredOpaqueRgb: canInferOpaqueTextColor ? [refR, refG, refB] : null,
        pixelDigest: digest,
    };
}
/**
 * 预算先于解压（R3-020）：先校验像素预算，再执行通道二进制完整校验（含受上限保护 ZIP 解压），再按需解码。
 */
function tryDecodeLayerPixelsWithStatus(layer, sourceBBox, pixelBudget, decodePixels = true) {
    // R9-007 & R9-008：即使归零后宽/高为 0，也必须校验反向图层矩形、孤立负通道及零面积非空通道载荷，严禁直接返回 VERIFIED！
    if (sourceBBox.width <= 0 || sourceBBox.height <= 0) {
        if (hasInvertedRawRect(layer) || layer.rawData || layer.imageData) {
            const zeroIntegrity = validateRawLayerChannelsIntegrity(layer, sourceBBox.width, sourceBBox.height, {
                maxInflateBudgetBytes: Math.min(MAX_PIXEL_VERIFY_PIXELS, pixelBudget.remainingPixels) * 4,
            });
            if (!zeroIntegrity.valid) {
                return {
                    status: 'CORRUPT_CHANNEL_DATA',
                    data: undefined,
                    errorReason: zeroIntegrity.reason ?? 'CORRUPT_ZERO_AREA_LAYER',
                };
            }
        }
        return { status: 'VERIFIED', data: undefined, errorReason: null };
    }
    const pixelCount = sourceBBox.width * sourceBBox.height;
    if (pixelCount > MAX_PIXEL_VERIFY_PIXELS || pixelCount > pixelBudget.remainingPixels) {
        return {
            status: 'SKIPPED_PIXEL_BUDGET',
            data: undefined,
            errorReason: pixelCount > MAX_PIXEL_VERIFY_PIXELS
                ? `SINGLE_LAYER_EXCEEDS_PIXEL_BUDGET:${pixelCount}>${MAX_PIXEL_VERIFY_PIXELS}`
                : `CUMULATIVE_PIXEL_BUDGET_EXHAUSTED:${pixelCount}>${pixelBudget.remainingPixels}`,
        };
    }
    const integrity = validateRawLayerChannelsIntegrity(layer, sourceBBox.width, sourceBBox.height, {
        maxInflateBudgetBytes: Math.min(MAX_PIXEL_VERIFY_PIXELS, pixelBudget.remainingPixels) * 4,
    });
    // 无论 decodePixels 真假，通道完整性校验（尤其 ZIP/RLE 扫描解压）均消耗等量累计像素预算，防止多矢量层累计 800MB 解压失控！
    pixelBudget.remainingPixels = Math.max(0, pixelBudget.remainingPixels - pixelCount);
    if (!integrity.valid) {
        return {
            status: 'CORRUPT_CHANNEL_DATA',
            data: undefined,
            errorReason: integrity.reason ?? 'CORRUPT_LAYER_CHANNELS',
        };
    }
    if (!decodePixels) {
        return { status: 'VERIFIED', data: undefined, errorReason: null };
    }
    if (layer.imageData) {
        return { status: 'VERIFIED', data: layer.imageData, errorReason: null };
    }
    if (!layer.rawData) {
        return { status: 'DECODE_FAILED', data: undefined, errorReason: 'MISSING_RAW_DATA' };
    }
    try {
        ensurePureImageDataRuntime();
        const img = getLayerImageData(layer);
        if (!img) {
            return { status: 'DECODE_FAILED', data: undefined, errorReason: 'EMPTY_DECODED_IMAGE_DATA' };
        }
        return { status: 'VERIFIED', data: img, errorReason: null };
    }
    catch (err) {
        return {
            status: 'DECODE_FAILED',
            data: undefined,
            errorReason: safeFormatDiagnosticValue(err).slice(0, 120),
        };
    }
}
/**
 * 带显式验证状态（VERIFIED / SKIPPED_PIXEL_BUDGET / CORRUPT_CHANNEL_DATA / DECODE_FAILED）的蒙版核验（R3-004 & R3-020）。
 */
function tryVerifyMaskNonUniform(layer, maskKind, pixelBudget) {
    const mask = maskKind === 'user' ? layer.mask : layer.realMask;
    if (!mask || mask.disabled) {
        return { status: 'VERIFIED', nonUniform: false, errorReason: null };
    }
    const mb = makeMaskBBox(mask);
    const def = mask.defaultColor ?? 255;
    if (!mb || mb.width <= 0 || mb.height <= 0) {
        return { status: 'VERIFIED', nonUniform: def !== 255, errorReason: null };
    }
    // R3-020：预算检查严格先于任何蒙版解压！
    const px = mb.width * mb.height;
    if (px > MAX_PIXEL_VERIFY_PIXELS || px > pixelBudget.remainingPixels) {
        return {
            status: 'SKIPPED_PIXEL_BUDGET',
            nonUniform: null,
            errorReason: `MASK_${maskKind.toUpperCase()}_EXCEEDS_PIXEL_BUDGET:${px}`,
        };
    }
    const integrity = validateRawMaskChannelIntegrity(layer, maskKind, {
        maxInflateBudgetBytes: Math.min(MAX_PIXEL_VERIFY_PIXELS, pixelBudget.remainingPixels) * 4,
    });
    // R5-010：通道校验（含 ZIP/RLE 扫描解压）已产生真实解码开销，无论成败一律扣减累计像素预算！
    pixelBudget.remainingPixels = Math.max(0, pixelBudget.remainingPixels - px);
    if (!integrity.valid) {
        return {
            status: 'CORRUPT_CHANNEL_DATA',
            nonUniform: null,
            errorReason: integrity.reason ?? `MASK_${maskKind.toUpperCase()}_CORRUPT`,
        };
    }
    try {
        ensurePureImageDataRuntime();
        const img = maskKind === 'user' ? getLayerMaskImageData(layer) : getLayerRealMaskImageData(layer);
        if (!img || !img.data.length) {
            return {
                status: 'DECODE_FAILED',
                nonUniform: null,
                errorReason: `MASK_${maskKind.toUpperCase()}_EMPTY_DECODE`,
            };
        }
        let retainedMaskImg;
        if (pixelBudget.retainedCachePixels + px <= MAX_RETAINED_ALPHA_CACHE_PIXELS) {
            retainedMaskImg = img;
            pixelBudget.retainedCachePixels += px;
        }
        for (let i = 0; i < img.data.length; i += 4) {
            const v = img.data[i] ?? def;
            if (v !== 255) {
                return { status: 'VERIFIED', nonUniform: true, errorReason: null, imageData: retainedMaskImg };
            }
        }
        return { status: 'VERIFIED', nonUniform: def !== 255, errorReason: null, imageData: retainedMaskImg };
    }
    catch (err) {
        return {
            status: 'DECODE_FAILED',
            nonUniform: null,
            errorReason: safeFormatDiagnosticValue(err).slice(0, 120),
        };
    }
}
function bboxesOverlap(a, b) {
    return Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) && Math.min(a.right, b.right) > Math.max(a.left, b.left);
}
/**
 * 画布、双向有效剪切交集以及剪切基底 Alpha / 活字像素蒙版约束下的精确 Alpha 相交核验（R2-020 / R3-017 / R4）。
 */
function hasPixelAlphaIntersectionInClip(aData, aBox, bData, bBox, clipRect, extraMasks = []) {
    const left = Math.max(aBox.left, bBox.left, clipRect.left);
    const top = Math.max(aBox.top, bBox.top, clipRect.top);
    const right = Math.min(aBox.right, bBox.right, clipRect.right);
    const bottom = Math.min(aBox.bottom, bBox.bottom, clipRect.bottom);
    if (right <= left || bottom <= top)
        return false;
    const aw = aData.width;
    const bw = bData.width;
    const ad = aData.data;
    const bd = bData.data;
    for (let y = top; y < bottom; y += 1) {
        const ay = y - aBox.top;
        const by = y - bBox.top;
        if (ay < 0 || ay >= aData.height || by < 0 || by >= bData.height)
            continue;
        const aRow = ay * aw * 4;
        const bRow = by * bw * 4;
        for (let x = left; x < right; x += 1) {
            const ax = x - aBox.left;
            const bx = x - bBox.left;
            if (ax < 0 || ax >= aw || bx < 0 || bx >= bw)
                continue;
            const aAlpha = ad[aRow + ax * 4 + 3] ?? 0;
            if (aAlpha === 0)
                continue;
            const bAlpha = bd[bRow + bx * 4 + 3] ?? 0;
            if (bAlpha === 0)
                continue;
            let maskedOut = false;
            for (const em of extraMasks) {
                const mx = x - em.bbox.left;
                const my = y - em.bbox.top;
                let mv;
                if (mx < 0 || mx >= em.data.width || my < 0 || my >= em.data.height) {
                    mv = em.defaultAlpha;
                }
                else {
                    mv = em.data.data[(my * em.data.width + mx) * 4 + em.channelOffset] ?? em.defaultAlpha;
                }
                if (mv === 0) {
                    maskedOut = true;
                    break;
                }
            }
            if (!maskedOut)
                return true;
        }
    }
    return false;
}
/**
 * R3-008：校验非 8BPS 内嵌图片的基本文件结构完整性，绝不把 8 字节 PNG 签名、FF D8 FF 00 或 BMxx 判为合法图片！
 */
function isStructurallyPlausibleRasterImage(bytes) {
    const len = bytes.byteLength;
    if (len < 12)
        return false;
    // PNG: 8B sig + IHDR(25B) + ... + IEND(12B)
    if (len >= 45 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a &&
        bytes[12] === 0x49 &&
        bytes[13] === 0x48 &&
        bytes[14] === 0x44 &&
        bytes[15] === 0x52) {
        // 必须包含 IEND 终止块标记
        for (let i = Math.max(20, len - 32); i <= len - 8; i += 1) {
            if (bytes[i] === 0x49 &&
                bytes[i + 1] === 0x45 &&
                bytes[i + 2] === 0x4e &&
                bytes[i + 3] === 0x44 &&
                bytes[i + 4] === 0xae &&
                bytes[i + 5] === 0x42 &&
                bytes[i + 6] === 0x60 &&
                bytes[i + 7] === 0x82) {
                return true;
            }
        }
        return false;
    }
    // JPEG: SOI (FF D8 FF) + 尾部 EOI (FF D9)
    if (len >= 16 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        for (let i = len - 2; i >= Math.max(4, len - 16); i -= 1) {
            if (bytes[i] === 0xff && bytes[i + 1] === 0xd9)
                return true;
        }
        return false;
    }
    // GIF87a / GIF89a + trailer 0x3B
    if (len >= 14 &&
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61 &&
        bytes[len - 1] === 0x3b) {
        return true;
    }
    // WEBP: RIFF + size + WEBP
    if (len >= 20 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
        const riffSize = view.getUint32(4, true);
        return riffSize >= 12 && riffSize + 8 <= len;
    }
    // BMP: 'BM' + >=54 字节 DIB 头 + 合法声明文件长度
    if (len >= 54 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, 14);
        const declaredSize = view.getUint32(2, true);
        const dataOffset = view.getUint32(10, true);
        return declaredSize >= 54 && declaredSize <= len && dataOffset >= 54 && dataOffset <= declaredSize;
    }
    // TIFF: II*\0 or MM\0* + valid IFD offset
    if (len >= 16) {
        const isLE = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
        const isBE = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
        if (isLE || isBE) {
            const view = new DataView(bytes.buffer, bytes.byteOffset, 8);
            const ifdOff = view.getUint32(4, isLE);
            return ifdOff >= 8 && ifdOff < len;
        }
    }
    return false;
}
const NESTED_STATUS_PRIORITY = {
    FAILED: 5,
    DEPTH_OR_BUDGET_LIMIT: 4,
    INSPECTED_HAS_TEXT: 3,
    UNAVAILABLE_EXTERNAL_LINKED: 2,
    UNAVAILABLE_NO_EMBEDDED_DATA: 1,
    RASTER_ONLY: 0,
};
/**
 * R6-014 & R7-005：在任何深度/数量截断之前，以非递归显式栈对 PSD 图层树做完整先序遍历，
 * 优先按物理叶记录序号（byLeafRecordOrdinal）与唯一 lyid 交叉核验 1-to-1 绑定原始 TySh/EngineData 审计结果，
 * 彻底杜绝超深截断、组记录异常携带 TySh 或前序非文字叶层携带损坏 TySh 引发的串槽！
 */
function bindRawEngineAuditsToLayers(rootChildren, rawAudits) {
    const byLayer = new WeakMap();
    if (!rootChildren || rootChildren.length === 0) {
        return {
            byLayer,
            leafTextCount: 0,
            bindingIncomplete: rawAudits.auditScanAborted || rawAudits.sequential.length > 0,
            unconsumedLeafAudits: [...rawAudits.sequential],
        };
    }
    const leaves = [];
    const stack = [];
    for (let i = rootChildren.length - 1; i >= 0; i -= 1) {
        const ch = rootChildren[i];
        if (ch)
            stack.push(ch);
    }
    while (stack.length > 0) {
        const layer = stack.pop();
        if (layer.children) {
            for (let i = layer.children.length - 1; i >= 0; i -= 1) {
                const ch = layer.children[i];
                if (ch)
                    stack.push(ch);
            }
            continue;
        }
        leaves.push(layer);
    }
    const leafCountAligned = leaves.length === rawAudits.totalLeafRecordCount;
    const consumedAudits = new Set();
    let seqIdx = 0;
    let missingMatch = false;
    let bindingMismatch = false;
    for (let leafIdx = 0; leafIdx < leaves.length; leafIdx += 1) {
        const layer = leaves[leafIdx];
        if (!layer.text)
            continue;
        const lid = typeof layer.id === 'number' ? layer.id : null;
        const byId = lid !== null && !rawAudits.duplicateSourceLayerIds.has(lid) && rawAudits.bySourceLayerId.has(lid)
            ? rawAudits.bySourceLayerId.get(lid)
            : undefined;
        const byOrd = leafCountAligned ? rawAudits.byLeafRecordOrdinal.get(leafIdx) : undefined;
        let matched;
        if (byOrd && byId && byOrd !== byId) {
            bindingMismatch = true;
            matched = byOrd;
        }
        else if (byOrd) {
            matched = byOrd;
        }
        else if (byId) {
            matched = byId;
        }
        else if (!leafCountAligned) {
            matched = rawAudits.sequential[seqIdx];
        }
        seqIdx += 1;
        if (matched) {
            byLayer.set(layer, matched);
            consumedAudits.add(matched);
        }
        else {
            missingMatch = true;
        }
    }
    const unconsumedLeafAudits = rawAudits.sequential.filter((a) => !consumedAudits.has(a));
    return {
        byLayer,
        leafTextCount: seqIdx,
        bindingIncomplete: rawAudits.auditScanAborted ||
            missingMatch ||
            bindingMismatch ||
            unconsumedLeafAudits.length > 0 ||
            seqIdx !== rawAudits.sequential.length,
        unconsumedLeafAudits,
    };
}
function mergeNestedStatus(a, b) {
    return NESTED_STATUS_PRIORITY[b] > NESTED_STATUS_PRIORITY[a] ? b : a;
}
function makeEmptyEmbeddedEntry(status, depth, flags = {}) {
    return {
        nestedStatus: status,
        nestedHasText: false,
        nestedHasFailure: flags.nestedHasFailure ?? status === 'FAILED',
        nestedHitDepthOrBudgetLimit: flags.nestedHitDepthOrBudgetLimit ?? status === 'DEPTH_OR_BUDGET_LIMIT',
        nestedHasExternalLinked: flags.nestedHasExternalLinked ?? status === 'UNAVAILABLE_EXTERNAL_LINKED',
        nestedHasUnavailableData: flags.nestedHasUnavailableData ?? status === 'UNAVAILABLE_NO_EMBEDDED_DATA',
        nestedContentProvenBlank: false,
        nestedFormat: flags.nestedFormat ?? null,
        nestedMaxDepthReached: depth,
        nestedLayerCount: 0,
        nestedVisibleTextCount: 0,
        nestedFonts: [],
        nestedMissingFontRunCount: 0,
        nestedSubstitutesUsedCount: 0,
        nestedSubstitutedEntries: [],
    };
}
/**
 * 真正受预算与深度限制的递归内嵌智能对象审计器（R2-010 & R3-008 & R3-015）：
 * - 非 8BPS 仅在通过基本文件结构校验后才记为 RASTER_ONLY，且 nestedContentProvenBlank=false（严禁免扫）；
 * - 内嵌 8BPS 校验合成画面二进制完整性与像素是否真正纯色/全透明（杜绝 40 字节截断 PSD 与非均匀内嵌 PSD 借纯色外层预览免扫）；
 * - 嵌套活字与主文档共用一致区间逻辑（保留合法 "\n" 字体如 Verdana、捕获原始 EngineData 畸形区间与丢失商用字）；
 * - 分项保留 nestedHasText / nestedHasFailure / nestedHitDepthOrBudgetLimit 等独立标志，且每个嵌套替字层保持独立身份。
 */
function inspectEmbeddedLinkedFile(linkedFile, budget, pixelBudget, depth, ancestryDigests, cache, digestCache) {
    if (!linkedFile || !linkedFile.data || linkedFile.data.byteLength === 0) {
        return makeEmptyEmbeddedEntry('UNAVAILABLE_NO_EMBEDDED_DATA', depth, { nestedHasUnavailableData: true });
    }
    const bytes = linkedFile.data;
    let contentDigest = digestCache.get(bytes);
    if (!contentDigest) {
        contentDigest = crypto.createHash('sha256').update(bytes).digest('hex');
        digestCache.set(bytes, contentDigest);
    }
    const cacheKey = `${contentDigest}@d${depth}`;
    const cached = cache.get(cacheKey);
    if (cached)
        return cached;
    if (depth >= MAX_EMBEDDED_INSPECT_DEPTH || ancestryDigests.has(contentDigest)) {
        const res = makeEmptyEmbeddedEntry('DEPTH_OR_BUDGET_LIMIT', depth, { nestedHitDepthOrBudgetLimit: true });
        cache.set(cacheKey, res);
        return res;
    }
    if (bytes.byteLength > MAX_SINGLE_EMBEDDED_BYTES || bytes.byteLength > budget.remainingBytes) {
        const res = makeEmptyEmbeddedEntry('DEPTH_OR_BUDGET_LIMIT', depth, { nestedHitDepthOrBudgetLimit: true });
        cache.set(cacheKey, res);
        return res;
    }
    const sig = bytes.byteLength >= 4
        ? String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0)
        : '';
    if (sig !== '8BPS') {
        const validRaster = isStructurallyPlausibleRasterImage(bytes);
        const res = makeEmptyEmbeddedEntry(validRaster ? 'RASTER_ONLY' : 'FAILED', depth, {
            nestedHasFailure: !validRaster,
        });
        // 非 PSD 图片未在本包解码像素，nestedContentProvenBlank 恒为 false（R3-008）
        cache.set(cacheKey, res);
        return res;
    }
    const header = readPsdHeaderFromBytes(bytes);
    if (!header.valid || (header.format !== 'PSD' && header.format !== 'PSB')) {
        const res = makeEmptyEmbeddedEntry('FAILED', depth, {
            nestedHasFailure: true,
            nestedFormat: header.format,
        });
        cache.set(cacheKey, res);
        return res;
    }
    // 非 8-bit 或非 RGB 内嵌 PSD 无法在本包无损解码，标记 FAILED 禁止空白豁免
    if (header.bitsPerChannel !== 8 || header.colorMode !== 'RGB') {
        const res = makeEmptyEmbeddedEntry('FAILED', depth, {
            nestedHasFailure: true,
            nestedFormat: header.format,
        });
        cache.set(cacheKey, res);
        return res;
    }
    budget.remainingBytes -= bytes.byteLength;
    const nextAncestry = new Set(ancestryDigests);
    nextAncestry.add(contentDigest);
    try {
        const canRecurseDeeper = depth + 1 < MAX_EMBEDDED_INSPECT_DEPTH;
        const rawEdAudits = auditRawPsdTextEngineData(bytes);
        const nestedDiagnostics = [];
        const nestedPsd = readPsd(bytes, {
            // 保留 rawData 切片（不提前解码像素），供候选纯色免扫时核验内嵌可见图层通道与像素一致性！
            skipLayerImageData: false,
            skipCompositeImageData: false,
            skipThumbnail: true,
            skipLinkedFilesData: !canRecurseDeeper,
            useRawData: true,
            useImageData: true,
            debug: true,
            logMissingFeatures: true,
            log: (...args) => {
                const msg = args.map((a) => safeFormatDiagnosticValue(a)).join(' ');
                if (msg === 'Unread section data')
                    return;
                nestedDiagnostics.push(msg);
            },
        });
        const nestedRawAuditBinding = bindRawEngineAuditsToLayers(nestedPsd.children, rawEdAudits);
        const nestedRawAuditByLayer = nestedRawAuditBinding.byLayer;
        const nestedLinkedMap = buildLinkedFilesByIdMap(nestedPsd.linkedFiles);
        let nestedLayerCount = 0;
        let nestedVisibleTextCount = 0;
        let nestedMissingFontRunCount = 0;
        let nestedHasFailure = rawEdAudits.auditScanAborted ||
            nestedRawAuditBinding.bindingIncomplete ||
            rawEdAudits.groupRecordTyShAudits.length > 0 ||
            rawEdAudits.corruptExtraInfoLayers.length > 0 ||
            rawEdAudits.invalidClippingLayers.length > 0 ||
            nestedDiagnostics.some((d) => /reading bytes exceeding buffer length|rle data exceeds buffer length|invalid zip data|exceeded section limits|invalid length|invalid tokens in engine data/i.test(d));
        let nestedHitDepthOrBudgetLimit = false;
        let nestedHasExternalLinked = false;
        let nestedHasUnavailableData = false;
        let nestedMaxDepthReached = depth + 1;
        let aggregateStatus = nestedHasFailure ? 'FAILED' : 'RASTER_ONLY';
        const nestedFontSet = new Set();
        const nestedSubstitutedEntries = [];
        for (const ga of [...rawEdAudits.groupRecordTyShAudits, ...nestedRawAuditBinding.unconsumedLeafAudits]) {
            for (const df of ga.declaredStyleFonts)
                nestedFontSet.add(df);
            nestedMissingFontRunCount += ga.invalidFontRunCount;
        }
        // 1) 校验内嵌 PSD 合成画面二进制完整性与像素是否真正纯色/全透明（无合成区段直接标 FAILED！）
        let nestedContentProvenBlank = false;
        let nestedCompositeSolidHex = null;
        const nestedW = Math.max(1, nestedPsd.width || header.width);
        const nestedH = Math.max(1, nestedPsd.height || header.height);
        const nestedPixels = nestedW * nestedH;
        const nestedDocEffectsVisible = nestedPsd.imageResources?.effectsVisible !== false;
        const compHead = checkCompositeCompressionHeader(nestedPsd, {
            width: nestedW,
            height: nestedH,
            channels: header.channels,
            bitsPerChannel: header.bitsPerChannel,
        });
        if (!compHead.valid) {
            nestedHasFailure = true;
            aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
        }
        else if (nestedPixels <= MAX_PIXEL_VERIFY_PIXELS && nestedPixels <= pixelBudget.remainingPixels) {
            const compInt = validateRawCompositeIntegrity(nestedPsd, nestedW, nestedH, header.channels, header.bitsPerChannel, { maxInflateBudgetBytes: Math.min(MAX_PIXEL_VERIFY_PIXELS, pixelBudget.remainingPixels) * 4 });
            // R5-010：内嵌合成校验已发生真实扫描/解压，无论结果好坏一律扣减累计像素预算！
            pixelBudget.remainingPixels = Math.max(0, pixelBudget.remainingPixels - nestedPixels);
            if (!compInt.valid) {
                nestedHasFailure = true;
                aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
            }
            else {
                try {
                    ensurePureImageDataRuntime();
                    const compImg = getCompositeImageData(nestedPsd);
                    if (compImg && compImg.width === nestedW && compImg.height === nestedH) {
                        const fullNestedBox = {
                            left: 0,
                            top: 0,
                            right: nestedW,
                            bottom: nestedH,
                            width: nestedW,
                            height: nestedH,
                        };
                        const compStats = inspectPixelDataInCanvas(compImg, fullNestedBox, fullNestedBox, null);
                        nestedContentProvenBlank =
                            compStats.decoded && (compStats.isFullyTransparent || compStats.isUniformSolidColor);
                        nestedCompositeSolidHex = compStats.solidColorHex;
                    }
                    else {
                        nestedHasFailure = true;
                        aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
                    }
                }
                catch {
                    nestedHasFailure = true;
                    aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
                }
            }
        }
        else {
            nestedHitDepthOrBudgetLimit = true;
            aggregateStatus = mergeNestedStatus(aggregateStatus, 'DEPTH_OR_BUDGET_LIMIT');
        }
        const nestedVisibleLeafCheckQueue = [];
        let nestedHasStructuralVisualRisk = false;
        const walkNested = (children, ancestorHidden, prefixPath, groupDepth) => {
            if (!children || children.length === 0)
                return;
            if (groupDepth > MAX_GROUP_DEPTH) {
                nestedHitDepthOrBudgetLimit = true;
                aggregateStatus = mergeNestedStatus(aggregateStatus, 'DEPTH_OR_BUDGET_LIMIT');
                nestedContentProvenBlank = false;
                return;
            }
            for (let idx = 0; idx < children.length; idx += 1) {
                const ch = children[idx];
                if (!ch)
                    continue;
                if (nestedLayerCount >= MAX_TOTAL_LAYERS) {
                    nestedHitDepthOrBudgetLimit = true;
                    aggregateStatus = mergeNestedStatus(aggregateStatus, 'DEPTH_OR_BUDGET_LIMIT');
                    nestedContentProvenBlank = false;
                    return;
                }
                nestedLayerCount += 1;
                const layerLabel = `${prefixPath}${prefixPath ? '/' : ''}${(ch.name ?? '').trim() || `(nested-${idx})`}`;
                const hidden = ancestorHidden || Boolean(ch.hidden) || (ch.opacity ?? 1) <= 0;
                const inspectNestedPlacedLayer = (placed) => {
                    nestedHasStructuralVisualRisk = true;
                    if (placed.external) {
                        nestedHasExternalLinked = true;
                        aggregateStatus = mergeNestedStatus(aggregateStatus, 'UNAVAILABLE_EXTERNAL_LINKED');
                    }
                    else if (!canRecurseDeeper) {
                        nestedHitDepthOrBudgetLimit = true;
                        aggregateStatus = mergeNestedStatus(aggregateStatus, 'DEPTH_OR_BUDGET_LIMIT');
                    }
                    else {
                        const childGroup = inspectLinkedFilesGroup(nestedLinkedMap.get(placed.id), budget, pixelBudget, depth + 1, nextAncestry, cache, digestCache);
                        const childRes = childGroup.entry;
                        nestedLayerCount += childRes.nestedLayerCount;
                        nestedVisibleTextCount += childRes.nestedVisibleTextCount;
                        nestedMissingFontRunCount += childRes.nestedMissingFontRunCount;
                        nestedSubstitutedEntries.push(...childRes.nestedSubstitutedEntries.map((e) => ({
                            nestedPath: `${layerLabel}::${e.nestedPath}`,
                            reportedFontName: e.reportedFontName,
                        })));
                        if (childRes.nestedHasFailure || childGroup.hasAmbiguousDuplicateId)
                            nestedHasFailure = true;
                        if (childRes.nestedHitDepthOrBudgetLimit)
                            nestedHitDepthOrBudgetLimit = true;
                        if (childRes.nestedHasExternalLinked)
                            nestedHasExternalLinked = true;
                        if (childRes.nestedHasUnavailableData)
                            nestedHasUnavailableData = true;
                        if (childRes.nestedMaxDepthReached > nestedMaxDepthReached) {
                            nestedMaxDepthReached = childRes.nestedMaxDepthReached;
                        }
                        for (const f of childRes.nestedFonts)
                            nestedFontSet.add(f);
                        aggregateStatus = mergeNestedStatus(aggregateStatus, childRes.nestedStatus);
                    }
                };
                // R9-007 & R9-008：内嵌图层亦严格校验反向矩形、零面积非空载荷及孤立负通道
                if (hasInvertedRawRect(ch) ||
                    (ch.mask && hasInvertedRawRect(ch.mask)) ||
                    (ch.realMask && hasInvertedRawRect(ch.realMask))) {
                    nestedHasFailure = true;
                    nestedContentProvenBlank = false;
                    aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
                }
                else {
                    const chBox = getSourceBBox(ch);
                    if ((chBox.width <= 0 || chBox.height <= 0) && (ch.rawData || ch.imageData)) {
                        const zeroCheck = validateRawLayerChannelsIntegrity(ch, chBox.width, chBox.height, {
                            maxInflateBudgetBytes: Math.min(MAX_PIXEL_VERIFY_PIXELS, pixelBudget.remainingPixels) * 4,
                        });
                        if (!zeroCheck.valid) {
                            nestedHasFailure = true;
                            nestedContentProvenBlank = false;
                            aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
                        }
                    }
                }
                if (ch.children) {
                    // R9-004：组物理记录携带智能对象/调整层/矢量描述符属于严重结构冲突，必须强制保留内嵌智能对象与字体审计并标记 FAILED！
                    if (ch.placedLayer || ch.adjustment || ch.vectorFill || ch.vectorStroke) {
                        nestedHasFailure = true;
                        nestedContentProvenBlank = false;
                        nestedHasStructuralVisualRisk = true;
                        aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
                        if (ch.placedLayer) {
                            inspectNestedPlacedLayer(ch.placedLayer);
                        }
                    }
                    if (!hidden) {
                        const grpFx = extractEffects(ch.effects, nestedDocEffectsVisible).effectiveActive;
                        if (grpFx.length > 0 ||
                            (ch.blendMode && ch.blendMode !== 'normal' && ch.blendMode !== 'pass through') ||
                            (ch.mask && !ch.mask.disabled) ||
                            (ch.realMask && !ch.realMask.disabled) ||
                            (ch.vectorMask && !ch.vectorMask.disable)) {
                            nestedHasStructuralVisualRisk = true;
                        }
                    }
                    walkNested(ch.children, hidden, layerLabel, groupDepth + 1);
                    continue;
                }
                // R9-013：任意两类及以上内容描述符并存于同一内嵌叶记录时均标记 FAILED 且各分支独立审计（无 continue 截断）
                const nestedDescCount = (ch.text ? 1 : 0) +
                    (ch.placedLayer ? 1 : 0) +
                    (ch.adjustment ? 1 : 0) +
                    (ch.vectorFill || ch.vectorStroke ? 1 : 0);
                if (nestedDescCount >= 2) {
                    nestedHasFailure = true;
                    nestedContentProvenBlank = false;
                    aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
                }
                if (ch.text) {
                    const rawAudit = nestedRawAuditByLayer.get(ch);
                    if (!hidden) {
                        const rawTxt = ch.text.text ?? '';
                        const txt = stripInvisibleForVisibilityCheck(rawTxt);
                        const hasTextConflict = Boolean(rawAudit?.textSourceConflict);
                        const conflictRecoveryTxt = rawAudit?.conflictRecoveryText
                            ? stripInvisibleForVisibilityCheck(rawAudit.conflictRecoveryText)
                            : '';
                        const rawMalformed = Boolean(rawAudit?.malformed);
                        if (rawMalformed) {
                            // R6-004：先处理结构异常，再做空白豁免，绝不因重复描述符末项为空白而判为 RASTER_ONLY / blank！
                            nestedHasFailure = true;
                            nestedContentProvenBlank = false;
                            aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
                        }
                        if (txt.length > 0 || hasTextConflict || conflictRecoveryTxt.length > 0) {
                            nestedVisibleTextCount += 1;
                            aggregateStatus = mergeNestedStatus(aggregateStatus, 'INSPECTED_HAS_TEXT');
                            const baseFont = ch.text.style?.font?.name?.trim() || null;
                            const styleRuns = ch.text.styleRuns && ch.text.styleRuns.length > 0
                                ? ch.text.styleRuns
                                : [{ length: rawTxt.length, style: {} }];
                            const layerFonts = new Set();
                            const rawInvalidRuns = rawAudit ? rawAudit.rawStyleRuns.filter((r) => r.isInvalidFontIndex) : [];
                            // R8-011 & R8-012：始终取合并后的 rawAudit.invalidFontRunCount 与 rawInvalidRuns.length 的较大值，杜绝重复 TySh/EngineData 顺序导致内嵌漏计！
                            const effectiveRawInvalidCount = rawAudit
                                ? Math.max(rawAudit.invalidFontRunCount, rawInvalidRuns.length)
                                : 0;
                            const rawOffsetsReliable = Boolean(rawAudit &&
                                !rawAudit.hasInvalidRunLength &&
                                rawAudit.rawStyleRuns.length > 0 &&
                                rawAudit.rawStyleRuns.every((r) => r.offsetReliable));
                            if ((rawAudit && (rawAudit.descriptorAuditIncomplete || rawAudit.engineDataMissingOrCorrupt)) ||
                                (!rawAudit && (rawEdAudits.auditScanAborted || nestedRawAuditBinding.bindingIncomplete))) {
                                // R6-008 & R7-004 & R8-011：描述符审计不完整、损坏或审计扫描异常时禁止采信 ag-psd 回落字体
                                nestedMissingFontRunCount += Math.max(1, effectiveRawInvalidCount);
                                nestedHasFailure = true;
                                if (rawAudit) {
                                    for (const df of rawAudit.declaredStyleFonts) {
                                        nestedFontSet.add(df);
                                        layerFonts.add(df);
                                    }
                                }
                            }
                            else if (rawAudit && rawAudit.rawStyleRuns.length === 0) {
                                // R9-019：空 RunArray 或全零长度 RunLengthArray（如 [0,0]）在主文档与内嵌文档统一计缺失字体区间！
                                nestedMissingFontRunCount += Math.max(1, effectiveRawInvalidCount);
                                nestedHasFailure = true;
                                for (const df of rawAudit.declaredStyleFonts) {
                                    nestedFontSet.add(df);
                                    layerFonts.add(df);
                                }
                            }
                            else if (rawAudit && !rawOffsetsReliable) {
                                // R6-009 & R7-010 & R8-013 & R8-014 & R9-019：偏移不可定位时与主文档共享同一缺失计数语义并仅采信原始声明字体集合！
                                const unattributedMissing = effectiveRawInvalidCount > 0
                                    ? effectiveRawInvalidCount
                                    : rawAudit.declaredStyleFonts.length === 0 && txt.length > 0
                                        ? 1
                                        : 0;
                                nestedMissingFontRunCount += unattributedMissing;
                                nestedHasFailure = true;
                                for (const df of rawAudit.declaredStyleFonts) {
                                    nestedFontSet.add(df);
                                    layerFonts.add(df);
                                }
                            }
                            else if (rawAudit && rawOffsetsReliable) {
                                // R5-013 / R6-006 / R6-007 / R7-006 / R8-011 / R9-019 / R9-020：
                                // 精确对齐全部有效区间、可见正文 AdobeInvisFont、未覆盖正文尾段（如 [0,2]、[2,1]）及合并后的非法字体计数！
                                let layerNonInvalidMissing = 0;
                                const coveredIntervals = [];
                                for (const rr of rawAudit.rawStyleRuns) {
                                    const s = Math.max(0, Math.min(rawTxt.length, rr.startUtf16));
                                    const e = Math.max(s, Math.min(rawTxt.length, rr.endUtf16));
                                    if (e > s)
                                        coveredIntervals.push([s, e]);
                                    if (rr.isInvalidFontIndex)
                                        continue;
                                    const slice = rawTxt.slice(s, e);
                                    const sliceHasVisible = stripInvisibleForVisibilityCheck(slice).length > 0;
                                    if (rr.isEmptyFontName) {
                                        if (sliceHasVisible) {
                                            layerNonInvalidMissing += 1;
                                        }
                                    }
                                    else if (rr.resolvedFontName &&
                                        (rr.resolvedFontName !== 'AdobeInvisFont' || sliceHasVisible)) {
                                        nestedFontSet.add(rr.resolvedFontName);
                                        layerFonts.add(rr.resolvedFontName);
                                    }
                                    else if (sliceHasVisible) {
                                        layerNonInvalidMissing += 1;
                                    }
                                }
                                // R9-019 & R9-020：统计未被任何原始 StyleRun 覆盖的可见正文空洞/尾段，与主文档 alignResolvedRunsWithRawAudit 严格对称！
                                coveredIntervals.sort((a, b) => a[0] - b[0]);
                                let covCursor = 0;
                                for (const [cs, ce] of coveredIntervals) {
                                    if (cs > covCursor) {
                                        const gap = rawTxt.slice(covCursor, cs);
                                        if (stripInvisibleForVisibilityCheck(gap).length > 0) {
                                            layerNonInvalidMissing += 1;
                                        }
                                    }
                                    if (ce > covCursor)
                                        covCursor = ce;
                                }
                                if (covCursor < rawTxt.length) {
                                    const tail = rawTxt.slice(covCursor);
                                    if (stripInvisibleForVisibilityCheck(tail).length > 0) {
                                        layerNonInvalidMissing += 1;
                                    }
                                }
                                nestedMissingFontRunCount += effectiveRawInvalidCount + layerNonInvalidMissing;
                                for (const df of rawAudit.declaredStyleFonts) {
                                    nestedFontSet.add(df);
                                    layerFonts.add(df);
                                }
                            }
                            else {
                                let cur = 0;
                                for (const sr of styleRuns) {
                                    if (typeof sr.length !== 'number' || !Number.isFinite(sr.length) || !Number.isInteger(sr.length) || sr.length < 0) {
                                        nestedMissingFontRunCount += 1;
                                        nestedHasFailure = true;
                                        continue;
                                    }
                                    if (sr.length === 0 || cur >= rawTxt.length)
                                        continue;
                                    const s = cur;
                                    const e = Math.min(rawTxt.length, s + sr.length);
                                    cur = e;
                                    if (e <= s)
                                        continue;
                                    const slice = rawTxt.slice(s, e);
                                    const fn = sr.style.font?.name?.trim() || baseFont;
                                    // R3-015：与主文档保持一致，保留含真实换行符的合法区间字体（如 Verdana）
                                    if (fn && slice.length > 0) {
                                        nestedFontSet.add(fn);
                                        layerFonts.add(fn);
                                    }
                                    else if (stripInvisibleForVisibilityCheck(slice).length > 0) {
                                        nestedMissingFontRunCount += 1;
                                    }
                                }
                                if (cur < rawTxt.length) {
                                    const tail = rawTxt.slice(cur);
                                    if (baseFont && tail.length > 0) {
                                        nestedFontSet.add(baseFont);
                                        layerFonts.add(baseFont);
                                    }
                                    else if (stripInvisibleForVisibilityCheck(tail).length > 0) {
                                        nestedMissingFontRunCount += 1;
                                    }
                                }
                                if (rawAudit) {
                                    if (effectiveRawInvalidCount > 0) {
                                        nestedMissingFontRunCount += effectiveRawInvalidCount;
                                    }
                                    for (const df of rawAudit.declaredStyleFonts) {
                                        nestedFontSet.add(df);
                                        layerFonts.add(df);
                                    }
                                }
                            }
                            if (ch.text.substitutesUsed) {
                                nestedSubstitutedEntries.push({
                                    nestedPath: layerLabel,
                                    reportedFontName: [...layerFonts][0] ?? null,
                                });
                            }
                        }
                        else {
                            if (rawAudit) {
                                for (const df of rawAudit.declaredStyleFonts)
                                    nestedFontSet.add(df);
                                if (rawAudit.invalidFontRunCount > 0) {
                                    nestedMissingFontRunCount += rawAudit.invalidFontRunCount;
                                }
                            }
                            if (ch.rawData || ch.imageData) {
                                nestedVisibleLeafCheckQueue.push(ch);
                            }
                        }
                    }
                    if (nestedDescCount <= 1)
                        continue;
                }
                if (hidden)
                    continue;
                if (ch.placedLayer) {
                    inspectNestedPlacedLayer(ch.placedLayer);
                }
                if (ch.adjustment || ch.vectorFill || ch.vectorStroke) {
                    nestedHasStructuralVisualRisk = true;
                }
                if (!ch.placedLayer) {
                    nestedVisibleLeafCheckQueue.push(ch);
                }
            }
        };
        walkNested(nestedPsd.children, false, '', 0);
        // 2) 若合成画面纯色且无活字/结构风险，进一步逐层核验内嵌可见叶层通道与像素（彻底封堵纯色合成掩盖坏 Alpha 或非均匀叶层！）
        if (nestedContentProvenBlank &&
            nestedVisibleTextCount === 0 &&
            !nestedHasFailure &&
            !nestedHitDepthOrBudgetLimit &&
            !nestedHasExternalLinked &&
            !nestedHasUnavailableData) {
            if (nestedHasStructuralVisualRisk) {
                nestedContentProvenBlank = false;
            }
            else {
                const solidColorsSeen = new Set();
                let nonTransCount = 0;
                for (const leaf of nestedVisibleLeafCheckQueue) {
                    const leafFx = extractEffects(leaf.effects, nestedDocEffectsVisible).effectiveActive;
                    if (leafFx.length > 0 ||
                        (leaf.blendMode && leaf.blendMode !== 'normal') ||
                        (leaf.mask && !leaf.mask.disabled) ||
                        (leaf.realMask && !leaf.realMask.disabled) ||
                        (leaf.vectorMask && !leaf.vectorMask.disable) ||
                        leaf.clipping) {
                        nestedContentProvenBlank = false;
                        break;
                    }
                    const lb = getSourceBBox(leaf);
                    const cb = clipBBoxToCanvas(lb, nestedW, nestedH);
                    if (lb.width <= 0 || lb.height <= 0)
                        continue;
                    const dec = tryDecodeLayerPixelsWithStatus(leaf, lb, pixelBudget, true);
                    if (dec.status === 'CORRUPT_CHANNEL_DATA' || dec.status === 'DECODE_FAILED') {
                        nestedHasFailure = true;
                        nestedContentProvenBlank = false;
                        aggregateStatus = mergeNestedStatus(aggregateStatus, 'FAILED');
                        break;
                    }
                    if (dec.status === 'SKIPPED_PIXEL_BUDGET') {
                        nestedHitDepthOrBudgetLimit = true;
                        aggregateStatus = mergeNestedStatus(aggregateStatus, 'DEPTH_OR_BUDGET_LIMIT');
                        nestedContentProvenBlank = false;
                        break;
                    }
                    if (cb.width <= 0 || cb.height <= 0)
                        continue;
                    const pInfo = inspectPixelDataInCanvas(dec.data, lb, cb, null);
                    if (!pInfo.decoded || (!pInfo.isFullyTransparent && !pInfo.isUniformSolidColor)) {
                        nestedContentProvenBlank = false;
                        break;
                    }
                    if (!pInfo.isFullyTransparent) {
                        nonTransCount += 1;
                        if (pInfo.solidColorHex)
                            solidColorsSeen.add(pInfo.solidColorHex);
                        const coversAll = cb.left === 0 && cb.top === 0 && cb.width >= nestedW && cb.height >= nestedH;
                        if (!coversAll || (leaf.opacity ?? 1) < 1 || (leaf.fillOpacity ?? 1) < 1) {
                            nestedContentProvenBlank = false;
                            break;
                        }
                    }
                }
                if (nestedContentProvenBlank &&
                    nonTransCount > 0 &&
                    (solidColorsSeen.size > 1 ||
                        (nestedCompositeSolidHex !== null && solidColorsSeen.size === 1 && !solidColorsSeen.has(nestedCompositeSolidHex)))) {
                    nestedContentProvenBlank = false;
                }
            }
        }
        const finalContentBlank = nestedContentProvenBlank &&
            nestedVisibleTextCount === 0 &&
            !nestedHasFailure &&
            !nestedHitDepthOrBudgetLimit &&
            !nestedHasExternalLinked &&
            !nestedHasUnavailableData;
        // R6-013：混合浅层活字与超深度/超预算组时，保留 DEPTH_OR_BUDGET_LIMIT 表达未完成遍历，同时通过 nestedHasText=true 表达已发现文字！
        const finalStatus = nestedHasFailure
            ? 'FAILED'
            : nestedHitDepthOrBudgetLimit
                ? 'DEPTH_OR_BUDGET_LIMIT'
                : nestedVisibleTextCount > 0
                    ? 'INSPECTED_HAS_TEXT'
                    : aggregateStatus;
        const res = {
            nestedStatus: finalStatus,
            nestedHasText: nestedVisibleTextCount > 0,
            nestedHasFailure,
            nestedHitDepthOrBudgetLimit,
            nestedHasExternalLinked,
            nestedHasUnavailableData,
            nestedContentProvenBlank: finalContentBlank,
            nestedFormat: header.format,
            nestedMaxDepthReached,
            nestedLayerCount,
            nestedVisibleTextCount,
            nestedFonts: [...nestedFontSet].sort(),
            nestedMissingFontRunCount,
            nestedSubstitutesUsedCount: nestedSubstitutedEntries.length,
            nestedSubstitutedEntries,
        };
        cache.set(cacheKey, res);
        return res;
    }
    catch {
        const res = makeEmptyEmbeddedEntry('FAILED', depth, {
            nestedHasFailure: true,
            nestedFormat: header.format,
        });
        cache.set(cacheKey, res);
        return res;
    }
}
/**
 * R9-005：按 ID 聚合全部 linkedFiles 条目，保留同 ID 重复载荷以检测内容歧义并执行顺序无关的对称合并审计！
 */
function buildLinkedFilesByIdMap(linkedFiles) {
    const map = new Map();
    for (const lf of linkedFiles ?? []) {
        const arr = map.get(lf.id);
        if (arr) {
            arr.push(lf);
        }
        else {
            map.set(lf.id, [lf]);
        }
    }
    return map;
}
function inspectLinkedFilesGroup(linkedList, budget, pixelBudget, depth, ancestryDigests, cache, digestCache) {
    if (!linkedList || linkedList.length === 0) {
        return {
            entry: inspectEmbeddedLinkedFile(undefined, budget, pixelBudget, depth, ancestryDigests, cache, digestCache),
            hasAmbiguousDuplicateId: false,
            distinctVariantCount: 0,
            canonicalLinkedName: undefined,
        };
    }
    if (linkedList.length === 1) {
        const only = linkedList[0];
        return {
            entry: inspectEmbeddedLinkedFile(only, budget, pixelBudget, depth, ancestryDigests, cache, digestCache),
            hasAmbiguousDuplicateId: false,
            distinctVariantCount: 1,
            canonicalLinkedName: only.name,
        };
    }
    const getContentDigest = (lf) => {
        if (!lf.data || lf.data.byteLength === 0)
            return 'EMPTY';
        let d = digestCache.get(lf.data);
        if (!d) {
            d = crypto.createHash('sha256').update(lf.data).digest('hex');
            digestCache.set(lf.data, d);
        }
        return d;
    };
    // 按内容指纹去重并做确定性排序，确保 A->B 与 B->A 的检查顺序、字体集合、缺失数与预算消费 100% 一致！
    const byFingerprint = new Map();
    const allNames = new Set();
    for (const lf of linkedList) {
        if (lf.name)
            allNames.add(lf.name);
        const fp = JSON.stringify([getContentDigest(lf), lf.name ?? '', lf.type ?? '', lf.data?.byteLength ?? 0]);
        if (!byFingerprint.has(fp)) {
            byFingerprint.set(fp, lf);
        }
    }
    const sortedVariants = [...byFingerprint.entries()]
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .map(([, lf]) => lf);
    const distinctVariantCount = sortedVariants.length;
    const hasAmbiguousDuplicateId = distinctVariantCount > 1;
    const canonicalLinkedName = allNames.size > 0 ? [...allNames].sort().join(' | ') : undefined;
    if (!hasAmbiguousDuplicateId) {
        const only = sortedVariants[0];
        return {
            entry: inspectEmbeddedLinkedFile(only, budget, pixelBudget, depth, ancestryDigests, cache, digestCache),
            hasAmbiguousDuplicateId: false,
            distinctVariantCount: 1,
            canonicalLinkedName,
        };
    }
    let aggregateStatus = 'FAILED';
    let nestedHasText = false;
    let nestedHitDepthOrBudgetLimit = false;
    let nestedHasExternalLinked = false;
    let nestedHasUnavailableData = false;
    let nestedMaxDepthReached = depth;
    let nestedLayerCount = 0;
    let nestedVisibleTextCount = 0;
    let nestedMissingFontRunCount = 0;
    const mergedFonts = new Set();
    const mergedSubstituted = [];
    let nestedFormat = null;
    for (const variant of sortedVariants) {
        const res = inspectEmbeddedLinkedFile(variant, budget, pixelBudget, depth, ancestryDigests, cache, digestCache);
        aggregateStatus = mergeNestedStatus(aggregateStatus, res.nestedStatus);
        if (res.nestedHasText)
            nestedHasText = true;
        if (res.nestedHitDepthOrBudgetLimit)
            nestedHitDepthOrBudgetLimit = true;
        if (res.nestedHasExternalLinked)
            nestedHasExternalLinked = true;
        if (res.nestedHasUnavailableData)
            nestedHasUnavailableData = true;
        if (res.nestedMaxDepthReached > nestedMaxDepthReached)
            nestedMaxDepthReached = res.nestedMaxDepthReached;
        nestedLayerCount += res.nestedLayerCount;
        nestedVisibleTextCount += res.nestedVisibleTextCount;
        nestedMissingFontRunCount += res.nestedMissingFontRunCount;
        for (const f of res.nestedFonts)
            mergedFonts.add(f);
        mergedSubstituted.push(...res.nestedSubstitutedEntries);
        if (!nestedFormat && res.nestedFormat)
            nestedFormat = res.nestedFormat;
    }
    mergedSubstituted.sort((a, b) => a.nestedPath < b.nestedPath ? -1 : a.nestedPath > b.nestedPath ? 1 : 0);
    return {
        entry: {
            nestedStatus: 'FAILED',
            nestedHasText,
            nestedHasFailure: true,
            nestedHitDepthOrBudgetLimit,
            nestedHasExternalLinked,
            nestedHasUnavailableData,
            nestedContentProvenBlank: false,
            nestedFormat,
            nestedMaxDepthReached,
            nestedLayerCount,
            nestedVisibleTextCount,
            nestedFonts: [...mergedFonts].sort(),
            nestedMissingFontRunCount,
            nestedSubstitutesUsedCount: mergedSubstituted.length,
            nestedSubstitutedEntries: mergedSubstituted,
        },
        hasAmbiguousDuplicateId: true,
        distinctVariantCount,
        canonicalLinkedName,
    };
}
function inferSmartObjectSemanticRole(layerPath, linkedFileName, nestedVisibleTextCount) {
    const combined = `${layerPath} ${linkedFileName ?? ''}`;
    if (SIZE_TABLE_NAME_REGEX.test(combined))
        return 'SIZE_TABLE';
    if (MEASUREMENT_DIAGRAM_REGEX.test(combined))
        return 'MEASUREMENT_DIAGRAM';
    if (nestedVisibleTextCount > 0 || ART_TEXT_NAME_REGEX.test(combined))
        return 'ART_TEXT';
    return 'UNKNOWN';
}
function extractVectorShapeStyle(layer) {
    let fillType = 'none';
    let fillColor = null;
    if (layer.vectorFill) {
        if (layer.vectorFill.type === 'color') {
            fillType = 'color';
            fillColor = resolveAgPsdColor(layer.vectorFill.color);
        }
        else if (layer.vectorFill.type === 'pattern') {
            fillType = 'pattern';
        }
        else if (layer.vectorFill.type === 'solid') {
            fillType = 'solid_gradient';
        }
        else {
            fillType = 'noise_gradient';
        }
    }
    const strokeEnabled = Boolean(layer.vectorStroke?.strokeEnabled);
    let strokeFillType = 'none';
    let strokeColor = null;
    if (strokeEnabled && layer.vectorStroke?.content) {
        const sc = layer.vectorStroke.content;
        if (sc.type === 'color') {
            strokeFillType = 'color';
            strokeColor = resolveAgPsdColor(sc.color);
        }
        else if (sc.type === 'pattern') {
            strokeFillType = 'pattern';
        }
        else if (sc.type === 'solid') {
            strokeFillType = 'solid_gradient';
        }
        else {
            strokeFillType = 'noise_gradient';
        }
    }
    const strokeWidthPx = strokeEnabled && layer.vectorStroke?.lineWidth ? Number(layer.vectorStroke.lineWidth.value.toFixed(2)) : null;
    return {
        fillType,
        fillColor,
        strokeEnabled,
        strokeFillType,
        strokeWidthPx,
        strokeColor,
    };
}
/** 统一临时固定 1200px 分带编号（R2-026 & R3-026：全路径统一使用 PROVISIONAL-BAND-XX） */
function computeProvisionalBandId(canvasRect) {
    const bandIdx = Math.max(0, Math.floor(Math.max(0, canvasRect.top) / SECTION_BAND_HEIGHT_PX));
    return `PROVISIONAL-BAND-${String(bandIdx + 1).padStart(2, '0')}`;
}
function makeStableUnitId(sourceDigest, nodeId, kind) {
    const digest = crypto
        .createHash('sha256')
        .update(`${sourceDigest}|${kind}|${nodeId}`)
        .digest('hex')
        .slice(0, 12)
        .toUpperCase();
    return `UNIT-${digest}`;
}
function computeStableNodeId(sourceLayerId, normalizedPathSegments, siblingOccurrence, usedNodeIds) {
    const base = sourceLayerId !== null
        ? `L-${sourceLayerId}`
        : `N-${crypto
            .createHash('sha256')
            .update(JSON.stringify({ path: normalizedPathSegments, occ: siblingOccurrence }))
            .digest('hex')
            .slice(0, 10)}`;
    if (!usedNodeIds.has(base)) {
        usedNodeIds.add(base);
        return base;
    }
    let suffix = 2;
    while (usedNodeIds.has(`${base}#${suffix}`)) {
        suffix += 1;
    }
    const unique = `${base}#${suffix}`;
    usedNodeIds.add(unique);
    return unique;
}
function prioritizeAndTruncateLossItems(allItems, maxLossItems) {
    if (allItems.length <= maxLossItems) {
        return {
            retained: [...allItems],
            truncatedItemCount: 0,
            omittedBySeverity: { high: 0, medium: 0, low: 0, info: 0 },
        };
    }
    // R6-017：按严重度优先 + 完整确定性全序截断，杜绝 MEDIUM 级 OCR 命中借输入顺序抢占 HIGH 级命中名额！
    const severitySortRank = (s) => s === 'HIGH' ? 0 : s === 'MEDIUM' ? 1 : s === 'LOW' ? 2 : 3;
    const priorityRank = (it) => {
        if ((it.code === 'BUCKET_C_OCR_FAKE_TEXT_HIT' || it.code === 'BUCKET_C_OCR_COVERAGE_INCOMPLETE') &&
            it.severity === 'HIGH') {
            return 0;
        }
        if (it.severity === 'HIGH')
            return 1;
        if (it.code === 'BUCKET_C_OCR_FAKE_TEXT_HIT' || it.code === 'BUCKET_C_OCR_LOW_CONFIDENCE')
            return 2;
        if (it.severity === 'MEDIUM')
            return 3;
        if (it.severity === 'LOW')
            return 4;
        return 5;
    };
    const compareStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const indexed = allItems.map((item, idx) => ({ item, idx }));
    indexed.sort((a, b) => priorityRank(a.item) - priorityRank(b.item) ||
        severitySortRank(a.item.severity) - severitySortRank(b.item.severity) ||
        compareStr(a.item.code, b.item.code) ||
        compareStr(a.item.layerPath ?? '', b.item.layerPath ?? '') ||
        compareStr(a.item.layerId ?? '', b.item.layerId ?? '') ||
        compareStr(a.item.detail, b.item.detail) ||
        a.idx - b.idx);
    const retained = indexed.slice(0, Math.max(0, maxLossItems)).map((x) => x.item);
    const omitted = indexed.slice(Math.max(0, maxLossItems)).map((x) => x.item);
    const omittedBySeverity = { high: 0, medium: 0, low: 0, info: 0 };
    for (const it of omitted) {
        if (it.severity === 'HIGH')
            omittedBySeverity.high += 1;
        else if (it.severity === 'MEDIUM')
            omittedBySeverity.medium += 1;
        else if (it.severity === 'LOW')
            omittedBySeverity.low += 1;
        else
            omittedBySeverity.info += 1;
    }
    return {
        retained,
        truncatedItemCount: omitted.length,
        omittedBySeverity,
    };
}
function buildAdmission(params) {
    const blockers = [];
    if (params.status === 'SPECIAL_FORMAT') {
        blockers.push({
            code: 'SPECIAL_FORMAT_BLOCKED',
            severity: 'BLOCKER',
            count: 1,
            message: `特殊格式阻断（${params.specialFormatReason ?? 'UNKNOWN'}），须经 OPT-1 边车或格式预处理后重跑。`,
        });
    }
    if (params.status === 'PARSE_ERROR') {
        blockers.push({
            code: 'PARSE_ERROR_BLOCKED',
            severity: 'BLOCKER',
            count: 1,
            message: `文件解析失败或数据截断（${params.parseError ?? 'PARSE_ERROR'}），禁止建档。`,
        });
    }
    const rasterCoverageComplete = params.status === 'OK' &&
        (params.rasterCoverage === 'LAYERED_COMPLETE' || params.rasterCoverage === 'COMPOSITE_ONLY');
    if (params.status === 'OK' && !rasterCoverageComplete) {
        blockers.push({
            code: 'RASTER_COVERAGE_INCOMPLETE',
            severity: 'BLOCKER',
            count: 1,
            message: `静态像素覆盖未闭合（rasterCoverage=${params.rasterCoverage}），禁止判定 CLEAN 或放行建档。`,
        });
    }
    if (params.status === 'OK' && !params.ocrSweep.ocrCoverageComplete) {
        blockers.push({
            code: 'OCR_COVERAGE_INCOMPLETE',
            severity: 'BLOCKER',
            count: Math.max(1, params.ocrSweep.missingUnitIds.length + params.ocrSweep.failedOrSkippedUnitCount),
            message: `桶 C OCR 扫雷未完整覆盖（status=${params.ocrSweep.status}, submitted=${params.ocrSweep.submittedUnitCount}, succeeded=${params.ocrSweep.succeededUnitCount}），禁止放行。`,
        });
    }
    if (params.ocrSweep.fakeTextHitCount > 0) {
        blockers.push({
            code: 'OCR_FAKE_TEXT_UNRESOLVED',
            severity: 'BLOCKER',
            count: params.ocrSweep.fakeTextHitCount,
            message: `检出 ${params.ocrSweep.fakeTextHitCount} 处未人工清零的桶 C 死图假字告警，清零前硬阻断确认。`,
        });
    }
    if (params.ocrSweep.lowConfidenceReviewCount > 0) {
        blockers.push({
            code: 'OCR_LOW_CONFIDENCE_REVIEW',
            severity: 'REVIEW',
            count: params.ocrSweep.lowConfidenceReviewCount,
            message: `检出 ${params.ocrSweep.lowConfidenceReviewCount} 处低置信度 OCR 文本，须人工复核后方可确认。`,
        });
    }
    const unresolvedFontRunCount = params.fontAudit.missingFontRunCount;
    if (unresolvedFontRunCount > 0) {
        blockers.push({
            code: 'FONT_UNRESOLVED_OR_MISSING',
            severity: 'BLOCKER',
            count: unresolvedFontRunCount,
            message: `存在 ${unresolvedFontRunCount} 处缺失或无法解析字体身份的可见文字区间，禁止字体审核通过。`,
        });
    }
    const substitutedTextLayerCount = params.fontAudit.substitutedTextLayerIds.length;
    if (substitutedTextLayerCount > 0) {
        blockers.push({
            code: 'FONT_SUBSTITUTES_USED',
            severity: 'REVIEW',
            count: substitutedTextLayerCount,
            message: `${substitutedTextLayerCount} 个可见活字/嵌套层携带 Photoshop 替代字体历史（substitutesUsed=true），须人工视觉核对。`,
        });
    }
    // R3-024：仅统计可见或嵌套必需且 requiresHumanConfirm=true 的字体条目数（不混入已免审的受控开源字体）
    const confirmRequiredEntries = params.fontAudit.entries.filter((e) => (e.visibleLayerCount > 0 || e.smartObjectNestedCount > 0) && e.requiresHumanConfirm);
    if (confirmRequiredEntries.length > 0) {
        blockers.push({
            code: 'FONT_CONFIRMATION_REQUIRED',
            severity: 'REVIEW',
            count: confirmRequiredEntries.length,
            message: `${confirmRequiredEntries.length} 种可见/嵌套必需字体需授权或未映射（严禁静默替字），必须完成人工签核 confirmFontFallbackMapping。`,
        });
    }
    if (params.unresolvedSmartObjectCount > 0) {
        blockers.push({
            code: 'SMART_OBJECT_UNRESOLVED',
            severity: 'BLOCKER',
            count: params.unresolvedSmartObjectCount,
            message: `${params.unresolvedSmartObjectCount} 个可见智能对象尚未完成内容解包/替换或 OCR 扫雷确认。`,
        });
    }
    if (params.unresolvedTextColorCount > 0) {
        blockers.push({
            code: 'TEXT_COLOR_UNRESOLVED',
            severity: 'REVIEW',
            count: params.unresolvedTextColorCount,
            message: `${params.unresolvedTextColorCount} 个可见活字层缺失显式字色且无法由无特效不透明像素唯一反推，须人工核验。`,
        });
    }
    if (params.textTransformOrRunDegradedCount > 0) {
        blockers.push({
            code: 'TEXT_TRANSFORM_OR_RUN_DEGRADED',
            severity: params.hasHardTextRunOrDegenerateError ? 'BLOCKER' : 'REVIEW',
            count: params.textTransformOrRunDegradedCount,
            message: `${params.textTransformOrRunDegradedCount} 个可见活字层含畸形 styleRuns 或镜像/斜切/退化仿射矩阵，禁止无损自动放行。`,
        });
    }
    // R3-016：孤立剪切层结构不明，至少进入 REVIEW_REQUIRED 禁止直接 ELIGIBLE
    if (params.orphanClippingCount > 0) {
        blockers.push({
            code: 'ORPHAN_CLIPPING_LAYER_REVIEW',
            severity: 'REVIEW',
            count: params.orphanClippingCount,
            message: `${params.orphanClippingCount} 个可见图层声明 clipping=true 却缺少合法剪切基底，须人工核验原稿图层结构。`,
        });
    }
    if (params.visibilityUncertainCount > 0) {
        blockers.push({
            code: 'VISIBILITY_UNCERTAIN',
            severity: 'REVIEW',
            count: params.visibilityUncertainCount,
            message: `${params.visibilityUncertainCount} 个图层存在 fillOpacity=0（含父组继承）等合成可见性不确定项，须像素复核。`,
        });
    }
    if (params.hasParseDegraded) {
        blockers.push({
            code: 'PARSE_DEGRADED',
            severity: 'BLOCKER',
            count: Math.max(1, params.lossReport.parseDiagnostics.length),
            message: `PSD 解析过程存在通道数据截断、损坏、未知混合模式或畸形区间降级告警，禁止视为原稿无损事实。`,
        });
    }
    const unresolvedFidelityCount = params.lossReport.counts.high;
    if (params.status === 'OK' && unresolvedFidelityCount > 0) {
        blockers.push({
            code: 'FIDELITY_HIGH_RISK_UNRESOLVED',
            severity: 'REVIEW',
            count: unresolvedFidelityCount,
            message: `失真报告含 ${unresolvedFidelityCount} 项 HIGH 级失真风险，须人工审阅确认。`,
        });
    }
    const hasBlocker = blockers.some((b) => b.severity === 'BLOCKER');
    const hasReview = blockers.some((b) => b.severity === 'REVIEW');
    let admissionStatus;
    if (params.status !== 'OK' ||
        !rasterCoverageComplete ||
        params.ocrSweep.fakeTextHitCount > 0 ||
        params.hasParseDegraded ||
        unresolvedFontRunCount > 0 ||
        params.unresolvedSmartObjectCount > 0 ||
        params.hasHardTextRunOrDegenerateError ||
        params.ocrSweep.status === 'FAILED' ||
        params.ocrSweep.status === 'PARTIAL') {
        admissionStatus = 'BLOCKED';
    }
    else if (!params.ocrSweep.ocrCoverageComplete) {
        admissionStatus = 'NOT_READY';
    }
    else if (hasBlocker) {
        admissionStatus = 'BLOCKED';
    }
    else if (hasReview) {
        admissionStatus = 'REVIEW_REQUIRED';
    }
    else {
        admissionStatus = 'ELIGIBLE_FOR_CONFIRMATION';
    }
    return {
        status: admissionStatus,
        blockers,
        rasterCoverage: params.rasterCoverage,
        rasterCoverageComplete,
        ocrCoverageComplete: params.ocrSweep.ocrCoverageComplete,
        unresolvedFakeTextCount: params.ocrSweep.fakeTextHitCount,
        lowConfidenceOcrCount: params.ocrSweep.lowConfidenceReviewCount,
        unresolvedFontRunCount,
        substitutedTextLayerCount,
        unresolvedSmartObjectCount: params.unresolvedSmartObjectCount,
        unresolvedFidelityCount,
    };
}
function buildSpecialOrErrorResult(params) {
    const counts = createEmptyLossCounts();
    const items = [];
    if (params.status === 'SPECIAL_FORMAT') {
        const code = params.specialFormatReason === 'PSB_FORMAT_DEFERRED_TO_SIDECAR'
            ? 'SPECIAL_FORMAT_PSB'
            : params.specialFormatReason === 'NON_8BIT_DEPTH_DEFERRED'
                ? 'SPECIAL_FORMAT_NON_8BIT'
                : 'SPECIAL_FORMAT_NON_RGB';
        const detail = params.specialFormatReason === 'PSB_FORMAT_DEFERRED_TO_SIDECAR'
            ? `检测到 PSB 大文档格式（version=2, ${params.header.width}×${params.header.height}，capability=${params.header.formatCapability}）。按当前工程策略路由至 OPT-1 边车以保障大文档光栅与视觉还原，已诚实返回 SPECIAL_FORMAT（PSB_FORMAT_DEFERRED_TO_SIDECAR），未静默降级或伪造图层。`
            : params.specialFormatReason === 'NON_8BIT_DEPTH_DEFERRED'
                ? `检测到非 8-bit 色深（${params.header.bitsPerChannel}-bit，capability=${params.header.formatCapability}），需经 OPT-1 边车预处理转 8-bit sRGB 后接入。`
                : `检测到非 RGB 色彩空间（${params.header.colorMode}，capability=${params.header.formatCapability}），需经 ICC 色彩转换至 sRGB 后接入以防偏色。`;
        appendLossRiskItem(counts, items, {
            code,
            severity: 'HIGH',
            category: 'FORMAT',
            layerId: null,
            layerPath: null,
            layerName: null,
            visible: true,
            detail,
            recommendation: params.specialFormatReason === 'PSB_FORMAT_DEFERRED_TO_SIDECAR'
                ? '路由至内网 PSB 边车服务拆解或由设计师另存为 8-bit RGB PSD 后重跑。'
                : '经边车预处理统一转换为 8-bit sRGB 后再进入模板解析流水线。',
        });
    }
    else {
        appendLossRiskItem(counts, items, {
            code: 'PARSE_FAILURE',
            severity: 'HIGH',
            category: 'FORMAT',
            layerId: null,
            layerPath: null,
            layerName: null,
            visible: true,
            detail: `PSD 解析失败或像素区段不完整：${params.parseError ?? params.header.error ?? 'UNKNOWN_PARSE_ERROR'}`,
            recommendation: '拒绝建档；检查原文件是否截断损坏或用 Photoshop 重新保存。',
        });
    }
    const sweepStatus = params.status === 'SPECIAL_FORMAT' ? 'NOT_APPLICABLE_SPECIAL_FORMAT' : 'FAILED';
    const lossReport = {
        overallRiskLevel: 'BLOCKED',
        documentEffectsVisible: true,
        counts,
        totalItemCount: items.length,
        retainedItemCount: items.length,
        truncatedItemCount: 0,
        omittedBySeverity: { high: 0, medium: 0, low: 0, info: 0 },
        items,
        parseDiagnostics: [],
        bucketCOcrSweepStatus: sweepStatus,
        bucketCOcrFakeTextHits: [],
        bucketCOcrAllReviewHits: [],
    };
    const fontAudit = buildFontAuditReport(new Map());
    const bucketCOcrSweep = {
        adapterId: params.adapterId,
        mode: params.adapterMode,
        status: sweepStatus,
        ocrCoverageComplete: false,
        submittedUnitCount: 0,
        succeededUnitCount: 0,
        failedOrSkippedUnitCount: 0,
        missingUnitIds: [],
        protocolIssues: [],
        totalProtocolIssueCount: 0,
        omittedProtocolIssueCount: 0,
        candidateCount: 0,
        highPriorityCandidateCount: 0,
        fakeTextHitCount: 0,
        lowConfidenceReviewCount: 0,
        hits: [],
        lowConfidenceHits: [],
        allPendingReviewHits: [],
    };
    const admission = buildAdmission({
        status: params.status,
        specialFormatReason: params.specialFormatReason,
        parseError: params.parseError,
        rasterCoverage: params.rasterCoverage,
        ocrSweep: bucketCOcrSweep,
        fontAudit,
        lossReport,
        unresolvedSmartObjectCount: 0,
        unresolvedTextColorCount: 0,
        textTransformOrRunDegradedCount: 0,
        hasHardTextRunOrDegenerateError: false,
        orphanClippingCount: 0,
        visibilityUncertainCount: 0,
        hasParseDegraded: false,
    });
    const result = {
        schemaVersion: 'p02.v4',
        classificationStage: 'HEURISTIC_ANALYSIS_ONLY',
        inspectedAt: new Date().toISOString(),
        durationMs: Date.now() - params.startedAtMs,
        filePath: params.meta.filePath,
        relativePath: params.meta.relativePath ?? path.basename(params.meta.filePath),
        sampleRole: params.meta.sampleRole ?? null,
        fileSizeBytes: params.meta.fileSizeBytes,
        fileSizeMB: Number((params.meta.fileSizeBytes / (1024 * 1024)).toFixed(2)),
        sourceDigest: params.sourceDigest,
        digestKind: params.digestKind,
        status: params.status,
        specialFormatReason: params.specialFormatReason,
        parseError: params.parseError,
        difficulty: params.status === 'SPECIAL_FORMAT' ? 'SPECIAL_FORMAT' : 'PARSE_ERROR',
        header: params.header,
        admission,
        layerStats: createEmptyLayerStats(),
        layerGraph: [],
        buckets: {
            bucketA: [],
            excludedTextLayers: [],
            bucketB: [],
            bucketC: [],
        },
        ocrScanUnits: [],
        lossReport,
        fontAudit,
        bucketCOcrSweep,
    };
    result.semanticManifest = buildSemanticManifest(result, params.semantic);
    return result;
}
function makeVirtualCompositeRelation(canvasWidth, canvasHeight) {
    const fullBox = {
        left: 0,
        top: 0,
        right: canvasWidth,
        bottom: canvasHeight,
        width: canvasWidth,
        height: canvasHeight,
    };
    return {
        nodeId: 'DOCUMENT_COMPOSITE',
        isVirtualComposite: true,
        sourceLayerId: null,
        parentId: null,
        siblingIndex: 0,
        siblingOccurrence: 1,
        layerName: '(扁平化合成画面)',
        layerPath: '(DOCUMENT_COMPOSITE)',
        normalizedPathSegments: ['(DOCUMENT_COMPOSITE)'],
        nodeKind: 'LEAF',
        contentType: 'RASTER',
        sourceBBox: fullBox,
        canvasClippedBBox: fullBox,
        effectiveClippedBBox: fullBox,
        geometryFingerprint: `0,0,${canvasWidth}x${canvasHeight}`,
        clipBaseId: null,
        clipBaseKind: null,
        orphanClipping: false,
        clippedChildIds: [],
        visibility: {
            ownHidden: false,
            ancestorHidden: false,
            ownOpacity: 1,
            inheritedGroupOpacity: 1,
            effectiveOpacity: 1,
            fillOpacity: 1,
            ancestorFillOpacityZero: false,
            clipBaseHidden: false,
            clippedOutOfBase: false,
            status: 'VISIBLE',
        },
        masks: {
            userMask: null,
            realMask: null,
            vectorMask: null,
            ancestorHasActiveMaskOrEffect: false,
        },
        blendMode: 'normal',
        rawEffectsPresent: [],
        effectiveActiveEffects: [],
    };
}
/**
 * R5-002 & R6-001 & R7-002 & R8-001 & R8-002：基于精确自底向上 Porter-Duff source-over 核验非均匀合成画面的每一像素：
 * - 若整幅合成画面自身即为纯单色或全透明，则不可能隐藏烧死假字，直接返回 false；
 * - 否则，仅已送入 OCR 的不透明无蒙版层可走 solidCoveredBoxes 跳过，所有免扫纯色层（含白底/纯色空白文字/纯色矢量）与活字缓存均按真实 z 序参与 Porter-Duff 颜色+Alpha 合成；
 * - 任何已有图层贡献（accA > 0）却与合成像素颜色/Alpha 不一致的像素立刻返回 true，彻底杜绝纯黑/纯白缓存借剩余均匀色或纯白底层跳过棋盘扫描！
 */
function hasNonUniformUncoveredCompositePixels(compositeImg, canvasWidth, canvasHeight, solidCoveredBoxes, alphaCoveredEntries) {
    const data = compositeImg.data;
    const w = compositeImg.width;
    const h = compositeImg.height;
    if (w !== canvasWidth || h !== canvasHeight || data.byteLength < w * h * 4) {
        return true;
    }
    // 快速判定：若整幅合成画面本身即为纯单色或全透明，则绝不可能在合成图内藏匿任何烧死假字
    const totalPx = w * h;
    if (totalPx > 0) {
        const a0 = data[3] ?? 0;
        let compositeUniform = true;
        if (a0 === 0) {
            for (let i = 4; i < totalPx * 4; i += 4) {
                if ((data[i + 3] ?? 0) !== 0) {
                    compositeUniform = false;
                    break;
                }
            }
        }
        else if (a0 === 255) {
            const r0 = data[0] ?? 0;
            const g0 = data[1] ?? 0;
            const b0 = data[2] ?? 0;
            for (let i = 4; i < totalPx * 4; i += 4) {
                if ((data[i + 3] ?? 0) !== 255 ||
                    (data[i] ?? 0) !== r0 ||
                    (data[i + 1] ?? 0) !== g0 ||
                    (data[i + 2] ?? 0) !== b0) {
                    compositeUniform = false;
                    break;
                }
            }
        }
        else {
            compositeUniform = false;
        }
        if (compositeUniform)
            return false;
    }
    // R9-001 & R9-012：在整幅画面上同步维护两种全局背景假设，彻底杜绝混用透明底/不透明底并保证 100% 像素遍历顺序无关：
    // 1) transparentBackdropFeasible：所有像素一致满足「透明底 (0,0,0,0) 上做 Porter-Duff source-over」；
    // 2) opaqueBackdropFeasible：所有像素均为 a===255 且共同满足存在单一 8-bit 均匀不透明底色 (bgR,bgG,bgB)∈[bgMin..bgMax]^3！
    let transparentBackdropFeasible = true;
    let opaqueBackdropFeasible = true;
    let bgMinR = 0;
    let bgMaxR = 255;
    let bgMinG = 0;
    let bgMaxG = 255;
    let bgMinB = 0;
    let bgMaxB = 255;
    const narrowOpaqueChannelInterval = (curMin, curMax, obs, basePremul255, remA, tol) => {
        let lo = Math.max(curMin, Math.floor((obs - tol - 0.5 - basePremul255) / remA));
        let hi = Math.min(curMax, Math.ceil((obs + tol + 0.5 - basePremul255) / remA));
        while (lo <= hi && Math.abs(obs - Math.round(basePremul255 + lo * remA)) > tol)
            lo += 1;
        while (hi >= lo && Math.abs(obs - Math.round(basePremul255 + hi * remA)) > tol)
            hi -= 1;
        return [lo, hi];
    };
    const nonEmptyBoxes = solidCoveredBoxes.filter((b) => b.width > 0 && b.height > 0);
    const intervals = [];
    const activeAlphaEntries = [];
    for (let y = 0; y < canvasHeight; y += 1) {
        intervals.length = 0;
        for (const b of nonEmptyBoxes) {
            if (y >= b.top && y < b.bottom) {
                const l = Math.max(0, b.left);
                const r = Math.min(canvasWidth, b.right);
                if (r > l)
                    intervals.push([l, r]);
            }
        }
        if (intervals.length > 1) {
            intervals.sort((a, b) => a[0] - b[0]);
        }
        activeAlphaEntries.length = 0;
        for (const ent of alphaCoveredEntries) {
            if (y >= ent.clipRect.top && y < ent.clipRect.bottom) {
                activeAlphaEntries.push(ent);
            }
        }
        let curX = 0;
        const rowOff = y * w * 4;
        const scanGap = (startX, endX) => {
            for (let x = startX; x < endX; x += 1) {
                const idx = rowOff + x * 4;
                const r = data[idx] ?? 0;
                const g = data[idx + 1] ?? 0;
                const b = data[idx + 2] ?? 0;
                const a = data[idx + 3] ?? 0;
                let accA = 0;
                let accPr = 0;
                let accPg = 0;
                let accPb = 0;
                if (activeAlphaEntries.length > 0) {
                    // R7-002 & R8-001 & R8-002：按自底向上真实图层顺序精确计算多层 Porter-Duff source-over 合成结果 (accPr, accPg, accPb, accA)
                    for (const ent of activeAlphaEntries) {
                        if (x < ent.clipRect.left || x >= ent.clipRect.right)
                            continue;
                        if (ent.kind === 'SOLID') {
                            const sa = ent.opacityScale;
                            if (sa <= 0)
                                continue;
                            const inv = 1 - sa;
                            accPr = (ent.r / 255) * sa + accPr * inv;
                            accPg = (ent.g / 255) * sa + accPg * inv;
                            accPb = (ent.b / 255) * sa + accPb * inv;
                            accA = sa + accA * inv;
                            continue;
                        }
                        const lx = x - ent.sourceBBox.left;
                        const ly = y - ent.sourceBBox.top;
                        if (lx < 0 || lx >= ent.data.width || ly < 0 || ly >= ent.data.height)
                            continue;
                        const lOff = (ly * ent.data.width + lx) * 4;
                        const la = ent.data.data[lOff + 3] ?? 0;
                        if (la <= 0)
                            continue;
                        const sa = clamp((la / 255) * ent.opacityScale, 0, 1);
                        const sr = (ent.data.data[lOff] ?? 0) / 255;
                        const sg = (ent.data.data[lOff + 1] ?? 0) / 255;
                        const sb = (ent.data.data[lOff + 2] ?? 0) / 255;
                        const inv = 1 - sa;
                        accPr = sr * sa + accPr * inv;
                        accPg = sg * sa + accPg * inv;
                        accPb = sb * sa + accPb * inv;
                        accA = sa + accA * inv;
                    }
                }
                if (accA > 0) {
                    const expA = Math.round(accA * 255);
                    const expR = Math.round((accPr / accA) * 255);
                    const expG = Math.round((accPg / accA) * 255);
                    const expB = Math.round((accPb / accA) * 255);
                    const rgbTol = expA === 255 ? 2 : expA >= 200 ? 3 : expA >= 64 ? 6 : 10;
                    const opaqueBlendTol = 2;
                    if (transparentBackdropFeasible) {
                        const okTrans = Math.abs(a - expA) <= 3 &&
                            Math.abs(r - expR) <= rgbTol &&
                            Math.abs(g - expG) <= rgbTol &&
                            Math.abs(b - expB) <= rgbTol;
                        if (!okTrans)
                            transparentBackdropFeasible = false;
                    }
                    if (opaqueBackdropFeasible) {
                        if (a !== 255) {
                            opaqueBackdropFeasible = false;
                        }
                        else if (accA >= 0.99) {
                            if (Math.abs(r - expR) > rgbTol ||
                                Math.abs(g - expG) > rgbTol ||
                                Math.abs(b - expB) > rgbTol) {
                                opaqueBackdropFeasible = false;
                            }
                        }
                        else {
                            const remA = 1 - accA;
                            const [nrMin, nrMax] = narrowOpaqueChannelInterval(bgMinR, bgMaxR, r, accPr * 255, remA, opaqueBlendTol);
                            const [ngMin, ngMax] = narrowOpaqueChannelInterval(bgMinG, bgMaxG, g, accPg * 255, remA, opaqueBlendTol);
                            const [nbMin, nbMax] = narrowOpaqueChannelInterval(bgMinB, bgMaxB, b, accPb * 255, remA, opaqueBlendTol);
                            bgMinR = nrMin;
                            bgMaxR = nrMax;
                            bgMinG = ngMin;
                            bgMaxG = ngMax;
                            bgMinB = nbMin;
                            bgMaxB = nbMax;
                            if (bgMinR > bgMaxR || bgMinG > bgMaxG || bgMinB > bgMaxB) {
                                opaqueBackdropFeasible = false;
                            }
                        }
                    }
                }
                else {
                    if (transparentBackdropFeasible && a !== 0) {
                        transparentBackdropFeasible = false;
                    }
                    if (opaqueBackdropFeasible) {
                        if (a !== 255) {
                            opaqueBackdropFeasible = false;
                        }
                        else {
                            if (r > bgMinR)
                                bgMinR = r;
                            if (r < bgMaxR)
                                bgMaxR = r;
                            if (g > bgMinG)
                                bgMinG = g;
                            if (g < bgMaxG)
                                bgMaxG = g;
                            if (b > bgMinB)
                                bgMinB = b;
                            if (b < bgMaxB)
                                bgMaxB = b;
                            if (bgMinR > bgMaxR || bgMinG > bgMaxG || bgMinB > bgMaxB) {
                                opaqueBackdropFeasible = false;
                            }
                        }
                    }
                }
                if (!transparentBackdropFeasible && !opaqueBackdropFeasible) {
                    return true;
                }
            }
            return false;
        };
        for (const [l, r] of intervals) {
            if (l > curX) {
                if (scanGap(curX, l))
                    return true;
            }
            if (r > curX)
                curX = r;
        }
        if (curX < canvasWidth) {
            if (scanGap(curX, canvasWidth))
                return true;
        }
    }
    return false;
}
/**
 * R5-009 / R5-013 / R6-006 / R6-007 / R6-008 / R6-009 / R8-013 / R8-014：
 * 将原始 EngineData 逐区间审计结果（含有效多级 StyleSheet 继承字体、越界/循环父引用、空字体名、非法 RunLength 与不完整描述符）
 * 统一对齐回 resolvedRuns，保证 runs / primaryFont / fonts / missingFontRunCount 与原始审计及内嵌文档完全一致！
 */
function alignResolvedRunsWithRawAudit(runs, rawAudit, rawText) {
    // R6-008：描述符审计不完整或 EngineData 缺失损坏时，禁止将 ag-psd 回落字体当成已验证字体！
    if (rawAudit.descriptorAuditIncomplete || rawAudit.engineDataMissingOrCorrupt) {
        const invalidated = runs.map((run) => {
            const meaningful = stripInvisibleForVisibilityCheck(run.textSlice).length > 0;
            return {
                ...run,
                fontName: null,
                fontMissing: meaningful || run.textSlice.length > 0,
            };
        });
        const trailing = invalidated.some((r) => r.fontMissing) ? 0 : Math.max(1, rawAudit.invalidFontRunCount);
        return {
            alignedRuns: invalidated,
            trailingInvalidRunCount: trailing,
            overrideMissingFontCount: Math.max(1, rawAudit.invalidFontRunCount),
        };
    }
    const rawStyleRuns = rawAudit.rawStyleRuns;
    if (rawStyleRuns.length === 0) {
        // R9-019：原始 StyleRun 为空或全零长度时，禁止沿用 ag-psd 回落字体，并与内嵌文档统一计数！
        const invalidated = runs.map((run) => {
            const meaningful = stripInvisibleForVisibilityCheck(run.textSlice).length > 0;
            return {
                ...run,
                fontName: null,
                fontMissing: meaningful,
            };
        });
        const hasVisible = stripInvisibleForVisibilityCheck(rawText).length > 0;
        return {
            alignedRuns: invalidated,
            trailingInvalidRunCount: 0,
            overrideMissingFontCount: hasVisible ? Math.max(1, rawAudit.invalidFontRunCount) : rawAudit.invalidFontRunCount,
        };
    }
    // R6-009 & R8-013 & R8-014 & R9-019：RunLengthArray 含非法负值/非整数或数量不匹配导致偏移不可定位时，
    // 无论原始字体索引是否有效，均清除不可信的逐段回落归属（fontName=null），并与内嵌文档共享统一缺失计数！
    const allOffsetsReliable = !rawAudit.hasInvalidRunLength && rawStyleRuns.every((r) => r.offsetReliable);
    if (!allOffsetsReliable) {
        const invalidated = runs.map((run) => {
            const meaningful = stripInvisibleForVisibilityCheck(run.textSlice).length > 0;
            return {
                ...run,
                fontName: null,
                fontMissing: meaningful || run.textSlice.length > 0,
            };
        });
        const hasVisible = stripInvisibleForVisibilityCheck(rawText).length > 0;
        const unattributedMissing = rawAudit.invalidFontRunCount > 0
            ? rawAudit.invalidFontRunCount
            : rawAudit.declaredStyleFonts.length === 0 && hasVisible
                ? 1
                : 0;
        return {
            alignedRuns: invalidated,
            trailingInvalidRunCount: 0,
            overrideMissingFontCount: unattributedMissing,
        };
    }
    const cutPoints = new Set();
    const rawRanges = [];
    let trailingInvalidRunCount = 0;
    for (const rr of rawStyleRuns) {
        const s = Math.max(0, Math.min(rawText.length, rr.startUtf16));
        const e = Math.max(s, Math.min(rawText.length, rr.endUtf16));
        if (e > s) {
            rawRanges.push({ start: s, end: e, rawRun: rr });
            cutPoints.add(s);
            cutPoints.add(e);
        }
        else if (rr.isInvalidFontIndex) {
            trailingInvalidRunCount += 1;
        }
    }
    if (rawRanges.length === 0) {
        const invalidated = runs.map((run) => {
            const meaningful = stripInvisibleForVisibilityCheck(run.textSlice).length > 0;
            return {
                ...run,
                fontName: null,
                fontMissing: meaningful,
            };
        });
        return { alignedRuns: invalidated, trailingInvalidRunCount };
    }
    const alignedRuns = [];
    for (const run of runs) {
        const cuts = [...cutPoints]
            .filter((pt) => pt > run.startUtf16 && pt < run.endUtf16)
            .sort((a, b) => a - b);
        const bounds = [run.startUtf16, ...cuts, run.endUtf16];
        for (let i = 0; i < bounds.length - 1; i += 1) {
            const segStart = bounds[i];
            const segEnd = bounds[i + 1];
            if (segEnd <= segStart)
                continue;
            const matchingRaw = rawRanges.find((rr) => rr.start <= segStart && rr.end >= segEnd)?.rawRun;
            const segSlice = rawText.slice(segStart, segEnd);
            const hasVisibleChars = stripInvisibleForVisibilityCheck(segSlice).length > 0;
            if (!matchingRaw) {
                // R9-020：RunLengthArray 总和不足覆盖正文时的未覆盖尾段/空洞绝不沿用 ag-psd 推断回落字体，明确输出空归属并记缺失！
                alignedRuns.push({
                    ...run,
                    startUtf16: segStart,
                    endUtf16: segEnd,
                    textSlice: segSlice,
                    fontName: null,
                    fontMissing: hasVisibleChars,
                });
            }
            else if (matchingRaw.isInvalidFontIndex) {
                alignedRuns.push({
                    ...run,
                    startUtf16: segStart,
                    endUtf16: segEnd,
                    textSlice: segSlice,
                    fontName: null,
                    fontMissing: true,
                });
            }
            else if (matchingRaw.isEmptyFontName) {
                alignedRuns.push({
                    ...run,
                    startUtf16: segStart,
                    endUtf16: segEnd,
                    textSlice: segSlice,
                    fontName: null,
                    fontMissing: hasVisibleChars,
                });
            }
            else if (matchingRaw.resolvedFontName &&
                (matchingRaw.resolvedFontName !== 'AdobeInvisFont' || hasVisibleChars)) {
                // R7-006：可见正文区间无论直接声明还是父样式继承引用 AdobeInvisFont 均统一消费并进入未映射审核，仅忽略无可见正文的末尾 \r 占位！
                alignedRuns.push({
                    ...run,
                    startUtf16: segStart,
                    endUtf16: segEnd,
                    textSlice: segSlice,
                    fontName: matchingRaw.resolvedFontName,
                    fontMissing: false,
                });
            }
            else {
                alignedRuns.push({
                    ...run,
                    startUtf16: segStart,
                    endUtf16: segEnd,
                    textSlice: segSlice,
                    fontName: null,
                    fontMissing: hasVisibleChars,
                });
            }
        }
    }
    return { alignedRuns, trailingInvalidRunCount };
}
function analyzeParsedPsd(psd, header, sourceDigest, parseDiagnostics, rawEngineAudits, options) {
    const minBucketCArea = options.bucketCMinAreaPx ?? DEFAULT_BUCKET_C_MIN_AREA_PX;
    const inspectEmbedded = options.inspectEmbeddedSmartObjects ?? true;
    const canvasWidth = Math.max(1, psd.width || header.width);
    const canvasHeight = Math.max(1, psd.height || header.height);
    const documentEffectsVisible = psd.imageResources?.effectsVisible !== false;
    const layerStats = createEmptyLayerStats();
    const internalNodes = [];
    const nodeById = new Map();
    const childrenByParentId = new Map();
    const usedNodeIds = new Set();
    const bucketA = [];
    const excludedTextLayers = [];
    const bucketB = [];
    const bucketC = [];
    const ocrScanUnits = [];
    const lossCounts = createEmptyLossCounts();
    const allLossItems = [];
    const fontUsage = new Map();
    const unresolvedFontReferences = [];
    const missingFontLayerIds = [];
    const substitutedTextLayerIds = [];
    const pixelBudget = {
        remainingPixels: MAX_CUMULATIVE_DECODED_PIXELS,
        retainedCachePixels: 0,
    };
    let hasParseDegraded = false;
    let hasBinaryReadTruncation = false;
    let hasIncompleteRasterCoverage = false;
    let hasUnscannableUnresolvedSmartObject = false;
    const pushLossItem = (item) => {
        appendLossRiskItem(lossCounts, allLossItems, item);
    };
    // 解析诊断统一经 appendLossRiskItem 记账
    for (const diag of parseDiagnostics) {
        if (/unknown blend mode/i.test(diag)) {
            hasParseDegraded = true;
            pushLossItem({
                code: 'UNSUPPORTED_BLEND_MODE',
                severity: 'HIGH',
                category: 'BLEND_MODE',
                layerId: null,
                layerPath: null,
                layerName: null,
                visible: true,
                detail: `解析器捕获未知混合模式并被库回退为 normal（原始诊断：${diag}），禁止将其视为原稿无损事实。`,
                recommendation: '交由边车或 Photoshop 核对真实混合模式后再进入渲染流程。',
            });
        }
        else if (/invalid tokens in engine data/i.test(diag)) {
            // R9-014：底层解析器报告 EngineData 非法标记（如多余右括号 ')'）必须升级为高危结构错误并阻断自动放行！
            hasParseDegraded = true;
            pushLossItem({
                code: 'TEXT_STYLE_RUN_MALFORMED',
                severity: 'HIGH',
                category: 'TEXT_STYLE',
                layerId: null,
                layerPath: null,
                layerName: null,
                visible: true,
                detail: `底层解析器报告 EngineData 存在非法语法标记（${diag}），禁止视为完整文字样式结构。`,
                recommendation: '人工复核文档内文字层字体与样式并在 Photoshop 中重新保存。',
            });
        }
        else if (/reading bytes exceeding buffer length|rle data exceeds buffer length|invalid zip data|exceeded section limits|invalid length/i.test(diag)) {
            hasParseDegraded = true;
            hasBinaryReadTruncation = true;
            hasIncompleteRasterCoverage = true;
            pushLossItem({
                code: 'CHANNEL_DATA_CORRUPT',
                severity: 'HIGH',
                category: 'FORMAT',
                layerId: null,
                layerPath: null,
                layerName: null,
                visible: true,
                detail: `底层二进制解析捕获截断或畸形区段容错告警（${diag}），禁止授予纯色/透明豁免或判定无损。`,
                recommendation: '拒绝建档；检查原文件是否损坏截断或由 Photoshop 重新存储。',
            });
        }
        else {
            pushLossItem({
                code: 'PARSE_DIAGNOSTIC_WARNING',
                severity: 'INFO',
                category: 'FORMAT',
                layerId: null,
                layerPath: null,
                layerName: null,
                visible: true,
                detail: `ag-psd 解析诊断：${diag}`,
                recommendation: '如涉及关键视觉特性，请结合原稿视觉抽检确认。',
            });
        }
    }
    function recordFont(fontName, bucket) {
        const cleaned = fontName.trim();
        if (!cleaned)
            return;
        const prev = fontUsage.get(cleaned) ?? {
            visibleLayerCount: 0,
            hiddenLayerCount: 0,
            emptyPlaceholderLayerCount: 0,
            smartObjectNestedCount: 0,
        };
        if (bucket === 'visible')
            prev.visibleLayerCount += 1;
        else if (bucket === 'hidden')
            prev.hiddenLayerCount += 1;
        else if (bucket === 'empty')
            prev.emptyPlaceholderLayerCount = (prev.emptyPlaceholderLayerCount ?? 0) + 1;
        else
            prev.smartObjectNestedCount = (prev.smartObjectNestedCount ?? 0) + 1;
        fontUsage.set(cleaned, prev);
    }
    // ==================== Pass 1: 统一图层关系图（O(N) 延迟调整层作用域、高精度透明度、规模/深度保护） ====================
    let layerBudgetExceeded = false;
    function buildGraph(children, parentId, parentBlendMode, ancestorHidden, inheritedRawGroupOpacity, ancestorFillOpacityZero, ancestorHasActiveMaskOrEffect, ancestorMaskPixelStatus, ancestorClipRect, pathSegments, depth) {
        if (!children || children.length === 0)
            return emptyBBox();
        if (depth > MAX_GROUP_DEPTH) {
            layerBudgetExceeded = true;
            hasParseDegraded = true;
            hasIncompleteRasterCoverage = true;
            return emptyBBox();
        }
        const nameCounter = new Map();
        let currentClipBaseNode = null;
        const visibleDescendantBoxes = [];
        const siblingsList = [];
        childrenByParentId.set(parentId, siblingsList);
        for (let i = 0; i < children.length; i += 1) {
            if (layerStats.totalLayers >= MAX_TOTAL_LAYERS) {
                layerBudgetExceeded = true;
                hasParseDegraded = true;
                hasIncompleteRasterCoverage = true;
                break;
            }
            const layer = children[i];
            if (!layer)
                continue;
            layerStats.totalLayers += 1;
            const isGroup = Boolean(layer.children);
            if (isGroup)
                layerStats.groupCount += 1;
            const rawName = (layer.name ?? '').trim() || `(unnamed-${i})`;
            const siblingOccurrence = (nameCounter.get(rawName) ?? 0) + 1;
            nameCounter.set(rawName, siblingOccurrence);
            const normalizedPathSegments = [...pathSegments, rawName];
            const layerPath = normalizedPathSegments.join('/');
            const sourceLayerId = typeof layer.id === 'number' ? layer.id : null;
            const nodeId = computeStableNodeId(sourceLayerId, normalizedPathSegments, siblingOccurrence, usedNodeIds);
            const sourceBBox = getSourceBBox(layer);
            const canvasClippedBBox = clipBBoxToCanvas(sourceBBox, canvasWidth, canvasHeight);
            const geometryFingerprint = `${sourceBBox.left},${sourceBBox.top},${sourceBBox.width}x${sourceBBox.height}`;
            // R2-014 & §8.2：内部与对外事实字段均保留原始双精度浮点数（仅在 HTML 展示层格式化）
            const ownHidden = Boolean(layer.hidden);
            const rawOwnOpacity = clamp(layer.opacity ?? 1, 0, 1);
            const rawFillOpacity = clamp(layer.fillOpacity ?? 1, 0, 1);
            const rawEffectiveOpacity = inheritedRawGroupOpacity * rawOwnOpacity;
            const isClippingChild = Boolean(layer.clipping);
            const { rawPresent: rawEffectsPresent, effectiveActive: effectiveActiveEffects } = extractEffects(layer.effects, documentEffectsVisible);
            const clipBaseNode = isClippingChild ? currentClipBaseNode : null;
            const orphanClipping = isClippingChild && clipBaseNode === null;
            const clipBaseId = clipBaseNode ? clipBaseNode.relation.nodeId : null;
            const clipBaseKind = clipBaseNode ? clipBaseNode.relation.nodeKind : null;
            const clipBaseHidden = Boolean(clipBaseNode &&
                clipBaseNode.relation.visibility.status !== 'VISIBLE' &&
                clipBaseNode.relation.visibility.status !== 'VISIBILITY_UNCERTAIN');
            const hasVectorFillOrStroke = Boolean(layer.vectorFill || layer.vectorStroke);
            const contentType = isGroup
                ? 'GROUP'
                : layer.text
                    ? 'TEXT'
                    : layer.placedLayer
                        ? 'SMART_OBJECT'
                        : layer.adjustment
                            ? 'ADJUSTMENT'
                            : hasVectorFillOrStroke
                                ? 'VECTOR_FILL_STROKE'
                                : 'RASTER';
            let geometricCanvasBox = canvasClippedBBox;
            // 仅对无像素边界的 Photoshop SoCo/纯色填充层（sourceBBox 为 0×0）按蒙版或全画布展开；已具真实非空 sourceBBox 且落在画布外的矢量保持 0×0！
            if (contentType === 'VECTOR_FILL_STROKE' &&
                (sourceBBox.width <= 0 || sourceBBox.height <= 0)) {
                const umBox = layer.mask && !layer.mask.disabled ? makeMaskBBox(layer.mask) : null;
                if (umBox && umBox.width > 0 && umBox.height > 0 && (layer.mask?.defaultColor ?? 255) === 0) {
                    geometricCanvasBox = clipBBoxToCanvas(umBox, canvasWidth, canvasHeight);
                }
                else if (layer.vectorFill) {
                    geometricCanvasBox = {
                        left: 0,
                        top: 0,
                        right: canvasWidth,
                        bottom: canvasHeight,
                        width: canvasWidth,
                        height: canvasHeight,
                    };
                }
            }
            const ownHasUncachedText = contentType === 'TEXT' &&
                !ownHidden &&
                !ancestorHidden &&
                rawEffectiveOpacity > 0 &&
                stripInvisibleForVisibilityCheck(layer.text?.text ?? '').length > 0 &&
                (sourceBBox.width <= 0 || sourceBBox.height <= 0);
            let effectiveClippedBBox = ancestorClipRect !== null && !isGroup
                ? intersectBBox(geometricCanvasBox, ancestorClipRect)
                : geometricCanvasBox;
            let clippedOutOfBase = false;
            if (ancestorClipRect !== null && !isGroup && contentType !== 'ADJUSTMENT') {
                if (geometricCanvasBox.width > 0 &&
                    geometricCanvasBox.height > 0 &&
                    (effectiveClippedBBox.width <= 0 || effectiveClippedBBox.height <= 0)) {
                    clippedOutOfBase = true;
                }
            }
            if (clipBaseNode && !isGroup && contentType !== 'ADJUSTMENT') {
                const baseRel = clipBaseNode.relation;
                // R5-004：只要剪切基底含无缓存活字几何（包括混合组内同时有 0×0 活字和 1×1 像素），其已知框仅是下界而非上界，严禁按已知子集误排除剪切子层！
                const baseIsUncachedTextBase = clipBaseNode.hasUncachedTextGeometry;
                const baseHasKnownGeometry = !baseIsUncachedTextBase &&
                    baseRel.contentType !== 'ADJUSTMENT' &&
                    (baseRel.nodeKind === 'GROUP' ||
                        baseRel.contentType === 'RASTER' ||
                        baseRel.contentType === 'VECTOR_FILL_STROKE' ||
                        baseRel.contentType === 'SMART_OBJECT' ||
                        baseRel.contentType === 'TEXT');
                if (baseHasKnownGeometry) {
                    effectiveClippedBBox = intersectBBox(effectiveClippedBBox, baseRel.effectiveClippedBBox);
                    if ((geometricCanvasBox.width > 0 &&
                        geometricCanvasBox.height > 0 &&
                        (effectiveClippedBBox.width <= 0 || effectiveClippedBBox.height <= 0)) ||
                        baseRel.effectiveClippedBBox.width <= 0 ||
                        baseRel.effectiveClippedBBox.height <= 0) {
                        clippedOutOfBase = true;
                    }
                }
            }
            let visibilityStatus;
            if (ownHidden) {
                visibilityStatus = 'HIDDEN_OWN';
            }
            else if (ancestorHidden) {
                visibilityStatus = 'HIDDEN_BY_ANCESTOR';
            }
            else if (rawEffectiveOpacity <= 0) {
                visibilityStatus = 'ZERO_OPACITY';
            }
            else if (clipBaseHidden) {
                visibilityStatus = 'CLIP_BASE_HIDDEN';
            }
            else if (clippedOutOfBase) {
                visibilityStatus = 'CLIPPED_OUT_OF_BASE';
            }
            else if (ancestorFillOpacityZero) {
                visibilityStatus = 'VISIBILITY_UNCERTAIN';
            }
            else if (rawFillOpacity <= 0) {
                visibilityStatus = effectiveActiveEffects.length > 0 || isGroup ? 'VISIBILITY_UNCERTAIN' : 'ZERO_OPACITY';
            }
            else {
                visibilityStatus = 'VISIBLE';
            }
            const visibility = {
                ownHidden,
                ancestorHidden,
                ownOpacity: rawOwnOpacity,
                inheritedGroupOpacity: inheritedRawGroupOpacity,
                effectiveOpacity: rawEffectiveOpacity,
                fillOpacity: rawFillOpacity,
                ancestorFillOpacityZero,
                clipBaseHidden,
                clippedOutOfBase,
                status: visibilityStatus,
            };
            // R3-005：空路径 vectorMask.paths=[] 不构成有效矢量轮廓！
            const validVectorPaths = hasValidVectorMaskPaths(layer);
            const userOrphanDerived = Boolean(layer.mask && !layer.mask.disabled && layer.mask.fromVectorData && !validVectorPaths);
            const realOrphanDerived = Boolean(layer.realMask && !layer.realMask.disabled && layer.realMask.fromVectorData && !validVectorPaths);
            const shouldVerifyMasks = visibilityStatus === 'VISIBLE' || visibilityStatus === 'VISIBILITY_UNCERTAIN';
            const userMaskCheck = shouldVerifyMasks && layer.mask && !layer.mask.disabled && (!layer.mask.fromVectorData || userOrphanDerived)
                ? tryVerifyMaskNonUniform(layer, 'user', pixelBudget)
                : null;
            const userMask = layer.mask
                ? {
                    present: true,
                    enabled: !layer.mask.disabled,
                    fromVectorData: Boolean(layer.mask.fromVectorData),
                    orphanDerivedMask: userOrphanDerived,
                    defaultColor: layer.mask.defaultColor ?? null,
                    density: layer.mask.userMaskDensity ?? null,
                    feather: layer.mask.userMaskFeather ?? null,
                    bbox: makeMaskBBox(layer.mask),
                    pixelVerificationStatus: userMaskCheck ? userMaskCheck.status : null,
                    pixelVerifiedNonUniform: userMaskCheck ? userMaskCheck.nonUniform : null,
                }
                : null;
            const realMaskCheck = shouldVerifyMasks &&
                layer.realMask &&
                !layer.realMask.disabled &&
                (!layer.realMask.fromVectorData || realOrphanDerived)
                ? tryVerifyMaskNonUniform(layer, 'real', pixelBudget)
                : null;
            const realMask = layer.realMask
                ? {
                    present: true,
                    enabled: !layer.realMask.disabled,
                    fromVectorData: Boolean(layer.realMask.fromVectorData),
                    orphanDerivedMask: realOrphanDerived,
                    defaultColor: layer.realMask.defaultColor ?? null,
                    density: layer.realMask.userMaskDensity ?? layer.mask?.userMaskDensity ?? null,
                    feather: layer.realMask.userMaskFeather ?? layer.mask?.userMaskFeather ?? null,
                    bbox: makeMaskBBox(layer.realMask),
                    pixelVerificationStatus: realMaskCheck ? realMaskCheck.status : null,
                    pixelVerifiedNonUniform: realMaskCheck ? realMaskCheck.nonUniform : null,
                }
                : null;
            const vectorMask = layer.vectorMask
                ? {
                    present: true,
                    enabled: !layer.vectorMask.disable && validVectorPaths,
                    hasValidPaths: validVectorPaths,
                    invert: Boolean(layer.vectorMask.invert),
                    isShapeOwnOutline: hasVectorFillOrStroke,
                }
                : null;
            const masks = {
                userMask,
                realMask,
                vectorMask,
                ancestorHasActiveMaskOrEffect,
            };
            const blendMode = layer.blendMode ?? 'normal';
            const relation = {
                nodeId,
                sourceLayerId,
                parentId,
                siblingIndex: i,
                siblingOccurrence,
                layerName: rawName,
                layerPath,
                normalizedPathSegments,
                nodeKind: isGroup ? 'GROUP' : 'LEAF',
                contentType,
                sourceBBox,
                canvasClippedBBox,
                effectiveClippedBBox,
                geometryFingerprint,
                clipBaseId,
                clipBaseKind,
                orphanClipping,
                clippedChildIds: [],
                visibility,
                masks,
                blendMode,
                rawEffectsPresent,
                effectiveActiveEffects,
            };
            const internalNode = {
                relation,
                layer,
                parentBlendMode,
                ancestorMaskPixelStatus,
                hasVisualClippedChildren: false,
                hasUncachedTextGeometry: ownHasUncachedText,
                userMaskImageData: userMaskCheck?.imageData,
                realMaskImageData: realMaskCheck?.imageData,
            };
            internalNodes.push(internalNode);
            nodeById.set(nodeId, internalNode);
            siblingsList.push(internalNode);
            if (!isClippingChild) {
                currentClipBaseNode = internalNode;
            }
            else if (clipBaseNode) {
                clipBaseNode.relation.clippedChildIds.push(nodeId);
                if (contentType !== 'ADJUSTMENT' &&
                    (visibilityStatus === 'VISIBLE' || visibilityStatus === 'VISIBILITY_UNCERTAIN')) {
                    clipBaseNode.hasVisualClippedChildren = true;
                }
            }
            if (isGroup && layer.children) {
                const nextAncestorHidden = ancestorHidden || ownHidden || clipBaseHidden;
                const nextAncestorFillZero = ancestorFillOpacityZero || rawFillOpacity <= 0;
                const groupHasUserMaskShaping = Boolean(userMask &&
                    userMask.enabled &&
                    (!userMask.fromVectorData || userMask.orphanDerivedMask) &&
                    userMask.pixelVerifiedNonUniform !== false);
                const groupHasRealMaskShaping = Boolean(realMask &&
                    realMask.enabled &&
                    (!realMask.fromVectorData || realMask.orphanDerivedMask) &&
                    realMask.pixelVerifiedNonUniform !== false);
                const groupHasActiveMaskOrEffect = groupHasUserMaskShaping ||
                    groupHasRealMaskShaping ||
                    Boolean(vectorMask?.enabled) ||
                    effectiveActiveEffects.length > 0 ||
                    (blendMode !== 'normal' && blendMode !== 'pass through');
                const nextMaskPixelStatus = worstPixelStatus(ancestorMaskPixelStatus, userMask?.pixelVerificationStatus, realMask?.pixelVerificationStatus);
                let nextClipRect = ancestorClipRect;
                if (clipBaseNode &&
                    clipBaseNode.relation.contentType !== 'ADJUSTMENT' &&
                    !clipBaseNode.hasUncachedTextGeometry) {
                    const baseRect = clipBaseNode.relation.effectiveClippedBBox;
                    nextClipRect = nextClipRect ? intersectBBox(nextClipRect, baseRect) : baseRect;
                }
                const childUnion = buildGraph(layer.children, nodeId, blendMode, nextAncestorHidden, rawEffectiveOpacity, nextAncestorFillZero, ancestorHasActiveMaskOrEffect || groupHasActiveMaskOrEffect, nextMaskPixelStatus, nextClipRect, normalizedPathSegments, depth + 1);
                const groupChildren = childrenByParentId.get(nodeId) ?? [];
                if (groupChildren.some((c) => c.hasUncachedTextGeometry)) {
                    internalNode.hasUncachedTextGeometry = true;
                }
                const finalGroupBox = nextClipRect !== null && childUnion.width > 0 && childUnion.height > 0
                    ? intersectBBox(childUnion, nextClipRect)
                    : childUnion;
                relation.effectiveClippedBBox = finalGroupBox;
                // R3-016：若剪切组在基底范围内有效交集面积为 0（且不含无像素边界的可见活字），组自身也必须标为 CLIPPED_OUT_OF_BASE
                if ((clipBaseId !== null || ancestorClipRect !== null) &&
                    !internalNode.hasUncachedTextGeometry &&
                    (relation.visibility.status === 'VISIBLE' || relation.visibility.status === 'VISIBILITY_UNCERTAIN') &&
                    (finalGroupBox.width <= 0 || finalGroupBox.height <= 0)) {
                    relation.visibility.clippedOutOfBase = true;
                    relation.visibility.status = 'CLIPPED_OUT_OF_BASE';
                }
                if ((relation.visibility.status === 'VISIBLE' || relation.visibility.status === 'VISIBILITY_UNCERTAIN') &&
                    finalGroupBox.width > 0 &&
                    finalGroupBox.height > 0) {
                    visibleDescendantBoxes.push(finalGroupBox);
                }
            }
            else if ((visibilityStatus === 'VISIBLE' || visibilityStatus === 'VISIBILITY_UNCERTAIN') &&
                contentType !== 'ADJUSTMENT' &&
                effectiveClippedBBox.width > 0 &&
                effectiveClippedBBox.height > 0) {
                visibleDescendantBoxes.push(effectiveClippedBBox);
            }
        }
        return unionNonEmptyBBoxes(visibleDescendantBoxes);
    }
    buildGraph(psd.children, null, null, false, 1, false, false, 'VERIFIED', null, [], 0);
    if (layerBudgetExceeded) {
        pushLossItem({
            code: 'PARSE_DIAGNOSTIC_WARNING',
            severity: 'HIGH',
            category: 'FORMAT',
            layerId: null,
            layerPath: null,
            layerName: null,
            visible: true,
            detail: `PSD 图层数超过上限 ${MAX_TOTAL_LAYERS} 或嵌套深度超过 ${MAX_GROUP_DEPTH}，已截断遍历并阻断自动放行。`,
            recommendation: '精简原稿图层结构或交由边车拆分处理。',
        });
    }
    /** R3-022：按需延迟计算调整层作用域节点（仅在存在调整层时遍历，非调整层零数组复制开销！） */
    function computeAdjustmentAffectedNodeIds(adjNode) {
        const rel = adjNode.relation;
        if (rel.clipBaseId !== null) {
            return { scope: 'CLIPPED_BASE', affectedNodeIds: [rel.clipBaseId] };
        }
        const collectLowerSiblings = (parentId, beforeSiblingIdx) => {
            const sibs = childrenByParentId.get(parentId) ?? [];
            const out = [];
            for (let i = 0; i < beforeSiblingIdx && i < sibs.length; i += 1) {
                const s = sibs[i];
                if (s)
                    out.push(s.relation.nodeId);
            }
            return out;
        };
        if (rel.parentId === null) {
            return { scope: 'DOCUMENT_STACK', affectedNodeIds: collectLowerSiblings(null, rel.siblingIndex) };
        }
        if (adjNode.parentBlendMode && adjNode.parentBlendMode !== 'pass through') {
            return { scope: 'ISOLATED_GROUP', affectedNodeIds: collectLowerSiblings(rel.parentId, rel.siblingIndex) };
        }
        // PASS_THROUGH_STACK：沿穿透组祖先链向上收集下方兄弟节点，遇隔离组或剪切约束终止（R2-016）
        const chainChunks = [collectLowerSiblings(rel.parentId, rel.siblingIndex)];
        let curParentId = rel.parentId;
        while (curParentId !== null) {
            const parentNode = nodeById.get(curParentId);
            if (!parentNode)
                break;
            if (parentNode.relation.blendMode !== 'pass through')
                break;
            if (parentNode.relation.clipBaseId !== null) {
                chainChunks.unshift([parentNode.relation.clipBaseId]);
                break;
            }
            chainChunks.unshift(collectLowerSiblings(parentNode.relation.parentId, parentNode.relation.siblingIndex));
            curParentId = parentNode.relation.parentId;
        }
        return { scope: 'PASS_THROUGH_STACK', affectedNodeIds: chainChunks.flat() };
    }
    // ==================== 统一合成画面完整性预检验（R3-002 / R3-020 / R4 / R5-001：无条件检查合成区段缺失、头部非法与大画布超预算未验证！） ====================
    const compPixels = canvasWidth * canvasHeight;
    let compositeHeaderInvalidReason = null;
    let compositeIntegrityChecked = false;
    let compositeIntegrityValid = false;
    let compositeIntegrityReason = null;
    let compositeOverBudget = false;
    let compositeBudgetLossRecorded = false;
    let cachedCompositeImg = null;
    function visualCandidates() {
        const img = cachedCompositeImg ?? psd.imageData;
        return extractVisualCutCandidates(img?.data, canvasWidth, canvasHeight);
    }
    const headRes = checkCompositeCompressionHeader(psd, {
        width: canvasWidth,
        height: canvasHeight,
        channels: header.channels,
        bitsPerChannel: header.bitsPerChannel,
    });
    if (!headRes.valid) {
        compositeHeaderInvalidReason = headRes.reason ?? 'INVALID_COMPOSITE_HEADER';
    }
    else if (compPixels > MAX_PIXEL_VERIFY_PIXELS || compPixels > pixelBudget.remainingPixels) {
        compositeOverBudget = true;
    }
    else {
        compositeIntegrityChecked = true;
        const intRes = validateRawCompositeIntegrity(psd, canvasWidth, canvasHeight, header.channels, header.bitsPerChannel, { maxInflateBudgetBytes: Math.min(MAX_PIXEL_VERIFY_PIXELS, pixelBudget.remainingPixels) * 4 });
        compositeIntegrityValid = intRes.valid;
        compositeIntegrityReason = intRes.reason;
    }
    function ensureDecodedCompositeImage() {
        if (cachedCompositeImg) {
            return { status: 'DECODED', img: cachedCompositeImg };
        }
        const rawComp = psd.rawCompositeData;
        if (!rawComp || rawComp.byteLength < 2) {
            return { status: 'MISSING' };
        }
        if (compositeHeaderInvalidReason) {
            return { status: 'CORRUPT', reason: `CORRUPT_OR_TRUNCATED_COMPOSITE_DATA:${compositeHeaderInvalidReason}` };
        }
        if (compositeIntegrityChecked && !compositeIntegrityValid) {
            return {
                status: 'CORRUPT',
                reason: `CORRUPT_OR_TRUNCATED_COMPOSITE_DATA:${compositeIntegrityReason ?? 'UNKNOWN'}`,
            };
        }
        if (compositeOverBudget || compPixels > MAX_PIXEL_VERIFY_PIXELS || compPixels > pixelBudget.remainingPixels) {
            compositeOverBudget = true;
            return { status: 'OVER_BUDGET' };
        }
        // 严格在解码前一次性扣减预算
        pixelBudget.remainingPixels = Math.max(0, pixelBudget.remainingPixels - compPixels);
        let img;
        try {
            ensurePureImageDataRuntime();
            img = getCompositeImageData(psd);
        }
        catch {
            img = undefined;
        }
        const expectedBytes = canvasWidth * canvasHeight * 4;
        if (!img ||
            img.width !== canvasWidth ||
            img.height !== canvasHeight ||
            img.data.byteLength < expectedBytes) {
            return { status: 'CORRUPT', reason: 'INVALID_OR_UNDECODABLE_COMPOSITE_IMAGE_DATA' };
        }
        cachedCompositeImg = img;
        return { status: 'DECODED', img };
    }
    // 辅助函数：校验并构建扁平化合成图覆盖（共用路径，供 0 叶子层及全空/全隐藏/占位层回退调用）
    function inspectCompositeFallback(requireCompositeValidOrUnreadable) {
        const rawComp = psd.rawCompositeData;
        if (!rawComp || rawComp.byteLength < 2) {
            return {
                rasterCoverage: requireCompositeValidOrUnreadable ? 'UNREADABLE' : 'PARTIAL',
                parseError: requireCompositeValidOrUnreadable ? 'TRUNCATED_OR_MISSING_COMPOSITE_IMAGE_DATA' : null,
                addedUnit: false,
            };
        }
        const fullBox = {
            left: 0,
            top: 0,
            right: canvasWidth,
            bottom: canvasHeight,
            width: canvasWidth,
            height: canvasHeight,
        };
        const ensureVirtualCompositeNode = () => {
            if (!nodeById.has('DOCUMENT_COMPOSITE')) {
                const virtualRel = makeVirtualCompositeRelation(canvasWidth, canvasHeight);
                const vn = {
                    relation: virtualRel,
                    layer: {},
                    parentBlendMode: null,
                    ancestorMaskPixelStatus: 'VERIFIED',
                    hasVisualClippedChildren: false,
                    hasUncachedTextGeometry: false,
                };
                internalNodes.push(vn);
                nodeById.set('DOCUMENT_COMPOSITE', vn);
            }
        };
        const decoded = ensureDecodedCompositeImage();
        if (decoded.status === 'MISSING') {
            return {
                rasterCoverage: requireCompositeValidOrUnreadable ? 'UNREADABLE' : 'PARTIAL',
                parseError: requireCompositeValidOrUnreadable ? 'TRUNCATED_OR_MISSING_COMPOSITE_IMAGE_DATA' : null,
                addedUnit: false,
            };
        }
        if (decoded.status === 'CORRUPT') {
            return {
                rasterCoverage: 'UNREADABLE',
                parseError: decoded.reason,
                addedUnit: false,
            };
        }
        if (decoded.status === 'OVER_BUDGET') {
            ensureVirtualCompositeNode();
            const rawCompDigest = crypto.createHash('sha256').update(rawComp).digest('hex');
            const unitId = makeStableUnitId(sourceDigest, 'DOCUMENT_COMPOSITE', 'COMPOSITE_DOCUMENT');
            if (!ocrScanUnits.some((u) => u.unitId === unitId)) {
                bucketC.push({
                    unitId,
                    layerId: 'DOCUMENT_COMPOSITE',
                    sourceLayerId: null,
                    layerPath: '(DOCUMENT_COMPOSITE)',
                    layerName: '(扁平化合成画面)',
                    unitKind: 'COMPOSITE_DOCUMENT',
                    renderRole: 'STATIC',
                    retention: 'KEEP',
                    ocrDisposition: 'INCLUDE_IN_MERGED_SCREEN',
                    pixelVerificationStatus: 'SKIPPED_PIXEL_BUDGET',
                    sourceBBox: fullBox,
                    bbox: fullBox,
                    width: canvasWidth,
                    height: canvasHeight,
                    visibleAreaPx: compPixels,
                    areaPx: compPixels,
                    canvasWidthRatio: 1,
                    priority: 'HIGH',
                    reasons: ['DOCUMENT_COMPOSITE_ONLY', 'PIXEL_VERIFICATION_UNCONFIRMED'],
                    overlappingLiveTextCount: 0,
                    bboxOverlapCount: 0,
                    alphaOverlapCount: null,
                    visibleTextCoverageRatio: 0,
                    clipping: false,
                    clipBaseLayerId: null,
                    hasActiveEffects: false,
                    hasRasterMask: false,
                    hasRealMask: false,
                    hasVectorMask: false,
                    pixelDigest: rawCompDigest,
                    requiresOcrSweep: true,
                });
                ocrScanUnits.push({
                    unitId,
                    sectionId: computeProvisionalBandId(fullBox),
                    sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                    unitKind: 'COMPOSITE_DOCUMENT',
                    pixelVerificationStatus: 'SKIPPED_PIXEL_BUDGET',
                    sourceDigest,
                    pixelDigest: rawCompDigest,
                    contributorNodeIds: ['DOCUMENT_COMPOSITE'],
                    contributorLayerPaths: ['(DOCUMENT_COMPOSITE)'],
                    canvasRect: fullBox,
                    pixelToCanvas: [1, 0, 0, 1, 0, 0],
                    priority: 'HIGH',
                    renderRecipeVersion: 'p02.v4',
                });
                if (!compositeBudgetLossRecorded) {
                    compositeBudgetLossRecorded = true;
                    pushLossItem({
                        code: 'PIXEL_BUDGET_SKIPPED',
                        severity: 'MEDIUM',
                        category: 'FORMAT',
                        layerId: 'DOCUMENT_COMPOSITE',
                        layerPath: '(DOCUMENT_COMPOSITE)',
                        layerName: '(扁平化合成画面)',
                        visible: true,
                        detail: `合成画面尺寸 ${canvasWidth}×${canvasHeight} 超出本地像素验证上限，已跳过解压并强制纳入 OCR 扫描且将覆盖标为 PARTIAL。`,
                        recommendation: '交由边车分页解码或云端 OCR 实测验证。',
                    });
                }
            }
            return { rasterCoverage: 'PARTIAL', parseError: null, addedUnit: true };
        }
        const compStats = inspectPixelDataInCanvas(decoded.img, fullBox, fullBox, null);
        if (!compStats.isFullyTransparent && !compStats.isUniformSolidColor) {
            ensureVirtualCompositeNode();
            const unitId = makeStableUnitId(sourceDigest, 'DOCUMENT_COMPOSITE', 'COMPOSITE_DOCUMENT');
            if (!ocrScanUnits.some((u) => u.unitId === unitId)) {
                // R6-012：不提前写入 ZERO_LIVE_TEXT_IN_BAND，统一在 Pass 3 完成重叠统计后决定（0 叶子层分支提前返回时按需补充）
                bucketC.push({
                    unitId,
                    layerId: 'DOCUMENT_COMPOSITE',
                    sourceLayerId: null,
                    layerPath: '(DOCUMENT_COMPOSITE)',
                    layerName: '(扁平化合成画面)',
                    unitKind: 'COMPOSITE_DOCUMENT',
                    renderRole: 'STATIC',
                    retention: 'KEEP',
                    ocrDisposition: 'INCLUDE_IN_MERGED_SCREEN',
                    pixelVerificationStatus: 'VERIFIED',
                    sourceBBox: fullBox,
                    bbox: fullBox,
                    width: canvasWidth,
                    height: canvasHeight,
                    visibleAreaPx: compPixels,
                    areaPx: compPixels,
                    canvasWidthRatio: 1,
                    priority: 'HIGH',
                    reasons: ['DOCUMENT_COMPOSITE_ONLY', 'FLATTENED_CANVAS_DEAD_IMAGE'],
                    overlappingLiveTextCount: 0,
                    bboxOverlapCount: 0,
                    alphaOverlapCount: null,
                    visibleTextCoverageRatio: 0,
                    clipping: false,
                    clipBaseLayerId: null,
                    hasActiveEffects: false,
                    hasRasterMask: false,
                    hasRealMask: false,
                    hasVectorMask: false,
                    pixelDigest: compStats.pixelDigest,
                    requiresOcrSweep: true,
                });
                ocrScanUnits.push({
                    unitId,
                    sectionId: computeProvisionalBandId(fullBox),
                    sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                    unitKind: 'COMPOSITE_DOCUMENT',
                    pixelVerificationStatus: 'VERIFIED',
                    sourceDigest,
                    pixelDigest: compStats.pixelDigest,
                    contributorNodeIds: ['DOCUMENT_COMPOSITE'],
                    contributorLayerPaths: ['(DOCUMENT_COMPOSITE)'],
                    canvasRect: fullBox,
                    pixelToCanvas: [1, 0, 0, 1, 0, 0],
                    priority: 'HIGH',
                    renderRecipeVersion: 'p02.v4',
                });
            }
            return { rasterCoverage: 'COMPOSITE_ONLY', parseError: null, addedUnit: true };
        }
        return { rasterCoverage: 'COMPOSITE_ONLY', parseError: null, addedUnit: false };
    }
    // ==================== R6-014 / R7-004 / R7-005 / R8-004 / R9-004 / R9-005 / R9-006 / R9-007 / R9-008 / R9-028 ====================
    // 在任何早退分支（含零叶子层！）前预先绑定并消费：原始 TySh 审计、损坏额外信息块、非法 clipping 枚举、反向矩形、组级互斥描述符及重复 linkedFiles！
    let textTransformOrRunDegradedCount = 0;
    let hasHardTextRunOrDegenerateError = parseDiagnostics.some((d) => /invalid tokens in engine data/i.test(d));
    if (hasHardTextRunOrDegenerateError) {
        textTransformOrRunDegradedCount += 1;
    }
    const rawAuditBinding = bindRawEngineAuditsToLayers(psd.children, rawEngineAudits);
    const rawAuditByLayer = rawAuditBinding.byLayer;
    if (rawEngineAudits.corruptExtraInfoLayers.length > 0) {
        // R9-006：存在无法消费的非零图层额外信息块（如 8BIXTySh 损坏签名或截断块），严禁静默降级为纯色栅格！
        hasParseDegraded = true;
        hasBinaryReadTruncation = true;
        hasIncompleteRasterCoverage = true;
        hasHardTextRunOrDegenerateError = true;
        textTransformOrRunDegradedCount += rawEngineAudits.corruptExtraInfoLayers.length;
        for (const ce of rawEngineAudits.corruptExtraInfoLayers) {
            pushLossItem({
                code: 'CHANNEL_DATA_CORRUPT',
                severity: 'HIGH',
                category: 'FORMAT',
                layerId: null,
                layerPath: null,
                layerName: null,
                visible: true,
                detail: `原始图层记录（layerIndex=${ce.layerIndex}）的额外信息区段存在损坏签名或截断块（${ce.reason}），禁止移除潜在文字/字体风险或授予纯色豁免。`,
                recommendation: '拒绝建档；检查原 PSD 二进制完整性并在 Photoshop 中重新保存。',
            });
        }
    }
    if (rawEngineAudits.invalidClippingLayers.length > 0) {
        // R9-028：原始 clipping 字节超出 {0, 1} 规范值，禁止由高层库静默布尔化为普通非剪切层！
        hasParseDegraded = true;
        hasHardTextRunOrDegenerateError = true;
        for (const ic of rawEngineAudits.invalidClippingLayers) {
            pushLossItem({
                code: 'ORPHAN_CLIPPING_LAYER',
                severity: 'HIGH',
                category: 'CLIPPING_MASK',
                layerId: null,
                layerPath: null,
                layerName: null,
                visible: true,
                detail: `原始图层记录（layerIndex=${ic.layerIndex}）包含非法 clipping 枚举值 ${ic.rawClipping}（仅允许 0=base 或 1=non-base），禁止静默回落为普通图层。`,
                recommendation: '人工核验原 PSD 剪切蒙版语义并在 Photoshop 中重新保存。',
            });
        }
    }
    // R9-005：在 0 叶子早退前即初始化同 ID 重复 linkedFiles 映射与内嵌审计缓存，确保组记录携带智能对象（R9-004）也能完整审计！
    const linkedFilesById = buildLinkedFilesByIdMap(psd.linkedFiles);
    const embeddedBudget = { remainingBytes: MAX_TOTAL_EMBEDDED_BYTES };
    const embeddedCache = new Map();
    const linkedDigestCache = new WeakMap();
    let unresolvedSmartObjectCount = 0;
    // R9-004 & R9-008：在 0 叶子早退前遍历所有组节点，捕获组记录异常携带的智能对象/调整层/矢量描述符以及反向矩形/异常通道！
    const preCheckedCorruptGroupIds = new Set();
    for (const node of internalNodes) {
        const rel = node.relation;
        const layer = node.layer;
        if (rel.nodeKind !== 'GROUP')
            continue;
        const grpInverted = hasInvertedRawRect(layer) ||
            Boolean(layer.mask && hasInvertedRawRect(layer.mask)) ||
            Boolean(layer.realMask && hasInvertedRawRect(layer.realMask));
        if (grpInverted) {
            preCheckedCorruptGroupIds.add(rel.nodeId);
            hasParseDegraded = true;
            hasIncompleteRasterCoverage = true;
            pushLossItem({
                code: 'CHANNEL_DATA_CORRUPT',
                severity: 'HIGH',
                category: 'FORMAT',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: true,
                detail: `图层组「${rel.layerName}」存在反向畸形矩形，禁止归零后视为 VERIFIED。`,
                recommendation: '拒绝建档；检查原 PSD 图层组边界并在 Photoshop 中重新保存。',
            });
        }
        else if (layer.rawData || layer.imageData) {
            const grpChCheck = validateRawLayerChannelsIntegrity(layer, rel.sourceBBox.width, rel.sourceBBox.height, {
                maxInflateBudgetBytes: Math.min(MAX_PIXEL_VERIFY_PIXELS, pixelBudget.remainingPixels) * 4,
            });
            if (!grpChCheck.valid) {
                preCheckedCorruptGroupIds.add(rel.nodeId);
                hasParseDegraded = true;
                hasIncompleteRasterCoverage = true;
                pushLossItem({
                    code: 'CHANNEL_DATA_CORRUPT',
                    severity: 'HIGH',
                    category: 'FORMAT',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: true,
                    detail: `图层组「${rel.layerName}」附带异常通道载荷或孤立负通道（${grpChCheck.reason ?? 'CORRUPT_GROUP_CHANNELS'}），禁止视为无损。`,
                    recommendation: '检查原 PSD 图层组通道并在 Photoshop 中重新保存。',
                });
            }
        }
        const rogueGroupKinds = [];
        if (layer.placedLayer)
            rogueGroupKinds.push('SMART_OBJECT');
        if (layer.adjustment)
            rogueGroupKinds.push('ADJUSTMENT');
        if (layer.vectorFill || layer.vectorStroke)
            rogueGroupKinds.push('VECTOR_FILL_STROKE');
        if (rogueGroupKinds.length > 0) {
            hasParseDegraded = true;
            hasHardTextRunOrDegenerateError = true;
            textTransformOrRunDegradedCount += 1;
            pushLossItem({
                code: 'TEXT_STYLE_RUN_MALFORMED',
                severity: 'HIGH',
                category: 'FORMAT',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: true,
                detail: `PSD 图层组物理记录「${rel.layerName}」异常携带互斥内容描述符（GROUP + ${rogueGroupKinds.join(' + ')}），已保留可恢复内嵌证据并阻断自动放行。`,
                recommendation: '在 Photoshop 中修复或拆解异常组记录并人工核验内嵌内容与字体。',
            });
            if (layer.placedLayer) {
                const placed = layer.placedLayer;
                const grpLinkedList = linkedFilesById.get(placed.id);
                const grpEmbeddedGroup = placed.external
                    ? {
                        entry: makeEmptyEmbeddedEntry('UNAVAILABLE_EXTERNAL_LINKED', 0, { nestedHasExternalLinked: true }),
                        hasAmbiguousDuplicateId: false,
                        distinctVariantCount: 0,
                        canonicalLinkedName: undefined,
                    }
                    : inspectEmbedded
                        ? inspectLinkedFilesGroup(grpLinkedList, embeddedBudget, pixelBudget, 0, new Set(), embeddedCache, linkedDigestCache)
                        : {
                            entry: makeEmptyEmbeddedEntry('UNAVAILABLE_NO_EMBEDDED_DATA', 0, { nestedHasUnavailableData: true }),
                            hasAmbiguousDuplicateId: false,
                            distinctVariantCount: 0,
                            canonicalLinkedName: undefined,
                        };
                const grpEmb = grpEmbeddedGroup.entry;
                unresolvedSmartObjectCount += 1;
                for (const nf of grpEmb.nestedFonts) {
                    recordFont(nf, 'smartObjectNested');
                }
                if (grpEmb.nestedMissingFontRunCount > 0) {
                    lossCounts.textFontMissingVisible += 1;
                    missingFontLayerIds.push(rel.nodeId);
                    unresolvedFontReferences.push({
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        reason: 'MISSING_FONT_NAME',
                        runCount: grpEmb.nestedMissingFontRunCount,
                        reportedFontName: null,
                        visible: true,
                        fromSmartObjectNested: true,
                    });
                    pushLossItem({
                        code: 'TEXT_FONT_MISSING_OR_INVALID',
                        severity: 'HIGH',
                        category: 'FONT_INTEGRITY',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `异常组记录「${rel.layerName}」携带的内嵌智能对象存在 ${grpEmb.nestedMissingFontRunCount} 处缺失字体区间。`,
                        recommendation: '拆解异常组智能对象并核验嵌套文字字体。',
                    });
                }
                if (grpEmb.nestedSubstitutedEntries.length > 0) {
                    lossCounts.textSubstitutesUsedVisible += grpEmb.nestedSubstitutedEntries.length;
                    for (let si = 0; si < grpEmb.nestedSubstitutedEntries.length; si += 1) {
                        const se = grpEmb.nestedSubstitutedEntries[si];
                        substitutedTextLayerIds.push(`${rel.nodeId}::nested#${si + 1}`);
                        unresolvedFontReferences.push({
                            layerId: rel.nodeId,
                            layerPath: `${rel.layerPath} >> ${se.nestedPath}`,
                            reason: 'SUBSTITUTES_USED',
                            runCount: 1,
                            reportedFontName: se.reportedFontName,
                            visible: true,
                            fromSmartObjectNested: true,
                        });
                    }
                }
                const grpScanRect = rel.effectiveClippedBBox.width > 0 && rel.effectiveClippedBBox.height > 0
                    ? rel.effectiveClippedBBox
                    : {
                        left: 0,
                        top: 0,
                        right: canvasWidth,
                        bottom: canvasHeight,
                        width: canvasWidth,
                        height: canvasHeight,
                    };
                if (grpScanRect.width > 0 && grpScanRect.height > 0) {
                    ocrScanUnits.push({
                        unitId: makeStableUnitId(sourceDigest, rel.nodeId, 'SMART_OBJECT_PIXELS'),
                        sectionId: computeProvisionalBandId(grpScanRect),
                        sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                        unitKind: 'SMART_OBJECT_PIXELS',
                        pixelVerificationStatus: 'CORRUPT_CHANNEL_DATA',
                        sourceDigest,
                        pixelDigest: computeRawLayerDigest(layer) ??
                            crypto.createHash('sha256').update(`GROUP_SO|${rel.nodeId}|${placed.id}`).digest('hex'),
                        contributorNodeIds: [rel.nodeId],
                        contributorLayerPaths: [rel.layerPath],
                        canvasRect: grpScanRect,
                        pixelToCanvas: [1, 0, 0, 1, grpScanRect.left, grpScanRect.top],
                        priority: 'HIGH',
                        renderRecipeVersion: 'p02.v4',
                    });
                }
            }
        }
    }
    if (rawEngineAudits.auditScanAborted || rawAuditBinding.bindingIncomplete) {
        hasParseDegraded = true;
        hasHardTextRunOrDegenerateError = true;
        textTransformOrRunDegradedCount += 1;
        pushLossItem({
            code: 'TEXT_STYLE_RUN_MALFORMED',
            severity: 'HIGH',
            category: 'TEXT_STYLE',
            layerId: null,
            layerPath: null,
            layerName: null,
            visible: true,
            detail: `原始 TySh / EngineData 预解析审计不完整或叶文字绑定数量失配（aborted=${String(rawEngineAudits.auditScanAborted)}, leafText=${rawAuditBinding.leafTextCount}, rawLeafTySh=${rawEngineAudits.sequential.length}），禁止将回落字体视为已确认事实。`,
            recommendation: '人工复核文档内全部文字层的原始字体与样式描述符。',
        });
    }
    for (const ua of rawAuditBinding.unconsumedLeafAudits) {
        for (const df of ua.declaredStyleFonts)
            recordFont(df, 'visible');
        if (ua.invalidFontRunCount > 0) {
            lossCounts.textFontMissingVisible += 1;
            unresolvedFontReferences.push({
                layerId: `UNCONSUMED_RECORD_${ua.layerIndex}`,
                layerPath: `(UNCONSUMED_RECORD_${ua.layerIndex})`,
                reason: 'MISSING_FONT_NAME',
                runCount: ua.invalidFontRunCount,
                reportedFontName: null,
                visible: true,
            });
            pushLossItem({
                code: 'TEXT_FONT_MISSING_OR_INVALID',
                severity: 'HIGH',
                category: 'FONT_INTEGRITY',
                layerId: null,
                layerPath: null,
                layerName: null,
                visible: true,
                detail: `未绑定物理叶记录（layerIndex=${ua.layerIndex}）携带的原始 TySh 存在 ${ua.invalidFontRunCount} 处非法字体引用。`,
                recommendation: '人工复核文档原始文字图层结构。',
            });
        }
    }
    for (const ga of rawEngineAudits.groupRecordTyShAudits) {
        hasParseDegraded = true;
        hasHardTextRunOrDegenerateError = true;
        textTransformOrRunDegradedCount += 1;
        for (const df of ga.declaredStyleFonts)
            recordFont(df, 'visible');
        pushLossItem({
            code: 'TEXT_STYLE_RUN_MALFORMED',
            severity: 'HIGH',
            category: 'TEXT_STYLE',
            layerId: null,
            layerPath: null,
            layerName: null,
            visible: true,
            detail: `PSD 分组物理记录（layerIndex=${ga.layerIndex}）异常携带 TySh 文字块（${ga.malformedReasons.join(', ')}），已与正常叶文字层隔离审计并阻断自动放行。`,
            recommendation: '检查原 PSD 图层组二进制结构并在 Photoshop 中重新保存。',
        });
        if (ga.invalidFontRunCount > 0) {
            lossCounts.textFontMissingVisible += 1;
            unresolvedFontReferences.push({
                layerId: `GROUP_RECORD_${ga.layerIndex}`,
                layerPath: `(GROUP_RECORD_${ga.layerIndex})`,
                reason: 'MISSING_FONT_NAME',
                runCount: ga.invalidFontRunCount,
                reportedFontName: null,
                visible: true,
            });
            pushLossItem({
                code: 'TEXT_FONT_MISSING_OR_INVALID',
                severity: 'HIGH',
                category: 'FONT_INTEGRITY',
                layerId: null,
                layerPath: null,
                layerName: null,
                visible: true,
                detail: `分组物理记录（layerIndex=${ga.layerIndex}）携带的异常 TySh 存在 ${ga.invalidFontRunCount} 处非法字体引用。`,
                recommendation: '人工复核并清理异常组文字记录。',
            });
        }
    }
    // ==================== 0 叶子层扁平化 PSD 或截断 PSD ====================
    const hasAnyLeaf = internalNodes.some((n) => n.relation.nodeKind === 'LEAF');
    if (!hasAnyLeaf) {
        const compOutcome = inspectCompositeFallback(true);
        // R7-011：0 叶子层明确无任何活字，无论像素状态为 VERIFIED 还是 SKIPPED_PIXEL_BUDGET，均统一补齐零活字统计与 ZERO_LIVE_TEXT_IN_BAND（与 Pass 3 保持完全一致！）
        for (const c of bucketC) {
            if (c.unitKind === 'COMPOSITE_DOCUMENT') {
                c.bboxOverlapCount = 0;
                c.alphaOverlapCount = 0;
                c.overlappingLiveTextCount = 0;
                if (!c.reasons.includes('ZERO_LIVE_TEXT_IN_BAND')) {
                    c.reasons.push('ZERO_LIVE_TEXT_IN_BAND');
                }
            }
        }
        layerStats.bucketCCount = bucketC.length;
        return {
            visualCandidates: visualCandidates(),
            rasterCoverage: compOutcome.rasterCoverage,
            parseError: compOutcome.parseError,
            layerStats,
            layerGraph: internalNodes.map((n) => n.relation),
            bucketA,
            excludedTextLayers,
            bucketB,
            bucketC,
            ocrScanUnits,
            lossCounts,
            allLossItems,
            documentEffectsVisible,
            fontUsage,
            unresolvedFontReferences,
            missingFontLayerIds,
            substitutedTextLayerIds,
            unresolvedSmartObjectCount,
            hasUnscannableUnresolvedSmartObject,
            unresolvedTextColorCount: 0,
            textTransformOrRunDegradedCount,
            hasHardTextRunOrDegenerateError,
            orphanClippingCount: 0,
            visibilityUncertainCount: 0,
            hasParseDegraded: hasParseDegraded || compOutcome.rasterCoverage === 'UNREADABLE',
        };
    }
    // R3-002：即使文档存在分层，若合成画面区段本身头部非法或通道损坏/截断，必须标为解析降级与不完整覆盖，禁止 CLEAN / ELIGIBLE！
    const hasCompositeCorruption = Boolean(compositeHeaderInvalidReason || (compositeIntegrityChecked && !compositeIntegrityValid));
    if (hasCompositeCorruption) {
        hasParseDegraded = true;
        hasIncompleteRasterCoverage = true;
        pushLossItem({
            code: 'CHANNEL_DATA_CORRUPT',
            severity: 'HIGH',
            category: 'FORMAT',
            layerId: null,
            layerPath: null,
            layerName: null,
            visible: true,
            detail: `PSD 合成画面区段损坏或截断（${compositeHeaderInvalidReason ?? compositeIntegrityReason ?? 'CORRUPT_COMPOSITE'}），即使存在分层亦禁止判为完整无损。`,
            recommendation: '拒绝建档；检查原文件是否损坏截断并用 Photoshop 重新保存。',
        });
    }
    else if (compositeOverBudget) {
        // R5-001：大画布（如 5001×5000）合成区段因预算跳过全量解压校验时，必须显式记未验证并降为 PARTIAL，禁止返回 LAYERED_COMPLETE / CLEAN / ELIGIBLE！
        hasIncompleteRasterCoverage = true;
        compositeBudgetLossRecorded = true;
        pushLossItem({
            code: 'PIXEL_BUDGET_SKIPPED',
            severity: 'MEDIUM',
            category: 'FORMAT',
            layerId: null,
            layerPath: null,
            layerName: null,
            visible: true,
            detail: `PSD 合成画面尺寸 ${canvasWidth}×${canvasHeight}（${compPixels} px）超出本地像素校验预算，未能完成全量合成区段完整性验证，覆盖已降为 PARTIAL。`,
            recommendation: '交由边车分页校验超大画布合成区段完整性与全图内容。',
        });
    }
    const hasDocumentBinaryCorruption = hasBinaryReadTruncation || hasCompositeCorruption;
    // 预统计含可见/不确定后代的组（覆盖 0x0 活字层、无界纯色层、调整层等子孙，用于 R3-005 蒙版组扫描判定）
    const groupHasVisibleDescendant = new Set();
    for (const n of internalNodes) {
        if (n.relation.nodeKind === 'LEAF' &&
            (n.relation.visibility.status === 'VISIBLE' || n.relation.visibility.status === 'VISIBILITY_UNCERTAIN')) {
            let cur = n.relation.parentId;
            while (cur !== null && !groupHasVisibleDescendant.has(cur)) {
                groupHasVisibleDescendant.add(cur);
                cur = nodeById.get(cur)?.relation.parentId ?? null;
            }
        }
    }
    // 预统计智能对象共享源 ID（linkedFilesById 与 embeddedBudget/Cache 已于 0 叶子早退前初始化）
    const visibleSmartObjectNodesBySourceId = new Map();
    for (const node of internalNodes) {
        const isVis = node.relation.visibility.status === 'VISIBLE' ||
            node.relation.visibility.status === 'VISIBILITY_UNCERTAIN';
        if (isVis && node.layer.placedLayer) {
            const sid = node.layer.placedLayer.id;
            const list = visibleSmartObjectNodesBySourceId.get(sid) ?? [];
            list.push(node.relation.nodeId);
            visibleSmartObjectNodesBySourceId.set(sid, list);
        }
    }
    const bucketAPixelsByNodeId = new Map();
    const bucketCPixelsByNodeId = new Map();
    const clipBasePixelsByNodeId = new Map();
    const nodePixelStatusById = new Map();
    const fullyTransparentClipBases = new Set();
    const clippedOutGroupIds = new Set();
    const groupHasNonTransparentLeaf = new Map();
    const retainedSolidStaticContributors = [];
    const alphaCoveredEntries = [];
    // R6-001 & R7-002 & R8-002 & R9-002 & R9-003：统一登记全部正常混合无蒙版可见图层对画布的真实像素/纯色贡献：
    // 彻底废除 solidCoveredCanvasBoxes 跳检捷径，所有已验证图层（含已送扫非均匀栅格、纯色矢量及其像素缓存、活字缓存）一律参与逐像素 Porter-Duff 最终合成核验！
    const recordLayerCanvasCoverage = (rel, clippedBox, hasShapingMask, pixelData, pInfo, isOpaqueSolidMasklessVector = false, solidRgbOverride = null) => {
        if (clippedBox.width <= 0 || clippedBox.height <= 0)
            return;
        const effectiveHasMaskOrFx = hasShapingMask || rel.clipBaseId !== null || rel.effectiveActiveEffects.length > 0;
        const effScale = clamp(rel.visibility.effectiveOpacity * rel.visibility.fillOpacity, 0, 1);
        if (isOpaqueSolidMasklessVector && !effectiveHasMaskOrFx && rel.blendMode === 'normal') {
            if (solidRgbOverride && effScale > 0) {
                alphaCoveredEntries.push({
                    kind: 'SOLID',
                    clipRect: clippedBox,
                    r: solidRgbOverride[0],
                    g: solidRgbOverride[1],
                    b: solidRgbOverride[2],
                    opacityScale: effScale,
                });
                return;
            }
        }
        if (pInfo && pInfo.decoded) {
            if (pInfo.isFullyTransparent)
                return;
            if (pInfo.isUniformSolidColor &&
                pInfo.inferredOpaqueRgb &&
                !effectiveHasMaskOrFx &&
                rel.blendMode === 'normal' &&
                effScale > 0) {
                alphaCoveredEntries.push({
                    kind: 'SOLID',
                    clipRect: clippedBox,
                    r: pInfo.inferredOpaqueRgb[0],
                    g: pInfo.inferredOpaqueRgb[1],
                    b: pInfo.inferredOpaqueRgb[2],
                    opacityScale: effScale,
                });
                return;
            }
        }
        if (pixelData && !effectiveHasMaskOrFx && rel.blendMode === 'normal') {
            const px = pixelData.width * pixelData.height;
            if (effScale > 0 && pixelBudget.retainedCachePixels + px <= MAX_RETAINED_ALPHA_CACHE_PIXELS) {
                alphaCoveredEntries.push({
                    kind: 'PIXELS',
                    data: pixelData,
                    sourceBBox: rel.sourceBBox,
                    clipRect: clippedBox,
                    opacityScale: effScale,
                });
                pixelBudget.retainedCachePixels += px;
            }
        }
    };
    // R6-002 & R7-003：统一空白文字缓存与普通栅格层的静态合成场景贡献登记逻辑——不再以严格 RGB 单色作为唯一门槛，凡非全透明静态像素贡献均纳入整体合成场景覆盖！
    const registerUniformStaticContributor = (rel, clippedBox, pInfo, effStatus, strictOpaqueSolid) => {
        if (pInfo.decoded && pInfo.isFullyTransparent)
            return;
        if (strictOpaqueSolid && pInfo.decoded && pInfo.isUniformSolidColor) {
            retainedSolidStaticContributors.push({
                nodeId: rel.nodeId,
                layerPath: rel.layerPath,
                bbox: clippedBox,
                solidHex: pInfo.solidColorHex,
                isFullCanvas: clippedBox.left === 0 &&
                    clippedBox.top === 0 &&
                    clippedBox.width >= canvasWidth &&
                    clippedBox.height >= canvasHeight,
                isFullyOpaque: rel.visibility.effectiveOpacity >= 1 &&
                    rel.visibility.fillOpacity >= 1 &&
                    rel.blendMode === 'normal' &&
                    pInfo.inferredOpaqueRgb !== null,
                isTransparent: false,
                pixelVerificationStatus: effStatus,
                digest: pInfo.pixelDigest,
            });
            return;
        }
        const contribBox = pInfo.decoded && pInfo.visiblePixelBBox ? pInfo.visiblePixelBBox : clippedBox;
        if (contribBox.width <= 0 || contribBox.height <= 0)
            return;
        const hexTag = pInfo.decoded && (pInfo.isUniformSemiTransparent || pInfo.isUniformVisibleColor)
            ? (pInfo.visibleColorHex ?? pInfo.solidColorHex)
            : null;
        retainedSolidStaticContributors.push({
            nodeId: rel.nodeId,
            layerPath: rel.layerPath,
            bbox: contribBox,
            solidHex: hexTag,
            isFullCanvas: pInfo.decoded &&
                pInfo.isUniformSolidColor &&
                contribBox.left === 0 &&
                contribBox.top === 0 &&
                contribBox.width >= canvasWidth &&
                contribBox.height >= canvasHeight,
            isFullyOpaque: false,
            isTransparent: false,
            pixelVerificationStatus: effStatus,
            digest: pInfo.pixelDigest,
        });
    };
    const markAncestorsHaveVisualContent = (parentId) => {
        let cur = parentId;
        while (cur !== null) {
            if (groupHasNonTransparentLeaf.get(cur))
                break;
            groupHasNonTransparentLeaf.set(cur, true);
            cur = nodeById.get(cur)?.relation.parentId ?? null;
        }
    };
    let unresolvedTextColorCount = 0;
    let orphanClippingCount = 0;
    let visibilityUncertainCount = 0;
    // ==================== Pass 2: 角色分类、逐区间文字、蒙版/通道状态传播、智能对象、调整层、静态合成覆盖 ====================
    for (const node of internalNodes) {
        const rel = node.relation;
        const layer = node.layer;
        // R2-015 & R3-016：动态传播全透明叶基底及全透明组基底至剪切子层/子组
        const baseIsTransparentLeaf = rel.clipBaseId !== null && fullyTransparentClipBases.has(rel.clipBaseId);
        const baseIsTransparentGroup = rel.clipBaseId !== null &&
            rel.clipBaseKind === 'GROUP' &&
            !groupHasNonTransparentLeaf.get(rel.clipBaseId);
        if (baseIsTransparentLeaf ||
            baseIsTransparentGroup ||
            (rel.parentId !== null && clippedOutGroupIds.has(rel.parentId))) {
            if (rel.visibility.status === 'VISIBLE' || rel.visibility.status === 'VISIBILITY_UNCERTAIN') {
                rel.visibility.clippedOutOfBase = true;
                rel.visibility.status = 'CLIPPED_OUT_OF_BASE';
                rel.effectiveClippedBBox = emptyBBox();
            }
            if (rel.nodeKind === 'GROUP') {
                clippedOutGroupIds.add(rel.nodeId);
            }
        }
        const isEffectivelyVisible = rel.visibility.status === 'VISIBLE' || rel.visibility.status === 'VISIBILITY_UNCERTAIN';
        // R3-004：统一传播当前节点自身与祖先蒙版的通道验证状态（杜绝损坏/超预算蒙版标 VERIFIED！）
        const ownMaskPixelStatus = worstPixelStatus(rel.masks.userMask?.pixelVerificationStatus, rel.masks.realMask?.pixelVerificationStatus);
        const clipBasePixelStatus = rel.clipBaseId ? nodePixelStatusById.get(rel.clipBaseId) : undefined;
        // R9-007 & R9-008：校验每个节点的反向矩形、零面积非空载荷及孤立负通道，禁止零面积图层跳过检验并取得 VERIFIED！
        let nodeZeroOrInvertedPixelStatus = preCheckedCorruptGroupIds.has(rel.nodeId)
            ? 'CORRUPT_CHANNEL_DATA'
            : 'VERIFIED';
        const hasInvertedRectOnNode = rel.nodeKind !== 'GROUP' &&
            (hasInvertedRawRect(layer) ||
                Boolean(layer.mask && hasInvertedRawRect(layer.mask)) ||
                Boolean(layer.realMask && hasInvertedRawRect(layer.realMask)));
        if (hasInvertedRectOnNode) {
            nodeZeroOrInvertedPixelStatus = 'CORRUPT_CHANNEL_DATA';
            hasParseDegraded = true;
            hasIncompleteRasterCoverage = true;
            pushLossItem({
                code: 'CHANNEL_DATA_CORRUPT',
                severity: 'HIGH',
                category: 'FORMAT',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: isEffectivelyVisible,
                detail: `图层「${rel.layerName}」存在反向畸形矩形（left=${layer.left ?? 0}, right=${layer.right ?? 0}, top=${layer.top ?? 0}, bottom=${layer.bottom ?? 0}），禁止归零后视为 VERIFIED。`,
                recommendation: '拒绝建档；检查原 PSD 图层边界并在 Photoshop 中重新保存。',
            });
        }
        else if (rel.nodeKind !== 'GROUP' &&
            (rel.sourceBBox.width <= 0 || rel.sourceBBox.height <= 0) &&
            (layer.rawData || layer.imageData)) {
            const zeroIntegrity = validateRawLayerChannelsIntegrity(layer, rel.sourceBBox.width, rel.sourceBBox.height, {
                maxInflateBudgetBytes: Math.min(MAX_PIXEL_VERIFY_PIXELS, pixelBudget.remainingPixels) * 4,
            });
            if (!zeroIntegrity.valid) {
                nodeZeroOrInvertedPixelStatus = 'CORRUPT_CHANNEL_DATA';
                hasParseDegraded = true;
                hasIncompleteRasterCoverage = true;
                pushLossItem({
                    code: 'CHANNEL_DATA_CORRUPT',
                    severity: 'HIGH',
                    category: 'FORMAT',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: isEffectivelyVisible,
                    detail: `零面积图层「${rel.layerName}」通道载荷或负通道异常（${zeroIntegrity.reason ?? 'CORRUPT_ZERO_AREA_CHANNELS'}），禁止静默跳过并判 VERIFIED。`,
                    recommendation: '检查原 PSD 图层通道完整性并在 Photoshop 中重新保存。',
                });
            }
        }
        const nodeMaskPixelStatus = worstPixelStatus(hasDocumentBinaryCorruption ? 'CORRUPT_CHANNEL_DATA' : 'VERIFIED', nodeZeroOrInvertedPixelStatus, node.ancestorMaskPixelStatus, ownMaskPixelStatus, clipBasePixelStatus);
        nodePixelStatusById.set(rel.nodeId, nodeMaskPixelStatus);
        if (isEffectivelyVisible) {
            if (ownMaskPixelStatus === 'CORRUPT_CHANNEL_DATA' || ownMaskPixelStatus === 'DECODE_FAILED') {
                hasParseDegraded = true;
                hasIncompleteRasterCoverage = true;
                pushLossItem({
                    code: 'CHANNEL_DATA_CORRUPT',
                    severity: 'HIGH',
                    category: 'RASTER_MASK',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: true,
                    detail: `可见图层/组的蒙版通道数据损坏或解码失败（status=${ownMaskPixelStatus}），禁止将受影响区域标为 VERIFIED 或免扫。`,
                    recommendation: '检查原 PSD 蒙版通道完整性并强制人工复核。',
                });
            }
            else if (ownMaskPixelStatus === 'SKIPPED_PIXEL_BUDGET') {
                hasIncompleteRasterCoverage = true;
                pushLossItem({
                    code: 'PIXEL_BUDGET_SKIPPED',
                    severity: 'MEDIUM',
                    category: 'RASTER_MASK',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: true,
                    detail: `可见图层/组的蒙版超出像素解码预算（SKIPPED_PIXEL_BUDGET），已将覆盖标为 PARTIAL。`,
                    recommendation: '交由边车或外部 OCR 验证蒙版最终合成区域。',
                });
            }
        }
        if (rel.orphanClipping && isEffectivelyVisible) {
            orphanClippingCount += 1;
            pushLossItem({
                code: 'ORPHAN_CLIPPING_LAYER',
                severity: 'MEDIUM',
                category: 'CLIPPING_MASK',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: true,
                detail: `图层声明 clipping=true 但在同级下方未找到合法剪切基底，存在孤立剪切结构异常。`,
                recommendation: '核查原稿图层顺序并确认是否应绑定到特定容器或取消剪切标志。',
            });
        }
        if (rel.visibility.status === 'VISIBILITY_UNCERTAIN') {
            visibilityUncertainCount += 1;
            pushLossItem({
                code: 'VISIBILITY_UNCERTAIN',
                severity: 'MEDIUM',
                category: 'VISIBILITY',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: true,
                detail: rel.visibility.ancestorFillOpacityZero
                    ? `祖先图层组 fillOpacity=0，子层最终合成可见性依赖组级混合与特效状态，须像素复核。`
                    : `图层 fillOpacity=0 但存在生效样式（${rel.effectiveActiveEffects.join(', ') || '组容器'}），最终可见性须结合像素验证。`,
                recommendation: '核验图层样式轮廓像素贡献后再决定是否保留或转为静态特效。',
            });
        }
        const isNonNormalBlend = rel.blendMode !== 'normal' && rel.blendMode !== 'pass through';
        if (isNonNormalBlend) {
            if (isEffectivelyVisible) {
                lossCounts.nonNormalBlendModesVisible += 1;
                lossCounts.blendModeBreakdownVisible[rel.blendMode] =
                    (lossCounts.blendModeBreakdownVisible[rel.blendMode] ?? 0) + 1;
            }
            pushLossItem({
                code: 'NON_NORMAL_BLEND_MODE',
                severity: isEffectivelyVisible ? 'HIGH' : 'INFO',
                category: 'BLEND_MODE',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: isEffectivelyVisible,
                detail: `非正常混合模式「${rel.blendMode}」${isEffectivelyVisible ? '' : '（当前不可见）'}，拆层后混合效果可能偏离原稿。`,
                recommendation: '评估是否将混合叠加区域局部烘焙为底图或通过 CSS mix-blend-mode 实测校验。',
            });
        }
        const hasActiveUserRasterMask = Boolean(rel.masks.userMask &&
            rel.masks.userMask.enabled &&
            (!rel.masks.userMask.fromVectorData || rel.masks.userMask.orphanDerivedMask) &&
            rel.masks.userMask.pixelVerifiedNonUniform !== false);
        const hasActiveRealMask = Boolean(rel.masks.realMask &&
            rel.masks.realMask.enabled &&
            (!rel.masks.realMask.fromVectorData || rel.masks.realMask.orphanDerivedMask) &&
            rel.masks.realMask.pixelVerifiedNonUniform !== false);
        const hasAnyActiveRasterMask = hasActiveUserRasterMask || hasActiveRealMask;
        const hasActiveVectorMask = Boolean(rel.masks.vectorMask && rel.masks.vectorMask.enabled);
        if (hasActiveRealMask) {
            if (isEffectivelyVisible) {
                lossCounts.realMasksVisible += 1;
                lossCounts.rasterMasksVisible += 1;
            }
            const isVectorShapeWithRealMask = rel.contentType === 'VECTOR_FILL_STROKE';
            pushLossItem({
                code: isVectorShapeWithRealMask ? 'REAL_MASK_ON_VECTOR_SHAPE' : 'RASTER_LAYER_MASK',
                severity: isEffectivelyVisible ? (isVectorShapeWithRealMask ? 'HIGH' : 'MEDIUM') : 'INFO',
                category: 'RASTER_MASK',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: isEffectivelyVisible,
                detail: `检测到生效真实像素蒙版 realMask（defaultColor=${rel.masks.realMask?.defaultColor ?? 'unknown'}，非全白像素实测=${String(rel.masks.realMask?.pixelVerifiedNonUniform)}，验证状态=${rel.masks.realMask?.pixelVerificationStatus ?? 'UNKNOWN'}），禁止仅按纯矢量 SVG 形状还原。`,
                recommendation: '保留完整遮罩结果或输出局部光栅保真切片并人工对比。',
            });
        }
        else if (hasActiveUserRasterMask) {
            if (isEffectivelyVisible)
                lossCounts.rasterMasksVisible += 1;
            pushLossItem({
                code: 'RASTER_LAYER_MASK',
                severity: isEffectivelyVisible ? 'MEDIUM' : 'INFO',
                category: 'RASTER_MASK',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: isEffectivelyVisible,
                detail: rel.masks.userMask?.orphanDerivedMask
                    ? `检测到孤立派生像素蒙版（fromVectorData=true 但缺少有效非空 vectorMask 路径），按生效像素蒙版纳管且禁止免扫。`
                    : `包含生效像素图层蒙版（非矢量轮廓），拆解时需导出带透明通道的遮罩或 PNG。`,
                recommendation: '在渲染流水线保留透明通道或转为 SVG/CSS mask-image。',
            });
        }
        if (hasActiveVectorMask) {
            if (rel.masks.vectorMask?.isShapeOwnOutline) {
                if (isEffectivelyVisible)
                    lossCounts.vectorShapeMasksVisible += 1;
                pushLossItem({
                    code: 'VECTOR_SHAPE_MASK',
                    severity: isEffectivelyVisible ? 'LOW' : 'INFO',
                    category: 'VECTOR_MASK',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: isEffectivelyVisible,
                    detail: `矢量形状自带路径轮廓（vectorMask${rel.masks.vectorMask.invert ? ' · 反相' : ''}），可提取为内联 SVG 或 CSS 圆角/矩形。`,
                    recommendation: '优先编译为结构化 SVG 或 CSS border-radius（若叠加像素蒙版或反相须按光栅保真）。',
                });
            }
            else {
                if (isEffectivelyVisible)
                    lossCounts.vectorMasksNonShapeVisible += 1;
                pushLossItem({
                    code: 'VECTOR_MASK_NON_SHAPE',
                    severity: isEffectivelyVisible ? 'MEDIUM' : 'INFO',
                    category: 'VECTOR_MASK',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: isEffectivelyVisible,
                    detail: `非矢量形状层（${rel.contentType}）挂载了生效矢量蒙版${rel.masks.vectorMask?.invert ? '（反相）' : ''}，底层像素仍需走静态扫雷，渲染需绑定 SVG clip-path。`,
                    recommendation: '提取矢量蒙版路径为独立 SVG clip-path，同时严禁豁免底层栅格 OCR 扫雷。',
                });
            }
        }
        // ==================== 图层组处理 + 带像素蒙版的组级合成扫描（R3-005） ====================
        if (rel.nodeKind === 'GROUP') {
            if (rel.clipBaseId !== null && isEffectivelyVisible) {
                lossCounts.clippingMaskChildrenVisible += 1;
                pushLossItem({
                    code: 'CLIPPING_MASK',
                    severity: 'MEDIUM',
                    category: 'CLIPPING_MASK',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: true,
                    detail: `图层组作为剪切蒙版子层裁剪至基底 ${rel.clipBaseId}，渲染需整体约束在基底容器边界内。`,
                    recommendation: '在 IR 节点树中保留剪切组到基底容器的绑定关系。',
                });
            }
            if (rel.clippedChildIds.length > 0 && isEffectivelyVisible && node.hasVisualClippedChildren) {
                lossCounts.clippingMaskContainersVisible += 1;
                bucketB.push({
                    layerId: rel.nodeId,
                    sourceLayerId: rel.sourceLayerId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    kind: 'CLIPPING_MASK_CONTAINER',
                    slotRole: 'IMAGE_SLOT_CONTAINER',
                    compilationStrategy: 'IMAGE_SLOT',
                    isImageSlotCandidate: rel.effectiveClippedBBox.width >= 60 && rel.effectiveClippedBBox.height >= 60,
                    bbox: rel.effectiveClippedBBox,
                    canvasClippedBBox: rel.effectiveClippedBBox,
                    isClippingBase: true,
                    clippedChildCount: rel.clippedChildIds.length,
                    clipping: rel.clipBaseId !== null,
                    clipBaseLayerId: rel.clipBaseId,
                    smartObjectType: null,
                    smartObject: null,
                    adjustmentType: null,
                    adjustmentScope: null,
                    affectedNodeIds: [],
                    vectorStyle: null,
                    rasterDecision: null,
                    hasVectorMask: hasActiveVectorMask,
                    hasRasterMask: hasAnyActiveRasterMask,
                    hasRealMask: hasActiveRealMask,
                    rawEffectsPresent: rel.rawEffectsPresent,
                    activeEffects: rel.effectiveActiveEffects,
                    blendMode: rel.blendMode,
                    opacity: rel.visibility.effectiveOpacity,
                    fillOpacity: rel.visibility.fillOpacity,
                    visibilityStatus: rel.visibility.status,
                });
            }
            // R3-005 & R4：父组挂载生效像素蒙版或生效矢量蒙版且组内存在可见子孙（含 0x0 活字 + 小像素混合组），须覆盖完整蒙版/子孙联合区域！
            if (isEffectivelyVisible &&
                (hasAnyActiveRasterMask || hasActiveVectorMask) &&
                groupHasVisibleDescendant.has(rel.nodeId)) {
                const maskBoxes = [];
                if (rel.effectiveClippedBBox.width > 0 && rel.effectiveClippedBBox.height > 0) {
                    maskBoxes.push(rel.effectiveClippedBBox);
                }
                if (rel.masks.userMask?.enabled && rel.masks.userMask.bbox && rel.masks.userMask.bbox.width > 0 && rel.masks.userMask.bbox.height > 0) {
                    maskBoxes.push(clipBBoxToCanvas(rel.masks.userMask.bbox, canvasWidth, canvasHeight));
                }
                if (rel.masks.realMask?.enabled && rel.masks.realMask.bbox && rel.masks.realMask.bbox.width > 0 && rel.masks.realMask.bbox.height > 0) {
                    maskBoxes.push(clipBBoxToCanvas(rel.masks.realMask.bbox, canvasWidth, canvasHeight));
                }
                const needFullCanvasForUncachedText = node.hasUncachedTextGeometry &&
                    ((rel.masks.userMask?.enabled && (rel.masks.userMask.defaultColor ?? 255) !== 0) ||
                        (rel.masks.realMask?.enabled && (rel.masks.realMask.defaultColor ?? 255) !== 0) ||
                        hasActiveVectorMask);
                const grpScanRect = needFullCanvasForUncachedText || maskBoxes.length === 0
                    ? {
                        left: 0,
                        top: 0,
                        right: canvasWidth,
                        bottom: canvasHeight,
                        width: canvasWidth,
                        height: canvasHeight,
                    }
                    : unionNonEmptyBBoxes(maskBoxes);
                if (grpScanRect.width > 0 && grpScanRect.height > 0) {
                    const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'GROUP_MASKED_COMPOSITE');
                    const grpDigest = computeRawLayerDigest(layer) ??
                        crypto
                            .createHash('sha256')
                            .update(`GROUP_MASK|${rel.nodeId}|${grpScanRect.left},${grpScanRect.top},${grpScanRect.width}x${grpScanRect.height}`)
                            .digest('hex');
                    ocrScanUnits.push({
                        unitId,
                        sectionId: computeProvisionalBandId(grpScanRect),
                        sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                        unitKind: 'GROUP_MASKED_COMPOSITE',
                        pixelVerificationStatus: nodeMaskPixelStatus,
                        sourceDigest,
                        pixelDigest: grpDigest,
                        contributorNodeIds: [rel.nodeId],
                        contributorLayerPaths: [rel.layerPath],
                        canvasRect: grpScanRect,
                        pixelToCanvas: [1, 0, 0, 1, grpScanRect.left, grpScanRect.top],
                        priority: 'MEDIUM',
                        renderRecipeVersion: 'p02.v4',
                    });
                    // R8-003：蒙版可见组（含蒙版文字组）同样参与跨图层静态合成场景总覆盖，确保与蒙版栅格具备等价场景扫雷！
                    retainedSolidStaticContributors.push({
                        nodeId: rel.nodeId,
                        layerPath: rel.layerPath,
                        bbox: grpScanRect,
                        solidHex: null,
                        isFullCanvas: false,
                        isFullyOpaque: false,
                        isTransparent: false,
                        pixelVerificationStatus: nodeMaskPixelStatus,
                        digest: grpDigest,
                    });
                }
            }
            if (rel.effectiveActiveEffects.length > 0 && isEffectivelyVisible) {
                lossCounts.layerEffectLayersVisible += 1;
                for (const ef of rel.effectiveActiveEffects)
                    lossCounts.effectBreakdownVisible[ef] += 1;
                const hasComplex = rel.effectiveActiveEffects.some((ef) => COMPLEX_EFFECT_KEYS.has(ef));
                pushLossItem({
                    code: hasComplex ? 'LAYER_EFFECT_COMPLEX' : 'LAYER_EFFECT_BASIC',
                    severity: hasComplex ? 'HIGH' : 'MEDIUM',
                    category: 'LAYER_EFFECT',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: true,
                    detail: `图层组挂载生效样式：${rel.effectiveActiveEffects.join(', ')}。`,
                    recommendation: hasComplex
                        ? '高失真组级样式，建议拆解后局部对比或锁定静态底图。'
                        : '组级基础样式需映射到父容器 CSS 并复核边界。',
                });
            }
            continue;
        }
        // 叶子层计数
        if (isEffectivelyVisible) {
            layerStats.visibleLeafLayers += 1;
        }
        else {
            layerStats.hiddenLeafLayers += 1;
        }
        if (node.hasVisualClippedChildren && isEffectivelyVisible) {
            lossCounts.clippingMaskContainersVisible += 1;
        }
        if (rel.clipBaseId !== null && isEffectivelyVisible && rel.contentType !== 'ADJUSTMENT') {
            lossCounts.clippingMaskChildrenVisible += 1;
            pushLossItem({
                code: 'CLIPPING_MASK',
                severity: 'MEDIUM',
                category: 'CLIPPING_MASK',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: true,
                detail: `剪切蒙版子层（裁剪至基底 ${rel.clipBaseId}），HTML 渲染需保持容器裁剪边界。`,
                recommendation: '编译为桶 B IMAGE_SLOT 容器并绑定 overflow:hidden / SVG clip-path。',
            });
        }
        if (rel.contentType !== 'TEXT' && rel.effectiveActiveEffects.length > 0) {
            if (isEffectivelyVisible) {
                lossCounts.layerEffectLayersVisible += 1;
                for (const ef of rel.effectiveActiveEffects) {
                    lossCounts.effectBreakdownVisible[ef] += 1;
                }
            }
            const hasComplex = rel.effectiveActiveEffects.some((ef) => COMPLEX_EFFECT_KEYS.has(ef));
            pushLossItem({
                code: hasComplex ? 'LAYER_EFFECT_COMPLEX' : 'LAYER_EFFECT_BASIC',
                severity: isEffectivelyVisible ? (hasComplex ? 'HIGH' : 'MEDIUM') : 'INFO',
                category: 'LAYER_EFFECT',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: isEffectivelyVisible,
                detail: `图层生效样式（${rel.effectiveActiveEffects.join(', ')}）${hasComplex ? '含复杂特效，CSS 难以 1:1 还原' : '需转译为 CSS 样式'}。`,
                recommendation: hasComplex
                    ? '走 v2.2.1 桶 B-降级流程：生成对比预览，由人工决定近似或锁定静态光栅。'
                    : '转译为标准 CSS 样式并做视觉抽检。',
            });
        }
        // ==================== R9-013：统一识别同一叶物理记录并存的多类互斥描述符，取消各分支 continue 截断，独立完整审计全部冲突类型！ ====================
        const hasTextDesc = Boolean(layer.text);
        const hasSmartObjDesc = Boolean(layer.placedLayer);
        const hasAdjDesc = Boolean(layer.adjustment);
        const hasVecDesc = Boolean(layer.vectorFill || layer.vectorStroke);
        const presentDescriptorKinds = [];
        if (hasTextDesc)
            presentDescriptorKinds.push('TEXT');
        if (hasSmartObjDesc)
            presentDescriptorKinds.push('SMART_OBJECT');
        if (hasAdjDesc)
            presentDescriptorKinds.push('ADJUSTMENT');
        if (hasVecDesc)
            presentDescriptorKinds.push('VECTOR_FILL_STROKE');
        const hasConflictingLeafDescriptors = presentDescriptorKinds.length >= 2;
        if (hasConflictingLeafDescriptors) {
            hasParseDegraded = true;
            hasHardTextRunOrDegenerateError = true;
            textTransformOrRunDegradedCount += 1;
            pushLossItem({
                code: 'TEXT_STYLE_RUN_MALFORMED',
                severity: isEffectivelyVisible ? 'HIGH' : 'INFO',
                category: 'FORMAT',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: isEffectivelyVisible,
                detail: `物理图层「${rel.layerName}」同时携带互斥内容描述符（${presentDescriptorKinds.join(' + ')}），已强制保留全部冲突类型的安全审计并阻断自动放行。`,
                recommendation: '在 Photoshop 中拆解或重新保存该异常物理图层并人工核验内容与字体。',
            });
        }
        // ==================== 1. 文字层 -> 桶 A 或排除文字（R3-004 / R3-010 / R3-013 / R4 / R6-003 / R6-004 / R6-014 / R8-005 / R9-013） ====================
        if (hasTextDesc && layer.text) {
            const rawAudit = rawAuditByLayer.get(layer);
            const textData = layer.text;
            const rawText = textData.text ?? '';
            // R6-003：与 OCR 共享统一可见字符规范化视图，纯零宽/变体选择符/控制字符文字进入空白缓存像素检查！
            const normalizedText = stripInvisibleForVisibilityCheck(rawText);
            const substitutesUsed = Boolean(textData.substitutesUsed);
            // R3-013：区分缺省 transform 与非法 NaN/Infinity/溢出/小尺度负行列式矩阵，绝不静默替换非法值！
            const rawTr = textData.transform;
            let transformInvalid = false;
            let xx = 1;
            let xy = 0;
            let yx = 0;
            let yy = 1;
            let tx = 0;
            let ty = 0;
            if (rawTr !== undefined) {
                if (!Array.isArray(rawTr) || rawTr.length < 6) {
                    transformInvalid = true;
                }
                else {
                    const vals = [rawTr[0], rawTr[1], rawTr[2], rawTr[3], rawTr[4], rawTr[5]];
                    if (vals.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
                        transformInvalid = true;
                    }
                    else {
                        xx = vals[0];
                        xy = vals[1];
                        yx = vals[2];
                        yy = vals[3];
                        tx = vals[4];
                        ty = vals[5];
                    }
                }
            }
            const fullTransform = [xx, xy, yx, yy, tx, ty];
            // 尺度归一化防 1e200*1e200=Infinity-Infinity=NaN 溢出，并消除 det=-1e-6 边界空缺（R3-013）
            const maxLin = Math.max(Math.abs(xx), Math.abs(xy), Math.abs(yx), Math.abs(yy));
            const nxx = maxLin > 0 && Number.isFinite(maxLin) ? xx / maxLin : 0;
            const nxy = maxLin > 0 && Number.isFinite(maxLin) ? xy / maxLin : 0;
            const nyx = maxLin > 0 && Number.isFinite(maxLin) ? yx / maxLin : 0;
            const nyy = maxLin > 0 && Number.isFinite(maxLin) ? yy / maxLin : 0;
            const normScaleX = Math.hypot(nxx, nxy);
            const normScaleY = Math.hypot(nyx, nyy);
            const normDet = nxx * nyy - nxy * nyx;
            const rawScaleX = Math.hypot(xx, xy);
            const rawScaleY = Math.hypot(yx, yy);
            let isDegenerateTransform = transformInvalid ||
                !Number.isFinite(maxLin) ||
                !Number.isFinite(rawScaleX) ||
                !Number.isFinite(rawScaleY) ||
                !Number.isFinite(normDet) ||
                maxLin < 1e-9 ||
                rawScaleX < 1e-4 ||
                rawScaleY < 1e-4 ||
                rawScaleX > 1e6 ||
                rawScaleY > 1e6 ||
                normScaleX < 1e-6 ||
                normScaleY < 1e-6 ||
                Math.abs(normDet) <= 1e-6;
            const isMirrored = !isDegenerateTransform && normDet < 0;
            const normDot = nxx * nyx + nxy * nyy;
            const skewCos = !isDegenerateTransform ? Math.abs(normDot / (normScaleX * normScaleY)) : 0;
            const isSkewed = !isDegenerateTransform && (!Number.isFinite(skewCos) || skewCos > 0.02);
            const scaleX = Number.isFinite(rawScaleX) ? Number(rawScaleX.toFixed(4)) : 0;
            const scaleY = Number.isFinite(rawScaleY) ? Number(rawScaleY.toFixed(4)) : 0;
            const rotationDeg = Number(((Math.atan2(nxy, nxx) * 180) / Math.PI).toFixed(2));
            const effScaleY = Number.isFinite(rawScaleY) && rawScaleY > 1e-9 ? rawScaleY : 1;
            const baseStyle = textData.style;
            const baseFontName = baseStyle?.font?.name?.trim() || null;
            const hasTextSourceConflict = Boolean(rawAudit?.textSourceConflict);
            const conflictFallbackText = rawAudit?.conflictRecoveryText
                ? stripInvisibleForVisibilityCheck(rawAudit.conflictRecoveryText)
                : '';
            const effectiveNormalizedText = normalizedText.length > 0 ? normalizedText : conflictFallbackText;
            if (!isEffectivelyVisible || (normalizedText.length === 0 && !hasTextSourceConflict && conflictFallbackText.length === 0)) {
                const fontSet = new Set();
                if (baseFontName)
                    fontSet.add(baseFontName);
                for (const r of textData.styleRuns ?? []) {
                    if (typeof r.length === 'number' && r.length > 0) {
                        const fn = r.style.font?.name?.trim();
                        if (fn)
                            fontSet.add(fn);
                    }
                }
                if (rawAudit) {
                    for (const df of rawAudit.declaredStyleFonts)
                        fontSet.add(df);
                }
                const reason = rel.visibility.status === 'HIDDEN_OWN'
                    ? 'HIDDEN_OWN'
                    : rel.visibility.status === 'HIDDEN_BY_ANCESTOR'
                        ? 'HIDDEN_BY_ANCESTOR'
                        : rel.visibility.status === 'ZERO_OPACITY'
                            ? 'ZERO_OPACITY'
                            : rel.visibility.status === 'CLIP_BASE_HIDDEN'
                                ? 'CLIP_BASE_HIDDEN'
                                : rel.visibility.status === 'CLIPPED_OUT_OF_BASE'
                                    ? 'CLIPPED_OUT_OF_BASE'
                                    : 'EMPTY_TEXT';
                // R6-004：可见空白文字层若原始 TySh/EngineData 本身存在结构畸形（如重复键、损坏或越界字体），严禁因空白豁免而静默放行！
                if (reason === 'EMPTY_TEXT' && isEffectivelyVisible && rawAudit?.malformed) {
                    hasParseDegraded = true;
                    hasHardTextRunOrDegenerateError = true;
                    textTransformOrRunDegradedCount += 1;
                    pushLossItem({
                        code: 'TEXT_STYLE_RUN_MALFORMED',
                        severity: 'HIGH',
                        category: 'TEXT_STYLE',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `可见空白文字层「${rel.layerName}」原始 TySh / EngineData 存在结构异常（${rawAudit.malformedReasons.join(', ')}），禁止静默放行。`,
                        recommendation: '人工复核该文字层原始描述符与字体声明。',
                    });
                    if (rawAudit.invalidFontRunCount > 0) {
                        lossCounts.textFontMissingVisible += 1;
                        missingFontLayerIds.push(rel.nodeId);
                        unresolvedFontReferences.push({
                            layerId: rel.nodeId,
                            layerPath: rel.layerPath,
                            reason: 'MISSING_FONT_NAME',
                            runCount: rawAudit.invalidFontRunCount,
                            reportedFontName: null,
                            visible: true,
                        });
                        pushLossItem({
                            code: 'TEXT_FONT_MISSING_OR_INVALID',
                            severity: 'HIGH',
                            category: 'FONT_INTEGRITY',
                            layerId: rel.nodeId,
                            layerPath: rel.layerPath,
                            layerName: rel.layerName,
                            visible: true,
                            detail: `可见空白文字层「${rel.layerName}」存在 ${rawAudit.invalidFontRunCount} 处越界或非法字体引用。`,
                            recommendation: '人工复核该文字层真实字体。',
                        });
                    }
                    for (const df of rawAudit.declaredStyleFonts)
                        recordFont(df, 'visible');
                }
                // R4 & R5-005：可见但文本为空/纯空白/纯不可见字符的文字层若携带像素缓存或生效蒙版/特效，仍须核验通道完整性与蒙版后有效视觉内容！
                const emptyTextHasMaskOrFxShaping = hasAnyActiveRasterMask ||
                    hasActiveVectorMask ||
                    rel.masks.ancestorHasActiveMaskOrEffect ||
                    rel.effectiveActiveEffects.length > 0 ||
                    rel.blendMode !== 'normal';
                if (reason === 'EMPTY_TEXT' &&
                    isEffectivelyVisible &&
                    rel.sourceBBox.width > 0 &&
                    rel.sourceBBox.height > 0 &&
                    Boolean(layer.rawData || layer.imageData)) {
                    const emptyTxtDec = tryDecodeLayerPixelsWithStatus(layer, rel.sourceBBox, pixelBudget);
                    const effEmptyStatus = worstPixelStatus(emptyTxtDec.status, nodeMaskPixelStatus);
                    nodePixelStatusById.set(rel.nodeId, effEmptyStatus);
                    if (emptyTxtDec.status === 'CORRUPT_CHANNEL_DATA' || emptyTxtDec.status === 'DECODE_FAILED') {
                        hasParseDegraded = true;
                        hasIncompleteRasterCoverage = true;
                        pushLossItem({
                            code: 'CHANNEL_DATA_CORRUPT',
                            severity: 'HIGH',
                            category: 'TEXT_STYLE',
                            layerId: rel.nodeId,
                            layerPath: rel.layerPath,
                            layerName: rel.layerName,
                            visible: true,
                            detail: `可见空白文字层附带像素通道损坏或截断（${emptyTxtDec.errorReason ?? emptyTxtDec.status}），禁止静默放行。`,
                            recommendation: '检查原 PSD 是否受损并在 Photoshop 中重新保存。',
                        });
                        if (rel.effectiveClippedBBox.width > 0 && rel.effectiveClippedBBox.height > 0) {
                            const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'STATIC_RASTER_LAYER');
                            ocrScanUnits.push({
                                unitId,
                                sectionId: computeProvisionalBandId(rel.effectiveClippedBBox),
                                sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                                unitKind: 'STATIC_RASTER_LAYER',
                                pixelVerificationStatus: effEmptyStatus,
                                sourceDigest,
                                pixelDigest: computeRawLayerDigest(layer),
                                contributorNodeIds: [rel.nodeId],
                                contributorLayerPaths: [rel.layerPath],
                                canvasRect: rel.effectiveClippedBBox,
                                pixelToCanvas: [1, 0, 0, 1, rel.effectiveClippedBBox.left, rel.effectiveClippedBBox.top],
                                priority: 'HIGH',
                                renderRecipeVersion: 'p02.v4',
                            });
                        }
                    }
                    else if (emptyTxtDec.status === 'SKIPPED_PIXEL_BUDGET') {
                        hasIncompleteRasterCoverage = true;
                        pushLossItem({
                            code: 'PIXEL_BUDGET_SKIPPED',
                            severity: 'MEDIUM',
                            category: 'TEXT_STYLE',
                            layerId: rel.nodeId,
                            layerPath: rel.layerPath,
                            layerName: rel.layerName,
                            visible: true,
                            detail: `可见空白文字层像素尺寸超出解码预算（${emptyTxtDec.errorReason}），已标覆盖 PARTIAL。`,
                            recommendation: '交由边车复核该图层像素。',
                        });
                        if (rel.effectiveClippedBBox.width > 0 && rel.effectiveClippedBBox.height > 0) {
                            const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'STATIC_RASTER_LAYER');
                            ocrScanUnits.push({
                                unitId,
                                sectionId: computeProvisionalBandId(rel.effectiveClippedBBox),
                                sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                                unitKind: 'STATIC_RASTER_LAYER',
                                pixelVerificationStatus: effEmptyStatus,
                                sourceDigest,
                                pixelDigest: computeRawLayerDigest(layer),
                                contributorNodeIds: [rel.nodeId],
                                contributorLayerPaths: [rel.layerPath],
                                canvasRect: rel.effectiveClippedBBox,
                                pixelToCanvas: [1, 0, 0, 1, rel.effectiveClippedBBox.left, rel.effectiveClippedBBox.top],
                                priority: 'HIGH',
                                renderRecipeVersion: 'p02.v4',
                            });
                        }
                    }
                    else if (rel.effectiveClippedBBox.width > 0 && rel.effectiveClippedBBox.height > 0 && emptyTxtDec.data) {
                        const pInfo = inspectPixelDataInCanvas(emptyTxtDec.data, rel.sourceBBox, rel.effectiveClippedBBox, computeRawLayerDigest(layer));
                        if (!pInfo.isFullyTransparent) {
                            markAncestorsHaveVisualContent(rel.parentId);
                            const emptyTextNeedsOcr = !pInfo.isUniformSolidColor || emptyTextHasMaskOrFxShaping || effEmptyStatus !== 'VERIFIED';
                            recordLayerCanvasCoverage(rel, rel.effectiveClippedBBox, emptyTextHasMaskOrFxShaping, emptyTxtDec.data, pInfo, false);
                            if (emptyTextNeedsOcr) {
                                const unitKind = emptyTextHasMaskOrFxShaping && pInfo.isUniformSolidColor
                                    ? 'MASKED_TEXT_STATIC'
                                    : 'STATIC_RASTER_LAYER';
                                const unitId = makeStableUnitId(sourceDigest, rel.nodeId, unitKind);
                                ocrScanUnits.push({
                                    unitId,
                                    sectionId: computeProvisionalBandId(rel.effectiveClippedBBox),
                                    sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                                    unitKind,
                                    pixelVerificationStatus: effEmptyStatus,
                                    sourceDigest,
                                    pixelDigest: pInfo.pixelDigest,
                                    contributorNodeIds: [rel.nodeId],
                                    contributorLayerPaths: [rel.layerPath],
                                    canvasRect: rel.effectiveClippedBBox,
                                    pixelToCanvas: [1, 0, 0, 1, rel.effectiveClippedBBox.left, rel.effectiveClippedBBox.top],
                                    priority: 'HIGH',
                                    renderRecipeVersion: 'p02.v4',
                                });
                                // R6-002：与普通栅格层共享静态合成场景贡献登记（覆盖半透明及透明边缘笔画拼字！）
                                registerUniformStaticContributor(rel, rel.effectiveClippedBBox, pInfo, effEmptyStatus, false);
                            }
                            else {
                                registerUniformStaticContributor(rel, rel.effectiveClippedBBox, pInfo, effEmptyStatus, true);
                            }
                        }
                    }
                }
                const fontBucket = reason === 'EMPTY_TEXT' ? 'empty' : 'hidden';
                for (const fn of fontSet)
                    recordFont(fn, fontBucket);
                excludedTextLayers.push({
                    layerId: rel.nodeId,
                    sourceLayerId: rel.sourceLayerId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    reason,
                    rawTextLength: rawText.length,
                    fonts: [...fontSet],
                    substitutesUsed,
                    bbox: rel.sourceBBox,
                });
            }
            else {
                markAncestorsHaveVisualContent(rel.parentId);
                // R2-011 & R3-010：结合原始 EngineData 预审计 + ag-psd 区间解析
                const rawRuns = textData.styleRuns && textData.styleRuns.length > 0
                    ? textData.styleRuns
                    : [{ length: rawText.length, style: {} }];
                const resolvedRuns = [];
                let cursor = 0;
                let styleRunMalformed = Boolean(rawAudit?.malformed);
                let declaredTotalLen = 0;
                let missingFontRunCount = 0;
                let layerNeedsRasterColorCheck = false;
                let hasNonRgbColorRisk = false;
                for (const run of rawRuns) {
                    if (typeof run.length !== 'number' ||
                        !Number.isFinite(run.length) ||
                        !Number.isInteger(run.length) ||
                        run.length < 0) {
                        styleRunMalformed = true;
                        continue;
                    }
                    declaredTotalLen += run.length;
                    if (run.length === 0 || cursor >= rawText.length) {
                        continue;
                    }
                    const startUtf16 = cursor;
                    const endUtf16 = Math.min(rawText.length, startUtf16 + run.length);
                    cursor = endUtf16;
                    if (endUtf16 <= startUtf16)
                        continue;
                    const textSlice = rawText.slice(startUtf16, endUtf16);
                    const meaningfulSlice = stripInvisibleForVisibilityCheck(textSlice);
                    const runFontName = run.style.font?.name?.trim() || baseFontName || null;
                    const fontMissing = meaningfulSlice.length > 0 && runFontName === null;
                    if (fontMissing)
                        missingFontRunCount += 1;
                    const rawSizeVal = run.style.fontSize ?? baseStyle?.fontSize;
                    const rawFontSize = typeof rawSizeVal === 'number' && Number.isFinite(rawSizeVal) ? Number(rawSizeVal.toFixed(2)) : null;
                    const rawEffSize = rawFontSize !== null ? rawFontSize * effScaleY : null;
                    if (rawEffSize !== null && (!Number.isFinite(rawEffSize) || rawEffSize <= 0 || rawEffSize > 1e6)) {
                        isDegenerateTransform = true;
                    }
                    const effectiveFontSize = rawEffSize !== null && Number.isFinite(rawEffSize) ? Number(rawEffSize.toFixed(2)) : null;
                    let fillColor = null;
                    let colorOrigin = 'UNRESOLVED';
                    if (run.style.fillColor) {
                        fillColor = resolveAgPsdColor(run.style.fillColor);
                        colorOrigin = fillColor ? 'EXPLICIT_RUN' : 'UNRESOLVED';
                    }
                    else if (baseStyle?.fillColor) {
                        fillColor = resolveAgPsdColor(baseStyle.fillColor);
                        colorOrigin = fillColor ? 'EXPLICIT_BASE' : 'UNRESOLVED';
                    }
                    else if (meaningfulSlice.length > 0) {
                        layerNeedsRasterColorCheck = true;
                    }
                    if (fillColor && (fillColor.colorSpace === 'CMYK' || fillColor.colorSpace === 'LAB')) {
                        hasNonRgbColorRisk = true;
                    }
                    resolvedRuns.push({
                        startUtf16,
                        endUtf16,
                        textSlice,
                        fontName: runFontName,
                        fontMissing,
                        rawFontSize,
                        effectiveFontSize,
                        fillColor,
                        colorOrigin,
                        tracking: run.style.tracking ?? baseStyle?.tracking ?? null,
                        leading: run.style.leading ?? baseStyle?.leading ?? null,
                        fauxBold: Boolean(run.style.fauxBold ?? baseStyle?.fauxBold),
                        fauxItalic: Boolean(run.style.fauxItalic ?? baseStyle?.fauxItalic),
                        horizontalScale: run.style.horizontalScale ?? baseStyle?.horizontalScale ?? 1,
                        verticalScale: run.style.verticalScale ?? baseStyle?.verticalScale ?? 1,
                        baselineShift: run.style.baselineShift ?? baseStyle?.baselineShift ?? 0,
                        strokeFlag: Boolean(run.style.strokeFlag ?? baseStyle?.strokeFlag),
                        underline: Boolean(run.style.underline ?? baseStyle?.underline),
                        strikethrough: Boolean(run.style.strikethrough ?? baseStyle?.strikethrough),
                    });
                }
                if (cursor < rawText.length) {
                    // 若显式存在 styleRuns 但总声明长度不足覆盖原文（R3-010），必须标记畸形！
                    if (textData.styleRuns && textData.styleRuns.length > 0) {
                        styleRunMalformed = true;
                    }
                    const tailSlice = rawText.slice(cursor);
                    const meaningfulTail = stripInvisibleForVisibilityCheck(tailSlice);
                    const tailFont = baseFontName;
                    const fontMissing = meaningfulTail.length > 0 && tailFont === null;
                    if (fontMissing)
                        missingFontRunCount += 1;
                    const rawFontSize = typeof baseStyle?.fontSize === 'number' && Number.isFinite(baseStyle.fontSize)
                        ? Number(baseStyle.fontSize.toFixed(2))
                        : null;
                    const fillColor = baseStyle?.fillColor ? resolveAgPsdColor(baseStyle.fillColor) : null;
                    if (!fillColor && meaningfulTail.length > 0)
                        layerNeedsRasterColorCheck = true;
                    if (fillColor && (fillColor.colorSpace === 'CMYK' || fillColor.colorSpace === 'LAB')) {
                        hasNonRgbColorRisk = true;
                    }
                    resolvedRuns.push({
                        startUtf16: cursor,
                        endUtf16: rawText.length,
                        textSlice: tailSlice,
                        fontName: tailFont,
                        fontMissing,
                        rawFontSize,
                        effectiveFontSize: rawFontSize !== null ? Number((rawFontSize * effScaleY).toFixed(2)) : null,
                        fillColor,
                        colorOrigin: fillColor ? 'EXPLICIT_BASE' : 'UNRESOLVED',
                        tracking: baseStyle?.tracking ?? null,
                        leading: baseStyle?.leading ?? null,
                        fauxBold: Boolean(baseStyle?.fauxBold),
                        fauxItalic: Boolean(baseStyle?.fauxItalic),
                        horizontalScale: baseStyle?.horizontalScale ?? 1,
                        verticalScale: baseStyle?.verticalScale ?? 1,
                        baselineShift: baseStyle?.baselineShift ?? 0,
                        strokeFlag: Boolean(baseStyle?.strokeFlag),
                        underline: Boolean(baseStyle?.underline),
                        strikethrough: Boolean(baseStyle?.strikethrough),
                    });
                }
                // R5-009 / R5-013 / R6-006 / R6-007 / R6-008 / R6-009 / R7-004 / R7-006 / R7-010 / R8-013 / R8-014：按原始 EngineData 完整审计对齐 resolvedRuns！
                let finalRuns = resolvedRuns;
                if (rawAudit) {
                    const aligned = alignResolvedRunsWithRawAudit(resolvedRuns, rawAudit, rawText);
                    finalRuns = aligned.alignedRuns;
                    missingFontRunCount =
                        aligned.overrideMissingFontCount !== undefined
                            ? aligned.overrideMissingFontCount
                            : Math.max(finalRuns.filter((r) => r.fontMissing).length + aligned.trailingInvalidRunCount, rawAudit.invalidFontRunCount);
                }
                else if (rawEngineAudits.auditScanAborted || rawAuditBinding.bindingIncomplete) {
                    styleRunMalformed = true;
                    finalRuns = resolvedRuns.map((run) => ({
                        ...run,
                        fontName: null,
                        fontMissing: stripInvisibleForVisibilityCheck(run.textSlice).length > 0 || run.textSlice.length > 0,
                    }));
                    missingFontRunCount = Math.max(1, finalRuns.filter((r) => r.fontMissing).length);
                }
                if ((textData.styleRuns && textData.styleRuns.length > 0 && declaredTotalLen > rawText.length + 1) ||
                    finalRuns.map((r) => r.textSlice).join('') !== rawText) {
                    styleRunMalformed = true;
                }
                if (styleRunMalformed) {
                    hasParseDegraded = true;
                    hasHardTextRunOrDegenerateError = true;
                    textTransformOrRunDegradedCount += 1;
                    const extraRawReasons = rawAudit && rawAudit.malformedReasons.length > 0 ? `；原始 EngineData: ${rawAudit.malformedReasons.join(', ')}` : '';
                    const conflictHint = hasTextSourceConflict
                        ? `；Txt 描述文字「${conflictFallbackText.slice(0, 24)}」与 EngineData 文本冲突`
                        : '';
                    pushLossItem({
                        code: 'TEXT_STYLE_RUN_MALFORMED',
                        severity: 'HIGH',
                        category: 'TEXT_STYLE',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `活字层「${effectiveNormalizedText.slice(0, 24)}」的 styleRuns / TySh 描述符结构畸形、字体索引越界或文本来源冲突（rawLen=${rawText.length}, declaredSum=${declaredTotalLen}${conflictHint}${extraRawReasons}），已兜底保全字符并阻断自动放行。`,
                        recommendation: '人工复核该文字层原始样式、字体与字号，防止商用字体丢失或排版失真。',
                    });
                }
                // R3-004 & R6-001：可见文字层存在像素通道时，核验通道完整性并按真实有效 Alpha 登记覆盖（禁止全透明/单点缓存充当整画布覆盖！）
                const hasTextPixelData = rel.sourceBBox.width > 0 && rel.sourceBBox.height > 0 && Boolean(layer.rawData || layer.imageData);
                const textDecode = hasTextPixelData
                    ? tryDecodeLayerPixelsWithStatus(layer, rel.sourceBBox, pixelBudget)
                    : { status: 'VERIFIED', data: undefined, errorReason: null };
                const textPixelData = textDecode.data;
                nodePixelStatusById.set(rel.nodeId, worstPixelStatus(textDecode.status, nodeMaskPixelStatus));
                const textPixelInfo = textPixelData &&
                    textDecode.status === 'VERIFIED' &&
                    rel.effectiveClippedBBox.width > 0 &&
                    rel.effectiveClippedBBox.height > 0
                    ? inspectPixelDataInCanvas(textPixelData, rel.sourceBBox, rel.effectiveClippedBBox, null)
                    : null;
                const textHasShapingMask = hasAnyActiveRasterMask || hasActiveVectorMask || rel.masks.ancestorHasActiveMaskOrEffect;
                recordLayerCanvasCoverage(rel, rel.effectiveClippedBBox, textHasShapingMask, textPixelData, textPixelInfo, false);
                if (hasTextPixelData) {
                    if (textDecode.status === 'CORRUPT_CHANNEL_DATA' || textDecode.status === 'DECODE_FAILED') {
                        hasParseDegraded = true;
                        hasIncompleteRasterCoverage = true;
                        pushLossItem({
                            code: 'CHANNEL_DATA_CORRUPT',
                            severity: 'HIGH',
                            category: 'TEXT_STYLE',
                            layerId: rel.nodeId,
                            layerPath: rel.layerPath,
                            layerName: rel.layerName,
                            visible: true,
                            detail: `可见文字层像素缓存通道损坏或截断（${textDecode.errorReason ?? textDecode.status}），禁止视为完整无损文件。`,
                            recommendation: '检查原 PSD 是否受损并在 Photoshop 中重新保存。',
                        });
                    }
                    else if (textDecode.status === 'SKIPPED_PIXEL_BUDGET') {
                        hasIncompleteRasterCoverage = true;
                        pushLossItem({
                            code: 'PIXEL_BUDGET_SKIPPED',
                            severity: 'MEDIUM',
                            category: 'TEXT_STYLE',
                            layerId: rel.nodeId,
                            layerPath: rel.layerPath,
                            layerName: rel.layerName,
                            visible: true,
                            detail: `可见文字层像素尺寸 ${rel.sourceBBox.width}×${rel.sourceBBox.height} 超出像素解码预算（${textDecode.errorReason}），已标覆盖 PARTIAL。`,
                            recommendation: '交由边车复核超大尺寸文字层边界与像素。',
                        });
                    }
                }
                if (textPixelData) {
                    const px = textPixelData.width * textPixelData.height;
                    if (pixelBudget.retainedCachePixels + px <= MAX_RETAINED_ALPHA_CACHE_PIXELS) {
                        bucketAPixelsByNodeId.set(rel.nodeId, { data: textPixelData, bbox: rel.sourceBBox });
                        if (node.hasVisualClippedChildren || rel.clippedChildIds.length > 0) {
                            clipBasePixelsByNodeId.set(rel.nodeId, { data: textPixelData, bbox: rel.sourceBBox });
                        }
                        pixelBudget.retainedCachePixels += px;
                    }
                }
                if (layerNeedsRasterColorCheck &&
                    rel.effectiveActiveEffects.length === 0 &&
                    rel.blendMode === 'normal' &&
                    !hasBinaryReadTruncation &&
                    textDecode.status === 'VERIFIED' &&
                    textPixelData) {
                    const pInfo = textPixelInfo ?? inspectPixelDataInCanvas(textPixelData, rel.sourceBBox, rel.effectiveClippedBBox, null);
                    if (pInfo.inferredOpaqueColorHex && pInfo.inferredOpaqueRgb) {
                        const [r, g, b] = pInfo.inferredOpaqueRgb;
                        const inferredColor = {
                            colorSpace: 'RGB',
                            r,
                            g,
                            b,
                            a: 1,
                            hex: pInfo.inferredOpaqueColorHex,
                            iccCalibrated: true,
                        };
                        for (const run of finalRuns) {
                            if (!run.fillColor && stripInvisibleForVisibilityCheck(run.textSlice).length > 0) {
                                run.fillColor = inferredColor;
                                run.colorOrigin = 'RASTER_INFERRED';
                            }
                        }
                    }
                }
                const hasUnresolvedColor = finalRuns.some((r) => stripInvisibleForVisibilityCheck(r.textSlice).length > 0 && r.colorOrigin === 'UNRESOLVED');
                if (hasUnresolvedColor) {
                    unresolvedTextColorCount += 1;
                    lossCounts.textColorUnresolvedVisible += 1;
                    pushLossItem({
                        code: 'TEXT_COLOR_UNRESOLVED',
                        severity: 'MEDIUM',
                        category: 'TEXT_STYLE',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `可见活字层「${effectiveNormalizedText.slice(0, 24)}」缺失显式 fillColor 且无法从无特效完全不透明单色像素唯一反推颜色，渲染禁止默继承父级字色。`,
                        recommendation: '在人工确认卡中核验原稿字色并显式补齐。',
                    });
                }
                if (hasNonRgbColorRisk) {
                    pushLossItem({
                        code: 'UNCONVERTED_NON_RGB_COLOR',
                        severity: 'MEDIUM',
                        category: 'COLOR_SPACE',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `活字层包含未经过 ICC 色彩管理的非 RGB 颜色（CMYK/LAB），直转 HEX 存在色差风险。`,
                        recommendation: '按 ICC 配置文件校准为 sRGB 后再进入 HTML 渲染。',
                    });
                }
                // 合并有效区间字体 + 原始 EngineData 恢复的商用字体（R3-010 & R5-009/013：越界字体区间已剥离假回落字体，不污染 activeRunFonts！）
                const activeRunFonts = new Set();
                for (const r of finalRuns) {
                    if (r.fontName && !r.fontMissing && r.textSlice.length > 0) {
                        activeRunFonts.add(r.fontName);
                    }
                }
                if (rawAudit) {
                    for (const df of rawAudit.declaredStyleFonts) {
                        activeRunFonts.add(df);
                    }
                }
                for (const fn of activeRunFonts)
                    recordFont(fn, 'visible');
                const hasMissingFontRun = missingFontRunCount > 0 || activeRunFonts.size === 0;
                const effectiveMissingRuns = missingFontRunCount > 0 ? missingFontRunCount : activeRunFonts.size === 0 ? 1 : 0;
                if (hasMissingFontRun) {
                    lossCounts.textFontMissingVisible += 1;
                    missingFontLayerIds.push(rel.nodeId);
                    unresolvedFontReferences.push({
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        reason: 'MISSING_FONT_NAME',
                        runCount: effectiveMissingRuns,
                        reportedFontName: null,
                        visible: true,
                    });
                    pushLossItem({
                        code: 'TEXT_FONT_MISSING_OR_INVALID',
                        severity: 'HIGH',
                        category: 'FONT_INTEGRITY',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `可见活字层「${effectiveNormalizedText.slice(0, 24)}」存在 ${effectiveMissingRuns} 处缺失或无效字体名称的文字区间，禁止绕过字体版权审计。`,
                        recommendation: '必须人工核验原稿真实字体或显式签核目标开源字体。',
                    });
                }
                if (substitutesUsed) {
                    lossCounts.textSubstitutesUsedVisible += 1;
                    substitutedTextLayerIds.push(rel.nodeId);
                    unresolvedFontReferences.push({
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        reason: 'SUBSTITUTES_USED',
                        runCount: 1,
                        reportedFontName: [...activeRunFonts][0] ?? null,
                        visible: true,
                    });
                    pushLossItem({
                        code: 'FONT_SUBSTITUTES_USED',
                        severity: 'HIGH',
                        category: 'FONT_INTEGRITY',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `可见活字层「${effectiveNormalizedText.slice(0, 24)}」原始 TySh 明确标记 substitutesUsed=true（声称字体: ${[...activeRunFonts].join(', ') || '未知'}），历史上已发生过系统替字。`,
                        recommendation: '核对原稿视觉呈现与实际字符集，禁止仅凭声称字体名自动映射。',
                    });
                }
                // 段落区间还原
                const resolvedParagraphRuns = [];
                let pCursor = 0;
                const rawParaRuns = textData.paragraphStyleRuns && textData.paragraphStyleRuns.length > 0
                    ? textData.paragraphStyleRuns
                    : [{ length: rawText.length, style: textData.paragraphStyle ?? {} }];
                for (const pr of rawParaRuns) {
                    if (typeof pr.length !== 'number' ||
                        !Number.isFinite(pr.length) ||
                        !Number.isInteger(pr.length) ||
                        pr.length <= 0) {
                        continue;
                    }
                    if (pCursor >= rawText.length)
                        continue;
                    const startUtf16 = pCursor;
                    const endUtf16 = Math.min(rawText.length, startUtf16 + pr.length);
                    pCursor = endUtf16;
                    if (endUtf16 <= startUtf16)
                        continue;
                    resolvedParagraphRuns.push({
                        startUtf16,
                        endUtf16,
                        justification: pr.style.justification ?? textData.paragraphStyle?.justification ?? 'unknown',
                    });
                }
                if (pCursor < rawText.length) {
                    resolvedParagraphRuns.push({
                        startUtf16: pCursor,
                        endUtf16: rawText.length,
                        justification: textData.paragraphStyle?.justification ?? 'unknown',
                    });
                }
                const meaningfulRuns = finalRuns.filter((r) => stripInvisibleForVisibilityCheck(r.textSlice).length > 0);
                const primaryRun = meaningfulRuns[0] ?? finalRuns[0];
                const effSizes = meaningfulRuns
                    .map((r) => r.effectiveFontSize)
                    .filter((s) => s !== null);
                const distinctSizes = new Set(effSizes);
                const distinctColors = new Set(meaningfulRuns
                    .map((r) => r.fillColor
                    ? `${r.fillColor.colorSpace}|${r.fillColor.hex ?? JSON.stringify(r.fillColor.rawChannels ?? {})}|a=${r.fillColor.a}`
                    : null)
                    .filter((k) => Boolean(k)));
                const orientation = textData.orientation === 'vertical' ? 'vertical' : 'horizontal';
                const justification = textData.paragraphStyle?.justification ?? resolvedParagraphRuns[0]?.justification ?? 'unknown';
                const warpStyle = textData.warp?.style && textData.warp.style !== 'none' ? textData.warp.style : null;
                const onPath = isRealTextOnPath(textData);
                const hasEffectiveTextEffects = rel.effectiveActiveEffects.length > 0;
                const hasTransformDistortion = isDegenerateTransform || isMirrored || isSkewed;
                const subtleCssOnly = hasEffectiveTextEffects &&
                    warpStyle === null &&
                    !onPath &&
                    !hasTransformDistortion &&
                    isSubtleCssApproximableTextEffects(layer.effects, rel.effectiveActiveEffects);
                const cssApproximationRisk = hasEffectiveTextEffects || warpStyle !== null || onPath || hasTransformDistortion;
                if (hasTransformDistortion) {
                    if (!styleRunMalformed) {
                        textTransformOrRunDegradedCount += 1;
                    }
                    if (isDegenerateTransform) {
                        hasHardTextRunOrDegenerateError = true;
                        if (transformInvalid)
                            hasParseDegraded = true;
                    }
                    const tags = [];
                    if (transformInvalid)
                        tags.push('含非有限NaN/Infinity参数');
                    if (isDegenerateTransform)
                        tags.push('退化奇异矩阵(det≈0)');
                    if (isMirrored)
                        tags.push('镜像翻转(det<0)');
                    if (isSkewed)
                        tags.push('非正交斜切(skew)');
                    pushLossItem({
                        code: 'TEXT_TRANSFORM_DISTORTION',
                        severity: isDegenerateTransform || isMirrored ? 'HIGH' : 'MEDIUM',
                        category: 'TEXT_STYLE',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `活字层「${normalizedText.slice(0, 20)}」携带非常规 6 参数仿射变换 [${fullTransform.map((v) => Number(v.toFixed(4))).join(', ')}]（${tags.join(' + ')}），严禁当作常规平面文字直接放行。`,
                        recommendation: '在渲染层保留完整 CSS matrix(...) 变换或交由人工审阅对比预览。',
                    });
                }
                if (hasEffectiveTextEffects) {
                    lossCounts.layerEffectLayersVisible += 1;
                    for (const ef of rel.effectiveActiveEffects) {
                        lossCounts.effectBreakdownVisible[ef] += 1;
                    }
                }
                if (hasEffectiveTextEffects || warpStyle !== null || onPath) {
                    lossCounts.textWithEffectsOrWarpVisible += 1;
                    const parts = [];
                    if (hasEffectiveTextEffects)
                        parts.push(`样式(${rel.effectiveActiveEffects.join(', ')})`);
                    if (warpStyle)
                        parts.push(`变形(${warpStyle})`);
                    if (onPath)
                        parts.push('路径文字');
                    pushLossItem({
                        code: subtleCssOnly ? 'TEXT_EFFECT_CSS_APPROXIMABLE' : 'TEXT_EFFECT_COMPLEX_OR_WARP',
                        severity: subtleCssOnly ? 'MEDIUM' : 'HIGH',
                        category: 'TEXT_STYLE',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `活字层带生效特效/变形：${parts.join(' + ')}（文本：「${normalizedText.slice(0, 24)}」）。`,
                        recommendation: subtleCssOnly
                            ? '单层基础投影可尝试 CSS text-shadow 近似，并在渲染后做视觉对比抽检。'
                            : '按 v2.2.1 桶 B-降级弹出特效大标题对比卡，由人工决定 CSS 近似或锁定静态艺术字。',
                    });
                }
                if (orientation === 'vertical' || Math.abs(rotationDeg) > 1.5) {
                    lossCounts.verticalOrRotatedTextVisible += 1;
                    pushLossItem({
                        code: 'VERTICAL_OR_ROTATED_TEXT',
                        severity: 'MEDIUM',
                        category: 'TEXT_STYLE',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `${orientation === 'vertical' ? '竖排文字' : ''}${orientation === 'vertical' && Math.abs(rotationDeg) > 1.5 ? ' + ' : ''}${Math.abs(rotationDeg) > 1.5 ? `旋转 ${rotationDeg}°` : ''}（文本：「${normalizedText.slice(0, 20)}」）。`,
                        recommendation: '渲染层显式设置 writing-mode / transform 并复核零切字边界。',
                    });
                }
                // 若可见活字层自身挂载生效像素蒙版、真实蒙版、矢量蒙版或图案叠加（可从色块活字雕出隐藏静态文字），强制纳入 OCR 扫描！
                if (hasAnyActiveRasterMask ||
                    hasActiveVectorMask ||
                    rel.effectiveActiveEffects.includes('patternOverlay')) {
                    const txtMaskBox = (rel.masks.userMask?.enabled && rel.masks.userMask.defaultColor === 0 ? rel.masks.userMask.bbox : null) ??
                        (rel.masks.realMask?.enabled && rel.masks.realMask.defaultColor === 0 ? rel.masks.realMask.bbox : null);
                    const txtScanRect = rel.effectiveClippedBBox.width > 0 && rel.effectiveClippedBBox.height > 0
                        ? rel.effectiveClippedBBox
                        : txtMaskBox && txtMaskBox.width > 0 && txtMaskBox.height > 0
                            ? clipBBoxToCanvas(txtMaskBox, canvasWidth, canvasHeight)
                            : {
                                left: 0,
                                top: 0,
                                right: canvasWidth,
                                bottom: canvasHeight,
                                width: canvasWidth,
                                height: canvasHeight,
                            };
                    if (txtScanRect.width > 0 && txtScanRect.height > 0) {
                        const effectiveTextPixelStatus = worstPixelStatus(textDecode.status, nodeMaskPixelStatus);
                        const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'MASKED_TEXT_STATIC');
                        const txtDigest = computeRawLayerDigest(layer) ??
                            crypto
                                .createHash('sha256')
                                .update(`MASKED_TEXT|${rel.nodeId}|${rel.geometryFingerprint}`)
                                .digest('hex');
                        ocrScanUnits.push({
                            unitId,
                            sectionId: computeProvisionalBandId(txtScanRect),
                            sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                            unitKind: 'MASKED_TEXT_STATIC',
                            pixelVerificationStatus: effectiveTextPixelStatus,
                            sourceDigest,
                            pixelDigest: txtDigest,
                            contributorNodeIds: [rel.nodeId],
                            contributorLayerPaths: [rel.layerPath],
                            canvasRect: txtScanRect,
                            pixelToCanvas: [1, 0, 0, 1, txtScanRect.left, txtScanRect.top],
                            priority: 'HIGH',
                            renderRecipeVersion: 'p02.v4',
                        });
                        // R8-003：带生效蒙版/图案叠加的可见活字同样参与跨图层静态合成场景总覆盖，确保与蒙版栅格/蒙版空白文字具备等价场景扫雷！
                        retainedSolidStaticContributors.push({
                            nodeId: rel.nodeId,
                            layerPath: rel.layerPath,
                            bbox: txtScanRect,
                            solidHex: null,
                            isFullCanvas: false,
                            isFullyOpaque: false,
                            isTransparent: false,
                            pixelVerificationStatus: effectiveTextPixelStatus,
                            digest: txtDigest,
                        });
                    }
                }
                bucketA.push({
                    layerId: rel.nodeId,
                    sourceLayerId: rel.sourceLayerId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    compilationStrategy: cssApproximationRisk ? 'CSS_APPROXIMATION_PENDING' : 'EDITABLE_TEXT',
                    text: rawText,
                    normalizedText: effectiveNormalizedText,
                    primaryFont: primaryRun ? primaryRun.fontName : ([...activeRunFonts][0] ?? null),
                    fonts: [...activeRunFonts],
                    hasMissingFontRun,
                    missingFontRunCount: effectiveMissingRuns,
                    substitutesUsed,
                    rawFontSize: primaryRun?.rawFontSize ?? null,
                    effectiveFontSize: primaryRun?.effectiveFontSize ?? null,
                    minEffectiveFontSize: effSizes.length > 0 ? Math.min(...effSizes) : null,
                    maxEffectiveFontSize: effSizes.length > 0 ? Math.max(...effSizes) : null,
                    hasMixedFonts: activeRunFonts.size > 1,
                    hasMixedFontSizes: distinctSizes.size > 1,
                    hasMixedColors: distinctColors.size > 1,
                    transform: fullTransform,
                    scaleX,
                    scaleY,
                    rotationDeg,
                    isMirrored,
                    isSkewed,
                    isDegenerateTransform,
                    color: primaryRun?.fillColor ?? null,
                    colorOrigin: primaryRun?.colorOrigin ?? 'UNRESOLVED',
                    runs: finalRuns,
                    paragraphRuns: resolvedParagraphRuns,
                    styleRunMalformed,
                    bbox: rel.sourceBBox,
                    canvasClippedBBox: rel.effectiveClippedBBox,
                    orientation,
                    justification,
                    isTemplateSample: true,
                    hasEffects: hasEffectiveTextEffects,
                    rawEffectsPresent: rel.rawEffectsPresent,
                    activeEffects: rel.effectiveActiveEffects,
                    cssApproximationRisk,
                    warpStyle,
                    isClippingBase: node.hasVisualClippedChildren,
                    clipping: rel.clipBaseId !== null,
                    clipBaseLayerId: rel.clipBaseId,
                    blendMode: rel.blendMode,
                    opacity: rel.visibility.effectiveOpacity,
                    fillOpacity: rel.visibility.fillOpacity,
                    visibilityStatus: rel.visibility.status,
                });
            }
        }
        // ==================== 2. 智能对象 -> 桶 B + 严格内嵌实证 + 重复 ID 对称审计 + 嵌套替字独立计账（R3-008 / R3-015 / R3-029 / R8-005 / R9-005 / R9-013） ====================
        if (hasSmartObjDesc && layer.placedLayer) {
            const placed = layer.placedLayer;
            const hasNonAffineOrWarp = isPlacedTransformNonAffine(placed);
            const activeSmartFilters = extractSmartFilters(placed);
            const linkedFileList = linkedFilesById.get(placed.id);
            const hasAnyLinkedFile = Boolean(linkedFileList && linkedFileList.length > 0);
            const contentKind = placed.external
                ? 'LINKED'
                : hasAnyLinkedFile
                    ? 'EMBEDDED'
                    : 'UNKNOWN';
            if (!isEffectivelyVisible) {
                lossCounts.smartObjectsHidden += 1;
                pushLossItem({
                    code: hasNonAffineOrWarp ? 'SMART_OBJECT_NON_AFFINE_WARP' : 'SMART_OBJECT',
                    severity: 'INFO',
                    category: 'SMART_OBJECT',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: false,
                    detail: `隐藏智能对象（sourceId=${placed.id}，类型=${placed.type}）。`,
                    recommendation: '当前不可见；如后续开启显示需重新审阅与扫雷。',
                });
            }
            else {
                markAncestorsHaveVisualContent(rel.parentId);
                lossCounts.smartObjectsVisible += 1;
                const sharedIds = visibleSmartObjectNodesBySourceId.get(placed.id) ?? [rel.nodeId];
                const embeddedGroup = contentKind === 'LINKED'
                    ? {
                        entry: makeEmptyEmbeddedEntry('UNAVAILABLE_EXTERNAL_LINKED', 0, { nestedHasExternalLinked: true }),
                        hasAmbiguousDuplicateId: false,
                        distinctVariantCount: 0,
                        canonicalLinkedName: undefined,
                    }
                    : inspectEmbedded
                        ? inspectLinkedFilesGroup(linkedFileList, embeddedBudget, pixelBudget, 0, new Set(), embeddedCache, linkedDigestCache)
                        : {
                            entry: makeEmptyEmbeddedEntry('UNAVAILABLE_NO_EMBEDDED_DATA', 0, { nestedHasUnavailableData: true }),
                            hasAmbiguousDuplicateId: false,
                            distinctVariantCount: 0,
                            canonicalLinkedName: undefined,
                        };
                const embeddedInfo = embeddedGroup.entry;
                if (embeddedGroup.hasAmbiguousDuplicateId) {
                    // R9-005：同一 linkedFiles ID 指向多个不同内嵌载荷，严禁后写覆盖或纯色豁免！
                    hasParseDegraded = true;
                    hasHardTextRunOrDegenerateError = true;
                    pushLossItem({
                        code: 'SMART_OBJECT_UNRESOLVED_CONTENT',
                        severity: 'HIGH',
                        category: 'SMART_OBJECT',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `智能对象「${rel.layerName}」引用的 sourceId=${placed.id} 在 linkedFiles 中存在 ${embeddedGroup.distinctVariantCount} 份不同内容载荷，已合并全部可恢复字体证据、禁止纯色豁免并阻断自动放行。`,
                        recommendation: '人工拆解核验重复 linkedFiles 载荷并在 Photoshop 中重新打包。',
                    });
                }
                for (const nf of embeddedInfo.nestedFonts) {
                    recordFont(nf, 'smartObjectNested');
                }
                if (embeddedInfo.nestedMissingFontRunCount > 0) {
                    lossCounts.textFontMissingVisible += 1;
                    missingFontLayerIds.push(rel.nodeId);
                    unresolvedFontReferences.push({
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        reason: 'MISSING_FONT_NAME',
                        runCount: embeddedInfo.nestedMissingFontRunCount,
                        reportedFontName: null,
                        visible: true,
                        fromSmartObjectNested: true,
                    });
                    pushLossItem({
                        code: 'TEXT_FONT_MISSING_OR_INVALID',
                        severity: 'HIGH',
                        category: 'FONT_INTEGRITY',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `内嵌智能对象「${rel.layerName}」内部检出 ${embeddedInfo.nestedMissingFontRunCount} 处缺失字体名的可见文字区间，禁止绕过字体审核。`,
                        recommendation: '拆解该智能对象并核验嵌套文字真实字体与版权。',
                    });
                }
                // R3-015：同一智能对象内多个替字层保留各自独立标识，不被折叠为 1
                if (embeddedInfo.nestedSubstitutedEntries.length > 0) {
                    lossCounts.textSubstitutesUsedVisible += embeddedInfo.nestedSubstitutedEntries.length;
                    for (let si = 0; si < embeddedInfo.nestedSubstitutedEntries.length; si += 1) {
                        const se = embeddedInfo.nestedSubstitutedEntries[si];
                        const nestedSubId = `${rel.nodeId}::nested#${si + 1}`;
                        substitutedTextLayerIds.push(nestedSubId);
                        unresolvedFontReferences.push({
                            layerId: rel.nodeId,
                            layerPath: `${rel.layerPath} >> ${se.nestedPath}`,
                            reason: 'SUBSTITUTES_USED',
                            runCount: 1,
                            reportedFontName: se.reportedFontName,
                            visible: true,
                            fromSmartObjectNested: true,
                        });
                    }
                    pushLossItem({
                        code: 'FONT_SUBSTITUTES_USED',
                        severity: 'HIGH',
                        category: 'FONT_INTEGRITY',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `内嵌智能对象「${rel.layerName}」内部有 ${embeddedInfo.nestedSubstitutedEntries.length} 个可见活字层携带 substitutesUsed=true 替字历史。`,
                        recommendation: '人工对比嵌套智能对象视觉呈现并核验替字影响。',
                    });
                }
                const semanticRole = inferSmartObjectSemanticRole(rel.layerPath, embeddedGroup.canonicalLinkedName, embeddedInfo.nestedVisibleTextCount);
                const soDecode = tryDecodeLayerPixelsWithStatus(layer, rel.sourceBBox, pixelBudget);
                const effectiveSoPixelStatus = worstPixelStatus(soDecode.status, nodeMaskPixelStatus);
                nodePixelStatusById.set(rel.nodeId, effectiveSoPixelStatus);
                const soRawDigest = computeRawLayerDigest(layer);
                const soPixelStats = effectiveSoPixelStatus === 'VERIFIED' && soDecode.status === 'VERIFIED'
                    ? inspectPixelDataInCanvas(soDecode.data, rel.sourceBBox, rel.effectiveClippedBBox, soRawDigest)
                    : {
                        decoded: false,
                        isFullyTransparent: false,
                        isUniformSolidColor: false,
                        isUniformSemiTransparent: false,
                        isUniformVisibleColor: false,
                        visibleColorHex: null,
                        visiblePixelBBox: null,
                        isAllPixelsOpaque: false,
                        solidColorHex: null,
                        nonTransparentPixelCount: 0,
                        inferredOpaqueColorHex: null,
                        inferredOpaqueRgb: null,
                        pixelDigest: soRawDigest,
                    };
                if (soDecode.data && (node.hasVisualClippedChildren || rel.clippedChildIds.length > 0)) {
                    const px = soDecode.data.width * soDecode.data.height;
                    if (pixelBudget.retainedCachePixels + px <= MAX_RETAINED_ALPHA_CACHE_PIXELS) {
                        clipBasePixelsByNodeId.set(rel.nodeId, { data: soDecode.data, bbox: rel.sourceBBox });
                        pixelBudget.retainedCachePixels += px;
                    }
                }
                const soHasAnyShapingMask = hasActiveVectorMask || hasAnyActiveRasterMask || rel.masks.ancestorHasActiveMaskOrEffect;
                if (soDecode.status === 'CORRUPT_CHANNEL_DATA' || soDecode.status === 'DECODE_FAILED') {
                    hasParseDegraded = true;
                    hasIncompleteRasterCoverage = true;
                    pushLossItem({
                        code: 'CHANNEL_DATA_CORRUPT',
                        severity: 'HIGH',
                        category: 'SMART_OBJECT',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `智能对象预览通道损坏或截断（${soDecode.errorReason ?? soDecode.status}），禁止基于预览授予无字豁免。`,
                        recommendation: '在 Photoshop 中重新保存智能对象预览或交边车完整解包。',
                    });
                }
                else if (soDecode.status === 'SKIPPED_PIXEL_BUDGET') {
                    hasIncompleteRasterCoverage = true;
                    pushLossItem({
                        code: 'PIXEL_BUDGET_SKIPPED',
                        severity: 'MEDIUM',
                        category: 'SMART_OBJECT',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `智能对象预览像素超出单层/累计解码预算（${soDecode.errorReason}），已纳入 OCR 扫雷并将覆盖标为 PARTIAL。`,
                        recommendation: '交由边车或外部 OCR 实际校验内容。',
                    });
                }
                // R3-008：必须同时证明外层预览纯色/透明 AND 内嵌内容自身经像素实证纯色/全透明（nestedContentProvenBlank=true）！
                const previewPixelsProvenBlank = effectiveSoPixelStatus === 'VERIFIED' &&
                    soPixelStats.decoded &&
                    (soPixelStats.isFullyTransparent || soPixelStats.isUniformSolidColor);
                const soHasMaskOrFxShaping = hasActiveVectorMask ||
                    hasAnyActiveRasterMask ||
                    rel.masks.ancestorHasActiveMaskOrEffect ||
                    rel.effectiveActiveEffects.length > 0 ||
                    rel.blendMode !== 'normal';
                const canExemptSmartObject = contentKind === 'EMBEDDED' &&
                    embeddedInfo.nestedStatus === 'RASTER_ONLY' &&
                    !embeddedInfo.nestedHasFailure &&
                    !embeddedInfo.nestedHasText &&
                    !embeddedInfo.nestedHitDepthOrBudgetLimit &&
                    !embeddedInfo.nestedHasExternalLinked &&
                    !embeddedInfo.nestedHasUnavailableData &&
                    embeddedInfo.nestedContentProvenBlank &&
                    previewPixelsProvenBlank &&
                    !soHasMaskOrFxShaping &&
                    activeSmartFilters.length === 0 &&
                    !hasNonAffineOrWarp &&
                    rel.effectiveClippedBBox.width > 0 &&
                    rel.effectiveClippedBBox.height > 0;
                const resolutionRequired = !canExemptSmartObject;
                recordLayerCanvasCoverage(rel, rel.effectiveClippedBBox, soHasAnyShapingMask, soDecode.data, soPixelStats, false);
                if (resolutionRequired) {
                    unresolvedSmartObjectCount += 1;
                }
                else if (!soPixelStats.isFullyTransparent) {
                    // 即使单层智能对象内嵌与预览均纯色，也纳入静态场景多色组合校验（R3-001）
                    retainedSolidStaticContributors.push({
                        nodeId: rel.nodeId,
                        layerPath: rel.layerPath,
                        bbox: rel.effectiveClippedBBox,
                        solidHex: soPixelStats.solidColorHex,
                        isFullCanvas: rel.effectiveClippedBBox.left === 0 &&
                            rel.effectiveClippedBBox.top === 0 &&
                            rel.effectiveClippedBBox.width >= canvasWidth &&
                            rel.effectiveClippedBBox.height >= canvasHeight,
                        isFullyOpaque: rel.visibility.effectiveOpacity >= 1 &&
                            rel.visibility.fillOpacity >= 1 &&
                            rel.blendMode === 'normal' &&
                            soPixelStats.inferredOpaqueRgb !== null,
                        isTransparent: false,
                        pixelVerificationStatus: effectiveSoPixelStatus,
                        digest: soPixelStats.pixelDigest,
                    });
                }
                const smartObjectInfo = {
                    sourceObjectId: placed.id,
                    placementId: placed.placed ?? null,
                    placedType: placed.type ?? 'unknown',
                    contentKind,
                    sharedInstanceCount: sharedIds.length,
                    sharedInstanceNodeIds: sharedIds,
                    replacementStrategyHint: sharedIds.length > 1 ? 'CLONE_OR_SHARED_CONFIRM_REQUIRED' : 'INDEPENDENT',
                    nestedStatus: embeddedInfo.nestedStatus,
                    nestedHasText: embeddedInfo.nestedHasText,
                    nestedHasFailure: embeddedInfo.nestedHasFailure,
                    nestedHitDepthOrBudgetLimit: embeddedInfo.nestedHitDepthOrBudgetLimit,
                    nestedHasExternalLinked: embeddedInfo.nestedHasExternalLinked,
                    nestedHasUnavailableData: embeddedInfo.nestedHasUnavailableData,
                    nestedContentProvenBlank: embeddedInfo.nestedContentProvenBlank,
                    nestedFormat: embeddedInfo.nestedFormat,
                    nestedMaxDepthReached: embeddedInfo.nestedMaxDepthReached,
                    nestedLayerCount: embeddedInfo.nestedLayerCount,
                    nestedVisibleTextCount: embeddedInfo.nestedVisibleTextCount,
                    nestedFonts: embeddedInfo.nestedFonts,
                    nestedMissingFontRunCount: embeddedInfo.nestedMissingFontRunCount,
                    nestedSubstitutesUsedCount: embeddedInfo.nestedSubstitutesUsedCount,
                    semanticRole,
                    hasNonAffineOrWarp,
                    activeSmartFilters,
                    previewPixelsProvenBlank,
                    resolutionRequired,
                };
                pushLossItem({
                    code: hasNonAffineOrWarp ? 'SMART_OBJECT_NON_AFFINE_WARP' : 'SMART_OBJECT',
                    severity: 'HIGH',
                    category: 'SMART_OBJECT',
                    layerId: rel.nodeId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    visible: true,
                    detail: `智能对象（sourceId=${placed.id}，共享实例=${sharedIds.length}，内嵌状态=${embeddedInfo.nestedStatus}，内嵌空画实证=${String(embeddedInfo.nestedContentProvenBlank)}，疑似语义=${semanticRole}，可见尺寸=${rel.effectiveClippedBBox.width}×${rel.effectiveClippedBBox.height}${hasNonAffineOrWarp ? '，含非仿射透视/变形' : ''}）。`,
                    recommendation: semanticRole === 'SIZE_TABLE' || semanticRole === 'MEASUREMENT_DIAGRAM'
                        ? '高风险尺码表/示意图智能对象：严禁直接当普通图槽留用，必须纳入 OCR 扫雷并走声明式尺码组件重建。'
                        : sharedIds.length > 1
                            ? '该智能对象与其余实例共享同一源 ID，替换前必须明确选择克隆独立替换或全局共享替换，且保留像素须过 OCR 扫雷。'
                            : '未完成解包/替换或 OCR 扫雷前阻断模板确认。',
                });
                if (activeSmartFilters.length > 0) {
                    lossCounts.smartObjectsWithFiltersVisible += 1;
                    pushLossItem({
                        code: 'SMART_OBJECT_FILTER',
                        severity: 'HIGH',
                        category: 'SMART_OBJECT',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `智能对象挂载生效智能滤镜：${activeSmartFilters.map((f) => f.type).join(', ')}。`,
                        recommendation: 'HTML/CSS 无法直接复现 Photoshop 智能滤镜链，须核验局部光栅保真或由设计师前置应用。',
                    });
                }
                if (resolutionRequired) {
                    if (rel.effectiveClippedBBox.width > 0 && rel.effectiveClippedBBox.height > 0) {
                        const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'SMART_OBJECT_PIXELS');
                        const prio = semanticRole === 'SIZE_TABLE' ||
                            semanticRole === 'MEASUREMENT_DIAGRAM' ||
                            semanticRole === 'ART_TEXT' ||
                            embeddedInfo.nestedHasText ||
                            embeddedInfo.nestedHasFailure ||
                            rel.effectiveClippedBBox.width * rel.effectiveClippedBBox.height >= minBucketCArea
                            ? 'HIGH'
                            : 'MEDIUM';
                        ocrScanUnits.push({
                            unitId,
                            sectionId: computeProvisionalBandId(rel.effectiveClippedBBox),
                            sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                            unitKind: 'SMART_OBJECT_PIXELS',
                            pixelVerificationStatus: effectiveSoPixelStatus,
                            sourceDigest,
                            pixelDigest: soPixelStats.pixelDigest,
                            contributorNodeIds: [rel.nodeId],
                            contributorLayerPaths: [rel.layerPath],
                            canvasRect: rel.effectiveClippedBBox,
                            pixelToCanvas: [1, 0, 0, 1, rel.effectiveClippedBBox.left, rel.effectiveClippedBBox.top],
                            priority: prio,
                            renderRecipeVersion: 'p02.v4',
                        });
                        registerUniformStaticContributor(rel, rel.effectiveClippedBBox, soPixelStats, effectiveSoPixelStatus, false);
                    }
                    else {
                        hasUnscannableUnresolvedSmartObject = true;
                        pushLossItem({
                            code: 'SMART_OBJECT_UNRESOLVED_CONTENT',
                            severity: 'HIGH',
                            category: 'SMART_OBJECT',
                            layerId: rel.nodeId,
                            layerPath: rel.layerPath,
                            layerName: rel.layerName,
                            visible: true,
                            detail: `智能对象可见边界为 0×0 无法生成有效 OCR 矩形，但其内嵌/外链状态（${embeddedInfo.nestedStatus}）未解决，禁止判定 OCR CLEAN。`,
                            recommendation: '在 Photoshop 中核验该智能对象真实位置与内容后再进入建档流程。',
                        });
                    }
                }
                const { smartMinSidePx } = LOADED_SEMANTIC_TAXONOMY_RULES.rasterGeometry;
                const isImageSlotCandidate = semanticRole !== 'SIZE_TABLE' && semanticRole !== 'MEASUREMENT_DIAGRAM'
                    && Math.min(rel.effectiveClippedBBox.width, rel.effectiveClippedBBox.height) >= smartMinSidePx;
                bucketB.push({
                    layerId: rel.nodeId,
                    sourceLayerId: rel.sourceLayerId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    kind: 'SMART_OBJECT',
                    pixelDigest: soPixelStats.pixelDigest,
                    ...(!rel.clipBaseId && !node.hasVisualClippedChildren && effectiveSoPixelStatus === 'VERIFIED'
                        ? measureRasterGeometry(soDecode.data, rel.sourceBBox, rel.effectiveClippedBBox, canvasWidth, clamp(layer.opacity ?? 1, 0, 1), isImageSlotCandidate && !soPixelStats.isUniformVisibleColor
                            && !hasAnyActiveRasterMask && !hasActiveVectorMask && !rel.effectiveActiveEffects.length, 'SMART_OBJECT')
                        : undefined),
                    slotRole: 'SMART_OBJECT_SLOT',
                    compilationStrategy: semanticRole === 'SIZE_TABLE'
                        ? 'COMPONENT_SLOT'
                        : hasNonAffineOrWarp || activeSmartFilters.length > 0
                            ? 'RASTER_FIDELITY_PENDING'
                            : 'IMAGE_SLOT',
                    isImageSlotCandidate,
                    bbox: rel.sourceBBox,
                    canvasClippedBBox: rel.effectiveClippedBBox,
                    isClippingBase: node.hasVisualClippedChildren,
                    clippedChildCount: rel.clippedChildIds.length,
                    clipping: rel.clipBaseId !== null,
                    clipBaseLayerId: rel.clipBaseId,
                    smartObjectType: placed.type ?? 'unknown',
                    smartObject: smartObjectInfo,
                    adjustmentType: null,
                    adjustmentScope: null,
                    affectedNodeIds: [],
                    vectorStyle: null,
                    rasterDecision: {
                        renderRole: semanticRole === 'SIZE_TABLE' || semanticRole === 'MEASUREMENT_DIAGRAM' ? 'STATIC' : 'SLOT',
                        retention: 'UNRESOLVED',
                        ocrDisposition: canExemptSmartObject ? 'PROVEN_TEXT_FREE' : 'INCLUDE_IN_MERGED_SCREEN',
                        pixelVerificationStatus: effectiveSoPixelStatus,
                        provenTextFreeReason: canExemptSmartObject
                            ? soPixelStats.isFullyTransparent
                                ? 'FULLY_TRANSPARENT'
                                : 'UNIFORM_SOLID_COLOR'
                            : null,
                        provenSolidColorHex: canExemptSmartObject ? soPixelStats.solidColorHex : null,
                    },
                    hasVectorMask: hasActiveVectorMask,
                    hasRasterMask: hasAnyActiveRasterMask,
                    hasRealMask: hasActiveRealMask,
                    rawEffectsPresent: rel.rawEffectsPresent,
                    activeEffects: rel.effectiveActiveEffects,
                    blendMode: rel.blendMode,
                    opacity: rel.visibility.effectiveOpacity,
                    fillOpacity: rel.visibility.fillOpacity,
                    visibilityStatus: rel.visibility.status,
                });
            }
        }
        // ==================== 3. 调整层 -> 桶 B + 延迟穿透作用域 + 带蒙版调整层扫描（R3-005 / R3-022 / R8-005 / R9-013） ====================
        if (hasAdjDesc && layer.adjustment) {
            const adjType = layer.adjustment.type;
            const { scope: adjustmentScope, affectedNodeIds } = computeAdjustmentAffectedNodeIds(node);
            if (!isEffectivelyVisible) {
                lossCounts.adjustmentLayersHidden += 1;
            }
            else {
                lossCounts.adjustmentLayersVisible += 1;
            }
            const scopeText = adjustmentScope === 'CLIPPED_BASE'
                ? `局部剪切调整层（仅作用于基底图层 ${rel.clipBaseId}，严禁误做全屏调色）`
                : adjustmentScope === 'ISOLATED_GROUP'
                    ? `隔离组内调整层（仅作用于父组内下方 ${affectedNodeIds.length} 个图层）`
                    : adjustmentScope === 'PASS_THROUGH_STACK'
                        ? `穿透组调整层（向下穿透作用于 ${affectedNodeIds.length} 个组内外下方图层）`
                        : `文档根级调整层（作用于下方整条文档栈 ${affectedNodeIds.length} 个图层）`;
            pushLossItem({
                code: 'ADJUSTMENT_LAYER',
                severity: isEffectivelyVisible ? 'HIGH' : 'INFO',
                category: 'ADJUSTMENT_LAYER',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: isEffectivelyVisible,
                detail: `调整图层（${adjType}）— ${scopeText}，无法直接无损转译为标准 DOM/CSS。`,
                recommendation: adjustmentScope === 'CLIPPED_BASE'
                    ? `仅针对基底节点 ${rel.clipBaseId} 做局部烘焙或与原合成画面比对，严禁对整屏应用该调色。`
                    : '评估按作用域局部烘焙或由设计师前置合并调色效果。',
            });
            if (isEffectivelyVisible) {
                // R3-005：带非均匀像素蒙版或矢量蒙版的调整层（如反相调整层+文字蒙版）可直接在纯色底图上生成清晰文字，必须纳管 OCR 扫雷！
                const adjHasShapingMask = hasAnyActiveRasterMask || hasActiveVectorMask;
                if (adjHasShapingMask) {
                    const rawMaskRect = rel.masks.userMask?.bbox ?? rel.masks.realMask?.bbox;
                    const adjScanRect = rawMaskRect && rawMaskRect.width > 0 && rawMaskRect.height > 0 && (rel.masks.userMask?.defaultColor ?? 255) === 0
                        ? clipBBoxToCanvas(rawMaskRect, canvasWidth, canvasHeight)
                        : {
                            left: 0,
                            top: 0,
                            right: canvasWidth,
                            bottom: canvasHeight,
                            width: canvasWidth,
                            height: canvasHeight,
                        };
                    if (adjScanRect.width > 0 && adjScanRect.height > 0) {
                        const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'MASKED_ADJUSTMENT_STATIC');
                        const adjDigest = computeRawLayerDigest(layer) ??
                            crypto.createHash('sha256').update(`MASKED_ADJ|${rel.nodeId}|${adjType}`).digest('hex');
                        ocrScanUnits.push({
                            unitId,
                            sectionId: computeProvisionalBandId(adjScanRect),
                            sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                            unitKind: 'MASKED_ADJUSTMENT_STATIC',
                            pixelVerificationStatus: nodeMaskPixelStatus,
                            sourceDigest,
                            pixelDigest: adjDigest,
                            contributorNodeIds: [rel.nodeId],
                            contributorLayerPaths: [rel.layerPath],
                            canvasRect: adjScanRect,
                            pixelToCanvas: [1, 0, 0, 1, adjScanRect.left, adjScanRect.top],
                            priority: 'HIGH',
                            renderRecipeVersion: 'p02.v4',
                        });
                        retainedSolidStaticContributors.push({
                            nodeId: rel.nodeId,
                            layerPath: rel.layerPath,
                            bbox: adjScanRect,
                            solidHex: null,
                            isFullCanvas: false,
                            isFullyOpaque: false,
                            isTransparent: false,
                            pixelVerificationStatus: nodeMaskPixelStatus,
                            digest: adjDigest,
                        });
                    }
                }
                bucketB.push({
                    layerId: rel.nodeId,
                    sourceLayerId: rel.sourceLayerId,
                    layerPath: rel.layerPath,
                    layerName: rel.layerName,
                    kind: 'ADJUSTMENT_LAYER',
                    slotRole: 'ADJUSTMENT',
                    compilationStrategy: 'RASTER_FIDELITY_PENDING',
                    isImageSlotCandidate: false,
                    bbox: rel.sourceBBox,
                    canvasClippedBBox: rel.effectiveClippedBBox,
                    isClippingBase: false,
                    clippedChildCount: 0,
                    clipping: rel.clipBaseId !== null,
                    clipBaseLayerId: rel.clipBaseId,
                    smartObjectType: null,
                    smartObject: null,
                    adjustmentType: adjType,
                    adjustmentScope,
                    affectedNodeIds,
                    vectorStyle: null,
                    rasterDecision: adjHasShapingMask
                        ? {
                            renderRole: 'STATIC',
                            retention: 'KEEP',
                            ocrDisposition: 'INCLUDE_IN_MERGED_SCREEN',
                            pixelVerificationStatus: nodeMaskPixelStatus,
                            provenTextFreeReason: null,
                            provenSolidColorHex: null,
                        }
                        : null,
                    hasVectorMask: hasActiveVectorMask,
                    hasRasterMask: hasAnyActiveRasterMask,
                    hasRealMask: hasActiveRealMask,
                    rawEffectsPresent: rel.rawEffectsPresent,
                    activeEffects: rel.effectiveActiveEffects,
                    blendMode: rel.blendMode,
                    opacity: rel.visibility.effectiveOpacity,
                    fillOpacity: rel.visibility.fillOpacity,
                    visibilityStatus: rel.visibility.status,
                });
            }
        }
        // ==================== 4. 矢量填充/描边形状层 -> 通道检验 + 完整像素缓存颜色覆盖 + STATIC_MERGED 扫雷（R3-004 / R3-005 / R8-005 / R9-002 / R9-013） ====================
        if (hasVecDesc && isEffectivelyVisible) {
            markAncestorsHaveVisualContent(rel.parentId);
            const vectorStyle = extractVectorShapeStyle(layer);
            const vecHasAnyShapingMask = hasAnyActiveRasterMask || hasActiveVectorMask || rel.masks.ancestorHasActiveMaskOrEffect;
            // R3-004 & R9-002：校验矢量层附带像素缓存（含 rawData 与 imageData）并在可验证无蒙版场景下解码真实像素以登记合成颜色贡献！
            const hasVecPixelData = rel.sourceBBox.width > 0 && rel.sourceBBox.height > 0 && Boolean(layer.rawData || layer.imageData);
            const vecPxCount = rel.sourceBBox.width * rel.sourceBBox.height;
            const shouldDecodeVecPixels = hasVecPixelData &&
                !vecHasAnyShapingMask &&
                rel.clipBaseId === null &&
                rel.effectiveActiveEffects.length === 0 &&
                rel.blendMode === 'normal' &&
                vecPxCount <= MAX_RETAINED_ALPHA_CACHE_PIXELS;
            const vecChannelCheck = hasVecPixelData
                ? tryDecodeLayerPixelsWithStatus(layer, rel.sourceBBox, pixelBudget, shouldDecodeVecPixels)
                : { status: 'VERIFIED', data: undefined, errorReason: null };
            if (hasVecPixelData) {
                if (vecChannelCheck.status === 'CORRUPT_CHANNEL_DATA' || vecChannelCheck.status === 'DECODE_FAILED') {
                    hasParseDegraded = true;
                    hasIncompleteRasterCoverage = true;
                    pushLossItem({
                        code: 'CHANNEL_DATA_CORRUPT',
                        severity: 'HIGH',
                        category: 'VECTOR_MASK',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `矢量形状层附带通道数据损坏或截断（${vecChannelCheck.errorReason ?? vecChannelCheck.status}），禁止视为无损可编辑矢量。`,
                        recommendation: '检查原 PSD 并强制人工复核该矢量区域。',
                    });
                }
                else if (vecChannelCheck.status === 'SKIPPED_PIXEL_BUDGET') {
                    hasIncompleteRasterCoverage = true;
                    pushLossItem({
                        code: 'PIXEL_BUDGET_SKIPPED',
                        severity: 'MEDIUM',
                        category: 'VECTOR_MASK',
                        layerId: rel.nodeId,
                        layerPath: rel.layerPath,
                        layerName: rel.layerName,
                        visible: true,
                        detail: `矢量层尺寸超出像素校验预算（${vecChannelCheck.errorReason}），已将覆盖标为 PARTIAL。`,
                        recommendation: '交由边车或外部 OCR 验证。',
                    });
                }
            }
            const effectiveVecPixelStatus = worstPixelStatus(vecChannelCheck.status, nodeMaskPixelStatus);
            nodePixelStatusById.set(rel.nodeId, effectiveVecPixelStatus);
            const vecPixelData = effectiveVecPixelStatus === 'VERIFIED' && vecChannelCheck.status === 'VERIFIED'
                ? vecChannelCheck.data
                : undefined;
            const vecPixelInfo = vecPixelData && rel.effectiveClippedBBox.width > 0 && rel.effectiveClippedBBox.height > 0
                ? inspectPixelDataInCanvas(vecPixelData, rel.sourceBBox, rel.effectiveClippedBBox, null)
                : null;
            const vecCacheIsNonUniform = Boolean(vecPixelInfo &&
                vecPixelInfo.decoded &&
                !vecPixelInfo.isFullyTransparent &&
                !vecPixelInfo.isUniformSolidColor);
            const isOpaqueSolidMasklessVector = !vecHasAnyShapingMask &&
                !hasVecPixelData &&
                vectorStyle.fillType === 'color' &&
                (vectorStyle.fillColor?.a ?? 0) >= 1 &&
                effectiveVecPixelStatus === 'VERIFIED';
            const vecSolidRgb = vectorStyle.fillColor &&
                typeof vectorStyle.fillColor.r === 'number' &&
                typeof vectorStyle.fillColor.g === 'number' &&
                typeof vectorStyle.fillColor.b === 'number'
                ? [vectorStyle.fillColor.r, vectorStyle.fillColor.g, vectorStyle.fillColor.b]
                : null;
            // R9-002：无缓存纯色矢量按 vectorFill 登记 SOLID；带已验证纯色/全透明像素缓存的矢量按真实解码像素登记 SOLID（非均匀缓存交由扫雷/合成校验，绝不静默遗漏颜色贡献！）
            if (isOpaqueSolidMasklessVector) {
                recordLayerCanvasCoverage(rel, rel.effectiveClippedBBox, vecHasAnyShapingMask, undefined, null, true, vecSolidRgb);
            }
            else if (vecPixelData && vecPixelInfo && vecPixelInfo.decoded) {
                recordLayerCanvasCoverage(rel, rel.effectiveClippedBBox, vecHasAnyShapingMask, vecPixelData, vecPixelInfo, false, null);
            }
            const isClippingContainer = node.hasVisualClippedChildren;
            const effBox = rel.effectiveClippedBBox;
            const kind = isClippingContainer ? 'CLIPPING_MASK_CONTAINER' : 'VECTOR_SHAPE';
            const isLargeFrame = effBox.width >= 160 && effBox.height >= 160;
            const slotRole = isClippingContainer
                ? 'IMAGE_SLOT_CONTAINER'
                : isLargeFrame
                    ? 'IMAGE_SLOT_CONTAINER'
                    : 'DECORATION';
            // R3-005 & R9-002：图案填充、图案描边、像素/真实蒙版、祖先组蒙版、反相矢量蒙版、无蒙版非均匀缓存、任意特效/混合/剪切静态矢量均纳入扫雷！
            const hasPatternOrMaskShaping = hasAnyActiveRasterMask ||
                rel.masks.ancestorHasActiveMaskOrEffect ||
                vectorStyle.fillType === 'pattern' ||
                (vectorStyle.strokeEnabled && vectorStyle.strokeFillType === 'pattern') ||
                rel.effectiveActiveEffects.includes('patternOverlay') ||
                Boolean(rel.masks.vectorMask?.enabled && rel.masks.vectorMask.invert) ||
                vecCacheIsNonUniform ||
                effectiveVecPixelStatus !== 'VERIFIED';
            const isPureEditableVector = !isClippingContainer &&
                rel.clipBaseId === null &&
                !hasPatternOrMaskShaping &&
                rel.effectiveActiveEffects.length === 0 &&
                rel.blendMode === 'normal' &&
                (vectorStyle.fillType === 'color' || vectorStyle.fillType === 'solid_gradient');
            const compilationStrategy = hasActiveRealMask || hasPatternOrMaskShaping
                ? 'RASTER_FIDELITY_PENDING'
                : isClippingContainer
                    ? 'IMAGE_SLOT'
                    : isPureEditableVector
                        ? 'EDITABLE_VECTOR'
                        : 'STATIC_MERGED';
            // R3-005：所有 RASTER_FIDELITY_PENDING 与 STATIC_MERGED 静态保留矢量（含 G02/G07 25 个带特效/描边/剪切矢量）均发扫描单元！
            const emitsDedicatedVectorUnit = (compilationStrategy === 'RASTER_FIDELITY_PENDING' || compilationStrategy === 'STATIC_MERGED') &&
                effBox.width > 0 &&
                effBox.height > 0;
            const vecDigest = computeRawLayerDigest(layer) ??
                crypto
                    .createHash('sha256')
                    .update(`VECTOR_STATIC|${rel.nodeId}|${rel.geometryFingerprint}|${JSON.stringify(vectorStyle)}`)
                    .digest('hex');
            if (emitsDedicatedVectorUnit) {
                const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'MASKED_VECTOR_STATIC');
                ocrScanUnits.push({
                    unitId,
                    sectionId: computeProvisionalBandId(effBox),
                    sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                    unitKind: 'MASKED_VECTOR_STATIC',
                    pixelVerificationStatus: effectiveVecPixelStatus,
                    sourceDigest,
                    pixelDigest: vecDigest,
                    contributorNodeIds: [rel.nodeId],
                    contributorLayerPaths: [rel.layerPath],
                    canvasRect: effBox,
                    pixelToCanvas: [1, 0, 0, 1, effBox.left, effBox.top],
                    priority: effBox.width * effBox.height >= minBucketCArea ? 'HIGH' : 'MEDIUM',
                    renderRecipeVersion: 'p02.v4',
                });
                retainedSolidStaticContributors.push({
                    nodeId: rel.nodeId,
                    layerPath: rel.layerPath,
                    bbox: effBox,
                    solidHex: null,
                    isFullCanvas: false,
                    isFullyOpaque: false,
                    isTransparent: false,
                    pixelVerificationStatus: effectiveVecPixelStatus,
                    digest: vecDigest,
                });
            }
            else if ((compilationStrategy === 'EDITABLE_VECTOR' || compilationStrategy === 'IMAGE_SLOT') &&
                effBox.width > 0 &&
                effBox.height > 0) {
                // R3-001：即使单个可编辑矢量或矢量剪切基底是纯色，若与背景异色、非全画布或组合排版，也必须进入静态合成场景无字检验！
                const isPureSolidVec = vectorStyle.fillType === 'color' && !vectorStyle.strokeEnabled && vectorStyle.fillColor?.hex !== null;
                retainedSolidStaticContributors.push({
                    nodeId: rel.nodeId,
                    layerPath: rel.layerPath,
                    bbox: effBox,
                    solidHex: isPureSolidVec ? (vectorStyle.fillColor?.hex ?? null) : null,
                    isFullCanvas: effBox.left === 0 &&
                        effBox.top === 0 &&
                        effBox.width >= canvasWidth &&
                        effBox.height >= canvasHeight &&
                        !hasActiveVectorMask,
                    isFullyOpaque: isPureSolidVec &&
                        rel.visibility.effectiveOpacity >= 1 &&
                        rel.visibility.fillOpacity >= 1 &&
                        rel.blendMode === 'normal' &&
                        (vectorStyle.fillColor?.a ?? 0) >= 1,
                    isTransparent: false,
                    pixelVerificationStatus: effectiveVecPixelStatus,
                    digest: vecDigest,
                });
            }
            bucketB.push({
                layerId: rel.nodeId,
                sourceLayerId: rel.sourceLayerId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                kind,
                slotRole,
                compilationStrategy,
                isImageSlotCandidate: isClippingContainer || isLargeFrame,
                bbox: rel.sourceBBox,
                canvasClippedBBox: effBox,
                isClippingBase: isClippingContainer,
                clippedChildCount: rel.clippedChildIds.length,
                clipping: rel.clipBaseId !== null,
                clipBaseLayerId: rel.clipBaseId,
                smartObjectType: null,
                smartObject: null,
                adjustmentType: null,
                adjustmentScope: null,
                affectedNodeIds: [],
                vectorStyle,
                rasterDecision: emitsDedicatedVectorUnit
                    ? {
                        renderRole: 'STATIC',
                        retention: 'KEEP',
                        ocrDisposition: 'INCLUDE_IN_MERGED_SCREEN',
                        pixelVerificationStatus: effectiveVecPixelStatus,
                        provenTextFreeReason: null,
                        provenSolidColorHex: null,
                    }
                    : null,
                hasVectorMask: hasActiveVectorMask,
                hasRasterMask: hasAnyActiveRasterMask,
                hasRealMask: hasActiveRealMask,
                rawEffectsPresent: rel.rawEffectsPresent,
                activeEffects: rel.effectiveActiveEffects,
                blendMode: rel.blendMode,
                opacity: rel.visibility.effectiveOpacity,
                fillOpacity: rel.visibility.fillOpacity,
                visibilityStatus: rel.visibility.status,
            });
        }
        // ==================== 5. 栅格/像素层 -> 统一 effectivePixelStatus + 静态场景合成登记（R3-001 / R3-029 / R9-013） ====================
        if (hasTextDesc || hasSmartObjDesc || hasAdjDesc || hasVecDesc)
            continue;
        if (!isEffectivelyVisible)
            continue;
        const clippedBox = rel.effectiveClippedBBox;
        const visibleAreaPx = clippedBox.width * clippedBox.height;
        if (rel.sourceBBox.width === 0 || rel.sourceBBox.height === 0 || visibleAreaPx === 0) {
            layerStats.emptyPixelLayers += 1;
            continue;
        }
        const canvasWidthRatio = Number(clamp(clippedBox.width / canvasWidth, 0, 1).toFixed(3));
        const isSuspiciousName = SUSPICIOUS_RASTER_TEXT_NAME_REGEX.test(rel.layerName) ||
            SUSPICIOUS_RASTER_TEXT_NAME_REGEX.test(rel.layerPath);
        const rasterDecode = tryDecodeLayerPixelsWithStatus(layer, rel.sourceBBox, pixelBudget);
        // R3-029 & R4：所有栅格分支共享同一份含剪切基底与蒙版传播的有效验证状态！
        const effectivePixelStatus = worstPixelStatus(rasterDecode.status, nodeMaskPixelStatus);
        nodePixelStatusById.set(rel.nodeId, effectivePixelStatus);
        const rasterPixels = rasterDecode.data;
        const rawDigest = computeRawLayerDigest(layer);
        const pixelInfo = effectivePixelStatus === 'VERIFIED' && rasterDecode.status === 'VERIFIED'
            ? inspectPixelDataInCanvas(rasterPixels, rel.sourceBBox, clippedBox, rawDigest)
            : {
                decoded: false,
                isFullyTransparent: false,
                isUniformSolidColor: false,
                isUniformSemiTransparent: false,
                isUniformVisibleColor: false,
                visibleColorHex: null,
                visiblePixelBBox: null,
                isAllPixelsOpaque: false,
                solidColorHex: null,
                nonTransparentPixelCount: 0,
                inferredOpaqueColorHex: null,
                inferredOpaqueRgb: null,
                pixelDigest: rawDigest,
            };
        if (rasterPixels && (node.hasVisualClippedChildren || rel.clippedChildIds.length > 0)) {
            const px = rasterPixels.width * rasterPixels.height;
            if (pixelBudget.retainedCachePixels + px <= MAX_RETAINED_ALPHA_CACHE_PIXELS) {
                clipBasePixelsByNodeId.set(rel.nodeId, { data: rasterPixels, bbox: rel.sourceBBox });
                pixelBudget.retainedCachePixels += px;
            }
        }
        const rasterHasAnyShapingMask = hasActiveVectorMask || hasAnyActiveRasterMask || rel.masks.ancestorHasActiveMaskOrEffect;
        if (rasterDecode.status === 'CORRUPT_CHANNEL_DATA' || rasterDecode.status === 'DECODE_FAILED') {
            hasParseDegraded = true;
            hasIncompleteRasterCoverage = true;
            pushLossItem({
                code: 'CHANNEL_DATA_CORRUPT',
                severity: 'HIGH',
                category: 'FORMAT',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: true,
                detail: `可见栅格层通道数据损坏或截断（${rasterDecode.errorReason ?? rasterDecode.status}），严禁容错补零后授予全透明或纯色豁免。`,
                recommendation: '检查原 PSD 是否受损并强制纳入 OCR 扫雷与人工复检。',
            });
        }
        else if (rasterDecode.status === 'SKIPPED_PIXEL_BUDGET') {
            hasIncompleteRasterCoverage = true;
            pushLossItem({
                code: 'PIXEL_BUDGET_SKIPPED',
                severity: 'MEDIUM',
                category: 'FORMAT',
                layerId: rel.nodeId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                visible: true,
                detail: `栅格层尺寸 ${rel.sourceBBox.width}×${rel.sourceBBox.height} 超出像素解码预算（${rasterDecode.errorReason}），已强制纳入 OCR 扫描并将覆盖标为 PARTIAL。`,
                recommendation: '交由边车或外部 OCR 验证该超大图层是否存在静态假字。',
            });
        }
        const hasMaskOrFxShaping = hasActiveVectorMask ||
            hasAnyActiveRasterMask ||
            rel.masks.ancestorHasActiveMaskOrEffect ||
            rel.effectiveActiveEffects.length > 0 ||
            rel.blendMode !== 'normal';
        const provenTextFree = effectivePixelStatus === 'VERIFIED' &&
            pixelInfo.decoded &&
            (pixelInfo.isFullyTransparent ||
                (pixelInfo.isUniformSolidColor && !isSuspiciousName && !hasMaskOrFxShaping));
        // R8-002 & R9-003：所有可见普通栅格层（无论是否送入单层 OCR）均按真实像素/纯色登记进 alphaCoveredEntries，
        // 绝不因已送单层 OCR 而跳过最终合成画面颜色一致性核验！
        recordLayerCanvasCoverage(rel, clippedBox, rasterHasAnyShapingMask, rasterPixels, pixelInfo, false);
        // R3-016：只有非全透明的叶子层才向祖先组标记“拥有非透明视觉内容”（全透明组基底将正确传播至剪切子层！）
        if (!(effectivePixelStatus === 'VERIFIED' && pixelInfo.decoded && pixelInfo.isFullyTransparent)) {
            markAncestorsHaveVisualContent(rel.parentId);
        }
        if (rel.clippedChildIds.length > 0 &&
            effectivePixelStatus === 'VERIFIED' &&
            pixelInfo.decoded &&
            pixelInfo.isFullyTransparent) {
            fullyTransparentClipBases.add(rel.nodeId);
        }
        const isRootCanvasBackground = rel.parentId === null &&
            rel.siblingIndex === 0 &&
            CANVAS_BACKGROUND_NAME_REGEX.test(rel.layerName) &&
            clippedBox.width >= canvasWidth * 0.95 &&
            clippedBox.height >= canvasHeight * 0.85;
        // (5a) 视觉剪切容器基底栅格
        if (node.hasVisualClippedChildren) {
            const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'CLIPPED_SLOT_SAMPLE');
            if (!provenTextFree) {
                ocrScanUnits.push({
                    unitId,
                    sectionId: computeProvisionalBandId(clippedBox),
                    sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                    unitKind: 'CLIPPED_SLOT_SAMPLE',
                    pixelVerificationStatus: effectivePixelStatus,
                    sourceDigest,
                    pixelDigest: pixelInfo.pixelDigest,
                    contributorNodeIds: [rel.nodeId],
                    contributorLayerPaths: [rel.layerPath],
                    canvasRect: clippedBox,
                    pixelToCanvas: [1, 0, 0, 1, clippedBox.left, clippedBox.top],
                    priority: visibleAreaPx >= minBucketCArea ? 'HIGH' : 'MEDIUM',
                    renderRecipeVersion: 'p02.v4',
                });
                registerUniformStaticContributor(rel, clippedBox, pixelInfo, effectivePixelStatus, false);
            }
            else if (!pixelInfo.isFullyTransparent) {
                retainedSolidStaticContributors.push({
                    nodeId: rel.nodeId,
                    layerPath: rel.layerPath,
                    bbox: clippedBox,
                    solidHex: pixelInfo.solidColorHex,
                    isFullCanvas: clippedBox.left === 0 &&
                        clippedBox.top === 0 &&
                        clippedBox.width >= canvasWidth &&
                        clippedBox.height >= canvasHeight,
                    isFullyOpaque: rel.visibility.effectiveOpacity >= 1 &&
                        rel.visibility.fillOpacity >= 1 &&
                        rel.blendMode === 'normal' &&
                        pixelInfo.inferredOpaqueRgb !== null,
                    isTransparent: false,
                    pixelVerificationStatus: effectivePixelStatus,
                    digest: pixelInfo.pixelDigest,
                });
            }
            bucketB.push({
                layerId: rel.nodeId,
                sourceLayerId: rel.sourceLayerId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                kind: 'CLIPPING_MASK_CONTAINER',
                slotRole: 'IMAGE_SLOT_CONTAINER',
                compilationStrategy: 'IMAGE_SLOT',
                isImageSlotCandidate: true,
                bbox: rel.sourceBBox,
                canvasClippedBBox: clippedBox,
                isClippingBase: true,
                clippedChildCount: rel.clippedChildIds.length,
                clipping: false,
                clipBaseLayerId: null,
                smartObjectType: null,
                smartObject: null,
                adjustmentType: null,
                adjustmentScope: null,
                affectedNodeIds: [],
                vectorStyle: null,
                rasterDecision: {
                    renderRole: 'SLOT',
                    retention: provenTextFree ? 'KEEP' : 'REPLACE_REQUIRED',
                    ocrDisposition: provenTextFree ? 'PROVEN_TEXT_FREE' : 'INCLUDE_IN_MERGED_SCREEN',
                    pixelVerificationStatus: effectivePixelStatus,
                    provenTextFreeReason: provenTextFree
                        ? pixelInfo.isFullyTransparent
                            ? 'FULLY_TRANSPARENT'
                            : 'UNIFORM_SOLID_COLOR'
                        : null,
                    provenSolidColorHex: provenTextFree ? pixelInfo.solidColorHex : null,
                },
                hasVectorMask: hasActiveVectorMask,
                hasRasterMask: hasAnyActiveRasterMask,
                hasRealMask: hasActiveRealMask,
                rawEffectsPresent: rel.rawEffectsPresent,
                activeEffects: rel.effectiveActiveEffects,
                blendMode: rel.blendMode,
                opacity: rel.visibility.effectiveOpacity,
                fillOpacity: rel.visibility.fillOpacity,
                visibilityStatus: rel.visibility.status,
            });
            continue;
        }
        // (5b) 被剪切到容器内的示例照片层
        const clipBaseNode = rel.clipBaseId ? nodeById.get(rel.clipBaseId) : undefined;
        if (rel.clipBaseId !== null && clipBaseNode && clipBaseNode.relation.contentType !== 'TEXT') {
            if (!provenTextFree) {
                const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'CLIPPED_SLOT_SAMPLE');
                ocrScanUnits.push({
                    unitId,
                    sectionId: computeProvisionalBandId(clippedBox),
                    sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                    unitKind: 'CLIPPED_SLOT_SAMPLE',
                    pixelVerificationStatus: effectivePixelStatus,
                    sourceDigest,
                    pixelDigest: pixelInfo.pixelDigest,
                    contributorNodeIds: [rel.nodeId],
                    contributorLayerPaths: [rel.layerPath],
                    canvasRect: clippedBox,
                    pixelToCanvas: [1, 0, 0, 1, clippedBox.left, clippedBox.top],
                    priority: isSuspiciousName || visibleAreaPx >= minBucketCArea ? 'HIGH' : 'MEDIUM',
                    renderRecipeVersion: 'p02.v4',
                });
                registerUniformStaticContributor(rel, clippedBox, pixelInfo, effectivePixelStatus, false);
            }
            else if (!pixelInfo.isFullyTransparent) {
                retainedSolidStaticContributors.push({
                    nodeId: rel.nodeId,
                    layerPath: rel.layerPath,
                    bbox: clippedBox,
                    solidHex: pixelInfo.solidColorHex,
                    isFullCanvas: clippedBox.left === 0 &&
                        clippedBox.top === 0 &&
                        clippedBox.width >= canvasWidth &&
                        clippedBox.height >= canvasHeight,
                    isFullyOpaque: rel.visibility.effectiveOpacity >= 1 &&
                        rel.visibility.fillOpacity >= 1 &&
                        rel.blendMode === 'normal' &&
                        pixelInfo.inferredOpaqueRgb !== null,
                    isTransparent: false,
                    pixelVerificationStatus: effectivePixelStatus,
                    digest: pixelInfo.pixelDigest,
                });
            }
            bucketB.push({
                layerId: rel.nodeId,
                sourceLayerId: rel.sourceLayerId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                kind: 'CLIPPED_SLOT_CONTENT',
                pixelDigest: pixelInfo.pixelDigest,
                slotRole: 'IMAGE_SLOT_SAMPLE_CONTENT',
                compilationStrategy: 'IMAGE_SLOT',
                isImageSlotCandidate: false,
                bbox: rel.sourceBBox,
                canvasClippedBBox: clippedBox,
                isClippingBase: false,
                clippedChildCount: 0,
                clipping: true,
                clipBaseLayerId: rel.clipBaseId,
                smartObjectType: null,
                smartObject: null,
                adjustmentType: null,
                adjustmentScope: null,
                affectedNodeIds: [],
                vectorStyle: null,
                rasterDecision: {
                    renderRole: 'SLOT',
                    retention: 'REPLACE_REQUIRED',
                    ocrDisposition: provenTextFree ? 'PROVEN_TEXT_FREE' : 'INCLUDE_IN_MERGED_SCREEN',
                    pixelVerificationStatus: effectivePixelStatus,
                    provenTextFreeReason: provenTextFree
                        ? pixelInfo.isFullyTransparent
                            ? 'FULLY_TRANSPARENT'
                            : 'UNIFORM_SOLID_COLOR'
                        : null,
                    provenSolidColorHex: provenTextFree ? pixelInfo.solidColorHex : null,
                },
                hasVectorMask: hasActiveVectorMask,
                hasRasterMask: hasAnyActiveRasterMask,
                hasRealMask: hasActiveRealMask,
                rawEffectsPresent: rel.rawEffectsPresent,
                activeEffects: rel.effectiveActiveEffects,
                blendMode: rel.blendMode,
                opacity: rel.visibility.effectiveOpacity,
                fillOpacity: rel.visibility.fillOpacity,
                visibilityStatus: rel.visibility.status,
            });
            continue;
        }
        // (5c) 单层实证纯色或全透明 -> 归入桶 B，但非透明纯色层仍须参与静态合成场景无字总核验（R3-001）！
        if (provenTextFree) {
            const kind = isRootCanvasBackground ? 'CANVAS_BACKGROUND' : 'DECORATIVE_GRAPHIC';
            retainedSolidStaticContributors.push({
                nodeId: rel.nodeId,
                layerPath: rel.layerPath,
                bbox: clippedBox,
                solidHex: pixelInfo.solidColorHex,
                isFullCanvas: clippedBox.left === 0 &&
                    clippedBox.top === 0 &&
                    clippedBox.width >= canvasWidth &&
                    clippedBox.height >= canvasHeight,
                isFullyOpaque: rel.visibility.effectiveOpacity >= 1 &&
                    rel.visibility.fillOpacity >= 1 &&
                    rel.blendMode === 'normal' &&
                    pixelInfo.inferredOpaqueRgb !== null,
                isTransparent: pixelInfo.isFullyTransparent,
                pixelVerificationStatus: effectivePixelStatus,
                digest: pixelInfo.pixelDigest,
            });
            bucketB.push({
                layerId: rel.nodeId,
                sourceLayerId: rel.sourceLayerId,
                layerPath: rel.layerPath,
                layerName: rel.layerName,
                kind,
                slotRole: isRootCanvasBackground ? 'BACKGROUND' : 'DECORATION',
                compilationStrategy: 'STATIC_MERGED',
                isImageSlotCandidate: false,
                bbox: rel.sourceBBox,
                canvasClippedBBox: clippedBox,
                isClippingBase: false,
                clippedChildCount: 0,
                clipping: rel.clipBaseId !== null,
                clipBaseLayerId: rel.clipBaseId,
                smartObjectType: null,
                smartObject: null,
                adjustmentType: null,
                adjustmentScope: null,
                affectedNodeIds: [],
                vectorStyle: null,
                rasterDecision: {
                    renderRole: isRootCanvasBackground ? 'BACKGROUND' : 'DECORATION',
                    retention: 'KEEP',
                    ocrDisposition: 'PROVEN_TEXT_FREE',
                    pixelVerificationStatus: effectivePixelStatus,
                    provenTextFreeReason: pixelInfo.isFullyTransparent ? 'FULLY_TRANSPARENT' : 'UNIFORM_SOLID_COLOR',
                    provenSolidColorHex: pixelInfo.solidColorHex,
                },
                hasVectorMask: hasActiveVectorMask,
                hasRasterMask: hasAnyActiveRasterMask,
                hasRealMask: hasActiveRealMask,
                rawEffectsPresent: rel.rawEffectsPresent,
                activeEffects: rel.effectiveActiveEffects,
                blendMode: rel.blendMode,
                opacity: rel.visibility.effectiveOpacity,
                fillOpacity: rel.visibility.fillOpacity,
                visibilityStatus: rel.visibility.status,
            });
            continue;
        }
        // (5d) 其余全部非纯色/未证实可见保留栅格层 -> 100% 纳入桶 C + ocrScanUnits
        const reasons = [];
        if (isRootCanvasBackground)
            reasons.push('NON_UNIFORM_BACKGROUND');
        if (clippedBox.width >= canvasWidth * 0.7 && clippedBox.height >= 160) {
            reasons.push('FULL_WIDTH_MERGED_SECTION');
        }
        if (visibleAreaPx >= minBucketCArea)
            reasons.push('LARGE_RASTER_AREA');
        const aspectRatio = clippedBox.width / Math.max(1, clippedBox.height);
        if (clippedBox.width >= 180 && clippedBox.height >= 28 && clippedBox.height <= 160 && aspectRatio >= 2.6) {
            reasons.push('BANNER_OR_TITLE_STRIP');
        }
        if (isSuspiciousName)
            reasons.push('SUSPICIOUS_TEXT_LAYER_NAME');
        if (rel.effectiveActiveEffects.length > 0 && visibleAreaPx >= 4_000) {
            reasons.push('RASTER_WITH_STYLIZED_EFFECTS');
        }
        if (hasActiveVectorMask)
            reasons.push('VECTOR_MASKED_RASTER');
        if (rel.masks.ancestorHasActiveMaskOrEffect)
            reasons.push('ANCESTOR_MASK_OR_EFFECT_SHAPED');
        if (effectivePixelStatus !== 'VERIFIED')
            reasons.push('PIXEL_VERIFICATION_UNCONFIRMED');
        if (reasons.length === 0)
            reasons.push('NON_UNIFORM_SMALL_RASTER_RETAINED');
        const priority = reasons.includes('SUSPICIOUS_TEXT_LAYER_NAME') ||
            reasons.includes('NON_UNIFORM_BACKGROUND') ||
            reasons.includes('BANNER_OR_TITLE_STRIP') ||
            reasons.includes('PIXEL_VERIFICATION_UNCONFIRMED') ||
            (reasons.includes('FULL_WIDTH_MERGED_SECTION') && clippedBox.height >= 500)
            ? 'HIGH'
            : reasons.includes('FULL_WIDTH_MERGED_SECTION') ||
                reasons.includes('LARGE_RASTER_AREA') ||
                reasons.includes('VECTOR_MASKED_RASTER') ||
                reasons.includes('ANCESTOR_MASK_OR_EFFECT_SHAPED')
                ? 'MEDIUM'
                : 'LOW';
        const unitId = makeStableUnitId(sourceDigest, rel.nodeId, 'STATIC_RASTER_LAYER');
        const isThinDecorativeStrip = clippedBox.width <= 12 || clippedBox.height <= 12 || visibleAreaPx < 12_000;
        if (rasterPixels) {
            const px = rasterPixels.width * rasterPixels.height;
            if (pixelBudget.retainedCachePixels + px <= MAX_RETAINED_ALPHA_CACHE_PIXELS) {
                bucketCPixelsByNodeId.set(rel.nodeId, { data: rasterPixels, bbox: rel.sourceBBox });
                pixelBudget.retainedCachePixels += px;
            }
        }
        bucketC.push({
            unitId,
            layerId: rel.nodeId,
            sourceLayerId: rel.sourceLayerId,
            layerPath: rel.layerPath,
            layerName: rel.layerName,
            unitKind: 'STATIC_RASTER_LAYER',
            ...(effectivePixelStatus === 'VERIFIED'
                ? measureRasterGeometry(rasterPixels, rel.sourceBBox, clippedBox, canvasWidth, clamp(layer.opacity ?? 1, 0, 1), !isRootCanvasBackground && !isThinDecorativeStrip && !rasterHasAnyShapingMask
                    && !rel.effectiveActiveEffects.length && !pixelInfo.isUniformVisibleColor, 'RASTER')
                : undefined),
            renderRole: isRootCanvasBackground ? 'BACKGROUND' : isThinDecorativeStrip ? 'DECORATION' : 'STATIC',
            retention: 'KEEP',
            ocrDisposition: 'INCLUDE_IN_MERGED_SCREEN',
            pixelVerificationStatus: effectivePixelStatus,
            sourceBBox: rel.sourceBBox,
            bbox: clippedBox,
            width: clippedBox.width,
            height: clippedBox.height,
            visibleAreaPx,
            areaPx: visibleAreaPx,
            canvasWidthRatio,
            priority,
            reasons,
            overlappingLiveTextCount: 0,
            bboxOverlapCount: 0,
            alphaOverlapCount: null,
            visibleTextCoverageRatio: 0,
            clipping: rel.clipBaseId !== null,
            clipBaseLayerId: rel.clipBaseId,
            hasActiveEffects: rel.effectiveActiveEffects.length > 0,
            hasRasterMask: hasAnyActiveRasterMask,
            hasRealMask: hasActiveRealMask,
            hasVectorMask: hasActiveVectorMask,
            pixelDigest: pixelInfo.pixelDigest,
            requiresOcrSweep: true,
        });
        // R4 & R5-003 & R6-002：与空白文字缓存共享静态合成场景贡献登记逻辑！
        registerUniformStaticContributor(rel, clippedBox, pixelInfo, effectivePixelStatus, false);
        ocrScanUnits.push({
            unitId,
            sectionId: computeProvisionalBandId(clippedBox),
            sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
            unitKind: 'STATIC_RASTER_LAYER',
            pixelVerificationStatus: effectivePixelStatus,
            sourceDigest,
            pixelDigest: pixelInfo.pixelDigest,
            contributorNodeIds: [rel.nodeId],
            contributorLayerPaths: [rel.layerPath],
            canvasRect: clippedBox,
            pixelToCanvas: [1, 0, 0, 1, clippedBox.left, clippedBox.top],
            priority,
            renderRecipeVersion: 'p02.v4',
        });
    }
    // ==================== R5-011：双映射不动点跨组与剪切依赖最差通道状态传播（同时覆盖 组内坏子→外部剪切子层 与 坏基底→剪切组→组内后代！） ====================
    const nodeContextStatus = new Map();
    const nodeCompositeStatus = new Map();
    for (const n of internalNodes) {
        const id = n.relation.nodeId;
        const baseSt = worstPixelStatus(hasDocumentBinaryCorruption ? 'CORRUPT_CHANNEL_DATA' : 'VERIFIED', nodePixelStatusById.get(id) ?? 'VERIFIED');
        nodeContextStatus.set(id, baseSt);
        nodeCompositeStatus.set(id, baseSt);
    }
    const maxPropIters = internalNodes.length + 2;
    for (let iter = 0; iter < maxPropIters; iter += 1) {
        let changed = false;
        for (const n of internalNodes) {
            const id = n.relation.nodeId;
            let nextCtx = nodeContextStatus.get(id) ?? 'VERIFIED';
            if (n.relation.parentId !== null) {
                nextCtx = worstPixelStatus(nextCtx, nodeContextStatus.get(n.relation.parentId));
            }
            if (n.relation.clipBaseId !== null) {
                nextCtx = worstPixelStatus(nextCtx, nodeCompositeStatus.get(n.relation.clipBaseId));
            }
            if (nextCtx !== nodeContextStatus.get(id)) {
                nodeContextStatus.set(id, nextCtx);
                changed = true;
            }
            let nextComp = worstPixelStatus(nodeCompositeStatus.get(id), nextCtx);
            if (n.relation.nodeKind === 'GROUP') {
                for (const ch of childrenByParentId.get(id) ?? []) {
                    if (ch.relation.visibility.status === 'VISIBLE' ||
                        ch.relation.visibility.status === 'VISIBILITY_UNCERTAIN') {
                        nextComp = worstPixelStatus(nextComp, nodeCompositeStatus.get(ch.relation.nodeId));
                    }
                }
            }
            if (nextComp !== nodeCompositeStatus.get(id)) {
                nodeCompositeStatus.set(id, nextComp);
                changed = true;
            }
        }
        if (!changed)
            break;
    }
    for (const n of internalNodes) {
        const id = n.relation.nodeId;
        nodePixelStatusById.set(id, n.relation.nodeKind === 'GROUP'
            ? (nodeCompositeStatus.get(id) ?? 'VERIFIED')
            : (nodeContextStatus.get(id) ?? 'VERIFIED'));
    }
    for (const unit of ocrScanUnits) {
        if (unit.unitKind === 'COMPOSITE_DOCUMENT')
            continue;
        let worst = unit.pixelVerificationStatus;
        for (const cid of unit.contributorNodeIds) {
            const st = unit.unitKind === 'GROUP_MASKED_COMPOSITE'
                ? nodeCompositeStatus.get(cid)
                : nodeContextStatus.get(cid);
            if (st)
                worst = worstPixelStatus(worst, st);
        }
        unit.pixelVerificationStatus = worst;
    }
    const bucketCUnitStatusById = new Map();
    for (const u of ocrScanUnits) {
        bucketCUnitStatusById.set(u.unitId, u.pixelVerificationStatus);
    }
    for (const cand of bucketC) {
        const synced = bucketCUnitStatusById.get(cand.unitId);
        if (synced) {
            cand.pixelVerificationStatus = worstPixelStatus(cand.pixelVerificationStatus, synced);
            if (cand.pixelVerificationStatus !== 'VERIFIED' &&
                !cand.reasons.includes('PIXEL_VERIFICATION_UNCONFIRMED')) {
                cand.reasons.push('PIXEL_VERIFICATION_UNCONFIRMED');
                cand.priority = 'HIGH';
            }
        }
    }
    for (const elem of bucketB) {
        if (elem.rasterDecision) {
            const st = nodeContextStatus.get(elem.layerId);
            if (st) {
                elem.rasterDecision.pixelVerificationStatus = worstPixelStatus(elem.rasterDecision.pixelVerificationStatus, st);
            }
        }
    }
    // ==================== R3-001 & R5-003 & R6-002：静态场景多图层空间合成无字总核验（彻底堵死纯色/半透明/带透明边普通像素与空白文字拼字！） ====================
    const dedicatedSingleNodeIds = new Set([
        ...bucketC.map((c) => c.layerId),
        ...ocrScanUnits
            .filter((u) => u.contributorNodeIds.length === 1 &&
            (u.unitKind === 'STATIC_RASTER_LAYER' ||
                u.unitKind === 'MASKED_TEXT_STATIC' ||
                u.unitKind === 'MASKED_VECTOR_STATIC' ||
                u.unitKind === 'GROUP_MASKED_COMPOSITE' ||
                u.unitKind === 'MASKED_ADJUSTMENT_STATIC' ||
                u.unitKind === 'CLIPPED_SLOT_SAMPLE' ||
                u.unitKind === 'SMART_OBJECT_PIXELS'))
            .map((u) => u.contributorNodeIds[0]),
    ]);
    const nonTransparentSolids = retainedSolidStaticContributors.filter((c) => !c.isTransparent);
    const distinctSolidHexes = new Set(nonTransparentSolids.map((c) => c.solidHex ?? 'NON_SOLID'));
    const singleAlreadyDedicatedInSingleUnit = nonTransparentSolids.length === 1 &&
        lossCounts.adjustmentLayersVisible === 0 &&
        dedicatedSingleNodeIds.has(nonTransparentSolids[0].nodeId);
    const staticSceneProvenUniform = nonTransparentSolids.length === 0 ||
        singleAlreadyDedicatedInSingleUnit ||
        (lossCounts.adjustmentLayersVisible === 0 &&
            distinctSolidHexes.size === 1 &&
            !distinctSolidHexes.has('NON_SOLID') &&
            nonTransparentSolids.every((c) => c.isFullCanvas) &&
            (nonTransparentSolids.length === 1 || nonTransparentSolids.every((c) => c.isFullyOpaque)));
    if (!staticSceneProvenUniform) {
        const unionBox = unionNonEmptyBBoxes(nonTransparentSolids.map((c) => c.bbox));
        if (unionBox.width > 0 && unionBox.height > 0) {
            const contributorIds = nonTransparentSolids.map((c) => c.nodeId);
            const contributorPaths = nonTransparentSolids.map((c) => c.layerPath);
            const sceneWorstStatus = worstPixelStatus(hasDocumentBinaryCorruption ? 'CORRUPT_CHANNEL_DATA' : 'VERIFIED', ...nonTransparentSolids.map((c) => worstPixelStatus(c.pixelVerificationStatus, nodeContextStatus.get(c.nodeId))));
            const sceneDigest = crypto
                .createHash('sha256')
                .update(JSON.stringify(nonTransparentSolids.map((c) => ({
                id: c.nodeId,
                box: c.bbox,
                hex: c.solidHex,
                d: c.digest,
            }))))
                .digest('hex');
            const unitId = makeStableUnitId(sourceDigest, contributorIds.join('+'), 'STATIC_COMPOSED_SCENE');
            ocrScanUnits.push({
                unitId,
                sectionId: computeProvisionalBandId(unionBox),
                sectioningMethod: PROVISIONAL_SECTIONING_METHOD,
                unitKind: 'STATIC_COMPOSED_SCENE',
                pixelVerificationStatus: sceneWorstStatus,
                sourceDigest,
                pixelDigest: sceneDigest,
                contributorNodeIds: contributorIds,
                contributorLayerPaths: contributorPaths,
                canvasRect: unionBox,
                pixelToCanvas: [1, 0, 0, 1, unionBox.left, unionBox.top],
                priority: unionBox.width * unionBox.height >= minBucketCArea ? 'HIGH' : 'MEDIUM',
                renderRecipeVersion: 'p02.v4',
            });
        }
    }
    // ==================== R2-002 / R3-002 / R5-002：精确可见覆盖面积与合成画面未覆盖区一致性校验（不以 bucketC 是否为空作为充分条件！） ====================
    let finalRasterCoverage = hasIncompleteRasterCoverage ? 'PARTIAL' : 'LAYERED_COMPLETE';
    const hasMeaningfulNonTransparentVisualLayer = bucketA.length > 0 ||
        bucketC.length > 0 ||
        ocrScanUnits.length > 0 ||
        bucketB.some((b) => b.kind !== 'ADJUSTMENT_LAYER' &&
            b.rasterDecision?.provenTextFreeReason !== 'FULLY_TRANSPARENT');
    if (!hasMeaningfulNonTransparentVisualLayer) {
        if (psd.rawCompositeData && psd.rawCompositeData.byteLength > 0) {
            const compOutcome = inspectCompositeFallback(true);
            if (compOutcome.rasterCoverage === 'UNREADABLE') {
                layerStats.bucketACount = bucketA.length;
                layerStats.excludedTextCount = excludedTextLayers.length;
                layerStats.bucketBCount = bucketB.length;
                layerStats.bucketCCount = bucketC.length;
                return {
                    rasterCoverage: 'UNREADABLE',
                    parseError: compOutcome.parseError,
                    layerStats,
                    layerGraph: internalNodes.map((n) => n.relation),
                    bucketA,
                    excludedTextLayers,
                    bucketB,
                    bucketC,
                    ocrScanUnits,
                    lossCounts,
                    allLossItems,
                    documentEffectsVisible,
                    fontUsage,
                    unresolvedFontReferences,
                    missingFontLayerIds,
                    substitutedTextLayerIds,
                    unresolvedSmartObjectCount,
                    hasUnscannableUnresolvedSmartObject,
                    unresolvedTextColorCount,
                    textTransformOrRunDegradedCount,
                    hasHardTextRunOrDegenerateError,
                    orphanClippingCount,
                    visibilityUncertainCount,
                    hasParseDegraded: true,
                };
            }
            finalRasterCoverage = hasIncompleteRasterCoverage ? 'PARTIAL' : compOutcome.rasterCoverage;
        }
        else {
            finalRasterCoverage = 'PARTIAL';
        }
    }
    else if (psd.rawCompositeData && psd.rawCompositeData.byteLength > 0) {
        // R5-002 & R6-001 & R6-010 & R7-001 & R9-003：始终独立核验最终合成画面与各层 Porter-Duff 叠加结果的一致性，绝不因底层不透明已送扫而跳过！
        if ((bucketA.length === 0 && ocrScanUnits.length === 0) || compositeOverBudget || hasCompositeCorruption) {
            const compOutcome = inspectCompositeFallback(false);
            if (compOutcome.rasterCoverage === 'PARTIAL' || compOutcome.rasterCoverage === 'UNREADABLE') {
                finalRasterCoverage = 'PARTIAL';
            }
        }
        else {
            const dec = ensureDecodedCompositeImage();
            if (dec.status === 'OVER_BUDGET') {
                const compOutcome = inspectCompositeFallback(false);
                if (compOutcome.rasterCoverage === 'PARTIAL' || compOutcome.rasterCoverage === 'UNREADABLE') {
                    finalRasterCoverage = 'PARTIAL';
                }
            }
            else if (dec.status !== 'DECODED') {
                finalRasterCoverage = 'PARTIAL';
            }
            else if (hasNonUniformUncoveredCompositePixels(dec.img, canvasWidth, canvasHeight, [], alphaCoveredEntries)) {
                const compOutcome = inspectCompositeFallback(false);
                if (compOutcome.rasterCoverage === 'PARTIAL' || compOutcome.rasterCoverage === 'UNREADABLE') {
                    finalRasterCoverage = 'PARTIAL';
                }
            }
        }
    }
    // ==================== Pass 3: 候选侧与活字侧双向完整有效蒙版/剪切 Alpha 相交 + 并集覆盖率 + 同步扫描单元优先级（R2-020 / R3-017 / R5-012） ====================
    const collectEffectiveAlphaMasksForNode = (targetNodeId) => {
        const visited = new Set();
        const masks = [];
        let complete = true;
        let alwaysZero = false;
        const visitMaskNode = (nodeId, includeOwnPixels) => {
            if (!complete || alwaysZero || visited.has(nodeId))
                return;
            visited.add(nodeId);
            const n = nodeById.get(nodeId);
            if (!n) {
                complete = false;
                return;
            }
            const r = n.relation;
            if (includeOwnPixels) {
                if (r.nodeKind === 'GROUP') {
                    complete = false;
                    return;
                }
                const pix = clipBasePixelsByNodeId.get(nodeId) ??
                    bucketCPixelsByNodeId.get(nodeId) ??
                    bucketAPixelsByNodeId.get(nodeId);
                if (!pix) {
                    complete = false;
                    return;
                }
                masks.push({
                    data: pix.data,
                    bbox: pix.bbox,
                    channelOffset: 3,
                    defaultAlpha: 0,
                });
            }
            // 生效矢量蒙版未做贝塞尔光栅化，无法断言精确像素交集，诚实标未知（complete=false）
            if (r.masks.vectorMask?.enabled) {
                complete = false;
                return;
            }
            // R6-011：蒙版密度与羽化参与有效 Alpha 判定——density < 1 时有效灰度下界 = 255*(1-density) > 0 绝不能产生完全遮挡；
            // density === 1 且 feather > 0 时未做高斯卷积，无法断言精确零实交，诚实标 complete=false (alphaOverlapCount=null)！
            const applyRasterMaskConstraint = (maskRec, maskImageData) => {
                if (!maskRec ||
                    !maskRec.enabled ||
                    (maskRec.fromVectorData && !maskRec.orphanDerivedMask) ||
                    maskRec.pixelVerifiedNonUniform === false) {
                    return;
                }
                const effDensity = typeof maskRec.density === 'number' && Number.isFinite(maskRec.density)
                    ? clamp(maskRec.density, 0, 1)
                    : 1;
                // 8-bit Photoshop 密度 < 1（有效最小灰度 >= 1）无法将任何像素的 Alpha 衰减为 0
                if (effDensity < 1 - 1e-6) {
                    return;
                }
                const effFeather = typeof maskRec.feather === 'number' && Number.isFinite(maskRec.feather) ? maskRec.feather : 0;
                if (maskRec.bbox && maskRec.bbox.width > 0 && maskRec.bbox.height > 0) {
                    if (effFeather > 0) {
                        complete = false;
                        return;
                    }
                    if (maskImageData) {
                        masks.push({
                            data: maskImageData,
                            bbox: maskRec.bbox,
                            channelOffset: 0,
                            defaultAlpha: maskRec.defaultColor ?? 255,
                        });
                    }
                    else {
                        complete = false;
                        return;
                    }
                }
                else if ((maskRec.defaultColor ?? 255) === 0) {
                    alwaysZero = true;
                    return;
                }
            };
            applyRasterMaskConstraint(r.masks.userMask, n.userMaskImageData);
            if (!complete || alwaysZero)
                return;
            applyRasterMaskConstraint(r.masks.realMask, n.realMaskImageData);
            if (!complete || alwaysZero)
                return;
            if (r.clipBaseId !== null) {
                visitMaskNode(r.clipBaseId, true);
            }
            if (r.parentId !== null) {
                visitMaskNode(r.parentId, false);
            }
        };
        visitMaskNode(targetNodeId, false);
        return { complete, alwaysZero, masks };
    };
    const scanUnitById = new Map();
    for (const u of ocrScanUnits) {
        scanUnitById.set(u.unitId, u);
    }
    for (const candidate of bucketC) {
        let bboxOverlaps = 0;
        let alphaOverlaps = 0;
        let alphaCheckedAll = true;
        const overlapIntersections = [];
        const cPix = bucketCPixelsByNodeId.get(candidate.layerId);
        const candMaskChain = collectEffectiveAlphaMasksForNode(candidate.layerId);
        for (const textLayer of bucketA) {
            if (!bboxesOverlap(candidate.bbox, textLayer.canvasClippedBBox))
                continue;
            bboxOverlaps += 1;
            const inter = intersectBBox(candidate.bbox, textLayer.canvasClippedBBox);
            if (inter.width > 0 && inter.height > 0) {
                overlapIntersections.push(inter);
            }
            const aPix = bucketAPixelsByNodeId.get(textLayer.layerId);
            const textMaskChain = collectEffectiveAlphaMasksForNode(textLayer.layerId);
            if (candMaskChain.alwaysZero || textMaskChain.alwaysZero) {
                continue;
            }
            if (cPix && aPix && candMaskChain.complete && textMaskChain.complete) {
                const extraMasks = [...candMaskChain.masks, ...textMaskChain.masks];
                if (inter.width > 0 &&
                    inter.height > 0 &&
                    hasPixelAlphaIntersectionInClip(cPix.data, cPix.bbox, aPix.data, aPix.bbox, inter, extraMasks)) {
                    alphaOverlaps += 1;
                }
            }
            else {
                alphaCheckedAll = false;
            }
        }
        const unionCoveredArea = computeUnionRectArea(overlapIntersections);
        candidate.bboxOverlapCount = bboxOverlaps;
        candidate.alphaOverlapCount = alphaCheckedAll ? alphaOverlaps : null;
        candidate.overlappingLiveTextCount = alphaCheckedAll ? alphaOverlaps : bboxOverlaps;
        candidate.visibleTextCoverageRatio = Number(clamp(unionCoveredArea / Math.max(1, candidate.visibleAreaPx), 0, 1).toFixed(4));
        if (candidate.overlappingLiveTextCount === 0 &&
            (candidate.unitKind === 'COMPOSITE_DOCUMENT' ||
                (candidate.width >= canvasWidth * 0.65 && candidate.height >= 260)) &&
            !candidate.reasons.includes('ZERO_LIVE_TEXT_IN_BAND')) {
            candidate.reasons.push('ZERO_LIVE_TEXT_IN_BAND');
            candidate.priority = 'HIGH';
        }
        const linkedUnit = scanUnitById.get(candidate.unitId);
        if (linkedUnit) {
            linkedUnit.priority = candidate.priority;
        }
    }
    const prioRank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    bucketC.sort((a, b) => prioRank[a.priority] - prioRank[b.priority] || a.bbox.top - b.bbox.top);
    ocrScanUnits.sort((a, b) => prioRank[a.priority] - prioRank[b.priority] || a.canvasRect.top - b.canvasRect.top);
    layerStats.bucketACount = bucketA.length;
    layerStats.excludedTextCount = excludedTextLayers.length;
    layerStats.bucketBCount = bucketB.length;
    layerStats.bucketCCount = bucketC.length;
    return {
        visualCandidates: visualCandidates(),
        rasterCoverage: finalRasterCoverage,
        parseError: null,
        layerStats,
        layerGraph: internalNodes.map((n) => n.relation),
        bucketA,
        excludedTextLayers,
        bucketB,
        bucketC,
        ocrScanUnits,
        lossCounts,
        allLossItems,
        documentEffectsVisible,
        fontUsage,
        unresolvedFontReferences,
        missingFontLayerIds,
        substitutedTextLayerIds,
        unresolvedSmartObjectCount,
        hasUnscannableUnresolvedSmartObject,
        unresolvedTextColorCount,
        textTransformOrRunDegradedCount,
        hasHardTextRunOrDegenerateError,
        orphanClippingCount,
        visibilityUncertainCount,
        hasParseDegraded,
    };
}
function deepFreeze(value) {
    if (value === null || typeof value !== 'object')
        return value;
    if (Object.isFrozen(value))
        return value;
    Object.freeze(value);
    for (const key of Object.keys(value)) {
        const child = value[key];
        if (child !== null && typeof child === 'object') {
            deepFreeze(child);
        }
    }
    return value;
}
function cloneFrozenRequest(request) {
    return deepFreeze({
        psdPath: request.psdPath,
        sourceDigest: request.sourceDigest,
        canvasWidth: request.canvasWidth,
        canvasHeight: request.canvasHeight,
        candidates: structuredClone(request.candidates),
        scanUnits: structuredClone(request.scanUnits),
    });
}
/** R8-021：单次不可变快照 OCR 适配器身份/模式/调用方法，彻底杜绝动态 mode getter 翻转或抛错导致 inspectPsdBuffer 裸 rejected！ */
function snapshotOcrAdapterSafe(rawAdapter) {
    if (rawAdapter === undefined) {
        return { adapter: createOfflineHeuristicOcrAdapter(), error: null };
    }
    const makeBrokenFallback = (reason) => ({
        adapter: Object.freeze({
            adapterId: 'invalid-ocr-adapter',
            mode: 'EXTERNAL_OCR',
            async scanBucketCCandidates() {
                throw new Error(reason);
            },
        }),
        error: reason,
    });
    if (utilTypes.isProxy(rawAdapter) || typeof rawAdapter !== 'object' || rawAdapter === null) {
        return makeBrokenFallback('OCR 适配器对象非法或为 Proxy，拒绝执行。');
    }
    const obj = rawAdapter;
    let rawId;
    let rawMode;
    let rawFn;
    try {
        rawId = obj['adapterId'];
        rawMode = obj['mode'];
        rawFn = obj['scanBucketCCandidates'];
    }
    catch (err) {
        return makeBrokenFallback(`读取 OCR 适配器身份/模式属性抛出异常：${safeFormatDiagnosticValue(err).slice(0, 180)}`);
    }
    if (typeof rawId !== 'string' || !rawId.trim()) {
        return makeBrokenFallback(`OCR 适配器 adapterId 非法（${safeFormatDiagnosticValue(rawId)}）。`);
    }
    if (rawMode !== 'OFFLINE_HEURISTIC' && rawMode !== 'EXTERNAL_OCR') {
        return makeBrokenFallback(`OCR 适配器 mode 非法（${safeFormatDiagnosticValue(rawMode)}）。`);
    }
    // R9-011：先通过 util.types.isProxy 拦截可调用 Proxy（含已撤销 Proxy，不抛未捕获异常），
    // 再使用模块加载时捕获的 SAFE_REFLECT_APPLY 直接调用真实函数引用，彻底绕过函数自有/缺失/抛错的 bind 属性！
    if (utilTypes.isProxy(rawFn) || typeof rawFn !== 'function') {
        return makeBrokenFallback('OCR 适配器缺少合法非 Proxy 的 scanBucketCCandidates 函数。');
    }
    const capturedFn = rawFn;
    const boundScan = async (req) => SAFE_REFLECT_APPLY(capturedFn, rawAdapter, [req]);
    return {
        adapter: Object.freeze({
            adapterId: rawId,
            mode: rawMode,
            scanBucketCCandidates: boundScan,
        }),
        error: null,
    };
}
/** 单次只读抽取全部选项字段，彻底杜绝动态 getter 在 file/buffer 跨层调用时被二次读取触发翻转（R3-014 & R4 & R8-021） */
function snapshotInspectOptions(options) {
    const rawCustom = options.customFontRules;
    const safeCustomFontRules = rawCustom !== undefined ? validateAndSnapshotCustomFontRules(rawCustom) : undefined;
    let rawAdapter;
    let adapterPropError = null;
    try {
        rawAdapter = options.ocrAdapter;
    }
    catch (err) {
        adapterPropError = `读取 options.ocrAdapter 属性抛出异常：${safeFormatDiagnosticValue(err).slice(0, 180)}`;
    }
    const snappedAdapter = adapterPropError
        ? {
            adapter: Object.freeze({
                adapterId: 'invalid-ocr-adapter',
                mode: 'EXTERNAL_OCR',
                async scanBucketCCandidates() {
                    throw new Error(adapterPropError);
                },
            }),
            error: adapterPropError,
        }
        : snapshotOcrAdapterSafe(rawAdapter);
    const tenantBrandNames = options.tenantBrandNames;
    return {
        semantic: { sourceScenario: options.sourceScenario, tenantBrandNames: tenantBrandNames?.slice() },
        relativePath: options.relativePath,
        sampleRole: options.sampleRole,
        ocrAdapter: snappedAdapter.adapter,
        adapterSnapshotError: snappedAdapter.error,
        safeCustomFontRules,
        bucketCMinAreaPx: options.bucketCMinAreaPx,
        maxLossItems: options.maxLossItems,
        inspectEmbeddedSmartObjects: options.inspectEmbeddedSmartObjects,
    };
}
/** R9-026：对 Buffer 来源元数据做单次只读快照并锚定实际字节长度，杜绝 getter 跨请求/报告多次触发翻转及字节数/MB 不一致！ */
function snapshotBufferSourceMeta(bytes, rawMeta) {
    const actualBytes = bytes.byteLength;
    let rawFilePath;
    let rawRelativePath;
    let rawSampleRole;
    let rawDeclaredSize;
    if (rawMeta && typeof rawMeta === 'object' && !utilTypes.isProxy(rawMeta)) {
        try {
            rawFilePath = Reflect.get(rawMeta, 'filePath');
        }
        catch {
            rawFilePath = undefined;
        }
        try {
            rawRelativePath = Reflect.get(rawMeta, 'relativePath');
        }
        catch {
            rawRelativePath = undefined;
        }
        try {
            rawSampleRole = Reflect.get(rawMeta, 'sampleRole');
        }
        catch {
            rawSampleRole = undefined;
        }
        try {
            rawDeclaredSize = Reflect.get(rawMeta, 'fileSizeBytes');
        }
        catch {
            rawDeclaredSize = undefined;
        }
    }
    const safeFilePath = typeof rawFilePath === 'string' && rawFilePath.length > 0 ? rawFilePath : '(memory-buffer.psd)';
    const safeRelativePath = typeof rawRelativePath === 'string' && rawRelativePath.length > 0
        ? rawRelativePath
        : path.basename(safeFilePath);
    const safeSampleRole = typeof rawSampleRole === 'string' ? rawSampleRole : undefined;
    const sizeMismatchNote = rawDeclaredSize !== undefined && rawDeclaredSize !== actualBytes
        ? `Buffer 来源声明字节数（${safeFormatDiagnosticValue(rawDeclaredSize)}）与实际 Buffer 字节数（${actualBytes}）不一致，报告已统一采用实际 Buffer 大小。`
        : null;
    const frozenMeta = Object.freeze({
        filePath: safeFilePath,
        relativePath: safeRelativePath,
        ...(safeSampleRole !== undefined ? { sampleRole: safeSampleRole } : {}),
        fileSizeBytes: actualBytes,
    });
    return { meta: frozenMeta, sizeMismatchNote };
}
async function inspectPsdBufferInternal(bytes, meta, snapped, digestKind, startedAtMs, initialDiagnostics = []) {
    const { ocrAdapter, safeCustomFontRules } = snapped;
    // R3-020：Buffer 入口同样先检查实际字节上限（早于哈希与 PSD 解码）
    if (bytes.byteLength > MAX_PSD_FILE_BYTES) {
        const header = readPsdHeaderFromBytes(bytes.subarray(0, Math.min(26, bytes.byteLength)));
        const sizeDigest = crypto
            .createHash('sha256')
            .update(`${meta.filePath}:${bytes.byteLength}:BUFFER_TOO_LARGE`)
            .digest('hex');
        return buildSpecialOrErrorResult({
            semantic: snapped.semantic,
            startedAtMs,
            meta,
            sourceDigest: sizeDigest,
            digestKind: 'METADATA_FINGERPRINT_FILE_TOO_LARGE',
            header,
            status: 'PARSE_ERROR',
            specialFormatReason: null,
            parseError: `FILE_SIZE_EXCEEDS_LIMIT:${bytes.byteLength}>${MAX_PSD_FILE_BYTES}`,
            rasterCoverage: 'UNREADABLE',
            adapterId: ocrAdapter.adapterId,
            adapterMode: ocrAdapter.mode,
        });
    }
    const sourceDigest = crypto.createHash('sha256').update(bytes).digest('hex');
    const header = readPsdHeaderFromBytes(bytes);
    if (!header.valid) {
        return buildSpecialOrErrorResult({
            semantic: snapped.semantic,
            startedAtMs,
            meta,
            sourceDigest,
            digestKind,
            header,
            status: 'PARSE_ERROR',
            specialFormatReason: 'INVALID_HEADER',
            parseError: header.error ?? 'INVALID_PSD_HEADER',
            rasterCoverage: 'UNREADABLE',
            adapterId: ocrAdapter.adapterId,
            adapterMode: ocrAdapter.mode,
        });
    }
    const specialReason = getSpecialFormatReason(header);
    if (specialReason) {
        return buildSpecialOrErrorResult({
            semantic: snapped.semantic,
            startedAtMs,
            meta,
            sourceDigest,
            digestKind,
            header,
            status: 'SPECIAL_FORMAT',
            specialFormatReason: specialReason,
            parseError: null,
            rasterCoverage: 'NOT_APPLICABLE_SPECIAL_FORMAT',
            adapterId: ocrAdapter.adapterId,
            adapterMode: ocrAdapter.mode,
        });
    }
    // R3-010：在 ag-psd 破坏性归一化前先对原始 TySh/EngineData 做只读预审计
    const rawEngineAudits = auditRawPsdTextEngineData(bytes);
    const parseDiagnostics = [...initialDiagnostics];
    let psd;
    try {
        ensurePureImageDataRuntime();
        psd = readPsd(bytes, {
            useRawData: true,
            skipThumbnail: true,
            skipLinkedFilesData: snapped.inspectEmbeddedSmartObjects === false,
            useImageData: true,
            logMissingFeatures: true,
            debug: true,
            log: (...args) => {
                const msg = args.map((a) => safeFormatDiagnosticValue(a)).join(' ');
                if (msg === 'Unread section data')
                    return;
                parseDiagnostics.push(msg);
            },
        });
    }
    catch (err) {
        const message = safeFormatDiagnosticValue(err);
        return buildSpecialOrErrorResult({
            semantic: snapped.semantic,
            startedAtMs,
            meta,
            sourceDigest,
            digestKind,
            header,
            status: 'PARSE_ERROR',
            specialFormatReason: null,
            parseError: message.slice(0, 240),
            rasterCoverage: 'UNREADABLE',
            adapterId: ocrAdapter.adapterId,
            adapterMode: ocrAdapter.mode,
        });
    }
    const analysis = analyzeParsedPsd(psd, header, sourceDigest, parseDiagnostics, rawEngineAudits, {
        bucketCMinAreaPx: snapped.bucketCMinAreaPx,
        inspectEmbeddedSmartObjects: snapped.inspectEmbeddedSmartObjects,
    });
    if (analysis.rasterCoverage === 'UNREADABLE' && analysis.parseError) {
        return buildSpecialOrErrorResult({
            semantic: snapped.semantic,
            startedAtMs,
            meta,
            sourceDigest,
            digestKind,
            header,
            status: 'PARSE_ERROR',
            specialFormatReason: null,
            parseError: analysis.parseError,
            rasterCoverage: 'UNREADABLE',
            adapterId: ocrAdapter.adapterId,
            adapterMode: ocrAdapter.mode,
        });
    }
    const fontAudit = buildFontAuditReport(analysis.fontUsage, safeCustomFontRules, {
        unresolvedFontReferences: analysis.unresolvedFontReferences,
        missingFontLayerIds: analysis.missingFontLayerIds,
        substitutedTextLayerIds: analysis.substitutedTextLayerIds,
    });
    const scanUnits = analysis.ocrScanUnits;
    let ocrUnitResults = [];
    const adapterErrors = [];
    if (snapped.adapterSnapshotError) {
        adapterErrors.push({
            code: 'ADAPTER_THREW_ERROR',
            unitId: null,
            detail: snapped.adapterSnapshotError,
        });
    }
    else if (scanUnits.length > 0 && ocrAdapter.mode === 'EXTERNAL_OCR') {
        const frozenRequest = cloneFrozenRequest({
            psdPath: meta.filePath,
            sourceDigest,
            canvasWidth: header.width,
            canvasHeight: header.height,
            candidates: analysis.bucketC,
            scanUnits,
        });
        try {
            const rawRes = await ocrAdapter.scanBucketCCandidates(frozenRequest);
            if (!Array.isArray(rawRes)) {
                adapterErrors.push({
                    code: 'INVALID_RESULT_PAYLOAD',
                    unitId: null,
                    detail: 'OCR 适配器返回了非数组响应，禁止判为 CLEAN。',
                });
            }
            else {
                ocrUnitResults = rawRes;
            }
        }
        catch (err) {
            // R3-019：安全格式化任何抛出的异常（包括 { toString: null }）
            adapterErrors.push({
                code: 'ADAPTER_THREW_ERROR',
                unitId: null,
                detail: `外部 OCR 适配器执行异常：${safeFormatDiagnosticValue(err).slice(0, 240)}`,
            });
        }
    }
    else if (scanUnits.length > 0 && ocrAdapter.mode === 'OFFLINE_HEURISTIC') {
        try {
            await ocrAdapter.scanBucketCCandidates(cloneFrozenRequest({
                psdPath: meta.filePath,
                sourceDigest,
                canvasWidth: header.width,
                canvasHeight: header.height,
                candidates: analysis.bucketC,
                scanUnits,
            }));
        }
        catch (err) {
            adapterErrors.push({
                code: 'ADAPTER_THREW_ERROR',
                unitId: null,
                detail: `离线启发式适配器异常：${safeFormatDiagnosticValue(err).slice(0, 240)}`,
            });
        }
    }
    let sweepStatus;
    let ocrCoverageComplete = false;
    let succeededUnitCount = 0;
    let failedOrSkippedUnitCount = 0;
    let missingUnitIds = [];
    let protocolIssues = [...adapterErrors];
    let totalProtocolIssueCount = adapterErrors.length;
    let omittedProtocolIssueCount = 0;
    let ocrHits = [];
    let lowConfidenceHits = [];
    const rasterCoverageComplete = analysis.rasterCoverage === 'LAYERED_COMPLETE' || analysis.rasterCoverage === 'COMPOSITE_ONLY';
    if (adapterErrors.length > 0) {
        ocrCoverageComplete = false;
        missingUnitIds = scanUnits.map((u) => u.unitId);
        sweepStatus = 'FAILED';
    }
    else if (scanUnits.length === 0) {
        if (rasterCoverageComplete && !analysis.hasUnscannableUnresolvedSmartObject && !analysis.hasParseDegraded) {
            ocrCoverageComplete = true;
            sweepStatus = 'CLEAN';
        }
        else {
            ocrCoverageComplete = false;
            sweepStatus = analysis.hasParseDegraded ? 'FAILED' : 'PARTIAL';
        }
    }
    else if (ocrAdapter.mode === 'OFFLINE_HEURISTIC') {
        ocrCoverageComplete = false;
        missingUnitIds = scanUnits.map((u) => u.unitId);
        sweepStatus = 'PENDING_OFFLINE_HEURISTIC';
    }
    else {
        try {
            const evaluated = evaluateOcrUnitResults({
                sourceDigest,
                canvasWidth: header.width,
                canvasHeight: header.height,
                scanUnits,
                results: ocrUnitResults,
            });
            ocrCoverageComplete = evaluated.ocrCoverageComplete;
            succeededUnitCount = evaluated.succeededUnitCount;
            failedOrSkippedUnitCount = evaluated.failedOrSkippedUnitCount;
            missingUnitIds = evaluated.missingUnitIds;
            protocolIssues = [...protocolIssues, ...evaluated.protocolIssues];
            totalProtocolIssueCount += evaluated.totalProtocolIssueCount;
            omittedProtocolIssueCount += evaluated.omittedProtocolIssueCount;
            ocrHits = evaluated.hits;
            lowConfidenceHits = evaluated.lowConfidenceHits;
            if (ocrHits.length > 0) {
                sweepStatus = 'FAKE_TEXT_FLAGGED';
            }
            else if (!ocrCoverageComplete) {
                sweepStatus = succeededUnitCount > 0 ? 'PARTIAL' : 'FAILED';
            }
            else if (lowConfidenceHits.length > 0) {
                sweepStatus = 'REVIEW_REQUIRED';
            }
            else if (!rasterCoverageComplete || analysis.hasUnscannableUnresolvedSmartObject || analysis.hasParseDegraded) {
                ocrCoverageComplete = false;
                sweepStatus = 'PARTIAL';
            }
            else {
                sweepStatus = 'CLEAN';
            }
        }
        catch (err) {
            ocrCoverageComplete = false;
            missingUnitIds = scanUnits.map((u) => u.unitId);
            protocolIssues.push({
                code: 'INVALID_RESULT_PAYLOAD',
                unitId: null,
                detail: `OCR 回包协议评估发生异常并已安全拦截：${safeFormatDiagnosticValue(err).slice(0, 240)}`,
            });
            totalProtocolIssueCount += 1;
            sweepStatus = 'FAILED';
        }
    }
    // R3-027：OCR 阶段全部风险经统一 appendLossRiskItem 记账，彻底消除手工多套计数！
    for (const hit of ocrHits) {
        analysis.lossCounts.bucketCOcrFakeTextHits += 1;
        appendLossRiskItem(analysis.lossCounts, analysis.allLossItems, {
            code: 'BUCKET_C_OCR_FAKE_TEXT_HIT',
            severity: hit.severity,
            category: 'BUCKET_C_OCR',
            layerId: hit.layerId,
            layerPath: hit.layerPath,
            layerName: hit.layerPath.split('/').pop() ?? hit.layerPath,
            visible: true,
            detail: `桶 C 死图检出疑似烧死假字「${hit.normalizedText}」（类别: ${hit.category}，命中规则: ${hit.matchedPatterns.join(', ')}，置信度: ${hit.confidence}${hit.reassembledFromFragments ? (hit.crossUnitReassembled ? '，经跨单元拆字重组' : '，经拆字重组') : ''}）。`,
            recommendation: hit.actionRequired === 'ERASE_AND_REBUILD_BUCKET_A'
                ? '触发 PB-TPL-02 扫雷卡：必须擦除旧促销/价格/尺码假字并重建桶 A 活字槽，清零前硬阻断确认。'
                : '触发 PB-TPL-02 扫雷卡：人工审阅确认是否擦除重建活字槽或结合业务证据处理。',
        });
    }
    for (const lhit of lowConfidenceHits) {
        appendLossRiskItem(analysis.lossCounts, analysis.allLossItems, {
            code: 'BUCKET_C_OCR_LOW_CONFIDENCE',
            severity: 'MEDIUM',
            category: 'BUCKET_C_OCR',
            layerId: lhit.layerId,
            layerPath: lhit.layerPath,
            layerName: lhit.layerPath.split('/').pop() ?? lhit.layerPath,
            visible: true,
            detail: `桶 C OCR 检出低置信度文本「${lhit.normalizedText}」（confidence=${lhit.confidence}${lhit.reassembledFromFragments ? '，含混合置信度拆字重组' : ''}），禁止静默忽略或自动误判，须人工复检。`,
            recommendation: '人工放大复核原区域像素，确认是否存在真实假字。',
        });
    }
    if (ocrAdapter.mode === 'EXTERNAL_OCR' && !ocrCoverageComplete) {
        appendLossRiskItem(analysis.lossCounts, analysis.allLossItems, {
            code: 'BUCKET_C_OCR_COVERAGE_INCOMPLETE',
            severity: 'HIGH',
            category: 'BUCKET_C_OCR',
            layerId: null,
            layerPath: null,
            layerName: null,
            visible: true,
            detail: `外部 OCR 扫雷未完成全覆盖（status=${sweepStatus}，submitted=${scanUnits.length}，succeeded=${succeededUnitCount}，missing=${missingUnitIds.length}，protocolIssues=${protocolIssues.length}），禁止判定为 CLEAN。`,
            recommendation: '针对失败/缺失的 unitId 重试 OCR 扫雷或排查适配器协议违规。',
        });
    }
    const maxLossItems = snapped.maxLossItems ?? DEFAULT_MAX_LOSS_ITEMS;
    const { retained, truncatedItemCount, omittedBySeverity } = prioritizeAndTruncateLossItems(analysis.allLossItems, maxLossItems);
    const overallRiskLevel = computeOverallRiskLevel('OK', analysis.lossCounts, sweepStatus);
    const difficulty = classifyDifficulty('OK', header, analysis.bucketA.length, analysis.lossCounts);
    const allPendingReviewHits = [...ocrHits, ...lowConfidenceHits];
    const lossReport = {
        overallRiskLevel,
        documentEffectsVisible: analysis.documentEffectsVisible,
        counts: analysis.lossCounts,
        totalItemCount: analysis.allLossItems.length,
        retainedItemCount: retained.length,
        truncatedItemCount,
        omittedBySeverity,
        items: retained,
        parseDiagnostics,
        bucketCOcrSweepStatus: sweepStatus,
        bucketCOcrFakeTextHits: ocrHits,
        bucketCOcrAllReviewHits: allPendingReviewHits,
    };
    const bucketCOcrSweep = {
        adapterId: ocrAdapter.adapterId,
        mode: ocrAdapter.mode,
        status: sweepStatus,
        ocrCoverageComplete,
        submittedUnitCount: scanUnits.length,
        succeededUnitCount,
        failedOrSkippedUnitCount,
        missingUnitIds,
        protocolIssues,
        totalProtocolIssueCount,
        omittedProtocolIssueCount,
        candidateCount: analysis.bucketC.length,
        highPriorityCandidateCount: analysis.bucketC.filter((c) => c.priority === 'HIGH').length,
        fakeTextHitCount: ocrHits.length,
        lowConfidenceReviewCount: lowConfidenceHits.length,
        hits: ocrHits,
        lowConfidenceHits,
        allPendingReviewHits,
    };
    const admission = buildAdmission({
        status: 'OK',
        specialFormatReason: null,
        parseError: null,
        rasterCoverage: analysis.rasterCoverage,
        ocrSweep: bucketCOcrSweep,
        fontAudit,
        lossReport,
        unresolvedSmartObjectCount: analysis.unresolvedSmartObjectCount,
        unresolvedTextColorCount: analysis.unresolvedTextColorCount,
        textTransformOrRunDegradedCount: analysis.textTransformOrRunDegradedCount,
        hasHardTextRunOrDegenerateError: analysis.hasHardTextRunOrDegenerateError,
        orphanClippingCount: analysis.orphanClippingCount,
        visibilityUncertainCount: analysis.visibilityUncertainCount,
        hasParseDegraded: analysis.hasParseDegraded,
    });
    const result = {
        schemaVersion: 'p02.v4',
        classificationStage: 'HEURISTIC_ANALYSIS_ONLY',
        inspectedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAtMs,
        filePath: meta.filePath,
        relativePath: meta.relativePath ?? path.basename(meta.filePath),
        sampleRole: meta.sampleRole ?? null,
        fileSizeBytes: meta.fileSizeBytes,
        fileSizeMB: Number((meta.fileSizeBytes / (1024 * 1024)).toFixed(2)),
        sourceDigest,
        digestKind,
        status: 'OK',
        specialFormatReason: null,
        parseError: null,
        difficulty,
        header,
        admission,
        layerStats: analysis.layerStats,
        layerGraph: analysis.layerGraph,
        buckets: {
            bucketA: analysis.bucketA,
            excludedTextLayers: analysis.excludedTextLayers,
            bucketB: analysis.bucketB,
            bucketC: analysis.bucketC,
        },
        ocrScanUnits: scanUnits,
        lossReport,
        fontAudit,
        bucketCOcrSweep,
    };
    result.semanticManifest = buildSemanticManifest(result, { ...snapped.semantic, visualCandidates: analysis.visualCandidates });
    return result;
}
/**
 * 内存缓冲区解析入口（与 inspectPsdFile 共享一致的字节大小上限、单次只读选项快照及异常安全格式化，digestKind 诚实标为 BUFFER_CONTENT_SHA256）。
 */
export async function inspectPsdBuffer(bytes, meta, options = {}) {
    const startedAtMs = Date.now();
    const snapped = snapshotInspectOptions(options);
    const { meta: snappedMeta, sizeMismatchNote } = snapshotBufferSourceMeta(bytes, meta);
    return inspectPsdBufferInternal(bytes, snappedMeta, snapped, 'BUFFER_CONTENT_SHA256', startedAtMs, sizeMismatchNote ? [sizeMismatchNote] : []);
}
/**
 * CreateAll Studio P02 标准主入口（供 P06 Agent Harness 与后续服务直接挂载为工具）。
 */
export async function inspectPsdFile(psdPath, options = {}) {
    const startedAtMs = Date.now();
    const snapped = snapshotInspectOptions(options);
    const ocrAdapter = snapped.ocrAdapter;
    const stat = await fs.stat(psdPath);
    const meta = {
        filePath: psdPath,
        fileSizeBytes: stat.size,
        ...(snapped.relativePath !== undefined ? { relativePath: snapped.relativePath } : {}),
        ...(snapped.sampleRole !== undefined ? { sampleRole: snapped.sampleRole } : {}),
    };
    const header = readPsdHeaderFromFile(psdPath);
    const specialReason = getSpecialFormatReason(header);
    if (!header.valid || specialReason) {
        // R3-028：即使对延迟处理的 PSB/特殊格式，也通过低内存流式 SHA-256 输出真实文件内容摘要（不把大文件读入内存！）
        let fileDigest;
        let dKind;
        if (stat.size <= MAX_PSD_FILE_BYTES) {
            fileDigest = await computeFileSha256Streaming(psdPath);
            dKind = 'FILE_CONTENT_SHA256';
        }
        else {
            fileDigest = crypto
                .createHash('sha256')
                .update(`${psdPath}:${stat.size}:${header.format}:${header.width}x${header.height}:${header.bitsPerChannel}:${header.colorModeId}`)
                .digest('hex');
            dKind = 'METADATA_FINGERPRINT_FILE_TOO_LARGE';
        }
        if (!header.valid) {
            return buildSpecialOrErrorResult({
                semantic: snapped.semantic,
                startedAtMs,
                meta,
                sourceDigest: fileDigest,
                digestKind: dKind,
                header,
                status: 'PARSE_ERROR',
                specialFormatReason: 'INVALID_HEADER',
                parseError: header.error ?? 'INVALID_PSD_HEADER',
                rasterCoverage: 'UNREADABLE',
                adapterId: ocrAdapter.adapterId,
                adapterMode: ocrAdapter.mode,
            });
        }
        return buildSpecialOrErrorResult({
            semantic: snapped.semantic,
            startedAtMs,
            meta,
            sourceDigest: fileDigest,
            digestKind: dKind,
            header,
            status: 'SPECIAL_FORMAT',
            specialFormatReason: specialReason,
            parseError: null,
            rasterCoverage: 'NOT_APPLICABLE_SPECIAL_FORMAT',
            adapterId: ocrAdapter.adapterId,
            adapterMode: ocrAdapter.mode,
        });
    }
    if (stat.size > MAX_PSD_FILE_BYTES) {
        const sizeDigest = crypto
            .createHash('sha256')
            .update(`${psdPath}:${stat.size}:FILE_TOO_LARGE`)
            .digest('hex');
        return buildSpecialOrErrorResult({
            semantic: snapped.semantic,
            startedAtMs,
            meta,
            sourceDigest: sizeDigest,
            digestKind: 'METADATA_FINGERPRINT_FILE_TOO_LARGE',
            header,
            status: 'PARSE_ERROR',
            specialFormatReason: null,
            parseError: `FILE_SIZE_EXCEEDS_LIMIT:${stat.size}>${MAX_PSD_FILE_BYTES}`,
            rasterCoverage: 'UNREADABLE',
            adapterId: ocrAdapter.adapterId,
            adapterMode: ocrAdapter.mode,
        });
    }
    const fileBuffer = await fs.readFile(psdPath);
    return inspectPsdBufferInternal(fileBuffer, meta, snapped, 'FILE_CONTENT_SHA256', startedAtMs);
}
//# sourceMappingURL=psd-analyzer.js.map