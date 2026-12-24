---
name: createall-psd-audit
description: CreateAll Studio 电商服装详情页 PSD 模板拆解、桶 C 死图视觉扫雷与系统联动验收 Skill。支持双运行态：开发态直连 createall-studio 主仓实时联动；独立测试包开箱即用（兼容 macOS / Windows，零密钥、零仓库克隆）。对任意本地 PSD 执行三桶拆分、逐张裁剪桶 C 切片、调用宿主自身视觉能力或模型网关扫雷、生成真图叠加可视化验收 HTML（内置 4 问验收清单与一键错题整改单导出），并通过 drift-check 将规则调优与 Bad Case 联动回流主系统。
---

# CreateAll PSD 模板验收与系统联动 Skill

## 定位与硬约束（必读）

1. **双态同源不剥离**：
   - **开发联动态（`DEV_LINKED`）**：自动发现本地 `createall-studio` 代码仓（`--repo` / `CREATEALL_REPO` / 上级目录），零拷贝直连仓内最新 `template-parser` 与 `model-gateway`，并用 `drift-check` 监控策略与源码同步。
   - **独立测试态（`STANDALONE_BUNDLE`）**：无主仓时自动回退使用随包同源打包的 `vendor/` 纯 JS 引擎（兼容 macOS / Windows，仅需 Node.js >= 20，**零 API Key 即可跑模式 A**）。
2. **数据与隐私隔离**：客户真实 `.psd`、导出的原图、切片和验收 HTML 只能写入用户指定的输出目录，**严禁存入本 Skill 目录**；严禁打印或外泄任何 API Key。
3. **诚实汇报**：遇到 `.psb`（`SPECIAL_FORMAT`）、缺少合成像素、16-bit/CMYK 特殊格式或模型截断时，如实报告结构化状态，严禁静默降级或编造识别文字。

---

## 快速命令总览（兼容 macOS / Windows / Linux）

以下命令中的 `<skill-dir>` 为本 Skill 所在目录（例如 `~/.codex/skills/createall-psd-audit` 或解压目录），**全部直接用 `node` 执行，不依赖 bash 专有语法**：

| 子命令 | 作用 | 示例命令 |
|---|---|---|
| `doctor` | 3 秒环境自检（Node 版本、引擎加载、PNG 编解码、中文路径） | `node "<skill-dir>/scripts/run-audit.mjs" doctor` |
| `prepare` | 拆解 PSD、导出原图合成 PNG、逐张裁剪桶 C 切片、生成初版真图叠加 HTML | `node "<skill-dir>/scripts/run-audit.mjs" prepare --psd "<path/to/file.psd>" --out "<path/to/out-dir>"` |
| `prepare --embed-images` | 同上，且把图片内嵌为**单文件 HTML**（方便直接微信/飞书回传） | `node "<skill-dir>/scripts/run-audit.mjs" prepare --psd "<file.psd>" --out "<out-dir>" --embed-images` |
| `render-report` | 将**宿主自带视觉模型**输出的判定 JSON 叠回原图，生成/更新验收 HTML | `node "<skill-dir>/scripts/run-audit.mjs" render-report --dir "<out-dir>" --verdicts "<out-dir>/host-vision-verdicts.json"` |
| `gateway-scan` | 调用模型网关（开发态走 `ModelGateway`；独立包支持自带 `CREATEALL_VISION_API_KEY`）批量扫雷 | `node "<skill-dir>/scripts/run-audit.mjs" gateway-scan --dir "<out-dir>" --limit 8` |
| `drift-check` | 检查 Skill 策略与主系统源码漂移项（独立测试包输出当前引擎版本信息） | `node "<skill-dir>/scripts/run-audit.mjs" drift-check` |

---

## 四种标准执行模式

### 模式 A：用当前宿主 Agent 自己的视觉能力跑实测（推荐跨电脑 / 跨宿主 PK，零密钥）
适用于任意电脑上的 Codex / Claude Code / Antigravity / Cursor / WorkBuddy 宿主，无需任何外部 API Key：

