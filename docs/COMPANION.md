# 陪伴系统：手机 / 物品栏 / 赠送 / 成就（v3.3.0）

> **v3.1.0 商城新应用**：手机「应用商城」新增「漫剧」（`kind:'tool'`），获取后以独立窗口打开。它对照 open-apex-drama 复刻首页 / 分类 / 看剧 / 追剧 / 我的五 Tab、深色详情与沉浸式播放器，支持分镜漫剧、本地视频、追剧历史、弹幕、倍速、定时、WebDAV 同步与更新检查。新增 1 个 IPC 通道 `drama:sync`（总 85）。详见 `docs/DRAMA-PRD.md`、`docs/DRAMA-DESIGN.md`、`docs/QA-REPORT-DRAMA.md`。陪伴系统本身的规则 / 存档 / 三 Tab 路由不变。

> **v3.0.0 商城新应用**：手机「应用商城」新增「磁盘清理」（`kind:'tool'`），获取后以独立窗口打开。它只读扫描磁盘、识别已装应用与大文件夹、进入路径逐层查看，并对文件用途做智能说明（已识别 / 推测 / 未知三档，未知不臆测、不可删）；删除仅移入回收站、需根目录护栏 + 二次确认 + 免责勾选。新增 2 个 IPC 通道（总 84）。详见 `docs/DISK-CLEANER-PRD.md`、`docs/DISK-CLEANER-DESIGN.md`、`docs/QA-REPORT-DISK-CLEANER.md`。陪伴系统本身的规则 / 存档 / 三 Tab 路由不变。

## 背景

v1.9.0 之前，桌宠底部快捷栏是「聊天 / 待办 / 设置」，点开的是面板子页。v2.0.0 把它改成 **「物品栏 / 赠送 / 手机」**，并新增一个**独立的陪伴窗口**（`Buddy 手机`），把「养成式陪伴」做成一条完整闭环：

```
每日签到 → 得到纪念物品 → 放进我的世界式背包（悬停看故事）
        → 在「赠送」页选一件送给 Buddy → 好感度 + 等级提升 → 桌宠本体说话/做表情
        → 在「应用商城 → 角色」区看到关系变化
手机桌面 → 时间与每日天气 → 应用商城下载软件 → 桌面左键打开 / 右键编辑位置或删除
```

桌宠快捷栏同时做了玻璃拟态美化并接入主题调色；切换配色时**桌宠窗、面板窗、陪伴窗三窗同步**。

**v2.1.0 的关键变化**：手机桌面上的四个自带软件原本只有「应用商城」真正在手机里跑，`chat / todo / settings` 仍会调用 `openPanel()` 弹出右侧独立面板窗。v2.1.0 把这三件套的 `kind` 从 `panel` 改为 `app`，在陪伴窗内新增 `#app-chat` / `#app-todo` / `#app-settings` 三个全屏 `app-view`，与商城共用一套显隐路由和返回栈：

- **聊天**：微信式会话结构（返回 / 联系人 / 更多、时间戳、左右气泡、头像、图片贴图、输入栏），但整体换成深色科技 HUD——22px 网格、扫描线、频率条、六边形头像、发光气泡、`CH-01 / LINK ACTIVE / AES · LOCAL` 状态条；接真实 `chatSend`，含本地规则 / 天气 / 文件 / AI / 联网策略角标、等待气泡、来源链接、快捷短语与表情面板。
- **待办**：沿用截图的深绿玻璃拟态，接真实 `todoList / todoAdd / todoToggle / todoRemove`，分类与子分类来自 `app:getState` 的 `todoCategories`，含快捷时间条、筛选 chip、勾选 / 删除 / 过期标红。
- **设置**：参考 vivo / OriginOS 亮色卡片（浅灰底、大标题「设置」、顶部「调节屏幕色彩」提示卡、账号卡、分组行、彩色图标、开关、搜索设置项），接真实 `settingsGet / settingsSet / themeSet / aiTest / indexStatus / indexRebuild / netStatus / setAppearance`，并有 8 个二级详情页（账号 / 隐私 / AI / 主题 / 形象 / 索引 / 网络 / 关于署名）。

