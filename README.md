# CreateAll Studio Skills（智创万象 · 技能集合仓库）

本仓库统一托管 **CreateAll Studio（智创万象）** 项目过程中产出的全部可复用 Skill 及其版本更新。测试人员与合作成员直接从本仓库拉取即可跨电脑（macOS / Windows / Linux）开箱使用，无需反复打包转发压缩包。

---

## 一、已收录 Skill 清单

| Skill 名称 | 路径 | 当前版本 | 作用说明 | 环境依赖 |
|---|---|---|---|---|
| **`createall-psd-audit`** | `skills/createall-psd-audit/` | `v1.3.0` | 服装详情页 PSD 三桶拆解、字体版权检测、桶 C 5 类终态视觉扫雷（区分可换图槽 / 固定保留含品牌介绍与通用栏目 / 动态数据重建 / 必清删换）、无遮挡真图叠加 HTML 验收台与一键错题整改单导出 | 仅需 Node.js >= 20（零密钥即可跑模式 A 宿主视觉验收） |

> 后续项目推进中新增的 Skill（如 P03 声明式详情页渲染验收、P04 商品链接与卖点提炼等）也将统一收录在 `skills/` 目录下，拉取一次即可获得全套最新版。

---

## 二、30 秒拉取与安装（macOS / Windows / Linux）

### 方式 1：Git 克隆并一键拉取更新（推荐，后续 `git pull` 秒更新）

```bash
git clone https://github.com/chixig/createall-studio-skills.git
```

将 `skills/createall-psd-audit` 复制或软链接到你的 AI 宿主 skills 目录：
- **Codex**：`~/.codex/skills/createall-psd-audit`（Windows：`%USERPROFILE%\.codex\skills\createall-psd-audit`）
- **Antigravity**：`~/.gemini/config/skills/createall-psd-audit`
- **Claude Code / Cursor / WorkBuddy 等通用宿主**：`~/.agents/skills/createall-psd-audit`

以后有新规则或新 Skill 更新，只需在仓库目录执行：
```bash
git pull
```

### 方式 2：首次使用 10 秒自检

进入 `skills/createall-psd-audit` 运行：
```bash
node scripts/run-audit.mjs doctor
node scripts/run-audit.mjs prepare --psd examples/smoke-test.psd --out ./smoke-out --embed-images
```
浏览器打开 `./smoke-out/visual-review.html` 即可体验完整验收页（详细操作见 `skills/createall-psd-audit/README.md`）。

---

## 三、维护者如何同步主系统更新（从 `createall-studio` 一键同步）

本仓库中所有带内嵌引擎的 Skill 均由 `createall-studio` 主仓单源构建（含自动隐私脱敏门禁：严禁 `.env`、API Key、个人路径或客户素材入库）：

```bash
node scripts/sync-skills.mjs
git status
git add -A && git commit -m "chore(skills): sync latest createall-psd-audit" && git push
```
