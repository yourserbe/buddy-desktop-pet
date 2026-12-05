# 磁盘清理助手设计（v3.0.0）

> 对应 PRD：`docs/DISK-CLEANER-PRD.md`。纪律：扫描只读、删除仅回收站、根目录护栏、二次确认、免责声明、零后台行为。

## 一、架构

```
main/disk-cleaner.js            ← 新增：纯 Node 服务（依赖可注入，零 Electron 硬依赖）
  ├─ listDrives()                枚举逻辑磁盘（盘符/卷标/容量/可用）
  ├─ scanDirectory(root, opts)   只读扫描：目录体积、子项、限深/限时/限量
  ├─ detectInstalledApps()       已安装应用探测（apps.js 思路，只读）
  ├─ findLargeItems(root)        大文件/大文件夹榜（Top N）
  ├─ describeItem(name, path)    智能说明（规则知识库，三档可信度）
  ├─ classifySafety(path)        安全分级：system/data/cache/unknown → 可删 or 禁止
  └─ recycleItems(paths)         移入回收站（护栏二次校验 + 批量≤10）

main/constants.js               ← 新增 2 个 IPC 通道常量
main/ipc.js                     ← 注册 disk-cleaner 只读 handler + 回收站 handler
preload/preload.js              ← 暴露 diskCleaner* 白名单方法
main/tools.js                   ← TOOLS 注册 disk-cleaner 独立窗口
main/companion.js               ← PHONE_DOWNLOAD_APPS 追加商城卡片
renderer/disk-cleaner/*         ← 新增独立窗口（HTML/CSS/JS）
test/disk-cleaner.test.js       ← 新增单测（纯函数 + 安全契约）
```

## 二、数据契约（IPC）

新增 2 个通道（本功能本质要求读取真实文件系统）：

| 通道 | 方向 | 说明 |
| --- | --- | --- |
| `disk-cleaner:scan` | 渲染 → 主 | `{ action, ...payload }` 单一请求通道，action 白名单：`drives` / `browse` / `apps` / `large` / `describe` |
| `disk-cleaner:recycle` | 渲染 → 主 | `{ paths: string[], ack: true }` 移入回收站，需 `ack` 显式确认 |

> 窗口控制仍复用 `tool:open` + `companion:action` 的 `windowMin/windowMax`，**不新增窗口控制通道**。

### action 白名单与返回

- `drives` → `{ drives: [{ letter, label, total, free, used }] }`
- `browse` `{ path, depth? }` → `{ path, items: [{ name, path, isDir, size, mtime, desc, trust }], partial }`
- `apps` `{ drive? }` → `{ apps: [{ name, path, size, desc, trust }] }`
- `large` `{ path, limit? }` → `{ items: [{ ...item }] }`
- `describe` `{ name, path }` → `{ desc, trust, removable, reason }`

所有 handler 包裹 try/catch，异常返回 `{ error: { code, message } }`，不抛到渲染层。

## 三、扫描服务细节

### 3.1 只读与边界

- 所有遍历用 `fs.promises.readdir(withFileTypes)` + `stat`，只读。
- 参数上限：`MAX_SCAN_DEPTH=3`、`MAX_SCAN_ITEMS=20000`、`SCAN_TIME_MS=8000`，命中即停止并置 `partial=true`。
- 目录体积 = 递归子项 size 之和（限深内），超时用已累计值，标注不完整。
- 跳过符号链接（`dirent.isSymbolicLink()`）避免循环与越界。

### 3.2 根目录护栏（classifySafety）

```
禁止清理（hardDeny）：
  - 盘符根（X:\）
  - Windows / Program Files / Program Files (x86) / ProgramData
  - Users / 用户（顶层）/ AppData（顶层）/ System Volume Information / $Recycle.Bin
  - 路径深度 < 3（相对盘符）的项
分级：
  system  → 禁止删除，说明「系统关键」
  appdata → 默认禁止，说明「应用数据，建议应用内清理」
  cache   → 可谨慎清理（可删但提示）
  download/temp/build → 可清理
  unknown → 不可删，只提示
```

### 3.3 智能说明知识库（describeItem）