三者与商城共用 `.app-status` 状态栏（每秒同步本机时间）和 `.app-gesture` 手势导航键；返回键优先关设置二级页，再回退应用栈，最后回桌面。**全程不新增 IPC 通道**，仍复用既有 `chat:* / todo:* / settings:* / index:* / net:* / theme:* / ai:*` 请求通道。

## 模块与链路

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 数据层 | `main/companion.js` | 纯 Node 服务，24 件纪念物 / 稀有度 / 6 级好感 / 签到 / 赠送 / 互动 / 手机桌面布局；`userData/companion/companion.json` 原子写（tmp + rename） |
| IPC | `main/constants.js`、`main/ipc.js` | 3 个通道（open / action / navigate），`COMPANION_ACTION` 单一 action 白名单 |
| 桥接 | `preload/preload.js` | `companionOpen` / `companionAction` / `onCompanionNavigate` |
| 窗口 | `main/tools.js` | `COMPANION_WINDOW`（420×780）、`openCompanion(tab)`、`getCompanionWindow()`；已存在窗口不重建，改推切页 |
| 桌宠快捷栏 | `renderer/pet/pet.html`、`pet.css`、`pet.js` | 三按钮 + SVG 图标 + 玻璃拟态 + `applyPetTheme()` |
| 陪伴窗 | `renderer/companion/companion.html`、`companion.css`、`companion.js` | 手机桌面 / 应用商城 / **手机内聊天 · 待办 · 设置** / 角色好感度 / 物品栏 / 赠送 / 调色 / 时间天气 |

窗口地址 `buddy://app/companion/companion.html`，**不加入 `TOOL_IDS`**（不是「工具窗口」，是独立的陪伴中心）。`COMPANION_TABS = ['phone','bag','gift','achievement']` 在 `main/constants.js` 与 `main/tools.js` 共用，非法 tab 一律回落 `phone`；其中 `achievement` 仅作为**内部路由白名单**（商城 / 桌面图标入口），v2.7.0 起顶部不渲染该页签。

**v2.8.0 UI 美化增量**：① 成就页新增「← 返回」按钮，点击回手机桌面（沿用 `setTab('phone')` 清栈）；② 顶部「手机 / 物品栏 / 赠送」页签由 999px 胶囊改为 **7px 矩形小圆角**，选中态渐变/发光保留；③ 陪伴窗四角改 **14px 平滑圆角**，保持不透明底色、8 帧像素一致无残影；④ **手机改固定尺寸窗口**——`resizable:false`、移除最大化按钮，只留最小化与关闭；⑤ 雷霆战机 / 地牢 / 画板 / 剪辑 / 抠图工作台五个工具窗也统一改为无框自绘科技风标题栏，窗口控制复用 `companion:action` 的 `windowMin/windowMax` 并新增 `target` 白名单，**IPC 通道总数仍 82**。详见 `docs/QA-REPORT-UI-POLISH.md`。

**v2.7.0 美术修复增量**：① 顶部「成就」页签移除，顶部严格只保留 **手机 / 物品栏 / 赠送** 三项；成就仍作为可下载应用存在于商城，获取后从手机桌面图标打开同一只读成就墙（地牢 17 项 + 雷霆 9 项双 Tab），返回栈安全；② 无框自绘标题栏改为**不透明渐变背景 + 隔离层 + 稳定合成**，移除 `backdrop-filter` / 伪元素叠加 / 持续动画，连续 8 帧 PNG 完全一致，消除旧内容残影；拖拽与三个窗口按钮的 drag/no-drag 分区不变。零新增 IPC 通道（仍 82）。详见 `docs/QA-REPORT-ART-FIX.md`。

**v2.6.0 三项 UI 增量（历史）**：① 成就除顶部页签外，也作为可下载应用进入应用商城，获取后出现在手机桌面，点击复用同一只读成就页（顶部页签已在 v2.7.0 移除）；② 陪伴窗改无框 `frame:false`，用自绘科技风标题栏替代原生标题栏与 File/Edit 菜单，支持拖拽、最小化、最大化/还原、关闭；窗口控制走 `companion:action` 白名单，**IPC 通道总数仍 82**；③ 顶部页签改 999px 胶囊圆角，选中态科技渐变/发光/平滑过渡。关闭按钮语义与原生窗口一致：**只关闭陪伴窗，不退出整个应用**，桌宠与主进程继续运行。

