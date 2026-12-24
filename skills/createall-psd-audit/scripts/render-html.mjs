function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj).replaceAll('</', '<\\/');
}

/**
 * Generates a self-contained, zero-CDN, 0px-drift interactive visual verification HTML page.
 * Design rules:
 * - ZERO corner text tags inside overlay boxes (clean outlines only so visual audit is unobstructed).
 * - 5-way final fate color coding aligned with rules/vision-audit-policy.json:
 *   Blue = Editable Live Text | Purple dashed = Bucket B Structure | Green = Replaceable Image Slot |
 *   Teal/Slate = Keep Static / Conditional Keep (incl. Brand Intro & Generic Headers) |
 *   Orange = Rebuild Dynamic Module | Red = Must Erase / Delete / Upload New | Amber dashed = Unscanned
 */
export function buildVisualReviewHtml(payload) {
  const {
    title,
    generatedAt,
    canvasWidth,
    canvasHeight,
    compositeSrc,
    compositeDownscaled,
    imagesEmbedded,
    runtimeMeta,
    p02Summary,
    buckets,
    fontEntries,
    lossItems,
    primaryVerdictsMeta,
    compareVerdictsMeta,
    driftReport,
    policyMeta,
  } = payload;

  const isStandalone = runtimeMeta?.mode === 'STANDALONE_BUNDLE';
  const driftCount = driftReport && Array.isArray(driftReport.checks)
    ? driftReport.checks.filter((c) => c.status === 'DRIFT').length
    : 0;
  const totalChecks = driftReport && Array.isArray(driftReport.checks) ? driftReport.checks.length : 0;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)} — CreateAll PSD 视觉验收台</title>
