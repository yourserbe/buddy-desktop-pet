# WorkBuddy 桌面宠物 — 增量系统架构设计与任务分解

| 项目 | 内容 |
| --- | --- |
| 文档 | `docs/ARCHITECTURE-INCREMENT.md` |
| 版本 | v1.1（在已交付 P0 R01–R17 之上做增量） |
| 架构师 | 高见远（software-architect） |
| 上游输入 | `docs/PRD-INCREMENT.md`（N01–N16）、`docs/ARCHITECTURE.md`（v1.0）、当前 `main/ preload/ renderer/ package.json` |
| 目标平台 | Windows 桌面，Electron 20.16.0（Chromium 104），零构建原生 ESM + `buddy://app` 协议 |
| 下游 | 工程师按第二部分 T01–T05 实现；QA 按第 8/9 节验收 |

> **设计基线**：本增量是**纯叠加**。旧 19 个 IPC 通道、`ApiResult<T>`、`ChatTurn` 既有字段、`ParsedQuery` 三字段结构、`rules.reply()` 全部返回值、旧 settings 字段、4 份既有单测 + 2 份集成测试共 39 项断言**全部保持成立**。新增内容以「可选字段 + 新通道」方式接入，旧调用方无需改动。

---

# 第一部分 · 系统设计

## 1. 增量实现方案与框架选型

### 1.1 核心技术挑战

| 挑战 | 难点 | 应对策略 |
| --- | --- | --- |
| 3D 不拖慢 2D 首屏 | 当前项目零构建、渲染层用 `buddy://app` 加载 ESM，Three.js 是裸包且体量大 | **协议别名映射 + 动态 `import()`**：主进程把 `buddy://app/vendor/three/*` 映射到 `node_modules/three/build/*`；仅 `pet.js` 判定为 3D 时才 `import('./buddy3d.js')`。默认 2D 路径**零 3D 引用** |
| 3D 与窗口拖拽冲突（Q1） | `#buddy` 同时承担移动窗口与 3D 旋转 | 左键拖拽 = 移动窗口（完全兼容旧行为）；**右键拖拽 / `Shift`+左键拖拽 = 旋转模型**，`contextmenu` 阻止默认菜单；旋转状态只在 3D 分支生效 |
| 4 套 SVG 皮肤不复制 4 份 SVG | pet.html 现有 SVG 颜色硬编码在 `stop-color` / `fill` 属性里 | 把颜色抽成 **CSS 变量**（`--skin-*`），在 `<stop>`/`<path>` 上加 class，由 `#buddy[data-skin="..."]` 覆盖变量；结构一份、配色四套，动画 `expr-*`/`anim-*` class 原样复用 |
| 隐私红线延伸到搜索 | 文件索引/路径/mtime/密钥绝不能出网 | **IPC 层短路**：`find/open` 意图直接 `files.search()` 返回，不进 `search.js`、不进 `ai.js`；`searchWeb()` 唯一入参是用户对话文本；搜索 Key 与 AI Key 同等掩码策略 |
| 联网搜索可用性 | 公开 endpoint 无 SLA、限流、空结果 | 主进程 `fetch` + `AbortController`（6s）→ 双公开 provider 兜底（DDG → Wikipedia）→ 空/失败即降级本地规则 + `notice` 轻提示；任一步失败不抛到渲染层 |
| 搜索摘要注入不破坏旧测试 | `ai.buildRequestBody()` 被集成测试断言为「恰好 2 条 message」 | **新增** `buildRequestBodyWithDigest()`，`buildRequestBody()` 原样保留；`callOpenAI/chat` 仅当 `digest` 存在时走新函数 |
| 面板↔桌宠联动 | 事件推送、防堆叠、面板未开不报错 | 新增 `pet:emote` 推送通道；`pet.js` 用**单一 `reactTimer` 先清后置**保证同时只有一个表情/动作；`emit` 走 `winMgr.send`，窗口不存在时静默返回 |
| 新增通道 vs 39 项测试 | `preload-channels.test.js` 要求内联 IPC 表与常量**完全一致**且每个键都被 `invoke/on` 使用；`integration.test.js` 要求 `registerAll()` 注册数 = 通道数 − 推送事件数 | 3 个新通道同步写入 `constants.js` + `preload.js` + `ipc.js` + preload 白名单方法；仅更新 `integration.test.js` 的「推送事件排除列表」与「白名单方法数组」，**断言逻辑不变，39 项语义全绿** |

### 1.2 框架与库选型（含决策理由）

| 层面 | 选型 | 理由 / 取舍 |
| --- | --- | --- |
| 3D 渲染 | **Three.js `0.160.1`（固定版本，非 latest）** | ① r160 的 `three.module.js` 是**单文件自包含**（r167+ 拆出 `three.core.js`，会让协议映射复杂化），最适合零构建；② 目标运行时 Chromium 104（Electron 20.16.0），r160 仅用 ES2020 语法，兼容无忧；③ `CapsuleGeometry`/`TorusGeometry` 已具备，程序化 Buddy 无需外部模型。取舍：不用最新 r18x，牺牲少量新特性换取零构建可运行与运行时兼容 |
| Three.js 引入方式 | **主进程协议别名映射**（不 vendor 复制、不 import map 强依赖）<br>`buddy://app/vendor/three.module.js` → `node_modules/three/build/three.module.js`<br>`buddy://app/vendor/three/addons/*` → `node_modules/three/examples/jsm/*` | ① `npm i && npm start` 直接可用，无 `postinstall` 拷贝、无构建产物、无 1.2MB 文件入 git；② electron-builder 自动打包生产依赖，`three` 自然进 asar；③ 保留 import map（`three` → `buddy://app/vendor/three.module.js`）为 P1 GLTFLoader 的裸导入 `from 'three'` 做好准备。取舍：主进程 `registerRendererProtocol` 需增加约 15 行白名单映射代码 |
| 3D 模块边界 | 新增 `renderer/pet/buddy3d.js`，`pet.js` 仅在 `ensure3D()` 中 `await import('./buddy3d.js')` | 动态 import 是浏览器原生能力，Chromium 104 支持；模块内再 `import('three')` 走 import map，保证 3D 依赖链**完全不进入 2D 启动路径** |
| 公开搜索 endpoint | **默认 DuckDuckGo Instant Answer API**（`https://api.duckduckgo.com/?q=…&format=json&no_html=1&skip_disambig=1`），失败/空结果转 **Wikipedia OpenSearch**（`https://zh.wikipedia.org/w/api.php?action=opensearch&…&format=json&origin=*`） | ① 两者均**无需密钥**，符合裁决 2(a)；② DDG 返回 `AbstractText/RelatedTopics/AbstractURL`，字段直接映射 `SearchDigest`，Wikipedia 返回 `titles/descriptions/urls`，映射同样简单；③ 单一 provider 命中率不稳定，双 provider 顺序兜底显著提高可用率。取舍：两者均为境外服务，在受限网络下可能不通——因此**降级是必达路径而非异常分支**（N06/N09），网络不通时用户仍得到规则回答 + 轻提示，不白屏不卡死 |
| 第三方搜索 API（N13，P1） | 只定义 `SearchConfig` 三字段（Base URL / Key / engine）与 `createCustomProvider()` **扩展位**，不实现请求适配 | team-lead 裁决：P1 只留接口/扩展位；设置 UI 展示字段但置灰，存储与掩码先行 |
| AI 摘要注入 | 新 `buildRequestBodyWithDigest(text, cfg, digest)`：在原 system prompt 后追加一条 `role:'system'` 的「搜索摘要」上下文消息，并追加一句「优先依据摘要作答、注明来源、摘要不足则坦言」 | 不动既有 `buildRequestBody()`（测试断言）；摘要内容**只包含 web 来源**，无文件字段 |
| 无 Key 摘要回复 | `search.buildDigestReply(text, digest)` = `rules.reply(text)` 骨架 + 摘要要点 + 来源链接 | 复用纯函数 `rules.reply`，不改其任何返回；无摘要时行为与旧版完全一致 |
| 架构模式 | 沿用「IPC 驱动的 MVC 变体」；新增 `main/search.js` 为**纯服务模块**（可注入 `fetch`、`now`），渲染层 `buddy3d.js` 为独立视图模块 | 与主进程既有 `ai/rules/nlp/files` 风格一致，便于 `node:test` 单测 |

