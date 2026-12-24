import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Safely converts ag-psd PixelData (8-bit Uint8ClampedArray, 16-bit Uint16Array, or 32-bit Float32Array)
 * into a standard 8-bit RGBA Uint8Array so 16-bit/32-bit PSDs never corrupt PNG encoding.
 */
export function normalizePixelDataToRgba8(imageData) {
  if (!imageData || !imageData.data || imageData.width <= 0 || imageData.height <= 0) {
    return null;
  }
  const { width, height, data } = imageData;
  const total = width * height * 4;
  if (data.length < total) {
    return null;
  }
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) {
    return { width, height, data };
  }
  const out = new Uint8Array(total);
  if (data instanceof Uint16Array) {
    for (let i = 0; i < total; i += 1) {
      out[i] = data[i] >>> 8;
    }
    return { width, height, data: out };
  }
  // Float32Array (HDR 0..1) or generic numeric array
  for (let i = 0; i < total; i += 1) {
    const v = Number(data[i]);
    const scaled = v <= 1.0 && v >= 0.0 ? Math.round(v * 255) : Math.round(v);
    out[i] = Math.max(0, Math.min(255, Number.isFinite(scaled) ? scaled : 0));
  }
  return { width, height, data: out };
}

/**
 * Area-averaged box downscaler for oversized RGBA buffers (prevents memory/file bloat on
 * huge e-commerce PSDs while keeping text edges sharp and aspect ratio exact).
 */
