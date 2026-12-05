# WorkBuddy 桌面宠物 — 定制增量系统架构设计与任务分解

| 项目 | 内容 |
| --- | --- |
| 文档 | `docs/ARCHITECTURE-CUSTOMIZE.md` |
| 版本 | v1.2（在 v1.1 已交付能力之上做定制增量） |
| 架构师 | 高见远（software-architect） |
| 上游输入 | `docs/PRD-CUSTOMIZE.md`（C01–C14）、`docs/ARCHITECTURE.md`、`docs/ARCHITECTURE-INCREMENT.md`、当前 `main/ preload/ renderer/ package.json` 实读源码 |
| 目标平台 | Windows 桌面，Electron 20.16.0（Chromium 104），零构建原生 ESM + `buddy://app/*` 协议 |
| 下游 | 工程师按第二部分 T01–T05 实现；QA 按第 6 节验收点回归 |

> **设计基线（不可回退）**：本增量是**纯叠加**。当前实测 `npm test` = **120/120 全绿**（10 个测试文件）。34 个 IPC 通道、`ApiResult<T>`、`AppearanceConfig` 四皮肤白名单、`petNameFor()` 双端映射、`rules.reply()` 全部返回、旧 settings 字段、`doc:*/req:*` 全链路 **保持成立**。新增以「新通道 + 可选字段 + 独立 userRoles 集合」接入，旧调用方零改动。

---

# 第一部分 · 系统设计

## 1. 实现方案总览

### 1.1 四个功能一句话方案

| 目标 | 功能 | 一句话方案 |
| --- | --- | --- |
| G1 | **P2-1 自称一致性收尾** | 把「读 `getState` → `petNameFor()` 解析名字」收敛为 **panel.js 单一事实源**，先 await 状态再切视图，chat.js 退化为只接收名字字符串的纯渲染层，标题/欢迎语/拖放提示同源于一次 `applyPetName()`。 |
| G2 | **界面主题调色** | 以 `panel.css:3-14` 的 10 个 `:root` 变量为骨架，补一组 `--*-rgb` 分量变量把高频硬编码 `rgba()` 变量化，`settings.theme.colors` 持久化 + `theme:changed` 推送动态 `<style>` 即时覆盖；背景图存 `userData/theme/`，经 `buddy://userdata/*` 只读协议引用。 |
| G3 | **上传角色自动抠图** | 渲染进程 `<input type=file>` + Canvas `getImageData()` 做「边缘种子色差 + 亮度/极差判据」泛洪去背（零依赖、全本地），导出透明 PNG dataURL → 主进程写 `userData/user-roles/<uuid>.png`，以 `appearance.skin = "user:<uuid>"` 接入现有换肤链路，失败一律原图兜底。 |
| G4 | **NSIS 安全打包** | 先备份 Electron（含 `.electron-T1P2pqZg/dist` 恢复源），用 `npm install --offline --no-save electron-builder@25.1.8` 从缓存离线装 builder，构建 NSIS；任一环节不可达则以 Python `zipfile` 绿色版兜底；两种产物均随包 `THIRD_PARTY_NOTICES.txt`。 |

### 1.2 总体架构图

```mermaid
graph TB
    subgraph Renderer[渲染进程 sandbox]
        Pet["pet.js 宠物窗<br/>applyImageSkin 识别 user: 前缀"]
        Panel["panel.js 面板路由<br/>★名字单一事实源"]
        Chat["chat.js 聊天<br/>setPetName(name) 纯渲染"]
        Settings["settings.js<br/>主题调色 / 我的角色分区"]
        Theme["theme.js 新增<br/>注入 style + 背景图"]
        Upload["role-upload.js 新增<br/>Canvas 泛洪抠图"]
        UI["ui.js STRINGS + petNameFor"]
    end
    subgraph Bridge[contextBridge 防腐层]
        API["window.buddyAPI 冻结白名单<br/>roleAdd/roleList/roleRemove/themeSet<br/>onThemeChanged"]
    end
    subgraph Main[主进程 Node]
        IPC["ipc.js<br/>校验 / 路由 / emit"]
        Store["store.js<br/>settings.theme + userRoles 归一化"]
        Roles["user-roles.js 新增<br/>PNG 写盘 / 元数据 / 校验"]
        ThemeSvc["theme-service.js 新增<br/>颜色合并 / 背景图落盘"]
        Win["windows.js send 路由<br/>THEME_CHANGED→双窗"]
        Index["index.js 协议<br/>+ buddy://userdata/* 守卫"]
    end
    subgraph Disk[userData 本地]
        S1["settings.json<br/>theme.colors / appearance"]
        S2["user-roles/index.json + &lt;uuid&gt;.png"]
        S3["theme/background.png"]
    end

    Panel --> API
    Chat --> API
    Settings --> API
    Theme --> API
    Upload --> API
    Pet --> API
    API --> IPC
    IPC --> Store
    IPC --> Roles
    IPC --> ThemeSvc
    IPC --> Win
    Roles --> S2
    ThemeSvc --> S3
    Store --> S1
    Win --> Pet
    Win --> Panel
    Index -.只读映射.-> S2
    Index -.只读映射.-> S3
    UI -.petNameFor.-> Panel
    UI -.petNameFor.-> Pet
```

### 1.3 需求覆盖矩阵

| 需求 | 承载文件 | 任务 |
| --- | --- | --- |
| C01 P2-1 自称一致性 | `renderer/panel/panel.js`、`renderer/panel/chat.js`、`test/pet-name.test.js` | T02 |
| C02/C03 主题调色核心与重置 | `renderer/panel/panel.css`、`theme.js`、`settings.js`、`panel.html`、`main/theme-service.js` | T03 |
| C04/C05/C06 上传抠图/应用/降级 | `renderer/panel/role-upload.js`、`main/user-roles.js`、`renderer/pet/pet.js`、`preload/preload.js`、`ipc.js` | T04 |
| C07/C08/C09/C10（P1/P2） | 同上 + 预设卡片 + 背景图 + JSON 导入导出 | T03（C08/C09/C10）、T04（C07） |
| C12/C13/C14 NSIS 与合规 | `package.json`、`scripts/package-zip.py`、`THIRD_PARTY_NOTICES.txt`、`renderer/shared/notices.js`、`README.md` | T05 |
| 零回退 / 120 项全绿 | 全部既有文件 + 10 个测试文件 | T01–T05 每步 |

---

## 2. 关键决策论证与拍板

### 决策 A — 抠图算法选型

**候选对比**

| 方案 | 格式覆盖 | 依赖 | 纯本地 | 5s 可达 | 结论 |
| --- | --- | --- | --- | --- | --- |
| **A1 渲染进程 Canvas `getImageData` + 边缘泛洪** | PNG/JPG/JPEG/WEBP 全覆盖（浏览器原生解码） | **零** | ✅ | ✅（限 1024px + O(N) BFS） | **选定** |
| A2 主进程 Node `zlib` 解 PNG | 仅 PNG，JPG/WEBP 无解码器 | 零 | ✅ | ✅ | 否决：格式不达标（C04 要求四种） |
| A3 `jimp`/`pngjs` | PNG 为主，JPG 需插件 | 新增 npm 包 | ✅ | ✅ | 否决：违反零依赖 + 离线约束，JPG/WEBP 仍有缺口 |
| A4 `sharp` | 全 | 原生模块 | ✅ | ✅ | 否决：需预编译二进制/联网安装，且无抠图算法（仅缩放） |
| A5 Electron `nativeImage` 像素处理 | 解码后可读 PNG/BMP | 零 | ✅ | ✅ | 否决：API 仅缩放/编码/尺寸，无逐像素读取，无法泛洪 |
| A6 云端抠图 API | 全 | 网络 | ❌ | ❌ | 否决：违反隐私红线（裁决 3/4） |