### 1.3 需求覆盖矩阵（P0 全覆盖，P1 仅扩展位）

| 需求 | 承载文件 | 任务 |
| --- | --- | --- |
| N01 多套原创 SVG 皮肤 | `renderer/pet/pet.html`、`pet.css` | T02 |
| N02 切换入口与持久化 | `renderer/panel/settings.js`、`panel.html`、`main/store.js`、`main/ipc.js`、`preload/preload.js` | T01/T02 |
| N03 程序化 3D + 旋转 | `renderer/pet/buddy3d.js`、`pet.js`、`pet.html` | T03 |
| N04 3D 异步按需加载 | `pet.js`（`ensure3D`）、`main/index.js`（协议别名）、`package.json` | T01/T03 |
| N05 面板↔桌宠联动 | `main/ipc.js`、`main/windows.js`、`renderer/pet/pet.js`、`preload/preload.js` | T01/T05 |
| N06 公开搜索兜底 | `main/search.js`（`searchWeb`/DDG/Wikipedia） | T04 |
| N07 AI 链路意图分流 | `main/ipc.js`（`handleChat`）、`main/search.js`（`needsWebSearch`） | T04 |
| N08 摘要注入回复 | `main/search.js`（`SearchDigest`/`buildDigestReply`）、`main/ai.js`、`renderer/panel/chat.js` | T04/T05 |
| N09 全链路降级 | `main/search.js`、`main/ipc.js`、`renderer/panel/chat.js` | T04/T05 |
| N10 隐私红线 | `main/ipc.js`（文件意图短路）、`main/search.js`（入参仅文本）、`main/store.js`（Key 掩码） | T01/T04 |
| N11 向后兼容 | 全部既有文件 + 39 项测试 | T01–T05 |
| N12 GLTF/GLB（P1） | `buddy3d.js` 的 `loadGLB()` **接口 + 约定目录文档**，不实现加载流程 | T03（仅接口） |
| N13 第三方搜索配置（P1） | `Settings.search` 字段 + `settings.js` 置灰 UI + `createCustomProvider()` 空实现 | T02/T04（仅扩展位） |
| N14 3D 动画增强（P1） | `buddy3d.js` 的 `playEmote()` 仅做基础缩放/发光，不实现丰富动画 | T03（仅基础） |
| N15/N16（P2） | 不实现，无接口占位 | — |

---

## 2. 增量/变更文件清单（相对项目根目录）

图例：**【新】** 新增 · **【改】** 修改 · **【不变】** 明确不动

### 2.1 主进程

| 路径 | 状态 | 职责 / 变更点 |
| --- | --- | --- |
| `main/index.js` | 【改】 | `registerRendererProtocol` 增加 `/vendor/three/*` 白名单别名映射；`ipc.registerAll({…, search})` 注入新服务。**不加载任何 3D 代码** |
| `main/constants.js` | 【改】 | `IPC` +3 通道；`ERROR_CODES` +3；新增 `SKINS`、`DEFAULT_SKIN`、`SEARCH_TOP_N`、`SEARCH_TIMEOUT_MS`、`EMOTE_DURATION_MS`。旧常量值一律不变 |
| `main/store.js` | 【改】 | `createDefaultSettings()` 增 `appearance`/`search`；`getSettings()` 缺字段补默认；`setSettings()` 白名单合并新字段；`maskSettings()` 增 `search.apiKey` 掩码（**AI 掩码格式保持 `sk-****mnop` 不变**） |
| `main/ipc.js` | 【改】 | 新增 `appearance:set` handler；`settings:set` 在 appearance 变更时推送 `appearance:changed`；`handleChat` 增加搜索分流（文件意图分支**原样保留**）；搜索/回复时 `emit(IPC.PET_EMOTE, …)`；`emit` 支持新推送通道 |
| `main/windows.js` | 【改】 | `send()` 路由表：`pet:remind` / `pet:emote` → 宠物窗；`appearance:changed` → 宠物窗 + 面板窗；其余 → 面板窗。其余方法不变 |
| `main/search.js` | 【新】 | 纯服务：`needsWebSearch`、`searchWeb`、`searchDDG`、`searchWikipedia`、`buildSearchDigest`、`buildDigestReply`、`createCustomProvider`（P1 空位） |
| `main/ai.js` | 【改】 | 新增 `buildRequestBodyWithDigest`、`buildContextMessage`；`callOpenAI(text,cfg,digest)` / `chat(text,cfg,digest)` 增可选第三参。**`buildRequestBody` 一字不改** |
| `main/rules.js` | 【不变】 | 全部回复池与 `reply()` 行为零改动 |
| `main/nlp.js` | 【不变】 | `parse()` 仍只返回 `intent/keywords/timeRange`（测试断言键集合） |
| `main/files.js` | 【不变】 | 本地检索零改动 |
| `main/todo.js` | 【不变】 | CRUD/调度零改动；提醒事件负载由 `ipc.js` 侧增强转发 |
| `main/notify.js` / `main/tray.js` | 【不变】 | — |

### 2.2 预加载 / 渲染进程

