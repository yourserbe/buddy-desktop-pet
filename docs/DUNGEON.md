# 地牢探险 · 星核之渊 —— 策划案（v2.9.0）

> 版本：WorkBuddy 桌宠陪伴系统 v2.9.0
> **v2.9.0 美术与难度升级**：大厅六设施、玩家、13 种怪物、6 个 Boss、宝箱与盟友全部改为**独立多边形剪影造型**，去掉「圆圈包裹 emoji」；中央星核改菱形晶体 + 光晕。新增 `renderer/dungeon/art.js` 作为唯一造型绘制源（纯 Canvas 程序化、零外部素材、零新增依赖），`arc()` 只用于眼睛 / 铆钉 / 光晕等局部细节。体验上加入色相转移阴影、轮廓描边、局部光源、受击闪白、二阶段裂纹发光与颜色语义反馈。难度上六图 `scale` 提升到 1.15/1.6/2.15/2.85/3.7/4.8、奖励同步上调，怪物 / Boss `hp/atk` 约 +15%，射速加快、无敌帧缩短、同屏怪物上限 9→11；数值仍以 `main/dungeon.js` 为单一事实源。玩法 / 存档（v2）/ IPC（82）不变。471/471 单测 + 7/7 真机 QA 全绿。详见 `docs/DUNGEON-ART-PRD.md`、`docs/DUNGEON-ART-DESIGN.md`、`docs/QA-REPORT-DUNGEON-ART.md`。
> **v2.8.0 UI 变更**：地牢窗口改为无框 + 自绘科技风标题栏（品牌点 + 拖拽区 + 最小化/最大化/关闭），原生 File/Edit 菜单消失；窗口控制复用 `companion:action` 的 `windowMin/windowMax` 并传 `target:'dungeon'`，IPC 仍 82。游戏规则、存档与数值不变。详见 `docs/QA-REPORT-UI-POLISH.md`。
> 技术栈：Electron + 原生 HTML / CSS / ESM，零构建、零框架、零新增依赖
> 数值单一事实源：`main/dungeon.js`；本渲染层只消费 `dungeonState()` 下发的 `catalog`
> 实现文件：`renderer/dungeon/dungeon.html`、`dungeon.css`、`dungeon.js`

---

## 1. 产品定位与故事背景

「地牢探险 · 星核之渊」是桌宠陪伴系统内的俯视角房间制 Roguelite 小游戏。玩家扮演的**不是另一个角色，而是桌面上的那只桌宠**：名字、立绘、养成等级、签到记录全部取自陪伴系统同一份档案。地牢是桌宠在你不在时替你下潜的一段冒险，通关经验会回写手机角色页，形成「陪伴 → 养成 → 闯关 → 反哺陪伴」的闭环。

**故事背景**：很久以前，星核悬在地底最深处，替大陆守住昼夜与四季。恶龙瓦勒克撕开龙巢封印，把星核裹进自己的逆鳞，地表从此没有黎明。勇者们一个个下去，没有一个回来。直到一直陪在你身边的小伙伴叼着一柄旧剑，站在苔藓回廊入口，回头看了你一眼：「别怕，我认得回家的路。」石门缓缓开启，旅途从 5 间房的苔藓回廊开始，终点是 9 间房、盘踞在星核之上的瓦勒克。

首次进入逐句播放 6 句剧情（`catalog.story`），可「继续 / 跳过」；播完通过 `dungeonAction('story')` 标记 `storySeen`。剧情文本由主进程下发，渲染层不内置任何一句。

### 1.1 首入流程（屏幕状态机）

单一 `screen` 状态变量驱动 8 个屏幕显隐，屏幕 id 严格约定如下：

| 屏幕 id | 名称 | 进入条件 | 主要动作 |
| --- | --- | --- | --- |
| `loading` | 加载屏 | 窗口启动；进度条 + 4 段氛围文案，`dungeonState()` 成功后进入流程 | 读取存档 / 图鉴 / 桌宠档案 |
| `story` | 首次剧情 | `save.storySeen === false` | 逐句播放 6 句；结束调 `story` |
| `tutorial` | 新手教程 | 剧情已完成且 `save.tutorialDone === false` | 4 步教学；结束调 `tutorial` |
| `class` | 职业选择 | 剧情 / 教程完成且 `save.classId === ''`；或大厅点「职业 / 更换职业」 | 9 职业卡片；选后调 `selectClass` |
| `hall` | 元气骑士式大厅 | 已有职业；或结算 / 地图 / QA 返回 | Canvas 走动 + 6 设施 + 每日签到 |
| `map` | 地图选择 | 大厅传送点确认进入；或结算「再打一次」 | 6 张地图；选中先调 `enterMap` 校验 |
| `battle` | 房间制战斗 | `enterMap` 成功后 | N 间房推进、Boss 房二阶段、实时判定 |
| `result` | 结算 | 全部房间清空 / 玩家死亡 / 主动撤退，且 `finishRun` 返回 | 展示奖励与互通文案 |

