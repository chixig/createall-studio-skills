import { types as utilTypes } from 'node:util';
import { LOADED_FONT_RULES } from './rules-loader.js';
export const FONT_POLICY_SCHEMA_VERSION = LOADED_FONT_RULES.schemaVersion;
/**
 * 对齐 v2.2.1 configs-spec/font_fallback_map.json 内置 4 套免费商用开源字体（自 rules/font-rules.json 加载）。
 * 不变量三：FREE_OPEN_SOURCE && requiresHumanConfirm=false 只能由内部受控精确 Face 白名单唯一产出，
 * 任何自定义规则或前缀规则均严禁授予免费免审资格（R2-006）。
 */
export const BUNDLED_OPEN_FONTS = LOADED_FONT_RULES.bundledOpenFonts;
/**
 * 严格区分大小写的精确 PostScript Face 索引（R3-009）：
 * 仅逐字精确命中受控注册名才允许授予 FREE_OPEN_SOURCE + EXACT_FACE，
 * 任何大小写变体（如 sourcehansanssc-regular）均禁止免审！
 */
const BUNDLED_EXACT_FACE_INDEX = (() => {
    const map = new Map();
    for (const spec of Object.values(BUNDLED_OPEN_FONTS)) {
        for (const face of spec.exactPostscriptFaces) {
            map.set(face, spec);
        }
    }
    return map;
})();
/**
 * 商用字体 -> 开源替代映射表（运行时直接读取 packages/template-parser/rules/font-rules.json）：
 * - origin='V2_2_1_AUTHORITATIVE'：严格逐字对齐 v2.2.1 configs-spec/font_fallback_map.json 四组原始前缀
 * - origin='P02_CORPUS_EXTENSION'：针对真实 Photoshop PostScript 短码与 Top20/黄金样本扩展的待签核规则（含 NSimSun 等）
 */
export const BUILTIN_FONT_MAPPING_RULES = LOADED_FONT_RULES.builtinFontMappingRules;
/**
 * 从 PostScript 字体名提取字重（R2-023 & R3-025）：
 * 仅允许受控复合修饰词元（MT/PS/Std/Pro/SC/CN/Italic/Cond 等）与完整词元边界，
 * 彻底消除 Foundry-Boldity / ABC-BoldProduct / ABC-BoldItalicjunk 等前缀误匹配。
 */
