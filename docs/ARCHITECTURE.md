# WorkBuddy 桌面宠物 — 系统架构设计与任务分解

| 项目 | 内容 |
| --- | --- |
| 文档 | `docs/ARCHITECTURE.md` |
| 版本 | v1.0（首版 MVP 架构） |
| 架构师 | 高见远（software-architect） |
| 上游输入 | `docs/PRD.md`（P0：R01–R17） |
| 目标平台 | Windows 桌面，Electron 单应用，无后端服务 |
| 运行时 | Electron 最新稳定版 / Node.js 22 / npm 10 |

> 本文档包含两部分：**第一部分 系统设计**（实现方案、文件清单、数据与接口、调用流程、待明确事项）与 **第二部分 任务分解**（依赖包、有序任务列表、共享知识、依赖图）。工程师请以第二部分 T01–T05 为实现依据。

---

# 第一部分 · 系统设计

## 1. 实现方案与框架选型

### 1.1 核心技术挑战

| 挑战 | 难点 | 应对策略 |
| --- | --- | --- |
| 透明无边框置顶 + 拖拽 | `-webkit-app-region: drag` 会让点击与拖拽难以区分，且气泡/按钮点击会被吞掉 | 渲染层用 `pointerdown/move/up` + 位移阈值（5px）区分点击与拖拽；拖拽通过 IPC `window:moveBy` 由主进程 `setPosition` 移动；容器 `pointer-events:none`，仅 Buddy 与按钮 `pointer-events:auto` |
| 贴边吸附与半隐藏 | 需要 `screen` API 与 `workArea` 判定，渲染进程拿不到 | 判定与吸附全部放主进程 `windows.js`，以主屏 `workArea` 为准；`setOpacity` + 位置偏移实现半隐藏，渲染层 `pointerenter` + IPC `window:restore` 恢复 |
| AI 对话降级 | CORS、密钥泄露、网络异常 | 请求一律由主进程 `ai.js` 用 Node `fetch` + `AbortController` 超时发起；无 Key 或任何失败自动降级到 `rules.js`；渲染层只见脱敏信息 |
| 隐私边界 | 文件信息绝不能进入模型请求 | `chat:send` 先经 `nlp.js` 判意图；若为文件意图，**直接走本地检索分支并返回，不调用 AI**；AI 分支的请求体只含用户文本 |
| 本地持久化 | 设置/待办/索引/对话 | 主进程 `store.js` 统一以 JSON 文件存于 `app.getPath('userData')`，原子写入（tmp + rename）；API Key 不明文回显 |
| 文件索引性能 | 大目录遍历导致卡死 | 排除 `node_modules/.git/dist/build/vendor` 等；文件数上限 20000、遍历深度上限 6；后台异步扫描 + 进度事件 |
| 面板可读性 | 宠物窗仅 220×260，塞不下聊天/待办/设置 | 采用**独立轻量面板子窗口**（见 1.3 决策） |

### 1.2 框架与库选型

| 层面 | 选型 | 理由 |
| --- | --- | --- |
| 桌面容器 | Electron 最新稳定版（`npm install electron@latest` 安装时锁定具体版本） | 团队硬性约束；Windows 原生托盘/通知/shell 一应俱全 |
| 主进程 | Node.js 22 原生模块 + Electron 主进程 API | 仅需 `fs/path/os/crypto/child_process` 与 `app/BrowserWindow/Tray/screen/shell/Notification`，无需引入服务端框架 |
| 渲染进程 | **原生 HTML + CSS + ES Modules JS，无构建工具** | 需求以自绘 SVG/CSS 为主、交互轻量，引入 React/Vite 会增加构建链与调试成本；无构建使 `npm start` 直接 `electron .`，符合"避免过度工程" |
| IPC | `ipcMain.handle` / `ipcRenderer.invoke`（请求-响应）+ `webContents.send`（主推渲染） | 语义清晰、天然 Promise 化，适合本应用的请求/事件混合场景 |
| 桥接 | `preload.js` + `contextBridge.exposeInMainWorld('buddyAPI', …)` 白名单 | 满足安全基线；渲染进程绝不 `require` Node、不接触 `ipcRenderer` 本体 |
| 测试 | **Node 内置 `node:test` + `node:assert/strict`** | Node 22 自带、零依赖，足以覆盖主进程纯逻辑（NLP、规则、过滤、存储）；`npm test` = `node --test test/*.test.js` |
| 打包 | `electron-builder`（**可选**，不纳入首版验收） | 仅预留配置与 script，首版不要求产出安装包 |

**架构模式**：主进程 = 服务层 + 控制器（Service + IPC Controller），渲染进程 = 视图层（View + 轻量交互逻辑），preload = 防腐层（Anti-Corruption Layer）。整体为「**IPC 驱动的 MVC 变体**」，主进程服务均为无 UI 依赖的纯模块，便于单测。

### 1.3 关键设计决策：面板采用独立轻量子窗口

**决策**：主宠物窗（`petWindow`，220×260）与面板窗（`panelWindow`，约 420×520）分离；面板窗为**单一可复用实例**，通过 `view` 参数切换 `chat / todo / settings` 三种视图（文件结果卡片内嵌于 chat 视图）。

