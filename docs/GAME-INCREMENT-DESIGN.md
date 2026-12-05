# 雷霆战机增量 — 架构设计与有序任务分解（GAME-INCREMENT-DESIGN）

| 项目 | 内容 |
| --- | --- |
| 文档 | `docs/GAME-INCREMENT-DESIGN.md` |
| 版本 | v1.0（对齐 `docs/GAME-INCREMENT-PRD.md` v1.0） |
| 架构师 | 高见远（Gao，software-architect） |
| 上游 | 增量 PRD（§4.1/§4.2/§4.3/§4.4/§4.5/§4.6/§4.7/§4.8 规则表） + `docs/GAME.md` v1.9.0 + QA 实测行号 |
| 下游 | 工程师按 §7 任务列表实现，QA 按 §6 风险与契约写用例 |
| 纪律 | 不写实现代码、不改源码；纯本地离线；IPC 通道不扩张；旧档兼容；渲染层只读 |

> **基线校验（架构师实测，2026-11-30）**：`main/constants.js` 的 `IPC` 通道数为 **82**（`test/companion.test.js:559` 断言 76+3+3=82）。任务书中写的「当前 68」与实际代码不符，本设计按实际值 82 执行；**本增量不新增任何通道**，故断言无需改动。
> 当前 `npm test` 基线 **436/436**（`test/game-progress.test.js` 480 行）。

---

## 1. 实现方案总览

### 1.1 数据权威边界（最高约束）

```
┌─────────────────────── 主进程（唯一权威） ───────────────────────┐
│  main/game-progress.js                                            │
│   · 存档读写 / normalizeSave 白名单 / writeAll 原子落盘            │
│   · 抽奖（含十连）/ 熔炼 / 精炼 / 机甲配方 / 战神合成              │
│   · 难度解锁判定 / 难度倍率结算 / 成就判定与幂等写盘               │
│   · view() 下发 save + catalog（规则表）+ rules                    │
│  main/ipc.js                                                       │
│   · GAME_ACTION 白名单（新增 4 动作）/ GAME_FINISH 透传 difficulty │
│   · COMPANION_ACTION case 'state' 聚合 game + dungeon 成就（只读） │
└──────────────────────────────┬────────────────────────────────────┘
                  game:state / game:finish / game:action（3 通道，不扩张）
┌──────────────────────────────▼────────────────────────────────────┐
│  渲染层（只读展示，零写盘、零解锁判定、零硬编码概率）              │
│   renderer/game/game.js + ships.js    （游戏窗口）                 │
│   renderer/companion/companion.js     （手机成就页，只读聚合数据） │
└───────────────────────────────────────────────────────────────────┘
```

- **难度选中态是渲染层本地 UI 变量** `currentDifficulty`（默认 `normal`，每次 `applySave` 用 `catalog.unlocks` 校验），**不入存档**——它只是视图筛选条件，不产生权威数据；解锁与否由主进程 `catalog.unlocks` / `levelsByDifficulty` 判定。
- **手机成就零新 IPC**：`main/ipc.js:935 case 'state'` 的返回对象里追加 `achievements` 聚合字段；由函数提升的 `gameService(deps, store)`（`ipc.js:198-207`）与 `dungeonService()`（`ipc.js:986-995`）组装。渲染层直接读 `companionAction('state')` 返回值。
- **概率零硬编码**：`view().catalog.boxes` 下发 `weights / partChance / price`，弹层按公式实时算；`catalog.smelt` / `catalog.difficulty` / `catalog.mechRecipes` 同理。

### 1.2 新字段表与 v1→v2 迁移

`SAVE_VERSION: 1 → 2`（`main/game-progress.js:27`）。**关键改动**：现有 `normalizeSave` 在 `raw.version !== SAVE_VERSION` 时直接回落全新存档（`:718`），v2 必须**显式接受 v1 并迁移**，否则老玩家进度全丢。

| 字段 | 类型 | 默认 | 权威写入点 | 说明 |
| --- | --- | --- | --- | --- |
| `version` | number | `2` | `freshSave` | 升版；v1 走迁移分支 |
| `levelsByDifficulty` | `{normal,hard,hero}` × `{[id]:{cleared,stars,best}}` | 三档空 | `finishLevel` | **新权威**；每档 60 关独立进度/首通 |
| `levels` | `{[id]:{cleared,stars,best}}` | `{}` | `finishLevel`（仅 normal 镜像） | **保留兼容镜像** = `levelsByDifficulty.normal`；旧测试/图鉴逻辑继续可用 |
| `stardust` | number `0..1e9` | `0` | `smeltPlane`（+）/ `refinePlane`（−） | 熔炼产出、精炼消耗的星尘 |
| `stats.smelted` | number | `0` | `smeltPlane` | 熔炼工匠（≥50）成就计数 |
| `stats.draw10` | number | `0` | `openBox10` | 十连召唤成就计数 |
| `wargod` | `{level:0..3, fused:mechId[]}` | `{level:0,fused:[]}` | `synthWargod` | `level` 0=未拥有；`fused` 有序、去重、≤6，记录已消耗机甲 |
| `achievements` | `{[gId]:true}` | `{}` | `syncAchievements`（各动作后调用） | 9 项游戏成就旗标，只增不减（幂等） |
| `unlocks` | `{hard:bool, hero:bool}` | 双 false | `recomputeUnlocks` | 单向不可逆；每次读档按条件重算只升不降 |
| `questMarks` | `{normal:{},hard:{},hero:{}}` of `{[id]:true}` | 三档空 | `finishLevel` | 高难度每档每关首通去重（见 §3.3 决策 D6） |

