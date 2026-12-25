import { preparePage } from './browser-prepare.js';
import { offlineImageUrl, renderPsdLiveViewHtml, screenCss } from './html-builder.js';
import { escapeHtml as esc, safeAssetPath } from './markup.js';
import { mountReview } from './report-client.js';
import { reportStyle } from './report-style.js';
import { RENDERER_RULES } from './rules-loader.js';
const csp = "default-src 'none'; img-src file: data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src 'none';";
const questions = ['活字清晰，改字/隐藏后无重影、无明显跑版', '主要图片已拆为独立图槽，可独立隐藏与试换图',
    '保护屏判定合理，无明显漏保护或误锁死', '切图线未切到文字/表格'];
const presets = ['活字重影/漏抠原字', '文字位置/换行/字号跑偏', '字体粗细/颜色偏差', '图片未拆成独立图槽',
    '图槽与装饰分类反了', '图槽边界/裁切异常', '本该可改字却锁成死图', '本该保护却还原崩了', '切图线切到文字/表格', '其他问题'];
const protections = {
    ADJUSTMENT_LAYER: '含调色或调整层', ACTIVE_EFFECTS: '含图层特效', SMART_OBJECTS: '智能对象密集',
    CLIPPING_MASKS: '剪切蒙版密集', COMPLEX_TEXT: '含旋转、变形或特效文字', HIGH_RISK_LOSS: '高失真风险项密集',
    COMPOSITE_ONLY: '无完整独立分层', DOCUMENT_OMITTED_HIGH_LOSS: '整页高风险项较多',
    AMBIGUOUS_OR_MISSING_TEXT: '无法唯一定位原文字层', UNMATCHED_TEXT: '有文字层未匹配', CLIPPED_TEXT: '文字参与剪切蒙版',
    NO_VISIBLE_LAYER_DATA: '未找到可用图层', GROUP_MASK: '图层组带蒙版', GROUP_REAL_MASK: '图层组带附加蒙版',
    GROUP_VECTOR_MASK: '图层组带矢量蒙版', VECTOR_MASK: '含复杂矢量蒙版', REAL_MASK_FEATHER: '蒙版边缘有羽化',
    USER_MASK_FEATHER: '蒙版边缘有羽化', MISSING_MASK_DATA: '蒙版像素不完整', GROUP_BLEND: '图层组混合模式复杂',
    UNSUPPORTED_BLEND: '含暂不支持的混合模式', CLIPPED_GROUP: '图层组参与剪切', UNSUPPORTED_CLIP_BASE: '剪切基座无法独立还原',
    MISSING_OR_INVALID_IMAGE_DATA: '图层像素不完整', LAYER_DECODE_FAILED: '图层像素解码失败',
};
function title(s) {
    const file = s.relativePath.split(/[/\\]/).at(-1) || s.slug;
    return `${file} · ${s.width} × ${s.height}`;
}
function inlineJson(value) {
    return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
function demos(d) {
    const image = (name, file) => `<figure><figcaption>${esc(name)}</figcaption><img loading="lazy" src="${esc(safeAssetPath(file))}" alt="${esc(name)}"></figure>`;
    return `<dialog id="demos"><header><strong>组件演示</strong><button id="closeDemos">关闭</button></header>
  <h3>长文案撑高 · +${esc(String(d.longCopy.deltaHeightPx))} px</h3><div class="demo-pair">
  ${image('改字前', d.longCopy.before.file)}${image('改字后', d.longCopy.after.file)}</div>
  <h3>尺码表</h3>${d.sizeTables.map(t => image(t.width + ' px', t.file)).join('')}
  <h3>洗标</h3>${d.washcare.images.map(i => image(i.backgroundHex, i.file)).join('')}
  <h3>Figma</h3>${image('版式预览', d.figma.file)}</dialog>`;
}
function panel() {
    return `<aside><nav role="tablist" aria-label="检视与标错">
  <button role="tab" id="slotsTab" aria-controls="slots" aria-selected="true">槽位</button>
  <button role="tab" id="ticketTab" aria-controls="ticket" aria-selected="false">整改单 (<span id="ticketCount">0</span>)</button></nav>
  <div id="slots" role="tabpanel" aria-labelledby="slotsTab">
    <div id="empty"><p id="hint">点击中栏任意文字、图片或保护屏检视/试改</p><dl id="counts"></dl><button id="reveal" hidden>显示已隐藏的图层</button></div>
    <div id="inspector" hidden>
      <div class="row"><strong id="slotTitle"></strong><button class="plain" id="unselect">取消选择</button></div>
      <select aria-label="切换图层" id="layerPicker"></select><dl id="details"></dl>
      <div id="textTools" hidden><label>实时改字<textarea id="copy" rows="4"></textarea></label>
        <div class="actions"><button id="hideText">隐藏活字</button><button id="restoreText">恢复原文</button></div></div>
      <div id="imageTools" class="actions" hidden>
        <button id="hideImage">隐藏原图</button><button id="tryImage">试换本地图</button>
        <input id="file" type="file" accept="image/*" hidden><button id="placeholder">占位色块</button><button id="restoreImage">恢复原图</button>
      </div><button id="hideDecoration" hidden>隐藏装饰</button>
      <p id="protection" hidden></p><p id="fileError" role="alert" hidden></p>
    </div>
    <section id="mark" hidden><div class="row"><h3>一键标记错误</h3><span class="mark-tip">点选即自动保存</span></div>
      <div id="presets">${presets.map(label => `<button type="button" aria-pressed="false">${label}</button>`).join('')}</div>
      <textarea id="note" rows="2" aria-label="备注" placeholder="补充现象（选填，输入自动保存）"></textarea>
      <div class="actions"><button type="button" id="cancel" hidden>取消本层标记</button></div>
      <output id="feedback" aria-live="polite"></output></section>
  </div>
  <div id="ticket" role="tabpanel" aria-labelledby="ticketTab" hidden>
    <label>测试人<input type="text" id="tester" autocomplete="off" placeholder="姓名（自动保存）"></label>
    <h3>人眼验收</h3><div id="checks">${questions.map((q, i) => `<fieldset><legend>${q}</legend>${['通过', '有问题'].map(a => `<label><input type="radio" name="q${i}" value="${a}">${a}</label>`).join('')}</fieldset>`).join('')}</div>
    <div class="row ticket-head"><h3>已标记问题</h3><button type="button" class="plain" id="clearDraft" hidden>清空记录</button></div><div id="issues"></div><button id="exportBottom" class="primary">导出整改单 (.md)</button>
    <output id="exportFeedback" aria-live="polite"></output>
  </div></aside>`;
}
export function renderP03HtmlReport(data) {
    if (!data.samples.length)
        throw new Error('A PSD or PSB sample is required');
    if (data.embeddedImages && data.samples.length !== 1)
        throw new Error('Embedded images require a single sample');
    for (const [path, src] of Object.entries(data.embeddedImages ?? {})) {
        safeAssetPath(path);
        if (!src.startsWith('data:image/'))
            throw new Error('Expected embedded image');
        offlineImageUrl(src);
    }
    function asset(path) {
        safeAssetPath(path);
        if (data.embeddedImages && !Object.hasOwn(data.embeddedImages, path))
            throw new Error('Missing embedded image: ' + path);
        return path;
    }
    const templates = [];
    const samples = data.samples.map((s, i) => {
        const special = s.status === 'SPECIAL_FORMAT';
        if (special && (s.renders.length || s.screenCount))
            throw new Error('Unexpected special-format render');
        if (!special && !s.renders.length)
            throw new Error('Missing live render');
        const renders = s.renders.map(run => {
            const { width, liveView } = run;
            if (liveView.contentWidth !== width || !liveView.screens.length)
                throw new Error('Invalid live view');
            for (const screen of liveView.screens) {
                asset(screen.backdropSrc);
                for (const layer of screen.layers)
                    asset(layer.src);
            }
            templates.push(`<template id="view-${i}-${width}">${renderPsdLiveViewHtml(liveView, { width })}</template>`);
            const reasons = {};
            for (const screen of run.screens)
                if (screen.renderMode === 'STATIC_PROTECTED') {
                    const codes = screen.fallbackReason ? [screen.fallbackReason] : screen.degradationReasons;
                    const labels = codes.map(c => protections[c.split(':')[0] ?? '']).filter(Boolean);
                    reasons[screen.screenIndex] = [...new Set(labels)].join('、') || '拆分可能改变原稿效果';
                }
            return { width, reasons, cuts: run.slices.map(c => c.yEnd) };
        });
        return { slug: s.slug, name: title(s), width: s.width, height: s.height, preview: s.preview ? asset(s.preview) : '',
            special, reason: s.specialFormatReason, renders };
    });
    const payload = { samples, questions, embeddedImages: data.embeddedImages };
    const choice = samples.length > 1 ? `<select id="sample" aria-label="样本">${samples.map((s, i) => `<option value="${i}">${esc(data.samples[i]?.id ?? '')} · ${esc(s.name)}</option>`).join('')}</select>` :
        `<strong class="filename">${esc(samples[0]?.name ?? '')}</strong>`;
    const widths = [750, 790].map(w => {
        const disabled = samples[0]?.renders.some(r => r.width === w) ? '' : ' disabled';
        return `<button data-width="${w}"${disabled}>${w}</button>`;
    }).join('');
    const toggles = [['text', '活字框'], ['image', '图槽框'], ['decoration', '装饰框'], ['cuts', '切图线']].map(([key, label]) => `<button data-toggle="${key}" aria-pressed="false"><i></i>${label}</button>`).join('');
    const script = `(${mountReview.toString()})(${preparePage.toString()},${inlineJson(RENDERER_RULES.renderPolicy.autoQa)},JSON.parse(document.getElementById('reviewData').textContent));`;
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}"><title>PSD 还原验收</title><style>${screenCss}${reportStyle}</style></head>
<body><header class="toolbar">${choice}
<div class="segmented" id="widths">${widths}</div>
<div id="toggles">${toggles}</div><div class="segmented"><button id="fit" aria-pressed="true">适应窗口</button><button id="actual" aria-pressed="false">1:1</button></div>
${data.demos ? '<button id="openDemos">组件演示</button>' : ''}
<button id="exportTop" class="primary">导出整改单 (.md)<span id="badge" hidden>0</span></button></header>
<main><div class="lane"><h2>原版 PSD</h2><div class="viewport" id="originalScroll"><div class="frame" id="originalFrame"><img id="original" alt="原版预览"></div><p class="notice" id="noPreview" hidden>未提供原版预览图</p></div></div>
<div class="lane"><h2>实时 HTML</h2><div class="viewport" id="liveScroll"><div class="frame" id="liveFrame"><div id="liveStage"></div><div id="lines"></div></div>
<div id="blocked" hidden><strong>SPECIAL_FORMAT</strong><p id="blockedReason"></p></div></div></div>
${panel()}</main>${data.demos ? demos(data.demos) : ''}${templates.join('')}
<script id="reviewData" type="application/json">${inlineJson(payload)}</script><script>${script}</script></body></html>`;
}
//# sourceMappingURL=html-report.js.map