纯数据数组 `RULES`，每项 `{ test: RegExp|fn, desc, trust: 'known'|'guess', removable: boolean }`：

| 匹配 | 说明（示例） | 档位 |
| --- | --- | --- |
| `/^(windows|system volume information|\$recycle\.bin)$/i` | 系统目录，禁止清理 | known |
| `/program files/i` | 已安装程序目录，需走正规卸载 | known |
| `/node_modules$/i` | 项目依赖，可重装 | known |
| `/(^|[\\/])cache$/i` | 缓存，删除后首次访问变慢 | known |
| `/temp|~|\.tmp$/i` | 临时文件，占用中可能删除失败 | guess |
| `/appdata|wechat files|聊天记录/i` | 应用数据，删除会丢数据 | known |
| `/downloads?|下载/i` | 下载目录，确认后清理 | known |
| `/\.git$|\.svn$/i` | 版本库，含历史不可恢复 | known |

未命中 → `{ desc: '未能识别用途，建议搜索名称或在资源管理器中查看后决定', trust: 'unknown', removable: false }`。

### 3.4 回收站删除（recycleItems）

- 入参 `paths: string[]`，`ack !== true` 直接拒绝。
- 数量 > 10 拒绝；逐项 `classifySafety` 为 hardDeny / appdata / unknown 的拒绝，返回被拒清单。
- 通过校验的路径用 PowerShell `Shell.Application` 的 `NameSpace(10).MoveHere()` 或 `Microsoft.VisualBasic.FileIO.FileSystem::DeleteFile/Directory(..., RecycleOption::SendToRecycleBin)` 移入回收站。
- 返回 `{ moved: [...], rejected: [...], failed: [...] }`，UI 逐条反馈。
- **绝不**在回收站失败时降级为永久删除。

## 四、渲染层（renderer/disk-cleaner）

- `disk-cleaner.html`：无框窗口 + 统一 `.ui-winbar`（品牌点 + 拖拽区 + 最小化/最大化/关闭，`data-win="disk-cleaner"`）+ 三段式布局（磁盘列表 / 主内容 / 详情侧栏）。
- `disk-cleaner.css`：科技风深色主题，与陪伴窗/地牢一致；免责声明横幅常驻顶部；三档可信度色（绿/黄/灰）。
- `disk-cleaner.js`：
  - 复用通用 `bindUiWinbar`（调用 `window.buddyAPI.companionAction(action, { target: 'disk-cleaner' })`）。
  - `buddyAPI.diskCleanerScan(action, payload)` / `buddyAPI.diskCleanerRecycle(paths, ack)`。
  - 状态机：选盘 → 扫描 → 结果（应用 / 大文件夹 Tab）→ 路径浏览器 → 删除确认。
  - 删除确认弹层：路径 + 体积 + 说明 + 免责 + 勾选「我已知晓」+ 二次确认。
  - QA 钩子 `window.__buddyDiskCleaner = { version, drives, scan, state }`。

## 五、版本 / 文档 / 打包

- 版本 3.0.0：`package.json` / `companion.js` APP_VERSION / `disk-cleaner.js` VERSION / 测试断言 / 各文档标题。
- 文档：PRD / DESIGN / QA-REPORT-DISK-CLEANER；README 新增 v3.0.0 条目；COMPANION.md 补商城新应用说明。
- IPC 通道：82 → 84（新增 `disk-cleaner:scan` / `disk-cleaner:recycle`，均为请求通道）。
- 打包：NSIS + ZIP 重打，asar 通道 / 版本 / 新源码校验，真机冒烟。

## 六、风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 用户误删重要文件 | 只读扫描 + 三档说明 + 未识别不可删 + 根目录护栏 + 二次确认 + 仅回收站可恢复 |
| 扫描卡死 UI | 限深/限时/限量 + 异步分批 + 取消按钮 |
| 符号链接循环 / 越界 | 跳过符号链接 + 深度上限 |
| 扫描结果泄露隐私 | 不落盘、不入 AI、零网络请求 |
| 回收站命令失败 | 明确报错、不永久删除兜底 |
