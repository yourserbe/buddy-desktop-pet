# 角色应用与养成数据层（v1.6.0 更新）

## 背景
> **v1.6.0 更新**：设置页「形象」分区已整合进角色应用（内置四款 2D 立绘 + 四款 3D 机甲款式卡片，设置页保留跳转入口）；养成数据层已接入雷霆战机，通关加经验、四维属性加成战机数值。详见 `docs/GAME.md`。角色应用内的形象卡片使用 `data-role-skin` / `data-role-style3d` 与 `role-skin-thumb` 类名，避免与设置页 `data-skin` / `data-style3d` 断言冲突。


v1.4.0 把「角色」散落在「设置 → 我的角色」分区，抠图编辑器必须先从设置页上传才能打开。v1.5.0 把两者独立：

- **抠图独立成应用**：从应用商店卡片直接打开，自主选图 + 保存 PNG，不再依赖设置页暂存。
- **角色独立成应用**：面板「应用 → 角色」子页，头像墙 + 上传 + 样式 + 养成一体。
- **养成数据层**：为后续内置闯关游戏预留等级/属性/签到/任务，本次做数据层 + UI，游戏本体后做。

## 模块与链路

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 角色应用 UI | `renderer/panel/role-app.js` | 头像墙、上传预览、样式滑块、养成面板 |
| 角色存储 | `main/user-roles.js` | 新增 `setStyle` / `normalizeStyle`；style 随 index.json 原子落盘 |
| 养成服务 | `main/role-progress.js` | 纯 Node，`userData/role-progress/progress.json`，原子写 |
| 抠图编辑 | `renderer/cutout-editor/editor.js` | 新增自主选图 / 本地保存，空载荷进入独立模式 |
| 抠图会话 | `main/role-editor.js` | `open('')` 合法：无回传会话，只开窗口 |
| 保存复用 | `main/tools.js` | `SAVE_TOOL_IDS` 加 cutout；`tool:save` 支持仅 PNG |
| 桌宠渲染 | `renderer/pet/pet.js` | `applyImageStyle` 用 CSS 独立变换属性 + 合并滤镜 |

## 新增 IPC（5 个）

- `role:progressGet` — 取当前（或指定 id）角色养成档案
- `role:progressAllocate` — 消耗 1 属性点给四维之一 +1
- `role:progressCheckin` — 每日签到（连续天数，+20 exp）
- `role:progressTaskDone` — 完成每日任务（+10 exp，当日幂等）
- `role:styleSet` — 保存角色样式（10 个数值字段白名单）

通道表在 `main/constants.js` 与 `preload/preload.js` 镜像，`test/qa-behavior.test.js` 断言总数 73。

## 样式字段与取值域

`scale` 0.3–3、`offsetX/Y` -200–200、`rotate` -180–180、`opacity` 0.2–1、`flipX` 0/1、`brightness`/`contrast` 0.3–2、`saturate` 0–3、`hue` -180–180。全部为主进程归一化的数值，渲染层只消费；字符串注入回落默认，未知字段丢弃。

桌宠立绘应用样式时用 CSS `scale` / `rotate` / `translate` 独立变换属性（与现有 `transform` 动画叠加不冲突），`filter` 保留 drop-shadow 后拼接用户的亮度/对比度/饱和度/色相。

## 养成数值

- 升级所需经验 = `level × 100`，每升 1 级奖励 3 属性点；
- 每日签到 +20 经验，连续 +1 天、断签重置 1；
- 每日任务 chat/todo/interact 各 +10 经验，当日重复点击不重复奖励；
- 角色删除时同步清理养成档案。

## 纪律

- 全部本地，零网络、零外部依赖；
- 角色 id 白名单正则校验，路径穿越与原型污染均被拦截；
- JSON 原子写（tmp + rename），损坏文件回落默认档案不让 UI 崩；
- 用户上传图片版权与合规由上传者自行负责。

## 测试

- `test/role-progress.test.js`：档案归一化、升级/加点/签到连续/任务幂等/删除/持久化；
- `test/user-roles.test.js`：样式白名单收敛、部分字段合并、重启持久化、注入防护；
- `test/apps-tools.test.js`：cutout 产物 PNG 保存、字节级落盘、非 PNG 拒绝；
- `qa-smoke/role-app-smoke.mjs`：CDP 真机 19 项全绿（角色 UI 结构、养成 IPC 端到端、上传→样式→应用→getState 下发样式完整链路、抠图独立模式）。
