# QA 复验报告 — 联机对战 Batch 0（第二轮 / 修复验证）

- **复验人**：严过关（Yan），QA 工程师
- **复验对象**：Batch 0 联机底座 + 工程师第一轮修复（6 项缺陷 + 4 项额外修复）
- **复验日期**：2026-12-05
- **项目根目录**：`C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/buddy-desktop-pet`
- **权威文档**：`docs/PVP-DESIGN.md`、`docs/PVP-PRD.md`
- **独立性声明**：全部结论来自 QA 自建探针复跑 + 新增探针 + 独立复跑既有测试/冒烟。**未修改任何项目源码与项目测试**；**未联系工程师**。

---

## 一、总结

| 项 | 结果 |
|---|---|
| QA 探针总断言 | **607 条，通过 607，失败 0** |
| 上轮 8 条失败断言 | **8 / 8 全部转为通过** |
| `npm test`（独立复跑） | **711 / 711 全绿，退出码 0**（与主理人复核一致） |
| `node scripts/pvp-smoke.js`（独立复跑） | **13 项断言全过，`SMOKE: PASS`，退出码 0**（与主理人复核一致） |
| 工程师 6 项缺陷修复 | **6 / 6 确认修好**（S-1 额外做了 25 类型全量 + 配额累积深度验证） |
| 工程师 4 项额外修复 | **4 / 4 确认修好且无副作用** |
| 新发现的源码缺陷 | **0 个** |
| 发现的测试代码问题 | **0 个**（但我自己更新了 6 条随修复失效的断言，见 4.2） |
| 环境问题 | **1 个**（`reg.exe` 沙箱拦截，已知限制，不计缺陷） |
| **智能路由判定** | **NoOne** |

**结论**：第一轮提出的 5 个源码缺陷 + 1 项待确认裁决**全部修复到位**，修复方式正确、无回退、无副作用，且工程师主动排查出的 4 个额外缺陷也一并修好。**Batch 0 联机底座通过 QA 验收，可进入 Batch 1。**

---

## 二、复验方法

### 2.1 探针复跑（未重写，仅按设计更新 6 条失效断言 + 新增 1 份探针）

| 探针 | 断言数（上轮 → 本轮） | 结果 |
|---|---|---|
| `qa-smoke/probe-protocol.js` | 149 → **152** | **152 / 152** |
| `qa-smoke/probe-credential.js` | 72 → 72 | **72 / 72** |
| `qa-smoke/probe-records.js` | 38 → **41** | **41 / 41** |
| `qa-smoke/probe-flags.js` | 78 → 78 | **78 / 78** |
| `qa-smoke/probe-static.js` | 73 → 73 | **73 / 73** |
| `qa-smoke/probe-dual.js` | 57 → 57 | **57 / 57**（上轮 4 条失败全部转通过） |
| `qa-smoke/probe-round2.js`（**新增**） | — → **134** | **134 / 134** |
| **合计** | 467 → **607** | **607 / 607** |

复跑方式：`node qa-smoke/probe-<name>.js`。

### 2.2 新增探针 G（`qa-smoke/probe-round2.js`）的 8 个分组

| 分组 | 覆盖内容 | 断言 | 结果 |
|---|---|---|---|
| **G1** | S-1 深度：握手前发送**全部 25 种类型（每种合法载荷）**、配额累积、try/catch 不吞错不记负、真实 ws 全量轰炸 | 18 | ✅ |
| **G2** | S-2 豁免边界（防滥用）：path 仅数字数组、嵌套敏感键仍拒、其它位置/类型 path 仍拒、24/25 点边界、recon.token 未破坏 | 41 | ✅ |
| **G3** | S-3 三入口（信封 `v` / `hello.d.proto` / `helloAck.d.proto`）+ 10 条配额规则未被破坏 | 21 | ✅ |
| **G4** | S-4 值层面护栏：12 个注入点 × 12 类危险值 + **防误伤**（6 地图 id / 12 机型 id / 中文昵称 / 含空格 err.message / 整数 entity.id） | 19 | ✅ |
| **G5** | S-5 id 稳定性：append == get() == 落盘 == 新实例复读；同 ts+game 不撞；脏 id 兜底 | 11 | ✅ |
| **G6** | 额外 4 项修复逐条验证 | 9 | ✅ |
| **G7** | 判负裁决：超长帧 / 全局限流 fatal → 本端判胜 | 4 | ✅ |
| **G8** | 无回退：dungeon.js/windows.js 字节级、game.js 未触碰、enabled=false 零 socket、无 lockfile、build.files 未改 | 11 | ✅ |

