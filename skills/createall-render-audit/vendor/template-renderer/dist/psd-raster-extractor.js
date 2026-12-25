import { getCompositeImageData, getLayerImageData, getLayerMaskImageData, getLayerRealMaskImageData, initializeCanvas, readPsd, } from 'ag-psd';
import { sha256 } from './hash.js';
import { box, hashTemplateIR, round2 } from './ir-compiler.js';
import { cropRgba, encodePng } from './png-codec.js';
import { enrichTemplateIrFromPsd } from './psd-fidelity.js';
const supported = new Set(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten']);
class UnsafeBackdrop extends Error {
}
function enabled(mask) {
    return mask?.disabled ? undefined : mask;
}
function feathered(mask) {
    return (mask.feather ?? 0) > 0 || Boolean(mask.userMaskFeather) || Boolean(mask.vectorMaskFeather);
}
function effectEnabled(effect) {
    if (Array.isArray(effect))
        return effect.some(effectEnabled);
    return Boolean(effect && typeof effect === 'object' &&
        (!('enabled' in effect) || effect.enabled !== false) && (!('opacity' in effect) || effect.opacity !== 0));
}
function parseRgbColor(color) {
    if (!color || typeof color !== 'object')
        return null;
    if ('r' in color && 'g' in color && 'b' in color) {
        const { r, g, b } = color;
        if ([r, g, b].every(v => typeof v === 'number' && Number.isFinite(v))) {
            return [
                Math.max(0, Math.min(255, Math.round(r))),
                Math.max(0, Math.min(255, Math.round(g))),
                Math.max(0, Math.min(255, Math.round(b))),
            ];
        }
    }
    return null;
}
function canRenderSolidFill(list) {
    if (!list)
        return true;
    for (const sf of list) {
        if (!effectEnabled(sf))
            continue;
        const mode = sf.blendMode ?? 'normal';
        if (!supported.has(mode) || !parseRgbColor(sf.color))
            return false;
    }
    return true;
}
function canRenderStroke(list) {
    if (!list)
        return true;
    for (const st of list) {
        if (!effectEnabled(st))
            continue;
        const size = st.size?.value ?? 0;
        const mode = st.blendMode ?? 'normal';
        if (st.fillType !== 'color' || !supported.has(mode) || !parseRgbColor(st.color) || size <= 0 || size > 16)
            return false;
    }
    return true;
}
function canRenderDropShadow(list, allowShadow) {
    if (!list)
        return true;
    for (const ds of list) {
        if (!effectEnabled(ds))
            continue;
        if (!allowShadow)
            return false;
        const mode = ds.blendMode ?? 'normal';
        const size = ds.size?.value;
        const dist = ds.distance?.value;
        if ((mode !== 'normal' && mode !== 'multiply') || !parseRgbColor(ds.color) ||
            typeof size !== 'number' || !Number.isFinite(size) || size < 0 || size > 48 ||
            typeof dist !== 'number' || !Number.isFinite(dist) || dist < 0 || dist > 64) {
            return false;
        }
    }
    return true;
}
function effectsRisk(layer, effectsVisible) {
    if (!effectsVisible || !layer.effects || layer.effects.disabled)
        return undefined;
    const fx = layer.effects;
    const unsupportedKeys = [
        'innerShadow', 'outerGlow', 'innerGlow', 'bevel', 'satin', 'gradientOverlay', 'patternOverlay',
    ];
    for (const key of unsupportedKeys) {
        if (effectEnabled(fx[key]))
            return 'ACTIVE_EFFECTS';
    }
    const isText = Boolean(layer.text);
    const isBackgroundCandidate = layer.name?.trim() === '背景';
    if (!canRenderSolidFill(fx.solidFill))
        return 'ACTIVE_EFFECTS';
    if (!canRenderStroke(fx.stroke))
        return 'ACTIVE_EFFECTS';
    if (!canRenderDropShadow(fx.dropShadow, !isBackgroundCandidate || isText))
        return 'ACTIVE_EFFECTS';
    return undefined;
}
function dropShadowCssOf(layer, effectsVisible) {
    if (!effectsVisible || !layer.effects || layer.effects.disabled || !Array.isArray(layer.effects.dropShadow))
        return undefined;
    const parts = [];
    for (const ds of layer.effects.dropShadow) {
        if (!effectEnabled(ds))
            continue;
        const rgb = parseRgbColor(ds.color);
        const size = ds.size?.value ?? 0;
        const dist = ds.distance?.value ?? 0;
        const op = ds.opacity ?? 0.75;
        if (!rgb || op <= 0)
            continue;
        const rad = ((ds.angle ?? 120) * Math.PI) / 180;
        const dx = round2(-Math.cos(rad) * dist);
        const dy = round2(Math.sin(rad) * dist);
        // CSS drop-shadow blur radius is roughly half of Photoshop's size.
        const blur = round2(size * 0.5);
        parts.push(`drop-shadow(${dx}px ${dy}px ${blur}px rgba(${rgb[0]},${rgb[1]},${rgb[2]},${round2(op)}))`);
    }
    return parts.length ? parts.join(' ') : undefined;
}
function strokeExpandPad(layer, effectsVisible) {
    if (!effectsVisible || !layer.effects || layer.effects.disabled || !Array.isArray(layer.effects.stroke))
        return 0;
    let pad = 0;
    for (const st of layer.effects.stroke) {
        if (!effectEnabled(st) || st.fillType !== 'color')
            continue;
        const size = st.size?.value ?? 0;
        if (st.position === 'outside')
            pad = Math.max(pad, Math.ceil(size));
        else if (st.position === 'center')
            pad = Math.max(pad, Math.ceil(size / 2));
    }
    return pad;
}
function ownRectangle(layer) {
    const mask = layer.vectorMask;
    if (!mask || mask.disable)
        return true;
    const path = mask.paths[0];
    if (!layer.vectorFill || mask.invert || mask.paths.length !== 1 || !path || path.open ||
        path.operation === 'subtract' || path.knots.length !== 4)
        return false;
    const left = layer.left ?? 0, top = layer.top ?? 0, right = layer.right, bottom = layer.bottom;
    const corners = new Set([`${left},${top}`, `${right},${top}`, `${right},${bottom}`, `${left},${bottom}`]);
    for (const [i, knot] of path.knots.entries()) {
        const [ax, ay, x, y, bx, by] = knot.points;
        const next = path.knots[(i + 1) % 4]?.points;
        if (ax !== x || ay !== y || bx !== x || by !== y || !corners.delete(`${x},${y}`) ||
            (x !== next?.[2] && y !== next?.[3]))
            return false;
    }
    return corners.size === 0;
}
function riskOf(layer, effectsVisible) {
    if (layer.adjustment)
        return 'ADJUSTMENT_LAYER';
    const mask = enabled(layer.mask), realMask = enabled(layer.realMask);
    if (layer.children) {
        if (mask)
            return 'GROUP_MASK';
        if (realMask)
            return 'GROUP_REAL_MASK';
        if (layer.vectorMask && !layer.vectorMask.disable)
            return 'GROUP_VECTOR_MASK';
    }
    else {
        if (mask && feathered(mask))
            return 'USER_MASK_FEATHER';
        if (realMask && feathered(realMask))
            return 'REAL_MASK_FEATHER';
        if (!ownRectangle(layer) && !mask?.fromVectorData && !realMask?.fromVectorData)
            return 'VECTOR_MASK';
    }
    const fxRisk = effectsRisk(layer, effectsVisible);
    if (fxRisk)
        return fxRisk;
    const mode = layer.blendMode ?? 'normal';
    if (layer.children) {
        if (layer.clipping)
            return 'CLIPPED_GROUP';
        if (!['normal', 'pass through'].includes(mode))
            return 'GROUP_BLEND';
    }
    else if (!supported.has(mode))
        return `UNSUPPORTED_BLEND:${mode}`;
    return undefined;
}
function paintOrder(layers, effectsVisible, parent = '', inherited = 1, inheritedRisk, segments = [], ids = new Set()) {
    const out = [];
    let base;
    let hiddenBase = false;
    // ag-psd children are ordered bottom to top. Clipping never crosses a group boundary.
    const occurrences = new Map();
    for (const [i, layer] of layers.entries()) {
        const segment = (layer.name ?? '').trim();
        const path = [parent, segment].filter(Boolean).join('/');
        // P02 counts hidden siblings, too. Only use a derived identity when present in the catalog.
        const name = segment || `(unnamed-${i})`;
        const names = [...segments, name], occ = (occurrences.get(name) ?? 0) + 1;
        occurrences.set(name, occ);
        const stem = layer.id === undefined ? 'N-' + sha256(JSON.stringify({ path: names, occ })).slice(0, 10) : `L-${layer.id}`;
        let catalogId = stem;
        for (let suffix = 2; ids.has(catalogId); suffix++)
            catalogId = stem + '#' + suffix;
        ids.add(catalogId);
        const opacity = inherited * (layer.opacity ?? 1) * (layer.fillOpacity ?? 1);
        const risk = inheritedRisk ?? riskOf(layer, effectsVisible);
        const hidden = layer.hidden || layer.opacity === 0 || (opacity <= 0 && !risk);
        if (!layer.clipping) {
            base = undefined;
            hiddenBase = hidden;
        }
        if (hidden || (layer.clipping && hiddenBase))
            continue;
        const paint = { layer, path, catalogId, opacity, risk, lastScreenIdx: -1 };
        if (layer.clipping) {
            if (!base || base.layer.children || base.layer.text)
                paint.risk = 'UNSUPPORTED_CLIP_BASE';
            else
                paint.clipBase = base;
        }
        else
            base = paint;
        if (layer.children)
            out.push(...paintOrder(layer.children, effectsVisible, path, opacity, paint.risk, names, ids));
        else
            out.push(paint);
    }
    return out;
}
function bounds(data) {
    const top = data.top ?? 0, left = data.left ?? 0;
    const bottom = data.bottom ?? top + (data.imageData?.height ?? 0);
    const right = data.right ?? left + (data.imageData?.width ?? 0);
    return { left, top, right, bottom };
}
function paintBounds(layer) {
    const rect = bounds(layer);
    if (rect.right > rect.left && rect.bottom > rect.top)
        return rect;
    // A shape without a color plane may have an empty layer rectangle and only a mask rectangle.
    for (const mask of [enabled(layer.mask), enabled(layer.realMask)]) {
        if (!mask)
            continue;
        const m = bounds(mask);
        if (m.right > m.left && m.bottom > m.top)
            return m;
    }
    return rect;
}
function overlaps(p, screen, width) {
    const { layer } = p;
    if (layer.adjustment) {
        if (p.clipBase) {
            const cb = paintBounds(p.clipBase.layer);
            return cb.top < screen.sourceBottom && cb.bottom > screen.sourceTop && cb.left < width && cb.right > 0;
        }
        const { bottom, top } = paintBounds(layer);
        if (bottom <= top)
            return true;
    }
    const { left, top, right, bottom } = paintBounds(layer);
    return top < screen.sourceBottom && bottom > screen.sourceTop && left < width && right > 0;
}
function sameTextIdentity(paint, text) {
    if (paint.path !== text.layerPath || !paint.layer.text)
        return false;
    const id = paint.layer.id;
    if (text.sourceLayerId !== null)
        return id === text.sourceLayerId;
    if (/^L-\d+$/.test(text.layerId))
        return text.layerId === `L-${id}`;
    return id === undefined;
}
function matchesText(visible, text) {
    const hits = visible.filter(p => sameTextIdentity(p, text));
    if (hits.length !== 1 || !hits[0])
        throw new UnsafeBackdrop(`AMBIGUOUS_OR_MISSING_TEXT:${text.layerId}`);
    return hits[0];
}
function rgba(pixels, width, height) {
    if (!pixels || pixels.width !== width || pixels.height !== height ||
        !(pixels.data instanceof Uint8Array || pixels.data instanceof Uint8ClampedArray) ||
        pixels.data.length !== width * height * 4)
        throw new UnsafeBackdrop('MISSING_OR_INVALID_IMAGE_DATA');
    return pixels.data;
}
function blend(mode, d, s) {
    switch (mode) {
        case 'normal': return s;
        case 'multiply': return d * s;
        case 'screen': return d + s - d * s;
        case 'overlay': return d <= 0.5 ? 2 * d * s : 1 - 2 * (1 - d) * (1 - s);
        case 'darken': return Math.min(d, s);
        case 'lighten': return Math.max(d, s);
        default: throw new UnsafeBackdrop(`UNSUPPORTED_BLEND:${mode}`);
    }
}
function paintPixel(dest, to, src, from, sa, mode, clipped) {
    const da = (dest[to + 3] ?? 0) / 255;
    if (!sa || (clipped && !da))
        return;
    // Within a clipping stack, child paint changes color but never expands the base's coverage.
    const alpha = clipped ? da : sa + da * (1 - sa);
    for (let channel = 0; channel < 3; channel++) {
        const s = (src[from + channel] ?? 0) / 255, d = (dest[to + channel] ?? 0) / 255;
        const mixed = blend(mode, d, s);
        const color = clipped ? sa * mixed + (1 - sa) * d
            : (sa * ((1 - da) * s + da * mixed) + (1 - sa) * da * d) / alpha;
        dest[to + channel] = Math.round(255 * color);
    }
    dest[to + 3] = Math.round(255 * alpha);
}
function hasChannel(layer, id) {
    return Boolean(layer.rawData?.channels.some(c => c.id === id && c.data?.byteLength));
}
function maskSampler(p, channel, options) {
    const { layer } = p;
    const mask = enabled(channel === -2 ? layer.mask : layer.realMask);
    if (!mask)
        return undefined;
    const { left, top, right, bottom } = bounds(mask);
    const w = right - left, h = bottom - top;
    // ag-psd normalizes density bytes to [0,1] and stores both masks' parameters on the primary mask.
    const vectorDensity = mask.vectorMaskDensity ?? layer.mask?.vectorMaskDensity;
    const userDensity = mask.userMaskDensity ?? (layer.mask?.fromVectorData ? layer.mask.userMaskDensity : undefined);
    const density = mask.density ?? (mask.fromVectorData
        ? vectorDensity ?? (layer.realMask ? undefined : userDensity)
        : userDensity) ?? 1;
    const d = density >= 0 && density <= 1 ? density : 1;
    const outside = 1 - d + d * (mask.defaultColor ?? 0) / 255;
    if (w <= 0 || h <= 0)
        return () => outside;
    if (!mask.imageData) {
        if (!hasChannel(layer, channel))
            throw new UnsafeBackdrop('MISSING_MASK_DATA');
        mask.imageData = channel === -2 ? getLayerMaskImageData(layer) : getLayerRealMaskImageData(layer);
        if (!mask.imageData)
            throw new UnsafeBackdrop('MISSING_MASK_DATA');
        options.onMaskCache?.(p.path, channel, 'decode');
    }
    const { data, width, height } = mask.imageData;
    const stride = data.length / (w * h);
    if (width !== w || height !== h || ![1, 3, 4].includes(stride) ||
        !(data instanceof Uint8Array || data instanceof Uint8ClampedArray))
        throw new UnsafeBackdrop('MISSING_MASK_DATA');
    return (x, y) => {
        if (x < left || x >= right || y < top || y >= bottom)
            return outside;
        const sample = data[((y - top) * w + x - left) * stride] ?? 0;
        return 1 - d + d * sample / 255;
    };
}
function releasePixels(p, options) {
    delete p.layer.imageData;
    for (const channel of [-2, -3]) {
        const mask = channel === -2 ? p.layer.mask : p.layer.realMask;
        if (!mask?.imageData)
            continue;
        delete mask.imageData;
        options.onMaskCache?.(p.path, channel, 'release');
    }
}
function applySolidFillEffect(target, layer, effectsVisible) {
    if (!effectsVisible || !layer.effects || layer.effects.disabled || !Array.isArray(layer.effects.solidFill))
        return;
    for (const sf of layer.effects.solidFill) {
        if (!effectEnabled(sf))
            continue;
        const rgb = parseRgbColor(sf.color);
        const op = sf.opacity ?? 1;
        const mode = sf.blendMode ?? 'normal';
        if (!rgb || op <= 0)
            continue;
        const px = target.pixels;
        for (let i = 0; i < px.length; i += 4) {
            const a = px[i + 3] ?? 0;
            if (!a)
                continue;
            for (let c = 0; c < 3; c++) {
                const d = (px[i + c] ?? 0) / 255;
                const s = (rgb[c] ?? 0) / 255;
                const mixed = blend(mode, d, s);
                px[i + c] = Math.round(255 * (op * mixed + (1 - op) * d));
            }
        }
    }
}
function applyStrokeEffect(target, layer, effectsVisible) {
    if (!effectsVisible || !layer.effects || layer.effects.disabled || !Array.isArray(layer.effects.stroke))
        return;
    const { width: w, height: h, pixels } = target;
    for (const st of layer.effects.stroke) {
        if (!effectEnabled(st) || st.fillType !== 'color')
            continue;
        const rgb = parseRgbColor(st.color);
        const size = st.size?.value ?? 0;
        const op = st.opacity ?? 1;
        const mode = st.blendMode ?? 'normal';
        const pos = st.position ?? 'outside';
        if (!rgb || size <= 0 || op <= 0)
            continue;
        const alphaSnap = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++)
            alphaSnap[i] = pixels[i * 4 + 3] ?? 0;
        const rOuter = pos === 'inside' ? 0 : pos === 'center' ? size / 2 : size;
        const rInner = pos === 'outside' ? 0 : pos === 'center' ? size / 2 : size;
        const rMax = Math.ceil(Math.max(rOuter, rInner));
        const offsets = [];
        for (let dy = -rMax; dy <= rMax; dy++) {
            for (let dx = -rMax; dx <= rMax; dx++) {
                const d = Math.hypot(dx, dy);
                if (d > 0 && d <= rMax + 0.5)
                    offsets.push([dx, dy, d]);
            }
        }
        const srcColor = Uint8ClampedArray.of(rgb[0], rgb[1], rgb[2], 255);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const idx = y * w + x;
                const selfA = alphaSnap[idx] ?? 0;
                let coverage = 0;
                if (rOuter > 0 && selfA < 255) {
                    let best = 0;
                    for (const [dx, dy, d] of offsets) {
                        if (d > rOuter + 0.5)
                            continue;
                        const nx = x + dx, ny = y + dy;
                        if (nx < 0 || nx >= w || ny < 0 || ny >= h)
                            continue;
                        const na = alphaSnap[ny * w + nx] ?? 0;
                        if (na > 0) {
                            const aa = d <= rOuter ? 1 : Math.max(0, 1 - (d - rOuter));
                            best = Math.max(best, (na / 255) * aa);
                            if (best >= 0.999)
                                break;
                        }
                    }
                    coverage = Math.max(coverage, best * (1 - selfA / 255));
                }
                if (rInner > 0 && selfA > 0) {
                    let nearEmpty = 0;
                    for (const [dx, dy, d] of offsets) {
                        if (d > rInner + 0.5)
                            continue;
                        const nx = x + dx, ny = y + dy;
                        const na = nx < 0 || nx >= w || ny < 0 || ny >= h ? 0 : (alphaSnap[ny * w + nx] ?? 0);
                        if (na < 255) {
                            const aa = d <= rInner ? 1 : Math.max(0, 1 - (d - rInner));
                            nearEmpty = Math.max(nearEmpty, (1 - na / 255) * aa);
                            if (nearEmpty >= 0.999)
                                break;
                        }
                    }
                    coverage = Math.max(coverage, nearEmpty * (selfA / 255));
                }
                if (coverage > 0.005) {
                    paintPixel(pixels, idx * 4, srcColor, 0, Math.min(1, coverage * op), mode, false);
                }
            }
        }
    }
}
/** Restores an inside/center vectorStroke border on a clipping base (e.g. G03 L-7 white circular ring). */
function restoreClippingVectorStroke(target, basePixels, baseLayer) {
    const vs = baseLayer.vectorStroke;
    if (!vs?.strokeEnabled || vs.content?.type !== 'color')
        return;
    const strokeRgb = parseRgbColor(vs.content.color);
    const lw = vs.lineWidth?.value ?? 0;
    if (!strokeRgb || lw <= 0 || lw > 24)
        return;
    const { width: w, height: h, pixels } = target;
    const r = Math.ceil(lw) + 1;
    const offsets = [];
    for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
            if (dx * dx + dy * dy <= (lw + 1.5) * (lw + 1.5))
                offsets.push([dx, dy]);
        }
    }
    const colorDist = (i) => Math.abs((basePixels[i] ?? 0) - strokeRgb[0]) +
        Math.abs((basePixels[i + 1] ?? 0) - strokeRgb[1]) +
        Math.abs((basePixels[i + 2] ?? 0) - strokeRgb[2]);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const idx = y * w + x;
            const off = idx * 4;
            const a = basePixels[off + 3] ?? 0;
            if (a < 32 || colorDist(off) > 72)
                continue;
            let nearEdge = false;
            for (const [dx, dy] of offsets) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || nx >= w || ny < 0 || ny >= h || (basePixels[(ny * w + nx) * 4 + 3] ?? 0) < 200) {
                    nearEdge = true;
                    break;
                }
            }
            if (!nearEdge)
                continue;
            pixels[off] = basePixels[off];
            pixels[off + 1] = basePixels[off + 1];
            pixels[off + 2] = basePixels[off + 2];
            pixels[off + 3] = Math.max(pixels[off + 3] ?? 0, a);
        }
    }
}
function paintLayerAt(p, target, options) {
    const { layer } = p;
    const { left, top, right, bottom } = paintBounds(layer);
    const w = right - left, h = bottom - top;
    const x0 = Math.max(target.x, left), x1 = Math.min(target.x + target.width, right);
    const y0 = Math.max(target.y, top), y1 = Math.min(target.y + target.height, bottom);
    if (x1 <= x0 || y1 <= y0)
        return;
    // Empty RGB channels otherwise decode to an invented black plane. Only a masked solid fill supplies its own color.
    const missingRgb = !layer.imageData && ![0, 1, 2].every(id => hasChannel(layer, id));
    let src;
    if (missingRgb) {
        const fill = layer.vectorFill;
        if (!(enabled(layer.mask) || enabled(layer.realMask)) || fill?.type !== 'color' || !('r' in fill.color)) {
            throw new UnsafeBackdrop('MISSING_OR_INVALID_IMAGE_DATA');
        }
        const { r, g, b } = fill.color;
        src = Uint8ClampedArray.of(r, g, b, 255);
    }
    else {
        if (!layer.imageData) {
            options.onLayerDecode?.(p.path);
            layer.imageData = getLayerImageData(layer);
        }
        src = rgba(layer.imageData, w, h);
    }
    const mask = maskSampler(p, -2, options), realMask = maskSampler(p, -3, options);
    const mode = layer.blendMode ?? 'normal';
    const opacity = p.clipBase ? (layer.opacity ?? 1) * (layer.fillOpacity ?? 1) : p.opacity;
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const from = missingRgb ? 0 : ((y - top) * w + x - left) * 4;
            const to = ((y - target.y) * target.width + x - target.x) * 4;
            let sa = ((src[from + 3] ?? 0) / 255) * opacity;
            if (mask)
                sa *= mask(x, y);
            if (realMask)
                sa *= realMask(x, y);
            paintPixel(target.pixels, to, src, from, sa, mode, Boolean(p.clipBase));
        }
    }
}
function isCanvasBackground(p, entry, screenWidth, screenHeight, target) {
    if (p.layer.text || p.layer.clipping || p.layer.vectorFill || p.layer.placedLayer || p.opacity !== 1)
        return false;
    if (entry?.kind === 'SMART_OBJECT' || entry?.isImageSlotCandidate)
        return false;
    const coversScreen = target.width * target.height >= screenWidth * screenHeight * 0.98;
    const namedBg = entry?.kind === 'CANVAS_BACKGROUND' || entry?.renderRole === 'BACKGROUND' || p.layer.name?.trim() === '背景';
    if (!namedBg && !coversScreen)
        return false;
    // A nominally opaque layer can still have an alpha channel or a partially transparent mask.
    for (let i = 3; i < target.pixels.length; i += 4)
        if (target.pixels[i] !== 255)
            return false;
    return true;
}
function hasInk(pixels) {
    for (let i = 3; i < pixels.length; i += 4)
        if (pixels[i])
            return true;
    return false;
}
function nonWhiteInkRatio(pixels) {
    const total = pixels.length / 4;
    if (!total)
        return 0;
    let nonWhite = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        const a = pixels[i + 3] ?? 0;
        if (a <= 10)
            continue;
        if ((pixels[i] ?? 255) < 245 || (pixels[i + 1] ?? 255) < 245 || (pixels[i + 2] ?? 255) < 245) {
            nonWhite++;
        }
    }
    return nonWhite / total;
}
function sampleColorProfile(pixels, w, h) {
    const total = w * h;
    if (!total)
        return { lightRatio: 1, fineBuckets: 0, chromBuckets: 0 };
    let lightNeutral = 0;
    let opaque = 0;
    const fine = new Set();
    const chrom = new Set();
    const step = Math.max(1, Math.floor(Math.sqrt(total / 4000)));
    let sampled = 0;
    for (let y = 0; y < h; y += step) {
        for (let x = 0; x < w; x += step) {
            const i = (y * w + x) * 4;
            const a = pixels[i + 3] ?? 0;
            sampled++;
            if (a <= 16) {
                lightNeutral++;
                continue;
            }
            opaque++;
            const r = pixels[i] ?? 0, g = pixels[i + 1] ?? 0, b = pixels[i + 2] ?? 0;
            const spread = Math.max(r, g, b) - Math.min(r, g, b);
            if (r >= 220 && g >= 220 && b >= 220 && spread <= 16)
                lightNeutral++;
            if (r < 245 || g < 245 || b < 245) {
                fine.add(((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3));
                if (spread > 14)
                    chrom.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
            }
        }
    }
    if (!sampled || !opaque)
        return { lightRatio: 1, fineBuckets: 0, chromBuckets: 0 };
    return { lightRatio: lightNeutral / sampled, fineBuckets: fine.size, chromBuckets: chrom.size };
}
function isFlatLineArtOrUiCard(profile, w, h) {
    // Monochrome line-art, gray tables, washcare diagrams, disclaimer strips on light backgrounds.
    if (profile.lightRatio >= 0.35 && profile.fineBuckets <= 35 && profile.chromBuckets <= 2)
        return true;
    // Wide flat title banners (e.g. red/yellow strip 790x67).
    if (w / h >= 4.0 && profile.fineBuckets <= 70)
        return true;
    return false;
}
function classify(layer, entry, children, w, h, pixels, overlayTextCount, canvasWidth, canvasHeight) {
    const realCanvas = Math.min(canvasWidth, canvasHeight) >= 100;
    if (children || entry?.kind === 'CLIPPING_MASK_CONTAINER') {
        if (realCanvas && Math.min(w, h) < 50)
            return { slotKind: 'DECORATION', slotSource: 'DECORATIVE_RASTER' };
        return { slotKind: 'IMAGE_SLOT', slotSource: 'CLIPPING_STACK' };
    }
    // Vector shapes without clipped children are UI cards/bars/borders, never photo swap slots.
    if (layer.vectorFill || entry?.kind === 'VECTOR_SHAPE') {
        return { slotKind: 'DECORATION', slotSource: 'VECTOR_SHAPE' };
    }
    if (entry?.kind === 'SMART_OBJECT' || layer.placedLayer) {
        if (!realCanvas || (Math.min(w, h) >= 60 && w * h >= 10000))
            return { slotKind: 'IMAGE_SLOT', slotSource: 'SMART_OBJECT' };
        return { slotKind: 'DECORATION', slotSource: 'DECORATIVE_RASTER' };
    }
    if (entry?.isImageSlotCandidate) {
        if (!realCanvas || Math.min(w, h) >= 60)
            return { slotKind: 'IMAGE_SLOT', slotSource: 'BUCKET_B_SLOT' };
        return { slotKind: 'DECORATION', slotSource: 'DECORATIVE_RASTER' };
    }
    if (entry?.renderRole === 'DECORATION' || Math.min(w, h) < 90 || w * h < 20000) {
        return { slotKind: 'DECORATION', slotSource: 'DECORATIVE_RASTER' };
    }
    if (nonWhiteInkRatio(pixels) < 0.02) {
        return { slotKind: 'DECORATION', slotSource: 'DECORATIVE_RASTER' };
    }
    const profile = sampleColorProfile(pixels, w, h);
    if (isFlatLineArtOrUiCard(profile, w, h)) {
        return { slotKind: 'DECORATION', slotSource: 'DECORATIVE_RASTER' };
    }
    const textLimit = profile.chromBuckets >= 30 ? 8 : 3;
    if (overlayTextCount >= textLimit) {
        return { slotKind: 'DECORATION', slotSource: 'DECORATIVE_RASTER' };
    }
    return { slotKind: 'IMAGE_SLOT', slotSource: 'PHOTO_RASTER' };
}
function detectGutterModes(pixels, w, h) {
    let transparent = 0, total = 0;
    const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 4000)));
    for (let y = 0; y < h; y += step) {
        for (let x = 0; x < w; x += step) {
            total++;
            if ((pixels[(y * w + x) * 4 + 3] ?? 0) <= 8)
                transparent++;
        }
    }
    return transparent / Math.max(1, total) >= 0.01 ? ['TRANSPARENT', 'WHITE'] : ['WHITE'];
}
function isGutterPixel(pixels, idx, mode) {
    const a = pixels[idx + 3] ?? 0;
    if (mode === 'TRANSPARENT')
        return a <= 8;
    return a >= 250 && (pixels[idx] ?? 0) >= 245 && (pixels[idx + 1] ?? 0) >= 245 && (pixels[idx + 2] ?? 0) >= 245;
}
function trimRect(pixels, fullW, rect, mode) {
    let { x, y, w, h } = rect;
    const xEnd = x + w, yEnd = y + h;
    const rowGutter = (ry) => {
        let g = 0;
        for (let rx = x; rx < xEnd; rx++)
            if (isGutterPixel(pixels, (ry * fullW + rx) * 4, mode))
                g++;
        return g / Math.max(1, w) >= 0.995;
    };
    const colGutter = (rx) => {
        let g = 0;
        for (let ry = y; ry < yEnd; ry++)
            if (isGutterPixel(pixels, (ry * fullW + rx) * 4, mode))
                g++;
        return g / Math.max(1, h) >= 0.995;
    };
    while (h > 0 && rowGutter(y)) {
        y++;
        h--;
    }
    while (h > 0 && rowGutter(y + h - 1)) {
        h--;
    }
    while (w > 0 && colGutter(x)) {
        x++;
        w--;
    }
    while (w > 0 && colGutter(x + w - 1)) {
        w--;
    }
    if (w < 130 || h < 130)
        return null;
    let content = 0;
    for (let ry = y; ry < y + h; ry++) {
        for (let rx = x; rx < x + w; rx++) {
            if (!isGutterPixel(pixels, (ry * fullW + rx) * 4, mode))
                content++;
        }
    }
    if (content / (w * h) < 0.25)
        return null;
    return { x, y, w, h };
}
function splitBands(pixels, fullW, rect, mode, axis, minBand) {
    const len = axis === 'HORIZONTAL' ? rect.h : rect.w;
    const cross = axis === 'HORIZONTAL' ? rect.w : rect.h;
    const isBand = (k) => {
        let g = 0;
        if (axis === 'HORIZONTAL') {
            const ry = rect.y + k;
            for (let rx = rect.x; rx < rect.x + rect.w; rx++)
                if (isGutterPixel(pixels, (ry * fullW + rx) * 4, mode))
                    g++;
        }
        else {
            const rx = rect.x + k;
            for (let ry = rect.y; ry < rect.y + rect.h; ry++)
                if (isGutterPixel(pixels, (ry * fullW + rx) * 4, mode))
                    g++;
        }
        return g / Math.max(1, cross) >= 0.995;
    };
    const pieces = [];
    let inGap = false;
    let gapStart = 0;
    let segStart = 0;
    let seenContent = false;
    for (let k = 0; k < len; k++) {
        const g = isBand(k);
        if (!g) {
            if (!seenContent) {
                segStart = k;
                seenContent = true;
                inGap = false;
            }
            else if (inGap) {
                if (k - gapStart >= minBand) {
                    const sub = axis === 'HORIZONTAL'
                        ? { x: rect.x, y: rect.y + segStart, w: rect.w, h: gapStart - segStart }
                        : { x: rect.x + segStart, y: rect.y, w: gapStart - segStart, h: rect.h };
                    pieces.push(sub);
                    segStart = k;
                }
                inGap = false;
            }
        }
        else if (seenContent && !inGap) {
            inGap = true;
            gapStart = k;
        }
    }
    const endPos = inGap ? gapStart : len;
    if (seenContent && endPos > segStart) {
        const sub = axis === 'HORIZONTAL'
            ? { x: rect.x, y: rect.y + segStart, w: rect.w, h: endPos - segStart }
            : { x: rect.x + segStart, y: rect.y, w: endPos - segStart, h: rect.h };
        pieces.push(sub);
    }
    return pieces.length >= 2 ? pieces : null;
}
function splitPhotoCollageByGutters(pixels, w, h, mode) {
    const results = [];
    const visit = (raw, depth) => {
        const trimmed = trimRect(pixels, w, raw, mode);
        if (!trimmed)
            return;
        if (depth >= 3) {
            results.push(trimmed);
            return;
        }
        const hSplit = splitBands(pixels, w, trimmed, mode, 'HORIZONTAL', 14);
        if (hSplit) {
            const checked = hSplit.map(p => trimRect(pixels, w, p, mode));
            if (checked.length >= 2 && checked.every((c) => c !== null)) {
                for (const c of checked)
                    visit(c, depth + 1);
                return;
            }
        }
        const vSplit = splitBands(pixels, w, trimmed, mode, 'VERTICAL', 6);
        if (vSplit) {
            const checked = vSplit.map(p => trimRect(pixels, w, p, mode));
            if (checked.length >= 2 && checked.every((c) => c !== null)) {
                for (const c of checked)
                    visit(c, depth + 1);
                return;
            }
        }
        results.push(trimmed);
    };
    visit({ x: 0, y: 0, w, h }, 0);
    return results;
}
function cleanBand(order, screen, idx, ir, widthPx, effectsVisible, options) {
    const width = ir.sourceCanvasWidth, height = screen.sourceBottom - screen.sourceTop;
    const visible = order.filter(p => overlaps(p, screen, width));
    if (!visible.length)
        throw new UnsafeBackdrop('NO_VISIBLE_LAYER_DATA');
    const excluded = new Map();
    for (const t of screen.textNodes) {
        const hit = matchesText(visible, t);
        if (excluded.has(hit))
            throw new UnsafeBackdrop(`AMBIGUOUS_OR_MISSING_TEXT:${t.layerId}`);
        excluded.set(hit, t);
    }
    const clips = new Map();
    for (const p of visible)
        if (p.clipBase) {
            const children = clips.get(p.clipBase) ?? [];
            children.push(p);
            clips.set(p.clipBase, children);
        }
    for (const p of visible) {
        if (p.risk)
            throw new UnsafeBackdrop(`${p.risk}:${p.path}`);
        if (p.layer.text && !excluded.has(p) && p.layer.text.text.trim())
            throw new UnsafeBackdrop(`UNMATCHED_TEXT:${p.path}`);
        if (p.layer.text && (clips.has(p) || p.clipBase))
            throw new UnsafeBackdrop('CLIPPED_TEXT');
    }
    let backdrop;
    let hasFlattenedBackdrop = false;
    const canvas = () => backdrop ??= new Uint8Array(width * height * 4);
    const items = [];
    const treeScale = ir.widthTrees[widthPx]?.scale ?? 1;
    const textCenters = screen.textNodes
        .filter(t => t.overlayMode === 'DOM_TEXT')
        .map(t => ({
        cx: (t.bbox.left + t.bbox.right) / 2 / treeScale,
        cy: (t.bbox.top + t.bbox.bottom) / 2 / treeScale,
    }));
    const countOverlayTexts = (localBbox, laterIndex) => {
        void laterIndex;
        let count = 0;
        for (const tc of textCenters) {
            if (tc.cx >= localBbox.left && tc.cx <= localBbox.right && tc.cy >= localBbox.top && tc.cy <= localBbox.bottom) {
                count++;
            }
        }
        return count;
    };
    function paint(p, target) {
        try {
            paintLayerAt(p, target, options);
        }
        finally {
            if (p.lastScreenIdx === idx)
                releasePixels(p, options);
        }
    }
    for (const p of visible) {
        const { layer } = p;
        if (layer.text) {
            const text = excluded.get(p);
            if (text)
                items.push({ kind: 'TEXT', layerId: text.layerId });
            continue;
        }
        if (p.clipBase)
            continue;
        const children = clips.get(p) ?? [];
        const rect = paintBounds(layer);
        const pad = strokeExpandPad(layer, effectsVisible);
        const x = Math.max(0, rect.left - pad), y = Math.max(screen.sourceTop, rect.top - pad);
        const right = Math.min(width, rect.right + pad), bottom = Math.min(screen.sourceBottom, rect.bottom + pad);
        const w = right - x, h = bottom - y;
        if (w <= 0 || h <= 0)
            continue;
        const entry = ir.layerCatalog?.[p.catalogId];
        const target = { x, y, width: w, height: h, pixels: new Uint8Array(w * h * 4) };
        paint(p, target);
        const baseSnap = children.length && layer.vectorStroke?.strokeEnabled ? new Uint8Array(target.pixels) : undefined;
        for (const child of children)
            paint(child, target);
        if (baseSnap)
            restoreClippingVectorStroke(target, baseSnap, layer);
        applySolidFillEffect(target, layer, effectsVisible);
        applyStrokeEffect(target, layer, effectsVisible);
        if (!hasInk(target.pixels))
            continue;
        // Moving a later layer to z=0 would silently change the author's stacking order.
        if (!items.length && !hasFlattenedBackdrop && !children.length && isCanvasBackground(p, entry, width, height, target)) {
            hasFlattenedBackdrop = true;
            const mode = layer.blendMode ?? 'normal';
            if (!backdrop && w === width && h === height)
                backdrop = target.pixels;
            else {
                const dest = canvas();
                for (let row = 0; row < h; row++) {
                    const to = ((row + y - screen.sourceTop) * width + x) * 4, from = row * w * 4;
                    if (mode === 'normal')
                        dest.set(target.pixels.subarray(from, from + w * 4), to);
                    else
                        for (let dx = 0; dx < w * 4; dx += 4)
                            paintPixel(dest, to + dx, target.pixels, from + dx, 1, mode, false);
                }
            }
            continue;
        }
        const localBbox = box(x, y - screen.sourceTop, right, bottom - screen.sourceTop);
        const layerId = entry ? p.catalogId : layer.id === undefined ? `S${screen.screenIndex}-Z${items.length + 1}` : `L-${layer.id}`;
        const overlayTextCount = countOverlayTexts(localBbox, items.length);
        const cls = classify(layer, entry, children.length, w, h, target.pixels, overlayTextCount, width, ir.sourceCanvasHeight);
        const filterCss = dropShadowCssOf(layer, effectsVisible);
        items.push({
            kind: 'RASTER',
            item: {
                layerId, sourceLayerId: layer.id ?? null, layerPath: p.path, layerName: layer.name?.trim() ?? '',
                ...cls, bbox: localBbox, blendMode: layer.blendMode ?? 'normal',
                pixels: target.pixels, w, h, clippedChildCount: children.length,
                ...(filterCss ? { filterCss } : {}),
            },
        });
    }
    // Cull raster layers >= 99.5% covered by opaque normal-blend layers above them (eliminates ghost slots like G03 L-3 / G08 L-32).
    const opaqueCover = new Uint8Array(width * height);
    const surviving = [];
    const realCanvasCull = Math.min(width, ir.sourceCanvasHeight) >= 100;
    for (let i = items.length - 1; i >= 0; i--) {
        const entry = items[i];
        if (entry.kind === 'TEXT') {
            surviving.push(entry);
            continue;
        }
        const { item } = entry;
        if (realCanvasCull) {
            let nonTransparent = 0, covered = 0;
            for (let ry = 0; ry < item.h; ry++) {
                const sy = item.bbox.top + ry;
                if (sy < 0 || sy >= height)
                    continue;
                for (let rx = 0; rx < item.w; rx++) {
                    const sx = item.bbox.left + rx;
                    if (sx < 0 || sx >= width)
                        continue;
                    const a = item.pixels[(ry * item.w + rx) * 4 + 3] ?? 0;
                    if (a <= 8)
                        continue;
                    nonTransparent++;
                    if (opaqueCover[sy * width + sx])
                        covered++;
                }
            }
            if (nonTransparent > 0 && covered / nonTransparent >= 0.995) {
                continue;
            }
            if (item.blendMode === 'normal') {
                for (let ry = 0; ry < item.h; ry++) {
                    const sy = item.bbox.top + ry;
                    if (sy < 0 || sy >= height)
                        continue;
                    for (let rx = 0; rx < item.w; rx++) {
                        const sx = item.bbox.left + rx;
                        if (sx < 0 || sx >= width)
                            continue;
                        if ((item.pixels[(ry * item.w + rx) * 4 + 3] ?? 0) === 255) {
                            opaqueCover[sy * width + sx] = 1;
                        }
                    }
                }
            }
        }
        surviving.push(entry);
    }
    surviving.reverse();
    // Losslessly split single-layer photo collages along pure white/transparent gutters & trim wide white borders.
    const expanded = [];
    for (const entry of surviving) {
        if (entry.kind !== 'RASTER') {
            expanded.push(entry);
            continue;
        }
        const { item } = entry;
        if (item.slotKind !== 'IMAGE_SLOT' || item.slotSource !== 'PHOTO_RASTER' ||
            item.blendMode !== 'normal' || (item.w < 280 && item.h < 280)) {
            expanded.push(entry);
            continue;
        }
        const modes = detectGutterModes(item.pixels, item.w, item.h);
        let mode = modes[0];
        let rects = splitPhotoCollageByGutters(item.pixels, item.w, item.h, mode);
        if (rects.length < 2 && modes[1]) {
            const alt = splitPhotoCollageByGutters(item.pixels, item.w, item.h, modes[1]);
            if (alt.length >= 2) {
                mode = modes[1];
                rects = alt;
            }
        }
        if (rects.length >= 2) {
            // Preserve gutter pixels losslessly by emitting a backing layer with only non-sub-rect pixels if opaque.
            if (mode === 'WHITE') {
                const maskCopy = new Uint8Array(item.pixels);
                for (const r of rects) {
                    for (let ry = r.y; ry < r.y + r.h; ry++) {
                        for (let rx = r.x; rx < r.x + r.w; rx++) {
                            maskCopy[(ry * item.w + rx) * 4 + 3] = 0;
                        }
                    }
                }
                if (hasInk(maskCopy)) {
                    expanded.push({
                        kind: 'RASTER',
                        item: {
                            ...item,
                            layerId: `${item.layerId}__gutter`,
                            slotKind: 'DECORATION',
                            slotSource: 'DECORATIVE_RASTER',
                            pixels: maskCopy,
                        },
                    });
                }
            }
            for (const [pi, r] of rects.entries()) {
                const cropped = cropRgba(item.pixels, item.w, item.h, r.x, r.y, r.w, r.h);
                expanded.push({
                    kind: 'RASTER',
                    item: {
                        ...item,
                        layerId: `${item.layerId}#${pi + 1}`,
                        bbox: box(item.bbox.left + r.x, item.bbox.top + r.y, item.bbox.left + r.x + r.w, item.bbox.top + r.y + r.h),
                        pixels: cropped,
                        w: r.w,
                        h: r.h,
                    },
                });
            }
            continue;
        }
        // Single photo with wide uniform white/transparent border (>= 20px on any side): trim tight for clean slot box.
        if (rects.length === 1) {
            const r = rects[0];
            const maxTrim = Math.max(r.x, r.y, item.w - (r.x + r.w), item.h - (r.y + r.h));
            if (maxTrim >= 20) {
                if (mode === 'WHITE') {
                    const borderCopy = new Uint8Array(item.pixels);
                    for (let ry = r.y; ry < r.y + r.h; ry++) {
                        for (let rx = r.x; rx < r.x + r.w; rx++) {
                            borderCopy[(ry * item.w + rx) * 4 + 3] = 0;
                        }
                    }
                    if (hasInk(borderCopy)) {
                        expanded.push({
                            kind: 'RASTER',
                            item: {
                                ...item,
                                layerId: `${item.layerId}__border`,
                                slotKind: 'DECORATION',
                                slotSource: 'DECORATIVE_RASTER',
                                pixels: borderCopy,
                            },
                        });
                    }
                }
                expanded.push({
                    kind: 'RASTER',
                    item: {
                        ...item,
                        bbox: box(item.bbox.left + r.x, item.bbox.top + r.y, item.bbox.left + r.x + r.w, item.bbox.top + r.y + r.h),
                        pixels: cropRgba(item.pixels, item.w, item.h, r.x, r.y, r.w, r.h),
                        w: r.w,
                        h: r.h,
                    },
                });
                continue;
            }
        }
        expanded.push(entry);
    }
    const layers = [], textZOrder = {};
    let nextZ = 1;
    for (const entry of expanded) {
        if (entry.kind === 'TEXT') {
            textZOrder[entry.layerId] = nextZ++;
            continue;
        }
        const { item } = entry;
        const zIndex = nextZ++;
        const png = encodePng(item.w, item.h, item.pixels);
        layers.push({
            layerId: item.layerId,
            sourceLayerId: item.sourceLayerId,
            layerPath: item.layerPath,
            layerName: item.layerName,
            slotKind: item.slotKind,
            slotSource: item.slotSource,
            zIndex,
            opacity: 1,
            blendMode: item.blendMode,
            bbox: item.bbox,
            png,
            sha256: sha256(png),
            clippedChildCount: item.clippedChildCount,
            ...(item.filterCss ? { filterCss: item.filterCss } : {}),
        });
    }
    return { pixels: canvas(), layers, textZOrder };
}
function compositeBand(psd, screen) {
    psd.imageData ??= getCompositeImageData(psd);
    if (!psd.imageData)
        throw new Error('Missing original PSD composite imageData');
    return cropRgba(rgba(psd.imageData, psd.width, psd.height), psd.width, psd.height, 0, screen.sourceTop, psd.width, screen.sourceBottom - screen.sourceTop);
}
function edgeColor(bytes, width, fallback) {
    const totals = [0, 0, 0];
    let count = 0;
    for (let i = 0; i < bytes.length; i += width * 4) {
        for (const k of [i, i + (width - 1) * 4]) {
            if (bytes[k + 3] !== 255)
                continue;
            for (let c = 0; c < 3; c++)
                totals[c] = (totals[c] ?? 0) + (bytes[k + c] ?? 0);
            count++;
        }
    }
    return !count ? fallback : '#' + totals.map(v => Math.round(v / count).toString(16).padStart(2, '0')).join('');
}
function protect(ir, screenIndex, reason) {
    const original = ir.widthTrees[750]?.screens.find(s => s.screenIndex === screenIndex);
    if (!original || original.renderMode === 'STATIC_PROTECTED')
        return;
    ir.degradationSummary[original.renderMode]--;
    ir.degradationSummary.STATIC_PROTECTED++;
    for (const tree of Object.values(ir.widthTrees)) {
        const screen = tree.screens.find(s => s.screenIndex === screenIndex);
        if (!screen)
            continue;
        screen.renderMode = 'STATIC_PROTECTED';
        screen.degradationReasons.push(reason);
        // IR may have been round-tripped through JSON, losing shared object identities.
        for (const node of [...screen.nodes, ...screen.textNodes])
            if (node.kind === 'TEXT') {
                node.renderVisibleInDom = false;
                node.overlayMode = 'BACKDROP_PROTECTED';
            }
    }
}
export function extractPsdScreenBackdrops(psdBuffer, ir, width, options = {}) {
    const tree = ir.widthTrees[width];
    if (ir.sourceType !== 'PSD' || ir.status !== 'READY' || !tree)
        throw new Error('Expected READY PSD tree');
    if (/^[\da-f]{64}$/i.test(ir.sourceDigest) && sha256(psdBuffer) !== ir.sourceDigest.toLowerCase()) {
        throw new Error('PSD source digest mismatch');
    }
    initializeCanvas(() => { throw new Error('Canvas is disabled'); }, (w, h) => ({
        width: w, height: h, colorSpace: 'srgb', data: new Uint8ClampedArray(w * h * 4),
    }));
    // The raw decoder returns pixels without caching them on the layer.
    const psd = readPsd(psdBuffer, { useImageData: true, useRawData: true, skipThumbnail: true,
        skipLinkedFilesData: true, imageResourcesWhitelist: ['resolutionInfo', 'effectsVisible'],
        ...(options.totalMemoryLimit === undefined ? {} : { totalMemoryLimit: options.totalMemoryLimit }) });
    if (psd.width !== ir.sourceCanvasWidth || psd.height !== ir.sourceCanvasHeight)
        throw new Error('PSD canvas mismatch');
    const effectsVisible = psd.imageResources?.effectsVisible !== false;
    const order = paintOrder(psd.children ?? [], effectsVisible);
    enrichTemplateIrFromPsd(psd, order, ir);
    const results = [];
    try {
        for (const [idx, screen] of tree.screens.entries()) {
            for (const p of order)
                if (overlaps(p, screen, psd.width))
                    p.lastScreenIdx = idx;
        }
        for (const [idx, screen] of tree.screens.entries()) {
            const h = screen.sourceBottom - screen.sourceTop;
            let reason = null;
            const original = () => ({ pixels: compositeBand(psd, screen), layers: [], textZOrder: {} });
            let band;
            if (screen.renderMode === 'STATIC_PROTECTED')
                band = original();
            else {
                try {
                    band = cleanBand(order, screen, idx, ir, width, effectsVisible, options);
                }
                catch (error) {
                    reason = error instanceof UnsafeBackdrop ? error.message : 'LAYER_DECODE_FAILED';
                    band = original();
                }
            }
            // Also release clipped children and layers whose final band used the composite.
            for (const p of order)
                if (p.lastScreenIdx === idx)
                    releasePixels(p, options);
            const { pixels, layers, textZOrder } = band;
            const effectiveRenderMode = reason ? 'STATIC_PROTECTED' : screen.renderMode;
            results.push({ screenIndex: screen.screenIndex, sourceDigest: ir.sourceDigest, sourceTop: screen.sourceTop,
                width, layers, textZOrder, pixelWidth: psd.width, pixelHeight: h,
                effectiveRenderMode, kind: effectiveRenderMode === 'STATIC_PROTECTED' ? 'ORIGINAL_COMPOSITE' : 'CLEAN_NON_TEXT_BACKDROP',
                fallbackToComposite: Boolean(reason), fallbackReason: reason, png: encodePng(psd.width, h, pixels),
                edgeColorHex: edgeColor(pixels, psd.width, screen.backgroundHex) });
        }
        if (options.onCompositePng) {
            psd.imageData ??= getCompositeImageData(psd);
            options.onCompositePng(encodePng(psd.width, psd.height, rgba(psd.imageData, psd.width, psd.height)));
        }
        for (const result of results)
            if (result.fallbackReason)
                protect(ir, result.screenIndex, result.fallbackReason);
        if (results.some(r => r.fallbackToComposite))
            ir.irSha256 = hashTemplateIR(ir);
        return results;
    }
    finally {
        delete psd.imageData;
        delete psd.rawCompositeData;
        for (const p of order) {
            releasePixels(p, options);
            delete p.layer.rawData;
        }
    }
}
//# sourceMappingURL=psd-raster-extractor.js.map