**选定：A1**。理由：Chromium 的 `<img>`/`createImageBitmap` 是唯一内置的全格式解码器；`getImageData()` 直接给 RGBA 数组；泛洪只删「从边缘连通、满足背景判据」的像素，主体内部相似色不会被误删，比全图阈值更稳；全程不落临时文件、不联网、不依赖用户环境。

**算法规约（工程师照此实现）**

1. `createImageBitmap(file)` → 若 `max(w,h) > 1024` 等比降采样到 1024（1024² ≈ 100 万像素，BFS 毫秒级，保证 5s）。
2. `getImageData()` 得 `Uint8ClampedArray` RGBA。
3. **背景基色**：沿四条边每隔 `step = max(1, floor(min(w,h)/64))` 取种子，按「色差 ≤ 24」聚类，取样本数最多簇的均值 `bg`。
4. **背景判据**（沿用暴富喵 Pillow 经验，参数化）：对像素 `p`，
   - `luma = 0.299R + 0.587G + 0.114B`
   - `spread = max(R,G,B) - min(R,G,B)`
   - `isBg(p) = (colorDist(p, bg) ≤ tolerance) && (luma ≥ 175) && (spread ≤ 32)`
   - `tolerance` 默认 40，C07 滑块范围 10–90。
5. **泛洪**：所有边缘 `isBg` 种子入队，4-邻域 BFS，`visited` 去重，命中者 `alpha = 0`；只处理连通域，避免误删主体。
6. **导出**：`putImageData` → `canvas.toDataURL('image/png')` → dataURL 经 `role:add` 交主进程写盘。
7. **失败降级（必达路径）**：解码异常 / 结果 `alpha=0` 占比 > 95% / dataURL 为空 / 超时 → 返回明确中文提示，保留当前角色不变，UI 提供「使用原图不抠图」（`source:'original'`，跳过泛洪直接编码原图）。
8. 复杂背景允许不完美；C07 预览并排 + 容差滑块重跑（重跑仍是纯本地 O(N)）。若 QA 实测 > 800ms，可选把泛洪移入 `Worker`（Chromium 104 原生支持），不改变接口。

**风险与缓解**：纯色/简单背景假设不成立时可能抠不干净 → 预览 + 容差 + 原图兜底三道防线；高 DPI 大图 → 1024 降采样；WebP 在 Chromium 104 支持良好，解码失败统一走兜底。

---

### 决策 B — 自定义角色存储与白名单兼容

**候选对比**

| 方案 | 破坏 SKINS 白名单 | 改动面 | 原型污染/路径穿越风险 | 结论 |
| --- | --- | --- | --- | --- |
| **B1 独立 `userRoles` 集合 + `appearance.skin = "user:<uuid>"` 前缀** | **否**：四套内置常量与校验零改 | 中（store/ipc/petNameFor/applyImageSkin 各加一个前缀分支） | 低：UUID 正则 + 随机文件名 + 白名单协议目录 | **选定** |
| B2 把用户 id 直接加入 `SKINS` 数组 | 是：`SKINS` 被 `Object.freeze`，且测试断言恰好 4 个 | 小但破坏测试 | 中：需放宽白名单校验 | 否决：`integration.test.js`/`pet-name.test.js` 硬性断言 4 套 |
| B3 新增独立 `roleId` 字段与内置 `skin` 并存 | 否 | 大：appearance 双字段、两套优先级、AI 自称来源歧义 | 中 | 否决：状态双源，与决策 C「单一事实源」冲突 |

**选定：B1**。核心约定：

- **内置白名单不动**：`SKINS = ['rich-cat','scientist-cat','steampunk-cat','naiwa-frog']` 保持 `Object.freeze`，四套 APNG 文件不变，`test/integration.test.js` 的素材断言继续全绿。
- **用户角色独立集合**：`userData/user-roles/index.json` = `{ version: 1, roles: UserRole[] }`；图片 `userData/user-roles/<randomUUID>.png`。
- **命名**：`appearance.skin` 取值为内置 id **或** `user:<uuid>`（uuid = `crypto.randomUUID()`，正则 `/^user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`）。**不使用原始文件名**，从根本上阻断路径穿越。
- **全链路改动点**（共 6 处，逐条核对）：
  1. `main/constants.js`：新增 `USER_SKIN_PREFIX`、`USER_SKIN_RE`；`petNameFor()` 增 `skin.startsWith('user:') → DEFAULT_PET_NAME`（Q5 建议，不造名，避免与 C01 自称逻辑打架）。
  2. `renderer/shared/ui.js`：同款 `petNameFor()` 前缀分支（双端映射必须逐字一致，`pet-name.test.js` 断言）。
  3. `main/store.js`：`getSettings()`/`setSettings()` 归一化——`SKINS.includes(skin)` 或（`USER_SKIN_RE.test(skin)` 且 `getUserRoles()` 中存在该 id），否则回落 `DEFAULT_SKIN`；新增 `FILE_KEYS.userRoles` + `getUserRoles()/setUserRoles()`。
  4. `main/ipc.js`：`appearance:set` 与 `settings:set.appearance` 校验放宽到「内置白名单 ∪ 已存在 user id」；新增 `role:add/list/remove` handler。
  5. `renderer/pet/pet.js`：`applyImageSkin()`/`applyAppearance()` 识别 `user:` 前缀 → `<img src="buddy://userdata/user-roles/<uuid>.png">`；`IMAGE_SKINS` 仅用于内置回退判断，不参与 user 分支；`onerror` 仍回退 SVG 壳（不让桌宠消失）。
  6. `main/index.js`：`resolveRendererFile()` 增 `userdata/` 白名单前缀，映射到 `app.getPath('userData')`，沿用现有 `target !== root && !target.startsWith(root+sep) → -403` 守卫；只允许 `.png`/`.jpg`/`.jpeg`/`.webp`。
- **原型污染防护**：所有映射查询用 `Object.prototype.hasOwnProperty.call()`（现有 `petNameFor` 已是此写法）；`user:` id 只做正则 + 集合存在性判断，绝不作为对象键直接写入原型链；`index.json` 读入后逐项校验 `id` 格式。
- **重置**：`role:remove(id)` 若删的是当前 `appearance.skin`，主进程把 skin 回退到删除前的内置皮肤（存 `UserRole.previousSkin`）并 emit `APPEARANCE_CHANGED`，保证「重置为内置形象」语义（C05）。

**风险**：用户删除图片文件后配置残留 → `getSettings()` 归一化时校验 id 存在性，自动回落默认皮肤 + 轻提示。

---

### 决策 C — P2-1 自称一致性最小修复

**根因定位（实读源码）**：当前存在**两份名字状态**——`panel.js:currentPetName` 与 `chat.js:currentPetName`，且**两处各自调 `getState()` 再 `petNameFor()`**。时序为：`panel.js:78 setView()` 同步把标题写成 `chatTitle(currentPetName)`（此时可能仍是初值 Buddy）→ `chat.js:activate()` 的异步 `getState()` 回调只刷新 chat 自己的欢迎语与拖放提示（`chat.js:547-555`），**不回头刷新 panel 标题** → 面板关闭期间错过的 `appearance:changed` 在重开后只能靠两个独立异步回调补救，任一顺序错位即出现「标题旧名 / 欢迎语新名」。