**理由**：
1. 宠物窗形态必须小巧才能"陪伴不遮挡"，同窗切换面板会导致要么窗口变大失去桌宠感、要么内容拥挤不可读；
2. 聊天历史、待办列表、设置表单、文件结果都需要滚动与输入，独立窗口交互更自然；
3. 单一复用实例（而非每个面板一个窗口） avoids 多窗口生命周期与锚定协调的复杂度，切视图只需 `webContents.send('panel:setView', view)`；
4. 主窗保持精简，动画性能与点击响应更好。

**代价与缓解**：需处理窗口锚定与焦点。锚定由主进程 `windows.js` 依据宠物窗位置计算（优先右侧，空间不足放左侧，clamp 到 `workArea` 内）；面板打开时不抢走宠物拖拽焦点（面板窗 `show` 后 `focus` 仅在用户主动打开时触发）。

### 1.4 需求覆盖矩阵（P0 全覆盖，P1/P2 仅留接口）

| 需求 | 承载文件 | 任务 |
| --- | --- | --- |
| R01 形象 SVG/CSS | `renderer/pet/pet.css`、`pet.html` | T01/T02 |
| R02 点击反馈 | `renderer/pet/pet.js` | T02 |
| R03 拖拽 | `renderer/pet/pet.js`、`main/windows.js`、`preload/preload.js` | T02 |
| R04 置顶 | `main/windows.js` | T01/T02 |
| R05 贴边半隐藏 | `main/windows.js`、`renderer/pet/pet.js` | T02 |
| R06 托盘 | `main/tray.js` | T02 |
| R07 聊天界面 | `renderer/panel/chat.js`、`panel.js`、`panel.css` | T03 |
| R08 OpenAI 兼容接口 | `main/ai.js` | T03 |
| R09 规则兜底 | `main/rules.js` | T03 |
| R10 密钥安全 | `main/store.js`、`main/ipc.js`（脱敏）、`preload/preload.js` | T01/T03 |
| R11 待办 CRUD | `main/todo.js`、`renderer/panel/todo.js` | T04 |
| R12 到点提醒 | `main/todo.js`、`main/notify.js`、`main/ipc.js` | T04 |
| R13 本地索引 | `main/files.js`、`main/store.js` | T05 |
| R14 中文 NL 解析 | `main/nlp.js` | T03/T05 |
| R15 结果展示与打开 | `renderer/panel/chat.js`、`main/files.js` | T05 |
| R16 隐私边界 | `main/ipc.js`（路由隔离）、`main/ai.js`（请求体约束） | T03/T05 |
| R17 设置面板 | `renderer/panel/settings.js`、`main/store.js` | T05 |

> P1/P2（R18 开机自启仅保留开关 UI 与本地持久化，不写注册表；R19 台词池结构预留；R20 增量索引预留 `index:rebuild` 接口；R21 对话历史结构预留 `ChatMessage`；R22 snooze、R23 快捷键、R24–R27）**均不纳入首版实现**，仅在数据结构/通道上留出扩展位。

---

## 2. 完整文件清单（相对项目根目录）

| 路径 | 职责 |
| --- | --- |
| `package.json` | 项目元数据、`scripts`（start/test）、依赖声明、可选 `build` 配置 |
| `.gitignore` | 忽略 `node_modules/`、`dist/`、`*.log`、系统文件 |
| `README.md` | 运行方式（`npm i && npm start`）、功能说明、隐私说明、测试方式 |
| `main/index.js` | **应用入口**：`app` 生命周期、创建窗口/托盘、调用 `ipc.registerAll()`、启动索引与提醒调度 |
| `main/constants.js` | 常量：IPC 通道枚举、默认设置、排除目录、阈值（拖拽/吸附/文件数/深度）、错误码 |
| `main/store.js` | 本地 JSON 持久化：泛型 `read/write`，`getSettings/setSettings/getIndex/setIndex`，原子写入 |
| `main/ipc.js` | **IPC 集中注册处**：注册所有通道 handler，参数校验、错误包装（`ApiResult`）、密钥脱敏、路由隔离 |
| `main/windows.js` | 窗口管理：`petWindow`/`panelWindow` 创建、`moveBy/drop/restore/hideToTray/snapToEdge`、锚定与 `workArea` 判定 |
| `main/tray.js` | 系统托盘：图标、菜单（显示/隐藏、打开面板、退出） |
| `main/ai.js` | AI 对话：`chat(text, aiCfg)` 调用 `/v1/chat/completions`，超时控制，失败降级调用规则引擎 |
| `main/rules.js` | 本地规则引擎：`reply(text)` 覆盖问候/自我介绍/时间日期/FAQ/功能引导/友好兜底 |
| `main/nlp.js` | 中文自然语言解析：`parse(text)` 输出意图、关键词、相对时间范围（按 mtime） |
| `main/files.js` | 文件索引与检索：`build(roots)` 扫描、`status()`、`search(parsed)` 打分排序、`open(path, reveal)` |
| `main/todo.js` | 待办服务：增删改查 + 到期调度 `scheduleReminders()`、标记 `reminded` |
| `main/notify.js` | 系统通知封装：`send(title, body)`（基于 `Notification`） |
| `preload/preload.js` | `contextBridge` 暴露 `window.buddyAPI` 白名单方法，封装 `invoke/on`，不暴露 `ipcRenderer` 本体 |
| `renderer/shared/ui.js` | 渲染通用工具：DOM helper、HTML 转义、`buddyAPI` 包装、统一中文文案 `STRINGS` |
| `renderer/pet/pet.html` | 宠物窗页面骨架（气泡 + Buddy SVG 容器 + 快捷入口） |
| `renderer/pet/pet.js` | 宠物交互：点击反馈池、指针拖拽、贴边触发、气泡定时、快捷入口、提醒气泡渲染 |
| `renderer/pet/pet.css` | 宠物样式：蓝紫科技配色、SVG 动画（呼吸/眨眼/跳动/歪头）、气泡、半隐藏过渡 |
| `renderer/panel/panel.html` | 面板窗页面骨架（视图容器 + 三个视图模板） |
| `renderer/panel/panel.js` | 面板路由：监听 `panel:setView`，切换 chat/todo/settings 视图，初始化子模块 |
| `renderer/panel/chat.js` | 聊天视图：消息气泡渲染、发送输入、文件结果卡片、降级轻提示 |
| `renderer/panel/todo.js` | 待办视图：添加（标题/截止时间）、列表、勾选/删除、完成置灰 |
| `renderer/panel/settings.js` | 设置视图：AI 配置（Key 脱敏）、索引目录增删/重建/状态、通用开关（自启仅 UI+持久化） |
| `renderer/panel/panel.css` | 面板样式：三视图布局、消息气泡、待办项、表单、文件卡片、圆角/滚动 |
| `test/nlp.test.js` | NLP 单测：意图识别、关键词、相对时间边界 |
| `test/rules.test.js` | 规则引擎单测：各类问法命中与兜底 |
| `test/files.test.js` | 文件过滤/检索单测：排除目录、上限、mtime 范围、打分 |
| `test/store.test.js` | 持久化单测：临时目录下读写与原子性 |
| `docs/PRD.md` | 产品需求文档（上游输入，已存在） |
| `docs/ARCHITECTURE.md` | 本文档 |
| `docs/class-diagram.mermaid` | 类图副产物 |
| `docs/sequence-diagram.mermaid` | 时序图副产物 |

