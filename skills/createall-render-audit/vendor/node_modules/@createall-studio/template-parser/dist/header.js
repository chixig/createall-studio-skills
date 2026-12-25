import fs from 'node:fs';
const COLOR_MODE_MAP = {
    0: 'Bitmap',
    1: 'Grayscale',
    2: 'Indexed',
    3: 'RGB',
    4: 'CMYK',
    7: 'Multichannel',
    8: 'Duotone',
    9: 'Lab',
};
const MIN_CHANNELS_BY_MODE = {
    Bitmap: 1,
    Grayscale: 1,
    Indexed: 1,
    RGB: 3,
    CMYK: 4,
    Multichannel: 1,
    Duotone: 1,
    Lab: 3,
    Unknown: 1,
};
const VALID_BIT_DEPTHS = new Set([1, 8, 16, 32]);
const PSD_HEADER_BYTES = 26;
const MAX_PSD_DIMENSION = 30_000;
const MAX_PSB_DIMENSION = 300_000;
const MAX_CHANNELS = 56;
function invalidHeader(error, partial = {}) {
    return {
        valid: false,
        error,
        format: partial.format ?? 'UNKNOWN',
        formatCapability: 'INVALID_HEADER',
        version: partial.version ?? 0,
        channels: partial.channels ?? 0,
        width: partial.width ?? 0,
        height: partial.height ?? 0,
        bitsPerChannel: partial.bitsPerChannel ?? 0,
        colorModeId: partial.colorModeId ?? -1,
        colorMode: partial.colorMode ?? 'Unknown',
    };
}
function resolveCapability(format, bitsPerChannel, colorMode) {
    if (format === 'PSB') {
        return bitsPerChannel === 8 && colorMode === 'RGB'
            ? 'METADATA_SUPPORTED_DEFERRED_TO_SIDECAR'
            : 'RASTERIZATION_REQUIRED';
    }
    if (format === 'PSD') {
        if (bitsPerChannel === 8 && colorMode === 'RGB')
            return 'FULLY_SUPPORTED';
        if (colorMode === 'CMYK' || bitsPerChannel === 16 || bitsPerChannel === 32) {
            return 'RASTERIZATION_REQUIRED';
        }
        return 'VALID_UNSUPPORTED';
    }
    return 'INVALID_HEADER';
}
export function readPsdHeaderFromBytes(bytes) {
    if (bytes.byteLength < PSD_HEADER_BYTES) {
        return invalidHeader('FILE_TOO_SHORT');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, PSD_HEADER_BYTES);
    const sig = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0);
    if (sig !== '8BPS') {
        return invalidHeader(`BAD_SIGNATURE:${sig}`);
    }
    const version = view.getUint16(4, false);
    const format = version === 1 ? 'PSD' : version === 2 ? 'PSB' : 'UNKNOWN';
    // Adobe PSD/PSB 规范：字节 6..11 为保留 6 字节，必须全 0
    for (let i = 6; i < 12; i += 1) {
        if ((bytes[i] ?? 0) !== 0) {
            return invalidHeader(`NON_ZERO_RESERVED_HEADER_BYTE_AT_${i}`, { format, version });
        }
    }
    const channels = view.getUint16(12, false);
    const height = view.getUint32(14, false);
    const width = view.getUint32(18, false);
    const bitsPerChannel = view.getUint16(22, false);
    const colorModeId = view.getUint16(24, false);
    const colorMode = COLOR_MODE_MAP[colorModeId] ?? 'Unknown';
    const partial = { format, version, channels, width, height, bitsPerChannel, colorModeId, colorMode };
    if (format === 'UNKNOWN') {
        return invalidHeader(`UNSUPPORTED_VERSION:${version}`, partial);
    }
    if (channels < 1 || channels > MAX_CHANNELS) {
        return invalidHeader(`INVALID_CHANNELS:${channels}`, partial);
    }
    const maxDim = format === 'PSB' ? MAX_PSB_DIMENSION : MAX_PSD_DIMENSION;
    if (width < 1 || height < 1 || width > maxDim || height > maxDim) {
        return invalidHeader(`INVALID_DIMENSIONS:${width}x${height}`, partial);
    }
    if (!VALID_BIT_DEPTHS.has(bitsPerChannel)) {
        return invalidHeader(`INVALID_BIT_DEPTH:${bitsPerChannel}`, partial);
    }
    if (colorMode === 'Unknown') {
        return invalidHeader(`UNKNOWN_COLOR_MODE:${colorModeId}`, partial);
    }
    const minChannels = MIN_CHANNELS_BY_MODE[colorMode];
    if (channels < minChannels) {
        return invalidHeader(`INSUFFICIENT_CHANNELS_FOR_${colorMode}:${channels}<${minChannels}`, partial);
    }
    // 合法的色彩模式与位深组合约束：Bitmap 只允许 1-bit，Indexed 只允许 8-bit，RGB/CMYK/Lab 禁 1-bit
    if (colorMode === 'Bitmap' && bitsPerChannel !== 1) {
        return invalidHeader(`INVALID_BITMAP_DEPTH:${bitsPerChannel}`, partial);
    }
    if (colorMode === 'Indexed' && bitsPerChannel !== 8) {
        return invalidHeader(`INVALID_INDEXED_DEPTH:${bitsPerChannel}`, partial);
    }
    if ((colorMode === 'RGB' || colorMode === 'CMYK' || colorMode === 'Lab') && bitsPerChannel === 1) {
        return invalidHeader(`INVALID_${colorMode}_1BIT_DEPTH`, partial);
    }
    return {
        valid: true,
        error: null,
        format,
        formatCapability: resolveCapability(format, bitsPerChannel, colorMode),
        version,
        channels,
        width,
        height,
        bitsPerChannel,
        colorModeId,
        colorMode,
    };
}
export function readPsdHeaderFromFile(filePath) {
    const fd = fs.openSync(filePath, 'r');
    try {
        const buf = Buffer.alloc(PSD_HEADER_BYTES);
        const bytesRead = fs.readSync(fd, buf, 0, PSD_HEADER_BYTES, 0);
        return readPsdHeaderFromBytes(buf.subarray(0, bytesRead));
    }
    finally {
        fs.closeSync(fd);
    }
}
//# sourceMappingURL=header.js.map