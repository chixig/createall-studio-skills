# CreateAll PSD 模板验收测试指南（外发独立版）

这份测试包用来验证 **CreateAll Studio 的 PSD 详情页拆解与排雷引擎（P02）**：把任意一张电商详情页 `.psd` 放进来，看看系统能不能准确拆出**可改活字**、区分**干净可换图槽 vs 藏旧字/旧质检报告雷区**，并揪出**商用版权字体**。

- **兼容系统**：macOS / Windows / Linux
- **唯一前置**：电脑已安装 **Node.js >= 20**（终端输入 `node -v` 确认；无需安装 pnpm、无需拉代码仓、**无需任何 API Key**）

---

## 一、30 秒安装到你的 AI 宿主 Agent

把收到的压缩包解压，得到整个 `createall-psd-audit` 文件夹，复制到你常用宿主的 skills 目录即可：

- **Codex**：`~/.codex/skills/createall-psd-audit`（Windows：`%USERPROFILE%\.codex\skills\createall-psd-audit`）
- **Antigravity**：`~/.gemini/config/skills/createall-psd-audit`
- **Claude Code / Cursor / WorkBuddy 等通用宿主**：`~/.agents/skills/createall-psd-audit` 或项目内 `.claude/skills/createall-psd-audit`

---

## 二、先跑 10 秒自检（确认环境没问题）

在终端（Mac 终端 / Windows PowerShell）进入解压后的 `createall-psd-audit` 目录，运行：

```bash
node scripts/run-audit.mjs doctor
```

看到 `CreateAll PSD Audit 环境自检 (PASS)` 即就绪。

再顺手拿包里自带的脱敏小样跑一遍（不需要找自己的 PSD）：

```bash
node scripts/run-audit.mjs prepare --psd examples/smoke-test.psd --out ./smoke-out --embed-images
```

双击打开 `./smoke-out/visual-review.html`，能看到蓝框活字、桶 C 切片与商用字体提醒，说明整套环境 100% 正常。

---

## 三、用你自己的真实 PSD 开始验收（推荐直接交给 AI 宿主跑）

在你的 Codex / Claude Code / Antigravity 对话里，直接发下面这句话（替换成你电脑上真实 `.psd` 的路径）：

> 请使用 `createall-psd-audit`（模式 A），拆解 `/这里填你的真实详情页.psd`，输出到 `./psd-test-01`。请用你自己的视觉能力逐张查看 `slices/` 里的桶 C 切片，按规则写出 `host-vision-verdicts.json` 并生成带 `--embed-images` 的单文件验收页 `visual-review.html`。

等待 1–2 分钟，浏览器直接双击打开 `./psd-test-01/visual-review.html` 即可开始肉眼验收。

---

## 四、5 分钟肉眼验收 4 问（v2.1 业务语义工作台 · 无标签遮挡原图）

打开 `visual-review.html`，顶部直接按 **P02 v2.4 业务语义** 筛选（默认开启模块切线、可编辑文字/图片/动态、建议移除；背景底图默认关闭且始终在最底层；圆形图槽直接显示圆形外框并标徽章；点击重叠位置时右侧顶部会出现「此处重叠对象」切换器），右侧包含「**模块大纲 / 对象详情 / 4问验收 / 死图切片**」4 个页签；在待确认项的琥珀卡片内可直接点「**✓ 确认当前判定无误**」（与错题分开导出）：

1. **模块切分（黑虚线 + 左侧编号签）**：主视觉、面料与工艺、模特上身、细节等真实板块是否拆开，没有大段塌成同一模块？
2. **可编辑完整度（蓝=文字 / 绿=图片 / 橙=动态）**：标题卖点、模特/商品实拍图槽、参数/尺码动态表是否都在可编辑分类下，且没有混入全宽底色底板？
3. **固定背景与建议移除（灰=固定 / 红=建议移除）**：底色底纹是否归入固定·背景底图且不挡前景点击？模特实拍图即使角落压了旧色名，是否仍归**可编辑·图片（含旧角标提醒）**而非建议移除？
4. **视觉扫雷与字体版权**：旧促销/旧证书/占位脏字是否揪出？商用字体是否列明？

---

## 五、发现问题怎么一键反馈？

1. 在左侧图上**点一下拆错或判错的彩色方框**；
2. 右侧直接点对应的**一键错题按钮**（如「高危漏雷」「纯图槽被误杀」「活字漏拆或框偏」），有空可以顺手补一句大白话；
3. 抽检完毕后，点击网页右上角黑色按钮 **「导出验收/整改单 (.md)」**，把下载的 `createall-system-sync-ticket.md`（以及可选的带 `--embed-images` 的单个 `visual-review.html`）发回给开发者即可。

> 开发者收到这份 `.md` 整改单后，里面的图层 ID、精确坐标和错题标签可以直接对应回 CreateAll Studio 主系统源码进行修复与回归验证。
