import { preparePage } from './browser-prepare.js';
import { checkDimensions, startChrome } from './cdp-transport.js';
import { compressImageToBudget, compressSlicesToBudget, resolvePlatformDetailTarget } from './compressor.js';
import { sha256 } from './hash.js';
import { RENDERER_RULES } from './rules-loader.js';
import { mergeZones, sliceZeroCutWithTailBalance, SmartKnifeBlockedError, verifyZeroCuts } from './smart-knife.js';
export { DEFAULT_CHROME_PATH, getBrowserExecutableCandidates, resolveBrowserExecutablePath, isAllowedOfflineUrl, parseDevToolsActivePort } from './cdp-transport.js';
export function verifyJpegBuffer(buf) {
    return buf.byteLength >= 6 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff &&
        buf.at(-2) === 0xff && buf.at(-1) === 0xd9;
}
// Read the encoded SOF rather than assuming that a requested CDP clip has the desired pixel dimensions.
function jpegDimensions(bytes) {
    if (!verifyJpegBuffer(bytes))
        throw new Error('Truncated or invalid JPEG');
    let p = 2;
    while (p + 4 < bytes.length && bytes[p] === 0xff) {
        while (bytes[p] === 0xff)
            p++;
        const marker = bytes.readUInt8(p++);
        if (marker === 0xda || marker === 0xd9)
            break;
        const size = bytes.readUInt16BE(p);
        if (size < 2 || p + size > bytes.length - 2)
            break;
        if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
            return { actualPixelWidth: bytes.readUInt16BE(p + 5), actualPixelHeight: bytes.readUInt16BE(p + 3) };
        }
        p += size;
    }
    throw new Error('JPEG frame header missing');
}
function checkPng(bytes, width, height) {
    if (bytes.length < 33 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
        bytes.toString('ascii', 12, 16) !== 'IHDR' || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
        throw new Error('Invalid PNG or mismatched pixel dimensions');
    }
}
function checkedJpeg(bytes, width, height) {
    const dimensions = jpegDimensions(bytes);
    if (dimensions.actualPixelWidth !== width || dimensions.actualPixelHeight !== height) {
        throw new Error('JPEG pixel dimensions mismatch');
    }
    return dimensions;
}
function canvasAttempt({ chroma, ...result }) {
    return { ...result, requestedChroma: chroma };
}
function auditedJpeg(result, width, height, maxKb) {
    const bytes = Buffer.isBuffer(result.bytes) ? result.bytes : Buffer.from(result.bytes);
    if (bytes.byteLength > maxKb * 1024 || !result.attempts.some(a => a.fits && a.quality === result.quality && a.bytes === bytes.byteLength))
        throw new Error('Invalid JPEG byte audit');
    return { bytes, byteLength: bytes.byteLength, quality: result.quality, attempts: result.attempts.map(canvasAttempt),
        parentAttempts: result.parentAttempts?.map(canvasAttempt),
        encoderBackend: 'CHROME_CANVAS_JPEG', chromaControlSupported: false,
        ...checkedJpeg(bytes, width, height), sha256: sha256(bytes) };
}
// Serialized in the target. Keep only the current slice for quality retries, never a full scroll canvas.
async function loadPng(base64, width, height, measureRows) {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    if (image.naturalWidth !== width || image.naturalHeight !== height)
        throw new Error('Unexpected PNG dimensions');
    const host = window;
    const canvas = host.__p03Canvas ??= document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context)
        throw new Error('Canvas 2D unavailable');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0);
    if (!measureRows)
        return [];
    const pixels = context.getImageData(0, 0, width, height).data;
    const rows = [];
    for (let y = 0; y < height; y++) {
        let r = 0, g = 0, b = 0, squares = 0;
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const red = pixels[i] ?? 0, green = pixels[i + 1] ?? 0, blue = pixels[i + 2] ?? 0;
            r += red;
            g += green;
            b += blue;
            squares += red * red + green * green + blue * blue;
        }
        rows.push((squares * width - r * r - g * g - b * b) / (3 * width * width));
    }
    canvas.width = canvas.height = 0;
    return rows;
}
function stage(page, png, width, height, measure) {
    return page.evaluate(`(${loadPng.toString()})(${JSON.stringify(png)},${width},${height},${measure})`);
}
async function encodeCanvas(page, quality, width, height) {
    const dataUrl = await page.evaluate(`window.__p03Canvas.toDataURL("image/jpeg", ${quality}/100)`);
    const prefix = 'data:image/jpeg;base64,';
    if (!dataUrl.startsWith(prefix))
        throw new Error('Chrome canvas JPEG encoder unavailable');
    const bytes = Buffer.from(dataUrl.slice(prefix.length), 'base64');
    checkedJpeg(bytes, width, height);
    return bytes;
}
async function prepare(page, allowPlainHtml = false) {
    const fallback = allowPlainHtml ? `(${preparePage.toString()})(${JSON.stringify(RENDERER_RULES.renderPolicy.autoQa)})` : 'null';
    const qa = await page.evaluate(`typeof window.__P03_PREPARE__ === 'function' ? window.__P03_PREPARE__() : ${fallback}`);
    if (!qa || !Number.isSafeInteger(qa.totalHeight) || qa.totalHeight < 1 ||
        !Array.isArray(qa.noCutZones) || !Array.isArray(qa.screenBounds))
        throw new Error('Invalid or missing __P03_PREPARE__');
    return qa;
}
function measureTables() {
    return Array.from(document.querySelectorAll('[data-component-id="CMP-01"]'), component => {
        const tables = Array.from(component.querySelectorAll('table'));
        const cells = Array.from(component.querySelectorAll('td'));
        const font = parseFloat(getComputedStyle(component).fontSize);
        if (font !== Number(component.dataset.resolvedFontSize) || tables.length !== Number(component.dataset.tableSplitCount)) {
            throw new Error('CMP-01 measurement mismatch');
        }
        return { variant: component.dataset.variant ?? '', resolvedFontSize: font, tableSplitCount: tables.length,
            rowCount: tables[0]?.tBodies[0]?.rows.length ?? 0,
            columnCount: 1 + tables.reduce((n, table) => n + (table.rows[0]?.cells.length ?? 1) - 1, 0),
            wrappedCells: cells.filter(cell => {
                const range = document.createRange();
                range.selectNodeContents(cell);
                return new Set(Array.from(range.getClientRects(), rect => Math.round(rect.top))).size > 1;
            }).length };
    });
}
async function slicePage(page, options) {
    const { width, platform = 'PDD', strictMaxKb, bandHeight = 2000 } = options;
    if (!Number.isSafeInteger(bandHeight) || bandHeight < 1 || bandHeight > 2000)
        throw new Error('Invalid band height');
    const target = resolvePlatformDetailTarget(platform, { strictMaxKb });
    const qa = await prepare(page);
    const { totalHeight, screenBounds, noCutZones } = qa;
    const softZones = qa.imageSlotZones ?? [];
    const mergedZones = mergeZones(noCutZones, totalHeight);
    const rowVar = new Float64Array(totalHeight);
    for (let y = 0; y < totalHeight; y += bandHeight) {
        const height = Math.min(totalHeight - y, bandHeight);
        const rows = await stage(page, await page.capture(y, height), width, height, true);
        if (rows.length !== height || !rows.every(v => Number.isFinite(v) && v >= 0))
            throw new Error('Invalid row variance');
        rowVar.set(rows, y);
    }
    const plan = sliceZeroCutWithTailBalance(totalHeight, target.maxHeight, mergedZones, rowVar, screenBounds, undefined, undefined, softZones);
    if (verifyZeroCuts(plan, mergedZones).length)
        throw new SmartKnifeBlockedError('INITIAL_CUT_VIOLATION');
    let staged;
    const encoder = {
        async encode(slice, { quality }) {
            if (staged?.yStart !== slice.yStart || staged.yEnd !== slice.yEnd) {
                await stage(page, await page.capture(slice.yStart, slice.height), width, slice.height, false);
                staged = slice;
            }
            return encodeCanvas(page, quality, width, slice.height);
        },
    };
    const artifacts = await compressSlicesToBudget(encoder, plan, { platform, strictMaxKb, mergedZones, softZones, rowVar, screenBounds });
    const cutViolations = verifyZeroCuts(artifacts, noCutZones).length;
    if (cutViolations || verifyZeroCuts(artifacts, mergedZones).length ||
        artifacts.at(-1)?.yEnd !== totalHeight || artifacts.some((s, i) => s.yStart !== (artifacts[i - 1]?.yEnd ?? 0))) {
        throw new SmartKnifeBlockedError('FINAL_CUT_VIOLATION');
    }
    const slices = artifacts.map(s => ({ yStart: s.yStart, yEnd: s.yEnd, height: s.height,
        ...auditedJpeg(s, width, s.height, target.enforcedMaxKb) }));
    return { qa, slices, cutViolations, sliceRulesDetailMaxKb: target.ruleMaxKb, enforcedMaxKb: target.enforcedMaxKb };
}
export async function createChromeSession(options = {}) {
    const browser = await startChrome(options);
    // One active task per session keeps request attribution unambiguous and bounds peak raster memory.
    let busy = false;
    async function task(html, width, work) {
        if (busy)
            throw new Error('Chrome session already busy');
        busy = true;
        const from = browser.blockedRequests.length;
        try {
            const value = await browser.page(html, width, work);
            return { ...value, blockedRequests: browser.blockedRequests.slice(from) };
        }
        finally {
            busy = false;
        }
    }
    return {
        blockedRequests: browser.blockedRequests, close: browser.close,
        renderAndSliceWithChrome: (html, opts) => task(html, opts.width, page => slicePage(page, opts)),
        captureFullImageWithChrome: (html, width, format = 'png') => task(html, width, async (page) => {
            const qa = await prepare(page, true);
            const height = qa.totalHeight;
            checkDimensions(width, height);
            const tables = await page.evaluate(`(${measureTables.toString()})()`);
            const bytes = Buffer.from(await page.capture(0, height, format), 'base64');
            if (format === 'png')
                checkPng(bytes, width, height);
            else
                checkedJpeg(bytes, width, height);
            return { bytes, width, height, qa, tables };
        }),
        compressPngWithChrome: (pngBuffer, width, height, opts = {}) => task('<!doctype html><title>P03</title>', width, async (page) => {
            checkDimensions(width, height);
            const png = Buffer.from(pngBuffer);
            checkPng(png, width, height);
            await stage(page, png.toString('base64'), width, height, false);
            const rule = RENDERER_RULES.sliceRules.platforms.PDD.slots.carousel_main;
            const maxKb = opts.maxKb ?? rule.max_kb;
            const result = await compressImageToBudget({ encode: (_, { quality }) => encodeCanvas(page, quality, width, height) }, null, { qMin: rule.binary_compress.q_min, qMax: rule.binary_compress.q_max,
                maxIters: rule.binary_compress.max_iters, ...opts, maxKb, isFixedSize: true });
            if (result.hitQualityFloor)
                throw new Error('Unexpected fixed image reslice');
            return auditedJpeg(result, width, height, maxKb);
        }),
    };
}
async function once(options, run) {
    const session = await createChromeSession(options);
    try {
        return await run(session);
    }
    finally {
        await session.close();
    }
}
export function renderAndSliceWithChrome(html, options) {
    return once(options, session => session.renderAndSliceWithChrome(html, options));
}
export function captureFullImageWithChrome(html, width, format = 'png', options = {}) {
    return once({ ...options, width }, session => session.captureFullImageWithChrome(html, width, format));
}
export function compressPngWithChrome(pngBuffer, width, height, options = {}) {
    return once({ ...options, width }, session => session.compressPngWithChrome(pngBuffer, width, height, options));
}
//# sourceMappingURL=cdp-chrome.js.map