### 2.3 关键方法学

1. **S-1 用"合法载荷"避免假覆盖**：握手前发 25 种类型时，每种都构造**能通过信封层与载荷 schema** 的最小合法载荷（`undoReq{ply}` / `undoResp{accept,left}` / `score{score,wave,ticks,kills,alive}` / `dead{score,wave,ticks,kills}` 等），确保测到的是**路由分支**而非被协议层提前拦掉。探针内含断言"25 种类型全部准备了合法载荷"，防止假覆盖。
2. **PRE_ROOM_TYPES 的正确预期**：握手前 `helloAck`/`joinReject`/`err`/`ping`/`pong`/`leave` **本就是设计允许处理的消息**，它们改状态 / 建房间是设计行为。因此"不改状态 / 不建房间"只对**其余 19 种**断言，避免把正确行为判为缺陷。
3. **配额累积双路验证**：桩链路（确定性）+ 真实 ws（服务端延迟发帧消除竞态）。
4. **防误伤专项**：S-4 修好后最大的风险是"过度拒绝"，因此专门验证 6 张真实地图 id、12 个真实机型 id、中文昵称、含空格的 `err.message`、整数 `entity.id` 全部仍通过。
5. **字节级零改动**：仍用自实现 asar 解析器对 `dist-final`（联机前基线）比对。

---

## 三、上轮 8 条失败断言的新结论

| # | 上轮失败断言 | 上轮证据 | 本轮结果 | 新证据 |
|---|---|---|---|---|
| 1 | `probe-protocol` [4 敏感键护栏] `snap` 实体含合法 `path` → 应放行 | `ok=false reason=sensitive` | ✅ **通过** | `ents[].path` 24 点放行；G2 另验证 41 条边界 |
| 2 | `probe-protocol` [2 未知类型] 协议版本 `v=2` → 丢弃且 `reason=version` | `badCount=0`（与上轮预期的 `badCount=1` 不符） | ✅ **通过（断言已按设计更新）** | 现返回 `code='E_PVP_VERSION'` + `version=true` + `badCount=0`（不计入配额，符合 §2.5 修订）；**连续 20 条 `v=2` 仍不断开** |
| 3 | `probe-records` [2 隐私红线] 序列化后不含 IP/端口/绝对路径/房间码/用户名（值层面） | 泄露：绝对路径、用户名 | ✅ **通过** | 12 类危险值在 12 个注入点全部被拒 |
| 4 | `probe-records` [3 落盘复读] `append` 返回的 id 与复读后 id 一致 | `1af8df3c` vs `7ee75a03` | ✅ **通过** | 四处 id 全等（append / get() / 落盘 / 新实例复读） |
| 5 | `probe-records` [3 落盘复读] 同 ts+game 不同房间码 id 不撞 | 两局均为 `afc1b7be` | ✅ **通过** | append 后与复读后均不撞，且两者一致 |
| 6 | `probe-dual` [2 版本拒绝] `proto=2` 的 hello → 设计要求 `err{E_PVP_VERSION}` | 收到帧=无，closeCode=null | ✅ **通过** | 回 `err{E_PVP_VERSION}` + 关闭 + 不计入配额 + 渲染层收到通知 |
| 7 | `probe-dual` [2 版本拒绝] 信封 `v=2` → 设计要求 `E_PVP_VERSION` | 收到帧=无，closeCode=null | ✅ **通过** | 同上；真实 ws 下第 1 条即关闭（不等 10 条） |
| 8 | `probe-dual` [6 DoS] 握手前 `ready` 帧：`routeGuest` 不抛异常 | `TypeError: Cannot set properties of null (setting 'hostReady')` | ✅ **通过** | 25 种类型握手前**无一抛异常**；真实 ws 全量轰炸**主进程不崩溃** |
| 9 | `probe-dual` [6 DoS] 真实 ws 链路下握手前 `ready` 主进程不崩溃 | `uncaughtException: TypeError` | ✅ **通过** | 未崩溃 |

