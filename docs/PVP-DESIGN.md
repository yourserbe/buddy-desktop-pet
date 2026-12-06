# WorkBuddy 桌面宠物 · 联机对战系统架构设计

> **文档类型**：架构设计 + 任务分解（增量，对应 v3.6.0 联机对战）
> **基线版本**：v3.5.0 → **目标版本：v3.6.0**
> **需求权威**：`docs/PVP-PRD.md`（764 行）
> **本文档定位**：PRD 的技术落地。所有与 PRD 冲突之处，均在 §0 给出**实测证据**并说明处置。
> **事实核查方法**：全部结论均来自对仓库的实际读取/执行，证据格式为 `文件:行号`。

---

## 0. 事实核查结论（对 PRD 的验证与修正）

> 本节是本文档最重要的部分。**PRD 有 6 处结论被推翻或修正，5 处被补全**。
> 标记含义：✅ 核实无误 / ⚠️ 需修正 / ❌ 被推翻 / ➕ PRD 遗漏（新增约束）

### 0.1 汇总表

| # | PRD 说法 | 核实结果 | 证据 | 影响 |
|---|---|---|---|---|
| **F3** | Electron 20.16.0 → 主进程 Node 16.x，无全局 `WebSocket` | ⚠️ **部分错误**：实际运行时是 **Electron 30.5.1 / Node 20.16.0 / Chrome 124**；`package.json` 声明 `^20.16.0` 与 `node_modules/electron/dist` **不一致**。但"无全局 WebSocket"**成立** | `node_modules/electron/dist/version` = `30.5.1`；实跑 `electron.exe` 打印 `ELECTRON_VER=30.5.1 NODE_VER=20.16.0 CHROME_VER=124.0.6367.243 HAS_GLOBAL_WEBSOCKET=undefined`；`package.json:21` = `^20.16.0` | 结论（必须引入 `ws`）不变，理由需改写。Node 20 额外提供 `crypto.generateKeyPairSync('ed25519')`、`globalThis.crypto.subtle`、全局 `fetch`，**凭证方案因此可用非对称签名**（见 §5.5） |
| **F1** | 6 个测试文件硬编码断言 90 | ✅ **完全正确**，行号逐一吻合 | `test/companion.test.js:559`、`test/drama.test.js:171`、`test/game-increment.test.js:444`、`test/qa-behavior.test.js:585`、`test/customize-ipc.test.js:107`、`test/preload-channels.test.js:45` | 6 个文件必改 |
| **F1+** | （PRD 未提） | ➕ `test/preload-channels.test.js` 有 **3 条**断言，其中 **:37 断言 preload 内联表与 `IPC` `deepEqual`**（键值全等，不只键集合） | `test/preload-channels.test.js:37` `assert.deepEqual(extractInlineIPC(), IPC)`；`:21` 提取正则 `/const IPC = Object\.freeze\(\{([\s\S]*?)\}\);/`；`:25` 行格式正则 `^\s*([A-Z][A-Z0-9_]*):\s*'([^']+)',?\s*$` | 新增 9 通道必须**同时**改 `main/constants.js` 与 `preload/preload.js` 内联表，且**每行必须是 `KEY: 'value',` 格式**、表内不得出现 `});`（非贪婪正则会在首个 `});` 截断） |
| **F1++** | （PRD 未提） | ➕ `test/qa-behavior.test.js` 有一条**逐通道循环**：每个通道字符串必须以 `'channel'` 形式出现在 preload；**非 push 通道必须在 `main/ipc.js` 出现 `IPC.KEY`** | `test/qa-behavior.test.js:577-584`；push 集合在 `:575-577` | `PVP_EVENT` 是推送通道，**必须加入该 push 集合**；其余 8 个必须在 `main/ipc.js` 有 `handle(IPC.PVP_X, …)` |
| **F4** | `game.js` 可变步长 `steps = max(1, min(3, round(delta/16)))` | ✅ **完全正确** | `renderer/game/game.js:2097` `const delta = Math.min(50, now - lastTime)`；`:2099` `const steps = Math.max(1, Math.min(3, Math.round(delta / 16)))`；`:2100` 循环 `updateBattle()` | R-14 必做 |
| **F5** | `game.js` 16 处 `Math.random()`，列出 7 处战局 + 表现 | ✅ **处数正确（16）**，但 ➕ **PRD 漏了 `:1704`**（星空回收 `star.x = Math.random() * W`，属表现类） | 实测 16 处：1296/1297/1298/1299/1300（星空）、**1704（星空回收，PRD 漏列）**、1525、1551、1555、1557、1573、1577、1625/1626/1629（粒子）、1653 | 改造时 1704 归入表现流，不改 |
| **F4+** | （PRD 未提） | ➕ **6 处影响战局的 `Date.now()`** + **2 处必须同步改造的渲染读**，固定步长+种子化**仍不足以**保证确定性 | 战局写入/门禁 6 处：`game.js:1520` `shieldUntil = Date.now() + SHIELD_MS`、`:1613` 同、`:1616` `overdriveUntil`、`:1640` `Date.now() < battle.overdriveUntil`（影响射速）、`:1680`（影响受伤）、`:1724` `p.fireCd = Date.now() < b.overdriveUntil ? 4 : …`（**影响射击节奏**）。<br>**渲染读 2 处**：`:1896` / `:1897`（在 `drawBattle` 内，**不改战局但必须一起改**——它们拿墙钟与 `shieldUntil`/`overdriveUntil` 比较，若后者改 tick 而前者仍墙钟，HUD 剩余时间会错乱） | R-14/R-15 必须**额外**把这 **8 处**改为 `b.tick` 计数，否则"同种子+同输入 → 状态哈希相等"的单测**必然失败**。这是 PRD 的重大遗漏。**19 处 `Date.now()` 的完整四分类见 §0.3** |
| **K-02** | "波次推进是否依赖清场速度**待核实**" | ❌ **确认依赖清场——同种子方案在现状下失效**（team-lead 与产品经理均已独立复核） | `game.js:1740` `} else if (!b.enemies.length && !b.bossDead) {`；`:1746-1748` `if (b.mode === 'endless') { // 无尽模式永不结束：清完一波立刻排队下一波。 queueWave(); }`；敌机唯一移除条件 `:1783` `enemy.type === 'boss' || enemy.y < H + 50`；`queueWave()` 定义 `:1513`，`battle.wave += 1` 在 `:1515` | **R-17 是真实阻塞项**，必须改。**team-lead 裁决：新建联机专用生存对决模式**，单机战役与现有无尽模式零改动（见 §4.4） |
| **F8** | 贪吃蛇 `engine.mjs` 是数据层 | ⚠️ **需重大修正**：`engine.mjs`（177 行）**只有存档/皮肤/排名/结算**，**没有任何世界模拟**（无 `createWorld`/`step`/碰撞/食物/AI）。模拟全在 `snake-battle.js`（1142 行）且与 DOM/Canvas/音频/指针锁紧耦合 | `renderer/snake-battle/engine.mjs` 导出仅：`SAVE_KEY, SKINS, SKIN_BY_ID, MODES, AI_NAMES, createDefaultSave, normalizeSave, loadSave, writeSave, rankReward, percentile, rankTitle, applyMatch, purchaseSkin, equipSkin, leaderboard`；模拟函数在 `snake-battle.js`：`createSnake:241 / spawnFood:277 / initWorld:296 / decideAi:374 / updateSnake:417 / killSnake:490 / checkCollisions:506 / loop:769` | **不能"直接被主进程复用做权威模拟"**。若坚持主进程权威，需把 1142 行里的模拟抽成纯模块（高风险 + 主进程 ESM/asar 风险）。**本设计改为"主机渲染层权威"**（见 §1.4），与 PRD K-14 ④ 的"主机权威 = 主机渲染层权威"一致 |
| **F13** | 雷霆存档 `userData/game/save.json`；贪吃蛇 `localStorage` | ✅ 正确 | `main/game-progress.js:705` `path.join(dir, 'save.json')`；`renderer/snake-battle/engine.mjs:3` `SAVE_KEY = 'buddy-snake-battle.v1'` | 存档隔离方案见 §4.6 |
| **F12** | 复用 `main/store.js` | ⚠️ 需补：`FILE_KEYS` **只有 4 个键**，无 pvp；且 `write()` 会 `mkdirSync(dirname)`，子目录可用 | `main/store.js:32-37`（`settings/todos/index/userRoles`）；`:96` `fs.mkdirSync(path.dirname(target), { recursive: true })` | 需新增 `pvpRecords: 'pvp/records.json'` |
| **F15** | `finishRun` 入参约束 | ✅ 正确，但 ➕ **PRD 漏了 2 个入参** | `main/dungeon.js:735` kills 夹 200；`:738` rooms 夹 20；`:739-740` exp/coins 由主进程按 `map.reward` 推导；`:751` `loot.slice(0, 8)` + 逐条 `WEAPON_IDS/RARITY_IDS/GEAR_IDS/GEM_IDS/ITEM_IDS/RELIC_IDS/SKILL_IDS` 白名单；`:830-832` 奇物加成后截断 `MAX_RUN_EXP=1200 / MAX_RUN_COINS=800`；**➕ `:748` `p.chests`（夹 20）**；**➕ `:796` `p.equipSelection`** | 凭证字段必须覆盖 `chests`；`equipSelection` 由客人渲染层自报、主进程照旧校验 |
| **F15+** | （PRD 未提） | ➕ **`finishRun` 完全没有"是否真的打了一局"的状态门禁** | `main/dungeon.js:675` `act()` → `read()` → `switch` → `write()`；`:722-729` `enterMap` **不写任何"对局中"标记**；`:730` `finishRun` **不校验任何对局状态** | **凭证机制的威胁模型必须重新表述**（见 §5.5）。渲染层今天就能任意调 `dungeonAction('finishRun', {kills:200, cleared:true})` 刷资源——这是**既有的单机漏洞**，不是联机引入的 |
| **F15++** | （PRD 未提） | ➕ `finishRun` 还有**第二条奖励路径**：IPC 层把经验回写到桌宠养成档案 | `main/ipc.js:1151-1158` `if (p.action === 'finishRun' && Number(result.exp) > 0) result.profile = progressService(...).addExp(..., Math.min(500, exp))` | 凭证门禁若放在 IPC 层，天然同时覆盖这条路径（见 §5.5 决策） |
| **F16** | "六设施中只有宝箱是战斗内实体" | ⚠️ **表述有歧义，必须澄清**：大厅设施有 **6 个且其中就有一个叫 `chest`**（`openFacility('chest') → openChest()`）；战斗内另有独立的 `b.chest` 实体 | `renderer/dungeon/dungeon.js:1486-1495` `openFacility(id)`：`lab / wheel / chest / portal / smithy / shrine`；战斗内宝箱：`b.chest`（`:1657` 初始化 null、`:2344`、`:2367-2373` 开箱、`:2762-2770` 生成与触碰、`:2937` 绘制） | **两个"宝箱"必须区分**：大厅 `openChest()` **不同步**；战斗内 `b.chest` **要同步**。工程师极易同步错对象 |
| **F17** | `tryRevive` 现状 | ✅ 正确 | `renderer/dungeon/dungeon.js:1813-1822`（在 `b.loot` 找未使用的 `revive_totem`，标记 `used`，`fromPouch` 时调 `act('useItem')`，`hp = max(1, round(maxHp * reviveHpPct/100))`，`invuln = 1500`）；调用点 `:1846-1847` `if (b.hp <= 0 && tryRevive(b)) return; if (b.hp <= 0) void finishBattle(b, false);` | 合作"倒地"分支只能插在 `:1847` 之前，且**单机路径不得改**（见 §4.5） |
| **F18** | 地牢 `Math.random` 8 处；可变 dt | ⚠️ **实为 9 个调用点（8 行）**；dt 正确；`dungeon.js` 实测 **150,895 字节 ≈ 150KB**（K-14 描述准确） | `renderer/dungeon/dungeon.js`：`293 / 300 / 304 / 1645 / 1673 / 1674 / 1789 / 1942（同行两处）` = **9 个调用点**；`:23` `frameMax: 50`；`:3250` `const dt = Math.min(TUNING.frameMax, Math.max(0, ts - (lastTs || ts))) || 16`；`updateBattle(dt)` 在 `:2696` | 主机权威下随机只需主机一侧产生，**无需种子化/固定步长**（K-14 结论成立，见 §0.4 逐项核实） |
| **K-14** | **地牢不需要种子化、不需要固定步长改造**（与雷霆 K-01 本质不同）；要求架构阶段核实 5 项 | ✅ **结论成立，予以采纳**；5 项核实结果见 **§0.4**；但 ➕ **发现 2 个 PRD 未提及的实现障碍** | ① 敌机 `id` 是**怪物类型 id**（`dungeon.js:1643` `id: def.id \|\| ''`），**不是唯一实例 id**——同屏多只同类怪 id 相同，`hit{targetId}` 无法定位，必须新增 `uid`<br>② **敌方弹幕/危险区（`b.hazards`）必须同步**，否则客机无法躲避：`fireHazardBullet:1849`、Boss 技能 `fan:1861` / `zone:1865` / `beam:1884` / `fan:1891` 均对玩家造成伤害 | 采纳"不种子化/不固定步长"；但快照与事件划分必须按 §0.4 ① 重新设计（含 `uid` 与 hazards 事件化） |
| **F19** | `test/dungeon.test.js` 34 个测试；未知 action 不写脏数据 | ✅ **完全正确** | `grep -c '^test('` = **34**；`:639` `test('act tutorial / story 标记落盘，未知 action 拒绝且不写脏数据', …)`；`main/dungeon.js:988` `default: throw new Error('未知动作')` 位于 `write(save)`（`:990`）**之前** | K-12 缓解：**本设计对 `main/dungeon.js` 零改动**（见 §5.5） |
| **F11** | 入口沿用 `companion.js` → `tools.js` 链路 | ⚠️ **PRD §5.1 的"携带 `?mode=pvp` 参数"当前不可实现** | `main/tools.js:91` `function openTool(tool)` 只接受 tool id；`:114` `win.loadURL(def.url)` **无 query 支持**；`:96-99` 窗口已存在时**只 `focus()` 并直接 return**（query 会被忽略） | 需改造 `openTool` 支持 query + 已开窗口时的导航；否则"游戏窗已开→点联机对战"不会切到联机（见 §8 / T-B0-5） |
| **R-01** | 渲染层不得出现 `WebSocket` | ✅ 已有**两道**既有防线，比 PRD 预期更强 | ① 5 个游戏 HTML 的 CSP 均为 `default-src 'none'; … connect-src 'none'`（`renderer/{game,xiangqi,gomoku,snake-battle,dungeon}/*.html`）；② `test/qa-behavior.test.js:555-561` 静态扫描（但**只覆盖 5 个固定文件**：`renderer/panel/role-upload.js`、`renderer/panel/theme.js`、`renderer/shared/notices.js`、`main/user-roles.js`、`main/theme-service.js`） | R-01 验收需**新增**全量 `renderer/**` 扫描测试（现有扫描不覆盖新文件）。CSP `connect-src 'none'` 是运行时硬保证 |
| **R-02** | IPC 90 → 99 | ✅ 90 确认（键值均唯一） | 实测 `Object.values(IPC).length = 90`，`new Set(values).size = 90` | 见 §6 |
| **R-36** | 绿色版 ZIP 须含 `server/` 与部署说明 | ❌ **当前打包脚本无法满足，且 `ws` 不会进绿色版（硬阻塞）** | `scripts/package-zip.py:36-38` `APP_FOLDERS = ("main","preload","renderer")`、`APP_FILES = ("package.json","THIRD_PARTY_NOTICES.txt")`；`:39` `THREE_FOLDERS = ("build","examples/jsm")`；`add_app()`（`:89-113`）**只复制 three 的 package.json + build + examples/jsm，无任何通用 node_modules 复制**；docstring 明写"明确排除 test/ docs/" | ① `server/` 不在包内；② `docs/PVP-RELAY-DEPLOY.md` **被明确排除**；③ **`node_modules/ws` 不在绿色版内 → 绿色版联机功能将完全不可用**。既有代码已用 `lazyModule` 容忍缺依赖（`main/music-plugin.js:36-40`、`main/game-downloads.js:242`），说明绿色版确实不含 node_modules。**必须改 `package-zip.py`**（见 T-B6-1） |
| **K-04** | `ws` 纯 JS，打包无风险 | ⚠️ **需补两点** | ① NSIS：electron-builder 自动打包 `dependencies`，`ws` 会进 asar（`package.json:31-37` 的 `files` 是**追加**而非替换默认）；② `ws@8.x` 有 `optionalDependencies: bufferutil / utf-8-validate`（**原生模块**），若被安装会破坏打包 | 安装必须 `--omit=optional`（或加 `.npmrc`），并在打包前断言 `node_modules/bufferutil` 不存在 |
| **R-02/PVP_EVENT** | `PVP_EVENT` 主进程→渲染推送 | ❌ **走现有 `emit()` 永远到不了游戏窗口** | `main/ipc.js:161-165` `emit()` → `activeWinMgr.send()`；`main/windows.js:516-533` `send()` 的 `else` 分支**一律 `sendToPanel()`** | **PVP_EVENT 不得走 `emit()`/`winMgr.send()`**。必须由联机会话直接持有发起窗口的 `WebContents`（取自 `PVP_HOST_START`/`PVP_JOIN` 的 `event.sender`）并 `sender.send(IPC.PVP_EVENT, …)`。**`main/windows.js` 零改动**（见 §5.3） |
| **R-53** | 主机 HMAC-SHA256 签发凭证，客人凭凭证结算 | ❌ **HMAC + 共享密钥方案在本架构下不成立** | 见 §5.5 完整论证 | 改为 **Ed25519 非对称签名 + 密钥材料全程不出主进程**（见 §5.5） |
| **F7** | 象棋/五子棋 `engine.mjs` 纯函数 | ✅ 正确，但 ➕ **规则与 AI 同模块** | `renderer/xiangqi/engine.mjs` 同时导出 `initialBoard / isLegalMove / applyMove / gameResult / legalMoves / allLegalMoves` **和** `chooseMove / evaluate`；`renderer/gomoku/engine.mjs` 同理（`checkWin / isDraw` + `chooseMove / evaluate / candidateMoves`）。AI 隔离 = **module Worker**：`renderer/xiangqi/xiangqi-worker.js`、`renderer/gomoku/gomoku-worker.js` | 联机模式下必须**同时**门禁：① `xiangqi.js:163` `if (state.side === BLACK) requestAi();`；② `xiangqi.js:177-180` `new Worker(...)`；③ `gomoku.js:68-70` `requestAi()`；④ **`gomoku.js:84 hint()` 在主线程直接调 `chooseMove`**（联机必须禁用）。`worker-src 'self'` 仅存在于 xiangqi/gomoku 的 CSP |
| **F10** | 象棋已有单机悔棋 `xiangqi.js:213 undo()` | ✅ 正确；➕ 五子棋悔棋有 **AI 专属分支** | `renderer/xiangqi/xiangqi.js:213`；`renderer/gomoku/gomoku.js:83` `if (snap && snap.player === AI && state.history.length) snap = state.history.pop();` | 联机悔棋必须走**独立回滚路径**，不得复用含 AI 分支的 `undo()`（见 §4.2） |
| **—** | （PRD 未提） | ➕ **CSP `style-src 'self'` 禁止内联样式** | 5 个游戏 HTML 均为 `style-src 'self'`（无 `unsafe-inline`） | 联机 UI 只能用外部 CSS + `el.style.x = …`（CSSOM 不受 CSP 限制）；**不得**用 `style="…"` 属性或 `<style>` 块 |
| **—** | （PRD 未提） | ➕ 测试基线实测 | `npm test` → `# tests 600 / # pass 600 / # fail 0` | 600/600 基线确认 |

### 0.2 未发现问题的项（已核实，结论与 PRD 一致）

- `main/constants.js:9` `IPC` 现有 90 通道，键值唯一，命名规范 `namespace:action`（小写驼峰）。
- `main/dungeon.js` 头部铁律注释（`:5-10`）与 F14 一致：数值单一事实源在主进程，战斗判定在渲染层，奖励结算在主进程。
- `main/dungeon.js:537` `evaluateAchievements(save, killsRun)` 为成就唯一入口，`:844` 在 `finishRun` 内调用；17 项成就定义在 `ACHIEVEMENTS`（`:1040` 导出）。
- 地牢 6 张地图、Boss、宝箱、`maxMobs` 等均在主进程 catalog（`main/dungeon.js` `state()`）。
- `renderer/dungeon/art.js`（1183 行）为唯一造型绘制源。
- `main/store.js:54` `createStore(userDataDir)` + `:455-456` 导出 `FILE_KEYS / createStore`。
- 5 款游戏均已是 tool 窗口（`main/tools.js:16-31` `TOOLS` 含 `game / dungeon / xiangqi / gomoku / snake-battle`），且均在 `main/companion.js:123-144` 注册为 `kind: 'tool'` 卡片。
- `renderer/shared/` 现有 `notices.js`、`ui.js`，可放共享联机 UI 模块。
- `buddy://app/` 协议对 `.js`/`.mjs` 返回 `mimeType: 'text/javascript'`（`main/index.js:157-159`），`renderer/` 下新增目录**无需改协议**；`resolveRendererFile`（`:91-111`）对 `RENDERER_ROOT` 内的任意相对路径放行，并保留路径穿越守卫（`:145-147`）。

### 0.3 `renderer/game/game.js` 全部 19 处 `Date.now()` 的四分类（固定步长改造的完整性清单）

> **为什么必须完整分类**：R-14 把逻辑改为固定 60Hz 步长后，任何仍读墙钟的战局逻辑都会让"同种子 + 同输入"失效。
> 下表是**穷举**结果（`grep -n "Date\.now()"` = 19 处），工程师改造时以此为 checklist，**不得遗漏**。

| 类别 | 行号 | 代码 | 影响 | 联机改造要求 |
|---|---|---|---|---|
| **A. 战局写入**（3 处） | `1520` | `battle.shieldUntil = Date.now() + SHIELD_MS` | 神盾机甲每波自动护盾的**结束时刻** | **必须**改为 `b.tick + shieldTicks` |
| | `1613` | `b.shieldUntil = Date.now() + SHIELD_MS` | 拾取护盾道具的**结束时刻** | 同上 |
| | `1616` | `b.overdriveUntil = Date.now() + OVERDRIVE_MS` | 超频道具的**结束时刻** | **必须**改为 `b.tick + overdriveTicks` |
| **B. 战局门禁**（3 处） | `1640` | `const overdrive = Date.now() < battle.overdriveUntil` | `firePlayer` 射速分支 | **必须**改为 `b.tick < battle.overdriveUntil` |
| | `1680` | `if (battle.shieldHp > 0 && Date.now() < battle.shieldUntil)` | `hitPlayer` 是否扣血 | 同上 |
| | `1724` | `p.fireCd = Date.now() < b.overdriveUntil ? 4 : Math.max(6, 15 - lv)` | **射击节奏**（超频时 4 tick，否则 6~15） | 同上 |
| **C. 渲染读**（2 处） | `1896` | `const overdrive = Date.now() < battle.overdriveUntil` | `drawBattle` 内的特效判定，**不改战局** | **必须一起改**——否则拿墙钟与 tick 值比较，HUD/特效会错乱 |
| | `1897` | `const shieldOn = b.shieldHp > 0 && Date.now() < battle.shieldUntil` | 同上 | 同上 |
| **D. 纯 HUD / 上报**（4 处） | `2019` | `超频 ${(b.overdriveUntil - Date.now())/1000}s` | 剩余时间文案 | 可保留墙钟，但**建议**改 tick 以与实际逻辑一致 |
| | `2078` | `if (Date.now() < battle.overdriveUntil) buffs.push('overdrive')` | `syncBattleUi` 的 `data-buffs`（**真机冒烟依赖此值**） | 同上 |
| | `2079` | `if (battle.shieldHp > 0 && Date.now() < battle.shieldUntil) buffs.push('shield')` | 同上 | 同上 |
| | `2796` | `overdrive: Date.now() < battle.overdriveUntil` | 结算上报字段 | 可保留墙钟 |
| **E. 非战斗**（7 处） | `232` `310` `317` `330` `456` `496` `779` | 服务器时间偏移、首页/图鉴动画、预览 | **不参与战斗** | **不动**（不在联机改造范围） |

**换算规则**：`SHIELD_MS = 9000`、`OVERDRIVE_MS = 3000` → `shieldTicks = Math.round(9000 / (1000/60)) = 540`、`overdriveTicks = Math.round(3000 / (1000/60)) = 180`。**必须用 `Math.round` 而非截断**，且换算常量集中在 `battle` 初始化处，禁止散落。

> **⚠️ 对产品经理建议的补正**：PM 与 team-lead 都把 `:1896 / :1897` 归入"影响战局"。**实测它们在 `drawBattle` 内，只读不写，不改变战局**。但它们**仍然必须改**——理由不是"影响战局"，而是"改完 A/B 类后比较语义会错乱"。这个区别很重要：它意味着改造清单是 **8 处（A+B+C）**，而不是 6 处或 8 处"战局"。

### 0.4 K-14 五项核实（地牢合作，逐项结论 + 证据）

> PRD K-14（`docs/PVP-PRD.md:764`）要求架构阶段核实 5 项。**结论：PRD"地牢不需要种子化、不需要固定步长改造"的判断成立，本设计予以采纳。**
> 理由：雷霆是**各自模拟**（双端各跑一份完整战局），公平性必须靠确定性保证；地牢是**主机权威**（客机不生成怪物、不判死亡、不改血量），双端一致性由**主机快照**保证，随机只需主机一侧产生。因此地牢**不需要** `mulberry32`、**不需要**固定步长累加器、**不需要** tick 化计时——这与雷霆 K-01/K-02 的改造性质完全不同。
> **但核实过程中发现 2 个 PRD 未提及的实现障碍**（见 ① 与 ④），必须纳入设计。

#### ① `updateBattle(dt)` 中哪些状态可序列化进 15Hz 快照、哪些必须事件化；子弹是否需同步

`updateBattle(dt)` 在 `renderer/dungeon/dungeon.js:2696`。实体状态全在 `b.*`。**结论：分三类。**

**A 类 — 可序列化进 15Hz 快照（动态、连续变化）**

| 实体 | 快照字段 | 依据 |
|---|---|---|
| 敌机 `b.enemies[]` | `uid`（**新增**）、`x`、`y`、`hp`、`maxHp`、`dead`、`flash`、`chargeState`、`chargeTime`、`chargeAngle`、`dashTime`、`dashAngle`、`poisoned` | `makeEnemy`（`:1638-1647`）返回的对象字段 |
| 玩家（客机自己的） | `x`、`y`、`hp`、`maxHp`、`invuln`、`attackCd` | `b.player`（`:1700`）+ `b.hp`/`b.maxHp` |
| 队友（主机视角的客机） | 同上 | 主机需渲染客机 |
| 房间状态 | `room`、`doorOpen`、`bossHp`、`bossMaxHp`、`bossPhase2`、`bossEnraged` | `spawnRoom`（`:1651-1657`） |
| 战斗内宝箱 `b.chest` | `x`、`y`、`big`、`opened` | `:2762-2763`（**注意：不是大厅 `openChest()`**） |

