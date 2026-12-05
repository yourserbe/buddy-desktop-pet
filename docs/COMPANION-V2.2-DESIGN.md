# WorkBuddy 桌宠陪伴系统 v2.2.0 · 增量系统设计与任务分解

> 本文只描述相对已交付 **v2.1.0** 的增量设计，不重写全量架构。上游输入：`docs/COMPANION-V2.2-PRD.md`（许清楚 / 产品经理）。
> **本文不含实现代码、不修改任何源码文件**；文中的对象字面量、DOM 骨架、Mermaid 图仅用于说明接口形状与调用顺序，供工程师照此实现。
> 全部结论已逐文件核对源码（行号以本轮基线为准），**凡与 PRD 附录 A 速查不一致处，一律以源码为准**，并在第 0 节列出修正表。

| 项 | 内容 |
| --- | --- |
| 设计版本 | v2.2.0 增量系统设计 |
| 基线 / 目标版本 | 2.1.0 → **2.2.0** |
| 技术栈 | 沿用 Electron 20 + 原生 HTML / CSS / ES Module，无构建工具、`buddy://` 只读协议、主进程 CJS service + JSON 原子写、preload `contextBridge` 暴露 `window.buddyAPI` |
| 项目根 | `C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/buddy-desktop-pet` |
| 真机冒烟根 | `C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/qa-smoke/`（**工作区根，不在项目根内**） |
| 硬约束 | **零新增 IPC 通道（79 条）**、**零新增第三方依赖**、渲染层禁硬编码通道字符串、396/396 单测与 58/58 冒烟保持全绿 |
| 交付物 | 本文件（`docs/COMPANION-V2.2-DESIGN.md`） |

**本轮核验过的源码**：`main/companion.js`、`main/constants.js`、`main/ipc.js`、`main/index.js`、`main/music.js`、`main/music-plugin.js`、`main/playlist.js`、`main/wallpaper.js`、`main/role-progress.js`、`main/user-roles.js`、`preload/preload.js`、`renderer/companion/companion.{html,js,css}`、`renderer/shared/ui.js`、`renderer/panel/apps.js`、`test/companion.test.js`、`package.json`、`qa-smoke/companion-smoke.mjs`。

---

## 0. 核验结论：相对 PRD 的修正与补充（工程师必读）

> PRD 附录 A 是「速查」，以下 12 条为逐行核对源码后的**精确契约**。凡冲突处按本表执行。

| # | 主题 | PRD / 常见理解 | 源码实际（行号） | 设计采用 |
| --- | --- | --- | --- | --- |
| C-01 | `roleProgress()` 返回形状 | 扁平 `{level,exp,points,attrs,lastCheckin,streak,totalCheckins,tasks}` | **嵌套视图** `get()`：`{id, level, exp, expToNext, points, attrs, checkin:{lastCheckin,streak,total,checkedToday}, tasks:[{id,reward,done}], today}`（`main/role-progress.js:207-235`、`main/ipc.js:790`）。PRD 写的是 `freshProfile()` 的**落盘形状**，不是 API 返回形状 | 按嵌套视图设计雷达 / 签到 / 任务（见 3.5） |
| C-02 | `musicPluginMedia()` 返回 | 「`{url,headers}` + 主进程已解析的时间轴歌词」 | **精确为 `{url, headers, lines}`**（`main/ipc.js:1127`）；`lines` = `parseLrc(rawLrc)` 得到的 `[{time,text}]` 或 `null`；`headers` 可能为 `null`；取源失败直接抛 `E_NOT_IMPLEMENTED` → `unwrap()` 得到 `ok:false` | 在线歌词**只**消费 `data.lines`，禁止渲染层自行解析 LRC |
| C-03 | **`ApiResult` 二次 `ok` 解包** | 未提及 | `main/ipc.js:123-133` 的 `wrap()` 把所有 handler 返回值再包一层 `{ok:true,data:<service返回值>}`。而 `playlist*`、`musicAddDir`、`musicPluginAdd/Remove`、`roleCheckin`、`roleTaskDone` 的 **service 返回值自带 `ok` 字段** | **必须二次判 `data.ok`**（见 3.3、7.5）。典型：`unwrap(playlistAddTrack(...))` → `{ok:true, data:{ok:false,message:'已在歌单中'}}`，若只看外层 `ok` 会误报成功 |
| C-04 | `musicAddDir` 文件对话框 | 「父窗口取 `getPanelWindow()`」 | `main/music.js:259` **写死 `deps.dialog.showOpenDialog(null, …)`**；且 `main/index.js:180` 创建 `musicSvc` 时**只注入 `{store}`，未注入 `dialog`** → 生产环境点「添加音乐文件夹」会抛「当前环境不支持选择文件夹」 | **既存生产缺陷**，见第 9 节待明确 #1 与 3.3 降级设计 |
| C-05 | 三处文件对话框父窗口 | `wallpaperPick` / `musicPluginAdd` / `musicAddDir` 都取 `getPanelWindow()` | 前两者确实取 `winMgr.getPanelWindow()`（`ipc.js:1041`、`ipc.js:1076`，未开面板窗时为 `null`）；第三者写死 `null`（`music.js:259`） | 冒烟按「`showOpenDialog(null,…)` 正常」验证前两者；第三者见 C-04 |
| C-06 | 「当前生效壁纸」初值 | 靠 `onWallpaperChanged` 回刷 | `getState()` 经 `store.maskSettings()` 已下发 **`settings.wallpaper = {mode,path}`**（`main/ipc.js:572-598`、`main/constants.js:347-350`） | **进入壁纸页先用 `getState().settings.wallpaper` 作初值**，再订阅 `onWallpaperChanged` 持续回刷；重启恢复由 `wallpaper.restore()` 保证 |
| C-07 | 版本「三处」 | `package.json` / `APP_VERSION` / 关于页三处 | 实际只有 **2 处字面量**：`package.json:3`、`companion.js:25`；关于页 `setKv('版本', APP_VERSION)`（`companion.js:1009`）是**引用常量，不改** | 另需同步 **2 处测试断言**：`test/companion.test.js:639-640` 与 **`qa-smoke/companion-smoke.mjs:460`（`includes('2.1.0')`）+ `:462`（用例名）** |
| C-08 | 第三处必改断言（PRD 漏检） | 附录 B 说「必改仅 2 处，均在 `test/companion.test.js`」 | `qa-smoke/companion-smoke.mjs:460` 断言 `textContent.includes('2.1.0')`、`:462` 用例名含「版本 2.1.0」，升 2.2.0 后**必然失败**（PM 在项目根内未检出 `qa-smoke/`，主理人已给出正确路径） | 列入 T01 / T05 必改（见第 8 节） |
| C-09 | `roleList()` 形状 | 未给 | `UserRole[]`：`{id, name, createdAt, bytes, source, previousSkin, style}`（`main/user-roles.js:131-145,232-234`）**不含图片 URL** | 图片按 `buddy://userdata/user-roles/<id>.png` 拼（与 `companion.js:135-140 petAvatarSrc()` 一致）；`roleRename/Remove/StyleSet` 的 `id` 必须是 UUID（`ipc.js:702/718/745`），**内置立绘禁用这三个动作** |
| C-10 | 角色应用 DOM id 前缀 | 「前缀 `role-`」 | 商城页 `companion.html:97-109` **已占用** `role-name / role-level / role-bar-fill / role-exp / role-quote / role-meta / role-history / role-avatar / role-avatar-fallback / level-track / btn-interact / section-role / role-card / role-info / role-bar / role-interact` | 角色应用内 id 一律用**二级前缀** `role-dossier-*` / `role-holo-*` / `role-attr-*` / `role-radar-*` / `role-growth-*` / `role-companion-*`，**禁止复用上述黑名单**（见 3.2.3） |
| C-11 | CSS 隐藏滚动条 | 「三个新滚动容器各自写规则」 | `companion.css:641-651` 已有一条**汇总选择器列表**（`.phone-grid-wrap, .app-scroll, #page-bag, .chat-scroll, .todo-scroll, .set-scroll, .set-detail-body` + 对应 `::-webkit-scrollbar`）；`test/companion.test.js:540-541` 只断言全局存在这两条规则 | 新增 3 个滚动容器**并入该汇总列表**（推荐），或各写独立 `scrollbar-width:none` + `::-webkit-scrollbar{display:none}`；不得改动既有条目 |
| C-12 | 冒烟基线 | 58/58（主理人提供） | 已核对 `qa-smoke/companion-smoke.mjs` 共 **58 个 `check()`**（:109 … :487），框架为 `Cdp` + `waitEval` + `check(name, condition, detail)`，`PORT 9342/9343`、`PACKAGED=1` 双模式 | 新增用例在 `// ── G. …` 之前追加段落，沿用 `check()`；点击前必须 `waitEval` 等 DOM 就绪 |

**其余核对一致的结论**：`main/constants.js` 的 `IPC` 逐项计数**恰为 79 条**（`test/companion.test.js:509` 锚点有效）；`preload/preload.js` 方法与 PRD 附录 A 逐字一致且全部已存在；`PHONE_APPS.length===11`、`APP_IDS.size===11`、`PHONE_SLOTS===24`；`wallpaperSet` 只接受 `{mode,path}` 且 `path.extname()` 校验扩展名（`main/wallpaper.js:159-168`）→ **亮度/速度绝不能拼进 `path` query**；`onWallpaperChanged` payload = `{mode,path,active}`（`wallpaper.js:155,225`）；`companionAction('state')` 返回 `{state}`；`unwrap()` 返回 `{ok,data,error}`（`renderer/shared/ui.js:378-386`）；`escapeHtml()` 在 `companion.js:99-102` 有**局部实现**（不从 `ui.js` 引）；`formatDuration()` 在 `ui.js:362-371`，注释明确**禁止用 `formatTime()` 格式化音频秒数**。

---

# Part A · 系统设计

## 1. 实现方案概述与框架选型

### 1.1 核心技术难点

| # | 难点 | 解法 |
| --- | --- | --- |
| D-1 | 三项下载应用从「右侧独立面板窗」改为「手机窗内全屏」，且**零新增 IPC 通道** | 只改静态目录的 `kind`：`panel→app`，复用 v2.1.0 已有的 `openPhoneApp()/closePhoneApp()/navigateBack()/appStack` 路由；`PHONE_APPS` 白名单 4→7 后，显隐遍历、`dataset.app`、返回栈手势条**自动覆盖**新三页，无需新增窗口 / tab / IPC |
| D-2 | 「听更多音乐」且不内置曲库、不编造直链、不新增通道 | 组合既有 14 个 API：本地曲库（`musicList/AddDir/RemoveDir/Lrc` + `buddy://music/<id>`）+ 在线音源（`musicPluginList/Add/Remove/Search/PluginMedia`）+ 首启内置 CC 插件 `开放音乐·ccMixter`（`main/index.js:184,247` `ensureBundled`）+ 歌单混合收藏（`playlist*`）+ 渲染层统一播放队列。**不新增任何通道、不写死任何 http(s) URL** |
| D-3 | 「壁纸引擎式资源选择」且元数据零 IPC | 资源库元数据（分类 / 标签 / 收藏 / 自定义名 / 用户添加的条目）全部放**渲染层 localStorage**，纪律对齐 `renderer/panel/apps.js:11` 的 `STORAGE_KEY`（白名单过滤 + 去重 + 坏数据回落默认 + 内存兜底）；真实生效仍由 `wallpaperSet({mode,path})` + `settings.wallpaper` 负责 |
| D-4 | 三套画风彼此独立、与既有四套不互相污染 | 三个 `.app-view` 各带独立命名空间 `.app-music` / `.app-wallpaper` / `.app-role`；所有内部选择器写成 `.app-xxx .xxx-yyy {…}` 的**后代限定**形式；三套色板用各自局部 CSS 自定义属性，**不改 `:root` 全局 token**（`--pet-*` 属于既有主题系统） |
| D-5 | 单文件巨石（`companion.js` 1777 行 / `companion.css` 655 行 / `companion.html` 382 行）上追加三个应用，且 396 项静态契约断言逐字敏感 | **不拆分模块、不新增渲染层文件**（静态契约全部读 `renderer/companion/companion.js` 源码）；按「区块追加」方式写入，保留所有既有函数体与字符串；新增逻辑集中 `activate*()` + `render*()` + `bindEvents()` 内独立段落 |
| D-6 | 全局 toast 2600ms 跨 app 残留 / CDP 点击早于 ESM 执行 | 新增 `clearToast()` 在 `openPhoneApp()` / `closePhoneApp()` 开头调用；三应用操作反馈优先写各自应用内 hint 区；冒烟新增用例先 `waitEval` 等 `#app-*` 与 `window.__buddyCompanion.music` 可用再点击 |

### 1.2 框架选型（明确：**零新增依赖**）

沿用既有栈，不引入 Vite / React / MUI / Tailwind / 图表库 / 图标库 / 任何新 npm 包。理由：

- **Electron 20 + `contextBridge`**：79 条通道已完整覆盖本轮所需全部能力（音乐 14 / 壁纸 4 / 角色 14 / 陪伴共享 8），无需新增通道，也无需改 `constants.js` / `ipc.js` / `preload.js`。
- **原生 HTML + CSS**：三套画风全部可用 CSS 渐变 / 噪点 / 扫描线 / 光斑 / 动画 + 内联 SVG（雷达图） + Canvas（频谱柱，可选）程序化生成，零外部素材、零版权风险。
- **原生 ESM**：`companion.html:380` 以 `<script type="module">` 加载 `companion.js`，`../shared/ui.js` 提供 `$` / `$$` / `unwrap` / `escapeHtml` / `formatTime` / `formatDuration` / `rgbOf`，无需打包器。
- **纯 SVG 雷达图**：`roleProgress()` 的四维属性是 4 个数值，用 `<polygon points>` 即可，无需 ECharts / D3。
- **`localStorage`**：壁纸元数据天然适合渲染层本地存储，不触碰主进程存档归一化与 `companion.json`。
- **`<audio>` 元素**：本地走 `buddy://music/<id>` 只读协议，在线走 `musicPluginMedia` 返回的 http(s) 直链，均为浏览器原生能力。

### 1.3 架构模式

沿用既有的**分层 + 单一状态源**模式（可视为轻量 MVC / MVVM 混合）：

