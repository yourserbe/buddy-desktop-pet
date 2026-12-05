# QA 验收报告 — 联机对战 Batch 0（联机底座）

- **验收人**：严过关（Yan），QA 工程师
- **验收对象**：`buddy-desktop-pet` v3.6.0 / Batch 0 联机底座（8 个主进程模块 + 6 个渲染层文件 + 1 个冒烟脚本 + 7 个测试文件）
- **验收日期**：2026-12-05
- **项目根目录**：`C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/buddy-desktop-pet`
- **权威文档**：`docs/PVP-DESIGN.md`（2061 行）、`docs/PVP-PRD.md`（768 行）
- **独立性声明**：本报告所有结论均来自 QA 自建探针（`qa-smoke/probe-*.js`，6 份共 **467 条断言**）+ 独立复跑既有测试/冒烟。**未修改任何项目源码与项目测试**；**未联系工程师**。

---

## 一、总结

| 项 | 结果 |
|---|---|
| QA 自建探针断言 | **467 条，通过 459，失败 8** |
| `npm test`（独立复跑） | **692 / 692 全绿**（与工程师自述一致） |
| `node scripts/pvp-smoke.js`（独立复跑） | **10 / 10 PASS，`SMOKE: PASS`**（与工程师自述一致） |
| 发现的源码缺陷 | **5 个**（1 高危 / 2 中 / 2 低） |
| 发现的测试代码缺陷 | **0 个**（8 条失败断言全部指向源码） |
| 环境问题 | **1 个**（`reg.exe` 沙箱拦截，已知限制，不计缺陷） |
| **智能路由判定** | **Engineer**（详见第八节） |

**结论**：Batch 0 的协议校验、凭证安全、战绩裁剪、feature flag 降级、单机零回退、Node 16/20 静态兼容、依赖与打包风险**七个方面的主体实现正确且质量较高**；但存在 **1 个可被远程单帧触发的客机主进程崩溃（高危）**，以及 4 个功能性/一致性缺陷。**建议退回工程师修复 P0/P1 后再进入 Batch 1。**

---

## 二、验证方法

### 2.1 自建探针（全部位于 `qa-smoke/`，不触碰项目源码与项目测试）

| 探针 | 覆盖内容 | 断言数 | 结果 |
|---|---|---|---|
| `qa-smoke/probe-protocol.js` | 协议校验边界（体积/类型/seq/敏感键/hit/危险物/配额/速率/其它） | 149 | 148 通过 / 1 失败 |
| `qa-smoke/probe-credential.js` | 凭证安全（签发/篡改/有效期/重放/伪造/私钥隔离/能力边界） | 72 | **72 全通过** |
| `qa-smoke/probe-records.js` | 战绩隐私（200 局裁剪/红线键/落盘复读/id 稳定性） | 38 | 35 通过 / 3 失败 |
| `qa-smoke/probe-flags.js` | feature flag 与降级（enabled/hazardsSync/中转/ws 缺失） | 78 | **78 全通过** |
| `qa-smoke/probe-static.js` | Node 16/20 静态扫描 + 单机零回退 + 依赖与打包 | 73 | **73 全通过** |
| `qa-smoke/probe-dual.js` | 双实例真实 `ws`（握手/版本/非法帧/两个自述修复/DoS/房间已满） | 57 | 53 通过 / 4 失败 |
| **合计** | | **467** | **459 通过 / 8 失败** |

复跑方式：`node qa-smoke/probe-<name>.js`（`probe-dual.js` 内置 120s 看门狗与强制退出，避免残留心跳/idle 定时器挂住进程）。

### 2.2 关键方法学说明

1. **字节级零改动验证**（仓库非 git）：以 `dist-final/win-unpacked/resources/app.asar`（mtime **2026-12-04 09:29**，晚于 `main/dungeon.js` 的 12-03 20:33 与 `main/windows.js` 的 12-04 01:15，但**早于**全部联机工作）作为联机前基线，**自行实现 asar 解析器**取出 `main/dungeon.js` / `main/windows.js` 与当前文件做 `Buffer.compare` 逐字节比对。同时确认该 asar 的 `package.json` 版本 ≠ 3.6.0 且 `main/` 下无任何 `pvp-*` 文件（证明基线确实早于联机）。
2. **ws 缺失模拟**：不使用磁盘改名（避免破坏环境），改为在**子进程**中 patch `Module._load` 使 `require('ws')` 抛 `MODULE_NOT_FOUND`，从而真实走 `lazyWs() === null` 分支。**验证后已确认 `node_modules/ws` 完好（8.18.0）**。
3. **零节点创建验证**：临时 wrap `net.createServer` / `dgram.createSocket` 计数，在 `pvp.enabled=false` 下跑完整流程（`configGet` / `recordsGet` / `hostStart` / `discover`）断言计数为 0。
4. **双实例**：真实 `ws` + `127.0.0.1` + OS 分配端口，主机侧注入 `dgram` 桩禁用 UDP 宣告（只测 TCP），避免 45732 端口冲突。
5. **DoS 探针确定性**：先用**桩链路**直接调 `handleFrame()` 复现（消除真实主机抢先握手的竞态），再用**真实 ws 链路**（服务端延迟 300ms 发帧，确保客机已 `attachLink`）验证是否升级为 `uncaughtException`。

---

## 三、逐项结果

### 3.1 协议校验边界 — **基本通过，1 处功能性缺陷**