流程顺序：`loading → story → tutorial → class → hall → map → battle → result → hall`。
QA 钩子 `window.__buddyDungeon.goto('hall')` 只调用 `setScreen(id)`，**不校验剧情 / 教程标记**，因此真机冒烟可绕过首入流程直接进大厅。

---

## 2. 职业系统（9 职业，数据来自 `catalog.classes`）

`baseHp` 为战斗初始生命基准（渲染层会用 `profile.attrs` 做小幅加成），`baseAtk` 为面板展示值，`moveSpeed` 为每帧像素速度（60fps 基准），`weapons` 为适配武器 id 列表。

| id | 名称 | glyph | baseHp | baseAtk | moveSpeed | 适配武器 | 被动 | 描述 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `warrior` | 战士 | 🛡 | 120 | 12 | 3.2 | 剑 / 大剑 / 匕首 | 格挡减伤额外 +20% | 均衡的前排，靠格挡稳住战线 |
| `mage` | 法师 | ✨ | 80 | 16 | 3.0 | 法杖 / 法球 | 弹速 +15% | 脆皮高爆发，靠走位拉扯 |
| `priest` | 牧师 | ✝ | 95 | 11 | 3.0 | 圣典 / 法杖 | 每清一房恢复 8 点生命 | 续航最强，适合长线推图 |
| `berserker` | 狂战士 | 🪓 | 140 | 15 | 3.4 | 大剑 / 匕首 | 生命低于 50% 时伤害 +25% | 血越低越凶，高风险高收益 |
| `vampire` | 血族 | 🩸 | 90 | 13 | 3.6 | 匕首 / 法球 | 击杀回复 4 点生命 | 以战养战，靠连杀维持续航 |
| `hunter` | 猎人 | 🏹 | 85 | 13 | 3.5 | 弓 / 弩 | 远程伤害 +10% | 保持距离的持续输出 |
| `assassin` | 刺客 | 🌙 | 78 | 14 | 3.9 | 匕首 / 剑 | 背击暴击率 +30% | 最灵活，绕后一刀 |
| `summoner` | 召唤师 | ☾ | 88 | 12 | 3.1 | 法球 / 圣典 | 每房召唤 1 只协助作战 | 以多打少，本体偏脆 |
| `gunner` | 枪械师 | 🔫 | 92 | 12 | 3.2 | 手枪 / 突击步枪 / 霰弹枪 / 狙击枪 | 弹丸数量 +20%（向上取整） | 火力覆盖，gunplay 手感 |

**实现说明**：`catalog.classes[].passive` 是纯文案，没有结构化效果字段。渲染层用正则从文案里解析百分比 / 回复点数 / 召唤数量 / 触发阈值（例如 `+20%`、`8 点`、`1 只`、`低于 50%`），再按职业 id 选择效果类型，保证**被动数值仍来自 catalog**，不在渲染层另写一份数值表。首次选职业时主进程赠送该职业 `weapons[0]` 的白板武器，让「适配 +20%」立刻可感知。

---

## 3. 武器系统（13 把，数据来自 `catalog.weapons`）

`rate` 为攻击间隔（ms），`range` 为射程（px），`speed` 为弹速（px/帧），`pellets` 为单次发射弹丸数；`melee` 画扇形、不产生弹丸。

| id | 名称 | glyph | 类型 | damage | rate | range | speed | pellets | 描述 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `dagger` | 匕首 | 🗡 | melee | 9 | 260 | 46 | 0 | 1 | 极快的近身连刺，适合刺客与血族 |
| `sword` | 剑 | ⚔ | melee | 14 | 380 | 62 | 0 | 1 | 攻守均衡的制式长剑 |
| `greatsword` | 大剑 | 🗡 | melee | 26 | 620 | 82 | 0 | 1 | 宽幅横扫，慢但一击重创 |
| `bow` | 弓 | 🏹 | ranged | 12 | 430 | 520 | 9 | 1 | 稳定单发，射程远 |
| `crossbow` | 弩 | ➶ | ranged | 20 | 700 | 600 | 12 | 1 | 高伤穿透，装填较慢 |
| `pistol` | 手枪 | 🔫 | ranged | 11 | 220 | 560 | 13 | 1 | 轻快连射，容错高 |
| `rifle` | 突击步枪 | 🔫 | ranged | 8 | 110 | 520 | 15 | 1 | 高射速压制，单发偏低 |
| `shotgun` | 霰弹枪 | 💥 | ranged | 7 | 620 | 300 | 11 | 5 | 五弹扇形，贴脸爆发 |
| `sniper` | 狙击枪 | 🎯 | ranged | 42 | 1000 | 900 | 20 | 1 | 一发入魂的穿透重击 |
| `staff` | 法杖 | 🪄 | magic | 15 | 480 | 480 | 8 | 1 | 命中溅射的奥术弹 |
| `orb` | 法球 | 🔮 | magic | 10 | 330 | 420 | 10 | 3 | 三连散射的魔力弹 |
| `tome` | 圣典 | 📖 | magic | 12 | 520 | 400 | 8 | 1 | 圣光弹，命中回复少量生命 |