## 三个入口与三页

桌宠快捷栏三个 `data-companion` 按钮都走 `window.buddyAPI.companionOpen(tab)`：

- **物品栏 / 赠送**：共用 `#page-bag`，靠 `bagMode = 'bag' | 'gift'` 切换文案与按钮状态。
- **手机**：`#page-phone`，默认页。
- 窗口已存在时，`COMPANION_OPEN` 返回 `existing: true`，主进程向该窗口推 `COMPANION_NAVIGATE`，陪伴窗调 `setTab()` 切页，**不重载页面**（不丢背包 hover / 商城滚动位置）。

> **切页必须重绘**：`setTab()` 改完 `bagMode` 与 `dataset.mode` 后必须调 `renderBag()`。否则切到赠送页时 `data-mode` 已变但 DOM 仍是物品栏，标题停在「物品栏」、`#btn-gift` 仍置灰，赠送链路直接断掉。已由 `test/companion.test.js` 的静态契约锁死。

## 数据模型

### 纪念物品

`ITEM_CATALOG` 24 件，每件有唯一 id / 名称 / emoji 图标 / 稀有度 / 一段「和 Buddy 共度的那一天」的纪念文案。稀有度四档：

| 稀有度 | 好感加成 | 件数 |
| --- | --- | --- |
| 普通 common | +5 | 10 |
| 珍贵 rare | +9 | 8 |
| 史诗 epic | +14 | 5 |
| 传说 legendary | +25 | 1（原点钥匙） |

签到按累计次数轮换 `ITEM_CATALOG[(total-1) % 24]`，**24 天内不重样**；连签满 7 的倍数改从史诗/传说池按日期哈希挑一件，连签满 30 天必出「原点钥匙」。签到当天幂等，断签后连续天数重置为 1 但累计天数不清零。背包满 45 格时挤掉最旧的一件并记一条历史，绝不丢弃当天纪念物。

物品实例 `uid = ci-<日期>-<物品 id>`；`state()` 下发时由 `decorate()` 附上名称、图标、稀有度标签、颜色、好感加成与文案，渲染层不再自行拼目录。

### 好感度

6 级：初识(0) / 熟悉(30) / 信赖(80) / 亲密(160) / 挚友(300) / 羁绊(520)，每级有称号、专属台词与进度环。赠送按稀有度加好感，跨阈值时 `leveled: true` 并切换台词；每日「戳一戳」最多 3 次、每次 +2，跨天自动重置。

### 手机桌面

- 24 格（4 列 × 6 行）；4 个系统软件 `chat / todo / store / settings` 出厂占 0..3，**不可删除但可编辑位置**。
- **v2.1.0：`chat / todo / settings` 的 `kind` 是 `app`，`store` 是 `store`**——四者都在手机内全屏 `app-view` 运行，由 `openPhoneApp()` / `closePhoneApp()` / `navigateBack()` 统一路由，共用 `activeApp` 与 `appStack` 返回栈。系统三件套不再调用 `openPanel()`；右侧独立面板窗只留给下载应用的完整功能页。
- 「应用」已改名为**「应用商城」**（`kind: 'store'`）。
- **13 个可下载应用**：`music / wallpaper / role / cutout / paint / video / game / buddy / guide / dungeon / disk-cleaner / drama / achievement`，在商城点「获取」后自动放到第一个空槽位；`buddy / guide / dungeon` 为预装应用（老存档自动补齐），`achievement` 非预装、需从商城获取。v3.2.0 起 `paint / video` 已升级为专业绘图与多轨剪辑工作台，入口、路由与存档结构不变。
- **左键打开**（`kind=app` 走手机内全屏；下载应用按 `kind` 路由到面板子页 / 独立工具窗 / 抠图工作台），**右键弹菜单**：「编辑位置」进入移动模式高亮全部格子，点目标格子落位；目标已有应用时**两者交换**；「移除应用」仅对下载应用可用。
- 位置持久化到 `phone.slots`；归一化时先清空出厂默认布局再按持久化位置重建，避免默认槽位挡住用户编辑过的位置，冲突自动找空位。