**➕ 障碍 1（PRD 未提）：敌机 `id` 不是唯一实例 id。**
`makeEnemy`（`:1643`）写的是 `id: def.id || ''`——即**怪物类型 id**（如 `'slime'`），同屏多只同类怪 **id 完全相同**。PRD K-14 ① 假设"敌机 id"可用于快照与命中上报，**该假设不成立**。
→ **必须新增 `uid`**（主机分配的房间内单调递增整数）。PRD 假设的 `hit{targetId}` **必须改为 `hit{targetUid}`**，快照同样用 `uid`；`id` 保留为类型 id 供 `art.js` 选造型。

**B 类 — 必须事件化（离散、一次性、不可丢失）**

| 事件 | 载荷 | 为什么不能只靠快照 |
|---|---|---|
| `mobSpawn` | `uid`、`id`、`x`、`y`、`hp`、`maxHp`、`isBoss` | 快照帧间可能跳过生成瞬间；客机需按 `uid` 建实体 |
| `mobDead` | `uid`、`killerRole` | 死亡是离散事实；漏一帧会导致"尸体不消失" |
| `roomCleared` / `doorOpen` | `room` | 门的状态决定能否通行 |
| `bossSpawn` / `bossDead` | `uid`、`id` | Boss 阶段切换不可丢 |
| `chestSpawn` / `chestOpen` | `x`、`y`、`big`、`byRole` | 战斗内 `b.chest` |
| `playerDowned` / `playerRevived` / `playerLeft` | `role`、`hp` | 合作倒地机制 |
| `playerHit` | `role`、`dmg` | 客机需要受伤反馈 |

**C 类 — 不同步（纯表现 / 客机本地）**

| 项 | 理由 |
|---|---|
| `b.effects`（飘字、刀光、爆炸） | 纯表现，双端各自生成 |
| `b.floats` / 粒子 | 同上 |
| `b.timers`（`hot` / `whirlwind`） | 表现层增益 |
| **客机自己的子弹 `b.bullets`** | 客机本地渲染 + 本地命中判定，命中以 `hit` 上报（见 ②） |

**➕ 障碍 2（PRD 未提，也是本项最关键的结论）：敌方弹幕/危险区 `b.hazards` 必须同步，否则客机无法躲避。**
PRD K-14 ① 只问"子弹是否需同步"，隐含假设是"不需要"。**这个假设只对客机自己的子弹成立，对敌方弹幕不成立。**
证据：`fireHazardBullet`（`:1849`）与 Boss 技能（`useBossSkill`，`:1855-1895`）往 `b.hazards` 推入 5 类危险物，**全部对玩家造成伤害**：

| 类型 | 字段 | 运动 | 同步方式 |
|---|---|---|---|
| `bullet` | `x, y, angle, speed, radius, dmg, life` | **匀速直线** | **事件化**（生成时发一次，客机按 `angle`+`speed` 本地推进） |
| `fan` | `x, y, angle, radius, spread, warn, life, dmg` | 静止 + 预警 | **事件化** |
| `zone` | `x, y, radius, warn, life, dmg` | 静止 + 预警 | **事件化** |
| `beam` | `x, y, angle, rot, length` | 匀速旋转 | **事件化**（客机按 `rot` 本地推进） |

→ **设计结论**：5 类危险物**全部事件化**（生成时下发初始参数，客机本地按确定性规则推进，到 `life` 结束）。这样**不需要** 15Hz 同步弹幕，**节省带宽且客机可躲避**。客机判定自己是否被击中（本地），受伤结果以 `playerHit` 由主机权威裁决。
→ 客机自己的子弹 `b.bullets` **不同步**（客机本地渲染 + 上报命中）。

#### ② 客机本地预测范围：仅自身移动，还是含自身子弹

**结论：预测范围 = 自身移动 + 自身子弹（子弹仅本地表现），命中以上报为准。**

| 项 | 是否预测 | 说明 |
|---|---|---|
| 自身移动（`x`/`y`） | ✅ 预测 | 输入立即生效；收到主机快照后若偏差 > 阈值则回滚 |
| 自身子弹 `b.bullets` | ✅ 预测（**仅本地表现**） | 客机本地生成/推进/渲染，保证手感；**不参与权威判定** |
| 自身命中 | ✅ 本地判定 + 上报 | `hit{uid, dmg, kind}` → 主机裁决血量 |
| 怪物位置 | ❌ 不预测 | 100 ms 插值 |
| 怪物 AI / 攻击 | ❌ 不预测 | 主机权威，客机只渲染 |
| 危险物 `b.hazards` | ⚠️ 半预测 | 按主机下发的初始参数本地推进（确定性运动），命中由主机裁决 |
| 自身 HP | ❌ 不预测 | 主机权威（受伤以 `playerHit` 为准） |

**理由**：子弹若不预测，客机开火会有 RTT 延迟的"卡顿感"（高延迟下尤其明显）；而子弹的**权威效果**（怪物掉血）本就由主机裁决，所以本地预测子弹不破坏主机权威。

#### ③ 刺客暴击（`dungeon.js:1789`）等客机侧随机若在客机本地计算并上报伤害，是否可被滥用；是否破坏主机权威

**结论：不破坏主机权威；存在有限的数值夸大空间，但本次不做反作弊（PRD 已明确），且该风险不高于单机现状。**

证据链：
- `attack(b, aim)`（`:1782`）→ `const dmg = weaponDamage(b)`（`:1788`）→ `if (cls && cls.id === 'assassin' && Math.random() < pi.pct) dmg *= 1 + pi.pct`（`:1789`）→ `hitEnemy(b, e, dmg)`（`:1800`）。
- `weaponDamage(b)` 读的是**客机自己的** `activeWeapon` / `currentClass()` / `passiveInfo` / `catalog` / `save.upgrades.weapon` / `b.bonus` / `b.buffs`（全部来自客机自己的存档与主进程 catalog）。
- `hitEnemy(b, e, dmg)`（`:1730`）：`e.hp -= dmg`；`e.dead = true` 时 `b.kills += 1`。

**主机权威是否被破坏**：**否**。客机只上报"我对 `uid` 造成了 `dmg`"，**怪物血量 `e.hp`、死亡判定 `e.dead`、击杀计数 `b.kills` 全部由主机的 `hitEnemy` 权威维护**。客机无法让怪物"凭空死亡"，也无法让主机接受一个不存在的 `uid`。

**可被滥用的范围（诚实表述）**：
- 客机可以**每发都按暴击上报**（把 `Math.random() < pi.pct` 变成恒真），伤害上界为 `基础 × (1 + pi.pct)`，`pi.pct` 由主进程 catalog 限定。
- 客机可以**直接上报任意 `dmg`**（协议层无签名）。协议校验只做 `dmg ∈ [1, 9999]` 整数，**超限整条丢弃**。
- **影响面**：客机夸大伤害 → 团队总击杀变高 → **双方**的 `exp`/`coins` 都变高（因为按团队总击杀各自推导）。但**客机自己的存档本就可以在单机模式下自刷**（见 §0.1 F15+），所以**联机并未给客机带来新的收益能力**；受害方只有"合作队友的收益被间接抬高"，且该收益受 `MAX_RUN_EXP=1200` / `MAX_RUN_COINS=800` / `kills ≤ 200` 三重截断。
- **不做反作弊**（PRD 明确）：不引入伤害签名、不引入客机主进程对伤害的二次校验。理由：反作弊需要客机主进程持有权威数值并拒绝渲染层上报，而**渲染层在单机模式下本就拥有全部伤害计算权**（`main/dungeon.js` 铁律"战斗判定在渲染层"），强行反作弊等于推翻既有架构。

**设计要求（写入 §4.5）**：
1. `hit` 消息**只携带** `{k, targetUid, dmg, kind}`，**不携带**任何"是否暴击"标记（避免暗示服务器认可暴击）。
2. `dmg` 上限 9999，**超限整条丢弃**（不 clamp，不计数）。
3. 结算页**不得**出现"防作弊""公平竞技"文案；伤害占比仅作展示。
4. 若未来要做反作弊，正确方向是**客机主进程签发"本局装备快照"**（把 `weaponDamage` 的输入从渲染层移到主进程），而非在协议层加校验——列为后续项，不在本次范围。

#### ④ 主机权威与"战斗判定在渲染层"铁律的衔接：确认不存在"主机渲染层直接写客机存档"的路径

**结论：确认不存在。** 完整路径审计：

| 环节 | 执行者 | 能否触及客机存档 |
|---|---|---|
| 权威模拟（怪物/血量/房间/Boss/`b.chest`） | **主机渲染层** | ❌ 主机渲染层无任何文件写权限（`sandbox: true` + contextBridge 白名单）；且**运行在主机机器** |
| 凭证签发 | **主机主进程**（Ed25519 私钥，仅内存） | ❌ 只产出签名字符串 |
| 凭证传输 | WebSocket | ❌ 协议**无任何"发放资产/写存档"消息类型**（见 §2.2 全量清单） |
| 凭证验签 | **客机主进程**（pin 主机公钥） | ❌ 只读校验 |
| **结算落盘** | **客机主进程** → `svc.act('finishRun', …)` | ✅ **唯一写入点，在客机自己的机器、自己的主进程、自己的 `main/dungeon.js`** |
| `loot` / `equipSelection` | 客机渲染层提供 → **客机主进程**白名单校验 | ✅ 客机自己校验 |

**关键点**：主机渲染层**不持有**客机的任何句柄；主机主进程**不持有**客机文件路径；凭证只是"允许客机结算"的**许可**，**不含任何资产数据**。客机的 `exp`/`coins` 由**客机自己的** `main/dungeon.js` 按 `map.reward` 推导并截断（`:739-740`、`:830-832`），主机的数值**无法直接注入**。
→ 与 §5.5 的威胁模型一致：**能防主机注入装备/金币；不能防主机虚报击杀数（但收益有三重截断上限）。**

#### ⑤ `art.js` 作为唯一造型绘制源，双端绘制一致性是否只需同步实体状态

**结论：是。`art.js` 已验证为纯绘制模块，同步实体状态即可保证双端造型一致，`art.js` 零改动。**

证据：
- 导出 **6 个纯绘制函数**，全部以显式参数入参、无模块级可变状态：
  `drawFacility(ctx, id, x, y, s, color, time):415`、`drawHero(ctx, x, y, r, opts):446`、`drawMonster(ctx, id, x, y, r, opts):819`、`drawBoss(ctx, id, x, y, r, opts):1029`、`drawChest(ctx, x, y, size, big, opened, time):1105`、`drawAlly(ctx, a, time):1156`
- **`Math.random` 出现次数 = 0**（实测 `grep -c` = 0）→ 绘制完全确定，无随机造型。
- **无模块级可变状态**：顶层只有 `const TAU`（`:16`）与 5 个 `Object.freeze` 常量表（`FACILITIES:400`、`MONSTERS:794`、`MONSTER_COLORS:801`、`BOSSES:1010`、`BOSS_COLORS:1015`）→ 造型数据是**冻结的静态表**。
- **无 `import`**（实测 0 处）→ 不依赖渲染层其它模块，无隐式共享状态。

**设计推论**：
- 双端造型一致**只需**同步"实体类型 id + 位置 + 半径 + 少量 `opts`（如 `flash`/`dead`）"。快照里**不需要**传 `glyph`/`color`/`name`/`atk`/`speed`/`ai`/`radius`——这些都由**主进程 catalog**（`main/dungeon.js` 的 `state()`）按类型 id 双端各自查表得到，**单一事实源不变**。
- 快照体积因此大幅下降：每只怪约 `{uid,id,x,y,hp,mhp,st}` ≈ 45 字符；`maxMobs: 11` → 约 **500 B/帧**，远低于 16 KB 上限。
- `art.js` **零改动**（保持"唯一造型绘制源"铁律），也**不得**在合作模式引入第二套绘制分支。

---

### 0.5 一句话总结：本次设计的三个"反直觉"结论

1. **Electron 实际是 30.5.1 / Node 20**，不是 PRD 说的 20/Node 16。结论（引入 `ws`）不变，但**凭证方案因此可以用 Ed25519 非对称签名**，而 PRD 的 HMAC 共享密钥方案**在架构上无法成立**。
2. **"主机权威"必须读作"主机渲染层权威"**。贪吃蛇与地牢的模拟代码 100% 在渲染层且与 DOM 深度耦合，`engine.mjs` 不是模拟器。把模拟搬进主进程是**高风险重写**，且会撞上主进程 ESM/asar 打包问题。主进程只做**传输 + 校验 + 中继**。
3. **凭证机制挡不住"客人自己刷"**——因为渲染层今天就能直接调 `finishRun`（既有单机漏洞）。凭证的真实价值是：**让客机渲染层无法伪造"合作对局"，并把合作结算的数值来源从渲染层移到主机签发 + 客机主进程验证**。本设计据此重新界定威胁模型，并给出"零改动 `main/dungeon.js`"的实现路径。

---

## 1. 实现方案与框架选型

### 1.1 核心技术挑战

| # | 挑战 | 难点 | 本设计对策 |
|---|---|---|---|
| C1 | 主进程无 WebSocket 能力 | Electron 30/Node 20 无全局 `WebSocket`（实测 `undefined`）；渲染层 CSP `connect-src 'none'` 且 preload 白名单禁止 | 引入 `ws`（唯一新增依赖），网络 I/O 全部在主进程 |
| C2 | 两套网络形态（局域网直连 / 互联网中转） | 双传输栈 = 双份实现 + 双份测试矩阵 | **统一 WebSocket**：局域网时主进程内起 `ws.WebSocketServer`，中转时用 `ws.WebSocket` 客户端；**信封、校验、房间状态机完全共用** |
| C3 | 雷霆战机同种子公平 | 现状**四重**不确定性：可变步长（`game.js:2099`）、16 处 `Math.random`、**8 处必须 tick 化的 `Date.now()`**（§0.3）、**波次依赖清场（`game.js:1740`）** | **新建联机专用生存对决模式**：固定 60Hz 累加器 + 双流种子化 PRNG + tick 化计时 + tick 驱动波次 + 同屏上限；**单机战役与现有无尽零改动**（§4.4） |
| C4 | 贪吃蛇/地牢实时同步 | 模拟代码与 DOM 耦合，无法在主进程复用 | **主机渲染层权威** + 15Hz 快照 + 客机预测/插值；主进程做中继与入站校验 |
| C5 | 地牢合作结算防伪造 | PRD 的 HMAC 共享密钥方案不成立（§5.5） | **Ed25519 临时密钥对 + 主机签名 + 客机主进程验签 + 凭证不入渲染层** |
| C6 | IPC 90→99 与 6 个断言文件 | `preload-channels.test.js` 要求内联表**键值全等** + **使用集合全等**；`qa-behavior` 要求 push 集合登记 | §6 给出逐条清单与必须同步修改的断言位置 |
| C7 | PVP_EVENT 推送路由 | `winMgr.send()` 的 `else` 分支一律发到面板窗（`windows.js:531`） | 会话直接持有 `event.sender`，绕过 `winMgr` |
| C8 | 绿色版打包 | `package-zip.py` 不复制通用 `node_modules`，`ws` 会缺失 | 改脚本 + `ws` 惰性 require + 缺失时联机入口降级 |
| C9 | 局域网发现 | Windows 防火墙首绑提示；UDP 广播仅达本子网 | UDP 广播 + 组播双通道 + 手动 IP 兜底 + 首次绑定前的防火墙提示文案 |

### 1.2 传输层选型结论

**结论：统一 WebSocket，引入 `ws@^8.18.0` 作为唯一新增运行时依赖。**

| 方案 | 结论 | 理由 |
|---|---|---|
| **`ws`（WebSocket）** | ✅ **采用** | ① 唯一能在 Electron 30/Node 20 主进程提供 WS 的成熟方案；② 局域网（进程内 `WebSocketServer`）与中转（`WebSocket` 客户端）**共用一套信封/校验/状态机**；③ `wss://` 可直接置于 nginx/Cloudflare 之后复用 Let's Encrypt，部署门槛低；④ 纯 JS，无原生模块（前提：排除可选原生依赖，见 §1.3） |
| 自研 RFC6455 | ❌ 排除 | 握手/分片/掩码/控制帧边界 bug 风险高，代码量大且无测试收益 |
| 裸 TCP + TLS | ❌ 排除 | 需自行处理 TLS 与代理穿透；与"用户填 `wss://` 地址"的产品预期不符；NAT 穿透更差 |
| `net`/`dgram` 自定义可靠层 | ❌ 排除 | 需自建重传/有序/拥塞，等于重写 TCP |
| 渲染层直连 WebSocket | ❌ 排除 | 违反 R-01；CSP `connect-src 'none'` 会直接拦截；且渲染层无法安全持有房间密钥 |
| WebRTC | ❌ 排除 | 需 STUN/TURN，用户无服务器；信令仍需服务器；SDK 体积与复杂度远超收益 |
| 复用现有 `drama-sync.js`（WebDAV） | ❌ 排除 | WebDAV 是请求/响应语义，无服务端推送，实时性不可接受 |

### 1.3 新增依赖清单

```json
{
  "dependencies": {
    "axios": "^1.12.2",
    "crypto-js": "^4.2.0",
    "three": "0.160.1",
    "ws": "^8.18.0"
  }
}
```

| 依赖 | 版本 | 用途 | 打包注意 |
|---|---|---|---|
| `ws@^8.18.0` | 8.x | 主进程 WebSocket 服务端（局域网）+ 客户端（中转） | ① **安装必须 `npm i ws --omit=optional`**，避免 `bufferutil`/`utf-8-validate` 原生模块进入打包；② 打包前断言 `node_modules/bufferutil` 与 `node_modules/utf-8-validate` 不存在；③ 绿色版需改 `scripts/package-zip.py` 显式复制 `node_modules/ws`（§0.1 R-36） |

**为什么不需要其它依赖**：

| 需求 | 用什么 | 为什么不用第三方 |
|---|---|---|
| 种子化 PRNG | 自写 `mulberry32`（约 10 行） | 需求只要 32 位种子 + 可复现；`seedrandom` 体积与许可都不划算 |
| Ed25519 签名 | Node 内置 `node:crypto`（`generateKeyPairSync('ed25519')`、`sign/verify`） | 实测 Electron 30 主进程可用（`HAS_ED25519=function`）；零依赖 |
| HMAC/哈希 | Node 内置 `node:crypto` | — |
| UDP 发现 | Node 内置 `node:dgram` | 实测可用（`HAS_DGRAM=function`） |
| 房间码随机源 | `crypto.randomBytes` | — |
| 状态哈希 | 自写 FNV-1a（32 位） | 只需"是否一致"的校验，不需要密码学强度 |
| 插值 | 自写线性/角度插值 | 约 20 行 |
| 中转服务器 | 单文件 Node + `ws` | 与客户端同依赖，不引入新生态 |

### 1.4 架构模式与"权威端"定位（关键决策）

**架构模式：主进程为受控边界的分层架构（延续现有 `drama-sync.js` / `dungeon.js` 模式），渲染层为纯视图 + 本地模拟。**

```
┌─────────────────────────────────────────────────────────────────┐
│ 渲染层（sandbox: true / contextIsolation: true / CSP connect-src 'none'）│
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────────────┐  │
│  │ renderer/pvp │  │ 各游戏联机   │  │ 主机渲染层权威模拟    │  │
│  │ 大厅/房间 UI │  │ 适配器       │  │ （贪吃蛇 / 地牢 主机）│  │
│  └──────┬───────┘  └──────┬───────┘  └───────────┬───────────┘  │
│         └─────────────────┴──────────────────────┘              │
│                     window.buddyAPI.pvpSend / onPvpEvent        │
└───────────────────────────────┬─────────────────────────────────┘
                                │  IPC（99 通道中 9 个为 PVP）
┌───────────────────────────────▼─────────────────────────────────┐
│ 主进程（唯一网络边界）                                           │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │ main/pvp-session.js  会话/房间状态机 + 凭证签发与验签      │  │
│  ├───────────────────────────────────────────────────────────┤  │
│  │ main/pvp-protocol.js  信封 + 校验器 + 错误码（纯函数）     │  │
│  ├──────────────────────────┬────────────────────────────────┤  │
│  │ main/pvp-lan.js          │ main/pvp-relay-client.js       │  │
│  │ ws.WebSocketServer       │ ws.WebSocket → wss://          │  │
│  │ + dgram UDP 发现         │                                │  │
│  └──────────────────────────┴────────────────────────────────┘  │
│  main/pvp-records.js（战绩）  main/pvp-coop-credential.js（凭证） │
│  main/ipc.js（PVP 9 通道 handler；地牢 coopFinishRun 门禁）      │
└─────────────────────────────────────────────────────────────────┘
```

**"主机权威"的准确含义（对 PRD 的重要澄清）**：

| 层 | 职责 | 依据 |
|---|---|---|
| **主机主进程** | 传输、房间状态机、入站消息校验、**凭证签发**、战绩写入 | R-01、S-06 |
| **主机渲染层** | **权威模拟**（贪吃蛇世界 / 地牢怪物与房间推进） | 模拟代码 100% 在渲染层（`snake-battle.js` 1142 行、`dungeon.js` 3306 行）；`engine.mjs` 不是模拟器（§0.1 F8）；与 PRD K-14 ④ 一致 |
| **客机渲染层** | 本地预测 + 插值渲染 + 上报输入/命中；**不得**判定死亡/生成怪物/改血量 | R-13、R-49 |
| **客机主进程** | 传输、入站校验、**凭证验签**、**调用自己的 `finishRun`** | R-52、R-53、S-11 |

> **这条分层是本设计最重要的架构决策。** 它同时满足：R-01（渲染层零网络）、R-13/R-49（客机无权威）、R-52/R-54（结算在客机自己的主进程）、S-11/S-12（防改档），且**避免把 4400+ 行紧耦合模拟代码搬进主进程**。

### 1.5 为什么所有网络逻辑放主进程

| 理由 | 证据 |
|---|---|
| 渲染层被 CSP 硬性禁止联网 | 5 个游戏 HTML 均为 `connect-src 'none'` |
| 渲染层无法安全持有密钥 | 凭证私钥/公钥必须留在主进程；渲染层可被任意 JS 调用 |
| 延续既有受控边界 | `main/drama-sync.js`（WebDAV）、`main/net-status.js` 均为主进程网络边界 |
| 静态可验证 | `test/qa-behavior.test.js:555-561` 已有 `WebSocket(`/`fetch(` 扫描范式，可扩展到 `renderer/**` 全量 |
| 单一校验点 | 入站消息只在一个地方校验，避免"每个渲染层各自校验"的漂移 |

---

## 2. 网络协议

### 2.1 统一消息信封

所有 WebSocket 文本帧**必须**是 UTF-8 JSON，且符合：

```ts
interface Envelope {
  v: 1;                    // 协议版本（必填，固定 1）
  t: MessageType;          // 消息类型（必填，白名单）
  s: number;               // 发送方序号（必填，单调递增整数，0..2^31-1）
  r: string;               // 房间码（必填，6 位，字符集见 §3.3）
  f: 'h' | 'g';            // 发送方角色：h=主机 g=客机（必填）
  d: object;               // 载荷（必填，按 t 的 schema 校验）
  n?: number;              // 对端序号确认（可选，用于丢包检测与 RTT）
}
```

**信封级校验（先于类型校验，任一失败即计入非法消息）**：

| 字段 | 规则 | 拒绝策略 |
|---|---|---|
| 整帧字节数 | ≤ 4096（`t === 'snap'` 时 ≤ 16384） | **立即断开连接**，不计入 10 条配额（防内存攻击） |
| JSON 解析 | 必须成功 | 丢弃 + 非法计数 +1 |
| `v` | `=== 1` | 丢弃 + 计数（版本不兼容由 `hello` 阶段处理，见 §2.5） |
| `t` | 在 `MESSAGE_TYPES` 白名单内 | 丢弃 + 计数 |
| `s` | 整数、`0 ≤ s ≤ 2147483647`、**严格大于**本连接已收到的最大 `s` | 丢弃 + 计数（乱序/重放） |
| `r` | `^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$` | 丢弃 + 计数 |
| `f` | `'h' \| 'g'`，且必须与该连接角色相反 | 丢弃 + 计数 |
| `d` | `typeof === 'object'`、非数组、非 null | 丢弃 + 计数 |
| 未声明字段 | 信封层**剥离**（不报错）；`d` 内未声明字段由各类型 schema **剥离** | 剥离后继续（不计数） |
| 敏感键名 | `d` 中出现 `path`/`file`/`apiKey`/`token`/`secret`/`home`/`cwd`/`settings`/`chat`/`history` 任一 → **整条丢弃** | 丢弃 + 计数（防误传，S-01） |

**非法消息配额**：同一连接**连续 10 条**非法消息 → 断开连接并判负（R-30）。**任一合法消息将计数清零**。

### 2.2 全部消息类型清单

| `t` | 方向 | 用途 | 关键字段 | 频率 |
|---|---|---|---|---|
| `hello` | 客→主 / 客→中转 | 版本握手 + 身份 | `appVersion`, `proto`, `nick`, `roomCode?` | 1 |
| `helloAck` | 主→客 | 握手应答 + 房间参数 | `appVersion`, `proto`, `roomCode`, `hostNick`, `game`, `mode`, `params`, `hostPubKey?` | 1 |
| `join` | 客→主 | 请求加入 | `roomCode`, `nick`, `game`, `mode` | 1 |
| `joinReject` | 主→客 | 拒绝加入 | `code`, `message` | ≤1 |
| `ready` | 双向 | 准备状态 | `ready: boolean` | 事件 |
| `start` | 主→客 | 开局 | `startAt`, `seed?`, `params`, `side?` | 1/局 |
| `move` | 双向 | 回合制走子 | `game`, `mv`, `boardHash`, `ply` | 事件 |
| `undoReq` | 双向 | 请求悔棋 | `ply`（请求回滚到的手数） | 事件 |
| `undoResp` | 双向 | 悔棋应答 | `accept: boolean`, `left: number` | 事件 |
| `snap` | 主→客 | 实时快照（贪吃蛇/地牢） | `k`（帧号）, `tick`, `t`（剩余 ms）, `ents`, `ev?` | 15Hz |
| `input` | 客→主 | 客机输入 | `k`, `dir`/`ang`, `fire?` | 30Hz |
| `hit` | 客→主 | 地牢命中上报 | `k`, `targetUid`, `dmg`, `kind` | 事件 |
| `ev` | 主→客 | 权威事件 | `kind`, 载荷按 kind | 事件 |
| `score` | 双向 | 雷霆分数同步 | `score`, `wave`, `alive`, `ticks`, `kills` | 500ms |
| `dead` | 双向 | 雷霆阵亡 | `ticks`, `score`, `wave`, `kills` | 1 |
| `emote` | 双向 | 表情 | `id`（24 白名单） | ≤1/3s |
| `leave` | 双向 | 离开/认输 | `reason` | 1 |
| `ping` | 双向 | 心跳 | `ts` | 1Hz |
| `pong` | 双向 | 心跳应答 | `ts`（回显） | 1Hz |
| `recon` | 客→主 | 请求重连 | `token`, `lastS` | 事件 |
| `reconAck` | 主→客 | 重连状态补齐 | `state`（按游戏，见 §3.5） | 事件 |
| `coopCred` | 主→客 | 地牢合作凭证 | `cred`（见 §5.5） | 1/局 |
| `result` | 双向 | 结算 | `outcome`, `metrics` | 1/局 |
| `rematch` | 主→客 | 再来一局 | — | 事件 |
| `err` | 双向 | 协议错误 | `code`, `message` | 事件 |