> 说明：上轮实际失败断言为 **8 条**（`probe-protocol` 1 + `probe-records` 3 + `probe-dual` 4），本表按断言逐条列出（第 2 条的"断言更新"见 4.2）。

---

## 四、逐项结果

### 4.1 工程师 6 项缺陷修复 — **6 / 6 修好**

#### ✅ S-1（高危）握手前 `ready` 帧崩溃 — **已修好，深度验证通过**

| 验证点 | 结果 | 证据 |
|---|---|---|
| **握手前发送全部 25 种类型（合法载荷）→ 无一抛异常** | ✅ | 25/25 无异常 |
| 19 种非白名单类型：无一把状态改离 `handshaking` | ✅ | 19/19 状态未变 |
| 19 种非白名单类型：无一创建 `room` | ✅ | 19/19 未建房间 |
| 6 种 `PRE_ROOM_TYPES` 握手前不计入配额 | ✅ | `helloAck`/`joinReject`/`err`/`ping`/`pong`/`leave` 全为 `badCount=0` |
| 其余 19 种握手前计入配额（`badCount=1`） | ✅ | 19/19 |
| **配额累积（额外修复）**：连发 12 条 → `badCount` 递增而非恒为 1 | ✅ | 序列 `1,2,3,4,5,6,7,8,9,10,10,10` |
| **配额累积**：第 10 条触发断开，关闭码 4002 | ✅ | `closed=4002` |
| **配额累积**：对端违规 → 本端判**胜** | ✅ | `outcome='win'` |
| 配额累积：先发 `err` 帧再断开 | ✅ | 已验证 |
| **被拒的握手前帧不推进 `seqInMax`** | ✅ | `before=-1 after=-1` |
| `handleFrame` try/catch **不吞正常错误** | ✅ | 达阈值时仍推 `error` 事件 |
| `handleFrame` try/catch **不让本端记负** | ✅ | `finished` 事件 `outcome='win'` |
| **真实 ws 链路：握手前 25 类型全量轰炸 → 主进程不崩溃** | ✅ | 未捕获到 `uncaughtException` |
| 纵深防御：`rejectBeforeRoom` 覆盖 6 处 | ✅ | `pvp-session.js:502/514/565/622/674/705` |
| `routeHost` / `routeGuest` 各分支 `room` 空值防护 | ✅ | `routeHost:500` 顶部 + `ready:513/564`、`onGuestHello:620`、`onGuestJoin:672`、`onHelloAck:704` |

#### ✅ S-2（中危）`snap.ents[].path` 被误杀 — **已修好，豁免边界严密（41 条断言）**