### 手机内三个应用（v2.1.0）

| 应用 | DOM | 真实数据链路 | 视觉 |
| --- | --- | --- | --- |
| 聊天 | `#app-chat` | `chatSend(text)` → 消费 `reply / intent / kind / files / digest / offline / notice / fallbackReason`；`fileOpen` 打开文件；欢迎语复用 `chatWelcome(petName)`；会话只驻留内存 | 深蓝科技 HUD：`.chat-grid` 网格、`.chat-scanline` 扫描线、`.chat-hud` 频率条、六边形头像、左右发光气泡、`.bubble-tag` 策略角标、纯 CSS 扫描卡（对应参考图的图片 / 贴图消息） |
| 待办 | `#app-todo` | `todoList / todoAdd / todoToggle / todoRemove`；分类定义来自 `app:getState().todoCategories`（主进程单一事实源） | 深绿玻璃拟态：输入 + 分类 / 子分类 / 截止时间、5 档快捷时间条、筛选 chip、勾选 / 删除 / 过期标红 |
| 设置 | `#app-settings` | `settingsGet / settingsSet / themeSet / aiTest / indexStatus / indexRebuild / netStatus / setAppearance`；`THIRD_PARTY_NOTICES` 复用统一署名文本 | vivo / OriginOS 亮色卡片：`#f1f2f6` 浅灰底、29px 大标题、色彩提示卡、账号卡、`set-group-label` 分组、彩色图标、4 个 `role=switch` 开关、搜索框、8 个二级详情页 |

- **路由契约**：`openAppById()` 见到 `kind === 'app'` 一律 `openPhoneApp(appId)`；dock 的 `settings`、`phone-nav back`、各 app 头部返回键与 `.app-gesture` 手势键都接到 `navigateBack()`；`document.documentElement.dataset.app` 记录当前应用，`window.__buddyCompanion.app()` 供冒烟观测。
- **返回栈顺序**：设置二级页 → 应用栈回退 → 关全部应用回桌面。切换窗口页签（物品栏 / 赠送）不销毁手机内应用，返回手机页可继续原会话。
- **设置搜索**：按 `data-set-search` + 行文本过滤 `.set-row`，分组标题 / 卡片 / 分隔线联动隐藏，无匹配时显示「没有匹配的设置项」。
- **零新增通道**：三个应用全部复用既有请求通道，通道总数仍为 **79**；渲染层依旧不出现任何 IPC 字符串，插入 DOM 的文本一律 `escapeHtml()`。

### 每日天气与时间

状态栏与大时钟每秒刷新本机时间（含日期与星期）。天气复用主进程 `net.getWeather()` 的城市级定位 + Open-Meteo 结果，经 `COMPANION_ACTION` 的 `weather` 动作下发；离线、未授权或异常一律降级 `null`，手机显示「未授权天气 / 本地」占位，不弹错误、不阻塞启动。天气卡片同时显示好感度 / 签到天数 / 已赠件数 / 关系等级与进度环。

## IPC：三通道 + 单一 action

| 通道 | 方向 | 说明 |
| --- | --- | --- |
| `companion:open` | 渲染 → 主 | 打开或复用陪伴窗并切页；非法 tab 回落 phone |
| `companion:action` | 渲染 → 主 | 所有数据动作复用，主进程 `switch` 白名单 |
| `companion:navigate` | 主 → 渲染 | 窗口已存在时推送切页（push 通道，不注册 handler） |

`COMPANION_ACTION` 动作白名单：`state` / `checkin` / `gift` / `interact` / `appInstall` / `appMove` / `appRemove` / `weather` / `windowMin` / `windowMax`，未知动作抛 `E_INVALID_ARG`。每次数据动作都回带完整 `state`，渲染层只做「拿 state → 重绘」；`windowMin/windowMax` 只控制陪伴窗，不触碰存档。`state` 还聚合游戏 9 项 + 地牢 17 项成就，供只读成就页展示。

