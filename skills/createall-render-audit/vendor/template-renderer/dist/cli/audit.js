import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolvePlatformDetailTarget } from '../compressor.js';
import { verifyJpegBuffer } from '../cdp-chrome.js';
import { sha256 } from '../hash.js';
import { verifyZeroCuts } from '../smart-knife.js';
export const strictPdd = { platform: 'PDD', strictMaxKb: 1024 };
export function checkTaobao(slices) {
    const { maxHeight, maxCount, ruleMaxKb: maxKb } = resolvePlatformDetailTarget('TAOBAO_TMALL');
    const heightPassed = slices.every(s => s.height <= maxHeight);
    const countPassed = maxCount === null || slices.length <= maxCount;
    const sizePassed = slices.every(s => s.byteLength <= maxKb * 1024);
    return { maxHeight, maxCount, maxKb, heightPassed, countPassed, sizePassed,
        passed: slices.length > 0 && heightPassed && countPassed && sizePassed };
}
export async function saveSlices(write, dir, width, result) {
    const { slices, qa, cutViolations, blockedRequests, enforcedMaxKb, sliceRulesDetailMaxKb } = result;
    if (blockedRequests.length || !slices.length || cutViolations || verifyZeroCuts(slices, qa.noCutZones).length ||
        enforcedMaxKb !== 1024 || sliceRulesDetailMaxKb !== 2048 || slices.at(-1)?.yEnd !== qa.totalHeight) {
        throw new Error('PDD slice audit failed: ' + dir);
    }
    const audits = [];
    for (const [i, { bytes, ...slice }] of slices.entries()) {
        const index = i + 1, file = dir + '/' + String(index).padStart(2, '0') + '.jpg';
        if (!verifyJpegBuffer(bytes) || slice.byteLength !== bytes.byteLength || bytes.byteLength > enforcedMaxKb * 1024 ||
            slice.yStart !== (slices[i - 1]?.yEnd ?? 0) || slice.yEnd - slice.yStart !== slice.height ||
            slice.actualPixelWidth !== width || slice.actualPixelHeight !== slice.height ||
            sha256(bytes) !== slice.sha256)
            throw new Error('JPEG verification failed: ' + file);
        await write?.(file, bytes);
        audits.push({ ...slice, file: write ? file : null, index, kb: bytes.byteLength / 1024, iters: slice.attempts.length,
            withinBudget: true, zeroCut: true });
    }
    return audits;
}
export async function verifyWrittenSlices(outDir, slices) {
    for (const s of slices) {
        if (!s.file)
            throw new Error('Missing output slice path');
        const bytes = await readFile(join(outDir, s.file));
        if (bytes.byteLength !== s.byteLength || bytes.byteLength > 1024 * 1024 ||
            sha256(bytes) !== s.sha256 || !s.zeroCut)
            throw new Error('Written slice audit failed: ' + s.file);
    }
}
//# sourceMappingURL=audit.js.map