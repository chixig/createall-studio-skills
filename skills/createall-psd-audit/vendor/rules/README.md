# CreateAll Studio · P02 PSD 解析规则库（`rules/`）

本目录是 CreateAll Studio PSD 模板解析、字体合规、死图假字告警与视觉扫雷的**唯一可读规则真相源**。所有配置文件均由程序在运行时直接读取加载生效，而非仅作说明文档。

## 一、4 份规则文件分工

| 文件 | 作用 | 运行时消费者 |
|---|---|---|
| `bucket-rules.json` | 桶 A/B/C 分桶面积阈值、图层名识别词表、复杂失真特效键表、分屏带高 | `packages/template-parser/src/psd-analyzer.ts` |
| `font-rules.json` | 4 套受控免费开源字体精确白名单 + 商用字体版权与开源替代规则表 | `packages/template-parser/src/font-policy.ts` |
| `fake-text-keywords.json` | 桶 C 死图假字高危词典（旧促销、价格符号、尺码/面料成分、水洗标/款号） | `packages/template-parser/src/ocr-sweep.ts` |
| `vision-audit-policy.json` | 桶 C 视觉分流 4 类业务角色、衣服印花排除约束、0–1000 归一化坐标、切片尺寸与 `maxTokens` 预算 | `packages/agent-harness/src/p02-template-inspector.ts` + `createall-psd-audit` Skill + 外发测试包 |

## 二、人工测试纠偏 → 沉淀到 `rules/` 标准流程（必守）

每当人工肉眼验收（或外部测试员导出 `createall-system-sync-ticket.md`）发现拆解或扫雷需要调整时，**严禁只在对话中口头提醒或零散硬编码进业务代码**，必须按 4 步闭环沉淀：

1. **落位修改对应 JSON**：
   - 新商用字体 / 替换提醒 → 更新 `font-rules.json`
   - 新漏网旧促销 / 质检 / 尺码关键词 → 更新 `fake-text-keywords.json`
   - 分桶阈值 / 图层名启发式规则 → 更新 `bucket-rules.json`
   - 视觉误杀（如新服饰部位印花）或漏雷指令 / 模型参数 → 更新 `vision-audit-policy.json`
2. **强制补写 1 条防复发回归单测**：在 `packages/template-parser/src/test/template-parser.test.ts` 或 `packages/agent-harness/src/test/agent-harness.test.ts` 补 1 条验证用例，锁死本次纠偏经验。
3. **验证构建与全绿测试**：
   ```bash
   pnpm --filter @createall-studio/template-parser typecheck && pnpm --filter @createall-studio/template-parser test
   pnpm --filter @createall-studio/agent-harness typecheck && pnpm --filter @createall-studio/agent-harness test
   ```
4. **同步验收 Skill 与外发包**：执行 `drift-check` 确认 0 漂移；如需发给外部测试员，重跑 `pack-standalone.mjs` 产出最新版独立测试包。