### 2.3 每种消息的校验规则

> 通用规则：所有字符串长度按**字符数**计；所有数字必须 `Number.isFinite` 且为整数（除非标注 `float`）；枚举一律白名单；**任何未列出的字段被剥离**。

| `t` | 字段 | 校验规则 | 拒绝策略 |
|---|---|---|---|
| `hello` | `appVersion` | string，`^\d+\.\d+\.\d+$`，≤ 16 | 丢弃+计数 |
| | `proto` | `=== 1` | 丢弃+计数 |
| | `nick` | string，1..12，`^[\u4e00-\u9fa5A-Za-z0-9_]+$`（规范化后，§11.4） | 丢弃+计数 |
| | `roomCode` | 可选；有则 6 位字符集正则 | 丢弃+计数 |
| `helloAck` | `appVersion`/`proto` | 同上 | 丢弃+计数 |
| | `roomCode` | 6 位字符集正则 | 丢弃+计数 |
| | `hostNick` | 同 `nick` | 丢弃+计数 |
| | `game` | `'xiangqi'\|'gomoku'\|'snake'\|'thunder'\|'dungeon'` | 丢弃+计数 |
| | `mode` | string ≤ 24，且在 `MODES[game]` 白名单 | 丢弃+计数 |
| | `params` | object，序列化后 ≤ 1024 字节，键在 `PARAM_KEYS[game]` 白名单 | 丢弃+计数 |
| | `hostPubKey` | 可选；`dungeon` 模式**必填**；base64url，≤ 64 字符 | 丢弃+计数 |
| `join` | `roomCode`/`nick`/`game`/`mode` | 同上 | 丢弃+计数 |
| `joinReject` | `code` | 在 `ERR_CODES` 白名单 | 丢弃+计数 |
| | `message` | string ≤ 64 | 丢弃+计数 |
| `ready` | `ready` | boolean | 丢弃+计数 |
| `start` | `startAt` | 整数 ms，`<= now + 10000` | 丢弃+计数 |
| | `seed` | `thunder` 必填；`^[0-9A-F]{8}$` | 丢弃+计数 |
| | `params` | 同 `helloAck.params` | 丢弃+计数 |
| | `side` | `'first'\|'second'`（回合制必填） | 丢弃+计数 |
| `move` | `game` | `'xiangqi'\|'gomoku'` | 丢弃+计数 |
| | `mv` | 象棋：`{from:int 0..89, to:int 0..89}`；五子棋：`{i:int 0..224}` | 丢弃+计数 |
| | `boardHash` | `^[0-9a-f]{8}$` | 丢弃+计数 |
| | `ply` | 整数 1..9999，且 `=== 本地 history.length + 1` | 丢弃+计数 |
| `undoReq` | `ply` | 整数 0..9999 | 丢弃+计数 |
| `undoResp` | `accept` | boolean | 丢弃+计数 |
| | `left` | 整数 0..2 | 丢弃+计数 |
| `snap` | `k` | 整数帧号，严格递增 | 丢弃+计数 |
| | `tick` | 整数 ≥ 0 | 丢弃+计数 |
| | `t` | 整数 ms，0..600000 | 丢弃+计数 |
| | `ents` | array，≤ 64 项，每项按 `game` 的实体 schema | 丢弃+计数 |
| | `ev` | 可选 array ≤ 16 项，每项 `{kind, ...}`，kind 白名单 | 丢弃+计数 |
| `input` | `k` | 整数，严格递增 | 丢弃+计数 |
| | `dir` | 整数 0..3（贪吃蛇四向）或 `ang` float −π..π | 丢弃+计数 |
| | `fire` | 可选 boolean（地牢） | 丢弃+计数 |
| `hit` | `k` | 整数 | 丢弃+计数 |
| | `targetUid` | 整数 0..99999（**主机分配的敌机实例 uid，非类型 id**；见 §0.4 ①） | 丢弃+计数 |
| | `dmg` | 整数 1..9999 | 丢弃+计数（**超上限直接丢弃**，不做反作弊） |
| | `kind` | `'bullet'\|'melee'\|'skill'\|'hazard'` | 丢弃+计数 |
| `ev` | `kind` | 白名单：`mobSpawn`/`mobDead`/`roomCleared`/`doorOpen`/`bossSpawn`/`bossDead`/`chestSpawn`/`chestOpen`/**`hazardSpawn`**/**`playerHit`**/`playerDowned`/`playerRevived`/`playerLeft`/`snakeDead`/`snakeRespawn`/`foodAdd`/`foodDel`/`zoneShrink`/`scoreAdd` | 丢弃+计数 |
| | 其余 | 按 `kind` 的子 schema（见 §4.5 表） | 丢弃+计数 |
| `score` | `score` | 整数 0..9999999 | 丢弃+计数 |
| | `wave` | 整数 0..9999 | 丢弃+计数 |
| | `alive` | boolean | 丢弃+计数 |
| | `ticks` | 整数 0..10^7 | 丢弃+计数 |
| | `kills` | 整数 0..99999 | 丢弃+计数 |
| `dead` | 同 `score` | 同上 | 丢弃+计数 |
| `emote` | `id` | 整数 0..23（对应 24 个白名单表情） | 丢弃+计数 |
| `leave` | `reason` | `'surrender'\|'window'\|'quit'\|'timeout'` | 丢弃+计数 |
| `ping`/`pong` | `ts` | 整数 ms | 丢弃+计数 |
| `recon` | `token` | `^[0-9a-f]{32}$`（会话令牌） | 丢弃+计数 |
| | `lastS` | 整数 ≥ 0 | 丢弃+计数 |
| `reconAck` | `state` | object ≤ 8192 字节，按 game schema | 丢弃+计数 |
| `coopCred` | `cred` | object，字段见 §5.5，`sig` 为 64 字节 base64url（≤ 88 字符） | 丢弃+计数 |
| `result` | `outcome` | `'win'\|'lose'\|'draw'\|'coopWin'\|'coopLose'\|'retreat'` | 丢弃+计数 |
| | `metrics` | object ≤ 1024 字节，键白名单 | 丢弃+计数 |
| `err` | `code`/`message` | 同 `joinReject` | 丢弃+计数 |

**额外速率限制**：

| 限制 | 阈值 | 超限行为 |
|---|---|---|
| `emote` | 每人每 3 秒 ≤ 1 条 | 丢弃（**不计入**非法配额） |
| `input` | 每连接 ≤ 40 条/秒 | 超出部分丢弃（不计数） |
| `snap` | 每连接 ≤ 20 条/秒 | 超出部分丢弃（不计数） |
| `hit` | 每连接 ≤ 60 条/秒 | 超出部分丢弃（不计数） |
| 全部消息 | 每连接 ≤ 200 条/秒 | 超限 3 次 → 断开 |

### 2.4 错误码表

| `code` | 含义 | 触发 | 客户端文案 |
|---|---|---|---|
| `E_PVP_NO_SERVER` | 未配置中转服务器 | 互联网选项未配置 | 未配置中转服务器 · 可用 Tailscale/ZeroTier 组虚拟局域网后填写主机地址（支持 100.x 内网地址） |
| `E_PVP_UNREACHABLE` | 服务器/主机不可达 | 连接失败/超时 | 服务器不可达 |
| `E_PVP_ROOM_INVALID` | 房间码无效或已过期 | 房间不存在/10 分钟过期 | 房间不存在或已过期 |
| `E_PVP_ROOM_FULL` | 房间已满 | 已有 2 人 | 房间已满 |
| `E_PVP_VERSION` | 版本不一致 | `appVersion` 或 `proto` 不匹配 | 对方版本 X.Y.Z，请升级到 3.6.0 |
| `E_PVP_REJECTED` | 对方拒绝 | 房主拒绝加入/悔棋被拒 | 对方拒绝 |
| `E_PVP_TIMEOUT` | 网络超时 | 握手/心跳超时 | 网络超时 |
| `E_PVP_RATE_LIMIT` | 尝试过于频繁 | 5 次失败/分钟/IP | 尝试过于频繁，请 60 秒后重试 |
| `E_PVP_BAD_ADDR` | 非法直连地址 | 非私有网段/格式错误 | 跨网请配置中转服务器 |
| `E_PVP_ILLEGAL_MOVE` | 非法走法 | 引擎校验失败 | 对方走法违规 |
| `E_PVP_STATE_DIVERGED` | 状态分叉 | `boardHash` 不一致 | 对局状态不一致 |
| `E_PVP_PROTOCOL` | 协议违规 | 连续 10 条非法消息 | 对方协议违规 |
| `E_PVP_CRED_INVALID` | 凭证无效 | 验签失败/字段越界 | 对局凭证无效 |
| `E_PVP_CRED_REPLAY` | 凭证重放 | 已使用过 | 对局凭证已使用 |
| `E_PVP_CRED_EXPIRED` | 凭证过期 | 超过 10 分钟 | 对局凭证已过期 |
| `E_PVP_NOT_READY` | 状态不允许 | 未准备/对局中 | 当前状态不允许该操作 |
| `E_PVP_BUSY` | 已有会话 | 单实例保护 | 已有进行中的联机会话 |
| `E_PVP_NO_WS` | 缺少 ws 依赖 | 绿色版未含 `ws` | 联机模块不可用（缺少依赖） |

> 全部错误码同时登记到 `main/constants.js` 的 `ERROR_CODES`（现有 20 个 + 新增 18 个），以满足 `customize-ipc.test.js:110-113` 的登记契约风格。

### 2.5 协议版本与向后兼容

| 项 | 值 | 说明 |
|---|---|---|
| `proto`（协议版本） | `1` | 信封 `v` 与握手 `proto` 同值 |
| `appVersion` | `3.6.0` | 取自 `package.json` |
| 兼容策略 | **不降级兼容** | 任一不一致 → 拒绝联机（R-09） |
| 拒绝路径 | 见 §3.4 | 主机在 `hello` 阶段即返回 `err{code:'E_PVP_VERSION'}` 并关闭连接，**不进入房间状态机** |
| 中转服务器 | 转发 `hello`/`helloAck`，**不解析 `appVersion`** | 中转与客户端版本解耦：中转只做路由，版本校验在两端 |
| 未来升级 | `proto` 递增 + 双端同时发布 | 3.6.x 内部修订不改 `proto`；破坏性变更改 `proto=2` |

### 2.6 心跳与超时参数

| 参数 | 值 | 说明 |
|---|---|---|
| `ping` 周期 | 1000 ms | 双端互发（客机与主机对等） |
| `pong` 超时 | 3000 ms | 单次 ping 未收到 pong → 记 1 次丢失 |
| 判定断线 | 连续 3 次丢失（≈3 s） | 进入"对方断线"状态，启动重连窗口 |
| 握手超时 | 5000 ms | `hello` 发出后 5 s 无 `helloAck` → `E_PVP_TIMEOUT` |
| 加入超时 | 5000 ms | 同上 |
| UDP 发现窗口 | 1500 ms（R-03 要求 ≤ 2000 ms） | 收集广播后返回 |
| 房间空闲过期 | 10 分钟（中转侧） | 无任何消息 → 销毁 |
| 重连窗口（回合制） | 120 s | R-20 |
| 重连窗口（实时） | 30 s | R-21 |
| 凭证有效期 | 10 分钟 | §5.5 |
| 单条消息上限 | 4 KB（`snap` 16 KB） | §2.1 |
| 非法消息配额 | 连续 10 条 | §2.1 |

---

## 3. 连接与房间管理

### 3.1 主机状态机

```
                    ┌──────────┐
                    │   IDLE   │
                    └────┬─────┘
        PVP_HOST_START   │
                         ▼
                  ┌─────────────┐
                  │  LISTENING  │  ws.Server 已监听 + UDP 广播中
                  │  (等待加入) │
                  └──────┬──────┘
             hello+join  │  校验通过
                         ▼
                  ┌─────────────┐
                  │  WAITING    │  双方准备中；房间码可复制
                  │  (准备阶段) │◄──────────┐
                  └──────┬──────┘           │ rematch
        双方 ready +     │                  │
        房主点"开始"     ▼                  │
                  ┌─────────────┐           │
                  │  STARTING   │  发 start{startAt,seed,params,side}
                  └──────┬──────┘           │
                         ▼                  │
                  ┌─────────────┐           │
                  │  PLAYING    │───────────┘
                  └──────┬──────┘  结算完成
                         │  收到 result / 断线超时 / 认输
                         ▼
                  ┌─────────────┐
                  │  FINISHED   │  写战绩 → 回 WAITING（rematch）或 IDLE
                  └─────────────┘

  任意状态 ── 对端断线 ──► PEER_LOST（启动 120s/30s 倒计时）
                            ├─ 倒计时内重连成功 ──► 回到原状态
                            └─ 超时 ──► FINISHED（判对方负）
  任意状态 ── 本端 leave/窗口关闭 ──► IDLE（通知对端 OPPONENT_LEFT）
```

### 3.2 客机状态机

```
   IDLE ──PVP_JOIN──► CONNECTING（ws 连接中，5s 超时）
                        ├─ 失败 ──► FAILED{code}（可重试）
                        └─ 成功 ──► HANDSHAKING（发 hello）
                                       ├─ 版本不符 ──► FAILED{E_PVP_VERSION}
                                       └─ 收到 helloAck ──► WAITING
   WAITING ──ready──► WAITING（ready=true）
   WAITING ──收到 start──► STARTING ──► PLAYING
   PLAYING ──断线──► RECONNECTING（30s/120s 窗口，自动重连，最多 5 次，退避 0.5/1/2/4/8s）
                        ├─ 成功 ──► PLAYING（按 reconAck 补齐状态）
                        └─ 超时 ──► FAILED{E_PVP_TIMEOUT}（判负）
   PLAYING ──结算──► FINISHED ──rematch──► WAITING
```

### 3.3 房间生命周期与房间码

| 项 | 规则 |
|---|---|
| 字符集 | `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`（32 字符，剔除 `0 O 1 I`） |
| 长度 | 6 位（组合数 32⁶ = 1,073,741,824 ≈ 1.07×10⁹） |
| 随机源 | `crypto.randomBytes(6)`，按 `byte & 31` 映射（32 整除 256，无偏） |
| 生成方 | 房主主进程 |
| 生命周期 | 建房即生成；**"再来一局"沿用同一房间码**（R-34）；房间销毁（房主离开/10 分钟空闲）后作废 |
| 冲突处理 | 局域网直连无冲突；中转侧若房间码已存在 → 房主重试生成（最多 5 次） |
| 单测 | 1000 次生成全部 6 位且在字符集内；字符集不含 `0 O 1 I` |

### 3.4 版本握手与拒绝路径

```
客机主进程                                    主机主进程
     │                                              │
     │── ws 连接 ──────────────────────────────────►│
     │── hello{appVersion:'3.5.0', proto:1, nick} ─►│
     │                                              │ 校验：
     │                                              │  appVersion === '3.6.0' ?  proto === 1 ?
     │◄─ err{code:'E_PVP_VERSION',                   │  否 →
     │      message:'对方版本 3.6.0，请升级到 3.6.0'}│  关闭连接（不进入房间状态机）
     │                                              │
     │  客机渲染层收到 PVP_EVENT{type:'state',       │
     │  state:'failed', reason:'E_PVP_VERSION'}      │
     │  → UI 显示"对方版本 X.Y.Z，请升级到 3.6.0"     │
```

**注意**：版本校验在**主机主进程**完成，早于任何房间状态变更；中转服务器不参与版本判断（§2.5）。

### 3.5 重连流程

| 游戏 | 窗口 | 重连后恢复内容 | 恢复方式 |
|---|---|---|---|
| 象棋/五子棋 | 120 s | 棋盘、走子历史、双方剩余时间、悔棋剩余次数、本局表情记录 | 主机 `reconAck.state = {board, history, side, clocks, undoLeft:{h,g}, emotes}`；客机**整体替换**本地状态 |
| 贪吃蛇 | 30 s | 蛇位置/长度/分数/剩余时间/缩圈阶段 | 主机 `reconAck.state` = 当前权威快照全量；客机**丢弃本地预测**，以主机为准 |
| 雷霆战机 | 30 s | 仅同步当前分数 | **本地对局不暂停**（R-21）；重连后立即发一次 `score` 补齐 |
| 地牢 | 30 s | 自己位置与 HP、怪物列表、房间进度 | 主机 `reconAck.state` = 怪物快照 + 房间状态 + 玩家 HP/位置 |

**重连令牌**：`hello` 成功后主机下发 `sessionToken`（`crypto.randomBytes(16).toString('hex')`，32 字符）；重连时客机带 `recon{token, lastS}`，主机校验令牌匹配 + 房间仍存活 → `reconAck`。令牌**仅内存，不落盘**。

### 3.6 并发与单实例保护

| 项 | 规则 |
|---|---|
| 单实例 | 同一主进程同时**只允许一个联机会话**（房主或客机）。`PVP_HOST_START`/`PVP_JOIN` 在已有活动会话时返回 `E_PVP_BUSY` |
| 幂等 | 重复点"开始对局"仅第一次生效（`start` 序号去重 + 状态机 `STARTING` 守卫） |
| 房间人数 | 固定 2；第 3 个 `join` → `E_PVP_ROOM_FULL` |
| 中途加入 | **不支持**（R-58）：`PLAYING` 状态下收到 `join` → `E_PVP_NOT_READY` |
| 窗口关闭 | 会话绑定 `event.sender`；监听 `destroyed` → 视为主动认输（R-23），发 `leave{reason:'window'}` |
| 端口冲突 | 见 §3.7 |

### 3.7 端口与冲突处理

| 端口 | 用途 | 冲突处理 |
|---|---|---|
| TCP `45731`（默认，可在设置中改） | 局域网 WebSocket 服务端 | `server.on('error', EADDRINUSE)` → **自动改用 OS 分配端口**（`listen(0)`），并把实际端口写入 UDP 广播与房间信息；UI 提示"默认端口被占用，已改用 XXXXX" |
| UDP `45732` | 局域网发现（广播 + 组播） | 绑定失败 → 降级为"仅手动 IP"，UI 提示"自动发现不可用，请手动输入主机地址"；**不影响已建立的直连** |
| 中转 | 客户端侧无监听 | — |

**UDP 发现协议**：

- 主机每 **1000 ms** 向 `255.255.255.255:45732` **广播**，并向组播组 `239.255.42.99:45732` **组播**（双通道，提高跨网卡成功率）。
- 广播内容（**≤ 512 字节**，不含敏感信息）：
  ```json
  { "p": "buddy-pvp", "v": 1, "code": "K7M2Q9", "game": "xiangqi",
    "mode": "duel", "nick": "玩家A3F2", "port": 45731, "state": "waiting" }
  ```
- 客机 `PVP_DISCOVER`：绑定 UDP `45732`（`reuseAddr: true`），收集 **1500 ms**，去重（按 `code`），返回列表。
- **防火墙**：Windows 首次绑定会弹防火墙提示。UI 必须在建房前显示："首次联机可能弹出 Windows 防火墙提示，请勾选『专用网络』并允许访问，否则对方无法加入。" 绑定失败时降级为手动 IP。
- **限制**：UDP 广播仅达本子网，跨网段/VLAN 不可见 → 手动 IP 兜底（R-04）。

### 3.8 手动 IP 兜底与地址护栏（R-31）

| 输入 | 结果 |
|---|---|
| `192.168.1.5` / `192.168.1.5:45731` | ✅ 通过 |
| `10.0.0.2` / `172.16.0.1` / `127.0.0.1` | ✅ 通过 |
| `100.64.0.1` / `100.127.255.254`（Tailscale CGNAT） | ✅ 通过（虚拟局域网直连，端口规则相同） |
| `100.63.255.255` / `100.128.0.1` | ❌ `E_PVP_BAD_ADDR`（不在 100.64/10 内） |
| `8.8.8.8` / `1.1.1.1` | ❌ `E_PVP_BAD_ADDR`，提示"跨网请配置中转服务器" |
| `999.1.1.1` / `abc` / 空 / `192.168.1.5:99999` | ❌ `E_PVP_BAD_ADDR`，提示格式错误 |

**地址护栏判定**：`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`127.0.0.0/8`，外加 Tailscale 的 `100.64.0.0/10`（`100.64.0.0` ~ `100.127.255.255`，CGNAT 段）。ZeroTier 用户可自定义 `10.x` 网段，已被 `10/8` 覆盖。端口范围 `1024..65535`，缺省 `45731`。UDP 广播仍只达本子网：跨网时先用 Tailscale/ZeroTier 组网，再在「主机地址」填虚拟 IP 直连；自建 `wss://` 中转是另一条独立路径。

---

## 4. 五款游戏的同步模型

### 4.1 象棋 / 五子棋（回合制 · 无权威端 · 双端独立校验）

| 项 | 内容 |
|---|---|
| **一句话** | 任一方走子 → 发 `move{mv, boardHash, ply}` → 对方用本地 `engine.mjs` 的 `isLegalMove`/`applyMove` 独立校验后落子；`boardHash` 交叉校验防状态分叉；非法走法判发送方负。 |
| 权威端 | **无**（双端对等） |
| 消息 | `move`（事件驱动）、`undoReq`/`undoResp`、`emote`、`ping`/`pong` |
| 校验 | ① `isLegalMove(board, from, to)`（象棋）或目标格为空（五子棋）；② `ply === history.length + 1`；③ `boardHash === hashBoard(applyMove(...))`；④ 走完后 `gameResult`/`checkWin` 双方独立判定 |
| `boardHash` | FNV-1a 32 位 over `board.join('')`，输出 8 位十六进制。**这是 PRD 未要求但强烈建议的补充**：仅校验走法合法性无法发现"双方引擎状态已分叉"，加哈希可在分叉首手即判定 |
| 非法处理 | 走法非法 → 发 `err{E_PVP_ILLEGAL_MOVE}` + `leave{reason:'surrender'}`（**本方判负**）；`boardHash` 不符 → `E_PVP_STATE_DIVERGED`，**本局作废并判和**（分叉原因不明，不宜判任一方负） |
| 异常 | 越界坐标 → 非法走法；重复 `move`（`s` 或 `ply` 重复）→ 丢弃；乱序 → 丢弃；超时（每步 30/60 s）→ 判负；局时 20 分钟 → 判和 |
| 延迟目标 | 确认 ≤ 300 ms 良好 / RTT ≤ 200 ms 可玩 / 无上限（不影响正确性） |
| 降级 | 无需降级（回合制无插值） |
| **AI 门禁（关键）** | 联机模式必须**全部**禁用：① `xiangqi.js:163` `if (state.side === BLACK) requestAi()`；② `xiangqi.js:177-180` `new Worker(...)`；③ `gomoku.js:68-70` `requestAi()`；④ **`gomoku.js:84 hint()`（主线程直调 `chooseMove`）**；⑤ 难度下拉框与"提示"按钮在联机模式下隐藏 |
| **单机零回退** | 单机路径不进入联机分支；`engine.mjs` 不改；`undo()` 单机行为不变 |

### 4.2 联机悔棋（仅回合制，R-24）

| 步骤 | 动作 |
|---|---|
| 1 | 发起方渲染层 → `PVP_SEND{undoReq, ply}` |
| 2 | 对方渲染层弹窗 `[同意] [拒绝]` |
| 3 | 对方 → `PVP_SEND{undoResp, accept, left}` |
| 4a | `accept=true`：双方**同步回滚到 `ply`**（`history.length = ply`，棋盘由 `history` 重建），**计时器不回拨**（R-24），`left` 双端各减 1 |
| 4b | `accept=false`：**不扣次数**，对局继续 |
| 5 | 次数用尽（`left === 0`）→ 发起方 UI 置灰；服务端/对端拒绝 |

**实现要点（对 PRD 的补充）**：
- **不得复用单机 `undo()`**：`gomoku.js:83` 含 AI 专属分支（`if (snap.player === AI) snap = history.pop()`），联机回滚必须走**独立函数** `rollbackTo(ply)`，仅按 `ply` 截断 `history` 并重建棋盘。
- 悔棋次数由**双方各自**维护，但 `undoResp.left` 随消息同步，用于交叉校验（不一致以发起方为准并记警告）。
- **单机悔棋零改动**。

### 4.3 贪吃蛇（实时 · 主机渲染层权威）

| 项 | 内容 |
|---|---|
| **一句话** | 主机渲染层完整模拟世界（含 AI 蛇/食物/碰撞/缩圈/计分）并以 15Hz 发快照；客机本地预测自身蛇头、插值远端蛇，**不得自行判定死亡**，一切死亡/复活/得分以主机 `ev` 为准。 |
| 权威端 | **主机渲染层**（模拟） + 主机主进程（传输/校验/中继） |
| 消息 | 主机→客：`snap`（15Hz）、`ev`（死亡/复活/得分/缩圈/食物增删）；客→主：`input`（30Hz） |
| 快照内容 | `ents[]`：每条蛇 `{id, x, y, a(朝向), len, alive, score, path?}`；`food`（增量：新增/删除 id 列表）；`t`（剩余 ms）；`zone`（缩圈阶段与半径）；`ev[]`（本帧事件） |
| **快照体积控制（关键补充）** | PRD 要求单快照 ≤ 16 KB。蛇身路径**不能**逐节发送：改发**折线关键点 + 固定节距**（`path: [x0,y0,x1,y1,…]` 最多 24 个点 + `len`），客机按节距重建。8 条蛇 × 24 点 × 2 数字 ≈ 8×24×2×~7 字符 ≈ 2.7 KB，**满足 16 KB 上限** |
| 客机预测 | 输入立即生效（本地移动自身蛇头）；收到主机快照后，若本地预测与主机位置偏差 > 阈值 → **回滚到主机位置** |
| 插值 | 远端蛇与 AI 蛇：100 ms 缓冲线性插值（位置）+ 角度最短路径插值（朝向） |
| 冲突 | 一律以主机为准（R-13）；连续 5 次大幅偏离 → 提示"网络异常"并断开（PRD §6.4） |
| 异常 | 非法 `input`（`dir` 越界）→ 丢弃；`snap.k` 乱序 → 丢弃；`snap` 超 16 KB → 断开；客机伪造死亡上报 → **协议无此消息类型**，主机无从接收（天然免疫） |
| 延迟目标 | ≤ 150 ms 良好 / ≤ 250 ms 可玩 / > 400 ms 显示"网络较差" |
| 降级 | RTT > 400 ms 持续 3 s → 提示 + 插值缓冲升至 200 ms；RTT > 600 ms 持续 5 s → **关闭本地预测**（纯插值） |
| **新模式** | `duel`（1600×1200，2 蛇，无 AI，120 s，长度定胜负）/ `scoreRush`（2400×1800，AI 0/2/4/6，90 s，可复活，3 s 后复活）/ `shrink`（2400×1800，AI 0/2/4，180 s，每 20 s 缩圈 5 档，圈外每秒掉长度）/ `coop`（P1：2400×1800，2 人同队 vs 6 AI，120 s，团队总分） |
| **单机零回退** | `MODES` 现有 `endless`/`team` 键值不变；`startGame('endless')` 行为不变；`WORLD`（4200×3000）、`TOTAL_SNAKES=10`、`FOOD_COUNT=230` 不改；新模式用**独立 world 配置**；**联机不写 `localStorage`（`buddy-snake-battle.v1`）** |
| **不做的改造** | **不做**固定步长/种子化（主机权威不需要确定性）；**不把模拟搬进主进程**（§1.4） |