- `checkin` 走 `performCheckin()`：**旧角色页签到与手机物品栏签到同时结算**养成经验与纪念物品，不会双份奖励。
- `gift` / `interact` 会额外 `emit(PET_EMOTE, ...)`，让桌宠本体弹气泡 + 做表情，形成「送出 → 回应」闭环。
- `THEME_SET` 除 `winMgr.send()`（桌宠窗 / 面板窗）外，还单独向陪伴窗推 `THEME_CHANGED`，三窗即时同步。

当前通道总数 **85**（82 基础 + 2 磁盘清理 + 1 漫剧同步）；`test/qa-behavior.test.js` 与 `test/companion.test.js` 均逐键断言三处一致。窗口控制仍复用 `companion:action`，未新增窗口控制通道。

## 成就应用与只读成就页（v2.5.0 / v2.6.0 / v2.7.0）

- 手机桌面「成就」图标打开 `#page-achievement`（v2.7.0 起顶部页签已移除，这是唯一入口），页内双 Tab：**地牢探险 17 项 / 雷霆战机 9 项**；未达成展示条件与进度，「首通玩家」显示静态稀有徽章与本地展示声明。
- 成就由 `companion:action('state')` 聚合 `game:state` 与 `dungeonState()` 下发，手机页**只读展示、零写存档**；应用商城可获取/移除成就应用，安装后自动落到桌面第一个空槽。
- 路由：`openAppById('achievement') → openPhoneApp('achievement') → setTab('achievement')`；`navigateBack()` 从成就回手机，返回栈不会指向隐藏的应用视图。

## 自绘科技标题栏（v2.6.0 / v2.7.0）

- 陪伴窗 `frame:false`，移除原生标题栏与 File/Edit/View/Window/Help 菜单；`.win-bar` 用霓虹渐变底边与状态灯构成科技风标题栏。v2.7.0 起改用**不透明渐变背景 + `isolation: isolate` + `translateZ(0)`**，去掉 `backdrop-filter`、伪元素叠加与持续动画，避免 Windows 无框透明窗重绘残影（8 帧 PNG 逐帧完全一致）。
- `.win-bar` 空白区 `-webkit-app-region: drag`，导航与按钮 `no-drag`；右侧三个按钮分别最小化、最大化/还原、关闭。
- 最小化/最大化经 `companion:action` 的 `windowMin/windowMax` 调主进程 `getCompanionWindow()`；**IPC 仍 82**。关闭按钮沿用 `window.close()`，只关闭陪伴窗，不退出应用；退出由托盘菜单负责。
- 顶部页签改为 999px 胶囊圆角，选中态科技渐变 + 发光 + 轻微上移，hover/active 均为 0.22s 平滑过渡；**v2.7.0 起仅保留手机 / 物品栏 / 赠送三项**。

## 外观调色

陪伴窗「应用商城 → 外观调色」提供 4 组预设（深空蓝 / 暖阳橙 / 森林绿 / 樱花粉）与 6 个取色器（主色 / 强调色 / 深主色 / 背景 / 卡片 / 文字）。`input` 只做本地即时预览，`change` 才落盘，避免拖动取色器时刷屏写文件。主题只作用于**界面容器**（气泡、快捷栏、玻璃卡片），角色立绘仍与主题色解耦。

桌宠窗 `applyPetTheme()` 由 `rgbOf()` 派生 `--primary-rgb` 供 rgba 使用；`pet.js` 对 `buddyAPI.themeSet` 做了存在性保护，测试 harness 不提供该方法时不会崩。

## 物品栏与赠送（我的世界式背包）

- 9 列 × 5 行共 45 格，格子带内阴影斜面观感；悬停显示 tooltip（名称 / 稀有度 / 纪念文案 / 日期备注 / 好感加成），左键选中出详情卡，右键取消选择。
- 「赠送」页复用同一网格：标题变「赠送礼物」、提示改「左键选中 · 再点送给 Buddy」，选中物品后 `#btn-gift` 才可用。
- 赠送成功后扣库存、加好感、写互动历史、弹 toast，并让桌宠说一句话；等级跃迁时 toast 追加「关系升级为 XX」。

## 纪律与安全

