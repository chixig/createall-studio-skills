import { hashTemplateIR, round2 } from './ir-compiler.js';
function rgbToHex(color) {
    if (!color || typeof color !== 'object')
        return null;
    if ('r' in color && 'g' in color && 'b' in color) {
        const { r, g, b } = color;
        if ([r, g, b].every(v => typeof v === 'number' && Number.isFinite(v))) {
            const byte = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
            return `#${byte(r)}${byte(g)}${byte(b)}`;
        }
    }
    return null;
}
function matchesTextPaint(paint, text) {
    if (paint.path !== text.layerPath || !paint.layer.text)
        return false;
    const id = paint.layer.id;
    if (text.sourceLayerId !== null)
        return id === text.sourceLayerId;
    if (/^L-\d+$/.test(text.layerId))
        return text.layerId === `L-${id}`;
    return id === undefined;
}
function readFontCaps(style) {
    if (!style || typeof style !== 'object' || !('fontCaps' in style))
        return undefined;
    const v = style.fontCaps;
    return v === 0 || v === 1 || v === 2 ? v : undefined;
}
function readAutoLeading(style) {
    if (!style || typeof style !== 'object' || !('autoLeading' in style))
        return undefined;
    const v = style.autoLeading;
    return typeof v === 'boolean' ? v : undefined;
}
function readScaleRatio(style, key) {
    if (!style || typeof style !== 'object' || !(key in style))
        return 1;
    const v = style[key];
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 1;
}
function extractTextCssEffects(layer, effectsVisible) {
    if (!effectsVisible || !layer.effects || layer.effects.disabled)
        return { overlayColorHex: null };
    let overlayColorHex = null;
    const shadows = [];
    let textStrokeCss;
    const solidFills = layer.effects.solidFill;
    if (Array.isArray(solidFills)) {
        for (const sf of solidFills) {
            if (!sf || sf.enabled === false)
                continue;
            if ((sf.opacity ?? 1) <= 0.01)
                continue;
            const mode = sf.blendMode ?? 'normal';
            if (mode !== 'normal')
                continue;
            const hex = rgbToHex(sf.color);
            if (hex)
                overlayColorHex = hex;
        }
    }
    const dropShadows = layer.effects.dropShadow;
    if (Array.isArray(dropShadows)) {
        for (const ds of dropShadows) {
            if (!ds || ds.enabled === false)
                continue;
            const op = ds.opacity ?? 0.75;
            const dist = ds.distance?.value ?? 0;
            const size = ds.size?.value ?? 0;
            const angleDeg = ds.angle ?? 120;
            const rad = (angleDeg * Math.PI) / 180;
            const dx = round2(-Math.cos(rad) * dist);
            const dy = round2(Math.sin(rad) * dist);
            const hex = rgbToHex(ds.color);
            if (!hex || op <= 0)
                continue;
            const r = parseInt(hex.slice(1, 3), 16);
            const g = parseInt(hex.slice(3, 5), 16);
            const b = parseInt(hex.slice(5, 7), 16);
            shadows.push(`${dx}px ${dy}px ${round2(size)}px rgba(${r},${g},${b},${round2(op)})`);
        }
    }
    const strokes = layer.effects.stroke;
    if (Array.isArray(strokes)) {
        for (const st of strokes) {
            if (!st || st.enabled === false || st.fillType !== 'color')
                continue;
            const size = st.size?.value ?? 0;
            const hex = rgbToHex(st.color);
            if (hex && size > 0 && size <= 16) {
                textStrokeCss = `${round2(size)}px ${hex}`;
            }
        }
    }
    return {
        overlayColorHex,
        ...(shadows.length ? { textShadowCss: shadows.join(', ') } : {}),
        ...(textStrokeCss ? { textStrokeCss } : {}),
    };
}
function computeInkOffsetY(text, fontSizePx, lineHeightPx, bboxHeightPx, fontCaps, isMultiline) {
    if (isMultiline) {
        // Compensate CSS half-leading on the first line so top ink aligns closer to PSD ink box.
        const diff = (lineHeightPx - fontSizePx * 0.92) / 2;
        return round2(-Math.max(0, Math.min(diff, fontSizePx * 0.35)));
    }
    const clean = text.replace(/[\r\n]/g, '').trim();
    const isAllCapsOrDigits = fontCaps === 2 || (clean.length > 0 && /^[A-Z0-9\s\-.:/%+()×]+$/.test(clean));
    const raw = isAllCapsOrDigits
        ? -(lineHeightPx * 0.44 - bboxHeightPx / 2)
        : -(lineHeightPx - bboxHeightPx) / 2;
    // Clamp to sane typography bounds so extreme display glyphs never fly off-screen.
    const limit = Math.max(fontSizePx * 0.65, 6);
    return round2(Math.max(-limit, Math.min(limit * 0.25, raw)));
}
/**
 * Enriches a TemplateIR directly from parsed ag-psd data without modifying P02 schema.
 * Restores fontCaps, autoLeading, shapeType/boxWidth, non-uniform scale, simple text effects,
 * high-DPI sanity adjustment, and tight-ink vertical alignment offsets across all width trees.
 */
