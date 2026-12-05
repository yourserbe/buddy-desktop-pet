# QA 验证报告 — WorkBuddy 桌面宠物

| 项目 | 内容 |
| --- | --- |
| 验证人 | 严过关（QA Engineer） |
| 验证日期 | 2026-11-30 |
| 环境 | Windows / Node v22.22.2 / npm 10.9.7 / 本地 Electron 二进制 v20.16.0（主理人已将 package.json 与包元数据统一为该版本） |
| 验证轮次 | 2 轮（第 1 轮发现 P0 Bug → 工程师修复 → 第 2 轮回归） |
| **最终路由判定** | **NoOne（全部通过）** |

---

## 一、测试执行结果

### 1.1 第 1 轮

| 项目 | 结果 |
| --- | --- |
| 原始 `npm test`（工程师声称 25/25） | ✅ 实测 25/25 通过，与声称一致 |
| QA 补充 `test/integration.test.js`（11 项） | 首跑 8/11，3 项为**测试桩代码问题**（沙箱 require 时机、Mock 缺 getPosition、测试场景 unrealistic），已自行修复；修复后 11/11 通过 |
| 语法检查 `node --check` | main/ 12 个 + preload/ 1 个 + test/ 4 个 CJS 文件全部 OK；renderer/ 6 个 ESM 文件用 `node --input-type=module --check` 全部 OK |
| 真机启动 E2E | ❌ **发现 P0 阻断性源码 Bug（见第四节 BUG-001）** |

### 1.2 第 2 轮（工程师修复后回归）

| 项目 | 结果 |
| --- | --- |
| `npm test` | ✅ **39/39 通过**（25 原始 + 11 QA 补充 + 3 工程师新增 `preload-channels.test.js`），0 失败 |
| 真机启动 + CDP 端到端 | ✅ 全部通过（见第三节） |
| 路由判定 | **NoOne** |

> `test/integration.test.js` 为 QA 新增，用 Electron 桩覆盖原测试未触及的关键路径：隐私隔离、AI 降级、IPC 一致性、ApiResult、密钥脱敏、待办提醒、边缘吸附与窗口安全基线。

---

## 二、关键路径静态审查结论

| 审查项 | 结论 | 证据 / 说明 |
| --- | --- | --- |
| **隐私边界：文件意图不进 AI** | ✅ 通过 | `main/ipc.js:88-97` `handleChat()` 检测 `find/open` 后直接 `files.search(parsed)` 返回 `kind:'files'`；集成测试断言 `ai.chat` 调用次数为 0；真机验证 `chatSend('帮我找 README')` 返回 `usedAI:false` 且来自本地索引 |
| **AI 请求体只含用户文本** | ✅ 通过 | `main/ai.js:30-40` `buildRequestBody()` 仅含 `model/messages/system prompt/用户文本/temperature/max_tokens`，无 path/mtime/files 字段 |
| **密钥仅主进程且脱敏返回** | ✅ 通过 | `main/store.js:169-184` `maskSettings()` 掩码 `sk-****xxxx`；`app:getState`、`settings:get` 两通道实测返回值均不含完整 Key；真机返回 `hasKey:false, apiKey:''` |
| **IPC 枚举/注册/暴露/调用一致性** | ✅ 通过 | 集成测试断言 15 个请求通道在 `constants.js`、`ipc.registerAll()`、`preload.buddyAPI` 三处一一对应；3 个主→渲染推送事件单独校验；6 个渲染 JS 文件无通道字符串、无 `ipcRenderer` |
| **ApiResult 统一** | ✅ 通过 | `wrap()` 统一 try/catch；实测成功 `{ok:true,data}`、失败 `{ok:false,error:{code,message}}` |
| **规则引擎覆盖** | ✅ 通过 | `main/rules.js` 覆盖问候/自我介绍/时间/日期/FAQ/能力引导/待办引导/找文件引导/情绪/天气/兜底（8 条）；无 Key 真机对话返回 `fallbackReason:'no_key'` 且命中问候池 |
| **NLP 相对时间边界** | ✅ 通过 | 今天/昨天/前天按 startOfDay 左闭右开；上周 = 上周一 00:00 ~ 本周一 00:00（`startOfWeek` 以周一为起点）；本月/上月/今年按自然月/年；关键词去停用词与时间词，单测与集成测试均覆盖 |
| **文件检索** | ✅ 通过 | `shouldSkip` 排除 `node_modules/.git/dist/build/vendor` 等及隐藏文件；`MAX_FILES=20000`、`MAX_DEPTH=6` 实测生效；mtime 左闭右开过滤；打分排序 Top20；真机索引命中桌面 README.md |
| **待办持久化/防重复/补提醒** | ✅ 通过 | JSON 原子写入落盘；`reminded` 落盘防重复（实测重复触发不再通知）；重启后过期项 `scheduleReminders()` 立即补提醒；`reminderEnabled=false` 时系统通知不发出（集成测试断言构造次数为 0）；真机 add/list/remove 全通过 |
| **窗口交互** | ✅ 通过（逻辑层） | `DRAG_THRESHOLD=5`、`EDGE_SNAP=40`、`HIDDEN_OPACITY=0.3` 常量正确；Mock 窗口实测四边吸附、`setOpacity(0.3)`、露出后 `setIgnoreMouseEvents(false)`、`restore()` 回原位；`webPreferences` 为 `contextIsolation:true/nodeIntegration:false/sandbox:true`；托盘菜单含显示隐藏/聊天/待办/设置/退出 |
| **一键启动链** | ✅ 修复后通过 | 见第三节 |