```
主进程 Model 层（CJS service，零改造）
  companion / music / music-plugin / playlist / wallpaper / role-progress / user-roles
      ↓ ApiResult<T> = {ok, data, error}（ipc.js wrap 统一包装）
preload 防腐层（contextBridge，零改造）
  window.buddyAPI.*  ← 渲染层唯一入口，禁止出现通道字符串
      ↓ unwrap() → {ok, data, error} →（必要时二次判 data.ok）
渲染层 Controller（companion.js，增量扩展）
  openPhoneApp / closePhoneApp / navigateBack / appStack  ← 路由（零改造骨架）
  activateMusic / activateWallpaper / activateRole       ← 新增激活器
  renderMusic* / renderWallpaper* / renderRole*          ← 新增局部重绘
  bindEvents()                                          ← 新增三段事件委托
      ↓
渲染层 View（companion.html 三个 .app-view + companion.css 三套命名空间）
      ↓
QA 观测（window.__buddyCompanion.music() / wallpaper() / role() 只读快照）
```

**关键设计决策**：`renderAll()`（`companion.js:1383-1388`）**不追加**三应用的渲染调用。三应用只在「进入时激活」与「自身动作成功后」局部重绘，避免 state 变化时重建 iframe / 打断 `<audio>` / 滚动位置丢失 / 闪烁（PRD P0-2 验收点）。

### 1.4 零新增通道论证

本轮全部能力对应的既有通道（均已存在、均已在 preload 暴露）：`MUSIC_LIST / MUSIC_ADD_DIR / MUSIC_REMOVE_DIR / MUSIC_LRC / MUSIC_PLUGIN_LIST / MUSIC_PLUGIN_ADD / MUSIC_PLUGIN_REMOVE / MUSIC_SEARCH / MUSIC_PLUGIN_MEDIA / PLAYLIST_* (5) / WALLPAPER_PICK / WALLPAPER_SET / WALLPAPER_CHANGED / ROLE_* (13) / APPEARANCE_SET / APPEARANCE_CHANGED / APP_GET_STATE / COMPANION_ACTION`。**`Object.values(IPC).length === 79` 断言原样保留即为验收证据**。

---

## 2. 文件清单（相对路径 + 改动性质）

> 项目内**不新增任何源码文件**；仅新增本设计文档。所有改动集中在 5 个既有文件 + 1 个真机冒烟脚本。

### 2.1 本轮必改（6 个文件）

| 相对路径 | 性质 | 具体改动 |
| --- | --- | --- |
| `package.json` | **最小修改** | `:3` `"version": "2.1.0"` → `"2.2.0"`；其余字段（含 `dependencies` / `build.electronDist` / `scripts`）**逐字不变** |
| `main/companion.js` | **最小修改** | `:107-110` `PHONE_DOWNLOAD_APPS` 前三项 `kind:'panel'→'app'`、`view` 保持与 id 一致、`desc` 改为「手机内全屏」语义；`:96-98` 的 `kind` 注释补「下载应用也可为 app」；目录注释补地牢扩展点说明。**`:100-105` 四系统应用、`:111-114` 其余四项、`:117-120` 派生常量、`:189-403` 状态/服务逻辑一律逐字不变** |
| `renderer/companion/companion.js` | **增量扩展（主体）** | 常量区（`:22` 白名单 7 项、`:25` `APP_VERSION`、`:15-17` import 增补 `formatDuration`）；`openAppById` 保留并加 deprecated 注释；新增三个应用的状态 / 激活器 / 渲染 / 事件委托 / 队列控制；`openPhoneApp` 的 activate 分发追加 3 分支；`openPhoneApp`/`closePhoneApp` 开头加 `clearToast()`；`navigateBack()` 加「应用内浮层优先」分支；QA 钩子加 `music()`/`wallpaper()`/`role()` |
| `renderer/companion/companion.html` | **增量扩展** | 在 `#app-settings` 之后、`#ctx-menu` 之前追加 `#app-music` / `#app-wallpaper` / `#app-role` 三个 `.app-view.is-hidden` 块；**既有 1-337 行与 341-381 行逐字不变**（含 `#view-*` 无关、`#app-store`/`#app-chat`/`#app-todo`/`#app-settings` 全部 DOM id） |
| `renderer/companion/companion.css` | **增量扩展** | 在 `:655` 之前追加 `.app-music` / `.app-wallpaper` / `.app-role` 三套命名空间样式块；把 `.music-scroll` / `.wallpaper-scroll` / `.role-scroll` 追加进 `:641` 与 `:645-651` 的**汇总隐藏滚动条选择器列表**；**`:3-12` `:root`、`:183-194` `.app-view/.app-head/.app-back/.app-scroll`、`:331-345` `.app-view.is-hidden/.app-status/.app-gesture`、既有三套 `.app-chat/.app-todo/.app-settings` 全部规则逐字不变** |
| `test/companion.test.js` | **最小修改 + 新增断言** | **必改 A** `:559-560`；**必改 B** `:639-640`；新增 v2.2.0 静态契约组（见第 8 节）。其余断言**原样保留** |

### 2.2 本轮必改（工作区根，非项目内）

| 路径 | 性质 | 具体改动 |
| --- | --- | --- |
| `C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/qa-smoke/companion-smoke.mjs` | **最小修改 + 新增用例** | **必改 C**：`:460` `includes('2.1.0')` → `'2.2.0'`、`:462` 用例名同步；在 `:473` 之后 / `// ── G.` 之前追加 v2.2.0 真机用例段（见第 8 节）。`ROOT`/`TMP`/`PORT`/`Cdp`/`check`/`finally` 框架逐字不变 |

### 2.3 保持不动但必须说明（防止误删 / 误改）

| 相对路径 | 保持原因（已核验的真实依赖） |
| --- | --- |
| `main/constants.js` `main/ipc.js` `preload/preload.js` | 79 通道表三处镜像与 `test/preload-channels.test.js` / `test/companion.test.js:496-519` 逐字断言；**本轮一个字符都不改** |
| `main/music.js` `main/music-plugin.js` `main/playlist.js` `main/wallpaper.js` `main/role-progress.js` `main/user-roles.js` `main/companion.js`（服务逻辑部分） | 新三应用的全部数据来源，零改造复用；其中 `role-progress.js` 注释本就写明「为后续内置闯关游戏预留」，是地牢扩展点 #3 |
| `renderer/wallpaper/wallpaper.html` `renderer/wallpaper/wallpaper.js` `renderer/wallpaper/bundled/weather-wallpaper.html` | **不是旧面板，是桌面壁纸运行层**；`WALLPAPER_PAGE` / `BUNDLED_WALLPAPER` 指向它，`getState().bundledWallpaper` 下发给新壁纸应用，删了新功能直接不可用 |
| `renderer/panel/role-upload.js` | **绝对不可删**：被 `renderer/cutout-editor/editor.js:24`、`panel/settings.js:21`、`panel/role-app.js:14` 静态 import；被 4 个测试直接读源码断言 |
| `renderer/panel/music.js` `wallpaper-panel.js` `role-app.js` | 被 `renderer/panel/panel.js:10-13` 静态 ESM import，且 3 个测试用**逐字字符串 replace 这三行 import** 注入 stub；改动 import 行即失配 |
| `renderer/panel/panel.html`（`id="view-role"` 等）`renderer/panel/panel.css`（`#view-*` 样式块）`renderer/panel/apps.js`（`APP_CATALOG` / `STORAGE_KEY='buddy.apps.installed.v1'`） | 旧商城是**独立体系**（localStorage 安装状态），与手机商城 `companion.json` 的 `phone.installed` **不合并**；`test/apps-store.test.js:217` 断言 `id="view-role"` |
| `renderer/cutout-editor/` `renderer/paint/` `renderer/video/` `renderer/game/` | 分别是 `cutout(editor)/paint(tool)/video(tool)/game(tool)` 四个桌面应用的实际载体，本轮不改；**保留雷霆战机** |
| `test/apps-store.test.js` `test/pet-name.test.js` `test/qa-behavior.test.js` `test/cutout-algorithm.test.js` `test/cutout-editor.test.js` `test/theme.test.js` | 本轮不物理删旧文件 → import stub / 源码断言保持有效；仅在 P1-4 独立改造 |
| `renderer/shared/ui.js` `renderer/shared/notices.js` | 复用 `unwrap` / `escapeHtml` / `formatDuration` / `THIRD_PARTY_NOTICES`；**不改** |

### 2.4 「必须保持逐字不变」的代码段清单（工程师逐条核对）

1. `main/companion.js:100-105` `PHONE_SYSTEM_APPS` 四项（含 `store` 的 `kind:'store'`）。
2. `main/companion.js:111-114` `cutout/paint/video/game` 四项（`kind` / `tool` / `desc` 全部不变）。
3. `main/companion.js:117-120` `PHONE_APPS` / `APP_IDS` / `DOWNLOAD_IDS` / `APP_BY_ID` 四行派生表达式（保证 `length===11` 与白名单自动派生）。
4. `main/companion.js:178-403` `freshState` / `normalizeState` / `createCompanionService` / `state()` —— **存档结构与归一化逻辑零改动**（地牢扩展点 #1/#2 依赖它）。
5. `renderer/companion/companion.js:362-374` `openAppById()` **整个函数体**：特别是 `:366` `if (app.kind === 'app') { openPhoneApp(appId); return; }` 与 `:368` `if (app.kind === 'panel') window.buddyAPI.openPanel(app.view);` —— 改 `kind` 后该分支无调用者，但**必须保留**，仅允许在 `:365` 注释区加 `// deprecated: …` 注释（`test/companion.test.js:598` 断言依赖该字符串）。
6. `renderer/companion/companion.js:432-453` `openPhoneApp()` 的显隐遍历 / `appStack.push` / `dataset.store` / `dataset.app` / `syncAppClock` 调用 —— **只在 `:447-450` 的 activate 分发链尾部追加 3 个 `else if`**。
7. `renderer/companion/companion.js:456-480` `closePhoneApp()` / `navigateBack()` 骨架 —— 只允许在函数开头插入 `clearToast()` 与在 `navigateBack()` 的「设置二级页优先」之后、「`appStack.length>0`」之前插入浮层分支（`:471-480` 既有字符串断言保留）。
8. `renderer/companion/companion.js:146-148` `syncAppClock()`、`:252-261` `tickClock()`、`:122-129` `toast()`、`:99-102` `escapeHtml()`、`:110-119` `act()`、`:1383-1388` `renderAll()` —— 全部不改（`clearToast()` 作为**新增**辅助函数，不替换 `toast()`）。
9. `renderer/companion/companion.js:1757-1777` `window.__buddyCompanion` **既有 19 个键逐字保留**，只追加 3 个键。
10. `renderer/companion/companion.html:1-337` 与 `:341-381`（含 `#app-store`/`#app-chat`/`#app-todo`/`#app-settings`、`.phone-grid`、`.phone-dock`、`.phone-nav`、`#set-detail`、`#toast`）—— 逐字不变。
11. `renderer/companion/companion.css:3-12` `:root`、`:183-194`、`:331-345`、既有三套应用样式块 —— 逐字不变；`:641-651` 汇总选择器只**追加**选择器，不删改既有条目。
12. `test/companion.test.js` 保留锚点：`:509`（79）、`:491-493`/`:619-620`（无 IPC 字符串）、`:598-612`（路由函数体 / `appStack` / `dataset.app`）、`:540-541`（滚动条）、`:565-594`（既有三应用 DOM/CSS 清单）、`:644-649`（QA 钩子键）、`:482-494`（`setTab` 函数体）。
13. `qa-smoke/companion-smoke.mjs` 除 `:460`/`:462` 与新增用例段外全部逐字不变（含 `:468-469` 「不另开右侧面板窗」断言 —— 新三应用同样满足）。

---

## 3. 数据结构与接口设计

### 3.1 数据层目录（精确对象字面量）

#### 3.1.1 `main/companion.js` `PHONE_DOWNLOAD_APPS` 三项改后

```js
// 示意：仅用于说明接口形状，非实现代码
Object.freeze({ id: 'music',     name: '音乐', glyph: '♪', color: '#ff7ba8', kind: 'app', view: 'music',
  desc: '手机内全屏：本地曲库、在线音源、歌单与统一播放队列，时间轴歌词，播放全程本地。' }),
Object.freeze({ id: 'wallpaper', name: '壁纸', glyph: '▣', color: '#5cc8ff', kind: 'app', view: 'wallpaper',
  desc: '手机内全屏：网页 / 视频壁纸资源库，分类、收藏、预览与一键应用。' }),
Object.freeze({ id: 'role',      name: '角色', glyph: '◈', color: '#b06cff', kind: 'app', view: 'role',
  desc: '手机内全屏：全息档案、形象管理、四维属性雷达与养成任务。' }),
// 其后 cutout / paint / video / game 四项逐字不动（见 2.4-2）
```

约束：`id` / `name` / `glyph` / `color` 全部保持原值（桌面图标与商城卡片依赖）；`view === id`；`kind` 只改这三项；`desc` 为纯展示文本，经 `renderStore()` 的 `escapeHtml(app.desc)` 输出，可含中文标点。

注释更新（`:92-99`）：在 `kind` 说明里补一句「`app` 也适用于下载应用：music / wallpaper / role 三项在手机窗内全屏运行」；在目录上方补地牢扩展点说明：「新增游戏类应用只需向本目录追加一条 `{id,name,glyph,color,kind,view?,desc,category?}`，`APP_IDS` / `DOWNLOAD_IDS` / `state().phone.downloadable` / 商城列表自动派生，无需改存档结构或新增通道」。**本轮不预置 `dungeon` 条目**（避免空图标 / 死入口）。

派生结果（不变）：`PHONE_APPS.length === 11`、`APP_IDS.size === 11`、`DOWNLOAD_IDS.size === 7`、`state().phone.apps` 含新 `kind`、`companionAction('state')` 自动下发。

#### 3.1.2 渲染层 `PHONE_APPS` 白名单（7 项，顺序固定）

```js
// renderer/companion/companion.js:22
const PHONE_APPS = Object.freeze(['store', 'chat', 'todo', 'settings', 'music', 'wallpaper', 'role']);
```

顺序约定：既有 4 项**保持原顺序**（`openPhoneApp` 的显隐遍历、`closePhoneApp` 的关闭遍历、`appStack` 均无顺序语义，但静态契约与冒烟断言按此顺序读取），追加 3 项与 `PHONE_DOWNLOAD_APPS` 中顺序一致。白名单更新后：

- `openPhoneApp()` 的 `for (const id of PHONE_APPS)` 自动隐藏/显示新三页；
- `closePhoneApp()` **一次关掉全部 7 页**（函数体不用改）；
- `document.documentElement.dataset.app` 正确写入 `music|wallpaper|role`；
- `$$('.app-gesture')`（`companion.js:1468`）全量委托 → 新层只要带 `.app-gesture` + `data-app-nav`，返回栈/回桌面**自动接入**，无需新增监听器；
- `$$('[data-app-time]')`（`companion.js:147`）→ 新层只要带 `data-app-time`，`syncAppClock()` 每秒自动同步（由 `tickClock():260` 驱动），无需新增时钟逻辑。

---