| 验收点 | 结果 | 证据 |
|---|---|---|
| 非 snap >4KB → 立即断开 | ✅ | 5000 字节 → `fatal:true, reason:'oversize'`，`badCount` 保持 0 |
| snap >16KB → 立即断开 | ✅ | 17000 字节 → `fatal:true`；15000 字节正常放行 |
| 二进制帧（转空串） | ✅ | 计 1 条非法、不致命 |
| 未知类型 / 仅本机伪类型上线 / 版本 / 非法 JSON / 顶层数组 / `d` 非对象 | ✅ | 15 类全部按设计丢弃并计数 |
| `seq` 乱序 / 重复 / 越界 / 非整数 | ✅ | 重复与回退均 `reason:'seq'`；合法帧清零并推进水位 |
| 敏感键 10 个（顶层 + 深度 1/2/3 + 数组内） | ✅ | 全部整条丢弃 |
| `recon.token` 豁免**仅限该类型且仅限顶层** | ✅ | `recon` 顶层 token 放行；其余 10 种类型带 token 全部 `sensitive` 丢弃；`recon` **嵌套** token 仍被拦 |
| `hit` 只带旧字段 `targetId` → 整条丢弃 | ✅ | `reason:'targetUid'` |
| `hit` `dmg` 超限 → 丢弃而非 clamp | ✅ | 10000 丢弃；9999 边界放行且原值保留；0 / 1.5 / `kind:'laser'` 均丢弃 |
| 危险物白名单**只有 4 种** | ✅ | `HAZARD_TYPES.length === 4`；`laser`/`missile`/`BULLET`/`''`/`null`/`1` 全部被拒；`snap.ev` 内嵌同样受控 |
| 每种类型缺必填初始参数 → 整条丢弃 | ✅ | 4 种类型 × 全部必填字段（bullet 5 / fan 6 / zone 4 / beam 5）逐个删除，**全部** `reason:'sub'` |
| 速率限制 emote 1/3s、input 40/s、snap 20/s、hit 60/s、全局 200/s | ✅ | 实测放行数精确为 1 / 40 / 20 / 60 / 200；emote 滑窗 3001ms 后恢复 |
| **限流丢弃不计入非法配额** | ✅ | 限流返回 `drop:true`；先打满限流再累计 5 条非法，再发被限流帧，`badCount` 保持 5 |
| 全局超限 3 次 → 断开 | ✅ | 第 203 条 `fatal:true`，`overCount === 3` |
| 连续 10 条非法 → 断开并**判对端负** | ✅ | 第 10 条达阈值；实机 `closeCode=4002` 且主机 `outcome:'win'` |
| **合法消息清零计数** | ✅ | 9 条非法 + 1 条合法 → `badCount=0`；清零后再 10 条非法才断开（证明真清零） |
| **`snap` 实体 `path` 字段** | ❌ | **缺陷 S-1**（见第四节） |

**其它已验证通过的边界**：昵称规范化（控制字符剥离 / 截断 12 / 非法回落「玩家XXXX」）；`isValidRelayUrl` 仅接受 `wss://` 且拒绝 `user:pass@`；`isPrivateAddr` 私网 5 类通过、公网 8 类拒绝（含 `172.15`/`172.32`/`192.169`/`::1`/`10.0.0.256`）；`parseLanTarget` 端口 1023/65536 拒绝；雷霆 `durationSec` 30/601 **拒绝而非 clamp**、缺省补 180；信封剥离未声明顶层字段（不报错不计数）。

### 3.2 凭证安全（最高优先级）— **全部通过**

| 验收点 | 结果 | 证据 |
|---|---|---|
| Ed25519 私钥永不离开主机主进程 | ✅ | `pvp-coop-credential` 导出表无任何 `priv` 命名接口；`pvp-session.js` 中 `privateKey` 仅出现在 `coopCredential.issue(this.keyPair.privateKey, …)` 一处；凭证 JSON 不含私钥 DER 任何片段 |
| 凭证全程不进渲染层 | ✅ | `renderer/**` 全量扫描 **零** `privateKey` / `hostPubKey` / `pinnedHostPubKey` / `crypto.sign` / `ed25519` / `consumePendingCred` / `pendingCred`；`preload` 零凭证 API；9 个 IPC 通道无凭证读取通道 |
| 主机签发后推给渲染层的事件不含凭证 | ✅ | 主机渲染层只收到 `{type:'state', state:'coopSettleIssued'}`；`coopCred` 只出现在**发往对端的链路帧**里 |
| 客机验签通过后推给渲染层的事件不含凭证 | ✅ | 只收到 `{type:'state', state:'coopSettleReady'}`；凭证仅存主进程内存 `pendingCred` |
| 篡改任一字段 → 拒绝 | ✅ | 10 个字段逐个篡改 + 4 类 sig 篡改（替换/截断/清空/非 base64url）全部 `E_PVP_CRED_INVALID` |
| 字段越界 | ✅ | `issue` 拒绝 `kills=201`；`kills=200` 边界通过；`mapId` 白名单外拒绝 |
| 有效期 10 分钟 + ±60s 容差 | ✅ | `now-ts = 600s` 通过 / `600s+60s` 通过 / `+1ms` → `E_PVP_CRED_EXPIRED`；`ts-now = +60s` 通过 / `+60s+1ms` → `E_PVP_CRED_EXPIRED` |
| 重放同一凭证 | ✅ | 二次使用 → `E_PVP_CRED_REPLAY`；**验签失败 / 过期时均不登记 nonce**（防污染） |
| **客机用自生成密钥对伪造 → 必须不能通过** | ✅ | **被拒 `E_PVP_CRED_INVALID`**；跨密钥拼接（攻击者字段 + 主机签名）被拒；凭证 schema 不含任何公钥字段（公钥只能来自握手 pin）；pin RSA 公钥（算法不匹配）拒绝而非崩溃 |
| 凭证单次消费 | ✅ | `consumePendingCred()` 二次取走为 `null` |
| 伪造凭证不覆盖已暂存凭证、不污染 nonce | ✅ | `pendingCred.sig` 未变；攻击者 nonce 未登记 |

**凭证机制能力边界（如实记录，与设计声明一致）**：

| 能防 | 不能防 |
|---|---|
| 客机伪造凭证（无主机私钥即无法签发） | **主机虚报击杀数**（主机是权威方，签 `kills=200` 必然验签通过；设计 §5.5 已声明，收益受 `MAX_RUN_EXP=1200` / `MAX_RUN_COINS=800` / `kills ≤ 200` 三重截断） |
| 篡改任一凭证字段 | **凭证不校验"是否真的打了一局"**（`finishRun` 无对局状态门禁，属 `main/dungeon.js` 既有单机漏洞 F15+，本次不修；客机直接调单机 `finishRun` 自刷不受凭证约束） |
| 重放（同一进程内，nonce 集合） | **跨进程重启重放**（nonce 仅内存不落盘，10 分钟 TTL 内重启后同一凭证可再次通过） |
| 过期与时钟漂移（±60s） | 凭证**不能换装备**（凭证不含 loot/equipSelection，装备由客机渲染层自报、主进程照旧白名单校验） |
| 凭证无法携带 loot / 装备（字段固定 10 个） | 客机夸大 `dmg`（主机权威维护怪物血量，但团队总击杀会被抬高） |

### 3.3 战绩隐私 — **2 处缺陷**