### 4.4 雷霆战机 · 联机专用生存对决模式（PvP Survival）

> **team-lead 裁决（已采纳）**：采纳"选项 A（tick 驱动波次）"，但**严格限定在联机专用模式内**——不选选项 B（放弃同批敌机承诺），也不做全局改造。
> 因此本节从"给现有无尽模式加 flag"升级为"**新建一个联机专用生存对决模式**"。单机战役与现有无尽模式的**代码路径、节奏、数值零改动**。

#### 4.4.1 模式定位与边界

| 项 | 内容 |
|---|---|
| **一句话** | 房主生成 32 位种子经握手下发，双方各自在本地以**固定 60Hz 逻辑步长 + 种子化双流 PRNG + tick 驱动波次**模拟同一套敌机序列，**不传输敌机与子弹**，每 500 ms 互相同步 `{score, wave, alive, ticks, kills}`；存活优先、分数决胜。 |
| 权威端 | **无**（各自权威于本方战局；公平性由**确定性**保证，而非由权威端保证） |
| 消息 | `start{seed, params}`、`score`（500 ms）、`dead`（立即）、`result`、`ping`/`pong` |
| 模式 id | `pvpSurvival`（**新模式**，不进 `MODES` 之外的单机入口） |
| 时长上限 | 默认 **180 s**（可在 `params.durationSec` 调整，范围 60..600） |
| 结算 | **只写 `userData/pvp/records.json`**；**不写 `userData/game/save.json`**；不调 `gameAction('endlessFinish'/'levelFinish'/'boxOpen')`；**金币 / 养成 / 宝箱 / 排行榜一律不变** |

#### 4.4.2 五大前提（缺一不可，任一缺失则同种子公平不成立）

| # | 前提 | 现状障碍（证据） | 改造要求 |
|---|---|---|---|
| ① | **固定步长** | `game.js:2097-2100`：`delta = min(50, now-lastTime)`；`steps = max(1, min(3, round(delta/16)))`；`for (i<steps) updateBattle()` | 逻辑 60Hz（`STEP_MS = 1000/60`）+ 累加器；单帧最多补 **5** 步；`updateBattle()` 不再由 `steps` 驱动；渲染与逻辑解耦 |
| ② | **种子化 PRNG** | 16 处 `Math.random()`（`game.js` 实测） | 战局相关 7 处改为注入 PRNG：`1525` 敌机类型 roll、`1551` 敌机 x、`1555` `fireCd`、`1557` `phase`、`1573` 掉落判定、`1577` 掉落类型 roll、`1653` 暴击 |
| ③ | **随机流隔离** | 无 | `rngSpawn`（波次构成 / 敌机 x / `fireCd` / `phase`）**仅由 tick 与波次序号消费，与玩家行为无关**；`rngCombat`（掉落 / 暴击）由玩家行为消费。敌机行为随机由 `hash(seed, 敌机全局序号)` 派生 |
| ④ | **tick 驱动波次**（K-02，**已确认阻塞**） | `game.js:1740` `} else if (!b.enemies.length && !b.bossDead) {`；`:1746-1748` 无尽模式"清完一波立刻排队下一波"；敌机唯一移除条件 `:1783` | **波次推进只看 tick，不看清场**：`battle.waveTicks += 1`；`waveTicks >= WAVE_PERIOD_TICKS` → `queueWave()`，**无论场上是否有敌机** |
| ⑤ | **tick 化计时**（PRD 遗漏，**必须补**） | 19 处 `Date.now()`，其中 **8 处必须改**（完整清单见 **§0.3**）：战局写入 `1520/1613/1616`、战局门禁 `1640/1680/1724`、渲染读 `1896/1897` | 全部改为 `b.tick` 比较；`SHIELD_MS=9000 → shieldTicks = Math.round(9000/STEP_MS) = 540`；`OVERDRIVE_MS=3000 → overdriveTicks = 180`；**换算必须用 `Math.round`**，常量集中在 `battle` 初始化处 |

> **⚠️ 前提 ⑤ 是前提 ① 的隐含前置条件**：只做固定步长而不改这 8 处，双端墙钟偏差与掉帧仍会改变护盾/超频时长与射速，**同种子 + 同输入仍会产生不同战局**。PRD R-14 若不包含 ⑤，改造不完整。

#### 4.4.3 确定性契约（Determinism Contract）

**这是本模式可被单测验证的形式化约定，工程师必须严格实现。**

| 项 | 约定 |
|---|---|
| **逻辑 tick 定义** | `TICK_HZ = 60`；`STEP_MS = 1000 / 60`；`battle.tick` 为**单调递增整数**，每次 `stepFixed()` 调用 **+1**；**`battle.tick` 是模式内唯一的逻辑时间**，禁止在逻辑路径读 `Date.now()` / `performance.now()` |
| **逻辑时钟注入** | `createPvpBattle({ seed, now, random })`——`now` 与 `random` 均为**可注入函数**。单测注入 `() => fakeClock` 与 `mulberry32(seed)`；生产注入 `performance.now` 与 `mulberry32(seed)`。**逻辑路径不得直接调用全局时钟/随机** |
| **累加器规则** | `acc += min(frameMs, 250)`；`while (acc >= STEP_MS && n < 5) { stepFixed(); acc -= STEP_MS; n++ }`；`if (n === 5) acc = 0`（丢弃积压，防死亡螺旋）。**`min(frameMs, 250)` 与 `n < 5` 是确定性的**——它们只影响"补几步"，不影响每一步的内容 |
| **随机流划分** | `rngSpawn = mulberry32(hash32(seed, 0x5A17))`；`rngCombat = mulberry32(hash32(seed, 0xC0DE))`。`rngSpawn` 消费点**仅限**：`queueWave()` 内的类型 roll / x 坐标 / `fireCd` / `phase` / `dir`；`rngCombat` 消费点**仅限**：`maybeDrop()` 掉落判定 / 掉落类型 roll / 暴击。**两流不得交叉消费** |
| **敌机行为随机** | 由 `hash(seed, 敌机全局序号)` 派生（无状态），**不消费任何流**，保证敌机行为与玩家行为无关 |
| **表现随机（不入契约）** | 星空 `1296-1300` + **`1704`**、粒子 `1625/1626/1629`、飘字 —— 保留 `Math.random`，**不参与 `hashBattleState()`** |
| **影响战局的输入（全部）** | ① 玩家位置 `p.x`/`p.y`（含 `aim`）；② 按键状态 `b.keys`；③ `battle.tick`；④ `seed`；⑤ `rngSpawn`/`rngCombat` 消费序列；⑥ `battle.stats`（由**统一机型**决定，双端相同）；⑦ `battle.maxOnField` 与 `WAVE_PERIOD_TICKS`（双端相同，由 `params` 下发） |
| **不影响战局的输入** | 帧间隔 `frameMs`（只影响补几步）、墙钟、表现随机、DOM/HUD 状态、音频 |
| **状态哈希** | `hashBattleState(battle)` = FNV-1a 32 位，输入为**规范化序列化**：`{tick, wave, score, kills, player:{x,y,hp}, enemies:[{type,x,y,hp,phase,fireCd}...按生成序号排序], spawnQueue:[{type,delay,dir}], drops:[{type,x,y}], rngSpawnState, rngCombatState}`。**坐标取整到 0.01**（避免浮点表示差异） |
| **一致性验证方法** | 同 `seed` + 同**输入序列**（逐 tick 的按键/瞄准快照）→ 双端 `hashBattleState()` 在每个检查点**完全相等** |

#### 4.4.4 自动化验证方案（如何证明"同种子 + 同输入 → 双端一致"）

**三层验证，全部在 `npm test` 内运行，不需要显示器、不需要 Electron、不需要真实网络。**

**第一层：战斗核心纯函数化 + 假时钟（`test/pvp-thunder.test.js`）**

```
renderer/game/pvp-sim.mjs   ← 新增：联机专用战斗核心（纯 ESM，零 DOM、零全局时钟/随机）
  export function createPvpBattle({ seed, params })
  export function stepFixed(battle, input)   // 推进 1 tick，input = {keys, aim}
  export function hashBattleState(battle)
  export function snapshotScore(battle)
```
`test/pvp-thunder.test.js`（Node 原生，`node --test`，动态 `import()` —— 与既有 `test/board-games.test.js:8` 的 `await import('../renderer/xiangqi/engine.mjs')` 同一范式）：

| 测试 | 断言 |
|---|---|
| **T-1 帧间隔无关性** | 构造 1000 个随机帧间隔（1–50 ms）的驱动序列，与"固定每帧 1 tick"的驱动序列跑同一输入 → 每个检查点 `hashBattleState()` **完全相等** |
| **T-2 重复可复现** | 同 `seed` + 同输入跑两次 → 全程哈希相等 |
| **T-3 跨实例一致** | 两个独立 `createPvpBattle({seed})` 实例 + 同一输入序列 → 哈希相等（模拟双端） |
| **T-4 波次 tick 无关玩家行为** | `rngSpawn` 序列在"挂机"与"积极击杀"两种输入下**完全相同**；前 3 波敌机类型与 x 坐标序列相同；**第 N 波触发 tick 误差 = 0** |
| **T-5 逻辑时钟隔离** | 注入两个相差 10 分钟的 `now()`（模拟墙钟偏差）→ 哈希相等；断言逻辑路径零 `Date.now` 调用（源码静态扫描 `pvp-sim.mjs` 不含 `Date.now` / `Math.random`） |
| **T-6 固定步长补步上限** | 注入 250 ms 长帧 → 最多补 5 步且 `acc` 归零，不进入死亡螺旋 |
| **T-7 种子敏感性** | 不同 `seed` → 哈希不同（证明种子确实生效，而非退化为常量） |

**第二层：单机零回退（同一文件 + 既有测试）**

| 测试 | 断言 |
|---|---|
| **T-8 单机路径未被触碰** | 源码静态断言：`game.js` 中 `queueWave()` 的调用点仍包含 `!b.enemies.length` 分支；`battle.wavePolicy` 仅在 `pvpMode` 分支被赋值 |
| **T-9 单机默认值** | `createBattle()`（单机入口）不传 `pvpMode` → `wavePolicy === 'clear'`、`maxOnField === Infinity`、PRNG 注入点为 `Math.random` |
| **T-10 单机等价回归** | 单机无尽跑 600 tick（注入 `Math.random` 固定序列 + 固定输入）→ 与**改造前**的基线快照 `deepEqual`。**基线快照在改造前用脚本生成并存入 `test/fixtures/thunder-single-baseline.json`** |
| **T-11 既有测试全绿** | `test/game-increment.test.js`（含 `:444` 通道数 99）、`test/board-games.test.js`、`test/qa-behavior.test.js` 全绿 |

> **T-10 是"单机零回退"的核心保证**：它不是"看起来差不多"，而是**逐 tick 状态与改造前完全相同**。若无法通过，说明改造污染了单机路径，必须回退重做。

**第三层：双实例对局冒烟（`scripts/pvp-smoke.js`，不属于 `npm test`）**

两个 Node 进程各跑一个 `createPvpBattle`，通过真实 `ws`（`127.0.0.1`）交换 `start`/`score`；跑 20 s（1200 tick）后断言双端 `wave` 与 `ticks` 一致、`score` 差值在合理范围；注入一方阵亡 → 另一方 ≤ 1 s 收到 `dead`。

#### 4.4.5 共享代码 vs 隔离代码（team-lead 要求明确）

| 类别 | 内容 | 说明 |
|---|---|---|
| **共享（零改动）** | `renderer/game/ships.js`（918 行，机型/护甲绘制与 `fireProfile`）、机型数值 catalog（主进程 `main/game-progress.js`）、`ENEMY_TYPES` 定义、绘制函数 `drawBattle` / `drawEnemy` / `drawPlayer`、`fireProfile` / `selectedPlane`、HUD/音频 | 双端与单机共用，**不引入第二套绘制或数值** |
| **共享（只读复用）** | `queueWave()` 的**波次构成逻辑**（`count = min(4 + wave*2, 18)`、类型概率 `roll < 0.55 - wave*0.03` 等）、`spawnEnemy()`、`firePlayer()` / `fireEnemy()` / `hitPlayer()` / `maybeDrop()` 的**算法** | 算法复用，但**随机源与计时源改为注入** |
| **隔离（联机专用新增）** | `renderer/game/pvp-sim.mjs`（确定性战斗核心）、`renderer/game/rng.mjs`（`mulberry32` + `hash32` + `hashBattleState`）、`renderer/game/pvp.js`（联机适配器） | **新文件**，不修改单机代码 |
| **隔离（联机专用分支）** | 波次推进（tick 驱动）、计时（tick 化）、随机源（双流）、同屏上限 `maxOnField`、结算（只写 pvp records）、统一机型覆盖 | 通过 `battle.pvpMode === true` 单一开关进入；**单机不设该字段**，分支不可达 |
| **禁止** | 修改单机战役关卡波次/数值、修改单机无尽节奏、修改 `MODES` 既有键、修改 `save.json` 结构、引入第二套机型数值 | 违反即回退 |

#### 4.4.6 其余同步与胜负规则

| 项 | 内容 |
|---|---|
| 固定步长 | 见 §4.4.3 累加器规则 |
| 随机流 | 见 §4.4.3 |
| 表现随机 | 星空 `1296-1300` + **`1704`**、粒子 `1625/1626/1629`、飘字保留 `Math.random` |
| **波次 tick 驱动** | `WAVE_PERIOD_TICKS` **需实测定标**（见 §13 Q-B）：先跑 20 局单机无尽统计"清场耗时"中位数；**不得凭感觉取值**。缺省建议 `= 34*(count-1) + 240` |
| **➕ 同屏敌机上限**（PRD 遗漏） | `count = min(4 + wave*2, 18)` 是**每波**数量，**不是同屏上限**。tick 驱动后旧敌机未清场会叠加 → 同屏爆炸。联机新增 `battle.maxOnField = 24`：`spawnQueue` 在同屏敌机 ≥ 24 时**暂停出队**（出队仍由 tick 驱动，保持确定性）。取值见 §13 Q-C |
| 统一机型 | 房主在 `params.ship` / `params.armor` 选定；客机准备阶段上报的机型被**强制覆盖**；客机 UI 显示"本局统一机型：XXX"（R-18） |
| 同步内容 | **不传输**：敌机、子弹、掉落物、玩家位置。**传输**：`score{score, wave, alive, ticks, kills}` 每 500 ms；`dead` 与 `result` 立即 |
| 胜负（按优先级） | ① 一方阵亡另一方存活 → 存活方胜；② 同一 500 ms 窗口内先后阵亡 → 视为同时；③ 同时阵亡 → `ticks` 长者胜；④ `ticks` 相同 → 分数高者胜；⑤ 分数相同 → 平局；⑥ 时长上限（默认 180 s）双方存活 → 分数高者胜，同分平局；⑦ 一方断线 > 30 s 或主动退出 → 断线方判负 |
| 异常 | 种子校验失败 → 开局前中止；断线 → **本地对局继续**（R-21），重连后补发 `score`；`score.ticks` 倒退 → 丢弃 |
| 延迟目标 | ≤ 200 ms 良好 / ≤ 500 ms 可接受 / > 500 ms 显示"网络较差"。延迟**不影响手感**（本方完全本地模拟） |
| **单机零回退保证** | ① 单机入口不设 `battle.pvpMode`；② T-8/T-9/T-10 三项单测（见 §4.4.4）；③ **不写 `userData/game/save.json`**；④ `test/game-increment.test.js` 全绿 |
| **单机影响评估（K-01）** | 见 §12.1 |

### 4.5 地牢探险（实时动作 · 主机渲染层权威 · 奖励各自结算）

| 项 | 内容 |
|---|---|
| **一句话** | 主机渲染层权威模拟怪物/AI/血量/房间推进/Boss/战斗内宝箱，15Hz 快照 + 事件广播；客机上报输入与命中、渲染插值、不得生成怪物或改血量；**局末主机主进程用 Ed25519 私钥签发凭证，客机主进程验签后调用自己的 `finishRun`**，经验/金币按团队总击杀各自推导、各自截断、各自入库。 |
| 权威端 | 怪物/房间/Boss/宝箱：**主机渲染层**；凭证签发：**主机主进程**；结算：**各人自己的主进程** |
| 消息 | 主→客：`snap`（15Hz 怪物快照）、`ev`（`mobSpawn`/`mobDead`/`roomCleared`/`doorOpen`/`bossSpawn`/`bossDead`/`chestSpawn`/`chestOpen`/`hazardSpawn`/`playerDowned`/`playerRevived`/`playerLeft`/`playerHit`）、`coopCred`；客→主：`input`（30Hz）、`hit`（命中上报） |
| **不需要种子化 / 不需要固定步长**（K-14 采纳） | 与雷霆 K-01 本质不同：雷霆是**各自模拟**，公平性必须靠确定性；地牢是**主机权威**，客机不生成怪物、不判死亡、不改血量，随机只需主机一侧产生，**双端一致性由主机快照保证而非由确定性保证**。因此**不引入** `mulberry32`、**不引入**固定步长累加器、**不 tick 化**计时。9 处 `Math.random()`（`dungeon.js:293/300/304/1645/1673/1674/1789/1942×2`）**全部保留在主机侧** |
| 快照内容（A 类，可序列化） | `ents[]`：每只怪 `{uid, id(类型), x, y, hp, mhp, dead, flash, cs(chargeState), ct(chargeTime), ca(chargeAngle), dt(dashTime), da(dashAngle), ps(poisoned)}`；玩家/队友 `{role, x, y, hp, mhp, inv, acd}`；房间 `{room, doorOpen, bossHp, bossMaxHp, bossPhase2, bossEnraged}`；战斗内宝箱 `b.chest` `{x, y, big, opened}`。<br>**不传** `glyph`/`color`/`name`/`atk`/`speed`/`ai`/`radius`——由**主进程 catalog** 按类型 id 双端各自查表（单一事实源不变）。`maxMobs: 11` → 约 **500 B/帧**，远低于 16 KB。详见 **§0.4 ①** |
| **➕ 敌机 `uid`（PRD 未提，必须新增）** | `makeEnemy`（`dungeon.js:1643`）的 `id: def.id \|\| ''` 是**怪物类型 id**，同屏多只同类怪 **id 完全相同** → PRD K-14 ① 假设"敌机 id 可用于快照与命中上报"**不成立**。<br>**方案**：主机分配房间内单调递增整数 `uid`；`hit` 与快照一律用 `uid`；`id` 保留为类型 id 供 `art.js` 选造型。**`makeEnemy` 需增加 `uid` 字段（单机可传 `undefined`，不影响单机行为）** |
| 必须事件化（B 类） | `mobSpawn{uid,id,x,y,hp,mhp,isBoss}`、`mobDead{uid,killerRole}`、`roomCleared{room}`、`doorOpen{room}`、`bossSpawn{uid,id}`、`bossDead{uid}`、`chestSpawn{x,y,big}`、`chestOpen{byRole}`、`playerDowned{role}`、`playerRevived{role,hp}`、`playerLeft{role}`、`playerHit{role,dmg}`。详见 **§0.4 ①** |
| **➕ 敌方弹幕/危险区必须同步（PRD 未提，最关键）** | PRD K-14 ① 隐含"子弹不需同步"，**该假设只对客机自己的子弹成立**。`b.hazards` 的 5 类危险物**全部对玩家造成伤害**，不同步则客机**无法躲避**：<br>• `bullet`（`fireHazardBullet:1849`）**匀速直线** → 事件化 `{type,x,y,angle,speed,radius,dmg,life}`，客机本地推进<br>• `fan`（`:1861`/`:1891`）、`zone`（`:1865`）**静止+预警** → 事件化 `{type,x,y,angle,radius,spread,warn,life,dmg}`<br>• `beam`（`:1884`）**匀速旋转** → 事件化 `{type,x,y,angle,rot,length}`<br>**全部 5 类事件化**（生成时下发初始参数，客机按确定性规则本地推进到 `life` 结束），**不需要 15Hz 同步弹幕**；客机本地判定是否被击中，受伤结果由主机权威裁决（`playerHit`）。详见 **§0.4 ①** |
| 客机自己的子弹 | **不同步**（客机本地生成/推进/渲染，保证手感；命中以 `hit` 上报、主机裁决） |
| **客机预测范围（K-14 ② 结论）** | **自身移动 + 自身子弹（子弹仅本地表现）**。理由：子弹若不预测，客机开火会有 RTT 延迟的卡顿感；而子弹的**权威效果**（怪物掉血）本就由主机裁决，本地预测不破坏主机权威。<br>**不预测**：怪物位置（100 ms 插值）、怪物 AI/攻击、自身 HP（主机权威）。<br>**半预测**：危险物（按主机下发初始参数本地确定性推进，命中由主机裁决）。<br>RTT > 600 ms 持续 5 s → 关闭预测改纯插值 |
| 命中裁决 | 客机 `hit{k, targetUid, dmg, kind}` → 主机 `hitEnemy(b, e, dmg)`（`dungeon.js:1730`）权威维护 `e.hp` / `e.dead` / `b.kills`。<br>`dmg` 必须为 1..9999 整数，**超限整条丢弃**（不 clamp、不计数）。**不携带"是否暴击"标记**。**不做反作弊** |
| **➕ 客机侧随机不破坏主机权威（K-14 ③ 结论）** | 刺客暴击在 `attack()`（`dungeon.js:1789`）内由客机本地 `Math.random()` 决定，`weaponDamage(b)` 读的全是**客机自己的**存档与 catalog。客机可每发都按暴击上报，甚至上报任意 `dmg`。<br>**主机权威未被破坏**：客机只上报"我对 `uid` 造成 `dmg`"，怪物血量/死亡/击杀计数**全部由主机的 `hitEnemy` 权威维护**；客机无法让怪物凭空死亡，也无法让主机接受不存在的 `uid`。<br>**可滥用范围（诚实表述）**：客机夸大伤害 → 团队总击杀变高 → 双方 `exp`/`coins` 都变高，但受 `MAX_RUN_EXP=1200` / `MAX_RUN_COINS=800` / `kills ≤ 200` **三重截断**；且客机自己的存档**本就可以在单机模式下自刷**（§0.1 F15+），**联机并未给客机带来新的收益能力**。<br>**不做反作弊**：反作弊需推翻"战斗判定在渲染层"的既有铁律。未来正确方向是**客机主进程签发"本局装备快照"**（把 `weaponDamage` 输入从渲染层移到主进程），不在本次范围 |
| 伤害归属 | 仅统计（`dmgDealt`/`kills` 每人），**仅用于结算页展示**；尾刀无加成、助攻无惩罚 |
| 击杀口径 | **奖励推导用团队总击杀**（两人相同）；个人击杀仅展示 |
| **两个"宝箱"必须区分（F16 修正）** | ① **战斗内 `b.chest`**（`dungeon.js:1657/2344/2367/2762/2937`）→ **主机生成并广播** `ev{chestSpawn}`；**每人各自开箱、各自入库**；Boss 房巨型宝箱 3 样亦各自享有<br>② **大厅 `openFacility('chest') → openChest()`**（`dungeon.js:1490`）→ **不同步**，各人各存档 |
| 大厅设施 | `lab` / `wheel` / `chest` / `portal` / `smithy` / `shrine`（`dungeon.js:1486-1495`）**全部不同步** |
| **`art.js` 零改动（K-14 ⑤ 结论）** | `art.js`（52,234 字节）已验证为**纯绘制模块**：6 个导出函数全部显式参数入参、**`Math.random` = 0 处**、顶层只有 `const TAU` 与 5 个 `Object.freeze` 常量表、**无 `import`**。双端造型一致**只需同步"类型 id + 位置 + 半径 + 少量 `opts`（`flash`/`dead`）"**；**不得**在合作模式引入第二套绘制分支 |
| **无"主机渲染层写客机存档"路径（K-14 ④ 结论）** | 路径审计：主机渲染层**无文件写权限**（`sandbox: true` + contextBridge 白名单）且**运行在主机机器**；主机主进程只产出签名字符串、**不持有客机文件路径**；协议**无任何"发放资产/写存档"消息类型**；**唯一写入点 = 客机主进程 → `svc.act('finishRun', …)`**（客机自己的机器、自己的主进程、自己的 `main/dungeon.js`）；`loot`/`equipSelection` 由客机渲染层提供并由**客机主进程**白名单校验。详见 **§0.4 ④** |
| 队友倒地/扶起 | **图腾优先**：`b.hp <= 0` 时先 `tryRevive(b)`（`dungeon.js:1813`，复用）；无图腾 → 进入**倒地**（不结算）；队友靠近读条 **2 s** → HP = `maxHp × 30%` + 1500 ms 无敌；**双方同时倒地** → `finishBattle(b, false)` |
| **单机零回退（K-13）** | 倒地分支**只在合作模式**插入 `dungeon.js:1847` 之前：`if (b.hp <= 0 && coop) { enterDowned(b); return; }`；**单机 `b.hp <= 0` 路径一字不改** |
| 中途加入 | **不支持**：`PLAYING` 状态拒绝 `join`（R-58） |
| 主动退出 | 该玩家按**撤退结算**（`cleared=false`）自行结算；**队友继续** |
| 断线 | 保留 **30 s**；重连恢复自己位置与 HP；超时按撤退结算，队友继续 |
| 房主断线/退出 | 客机按撤退结算（`cleared=false`），本局结束 |
| 成就 | 17 项**定义与判定零改动**；合作**计入**（走既有 `evaluateAchievements(save, kills)`，`main/dungeon.js:537`）；**不新增**合作专属成就 |
| 对局参数 | 地图（房主从已解锁地图选）+ 中途加入（固定否，仅展示）+ 人数（固定 2）；**不新增难度档/地图/数值** |
| 延迟目标 | ≤ 100 ms 良好 / ≤ 200 ms 可玩 / > 300 ms 显示"网络较差" |
| 降级 | RTT > 300 ms 持续 3 s → 提示 + 插值缓冲 200 ms；RTT > 600 ms 持续 5 s → 关闭本地预测；连续 5 次大幅偏离 → 强制回滚 + 提示"网络异常" |
| 诚实说明 | 高延迟下客机可能"打中但主机判未命中"。界面**不得**承诺"命中必中"；**不得**出现"防作弊""公平竞技"文案 |

### 4.6 存档隔离（S-10 / K-06）