**装备与适配**：背包 / 更换武器走 `equip {uid}`；抽奖走 `spin`（消耗 `catalog.spinCost` = 60 金币），按稀有度权重产出一把武器实例并存入背包（上限 24 件）。不适配的武器**可以正常使用**，只是没有 +20% 加成；HUD 与战利品箱都会明确标注「适配 +20%」或「无加成」。

---

## 4. 稀有度（6 档，数据来自 `catalog.rarities`）

倍率作用于武器基础伤害；`weight` 为抽奖权重（总权重 100，按权重表轮盘抽取）。

| id | 名称 | label | 颜色 | mult | weight |
| --- | --- | --- | --- | --- | --- |
| `white` | 白 | 普通 | `#d9dde6` | 1.00 | 50 |
| `green` | 绿 | 精良 | `#5fd08a` | 1.15 | 25 |
| `blue` | 蓝 | 稀有 | `#4aa8ff` | 1.35 | 14 |
| `purple` | 紫 | 史诗 | `#b06cff` | 1.60 | 7 |
| `yellow` | 黄 | 传说 | `#ffc94a` | 1.90 | 3 |
| `red` | 红 | 神话 | `#ff5b6e` | 2.30 | 1 |

---

## 5. 地图（6 张，数据来自 `catalog.maps`）

`level` 是**桌宠养成档案等级**（与手机角色页同源）的解锁门槛，不是地牢自身等级；`rooms` 为房间数；`scale` 缩放怪物 hp / atk；`reward` 缩放结算经验 / 金币 / 材料；`mobs` 为该图怪物池；`boss` 为专属 Boss 对象；`unlocked` 由 `profile.level` 实时计算。

| id | 名称 | glyph | 解锁 Lv. | 房间数 | 数值系数 | 奖励系数 | 怪物池 | 专属 Boss |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `moss` | 苔藓回廊 | 🌿 | 1 | 5 | 1.0 | 1.0 | 苔藓史莱姆 / 哥布林 | 苔藓巨像 |
| `bone` | 骸骨墓园 | ☠ | 3 | 6 | 1.35 | 1.4 | 骸骨兵 / 墓园蝠群 / 哥布林弓手 | 骸骨领主 |
| `forge` | 熔渣工坊 | 🔥 | 6 | 7 | 1.75 | 1.9 | 熔焰小鬼 / 机械卫兵 / 苔藓史莱姆 | 熔炉之心 |
| `frost` | 霜寂冰窟 | ❄ | 10 | 8 | 2.25 | 2.6 | 霜狼 / 霜灵 / 骸骨兵 | 霜骸幼龙 |
| `void` | 虚空回廊 | 🌌 | 15 | 8 | 2.9 | 3.5 | 虚空之眼 / 影武者 / 机械卫兵 | 虚空观测者 |
| `dragon` | 龙巢·星核之渊 | 🐲 | 20 | 9 | 3.7 | 5.0 | 龙裔 / 星核守卫 / 影武者 | 恶龙·瓦勒克 |

房间数曲线为 5 → 6 → 7 → 8 → 8 → 9（虚空回廊与霜寂冰窟同为 8 房，靠数值系数与 Boss 机制拉开难度）。未解锁地图在地图选择页置灰并显示「需要等级 N」，点击无效；进入前先调 `enterMap {mapId, level}` 由主进程复核。

---

## 6. 怪物（13 种，数据来自 `catalog.monsters`）

数值为 1 级基准；进房后 hp / atk 乘以 `map.scale`。`ai` 决定行为：

- `chase`：直线追击，接触造成伤害；
- `ranged`：保持在 150~240px 距离，周期性发射直线弹；
- `dart`：周期性短距突进，突进间隙慢速逼近；
- `charge`：预警 → 直线冲锋 → 冷却，冲锋期间接触伤害提高。

| id | 名称 | glyph | hp | atk | speed | ai | exp | coin | radius |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `slime` | 苔藓史莱姆 | ● | 24 | 4 | 1.2 | chase | 6 | 3 | 13 |
| `goblin` | 哥布林 | ♟ | 34 | 6 | 1.6 | chase | 9 | 4 | 13 |
| `archer` | 哥布林弓手 | ➶ | 28 | 7 | 1.1 | ranged | 11 | 5 | 12 |
| `skeleton` | 骸骨兵 | ☠ | 46 | 9 | 1.5 | chase | 13 | 6 | 14 |
| `bat` | 墓园蝠群 | ⟁ | 20 | 5 | 2.4 | dart | 8 | 3 | 11 |
| `imp` | 熔焰小鬼 | ♨ | 52 | 12 | 1.7 | ranged | 16 | 8 | 13 |
| `mech` | 机械卫兵 | ▣ | 78 | 14 | 1.1 | charge | 20 | 10 | 17 |
| `wolf` | 霜狼 | 🐺 | 66 | 15 | 2.2 | dart | 21 | 11 | 15 |
| `wisp` | 霜灵 | ✧ | 40 | 13 | 1.4 | ranged | 18 | 9 | 12 |
| `eye` | 虚空之眼 | ◉ | 70 | 18 | 1.3 | ranged | 25 | 13 | 16 |
| `shade` | 影武者 | ◈ | 84 | 20 | 2.1 | chase | 28 | 14 | 14 |
| `dragonkin` | 龙裔 | ♜ | 110 | 24 | 1.8 | charge | 36 | 18 | 18 |
| `coreguard` | 星核守卫 | ✦ | 130 | 26 | 1.2 | ranged | 40 | 20 | 18 |