**迁移规则（v1 → v2，在 `normalizeSave` 内）**：

1. v1 的 `raw.levels`（旧扁平结构）→ `levelsByDifficulty.normal`，并镜像回 `levels`；`hard`/`hero` 为空。
2. 新增字段缺失一律取上表默认值；非法值（负数/越界/非白名单 id）按现有 `num()` / 白名单范式回落。
3. `unlocks` 依条件重算：`normal` 60 关全清 → `hard=true`；`wargod.level===3` → `hero=true`（只升不降）。
4. `achievements` 依当前权威数据**推导补齐**（见 §3.4），已为 true 的永不清除。
5. `wargod.level>0` 但机库无 `mech-wargod` 实例时补建；`level===0` 时若存在则移除（保持一致）。
6. 旧存档中未知机型/机甲 id 仍走 `normalizePlane` 白名单过滤，未知 shape 由 `ships.js` 回落 `drawFalcon`。

### 1.3 技术选型与架构模式

沿用现有栈，无新增语言/框架：Electron + 原生 JS（CommonJS 主进程 / ESM 渲染层）+ Canvas 程序化绘制 + Node `node:test`。模式为 **Service-Repository**（主进程 service 单例 + JSON 原子写）+ **Read-Only View Model**（`view()` 一次下发 save+catalog+rules）+ **事件委托**（渲染层）。新增能力全部落在既有文件内，不新建源码文件（最小必要变更）。

---

## 2. 文件清单（相对路径，逐文件说明）

> 路径根：`C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/buddy-desktop-pet/`

### 2.1 数据层（必须先做）

| 文件 | 改动 |
| --- | --- |
| `main/game-progress.js` | ① `SAVE_VERSION=2`；② 新增静态表 `BOXES` 改权重、`PLANES/MECHS` 加 4 机 3 甲 1 战神、`MECH_RECIPES`、`DIFFICULTIES`、`SMELT`、`GAME_ACHIEVEMENTS`、`UNLOCK_HINTS`、`ACHIEVEMENT_COPY`；③ `freshSave`/`normalizeSave` 加 §1.2 字段与 v1 迁移；④ `view()` 下发新字段与 `catalog` 新表；⑤ 新增 `openBox10 / smeltPlane / refinePlane / synthWargod`、`syncAchievements`、`recomputeUnlocks`、`isHardUnlocked/isHeroUnlocked`；⑥ 扩展 `synthMech`（配方优先、旧兜底）、`finishLevel(levelId,result)`（读 `result.difficulty` 应用倍率/宝箱升档/任务去重/成就）；⑦ `module.exports` 导出新常量。 |
| `main/ipc.js` | ① `GAME_ACTION` 白名单（`:883-906`）加 4 个 case；② `GAME_FINISH`（`:870`）透传 `result.difficulty`（已随 result 进入，无需改签名）；③ `COMPANION_ACTION case 'state'`（`:935`）返回 `achievements` 聚合（game 由 `gameService().get()`、dungeon 由 `dungeonService().state()`）。**通道数不变**。 |

### 2.2 游戏 UI 改造（可与 2.3 并行，均依赖 2.1）

