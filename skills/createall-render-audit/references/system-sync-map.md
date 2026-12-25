# 渲染整改单如何定位到源码

接收 `createall-render-sync-ticket.md` 后，先按 `sampleSlug → width → screenIndex` 找到对应宽度和屏，再结合 `slotKind / layerId / layerPath / renderMode` 复现。`bbox` 为标记时相对本屏的布局像素，网页缩放不参与计算。保护屏可没有独立图层 ID。用同次运行的 `manifest.json` 查看 `audits[].screens`、`fallbackReasons`、`qa` 与 `slices`，注意文件中可能带本地路径。

下表中 `R` 为 `packages/template-renderer/`，`P` 为 `packages/template-parser/`。标签与 `R/src/html-report.ts` 的 `presets` 顺序一致，整改单字段由 `R/src/report-client.ts` 的 `exportTicket` 生成。规则列列出排查入口，部分错误由代码决定，不能通过改阈值解决。

| # | presetLabel 原文 | 先查渲染端 | 对应规则和上游分流 |
|---|---|---|---|
| 1 | 活字重影/漏抠原字 | `R/src/psd-raster-extractor.ts` 的 `matchesText / cleanBand`，核对排除文字层和绘制次序。再查 `R/src/html-builder.ts` 的 DOM 叠字 | 对照 `R/rules/render_policy.json` 的 `degradation`。若旧字已烤进原图，用 `createall-psd-audit` 查桶 C、`P/src/ocr-sweep.ts`、`P/rules/fake-text-keywords.json` 与 `P/rules/vision-audit-policy.json` |
| 2 | 文字位置/换行/字号跑偏 | `R/src/psd-adapter.ts` 的 `textLayouts`、`R/src/ir-compiler.ts` 的多宽缩放、`R/src/browser-prepare.ts` 的撑高与重叠测量 | `R/rules/render_policy.json` 的 `layout / autoQa`。若原始 bbox、字号或变换已错，用 `createall-psd-audit` 对照 `P/src/psd-analyzer.ts` 与 `P/rules/bucket-rules.json` |
| 3 | 字体粗细/颜色偏差 | `R/src/ir-compiler.ts` 的 `fontPreview`、`R/src/psd-adapter.ts` 的文字分段、`R/src/html-builder.ts` 的字重、填色和透明度 | `R/rules/font_fallback_map.json`、`R/rules/render_policy.json` 的 `layout.textHex`。字体识别或原色错误查 `P/src/font-policy.ts`、`P/src/psd-analyzer.ts`、`P/rules/font-rules.json`，用 `createall-psd-audit` 复核字体清单 |
| 4 | 图片未拆成独立图槽 | `R/src/psd-raster-extractor.ts` 的 `isCanvasBackground / cleanBand / classify`、`R/src/psd-adapter.ts` 的 `layerCatalog` 与保护原因 | `R/rules/render_policy.json` 的 `degradation`。若 P02 丢图层、背景或剪切关系错，查 `createall-psd-audit`、`P/src/psd-analyzer.ts` 和 `P/rules/bucket-rules.json` |
| 5 | 图槽与装饰分类反了 | `R/src/psd-raster-extractor.ts` 的 `classify`，按剪切组、智能对象、候选图槽、矢量与栅格尺寸依次核对 | 栅格兜底尺寸在 `classify` 内。上游 `isImageSlotCandidate / renderRole` 查 `P/src/psd-analyzer.ts` 和 `P/rules/bucket-rules.json`。若争议是图片业务含义，再用 `createall-psd-audit` 与 `P/rules/vision-audit-policy.json` |
| 6 | 图槽边界/裁切异常 | `R/src/psd-raster-extractor.ts` 的 `paintBounds / maskSampler / paintLayerAt`、`R/src/psd-adapter.ts` 的 `boundaries`、`R/src/report-client.ts` 的 `applyTrial` | `R/rules/render_policy.json` 的分屏高度、留白与扫描范围。仅试换时注意 `cover` 会裁切。PSD 本身边界错查 `P/src/psd-analyzer.ts` 的剪切几何、`P/rules/bucket-rules.json` |
| 7 | 本该可改字却锁成死图 | `R/src/psd-adapter.ts` 的 `complex` 和保护判定、`R/src/psd-raster-extractor.ts` 的 `protect`，分清预先保护和解码回退 | `R/rules/render_policy.json` 的 `degradation.complexTextProtectedMinCount / complexTextRotationThresholdDeg` 等。桶 A 漏拆或特效误判用 `createall-psd-audit` 查 `P/src/psd-analyzer.ts` 与 `P/rules/bucket-rules.json` |
| 8 | 本该保护却还原崩了 | `R/src/psd-adapter.ts` 的各屏复杂度、`R/src/psd-raster-extractor.ts` 的 `riskOf / cleanBand`，比对原合成图与混合模式、遮罩、调整层 | `R/rules/render_policy.json` 的 `degradation` 各保护门槛。风险统计或覆盖率异常查 `P/src/psd-analyzer.ts`、`P/src/channel-integrity.ts` 与 `P/rules/bucket-rules.json` |
| 9 | 切图线切到文字/表格 | `R/src/browser-prepare.ts` 的禁切区、`R/src/components/size-table.ts` 的行标记、`R/src/smart-knife.ts`、`R/src/cdp-chrome.ts` 与 `R/src/cli/audit.ts`。仅显示偏移查 `R/src/report-client.ts` 的 `layout` | `R/rules/slice_rules.json` 的 `smart_knife_defaults / platforms.PDD.detail_slice`、`R/rules/render_policy.json` 的 `compression`。检查原稿测量时的 `qa.noCutZones` 与 `slices[].yEnd`，跳过测量时先复测 |
| 10 | 其他问题 | 按备注分流。单文件预览或嵌图查 `R/src/single-psd-audit.ts` 和 `R/src/psd-render-audit.ts`，标记与导出查 `R/src/html-report.ts`、`R/src/report-client.ts`，浏览器查 `R/src/cdp-transport.ts` | 通用规则见 `R/rules/render_policy.json`。洗标组件另查 `R/src/components/washcare-gb8685.ts` 与 `R/rules/washcare_gb8685_map.json`。PSB 拦截从 `P/src/header.ts` 核对，交互缺陷和格式限制没有对应的阈值开关 |

## 复验

用同一脱敏样本、宽度及预览来源复现，在对应包的 `src/test/` 补回归。已确认的规则调整交由主仓维护者修改对应 JSON 并重建。同步 Skill 镜像后用 `drift-check --format json` 核对，再跑独立包、自检和原问题复测。独立包内的 `vendor/` 是发布快照，别把这里的临时改动当作上游修复。