| 验证点 | 结果 |
|---|---|
| `ents[].path` 24 个数字 → 放行 | ✅ |
| `ents[].path` 2 个数字 → 放行 | ✅ |
| **25 个点 → 被拒**（`MAX_ENT_PATH_POINTS=24`，对齐设计 §4.3） | ✅ |
| **`path` 字符串数组 → 被拒**（只能数字） | ✅ |
| **`path` 对象数组 / 布尔数组 / `null` / 含路径字符串 / 数值越界（1e9）→ 全部被拒** | ✅ |
| **`path` 内部嵌套敏感键（`token` / 双层 `apiKey`）→ 仍被拒** | ✅ |
| **`snap` 顶层 `path` / `snap.ev[].path` / `snap.food[].path` / `snap.zone.path` → 整条丢弃** | ✅ |
| **`move`/`ev`/`result`/`hello`/`helloAck`/`input`/`hit`/`emote`/`start`/`recon`/`coopCred` 的 `path` → 整条丢弃** | ✅ |
| `ents[].token`/`apiKey`/`home`/`file`/`settings`/`chat` → 整条丢弃（豁免仅限 `path`） | ✅ |
| `ents[].path` + `ents[].token` 同时出现 → 仍整条丢弃 | ✅ |
| 多个实体各自带 `path` → 正常放行 | ✅ |
| **`recon.token` 顶层豁免未被破坏**；`recon` 嵌套 token 仍拒；`snap` 顶层/`ents[]` 内 token 仍拒 | ✅ |
| `snap.ents` 非数组 / `ents[0]` 非对象 → 被 schema 拒 | ✅ |

**结论**：豁免精确限定在 `snap.d.ents[i].path` **单一路径**，且该路径的值必须是纯数字数组；其余任何位置、任何类型的 `path`/敏感键一律整条丢弃。**无滥用空间。**

#### ✅ S-3（中危）`proto` 不一致未返回 `E_PVP_VERSION` — **已修好**

| 入口 | 回 `err{E_PVP_VERSION}` | 关闭连接 | 不计入配额 | 渲染层通知 | 不进房间状态机 |
|---|---|---|---|---|---|
| 信封 `v=2` | ✅ | ✅ | ✅ `badCount=0` | ✅ | ✅ `guestNick` 仍 null |
| `hello.d.proto=2` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `helloAck.d.proto=2` | ✅ | ✅ | ✅ | ✅ | — |

- ✅ **连续 20 条 `v=2` 仍不断开**（版本分支不计入配额，不会被用来"消耗"配额）
- ✅ **10 条非法帧规则未被破坏**：真实 ws 下仍触发 `4002` 断开 + 本端判胜
- ✅ **真实 ws 下第 1 条 `v=2` 即关闭**（不等 10 条）
- ✅ 死代码已消除：`onGuestHello` / `onHelloAck` 的 proto 分支改为委托 `onVersionMismatch`
- ✅ 版本提示写**对端**版本（见额外修复 4）

#### ✅ S-4（低危）`metrics.mapId` 无字符集护栏 — **已修好，且未误伤正常值**

**12 个注入点 × 12 类危险值（144 组）全部被拒**：

注入点：`metrics.mapId`、`params.mapId`(dungeon)、`params.ship`/`params.armor`(thunder)、`entity.id`/`t`/`st`/`cs`、`cred.mapId`、`coopSettle.mapId`、`ev.id`(snakeDead)、`ev.id`(mobSpawn)。

危险值：`C:\Users\huhang\secret`、`../../etc/passwd`、`192.168.1.5:45731`、`/home/user/x`、`a b`、`a\tb`、`a\nb`、`a..b`、`a:b`、`a/b`、`a\b`、`x\u0000y`。

**防误伤专项（全部通过）**：

| 正常值 | 结果 |
|---|---|
| **6 张真实地图 id**（`moss`/`bone`/`forge`/`frost`/`void`/`dragon`）在 metrics / params / cred / coopSettle 四个入口 | ✅ 全通过 |
| **12 个真实机型 id**（`r-falcon` … `ur-blackbird`）在 `ship` / `armor` 两个入口 | ✅ 全通过 |
| 中文 / 下划线昵称（`对手A`/`玩家`/`a_b`/`张三`/`Abc123`） | ✅ 全通过（`isSafeText` 未误伤 `nick`） |
| **`err.message` 含空格**（`对方版本 3.5.0，请升级到 3.6.0`） | ✅ 通过（`err`/`joinReject` 的 `message` 仍用 `isStr`，未套 `isSafeText`） |
| `entity.id` 为整数 | ✅ 通过 |