**候选对比**

| 方案 | 状态份数 | 改动量 | 是否引入第三份状态 | 结论 |
| --- | --- | --- | --- | --- |
| **C1 名字解析收敛到 panel.js，chat 只收字符串** | 2（panel 真相源 + chat 渲染副本，chat 不自解析） | 小（panel.js + chat.js + 测试） | 否 | **选定** |
| C2 新增全局 `nameStore` 模块，两处订阅 | 3 | 中（新增模块 + 双端改造 + 新事件） | **是** | 否决：违反约束 |
| C3 chat.js 每次改名字反向 emit 给 panel | 2 但双向耦合 | 中 | 否 | 否决：循环依赖、竞态更难控 |
| C4 标题改成静态不显示名字 | 0 | 小 | 否 | 否决：产品要求标题跟随形象 |

**选定：C1**。修法三步（最小且正确）：

1. **panel.js 单一事实源 + 显式时序**：引入 `let nameReady = unwrap(buddyAPI.getState()).then(r => applyPetName(r.data?.settings?.appearance))`；启动流程改为 `await nameReady` **之后**再执行 `setView(params.get('view') || 'chat')`。`setView()` 切到 chat 时无条件调用 `views.chat.setPetName(currentPetName)`（在 `activate()` 之后），保证标题与欢迎语取同一个值。
2. **chat.js 退化为纯渲染**：保留 `currentPetName` 变量与 `chatWelcome(currentPetName)`/`chatDropHint(currentPetName)` 调用（维持 `pet-name.test.js` 的模式断言），但**删除 `activate()` 中 `getState().then(... setPetName(petNameFor(...)))` 的名字解析**（保留 modeTag/searchTag/docTakePending 逻辑）；移除 `petNameFor` import。`setPetName(name)` 只接收字符串，做合法性收敛后原地改写 `welcomeRow`/`dropHint`，不新增气泡。
3. **广播与启动同源**：`onAppearanceChanged` 仍走 `applyPetName()`（panel.js 同时刷标题 + 调 chat.setPetName）；关闭面板期间错过的广播由重开时 `await getState()` 补齐——因为读的是主进程持久化状态，名字一定是最新值。

**不变量**：标题「和 X 聊天」、欢迎语「嗨！我是 X」、拖放提示「交给 X」三者恒等；3D/未知/`user:` 前缀均回退 Buddy 且三者一致；不新增欢迎气泡、会话连续；不新增第三份名字状态。**测试强化**：`pet-name.test.js` 增加「面板关闭→换肤→重开」的模拟用例（延迟 getState + 断言标题与欢迎语同名）。

---

### 决策 D — NSIS 安全打包路径

**现状（实读）**：`package.json` 已含 `build.win.target = "nsis"`、`devDependencies.electron-builder = ^25.1.8`；但 `node_modules` 未装 builder 顶层目录；系统无 NSIS；`node_modules/electron/dist` 与 `node_modules/.electron-T1P2pqZg/dist` **两份完整 Electron 20.16.0 运行时并存**（后者是安装中断残留，恰好可作恢复源）；npm 缓存有 builder 25.1.8 / 26.18.0 tarball；此前联网安装曾清空 Electron 目录。

**候选对比**

| 路径 | 环境破坏风险 | 可离线 | 产物形态 | 结论 |
| --- | --- | --- | --- | --- |
| **D1 备份 + 缓存离线装 builder + NSIS** | 低（有备份/回滚） | builder 可离线；NSIS 资源可能需一次性下载 | Setup.exe | **主路径** |
| D2 直接 `npm install electron-builder`（联网） | **高**（历史事故） | ❌ | Setup.exe | 否决 |
| D3 只做绿色版 ZIP | 极低 | ✅ | zip | **兜底** |

**选定：D1 主路径 + D3 兜底**。具体命令思路与风险控制（工程师严格按序执行）：

```bash
# 0) 前置：确认基线全绿 + 双份 Electron 运行时完好
npm test                                   # 必须 120/120（或本增量后的新基线）
ls node_modules/electron/dist/electron.exe
ls node_modules/.electron-T1P2pqZg/dist/electron.exe   # 恢复源

# 1) 备份（任何 npm 操作之前）
cp -r node_modules/electron node_modules/electron.bak-before-dist
# 若 electron/dist 已损坏：cp -r node_modules/.electron-T1P2pqZg/dist node_modules/electron/dist

# 2) 离线安装 builder（--offline 强制只用缓存，绝不联网；--no-save 不改 package.json）
npm cache ls electron-builder | head        # 确认 25.1.8 tarball 在缓存
npm install --offline --no-save electron-builder@25.1.8

# 3) NSIS 资源：electron-builder 25.x 自带 NSIS 工具链（下载到 ~/.cache/electron-builder），
#    不依赖系统 NSIS。先查缓存；缺失才允许一次受限下载，且前两步备份已完成。
ls ~/.cache/electron-builder/nsis 2>/dev/null || echo "NSIS 缓存缺失 → 下载或转 D3"

# 4) 构建
npx electron-builder --win nsis --x64        # 产物 dist/WorkBuddy Desktop Pet Setup.exe

# 5) 回滚判定：任何失败且 electron/dist 异常 → 恢复备份，然后走 D3
cp -r node_modules/electron.bak-before-dist/dist node_modules/electron/dist
```

**D3 绿色版 ZIP 兜底**：`scripts/package-zip.py`（Python 标准库 `zipfile`，零新增依赖）组装 `win-unpacked/` 结构：Electron dist 全量（改名 `WorkBuddy Desktop Pet.exe`）+ `resources/app/`（仅 `main/ preload/ renderer/ package.json` + `THIRD_PARTY_NOTICES.txt`，**排除 `test/ docs/ node_modules/`**）+ 生产依赖 `three/build/three.module.js`、`three/examples/jsm/`（供协议别名）。产物 `dist/WorkBuddy Desktop Pet-win32-x64.zip`。

| 项 | 预期 |
| --- | --- |
| NSIS Setup.exe 体积 | ≈ 60–90 MB（Electron 运行时压缩后） |
| ZIP 体积 | ≈ 60–70 MB（压缩），≈ 150 MB 解压后 |
| 应用代码增量 | three 1.2 MB + 四套 APNG（各 >30 KB）+ 新模块 < 50 KB |
| 首屏启动 | 不变（2D 路径不加载新模块；主题/角色懒加载） |

**署名随包清单（C14 硬门槛）**：`THIRD_PARTY_NOTICES.txt`（奶蛙 `yugh6/Naiwa` / **PolyForm Noncommercial 1.0.0** / 仅限个人非商业 / 不得冒充原创或商用；自研代码 MIT；Three.js MIT；Electron MIT）、`renderer/pet/skins/naiwa-frog/NOTICE.md` 原样保留；`package.json build.files` 显式 include 这两个文件；应用内设置面板新增「关于/署名许可」入口（读 `renderer/shared/notices.js` 常量，避免运行时文件协议限制）。**安装过程无需 Node/Python/开发环境**。

---

## 3. 文件清单（相对项目根目录）

