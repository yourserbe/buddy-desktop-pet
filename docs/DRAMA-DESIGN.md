# 星漫剧场设计 · v3.1.0

## 1. 架构

```
main/companion.js       商城清单新增 { id:'drama', kind:'tool', tool:'drama' }
main/tools.js           TOOLS 新增 drama → TOOL_IDS 自动派生
main/constants.js       新增 DRAMA_SYNC:'drama:sync'，IPC 总数 85
main/drama-sync.js      WebDAV / 更新清单受控网络服务
main/ipc.js             drama:sync handler，action 白名单 webdav / update
preload/preload.js      镜像通道并暴露 buddyAPI.dramaSync(payload)
renderer/drama/
  data.js               12 部上游 mock 字段 + 确定性目录展开 + 查询纯函数
  engine.js             时间轴、弹幕布局、8 场景 Canvas 绘制
  drama.html            5 Tab + 搜索 / 榜单 / 详情 + 播放器 + 弹窗
  drama.css             上游语义色、响应式导航、卡片与沉浸式播放器
  drama.js              页面状态机、播放器、持久化、同步、本地视频、QA 钩子
```

窗口创建复用 `openTool('drama')`，标题栏复用 `.ui-winbar`；窗口控制通过既有 `companion:action` 的 `target:'drama'`，不新增窗口控制通道。

## 2. 数据契约

`data.js` 导出：

- `SCENES`：`starfield / rain / hangar / mountain / deepsea / train / city / room`。
- `CATALOG`：12 部剧，字段含 `id/title/kind/category/tags/episodeCount/rating/viewers/description/cover/episodes`。
- 每部 72–110 集，每集 6 帧；帧字段含 `index/scene/who/text/narration/durationMs/palette/mood/seed`。
- 查询函数：`listCatalog/searchDramas/rankDramas/byGenre/byKind/getDrama/getEpisode/nextEpisode`。
- 时间轴函数：`frameAt/episodeProgress`。

`buildCatalog()` 使用 `hashString + seeded` 确定性生成，不用 `Math.random`，同一输入多次展开结果一致，便于截图与回归测试。

## 3. 时间轴与绘制

`engine.js` 提供：

```js
frameTimeline(episode)
locateFrame(timeline, ms)
effectiveMs(realMs, speed)
formatTime(ms)
danmuLayout(list, width, nowMs, opts)
drawFrame(ctx, frame, w, h, opts)
```

绘制顺序：场景背景 → 氛围光 → 人物剪影 → 字幕 → 淡入淡出。`arc()` 仅用于眼睛、光晕等局部细节，实体使用多边形，不复用圆圈包裹造型。

## 4. 页面状态机

主视图：`home / category / watch / following / profile`。

覆盖视图：`detail / search / rank`。

播放器状态：

```js
{
  drama, ep, ms, playing, speed, source, danmuOn, subtitleOn,
  locked, mini, quality, timeline, frameIndex, sleepTimer, fastForward
}
```

- 分镜源：`requestAnimationFrame` 按 `delta × speed` 推进。
- 视频源：读取 HTMLVideoElement `currentTime`，支持续播与倍速。
- 历史每 1 秒保存一次；收藏、主题、昵称、同步配置存 localStorage。
- 自动连播到末集停止；定时模式支持 15/30/60 分钟或播完本集暂停。

## 5. 受控同步服务

`main/drama-sync.js`：

- 仅允许 http/https，禁止 URL 内嵌账号密码。
- WebDAV 端点固定拼接 `buddy-drama/sync.json`。
- Basic Auth、`redirect:'error'`、10 秒超时、2MB 响应上限。
- `op=test/get/put`；404 视为可连接空库。
- 更新清单兼容 `latestVersion/version`、`notes/changelog`，下载地址只接受 http/https。

## 6. 测试与 QA

- `test/drama.test.js`：目录完整性、确定性、搜索筛选、取集连播、时间轴、弹幕、8 场景 × 深浅主题 × 字幕开关、商城 / 工具窗 / IPC / CSP / QA 钩子契约。
- `test/drama-sync.test.js`：全部依赖可注入，零真实网络。
- `qa-smoke/drama-smoke.mjs`：真实 Electron + CDP，覆盖商城入口到播放器与同步入口的 28 项验收，并输出首页 / 分类 / 详情 / 播放器 / 看剧 / 我的截图。
- 全量单测：510/510。

## 7. 版本与交付

- 版本 3.1.0：`package.json`、陪伴窗关于页、地牢版本显示与测试断言统一。
- 文档：README、COMPANION、PRD、设计文档、QA 报告。
- 产物：NSIS 安装包与 ZIP 绿色版；校验 asar 内漫剧文件、主进程同步服务、版本、PE 头与 ZIP CRC。