| 验收点 | 结果 | 证据 |
|---|---|---|
| ≤200 局裁剪 | ✅ | 201 局 → 保留 200、丢弃最旧（首局 `ts=base+1`）；正好 200 局全保留；`clear()` 清空 |
| 不含 IP/端口/路径/房间码**键** | ✅ | `PRIVACY_FORBIDDEN_KEYS` 10 个键全部未出现（顶层与落盘文件双向验证） |
| 房间码只参与 id 哈希、不落盘 | ✅ | 不同房间码 → 不同 id；记录对象无 `roomCode` 键；落盘文件不含房间码明文 |
| 落盘记录只含 9 个白名单键 | ✅ | 与 `RECORD_KEYS` 逐键一致 |
| `metrics` 未知键 / 敏感键被剥离 | ✅ | `evil` / `ip` 被剥离 |
| `opponent` 不能塞 IP/路径 | ✅ | `'192.168.1.5:45731'` → 回落「玩家XXXX」 |
| 非法记录被拒 | ✅ | 6 类（game/mode/via/outcome/metrics 类型/metrics 超 1024 字节）全部返回 `null` |
| **写入后全新实例复读** | ✅ | 临时 `userData` 落盘 → 新实例复读 200 局、首局 `ts=base+5`（已裁剪）、末局 `ts=base+204` |
| **`metrics.mapId` 值层面泄露路径** | ❌ | **缺陷 S-4** |
| **id 跨复读不稳定 / 撞 id** | ❌ | **缺陷 S-5** |

### 3.4 feature flag 与降级 — **全部通过**

| 验收点 | 结果 | 证据 |
|---|---|---|
| `pvp.enabled=false` → IPC 拒绝 | ✅ | `hostStart` / `join` / `discover` 全部 `E_PVP_NOT_READY` |
| `pvp.enabled=false` → **不创建任何节点** | ✅ | **wrap `net.createServer` / `dgram.createSocket` 计数均为 0**（跑完 `configGet`+`recordsGet`+`hostStart`+`discover` 全流程）；`getSession()===null` |
| `pvp.enabled=false` → 渲染层零节点 | ✅ | `mountPvpEntry` 在 `enabled===false` 时直接返回 `{mounted:false}`（**不调用 `mountLobby`**）；`companion.js` 的 `slot` 为游离元素，仅 `result.mounted` 时才 `appendChild` |
| 单机行为完全不变 | ✅ | `npm test` 692/692；`configGet`/`recordsGet` 仍可读（不建节点） |
| `pvp.hazardsSync=false` → 地牢合作不可用 | ✅ | 建房 / 加入均 `E_PVP_NOT_READY` |
| 显示原文「危险物同步未启用，地牢合作不可用」 | ✅ | 主进程 `HAZARDS_OFF_MESSAGE` 与渲染层 `HAZARDS_OFF_HINT` **逐字一致**；大厅 disable 地牢选项 + 显示提示 + 强制切回首个游戏 |
| **没有降级为"弹幕不同步"** | ✅ | 去注释后 `pvp-ipc.js` 代码中**零** "弹幕不同步"；`getSession()===null`（未创建会话）；`requireHazardsSync` 对非 dungeon 直接 return（不误伤象棋） |
| 未配置中转 → "互联网"置灰 + 原文 | ✅ | `hasRelay=false`；`relayRadio` / `joinRelayBtn` / `codeInput` 全部 `disabled`；`relayHint` 显示「未配置联机服务器，仅局域网可用」（与 `ERR_MESSAGES.E_PVP_NO_SERVER` 逐字一致）；已选互联网时强制切回局域网 |
| 未配置中转 → relay 加入 `E_PVP_NO_SERVER` | ✅ | 局域网加入不受影响 |
| `serverUrl` 非 wss 被拒 | ✅ | `ws://` / `http://` / `https://` / `wss://u:p@` / `notaurl` 全部 `E_PVP_BAD_ADDR`；合法 wss → `hasRelay=true`；空串 → 回到"仅局域网" |
| **ws 缺失 → `E_PVP_NO_WS` + UI 置灰** | ✅ | `hostStart` / `join` 均 `E_PVP_NO_WS`，提示原文「联机模块不可用（缺少依赖）」；**子进程注入 `require('ws')` 失败** → `lazyWs()===null` → `createLanTransport` 与 `createWsClient` 均 `E_PVP_NO_WS`；大厅置灰建房/扫描/加入按钮并显示 `E_PVP_NO_WS`；`pvp-client.js` 无 `buddyAPI` 时返回 `E_PVP_NO_WS`。**验证后已确认 `node_modules/ws` 完好（8.18.0），未做任何磁盘改动** |
| 其它 flag / 配置 | ✅ | 8 个 flag 默认全 true；flag 只认 `=== false`（`undefined`/`null` 不关闭）；端口 1023/65536/0/-1/'x'/1.5 全部 `E_INVALID_ARG`；非对象补丁 `E_INVALID_ARG`；单实例 `E_PVP_BUSY`；未知游戏/模式 `E_INVALID_ARG`；雷霆时长越界拒绝 |

### 3.5 单机零回退 — **全部通过**

| 验收点 | 结果 | 证据 |
|---|---|---|
| 既有 600 项测试全绿 | ✅ | `npm test` **692/692**（基线 600 + 净增 92） |
| **`main/dungeon.js` 零改动（内容级）** | ✅ | **与联机前 asar 基线逐字节一致**（asar 副本与当前文件 `Buffer.compare === 0`）；且符号级 `pvp`/`PVP`/`凭证`/`coopCred`/`coopSettle`/`coopFinishRun`/`hazardsSync`/`E_PVP` **全部零命中**；mtime 12-03 20:33 早于所有 pvp 模块 |
| **`main/windows.js` 零改动（内容级）** | ✅ | **与联机前 asar 基线逐字节一致**；`PVP_EVENT`/`pvp:event`/`PVP_HOST`/`PVP_JOIN`/`pvpService`/`E_PVP` **全部零命中**；mtime 12-04 01:15 早于所有 pvp 模块 |
| 基线有效性 | ✅ | asar `package.json` version ≠ 3.6.0；asar `main/` 下无任何 `pvp-*` 文件 |
| `main/tools.js` 的 `arguments` 写法支持 query | ✅ | 签名逐字保持 `function openTool(tool) {`；`arguments.length > 1 && arguments[1]` 读第二参；`^[?&]+` 前缀剥离；`` `${def.url}?${query}` `` 拼接；已开窗口时 `loadURL` 重新导航并返回 `navigated`；**未 require/import 任何 pvp 模块**（`mode=pvp` 只是深链取值） |
| 未破坏既有静态契约测试 | ✅ | `npm test` 692/692 |
| `DRAMA_VERSION` 改 3.6.0 不影响同步逻辑 | ✅ | 6 处出现**全部**在"声明 / 上报 / 兜底 / 导出"位置（`:11` 声明、`:129` `currentVersion`+`latestVersion` 兜底、`:138` `latestVersion` 兜底、`:141` `currentVersion`、`:151` 导出）；**无任何 `if (...DRAMA_VERSION...)` 条件分支，无任何大小比较运算** |
| 通道数 90 → 99 | ✅ | `Object.keys(IPC).length === 99`；PVP 通道 9 个（8 请求 + 1 推送）；`E_PVP_*` 错误码 18 个，与 `pvp-protocol.ERR_CODES` 逐字一致 |

