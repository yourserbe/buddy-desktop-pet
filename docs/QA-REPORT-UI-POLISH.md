# QA 验收报告 · UI 美化增量（v2.8.0）

## Summary

- 项目：buddy-desktop-pet
- 验收日期：2026-12-03
- 需求：PRD `docs/UI-POLISH-PRD.md`（R1–R5）
- 单元测试：**462 / 462 通过，0 失败**（`npm test`）
- IPC 通道：**82**（未新增，窗口控制复用 `companion:action`）
- 真机 CDP + Win32 冒烟：**12 / 12 通过**
- 最终路由：**NoOne**

## 逐项需求验收

### R1 · 成就页返回键

**通过。**

- 真实陪伴窗进入成就页，`#achv-back` 存在且可见（截图 `02-achievement-back.png` 右上角「← 返回」科技风按钮）。
- 点击后 `dataset.tab` 回到 `phone`，`#page-achievement` 置隐藏；返回栈清空，无异常文本。
- 成就双 Tab（地牢 / 雷霆）内容与只读语义不变。

### R2 · 五个工具窗自绘科技风标题栏

**通过。**

逐窗真机验证（均为真实 Electron CDP）：

| 窗口 | 标题栏品牌 | 按钮数 | 拖拽区 | 原生菜单 | 截图 |
| --- | --- | --- | --- | --- | --- |
| 雷霆战机 | 雷霆战机 | 3 | drag | 无 | `03-winbar-game.png` |
| 地牢探险 | 地牢探险 · 星核之渊 | 3 | drag | 无 | `03-winbar-dungeon.png` |
| 画板 | Buddy 画板 | 3 | drag | 无 | `03-winbar-paint.png` |
| 剪辑 | Buddy 剪辑 | 3 | drag | 无 | `03-winbar-video.png` |
| 抠图工作台 | 抠图工作台 | 3 | drag | 无 | `03-winbar-editor.png` |

- 标题栏均为不透明科技渐变 `linear-gradient(#261f3a, #1b1629)`，霓虹底边，`isolation:isolate` + `translateZ(0)` 稳定合成。
- 拖拽区 `.ui-winbar-spacer` computed `-webkit-app-region: drag`，按钮区 `no-drag`。
- `data-win` 传 target 到 `companion:action`，主进程 `resolveControlWindow` 白名单解析（companion / 五工具窗 / editor）。
- 未新增任何窗口控制 IPC 通道。

### R3 · 顶部页签矩形

**通过。**

- `[手机, 物品栏, 赠送]` 三个页签 computed `border-radius: 7px`（矩形小圆角，非胶囊）。
- 切换正常，选中态渐变/发光保留。截图 `01-companion-phone.png`。

### R4 · 陪伴窗四角平滑圆角

**通过。**

- `html` 与 `.companion-root` computed `border-radius: 14px`，截图四角平滑（见 `01-companion-phone.png`）。
- 保持不透明底色，未启用透明窗。
- **标题栏 8 帧像素逐帧完全一致**（clip 顶部 40px 排除手机桌面时钟干扰），`unique=1`，无 v2.7.0 残影回归。

### R5 · 固定窗口 + 删最大化按钮

**通过。**

- `#win-max` 不存在，窗口按钮只有 `win-min` / `win-close`。
- `openCompanion` 配置 `resizable: false`，真机窗口尺寸 421×781（固定）。
- 最小化 / 恢复 / 关闭语义不变（关闭仅关陪伴窗，桌宠与托盘存活）。

## 单元测试

```
# tests 462
# pass 462
# fail 0
```

新增 v2.8.0 契约测试 3 条：成就返回键 DOM + 接线、固定窗口 + 圆角 + 无最大化按钮、五窗自绘标题栏结构 + target 接线 + 白名单。更新 v2.6.0 两项旧断言（三按钮 → 两按钮、胶囊 → 矩形）。

## 真机冒烟

脚本：`qa-smoke/ui-polish-smoke.mjs`（独立 profile / 端口 9350，真实 Electron CDP）。
结果：`qa-smoke/ui-polish-shots-1796300567461/results.json`，12/12。

## 已知边界

1. 窗口四角圆角为 CSS 裁切实现，依赖不透明底色；若未来改为透明窗需重新验证残影。
2. 工具窗自绘标题栏的原生菜单消失属设计预期（用户诉求）；导出 / 保存 / 快捷键仍走既有按钮。
3. 陪伴窗固定尺寸后不可拉伸；如需大屏查看请使用独立游戏窗口。

## 截图与产物

目录：`C:/Users/huhang/WorkBuddy/2026-11-30-12-34-35/qa-smoke/ui-polish-shots-1796300567461/`

- `01-companion-phone.png`：陪伴窗手机页（矩形页签、两按钮、四角圆角）
- `02-achievement-back.png`：成就页返回键
- `03-winbar-{game,dungeon,paint,video,editor}.png`：五个工具窗自绘标题栏
- `results.json`：12/12 原始结果
