/**
 * 原始 PSD TySh / EngineData 预解析审计器（R3-010 & R4 深度加固）：
 * 在 ag-psd 扣减末尾 '\r'、弹出长度为 1 的末区间并 deduplicateValues 抹掉 styleRuns 之前，
 * 按 Photoshop 规范解析 Layer Info 的每个 8BIM/8B64 TySh 块内的 Action Descriptor，精确提取顶层 EngineData：
 * - 真正解析 Descriptor 类型结构，彻底阻断前置伪造 Junk tdta 内的假 EngineData 注入；
 * - 为每个含 TySh 块的图层严格 1-to-1 输出审计项（包括 EngineData 缺失/损坏），彻底杜绝顺序偏移与重复 lyid 串槽；
 * - 校验 /Editor /Text、/ResourceDict /FontSet、/StyleRun /RunLengthArray 与 /Font 索引越界（如 /Font 9）。
 */
function isWhitespace(b) {
    return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x00;
}
function isDelimiter(b) {
    return (isWhitespace(b) ||
        b === 0x2f || // /
        b === 0x3c || // <
        b === 0x3e || // >
        b === 0x5b || // [
        b === 0x5d || // ]
        b === 0x28 || // (
        b === 0x29 // )
    );
}
/** 轻量纯 TS EngineData 字典解析器（仅解析必要结构，受最大深度与节点数保护，并严格记录未闭合容器、意外标记与字典重复键，R8-009 / R8-010 / R9-014） */
function parseRawEngineDataBytes(bytes) {
    let pos = 0;
    const len = bytes.byteLength;
    let steps = 0;
    const MAX_STEPS = 200_000;
    const MAX_DEPTH = 48;
    let unclosedContainers = 0;
    let unexpectedTokens = 0;
    let stepOrDepthExceeded = false;
    const duplicateKeysByDict = new WeakMap();
    const duplicateKeyNameSet = new Set();
    const skipWs = () => {
        while (pos < len && isWhitespace(bytes[pos] ?? 0))
            pos += 1;
    };
    const readLiteralString = () => {
        pos += 1; // '('
        let depth = 1;
        const raw = [];
        while (pos < len && depth > 0) {
            const b = bytes[pos] ?? 0;
            pos += 1;
            if (b === 0x5c && pos < len) {
                const next = bytes[pos] ?? 0;
                pos += 1;
                if (next === 0x6e)
                    raw.push(0x0a);
                else if (next === 0x72)
                    raw.push(0x0d);
                else if (next === 0x74)
                    raw.push(0x09);
                else
                    raw.push(next);
            }
            else if (b === 0x28) {
                depth += 1;
                raw.push(b);
            }
            else if (b === 0x29) {
                depth -= 1;
                if (depth > 0)
                    raw.push(b);
            }
            else {
                raw.push(b);
            }
        }
        if (depth > 0) {
            unclosedContainers += 1;
        }
        // UTF-16BE BOM: 0xFE 0xFF
        if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
            let out = '';
            for (let i = 2; i + 1 < raw.length; i += 2) {
                out += String.fromCharCode(((raw[i] ?? 0) << 8) | (raw[i + 1] ?? 0));
            }
            return out;
        }
        let out = '';
        for (let i = 0; i < raw.length; i += 1) {
            out += String.fromCharCode(raw[i] ?? 0);
        }
        return out;
    };
    const readToken = () => {
        const start = pos;
        while (pos < len && !isDelimiter(bytes[pos] ?? 0))
            pos += 1;
        let out = '';
        for (let i = start; i < pos; i += 1)
            out += String.fromCharCode(bytes[i] ?? 0);
        return out;
    };
    const parseValue = (depth) => {
        if (depth > MAX_DEPTH || ++steps > MAX_STEPS) {
            stepOrDepthExceeded = true;
            return null;
        }
        skipWs();
        if (pos >= len)
            return null;
        const b = bytes[pos] ?? 0;
        if (b === 0x3c && bytes[pos + 1] === 0x3c) {
            pos += 2;
            const obj = Object.create(null);
            let closed = false;
            while (pos < len) {
                if (++steps > MAX_STEPS) {
                    stepOrDepthExceeded = true;
                    break;
                }
                skipWs();
                if (pos >= len)
                    break;
                if (bytes[pos] === 0x3e && bytes[pos + 1] === 0x3e) {
                    pos += 2;
                    closed = true;
                    break;
                }
                if (bytes[pos] === 0x2f) {
                    pos += 1;
                    const key = readToken();
                    if (!key) {
                        unexpectedTokens += 1;
                    }
                    const val = parseValue(depth + 1);
                    if (key && key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
                        if (Object.prototype.hasOwnProperty.call(obj, key)) {
                            duplicateKeyNameSet.add(key);
                            let dupMap = duplicateKeysByDict.get(obj);
                            if (!dupMap) {
                                dupMap = new Map();
                                duplicateKeysByDict.set(obj, dupMap);
                            }
                            let list = dupMap.get(key);
                            if (!list) {
                                list = [obj[key]];
                                dupMap.set(key, list);
                            }
                            list.push(val);
                        }
                        obj[key] = val;
                    }
                }
                else {
                    // R9-014：字典键位出现多余结束符（如 )、>、}）或非法裸标记（如 foo）必须记为语法异常，严禁静默跳过！
                    unexpectedTokens += 1;
                    if (!isDelimiter(bytes[pos] ?? 0)) {
                        readToken();
                    }
                    else {
                        pos += 1;
                    }
                }
            }
            if (!closed) {
                unclosedContainers += 1;
            }
            return obj;
        }
        if (b === 0x5b) {
            pos += 1;
            const arr = [];
            let closed = false;
            while (pos < len) {
                if (++steps > MAX_STEPS) {
                    stepOrDepthExceeded = true;
                    break;
                }
                skipWs();
                if (pos >= len)
                    break;
                if (bytes[pos] === 0x5d) {
                    pos += 1;
                    closed = true;
                    break;
                }
                arr.push(parseValue(depth + 1));
            }
            if (!closed) {
                unclosedContainers += 1;
            }
            return arr;
        }
        if (b === 0x28) {
            return readLiteralString();
        }
        if (b === 0x2f) {
            pos += 1;
            return `/${readToken()}`;
        }
        const tok = readToken();
        if (!tok) {
            unexpectedTokens += 1;
            pos += 1;
            return null;
        }
        if (tok === 'true')
            return true;
        if (tok === 'false')
            return false;
        const num = Number(tok);
        if (Number.isFinite(num))
            return num;
        // EngineData 值位仅允许字典/数组/字面串/斜杠名/布尔/数字，非法裸词或游离大括号一律记为意外标记（R9-014）
        unexpectedTokens += 1;
        return tok;
    };
    const value = parseValue(0);
    skipWs();
    const trailingTokens = pos < len;
    return {
        value,
        unclosedContainers,
        unexpectedTokens,
        stepOrDepthExceeded,
        trailingTokens,
        duplicateKeysByDict,
        allDuplicateKeyNames: [...duplicateKeyNameSet],
    };
}
function asDict(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v))
        return null;
    return v;
}
function readAscii4(bytes, offset) {
    return String.fromCharCode(bytes[offset] ?? 0, bytes[offset + 1] ?? 0, bytes[offset + 2] ?? 0, bytes[offset + 3] ?? 0);
}
/**
 * 严格按 Photoshop TySh + Action Descriptor 结构完整遍历全部顶层键（R5-006 & R5-007）：
 * - 完整扫描全部 topCount 顶层条目，绝不在首个 EngineData 处提前返回；
 * - 同步收集全部顶层 EngineData(tdta) 切片与 Txt (TEXT) 字符串，检测重复键并保证审计与消费对象一致。
 */
