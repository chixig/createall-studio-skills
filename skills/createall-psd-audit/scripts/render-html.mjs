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
 * Generates a self-contained, zero-CDN, 0px-drift interactive visual verification HTML page (v2.0).
 * Aligned with CreateAll P02 v2.3 Business Semantic Manifest:
 * - Primary view: Modules + 3-way business dispositions (EDITABLE [text/image/dynamic] / FIXED [struct/bg] / DELETABLE)
 * - ZERO corner text tags inside overlay boxes (clean outlines only).
 * - Strict inverse-area z-index + coordinate hit-testing with overlap switcher (backgrounds never block foreground clicks).
 * - Fused Bucket C vision audit: model/product photo slots with small corner badges remain EDITABLE photo slots with a warning badge.
 * - Zero horizontal clipping in sidebar panels.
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
    semanticScenarios,
    buckets,
    fontEntries,
    lossItems,
    primaryVerdictsMeta,
    compareVerdictsMeta,
    driftReport,
    policyMeta,
  } = payload;

  const isStandalone = runtimeMeta?.mode === 'STANDALONE_BUNDLE';
  const hasSemantic = Boolean(semanticScenarios?.BRAND_OWN_PSD?.objects?.length || semanticScenarios?.BRAND_OWN_PSD?.modules?.length);
  const hasExternalScenario = Boolean(semanticScenarios?.EXTERNAL_REF_LINK_OR_IMAGE?.objects?.length);
  const driftCount = driftReport && Array.isArray(driftReport.checks)
    ? driftReport.checks.filter((c) => c.status === 'DRIFT').length
    : 0;
  const totalChecks = driftReport && Array.isArray(driftReport.checks) ? driftReport.checks.length : 0;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)} — CreateAll PSD 视觉验收台 v2.0</title>