| 文件 | 改动 |
| --- | --- |
| `renderer/game/game.html` | 关卡页 `#level-list` 上方加 `#difficulty-bar`；商店每张卡加「十连 ×10」按钮（`data-count="10"`）与「📊 奖池概率」按钮 `#shop-odds`；新增 `#odds-modal`、`#box10-modal`（10 卡网格 + 全部收下）、`#smelt-modal` 确认层；机甲区加 `#wargod-panel`（Lv 0/3 三段进度 + 合成入口）。 |
| `renderer/game/game.js` | ① 新增 `currentDifficulty`（`:28` 附近）+ `renderDifficultyBar()`（锁定态 `aria-disabled`）；② `renderLevels()`（`:283-314`）改用 `save.levelsByDifficulty[currentDifficulty]`，锁定卡改 `aria-disabled="true"`；③ 委托（`:2169-2189`）拦截锁定档 Toast + `aria-disabled` 判定；`enterLevel`（`:1094`）/`startBattle`（`:1106`）透传 difficulty 并用 `catalog.difficulty[].hpMul`；`gameFinish`（`:1966`）把 difficulty 写进 result；④ `renderShop()`（`:519`）扩展十连按钮状态；`:2397-2405` 的 `.buy-btn` 直绑改为 `#screen-shop` 事件委托，覆盖单抽/十连/概率弹层；⑤ 机库加熔炼/精炼按钮与确认层；⑥ 机甲/战神合成入口。 |
| `renderer/game/ships.js` | `SHIP_STYLES`（`:17-29`）加 4 机 3 甲 + `mech-wargod`；新增 `drawAlbatross/Peregrine/Aurora/Blackbird/Skyvault/Nightblade/Thunderhell/Wargod`；`SHAPE_DRAWERS`（`:539-543`）登记；`drawShip`（`:553-590`）向 `drawWargod` 透传 `wargodLevel/fused`，按 `scale=1.25+0.15×(Lv−1)` 放大，Lv.3 叠加 6 机甲特性；未知 shape 仍回落 `drawFalcon`。 |
| `renderer/game/game.css` | 难度分段控件与锁定态（`aria-disabled`、`cursor:not-allowed`、黑罩🔒）、概率弹层概率条、十连结果网格、熔炼/精炼弹层、战神面板样式；沿用 `:95-109` 与 `:474-481` 现有变量。 |

### 2.3 手机成就页（与 2.2 并行，依赖 2.1）

| 文件 | 改动 |
| --- | --- |
| `renderer/companion/companion.html` | 导航（`:13-17`）加 `data-tab="achievement"` 按钮；新增 `<section id="page-achievement">`（两个子 Tab「地牢探险」「雷霆战机」+ 列表容器 + 底部本地展示小字）。 |
| `renderer/companion/companion.js` | `TABS`（`:20`）加 `'achievement'`；`setTab`（`:1373-1389`）处理 `#page-achievement` 显隐；`renderAll`（`:3165-3170`）调用 `renderAchievements()`（读 `currentState.achievements`，只读）；`bindEvents`（`:3175-3180`）子 Tab 切换（`.win-tab` 通用绑定已覆盖主 Tab）；QA 钩子（`:3589`）暴露 `achievements: () => currentState?.achievements`。**不新增 IPC、不写存档**。 |
| `renderer/companion/companion.css` | 成就页双 Tab、徽章（含首通玩家稀有标注）、进度条样式，复用 `#page-bag` 滚动范式（`:263`）。 |

### 2.4 测试同步（最后）

| 文件 | 改动 |
| --- | --- |
| `test/game-progress.test.js` | 追加 v2 迁移、十连原子性、熔炼/精炼产出、配方命中与兜底、战神状态机、成就幂等用例；`:442` 的 `version: SAVE_VERSION` 自动变 2。 |
| `test/game-chests.test.js` | `:34` 用 `SAVE_VERSION` 自动适配；追加高难度宝箱升档断言。 |
| `test/game-meta.test.js` | `:233` 字面量 `version: 1` 现走迁移分支，确认仍回落默认；追加高难度任务去重断言。 |
| `test/game-codex-ui.test.js` | `:53` 机型总数 `11 → 19`（12 机 + 7 甲含战神）；`:63` 的 `save.levels[lv.id]` 正则改为 `levelsByDifficulty[currentDifficulty]`；追加锁定卡 `aria-disabled` 断言。 |
| `test/companion.test.js` | `:580-581` 页签循环加 `'achievement'`；追加 `achievements` 聚合只读断言；`:559` 通道数仍 82（不动）。 |
| `qa-smoke/game-smoke.mjs` | 追加十连/概率弹层、难度切换与锁态提示、熔炼/精炼、机甲新配方、战神合成、手机成就页真机冒烟。 |

### 2.5 新动作接口签名与返回 shape（`main/game-progress.js` → `main/ipc.js`）

| GAME_ACTION | service 方法签名 | 返回 shape |
| --- | --- | --- |
| `boxOpen10` | `openBox10(boxId: 'normal'\|'premium', currency: 'coin'\|'diamond')` | `{ok:true, save:View, rewards:Reward[10], cost:number}`；失败 `throw`（无落盘，整体回滚） |
| `smeltPlane` | `smeltPlane(uid: string)` | `{ok:true, save:View, plane:{uid,id,level}, gain:{stardust:number, coins:number, parts:string[]}}` |
| `refinePlane` | `refinePlane(uid: string)` | `{ok:true, save:View, plane:{...}, cost:{stardust:number, coins:number}}` |
| `synthWargod` | `synthWargod(uidA: string, uidB: string)` | `{ok:true, save:View, wargod:{level,fused}, plane:{uid,id:'mech-wargod',level}}` |
| `synthMech`（扩展） | `synthMech(uidA, uidB)` | `{ok:true, save:View, plane:{...}, recipe:{mechId,source}|null}`（`recipe` 为命中配方时） |
| `boxOpen`（不变） | `openBox(boxId, currency)` | 原 `{ok,save,reward}` |
| GAME_FINISH（扩展） | `finishLevel(levelId, result)`，`result.difficulty` 新增 | `{ok,save,reward:{...,difficulty,multiplier,chestTierBonus}}` |

