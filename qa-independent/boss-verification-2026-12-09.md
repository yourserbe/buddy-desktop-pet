# 《烬火纪元》Boss / 敌方技能独立验证（2026-12-09）

## 结论

实现不能判定为全部通过。专项单元测试与真实 Edge CDP 回归均通过，但新增内联边界探针发现一个可稳定复现的召唤兽目标失效问题：Boss 的范围技能击杀其当前召唤兽目标后，下一帧仍保留已消散对象，不重选存活玩家。

未修改生产代码，未提交、推送或发布，未运行完整 `npm test`。

## 实际执行

- `node --test <绝对路径>/test/legend.test.js <绝对路径>/test/legend-liveops.test.js`
  - 70 tests，70 pass，0 fail，0 skipped；耗时约 2437.575 ms。
- `node <绝对路径>/test/legend-browser.cjs`
  - 24/24 passed，进程退出码 0。
  - `test/legend-browser-results.json` 时间为 `2026-12-09T07:42:11.170Z`，24 条均 PASS，`errors: []`。
- `node --check`：`data.js`、`world.js`、`art.js`、`ui.js`、`legend.test.js`、`legend-browser.cjs` 全部通过。
- `node <绝对路径>/scripts/sync-android-assets.js --check`：通过，14 个文件一致。
- 两次临时 `node -e` 内联探针，未新增测试文件。
  - 精确数量：25 个 `ENEMY_SKILLS`、14 个 Boss、11 种 `lv >= 45` 普通怪，且目标模板都有技能。
  - 读条中从 66% 以上直接降至 32%：进入三阶段，原读条对象、固定坐标和时长不变，按三阶段结算且没有二次结算。
  - 范围边缘：距离恰等于 radius 时命中，radius + 0.01 时无伤。
  - 世界 Boss：真实 `manualCast('w-slash')` 后实体 hp 与事件 hp 同为 3,297,891 / 5,000,000，实体及 HUD 均进入阶段 2。
  - 召唤兽死亡边界：下述断言失败。

## 缺陷：范围技能击杀召唤兽后，Boss 永久保留失效目标

位置：

- `renderer/legend/js/world.js:1079`：每次 `updateMonsters` 开始时缓存 `sum = W.summon`。
- `renderer/legend/js/world.js:1104-1105`：只有 `tgt === sum` 才清理目标；若上一帧范围结算已令 `W.summon = null`，本帧 `sum` 为 null，而 `tgt` 仍是旧召唤兽对象，条件不成立。
- `renderer/legend/js/world.js:355-357`：范围结算可对召唤兽造成伤害。
- `renderer/legend/js/world.js:1170-1177`：`damageSummon` 致死只把 `W.summon` 置空，没有清理怪物的 `m.target`。

真实逻辑复现（内联 `node -e`，无测试文件）：

1. 60 级战士关闭自动战斗/技能/药水；玩家位于 `(900,500)`。
2. 生成狼王于 `(950,500)`，`atkTimer=999`、`skillDelay=0`；召唤兽位于 `(940,500)`，hp=1，避免玩家攻击干扰。
3. `world.update(0.01)`：狼王选择更近的召唤兽并开始 `packHowl` 固定落点读条。
4. `world.update(skill.windup + 0.02)`：同一范围技能真实击杀召唤兽，`W.summon === null`，读条正常清除。
5. 再执行 `world.update(0.01)`。
6. 期望 `boss.target === player`；实际输出为：

   `{"summonRemoved":true,"bossKeepsDeadSummon":true,"bossRetargetsPlayer":false,"castCleared":true}`

影响：怪物会继续向旧召唤兽位置移动/普攻/等待技能冷却，不能重新仇恨存活玩家；技能可再次以已消散召唤兽的位置开读条，形成长期无效攻击。现有测试只覆盖召唤兽在范围内受伤，没有覆盖其被本次技能击杀后的下一帧重选。

未自行修复。

## 其他核对

- 固定落点、范围伤害和召唤兽伤害位于 `world.js:316-359`；死亡、回巢、换图取消读条位于 `world.js:179-185`、`462-464`、`1082-1139`。
- 三阶段与世界 Boss 同步位于 `world.js:283-305`、`429-447`、`1326-1339`。
- 地面预警读取同一 casting 几何数据，见 `art.js:610-655`；世界渲染确实调用，见 `world.js:1554`。
- 独立 Boss HUD 选择优先级见 `world.js:1833-1855`，UI 渲染见 `ui.js:213-235`，DOM 见 `legend.html:63-69`。
- 灭世剑免疫与 noHit 相关专项测试通过；真实浏览器中的活动挑战、世界 Boss 奖励防重、救世甲真实致死复活均通过。
- 已人工查看本次运行截图：
  - `qa-live/2026-12-09T07-41-14-742Z-live-boss-telegraph-desktop.png`
  - `qa-live/2026-12-09T07-41-14-742Z-live-boss-mobile-320.png`

## 剩余风险

