# QA 验收报告 · 标题栏修复 / 去顶部成就 / 七台人形机甲

## Summary

- 验收人：严过关（software-qa-engineer）
- 项目：buddy-desktop-pet
- 验收日期：2026-12-03
- 单元测试：**459 / 459 通过，0 失败**（独立复跑 `npm test`，日志 `../qa-smoke/art-fix-unit.log`）
- IPC 通道：**82**（独立读取 `main/constants.js`，未变化）
- 真机 CDP 冒烟：原始结果 **24 / 31 通过**。其中 1 项为源码缺陷，5 项为布局探针误报（截图人工复核正常），1 项为测试存档无可熔炼材料导致的中断。
- 修复后定向回归：**2 / 2 通过**，真实 72px codex 七台机甲均非空且不再贴边；原缺陷关闭。
- 最终路由：**NoOne（除已知未覆盖项外）**。原缺陷已路由 Engineer 并修复。
- 轮次：主体验收 2 轮；工程师修复后仅执行原缺陷的定向回归，未扩展新一轮全量测试。

## 逐项需求验收

### 1. 无框标题栏稳定、去除旧内容残影

**通过。**

- `.win-bar` computed style：`opacity=1`，`linear-gradient(rgb(38,31,58),rgb(27,22,41))`。
- `backdrop-filter=none`；`::before` / `::after` 均为 `none`；标题栏与 `.win-dot` 动画均为 `none`。
- `.win-bar` 为 `drag`，`win-min` / `win-max` / `win-close` 均为 `no-drag`。
- 连续捕获 8 帧完整窗口 PNG，二进制逐帧完全一致（unique=1），不是仅凭 class 判断。
- 人工查看 `01-titlebar.png`：未见旧内容残影、透明叠底、控件重叠或异常闪烁。

### 2. 顶部成就按钮删除，应用路由保留

**通过。**

- 顶部 `.win-tab` 严格为 `phone / bag / gift` 三项。
- 三项均可真实点击切换。
- 商城 11 项中获取 `achievement` 后，手机桌面出现成就图标。
- 桌面图标进入 `#page-achievement`，地牢 Tab 为 17 项；雷霆 Tab 为 9 项。
- 返回后 `tab=phone`、`app=''`、返回栈为空。
- 成就页、商城、聊天、设置均未出现 `undefined / NaN / Infinity` 文本，根文档无原生溢出滚动条。

### 3. 窗口控制语义

**通过。**

- 最大化：Win32 `IsZoomed=true`，宽度由 420 增至 1721。
- 还原：宽度恢复 420。
- 最小化：Win32 `IsIconic=true`。
- 桌宠公开 IPC 可恢复并最大化最小化窗口。
- 关闭按钮只关闭陪伴中心，桌宠 target 仍存活。

### 4. 七台机甲正面微俯视人形重绘

**通过（修复后定向回归确认）。**

- 真实图鉴 locked / owned 两种状态均包含 7 台：aegis、raven、titan、skyvault、nightblade、thunderhell、wargod。
- 使用真实 `renderer/game/ships.js` 在 Electron Canvas 中完整展示 7 台 + 战神 Lv.1/2/3；locked 与 owned 分开。
- 放大预览中七台均可辨头、肩、胸、双臂、双腿、脚；未见过度重叠成糊、缺肢或武器挡脸。locked 状态更暗但轮廓仍可辨。
- 战神三级复杂度递增：Lv.1 基础骨架；Lv.2 增加重肩、光翼、双刃；Lv.3 增加头冠、六翼、浮游炮、电环和更多推进器，融合特征可见。
- 工程师修复后，真实图鉴 72px owned 缩略图回归通过：七台像素包围盒分别为 aegis `[19,15,52,62]`、raven `[23,14,52,55]`、titan `[19,14,52,62]`、skyvault `[16,14,55,64]`、nightblade `[20,14,51,55]`、thunderhell `[20,14,51,62]`、wargod `[13,12,58,67]`，均留边且非空。

### 5. 游戏界面广角检查

**已覆盖：** 主界面、图鉴 locked / owned、商店、概率弹层、机库；上述页面无根视图溢出、无无效文本、无空白按钮。

**未完成：** 熔炼弹层与难度页截图。原因测试隔离存档只预置 1 台出战普通机，其余均为不可熔炼机甲，机库没有可用 `[data-smelt]:not(:disabled)`，脚本在等待弹层时中断。此项属于测试数据准备不足，不作为源码缺陷；也没有足够轮次重跑。

## 单元测试

```text
# tests 459
# pass 459
# fail 0
# skipped 0
```

日志：`C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/qa-smoke/art-fix-unit.log`

## 真机冒烟

脚本：`C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/qa-smoke/art-fix-smoke.mjs`

原始结果：`../qa-smoke/art-fix-shots-final/results.json`

- 通过 24 项。
- 失败 7 项：1 项源码缺陷、5 项布局探针误报、1 项测试存档中断。
- 探针误报说明：将滚动容器内正常位于视口外的卡片/按钮，以及标题栏页签 transform 产生的轻微越界判为异常；截图人工复核未见实际遮挡或裁切。游戏图鉴复核后已修正探针，并通过 locked / owned 图鉴布局检查。
- 8 帧标题栏像素稳定性、窗口 Win32 状态、成就路由、图鉴状态与 Canvas 像素检查均使用真实 Electron / CDP。

