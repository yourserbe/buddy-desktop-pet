# WorkBuddy 桌面宠物 — 智能化升级增量系统架构设计与任务分解

| 项目 | 内容 |
| --- | --- |
| 文档 | `docs/ARCHITECTURE-UPGRADE.md` |
| 版本 | v1.0（在 PRD-CUSTOMIZE v1.2 已交付能力之上做智能化升级增量） |
| 架构师 | 高见远（software-architect） |
| 上游输入 | `docs/PRD-UPGRADE.md`（U01–U12、6 条裁决、名字作用域清单、Q1–Q9 默认值）、`docs/PRD-CUSTOMIZE.md`、`docs/ARCHITECTURE-CUSTOMIZE.md`、`main/ preload/ renderer/ test/` 实读源码 |
| 目标平台 | Windows 桌面，Electron 20.16.0（Chromium 104），零构建原生 ESM + `buddy://app/*` 协议 |
| 下游 | 工程师按第二部分 T01–T05 实现；QA 按各任务验收点回归 |
| 基线 | `npm test` = **158/158 全绿**（15 个测试文件）；`dist/` 已有 NSIS EXE + ZIP 双产物；无 git 仓库 |

> **设计基线（不可回退）**：本增量是**纯叠加**。三大决策全部落在「新增常量 + 新增函数 + 可选字段 + 1 个新通道」上，旧调用方零改动。四条硬断言保持成立：① `integration.test.js:85` 请求体键集合 `max_tokens,messages,model,temperature`；② `search.test.js:147` 无 digest 时 `messages.length === 2`；③ `pet-name.test.js:195` `SYSTEM_PROMPT === 旧原文`；④ `nlp.test.js:74` `parse()` 输出恰好三键。**本设计对这四条硬断言零破坏**，其余必要断言采用「同步更新文字、绝不删测试」。

---

# 第一部分 · 系统设计

## 1. 实现方案总览

### 1.1 四大功能一句话方案

| 目标 | 功能 | 一句话方案 |
| --- | --- | --- |
| G1 | **AI 判断力 + 简洁回答** | 保留 `SYSTEM_PROMPT` 旧值仅作兼容导出，新增 `SMART_SYSTEM_PROMPT_TEMPLATE`（结论先行 / ≤80 字 / 不确定直说 / 禁套话）由 `buildRequestBody` 实际取用；意图策略以**模板变量注入同一条 system 消息**（不追加消息），四类意图由新纯函数 `nlp.classifyResponseIntent()` 判定，`parse()` 三键不动。 |
| G2 | **自定义角色增加 + 改名全链路自称** | 新增 `role:rename` 通道修 `UserRole.name`；`petNameFor(appearance, rolesOrName?)` 加**可选第二参**解析 `user:` → 真名，主进程 `app:getState` 下发 `currentPetName`、渲染层 `panel.js` 仍是唯一事实源、`chat.js` 保持纯渲染；改名复用 `APPEARANCE_CHANGED` 广播（负载带 `petName`）双窗同步，不新增第三份名字状态、不新增第二推送通道。 |
| G3 | **原创 3D 机甲 + 多款选择** | `buddy3d.js` 用 Three.js 基础几何体（Box/Cylinder/Capsule/Torus + 关节 Group 枢轴）程序化拼装原创机甲，`MECH_PRESETS` 定义 4 款「配色 × 造型」变体；款式存 `appearance.style3d`（旧配置补默认），切款式走 `dispose() → createBuddy3D({style3d})` 重建避免泄漏，`loadGLB` 与 2D 零 3D 加载纪律不变。 |
| G4 | **重新打包 EXE + ZIP** | 功能全绿后沿用 ARCHITECTURE-CUSTOMIZE 决策 D 安全路径：备份 Electron → 离线装 builder@25.1.8 → NSIS；失败恢复 Electron 并转 `package-zip.py` 绿色版兜底，署名随包。 |

### 1.2 总体架构图

```mermaid
graph TB
    subgraph Renderer[渲染进程 sandbox]
        Pet["pet.js 宠物窗<br/>applyAppearance 按 petName/style3d 重建"]
        Buddy3D["buddy3d.js 新增<br/>MECH_PRESETS + 原创机甲 + playEmote"]
        Panel["panel.js 面板路由<br/>★名字单一事实源(读 currentPetName)"]
        Chat["chat.js 聊天<br/>setPetName(name) 纯渲染(零改动)"]
        Settings["settings.js<br/>角色列表/改名卡 + 3D 款式卡"]
        UI["ui.js petNameFor(appearance,name?)<br/>STRINGS 新文案"]
    end
    subgraph Bridge[contextBridge 防腐层]
        API["window.buddyAPI 冻结白名单<br/>+ roleRename"]
    end
    subgraph Main[主进程 Node]
        IPC["ipc.js<br/>role:rename / app:getState 下发 petName<br/>handleChat 注入 intent+style"]
        Nlp["nlp.js 新增<br/>classifyResponseIntent() 四类意图"]
        AI["ai.js 新增<br/>SMART_SYSTEM_PROMPT_TEMPLATE<br/>smartSystemPromptFor()"]
        Rules["rules.js + search.js<br/>降级话术 结论+要点+来源"]
        Roles["user-roles.js<br/>+ rename(id,name)"]
        Store["store.js<br/>appearance.style3d 归一化"]
        Win["windows.js<br/>APPEARANCE_CHANGED 双窗(含 petName)"]
    end
    subgraph Disk[userData 本地]
        S1["settings.json<br/>appearance.style3d / ai.replyStyle"]
        S2["user-roles/index.json<br/>UserRole.name 改名落盘"]
    end

    Panel --> API
    Chat --> API
    Settings --> API
    Pet --> API
    Pet -.动态 import.-> Buddy3D
    API --> IPC
    IPC --> Nlp
    IPC --> AI
    IPC --> Rules
    IPC --> Roles
    IPC --> Store
    IPC --> Win
    Roles --> S2
    Store --> S1
    Win --> Pet
    Win --> Panel
    UI -.petNameFor.-> Panel
    UI -.petNameFor.-> Pet
```

### 1.3 需求覆盖矩阵

| 需求 | 承载文件 | 任务 |
| --- | --- | --- |
| U01 prompt 重写 | `main/ai.js`、`test/pet-name.test.js`、`test/integration.test.js`、`test/search.test.js` | T02 |
| U02 意图分流 | `main/nlp.js`、`main/ai.js`、`main/ipc.js`、`test/nlp.test.js` | T02 |
| U03 降级话术 | `main/rules.js`、`main/search.js`、`test/rules.test.js`、`test/search.test.js` | T02 |
| U09 回答风格开关（P1） | `main/ai.js`、`main/store.js`、`renderer/panel/settings.js` | T02 |
| U04 角色列表与增加 | `renderer/panel/settings.js`、`renderer/panel/panel.html`、`main/user-roles.js`、`preload/preload.js` | T03 |
| U05 改名 + 全链路自称 | `main/user-roles.js`、`main/ipc.js`、`main/constants.js`、`renderer/shared/ui.js`、`renderer/panel/panel.js`、`renderer/pet/pet.js` | T03 |
| U10 批量管理（P1） | `main/user-roles.js`、`renderer/panel/settings.js` | T03 |
| U06 3D 机甲重做 | `renderer/pet/buddy3d.js`、`renderer/pet/pet.js`、`README.md`、`test/mech3d.test.js`（新） | T04 |
| U07 款式选择与持久化 | `main/constants.js`、`main/store.js`、`main/ipc.js`、`preload/preload.js`、`renderer/panel/settings.js`、`renderer/panel/panel.html`、`test/store.test.js` | T04 |
| U11 款式扩展（P2） | `renderer/pet/buddy3d.js`、`main/constants.js` | T04 |
| U12 意图标签（P2） | `renderer/panel/chat.js`、`renderer/shared/ui.js` | T02 |
| U08 打包 EXE + ZIP | `package.json`、`scripts/package-zip.py`、`THIRD_PARTY_NOTICES.txt`、`README.md` | T05 |
| 零回退 / 158 项全绿 | 全部既有文件 + 15 个测试文件 | T01–T05 每步 |

---

## 2. 三大关键决策论证与拍板

### 决策 A — AI「判断力 + 简洁回答」在不动请求体骨架下落地

#### A.1 四条硬断言的精确约束（实读源码）

| 断言 | 位置 | 约束 |
| --- | --- | --- |
| 请求体键集合固定 | `test/integration.test.js:85` | `Object.keys(body).sort()` === `['max_tokens','messages','model','temperature']` → **不能加键** |
| 无 digest 恰好 2 条消息 | `test/search.test.js:147` | `buildRequestBody(...).messages.length === 2` → **不能无摘要追加消息** |
| SYSTEM_PROMPT 旧原文 | `test/pet-name.test.js:195` | `ai.SYSTEM_PROMPT === 旧原文`（PM 列为硬约束） |
| `parse()` 三键 | `test/nlp.test.js:74` | `Object.keys(parse()).sort()` === `['intent','keywords','timeRange']` → **不能给 parse 加字段** |

