# 地牢探险 · 美术升级设计（v2.9.0）

> 对应 PRD：`docs/DUNGEON-ART-PRD.md`。纪律：纯 Canvas 程序化绘制、零外部素材、零新增依赖、数值单一事实源。

## 一、架构

```
renderer/dungeon/art.js       ← 新增：唯一造型绘制源（纯函数，无状态）
  ├─ drawFacility(ctx, id, x, y, s, color, time)      大厅六设施
  ├─ drawHero(ctx, x, y, r, opts)                     玩家勇者
  ├─ drawMonster(ctx, id, x, y, r, opts)              13 种怪物
  ├─ drawBoss(ctx, id, x, y, r, opts)                 6 Boss
  ├─ drawChest(ctx, x, y, size, big, opened, time)    宝箱
  ├─ drawAlly(ctx, a, time)                           牛 / 召唤物
  └─ helpers: shape(), shade(), rim(), joint(), glow() 通用造型原语

renderer/dungeon/dungeon.js   ← 改造：drawPet/drawHall/drawBattle 调用 art.js
main/dungeon.js               ← 难度数值（单一事实源）
test/dungeon-art.test.js      ← 新增：art 模块契约测试
```

## 二、通用造型原语（去圆核心）

`art.js` 内部不对外暴露但所有造型共用：

| 原语 | 作用 |
| --- | --- |
| `poly(ctx, pts, fill, stroke?)` | 多边形路径，构建剪影（头 / 躯干 / 四肢 / 翼） |
| `shade(ctx, pts, base, dir)` | 色相转移阴影：阴影偏蓝紫、高光偏黄橙（借鉴像素美术进阶着色） |
| `rim(ctx, pts, color, width)` | 轮廓描边，强剪影 |
| `joint(ctx, x, y, r, color)` | 关节 / 铆钉 / 眼睛小圆点（此处允许小圆点，但**不作为主体包裹**） |
| `glow(ctx, x, y, r, color, a)` | 径向光晕（用于光源 / 魔法，不包裹实体） |
| `spec(ctx, x, y, r)` | 1–2px 镜面高光点 |
| `bob(time, phase)` | 待机呼吸 / 漂浮微动画偏移 |

**关键纪律**：实体主体必须由 `poly()` 多边形 + `shade()` 构成有方向性的剪影；`arc()` 只允许用于眼睛 / 铆钉 / 光晕 / 武器弧等**局部细节**，禁止作为实体外框。

## 三、各造型接口与绘制要点

### 3.1 大厅设施 `drawFacility`

输入 `(ctx, id, x, y, s, color, time)`，`s` 为基准尺寸（约 26）。每个 id 独立分支：

- `lab` 研究所：三条腿的实验台 + 烧瓶（瓶身多边形 + 液面波纹）+ 顶部蒸汽。
- `wheel` 抽奖转盘：八角外框 + 六扇区色块 + 旋转指针（`time` 驱动缓慢旋转）。
- `portal` 副本传送点：石门框 + 内部漩涡（螺旋线，非实心圆）+ 星点。
- `chest` 战利品箱：箱体梯形 + 金属包角 + 锁扣 + 开合盖。
- `smithy` 铁砧：砧座多边形 + 锤子（斜置）+ 火星点。
- `shrine` 成就殿堂：三根石柱 + 顶梁 + 中央徽记 + 烛光。

保留设施下方的文字标签与 `HALL` 的坐标 / 交互热区不变。

### 3.2 玩家 `drawHero`

输入 `(ctx, x, y, r, { aim, blocking, stealth, flash, time, petImage, petName })`

- 头：取桌宠立绘（若有）作面部贴片，否则画兜帽 + 两只眼；**不再圆形裁切**。
- 躯干：梯形铠甲 + 肩甲 + 披风（随 `aim` 反向摆动）。
- 四肢：两条腿（走动微摆）+ 持武器手臂指向 `aim`。
- 状态：格挡 → 前方盾牌 + 蓝色弧；隐身 → 整体透明度 0.35 + 暗色残影；受击 → 闪白。
- 名字标签保留在头顶。