## Failed Test / 源码缺陷

### G04：72px 图鉴机甲底部被裁切（已修复并回归关闭）

- 原文件位置：`renderer/game/game.js:490-491`；工程师修复后为 `renderer/game/game.js:492-496`（机甲专用缩放与上移 1px）。
- 复现：进入真实图鉴，读取 owned 状态 7 台 `canvas[data-ship^="mech-"]` 的 `getImageData(0,0,72,72)`，统计 alpha>8 像素包围盒。
- 期望：全身含脚完整，底部至少留 1px。
- 实际：7 台 `maxY` 全部为 71（画布底边）：
  - aegis `[7,5,64,71]`
  - raven `[15,2,64,71]`
  - titan `[8,2,63,71]`
  - skyvault `[3,4,68,71]`
  - nightblade `[9,2,62,71]`
  - thunderhell `[9,4,62,71]`
  - wargod `[19,11,52,71]`
- 原因：`scale: size / 62` 在 72px 时约为 1.161，且 `translate(size/2, size/2+1)` 下移 1px；脚部/推进焰超出画布。
- 建议：按机甲含焰实际包围盒收紧缩放，并移除多余 1px 下移。
- 路由：**Engineer（Alex）**。已通过 SendMessage 发送文件、行号、像素数据与修复建议。
- 修复后回归：`../qa-smoke/art-fix-codex-regression.mjs`，真实游戏 owned 图鉴 2/2 通过；七台 72px canvas 全部留边，最大 maxY 由 71 降至 67（wargod），其余为 55–64。逐台 Canvas 导出人工复核可见完整头、肩、胸、双臂、双腿、脚，无底部裁切。缺陷关闭。

## Known Issues / 遗留风险

1. 原图鉴 72px 机甲底部裁切已修复并回归关闭，无残留源码缺陷。
2. 受 2 轮上限约束，熔炼弹层、难度页未完成最终截图验收。
3. 标题栏 8 帧一致性能证明当前 DWM 合成稳定，但无法覆盖所有显卡驱动、缩放比例与长时间运行场景。
4. 本次为源码模式 Electron 真机验收，未打包、未改版本。

## 截图与产物

主目录：`C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/qa-smoke/art-fix-shots-final/`

- `01-titlebar.png`：标题栏
- `02-achievement-app.png`：成就应用
- `03-codex-mechs-complete.png`：真实 ships.js 完整 7 台 locked/owned + 战神三级总览
- `04-wargod-levels.png`：战神三级对比
- `05-companion-phone.png`：手机桌面
- `06-companion-store.png`：商城
- `07-companion-chat.png` / `07-companion-settings.png`
- `08-companion-max.png`
- `09-game-home.png`
- `10-codex-locked.png` / `10-codex-owned.png`
- `11-game-shop.png` / `12-game-odds.png` / `13-game-hangar.png`
- `mech-locked-mech-*.png` / `mech-owned-mech-*.png`：14 张逐台 Canvas 导出
- `results.json`：CDP 冒烟原始结果
- 修复后定向回归：`../qa-smoke/art-fix-codex-regression.mjs`
- 修复后真实图鉴截图与逐台 72px 导出：`../qa-smoke/art-fix-shots-codex-fix-1796298934899/`（含 `10-codex-owned-fixed.png`、`09-game-home-fixed.png`、7 张 `mech-owned-*.png`、`results.json`）
- 工程师完整 9 面板预览亦已独立目视：`C:/Users/huhang/AppData/Local/Temp/mech-preview.png`，七台与战神三级均无裁切、缺肢或武器挡脸。

独立 Canvas 预览脚本：`../qa-smoke/art-preview.cjs`（仅 QA 用途，不改应用源码）。初次 `03-codex-mechs.png` 因视口只能显示前 3 台，已由完整总览 `03-codex-mechs-complete.png` 替代，避免把不完整预览当作验收证据。

## 主理人收尾（v2.7.0）

- 本报告验收时「未打包、未改版本」的状态已收尾：版本统一升至 **2.7.0**（`package.json` / `renderer/companion/companion.js` 的 `APP_VERSION` / `renderer/dungeon/dungeon.js` 的 `VERSION` / `dungeon.html` / `test/companion.test.js` 版本断言 / `README.md` / `COMPANION.md` / `GAME.md` / `DUNGEON.md`），并修正文档中「顶部成就页签」的过时描述。
- 全量单测 **459/459**（连跑 5 次全绿；此前偶发 1 项竞态与历史一致，未复现）；NSIS 安装包与绿色版 ZIP 已重打。
- 产物校验：asar 851 条目、`version=2.7.0`，8 个核心源码与源码逐字节一致；PE 头 `MZ`；ZIP 724 条目、CRC 全正常且含 v2.7.0 代码。
- **打包版补跑真机冒烟 2/2 全绿**：`../qa-smoke/art-fix-codex-packaged.mjs`（由 `art-fix-codex-regression.mjs` 复制并改为启动 `dist/win-unpacked`）；七台 72px 机甲包围盒均留边且非空，图鉴布局 / 文本正常。