#### ✅ S-5（低危）战绩 `id` 跨复读不稳定 — **已修好**

| 验证点 | 结果 | 证据 |
|---|---|---|
| `append` 返回 id === `get()` id | ✅ | 一致 |
| `append` 返回 id === 落盘 id | ✅ | 一致 |
| `append` 返回 id === **全新实例复读** id | ✅ | 一致 |
| id 仍为 8 位十六进制 | ✅ | — |
| 同 ts+game 不同房间码：append 后不撞 | ✅ | 2 个不同 id |
| 同 ts+game 不同房间码：**复读后仍不撞** | ✅ | 2 个不同 id |
| 复读后 id 与 append 后一致 | ✅ | — |
| **脏 id（非 8 位 hex）→ 重算兜底** | ✅ | 3 条脏/缺 id 全部重算为合法 8 位 hex |
| **已持久化的合法 id（`deadbeef`）→ 保留不重算** | ✅ | `id=deadbeef` |

#### ✅ 判负裁决（待确认项）— **已按建议统一**

| 场景 | 上轮 | 本轮 | 证据 |
|---|---|---|---|
| 超长帧（>4KB）fatal | 本端 `lose` | ✅ **本端 `win`** | `finished: E_PVP_PROTOCOL/win`，关闭码 `1009`，`badCount=0` |
| 全局限流 fatal（超限 3 次） | 本端 `lose` | ✅ **本端 `win`** | `finished: …/win` |

与同文件"10 条非法 → 本端判胜"规则现已一致。工程师冒烟新增 [D] 项守护该事实。

### 4.2 工程师 4 项额外修复 — **4 / 4 修好且无副作用**

| # | 修复 | 结果 | 证据 |
|---|---|---|---|
| 1 | 握手前非法帧配额永远不累积（`badCount` 恒为 1） | ✅ **有效** | 桩链路：12 条 → `1,2,…,10`；第 10 条触发 `4002` + 本端判胜；15 条同样断开。根因修法正确：白名单下沉到 `consumeFrame({allowedTypes})` 且放在**清零之前**；被拒的握手前帧**不推进** `seqInMax`（`before=-1 after=-1`） |
| 2 | `onCoopCred` 在 `pinnedHostPubKey === null` 时把 null 交给 `crypto.verify` 会抛异常 | ✅ **有效** | 不抛异常；推 `E_PVP_CRED_INVALID`；**不暂存凭证**（`pendingCred === null`） |
| 3 | 握手完成后重复 `helloAck` 可重置客机房间并打回 waiting | ✅ **有效** | 主机重发 `helloAck`（故意把 `game` 改成 `gomoku`）→ 客机 `room.game` **仍为 `xiangqi`**（未被重置）；状态未变；`badCount` 递增（按非法帧处理） |
| 4 | `onGuestHello` 版本提示把对端版本写成了自己的版本 | ✅ **有效** | 对端 `appVersion=3.5.0` → 提示为 `对方版本 3.5.0，请升级到 3.6.0`（同时含对端版本与本端要求版本） |

### 4.3 无回退 — **全部通过**