- 数据层纯 Node、不 require electron，`dir` / `now` 可注入；全部本地 JSON 原子写，零联网、零外部依赖。
- 所有外部输入走白名单：物品 id、应用 id、槽位 0..23、日期键、uid 长度与去重；坏档一律回落默认值，绝不让 UI 崩。
- 渲染层不出现任何 IPC 通道字符串，所有插入 DOM 的文本经 `escapeHtml()`。
- 存档路径 `%APPDATA%/buddy-desktop-pet/companion/companion.json`，与养成档案、游戏存档一样**全程仅在本机处理与保存**，不联网、不进入 AI 请求或联网搜索。
- QA 只读钩子 `window.__buddyCompanion`（state / tab / mode / storeOpen / **app / appStack / openApp / closeApp / back / chat / sendChat / todos / refreshTodos / settings / setDetail / openSetDetail** / setTab / openStore / closeStore / **achievements / achievementTab**）供真机冒烟观测，不参与正式玩法。

## 测试

- `test/companion.test.js`（**26 项**）：静态目录完整性、日期键与等级纯函数、坏档归一化（含「持久化槽位优先于默认布局」防回归）、签到幂等 / 24 件轮换 / 7·30 连签稀有 / 断签 / 背包满挤旧、赠送扣库存与等级跃迁、互动上限、安装 / 移动交换 / 移除限制、原子写盘与坏 JSON 回落、状态视图、切页重绘静态契约、三通道一致、三按钮与关键 DOM 齐备；v2.1.0 新增 6 项静态契约：系统三件套 `kind=app`、三个 `app-view` DOM/CSS 齐备、路由不再 `openPanel('settings'|'chat'|'todo')`、真实 API 接线、`package.json` 与 `APP_VERSION` 一致、QA 钩子齐备。
- 全量单测 **459/459**；`test/companion.test.js` 另含 v2.6.0 新增 4 项 UI 契约（成就应用目录/安装移除/返回栈、无框标题栏与窗口控制白名单、胶囊页签），v2.7.0 顶部三页签断言（严格 3 项）与 IPC 82 断言保持不变。
- `qa-smoke/companion-smoke.mjs`：CDP 真机 **58/58**（dev），覆盖桌宠三按钮、主题调色三窗同步、手机 24 格与四软件、时间日期天气、商城、6 级刻度、4 预设 6 取色器、下载到桌面、右键编辑位置与交换、45 格背包、签到、赠送、戳一戳，以及手机内聊天 / 待办 / 设置全链路与窗口复用持久化。
- `qa-smoke/companion-ui-smoke.mjs`（v2.6.0）：CDP + Win32 真机 **33/33**，覆盖成就从商城获取→桌面打开→地牢17/雷霆9双 Tab→顶部成就入口、无框标题栏 drag/no-drag、最大化/还原/最小化/恢复/关闭（关闭仅关陪伴窗、桌宠与主进程存活）、四 tab 999px 胶囊与渐变发光过渡、无原生菜单/滚动条。详见 `docs/QA-REPORT-UI-INCREMENT.md`。其中顶部成就入口在 v2.7.0 已移除，后续以 `qa-smoke/art-fix-smoke.mjs`（v2.7.0，**459 单测 + 24/31 真机冒烟，1 项源码缺陷修复后 2/2 定向回归**）为准，8 帧标题栏像素稳定、三个顶部页签、成就桌面图标路由均已验证。详见 `docs/QA-REPORT-ART-FIX.md`。

## 已知边界

- 天气依赖主进程联网能力；断网时显示占位而不是缓存昨天的数据。
- 手机桌面固定 24 格，装不下时会提示「手机桌面已经放满啦」（4 系统 + 13 下载共 17 个，正常使用不会触发）。
- 纪念物只在签到时产出，赠送后不返还；24 件轮换完后会重新从第一件开始循环。
- 手机内聊天会话只驻留内存（与面板聊天一致），重载陪伴窗后重新显示欢迎语与扫描卡；历史消息不落盘，这是刻意的隐私取舍。
- 手机内设置是面板设置的精简版：上传自定义角色 / 手动抠图 / 背景图 / 主题导入导出等重度操作仍在面板设置里完成，手机内提供开关、配色、形象切换、索引与网络的高频入口。