> `exp / coin` 是怪物模板字段；渲染层**不**用它结算货币，最终奖励统一由主进程 `finishRun` 按击杀数计算，防止伪造收益。

---

## 7. Boss 与技能（6 个，数据来自 `catalog.bosses[mapId]`）

HP 低于 50% 进入**二阶段**：技能冷却 ×0.62、技能计时加速 1.6 倍，并显示红色虚线光环与「二阶段」标记。技能按 `skills[].type` 做可视化：

| type | 表现 | 判定 |
| --- | --- | --- |
| `fan` | 前方扇形预警锥，读条后闪光 | 玩家在扇形内则受伤，格挡 / 绕后可解 |
| `zone` | 地面圆形预警区，读条后持续伤害区 | 站在圈内按间隔受伤，走出即安全 |
| `volley` | 多发扇形弹幕齐射 | 弹丸命中判定 |
| `summon` | 从 Boss 两侧召唤小怪 | 按地图怪物池生成 |
| `charge` | Boss 沿锁定方向直线冲锋 | 冲锋路径接触伤害提高 |
| `beam` | 绕原点旋转的射线（虚空观测者专属） | 玩家贴近射线时按间隔受伤 |
| `enrage` | 狂暴光环 + 攻速翻倍 | 触发后二阶段与狂暴状态同时生效 |

| 地图 | Boss | 称号 | glyph | hp | atk | radius | 技能 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `moss` | 苔藓巨像 | 回廊的守门石 | 🗿 | 320 | 12 | 34 | 藤蔓横扫（fan）：前方扇形挥击，格挡可大幅减伤；孢子云（zone）：留下减速孢子区，走出范围即可 |
| `bone` | 骸骨领主 | 墓园的旧王 | ☠ | 480 | 16 | 32 | 骨矛齐射（volley）：三连骨矛，横向走位躲避；唤骸（summon）：召唤两只骸骨兵 |
| `forge` | 熔炉之心 | 工坊的不熄炉火 | 🔥 | 700 | 20 | 36 | 熔岩喷发（zone）：地面依次亮起后喷火，看预警躲避；熔铁冲撞（charge）：直线冲锋，侧向闪开 |
| `frost` | 霜骸幼龙 | 冰窟的沉睡者 | 🐉 | 980 | 24 | 38 | 冰息（fan）：锥形冰息，绕到侧后方；冰锥雨（volley）：全域落冰，保持移动 |
| `void` | 虚空观测者 | 回廊之外的注视 | 👁 | 1350 | 28 | 36 | 虚空射线（beam）：旋转射线，贴身绕圈；镜影分身（summon）：分身会模仿本体射击 |
| `dragon` | 恶龙·瓦勒克 | 夺走星核者 | 🐲 | 1900 | 34 | 44 | 星核吐息（fan）：大范围扇形吐息，格挡或绕后；陨星（zone）：多点陨落，看地面预警；狂暴（enrage）：生命低于 40% 后攻速翻倍 |

> 契约提示：任务书列举了 `fan / zone / volley / summon / charge / enrage` 六类，实际目录里还有 `beam`（虚空射线）。渲染层已实现 `beam`，并为未知 type 提供退化为扇形的安全兜底。

---

## 8. 数值曲线与公式

### 8.1 伤害（渲染层实时判定）

```
最终伤害 = weapon.damage
         × rarity.mult
         × (适配职业 ? catalog.matchBonus : 1)      // 1.20，即 +20%
         × (1 + 0.08 × save.upgrades.weapon)        // 研究所强化，上限 10 级
         × 职业被动修正                              // 数值从 passive 文案解析
```

不适配武器仍能正常攻击，只是没有 `matchBonus`。近战画扇形（按 `range` 判定命中），远程 / 魔法发射弹丸（按 `speed / range / pellets`）；`pellets > 1` 时按固定散布角散射，枪械师被动会把弹丸数向上取整放大。

### 8.2 承伤与格挡

```
承伤倍率 = 1 - 0.5 × (upgrades.armor / catalog.maxUpgrade)
         × (格挡中 ? (1 - 格挡减伤) : 1)
格挡减伤 = 0.5 + (战士被动 ? 0.2 : 0)
```

按住鼠标右键或 Shift 进入格挡：移动速度降为 55%、绘制旋转护盾环、伤害数字标注「格挡」。受伤后有 320ms 无敌帧防止连击秒杀。基础生命来自 `class.baseHp`，并接受 `profile.attrs` 的小幅加成。

### 8.3 地图缩放与结算（主进程，渲染层不参与货币）

