# WorkBuddy 桌宠 · UI 美化增量设计（v2.8.0）

> 对应 PRD：`docs/UI-POLISH-PRD.md`。纪律：零新增 IPC 通道（仍 82）、零外部依赖、纯本地。

## 一、总体架构

```
main/tools.js          openTool 五窗 frame:false；openCompanion resizable:false
main/ipc.js            windowMin/windowMax 扩展 target 白名单（工具窗 + 陪伴窗）
preload/preload.js     复用 companionAction，无需新增 API
renderer/<各窗>/*.html  自绘 .ui-winbar（品牌 + 拖拽区 + 三按钮）
renderer/<各窗>/*.css   科技风标题栏样式（各窗主题色变量）
renderer/<各窗>/*.js    三按钮接线（windowMin/windowMax/close）
renderer/companion/*    成就页返回键 + 顶部页签矩形 + 窗口四角圆润 + 删最大化按钮
```

## 二、通用自绘标题栏（R2）

### 2.1 主进程：窗口无框化

`main/tools.js` 的 `openTool()`：
- `new BrowserWindow({... frame: false ...})`，保留 `backgroundColor`、`min`、`webPreferences` 安全基线不变。
- `ready-to-show` 中地牢窗仍 `maximize()`，但改为自绘标题栏后 maximized 状态由按钮反映；`win.maximize()` 保留。
- 五个工具窗：paint / video / game / dungeon（`openTool`）+ cutout-editor（`main/windows.js` 的 `createEditorWindow`，`frame: true` → `false`）。

### 2.2 窗口控制 IPC 通用化（不新增通道）

`main/ipc.js` 的 `case 'windowMin'` / `windowMax`：
- 读取 `p.target`（缺省 `companion`，保持向后兼容）。
- 目标白名单：`companion` + `TOOL_IDS`（paint/video/game/dungeon）+ `editor`。非法 target 回落 `companion`。
- 取窗逻辑：
  - `companion` → `tools.getCompanionWindow()`
  - `editor` → `windowManager.getEditorWindow()`（若已暴露）
  - 工具窗 → `tools.getToolWindow(tool)`（**新增只读 getter**，不改既有行为）
- 对取到的窗口执行 `minimize()` / `maximize|unmaximize()`，返回 `{ minimized, maximized, target }`。
- `windowMax` 在固定尺寸陪伴窗上不再被调用（按钮已删），但主进程逻辑保留兼容。

`main/tools.js` 新增 `getToolWindow(tool)`：白名单校验后返回 `windows.get(tool)`（已销毁返回 null）。

### 2.3 渲染层：自绘标题栏组件

每个工具窗口 HTML 在根节点顶部插入：

```html
<header class="ui-winbar">
  <div class="ui-winbar-brand"><span class="ui-winbar-dot"></span><span>窗口标题</span></div>
  <div class="ui-winbar-spacer"></div>
  <div class="ui-winbar-ctl" role="group" aria-label="窗口控制">
    <button id="ui-win-min"  type="button" title="最小化" aria-label="最小化窗口"></button>
    <button id="ui-win-max"  type="button" title="最大化 / 还原" aria-label="最大化或还原窗口"></button>
    <button id="ui-win-close" type="button" title="关闭" aria-label="关闭窗口">✕</button>
  </div>
</header>
```

- CSS：`.ui-winbar` 不透明渐变 + 底边霓虹线 + `isolation:isolate` + `transform:translateZ(0)`；`.ui-winbar-brand`/`.ui-winbar-ctl` 为 `no-drag`，spacer 为 `drag`。
- 各窗用自身主题变量（`game` 用 `--cyan`、`dungeon` 用 `--dg-primary`、`paint/video/editor` 用 `--primary`），保证风格统一又保留个性。
- JS 三按钮接线统一模式：`window.buddyAPI.companionAction('windowMin', { target: '<tool>' })` / `windowMax` / `window.close()`；异步 catch 防 reject。
- 抠图编辑器 `editor.html` 的 `role:editorResult` / `role:editorPayload` 流程不受影响，关闭走既有 `btn-cancel` 语义。