---

## 3. 数据结构与接口定义

### 3.1 核心数据类型（TypeScript 风格，实现用 JSDoc 注释等价表达）

```ts
// —— 配置 ——
interface AIConfig {
  baseUrl: string;        // 留空，占位提示 https://api.openai.com/v1
  apiKey: string;         // 仅本地存储，绝不回显完整值
  model: string;          // 如 gpt-4o-mini，留空由用户填
  timeoutMs: number;      // 默认 15000
}
interface GeneralConfig {
  reminderEnabled: boolean;  // 提醒开关
  autoLaunch: boolean;       // P1：仅 UI + 本地持久化，不写注册表
}
interface Settings {
  ai: AIConfig;
  indexDirs: string[];       // 默认 [桌面, 文档, 下载]
  general: GeneralConfig;
}

// —— 待办 ——
interface Todo {
  id: string;            // crypto.randomUUID()
  title: string;         // 必填
  dueAt: number | null;  // Unix ms，null = 无截止时间
  done: boolean;
  reminded: boolean;     // 防重复提醒
  createdAt: number;     // Unix ms
}

// —— 对话 ——
interface ChatMessage {
  id: string;
  role: 'user' | 'buddy';
  text: string;
  ts: number;
  kind?: 'text' | 'files'; // files 时附带 files
  files?: FileHit[];       // 结构预留，P1 才持久化历史
}
interface ChatTurn {
  reply: string;             // Buddy 回复文本
  usedAI: boolean;           // 是否来自模型
  fallbackReason?: string;   // 'no_key' | 'timeout' | 'network' | 'http_401' | 'http_error'
  kind: 'text' | 'files';
  files?: FileHit[];
}

// —— 文件 ——
interface FileEntry {
  id: string;      // 路径 hash（SHA-256 前 16 位）
  name: string;    // 文件名
  path: string;    // 绝对路径
  ext: string;     // 小写扩展名
  mtime: number;   // 修改时间 Unix ms（相对时间词按此过滤，裁决 4）
  size: number;    // 字节
}
interface FileHit extends FileEntry { score: number; }
interface FileIndex {
  version: number;   // 1
  builtAt: number;
  roots: string[];
  entries: FileEntry[];
}

// —— NLP ——
interface TimeRange { from: number; to: number; }  // Unix ms，左闭右开
interface ParsedQuery {
  intent: 'find' | 'open' | 'chat';
  keywords: string[];
  timeRange: TimeRange | null;
}

// —— 统一 IPC 返回 ——
interface ApiResult<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string };
}
```

### 3.2 IPC 通道清单

> 命名规范 `namespace:action`，常量集中在 `main/constants.js` 的 `IPC`，渲染侧只通过 `preload` 白名单调用。所有 `invoke` 返回 `ApiResult<T>`。