```
怪物 hp / atk = 模板值 × map.scale
经验 exp     = min(1200, round((20 + kills×4 + (cleared ? 60 : 0)) × map.reward))
金币 coins   = min(800,  round((12 + kills×3 + (cleared ? 40 : 0)) × map.reward))
材料 materials = cleared ? round(2 × map.reward) : 0
掉落概率     = cleared && random() < 0.35 + map.reward × 0.05
地牢等级     = min(99, 1 + floor(save.exp / 100))
```

`kills` 在主进程被夹到 0~200，单次经验 ≤ 1200、金币 ≤ 800。撤退 / 阵亡（`cleared=false`）仍给经验与金币，但**没有材料、没有掉落、不计通关**。等级曲线为每 100 经验 1 级，与陪伴养成档案一致。

### 8.4 其它经济

| 项目 | 规则 |
| --- | --- |
| 抽奖 | 每次 `catalog.spinCost` = 60 金币，按 6 档稀有度权重抽一把武器 |
| 研究所 | `weapon / armor` 各最多 `catalog.maxUpgrade` = 10 级；第 L 级消耗材料 `4 + 3L`、金币 `40 + 30L` |
| 背包 | 最多 24 件；`equip` 会把当前装备换回背包 |
| 每日签到 | 每日 0 点重置，奖励 30 金币 + 2 材料；`already=true` 时提示今日已领取 |
| 初始存档 | 金币 120、地牢 Lv.1、白板「剑」、剧情 / 教程未完成 |

---

## 9. 操作键位表

| 输入 | 场景 | 行为 |
| --- | --- | --- |
| `W / A / S / D`（含方向键） | 教程 / 大厅 / 战斗 | 俯视角移动；格挡中速度降低 |
| `E` | 大厅 | 靠近设施时打开对应面板 |
| `E` | 战斗 | 打开随身物品栏（5 格战利品 + 技能信息，可召唤「牛来」） |
| `Q` | 战斗 | 释放当前装备的技能（每职业限带 1 本技能书） |
| 鼠标左键点击设施 | 大厅 | 与 `E` 等价的点击交互 |
| `空格` | 教程 / 战斗 | 自动锁定最近敌人并瞄准攻击（按住连发，按武器 `rate` 限频） |
| 鼠标左键 | 教程 / 战斗 | 按指针位置手动瞄准攻击（按住连发） |
| 鼠标右键 / `Shift` | 教程 / 战斗 | 按住格挡，减伤；教程里用于挡下稻草人反击 |
| `Esc` | 任意弹层 | 关闭面板 |
| 清房后走向右侧发光门 | 战斗 | 推进到下一间房 |
| 点击「撤退结算」 | 战斗 | 二次确认后按当前击杀数结算 |

窗口失焦时清空全部按键状态；`contextmenu` 与空格滚动被 `preventDefault()` 屏蔽。所有键鼠事件绑定在 `window` 上，画布坐标通过 `getBoundingClientRect()` 换算到 960 逻辑分辨率。

### 9.1 新手教程（4 步，`catalog.tutorial`）

教程画布是**相邻两块训练区**：左侧「移动训练区」、右侧「战斗训练区」，中间有发光分界门。

| 步 | id | goal | target | 完成条件 |
| --- | --- | --- | --- | --- |
| 1 | `move` | `move` | — | 用 WASD 走到右侧发光标记点 |
| 2 | `attack` | `hits` | 3 | 空格自动锁定 / 鼠标左键手动瞄准，击中稻草人 3 次 |
| 3 | `block` | `blocks` | 1 | 按住右键或 Shift 挡下一次稻草人的反击（反击有预警圈） |
| 4 | `done` | `done` | — | 点击「返回大厅」，调 `tutorial` 标记完成 |

教程生命不会降到 0，避免新手被卡死；完成后若还没选职业则进职业选择，否则回大厅。

### 9.2 大厅交互点（`catalog.hall`，x/y 为 0..1 归一化坐标）

| id | 名称 | glyph | x | y | 功能 |
| --- | --- | --- | --- | --- | --- |
| `lab` | 研究所 | ⚗ | 0.22 | 0.36 | 武器 / 护甲强化，显示当前等级、上限与本次实际消耗 |
| `wheel` | 抽奖转盘 | 🎡 | 0.50 | 0.28 | 消耗金币抽奖，展示稀有度颜色与适配提示 |
| `portal` | 副本传送点 | 🌀 | 0.78 | 0.38 | 「是否进入副本？」确认 → 地图选择 |
| `chest` | 战利品箱 | 🎁 | 0.50 | 0.72 | 查看背包 / 更换武器 / 查看职业适配 |
| `smithy` | 铁匠铺 | 🔨 | 0.78 | 0.72 | 武器打孔（付费）/ 宝石镶嵌（免费）/ 取下宝石（免费） |
| `shrine` | 成就殿堂 | 🏛 | 0.22 | 0.72 | 战斗 / 击杀 / 收藏成就、奇物图鉴、装备与技能书管理 |

大厅中央绘制星核，玩家角色使用桌宠立绘并标注桌宠名字；侧栏展示勇者档案、设施清单与每日签到入口。