### 3.6 Node 16/20 双兼容 — **全部通过**

`main/pvp-*.js` 共 8 个模块，静态扫描（去注释后）**零命中**以下 API：

`structuredClone`（17+）、全局 `fetch(`（18+）、`Object.hasOwn`（16.9+）、`.at(`（16.6+）、`.findLast(`（18+）、`.findLastIndex(`（18+）、`.toSorted(`（20+）、`.toReversed(`（20+）、`.toSpliced(`（20+）、`.with(`（20+）、`Array.fromAsync`（22+）、`Object.groupBy`（21+）、`Promise.withResolvers`（22+）、`AbortSignal.timeout`（17.3+）、`require('node:test')`（18+，仅测试文件）、`import.meta`、顶层 `await`。

- 8 个模块**均无零缩进的 `require('electron')` / `require('ws')`**；`pvp-transport.js` 的 `require('ws')` 唯一一处位于 `lazyWs()` 函数体内（惰性）。
- 已确认可用：`base64url`（15.7+）、`??` / `??=` / `||=`（15+）、`node:` 前缀（16+）、`crypto.generateKeyPairSync('ed25519')`（12+）。
- ⚠️ **记录（低风险）**：`package.json` 的 `engines.node` 声明 `>=22`，与"Node 16/20 双兼容"目标不一致。代码层面已满足 16/20，但该声明会阻止 npm 在 16/20 上安装。

### 3.7 依赖与打包风险 — **全部通过，但有必须上报的交付风险**

| 验收点 | 结果 | 证据 |
|---|---|---|
| `ws` 已装且版本正确 | ✅ | `node_modules/ws` = **8.18.0**；`package.json` 声明 `"ws": "^8.18.0"` |
| `bufferutil` / `utf-8-validate` 不存在 | ✅ | 两者均不存在；ws 8.18.0 将它们声明为**可选 peerDependencies**（`peerDependenciesMeta.*.optional === true`），缺失时自动使用内置纯 JS 实现 |
| **是否存在 `package-lock.json`** | ⚠️ | **根目录既无 `package-lock.json`，也无 `npm-shrinkwrap.json`**；`node_modules/.package-lock.json`（npm 隐藏 lockfile）**亦不存在**（印证 `node_modules` 非 npm 正常安装产物，与工程师自述"手工 `npm pack` 解包"一致） |
| **`npm ci` 是否会失败** | ⚠️ | **会失败**。实测 `npm ci --dry-run` 退出码非 0，报错指向缺 `package-lock.json`。原因**不是"lockfile 存在但缺 ws"**，而是**根本没有 lockfile** |
| 绿色版脚本仍不复制 `node_modules/ws` | ✅ | `scripts/package-zip.py` 只复制 `main`/`preload`/`renderer` + `node_modules/three`；全文无 `ws` 引用 → **当前绿色版 ZIP 不支持联机** |
| `test/pvp-static.test.js` 是否守护该事实 | ✅ | 有。`test/pvp-static.test.js:232-237` 断言 `!/node_modules[\/\\]ws/.test(script)`，失败提示明确要求"改为'绿色版可联机'并跑 T-B6-1 验收" |
| NSIS 安装包 | ⚠️ | `package.json` 的 `build.files` 为 `main/**` `preload/**` `renderer/**` `package.json` `THIRD_PARTY_NOTICES.txt` —— **不含 `node_modules`** → **NSIS 安装包同样缺 ws** |
| 缺 ws 时的运行时行为 | ✅ | `lazyWs()` 返回 `null` → `E_PVP_NO_WS` → UI 置灰。**优雅降级，不会崩溃**（已在 3.4 用子进程注入验证） |

**给主理人的修法建议（QA 不自行改 lockfile）**：

1. **不要用 `npm ci`**（当前必失败）。在能联网且 Electron 二进制不冲突的环境执行一次 `npm install --package-lock-only`（或完整 `npm install`）生成 `package-lock.json`，把 `ws@8.18.0` 及其依赖树锁进去后提交。
2. 若 `npm i` 仍撞 Electron `EBUSY`：可先 `npm install --package-lock-only`（只解析依赖树、不解压、不触碰 `node_modules/electron`），这是最安全的生成 lockfile 方式。
3. **`.gitignore` 已确认未忽略 `package-lock.json`**（当前 `.gitignore` 无 `package-lock` 条目），生成后可直接入库。
4. T-B6-1 需同时补两处：`scripts/package-zip.py`（绿色版）与 `package.json` 的 `build.files`（NSIS），否则两种交付物都不支持联机。

### 3.8 工程师自述修复的两个缺陷 — **均有效，但其中一个引入了新回归**

| 修复 | 结果 | 证据 |
|---|---|---|
| ① `discovery.scan()` 移除定时器 `unref` | ✅ **有效** | 源码确认 `scan()` 内**无** `timer.unref`，且有"不得 unref"说明注释；`announce()` 的定时器**仍** `unref`（职责不同，正确）。运行时：真实 `dgram` 下 `scan(400)` **必然 resolve**（耗时在 400ms 窗口内）；`scan(999999)` 被夹到 2000ms 上限（不挂住主进程）；`dgram` 不可用时立即返回 `{rooms:[], degraded:true}`。**无副作用**：仅让事件循环多存活 ≤2s（有界） |
| ② `routeGuest` 补 `ready` 分支 | ✅ **有效** | 主机 `ready=true` → 客机 `room.hostReady` 变为 `true` 并推 `peer.ready=true`；`ready=false` 正确回落；主机侧 `guestReady` 仍正常更新（用全新主机验证，无副作用）。源码确认 `routeGuest` 含 `case 'ready'` 且写入 `this.room.hostReady` |
| ② 的**副作用** | ❌ | **该修复引入了高危回归 S-2**（新增分支未做 `this.room` 空值防护） |

