export const reportStyle = `
*{box-sizing:border-box}
:root{font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#202934;--edge:#dce1e7;--dim:#687382;--accent:#2155bd;--paper:#fff}
body{margin:0;background:#eff1f4;display:grid;grid-template-rows:60px minmax(0,1fr);height:100vh;overflow:hidden}
[hidden]{display:none!important}
button,select,input,textarea{font:inherit;color:inherit}
button,select,input[type=text],textarea{border:1px solid var(--edge);border-radius:7px;background:white;padding:6px 10px}
button,select{cursor:pointer;white-space:nowrap}
button:hover:not(:disabled),select:hover{background:#f5f7fb;border-color:#b8c2d1}
button:disabled,fieldset:disabled{opacity:.44;cursor:default}
button:focus-visible,select:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid #7ba7ef;outline-offset:2px}
input[type=radio]{margin:0 5px 0 0;accent-color:var(--accent);vertical-align:-1px}
button.primary{background:var(--accent);border-color:var(--accent);color:white;font-weight:550}
button.primary:hover:not(:disabled){background:#1848a6;border-color:#1848a6}
.toolbar,.segmented,#toggles,.row,dialog header,.actions,aside nav{display:flex;align-items:center}
.toolbar{gap:16px;white-space:nowrap;background:#fff;border-bottom:1px solid var(--edge);padding:0 18px;overflow-x:auto;overflow-y:hidden}
.toolbar>*{flex:none}
.toolbar #sample,.filename{flex:1 1 26em;min-width:110px;max-width:410px;overflow:hidden;text-overflow:ellipsis}
.filename{font-size:14px}
.segmented{padding:3px;background:#edf0f4;border-radius:8px;gap:2px}
.segmented button{background:transparent;border:0;padding:4px 12px;color:#596575;border-radius:5px}
.segmented [aria-pressed=true]{background:white;color:#162840;box-shadow:0 1px 3px #20356020;font-weight:600}
#toggles{gap:6px}
#toggles button{display:flex;align-items:center;gap:6px;padding:5px 9px}
#toggles i{display:block;width:12px;height:11px;border:1px solid var(--ink);border-radius:2px}
[data-toggle=text]{--ink:#2372ec}[data-toggle=image]{--ink:#079463}[data-toggle=decoration]{--ink:#8646cf}[data-toggle=cuts]{--ink:#d53945}
#toggles [data-toggle=decoration] i{border-style:dashed}
#toggles [data-toggle=cuts] i{height:0;border:0;border-top:1px dashed var(--ink)}
#toggles [aria-pressed=true]{border-color:var(--ink);color:var(--ink);background:color-mix(in srgb,var(--ink) 6%,white)}
#exportTop{margin-left:auto;position:relative}
#badge{position:absolute;right:-7px;top:-9px;font-size:11px;line-height:18px;min-width:22px;padding:0 5px;border:2px solid white;background:#dc3446;color:white;border-radius:14px}
main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr)) 350px;min-height:0}
.lane,aside{display:grid;min-width:0;min-height:0;grid-template-rows:44px minmax(0,1fr)}
.lane{border-right:1px solid var(--edge)}
h2,h3{margin:0;font-weight:600}
.lane h2{display:flex;align-items:center;font-size:13px;padding:0 16px;color:#465365;background:#fafbfd;border-bottom:1px solid var(--edge)}
.lane h2:before{content:"";display:inline-block;background:#94a0af;border-radius:50%;width:6px;height:6px;margin-right:8px}
.lane+.lane h2:before{background:#24825d}
.viewport{min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding:12px 0;overflow-anchor:none}
.frame{margin:0 auto;background:white;position:relative;overflow:clip;box-shadow:0 1px 5px #2639521a}
#original{width:100%;height:100%;display:block}
#liveStage{position:absolute;top:0;left:0;transform-origin:0 0;font:normal 16px/normal sans-serif;color:#000}
#liveStage [data-slot-kind]{cursor:pointer}
.show-text .text-node{outline:1px solid #2372ec;outline-offset:-1px}
.show-image .layer-image-slot{outline:1px solid #079463;outline-offset:-1px}
.show-decoration .layer-decoration{outline:1px dashed #8646cf;outline-offset:-1px}
#liveStage .selected{outline:2px solid #176cee;outline-offset:-2px}
#liveStage .is-off{visibility:hidden}
.is-placeholder{background:repeating-conic-gradient(#639e9073 0 25%,#e4f3f2b3 0 50%) 0 0/28px 28px}
.is-placeholder img{visibility:hidden}
.is-placeholder:after{content:attr(data-dimension);position:absolute;inset:0;display:grid;place-content:center;color:#123b35;font:600 18px/1 sans-serif;overflow:hidden}
#lines{display:none;pointer-events:none;position:absolute;inset:0;z-index:1}
.show-cuts #lines{display:block}
.cut-line{position:absolute;left:0;right:0;border-top:1px dashed #e43443;pointer-events:none}
.notice,#blocked{margin:20% auto;text-align:center;color:var(--dim)}
#blocked{background:#fff;border:1px solid var(--edge);padding:22px 15px;width:min(86%,360px);border-radius:12px}
#blocked strong{letter-spacing:.06em;color:#344357}#blocked p{margin:6px 0 0}
aside{background:var(--paper)}
aside nav{border-bottom:1px solid var(--edge);padding:0 18px;gap:26px}
aside nav button{height:100%;border-radius:0;border:0;border-bottom:2px solid transparent;color:var(--dim);padding:0 4px;background:transparent;font-size:14px}
aside nav [aria-selected=true]{color:var(--accent);border-bottom-color:var(--accent);font-weight:600}
[role=tabpanel]{overflow-y:auto;min-height:0;padding:18px;overscroll-behavior:contain}
#hint{margin:0;color:#5e6877}
dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:14px 0}
dt,small{color:var(--dim)}dd{margin:0;overflow-wrap:anywhere}
#counts{border-top:1px solid #edf0f4;padding-top:14px;font-variant-numeric:tabular-nums}
#counts dd{text-align:right;font-weight:600}
.row,dialog header{justify-content:space-between}
.row strong,dialog strong{font-size:15px}
button.plain{border:0;color:var(--dim);padding:3px 6px}
#layerPicker{width:100%;margin-top:12px;text-overflow:ellipsis}
input[type=text],textarea{display:block;width:100%;resize:vertical;margin-top:6px;line-height:1.55;background:#fcfdff}
.actions{gap:8px;flex-wrap:wrap;margin-top:10px}
.actions button{flex:1}
#imageTools button{flex-basis:45%}
#mark{border-top:1px solid var(--edge);margin-top:18px;padding-top:16px}
h3{font-size:14px;margin-bottom:10px}
#presets{display:flex;flex-wrap:wrap;gap:6px}
#presets button{font-size:12px;padding:5px 8px;color:#475669}
#presets button[aria-pressed=true]{color:#fff;border-color:#c92a38;background:#c92a38;font-weight:550}
#placeholder[aria-pressed=true]{color:#194da9;border-color:#6591de;background:#eff5ff}
.mark-tip{font-size:12px;color:var(--dim)}
.ticket-head{margin:20px 0 12px}.ticket-head h3{margin:0}
#exportFeedback{display:block;margin-top:8px;color:#286452;font-size:12px}
#issues .issue-note{display:block;margin-top:2px;color:#475669;font-size:12px}
#note{margin-top:12px}#feedback{display:block;margin-top:8px;color:#286452}
#protection{background:#f7f8fa;padding:12px;border-radius:8px}#fileError{color:#ac2636}
#ticket h3{margin:20px 0 12px}
fieldset{border:0;border-bottom:1px solid #eef1f4;padding:0 0 12px;margin:0 0 12px}legend{padding:0 0 6px}
fieldset label{display:inline-block;margin-right:18px;cursor:pointer}
#issues{color:var(--dim)}
#issues button{width:100%;margin-bottom:6px;text-align:left;white-space:normal;overflow-wrap:anywhere;color:#303b48}
#issues small{display:block}
#exportBottom{width:100%;margin-top:16px}
dialog{border:0;border-radius:14px;width:min(980px,92vw);max-height:85vh;padding:0 24px 24px;color:inherit}
dialog::backdrop{background:#18253666}dialog header{background:#fff;position:sticky;top:0;padding:16px 0;border-bottom:1px solid var(--edge)}
dialog h3{margin-top:20px}dialog figure{margin:0 0 12px}dialog figcaption{margin-bottom:6px;color:var(--dim)}
dialog img{display:block;width:100%;height:auto;border:1px solid var(--edge)}
.demo-pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media(max-width:1260px){.toolbar{gap:8px;padding:0 12px}.toolbar button,#toggles button{font-size:12px;padding:5px 7px}#toggles{gap:4px}main{grid-template-columns:repeat(2,minmax(0,1fr)) 340px}}
@media(max-width:920px){body{overflow-x:auto}main,.toolbar{min-width:920px}}
`;
//# sourceMappingURL=report-style.js.map