`Reward`（十连单项，复用 `drawReward` 形状）：`{rarity, kind:'plane'|'part', id, name, coins, diamonds, duplicate, level}`。

---

## 3. 关键数据结构与不变量

### 3.1 难度键与倍率作用点

| 难度键 | label | hpMul | rewardMul | chestTierBonus | 解锁 |
| --- | --- | --- | --- | --- | --- |
| `normal` | 普通 | 1 | 1 | 0 | 初始 |
| `hard` | 困难 | 3 | 3 | +1（封顶传奇） | 普通 60 关全清 |
| `hero` | 英雄 | 15 (=3×5) | 15 | +2（封顶传奇） | 战神 Lv.3 |

- **作用点 A（渲染层）**：`startBattle` 的 `hpMul = (level.hp||1) × catalog.difficulty[cur].hpMul`；玩家受伤、敌机速度/弹幕**不变**（PRD §4.5 默认）。
- **作用点 B（主进程 `finishLevel`）**：仅 `coins / diamonds / exp` 三类结算值 × `rewardMul`，失败安慰金币同样 ×；**突破材料（未引入）预留不受倍率**。
- **作用点 C（首通宝箱）**：仍发 **1 个**，品质按 `CHEST_TIERS` 索引 `+bonus` 且 `min(封顶传奇)`；重打仍只金币、无宝箱无钻石。
- **不变量 I1**：低难度通关不产生高难度首通奖励——首通判定只看 `levelsByDifficulty[diff][id].cleared`。

### 3.2 机甲配方与战神合成状态机

```mermaid
stateDiagram-v2
    [*] --> 未拥有: wargod.level=0
    未拥有 --> Lv1: 困难已解锁 + 2台满级Lv.10普通机甲(非战神/未在fused)
    Lv1 --> Lv2: 再 2台满级Lv.10普通机甲
    Lv2 --> Lv3: 再 2台满级Lv.10普通机甲 (fused 集齐 6 台)
    Lv3 --> Lv3: hero 解锁 + 全部 6 机甲 trait
```

- **机甲配方（无序对，双机均满级 Lv.6）**：`麻雀+暴雪→神盾`、`猎鹰+虚空→渡鸦`、`苍龙+凤凰→泰坦`（文案保持现状）、`信天翁+曙光→天穹`、`游隼+黑鸟→夜刃`、`闪电+新星→雷狱`。命中配方优先；**未命中沿用旧稀有度兜底**（UR→泰坦 / SSR→渡鸦 / 其余→神盾），零回退。
- **战神不变量 I2**：`N=6` 台普通机甲、每次消耗 2 台、**3 次合成到 Lv.3=N/2**；材料必须 `level===MECH_MAX_LEVEL(10)`、非战神、id 未在 `fused`；每次配件退回库存；消耗后不可再用。
- **I3 形态确定性**：每次 A（主）+B（副），A 主体轮廓 + B 标志部件 + 两者 accent 渐变；trait=A∪B 去重；Lv.3 汇聚 6 台 trait；`scale=1.25+0.15×(Lv−1)`（1.25/1.40/1.55）。
- **I4 双写一致**：`wargod.level === planes.find(id==='mech-wargod').level`（`normalizeSave` 强制校验）。
- **I5 禁止**：战神不可熔炼、不可作普通合成/机甲升级/自身升级材料（`normalizePlane` 拒绝战神进入材料路径）。

### 3.3 任务计数决策（D6）

- PRD §4.5「每档每关仅首次通关计入一次」TL;DR：为保护 436 全绿与主线「通关 3 次」旧行为，**default = `normal` 档沿用现状（每次胜利 +1），`hard`/`hero` 档按 `questMarks[diff][levelId]` 仅首通 +1**。这样既防止高难度刷同一关骗任务奖励，又不回退旧功能。若产品要求 normal 也去重，则需同步改 `test/game-meta.test.js:38-53`（见 §7 待明确 Q-N1）。

### 3.4 成就评估时机与幂等