| 路径 | 状态 | 职责 / 变更点 |
| --- | --- | --- |
| `preload/preload.js` | 【改】 | 内联 `IPC` 表 +3 键；新增 `setAppearance` / `onAppearanceChanged` / `onPetEmote` 三个白名单方法（保证每个 IPC 键被 `invoke/on` 使用） |
| `renderer/pet/pet.html` | 【改】 | 保留 `svg.buddy-shell`；`<stop>`/`<path>` 加 class 以接 CSS 变量；`#buddy` 内新增隐藏 `<canvas id="buddy-3d">` 与 `#buddy-loading`；新增 import map（`three` → `buddy://app/vendor/three.module.js`） |
| `renderer/pet/pet.css` | 【改】 | 4 套 `--skin-*` 变量组与 `[data-skin]` 覆盖；3D canvas/加载占位/淡入样式；`expr-*`/`anim-*` 原样保留 |
| `renderer/pet/pet.js` | 【改】 | 启动时 `getState()` 应用 appearance；`onAppearanceChanged` 即时换肤/切 3D；`ensure3D()` 动态 import；`onPetEmote` 接入统一状态机（单 timer 防堆叠）；右键/`Shift`+左键旋转分支 |
| `renderer/pet/buddy3d.js` | 【新】 | 程序化几何体 Buddy、灯光、旋转、`dispose`、基础 `playEmote`、`loadGLB()` 接口位（P1）。**仅被 `pet.js` 动态 import** |
| `renderer/panel/panel.html` | 【改】 | 设置视图新增「形象」「联网搜索」两个分区；聊天工具栏加「联网增强」标识位；其余 DOM 不变 |
| `renderer/panel/settings.js` | 【改】 | 形象卡片 + 类型切换（`setAppearance`）；搜索开关/provider 字段（走 `settings:set`）；P1 字段置灰；旧表单逻辑不动 |
| `renderer/panel/chat.js` | 【改】 | 渲染 `turn.digest.sources`（1–3 个链接）与 `turn.notice`；模式标签识别联网增强；旧气泡/文件卡片/降级提示逻辑不动 |
| `renderer/panel/panel.css` | 【改】 | 形象卡片、搜索开关、来源链接样式 |
| `renderer/shared/ui.js` | 【改】 | `STRINGS` 追加新文案键（形象/3D/搜索/降级）。**旧键不改不删** |
| `renderer/panel/panel.js` / `renderer/panel/todo.js` | 【不变】 | — |

### 2.3 配置 / 测试 / 文档

| 路径 | 状态 | 职责 / 变更点 |
| --- | --- | --- |
| `package.json` | 【改】 | `dependencies` 增 `"three": "0.160.1"`；`scripts` 不变；`build.files` 不变（three 由生产依赖自动入包） |
| `test/integration.test.js` | 【改·最小】 | 仅 2 处：IPC 一致性用例的**推送事件排除数组**加 `APPEARANCE_CHANGED`/`PET_EMOTE`；白名单方法数组加 3 个新方法。断言逻辑不变 |
| `test/preload-channels.test.js` | 【不变】 | 动态提取常量表并比对，同步 `constants.js`+`preload.js` 后自动通过 |
| `test/nlp.test.js` / `rules.test.js` / `files.test.js` / `store.test.js` | 【不变】 | 全部保持；新增测试单独放 `test/search.test.js` |
| `test/search.test.js` | 【新】 | 搜索意图判定、请求体隐私断言、摘要裁剪、三层降级、DDG/Wikipedia 解析 |
| `docs/ARCHITECTURE.md` / `docs/PRD.md` / `docs/PRD-INCREMENT.md` | 【不变】 | 历史文档保留 |
| `docs/increment-class-diagram.mermaid` / `docs/increment-sequence-diagram.mermaid` | 【新】 | 本文档图表副产物（不覆盖 v1.0 的同名图） |

---

## 3. 数据结构与接口定义

### 3.1 新增/扩展类型（TS 风格，实现用 JSDoc 等价表达）

```ts
// —— 形象（新增，缺省补齐）——
type SkinId = 'blue-purple' | 'shadow-gold' | 'fortune-gold' | 'quantum-white';
type AppearanceType = '2d' | '3d';

interface AppearanceConfig {
  type: AppearanceType;   // 默认 '2d'
  skin: SkinId;           // 默认 'blue-purple'（与旧版一致）
  model?: string;         // P1：userData/models/buddy.glb 的约定路径，缺省走程序化
}

// —— 联网搜索（新增，缺省补齐）——
interface SearchConfig {
  enabled: boolean;       // 默认 true；false 时退回旧的非联网行为
  provider: 'public' | 'custom';  // public = DDG → Wikipedia 顺序兜底
  baseUrl: string;        // P1 custom 模式 Base URL，默认 ''
  apiKey: string;         // P1 custom 模式 Key，仅本地存储 + 掩码
  engine: 'tavily' | 'serper' | 'generic'; // P1，默认 'generic'
}

// —— Settings 扩展（旧字段原样保留）——
interface Settings {
  ai: AIConfig;           // 不变
  indexDirs: string[];    // 不变
  general: GeneralConfig; // 不变
  appearance: AppearanceConfig; // 新增
  search: SearchConfig;         // 新增
}
interface MaskedSettings extends Settings {
  hasKey: boolean;               // AI Key 是否存在（旧字段）
  ai: AIConfig & { hasKey: boolean; apiKeyMask: string };
  search: SearchConfig & { hasKey: boolean; apiKeyMask: string }; // 新增掩码
}

// —— 搜索摘要（注入 AI 的唯一载体）——
interface SearchSource { title: string; url: string; }
interface SearchDigest {
  query: string;          // 仅用户对话文本（隐私：绝无文件信息）
  title: string;          // 主标题（首结果标题，缺失则用 query）
  points: string[];       // Top 3 条要点，每条 ≤ 2~3 句
  sources: SearchSource[];// Top 3，保留 URL
  provider: 'ddg' | 'wikipedia' | 'custom';
  fetchedAt: number;      // Unix ms
}

// —— ChatTurn 扩展（旧字段与类型完全不变，仅追加可选字段）——
interface ChatTurn {
  reply: string;
  usedAI: boolean;
  fallbackReason?: 'no_key' | 'timeout' | 'network' | 'http_401' | 'http_error'
                 | 'search_unavailable' | 'search_empty';  // 旧 5 值保留
  kind: 'text' | 'files';
  files?: FileHit[];
  digest?: SearchDigest | null; // 新增可选
  notice?: string;              // 新增可选：轻提示文案
}

// —— 联动事件负载（新推送通道 pet:emote）——
interface PetEmotePayload {
  emote: 'thinking' | 'happy' | 'surprised' | 'idle';
  action?: 'bounce' | 'tilt' | 'wave' | null;
  bubble?: string;
  source: 'chat-send' | 'chat-reply' | 'remind';
  ts: number;             // Unix ms，用于丢弃过期事件
}
```