图例：**【新】** 新增 · **【改】** 修改 · **【不变】** 明确不动

### 3.1 主进程

| 路径 | 状态 | 变更点 |
| --- | --- | --- |
| `main/constants.js` | 【改】 | `IPC` +5 键（`ROLE_ADD/ROLE_LIST/ROLE_REMOVE/THEME_SET/THEME_CHANGED`）；`ERROR_CODES` +4（`E_ROLE_INVALID`、`E_ROLE_NOT_FOUND`、`E_FILE_TOO_LARGE`、`E_IMAGE_DECODE`）；新增 `USER_SKIN_PREFIX`、`USER_SKIN_RE`、`THEME_DEFAULT_COLORS`、`MAX_UPLOAD_BYTES=10*1024*1024`、`MAX_IMAGE_EDGE=1024`、`ROLE_DIR='user-roles'`；`petNameFor()` 增 `user:` 分支 |
| `main/store.js` | 【改】 | `FILE_KEYS` +`userRoles`；`createDefaultSettings()` 增 `theme:{colors, background, preset}`；`getSettings()`/`setSettings()` 白名单合并 `theme` + skin 归一化支持 user 前缀；新增 `getUserRoles()/setUserRoles()` |
| `main/ipc.js` | 【改】 | 新 4 请求 handler；`appearance:set`/`settings:set.appearance` 校验放宽；`theme:set` 写配置 + emit `THEME_CHANGED`；`emit` 路由新推送通道；`handleChat` 零改动 |
| `main/windows.js` | 【改】 | `send()` 路由增 `THEME_CHANGED` → **双窗**（宠物窗与面板窗均刷新主题） |
| `main/index.js` | 【改】 | `resolveRendererFile()` 增 `userdata/` 前缀白名单 + 扩展名白名单 + 路径穿越守卫；`registerAll()` 注入 `userRoles` / `themeSvc` 依赖 |
| `main/user-roles.js` | 【新】 | `add(dataUrl, opts)`（base64 解码、大小/格式校验、UUID 写盘、元数据）、`list()`、`remove(id)`、`has(id)`、`resolveDir()`；纯 Node + Electron app path，可注入目录做单测 |
| `main/theme-service.js` | 【新】 | `mergeColors(patch)`（只接受已知键 + `#RGB/#RRGGBB` 校验）、`writeBackground(dataUrl)`、`clearBackground()`、`readTheme()`；颜色/背景图分离存储 |
| `main/ai.js`/`rules.js`/`nlp.js`/`files.js`/`todo.js`/`notify.js`/`tray.js`/`documents.js`/`search.js` | 【不变】 | — |

### 3.2 预加载 / 渲染进程

| 路径 | 状态 | 变更点 |
| --- | --- | --- |
| `preload/preload.js` | 【改】 | 内联 IPC 表 +5 键；白名单方法 +`roleAdd(role)`/`roleList()`/`roleRemove(id)`/`themeSet(patch)`/`onThemeChanged(cb)`；每个 IPC 键仍被 `invoke/on` 使用 |
| `renderer/shared/ui.js` | 【改】 | `STRINGS` 追加主题/角色/关于文案（旧键不改不删）；`petNameFor()` 增 `user:` 分支；新增 `rgbOf(hex)` 工具 |
| `renderer/panel/panel.css` | 【改】 | `:root` 增 `--*-rgb` 分量 + `--panel-glow`/`--header-bg`/`--bg-image`；把高频 `rgba(124,140,255,x)` 等改为 `rgba(var(--primary-rgb),x)`；新增主题调色/我的角色分区样式与 `.about-notice` |
| `renderer/panel/theme.js` | 【新】 | `applyTheme(colors, background)`：动态 `<style id="buddy-theme">` 覆盖 `:root`；背景图 `url(buddy://userdata/theme/background.png?rev=N)` + 半透明遮罩；`clearBackground()` |
| `renderer/panel/role-upload.js` | 【新】 | 文件选择 → `createImageBitmap` → 缩放 → `getImageData` → 泛洪 → `toDataURL`；原图/去背并排预览、容差滑块（C07）、「使用原图不抠图」兜底、`roleAdd` 提交 |
| `renderer/panel/settings.js` | 【改】 | 新增「主题调色」（预设卡片 + 取色器 + 恢复默认 + 背景图上传/清除 + 导入导出 P2）与「我的角色」（上传/预览/应用/重置）两个分区的事件绑定；`onThemeChanged` 同步预览；新增「关于/署名许可」入口 |
| `renderer/panel/panel.html` | 【改】 | 设置视图新增两个 `<section>` + 两个 tab；**不得新增 `data-skin` 卡片**（`pet-name.test.js` 断言恰好 4 张）；「关于」按钮 |
| `renderer/panel/panel.js` | 【改】 | ★决策 C：单一事实源改造（`nameReady` + `await` 时序 + setView 后强制 setPetName） |
| `renderer/panel/chat.js` | 【改】 | ★决策 C：移除名字解析，仅保留 `setPetName(name)` 纯渲染；modeTag/searchTag/getState 其余逻辑不变 |
| `renderer/pet/pet.js` | 【改】 | `applyImageSkin` 支持 `user:` 前缀（`buddy://userdata/...`）；`onThemeChanged` 可选用（角色本体不受主题影响，仅容器） |
| `renderer/pet/pet.css` | 【不变】 | 角色立绘配色不参与主题调色（裁决 1） |
| `renderer/shared/notices.js` | 【新】 | 导出 `THIRD_PARTY_NOTICES` 常量（奶蛙 PolyForm NC、MIT、Three.js、Electron），供「关于」渲染 |

### 3.3 配置 / 测试 / 分发 / 文档

| 路径 | 状态 | 变更点 |
| --- | --- | --- |
| `package.json` | 【改】 | `build.files` 显式 include `THIRD_PARTY_NOTICES.txt`；`build.win.target=['nsis']`、`productName` 不变；scripts +`"dist:zip"`；`devDependencies` 保持 `electron-builder@^25.1.8`（离线装 25.1.8） |
| `scripts/package-zip.py` | 【新】 | Python 标准库绿色版打包（排除 test/docs/node_modules 源码） |
| `THIRD_PARTY_NOTICES.txt` | 【新】 | 根目录署名许可（随包） |
| `README.md` | 【改】 | 下载安装说明、绿色版兜底用法、署名与隐私声明、开源许可 |
| `test/user-roles.test.js` | 【新】 | UUID 校验、路径穿越拦截、大小/格式校验、索引 CRUD、重置回退 |
| `test/theme.test.js` | 【新】 | 颜色白名单合并、非法值回落、背景图写/清、user: 前缀不影响主题 |
| `test/pet-name.test.js` | 【改】 | 增加 panel 单一事实源断言 + 「关闭面板换肤重开」时序用例；**保持原有 4 皮肤映射断言不变** |
| `test/integration.test.js` | 【改·最小】 | 推送排除数组 +`THEME_CHANGED`；白名单方法数组 +5 个新方法名；**断言逻辑不变** |
| `test/preload-channels.test.js` | 【不变】 | 动态比对常量表；三处同步后自动通过 |
| `test/nlp/rules/files/store/search/documents/naiwa-frog.test.js` | 【不变】 | 原样全绿（`store.test.js` 可补 theme 缺省断言，可选） |
| `docs/customize-class-diagram.mermaid`、`docs/customize-sequence-diagram.mermaid` | 【新】 | 本文档图表副产物（不覆盖历史图） |