| 成就 id | 条件（主进程判定） | 评估时机 |
| --- | --- | --- |
| `g-sortie` | 任意档 `1-1` cleared | `finishLevel` |
| `g-boss` | 任意档任一 Boss 关 cleared | `finishLevel` |
| `g-normal` | `LEVEL_IDS.every(id => normal[id]?.cleared)` | `finishLevel` |
| `g-mech` | `codex` 含任一 mech id | `synthMech` / `synthWargod` / 读档补齐 |
| `g-smelt` | `stats.smelted >= 50` | `smeltPlane` |
| `g-draw10` | `stats.draw10 >= 1` | `openBox10` |
| `g-hard` | `LEVEL_IDS.every(id => hard[id]?.cleared)` | `finishLevel` |
| `g-wargod` | `wargod.level === 3` | `synthWargod` |
| `g-first-player` | 三档各 60 关（180）全清 | `finishLevel`（进度 `X/180`） |

- **I6 幂等**：`syncAchievements(data)` 只写 `true` 不写 `false`；每次相关动作后调用一次，`writeAll` 仍一次；读档时按权威数据推导补齐，旧存档不误锁不误开。
- **I7 稀有标注**：`g-first-player` 固定文案 `🌟 稀有成就 · 全服约 0.1% 玩家解锁` + 页脚 `成就与稀有度标注均为本地展示，不代表实时全服统计`，由 `catalog.achievementCopy` 下发，渲染层零硬编码（PRD Q1 默认口径）。

### 3.5 结构化图（Mermaid）

```mermaid
classDiagram
    class GameProgressService {
        +get() View
        +openBox(boxId, currency) Result
        +openBox10(boxId, currency) Result
        +smeltPlane(uid) Result
        +refinePlane(uid) Result
        +synthPlane(uidA, uidB) Result
        +synthMech(uidA, uidB) Result
        +synthWargod(uidA, uidB) Result
        +upgradeMech(mechUid, materialUid) Result
        +finishLevel(levelId, result) Result
        -normalizeSave(raw) Save
        -view(data) View
        -syncAchievements(data) void
        -recomputeUnlocks(data) void
        -drawReward(data, box) Reward
    }
    class Save {
        +number version
        +number coins
        +number diamonds
        +Plane[] planes
        +string selectedUid
        +LevelsByDifficulty levelsByDifficulty
        +Levels levels
        +number stardust
        +Wargod wargod
        +AchievementFlags achievements
        +Unlocks unlocks
        +QuestMarks questMarks
        +Stats stats
    }
    class Plane {
        +string uid
        +string id
        +number level
        +string[] parts
    }
    class LevelsByDifficulty {
        +LevelRecord normal
        +LevelRecord hard
        +LevelRecord hero
    }
    class LevelRecord {
        +boolean cleared
        +number stars
        +number best
    }
    class Wargod {
        +number level
        +string[] fused
    }
    class Catalog {
        +PLANES planes
        +MECHS mechs
        +BOXES boxes
        +DIFFICULTIES difficulty
        +SMELT smelt
        +MECH_RECIPES mechRecipes
        +GAME_ACHIEVEMENTS achievements
        +UNLOCK_HINTS unlockHints
        +ACHIEVEMENT_COPY achievementCopy
    }
    class RendererGame {
        -string currentDifficulty
        +renderDifficultyBar() void
        +renderLevels() void
        +renderShop() void
        +renderOddsModal() void
        +renderWargodPanel() void
        +drawShip(ctx, id, opts) void
    }
    class RendererCompanion {
        +renderAchievements() void
        +setTab(tab) void
    }
    class IPC {
        +GAME_ACTION whitelist
        +GAME_FINISH handler
        +COMPANION_ACTION_state achievements
    }
    GameProgressService --> Save : reads/writes
    Save *-- Plane
    Save *-- LevelsByDifficulty
    Save *-- Wargod
    LevelsByDifficulty *-- LevelRecord
    GameProgressService --> Catalog : exposes via view()
    IPC --> GameProgressService : delegates
    RendererGame --> IPC : game:state/action/finish (read-only)
    RendererCompanion --> IPC : companion:action state (read-only)
```

---

## 4. 时序 / 流程

### 4.1 十连抽

1. 渲染层 `#screen-shop` 委托捕获 `[data-count="10"]` → `API.gameAction('boxOpen10',{boxId,currency})`。
2. IPC `GAME_ACTION case 'boxOpen10'` → `svc.openBox10()`。
3. 主进程：校验 box/currency → `cost=单抽×10` → 校验余额 → **扣费一次** → 循环 10 次 `drawReward(data,box)` → `stats.boxesOpened+=10`、`stats.draw10++`、`bumpQuest('chestOpen',10)` → `syncAchievements` → **writeAll 一次**。
4. 任一步抛错：全部在内存 `data` 上操作、未 `writeAll` → 整体回滚，无部分扣费/发放。
5. 返回 `{ok,save,rewards[10],cost}` → 渲染层 `applySave` + 10 卡网格 `#box10-modal` → 「全部收下」关闭。