---

## 三、真机启动与端到端验证

### 3.1 启动环境注意事项（非源码 Bug）

1. 宿主环境（WorkBuddy 内置终端）继承 `ELECTRON_RUN_AS_NODE=1`，直接 `npm start` 会以纯 Node 模式运行并在 `main/index.js:23` 报 `protocol undefined`。启动时需先清除：`unset ELECTRON_RUN_AS_NODE`（Windows 系统自带终端无此问题）；该注意事项已写入 README。
2. 本机 Electron 二进制实际为 **v20.16.0**（网络受限下从本机缓存安装），主理人已将 `package.json` 与 npm 包元数据统一为该版本；代码使用的均为传统 API，实测启动与 E2E 全部通过。网络通畅时可升级到新版 Electron 后重跑本报告 E2E。

### 3.2 第 1 轮启动结果（发现 Bug）

启动后进程存活，但 stderr 出现：

```
Unable to load preload script: ...\preload\preload.js
Error: module not found: ../main/constants
```

CDP 检查：`typeof window.buddyAPI === 'undefined'`，调用 `openPanel` 抛 TypeError。SVG 动画与气泡正常，但所有需要 IPC 的功能均失效。

### 3.3 第 2 轮启动结果（修复后，全部通过）

通过 `--remote-debugging-port` 注入 CDP 检查真实渲染进程：

| 检查项 | 实测结果 |
| --- | --- |
| 宠物页加载 | `url=buddy://app/pet/pet.html`, `title=Buddy`, `ready=complete`, SVG 存在 |
| 桥接层 | `typeof window.buddyAPI = object`，19 个白名单方法齐全 |
| 安全基线 | 渲染层 `typeof window.require = undefined`（无 Node 访问） |
| 打开面板 | `openPanel('chat') → {ok:true}`；面板页 `buddy://app/panel/panel.html?view=chat` 加载成功 |
| 面板渲染 | `ready=complete`，标题「和 Buddy 聊天」，`activeView=chat`，欢迎消息已渲染（非白屏） |
| 规则对话 | `chatSend('你好') → {reply:'你好呀～看到你就开心！', usedAI:false, fallbackReason:'no_key'}` |
| 本地找文件 | `chatSend('帮我找 README') → kind:'files'`，命中桌面 `README.md`，`usedAI:false` |
| 设置读取 | `settingsGet() → {hasKey:false, apiKey:'', indexDirs:[桌面,文档,下载]}` |
| 待办 CRUD | add / list / remove 均 `{ok:true}`，数据正确 |
| 真实 DOM 交互 | 宠物页快捷按钮 chat/todo/settings 三个齐全；真实 click「聊天」成功打开面板；真实提交聊天表单后消息列表从 1 条增至 3 条，最后一条为 Buddy 气泡「你好呀～看到你就开心！」；真实 click「待办」后面板切至 todo 视图、标题「我的待办」 |
| 控制台 | 无 preload 错误、无 JS 异常；仅剩 Electron 开发态 CSP 安全提示 |