| 游戏 | 单机存档路径 | 联机是否写 | 隔离方式 |
|---|---|---|---|
| 雷霆战机 | `userData/game/save.json`（`main/game-progress.js:705`） | ❌ **不写** | 联机对战**不调用** `gameAction('endlessFinish')` / `levelFinish` / `boxOpen` 等任何写档动作；对局结算只进 `userData/pvp/records.json` |
| 贪吃蛇 | `localStorage['buddy-snake-battle.v1']`（`engine.mjs:3`） | ❌ **不写** | 联机模式**不调用** `applyMatch` / `writeSave` / `purchaseSkin`；联机对局不产生金币与排名奖励（明确告知用户："联机对局不计入单机金币与排名"） |
| 地牢 | `userData/dungeon/`（`main/dungeon.js` `createDungeonService({dir})`） | ✅ **写**（仅结算奖励，按既有规则） | 合作结算**必须**走既有 `finishRun`，因此会写档——这是设计意图（R-52）。**但**：凭证门禁保证"只有主机签发的合作对局才能触发"；`loot`/`equipSelection` 由客人自己的渲染层提供、客人自己的主进程校验 |
| 象棋/五子棋 | 无持久化存档（仅内存 `state`） | — | 无隔离需求 |
| 联机战绩 | `userData/pvp/records.json`（**新增**） | ✅ 写 | `main/store.js` `FILE_KEYS` 新增 `pvpRecords: 'pvp/records.json'`；最多 200 局；**不含 IP、端口、文件路径**（S-08） |
| 联机配置 | `userData/settings.json`（既有 `settings` 键） | ✅ 写 | 新增 `pvp` 分组：`{serverUrl, nickname, lanPort}` |

**单测守护**：新增 `test/pvp-isolation.test.js`——联机全流程跑完后断言 `userData/game/save.json` 内容与联机前 `deepEqual`、贪吃蛇 `localStorage` 未被调用写、且 `records.json` 不含 `ip`/`port`/`path` 键。

### 4.7 与 PRD 冲突处的明确处置

| 冲突 | PRD 说法 | 本设计处置 |
|---|---|---|
| 凭证密钥 | HMAC-SHA256 + 房间密钥，握手阶段下发 | ❌ **推翻**。改 Ed25519 非对称签名，密钥材料全程不出主进程（§5.5、§5.5） |
| 主机权威位置 | "主机权威模拟"（未指明层） | ✅ 澄清为**主机渲染层权威**；主进程只做传输/校验/中继（§1.4） |
| 雷霆波次 | R-17 要求 tick 驱动 | ⚠️ 确认现状依赖清场（`game.js:1740`），**必须改**。**team-lead 裁决：新建联机专用生存对决模式**（不是给单机加 flag），单机战役与现有无尽零改动（§4.4） |
| **地牢确定性** | K-14 建议"不种子化、不固定步长" | ✅ **采纳**（§0.4）：主机权威下双端一致性由快照保证，无需确定性。但快照/事件划分按 §0.4 ① 重做（含 `uid` + hazards 事件化） |
| 地牢子弹同步 | K-14 ① 隐含"子弹不需同步" | ⚠️ **部分推翻**：客机自己的子弹确实不同步；但**敌方弹幕/危险区 `b.hazards` 必须事件化同步**，否则客机无法躲避（§0.4 ①、§4.5） |
| 地牢敌机 id | K-14 ① 假设"敌机 id"可用于同步 | ❌ **推翻**：`dungeon.js:1643` 的 `id` 是**类型 id**，同屏同类怪重复 → 必须新增 `uid`（§0.4 ①） |
| 雷霆 `Date.now()` | （PRD 未提） | ➕ **19 处中 8 处必须 tick 化**（战局写入 3 + 战局门禁 3 + 渲染读 2），完整清单见 §0.3；这是 R-14 的**隐含前置条件** |
| 雷霆确定性 | 仅固定步长 + 种子化 | ➕ **必须追加** tick 化 **8 处** `Date.now()`（战局写入 3 + 门禁 3 + 渲染读 2，§0.3）+ 同屏敌机上限（§4.4） |
| 贪吃蛇 `engine.mjs` 复用 | 任务前提问"是否可直接被主进程复用做权威模拟" | ❌ **不可**。它是存档/元数据层；模拟在 `snake-battle.js`（§0.1 F8） |
| 入口 `?mode=pvp` | PRD §5.1 | ⚠️ `openTool` 不支持 query 且单例只 focus，需改造（§0.1 F11、T-B0-5） |
| 地牢宝箱 | "六设施中只有宝箱是战斗内实体" | ⚠️ 大厅也有 `chest` 设施；必须区分 `openChest()`（不同步）与 `b.chest`（同步）（§4.5） |
| 绿色版含 `server/` | R-36 | ❌ `package-zip.py` 不含 `server/`、排除 `docs/`、**不含 `node_modules/ws`** → 必须改脚本（§0.1 R-36、T-B6-1） |

---

## 5. 数据结构与接口

### 5.1 类图

```mermaid
classDiagram
    class PvpProtocol {
        <<pure module>>
        +PROTO_VERSION: number = 1
        +MAX_MSG_BYTES: number = 4096
        +MAX_SNAP_BYTES: number = 16384
        +MESSAGE_TYPES: Set~string~
        +ERR_CODES: Set~string~
        +validateEnvelope(raw: string, ctx: ConnCtx) EnvelopeResult
        +validatePayload(env: Envelope, ctx: ConnCtx) PayloadResult
        +encode(t: string, r: string, f: string, s: number, d: object) string
        +stripSensitive(d: object) object
        +fnv1a32(str: string) string
        +makeRoomCode(rand: RandomFn) string
        +isPrivateAddr(host: string) boolean
        +isValidRelayUrl(url: string) boolean
        +normalizeNick(raw: string) string|null
    }

    class PvpTransport {
        <<interface>>
        +send(frame: string) void
        +close(code: number, reason: string) void
        +onMessage(cb: (frame: string) => void) void
        +onClose(cb: (code: number) => void) void
        +isOpen() boolean
    }

    class LanTransport {
        -server: WebSocketServer
        -socket: WebSocket
        -udp: dgram.Socket
        +start(port: number) Promise~number~
        +broadcast(beacon: Beacon) void
        +stop() void
    }

    class RelayTransport {
        -socket: WebSocket
        -url: string
        +connect(url: string, roomCode: string, role: string) Promise~void~
        +stop() void
    }

    class PvpSession {
        -id: string
        -role: 'host'|'guest'
        -state: SessionState
        -room: Room
        -transport: PvpTransport
        -sender: WebContents
        -token: string
        -seqOut: number
        -seqInMax: number
        -badCount: number
        -peerLostAt: number|null
        -reconDeadline: number|null
        -timers: Map~string, Timeout~
        +constructor(opts: SessionOpts)
        +start() Promise~void~
        +handleFrame(frame: string) void
        +sendToPeer(t: string, d: object) void
        +emitToRenderer(evt: PvpEvent) void
        +leave(reason: string) void
        +dispose() void
        +isAlive() boolean
    }

    class Room {
        +code: string
        +game: GameId
        +mode: string
        +params: RoomParams
        +hostNick: string
        +guestNick: string|null
        +hostReady: boolean
        +guestReady: boolean
        +phase: 'waiting'|'starting'|'playing'|'finished'
        +createdAt: number
        +lastActiveAt: number
        +hostKeyPair: KeyPair|null
        +hostPubKey: string|null
        +credentials: Set~string~
        +toBeacon() Beacon
        +toHelloAck() object
    }

    class PvpDiscovery {
        -sock: dgram.Socket
        -found: Map~string, Beacon~
        +scan(windowMs: number) Promise~Beacon[]~
        +announce(beacon: Beacon, intervalMs: number) void
        +stop() void
    }

    class CoopCredential {
        <<pure + crypto>>
        +issue(privKey: KeyObject, fields: CredFields) Credential
        +verify(pubKey: KeyObject, cred: Credential) VerifyResult
        +canonicalize(fields: CredFields) string
        +credentialId(cred: Credential) string
    }

    class PvpRecords {
        -store: Store
        +get() RecordsFile
        +append(rec: MatchRecord) void
        +clear() void
        +stats(game: GameId) GameStats
    }

    class PvpConfig {
        -store: Store
        +get() PvpConfigShape
        +set(patch: Partial~PvpConfigShape~) PvpConfigShape
        +hasRelay() boolean
    }

    class GameAdapter {
        <<interface>>
        +game: GameId
        +onStart(env: Envelope) void
        +onMessage(env: Envelope) void
        +buildSnapshot() object
        +buildReconnectState() object
        +validateMove(mv: object) boolean
        +onTick(dtMs: number) void
    }

    class XiangqiAdapter
    class GomokuAdapter
    class SnakeAdapter
    class ThunderAdapter
    class DungeonAdapter

    class SnakeSim {
        <<host renderer, new>>
        +world: World
        +step(dt: number) void
        +snapshot() SnapPayload
        +applyInput(dir: number) void
    }

    class DungeonCoopSim {
        <<host renderer, new>>
        +battle: Battle
        +step(dt: number) void
        +snapshot() SnapPayload
        +applyHit(targetUid: number, dmg: number) void
        +enterDowned() void
        +tryReviveMate() boolean
    }

    class PvpBattleSim {
        <<renderer/game/pvp-sim.mjs, NEW>>
        +battle: Battle
        +tick: number
        +rngSpawn: Rng
        +rngCombat: Rng
        +waveTicks: number
        +wavePeriodTicks: number
        +maxOnField: number
        +pvpMode: true
        +createPvpBattle(seed, params) PvpBattleSim
        +stepFixed(input) void
        +hashBattleState() string
        +snapshotScore() ScorePayload
    }

    class SinglePlayerBattle {
        <<renderer/game/game.js, UNCHANGED>>
        +battle: Battle
        +pvpMode: undefined
        +wavePolicy: 'clear'
        +maxOnField: Infinity
        +usesMathRandom: true
        +usesDateNow: true
        +queueWaveOnClear() void
    }

    PvpTransport <|.. LanTransport
    PvpTransport <|.. RelayTransport
    PvpSession --> PvpTransport : uses
    PvpSession --> Room : owns
    PvpSession --> PvpProtocol : validates via
    PvpSession --> CoopCredential : issues/verifies
    PvpSession --> GameAdapter : delegates
    LanTransport --> PvpDiscovery : announces
    GameAdapter <|.. XiangqiAdapter
    GameAdapter <|.. GomokuAdapter
    GameAdapter <|.. SnakeAdapter
    GameAdapter <|.. ThunderAdapter
    GameAdapter <|.. DungeonAdapter
    SnakeAdapter --> SnakeSim : host only
    DungeonAdapter --> DungeonCoopSim : host only
    ThunderAdapter --> PvpBattleSim : both sides (deterministic)
    PvpBattleSim ..> SinglePlayerBattle : shares ships.js + catalog only
    SinglePlayerBattle ..> PvpBattleSim : zero shared mutation
    PvpRecords --> Room : reads result
```

### 5.2 核心接口签名（TS 风格伪代码）

```ts
// ── 通用 ──
type GameId = 'xiangqi' | 'gomoku' | 'snake' | 'thunder' | 'dungeon';
type Role = 'host' | 'guest';
type ApiResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

interface PvpEvent {
  type: 'state' | 'msg' | 'peerLost' | 'peerBack' | 'error' | 'discovered' | 'closed';
  state?: SessionStateName;
  reason?: string;          // 错误码
  message?: string;         // 中文提示
  env?: Envelope;           // type==='msg' 时的已校验信封
  countdownSec?: number;    // peerLost 剩余秒数
  peer?: { nick: string; ready: boolean };
  room?: { code: string; game: GameId; mode: string; params: RoomParams };
  rttMs?: number;
}

// ── 会话 ──
interface SessionOpts {
  role: Role;
  game: GameId;
  mode: string;
  params: RoomParams;
  nick: string;
  sender: WebContents;               // 发起窗口（用于 PVP_EVENT 直推）
  target?: { host: string; port: number } | { relayUrl: string };
  deps: { ws: WsModule; dgram: DgramModule; crypto: CryptoModule; now: () => number; random: () => number; store: Store };
}

class PvpSession {
  constructor(opts: SessionOpts);
  start(): Promise<void>;
  handleFrame(frame: string): void;
  sendToPeer(t: string, d: object): void;   // 渲染层 PVP_SEND 的出口
  emitToRenderer(evt: PvpEvent): void;
  leave(reason: 'surrender' | 'window' | 'quit'): void;
  dispose(): void;
  isAlive(): boolean;
}

// ── 凭证 ──
interface CredFields {
  roomCode: string;
  mapId: string;
  hostKills: number;    // 团队总击杀
  guestKills: number;   // 团队总击杀（与 hostKills 相同）
  rooms: number;
  chests: number;
  bossKilled: boolean;
  cleared: boolean;
  ts: number;
  nonce: string;        // 16 字节 hex
}
interface Credential extends CredFields { sig: string }  // sig = base64url(Ed25519 签名)

class CoopCredential {
  static issue(privKey: KeyObject, fields: CredFields): Credential;
  static verify(pubKey: KeyObject, cred: Credential): { ok: true } | { ok: false; code: string };
  static canonicalize(fields: CredFields): string;   // 固定字段顺序 + JSON.stringify
  static credentialId(cred: Credential): string;     // fnv1a32(canonical + sig)
}
```

### 5.3 跨进程 IPC 请求/响应结构

**统一约定**：所有 `invoke` 通道返回 `ApiResult<T>`（`main/ipc.js:105-152` 的 `makeError/ok/fail/wrap`）。`PVP_EVENT` 为推送，无返回值。

```ts
// 1) PVP_HOST_START
type PvpHostStartReq = { game: GameId; mode: string; params?: RoomParams; nick?: string };
type PvpHostStartRes = { roomCode: string; port: number; game: GameId; mode: string; params: RoomParams; nick: string };

// 2) PVP_JOIN
type PvpJoinReq =
  | { via: 'lan'; host: string; port?: number; roomCode?: string; nick?: string }   // 手动 IP / 发现列表
  | { via: 'relay'; roomCode: string; nick?: string };
type PvpJoinRes = { roomCode: string; game: GameId; mode: string; params: RoomParams; hostNick: string; guestNick: string };

// 3) PVP_DISCOVER
type PvpDiscoverReq = { windowMs?: number };
type PvpDiscoverRes = { rooms: Array<{ code: string; game: GameId; mode: string; nick: string; host: string; port: number; state: string }>; degraded: boolean };

// 4) PVP_SEND（渲染 → 主进程，已校验结构化消息）
type PvpSendReq = { t: MessageType; d: object };
type PvpSendRes = { accepted: boolean; seq: number };

// 5) PVP_EVENT（主进程 → 渲染，推送）—— 见 §5.2 PvpEvent
//    ⚠️ 不走 main/ipc.js emit() / winMgr.send()，由会话直推 event.sender（§0.1 R-02）

// 6) PVP_LEAVE
type PvpLeaveReq = { reason: 'surrender' | 'window' | 'quit' };
type PvpLeaveRes = { left: boolean };

// 7) PVP_CONFIG_GET
type PvpConfigGetRes = { serverUrl: string; nickname: string; lanPort: number; hasRelay: boolean; wsAvailable: boolean };

// 8) PVP_CONFIG_SET
type PvpConfigSetReq = { serverUrl?: string; nickname?: string; lanPort?: number };
type PvpConfigSetRes = PvpConfigGetRes;

// 9) PVP_RECORDS_GET
type PvpRecordsGetRes = {
  version: number;
  matches: MatchRecord[];              // 最多 200
  stats: Record<GameId, { win: number; lose: number; draw: number; rate: number; bestStreak: number; curStreak: number }>;
};
```

### 5.4 战绩记录结构（R-28 / R-65）

```ts
interface MatchRecord {
  id: string;              // fnv1a32(roomCode + ts + game)
  ts: number;              // ISO 8601 UTC 毫秒时间戳
  game: GameId;
  mode: string;
  via: 'lan' | 'relay';
  outcome: 'win' | 'lose' | 'draw' | 'coopWin' | 'coopLose' | 'retreat';
  opponent: string;        // 昵称（≤12）
  metrics: {               // 键白名单，按 game 变化
    moves?: number; durationSec?: number;
    score?: number; wave?: number; kills?: number; surviveTicks?: number;
    length?: number; snakeKills?: number;
    mapId?: string; cleared?: boolean; teamKills?: number; dmgSharePct?: number; chests?: number;
  };
  reconnects: number;
}
```

**红线**：`MatchRecord` **不得**包含 IP、端口、文件路径、绝对目录、房间码（房间码可反推会话，视为敏感）。单测断言序列化后不含 `ip`/`port`/`path`/`code` 键。

### 5.5 地牢合作凭证（Ed25519，对 PRD HMAC 方案的替代）

```ts
// 签发（主机主进程，局末）
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');   // 建房时生成，仅内存
const cred = CoopCredential.issue(privateKey, {
  roomCode, mapId, hostKills: teamKills, guestKills: teamKills,
  rooms, chests, bossKilled, cleared, ts: Date.now(),
  nonce: crypto.randomBytes(16).toString('hex')
});
// → { ...fields, sig: base64url(sign(null, canonicalize(fields), privateKey)) }

// 握手：主机把公钥给客机
helloAck.hostPubKey = base64url(publicKey.export({ type: 'spki', format: 'der' }))

// 验签（客机主进程，结算前）
const r = CoopCredential.verify(pinnedHostPubKey, cred);   // 签名 + 字段类型 + 上限 + ts 10 分钟 + nonce 未用过
```

**结算调用链（关键：凭证不入渲染层）**

```
主机渲染层 ──PVP_SEND{coopSettle}──► 主机主进程
                                       │ 1. 用主机私钥签发凭证
                                       │ 2. sendToPeer('coopCred', {cred})
                                       ▼
                              客机主进程（收到 coopCred）
                                       │ 3. 用握手时 pin 的主机公钥验签
                                       │ 4. 校验 nonce 未用过（内存 Set）
                                       │ 5. 校验 ts 在 10 分钟内
                                       │ 6. 校验 mapId ∈ MAPS、kills ≤ 200、rooms ≤ 20、chests ≤ 20
                                       │ 7. 通过 → 暂存 cred（内存），emitToRenderer({type:'state', state:'coopSettleReady'})
                                       │    失败 → emitToRenderer({type:'error', reason:'E_PVP_CRED_*'})，不写任何数据
                                       ▼
                              客机渲染层 ──dungeonAction('coopFinishRun', {loot, equipSelection})──► 客机主进程
                                       │ 8. main/ipc.js 路由 coopFinishRun：
                                       │    a. 取出暂存 cred（无则 E_PVP_CRED_INVALID）
                                       │    b. 再次校验 nonce 未使用 → 标记已用
                                       │    c. 构造 finishRun 入参：
                                       │       mapId/kills/rooms/chests/cleared/bossKilled **全部取自 cred**
                                       │       loot/equipSelection **取自渲染层**（客人自己的战利品）
                                       │    d. 调用 svc.act('finishRun', payload)  ← 既有校验与截断一字不改
                                       │    e. 清空暂存 cred
                                       ▼
                              客机存档落盘（与单机完全同构）
```

**安全边界（诚实表述）**：

| 攻击 | 是否防住 | 说明 |
|---|---|---|
| 客机渲染层伪造合作结算 | ✅ **防住** | 渲染层拿不到主机私钥，也拿不到已验签的凭证（凭证只在主进程内存） |
| 客机篡改凭证字段（击杀数/地图/通关） | ✅ **防住** | 签名覆盖全部字段；且结算时字段**取自凭证**而非渲染层入参 |
| 客机重放同一凭证 | ✅ **防住** | 主进程 `usedNonces` 集合 + 暂存区单次消费 |
| 凭证过期后使用 | ✅ **防住** | `ts` 10 分钟有效期 |
| 主机向客机注入装备/道具/金币 | ✅ **防住** | 协议**无任何"发放资产"消息类型**；凭证只能触发与单机同构的 `finishRun`；`loot` 由客人自己的渲染层提供并被客机主进程白名单校验 |
| 主机替客机写存档 | ✅ **防住** | 客机存档在客机机器，主机物理不可达；联机通道不传存档内容 |
| 客机绕过主进程改档 | ✅ **防住** | 渲染层无文件写权限（contextBridge + sandbox） |
| **客机不参与合作、直接调单机 `finishRun` 自刷** | ❌ **防不住** | **这是 v3.5.0 既有的单机漏洞**（`main/dungeon.js:730` 无对局状态门禁），不是联机引入的。凭证**不解决**它。见 §13 待明确事项 Q-A |
| **主机虚报击杀数**（给客机签发 kills=200 的凭证） | ❌ **防不住** | 客机主进程仍会 `min(200, …)` 截断 + `MAX_RUN_EXP=1200`/`MAX_RUN_COINS=800` 截断，**收益有上限**；且单机本来就能自刷，故可接受 |
| 客机把 `hit.dmg` 报到 9999 | ⚠️ **部分** | 主机 `dmg` 上限 9999 丢弃超限值；**不做反作弊**（PRD 明确） |

**为什么不用 HMAC（对 PRD 的推翻论证）**：

1. PRD 说"房间密钥握手阶段由主机生成并通过已有加密通道下发"。若密钥经 `PVP_EVENT` 下发到客机渲染层 → **渲染层拿到密钥即可自行签发任意凭证**，凭证形同虚设。
2. 若密钥用房间码派生 → 房间码双方都知道（客机必须知道才能加入）→ 客机同样可伪造。
3. 若密钥只留在客机**主进程**，则必须由主机主进程安全送达客机主进程——但**双方主进程之间没有任何预共享秘密**，对称密钥无法安全建立（客机主进程虽可信，但"谁生成密钥"本身无法验证）。
4. **非对称方案**：主机生成 Ed25519 密钥对，**公钥**经握手下发，**私钥永不离开主机主进程**。客机主进程 pin 该公钥并用它验签。客机若自行替换公钥，只能骗过自己（客机主进程是用户自己的机器，与单机同等信任），**无法影响他人**。
5. 关键实现约束：**签名与验签都在主进程；凭证不进入渲染层；渲染层只发"请求结算"信号**。这使凭证从"渲染层可持有的令牌"变成"主进程内部状态"，是本设计与 PRD 的本质差异。

**实现位置（K-12 归零）**：
- `main/pvp-coop-credential.js`（**新增**）：`issue` / `verify` / `canonicalize` / `credentialId`，纯 Node + `node:crypto`，可单测。
- `main/ipc.js`（**改**）：在 `DUNGEON_ACTION` handler（`:1145`）**之前**加一个 `coopFinishRun` 分支，验签后调用 `svc.act('finishRun', …)`。
- `main/dungeon.js`（**零改动**）→ `test/dungeon.test.js` 34 项零风险。

---

## 6. IPC 通道精确清单（90 → 99）

### 6.1 新增 9 个通道

| # | 常量名 | 通道字符串 | 方向 | 载荷（请求 → 响应） | preload 方法名 |
|---|---|---|---|---|---|
| 91 | `PVP_HOST_START` | `pvp:hostStart` | renderer → main（invoke） | `PvpHostStartReq` → `PvpHostStartRes` | `pvpHostStart(options)` |
| 92 | `PVP_JOIN` | `pvp:join` | renderer → main（invoke） | `PvpJoinReq` → `PvpJoinRes` | `pvpJoin(options)` |
| 93 | `PVP_DISCOVER` | `pvp:discover` | renderer → main（invoke） | `{windowMs?}` → `PvpDiscoverRes` | `pvpDiscover(windowMs)` |
| 94 | `PVP_SEND` | `pvp:send` | renderer → main（invoke） | `PvpSendReq` → `PvpSendRes` | `pvpSend(t, d)` |
| 95 | `PVP_EVENT` | `pvp:event` | **main → renderer（push）** | `PvpEvent`（无返回） | `onPvpEvent(callback)` |
| 96 | `PVP_LEAVE` | `pvp:leave` | renderer → main（invoke） | `PvpLeaveReq` → `PvpLeaveRes` | `pvpLeave(reason)` |
| 97 | `PVP_CONFIG_GET` | `pvp:configGet` | renderer → main（invoke） | `{}` → `PvpConfigGetRes` | `pvpConfigGet()` |
| 98 | `PVP_CONFIG_SET` | `pvp:configSet` | renderer → main（invoke） | `PvpConfigSetReq` → `PvpConfigGetRes` | `pvpConfigSet(patch)` |
| 99 | `PVP_RECORDS_GET` | `pvp:recordsGet` | renderer → main（invoke） | `{}` → `PvpRecordsGetRes` | `pvpRecordsGet()` |

> **地牢合作结算不新增通道**：走既有 `DUNGEON_ACTION`（`dungeon:action`）的**新 action `coopFinishRun`**。这满足 R-61（"无新增房间或连接相关 IPC 通道"）与 R-54（复用既有 `finishRun`）。

### 6.2 必须同步更新的测试文件与断言位置

| 文件:行号 | 现有断言 | 需改为 | 额外必做 |
|---|---|---|---|
| `test/companion.test.js:559` | `assert.equal(Object.values(IPC).length, 90, '通道总数 85 + 2 v3.4.0 + 1 v3.4.4 + 2 v3.5.0（DLL 医生 + 硬件概览）')` | `99`，注释改为 `… + 9 v3.6.0（联机对战）` | — |
| `test/drama.test.js:171` | `assert.equal(Object.values(require('../main/constants').IPC).length, 90)` | `99` | — |
| `test/game-increment.test.js:444` | `assert.equal(Object.values(IPC).length, 90)` | `99` | — |
| `test/qa-behavior.test.js:585` | `assert.equal(channels.length, 90, 'IPC 总量 85 + 2 v3.4.0 + 1 v3.4.4 + 2 v3.5.0')` | `99` | **➕ `:575-577` 的 `push` 集合必须加入 `IPC.PVP_EVENT`**，否则该测试会因"ipc.js 缺少 handler pvp:event"而红 |
| `test/customize-ipc.test.js:107` | `assert.deepEqual([...used].sort(), Object.keys(IPC).sort())` | 无需改数字 | **preload 必须为全部 9 个新键各提供至少一个 `invoke(IPC.PVP_X` 或 `on(IPC.PVP_X` 调用** |
| `test/preload-channels.test.js:45` | `assert.deepEqual([...used].sort(), Object.keys(IPC).sort())` | 无需改数字 | 同上 |
| `test/preload-channels.test.js:37` | `assert.deepEqual(extractInlineIPC(), IPC)` | 无需改数字 | **➕ `preload/preload.js` 内联 `IPC` 表必须新增 9 行，且每行严格匹配 `^\s*([A-Z][A-Z0-9_]*):\s*'([^']+)',?\s*$`；表内不得出现 `});`** |
| `test/qa-behavior.test.js:577-584` | 逐通道循环：`preload.includes("'" + channel + "'")` + 非 push 通道 `ipcSource.includes('IPC.' + KEY)` | 无需改 | **8 个 invoke 通道必须在 `main/ipc.js` 出现 `handle(IPC.PVP_X, …)`** |

### 6.3 其它必须同步修改的既有文件