---

## 10. 与桌宠养成 / 签到的互通设计

| 互通点 | 主进程行为 | 渲染层表现 |
| --- | --- | --- |
| 勇者身份 | `dungeonState()` 下发 `petName` 与 `appearance` | 大厅 / 剧情 / 战斗 HUD 显示桌宠名字与头像；`appearance.skin` 为 `user:<uuid>` 时用 `buddy://userdata/user-roles/<uuid>.png`，否则用 `buddy://app/pet/skins/<skin>.png` |
| 地图解锁 | `catalog.maps[].unlocked` 由 `profile.level`（陪伴养成档案）计算 | 地图卡显示解锁等级；大厅顶栏显示「养成 Lv.N」 |
| 战斗属性 | `profile.attrs` 随 state 下发 | 基础生命接受四维属性的小幅加成 |
| 经验回写 | `finishRun` 后主进程 `progressService.addExp(min(500, floor(exp)))` | 结算页明确写出「本次经验已回写桌宠养成档案（手机角色页 Lv.N）」 |
| 每日签到 | `daily` 走统一入口 `performCheckin`，同时给 30 金币 + 2 材料 | 大厅与顶栏都有签到入口，展示「今日已领取 / 获得 N 金币 + N 材料」 |
| 存档隔离 | 地牢存档独立 JSON（原子写 tmp + rename，坏档回落默认） | 渲染层只通过 `buddyAPI` 读写，不直接碰文件 |

---

## 11. 存档字段说明（`save`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `version` | number | 存档格式版本，当前 2（v1 旧档读取时自动补默认值迁移） |
| `level` | number | 地牢自身等级（每 100 exp 升 1 级，上限 99） |
| `exp` | number | 地牢累计经验 |
| `coins` | number | 金币；抽奖 / 强化消耗，结算 / 签到产出 |
| `materials` | number | 强化材料；仅通关与签到产出 |
| `classId` | string | 当前职业 id，空串表示未选 |
| `equipped` | `{uid,id,rarity,level}` | 当前装备的武器实例 |
| `inventory` | `Array<{uid,id,rarity,level}>` | 背包，最多 24 件 |
| `upgrades` | `{weapon,armor}` | 研究所等级，各 0~10 |
| `cleared` | `{[mapId]: number}` | 各地图通关次数 |
| `tutorialDone` | boolean | 新手教程是否完成 |
| `storySeen` | boolean | 首次剧情是否看过 |
| `spins` | number | 累计抽奖次数 |
| `lastDaily` | string | 上次签到日期键 `YYYY-MM-DD`，与 `state.today` 比对 |
| `gems` | `Array<{uid,id}>` | 宝石库，最多 40 颗 |
| `pouch` | `Array<{uid,id}>` | 随行仓库（副本道具），最多 5 个 |
| `relics` | `string[]` | 已收藏奇物 id（去重，收藏即永久生效） |
| `skills` | `string[]` | 已解锁技能书 id |
| `equippedSkills` | `{[classId]: skillId}` | 每职业当前装备的技能（各限 1 本） |
| `gear` | `Array<{uid,id,rarity}>` | 装备背包，最多 12 件 |
| `gearEquipped` | `{armor,amulet,boots,ring}` | 四槽位已穿戴装备 uid |
| `holes` | `{[weaponUid]: 0..3}` | 各武器已打孔数 |
| `socketed` | `{[weaponUid]: Array<{uid,id}\|null>}` | 各武器孔位镶嵌的宝石 |
| `achievements` | `{[achId]: true}` | 已达成成就 |
| `stats` | `{kills,bossKills,runs,rooms,chests,drills,gemsSocketed}` | 战斗统计（成就判定依据） |

`dungeonState().data` 还包含 `unlockLevel`（= 养成档案等级）、`catalog`、`today`、`profile`、`petName`、`appearance`。

---

## 12. 渲染层技术纪律与契约

- **零 IPC 通道字符串**：只用 `window.buddyAPI.dungeonState()` 与 `window.buddyAPI.dungeonAction(action, payload)`，动作名只用白名单 `selectClass / equip / spin / upgrade / enterMap / finishRun / tutorial / story / daily`。
- **零硬编码业务数值**：职业、武器、稀有度、地图、怪物、Boss、剧情、教程、大厅坐标、`matchBonus`、`maxUpgrade`、`spinCost` 全部从 `catalog` 读。渲染层只定义画布尺寸、配色与局部战斗手感系数。
- **解包**：统一 `import { $, $$, unwrap } from '../shared/ui.js'`，`unwrap()` 得到 `{ok, data}`；失败时提示 `error.message`。
- **HTML 转义**：`dungeon.js` 自带 `escapeHtml()`，所有 `innerHTML` 动态文本（含 `data-*` 属性、内联颜色）都经过转义或 `safeColor()` 白名单校验。
- **结算权威**：奖励只由主进程 `finishRun` 产生；渲染层不修改金币、材料、经验、掉落。
- **渲染**：单 `requestAnimationFrame` 主循环，按 `screen` 分派 `loading / hall / tutorial / battle` 的更新与绘制；战斗 HUD 每 ~90ms 刷新一次 DOM，Boss 血条独立显示。
- **CSS**：全部 `dg-` 前缀，深色地牢 + 霓虹星核，Canvas 俯视角像素 / 矢量混合。