| 通道 | 方向 | 参数 | 返回 data | 说明 |
| --- | --- | --- | --- | --- |
| `app:getState` | 渲染→主 | — | `{ hasKey:boolean, model:string, settings:脱敏Settings, indexStatus }` | 初始化；Key 脱敏 |
| `window:moveBy` | 渲染→主 | `{dx:number, dy:number}` | `void` | 拖拽增量移动（逻辑坐标） |
| `window:drop` | 渲染→主 | `{screenX:number, screenY:number, width:number, height:number}` | `{snapped:boolean, edge?:string}` | 松手判定贴边/吸附 |
| `window:restore` | 渲染→主 | — | `void` | 半隐藏恢复完整显示 |
| `window:hide` | 渲染→主 | — | `void` | 隐藏到托盘 |
| `panel:open` | 渲染→主 | `{view:'chat'|'todo'|'settings'}` | `void` | 打开/复用面板窗并切视图 |
| `chat:send` | 渲染→主 | `{text:string}` | `ChatTurn` | **统一对话入口**：内部先判文件意图 |
| `todo:list` | 渲染→主 | — | `Todo[]` | 列表 |
| `todo:add` | 渲染→主 | `{title:string, dueAt:number|null}` | `Todo` | 新增（空标题返回 `E_INVALID_ARG`） |
| `todo:toggle` | 渲染→主 | `{id:string}` | `Todo` | 切换完成状态 |
| `todo:remove` | 渲染→主 | `{id:string}` | `void` | 删除 |
| `settings:get` | 渲染→主 | — | `脱敏Settings` | `apiKey` 仅返回 `hasKey` + 掩码 |
| `settings:set` | 渲染→主 | `{patch:Partial<Settings>}` | `void` | 合并更新并落盘；`indexDirs` 变更触发重建 |
| `index:status` | 渲染→主 | — | `{builtAt, count, roots, building}` | 索引状态 |
| `index:rebuild` | 渲染→主 | — | `{count:number}` | 后台重建（预留增量接口） |
| `file:open` | 渲染→主 | `{path:string, reveal:boolean}` | `void` | `reveal=false` → `shell.openPath`；`true` → `shell.showItemInFolder` |
| `pet:remind` | 主→渲染 | `{todoId, title, dueAt}` | — | 到点提醒气泡 |
| `panel:setView` | 主→渲染 | `{view}` | — | 面板切视图 |
| `index:progress` | 主→渲染 | `{phase:'start'|'done', count:number}` | — | 索引进度 |

### 3.3 `contextBridge` 暴露的白名单 API（`window.buddyAPI`）

```ts
interface BuddyAPI {
  // 应用
  getState(): Promise<ApiResult<AppState>>;
  // 窗口
  moveBy(dx: number, dy: number): Promise<ApiResult<void>>;
  drop(p: {screenX:number; screenY:number; width:number; height:number}): Promise<ApiResult<{snapped:boolean; edge?:string}>>;
  restore(): Promise<ApiResult<void>>;
  hide(): Promise<ApiResult<void>>;
  openPanel(view: 'chat'|'todo'|'settings'): Promise<ApiResult<void>>;
  // 对话
  chatSend(text: string): Promise<ApiResult<ChatTurn>>;
  // 待办
  todoList(): Promise<ApiResult<Todo[]>>;
  todoAdd(title: string, dueAt: number|null): Promise<ApiResult<Todo>>;
  todoToggle(id: string): Promise<ApiResult<Todo>>;
  todoRemove(id: string): Promise<ApiResult<void>>;
  // 设置与索引
  settingsGet(): Promise<ApiResult<MaskedSettings>>;
  settingsSet(patch: Partial<Settings>): Promise<ApiResult<void>>;
  indexStatus(): Promise<ApiResult<IndexStatus>>;
  indexRebuild(): Promise<ApiResult<{count:number}>>;
  fileOpen(path: string, reveal: boolean): Promise<ApiResult<void>>;
  // 事件订阅（返回取消订阅函数）
  onRemind(cb: (p:RemindPayload)=>void): ()=>void;
  onPanelView(cb: (p:{view:string})=>void): ()=>void;
  onIndexProgress(cb: (p:IndexProgress)=>void): ()=>void;
}
```

### 3.4 类图

```mermaid
classDiagram
    class Settings {
      +ai: AIConfig
      +indexDirs: string[]
      +general: GeneralConfig
    }
    class AIConfig {
      +baseUrl: string
      +apiKey: string
      +model: string
      +timeoutMs: number
    }
    class GeneralConfig {
      +reminderEnabled: boolean
      +autoLaunch: boolean
    }
    class Todo {
      +id: string
      +title: string
      +dueAt: number
      +done: boolean
      +reminded: boolean
      +createdAt: number
    }
    class ChatMessage {
      +id: string
      +role: string
      +text: string
      +ts: number
      +kind: string
      +files: FileHit[]
    }
    class ChatTurn {
      +reply: string
      +usedAI: boolean
      +fallbackReason: string
      +kind: string
      +files: FileHit[]
    }
    class FileEntry {
      +id: string
      +name: string
      +path: string
      +ext: string
      +mtime: number
      +size: number
    }
    class FileHit {
      +score: number
    }
    class FileIndex {
      +version: number
      +builtAt: number
      +roots: string[]
      +entries: FileEntry[]
    }
    class ParsedQuery {
      +intent: string
      +keywords: string[]
      +timeRange: TimeRange
    }
    class TimeRange {
      +from: number
      +to: number
    }

    class Store {
      -userDataDir: string
      +read(key, fallback)
      +write(key, value)
      +getSettings()
      +setSettings(patch)
      +getIndex()
      +setIndex(index)
      +maskSettings(settings)
    }
    class WindowManager {
      -petWindow: BrowserWindow
      -panelWindow: BrowserWindow
      +createPetWindow()
      +createPanelWindow()
      +moveBy(dx, dy)
      +drop(p)
      +restore()
      +snapToEdge(edge)
      +hideToTray()
      +openPanel(view)
      -anchorPanel()
    }
    class TrayManager {
      +create(winMgr)
      +toggleShow()
      +quit()
    }
    class AIService {
      +chat(text, aiCfg): Promise~ChatTurn~
      -callOpenAI(text, cfg)
      -withTimeout(promise, ms)
    }
    class RulesEngine {
      +reply(text): string
      -matchGreeting()
      -matchTime()
      -matchFAQ()
      -matchGuide()
      -fallback()
    }
    class NLPParser {
      +parse(text): ParsedQuery
      -detectIntent()
      -extractKeywords()
      -resolveRelativeTime()
    }
    class FileIndexer {
      +build(roots): Promise~FileIndex~
      +status()
      +search(parsed): FileHit[]
      +open(path, reveal)
      -shouldSkip(name)
    }
    class TodoService {
      +list(): Todo[]
      +add(title, dueAt): Todo
      +toggle(id): Todo
      +remove(id)
      +scheduleReminders()
      -fireReminder(todo)
    }
    class Notifier {
      +send(title, body)
    }
    class IPCController {
      +registerAll()
      -wrap(handler)
    }

    Settings *-- AIConfig
    Settings *-- GeneralConfig
    FileIndex *-- FileEntry
    FileHit --|> FileEntry
    ChatMessage o-- FileHit
    ChatTurn o-- FileHit
    ParsedQuery o-- TimeRange

    IPCController ..> Store
    IPCController ..> AIService
    IPCController ..> TodoService
    IPCController ..> FileIndexer
    IPCController ..> WindowManager
    IPCController ..> NLPParser
    AIService ..> RulesEngine
    AIService ..> Store
    NLPParser ..> FileIndexer
    TodoService ..> Store
    TodoService ..> Notifier
    WindowManager ..> TrayManager
    FileIndexer ..> Store
```