- 安卓端本次仅做资产一致性和静态检查，未进行真机 instrumentation。
- 世界 Boss 的排行/多人参与者为本地状态模拟，不是真实联网并发。
- 浏览器回归没有覆盖“召唤兽被当前 Boss 范围技能击杀”的边界，因此 24/24 不能排除上述缺陷。

---

## 接管修复与最终回归（2026-12-09 08:12 UTC）

以上为首轮失败历史，原结论和复现记录保留不变。随后按主理人要求接手完成修复；本轮没有提交、推送或发布。

### 修复内容

1. **召唤兽目标卡死**
   - `renderer/legend/js/world.js:1102-1110`：每个怪物在选取目标时读取当前 `W.summon`；旧目标只要不是当前存活召唤兽，就清目标并取消读条。玩家目标不进入该清理分支。
   - `renderer/legend/js/world.js:1175-1189`：`damageSummon` 致死时主动清理所有怪物对旧召唤兽的引用并取消对应读条，再置空全局召唤兽。
   - 永久回归：`test/legend.test.js:627` 覆盖其他怪真实击杀读条目标；`:654` 覆盖最初失败的“Boss 自身一圈杀死召唤兽”、下一帧重选玩家及旧圈不重复结算。

2. **320×568 / 360×640 短竖屏遮挡**
   - `renderer/legend/legend.css:1141-1174`：竖屏公告避开 Boss HP/读条；短屏压缩并重排追踪卡、目标卡与 Boss HUD，360×640 的药水行上移，320×568 保留原触控布局。
   - 未隐藏 Boss HP 或读条，未缩小技能、药水、挂机的 44px 触控区。390×844、横屏和桌面由同一真实浏览器全套回归覆盖。

3. **减少动效双通道**
   - `renderer/legend/js/world.js:1565-1567`：每次真实 `world.render()` 合并游戏内 `settings.reducedMotion` 与系统 `matchMedia('(prefers-reduced-motion: reduce)')`；无 `matchMedia` 的 Node 环境安全。
   - 固定外边界和真实进度弧保留，仅减少动效分支省略收缩圆。

4. **危险圈对比**
   - `renderer/legend/js/art.js:622-627`：先画 7/6px 深色底描边，再画技能色外边线；没有新增粒子或 rAF。

5. **测试探针修正与扩展**
   - `test/legend-browser.cjs:376-435`：真实执行 390×844、360×640、320×568 × 普通 / 游戏减少动效 / 系统减少动效共 9 组。
   - 几何坐标使用真实 `#world` 和 `cam.zoom`；320/360 额外检查上、下、左、右四个撤离点；所有模式检查圈心、公告与读条不重叠、44px 触控区、Canvas 外圈/收缩分支。
   - 通过临时包装 `CanvasRenderingContext2D.prototype.arc` 记录真实 `world.render()`，不是只直接调用美术函数。测试后恢复原方法。

### 最终实际结果

- 相关 `node --check`：`data.js`、`world.js`、`art.js`、`ui.js`、`legend.test.js`、`legend-browser.cjs` 全部通过。
- `node --test test/legend.test.js test/legend-liveops.test.js`：**73 tests / 73 pass / 0 fail / 0 skipped**，耗时 2478.8576 ms。
- `node test/legend-browser.cjs`：**24/24 passed**，退出码 0。
  - `test/legend-browser-results.json` 时间为 **2026-12-09T08:12:31.791Z**，24 条全部 PASS，`errors: []`。
- `node scripts/sync-android-assets.js`：同步 14 个文件（469.7 KB）。
- `node scripts/sync-android-assets.js --check`：通过，14 个文件一致。
- `git diff --check`：通过；仅有既存 LF/CRLF 提示。
- 完整 `npm test` 按安全约束未运行，未重试或绕过已知删除拒绝。

### 新生成实图（未覆盖历史）

运行前缀：`qa-live/2026-12-09T08-11-32-597Z-`

- `live-boss-mobile-390-normal.png`
- `live-boss-mobile-360-normal.png`
- `live-boss-mobile-320-normal.png`
- `live-boss-mobile-390-game-reduced.png`
- `live-boss-mobile-360-game-reduced.png`
- `live-boss-mobile-320-game-reduced.png`
- `live-boss-mobile-390-system-reduced.png`
- `live-boss-mobile-360-system-reduced.png`
- `live-boss-mobile-320-system-reduced.png`

已人工查看 390 普通、360 普通/系统减少动效、320 普通/游戏减少动效：角色与固定圈心可见，Boss HP/读条完整，公告不压住读条；减少动效仍显示固定外边界和进度弧，熔岩上的深色底描边清楚。

### 最终未解决项 / 风险

- 本轮指定的战斗、短屏、减少动效和描边问题均已通过最终回归，没有遗留失败。
- 安卓仅同步资产并做静态/单元检查，未做真机 instrumentation。
- 世界 Boss 多人排行仍是本地模拟状态，不代表真实联网并发验证。