| 文件 | 改动 | 原因 |
|---|---|---|
| `main/constants.js:9` `IPC` | 新增 9 项 | 通道定义 |
| `main/constants.js:138` `ERROR_CODES` | 新增 18 个 `E_PVP_*` | §2.4 |
| `preload/preload.js:14` 内联 `IPC` 表 | 新增 9 行 | `preload-channels.test.js:37` |
| `preload/preload.js` `buddyAPI` | 新增 9 个方法 | `customize-ipc.test.js:107` / `preload-channels.test.js:45` |
| `main/ipc.js` `registerAll` | 新增 8 个 `handle(IPC.PVP_*, …)` + `DUNGEON_ACTION` 的 `coopFinishRun` 分支 | `qa-behavior.test.js:582` |
| `main/store.js:32` `FILE_KEYS` | 新增 `pvpRecords: 'pvp/records.json'` | 战绩持久化 |
| `main/tools.js:91` `openTool` | 支持 query 参数 + 已开窗口时导航 | PRD §5.1（§0.1 F11） |
| `package.json` | `version` → `3.6.0`；`dependencies` 加 `ws`；`build.files` 加 `server/**/*` 与 `docs/PVP-RELAY-DEPLOY.md` | R-36、§6.3 打包 |
| `scripts/package-zip.py:36-39` | `APP_FOLDERS` 加 `server`；新增 `ws` 复制；`docs/` 排除白名单加例外 | **绿色版否则联机不可用**（§0.1 R-36） |
| `main/windows.js` | **零改动** | PVP_EVENT 走会话直推（§5.3） |

---

## 7. 程序调用流程

### 7.1 建房 → 发现 → 加入 → 握手 → 开局

```mermaid
sequenceDiagram
    autonumber
    participant HR as 主机渲染层
    participant HM as 主机主进程
    participant UDP as UDP 45732
    participant GM as 客机主进程
    participant GR as 客机渲染层

    HR->>HM: buddyAPI.pvpHostStart({game:'xiangqi',mode:'duel',params,nick})
    HM->>HM: 校验参数 / 生成房间码 K7M2Q9<br/>generateKeyPairSync('ed25519')（仅内存）
    HM->>HM: new LanTransport().start(45731)<br/>EADDRINUSE → listen(0) 取实际端口
    HM->>UDP: announce(beacon{code,game,mode,nick,port,state:'waiting'}) 每 1000ms
    HM-->>HR: ApiResult{roomCode:'K7M2Q9', port:45731, ...}
    HR->>HR: 显示房间码 + 复制按钮 + 防火墙提示

    GR->>GM: buddyAPI.pvpDiscover({windowMs:1500})
    GM->>UDP: bind(45732, reuseAddr) / 收集 1500ms / 按 code 去重
    GM-->>GR: ApiResult{rooms:[{code:'K7M2Q9',host:'192.168.1.5',port:45731,...}], degraded:false}
    GR->>GR: 渲染房间列表

    GR->>GM: buddyAPI.pvpJoin({via:'lan',host:'192.168.1.5',port:45731,roomCode:'K7M2Q9',nick})
    GM->>GM: isPrivateAddr('192.168.1.5') ✓ / 单实例检查
    GM->>HM: ws.connect('ws://192.168.1.5:45731')
    GM->>HM: hello{v:1,t:'hello',s:1,r:'K7M2Q9',f:'g',d:{appVersion:'3.6.0',proto:1,nick}}
    HM->>HM: 校验 appVersion==='3.6.0' && proto===1<br/>校验房间存在 / 未满 / 未开局
    HM->>GM: helloAck{d:{appVersion,proto,roomCode,hostNick,game,mode,params,hostPubKey}}
    GM->>GM: pin hostPubKey（仅内存）/ 生成 sessionToken
    GM-->>GR: ApiResult{roomCode,game,mode,params,hostNick,guestNick}
    GM-->>HM: ready{ready:true}
    HM-->>HR: emitToRenderer({type:'state',state:'waiting',peer:{nick,ready:true}})
    HR->>HM: pvpSend({t:'start',d:{startAt,params,side}})
    HM->>GM: start{d:{startAt,params,side}}
    GM-->>GR: emitToRenderer({type:'msg',env:start})
    HM-->>HR: emitToRenderer({type:'msg',env:start})
    Note over HR,GR: 双端进入 PLAYING；ping/pong 1Hz 开始
```

### 7.2 回合制走子与悔棋

```mermaid
sequenceDiagram
    autonumber
    participant A as A 渲染层（红方）
    participant AM as A 主进程
    participant BM as B 主进程
    participant B as B 渲染层（黑方）

    Note over A,B: 联机模式：AI 全部门禁关闭（requestAi/hint/Worker）
    A->>A: 用户走马：isLegalMove(board,from,to) ✓
    A->>A: applyMove → 新 board；boardHash = fnv1a32(board.join(''))
    A->>AM: pvpSend({t:'move',d:{game:'xiangqi',mv:{from,to},boardHash,ply:15}})
    AM->>AM: validateEnvelope + validatePayload('move')<br/>seq 递增 / ply 合法 / 敏感键剥离
    AM->>BM: move（WebSocket 帧）
    BM->>BM: validateEnvelope + validatePayload
    BM-->>B: emitToRenderer({type:'msg',env:move})
    B->>B: ① ply === history.length+1 ✓<br/>② isLegalMove(board,from,to) ✓<br/>③ fnv1a32(applyMove) === boardHash ✓
    alt 校验全部通过
        B->>B: 落子 + 渲染 + gameResult 判定
        B-->>A: （无需 ack；下一手 ply 隐式确认）
    else 走法非法
        B->>BM: pvpSend({t:'err',d:{code:'E_PVP_ILLEGAL_MOVE'}})
        BM->>AM: err
        AM-->>A: emitToRenderer({type:'error',reason:'E_PVP_ILLEGAL_MOVE'})
        B->>BM: pvpSend({t:'leave',d:{reason:'surrender'}})
        BM->>AM: leave
        Note over A,B: B 判负；A 收到 OPPONENT_LEFT 判胜；写战绩
    else boardHash 不符
        B->>BM: pvpSend({t:'err',d:{code:'E_PVP_STATE_DIVERGED'}})
        Note over A,B: 本局作废并判和（分叉原因不明）
    end

    Note over A,B: —— 悔棋流程 ——
    A->>AM: pvpSend({t:'undoReq',d:{ply:13}})
    AM->>BM: undoReq
    BM-->>B: emitToRenderer({type:'msg',env:undoReq})
    B->>B: 弹窗 [同意][拒绝]；显示"对方剩余 2 次"
    alt 同意
        B->>B: rollbackTo(13)（独立函数，不用含 AI 分支的 undo()）<br/>计时器不回拨；left = 1
        B->>BM: pvpSend({t:'undoResp',d:{accept:true,left:1}})
        BM->>AM: undoResp
        AM-->>A: emitToRenderer({type:'msg',env:undoResp})
        A->>A: rollbackTo(13)；left = 1；计时器不回拨
    else 拒绝
        B->>BM: pvpSend({t:'undoResp',d:{accept:false,left:2}})
        BM->>AM: undoResp
        AM-->>A: emitToRenderer({type:'msg',env:undoResp})
        Note over A: 不扣次数，对局继续
    end
```

### 7.3 实时游戏快照与重连（以贪吃蛇为例）

```mermaid
sequenceDiagram
    autonumber
    participant HS as 主机渲染层（权威模拟）
    participant HM as 主机主进程
    participant GM as 客机主进程
    participant GR as 客机渲染层

    Note over HS,GR: 主机 15Hz 快照循环
    loop 每 66ms
        HS->>HS: SnakeSim.step(dt) → 世界推进<br/>（含 AI 蛇、食物、碰撞、缩圈、计分）
        HS->>HM: pvpSend({t:'snap',d:{k,tick,t,ents:[{id,x,y,a,len,alive,score,path}],food,zone,ev}})
        HM->>HM: 校验 ≤16KB / k 递增 / ents ≤64 / 敏感键剥离
        HM->>GM: snap
        GM->>GM: 校验 + 速率限制（≤20/s）
        GM-->>GR: emitToRenderer({type:'msg',env:snap})
        GR->>GR: 自身蛇头本地预测保留<br/>远端蛇 100ms 插值渲染<br/>死亡/复活/得分一律以 ev 为准
    end
    loop 客机 30Hz
        GR->>GM: pvpSend({t:'input',d:{k,dir}})
        GM->>HM: input
        HM-->>HS: emitToRenderer({type:'msg',env:input})
        HS->>HS: SnakeSim.applyInput(dir)
    end

    Note over GR,GM: —— 客机断线 ——
    GM->>GM: pong 连续 3 次丢失（≈3s）→ 判定断线
    GM-->>GR: emitToRenderer({type:'state',state:'reconnecting',countdownSec:30})
    GM->>GM: 自动重连（退避 0.5/1/2/4/8s，最多 5 次）
    GM->>HM: ws.connect + recon{token,lastS}
    HM->>HM: 校验 token 匹配 + 房间仍存活 + 未超 30s
    HM-->>HS: 请求当前权威快照
    HS->>HM: pvpSend({t:'reconAck',d:{state:全量快照}})
    HM->>GM: reconAck
    GM-->>GR: emitToRenderer({type:'state',state:'playing',env:reconAck})
    GR->>GR: 丢弃本地预测，以主机快照为准重建
    Note over HS,GR: 对局继续；主机在客机断线期间继续模拟（不暂停）

    alt 30s 超时未重连
        HM->>HM: 判客机负；写战绩；FINISHED
        HS-->>HM: 通知结算
    end
```

### 7.4 地牢合作结算与凭证校验（关键安全流程）

```mermaid
sequenceDiagram
    autonumber
    participant HS as 主机渲染层
    participant HM as 主机主进程
    participant GM as 客机主进程
    participant GR as 客机渲染层
    participant GD as 客机 main/dungeon.js

    Note over HS,GR: 对局中：主机权威模拟 + 客机命中上报
    GR->>GM: pvpSend({t:'hit',d:{k,targetUid:7,dmg:23,kind:'bullet'}})
    GM->>HM: hit
    HM-->>HS: emitToRenderer({type:'msg',env:hit})
    HS->>HS: hitEnemy(b, e, 23)：e.hp -= 23（主机权威）<br/>记录 dmgDealt[guest] += 23

    Note over HS,GR: —— 局末：双方同时倒地 / 通关 / 撤退 ——
    HS->>HS: 汇总 teamKills / rooms / chests / bossKilled / cleared
    HS->>HM: pvpSend({t:'coopSettle',d:{mapId,teamKills,rooms,chests,bossKilled,cleared}})
    HM->>HM: 校验字段范围（kills≤200 / rooms≤20 / chests≤20 / mapId∈MAPS）
    HM->>HM: cred = CoopCredential.issue(hostPrivateKey, {roomCode,mapId,hostKills:teamKills,<br/>guestKills:teamKills,rooms,chests,bossKilled,cleared,ts,nonce})
    HM->>GM: coopCred{d:{cred}}
    GM->>GM: ① CoopCredential.verify(pinnedHostPubKey, cred)<br/>② nonce ∉ usedNonces<br/>③ now - ts ≤ 10 分钟<br/>④ mapId∈MAPS / kills≤200 / rooms≤20 / chests≤20
    alt 验签失败
        GM-->>GR: emitToRenderer({type:'error',reason:'E_PVP_CRED_INVALID'})
        Note over GM: 不写任何数据；usedNonces 不变
    else 验签通过
        GM->>GM: usedNonces.add(nonce)；pendingCred = cred（仅内存）
        GM-->>GR: emitToRenderer({type:'state',state:'coopSettleReady'})
        GR->>GR: 汇总自己的 b.loot（过滤 used/fromPouch）+ equipSelection
        GR->>GM: buddyAPI.dungeonAction('coopFinishRun', {loot, equipSelection})
        GM->>GM: main/ipc.js 路由 coopFinishRun：<br/>a. pendingCred 必须存在且未被消费<br/>b. 标记已消费 + 清空 pendingCred
        GM->>GD: svc.act('finishRun', {<br/>  mapId: cred.mapId, kills: cred.hostKills, rooms: cred.rooms,<br/>  chests: cred.chests, cleared: cred.cleared, bossKilled: cred.bossKilled,<br/>  loot: 渲染层提供, equipSelection: 渲染层提供 })
        GD->>GD: 既有校验一字不改：kills 夹 200 / rooms 夹 20 / loot ≤8 逐条白名单<br/>exp/coins 按 map.reward 推导 + 奇物加成 + 截断 1200/800<br/>evaluateAchievements(save, kills)
        GD-->>GM: {ok:true, exp, coins, materials, drop, loot, achievements, ...}
        GM->>GM: 既有 finishRun 经验回写养成档案（ipc.js:1151-1158）
        GM-->>GR: ApiResult{ok:true, data:{...}}
        GR->>GR: 结算页：经验/金币/掉落/成就 + 双方伤害占比（仅展示）
    end
    Note over HS,HM: 主机侧同样用自己的数据调自己的 finishRun（无需凭证）
```

### 7.5 非法消息防护（R-30）

```mermaid
sequenceDiagram
    autonumber
    participant P as 对端
    participant M as 本端主进程
    participant R as 本端渲染层

    P->>M: 畸形帧（非 JSON / 未知 t / 字段类型错 / seq 乱序 / 含 path 键）
    M->>M: validateEnvelope 失败 → badCount += 1；丢弃
    Note over M: 连续 10 条非法 → 断开
    loop 第 1..9 条
        P->>M: 畸形帧
        M->>M: badCount = 1..9；丢弃；对局继续
    end
    P->>M: 第 10 条畸形帧
    M->>M: badCount === 10 → close(4002,'protocol violation')
    M->>P: err{code:'E_PVP_PROTOCOL'}
    M-->>R: emitToRenderer({type:'error',reason:'E_PVP_PROTOCOL'})
    M->>M: 判本方负？→ 不：判**对端**负（对端违规）
    Note over M,R: 进程未崩溃；对局其余状态未损坏
    P->>M: 9 条畸形 + 1 条合法
    Note over M: 第 9 条后 badCount=9；合法消息到达 → badCount = 0；对局正常继续
```

---

## 8. 文件清单

### 8.1 新增文件

| 路径 | 职责 | 安装包 | 绿色版 |
|---|---|---|---|
| `main/pvp-protocol.js` | 信封/载荷校验、错误码、房间码、地址与 URL 护栏、昵称规范化、FNV-1a（**纯函数，零 Electron 依赖**） | ✅ | ✅ |
| `main/pvp-transport.js` | `PvpTransport` 抽象 + `LanTransport`（`ws.WebSocketServer`）+ `RelayTransport`（`ws.WebSocket`） | ✅ | ✅ |
| `main/pvp-discovery.js` | UDP 广播/组播宣告与扫描（`node:dgram`） | ✅ | ✅ |
| `main/pvp-session.js` | 会话/房间状态机、序号与非法消息配额、心跳、重连窗口、PVP_EVENT 直推 `event.sender` | ✅ | ✅ |
| `main/pvp-coop-credential.js` | Ed25519 凭证签发/验签/规范化/防重放（**纯 Node + node:crypto**） | ✅ | ✅ |
| `main/pvp-records.js` | 战绩读写（复用 `store`）、200 局裁剪、统计 | ✅ | ✅ |
| `main/pvp-config.js` | 联机配置读写（`serverUrl` wss 白名单、昵称、端口） | ✅ | ✅ |
| `main/pvp-ipc.js` | 9 个 PVP 通道的 handler 注册（由 `main/ipc.js` 调用） | ✅ | ✅ |
| `renderer/pvp/pvp-lobby.js` | 联机大厅（连接方式/昵称/建房/房间码/发现列表/手动 IP） | ✅ | ✅ |
| `renderer/pvp/pvp-room.js` | 房间等待页（参数/成员/准备/表情/开始） | ✅ | ✅ |
| `renderer/pvp/pvp-client.js` | 渲染层联机客户端（封装 `pvpSend`/`onPvpEvent`、状态机、RTT 估计） | ✅ | ✅ |
| `renderer/pvp/pvp-ui.css` | 大厅/房间/状态条/表情气泡样式（**外部 CSS，CSP `style-src 'self'`**） | ✅ | ✅ |
| `renderer/pvp/emotes.js` | 24 个表情白名单（id → emoji），与主进程共享常量副本 | ✅ | ✅ |
| `renderer/xiangqi/pvp.js` | 象棋联机适配器（AI 门禁、`rollbackTo`、`boardHash`） | ✅ | ✅ |
| `renderer/gomoku/pvp.js` | 五子棋联机适配器 | ✅ | ✅ |
| `renderer/snake-battle/pvp.js` | 贪吃蛇联机适配器（4 个新模式、快照编解码、预测/插值） | ✅ | ✅ |
| `renderer/snake-battle/sim.mjs` | 从 `snake-battle.js` 抽出的**主机权威模拟核心**（纯数据，无 DOM） | ✅ | ✅ |
| `renderer/game/pvp.js` | 雷霆战机联机适配器（种子、分数同步、统一机型、tick 波次） | ✅ | ✅ |
| `renderer/game/pvp-sim.mjs` | **联机专用生存对决的确定性战斗核心**（纯 ESM，零 DOM、零全局时钟/随机；`createPvpBattle` / `stepFixed` / `hashBattleState` / `snapshotScore`） | ✅ | ✅ |
| `renderer/game/rng.mjs` | `mulberry32` + `hash32` + `hashBattleState`（FNV-1a，坐标取整 0.01） | ✅ | ✅ |
| `test/fixtures/thunder-single-baseline.json` | **单机零回退基线快照**（改造前用脚本生成 600 tick 状态，供 T-10 逐 tick 比对） | — | — |
| `renderer/dungeon/pvp.js` | 地牢合作适配器（快照编解码、命中上报、倒地/扶起、结算请求） | ✅ | ✅ |
| `renderer/dungeon/coop-sim.mjs` | 主机权威战斗模拟封装（快照/事件/倒地状态机） | ✅ | ✅ |
| `server/relay.js` | 中转服务器（单文件 Node + `ws`；房间路由/限流/过期/零留存） | ❌ **不打进安装包** | ✅ **随绿色版** |
| `server/package.json` | 中转服务器独立依赖声明（`ws`） | ❌ | ✅ |
| `server/README.md` | 中转服务器快速上手 | ❌ | ✅ |
| `docs/PVP-RELAY-DEPLOY.md` | 部署说明（环境/启动/TLS/nginx/FAQ） | ✅（加进 `build.files`） | ✅（需改 zip 脚本排除白名单） |
| `docs/PVP-DESIGN.md` | 本文档 | ✅ | ✅ |
| `test/pvp-protocol.test.js` | 信封/载荷校验、房间码、地址护栏、wss 白名单、昵称、FNV | — | — |
| `test/pvp-credential.test.js` | Ed25519 签发/验签/篡改/重放/过期 | — | — |
| `test/pvp-session.test.js` | 状态机、非法消息配额、序号、心跳、重连窗口 | — | — |
| `test/pvp-records.test.js` | 200 局裁剪、统计、隐私键断言 | — | — |
| `test/pvp-ipc.test.js` | 9 通道 handler、ApiResult 形状、`coopFinishRun` 门禁 | — | — |
| `test/pvp-isolation.test.js` | 联机不污染单机存档 | — | — |
| `test/pvp-thunder.test.js` | 固定步长/种子化/流隔离/tick 波次/状态哈希 | — | — |
| `test/pvp-board.test.js` | 双端独立校验、`boardHash`、`rollbackTo`、AI 门禁静态断言 | — | — |
| `test/pvp-dungeon.test.js` | ① `uid` 唯一性：同屏生成 5 只同类怪 → `uid` 互不相同，`id` 相同；② `hit{targetUid}` 定位正确、未知 `uid` 被丢弃；③ **hazards 事件化**：主机下发 `bullet` 初始参数后客机本地推进轨迹与主机一致（确定性）；④ 客机未被击中时不下发 `playerHit`；⑤ 快照体积 ≤ 16 KB（11 只怪实测 ≤ 500 B）；⑥ 快照**不含** `glyph`/`color`/`name`/`atk`/`speed`/`ai`/`radius`（由 catalog 查表）；⑦ `art.js` 零改动（哈希或 `git diff --stat` 断言）；⑧ 大厅 `openChest()` 与战斗内 `b.chest` 互不影响；⑨ 客机上报 `dmg=10000` 被整条丢弃（不 clamp、不计数）；⑩ 客机上报"每发暴击"不破坏主机权威（怪物 `e.hp`/`e.dead`/`b.kills` 仍由主机 `hitEnemy` 维护） |
| `test/pvp-static.test.js` | `renderer/**` 零 `WebSocket(`/`fetch(`/`http(s)://`；`main/pvp-*.js` 与 `server/` 零 `child_process`/`exec`/`spawn`/`eval`/`Function(` | — | — |
| `scripts/pvp-smoke.js` | 双实例对局冒烟脚本（无显示器环境，见 §10.2） | — | — |

### 8.2 修改文件

| 路径 | 改动摘要 |
|---|---|
| `main/constants.js` | `IPC` +9；`ERROR_CODES` +18 `E_PVP_*` |
| `preload/preload.js` | 内联 `IPC` 表 +9 行（严格格式）；`buddyAPI` +9 方法 |
| `main/ipc.js` | `registerAll` 内注册 8 个 PVP handler；`DUNGEON_ACTION` 前加 `coopFinishRun` 分支 |
| `main/store.js` | `FILE_KEYS` + `pvpRecords: 'pvp/records.json'` |
| `main/tools.js` | `openTool(tool, query?)`：支持 query + 已开窗口时 `loadURL` 导航 |
| `main/companion.js` | **不改**（卡片按钮在渲染层） |
| `renderer/companion/*.js` | 5 张游戏卡片新增"联机对战"/"双人合作"按钮 |
| `renderer/xiangqi/xiangqi.js` | 联机模式分支：AI 门禁、`rollbackTo`、模式切换控件 |
| `renderer/xiangqi/xiangqi.html` | 引入 `pvp.js`、模式切换控件、对手信息条、状态条 |
| `renderer/gomoku/gomoku.js` / `.html` | 同上 |
| `renderer/snake-battle/snake-battle.js` / `.html` | 联机模式分支、模拟委托 `sim.mjs`、模式切换 |
| `renderer/snake-battle/engine.mjs` | `MODES` +4 个新键（`endless`/`team` 键值不变） |
| `renderer/game/game.js` | **仅新增 `battle.pvpMode` 分支入口 + 联机模式切换**；**不引入**固定步长/PRNG/tick 化到单机路径（那些在新文件 `pvp-sim.mjs`）。单机 `createBattle()` 行为、节奏、数值**零改动**（由 T-8/T-9/T-10 守护） |
| `renderer/game/game.html` | 引入 `pvp.js`、模式切换控件、对手信息条、状态条（样式走外部 CSS） |
| `renderer/dungeon/dungeon.js` / `.html` | 合作模式分支（倒地/扶起、命中上报、快照）、`b.chest` 同步（**不动大厅 `openChest()`**） |
| `package.json` | `version` 3.6.0；`dependencies.ws`；`build.files` + `server/**/*` + `docs/PVP-RELAY-DEPLOY.md` |
| `scripts/package-zip.py` | `APP_FOLDERS` + `server`；新增 `node_modules/ws` 复制；`docs/` 排除加例外 |
| `README.md` | 联机章节；**必须**按 PRD §1.4 表述能力边界（不得出现"支持远程联机"无条件承诺） |

### 8.3 安装包内 vs 可选部署件

| 类别 | 内容 |
|---|---|
| **安装包内（必需）** | `main/pvp-*.js`、`renderer/pvp/**`、各游戏适配器、`docs/PVP-RELAY-DEPLOY.md`（仅文档） |
| **绿色版额外含（可选部署件）** | `server/`（`relay.js` + `package.json` + `README.md`）、`docs/PVP-RELAY-DEPLOY.md` |
| **两者都不含** | 中转服务器的**自动启动**（PRD Q8）；`server/node_modules`（用户自行 `npm i`） |

---

## 9. 任务列表

> 批次划分原则：每批**可独立实现**且**可独立验证**；批次间只依赖"联机底座"的稳定接口。
> 优先级：P0 = 必须 / P1 = 应该 / P2 = 可以。

### Batch 0 — 联机底座（P0，无任何游戏改动）

| 编号 | 标题 | 涉及文件 | 依赖 | 验收 |
|---|---|---|---|---|
| **T-B0-1** | 依赖与协议常量 | `package.json`（+`ws`、`version` 3.6.0）、`main/constants.js`（+9 通道、+18 错误码） | — | `npm i ws --omit=optional` 后断言 `node_modules/bufferutil` 不存在；`Object.values(IPC).length === 99` |
| **T-B0-2** | 协议校验纯函数层 | `main/pvp-protocol.js` | T-B0-1 | `test/pvp-protocol.test.js` 全绿：信封 8 类拒绝、载荷 25 类校验、房间码 1000 次、地址护栏 6 类、wss 白名单 6 类、昵称 5 类、敏感键剥离、4KB/16KB 上限 |
| **T-B0-3** | 传输与发现 | `main/pvp-transport.js`、`main/pvp-discovery.js` | T-B0-2 | 单测：端口冲突自动降级 `listen(0)`；UDP 信标编解码；双实例脚本 `scripts/pvp-smoke.js` 中 A 建房 → B `discover()` ≤ 2000 ms 返回含 A |
| **T-B0-4** | 会话/房间/凭证/战绩/配置 | `main/pvp-session.js`、`main/pvp-coop-credential.js`、`main/pvp-records.js`、`main/pvp-config.js` | T-B0-2、T-B0-3 | `test/pvp-session.test.js`（状态机、非法 10 条配额、seq 乱序、心跳 3 次丢包、120s/30s 窗口、版本拒绝路径）；`test/pvp-credential.test.js`（签发/验签/篡改/重放/过期）；`test/pvp-records.test.js`（201→200、统计、隐私键） |
| **T-B0-5** | IPC 接线与 preload | `main/pvp-ipc.js`、`main/ipc.js`、`preload/preload.js`、`main/store.js`、`main/tools.js`（query 支持） | T-B0-4 | `test/pvp-ipc.test.js`；**6 个既有断言文件全部更新为 99 并通过**；`qa-behavior` push 集合含 `PVP_EVENT`；`preload-channels` 两条全等断言通过 |
| **T-B0-6** | 渲染层大厅与客户端 | `renderer/pvp/{pvp-client.js,pvp-lobby.js,pvp-room.js,pvp-ui.css,emotes.js}`、`renderer/companion/*`（卡片按钮） | T-B0-5 | UI 断言：未配置时互联网选项 `disabled===true` 且提示文本完全匹配"未配置联机服务器，仅局域网可用"（历史批次验收文案；当前已更新为 R-08 表述，见 §3.8）；7 种连接状态文案不重叠；`test/pvp-static.test.js` 零 `WebSocket(`/`fetch(` |
| **T-B0-7** | 静态安全扫描与冒烟脚本 | `test/pvp-static.test.js`、`scripts/pvp-smoke.js` | T-B0-6 | `renderer/**` 零 `new WebSocket(`/`fetch(`/`http(s)://`；`main/pvp-*.js` 与 `server/` 零 `child_process`/`exec`/`spawn`/`eval`/`Function(` |

