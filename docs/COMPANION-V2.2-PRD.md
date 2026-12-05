# WorkBuddy 桌宠陪伴系统 v2.2.0 增量 PRD

> 本文**只描述相对已交付 v2.1.0 的增量变更**，不重写全量 PRD。v2.1.0 已交付内容（手机桌面 / 应用商城 / 手机内聊天·待办·设置 / 物品栏 / 赠送 / 好感度 / 主题调色）以 `docs/COMPANION.md` 与 `docs/PRD-INCREMENT.md` 为准，本轮一律沿用。
> 文档用途：交付架构师做技术方案与工作量评估。**不含代码，不修改任何源码文件。**

---

## 0. 项目信息（增量）

| 项 | 内容 |
| --- | --- |
| 文档版本 | v2.2.0 增量 PRD |
| 基线版本 | 2.1.0（`package.json` / `companion.js` `APP_VERSION` / 关于页三处一致） |
| 目标版本 | **2.2.0** |
| Language | 中文（与用户需求一致） |
| 项目名 | `buddy_desktop_pet_companion_v220` |
| Programming Language | **沿用既有技术栈，不新建工程**：Electron + 原生 HTML / CSS / ESM，无构建工具；`buddy://app/`、`buddy://userdata/`、`buddy://music/` 只读协议；主进程纯 Node service + JSON 原子写（tmp+rename）；preload `contextBridge` 暴露 `window.buddyAPI`。**不引入 Vite / React / MUI / Tailwind，不引入任何新第三方依赖**。 |
| 项目根 | `C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/buddy-desktop-pet` |

**原始需求复述（原文）**：
> 「帮我把音乐,壁纸,角色都内置到手机里，之前的界面用不到可以删了，优化界面，都有独特精美的画风，音乐软件我希望能听更多的音乐，壁纸软件我希望能有跟壁纸引擎一样的资源选择，角色界面你看着设计，我偏向炫酷科技风，还有功能你看着来，以后还要制作偏向地牢探险的游戏」

**用户截图诉求（追加澄清）**：音乐 / 壁纸 / 角色当前会弹出右侧**独立面板窗**，用户明确要求**像聊天 / 待办 / 设置一样，在 420×780 手机窗口内全屏运行**。

**本文事实基线来源（已逐文件核验）**：`main/companion.js`、`main/ipc.js`、`main/constants.js`、`main/wallpaper.js`、`main/music.js`、`main/music-plugin.js`、`main/playlist.js`、`main/role-progress.js`、`main/index.js`、`preload/preload.js`、`renderer/companion/companion.{html,js,css}`、`renderer/panel/panel.{html,js}`、`renderer/panel/apps.js`、`renderer/panel/role-upload.js`、`renderer/cutout-editor/editor.js`、`test/companion.test.js`、`test/apps-store.test.js`、`test/pet-name.test.js`、`test/qa-behavior.test.js`、`test/cutout-algorithm.test.js`、`test/cutout-editor.test.js`、`test/theme.test.js`、`package.json`、`docs/COMPANION.md`。

---

## 1. 产品目标与范围边界

### 1.1 一句话产品目标

**把音乐 / 壁纸 / 角色三个下载应用完整搬进手机窗口内全屏运行，各自以一套独立且精美的画风重做界面，用现有能力把「听更多音乐」与「壁纸引擎式资源选择」做实，同时为后续地牢探险游戏预留可扩展入口——全程零新增 IPC 通道。**

### 1.2 本次增量范围（做什么）

1. `music` / `wallpaper` / `role` 三项在 `PHONE_DOWNLOAD_APPS` 中由 `kind:'panel'` 改为 `kind:'app'`，与系统三件套共用 `openPhoneApp()` / `closePhoneApp()` / `navigateBack()` / `appStack` 路由与返回栈。
2. 陪伴窗内新增 `#app-music` / `#app-wallpaper` / `#app-role` 三个全屏 `app-view`，共用 `.app-status`（`data-app-time`）与 `.app-gesture`。
3. 三个应用各自一套**视觉语言明显不同**的独立 CSS 画风，且全部接真实 `buddyAPI`。
4. 音乐：本地曲库 + 在线音源 + 歌单 + 统一播放队列 + 歌词 + 音源插件管理（回答「听更多音乐」）。
5. 壁纸：资源库网格 + 分类 / 标签 / 搜索 / 收藏 / 预览 / 应用 + 内置动态壁纸 + 参数预览（回答「像壁纸引擎一样的资源选择」）。
6. 角色：炫酷科技风全息档案 + 形象管理 + 四维属性雷达 + 加点 / 签到 / 每日任务。
7. 版本升 2.2.0、QA 钩子与静态契约同步更新、旧界面**逻辑下线**。
8. 地牢探险游戏的扩展点预留（不实现游戏本体）。

### 1.3 明确不做（Out of Scope）

- **不新增任何 IPC 通道**：全局保持 **79** 条（`test/companion.test.js` 的 `Object.values(IPC).length === 79` 断言必须原样保留，作为本轮验收锚点）；不改 `main/constants.js` 通道表、不改 `preload/preload.js` 白名单。
- **不改主进程既有 service 契约**：`music` / `music-plugin` / `playlist` / `wallpaper` / `role-progress` / `companion` 的请求与返回结构一律沿用；唯一可能的契约扩展（壁纸参数透传）降为 **P1**，本轮不实施。
- **不实现地牢探险游戏本体**，不改动现有「雷霆战机」。
- **不内置任何第三方在线曲库、不硬编码 / 编造在线音乐直链或未经实测的下载 URL、不提供音乐下载功能**。在线播放必须且只能消费 `musicSearch` → `musicPluginMedia` 返回的 http(s) 直链（或搜索结果自带的 `item.url` 兜底）。
- **不物理删除旧 panel 文件**（理由见第 5 节），本轮仅做「入口下线」。
- **不引入外部素材**（图片 / 音频 / 字体 / 图标库 / 第三方前端库）；所有视觉元素用 CSS / 内联 SVG / Canvas 程序化生成，零外部资源、零版权风险。
- 不重写 v2.1.0 已交付的 chat / todo / settings / store 逻辑，不改 Electron 版本、打包配置与 `build.electronDist`。

---

## 2. 用户故事

| # | 用户故事 |
| --- | --- |
| US-1 | 作为桌宠用户，我想在手机桌面上点「音乐」后**就在手机窗口里**看到播放器，而不是弹到右边一个独立面板，这样我的手机拟态体验才是完整统一的。 |
| US-2 | 作为想听更多歌的用户，我想在一个应用里同时管理**本机曲库**、**在线音源搜索**、**自建歌单**和**音源插件**，还能把本地歌和在线歌放进同一条播放队列，这样不必为不同来源来回切换软件。 |
| US-3 | 作为想常换桌面的用户，我想在手机上像逛 **Wallpaper Engine 创意工坊**一样浏览资源库网格、按分类/标签/关键词筛选、收藏、先预览再一键应用，还能看到内置动态壁纸和当前哪张正在生效。 |
| US-4 | 作为偏好炫酷科技风的用户，我想角色界面是一份**全息档案**：立绘带扫描线、四维属性有雷达图、等级经验与养成任务像 HUD 一样呈现，并且能在这里直接换形象、加点、签到。 |
| US-5 | 作为用户，我不想再看到旧版右侧弹出的音乐 / 壁纸 / 角色独立面板；同时希望以后加一个「地牢探险」游戏时，不用再改手机桌面和商城的底层结构。 |