---

## 4. 数据结构与接口

### 4.1 新增/扩展类型（TS 风格，实现用 JSDoc 等价表达）

```ts
type SkinId = 'rich-cat' | 'scientist-cat' | 'steampunk-cat' | 'naiwa-frog';
type UserSkin = `user:${string}`;                 // uuid，正则 USER_SKIN_RE
type EffectiveSkin = SkinId | UserSkin;

// —— 主题颜色（只含界面容器，不含角色立绘）——
interface ThemeColors {
  bg: string;            // #RRGGBB
  bgSoft: string;
  card: string;          // 可为 #RRGGBBAA
  line: string;
  primary: string;
  primaryDeep: string;
  accent: string;
  ink: string;
  muted: string;
  danger: string;
}
interface ThemeConfig {
  preset: 'deep-space' | 'warm-sun' | 'forest' | 'sakura' | 'custom';
  colors: ThemeColors;   // 缺省补齐 DEFAULT_THEME_COLORS
  background: { enabled: boolean; revision: number }; // 图片本体独立存文件
}

// —— 自定义角色 ——
interface UserRole {
  id: string;            // crypto.randomUUID()，同时是 <id>.png 文件名
  name: string;          // 展示名，不参与自称；默认 '我的角色'
  createdAt: number;     // Unix ms
  bytes: number;         // 字节数
  source: 'cutout' | 'original';  // 自动抠图 / 原图兜底
  previousSkin: SkinId;  // 应用前的内置皮肤，用于「重置为内置形象」
}

interface UserRoleIndex { version: 1; roles: UserRole[]; }

// —— Settings 扩展（旧字段原样保留）——
interface Settings {
  ai: AIConfig; indexDirs: string[]; general: GeneralConfig;
  appearance: { type: '2d'|'3d'; skin: EffectiveSkin; model: string };
  search: SearchConfig;
  theme: ThemeConfig;    // 新增，旧配置缺字段自动补默认
}

// —— 新增 IPC 入参 ——
interface RoleAddPayload { dataUrl: string; name?: string; source: 'cutout'|'original'; previousSkin: SkinId; }
interface ThemeSetPayload {
  colors?: Partial<ThemeColors>;
  background?: { dataUrl: string } | null;   // null = 清除
  preset?: ThemeConfig['preset'];
}
interface ThemeChangedPayload { colors: ThemeColors; preset: string; hasBackground: boolean; revision: number; }
```

**JSON Schema 要点**：`theme.colors` 每个值必须匹配 `^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$`，否则回落默认；`UserRole.id` 必须匹配 UUID 正则；`index.json` 顶层 `version === 1`。

### 4.2 IPC 通道清单（34 旧 + 4 请求 + 1 推送）

| 通道 | 方向 | 参数 | 返回 data | 说明 |
| --- | --- | --- | --- | --- |
| 原 34 通道 | — | — | — | **全部不变**（见 `main/constants.js`） |
| `role:add` | 渲染→主 | `RoleAddPayload` | `UserRole` | 校验 dataURL（≤10MB、格式白名单）→ 写 `<uuid>.png` + index；不联网 |
| `role:list` | 渲染→主 | — | `UserRole[]` | 列出本地角色元数据 |
| `role:remove` | 渲染→主 | `{id:string}` | `void` | 删图片 + 元数据；若为当前 skin 则回退 `previousSkin` 并 emit `APPEARANCE_CHANGED` |
| `theme:set` | 渲染→主 | `ThemeSetPayload` | `ThemeChangedPayload` | 合并颜色/写或清背景图 → emit `THEME_CHANGED` |
| `theme:changed` | 主→双窗 | `ThemeChangedPayload` | — | 宠物窗与面板窗即时应用主题 |

**不新增通道的部分**：主题颜色/背景图状态通过 `settings:get`（`settings.theme`）读回并补齐默认；应用角色复用 `appearance:set`（校验放宽到 user 前缀）；仪式化的「重置」复用 `role:remove` + `appearance:set`。

**参数校验约定**：`role:add` 的 dataURL 必须 `^data:image/(png|jpeg|webp);base64,`，解码后 ≤ `MAX_UPLOAD_BYTES`；非法一律 `E_ROLE_INVALID`，超限 `E_FILE_TOO_LARGE`，解码失败 `E_IMAGE_DECODE`，id 不存在 `E_ROLE_NOT_FOUND`。全部经既有 `wrap()` 返回 `ApiResult`。

### 4.3 `contextBridge` 新增白名单方法

```ts
interface BuddyAPI {
  // …旧方法全部保留…
  roleAdd(role: RoleAddPayload): Promise<ApiResult<UserRole>>;
  roleList(): Promise<ApiResult<UserRole[]>>;
  roleRemove(id: string): Promise<ApiResult<void>>;
  themeSet(patch: ThemeSetPayload): Promise<ApiResult<ThemeChangedPayload>>;
  onThemeChanged(cb: (p: ThemeChangedPayload) => void): () => void;
}
```

### 4.4 类图

```mermaid
classDiagram
    class Settings {
      +ai: AIConfig
      +indexDirs: string[]
      +general: GeneralConfig
      +appearance: AppearanceConfig
      +search: SearchConfig
      +theme: ThemeConfig
    }
    class AppearanceConfig {
      +type: string
      +skin: EffectiveSkin
      +model: string
    }
    class ThemeConfig {
      +preset: string
      +colors: ThemeColors
      +background: object
    }
    class ThemeColors {
      +bg: string
      +bgSoft: string
      +card: string
      +line: string
      +primary: string
      +primaryDeep: string
      +accent: string
      +ink: string
      +muted: string
      +danger: string
    }
    class UserRole {
      +id: string
      +name: string
      +createdAt: number
      +bytes: number
      +source: string
      +previousSkin: string
    }
    class UserRoleIndex {
      +version: number
      +roles: UserRole[]
    }
    class ThemeChangedPayload {
      +colors: ThemeColors
      +preset: string
      +hasBackground: boolean
      +revision: number
    }
    class Store {
      -userDataDir: string
      +getSettings()
      +setSettings(patch)
      +maskSettings()
      +getUserRoles()
      +setUserRoles(index)
    }
    class UserRolesService {
      +add(dataUrl, opts): UserRole
      +list(): UserRole[]
      +remove(id): void
      +has(id): boolean
      -resolvePath(id): string
      -validate(dataUrl): Buffer
    }
    class ThemeService {
      +mergeColors(patch): ThemeColors
      +writeBackground(dataUrl): number
      +clearBackground(): void
      +readTheme(): ThemeChangedPayload
    }
    class IPCController {
      +registerAll(deps)
      +handleChat(text, deps)
      +emit(channel, payload)
      -validSkin(skin, store): boolean
    }
    class WindowManager {
      +send(channel, payload)
      +sendToPet(channel, payload)
      +sendToPanel(channel, payload)
    }
    class PanelView {
      -currentPetName: string
      -nameReady: Promise
      +applyPetName(appearance)
      +setView(view)
    }
    class ChatView {
      -currentPetName: string
      +activate()
      +setPetName(name)
    }
    class ThemeView {
      +applyTheme(colors, background)
      +clearBackground()
    }
    class RoleUploadView {
      +pickAndCutout(file, tolerance): dataUrl
      +preview(original, cutout)
      +submit(role)
    }

    Settings *-- AppearanceConfig
    Settings *-- ThemeConfig
    ThemeConfig *-- ThemeColors
    UserRoleIndex *-- UserRole
    IPCController ..> Store
    IPCController ..> UserRolesService
    IPCController ..> ThemeService
    IPCController ..> WindowManager
    UserRolesService ..> Store
    ThemeService ..> Store
    PanelView ..> ChatView : setPetName(name)
    PanelView ..> IPCController : getState()
    ThemeView ..> IPCController : themeSet()
    RoleUploadView ..> IPCController : roleAdd()
```