function extractTyShDescriptorPayload(tyShBytes) {
    const len = tyShBytes.byteLength;
    // TySh 固定头部: version(2) + transform(48) + textVersion(2) + descriptorVersion(4) = 56 bytes
    if (len < 60)
        return null;
    const view = new DataView(tyShBytes.buffer, tyShBytes.byteOffset, len);
    const version = view.getUint16(0, false);
    const textVersion = view.getUint16(50, false);
    const descriptorVersion = view.getUint32(52, false);
    if (version !== 1 || textVersion !== 50 || descriptorVersion !== 16) {
        return null;
    }
    let pos = 56;
    const MAX_DESC_DEPTH = 24;
    const MAX_DESC_ITEMS = 50_000;
    let itemOps = 0;
    const readUnicodeString = () => {
        if (pos + 4 > len)
            return null;
        const charCount = view.getUint32(pos, false);
        pos += 4;
        const byteCount = charCount * 2;
        if (byteCount < 0 || pos + byteCount > len)
            return null;
        let out = '';
        for (let i = 0; i < charCount; i += 1) {
            out += String.fromCharCode(view.getUint16(pos + i * 2, false));
        }
        pos += byteCount;
        if (out.length > 0 && out.charCodeAt(out.length - 1) === 0) {
            out = out.slice(0, out.length - 1);
        }
        return out;
    };
    const skipUnicodeString = () => {
        if (pos + 4 > len)
            return false;
        const charCount = view.getUint32(pos, false);
        pos += 4;
        const byteCount = charCount * 2;
        if (byteCount < 0 || pos + byteCount > len)
            return false;
        pos += byteCount;
        return true;
    };
    const readStringOrId = () => {
        if (pos + 4 > len)
            return null;
        const strLen = view.getUint32(pos, false);
        pos += 4;
        const actualLen = strLen === 0 ? 4 : strLen;
        if (pos + actualLen > len)
            return null;
        let out = '';
        for (let i = 0; i < actualLen; i += 1) {
            out += String.fromCharCode(tyShBytes[pos + i] ?? 0);
        }
        pos += actualLen;
        return out;
    };
    const skipDescriptor = (depth) => {
        if (depth > MAX_DESC_DEPTH)
            return false;
        if (!skipUnicodeString())
            return false;
        if (readStringOrId() === null)
            return false; // classID
        if (pos + 4 > len)
            return false;
        const count = view.getUint32(pos, false);
        pos += 4;
        for (let i = 0; i < count; i += 1) {
            if (++itemOps > MAX_DESC_ITEMS)
                return false;
            if (readStringOrId() === null)
                return false; // key
            if (!skipOsTypeValue(depth + 1))
                return false;
        }
        return true;
    };
    const skipOsTypeValue = (depth) => {
        if (depth > MAX_DESC_DEPTH || pos + 4 > len)
            return false;
        const osType = readAscii4(tyShBytes, pos);
        pos += 4;
        switch (osType) {
            case 'Objc':
            case 'GlbO':
                return skipDescriptor(depth + 1);
            case 'VlLs': {
                if (pos + 4 > len)
                    return false;
                const count = view.getUint32(pos, false);
                pos += 4;
                for (let i = 0; i < count; i += 1) {
                    if (++itemOps > MAX_DESC_ITEMS)
                        return false;
                    if (!skipOsTypeValue(depth + 1))
                        return false;
                }
                return true;
            }
            case 'doub':
            case 'comp':
                if (pos + 8 > len)
                    return false;
                pos += 8;
                return true;
            case 'UntF':
                if (pos + 12 > len)
                    return false;
                pos += 12;
                return true;
            case 'TEXT':
                return skipUnicodeString();
            case 'enum':
                return readStringOrId() !== null && readStringOrId() !== null;
            case 'long':
                if (pos + 4 > len)
                    return false;
                pos += 4;
                return true;
            case 'bool':
                if (pos + 1 > len)
                    return false;
                pos += 1;
                return true;
            case 'type':
            case 'GlbC':
                if (!skipUnicodeString())
                    return false;
                return readStringOrId() !== null;
            case 'tdta':
            case 'alis':
            case 'Pth ': {
                if (pos + 4 > len)
                    return false;
                const dataLen = view.getUint32(pos, false);
                pos += 4;
                if (pos + dataLen > len)
                    return false;
                pos += dataLen;
                return true;
            }
            case 'obj ': {
                if (pos + 4 > len)
                    return false;
                const count = view.getUint32(pos, false);
                pos += 4;
                for (let i = 0; i < count; i += 1) {
                    if (++itemOps > MAX_DESC_ITEMS || pos + 4 > len)
                        return false;
                    const refType = readAscii4(tyShBytes, pos);
                    pos += 4;
                    if (refType === 'prop') {
                        if (!skipUnicodeString() || readStringOrId() === null || readStringOrId() === null)
                            return false;
                    }
                    else if (refType === 'Clss') {
                        if (!skipUnicodeString() || readStringOrId() === null)
                            return false;
                    }
                    else if (refType === 'Enmr') {
                        if (!skipUnicodeString() ||
                            readStringOrId() === null ||
                            readStringOrId() === null ||
                            readStringOrId() === null) {
                            return false;
                        }
                    }
                    else if (refType === 'rele') {
                        if (!skipUnicodeString() || readStringOrId() === null || pos + 4 > len)
                            return false;
                        pos += 4;
                    }
                    else if (refType === 'Idnt' || refType === 'indx') {
                        if (pos + 4 > len)
                            return false;
                        pos += 4;
                    }
                    else if (refType === 'name') {
                        if (!skipUnicodeString())
                            return false;
                    }
                    else {
                        return false;
                    }
                }
                return true;
            }
            case 'ObAr': {
                if (pos + 4 > len)
                    return false;
                const itemCount = view.getUint32(pos, false);
                pos += 4;
                if (!skipUnicodeString() || readStringOrId() === null)
                    return false;
                if (pos + 4 > len)
                    return false;
                const fieldCount = view.getUint32(pos, false);
                pos += 4;
                for (let f = 0; f < fieldCount; f += 1) {
                    if (++itemOps > MAX_DESC_ITEMS)
                        return false;
                    if (readStringOrId() === null || pos + 4 > len)
                        return false;
                    const fType = readAscii4(tyShBytes, pos);
                    pos += 4;
                    if (fType === 'UnFl') {
                        if (pos + 8 > len)
                            return false;
                        pos += 4; // unit
                        const n = view.getUint32(pos, false);
                        pos += 4;
                        const byteLen = n * 8;
                        if (pos + byteLen > len)
                            return false;
                        pos += byteLen;
                    }
                    else {
                        // Fallback bounded skip unsupported ObAr field type
                        void itemCount;
                        return false;
                    }
                }
                return true;
            }
            default:
                return false;
        }
    };
    // 完整解析顶层 TextData 描述符全部条目（R5-006 & R5-007）
    if (!skipUnicodeString())
        return null;
    if (readStringOrId() === null)
        return null; // classID ("TxLr")
    if (pos + 4 > len)
        return null;
    const topCount = view.getUint32(pos, false);
    pos += 4;
    const engineDataSlices = [];
    let totalEngineDataOccurrences = 0;
    const txtValues = [];
    let totalTxtOccurrences = 0;
    let descriptorMalformed = false;
    let descriptorAuditIncomplete = false;
    const descriptorReasons = [];
    for (let i = 0; i < topCount; i += 1) {
        if (++itemOps > MAX_DESC_ITEMS) {
            descriptorMalformed = true;
            descriptorAuditIncomplete = true;
            descriptorReasons.push('RAW_TYSH_DESCRIPTOR_ITEM_LIMIT');
            break;
        }
        const key = readStringOrId();
        if (key === null || pos + 4 > len) {
            descriptorMalformed = true;
            descriptorAuditIncomplete = true;
            descriptorReasons.push('RAW_TYSH_DESCRIPTOR_TRUNCATED_KEY');
            break;
        }
        if (key === 'EngineData') {
            totalEngineDataOccurrences += 1;
            const osType = readAscii4(tyShBytes, pos);
            pos += 4;
            if (osType === 'tdta') {
                if (pos + 4 > len) {
                    descriptorMalformed = true;
                    descriptorAuditIncomplete = true;
                    descriptorReasons.push('RAW_TYSH_ENGINE_DATA_LEN_TRUNCATED');
                    break;
                }
                const dataLen = view.getUint32(pos, false);
                pos += 4;
                if (pos + dataLen > len) {
                    descriptorMalformed = true;
                    descriptorAuditIncomplete = true;
                    descriptorReasons.push('RAW_TYSH_ENGINE_DATA_BODY_TRUNCATED');
                    break;
                }
                if (dataLen === 0) {
                    // R6-008：零长度 tdta 记为结构异常但不中止遍历，继续审计后续真实被消费的 EngineData！
                    descriptorMalformed = true;
                    descriptorReasons.push('RAW_TYSH_ZERO_LENGTH_ENGINE_DATA');
                    continue;
                }
                engineDataSlices.push(tyShBytes.subarray(pos, pos + dataLen));
                pos += dataLen;
                continue;
            }
            // R6-008：非 tdta（如 long）类型前置 EngineData 记为结构异常并按其真实 OSType 长度跳过，继续审计后续项！
            descriptorMalformed = true;
            descriptorReasons.push(`RAW_TYSH_INVALID_ENGINE_DATA_OSTYPE:${osType}`);
            pos -= 4;
            if (!skipOsTypeValue(1)) {
                descriptorAuditIncomplete = true;
                break;
            }
            continue;
        }
        if (key === 'Txt ') {
            totalTxtOccurrences += 1;
            const osType = readAscii4(tyShBytes, pos);
            pos += 4;
            if (osType === 'TEXT') {
                const txtVal = readUnicodeString();
                if (txtVal === null) {
                    descriptorMalformed = true;
                    descriptorAuditIncomplete = true;
                    descriptorReasons.push('RAW_TYSH_TXT_TRUNCATED');
                    break;
                }
                txtValues.push(txtVal);
                continue;
            }
            descriptorMalformed = true;
            descriptorReasons.push(`RAW_TYSH_INVALID_TXT_OSTYPE:${osType}`);
            pos -= 4;
            if (!skipOsTypeValue(1)) {
                descriptorAuditIncomplete = true;
                break;
            }
            continue;
        }
        if (!skipOsTypeValue(1)) {
            descriptorMalformed = true;
            descriptorAuditIncomplete = true;
            descriptorReasons.push(`RAW_TYSH_UNPARSEABLE_KEY:${key}`);
            break;
        }
    }
    return {
        engineDataSlices,
        totalEngineDataOccurrences,
        txtValues,
        totalTxtOccurrences,
        descriptorMalformed,
        descriptorAuditIncomplete,
        descriptorReasons,
    };
}
function normalizeDescriptorTextForCompare(text) {
    return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}