### 3.2 IPC 通道清单（19 旧 + 3 新）

> 常量集中在 `main/constants.js` 的 `IPC`，`preload.js` 内联同表（测试强制一致）。所有 `invoke` 返回 `ApiResult<T>`。

| 通道 | 方向 | 参数 | 返回 data | 状态 |
| --- | --- | --- | --- | --- |
| 原 19 个通道 | — | — | — | **全部不变**（见 `docs/ARCHITECTURE.md` §3.2） |
| `appearance:set` | 渲染→主 | `{type: AppearanceType, skin: SkinId}` | `AppearanceConfig` | **新增**。白名单校验后持久化，并推送 `appearance:changed` |
| `appearance:changed` | 主→渲染 | `AppearanceConfig` | — | **新增**。宠物窗即时换肤/切 3D；面板窗同步预览 |
| `pet:emote` | 主→宠物窗 | `PetEmotePayload` | — | **新增**。消息发送/回复/提醒驱动表情动作；面板未开不受影响 |

**搜索配置不新增通道**：复用 `settings:get` / `settings:set`（`patch.search`），保持通道面最小。

**参数校验约定**：
- `appearance:set`：`type` 不在 `['2d','3d']` 或 `skin` 不在 `SKINS` → `E_APPEARANCE_INVALID`（非法值一律拒绝，不静默改写）。
- `settings:set` 的 `patch.search`：`enabled` 必须 boolean；`provider` ∈ `['public','custom']`；`baseUrl/apiKey` 必须 string；其余字段类型不符 → `E_INVALID_ARG`。
- 所有新通道在 `ipc.js` 用既有 `wrap()` 包装，返回 `ApiResult`。

### 3.3 `contextBridge` 新增白名单方法

```ts
interface BuddyAPI {
  // …旧 19 个方法全部保留…
  setAppearance(config: AppearanceConfig): Promise<ApiResult<AppearanceConfig>>;
  onAppearanceChanged(cb: (p: AppearanceConfig) => void): () => void;
  onPetEmote(cb: (p: PetEmotePayload) => void): () => void;
}
```

### 3.4 类图（增量部分）

```mermaid
classDiagram
    class Settings {
      +ai: AIConfig
      +indexDirs: string[]
      +general: GeneralConfig
      +appearance: AppearanceConfig
      +search: SearchConfig
    }
    class AppearanceConfig {
      +type: AppearanceType
      +skin: SkinId
      +model: string
    }
    class SearchConfig {
      +enabled: boolean
      +provider: string
      +baseUrl: string
      +apiKey: string
      +engine: string
    }
    class SearchDigest {
      +query: string
      +title: string
      +points: string[]
      +sources: SearchSource[]
      +provider: string
      +fetchedAt: number
    }
    class SearchSource {
      +title: string
      +url: string
    }
    class PetEmotePayload {
      +emote: string
      +action: string
      +bubble: string
      +source: string
      +ts: number
    }
    class ChatTurn {
      +reply: string
      +usedAI: boolean
      +fallbackReason: string
      +kind: string
      +files: FileHit[]
      +digest: SearchDigest
      +notice: string
    }
    class SearchService {
      +needsWebSearch(text): boolean
      +searchWeb(query, cfg): Promise~SearchDigest|null~
      +searchDDG(query, signal): Promise~SearchDigest|null~
      +searchWikipedia(query, signal): Promise~SearchDigest|null~
      +buildSearchDigest(raw, query, provider): SearchDigest|null
      +buildDigestReply(text, digest): string
      +createCustomProvider(cfg): Provider
      -withTimeout(ms): AbortSignal
    }
    class AIService {
      +chat(text, aiCfg, digest): Promise~ChatTurn~
      +buildRequestBody(text, cfg): object
      +buildRequestBodyWithDigest(text, cfg, digest): object
      +buildContextMessage(digest): object
      -callOpenAI(text, cfg, digest)
    }
    class Store {
      +getSettings()
      +setSettings(patch)
      +maskSettings()
    }
    class IPCController {
      +registerAll(deps)
      +handleChat(text, deps)
      +emit(channel, payload)
    }
    class Buddy3D {
      -scene: Scene
      -camera: PerspectiveCamera
      -renderer: WebGLRenderer
      -mesh: Group
      +createBuddy3D(canvas, opts): Promise~Buddy3D~
      +rotateBy(dx, dy)
      +playEmote(emote)
      +dispose()
      +loadGLB(url): Promise~boolean~
    }
    class PetView {
      +applyAppearance(cfg)
      +ensure3D()
      +playEmote(payload)
      +react()
    }

    Settings *-- AppearanceConfig
    Settings *-- SearchConfig
    SearchDigest o-- SearchSource
    ChatTurn o-- SearchDigest
    IPCController ..> SearchService
    IPCController ..> AIService
    IPCController ..> Store
    AIService ..> SearchDigest
    SearchService ..> SearchDigest
    PetView ..> Buddy3D : 动态 import()
    Buddy3D ..> AppearanceConfig
```

---

## 4. 关键程序调用流程（时序图）

### 4.1 形象切换（含 3D 异步加载与失败回退）

```mermaid
sequenceDiagram
    participant U as 用户
    participant Set as settings.js
    participant API as buddyAPI
    participant IPC as main/ipc.js
    participant St as main/store.js
    participant WM as main/windows.js
    participant Pet as pet.js
    participant B3 as buddy3d.js
    participant Three as three.module.js

    U->>Set: 点击「3D 模型」或某套皮肤
    Set->>API: setAppearance({type, skin})
    API->>IPC: invoke('appearance:set', config)
    IPC->>IPC: 校验 type/skin 白名单
    IPC->>St: setSettings({appearance: config})
    St-->>IPC: 完整 Settings
    IPC->>WM: send('appearance:changed', config)
    WM->>Pet: sendToPet
    WM->>Set: sendToPanel（同步预览）
    Pet->>Pet: applyAppearance(config) 更新 data-skin

    alt type == '2d'
        Pet->>Pet: 显示 svg.buddy-shell，隐藏 canvas
        Note over Pet: 呼吸/眨眼/expr-/anim- 立即生效，无需重启
    else type == '3d'
        Pet->>Pet: 显示 #buddy-loading（不白屏）
        Pet->>B3: await import('./buddy3d.js')
        B3->>Three: await import('three')（协议别名 → vendor）
        Three-->>B3: THREE 命名空间
        B3->>B3: Scene/Camera/WebGLRenderer(alpha)+灯光+程序化几何体
        B3-->>Pet: {rotateBy, playEmote, dispose}
        Pet->>Pet: 隐藏 loading，canvas 淡入
        opt userData/models/buddy.glb 存在（P1）
            Pet->>B3: loadGLB(url)
            alt 加载成功
                B3->>B3: 替换程序化 mesh
            else 文件缺失/加载失败
                B3-->>Pet: false
                Pet->>Pet: 保留程序化形象 + 轻提示
            end
        end
    end
    Note over Pet: 默认 2D 启动路径全程不执行 import('./buddy3d.js')
```

