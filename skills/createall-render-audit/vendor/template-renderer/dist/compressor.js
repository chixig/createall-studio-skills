import { RENDERER_RULES } from './rules-loader.js';
import { resliceRangeAvoidingZones, SmartKnifeBlockedError, verifyZeroCuts } from './smart-knife.js';
const { sliceRules, renderPolicy: { compression: policy } } = RENDERER_RULES;
export class PlatformFeatureDisabledError extends Error {
    platform;
    code = 'FEATURE_GATE_DISABLED';
    statusCode = 403;
    constructor(platform) {
        super(`FEATURE_GATE_DISABLED: ${platform}`);
        this.platform = platform;
        this.name = 'PlatformFeatureDisabledError';
    }
}
export class CompressionQualityFloorError extends Error {
    attempts;
    code = sliceRules.platforms.PDD.slots.carousel_main.binary_compress.floor_err;
    constructor(attempts) {
        super(sliceRules.platforms.PDD.slots.carousel_main.binary_compress.floor_err);
        this.attempts = attempts;
        this.name = 'CompressionQualityFloorError';
    }
}
export function resolvePlatformDetailTarget(platform, options = {}) {
    if (!Object.hasOwn(sliceRules.platforms, platform))
        throw new Error('Unknown platform');
    const rule = sliceRules.platforms[platform];
    if (!rule.enabled || platform === 'KUAISHOU')
        throw new PlatformFeatureDisabledError(platform);
    const detail = rule.detail_slice;
    const requested = options.strictMaxKb;
    let enforcedMaxKb = detail.max_kb;
    if (requested !== undefined && requested !== false) {
        if (platform !== 'PDD')
            throw new Error('strictMaxKb is only supported for PDD');
        enforcedMaxKb = requested === true ? policy.pddStrictAuditMaxKb : requested;
        if (!Number.isSafeInteger(enforcedMaxKb) || enforcedMaxKb < 1 || enforcedMaxKb > policy.pddStrictAuditMaxKb) {
            throw new Error('Invalid PDD strictMaxKb');
        }
    }
    return { platform, ruleMaxKb: detail.max_kb, enforcedMaxKb, maxHeight: detail.max_height_px,
        maxCount: detail.max_count, wirelessWidths: 'wireless_px' in detail ? detail.wireless_px : [detail.target_width_px],
        pcWidth: 'pc_px' in detail ? detail.pc_px : null, formats: detail.formats, nameTemplate: detail.name_tpl };
}
export async function compressImageToBudget(encoder, input, options) {
    const { maxKb, qMin = policy.jpegQualityMin, qMax = policy.jpegQualityMax, qInitial = policy.jpegQualityInitial, maxIters = policy.jpegBinaryMaxIters, chroma444MinQuality = policy.chroma444MinQuality } = options;
    if (![qMin, qMax, qInitial, maxIters, chroma444MinQuality].every(Number.isSafeInteger) ||
        qMin < 1 || qMax > 100 || qInitial < qMin || qInitial > qMax || maxIters < 1 ||
        chroma444MinQuality < 1 || chroma444MinQuality > 100 || !Number.isFinite(maxKb) || maxKb <= 0) {
        throw new Error('Invalid compression settings');
    }
    const attempts = [];
    async function attempt(quality) {
        const chroma = quality >= chroma444MinQuality ? '4:4:4' : '4:2:0';
        const bytes = await encoder.encode(input, { quality, chroma });
        if (!bytes.byteLength)
            throw new Error('Empty encoded image');
        const fits = bytes.byteLength <= maxKb * 1024;
        attempts.push({ quality, chroma, bytes: bytes.byteLength, fits });
        return fits ? { quality, bytes } : null;
    }
    let best = await attempt(qInitial);
    let lo = qMin, hi = qInitial - 1;
    if (!best) {
        for (let i = 0; lo <= hi && i < maxIters; i++) {
            // Reserve the last probe for the floor when no feasible quality has been observed.
            const mid = i === maxIters - 1 && !best ? lo : Math.floor((lo + hi) / 2);
            const hit = await attempt(mid);
            if (hit) {
                best = hit;
                lo = mid + 1;
            }
            else
                hi = mid - 1;
        }
    }
    if (best)
        return { hitQualityFloor: false, ...best, attempts };
    if (options.isFixedSize)
        throw new CompressionQualityFloorError(attempts);
    return { hitQualityFloor: true, attempts };
}
export async function compressSlicesToBudget(encoder, slices, options) {
    const target = resolvePlatformDetailTarget(options.platform, options);
    const checkCount = (count) => {
        if (target.maxCount !== null && count > target.maxCount)
            throw new SmartKnifeBlockedError('PLATFORM_MAX_COUNT');
    };
    checkCount(slices.length);
    if (!slices.length || slices.some((s, i) => !Number.isSafeInteger(s.yStart) || !Number.isSafeInteger(s.yEnd) ||
        s.yStart < 0 || s.yEnd - s.yStart !== s.height || s.height <= 0 || s.height > target.maxHeight ||
        (i > 0 && s.yStart !== slices[i - 1]?.yEnd)) ||
        (slices.at(-1)?.height ?? 0) < sliceRules.smart_knife_defaults.min_tail_height_px ||
        verifyZeroCuts(slices, options.mergedZones).length)
        throw new SmartKnifeBlockedError('INVALID_SLICE_PLAN');
    const results = [];
    const compress = (slice) => compressImageToBudget(encoder, slice, { maxKb: target.enforcedMaxKb, isFixedSize: false });
    for (const [i, slice] of slices.entries()) {
        const result = await compress(slice);
        if (!result.hitQualityFloor) {
            results.push({ ...slice, quality: result.quality, bytes: result.bytes, attempts: result.attempts });
            continue;
        }
        const subMaxH = Math.floor(slice.height * policy.subMaxHeightRatio);
        const parts = resliceRangeAvoidingZones(slice.yStart, slice.yEnd, subMaxH, options.mergedZones, options.rowVar, options.screenBounds, undefined, options.softZones);
        checkCount(results.length + parts.length + slices.length - i - 1);
        for (const part of parts) {
            const retry = await compress(part);
            if (retry.hitQualityFloor)
                throw new CompressionQualityFloorError(retry.attempts);
            results.push({ ...part, quality: retry.quality, bytes: retry.bytes,
                attempts: retry.attempts, parentAttempts: result.attempts });
        }
    }
    return results;
}
//# sourceMappingURL=compressor.js.map