### 3.2 DOM 容器、外壳复用、CSS 命名空间与关键 id 表

#### 3.2.1 三个 `.app-view` 骨架（结构示意，非实现代码）

```html
<!-- 追加位置：companion.html 中 #app-settings 结束标签之后、#ctx-menu 之前 -->
<div class="app-view app-music is-hidden" id="app-music">
  <div class="app-status music-status"><span data-app-time>--:--</span>
    <span class="status-icons" aria-hidden="true"><i class="ic-signal"></i><i class="ic-wifi"></i><i class="ic-battery"></i></span></div>
  <header class="music-head">… #music-back / 标题「音乐」/ #music-source-light …</header>
  <div class="music-tabs" id="music-tabs">… 4 × button[data-music-tab] …</div>
  <div class="music-scroll">… 4 × .music-pane …</div>
  <div class="music-player" id="music-player">… 黑胶 / 曲名 / 控制 / 进度 / 音量 …</div>
  <div class="music-lyrics is-hidden" id="music-lyrics">… #music-lyrics-list …</div>
  <audio id="music-audio" preload="none"></audio>
  <div class="app-gesture"><button data-app-nav="menu">≡</button><button data-app-nav="home">○</button><button data-app-nav="back">◁</button></div>
</div>
<!-- #app-wallpaper / #app-role 同构：.app-status + 应用头 + 命名空间滚动容器 + 可选底部条 + .app-gesture -->
```

复用清单（**均无需新增 JS 逻辑**）：`.app-status[data-app-time]` → `syncAppClock()`；`.app-gesture[data-app-nav]` → `bindEvents():1468-1480` 委托；`.app-view` → `companion.css:183-187` 绝对定位铺满 + `:331` `.is-hidden` 显隐 + `:75` `.phone-shell` 排除规则；`.app-back` → 复用既有类（`#music-back` 等点击调 `navigateBack()`）。

#### 3.2.2 CSS 命名空间与色彩 token 约定

| 应用 | 根命名空间 | 内部类名前缀 | 局部色彩 token（定义在各自根选择器内，**不改 `:root`**） |
| --- | --- | --- | --- |
| 音乐 · 琥珀点唱机 | `.app-music` | `.music-*` | `--mj-cocoa:#1a110c` `--mj-caramel:#3a2418` `--mj-amber:#f0b25a` `--mj-cream:#fff3e4` `--mj-copper:rgba(240,178,90,.35)` |
| 壁纸 · 光栅画廊 | `.app-wallpaper` | `.wallpaper-*` / `.wg-*` | `--wg-ice:#f2f7fb` `--wg-blue:#7fd4f5` `--wg-ink:#122033` `--wg-line:#d8e6f0` |
| 角色 · 全息档案 | `.app-role` | `.role-*` 但**后代限定** `.app-role .role-*` | `--hd-void:#070a18` `--hd-cabin:#0e1430` `--hd-cyan:#4de2ff` `--hd-magenta:#ff6bcb` `--hd-white:#e8f6ff` |

**隔离铁律**：所有新增规则写成 `.app-music .music-xxx {…}` / `.app-wallpaper .wallpaper-xxx {…}` / `.app-role .role-xxx {…}` 的后代限定形式；**不得**写裸 `.role-*` 全局选择器（商城页有 `.role-card` / `.role-info` 等既有类，会串样式）；不得修改 `--pet-primary` / `--ink` / `--muted` 等 `:root` 全局 token（主题调色系统依赖）。三套画风的母题与既有四套区分见 PRD 4.4，本设计不再复述。

#### 3.2.3 关键子元素 id 命名表（工程师 ↔ QA 对齐契约）

> ⚠️ **id 黑名单**（`companion.html:94-110` 商城页已占用，角色应用**禁止复用**）：`role-name`、`role-level`、`role-bar-fill`、`role-exp`、`role-quote`、`role-meta`、`role-history`、`role-avatar`、`role-avatar-fallback`、`level-track`、`btn-interact`、`section-role`、`role-card`、`role-info`、`role-bar`、`role-interact`。角色应用统一使用 `role-dossier-*` / `role-holo-*` / `role-attr-*` / `role-radar-*` / `role-growth-*` / `role-companion-*` 二级前缀（PRD 的 `role-` 前缀要求据此细化）。

| 应用 | 容器 / id | 用途 | QA / 事件锚点 |
| --- | --- | --- | --- |
| 音乐 | `#app-music` | 全屏层根 | `app()==='music'` |
| 音乐 | `#music-back` | 返回 | `click → navigateBack()` |
| 音乐 | `#music-source-light` | 音源状态灯（`musicPluginList` 有可用插件=琥珀亮） | `data-state="on|off"` |
| 音乐 | `#music-tabs` | 分段 Tab | `button[data-music-tab="local\|online\|playlist\|plugin"]` |
| 音乐 | `#music-pane-local` / `#music-pane-online` / `#music-pane-playlist` / `#music-pane-plugin` | 四个分段容器 | 仅一个不带 `.is-hidden` |
| 音乐 | `#music-dirs` / `#music-add-dir` / `#music-local-list` | 目录 chip / 添加目录 / 曲目列表 | `data-dir` / `data-music-play="<trackId>"` / `data-music-queue` / `data-music-fav` |
| 音乐 | `#music-platform` / `#music-search-input` / `#music-search-btn` / `#music-search-more` / `#music-online-list` | 平台下拉 / 关键词 / 搜索 / 加载更多 / 结果 | `isEnd` 控制 `#music-search-more` 禁用态 |
| 音乐 | `#music-playlist-list` / `#music-playlist-name` / `#music-playlist-create` | 歌单列表 / 新建输入 / 新建按钮 | `data-playlist-id` / `data-playlist-remove` / `data-playlist-track` |
| 音乐 | `#music-plugin-list` / `#music-plugin-add` / `#music-plugin-notice` | 插件卡 / 安装 / 合规说明 | `data-plugin-remove="<platform>"`；说明文本含「版权责任由使用者承担」 |
| 音乐 | `#music-player` `#music-disc` `#music-now-title` `#music-now-artist` `#music-prev` `#music-toggle` `#music-next` `#music-progress` `#music-time` `#music-volume` | 常驻播放条 | `#music-progress` 为可拖拽磁带波形；`#music-time` 用 `formatDuration()` |
| 音乐 | `#music-audio` / `#music-lyrics` / `#music-lyrics-list` / `#music-lyrics-toggle` | 隐藏 `<audio>` / 歌词抽屉 / 行容器 / 展开钮 | 歌词高亮按 `currentTime` 匹配 `[{time,text}]` |
| 音乐 | `#music-hint` | 应用内局部提示（不复用全局 toast） | — |
| 音乐 | `.music-scroll` | 主体滚动容器 | 并入 `companion.css:641/645` 汇总选择器 |
| 壁纸 | `#app-wallpaper` / `#wallpaper-back` / `#wallpaper-active-label` | 全屏层 / 返回 / 「当前：xxx / 未启用」 | `data-mode="off\|html\|video"` |
| 壁纸 | `#wallpaper-search` / `#wallpaper-filters` / `#wallpaper-grid` / `#wallpaper-empty` | 搜索 / 分类 chip / 2 列网格 / 空态 | `button[data-wallpaper-cat="all\|html\|video\|favorite\|builtin"]`；卡片 `data-wallpaper-id` |
| 壁纸 | `#wallpaper-preview` / `#wallpaper-preview-frame` / `#wallpaper-preview-meta` / `#wallpaper-brightness` / `#wallpaper-speed` / `#wallpaper-preview-note` / `#wallpaper-apply` / `#wallpaper-preview-close` | 详情预览浮层 | `#wallpaper-preview-note` **必须含「预览调节，不作用于桌面」**；浮层带 `.is-hidden` |
| 壁纸 | `#wallpaper-add-html` / `#wallpaper-add-video` / `#wallpaper-off` / `#wallpaper-hint` | 底部操作条 + 局部提示 | `wallpaperPick('html'\|'video')` / `wallpaperSet({mode:'off',path:''})` |
| 壁纸 | `.wallpaper-scroll` | 主体滚动容器 | 并入汇总选择器 |
| 角色 | `#app-role` / `#role-dossier-back` / `#role-dossier-id` / `#role-dossier-online` | 全屏层 / 返回 / `DOSSIER / <标识>` / 在线灯 | `app()==='role'` |
| 角色 | `#role-holo` / `#role-holo-img` / `#role-holo-fallback` | 全息立绘舱 / 立绘 / 🐣 回落 | `img.onerror` 回落 emoji，不出现破图 |
| 角色 | `#role-dossier-name` / `#role-dossier-level` / `#role-dossier-exp-bar` / `#role-dossier-exp-text` / `#role-dossier-points` | 身份与属性 HUD | 名称来自 `getState().currentPetName`；`Lv.{level}` / `exp/expToNext` / `points` |
| 角色 | `#role-radar` / `#role-radar-poly` / `#role-attr-list` | 纯 SVG 雷达 / 数据 `<polygon>` / 四维加点 | `button[data-role-attr="power\|agility\|wisdom\|charm"]`；顶点数 4 |
| 角色 | `#role-tabs` / `#role-pane-skin` / `#role-pane-growth` / `#role-pane-companion` | 三分页 | `button[data-role-tab="skin\|growth\|companion"]` |
| 角色 | `#role-skin-builtin` / `#role-skin-custom` / `#role-add` / `#role-editor` / `#role-rename` / `#role-remove` / `#role-style` | 形象墙 / 上传 / 抠图 / 改名 / 删除 / 样式 | 自定义项 `data-role-id="<uuid>"`；内置项禁用改名/删除/样式 |
| 角色 | `#role-growth-checkin` / `#role-growth-streak` / `#role-tasks` | 签到 / 连签 / 每日任务 | `button[data-role-task="chat\|todo\|interact"]`；完成态 `.is-done` |
| 角色 | `#role-companion-level` / `#role-companion-ring` / `#role-companion-items` / `#role-companion-history` | 陪伴区（复用 `currentState`） | 与商城角色卡同源，不另拉数据 |
| 角色 | `#role-status-bar` / `#role-hint` / `.role-scroll` | 底部 `SYNC·LOCAL` 状态条 / 局部提示 / 滚动容器 | 并入汇总选择器 |

---

### 3.3 音乐应用：状态形状、播放队列、歌单与歌词

#### 3.3.1 模块级状态（渲染层内存，不落盘）

```js
// 示意：状态形状（类型注释），非实现代码
let musicTab = 'local';                  // 'local' | 'online' | 'playlist' | 'plugin'
let musicLocal = { dirs: [], tracks: [] };            // ← musicList()
let musicPlugins = [];                               // ← musicPluginList(): [{platform,version,error}]
let musicPlatform = '';                              // 当前选中平台，默认内置「开放音乐·ccMixter」
let musicKeyword = '';
let musicSearchPage = 0;
let musicSearchIsEnd = true;
let musicSearchResults = [];                         // ← musicSearch(): {data:[...], isEnd}
let musicPlaylists = [];                             // ← playlistList(): [{id,name,tracks:[...]}]
let musicLrcLines = [];                              // ← musicLrc().lines 或 musicPluginMedia().lines
// 统一播放队列
let musicQueue = [];        // MusicQueueItem[]
let musicQueueIndex = -1;   // 当前下标，-1 表示空
let musicPlaying = false;
let musicMode = 'loop';     // 'loop' | 'single' | 'shuffle'（播放模式，纯渲染层）
let musicVolume = 0.8;
let musicLyricsOpen = false;
```

**`MusicQueueItem` 形状（本地与在线统一）**：

```js
// 示意
{
  key: 'local:<id>' | 'online:<platform>:<id>',   // 与 playlist 的 key 规则一致，用于去重
  kind: 'local' | 'plugin',                        // 来源；决定取源方式
  id: string,                                     // 本地曲目 id 或在线曲目 id
  title: string, artist: string, album: string,
  platform: string,                                // 仅 kind='plugin' 时有值（= 插件 platform）
  duration: number,                                // 秒；0 表示未知
  artwork: string,                                 // 在线封面 http(s) 或空（仅展示，经 safeHttpUrl 校验）
  hasLrc: boolean,                                 // 仅 kind='local'
  // 注意：不缓存在线直链 url —— 音频直链带时效，播放时按 kind 重新解析
}
```

**取源规则（硬约束）**：

| `kind` | 播放地址来源 | 对应 `buddyAPI` | 失败处理 |
| --- | --- | --- | --- |
| `local` | `buddy://music/<id>`（只读协议，`main/index.js:106-108` 注册表守卫） | 无额外调用；`musicLrc(id)` 取歌词 | 播放失败 → 应用内提示「这首本地音频无法播放，可能已被移动」+ 允许下一首 |
| `plugin` | **仅** `musicPluginMedia(platform, musicItem)` 返回的 `data.url` | `musicPluginMedia` | `unwrap().ok===false` 或 `!data.url` → 中文提示「该音源暂时取不到播放地址，可换平台重试」，**绝不回退到任何硬编码直链 / 搜索结果自带的 `item.url` 兜底直连**（PRD 3.4-5 / P0-3 硬约束；`item.url` 只允许作为 `playlistAddTrack` 的快照字段，播放时仍重新解析） |

> 说明：`musicSearch` 结果自带 `item.url`（`main/music-plugin.js:114` 规范化字段）与 `playlist` 在线曲目的 `track.url`（`main/playlist.js:46`）是**元数据快照**，仅供展示/持久化，**不得作为播放 src**。PRD 附录 A 写「或搜索结果自带的 `item.url` 兜底」，本设计按 P0-3「在线曲目**只**用 `musicPluginMedia` 返回的 `url` 播放」从严执行。

#### 3.3.2 与 `musicPluginMedia` 返回值的对接（精确）

```
musicPluginMedia(platform, musicItem) → unwrap → {ok:true, data:{url, headers, lines}}
  url     : http(s) 直链（main/music-plugin.js:149-166 只放行 http/https）
  headers : object | null（插件可带防盗链头；<audio> 无法自定义请求头，
            实际由 main/index.js:190-202 registerMediaReferer 对 ccmixter.org 统一补 Referer；
            渲染层不处理 headers，仅透传/忽略）
  lines   : [{time:number, text:string}] | null ← 主进程 parseLrc 已解析（main/ipc.js:1117-1127）
```

`currentTrack` 视图（供播放条与 QA 快照）：`{ key, kind, id, title, artist, platform }`（不含 src；src 每次切歌按 `kind` 重新解析）。

**歌词统一结构**：`[{time, text}]`（秒，`time` 升序）；本地来自 `musicLrc(id).lines`，在线来自 `musicPluginMedia(...).lines`。二者合并进同一个 `musicLrcLines`，按 `<audio>.currentTime` 二分/线性查找当前行高亮；无歌词显示「这首还没有歌词」。时长与进度一律用 `formatDuration()`（`ui.js:362`），**禁止 `formatTime()`**。

