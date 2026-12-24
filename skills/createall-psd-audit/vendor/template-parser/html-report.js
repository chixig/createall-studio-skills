function serializeJsonForScriptTag(value) {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}
function escapeHtml(raw) {
    return raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
export function renderP02HtmlReport(summary, results) {
    // 剥离每文件 JSON 里的冗余 layerGraph 与本机绝对前缀路径，保留全部视觉体检、三桶、扫描单元与风险细节
    const htmlResults = results.map((r) => ({
        ...r,
        filePath: r.relativePath,
        layerGraph: undefined,
    }));
    const payload = serializeJsonForScriptTag({ summary, results: htmlResults });
    const title = `CreateAll Studio · P02 黄金样本 PSD 体检报告 v4 (${summary.sampleCount} 份 · 内部评测产物)`;
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root {
      --bg: #0b1020;
      --bg-card: #121933;
      --bg-panel: #172042;
      --bg-hover: #1e2a54;
      --border: #27345f;
      --text: #e8eefc;
      --text-muted: #98a6cc;
      --accent: #5b8cff;
      --accent-soft: rgba(91, 140, 255, 0.16);
      --red: #ff5c77;
      --red-soft: rgba(255, 92, 119, 0.16);
      --amber: #f5b942;
      --amber-soft: rgba(245, 185, 66, 0.16);
      --green: #33d19f;
      --green-soft: rgba(51, 209, 159, 0.16);
      --cyan: #38c6f4;
      --cyan-soft: rgba(56, 198, 244, 0.16);
      --purple: #a78bfa;
      --purple-soft: rgba(167, 139, 250, 0.16);
      --radius: 10px;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      font-size: 13px;
      line-height: 1.55;
    }
    .container { max-width: 1520px; margin: 0 auto; padding: 24px 24px 64px; }
    header.hero {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end;
      gap: 16px; padding-bottom: 18px; border-bottom: 1px solid var(--border); margin-bottom: 20px;
    }
    .hero h1 { margin: 0 0 6px; font-size: 22px; font-weight: 700; }
    .hero .sub { color: var(--text-muted); font-size: 12px; }
    .hero .meta { text-align: right; color: var(--text-muted); font-size: 12px; font-family: var(--mono); }
    .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 12px; margin-bottom: 22px; }
    .kpi-card { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px 16px; }
    .kpi-label { color: var(--text-muted); font-size: 11px; margin-bottom: 4px; }
    .kpi-value { font-size: 22px; font-weight: 700; font-family: var(--mono); }
    .kpi-note { color: var(--text-muted); font-size: 11px; margin-top: 3px; }
    .section { background: var(--bg-card); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px 18px; margin-bottom: 20px; }
    .section-header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
    .section-title { font-size: 15px; font-weight: 700; margin: 0; }
    .badge {
      display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px;
      font-size: 11px; font-weight: 600; font-family: var(--mono); white-space: nowrap;
    }
    .b-red { background: var(--red-soft); color: var(--red); border: 1px solid rgba(255, 92, 119, 0.35); }
    .b-amber { background: var(--amber-soft); color: var(--amber); border: 1px solid rgba(245, 185, 66, 0.35); }
    .b-green { background: var(--green-soft); color: var(--green); border: 1px solid rgba(51, 209, 159, 0.35); }
    .b-cyan { background: var(--cyan-soft); color: var(--cyan); border: 1px solid rgba(56, 198, 244, 0.35); }
    .b-purple { background: var(--purple-soft); color: var(--purple); border: 1px solid rgba(167, 139, 250, 0.35); }
    .b-blue { background: var(--accent-soft); color: var(--accent); border: 1px solid rgba(91, 140, 255, 0.35); }
    .b-muted { background: rgba(152, 166, 204, 0.12); color: var(--text-muted); border: 1px solid rgba(152, 166, 204, 0.25); }
    .table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 9px 10px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: top; }
    th { background: var(--bg-panel); color: var(--text-muted); font-weight: 600; position: sticky; top: 0; white-space: nowrap; }
    tr:last-child td { border-bottom: none; }
    tr.clickable { cursor: pointer; transition: background 0.12s; }
    tr.clickable:hover { background: var(--bg-hover); }
    tr.selected-row { background: rgba(91, 140, 255, 0.18); }
    .mono { font-family: var(--mono); }
    .num { text-align: right; font-family: var(--mono); }
    .muted { color: var(--text-muted); }
    .sample-pills { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
    .pill {
      background: var(--bg-panel); color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 7px 11px; font-size: 12px; cursor: pointer;
      display: inline-flex; align-items: center; gap: 6px;
    }
    .pill:hover { background: var(--bg-hover); }
    .pill.active { border-color: var(--accent); background: var(--accent-soft); color: #ffffff; }
    .inspector-grid { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 16px; align-items: start; }
    @media (max-width: 980px) { .inspector-grid { grid-template-columns: 1fr; } }
    .minimap-box { background: var(--bg-panel); border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
    .minimap-title { font-size: 12px; font-weight: 700; margin-bottom: 6px; }
    .minimap-legend { display: flex; flex-wrap: wrap; gap: 8px; font-size: 11px; color: var(--text-muted); margin-bottom: 10px; }
    .legend-dot { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 4px; vertical-align: middle; }
    .minimap-svg-wrap { max-height: 620px; overflow-y: auto; background: #0a0f1d; border: 1px solid var(--border); border-radius: 6px; padding: 6px; text-align: center; }
    .tabs { display: flex; flex-wrap: wrap; gap: 6px; border-bottom: 1px solid var(--border); padding-bottom: 10px; margin-bottom: 12px; }
    .tab-btn { background: var(--bg-panel); color: var(--text-muted); border: 1px solid var(--border); border-radius: 7px; padding: 6px 12px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .tab-btn:hover { color: var(--text); background: var(--bg-hover); }
    .tab-btn.active { background: var(--accent); border-color: var(--accent); color: #ffffff; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; }
    .input, .select { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; font-size: 12px; }
    .input { min-width: 240px; }
    .alert-box { border-radius: 8px; padding: 14px 16px; margin-bottom: 12px; }
    .alert-red { background: var(--red-soft); border: 1px solid rgba(255, 92, 119, 0.45); color: #ffd5dc; }
    .alert-amber { background: var(--amber-soft); border: 1px solid rgba(245, 185, 66, 0.4); color: #ffecc2; }
    .stat-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
    .stat-chip { background: var(--bg-panel); border: 1px solid var(--border); border-radius: 7px; padding: 6px 10px; font-size: 12px; }
    .swatch { display: inline-block; width: 12px; height: 12px; border-radius: 3px; border: 1px solid rgba(255, 255, 255, 0.35); vertical-align: middle; margin-right: 5px; }
    details.collapsible { margin-top: 12px; background: var(--bg-panel); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
    details.collapsible summary { cursor: pointer; font-weight: 600; }
    .empty-state { padding: 24px; text-align: center; color: var(--text-muted); background: var(--bg-panel); border: 1px dashed var(--border); border-radius: 8px; }
    .scroll-table { max-height: 520px; overflow-y: auto; }
  </style>
</head>
<body>
  <div class="container">
    <header class="hero">
      <div>
        <h1>CreateAll Studio · P02 PSD 图层三分法与准入体检页（v4）</h1>
        <div class="sub">内部评测产物（非客户交付）· 合成画布静态场景复核 · 通道与压缩边界校验 · 原始 EngineData 审计 · 像素/蒙版实证覆盖 · 冻结基准物理隔离 · 离线单页零外网依赖</div>
      </div>
      <div class="meta" id="report-meta"></div>
    </header>

    <div class="kpi-grid" id="kpi-grid"></div>

    <section class="section">
      <div class="section-header">
        <h2 class="section-title">一、首批 9 份黄金样本体检总表（点击任意行切换下方深度体检器）</h2>
        <div id="manifest-badge"></div>
      </div>
      <div class="table-wrap">
        <table id="summary-table"></table>
      </div>
    </section>

    <section class="section" id="inspector-section">
      <div class="section-header">
        <h2 class="section-title">二、单样本深度体检器（准入裁决 + 失真标红 + 三桶与扫描单元 + 字体合规）</h2>
        <div id="selected-sample-badges"></div>
      </div>
      <div class="sample-pills" id="sample-pills"></div>
      <div id="sample-meta-banner"></div>
      <div class="inspector-grid">
        <div class="minimap-box">
          <div class="minimap-title">画布裁剪结构缩略图（SVG）</div>
          <div class="minimap-legend">
            <span><i class="legend-dot" style="background:#38c6f4"></i>桶A 活字</span>
            <span><i class="legend-dot" style="background:#818cf8"></i>桶B 图槽/矢量</span>
            <span><i class="legend-dot" style="background:#ff5c77"></i>高优 OCR 单元</span>
            <span><i class="legend-dot" style="background:#f5b942"></i>中/低优 OCR 单元</span>
          </div>
          <div class="minimap-svg-wrap" id="minimap-wrap"></div>
        </div>
        <div>
          <div class="tabs" id="detail-tabs"></div>
          <div id="tab-content"></div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-header">
        <h2 class="section-title">三、跨样本字体版权与开源替代总矩阵（严格精确 Face 放行 · 禁静默替字）</h2>
        <div class="toolbar" style="margin-bottom:0">
          <input class="input" id="global-font-search" placeholder="筛选 PostScript 名 / 中文名 / 替代字体..." />
          <select class="select" id="global-font-status">
            <option value="ALL">全部状态</option>
            <option value="UNMAPPED_REVIEW_REQUIRED">未映射待审 (UNMAPPED)</option>
            <option value="LICENSE_REQUIRED_MAPPED">需授权已映射 (LICENSE_REQUIRED)</option>
            <option value="FREE_OPEN_SOURCE">受控内置免费开源 (FREE_OPEN_SOURCE)</option>
          </select>
        </div>
      </div>
      <div class="table-wrap scroll-table">
        <table id="global-font-table"></table>
      </div>
    </section>
  </div>

  <script id="p02-data" type="application/json">${payload}</script>
  <script>
    (function () {
      const raw = document.getElementById('p02-data').textContent;
      const data = JSON.parse(raw);
      const summary = data.summary;
      const results = data.results;

      let selectedIndex = 0;
      let activeTab = 'loss';
      let lossSeverityFilter = 'ALL';
      let bucketASearch = '';
      let bucketBKindFilter = 'ALL';
      let bucketCPrioFilter = 'ALL';
      let globalFontSearch = '';
      let globalFontStatus = 'ALL';

      function esc(v) {
        return String(v == null ? '' : v)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function badge(text, cls) {
        return '<span class="badge ' + cls + '">' + esc(text) + '</span>';
      }

      function statusBadge(status, reason) {
        if (status === 'OK') return badge('PARSE: OK', 'b-green');
        if (status === 'SPECIAL_FORMAT') return badge('SPECIAL_FORMAT' + (reason ? ' · ' + reason : ''), 'b-red');
        return badge('PARSE_ERROR', 'b-red');
      }

      function admissionBadge(admStatus) {
        if (admStatus === 'ELIGIBLE_FOR_CONFIRMATION') return badge('ADMISSION: ELIGIBLE', 'b-green');
        if (admStatus === 'REVIEW_REQUIRED') return badge('ADMISSION: REVIEW_REQUIRED', 'b-amber');
        if (admStatus === 'NOT_READY') return badge('ADMISSION: NOT_READY', 'b-amber');
        if (admStatus === 'BLOCKED') return badge('ADMISSION: BLOCKED', 'b-red');
        return badge('ADMISSION: UNKNOWN(' + admStatus + ')', 'b-red');
      }

      function difficultyBadge(diff) {
        if (diff === 'STANDARD_EDITABLE') return badge(diff, 'b-green');
        if (diff === 'COMPLEX_MIXED') return badge(diff, 'b-amber');
        return badge(diff, 'b-red');
      }

      // 严格接收原始枚举值；HIGH/BLOCKED 及任何未知枚举均标红，严禁默认绿色（P02-024）
      function riskBadge(level) {
        if (level === 'BLOCKED' || level === 'HIGH') return badge('RISK: ' + level, 'b-red');
        if (level === 'MEDIUM') return badge('RISK: ' + level, 'b-amber');
        if (level === 'LOW') return badge('RISK: ' + level, 'b-cyan');
        if (level === 'NONE') return badge('RISK: NONE', 'b-green');
        return badge('RISK: UNKNOWN(' + level + ')', 'b-red');
      }

      function fontStatusBadge(status) {
        if (status === 'FREE_OPEN_SOURCE') return badge('FREE_OPEN_SOURCE', 'b-green');
        if (status === 'LICENSE_REQUIRED_MAPPED') return badge('LICENSE_REQUIRED_MAPPED', 'b-amber');
        return badge('UNMAPPED_REVIEW_REQUIRED', 'b-red');
      }

      function widthRiskBadge(risk) {
        if (risk === 'HIGH') return badge('字宽风险: HIGH', 'b-red');
        if (risk === 'MEDIUM') return badge('字宽风险: MEDIUM', 'b-amber');
        return badge('字宽风险: LOW', 'b-green');
      }

      function renderMetaAndKpis() {
        document.getElementById('report-meta').innerHTML =
          '<div>生成时间: ' + esc(summary.generatedAt) + '</div>' +
          '<div>冻结清单: ' + esc(summary.manifestVersion) + ' · sha256:' + esc(String(summary.manifestSha256 || '').slice(0, 12)) + '</div>';

        document.getElementById('manifest-badge').innerHTML =
          (summary.canonicalBaselineMatched && summary.physicalRealPathChecked && summary.allSamplesExpectedStatusVerified)
            ? badge('盲测基准+物理路径+期望状态已验证 · ' + summary.manifestVersion + ' (' + summary.sampleCount + '份)', 'b-blue')
            : summary.blindTestIsolationVerified
              ? badge('盲测清单已验证 · ' + summary.manifestVersion + ' (' + summary.sampleCount + '份)', 'b-amber')
              : badge('未验证盲测清单隔离', 'b-red');

        const kpis = [
          { label: '黄金样本总数', value: summary.sampleCount, note: 'PSD 成功 ' + summary.parsedOkCount + ' · 特殊格式 ' + summary.specialFormatCount + ' · 失败 ' + summary.parseErrorCount, color: '#e8eefc' },
          { label: '桶 A · 可编辑活字', value: summary.totals.bucketA, note: '排除隐藏/零透明/空字 ' + summary.totals.excludedText + ' · 替字历史 ' + summary.totals.substitutedTextLayers, color: '#38c6f4' },
          { label: '桶 B · 装饰与图槽', value: summary.totals.bucketB, note: '含智能对象/剪切容器/矢量/纯色背景', color: '#a78bfa' },
          { label: '桶 C / OCR 扫描单元', value: summary.totals.bucketC + ' / ' + summary.totals.ocrScanUnits, note: '含保留栅格 + 剪切样本 + 未解智能对象', color: '#f5b942' },
          { label: '高风险失真项 (HIGH)', value: summary.totals.highRiskLoss, note: '智能对象/调整层/混合模式/realMask/替字', color: '#ff5c77' },
          { label: '去重字体（可见/总计）', value: summary.totals.uniqueVisibleFonts + ' / ' + summary.totals.uniqueFonts, note: '需授权 ' + summary.totals.uniqueLicensedFonts + ' · 开源 ' + summary.totals.uniqueFreeFonts + ' · 未映射 ' + summary.totals.uniqueUnmappedFonts, color: summary.totals.uniqueUnmappedFonts > 0 ? '#ff5c77' : '#33d19f' }
        ];

        document.getElementById('kpi-grid').innerHTML = kpis.map(function (k) {
          return '<div class="kpi-card">' +
            '<div class="kpi-label">' + esc(k.label) + '</div>' +
            '<div class="kpi-value" style="color:' + k.color + '">' + esc(k.value) + '</div>' +
            '<div class="kpi-note">' + esc(k.note) + '</div>' +
            '</div>';
        }).join('');
      }

      function renderSummaryTable() {
        const thead = '<thead><tr>' +
          '<th>#</th><th>样本角色</th><th>相对路径</th><th>格式 / 尺寸</th><th>解析 / 准入裁决</th>' +
          '<th class="num">桶 A</th><th class="num">桶 B</th><th class="num">桶 C / 扫雷单元</th>' +
          '<th class="num">HIGH 失真</th><th>字体 (可见/总/未映射)</th><th>耗时</th>' +
          '</tr></thead>';

        const rows = summary.samples.map(function (s, idx) {
          const sel = idx === selectedIndex ? ' selected-row' : '';
          return '<tr class="clickable' + sel + '" data-idx="' + idx + '">' +
            '<td class="mono">' + esc(s.manifestId || String(idx + 1)) + '</td>' +
            '<td>' + esc(s.role) + '</td>' +
            '<td class="mono">' + esc(s.relativePath) + '</td>' +
            '<td class="mono">' + esc(s.format) + ' · ' + s.width + '×' + s.height + '<div class="muted">' + s.fileSizeMB + ' MB · ' + esc(s.colorMode) + '/' + s.bitsPerChannel + 'bit</div></td>' +
            '<td>' + statusBadge(s.status) + ' ' + admissionBadge(s.admissionStatus) + '</td>' +
            '<td class="num">' + s.bucketACount + (s.excludedTextCount > 0 ? '<div class="muted">排 ' + s.excludedTextCount + '</div>' : '') + '</td>' +
            '<td class="num">' + s.bucketBCount + '</td>' +
            '<td class="num">' + s.bucketCCount + ' / ' + s.ocrScanUnitCount + '<div class="muted">高优 ' + s.bucketCHighPriorityCount + '</div></td>' +
            '<td class="num">' + (s.highRiskLossCount > 0 ? badge(String(s.highRiskLossCount), 'b-red') : badge('0', 'b-green')) + '</td>' +
            '<td class="mono">' + s.fontVisibleCount + ' / ' + s.fontTotalCount + ' / ' + (s.fontUnmappedCount > 0 ? badge(String(s.fontUnmappedCount), 'b-red') : '0') + '</td>' +
            '<td class="mono muted">' + s.durationMs + 'ms</td>' +
            '</tr>';
        }).join('');

        const tbl = document.getElementById('summary-table');
        tbl.innerHTML = thead + '<tbody>' + rows + '</tbody>';
        tbl.querySelectorAll('tr.clickable').forEach(function (tr) {
          tr.addEventListener('click', function () {
            selectedIndex = Number(tr.getAttribute('data-idx'));
            renderAllInspector();
          });
        });
      }

      function renderSamplePills() {
        const html = summary.samples.map(function (s, idx) {
          const active = idx === selectedIndex ? ' active' : '';
          const dot = s.status !== 'OK' || s.admissionStatus === 'BLOCKED' ? 'b-red' : s.highRiskLossCount > 0 ? 'b-amber' : 'b-green';
          return '<button class="pill' + active + '" data-idx="' + idx + '">' +
            '<span class="mono">' + esc(s.manifestId || ('#' + (idx + 1))) + '</span> ' +
            esc(s.relativePath.replace('服装类目/', '')) + ' ' +
            badge(s.status === 'SPECIAL_FORMAT' ? s.format : 'A:' + s.bucketACount + ' U:' + s.ocrScanUnitCount, dot) +
            '</button>';
        }).join('');
        const wrap = document.getElementById('sample-pills');
        wrap.innerHTML = html;
        wrap.querySelectorAll('button.pill').forEach(function (btn) {
          btn.addEventListener('click', function () {
            selectedIndex = Number(btn.getAttribute('data-idx'));
            renderAllInspector();
          });
        });
      }

      function renderMinimap(res) {
        const wrap = document.getElementById('minimap-wrap');
        if (res.status !== 'OK' || res.header.width <= 0 || res.header.height <= 0) {
          wrap.innerHTML = '<div class="empty-state" style="margin:8px">无图层坐标（' + esc(res.specialFormatReason || res.parseError || res.status) + '）</div>';
          return;
        }
        const W = 196;
        const scale = W / res.header.width;
        const H = Math.min(2600, Math.max(120, Math.round(res.header.height * scale)));
        const yScale = H / res.header.height;

        const rects = [];
        // R2-025：跳过零面积几何对象，并在应用最小可视尺寸且小数舍入后再次约束 x+w<=W、y+h<=H，杜绝越出 viewBox
        function pushClampedRect(box, minW, minH, styleAttrs, titleText) {
          if (!box || box.width <= 0 || box.height <= 0) return;
          const w = Math.min(W, Math.max(minW, Number((box.width * scale).toFixed(1))));
          const h = Math.min(H, Math.max(minH, Number((box.height * yScale).toFixed(1))));
          const x = Math.max(0, Math.floor(Math.min(W - w, Math.max(0, box.left * scale)) * 10) / 10);
          const y = Math.max(0, Math.floor(Math.min(H - h, Math.max(0, box.top * yScale)) * 10) / 10);
          rects.push('<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" ' + styleAttrs + '><title>' + esc(titleText) + '</title></rect>');
        }
        res.buckets.bucketB.forEach(function (b) {
          if (b.kind === 'CANVAS_BACKGROUND') return;
          const box = b.canvasClippedBBox || b.bbox;
          pushClampedRect(box, 1, 1, 'fill="rgba(129,140,248,0.20)" stroke="rgba(129,140,248,0.55)" stroke-width="0.6"', '桶B [' + b.kind + '] ' + b.layerPath);
        });
        (res.ocrScanUnits || []).forEach(function (u) {
          const box = u.canvasRect;
          const stroke = u.priority === 'HIGH' ? '#ff5c77' : '#f5b942';
          const fill = u.priority === 'HIGH' ? 'rgba(255,92,119,0.20)' : 'rgba(245,185,66,0.16)';
          pushClampedRect(box, 2, 2, 'fill="' + fill + '" stroke="' + stroke + '" stroke-width="0.9"', 'OCR单元 [' + u.unitKind + '/' + u.priority + '] ' + (u.contributorLayerPaths || []).join(', '));
        });
        res.buckets.bucketA.forEach(function (a) {
          const box = a.canvasClippedBBox || a.bbox;
          pushClampedRect(box, 2, 1.5, 'fill="rgba(56,198,244,0.45)" stroke="#38c6f4" stroke-width="0.5"', '桶A: ' + a.normalizedText.slice(0, 40));
        });

        wrap.innerHTML = '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">' +
          '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#10172c" stroke="#27345f" stroke-width="1"/>' +
          rects.join('') +
          '</svg>';
      }

      function renderSampleHeader(res) {
        document.getElementById('selected-sample-badges').innerHTML =
          statusBadge(res.status, res.specialFormatReason) + ' ' +
          admissionBadge(res.admission.status) + ' ' +
          difficultyBadge(res.difficulty) + ' ' +
          riskBadge(res.lossReport.overallRiskLevel);

        let banner = '<div class="stat-strip">' +
          '<div class="stat-chip"><span class="muted">路径：</span><span class="mono">' + esc(res.relativePath) + '</span></div>' +
          '<div class="stat-chip"><span class="muted">画布：</span><span class="mono">' + res.header.width + '×' + res.header.height + 'px (' + esc(res.header.format) + '/' + esc(res.header.colorMode) + '/' + res.header.bitsPerChannel + 'bit · ' + esc(res.header.formatCapability) + ')</span></div>' +
          '<div class="stat-chip"><span class="muted">像素覆盖：</span><span class="mono">' + esc(res.admission.rasterCoverage) + '</span></div>' +
          '<div class="stat-chip"><span class="muted">总图层/组：</span><span class="mono">' + res.layerStats.totalLayers + ' / ' + res.layerStats.groupCount + '</span></div>' +
          '<div class="stat-chip"><span class="muted">来源摘要：</span><span class="mono">' + esc(res.digestKind || 'FILE_CONTENT_SHA256') + ' · ' + esc(String(res.sourceDigest || '').slice(0, 12)) + '</span></div>' +
          '<div class="stat-chip"><span class="muted">可见叶/隐藏叶/空像素：</span><span class="mono">' + res.layerStats.visibleLeafLayers + ' / ' + res.layerStats.hiddenLeafLayers + ' / ' + res.layerStats.emptyPixelLayers + '</span></div>' +
          '</div>';

        if (res.status === 'SPECIAL_FORMAT') {
          const reasonTitle = res.specialFormatReason === 'PSB_FORMAT_DEFERRED_TO_SIDECAR'
            ? 'PSB 大文档策略阻断（路由至 OPT-1 边车）'
            : res.specialFormatReason === 'NON_8BIT_DEPTH_DEFERRED'
              ? '非 8-bit 色深阻断（' + res.header.bitsPerChannel + '-bit）'
              : res.specialFormatReason === 'NON_RGB_COLOR_MODE_DEFERRED'
                ? '非 RGB 色彩空间阻断（' + res.header.colorMode + '，须 ICC 转换）'
                : '特殊格式阻断（' + (res.specialFormatReason || 'UNKNOWN') + '）';
          banner += '<div class="alert-box alert-red"><strong>' + esc(reasonTitle) + '</strong><br/>' +
            '文件格式 <code>' + esc(res.header.format) + '</code>（capability=<code>' + esc(res.header.formatCapability) + '</code>，' + res.header.width + '×' + res.header.height + 'px，' + res.fileSizeMB + ' MB）。未执行静默降级，也未伪造任何图层。</div>';
        } else if (res.status === 'PARSE_ERROR') {
          banner += '<div class="alert-box alert-red"><strong>解析失败阻断（PARSE_ERROR）</strong><br/>原因：<code>' + esc(res.parseError || res.header.error || 'UNKNOWN') + '</code>，禁止建档与判定 CLEAN。</div>';
        } else if (res.admission.blockers.length > 0) {
          const bList = res.admission.blockers.map(function (b) {
            return '<li>' + badge(b.severity, b.severity === 'BLOCKER' ? 'b-red' : 'b-amber') + ' <code>' + esc(b.code) + '</code>: ' + esc(b.message) + '</li>';
          }).join('');
          banner += '<div class="alert-box ' + (res.admission.status === 'BLOCKED' ? 'alert-red' : 'alert-amber') + '"><strong>建档准入裁决：<code>' + esc(res.admission.status) + '</code></strong><ul style="margin:6px 0 0 18px;padding:0">' + bList + '</ul></div>';
        }
        document.getElementById('sample-meta-banner').innerHTML = banner;
      }

      function renderTabs(res) {
        const tabs = [
          { id: 'loss', label: '失真风险 (' + res.lossReport.counts.high + ' 高 / ' + res.lossReport.counts.medium + ' 中)' },
          { id: 'bucketA', label: '桶 A · 活字 (' + res.buckets.bucketA.length + ')' },
          { id: 'bucketB', label: '桶 B · 图槽装饰 (' + res.buckets.bucketB.length + ')' },
          { id: 'bucketC', label: '桶 C & 扫雷单元 (' + res.buckets.bucketC.length + ' / ' + (res.ocrScanUnits || []).length + ')' },
          { id: 'fonts', label: '字体合规 (' + res.fontAudit.visibleFontsCount + ' 可见 / ' + res.fontAudit.totalFonts + ' 总)' }
        ];
        const wrap = document.getElementById('detail-tabs');
        wrap.innerHTML = tabs.map(function (t) {
          return '<button class="tab-btn' + (t.id === activeTab ? ' active' : '') + '" data-tab="' + t.id + '">' + esc(t.label) + '</button>';
        }).join('');
        wrap.querySelectorAll('button.tab-btn').forEach(function (btn) {
          btn.addEventListener('click', function () {
            activeTab = btn.getAttribute('data-tab');
            renderTabs(res);
            renderTabContent(res);
          });
        });
      }

      function renderLossTab(res) {
        const lr = res.lossReport;
        const c = lr.counts;
        const efParts = Object.entries(c.effectBreakdownVisible)
          .filter(function (kv) { return kv[1] > 0; })
          .map(function (kv) { return kv[0] + ':' + kv[1]; })
          .join(', ') || '无';
        const bmParts = Object.entries(c.blendModeBreakdownVisible)
          .map(function (kv) { return kv[0] + ':' + kv[1]; })
          .join(', ') || '无';

        const chips = '<div class="stat-strip">' +
          '<div class="stat-chip">高风险 HIGH: ' + badge(String(c.high), c.high > 0 ? 'b-red' : 'b-green') + '</div>' +
          '<div class="stat-chip">中风险 MEDIUM: ' + badge(String(c.medium), c.medium > 0 ? 'b-amber' : 'b-muted') + '</div>' +
          '<div class="stat-chip">低风险 LOW: ' + badge(String(c.low), 'b-cyan') + '</div>' +
          '<div class="stat-chip">智能对象(可见/含滤镜): <span class="mono">' + c.smartObjectsVisible + '/' + c.smartObjectsWithFiltersVisible + '</span></div>' +
          '<div class="stat-chip">剪切蒙版(容器/子层): <span class="mono">' + c.clippingMaskContainersVisible + '/' + c.clippingMaskChildrenVisible + '</span></div>' +
          '<div class="stat-chip">全局特效开关: ' + badge(lr.documentEffectsVisible ? 'ON' : 'OFF', lr.documentEffectsVisible ? 'b-blue' : 'b-amber') + '</div>' +
          '<div class="stat-chip">图层样式: <span class="mono">' + c.layerEffectLayersVisible + ' (' + esc(efParts) + ')</span></div>' +
          '<div class="stat-chip">非正常混合: <span class="mono">' + c.nonNormalBlendModesVisible + ' (' + esc(bmParts) + ')</span></div>' +
          '<div class="stat-chip">调整层: <span class="mono">' + c.adjustmentLayersVisible + '</span></div>' +
          '<div class="stat-chip">像素蒙版(含 realMask): <span class="mono">' + c.rasterMasksVisible + ' (' + c.realMasksVisible + ')</span></div>' +
          '<div class="stat-chip">活字替字/缺字/缺色: <span class="mono">' + c.textSubstitutesUsedVisible + '/' + c.textFontMissingVisible + '/' + c.textColorUnresolvedVisible + '</span></div>' +
          '</div>';

        let truncBanner = '';
        if (lr.truncatedItemCount > 0) {
          const om = lr.omittedBySeverity || { high: 0, medium: 0, low: 0, info: 0 };
          truncBanner = '<div class="alert-box alert-red" data-truncation-warning="true"><strong>明细已截断警告（不代表零风险）</strong>：总风险明细 ' +
            lr.totalItemCount + ' 条，已保留 ' + lr.retainedItemCount + ' 条，截断省略 ' + lr.truncatedItemCount +
            ' 条（HIGH:' + om.high + ' / MEDIUM:' + om.medium + ' / LOW:' + om.low + ' / INFO:' + om.info + '）。请提高 maxLossItems 查看全量明细。</div>';
        }

        const filtered = lr.items.filter(function (it) {
          if (lossSeverityFilter === 'ALL') return true;
          return it.severity === lossSeverityFilter;
        });

        const infoTotal = c.infoAllTotal != null ? c.infoAllTotal : c.hiddenRisks;
        const toolbar = '<div class="toolbar">' +
          '<label class="muted">严重度筛选：</label>' +
          '<select class="select" id="loss-sev-sel">' +
            '<option value="ALL"' + (lossSeverityFilter === 'ALL' ? ' selected' : '') + '>已载入全部 (' + lr.items.length + '/' + lr.totalItemCount + ')</option>' +
            '<option value="HIGH"' + (lossSeverityFilter === 'HIGH' ? ' selected' : '') + '>仅 HIGH 标红 (' + c.high + ')</option>' +
            '<option value="MEDIUM"' + (lossSeverityFilter === 'MEDIUM' ? ' selected' : '') + '>仅 MEDIUM (' + c.medium + ')</option>' +
            '<option value="LOW"' + (lossSeverityFilter === 'LOW' ? ' selected' : '') + '>仅 LOW (' + c.low + ')</option>' +
            '<option value="INFO"' + (lossSeverityFilter === 'INFO' ? ' selected' : '') + '>仅 INFO/诊断/隐藏层 (' + infoTotal + ')</option>' +
          '</select>' +
          '</div>';

        let body = '';
        if (filtered.length === 0) {
          body = lr.truncatedItemCount > 0
            ? '<div class="empty-state">当前筛选条件下无已载入明细，但存在 ' + lr.truncatedItemCount + ' 条被截断省略项，请勿视为零风险。</div>'
            : '<div class="empty-state">当前筛选条件下无失真风险项。</div>';
        } else {
          const rows = filtered.map(function (it) {
            const sevCls = it.severity === 'HIGH' ? 'b-red' : it.severity === 'MEDIUM' ? 'b-amber' : it.severity === 'LOW' ? 'b-cyan' : 'b-muted';
            return '<tr>' +
              '<td>' + badge(it.severity, sevCls) + '</td>' +
              '<td class="mono">' + esc(it.code) + '<div class="muted">' + esc(it.category) + '</div></td>' +
              '<td class="mono">' + esc(it.layerPath || '(文档级)') + (it.visible ? '' : ' ' + badge('隐藏', 'b-muted')) + '</td>' +
              '<td>' + esc(it.detail) + '</td>' +
              '<td class="muted">' + esc(it.recommendation) + '</td>' +
              '</tr>';
          }).join('');
          body = '<div class="table-wrap scroll-table"><table><thead><tr>' +
            '<th>严重度</th><th>风险码</th><th>图层路径</th><th>失真说明</th><th>处理建议</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>';
        }

        const el = document.getElementById('tab-content');
        el.innerHTML = chips + truncBanner + toolbar + body;
        document.getElementById('loss-sev-sel').addEventListener('change', function (e) {
          lossSeverityFilter = e.target.value;
          renderLossTab(res);
        });
      }

      function renderBucketATab(res) {
        const list = res.buckets.bucketA;
        const q = bucketASearch.trim().toLowerCase();
        const filtered = q
          ? list.filter(function (a) {
              const allFontsStr = (a.fonts || []).join(' ').toLowerCase();
              return a.normalizedText.toLowerCase().includes(q) ||
                a.layerPath.toLowerCase().includes(q) ||
                (a.primaryFont || '').toLowerCase().includes(q) ||
                allFontsStr.includes(q);
            })
          : list;

        const toolbar = '<div class="toolbar">' +
          '<input class="input" id="ba-search" value="' + esc(bucketASearch) + '" placeholder="搜索文本 / 路径 / 任意区间字体（如 Verdana）..." />' +
          '<span class="muted">显示 ' + filtered.length + ' / ' + list.length + ' 条可见活字（逐区间样式已保留 · 100% 标 isTemplateSample）</span>' +
          '</div>';

        let tableHtml = '';
        if (filtered.length === 0) {
          tableHtml = '<div class="empty-state">无匹配的桶 A 活字层。</div>';
        } else {
          const rows = filtered.map(function (a, i) {
            const swatch = a.color && a.color.hex
              ? '<span class="swatch" style="background:' + esc(a.color.hex) + '"></span><span class="mono">' + esc(a.color.hex) + '</span><div class="muted">' + esc(a.colorOrigin) + (a.hasMixedColors ? ' · 多色' : '') + '</div>'
              : badge('缺色:' + a.colorOrigin, 'b-amber');
            const sizeStr = a.hasMixedFontSizes && a.minEffectiveFontSize != null && a.maxEffectiveFontSize != null
              ? a.minEffectiveFontSize + '~' + a.maxEffectiveFontSize + 'px <div class="muted">多字号(' + a.runs.length + '区间)</div>'
              : (a.effectiveFontSize != null ? a.effectiveFontSize + 'px' : '-');
            return '<tr>' +
              '<td class="mono">' + (i + 1) + '</td>' +
              '<td><div>' + esc(a.normalizedText.slice(0, 80)) + (a.normalizedText.length > 80 ? '…' : '') + '</div>' +
                '<div class="muted mono" style="font-size:11px">' + esc(a.layerPath) + '</div></td>' +
              '<td class="mono">' + esc((a.fonts || []).join(', ') || '(缺失字体)') + (a.hasMissingFontRun ? ' ' + badge('缺字名', 'b-red') : '') + '</td>' +
              '<td class="mono">' + sizeStr + '</td>' +
              '<td>' + swatch + '</td>' +
              '<td class="mono">' + a.bbox.left + ',' + a.bbox.top + ' · ' + a.bbox.width + '×' + a.bbox.height + '</td>' +
              '<td class="mono">' + esc(a.orientation) + ' / ' + esc(a.justification) + '</td>' +
              '<td>' + badge('SAMPLE', 'b-cyan') +
                (a.substitutesUsed ? ' ' + badge('替字历史', 'b-red') : '') +
                (a.styleRunMalformed ? ' ' + badge('区间畸形', 'b-red') : '') +
                ((a.isMirrored || a.isSkewed || a.isDegenerateTransform) ? ' ' + badge('矩阵畸变', 'b-amber') : '') +
                (a.cssApproximationRisk ? ' ' + badge('特效/变形', 'b-amber') : '') + '</td>' +
              '</tr>';
          }).join('');
          tableHtml = '<div class="table-wrap scroll-table"><table><thead><tr>' +
            '<th>#</th><th>文本内容 / 图层路径</th><th>全部区间字体</th><th>等效字号</th><th>字色 / 来源</th><th>BBox</th><th>方向 / 对齐</th><th>标记</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>';
        }

        let excludedHtml = '';
        if (res.buckets.excludedTextLayers.length > 0) {
          const exRows = res.buckets.excludedTextLayers.map(function (ex) {
            return '<tr>' +
              '<td class="mono">' + esc(ex.layerPath) + '</td>' +
              '<td>' + badge(ex.reason, 'b-muted') + '</td>' +
              '<td class="mono">' + esc(ex.fonts.join(', ') || '-') + '</td>' +
              '<td class="num">' + ex.rawTextLength + '</td>' +
              '</tr>';
          }).join('');
          excludedHtml = '<details class="collapsible"><summary>单独统计：已排除的不可见 / 零透明 / 空文字层（共 ' + res.buckets.excludedTextLayers.length + ' 层，未混入桶 A）</summary>' +
            '<div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>图层路径</th><th>排除原因</th><th>关联字体</th><th class="num">字符数</th></tr></thead><tbody>' + exRows + '</tbody></table></div></details>';
        }

        const el = document.getElementById('tab-content');
        el.innerHTML = toolbar + tableHtml + excludedHtml;
        document.getElementById('ba-search').addEventListener('input', function (e) {
          bucketASearch = e.target.value;
          renderBucketATab(res);
          const inp = document.getElementById('ba-search');
          if (inp && typeof inp.focus === 'function') {
            inp.focus();
            if (typeof inp.setSelectionRange === 'function') {
              inp.setSelectionRange(inp.value.length, inp.value.length);
            }
          }
        });
      }

      function renderBucketBTab(res) {
        const list = res.buckets.bucketB;
        const kinds = ['ALL', 'SMART_OBJECT', 'CLIPPING_MASK_CONTAINER', 'CLIPPED_SLOT_CONTENT', 'VECTOR_SHAPE', 'DECORATIVE_GRAPHIC', 'CANVAS_BACKGROUND', 'ADJUSTMENT_LAYER'];
        const filtered = bucketBKindFilter === 'ALL' ? list : list.filter(function (b) { return b.kind === bucketBKindFilter; });

        const toolbar = '<div class="toolbar">' +
          '<label class="muted">元素类别：</label>' +
          '<select class="select" id="bb-kind-sel">' +
          kinds.map(function (k) {
            const cnt = k === 'ALL' ? list.length : list.filter(function (x) { return x.kind === k; }).length;
            return '<option value="' + k + '"' + (bucketBKindFilter === k ? ' selected' : '') + '>' + k + ' (' + cnt + ')</option>';
          }).join('') +
          '</select>' +
          '<span class="muted">候选图槽：' + list.filter(function (x) { return x.isImageSlotCandidate; }).length + '</span>' +
          '</div>';

        let tableHtml = '';
        if (filtered.length === 0) {
          tableHtml = '<div class="empty-state">无匹配的桶 B 图层。</div>';
        } else {
          const rows = filtered.map(function (b, i) {
            const kindCls = b.kind === 'SMART_OBJECT' || b.kind === 'ADJUSTMENT_LAYER' ? 'b-red' : b.kind === 'CLIPPING_MASK_CONTAINER' ? 'b-purple' : 'b-blue';
            const extra = [];
            if (b.smartObject) {
              const nestedTextTag =
                b.smartObject.nestedHasText && b.smartObject.nestedStatus !== 'INSPECTED_HAS_TEXT'
                  ? '+含活字'
                  : '';
              extra.push('SO:' + b.smartObject.nestedStatus + nestedTextTag + ' 共享×' + b.smartObject.sharedInstanceCount + ' 语义:' + b.smartObject.semanticRole);
              if (b.smartObject.activeSmartFilters.length) extra.push('滤镜:' + b.smartObject.activeSmartFilters.map(function (f) { return f.type; }).join(','));
            }
            if (b.adjustmentScope) extra.push('作用域:' + b.adjustmentScope + '→[' + (b.affectedNodeIds || []).slice(0, 3).join(',') + ']');
            if (b.vectorStyle && b.vectorStyle.fillColor && b.vectorStyle.fillColor.hex) extra.push('填色:' + b.vectorStyle.fillColor.hex);
            if (b.rasterDecision) extra.push('OCR处置:' + b.rasterDecision.ocrDisposition);
            if (b.hasRealMask) extra.push('REAL_MASK');
            return '<tr>' +
              '<td class="mono">' + (i + 1) + '</td>' +
              '<td>' + badge(b.kind, kindCls) + '<div class="muted mono">' + esc(b.compilationStrategy) + '</div></td>' +
              '<td class="mono">' + esc(b.layerPath) + '</td>' +
              '<td>' + (b.isImageSlotCandidate ? badge('候选图槽', 'b-green') : '<span class="muted">' + esc(b.slotRole) + '</span>') + '</td>' +
              '<td class="mono">' + b.canvasClippedBBox.left + ',' + b.canvasClippedBBox.top + ' · ' + b.canvasClippedBBox.width + '×' + b.canvasClippedBBox.height + '</td>' +
              '<td class="mono muted">' + esc(extra.join(' | ') || '-') + '</td>' +
              '</tr>';
          }).join('');
          tableHtml = '<div class="table-wrap scroll-table"><table><thead><tr>' +
            '<th>#</th><th>类别 / 编译策略</th><th>图层路径</th><th>槽位角色</th><th>画布裁剪 BBox</th><th>深度属性</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>';
        }

        const el = document.getElementById('tab-content');
        el.innerHTML = toolbar + tableHtml;
        document.getElementById('bb-kind-sel').addEventListener('change', function (e) {
          bucketBKindFilter = e.target.value;
          renderBucketBTab(res);
        });
      }

      function renderBucketCTab(res) {
        const sweep = res.bucketCOcrSweep;
        const list = res.buckets.bucketC;
        const units = res.ocrScanUnits || [];
        const filtered = bucketCPrioFilter === 'ALL' ? list : list.filter(function (c) { return c.priority === bucketCPrioFilter; });

        const bannerCls = sweep.status === 'FAKE_TEXT_FLAGGED' || sweep.status === 'FAILED' ? 'alert-red' : 'alert-amber';
        const banner = '<div class="alert-box ' + bannerCls + '">' +
          '<strong>桶 C 死图假字扫雷状态：<code>' + esc(sweep.status) + '</code></strong>（覆盖闭合: <code>' + String(sweep.ocrCoverageComplete) + '</code> · 适配器: <code>' + esc(sweep.adapterId) + '</code>）<br/>' +
          '静态栅格桶 C：<strong>' + list.length + '</strong> · 总待扫 OCR 单元（含合成场景、剪切样本、未解智能对象、蒙版组/矢量/调整层）：<strong>' + units.length + '</strong>（已成功 ' + sweep.succeededUnitCount + ' / 缺失 ' + sweep.missingUnitIds.length + '）· 高置信假字命中：<strong>' + sweep.fakeTextHitCount + '</strong>（低置信复检 ' + sweep.lowConfidenceReviewCount + ' · 总待复核命中 ' + ((sweep.allPendingReviewHits || []).length) + '）。' +
          '</div>';

        const toolbar = '<div class="toolbar">' +
          '<label class="muted">桶 C 静态候选优先级：</label>' +
          '<select class="select" id="bc-prio-sel">' +
            '<option value="ALL"' + (bucketCPrioFilter === 'ALL' ? ' selected' : '') + '>全部 (' + list.length + ')</option>' +
            '<option value="HIGH"' + (bucketCPrioFilter === 'HIGH' ? ' selected' : '') + '>HIGH (' + list.filter(function (x) { return x.priority === 'HIGH'; }).length + ')</option>' +
            '<option value="MEDIUM"' + (bucketCPrioFilter === 'MEDIUM' ? ' selected' : '') + '>MEDIUM (' + list.filter(function (x) { return x.priority === 'MEDIUM'; }).length + ')</option>' +
            '<option value="LOW"' + (bucketCPrioFilter === 'LOW' ? ' selected' : '') + '>LOW (' + list.filter(function (x) { return x.priority === 'LOW'; }).length + ')</option>' +
          '</select>' +
          '</div>';

        let tableHtml = '';
        if (filtered.length === 0) {
          tableHtml = '<div class="empty-state">当前条件下无桶 C 静态栅格候选层（完整扫雷单元见下方）。</div>';
        } else {
          const rows = filtered.map(function (c, i) {
            const pCls = c.priority === 'HIGH' ? 'b-red' : c.priority === 'MEDIUM' ? 'b-amber' : 'b-cyan';
            return '<tr>' +
              '<td class="mono">' + (i + 1) + '</td>' +
              '<td>' + badge(c.priority, pCls) + '<div class="muted mono">' + esc(c.renderRole) + '</div></td>' +
              '<td class="mono">' + esc(c.layerPath) + '<div class="muted">' + esc(c.unitId) + '</div></td>' +
              '<td class="mono">' + c.width + '×' + c.height + '<div class="muted">占比 ' + Math.round(c.canvasWidthRatio * 100) + '% · ' + (c.visibleAreaPx / 1000).toFixed(1) + 'k px²</div></td>' +
              '<td class="mono">' + c.bbox.left + ',' + c.bbox.top + ' → ' + c.bbox.right + ',' + c.bbox.bottom + '</td>' +
              '<td class="num">' + (c.overlappingLiveTextCount === 0 ? badge('0 实交', 'b-red') : c.overlappingLiveTextCount) + '<div class="muted">bbox:' + c.bboxOverlapCount + (c.alphaOverlapCount != null ? ' alpha:' + c.alphaOverlapCount : '') + '</div></td>' +
              '<td class="mono">' + esc(c.reasons.join(', ')) + '</td>' +
              '</tr>';
          }).join('');
          tableHtml = '<div class="table-wrap scroll-table"><table><thead><tr>' +
            '<th>#</th><th>优先级 / 角色</th><th>图层路径 / UnitID</th><th>画布内尺寸 / 占比</th><th>裁剪 BBox</th><th class="num">重叠活字(alpha/bbox)</th><th>判定原因</th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>';
        }

        // R5-018：按主表已展示的 unitId 集合计算差集，确保所有未出现在桶 C 主表的扫描单元（含空白文字层非均匀缓存 STATIC_RASTER_LAYER）全部展示！
        const shownUnitIds = new Set(list.map(function (c) { return c.unitId; }));
        const extraUnits = units.filter(function (u) { return !shownUnitIds.has(u.unitId); });
        let extraUnitsHtml = '';
        if (extraUnits.length > 0) {
          const uRows = extraUnits.map(function (u) {
            return '<tr><td class="mono">' + esc(u.unitId) + '</td><td>' + badge(u.unitKind, 'b-purple') + '</td><td class="mono">' + esc(u.contributorLayerPaths.join(', ')) + '</td><td class="mono">' + u.canvasRect.left + ',' + u.canvasRect.top + ' · ' + u.canvasRect.width + '×' + u.canvasRect.height + '</td></tr>';
          }).join('');
          extraUnitsHtml = '<details class="collapsible"><summary>额外纳管 OCR 扫描单元：静态合成场景、剪切样本、未解智能对象、空白文字非均匀缓存及蒙版矢量/活字/组/调整层（共 ' + extraUnits.length + ' 单元，杜绝死图漏检）</summary>' +
            '<div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>UnitID</th><th>单元类型</th><th>关联图层</th><th>画布矩形</th></tr></thead><tbody>' + uRows + '</tbody></table></div></details>';
        }

        const el = document.getElementById('tab-content');
        el.innerHTML = banner + toolbar + tableHtml + extraUnitsHtml;
        document.getElementById('bc-prio-sel').addEventListener('change', function (e) {
          bucketCPrioFilter = e.target.value;
          renderBucketCTab(res);
        });
      }

      function renderFontsTab(res) {
        const fa = res.fontAudit;
        const chips = '<div class="stat-strip">' +
          '<div class="stat-chip">可见必需字体: <strong class="mono">' + fa.visibleFontsCount + '</strong> / 全量资产 <strong class="mono">' + fa.totalFonts + '</strong></div>' +
          '<div class="stat-chip">需授权已映射: ' + badge(String(fa.licenseRequiredMappedCount), fa.licenseRequiredMappedCount > 0 ? 'b-amber' : 'b-green') + '</div>' +
          '<div class="stat-chip">受控内置免费: ' + badge(String(fa.freeOpenSourceCount), 'b-green') + '</div>' +
          '<div class="stat-chip">未映射待审: ' + badge(String(fa.unmappedReviewRequiredCount), fa.unmappedReviewRequiredCount > 0 ? 'b-red' : 'b-green') + '</div>' +
          '<div class="stat-chip">缺字体/替字告警: ' + badge(String(fa.unresolvedFontReferences.length), fa.unresolvedFontReferences.length > 0 ? 'b-red' : 'b-green') + '</div>' +
          '</div>';

        if (fa.entries.length === 0 && fa.unresolvedFontReferences.length === 0) {
          document.getElementById('tab-content').innerHTML = chips + '<div class="empty-state">该样本无检出字体（或为 SPECIAL_FORMAT）。</div>';
          return;
        }

        const rows = fa.entries.map(function (f) {
          const fb = f.recommendedFallback
            ? '<strong>' + esc(f.recommendedFallback.primaryName) + '</strong> <span class="mono muted">(' + esc(f.recommendedFallback.primaryId) + ' · w' + f.recommendedFallback.targetWeight + (f.recommendedFallback.weightAvailable ? '' : ' 回落') + ')</span>' +
              (f.recommendedFallback.secondaryName ? '<div class="muted">备选：' + esc(f.recommendedFallback.secondaryName) + '</div>' : '')
            : '<span class="muted">内置可用（仍须 fontkit 码点预检）</span>';
          return '<tr>' +
            '<td class="mono">' + esc(f.postscriptName) + '<div class="muted">' + esc(f.displayName) + ' · ' + esc(f.ruleOrigin) + '</div></td>' +
            '<td>' + fontStatusBadge(f.status) + '<div class="muted" style="margin-top:3px">' + esc(f.copyrightOwner) + '</div></td>' +
            '<td class="mono">' + f.visibleLayerCount + ' 可见' + (f.hiddenLayerCount > 0 ? ' / ' + f.hiddenLayerCount + ' 隐藏' : '') + (f.smartObjectNestedCount > 0 ? ' / ' + f.smartObjectNestedCount + ' 智能嵌套' : '') + '</td>' +
            '<td>' + fb + '</td>' +
            '<td>' + widthRiskBadge(f.widthChangeRisk) + '<div style="margin-top:4px">' + esc(f.widthChangeNotice) + '</div></td>' +
            '</tr>';
        }).join('');

        document.getElementById('tab-content').innerHTML = chips +
          '<div class="table-wrap scroll-table"><table><thead><tr>' +
          '<th>PostScript 字体 / 规则来源</th><th>版权状态 / 版权方</th><th>出现层数（区分可见/隐藏）</th><th>推荐开源替代 / 字重可用性</th><th>字宽定性提醒（待 fontkit 实测）</th>' +
          '</tr></thead><tbody>' + rows + '</tbody></table></div>';
      }

      function renderTabContent(res) {
        if (activeTab === 'loss') renderLossTab(res);
        else if (activeTab === 'bucketA') renderBucketATab(res);
        else if (activeTab === 'bucketB') renderBucketBTab(res);
        else if (activeTab === 'bucketC') renderBucketCTab(res);
        else renderFontsTab(res);
      }

      function renderGlobalFonts() {
        const q = globalFontSearch.trim().toLowerCase();
        const filtered = summary.crossSampleFonts.filter(function (f) {
          if (globalFontStatus !== 'ALL' && f.status !== globalFontStatus) return false;
          if (!q) return true;
          return f.postscriptName.toLowerCase().includes(q) ||
            f.displayName.toLowerCase().includes(q) ||
            (f.recommendedFallback && f.recommendedFallback.primaryName.toLowerCase().includes(q));
        });

        const rows = filtered.map(function (f) {
          const fb = f.recommendedFallback
            ? '<strong>' + esc(f.recommendedFallback.primaryName) + '</strong> (' + esc(f.recommendedFallback.primaryId) + ' w' + f.recommendedFallback.targetWeight + ')'
            : '内置可用';
          return '<tr>' +
            '<td class="mono">' + esc(f.postscriptName) + '<div class="muted">' + esc(f.displayName) + ' · ' + esc(f.ruleOrigin) + '</div></td>' +
            '<td>' + fontStatusBadge(f.status) + '</td>' +
            '<td class="num">' + f.sampleCount + ' 份<div class="muted">' + f.visibleLayerTotal + '可见 / ' + f.hiddenLayerTotal + '隐藏</div></td>' +
            '<td>' + fb + '</td>' +
            '<td>' + widthRiskBadge(f.widthChangeRisk) + '<div style="margin-top:3px">' + esc(f.widthChangeNotice) + '</div></td>' +
            '<td class="mono muted" style="font-size:11px">' + esc(f.samplePaths.map(function (p) { return p.replace('服装类目/', ''); }).join(', ')) + '</td>' +
            '</tr>';
        }).join('');

        document.getElementById('global-font-table').innerHTML =
          '<thead><tr><th>PostScript 字体 / 识别名</th><th>版权状态</th><th class="num">覆盖样本 / 层数</th><th>推荐开源替代</th><th>字宽定性提醒</th><th>涉及黄金样本</th></tr></thead>' +
          '<tbody>' + (rows || '<tr><td colspan="6" class="empty-state">无匹配字体</td></tr>') + '</tbody>';
      }

      function renderAllInspector() {
        const res = results[selectedIndex];
        renderSummaryTable();
        renderSamplePills();
        renderSampleHeader(res);
        renderMinimap(res);
        renderTabs(res);
        renderTabContent(res);
      }

      document.getElementById('global-font-search').addEventListener('input', function (e) {
        globalFontSearch = e.target.value;
        renderGlobalFonts();
      });
      document.getElementById('global-font-status').addEventListener('change', function (e) {
        globalFontStatus = e.target.value;
        renderGlobalFonts();
      });

      renderMetaAndKpis();
      renderAllInspector();
      renderGlobalFonts();
    })();
  </script>
</body>
</html>
`;
}
//# sourceMappingURL=html-report.js.map