<style>
  :root {
    --bg: #f4f6fa;
    --panel: #ffffff;
    --ink: #172033;
    --muted: #5a657a;
    --line: #dde3ee;
    --blue: #2563eb;
    --green: #16a34a;
    --orange: #ea580c;
    --slate: #64748b;
    --slate-bg: #94a3b8;
    --red: #dc2626;
    --amber: #d97706;
    --teal: #0d9488;
    --purple: #7c3aed;
    --header-h: 56px;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; max-width: 100%; overflow-x: clip; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Helvetica Neue", sans-serif;
    background: var(--bg);
    color: var(--ink);
    font-size: 13px;
    line-height: 1.5;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 2000;
    background: #0f172a;
    color: #fff;
    padding: 10px 16px;
    border-bottom: 1px solid #243047;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 14px;
  }
  .header-title { min-width: 0; flex: 1 1 320px; }
  header h1 {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub-meta {
    font-size: 11px;
    color: #b7c3d9;
    margin-top: 2px;
    overflow-wrap: anywhere;
  }
  .header-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
    align-items: center;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
  }
  .pill-ok { background: rgba(22,163,74,.2); color: #86efac; border: 1px solid rgba(134,239,172,.35); }
  .pill-warn { background: rgba(217,119,6,.24); color: #fcd34d; border: 1px solid rgba(252,211,77,.42); }
  .pill-info { background: rgba(37,99,235,.26); color: #bfdbfe; border: 1px solid rgba(191,219,254,.38); }
  .btn {
    border: 1px solid var(--line);
    background: #fff;
    color: var(--ink);
    padding: 5px 10px;
    border-radius: 7px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
  }
  .btn:hover { background: #eff6ff; border-color: #bfdbfe; }
  .btn-dark { background: #1e293b; color: #f8fafc; border-color: #334155; }
  .btn-dark:hover { background: #334155; }
  .btn-danger { background: #fef2f2; color: #b91c1c; border-color: #fecaca; }
  .btn-danger:hover { background: #fee2e2; }
  .btn-sm { padding: 3px 8px; font-size: 11px; }

  .toolbar {
    position: sticky;
    top: var(--header-h);
    z-index: 1900;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
    padding: 8px 16px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    box-shadow: 0 2px 6px rgba(15,23,42,.04);
  }
  .toolbar-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 8px;
    align-items: center;
  }
  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 9px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: #fff;
    cursor: pointer;
    user-select: none;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
  }
  .toggle:hover { border-color: #94a3b8; background: #f8fafc; }
  .toggle input { margin: 0; accent-color: #0f172a; }
  .toggle.amber-focus { border-color: #fcd34d; background: #fffbeb; color: #92400e; }
  .toggle.mod-focus { border-color: #cbd5e1; background: #f1f5f9; color: #0f172a; }
  .dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
  .dot-text { background: var(--blue); }
  .dot-photo { background: var(--green); }
  .dot-dyn { background: var(--orange); }
  .dot-fix { background: var(--slate); }
  .dot-bg { background: var(--slate-bg); border: 1px dashed #475569; }
  .dot-del { background: var(--red); }
  .dot-pending { background: var(--amber); }
  .dot-mod { background: #0f172a; border-radius: 2px; height: 3px; width: 11px; }
  .dot-a { background: var(--blue); }
  .dot-b { background: var(--purple); }
  .dot-c-slot { background: var(--green); }
  .dot-c-keep { background: var(--teal); }
  .dot-c-rebuild { background: var(--orange); }
  .dot-c-clean { background: var(--red); }
  .dot-c-raw { background: var(--amber); }

  .seg-group {
    display: inline-flex;
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
    background: #f8fafc;
  }
  .seg-btn {
    border: 0;
    background: transparent;
    padding: 4px 10px;
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
    cursor: pointer;
    white-space: nowrap;
  }
  .seg-btn + .seg-btn { border-left: 1px solid var(--line); }
  .seg-btn.active { background: #0f172a; color: #fff; }
  .toolbar-meta { font-size: 11px; color: var(--muted); margin-left: auto; white-space: nowrap; }

  .workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(360px, 460px);
    gap: 14px;
    padding: 14px 16px 40px;
    align-items: start;
    max-width: 100%;
  }
  @media (max-width: 980px) {
    .workspace { grid-template-columns: minmax(0, 1fr); }
    .sidebar { position: static !important; max-height: none !important; }
  }

  .stage-card {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 14px 14px 20px;
    overflow: auto;
    min-width: 0;
  }
  .stage-hint {
    font-size: 11px;
    color: var(--muted);
    margin: 0 0 10px;
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 6px;
  }
  .stage-shell {
    display: flex;
    justify-content: center;
    padding-left: 148px;
    transition: padding-left .15s ease;
  }
  .stage-shell.no-gutter { padding-left: 0; }
  .stage-wrap {
    position: relative;
    isolation: isolate;
    z-index: 1;
    line-height: 0;
    box-shadow: 0 4px 24px rgba(15,23,42,.10);
    background: #fff;
    flex-shrink: 0;
  }
  .stage-wrap img {
    display: block;
    width: 100%;
    height: auto;
    user-select: none;
    pointer-events: none;
  }
  .overlay-layer {
    position: absolute;
    inset: 0;
    cursor: crosshair;
  }
  .module-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 1500;
  }
  .module-cut {
    position: absolute;
    left: 0;
    right: 0;
    border-top: 2px dashed rgba(15, 23, 42, 0.72);
    pointer-events: none;
  }
  .module-subcut {
    position: absolute;
    left: 0;
    right: 0;
    border-top: 1px dotted rgba(71, 85, 105, 0.55);
    pointer-events: none;
  }
  .module-gutter-tag {
    position: absolute;
    left: -10px;
    transform: translate(-100%, -2px);
    max-width: 136px;
    padding: 3px 7px;
    border-radius: 6px;
    background: #0f172a;
    color: #fff;
    font-size: 10px;
    font-weight: 700;
    line-height: 1.3;
    white-space: normal;
    word-break: break-word;
    box-shadow: 0 2px 6px rgba(15,23,42,.18);
    pointer-events: auto;
    cursor: pointer;
  }
  .module-gutter-tag.pending { background: #b45309; }
  .module-gutter-tag small { display: block; font-weight: 500; opacity: .82; font-size: 9px; }

  .bbox {
    position: absolute;
    box-sizing: border-box;
    border-style: solid;
    border-width: 2px;
    pointer-events: none;
  }
  .bbox.hovered {
    outline: 2px solid #0f172a;
    z-index: 1450 !important;
  }
  .bbox.selected {
    outline: 3px solid #0f172a;
    box-shadow: 0 0 0 2px #fff;
    z-index: 1480 !important;
  }
  .bbox.bad-marked {
    box-shadow: inset 0 0 0 2px #dc2626, 0 0 0 2px #fde047;
  }
  /* v2.3 semantic colors */
  .bbox-text { border-color: var(--blue); background: rgba(37,99,235,.05); }
  .bbox-photo { border-color: var(--green); background: rgba(22,163,74,.06); border-width: 2.2px; }
  .bbox-photo-warn { border-color: #16a34a; background: rgba(245,158,11,.10); border-width: 2.5px; border-style: dashed; }
  .bbox-dyn { border-color: var(--orange); background: rgba(234,88,12,.08); border-width: 2.2px; }
  .bbox-fix { border-color: var(--slate); background: rgba(100,116,139,.05); border-style: dashed; border-width: 1.5px; }
  .bbox-bg { border-color: var(--slate-bg); background: rgba(148,163,184,.05); border-style: dotted; border-width: 1.5px; }
  .bbox-del { border-color: var(--red); background: rgba(220,38,38,.10); border-width: 2.5px; }
  /* legacy colors */
  .bbox-a { border-color: var(--blue); background: rgba(37,99,235,.05); }
  .bbox-b { border-color: var(--purple); background: rgba(124,58,237,.05); border-style: dashed; }
  .bbox-c-slot { border-color: var(--green); background: rgba(22,163,74,.07); border-width: 2.2px; }
  .bbox-c-keep { border-color: var(--teal); background: rgba(13,148,136,.07); border-width: 2.2px; }
  .bbox-c-rebuild { border-color: var(--orange); background: rgba(234,88,12,.09); border-width: 2.2px; }
  .bbox-c-clean { border-color: var(--red); background: rgba(220,38,38,.10); border-width: 2.5px; }
  .bbox-c-raw { border-color: var(--amber); background: rgba(217,119,6,.08); border-style: dashed; }

  .sidebar {
    position: sticky;
    top: 136px;
    max-height: calc(100vh - 150px);
    min-width: 0;
    max-width: 100%;
    overflow-x: hidden;
    overflow-y: auto;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    display: flex;
    flex-direction: column;
  }
  .tabs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    border-bottom: 1px solid var(--line);
    background: #f8fafc;
    border-radius: 12px 12px 0 0;
    position: sticky;
    top: 0;
    z-index: 20;
  }
  .tab {
    border: 0;
    background: transparent;
    padding: 9px 3px;
    font-size: 11px;
    font-weight: 700;
    color: var(--muted);
    cursor: pointer;
    border-bottom: 2px solid transparent;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tab.active { color: var(--blue); border-bottom-color: var(--blue); background: #fff; }
  .panel-body { padding: 12px 13px 18px; min-width: 0; max-width: 100%; }

  .kpi-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 7px; margin-bottom: 10px; }
  .kpi {
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 7px 8px;
    background: #f8fafc;
    min-width: 0;
    cursor: pointer;
    transition: border-color .12s ease, background-color .12s ease;
  }
  .kpi:hover { border-color: #93c5fd; background: #eff6ff; }
  .kpi.active { border-color: #0f172a; background: #fff; box-shadow: 0 0 0 1px #0f172a; }
  .kpi .k { font-size: 10px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .kpi .v { font-size: 15px; font-weight: 800; margin-top: 1px; }

  .list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin: 8px 0 7px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--line);
  }
  .list-header b { font-size: 12px; color: var(--ink); }
  .item-list-card {
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 8px 9px;
    margin-bottom: 6px;
    cursor: pointer;
    background: #fff;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .item-list-card:hover { border-color: #93c5fd; background: #f8fbff; }
  .item-list-card.active { border-color: #0f172a; background: #f8fafc; box-shadow: 0 0 0 1px #0f172a; }
  .item-list-card.pending { border-left: 3px solid var(--amber); }
  .item-list-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
  .item-idx { font-size: 10px; font-weight: 800; color: var(--muted); }
  .item-list-title { font-size: 12px; font-weight: 700; color: var(--ink); margin-top: 3px; line-height: 1.35; }
  .item-list-meta { font-size: 11px; color: var(--muted); margin-top: 2px; }
  .item-list-reason { font-size: 11px; color: #b45309; margin-top: 3px; background: #fffbeb; border-radius: 5px; padding: 2px 6px; display: inline-block; }

  .detail-nav-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex-wrap: wrap;
    border: 1px solid var(--line);
    background: #f8fafc;
    border-radius: 8px;
    padding: 6px 8px;
    margin-bottom: 9px;
  }
  .detail-nav-group { display: inline-flex; align-items: center; gap: 5px; }
  .nav-counter { font-size: 11px; font-weight: 700; color: var(--muted); padding: 0 3px; white-space: nowrap; }

  .overlap-bar {
    border: 1px solid #cbd5e1;
    background: #f1f5f9;
    border-radius: 8px;
    padding: 7px 8px;
    margin-bottom: 10px;
  }
  .overlap-title { font-size: 11px; font-weight: 700; color: #334155; margin-bottom: 5px; }
  .overlap-pills { display: flex; flex-wrap: wrap; gap: 5px; }
  .ov-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 7px;
    border-radius: 6px;
    border: 1px solid #cbd5e1;
    background: #fff;
    font-size: 11px;
    cursor: pointer;
    max-width: 100%;
    overflow-wrap: anywhere;
    text-align: left;
  }
  .ov-pill.active { background: #0f172a; border-color: #0f172a; color: #fff; }

  .section-title { font-size: 11px; font-weight: 700; color: var(--muted); margin: 12px 0 6px; letter-spacing: .02em; }
  .kv-table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
    font-size: 12px;
  }
  .kv-table th, .kv-table td {
    border-bottom: 1px solid #eef2f7;
    padding: 5px 4px;
    text-align: left;
    vertical-align: top;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .kv-table th { width: 88px; color: var(--muted); font-weight: 600; }

  .verdict-box {
    border-radius: 9px;
    padding: 9px 11px;
    margin: 0 0 10px;
    border: 1px solid var(--line);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .v-text { background: #eff6ff; border-color: #bfdbfe; }
  .v-photo { background: #f0fdf4; border-color: #bbf7d0; }
  .v-photo-warn { background: #fffbeb; border-color: #fde68a; }
  .v-dyn { background: #fff7ed; border-color: #fed7aa; }
  .v-fix { background: #f8fafc; border-color: #cbd5e1; }
  .v-del { background: #fef2f2; border-color: #fecaca; }

  .badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 10px;
    font-weight: 700;
    white-space: nowrap;
  }
  .b-blue { background: #dbeafe; color: #1d4ed8; }
  .b-green { background: #dcfce7; color: #15803d; }
  .b-orange { background: #ffedd5; color: #c2410c; }
  .b-slate { background: #e2e8f0; color: #334155; }
  .b-red { background: #fee2e2; color: #b91c1c; }
  .b-amber { background: #fef3c7; color: #b45309; }
  .b-teal { background: #ccfbf1; color: #0f766e; }

  .preset-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    margin: 6px 0 8px;
  }
  .btn-preset {
    border: 1px solid #cbd5e1;
    background: #f8fafc;
    color: #1e293b;
    padding: 6px 7px;
    border-radius: 7px;
    cursor: pointer;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.3;
    text-align: left;
    white-space: normal;
    word-break: break-word;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .btn-preset:hover { background: #fef2f2; border-color: #fca5a5; color: #991b1b; }
  .btn-preset.active { background: #dc2626; border-color: #b91c1c; color: #fff; }

  .note-input {
    width: 100%;
    max-width: 100%;
    min-height: 56px;
    border: 1px solid var(--line);
    border-radius: 7px;
    padding: 7px 8px;
    font-size: 12px;
    font-family: inherit;
    resize: vertical;
  }

  .module-card {
    border: 1px solid var(--line);
    border-radius: 9px;
    padding: 9px 10px;
    margin-bottom: 8px;
    cursor: pointer;
    background: #fff;
    min-width: 0;
  }
  .module-card:hover { border-color: #93c5fd; background: #f8fbff; }
  .module-card.pending { border-left: 3px solid var(--amber); }
  .module-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
  .module-card-meta { font-size: 11px; color: var(--muted); margin-top: 3px; overflow-wrap: anywhere; }
  .mini-chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 5px; }

  .slice-card {
    border: 1px solid var(--line);
    border-radius: 9px;
    padding: 9px 10px;
    margin-bottom: 8px;
    cursor: pointer;
    background: #fff;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .slice-card:hover { border-color: #93c5fd; background: #f8fbff; }
  .slice-card.active { border-color: #0f172a; box-shadow: 0 0 0 1px #0f172a; }
  .slice-preview-wrap {
    border: 1px solid var(--line);
    border-radius: 7px;
    overflow: hidden;
    background: repeating-conic-gradient(#f1f5f9 0% 25%, #fff 0% 50%) 50% / 14px 14px;
    margin: 7px 0;
    max-width: 100%;
  }
  .slice-preview-wrap img { display: block; width: 100%; height: auto; max-height: 260px; object-fit: contain; }

  .ocr-list { list-style: none; padding: 0; margin: 6px 0; }
  .ocr-list li {
    border: 1px solid #eef2f7;
    background: #f8fafc;
    border-radius: 6px;
    padding: 5px 7px;
    margin-bottom: 4px;
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  .check-card {
    border: 1px solid var(--line);
    border-radius: 9px;
    padding: 9px 10px;
    margin-bottom: 8px;
    background: #fff;
  }
  .check-q { font-size: 12px; font-weight: 700; margin-bottom: 3px; }
  .check-hint { font-size: 11px; color: var(--muted); margin-bottom: 6px; }
  .check-btns { display: flex; gap: 6px; flex-wrap: wrap; }
  .check-btn {
    border: 1px solid var(--line); background: #f8fafc; border-radius: 6px;
    padding: 3px 10px; font-size: 11px; font-weight: 600; cursor: pointer;
  }
  .check-btn.ok.active { background: #dcfce7; border-color: #16a34a; color: #166534; }
  .check-btn.fail.active { background: #fee2e2; border-color: #dc2626; color: #991b1b; }
  .check-btn.na.active { background: #e2e8f0; border-color: #64748b; color: #334155; }

  .data-table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
    font-size: 11px;
  }
  .data-table th, .data-table td {
    border-bottom: 1px solid #eef2f7;
    padding: 5px 4px;
    text-align: left;
    vertical-align: top;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .data-table th { color: var(--muted); background: #f8fafc; font-weight: 700; }

  details.tech-box {
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 6px 9px;
    background: #f8fafc;
    margin-top: 8px;
  }
  details.tech-box summary { cursor: pointer; font-size: 11px; font-weight: 700; color: #475569; }
  .warn-banner {
    background: #fffbeb;
    border: 1px solid #fcd34d;
    color: #92400e;
    border-radius: 7px;
    padding: 6px 8px;
    font-size: 11px;
    margin: 6px 0;
  }
  code {
    background: #f1f5f9;
    padding: 1px 4px;
    border-radius: 4px;
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  .empty-state { color: var(--muted); font-size: 12px; padding: 14px 4px; text-align: center; }
</style>
</head>
<body>
<header id="appHeader">
  <div class="header-title">
    <h1>${escapeHtml(title)} — CreateAll PSD 视觉验收台</h1>
    <div class="sub-meta">
      画布 ${canvasWidth}×${canvasHeight}px${compositeDownscaled ? '（预览等比缩放，坐标已回算）' : ''}
      · 引擎 ${escapeHtml(runtimeMeta?.templateParserVersion || p02Summary?.schemaVersion || '-')}
      · ${isStandalone ? '独立测试包' : '开发联动态'}
      · ${imagesEmbedded ? '单文件内嵌图' : '外链本地切片'}
      · 生成 ${escapeHtml(generatedAt.slice(0, 19).replace('T', ' '))}
    </div>
  </div>
  <div class="header-actions">
    ${isStandalone
      ? `<span class="pill pill-info">独立包 v${escapeHtml(runtimeMeta?.bundleVersion || '-')}</span>`
      : `<span class="pill ${driftCount === 0 ? 'pill-ok' : 'pill-warn'}">${driftCount === 0 ? `系统联动已同步 (${totalChecks}/${totalChecks})` : `联动漂移 ${driftCount} 项`}</span>`}
    <span class="pill pill-info" id="badCountPill">已标错题 0 条</span>
    <button class="btn btn-dark" id="btnExportMd">导出验收/整改单 (.md)</button>
  </div>
</header>

<div class="toolbar" id="toolbar"></div>

<div class="workspace">
  <div class="stage-card" id="stageCard">
    <div class="stage-hint">
      <span>点击画布任意位置自动锁定最上层前景对象；如遇图层重叠，右侧顶部会列出全部重叠对象供切换。框内零标签，不遮挡原图。</span>
      <span id="stageCursorInfo"></span>
    </div>
    <div class="stage-shell ${hasSemantic ? '' : 'no-gutter'}" id="stageShell">
      <div class="stage-wrap" id="stageWrap" style="width:560px">
        ${compositeSrc
          ? `<img id="compositeImg" src="${escapeHtml(compositeSrc)}" alt="PSD composite" />`
          : `<div style="width:560px;height:400px;display:flex;align-items:center;justify-content:center;color:#94a3b8">无合成预览图</div>`}
        <div class="overlay-layer" id="overlayLayer"></div>
        <div class="module-layer" id="moduleLayer"></div>
      </div>
    </div>
  </div>

  <aside class="sidebar">
    <div class="tabs">
      <button class="tab active" data-tab="modules">${hasSemantic ? '模块大纲' : '概览'}</button>
      <button class="tab" data-tab="detail">对象详情</button>
      <button class="tab" data-tab="audit">4问验收</button>
      <button class="tab" data-tab="slices">死图切片</button>
    </div>
    <div class="panel-body" id="panelBody"></div>
  </aside>
</div>

<script>
const DATA = ${safeJsonForScript({
  title,
  generatedAt,
  canvasWidth,
  canvasHeight,
  hasSemantic,
  hasExternalScenario,
  runtimeMeta,
  p02Summary,
  semanticScenarios: semanticScenarios || {},
  buckets: buckets || { bucketA: [], bucketB: [], bucketC: [] },
  fontEntries: fontEntries || [],
  lossItems: lossItems || [],
  primaryVerdictsMeta: primaryVerdictsMeta || null,
  compareVerdictsMeta: compareVerdictsMeta || null,
  driftReport: driftReport || null,
  policyMeta: policyMeta || {},
})};

const STORAGE_KEY = 'createall_psd_audit_v2_' + DATA.title + '_' + DATA.canvasWidth + 'x' + DATA.canvasHeight;

const STATE = {
  scenario: 'BRAND_OWN_PSD',
  tab: 'modules',
  listFilter: null,
  zoomWidth: 560,
  showModules: DATA.hasSemantic,
  filters: DATA.hasSemantic
    ? { text: true, photo: true, dyn: true, fix: false, bg: false, del: true, onlyPending: false }
    : { a: true, b: false, cSlot: true, cKeep: true, cRebuild: true, cClean: true, cRaw: true },
  selectedId: null,
  overlapIds: [],
  hoveredId: null,
  checks: {},
  badCases: {},
};

const PENDING_REASON_LABELS = {
  LOW_CONFIDENCE_AMBIGUITY: '需人工复核（系统把握不足或归属有歧义）',
  OWNERSHIP_OR_SCENARIO_UNKNOWN: '归属/场景待确认（请确认保留、替换或移除）',
  UNVERIFIED_CLEAN_BACKDROP: '未核实底图是否干净（删改前请确认底图）',
  CROSS_FIELD_FACT_CONFLICT: '跨区域事实冲突（请核对成分/品牌信息）',
  CATEGORY_CONFLICT: '品类冲突（与整页服装品类不一致）',
  REVEAL_HIDDEN_CONTENT_RISK: '删改可能露出底层隐藏旧内容',
};

function formatPendingReason(code) {
  return PENDING_REASON_LABELS[code] || code;
}

const LIST_FILTER_TITLES = {
  pending: '待确认清单',
  text: '可编辑·文字',
  photo: '可编辑·图片',
  dyn: '可编辑·动态',
  fixedAll: '固定（含底图）',
  del: '建议移除',
};

function getItemsForListFilter(filterKey) {
  if (!filterKey) return [];
  return ALL_ITEMS.filter((it) => {
    if (filterKey === 'pending') return it.pending;
    if (filterKey === 'fixedAll') return it.cat === 'fix' || it.cat === 'bg';
    return it.cat === filterKey;
  }).sort((a, b) => {
    if (a.bbox.top !== b.bbox.top) return a.bbox.top - b.bbox.top;
    return a.bbox.left - b.bbox.left;
  });
}

try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  if (saved && typeof saved === 'object') {
    STATE.checks = saved.checks || {};
    STATE.badCases = saved.badCases || {};
  }
} catch {}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ checks: STATE.checks, badCases: STATE.badCases }));
  } catch {}
  updateBadCountPill();
}

function esc(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function areaOf(b) {
  if (!b) return 0;
  return Math.max(0, Number(b.width || (b.right - b.left) || 0)) * Math.max(0, Number(b.height || (b.bottom - b.top) || 0));
}

function getSliceByUnitOrLayer() {
  const byLayer = new Map();
  for (const c of (DATA.buckets.bucketC || [])) {
    if (c.layerId) {
      const list = byLayer.get(c.layerId) || [];
      list.push(c);
      byLayer.set(c.layerId, list);
    }
  }
  return byLayer;
}

const SLICES_BY_LAYER = getSliceByUnitOrLayer();

function getActiveScenarioData() {
  if (!DATA.hasSemantic) return { modules: [], objects: [], summary: {} };
  return DATA.semanticScenarios[STATE.scenario] || DATA.semanticScenarios.BRAND_OWN_PSD || { modules: [], objects: [], summary: {} };
}

function semanticCategoryOf(obj) {
  if (obj.class === 'DELETABLE') return 'del';
  if (obj.class === 'FIXED') return obj.subtype === 'F06' ? 'bg' : 'fix';
  const code = String(obj.subtype || '');
  if (/^E0[1-3]$/.test(code)) return 'text';
  if (/^E(0[4-9]|10)$/.test(code)) return 'photo';
  return 'dyn';
}

function buildRenderItems() {
  if (DATA.hasSemantic) {
    const sc = getActiveScenarioData();
    const modulesById = new Map((sc.modules || []).map((m) => [m.moduleId, m]));
    return (sc.objects || []).map((o) => {
      const cat = semanticCategoryOf(o);
      const b = o.bbox || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      const mod = modulesById.get(o.ownerModuleId) || null;
      const tier = cat === 'bg' ? 1 : cat === 'fix' ? 2 : cat === 'photo' ? 3 : cat === 'dyn' ? 4 : cat === 'del' ? 5 : 6;
      const isPhotoWarn = cat === 'photo' && Boolean(o.visionWarning);
      return {
        id: o.objectId,
        mode: 'SEMANTIC',
        cat,
        tier,
        bbox: b,
        area: areaOf(b),
        label: o.label || o.subtype,
        shortTitle: o.displayTitle || o.layerNames?.[0] || o.label || o.objectId,
        className: 'bbox-' + (isPhotoWarn ? 'photo-warn' : cat),
        pending: o.reviewStatus === 'PENDING_CONFIRM',
        raw: o,
        module: mod,
      };
    }).filter((it) => it.bbox && it.bbox.width > 0 && it.bbox.height > 0);
  }

  // Legacy Bucket fallback
  const items = [];
  for (const a of (DATA.buckets.bucketA || [])) {
    items.push({
      id: 'A:' + a.layerId, mode: 'LEGACY', cat: 'a', tier: 6, bbox: a.bbox, area: areaOf(a.bbox),
      label: '可改活字（桶 A）', shortTitle: a.text || a.layerId, className: 'bbox-a', pending: false, raw: a,
    });
  }
  for (const b of (DATA.buckets.bucketB || [])) {
    const isBg = b.slotRole === 'BACKGROUND';
    items.push({
      id: 'B:' + b.layerId, mode: 'LEGACY', cat: 'b', tier: isBg ? 1 : 2, bbox: b.bbox, area: areaOf(b.bbox),
      label: '结构/装饰（桶 B）', shortTitle: b.layerName || b.layerId, className: 'bbox-b', pending: false, raw: b,
    });
  }
  for (const c of (DATA.buckets.bucketC || [])) {
    const act = c.primaryVerdict?.recommendedAction || null;
    const cat = act === 'REPLACE_IMAGE_SLOT' ? 'cSlot'
      : act === 'KEEP_STATIC' || act === 'CONDITIONAL_KEEP' ? 'cKeep'
      : act === 'REBUILD_DYNAMIC_MODULE' ? 'cRebuild'
      : act === 'ERASE_OR_REPLACE' || act === 'DELETE_OR_UPLOAD_NEW' ? 'cClean'
      : 'cRaw';
    const clsMap = { cSlot: 'bbox-c-slot', cKeep: 'bbox-c-keep', cRebuild: 'bbox-c-rebuild', cClean: 'bbox-c-clean', cRaw: 'bbox-c-raw' };
    items.push({
      id: 'C:' + c.unitId, mode: 'LEGACY', cat, tier: cat === 'cClean' ? 5 : 3, bbox: c.bbox, area: areaOf(c.bbox),
      label: '桶 C 切片 ' + (c.sliceId || c.unitId), shortTitle: c.layerName || c.unitId, className: clsMap[cat], pending: false, raw: c,
    });
  }
  return items.filter((it) => it.bbox && it.bbox.width > 0 && it.bbox.height > 0);
}

let ALL_ITEMS = buildRenderItems();
let ITEM_BY_ID = new Map(ALL_ITEMS.map((it) => [it.id, it]));

function isItemVisible(it) {
  if (!DATA.hasSemantic) return Boolean(STATE.filters[it.cat]);
  if (STATE.filters.onlyPending) return Boolean(it.pending);
  return Boolean(STATE.filters[it.cat]);
}

function getVisibleSortedForHitTest() {
  return ALL_ITEMS.filter(isItemVisible).sort((a, b) => {
    if (a.tier !== b.tier) return b.tier - a.tier; // higher tier (foreground) first
    if (a.area !== b.area) return a.area - b.area; // smaller area first
    return a.id.localeCompare(b.id);
  });
}

function countByCat() {
  const counts = {};
  let pending = 0;
  for (const it of ALL_ITEMS) {
    counts[it.cat] = (counts[it.cat] || 0) + 1;
    if (it.pending) pending += 1;
  }
  counts.pending = pending;
  return counts;
}

function badgeForCat(cat, hasWarn) {
  if (hasWarn) return '<span class="badge b-amber">可换图槽·含旧角标</span>';
  const m = {
    text: '<span class="badge b-blue">可编辑·文字</span>',
    photo: '<span class="badge b-green">可编辑·图片</span>',
    dyn: '<span class="badge b-orange">可编辑·动态</span>',
    fix: '<span class="badge b-slate">固定·结构/文案</span>',
    bg: '<span class="badge b-slate">固定·背景底图</span>',
    del: '<span class="badge b-red">建议移除</span>',
    a: '<span class="badge b-blue">可改活字</span>',
    b: '<span class="badge b-slate">结构/装饰</span>',
    cSlot: '<span class="badge b-green">可换图槽</span>',
    cKeep: '<span class="badge b-teal">固定保留</span>',
    cRebuild: '<span class="badge b-orange">数据重建</span>',
    cClean: '<span class="badge b-red">必清/删换</span>',
    cRaw: '<span class="badge b-amber">待扫雷</span>',
  };
  return m[cat] || '<span class="badge b-slate">对象</span>';
}

function updateBadCountPill() {
  const n = Object.keys(STATE.badCases).length;
  const pill = document.getElementById('badCountPill');
  if (pill) pill.textContent = '已标错题 ' + n + ' 条';
}

function renderToolbar() {
  const el = document.getElementById('toolbar');
  const counts = countByCat();
  const visibleCount = ALL_ITEMS.filter(isItemVisible).length;
  const sc = getActiveScenarioData();
  const modCount = (sc.modules || []).length;

  let row1 = '';
  if (DATA.hasSemantic) {
    row1 =
      '<label class="toggle mod-focus"><input type="checkbox" data-mod-toggle ' + (STATE.showModules ? 'checked' : '') + ' /><span class="dot dot-mod"></span>模块切线（' + modCount + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="text" ' + (STATE.filters.text ? 'checked' : '') + ' /><span class="dot dot-text"></span>可编辑·文字（' + (counts.text || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="photo" ' + (STATE.filters.photo ? 'checked' : '') + ' /><span class="dot dot-photo"></span>可编辑·图片（' + (counts.photo || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="dyn" ' + (STATE.filters.dyn ? 'checked' : '') + ' /><span class="dot dot-dyn"></span>可编辑·动态（' + (counts.dyn || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="fix" ' + (STATE.filters.fix ? 'checked' : '') + ' /><span class="dot dot-fix"></span>固定·视觉结构（' + (counts.fix || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="bg" ' + (STATE.filters.bg ? 'checked' : '') + ' /><span class="dot dot-bg"></span>固定·背景底图（' + (counts.bg || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="del" ' + (STATE.filters.del ? 'checked' : '') + ' /><span class="dot dot-del"></span>建议移除（' + (counts.del || 0) + '）</label>' +
      '<label class="toggle amber-focus"><input type="checkbox" data-filter="onlyPending" ' + (STATE.filters.onlyPending ? 'checked' : '') + ' /><span class="dot dot-pending"></span>仅看待确认（' + (counts.pending || 0) + '）</label>';
  } else {
    row1 =
      '<label class="toggle"><input type="checkbox" data-filter="a" ' + (STATE.filters.a ? 'checked' : '') + ' /><span class="dot dot-a"></span>可改活字（' + (counts.a || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="b" ' + (STATE.filters.b ? 'checked' : '') + ' /><span class="dot dot-b"></span>结构图槽/装饰（' + (counts.b || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="cSlot" ' + (STATE.filters.cSlot ? 'checked' : '') + ' /><span class="dot dot-c-slot"></span>可换图槽（' + (counts.cSlot || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="cKeep" ' + (STATE.filters.cKeep ? 'checked' : '') + ' /><span class="dot dot-c-keep"></span>固定保留（' + (counts.cKeep || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="cRebuild" ' + (STATE.filters.cRebuild ? 'checked' : '') + ' /><span class="dot dot-c-rebuild"></span>数据重建（' + (counts.cRebuild || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="cClean" ' + (STATE.filters.cClean ? 'checked' : '') + ' /><span class="dot dot-c-clean"></span>必清/删换（' + (counts.cClean || 0) + '）</label>' +
      '<label class="toggle"><input type="checkbox" data-filter="cRaw" ' + (STATE.filters.cRaw ? 'checked' : '') + ' /><span class="dot dot-c-raw"></span>待扫雷（' + (counts.cRaw || 0) + '）</label>';
  }

  const scenarioSwitch = (DATA.hasSemantic && DATA.hasExternalScenario)
    ? '<div class="seg-group">' +
        '<button class="seg-btn ' + (STATE.scenario === 'BRAND_OWN_PSD' ? 'active' : '') + '" data-scenario="BRAND_OWN_PSD">场景 A：品牌自有 PSD</button>' +
        '<button class="seg-btn ' + (STATE.scenario === 'EXTERNAL_REF_LINK_OR_IMAGE' ? 'active' : '') + '" data-scenario="EXTERNAL_REF_LINK_OR_IMAGE">场景 B：外部参考图/借版</button>' +
      '</div>'
    : '';

  const zoomSwitch =
    '<div class="seg-group">' +
      '<button class="seg-btn ' + (STATE.zoomWidth === 560 ? 'active' : '') + '" data-zoom="560">适配 560px</button>' +
      '<button class="seg-btn ' + (STATE.zoomWidth === DATA.canvasWidth ? 'active' : '') + '" data-zoom="' + DATA.canvasWidth + '">原图 ' + DATA.canvasWidth + 'px</button>' +
    '</div>';

  const row2 =
    scenarioSwitch +
    zoomSwitch +
    '<button class="btn btn-sm" id="btnResetFilters">重置筛选</button>' +
    '<span class="toolbar-meta">当前显示 <b>' + visibleCount + '</b> / ' + ALL_ITEMS.length + ' 项' + (DATA.hasSemantic ? ' · 语义 P02 v' + esc(DATA.p02Summary?.semanticRulesVersion || DATA.p02Summary?.schemaVersion || '-') : ' · 旧版三桶兼容视图') + '</span>';

  el.innerHTML = '<div class="toolbar-row">' + row1 + '</div><div class="toolbar-row">' + row2 + '</div>';

  el.querySelectorAll('input[data-filter]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const key = inp.dataset.filter;
      STATE.filters[key] = inp.checked;
      if (key === 'onlyPending') {
        if (inp.checked) {
          STATE.listFilter = 'pending';
          STATE.tab = 'modules';
        } else if (STATE.listFilter === 'pending') {
          STATE.listFilter = null;
        }
      }
      renderAll();
    });
  });
  const modToggle = el.querySelector('input[data-mod-toggle]');
  if (modToggle) {
    modToggle.addEventListener('change', () => {
      STATE.showModules = modToggle.checked;
      renderStage();
    });
  }
  el.querySelectorAll('button[data-scenario]').forEach((btn) => {
    btn.addEventListener('click', () => {
      STATE.scenario = btn.dataset.scenario;
      ALL_ITEMS = buildRenderItems();
      ITEM_BY_ID = new Map(ALL_ITEMS.map((it) => [it.id, it]));
      if (STATE.selectedId && !ITEM_BY_ID.has(STATE.selectedId)) STATE.selectedId = null;
      STATE.overlapIds = [];
      if (STATE.listFilter === 'pending') {
        const hasP = ALL_ITEMS.some((it) => it.pending);
        if (!hasP) STATE.listFilter = null;
      }
      renderAll();
    });
  });
  el.querySelectorAll('button[data-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      STATE.zoomWidth = Number(btn.dataset.zoom) || 560;
      document.getElementById('stageWrap').style.width = STATE.zoomWidth + 'px';
      renderToolbar();
      renderStage();
    });
  });
  const resetBtn = document.getElementById('btnResetFilters');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      STATE.filters = DATA.hasSemantic
        ? { text: true, photo: true, dyn: true, fix: false, bg: false, del: true, onlyPending: false }
        : { a: true, b: false, cSlot: true, cKeep: true, cRebuild: true, cClean: true, cRaw: true };
      STATE.listFilter = null;
      renderAll();
    });
  }
}

function renderStage() {
  const shell = document.getElementById('stageShell');
  const wrap = document.getElementById('stageWrap');
  const overlay = document.getElementById('overlayLayer');
  const modLayer = document.getElementById('moduleLayer');
  wrap.style.width = STATE.zoomWidth + 'px';
  shell.classList.toggle('no-gutter', !(DATA.hasSemantic && STATE.showModules));

  // Render boxes largest-first with strict tier + inverse-area z-index
  const visible = ALL_ITEMS.filter(isItemVisible).sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier; // lower tier behind
    return b.area - a.area; // larger box behind
  });

  const maxPerTier = {};
  const tierBase = { 1: 10, 2: 120, 3: 320, 4: 620, 5: 820, 6: 1020 };
  const tierStep = {};

  const parts = [];
  for (const it of visible) {
    const b = it.bbox;
    const leftPct = (b.left / Math.max(1, DATA.canvasWidth)) * 100;
    const topPct = (b.top / Math.max(1, DATA.canvasHeight)) * 100;
    const widthPct = (b.width / Math.max(1, DATA.canvasWidth)) * 100;
    const heightPct = (b.height / Math.max(1, DATA.canvasHeight)) * 100;
    const idx = (tierStep[it.tier] || 0);
    tierStep[it.tier] = idx + 1;
    const z = Math.min((tierBase[it.tier] || 100) + idx, (tierBase[it.tier] || 100) + 190);
    const classes = ['bbox', it.className];
    if (it.id === STATE.selectedId) classes.push('selected');
    else if (it.id === STATE.hoveredId) classes.push('hovered');
    if (STATE.badCases[it.id]) classes.push('bad-marked');
    parts.push(
      '<div class="' + classes.join(' ') + '" data-id="' + esc(it.id) + '" ' +
      'style="left:' + leftPct.toFixed(4) + '%;top:' + topPct.toFixed(4) + '%;width:' + widthPct.toFixed(4) + '%;height:' + heightPct.toFixed(4) + '%;z-index:' + z + '"></div>'
    );
  }
  overlay.innerHTML = parts.join('');

  // Render module cut lines + left gutter tags
  if (DATA.hasSemantic && STATE.showModules) {
    const sc = getActiveScenarioData();
    const modParts = [];
    for (const m of (sc.modules || [])) {
      const topPct = (m.top / Math.max(1, DATA.canvasHeight)) * 100;
      const isPending = m.reviewStatus === 'PENDING_CONFIRM';
      const label = esc(m.duty + ' ' + m.dutyName);
      const yRange = m.top + '–' + m.bottom + 'px';
      modParts.push(
        '<div class="module-cut" style="top:' + topPct.toFixed(4) + '%">' +
          '<div class="module-gutter-tag ' + (isPending ? 'pending' : '') + '" data-mod-scroll="' + esc(m.moduleId) + '">' +
            label + '<small>' + yRange + (isPending ? ' · 待确认' : '') + '</small>' +
          '</div>' +
        '</div>'
      );
      for (const sy of (m.subSliceBoundaries || [])) {
        const sp = (sy / Math.max(1, DATA.canvasHeight)) * 100;
        modParts.push('<div class="module-subcut" style="top:' + sp.toFixed(4) + '%"></div>');
      }
    }
    modLayer.innerHTML = modParts.join('');
    modLayer.querySelectorAll('[data-mod-scroll]').forEach((tag) => {
      tag.addEventListener('click', (e) => {
        e.stopPropagation();
        STATE.tab = 'modules';
        renderSidebar();
      });
    });
  } else {
    modLayer.innerHTML = '';
  }
}

function getCanvasPointFromEvent(ev) {
  const overlay = document.getElementById('overlayLayer');
  const rect = overlay.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x = ((ev.clientX - rect.left) / rect.width) * DATA.canvasWidth;
  const y = ((ev.clientY - rect.top) / rect.height) * DATA.canvasHeight;
  return { x, y };
}

function hitTestCanvasPoint(pt) {
  if (!pt) return [];
  return getVisibleSortedForHitTest().filter((it) => {
    const b = it.bbox;
    return pt.x >= b.left && pt.x <= b.right && pt.y >= b.top && pt.y <= b.bottom;
  });
}

function selectObject(id, overlapIds) {
  STATE.selectedId = id;
  if (Array.isArray(overlapIds)) STATE.overlapIds = overlapIds;
  STATE.tab = 'detail';
  renderStage();
  renderSidebar();
}

function scrollToY(canvasY) {
  const wrap = document.getElementById('stageWrap');
  const img = document.getElementById('compositeImg');
  if (!wrap) return;
  const rect = wrap.getBoundingClientRect();
  const scale = rect.width / Math.max(1, DATA.canvasWidth);
  const targetTop = window.scrollY + rect.top + canvasY * scale - 180;
  window.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
  if (img) void img.complete;
}

function initCanvasEvents() {
  const overlay = document.getElementById('overlayLayer');
  const cursorInfo = document.getElementById('stageCursorInfo');

  overlay.addEventListener('mousemove', (ev) => {
    const pt = getCanvasPointFromEvent(ev);
    if (!pt) return;
    cursorInfo.textContent = '坐标 ' + Math.round(pt.x) + ', ' + Math.round(pt.y) + ' px';
    const hits = hitTestCanvasPoint(pt);
    const nextHover = hits[0]?.id || null;
    if (nextHover !== STATE.hoveredId) {
      STATE.hoveredId = nextHover;
      renderStage();
    }
  });
  overlay.addEventListener('mouseleave', () => {
    if (STATE.hoveredId) {
      STATE.hoveredId = null;
      renderStage();
    }
    cursorInfo.textContent = '';
  });
  overlay.addEventListener('click', (ev) => {
    const pt = getCanvasPointFromEvent(ev);
    const hits = hitTestCanvasPoint(pt);
    if (!hits.length) return;
    selectObject(hits[0].id, hits.map((h) => h.id));
  });
}

function renderModulesTab() {
  if (!DATA.hasSemantic) {
    const s = DATA.p02Summary || {};
    return '<div class="kpi-grid">' +
      '<div class="kpi"><div class="k">桶 A 活字</div><div class="v">' + (s.bucketACount || 0) + '</div></div>' +
      '<div class="kpi"><div class="k">桶 B 结构</div><div class="v">' + (s.bucketBCount || 0) + '</div></div>' +
      '<div class="kpi"><div class="k">桶 C 切片</div><div class="v">' + (s.bucketCCount || 0) + '</div></div>' +
    '</div><p class="empty-state">该 JSON 不包含 P02 v2.2/v2.3 semanticManifest，已自动以旧版三桶模式渲染。</p>';
  }

  const sc = getActiveScenarioData();
  const sm = sc.summary || {};
  const counts = countByCat();
  const lf = STATE.listFilter;
  const header =
    '<div class="kpi-grid">' +
      '<div class="kpi ' + (lf === 'text' ? 'active' : '') + '" data-kpi-filter="text" title="点击查看文字列表"><div class="k">可编辑·文字</div><div class="v" style="color:var(--blue)">' + (counts.text || 0) + '</div></div>' +
      '<div class="kpi ' + (lf === 'photo' ? 'active' : '') + '" data-kpi-filter="photo" title="点击查看图片列表"><div class="k">可编辑·图片</div><div class="v" style="color:var(--green)">' + (counts.photo || 0) + '</div></div>' +
      '<div class="kpi ' + (lf === 'dyn' ? 'active' : '') + '" data-kpi-filter="dyn" title="点击查看动态列表"><div class="k">可编辑·动态</div><div class="v" style="color:var(--orange)">' + (counts.dyn || 0) + '</div></div>' +
      '<div class="kpi ' + (lf === 'fixedAll' ? 'active' : '') + '" data-kpi-filter="fixedAll" title="点击查看固定列表"><div class="k">固定（含底图）</div><div class="v" style="color:var(--slate)">' + (sm.FIXED ?? ((counts.fix || 0) + (counts.bg || 0))) + '</div></div>' +
      '<div class="kpi ' + (lf === 'del' ? 'active' : '') + '" data-kpi-filter="del" title="点击查看建议移除列表"><div class="k">建议移除</div><div class="v" style="color:var(--red)">' + (counts.del || 0) + '</div></div>' +
      '<div class="kpi ' + (lf === 'pending' ? 'active' : '') + '" data-kpi-filter="pending" title="点击查看全部待确认项"><div class="k">待确认</div><div class="v" style="color:var(--amber)">' + (sm.pendingConfirm ?? (counts.pending || 0)) + '</div></div>' +
    '</div>';

  if (lf) {
    const listItems = getItemsForListFilter(lf);
    const listTitle = (LIST_FILTER_TITLES[lf] || lf) + '（' + listItems.length + ' 项）';
    const listHtml = listItems.map((it, idx) => {
      const o = it.raw || {};
      const isWarn = it.cat === 'photo' && Boolean(o.visionWarning);
      const modText = it.module ? (it.module.duty + ' ' + it.module.dutyName) : (o.ownerModuleId || '-');
      const reasonLabels = (o.pendingReasons || []).map(formatPendingReason);
      return '<div class="item-list-card ' + (it.pending ? 'pending' : '') + (it.id === STATE.selectedId ? ' active' : '') + '" data-list-item-id="' + esc(it.id) + '">' +
        '<div class="item-list-head">' +
          '<span class="item-idx">#' + (idx + 1) + '</span>' +
          '<div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center">' +
            badgeForCat(it.cat, isWarn) +
            '<code>' + esc(o.subtype || '') + '</code>' +
          '</div>' +
        '</div>' +
        '<div class="item-list-title">' + esc(o.label || it.label) + ' · ' + esc(it.shortTitle) + '</div>' +
        '<div class="item-list-meta">' + esc(modText) + ' · Y ' + it.bbox.top + '–' + it.bbox.bottom + 'px (' + it.bbox.width + '×' + it.bbox.height + ')</div>' +
        (reasonLabels.length ? '<div class="item-list-reason">' + esc(reasonLabels.join('；')) + '</div>' : '') +
      '</div>';
    }).join('');
    return header +
      '<div class="list-header"><b>' + esc(listTitle) + '</b><button class="btn btn-sm" id="btnCloseListFilter">返回模块大纲</button></div>' +
      (listHtml || '<div class="empty-state">当前分类下没有对象。</div>');
  }

  const cards = (sc.modules || []).map((m) => {
    const isPending = m.reviewStatus === 'PENDING_CONFIRM';
    const subCnt = (m.subSliceBoundaries || []).length;
    return '<div class="module-card ' + (isPending ? 'pending' : '') + '" data-jump-y="' + m.top + '">' +
      '<div class="module-card-head">' +
        '<b>' + esc(m.duty + ' ' + m.dutyName) + '</b>' +
        (isPending ? '<span class="badge b-amber">待确认</span>' : '<span class="badge b-green">置信 ' + Number(m.confidence || 0).toFixed(2) + '</span>') +
      '</div>' +
      '<div class="module-card-meta">Y: ' + m.top + '–' + m.bottom + 'px（高 ' + (m.bottom - m.top) + 'px）' +
        (subCnt ? ' · 子切线 ' + subCnt + ' 条' : '') +
        (m.evidence?.length ? ' · 依据：' + esc(m.evidence.slice(0, 3).join(' / ')) : '') +
      '</div>' +
      '<div class="mini-chips">' +
        '<span class="badge b-blue">可编辑 ' + (m.counts?.EDITABLE || 0) + '</span>' +
        '<span class="badge b-slate">固定 ' + (m.counts?.FIXED || 0) + '</span>' +
        '<span class="badge b-red">移除 ' + (m.counts?.DELETABLE || 0) + '</span>' +
      '</div>' +
    '</div>';
  }).join('');

  return header + '<div class="section-title">模块大纲（点击定位到画布；点上方数字卡片看明细清单）</div>' + (cards || '<div class="empty-state">无模块数据</div>');
}

function renderMatchedVisionSection(nodeIds, legacySlice) {
  const slices = [];
  if (legacySlice) slices.push(legacySlice);
  else {
    const seen = new Set();
    for (const id of (nodeIds || [])) {
      for (const sl of (SLICES_BY_LAYER.get(id) || [])) {
        if (!seen.has(sl.unitId)) {
          seen.add(sl.unitId);
          slices.push(sl);
        }
      }
    }
  }
  if (!slices.length) return '';

  return slices.map((sl) => {
    const pv = sl.primaryVerdict;
    const actionLabel = {
      REPLACE_IMAGE_SLOT: '可换图槽（直接替换新图）',
      KEEP_STATIC: '固定保留',
      CONDITIONAL_KEEP: '条件保留',
      REBUILD_DYNAMIC_MODULE: '按新数据动态重建',
      ERASE_OR_REPLACE: '含旧字/角标（换净图）',
      DELETE_OR_UPLOAD_NEW: '须删除或重传真件',
    };
    const warnNote = pv?.recommendedAction === 'ERASE_OR_REPLACE' && pv?.businessRole === 'PURE_PHOTO_SLOT'
      ? '<div class="warn-banner">此实拍图原图含旧角标/压字，替换干净新 SKU 图即可，严禁沿用原图。</div>'
      : '';
    const ocrItems = (pv?.recognizedTexts || []).map((t) =>
      '<li><b>' + esc(t.text) + '</b>' + (t.p02Flagged ? ' <span class="badge b-red">' + esc(t.p02Category) + '</span>' : '') + '</li>'
    ).join('');
    const printTags = (pv?.garmentPrintTexts || []).join('、');

    return '<div class="section-title">桶 C 视觉扫雷联动（' + esc(sl.sliceId || sl.unitId) + '）</div>' +
      (sl.sliceSrc ? '<div class="slice-preview-wrap"><img src="' + esc(sl.sliceSrc) + '" alt="slice preview" /></div>' : '') +
      (pv
        ? '<table class="kv-table">' +
            '<tr><th>业务角色</th><td>' + esc(pv.businessRole || '-') + '</td></tr>' +
            '<tr><th>视觉建议</th><td>' + esc(actionLabel[pv.recommendedAction] || pv.recommendedAction || '-') + '</td></tr>' +
            '<tr><th>结论说明</th><td>' + esc(pv.summary || '-') + '</td></tr>' +
            (printTags ? '<tr><th>衣身印花</th><td>' + esc(printTags) + '（不误杀）</td></tr>' : '') +
          '</table>' +
          warnNote +
          (ocrItems ? '<div class="section-title">识别到画面叠加文字</div><ul class="ocr-list">' + ocrItems + '</ul>' : '')
        : '<div class="empty-state">尚未写入视觉扫雷结论</div>');
  }).join('');
}

function renderBadCaseEditor(it) {
  const existing = STATE.badCases[it.id] || null;
  const presets = [
    { key: 'PHOTO_MARKED_DELETE', label: '错把实拍图判删除' },
    { key: 'BG_MARKED_SLOT', label: '背景底板误判图槽' },
    { key: 'SLOT_MISSED', label: '可换图槽漏拆/错归' },
    { key: 'TEXT_OR_DIRTY_MISS', label: '脏字/活字漏检误判' },
    { key: 'MODULE_SPLIT_WRONG', label: '模块切分边界错误' },
    { key: 'HIGH_RISK_LEAK', label: '高危旧促销/证书漏雷' },
  ];
  return '<div class="section-title">错题标注（自动写入整改单）</div>' +
    '<div class="preset-grid">' +
      presets.map((p) =>
        '<button class="btn-preset ' + (existing?.tag === p.key ? 'active' : '') + '" data-preset="' + p.key + '" data-preset-label="' + esc(p.label) + '">' + esc(p.label) + '</button>'
      ).join('') +
    '</div>' +
    '<textarea class="note-input" id="badNoteInput" placeholder="补充一句大白话说明（例如：这是底图不应参与换图）">' + esc(existing?.note || '') + '</textarea>' +
    '<div style="display:flex;gap:6px;margin-top:7px;flex-wrap:wrap">' +
      '<button class="btn btn-dark btn-sm" id="btnSaveBad">保存为错题</button>' +
      (existing ? '<button class="btn btn-danger btn-sm" id="btnRemoveBad">移除此错题</button>' : '') +
    '</div>';
}

function renderDetailTab() {
  let navHtml = '';
  if (STATE.listFilter) {
    const listItems = getItemsForListFilter(STATE.listFilter);
    const curIdx = listItems.findIndex((x) => x.id === STATE.selectedId);
    const title = (LIST_FILTER_TITLES[STATE.listFilter] || STATE.listFilter) + '（' + listItems.length + '）';
    navHtml = '<div class="detail-nav-bar">' +
      '<button class="btn btn-sm" id="btnBackToList">← 返回' + esc(title) + '</button>' +
      (curIdx >= 0
        ? '<div class="detail-nav-group">' +
            '<button class="btn btn-sm" id="btnPrevListItem" ' + (curIdx <= 0 ? 'disabled' : '') + '>上一项</button>' +
            '<span class="nav-counter">' + (curIdx + 1) + ' / ' + listItems.length + '</span>' +
            '<button class="btn btn-sm" id="btnNextListItem" ' + (curIdx >= listItems.length - 1 ? 'disabled' : '') + '>下一项</button>' +
          '</div>'
        : '') +
    '</div>';
  }

  let overlapHtml = '';
  if (STATE.overlapIds.length > 1) {
    const pills = STATE.overlapIds.map((oid) => {
      const oit = ITEM_BY_ID.get(oid);
      if (!oit) return '';
      const short = (oit.shortTitle || oit.label).slice(0, 18);
      return '<button class="ov-pill ' + (oid === STATE.selectedId ? 'active' : '') + '" data-ov-id="' + esc(oid) + '">' +
        esc(oit.raw?.subtype || oit.cat.toUpperCase()) + ' · ' + esc(short) + '</button>';
    }).join('');
    overlapHtml = '<div class="overlap-bar"><div class="overlap-title">此处重叠对象（' + STATE.overlapIds.length + ' 个，点击切换）</div><div class="overlap-pills">' + pills + '</div></div>';
  }

  const it = STATE.selectedId ? ITEM_BY_ID.get(STATE.selectedId) : null;
  if (!it) {
    return navHtml + overlapHtml + '<div class="empty-state">点击左侧画布任意方框查看业务分类、图层来源与视觉扫雷结果。</div>';
  }

  if (it.mode === 'SEMANTIC') {
    const o = it.raw;
    const isWarn = it.cat === 'photo' && Boolean(o.visionWarning);
    const vClass = isWarn ? 'v-photo-warn' : ('v-' + (it.cat === 'bg' ? 'fix' : it.cat));
    const pendingText = (o.pendingReasons || []).map(formatPendingReason).join('；');
    const techHtml =
      '<details class="tech-box"><summary>技术来源与底层图层信息（默认折叠）</summary>' +
      '<table class="kv-table" style="margin-top:6px">' +
        '<tr><th>对象 ID</th><td><code>' + esc(o.objectId) + '</code></td></tr>' +
        '<tr><th>源节点</th><td><code>' + esc((o.sourceNodeIds || []).join(', ')) + '</code></td></tr>' +
        '<tr><th>图层名</th><td>' + esc((o.layerNames || []).join(' / ') || '-') + '</td></tr>' +
        '<tr><th>图层路径</th><td>' + esc((o.layerPaths || []).join(' | ') || '-') + '</td></tr>' +
        '<tr><th>内容类型</th><td>' + esc((o.contentTypes || []).join(', ') || '-') + '</td></tr>' +
        '<tr><th>操作类型</th><td>' + esc(o.operation || '-') + '</td></tr>' +
        (o.clipBaseId ? '<tr><th>剪贴基座</th><td><code>' + esc(o.clipBaseId) + '</code></td></tr>' : '') +
        '<tr><th>像素坐标</th><td>[' + o.bbox.left + ', ' + o.bbox.top + ', ' + o.bbox.right + ', ' + o.bbox.bottom + '] (' + o.bbox.width + '×' + o.bbox.height + 'px)</td></tr>' +
      '</table></details>';

    return navHtml + overlapHtml +
      '<div class="verdict-box ' + vClass + '">' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:4px">' +
          badgeForCat(it.cat, isWarn) +
          '<code>' + esc(o.subtype) + '</code>' +
          (o.reviewStatus === 'PENDING_CONFIRM' ? '<span class="badge b-amber">待确认</span>' : '<span class="badge b-green">已判定</span>') +
        '</div>' +
        '<div style="font-size:14px;font-weight:800">' + esc(o.label) + '</div>' +
        '<div style="font-size:12px;color:#334155;margin-top:2px">' + esc(o.displayTitle || o.layerNames?.[0] || '') + '</div>' +
        (o.visionWarning ? '<div class="warn-banner" style="margin-top:7px">' + esc(o.visionWarning) + '</div>' : '') +
      '</div>' +
      '<table class="kv-table">' +
        '<tr><th>所属模块</th><td>' + esc(it.module ? (it.module.duty + ' ' + it.module.dutyName + ' (' + it.module.top + '–' + it.module.bottom + 'px)') : (o.ownerModuleId || '-')) + '</td></tr>' +
        '<tr><th>可选动作</th><td>' + esc((o.actionOptions || []).join(' / ') || '-') + '</td></tr>' +
        (o.textPreview ? '<tr><th>文字内容</th><td>' + esc(o.textPreview) + '</td></tr>' : '') +
        (pendingText ? '<tr><th>待确认原因</th><td>' + esc(pendingText) + '</td></tr>' : '') +
      '</table>' +
      renderMatchedVisionSection(o.sourceNodeIds, null) +
      techHtml +
      renderBadCaseEditor(it);
  }

  // Legacy detail view
  const r = it.raw;
  return overlapHtml +
    '<div class="verdict-box v-fix">' +
      badgeForCat(it.cat, false) +
      '<div style="font-size:14px;font-weight:800;margin-top:4px">' + esc(it.shortTitle) + '</div>' +
    '</div>' +
    '<table class="kv-table">' +
      '<tr><th>图层 ID</th><td><code>' + esc(r.layerId || r.unitId) + '</code></td></tr>' +
      '<tr><th>路径</th><td>' + esc(r.layerPath || '-') + '</td></tr>' +
      '<tr><th>像素坐标</th><td>[' + it.bbox.left + ', ' + it.bbox.top + ', ' + it.bbox.right + ', ' + it.bbox.bottom + '] (' + it.bbox.width + '×' + it.bbox.height + 'px)</td></tr>' +
    '</table>' +
    (it.mode === 'LEGACY' && it.id.startsWith('C:') ? renderMatchedVisionSection([], r) : '') +
    renderBadCaseEditor(it);
}

function renderAuditTab() {
  const qs = [
    { id: 'Q1', title: '1. 模块切分是否合理？', hint: '左侧模块切线与大纲是否拆出主视觉、面料工艺、模特展示、细节等真实板块，没有大段塌成同一模块？' },
    { id: 'Q2', title: '2. 可编辑（文字/图片/动态）是否完整准确？', hint: '标题卖点、模特/商品图槽、参数/尺码动态表是否都在可编辑分类下，且没有混入全宽底色底板？' },
    { id: 'Q3', title: '3. 固定背景与建议移除是否边界清晰？', hint: '底色底纹是否安静归在固定·背景底图且不挡前景点击？模特实拍图（即使有角落色名）是否没有被误标建议移除？' },
    { id: 'Q4', title: '4. 视觉扫雷与字体版权风险是否到位？', hint: '旧促销/旧证书/占位脏字是否揪出？商用字体是否列明？' },
  ];

  const qHtml = qs.map((q) => {
    const val = STATE.checks[q.id] || '';
    return '<div class="check-card">' +
      '<div class="check-q">' + esc(q.title) + '</div>' +
      '<div class="check-hint">' + esc(q.hint) + '</div>' +
      '<div class="check-btns">' +
        '<button class="check-btn ok ' + (val === 'PASS' ? 'active' : '') + '" data-q="' + q.id + '" data-v="PASS">通过</button>' +
        '<button class="check-btn fail ' + (val === 'FAIL' ? 'active' : '') + '" data-q="' + q.id + '" data-v="FAIL">有问题</button>' +
        '<button class="check-btn na ' + (val === 'NA' ? 'active' : '') + '" data-q="' + q.id + '" data-v="NA">暂不适用</button>' +
      '</div></div>';
  }).join('');

  const fonts = (DATA.fontEntries || []).map((f) =>
    '<tr><td>' + esc(f.displayName || f.postscriptName) + '</td><td>' + esc(f.status) + '</td><td>' + (f.visibleLayerCount || 0) + '</td></tr>'
  ).join('');

  const driftRows = (DATA.driftReport?.checks || []).map((c) =>
    '<tr><td>' + esc(c.id) + '</td><td>' + esc(c.status) + '</td><td>' + esc(c.detail) + '</td></tr>'
  ).join('');

  return qHtml +
    '<div class="section-title">字体版权清单（' + (DATA.fontEntries || []).length + '）</div>' +
    (fonts ? '<table class="data-table"><thead><tr><th style="width:46%">字体</th><th style="width:36%">状态</th><th style="width:18%">层数</th></tr></thead><tbody>' + fonts + '</tbody></table>' : '<div class="empty-state">无字体记录</div>') +
    (driftRows ? '<div class="section-title">系统联动检查</div><table class="data-table"><thead><tr><th style="width:30%">项</th><th style="width:16%">状态</th><th style="width:54%">说明</th></tr></thead><tbody>' + driftRows + '</tbody></table>' : '');
}

function renderSlicesTab() {
  const list = DATA.buckets.bucketC || [];
  if (!list.length) return '<div class="empty-state">当前 PSD 没有需要视觉扫雷的独立业务桶 C 切片。</div>';

  return list.map((c) => {
    const pv = c.primaryVerdict;
    const isPhotoWithTag = pv?.businessRole === 'PURE_PHOTO_SLOT' && pv?.hasOverlayBakedText;
    const badge = pv?.recommendedAction === 'REPLACE_IMAGE_SLOT'
      ? (isPhotoWithTag ? '<span class="badge b-amber">可换图槽·含旧角标</span>' : '<span class="badge b-green">可换图槽</span>')
      : pv?.recommendedAction === 'KEEP_STATIC' || pv?.recommendedAction === 'CONDITIONAL_KEEP'
        ? '<span class="badge b-teal">固定保留</span>'
        : pv?.recommendedAction === 'REBUILD_DYNAMIC_MODULE'
          ? '<span class="badge b-orange">数据重建</span>'
          : pv?.recommendedAction === 'DELETE_OR_UPLOAD_NEW'
            ? '<span class="badge b-red">须删除/重传</span>'
            : pv?.recommendedAction === 'ERASE_OR_REPLACE'
              ? '<span class="badge b-red">含旧字·需擦换</span>'
              : '<span class="badge b-slate">待扫雷</span>';

    return '<div class="slice-card" data-slice-layer="' + esc(c.layerId) + '" data-slice-unit="' + esc(c.unitId) + '" data-slice-y="' + (c.bbox?.top || 0) + '">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">' +
        '<b>' + esc((c.sliceId || c.unitId) + ' · ' + (c.layerName || c.layerId)) + '</b>' + badge +
      '</div>' +
      (c.sliceSrc ? '<div class="slice-preview-wrap"><img src="' + esc(c.sliceSrc) + '" alt="slice" /></div>' : '') +
      '<div style="font-size:11px;color:var(--muted)">' + esc(pv?.summary || ('坐标 ' + c.bbox.left + ',' + c.bbox.top + ' (' + c.bbox.width + '×' + c.bbox.height + 'px)')) + '</div>' +
    '</div>';
  }).join('');
}

function renderSidebar() {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === STATE.tab));
  const body = document.getElementById('panelBody');

  if (STATE.tab === 'modules') body.innerHTML = renderModulesTab();
  else if (STATE.tab === 'detail') body.innerHTML = renderDetailTab();
  else if (STATE.tab === 'audit') body.innerHTML = renderAuditTab();
  else body.innerHTML = renderSlicesTab();

  body.querySelectorAll('[data-kpi-filter]').forEach((card) => {
    card.addEventListener('click', () => {
      const k = card.dataset.kpiFilter;
      STATE.listFilter = STATE.listFilter === k ? null : k;
      if (k === 'pending' && STATE.listFilter === 'pending') {
        STATE.filters.onlyPending = true;
      } else if (STATE.filters.onlyPending && STATE.listFilter !== 'pending') {
        STATE.filters.onlyPending = false;
      }
      renderAll();
    });
  });
  const closeListBtn = document.getElementById('btnCloseListFilter');
  if (closeListBtn) {
    closeListBtn.addEventListener('click', () => {
      STATE.listFilter = null;
      if (STATE.filters.onlyPending) STATE.filters.onlyPending = false;
      renderAll();
    });
  }
  body.querySelectorAll('[data-list-item-id]').forEach((card) => {
    card.addEventListener('click', () => {
      const targetId = card.dataset.listItemId;
      const target = ITEM_BY_ID.get(targetId);
      if (!target) return;
      selectObject(targetId, [targetId]);
      scrollToY((target.bbox.top + target.bbox.bottom) / 2);
    });
  });
  const backToListBtn = document.getElementById('btnBackToList');
  if (backToListBtn) {
    backToListBtn.addEventListener('click', () => {
      STATE.tab = 'modules';
      renderSidebar();
    });
  }
  const prevBtn = document.getElementById('btnPrevListItem');
  const nextBtn = document.getElementById('btnNextListItem');
  if (STATE.listFilter && (prevBtn || nextBtn)) {
    const listItems = getItemsForListFilter(STATE.listFilter);
    const curIdx = listItems.findIndex((x) => x.id === STATE.selectedId);
    if (prevBtn && curIdx > 0) {
      prevBtn.addEventListener('click', () => {
        const it = listItems[curIdx - 1];
        selectObject(it.id, [it.id]);
        scrollToY((it.bbox.top + it.bbox.bottom) / 2);
      });
    }
    if (nextBtn && curIdx >= 0 && curIdx < listItems.length - 1) {
      nextBtn.addEventListener('click', () => {
        const it = listItems[curIdx + 1];
        selectObject(it.id, [it.id]);
        scrollToY((it.bbox.top + it.bbox.bottom) / 2);
      });
    }
  }
  body.querySelectorAll('[data-jump-y]').forEach((el) => {
    el.addEventListener('click', () => scrollToY(Number(el.dataset.jumpY) || 0));
  });
  body.querySelectorAll('[data-ov-id]').forEach((btn) => {
    btn.addEventListener('click', () => selectObject(btn.dataset.ovId, STATE.overlapIds));
  });
  body.querySelectorAll('button[data-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      STATE.checks[btn.dataset.q] = btn.dataset.v;
      saveState();
      renderSidebar();
    });
  });
  body.querySelectorAll('[data-slice-layer]').forEach((card) => {
    card.addEventListener('click', () => {
      const layerId = card.dataset.sliceLayer;
      const unitId = card.dataset.sliceUnit;
      const y = Number(card.dataset.sliceY) || 0;
      const matched = ALL_ITEMS.find((it) =>
        it.mode === 'SEMANTIC'
          ? (it.raw?.sourceNodeIds || []).includes(layerId)
          : it.id === 'C:' + unitId
      );
      if (matched) selectObject(matched.id, [matched.id]);
      scrollToY(y);
    });
  });

  // Bad case editor events
  const activeItem = STATE.selectedId ? ITEM_BY_ID.get(STATE.selectedId) : null;
  if (activeItem) {
    let pendingTag = STATE.badCases[activeItem.id]?.tag || '';
    body.querySelectorAll('button[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingTag = btn.dataset.preset;
        body.querySelectorAll('button[data-preset]').forEach((x) => x.classList.toggle('active', x === btn));
        STATE.badCases[activeItem.id] = {
          id: activeItem.id,
          label: activeItem.label,
          title: activeItem.shortTitle,
          tag: pendingTag,
          tagLabel: btn.dataset.presetLabel,
          note: (document.getElementById('badNoteInput')?.value || '').trim(),
          bbox: activeItem.bbox,
          sourceNodeIds: activeItem.raw?.sourceNodeIds || [activeItem.raw?.layerId || activeItem.raw?.unitId].filter(Boolean),
        };
        saveState();
        renderStage();
      });
    });
    const saveBtn = document.getElementById('btnSaveBad');
    if (saveBtn) {
      saveBtn.addEventListener('click', () => {
        const note = (document.getElementById('badNoteInput')?.value || '').trim();
        const activePreset = body.querySelector('button[data-preset].active');
        STATE.badCases[activeItem.id] = {
          id: activeItem.id,
          label: activeItem.label,
          title: activeItem.shortTitle,
          tag: pendingTag || activePreset?.dataset.preset || 'MANUAL_NOTE',
          tagLabel: activePreset?.dataset.presetLabel || '人工备注',
          note,
          bbox: activeItem.bbox,
          sourceNodeIds: activeItem.raw?.sourceNodeIds || [activeItem.raw?.layerId || activeItem.raw?.unitId].filter(Boolean),
        };
        saveState();
        renderStage();
        renderSidebar();
      });
    }
    const rmBtn = document.getElementById('btnRemoveBad');
    if (rmBtn) {
      rmBtn.addEventListener('click', () => {
        delete STATE.badCases[activeItem.id];
        saveState();
        renderStage();
        renderSidebar();
      });
    }
  }
}

function exportTicket() {
  const sc = getActiveScenarioData();
  const bt = String.fromCharCode(96);
  const lines = [
    '# CreateAll PSD 验收与整改单',
    '',
    '- 文件：' + bt + DATA.title + bt,
    '- 画布：' + DATA.canvasWidth + '×' + DATA.canvasHeight + 'px',
    '- 当前场景：' + bt + STATE.scenario + bt,
    '- 导出时间：' + new Date().toISOString(),
    '',
    '## 4问验收结果',
  ];
  for (const qid of ['Q1', 'Q2', 'Q3', 'Q4']) {
    lines.push('- ' + qid + '：' + (STATE.checks[qid] || '未填写'));
  }
  lines.push('', '## 模块清单（' + (sc.modules || []).length + '）');
  for (const m of (sc.modules || [])) {
    lines.push('- ' + m.duty + ' ' + m.dutyName + ' (' + m.top + '–' + m.bottom + 'px, ' + m.reviewStatus + ')');
  }
  lines.push('', '## 错题清单（' + Object.keys(STATE.badCases).length + '）');
  for (const bc of Object.values(STATE.badCases)) {
    lines.push('- **[' + bc.tagLabel + ']** ' + bt + bc.id + bt + '（源节点：' + (bc.sourceNodeIds || []).join(', ') + '，坐标 [' + bc.bbox.left + ',' + bc.bbox.top + ',' + bc.bbox.right + ',' + bc.bbox.bottom + ']）：' + (bc.note || '无附加备注'));
  }
  const blob = new Blob([lines.join('\\n')], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'createall-system-sync-ticket.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function renderAll() {
  renderToolbar();
  renderStage();
  renderSidebar();
  updateBadCountPill();
  const h = document.getElementById('appHeader')?.offsetHeight || 56;
  document.documentElement.style.setProperty('--header-h', h + 'px');
}

document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    STATE.tab = t.dataset.tab;
    renderSidebar();
  });
});
document.getElementById('btnExportMd').addEventListener('click', exportTicket);
window.addEventListener('resize', () => {
  const h = document.getElementById('appHeader')?.offsetHeight || 56;
  document.documentElement.style.setProperty('--header-h', h + 'px');
});

initCanvasEvents();
renderAll();
</script>
</body>
</html>`;
}