「复杂不清」的三处根因：① `SYSTEM_PROMPT_TEMPLATE`（`ai.js:12`）是卖萌式 `可爱友好、简明幽默…120 字`，无结论先行 / 不确定直说约束；② `rules.reply()` 的 `fallback` 与 `capability` 池全是寒暄套话；③ `search.buildDigestReply()`（`search.js:443`）用 `我帮你查了一下…综合几个来源说说：` + `另外/还有/补充一点` 堆砌要点。`temperature 0.7` 也偏高。

#### A.2 system prompt 改法：候选对比

| 方案 | 硬断言兼容 | 实际请求用上聪明 prompt | 概念清晰度 | 结论 |
| --- | --- | --- | --- | --- |
| **A1 双常量：保留 `SYSTEM_PROMPT` 旧值作兼容导出，新增 `SMART_SYSTEM_PROMPT_TEMPLATE` + `smartSystemPromptFor()`，`buildRequestBody` 取新函数** | ✅ 195/196/197/198/199/200/85/147 全不动 | ✅ | 中（两套常量并存，注释讲清「legacy compat」即可） | **选定** |
| A2 直接改 `SYSTEM_PROMPT_TEMPLATE` / `SYSTEM_PROMPT` 文本 | ❌ 195 必须改，198–200 也要改 | ✅ | 高（单一常量） | 否决：PM 明确列为硬约束；且改动面更大 |
| A3 在 `buildRequestBody` 里追加第 2 条 system 消息写策略 | ❌ 打断 147（2→3 条） | ✅ | 高 | 否决：直接违反硬断言，且无摘要时不能加消息 |
| A4 用 `temperature`/`max_tokens` 之外的请求体字段传策略 | ❌ 打断 85（键集合） | 部分 | 低 | 否决 |

**拍板：A1。** 这是团队负责人列出的首选项，也是唯一对 `pet-name.test.js:193–212` 整块断言零改动的方案。

- **保留不动**：`SYSTEM_PROMPT_TEMPLATE`（旧文）、`SYSTEM_PROMPT`（旧文，仅兼容导出）、`systemPromptFor(name)`（旧模板填充）。因此 195/196/197/198–200 原样全绿。
- **新增**：`SMART_SYSTEM_PROMPT_TEMPLATE`（纯常量模板，保留 `{NAME}` 占位）与 `smartSystemPromptFor(name, opts)`。
- **改一处**：`buildRequestBody()` 第 49 行 `{ role:'system', content: systemPromptFor(cfg && cfg.petName) }` → `{ role:'system', content: smartSystemPromptFor(cfg && cfg.petName, cfg) }`。键集合不变、messages 仍 2 条。温度 `0.7 → 0.5`（`max_tokens 300` 不变）。

#### A.3 新 system prompt 模板（可直接落地，含可测关键词）

```js
const SMART_SYSTEM_PROMPT_TEMPLATE = [
  '你是 {NAME}，WorkBuddy 的桌面伙伴。回答要有判断力，真正帮上忙。',
  '硬性规则：',
  '1. 结论先行：第一句就是答案或明确表态，背景和铺垫放后面或直接省略；',
  '2. 长度自律：普通问答控制在 80 字以内；确实复杂才分点，最多 3 点，每点一句话；',
  '3. 不堆砌套话：禁止"作为一只可爱的桌宠""好问题呢"之类无信息量的开场和结尾；',
  '4. 诚实边界：信息不足或没把握时，直接说"我不确定"，并给一条可立即执行的建议（例如去哪里查、下一步做什么），绝不编造事实或数字；',
  '5. 说人话：用中文，短句优先，能一句话说完绝不两句。',
  '{STYLE_HINT}{INTENT_HINT}'
].join('\n');
```

- `{STYLE_HINT}`：U09「简洁」→ `''`（默认，用上面的 ≤80 字）；「详细」→ `\n6. 本次使用详细模式：可放宽到 200 字以内，分点最多 5 点。`
- `{INTENT_HINT}`：见 A.4，按意图注入一条策略句。
- 可测关键词：`结论先行` / `80 字` / `我不确定` / `不堆砌套话` —— 供 U01④ 断言。
- `{NAME}` 为空/非法仍回落 `DEFAULT_PET_NAME='Buddy'`（`DEFAULT_PET_NAME` 兜底语义不变，Q7 要求）。

#### A.4 意图分流：四类策略，不动 `parse()`、不动 find/open 短路

**拍板：新增独立纯函数 `nlp.classifyResponseIntent(text, opts)`（`main/nlp.js`），不扩展 `parse()` 返回结构**（否则打断 `nlp.test.js:74` 三键断言）。这也正是 PRD Q6 允许的「独立模块」路线，只是落在同文件新导出以避免新增文件依赖。

```ts
type ResponseIntent = 'chitchat' | 'knowledge' | 'task' | 'web';
// opts = { needsWeb?: boolean }  // 由 handleChat 用 search.needsWebSearch(text) 传入
function classifyResponseIntent(text: string, opts?: {needsWeb?: boolean}): ResponseIntent;
```

判定顺序（优先级从高到低，纯正则 + 可选 `needsWeb`，零网络、零 Electron 依赖）：

| 意图 | 判据（每类 ≥3 样例进单测） | 注入 `{INTENT_HINT}` 策略句 |
| --- | --- | --- |
| `task` | 含「打开/创建/删除/保存/记一下/提醒我/帮我做/设置/改成」等动作动词，或 nlp `intent∈{find,open}` | `\n意图=任务：先用一句话确认要做什么，再给最多 3 步可执行步骤；不确定能否完成时如实说明。` |
| `web` | `opts.needsWeb === true` 且含「最新/新闻/今天/实时/股价/天气/比分/现在…怎样」等时效性词 | `\n意图=联网：优先依据下方联网摘要作答，第一句给结论，末尾注明来源；摘要没覆盖就直说不确定。` |
| `chitchat` | 命中 `search.LOCAL_ONLY_PATTERNS` 中的问候/情绪/感谢/自我介绍类 | `\n意图=闲聊：轻松短句，1～2 句即可，别展开。` |
| `knowledge` | 其余（是什么/为什么/区别/如何…） | `\n意图=知识问答：第一句给结论，需要时再补最多 3 个要点，不确定的部分直说。` |

**关键落点**：策略句拼进**同一条 system 消息**（`smartSystemPromptFor` 内部），**不是**新增 message。因此：
- 无 digest：`messages.length === 2`（`search.test.js:147` 绿）✅
- 有 digest：`buildRequestBodyWithDigest` 仍只追加那 1 条 context 消息 → 3 条（PRD U02② 要求 ≤4）✅
- 请求体键集合不变（`integration.test.js:85` 绿）✅

**handleChat 接线（`main/ipc.js:178`，仅非文件分支）**：
1. 文件意图短路（`parsed.intent∈{find,open}`）**一行不改**，隐私铁律不回退。
2. 非文件分支计算 `const intent = nlp.classifyResponseIntent(text, { needsWeb })`（`needsWeb` 在既有 `searchSvc.needsWebSearch(text)` 处已算出，复用不重复请求）。
3. `deps.ai.chat(text, { ...settings.ai, petName, intent, replyStyle: settings.ai.replyStyle }, digest)`；`chat()` 把 `intent/replyStyle` 透传进 `callOpenAI → buildRequestBody`，最终进 `smartSystemPromptFor`。
4. 意图识别失败/缺省 → 回落 `knowledge`，不影响任何既有 chat 行为。

> U12（P2，意图标签）：`chat.js` 从 `chatSend` 的返回 `turn.intent` 读取并渲染标签，**不改 `setPetName` 纯渲染契约**；加开关存 `settings.general.showIntentTag`。P2 不阻塞 P0。

#### A.5 降级链路话术同步优化（U03）

| 文件 | 改动 | 测试兼容 |
| --- | --- | --- |
| `main/rules.js` | `REPLY_POOL.fallback` 每条改为「结论/可行动建议」式短句（去掉「嗯嗯我听懂啦」类寒暄），`capability` 去掉「三件拿手好戏」套话；**池的键名、条数（fallback ≥8）、`buildReplyPool(name)` 语义、`{VALUE}` 模板全部不变** | `rules.test.js` 只断言「命中池 + fallback ≥8 + 可复现」，改文案不破坏；`pet-name.test.js:126–152` 断言池结构与注入语义不变 |
| `main/search.js:443 buildDigestReply` | 输出改为「一句话结论 + ≤3 条要点（去 `另外/还有/补充一点` 连接词，改 `①②③` 或换行短句）+ 来源行」；签名 `(text, digest)` 不变 | `search.test.js` 对 `buildDigestReply` 的既有断言需同步更新文案期望（仅文字，不删测试）；新增「含来源标识」断言（U03②） |
| `main/ai.js` | `temperature` 在 `buildRequestBody` 由 0.7 → 0.5；`REVISE/REQUIREMENT/DOC_QA` 三个专用 prompt **不动**（它们是文档/需求专用链路，与本次对话质量无关） | 键集合断言绿 |