---

## 5. 程序调用流程（时序图）

### 5.1 上传角色 + 自动抠图（含失败兜底）

```mermaid
sequenceDiagram
    participant U as 用户
    participant RV as role-upload.js
    participant C as Canvas 2D
    participant API as buddyAPI
    participant IPC as main/ipc.js
    participant R as user-roles.js
    participant D as userData/user-roles
    participant WM as windows.js
    participant Pet as pet.js

    U->>RV: 选择图片(input file)
    RV->>RV: 校验 ≤10MB / 扩展名 PNG/JPG/JPEG/WEBP
    alt 格式/大小非法
        RV-->>U: 中文提示 + 保留当前角色
    else 合法
        RV->>C: createImageBitmap → 降采样 ≤1024 → getImageData
        C-->>RV: RGBA 像素
        RV->>RV: 边缘种子聚类 bg → BFS 泛洪(判据+tolerance) → alpha=0
        RV->>C: putImageData → toDataURL('image/png')
        C-->>RV: cutoutDataUrl
        RV-->>U: 原图/去背并排预览 + 容差滑块
        opt 用户点「使用原图不抠图」
            RV->>RV: 直接编码原图(source='original')
        end
        U->>RV: 点「应用为桌宠角色」
        RV->>API: roleAdd({dataUrl, source, previousSkin})
        API->>IPC: invoke('role:add', payload)
        IPC->>IPC: 校验 dataURL/大小/格式 → 解码 Buffer
        IPC->>R: add(buffer, opts)
        R->>R: id=randomUUID()，文件名 <id>.png
        R->>D: 写 PNG + 更新 index.json
        R-->>IPC: UserRole
        IPC-->>RV: ApiResult~UserRole~
        RV->>API: setAppearance({type:'2d', skin:'user:<id>', model:''})
        API->>IPC: appearance:set（前缀校验放宽）
        IPC->>IPC: store.setSettings({appearance}) 落盘
        IPC->>WM: emit('appearance:changed', appearance)
        WM->>Pet: sendToPet → applyImageSkin → img src=buddy://userdata/...
        WM->>RV: sendToPanel → 高亮「自定义角色 ✓」
        Note over Pet: onerror 仍回退 SVG 壳，桌宠不消失
    end
```

### 5.2 主题切换（颜色 / 背景图 / 重置）

```mermaid
sequenceDiagram
    participant U as 用户
    participant S as settings.js
    participant API as buddyAPI
    participant IPC as main/ipc.js
    participant T as theme-service.js
    participant St as store.js
    participant WM as windows.js
    participant Th as theme.js (双窗)
    participant CSS as DOM :root

    U->>S: 拖动取色器 / 点预设 / 上传背景图 / 恢复默认
    S->>API: themeSet({colors?, background?, preset?})
    API->>IPC: invoke('theme:set', patch)
    IPC->>IPC: 校验字段白名单 + 颜色格式 / dataURL 大小
    alt patch.colors
        IPC->>T: mergeColors(patch.colors)
        T-->>IPC: ThemeColors(非法值已回落默认)
        IPC->>St: setSettings({theme:{colors,preset}})
    end
    alt patch.background = {dataUrl}
        IPC->>T: writeBackground(dataUrl) → revision++
        T->>T: 写 userData/theme/background.png
    else patch.background = null
        IPC->>T: clearBackground() → revision++
        T->>T: 删除 background.png
    end
    IPC->>WM: emit('theme:changed', payload)
    WM->>Th: sendToPet + sendToPanel
    Th->>CSS: <style id="buddy-theme"> 覆盖 :root 变量(--* 与 --*-rgb)
    Th->>CSS: background-image: url(buddy://userdata/theme/background.png?rev=N) + 遮罩
    Note over CSS: 面板/聊天/按钮/卡片即时变色，角色立绘不受影响
    IPC-->>S: ApiResult~ThemeChangedPayload~
    S->>S: 同步预设卡片高亮 / 色块显示
```

### 5.3 P2-1 修复后的名字解析流程

```mermaid
sequenceDiagram
    participant Boot as panel.js 启动
    participant API as buddyAPI
    participant IPC as main/ipc.js
    participant St as store.js
    participant P as panel.js
    participant C as chat.js
    participant Set as settings.js

    Note over P: 关闭面板期间换肤：appearance:changed 广播被错过
    Set->>IPC: setAppearance({skin:'rich-cat'}) → 持久化
    Boot->>API: getState()
    API->>IPC: app:getState
    IPC->>St: getSettings() → appearance(暴富喵)
    St-->>IPC: appearance
    IPC-->>Boot: {settings:{appearance}}
    Boot->>P: nameReady.then → applyPetName(appearance)
    P->>P: currentPetName = petNameFor(appearance) = '暴富喵'
    P->>C: setPetName('暴富喵') → 改写 welcomeRow + dropHint(不新增气泡)
    Boot->>P: await nameReady 完成后 setView('chat')
    P->>P: 标题 = chatTitle(currentPetName) = '和 暴富喵 聊天'
    P->>C: activate() → 模式标签 / 取暂存文件（不再解析名字）
    Note over P,C: 标题/欢迎语/拖放提示同源于一次 applyPetName，恒等
    Set->>P: onAppearanceChanged(新 appearance) → applyPetName → 三者同步刷新
```

### 5.4 打包流程（安全主路径 + ZIP 兜底）

```mermaid
sequenceDiagram
    participant Eng as 工程师
    participant FS as node_modules
    participant Cache as npm 缓存
    participant B as electron-builder
    participant Dir as dist/
    participant Py as scripts/package-zip.py

    Eng->>FS: npm test 确认基线全绿
    Eng->>FS: 备份 electron/dist + 确认 .electron-T1P2pqZg/dist 恢复源
    Eng->>Cache: npm install --offline --no-save electron-builder@25.1.8
    alt 缓存安装成功 且 NSIS 工具链可用
        Eng->>B: npx electron-builder --win nsis --x64
        B->>Dir: WorkBuddy Desktop Pet Setup.exe + THIRD_PARTY_NOTICES.txt
        Eng->>Dir: 全新目录安装→启动→核心功能冒烟
    else 任一环节失败 / electron 目录损坏
        Eng->>FS: 从备份或 .electron-T1P2pqZg/dist 恢复 electron
        Eng->>Py: python scripts/package-zip.py
        Py->>Dir: WorkBuddy Desktop Pet-win32-x64.zip(+NOTICES)
        Eng->>Dir: 解压→electron.exe 启动→功能冒烟
    end
    Note over Dir: 两种产物均含署名许可，均无需 Node/Python 即可运行
```

---

## 6. 待明确事项与假设

