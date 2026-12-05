# QA 验证报告 · 三项 UI 增量

- 验证人：严过关（Yan / software-qa-engineer）
- 验证日期：2026-12-03
- 验证对象：成就商城入口、无框科技标题栏、平滑圆角胶囊页签
- 结论：**33/33 项独立冒烟通过；路由 NoOne**
- 关闭语义已由主理人裁决：自绘 × 与原生 Electron 窗口一致，仅关闭陪伴窗；退出整个应用由托盘菜单承担。
- 未修改源码、版本号或打包产物。

## Summary

| 验证层 | 数量 | 结果 |
|---|---:|---|
| 独立复跑 `npm test` | 459 | 459 通过，0 失败 |
| 数据层 / IPC 黑盒 | 12 | 12 通过 |
| 真机 Electron CDP + Win32 窗口状态冒烟 | 21 | 21 通过 |
| 合计（冒烟脚本） | 33 | 33 通过 |
| 截图视觉核验 | 3 张 | 标题栏/页签/成就页无明显错位或原生菜单 |

覆盖率：关键路径行为覆盖，未以行覆盖率冒充行为验证。IPC 通道总数独立读取 `main/constants.js` 为 **82**；两处既有 82 断言随全量单测通过。

## 独立验证方法

1. 在项目根目录用 `npm --prefix <项目根> test` 独立复跑全量测试，确认 TAP 汇总 `tests 459 / pass 459 / fail 0`。
2. 冒烟脚本直接调用真实 `main/companion.js` 与真实 `main/ipc.js` 注册的 `companion:action` handler，不以工程师测试断言代替行为验证。
3. 使用隔离 userData、固定 CDP 端口 9344 启动真实 Electron；`waitEval` 轮询状态；computed style 判定圆角、渐变、发光、拖拽区与 no-drag。
4. Electron 20 不提供 `Browser.getWindowForTarget`，故窗口最小化/最大化/还原改用 Win32 `IsIconic`、`IsZoomed`、`GetWindowRect` 对真实 HWND 判定。
5. 最小化后 CDP 仍可访问，但为避免点击不可见按钮，改由桌宠渲染进程调用同一公开 `companionAction('windowMax')` 恢复；这是测试恢复动作，不是应用自愈逻辑。
6. 截图经图像工具独立查看，确认无 File-Edit-View-Window-Help 原生菜单栏、无标题栏重叠、无根视图原生滚动条。

## 通过项摘要

### A. 成就作为商城内置软件

- `PHONE_DOWNLOAD_APPS` 派生 **11 项**，`achievement` 为 `kind=app`、`view=achievement`。
- 新存档不包含 `achievement`，证明非预装；商城存在「成就」卡片。
- 商城点击获取后，真实主进程状态与桌面图标同步出现。
- 桌面图标进入 `#page-achievement`，computed display 为 `flex`；地牢成就 **17 项**，雷霆战机成就 **9 项**，数据来自主进程聚合。
- 返回手机后 `tab=phone`、`app=''`、返回栈为空、可见 `.app-view` 数为 0。
- 顶部「成就」tab 仍可点击进入成就页，并保留雷霆战机子页选择。

### B. 自绘标题栏与窗口控制

- 主进程陪伴窗 `frame:false`，DOM 中自绘 `.win-bar` 与三个窗口按钮存在。
- computed `-webkit-app-region`：`.win-bar=drag`；三个按钮与 `.win-tabs=no-drag`。
- 最大化：窗口从 420×780 变为 1721×1033，`IsZoomed=true`。
- 再次点击：恢复 420×780，`IsZoomed=false`。
- 最小化：`IsIconic=true`，真实窗口进入最小化状态。
- 恢复：主进程 `windowMax` 能恢复并最大化窗口。
- 关闭：陪伴窗 target 消失，桌宠窗 target 与主进程仍存活，符合原生窗口 × 语义。
- `windowMin/windowMax` 真实 handler 调用 `minimize/maximize/unmaximize`；未知 `windowClose` 返回 `E_INVALID_ARG`。

### C. 胶囊页签与数据源

- 四个页签顺序：手机 / 物品栏 / 赠送 / 成就，computed `border-radius` 均为 **999px**。
- 选中态包含科技渐变、多层发光阴影与 `translateY(-1px)`。
- hover 与选中态均使用 0.22s 平滑过渡，包含 transform。
- 手机、物品栏、赠送页签均可真实点击切换；数据源未改。

## Failed Tests

- 无。最终回归 33/33 通过。

## 验收标准修订记录

- 初版 QA 任务将 W08 表述为“点关闭 → 进程退出”，据此发现实现只关闭陪伴窗。
- 主理人复核后明确：本次需求是把原生标题栏替换为自绘科技标题栏，原生 Electron 窗口 × 的语义就是关闭当前窗口；工程师保留 `window.close()` 正确且零回退。
- 因此 W08 期望已修订为：**点击关闭后陪伴窗 target 消失、桌宠窗与主进程仍存活**。最终实测 `appExit=false; petAlive=true`，通过。
- 关闭按钮仅关闭陪伴窗；如需退出整个应用，应由托盘菜单「退出」承担。不得改成 `app.quit()`。
- 工程师复核依据：`main/index.js:299-302` 的 `window-all-closed` 显式 `event.preventDefault()`（托盘常驻，关闭窗口不等于退出应用）；`main/tray.js:147` 托盘「退出」→ `app.quit()` 是整应用退出入口。陪伴窗 `window.close()` 与 panel / cutout-editor / closeEditorWindow 语义一致，原生 `frame:true` 时 × 也只关闭当前窗口。
- 最终路由：**NoOne**。

## Known Issues

- 无遗留问题。
- 本轮早期失败均为 QA harness 自身问题（IPC 导出名/参数顺序、DevTools 就绪时机、旧 Electron Browser 域缺失、选择器与探针表达式），已自修，不计为源码缺陷。

## 交付物

- 报告：`docs/QA-REPORT-UI-INCREMENT.md`
- 可复用冒烟脚本：`../qa-smoke/companion-ui-smoke.mjs`
- 机器可读结果：`../qa-smoke/companion-ui-shots/results.json`
- 截图：
  - `../qa-smoke/companion-ui-shots/01-companion-phone.png`
  - `../qa-smoke/companion-ui-shots/02-companion-achievement.png`
  - `../qa-smoke/companion-ui-shots/03-companion-maximized.png`
