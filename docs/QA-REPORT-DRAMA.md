# QA 验收报告 · 星漫剧场（v3.1.0）

## Summary

- 项目：buddy-desktop-pet
- 验收日期：2026-12-03
- 需求：`docs/DRAMA-PRD.md`
- 设计：`docs/DRAMA-DESIGN.md`
- 全量单元测试：**510 / 510 通过，0 失败**
- 漫剧专项单测：**16 / 16 通过**（数据 / 引擎 9 项 + 同步服务 7 项）
- 真机 CDP 冒烟：**28 / 28 通过**
- IPC 通道：**85**（84 + `drama:sync`）
- 截图人工复核：首页 / 分类 / 详情 / 播放器 / 看剧 / 我的均通过
- 产物：NSIS 与 ZIP 均通过 asar 内容、版本、PE 头、ZIP CRC 校验

## 一、入口与窗口

| 用例 | 结果 | 实测 |
| --- | --- | --- |
| 商城入口 | PASS | `downloadable` 含 `{id:'drama', kind:'tool', tool:'drama'}` |
| 独立窗口 | PASS | `toolOpen('drama')` 返回 opened=true |
| 版本 | PASS | 3.1.0 |
| CSP | PASS | `connect-src 'none'`，`media-src 'self' blob: data:` |

## 二、页面结构

| 用例 | 结果 | 实测 |
| --- | --- | --- |
| 上游演示数据 | PASS | 12 部，集数 72–110 |
| 五 Tab | PASS | home / category / watch / following / profile |
| 首页 | PASS | 12 张竖版海报，推荐 / 漫剧 / 短剧 / 电影 |
| 分类 | PASS | 体裁 / 分类 / 标签筛选，结果计数正确 |
| 搜索 | PASS | 「闪婚」命中 `flash-marriage` |
| 榜单 | PASS | 12 行，热播 / 口碑 / 新剧 |
| 详情 | PASS | 默认 20 集，展开后 80 集 |
| 收藏 | PASS | 收藏写入 localStorage |
| 追剧 | PASS | 收藏页 1 部，继续观看卡片生成 |
| 看剧流 | PASS | 索引 0 → 1 |
| 我的 / 深色主题 | PASS | view=profile，theme=dark |

## 三、播放器

| 用例 | 结果 | 实测 |
| --- | --- | --- |
| 启动 | PASS | frame 源，playing=true |
| 暂停 | PASS | playing=false |
| 进度 / 倍速 | PASS | ms=4200，speed=1.5 |
| 字幕 / 弹幕开关 | PASS | 均 false |
| Canvas 绘制 | PASS | 1280×720，lit=230400 / 921600 |
| 弹幕发送 | PASS | Toast「弹幕已发送」 |
| 控制层锁定 | PASS | locked=true，遮罩可见 |
| 迷你小窗 | PASS | mini=true，CSS class 同步 |
| 定时关闭 | PASS | 15/30/60 分钟、播完本集、取消共 5 项 |
| 历史保存 | PASS | historyCount=1 |

## 四、同步与更新

- WebDAV 入口、地址 / 账号 / 密码字段、测试 / 上传 / 下载合并动作存在。
- 更新检查入口、本地版本说明与可选清单 URL 存在。
- 单测覆盖：URL 白名单、内嵌账号拒绝、Basic Auth、禁止重定向、PUT/GET/test、401/404、10 秒超时、2MB 上传与响应上限、更新清单字段兼容。
- 真机验收不触网，不配置真实 WebDAV。

## 五、缺陷修复

1. **ESM 导出缺失**：`engine.js` 导入 `clamp`，但 `data.js` 最初未导出，导致页面脚本初始化失败、QA 钩子不存在。已改为 `export const clamp`，真机复验通过。
2. **进度负零**：`episodeProgress(ep, -1)` 返回 `-0`，严格断言失败。已归一为 `0`。
3. **测试数据过时**：目录从旧版 6 部 / 3–4 集更新为上游 12 部 / 72–110 集；Canvas 测试改为显式构造 8 种场景，避免依赖 mock 数据实际场景覆盖。

## 六、截图

最终截图目录：`qa-smoke/drama-shots-1796306069107/`

- `01-home.png`
- `02-category.png`
- `03-detail.png`
- `04-player.png`
- `05-watch.png`
- `06-profile-dark.png`
- `results.json`（28/28）

人工复核结论：首页海报网格完整，详情默认 20 集与展开入口清晰，播放器控制层无遮挡，看剧流与深色我的页布局正常。

## 七、产物校验

| 产物 | 字节 | SHA-256 |
| --- | ---: | --- |
| `WorkBuddy Desktop Pet Setup.exe` | 92,000,105 | `15c2a6f718236bd9ac3ce656d8e8a30fae49caa15e6ca407833c37dedbdeab51` |
| `WorkBuddy Desktop Pet-win32-x64.zip` | 129,606,496 | `68b648b14caf518a5bdbaba8ec128f513e1e208c90d18b0c2386ff9c2cac71f9` |

- asar 内确认包含 `main/drama-sync.js`、`renderer/drama/*`、`THIRD_PARTY_NOTICES.txt`。
- asar 内 `package.json` 版本为 3.1.0。
- 署名文件包含 open-apex-drama 与 AGPL-3.0 说明。
- NSIS 与主程序 PE 头均为 `MZ`。
- ZIP CRC 校验通过，共 735 项。

## 结论

**验收通过，可交付。** 漫剧已接入手机应用商城并以独立窗口运行；上游五 Tab、主题、详情与播放器交互已完成高保真复刻，同步、更新、本地视频与安全边界均有单测或真机覆盖。