### 3.9 冒烟独立复跑 + QA 自建双实例探针

- **工程师脚本独立复跑**：`node scripts/pvp-smoke.js` → **10 项断言全部 ✅，`SMOKE: PASS`，退出码 0**。覆盖：正常对局全链路（hello/helloAck/join/ready/start/心跳/战绩）、appVersion 版本拒绝、10 条非法帧断开判负。
- **QA 自建双实例探针**（`qa-smoke/probe-dual.js`，真实 `ws` + `127.0.0.1`，57 条断言）：
  - ✅ 握手成功（房间码 6 位、sessionToken 32 位 hex 仅内存、主机事件序列正确、地牢握手 pin 公钥、地牢签发→验签→`coopSettleReady` 且凭证不入渲染层）
  - ✅ appVersion 不一致 → `E_PVP_VERSION`（且主机推错误事件）
  - ✅ 房间码不匹配 → `E_PVP_ROOM_INVALID`
  - ✅ 10 条非法 → `closeCode=4002` + 主机 `outcome:'win'` + 先发 `err` 帧
  - ✅ 9 条非法 + 1 条合法 → 计数清零、连接保持；清零后再 10 条才断开
  - ✅ 超长帧 → `closeCode=1009` 立即断开、`badCount=0`（不计入配额）
  - ✅ 10 条含 `apiKey` 的帧 → 断开
  - ✅ 房间已满（第 2 个客机 → `E_PVP_ROOM_FULL`）
  - ❌ proto 版本不一致未走 `E_PVP_VERSION`（**S-3**）
  - ❌ 握手前 `ready` 帧导致客机主进程崩溃（**S-2**）

---

## 四、发现的问题

### 4.1 源码 Bug（共 5 个）

#### 🔴 S-1（高危）握手前收到 `ready` 帧 → 客机主进程崩溃（远程单帧 DoS）

- **位置**：`main/pvp-session.js:476`（`routeGuest` 的 `case 'ready'` 分支）
- **代码**：`this.room.hostReady = env.d.ready;`
- **成因**：客机在 `helloAck` 之前 `this.room === null`，该赋值抛 `TypeError: Cannot set properties of null (setting 'hostReady')`。`handleFrame()` 由 `wrapSocket()` 的 `socket.on('message')` 回调直接调用，Node EventEmitter 不捕获 handler 异常 → 升级为 `uncaughtException` → **Electron 主进程退出**。
- **复现步骤**：
  1. 起一个只发 `ready`、永不发 `helloAck` 的恶意 WebSocket 服务端（`ws` 8.18.0，任意端口）。
  2. 客机 `pvpJoin({via:'lan', host:'127.0.0.1', port})`。
  3. 服务端在连接建立后发送一条**完全合法**的帧：`{"v":1,"t":"ready","s":1,"r":"AB2CDE","f":"h","d":{"ready":true}}`。
  4. 客机主进程立即崩溃。
- **证据**：
  - 桩链路确定性复现：`TypeError: Cannot set properties of null (setting 'hostReady')`
  - **真实 ws 链路复现**：捕获到 `uncaughtException: TypeError: Cannot set properties of null (setting 'hostReady')`
- **影响**：任意局域网/中转对端**只需一帧**即可崩掉客机主进程（无需认证、无需房间码）。这正是工程师自述修复②新引入的回归。
- **建议修法**：`case 'ready'` 分支加空值防护（`if (!this.room) return;`），并**顺带审查 `routeGuest` / `routeHost` 全部分支**的 `this.room` 解引用；更稳妥的做法是在 `handleFrame` 外层加 `try/catch` 兜底，避免任何路由分支的异常崩掉主进程。
- **为何现有测试没抓到**：`test/pvp-session.test.js` 只在握手完成后发 `ready`，未覆盖"握手前收到 `ready`"这一路径。

#### 🟠 S-2（中危）`snap.ents[].path` 被敏感键护栏误杀 → 贪吃蛇蛇身折线无法传输

- **位置**：`main/pvp-protocol.js:534`（`validateEnvelope`）+ `:334-343`（`hasSensitiveKey` 递归扫描整个 `d`）
- **矛盾点**：`ENT_KEYS`（`:180`）明确包含 `'path'`，`validateEntity`（`:686` `case 'path'`）也专门实现了 `path` 数组校验；但信封层的敏感键护栏**递归扫描整个 `d`（含 `ents[]`）**，任何实体带 `path` 都被判 `sensitive` 整条丢弃。
- **设计依据冲突**：
  - `docs/PVP-DESIGN.md:719-720` 要求 `ents[]` 每条蛇 `{id, x, y, a, len, alive, score, path?}`，并明确"蛇身路径**不能**逐节发送：改发**折线关键点 + 固定节距**（`path: [x0,y0,x1,y1,…]` 最多 24 个点 + `len`）"。
  - `docs/PVP-DESIGN.md:373` 要求"`d` 中出现 `path`/… 任一 → **整条丢弃**"。
  - 实现按后者字面执行，导致前者要求的字段**永远无法上线**。
- **复现**：`consumeFrame(JSON.stringify({v:1,t:'snap',s:1,r:'AB2CDE',f:'h',d:{k:1,tick:1,t:1,ents:[{uid:1,id:1,x:1,y:1,path:[1,2,3,4]}]}}), ctx)` → `{ok:false, reason:'sensitive'}`，而 `validateEntity({uid:1,id:1,x:1,y:1,path:[1,2,3]})` 返回合法对象。
- **影响**：Batch 0 仅协议层，暂无游戏接入；但 Batch 2（贪吃蛇联机）会直接撞上——蛇身折线无法同步，等于"弹幕不同步"级别的功能缺失。
- **建议修法**（三选一，需与架构确认）：
  1. 参照 `recon.token` 的豁免机制，把豁免扩展为**路径级**：`snap` 类型下豁免 `d.ents[].path`（仅该层级）。
  2. 把蛇身折线字段**改名**（如 `poly` / `pts`），彻底避开敏感键名单。
  3. 把 `SENSITIVE_KEYS` 里的 `path` 收窄为只拦**顶层** `d.path`（但会削弱防误传能力，需评估）。
- **附带偏差（低）**：设计要求 `path` 最多 **24** 个点，实现 `isArr(value, 48)` 允许 **48** 个点（`main/pvp-protocol.js:687`）。偏宽松，建议对齐。