### 4.2 熔炼 → 精炼升级

1. 机库点「熔炼」→ 弹 `#smelt-modal`，展示 `catalog.smelt` 按稀有度×等级算出的星尘/金币（展示用，权威在主进程）。
2. 二次确认 → `gameAction('smeltPlane',{uid})` → 主进程校验（非出战、非机甲/战神、uid 白名单）→ 配件退回 → 产出入账 → `stats.smelted++` → 成就 → writeAll。
3. 机库点「精炼」→ `gameAction('refinePlane',{uid})` → 主进程校验 Lv<6、星尘 `40×Lv` / 金币 `120×Lv` 足够 → 扣费 → `level+1` → writeAll。与旧「同款合成」「改装升级」并存。

### 4.3 难度切换 → 战斗 → 结算

1. 章节页顶部 `#difficulty-bar` 分段控件；锁定档 `aria-disabled="true"` + 黑罩🔒，点击委托读 `catalog.unlockHints` Toast 提示，**不进关卡**。
2. 切到已解锁档 → `currentDifficulty=d` → `renderLevels()` 用 `levelsByDifficulty[d]` 刷新关卡/星级/奖励预览。
3. `enterLevel → startBattle(level,{difficulty:d})`；`hpMul=(level.hp||1)×catalog.difficulty[d].hpMul`。
4. 结算 `gameFinish(level.id,{...lastResult,difficulty:d})` → GAME_FINISH → `finishLevel`：按 d 取 bucket、判首通、`rewardMul` 作用金币/钻石/经验、宝箱 `+bonus` 档、任务按 `questMarks[d]` 去重、`syncAchievements` → writeAll → 返回 `reward.difficulty/multiplier/chestTierBonus` 供结算页展示。

### 4.4 战神合成

1. 校验 `unlocks.hard===true`（普通 60 全清）→ 否则 Toast「通关普通难度全部 6 章 60 关后解锁战神机甲合成」。
2. 选 2 台满级 Lv.10 普通机甲（非战神、id 不在 `wargod.fused`）→ `gameAction('synthWargod',{uidA,uidB})`。
3. 主进程：A=主 B=副 → 配件退回 → 移除两台 → `fused` 去重追加 → `level+1`（≤3）→ 新建/更新 `mech-wargod` 实例 level → Lv.3 时 `unlocks.hero=true`、`syncAchievements` → writeAll 一次。
4. `ships.js drawWargod` 按 `fused` 顺序增量叠加部件、Lv.3 汇聚 6 机甲 trait、`scale` 逐级放大；战场/图鉴/机库三处一致。

### 4.5 手机成就展示

1. 手机窗 bootstrap（`companion.js:3555`）`companionAction('state',{})`。
2. IPC `case 'state'`：`svc.state()` + `gameService().get()`（game 旗标/进度）+ `dungeonService().state()`（dungeon 17 项）→ 返回 `state.achievements={game:{definitions,flags,progress},dungeon:{definitions,flags}}`。
3. 渲染层 `renderAchievements()` 只读绘制双 Tab；`g-first-player` 显示稀有徽章与页脚本地标注；**无任何写动作、无新通道**。

```mermaid
sequenceDiagram
    participant U as 玩家
    participant R as Renderer(game/companion)
    participant I as main/ipc.js
    participant S as game-progress.js
    participant F as save.json
    U->>R: 十连 / 熔炼 / 难度切换 / 战神 / 成就页
    R->>I: game:action / game:finish / companion:action(state)
    I->>S: 白名单动作 / finishLevel / get()
    S->>F: normalizeSave → 校验 → writeAll(原子)
    F-->>S: 存档
    S-->>I: {ok,save,view+catalog}
    I-->>R: {ok,data}（成就页为只读聚合）
    R-->>U: 重绘（applySave / renderAchievements）
```

---

## 5. 数据权威与只读原则复核

- 所有会改变存档的入口只有 `game-progress.js` 的 service 方法；渲染层任何按钮都经 `gameAction/gameFinish`，**不直接构造存档对象**。
- `view()` 是唯一对外数据契约：`save` + `catalog`（规则表）+ `rules` + `serverNow`；概率/倍率/消耗/解锁文案/成就文案全部由 `catalog` 下发。
- 手机成就读 `companionAction('state')` 聚合结果，与地牢存档服务解耦，不重复实现判定。

---

## 6. 风险与契约