| # | 事项 | 本设计采用值 / 依据 |
| --- | --- | --- |
| 1 | 「自定义图片」边界 | 按 PRD 裁决 2：仅指面板/聊天**背景图**；角色图片归上传角色功能（Q1） |
| 2 | 主题是否含角色本体 | 否，只改界面容器 CSS 变量；`pet.css` 不动（Q2 / 裁决 1） |
| 3 | 抠图技术路线 | Canvas `getImageData` + 边缘泛洪，零依赖全本地（Q3 / 决策 A） |
| 4 | 上传限制 | PNG/JPG/JPEG/WEBP，≤10MB，最长边降采样 1024（Q4） |
| 5 | 自定义角色自称 | 统一回退 **Buddy**，不造名，避免与 C01 逻辑冲突（Q5） |
| 6 | 预设主题套数 | 4 套：深空蓝（默认）/ 暖阳橙 / 森林绿 / 樱花粉（Q6） |
| 7 | ZIP 触发条件 | NSIS 构建不可达/失败自动切换，两种产物均署名（Q7 / 决策 D） |
| 8 | 品牌名 | `productName = "WorkBuddy Desktop Pet"`，安装包名含该名（Q8） |
| 9 | 配置存储 | 沿用 `userData` + `settings.json` 新字段，旧配置缺字段补默认（Q9） |
| 10 | 合规强度 | 奶蛙 PolyForm NC 1.0.0 非商用声明在包内与「关于」页双处可见（Q10 / C14） |
| 11 | 硬编码色值覆盖度 | panel.css 约 120 处硬编码色值：优先把高频 `rgba(--primary/accent/danger)` 分量化，非主色的装饰色（如 swatch、成功/警告绿）保持原样；验收只要求「面板头部/标签/气泡/按钮/待办/文件卡片」随主题变化 |
| 12 | 背景图可读性与体积 | 叠加 `rgba(0,0,0,0.35)` 遮罩保证文字可读；背景图无硬上限但建议 ≤5MB，超限给提示 |
| 13 | NSIS 工具链缓存 | electron-builder 25.x 用自带 NSIS（缓存在 `~/.cache/electron-builder`），**不依赖系统 NSIS**；缓存缺失时才受限下载一次，失败即转 ZIP |

---

# 第二部分 · 任务分解

## 7. 依赖包清单

**生产依赖（`dependencies`）**：完全不变 —— `electron@20.16.0`、`three@0.160.1`。新增功能全部用运行时内置能力：Canvas `getImageData`（Chromium 104）、Node `fs/crypto/path`、Python 标准库 `zipfile`。

**开发依赖（`devDependencies`）**：`electron-builder@^25.1.8` 保持现状；离线安装时锁定 **25.1.8**（npm 缓存已确认有 tarball），**不新增任何包**。测试仍用 `node:test` + `node:assert/strict`，零新增测试依赖。

**`scripts`**：保留 `start`/`test`/`dist`，新增 `"dist:zip": "python scripts/package-zip.py"`。

> **为何零新增图像库**：PRD 裁决 4 要求「纯本地、无用户侧环境依赖」；Canvas 是唯一内置的全格式像素读取通道，任何 npm 图像库都破坏离线/零依赖约束。

---

## 8. 有序任务列表（T01–T05）

> 粒度为「一组相关文件」。T01 为共享契约基础先行；T02/T03/T04 在 T01 后可并行；T05 收口打包与合规、须等功能完成。**每个任务结束时 `npm test` 必须全绿。**

### T01 — 共享契约与基础设施 【P0｜依赖：无】

**涉及文件**：`main/constants.js`、`main/store.js`、`main/ipc.js`（新通道骨架 + appearance 校验放宽）、`main/index.js`（userdata 协议映射）、`main/windows.js`（THEME_CHANGED 路由）、`preload/preload.js`、`test/integration.test.js`、`test/preload-channels.test.js`（校验自动通过）

**要点**：
- `constants.js`：+5 IPC 键、+4 错误码、+`USER_SKIN_PREFIX/USER_SKIN_RE/THEME_DEFAULT_COLORS/MAX_UPLOAD_BYTES/MAX_IMAGE_EDGE/ROLE_DIR`；`petNameFor()` 增 `user:` 分支；**旧常量值一个不改**。
- `store.js`：`FILE_KEYS.userRoles`、`theme` 默认配置与白名单合并、skin 归一化支持 user 前缀（校验 id 存在性需注入 userRoles 读取，惰性 require 避免循环依赖）、`getUserRoles/setUserRoles`。
- `preload.js`：内联 IPC 表 +5 键；+5 白名单方法；保证每个键被 `invoke/on` 使用（`preload-channels.test.js` 强制一致）。
- `integration.test.js`：推送排除数组 +`THEME_CHANGED`、白名单方法数组 +5 名，**断言逻辑不变**。
- `index.js`：`resolveRendererFile()` 增 `userdata/` 前缀 → `app.getPath('userData')` 映射，扩展名白名单 `.png/.jpg/.jpeg/.webp`，沿用 `startsWith(root+sep)` 穿越守卫。
- `windows.js`：`send()` 中 `THEME_CHANGED` → `sendToPet` + `sendToPanel`。

**验收**：`npm test` 原 120 项全绿；`window.buddyAPI` 新增 5 方法存在且冻结；`buddy://userdata/...` 穿越请求返回 -403；旧配置文件加载后自动补 `theme` 默认。

---

### T02 — P2-1 自称一致性修复 【P0｜依赖：T01】

**涉及文件**：`renderer/panel/panel.js`、`renderer/panel/chat.js`、`renderer/shared/ui.js`、`test/pet-name.test.js`

**要点**：
- 按决策 C 改造 panel.js（`nameReady` + `await` + setView 后强制 `setPetName`）与 chat.js（移除名字解析，保留纯渲染 `setPetName`）。
- `ui.js`：`petNameFor()` 增 `user:` → Buddy 分支（与 main 端逐字一致）。
- `pet-name.test.js`：新增「关闭面板→换肤→重开」时序用例（延迟 getState，断言标题/欢迎语/拖放提示同名）；保留原 4 皮肤映射断言。

**验收**：C01 四条验收点全满足；四套皮肤 + 3D + `user:` 前缀逐一验证无旧名残留、无写死 Buddy；不新增欢迎气泡；`pet-name.test.js` 与全量 120+ 全绿。

---

### T03 — 主题调色与背景图 【P0｜依赖：T01】

**涉及文件**：`renderer/panel/panel.css`、`renderer/panel/theme.js`（新）、`renderer/panel/panel.html`、`renderer/panel/settings.js`、`main/theme-service.js`（新）、`test/theme.test.js`（新）、`renderer/shared/ui.js`（文案）

**要点**：
- `:root` 增 `--*-rgb` 分量与派生变量；把高频 `rgba(124,140,255,x)` 等改为 `rgba(var(--primary-rgb),x)`；新增主题分区与「关于」入口样式。
- `theme.js`：动态 `<style id="buddy-theme">` 覆盖变量 + 背景图 cache-bust + 遮罩；`clearBackground()`。
- `theme-service.js`：颜色白名单合并（`#RGB/#RRGGBB/#RRGGBBAA`）、背景图写/清、`readTheme()`。
- `settings.js`：预设卡片（≥4）+ 取色器即时预览 + 恢复默认 + 背景图上传/清除 + 「关于」弹层 + 导入导出（P2，非法值回落默认）。
- `panel.html`：新增分区 DOM；**不得新增 `data-skin` 卡片**。