---

## 四、缺陷记录

### BUG-001【P0 · 阻断性 · 已修复】

- **现象**：渲染进程 `window.buddyAPI` 为 `undefined`，桌宠拖拽、面板、聊天、待办、设置、找文件全部不可用。
- **根因**：`preload/preload.js:9`（原）`require('../main/constants')`。`main/index.js` 的 `webPreferences()` 设置 `sandbox:true`，沙箱化 preload 的 `require` 是受限 polyfill，无法加载任何项目内相对 JS 模块，导致整个 preload 脚本加载失败，`contextBridge.exposeInMainWorld` 从未执行。
- **隔离实验佐证**：最小 Electron 应用实测沙箱 preload 中 `require('./channels.js')` 与 `require('../outside.js')` 均报 `module not found`。
- **修复**：工程师将 IPC 通道表直接内联到 `preload/preload.js:15-35`，并新增 `test/preload-channels.test.js` 断言内联表与 `main/constants.js` 完全一致。
- **回归**：39/39 单测通过 + CDP 端到端全部通过。✅ 已关闭。

---

## 五、遗留问题与观察项（均不阻断交付）

| # | 项目 | 说明 / 建议 |
| --- | --- | --- |
| 1 | CSP 开发态警告 | Electron 控制台提示缺少 Content-Security-Policy（仅开发态出现，打包后消失）。建议在两个 HTML 增加 meta CSP，提升安全基线。 |
| 2 | Electron 版本 | 已由主理人统一为 v20.16.0（与本机可用二进制一致），实测 E2E 通过；网络可用时可升级到新版并复跑本报告 E2E。 |
| 3 | 宿主 `ELECTRON_RUN_AS_NODE=1` | 已在 README 注明清除方法（`unset ELECTRON_RUN_AS_NODE`）；仅影响 WorkBuddy 内置终端，系统自带终端无此问题。 |
| 4 | `reminderEnabled` 语义 | 关闭提醒开关时系统通知被抑制，但气泡提醒（`pet:remind`）仍会触发（架构文档仅要求 notify.js 遵循该开关，实现符合文档）。若产品期望「关闭提醒 = 气泡与通知都不出现」，建议在 `todo.js fireReminder()` 中一并判定。 |
| 5 | 拖拽坐标来源 | `pet.js` 使用 `clientX/clientY` 增量配合主进程 `setPosition`；高 DPI/连续拖拽场景建议人工体验确认流畅度，必要时改用 `screenX/screenY`。本机无 GUI 人工操作，未做实机手感验证。 |

---

## 六、最终结论

- **测试通过率**：39/39（100%）；语法检查 23 个 JS 文件全通过。
- **关键路径**：隐私隔离、IPC 一致性、规则兜底、相对时间、文件检索、待办提醒、窗口吸附全部通过静态审查与测试验证。
- **真机验证**：修复 P0 缺陷后，应用可正常启动，宠物窗与面板窗均正常渲染，端到端对话/找文件/待办链路可用。
- **路由判定**：第 1 轮 = **Engineer**（BUG-001）；第 2 轮 = **NoOne**。
- **交付意见**：**可以交付**。遗留项均为非阻断优化建议。