---

## 3. 需求池

> 优先级定义：**P0 = 必须（本轮全部交付，且全部零新增 IPC 通道）**；P1 = 应该（本轮尽量，受阻可顺延且不阻塞发版）；P2 = 可以（后续版本 / 技术债）。
> 表中「依赖的现有 API」均为 `preload/preload.js` 已暴露方法名，**逐字核对过**，渲染层只通过 `window.buddyAPI.*` 调用。

### 3.1 P0（Must have · 本轮必须全部交付）

| ID | 需求点 | 验收标准（可度量） | 依赖的现有 API | 备注 |
| --- | --- | --- | --- | --- |
| P0-1 | **数据层路由改造**：`music/wallpaper/role` 由 `kind:'panel'` 改为 `kind:'app'`，`view` 保持与 id 一致（`view:'music'` 等），`desc` 同步更新为「手机内全屏」语义 | ① `PHONE_DOWNLOAD_APPS` 中三项 `kind==='app'` 且 `view===id`；② 其余四项 `cutout(editor)/paint(tool)/video(tool)/game(tool)` 与四系统应用 `kind` 不变；③ `PHONE_APPS.length===11`、`APP_IDS.size===11` 不变；④ `companionAction('state')` 下发的 `phone.apps` 含新 kind | 无（纯数据层静态目录） | 对齐 v2.1.0 系统三件套约定；`main/companion.js` 中 `kind` 注释须同步说明「下载应用也可为 app」。**`openAppById` 里 `if (app.kind === 'panel') openPanel(app.view)` 分支改后无实际调用者，但必须保留**（静态契约断言依赖该函数体），仅加 deprecated 注释，不得删除 |
| P0-2 | **渲染层白名单与三个全屏层**：`PHONE_APPS` 由 `['store','chat','todo','settings']` 扩为 7 项；`companion.html` 新增 `#app-music` / `#app-wallpaper` / `#app-role` 三个 `.app-view`，各自含 `.app-status`（`data-app-time`）与 `.app-gesture`（`data-app-nav="home/back/menu"`） | ① 点三个桌面图标**不调用 `openPanel()`**，全部走 `openPhoneApp(appId)`；② 三页与既有四页共用同一套显隐 / `appStack` / `navigateBack()`（设置二级页优先 → 回退应用栈 → 回桌面）；③ `document.documentElement.dataset.app` 正确写入当前 id；④ 状态栏时间每秒同步；⑤ `closePhoneApp()` 一次关掉全部 7 页 | 无（纯路由） | `openPhoneApp()` 的 `activate*` 分发需新增三个分支；`renderAll()` 不得因新增应用重复刷新导致闪烁。三个新层 DOM id 前缀分别为 `music-` / `wallpaper-` / `role-`，避免与既有 `chat-` / `todo-` / `set-` 及旧 panel 的 `role-app-` 冲突 |
| P0-3 | **音乐应用：听更多音乐**（详见 4.1）<br>a. 本地曲库：目录增删 + 曲目列表 + 播放 + 时间轴歌词<br>b. 在线音源：平台选择 + 关键词搜索 + 分页 + 播放<br>c. 歌单：新建 / 删除 / 收藏 / 移除，本地与在线曲目混合<br>d. 统一播放队列：本地与在线汇成一条队列<br>e. 音源插件管理：列出 / 安装 / 卸载 + 合规提示 | ① 四个分段（本地曲库 / 在线音源 / 歌单 / 音源插件）均可打开且数据来自真实 API；② 本地曲目经 `buddy://music/<id>` 播放，在线曲目**只**用 `musicPluginMedia` 返回的 `url` 播放，取源失败显示中文提示并允许换源，**不得回退到任何硬编码直链**；③ 搜索结果按 `isEnd` 控制「加载更多」，page 从 0 递增；④ 歌单可同时含 `kind:'local'` 与 `kind:'online'` 条目、重复收藏被拒；⑤ 本地歌词走 `musicLrc`、在线歌词走 `musicPluginMedia` 回带的时间轴，按播放时间高亮；⑥ 插件页展示 `platform/version/error`，明确提示「插件来源请自行鉴别，版权责任由使用者承担」 | `musicList` `musicAddDir` `musicRemoveDir` `musicLrc` `musicPluginList` `musicPluginAdd` `musicPluginRemove` `musicSearch` `musicPluginMedia` `playlistList` `playlistCreate` `playlistRemove` `playlistAddTrack` `playlistRemoveTrack` | **「听更多音乐」的答案已现成**：① 首启自动安装内置「开放音乐·ccMixter」插件（CC 授权社区，官方公开查询 API，合法在线聆听，见 `main/index.js` `ensureBundled`），开箱即可搜；② 用户可自行安装任意 **MusicFree 协议 `.js` 插件**无限扩展音源（`musicPluginAdd` 走系统文件对话框，主进程 `node:vm` 沙箱校验）；③ 本地曲库与在线结果统一进歌单。三者组合即「更多音乐」，**无需新增通道、无需内置曲库**。所有插入 DOM 的文本经 `escapeHtml()` |
| P0-4 | **壁纸应用：资源库式选择**（详见 4.2）<br>a. 资源库网格（内置动态壁纸 + 用户本地 HTML / 视频 + 「关闭壁纸」）<br>b. 分类 / 标签 / 搜索 / 收藏 / 预览 / 应用<br>c. 当前激活态回显<br>d. 预览级亮度 / 速度调节 | ① 网格至少含 1 个内置动态壁纸条目（来自 `getState().bundledWallpaper`，指向 `renderer/wallpaper/bundled/weather-wallpaper.html`）；② 添加资源经 `wallpaperPick('html'\|'video')` 取绝对路径后入网格；③ 应用经 `wallpaperSet({mode,path})`，`mode` 严格限定 `off/html/video`，`off` 时 `path:''`；④ `onWallpaperChanged` 回刷「当前生效」高亮；⑤ 分类/标签/搜索/收藏为**渲染层 localStorage**（键带版本、白名单过滤、坏数据回落默认，对齐 `panel/apps.js` `STORAGE_KEY` 纪律），**零 IPC**；⑥ 预览仅限手机窗内、沙箱化、禁止导航与新开窗口；⑦ 亮度/速度滑杆明确标注「**预览调节，不作用于桌面**」 | `wallpaperPick` `wallpaperSet` `onWallpaperChanged` `getState`（`bundledWallpaper`） | **契约提醒**：`wallpaperSet` 当前 **只接受 `{mode, path}`**，不支持亮度/速度透传；且 `main/wallpaper.js` 用 `path.extname()` 校验扩展名，**不得把参数拼进 `path` 的 query**（会被拒）。故 P0 只做预览层 CSS 滤镜 / `playbackRate`，真正落盘降为 P1。另：`wallpaperPick` / `musicPluginAdd` / `musicAddDir` 的文件对话框父窗口取 `getPanelWindow()`，手机窗内调用时该窗可能未打开 → 真机须验证 `showOpenDialog(null,…)` 仍正常（Electron 允许），写入冒烟用例 |
| P0-5 | **角色应用：全息科技档案**（详见 4.3）<br>a. 形象管理（内置立绘 / 自定义角色墙 / 上传 / 改名 / 删除 / 样式 / 抠图入口）<br>b. 四维属性雷达 + 加点 + 等级经验<br>c. 签到与每日任务<br>d. 陪伴档案区（好感度 / 纪念物 / 互动历史） | ① 雷达图四维严格为 `power/agility/wisdom/charm`，数据来自 `roleProgress()`；② `roleAllocate` 加点后雷达即时重绘、属性点扣减；③ `roleCheckin` 当日幂等、`roleTaskDone` 三项（chat/todo/interact）状态可辨；④ `roleList` 含内置立绘与 `buddy://userdata/user-roles/*.png` 自定义角色，`setAppearance` 切换后经 `onAppearanceChanged` 同步立绘舱；⑤ 陪伴区复用 `companionAction('state')` **同一份 state**（与商城角色卡一致，不另拉数据）；⑥ 立绘加载失败回落 emoji，不出现破图 | `roleList` `roleAdd` `roleRemove` `roleRename` `roleStyleSet` `roleEditorOpen` `roleProgress` `roleAllocate` `roleCheckin` `roleTaskDone` `setAppearance` `onAppearanceChanged` `getState`（`currentRoleStyle` / `currentPetName` / `settings.appearance`） `companionAction('state')` | 复用 `main/role-progress.js` 已「为后续闯关游戏预留」的四维属性 / 等级 / 经验 / 每日任务数据层，**本轮不改主进程**。雷达图用纯 SVG 绘制，零外部图表库 |
| P0-6 | **版本一致**：`package.json` / `companion.js` `APP_VERSION` / 设置「关于本机」三处升 **2.2.0** | 三处逐字一致；`setKv('版本', APP_VERSION)` 保留；`test/companion.test.js` 版本断言同步更新为 2.2.0 | 无 | 与 v2.1.0 的版本一致性纪律相同 |
| P0-7 | **QA 钩子与静态契约更新**：`window.__buddyCompanion` 增加三个应用的可观测视图；`test/companion.test.js` 两处必改断言同步 | ① 钩子新增 `music()` / `wallpaper()` / `role()` 只读快照（当前分段、队列、资源库、激活壁纸、档案），并保留既有全部键；② **必改断言 A**：`PHONE_DOWNLOAD_APPS.every(app => app.kind !== 'app')`（`test/companion.test.js:559`）改为「music/wallpaper/role 为 `app`、其余四项非 `app`」；③ **必改断言 B**：版本断言 `2.1.0`→`2.2.0`（`:636-642`）；④ 新增静态契约：三个 `#app-*` DOM、三套 CSS 命名空间、三应用接真实 API、**零新增通道**（`IPC` 长度 79 断言原样保留） | 无 | 详见附录 B。真机冒烟基线 **58/58**（CDP + Node22 WebSocket，dev 与 PACKAGED 双模式）须在新增用例后仍全绿；点击前须等 DOM 就绪（见 3.4） |