---

## 4. 关键程序调用流程

### 4.1 点击反馈（渲染层闭环，跨进程仅拖拽分支）

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as pet.js (渲染)
    participant C as constants (阈值)
    participant D as DOM/CSS
    participant W as windows.js (主)

    U->>P: pointerdown on Buddy
    P->>P: 记录 startX/startY、设 moved=false
    U->>P: pointermove
    P->>P: 累计位移，>5px 置 moved=true 并进入拖拽
    alt moved == false（点击）
        U->>P: pointerup
        P->>P: 从台词/表情/动作池随机抽取
        P->>D: 切换表情 class + 播放动作动画
        P->>D: 显示气泡台词（2.5s）
        P->>D: 定时结束 → 恢复 idle
    else moved == true（拖拽）
        loop 每次 pointermove
            P->>W: window:moveBy(dx, dy)
            W->>W: petWindow.setPosition(cur+dx, cur+dy)
        end
        U->>P: pointerup
        P->>W: window:drop({screenX,screenY,width,height})
        W->>W: 用主屏 workArea 判定边缘(40px)
        alt 命中边缘
            W->>W: 吸附 + setOpacity(0.3) + 偏移只露一小部分
        else 中间
            W->>W: 保持当前位置、opacity=1
        end
    end
```

### 4.2 AI 对话降级（含隐私路由）

```mermaid
sequenceDiagram
    participant U as 用户
    participant Chat as chat.js
    participant Pre as preload/buddyAPI
    participant IPC as main/ipc.js
    participant NLP as main/nlp.js
    participant Store as main/store.js
    participant AI as main/ai.js
    participant Rules as main/rules.js

    U->>Chat: 输入文本并发送
    Chat->>Chat: 追加用户气泡
    Chat->>Pre: buddyAPI.chatSend(text)
    Pre->>IPC: invoke('chat:send', {text})
    IPC->>NLP: parse(text)
    NLP-->>IPC: ParsedQuery
    alt intent 为 find/open（文件意图）
        Note over IPC: 隐私边界：直接走本地检索，绝不调用 AI（见 4.3）
        IPC->>IPC: files.search(...) 并组装 ChatTurn(kind:'files')
    else intent 为 chat
        IPC->>Store: getSettings()
        Store-->>IPC: settings.ai
        alt apiKey 为空
            IPC->>Rules: reply(text)
            Rules-->>IPC: 规则回复
            IPC-->>Chat: ChatTurn{usedAI:false, fallbackReason:'no_key'}
        else apiKey 存在
            IPC->>AI: chat(text, aiCfg)
            AI->>AI: POST {baseUrl}/v1/chat/completions（AbortController 超时）
            alt 2xx 成功
                AI-->>IPC: 模型回复
                IPC-->>Chat: ChatTurn{usedAI:true}
            else 网络/超时/401/非2xx
                AI->>Rules: reply(text)
                Rules-->>AI: 规则回复
                AI-->>IPC: ChatTurn{usedAI:false, fallbackReason}
                IPC-->>Chat: 结果 + 轻提示
            end
        end
    end
    Chat->>Chat: 追加 Buddy 气泡（含降级轻提示）
```

### 4.3 自然语言找文件（全程本地，隐私隔离）

```mermaid
sequenceDiagram
    participant U as 用户
    participant Chat as chat.js
    participant IPC as main/ipc.js
    participant NLP as nlp.js
    participant F as files.js
    participant Store as store.js
    participant Shell as Electron shell

    U->>Chat: "帮我找上周的周报"
    Chat->>IPC: chat:send({text})
    IPC->>NLP: parse(text)
    NLP-->>IPC: {intent:'find', keywords:['周报'], timeRange: 上周一~本周一}
    Note over IPC,F: 文件意图 → 本地检索分支，不进入 AI 请求体
    IPC->>F: search(index, parsed)
    F->>Store: getIndex()
    Store-->>F: FileIndex
    F->>F: 关键词匹配 name/path + mtime 范围过滤 + 排除目录 + 打分排序 Top20
    F-->>IPC: FileHit[]
    IPC-->>Chat: ChatTurn{kind:'files', reply:'帮你找到这些文件~', files}
    Chat->>Chat: 渲染文件结果卡片（文件名/路径/时间 + 打开按钮）
    U->>Chat: 点击「打开」或「打开所在位置」
    Chat->>IPC: file:open({path, reveal})
    alt reveal=false
        IPC->>Shell: shell.openPath(path)
    else reveal=true
        IPC->>Shell: shell.showItemInFolder(path)
    end
