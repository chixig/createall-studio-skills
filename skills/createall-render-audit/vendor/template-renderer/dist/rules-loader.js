import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
function invalid(path) { throw new Error(`Invalid renderer rule: ${path}`); }
function object(shape) {
    return (value, path) => {
        if (!value || typeof value !== 'object' || Array.isArray(value))
            invalid(path);
        const data = value;
        for (const key of Object.keys(data))
            if (!Object.hasOwn(shape, key))
                invalid(`${path}.${key}`);
        const fields = Object.entries(shape).map(([key, check]) => [key, check(data[key], `${path}.${key}`)]);
        return Object.freeze(Object.fromEntries(fields));
    };
}
function list(item, count) {
    return (v, path) => {
        if (!Array.isArray(v) || !v.length || (count !== undefined && count !== v.length))
            invalid(path);
        return Object.freeze(v.map((entry, i) => item(entry, `${path}[${i}]`)));
    };
}
function oneOf(...choices) {
    return (v, path) => choices.find(item => item === v) !== undefined ? v : invalid(path);
}
function str(pattern) {
    return (v, path) => typeof v === 'string' && v.trim() && (!pattern || pattern.test(v)) ? v : invalid(path);
}
function range(min, max, integer = false) {
    return (v, path) => typeof v === 'number' && Number.isFinite(v) && (!integer || Number.isSafeInteger(v))
        && v >= min && v <= max ? v : invalid(path);
}
const pos = range(1, Number.MAX_SAFE_INTEGER, true);
const ratio = range(0, 1);
const quality = range(1, 100, true);
const yes = oneOf(true);
const no = oneOf(false);
const text = str();
const hex = str(/^#[0-9a-fA-F]{6}$/);
const pair = list(pos, 2);
const strings = list(text);
const meta = { schema_version: str(/^\d+\.\d+\.\d+$/), updated_at: str(/^\d{4}-\d{2}-\d{2}$/), evidence_status: text };
const base = { enabled: yes, tier: text, canvas_widths_px: list(pos) };
const detail = { max_height_px: pos, max_count: pos, max_kb: pos, name_tpl: text, formats: list(oneOf('jpg', 'jpeg', 'png')) };
const mobile = { ...detail, wireless_px: list(pos) };
const pc = object({ ...mobile, pc_px: pos });
const budget = { max_kb: pos };
const white = { pure_white_rgb: range(0, 255, true) };
const required = object({ required: yes });
const slices = object({
    ...meta, calibration_note: text,
    smart_knife_defaults: object({
        no_cut_buffer_px: range(0, Number.MAX_SAFE_INTEGER, true), section_lookback_px: pos,
        min_tail_height_px: pos, prefer_zero_variance_row: oneOf(true, false), dir_template: text,
    }),
    platforms: object({
        TAOBAO_TMALL: object({
            ...base, detail_slice: pc, channel_slot_count: pos, checks: strings,
            slots: object({
                main_1to1: object({ min_px: pair, max_count: pos, ...budget, lock_slot1_on_update: yes }),
                wireless_5plus10: object({ extra_count: pos }), color_swatch: object({ ratio: text, per_color: yes }),
                vertical_2to3: object({ exact_px: pair }),
                transparent_png: object({ exact_px: pair, format: oneOf('png'), true_alpha: yes }),
                multi_ratios: strings, qual_certs: object({ min_count: pos }),
            }),
        }),
        DOUDIAN: object({
            ...base, detail_slice: object(mobile), channel_slot_count: pos, checks: strings,
            slots: object({
                main_1to1: object({ min_width_px: pos, ...budget, lock_slot1_on_update: yes }),
                color_preview: object({ ratio: text, ...budget }),
                main_3to4_and_long_3to4: object({ min_main: pair, min_long: pair, ...budget }),
                white_bg: object({ ratio: text, ...white, ...budget }),
                wash_care_or_tag: object({ apparel_mandatory: yes, ...budget }),
                five_cert_slots: object({ types: strings, max_px: pair, ...budget }),
                video: object({ ratios: strings, format: text, max_mb: pos, max_sec: pos, passthrough_only: yes }),
            }),
        }),
        JD: object({
            ...base, detail_slice: pc, slot_levels: strings,
            self_operated_4_fallbacks: object({
                upc_barcode_required: yes, self_operated_spu_code_source: strings, sku_barcode_source: strings,
                self_operated_jd_price_fallback_to_jd_price: yes,
            }),
        }),
        PDD: object({
            ...base, detail_slice: object({ ...mobile, max_count: oneOf(null) }), channel_slot_count: pos, checks: strings,
            slots: object({
                carousel_main: object({ exact_px: pair, min_px: pair, max_count: pos, ...budget, binary_compress: object({
                        q_min: quality, q_max: quality, max_iters: pos, floor_err: oneOf('RENDER_COMPRESSION_QUALITY_FLOOR'),
                    }) }),
                color_preview: object({ exact_px: pair, ...budget }),
                pure_white_bg: object({ exact_px: pair, ...white, single_centered_subject: yes, ...budget }),
                long_2to3_no_text: object({ exact_px: pair, ratio: text, ...budget, forbid_text_logo_watermark: yes }),
                package_label: object({ min_px: pair, ...budget }), video: object({ max_sec: pos, max_mb: pos }),
            }),
        }),
        VIP: object({
            ...base, detail_slice: object({ ...detail, target_width_px: pos, slice_num_range: pair }),
            slots: object({ display_main: required, transparent_png: object({ format: oneOf('png'), true_alpha: yes, required: yes }),
                hang_tag: required, vip_height_weight_table: object({ component_id: oneOf('CMP-01'), variant: oneOf('VIP_HEIGHT_WEIGHT_MATRIX'), required: yes }) }),
        }),
        KUAISHOU: object({ enabled: no, tier: oneOf('DISABLED_PLACEHOLDER'), status: text }),
    }),
});
const category = oneOf('WASHING', 'BLEACHING', 'DRYING', 'IRONING', 'PROFESSIONAL_CARE');
const wash = object({
    ...meta, standard_ref: text, bundled_starter_symbol_count: pos, target_full_standard_symbol_count: pos,
    svg_binaries_bundled_in_doc_suite: no, unmapped_policy: oneOf('MARK_UNMAPPED_AND_REQUIRE_HUMAN_SELECT'),
    allow_brand_svg_override: yes,
    auto_contrast_switch: object({
        luminance_formula: text, dark_bg_l_threshold: ratio,
        below_threshold: object({ variant: oneOf('INVERTED_LIGHT'), hex }),
        at_or_above_threshold: object({ variant: oneOf('STANDARD_DARK'), hex }),
    }),
    categories: list(category, 5),
    symbols: list(object({ code: str(/^[A-Z0-9_]+$/), cat: category, svg_key: str(/^gb8685\/[\w/]+\.svg$/), label: text, regex: strings }), 16),
});
const fontId = oneOf('SourceHanSansSC', 'SourceHanSerifSC', 'AlibabaPuHuiTi3', 'ZCOOLXiaoWei');
const font = object({ name: text, license: text, weights: list(range(1, 1000, true)), dir: str(/^fonts\/open\/[\w/-]+$/) });
const cssStack = str(/^(?:'[\p{L}\d .-]+',\s*)+(?:sans-serif|serif)$/u);
function families(value) {
    return object({ SourceHanSansSC: value, SourceHanSerifSC: value, AlibabaPuHuiTi3: value, ZCOOLXiaoWei: value });
}
const fonts = object({
    ...meta, requires_human_confirm: yes, allow_silent_replacement: no, persist_scope_on_confirm: oneOf('L2_TEMPLATE'),
    audit_log_required: yes, bundled_open_fonts: families(font), offlineLocalCssStacks: families(cssStack),
    commercial_to_open_mappings: list(object({
        postscript_prefixes: strings, style: oneOf('SANS_MODERN', 'SANS_NEUTRAL', 'SERIF', 'DISPLAY'),
        primary: fontId, secondary: fontId, keep_weight: oneOf(true, false),
    })),
    default_unmatched: object({ primary: fontId, requires_human_confirm: yes }),
});
const policy = object({
    degradation: object({
        smartObjectHybridMinCount: pos, clippingMaskHybridMinCount: pos, adjustmentLayerProtectedMinCount: pos,
        screenHighRiskProtectedMinCount: pos, screenSmartObjectProtectedMinCount: pos, screenClippingMaskProtectedMinCount: pos,
        complexTextProtectedMinCount: pos, complexTextRotationThresholdDeg: range(0, 180), screenGapMinPx: pos,
        targetScreenMinHeightPx: pos, targetScreenMaxHeightPx: pos, splitScanWindowPx: pos,
    }),
    layout: object({ desktopContentWidthPx: range(1, 1200, true), defaultFontSizePx: pos, lineHeightRatio: range(1, 5), backgroundHex: hex, textHex: hex }),
    autoQa: object({ minFontSizeFloorPx: pos, maxTextOverflowRatio: ratio, maxSiblingOverlapRatio: ratio }),
    compression: object({
        jpegQualityInitial: quality, jpegQualityMin: quality, jpegQualityMax: quality, jpegBinaryMaxIters: range(1, 100, true),
        subMaxHeightRatio: ratio, pddStrictAuditMaxKb: pos, chroma444MinQuality: quality,
    }),
});
export function getRendererRulesDir() { return fileURLToPath(new URL('../rules/', import.meta.url)); }
export function loadRendererRules(dir = getRendererRulesDir()) {
    function read(name, check) {
        const data = JSON.parse(readFileSync(join(dir, name + '.json'), 'utf8'));
        return check(data, name);
    }
    const sliceRules = read('slice_rules', slices);
    const washcare = read('washcare_gb8685_map', wash);
    const fontFallback = read('font_fallback_map', fonts);
    const renderPolicy = read('render_policy', policy);
    const { compression: c, degradation: d } = renderPolicy;
    if (d.targetScreenMinHeightPx > d.targetScreenMaxHeightPx || d.screenGapMinPx > d.targetScreenMaxHeightPx ||
        d.smartObjectHybridMinCount > d.screenSmartObjectProtectedMinCount ||
        d.clippingMaskHybridMinCount > d.screenClippingMaskProtectedMinCount)
        invalid('degradation');
    if (c.jpegQualityMin > c.jpegQualityInitial || c.jpegQualityInitial > c.jpegQualityMax ||
        c.subMaxHeightRatio <= 0 || c.subMaxHeightRatio >= 1 ||
        c.pddStrictAuditMaxKb > sliceRules.platforms.PDD.detail_slice.max_kb)
        invalid('compression');
    const fixed = sliceRules.platforms.PDD.slots.carousel_main.binary_compress;
    if (fixed.q_min > fixed.q_max)
        invalid('carousel_main.binary_compress');
    const [first = 0, last = 0] = sliceRules.platforms.VIP.detail_slice.slice_num_range;
    if (last - first + 1 < sliceRules.platforms.VIP.detail_slice.max_count)
        invalid('VIP.slice_num_range');
    for (const platform of Object.values(sliceRules.platforms)) {
        if (platform.enabled && platform.detail_slice.max_height_px < sliceRules.smart_knife_defaults.min_tail_height_px)
            invalid('max_height_px');
    }
    if (washcare.bundled_starter_symbol_count !== washcare.symbols.length ||
        washcare.target_full_standard_symbol_count < washcare.symbols.length ||
        new Set(washcare.symbols.map(s => s.code)).size !== washcare.symbols.length ||
        new Set(washcare.categories).size !== washcare.categories.length)
        invalid('washcare.symbols');
    for (const symbol of washcare.symbols)
        for (const pattern of symbol.regex) {
            if (new RegExp(pattern, 'u').test(''))
                invalid(`${symbol.code}.regex`);
        }
    return Object.freeze({ sliceRules, washcare, fontFallback, renderPolicy });
}
export const RENDERER_RULES = loadRendererRules();
//# sourceMappingURL=rules-loader.js.map