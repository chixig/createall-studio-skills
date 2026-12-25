import { RENDERER_RULES } from '../rules-loader.js';
import { escapeHtml, hexColor, positive } from '../markup.js';
const { washcare, renderPolicy } = RENDERER_RULES;
const entries = washcare.symbols.map(s => ({ ...s, patterns: s.regex.map(pattern => new RegExp(pattern, 'u')) }));
export class UnknownWashcareCodeError extends Error {
    unknownCode;
    code = 'UNKNOWN_WASHCARE_CODE';
    constructor(unknownCode) {
        super(`Unknown washcare code: ${unknownCode}`);
        this.unknownCode = unknownCode;
        this.name = 'UnknownWashcareCodeError';
    }
}
export function parseHexRgb(hex) {
    const rgb = Number.parseInt(hexColor(hex).slice(1), 16);
    return [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
}
export function computeRelativeLuminance(r, g, b) {
    if (![r, g, b].every(n => n >= 0 && n <= 255))
        throw new Error('Invalid RGB channel');
    // Preserve the decimal coefficients at the threshold, e.g. neutral 114.75 is exactly 0.45.
    return (2126 * r + 7152 * g + 722 * b) / (255 * 10000);
}
export function resolveWashcareContrast(luminance) {
    if (!(luminance >= 0 && luminance <= 1))
        throw new Error('Invalid luminance');
    const rule = washcare.auto_contrast_switch;
    return luminance < rule.dark_bg_l_threshold ? rule.below_threshold : rule.at_or_above_threshold;
}
export function matchWashcareInstruction(rawText) {
    const hit = entries.find(entry => entry.patterns.some(r => r.test(rawText.trim())));
    return hit ? { status: 'MAPPED', rawText, code: hit.code, label: hit.label }
        : { status: 'UNMAPPED', rawText };
}
// All glyphs (including numerals and P) are outlines, independent of installed fonts.
const path = (d) => `<path d="${d}"/>`;
const cross = path('M7 7 57 57M57 7 7 57');
const tub = path('M5 13 12 50H52L59 13M7 22Q13 16 19 22T31 22T43 22T57 22');
const zero = '<ellipse cx="39" cy="36" rx="5" ry="8"/>';
const thirty = path('M20 30C27 24 34 34 24 36C34 36 28 48 20 42') + zero;
const forty = path('M28 44V28L18 39H31') + zero;
const triangle = path('M32 8 59 54H5Z');
const square = '<rect x="7" y="7" width="50" height="50"/>';
const shade = path('M7 19 19 7M7 26 26 7');
const ring = '<circle cx="32" cy="32" r="23"/>';
const iron = path('M5 49C8 35 16 27 32 27H51L55 49ZM18 15H48L51 27');
const dot = (x, y) => `<circle cx="${x}" cy="${y}" r="3.2" fill="currentColor" stroke="none"/>`;
const glyphs = new Map([
    ['WASH_30_NORMAL', tub + thirty],
    ['WASH_30_GENTLE', tub + thirty + path('M12 57H52')],
    ['WASH_40_NORMAL', tub + forty],
    ['WASH_HAND_ONLY', path('M5 19 12 53H52L59 19M7 27Q13 21 19 27T29 27M46 27Q52 21 57 27')
            + path('M46 5 33 9Q29 10 27 15L18 32Q17 36 21 36L30 23 22 39Q22 43 26 41L35 25 29 41Q30 45 34 42L40 27 37 38Q38 41 41 39L48 22 55 14')],
    ['WASH_DO_NOT', tub + cross],
    ['BLEACH_DO_NOT', triangle + cross],
    ['BLEACH_OXYGEN', triangle + path('M17 54 38 18M29 54 44 29')],
    ['DRY_LINE_SHADE', square + shade + path('M7 16Q32 41 57 16')],
    ['DRY_FLAT_SHADE', square + shade + path('M16 32H48')],
    ['DRY_TUMBLE_LOW', square + ring + dot(32, 32)],
    ['DRY_NO_TUMBLE', square + ring + cross],
    ['IRON_LOW_110', iron + dot(33, 38)],
    ['IRON_MED_150', iron + dot(26, 38) + dot(40, 38)],
    ['IRON_DO_NOT', iron + cross],
    ['PRO_DRYCLEAN_P', ring + path('M26 45V19H35C47 19 47 33 35 33H26')],
    ['PRO_NO_DRYCLEAN', ring + cross],
]);
for (const entry of entries)
    if (!glyphs.has(entry.code))
        throw new UnknownWashcareCodeError(entry.code);
export function renderWashcareSvg(code, opts = {}) {
    const entry = entries.find(s => s.code === code);
    const glyph = glyphs.get(code);
    if (!entry || !glyph)
        throw new UnknownWashcareCodeError(code);
    const rgb = parseHexRgb(opts.backgroundHex ?? renderPolicy.layout.backgroundHex);
    const { hex, variant } = resolveWashcareContrast(computeRelativeLuminance(...rgb));
    const size = positive(opts.sizePx ?? 64, 'washcare size');
    return `<svg viewBox="0 0 64 64" width="${size}" height="${size}" role="img" aria-label="${escapeHtml(entry.label)}" data-washcare-code="${code}" data-contrast="${variant}" color="${hex}" fill="none" stroke="${hex}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">${glyph}</svg>`;
}
export function renderWashcareGroupHtml(props) {
    const background = hexColor(props.backgroundHex ?? renderPolicy.layout.backgroundHex);
    const fg = resolveWashcareContrast(computeRelativeLuminance(...parseHexRgb(background))).hex;
    const icons = props.codes.map(code => {
        const svg = renderWashcareSvg(code, props);
        const label = entries.find(s => s.code === code)?.label ?? '';
        return `<span style="display:grid;justify-items:center;max-width:100%">${svg}${props.showLabels ? escapeHtml(label) : ''}</span>`;
    });
    const unresolved = (props.unmappedInstructions ?? []).map(s => `<span data-washcare-status="UNMAPPED">${escapeHtml(s)}</span>`);
    return `<div data-component-id="CMP-02" data-no-cut-group="true" style="display:flex;align-items:center;flex-wrap:wrap;gap:1em;overflow-wrap:anywhere;background:${background};color:${fg};font-size:${renderPolicy.autoQa.minFontSizeFloorPx}px">${icons.join('')}${unresolved.join('')}</div>`;
}
//# sourceMappingURL=washcare-gb8685.js.map