export function inferWeightFromPostscriptName(postscriptName) {
    const lower = postscriptName.toLowerCase();
    const mod = '(?:mt|ps|std|pro|sc|cn|tc|gb|gbk|gb1|italic|it|oblique|obl|slanted|cond|condensed|narrow|compressed|ext|extended|wide)';
    const testToken = (tokenPattern) => new RegExp(`(?:^|[-_])(?:${mod})*(?:${tokenPattern})(?:${mod})*(?:[-_]|$)`, 'i').test(lower);
    if (testToken('ultralight|extralight|thin|hairline|light'))
        return 300;
    if (testToken('semibold|demibold|demi'))
        return 600;
    if (testToken('extrabold|ultrabold|heavy'))
        return 800;
    if (testToken('black|ultra'))
        return 900;
    if (testToken('bold'))
        return 700;
    if (testToken('medium'))
        return 500;
    if (testToken('regular|normal|book|roman'))
        return 400;
    return null;
}
function resolveTargetWeight(primaryId, inferredWeight, ruleDefaultWeight, ruleKeepWeight) {
    const available = BUNDLED_OPEN_FONTS[primaryId].weights;
    // 名称既无字重线索且无已知规则默认字重（未收录未知字体）：诚实标 DEFAULT_400（R2-023）
    if (inferredWeight === null && ruleDefaultWeight === null) {
        const fallback400 = available.includes(400) ? 400 : (available[0] ?? 400);
        return {
            sourceWeight: null,
            targetWeight: fallback400,
            weightAvailable: available.includes(400),
            weightResolution: 'DEFAULT_400',
            keepWeight: false,
        };
    }
    const desired = inferredWeight ?? ruleDefaultWeight ?? 400;
    const fromRuleDefaultOnly = inferredWeight === null;
    if (available.includes(desired)) {
        return {
            sourceWeight: inferredWeight,
            targetWeight: desired,
            weightAvailable: true,
            weightResolution: fromRuleDefaultOnly ? 'RULE_DEFAULT' : 'EXACT_MATCH',
            keepWeight: ruleKeepWeight,
        };
    }
    let nearest = available[0] ?? 400;
    let minDiff = Math.abs(nearest - desired);
    for (const w of available) {
        const diff = Math.abs(w - desired);
        if (diff < minDiff) {
            minDiff = diff;
            nearest = w;
        }
    }
    return {
        sourceWeight: inferredWeight,
        targetWeight: nearest,
        weightAvailable: false,
        weightResolution: 'NEAREST_AVAILABLE',
        keepWeight: false,
    };
}
function buildFallbackRecommendation(primaryId, secondaryId, sourceWeightHint, ruleDefaultWeight, ruleKeepWeight) {
    const primary = BUNDLED_OPEN_FONTS[primaryId];
    const secondary = secondaryId ? BUNDLED_OPEN_FONTS[secondaryId] : null;
    const resolved = resolveTargetWeight(primaryId, sourceWeightHint, ruleDefaultWeight, ruleKeepWeight);
    return {
        primaryId: primary.id,
        primaryName: primary.name,
        primaryLicense: primary.license,
        sourceWeight: resolved.sourceWeight,
        targetWeight: resolved.targetWeight,
        recommendedWeight: resolved.targetWeight,
        weightAvailable: resolved.weightAvailable,
        weightResolution: resolved.weightResolution,
        secondaryId: secondary ? secondary.id : null,
        secondaryName: secondary ? secondary.name : null,
        keepWeight: resolved.keepWeight,
    };
}
/**
 * 严格运行时校验自定义字体规则（R2-006）：
 * - 强制不变量：自定义规则严禁授予 FREE_OPEN_SOURCE（无论 EXACT 还是 PREFIX）！
 * - 免费免审资格仅由内部受控 BUNDLED_EXACT_FACE_INDEX 唯一裁决。
 */