<style>
  :root {
    --bg: #f6f7fb;
    --panel: #ffffff;
    --ink: #182032;
    --muted: #5c667a;
    --line: #dfe4ee;
    --blue: #0b74de;
    --purple: #7c3aed;
    --green: #0f9d58;
    --teal: #0d9488;
    --orange: #ea580c;
    --red: #d93025;
    --amber: #ca8a04;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Helvetica Neue", sans-serif;
    background: var(--bg);
    color: var(--ink);
    font-size: 14px;
    line-height: 1.5;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 40;
    background: #101827;
    color: #fff;
    padding: 12px 18px;
    border-bottom: 1px solid #243047;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  header h1 { margin: 0; font-size: 16px; font-weight: 600; }
  .sub-meta { font-size: 12px; color: #b7c3d9; margin-top: 2px; }
  .header-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .pill {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600;
  }
  .pill-ok { background: rgba(15,157,88,.2); color: #6ee7b7; border: 1px solid rgba(110,231,183,.35); }
  .pill-warn { background: rgba(230,124,0,.22); color: #fcd34d; border: 1px solid rgba(252,211,77,.4); }
  .pill-info { background: rgba(59,130,246,.22); color: #93c5fd; border: 1px solid rgba(147,197,253,.35); }
  .btn {
    border: 1px solid var(--line); background: #fff; color: var(--ink);
    padding: 6px 11px; border-radius: 8px; cursor: pointer; font-size: 12px; font-weight: 600;
  }
  .btn:hover { background: #f0f4ff; border-color: #b7c8ee; }
  .btn-dark { background: #1e293b; color: #f8fafc; border-color: #334155; }
  .btn-dark:hover { background: #2c3b52; }
  .btn-danger { background: #fef2f2; color: #b91c1c; border-color: #fecaca; }
  .btn-danger:hover { background: #fee2e2; }
  .btn-preset {
    border: 1px solid #e2e8f0; background: #f8fafc; color: #1e293b;
    padding: 5px 8px; border-radius: 7px; cursor: pointer; font-size: 11px; font-weight: 600;
    text-align: left;
  }
  .btn-preset:hover { background: #fef2f2; border-color: #fca5a5; color: #991b1b; }
  .btn-preset.active { background: #dc2626; border-color: #b91c1c; color: #fff; }

  .toolbar {
    position: sticky;
    top: 60px;
    z-index: 30;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
    padding: 9px 18px;
    display: flex;
    flex-wrap: wrap;
    gap: 7px 10px;
    align-items: center;
  }
  .toggle {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 4px 10px; border-radius: 999px; border: 1px solid var(--line);
    background: #fff; cursor: pointer; user-select: none; font-size: 12px; font-weight: 600;
  }
  .toggle input { margin: 0; }
  .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
  .dot-a { background: var(--blue); }
  .dot-b { background: var(--purple); }
  .dot-c-slot { background: var(--green); }
  .dot-c-keep { background: var(--teal); }
  .dot-c-rebuild { background: var(--orange); }
  .dot-c-clean { background: var(--red); }
  .dot-c-raw { background: var(--amber); }

  .workspace {
    display: grid;
    grid-template-columns: minmax(420px, 1fr) 480px;
    gap: 16px;
    padding: 16px 18px 40px;
    align-items: start;
  }
  @media (max-width: 1080px) {
    .workspace { grid-template-columns: 1fr; }
  }

  .stage-card {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 14px;
    overflow: auto;
  }
  .stage-wrap {
    position: relative;
    margin: 0 auto;
    line-height: 0;
    box-shadow: 0 4px 24px rgba(16,24,39,.09);
    background: #fff;
  }
  .stage-wrap img {
    display: block;
    width: 100%;
    height: auto;
    user-select: none;
    pointer-events: none;
  }
  .overlay-layer { position: absolute; inset: 0; }
  .bbox {
    position: absolute;
    box-sizing: border-box;
    border-style: solid;
    border-width: 2px;
    cursor: pointer;
    transition: background-color .12s ease, outline .12s ease;
  }
  .bbox:hover { z-index: 20 !important; outline: 2px solid #111; }
  .bbox.selected { z-index: 25 !important; outline: 3px solid #111; box-shadow: 0 0 0 2px #fff; }
  .bbox-a { border-color: var(--blue); background: rgba(11,116,222,.05); }
  .bbox-b { border-color: var(--purple); background: rgba(124,58,237,.05); border-style: dashed; }
  .bbox-c-slot { border-color: var(--green); background: rgba(15,157,88,.07); border-width: 2.5px; }
  .bbox-c-keep { border-color: var(--teal); background: rgba(13,148,136,.07); border-width: 2.5px; }
  .bbox-c-rebuild { border-color: var(--orange); background: rgba(234,88,12,.09); border-width: 2.5px; }
  .bbox-c-clean { border-color: var(--red); background: rgba(217,48,37,.10); border-width: 2.5px; }
  .bbox-c-raw { border-color: var(--amber); background: rgba(202,138,4,.08); border-width: 2px; border-style: dashed; }
  .bbox.bad-marked { box-shadow: inset 0 0 0 2px #dc2626, 0 0 0 2px #fef08a; }

  .sidebar {
    position: sticky;
    top: 118px;
    max-height: calc(100vh - 134px);
    overflow: auto;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    display: flex;
    flex-direction: column;
  }
  .tabs {
    display: flex;
    border-bottom: 1px solid var(--line);
    background: #fafbfd;
    border-radius: 12px 12px 0 0;
    position: sticky;
    top: 0;
    z-index: 10;
  }
  .tab {
    flex: 1;
    border: 0;
    background: transparent;
    padding: 10px 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
    cursor: pointer;
    border-bottom: 2px solid transparent;
  }
  .tab.active { color: var(--blue); border-bottom-color: var(--blue); background: #fff; }
  .panel-body { padding: 14px; }
  .kpi-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-bottom: 12px; }
  .kpi { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; background: #fafbfd; }
  .kpi .k { font-size: 11px; color: var(--muted); }
  .kpi .v { font-size: 15px; font-weight: 700; margin-top: 2px; }

  .section-title { font-size: 12px; font-weight: 700; color: var(--muted); margin: 14px 0 6px; letter-spacing: .02em; }
  .kv-table { width: 100%; border-collapse: collapse; font-size: 12px; }
  .kv-table th, .kv-table td { border-bottom: 1px solid #eef1f6; padding: 5px 4px; text-align: left; vertical-align: top; }
  .kv-table th { width: 92px; color: var(--muted); font-weight: 600; }

  .verdict-box { border-radius: 10px; padding: 10px 12px; margin: 10px 0; border: 1px solid var(--line); }
  .verdict-slot { background: #ecfdf5; border-color: #a7f3d0; }
  .verdict-keep { background: #f0fdfa; border-color: #99f6e4; }
  .verdict-rebuild { background: #fff7ed; border-color: #fed7aa; }
  .verdict-clean { background: #fef2f2; border-color: #fecaca; }
  .verdict-raw { background: #fffbeb; border-color: #fde68a; }
  .badge { display: inline-block; padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 700; }
  .b-high { background: #fee2e2; color: #b91c1c; }
  .b-med { background: #ffedd5; color: #c2410c; }
  .b-low { background: #ccfbf1; color: #0f766e; }
  .b-none { background: #dcfce7; color: #15803d; }

  .slice-preview-wrap {
    position: relative;
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
    background: repeating-conic-gradient(#f1f5f9 0% 25%, #fff 0% 50%) 50% / 14px 14px;
    margin: 8px 0;
    line-height: 0;
  }
  .slice-preview-wrap img { width: 100%; height: auto; display: block; }
  .ocr-mini-box {
    position: absolute;
    box-sizing: border-box;
    border: 2px solid #dc2626;
    background: rgba(220,38,38,.12);
    pointer-events: none;
  }
  .text-chip {
    display: inline-block; padding: 2px 7px; margin: 2px 4px 2px 0;
    border-radius: 6px; font-size: 12px; background: #f1f5f9; border: 1px solid #dbe2ee;
  }
  .text-chip-red { background: #fef2f2; border-color: #fecaca; color: #991b1b; }
  .text-chip-green { background: #ecfdf5; border-color: #a7f3d0; color: #065f46; }
  .list-card {
    border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; cursor: pointer;
  }
  .list-card:hover { background: #f8faff; border-color: #b7c8ee; }
  .preset-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 6px; }
  .badcase-note, .text-input {
    width: 100%; border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; font-size: 12px; margin-top: 6px;
  }
  .uat-row {
    display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;
    border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; background: #fafbfd;
  }
  .uat-btns { display: flex; gap: 4px; flex-shrink: 0; }
  .uat-btn {
    border: 1px solid var(--line); background: #fff; border-radius: 6px;
    padding: 3px 8px; font-size: 11px; font-weight: 700; cursor: pointer;
  }
  .uat-btn.pass-on { background: #15803d; color: #fff; border-color: #15803d; }
  .uat-btn.fail-on { background: #dc2626; color: #fff; border-color: #dc2626; }
  .muted { color: var(--muted); }
  code { background: #f1f5f9; padding: 1px 4px; border-radius: 4px; font-size: 11px; }
</style>
</head>
<body>
<header>
  <div>
    <h1>CreateAll PSD 视觉验收台 · ${escapeHtml(title)}</h1>
    <div class="sub-meta">
      画布 ${canvasWidth}×${canvasHeight}px${compositeDownscaled ? '（预览已安全缩放，坐标 0 偏差）' : ''} · 引擎 ${escapeHtml(p02Summary.schemaVersion || 'P02')} · 运行态 ${escapeHtml(runtimeMeta?.mode || 'DEV_LINKED')}${imagesEmbedded ? ' · 单文件内嵌图版' : ''} · 生成于 ${escapeHtml(generatedAt)}
    </div>
  </div>
  <div class="header-actions">
    ${primaryVerdictsMeta ? `<span class="pill pill-info">主视觉：${escapeHtml(primaryVerdictsMeta.evaluator)}</span>` : '<span class="pill pill-warn">尚未注入视觉扫雷结果</span>'}
    ${compareVerdictsMeta ? `<span class="pill pill-info">对照：${escapeHtml(compareVerdictsMeta.evaluator)}</span>` : ''}
    ${isStandalone
      ? `<span class="pill pill-ok">独立测试包 v${escapeHtml(runtimeMeta?.bundleVersion || '1.3.0')}</span>`
      : (driftReport ? (driftCount === 0
        ? `<span class="pill pill-ok">系统联动：${totalChecks}/${totalChecks} 已同步</span>`
        : `<span class="pill pill-warn">系统联动：${driftCount}/${totalChecks} 项漂移待同步</span>`) : '')}
    <button class="btn btn-dark" id="exportBadCasesBtn">导出验收/整改单 (.md) (<span id="badCaseCount">0</span>)</button>
  </div>
</header>

<div class="toolbar">
  <label class="toggle"><input type="checkbox" id="chkA" checked /><span class="dot dot-a"></span>可改活字（<span id="cntA">0</span>）</label>
  <label class="toggle"><input type="checkbox" id="chkB" /><span class="dot dot-b"></span>结构图槽/装饰（<span id="cntB">0</span>）</label>
  <label class="toggle"><input type="checkbox" id="chkCSlot" checked /><span class="dot dot-c-slot"></span>可换图槽（<span id="cntCSlot">0</span>）</label>
  <label class="toggle"><input type="checkbox" id="chkCKeep" checked /><span class="dot dot-c-keep"></span>固定保留（<span id="cntCKeep">0</span>）</label>
  <label class="toggle"><input type="checkbox" id="chkCRebuild" checked /><span class="dot dot-c-rebuild"></span>数据重建（<span id="cntCRebuild">0</span>）</label>
  <label class="toggle"><input type="checkbox" id="chkCClean" checked /><span class="dot dot-c-clean"></span>必清/删换（<span id="cntCClean">0</span>）</label>
  <label class="toggle"><input type="checkbox" id="chkCRaw" checked /><span class="dot dot-c-raw"></span>待扫雷（<span id="cntCRaw">0</span>）</label>
  <button class="btn" id="zoomBtn">画布宽度：560px（切原图 ${canvasWidth}px）</button>
</div>

<div class="workspace">
  <div class="stage-card">
    ${compositeSrc ? `
    <div class="stage-wrap" id="stageWrap" style="width: 560px;">
      <img src="${escapeHtml(compositeSrc)}" alt="PSD composite" />
      <div class="overlay-layer" id="overlayLayer"></div>
    </div>` : `<div class="verdict-box verdict-raw">当前文件未携带合成图（如 PSB 大文档或无合并像素 PSD），请查看右侧「4 问验收」「桶 C 列表」「字体版权」页签。</div>`}
  </div>

  <aside class="sidebar">
    <div class="tabs">
      <button class="tab active" data-tab="uat">4 问验收</button>
      <button class="tab" data-tab="inspect">图层详情</button>
      <button class="tab" data-tab="slices">桶 C 列表</button>
      <button class="tab" data-tab="fonts">字体版权</button>
      <button class="tab" data-tab="drift">${isStandalone ? '包信息' : '系统联动'}</button>
    </div>
    <div class="panel-body" id="panelBody"></div>
  </aside>
</div>

<script>
const DATA = ${safeJsonForScript({
  title,
  canvasWidth,
  canvasHeight,
  runtimeMeta,
  p02Summary,
  buckets,
  fontEntries,
  lossItems,
  primaryVerdictsMeta,
  compareVerdictsMeta,
  driftReport,
  policyMeta,
})};

const UAT_QUESTIONS = [
  { id: 'Q1_LIVE_TEXT', title: '1. 蓝框（可改活字）', desc: '主标题、卖点大字是否基本都被蓝框套住？无大片活字遗漏？（紧贴笔画 1-2px 属正常）' },
  { id: 'Q2_SLOT_AND_KEEP', title: '2. 绿框（可换图槽）& 青框（固定保留）', desc: '绿框模特图是否干净无旧促销？青框（品牌介绍/通用栏目标题/纯装饰/通用线稿）是否确实该固定保留、没混入旧促销或旧款号质检报告？' },
  { id: 'Q3_REBUILD_AND_CLEAN', title: '3. 橙框（数据重建）& 红框（必清删换）', desc: '旧参数表是否标橙、旧促销/旧报告是否标红？没有把衣服自身印花或品牌介绍误杀成红框？' },
  { id: 'Q4_FONTS_OK', title: '4. 字体版权清单', desc: '「字体版权」页签是否完整揪出商用字体并给出合理开源替代建议？' },
];

const BAD_CASE_PRESETS = [
  { code: 'MISSED_BAKED_TEXT_LANDMINE', label: '高危漏雷：旧促销/旧报告错放行' },
  { code: 'WRONG_KEEP_VS_CLEAN', label: '保留/删换判反（如品牌介绍误杀）' },
  { code: 'FALSE_POSITIVE_SLOT', label: '误杀：纯图槽/衣服印花被判死字' },
  { code: 'LIVE_TEXT_OR_BBOX_ISSUE', label: '活字漏拆或框位严重漂移' },
];

const state = {
  tab: 'uat',
  selectedId: null,
  zoomFull: false,
  testerName: '',
  uatStatus: {},
  badCases: {},
  pendingPreset: null,
};

const ROLE_CN = {
  PURE_PHOTO_SLOT: '纯模特/商品实拍图槽',
  REPLACEABLE_MODEL_OR_PRODUCT_PHOTO: '纯模特/商品实拍图槽',
  BRAND_OR_SECTION_STATIC: '品牌介绍 / 通用栏目标题 / 通用服务保障',
  DECORATIVE_GRAPHIC: '纯视觉装饰块 / 底纹',
  PURE_DECORATION: '纯视觉装饰块',
  BAKED_PROMO_OR_BANNER: '压印旧促销 / 价格 / 杂散广告字',
  PHOTO_WITH_BAKED_TEXT: '商品图叠加烘焙死字',
  BAKED_TEXT_BANNER_OR_TABLE: '烘焙标题条 / 参数表',
  BAKED_SPEC_OR_CERTIFICATE: '参数表 / 尺码示意图 / 质检证书',
  SIZE_MEASUREMENT_DIAGRAM: '尺码测量示意图',
  BAKED_OLD_CERTIFICATE_OR_REPORT: '旧品牌质检报告 / 证书',
};

const ACTION_CN = {
  REPLACE_IMAGE_SLOT: '直接可换图槽（换新款实拍/模特图）',
  KEEP_STATIC: '固定保留（品牌介绍 / 通用栏目 / 纯装饰，换新款不动）',
  CONDITIONAL_KEEP: '同品类条件保留（同版型保留，跨品类替换）',
  REBUILD_DYNAMIC_MODULE: '动态组件重建（丢弃旧死图，按新 SKU 数据重画）',
  ERASE_OR_REPLACE: '必须擦除或换新图（含旧促销/价格/杂散广告字）',
  DELETE_OR_UPLOAD_NEW: '必须删除或上传新件（旧款号质检报告/证书红线）',
};

function esc(s) {
  return String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
}

function classifyC(item) {
  const v = item.primaryVerdict;
  if (!v || v.status === 'FAILED' || v.status === 'SKIPPED') return 'raw';
  const act = v.recommendedAction;
  if (act === 'REPLACE_IMAGE_SLOT') return 'slot';
  if (act === 'KEEP_STATIC' || act === 'CONDITIONAL_KEEP') return 'keep';
  if (act === 'REBUILD_DYNAMIC_MODULE') return 'rebuild';
  if (act === 'ERASE_OR_REPLACE' || act === 'DELETE_OR_UPLOAD_NEW') return 'clean';
  // Fallback for legacy verdicts without recommendedAction
  if (v.canReplaceDirectlyAsImageSlot === true && v.hasOverlayBakedText !== true) return 'slot';
  if (v.businessRole === 'BRAND_OR_SECTION_STATIC' || v.businessRole === 'DECORATIVE_GRAPHIC') return 'keep';
  if (v.businessRole === 'BAKED_SPEC_OR_CERTIFICATE') return 'rebuild';
  return 'clean';
}

function allItems() {
  const out = [];
  for (const a of DATA.buckets.bucketA) out.push({ kind: 'A', id: 'A:' + a.layerId, item: a, bbox: a.bbox });
  for (const b of DATA.buckets.bucketB) out.push({ kind: 'B', id: 'B:' + b.layerId, item: b, bbox: b.bbox });
  for (const c of DATA.buckets.bucketC) {
    const cState = classifyC(c);
    out.push({ kind: 'C_' + cState, id: 'C:' + c.unitId, item: c, bbox: c.bbox, cState });
  }
  return out;
}

const ITEMS = allItems();
const ITEM_BY_ID = Object.fromEntries(ITEMS.map((x) => [x.id, x]));

function updateCounts() {
  document.getElementById('cntA').textContent = DATA.buckets.bucketA.length;
  document.getElementById('cntB').textContent = DATA.buckets.bucketB.length;
  const counts = { slot: 0, keep: 0, rebuild: 0, clean: 0, raw: 0 };
  for (const c of DATA.buckets.bucketC) counts[classifyC(c)] += 1;
  document.getElementById('cntCSlot').textContent = counts.slot;
  document.getElementById('cntCKeep').textContent = counts.keep;
  document.getElementById('cntCRebuild').textContent = counts.rebuild;
  document.getElementById('cntCClean').textContent = counts.clean;
  document.getElementById('cntCRaw').textContent = counts.raw;
  document.getElementById('badCaseCount').textContent = Object.keys(state.badCases).length;
}

function renderOverlay() {
  const layer = document.getElementById('overlayLayer');
  if (!layer) return;
  const show = {
    A: document.getElementById('chkA').checked,
    B: document.getElementById('chkB').checked,
    C_slot: document.getElementById('chkCSlot').checked,
    C_keep: document.getElementById('chkCKeep').checked,
    C_rebuild: document.getElementById('chkCRebuild').checked,
    C_clean: document.getElementById('chkCClean').checked,
    C_raw: document.getElementById('chkCRaw').checked,
  };

  const cw = DATA.canvasWidth || 1;
  const ch = DATA.canvasHeight || 1;
  const frag = document.createDocumentFragment();

  const visible = ITEMS.filter((x) => x.bbox && x.bbox.width > 0 && x.bbox.height > 0 && show[x.kind]);
  visible.sort((p, q) => (q.bbox.width * q.bbox.height) - (p.bbox.width * p.bbox.height));

  visible.forEach((entry) => {
    const b = entry.bbox;
    const el = document.createElement('div');
    const cls = entry.kind === 'A' ? 'bbox-a'
      : entry.kind === 'B' ? 'bbox-b'
      : entry.kind === 'C_slot' ? 'bbox-c-slot'
      : entry.kind === 'C_keep' ? 'bbox-c-keep'
      : entry.kind === 'C_rebuild' ? 'bbox-c-rebuild'
      : entry.kind === 'C_clean' ? 'bbox-c-clean'
      : 'bbox-c-raw';
    const isBadMarked = Boolean(state.badCases[entry.id]);
    el.className = 'bbox ' + cls + (state.selectedId === entry.id ? ' selected' : '') + (isBadMarked ? ' bad-marked' : '');
    el.style.left = ((b.left / cw) * 100).toFixed(4) + '%';
    el.style.top = ((b.top / ch) * 100).toFixed(4) + '%';
    el.style.width = ((b.width / cw) * 100).toFixed(4) + '%';
    el.style.height = ((b.height / ch) * 100).toFixed(4) + '%';
    el.style.zIndex = String(entry.kind === 'A' ? 12 : entry.kind.startsWith('C_') ? 8 : 4);

    // Zero corner tags inside boxes; hover tooltip & click-to-inspect in sidebar only
    if (entry.kind === 'A') el.title = '活字：' + (entry.item.text || '');
    else if (entry.kind === 'B') el.title = '结构图层：' + (entry.item.layerPath || '');
    else {
      const act = entry.item.primaryVerdict?.recommendedAction;
      el.title = (entry.item.sliceId || entry.item.layerName) + ' · ' + (ACTION_CN[act] || '点击右侧查看详情');
    }

    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      state.selectedId = entry.id;
      state.pendingPreset = state.badCases[entry.id]?.preset || null;
      state.tab = 'inspect';
      syncTabs();
      renderOverlay();
      renderSidebar();
    });
    frag.appendChild(el);
  });

  layer.innerHTML = '';
  layer.appendChild(frag);
}

function renderVerdictCard(label, v, sliceSrc, sliceW, sliceH) {
  if (!v) return '<div class="verdict-box verdict-raw"><strong>' + esc(label) + '</strong>：未执行视觉扫雷（点击右侧「桶 C 列表」可查看已裁好的切片图）</div>';
  const act = v.recommendedAction;
  const cls = act === 'REPLACE_IMAGE_SLOT' ? 'verdict-slot'
    : (act === 'KEEP_STATIC' || act === 'CONDITIONAL_KEEP') ? 'verdict-keep'
    : act === 'REBUILD_DYNAMIC_MODULE' ? 'verdict-rebuild'
    : 'verdict-clean';
  const riskBadge = v.riskLevel === 'HIGH' ? 'b-high' : v.riskLevel === 'MEDIUM' ? 'b-med' : v.riskLevel === 'LOW' ? 'b-low' : 'b-none';

  let miniBoxesHtml = '';
  if (sliceSrc && Array.isArray(v.recognizedTexts)) {
    for (const rt of v.recognizedTexts) {
      const nb = rt.bboxNorm;
      if (Array.isArray(nb) && nb.length === 4) {
        const [ymin, xmin, ymax, xmax] = nb;
        miniBoxesHtml += '<div class="ocr-mini-box" title="' + esc(rt.text) + '" style="left:' + (xmin/10).toFixed(2) + '%;top:' + (ymin/10).toFixed(2) + '%;width:' + Math.max(0.5,(xmax-xmin)/10).toFixed(2) + '%;height:' + Math.max(0.5,(ymax-ymin)/10).toFixed(2) + '%;"></div>';
      } else if (rt.slicePixelBBox && sliceW > 0 && sliceH > 0) {
        const sb = rt.slicePixelBBox;
        miniBoxesHtml += '<div class="ocr-mini-box" title="' + esc(rt.text) + '" style="left:' + ((sb.left/sliceW)*100).toFixed(2) + '%;top:' + ((sb.top/sliceH)*100).toFixed(2) + '%;width:' + ((sb.width/sliceW)*100).toFixed(2) + '%;height:' + ((sb.height/sliceH)*100).toFixed(2) + '%;"></div>';
      }
    }
  }

  const prints = Array.isArray(v.garmentPrintTexts) && v.garmentPrintTexts.length > 0
    ? v.garmentPrintTexts.map((t) => '<span class="text-chip text-chip-green">' + esc(t) + '</span>').join('')
    : '<span class="muted">无</span>';

  const baked = Array.isArray(v.recognizedTexts) && v.recognizedTexts.length > 0
    ? v.recognizedTexts.map((rt) => '<span class="text-chip text-chip-red">' + esc(rt.text) + (rt.p02Category ? ' [' + esc(rt.p02Severity || '') + ']' : '') + '</span>').join('')
    : '<span class="muted">无排版死字</span>';

  const metaBits = [];
  if (v.actualModelAlias) metaBits.push('模型:' + v.actualModelAlias);
  if (v.elapsedMs) metaBits.push((v.elapsedMs/1000).toFixed(1) + 's');
  if (v.usage?.promptTokens) metaBits.push('入' + v.usage.promptTokens + '/出' + (v.usage.completionTokens || 0) + ' tok');
  if (typeof v.estimatedCostCny === 'number') metaBits.push('¥' + v.estimatedCostCny.toFixed(4));

  return '<div class="verdict-box ' + cls + '">'
    + '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">'
    + '<strong>' + esc(label) + '</strong>'
    + '<span class="badge ' + riskBadge + '">风险：' + esc(v.riskLevel || 'UNKNOWN') + '</span>'
    + '</div>'
    + '<div style="margin-top:5px;font-weight:700;">终态动作：' + esc(ACTION_CN[act] || act || '未判定') + '</div>'
    + '<div style="font-size:12px;color:var(--muted);margin-top:2px;">内容角色：' + esc(ROLE_CN[v.businessRole] || v.businessRole || '未归类') + '</div>'
    + '<div style="margin-top:5px;">' + esc(v.summary || '') + '</div>'
    + (metaBits.length ? '<div class="muted" style="font-size:11px;margin-top:4px;">' + esc(metaBits.join(' · ')) + '</div>' : '')
    + (sliceSrc ? '<div class="slice-preview-wrap"><img src="' + esc(sliceSrc) + '" />' + miniBoxesHtml + '</div>' : '')
    + '<div style="margin-top:6px;font-size:12px;"><strong>画面识别文字（' + (v.recognizedTexts?.length || 0) + '）：</strong><div>' + baked + '</div></div>'
    + '<div style="margin-top:6px;font-size:12px;"><strong>已排除衣服自身印花：</strong><div>' + prints + '</div></div>'
    + '</div>';
}

function renderBadCaseEditor(entry) {
  const existing = state.badCases[entry.id];
  const activePreset = state.pendingPreset || existing?.preset || null;
  const noteVal = existing ? existing.note : '';
  return '<div class="section-title">发现拆错/判错？一键标错题（自动写入整改单）</div>'
    + '<div class="preset-grid">'
    + BAD_CASE_PRESETS.map((p) =>
        '<button type="button" class="btn-preset' + (activePreset === p.code ? ' active' : '') + '" data-preset="' + p.code + '">' + esc(p.label) + '</button>'
      ).join('')
    + '</div>'
    + '<textarea class="badcase-note" id="badNoteInput" rows="2" placeholder="可选：补一句大白话说明（比如：这是品牌介绍应判固定保留 / 右侧竖排旧促销漏检）...">' + esc(noteVal) + '</textarea>'
    + '<div style="display:flex;gap:8px;margin-top:6px;">'
    + '<button class="btn btn-danger" id="saveBadCaseBtn">' + (existing ? '更新错题备注' : '保存为错题') + '</button>'
    + (existing ? '<button class="btn" id="removeBadCaseBtn">取消标记</button>' : '')
    + '</div>';
}

function renderUatTab() {
  const s = DATA.p02Summary;
  const cCounts = { slot: 0, keep: 0, rebuild: 0, clean: 0, raw: 0 };
  for (const c of DATA.buckets.bucketC) cCounts[classifyC(c)] += 1;

  let html = '<div class="kpi-grid">'
    + '<div class="kpi"><div class="k">蓝框 · 可改活字</div><div class="v" style="color:var(--blue)">' + s.bucketACount + '</div></div>'
    + '<div class="kpi"><div class="k">绿框 · 可换图槽</div><div class="v" style="color:var(--green)">' + cCounts.slot + '</div></div>'
    + '<div class="kpi"><div class="k">青框 · 固定保留</div><div class="v" style="color:var(--teal)">' + cCounts.keep + '</div></div>'
    + '<div class="kpi"><div class="k">橙重建 / 红必清 / 灰未扫</div><div class="v" style="color:var(--red)">' + cCounts.rebuild + ' / ' + cCounts.clean + ' / ' + cCounts.raw + '</div></div>'
    + '</div>';

  html += '<div class="section-title">5 分钟肉眼验收 4 问清单（只看左侧真图即可）</div>';
  for (const q of UAT_QUESTIONS) {
    const val = state.uatStatus[q.id];
    html += '<div class="uat-row">'
      + '<div><strong>' + esc(q.title) + '</strong><div class="muted" style="font-size:12px;margin-top:2px;">' + esc(q.desc) + '</div></div>'
      + '<div class="uat-btns">'
      + '<button type="button" class="uat-btn' + (val === 'PASS' ? ' pass-on' : '') + '" data-uat-id="' + q.id + '" data-uat-val="PASS">通过</button>'
      + '<button type="button" class="uat-btn' + (val === 'ISSUE' ? ' fail-on' : '') + '" data-uat-id="' + q.id + '" data-uat-val="ISSUE">有问题</button>'
      + '</div></div>';
  }

  html += '<div class="section-title">测试人署名（写入导出整改单）</div>'
    + '<input type="text" class="text-input" id="testerNameInput" placeholder="输入你的名字或昵称（可选）" value="' + esc(state.testerName) + '" />'
    + '<div class="section-title">解析概况</div>'
    + '<table class="kv-table">'
    + '<tr><th>状态 / 准入</th><td>' + esc(s.status) + ' / ' + esc(s.admissionStatus) + '</td></tr>'
    + '<tr><th>失真风险</th><td>' + s.lossHigh + ' 高 / ' + s.lossMedium + ' 中 / ' + s.lossLow + ' 低</td></tr>'
    + '<tr><th>字体授权</th><td>共 ' + s.fontsTotal + ' 种（需授权映射 ' + s.fontsLicenseMapped + '，未映射复核 ' + s.fontsUnmapped + '）</td></tr>'
    + '</table>'
    + '<div class="verdict-box verdict-raw" style="margin-top:10px;font-size:12px;">💡 <strong>怎么报问题？</strong>直接在左侧图上点任意错框 → 点一下错题标签按钮 → 点右上角「导出验收/整改单 (.md)」发回给开发沉淀进 <code>rules/</code>。</div>';

  return html;
}

function renderInspectTab() {
  if (!state.selectedId || !ITEM_BY_ID[state.selectedId]) {
    return '<div class="verdict-box verdict-raw">请在左侧真实商品图上点击任意彩色方框，或切到「桶 C 列表」选择一张切片查看终态动作与 AI 扫雷详情。</div>';
  }

  const entry = ITEM_BY_ID[state.selectedId];
  const it = entry.item;
  let html = '';

  if (entry.kind === 'A') {
    html += '<div class="verdict-box" style="background:#eff6ff;border-color:#bfdbfe;">'
      + '<strong>蓝框 · 可编辑活字（EDITABLE_TEXT）</strong>'
      + '<div style="font-size:15px;font-weight:700;margin-top:4px;">「' + esc(it.text) + '」</div>'
      + '</div>'
      + '<table class="kv-table">'
      + '<tr><th>图层路径</th><td>' + esc(it.layerPath) + ' (<code>' + esc(it.layerId) + '</code>)</td></tr>'
      + '<tr><th>字体</th><td><code>' + esc(it.primaryFont || 'unknown') + '</code></td></tr>'
      + '<tr><th>有效字号</th><td>' + esc(it.effectiveFontSize ?? '-') + ' px · 方向 ' + esc(it.orientation) + ' · 对齐 ' + esc(it.justification) + '</td></tr>'
      + '<tr><th>颜色</th><td>' + esc(it.colorHex || '-') + '</td></tr>'
      + '<tr><th>画布坐标</th><td><code>[' + it.bbox.left + ', ' + it.bbox.top + ', ' + it.bbox.right + ', ' + it.bbox.bottom + ']</code> (' + it.bbox.width + '×' + it.bbox.height + 'px)</td></tr>'
      + '</table>';
  } else if (entry.kind === 'B') {
    html += '<div class="verdict-box" style="background:#f5f3ff;border-color:#ddd6fe;">'
      + '<strong>紫框 · 结构图槽 / 装饰 / 智能对象（桶 B）</strong>'
      + '<div style="font-weight:700;margin-top:4px;">' + esc(it.layerPath) + '</div>'
      + '</div>'
      + '<table class="kv-table">'
      + '<tr><th>类型 / 角色</th><td>' + esc(it.kind) + ' / ' + esc(it.slotRole) + '</td></tr>'
      + '<tr><th>候选图槽</th><td>' + (it.isImageSlotCandidate ? '是' : '否') + '</td></tr>'
      + '<tr><th>画布坐标</th><td><code>[' + it.bbox.left + ', ' + it.bbox.top + ', ' + it.bbox.right + ', ' + it.bbox.bottom + ']</code> (' + it.bbox.width + '×' + it.bbox.height + 'px)</td></tr>'
      + '</table>';
  } else {
    html += '<div style="display:flex;justify-content:space-between;align-items:center;">'
      + '<strong>桶 C · ' + esc(it.sliceId || it.unitId) + '</strong>'
      + '<span class="muted" style="font-size:12px;">裁剪源：' + esc(it.cropSource || '未裁剪') + '</span>'
      + '</div>'
      + '<table class="kv-table" style="margin-top:6px;">'
      + '<tr><th>图层路径</th><td>' + esc(it.layerPath) + ' (<code>' + esc(it.layerId) + '</code>)</td></tr>'
      + '<tr><th>画布坐标</th><td><code>[' + it.bbox.left + ', ' + it.bbox.top + ', ' + it.bbox.right + ', ' + it.bbox.bottom + ']</code> (' + it.bbox.width + '×' + it.bbox.height + 'px)</td></tr>'
      + '<tr><th>活字重叠</th><td>' + esc(it.overlappingLiveTextCount) + ' 个活字层压在上方 · 优先级 ' + esc(it.priority) + '</td></tr>'
      + '<tr><th>入桶原因</th><td>' + esc((it.reasons || []).join(', ')) + '</td></tr>'
      + '</table>';

    html += renderVerdictCard(
      '主视觉评估' + (DATA.primaryVerdictsMeta ? ' (' + DATA.primaryVerdictsMeta.evaluator + ')' : ''),
      it.primaryVerdict,
      it.sliceSrc,
      it.sliceWidth || it.bbox.width,
      it.sliceHeight || it.bbox.height,
    );
    if (DATA.compareVerdictsMeta || it.compareVerdict) {
      html += renderVerdictCard(
        '对照视觉评估' + (DATA.compareVerdictsMeta ? ' (' + DATA.compareVerdictsMeta.evaluator + ')' : ''),
        it.compareVerdict,
        it.sliceSrc,
        it.sliceWidth || it.bbox.width,
        it.sliceHeight || it.bbox.height,
      );
    }
  }

  html += renderBadCaseEditor(entry);
  return html;
}

function renderSlicesTab() {
  if (!DATA.buckets.bucketC.length) return '<div class="muted">本 PSD 无桶 C 栅格候选。</div>';
  return DATA.buckets.bucketC.map((c) => {
    const st = classifyC(c);
    const tag = st === 'slot' ? '<span class="badge b-none">绿 · 可换图槽</span>'
      : st === 'keep' ? '<span class="badge b-low">青 · 固定保留</span>'
      : st === 'rebuild' ? '<span class="badge b-med">橙 · 数据重建</span>'
      : st === 'clean' ? '<span class="badge b-high">红 · 必清/删换</span>'
      : '<span class="badge b-med">待扫雷</span>';
    const hasBad = Boolean(state.badCases['C:' + c.unitId]);
    return '<div class="list-card" data-select="C:' + esc(c.unitId) + '">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">'
      + '<strong>' + esc(c.sliceId || c.layerId) + ' · ' + esc(c.layerName) + '</strong>'
      + '<span>' + tag + (hasBad ? ' <span class="badge b-high">已标错题</span>' : '') + '</span>'
      + '</div>'
      + '<div class="muted" style="font-size:11px;margin-top:3px;">' + esc(c.layerPath) + ' · ' + c.bbox.width + '×' + c.bbox.height + 'px · 活字重叠 ' + c.overlappingLiveTextCount + '</div>'
      + (c.primaryVerdict?.summary ? '<div style="font-size:12px;margin-top:4px;">' + esc(c.primaryVerdict.summary) + '</div>' : '')
      + '</div>';
  }).join('');
}

function renderFontsTab() {
  if (!DATA.fontEntries.length && !DATA.lossItems.length) return '<div class="muted">本 PSD 无检出字体与失真告警。</div>';
  let html = '<div class="section-title">字体版权与开源替代（共 ' + DATA.fontEntries.length + ' 种）</div>';
  html += DATA.fontEntries.map((f) => {
    const badge = f.status === 'FREE_OPEN_SOURCE' ? 'b-none'
      : f.status === 'LICENSE_REQUIRED_MAPPED' ? 'b-med'
      : 'b-high';
    return '<div class="list-card" style="cursor:default;">'
      + '<div style="display:flex;justify-content:space-between;gap:6px;">'
      + '<strong>' + esc(f.displayName || f.postscriptName) + '</strong>'
      + '<span class="badge ' + badge + '">' + esc(f.status) + '</span>'
      + '</div>'
      + '<div class="muted" style="font-size:11px;margin-top:3px;">PostScript: <code>' + esc(f.postscriptName) + '</code> · 可见层 ' + f.visibleLayerCount + '</div>'
      + (f.recommendedPrimary ? '<div style="font-size:12px;margin-top:4px;">推荐开源字：<strong>' + esc(f.recommendedPrimary) + '</strong>（字宽风险：' + esc(f.widthChangeRisk || '-') + '）</div>' : '')
      + '</div>';
  }).join('');

  if (DATA.lossItems.length) {
    html += '<div class="section-title">前 ' + DATA.lossItems.length + ' 条失真风险</div>';
    html += DATA.lossItems.map((r) => {
      const bc = r.severity === 'HIGH' ? 'b-high' : r.severity === 'MEDIUM' ? 'b-med' : 'b-low';
      return '<div class="list-card" style="cursor:default;"><span class="badge ' + bc + '">' + esc(r.severity) + '</span> <strong>' + esc(r.code) + '</strong><div class="muted" style="font-size:12px;margin-top:3px;">' + esc(r.layerPath) + ' — ' + esc(r.message) + '</div></div>';
    }).join('');
  }
  return html;
}

function renderDriftTab() {
  const rm = DATA.runtimeMeta || {};
  if (rm.mode === 'STANDALONE_BUNDLE') {
    return '<div class="verdict-box verdict-slot">'
      + '<strong>外部独立测试包（Standalone Bundle）</strong>'
      + '<div style="font-size:12px;margin-top:4px;">本包内置 CreateAll P02 解析引擎与 rules/ 规则库，无需拉取主代码仓或配置私有密钥即可在 Mac / Windows 运行。</div>'
      + '</div>'
      + '<table class="kv-table">'
      + '<tr><th>分发版本</th><td><code>' + esc(rm.bundleVersion || '1.3.0') + '</code></td></tr>'
      + '<tr><th>打包时间</th><td>' + esc(rm.builtAt || '-') + '</td></tr>'
      + '<tr><th>引擎版本</th><td><code>' + esc(rm.templateParserVersion || '-') + '</code>（<code>ag-psd ' + esc(rm.agPsdVersion || '-') + '</code>）</td></tr>'
      + '<tr><th>回流方式</th><td>点击顶部「导出验收/整改单 (.md)」发回主开发仓沉淀进 <code>rules/</code></td></tr>'
      + '</table>';
  }
  const dr = DATA.driftReport;
  if (!dr) return '<div class="muted">未运行系统联动检查（drift-check）。</div>';
  let html = '<div class="verdict-box ' + (dr.driftCount === 0 ? 'verdict-slot' : 'verdict-raw') + '">'
    + '<strong>CreateAll 系统联动体检</strong>'
    + '<div style="font-size:12px;margin-top:4px;">目标仓：<code>' + esc(dr.repoPath) + '</code><br/>生效策略：<code>' + esc(DATA.policyMeta.sourceLabel) + '</code></div>'
    + '</div>';
  html += (dr.checks || []).map((c) => {
    const bc = c.status === 'SYNCED' ? 'b-none' : c.status === 'DRIFT' ? 'b-high' : 'b-med';
    return '<div class="list-card" style="cursor:default;">'
      + '<div style="display:flex;justify-content:space-between;gap:6px;">'
      + '<strong>' + esc(c.id) + ' · ' + esc(c.title) + '</strong>'
      + '<span class="badge ' + bc + '">' + esc(c.status) + '</span>'
      + '</div>'
      + '<div style="font-size:12px;margin-top:4px;">' + esc(c.detail) + '</div>'
      + '<div class="muted" style="font-size:11px;margin-top:3px;">系统落位：<code>' + esc(c.repoFile) + '</code></div>'
      + '</div>';
  }).join('');
  return html;
}

function syncTabs() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.tab);
  });
}

function saveCurrentBadCase(presetCodeOverride) {
  if (!state.selectedId) return;
  const entry = ITEM_BY_ID[state.selectedId];
  const preset = presetCodeOverride || state.pendingPreset || state.badCases[state.selectedId]?.preset || 'CUSTOM_ISSUE';
  const presetObj = BAD_CASE_PRESETS.find((p) => p.code === preset);
  const rawNote = (document.getElementById('badNoteInput')?.value || '').trim();
  state.pendingPreset = preset;
  state.badCases[state.selectedId] = {
    id: state.selectedId,
    kind: entry.kind,
    preset,
    presetLabel: presetObj ? presetObj.label : '自定义问题',
    layerId: entry.item.layerId || null,
    unitId: entry.item.unitId || null,
    layerPath: entry.item.layerPath,
    sliceId: entry.item.sliceId || null,
    bbox: entry.bbox,
    note: rawNote || (presetObj ? presetObj.label : '待排查错题'),
  };
  updateCounts();
  renderOverlay();
  renderSidebar();
}

function renderSidebar() {
  const body = document.getElementById('panelBody');
  if (state.tab === 'uat') body.innerHTML = renderUatTab();
  else if (state.tab === 'inspect') body.innerHTML = renderInspectTab();
  else if (state.tab === 'slices') body.innerHTML = renderSlicesTab();
  else if (state.tab === 'fonts') body.innerHTML = renderFontsTab();
  else body.innerHTML = renderDriftTab();

  body.querySelectorAll('[data-select]').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedId = el.getAttribute('data-select');
      state.pendingPreset = state.badCases[state.selectedId]?.preset || null;
      state.tab = 'inspect';
      syncTabs();
      renderOverlay();
      renderSidebar();
    });
  });

  body.querySelectorAll('[data-uat-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const qid = btn.getAttribute('data-uat-id');
      const val = btn.getAttribute('data-uat-val');
      state.uatStatus[qid] = state.uatStatus[qid] === val ? undefined : val;
      renderSidebar();
    });
  });

  const testerInput = document.getElementById('testerNameInput');
  if (testerInput) {
    testerInput.addEventListener('input', (e) => {
      state.testerName = e.target.value;
    });
  }

  body.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      saveCurrentBadCase(btn.getAttribute('data-preset'));
    });
  });

  const saveBtn = document.getElementById('saveBadCaseBtn');
  if (saveBtn) {
    saveBtn.addEventListener('click', () => saveCurrentBadCase(null));
  }
  const removeBtn = document.getElementById('removeBadCaseBtn');
  if (removeBtn && state.selectedId) {
    removeBtn.addEventListener('click', () => {
      delete state.badCases[state.selectedId];
      state.pendingPreset = null;
      updateCounts();
      renderOverlay();
      renderSidebar();
    });
  }
}

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.tab = btn.dataset.tab;
    syncTabs();
    renderSidebar();
  });
});

['chkA','chkB','chkCSlot','chkCKeep','chkCRebuild','chkCClean','chkCRaw'].forEach((id) => {
  document.getElementById(id).addEventListener('change', renderOverlay);
});

document.getElementById('zoomBtn').addEventListener('click', () => {
  const wrap = document.getElementById('stageWrap');
  if (!wrap) return;
  state.zoomFull = !state.zoomFull;
  wrap.style.width = state.zoomFull ? (DATA.canvasWidth + 'px') : '560px';
  document.getElementById('zoomBtn').textContent = state.zoomFull
    ? '画布宽度：原图 ' + DATA.canvasWidth + 'px（切紧凑 560px）'
    : '画布宽度：560px（切原图 ' + DATA.canvasWidth + 'px）';
});

document.getElementById('exportBadCasesBtn').addEventListener('click', () => {
  const lines = [
    '# CreateAll PSD 验收与系统回流整改单',
    '',
    '- 验收样本：' + DATA.title,
    '- 画布尺寸：' + DATA.canvasWidth + '×' + DATA.canvasHeight + 'px',
    '- 测试人：' + (state.testerName.trim() || '未署名'),
    '- 运行模式：' + (DATA.runtimeMeta?.mode || 'DEV_LINKED') + (DATA.runtimeMeta?.bundleVersion ? ' (v' + DATA.runtimeMeta.bundleVersion + ')' : ''),
    '- 视觉评估方：' + (DATA.primaryVerdictsMeta?.evaluator || '未执行视觉扫雷'),
    '- 导出时间：' + new Date().toISOString(),
    '',
    '## 一、4 问肉眼验收结果',
  ];
  for (const q of UAT_QUESTIONS) {
    const v = state.uatStatus[q.id];
    const icon = v === 'PASS' ? '[PASS]' : v === 'ISSUE' ? '[ISSUE]' : '[未勾]';
    lines.push('- ' + icon + ' **' + q.title + '**');
  }
  lines.push('', '## 二、人工标注 Bad Cases（直接回流沉淀进 rules/）');
  const badList = Object.values(state.badCases);
  if (!badList.length) {
    lines.push('- （本次未标出单点 Bad Case）');
  } else {
    badList.forEach((b, i) => {
      lines.push((i + 1) + '. **[' + b.presetLabel + ']** \`' + b.id + '\`' + (b.sliceId ? ' (' + b.sliceId + ')' : ''));
      lines.push('   - 图层路径：\`' + b.layerPath + '\`');
      lines.push('   - 坐标：\`[' + b.bbox.left + ', ' + b.bbox.top + ', ' + b.bbox.right + ', ' + b.bbox.bottom + ']\`');
      lines.push('   - 现象备注：' + b.note);
    });
  }
  if (DATA.driftReport && Array.isArray(DATA.driftReport.checks)) {
    lines.push('', '## 三、Skill ↔ 系统漂移项（drift-check）');
    DATA.driftReport.checks.forEach((c) => {
      lines.push('- [' + c.status + '] **' + c.id + '** ' + c.title + ' → \`' + c.repoFile + '\`：' + c.detail);
    });
  }
  const blob = new Blob([lines.join('\\n')], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'createall-system-sync-ticket.md';
  a.click();
});

updateCounts();
renderOverlay();
renderSidebar();
</script>
</body>
</html>`;
}