### 4.2 联网搜索问答（完整降级链）

```mermaid
sequenceDiagram
    participant U as 用户
    participant Chat as chat.js
    participant IPC as main/ipc.js
    participant S as main/search.js
    participant St as main/store.js
    participant AI as main/ai.js
    participant Rules as main/rules.js
    participant Net as DDG / Wikipedia

    U->>Chat: 输入普通问答文本
    Chat->>IPC: chat:send({text})
    IPC->>IPC: emit('pet:emote', thinking)
    IPC->>IPC: nlp.parse(text)（文件意图已在此短路）

    IPC->>S: needsWebSearch(text)
    alt 纯问候/FAQ/时间/日期/感谢/情绪（Q3）
        S-->>IPC: false（规则直答，不联网）
    else 普通问答且 settings.search.enabled
        S-->>IPC: true
        IPC->>S: searchWeb(text, {search cfg, timeout 6s})
        Note over S: 请求体仅 {q: text}，无任何文件/路径/密钥字段
        S->>Net: DDG Instant Answer
        alt DDG 成功且有要点
            Net-->>S: AbstractText + RelatedTopics + URL
        else DDG 失败/超时/空
            S->>Net: Wikipedia OpenSearch
            alt Wikipedia 有结果
                Net-->>S: titles + descriptions + urls
            else 双双失败
                S-->>IPC: null（reason: search_unavailable）
            end
        end
        S-->>IPC: SearchDigest | null（Top3 标题/要点/来源）
    else 搜索开关关闭
        S-->>IPC: false（退回旧非联网行为）
    end

    IPC->>St: getSettings()
    alt digest 非空 且 有 AI Key
        IPC->>AI: chat(text, aiCfg, digest)
        AI->>AI: buildRequestBodyWithDigest → 追加摘要 system 消息
        AI->>AI: POST /v1/chat/completions
        alt 2xx
            AI-->>IPC: ChatTurn{usedAI:true, digest}
        else 401/超时/网络/解析失败
            AI->>Rules: reply(text)
            AI-->>IPC: ChatTurn{fallbackReason, digest, notice}
        end
    else digest 非空 且 无 AI Key
        IPC->>S: buildDigestReply(text, digest)
        S->>Rules: reply(text)（规则骨架）
        S-->>IPC: 骨架 + 摘要要点 + 来源链接
        IPC-->>IPC: ChatTurn{usedAI:false, digest, notice:undefined}
    else digest 为空
        IPC->>Rules: reply(text)
        IPC-->>IPC: ChatTurn{usedAI:false, fallbackReason:'no_key'|'search_unavailable', notice:'联网搜索暂不可用，已用本地知识回答。'}
    end

    IPC->>IPC: emit('pet:emote', happy)
    IPC-->>Chat: ApiResult~ChatTurn~
    Chat->>Chat: 追加气泡 + 来源链接 + notice 轻提示
```

### 4.3 面板↔桌宠联动（含防堆叠）

```mermaid
sequenceDiagram
    participant U as 用户
    participant Chat as chat.js
    participant IPC as main/ipc.js
    participant WM as main/windows.js
    participant Pet as pet.js
    participant View as 表情状态机
    participant Todo as main/todo.js

    U->>Chat: 点击发送
    Chat->>IPC: chat:send({text})
    IPC->>WM: emit('pet:emote', {emote:'thinking', source:'chat-send'})
    WM->>Pet: sendToPet（宠物窗不存在则静默丢弃）
    Pet->>View: playEmote(payload)
    View->>View: clearTimeout(reactTimer)（防堆叠）
    View->>View: className = 'buddy expr-surprised anim-tilt'
    View->>View: 定时 EMOTE_DURATION_MS 后恢复 'buddy expr-idle'

    IPC-->>Chat: ChatTurn（结构不变）
    IPC->>WM: emit('pet:emote', {emote:'happy', source:'chat-reply'})
    WM->>Pet: sendToPet
    Pet->>View: playEmote → clearTimeout → expr-happy / anim-bounce → idle

    Note over Todo: 到点提醒
    Todo->>IPC: emit('pet:remind', {todoId,title,dueAt})
    IPC->>WM: send('pet:remind')
    WM->>Pet: sendToPet
    Pet->>View: 气泡 + expr-surprised / anim-bounce → idle
    Note over View: 同一时刻只存在一个 reactTimer；过期事件(ts)直接丢弃
```

### 4.4 3D 模式拖拽旋转（Q1 务实默认）

```mermaid
sequenceDiagram
    participant U as 用户
    participant Pet as pet.js
    participant B3 as buddy3d.js
    participant W as main/windows.js

    U->>Pet: pointerdown on #buddy
    alt 左键 且 未按住 Shift
        Pet->>Pet: 记录 startX/startY（与旧版一致）
        loop pointermove
            Pet->>W: window:moveBy(dx,dy) → setPosition
        end
        U->>Pet: pointerup
        Pet->>W: window:drop(...) → 贴边半隐藏判定
    else 右键 或 Shift+左键（仅 3D）
        Pet->>Pet: event.preventDefault()，不进入窗口拖拽分支
        loop pointermove
            Pet->>B3: rotateBy(dx, dy)（平滑累加角度）
        end
        U->>Pet: pointerup
        B3->>B3: 保持当前角度（不自动回正）
    end
    Note over Pet: 2D 模式下右键/Shift 行为与旧版一致（仅左键拖拽）
```

---

## 5. 待明确事项与假设

