# CreateAll Studio Skills（智创万象 · 技能集合仓库）

设计师、合伙人和测试员可直接使用已打包的 Skill。先用 P02 看 PSD 拆得对不对，再用 P03 对照原稿检查文字、图片和切图。两项也能单独运行。

## 一、已收录 Skill 清单

| Skill 名称 | 路径 | 当前版本 | 作用说明 | 环境依赖 |
|---|---|---|---|---|
| **`createall-psd-audit`** | `skills/createall-psd-audit/` | `v1.3.0` | P02 服装详情页 PSD 三桶拆解、字体版权检测、桶 C 视觉扫雷，区分可换图槽、固定保留、动态重建和必清删换，导出错题整改单 | Node.js >= 20，模式 A 可用宿主视觉能力，零 API Key |
| **`createall-render-audit`** | `skills/createall-render-audit/` | `v1.0.0` | P03 本地 PSD 多宽渲染还原验收，独立图槽真分层、实时改字、隐藏和试换本地图、切图线检查、4 问打卡与整改单导出 | Node.js >= 20 + 本机 Chrome/Edge，零 API Key、零下载浏览器 |

## 二、30 秒拉取与安装（macOS / Windows / Linux）

```text
git clone https://github.com/chixig/createall-studio-skills.git
cd createall-studio-skills
```

以后在仓库根目录执行 `git pull` 更新。可直接用命令行，也可将 `skills/` 下需要的整个子目录连同 `vendor/`、`examples/` 一起复制或软链接到宿主的技能目录，保留原文件夹名。

| 宿主 | macOS / Linux | Windows |
|---|---|---|
| Codex | `~/.codex/skills/` | `%USERPROFILE%\.codex\skills\` |
| Antigravity | `~/.gemini/config/skills/` | `%USERPROFILE%\.gemini\config\skills\` |
| 通用宿主 | `~/.agents/skills/` | `%USERPROFILE%\.agents\skills\` |

## 三、自检与样例

只看 P03 效果可直接跳到下面的「还原与分层」，无需 Node.js。要自行渲染，在**集合仓根目录**打开终端或 PowerShell，运行 `node -v` 确认版本。以下命令输出到仓库旁的两个独立目录。每个样例均为随包合成稿。

### P02 · 拆解与扫雷

```text
node skills/createall-psd-audit/scripts/run-audit.mjs doctor
node skills/createall-psd-audit/scripts/run-audit.mjs prepare --psd "skills/createall-psd-audit/examples/smoke-test.psd" --out "../psd-smoke" --embed-images
```

看到 `PASS` 后打开 `../psd-smoke/visual-review.html` 检查初步分桶。宿主看图和回填判定的操作见 [PSD 验收指南](skills/createall-psd-audit/README.md)。

### P03 · 还原与分层

同步 3A 版公开包后，直接双击 **`skills/createall-render-audit/examples/smoke-review.html`**，即可离线体验合成随行杯的双宽验收，无需运行命令。若示例生成时未测切图，切图线和第 4 问不可用。需要重新渲染时执行以下命令。

```text
node skills/createall-render-audit/scripts/run-render-audit.mjs doctor
node skills/createall-render-audit/scripts/run-render-audit.mjs render --psd "skills/createall-render-audit/examples/smoke-test.psd" --out "../render-smoke" --embed-images
```

用本机 Chrome 或 Edge 打开 `../render-smoke/render-review.html`。分别在 750 和 790 下改字、隐藏主图、试换本地图、检查装饰和切图线，再在「整改单」逐题打卡，导出 `createall-render-sync-ticket.md`。使用真实稿件时替换 `--psd` 与 `--out`。详见 [渲染验收指南](skills/createall-render-audit/README.md)。

`doctor` 检查浏览器路径。若环境禁止启动浏览器，给 `render` 加 `--skip-slice` 仅做静态验收，切图与排版测量会显示未执行。PSB 等特殊格式输出拦截页。自行生成的报告可能包含原始图片、图层名或本地路径，回传前请核对授权。

## 四、维护者同步

默认从集合仓同级的 `skills` 读取两个源 Skill，从同级已构建的 `createall-studio` 读取引擎。可通过 `--skills-root`、`--createall-repo` 或环境变量 `CREATEALL_SKILLS_SOURCE`、`CREATEALL_REPO` 指定位置。维护端需要本机浏览器供 P03 自检，macOS / Linux 使用 `zip` 和 `unzip`，Windows 使用系统 `tar.exe` 解压，原 P02 打包器还需要 `zip` 命令。使用已打包的 Skill 无需这些打包工具。

下列三种同步方式任选其一。

```text
node scripts/sync-skills.mjs
node scripts/sync-skills.mjs --only psd
node scripts/sync-skills.mjs --only render
```

脚本调用各自源打包器，核对解压顶层目录，替换对应 `skills/<name>/` 后以空 `CREATEALL_REPO` 执行隔离自检。每项都须返回 `STANDALONE_BUNDLE` 和自检通过。出错时尝试恢复本轮替换的目录。完成后用 `git status` 检查范围，脚本不会提交或推送。

### P03 内部 9 样本包

获授权的维护者在 **P03 源 Skill 根目录**执行 `node scripts/pack-internal-review.mjs`。该脚本只在源目录提供，读取已有报告，把内测 ZIP 写到主仓的 P03 报告目录。完整解压后从 `START_HERE.md` 开始，双击 `golden-review/index.html` 离线验收。

**内测包含真实样本预览图，仅供内部私发测试，严禁提交到本仓或其他公开 GitHub 仓库，严禁上传公网网盘。** 集合仓同步只使用独立公开包。