#### 3.3.3 音乐 API 契约速查（含二次 `ok` 陷阱）

| `buddyAPI` 方法 | 入参 | `unwrap()` 后的 `data` 形状 | 备注 |
| --- | --- | --- | --- |
| `musicList()` | — | `{dirs:string[], tracks:[{id,title,artist,album,hasLrc}]}` | `ipc.js:1057-1060` |
| `musicAddDir()` | — | `{ok:true,dirs,tracks}` / `{ok:false,canceled:true}` / `{ok:false,message}` | **二次判 `data.ok`**；见 C-04 缺陷 |
| `musicRemoveDir(dir)` | `string` | `{ok:true,dirs,tracks}` / `{ok:false,message}` | 二次判 `data.ok` |
| `musicLrc(id)` | `string` | `{lines:[{time,text}] \| null}` | `ipc.js:1063-1066` |
| `musicPluginList()` | — | `[{platform,version,error:string\|null}]` | 加载失败项 `error` 非 null，红字提示 |
| `musicPluginAdd()` | — | `{ok:true,platform,version}` / `{ok:false,message}` / `null`（取消） | 二次判 `data.ok`；父窗口 `getPanelWindow()` |
| `musicPluginRemove(platform)` | `string` | `{ok:true}` / `{ok:false,message}` | 二次判 `data.ok` |
| `musicSearch(platform,keyword,page)` | 3 参，`page` **从 0 起** | `{data:[{platform,id,title,artist,album,artwork,duration,url}], isEnd:boolean}` 或 `null`（插件无 search） | `ipc.js:1094-1102`；`isEnd=false` 才能「加载更多」 |
| `musicPluginMedia(platform,musicItem)` | 2 参 | `{url, headers, lines}` | 见 3.3.2；失败 → `unwrap().ok===false` |
| `playlistList()` | — | `[{id,name,tracks:[Track]}]` | `Track.key = 'local:<id>' \| 'online:<platform>:<id>'` |
| `playlistCreate(name)` | `string ≤30` | `{ok:true,playlist,playlists}` / `{ok:false,message:'已有同名歌单'}` | 二次判 `data.ok` |
| `playlistRemove(id)` | `string` | `{ok:true,playlists}` / `{ok:false,message}` | 二次判 |
| `playlistAddTrack(id,track)` | `(string, Track)` | `{ok:true,playlists}` / `{ok:false,message:'已在歌单中'}` | 二次判；重复收藏由主进程 `key` 去重拒绝 |
| `playlistRemoveTrack(id,key)` | `(string,string)` | `{ok:true,playlists}` / `{ok:false,message}` | 二次判 |

**`playlistAddTrack` 的 `track` 形状**（`main/playlist.js:24-53` 归一化）：

```js
// 本地曲目
{ kind:'local', id, title, artist, album, hasLrc }
// 在线曲目
{ kind:'online', id, title, artist, album, platform, duration, artwork, url }
```

归一化后主进程自动补 `key`；`kind==='online'` 时 `platform` 必填，否则丢弃。

#### 3.3.4 关于 `musicAddDir` 的降级设计（不改变主进程契约）

- **首选（建议主理人确认，见第 9 节 #1）**：`main/index.js:180` 由 `createMusicService({ store })` 改为 `createMusicService({ store, dialog })`（`dialog` 来自文件顶部已解构的 `electron`，或 `require('electron').dialog`）。**只补依赖注入**，不改 `music.js` 任何一行、不改任何 IPC / 通道 / 存档 / 契约，`musicAddDir()` 即可正常工作。
- **若本轮严格禁止改主进程任何文件**：P0-3 的「添加文件夹」按钮改为**降级态** —— 点击后经 `unwrap(window.buddyAPI.musicAddDir())` 得到 `ok:false`，在 `#music-hint` 显示中文引导「当前版本需手动指定音乐目录」，并提供一个路径输入框，经既有 `settingsSet({ music: { dirs: [...] } })` 写入后调 `musicList()` 刷新。⚠️ 此路径属契约外用法（`SETTINGS_SET` handler 未对 `music` 做白名单校验，但 `store.setSettings` 会合并），**不推荐**，且必须在真机验证。
- 无论哪种方案，「移除目录」「曲目列表」「播放」「歌词」四项均不受影响，P0-3 主体可交付。

---

### 3.4 壁纸应用：资源库、localStorage、精确 payload 与回显

#### 3.4.1 资源库条目形状

```js
// 示意：WallpaperItem（渲染层 localStorage 持久化）
{
  id: 'builtin-weather' | 'usr-<hash>',   // 稳定 id，内置项固定首位
  title: '内置天气动态壁纸' | string,      // 展示名，经 escapeHtml
  category: 'builtin' | 'html' | 'video', // 分类白名单
  tags: string[],                          // 标签（渲染层自维护，白名单长度/字符过滤）
  mode: 'off' | 'html' | 'video',          // 与 wallpaperSet 的 mode 对齐
  path: string,                            // 绝对路径；builtin 来自 getState().bundledWallpaper
  builtin: boolean,                        // 内置项不可删除
  favorite: boolean,                       // 收藏态
  addedAt: number
}
```

内置条目固定首位：`{ id:'builtin-weather', title:'内置天气动态壁纸', category:'builtin', tags:['动态','天气','内置'], mode:'html', path: getState().bundledWallpaper, builtin:true, favorite:false }`，缩略预览用**程序化天气插画**（CSS/SVG），不加载外部素材。

#### 3.4.2 localStorage 键与归一化纪律

```
key: 'buddy.wallpaper.library.v1'     // 带版本，便于将来结构升级（对齐 panel/apps.js:11 的 STORAGE_KEY 纪律）
默认值: { version:1, items: [ <仅内置天气壁纸条目> ] }
```

纪律（照抄 `renderer/panel/apps.js:64-106`）：`try/catch` 读 → `JSON.parse` → 非数组/非对象回落默认 → 逐项白名单过滤（`id` 字符串、`mode ∈ off/html/video`、`path` 字符串、`category ∈ builtin/html/video`、`tags` 数组且元素为短字符串、`favorite` 布尔）→ 按 `id` 去重 → 数量上限（建议 200）→ 写入失败退内存兜底（`memoryFallback`）→ **绝不让坏数据打断 UI**。分类 / 标签 / 搜索 / 收藏 / 自定义名全部由此读写，**零 IPC**。

> 「关闭壁纸」`wallpaperSet({mode:'off',path:''})` **不产生资源库条目**，只影响 `activeMode`。

#### 3.4.3 `wallpaperSet` 精确 payload 与硬约束

```js
// 应用到桌面（唯一合法形态）
{ mode: 'html',  path: '<绝对路径>.html|.htm' }
{ mode: 'video', path: '<绝对路径>.mp4|.webm|.m4v|.mov' }
{ mode: 'off',   path: '' }
```

`main/wallpaper.js:145-173`：`WALLPAPER_MODES=['off','html','video']`；非 `off` 时用 `path.extname(filePath)` 校验扩展名 → **绝不能把 `?brightness=…&speed=…` 拼进 `path`**（`extname` 会得到 `.html?…` 而被拒）。亮度 / 速度**只在预览浮层内**作用于 `filter: brightness()` / `<video>.playbackRate`，并在 `#wallpaper-preview-note` 明确标注「**预览调节，不作用于桌面**」（P0 预览级 / P1-1 才落盘，本轮不做）。

#### 3.4.4 当前生效回显（双来源）

1. **初值**：`activateWallpaper()` 时 `unwrap(window.buddyAPI.getState())` → 读 `data.settings.wallpaper`（`{mode,path}`，见 C-06）与 `data.bundledWallpaper`（内置条目路径）。据此设置 `activeMode` / `activePath` 与网格「使用中」角标。
2. **持续回刷**：`bindEvents()` 内注册 `window.buddyAPI.onWallpaperChanged((payload) => …)`，payload = `{mode, path, active}`（`main/wallpaper.js:155,225`）；更新 `#wallpaper-active-label`、卡片 `.is-active` 描边与角标。
3. 订阅只注册一次（与 `onThemeChanged` / `onCompanionNavigate` 同处 `bindEvents()`），回调只做局部重绘，不调 `renderAll()`。

#### 3.4.5 预览安全边界

预览容器 `#wallpaper-preview-frame` 仅在手机窗内、沙箱化、不承载完整交互：HTML 用带 `sandbox` 的 `<iframe>`（禁止 `allow-scripts` / `allow-top-navigation` / `allow-popups`）或**程序化占位卡**（P0 推荐，规避 `file://` 协议限制导致的破图）；视频用 `<video muted playsinline>` 首帧或占位色块；任何加载失败回落到程序化占位，不出现破图。禁止导航与新开窗口（对齐 `main/wallpaper.js:134-135` 的 `will-navigate` 拦截 + `setWindowOpenHandler deny`）。完整交互以桌面壁纸窗为准。

---

### 3.5 角色应用：档案来源、雷达映射与 action 映射

#### 3.5.1 `roleProgress()` 真实返回形状（C-01，重点）

```js
// roleProgress(id?) → unwrap → data = get() 视图（main/role-progress.js:207-235）
{
  id: string,                  // 角色档案 key：user:<uuid> 的 uuid / 内置皮肤名 / 'rich-cat'
  level: number,               // 1..999
  exp: number,                 // 当前级已积累经验
  expToNext: number,           // = level * 100（升级阈值，渲染经验条用）
  points: number,              // 可分配属性点
  attrs: { power: number, agility: number, wisdom: number, charm: number },  // 四维，严格这四个键
  checkin: {
    lastCheckin: string,       // 'YYYY-MM-DD' 或 ''
    streak: number,            // 连续签到天数（注意：不是 companion 的 streak）
    total: number,             // 累计签到次数（注意：不是 totalCheckins）
    checkedToday: boolean      // lastCheckin === today
  },
  tasks: [                     // 固定 3 项，顺序 chat / todo / interact
    { id: 'chat',     reward: 10, done: boolean },
    { id: 'todo',     reward: 10, done: boolean },
    { id: 'interact', reward: 10, done: boolean }
  ],
  today: string                // 'YYYY-MM-DD'
}
```

> ⚠️ PRD 附录 A 的 `{lastCheckin,streak,totalCheckins,tasks}` 是 `freshProfile()` 的**落盘形状**（`role-progress.js:60-71`），**不是 API 返回形状**。工程师与 QA 快照一律按上面的 `get()` 视图。

`resolveProgressId`（`ipc.js:781-788`）：显式传 `id` 优先；否则从 `appearance.skin` 解析 `user:<uuid>`；内置形象用皮肤名作档案 key。`roleProgress()` / `roleAllocate(attr)` / `roleCheckin()` / `roleTaskDone(taskId)` 均可**省略 id**，主进程自动解析当前角色 → 角色应用默认全部省略 `id`，保证「当前形象 = 当前档案」。

#### 3.5.2 四维雷达（纯 SVG）数值映射

- 维度顺序固定 `['power','agility','wisdom','charm']`（对应 `ATTRS`，`role-progress.js:25`），标签「力量 / 敏捷 / 智慧 / 魅力」。
- 角度 `θ_i = -90° + i * 90°`（上 / 右 / 下 / 左），中心 `(cx,cy)`、外半径 `R`。
- 归一化：`norm = Math.max(10, power, agility, wisdom, charm, 10)`（下限 10 避免全 0 时塌缩成一点）；`r_i = R_MIN + (R - R_MIN) * clamp(attrs[key] / norm, 0, 1)`。
- 顶点：`x_i = cx + r_i*cos(θ_i)`，`y_i = cy + r_i*sin(θ_i)`；用 `<polygon id="role-radar-poly" points="…">` 绘制数据面，另有 3~4 圈网格 `<polygon>` + 4 条轴线 + 4 个顶点「＋」按钮（`data-role-attr`）。
- **零外部图表库**；每次 `roleAllocate()` 成功后用返回的 `data.attrs` 重算 `points` 并只更新 `<polygon points>`，不重建整个 SVG。

#### 3.5.3 数据来源与 action 映射

| UI 区域 | 数据来源 | `buddyAPI` 方法 | 返回 / 副作用 |
| --- | --- | --- | --- |
| 身份条（名称 / Lv / 经验 / 属性点） | `getState().currentPetName` + `roleProgress()` | `getState()` `roleProgress()` | `Lv.{level}`、`exp/expToNext`、`points` |
| 全息立绘舱 | `getState().settings.appearance.skin` | `getState()` `setAppearance()` `onAppearanceChanged()` | 内置 `buddy://app/pet/skins/<skin>.png`；自定义 `buddy://userdata/user-roles/<uuid>.png`；`onerror` 回落 🐣 |
| 四维雷达 + 加点 | `roleProgress().attrs` | `roleAllocate(attr)` | 返回 **`get()` 视图**（不是 `{ok:…}`）；失败（无属性点）→ `unwrap().ok===false`，中文提示 |
| 签到（当日幂等） | `roleProgress().checkin` | `roleCheckin()` | `{ok:true, already:boolean, profile:<get()视图>}`；主进程 `performCheckin` 还会**顺带触发陪伴系统签到发纪念物**（`ipc.js:803-815`），两条路径各自按日期幂等 |
| 每日任务 3 项 | `roleProgress().tasks` | `roleTaskDone(taskId)` | `{ok:true, already:boolean, profile:<get()视图>}`；`taskId ∈ chat/todo/interact` |
| 形象墙（内置 + 自定义） | `IMAGE_SKINS`（`companion.js:30`）+ `roleList()` | `roleList()` | `UserRole[] = {id,name,createdAt,bytes,source,previousSkin,style}`；**不含图片 URL**，按 `buddy://userdata/user-roles/<id>.png` 拼（C-09） |
| 上传角色 | `<input type="file">` + FileReader | `roleAdd({dataUrl,name,source:'original',previousSkin})` | `dataUrl` 必须匹配 `DATA_URL_RE`（png/jpeg/webp base64，≤10MB）；`previousSkin` 取当前内置皮肤名 |
| 抠图入口 | FileReader → dataURL | `roleEditorOpen(dataUrl)` + **`onRoleEditorResult(callback)`** | ⚠️ PRD 附录 A 漏列 `onRoleEditorResult`（`preload.js:188` 已暴露）；回传 PNG dataURL 后再 `roleAdd()` |
| 改名 / 删除 / 样式 | `roleList()[].id`（**仅 UUID**） | `roleRename(id,name)` `roleRemove(id)` `roleStyleSet(id,style)` | 内置立绘禁用这三个按钮（`ipc.js:702/718/745` 的 `UUID_RE` 校验会拒绝） |
| 应用形象 | 选中项 id | `setAppearance({type:'2d', skin, model:'', style3d: DEFAULT_STYLE3D})` | `ipc.js:653-680`：`type` 必填且 ∈ `['2d','3d']`、`skin` 必须过 `validSkin()`；自定义角色传 `skin:'user:<uuid>'`；切换后 `onAppearanceChanged` 广播，立绘舱即时换图 |
| 陪伴区（好感度 / 进度环 / 纪念物 / 互动历史） | **`currentState`（`companionAction('state')` 缓存的同一份 state）** | **不另拉数据** | 与商城角色卡一致：`level.name` / `level.progress` / `affection` / `items` / `history` / `streak` / `checkinDays` / `giftsGiven`；仅当 `currentState` 为空时兜底 `act('state')` |