| 验收点 | 结果 | 证据 |
|---|---|---|
| `main/dungeon.js` 零改动 | ✅ | 与联机前 asar 基线**逐字节一致**（`Buffer.compare === 0`） |
| `main/windows.js` 零改动 | ✅ | 与联机前 asar 基线**逐字节一致** |
| `renderer/game/game.js` 未触碰 | ✅ | 零 `pvp`/`PVP`/`mountPvpEntry`/`pvp-lobby` 符号 |
| 既有 600 项基线测试仍全绿 | ✅ | `npm test` **711/711**（基线 600 + 净增 111） |
| `pvp.enabled=false` 仍零 socket | ✅ | wrap `net.createServer`/`dgram.createSocket` 计数均为 **0**（跑完 `configGet`+`recordsGet`+`hostStart`+`discover`） |
| `pvp.enabled=false` 仍零 DOM 节点 | ✅ | `mountPvpEntry` 直接返回 `{mounted:false}`；`companion.js` 仅 `result.mounted` 时 `appendChild` |
| **未生成 `package-lock.json`** | ✅ | 根目录无 `package-lock.json`、无 `npm-shrinkwrap.json` |
| **`package.json` 的 `build.files` 未被改动** | ✅ | 仍为 5 项 `["main/**/*","preload/**/*","renderer/**/*","package.json","THIRD_PARTY_NOTICES.txt"]`，不含 `node_modules` |
| `package.json` version / ws 依赖未变 | ✅ | `3.6.0` / `^8.18.0` |
| `node_modules/ws` 仍 8.18.0；`bufferutil`/`utf-8-validate` 仍不存在 | ✅ | — |
| 渲染层铁律 / CSP / 静态扫描 | ✅ | `probe-static` 73/73（含 Node 16/20 零 17 个高版本 API、零 `Math.random`、零 `child_process`/`eval`、`renderer/pvp/**` 零 `innerHTML`/`style=`/IPC 通道字符串、6 页面 CSP） |
| 凭证安全 | ✅ | `probe-credential` 72/72（私钥/凭证零渲染层暴露、客机自签伪造必拒、10 字段 + 4 类 sig 篡改全拒、TTL/±60s 四边界、防重放且失败不污染 nonce） |
| feature flag 与降级 | ✅ | `probe-flags` 78/78（`hazardsSync=false` 无"弹幕不同步"降级、未配置中转互联网置灰 + 原文、ws 缺失 `E_PVP_NO_WS` + UI 置灰） |
| 双实例真实 ws | ✅ | `probe-dual` 57/57 |

---

## 五、新发现的问题

### 5.1 源码 Bug

**无。** 本轮未发现任何新的源码缺陷。

### 5.2 测试代码问题

**项目测试代码：无缺陷。** 工程师新增的测试覆盖了本轮关键盲区（`test/pvp-session.test.js` 含"握手前收到全部 25 种消息类型"、"ready 早到（握手前）必须被拒"、"握手前连续 10 条非法帧 → 断开 + 本端判胜"等）。

**QA 自己的探针：更新了 6 条随修复失效的断言（如实记录，未削弱任何判据）**。

| # | 断言 | 上轮写法 | 本轮写法 | 为何更新 |
|---|---|---|---|---|
| 1 | `probe-protocol` 信封 `v=2` | `reason='version'` 且 `badCount===1` | `code='E_PVP_VERSION'` + `version===true` + `badCount===0` + 连续 20 条不断开 | 修复后版本分支**按 §2.5 不计入配额**，`badCount=0` 才是设计要求。新断言**更严格**（多断言了 `code`、`version` 标记、20 条不断开） |
| 2 | `probe-records` `append` 含路径 `mapId` | 断言"append 成功（非法值被收敛）" | 断言"append 拒绝（返回 null）+ 未写脏数据 + 合法 mapId 仍可写入" | 上轮断言编码的是**缺陷行为**；S-4 修好后必须拒绝。新断言更严格 |
| 3-5 | `probe-records` 三条"★ 定位：validateMetrics **接受**含路径/../ /IP:端口 的 mapId" | 断言"接受" | 断言"拒绝"（并新增 6 地图 id 防误伤） | 这三条是上轮用于**定位缺陷**的诊断断言（把缺陷行为写成预期）；修复后必须反转 |
| 6 | `probe-records` "凭证侧 mapId 靠 verify 白名单，records 侧无对应机制" | 断言 `validateCredShape(mapId:'C:\x') !== null` | 断言 `=== null`（凭证侧也加了字符集护栏） | 同上 |