#### 🟠 S-3（中危）`proto` 版本不一致未返回 `E_PVP_VERSION`，`onGuestHello` 的 proto 分支是死代码

- **位置**：`main/pvp-protocol.js:523`（信封 `v`）、`:812` 与 `:823`（`hello` / `helloAck` 的 `d.proto`）；死代码在 `main/pvp-session.js:529` 与 `:603`
- **设计要求**：`docs/PVP-DESIGN.md` §2.5 —— "兼容策略：**不降级兼容**，任一不一致 → 拒绝联机（R-09）"；"拒绝路径：主机在 `hello` 阶段即返回 `err{code:'E_PVP_VERSION'}` 并关闭连接，**不进入房间状态机**"。
- **实际行为**：`proto` 不一致在**载荷校验阶段**就被 `reject('proto')` / `reject('version')` 拦下，计入非法配额、**静默丢弃**（不发任何帧、不关闭连接），要累计 10 条才断开。`pvp-session.js:529` 的 `d.proto !== PROTO_VERSION` 判断**永不成立**（`appVersion` 只校验格式故能到达，所以 appVersion 路径正常）。
- **证据**：裸 ws 客户端发 `proto=2` 的 hello → 主机**零响应**、`closeCode=null`、`badCount=1`；发信封 `v=2` 同样零响应。
- **影响**：未来 `proto=2` 的对端拿不到任何诊断信息（只看到连接"卡住"），且需发 10 条才被断开；违反 §2.5 的显式拒绝要求。
- **为何现有测试/冒烟没抓到**：`scripts/pvp-smoke.js` 的 [B] 项与 `test/pvp-session.test.js` **只测 `appVersion` 不一致**，未测 `proto` / 信封 `v` 不一致。
- **建议修法**：在 `validateEnvelope` / `validatePayload` 中把版本类拒绝（`version` / `proto`）标记为 `fatal` 或返回一个专门的 `code:'E_PVP_VERSION'`，让 `handleFrame` 走"发 `err{E_PVP_VERSION}` + 关闭连接 + 不进状态机"路径；或把版本校验从协议层上移到 `onGuestHello` 之前单独处理。

#### 🟡 S-4（低危）`metrics.mapId` 无字符集/白名单护栏，可把路径或 IP 写进 `records.json`

- **位置**：`main/pvp-protocol.js:595-597`（`validateMetrics` 的 `mapId` 分支仅 `isStr(value, 32)`）
- **成因**：`mapId` 只校验"字符串且 ≤32 字符"，因此 `C:\Users\huhang\secret`、`../../etc/passwd`、`192.168.1.5:45731` 全部通过。
- **攻击路径**：对端的 `result` 消息 metrics 会被本端存进战绩 —— `main/pvp-session.js:449-450`（`routeHost`）/ `:504-505`（`routeGuest`）把 `env.d.metrics` 赋给 `this.lastMetrics`，`finish()`（`:957-973`）再 `records.append({metrics: this.lastMetrics})`。因此**恶意对端可把任意 32 字符字符串（含路径/IP 片段）写进受害者的 `userData/pvp/records.json`**。
- **违反**：`docs/PVP-DESIGN.md:1247` 红线 —— "`MatchRecord` **不得**包含 IP、端口、文件路径、绝对目录、房间码"。键层面已守住（`PRIVACY_FORBIDDEN_KEYS` 全部未出现），但**值层面**可被绕过。
- **证据**：`validateMetrics({mapId:'C:\\Users\\huhang\\secret'})` 返回非 null；落盘序列化后检测到绝对路径与用户名。
- **为何现有测试没抓到**：`test/pvp-records.test.js:107-111` 只注入**键**（`path`/`ip`/`port`/`home`/`code`），未注入**值**（`mapId` 内含路径）。
- **建议修法**：`validateMetrics` 对 `mapId` 加严格字符集（如 `/^[A-Za-z0-9_-]{1,32}$/`），或直接用 `dungeon.MAP_IDS` 白名单（凭证侧 `verify` 已有 `opts.mapIds` 机制，records 侧缺失对应护栏）。

#### 🟡 S-5（低危）战绩 `id` 跨复读不稳定，且同 `ts`+`game` 的两局会撞 id

- **位置**：`main/pvp-records.js:112`（`get()` 对每条记录重新 `sanitizeRecord`）vs `:124`（`append()`）
- **成因**：`append()` 用 `fnv1a32(roomCode + ts + game)` 生成 id（`:60`）并返回；但 `get()` 读盘后**重新调用 `sanitizeRecord`**，此时 `roomCode` 已不在记录里（正确的隐私设计），于是 `seed` 退化为 `'' + ts + game` → **id 被重算**。
- **设计依据**：`docs/PVP-DESIGN.md:1237` —— `id: string; // fnv1a32(roomCode + ts + game)`。
- **证据**：
  - id 不稳定：`append()` 返回 `1af8df3c`，复读后变成 `7ee75a03`。
  - id 撞车：同 `ts` + 同 `game`、不同房间码的两局，复读后 id 均为 `afc1b7be`。
- **影响**：战绩唯一标识失效。以 `id` 为键的 UI/去重/引用会出错；两局不同对局可能被当作同一局。
- **为何现有测试没抓到**：`test/pvp-records.test.js:160` 只断言 id 格式 `/^[0-9a-f]{8}$/`，未断言**稳定性**与**唯一性**。
- **建议修法**：`get()` 复用已落盘的 `id`（若为合法 8 位十六进制则保留，不重算）；或给 `sanitizeRecord` 增加 `preserveId` 选项。隐私红线（房间码不落盘）仍可保持。

#### 附：超长帧 / 全局限流 fatal 后的胜负方向（记录，待架构确认）

- **位置**：`main/pvp-session.js:397` —— `this.finish('lose', result.code)`
- **行为**：对端发一条 5KB 超长帧（或全局限流超 3 次）后，**本端（受害者）被记为负**（`records.json` 写入 `outcome:'lose'`），同时 `badCount=0`。
- **对比**：同一文件中"连续 10 条非法"走 `this.finish('win', 'E_PVP_PROTOCOL')`（`:405`），即对端违规 → 本端判胜。
- **设计状态**：`docs/PVP-DESIGN.md:364` 只写"**立即断开连接**，不计入 10 条配额（防内存攻击）"，**未规定胜负方向**；`:375` 的"断开连接并判负"是针对 10 条配额场景。
- **评估**：方向与同文件另一条规则**不一致**，且可被滥用（对端故意发一条超长帧即可让受害者战绩记负）。建议与架构确认后统一为"对端违规 → 本端判胜"。**因设计未明确规定，本项列为"待确认"而非缺陷。**