### 3.2 P1（Should have · 本轮尽量，不阻塞发版）

| ID | 需求点 | 验收标准 | 依赖的现有 API | 备注 |
| --- | --- | --- | --- | --- |
| P1-1 | **壁纸参数真正作用于桌面**：亮度 / 速度落盘 | 调节后桌面壁纸生效、重启自动恢复 | `wallpaperSet`（扩展 payload 可选 `params`）、`onWallpaperChanged` | **不新增 IPC 通道**，但需改 `main/wallpaper.js` 的 `setWallpaper` 契约 + `renderer/wallpaper/*` 读取参数 + 相关单测；属主进程契约变更，**须架构师确认后实施**，故不进 P0 |
| P1-2 | 音乐：多平台聚合搜索 + 搜索分页无限滚动 + 播放失败自动换源 | 多 `platform` 并发 `musicSearch` 合并结果；`isEnd=false` 时自动加载下一页；取源失败提示并允许切换平台重试 | `musicPluginList` `musicSearch` `musicPluginMedia` | 纯渲染层编排，零新增通道 |
| P1-3 | 角色：多角色档案切换 + 每日任务与陪伴数据联动展示 | 切换角色后 `roleProgress(id)` / 雷达 / 任务同步；任务完成态与 `companionAction('state')` 的好感度联动提示 | `roleProgress` `roleList` `companionAction('state')` | 纯渲染层 |
| P1-4 | **旧 panel 界面物理清理**（技术债） | 删除四个旧 js + 三个 `#view-*` section + panel.css 对应样式块；同步修改 3 个测试文件的 import stub 与 DOM 断言；396/396 仍全绿 | 无 | 联动面广，建议独立版本（如 v2.2.1）执行，详见第 5 节 |

### 3.3 P2（Nice to have / 后续）

| ID | 需求点 | 验收标准 | 依赖的现有 API | 备注 |
| --- | --- | --- | --- | --- |
| P2-1 | **程序化离线兜底音轨（可选，明确标注）** | 曲库为空且未装插件时，空态提供一段 Web Audio `OscillatorNode` 程序化环境音试听；**不写入曲库、不落盘、不冒充真实曲目、不算「曲库条目」** | 无（纯 Web Audio API） | 零外部素材、零版权风险。**必须与「编造在线直链」严格区分**：它是本地合成音，不是网络音源；UI 须标注「演示音 · 本地合成」。若团队认为易引起误解，可直接不做 |
| P2-2 | 壁纸资源缩略图自动生成（本地 HTML 首帧 / 视频抽帧） | 网格卡显示真实预览缩略图而非占位色块 | `wallpaperPick` | 纯渲染层 Canvas / offscreen 截取，性能需评估 |
| P2-3 | 应用商城按 `category` 分组（含「游戏」分区） | `phone.downloadable` 条目带可选 `category`，商城按分组渲染 | `companionAction('state')` | 为第 6 节地牢游戏铺路；数据层静态目录扩展，不改存档结构 |

### 3.4 全局验收与硬约束（跨全部 P0，必须写进验收清单）

