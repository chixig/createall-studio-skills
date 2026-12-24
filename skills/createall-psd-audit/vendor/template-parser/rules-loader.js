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
function readRuleJson(fileName) {
    const filePath = path.join(RULES_DIR, fileName);
    if (!fs.existsSync(filePath)) {
        throw new Error(`RULES_LOAD_ERROR: missing rule file ${filePath}`);
    }
    const raw = fs.readFileSync(filePath, 'utf8');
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
//# sourceMappingURL=rules-loader.js.map