# 用 30 秒打开第一张 PSD 验收页

完整解压后，**直接双击 [examples/smoke-review.html](examples/smoke-review.html)**。这个脱敏示例页已内嵌全部图片，断网也能打开，无需运行命令或安装 Node.js。

左边是原稿，中间是实时 HTML，右边是当前图层和整改单。样例为纯合成随行杯，750 和 790 两个宽度各有 2 个活字、2 个独立图槽和 1 条橙色装饰。把「山川之间」改成「今天去远足」，再试着只隐藏杯盖特写。若打包时跳过了切图测量，切图线和第 4 问不可用。要实测切图，可以按下一节重新渲染。

## 重新渲染随包样例

渲染 PSD 需要 **Node.js 20 或以上**和本机 **Chrome 或 Edge**（也可用 Chromium）。无需 API Key、安装 npm 依赖或下载专用浏览器。在 Skill 根目录打开 Mac 终端、Windows PowerShell 或 Linux 终端。三端可复制相同命令。

```text
node -v
node scripts/run-render-audit.mjs doctor
node scripts/run-render-audit.mjs render --psd "examples/smoke-test.psd" --out "../render-smoke" --embed-images
```

看到 `PASS` 后运行第三行，用浏览器打开上一级 `render-smoke` 里的 **`render-review.html`**。

## 换成自己的设计稿

在同一终端替换下方带引号的路径。建议每份稿件使用一个新的输出目录，避免混用旧报告。

**Mac 终端**（Linux 也可用）

```sh
node scripts/run-render-audit.mjs render --psd "$HOME/Desktop/设计稿.psd" --out "$HOME/Desktop/还原验收" --embed-images
```

**Windows PowerShell**

```powershell
node scripts/run-render-audit.mjs render --psd "$HOME\Desktop\设计稿.psd" --out "$HOME\Desktop\还原验收" --embed-images
```

| 需要 | 在命令末尾加上或调整 |
|---|---|
| 只看一个宽度 | `--widths 750` 或 `--widths 790`，默认两档 |
| 自带原版对照图 | `--preview "原稿.jpg"`，不传时使用 PSD 自带合成图 |
| 浏览器装在其他位置 | `--chrome-path "浏览器可执行文件的完整路径"`，`doctor` 也接受这个参数 |
| 只查分层，暂不启动浏览器 | `--skip-slice`。此时切图线和第 4 问不可用，切字、体积和排版测量均未执行 |
| 在微信或飞书传单个 HTML | 保留 `--embed-images`。去掉后要一起保留预览图、`assets` 和 HTML，勿只移走网页 |

## 按 4 问逐宽验收

先切换到 750，必要时点「1:1」核对边缘。上方四个按钮分别开关标线。点中栏图层，在右侧「槽位」试改，重叠时用下拉框切换图层。

1. **活字清楚吗？** 开「活字框」看蓝框，输入新字再点「隐藏活字」。检查旧字是否还在底图、文字是否错位或意外换行。点「恢复原文」。
2. **主图能独立替换吗？** 开「图槽框」看绿框，点「隐藏原图」「试换本地图」检查旧图是否残留、裁切是否合适。开「装饰框」看紫色虚线，隐藏装饰，确认不会连商品一起消失。完成后点「恢复原图」。
3. **锁住的区域合理吗？** 点保护屏查看原因。复杂效果可能整屏保留，注意本应可编辑的内容有没有被锁住。字体为本机预览替代，粗细、颜色和位置要对照原稿。
4. **有没有切到字或表格？** 打开「切图线」看红色虚线。只有一片时没有内部切线。切线来自运行命令时的测量，网页试改不会重新切图，恢复原稿后再判断。

发现问题时点对应图层，在「一键标记错误」中**点选问题类型即自动保存**（再点一次可取消），补充备注也会自动保存，并自动保存在当前浏览器草稿中，误刷新页面不会丢失。到「整改单」填测试人，逐题点「通过 / 有问题」。**切到 790 再打一次卡**，两档分别记录。确认完成后点「导出整改单 (.md)」（0 问题且未打卡时会先弹窗提醒），把下载的 `createall-render-sync-ticket.md` 发回开发团队；需要重新开始时可在「整改单」里点「清空记录」。试改、试换只在当前页面生效，整改单记录标记和备注，试换的图片不会自动附上。

## 看懂结果

- `READY` 表示报告已生成。`AUDITED` 表示已测量，详细结果在 `manifest.json`。`SKIPPED` 表示跳过了测量。机器检查通过后仍需完成上面的肉眼验收。
- `SPECIAL_FORMAT` 表示当前引擎拦截了 PSB 等特殊格式。可打开同名拦截页查看原因，没有可编辑分层或切片。缺失合成像素、文件损坏或浏览器启动失败时，以本轮终端错误为准。
- 独立包自带两套引擎，`doctor` 只检查浏览器可执行文件，浏览器能否启动以实际渲染为准。运行 `node scripts/run-render-audit.mjs drift-check` 可查看当前模式、版本和哈希。
- 公开包只提供合成样例。你自己的 HTML 可能含完整商品图片和文案，整改单含图层名称及备注，清单可能含本机路径。回传前确认素材授权和内容范围。

## 收到内部 9 样本包

**本压缩包内含真实样本预览图，仅供内部私发测试，严禁上传公开 GitHub 仓库或公网网盘。**

1. 完整解压，双击 `golden-review/index.html` 离线验收。保留网页旁的资源目录。依次选 9 份样本，每份切换 750 / 790，开关活字框、图槽框、装饰框和切图线，实时改字、隐藏或试换图。按上面的 4 问打卡，有问题就标记错误。刷新前点「导出整改单 (.md)」发回开发。
2. 想测新稿时，装好 Node.js 20 以上并确认本机有 Chrome 或 Edge。在解压根目录运行下列两行，把引号内的占位符换成你的 PSD 路径。打开 `my-out/render-review.html` 查看结果。

```text
node scripts/run-render-audit.mjs doctor
node scripts/run-render-audit.mjs render --psd "<路径.psd>" --out "./my-out" --embed-images
```

## 维护者打包

以下命令只在**源 Skill 根目录**使用，依赖主仓已构建的两个引擎和本地已有依赖。公开包和内测包均不分发打包器。

- `node scripts/pack-standalone.mjs` 生成可公开的独立包。打包时用独立包自己的入口生成双宽示例，默认尝试本机浏览器切图。只有浏览器缺失或启动失败时才自动重试一次静态渲染。输出中的 `smokeReviewSliced` 表示是否实测，`smokeReviewBytes` 是页面字节数。
- `node scripts/pack-internal-review.mjs` 读取主仓已生成的 `eval/reports/p03/index.html`，将独立包和网页实际引用的资源合并到报告目录下的 `createall-render-audit-with-9samples-internal.zip`。打包前先确认报告含本轮 9 份样本。内测包严禁提交到公开仓。
- 两个命令均支持 `--repo <dir>`、`--out <zip>` 和 `--skip-slice-smoke`。最后一个参数只跳过合成示例的切图，不改变已有 9 样本报告。内测命令还支持 `--report-dir <dir>`，禁止把内测包写进 `skills/` 或 `createall-studio-skills/`。