1. **零新增 IPC 通道**：`main/constants.js` / `main/ipc.js` / `preload/preload.js` 三处通道表不变，`Object.values(IPC).length === 79` 断言原样通过。
2. **渲染层禁止硬编码 IPC 通道字符串**：`companion.js` 不得出现 `\bIPC\.` 或 `companion:(open|action|navigate)` 等字面量（既有静态契约锁死），一律 `window.buddyAPI.*`。
3. **注入与解包纪律**：所有插入 DOM 的动态文本（曲名 / 歌手 / 插件名 / 资源名 / 角色名 / 搜索结果）统一经 `escapeHtml()`；所有 API 返回值统一经 `unwrap()` 处理 `ApiResult`，失败弹中文 toast 且不崩 UI。
4. **手机拟态 UI 必须显式隐藏原生滚动条**：三个新滚动容器均需 `scrollbar-width: none` + `::-webkit-scrollbar { display:none }`（`test/companion.test.js:540` 已有全局断言，新增容器同样适用）。
5. **不得编造在线音乐直链或未经实测的下载 URL**：在线播放链路唯一合法路径为 `musicSearch` → `musicPluginMedia`（或搜索结果自带 `item.url`）；任何硬编码 URL、伪造下载链接一律禁止。
6. **CDP 冒烟时序**：target 出现早于 ESM 执行，**点击前必须等 DOM 就绪**（等 `#app-music` 等节点 / `window.__buddyCompanion` 可用），否则新增用例会假失败。
7. **全局 toast 默认 2600ms 会跨 app 残留**：切换应用时（`openPhoneApp` / `closePhoneApp`）必须清理残留 toast 或把提示收敛到应用内局部提示区，避免「在音乐里点的提示飘到角色页」。
8. **画风隔离**：三个应用的 CSS 各自独立命名空间（`.app-music` / `.app-wallpaper` / `.app-role` 前缀），不得互相污染，也不得改变既有 `.app-chat` / `.app-todo` / `.app-settings` 与手机桌面的既定视觉。
9. **测试基线**：全量单测 **396/396**（`node --test test/*.test.js`）、真机冒烟 **58/58**（dev 与 PACKAGED 双模式）须保持全绿；本轮允许新增用例，不允许删改既有断言的语义（附录 B 两处除外）。

---

## 4. 三个应用的 UI 设计稿

### 4.0 共享外壳约定（沿用 v2.1.0，不新造机制）

三页均为 `.app-view` 全屏层，结构自上而下：

```
.app-status（状态栏：本机时间 data-app-time + 信号/WiFi/电量图标）
├─ 应用头部（返回 ‹ / 标题 / 右侧状态或操作）
├─ 应用主体（各自分区，独立滚动容器，隐藏原生滚动条）
├─ 应用底部常驻条（音乐=播放条 / 壁纸=操作条 / 角色=档案状态条，可选）
└─ .app-gesture（≡ 最近 / ○ 回桌面 / ◁ 返回，接入 appStack）
```

三者共用 `openPhoneApp()` 的激活分发与 `navigateBack()` 返回栈；`syncAppClock()` 每秒同步状态栏。**不新增窗口、不新增 tab、不改 `#page-phone` 结构**。

---

### 4.1 音乐 ·「琥珀点唱机 / AMBER JUKEBOX」

#### 画风定义（与既有三套明显区分）

**暖色 · 模拟质感 · 圆形主导**。深可可底 `#1a110c` / 焦糖 `#3a2418` 卡片 / 琥珀金 `#f0b25a` 主色 / 奶油字 `#fff3e4` / 少量黑胶黑与铜色描边；细噪点纹理 + 柔光晕 + 1px 铜线分隔。视觉母题是**旋转黑胶唱片、唱臂、磁带式进度条、纸质歌单标签、跳动的频谱柱**（频谱由播放进度 / 程序化柱高驱动，纯 CSS+JS，无需 Web Audio 分析）。与 `#app-chat` 的深蓝网格 HUD、`#app-todo` 的深绿玻璃、`#app-settings` 的浅灰 OriginOS 在**色温（暖 vs 冷/中性）、形状（圆 vs 方/卡）、质感（模拟复古 vs 数字扁平）**三个维度全部拉开。

#### 布局分区

| 区 | 内容 |
| --- | --- |
| 头部 | 返回 ‹ · 标题「音乐」· 右侧音源状态灯（`musicPluginList` 有可用插件 = 琥珀亮，无 = 灰并提示「到音源插件页安装」） |
| 分段 Tab | `本地曲库` / `在线音源` / `歌单` / `音源插件` 四段，选中态为琥珀下划线 + 唱片小图标 |
| 主体 A · 本地曲库 | 目录条（「＋ 添加音乐文件夹」`musicAddDir` / 已添加目录 chip 可「✕」`musicRemoveDir`）；曲目列表来自 `musicList` → `{dirs, tracks}`，每行：唱片缩略圆 + 标题 / 歌手 / 专辑 + `♫` 歌词标（`hasLrc`）+「加入队列」「收藏」；播放走 `buddy://music/<id>` |
| 主体 B · 在线音源 | 平台下拉（`musicPluginList`，默认选中内置「开放音乐·ccMixter」）+ 搜索框（`musicSearch(platform, keyword, page)`）+ 结果列表（封面 `artwork` / 标题 / 歌手 / 时长 / 平台徽标）+「加载更多」按 `isEnd` 控制 + 每行「播放」（`musicPluginMedia` 取 `url`）「收藏进歌单」；空态：「还没有搜索到曲目，试试别的关键词或先安装音源插件」 |
| 主体 C · 歌单 | 歌单列表 `playlistList` + 新建 `playlistCreate` / 删除 `playlistRemove`；展开后曲目为**本地与在线混合**（`kind` 徽标区分，`key` 去重），`playlistAddTrack` / `playlistRemoveTrack`；点击直接进播放队列 |
| 主体 D · 音源插件 | 已装插件卡（`platform` / `version` / `error`，加载失败项红字提示）+「＋ 安装插件（.js）」`musicPluginAdd` + 卸载 `musicPluginRemove`；底部固定合规说明：「播放器本体不内置任何音源。插件由你自行安装，可发起网络请求，请自行鉴别来源；版权责任由使用者承担。已内置的『开放音乐·ccMixter』为 CC 授权社区公开曲库。」 |
| 底部常驻播放条 | 旋转黑胶缩略 + 曲名 / 歌手 + 上一首 / 播放暂停 / 下一首 + 磁带式波形进度条（可拖拽）+ 音量；**统一队列**同时容纳本地与在线曲目，切换时按 `kind` 分流取源 |
| 歌词抽屉 | 从播放条上滑展开，时间轴歌词逐行高亮（本地 `musicLrc` → `{lines:[{time,text}]}`；在线由 `musicPluginMedia` 回带主进程已解析的时间轴），无歌词时显示「这首还没有歌词」 |