### 12.1 QA 钩子（`window.__buddyDungeon`）

| 方法 | 返回 | 用途 |
| --- | --- | --- |
| `screen()` | 当前屏幕 id | 断言状态机 |
| `state()` | 最近一次 `dungeonState()` 的 data 快照 | 断言存档 / 解锁 |
| `catalog()` | `state.catalog` 或 `null` | 断言图鉴随存档下发 |
| `goto(id)` | — | 强制跳屏；`goto('hall')` 绕过剧情 / 教程 |
| `battle()` | `{room, kills, hp, maxHp, blocking, bossHp, chest, lootSlots, skillCd, allies}` | 战斗实时快照（v2.4.0 扩展） |
| `version()` | `'3.3.0'` | 版本校验 |

### 12.2 自检

`node --input-type=module --check < renderer/dungeon/dungeon.js` 通过（ESM 语法）。集成阶段统一跑 `npm test`，本工作单元不单独运行测试。

---

## 13. 已发现的契约不一致（仅记录，未修改 `main/`）

1. **Boss 技能类型多一种 `beam`**：`catalog.bosses.void.skills[0].type === 'beam'`，不在任务书列出的 6 类里。渲染层已实现旋转射线，并对未知 type 做扇形兜底。
2. **`dungeonAction().data.state` 字段不完整**：`svc.act()` 回带的 `state` 只有 `{save, unlockLevel, catalog, today}`，不含 `profile / petName / appearance`（这些只在 `dungeonState()` 处理器里附加）。渲染层先合并，再额外调一次 `dungeonState()` 拿完整视图。
3. **`finishRun` 的 `state` 有滞后**：`svc.act()` 在 `progressService.addExp()` 之前构造 `state(profile.level)`，因此 action 回带视图里的 `unlockLevel` / `maps[].unlocked` 可能滞后一次；渲染层刷新后以 `dungeonState()` 为准。
4. **`enterMap` 返回的是原始 `MAPS` 条目**：`extra.map` 没有 `boss` / `unlocked` 字段；渲染层改用 `catalog.maps` 按 id 取完整对象（含 `boss`）。
5. **`catalog.maps[].boss` 是完整 Boss 对象**（不是 id 字符串），`catalog.hall` 是以 id 为键的对象（不是数组）；渲染层按这两种形态消费。
6. **`catalog.classes[].passive` 只有文案**：没有结构化效果字段，被动数值需从文案正则解析，未来若改文案措辞可能影响效果解析。
7. **`selectClass` 会覆盖当前装备**：主进程直接把 `equipped` 换成职业白板武器，旧装备不回背包；「更换职业」可能丢失当前手持武器，建议集成阶段确认是否为预期。
8. **房间数曲线**：实际为 `5 / 6 / 7 / 8 / 8 / 9`，`void` 与 `frost` 同为 8 房，并非严格每图递增到 9。
9. **`daily` 额外返回 `checkin`**：来自 `performCheckin`，形状由陪伴系统决定；渲染层不使用其具体字段，只展示金币 / 材料与「已领取」状态。
10. **武器升级消耗不在 catalog 里**：`4 + 3L` / `40 + 30L` 只存在于主进程，渲染层不预计算，改为在 `upgrade` 成功后展示主进程回带的 `costMaterials / costCoins`，避免重复硬编码。

---

## 14. v2.4.0 大功能包（宝箱战利品 / 铁匠铺 / 奇物成就 / 技能书 / 道具 / 自绘光标）

### 14.1 房间宝箱与战利品

- 清空一间房后**在房间中心生成宝箱**（清 Boss 房生成红色**巨型宝箱**，可开 3 样；普通宝箱开 1 样）。触碰宝箱弹出开箱弹层，「全部收下」后物品进入随身物品栏，随后开门进入下一间房；最后一间房必须开箱后才会结算。
- 掉落按 `catalog.lootWeights` 权重 roll 六类：`weapon 30 / gem 24 / gear 18 / item 12 / book 9 / relic 7`。渲染层开箱只做展示，`finishRun` 结算时主进程对每条 loot 逐条白名单校验后入库（防伪造），超容量或非法条目计入 `loot.dropped`。
- 结算页新增「本局带出」清单与新解锁成就展示。

### 14.2 随身物品栏（5 格，`E` 键）

- 战斗中按 `E` 打开：显示当前技能（Q）、5 格战利品、随行仓库携带提示；「牛来」可当场召唤。
- 副本内获得物品全部可带出：武器入背包、宝石入宝石库、道具入随行仓库、奇物 / 技能书即时收藏解锁。

### 14.3 道具（`catalog.items`）

