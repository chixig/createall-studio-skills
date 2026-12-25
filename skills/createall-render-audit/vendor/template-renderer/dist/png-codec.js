import { deflateSync } from 'node:zlib';
const table = Uint32Array.from({ length: 256 }, (_, i) => {
    let c = i;
    for (let bit = 0; bit < 8; bit++)
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
export function crc32(data) {
    let crc = 0xffffffff;
    for (const byte of data)
        crc = (table[(crc ^ byte) & 255] ?? 0) ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}
function chunk(name, data) {
    const bytes = Buffer.allocUnsafe(12 + data.length);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4, 4, 'ascii');
    bytes.set(data, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, 8 + data.length)), 8 + data.length);
    return bytes;
}
function dimensions(width, height, data, channels) {
    if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) || data.length !== width * height * channels) {
        throw new RangeError('Invalid pixel buffer dimensions');
    }
}
export function encodePng(width, height, data, channels = 4) {
    if (channels !== 3 && channels !== 4)
        throw new RangeError('Expected RGB or RGBA');
    dimensions(width, height, data, channels);
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = channels === 4 ? 6 : 2;
    const stride = width * channels;
    const scan = Buffer.allocUnsafe((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        scan[y * (stride + 1)] = 0;
        scan.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
        chunk('IDAT', deflateSync(scan)), chunk('IEND', Buffer.alloc(0))]);
}
export function cropRgba(data, width, height, x, y, cropWidth, cropHeight) {
    dimensions(width, height, data, 4);
    if (![x, y, cropWidth, cropHeight].every(Number.isSafeInteger) || x < 0 || y < 0 ||
        cropWidth <= 0 || cropHeight <= 0 || x + cropWidth > width || y + cropHeight > height) {
        throw new RangeError('Invalid crop rectangle');
    }
    const out = new Uint8Array(cropWidth * cropHeight * 4);
    for (let row = 0; row < cropHeight; row++) {
        const offset = ((y + row) * width + x) * 4;
        out.set(data.subarray(offset, offset + cropWidth * 4), row * cropWidth * 4);
    }
    return out;
}
export function computeRgbaRowVariance(data, width, height) {
    dimensions(width, height, data, 4);
    const rows = new Float64Array(height);
    for (let y = 0; y < height; y++) {
        let sum = 0;
        // Per-channel variance distinguishes equal-luminance colors. Transparency is composited on white.
        for (let c = 0; c < 3; c++) {
            let mean = 0;
            for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4;
                const value = 255 + ((data[i + c] ?? 0) - 255) * (data[i + 3] ?? 0) / 255;
                const delta = value - mean;
                mean += delta / (x + 1);
                sum += delta * (value - mean);
            }
        }
        rows[y] = sum / (width * 3);
    }
    return rows;
}
//# sourceMappingURL=png-codec.js.map