| # | 风险/契约 | 缓解 |
| --- | --- | --- |
| R1 | **锁定卡真 disabled 无法点击**（`game.js:300`、`CSS:101`） | 改 `aria-disabled="true"` + `class is-locked`，委托（`:2169-2189`）拦截并 Toast；CSS 加 `[aria-disabled=true]{cursor:not-allowed}` 保留可访问语义；关卡「上一关未通」锁同样处理。 |
| R2 | **十连按钮直绑失效**（`:2397-2405` 只绑 `.buy-btn`） | 改为 `#screen-shop` 事件委托 + HTML 写死按钮，覆盖单抽/十连/概率入口。 |
| R3 | **概率来源缺失**（`view():929-934` 未下发新表） | 扩展 `catalog.boxes.weights/partChance` 与 `catalog.smelt/difficulty/achievementCopy`，渲染层零硬编码。 |
| R4 | **保底默认无**（PRD Q4） | 展示概率即真实概率；若后续加保底须同步概率展示与 QA 用例（P2 N16，本次不做）。 |
| R5 | **离线 0.1% 文案**（PRD Q1） | 采用建议口径：稀有徽章固定文案 + 页脚「本地展示，不代表实时全服统计」；由 `catalog.achievementCopy` 下发。 |
| R6 | **旧档迁移** | `normalizeSave` 显式接受 v1 并迁移（§1.2）；`test/game-meta.test.js:233` 字面量 `version:1` 需回归验证仍回落默认。 |
| R7 | **未知 shape 回落** | `drawShip` 已回落 `drawFalcon`（`:553`），新 shape 同步 `SHIP_STYLES + drawXxx + SHAPE_DRAWERS` 三处，QA 逐 id 截图。 |
| R8 | **测试硬编码同步** | 版本号：`:442/:34` 用 `SAVE_VERSION` 自动；机型总数 `game-codex-ui.test.js:53` 11→19；关卡正则 `:63`；页签 `companion.test.js:580`；通道数 `companion.test.js:559` 保持 82 不动。 |
| R9 | **原子性** | 十连/熔炼/战神全程内存 `data` 操作，末尾**一次** `writeAll`；异常不落盘。 |
| R10 | **通缩/经济** | 概率严格低于现状（普通 SSR 5→3、高级 SSR 45→40/UR 15→8），通关宝箱权重不变（PRD Q5 默认）。 |
| R11 | **IPC 通道误扩** | 只加白名单 case 与 `case 'state'` 返回字段；`constants.js`/`preload.js`/三处镜像零改动。 |

---

## 7. 有序任务列表（给工程师，按依赖顺序）

> 共 **5** 个任务；T01 数据层先行，T02 紧随；T03/T04 可并行；T05 收尾验收。
> 无新增构建配置文件（增量沿用现有 Vite/Electron 配置），故「项目基础设施」以 T01 的数据契约层替代。

### T01 — 数据层：存档 v2、规则表与新增 service 方法（P0，无前置）
- **文件**：`main/game-progress.js`
- **内容**：§2.1 全部；重点 `normalizeSave` v1→v2 迁移、`BOXES` 新权重、`PLANES/MECHS` 新机型、`MECH_RECIPES/DIFFICULTIES/SMELT/GAME_ACHIEVEMENTS/UNLOCK_HINTS/ACHIEVEMENT_COPY`、`view()` 扩展、`openBox10/smeltPlane/refinePlane/synthWargod`、`synthMech` 配方优先、`finishLevel` 难度倍率、`syncAchievements/recomputeUnlocks`、导出。
- **验收点**：`node --test test/game-progress.test.js` 既有全绿；迁移 v1 档不丢 `levels`；十连单次扣费/落盘；熔炼 R Lv1=20/30、Lv6=70/105、UR Lv6=1050/875；配方命中与兜底；战神 3 次到 Lv.3；成就幂等。

### T02 — IPC 白名单与成就聚合（P0，前置 T01）
- **文件**：`main/ipc.js`
- **内容**：§2.2 IPC 部分——`GAME_ACTION` 加 `boxOpen10/smeltPlane/refinePlane/synthWargod`；`GAME_FINISH` 透传 difficulty；`COMPANION_ACTION case 'state'` 追加 `achievements` 聚合。通道数保持 82。
- **验收点**：4 动作可调用、非法动作仍走 `E_INVALID_ARG`；`test/preload-channels.test.js` / `test/qa-behavior.test.js` 通道断言不变；手机 `state` 返回 game(9)+dungeon(17) 成就数据。

### T03 — 游戏 UI：难度 / 商店十连 / 熔炼精炼 / 机甲战神 / 绘制（P0，前置 T02）
- **文件**：`renderer/game/game.js`、`game.html`、`game.css`、`ships.js`
- **内容**：§2.2 游戏 UI 全部；锁定态改 `aria-disabled` + 委托拦截；商店事件委托化；概率弹层零硬编码；8 套新绘制与战神分层放大。
- **验收点**：初始普通选中、困难英雄黑罩带锁可点并弹 §4.4 逐字文案；十连 10 卡齐全；概率与 `catalog.boxes` 一致；12 机 + 7 甲形态各异；未知 shape 回落不崩。