## 三、成就页返回键（R1）

`renderer/companion/companion.html` 的 `#page-achievement` 顶部 `.achv-head` 加：

```html
<button id="achv-back" class="achv-back" type="button" aria-label="返回手机桌面">← 返回</button>
```

- CSS：科技风小按钮，与 `.achv-tab` 同语汇，位于标题行左侧或右上角。
- JS：`$('#achv-back').addEventListener('click', () => { setTab('phone'); })`；`activeApp` / `appStack` 由 `setTab('achievement')` 的既有逻辑维护，返回时自动清空。
- QA 钩子 `window.__buddyCompanion` 暴露 `achvBack` 可选（仅观测，不参与玩法）。

## 四、顶部页签矩形化（R3）

`renderer/companion/companion.css`：

```css
.win-tab { border-radius: 8px; ... }   /* 原 999px */
```

- 选中态渐变 / 发光 / `::after` 扫描线全部保留，仅改圆角。
- `test/companion.test.js` 的胶囊断言改为矩形断言（保留三页签文字与数量断言）。

## 五、陪伴窗四角平滑（R4）

**约束**：v2.7.0 已用「不透明渐变 + 隔离层 + 无 backdrop-filter/伪元素/动画」消除无框窗重绘残影，任何透明化都可能导致残影回归。

**实现策略（按优先级）**：
1. 先尝试纯 CSS：`html, body { border-radius: 14px; }` + `.companion-root { border-radius: 14px; overflow: hidden; }`，窗口 `backgroundColor` 保持不透明深色，看实际窗口外框是否呈现圆角。
2. 若 CSS 方案无法改变窗口外框圆角，评估 `transparent: true` + CSS 圆角，但必须通过 8 帧像素一致性验证；若不通过则回退到方案 1 并说明。
3. 验收以截图人工复核 + 8 帧一致为准，不以「写了 border-radius」为准。

## 六、固定窗口与删最大化按钮（R5）

`main/tools.js` 的 `openCompanion()`：
- `resizable: false`（原 `true`）；`minWidth/minHeight` 保留。

`renderer/companion/companion.html`：
- 删除 `#win-max` 按钮。

`renderer/companion/companion.js`：
- 删除 `$('#win-max')` 的点击接线。

`main/ipc.js` 的 `windowMax` 分支保留（供五个工具窗复用），不删除。

`test/companion.test.js`：
- 无框标题栏断言从「三窗口按钮」改为「两窗口按钮（min/close）」；`companion:action` 白名单仍含 windowMin/windowMax（工具窗需要），IPC 82 断言不变。

## 七、测试清单

| 类型 | 覆盖 |
| --- | --- |
| 单测 | 五窗 `frame:false`、工具窗 getter、`target` 白名单、陪伴窗 `resizable:false`、`win-max` 按钮移除、页签矩形断言、成就返回键 DOM |
| 黑盒 | HTML/CSS/JS 静态契约（自绘标题栏结构、三按钮接线、圆角值） |
| 真机 CDP | 逐窗截图核对标题栏、拖拽、按钮；成就页返回；页签切换；陪伴窗尺寸固定与按钮数量 |
| 稳定性 | 陪伴窗 8 帧 PNG 逐帧一致（防残影回归） |

## 八、影响面与兼容

- 五个工具窗首次无框化：`ready-to-show` 最大化逻辑保持，窗口可用区域略变，游戏画布等比缩放不受影响。
- `windowMin/windowMax` 新增 `target` 为**可选参数**，老调用（陪伴窗）行为不变。
- 陪伴窗 `resizable:false` 不影响 `companion:open` / `COMPANION_NAVIGATE` 切页。
- 所有改动零新增 IPC 通道、零外部依赖、存档结构不变。