**验收**：C02/C03 全满足（即时预览、覆盖面板头部/标签/气泡/按钮/待办/文件卡片、重启保留、不碰角色、缺字段补默认、一键恢复默认）；背景图即时生效/可清除/不遮挡文字；`theme.test.js` 全绿；全量回归无回退。

---

### T04 — 上传角色自动抠图与应用 【P0｜依赖：T01】

**涉及文件**：`renderer/panel/role-upload.js`（新）、`main/user-roles.js`（新）、`renderer/panel/panel.html`、`renderer/panel/settings.js`、`renderer/pet/pet.js`、`renderer/shared/ui.js`、`preload/preload.js`（T01 已加通道，本任务接线）、`test/user-roles.test.js`（新）

**要点**：
- 按决策 A 实现 Canvas 泛洪（降采样 1024、边缘种子聚类、判据参数化、BFS 连通域）；C07 并排预览 + 容差滑块 + 「使用原图不抠图」。
- 按决策 B 实现 `user-roles.js`（UUID 随机文件名、dataURL 校验、index CRUD、`previousSkin` 重置回退）；`pet.js` 的 `applyImageSkin` 支持 `user:` 前缀与 onerror 回退。
- 安全：不联网断言、无临时明文文件、路径穿越/原型污染防护。

**验收**：C04/C05/C06（+C07）全满足——四种格式 ≤10MB、纯色背景去背透明 PNG、≤5s、不联网、失败保留当前角色 + 原图兜底、应用后透明窗/置顶/拖拽/贴边/点击入口可用、重启仍生效、重置回内置；`user-roles.test.js` 与全量回归全绿。

---

### T05 — NSIS 打包、ZIP 兜底与合规署名 【P0｜依赖：T03、T04】

**涉及文件**：`package.json`、`scripts/package-zip.py`（新）、`THIRD_PARTY_NOTICES.txt`（新）、`renderer/shared/notices.js`（新）、`renderer/panel/panel.html`、`README.md`、`docs/ARCHITECTURE-CUSTOMIZE.md`（随实现校验）

**要点**：
- 按决策 D 顺序执行：备份 → 离线装 builder@25.1.8 → NSIS 构建；失败则恢复 Electron + ZIP 兜底。
- `build.files` include 署名文件；「关于」页读 `notices.js` 常量展示奶蛙 PolyForm NC 与 MIT。
- 全新目录安装冒烟：启动→桌宠可见→聊天/待办/找文件/换肤/调色/上传角色可用；无需 Node/Python。

**验收**：C12/C13/C14 全满足——产出可双击安装 EXE（或 ZIP 兜底）、包内无 test/docs/.git、含第三方与自研许可、体积符合预期、安装不破坏开发目录、`npm test` 仍全绿。

---

## 9. 任务依赖图

```mermaid
graph TD
    T01[T01 共享契约与基础设施] --> T02[T02 P2-1 自称一致性]
    T01 --> T03[T03 主题调色与背景图]
    T01 --> T04[T04 上传角色自动抠图]
    T03 --> T05[T05 NSIS 打包 / ZIP 兜底 / 合规]
    T04 --> T05
    T02 -.零回退校验.-> T05
```

> 说明：T02/T03/T04 在 T01 后互不依赖，可并行；T05 须等 T03/T04 功能落地后打包。**任何任务收尾 `npm test` 必须全绿**；不得为赶进度跳过一致性测试。

---

## 10. 共享知识（跨文件约定，工程师必读）

1. **IPC 三处同步铁律**：新增通道必须同时出现在 `main/constants.js` 的 `IPC`、`preload/preload.js` 的内联表、`main/ipc.js` 的 handler；且每个键被 `invoke/on` 使用。`test/preload-channels.test.js`（表相等）与 `test/integration.test.js`（注册数 = 通道数 − 推送数）双重校验；推送通道还要加入 integration 的排除数组。渲染代码**禁止**出现通道字符串与 `ipcRenderer`。
2. **Electron 安全基线**：`contextIsolation:true`、`nodeIntegration:false`、`sandbox:true`；`window.buddyAPI` 冻结；preload 只 `require('electron')`，不 require 相对模块；新增 `buddy://userdata/*` 必须沿用路径穿越守卫。
3. **统一返回**：所有 `invoke` 经 `wrap()` 返回 `ApiResult<T>` = `{ok, data?, error?}`；新错误码取自 `ERROR_CODES`，不新增未登记码。
4. **皮肤白名单与前缀**：内置 `SKINS` 固定 4 个（`Object.freeze`），测试断言恰好 4 张 `data-skin` 卡片；用户角色用 `user:<uuid>`，`petNameFor()` 双端（main/constants.js 与 renderer/shared/ui.js）必须逐字一致，新版仍需通过 `pet-name.test.js` 的原型键（`__proto__`/`constructor`）回退断言。
5. **名字单一事实源**：panel.js 是名字解析唯一入口；chat.js 不再自行 `getState → petNameFor`；任何含名字文案（标题/欢迎语/拖放提示/启动气泡）统一用 `ui.js` 的 `{NAME}` 模板填充，禁止写死 Buddy。
6. **CSS 变量命名**：`--bg/--bg-soft/--card/--line/--primary/--primary-deep/--accent/--ink/--muted/--danger` 为主色；配套 `--*-rgb`（逗号分隔的 RGB 分量）用于 `rgba(var(--primary-rgb), a)`；新增派生变量须同时在 `THEME_DEFAULT_COLORS` 与 `theme.js` 的映射中登记。`pet.css` 角色配色**不参与**主题。
7. **存储目录结构**：`userData/settings.json`（`theme.colors` 文本 + `appearance.skin`）、`userData/user-roles/index.json` + `<uuid>.png`、`userData/theme/background.png`。**文件名一律随机 UUID，绝不用用户原始文件名**；所有 JSON 写入走 store 的 tmp+rename 原子写。
8. **隐私红线**：上传图片、主题、角色、AI/搜索密钥、文件索引全部留本机；抠图与主题处理**零网络请求**（`integration.test.js` 可加断言：新增模块源码不含 `fetch`/`XMLHttpRequest`/`http`）；日志禁止打印路径与密钥。
9. **时间约定**：所有时间戳 Unix 毫秒（`UserRole.createdAt`、`theme.background.revision` 序号除外）。
10. **本地化文案**：新增文案集中在 `renderer/shared/ui.js` 的 `STRINGS` 与 `renderer/shared/notices.js`；失败提示统一中文，如「图片过大，请选择 10MB 以内的图片」「抠图失败，已保留当前角色，可试试「使用原图」」。
11. **零回退纪律**：`SKINS`、`petNameFor()` 既有分支、`rules.reply()`、`ai.buildRequestBody()`（断言 2 条 message）、`ParsedQuery` 三字段、`doc:*/req:*` 全链路一字不改；P1/P2（C07 容差、C08 预设、C09 背景图、C10 导入导出）不得阻塞 P0 验收。
12. **打包环境安全**：任何 `npm install` 前先备份 `node_modules/electron`；`--offline` 强制缓存；`.electron-T1P2pqZg/dist` 是 Electron 恢复源，清理 node_modules 时**勿删**；NSIS 不可达立即转 ZIP，绝不因打包失败交付物为空。

---

*文档结束。图表副产物见 `docs/customize-class-diagram.mermaid` 与 `docs/customize-sequence-diagram.mermaid`；历史文档 `docs/ARCHITECTURE.md`、`docs/ARCHITECTURE-INCREMENT.md` 保持原样。*