**「如何听更多音乐」的可行组合（本轮落地）**：
`本地曲库（musicList/musicAddDir/musicRemoveDir + buddy://music/<id>）` + `在线音源（musicPluginList/musicPluginAdd/musicPluginRemove/musicSearch 分页/musicPluginMedia 取直链与歌词）` + `歌单（playlist* 混合收藏本地与在线）` + `统一播放队列` + `歌词（musicLrc / musicPluginMedia）`。
其中**「更多」来自两处现成能力**：① 随包首启自动安装的内置 CC 音源插件 `开放音乐·ccMixter`（`main/index.js` `ensureBundled`），开箱即可搜索在线曲目；② MusicFree 协议兼容宿主允许用户自行安装任意 `.js` 音源插件扩展平台数量。**不内置第三方曲库、不编造直链、不新增通道**。

---

### 4.2 壁纸 ·「光栅画廊 / PRISM GALLERY」

#### 画风定义（与既有三套明显区分）

**冷白 · 极简展陈 · 大图主导**。冰白底 `#f2f7fb` / 冰蓝 `#7fd4f5` 与深墨蓝 `#122033` 文字 / 极细灰蓝线 `#d8e6f0`；大面积留白、几乎无阴影、2 列大图卡片带 1px 细边框、悬浮时一道横向光斑扫过（纯 CSS）。视觉母题是**画廊灯箱 / 策展标签 / 光栅**，观感接近 Wallpaper Engine 创意工坊的资源墙。与 `#app-settings` 的浅灰 OriginOS 区分点：更**冷**、更**亮**、以**大图**而非列表行信息为主、以「浏览与策展」而非「设置与开关」为交互基调；与暖黑胶、深绿玻璃、深蓝 HUD 的区分更明显。

#### 布局分区

| 区 | 内容 |
| --- | --- |
| 头部 | 返回 ‹ · 标题「壁纸」· 右侧「当前：xxx / 未启用」激活状态（由 `onWallpaperChanged` 的 `{mode,path,active}` 回刷） |
| 工具条 | 搜索框（按名称 / 标签过滤）+ 分类 chip：`全部` / `动态网页` / `视频` / `我的收藏` / `内置`；chip 计数随资源库变化 |
| 主体 · 资源库网格 | 2 列卡片。每张：缩略预览（HTML 用沙箱 iframe 静态快照 / 视频用 `<video muted>` 首帧 / 内置条目用程序化天气插画）+ 名称 + 类型徽标（`HTML 动态` / `视频` / `系统`）+ 标签 chip + 右上收藏星 + 底部「应用」按钮；**当前生效项**加冰蓝描边与「使用中」角标。内置动态壁纸条目固定首位，来自 `getState().bundledWallpaper`（`weather-wallpaper.html`） |
| 详情 / 预览浮层 | 点卡片展开：大图沙箱预览 + 元信息（类型 / 路径末段 / 标签）+ **参数滑杆：亮度、速度**（明确标注「预览调节，不作用于桌面」，见 P0-4 契约提醒）+「应用到桌面」`wallpaperSet({mode,path})` +「取消」 |
| 底部操作条 | 「＋ 添加网页壁纸」`wallpaperPick('html')` / 「＋ 添加视频壁纸」`wallpaperPick('video')` / 「关闭壁纸」`wallpaperSet({mode:'off', path:''})`；添加成功后入网格并持久化到渲染层 localStorage |
| 空态 | 「资源库还空着，内置天气动态壁纸可以直接应用，也可以添加你自己的 HTML / 视频壁纸」 |

**「像壁纸引擎一样的资源选择」的落地清单**：资源库网格 ✅、分类 ✅、标签 ✅、搜索 ✅、收藏 ✅、预览 ✅、一键应用 ✅、内置动态壁纸条目 ✅、当前生效回显 ✅、亮度/速度参数（P0 预览级 / P1 落盘级）✅。
**资源元数据的存放策略**：分类 / 标签 / 收藏 / 用户自定义名称全部放**渲染层 localStorage**（键带版本如 `buddy.wallpaper.library.v1`，白名单过滤 + 去重 + 坏数据回落默认，纪律对齐 `renderer/panel/apps.js` 的 `STORAGE_KEY`），**不新增 IPC、不改主进程存档**。真实壁纸的生效与重启恢复仍由 `main/wallpaper.js` 既有 `settings.wallpaper` 负责。
**安全边界**：预览容器只在手机窗内、不承载完整交互（避免用户 HTML 的联网/脚本影响陪伴窗）；禁止导航与新开窗口（对齐 `main/wallpaper.js` 的 `will-navigate` 拦截与 `setWindowOpenHandler` deny）；完整交互以桌面壁纸窗为准。

---

### 4.3 角色 ·「全息档案 / HOLO DOSSIER」（用户指定：炫酷科技风）

#### 画风定义（与既有三套明显区分）

**深空紫黑 · 霓虹青 · 全息投影 · 数据密集**。近黑底 `#070a18` / 舱体 `#0e1430` / 霓虹青 `#4de2ff` 主色 / 品红 `#ff6bcb` 强调 / 冷白字 `#e8f6ff`；六边形网格、缓慢下移的扫描线、 holographic 投影环、发光数据条、四角定位框、等宽数字。与 `#app-chat` 的「深蓝科技 HUD」区分：chat 是**横向通讯终端**（会话气泡 / 频率条 / `CH-01 LINK ACTIVE`），角色是**竖向全息投影舱**（立绘投影 / 环形扫描 / 属性雷达 / 档案编号 `DOSSIER-0x…`），配色更偏紫黑+青+品红而非蓝绿，信息密度更高但结构完全不同。与暖黑胶、冷白画廊、深绿玻璃、浅灰设置均一眼可辨。

#### 布局分区

| 区 | 内容 |
| --- | --- |
| 头部 | 返回 ‹ · 标题「角色档案」· 右侧档案编号 `DOSSIER / <当前形象标识>` + 在线状态灯 |
| 主体上 · 全息立绘舱 | 居中当前桌宠立绘（内置 `buddy://app/pet/skins/*.png` / 自定义 `buddy://userdata/user-roles/*.png`），外罩旋转投影环 + 上下扫描线 + 六边形底纹 + 四角定位框；`setAppearance` 切换后经 `onAppearanceChanged` 即时换图；加载失败回落 🐣 emoji，不出现破图 |
| 主体中 · 身份与属性 HUD | 身份条：名称（`getState().currentPetName` / `roleRename`）· `Lv.{level}` · 经验条 · 可分配属性点 `points`；下方 **四维属性雷达**（纯 SVG：`power` 力量 / `agility` 敏捷 / `wisdom` 智慧 / `charm` 魅力），每个顶点带「＋」按 `roleAllocate(attr)` 加点，加完即时重绘并扣 `points`；数据来自 `roleProgress()` |
| 主体下 · 三分页 | **① 形象**：内置立绘墙 + 自定义角色墙（`roleList`）、「＋ 上传」`roleAdd` / `roleEditorOpen`（抠图工作台）、重命名 `roleRename`、删除 `roleRemove`、样式 `roleStyleSet`、`setAppearance` 应用；当前项加青色描边。**② 养成**：每日签到 `roleCheckin`（当日幂等，显示 `streak` 连签 / `totalCheckins` 累计）、每日任务 3 项（聊天 / 待办 / 互动，`roleTaskDone`，完成态点亮 + 经验提示）。**③ 陪伴**：复用 `companionAction('state')` **同一份 state** 展示好感度等级 / 进度环 / 纪念物 / 互动历史（与应用商城角色卡一致，不另拉数据） |
| 底部状态条 | `SYNC · LOCAL` / 属性点余额 / 最近一次操作反馈（**应用内局部提示**，不复用会跨 app 残留的全局 toast） |

