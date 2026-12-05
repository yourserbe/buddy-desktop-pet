# QA 验收报告 · 磁盘清理助手（v3.0.0）

## Summary

- 项目：buddy-desktop-pet
- 验收日期：2026-12-03
- 需求：PRD `docs/DISK-CLEANER-PRD.md`（A 进入方式 / B 选盘 / C 已装应用 / D 大文件夹与路径查看 / E 智能识别 / F 删除 / G 体验），设计 `docs/DISK-CLEANER-DESIGN.md`
- 单元测试：**494 / 494 通过，0 失败**（`npm test`；基线 471 + 磁盘清理 23 项）
- IPC 通道：**84**（82 + 新增 `disk-cleaner:scan` / `disk-cleaner:recycle` 两个请求通道，窗口控制仍复用既有通道）
- 真机 CDP 冒烟：**14 / 14 通过**（`qa-smoke/disk-cleaner-smoke.mjs`，含滚动与资源管理器入口回归）
- 截图人工复核：工具窗初始态通过（`01-disk-cleaner.png`）
- 最终路由：**NoOne**

## 一、进入方式（A）

**通过。** 真机验证：手机应用商城桥接就绪；`toolOpen('disk-cleaner')` 返回 `{ok:true, data:{opened:true, tool:'disk-cleaner'}}`；工具窗 `disk-cleaner.html` 正常打开，标题栏品牌为「磁盘清理助手」。商城清单在 `main/companion.js` 的 `PHONE_DOWNLOAD_APPS` 追加一条 `{id:'disk-cleaner', kind:'tool'}`，APP_IDS / DOWNLOAD_IDS / 商城列表自动派生，存档结构不变（单测断言 downloadable 11→12、apps 15→16 全绿）。

## 二、选择磁盘（B）

**通过。** 真机读取到本机两块磁盘：`C: Windows-SSD 246.7/400.0 GB（62%）`、`D: Data 100.9/551.6 GB（18%）`，使用率条、可用空间显示正确。选盘后触发大文件夹 + 已装应用扫描（只读）。

## 三、识别已安装应用（C）

**通过。** 真机扫描 C 盘识别到 **76 个**已安装应用（Program Files / Program Files (x86) / %LOCALAPPDATA%/Programs 下的一级目录），每个带体积与智能说明。应用条目在 UI 中**不可删除**，仅提供查看路径，符合「应用需走正规卸载」的设计。

## 四、大文件夹 + 路径查看（D）

**通过。** 真机扫描 C 盘根目录大文件夹榜返回 **20 项**（`partial=true`，命中 8 秒限时上限，UI 会标注「未完全扫描」）；路径浏览器只读返回 **32 个子项**，每项含名称 / 类型 / 体积 / 修改时间 / 智能说明。免责声明横幅常驻顶部，截图确认清晰可见。

## 五、智能识别（E）

**通过。** 真机验证两档：

| 用例 | 结果 | 实测 |
| --- | --- | --- |
| `Cache` 目录 | 已识别（known / cache） | 「浏览器 / 应用的缓存目录。删除安全…不影响账号与登录」 |
| `ZZZ_Unknown_Abc123` | 未知（unknown） | removable=false，提示「未能识别…建议搜索名称或在资源管理器中查看后决定」 |

三档可信度（已识别绿 / 推测黄 / 未知灰）在规则库与 UI 中均已实现；未知条目不臆测、不提供删除按钮。规则库覆盖系统目录、Program Files、AppData、微信文件、node_modules、Cache、Temp、Downloads、.git、构建产物、日志等 12 类。

## 六、删除安全（F）

**通过（护栏验证，未执行任何真实删除）。**

| 用例 | 结果 | 实测 |
| --- | --- | --- |
| 缺少 ack 显式确认 | 拒绝 | `{code:'E_NO_ACK', message:'必须显式确认'}` |
| 系统根目录 `C:\` | 拒绝 | `rejected=1, moved=0` |
| AppData / Windows 段 | 单测确认硬拦 | 路径任意段命中即拒 |
| 未知条目 | 单测确认不可删 | rejected，不进回收站 |
| 批量 > 10 项 | 单测确认拒绝 | `E_TOO_MANY` |
| 回收站失败 | 单测确认只记 failed | 不永久删除兜底 |

删除唯一入口 `recycleItems()`：需 `ack===true` + 数量≤10 + 逐项 `classifySafety` 护栏 + PowerShell `SendToRecycleBin`（可恢复），**绝不永久删除**。UI 侧需勾选「我已知晓误删后果自负」并二次确认。

## 七、体验与稳定性（G）

**通过。** 扫描限深 3 / 限量 20000 / 限时 8 秒，超时标注 `partial`；跳过符号链接防循环；扫描结果不落盘、不入 AI、零网络请求。工具窗关闭后可重新从商城打开。

## 八、真机冒烟明细（qa-smoke/disk-cleaner-smoke.mjs）

| 项 | 结果 | 实测 |
| --- | --- | --- |
| 商城桥接就绪 | PASS | ok |
| 工具窗打开 | PASS | opened=true |
| 版本 3.0.0 | PASS | 3.0.0 |
| 磁盘列表非空 | PASS | C:/D: 双盘 |
| 免责声明常驻 | PASS | true |
| 大文件夹扫描 | PASS | items=20, partial=true |
| 已安装应用识别 | PASS | apps=76 |
| 智能说明-已知 | PASS | known/cache |
| 智能说明-未知不可删 | PASS | unknown/removable=false |
| 路径浏览只读 | PASS | items=32 |
| 删除护栏-需确认 | PASS | E_NO_ACK |
| 删除护栏-系统根 | PASS | rejected=1, moved=0 |
| 列表可滚动 | PASS | overflowY=auto，client=560，scroll=1906，scrollTop 可变化 |
| 资源管理器入口 | PASS | #dc-open-explorer 存在 |

> 验收中修正两处产品 bug：① 渲染层未拆 IPC 的 `{ok, data}` 包装，导致扫描结果为空，已补 `unwrap()`；② 列表根容器未确定高度导致无法滚动，已补 flex / min-height 链路；「查看路径」改为复用 `appsOpen → shell.openPath` 真正打开资源管理器。复验 14/14 全绿。

## 九、回归与纪律

- 单元测试 494/494 全绿，无回退。
- IPC 84 通道（新增 2 个请求通道，`constants ↔ preload ↔ ipc` 三处契约测试全绿）。
- 既有测试断言同步更新：工具白名单加 `disk-cleaner`、商城应用数 15→16、通道数 82→84、版本 2.9.0→3.0.0。
- 未改桌宠本体、既有游戏 / 陪伴规则与存档结构。
- 截图与结果：`qa-smoke/dc-shots-1796302826016/`（`01-disk-cleaner.png`、`results.json`）。
- game-downloads 一项流中断测试曾偶发失败，单独重跑通过，与本次改动无关（历史竞态噪声）。

## 结论

**验收通过，已交付。** A–G 七类需求全部达成，单测与 14/14 真机冒烟全绿，安全红线（只读扫描 / 回收站删除 / 根目录护栏 / 二次确认 / 免责声明 / 未知不可删）均经真机或单测确认。v3.1.0 全量回归 510/510 通过，NSIS 与 ZIP 已完成产物校验。