**说明**：这 6 条断言的更新方向全部是"从缺陷行为改为设计要求行为"，**没有任何一条被削弱或删除**；同时新增了 140 条断言（`probe-protocol` +3、`probe-records` +3、`probe-round2` +134）。`probe-credential` / `probe-flags` / `probe-static` / `probe-dual` **一字未改**直接复跑。

### 5.3 环境问题

| 问题 | 归因 | 影响 |
|---|---|---|
| `reg.exe` 被安全策略拦截 | 已知环境限制（`PROGRAM BLOCKED BY SECURITY POLICY`），仅 stderr 提示 | 无。本轮 `npm test` 退出码为 **0**（上轮为非 0），测试 **711/711** 全绿 |
| `SAFE_DELETE_BULK_CONFIRM_REQUIRED` | 本轮**未触发**（临时目录用 `fs.rmSync` 逐个清理） | 无 |

---

## 六、遗留风险

| # | 风险 | 等级 | 说明 |
|---|---|---|---|
| R-1 | **`dungeonMapIds()` 返回 `null`，凭证 `mapId` 白名单从未生效** | 中（既有） | `main/dungeon.js` 导出的 `MAP_IDS` 是**空对象 `{}`**（非数组），故 `pvp-ipc.js:55-63` 的 `Array.isArray(dungeon.MAP_IDS) ? … : null` 恒返回 `null` → `coopCredential.verify` 的 `opts.mapIds` 白名单**永不生效**。实测：`dungeonMapIds() => null`，而真实地图 id 需从 `Object.values(dungeon.MAPS).map(m => m.id)` 取（`moss`/`bone`/`forge`/`frost`/`void`/`dragon`）。**S-4 的 `isValidMapId` 字符集护栏已阻断路径/IP 泄露**，但一个"字符集合法但不存在的 mapId"（如 `notamap`）仍能通过 `verify()`，只会在后续 `finishRun` 的 `MAPS.find(m => m.id === p.mapId)` 处失败。属**第一轮之前就存在**的缺口，本轮未引入。**建议修法**：`dungeonMapIds()` 改为从 `Object.values(dungeon.MAPS).map(m => m.id)` 派生 |
| R-2 | 绿色版 ZIP 与 NSIS 安装包均不支持联机 | 高（交付） | 与上轮相同，属 T-B6-1。`scripts/package-zip.py` 不复制 `node_modules/ws`（有 `test/pvp-static.test.js:232-237` 守护）；`package.json` 的 `build.files` 不含 `node_modules` → **NSIS 包同样缺 ws**（静态测试未覆盖此点）。缺 ws 时为优雅降级（`E_PVP_NO_WS` + UI 置灰，不崩溃） |
| R-3 | 无 `package-lock.json`，`npm ci` 必失败 | 高（交付） | 与上轮相同（**本轮确认未生成 lockfile，符合要求**）。修法：`npm install --package-lock-only`（只解析依赖树、不解压、可避开 Electron `EBUSY`），生成后提交；`.gitignore` 未忽略 lockfile |
| R-4 | `coopFinishRun` 门禁未实现，`pendingCred` 无消费者 | 中（范围） | 与上轮相同，属 Batch 4（T-B4-3）。**本轮不判为缺陷** |
| R-5 | `pvp.coopSettle` flag 主进程无强制点 | 中（范围） | 与上轮相同，属 Batch 4（K-09） |
| R-6 | `handleFrame` 兜底 `catch` 一律 `finish('win')` | 低 | 内部异常（含**本端自身路由 bug**）也会判本端胜。取舍合理（防止对端诱发本端记负/崩溃），且 G1 已验证 25 种合法帧握手前均不触发。风险：若未来路由分支在**合法帧**上出现本端 bug，会误判本端胜。建议后续把"对端诱发"与"本端 bug"区分（如用 `error.cause` 或白名单分支判定） |
| R-7 | 敏感键护栏深度上限 4 | 低 | 与上轮相同（设计声明，防恶意深层结构）。已有 `maxPayload`（17KB）与 4096/16384 字节上限兜底 |
| R-8 | `scheduleReconnect` 的 relay URL 拼接与首次连接不一致 | 低 | 与上轮相同：首次用 `base.includes('?') ? '&' : '?'`，重连固定用 `?`。当前 `configSet` 只接受 `wss://` 且无强制无 query，触发概率低 |
| R-9 | 客机 `hello` 帧的信封 `r` 用占位 `'AAAAAA'` | 低 | 与上轮相同，房间码校验在 `d.roomCode`，功能不受影响 |
| R-10 | `package.json` `engines.node: ">=22"` 与"Node 16/20 双兼容"目标不一致 | 低 | 与上轮相同。代码层面已满足 16/20 静态兼容（`probe-static` 32/32） |
| R-11 | 非法消息在未达 10 条配额前不通知渲染层 | 低 | 与上轮相同，设计未要求逐条通知 |