export function downscaleRgbaIfNeeded(rgba, width, height, limits = {}) {
  const maxLongEdge = limits.maxLongEdgePx ?? 0;
  const maxPixels = limits.maxPixels ?? 0;
  let scale = 1;

  if (maxLongEdge > 0) {
    const longEdge = Math.max(width, height);
    if (longEdge > maxLongEdge) {
      scale = Math.min(scale, maxLongEdge / longEdge);
    }
  }
  if (maxPixels > 0 && width * height > maxPixels) {
    scale = Math.min(scale, Math.sqrt(maxPixels / (width * height)));
  }

  if (scale >= 0.999) {
    return { width, height, data: rgba, scale: 1 };
  }

  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(outW * outH * 4);
  const xRatio = width / outW;
  const yRatio = height / outH;

  for (let oy = 0; oy < outH; oy += 1) {
    const sy0 = Math.floor(oy * yRatio);
    const sy1 = Math.min(height, Math.max(sy0 + 1, Math.ceil((oy + 1) * yRatio)));
    for (let ox = 0; ox < outW; ox += 1) {
      const sx0 = Math.floor(ox * xRatio);
      const sx1 = Math.min(width, Math.max(sx0 + 1, Math.ceil((ox + 1) * xRatio)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy += 1) {
        let si = (sy * width + sx0) * 4;
        for (let sx = sx0; sx < sx1; sx += 1, si += 4) {
          r += rgba[si];
          g += rgba[si + 1];
          b += rgba[si + 2];
          a += rgba[si + 3];
          count += 1;
        }
      }
      const di = (oy * outW + ox) * 4;
      out[di] = Math.round(r / count);
      out[di + 1] = Math.round(g / count);
      out[di + 2] = Math.round(b / count);
      out[di + 3] = Math.round(a / count);
    }
  }

  return { width: outW, height: outH, data: out, scale: outW / width };
}

/**
 * Pure-Node lossless 8-bit RGBA -> PNG encoder (zero native deps, cross-platform).
 * Uses PNG Sub filter (type 1) for compact file sizes on UI / photo crops.
 */
export function encodeRgbaToPng(rgba, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const expectedLen = width * height * 4;
  if (rgba.length < expectedLen) {
    throw new RangeError(`RGBA buffer too small: got ${rgba.length}, expected ${expectedLen}`);
  }

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowOut = y * (stride + 1);
    const rowIn = y * stride;
    raw[rowOut] = 1; // Filter type 1: Sub
    for (let x = 0; x < stride; x += 1) {
      const left = x >= 4 ? rgba[rowIn + x - 4] : 0;
      raw[rowOut + 1 + x] = (rgba[rowIn + x] - left) & 0xff;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const compressed = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Pure-Node non-interlaced 8-bit PNG -> RGBA decoder supporting color types 0, 2, 3, 4, 6
 * and all 5 PNG scanline filters (None, Sub, Up, Average, Paeth).
 */
export function decodePngToRgba(pngBuffer) {
  if (!Buffer.isBuffer(pngBuffer)) {
    pngBuffer = Buffer.from(pngBuffer);
  }
  if (pngBuffer.length < 24 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idatParts = [];

  while (offset + 8 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuffer.length) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }
    const chunkData = pngBuffer.subarray(dataStart, dataEnd);

    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      interlace = chunkData[12];
    } else if (type === 'PLTE') {
      palette = chunkData;
    } else if (type === 'tRNS') {
      trns = chunkData;
    } else if (type === 'IDAT') {
      idatParts.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0) {
    throw new Error('PNG missing valid IHDR');
  }
  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth: ${bitDepth} (only 8-bit supported)`);
  }
  if (interlace !== 0) {
    throw new Error('Interlaced PNG is not supported by pure-Node codec');
  }

  const bppByColorType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = bppByColorType[colorType];
  if (!bpp) {
    throw new Error(`Unsupported PNG color type: ${colorType}`);
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  const scanlineBytes = width * bpp;
  const expected = (scanlineBytes + 1) * height;
  if (inflated.length < expected) {
    throw new Error(`PNG inflated data too short: ${inflated.length} < ${expected}`);
  }

  const recon = new Uint8Array(width * height * bpp);
  for (let y = 0; y < height; y += 1) {
    const srcRow = y * (scanlineBytes + 1);
    const filterType = inflated[srcRow];
    const dstRow = y * scanlineBytes;
    const prevRow = (y - 1) * scanlineBytes;

    for (let i = 0; i < scanlineBytes; i += 1) {
      const rawVal = inflated[srcRow + 1 + i];
      const a = i >= bpp ? recon[dstRow + i - bpp] : 0;
      const b = y > 0 ? recon[prevRow + i] : 0;
      const c = y > 0 && i >= bpp ? recon[prevRow + i - bpp] : 0;

      let out = rawVal;
      if (filterType === 1) out = (rawVal + a) & 0xff;
      else if (filterType === 2) out = (rawVal + b) & 0xff;
      else if (filterType === 3) out = (rawVal + ((a + b) >>> 1)) & 0xff;
      else if (filterType === 4) out = (rawVal + paethPredictor(a, b, c)) & 0xff;
      else if (filterType !== 0) {
        throw new Error(`Unknown PNG filter type: ${filterType}`);
      }
      recon[dstRow + i] = out;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    rgba.set(recon);
  } else if (colorType === 2) {
    for (let p = 0, si = 0, di = 0; p < width * height; p += 1, si += 3, di += 4) {
      rgba[di] = recon[si];
      rgba[di + 1] = recon[si + 1];
      rgba[di + 2] = recon[si + 2];
      rgba[di + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let p = 0, di = 0; p < width * height; p += 1, di += 4) {
      const g = recon[p];
      rgba[di] = g;
      rgba[di + 1] = g;
      rgba[di + 2] = g;
      rgba[di + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let p = 0, si = 0, di = 0; p < width * height; p += 1, si += 2, di += 4) {
      const g = recon[si];
      rgba[di] = g;
      rgba[di + 1] = g;
      rgba[di + 2] = g;
      rgba[di + 3] = recon[si + 1];
    }
  } else if (colorType === 3) {
    if (!palette) {
      throw new Error('Indexed PNG missing PLTE chunk');
    }
    for (let p = 0, di = 0; p < width * height; p += 1, di += 4) {
      const idx = recon[p];
      const pi = idx * 3;
      rgba[di] = palette[pi] ?? 0;
      rgba[di + 1] = palette[pi + 1] ?? 0;
      rgba[di + 2] = palette[pi + 2] ?? 0;
      rgba[di + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }

  return { width, height, data: rgba };
}

/**
 * Safely crops an RGBA buffer to rect { left, top, right, bottom }, optionally compositing
 * transparent pixels onto solid white for crisp OCR readability.
 */
export function cropRgba(srcData, srcWidth, srcHeight, rect, options = {}) {
  const flattenOnWhite = options.flattenOnWhite ?? false;
  const x0 = Math.max(0, Math.min(srcWidth - 1, Math.floor(rect.left)));
  const y0 = Math.max(0, Math.min(srcHeight - 1, Math.floor(rect.top)));
  const x1 = Math.max(x0 + 1, Math.min(srcWidth, Math.ceil(rect.right)));
  const y1 = Math.max(y0 + 1, Math.min(srcHeight, Math.ceil(rect.bottom)));
  const outW = x1 - x0;
  const outH = y1 - y0;
  const out = new Uint8Array(outW * outH * 4);

  for (let y = 0; y < outH; y += 1) {
    const srcRow = ((y0 + y) * srcWidth + x0) * 4;
    const dstRow = y * outW * 4;
    if (!flattenOnWhite) {
      out.set(srcData.subarray(srcRow, srcRow + outW * 4), dstRow);
    } else {
      for (let x = 0; x < outW; x += 1) {
        const si = srcRow + x * 4;
        const di = dstRow + x * 4;
        const a = srcData[si + 3] / 255;
        const inv = 1 - a;
        out[di] = Math.round(srcData[si] * a + 255 * inv);
        out[di + 1] = Math.round(srcData[si + 1] * a + 255 * inv);
        out[di + 2] = Math.round(srcData[si + 2] * a + 255 * inv);
        out[di + 3] = 255;
      }
    }
  }

  return { width: outW, height: outH, data: out, clampedRect: { left: x0, top: y0, right: x1, bottom: y1 } };
}