> **Batch 0 出口标准**：`npm test` 全绿（600 既有 + 新增）；两台机器/双实例可完成"建房→发现→加入→握手→准备→开局（空对局）→离开"；**未配置中转时互联网选项置灰**。

### Batch 1 — 象棋 / 五子棋联机（P0）

| 编号 | 标题 | 涉及文件 | 依赖 | 验收 |
|---|---|---|---|---|
| **T-B1-1** | 回合制适配器与 AI 门禁 | `renderer/xiangqi/pvp.js`、`renderer/gomoku/pvp.js`、`renderer/xiangqi/xiangqi.js`、`renderer/gomoku/gomoku.js`、两个 `.html` | T-B0-7 | `test/pvp-board.test.js`：非法走法判负、`boardHash` 分叉判和、30 步后双端棋盘 `deepEqual`、五连判定一致；**静态断言联机模式下 `requestAi`/`hint`/`new Worker` 不可达** |
| **T-B1-2** | 联机悔棋 | 同上 + `rollbackTo` | T-B1-1 | 单测：请求 3 次同意 2 次 → 第 3 次被拒；拒绝不扣次数；回滚后双端一致；**计时器不回拨**；单机 `undo()` 行为不变（含五子棋 AI 双 pop 分支） |
| **T-B1-3** | 回合制重连与计时 | `renderer/xiangqi/pvp.js`、`renderer/gomoku/pvp.js` | T-B1-2 | 脚本：A 第 15 手后断开 → 60 s 后重连 → 棋盘 `deepEqual`、历史手数一致、计时未重置；121 s 超时 → B 收到 `OPPONENT_TIMEOUT` 判胜 |

### Batch 2 — 贪吃蛇新模式 + 联机（P0）

| 编号 | 标题 | 涉及文件 | 依赖 | 验收 |
|---|---|---|---|---|
| **T-B2-1** | 模拟核心抽离 | `renderer/snake-battle/sim.mjs`、`renderer/snake-battle/snake-battle.js` | T-B0-7 | 单测：单机 `endless`/`team` 行为与基线一致（`WORLD` 4200×3000、`TOTAL_SNAKES=10`、`FOOD_COUNT=230` 不变）；`sim.mjs` 零 DOM 依赖（可在 Node 中 import 并 step） |
| **T-B2-2** | 4 个新模式 | `renderer/snake-battle/engine.mjs`（`MODES` +4）、`renderer/snake-battle/sim.mjs`、`renderer/snake-battle/snake-battle.js` | T-B2-1 | 单测：`MODES` 新增 4 键且原 2 键值不变；`duel`（1600×1200/2 蛇/无 AI/120 s）、`scoreRush`（2400×1800/AI 0-6/90 s/可复活）、`shrink`（2400×1800/5 档缩圈/180 s）、`coop`（6 AI/团队分/120 s）规则断言 |
| **T-B2-3** | 主机权威同步 | `renderer/snake-battle/pvp.js`、`renderer/snake-battle/snake-battle.js`、`renderer/snake-battle/snake-battle.html` | T-B2-2 | 脚本：客机伪造死亡上报 → 主机忽略（协议无此类型）、客机仍存活；主机判死亡 → 客机 ≤ 300 ms 收到；单快照 ≤ 16 KB；断线 10 s 重连后蛇位置/长度/分数/剩余时间与主机一致 |

### Batch 3 — 雷霆战机固定步长 / 种子化 / 积分对战（P0，**最高风险**）

| 编号 | 标题 | 涉及文件 | 依赖 | 验收 |
|---|---|---|---|---|
| **T-B3-0** | **基线快照（改造前必做）** | `scripts/thunder-baseline.js`、`test/fixtures/thunder-single-baseline.json` | T-B0-7 | **在动 `game.js` 之前**用固定 `Math.random` 序列 + 固定输入跑单机无尽 600 tick，导出状态快照。这是 T-10「单机零回退」的**唯一比对基准**，**不可事后补做** |
| **T-B3-1** | 确定性战斗核心（`pvp-sim.mjs`）+ tick 化计时 | `renderer/game/pvp-sim.mjs`、`renderer/game/rng.mjs` | T-B3-0 | 单测 T-1（1000 个随机帧间隔 → `hashBattleState()` 与固定 60Hz **完全一致**）、T-5（注入相差 10 分钟的 `now()` → 哈希相等；静态断言 `pvp-sim.mjs` 零 `Date.now`/`Math.random`）、T-6（250 ms 长帧最多补 5 步且 `acc` 归零）。**8 处 `Date.now()` 全部 tick 化**（战局写入 `1520/1613/1616`、门禁 `1640/1680/1724`、渲染读 `1896/1897`；清单见 §0.3）；`SHIELD_MS=9000→540 tick`、`OVERDRIVE_MS=3000→180 tick`，用 `Math.round` |
| **T-B3-2** | 种子化 PRNG + 双流隔离 | `renderer/game/pvp-sim.mjs`、`renderer/game/rng.mjs` | T-B3-1 | 单测 T-2（同种子同输入两次哈希相等）、T-3（两个独立实例同输入哈希相等）、T-7（不同种子哈希不同）。`rngSpawn`/`rngCombat` **不交叉消费**；敌机行为随机由 `hash(seed, 全局序号)` 派生（无状态）。表现类随机（`1296-1300`、**`1704`**、`1625/1626/1629`）保留 `Math.random` 且**不入 `hashBattleState()`** |
| **T-B3-3** | tick 驱动波次 + 同屏上限 + 单机零回退验证 | `renderer/game/pvp-sim.mjs`、`renderer/game/game.js`（仅加 `battle.pvpMode` 分支） | T-B3-2 | 单测 T-4（挂机 vs 积极击杀：`rngSpawn` 序列相同、**第 N 波触发 tick 误差 = 0**）、T-8（静态断言 `queueWave()` 仍含 `!b.enemies.length` 分支且 `wavePolicy` 仅在 `pvpMode` 下赋值）、T-9（单机入口 `wavePolicy==='clear'`、`maxOnField===Infinity`、PRNG 为 `Math.random`）、**T-10（单机 600 tick 与 `thunder-single-baseline.json` 逐 tick `deepEqual`）**。`WAVE_PERIOD_TICKS` 需先实测定标（§13 Q-B）；`maxOnField=24`（§13 Q-C） |
| **T-B3-4** | PvP Survival 模式接入 + 统一机型 + 结算隔离 | `renderer/game/pvp.js`、`renderer/game/game.js`、`renderer/game/game.html` | T-B3-3 | 脚本：双实例同种子开局 → 各自模拟 20 s（1200 tick）→ `wave` 与 `ticks` 一致；一方阵亡后另一方 ≤ 1 s 收到 `dead`；客机上报不同机型被**强制覆盖**；种子 8 位十六进制可见；断线期间本地 `ticks` 继续增长。**断言不写 `userData/game/save.json`**、不调 `gameAction('endlessFinish'/'levelFinish'/'boxOpen')`、金币/养成/宝箱不变；`test/game-increment.test.js` 全绿 |

### Batch 4 — 地牢合作 + 凭证结算（P0，**高风险**）

| 编号 | 标题 | 涉及文件 | 依赖 | 验收 |
|---|---|---|---|---|
| **T-B4-1** | 合作模拟封装 + `uid` + 快照/事件划分 + **hazards 事件化** | `renderer/dungeon/coop-sim.mjs`、`renderer/dungeon/pvp.js`、`renderer/dungeon/dungeon.js`、`renderer/dungeon/dungeon.html` | T-B0-7 | ① **`makeEnemy` 新增 `uid`**（主机分配单调递增整数；单机传 `undefined` 不影响行为）；`hit` 用 `targetUid`；同屏同类怪 uid 互不相同。<br>② **5 类 hazards 全部事件化**（`bullet`/`fan`/`zone`/`beam`）：客机按初始参数本地确定性推进到 `life` 结束；**断言客机可躲避**（未被击中时 `playerHit` 不下发）。<br>③ 客机自己的子弹**不同步**；客机预测范围 = 自身移动 + 自身子弹（仅本地表现）。<br>④ 客机伪造"怪物已死"→ 主机忽略、怪物仍存活；主机判死亡 → 客机 ≤ 300 ms 收到；A 打 50 + B 打 30 → 主机 `e.hp` = 原值 − 80。<br>⑤ **`b.chest` 同步**且**大厅 `openChest()` 不同步**；大厅 6 设施互不影响。<br>⑥ **`art.js` 零改动**（快照不传 `glyph`/`color`/`name`/`atk`/`speed`/`ai`/`radius`，双端按类型 id 查主进程 catalog）；快照 ≤ 500 B/帧 |
| **T-B4-2** | 倒地 / 扶起 / 图腾优先 | `renderer/dungeon/dungeon.js`、`renderer/dungeon/coop-sim.mjs` | T-B4-1 | 单测：有图腾 → 自动复活且不进倒地、图腾消耗且 `useItem` 落盘；无图腾 → 倒地；扶起读条 2 s → HP = `maxHp×30%` + 1500 ms 无敌；双方同时倒地 → `finishBattle(b,false)`；**单机 `b.hp<=0` 路径一字未改**；`test/dungeon.test.js` 34 项全绿 |
| **T-B4-3** | 凭证签发/验签/结算门禁 | `main/pvp-coop-credential.js`、`main/pvp-session.js`、`main/ipc.js`（`coopFinishRun` 分支） | T-B4-2 | `test/pvp-credential.test.js` + `test/pvp-ipc.test.js`：① 无凭证/伪造/篡改击杀数/重放 → 一律拒绝且**不写脏数据**；② 合法凭证 → 结算成功；③ 凭证不可换装备；④ 团队击杀 40 → A 与 B 的 `exp`/`coins` 相等且各自截断；⑤ A 的奇物只影响 A；⑥ 未知 action 仍抛 `未知动作` 且不写脏数据（`test/dungeon.test.js:639` 不回归）；**`main/dungeon.js` 零改动** |
| **T-B4-4** | 合作战绩与伤害占比 | `main/pvp-records.js`、`renderer/dungeon/pvp.js` | T-B4-3 | 单测：战绩新增"地牢合作"类型含地图/是否通关/双方击杀/伤害占比；统计**不计入**对战胜率；结算页两人伤害占比与主机统计一致 |

### Batch 5 — 完整版功能 + 中转服务端（P0/P1）

| 编号 | 标题 | 涉及文件 | 依赖 | 验收 |
|---|---|---|---|---|
| **T-B5-1** | 断线重连全模式 | `main/pvp-session.js`、`renderer/pvp/pvp-client.js`、5 个游戏适配器 | T-B1-3、T-B2-3、T-B3-4、T-B4-4 | 脚本：回合制 120 s / 实时 30 s；雷霆断线本地继续；地牢断线 10 s 重连后位置/HP 与主机一致；超时判负；网络闪断 < 5 s 自动重连 |
| **T-B5-2** | 表情 + 昵称 | `renderer/pvp/emotes.js`、`main/pvp-protocol.js`、`renderer/pvp/pvp-room.js` | T-B5-1 | 单测：白名单外 ID 被拒；含文本消息被拒；连续 2 条间隔 < 3 s 第 2 条被拒；房间保留最近 50 条仅内存；昵称含 `<script>`/换行/超长/emoji 被规范化或拒绝；渲染用 `textContent` |
| **T-B5-3** | 战绩页与设置项 | `renderer/pvp/*`、`main/pvp-records.js`、`main/pvp-config.js` | T-B5-2 | UI 断言：按游戏分组展示 + 清空二次确认；设置项 4 项齐全；导出 JSON 可 `JSON.parse`（P2） |
| **T-B5-4** | 中转服务器 | `server/relay.js`、`server/package.json`、`server/README.md` | T-B0-4 | 脚本：房间路由正确；连续 6 次错误房间码 → 第 6 次返回"尝试过于频繁，请 60 秒后重试"；房间空闲 10 分钟 → 加入返回"房间不存在或已过期"；**日志仅含连接数与错误计数**；`test/pvp-static.test.js` 断言零 `child_process`/`eval` |
| **T-B5-5** | 部署文档 | `docs/PVP-RELAY-DEPLOY.md` | T-B5-4 | 文档含可直接复制的启动命令、完整 nginx 反代配置片段、TLS 证书配置、常见问题 |
| **T-B5-6** | README 能力边界 | `README.md` | T-B5-5 | 全文**无**"支持远程联机"无条件承诺；仅表述"支持通过自建中转服务器进行远程联机"；未配置时明确"仅局域网可用"（当前改为引导用户用 Tailscale/ZeroTier 组虚拟局域网直连，见 §3.8） |

### Batch 6 — 全量回归与打包（P0）

| 编号 | 标题 | 涉及文件 | 依赖 | 验收 |
|---|---|---|---|---|
| **T-B6-1** | 打包配置与绿色版 | `package.json`（`build.files`）、`scripts/package-zip.py` | T-B5-6 | NSIS 安装包可启动；绿色版 ZIP 解压后 `npm start`/直接运行 exe 可进主界面；**`server/` 存在**；**`docs/PVP-RELAY-DEPLOY.md` 存在**；**`resources/app/node_modules/ws` 存在**（否则联机不可用）；`node_modules/bufferutil` 不存在 |
| **T-B6-2** | 全量回归 | — | T-B6-1 | `npm test` **600 既有 + 全部新增** 全绿；5 款游戏单机入口/玩法/存档/界面零变化；象棋/五子棋 AI 四档可开局；贪吃蛇 `endless`/`team` 可玩；雷霆战役/无尽可玩且 `save.json` 读取正常；地牢单机闯关/6 设施/17 成就/`userData/dungeon/` 正常 |
| **T-B6-3** | 联机不回退检查 | `test/pvp-isolation.test.js` | T-B6-2 | 联机全流程后：`userData/game/save.json` 与联机前 `deepEqual`；贪吃蛇 `localStorage` 未被写；`records.json` 不含 `ip`/`port`/`path`/`code` 键 |

### 9.1 任务依赖图

```mermaid
graph TD
    B01[T-B0-1 依赖与常量] --> B02[T-B0-2 协议校验]
    B02 --> B03[T-B0-3 传输与发现]
    B02 --> B04[T-B0-4 会话/凭证/战绩/配置]
    B03 --> B04
    B04 --> B05[T-B0-5 IPC 与 preload]
    B05 --> B06[T-B0-6 渲染层大厅]
    B06 --> B07[T-B0-7 静态扫描与冒烟脚本]

    B07 --> B11[T-B1-1 回合制适配器]
    B11 --> B12[T-B1-2 联机悔棋]
    B12 --> B13[T-B1-3 回合制重连]

    B07 --> B21[T-B2-1 模拟抽离]
    B21 --> B22[T-B2-2 四个新模式]
    B22 --> B23[T-B2-3 主机权威同步]

    B07 --> B30[T-B3-0 基线快照]
    B30 --> B31[T-B3-1 确定性核心+tick化]
    B31 --> B32[T-B3-2 种子化+双流]
    B32 --> B33[T-B3-3 tick波次+同屏上限]
    B33 --> B34[T-B3-4 积分对战]

    B07 --> B41[T-B4-1 合作模拟与快照]
    B41 --> B42[T-B4-2 倒地/扶起/图腾]
    B42 --> B43[T-B4-3 凭证签发与结算门禁]
    B43 --> B44[T-B4-4 合作战绩]

    B13 --> B51[T-B5-1 全模式重连]
    B23 --> B51
    B34 --> B51
    B44 --> B51
    B51 --> B52[T-B5-2 表情+昵称]
    B52 --> B53[T-B5-3 战绩页与设置]
    B04 --> B54[T-B5-4 中转服务器]
    B54 --> B55[T-B5-5 部署文档]
    B55 --> B56[T-B5-6 README 边界]

    B53 --> B61[T-B6-1 打包与绿色版]
    B56 --> B61
    B61 --> B62[T-B6-2 全量回归]
    B62 --> B63[T-B6-3 不回退检查]

    classDef high fill:#ffcccc,stroke:#c00
    classDef base fill:#cce5ff,stroke:#06c
    class B31,B32,B33,B34,B43 high
    class B01,B02,B03,B04,B05,B06,B07 base
```

> **并行度**：Batch 1 / 2 / 3 / 4 全部只依赖 T-B0-7，**可四路并行**。Batch 3 与 Batch 4 是高风险项，建议各由专人负责。

---

## 10. 测试计划

### 10.1 新增单测与覆盖点

| 文件 | 覆盖点 |
|---|---|
| `test/pvp-protocol.test.js` | 信封 8 类拒绝（超 4KB/16KB、非 JSON、未知 `t`、`s` 乱序、`r` 格式、`f` 角色错、`d` 非对象、敏感键）；载荷 25 类校验；房间码 1000 次（6 位 + 字符集 + 不含 `0 O 1 I`）；地址护栏（`8.8.8.8`/`1.1.1.1` 拒，`192.168.1.5`/`127.0.0.1`/`10.0.0.2`/`172.16.0.1` 过）；wss 白名单 6 类非法（`http`/`ws`/`file`/`javascript`/空/相对路径）全部 false、`wss://example.com` true；昵称 5 类（`<script>`/换行/超长/emoji/控制字符）；FNV-1a 已知向量 |
| `test/pvp-credential.test.js` | Ed25519 签发/验签往返；篡改任一字段 → 失败；错误公钥 → 失败；重放（同 nonce 二次）→ `E_PVP_CRED_REPLAY`；过期（`ts` 11 分钟前）→ `E_PVP_CRED_EXPIRED`；字段越界（kills=201 / rooms=21 / chests=21 / 未知 mapId）→ 拒绝；`canonicalize` 字段顺序稳定 |
| `test/pvp-session.test.js` | 状态机全路径（含版本不一致拒绝）；非法消息连续 10 条 → 断开 + 判负 + 进程未崩；9 条非法 + 1 条合法 → 计数清零；`seq` 乱序/重复 → 丢弃；心跳 3 次丢包 → 判断线；120 s / 30 s 重连窗口边界（119 s 成功 / 121 s 超时）；单实例保护（第二个 `PVP_HOST_START` → `E_PVP_BUSY`）；房间已满 → `E_PVP_ROOM_FULL`；开局后加入 → `E_PVP_NOT_READY` |
| `test/pvp-records.test.js` | 写入 201 局 → 保留 200 且丢弃最旧；胜/负/平统计与胜率；最长连胜；**序列化后不含 `ip`/`port`/`path`/`code`/`home` 键**；清空 |
| `test/pvp-ipc.test.js` | 9 通道 handler 存在且返回 `ApiResult` 形状；`PVP_CONFIG_SET` 非法 `serverUrl` 被拒；`coopFinishRun` 无凭证/伪造/重放 → 拒绝且**存档 `deepEqual` 未变**；合法凭证 → `finishRun` 成功；`main/dungeon.js` **未被修改**（哈希断言或 `git diff --stat` 断言） |
| `test/pvp-isolation.test.js` | 联机全流程后 `userData/game/save.json` 未变；贪吃蛇 `localStorage` 写调用次数 = 0；地牢合作结算**确实**写了自己的 `userData/dungeon/` |
| `test/pvp-thunder.test.js` | **T-1~T-11 共 11 项，完整定义见 §4.4.4**：T-1 帧间隔无关性（1000 个随机帧间隔 vs 固定 60Hz → 哈希全等）；T-2 重复可复现；T-3 跨实例一致；T-4 波次 tick 与玩家行为无关（`rngSpawn` 序列相同、第 N 波触发 tick 误差 0）；T-5 逻辑时钟隔离（注入相差 10 分钟的 `now()` → 哈希相等；静态断言 `pvp-sim.mjs` 零 `Date.now`/`Math.random`）；T-6 补步上限（250 ms 长帧最多 5 步且 `acc` 归零）；T-7 种子敏感性；**T-8/T-9/T-10 单机零回退**（静态断言 `queueWave()` 仍含 `!b.enemies.length` 分支；单机默认值 `wavePolicy==='clear'`/`maxOnField===Infinity`/PRNG 为 `Math.random`；**单机 600 tick 与 `test/fixtures/thunder-single-baseline.json` 逐 tick `deepEqual`**）；T-11 既有测试全绿 |
| `test/pvp-board.test.js` | 象棋非法走法（马走日违规）→ 判负；`boardHash` 不符 → 判和；30 步后双端棋盘 `deepEqual`；五子棋 20 手后 `deepEqual`、五连判定一致；`rollbackTo` 与 `undo()` 行为分离（`undo()` 保留 AI 双 pop）；**静态断言联机分支中 `requestAi`/`new Worker`/`hint` 不可达** |
| `test/pvp-static.test.js` | `renderer/**` 零 `new WebSocket(` / `fetch(` / `XMLHttpRequest` / `http(s)://`（注释行除外）；`main/pvp-*.js` 与 `server/**` 零 `child_process` / `exec` / `spawn` / `eval` / `Function(`；`renderer/pvp/**` 零 `innerHTML`（昵称/表情用 `textContent`）；`renderer/pvp/**` 零 `style="` 属性字面量（CSP `style-src 'self'`） |

### 10.2 双实例对局冒烟脚本方案（无显示器环境）

**方案：主进程级 headless 双实例 + 内存 WebSocket 对接，不启动 Electron 窗口。**

```
scripts/pvp-smoke.js
├─ 进程 A（node）：require main/pvp-protocol.js + main/pvp-session.js
│   注入 deps：{ ws: require('ws'), dgram, crypto, now: () => fakeClock, random: seededRng, store: createStore(tmpA) }
│   deps.sender = 假 WebContents：{ send(channel, payload) { record.push({channel, payload}) }, once() {} }
│   → host.start({ game, mode, params, nick })
├─ 进程 B（node）：同上，tmpB
│   → guest.start({ target: { host: '127.0.0.1', port: A.port } })
└─ 驱动脚本：按剧本发 PVP_SEND / 断言 record 中的 PVP_EVENT
```

**关键设计**：

| 项 | 做法 |
|---|---|
| 无显示器 | 不创建 `BrowserWindow`；`PvpSession` 只依赖注入的 `sender` 假对象（`send`/`once`/`isDestroyed`） |
| 无 Electron | `main/pvp-*.js` 全部设计为**可注入 deps**（`ws`/`dgram`/`crypto`/`now`/`random`/`store`），**顶层不 `require('electron')`**（与 `main/dungeon.js`、`main/game-progress.js` 的既有风格一致） |
| 确定性 | `now` 与 `random` 注入；`random` 用 `mulberry32(seed)`，使房间码/凭证 nonce 可复现 |
| 网络 | 真实 `ws` + 真实 `dgram`，走 `127.0.0.1`（私有网段护栏允许回环） |
| 渲染层模拟 | 雷霆/贪吃蛇/地牢的**渲染层**逻辑用 Node 直接 import 其纯模块（`rng.mjs`、`sim.mjs`、`coop-sim.mjs`）驱动；DOM 相关部分用轻量 stub（`document.querySelector` 返回带 `textContent`/`classList`/`dataset` 的假节点） |
| 断言 | 双端 `record` 中的 `PVP_EVENT` 序列 + 最终状态 `deepEqual` |
| 剧本 | ① 建房→发现→加入→握手→准备→开局；② 回合制走子 30 步 + 悔棋；③ 贪吃蛇 15Hz 快照 20 s + 断线重连；④ 雷霆同种子 20 s + 阵亡通知；⑤ 地牢合作通关 + 凭证签发/验签/结算；⑥ 非法消息 10 条；⑦ 版本不一致拒绝；⑧ 中转限流（起 `server/relay.js` 子进程） |

**必须保持全绿的既有测试清单**（600 项，重点关注）：

| 文件 | 项数 | 为什么重点 |
|---|---|---|
| `test/dungeon.test.js` | 34 | 地牢合作改动面最大；`main/dungeon.js` 零改动是设计目标 |
| `test/preload-channels.test.js` | 3 | 内联表键值全等 + 使用集合全等 |
| `test/qa-behavior.test.js` | — | 逐通道循环 + push 集合 + 安全基线 3 行 + 路径穿越守卫 |
| `test/customize-ipc.test.js` | — | 使用集合全等 + `Object.isFrozen(api)` + `ERROR_CODES` 登记 + `SKINS` 恰好四套 |
| `test/companion.test.js` | — | 通道总数 + 陪伴动作白名单 + `default: throw makeError(E_INVALID_ARG, '未知陪伴操作')` |
| `test/drama.test.js` | — | 通道总数 + `connect-src 'none'` |
| `test/game-increment.test.js` | — | 通道总数 + 雷霆存档/宝箱/结算 |
| `test/board-games.test.js` | — | 象棋/五子棋引擎（联机不得改规则） |
| `test/snake-battle.test.js` | — | `engine.mjs` 纯数据层 + 模式 + 存档 |
| `test/dungeon-art.test.js` | — | `art.js` 造型（合作不改绘制） |

**联机不得回退的检查点**：

1. `npm test` 600 既有项**零修改通过**（除 6 个断言文件的数字 90→99 与 push 集合外，**不得修改任何既有断言的语义**）。
2. 雷霆战机：单机无尽模式**波次节奏**（清场后立即下一波）不变；战役关卡可通关；`save.json` 读写正常；Boss 血量公式（`game.js:2766-2768`）不变。
3. 贪吃蛇：`MODES.endless`/`MODES.team` 键值不变；`startGame('endless')` 行为不变；`WORLD`/`TOTAL_SNAKES`/`FOOD_COUNT` 不变；单机金币与排名正常。
4. 地牢：单机 `b.hp <= 0` 路径不变；6 设施可用；17 成就判定不变；`userData/dungeon/` 存档结构不变。
5. 象棋/五子棋：单机 AI 四档可开局；单机 `undo()` 行为不变（含五子棋 AI 双 pop）；`hint()` 可用。
6. 未联机用户零感知：5 款游戏默认进入单机；卡片上新增按钮不遮挡既有按钮。
7. 打包：NSIS 与绿色版均可启动；绿色版**含** `node_modules/ws`、`server/`、`docs/PVP-RELAY-DEPLOY.md`。

---

## 11. 共享知识（跨文件约定）

### 11.1 命名

| 类别 | 约定 | 示例 |
|---|---|---|
| 主进程联机模块 | `main/pvp-*.js`（CommonJS） | `main/pvp-protocol.js` |
| 渲染层联机模块 | `renderer/pvp/*.js`（ESM） | `renderer/pvp/pvp-client.js` |
| 渲染层纯逻辑模块 | `*.mjs`（可被 Node 直接 import 供测试） | `renderer/game/rng.mjs` |
| IPC 常量 | `PVP_*`（`main/constants.js`）；通道字符串 `pvp:xxxYyy`（小写驼峰） | `PVP_HOST_START: 'pvp:hostStart'` |
| preload 方法 | `pvpXxx`（`pvpHostStart`）；事件订阅 `onPvpEvent` | — |
| 错误码 | `E_PVP_*` | `E_PVP_ROOM_INVALID` |
| 协议消息类型 | 小写驼峰 | `helloAck`、`coopCred`、`undoReq` |
| 协议字段 | 小写驼峰；缩写：`s`=seq、`r`=roomCode、`f`=from、`d`=data、`t`=type、`v`=version | — |