#### A.6 测试改动清单（精确到文件/行，全部「同步更新」不删测试）

| 文件 | 行 | 改动 |
| --- | --- | --- |
| `test/pet-name.test.js` | 203 | `assert.equal(buildRequestBody(...).messages[0].content, personalized)` → 改为 `..., ai.smartSystemPromptFor('奶蛙'))` |
| `test/pet-name.test.js` | 204 | `..., ai.SYSTEM_PROMPT)` → 改为 `..., ai.smartSystemPromptFor())`；并在同 test 内新增 3 条断言：`smartSystemPromptFor('奶蛙')` 含 `结论先行` / `80 字` / `我不确定`，且不含旧文「可爱友好」 |
| `test/integration.test.js` | 85 / 86 / 147 | **不改**（键集合、2 条消息自然保持） |
| `test/search.test.js` | 135–147 | 仅 `buildDigestReply` 相关文字期望同步更新，`buildRequestBody` 断言（147）不改；新增来源断言 |
| `test/rules.test.js` | — | 不改（池结构断言仍成立） |
| `test/nlp.test.js` | 末尾新增 | `classifyResponseIntent` 四类各 ≥3 样例；`parse` 三键断言（74）不改 |

**风险与缓解**：
- 模型实际输出长度不可写死测试（依赖外部服务）→ 按 Q8 只断言「prompt 含约束关键词」，真实长度由 QA 冒烟人工抽检。
- 意图误判（如把闲聊判成联网）→ `needsWeb` 以既有 `LOCAL_ONLY_PATTERNS` 为准，闲聊本地短路先于分类；误判仅影响注入的一句策略，不影响找文件/联网链路正确性。
- `smartSystemPromptFor` 与旧 `systemPromptFor` 并存造成困惑 → 模块顶部加注释：`SYSTEM_PROMPT/systemPromptFor = LEGACY COMPAT（测试与外部调用方），生产 chat 一律用 SMART_*`。

---

### 决策 B — 自定义角色改名 + 全链路自称跟随（不新增第三份名字状态）

#### B.1 候选对比（名字数据源如何拿到 UserRole.name）

| 方案 | 状态份数 | 渲染层是否需数据源 | 双端镜像一致性 | 结论 |
| --- | --- | --- | --- | --- |
| **B1 `petNameFor(appearance, rolesOrName?)` 加可选第二参；主进程 `app:getState` 下发 `currentPetName`，渲染层 panel.js 单一事实源读它；chat.js 保持纯渲染** | 1（panel 真相源） | 否（渲染层拿到的是字符串） | `pet-name.test.js` 继续把守，1 参调用仍回 Buddy | **选定** |
| B2 渲染层也读一份 userRoles 列表（新 IPC `role:listForPetName`） | 2 | 是 | 双端都要解析，易漂移 | 否决：违反「不新增第三份名字状态」+ chat.js 纯渲染契约 |
| B3 把名字塞进 `appearance.name` 字段 | 2（appearance + 索引） | 否 | 出现双写 | 否决：名字两处存，改名要同步两处，正是 P2-1 漂移的复发 |
| B4 把 user 角色 id 加进 `SKIN_NAMES` 映射 | — | — | 破坏 `pet-name.test.js` 四名断言 | 否决 |

**拍板：B1。** 核心约定：

1. **`petNameFor` 签名扩展为可选第二参**（两端同步、逐字一致）：
   - 主进程 `main/constants.js`：`petNameFor(appearance, roles = null)` —— 当 `skin` 为 `user:<uuid>` 时，从 `roles`（`UserRole[]`）里按 id 找 `name`；找不到/非法 → `DEFAULT_PET_NAME`。
   - 渲染层 `renderer/shared/ui.js`：`petNameFor(appearance, roleName = '')` —— 当 `skin` 为 `user:<uuid>` 且 `roleName` 为合法非空字符串时返回它，否则 Buddy。渲染层**只接收已解析好的名字字符串，永不接触角色列表**。
   - **1 参调用行为完全不变**（`user:` → Buddy），因此 `pet-name.test.js:75–100` 与 `463–466` 原样全绿；新增 2 参断言验证改名。
2. **主进程是解析源头**：`app:getState` handler（`ipc.js:301`）在返回体加 `currentPetName: petNameFor(settings.appearance, rolesService(deps, store).list())`；`handleChat`（`ipc.js:201`）同样用 2 参解析 `petName` 给 AI prompt 与 rules；`doc:pick` 对话框标题（`ipc.js:615`）亦用 2 参。三处同源，绝不各写一套。
3. **渲染层单一事实源不变**：`panel.js` 的 `nameReady`（`:31`）优先读 `result.data.currentPetName`（若有），`applyPetName(appearance, resolvedName?)` 用 `resolvedName ?? petNameFor(appearance)`；`setView` 后仍强制 `views.chat.setPetName(currentPetName)`。`chat.js` 零改动（仍只收字符串）。
4. **宠物窗气泡**：`pet.js:313` 的 `currentPetName = petNameFor(appearance)` 改为 `= config.petName || petNameFor(appearance)`；欢迎气泡原地改写（`:315–319`）沿用现有逻辑，历史气泡不回溯（裁决 4）。

#### B.2 rename 接口设计（IPC 三处同步）

`role:rename` 为**新请求通道**（非推送），IPC 铁律四处同步：

| 层 | 文件 | 改动 |
| --- | --- | --- |
| 常量枚举 | `main/constants.js:9` `IPC` | + `ROLE_RENAME: 'role:rename'`（放在 ROLE_REMOVE 后）；`ERROR_CODES` 复用 `E_ROLE_INVALID` / `E_ROLE_NOT_FOUND`，不新增错误码 |
| 预加载白名单 | `preload/preload.js` | 内联 IPC 表 + `ROLE_RENAME`；`buddyAPI` + `roleRename: (id, name) => invoke(IPC.ROLE_RENAME, { id, name })` |
| IPC handler | `main/ipc.js:401` 后 | `handle(IPC.ROLE_RENAME, (payload) => {...})` |
| 测试同步 | `test/integration.test.js:241` | 白名单方法数组 + `'roleRename'`；`preload-channels.test.js` 自动通过（三处一致） |

**入参 / 返回**：
```ts
interface RoleRenamePayload { id: string; name: string; }
// 返回 ApiResult<UserRole>；失败 E_ROLE_INVALID（id/name 非法）/ E_ROLE_NOT_FOUND（角色不存在）
```

**校验（`user-roles.js` 新增 `rename(id, name)`，复用现有防护模式）**：
- `id` 必须过 `UUID_RE`；用 `resolvePath(id)` 的路径穿越守卫（`(target !== dir && !target.startsWith(dir + sep)) → E_ROLE_INVALID`）。
- `name`：`typeof === 'string'` → `trim()` → 空串 **回落原名**（不报错，PRD「非法字符回落原名」）；长度 `> 40` 截断到 40（`MAX_NAME_LENGTH`，与 add/normalizeRole 一致）。
- 非法字符：`/[\\/:*?"<>|\r\n\x00-\x1f]/` 命中 → 回落原名（阻断路径注入与 HTML 注入；渲染层另有 `escapeHtml` 双保险）。
- 原型污染：查角色用 `index.roles.find(r => r.id === id)`（数组查找，非对象键），写回走 `writeIndex()` 的 `normalizeRole` + tmp/rename 原子写。
- 不存在返回 `null` → handler 抛 `E_ROLE_NOT_FOUND`。
- **零网络**：`user-roles.js` 无 `fetch`/`XMLHttpRequest`（`integration.test.js` 源码断言可复用）。

#### B.3 改名广播与双窗同步（拍板：复用 `APPEARANCE_CHANGED`）

| 方案 | 新通道 | 双窗同步 | 测试改动 | 结论 |
| --- | --- | --- | --- | --- |
| **B1 复用 `APPEARANCE_CHANGED`，负载 `{...appearance, petName}`** | 0 | `windows.js:375` 已双窗，零改 | 集成测试无需改排除数组 | **选定** |
| B2 新增 `ROLE_RENAMED` 推送通道 | +1 | 需改 `windows.js` 路由 + integration 排除数组 + preload 白名单方法 | 多处 | 否决：无新增语义价值，徒增三处同步面 |