const VALID_FONT_STYLES = new Set([
    'SANS_MODERN',
    'SANS_NEUTRAL',
    'SERIF',
    'DISPLAY',
    'MONOSPACE',
    'UNKNOWN',
]);
const VALID_WIDTH_RISKS = new Set(['LOW', 'MEDIUM', 'HIGH']);
function safeStr(v) {
    try {
        return String(v);
    }
    catch {
        return '[UnprintableValue]';
    }
}
const MAX_CUSTOM_FONT_RULES = 2_000;
const MAX_PATTERNS_PER_RULE = 2_000;
/** R8-007：拒绝任何 Proxy、非数组、非法 length 及稀疏空槽，确保自定义规则与 patterns 数组按真实自有索引完整快照 */
function snapshotStrictArray(raw, label, maxLen) {
    if (utilTypes.isProxy(raw)) {
        throw new Error(`INVALID_CUSTOM_FONT_RULE: ${label} must be a plain array (Proxy rejected)`);
    }
    if (!Array.isArray(raw)) {
        throw new Error(`INVALID_CUSTOM_FONT_RULE: ${label} must be an array`);
    }
    const lenDesc = Object.getOwnPropertyDescriptor(raw, 'length');
    const len = lenDesc && 'value' in lenDesc ? lenDesc.value : raw.length;
    if (typeof len !== 'number' || !Number.isInteger(len) || len < 0 || len > 0xffff_ffff) {
        throw new Error(`INVALID_CUSTOM_FONT_RULE: ${label} has invalid array length`);
    }
    if (len > maxLen) {
        throw new Error(`INVALID_CUSTOM_FONT_RULE: ${label} length ${len} exceeds limit ${maxLen}`);
    }
    const items = [];
    for (let i = 0; i < len; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(raw, i)) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE: ${label}[${i}] is a sparse hole`);
        }
        items.push(raw[i]);
    }
    return items;
}
/**
 * 严格运行时校验并冻结自定义字体规则快照（R2-006 & R3-014 & R8-007）：
 * - 拒绝非数组、Proxy（含伪造负/短 length 与空迭代器）、稀疏数组、原型链属性（constructor/__proto__）与动态 getter 校验后变身；
 * - 严禁任何自定义规则设置 FREE_OPEN_SOURCE 或伪造权威 origin。
 */
export function validateAndSnapshotCustomFontRules(customRules) {
    const rawRuleItems = snapshotStrictArray(customRules, 'customFontRules', MAX_CUSTOM_FONT_RULES);
    const seenRuleIds = new Set();
    const seenExact = new Set();
    const seenPrefix = new Set();
    const snapshot = [];
    for (let i = 0; i < rawRuleItems.length; i += 1) {
        const rawRule = rawRuleItems[i];
        if (utilTypes.isProxy(rawRule) || !rawRule || typeof rawRule !== 'object' || Array.isArray(rawRule)) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE: rule[${i}] must be a non-null plain object (Proxy rejected)`);
        }
        const r = rawRule;
        // 单次读取全部字段，彻底杜绝动态 getter 在校验与消费之间返回不同值（R3-014）
        const ruleId = r['ruleId'];
        const origin = r['origin'];
        const matchType = r['matchType'];
        const status = r['status'];
        const style = r['style'];
        const widthChangeRisk = r['widthChangeRisk'];
        const displayName = r['displayName'];
        const copyrightOwner = r['copyrightOwner'];
        const widthChangeNotice = r['widthChangeNotice'];
        const keepWeight = r['keepWeight'];
        const primaryFallback = r['primaryFallback'];
        const secondaryFallback = r['secondaryFallback'];
        const recommendedWeight = r['recommendedWeight'];
        const patterns = r['patterns'];
        if (typeof ruleId !== 'string' || !ruleId.trim()) {
            throw new Error('INVALID_CUSTOM_FONT_RULE: ruleId must be a non-empty string');
        }
        const cleanRuleId = ruleId.trim();
        const idKey = cleanRuleId.toLowerCase();
        if (seenRuleIds.has(idKey)) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): duplicate ruleId`);
        }
        seenRuleIds.add(idKey);
        if (origin !== undefined && origin !== 'CUSTOM_OVERRIDE') {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): custom rules cannot spoof origin "${safeStr(origin)}" (must be omitted or CUSTOM_OVERRIDE)`);
        }
        if (matchType !== 'EXACT' && matchType !== 'PREFIX') {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): invalid matchType "${safeStr(matchType)}" (must be EXACT or PREFIX)`);
        }
        if (status !== 'LICENSE_REQUIRED_MAPPED' && status !== 'UNMAPPED_REVIEW_REQUIRED') {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): custom rules are forbidden from setting status="${safeStr(status)}" (FREE_OPEN_SOURCE is exclusively controlled by bundled open font registry)`);
        }
        if (typeof style !== 'string' || !VALID_FONT_STYLES.has(style)) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): invalid style "${safeStr(style)}"`);
        }
        if (typeof widthChangeRisk !== 'string' || !VALID_WIDTH_RISKS.has(widthChangeRisk)) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): invalid widthChangeRisk "${safeStr(widthChangeRisk)}"`);
        }
        if (typeof displayName !== 'string' || !displayName.trim()) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): displayName must be a non-empty string`);
        }
        if (typeof copyrightOwner !== 'string' || !copyrightOwner.trim()) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): copyrightOwner must be a non-empty string`);
        }
        if (typeof widthChangeNotice !== 'string' || !widthChangeNotice.trim()) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): widthChangeNotice must be a non-empty string`);
        }
        if (typeof keepWeight !== 'boolean') {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): keepWeight must be a boolean`);
        }
        // R3-014：使用 Object.hasOwn 防止 constructor / __proto__ 通过 `in` 校验
        if (typeof primaryFallback !== 'string' || !Object.hasOwn(BUNDLED_OPEN_FONTS, primaryFallback)) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): invalid primaryFallback "${safeStr(primaryFallback)}"`);
        }
        if (secondaryFallback !== null &&
            (typeof secondaryFallback !== 'string' || !Object.hasOwn(BUNDLED_OPEN_FONTS, secondaryFallback))) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): invalid secondaryFallback "${safeStr(secondaryFallback)}"`);
        }
        if (typeof recommendedWeight !== 'number' || !Number.isFinite(recommendedWeight) || recommendedWeight <= 0) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): invalid recommendedWeight "${safeStr(recommendedWeight)}"`);
        }
        const rawPatternItems = snapshotStrictArray(patterns, `rule(${cleanRuleId}).patterns`, MAX_PATTERNS_PER_RULE);
        if (rawPatternItems.length === 0) {
            throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): patterns must be a non-empty array`);
        }
        const snappedPatterns = [];
        for (let pi = 0; pi < rawPatternItems.length; pi += 1) {
            const pat = rawPatternItems[pi];
            if (typeof pat !== 'string' || !pat.trim()) {
                throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): empty or non-string pattern is forbidden`);
            }
            const cleanPat = pat.trim();
            const key = cleanPat.toLowerCase();
            if (matchType === 'EXACT') {
                if (seenExact.has(key)) {
                    throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): duplicate EXACT pattern "${cleanPat}"`);
                }
                if (seenPrefix.has(key)) {
                    throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): EXACT pattern "${cleanPat}" conflicts with earlier PREFIX pattern`);
                }
                seenExact.add(key);
            }
            else {
                if (seenPrefix.has(key)) {
                    throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): duplicate PREFIX pattern "${cleanPat}"`);
                }
                if (seenExact.has(key)) {
                    throw new Error(`INVALID_CUSTOM_FONT_RULE(${cleanRuleId}): PREFIX pattern "${cleanPat}" conflicts with EXACT pattern`);
                }
                seenPrefix.add(key);
            }
            snappedPatterns.push(cleanPat);
        }
        snapshot.push(Object.freeze({
            ruleId: cleanRuleId,
            origin: 'CUSTOM_OVERRIDE',
            matchType,
            patterns: Object.freeze(snappedPatterns),
            displayName: displayName.trim(),
            copyrightOwner: copyrightOwner.trim(),
            status,
            style: style,
            primaryFallback: primaryFallback,
            secondaryFallback: secondaryFallback,
            recommendedWeight,
            keepWeight,
            widthChangeRisk: widthChangeRisk,
            widthChangeNotice: widthChangeNotice.trim(),
        }));
    }
    return Object.freeze(snapshot);
}
export function validateCustomFontRules(customRules) {
    validateAndSnapshotCustomFontRules(customRules);
}
function ruleMatchesFont(rule, postscriptName) {
    const target = postscriptName.trim().toLowerCase();
    if (!target)
        return false;
    for (const pat of rule.patterns) {
        const p = pat.trim().toLowerCase();
        if (!p)
            continue;
        if (rule.matchType === 'EXACT') {
            if (target === p)
                return true;
        }
        else if (rule.matchType === 'PREFIX' && target.startsWith(p)) {
            return true;
        }
    }
    return false;
}
export function resolveFontPolicy(postscriptName, usage, customRules) {
    const safeCustomRules = customRules !== undefined ? validateAndSnapshotCustomFontRules(customRules) : undefined;
    const cleaned = postscriptName.trim();
    const emptyCount = usage.emptyPlaceholderLayerCount ?? 0;
    const nestedCount = usage.smartObjectNestedCount ?? 0;
    const totalLayerCount = usage.visibleLayerCount + usage.hiddenLayerCount + emptyCount + nestedCount;
    // 1) 自定义映射规则快照（已严格校验且单次读取冻结，二次强制约束绝不产出 FREE_OPEN_SOURCE）
    if (safeCustomRules) {
        for (const rule of safeCustomRules) {
            if (ruleMatchesFont(rule, cleaned)) {
                const inferredWeight = inferWeightFromPostscriptName(cleaned);
                const safeStatus = rule.status === 'LICENSE_REQUIRED_MAPPED'
                    ? 'LICENSE_REQUIRED_MAPPED'
                    : 'UNMAPPED_REVIEW_REQUIRED';
                return {
                    postscriptName: cleaned,
                    displayName: rule.displayName,
                    copyrightOwner: rule.copyrightOwner,
                    status: safeStatus,
                    identity: rule.matchType === 'EXACT' ? 'ALIAS' : 'FAMILY_HINT',
                    availability: 'MISSING',
                    fontFileVerifiedOnDisk: false,
                    licenseEvidence: safeStatus === 'LICENSE_REQUIRED_MAPPED' ? 'COMMERCIAL_KNOWN' : 'UNVERIFIED',
                    ruleOrigin: 'CUSTOM_OVERRIDE',
                    style: rule.style,
                    visibleLayerCount: usage.visibleLayerCount,
                    hiddenLayerCount: usage.hiddenLayerCount,
                    emptyPlaceholderLayerCount: emptyCount,
                    smartObjectNestedCount: nestedCount,
                    totalLayerCount,
                    recommendedFallback: buildFallbackRecommendation(rule.primaryFallback, rule.secondaryFallback, inferredWeight, rule.recommendedWeight, rule.keepWeight),
                    widthChangeRisk: rule.widthChangeRisk,
                    metricBasis: 'HEURISTIC_UNMEASURED_PENDING_FONTKIT',
                    widthChangeNotice: rule.widthChangeNotice,
                    requiresHumanConfirm: true,
                    allowSilentReplacement: false,
                    matchedRuleId: rule.ruleId,
                };
            }
        }
    }
    // 2) 唯一权威免审通道：受控内置 4 套免费商用开源字体的严格大小写精确 PostScript Face 白名单（R3-009）
    const bundledFace = BUNDLED_EXACT_FACE_INDEX.get(cleaned);
    if (bundledFace) {
        return {
            postscriptName: cleaned,
            displayName: `${bundledFace.name}（内置精确 Face · 注册白名单）`,
            copyrightOwner: `${bundledFace.license} (Bundled Registry)`,
            status: 'FREE_OPEN_SOURCE',
            identity: 'EXACT_FACE',
            availability: 'BUNDLED',
            fontFileVerifiedOnDisk: false,
            licenseEvidence: 'VERIFIED_BUNDLED',
            ruleOrigin: 'V2_2_1_AUTHORITATIVE',
            style: bundledFace.id === 'SourceHanSerifSC'
                ? 'SERIF'
                : bundledFace.id === 'ZCOOLXiaoWei'
                    ? 'DISPLAY'
                    : bundledFace.id === 'AlibabaPuHuiTi3'
                        ? 'SANS_MODERN'
                        : 'SANS_NEUTRAL',
            visibleLayerCount: usage.visibleLayerCount,
            hiddenLayerCount: usage.hiddenLayerCount,
            emptyPlaceholderLayerCount: emptyCount,
            smartObjectNestedCount: nestedCount,
            totalLayerCount,
            recommendedFallback: null,
            widthChangeRisk: 'LOW',
            metricBasis: 'HEURISTIC_UNMEASURED_PENDING_FONTKIT',
            widthChangeNotice: '命中 v2.2.1 受控内置开源字体精确 Face 注册表（当前仅作名称白名单裁决，尚未核验磁盘字库文件安装与 fontkit 逐码点覆盖）。',
            requiresHumanConfirm: false,
            allowSilentReplacement: false,
            matchedRuleId: `BUNDLED_EXACT_${bundledFace.id}`,
        };
    }
    // 3) 商用字体映射规则（仅产出需人工签核建议，永不免审）
    const inferredWeight = inferWeightFromPostscriptName(cleaned);
    for (const rule of BUILTIN_FONT_MAPPING_RULES) {
        if (ruleMatchesFont(rule, cleaned)) {
            const fallback = buildFallbackRecommendation(rule.primaryFallback, rule.secondaryFallback, inferredWeight, rule.recommendedWeight, rule.keepWeight);
            const weightMismatchNote = !fallback.weightAvailable
                ? `【字重回落提醒：源字重 ${fallback.sourceWeight ?? '未知'} 在目标内置字体中不存在，已就近回落至 ${fallback.targetWeight}】`
                : '';
            return {
                postscriptName: cleaned,
                displayName: rule.displayName,
                copyrightOwner: rule.copyrightOwner,
                status: 'LICENSE_REQUIRED_MAPPED',
                identity: rule.matchType === 'EXACT' ? 'ALIAS' : 'FAMILY_HINT',
                availability: 'MISSING',
                fontFileVerifiedOnDisk: false,
                licenseEvidence: 'COMMERCIAL_KNOWN',
                ruleOrigin: rule.origin ?? 'P02_CORPUS_EXTENSION',
                style: rule.style,
                visibleLayerCount: usage.visibleLayerCount,
                hiddenLayerCount: usage.hiddenLayerCount,
                emptyPlaceholderLayerCount: emptyCount,
                smartObjectNestedCount: nestedCount,
                totalLayerCount,
                recommendedFallback: fallback,
                widthChangeRisk: rule.widthChangeRisk,
                metricBasis: 'HEURISTIC_UNMEASURED_PENDING_FONTKIT',
                widthChangeNotice: `${weightMismatchNote}${rule.widthChangeNotice}`,
                requiresHumanConfirm: true,
                allowSilentReplacement: false,
                matchedRuleId: rule.ruleId,
            };
        }
    }
    // 4) 未命中任何受控规则：严禁静默判为安全或免费开源！
    const fallback = buildFallbackRecommendation('SourceHanSansSC', 'AlibabaPuHuiTi3', inferredWeight, null, false);
    return {
        postscriptName: cleaned || '(EMPTY_FONT_NAME)',
        displayName: `${cleaned || '(空字体名)'}（未收录字体，版权与可用性未知）`,
        copyrightOwner: 'UNKNOWN_REVIEW_REQUIRED',
        status: 'UNMAPPED_REVIEW_REQUIRED',
        identity: 'UNKNOWN',
        availability: 'MISSING',
        fontFileVerifiedOnDisk: false,
        licenseEvidence: 'UNVERIFIED',
        ruleOrigin: 'UNMATCHED',
        style: 'UNKNOWN',
        visibleLayerCount: usage.visibleLayerCount,
        hiddenLayerCount: usage.hiddenLayerCount,
        emptyPlaceholderLayerCount: emptyCount,
        smartObjectNestedCount: nestedCount,
        totalLayerCount,
        recommendedFallback: fallback,
        widthChangeRisk: 'HIGH',
        metricBasis: 'HEURISTIC_UNMEASURED_PENDING_FONTKIT',
        widthChangeNotice: '未命中受控内置开源字体精确 Face 或已知商用映射规则，严禁静默判为安全或自动替字！必须人工核验版权归属、上传授权字库或签核开源替代对比预览。',
        requiresHumanConfirm: true,
        allowSilentReplacement: false,
        matchedRuleId: 'DEFAULT_UNMATCHED',
    };
}
export function buildFontAuditReport(usageByFont, customRules, extras) {
    const safeCustomRules = customRules !== undefined ? validateAndSnapshotCustomFontRules(customRules) : undefined;
    const entries = [];
    for (const [fontName, usage] of usageByFont.entries()) {
        entries.push(resolveFontPolicy(fontName, usage, safeCustomRules));
    }
    const statusOrder = {
        UNMAPPED_REVIEW_REQUIRED: 0,
        LICENSE_REQUIRED_MAPPED: 1,
        FREE_OPEN_SOURCE: 2,
    };
    entries.sort((a, b) => {
        const sDiff = statusOrder[a.status] - statusOrder[b.status];
        if (sDiff !== 0)
            return sDiff;
        if (b.visibleLayerCount !== a.visibleLayerCount)
            return b.visibleLayerCount - a.visibleLayerCount;
        if (b.totalLayerCount !== a.totalLayerCount)
            return b.totalLayerCount - a.totalLayerCount;
        return a.postscriptName.localeCompare(b.postscriptName);
    });
    let licenseRequiredMappedCount = 0;
    let freeOpenSourceCount = 0;
    let unmappedReviewRequiredCount = 0;
    const requiredVisibleFonts = [];
    const hiddenDormantFonts = [];
    const emptyPlaceholderFonts = [];
    let visibleRequiresConfirmFromEntries = false;
    for (const e of entries) {
        if (e.status === 'LICENSE_REQUIRED_MAPPED')
            licenseRequiredMappedCount += 1;
        else if (e.status === 'FREE_OPEN_SOURCE')
            freeOpenSourceCount += 1;
        else
            unmappedReviewRequiredCount += 1;
        if (e.visibleLayerCount > 0 || e.smartObjectNestedCount > 0) {
            requiredVisibleFonts.push(e.postscriptName);
            if (e.requiresHumanConfirm)
                visibleRequiresConfirmFromEntries = true;
        }
        else {
            if (e.hiddenLayerCount > 0)
                hiddenDormantFonts.push(e.postscriptName);
            if (e.emptyPlaceholderLayerCount > 0)
                emptyPlaceholderFonts.push(e.postscriptName);
        }
    }
    const unresolvedFontReferences = [...(extras?.unresolvedFontReferences ?? [])];
    const missingFontLayerIds = [...new Set(extras?.missingFontLayerIds ?? [])];
    const substitutedTextLayerIds = [...new Set(extras?.substitutedTextLayerIds ?? [])];
    // 严格按缺失字体区间数计数，不将 substitutesUsed 混入 missingFontRunCount（R2-022）
    const missingFontRunCount = unresolvedFontReferences
        .filter((r) => r.visible && r.reason === 'MISSING_FONT_NAME')
        .reduce((acc, r) => acc + Math.max(1, r.runCount), 0);
    const visibleRequiresHumanConfirm = visibleRequiresConfirmFromEntries || missingFontRunCount > 0 || substitutedTextLayerIds.length > 0;
    const requiresHumanConfirm = visibleRequiresHumanConfirm ||
        licenseRequiredMappedCount > 0 ||
        unmappedReviewRequiredCount > 0 ||
        unresolvedFontReferences.length > 0;
    return {
        policySchemaVersion: FONT_POLICY_SCHEMA_VERSION,
        allowSilentReplacement: false,
        totalFonts: entries.length,
        visibleFontsCount: requiredVisibleFonts.length,
        licenseRequiredMappedCount,
        freeOpenSourceCount,
        unmappedReviewRequiredCount,
        missingFontRunCount,
        visibleRequiresHumanConfirm,
        requiresHumanConfirm,
        requiredVisibleFonts,
        hiddenDormantFonts,
        emptyPlaceholderFonts,
        unresolvedFontReferences,
        missingFontLayerIds,
        substitutedTextLayerIds,
        entries,
    };
}
//# sourceMappingURL=font-policy.js.map