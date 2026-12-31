import zlib from 'node:zlib';
const REQUIRED_COLOR_CHANNELS_BY_MODE = {
    1: [0], // Grayscale
    2: [0], // Indexed
    3: [0, 1, 2], // RGB
    4: [0, 1, 2, 3], // CMYK
    9: [0, 1, 2], // Lab
};
/**
 * 严格校验 PackBits RLE 压缩单行数据（R2-001 & R3-003）：
 * - 必须精确解压出 expectedRowBytes 字节；
 * - 达到 expectedRowBytes 后，行尾剩余字节仅允许合法 PackBits NOP（0x80），严禁残留不完整字面/重复指令（如 [249,0,0]）。
 */
function validatePackBitsRow(buf, startOffset, compressedLen, expectedRowBytes) {
    if (expectedRowBytes === 0)
        return compressedLen === 0;
    if (compressedLen <= 0)
        return false;
    const endOffset = startOffset + compressedLen;
    if (startOffset < 0 || endOffset > buf.byteLength)
        return false;
    let pos = startOffset;
    let outBytes = 0;
    while (pos < endOffset && outBytes < expectedRowBytes) {
        const header = buf[pos] ?? 0;
        pos += 1;
        const signed = header >= 128 ? header - 256 : header;
        if (signed >= 0) {
            const count = signed + 1;
            if (pos + count > endOffset)
                return false;
            pos += count;
            outBytes += count;
        }
        else if (signed !== -128) {
            const count = 1 - signed;
            if (pos + 1 > endOffset)
                return false;
            pos += 1;
            outBytes += count;
        }
    }
    if (outBytes !== expectedRowBytes)
        return false;
    // R3-003：行尾剩余字节只允许合法 PackBits NOP（0x80），拒绝截断字面指令等非法尾字节
    while (pos < endOffset) {
        if ((buf[pos] ?? 0) !== 0x80) {
            return false;
        }
        pos += 1;
    }
    return true;
}
function validateRleBlock(data, rowCount, expectedRowBytes, large, strictNoTrailing) {
    const lenSize = large ? 4 : 2;
    const tableBytes = rowCount * lenSize;
    if (data.byteLength < tableBytes) {
        return { valid: false, reason: 'RLE_ROW_LENGTH_TABLE_TRUNCATED' };
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let payloadOffset = tableBytes;
    for (let row = 0; row < rowCount; row += 1) {
        const compLen = large
            ? view.getUint32(row * 4, false)
            : view.getUint16(row * 2, false);
        if (expectedRowBytes > 0 && compLen === 0) {
            return { valid: false, reason: `RLE_ZERO_LENGTH_ROW_AT_${row}` };
        }
        if (payloadOffset + compLen > data.byteLength) {
            return { valid: false, reason: `RLE_ROW_PAYLOAD_TRUNCATED_AT_${row}` };
        }
        if (!validatePackBitsRow(data, payloadOffset, compLen, expectedRowBytes)) {
            return { valid: false, reason: `RLE_ROW_DECODE_INVALID_AT_${row}` };
        }
        payloadOffset += compLen;
    }
    // 图层/蒙版通道有显式声明的 channelLength，拒绝任何多余尾字节（拦截 overflow channel +1..+96 / deadbeef）；
    // Section 5 合成画面无长度前缀且 Photoshop 在 lnk2 内嵌 PSB 尾部会按 1MiB 对齐填充 slack，故仅对图层/蒙版强约束。
    if (strictNoTrailing) {
        const trailing = data.subarray(payloadOffset);
        if (trailing.byteLength > 0) {
            return { valid: false, reason: `RLE_TRAILING_UNCONSUMED_BYTES:${trailing.byteLength}` };
        }
    }
    return { valid: true, reason: null };
}
function isInflateInfoResult(val) {
    if (typeof val !== 'object' || val === null)
        return false;
    if (!('buffer' in val) || !('engine' in val))
        return false;
    const buf = Reflect.get(val, 'buffer');
    const eng = Reflect.get(val, 'engine');
    if (!Buffer.isBuffer(buf) || typeof eng !== 'object' || eng === null)
        return false;
    return typeof Reflect.get(eng, 'bytesWritten') === 'number';
}
function inflateSyncWithInfo(data, maxOutputLength) {
    const raw = zlib.inflateSync(data, {
        info: true,
        maxOutputLength,
    });
    if (!isInflateInfoResult(raw)) {
        throw new Error('ZIP_INFLATE_UNEXPECTED_RESULT_SHAPE');
    }
    return raw;
}
/**
 * 严格受 maxOutputLength 上界保护的单流 ZIP 校验（R3-003 & R3-020）：
 * - 输出超过 expectedBytes 时在底层立即触发 ERR_BUFFER_TOO_LARGE，绝不分配 1MiB 级解压炸弹；
 * - 输出必须精确等于 expectedBytes 且消费完整压缩流（不允许未解析非零尾垃圾）。
 */
function validateSingleZipStream(data, expectedBytes, maxInflateBudgetBytes) {
    if (expectedBytes === 0) {
        return data.byteLength === 0
            ? { valid: true, reason: null }
            : { valid: false, reason: 'ZIP_UNEXPECTED_DATA_FOR_EMPTY_TARGET' };
    }
    if (data.byteLength === 0) {
        return { valid: false, reason: 'ZIP_EMPTY_DATA' };
    }
    if (maxInflateBudgetBytes !== undefined && expectedBytes > maxInflateBudgetBytes) {
        return {
            valid: false,
            reason: `ZIP_EXCEEDS_INFLATE_BUDGET:${expectedBytes}>${maxInflateBudgetBytes}`,
        };
    }
    try {
        const res = inflateSyncWithInfo(data, expectedBytes);
        if (res.buffer.byteLength !== expectedBytes) {
            return {
                valid: false,
                reason: `ZIP_DECOMPRESSED_LENGTH_MISMATCH:${res.buffer.byteLength}!==${expectedBytes}`,
            };
        }
        const consumed = res.engine.bytesWritten;
        if (consumed < data.byteLength) {
            // 允许 PSD 通道末尾 1-3 字节偶对齐零填充，拒绝多余有效压缩载荷
            const trailing = data.subarray(consumed);
            if (trailing.byteLength > 4 || trailing.some((b) => b !== 0)) {
                return {
                    valid: false,
                    reason: `ZIP_TRAILING_UNCONSUMED_BYTES:${data.byteLength - consumed}`,
                };
            }
        }
        return { valid: true, reason: null };
    }
    catch (err) {
        const code = typeof err === 'object' && err !== null && 'code' in err
            ? String(err.code)
            : '';
        if (code === 'ERR_BUFFER_TOO_LARGE') {
            return { valid: false, reason: `ZIP_DECOMPRESSED_OVERFLOW:>${expectedBytes}` };
        }
        const msg = err instanceof Error ? err.message : 'ZIP_INFLATE_FAILED';
        return { valid: false, reason: `ZIP_INFLATE_ERROR:${msg.slice(0, 80)}` };
    }
}
/**
 * 合成画面 ZIP（compression=2/3）同时支持单合并流与按通道独立压缩多流（R3-021 & R3-003 & R3-020）。
 */
function validateCompositeZipStreams(payload, channels, expectedChannelBytes, expectedTotalBytes, maxInflateBudgetBytes) {
    if (expectedTotalBytes === 0) {
        return payload.byteLength === 0
            ? { valid: true, reason: null }
            : { valid: false, reason: 'COMPOSITE_ZIP_UNEXPECTED_DATA' };
    }
    if (payload.byteLength === 0) {
        return { valid: false, reason: 'COMPOSITE_ZIP_EMPTY_DATA' };
    }
    if (maxInflateBudgetBytes !== undefined && expectedTotalBytes > maxInflateBudgetBytes) {
        return {
            valid: false,
            reason: `COMPOSITE_ZIP_EXCEEDS_BUDGET:${expectedTotalBytes}>${maxInflateBudgetBytes}`,
        };
    }
    // 先试探第 1 个流（按总字节数上限，避免 1MiB 炸弹）
    let firstOutLen;
    let firstConsumed;
    try {
        const first = inflateSyncWithInfo(payload, expectedTotalBytes);
        firstOutLen = first.buffer.byteLength;
        firstConsumed = first.engine.bytesWritten;
    }
    catch (err) {
        const code = typeof err === 'object' && err !== null && 'code' in err
            ? String(err.code)
            : '';
        if (code === 'ERR_BUFFER_TOO_LARGE') {
            return { valid: false, reason: `COMPOSITE_ZIP_OVERFLOW:>${expectedTotalBytes}` };
        }
        const msg = err instanceof Error ? err.message : 'ZIP_INFLATE_FAILED';
        return { valid: false, reason: `COMPOSITE_ZIP_INFLATE_ERROR:${msg.slice(0, 80)}` };
    }
    // 形态 A：全部通道合并在单一 zlib 流内
    if (firstOutLen === expectedTotalBytes) {
        const trailing = payload.subarray(firstConsumed);
        if (trailing.byteLength > 4 || trailing.some((b) => b !== 0)) {
            return {
                valid: false,
                reason: `COMPOSITE_ZIP_TRAILING_BYTES:${trailing.byteLength}`,
            };
        }
        return { valid: true, reason: null };
    }
    // 形态 B：每个通道各自独立 zlib 流依次拼接（R3-021）
    if (channels > 1 && firstOutLen === expectedChannelBytes) {
        let offset = firstConsumed;
        for (let chIdx = 1; chIdx < channels; chIdx += 1) {
            if (offset >= payload.byteLength) {
                return {
                    valid: false,
                    reason: `COMPOSITE_ZIP_MISSING_CHANNEL_STREAM:${chIdx}/${channels}`,
                };
            }
            try {
                const next = inflateSyncWithInfo(payload.subarray(offset), expectedChannelBytes);
                if (next.buffer.byteLength !== expectedChannelBytes) {
                    return {
                        valid: false,
                        reason: `COMPOSITE_ZIP_CHANNEL_${chIdx}_LENGTH_MISMATCH:${next.buffer.byteLength}!==${expectedChannelBytes}`,
                    };
                }
                offset += next.engine.bytesWritten;
            }
            catch (err) {
                const code = typeof err === 'object' && err !== null && 'code' in err
                    ? String(err.code)
                    : '';
                if (code === 'ERR_BUFFER_TOO_LARGE') {
                    return {
                        valid: false,
                        reason: `COMPOSITE_ZIP_CHANNEL_${chIdx}_OVERFLOW:>${expectedChannelBytes}`,
                    };
                }
                const msg = err instanceof Error ? err.message : 'ZIP_INFLATE_FAILED';
                return {
                    valid: false,
                    reason: `COMPOSITE_ZIP_CHANNEL_${chIdx}_ERROR:${msg.slice(0, 80)}`,
                };
            }
        }
        const trailing = payload.subarray(offset);
        if (trailing.byteLength > 4 || trailing.some((b) => b !== 0)) {
            return {
                valid: false,
                reason: `COMPOSITE_ZIP_MULTI_TRAILING_BYTES:${trailing.byteLength}`,
            };
        }
        return { valid: true, reason: null };
    }
    return {
        valid: false,
        reason: `COMPOSITE_ZIP_LENGTH_MISMATCH:${firstOutLen}!==${expectedTotalBytes}(or ${expectedChannelBytes}x${channels})`,
    };
}
/**
 * 廉价 O(1) 预检查合成画面压缩头与最小长度边界（不触发解压，先于大尺寸像素预算拦截非法压缩类型与明显截断，R3-002 & R3-020）。
 */
export function checkCompositeCompressionHeader(psd, dims) {
    const raw = psd.rawCompositeData;
    if (!raw || raw.byteLength < 2) {
        return { valid: false, reason: 'COMPOSITE_DATA_MISSING_OR_UNDER_2_BYTES' };
    }
    const view = new DataView(raw.buffer, raw.byteOffset, 2);
    const compression = view.getUint16(0, false);
    if (compression > 3) {
        return { valid: false, reason: `COMPOSITE_UNKNOWN_COMPRESSION:${compression}` };
    }
    if (dims) {
        const payloadLen = raw.byteLength - 2;
        const bytesPerSample = dims.bitsPerChannel === 1 ? 0 : Math.ceil(dims.bitsPerChannel / 8);
        const rowBytes = dims.bitsPerChannel === 1 ? Math.ceil(dims.width / 8) : dims.width * bytesPerSample;
        const expectedTotalBytes = rowBytes * dims.height * dims.channels;
        if (compression === 0 && payloadLen < expectedTotalBytes) {
            return { valid: false, reason: `COMPOSITE_RAW_TRUNCATED:${payloadLen}<${expectedTotalBytes}` };
        }
        if (compression === 1) {
            const large = Boolean(psd.rawCompositeDataInfo?.large);
            const totalRows = dims.height * dims.channels;
            const entryBytes = large ? 4 : 2;
            const minTableBytes = totalRows * entryBytes;
            if (payloadLen < minTableBytes) {
                return { valid: false, reason: `COMPOSITE_RLE_ROW_TABLE_TRUNCATED:${payloadLen}<${minTableBytes}` };
            }
            // R5-001：在不触发像素解压前提下，线性预检 RLE 行长表（拦截全零行表、0 字节行及总行载荷截断）
            if (dims.width > 0 && dims.height > 0 && totalRows > 0 && totalRows <= 4_000_000) {
                const tableView = new DataView(raw.buffer, raw.byteOffset + 2, minTableBytes);
                let declaredPayloadBytes = 0;
                for (let r = 0; r < totalRows; r += 1) {
                    const rowLen = large ? tableView.getUint32(r * 4, false) : tableView.getUint16(r * 2, false);
                    if (rowLen === 0) {
                        return { valid: false, reason: `COMPOSITE_RLE_ZERO_LENGTH_ROW_AT_${r}` };
                    }
                    declaredPayloadBytes += rowLen;
                    if (minTableBytes + declaredPayloadBytes > payloadLen) {
                        return {
                            valid: false,
                            reason: `COMPOSITE_RLE_PAYLOAD_TRUNCATED:${minTableBytes + declaredPayloadBytes}>${payloadLen}`,
                        };
                    }
                }
            }
        }
        if ((compression === 2 || compression === 3) && expectedTotalBytes > 0) {
            if (payloadLen < 6) {
                return { valid: false, reason: `COMPOSITE_ZIP_TRUNCATED:${payloadLen}<6` };
            }
            const cmf = raw[2] ?? 0;
            const flg = raw[3] ?? 0;
            if ((cmf & 0x0f) !== 8 || (cmf >> 4) > 7 || ((cmf << 8) | flg) % 31 !== 0) {
                return { valid: false, reason: `COMPOSITE_ZIP_INVALID_ZLIB_HEADER:${cmf.toString(16)}_${flg.toString(16)}` };
            }
        }
    }
    return { valid: true, reason: null };
}
/**
 * 严格校验 PSD 合成画面（rawCompositeData）的二进制完整性（RAW / RLE / 单流与多流 ZIP）。
 */
export function validateRawCompositeIntegrity(psd, width, height, channels, bitsPerChannel, options = {}) {
    const headCheck = checkCompositeCompressionHeader(psd);
    if (!headCheck.valid)
        return headCheck;
    const raw = psd.rawCompositeData;
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const compression = view.getUint16(0, false);
    const payload = raw.subarray(2);
    const bytesPerSample = bitsPerChannel === 1 ? 0 : Math.ceil(bitsPerChannel / 8);
    const rowBytes = bitsPerChannel === 1 ? Math.ceil(width / 8) : width * bytesPerSample;
    const expectedChannelBytes = rowBytes * height;
    const totalRows = height * channels;
    const expectedTotalBytes = expectedChannelBytes * channels;
    if (compression === 0) {
        if (payload.byteLength < expectedTotalBytes) {
            return {
                valid: false,
                reason: `COMPOSITE_RAW_TRUNCATED:${payload.byteLength}<${expectedTotalBytes}`,
            };
        }
        return { valid: true, reason: null };
    }
    if (compression === 1) {
        const large = Boolean(psd.rawCompositeDataInfo?.large);
        return validateRleBlock(payload, totalRows, rowBytes, large, false);
    }
    if (compression === 2 || compression === 3) {
        return validateCompositeZipStreams(payload, channels, expectedChannelBytes, expectedTotalBytes, options.maxInflateBudgetBytes);
    }
    return { valid: false, reason: `COMPOSITE_UNKNOWN_COMPRESSION:${compression}` };
}
export function hasInvertedRawRect(rect) {
    const left = Math.round(rect.left ?? 0);
    const top = Math.round(rect.top ?? 0);
    const right = Math.round(rect.right ?? left);
    const bottom = Math.round(rect.bottom ?? top);
    return right < left || bottom < top;
}
/**
 * 严格校验图层所有色彩/透明通道（rawData.channels）的二进制完整性（R2-001 & R3-003 & R9-007 & R9-008）：
 * - 拒绝反向图层矩形（right < left || bottom < top）以及零面积声明附带非空通道载荷；
 * - 强制通道 ID 全局唯一，禁止重复通道（如双蓝通道缺红通道）；
 * - 强制校验所有负通道消费方（-2 须具 layer.mask，-3 须具 layer.realMask，<-3 一律非法）；
 * - 强制按 colorMode 检查必需色彩通道集合（RGB 必须包含 0,1,2）；
 * - 严格验证 RAW / PackBits RLE（含行尾）/ 受上限保护的 ZIP 压缩流。
 */
export function validateRawLayerChannelsIntegrity(layer, layerWidth, layerHeight, options = {}) {
    if (hasInvertedRawRect(layer)) {
        const left = Math.round(layer.left ?? 0);
        const top = Math.round(layer.top ?? 0);
        const right = Math.round(layer.right ?? left);
        const bottom = Math.round(layer.bottom ?? top);
        return {
            valid: false,
            reason: `INVERTED_LAYER_RECT:left=${left},right=${right},top=${top},bottom=${bottom}`,
        };
    }
    if (layerWidth < 0 || layerHeight < 0) {
        return { valid: false, reason: `NEGATIVE_LAYER_DIMENSIONS:${layerWidth}x${layerHeight}` };
    }
    const rawData = layer.rawData;
    if (layerWidth === 0 || layerHeight === 0) {
        if (!rawData) {
            if (layer.imageData &&
                layer.imageData.width > 0 &&
                layer.imageData.height > 0 &&
                layer.imageData.data.byteLength > 0) {
                return {
                    valid: false,
                    reason: `NON_EMPTY_IMAGEDATA_ON_ZERO_AREA_LAYER:${layer.imageData.width}x${layer.imageData.height}`,
                };
            }
            return { valid: true, reason: null };
        }
        const seenZeroIds = new Set();
        for (const ch of rawData.channels) {
            if (seenZeroIds.has(ch.id)) {
                return { valid: false, reason: `DUPLICATE_CHANNEL_ID:${ch.id}` };
            }
            seenZeroIds.add(ch.id);
            if (ch.id < -3) {
                return { valid: false, reason: `UNKNOWN_NEGATIVE_CHANNEL_ID:${ch.id}` };
            }
            if (ch.id === -2) {
                if (!layer.mask) {
                    return { valid: false, reason: 'ORPHAN_USER_MASK_CHANNEL_-2_WITHOUT_MASK_METADATA' };
                }
                const mRes = validateRawMaskChannelIntegrity(layer, 'user', options);
                if (!mRes.valid)
                    return mRes;
                continue;
            }
            if (ch.id === -3) {
                if (!layer.realMask) {
                    return { valid: false, reason: 'ORPHAN_REAL_MASK_CHANNEL_-3_WITHOUT_REAL_MASK_METADATA' };
                }
                const rmRes = validateRawMaskChannelIntegrity(layer, 'real', options);
                if (!rmRes.valid)
                    return rmRes;
                continue;
            }
            if (ch.data && ch.data.byteLength > 0) {
                return {
                    valid: false,
                    reason: `NON_EMPTY_CHANNEL_DATA_ON_ZERO_AREA_LAYER:ch=${ch.id},bytes=${ch.data.byteLength}`,
                };
            }
        }
        return { valid: true, reason: null };
    }
    if (!rawData) {
        if (layer.imageData) {
            const expected = layerWidth * layerHeight * 4;
            return layer.imageData.data.byteLength >= expected
                ? { valid: true, reason: null }
                : { valid: false, reason: 'LAYER_IMAGEDATA_SHORT' };
        }
        return { valid: false, reason: 'LAYER_RAW_DATA_MISSING' };
    }
    const bytesPerSample = Math.max(1, Math.ceil(rawData.bitsPerChannel / 8));
    const rowBytes = layerWidth * bytesPerSample;
    const expectedChannelBytes = rowBytes * layerHeight;
    const seenChannelIds = new Set();
    let checkedColorOrAlpha = 0;
    for (const ch of rawData.channels) {
        if (seenChannelIds.has(ch.id)) {
            return { valid: false, reason: `DUPLICATE_CHANNEL_ID:${ch.id}` };
        }
        seenChannelIds.add(ch.id);
        if (ch.id < -3) {
            return { valid: false, reason: `UNKNOWN_NEGATIVE_CHANNEL_ID:${ch.id}` };
        }
        if (ch.id === -2) {
            if (!layer.mask) {
                return { valid: false, reason: 'ORPHAN_USER_MASK_CHANNEL_-2_WITHOUT_MASK_METADATA' };
            }
            if (hasInvertedRawRect(layer.mask)) {
                return { valid: false, reason: 'INVERTED_USER_MASK_RECT' };
            }
            const mw = Math.max(0, Math.round(layer.mask.right ?? 0) - Math.round(layer.mask.left ?? 0));
            const mh = Math.max(0, Math.round(layer.mask.bottom ?? 0) - Math.round(layer.mask.top ?? 0));
            if (layer.mask.disabled || mw === 0 || mh === 0) {
                const mRes = validateRawMaskChannelIntegrity(layer, 'user', options);
                if (!mRes.valid)
                    return mRes;
            }
            continue;
        }
        if (ch.id === -3) {
            if (!layer.realMask) {
                return { valid: false, reason: 'ORPHAN_REAL_MASK_CHANNEL_-3_WITHOUT_REAL_MASK_METADATA' };
            }
            if (hasInvertedRawRect(layer.realMask)) {
                return { valid: false, reason: 'INVERTED_REAL_MASK_RECT' };
            }
            const rmw = Math.max(0, Math.round(layer.realMask.right ?? 0) - Math.round(layer.realMask.left ?? 0));
            const rmh = Math.max(0, Math.round(layer.realMask.bottom ?? 0) - Math.round(layer.realMask.top ?? 0));
            if (layer.realMask.disabled || rmw === 0 || rmh === 0) {
                const rmRes = validateRawMaskChannelIntegrity(layer, 'real', options);
                if (!rmRes.valid)
                    return rmRes;
            }
            continue;
        }
        checkedColorOrAlpha += 1;
        const data = ch.data;
        if (!data) {
            return { valid: false, reason: `CHANNEL_${ch.id}_DATA_MISSING` };
        }
        if (ch.compression === 0) {
            if (data.byteLength < expectedChannelBytes) {
                return {
                    valid: false,
                    reason: `CHANNEL_${ch.id}_RAW_TRUNCATED:${data.byteLength}<${expectedChannelBytes}`,
                };
            }
            const trailing = data.subarray(expectedChannelBytes);
            if (trailing.byteLength > 0) {
                return {
                    valid: false,
                    reason: `CHANNEL_${ch.id}_RAW_TRAILING_UNCONSUMED_BYTES:${trailing.byteLength}`,
                };
            }
        }
        else if (ch.compression === 1) {
            const rleRes = validateRleBlock(data, layerHeight, rowBytes, rawData.large, true);
            if (!rleRes.valid) {
                return { valid: false, reason: `CHANNEL_${ch.id}_${rleRes.reason}` };
            }
        }
        else if (ch.compression === 2 || ch.compression === 3) {
            const zipRes = validateSingleZipStream(data, expectedChannelBytes, options.maxInflateBudgetBytes);
            if (!zipRes.valid) {
                return { valid: false, reason: `CHANNEL_${ch.id}_${zipRes.reason}` };
            }
        }
        else {
            return { valid: false, reason: `CHANNEL_${ch.id}_UNKNOWN_COMPRESSION:${ch.compression}` };
        }
    }
    if (checkedColorOrAlpha === 0) {
        return { valid: false, reason: 'LAYER_NO_COLOR_OR_ALPHA_CHANNELS' };
    }
    const requiredColorIds = REQUIRED_COLOR_CHANNELS_BY_MODE[rawData.colorMode];
    if (requiredColorIds) {
        for (const reqId of requiredColorIds) {
            if (!seenChannelIds.has(reqId)) {
                return {
                    valid: false,
                    reason: `MISSING_REQUIRED_COLOR_CHANNEL:${reqId}(mode=${rawData.colorMode})`,
                };
            }
        }
    }
    return { valid: true, reason: null };
}
/**
 * 校验用户蒙版（id=-2）或真实蒙版（id=-3）通道的二进制完整性（含反向矩形、重复 ID、零面积非空载荷检查与 ZIP 上界保护，R9-007 & R9-008）。
 */
export function validateRawMaskChannelIntegrity(layer, maskKind, options = {}) {
    const mask = maskKind === 'user' ? layer.mask : layer.realMask;
    const targetChannelId = maskKind === 'user' ? -2 : -3;
    if (!mask) {
        if (layer.rawData?.channels.some((c) => c.id === targetChannelId)) {
            return {
                valid: false,
                reason: `ORPHAN_MASK_CHANNEL_${targetChannelId}_WITHOUT_${maskKind.toUpperCase()}_MASK_METADATA`,
            };
        }
        return { valid: true, reason: null };
    }
    if (hasInvertedRawRect(mask)) {
        const left = Math.round(mask.left ?? 0);
        const top = Math.round(mask.top ?? 0);
        const right = Math.round(mask.right ?? left);
        const bottom = Math.round(mask.bottom ?? top);
        return {
            valid: false,
            reason: `INVERTED_${maskKind.toUpperCase()}_MASK_RECT:left=${left},right=${right},top=${top},bottom=${bottom}`,
        };
    }
    const maskWidth = Math.max(0, Math.round(mask.right ?? 0) - Math.round(mask.left ?? 0));
    const maskHeight = Math.max(0, Math.round(mask.bottom ?? 0) - Math.round(mask.top ?? 0));
    const rawData = layer.rawData;
    if (maskWidth <= 0 || maskHeight <= 0) {
        if (rawData) {
            const matching = rawData.channels.filter((c) => c.id === targetChannelId);
            if (matching.length > 1) {
                return { valid: false, reason: `DUPLICATE_MASK_CHANNEL_${targetChannelId}` };
            }
            const ch = matching[0];
            if (ch && ch.data && ch.data.byteLength > 0) {
                return {
                    valid: false,
                    reason: `NON_EMPTY_MASK_CHANNEL_${targetChannelId}_ON_ZERO_AREA_MASK:bytes=${ch.data.byteLength}`,
                };
            }
        }
        return { valid: true, reason: null };
    }
    if (!rawData) {
        if (mask.imageData) {
            const expected = maskWidth * maskHeight * 4;
            return mask.imageData.data.byteLength >= expected
                ? { valid: true, reason: null }
                : { valid: false, reason: `MASK_${maskKind.toUpperCase()}_IMAGEDATA_SHORT` };
        }
        return { valid: false, reason: `MASK_${maskKind.toUpperCase()}_RAW_DATA_MISSING` };
    }
    const matching = rawData.channels.filter((c) => c.id === targetChannelId);
    if (matching.length > 1) {
        return { valid: false, reason: `DUPLICATE_MASK_CHANNEL_${targetChannelId}` };
    }
    const ch = matching[0];
    if (!ch || !ch.data) {
        return { valid: false, reason: `MASK_CHANNEL_${targetChannelId}_MISSING` };
    }
    const bytesPerSample = Math.max(1, Math.ceil(rawData.bitsPerChannel / 8));
    const rowBytes = maskWidth * bytesPerSample;
    const expectedChannelBytes = rowBytes * maskHeight;
    if (ch.compression === 0) {
        if (ch.data.byteLength < expectedChannelBytes) {
            return {
                valid: false,
                reason: `MASK_CHANNEL_${targetChannelId}_RAW_TRUNCATED:${ch.data.byteLength}<${expectedChannelBytes}`,
            };
        }
        const trailing = ch.data.subarray(expectedChannelBytes);
        if (trailing.byteLength > 0) {
            return {
                valid: false,
                reason: `MASK_CHANNEL_${targetChannelId}_RAW_TRAILING_UNCONSUMED_BYTES:${trailing.byteLength}`,
            };
        }
        return { valid: true, reason: null };
    }
    if (ch.compression === 1) {
        const rleRes = validateRleBlock(ch.data, maskHeight, rowBytes, rawData.large, true);
        return rleRes.valid
            ? { valid: true, reason: null }
            : { valid: false, reason: `MASK_CHANNEL_${targetChannelId}_${rleRes.reason}` };
    }
    if (ch.compression === 2 || ch.compression === 3) {
        const zipRes = validateSingleZipStream(ch.data, expectedChannelBytes, options.maxInflateBudgetBytes);
        return zipRes.valid
            ? { valid: true, reason: null }
            : { valid: false, reason: `MASK_CHANNEL_${targetChannelId}_${zipRes.reason}` };
    }
    return { valid: false, reason: `MASK_CHANNEL_${targetChannelId}_UNKNOWN_COMPRESSION:${ch.compression}` };
}
//# sourceMappingURL=channel-integrity.js.map