**流程**：`role:rename` 成功后，若 `appearance.skin === user:<id>`（改的正是当前角色），主进程 `emit(IPC.APPEARANCE_CHANGED, { ...appearance, petName: 新名 })`；`windows.js` 双窗推送。
- `panel.js` 的 `onAppearanceChanged(payload)` → `applyPetName(payload, payload.petName)` → 标题/欢迎语/拖放提示同源刷新。
- `pet.js` 的 `onAppearanceChanged(payload)` → `applyAppearance(payload)` → 当前气泡原地改自称。
- 若改的是**非当前角色**：只写索引、不广播（列表 UI 本地刷新），避免无意义重绘。
- 面板关闭期间错过的改名 → 重开时 `nameReady` 读 `app:getState` 的 `currentPetName`（最新值）补齐，与 P2-1 时序设计一致。

#### B.4 名字作用域 6 处跟随核对（PRD 4.2 全量清单）

| # | 位置 | 跟随机制 |
| --- | --- | --- |
| 1 | 桌宠气泡台词 | `pet.js currentPetName` 来自 `payload.petName` / `getState.currentPetName` → `rules.reply(name)` |
| 2 | 面板标题「和 X 聊天」 | `panel.js titleFor()` → `chatTitle(currentPetName)` |
| 3 | 面板欢迎语「嗨！我是 X」 | `chat.js setPetName(name)` 纯渲染（panel 下发） |
| 4 | 拖放提示「交给 X」 | 同上 |
| 5 | AI system prompt `{NAME}` | `handleChat` 2 参解析 → `smartSystemPromptFor(petName)` |
| 6 | rules 降级台词 | `rules.reply(text, now, petName)` → `buildReplyPool(name)` |
| — | 历史气泡 | **不回溯**（裁决 4） |

---

### 决策 C — 3D 原创机甲形象 + 多款式选择

#### C.1 IP 红线（最高优先，硬约束）

- Transformers / 变形金刚 是 Hasbro 注册商标与受保护 IP。**禁止**复刻官方角色造型、名称、标志、标志性配色组合。
- 方案定位「**原创机甲/机器人风格**」。款式命名用「风格·代号」：`先锋 / 突击 / 幻影 / 原型机`，**不得**出现 `变形金刚 / Transformers / Optimus / 大黄蜂 / Hasbro` 等词。
- UI 与 README 必须出现「**原创形象，非官方授权角色**」；新增源码断言扫描 `buddy3d.js`/`settings.js`/`README.md` 不含 IP 词（U06④）。

#### C.2 机甲建模方案（程序化几何，零新增资源文件）

`createBuddy3D(canvas, opts)` 内部用 Three.js r160 内置基础几何体拼装，**保留** `mesh()` 注册机制（`geometries[]`/`materials[]`）使 `dispose()` 无需改动即可释放。

| 部件 | 几何体组合 | 关节/枢轴 |
| --- | --- | --- |
| 躯干 | `BoxGeometry(1.3,1.25,0.85)` + 胸甲 `BoxGeometry(1.0,0.7,0.12)`（薄片前置） | 根节点 group（整体呼吸/倾斜） |
| 头部 | `BoxGeometry(0.9,0.7,0.75)` + 面罩 `BoxGeometry(0.72,0.26,0.08)` | `headPivot` Group（`headStyle` 变体） |
| 光学眼 | 2 × `BoxGeometry(0.18,0.08,0.05)`，`emissive=coreColor`，`emissiveIntensity` 随表情脉冲 | 挂 headPivot |
| 肩甲 | 2 × `BoxGeometry(0.5,0.42,0.62)`；`shoulderStyle=blade` 时叠 `CylinderGeometry` 斜切刃 | `shoulderPivotL/R` Group（待机摆动） |
| 手臂 | 2 × `CapsuleGeometry(0.13,0.5,...)` + 前臂 `BoxGeometry` | 挂 shoulderPivot |
| 腿 | 2 × `BoxGeometry(0.34,0.62,0.4)` + `CylinderGeometry` 膝关节 | `hipPivotL/R` Group |
| 能量核心 | `TorusGeometry(0.3,0.08,...)` + 中心 `SphereGeometry`，`emissive=glowColor` | 躯干前，持续自转 |
|  antenna 变体 | `headStyle='antenna'` 时 2 × `CylinderGeometry` 细杆 + 端球 `SphereGeometry` | 挂 headPivot |

- **待机动画**（`renderFrame` 改写）：躯干 `sin(now/620)*0.02` 呼吸 + 肩甲轻微摆动 + 核心自转 + 光学眼 `emissiveIntensity` 脉冲。
- **表情动画兼容**：`playEmote('thinking'|'happy'|'surprised'|'idle')` 签名与时长参数不变，`renderFrame` 把表情映射到「头部俯仰 / 肩甲抖动 / 整体缩放 + 光学眼亮度」，替代旧的纯缩放逻辑；`pet.js` 的 5 处 `buddy3d?.playEmote?.()` / `rotateBy?.()` 调用**零改动**。
- `loadGLB(url)` 扩展位**原样保留**：外部模型加载成功时隐藏程序化部件，失败恢复——机甲作为回退底图始终可用。
- **经典款**：`MECH_PRESETS['classic-purple']` 的 `shape: 'orb'` 分支保留旧紫色球 + 天线 + 能量环造型（`createBuddy3D` 内抽成 `buildOrb()` 私有函数），老用户零感知。
- **2D 懒加载纪律**：`buddy3d.js` 仍只在 `pet.js:178` 的 `ensure3D()` 动态 import；2D 启动路径零 3D 请求（`pet-name.test.js` `/buddy3d/` 禁用断言不回退）。

#### C.3 四款款式定义（`MECH_PRESETS`）

**拍板：配色 + 造型两级变体**（PRD 裁决 5）。`renderer/pet/buddy3d.js` 导出冻结常量：

```ts
type MechStyleId = 'vanguard-blue' | 'strike-red' | 'phantom-black' | 'classic-purple';
interface MechPreset {
  id: MechStyleId;
  label: string;          // "机甲蓝·先锋" 等，不含 IP 词
  bodyColor: number; bellyColor: number; limbColor: number;
  coreColor: number;  glowColor: number;  visorColor: number;
  headStyle: 'antenna' | 'visor' | 'orb';
  shoulderStyle: 'plate' | 'blade' | 'cloak' | 'none';
  shape: 'mech' | 'orb';
}
const MECH_PRESETS: Readonly<Record<MechStyleId, MechPreset>>; // Object.freeze
const DEFAULT_STYLE3D: MechStyleId = 'vanguard-blue';
```

| id | 名称 | 配色 | 造型变体 |
| --- | --- | --- | --- |
| `vanguard-blue` | 机甲蓝·先锋（**新默认**） | 蓝白 + 青色发光核心 | antenna + plate 肩甲，mech |
| `strike-red` | 烈焰红·突击 | 红金 + 橙核心 | visor 面罩 + blade 刃肩，mech |
| `phantom-black` | 潜行黑·幻影 | 哑黑 + 绿核心 | visor + cloak 披肩，mech |
| `classic-purple` | 经典·原型机 | 旧紫配色 | orb（旧造型保留，老用户零感知） |

- `createBuddy3D(canvas, { style3d })`：查 `MECH_PRESETS[style3d]`，非法值回落 `DEFAULT_STYLE3D`（U07⑤）。
- **主进程校验用镜像**：`main/constants.js` 新增冻结 `STYLE3D_IDS = Object.freeze(['vanguard-blue','strike-red','phantom-black','classic-purple'])`；`buddy3d.js` 的 `MECH_PRESETS` 键集合与之由新增单测静态比对（类 `petNameFor` 双端把守思路），防漂移。

#### C.4 style3d 字段全链路（拍板：新增 `appearance.style3d`，不复用 `model`）

Q4 建议采纳：`appearance.model` 继续保留给 GLB 自定义路径，`style3d` 语义清晰、向后兼容好补默认。