```

### 4.4 待办到点提醒（气泡 + 系统通知）

```mermaid
sequenceDiagram
    participant Boot as main/index.js
    participant Todo as main/todo.js
    participant Store as store.js
    participant Notify as notify.js
    participant IPC as main/ipc.js
    participant Pet as pet.js

    Boot->>Todo: scheduleReminders()
    Todo->>Store: getTodos()
    Store-->>Todo: Todo[]
    loop 每条 !done && !reminded && dueAt
        Todo->>Todo: setTimeout(max(0, dueAt - now))
    end
    Note over Todo: 时间到达
    Todo->>Notify: send('Buddy 提醒', title)
    Todo->>IPC: webContents.send('pet:remind', {todoId,title,dueAt})
    IPC->>Pet: 监听 pet:remind
    Pet->>Pet: 显示气泡台词提醒（可见时）
    Todo->>Store: 标记 reminded=true 并落盘（防重复）
    Note over Todo: 新增/切换/删除后重新 scheduleReminders()
```

### 4.5 索引初始化与重建

```mermaid
sequenceDiagram
    participant Boot as main/index.js
    participant F as files.js
    participant Store as store.js
    participant UI as settings.js (渲染)
    participant IPC as main/ipc.js

    Boot->>Store: getIndex()
    alt 无索引或 roots 变更
        Boot->>F: build(indexDirs)
        F->>IPC: send('index:progress', {phase:'start'})
        F->>F: 遍历默认目录，排除 node_modules/.git/dist/build/vendor
        F->>F: 限制 MAX_FILES=20000、MAX_DEPTH=6，采集 name/path/ext/mtime/size
        F->>Store: setIndex(index)
        F->>IPC: send('index:progress', {phase:'done', count})
    end
    UI->>IPC: settings:set({indexDirs:[...]})
    IPC->>F: build(新目录) 并持久化（异步，不阻塞 UI）
    UI->>IPC: index:status()
    IPC-->>UI: {builtAt, count, roots, building}
```

---

## 5. 待明确事项与假设

| # | 事项 | 首版假设/裁决 |
| --- | --- | --- |
| 1 | AI 接口默认值 | 留空，由用户在设置面板填写；占位提示 `https://api.openai.com/v1`（裁决 1） |
| 2 | 开机自启 | P1；首版仅开关 UI + 本地持久化，不写注册表（裁决 2） |
| 3 | 提醒形式 | 气泡台词 + 系统通知并行；托盘隐藏态依赖系统通知（裁决 3） |
| 4 | 相对时间依据 | 按文件修改时间 `mtime` 过滤；"上周"按上一个自然周（周一~周日）实现（裁决 4） |
| 5 | 索引范围 | 默认桌面/文档/下载；排除大型/无关目录；上限 20000 文件、深度 6（裁决 5） |
| 6 | 角色美术 | 蓝紫科技配色、圆润友好自绘 SVG/CSS，无外部图片依赖（裁决 6） |
| 7 | 多显示器 | 贴边吸附以主屏 `workArea` 为准，多显示器按主屏处理（裁决 7） |
| 8 | Electron 具体版本 | 安装时以 `npm install electron@latest` 锁定的稳定版本为准 |
| 9 | 对话历史持久化 | P1；首版仅内存，数据结构 `ChatMessage` 已预留 |
| 10 | DPI 缩放 | 拖拽使用逻辑坐标；若高 DPI 偏移，按 `screen.getPrimaryDisplay().scaleFactor` 校正 |

---

# 第二部分 · 任务分解

## 6. 依赖包清单

**生产依赖（`dependencies`）**

| 包 | 版本策略 | 用途 |
| --- | --- | --- |
| `electron` | `latest`（安装时 `npm i electron@latest --save-exact` 锁定） | 桌面容器、窗口/托盘/通知/screen/shell、主进程 Node 运行时 |

> 其余全部使用 Node.js 22 内置模块：`fs` / `path` / `os` / `crypto` / `child_process`，**无其他生产依赖**。

**开发依赖（`devDependencies`）**

| 包 | 用途 | 是否首版验收 |
| --- | --- | --- |
| `electron-builder` | 可选打包配置（`npm run dist`），产出安装包 | 否（仅预留配置） |

**测试**：使用 Node 22 内置 `node:test` + `node:assert/strict`，**零额外依赖**。

**`scripts`**

```json
{
  "scripts": {
    "start": "electron .",
    "test": "node --test test/*.test.js",
    "dist": "electron-builder"
  }
}
```

---

## 7. 有序任务列表（T01–T05）

> 粒度为「一组相关文件」，便于批量实现。每个任务标注依赖、涉及文件、验收要点。**前置任务 T01 必须先完成**；T02/T03/T04 可并行；T05 收口集成与测试。

### T01 — 项目基础设施与主进程骨架 【P0｜依赖：无】