### 11.2 错误处理

| 层 | 约定 |
|---|---|
| 主进程 IPC handler | 一律 `handle(channel, fn)`（`main/ipc.js` 的 `wrap`）→ 抛 `makeError(code, message)` → 自动转 `ApiResult.error`；**不得**让异常逃逸到渲染层 |
| 纯函数模块 | 抛 `Error`（带 `.code`）；不写副作用 |
| 协议校验 | **不抛异常**，返回 `{ok:false, code}`；调用方决定丢弃/断开 |
| 渲染层 | `await buddyAPI.pvpXxx()` 后**必须**检查 `res.ok`；失败时用 `res.error.message`（中文）展示 |
| 网络层 | 所有 `socket.on('error')` 必须有 handler（否则进程崩溃）；`close` 事件必须清理定时器 |
| 缺依赖 | `ws` 用**惰性 require + 明确中文错误**（沿用 `main/music-plugin.js:36-40` 的 `lazyModule` 范式）：缺失时 `PVP_HOST_START` 返回 `E_PVP_NO_WS`，UI 置灰联机入口 |

### 11.3 消息校验辅助函数（`main/pvp-protocol.js` 统一导出，禁止各模块自写）

```js
isStr(v, max)            // typeof v === 'string' && v.length <= max
isInt(v, min, max)       // Number.isInteger(v) && v >= min && v <= max
isFloat(v, min, max)     // Number.isFinite(v) && v >= min && v <= max
isBool(v)                // v === true || v === false
isEnum(v, whitelist)     // whitelist.includes(v)
isObj(v)                 // v !== null && typeof v === 'object' && !Array.isArray(v)
isArr(v, max)            // Array.isArray(v) && v.length <= max
matchRe(v, re)           // isStr(v, 256) && re.test(v)
stripUnknown(obj, keys)  // 返回只含 keys 的新对象（不修改入参）
stripSensitive(obj)      // 命中 SENSITIVE_KEYS 则返回 null（整条丢弃）
fnv1a32(str)             // 返回 8 位十六进制
```

### 11.4 日志与隐私

| 规则 | 说明 |
|---|---|
| **禁止传输** | 文件路径、绝对目录、用户目录、API Key/Token、聊天历史、AI 对话内容、`settings` 全量、存档内容、房间码（战绩中）、IP（战绩中）、端口（战绩中） |
| **禁止落盘** | 对局消息内容、凭证、会话令牌、主机私钥 |
| 允许落盘 | `userData/pvp/records.json`（仅 §5.4 字段）、`settings.json` 的 `pvp` 分组 |
| 日志 | 主进程日志只记**事件类型 + 错误码 + 计数**，不记载荷；中转服务器日志**仅含连接数与错误计数**（S-07） |
| 昵称 | 规范化：剥离控制字符 → 截断 12 → 校验 `^[\u4e00-\u9fa5A-Za-z0-9_]+$` → 失败则回落默认 `玩家XXXX`（`crypto.randomBytes(2).toString('hex').toUpperCase()`） |
| 渲染 | 昵称/表情/提示文本一律 `textContent`，**禁止 `innerHTML`**（S-09）；**禁止 `style="…"` 属性**（CSP `style-src 'self'`），动态样式用 `el.style.x = …` |
| 静态守护 | `test/pvp-static.test.js` 扫描 `renderer/**` 与 `main/pvp-*.js` / `server/**` |

### 11.5 时间与随机源注入（便于测试）

| 注入点 | 签名 | 默认 | 测试替身 |
|---|---|---|---|
| 时钟 | `now: () => number`（ms） | `Date.now` | `() => fakeClock`（可 `advance(ms)`） |
| 随机 | `random: () => number`（0..1） | `Math.random` | `mulberry32(seed)` |
| 加密随机 | `randomBytes: (n) => Buffer` | `crypto.randomBytes` | 固定字节序列 |
| 存储 | `store` | `getStore()` | `createStore(tmpDir)` |
| 传输 | `ws`, `dgram` | `require('ws')`, `require('node:dgram')` | 内存 mock 或真实本地回环 |
| 推送目标 | `sender` | `event.sender` | `{ send(ch, p) {...}, once() {}, isDestroyed: () => false }` |

**纪律**：`main/pvp-*.js` **顶层不得 `require('electron')`**（与 `main/dungeon.js`、`main/game-progress.js`、`main/store.js` 一致），否则无法在 Node 中单测。

### 11.6 时间与时区

| 项 | 约定 |
|---|---|
| 协议内时间戳 | 毫秒整数；跨机比较只用**差值**（RTT、倒计时），**不比较绝对值**（两端时钟可能不同步） |
| 雷霆 `startAt` | 主机时间戳；客机按本地时钟对齐，允许 ±200 ms 误差（PRD §4.4.4） |
| 战绩 `ts` | 本机毫秒时间戳，展示时转本地时区 |
| 凭证 `ts` | 主机时间戳；客机用**自己**的 `now()` 判 10 分钟有效期（两端时钟差 > 10 分钟时可能误判 → 建议容差 ±60 s） |

---

## 12. 风险与回滚

### 12.1 高风险项与缓解

| 编号 | 风险 | 等级 | 缓解 | 回滚开关 |
|---|---|---|---|---|
| **K-01** | **雷霆改造影响单机手感/数值**（`game.js` 2841 行战斗核心） | **高** | **team-lead 裁决：新建联机专用生存对决模式，单机战役与现有无尽零改动。** ① 确定性核心放在**新文件** `renderer/game/pvp-sim.mjs`，单机 `game.js` 只加 `battle.pvpMode` 分支（单机不设该字段 → 分支不可达）；② 共享 `ships.js` 绘制与机型 catalog，隔离波次/计时/随机/结算（清单见 §4.4.5）；③ **改造前先导出单机基线快照**（T-B3-0），改造后用 T-10 逐 tick `deepEqual` 证明零回退；④ 8 处 `Date.now()` 换算用 `Math.round`（`SHIELD_MS=9000→540 tick`、`OVERDRIVE_MS=3000→180 tick`） | `battle.pvpMode`（单机不设）；`pvp.thunderDeterministic` flag 关闭时联机退回可变步长，但 UI **必须**提示"公平性降级" |
| **K-02** | **波次依赖清场**（`game.js:1740` 已确认，team-lead 与 PM 均已独立复核） | **高** | 联机专用模式内波次**只看 tick 不看清场**：`waveTicks >= WAVE_PERIOD_TICKS` → `queueWave()`。`WAVE_PERIOD_TICKS` **必须实测定标**（先跑 20 局单机无尽统计清场耗时中位数，**不得凭感觉取值**，见 §13 Q-B）；同屏敌机上限 `maxOnField=24` 防叠加爆炸（§13 Q-C） | `pvp.thunderTickWaves` flag；关闭时联机退回清场推进，UI **必须**提示"公平性降级" |
| **K-19** | **地牢敌机 `id` 非唯一**（`dungeon.js:1643` `id: def.id \|\| ''` 是类型 id），同屏同类怪重复 → `hit{targetId}` 无法定位 | **高**（PRD 未提） | `makeEnemy` 新增主机分配的单调递增 `uid`；`hit` 与快照一律用 `uid`；`id` 保留为类型 id 供 `art.js` 选造型；单机传 `undefined` 不影响行为 | 无（结构性必需） |
| **K-20** | **地牢敌方弹幕/危险区不同步则客机无法躲避**（`b.hazards` 5 类全部伤害玩家） | **高**（PRD 未提） | 5 类（`bullet`/`fan`/`zone`/`beam`）**全部事件化**：主机下发初始参数，客机按确定性规则本地推进到 `life` 结束；客机本地判定是否被击中，受伤由主机 `playerHit` 权威裁决。**不需要** 15Hz 同步弹幕（省带宽且可躲避） | `pvp.hazardsSync` flag；关闭时合作模式**不可用**（明确提示），不降级为"弹幕不同步" |
| **K-03** | 贪吃蛇客机预测回滚抖动 | 中 | 100 ms 插值缓冲 + 冲突以主机为准；RTT > 600 ms 关闭预测；局域网典型 RTT < 5 ms | `predictionEnabled` 开关 |
| **K-04** | **`ws` 打包风险**：① 可选原生依赖；② **绿色版不含 `node_modules/ws`** | **高** | ① `npm i ws --omit=optional` + 打包前断言无 `bufferutil`/`utf-8-validate`；② **改 `scripts/package-zip.py` 复制 `node_modules/ws`**；③ `ws` 惰性 require + 缺失时 `E_PVP_NO_WS` + UI 置灰；④ 打包后**实测绿色版可联机** | 无需开关（缺失时自动降级为"联机不可用"，单机不受影响） |
| **K-05** | IPC 90→99，6 个断言文件遗漏 | 中 | §6.2 逐条清单；`qa-behavior` push 集合**必须**加 `PVP_EVENT`；以 `npm test` 全绿为准入 | 无（编译期/测试期问题） |
| **K-06** | 联机污染单机存档 | 中 | §4.6 隔离表；`test/pvp-isolation.test.js` 断言 `save.json` 与 `localStorage` 未变 | 无（结构性隔离） |
| **K-07** | 用户误以为"交付即支持远程联机" | 中 | 未配置时互联网选项置灰 + 原文提示；README 与发布说明按 §1.4 表述；`test/pvp-static.test.js` 可加"文案扫描"断言 README 不含"支持远程联机" | 无 |
| **K-09** | **凭证机制复杂度** | 中 | 复用 Node 内置 `node:crypto` Ed25519（零依赖）；凭证字段固定 10 个；**`main/dungeon.js` 零改动**；`test/pvp-credential.test.js` 覆盖 8 类攻击 | `coopSettleEnabled` 开关；关闭时合作模式**不结算**（明确提示"合作结算暂不可用"），不降级为"无凭证结算" |
| **K-10** | 客机命中主机裁决，高延迟"打中判未中" | 中 | 已在 §4.5 诚实说明；局域网 RTT < 5 ms 影响小；界面不承诺"命中必中" | 无（设计固有） |
| **K-11** | 地牢客机状态回滚抖动 | 中 | 同 K-03 | 同 K-03 |
| **K-12** | 改动 `main/dungeon.js` 影响 34 项测试 | **低（本设计已归零）** | **凭证门禁放在 `main/ipc.js`，`main/dungeon.js` 零改动**；`test/pvp-ipc.test.js` 断言 `main/dungeon.js` 未被修改 | 无需（未改动） |
| **K-13** | 倒地/扶起与既有 `tryRevive`/失败判定冲突 | 中 | 图腾优先（复用 `tryRevive`）；倒地分支**仅在合作模式**插入 `dungeon.js:1847` 之前；单机路径一字不改 | `coopDownedEnabled` 开关；关闭时合作模式退回"单人倒下即失败" |
| **K-14** | 地牢主机权威与"战斗判定在渲染层"铁律的衔接 | 中 | 主机权威 = **主机渲染层**权威；结算仍回**各自主进程**；**无任何"主机渲染层直接写客机存档"的路径**（凭证只触发客机自己的 `finishRun`）；`art.js` 双端绘制只需同步实体状态 | 无（架构性保证） |
| **K-15** | **`PVP_EVENT` 推送路由**（`winMgr.send` 只发面板窗） | 中 | 会话直推 `event.sender`；**`main/windows.js` 零改动** | 无 |
| **K-16** | **入口 `?mode=pvp`**（`openTool` 不支持 query + 单例只 focus） | 中 | 改 `openTool(tool, query?)`；已开窗口时 `loadURL(def.url + query)` 导航 | 无（不改则联机入口从卡片不可用，但游戏内标题页入口仍可用） |
| **K-17** | **两个"宝箱"混淆**（大厅 `openChest()` vs 战斗内 `b.chest`） | 中 | §4.5 明确区分；`test/pvp-static.test.js` 或 code review checklist 标注 | 无 |
| **K-18** | **CSP `style-src 'self'`** 导致联机 UI 内联样式失效 | 低 | 全部样式放 `renderer/pvp/pvp-ui.css`；动态样式用 CSSOM；静态扫描禁 `style="` | 无 |

### 12.2 Feature Flag（回滚开关）

**必须提供**：`main/constants.js` 新增 `PVP_ENABLED`（默认 `true`），并在 `main/pvp-config.js` 支持运行时覆盖（写入 `settings.json` 的 `pvp.enabled`）。

| Flag | 默认 | 关闭后行为 |
|---|---|---|
| `pvp.enabled` | `true` | 5 张游戏卡片**不显示**联机按钮；游戏内标题页**不显示**"联机"分段；`PVP_HOST_START`/`PVP_JOIN` 返回 `E_PVP_NOT_READY`；**单机 100% 不受影响** |
| `pvp.thunderDeterministic` | `true` | 雷霆联机退回可变步长 + `Math.random`（**失去同种子公平**，UI 必须提示"公平性降级"） |
| `pvp.thunderTickWaves` | `true` | 雷霆联机波次退回清场推进（同上提示） |
| `pvp.hazardsSync` | `true` | 地牢合作模式**不可用**（明确提示"危险物同步未启用"），**不降级为弹幕不同步** |
| `pvp.coopSettle` | `true` | 地牢合作**不结算**（明确提示），不降级为无凭证结算 |
| `pvp.coopDowned` | `true` | 地牢合作退回"单人倒下即失败" |
| `pvp.prediction` | `true` | 贪吃蛇/地牢客机关闭本地预测（纯插值） |
| `pvp.relayEnabled` | `true` | 互联网选项隐藏，引导使用 Tailscale/ZeroTier 虚拟局域网直连 |

**回滚演练要求**：每个 flag 关闭后 `npm test` 必须仍全绿，且单机玩法零变化。

---

## 13. 待明确事项

> 仅列**真正需要决策**的问题。均给默认建议，未反对即按默认执行。

| # | 问题 | 默认建议 | 影响 |
|---|---|---|---|
| **Q-A** | **单机 `finishRun` 无对局状态门禁**（渲染层可任意调用刷资源，v3.5.0 既有漏洞）。是否在本次顺带修复（引入"对局票据"：`enterMap` 签发 `runId`，`finishRun` 消费）？ | **本次不做**。理由：① 与联机无关，属既有单机问题；② 需改 `main/dungeon.js` 的 `enterMap`/`finishRun`，直接威胁 34 项既有测试与 K-12 归零目标；③ 用户未提出诉求。建议**单独立项**（v3.7.0），并作为 §12 K-09 的长期加固方向 | 若不做：凭证机制对"客机自刷"无防护（但单机本来就能自刷，**不构成联机引入的新风险**）。若做：需额外 1 个批次 + 34 项测试回归 |
| **Q-B** | 雷霆联机 `WAVE_PERIOD_TICKS` 的具体取值 | **必须先实测后定**：跑 20 局单机无尽，统计"清场耗时"中位数，取该值（预期 `34*(count-1) + 240` 左右）。**不得凭感觉取值**。该值随 `params` 下发，双端必须相同 | 取值过小 → 联机难度过高（同屏敌机堆积）；过大 → 节奏拖沓。**且直接影响 T-4 单测的波次 tick 断言** |
| **Q-C** | 雷霆联机 `maxOnField` 取值 | **24**（现有每波封顶 18，留 33% 余量）。需实测帧率后确认 | 过小 → 敌机被压制、难度失真；过大 → 掉帧 |
| **Q-D** | 贪吃蛇联机是否计入单机金币/排名 | **不计入**（PRD 未要求，且避免污染单机存档）。UI 明确提示"联机对局不计入单机金币与排名" | 若用户希望计入，需新增"联机战绩 → 金币"兑换规则，扩大范围 |
| **Q-E** | `package.json` 的 `electron` devDependency 与实际 `node_modules/electron/dist`（30.5.1）不一致，是否在本次对齐？ | **本次不动**（避免触发 Electron 降级重装与打包链变化，风险远大于收益）。但**必须在 §0 记录**，并在打包前确认 `electronDist: node_modules/electron/dist` 指向的仍是 30.5.1 | 若未来 `npm ci` 重装，会降到 20.16.0 → Node 16 → **`ws@8` 仍可用**，但 Ed25519 仍可用（Node 16 有 `generateKeyPairSync`），全局 `fetch` 不可用（本设计未依赖）。**风险可控** |
| **Q-F** | 中转服务器是否需要 `ws://`（无 TLS）直连模式？ | **不需要**。客户端 R-07 只接受 `wss://`；无 TLS 时用户必须在 nginx / Cloudflare 后终止 TLS。部署文档给出完整 nginx 配置 | 若提供 `ws://`，违反 S-04；不建议 |
| **Q-G** | 绿色版是否也打包 `docs/PVP-RELAY-DEPLOY.md`？ | **是**（PRD R-36 要求）。需改 `scripts/package-zip.py` 的 `docs/` 排除逻辑，加单文件白名单 | 不改则 R-36 不满足 |
| **Q-H** | 凭证有效期 10 分钟是否考虑两端时钟偏差容差？ | **加 ±60 s 容差**（即客机接受 `ts` 在 `[now-11min, now+1min]`）。理由：两端时钟可能不同步，容差避免误判过期 | 无容差 → 极少数时钟偏差大的用户合作结算失败 |
| **Q-I** | 地牢敌机 `uid` 的分配与生命周期 | **主机按房间内单调递增整数分配**，房间销毁即作废；`uid` **不进快照以外的地方**，不落盘。单机 `makeEnemy` 传 `undefined` | 若 `uid` 落盘会与单机存档结构冲突（违反"单机存档结构不变"） |
| **Q-J** | 雷霆联机时长上限 | **默认 180 s**（`params.durationSec` 可调，范围 60..600）。双方存活到上限则比分数，同分平局 | 过短 → 难度曲线未展开就结束；过长 → 单局疲劳 |

---

## 附录 A：事实核查证据索引

| 主题 | 文件:行号 |
|---|---|
| Electron 实际版本 | `node_modules/electron/dist/version`（`30.5.1`）；实跑 `electron.exe` 输出 `ELECTRON_VER=30.5.1 NODE_VER=20.16.0 CHROME_VER=124.0.6367.243 HAS_GLOBAL_WEBSOCKET=undefined HAS_DGRAM=function HAS_ED25519=function HAS_WS_MODULE=NO` |
| `package.json` 声明 | `package.json:21` `"electron": "^20.16.0"`；`:15-19` dependencies（无 `ws`）；`:25` `engines.node >= 22`；`:31-37` `build.files`；`:38-44` `extraResources` |
| IPC 90 | 实测 `Object.values(IPC).length = 90`，`new Set(values).size = 90`；`main/constants.js:9` |
| 6 个断言 | `test/companion.test.js:559`；`test/drama.test.js:171`；`test/game-increment.test.js:444`；`test/qa-behavior.test.js:585`（+ push 集合 `:575-577`，逐通道循环 `:577-584`）；`test/customize-ipc.test.js:107`；`test/preload-channels.test.js:45`（+ 内联表全等 `:37`，提取正则 `:21`/`:25`） |
| 测试基线 | `npm test` → `# tests 600 / # pass 600 / # fail 0` |
| 雷霆主循环 | `renderer/game/game.js:2097`、`:2099`、`:2100`；`loop` 定义 `:2088` |
| 雷霆波次（K-02） | `game.js:1740`（`!b.enemies.length && !b.bossDead`）、`:1746-1748`（注释"清完一波立刻排队下一波"）、`:1783`（敌机唯一移除条件）、`:1513`（`queueWave` 定义）、`:1515`（`battle.wave += 1`）、`:1523`（`count = min(4 + wave*2, 18)`）、`:1528`（`delay: i * 34`） |
| 雷霆 `Date.now()`（19） | 战局写入 `1520/1613/1616`；战局门禁 `1640/1680/1724`；渲染读 `1896/1897`；HUD/上报 `2019/2078/2079/2796`；非战斗 `232/310/317/330/456/496/779` |
| 雷霆 `Math.random`（16） | `game.js:1296,1297,1298,1299,1300,1525,1551,1555,1557,1573,1577,1625,1626,1629,1653,1704` |
| 雷霆战局 `Date.now`（6） | `game.js:1520,1613,1616,1640,1680,1724` |
| 雷霆波次依赖清场 | `game.js:1740`（`!b.enemies.length && !b.bossDead`）、`:1746-1748`（`queueWave()`，注释"清完一波立刻排队下一波"）、`:1783`（敌机唯一移除条件）、`:1513`（`queueWave` 定义）、`:1515`（`battle.wave += 1`）、`:1523`（`count = min(4 + wave*2, 18)`）、`:1528`（`delay: i * 34`） |
| 雷霆 `queueWave` | `game.js:1514-1543` |
| 贪吃蛇 `engine.mjs` 导出 | `renderer/snake-battle/engine.mjs:3,5,16,17,18,29,44,67,76,87,104,109,117,150,165,172` |
| 贪吃蛇模拟位置 | `renderer/snake-battle/snake-battle.js:15`（`WORLD`）、`:25`（`FOOD_COUNT`）、`:27`（`TOTAL_SNAKES`）、`:241/277/296/374/417/466/475/490/506/769/950` |
| 象棋引擎 | `renderer/xiangqi/engine.mjs:2,3,4,5,21,30,31,32,36,106,115,138,147,151,160,167,185,234,271` |
| 五子棋引擎 | `renderer/gomoku/engine.mjs:2,3,15,16,17,19,36,55,63,90,130` |
| AI Worker | `renderer/xiangqi/xiangqi-worker.js`；`renderer/gomoku/gomoku-worker.js`；触发点 `xiangqi.js:163,177-180`；`gomoku.js:68-70,84` |
| 象棋悔棋 | `renderer/xiangqi/xiangqi.js:213`；测试钩子 `:250` |
| 五子棋悔棋（含 AI 分支） | `renderer/gomoku/gomoku.js:83`；测试钩子 `:88` |
| 地牢 `finishRun` | `main/dungeon.js:730-858`；`:735` kills、`:738` rooms、`:739-740` exp/coins、`:748` chests、`:751` loot、`:796` equipSelection、`:830-832` 截断、`:844` 成就 |
| 地牢 `act` / 未知动作 | `main/dungeon.js:675`、`:988`（`default: throw new Error('未知动作')`）、`:990`（`write(save)`） |
| 地牢 `enterMap`（无状态标记） | `main/dungeon.js:722-729` |
| 地牢 `evaluateAchievements` | `main/dungeon.js:537-556`；导出 `:1048` |
| 地牢 IPC + 经验回写 | `main/ipc.js:1126-1144`（`DUNGEON_STATE`）、`:1145-1163`（`DUNGEON_ACTION`）、`:1151-1158`（`addExp`） |
| 地牢 `tryRevive` / `damagePlayer` | `renderer/dungeon/dungeon.js:1813-1822`、`:1824-1848`（`:1846-1847` 死亡分支） |
| 地牢 `updateBattle(dt)` | `renderer/dungeon/dungeon.js:2696`；主循环 `:3249-3251`；`frameMax: 50` 在 `:23` |
| 地牢敌机结构（`uid` 障碍） | `dungeon.js:1638-1647` `makeEnemy`；**`:1643` `id: def.id \|\| ''` 是类型 id 非实例 id** |
| 地牢危险物 `b.hazards`（5 类） | `fireHazardBullet:1849`（`bullet`）；`useBossSkill:1855-1895`（`fan:1861` / `zone:1865` / `beam:1884` / `fan:1891`）；推进 `:2022`；绘制 `:2998` |
| 地牢命中/伤害 | `hitEnemy:1730`（`e.hp -= dmg`、`e.dead`、`b.kills += 1`）；`attack:1782`；`weaponDamage`（读客机自己的 `activeWeapon`/`currentClass`/`catalog`/`save.upgrades.weapon`/`b.bonus`/`b.buffs`）；**`:1789` 刺客暴击** |
| 地牢 `art.js` 纯度（K-14 ⑤） | 6 个导出：`drawFacility:415`、`drawHero:446`、`drawMonster:819`、`drawBoss:1029`、`drawChest:1105`、`drawAlly:1156`；**`Math.random` = 0 处**；顶层仅 `const TAU:16` + 5 个 `Object.freeze` 常量表（`FACILITIES:400`/`MONSTERS:794`/`MONSTER_COLORS:801`/`BOSSES:1010`/`BOSS_COLORS:1015`）；**无 `import`**；文件 52,234 字节 |
| 地牢设施分派 | `renderer/dungeon/dungeon.js:1486-1495`（`lab/wheel/chest/portal/smithy/shrine`） |
| 地牢战斗内宝箱 | `renderer/dungeon/dungeon.js:1657,2344,2367-2373,2762-2770,2937` |
| 地牢 `finishBattle` | `renderer/dungeon/dungeon.js:2779-2830`（`:2810` 提交 `finishRun` 的 8 字段） |
| 地牢 `Math.random`（9） | `renderer/dungeon/dungeon.js:293,300,304,1645,1673,1674,1789,1942(×2)` |
| 地牢主循环 dt | `renderer/dungeon/dungeon.js:23`（`frameMax: 50`）、`:3250`；文件 150,895 字节（K-14 描述的 150KB 准确） |
| PRD 版本 | `docs/PVP-PRD.md` 实测 **768 行**；K-14 在 `:764` |
| 地牢测试 | `test/dungeon.test.js`（34 项）；`:639` 未知 action 测试 |
| `store` | `main/store.js:32-37`（`FILE_KEYS`）、`:54`、`:64-67`、`:96`（`mkdirSync`）、`:455-456` |
| 雷霆存档路径 | `main/game-progress.js:705` |
| `tools.js` | `main/tools.js:16-31`（`TOOLS`）、`:91-131`（`openTool`，`:114` `loadURL`，`:96-99` 单例 focus）、`:139-143`（`getToolWindow`） |
| `companion.js` 卡片 | `main/companion.js:123-144` |
| 协议处理器 | `main/index.js:58`（`registerSchemesAsPrivileged`）、`:85-111`（`resolveRendererFile`）、`:113-160`（`registerRendererProtocol`，`:157-159` `.js`/`.mjs` → `text/javascript`）、`:145-147`（穿越守卫） |
| `ApiResult` 约定 | `main/ipc.js:105-152`（`makeError`/`ok`/`fail`/`wrap`）、`:161-165`（`emit`） |
| `winMgr.send` 路由 | `main/windows.js:516-533`（`else` → `sendToPanel`） |
| CSP | `renderer/{game,xiangqi,gomoku,snake-battle,dungeon}/*.html`：`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: buddy:; font-src 'self' data:; connect-src 'none'`（xiangqi/gomoku 另有 `worker-src 'self'`） |
| 既有静态扫描 | `test/qa-behavior.test.js:550-566`（覆盖 5 个固定文件） |
| 绿色版打包 | `scripts/package-zip.py:36-39`（`APP_FOLDERS`/`APP_FILES`/`THREE_FOLDERS`）、`:89-113`（`add_app`，无通用 node_modules 复制）、docstring（排除 `test/ docs/`） |
| 缺依赖容忍范式 | `main/music-plugin.js:36-40`（`lazyModule`）、`main/game-downloads.js:242` |

---

*文档结束。本设计为增量文档，仅描述 v3.6.0 联机对战新增/变更部分。所有与 PRD 的冲突均已在 §0 与 §4.7 明确标注并给出处置。*