### 3.3 怪物 `drawMonster`

输入 `(ctx, id, x, y, r, { flash, facing, time, poison, stun })`

每个 id 独立造型分支（详见 PRD A3），统一规范：
- 主体多边形剪影 + 色相转移阴影 + 轮廓描边。
- 眼睛：1–2 个发光小点（唯一允许的小圆），传达朝向与情绪。
- 受击 `flash` → 整体覆白；中毒 `poison` → 绿色气泡角标；眩晕 `stun` → 头顶旋转星点。
- `facing` 控制水平镜像（面朝玩家）。

### 3.4 Boss `drawBoss`

输入 `(ctx, id, x, y, r, { phase2, flash, time })`

- 在对应怪物造型基础上放大 1.8–2.2 倍并增加独有部件（冠 / 翼 / 环 / 裂纹）。
- `phase2` → 裂纹发光 + 轮廓转为危险色 + 悬浮碎片（替代原虚线圆圈）。
- 蓄力 `chargeState==='warn'` → 头顶三角警示 + 地面方向指示线（替代原圆圈）。

### 3.5 其他实体

- 宝箱：梯形箱体 + 金属包角 + 锁扣；巨型加宝石镶嵌与光柱；开启后盖子上翻。
- 牛伙伴：四足 + 牛头 + 角 + 尾（多边形，不用圆）。
- 召唤物：小型发光人形剪影（三角头 + 梯形身）。
- 弹幕：水滴形 / 菱形（沿速度方向），不用圆点。
- 陷阱：地面锯齿 + 链条（线段），不用虚线圆。
- 技能特效：龙卷风用螺旋多边形、箭雨用箭头、旋风斩用弧形刀光、血池用不规则多边形。
- 地板：保留网格，但加入稀疏砖缝 / 苔藓斑点 / 符文，用 `glow()` 增加火把光源区。

## 四、难度数值（main/dungeon.js 单一事实源）

| 项 | 原值 | 新值 |
| --- | --- | --- |
| MAPS scale | 1.0 / 1.35 / 1.75 / 2.25 / 2.9 / 3.7 | 1.15 / 1.6 / 2.15 / 2.85 / 3.7 / 4.8 |
| MAPS reward | 1.0 / 1.4 / 1.9 / 2.6 / 3.5 / 5.0 | 1.15 / 1.65 / 2.3 / 3.1 / 4.1 / 6.0 |
| MONSTERS hp/atk | 基准 | ×1.15 取整（首图 slime 24→28、atk 4→5） |
| BOSSES hp/atk | 基准 | ×1.15 取整（moss 320→368、atk 12→14） |
| TUNING enemyFireMs | 1500 | 1250 |
| TUNING bossSkillMs | 3200 | 2700 |
| TUNING maxMobs | 9 | 11 |
| TUNING invulnMs | 320 | 280 |

渲染层 `TUNING` 仅保留视觉 / 手感参数，其余数值一律从 `dungeonState().catalog` 消费。

## 五、兼容与测试

- `art.js` 为 ESM，通过 `import` 引入 `dungeon.js`；与 `ships.js` 同构（纯函数 + 可独立测试）。
- 测试 `test/dungeon-art.test.js`：用假 ctx（记录调用）验证每个 id 都调用 `poly`/`shade`、无主体 `arc`、颜色参数透传、Boss phase2 分支、难度数值与 PRD 一致。
- 既有 `test/dungeon.test.js` 中的数值断言同步更新；不改存档结构（v2 → v2）。
- 零新增 IPC，零外部依赖。

## 六、验收

- 单测全绿；真机 CDP 截图核对大厅、战斗、Boss、受击 / 二阶段。
- QA 独立报告 + 主理人打包收尾（v2.9.0）。
