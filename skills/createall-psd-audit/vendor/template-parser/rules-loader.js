import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const VALID_EFFECT_KEYS = new Set([
    'dropShadow',
    'innerShadow',
    'outerGlow',
    'innerGlow',
    'bevel',
    'solidFill',
    'satin',
    'stroke',
    'gradientOverlay',
    'patternOverlay',
]);
const VALID_BUNDLED_FONT_IDS = [
    'SourceHanSansSC',
    'SourceHanSerifSC',
    'AlibabaPuHuiTi3',
    'ZCOOLXiaoWei',
];
const VALID_FONT_STYLES = new Set([
    'SANS_MODERN',
    'SANS_NEUTRAL',
    'SERIF',
    'DISPLAY',
    'MONOSPACE',
    'UNKNOWN',
]);
const VALID_WIDTH_RISKS = new Set(['LOW', 'MEDIUM', 'HIGH']);
const VALID_RULE_ORIGINS = new Set([
    'V2_2_1_AUTHORITATIVE',
    'P02_CORPUS_EXTENSION',
    'CUSTOM_OVERRIDE',
]);
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const RULES_DIR = path.resolve(MODULE_DIR, '..', 'rules');
export function getTemplateParserRulesDir() {
    return RULES_DIR;
}
function asRecord(val, ctx) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
        throw new Error(`RULES_LOAD_ERROR(${ctx}): expected JSON object`);
    }
    return val;
}
function asNonEmptyString(val, ctx) {
    if (typeof val !== 'string' || val.trim().length === 0) {
        throw new Error(`RULES_LOAD_ERROR(${ctx}): expected non-empty string`);
    }
    return val;
}
function asString(val, ctx) {
    if (typeof val !== 'string') {
        throw new Error(`RULES_LOAD_ERROR(${ctx}): expected string`);
    }
    return val;
}
function asPositiveInt(val, ctx) {
    if (typeof val !== 'number' || !Number.isSafeInteger(val) || val <= 0) {
        throw new Error(`RULES_LOAD_ERROR(${ctx}): expected positive safe integer`);
    }
    return val;
}
function asBoolean(val, ctx) {
    if (typeof val !== 'boolean') {
        throw new Error(`RULES_LOAD_ERROR(${ctx}): expected boolean`);
    }
    return val;
}
function asStringArray(val, ctx) {
    if (!Array.isArray(val)) {
        throw new Error(`RULES_LOAD_ERROR(${ctx}): expected string array`);
    }
    const out = [];
    for (let i = 0; i < val.length; i += 1) {
        out.push(asNonEmptyString(val[i], `${ctx}[${i}]`));
    }
    return Object.freeze(out);
}
function asPositiveNumberArray(val, ctx) {
    if (!Array.isArray(val) || val.length === 0) {
        throw new Error(`RULES_LOAD_ERROR(${ctx}): expected non-empty number array`);
    }
    const out = [];
    for (let i = 0; i < val.length; i += 1) {
        const item = val[i];
        if (typeof item !== 'number' || !Number.isFinite(item) || item <= 0) {
            throw new Error(`RULES_LOAD_ERROR(${ctx}[${i}]): expected positive finite number`);
        }
        out.push(item);
    }
    return Object.freeze(out);
}
function compileRegexSpec(val, ctx) {
    const rec = asRecord(val, ctx);
    const pattern = asNonEmptyString(rec['pattern'], `${ctx}.pattern`);
    const flags = asString(rec['flags'] ?? '', `${ctx}.flags`);
    return new RegExp(pattern, flags);
}
function compileLabeledPatterns(val, ctx) {
    if (!Array.isArray(val)) {
        throw new Error(`RULES_LOAD_ERROR(${ctx}): expected pattern array`);
    }
    const out = [];
    for (let i = 0; i < val.length; i += 1) {
        const item = asRecord(val[i], `${ctx}[${i}]`);
        const label = asNonEmptyString(item['label'], `${ctx}[${i}].label`);
        const pattern = asNonEmptyString(item['pattern'], `${ctx}[${i}].pattern`);
        const flags = asString(item['flags'] ?? '', `${ctx}[${i}].flags`);
        out.push(Object.freeze({ label, regex: new RegExp(pattern, flags) }));
    }
    return Object.freeze(out);
}
// 只记录启动时实际解析的字节，避免计算指纹时再次读盘而跨越规则版本。
let startupRules = new Map();
function readRuleJson(fileName) {
    const filePath = path.join(RULES_DIR, fileName);
    if (!fs.existsSync(filePath)) {
        throw new Error(`RULES_LOAD_ERROR: missing rule file ${filePath}`);
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    startupRules?.set(fileName, raw);
    return asRecord(JSON.parse(raw), fileName);
}
function loadBucketRulesFromDisk() {
    const json = readRuleJson('bucket-rules.json');
    const rawEffectKeys = asStringArray(json['complexEffectKeys'], 'bucket-rules.complexEffectKeys');
    const effectKeySet = new Set();
    for (const key of rawEffectKeys) {
        if (!VALID_EFFECT_KEYS.has(key)) {
            throw new Error(`RULES_LOAD_ERROR(bucket-rules.complexEffectKeys): invalid effect key "${key}"`);
        }
        effectKeySet.add(key);
    }
    const patterns = asRecord(json['layerNamePatterns'], 'bucket-rules.layerNamePatterns');
    return Object.freeze({
        schemaVersion: asNonEmptyString(json['schemaVersion'], 'bucket-rules.schemaVersion'),
        updatedAt: asNonEmptyString(json['updatedAt'], 'bucket-rules.updatedAt'),
        defaultBucketCMinAreaPx: asPositiveInt(json['defaultBucketCMinAreaPx'], 'bucket-rules.defaultBucketCMinAreaPx'),
        defaultMaxLossItems: asPositiveInt(json['defaultMaxLossItems'], 'bucket-rules.defaultMaxLossItems'),
        sectionBandHeightPx: asPositiveInt(json['sectionBandHeightPx'], 'bucket-rules.sectionBandHeightPx'),
        complexEffectKeys: effectKeySet,
        suspiciousRasterTextNameRegex: compileRegexSpec(patterns['suspiciousRasterText'], 'bucket-rules.suspiciousRasterText'),
        sizeTableNameRegex: compileRegexSpec(patterns['sizeTable'], 'bucket-rules.sizeTable'),
        measurementDiagramRegex: compileRegexSpec(patterns['measurementDiagram'], 'bucket-rules.measurementDiagram'),
        artTextNameRegex: compileRegexSpec(patterns['artText'], 'bucket-rules.artText'),
        canvasBackgroundNameRegex: compileRegexSpec(patterns['canvasBackground'], 'bucket-rules.canvasBackground'),
    });
}
function loadFontRulesFromDisk() {
    const json = readRuleJson('font-rules.json');
    const schemaVersion = asNonEmptyString(json['schemaVersion'], 'font-rules.schemaVersion');
    const updatedAt = asNonEmptyString(json['updatedAt'], 'font-rules.updatedAt');
    const unmeasuredSuffix = asNonEmptyString(json['unmeasuredSuffix'], 'font-rules.unmeasuredSuffix');
    const rawBundled = asRecord(json['bundledOpenFonts'], 'font-rules.bundledOpenFonts');
    const bundledEntries = {};
    for (const fontId of VALID_BUNDLED_FONT_IDS) {
        const rec = asRecord(rawBundled[fontId], `font-rules.bundledOpenFonts.${fontId}`);
        const idField = asNonEmptyString(rec['id'], `font-rules.bundledOpenFonts.${fontId}.id`);
        if (idField !== fontId) {
            throw new Error(`RULES_LOAD_ERROR(font-rules.bundledOpenFonts.${fontId}): id mismatch "${idField}"`);
        }
        bundledEntries[fontId] = Object.freeze({
            id: fontId,
            name: asNonEmptyString(rec['name'], `font-rules.bundledOpenFonts.${fontId}.name`),
            license: asNonEmptyString(rec['license'], `font-rules.bundledOpenFonts.${fontId}.license`),
            weights: asPositiveNumberArray(rec['weights'], `font-rules.bundledOpenFonts.${fontId}.weights`),
            exactPostscriptFaces: asStringArray(rec['exactPostscriptFaces'], `font-rules.bundledOpenFonts.${fontId}.exactPostscriptFaces`),
            dir: asNonEmptyString(rec['dir'], `font-rules.bundledOpenFonts.${fontId}.dir`),
        });
    }
    const bundledOpenFonts = Object.freeze(bundledEntries);
    const rawRules = json['builtinFontMappingRules'];
    if (!Array.isArray(rawRules)) {
        throw new Error('RULES_LOAD_ERROR(font-rules.builtinFontMappingRules): expected array');
    }
    const builtinRules = [];
    for (let i = 0; i < rawRules.length; i += 1) {
        const rec = asRecord(rawRules[i], `font-rules.builtinFontMappingRules[${i}]`);
        const ruleId = asNonEmptyString(rec['ruleId'], `font-rules.builtinFontMappingRules[${i}].ruleId`);
        const originRaw = asNonEmptyString(rec['origin'], `font-rules.builtinFontMappingRules[${i}].origin`);
        if (!VALID_RULE_ORIGINS.has(originRaw)) {
            throw new Error(`RULES_LOAD_ERROR(${ruleId}): invalid origin "${originRaw}"`);
        }
        const matchType = asNonEmptyString(rec['matchType'], `${ruleId}.matchType`);
        if (matchType !== 'EXACT' && matchType !== 'PREFIX') {
            throw new Error(`RULES_LOAD_ERROR(${ruleId}): invalid matchType "${matchType}"`);
        }
        const status = asNonEmptyString(rec['status'], `${ruleId}.status`);
        if (status !== 'LICENSE_REQUIRED_MAPPED' && status !== 'UNMAPPED_REVIEW_REQUIRED') {
            throw new Error(`RULES_LOAD_ERROR(${ruleId}): builtin mapping rule cannot set status "${status}"`);
        }
        const style = asNonEmptyString(rec['style'], `${ruleId}.style`);
        if (!VALID_FONT_STYLES.has(style)) {
            throw new Error(`RULES_LOAD_ERROR(${ruleId}): invalid style "${style}"`);
        }
        const primaryFallback = asNonEmptyString(rec['primaryFallback'], `${ruleId}.primaryFallback`);
        if (!Object.hasOwn(bundledOpenFonts, primaryFallback)) {
            throw new Error(`RULES_LOAD_ERROR(${ruleId}): unknown primaryFallback "${primaryFallback}"`);
        }
        const secondaryRaw = rec['secondaryFallback'];
        let secondaryFallback = null;
        if (secondaryRaw !== null && secondaryRaw !== undefined) {
            const secStr = asNonEmptyString(secondaryRaw, `${ruleId}.secondaryFallback`);
            if (!Object.hasOwn(bundledOpenFonts, secStr)) {
                throw new Error(`RULES_LOAD_ERROR(${ruleId}): unknown secondaryFallback "${secStr}"`);
            }
            secondaryFallback = secStr;
        }
        const widthChangeRisk = asNonEmptyString(rec['widthChangeRisk'], `${ruleId}.widthChangeRisk`);
        if (!VALID_WIDTH_RISKS.has(widthChangeRisk)) {
            throw new Error(`RULES_LOAD_ERROR(${ruleId}): invalid widthChangeRisk "${widthChangeRisk}"`);
        }
        const baseNotice = asNonEmptyString(rec['widthChangeNotice'], `${ruleId}.widthChangeNotice`);
        const fullNotice = baseNotice.endsWith(unmeasuredSuffix) ? baseNotice : `${baseNotice}${unmeasuredSuffix}`;
        builtinRules.push(Object.freeze({
            ruleId,
            origin: originRaw,
            matchType,
            patterns: asStringArray(rec['patterns'], `${ruleId}.patterns`),
            displayName: asNonEmptyString(rec['displayName'], `${ruleId}.displayName`),
            copyrightOwner: asNonEmptyString(rec['copyrightOwner'], `${ruleId}.copyrightOwner`),
            status,
            style: style,
            primaryFallback: primaryFallback,
            secondaryFallback,
            recommendedWeight: asPositiveInt(rec['recommendedWeight'], `${ruleId}.recommendedWeight`),
            keepWeight: asBoolean(rec['keepWeight'], `${ruleId}.keepWeight`),
            widthChangeRisk: widthChangeRisk,
            widthChangeNotice: fullNotice,
        }));
    }
    return Object.freeze({
        schemaVersion,
        updatedAt,
        unmeasuredSuffix,
        bundledOpenFonts,
        builtinFontMappingRules: Object.freeze(builtinRules),
    });
}
function loadFakeTextRulesFromDisk() {
    const json = readRuleJson('fake-text-keywords.json');
    return Object.freeze({
        schemaVersion: asNonEmptyString(json['schemaVersion'], 'fake-text-keywords.schemaVersion'),
        updatedAt: asNonEmptyString(json['updatedAt'], 'fake-text-keywords.updatedAt'),
        oldPromotionPatterns: compileLabeledPatterns(json['oldPromotionPatterns'], 'fake-text-keywords.oldPromotionPatterns'),
        priceSymbolPatterns: compileLabeledPatterns(json['priceSymbolPatterns'], 'fake-text-keywords.priceSymbolPatterns'),
        specOrSizePatterns: compileLabeledPatterns(json['specOrSizePatterns'], 'fake-text-keywords.specOrSizePatterns'),
        standaloneFabricCharRegex: compileRegexSpec(json['standaloneFabricCharPattern'], 'fake-text-keywords.standaloneFabricCharPattern'),
        standaloneSizeCodeRegex: compileRegexSpec(json['standaloneSizeCodePattern'], 'fake-text-keywords.standaloneSizeCodePattern'),
    });
}
function loadVisionAuditPolicyFromDisk() {
    const json = readRuleJson('vision-audit-policy.json');
    const gw = asRecord(json['gatewayDefaults'], 'vision-audit-policy.gatewayDefaults');
    const se = asRecord(json['sliceExtraction'], 'vision-audit-policy.sliceExtraction');
    return Object.freeze({
        schemaVersion: asNonEmptyString(json['schemaVersion'], 'vision-audit-policy.schemaVersion'),
        policyId: asNonEmptyString(json['policyId'], 'vision-audit-policy.policyId'),
        updatedAt: asNonEmptyString(json['updatedAt'], 'vision-audit-policy.updatedAt'),
        coordinateSpace: asNonEmptyString(json['coordinateSpace'], 'vision-audit-policy.coordinateSpace'),
        gatewayDefaults: Object.freeze({
            taskType: asNonEmptyString(gw['taskType'], 'vision-audit-policy.gatewayDefaults.taskType'),
            fallbackTaskType: asNonEmptyString(gw['fallbackTaskType'], 'vision-audit-policy.gatewayDefaults.fallbackTaskType'),
            preferredModelAlias: asNonEmptyString(gw['preferredModelAlias'], 'vision-audit-policy.gatewayDefaults.preferredModelAlias'),
            avoidModelAliases: asStringArray(gw['avoidModelAliases'], 'vision-audit-policy.gatewayDefaults.avoidModelAliases'),
            maxTokens: asPositiveInt(gw['maxTokens'], 'vision-audit-policy.gatewayDefaults.maxTokens'),
            imageDetail: asNonEmptyString(gw['imageDetail'], 'vision-audit-policy.gatewayDefaults.imageDetail'),
            responseFormat: asNonEmptyString(gw['responseFormat'], 'vision-audit-policy.gatewayDefaults.responseFormat'),
            concurrency: asPositiveInt(gw['concurrency'], 'vision-audit-policy.gatewayDefaults.concurrency'),
        }),
        sliceExtraction: Object.freeze({
            defaultMaxSlices: asPositiveInt(se['defaultMaxSlices'], 'vision-audit-policy.sliceExtraction.defaultMaxSlices'),
            minWidthPx: asPositiveInt(se['minWidthPx'], 'vision-audit-policy.sliceExtraction.minWidthPx'),
            minHeightPx: asPositiveInt(se['minHeightPx'], 'vision-audit-policy.sliceExtraction.minHeightPx'),
            preferPureRasterFirst: asBoolean(se['preferPureRasterFirst'], 'vision-audit-policy.sliceExtraction.preferPureRasterFirst'),
            cropSourcePreference: asNonEmptyString(se['cropSourcePreference'], 'vision-audit-policy.sliceExtraction.cropSourcePreference'),
            maxSliceLongEdgePx: asPositiveInt(se['maxSliceLongEdgePx'], 'vision-audit-policy.sliceExtraction.maxSliceLongEdgePx'),
            maxSlicePixels: asPositiveInt(se['maxSlicePixels'], 'vision-audit-policy.sliceExtraction.maxSlicePixels'),
            maxCompositePreviewPixels: asPositiveInt(se['maxCompositePreviewPixels'], 'vision-audit-policy.sliceExtraction.maxCompositePreviewPixels'),
            maxCompositePreviewLongEdgePx: asPositiveInt(se['maxCompositePreviewLongEdgePx'], 'vision-audit-policy.sliceExtraction.maxCompositePreviewLongEdgePx'),
        }),
        businessRoles: asStringArray(json['businessRoles'], 'vision-audit-policy.businessRoles'),
        recommendedActions: asStringArray(json['recommendedActions'], 'vision-audit-policy.recommendedActions'),
        harnessOcrSystemPromptLines: asStringArray(json['harnessOcrSystemPromptLines'], 'vision-audit-policy.harnessOcrSystemPromptLines'),
        systemPromptLines: asStringArray(json['systemPromptLines'], 'vision-audit-policy.systemPromptLines'),
        userPromptTemplate: asNonEmptyString(json['userPromptTemplate'], 'vision-audit-policy.userPromptTemplate'),
    });
}
export const LOADED_BUCKET_RULES = loadBucketRulesFromDisk();
export const LOADED_FONT_RULES = loadFontRulesFromDisk();
export const LOADED_FAKE_TEXT_RULES = loadFakeTextRulesFromDisk();
export const LOADED_VISION_AUDIT_POLICY = loadVisionAuditPolicyFromDisk();
function requireRule(ok, ctx) {
    if (!ok)
        throw new Error(`RULES_LOAD_ERROR(${ctx}): invalid semantic rule`);
}
function semanticHeader(json) {
    const updatedAt = asNonEmptyString(json.updatedAt, 'updatedAt');
    requireRule(json.schemaVersion === '2.4.0' && /^\d{4}-\d{2}-\d{2}$/.test(updatedAt)
        && Number.isFinite(Date.parse(updatedAt)) && new Date(updatedAt).toISOString().startsWith(updatedAt), 'version/date');
    return { schemaVersion: json.schemaVersion, updatedAt };
}
function pattern(value, key) {
    const re = new RegExp(asNonEmptyString(value, key), 'iu');
    requireRule(!re.test(''), key);
    return Object.freeze(re);
}
const integer = asPositiveInt;
function widths(value, key) {
    requireRule(typeof value === 'number' && Number.isFinite(value) && value > 0, key);
    return value;
}
function patterns(value, key) {
    const list = asStringArray(value, key);
    requireRule(list.length > 0, key);
    return Object.freeze(list.map(s => pattern(s, key)));
}
function ratio(value, key) {
    requireRule(typeof value === 'number' && value > 0 && value <= 1, key);
    return value;
}
function parseDuty(value, isolation) {
    const row = asRecord(value, 'module');
    const code = asNonEmptyString(row.code, 'code');
    requireRule(isolation ? code === 'X' : /^M(?:0[1-9]|1\d)$/.test(code), code);
    return Object.freeze({
        code: code,
        name: asNonEmptyString(row.name, code),
        description: asNonEmptyString(row.description, code),
        positionPrior: row.positionPrior === 0 ? 0 : ratio(row.positionPrior, code),
        textPattern: pattern(row.textPattern, code),
        groupPattern: pattern(row.groupPattern, code),
        exactGroupPattern: pattern('^(?:' + asNonEmptyString(row.groupPattern, code) + ')$', code),
        visualWeight: integer(row.visualWeight, code),
        structureWeight: integer(row.structureWeight, code),
    });
}
export function loadModuleRulesFromDisk() {
    const json = readRuleJson('module-rules.json');
    requireRule(Array.isArray(json.modules) && json.modules.length === 19, 'modules');
    const modules = Object.freeze(json.modules.map((row) => parseDuty(row, false)));
    requireRule(new Set(modules.map(row => row.code)).size === 19, 'duplicate module');
    const categoryGuardRaw = asRecord(json.categoryGuard, 'categoryGuard');
    const categoryGuard = Object.freeze({
        apparelPattern: pattern(categoryGuardRaw['apparelPattern'], 'apparelPattern'),
        minConflictSources: integer(categoryGuardRaw['minConflictSources'], 'minConflictSources'),
        minDistinctTerms: integer(categoryGuardRaw['minDistinctTerms'], 'minDistinctTerms'),
        conflictToApparelRatio: integer(categoryGuardRaw['conflictToApparelRatio'], 'conflictToApparelRatio'),
    });
    const sharedComponentsRaw = asRecord(json.sharedComponents, 'sharedComponents');
    const sharedComponents = Object.freeze({
        navMinTerms: integer(sharedComponentsRaw['navMinTerms'], 'navMinTerms'),
        navMinRows: integer(sharedComponentsRaw['navMinRows'], 'navMinRows'),
        rowTolerancePx: integer(sharedComponentsRaw['rowTolerancePx'], 'rowTolerancePx'),
        dividerMinWidthRatio: ratio(sharedComponentsRaw['dividerMinWidthRatio'], 'dividerMinWidthRatio'),
        dividerMaxHeightRatio: ratio(sharedComponentsRaw['dividerMaxHeightRatio'], 'dividerMaxHeightRatio'),
        backdropMinHeightWidths: integer(sharedComponentsRaw['backdropMinHeightWidths'], 'backdropMinHeightWidths'),
        backdropPattern: pattern(sharedComponentsRaw['backdropPattern'], 'backdropPattern'),
        longBackdropMinWidthRatio: ratio(sharedComponentsRaw.longBackdropMinWidthRatio, 'longBackdropMinWidthRatio'),
        longBackdropMinHeightWidths: widths(sharedComponentsRaw.longBackdropMinHeightWidths, 'longBackdropMinHeightWidths'),
        longBackdropMinCanvasRatio: ratio(sharedComponentsRaw.longBackdropMinCanvasRatio, 'longBackdropMinCanvasRatio'),
        coveredBackdropMinHeightWidths: widths(sharedComponentsRaw.coveredBackdropMinHeightWidths, 'coveredBackdropMinHeightWidths'),
        backdropMinTexts: integer(sharedComponentsRaw.backdropMinTexts, 'backdropMinTexts'),
        backdropMinForegroundPositions: integer(sharedComponentsRaw.backdropMinForegroundPositions, 'backdropMinForegroundPositions'),
    });
    const visualRaw = asRecord(json.visual, 'visual');
    const visual = Object.freeze({
        sampleColumns: integer(visualRaw['sampleColumns'], 'sampleColumns'),
        trimEdgeColumns: integer(visualRaw['trimEdgeColumns'], 'trimEdgeColumns'),
        flatChannelRangeMax: integer(visualRaw['flatChannelRangeMax'], 'flatChannelRangeMax'),
        minFlatBandHeightRatio: ratio(visualRaw['minFlatBandHeightRatio'], 'minFlatBandHeightRatio'),
        minFlatBandHeightPx: integer(visualRaw['minFlatBandHeightPx'], 'minFlatBandHeightPx'),
        jumpColumnRatioMin: ratio(visualRaw['jumpColumnRatioMin'], 'jumpColumnRatioMin'),
        jumpChannelDiffMin: integer(visualRaw['jumpChannelDiffMin'], 'jumpChannelDiffMin'),
        dedupeDistanceWidthRatio: ratio(visualRaw['dedupeDistanceWidthRatio'], 'dedupeDistanceWidthRatio'),
    });
    const dagRaw = asRecord(json.dag, 'dag');
    requireRule(dagRaw.hardConflicts === 0, 'hardConflicts');
    const dag = Object.freeze({
        hardConflicts: dagRaw.hardConflicts,
        topicWeight: integer(dagRaw['topicWeight'], 'topicWeight'),
        associationPenalty: integer(dagRaw['associationPenalty'], 'associationPenalty'),
        orphanPenalty: integer(dagRaw['orphanPenalty'], 'orphanPenalty'),
        whitespaceWeight: integer(dagRaw['whitespaceWeight'], 'whitespaceWeight'),
        anchorWindowWidthRatio: ratio(dagRaw['anchorWindowWidthRatio'], 'anchorWindowWidthRatio'),
        minPhotoWidthRatio: ratio(dagRaw['minPhotoWidthRatio'], 'minPhotoWidthRatio'),
        minPhotoHeightRatio: ratio(dagRaw['minPhotoHeightRatio'], 'minPhotoHeightRatio'),
        mainPhotoWidthRatio: ratio(dagRaw['mainPhotoWidthRatio'], 'mainPhotoWidthRatio'),
        headingMaxLength: integer(dagRaw['headingMaxLength'], 'headingMaxLength'),
        subSliceThresholdPx: integer(dagRaw['subSliceThresholdPx'], 'subSliceThresholdPx'),
        repeatAnchorMinWidths: widths(dagRaw.repeatAnchorMinWidths, 'repeatAnchorMinWidths'),
        repeatCutMinWidths: widths(dagRaw.repeatCutMinWidths, 'repeatCutMinWidths'),
    });
    const structureRaw = asRecord(json.structure, 'structure');
    const structure = Object.freeze({
        cardMaxWidthRatio: ratio(structureRaw['cardMaxWidthRatio'], 'cardMaxWidthRatio'),
        terminalPairMinTopRatio: ratio(structureRaw['terminalPairMinTopRatio'], 'terminalPairMinTopRatio'),
        terminalPairMinWidthRatio: ratio(structureRaw['terminalPairMinWidthRatio'], 'terminalPairMinWidthRatio'),
        terminalPairMaxWidthRatio: ratio(structureRaw['terminalPairMaxWidthRatio'], 'terminalPairMaxWidthRatio'),
        repeatGalleryMin: integer(structureRaw['repeatGalleryMin'], 'repeatGalleryMin'),
        tableGapRatio: ratio(structureRaw['tableGapRatio'], 'tableGapRatio'),
        headingPattern: pattern(structureRaw['headingPattern'], 'headingPattern'),
        chapterPrefixPattern: pattern(structureRaw.chapterPrefixPattern, 'chapterPrefixPattern'),
        chapterNumberPattern: pattern(structureRaw.chapterNumberPattern, 'chapterNumberPattern'),
        materialLabelPattern: pattern(structureRaw.materialLabelPattern, 'materialLabelPattern'),
        materialHeadingMinSizeRatio: ratio(structureRaw.materialHeadingMinSizeRatio, 'materialHeadingMinSizeRatio'),
        cardCaptionPattern: pattern(structureRaw.cardCaptionPattern, 'cardCaptionPattern'),
        protectedPattern: pattern(structureRaw['protectedPattern'], 'protectedPattern'),
        colorRingMinItems: integer(structureRaw.colorRingMinItems, 'colorRingMinItems'),
        ringRadiusRatio: ratio(structureRaw.ringRadiusRatio, 'ringRadiusRatio'),
        scenePattern: pattern(structureRaw.scenePattern, 'scenePattern'),
        sceneMinItems: integer(structureRaw.sceneMinItems, 'sceneMinItems'),
        calloutPattern: pattern(structureRaw.calloutPattern, 'calloutPattern'),
        calloutMinItems: integer(structureRaw.calloutMinItems, 'calloutMinItems'),
        calloutBandWidths: integer(structureRaw.calloutBandWidths, 'calloutBandWidths'),
        shortLabelMaxLength: integer(structureRaw.shortLabelMaxLength, 'shortLabelMaxLength'),
        detailCaptionPattern: pattern(structureRaw.detailCaptionPattern, 'detailCaptionPattern'),
        clusterWindowWidths: widths(structureRaw.clusterWindowWidths, 'clusterWindowWidths'),
        standardGroupConfidence: ratio(structureRaw.standardGroupConfidence, 'standardGroupConfidence'),
        lowConfidenceThreshold: ratio(structureRaw.lowConfidenceThreshold, 'lowConfidenceThreshold'),
        sizeTermPattern: pattern(structureRaw.sizeTermPattern, 'sizeTermPattern'),
        sizeMinTerms: integer(structureRaw.sizeMinTerms, 'sizeMinTerms'),
        fittingPatterns: patterns(structureRaw.fittingPatterns, 'fittingPatterns'),
        scaleTermPattern: pattern(structureRaw.scaleTermPattern, 'scaleTermPattern'),
        scalePatterns: patterns(structureRaw.scalePatterns, 'scalePatterns'),
        scaleMinGroups: integer(structureRaw.scaleMinGroups, 'scaleMinGroups'),
        parameterPairPattern: pattern(structureRaw.parameterPairPattern, 'parameterPairPattern'),
        detailPartPattern: pattern(structureRaw.detailPartPattern, 'detailPartPattern'),
        colorMinItems: integer(structureRaw.colorMinItems, 'colorMinItems'),
        thumbnailMinItems: integer(structureRaw.thumbnailMinItems, 'thumbnailMinItems'),
        thumbnailMinSimilarity: ratio(structureRaw.thumbnailMinSimilarity, 'thumbnailMinSimilarity'),
    });
    requireRule(visual.trimEdgeColumns * 2 < visual.sampleColumns && visual.flatChannelRangeMax <= 255
        && visual.jumpChannelDiffMin <= 255 && dag.hardConflicts === 0 && sharedComponents.navMinTerms >= 3
        && structure.terminalPairMaxWidthRatio > structure.terminalPairMinWidthRatio
        && dag.repeatCutMinWidths >= dag.repeatAnchorMinWidths
        && structure.standardGroupConfidence >= structure.lowConfidenceThreshold
        && structure.scaleMinGroups <= structure.scalePatterns.length, 'segmentation bounds');
    return Object.freeze({
        ...semanticHeader(json), modules, isolation: parseDuty(json.isolation, true),
        categoryGuard, sharedComponents, visual, dag, structure
    });
}
function subtype(value) {
    const code = asNonEmptyString(value, 'subtype');
    requireRule(/^(?:E(?:0[1-9]|1[0-8])|F(?:0[1-9]|10)|D(?:0[1-9]|1[0-3]))$/.test(code), code);
    return code;
}
function parseSubtype(value) {
    const row = asRecord(value, 'subtype');
    const code = subtype(row.code);
    const category = code.startsWith('E') ? 'EDITABLE' : code.startsWith('F') ? 'FIXED' : 'DELETABLE';
    requireRule(row.class === category && row.reversible === (category === 'DELETABLE'), code);
    return Object.freeze({
        code, class: category, name: asNonEmptyString(row.name, code),
        group: asNonEmptyString(row.group, code), constraint: asNonEmptyString(row.constraint, code),
        pattern: pattern(row.pattern, code), reversible: asBoolean(row.reversible, code)
    });
}
function keysMatch(row, keys, label) {
    requireRule(Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key)), label);
}
function scenario(value, external) {
    const row = asRecord(value, 'scenario');
    const codes = ['M15', 'M16', 'M17', 'watermark', 'disclaimer', 'M19', 'optionalEvidence'].map(k => subtype(row[k]));
    requireRule(codes.join() === (external ? 'E09,E09,D05,D04,F01,E10,D08' : 'F10,F10,F10,F10,F10,E10,D08'), 'scenario');
    const M18 = Object.freeze(asStringArray(row.M18, 'M18').map(subtype));
    const conflicts = Object.freeze(asStringArray(row.conflicts, 'conflicts').map(subtype));
    requireRule(M18.join() === 'D01,D02,D03' && conflicts.join() === 'D01,D02,D03,D04,D09', 'overrides');
    return Object.freeze({
        M15: codes[0], M16: codes[1], M17: codes[2], watermark: codes[3],
        disclaimer: codes[4], M19: codes[5], optionalEvidence: codes[6], M18, conflicts
    });
}
export function loadSemanticTaxonomyRulesFromDisk() {
    const json = readRuleJson('semantic-taxonomy-rules.json');
    requireRule(Array.isArray(json.subtypes) && json.subtypes.length === 41, 'subtypes');
    const subtypes = Object.freeze(json.subtypes.map(parseSubtype));
    requireRule(new Set(subtypes.map(row => row.code)).size === 41, 'duplicate subtype');
    const defaults = asRecord(json.scenarioDefaults, 'scenarioDefaults');
    const photoRules = asRecord(json.photoDefaults, 'photoDefaults');
    keysMatch(photoRules, LOADED_MODULE_RULES.modules.map(m => m.code)
        .filter(code => !['M15', 'M16', 'M17', 'M18'].includes(code)), 'photoDefaults');
    const photoDefaults = {};
    for (const [duty, value] of Object.entries(photoRules)) {
        const code = subtype(value);
        requireRule(code.startsWith('E') && (duty !== 'M19' || code === 'E10'), duty);
        photoDefaults[duty] = code;
    }
    const ext = asRecord(defaults.EXTERNAL_REF_LINK_OR_IMAGE, 'external');
    const options = asStringArray(ext.actionOptions, 'external options');
    requireRule(ext.reviewStatus === 'PENDING_CONFIRM' && options.join() === 'REPLACE_WITH_OWN,REMOVE', 'external confirmation');
    const scenarioDefaults = Object.freeze({
        BRAND_OWN_PSD: scenario(defaults.BRAND_OWN_PSD, false),
        EXTERNAL_REF_LINK_OR_IMAGE: Object.freeze({
            ...scenario(ext, true), reviewStatus: ext.reviewStatus,
            actionOptions: options
        }),
    });
    const triggers = asRecord(json.pendingConfirmTriggers, 'triggers');
    const reasons = ['CROSS_FIELD_FACT_CONFLICT',
        'OWNERSHIP_OR_SCENARIO_UNKNOWN',
        'CATEGORY_CONFLICT',
        'REVEAL_HIDDEN_CONTENT_RISK',
        'UNVERIFIED_CLEAN_BACKDROP',
        'LOW_CONFIDENCE_AMBIGUITY'];
    keysMatch(triggers, reasons, 'triggers');
    for (const key of reasons)
        asNonEmptyString(triggers[key], key);
    const pre = asRecord(json.internalPreprocess, 'internalPreprocess');
    const exclude = asStringArray(pre.exclude, 'exclude');
    requireRule(exclude.join() === 'hidden,clippedOut,offCanvas,zeroArea,emptyPixels,emptyText'
        && pre.detectRevealRisk === true, 'preprocess');
    const internalPreprocess = Object.freeze({
        exclude, detectRevealRisk: pre.detectRevealRisk,
        revealGapPx: integer(pre.revealGapPx, 'revealGapPx'), revealPattern: pattern(pre.revealPattern, 'reveal'),
        copySuffixPattern: pattern(pre.copySuffixPattern, 'copySuffix')
    });
    const map = asRecord(json.visionAuditRoleMapping, 'visionAuditRoleMapping');
    const roles = asRecord(map.roles, 'roles');
    const actions = asRecord(map.actions, 'actions');
    keysMatch(roles, LOADED_VISION_AUDIT_POLICY.businessRoles, 'roles');
    keysMatch(actions, LOADED_VISION_AUDIT_POLICY.recommendedActions, 'actions');
    const roleMap = {};
    for (const [key, value] of Object.entries(roles)) {
        roleMap[key] = Object.freeze(asStringArray(value, key).map(subtype));
        requireRule(roleMap[key].length > 0, key);
    }
    for (const value of Object.values(actions)) {
        requireRule(['direct', 'protected', 'rebuild', 'replace'].includes(asNonEmptyString(value, 'operation')), 'operation');
    }
    const geometryRaw = asRecord(json.rasterGeometry, 'rasterGeometry');
    const rasterGeometry = Object.freeze({
        alphaThreshold: integer(geometryRaw.alphaThreshold, 'alphaThreshold'),
        whiteThreshold: integer(geometryRaw.whiteThreshold, 'whiteThreshold'),
        minMarginPx: integer(geometryRaw.minMarginPx, 'minMarginPx'),
        minContentDensity: ratio(geometryRaw.minContentDensity, 'minContentDensity'),
        splitMinWidthRatio: ratio(geometryRaw.splitMinWidthRatio, 'splitMinWidthRatio'),
        splitMinHeightPx: integer(geometryRaw.splitMinHeightPx, 'splitMinHeightPx'),
        seamStartRatio: ratio(geometryRaw.seamStartRatio, 'seamStartRatio'),
        seamEndRatio: ratio(geometryRaw.seamEndRatio, 'seamEndRatio'),
        minSeamPx: integer(geometryRaw.minSeamPx, 'minSeamPx'),
        maxSeamInkRatio: ratio(geometryRaw.maxSeamInkRatio, 'maxSeamInkRatio'),
        bandHeightRatio: ratio(geometryRaw.bandHeightRatio, 'bandHeightRatio'),
        secondarySeamMinPx: integer(geometryRaw.secondarySeamMinPx, 'secondarySeamMinPx'),
        secondarySeamMaxInkRatio: ratio(geometryRaw.secondarySeamMaxInkRatio, 'secondarySeamMaxInkRatio'),
        maxDividerPx: integer(geometryRaw.maxDividerPx, 'maxDividerPx'),
        minPanelWidthRatio: ratio(geometryRaw.minPanelWidthRatio, 'minPanelWidthRatio'),
        minPanelHeightPx: integer(geometryRaw.minPanelHeightPx, 'minPanelHeightPx'),
        minHeightSimilarity: ratio(geometryRaw.minHeightSimilarity, 'minHeightSimilarity'),
        minVerticalOverlapRatio: ratio(geometryRaw.minVerticalOverlapRatio, 'minVerticalOverlapRatio'),
        minBandDensity: ratio(geometryRaw.minBandDensity, 'minBandDensity'),
        stackMinSideRatio: ratio(geometryRaw.stackMinSideRatio, 'stackMinSideRatio'),
        circleName: pattern(geometryRaw.circleName, 'circleName'),
        roundedName: pattern(geometryRaw.roundedName, 'roundedName'),
        ellipseMinAspect: ratio(geometryRaw.ellipseMinAspect, 'ellipseMinAspect'),
        circleMinAspect: ratio(geometryRaw.circleMinAspect, 'circleMinAspect'),
        circleMinOpaqueRatio: ratio(geometryRaw.circleMinOpaqueRatio, 'circleMinOpaqueRatio'),
        circleMaxOpaqueRatio: ratio(geometryRaw.circleMaxOpaqueRatio, 'circleMaxOpaqueRatio'),
        irregularMinCorners: integer(geometryRaw.irregularMinCorners, 'irregularMinCorners'),
        smartMinSidePx: integer(geometryRaw.smartMinSidePx, 'smartMinSidePx'),
        smartMinOpacity: ratio(geometryRaw.smartMinOpacity, 'smartMinOpacity'),
        smartMinOpaqueRatio: ratio(geometryRaw.smartMinOpaqueRatio, 'smartMinOpaqueRatio'),
        overlayMaxOpaqueRatio: ratio(geometryRaw.overlayMaxOpaqueRatio, 'overlayMaxOpaqueRatio'),
    });
    requireRule(rasterGeometry.alphaThreshold < 255 && rasterGeometry.whiteThreshold < 255
        && rasterGeometry.seamStartRatio < rasterGeometry.seamEndRatio && rasterGeometry.bandHeightRatio <= 0.5
        && rasterGeometry.minPanelWidthRatio < 0.5 && rasterGeometry.stackMinSideRatio < 0.5
        && rasterGeometry.irregularMinCorners <= 4
        && rasterGeometry.circleMinOpaqueRatio <= rasterGeometry.circleMaxOpaqueRatio
        && rasterGeometry.ellipseMinAspect <= rasterGeometry.circleMinAspect
        && rasterGeometry.smartMinOpaqueRatio <= rasterGeometry.overlayMaxOpaqueRatio, 'rasterGeometry bounds');
    const detectionRaw = asRecord(json.detection, 'detection');
    const detection = Object.freeze({
        archiveField: pattern(detectionRaw.archiveField, 'archiveField'),
        archivePrice: pattern(detectionRaw.archivePrice, 'archivePrice'),
        promotion: pattern(detectionRaw.promotion, 'promotion'),
        parameterStructure: pattern(detectionRaw.parameterStructure, 'parameterStructure'),
        sizeText: pattern(detectionRaw.sizeText, 'sizeText'),
        attributeHeading: pattern(detectionRaw.attributeHeading, 'attributeHeading'),
        attributeTick: pattern(detectionRaw.attributeTick, 'attributeTick'),
        careHeading: pattern(detectionRaw.careHeading, 'careHeading'),
        careBody: pattern(detectionRaw.careBody, 'careBody'),
        attributeMaxSideGapRatio: ratio(detectionRaw.attributeMaxSideGapRatio, 'attributeMaxSideGapRatio'),
        attributeAlignmentRatio: ratio(detectionRaw.attributeAlignmentRatio, 'attributeAlignmentRatio'),
        attributeMinTicks: integer(detectionRaw.attributeMinTicks, 'attributeMinTicks'),
        framePhotoOverlapRatio: ratio(detectionRaw.framePhotoOverlapRatio, 'framePhotoOverlapRatio'),
        largeColorPhotoAreaRatio: ratio(detectionRaw.largeColorPhotoAreaRatio, 'largeColorPhotoAreaRatio'),
        largeColorPhotoMinSideRatio: ratio(detectionRaw.largeColorPhotoMinSideRatio, 'largeColorPhotoMinSideRatio'),
        iconMaxSidePx: integer(detectionRaw.iconMaxSidePx, 'iconMaxSidePx'),
        iconMaxOpaqueRatio: ratio(detectionRaw.iconMaxOpaqueRatio, 'iconMaxOpaqueRatio'),
        iconRowMinItems: integer(detectionRaw.iconRowMinItems, 'iconRowMinItems'),
        iconSizeSimilarity: ratio(detectionRaw.iconSizeSimilarity, 'iconSizeSimilarity'),
        disclaimer: pattern(detectionRaw['disclaimer'], 'disclaimer'),
        watermark: pattern(detectionRaw['watermark'], 'watermark'),
        brand: pattern(detectionRaw['brand'], 'brand'),
        qrHint: pattern(detectionRaw['qrHint'], 'qrHint'),
        qrMinPx: integer(detectionRaw['qrMinPx'], 'qrMinPx'),
        qrMaxPx: integer(detectionRaw['qrMaxPx'], 'qrMaxPx'),
        qrMinAspect: ratio(detectionRaw['qrMinAspect'], 'qrMinAspect'),
        composition: pattern(detectionRaw['composition'], 'composition'),
        compositionDelta: integer(detectionRaw['compositionDelta'], 'compositionDelta'),
        repeatPattern: pattern(detectionRaw['repeatPattern'], 'repeatPattern'),
        backdropMinWidthRatio: ratio(detectionRaw.backdropMinWidthRatio, 'backdropMinWidthRatio'),
        backdropMinForegroundTexts: integer(detectionRaw.backdropMinForegroundTexts, 'backdropMinForegroundTexts'),
        backdropMaxClippedAreaRatio: ratio(detectionRaw.backdropMaxClippedAreaRatio, 'backdropMaxClippedAreaRatio'),
        repeatSeparatorPattern: pattern(detectionRaw.repeatSeparatorPattern, 'repeatSeparatorPattern'),
        sizeRowPattern: pattern(detectionRaw.sizeRowPattern, 'sizeRowPattern'),
        truncatedCopyPattern: pattern(detectionRaw.truncatedCopyPattern, 'truncatedCopyPattern'),
        gluedWordPattern: pattern(detectionRaw.gluedWordPattern, 'gluedWordPattern'),
        keyboardCluster: pattern(detectionRaw.keyboardCluster, 'keyboardCluster'),
        englishPoemMinLetters: integer(detectionRaw['englishPoemMinLetters'], 'englishPoemMinLetters'),
        localCategory: pattern(detectionRaw['localCategory'], 'localCategory'),
        intimateApparel: pattern(detectionRaw['intimateApparel'], 'intimateApparel'),
        parameterValue: pattern(detectionRaw['parameterValue'], 'parameterValue'),
        priceNumber: pattern(detectionRaw['priceNumber'], 'priceNumber'),
        priceProximityRatio: ratio(detectionRaw['priceProximityRatio'], 'priceProximityRatio'),
        sequenceNumber: pattern(detectionRaw['sequenceNumber'], 'sequenceNumber'),
        measurementSide: pattern(detectionRaw['measurementSide'], 'measurementSide'),
        garmentPrint: pattern(detectionRaw['garmentPrint'], 'garmentPrint'),
        measurementWithData: pattern(detectionRaw.measurementWithData, 'measurementWithData'),
        noiseScanMaxChars: integer(detectionRaw.noiseScanMaxChars, 'noiseScanMaxChars'),
        sizeCellPattern: pattern(detectionRaw.sizeCellPattern, 'sizeCellPattern'),
        uniformSizeMinCells: integer(detectionRaw.uniformSizeMinCells, 'uniformSizeMinCells'),
        uniformSizeWarning: asNonEmptyString(detectionRaw.uniformSizeWarning, 'uniformSizeWarning'),
    });
    requireRule(detection.qrMinPx <= detection.qrMaxPx && detection.compositionDelta <= 100, 'detection');
    return Object.freeze({
        ...semanticHeader(json), subtypes, scenarioDefaults, detection, rasterGeometry, internalPreprocess,
        photoDefaults: Object.freeze(photoDefaults),
        pendingConfirmTriggers: Object.freeze(triggers),
        visionAuditRoleMapping: Object.freeze({
            roles: Object.freeze(roleMap),
            actions: Object.freeze(actions)
        })
    });
}
export const LOADED_MODULE_RULES = loadModuleRulesFromDisk();
export const LOADED_SEMANTIC_TAXONOMY_RULES = loadSemanticTaxonomyRulesFromDisk();
const bundle = createHash('sha256');
requireRule(startupRules.size === 6, 'rule bundle');
for (const name of [...startupRules.keys()].sort())
    bundle.update(startupRules.get(name));
startupRules = undefined;
export const RULES_BUNDLE_SHA256 = bundle.digest('hex');
//# sourceMappingURL=rules-loader.js.map