1. **先自检（首次运行）**：执行 `doctor`，确认输出 `PASS`。
2. **拆解并裁图**：执行 `prepare --psd "<file.psd>" --out "<out-dir>"`，生成 `manifest.json`、`composite.png` 与 `slices/*.png`。
3. **宿主逐张看图判定**：用当前宿主自带的多模态看图能力依次查看 `<out-dir>/slices/*.png`，严格按 `policy/vision-audit-policy.json` 的 JSON 规范（4 类角色对齐主系统 `DeadImageBusinessRoleSchema`、严禁把衣服自身印花放入 `recognizedTexts`、坐标统一使用 `0-1000` 归一化 `[ymin, xmin, ymax, xmax]`），写出 `<out-dir>/host-vision-verdicts.json`：
   ```json
   {
     "evaluator": "host:<宿主与模型名>",
     "coordinateSpace": "NORMALIZED_0_1000",
     "generatedAt": "2026-12-24T00:00:00Z",
     "verdicts": [
       {
         "sliceId": "S01",
         "unitId": "UNIT-XXXX",
         "businessRole": "PURE_PHOTO_SLOT",
         "hasOverlayBakedText": false,
         "canReplaceDirectlyAsImageSlot": true,
         "riskLevel": "NONE",
         "garmentPrintTexts": ["Fashion"],
         "recognizedTexts": [],
         "summary": "纯模特棚拍图，仅 T 恤自带印花，无排版死字，可直接作为换图槽替换。"
       }
     ]
   }
   ```
   允许的 `businessRole` 与 `recommendedAction` 枚举值（严格区分「固定保留」与「必清删换」）：
   - `PURE_PHOTO_SLOT` → `REPLACE_IMAGE_SLOT`：纯模特/商品实拍图槽（衣服自身印花只放 `garmentPrintTexts`，`recognizedTexts: []`）
   - `BRAND_OR_SECTION_STATIC` → `KEEP_STATIC`：品牌介绍、品牌故事、店铺通用服务保障、通用栏目标题条（`细节展示/SHOW DETAILS`、`PRODUCT INFORMATION` 等，不含旧促销/旧价格/旧款号/旧检测编号）
   - `DECORATIVE_GRAPHIC` → `KEEP_STATIC`：纯色块/装饰线条/几何边框/纹理底图（无排版死字）
   - `BAKED_SPEC_OR_CERTIFICATE`：
     - 通用无具体数值的服装测量线稿 → `CONDITIONAL_KEEP`（同品类保留，跨品类替换）
     - 绑定单款具体属性的参数表/指数条/尺码数值表/单款成分表 → `REBUILD_DYNAMIC_MODULE`（按新 SKU 数据重建）
     - 绑定旧款号/检测编号/过期日期的质检报告/证书/授权书 → `DELETE_OR_UPLOAD_NEW`（强合规红线，严禁固定保留或伪造）
   - `BAKED_PROMO_OR_BANNER` → `ERASE_OR_REPLACE`：压印旧促销/旧价格（双11/618/满减/¥199）或单品图角落杂散旧广告字，需换干净新图或局部擦除
4. **回填生成真图叠加验收页**：执行 `render-report --dir "<out-dir>" --verdicts "<out-dir>/host-vision-verdicts.json"`（如需直接发微信回传单文件，追加 `--embed-images`）。验收页画布仅显示干净彩色外框（无框角文字标签遮挡原图），点击任意框在右侧查看详情。
5. **用大白话向用户汇报**：按 5 类终态动作说清有几张绿框可换图槽、几张青框固定保留（含品牌介绍/通用栏目）、几张橙框数据重建、几张红框必清删换，以及商用字体清单，给出 `<out-dir>/visual-review.html` 路径。

### 模式 B：调用视觉 API 批量扫雷
- **开发联动态**：直接调用 `createall-studio` 仓内 `ModelGateway`（默认走 `OCR_CLOUD`，`maxTokens: 8192`），自动记账费用并刷新 HTML。
- **独立测试态**：可选设置环境变量 `CREATEALL_VISION_API_KEY`（及可选 `CREATEALL_VISION_BASE_URL`、`CREATEALL_VISION_MODEL`）调用任意 OpenAI 兼容视觉接口。

### 模式 C：双评估方对照评测（如宿主眼睛 vs 系统网关）
```bash
node "<skill-dir>/scripts/run-audit.mjs" render-report --dir "<out-dir>" --verdicts "<out-dir>/vision-verdicts.json" --compare "<out-dir>/host-vision-verdicts.json"
```

### 模式 D：改 Skill / 收回外部整改单 → 联动回流主系统
1. 在开发机运行 `drift-check --format md`，查看 Skill 策略与主系统源码的全部同步状态；
2. 收到外部测试员从 HTML 导出的 `createall-system-sync-ticket.md` 后，对照 [references/system-sync-map.md](references/system-sync-map.md) 直接按 `layerId / unitId / 坐标` 定位 `createall-studio` 对应源码修复、补单测；
3. 主仓改完并 `pnpm build` 后，重新运行 `node "<skill-dir>/scripts/pack-standalone.mjs"` 即可产出最新一版外发测试 zip。
