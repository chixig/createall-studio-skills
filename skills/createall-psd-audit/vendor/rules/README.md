# CreateAll Studio · P02 PSD 解析规则库（`rules/`）

本目录是 CreateAll Studio PSD 模板模块切分、业务终态三分类、字体合规、死图假字告警与视觉扫雷的**唯一运行时规则真相源**。所有配置文件均由程序在运行时直接读取加载生效，并参与组合 SHA-256 指纹 `RULES_BUNDLE_SHA256` 校验。

- **人类可读完整手册**：[DOCS/P02-业务语义解析规则手册.md](../../../DOCS/P02-业务语义解析规则手册.md)

## 一、6 份规则文件分工

| 文件 | 版本 | 作用 | 运行时消费者 |
| :--- | :-: | :--- | :--- |
| `module-rules.json` | `2.4.0` | 19 种标准业务职责（`M01–M19`）、共享底图、尺码边界、标准分组置信度、结构聚类、重复标题与 DAG 切分参数、跨品类隔离 `X` | `packages/template-parser/src/module-segmenter.ts` |
| `semantic-taxonomy-rules.json` | `2.4.0` | 41 个业务二级子类（`E01–E18 / F01–F10 / D01–D13`）、双场景默认表、照片几何与形状、局部组件、档案文字保护、占位文案与全同尺码值检测、6 类待确认触发器、内部预处理与视觉映射 | `semantic-classifier.ts`、`raster-geometry.ts`、`psd-analyzer.ts`、`module-segmenter.ts` |
| `bucket-rules.json` | `1.0.0` | 底层技术分层（桶 A/B/C）面积阈值、图层名识别词表、复杂失真特效键表、旧分带带高 | `packages/template-parser/src/psd-analyzer.ts` |
| `font-rules.json` | `1.0.0` | 4 套受控免费开源字体精确白名单 + 商用字体版权与开源替代规则表 | `packages/template-parser/src/font-policy.ts` |
| `fake-text-keywords.json` | `1.0.0` | 桶 C 死图假字高危词典（旧促销、价格符号、尺码/面料成分、水洗标/款号） | `packages/template-parser/src/ocr-sweep.ts` |
| `vision-audit-policy.json` | `1.4.0` | 桶 C 视觉分流 5 类业务角色 / 6 项动作、衣服印花防误杀、0–1000 归一化坐标、切片尺寸与 `maxTokens` 预算 | `packages/agent-harness/src/p02-template-inspector.ts` + `createall-psd-audit` Skill |

## 二、人工测试纠偏 → 沉淀到 `rules/` 标准 4 步闭环

1. **落位修改对应 JSON**（并同步更新 `updatedAt` 与 [P02-业务语义解析规则手册.md](../../../DOCS/P02-业务语义解析规则手册.md)）。
2. **强制补写 1 条防复发回归单测**：在 `packages/template-parser/src/test/semantic-parser.test.ts` 或 `template-parser.test.ts` 补用例锁死纠偏经验。
3. **验证编译与全绿测试**：
   ```bash
   pnpm --filter @createall-studio/template-parser typecheck && \
   pnpm --filter @createall-studio/template-parser build && \
   pnpm --filter @createall-studio/template-parser test
   ```
4. **核验 Skill 零漂移**：运行 `createall-psd-audit` 的 `drift-check` 确认 `0 漂移`；如需同步公开 Skill 仓，须经用户确认后再执行推送。