| 改动点 | 文件 | 说明 |
| --- | --- | --- |
| 默认值 | `main/constants.js:202 createDefaultSettings()` | `appearance` 增 `style3d: 'vanguard-blue'` |
| 读取归一化 | `main/store.js:204 getSettings()` | `style3d: STYLE3D_IDS.includes(appearance.style3d) ? appearance.style3d : DEFAULT_STYLE3D`（旧配置缺字段自动补默认） |
| 写入归一化 | `main/store.js:264 setSettings()` | 合并字段列表 `['type','skin','model']` → `+ 'style3d'`，非法值回落当前值 |
| IPC 校验 | `main/ipc.js:340 appearance:set`、`:482 settings:set.appearance`、`:495 model` 旁 | 增 `style3d` 校验 `typeof === 'string' && STYLE3D_IDS.includes(...)`，非法抛 `E_APPEARANCE_INVALID` |
| 广播 | `main/ipc.js:358/535 emit(APPEARANCE_CHANGED)` | 负载 appearance 自带 `style3d`，双窗自动同步 |
| 设置面板 | `renderer/panel/settings.js`、`panel.html` | 「形象」分区 type=3d 时新增 4 张 `.style3d-card[data-style3d]`；点击 → `setAppearance({type:'3d', skin:当前, style3d:id, model:当前})`；高亮跟随 `renderAppearance` |
| 宠物窗应用 | `renderer/pet/pet.js:301 applyAppearance` | 检测 `style3d` 变化 → 重建 3D（见 C.5） |
| 文案 | `renderer/shared/ui.js STRINGS` | + `SET_STYLE3D`、`MECH_ORIGINAL_NOTICE:'3D 机甲形象为原创设计，非官方授权角色'` 等（旧键不改不删） |
| 校验测试 | `test/store.test.js`、`test/mech3d.test.js`（新） | 旧配置补默认、非法回落、`MECH_PRESETS` ≥4 且键集合 = `STYLE3D_IDS`、无 IP 词 |

> `pet-name.test.js:66–72` 断言面板恰好 4 张 `data-skin` 卡片——款式卡用 `data-style3d` 属性，**不影响**该断言。

#### C.5 切款式的正确做法：dispose + 重建（不热更新 opts）

**拍板：重建。** 理由：造型变体改变几何拓扑（antenna vs visor、plate vs blade），材质颜色在创建时烘焙进 `MeshStandardMaterial`，热更新 opts 无法可靠替换几何体且易泄漏。

```
applyAppearance(config):
  if (type === '2d') { 现有 dispose + 回退逻辑不变 }
  else if (type === '3d'):
     若 buddy3d 已存在 且 (config.style3d !== 当前 style3d):
        buddy3d.dispose(); buddy3d = null; ensurePromise = null;   // 释放几何/材质/renderer/动画帧
     再 ensure3D() → createBuddy3D(canvas3d, { style3d: config.style3d })
```

- `pet.js` 增模块级 `let currentStyle3d = null` 记录当前款式；仅款式变化才重建，**同款重复 setAppearance 不重建**（避免闪烁）。
- 重建期间 `loading3d` 占位复用；`dispose()` 已是幂等 + 完整释放（`buddy3d.js:284`），无泄漏。
- `ensurePromise` 并发保护沿用现有逻辑（`:172`）。
- **风险**：快速连点款式卡导致竞态 → 用 `ensurePromise` 串行化 + 每次重建前判 `disposed`；QA 冒烟快速切换 4 款验证无黑屏/无内存增长。

---

## 3. 文件清单（相对项目根目录）

图例：**【新】** 新增 · **【改】** 修改 · **【不变】** 明确不动

### 3.1 主进程

| 路径 | 状态 | 变更点 |
| --- | --- | --- |
| `main/ai.js` | 【改】 | +`SMART_SYSTEM_PROMPT_TEMPLATE`/`smartSystemPromptFor()`；`buildRequestBody` 改用 smart prompt、temperature 0.7→0.5；`SYSTEM_PROMPT`/`systemPromptFor` 旧值不动；导出新函数 |
| `main/nlp.js` | 【改】 | +`classifyResponseIntent(text, opts)` 与 `ResponseIntent` 常量；`parse()`/`detectIntent()` 等**一字不改** |
| `main/rules.js` | 【改】 | `fallback`/`capability` 池文案去套话、改结论式（池键/条数/模板不变） |
| `main/search.js` | 【改】 | `buildDigestReply()` 改「结论+≤3要点+来源」结构；`needsWebSearch`/`LOCAL_ONLY_PATTERNS`/`searchWeb` 链**不动** |
| `main/constants.js` | 【改】 | `IPC` +`ROLE_RENAME`；`STYLE3D_IDS`/`DEFAULT_STYLE3D`；`createDefaultSettings().appearance.style3d`；`petNameFor(appearance, roles=null)` 加可选第二参；旧常量值不动 |
| `main/user-roles.js` | 【改】 | +`rename(id, name)`（UUID/长度/非法字符/路径穿越/原型防护，原子写） |
| `main/store.js` | 【改】 | `getSettings()`/`setSettings()` 的 `appearance` 增 `style3d` 归一化（缺字段补默认） |
| `main/ipc.js` | 【改】 | +`role:rename` handler；`app:getState`/`handleChat`/`doc:pick` 用 2 参 `petNameFor` 并下发 `currentPetName`；`handleChat` 计算 `intent`/`replyStyle` 透传 AI；`appearance:set`/`settings:set.appearance` 增 `style3d` 校验；改名条件广播 `APPEARANCE_CHANGED{payload.petName}` |
| `main/windows.js` | 【不变】 | `APPEARANCE_CHANGED` 已双窗推送，无需改 |
| `main/index.js`、`theme-service.js`、`files.js`、`todo.js`、`documents.js`、`notify.js`、`tray.js` | 【不变】 | — |

### 3.2 预加载 / 渲染进程

| 路径 | 状态 | 变更点 |
| --- | --- | --- |
| `preload/preload.js` | 【改】 | 内联 IPC 表 +`ROLE_RENAME`；`buddyAPI` +`roleRename(id,name)` |
| `renderer/shared/ui.js` | 【改】 | `petNameFor(appearance, roleName='')` 加可选第二参（与 main 镜像对称）；`STRINGS` +角色列表/改名/款式/原创声明文案（旧键不改不删） |
| `renderer/panel/panel.js` | 【改】 | `nameReady` 优先读 `currentPetName`；`applyPetName(appearance, resolvedName?)`；其余单一事实源时序不动 |
| `renderer/panel/chat.js` | 【不变/极小】 | `setPetName` 纯渲染契约不变；U12（P2）可选读 `turn.intent` 显标签 |
| `renderer/panel/settings.js` | 【改】 | 「我的角色」补列表（缩略图+名字+改名+删除）+改名弹层+切换应用；「形象」补 3D 款式 4 卡；U09 回答风格开关；P1 批量删除 |
| `renderer/panel/panel.html` | 【改】 | 角色列表 DOM + 改名弹层 + 款式卡容器 + 原创声明；**不得新增 `data-skin` 卡片** |
| `renderer/panel/panel.css` | 【改·极小】 | 角色列表/改名弹层/款式卡样式（沿用现有主题变量） |
| `renderer/pet/pet.js` | 【改】 | `applyAppearance` 记 `currentStyle3d`、款式变化则 dispose+重建并传 `{style3d}`；`currentPetName` 读 `config.petName`；其余 3D 调用点不动 |
| `renderer/pet/buddy3d.js` | 【改】 | +`MECH_PRESETS`/`DEFAULT_STYLE3D`/`buildMech()` 分件枢轴/待机与表情动画改写/经典 orb 分支；`dispose`/`loadGLB`/接口签名不变 |
| `renderer/shared/notices.js` | 【不变/极小】 | 可选补原创机甲声明常量 |

### 3.3 配置 / 测试 / 分发 / 文档

| 路径 | 状态 | 变更点 |
| --- | --- | --- |
| `test/pet-name.test.js` | 【改】 | 203/204 行改用 `smartSystemPromptFor`；新增 smart prompt 关键词断言；新增 `petNameFor` 2 参改名断言（main+renderer）；旧映射/时序断言全保留 |
| `test/nlp.test.js` | 【改】 | +`classifyResponseIntent` 四类各 ≥3 样例；`parse` 三键断言不动 |
| `test/integration.test.js` | 【改·最小】 | `:241` 白名单方法数组 +`'roleRename'`；`:85/:147` 断言逻辑不动；可选加「新模块无 fetch」断言 |
| `test/preload-channels.test.js` | 【不变】 | 三处同步后自动通过 |
| `test/search.test.js` | 【改】 | `buildDigestReply` 文案期望同步 + 来源断言；`:147` 不动 |
| `test/rules.test.js` | 【不变】 | 池结构断言仍成立 |
| `test/user-roles.test.js` | 【改】 | +`rename` 成功/空名回落/超长截断/非法字符/不存在/路径穿越断言 |
| `test/store.test.js` | 【改·最小】 | +`style3d` 缺省补默认、非法回落断言 |
| `test/mech3d.test.js` | 【新】 | `MECH_PRESETS` ≥4 且键=`STYLE3D_IDS`、非法 style3d 回落、无 IP 词、`createBuddy3D` 接口形状（Three.js 桩） |
| `docs/upgrade-class-diagram.mermaid`、`docs/upgrade-sequence-diagram.mermaid` | 【新】 | 本文档图表副产物（不覆盖历史图） |
| `README.md` | 【改】 | +原创机甲声明「非官方授权角色」+ 原创命名说明；旧许可/奶蛙声明不动 |
| `package.json`、`scripts/package-zip.py`、`THIRD_PARTY_NOTICES.txt` | 【改/校验】 | 打包任务校验署名随包（见 T05） |