| # | 事项 | 本设计采用值 / 依据 |
| --- | --- | --- |
| 1 | 3D 版本 | `three@0.160.1` 固定版本；若改用 r167+，协议别名需同时映射 `three.core.js` |
| 2 | 公开搜索端点 | DDG Instant Answer 优先、Wikipedia OpenSearch 兜底；均无需密钥；均不可用时降级（Q2） |
| 3 | 搜索触发判定 | `needsWebSearch()` 用规则命中判断（问候/自我介绍/时间/日期/FAQ/感谢/情绪/天气/待办引导/找文件引导 → false），其余普通问答 → true（Q3） |
| 4 | 摘要条数 | Top 3；每条要点 ≤ 2~3 句；来源保留 URL（Q4） |
| 5 | 程序化外观 | 蓝紫科技配色圆润机器人：球身 + 环形能量核心 + 天线 + 眼睛（Q5） |
| 6 | GLB 约定目录 | `userData/models/buddy.glb`（Q6）；N12 为本期仅接口位 |
| 7 | 搜索 Key 存储 | 与主进程 AI Key 同策略：`userData/settings.json`、掩码回显、不进日志、不进请求体（Q7） |
| 8 | 窗口尺寸 | 220×260 不变；皮肤与 3D canvas 在 `.buddy` 172×152 区域内自适应（Q8） |
| 9 | 第三方 API 字段 | `baseUrl + apiKey + engine` 三字段；本期不实现请求适配（Q9 / P1 裁决） |
| 10 | 搜索 Key 是否进 AI 请求体 | **绝不**。AI 请求体只含用户文本 + 固定 system prompt + 来自 web 的 `SearchDigest`；搜索 Key 仅用于搜索服务鉴权 |
| 11 | 摘要中的 URL | 渲染层用 `escapeHtml` + `rel="noopener noreferrer"`，点击走 `shell.openExternal`（复用既有 `file:open` 之外的安全封装），本增量不新增外链通道——以 `<a href target="_blank">` 由系统浏览器打开 |

---

# 第二部分 · 任务分解

## 6. 依赖包清单

**生产依赖（`dependencies`）**

| 包 | 版本策略 | 用途 | 对零构建架构的影响 |
| --- | --- | --- | --- |
| `electron` | `20.16.0`（保持现状，**不升级**） | 桌面容器 | 无 |
| `three` | **`0.160.1` 精确锁定**（`npm i three@0.160.1 --save-exact`） | 程序化 3D Buddy、GLTFLoader 扩展位 | **无需构建工具**：主进程协议别名直接映射到 `node_modules/three/build/three.module.js`；无需 import map 之外的任何配置；不新增 `postinstall` 拷贝脚本 |

**开发依赖**：`electron-builder@^25.1.8` 保持现状；测试仍用 Node 内置 `node:test` + `node:assert/strict`，**零新增测试依赖**。

**`scripts`**：完全不变（`start` / `test` / `dist`）。

**为什么不新增任何构建/打包工具**：渲染层是 `buddy://app` 协议原生 ESM，动态 `import()` 与 import map 在 Chromium 104 均是原生能力；引入 Vite/esbuild 只会破坏「`npm start` 直接可运行」的既有契约，违反「避免过度工程」。

---

## 7. 有序任务列表（T01–T05）

> 粒度为「一组相关文件」。T01 为基础设施先行；T02/T04 可并行；T03 依赖 T02 的换肤容器；T05 收口联动与全量回归。

### T01 — 增量基础设施与共享契约 【P0｜依赖：无】

**涉及文件**：`package.json`、`main/constants.js`、`main/store.js`、`main/index.js`、`preload/preload.js`、`test/integration.test.js`（最小改动）

**要点**：
- 安装并锁定 `three@0.160.1`。
- `constants.js`：`IPC` 追加 `APPEARANCE_SET='appearance:set'`、`APPEARANCE_CHANGED='appearance:changed'`、`PET_EMOTE='pet:emote'`（三处顺序可与 preload 对齐）；`ERROR_CODES` 追加 `E_SEARCH_TIMEOUT`、`E_SEARCH_NETWORK`、`E_APPEARANCE_INVALID`；新增 `SKINS`（4 个 id）、`DEFAULT_SKIN='blue-purple'`、`SEARCH_TOP_N=3`、`SEARCH_TIMEOUT_MS=6000`、`EMOTE_DURATION_MS=950`。
- `store.js`：`createDefaultSettings()` 增 `appearance:{type:'2d',skin:'blue-purple'}`、`search:{enabled:true,provider:'public',baseUrl:'',apiKey:'',engine:'generic'}`；`getSettings()`/`setSettings()` 做缺省补齐与白名单合并（旧配置缺字段自动补默认，**不报错**）；`maskSettings()` 增 `search.hasKey` + `search.apiKeyMask`，AI 掩码格式保持 `sk-****mnop`。
- `index.js`：`registerRendererProtocol()` 增 `/vendor/three/addons/` → `node_modules/three/examples/jsm/`、`/vendor/three/` → `node_modules/three/build/` 白名单映射（含路径穿越防护、`.js` MIME）；`ipc.registerAll({…, search: require('./search')})` 预留注入（`search.js` 由 T04 创建，T01 阶段可先建空骨架或让 ipc 内部惰性 require）。
- `preload.js`：内联 IPC 表 +3 键；暴露 `setAppearance(config)`、`onAppearanceChanged(cb)`、`onPetEmote(cb)`，确保每个 IPC 键都被 `invoke/on` 引用。
- `test/integration.test.js`：IPC 一致性用例排除数组加 `IPC.APPEARANCE_CHANGED`、`IPC.PET_EMOTE`；白名单方法数组加 3 个新方法名。**其余断言不动**。

**验收**：`npm test` 39 项全绿；`npm start` 宠物窗正常；`window.buddyAPI` 三个新方法存在；`buddy://app/vendor/three.module.js` 能返回 Three.js 源码；旧配置文件（无新字段）加载后自动补默认值。

---

### T02 — 多套原创 SVG 换肤与形象切换入口 【P0｜依赖：T01】

**涉及文件**：`renderer/pet/pet.html`、`renderer/pet/pet.css`、`renderer/pet/pet.js`（仅换肤部分）、`renderer/panel/panel.html`、`renderer/panel/settings.js`、`renderer/panel/panel.css`、`renderer/shared/ui.js`

**要点**：
- `pet.html`：保留 `svg.buddy-shell` 结构；给 `<stop>`/`<path>`/`<circle>` 加 class 以接 CSS 变量（如 `.skin-body-a`）；新增 `#buddy-loading` 与 `<canvas id="buddy-3d" class="is-hidden">`（canvas 本任务不启用）；加入 import map。
- `pet.css`：定义 `--skin-body-a/b/c`、`--skin-belly-a/b`、`--skin-limb`、`--skin-cheek`、`--skin-core`、`--skin-glow` 四套变量，由 `#buddy[data-skin="…"]` 覆盖；四套为默认蓝紫 / 暗影黑金 / 暴富金 / 量子白，**均为原创配色，不使用官方素材**；`expr-*`/`anim-*` 规则原样保留。
- `pet.js`：初始化时 `buddyAPI.getState()` 读取 `settings.appearance` 并 `applyAppearance()`；`onAppearanceChanged()` 即时更新 `data-skin`（无需重启）。
- `panel.html`/`settings.js`：新增「形象」分区——类型二选一 + 4 张皮肤卡片 + 选中高亮，点击调 `buddyAPI.setAppearance()`；3D 说明与「加载本地 .glb」「重置为程序化」按钮置灰占位（N12 P1）；已配置搜索 Key 以掩码显示。
- `ui.js`：追加新文案键（旧键不动）。