> 陪伴区复用的 `currentState` 由 `act()`（`companion.js:110-119`）在每次陪伴动作成功后更新、`bootstrap()` 初始化；**不得在 `activateRole()` 里再调一次 `companionAction('state')`**（PRD P0-5 验收点「同一份 state」）。

---

### 3.6 QA 观测钩子：`music()` / `wallpaper()` / `role()` 只读快照

在 `window.__buddyCompanion`（`companion.js:1757-1777`）的 `Object.freeze({…})` 中**追加 3 个键**，既有 19 个键逐字保留。三个函数返回**纯数据快照**（可 `JSON.stringify`），不含 DOM 节点 / 函数 / `<audio>` 对象，供 CDP 真机断言。

```js
// 示意：返回字段（非实现代码）
music: () => ({
  activeTab: 'local'|'online'|'playlist'|'plugin',
  pluginCount: number,          // musicPluginList().length
  platform: string,             // 当前选中平台
  keyword: string,
  searchPage: number,           // 从 0 起
  searchIsEnd: boolean,
  searchCount: number,          // musicSearchResults.length
  localDirCount: number,
  localTrackCount: number,
  playlistCount: number,
  queueLength: number,
  queueIndex: number,           // -1 为空
  current: { key, kind, id, title, artist, platform } | null,
  playing: boolean,
  mode: 'loop'|'single'|'shuffle',
  lrcLineCount: number,
  lyricsOpen: boolean
}),

wallpaper: () => ({
  libraryCount: number,
  builtinCount: number,         // 应为 1
  favorites: number,
  category: 'all'|'html'|'video'|'favorite'|'builtin',
  query: string,
  activeMode: 'off'|'html'|'video',
  activePath: string,
  active: boolean,
  previewOpen: boolean,
  previewBrightness: number,    // 0.3..2，默认 1
  previewSpeed: number,         // 0.25..4，默认 1
  storageKey: 'buddy.wallpaper.library.v1'
}),

role: () => ({
  tab: 'skin'|'growth'|'companion',
  profileId: string,            // roleProgress().id
  level: number, exp: number, expToNext: number, points: number,
  attrs: { power: number, agility: number, wisdom: number, charm: number },
  checkin: { lastCheckin: string, streak: number, total: number, checkedToday: boolean },
  tasks: [{ id: string, reward: number, done: boolean }],
  roleCount: number,            // roleList().length（自定义角色数）
  currentSkin: string,
  builtinSkinCount: number,     // 应为 4
  radarVertices: number,        // 应为 4
  companionAffection: number,   // currentState.affection
  companionLevel: string        // currentState.level.name
})
```

「一应用一快照」的可扩展形态：将来追加 `dungeon()` 不需改钩子框架（地牢扩展点 #4）。

### 3.7 数据结构与接口类图（Mermaid）

```mermaid
classDiagram
    class PhoneAppDir {
        +String id
        +String name
        +String glyph
        +String color
        +String kind
        +String view
        +String desc
        +Boolean system
    }
    class CompanionState {
        +Number affection
        +Object level
        +Array items
        +Array history
        +Object phone
        +String today
    }
    class CompanionService {
        +state() CompanionState
        +installApp(appId) Object
        +moveApp(appId, slot) Object
        +removeApp(appId) Object
    }
    class CompanionRouter {
        +Array PHONE_APPS
        +String activeApp
        +Array appStack
        +openPhoneApp(appId, options) void
        +closePhoneApp() void
        +navigateBack() void
        +clearToast() void
        +syncAppClock(time) void
    }
    class MusicQueueItem {
        +String key
        +String kind
        +String id
        +String title
        +String artist
        +String platform
        +Number duration
        +Boolean hasLrc
    }
    class MusicController {
        +String musicTab
        +Array musicQueue
        +Number musicQueueIndex
        +Boolean musicPlaying
        +Array musicLrcLines
        +activateMusic() void
        +searchOnline() void
        +enqueue(item) void
        +playAt(index) void
        +resolveSrc(item) String
        +renderLyrics() void
    }
    class WallpaperItem {
        +String id
        +String title
        +String category
        +Array tags
        +String mode
        +String path
        +Boolean builtin
        +Boolean favorite
    }
    class WallpaperController {
        +Array wallpaperLibrary
        +String wallpaperCategory
        +String activeMode
        +Boolean previewOpen
        +loadLibrary() void
        +saveLibrary() void
        +apply(item) void
        +onChanged(payload) void
    }
    class RoleProfile {
        +String id
        +Number level
        +Number exp
        +Number expToNext
        +Number points
        +Object attrs
        +Object checkin
        +Array tasks
        +String today
    }
    class RoleController {
        +RoleProfile roleProfile
        +Array roleListCache
        +String roleTab
        +activateRole() void
        +drawRadar() void
        +allocate(attr) void
        +checkin() void
        +completeTask(taskId) void
    }
    class QaSnapshot {
        +music() Object
        +wallpaper() Object
        +role() Object
    }
    class BuddyApiFacade {
        +getState() Promise
        +musicList() Promise
        +musicPluginMedia(platform, item) Promise
        +wallpaperSet(payload) Promise
        +roleProgress(id) Promise
        +roleAllocate(attr, id) Promise
        +companionAction(action, payload) Promise
        +unwrap(promise) Promise
    }

    CompanionService "1" --> "11" PhoneAppDir : 下发 phone.apps
    CompanionRouter ..> CompanionState : 读取 phone.apps
    CompanionRouter "1" *-- "7" PhoneAppDir : 白名单显隐
    MusicController "1" *-- "0..*" MusicQueueItem : 统一队列
    WallpaperController "1" *-- "0..*" WallpaperItem : localStorage 资源库
    RoleController "1" --> "1" RoleProfile : 消费 get() 视图
    RoleController ..> CompanionState : 陪伴区复用同一份 state
    QaSnapshot ..> MusicController : 只读快照
    QaSnapshot ..> WallpaperController : 只读快照
    QaSnapshot ..> RoleController : 只读快照
    MusicController ..> BuddyApiFacade : 仅经 buddyAPI
    WallpaperController ..> BuddyApiFacade : 仅经 buddyAPI
    RoleController ..> BuddyApiFacade : 仅经 buddyAPI
```

---

## 4. 程序调用流程

> 下列时序图与步骤均标出**具体 `buddyAPI` 方法名**；`unwrap()` 统一解包，凡 service 自带 `ok` 字段处已标注「二次判 `data.ok`」。

### 4.1 音乐：搜索 → 取媒体地址 → 入队 → 播放 → 歌词

```mermaid
sequenceDiagram
    actor U as 用户
    participant V as #app-music / MusicController
    participant A as window.buddyAPI
    participant S as 主进程 service
    participant AU as #music-audio

    U->>V: 进入音乐 (openPhoneApp('music'))
    V->>A: musicPluginList()
    A->>S: MUSIC_PLUGIN_LIST
    S-->>V: [{platform,version,error}]
    V->>A: musicList()
    A->>S: MUSIC_LIST
    S-->>V: {dirs,tracks}
    V->>A: playlistList()
    A->>S: PLAYLIST_LIST
    S-->>V: [{id,name,tracks}]
    V->>A: getState()（可选，读 bundledWallpaper 无关，此处用于 net 状态灯）
    V-->>U: 渲染四分段 + 平台下拉（默认内置 ccMixter）

    U->>V: 切「在线音源」→ 输入关键词 → 搜索 (page=0)
    V->>A: musicSearch(platform, keyword, 0)
    A->>S: MUSIC_SEARCH
    S-->>V: {data:[MusicItem], isEnd}
    V-->>U: 结果列表；isEnd=false 才启用「加载更多」
    U->>V: 点「加载更多」(page=1,2…)
    V->>A: musicSearch(platform, keyword, page)
    S-->>V: 追加结果

    U->>V: 点某结果「播放」→ enqueue(item) → playAt(index)
    V->>A: musicPluginMedia(platform, musicItem)
    A->>S: MUSIC_PLUGIN_MEDIA（host.media + host.lyric + parseLrc）
    S-->>V: {url, headers, lines}
    alt unwrap().ok === true 且 data.url 存在
        V->>AU: src = data.url ; play()
        V->>V: musicLrcLines = data.lines || []
        V-->>U: 播放条 + 歌词抽屉逐行高亮
    else 取源失败
        V-->>U: #music-hint「该音源暂时取不到播放地址，可换平台重试」
        Note over V: 禁止回退到硬编码直链 / item.url 直连
    end

    U->>V: 本地曲目「播放」
    V->>AU: src = buddy://music/<id> ; play()
    V->>A: musicLrc(id)
    A->>S: MUSIC_LRC
    S-->>V: {lines:[{time,text}] | null}
    V-->>U: 时间轴高亮（无歌词显示「这首还没有歌词」）

    U->>V: 「收藏进歌单」
    V->>A: playlistAddTrack(id, track)
    A->>S: PLAYLIST_ADD_TRACK（key 去重）
    S-->>V: {ok:true,playlists} 或 {ok:false,message}
    Note over V: 二次判 data.ok；'已在歌单中' 显示中文提示
    V->>A: playlistList()
    S-->>V: 最新歌单 → 局部重绘
```

**有序步骤（工程师实现顺序）**

1. `openPhoneApp('music')` → `activateMusic()`：`Promise.all` 拉 `musicPluginList()` / `musicList()` / `playlistList()`（均经 `unwrap()`），填充四分段缓存；默认平台取插件列表中内置 `开放音乐·ccMixter`（若不存在则取第一个 `error===null` 的 `platform`）。
2. 搜索：`musicSearch(platform, keyword, page)`，`page` 从 0 起；`data.isEnd` 控制 `#music-search-more`；结果为空显示 PRD 指定空态文案。
3. 入队：把 `MusicItem` 或本地 `track` 归一化为 `MusicQueueItem`（`kind:'plugin'|'local'`、`key` 去重），追加进 `musicQueue`。
4. 播放：`playAt(index)` 按 `kind` 分流取源（上表）；`<audio>` 的 `timeupdate` 驱动进度条与歌词高亮；`ended` 按 `musicMode` 决定下一首。
5. 歌词：`musicLrc(id)`（本地）/ `musicPluginMedia(...).lines`（在线）→ 统一 `musicLrcLines`，`formatDuration()` 格式化时间。
6. 插件管理：`musicPluginAdd()`（系统对话框）→ 二次判 `data.ok` → `musicPluginList()` 刷新；`musicPluginRemove(platform)` 同理；合规说明常驻 `#music-plugin-notice`。
7. 目录管理：`musicAddDir()` / `musicRemoveDir(dir)` → 二次判 `data.ok` → `musicList()` 刷新（注意 C-04 缺陷）。

### 4.2 壁纸：选资源 → 应用 → 回显

```mermaid
sequenceDiagram
    actor U as 用户
    participant V as #app-wallpaper / WallpaperController
    participant L as localStorage
    participant A as window.buddyAPI
    participant S as 主进程 wallpaper service
    participant D as 桌面壁纸窗

    U->>V: 进入壁纸 (openPhoneApp('wallpaper'))
    V->>L: loadLibrary('buddy.wallpaper.library.v1')
    L-->>V: 归一化后的 items（坏数据回落默认，内置条目固定首位）
    V->>A: getState()
    A->>S: APP_GET_STATE
    S-->>V: {bundledWallpaper, settings:{wallpaper:{mode,path}}, ...}
    V->>V: 用 settings.wallpaper 设 activeMode/activePath 初值
    V->>A: onWallpaperChanged(cb)（bindEvents 内只注册一次）
    V-->>U: 2 列网格 + 分类 chip + 「使用中」角标

    U->>V: 搜索 / 分类 / 标签 / 收藏
    V->>L: 收藏态写回（白名单过滤 + 去重）
    V-->>U: 局部重绘网格

    U->>V: 点卡片 → 打开预览浮层
    V-->>U: 程序化占位 / 沙箱 iframe / muted video 首帧
    U->>V: 拖亮度 / 速度滑杆
    V->>V: 仅作用于预览容器 filter / playbackRate
    V-->>U: #wallpaper-preview-note「预览调节，不作用于桌面」

    U->>V: 点「应用到桌面」
    V->>A: wallpaperSet({mode, path})
    A->>S: WALLPAPER_SET → setWallpaper(payload)
    S->>S: WALLPAPER_MODES 校验 + path.extname 校验 + 文件存在校验
    S->>D: loadFile / loadFile(query) + ready-to-show + attachWindow
    S->>S: store.setSettings({wallpaper:{mode,path}})
    S-->>A: emit WALLPAPER_CHANGED {mode,path,active:true}
    A-->>V: onWallpaperChanged(payload)
    V-->>U: 更新「当前：xxx」+ 冰蓝描边 + 使用中角标

    U->>V: 点「＋添加网页/视频壁纸」
    V->>A: wallpaperPick('html'|'video')
    A->>S: WALLPAPER_PICK → dialog.showOpenDialog(getPanelWindow(), …)
    S-->>V: 绝对路径字符串 或 null（取消）
    V->>L: 归一化后追加 WallpaperItem 并持久化
    V-->>U: 网格新增卡片

    U->>V: 点「关闭壁纸」
    V->>A: wallpaperSet({mode:'off', path:''})
    S-->>A: WALLPAPER_CHANGED {mode:'off',path:'',active:false}
    V-->>U: 全部角标清除，标签显示「未启用」
```

**有序步骤要点**：`wallpaperSet` 的 payload **只有 `{mode,path}` 两个键**；亮度/速度**不进 payload、不拼 path query**；初次进入必须读 `getState().settings.wallpaper`（C-06）；`onWallpaperChanged` 只做局部重绘，不调 `renderAll()`。

### 4.3 角色：加载档案 → 加点 / 签到 / 任务 → 刷新