function normalizeEditorTextForCompare(text) {
    const norm = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    // Photoshop / ag-psd 约定 Editor.Text 末尾附加一个段落终止符 \r
    return norm.endsWith('\n') ? norm.slice(0, -1) : norm;
}
const INVISIBLE_RECOVERY_CHECK_REGEX = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\u2800]/gu;
function extractVisibleTextForRecovery(text) {
    return text
        .replace(/[\r\n\t\u0085\u2028\u2029]+/g, ' ')
        .replace(INVISIBLE_RECOVERY_CHECK_REGEX, '')
        .replace(/\s+/g, ' ')
        .trim();
}
/** R7-004：永不抛异常的 EngineData 诊断值格式化器（彻底拦截 Object.create(null) 字典触发 Cannot convert object to primitive value！） */
function formatRawEdValue(val) {
    if (val === null)
        return 'null';
    if (val === undefined)
        return 'undefined';
    const t = typeof val;
    if (t === 'string' || t === 'number' || t === 'boolean' || t === 'bigint') {
        return `${val}`;
    }
    if (Array.isArray(val))
        return `[Array(${val.length})]`;
    if (t === 'object')
        return '[Dict]';
    return `[${t}]`;
}
function inspectParsedEngineDataSlice(root, parseMeta) {
    const malformedReasons = [];
    let syntaxCorrupt = false;
    if (parseMeta.unclosedContainers > 0) {
        syntaxCorrupt = true;
        malformedReasons.push(`RAW_ENGINE_DATA_UNCLOSED_CONTAINER:${parseMeta.unclosedContainers}`);
    }
    if (parseMeta.unexpectedTokens > 0) {
        syntaxCorrupt = true;
        malformedReasons.push(`RAW_ENGINE_DATA_UNEXPECTED_TOKENS:${parseMeta.unexpectedTokens}`);
    }
    if (parseMeta.stepOrDepthExceeded) {
        syntaxCorrupt = true;
        malformedReasons.push('RAW_ENGINE_DATA_PARSE_BUDGET_EXCEEDED');
    }
    if (parseMeta.trailingTokens) {
        syntaxCorrupt = true;
        malformedReasons.push('RAW_ENGINE_DATA_TRAILING_TOKENS');
    }
    for (const dk of parseMeta.allDuplicateKeyNames) {
        malformedReasons.push(`RAW_ENGINE_DATA_DUPLICATE_KEY:/${dk}`);
    }
    const getAllDictValues = (dict, key) => {
        if (!dict)
            return [];
        const dupList = parseMeta.duplicateKeysByDict.get(dict)?.get(key);
        if (dupList && dupList.length > 0)
            return dupList;
        if (Object.prototype.hasOwnProperty.call(dict, key))
            return [dict[key]];
        return [];
    };
    const engineDict = asDict(root['EngineDict']);
    const resourceDict = asDict(root['ResourceDict']);
    const editor = asDict(engineDict?.['Editor']);
    const rawEditorText = typeof editor?.['Text'] === 'string' ? editor['Text'] : null;
    const rawEditorTextLength = rawEditorText !== null ? rawEditorText.length : null;
    if (!engineDict)
        malformedReasons.push('RAW_ENGINE_DICT_MISSING');
    if (rawEditorTextLength === null)
        malformedReasons.push('RAW_EDITOR_TEXT_MISSING');
    // 提取 FontSet 字体列表
    const fontSetRaw = resourceDict?.['FontSet'];
    const fontNames = [];
    if (Array.isArray(fontSetRaw)) {
        for (const fItem of fontSetRaw) {
            const fDict = asDict(fItem);
            const name = typeof fDict?.['Name'] === 'string' ? fDict['Name'].trim() : '';
            fontNames.push(name);
        }
    }
    else {
        malformedReasons.push('RAW_RESOURCE_FONT_SET_MISSING');
    }
    // R5-009 & R6-006：统一字体索引解析函数（覆盖直接 StyleRun /Font 与多级 StyleSheetSet /Parent 继承！）
    const resolveFontIndex = (rawVal, source) => {
        if (rawVal === undefined)
            return { kind: 'UNSPECIFIED' };
        if (typeof rawVal !== 'number' ||
            !Number.isInteger(rawVal) ||
            rawVal < 0 ||
            rawVal >= fontNames.length) {
            return { kind: 'INVALID_INDEX', rawIndex: rawVal, source, invalidKind: 'FONT_OUT_OF_RANGE' };
        }
        const resolved = fontNames[rawVal] ?? '';
        if (!resolved) {
            return { kind: 'EMPTY_IN_RANGE', rawIndex: rawVal, source };
        }
        return { kind: 'VALID', fontName: resolved, rawIndex: rawVal, source };
    };
    const styleSheetSetField = resourceDict?.['StyleSheetSet'];
    if (styleSheetSetField !== undefined && !Array.isArray(styleSheetSetField)) {
        malformedReasons.push('RAW_STYLE_SHEET_SET_NOT_ARRAY');
    }
    const styleSheetSetRaw = Array.isArray(styleSheetSetField)
        ? styleSheetSetField
        : null;
    const rawNormalSheetIdx = resourceDict?.['TheNormalStyleSheet'];
    const normalSheetIdx = rawNormalSheetIdx === undefined ? 0 : rawNormalSheetIdx;
    // R6-006 & R7-009 & R8-006 & R8-009 & R9-009 & R9-010 & R9-016 & R9-017：
    // 分离字体解析与父链完整结构校验——显式 /Parent 严格要求目标存在（包括空 StyleSheetSet 下的 0），验证全部重复 StyleSheetData / Font / Parent，并保留父链独立非法字体异常！
    const resolveStyleSheetFont = (sheetIdxVal, isExplicitRef) => {
        if (!styleSheetSetRaw || styleSheetSetRaw.length === 0) {
            if (isExplicitRef || (sheetIdxVal !== undefined && sheetIdxVal !== 0)) {
                return {
                    fontRes: { kind: 'UNSPECIFIED' },
                    ambiguousFonts: false,
                    extraDeclaredFonts: [],
                    parentChainError: { invalidKind: 'PARENT_OUT_OF_RANGE', rawIndex: sheetIdxVal },
                    invalidFontError: null,
                };
            }
            return {
                fontRes: { kind: 'UNSPECIFIED' },
                ambiguousFonts: false,
                extraDeclaredFonts: [],
                parentChainError: null,
                invalidFontError: null,
            };
        }
        if (typeof sheetIdxVal !== 'number' ||
            !Number.isInteger(sheetIdxVal) ||
            sheetIdxVal < 0 ||
            sheetIdxVal >= styleSheetSetRaw.length) {
            return {
                fontRes: { kind: 'UNSPECIFIED' },
                ambiguousFonts: false,
                extraDeclaredFonts: [],
                parentChainError: { invalidKind: 'PARENT_OUT_OF_RANGE', rawIndex: sheetIdxVal },
                invalidFontError: null,
            };
        }
        const visited = new Set();
        const queue = [sheetIdxVal];
        let firstFontRes = { kind: 'UNSPECIFIED' };
        let ambiguousFonts = false;
        const extraDeclaredFonts = [];
        let parentChainError = null;
        let invalidFontError = null;
        while (queue.length > 0) {
            const curIdx = queue.shift();
            if (visited.has(curIdx)) {
                if (!parentChainError) {
                    parentChainError = { invalidKind: 'PARENT_CYCLE', rawIndex: curIdx };
                }
                continue;
            }
            visited.add(curIdx);
            const rawSheet = styleSheetSetRaw[curIdx];
            const sheet = asDict(rawSheet);
            if (!sheet) {
                if (!parentChainError) {
                    parentChainError = { invalidKind: 'MALFORMED_STYLE_SHEET', rawIndex: curIdx };
                }
                continue;
            }
            const ssdVals = getAllDictValues(sheet, 'StyleSheetData');
            const sheetValidFonts = new Set();
            let sheetEmptyRes = null;
            let sheetSingleValidRes = null;
            for (const rawSsd of ssdVals) {
                const ssd = asDict(rawSsd);
                if (!ssd) {
                    if (!parentChainError) {
                        parentChainError = { invalidKind: 'MALFORMED_STYLE_SHEET_DATA', rawIndex: curIdx };
                    }
                    continue;
                }
                const fontVals = getAllDictValues(ssd, 'Font');
                for (const fv of fontVals) {
                    const directRes = resolveFontIndex(fv, 'STYLE_SHEET');
                    if (directRes.kind === 'INVALID_INDEX' && !invalidFontError) {
                        invalidFontError = directRes;
                    }
                    else if (directRes.kind === 'VALID') {
                        extraDeclaredFonts.push(directRes.fontName);
                        sheetValidFonts.add(directRes.fontName);
                        sheetSingleValidRes = directRes;
                    }
                    else if (directRes.kind === 'EMPTY_IN_RANGE' && !sheetEmptyRes) {
                        sheetEmptyRes = directRes;
                    }
                }
            }
            if (firstFontRes.kind === 'UNSPECIFIED' && !ambiguousFonts) {
                if (sheetValidFonts.size > 1) {
                    ambiguousFonts = true;
                }
                else if (sheetValidFonts.size === 1 && sheetSingleValidRes) {
                    firstFontRes = sheetSingleValidRes;
                }
                else if (sheetEmptyRes) {
                    firstFontRes = sheetEmptyRes;
                }
            }
            const parentVals = getAllDictValues(sheet, 'Parent');
            for (const parentVal of parentVals) {
                if (typeof parentVal !== 'number' ||
                    !Number.isInteger(parentVal) ||
                    parentVal < 0 ||
                    parentVal >= styleSheetSetRaw.length) {
                    if (!parentChainError) {
                        parentChainError = { invalidKind: 'PARENT_OUT_OF_RANGE', rawIndex: parentVal };
                    }
                    continue;
                }
                if (visited.has(parentVal)) {
                    if (!parentChainError) {
                        parentChainError = { invalidKind: 'PARENT_CYCLE', rawIndex: parentVal };
                    }
                    continue;
                }
                queue.push(parentVal);
            }
        }
        const effectiveFontRes = invalidFontError ??
            (ambiguousFonts
                ? { kind: 'EMPTY_IN_RANGE', rawIndex: sheetIdxVal, source: 'STYLE_SHEET' }
                : firstFontRes.kind !== 'UNSPECIFIED'
                    ? firstFontRes
                    : parentChainError
                        ? {
                            kind: 'INVALID_INDEX',
                            rawIndex: parentChainError.rawIndex,
                            source: 'STYLE_SHEET',
                            invalidKind: parentChainError.invalidKind,
                        }
                        : { kind: 'UNSPECIFIED' });
        return { fontRes: effectiveFontRes, ambiguousFonts, extraDeclaredFonts, parentChainError, invalidFontError };
    };
    const normalSheetVals = getAllDictValues(resourceDict, 'TheNormalStyleSheet');
    const normalCandidates = normalSheetVals.length > 0 ? normalSheetVals : [normalSheetIdx];
    let normalSheetFontRes = { kind: 'UNSPECIFIED' };
    const normalDeclaredFonts = new Set();
    const normalValidFontNames = new Set();
    let normalAmbiguous = false;
    for (const candIdx of normalCandidates) {
        const walk = resolveStyleSheetFont(candIdx, false);
        if (walk.parentChainError) {
            malformedReasons.push(`RAW_NORMAL_STYLE_SHEET_${walk.parentChainError.invalidKind}:${formatRawEdValue(walk.parentChainError.rawIndex)}`);
        }
        if (walk.invalidFontError) {
            malformedReasons.push(`RAW_NORMAL_STYLE_SHEET_${walk.invalidFontError.invalidKind}:${formatRawEdValue(walk.invalidFontError.rawIndex)}`);
        }
        if (walk.ambiguousFonts)
            normalAmbiguous = true;
        for (const ef of walk.extraDeclaredFonts) {
            normalDeclaredFonts.add(ef);
        }
        if (walk.fontRes.kind === 'VALID') {
            normalDeclaredFonts.add(walk.fontRes.fontName);
            normalValidFontNames.add(walk.fontRes.fontName);
        }
        if (walk.fontRes.kind === 'INVALID_INDEX') {
            normalSheetFontRes = walk.fontRes;
        }
        else if (normalSheetFontRes.kind === 'UNSPECIFIED' && walk.fontRes.kind !== 'UNSPECIFIED') {
            normalSheetFontRes = walk.fontRes;
        }
    }
    if (normalValidFontNames.size > 1 || normalAmbiguous) {
        normalAmbiguous = true;
        malformedReasons.push(`RAW_NORMAL_STYLE_SHEET_AMBIGUOUS_FONTS:${[...normalDeclaredFonts].sort().join(',')}`);
        if (normalSheetFontRes.kind !== 'INVALID_INDEX') {
            normalSheetFontRes = {
                kind: 'EMPTY_IN_RANGE',
                rawIndex: typeof normalSheetIdx === 'number' ? normalSheetIdx : -1,
                source: 'STYLE_SHEET',
            };
        }
    }
    const declaredFontSet = new Set();
    const rawStyleRuns = [];
    let hasInvalidFontIndex = false;
    let invalidFontRunCount = 0;
    let hasInvalidRunLength = false;
    const styleRun = asDict(engineDict?.['StyleRun']);
    const styleRunArray = Array.isArray(styleRun?.['RunArray']) ? styleRun['RunArray'] : null;
    const styleRunLengthRaw = Array.isArray(styleRun?.['RunLengthArray']) ? styleRun['RunLengthArray'] : null;
    const styleRunArrayCount = styleRunArray ? styleRunArray.length : null;
    let styleRunLengths = null;
    let styleRunLengthSum = null;
    if (styleRunArray && styleRunLengthRaw) {
        styleRunLengths = [];
        // R6-009：保留原始位置槽位（非法值写 null 而非跳过 push），杜绝 [-1, 3] 导致索引错位漏检后续 /Font 9！
        const slotLengths = [];
        let sum = 0;
        for (const item of styleRunLengthRaw) {
            if (typeof item !== 'number' || !Number.isFinite(item) || !Number.isInteger(item) || item < 0) {
                hasInvalidRunLength = true;
                slotLengths.push(null);
            }
            else {
                styleRunLengths.push(item);
                slotLengths.push(item);
                sum += item;
            }
        }
        styleRunLengthSum = sum;
        if (hasInvalidRunLength) {
            malformedReasons.push('RAW_STYLE_RUN_INVALID_LENGTH_VALUE');
        }
        const countMismatch = styleRunArray.length !== styleRunLengthRaw.length;
        if (countMismatch) {
            malformedReasons.push(`RAW_STYLE_RUN_COUNT_MISMATCH:RunArray(${styleRunArray.length})!==RunLengthArray(${styleRunLengthRaw.length})`);
        }
        if (rawEditorTextLength !== null && rawEditorTextLength > 0 && !hasInvalidRunLength) {
            if (sum < rawEditorTextLength) {
                malformedReasons.push(`RAW_STYLE_RUN_LENGTH_UNDERRUN:${sum}<${rawEditorTextLength}`);
            }
            else if (sum > rawEditorTextLength) {
                malformedReasons.push(`RAW_STYLE_RUN_LENGTH_OVERRUN:${sum}>${rawEditorTextLength}`);
            }
        }
        const offsetsReliable = !hasInvalidRunLength && !countMismatch;
        // R5-009 / R5-013 / R6-006 / R6-007 / R6-009 / R8-006 / R8-009：按原始位置逐项审计直接与继承字体及重复键冲突！
        let cursor = 0;
        const textLimit = rawEditorTextLength ?? Number.MAX_SAFE_INTEGER;
        for (let i = 0; i < styleRunArray.length; i += 1) {
            const slotLen = i < slotLengths.length ? slotLengths[i] : undefined;
            const runStart = offsetsReliable ? cursor : -1;
            const runHasRealSlice = offsetsReliable
                ? typeof slotLen === 'number' && slotLen > 0 && cursor < textLimit
                : slotLen !== 0;
            let runEnd = runStart;
            if (offsetsReliable && typeof slotLen === 'number' && slotLen > 0) {
                runEnd = Math.min(textLimit, cursor + slotLen);
                cursor += slotLen;
            }
            if (!runHasRealSlice)
                continue;
            let runCoversVisibleText = !offsetsReliable;
            if (offsetsReliable && rawEditorText !== null) {
                const rawSlice = rawEditorText.slice(runStart, runEnd);
                runCoversVisibleText = extractVisibleTextForRecovery(rawSlice).length > 0;
            }
            const runDict = asDict(styleRunArray[i]);
            if (!runDict) {
                hasInvalidFontIndex = true;
                invalidFontRunCount += 1;
                malformedReasons.push(`RAW_STYLE_RUN_MALFORMED_DICT:run#${i}`);
                rawStyleRuns.push({
                    runIndex: i,
                    startUtf16: runStart,
                    endUtf16: runEnd,
                    offsetReliable: offsetsReliable,
                    hasExplicitFont: false,
                    fontSource: 'RUN',
                    rawFontIndex: styleRunArray[i],
                    resolvedFontName: null,
                    isInvalidFontIndex: true,
                    isEmptyFontName: false,
                });
                continue;
            }
            // R9-017：递归审计全部重复 /StyleSheet 与 /StyleSheetData 字典（绝不因后写覆盖遗漏前置非法/商用字体！）
            const ssVals = getAllDictValues(runDict, 'StyleSheet');
            const ssdDicts = [];
            const parentSheetRefs = [...getAllDictValues(runDict, 'Parent')];
            let malformedStyleSheetVal = undefined;
            let hasMalformedStyleSheet = false;
            for (const rawSs of ssVals) {
                const ssObj = asDict(rawSs);
                if (!ssObj) {
                    if (!hasMalformedStyleSheet) {
                        hasMalformedStyleSheet = true;
                        malformedStyleSheetVal = rawSs;
                    }
                    continue;
                }
                parentSheetRefs.push(...getAllDictValues(ssObj, 'Parent'));
                const ssdVals = getAllDictValues(ssObj, 'StyleSheetData');
                for (const rawSsd of ssdVals) {
                    const ssdObj = asDict(rawSsd);
                    if (!ssdObj) {
                        if (!hasMalformedStyleSheet) {
                            hasMalformedStyleSheet = true;
                            malformedStyleSheetVal = rawSsd;
                        }
                        continue;
                    }
                    ssdDicts.push(ssdObj);
                }
            }
            const runFontVals = [];
            for (const ssdObj of ssdDicts) {
                runFontVals.push(...getAllDictValues(ssdObj, 'Font'));
            }
            const hasExplicitFont = runFontVals.length > 0;
            const runValidFontNames = new Set();
            let runSingleValidRes = null;
            let runInvalidRes = null;
            let runEmptyRes = null;
            // R8-009 & R9-017：同字典及重复 StyleSheetData 下全部 /Font 键对称审计（9->1 / 1->9 及 商用->开源 / 开源->商用 100% 顺序无关！）
            for (const fv of runFontVals) {
                const rItem = resolveFontIndex(fv, 'RUN');
                if (rItem.kind === 'INVALID_INDEX') {
                    runInvalidRes = runInvalidRes ?? rItem;
                }
                else if (rItem.kind === 'EMPTY_IN_RANGE') {
                    runEmptyRes = runEmptyRes ?? rItem;
                }
                else if (rItem.kind === 'VALID') {
                    runValidFontNames.add(rItem.fontName);
                    runSingleValidRes = rItem;
                    if (rItem.fontName !== 'AdobeInvisFont' || runCoversVisibleText) {
                        declaredFontSet.add(rItem.fontName);
                    }
                }
            }
            if (hasMalformedStyleSheet) {
                hasInvalidFontIndex = true;
                invalidFontRunCount += 1;
                malformedReasons.push(`RAW_STYLE_RUN_MALFORMED_STYLE_SHEET:run#${i}`);
                rawStyleRuns.push({
                    runIndex: i,
                    startUtf16: runStart,
                    endUtf16: runEnd,
                    offsetReliable: offsetsReliable,
                    hasExplicitFont,
                    fontSource: 'RUN',
                    rawFontIndex: malformedStyleSheetVal,
                    resolvedFontName: null,
                    isInvalidFontIndex: true,
                    isEmptyFontName: false,
                });
                continue;
            }
            let resolved;
            if (runInvalidRes) {
                resolved = runInvalidRes;
            }
            else if (runValidFontNames.size > 1) {
                malformedReasons.push(`RAW_STYLE_RUN_AMBIGUOUS_DUPLICATE_FONTS:run#${i}:${[...runValidFontNames].sort().join(',')}`);
                resolved = {
                    kind: 'EMPTY_IN_RANGE',
                    rawIndex: typeof runFontVals[0] === 'number' ? runFontVals[0] : -1,
                    source: 'RUN',
                };
            }
            else if (runValidFontNames.size === 1 && runSingleValidRes) {
                resolved = runSingleValidRes;
            }
            else if (runEmptyRes) {
                resolved = runEmptyRes;
            }
            else {
                resolved = { kind: 'UNSPECIFIED' };
            }
            if (parentSheetRefs.length > 0) {
                let anyParentError = null;
                let anyParentInvalidFont = null;
                let inheritedResolved = { kind: 'UNSPECIFIED' };
                const inheritedValidFontNames = new Set();
                let inheritedAmbiguous = false;
                for (const pRef of parentSheetRefs) {
                    // R9-009：显式 /Parent 传 isExplicitRef=true，空 StyleSheetSet 下 /Parent 0 一律判越界！
                    const sheetWalk = resolveStyleSheetFont(pRef, true);
                    if (sheetWalk.parentChainError) {
                        anyParentError = anyParentError ?? sheetWalk.parentChainError;
                        malformedReasons.push(`RAW_STYLE_SHEET_${sheetWalk.parentChainError.invalidKind}:run#${i}:${formatRawEdValue(sheetWalk.parentChainError.rawIndex)}`);
                    }
                    // R9-010：即使行内存在有效 /Font 1，父样式表含非法 /Font 9 仍必须独立记为结构异常并阻断！
                    if (sheetWalk.invalidFontError) {
                        anyParentInvalidFont = anyParentInvalidFont ?? sheetWalk.invalidFontError;
                        malformedReasons.push(`RAW_STYLE_SHEET_${sheetWalk.invalidFontError.invalidKind}:run#${i}:${formatRawEdValue(sheetWalk.invalidFontError.rawIndex)}`);
                    }
                    if (sheetWalk.ambiguousFonts)
                        inheritedAmbiguous = true;
                    for (const ef of sheetWalk.extraDeclaredFonts) {
                        if (ef !== 'AdobeInvisFont' || runCoversVisibleText) {
                            declaredFontSet.add(ef);
                        }
                    }
                    if (sheetWalk.fontRes.kind === 'VALID') {
                        inheritedValidFontNames.add(sheetWalk.fontRes.fontName);
                    }
                    if (sheetWalk.fontRes.kind === 'INVALID_INDEX') {
                        inheritedResolved = sheetWalk.fontRes;
                    }
                    else if (inheritedResolved.kind === 'UNSPECIFIED' && sheetWalk.fontRes.kind !== 'UNSPECIFIED') {
                        inheritedResolved = sheetWalk.fontRes;
                    }
                }
                if (inheritedValidFontNames.size > 1 || inheritedAmbiguous) {
                    inheritedAmbiguous = true;
                    malformedReasons.push(`RAW_STYLE_SHEET_AMBIGUOUS_PARENT_FONTS:run#${i}:${[...inheritedValidFontNames].sort().join(',')}`);
                }
                if (resolved.kind === 'UNSPECIFIED') {
                    if (anyParentInvalidFont) {
                        resolved = anyParentInvalidFont;
                    }
                    else if (anyParentError) {
                        resolved = {
                            kind: 'INVALID_INDEX',
                            rawIndex: anyParentError.rawIndex,
                            source: 'STYLE_SHEET',
                            invalidKind: anyParentError.invalidKind,
                        };
                    }
                    else if (inheritedAmbiguous) {
                        resolved = {
                            kind: 'EMPTY_IN_RANGE',
                            rawIndex: typeof parentSheetRefs[0] === 'number' ? parentSheetRefs[0] : -1,
                            source: 'STYLE_SHEET',
                        };
                    }
                    else if (inheritedResolved.kind !== 'UNSPECIFIED') {
                        resolved = inheritedResolved;
                    }
                    else {
                        for (const nf of normalDeclaredFonts) {
                            if (nf !== 'AdobeInvisFont' || runCoversVisibleText) {
                                declaredFontSet.add(nf);
                            }
                        }
                        resolved = normalSheetFontRes;
                    }
                }
            }
            else if (resolved.kind === 'UNSPECIFIED') {
                // R9-016：通过 TheNormalStyleSheet 继承时，对称合并全部重复正常样式候选的声明字体！
                for (const nf of normalDeclaredFonts) {
                    if (nf !== 'AdobeInvisFont' || runCoversVisibleText) {
                        declaredFontSet.add(nf);
                    }
                }
                resolved = normalSheetFontRes;
            }
            if (resolved.kind === 'INVALID_INDEX') {
                hasInvalidFontIndex = true;
                invalidFontRunCount += 1;
                malformedReasons.push(`RAW_STYLE_RUN_${resolved.invalidKind}:run#${i}[${runStart},${runEnd}):${resolved.source}:${formatRawEdValue(resolved.rawIndex)}`);
                rawStyleRuns.push({
                    runIndex: i,
                    startUtf16: runStart,
                    endUtf16: runEnd,
                    offsetReliable: offsetsReliable,
                    hasExplicitFont,
                    fontSource: resolved.source,
                    rawFontIndex: resolved.rawIndex,
                    resolvedFontName: null,
                    isInvalidFontIndex: true,
                    isEmptyFontName: false,
                });
            }
            else if (resolved.kind === 'EMPTY_IN_RANGE') {
                rawStyleRuns.push({
                    runIndex: i,
                    startUtf16: runStart,
                    endUtf16: runEnd,
                    offsetReliable: offsetsReliable,
                    hasExplicitFont,
                    fontSource: resolved.source,
                    rawFontIndex: resolved.rawIndex,
                    resolvedFontName: null,
                    isInvalidFontIndex: false,
                    isEmptyFontName: true,
                });
            }
            else if (resolved.kind === 'VALID') {
                // R7-006：仅对无可见正文的末尾 \r 占位区间忽略 AdobeInvisFont；可见正文显式或继承引用 AdobeInvisFont 一律保留审计！
                if (resolved.fontName !== 'AdobeInvisFont' || runCoversVisibleText) {
                    declaredFontSet.add(resolved.fontName);
                }
                rawStyleRuns.push({
                    runIndex: i,
                    startUtf16: runStart,
                    endUtf16: runEnd,
                    offsetReliable: offsetsReliable,
                    hasExplicitFont,
                    fontSource: resolved.source,
                    rawFontIndex: resolved.rawIndex,
                    resolvedFontName: resolved.fontName,
                    isInvalidFontIndex: false,
                    isEmptyFontName: false,
                });
            }
            else {
                rawStyleRuns.push({
                    runIndex: i,
                    startUtf16: runStart,
                    endUtf16: runEnd,
                    offsetReliable: offsetsReliable,
                    hasExplicitFont: false,
                    fontSource: 'NONE',
                    rawFontIndex: undefined,
                    resolvedFontName: null,
                    isInvalidFontIndex: false,
                    isEmptyFontName: false,
                });
            }
        }
    }
    else {
        malformedReasons.push('RAW_STYLE_RUN_STRUCTURE_MISSING');
    }
    // R9-015：存在 ParagraphRun 时严格验证字典及 RunArray / RunLengthArray 类型，禁止静默忽略非数组类型（如 /RunLengthArray 7）！
    const paraRunRaw = engineDict?.['ParagraphRun'];
    const paraRun = asDict(paraRunRaw);
    if (paraRunRaw !== undefined && !paraRun) {
        malformedReasons.push('RAW_PARAGRAPH_RUN_MALFORMED_DICT');
    }
    const paraRunArrayVals = getAllDictValues(paraRun, 'RunArray');
    const paraRunLenVals = getAllDictValues(paraRun, 'RunLengthArray');
    const paraRunArray = Array.isArray(paraRun?.['RunArray']) ? paraRun['RunArray'] : null;
    const paraRunLengthRaw = Array.isArray(paraRun?.['RunLengthArray']) ? paraRun['RunLengthArray'] : null;
    if (paraRun) {
        const anyBadParaArray = paraRunArrayVals.some((v) => !Array.isArray(v));
        const anyBadParaLen = paraRunLenVals.some((v) => !Array.isArray(v));
        if (anyBadParaArray || anyBadParaLen || !paraRunArray || !paraRunLengthRaw) {
            malformedReasons.push('RAW_PARAGRAPH_RUN_MALFORMED_STRUCTURE');
        }
    }
    let paragraphRunLengths = null;
    if (paraRunArray && paraRunLengthRaw) {
        paragraphRunLengths = [];
        let pSum = 0;
        let pBad = false;
        for (const item of paraRunLengthRaw) {
            if (typeof item !== 'number' || !Number.isFinite(item) || !Number.isInteger(item) || item < 0) {
                pBad = true;
            }
            else {
                paragraphRunLengths.push(item);
                pSum += item;
            }
        }
        if (pBad)
            malformedReasons.push('RAW_PARAGRAPH_RUN_INVALID_LENGTH');
        if (paraRunArray.length !== paraRunLengthRaw.length) {
            malformedReasons.push(`RAW_PARAGRAPH_RUN_COUNT_MISMATCH:${paraRunArray.length}!==${paraRunLengthRaw.length}`);
        }
        if (rawEditorTextLength !== null && rawEditorTextLength > 0 && !pBad && pSum !== rawEditorTextLength) {
            malformedReasons.push(`RAW_PARAGRAPH_RUN_LENGTH_MISMATCH:${pSum}!==${rawEditorTextLength}`);
        }
    }
    return {
        rawEditorText,
        rawEditorTextLength,
        hasInvalidRunLength,
        styleRunArrayCount,
        styleRunLengths,
        styleRunLengthSum,
        paragraphRunArrayCount: paraRunArray ? paraRunArray.length : null,
        paragraphRunLengths,
        rawStyleRuns,
        declaredFontSet,
        hasInvalidFontIndex,
        invalidFontRunCount,
        syntaxCorrupt,
        malformedReasons,
    };
}
function auditSingleTySh(tyShBytes, layerIndex, sourceLayerId, duplicateTyShBlockCount) {
    const payload = extractTyShDescriptorPayload(tyShBytes);
    const descriptorText = payload && payload.txtValues.length > 0 ? payload.txtValues[payload.txtValues.length - 1] : null;
    const duplicateEngineDataCount = payload ? payload.totalEngineDataOccurrences : 0;
    const duplicateTxtCount = payload ? payload.totalTxtOccurrences : 0;
    const descriptorAuditIncomplete = payload ? payload.descriptorAuditIncomplete : true;
    if (!payload || payload.engineDataSlices.length === 0) {
        const recovery = payload?.txtValues.map(extractVisibleTextForRecovery).find((s) => s.length > 0) ?? null;
        return {
            layerIndex,
            sourceLayerId,
            rawEditorText: null,
            rawEditorTextLength: null,
            descriptorText,
            conflictRecoveryText: recovery,
            textSourceConflict: false,
            duplicateEngineDataCount,
            duplicateTxtCount,
            descriptorAuditIncomplete,
            hasInvalidRunLength: false,
            styleRunArrayCount: null,
            styleRunLengths: null,
            styleRunLengthSum: null,
            paragraphRunArrayCount: null,
            paragraphRunLengths: null,
            rawStyleRuns: [],
            declaredStyleFonts: [],
            hasInvalidFontIndex: false,
            invalidFontRunCount: 0,
            engineDataMissingOrCorrupt: true,
            malformed: true,
            malformedReasons: [
                'TYSH_ENGINE_DATA_MISSING_OR_CORRUPT',
                ...(payload?.descriptorReasons ?? []),
            ],
        };
    }
    const sliceAudits = [];
    for (const slice of payload.engineDataSlices) {
        const pRes = parseRawEngineDataBytes(slice);
        const sRoot = asDict(pRes.value ?? undefined);
        sliceAudits.push(sRoot ? inspectParsedEngineDataSlice(sRoot, pRes) : null);
    }
    const primary = sliceAudits[sliceAudits.length - 1] ?? null;
    const malformedReasons = [];
    const pushReasonUnique = (r) => {
        if (!malformedReasons.includes(r))
            malformedReasons.push(r);
    };
    const declaredFontSet = new Set();
    let mergedHasInvalidFontIndex = false;
    let mergedInvalidFontRunCount = 0;
    let mergedHasInvalidRunLength = false;
    let mergedEngineDataCorrupt = false;
    const allNormalizedTexts = [];
    for (const tv of payload.txtValues) {
        allNormalizedTexts.push(normalizeDescriptorTextForCompare(tv));
    }
    for (const sa of sliceAudits) {
        if (sa) {
            for (const f of sa.declaredFontSet)
                declaredFontSet.add(f);
            if (sa.hasInvalidFontIndex)
                mergedHasInvalidFontIndex = true;
            mergedInvalidFontRunCount = Math.max(mergedInvalidFontRunCount, sa.invalidFontRunCount);
            if (sa.hasInvalidRunLength)
                mergedHasInvalidRunLength = true;
            if (sa.syntaxCorrupt)
                mergedEngineDataCorrupt = true;
            for (const mr of sa.malformedReasons)
                pushReasonUnique(mr);
            if (sa.rawEditorText !== null) {
                allNormalizedTexts.push(normalizeEditorTextForCompare(sa.rawEditorText));
            }
        }
        else {
            mergedEngineDataCorrupt = true;
            pushReasonUnique('ENGINE_DATA_PARSE_FAILED');
        }
    }
    for (const dr of payload.descriptorReasons)
        pushReasonUnique(dr);
    if (duplicateTyShBlockCount > 1) {
        pushReasonUnique(`RAW_TYSH_DUPLICATE_BLOCKS:${duplicateTyShBlockCount}`);
    }
    if (payload.descriptorMalformed && payload.descriptorReasons.length === 0) {
        pushReasonUnique('RAW_TYSH_DESCRIPTOR_MALFORMED');
    }
    if (duplicateEngineDataCount > 1) {
        pushReasonUnique(`RAW_TYSH_DUPLICATE_ENGINE_DATA_KEYS:${duplicateEngineDataCount}`);
    }
    if (duplicateTxtCount > 1) {
        pushReasonUnique(`RAW_TYSH_DUPLICATE_TXT_KEYS:${duplicateTxtCount}`);
    }
    if (!primary) {
        let textSourceConflict = false;
        if (allNormalizedTexts.length >= 2) {
            const firstNorm = allNormalizedTexts[0];
            for (let ti = 1; ti < allNormalizedTexts.length; ti += 1) {
                if (allNormalizedTexts[ti] !== firstNorm) {
                    textSourceConflict = true;
                    break;
                }
            }
        }
        let recovery = null;
        for (const tv of payload.txtValues) {
            if (extractVisibleTextForRecovery(tv).length > 0) {
                recovery = tv;
                break;
            }
        }
        if (!recovery) {
            for (const sa of sliceAudits) {
                if (sa?.rawEditorText && extractVisibleTextForRecovery(sa.rawEditorText).length > 0) {
                    recovery = sa.rawEditorText;
                    break;
                }
            }
        }
        return {
            layerIndex,
            sourceLayerId,
            rawEditorText: null,
            rawEditorTextLength: null,
            descriptorText,
            conflictRecoveryText: recovery,
            textSourceConflict,
            duplicateEngineDataCount,
            duplicateTxtCount,
            descriptorAuditIncomplete: true,
            hasInvalidRunLength: mergedHasInvalidRunLength,
            styleRunArrayCount: null,
            styleRunLengths: null,
            styleRunLengthSum: null,
            paragraphRunArrayCount: null,
            paragraphRunLengths: null,
            rawStyleRuns: [],
            declaredStyleFonts: [...declaredFontSet].sort(),
            hasInvalidFontIndex: mergedHasInvalidFontIndex,
            invalidFontRunCount: mergedInvalidFontRunCount,
            engineDataMissingOrCorrupt: true,
            malformed: true,
            malformedReasons,
        };
    }
    // R5-007 & R6-004：比对全部 Txt 描述文字与全部 EngineData /Editor /Text，任意两项不一致即记 textSourceConflict！
    let textSourceConflict = false;
    if (allNormalizedTexts.length >= 2) {
        const firstVal = allNormalizedTexts[0];
        if (allNormalizedTexts.some((t) => t !== firstVal)) {
            textSourceConflict = true;
            malformedReasons.push(`RAW_TYSH_TEXT_SOURCE_CONFLICT:sources=${allNormalizedTexts.length}`);
        }
    }
    const conflictRecoveryText = allNormalizedTexts.map(extractVisibleTextForRecovery).find((s) => s.length > 0) ?? null;
    return {
        layerIndex,
        sourceLayerId,
        rawEditorText: primary.rawEditorText,
        rawEditorTextLength: primary.rawEditorTextLength,
        descriptorText,
        conflictRecoveryText,
        textSourceConflict,
        duplicateEngineDataCount,
        duplicateTxtCount,
        descriptorAuditIncomplete,
        hasInvalidRunLength: mergedHasInvalidRunLength,
        styleRunArrayCount: primary.styleRunArrayCount,
        styleRunLengths: primary.styleRunLengths,
        styleRunLengthSum: primary.styleRunLengthSum,
        paragraphRunArrayCount: primary.paragraphRunArrayCount,
        paragraphRunLengths: primary.paragraphRunLengths,
        rawStyleRuns: primary.rawStyleRuns,
        declaredStyleFonts: [...declaredFontSet].sort(),
        hasInvalidFontIndex: mergedHasInvalidFontIndex,
        invalidFontRunCount: mergedInvalidFontRunCount,
        engineDataMissingOrCorrupt: mergedEngineDataCorrupt,
        malformed: malformedReasons.length > 0,
        malformedReasons,
    };
}
/**
 * 扫描 PSD 二进制 Layer Info 区段，为每个含 TySh 块的文字层严格 1-to-1 提取原始 EngineData 审计结果。
 * 重复 sourceLayerId 不会相互覆盖（bySourceLayerId 仅保留唯一 ID，重复 ID 自动走 sequential 顺序对齐）。
 */