### T04 — 手机成就页（P0，前置 T02，可与 T03 并行）
- **文件**：`renderer/companion/companion.html`、`companion.js`、`companion.css`
- **内容**：§2.3 全部；双 Tab 只读展示；首通玩家稀有徽章 + 本地标注；QA 钩子暴露 achievements。
- **验收点**：成就页双 Tab 数据源正确；手机页无任何写存档行为；切页不影响既有 phone/bag/gift。

### T05 — 测试同步与全量验收（P0，前置 T01/T02/T03/T04）
- **文件**：§2.4 测试文件 + `qa-smoke/game-smoke.mjs`
- **内容**：新增 v2/十连/熔炼/配方/战神/成就/难度用例；更新机型总数、关卡正则、页签断言；真机冒烟。
- **验收点**：`npm test` 全绿（≥436）；QA 逐条对照 PRD §7 验收标准 1–8。

### 任务依赖图

```mermaid
graph LR
    T01[T01 数据层 v2 + service] --> T02[T02 IPC 白名单 + 成就聚合]
    T02 --> T03[T03 游戏 UI + 绘制]
    T02 --> T04[T04 手机成就页]
    T03 --> T05[T05 测试同步与验收]
    T04 --> T05
    T01 --> T05
```

---

## 8. 共享知识（跨任务约束）

- 所有 service 方法返回 `{ok, save, ...}`；失败 `throw Error`，IPC 层统一 `unwrap` 处理；`save` 为 `view()` 深拷贝。
- 货币/计数上限 `MAX_CURRENCY=1e9`、`MAX_PARTS=9999`、`MAX_PLANES=200`； uid 白名单 `^[A-Za-z0-9_-]{1,40}$`；宝箱 id `^chest-[A-Za-z0-9_-]{1,30}$`。
- 所有面向玩家的文案（解锁提示、概率说明、稀有标注、融合来源）由 `catalog` 下发；渲染层仅 `escapeHtml` 后展示。
- 概率公式：`单机型概率 = 稀有度权重/100 × (1−partChance) ÷ 该稀有度机型数(3)`；配件概率 = `partChance`。
- 熔炼产出 = 基数 × `(1 + 0.5×(level−1))` 向下取整；精炼消耗 = 星尘 `40×当前Lv` + 金币 `120×当前Lv`，上限 Lv.6。
- 难度倍率累乘：困难 = ×3，英雄 = ×15；仅血量与金币/钻石/经验/宝箱品质，玩家受伤与弹幕不变。
- 进程时钟：`view().serverNow` 与 `now()` 为唯一时钟源；宝箱倒计时以主进程为准。
- 新增机型必须三处同步：`PLANES/MECHS`（主进程）→ `SHIP_STYLES`（渲染层）→ `drawXxx + SHAPE_DRAWERS`（绘制器）。

---

## 9. 待明确事项

> 除下列外，全部按 PRD §8 默认口径执行（Q2 血量倍率、Q3 宝箱升档、Q4 无保底、Q5 通关箱不变、Q7 不引入突破材料、Q9 程序化几何、Q10 剧情普通首通播、Q11 不发成就奖励）。

| # | 问题 | 影响 | 默认口径（未裁决即按此实现） |
| --- | --- | --- | --- |
| Q-N1 | 任务计数是否对 `normal` 档也严格「每档每关仅首次通关 +1」？ | 会改变主线「通关 3 次」旧行为，需改 `test/game-meta.test.js:38-53` | **保持现状**：normal 每次胜利计数；仅 hard/hero 按 `questMarks` 去重（§3.3） |
| Q-N2 | 「全服 0.1%」文案二选一 | 仅文案 | **建议口径**：`🌟 稀有成就 · 全服约 0.1% 玩家解锁` + 页脚本地标注（PRD Q1） |
| Q1 | 宝箱 ×3/×15 落地方式 | 存放栏仅 5 格 | **品质 +1/+2 档、仍发 1 个**（PRD Q3 默认） |
| Q4 | 十连保底 | 需同步概率展示与 QA | **无隐藏保底**（PRD Q4 默认） |
| Q8 | 机甲配方粒度 | 旧行为兼容 | **6 配方 + 旧稀有度兜底**（PRD Q8 默认，零回退） |

> 以上均不阻塞 T01–T04 主体开发：默认口径已可直接落地；若用户在基线冻结前裁决变更，按表中「影响」列同步调整对应任务与测试。

---

> 附：Mermaid 源文件同步存于 `docs/game-increment-class-diagram.mermaid` 与 `docs/game-increment-sequence-diagram.mermaid`。