### 4.2 测试代码 Bug

**无。** 8 条失败断言全部指向源码缺陷。

QA 自建探针在开发过程中曾出现 9 处**探针自身**的断言错误（已全部修正并复跑通过），如实记录以示区分：

| 探针自身错误 | 修正 |
|---|---|
| 用 `ws: null` 注入模拟 ws 缺失（`deps.ws \|\| lazyWs()` 会回落到真实 ws） | 改为子进程 patch `Module._load` |
| 断言 `reconAck state > 8192 → reason:'state'`（实际先撞信封 4096 上限 → `oversize`） | 改为记录实际行为（8192 护栏在 Batch 0 不可达） |
| 断言"限流不推进已有非法计数"时先发了合法帧（合法帧本就该清零） | 改为先打满限流、再累计非法、最后发被限流帧 |
| 断言 `pvp-ipc.js` 不含字符串"弹幕不同步"（该串出现在注释里） | 改为去注释后扫描 |
| 断言 `ws.optionalDependencies` 含 bufferutil（ws 8.x 实为可选 **peer**Dependencies） | 改为校验 `peerDependenciesMeta.*.optional` |
| 正则统计 IPC 通道数误伤 `E_PVP_*` 错误码（得 137） | 改为 `require('./main/constants.js').IPC` 计数（得 99） |
| 顶层 require 检测把文件头注释"顶层不 require('electron')"误判 | 改为去注释 + 零缩进判定 |
| 断言非地牢游戏不下发 `hostPubKey`（主机实际总是下发） | 改为断言总是下发 + 记录地牢额外强制 |
| DoS 探针用真实主机导致竞态（主机抢先完成握手） | 改为桩链路确定性复现 + 真实 ws 延迟发帧二次验证 |

### 4.3 环境问题

| 问题 | 归因 | 影响 |
|---|---|---|
| `npm test` 进程退出码非 0 | **本机安全策略拦截 `reg.exe`**（仅 stderr 提示 `PROGRAM BLOCKED BY SECURITY POLICY`），测试本身 **692/692 全绿** | 无。属任务说明中已声明的已知环境限制，**不计为源码缺陷** |
| `SAFE_DELETE_BULK_CONFIRM_REQUIRED` | 本轮验收**未触发**（未执行任何批量删除；临时目录用 `fs.rmSync` 逐个清理） | 无 |

---

## 五、遗留风险

| # | 风险 | 等级 | 说明 |
|---|---|---|---|
| R-1 | **绿色版 ZIP 与 NSIS 安装包均不支持联机** | 高（交付） | `scripts/package-zip.py` 不复制 `node_modules/ws`（有 `test/pvp-static.test.js:232-237` 守护）；`package.json` 的 `build.files` 不含 `node_modules`。当前行为是**优雅降级**（`E_PVP_NO_WS` + UI 置灰，不会崩溃），但用户拿到的交付物无法联机。属 T-B6-1，需在打包批次解决 |
| R-2 | **无 `package-lock.json`，`npm ci` 必失败** | 高（交付） | 根目录无 lockfile（也无 `npm-shrinkwrap.json`、无 `node_modules/.package-lock.json`）。CI/新环境无法用 `npm ci` 复现依赖树。修法见 3.7 |
| R-3 | `ws` 为手工 `npm pack` 解包安装 | 中 | 无 lockfile 佐证、无 npm 完整性校验；`node_modules/.package-lock.json` 缺失说明 `node_modules` 整体非 npm 正常产物。建议在干净环境重装一次并生成 lockfile |
| R-4 | **`coopFinishRun` 门禁未实现，凭证链路在 Batch 0 不闭环** | 中（范围） | `main/ipc.js` 无 `coopFinishRun` 分支；`PvpSession.consumePendingCred()` **零调用方**。设计 §7.4 / T-B4-3 要求在 `DUNGEON_ACTION` 前加该分支。属 Batch 4 范围（设计 `:1716` 明确 T-B4-3），**本批次不判为缺陷**，但需确保 Batch 4 不遗漏，否则 `pendingCred` 永远无消费者 |
| R-5 | `pvp.coopSettle` flag 在主进程**无任何强制点** | 中（范围） | 仅出现在 `pvp-config.js` / `store.js` 的 flag 白名单里，无消费点。设计 K-09 要求"关闭时合作模式**不结算**（明确提示'合作结算暂不可用'）"。同属 Batch 4 范围 |
| R-6 | 敏感键护栏深度上限 4 | 低 | `hasSensitiveKey` 超过深度 4 不再检测（设计声明，防恶意深层结构拖慢主进程）。实测深度 5 的 `token` 不会被拦。已有 `maxPayload`（17KB）与 4096/16384 字节上限兜底，风险可接受 |
| R-7 | `scheduleReconnect` 的 relay URL 拼接与首次连接不一致 | 低 | 首次连接用 `base.includes('?') ? '&' : '?'`（`pvp-session.js:256`），重连固定用 `?`（`:887`）。若 `relayUrl` 自带 query，重连 URL 会变成 `...?a=1?role=g&room=`。当前 `configSet` 只接受 `wss://` 且无强制无 query，实际触发概率低 |
| R-8 | 客机 `hello` 帧的信封 `r` 用占位 `'AAAAAA'` | 低 | `sendRaw` 在 `this.room` 为 null 时用 `'AAAAAA'`（`pvp-session.js:348`）。房间码校验在 `d.roomCode`，功能不受影响，但信封 `r` 与实际房间不符，协议卫生问题 |
| R-9 | `package.json` `engines.node: ">=22"` 与"Node 16/20 双兼容"目标不一致 | 低 | 代码已满足 16/20 静态兼容，但 engines 声明会阻止 npm 在 16/20 安装 |
| R-10 | 非法消息在未达 10 条配额前**不通知渲染层** | 低 | `handleFrame` 对非 fatal 的非法帧静默返回（`:407`）。设计未要求逐条通知，但调试体验较差 |

---

## 六、已验证通过的能力清单（供回归基线）

以下均已由 QA 探针独立确认，可作为后续批次的回归基线：