**复用的现有数据（全部零改造）**：`roleProgress()` 的 `{level, exp, points, attrs:{power,agility,wisdom,charm}, lastCheckin, streak, totalCheckins, tasks}`（来自 `main/role-progress.js`，该文件注释本就写明「为后续内置闯关游戏预留的数据层」）；`roleList` / `roleAdd` / `roleRemove` / `roleRename` / `roleStyleSet` / `roleEditorOpen`；`setAppearance` / `onAppearanceChanged` / `getState`（`currentRoleStyle`、`currentPetName`、`settings.appearance`）；`companionAction('state')` 的好感度与纪念物。

---

### 4.4 三套新画风与既有画风对照（确保「彼此独立且都精美」）

| 应用 | 主色 / 明度 | 视觉母题 | 形状语言 | 与既有的区分点 |
| --- | --- | --- | --- | --- |
| **音乐** 琥珀点唱机 | 深可可 + 琥珀金 · 暗暖 | 黑胶 / 唱臂 / 频谱 / 磁带进度 | 圆形、模拟质感、噪点 | 唯一暖色；与深蓝 HUD、深绿玻璃、浅灰设置、冷白画廊、紫黑全息全部色温相反 |
| **壁纸** 光栅画廊 | 冰白 + 冰蓝 · 高亮 | 画廊灯箱 / 大图网格 / 光斑 | 大图卡片、留白、细线 | 唯一高亮冷白；比浅灰设置更冷更亮、以图片而非列表为主 |
| **角色** 全息档案 | 紫黑 + 霓虹青/品红 · 极暗 | 全息投影 / 扫描线 / 属性雷达 | 竖向舱体、六边形、HUD | 与深蓝 chat 同属科技但**结构完全不同**（投影舱 vs 会话终端），配色更紫更霓虹 |
| （既有）聊天 | 深蓝 + 青绿 · 暗 | 网格 / 频率条 / 会话气泡 | 横向终端 | — |
| （既有）待办 | 深绿 · 暗 | 玻璃拟态 | 半透明卡片 | — |
| （既有）设置 | 浅灰 · 亮 | OriginOS 卡片 / 开关 | 分组列表行 | — |

---

## 5. 「之前的界面用不到可以删了」处理建议

### 5.1 结论（先给判断）

用户真实意图是**「不再从右侧弹出独立面板」**，而非「把磁盘上的旧文件全部删掉」。因此本轮建议采用 **「逻辑下线 / 入口收口」而非「物理删除」**：

- 三项 `kind` 改 `'app'` 后，手机桌面点音乐 / 壁纸 / 角色一律在手机窗内全屏运行，**用户再也点不开右侧独立面板** → 用户诉求已 100% 满足；
- 旧 panel 的四个 js、三个 `#view-*` section 与对应 CSS **保留但不再作为可达入口**（dead-but-present 兼容层），避免触碰 396 项单测与 panel 商城的既有 stub 链；
- 物理清理作为**独立技术债任务**列 P1-4，放到后续版本执行。

> 直接物理删除会在本轮引入远高于收益的回归风险，理由见 5.3 / 5.4。

### 5.2 建议「删除 / 下线」的部分（本轮执行）

| 对象 | 动作 | 说明 |
| --- | --- | --- |
| `main/companion.js` 中三项 `kind:'panel', view:'…'` | **改为 `kind:'app'`** | 手机侧对这三 id 的 `openPanel(app.view)` 调用路径随之失效（逻辑删除） |
| `renderer/companion/companion.js` 中 `openAppById` 的 `kind==='panel'` 分支 | **保留代码，仅加 deprecated 注释** | 改后该分支无实际调用者，但 `test/companion.test.js:598` 静态契约逐字断言 `if (app.kind === 'app') { openPhoneApp(appId); return; }` 所在函数体，删分支易误伤；保留零风险 |
| `renderer/panel/apps.js` `APP_CATALOG` 中 music / wallpaper / role 三条 `action:'view'` 卡片 | **本轮建议不动**（见 5.5） | 若产品坚持「旧商城也收口」，可改为点击后提示「请到手机内打开」或移除三条卡片，但需同步改 `test/apps-store.test.js`；属可选增量 |
| 用户可见的「右侧独立面板」入口 | **全部下线** | 由 P0-1/P0-2 天然达成，无需额外开关 |

### 5.3 建议「保留」的部分（本轮及物理清理时都需谨慎）

| 文件 / 对象 | 保留理由（已核验的真实依赖） |
| --- | --- |
| `renderer/panel/role-upload.js` | **绝对不可删**。被 `renderer/cutout-editor/editor.js:24` 静态 import 纯函数（`autoCutoutPixels/fitSize/clampTolerance`）、`renderer/panel/settings.js:21`、`renderer/panel/role-app.js:14` import；并被 `test/cutout-algorithm.test.js:21`、`test/cutout-editor.test.js:238/291`、`test/qa-behavior.test.js:477/551`、`test/theme.test.js:161` 直接读取源码并断言。删除会同时打断抠图工作台、面板设置与 4 个测试文件 |
| `renderer/panel/music.js`、`wallpaper-panel.js`、`role-app.js` | 被 `renderer/panel/panel.js:10-13` **静态 ESM import**；且 `test/apps-store.test.js:111-114`、`test/pet-name.test.js:442-445`、`test/qa-behavior.test.js:161-164` 用**逐字字符串 replace 这三行 import** 来注入 stub 后执行 `panel.js`。删除文件 → import 解析失败 → panel 整个模块加载失败；改动 import 行 → stub 失配 → 多个测试替身失效 |
| `renderer/panel/panel.html` 的 `#view-role` / `#view-music` / `#view-wallpaper` 与 `panel.css` 对应样式块 | `test/apps-store.test.js:217` 断言 `PANEL_HTML` 含 `id="view-role"`；`panel.css` 有 `#view-wallpaper` / `#view-music` / `.role-app-*` 成套样式。删除需同步改测试 |
| `renderer/wallpaper/wallpaper.html`、`wallpaper.js`、`bundled/weather-wallpaper.html` | **这不是旧面板，是桌面壁纸运行层**：`main/wallpaper.js` 的 `WALLPAPER_PAGE` / `BUNDLED_WALLPAPER` 指向它，`wallpaperSet` 依赖，`getState().bundledWallpaper` 下发给新壁纸应用。删了新功能直接不可用 |
| `renderer/cutout-editor/`、`renderer/paint/`、`renderer/video/`、`renderer/game/` | 分别是 `cutout(editor)` / `paint(tool)` / `video(tool)` / `game(tool)` 四个桌面应用的实际载体，本轮不改这四个应用 |
| `main/music.js` / `music-plugin.js` / `playlist.js` / `wallpaper.js` / `role-progress.js` / `companion.js` | 新三应用的全部数据来源，零改造复用 |