---

## 4. 数据结构与接口

### 4.1 新增/扩展类型（TS 风格，实现用 JSDoc 等价表达）

```ts
// —— AI 意图与回答风格 ——
type ResponseIntent = 'chitchat' | 'knowledge' | 'task' | 'web';
type ReplyStyle = 'concise' | 'detailed';        // U09，默认 concise

interface SmartPromptOpts {
  intent?: ResponseIntent;                        // 缺省 knowledge
  replyStyle?: ReplyStyle;                        // 缺省 concise
}

// —— 自定义角色改名 ——
interface RoleRenamePayload { id: string; name: string; }
// UserRole 结构不变：{ id, name, createdAt, bytes, source, previousSkin }

// —— 3D 款式 ——
type MechStyleId = 'vanguard-blue' | 'strike-red' | 'phantom-black' | 'classic-purple';
interface MechPreset {
  id: MechStyleId; label: string;
  bodyColor: number; bellyColor: number; limbColor: number;
  coreColor: number; glowColor: number; visorColor: number;
  headStyle: 'antenna' | 'visor' | 'orb';
  shoulderStyle: 'plate' | 'blade' | 'cloak' | 'none';
  shape: 'mech' | 'orb';
}

// —— Settings 扩展（旧字段原样保留）——
interface AppearanceConfig {
  type: '2d' | '3d';
  skin: SkinId | `user:${string}`;
  model: string;                                  // GLB 自定义路径，保留
  style3d: MechStyleId;                           // 新增，旧配置缺字段补 'vanguard-blue'
}
interface AppStatePayload {
  hasKey: boolean; model: string;
  settings: object;                               // maskSettings()
  currentPetName: string;                         // 新增：主进程解析好的当前自称
  indexStatus: object;
}
```

### 4.2 新增 IPC 通道清单（36 旧请求/推送 + 1 新请求）

| 通道 | 方向 | 参数 | 返回 data | 说明 |
| --- | --- | --- | --- | --- |
| `role:rename` | 渲染→主 | `RoleRenamePayload` | `UserRole` | 校验 id/name → 改 `index.json` 的 `name` → 若当前角色则 emit `APPEARANCE_CHANGED{payload.petName}`；零网络 |
| `app:getState`（扩展） | 渲染→主 | — | `AppStatePayload` | 返回体新增 `currentPetName` |
| `APPEARANCE_CHANGED`（扩展负载） | 主→双窗 | `AppearanceConfig & {petName?: string}` | — | 负载新增可选 `petName`，改名时携带；旧换肤不带该字段，行为不变 |

**不新增通道的部分**：回答风格、意图标签、款式选择全部走既有 `settings:set` / `appearance:set`（校验放宽到新字段），不新增通道。

### 4.3 `contextBridge` 新增白名单方法

```ts
interface BuddyAPI {
  // …旧方法全部保留…
  roleRename(id: string, name: string): Promise<ApiResult<UserRole>>;
}
```

### 4.4 类图

```mermaid
classDiagram
    class AIConfig {
      +baseUrl: string
      +apiKey: string
      +model: string
      +timeoutMs: number
      +replyStyle: ReplyStyle
    }
    class AppearanceConfig {
      +type: string
      +skin: string
      +model: string
      +style3d: MechStyleId
    }
    class Settings {
      +ai: AIConfig
      +appearance: AppearanceConfig
      +theme: object
    }
    class UserRole {
      +id: string
      +name: string
      +createdAt: number
      +bytes: number
      +source: string
      +previousSkin: string
    }
    class MechPreset {
      +id: MechStyleId
      +label: string
      +bodyColor: number
      +glowColor: number
      +headStyle: string
      +shoulderStyle: string
      +shape: string
    }
    class AIService {
      +SYSTEM_PROMPT: string
      +systemPromptFor(name): string
      +smartSystemPromptFor(name, opts): string
      +buildRequestBody(text, cfg): object
      +buildRequestBodyWithDigest(text, cfg, digest): object
    }
    class NlpService {
      +parse(text, now): ParsedQuery
      +classifyResponseIntent(text, opts): ResponseIntent
    }
    class UserRolesService {
      +add(dataUrl, opts): UserRole
      +rename(id, name): UserRole
      +list(): UserRole[]
      +remove(id): void
      +has(id): boolean
      -resolvePath(id): string
    }
    class Constants {
      +petNameFor(appearance, roles): string
      +STYLE3D_IDS: string[]
      +ROLE_RENAME: string
    }
    class IPCController {
      +registerAll(deps)
      +handleChat(text, deps)
      -validSkin(skin, roles): boolean
      -validStyle3d(value): boolean
    }
    class Buddy3D {
      +MECH_PRESETS: object
      +createBuddy3D(canvas, opts): object
      -buildMech(preset): void
      -buildOrb(preset): void
    }
    class PanelView {
      -currentPetName: string
      -nameReady: Promise
      +applyPetName(appearance, resolvedName)
      +setView(view)
    }
    class ChatView {
      +setPetName(name)
    }

    Settings *-- AIConfig
    Settings *-- AppearanceConfig
    AIService ..> NlpService : intent hint
    IPCController ..> Constants
    IPCController ..> AIService
    IPCController ..> UserRolesService
    IPCController ..> Buddy3D : style3d via appearance:set
    UserRolesService *-- UserRole
    Buddy3D *-- MechPreset
    PanelView ..> ChatView : setPetName(name)
    PanelView ..> Constants : getState.currentPetName
```

---

## 5. 程序调用流程（时序图）

### 5.1 AI 智能回答流程（判断力 + 意图分流 + 降级）

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as chat.js
    participant API as buddyAPI
    participant IPC as main/ipc.js
    participant NLP as nlp.js
    participant S as search.js
    participant AI as ai.js
    participant R as rules.js

    U->>C: 发送问题文本
    C->>API: chatSend(text)
    API->>IPC: invoke('chat:send', {text})
    IPC->>NLP: parse(text) → intent(keywords/timeRange)
    alt 文件意图 find/open
        IPC->>IPC: files.search(parsed) → kind:'files'（本地短路，绝不联网/不进 AI）
    else 普通问答
        IPC->>NLP: classifyResponseIntent(text, {needsWeb})
        NLP-->>IPC: intent ∈ {chitchat,knowledge,task,web}
        IPC->>S: needsWebSearch(text)（已有）
        opt needsWeb && search.enabled
            IPC->>S: searchWeb(text) → digest
        end
        IPC->>IPC: petName = petNameFor(appearance, roles)（2 参）
        alt digest && hasKey
            IPC->>AI: chat(text, {ai, petName, intent, replyStyle}, digest)
            AI->>AI: buildRequestBodyWithDigest → smartSystemPromptFor(petName,{intent,replyStyle})
            Note over AI: keys 固定 4 个；无 digest 时 messages=2；有 digest 时=3
            AI-->>IPC: turn{reply,usedAI,digest}
        else 降级
            IPC->>R: rules.reply(text, now, petName)（结论式话术）
            IPC->>S: buildDigestReply(text, digest)（结论+要点+来源）
        end
    end
    IPC-->>C: ChatTurn（含 intent 供 U12 标签）
    C->>U: 首句即答案的气泡
```

### 5.2 改名全链路广播

```mermaid
sequenceDiagram
    participant U as 用户
    participant Set as settings.js
    participant API as buddyAPI
    participant IPC as main/ipc.js
    participant R as user-roles.js
    participant St as store.js
    participant WM as windows.js
    participant P as panel.js
    participant Pet as pet.js

    U->>Set: 改名弹层输入新名 → 保存
    Set->>API: roleRename(id, name)
    API->>IPC: invoke('role:rename', {id,name})
    IPC->>IPC: 校验 UUID_RE / name(trim,≤40,非法回落)
    IPC->>R: rename(id, name)
    R->>R: readIndex → find(id) → 改 name → writeIndex(tmp+rename)
    R-->>IPC: UserRole(新名)
    alt 改的是当前角色 (skin === user:id)
        IPC->>St: getSettings().appearance
        IPC->>IPC: petName = petNameFor(appearance, roles) = 新名
        IPC->>WM: emit('appearance:changed', {...appearance, petName})
        WM->>P: sendToPanel → applyPetName(payload, payload.petName)
        P->>P: 标题/欢迎语/拖放提示同源刷新
        WM->>Pet: sendToPet → applyAppearance → 当前气泡原地改自称
    else 非当前角色
        IPC-->>Set: ApiResult~UserRole~（列表本地刷新，不广播）
    end
    Note over P,Pet: 历史气泡不回溯；面板关闭期间改名由重开 nameReady 读 getState.currentPetName 补齐