export function auditRawPsdTextEngineData(bytes) {
    const bySourceLayerId = new Map();
    const duplicateSourceLayerIds = new Set();
    const sequential = [];
    const byLeafRecordOrdinal = new Map();
    let totalLeafRecordCount = 0;
    const groupRecordTyShAudits = [];
    const corruptExtraInfoLayers = [];
    const invalidClippingLayers = [];
    let auditScanAborted = false;
    const makeEmptyRet = () => ({
        bySourceLayerId,
        duplicateSourceLayerIds,
        sequential,
        byLeafRecordOrdinal,
        totalLeafRecordCount,
        groupRecordTyShAudits,
        corruptExtraInfoLayers,
        invalidClippingLayers,
        auditScanAborted,
    });
    try {
        if (bytes.byteLength < 38)
            return makeEmptyRet();
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (readAscii4(bytes, 0) !== '8BPS')
            return makeEmptyRet();
        const version = view.getUint16(4, false);
        const large = version === 2;
        if (version !== 1 && version !== 2)
            return makeEmptyRet();
        const readLen = (off) => {
            if (!large)
                return { len: view.getUint32(off, false), size: 4 };
            const hi = view.getUint32(off, false);
            const lo = view.getUint32(off + 4, false);
            return { len: hi * 0x100000000 + lo, size: 8 };
        };
        let pos = 26;
        if (pos + 4 > bytes.byteLength)
            return makeEmptyRet();
        const colorLen = view.getUint32(pos, false);
        pos += 4 + colorLen;
        if (pos + 4 > bytes.byteLength)
            return makeEmptyRet();
        const resLen = view.getUint32(pos, false);
        pos += 4 + resLen;
        const lmHead = readLen(pos);
        if (pos + lmHead.size > bytes.byteLength)
            return makeEmptyRet();
        pos += lmHead.size;
        if (lmHead.len <= 0 || pos + lmHead.len > bytes.byteLength) {
            return makeEmptyRet();
        }
        const lmEnd = pos + lmHead.len;
        const liHead = readLen(pos);
        if (pos + liHead.size > lmEnd)
            return makeEmptyRet();
        pos += liHead.size;
        if (liHead.len <= 0)
            return makeEmptyRet();
        const liEnd = Math.min(lmEnd, pos + liHead.len);
        if (pos + 2 > liEnd)
            return makeEmptyRet();
        const layerCount = Math.abs(view.getInt16(pos, false));
        pos += 2;
        const BIG_KEYS = new Set([
            'LMsk',
            'Lr16',
            'Lr32',
            'Layr',
            'Mt16',
            'Mt32',
            'Mtrn',
            'Alph',
            'FMsk',
            'lnk2',
            'FEid',
            'FXid',
            'PxSD',
        ]);
        const formatSigHex = (buf, off) => {
            const hex = [];
            for (let k = 0; k < 4 && off + k < buf.byteLength; k += 1) {
                hex.push((buf[off + k] ?? 0).toString(16).padStart(2, '0'));
            }
            return hex.join('');
        };
        const hasNonZeroBytes = (buf, start, end) => {
            for (let k = start; k < end; k += 1) {
                if ((buf[k] ?? 0) !== 0)
                    return true;
            }
            return false;
        };
        let layersScanned = 0;
        for (let i = 0; i < layerCount && pos < liEnd; i += 1) {
            if (pos + 18 > liEnd) {
                auditScanAborted = true;
                break;
            }
            pos += 16; // top, left, bottom, right
            const chCount = view.getUint16(pos, false);
            pos += 2;
            const chEntrySize = large ? 10 : 6;
            pos += chCount * chEntrySize;
            if (pos + 16 > liEnd) {
                auditScanAborted = true;
                break;
            }
            // R9-028：保留并校验原始混合签名与 clipping 枚举字节（仅允许 0=base 或 1=non-base）
            const rawBlendSig = readAscii4(bytes, pos);
            const rawClipping = bytes[pos + 9] ?? 0;
            if (rawBlendSig !== '8BIM') {
                corruptExtraInfoLayers.push({
                    layerIndex: i,
                    reason: `INVALID_LAYER_BLEND_SIGNATURE:0x${formatSigHex(bytes, pos)}`,
                });
            }
            if (rawClipping !== 0 && rawClipping !== 1) {
                invalidClippingLayers.push({ layerIndex: i, rawClipping });
            }
            pos += 12; // blend sig(4) + mode(4) + opacity(1) + clipping(1) + flags(1) + filler(1)
            const extraLen = view.getUint32(pos, false);
            pos += 4;
            if (pos + extraLen > liEnd) {
                corruptExtraInfoLayers.push({ layerIndex: i, reason: 'LAYER_EXTRA_DATA_EXCEEDS_SECTION' });
            }
            const extraEnd = Math.min(liEnd, pos + extraLen);
            layersScanned += 1;
            let ep = pos;
            if (ep + 4 > extraEnd) {
                corruptExtraInfoLayers.push({ layerIndex: i, reason: 'TRUNCATED_LAYER_MASK_LEN' });
                pos = extraEnd;
                continue;
            }
            const maskLen = view.getUint32(ep, false);
            ep += 4 + maskLen;
            if (ep + 4 > extraEnd) {
                corruptExtraInfoLayers.push({ layerIndex: i, reason: 'TRUNCATED_LAYER_BLEND_RANGES_LEN' });
                pos = extraEnd;
                continue;
            }
            const blendLen = view.getUint32(ep, false);
            ep += 4 + blendLen;
            if (ep + 1 > extraEnd) {
                corruptExtraInfoLayers.push({ layerIndex: i, reason: 'TRUNCATED_LAYER_NAME_LEN' });
                pos = extraEnd;
                continue;
            }
            const nameLen = bytes[ep] ?? 0;
            const paddedNameLen = Math.ceil((nameLen + 1) / 4) * 4;
            ep += paddedNameLen;
            if (ep > extraEnd) {
                corruptExtraInfoLayers.push({ layerIndex: i, reason: 'TRUNCATED_LAYER_NAME_BYTES' });
                pos = extraEnd;
                continue;
            }
            let sourceLayerId = null;
            const tyShPayloads = [];
            let sectionDividerType = 0;
            // R9-006：严格消费图层额外信息区段内的全部非零标签块；非法签名（如 8BIXTySh）、截断块或未消费非零尾字节一律记结构损坏！
            while (ep < extraEnd) {
                if (!hasNonZeroBytes(bytes, ep, extraEnd)) {
                    break;
                }
                if (ep + 12 > extraEnd) {
                    corruptExtraInfoLayers.push({ layerIndex: i, reason: 'TRUNCATED_EXTRA_BLOCK_HEADER' });
                    break;
                }
                const sig = readAscii4(bytes, ep);
                if (sig !== '8BIM' && sig !== '8B64') {
                    corruptExtraInfoLayers.push({
                        layerIndex: i,
                        reason: `INVALID_EXTRA_BLOCK_SIGNATURE:${sig}(0x${formatSigHex(bytes, ep)})`,
                    });
                    break;
                }
                const key = readAscii4(bytes, ep + 4);
                ep += 8;
                const isBigBlock = large && BIG_KEYS.has(key);
                let blkLen;
                if (isBigBlock) {
                    if (ep + 8 > extraEnd) {
                        corruptExtraInfoLayers.push({ layerIndex: i, reason: `TRUNCATED_BIG_EXTRA_BLOCK_LEN:${key}` });
                        break;
                    }
                    blkLen = view.getUint32(ep, false) * 0x100000000 + view.getUint32(ep + 4, false);
                    ep += 8;
                }
                else {
                    if (ep + 4 > extraEnd) {
                        corruptExtraInfoLayers.push({ layerIndex: i, reason: `TRUNCATED_EXTRA_BLOCK_LEN:${key}` });
                        break;
                    }
                    blkLen = view.getUint32(ep, false);
                    ep += 4;
                }
                if (ep + blkLen > extraEnd) {
                    corruptExtraInfoLayers.push({ layerIndex: i, reason: `TRUNCATED_EXTRA_BLOCK_PAYLOAD:${key}` });
                    break;
                }
                const blkEnd = ep + blkLen;
                if (key === 'lyid' && blkLen >= 4) {
                    sourceLayerId = view.getUint32(ep, false);
                }
                else if ((key === 'lsct' || key === 'lsdk') && blkLen >= 4) {
                    sectionDividerType = view.getUint32(ep, false);
                }
                else if (key === 'TySh' && blkLen > 0) {
                    tyShPayloads.push(bytes.subarray(ep, blkEnd));
                }
                const paddedLen = blkLen % 2 === 1 ? blkLen + 1 : blkLen;
                ep = Math.min(extraEnd, ep + paddedLen);
            }
            const isGroupRecord = sectionDividerType === 1 || sectionDividerType === 2 || sectionDividerType === 3;
            const currentLeafOrdinal = isGroupRecord ? -1 : totalLeafRecordCount;
            if (!isGroupRecord) {
                totalLeafRecordCount += 1;
            }
            if (tyShPayloads.length > 0) {
                const auditPayloadSafe = (payload, blkCount) => {
                    try {
                        return auditSingleTySh(payload, i, sourceLayerId, blkCount);
                    }
                    catch (err) {
                        const errMsg = err instanceof Error && typeof err.message === 'string'
                            ? err.message.slice(0, 120)
                            : formatRawEdValue(err);
                        return {
                            layerIndex: i,
                            sourceLayerId,
                            rawEditorText: null,
                            rawEditorTextLength: null,
                            descriptorText: null,
                            conflictRecoveryText: null,
                            textSourceConflict: false,
                            duplicateEngineDataCount: 0,
                            duplicateTxtCount: 0,
                            descriptorAuditIncomplete: true,
                            hasInvalidRunLength: false,
                            styleRunArrayCount: null,
                            styleRunLengths: null,
                            styleRunLengthSum: null,
                            paragraphRunArrayCount: null,
                            paragraphRunLengths: null,
                            rawStyleRuns: [],
                            declaredStyleFonts: [],
                            hasInvalidFontIndex: false,
                            invalidFontRunCount: 0,
                            engineDataMissingOrCorrupt: true,
                            malformed: true,
                            malformedReasons: [`TYSH_AUDIT_EXCEPTION:${errMsg}`],
                        };
                    }
                };
                // R7-004：单条 TySh 审计异常严格隔离到当前记录（fail-closed）；同层含多个重复 TySh 块时逐块合并声明字体与异常，杜绝前块商用字遗漏！
                const tyShBlockCount = tyShPayloads.length;
                const audited = auditPayloadSafe(tyShPayloads[tyShBlockCount - 1], tyShBlockCount);
                if (tyShBlockCount > 1) {
                    const mergedDeclared = new Set(audited.declaredStyleFonts);
                    for (let ti = 0; ti < tyShBlockCount - 1; ti += 1) {
                        const extra = auditPayloadSafe(tyShPayloads[ti], tyShBlockCount);
                        for (const fn of extra.declaredStyleFonts)
                            mergedDeclared.add(fn);
                        if (extra.hasInvalidFontIndex)
                            audited.hasInvalidFontIndex = true;
                        audited.invalidFontRunCount = Math.max(audited.invalidFontRunCount, extra.invalidFontRunCount);
                        if (extra.hasInvalidRunLength)
                            audited.hasInvalidRunLength = true;
                        if (extra.descriptorAuditIncomplete)
                            audited.descriptorAuditIncomplete = true;
                        if (extra.engineDataMissingOrCorrupt)
                            audited.engineDataMissingOrCorrupt = true;
                        if (extra.textSourceConflict)
                            audited.textSourceConflict = true;
                        if (!audited.conflictRecoveryText && extra.conflictRecoveryText) {
                            audited.conflictRecoveryText = extra.conflictRecoveryText;
                        }
                        if (!audited.conflictRecoveryText &&
                            extra.rawEditorText &&
                            extractVisibleTextForRecovery(extra.rawEditorText).length > 0) {
                            audited.conflictRecoveryText = extra.rawEditorText;
                        }
                        for (const mr of extra.malformedReasons) {
                            if (!audited.malformedReasons.includes(mr))
                                audited.malformedReasons.push(mr);
                        }
                    }
                    audited.declaredStyleFonts = [...mergedDeclared];
                    audited.malformed = true;
                }
                if (isGroupRecord) {
                    // R7-005：组/分组边界记录携带 TySh 单独记入异常组记录集合，绝不占用叶文字 sequential 槽位！
                    audited.malformed = true;
                    audited.malformedReasons.push('RAW_TYSH_ON_GROUP_RECORD');
                    groupRecordTyShAudits.push(audited);
                }
                else {
                    sequential.push(audited);
                    byLeafRecordOrdinal.set(currentLeafOrdinal, audited);
                    if (sourceLayerId !== null) {
                        if (duplicateSourceLayerIds.has(sourceLayerId) || bySourceLayerId.has(sourceLayerId)) {
                            duplicateSourceLayerIds.add(sourceLayerId);
                            bySourceLayerId.delete(sourceLayerId);
                        }
                        else {
                            bySourceLayerId.set(sourceLayerId, audited);
                        }
                    }
                }
            }
            pos = extraEnd;
        }
        if (layersScanned < layerCount) {
            auditScanAborted = true;
        }
    }
    catch {
        // R7-004：若外层二进制扫描发生意外中断，显式标记 auditScanAborted=true，禁止静默放行回落字体
        auditScanAborted = true;
    }
    return makeEmptyRet();
}
//# sourceMappingURL=engine-data-audit.js.map