**验收**：N01/N02 全满足；4 套皮肤各自覆盖 idle 与 expr-/anim- 状态；换肤不影响透明命中区、拖拽、贴边半隐藏与托盘；重启后仍为上次所选；首次为默认蓝紫。

---

### T03 — 3D Buddy 程序化形象与异步按需加载 【P0｜依赖：T01、T02】

**涉及文件**：`renderer/pet/buddy3d.js`（新）、`renderer/pet/pet.js`（3D 分支）、`renderer/pet/pet.html`、`renderer/pet/pet.css`、`main/index.js`（校验协议别名）

**要点**：
- `buddy3d.js`：导出 `createBuddy3D(canvas, opts)`；内部 `await import('three')`（走 import map → 协议别名）；`Scene` + `PerspectiveCamera` + `WebGLRenderer({canvas, alpha:true, antialias:true})` + `AmbientLight`/`DirectionalLight`/`PointLight`；程序化 Buddy = 球身 + `TorusGeometry` 能量核心 + 圆柱天线 + 眼睛，`MeshStandardMaterial` 蓝紫配色；导出 `rotateBy(dx,dy)`、`playEmote(emote)`（基础缩放/发光即可）、`dispose()`、`loadGLB(url)`（**P1 接口位：定义签名与失败回退，不接入默认流程**）。
- `pet.js`：`ensure3D()` 才 `await import('./buddy3d.js')`；加载期间显示 `#buddy-loading`；切回 2D 调 `dispose()` 并移除 canvas；右键/`Shift`+左键拖拽调 `rotateBy` 且不触发 `window:moveBy`；`contextmenu` 阻止默认菜单。
- 3D 下点击反馈与快捷入口（聊天/待办/设置）保持可用；动画结束回 idle。

**验收**：N03/N04 全满足；**默认启动网络/模块面板中看不到 `three.module.js` 请求**（2D 零触碰）；首次切 3D 有轻提示且无白屏；鼠标拖拽旋转平滑、停止后保持角度；自定义 GLB 缺失/失败回退程序化并轻提示；切回 2D 立即恢复 SVG。

---

### T04 — 联网搜索服务与 AI 链路改造 【P0｜依赖：T01】

**涉及文件**：`main/search.js`（新）、`main/ai.js`、`main/ipc.js`、`test/search.test.js`（新）、`test/integration.test.js`（追加隐私断言）

**要点**：
- `search.js`（纯函数/可注入 fetch）：
  - `needsWebSearch(text)`：命中问候/自我介绍/时间/日期/FAQ/感谢/情绪/天气/待办引导/找文件引导 → `false`，其余 `true`。
  - `searchWeb(query, cfg)`：DDG → Wikipedia 顺序兜底，`AbortController` 6s 超时；请求体**仅含 query 文本**；解析并裁剪为 `SearchDigest`（Top3、每条 ≤2~3 句、保留 URL）。
  - `buildDigestReply(text, digest)`：`rules.reply(text)` 骨架 + 要点 + 来源；无 digest 时等价于 `rules.reply(text)`。
  - `createCustomProvider(cfg)`：P1 空位（返回 `null` 或抛 `E_NOT_IMPLEMENTED`），不实现请求。
- `ai.js`：新增 `buildContextMessage(digest)` 与 `buildRequestBodyWithDigest(text,cfg,digest)`；`callOpenAI`/`chat` 增可选 `digest` 第三参；**`buildRequestBody` 保持原样**（集成测试断言 2 条 message、内容等于用户文本）。
- `ipc.js`：`handleChat` 扩展——文件意图分支**原样保留**（测试断言 `kind:'files'`、AI 零调用）；chat 意图按 `needsWebSearch` + `settings.search.enabled` 分流；搜索失败/空结果逐层降级到规则 + `notice`；`fallbackReason` 保留旧 5 值语义并新增 `search_unavailable`/`search_empty`；`deps` 全部可选访问（`deps.emit?.()`、`deps.search || search`）以兼容现有集成测试的精简 stub。
- `test/search.test.js`：断言请求体仅含对话文本（`JSON.stringify` 不含 `path`/`mtime`/`files`/`apiKey`）、摘要裁剪、DDG/Wikipedia 解析、三层降级。

**验收**：N06–N10 全满足；文件意图绝不联网；普通问答在公开服务不可用时得到规则回答 + 轻提示，不白屏不卡死；有 Key 时摘要作为上下文注入且 prompt 要求注明来源；`npm test` 全绿（含原 39 项）。

---

### T05 — 面板联动、来源展示与全量集成验证 【P0｜依赖：T02、T03、T04】

**涉及文件**：`main/ipc.js`（emit 联动）、`main/windows.js`（路由）、`renderer/pet/pet.js`（onPetEmote）、`renderer/panel/chat.js`、`renderer/panel/panel.html`、`renderer/panel/settings.js`（搜索分区）、`renderer/panel/panel.css`、`test/integration.test.js`、`docs/ARCHITECTURE-INCREMENT.md`（随实现校验）

**要点**：
- `ipc.js`：`chat:send` 开始推 `thinking`、返回前推 `happy`；`settings:set`  appearance 变更推 `appearance:changed`；`handleChat` 的 emit 全部可选。
- `windows.js`：`send()` 按通道路由——`pet:remind`/`pet:emote` → `sendToPet`，`appearance:changed` → 双窗，其余 → 面板；窗口销毁时静默返回（面板未开不报错）。
- `pet.js`：`onPetEmote` 接入 `playEmote()`：单一 `reactTimer` 先 `clearTimeout` 再设 `expr-*`/`anim-*`，`ts` 过期丢弃，结束回 idle；3D 模式同步调用 `buddy3d.playEmote`。
- `chat.js`：渲染 `turn.digest.sources` 为 1–3 个小字来源链接（`escapeHtml` + `target="_blank"` + `rel="noopener noreferrer"`）；渲染 `turn.notice` 轻提示；模式标签在联网开启时显示「联网增强」。
- `settings.js`：补齐「联网搜索」分区（开关默认开、provider 选择、P1 字段置灰）；旧表单逻辑不动。
- 全量回归：R01–R17 无回退；隐私断言（文件信息不进搜索/AI 请求体、搜索 Key 不明文回显）；`npm test` 全绿。

**验收**：N05/N11 满足；消息发送/回复/提醒均有桌宠表情动作且不堆叠、结束回 idle；面板未打开不报错；来源链接可点击；39 项旧测试 + 新增测试全绿。

---

## 8. 性能与体积评估