```

### 5.3 3D 切款式流程（dispose + 重建）

```mermaid
sequenceDiagram
    participant U as 用户
    participant Set as settings.js
    participant API as buddyAPI
    participant IPC as main/ipc.js
    participant St as store.js
    participant WM as windows.js
    participant Pet as pet.js
    participant B3 as buddy3d.js

    U->>Set: 点击款式卡(data-style3d=strike-red)
    Set->>API: setAppearance({type:'3d', skin, style3d, model})
    API->>IPC: invoke('appearance:set', config)
    IPC->>IPC: validSkin + validStyle3d(STYLE3D_IDS.includes)
    IPC->>St: setSettings({appearance}) → 落盘 style3d
    IPC->>WM: emit('appearance:changed', appearance)
    WM->>Pet: sendToPet → applyAppearance(config)
    Pet->>Pet: currentStyle3d 对比
    alt 款式变化 且 3D 已存在
        Pet->>B3: buddy3d.dispose()（释放几何/材质/renderer/帧）
        Pet->>Pet: buddy3d=null; ensurePromise=null
    end
    Pet->>B3: ensure3D() → createBuddy3D(canvas, {style3d})
    B3->>B3: preset=MECH_PRESETS[style3d] → buildMech(preset)
    B3->>B3: renderFrame: 待机呼吸 + 核心自转 + 光学眼脉冲
    B3-->>Pet: {rotateBy,playEmote,dispose,loadGLB,setSize}
    WM->>Set: sendToPanel → 高亮新款式卡 + 原创声明
    Note over Pet: 2D 路径零 3D import；同款重复 setAppearance 不重建
```

---

## 6. 待明确事项与假设

| # | 事项 | 本设计采用值 / 依据 |
| --- | --- | --- |
| 1 | Q1 回答风格开关 | 提供（U09，P1），默认简洁；实现为 `replyStyle` prompt 变量，不改请求体结构 |
| 2 | Q2 款式数量与命名 | P0 交付 4 款（先锋/突击/幻影/原型机），无 IP 词；最终命名按本设计 `MECH_PRESETS` |
| 3 | Q3 改名回溯 | 不回溯，仅新会话/新气泡生效（裁决 4） |
| 4 | Q4 持久化字段 | 新增 `appearance.style3d`，`model` 保留给 GLB |
| 5 | Q5 角色上限 | 20 个，超限中文提示先删再加 |
| 6 | Q6 意图分类位置 | 扩展 `nlp.js` 新增独立导出 `classifyResponseIntent`，**不扩展 `parse()`**（三键硬断言） |
| 7 | Q7 prompt 断言兼容 | 保留 `SYSTEM_PROMPT` 旧值作兼容导出；仅更新 `pet-name.test.js:203/204` 两行 + 新增关键词断言，不删测试 |
| 8 | Q8 长度量化验收 | prompt 关键词断言 + QA 冒烟抽检，不写死模型输出长度 |
| 9 | Q9 多轮上下文 | 不做，单轮 + 意图分流 + 摘要注入 |
| 10 | system prompt 兜底名 | `{NAME}` 空/非法回落 `DEFAULT_PET_NAME='Buddy'`，语义不变 |
| 11 | 改名广播通道 | 复用 `APPEARANCE_CHANGED`（负载加 `petName`），不新增推送通道 |
| 12 | name 第二参形态 | main 端收 `UserRole[]`、renderer 端收 `string`；1 参调用行为不变（user: → Buddy），双端镜像由 `pet-name.test.js` 把守 |
| 13 | 切款式重建时机 | 仅 `style3d` 变化才 dispose+重建，同款重复设置不重建；`ensurePromise` 串行化防竞态 |
| 14 | 机甲资源 | 零新增资源文件，全用 Three.js r160 内置几何体；经典款保留旧 orb 造型分支 |
| 15 | 打包 | 沿用决策 D 安全路径，功能全绿后执行，产物含署名许可 |

---

# 第二部分 · 任务分解

## 7. 依赖包清单

**生产依赖（`dependencies`）**：完全不变 —— `electron@20.16.0`、`three@0.160.1`。机甲全部用 Three.js r160 内置几何体（`BoxGeometry`/`CylinderGeometry`/`CapsuleGeometry`/`SphereGeometry`/`TorusGeometry`/`Group`/`MeshStandardMaterial`），**零新增资产、零新增包**。

**开发依赖（`devDependencies`）**：`electron-builder@^25.1.8` 保持现状；离线安装锁 **25.1.8**；测试仍用 `node:test` + `node:assert/strict`，**零新增测试依赖**。

**`scripts`**：`start`/`test`/`dist`/`dist:zip` 全部保留，不新增。

> 为何零新增：PRD 裁决隐私红线 + 离线约束；任何新库都会破坏零依赖与打包可复现性。

---

## 8. 有序任务列表（T01–T05）

> 粒度为「一组相关文件」。T01 为共享契约基础先行；T02/T03/T04 在 T01 后可并行；T05 收口打包与合规、须等功能完成。**每个任务收尾 `npm test` 必须全绿（原 158 项 + 本任务新增项）。**

### T01 — 共享契约与基础设施 【P0｜依赖：无】

**涉及文件**：`main/constants.js`、`main/store.js`、`main/ipc.js`（通道/校验骨架）、`preload/preload.js`、`test/integration.test.js`、`test/preload-channels.test.js`

**要点**：
- `constants.js`：`IPC` +`ROLE_RENAME`；`STYLE3D_IDS`/`DEFAULT_STYLE3D`；`createDefaultSettings().appearance.style3d`；`petNameFor(appearance, roles=null)` 加可选第二参（1 参行为不变）；旧常量值一个不改。
- `store.js`：`appearance.style3d` 读取/写入归一化（缺字段补默认、非法回落）。
- `ipc.js`：`appearance:set`/`settings:set.appearance` 增 `style3d` 校验；`app:getState` 返回体预留 `currentPetName` 字段（T03 填值）。
- `preload.js`：内联 IPC 表 +`ROLE_RENAME`；`buddyAPI` +`roleRename`；保证每个键被 `invoke/on` 使用。
- `integration.test.js:241`：白名单方法数组 +`'roleRename'`；`preload-channels.test.js` 自动通过。

**验收**：`npm test` 原 158 项全绿；`window.buddyAPI.roleRename` 存在且冻结；旧配置加载后 `appearance.style3d === 'vanguard-blue'`；非法 `style3d` 被 `E_APPEARANCE_INVALID` 拒绝；`petNameFor` 1 参调用行为不变。

---

### T02 — AI 判断力、意图分流与降级话术 【P0｜依赖：T01】

**涉及文件**：`main/ai.js`、`main/nlp.js`、`main/rules.js`、`main/search.js`、`main/ipc.js`（handleChat 接线）、`test/pet-name.test.js`、`test/nlp.test.js`、`test/search.test.js`

**要点**：
- 按决策 A1 实现双常量 + `smartSystemPromptFor()`，`buildRequestBody` 取新函数、temperature 0.5；`SYSTEM_PROMPT`/`systemPromptFor` 旧值不动。
- `nlp.classifyResponseIntent()` 四类判据 + 策略句注入 system 消息（不追加 message）。
- `handleChat` 非文件分支计算 `intent`/`replyStyle` 透传 AI；文件短路一行不改。
- `rules.reply()` 与 `search.buildDigestReply()` 文案优化（池结构/签名不变）。
- `test/pet-name.test.js:203/204` 同步更新 + 关键词断言；`test/nlp.test.js` 新增四类样例；`test/search.test.js` 摘要文案断言同步 + 来源断言。U09 风格开关、U12 意图标签（P2）随本任务收口。

**验收**：U01/U02/U03 全满足；`integration.test.js:85` 键集合、`search.test.js:147` 2 条消息、`pet-name.test.js:195` 旧原文、`nlp.test.js:74` 三键**四条硬断言全绿**；文件意图仍零联网；`smartSystemPromptFor` 含 `结论先行/80 字/我不确定`；意图四类单测通过；`npm test` 全绿。

---

### T03 — 自定义角色列表、改名与全链路自称 【P0｜依赖：T01】

**涉及文件**：`main/user-roles.js`、`main/ipc.js`、`main/constants.js`（petNameFor 2 参）、`preload/preload.js`（T01 已加通道，本任务接线）、`renderer/shared/ui.js`、`renderer/panel/panel.js`、`renderer/panel/settings.js`、`renderer/panel/panel.html`、`renderer/panel/panel.css`、`renderer/pet/pet.js`、`test/pet-name.test.js`、`test/user-roles.test.js`

**要点**：
- 按决策 B 实现 `rename(id,name)`（UUID/长度/非法字符/路径穿越/原型防护）、`role:rename` handler、条件广播 `APPEARANCE_CHANGED{payload.petName}`。
- `petNameFor` 双端加可选第二参；`app:getState`/`handleChat`/`doc:pick` 三处用 2 参解析；`panel.js nameReady` 读 `currentPetName`；`chat.js` 保持纯渲染。
- 设置面板「我的角色」补列表 + 改名弹层 + 切换应用（U04/U05）；P1 批量删除与大小/时间显示（U10）。
- 6 处名字作用域逐一核对；历史气泡不回溯；零网络。`test/pet-name.test.js` 新增 2 参改名断言（main+renderer），旧断言全保留。

**验收**：U04/U05（+U10）全满足——改名后 6 处自称恒等新名、无需重启；`petNameFor(user:)` 2 参解析新名、1 参仍 Buddy；改名零网络；非法名回落不崩；多角色共存/切换/删除回退不回退；`pet-name.test.js` 与全量 `npm test` 全绿。

---

### T04 — 3D 原创机甲与款式选择 【P0｜依赖：T01】

**涉及文件**：`renderer/pet/buddy3d.js`、`renderer/pet/pet.js`、`renderer/panel/settings.js`、`renderer/panel/panel.html`、`renderer/panel/panel.css`、`renderer/shared/ui.js`、`main/constants.js`（STYLE3D_IDS 已加）、`test/mech3d.test.js`（新）、`test/store.test.js`、`README.md`

**要点**：
- 按决策 C 实现 `MECH_PRESETS` 4 款 + `buildMech()` 分件枢轴 + 经典 orb 分支 + 待机/表情动画改写；`playEmote`/`rotateBy`/`dispose`/`loadGLB` 接口签名不变。
- `applyAppearance` 记 `currentStyle3d`，款式变化 dispose+重建，`ensurePromise` 串行化。
- 设置面板 3D 款式 4 卡（用 `data-style3d`，不碰 `data-skin`）+ 原创声明；U11（P2）可扩展至 6 款。
- IP 红线：代码/文案/README 无 IP 词，出现「原创形象，非官方授权角色」。`test/mech3d.test.js` 新单测。

**验收**：U06/U07（+U11）全满足——默认机甲造型、4 款可选、非法款式回落、旧配置补默认、切款式即时换装且重启生效、2D 零 3D 加载、接口不变、无 IP 词、快速切换无泄漏/黑屏；`npm test` 全绿。

---

### T05 — 重新打包 EXE + ZIP、合规署名与全量回归 【P0｜依赖：T02、T03、T04】

**涉及文件**：`package.json`、`scripts/package-zip.py`、`THIRD_PARTY_NOTICES.txt`、`README.md`、`renderer/shared/notices.js`（可选）、`docs/ARCHITECTURE-UPGRADE.md`（随实现校验）

**要点**：
- 按 ARCHITECTURE-CUSTOMIZE 决策 D 安全顺序：`npm test` 全绿 → 备份 `node_modules/electron`（含 `.electron-T1P2pqZg/dist` 恢复源）→ `npm install --offline --no-save electron-builder@25.1.8` → `npx electron-builder --win nsis --x64`。
- NSIS 工具链不可达/失败 → 恢复 Electron → `python scripts/package-zip.py` 绿色版兜底。
- `build.files`/`extraResources` include `THIRD_PARTY_NOTICES.txt`；包内保留奶蛙 PolyForm NC 与 MIT 声明；README 原创机甲声明可见。
- 全新目录安装/解压冒烟：启动 → 聊天（判断力回答）/待办/找文件/换肤/调色/上传角色/改名/3D 款式切换 全通过；无需 Node/Python。

**验收**：U08 全满足——产出新 `Setup.exe` 与 `-win32-x64.zip`；包内无 test/docs/.git、含署名许可；**打包后 `npm test` 仍全绿、`node_modules/electron` 完好、开发环境未被破坏**。

---

## 9. 任务依赖图

```mermaid
graph TD
    T01[T01 共享契约与基础设施] --> T02[T02 AI 判断力/意图/降级话术]
    T01 --> T03[T03 角色列表/改名/全链路自称]
    T01 --> T04[T04 3D 原创机甲/款式选择]
    T02 --> T05[T05 打包 EXE+ZIP/合规/全量回归]
    T03 --> T05
    T04 --> T05
