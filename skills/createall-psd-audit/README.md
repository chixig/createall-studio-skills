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

## 四、5 分钟肉眼验收 4 问（只看干净彩色框，无标签遮挡原图）

打开 `visual-review.html`，画布上只叠加纯净彩色外框（点击任意框在右侧看详情），右侧默认就是「**4 问验收**」清单，逐项点「通过 / 有问题」即可：

1. **蓝框（可改活字）**：主标题、卖点大字是否基本都被蓝框套住？无大片活字遗漏？（框紧贴笔画 1–2px 属正常）
2. **绿框（可换图槽）& 青框（固定保留）**：绿框模特图是否干净无旧促销？青框里的**品牌介绍、通用栏目标题（如“细节展示”）、纯装饰、通用测量线稿**是否确实适合固定保留、没混入旧促销价或旧款号质检报告？
3. **橙框（数据重建）& 红框（必清删换）**：旧面料指数表/尺码表是否标橙、旧促销/旧品牌质检报告是否标红？没有把衣服自身印花或品牌介绍误杀成红框？
4. **字体版权页签**：切到「字体版权」页签，看看商用字体清单有没有漏报或大片“未映射”。

---

## 五、发现问题怎么一键反馈？

1. 在左侧图上**点一下拆错或判错的彩色方框**；
2. 右侧直接点对应的**一键错题按钮**（如「高危漏雷」「纯图槽被误杀」「活字漏拆或框偏」），有空可以顺手补一句大白话；
3. 抽检完毕后，点击网页右上角黑色按钮 **「导出验收/整改单 (.md)」**，把下载的 `createall-system-sync-ticket.md`（以及可选的带 `--embed-images` 的单个 `visual-review.html`）发回给开发者即可。

> 开发者收到这份 `.md` 整改单后，里面的图层 ID、精确坐标和错题标签可以直接对应回 CreateAll Studio 主系统源码进行修复与回归验证。
