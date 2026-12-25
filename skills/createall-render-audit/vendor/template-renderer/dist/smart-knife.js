import { RENDERER_RULES } from './rules-loader.js';
const defaults = RENDERER_RULES.sliceRules.smart_knife_defaults;
export class SmartKnifeBlockedError extends Error {
    reason;
    code = 'HARD_BLOCK';
    constructor(reason) {
        super(`HARD_BLOCK: ${reason}`);
        this.reason = reason;
        this.name = 'SmartKnifeBlockedError';
    }
}
function checkZone(z) {
    if (!Number.isFinite(z.top) || !Number.isFinite(z.bottom) || z.bottom < z.top)
        throw new SmartKnifeBlockedError('INVALID_ZONE');
}
export function mergeZones(rawZones, totalHeight, bufferPx = defaults.no_cut_buffer_px) {
    if (!Number.isSafeInteger(totalHeight) || totalHeight <= 0 || !Number.isFinite(bufferPx) || bufferPx < 0) {
        throw new SmartKnifeBlockedError('INVALID_DIMENSIONS');
    }
    const zones = [];
    for (const raw of rawZones) {
        checkZone(raw);
        if (raw.top >= totalHeight || raw.bottom <= 0 || raw.top === raw.bottom)
            continue;
        zones.push({ top: Math.max(0, Math.floor(raw.top - bufferPx)), bottom: Math.min(totalHeight, Math.ceil(raw.bottom + bufferPx)) });
    }
    zones.sort((a, b) => a.top - b.top);
    const merged = [];
    for (const z of zones) {
        const last = merged.at(-1);
        // Touching open intervals still have exactly one legal shared edge.
        if (last && z.top < last.bottom)
            last.bottom = Math.max(last.bottom, z.bottom);
        else
            merged.push(z);
    }
    return merged;
}
export function verifyZeroCuts(slices, rawZones) {
    const violations = [];
    rawZones.forEach(checkZone);
    for (const [i, s] of slices.entries()) {
        if (i + 1 === slices.length)
            break;
        rawZones.forEach((zone, zoneIndex) => {
            if (zone.top < s.yEnd && s.yEnd < zone.bottom)
                violations.push({ sliceIndex: i, y: s.yEnd, zoneIndex, zone });
        });
    }
    return violations;
}
function plan(start, end, max, zones, rowVar, boundaries, lookback, minTail, softZones = []) {
    if (![start, end, max, lookback, minTail].every(Number.isSafeInteger) || start < 0 || end <= start ||
        minTail < 1 || max < minTail || lookback < 0)
        throw new SmartKnifeBlockedError('INVALID_DIMENSIONS');
    if (end - start < minTail)
        throw new SmartKnifeBlockedError('UNRESOLVABLE_TAIL');
    const forbidden = new Uint8Array(end - start + 1);
    for (const z of zones) {
        checkZone(z);
        const from = Math.max(start, Math.floor(z.top) + 1), to = Math.min(end + 1, Math.ceil(z.bottom));
        if (from < to)
            forbidden.fill(1, from - start, to - start);
    }
    const softForbidden = new Uint8Array(end - start + 1);
    for (const z of softZones) {
        checkZone(z);
        const from = Math.max(start, Math.floor(z.top) + 1), to = Math.min(end + 1, Math.ceil(z.bottom));
        if (from < to)
            softForbidden.fill(1, from - start, to - start);
    }
    if (forbidden[0] || forbidden[end - start])
        throw new SmartKnifeBlockedError('RANGE_EDGE_INSIDE_ZONE');
    const screens = new Set(boundaries);
    function pick(left, right, feasible, offset = 0) {
        let best = -1, bestRank = Infinity, lowest = Infinity;
        for (let y = right; y > left; y--) {
            if (forbidden[y - start] || (feasible && !feasible[y - offset]))
                continue;
            const v = rowVar[y] ?? Infinity;
            const rank = (softForbidden[y - start] ? 16 : 0) + (y - left < minTail ? 8 : 0) +
                (y < right - lookback ? 4 : 0) +
                (screens.has(y) ? 0 : defaults.prefer_zero_variance_row && v === 0 ? 1 : 2);
            if (rank < bestRank || (rank === bestRank && v < lowest)) {
                best = y;
                bestRank = rank;
                lowest = v;
            }
        }
        return best;
    }
    const cuts = [start];
    let cursor = start;
    while (end - cursor > max) {
        const next = pick(cursor, cursor + max);
        if (next <= cursor)
            throw new SmartKnifeBlockedError('NO_LEGAL_SEAM');
        cuts.push(next);
        cursor = next;
    }
    if (end - cursor < minTail) {
        // Keep the prefix fixed. A suffix table finds *all* reachable seams in O(3 * suffix height),
        // so a locally attractive third cut cannot hide a feasible three-cut rebalance.
        const depth = Math.min(3, cuts.length - 1);
        const anchor = cuts[cuts.length - depth - 1] ?? start;
        const length = end - anchor;
        const rows = [];
        let previous = new Uint8Array(length + 1);
        previous[length] = 1;
        let solved = false;
        for (let count = 1; count <= depth + 1; count++) {
            const reachable = new Uint8Array(length + 1);
            let nearest = Infinity;
            for (let x = length - minTail; x >= 0; x--) {
                if (previous[x + minTail])
                    nearest = x + minTail;
                if (!forbidden[anchor + x - start] && nearest <= x + max)
                    reachable[x] = 1;
            }
            rows.push(reachable);
            previous = reachable;
            if (reachable[0]) {
                solved = true;
                break;
            }
        }
        if (!solved)
            throw new SmartKnifeBlockedError('UNRESOLVABLE_TAIL');
        cuts.length -= depth;
        cursor = anchor;
        for (let i = rows.length - 2; i >= 0; i--) {
            const next = pick(cursor, Math.min(cursor + max, end - minTail), rows[i], anchor);
            if (next < cursor + minTail)
                throw new SmartKnifeBlockedError('UNRESOLVABLE_TAIL');
            cuts.push(next);
            cursor = next;
        }
    }
    cuts.push(end);
    return cuts.slice(1).map((yEnd, i) => {
        const yStart = cuts[i] ?? start;
        return { yStart, yEnd, height: yEnd - yStart };
    });
}
export function sliceZeroCutWithTailBalance(totalHeight, maxHeight, mergedZones, rowVar = [], screenBounds = [], lookback = defaults.section_lookback_px, minTail = defaults.min_tail_height_px, softZones = []) {
    return plan(0, totalHeight, maxHeight, mergedZones, rowVar, screenBounds, lookback, minTail, softZones);
}
export function resliceRangeAvoidingZones(yStart, yEnd, subMaxH, mergedZones, rowVar = [], screenBounds = [], minTail = defaults.min_tail_height_px, softZones = []) {
    return plan(yStart, yEnd, subMaxH, mergedZones, rowVar, screenBounds, defaults.section_lookback_px, minTail, softZones);
}
//# sourceMappingURL=smart-knife.js.map