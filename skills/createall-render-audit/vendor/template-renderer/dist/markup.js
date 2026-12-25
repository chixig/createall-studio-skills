export function escapeHtml(input) {
    return input.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}
export function hexColor(input) {
    if (!/^#[\da-f]{6}$/i.test(input))
        throw new Error('Invalid RGB hex color');
    return input;
}
export function safeAssetPath(input) {
    if (typeof input !== 'string' || !input.split('/').every(s => /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(s) && !s.endsWith(' '))) {
        throw new Error('Unsafe asset src');
    }
    return input;
}
export function positive(n, label) {
    if (!Number.isFinite(n) || n <= 0)
        throw new Error(`Invalid ${label}`);
    return n;
}
const tags = new Set(['svg', 'g', 'path', 'rect', 'circle', 'line', 'ellipse', 'polyline', 'polygon']);
const attributes = new Set(['viewBox', 'width', 'height', 'd', 'x', 'y', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'y1', 'x2',
    'y2', 'points', 'fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-linecap', 'stroke-linejoin', 'stroke-width',
    'stroke-opacity', 'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'transform', 'clip-rule', 'preserveAspectRatio']);
/** Rebuild a geometry-only SVG. No raw tags, namespaced attributes, styles, text, entities or references survive. */
export function sanitizeSvg(markup) {
    const clean = markup.replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(script|foreignObject|style|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    const stack = [];
    const out = [];
    for (const match of clean.matchAll(/<(\/?)([A-Za-z]+)\b([^<>]*?)\s*(\/?)>/g)) {
        const [, close, name = '', attrs = '', self] = match;
        if (!tags.has(name))
            continue;
        if (close) {
            if (stack.pop() !== name)
                throw new Error('Malformed SVG');
            out.push(`</${name}>`);
            continue;
        }
        if (!stack.length && (name !== 'svg' || out.length))
            throw new Error('Expected single SVG root');
        const allowed = new Map();
        for (const pair of attrs.matchAll(/\s+([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)) {
            const [, key = '', , value = ''] = pair;
            if (!attributes.has(key) || !/^[\w\s.,#+%()-]+$/.test(value) || /url\s*\(/i.test(value))
                continue;
            allowed.set(key, value);
        }
        const fields = [...allowed].map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join('');
        out.push(`<${name}${fields}${self}>`);
        if (!self)
            stack.push(name);
    }
    if (stack.length || !out.length)
        throw new Error('Malformed SVG');
    return out.join('');
}
//# sourceMappingURL=markup.js.map