**涉及文件**：`package.json`、`.gitignore`、`README.md`、`main/index.js`、`main/constants.js`、`main/store.js`、`main/ipc.js`、`preload/preload.js`、`renderer/pet/pet.html`、`renderer/panel/panel.html`、`renderer/shared/ui.js`

**要点**：
- 初始化 npm 工程，`scripts` 如上；安装Electron 稳定版。
- `main/index.js`：`app.whenReady()` 创建宠物窗（透明/无边框/`alwaysOnTop:true`/`webPreferences:{preload, contextIsolation:true, nodeIntegration:false, sandbox:true}`）、托盘占位、`ipc.registerAll()`、触发首次索引与提醒调度。
- `main/constants.js`：`IPC` 通道枚举、默认设置（AI 留空、`indexDirs` 三目录）、`EXCLUDE_DIRS`、`DRAG_THRESHOLD=5`、`EDGE_SNAP=40`、`MAX_FILES=20000`、`MAX_DEPTH=6`、`ERROR_CODES`。
- `main/store.js`：`userData` 下 JSON 读写，原子写入（tmp + rename），`getSettings/setSettings/getIndex/setIndex/maskSettings`。
- `main/ipc.js`：注册所有通道的**骨架**（未实现 service 的通道先返回 `E_NOT_IMPLEMENTED`），统一 `wrap()` 包装为 `ApiResult`，`settings:get/app:getState` 做密钥脱敏。
- `preload/preload.js`：`contextBridge` 暴露 3.3 节全部白名单方法，封装 `invoke/on`，不暴露 `ipcRenderer` 本体。
- 两个 HTML 骨架与 `ui.js` 通用工具。

**验收**：`npm i && npm start` 弹出透明置顶宠物窗与托盘；`npm test` 可执行（可先为空）；渲染进程 `window.buddyAPI` 可用且无法访问 Node。

---

### T02 — 宠物形象与桌面交互 【P0｜依赖：T01】

**涉及文件**：`renderer/pet/pet.css`、`renderer/pet/pet.js`、`main/windows.js`、`main/tray.js`

**要点**：
- 蓝紫科技配色 Buddy SVG：待机呼吸/眨眼动画；≥3 表情、≥8 条台词、跳动/歪头等 ≥3 动作，动画结束回 idle。
- 点击/拖拽：`pointerdown/move/up` + 5px 阈值；拖拽 `window:moveBy` → `setPosition`。
- `main/windows.js`：`drop` 用主屏 `workArea` 判定 40px 边缘吸附 → `setOpacity(0.3)` + 位置偏移露出小块；`restore` 由渲染 `pointerenter`/点击触发；面板 `openPanel` 锚定（右侧优先，clamp 到 workArea）。
- `main/tray.js`：图标 + 菜单（显示/隐藏、打开聊天、退出）。
- CSS：`pointer-events:none` 容器 + `pointer-events:auto` 交互元素，避免透明区吞点击。

**验收**：R01–R06 全部满足（点击反馈随机、拖拽流畅、置顶、贴边半隐藏移入恢复、托盘菜单、连点不崩）。

---

### T03 — AI 对话模块（聊天 / OpenAI 兼容 / 规则兜底 / NLP） 【P0｜依赖：T01】

**涉及文件**：`main/ai.js`、`main/rules.js`、`main/nlp.js`、`renderer/panel/panel.js`、`renderer/panel/chat.js`、`renderer/panel/panel.css`

**要点**：
- `panel.js`：监听 `panel:setView` 切视图；`chat.js`：气泡消息、历史滚动、输入框、文件结果卡片容器、降级轻提示。
- `main/ai.js`：`chat(text, aiCfg)` 用 Node `fetch` POST `{baseUrl}/v1/chat/completions`，`AbortController` 超时（默认 15s）；仅发送用户文本（隐私：不含文件信息）；无 Key/失败 → 调 `rules.reply`。
- `main/rules.js`：覆盖问候、自我介绍、查时间/日期、FAQ、待办/找文件引导、友好兜底（≥8 条）。
- `main/nlp.js`：`parse(text)` 输出 `intent/keywords/timeRange`；意图 `find/open/chat`；关键词去停用词；相对时间按 `mtime`（今天/昨天/上周/本月）。此模块被 T05 找文件复用，需导出纯函数便于单测。
- `ipc.js` 的 `chat:send` 在此接通：先 NLP 判意图，chat 分支走 AI/规则。

**验收**：R07–R10 + R14 解析部分；无 Key 开箱可对话、有效配置走模型、断网/错 Key 自动降级不卡死、Key 不明文回显。

---

### T04 — 待办与到点提醒 【P0｜依赖：T01】

**涉及文件**：`main/todo.js`、`main/notify.js`、`renderer/panel/todo.js`

**要点**：
- `main/todo.js`：CRUD + 本地持久化；`scheduleReminders()` 启动与变更后重排定时器，`reminded` 防重复，重启补提醒过期项。
- `main/notify.js`：基于 `Notification` 的系统通知封装；遵循 `general.reminderEnabled`。
- `ipc.js` 的 `todo:*` 通道接通。
- `renderer/panel/todo.js`：添加（标题必填 + 可选 `datetime-local` 截止）、列表、勾选置灰、删除。
- 到点：系统通知 + `webContents.send('pet:remind')` 气泡（裁决 3）。

**验收**：R11–R12；重启仍在；托盘隐藏态仍能提醒；到点双重提醒且不重复。

---

### T05 — 找文件、设置面板与集成测试 【P0｜依赖：T01、T03（nlp）、T04（提醒联动）】