- 协议：体积上限（4KB / 16KB 双档 + fatal）、25 类线上类型白名单、仅本机伪类型 `coopSettle` 不上线、`seq` 严格递增、房间码字符集（剔除 `0 O 1 I`）、角色互斥、信封字段剥离、敏感键 10 个（递归 + 顶层豁免仅限 `recon.token`）、`hit{targetUid}`（旧字段 `targetId` 废弃）、`dmg` 越界拒绝而非 clamp、危险物 4 种类型 × 逐类型必填参数、19 个 ev kind 逐 kind schema、速率限制 5 档且限流不计入非法配额、10 条非法配额 + 合法清零、超长帧 fatal 不计入配额
- 凭证：Ed25519 签发/验签、11 字段固定顺序 canonicalize、10 字段篡改全拒、4 类 sig 篡改全拒、TTL 10min + ±60s 容差四边界、防重放（且失败/过期不污染 nonce）、客机自签伪造必拒、跨密钥拼接必拒、算法不匹配不崩溃、私钥/凭证零渲染层暴露、凭证单次消费
- 战绩：200 局裁剪（丢弃最旧）、9 键白名单、房间码只进哈希不落盘、`metrics` 键白名单、`opponent` 昵称规范化、6 类非法记录拒绝、落盘 → 全新实例复读一致
- flag：`enabled=false` 零 socket + 零 DOM 节点、`hazardsSync=false` 地牢不可用且无"弹幕不同步"降级、未配置中转互联网置灰 + 原文、ws 缺失 `E_PVP_NO_WS` + UI 置灰（子进程注入验证）、8 flag 默认 true 且只认 `=== false`、单实例 `E_PVP_BUSY`
- 零回退：`dungeon.js` / `windows.js` 与联机前 asar 基线**逐字节一致**、`tools.js` 的 `arguments` 写法不破坏静态契约、`DRAMA_VERSION` 无逻辑分支、IPC 99 通道 / 9 PVP / 18 `E_PVP_*`
- 静态：`main/pvp-*.js` 零 17 个 Node 18+/20+/22+ API、零 `Math.random`、零 `child_process`/`exec`/`spawn`/`eval`/`Function`、零顶层 `electron`/`ws` require；`renderer/**` 零 `fetch`/`new WebSocket`/`XMLHttpRequest`；`renderer/pvp/**` 零 `innerHTML`/`style=`/`<style>`/IPC 通道字符串/URL；6 个页面 CSP 均为 `connect-src 'none'` + `style-src 'self'`
- 双实例：握手全链路、appVersion 拒绝、房间码不匹配拒绝、房间已满、10 条非法 4002 + 判胜、9+1 清零、超长帧 1009、敏感键帧断开、心跳、两个自述修复有效性

---

## 七、复现命令

```bash
cd C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/buddy-desktop-pet

# QA 探针（6 份，共 467 条断言）
node qa-smoke/probe-protocol.js     # 149 条：协议校验边界
node qa-smoke/probe-credential.js   #  72 条：凭证安全
node qa-smoke/probe-records.js      #  38 条：战绩隐私
node qa-smoke/probe-flags.js        #  78 条：feature flag 与降级
node qa-smoke/probe-static.js       #  73 条：静态 / 零回退 / 依赖
node qa-smoke/probe-dual.js         #  57 条：双实例真实 ws（含 120s 看门狗）

# 既有测试与冒烟
npm test                           # 692/692（stderr 的 reg.exe 拦截为已知环境限制）
node scripts/pvp-smoke.js          # 10/10 PASS

# 单点复现 S-1（高危）
node -e "
const {PvpSession}=require('./main/pvp-session.js');const P=require('./main/pvp-protocol.js');
const s=new PvpSession({role:'guest',game:'xiangqi',mode:'duel',nick:'g',deps:{appVersion:'3.6.0'}});
s.attachLink({send(){},close(){},isOpen:()=>true,onMessage(){},onClose(){}});
s.state='handshaking';
s.handleFrame(P.encode('ready','AB2CDE','h',1,{ready:true}));
"
# → TypeError: Cannot set properties of null (setting 'hostReady')
```

---

## 八、智能路由判定

### 判定：**Engineer**

依据任务规则：*"若断言期望的是正确行为（匹配 PRD/设计）但得到错误输出 → 源码缺陷（发给 Engineer）。"*

本轮 8 条失败断言**全部**属于"断言符合设计、实际输出不符"，且 QA 已逐条排除自身测试错误（9 处探针自身错误已修正并复跑）。因此路由至 **Engineer**。

### 建议修复优先级

| 优先级 | 编号 | 缺陷 | 理由 |
|---|---|---|---|
| **P0** | S-1 | 握手前 `ready` 帧崩溃客机主进程 | 远程单帧 DoS，无需认证；且是修复②引入的回归 |
| **P1** | S-3 | `proto` 不一致未返回 `E_PVP_VERSION` | 违反 §2.5 显式要求；`onGuestHello` proto 分支为死代码；现有测试/冒烟均漏测 |
| **P1** | S-2 | `snap.ents[].path` 被敏感键误杀 | 设计 §4.3 明确要求的字段永远无法上线，会阻塞 Batch 2；需与架构确认修法（3 个选项） |
| **P2** | S-5 | 战绩 `id` 跨复读不稳定 + 撞 id | 唯一标识失效；现有测试只校验格式 |
| **P2** | S-4 | `metrics.mapId` 无字符集护栏 | 违反隐私红线的值层面；恶意对端可写入路径/IP 片段 |
| 待确认 | — | 超长帧 fatal 后本端判负 | 设计未规定方向，但与同文件 10 条配额规则不一致，需架构确认 |

### 建议同步补强的测试（避免同类漏测）

1. `test/pvp-session.test.js`：补"握手前收到 `ready`"（S-1）、"`proto` 不一致"与"信封 `v` 不一致"（S-3）。
2. `test/pvp-protocol.test.js`：补"`snap.ents[].path` 应放行"（S-2）；补 `path` 点数上限 24 的断言。
3. `test/pvp-records.test.js`：补"id 跨复读稳定"与"同 ts+game 不同房间码不撞 id"（S-5）；补"`metrics.mapId` 含路径/IP 应被拒"（S-4）。

### 不需要 Engineer 处理的事项

- `reg.exe` 沙箱拦截（环境问题，已知限制）
- `coopFinishRun` 门禁与 `pvp.coopSettle` flag 强制点未实现（**Batch 4 范围**，设计 `:1716` 明确）
- 绿色版 / NSIS 缺 ws（**T-B6-1 范围**，且已有静态断言守护当前事实）
- 缺 `package-lock.json`（**交付/环境事项**，修法已给主理人，QA 不自行改 lockfile）

---

*报告完 — 严过关（Yan），QA 工程师*