```mermaid
sequenceDiagram
    actor U as 用户
    participant V as #app-role / RoleController
    participant A as window.buddyAPI
    participant S as 主进程 service
    participant C as currentState（陪伴）

    U->>V: 进入角色 (openPhoneApp('role'))
    V->>A: roleProgress()（省略 id，主进程 resolveProgressId）
    A->>S: ROLE_PROGRESS_GET
    S-->>V: get() 视图 {id,level,exp,expToNext,points,attrs,checkin,tasks,today}
    V->>A: roleList()
    A->>S: ROLE_LIST
    S-->>V: UserRole[]（无图片 URL，按 user-roles/<id>.png 拼）
    V->>A: getState()
    A->>S: APP_GET_STATE
    S-->>V: {currentPetName, currentRoleStyle, settings.appearance}
    V->>C: 直接读 currentState（不另拉 companionAction('state')）
    V-->>U: 全息立绘舱 + 身份条 + 四维雷达 + 三分页 + 陪伴区

    U->>V: 点某顶点「＋」(data-role-attr)
    V->>A: roleAllocate(attr)（省略 id）
    A->>S: ROLE_PROGRESS_ALLOCATE → allocate(id, attr)
    alt points > 0
        S-->>V: 更新后的 get() 视图（points-1, attrs[attr]+1）
        V->>V: drawRadar() 只更新 polygon points + 属性点余额
    else 无属性点
        S-->>A: 抛错「没有可用的属性点…」
        A-->>V: unwrap().ok === false
        V-->>U: #role-hint 中文提示
    end

    U->>V: 点「每日签到」
    V->>A: roleCheckin()（省略 id）
    A->>S: ROLE_PROGRESS_CHECKIN → performCheckin
    S->>S: progressService.checkin() + companionService.checkin()（发纪念物）
    S-->>V: {ok:true, already, profile:<get()视图>}
    V-->>U: 连签 streak / 累计 total / 已签幂等提示；陪伴区纪念物同步

    U->>V: 点每日任务 (data-role-task)
    V->>A: roleTaskDone(taskId)（省略 id）
    A->>S: ROLE_PROGRESS_TASK_DONE → completeTask
    S-->>V: {ok:true, already, profile:<get()视图>}
    V-->>U: 完成态点亮 + 经验条 / 等级刷新

    U->>V: 选形象 → 点「应用」
    V->>A: setAppearance({type:'2d', skin, model:'', style3d:DEFAULT_STYLE3D})
    A->>S: APPEARANCE_SET（validSkin 白名单校验）
    S-->>A: emit APPEARANCE_CHANGED
    A-->>V: onAppearanceChanged(cb)（bindEvents 内已注册）
    V-->>U: 立绘舱即时换图；失败回落 🐣
```

**有序步骤要点**：所有养成动作**省略 `id`**（主进程按当前形象解析）；`roleAllocate` 返回 `get()` 视图、`roleCheckin`/`roleTaskDone` 返回 `{ok,already,profile}`（二次判 `data.ok`）；陪伴区**只读 `currentState`**；`setAppearance` 的 `type` 必填；内置立绘禁用 `roleRename/Remove/StyleSet`。

### 4.4 路由与初始化流程（补充）

```
bootstrap()（companion.js:1723-1745，不改）
  ├─ unwrap(companionAction('state', {})) → currentState
  ├─ unwrap(getState()) → petName / petAppearance / todoCategories
  ├─ renderAll()  ← 不追加三应用渲染
  └─ unwrap(themeSet({})) / loadWeather()

bindEvents()（一次性，新增三段委托 + 两个订阅）
  ├─ onWallpaperChanged(cb) → 壁纸回显
  ├─ onAppearanceChanged(cb) → 角色立绘舱换图（与既有 onThemeChanged 并列）
  ├─ #app-music / #app-wallpaper / #app-role 内各段事件委托
  └─ $$('.app-gesture') 既有委托自动覆盖新三页（无需新增）

点桌面图标 → openAppById(appId)
  ├─ app.kind === 'app' → openPhoneApp(appId)   ← 新三应用走这里（不再 openPanel）
  ├─ app.kind === 'store' → openStore()
  └─ 其余 kind 分支保留（panel / tool / editor），本轮无调用者

openPhoneApp(appId) → clearToast() → 遍历 PHONE_APPS(7) 显隐 → dataset.app → activate* 分发
  ├─ 'store' → renderStore()          （既有）
  ├─ 'chat' → activateChat()          （既有）
  ├─ 'todo' → activateTodo()          （既有）
  ├─ 'settings' → activateSettings()  （既有）
  ├─ 'music' → activateMusic()        （新增，T02）
  ├─ 'wallpaper' → activateWallpaper()（新增，T03）
  └─ 'role' → activateRole()          （新增，T04）

navigateBack()：设置二级页优先 →（新增）应用内浮层优先（歌词抽屉 / 壁纸预览）→ appStack 回退 → closePhoneApp()
```

---

# Part B · 任务分解

## 5. 任务列表（有序、含依赖、粒度到「文件 + 具体函数 / DOM / CSS 块」）

> **共 5 个任务**（硬上限），T01 为基础设施层；T02/T03/T04 **仅依赖 T01**、彼此独立（分别向同一组 3 个文件的不同区块追加，互不覆盖）；T05 为集成与验收。三个应用任务只**定义**激活器与渲染函数，**不接入 `openPhoneApp` 分发**（统一由 T05 接入），以便工程师一次性批量写完所有文件。

### T01 · 基础设施：版本、数据层路由、渲染层白名单、必改断言

| 项 | 内容 |
| --- | --- |
| **优先级** | P0 |
| **依赖** | 无 |
| **源文件** | `package.json`、`main/companion.js`、`renderer/companion/companion.js`、`test/companion.test.js`、`qa-smoke/companion-smoke.mjs`（工作区根） |

**具体改动点**

1. `package.json:3` → `2.2.0`。
2. `main/companion.js:107-110` → 三项 `kind:'app'` + `view===id` + 新 `desc`（字面量见 3.1.1）；`:92-99` 注释补「下载应用也可为 app」与地牢扩展点说明；**其余逐字不动**。
3. `renderer/companion/companion.js`：
   - `:22` `PHONE_APPS` → 7 项（3.1.2）；
   - `:25` `APP_VERSION` → `'2.2.0'`；
   - `:15-17` import 行**增补 `formatDuration`**（不改既有 import 名与顺序语义，避免破坏 `:623-634` 静态契约）；
   - `:362-374` `openAppById()` 函数体**逐字保留**，仅在上/下方加 `// deprecated: kind==='panel' 分支已无调用者，保留供静态契约` 注释；
   - `:1757-1777` QA 钩子对象**先追加 3 个占位键** `music: () => ({}), wallpaper: () => ({}), role: () => ({})`（T02/T03/T04 各自把实现体替换为真实快照，T05 复核字段）。
4. `test/companion.test.js`：
   - **必改 A** `:559-560`：由 `PHONE_DOWNLOAD_APPS.every(app => app.kind !== 'app')` 改为「`music/wallpaper/role` 三项 `kind==='app'` 且 `view===id`；其余四项 `kind !== 'app'`」；
   - **必改 B** `:639-640`：`'2.1.0'` → `'2.2.0'`（两处）；`:641` `setKv('版本', APP_VERSION)` 断言保留；
   - `:646-649` QA 钩子键列表**追加** `'music:'`、`'wallpaper:'`、`'role:'` 三个断言。
5. `qa-smoke/companion-smoke.mjs`（工作区根）：
   - **必改 C** `:460` `includes('2.1.0')` → `'2.2.0'`；`:462` 用例名改为「关于二级页显示版本 2.2.0 与第三方署名」。

**验收**：`node --test test/companion.test.js` 通过；`Object.values(IPC).length===79` 仍绿；`PHONE_APPS.length===11`；`APP_VERSION` 与 `pkg.version` 一致；冒烟原 58/58 全绿。

---

### T02 · 音乐应用「琥珀点唱机」

| 项 | 内容 |
| --- | --- |
| **优先级** | P0 |
| **依赖** | **T01** |
| **源文件** | `renderer/companion/companion.html`、`renderer/companion/companion.css`、`renderer/companion/companion.js` |

**具体改动点**

- `companion.html`：在 `#app-settings` 之后追加 `#app-music` 完整块（骨架见 3.2.1，id 表见 3.2.3）：`.app-status` + `[data-app-time]`、`#music-back`、`#music-source-light`、`#music-tabs`(4 × `data-music-tab`)、`.music-scroll` 内 4 个 `.music-pane`、`#music-player`、`#music-lyrics`、`<audio id="music-audio">`、`.app-gesture`(3 × `data-app-nav`)。
- `companion.css`：追加 `.app-music` 命名空间块 —— 深可可底 / 琥珀金 / 奶油字 / 1px 铜线 / 噪点；旋转黑胶 `#music-disc`（`@keyframes`）、唱臂、磁带式 `#music-progress`、跳动频谱柱（纯 CSS/JS 柱高）、4 段 Tab 琥珀下划线、歌词抽屉上滑动画；`.music-scroll` **追加进 `:641` 与 `:645-651` 汇总隐藏滚动条选择器**；`@media (prefers-reduced-motion)` 既有规则覆盖新动画（无需改动）。
- `companion.js`：
  - 新增模块级状态（3.3.1）与 `MusicQueueItem` 归一化函数；
  - 新增 `activateMusic()` / `renderMusicTabs()` / `renderMusicLocal()` / `renderMusicOnline()` / `renderMusicPlaylists()` / `renderMusicPlugins()` / `renderMusicPlayer()` / `renderMusicLyrics()` / `enqueueMusicItem()` / `playMusicAt()` / `resolveMusicSrc()`；
  - `bindEvents()` 内追加「音乐」事件委托段：Tab 切换、目录增删、搜索与加载更多、结果播放/收藏、歌单新建/删除/移除曲目、插件安装/卸载、播放条控制、进度拖拽、音量、歌词抽屉；
  - 全部动态文本经 `escapeHtml()`；全部返回值经 `unwrap()` + 二次判 `data.ok`（3.3.3）；时长用 `formatDuration()`；
  - 在线播放**只**用 `musicPluginMedia(platform, musicItem)` 的 `data.url`；取源失败写 `#music-hint`，**不回退硬编码直链**；
  - 把 T01 的 `music: () => ({})` 替换为 3.6 的完整快照实现；
  - **不修改** `openPhoneApp()` 的 activate 分发（留给 T05）、不修改 `renderAll()`。

**验收**：四分段均可打开且数据来自真实 API；`buddy://music/<id>` 可播；歌单可混合 `local`/`online` 且重复收藏被拒；`musicPluginMedia` 的 `lines` 驱动歌词高亮；插件页含合规说明；零硬编码 http(s) 直链。

---

### T03 · 壁纸应用「光栅画廊」

| 项 | 内容 |
| --- | --- |
| **优先级** | P0 |
| **依赖** | **T01** |
| **源文件** | `renderer/companion/companion.html`、`renderer/companion/companion.css`、`renderer/companion/companion.js` |

**具体改动点**

- `companion.html`：追加 `#app-wallpaper` 块 —— `.app-status` + `[data-app-time]`、`#wallpaper-back` / `#wallpaper-active-label`、`#wallpaper-search` / `#wallpaper-filters`(5 × `data-wallpaper-cat`)、`.wallpaper-scroll` 内 `#wallpaper-grid` + `#wallpaper-empty`、`#wallpaper-preview` 浮层（含 `#wallpaper-brightness` / `#wallpaper-speed` / `#wallpaper-preview-note` / `#wallpaper-apply` / `#wallpaper-preview-close`）、底部操作条 `#wallpaper-add-html` / `#wallpaper-add-video` / `#wallpaper-off` / `#wallpaper-hint`、`.app-gesture`。
- `companion.css`：追加 `.app-wallpaper` 命名空间块 —— 冰白底 / 冰蓝高亮 / 深墨蓝字 / 极细灰蓝线、2 列大图卡片 1px 边框、大面积留白、悬浮横向光斑扫过（纯 CSS）、`.is-active` 冰蓝描边 + 「使用中」角标、程序化内置天气插画、预览浮层；`.wallpaper-scroll` 并入汇总隐藏滚动条选择器。
- `companion.js`：
  - 新增 `WALLPAPER_LIBRARY_KEY = 'buddy.wallpaper.library.v1'`、默认值（仅内置天气条目）、`loadWallpaperLibrary()` / `saveWallpaperLibrary()`（白名单过滤 / 去重 / 坏数据回落 / 内存兜底，对齐 `panel/apps.js:64-106`）；
  - 新增 `activateWallpaper()`（`getState()` 读 `bundledWallpaper` + `settings.wallpaper` 初值）、`renderWallpaperGrid()` / `renderWallpaperFilters()` / `openWallpaperPreview()` / `closeWallpaperPreview()` / `applyWallpaper()`；
  - `bindEvents()` 内追加「壁纸」委托段 + **一次性** `window.buddyAPI.onWallpaperChanged(cb)` 订阅（回刷 `#wallpaper-active-label` / `.is-active`）；
  - `wallpaperSet` payload 严格 `{mode,path}`；`off` 时 `path:''`；**亮度/速度只作用于预览容器**（`filter` / `playbackRate`）且 `#wallpaper-preview-note` 标注「预览调节，不作用于桌面」；
  - `wallpaperPick('html'|'video')` 返回绝对路径后入网格并持久化；取消（`null`）不报错；
  - 预览沙箱化 / 禁止导航 / 失败回落程序化占位；
  - 把 `wallpaper: () => ({})` 替换为 3.6 完整快照；
  - **不改** `renderAll()` / `openPhoneApp()` 分发。

**验收**：网格至少含 1 个内置动态壁纸；分类/标签/搜索/收藏/预览/应用/关闭均可用；`onWallpaperChanged` 回刷生效态；localStorage 坏数据不崩 UI；`wallpaperSet` 不含任何第三键或 path query。

---

### T04 · 角色应用「全息档案」

| 项 | 内容 |
| --- | --- |
| **优先级** | P0 |
| **依赖** | **T01** |
| **源文件** | `renderer/companion/companion.html`、`renderer/companion/companion.css`、`renderer/companion/companion.js` |

**具体改动点**