| id | 名称 | 效果 |
| --- | --- | --- |
| `revive_totem` | 复活图腾 | 被动携带：死亡时原地复活一次（恢复 50% 生命 + 1.5 秒无敌），然后消失 |
| `cow` | 牛来 | 主动使用：召唤一头属性与玩家相同的牛作战（伤害=玩家武器、生命=玩家上限、800ms 射速），一次性 |

### 14.4 铁匠铺（大厅设施 `smithy`）

- **打孔付费**：每把武器最多 3 孔，价格阶梯 80金币+4材料 → 160+8 → 320+16（`catalog.smithy.costs`）。
- **镶嵌免费 / 取下免费**：宝石镶入孔位即时生效，只有镶在**当前装备武器**上的宝石参与属性加成；取下后宝石回宝石库。

### 14.5 奇物与成就殿堂（大厅设施 `shrine`）

- **12 件奇物**（`catalog.relics`）：收藏即解锁并**永久生效**（伤害/生命/攻击/减伤/移速/攻速/经验/金币/击杀回血，结构化 `effect` 字段，主进程 `relicBonus()` 汇总，`finishRun` 时对经验 / 金币加成后统一截断）。
- **17 项成就**三类：战斗成就（runs/rooms/clears/clearMap）、击杀成就（bossKills/kills/killsRun）、收藏成就（relics/gemsSocketed/drills/skills）。达成自动发金币 + 材料奖励，殿堂展示进度与奇物图鉴。
- 殿堂同时提供**装备穿戴**（armor/amulet/boots/ring 四槽，8 件装备按稀有度倍率加成）与**技能书装备**入口。

### 14.6 技能书与 Q 技能（27 本 = 9 职业 × 3）

- 每职业 3 本技能书（`catalog.skillBooks`），开出即解锁；**每职业只能装备 1 个技能**，本职业首本自动装备。
- 技能效果原语引擎（渲染层 `applySkillEffect`）：buff / tornado / stunAll / aoe / aoeAtMouse / slowAll / blink / heal / smite / hot / whirlwind / dash / zoneHeal / rain / trap / stealth / blinkBehind / poison / summon / buffAllies / alliesBarrage / barrage。
- 战士三本按用户指定：`sk_rage` 狂暴（移速+攻速+双倍伤害 5 秒，10 秒 CD）、`sk_storm` 暴风斩（鼠标方向 3.5 倍角色大小龙卷风、5 倍伤害，8 秒 CD）、`sk_stunpalm` 击晕（全场怪物含 Boss 击晕 1 秒，3 秒 CD）。

### 14.7 自绘复古光标与比例优化

- 战斗 / 大厅 / 教程画布 `cursor: none`，改为 Canvas 自绘 11×11 复古像素箭头，色相随时间循环渐变（复古怀旧 + 鲜艳反复渐变）。
- 战斗画布限宽居中（max-width 1060px），HUD 新增 Q 技能（就绪高亮）与 E 物品栏格数 chip。

---

## 15. v2.4.1 背包与窗口体验增量

- **网格背包 UI**：战斗内按 `E` 打开的随身物品栏从竖排列表改为 5 格网格卡片（图标/名称/稀有度色/类型/效果摘要），顶部显示当前武器、四个装备槽与技能 Q 信息；大厅战利品箱同步改为网格卡片。
- **战斗中换装**：副本内捡到的武器 / 装备可在背包里立即装备生效（`activeWeapon(b)` 统一解析武器伤害/射程/攻速，`applyBagGearBonus()` 按稀有度倍率折算装备属性）；不直接改主进程存档，结算时通过 `finishRun.equipSelection` 由主进程按「原 loot 下标 → 提交下标」映射权威落盘，过滤已消耗 / 随行仓库带入物品时也不会装备错条目。
- **手动丢弃**：战斗背包与大堂背包均支持二次确认丢弃；满 5 格时可丢再捡。主进程新增白名单动作 `discard`（kind=`weapon|gear|gem|item`），按 uid 删除、非法参数不写盘，丢弃已装备武器回退白板并清理孔位引用，丢弃已穿装备清空对应槽位。
- **装备战利品入库**：`finishRun` 补齐 gear 白名单入库（GEAR_IDS + RARITY_IDS，上限 12），`equipSelection` 越界 / 伪造 / 满仓一律静默忽略，绝不装备未入库物品。
- **窗口放大**：地牢工具窗口初始尺寸 1440×900（最小 1200×760），打开时自动最大化，保留标题栏可拖动 / 关闭；其他工具窗口不变。

---

## 16. v2.4.2 四槽位装备修复

修复 v2.4.1 中「穿上第二件装备会顶掉第一件」的缺陷：战斗背包改用 `b.bagGearSlots`（armor/amulet/boots/ring 各自记录 loot 下标），`applyBagGearBonus()` 对四槽位属性分别累加，穿戴/卸下/丢弃按槽位独立处理；`finishRun.equipSelection.gear` 升级为 `{[slot]: lootIndex}` 槽位对象，主进程逐槽位校验并权威落盘（兼容旧的数字形状），非法索引/槽位不符/未入库均静默忽略。新增四件同时穿戴与混合非法索引的测试用例。
