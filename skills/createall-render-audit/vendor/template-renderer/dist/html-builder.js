import { preparePage } from './browser-prepare.js';
import { renderSizeTableHtml } from './components/size-table.js';
import { renderWashcareGroupHtml } from './components/washcare-gb8685.js';
import { isAllowedCssFontStack } from './ir-compiler.js';
import { escapeHtml as esc, hexColor, safeAssetPath, sanitizeSvg } from './markup.js';
import { RENDERER_RULES } from './rules-loader.js';
const { renderPolicy: { layout, autoQa } } = RENDERER_RULES;
const csp = "default-src 'none'; img-src file: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src 'none';";
function family(stack) {
    if (!isAllowedCssFontStack(stack))
        throw new Error('Invalid offline font stack');
    return esc(stack);
}
function num(n) {
    if (!Number.isFinite(n))
        throw new Error('Invalid layout value');
    return n;
}
function capsCss(caps) {
    if (caps === 2)
        return ';text-transform:uppercase';
    if (caps === 1)
        return ';font-variant-caps:small-caps';
    return '';
}
function safeCssFilter(filter) {
    if (!filter)
        return '';
    if (!/^drop-shadow\([^;{}<>]+\)(?: drop-shadow\([^;{}<>]+\))*$/i.test(filter))
        return '';
    return `;filter:${esc(filter)}`;
}
function safeCssTextShadow(shadow) {
    if (!shadow)
        return '';
    if (/url\(|;|[{}<>]/i.test(shadow))
        return '';
    return `;text-shadow:${esc(shadow)}`;
}
function safeCssTextStroke(stroke) {
    if (!stroke)
        return '';
    if (!/^\d+(?:\.\d+)?px #[0-9a-fA-F]{6}$/.test(stroke))
        return '';
    return `;paint-order:stroke fill;-webkit-text-stroke:${esc(stroke)}`;
}
function textContent(n, override) {
    const source = (override ?? n.text).replace(/(?:[\r\n][ \t]*)+$/g, '');
    if (override !== undefined || !n.runs.length)
        return esc(source);
    let at = 0, html = '';
    for (const run of n.runs) {
        const start = Math.max(at, run.startUtf16), end = Math.min(source.length, run.endUtf16);
        if (start >= end)
            continue;
        html += esc(source.slice(at, start));
        const size = num(run.effectiveFontSize ?? n.fontSizePx);
        const color = hexColor(run.fillColor?.hex ?? n.colorHex ?? layout.textHex);
        const decoration = [run.underline && 'underline', run.strikethrough && 'line-through'].filter(Boolean).join(' ') || 'none';
        const tracking = num(run.tracking ?? 0);
        const style = `font-family:${family(run.cssFontFamily)};font-size:${size}px;font-weight:${num(run.fontWeight)};` +
            `color:${color};font-style:${run.fauxItalic ? 'italic' : 'normal'};text-decoration:${decoration};` +
            `letter-spacing:${tracking / 1000}em;vertical-align:${num(run.baselineShift)}px;` +
            `line-height:${num(run.leading || n.lineHeightPx)}px${capsCss(run.fontCaps ?? n.fontCaps)}`;
        html += `<span style="${style}">${esc(source.slice(start, end))}</span>`;
        at = end;
    }
    return html + esc(source.slice(at));
}
function imageContent(n) {
    if (!n.assetRef)
        return '<span data-missing-image="true"></span>';
    const src = esc(safeAssetPath(n.assetRef));
    if (!n.binding)
        return `<img alt="" src="${src}" style="width:100%;height:100%;object-fit:contain">`;
    const { image, crop } = n.binding;
    return `<img alt="" src="${src}" style="position:absolute;max-width:none;left:${num(-100 * crop.x / crop.width)}%;top:${num(-100 * crop.y / crop.height)}%;width:${num(100 * image.width / crop.width)}%;height:${num(100 * image.height / crop.height)}%">`;
}
function renderNode(n, s, options, ir, zIndex = 1000) {
    const { left, top, width, height } = n.bbox;
    const sample = 'isTemplateSample' in n ? ` data-is-template-sample="${Boolean(n.isTemplateSample)}"` : '';
    const identity = `data-layer-id="${esc(n.layerId)}"${sample}`;
    const attrs = `${identity} data-base-y="${num(top)}" data-base-height="${num(height)}"`;
    const abs = `position:absolute;left:${num(left)}px;top:${num(top)}px;`;
    const position = s.layoutKind === 'FLOW' ? `position:relative;margin-left:${num(left)}px;flex:none;` : abs;
    const size = `width:${num(width)}px;opacity:${num(n.opacity)};`;
    const fixed = `${position}${size}height:${num(height)}px`;
    const elastic = `${position}${size}min-height:${num(height)}px;`;
    switch (n.kind) {
        case 'TEXT': {
            if (s.renderMode === 'STATIC_PROTECTED' || !n.renderVisibleInDom || n.overlayMode !== 'DOM_TEXT') {
                return `<i ${identity} data-protected-text="true" aria-hidden="true" style="${abs}${size}height:${num(height)}px;visibility:hidden"></i>`;
            }
            const values = options.textOverrides;
            const key = values && Object.hasOwn(values, n.layerId) ? n.layerId : n.slotId;
            const override = key && values && Object.hasOwn(values, key) ? values[key] : undefined;
            const isUnmodifiedPsd = Boolean(n.isPsdSource && override === undefined);
            const isPointText = isUnmodifiedPsd && n.shapeType !== 'box' && n.orientation !== 'vertical';
            const align = n.justification === 'right' ? 'right' : n.justification === 'center' ? 'center'
                : n.justification.startsWith('justify') ? 'justify' : 'left';
            const baseY = isUnmodifiedPsd ? num(top + (n.inkOffsetYPx ?? 0)) : num(top);
            const effectiveWidth = isUnmodifiedPsd && n.shapeType === 'box' && n.boxWidthPx ? num(n.boxWidthPx) : num(width);
            const nodePos = s.layoutKind === 'FLOW'
                ? `position:relative;margin-left:${num(left)}px;flex:none;`
                : `position:absolute;left:${num(left)}px;top:${baseY}px;`;
            const stretchX = n.stretchX !== undefined && Math.abs(n.stretchX - 1) > 0.03 ? num(n.stretchX) : 1;
            const origin = `${align === 'right' ? 'right' : align === 'center' ? 'center' : 'left'} top`;
            const stretchAttr = stretchX !== 1 ? ` data-stretch-x="${stretchX}"` : '';
            const psdAttrs = isUnmodifiedPsd
                ? ` data-unmodified-psd="true"${isPointText ? ' data-point-text="true"' : ''} data-design-width="${effectiveWidth}" data-align="${align}"${stretchAttr}`
                : override !== undefined
                    ? ` data-edited="true" data-design-width="${num(width)}" data-align="${align}"${stretchAttr}`
                    : '';
            const verticalCss = n.orientation === 'vertical'
                ? `;writing-mode:vertical-rl;text-orientation:upright;white-space:pre;overflow-wrap:normal;line-height:${num(width)}px`
                : '';
            const whiteSpaceCss = isPointText ? ';white-space:pre;overflow-wrap:normal' : '';
            const transformCss = stretchX !== 1 ? `;transform:scaleX(${stretchX});transform-origin:${origin}` : '';
            const italicCss = n.fauxItalic ? ';font-style:italic' : '';
            const lastRun = n.runs.at(-1);
            const trailingTracking = lastRun && (lastRun.tracking ?? 0) >= 30 && (align === 'center' || align === 'right')
                ? `;margin-right:-${num((lastRun.tracking ?? 0) / 1000)}em`
                : '';
            const nodeAttrs = `${identity} data-base-y="${baseY}" data-base-height="${num(height)}" data-ink-y="${num(top)}"${psdAttrs}`;
            const baseLineHeight = n.orientation === 'vertical' ? num(width) : num(n.lineHeightPx);
            const style = `${nodePos}width:${effectiveWidth}px;opacity:${num(n.opacity)};min-height:${num(height)}px;` +
                `font-family:${family(n.cssFontFamily)};font-size:${num(n.fontSizePx)}px;line-height:${baseLineHeight}px;` +
                `color:${hexColor(n.colorHex ?? layout.textHex)};font-weight:${num(n.fontWeight)};text-align:${align};z-index:${num(zIndex)}` +
                `${italicCss}${capsCss(n.fontCaps)}${verticalCss}${whiteSpaceCss}${transformCss}${trailingTracking}` +
                `${safeCssTextShadow(n.textShadowCss)}${safeCssTextStroke(n.textStrokeCss)}`;
            return `<div class="foreground text-node" ${nodeAttrs} data-slot-kind="TEXT" data-layer-path="${esc(n.layerPath)}" data-screen-index="${num(s.screenIndex)}" data-font="${esc(n.fontPostscriptName ?? '')}" data-fallback="${family(n.cssFontFamily)}" style="${style}">${textContent(n, override)}</div>`;
        }
        case 'IMAGE': {
            if (!ir && !n.assetRef)
                return `<i hidden ${identity}></i>`;
            return `<div class="foreground image-slot" ${attrs} style="${fixed}">${imageContent(n)}</div>`;
        }
        case 'STATIC': {
            if (!n.assetRef && !n.svgMarkup)
                return '';
            const content = n.svgMarkup ? sanitizeSvg(n.svgMarkup) : `<img alt="" src="${esc(safeAssetPath(n.assetRef ?? ''))}">`;
            return `<div class="foreground static-layer" ${attrs} style="${fixed}">${content}</div>`;
        }
        case 'COMPONENT': {
            const content = n.componentId === 'CMP-01'
                ? renderSizeTableHtml({ ...n.props, width, styleGene: n.props.styleGene ?? ir?.tableStyleGenes[0] })
                : renderWashcareGroupHtml({ ...n.props, backgroundHex: n.props.backgroundHex ?? s.backgroundHex });
            return `<div class="foreground component-slot" ${attrs} style="${elastic}">${content}</div>`;
        }
    }
}
const blendModes = new Set(['multiply', 'screen', 'overlay', 'darken', 'lighten']);
export function offlineImageUrl(src) {
    if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/]+=*$/i.test(src))
        return src;
    if (/^file:\/\/\//i.test(src) && !new URL(src).hostname && !/[\s<>"\\]/.test(src))
        return src;
    return safeAssetPath(src.startsWith('./') ? src.slice(2) : src);
}
function layerMarkup(layer, screen, scale) {
    const { bbox, slotKind, blendMode } = layer;
    // Snap the same absolute PSD edges as compileTree, even in a rebased long-copy preview.
    const px = (x) => num(Math.round(x * scale));
    const left = px(bbox.left), top = px(bbox.top + screen.sourceTop) - px(screen.sourceTop);
    const w = Math.max(1, px(bbox.right) - left);
    const h = Math.max(1, px(bbox.bottom + screen.sourceTop) - px(bbox.top + screen.sourceTop));
    const cls = slotKind === 'IMAGE_SLOT' ? 'layer-image-slot' : 'layer-decoration';
    const mix = blendModes.has(blendMode) ? `;mix-blend-mode:${blendMode}` : '';
    const filter = safeCssFilter(layer.filterCss);
    const style = `position:absolute;left:${left}px;top:${top}px;width:${w}px;height:${h}px;z-index:${num(layer.zIndex)}${mix}${filter}`;
    return `<div class="layer-slot ${cls}" data-slot-kind="${esc(slotKind)}" data-slot-source="${esc(layer.slotSource)}"` +
        ` data-layer-id="${esc(layer.layerId)}" data-layer-path="${esc(layer.layerPath)}" data-layer-name="${esc(layer.layerName)}"` +
        ` data-screen-index="${num(screen.screenIndex)}" data-base-y="${top}" data-base-height="${h}"` +
        ` data-pixel-width="${num(bbox.width)}" data-pixel-height="${num(bbox.height)}" data-blend="${esc(blendMode)}" style="${style}">` +
        `<img alt="" src="${esc(offlineImageUrl(layer.src))}" style="width:100%;height:100%;display:block;object-fit:fill"></div>`;
}
export function buildPsdLiveView(ir, options) {
    const tree = ir.widthTrees[options.width];
    if (ir.sourceType !== 'PSD' || !tree || ir.status !== 'READY')
        throw new Error('Expected READY PSD tree');
    const backdrops = new Map((options.backdrops ?? []).map(b => [b.screenIndex, b]));
    if (backdrops.size !== (options.backdrops?.length ?? 0))
        throw new Error('Unexpected or duplicate PSD backdrop');
    const screens = tree.screens.map((screen) => {
        const b = backdrops.get(screen.screenIndex);
        if (!b)
            throw new Error(`Missing verified PSD backdrop: ${screen.screenIndex}`);
        const protectedScreen = screen.renderMode === 'STATIC_PROTECTED';
        if (!b.png.byteLength || b.sourceDigest !== ir.sourceDigest || b.sourceTop !== screen.sourceTop ||
            b.pixelWidth !== ir.sourceCanvasWidth || b.pixelHeight !== screen.sourceBottom - screen.sourceTop ||
            b.width !== options.width || b.effectiveRenderMode !== screen.renderMode ||
            b.kind !== (protectedScreen ? 'ORIGINAL_COMPOSITE' : 'CLEAN_NON_TEXT_BACKDROP') ||
            (b.fallbackToComposite && !protectedScreen) || (protectedScreen && (b.layers.length || Object.keys(b.textZOrder).length))) {
            throw new Error('Unsafe backdrop / overlay mismatch');
        }
        function src(target, bytes) {
            if (!bytes.byteLength)
                throw new Error('Missing PNG bytes');
            return options.assetUrlResolver?.(screen.screenIndex, target) ?? 'data:image/png;base64,' + Buffer.from(bytes).toString('base64');
        }
        const { screenIndex, height, sourceTop, layoutKind, gapPx, renderMode, nodes } = screen;
        return { screenIndex, height, sourceTop, layoutKind, gapPx, renderMode, nodes,
            backgroundHex: b.edgeColorHex, textZOrder: b.textZOrder, backdropSrc: src('backdrop', b.png),
            layers: b.layers.map(layer => {
                const { png, ...meta } = layer;
                return { ...meta, src: src(layer, png) };
            }) };
    });
    return { contentWidth: tree.contentWidth, contentLeft: tree.contentLeft, scale: tree.scale, screens };
}
function section(screen, tree, inner) {
    const flow = screen.layoutKind === 'FLOW' ? `display:flex;flex-direction:column;gap:${num(screen.gapPx)}px;` : '';
    const locked = screen.renderMode === 'STATIC_PROTECTED' ? ' data-slot-kind="STATIC_PROTECTED"' : '';
    return `<section class="screen" data-screen-index="${num(screen.screenIndex)}" data-render-mode="${esc(screen.renderMode)}"${locked}` +
        ` data-layout="${esc(screen.layoutKind)}" data-base-height="${num(screen.height)}" style="min-height:${screen.height}px;background:${hexColor(screen.backgroundHex)}">` +
        `<div class="content" style="width:${num(tree.contentWidth)}px;margin-left:${num(tree.contentLeft)}px;${flow}">${inner}</div></section>`;
}
export function renderPsdLiveViewHtml(view, options) {
    return view.screens.map(screen => {
        if (screen.renderMode === 'STATIC_PROTECTED' && screen.layers.length)
            throw new Error('Unexpected protected screen layers');
        const backdrop = `<img class="backdrop" style="z-index:0" alt="screen-${num(screen.screenIndex)}" width="${num(view.contentWidth)}" height="${num(screen.height)}" src="${esc(offlineImageUrl(screen.backdropSrc))}">`;
        const images = [...screen.layers].sort((a, b) => a.zIndex - b.zIndex).map(l => layerMarkup(l, screen, view.scale)).join('');
        const nodes = screen.nodes.map(n => renderNode(n, screen, options, undefined, screen.textZOrder[n.layerId] ?? 1000)).join('');
        return section(screen, view, backdrop + images + nodes);
    }).join('');
}
export function renderLiveScreensHtml(ir, options) {
    const tree = ir.widthTrees[options.width];
    if (!tree || ir.status !== 'READY')
        throw new Error(`Cannot render ${ir.status} or missing width tree`);
    if (ir.sourceType === 'PSD')
        return renderPsdLiveViewHtml(buildPsdLiveView(ir, options), options);
    if (options.backdrops?.length)
        throw new Error('Unexpected or duplicate PSD backdrop');
    return tree.screens.map(screen => section(screen, tree, screen.nodes.map(n => renderNode(n, screen, options, ir)).join(''))).join('');
}
export const screenCss = `.screen,.content{position:relative}.screen{isolation:isolate}
.backdrop{position:absolute;top:0;left:0;display:block}
.text-node{white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal}
.image-slot{overflow:hidden}.static-layer>svg,.static-layer>img{width:100%;height:100%;display:block}
.component-slot{overflow-wrap:anywhere}.component-slot svg{max-width:100%}`;
export function renderHtmlFromTemplateIR(ir, options) {
    const screens = renderLiveScreensHtml(ir, options);
    const css = `*{box-sizing:border-box;animation:none!important;transition:none!important}
html,body{padding:0;margin:0}body{width:${num(options.width)}px;font-family:sans-serif}
${screenCss}`;
    const script = `window.__P03_PREPARE__=function(){return (${preparePage.toString()})(${JSON.stringify(autoQa)});};`;
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>${esc(ir.templateCode)}</title><style>${css}</style></head><body>${screens}<script>${script}</script></body></html>`;
}
//# sourceMappingURL=html-builder.js.map