- `companion.html`：追加 `#app-role` 块 —— `.app-status` + `[data-app-time]`、`#role-dossier-back` / `#role-dossier-id` / `#role-dossier-online`、`#role-holo` + `#role-holo-img` + `#role-holo-fallback`、身份 HUD（`#role-dossier-name` / `#role-dossier-level` / `#role-dossier-exp-bar` / `#role-dossier-exp-text` / `#role-dossier-points`）、`#role-radar`（内联 `<svg>` + `#role-radar-poly` + `#role-attr-list` 4 × `data-role-attr`）、`#role-tabs` + 三个 pane、形象墙 / 养成 / 陪伴区 id（3.2.3）、`#role-status-bar` / `#role-hint`、`.app-gesture`。**严格遵守 id 黑名单（C-10）**。
- `companion.css`：追加 `.app-role` 命名空间块 —— 紫黑近黑底 / 霓虹青 / 品红 / 冷白字、六边形底纹、缓慢下移扫描线（`@keyframes`）、旋转投影环、发光数据条、四角定位框、等宽数字、SVG 雷达网格与数据面样式；所有选择器写成 `.app-role .role-*` 后代限定；`.role-scroll` 并入汇总隐藏滚动条选择器。
- `companion.js`：
  - 新增 `roleProfile` / `roleListCache` / `roleTab` 状态；
  - 新增 `activateRole()`（`Promise.all` 拉 `roleProgress()` / `roleList()` / `getState()`；陪伴区**只读 `currentState`**）、`drawRoleRadar()`（3.5.2 公式，纯 SVG，只更新 `<polygon points>`）、`renderRoleSkins()` / `renderRoleGrowth()` / `renderRoleCompanion()` / `renderRoleHud()`；
  - `bindEvents()` 内追加「角色」委托段 + **一次性** `window.buddyAPI.onAppearanceChanged(cb)` 订阅（换图 + 失败回落 🐣）；
  - 加点 `roleAllocate(attr)` → 返回 `get()` 视图 → 重绘雷达 + 扣 `points`；签到 `roleCheckin()` / 任务 `roleTaskDone(taskId)` → 二次判 `data.ok` + 用 `data.profile` 刷新；
  - 形象管理：`roleAdd({dataUrl,name,source,previousSkin})`（FileReader 读 dataURL）、`roleEditorOpen(dataUrl)` + `onRoleEditorResult(cb)`、`roleRename` / `roleRemove` / `roleStyleSet` **仅对 `user:<uuid>` 开放**、`setAppearance({type:'2d',skin,model:'',style3d:DEFAULT_STYLE3D})`；
  - 立绘 URL：内置 `buddy://app/pet/skins/<skin>.png`，自定义 `buddy://userdata/user-roles/<id>.png`；
  - 把 `role: () => ({})` 替换为 3.6 完整快照；
  - **不改** `renderAll()` / `openPhoneApp()` 分发。

**验收**：雷达四维严格 `power/agility/wisdom/charm` 且来自 `roleProgress()`；加点后即时重绘；签到当日幂等；3 项任务状态可辨；陪伴区与商城角色卡同源；立绘失败回落 emoji。

---

### T05 · 集成、QA 钩子复核、静态契约与真机冒烟

| 项 | 内容 |
| --- | --- |
| **优先级** | P0 |
| **依赖** | **T02、T03、T04**（均已完成且仅依赖 T01） |
| **源文件** | `renderer/companion/companion.js`、`test/companion.test.js`、`qa-smoke/companion-smoke.mjs`（工作区根）、`docs/COMPANION-V2.2-DESIGN.md`（核对清单） |

**具体改动点**

1. `companion.js`：
   - `openPhoneApp()` 的 `:447-450` activate 分发链**尾部追加** `else if (appId === 'music') activateMusic();` / `wallpaper` / `role` 三个分支；
   - 新增 `clearToast()`（`clearTimeout(toastTimer)` + `$('#toast').classList.add('is-hidden')`），在 `openPhoneApp()` / `closePhoneApp()` **函数开头**各调一次；
   - `navigateBack()` 在「设置二级页优先」之后、`appStack` 回退之前插入「应用内浮层优先」分支：`activeApp==='music' && musicLyricsOpen` → 关歌词抽屉；`activeApp==='wallpaper' && previewOpen` → 关预览浮层。**保留 `:471-480` 全部既有字符串**（`test/companion.test.js:598-612` 依赖）；
   - 复核 `renderAll()` 未追加三应用渲染；复核三个 QA 快照字段与 3.6 完全一致；复核 `escapeHtml()` / `unwrap()` / 二次 `data.ok` / `formatDuration()` 覆盖所有新增动态文本与返回值；复核渲染层无 `\bIPC\.` 与 `companion:(open|action|navigate)` 字面量。
2. `test/companion.test.js`：新增 v2.2.0 静态契约组（断言要点见第 8 节）。
3. `qa-smoke/companion-smoke.mjs`：在 `:473` 之后、`// ── G.` 之前追加 v2.2.0 真机用例段（检查项与判定条件见第 8 节）；**保留 `:468-469` 面板窗断言**。
4. `docs/COMPANION-V2.2-DESIGN.md`：按 2.4「逐字不变清单」与 0 节修正表做最终核对记录（不改源码）。

**验收**：396/396 单测（允许新增用例）全绿；58/58 既有冒烟 + 新增用例全绿（dev 与 `PACKAGED=1` 双模式）；点三个桌面图标不打开 `panel.html`；`dataset.app` 正确；7 页共用返回栈；状态栏每秒同步；`closePhoneApp()` 一次关 7 页；toast 不跨 app 残留。

### 5.1 任务依赖图（Mermaid）

```mermaid
graph TD
    T01["T01 基础设施<br/>版本 / kind→app / 白名单7 / 必改断言A·B·C"]
    T02["T02 音乐 · 琥珀点唱机<br/>html+css+js 音乐区块"]
    T03["T03 壁纸 · 光栅画廊<br/>html+css+js 壁纸区块"]
    T04["T04 角色 · 全息档案<br/>html+css+js 角色区块"]
    T05["T05 集成与验收<br/>路由分发 / toast清理 / 静态契约 / 冒烟"]

    T01 --> T02
    T01 --> T03
    T01 --> T04
    T02 --> T05
    T03 --> T05
    T04 --> T05
```

> T02/T03/T04 相互独立（追加到同一组 3 个文件的**不同区块**），可顺序批量写入；唯一汇合点 T05 只做接线与验收。

---

## 6. 依赖包列表

**零新增依赖。** 本轮不新增任何第三方 npm 包、不新增任何前端库、不新增任何外部素材（图片 / 音频 / 字体 / 图标）。

`package.json` 现有依赖全部保持原版本、逐字不动：

```
- axios@^1.12.2        : 既有（MusicFree 插件沙箱 require 白名单内，主进程使用）
- crypto-js@^4.2.0     : 既有（同上）
- three@0.160.1        : 既有（3D 桌宠 / 游戏，本轮不涉及）
- electron@^20.16.0    : 既有 devDependency
- electron-builder@^25.1.8 : 既有 devDependency
```

`engines.node >= 22`、`build.electronDist`、`scripts` 全部不动。本轮新增能力全部由**浏览器原生 API**（`<audio>` / `<video>` / `<svg>` / `localStorage` / `FileReader` / CSS 动画 / Canvas 可选）与既有 `buddyAPI` 实现。

---

## 7. 共享知识（跨文件约定，工程师必须统一遵守）

### 7.1 命名规范

- 应用 id：`music` / `wallpaper` / `role`（与 `PHONE_DOWNLOAD_APPS.id`、`PHONE_APPS` 白名单、`#app-<id>`、`dataset.app` 四处一致）。
- DOM id 前缀：`music-*` / `wallpaper-*` / `role-*`；角色应用因商城占用 `role-*` 旧 id，统一用二级前缀 `role-dossier-*` / `role-holo-*` / `role-attr-*` / `role-radar-*` / `role-growth-*` / `role-companion-*`（C-10 黑名单见 3.2.3）。
- CSS 根命名空间：`.app-music` / `.app-wallpaper` / `.app-role`；内部类名 `.music-*` / `.wallpaper-*` / `.role-*`；**所有新增规则后代限定**，不写裸全局类。
- `data-*` 动作属性：`data-music-tab` / `data-music-play` / `data-music-queue` / `data-music-fav` / `data-playlist-id` / `data-plugin-remove` / `data-wallpaper-cat` / `data-wallpaper-id` / `data-role-tab` / `data-role-attr` / `data-role-task` / `data-role-id`。
- localStorage 键一律带版本：`buddy.wallpaper.library.v1`（对齐 `panel/apps.js:11` `buddy.apps.installed.v1`）。**两套商城安装状态不合并**：旧商城 `buddy.apps.installed.v1` + `APP_CATALOG`；手机商城 `companion.json` 的 `phone.installed` + `companionAction('appInstall')`。

### 7.2 CSS 变量与色彩 token

- `:root`（`companion.css:3-12`）的 `--pet-primary` / `--pet-primary-rgb` / `--pet-accent` / `--ink` / `--muted` / `--panel` / `--panel-soft` / `--line` **一个都不改**（主题调色系统 `applyThemeVars()` 依赖）。
- 三套新画风的色板定义为**各应用根选择器内的局部 CSS 自定义属性**（见 3.2.2），不污染全局。
- 三个滚动容器 `.music-scroll` / `.wallpaper-scroll` / `.role-scroll` 必须同时出现在 `:641` 的 `scrollbar-width:none` 汇总列表与 `:645-651` 的 `::-webkit-scrollbar` 汇总列表中（或各自写独立等价规则）；`test/companion.test.js:540-541` 的全局断言仍需通过。
- `.is-hidden { display:none !important }`（`companion.css:27`）是唯一显隐约定；`.app-view.is-hidden`（`:331`）同理。新浮层（歌词抽屉、壁纸预览、角色三分页）一律用 `.is-hidden` 切换，不用 `style.display`。

### 7.3 事件委托写法

沿用 `bindEvents()` 的单次绑定模式：三个应用各用**一个容器级委托**（`$('#app-music').addEventListener('click', …)` 等），内部用 `event.target.closest('[data-xxx]')` 分发；`submit` / `input` / `change` 单独绑到具体表单/滑杆。**不要给动态生成的列表项逐个绑事件**（重绘后会丢）。`.app-gesture` 与 `[data-app-time]` 由既有 `$$('.app-gesture')`（`:1468`）与 `syncAppClock()`（`:146-148`）自动覆盖，**不得重复绑定**。

### 7.4 `unwrap()` 与「二次 `data.ok`」（C-03，最高频踩坑）

```js
// 统一形态（示意）
const result = await unwrap(window.buddyAPI.someMethod(...));
if (!result.ok) { 提示(result.error.message); return; }   // IPC / 异常层失败
const data = result.data || {};
// 若该 service 自带 ok 字段（playlist* / musicAddDir / musicRemoveDir /
// musicPluginAdd / musicPluginRemove / roleCheckin / roleTaskDone），必须再判：
if (data.ok === false) { 提示(data.message); return; }
```

`unwrap()` 来自 `../shared/ui.js:378-386`，返回 `{ok, data, error}`；**`main/ipc.js:123-133 wrap()` 会在 service 返回值外再包一层**，因此 service 自带的 `ok:false`（如「已在歌单中」「已有同名歌单」「没有找到该插件」）**不会**让外层 `ok` 变 false。`roleAllocate()` / `roleProgress()` 返回的是 `get()` 视图（无 `ok` 字段），只看外层即可。失败一律弹**中文**提示且不崩 UI。

### 7.5 `escapeHtml()` 用法

- `companion.js:99-102` 有**局部** `escapeHtml()`（不从 `ui.js` import），新增代码统一复用它，不新增 import、不改函数体。
- 所有插入 `innerHTML` 的动态文本一律包裹：曲名 / 歌手 / 专辑 / 插件名与 version / 搜索结果 / 资源名与标签 / 路径末段 / 角色名 / 歌单名 / 歌词行 `text`。
- 属性值同样要转义（`title="${escapeHtml(...)}"`、`data-xxx="${escapeHtml(...)}"`）。
- URL 类字段另加协议白名单：在线 `artwork` / 来源链接沿用既有 `safeHttpUrl()`（`companion.js:560-563`）思路，只放行 `http(s)`；**音频 src 只能来自 `buddy://music/<id>` 或 `musicPluginMedia().url`**。

### 7.6 `syncAppClock` / `tickClock` 接入点

- `tickClock()`（`:252-261`）每秒由 `setInterval(tickClock, 1000)`（`:1753`）驱动，内部调 `syncAppClock(time)`（`:146-148`）遍历 `$$('[data-app-time]')`。
- 新三页的 `.app-status` 内只要保留 `<span data-app-time>--:--</span>`，即**自动同步**，无需新增时钟代码；`openPhoneApp()` 内已有一次即时同步（`:451-452`）。

### 7.7 `toast` 清理时机与应用内提示

- 全局 `toast(text, duration=2600)`（`:122-129`）会跨 app 残留。新增 `clearToast()`，在 `openPhoneApp()` / `closePhoneApp()` **开头**调用（切应用 / 回桌面时清）。
- 三应用的操作反馈**优先写各自应用内局部提示区**（`#music-hint` / `#wallpaper-hint` / `#role-hint` / `#role-status-bar`），不复用全局 toast；只有跨应用级事件才用 `toast()`。
- 切换分段 Tab / 打开关闭浮层时也清一次对应 hint，避免残留旧文案。

### 7.8 安全与合规边界

- **不得编造在线音乐直链 / 未经实测的下载 URL**；在线播放唯一合法链路 `musicSearch → musicPluginMedia`。`item.url` / `track.url` 只作元数据快照，不作播放 src（见 3.3.1）。
- 插件页固定合规说明：「播放器本体不内置任何音源。插件由你自行安装，可发起网络请求，请自行鉴别来源；版权责任由使用者承担。已内置的『开放音乐·ccMixter』为 CC 授权社区公开曲库。」
- 壁纸预览沙箱化、禁止导航 / 新开窗口；加载失败回落程序化占位，不出现破图。
- 亮度 / 速度滑杆必须标注「**预览调节，不作用于桌面**」；`wallpaperSet` payload 只有 `{mode,path}`。
- 立绘加载失败回落 🐣 emoji（`onerror`），不出现破图。

### 7.9 渲染层禁区

- `companion.js` 不得出现 `\bIPC\.` 或 `companion:(open|action|navigate)` 字面量（`test/companion.test.js:491-493, 619-620`）；一律 `window.buddyAPI.*`。
- 不得新增 / 修改 `main/constants.js`、`main/ipc.js`、`preload/preload.js` 任何一行（79 通道锚点）。
- 不得物理删除旧 panel 文件；不重写 chat / todo / settings / store 逻辑；不改 Electron 版本与打包配置。
- 本轮**不预置 `dungeon` 条目**（地牢扩展点 #1）；不改 `PHONE_SLOTS` / `normalizeState` 槽位逻辑（#2）；不改 `main/role-progress.js` 任何字段（#3）；QA 钩子保持「一应用一快照」形态（#4）；`PHONE_DOWNLOAD_APPS` 目录项结构保持可扩展，不写死不可扩展字面量（#5，可选 `category` 字段）。

---

## 8. 测试设计建议

### 8.1 `test/companion.test.js` 必改（3 处，含 PRD 漏检项）