export function enrichTemplateIrFromPsd(psd, order, ir) {
    const effectsVisible = psd.imageResources?.effectsVisible !== false;
    const rawRes = psd.imageResources?.resolutionInfo;
    const vRes = rawRes?.verticalResolutionUnit === 'PPCM' && typeof rawRes.verticalResolution === 'number'
        ? rawRes.verticalResolution * 2.54
        : rawRes?.verticalResolution;
    const dpiFactor = typeof vRes === 'number' && Number.isFinite(vRes) && vRes > 0 && Math.abs(vRes - 72) > 2
        ? vRes / 72
        : 1;
    const textPaints = order.filter(p => Boolean(p.layer.text));
    let mutated = false;
    for (const tree of Object.values(ir.widthTrees)) {
        const scale = tree.scale;
        for (const screen of tree.screens) {
            for (const node of screen.textNodes) {
                const hits = textPaints.filter(p => matchesTextPaint(p, node));
                if (hits.length !== 1 || !hits[0]?.layer.text)
                    continue;
                const { layer } = hits[0];
                const textData = layer.text;
                const isMultiline = /[\r\n]/.test(node.text);
                const transform = textData.transform ?? [1, 0, 0, 1, 0, 0];
                const sx = Math.hypot(transform[0] ?? 1, transform[1] ?? 0) || 1;
                const sy = Math.hypot(transform[2] ?? 0, transform[3] ?? 1) || 1;
                // 1. shapeType & boxWidth
                const rawBox = textData.boxBounds;
                const bx0 = rawBox?.[0], bx2 = rawBox?.[2];
                const isBox = textData.shapeType === 'box' && bx0 !== undefined && bx2 !== undefined;
                const shapeType = isBox ? 'box' : 'point';
                node.shapeType = shapeType;
                if (isBox && bx0 !== undefined && bx2 !== undefined) {
                    const boxW = Math.abs(bx2 - bx0) * sx * scale;
                    if (Number.isFinite(boxW) && boxW > 1)
                        node.boxWidthPx = round2(boxW);
                }
                // 2. fontCaps
                const baseCaps = readFontCaps(textData.style);
                if (baseCaps !== undefined)
                    node.fontCaps = baseCaps;
                const styleRuns = textData.styleRuns ?? [];
                const hasCapsRun = styleRuns.some(sr => readFontCaps(sr.style) !== undefined);
                if (hasCapsRun && node.runs.length) {
                    let cursor = 0;
                    const runCaps = [];
                    for (const sr of styleRuns) {
                        const len = sr.length ?? 0;
                        const c = readFontCaps(sr.style) ?? baseCaps;
                        for (let i = 0; i < node.runs.length; i++) {
                            const r = node.runs[i];
                            if (r.startUtf16 < cursor + len && r.endUtf16 > cursor && c !== undefined) {
                                runCaps[i] = c;
                            }
                        }
                        cursor += len;
                    }
                    let allSame = runCaps[0];
                    for (let i = 0; i < node.runs.length; i++) {
                        const r = node.runs[i];
                        const c = runCaps[i] ?? baseCaps;
                        if (c !== undefined)
                            r.fontCaps = c;
                        if (c !== allSame)
                            allSame = undefined;
                    }
                    if (allSame !== undefined)
                        node.fontCaps = allSame;
                }
                else if (baseCaps !== undefined) {
                    for (const r of node.runs)
                        r.fontCaps = baseCaps;
                }
                // 3. autoLeading (prevents stale EngineData leading values from inflating multiline spacing 2.5x)
                const pStyle = textData.paragraphStyle;
                const pAutoLeadRatio = typeof pStyle?.autoLeading === 'number' && pStyle.autoLeading > 0.5 && pStyle.autoLeading < 4
                    ? pStyle.autoLeading
                    : 1.2;
                const baseAuto = readAutoLeading(textData.style);
                let runCursor = 0;
                const runAutoFlags = [];
                for (const sr of styleRuns) {
                    const len = sr.length ?? 0;
                    const flag = readAutoLeading(sr.style);
                    for (let i = 0; i < node.runs.length; i++) {
                        const r = node.runs[i];
                        if (r.startUtf16 < runCursor + len && r.endUtf16 > runCursor && flag !== undefined) {
                            runAutoFlags[i] = flag;
                        }
                    }
                    runCursor += len;
                }
                // Check paragraph style runs too if any run has explicit false/true.
                if (isMultiline) {
                    let maxLineH = 0;
                    for (let i = 0; i < node.runs.length; i++) {
                        const r = node.runs[i];
                        const auto = runAutoFlags[i] ?? baseAuto ?? false;
                        r.autoLeading = auto;
                        const fs = r.effectiveFontSize ?? node.fontSizePx;
                        if (auto) {
                            r.leading = round2(Math.max(fs * 1.05, fs * pAutoLeadRatio));
                        }
                        if ((r.leading ?? 0) > maxLineH)
                            maxLineH = r.leading ?? 0;
                    }
                    const isAllAuto = node.runs.length > 0
                        ? node.runs.every(r => r.autoLeading)
                        : Boolean(baseAuto);
                    if (isAllAuto) {
                        node.lineHeightPx = round2(Math.max(node.fontSizePx * 1.05, node.fontSizePx * pAutoLeadRatio));
                    }
                    else if (baseAuto === true && maxLineH > 0) {
                        node.lineHeightPx = round2(maxLineH);
                    }
                    else if (baseAuto === false && node.runs.length === 0 && typeof textData.style?.leading === 'number' && textData.style.leading > 0) {
                        node.lineHeightPx = round2(Math.max(node.fontSizePx * 1.05, Math.min(textData.style.leading * sy * scale, node.fontSizePx * 2.5)));
                    }
                    else if (maxLineH > 0) {
                        node.lineHeightPx = round2(maxLineH);
                    }
                }
                // 4. Non-72 PPI sanity correction (only if fontSizePx is clearly off by ~dpiFactor relative to ink bbox height)
                if (dpiFactor !== 1 && !isMultiline && node.bbox.height > 4 && node.fontSizePx > 0) {
                    const ratio = (node.fontSizePx * dpiFactor) / node.bbox.height;
                    const rawRatio = node.fontSizePx / node.bbox.height;
                    if (Math.abs(ratio - 1) < 0.35 && Math.abs(rawRatio - 1) > 0.45) {
                        node.fontSizePx = round2(node.fontSizePx * dpiFactor);
                        node.lineHeightPx = round2(node.lineHeightPx * dpiFactor);
                        for (const r of node.runs) {
                            if (r.effectiveFontSize !== null)
                                r.effectiveFontSize = round2(r.effectiveFontSize * dpiFactor);
                            if (r.leading !== null)
                                r.leading = round2(r.leading * dpiFactor);
                        }
                    }
                }
                // 5. Non-uniform horizontal stretch (scaleX/scaleY * horizontalScale/verticalScale)
                const hScale = readScaleRatio(textData.style, 'horizontalScale');
                const vScale = readScaleRatio(textData.style, 'verticalScale');
                const stretch = (sx / sy) * (hScale / vScale);
                if (Number.isFinite(stretch) && stretch > 0.2 && stretch < 5 && Math.abs(stretch - 1) > 0.03) {
                    node.stretchX = round2(stretch);
                }
                // 6. Simple text effects (Color Overlay solidFill, dropShadow, stroke)
                const fx = extractTextCssEffects(layer, effectsVisible);
                if (fx.overlayColorHex) {
                    node.colorHex = fx.overlayColorHex;
                    for (const r of node.runs) {
                        if (r.fillColor)
                            r.fillColor = { ...r.fillColor, hex: fx.overlayColorHex };
                    }
                }
                if (fx.textShadowCss)
                    node.textShadowCss = fx.textShadowCss;
                if (fx.textStrokeCss)
                    node.textStrokeCss = fx.textStrokeCss;
                // 7. Tight-ink vertical offset so glyph ink aligns with original PSD bbox.top
                node.inkOffsetYPx = computeInkOffsetY(node.text, node.fontSizePx, node.lineHeightPx, node.bbox.height, node.fontCaps, isMultiline);
                mutated = true;
            }
        }
    }
    if (mutated)
        ir.irSha256 = hashTemplateIR(ir);
    return mutated;
}
//# sourceMappingURL=psd-fidelity.js.map