| 指标 | 评估 | 说明 |
| --- | --- | --- |
| **2D 首屏资源增量** | **0 KB / 0 ms** | 默认路径仍只加载 `pet.html` + `pet.css` + `pet.js` + `ui.js`（合计约 20 KB），`buddy3d.js` 与 `three.module.js` 均不出现在启动请求中 |
| **"宠物窗可见"启动指标** | 不受影响 | 启动时序未变：`app.whenReady()` → 注册协议 → 创建窗口 → `loadURL`。3D 模块只在用户主动切换后加载 |
| **首次切到 3D** | 约 **200–500 ms**（本地磁盘） | `three.module.js` r160 未压缩约 1.2 MB；V8 解析编译约 150–350 ms，WebGL 初始化 + 几何体约 50–150 ms。期间展示 `#buddy-loading` 占位，不白屏；后续切换命中模块缓存 |
| **3D 模块体积** | `three.module.js` ≈ **1.2 MB**（未压缩）/ ≈ 600 KB（gzip 等价） | 通过协议别名从 `node_modules` 读取，**不复制文件、不入 git** |
| **安装包体积增量** | ≈ **+1.2 MB**（asar 默认不压缩） | 相对 Electron 运行时约 150 MB，占比 < 1%，可忽略 |
| **3D 常驻内存** | 约 **30–60 MB**（JS + GPU 资源） | 切回 2D 必须调 `dispose()` 释放 renderer/geometry/material，避免多次切换累积 |
| **搜索链路延迟** | 单次公开搜索 **≤ 6 s**（`SEARCH_TIMEOUT_MS`），DDG 失败再试 Wikipedia 最坏约 12 s | 为不卡死，总链路设**总预算 10 s**：两次尝试共享一个总 `AbortController`，任一成功即返回；最坏情况到点直接降级规则并提示 |
| **首启索引 / 待办** | 无变化 | `main/files.js`、`main/todo.js` 零改动 |

> 若 QA 实测 3D 首次切换 > 800 ms，可选优化（不在本期）：改用 `three.module.min.js` 别名，或把程序化几何体拆到首帧之后创建。

---

## 9. 共享知识（跨文件约定，工程师必读）

1. **IPC 通道常量单一真源**：`main/constants.js` 的 `IPC` 与 `preload/preload.js` 内联表**必须逐键逐值一致**（`test/preload-channels.test.js` 静态校验）；新增通道必须同时出现在两处，且每个键都被 `invoke`/`on` 使用。渲染代码**禁止**出现通道字符串与 `ipcRenderer`。
2. **统一返回**：所有 `invoke` 经 `wrap()` 返回 `ApiResult<T>` = `{ok, data?, error?}`；新错误码 `E_APPEARANCE_INVALID`、`E_SEARCH_TIMEOUT`、`E_SEARCH_NETWORK`，旧码语义不变。
3. **ChatTurn 兼容**：旧字段 `reply/usedAI/fallbackReason/kind/files` 类型与语义**一个字不改**；`digest`/`notice` 为可选扩展，旧消费方忽略即可。
4. **ParsedQuery 三字段铁律**：`nlp.parse()` 输出键集合被测试严格断言为 `['intent','keywords','timeRange']`，**禁止**往里加 `needSearch` 等字段；搜索意图判定放在 `search.needsWebSearch(text)` 独立函数。
5. **rules.reply 铁律**：`rules.js` 的 `reply()` 返回值被多处测试使用回复池精确比对，**禁止**改动现有分支与文案；摘要回复用 `search.buildDigestReply()` 在外层拼接。
6. **ai.buildRequestBody 铁律**：集成测试断言其 `messages.length === 2`、user 内容等于原文；摘要版本必须走**新函数** `buildRequestBodyWithDigest()`。
7. **隐私红线**：`searchWeb()` 的函数签名中**只有 query 文本**；文件 `name/path/mtime/索引`、`ai.apiKey`、`search.apiKey` 永不得进入搜索请求体或 AI 请求体；日志禁止打印 Key 与文件路径。文件意图在 `ipc.js` 第 90 行附近短路，永不触网。
8. **形象状态机兼容**：`#buddy` 元素始终保留 `buddy expr-idle` 基线类名；换肤只改 `data-skin`，不替换 class 结构；`playEmote()` 必须 `clearTimeout(reactTimer)` 后再设置新 class，动画结束统一回 `expr-idle`；3D 模式仍设置同样的 class，由 `buddy3d.playEmote()` 读取并映射为几何变换。
9. **3D 加载纪律**：`buddy3d.js` **只能**通过 `pet.js` 的 `ensure3D()` 动态 import；任何模块顶层 `import` 它都视为回归；切回 2D 必调 `dispose()`。
10. **事件推送纪律**：所有主→渲染事件走 `ipc.emit()` → `winMgr.send()`；`send()` 内对已销毁窗口静默返回；`pet:emote` 携带 `ts`，渲染侧丢弃超过 2 s 的过期事件。
11. **Q1 拖拽约定**：2D 左键拖拽 = 移动窗口（完全不变）；3D 下右键或 `Shift`+左键 = 旋转模型，且不调用 `window:moveBy`。
12. **时间约定**：所有时间戳 Unix 毫秒；`SearchDigest.fetchedAt`、`PetEmotePayload.ts` 同此约定。
13. **本地化文案**：新增文案集中在 `renderer/shared/ui.js` 的 `STRINGS` 与 `main/search.js` 的常量；降级轻提示统一为「联网搜索暂不可用，已用本地知识回答。」；3D 失败提示「3D 形象加载失败，已切回 2D。」。
14. **测试改动白名单**：本增量只允许改 `test/integration.test.js` 的两处列表并新增 `test/search.test.js`；其余 4 份单测与 `preload-channels.test.js` 必须原样通过。
15. **P1/P2 纪律**：N12/N13/N14 只留接口与字段，**不实现完整流程**；N15/N16 不落地；不得因扩展位阻塞 P0 验收。

---

## 10. 任务依赖图

```mermaid
graph TD
    T01[T01 基础设施与共享契约] --> T02[T02 SVG 换肤与切换入口]
    T01 --> T04[T04 联网搜索与 AI 链路]
    T01 --> T03[T03 3D 形象与异步加载]
    T02 --> T03
    T02 --> T05[T05 联动 / 来源展示 / 全量回归]
    T03 --> T05
    T04 --> T05
```

> 说明：T02 与 T04 在 T01 完成后可并行；T03 依赖 T02 的容器与状态机改造；T05 收口跨模块联动与全量回归。**任何一个任务结束时 `npm test` 都必须全绿。**

---

*文档结束。图表副产物见 `docs/increment-class-diagram.mermaid` 与 `docs/increment-sequence-diagram.mermaid`；历史文档 `docs/ARCHITECTURE.md` 保持原样。*