| 位置 | 现有 | 改为（断言文本要点） |
| --- | --- | --- |
| `:559-560` | `PHONE_DOWNLOAD_APPS.every(app => app.kind !== 'app')`，消息「下载应用仍走 panel/tool/editor…」 | 断言 `['music','wallpaper','role'].every(id => byId.get(id).kind === 'app' && byId.get(id).view === id)`；且 `['cutout','paint','video','game'].every(id => byId.get(id).kind !== 'app')`；消息升级为「仅这三项下载应用进手机，其余四项仍走 editor/tool」 |
| `:639-640` | `pkg.version === '2.1.0'`、`comp.includes("const APP_VERSION = '2.1.0';")` | 两处改 `'2.2.0'`；`:641` `setKv('版本', APP_VERSION)` 断言**原样保留** |
| `qa-smoke/companion-smoke.mjs:460 / :462`（**PRD 漏检，工作区根**） | `textContent.includes('2.1.0')` / 用例名含「版本 2.1.0」 | 改 `'2.2.0'` / 「关于二级页显示版本 2.2.0 与第三方署名」 |

### 8.2 `test/companion.test.js` 新增静态契约组（断言要点）

新增一个 `test('v2.2.0 静态契约：三下载应用搬进手机、三套画风、真实 API、零新增通道', …)`，建议按「应用 id 白名单 + DOM id + CSS 命名空间 + API 名单」表格化组织（便于将来追加 `dungeon` 一行）：

1. **数据层**：`PHONE_DOWNLOAD_APPS` 中三项 `kind==='app' && view===id`；`PHONE_APPS.length===11`；`APP_IDS.size===11`；其余四项 `kind` 不变；`PHONE_SYSTEM_APPS` 四项不变。
2. **DOM**：`companion.html` 含 `id="app-music"` / `id="app-wallpaper"` / `id="app-role"`，且三者均含 `class="app-view ... is-hidden"`、`data-app-time`、`class="app-gesture"`、`data-app-nav="back"`；含 3.2.3 表中每应用至少 6 个关键 id（建议全表循环断言）。
3. **CSS 命名空间**：`companion.css` 含 `.app-music` / `.app-wallpaper` / `.app-role`；含 `.music-scroll` / `.wallpaper-scroll` / `.role-scroll` 的 `scrollbar-width: none` 或已并入 `:641` 汇总列表；**不得**出现裸 `role-name`/`role-level` 之类的新规则污染（可选：`assert.ok(!/\.app-role\s+\.role-card/…)` 之类）。
4. **三应用接真实 API**：`companion.js` 含 `window.buddyAPI.musicList(` / `musicAddDir(` / `musicRemoveDir(` / `musicLrc(` / `musicPluginList(` / `musicPluginAdd(` / `musicPluginRemove(` / `musicSearch(` / `musicPluginMedia(` / `playlistList(` / `playlistCreate(` / `playlistRemove(` / `playlistAddTrack(` / `playlistRemoveTrack(`；含 `wallpaperPick(` / `wallpaperSet(` / `onWallpaperChanged(` / `getState(`；含 `roleProgress(` / `roleAllocate(` / `roleCheckin(` / `roleTaskDone(` / `roleList(` / `roleAdd(` / `roleRemove(` / `roleRename(` / `roleStyleSet(` / `roleEditorOpen(` / `onRoleEditorResult(` / `setAppearance(` / `onAppearanceChanged(` / `companionAction('state')`。
5. **不打开独立面板**：`assert.ok(!/openPanel\('(music|wallpaper|role)'\)/.test(comp))`；`openAppById` 的 `kind==='panel'` 分支字符串仍存在（`if (app.kind === 'panel') window.buddyAPI.openPanel(app.view);`）—— 保留作 deprecated 锚点。
6. **零新增通道**：`assert.equal(Object.values(IPC).length, 79)`（`:509` 原样保留，可在此组再引用一次 `main/constants.js` 与 `preload/preload.js` 镜像一致性）；`assert.ok(!/\bIPC\./.test(comp))`；`assert.ok(!/companion:(open|action|navigate)/.test(comp))`。
7. **注入与解包纪律**：`comp` 含 `escapeHtml(` / `unwrap(` / `formatDuration(`；含 `data.ok === false` 二次判（至少 1 处，提示工程师未遗漏）；含 `buddy://music/` 与 `musicPluginMedia` 的 `data.url` 取源分支；**不含**任何硬编码 `https://` 音频直链（建议 `assert.ok(!/src\s*=\s*["']https?:\/\//.test(comp))` 之类，注意别误伤既有 `safeHttpUrl` 文案）。
8. **QA 钩子**：`window.__buddyCompanion` 含 `music:` / `wallpaper:` / `role:` 三个键，且既有 19 键全部保留；`Object.freeze` 形态不变。
9. **版本**：`package.json` / `APP_VERSION` / 关于页 `setKv('版本', APP_VERSION)` 三处一致 `2.2.0`。
10. **地牢扩展点**：`main/companion.js` 注释含「新增游戏类应用只需追加目录项」；`PHONE_DOWNLOAD_APPS` **不含** `dungeon` 条目（`assert.ok(!byId.has('dungeon'))`）。

### 8.3 `qa-smoke/companion-smoke.mjs` 新增真机用例（工作区根）

沿用 `check(name, condition, detail)`；**点击前必须 `waitEval` 等 `window.__buddyCompanion.music` 可用且 `#app-music` 等节点存在**（CDP target 早于 ESM 执行，PRD 3.4-6）。建议在 `:473` 之后插入 `// ── F2. v2.2.0 三应用 ──` 段，用例与判定条件：

| # | 检查项名称 | 判定条件（要点） |
| --- | --- | --- |
| S-01 | 点音乐图标在手机内全屏打开 | `__buddyCompanion.app()==='music'` 且 `document.documentElement.dataset.app==='music'` 且 `#app-music` 不含 `.is-hidden`；`targets()` 中 `panel.html` 数量与 `panelsBefore` 相同（**不弹独立面板**） |
| S-02 | 音乐四分段与共享外壳齐备 | `#music-tabs [data-music-tab]` 数量 4；`#app-music [data-app-time]` 匹配 `/^\d{2}:\d{2}$/`；`#app-music .app-gesture [data-app-nav]` 数量 3 |
| S-03 | 音乐 QA 快照可读且初值合法 | `__buddyCompanion.music()` 含 `activeTab/queueLength/queueIndex/current/playing/lrcLineCount`；`queueIndex===-1`；`pluginCount>=1`（首启内置 ccMixter 已装） |
| S-04 | 音源插件页显示内置插件与合规说明 | 切到 `plugin` 分段后 `#music-plugin-list` 至少 1 张卡；`#music-plugin-notice` 文本含「版权责任由使用者承担」；`__buddyCompanion.music().activeTab==='plugin'` |
| S-05 | 本地曲库分段可打开且接真实 API | 切到 `local` 后 `#music-dirs` / `#music-local-list` 存在；`music().localDirCount` 与 `localTrackCount` 为数字且 ≥0；无 `Uncaught` 日志 |
| S-06 | 搜索分段与分页控件状态正确 | 切到 `online` 后 `#music-platform` 有选项；`music().searchPage===0`；`#music-search-more` 在结果为空/`isEnd===true` 时禁用 |
| S-07 | 音乐手势返回接入返回栈 | 点 `#app-music [data-app-nav="back"]` 后 `app()===''`（桌面）；`appStack()` 长度回到 0 |
| S-08 | 点壁纸图标在手机内全屏打开 | `app()==='wallpaper'`；`#app-wallpaper` 可见；`panel.html` target 数不变 |
| S-09 | 壁纸资源库含内置动态壁纸且当前态回显 | `__buddyCompanion.wallpaper().builtinCount===1`；`#wallpaper-grid [data-wallpaper-id]` 数量 ≥1；`#wallpaper-active-label` 文本非空；`storageKey==='buddy.wallpaper.library.v1'` |
| S-10 | 壁纸分类/搜索/收藏为渲染层能力 | 点 `data-wallpaper-cat="favorite"` 后 `wallpaper().category==='favorite'` 且不产生新 target；`#wallpaper-preview-note` 文本含「不作用于桌面」 |
| S-11 | 壁纸预览参数不进 wallpaperSet payload | 打开预览、拖 `#wallpaper-brightness` 后 `wallpaper().previewBrightness` 变化但 `activeMode/activePath` **不变**；无新增 `panel.html` / 壁纸窗异常（不实际点「应用到桌面」以免改动桌面状态） |
| S-12 | 点角色图标在手机内全屏打开 | `app()==='role'`；`#app-role` 可见；`panel.html` target 数不变 |
| S-13 | 角色雷达四维来自 roleProgress | `__buddyCompanion.role().attrs` 键集合恰为 `power/agility/wisdom/charm`；`radarVertices===4`；`#role-radar-poly` 的 `points` 非空 |
| S-14 | 角色陪伴区复用同一份 state | `role().companionAffection === __buddyCompanion.state().affection`；`companionLevel === state().level.name` |
| S-15 | 角色养成任务与签到控件齐备 | `#role-tasks [data-role-task]` 数量 3；`#role-growth-checkin` 存在；`role().tasks.length===3` |
| S-16 | 立绘舱加载失败回落 emoji | `#role-holo-fallback` 存在（或强制 `img.onerror` 后可见）；页面无破图 |
| S-17 | 三应用共用返回栈与状态栏时间 | 依次 `openApp('music')→openApp('wallpaper')→back()` 后 `app()==='music'`；三页 `[data-app-time]` 文本一致且匹配时间格式 |
| S-18 | closePhoneApp 一次关掉全部 7 页 | `closeApp()` 后 `$$('.app-view:not(.is-hidden)').length===0` 且 `app()===''`、`appStack().length===0` |
| S-19 | 全局 toast 不跨 app 残留 | 在音乐页触发一次提示后切到角色页，`#toast` 含 `.is-hidden` |
| S-20 | 文件对话框父窗口 null 时调用链不崩 | 分别点 `#music-plugin-add` / `#wallpaper-add-html`（**不实际选择文件**，仅验证调用发起）；随后 `#app-*` 仍在、`stderr` 无 `Uncaught|TypeError|ReferenceError`、按钮无永久 loading。⚠️ 原生对话框需人工确认；若 CDP 下会阻塞，改为「仅验证按钮点击不产生致命错误日志」的静置用例 |
| S-21 | 关于页显示 2.2.0（既有 `:462` 用例升级） | `setAbout.version===true`（已改 `includes('2.2.0')`）且 `/MIT/.test(text)` |
| S-22 | 无致命错误日志（既有 `:487` 保留） | `!/Uncaught|TypeError|ReferenceError/.test(stderr)` |

> 新增用例不得改动既有 58 个 `check()` 的语义；`finally` 段 `results.join('\n')` 与 `X/Y 通过` 统计不变。dev 与 `PACKAGED=1` 双模式均需跑通。

### 8.4 回归目标

| 类别 | 命令 / 目标 |
| --- | --- |
| 全量单测 | `node --test test/*.test.js` → **396/396 全绿**（允许新增用例，不允许删改既有断言语义） |
| 真机冒烟 dev | `node qa-smoke/companion-smoke.mjs` → 既有 58 + 新增用例全绿 |
| 真机冒烟 PACKAGED | `PACKAGED=1 node qa-smoke/companion-smoke.mjs` → 同上 |
| 通道锚点 | `Object.values(IPC).length === 79` 原样通过 |
| 版本一致 | `package.json` / `APP_VERSION` / 关于页 / 单测断言 / 冒烟断言五处一致 `2.2.0` |

---

## 9. 待明确事项

> 主理人已拍板的 3 个默认决策（不追加商业曲库 / 壁纸参数本轮只做预览级 / 旧 panel 不物理删除）**已按默认方案写入本设计，不再列出**。以下为本轮源码核验新发现、需要主理人或工程师确认的技术事项。

| # | 事项 | 影响 | 建议 / 默认处理 |
| --- | --- | --- | --- |
| **Q-1** | **`musicAddDir` 生产缺陷（C-04）**：`main/index.js:180` 创建 `musicSvc` 时未注入 `dialog`，而 `main/music.js:259` 的 `addDir()` 依赖 `deps.dialog` → 生产环境点「添加音乐文件夹」会抛「当前环境不支持选择文件夹」，**P0-3 的「目录新增」不可用** | 中（P0-3 子项） | **建议**：允许 `main/index.js:180` 一行依赖注入补齐 `createMusicService({ store, dialog })` —— 不改任何 IPC / 通道 / service 契约 / 存档 / `music.js`，零新增通道，风险极低。**若本轮严格禁止改主进程任何文件**，按 3.3.4 降级为手输路径 + `settingsSet({music:{dirs}})`，并在冒烟标注为已知限制。请主理人二选一 |
| **Q-2** | **角色应用 id 前缀与商城冲突（C-10）**：PRD 指定 `role-` 前缀，但 `companion.html:97-109` 已占用 16 个 `role-*` / `level-track` / `btn-interact` id | 高（不改会 DOM id 重复、`$()` 取错节点） | **已按默认处理**：角色应用统一用 `role-dossier-*` / `role-holo-*` / `role-attr-*` / `role-radar-*` / `role-growth-*` / `role-companion-*` 二级前缀（见 3.2.3）。此项为设计裁决，**无需拍板**，仅告知工程师与 QA 对齐 |
| **Q-3** | **第三处版本断言（C-08）**：PRD 附录 B 说「必改仅 2 处」，但 `qa-smoke/companion-smoke.mjs:460/:462`（工作区根）也硬编码 `2.1.0` | 高（不改则 PACKAGED/dev 冒烟必然失败） | **已按默认处理**：列入 T01 必改 C（见 8.1）。**无需拍板**，仅告知 QA |
| **Q-4** | **预览 iframe 对用户本地 HTML 的加载可行性**：`buddy://app/` origin 下加载 `file://` 绝对路径可能被 Chromium 拦截 | 低 | **默认处理**：P0 预览优先用「程序化占位卡 + 类型徽标」，内置条目用 CSS 天气插画；沙箱 iframe / `<video>` 首帧作为增强，加载失败一律回落占位、不出现破图。真实缩略图列 P2-2。**无需拍板** |
| **Q-5** | **文件对话框真机验证方式（C-05）**：`wallpaperPick` / `musicPluginAdd` 用 `winMgr.getPanelWindow()`（手机窗内调用时可能为 `null`），`musicAddDir` 写死 `null`；CDP 无法操作系统原生对话框 | 低（测试设计） | **默认处理**：冒烟 S-20 只验证「调用发起后无致命错误、按钮状态复原」，原生对话框弹出/取消由人工冒烟确认。**无需拍板** |

**除 Q-1 需主理人二选一外，其余均有明确默认处理，可直接进入实现。**

---

*文档结束 · 高见远（Gao）· 架构师 · v2.2.0 增量系统设计与任务分解*