### 5.4 对 396 项单测的影响与规避方式

**本轮必改（仅 2 处，均在 `test/companion.test.js`）**：

| 位置 | 现有断言 | 问题 | 规避方式 |
| --- | --- | --- | --- |
| `:559-560` | `assert.ok(PHONE_DOWNLOAD_APPS.every(app => app.kind !== 'app'), '下载应用仍走 panel/tool/editor…')` | **v2.2.0 改 kind 后必然失败** | 改为：断言 `music/wallpaper/role` 三项 `kind==='app'` 且 `view===id`，其余四项 `cutout/paint/video/game` 的 `kind` 均不为 `'app'`；语义从「下载应用不得进手机」升级为「仅这三项进手机」 |
| `:636-642` | `pkg.version === '2.1.0'`、`APP_VERSION = '2.1.0'` | 版本升 2.2.0 后失败 | 三处同步改 2.2.0（package.json / `companion.js` / 该断言） |

**必须原样保留、可作验收锚点的断言**：
- `:509` `Object.values(IPC).length === 79`（零新增通道的直接证据）；
- `:491-493` / `:619-620` 渲染层不得出现 `IPC.` 常量与 `companion:*` 通道字符串、须保留 `window.__buddyCompanion`；
- `:598-612` `if (app.kind === 'app') { openPhoneApp(appId); return; }`、`openPhoneApp/closePhoneApp/navigateBack`、`appStack.push`、`dataset.app`；
- `:540-541` `scrollbar-width: none` + `::-webkit-scrollbar`；
- `:565-594` 三个既有 `#app-*` DOM 与 CSS 类清单（**新增三个 app-view 不影响，纯追加**）。

**物理删除旧文件会额外打断的测试（故本轮不做）**：`test/apps-store.test.js`（3 行 import stub + `id="view-role"` 断言）、`test/pet-name.test.js`（3 行 import stub）、`test/qa-behavior.test.js`（3 行 import stub + `role-upload.js` 源码读取）、`test/cutout-algorithm.test.js`、`test/cutout-editor.test.js`、`test/theme.test.js`（`role-upload.js` 源码读取与断言）。规避方式即 **P1-4 独立任务**：一次性同步修改 `panel.js` / `panel.html` / `panel.css` / `apps.js` 与上述 6 个测试文件，跑全量 396/396 后再合入。

### 5.5 对 panel 应用商店的影响（两套安装状态并存，不要合并）

`renderer/panel/apps.js` 的旧商城是**独立体系**：安装状态存渲染层 `localStorage['buddy.apps.installed.v1']`，`APP_CATALOG` 的「打开」走 `panel.js openApp → setView(view)` 切到旧子页。而手机商城是 `userData/companion/companion.json` 的 `phone.installed`，经 `companionAction('appInstall'/'appRemove')` 管理。**两套状态互不影响、不要在本轮合并**（合并会牵动存档归一化与既有测试）。

- 本轮建议 **旧商城保持原样**：旧子页文件仍在，商城「打开」仍可用，只是不再是用户主路径；
- 「获取」仍只写 localStorage，不会与手机桌面槽位冲突；
- 若后续 P1-4 物理清理旧子页，则须同步把 `APP_CATALOG` 中三条 `action:'view'` 卡片改为「到手机内打开」提示或移除，并更新 `test/apps-store.test.js` 的目录断言。

---

## 6. 「以后还要制作偏向地牢探险的游戏」——本轮只做扩展点预留

**明确：本轮不实现任何游戏本体、不写关卡 / 战斗 / 掉落 / 存档逻辑、不改动现有「雷霆战机」。** 只预留以下 5 个「以后加游戏时不用改底层」的挂点：

| # | 扩展点 | 本轮预留方式 | 验收 / 边界 |
| --- | --- | --- | --- |
| 1 | **应用目录可扩展** | `PHONE_DOWNLOAD_APPS` 已是主进程静态目录 + `APP_IDS` / `DOWNLOAD_IDS` 白名单自动派生；将来只需**追加一条** `{ id:'dungeon', name:'地牢探险', kind:'tool' 或 'app', … }`，`companionAction('appInstall')` / `state().phone.downloadable` / 商城列表即自动覆盖，无需改存档结构、无需新增通道 | 本轮不得预置 `dungeon` 条目（避免空图标 / 死入口）；仅在 `main/companion.js` 目录注释中写明「新增游戏类应用只需追加目录项」 |
| 2 | **桌面槽位** | 现有 24 格（4×6），系统 4 + 下载 7 = 11 已用，余 13 格；`installApp` 自动找空位、`moveApp` 支持交换、`removeApp` 支持重新获取 | 新增游戏直接占用一个空位即可；本轮不改 `PHONE_SLOTS`、不改 `normalizeState` 的槽位冲突重排逻辑 |
| 3 | **角色养成数据可直接复用** | `main/role-progress.js` 的四维属性 `power/agility/wisdom/charm`、等级 / 经验 / 属性点 / 每日任务，注释本就写明「为后续内置闯关游戏预留的数据层」；本轮角色应用把它可视化（雷达图 + 加点 + 签到 + 任务），**未来地牢游戏直接消费同一份档案即可** | 本轮不改该 service 的任何字段与数值规则；`gameState` / `gameFinish` / `gameAction` 三个既有 API 属雷霆战机，地牢游戏是否复用由架构师届时决定 |
| 4 | **QA 钩子与静态契约可扩展** | `window.__buddyCompanion` 本轮新增 `music()` / `wallpaper()` / `role()` 只读快照；命名与结构保持「一应用一快照」的可扩展形态，将来追加 `dungeon()` 不需改钩子框架。新增静态契约按「应用 id 白名单 + DOM id + CSS 命名空间 + API 名单」的表格化写法组织，便于追加行 | 真机冒烟新增用例沿用既有 CDP 框架，点击前等 DOM 就绪；58/58 基线保持全绿 |
| 5 | **商城分类（可选，P2-3）** | 在 `PHONE_DOWNLOAD_APPS` 条目上预留可选 `category` 字段（如 `工具` / `创作` / `游戏`），渲染层按分组展示；**数据层静态目录扩展，不改 `companion.json` 存档结构、不新增通道** | 本轮可不实现，但目录项结构不要写死成不可扩展的字面量；若实现，`雷霆战机` 归入「游戏」分组，为地牢游戏留好位置 |