**涉及文件**：`main/files.js`、`renderer/panel/settings.js`、`test/nlp.test.js`、`test/rules.test.js`、`test/files.test.js`、`test/store.test.js`、`docs/ARCHITECTURE.md`（随实现校验）

**要点**：
- `main/files.js`：`build(roots)` 后台遍历（排除 `node_modules/.git/dist/build/vendor`，`MAX_FILES=20000`、`MAX_DEPTH=6`，采集 `name/path/ext/mtime/size`，SHA-256 路径 hash 作 id）；`search(parsed)` 关键词匹配 + `mtime` 范围过滤 + 打分 Top20；`open(path, reveal)`。
- `renderer/panel/settings.js`：AI 配置（Key 掩码、留空占位）、索引目录增删 + 重建 + 状态展示、通用开关（自启仅 UI + 持久化）。
- `chat.js` 联动：文件意图结果渲染为卡片（`kind:'files'`），提供「打开」「打开所在位置」；无结果友好提示并引导检查索引目录。
- `ipc.js` 接通 `index:*`、`file:open`、`settings:*`。
- 单测：NLP 相对时间边界/关键词、规则引擎各问法、文件过滤与上限/mtime、store 读写与掩码。
- 全量一致性核对：R01–R17 无遗漏；隐私断言（文件信息绝不进入 AI 请求体）。

**验收**：R13–R17 + R16 隐私边界；首启自动索引三目录并显示数量；"帮我找上周的周报""打开 README"能命中；`npm test` 全绿。

---

## 8. 共享知识（跨文件约定）

1. **IPC 通道常量**：一律取自 `main/constants.js` 的 `IPC`，渲染侧只调 `preload` 暴露的 `buddyAPI`，**禁止**在渲染代码出现通道字符串或 `ipcRenderer`。
2. **统一返回**：所有 `invoke` 返回 `ApiResult<T>` = `{ok, data?, error?}`；错误 `error={code,message}`。IPC 层用 `wrap()` 统一 try/catch，`code` 取自 `ERROR_CODES`：`E_NO_KEY`、`E_AI_TIMEOUT`、`E_AI_NETWORK`、`E_AI_HTTP`、`E_INVALID_ARG`、`E_INDEX_BUSY`、`E_FILE_NOT_FOUND`、`E_NOT_IMPLEMENTED`。
3. **密钥与隐私**：`settings:get`/`app:getState` 返回的 `apiKey` 仅含 `hasKey` 与掩码（如 `sk-****abcd`），完整 Key 只在主进程内存/本地文件；**任何文件 name/path/mtime 都不得进入 AI 请求体或外部网络**；日志禁止打印 Key 与文件路径。
4. **时间约定**：所有时间戳为 Unix **毫秒**；相对时间按文件 `mtime` 过滤（裁决 4）；"上周"= 上一个自然周（周一 00:00 ~ 本周一 00:00，左闭右开）。
5. **命名规范**：文件 kebab-case；JS 变量/函数 camelCase；常量 UPPER_SNAKE_CASE；IPC 通道 `namespace:action` 全小写；CSS class 语义化（如 `.buddy`、`.bubble`、`.is-hidden`）。
6. **本地化文案**：全部中文；宠物台词/轻提示集中在 `renderer/shared/ui.js` 的 `STRINGS` 与 `main/rules.js` 的规则表；避免硬编码散落。
7. **Electron 安全**：`contextIsolation:true`、`nodeIntegration:false`、`sandbox:true`；preload 只导出白名单；渲染进程零 Node 依赖。
8. **窗口与坐标**：拖拽使用逻辑坐标，`setPosition` 增量累加；吸附阈值 40px、以主屏 `workArea` 为准；半隐藏 `setOpacity(0.3)` + 位置偏移，露出部分保持 `setIgnoreMouseEvents(false)` 以接收 `pointerenter` 恢复。
9. **样式交互**：透明窗口容器 `pointer-events:none`，仅 Buddy 与按钮 `pointer-events:auto`；半隐藏用 CSS transition 平滑过渡。
10. **索引约束**：`EXCLUDE_DIRS` 至少含 `node_modules/.git/dist/build/vendor`；`MAX_FILES=20000`、`MAX_DEPTH=6`；索引后台异步，进度经 `index:progress` 推送，不阻塞 UI。
11. **纯函数优先**：`nlp.js`、`rules.js`、`files.js` 的过滤/打分逻辑写成无副作用纯函数，便于 `node:test` 单测。
12. **P1/P2 接口预留**：`autoLaunch` 仅持久化不写注册表；`ChatMessage` 结构预留历史持久化；`index:rebuild` 预留增量更新；不得在首版实现 R18–R27 功能。

---

## 9. 任务依赖图

```mermaid
graph TD
    T01[T01 基础设施与主进程骨架] --> T02[T02 宠物形象与桌面交互]
    T01 --> T03[T03 AI 对话模块 NLP/规则]
    T01 --> T04[T04 待办与到点提醒]
    T03 --> T05[T05 找文件 / 设置面板 / 集成测试]
    T04 --> T05
    T01 -.基础 API.-> T05
```

> 说明：T02、T03、T04 均只依赖 T01，可并行开发；T05 依赖 T03 的 `nlp.js`（找文件复用）与 T04 的提醒联动，最后统一集成与测试。

---

*文档结束。图表副产物见 `docs/class-diagram.mermaid` 与 `docs/sequence-diagram.mermaid`。*
