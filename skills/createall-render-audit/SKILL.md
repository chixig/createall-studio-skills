---
name: createall-render-audit
description: CreateAll Studio P03 任意本地 PSD 渲染还原验收。开发联动与独立包双运行态，按做法 2 做独立图槽真分层，对照原稿实时改字、隐藏图层、试换本地图、检查切图线，一键导出整改单 .md。支持 macOS / Windows / Linux 的本机 Chrome 或 Edge，零密钥。
---

# CreateAll 渲染还原验收

**先看效果**，直接双击 [examples/smoke-review.html](examples/smoke-review.html)。这是用合成随行杯 PSD 生成的离线验收页，可切换 750 和 790、改字、隐藏图槽和导出整改单。看示例无需命令或 Node.js。若生成时跳过切图，切图线和第 4 问不可用。

验收自己的 PSD 时，在本 Skill 根目录运行以下命令，输入和输出使用用户指定的本地路径。需要 Node.js 20 以上和本机 Chrome 或 Edge，无需安装依赖、下载浏览器或配置 API Key。

```text
node scripts/run-render-audit.mjs doctor
node scripts/run-render-audit.mjs render --psd "设计稿.psd" --out "../render-out" --widths 750,790 --embed-images
node scripts/run-render-audit.mjs drift-check --format md
```

1. 首次运行用 `doctor` 确认 Node.js 20 以上、引擎、中文路径、PNG 往返和浏览器路径。找不到浏览器时用 `--chrome-path` 指向本机可执行文件。
2. 用 `render` 生成 `render-review.html` 和 `manifest.json`。默认以 PSD 合成图作参照，可通过 `--preview "原稿.jpg"` 替换。`--embed-images` 方便单独传 HTML。客户素材、报告和整改单只放在获准的目录，外发前另行确认。
3. 按 [验收步骤](README.md) 逐宽度比对原稿。改字或隐藏后查残影，单独隐藏、试换图槽并检查装饰，记录保护屏和切图线情况。汇报每个宽度的槽位数、退回原合成图的屏号、切图状态与页面路径。
4. 收到 `createall-render-sync-ticket.md` 后按 [10 个错题预设](references/system-sync-map.md) 定位，运行 `drift-check --format json` 获取逐字段差异。修复上游或发布包需在另行授权范围内进行。

## 运行模式与判断边界

- `DEV_LINKED` 依次检查 `--repo`、`CREATEALL_REPO`、相对 Skill 的 `../../createall-studio`，使用主仓两个包的已编译入口和各自规则。未指定 `--repo` 时，显式空环境变量强制 `STANDALONE_BUNDLE`。没有可用主仓时用随包 `vendor/`，独立核对仅覆盖包内版本、入口和规则。
- `READY` 表示已生成报告。保护屏保留整屏原图，无法单独编辑。字体替代、局部合成和排版仍需肉眼确认。`doctor` 只探测浏览器路径，`--skip-slice` 留下 `SKIPPED` 和空测量值，均不能证明切图通过。
- PSB 等特殊格式如实返回 `SPECIAL_FORMAT`、原因和拦截页（退出码 2）。解析、预览或浏览器失败时报告错误（退出码 1），不把旧报告当作本次结果。网页试改仅供验收，不回写 PSD。

## 内部测试与公开包

只有获授权的维护者在**源 Skill** 根目录执行 `node scripts/pack-internal-review.mjs`，从已有 P03 报告生成内部 9 样本包。完整解压后双击 `golden-review/index.html`。**内测包含真实预览图，仅供内部私发，严禁提交到公开仓或上传公网网盘。** 公开包只附合成示例，不带打包脚本和真实报告。参数见 [打包说明](README.md#维护者打包)。