**默认产品决策（无需用户拍板）**：地牢探险将来作为**新增的独立桌面应用**接入，保留「雷霆战机」，两者并列在「游戏」分类下。

---

## 7. 待确认问题

用户已授权「角色界面你看着设计」「功能你看着来」，以下均**已按默认方案写入本 PRD 并可直接执行**，仅当与用户预期不符时才需回复确认；除此之外无其它待澄清项。

| # | 问题 | 本 PRD 默认方案 | 什么情况下才需要用户拍板 |
| --- | --- | --- | --- |
| 1 | 「听更多音乐」是否要随包**再内置 1–2 个第三方在线曲库**？ | **否**。本轮只暴露「已内置的 CC 授权 `开放音乐·ccMixter` + 用户自装 MusicFree 协议插件」两条路径，不内置任何第三方曲库、不编造直链、不做下载。这既是合规硬约束，也是零新增通道下唯一可交付的方案 | 若用户期望「开箱即有海量商业曲库且无需自装插件」，则超出本产品合规边界与现有能力，需另行讨论授权与技术方案 |
| 2 | 壁纸的**亮度 / 速度**是否本轮就要真正作用于桌面壁纸？ | **本轮只做手机内预览级调节**（P0-4），真正落盘列为 **P1-1**。原因：现有 `wallpaperSet` 契约只有 `{mode, path}`，落盘需改 `main/wallpaper.js` + `renderer/wallpaper/*` + 相关单测（不新增通道，但属主进程契约变更） | 若用户坚持「本轮必须生效」，则需把 P1-1 提为 P0 并接受主进程契约变更与额外测试工作量 |
| 3 | 旧 panel 界面是否**本轮就物理删除**？ | **否，本轮逻辑下线、文件保留**；物理清理列 **P1-4** 独立技术债任务（理由见第 5 节：牵动 6 个测试文件与抠图工作台） | 若用户明确要求「磁盘上也不许留旧文件」，则把 P1-4 提为 P0 并同步安排 6 个测试文件的改造与全量回归 |

---

## 附录 A：本轮可复用的现有 API 清单（零新增通道）

> 全部来自 `preload/preload.js` 已暴露的 `buddyAPI`，**逐字核对**。渲染层禁止出现任何 IPC 通道字符串。

| 应用 | 可复用 API |
| --- | --- |
| 音乐 | `musicList` `musicAddDir` `musicRemoveDir` `musicLrc` `musicPluginList` `musicPluginAdd` `musicPluginRemove` `musicSearch(platform,keyword,page)` `musicPluginMedia(platform,musicItem)` `playlistList` `playlistCreate` `playlistRemove` `playlistAddTrack` `playlistRemoveTrack` |
| 壁纸 | `wallpaperPick(kind)` `wallpaperSet({mode,path})` `onWallpaperChanged` `getState`（`bundledWallpaper` / `settings.wallpaper`） |
| 角色 | `roleList` `roleAdd` `roleRemove` `roleRename` `roleStyleSet` `roleEditorOpen` `roleProgress(id)` `roleAllocate(attr,id)` `roleCheckin(id)` `roleTaskDone(taskId,id)` `setAppearance` `onAppearanceChanged` `getState`（`currentRoleStyle` / `currentPetName` / `todoCategories`） |
| 陪伴 / 共享 | `companionAction(action,payload)`（白名单 `state/checkin/gift/interact/appInstall/appMove/appRemove/weather`）、`companionOpen` `onCompanionNavigate` `getState` `themeSet` `onThemeChanged` `netStatus` `fileOpen` |
| 数据结构速查 | `musicList → {dirs, tracks:[{id,title,artist,album,hasLrc}]}`；本地音频 `buddy://music/<id>`；`musicLrc → {lines:[{time,text}]}`；`musicSearch → {data:[{platform,id,title,artist,album,artwork,duration,url}], isEnd}`（page 0 起始）；`musicPluginMedia → {url, headers}` + 主进程已解析的时间轴歌词；`playlist` 曲目 `kind:'local'\|'online'`、`key` 去重；`wallpaperSet` 仅 `{mode:'off'\|'html'\|'video', path}`；`onWallpaperChanged → {mode,path,active}`；`roleProgress → {level,exp,points,attrs:{power,agility,wisdom,charm},lastCheckin,streak,totalCheckins,tasks}`；`getState().bundledWallpaper` 为内置天气壁纸绝对路径 |
| 只读协议 | `buddy://app/`（内置立绘 / 静态资源）、`buddy://userdata/`（自定义角色 PNG）、`buddy://music/`（本地音频） |

---

## 附录 B：测试基线影响清单（交付架构师 / QA）

| 类别 | 对象 | 动作 |
| --- | --- | --- |
| **必改** | `test/companion.test.js:559-560` | `PHONE_DOWNLOAD_APPS.every(kind !== 'app')` → 改为「三项为 app、其余四项非 app」 |
| **必改** | `test/companion.test.js:636-642` + `package.json` + `companion.js APP_VERSION` | 版本 `2.1.0` → `2.2.0`，三处逐字一致 |
| **新增** | `test/companion.test.js` v2.2.0 静态契约组 | 新增：三个 `#app-music/#app-wallpaper/#app-role` DOM、三套 CSS 命名空间、三应用接真实 API 名单、三应用不调用 `openPanel()`、QA 钩子新增键、隐藏滚动条规则 |
| **原样保留** | `test/companion.test.js:509` | `Object.values(IPC).length === 79` —— 零新增通道的验收锚点 |
| **原样保留** | `test/companion.test.js:491-493 / 598-620 / 540-541 / 565-594` | 渲染层无 IPC 字符串、路由函数体、QA 钩子、滚动条隐藏、既有三应用 DOM/CSS 清单 |
| **不动** | `test/apps-store.test.js` `test/pet-name.test.js` `test/qa-behavior.test.js` `test/cutout-algorithm.test.js` `test/cutout-editor.test.js` `test/theme.test.js` | 本轮不物理删旧文件 → 这些文件的 import stub / 源码断言保持有效；仅在 P1-4 才同步改造 |
| **回归目标** | 全量单测 `node --test test/*.test.js` | **396/396 全绿**（允许新增用例，不允许删改既有断言语义） |
| **回归目标** | 真机冒烟（CDP + Node22 WebSocket，dev 与 PACKAGED 双模式，QA 钩子 `window.__buddyCompanion`） | **58/58 全绿**；新增用例点击前必须等 DOM 就绪（target 出现早于 ESM 执行） |
| 备注 | 本轮核验时工作区未检出 `qa-smoke/` 目录 | 冒烟基线数据以主理人提供的 58/58 为准；新增用例按其既有 CDP 框架扩展，勿臆测脚本路径 |

---

*文档结束 · 许清楚（Xu）· 产品经理 · v2.2.0 增量 PRD*
