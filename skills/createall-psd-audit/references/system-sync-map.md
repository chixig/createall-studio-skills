# Skill ↔ CreateAll Studio 系统双向联动映射表

本 Skill（`createall-psd-audit`）不是独立分支，而是 **`createall-studio` 的外挂验收薄壳、跨电脑测试打包器与规则沉淀入口**。

## 一、物理单源真相（零拷贝、零漂移）

1. **统一规则真相源目录**：`packages/template-parser/rules/`
   - `bucket-rules.json`（分桶阈值、图层名识别词表、失真特效键表）
   - `font-rules.json`（4 套免费开源字白名单 + 商用字开源替代映射）
   - `fake-text-keywords.json`（死图假字高危词典：旧促销/价格/尺码成分/水洗标）
   - `vision-audit-policy.json`（桶 C 视觉分流 4 类业务角色、衣服印花防误杀、0–1000 归一化坐标、`maxTokens: 8192` — **由 `agent-harness` 与本 Skill 物理共用同一份文件**）
2. **外发独立包自动同源打包**：执行 `node scripts/pack-standalone.mjs` 时，自动将 `packages/template-parser/dist/`、`packages/template-parser/rules/*.json` 与纯 JS 依赖（`ag-psd` / `base64-js` / `pako`）打入独立脱敏 zip。
3. **强制沉淀纪律（见仓内 `AGENTS.md`）**：每次测试或验收纠偏，必须将人类经验写入对应 `rules/*.json` + 补 1 条永久回归单测 + 跑通测试与 `drift-check`。

## 二、验收错题 → 沉淀到 `rules/` 对照表

| 验收中发现的问题 / 整改单标签 | 正式沉淀目标文件 | 改完后的回归闭环 |
|---|---|---|
| **`LIVE_TEXT_OR_BBOX_ISSUE`**（分桶阈值、图层名识别词表、特效分级） | `packages/template-parser/rules/bucket-rules.json`（底层算法变更才改 `psd-analyzer.ts`） | 补单测 → `pnpm --filter @createall-studio/template-parser build && test` |
| **`FONT_OR_LOSS_ISSUE`**（新商用字体漏映射、替代建议调整） | `packages/template-parser/rules/font-rules.json` | 补单测 → `template-parser build && test` |
| **死图假字高危关键词漏判/误判**（旧促销/价格/尺码/质检词） | `packages/template-parser/rules/fake-text-keywords.json` | 补单测 → `template-parser build && test` |
| **`FALSE_POSITIVE_SLOT` / `MISSED_BAKED_TEXT_LANDMINE`**（视觉分流、衣服印花排除、归一化坐标、`maxTokens`） | `packages/template-parser/rules/vision-audit-policy.json` | 补单测 → `template-parser build && agent-harness test` → `drift-check` 确认 0 漂移 |
| **桶 C 切片裁剪底层像素解码** | `packages/template-parser/rules/vision-audit-policy.json` + `packages/agent-harness/src/psd-pixel-cropper.ts` | 跑 `agent-harness test` + `drift-check` |
| **视觉模型路由切换与单价表** | `.env.local` + `packages/model-gateway/src/pricing.ts` | 跑 `model-gateway build && test` + `drift-check` |