---

## 七、复现命令

```bash
cd C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/buddy-desktop-pet

# QA 探针（7 份，共 607 条断言）
node qa-smoke/probe-protocol.js     # 152 条：协议校验边界
node qa-smoke/probe-credential.js   #  72 条：凭证安全
node qa-smoke/probe-records.js      #  41 条：战绩隐私
node qa-smoke/probe-flags.js        #  78 条：feature flag 与降级
node qa-smoke/probe-static.js       #  73 条：静态 / 零回退 / 依赖
node qa-smoke/probe-dual.js         #  57 条：双实例真实 ws（内置 120s 看门狗）
node qa-smoke/probe-round2.js       # 134 条：第二轮深度复验（内置 150s 看门狗）

# 既有测试与冒烟
npm test                           # 711/711
node scripts/pvp-smoke.js          # 13/13 SMOKE: PASS
```

---

## 八、智能路由判定

### 判定：**NoOne**

依据任务规则：*"Send To: NoOne → 所有测试通过。"*

- QA 探针 **607 / 607** 全部通过
- 上轮 **8 条失败断言 8 / 8 转为通过**
- 工程师 **6 项缺陷修复 + 4 项额外修复全部确认有效且无副作用**
- `npm test` **711 / 711**、`pvp-smoke.js` **13 / 13 SMOKE: PASS**（均独立复跑）
- 无回退项全部通过（`dungeon.js`/`windows.js` 字节级零改动、`game.js` 未触碰、`enabled=false` 零 socket、无 lockfile、`build.files` 未改）
- **本轮未发现任何新的源码缺陷**

**Batch 0 联机底座通过 QA 验收，可进入 Batch 1。**

### 给主理人的建议（非阻塞）

1. **R-1（`dungeonMapIds()` 返回 null）** 建议在 Batch 4 之前修掉——把 `pvp-ipc.js:55-63` 改为从 `Object.values(dungeon.MAPS).map(m => m.id)` 派生，否则凭证 `mapId` 白名单始终是摆设（当前靠 S-4 的字符集护栏兜底，不会泄露路径/IP，但不存在的 mapId 仍能通过验签）。
2. **R-2 / R-3（交付风险）** 需在打包批次（T-B6-1）解决：补 `node_modules/ws` 到 `package-zip.py` **与** `package.json` 的 `build.files`，并生成 `package-lock.json`。
3. **R-6** 可在后续批次考虑把 `handleFrame` 兜底 `catch` 的"对端诱发"与"本端 bug"区分开。
4. 建议把本轮 QA 探针（尤其 `probe-round2.js` 的 G2 豁免边界 41 条、G4 防误伤 19 条）纳入 CI 回归基线——它们守护的是"修复不引入新漏洞/不误伤正常值"这类容易在后续重构中回退的性质。

---

*报告完 — 严过关（Yan），QA 工程师*