```

> 说明：T02/T03/T04 在 T01 后互不依赖，可并行；T05 须等三项功能全落地并全绿后打包。**任何任务收尾 `npm test` 必须全绿**；不得为赶进度跳过四条硬断言校验。

---

## 10. 共享知识（跨文件约定，工程师必读）

1. **IPC 三处同步铁律**：新增通道必须同时出现在 `main/constants.js` 的 `IPC`、`preload/preload.js` 的内联表、`main/ipc.js` 的 handler，且每个键被 `invoke/on` 使用。本增量仅新增 1 个请求通道 `role:rename`（非推送，不需改 integration 排除数组）。渲染代码**禁止**出现通道字符串与 `ipcRenderer`。
2. **统一返回**：所有 `invoke` 经 `wrap()` 返回 `ApiResult<T>` = `{ok, data?, error?}`；错误码复用已登记项（`E_ROLE_INVALID`/`E_ROLE_NOT_FOUND`/`E_APPEARANCE_INVALID`），不新增未登记码。
3. **四条硬断言不可破**：`integration.test.js:85` 请求体 4 键、`search.test.js:147` 无 digest 2 消息、`pet-name.test.js:195` `SYSTEM_PROMPT` 旧原文、`nlp.test.js:74` `parse()` 三键。任何改动触及其一必须回退方案。
4. **名字单一事实源**：`panel.js` 是渲染层名字解析唯一入口；`chat.js` 不再自行 `getState→petNameFor`（保持纯渲染）；`petNameFor` 双端（main/constants.js 与 renderer/shared/ui.js）镜像对称、1 参行为不变，2 参新增能力由 `pet-name.test.js` 把守；原型键（`__proto__`/`constructor`）仍回 Buddy。
5. **名字解析三处同源**：主进程 `app:getState`/`handleChat`/`doc:pick` 一律用 2 参 `petNameFor`；渲染层只消费已解析字符串（`currentPetName` / `payload.petName`），绝不读角色列表。
6. **双 prompt 并存语义**：`SYSTEM_PROMPT`/`systemPromptFor` = LEGACY COMPAT（旧调用方与测试），生产对话一律走 `SMART_SYSTEM_PROMPT_TEMPLATE`/`smartSystemPromptFor`；新 prompt 保留 `{NAME}` 占位，`{STYLE_HINT}`/`{INTENT_HINT}` 由 `smartSystemPromptFor` 拼入同一条 system 消息。
7. **意图策略不追加消息**：四类意图的策略句是 system 消息**内容变量**，不是第 2 条 system 消息——这是同时满足「策略注入」与「无 digest messages=2」的关键。
8. **style3d 归一化**：`appearance.style3d` 取值必须 ∈ `STYLE3D_IDS`，缺字段/非法值回落 `vanguard-blue`；`model` 保留给 GLB；3D 款式与 `theme.colors` 互不影响（角色本体 vs UI 容器）；2D 模式下 `style3d` 被忽略。
9. **机甲常数与接口**：`MECH_PRESETS ≥ 4` 且与 `STYLE3D_IDS` 键集合一致；`createBuddy3D` 返回 `{rotateBy,playEmote,dispose,loadGLB,setSize}` 签名不变；切款式 dispose+重建、同款不重建、`ensurePromise` 串行化；所有几何体/材质经 `mesh()` 注册以便 `dispose()` 释放。
10. **IP 红线**：代码注释、款式命名、UI、README 不得出现 `变形金刚/Transformers/Hasbro/Optimus` 等 IP 词；必须出现「原创形象，非官方授权角色」；奶蛙 PolyForm NC 1.0.0 署名随包不变。
11. **隐私红线**：角色图片/改名元数据、3D 款式、AI/搜索密钥、文件索引全部留本机；`role:rename`/`user-roles.js` 零 `fetch`/`XMLHttpRequest`；文件名一律随机 UUID，绝不用用户原始文件名。
12. **零回退纪律**：`SKINS` 四套、`petNameFor` 既有分支、`rules.reply()` 池结构、`ai.buildRequestBody()` 键集合与 2 条 message、`ParsedQuery` 三字段、`doc:*/req:*` 全链路、find/open 本地零联网铁律——一字不改。
13. **打包环境安全**：任何 `npm install` 前先备份 `node_modules/electron`；`--offline` 强制缓存；`.electron-T1P2pqZg/dist` 是恢复源勿删；NSIS 不可达立即转 ZIP；打包后 `npm test` 必须仍全绿。

---

*文档结束。图表副产物见 `docs/upgrade-class-diagram.mermaid` 与 `docs/upgrade-sequence-diagram.mermaid`；历史文档 `docs/PRD-CUSTOMIZE.md`、`docs/ARCHITECTURE-CUSTOMIZE.md` 保持原样，其中 Q5 自称裁决以本增量裁决 2（改名跟随）为准。*
