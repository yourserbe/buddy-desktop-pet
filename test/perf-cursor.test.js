'use strict';

/**
 * 性能与光标稳定性回归（v3.6.1 增量）。
 *
 * 覆盖三条用户可感知的问题：
 *  1. 「鼠标指针乱飘、刚开启桌宠时最明显」
 *     —— 根因是渲染层把穿透判定直接挂在 document 的 pointermove 上，每次鼠标移动都跑
 *     document.elementFromPoint（强制同步布局）并在边界上翻转 setIgnoreMouseEvents。
 *  2. 「拖拽时发飘 / 桌宠卡顿」
 *     —— 根因是 DRAG_TICK_MS 定义了却忘记从 constants.js 导出，
 *     setInterval(fn, undefined) 被 Node 当成 1ms，实测 ~99Hz 驱动 setPosition。
 *  3. 「刚开启就卡」
 *     —— 启动期同步连续执行全量文件索引等重活；桌宠窗合成属性（backdrop-filter）过贵。
 *
 * 全部为静态契约 + 行为级断言，不削弱任何既有断言。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const constants = require('../main/constants');

/**
 * 读取项目内文本文件。
 * @param {string} relative 相对项目根目录路径
 * @returns {string} 文件内容
 */
function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), 'utf8');
}

const PET_SOURCE = read('renderer/pet/pet.js');
const PET_CSS = read('renderer/pet/pet.css');
const WINDOWS_SOURCE = read('main/windows.js');
const INDEX_SOURCE = read('main/index.js');
const BUDDY3D_SOURCE = read('renderer/pet/buddy3d.js');

// ───────────────────────── 1. 拖拽节拍（光标发飘的真正根因） ─────────────────────────

test('PERF-DRAG-1 DRAG_TICK_MS 必须真正导出（历史缺陷：未导出导致 setInterval 退化成 1ms）', () => {
  // 这条断言就是缺陷本身：v3.6.0 之前 DRAG_TICK_MS 只在模块内声明，windows.js 解构得到 undefined。
  assert.ok(Object.prototype.hasOwnProperty.call(constants, 'DRAG_TICK_MS'),
    'main/constants.js 必须导出 DRAG_TICK_MS，否则 setInterval(fn, undefined) ≈ 1ms');
  const tick = Number(constants.DRAG_TICK_MS);
  assert.ok(Number.isFinite(tick), `DRAG_TICK_MS 必须是有限数值（实际 ${constants.DRAG_TICK_MS}）`);
  assert.ok(tick >= constants.DRAG_TICK_MIN_MS && tick <= constants.DRAG_TICK_MAX_MS,
    `DRAG_TICK_MS 必须在 [${constants.DRAG_TICK_MIN_MS}, ${constants.DRAG_TICK_MAX_MS}] 内（实际 ${tick}）`);
  // v3.9.0：16ms（60Hz）会让透明置顶窗每帧 setPosition、反复触发桌面重合成，
  // 实测与「鼠标发涩」正相关；降到 24ms（≈42Hz）仍跟手，但系统压力明显更低。
  // 下限保护：不得退回 12ms 以下的失控高频；上限保护：不得慢到肉眼可感知掉帧。
  assert.ok(tick >= 24 && tick <= 32,
    `拖拽节拍应落在 24~32ms（约 30~42Hz），实际 ${tick}`);
});

test('PERF-DRAG-2 windows.js 拖拽定时器必须用钳制后的安全节拍，不得直接用可能为 undefined 的常量', () => {
  assert.ok(WINDOWS_SOURCE.includes('DRAG_TICK_SAFE_MS'),
    'windows.js 必须使用钳制后的 DRAG_TICK_SAFE_MS');
  assert.ok(/setInterval\([\s\S]{0,1200}?\}\s*,\s*DRAG_TICK_SAFE_MS\s*\)/.test(WINDOWS_SOURCE),
    'setInterval 的延时参数必须是 DRAG_TICK_SAFE_MS');
  // 绝不允许再出现直接传 DRAG_TICK_MS 的写法（undefined → 1ms）。
  assert.ok(!/setInterval\([\s\S]{0,1200}?\}\s*,\s*DRAG_TICK_MS\s*\)/.test(WINDOWS_SOURCE),
    '不得把未钳制的 DRAG_TICK_MS 直接传给 setInterval');
  // 钳制逻辑必须存在，且兜底值不是失控高频。
  const safeMatch = WINDOWS_SOURCE.match(/const DRAG_TICK_SAFE_MS = \(([\s\S]*?)\)\(\);/);
  assert.ok(safeMatch, '必须存在 DRAG_TICK_SAFE_MS 钳制表达式');
  assert.ok(safeMatch[1].includes('Number.isFinite'), '钳制必须处理非有限值（undefined）');
  assert.ok(safeMatch[1].includes('DRAG_TICK_MIN_MS') && safeMatch[1].includes('DRAG_TICK_MAX_MS'),
    '钳制必须同时受上下界约束');
});

test('PERF-DRAG-3 拖拽跟随仍是「光标 − 固定偏移」的绝对定位（不漂移、不震荡）', () => {
  // 铁律：每 tick 用绝对量算位置，不做增量累加；位置没变不下发。
  assert.ok(WINDOWS_SOURCE.includes('const nextX = Math.round(point.x - dragOffset.x);'),
    '必须继续用「光标 − 固定偏移」计算绝对位置');
  assert.ok(WINDOWS_SOURCE.includes('const nextY = Math.round(point.y - dragOffset.y);'),
    '必须继续用「光标 − 固定偏移」计算绝对位置');
  // v3.7.3：下发改走 safeSetPosition（统一取整 + int32 范围校验 + try/catch），
  // 但「位置未变不下发」的守卫必须原样保留。
  assert.ok(/if \(nextX !== x \|\| nextY !== y\) (safeSetPosition|petWindow\.setPosition)\(/.test(WINDOWS_SOURCE),
    '位置未变时不得下发 setPosition');
  assert.ok(!/dragOffset\.x\s*\+=/.test(WINDOWS_SOURCE) && !/dragOffset\.y\s*\+=/.test(WINDOWS_SOURCE),
    '偏移量不得累加（会造成漂移）');
});

// ───────────────────────── 2. 鼠标穿透（光标乱飘） ─────────────────────────

test('PERF-PASS-1 pointermove 不得逐事件跑 elementFromPoint / 逐事件发 IPC', () => {
  // 记录器必须只存坐标 + 排队，命中测试只能在 commit 里做。
  const recorder = PET_SOURCE.match(/function syncMousePassThrough\(event\) \{([\s\S]*?)\n\}/);
  assert.ok(recorder, '必须存在 syncMousePassThrough 记录器');
  assert.ok(!recorder[1].includes('elementFromPoint'),
    'pointermove 记录器不得调用 elementFromPoint（强制同步布局）');
  assert.ok(!recorder[1].includes('petMouseIgnore'),
    'pointermove 记录器不得直接发穿透 IPC');
  assert.ok(recorder[1].includes('scheduleMousePassThrough'),
    'pointermove 记录器必须走 rAF 合并排队');
  // 判定只在 commit 中执行一次。
  const commit = PET_SOURCE.match(/function commitMousePassThrough\(\) \{([\s\S]*?)\n\}/);
  assert.ok(commit, '必须存在 commitMousePassThrough');
  assert.ok(commit[1].includes('document.elementFromPoint'),
    '命中测试必须集中在 commitMousePassThrough');
});

test('PERF-PASS-2 穿透判定必须按帧合并（rAF）并带兜底定时器', () => {
  const schedule = PET_SOURCE.match(/function scheduleMousePassThrough\(\) \{([\s\S]*?)\n\}/);
  assert.ok(schedule, '必须存在 scheduleMousePassThrough');
  assert.ok(schedule[1].includes('requestAnimationFrame'),
    '必须用 rAF 把同一帧内的多次 pointermove 合并成一次判定');
  assert.ok(schedule[1].includes('setTimeout'),
    '必须有兜底定时器：rAF 在窗口被遮挡时可能停摆，状态仍要最终一致');
  // 防重入：任何时刻最多一个排队。
  assert.ok(schedule[1].includes('passThroughFrame') && schedule[1].includes('passThroughFallback'),
    '排队必须防重入，杜绝叠加循环');
  assert.ok(PET_SOURCE.includes('PASS_THROUGH_FALLBACK_MS'), '兜底延时必须是具名常量');
  // 代次校验：迟到的旧 rAF 回调不得 clearTimeout 掉新排队的兜底定时器。
  assert.ok(PET_SOURCE.includes('let passThroughToken = 0'), '必须有排队代次计数器');
  assert.ok(schedule[1].includes('if (token !== passThroughToken) return;'),
    '过期回调必须直接丢弃，否则会清掉新排队的兜底定时器导致状态不收敛');
  assert.ok(schedule[1].includes('passThroughToken += 1'), '每次排队必须递增代次');
});

test('PERF-PASS-3 只有状态真正翻转才下发 IPC，且「变可交互」必须立即生效', () => {
  const apply = PET_SOURCE.match(/function applyMouseIgnore\(shouldIgnore\) \{([\s\S]*?)\n\}/);
  assert.ok(apply, '必须存在 applyMouseIgnore 统一出口');
  assert.ok(apply[1].includes('if (next === mouseIgnored)'),
    '状态未变时不得下发 IPC（保留 shouldIgnore !== mouseIgnored 语义）');
  // 「变可交互」分支必须立即下发，否则会吞掉用户点击。
  const interactiveBranch = apply[1].match(/if \(!next\) \{([\s\S]*?)\n  \}/);
  assert.ok(interactiveBranch, '必须有「变可交互」立即下发分支');
  assert.ok(interactiveBranch[1].includes('petMouseIgnore(false)'),
    '「变可交互」必须立即下发，不得被去抖延迟（否则吞点击）');
});

test('PERF-PASS-4 「变穿透」必须去抖 + 启动稳定期，pointerleave 不得直接下发', () => {
  assert.ok(PET_SOURCE.includes('PASS_THROUGH_SETTLE_MS'), '必须有穿透去抖常量');
  assert.ok(PET_SOURCE.includes('PASS_THROUGH_STARTUP_MS'), '必须有启动稳定期常量');
  const apply = PET_SOURCE.match(/function applyMouseIgnore\(shouldIgnore\) \{([\s\S]*?)\n\}/);
  assert.ok(apply[1].includes('ignoreCandidateSince'),
    '「变穿透」必须先记候选时刻，连续稳定一段时间才下发');
  assert.ok(apply[1].includes('PASS_THROUGH_STARTUP_MS'),
    '启动稳定期内不得下发穿透（窗口刚创建时初始状态与真实命中不一致）');
  // pointerleave 只能请求穿透，不能绕过稳定期直接下发。
  const leave = PET_SOURCE.match(/addEventListener\('pointerleave', \(\) => \{([\s\S]*?)\n\}\);/);
  assert.ok(leave, '必须存在 pointerleave 监听');
  assert.ok(!leave[1].includes('petMouseIgnore'),
    'pointerleave 不得直接发穿透 IPC（会与 pointermove 交替造成高频翻转）');
  assert.ok(leave[1].includes('scheduleMousePassThrough'),
    'pointerleave 必须走统一的去抖判定路径');
});

test('PERF-PASS-5 拖拽 / 半隐藏期间必须强制可接收事件（既有行为不变）', () => {
  const commit = PET_SOURCE.match(/function commitMousePassThrough\(\) \{([\s\S]*?)\n\}/);
  assert.ok(commit[1].includes('dragging || dragActive || halfHidden'),
    '拖拽中 / 半隐藏恢复中必须强制接收事件，否则会把桌面点击误放行');
  assert.ok(commit[1].includes('applyMouseIgnore(false)'),
    '拖拽 / 半隐藏期间必须下发「不穿透」');
  // 可交互选择器白名单必须逐字保留（既有可点击区域不变）。
  for (const selector of [
    '#buddy', '.quick-bar', '.bubble:not(.is-hidden)',
    '#carried-file:not(.is-hidden)', '#file-confirm:not(.is-hidden)', '#chomp-fx:not(.is-hidden)'
  ]) {
    assert.ok(PET_SOURCE.includes(selector), `可交互选择器 ${selector} 不得丢失`);
  }
});

test('PERF-PASS-6 主进程 forward:true 必须保留（关闭会让穿透变成单向死锁）', () => {
  assert.ok(WINDOWS_SOURCE.includes('setIgnoreMouseEvents(nextIgnore, { forward: true })'),
    '穿透时必须保留 forward:true：窗口一旦穿透，渲染层就收不到任何指针事件，'
    + '关闭 forward 会让穿透永远切不回可交互');
  assert.ok(WINDOWS_SOURCE.includes('function setMouseIgnored(ignore)'),
    'setMouseIgnored 入口不得删除');
});

test('PERF-PASS-7 主进程下发穿透必须去重（不重复触碰系统级窗口属性）', () => {
  assert.ok(WINDOWS_SOURCE.includes('let appliedMouseIgnore = null'),
    '必须维护已下发状态用于去重');
  // v3.7.1：签名从 (ignore, forward) 改为 (ignore) —— forward 恒为 true，
  // 不再允许调用方把它关掉（关掉就是「必须退出软件才能恢复点击」的死锁）。
  assert.ok(WINDOWS_SOURCE.includes('function applyIgnoreMouseEvents(ignore) {'),
    '必须有统一的去重下发函数，且不得再接受 forward 参数');
  const helper = WINDOWS_SOURCE.match(/function applyIgnoreMouseEvents\(ignore\) \{([\s\S]*?)\n  \}/);
  assert.ok(helper, '必须能定位 applyIgnoreMouseEvents 函数体');
  assert.ok(helper[1].includes('appliedMouseIgnore.ignore === nextIgnore'),
    '状态相同必须直接返回，不再调用 setIgnoreMouseEvents');
  // 新建窗口时缓存必须复位，否则首次下发会被跳过。
  assert.ok(/appliedMouseIgnore = null;\s*\n\s*petWindow = new BrowserWindow/.test(WINDOWS_SOURCE),
    'createPetWindow 必须复位穿透去重缓存');
});

/**
 * v3.7.1 回归：任何路径都不得下发不带 forward 的穿透。
 *
 * 旧实现 moveToScreen / snapToEdge / restore / setMouseIgnored(半隐藏) 都调用
 * applyIgnoreMouseEvents(false, false)，把窗口变成「不穿透且不转发鼠标移动」：
 * 渲染层再也收不到 pointermove，穿透判定死锁，220x260 透明矩形永久吞掉桌面点击，
 * 用户只能退出软件恢复。forward 必须恒为 true。
 */
test('PERF-PASS-8 穿透下发必须恒带 forward:true（否则整块区域永久吞点击）', () => {
  const calls = WINDOWS_SOURCE.match(/applyIgnoreMouseEvents\([^)]*\)/g) || [];
  assert.ok(calls.length >= 4, `必须能找到全部穿透下发调用点，实际 ${calls.length} 个`);
  for (const call of calls) {
    assert.ok(!/,\s*(false|true)\s*\)/.test(call),
      `穿透下发不得再传 forward 参数（forward 必须恒为 true）：${call}`);
  }
  // 函数体里只允许出现带 forward 的那一种下发形式。
  const helper = WINDOWS_SOURCE.match(/function applyIgnoreMouseEvents\(ignore\) \{([\s\S]*?)\n  \}/);
  assert.ok(helper, '必须能定位 applyIgnoreMouseEvents 函数体');
  assert.ok(helper[1].includes('petWindow.setIgnoreMouseEvents(nextIgnore, { forward: true })'),
    '唯一允许的下发形式是带 { forward: true }');
  assert.ok(!/petWindow\.setIgnoreMouseEvents\(nextIgnore\);/.test(WINDOWS_SOURCE),
    '不得存在不带 options 的下发（那就是关闭 forward 的死锁路径）');
  // 窗口被主进程移动后必须通知渲染层重判，否则旧坐标失效后同样会留下死区。
  assert.ok(WINDOWS_SOURCE.includes('notifyPassthroughRefresh'),
    '窗口移动后必须通知渲染层重判穿透');
  assert.ok(WINDOWS_SOURCE.includes('IPC.PET_PASSTHROUGH_REFRESH'),
    '必须通过 PET_PASSTHROUGH_REFRESH 通道通知');
});

test('PERF-PASS-9 渲染层必须有穿透死锁自检兜底（不依赖指针事件）', () => {
  assert.ok(PET_SOURCE.includes('function refreshMousePassThrough()'),
    '必须有强制重判入口');
  assert.ok(PET_SOURCE.includes('onPetPassthroughRefresh'),
    '必须订阅主进程的窗口移动通知');
  // 穿透后渲染层收不到 pointermove，只有定时器能打破死锁。
  assert.ok(/PASS_THROUGH_WATCHDOG_MS\s*=\s*\d+/.test(PET_SOURCE),
    '必须有周期性自检定时器');
  assert.ok(PET_SOURCE.includes('lastPointerEventAt'),
    '自检必须基于「最近一次指针事件时间」判断指针是否还在窗口内');
});

// ───────────────────────── 3. 启动错峰 ─────────────────────────

test('PERF-BOOT-1 桌宠窗必须在重活之前创建（先显示、后重活）', () => {
  const ready = INDEX_SOURCE.match(/app\.whenReady\(\)\.then\(\(\) => \{([\s\S]*?)\n\}\)\.catch/);
  assert.ok(ready, '必须能定位 whenReady 回调体');
  const body = ready[1];
  const petAt = body.indexOf('winMgr.createPetWindow()');
  const indexAt = body.indexOf('files.ensureIndex');
  assert.ok(petAt >= 0, '必须创建桌宠窗');
  assert.ok(indexAt >= 0, '必须仍然执行首次索引');
  assert.ok(petAt < indexAt, '桌宠窗必须先于文件索引创建');
  // 关键路径：IPC handler 必须早于窗口创建（渲染层顶层就会 invoke getState / themeSet）。
  const ipcAt = body.indexOf('ipc.registerAll(');
  assert.ok(ipcAt >= 0 && ipcAt < petAt, 'IPC handler 必须在桌宠窗加载前注册完毕');
});

test('PERF-BOOT-2 启动期重活必须经 deferStartup 错峰，且定时器 unref', () => {
  assert.ok(INDEX_SOURCE.includes('function deferStartup(label, delayMs, task)'),
    '必须存在启动错峰工具');
  const defer = INDEX_SOURCE.match(/function deferStartup\(label, delayMs, task\) \{([\s\S]*?)\n\}/);
  assert.ok(defer[1].includes('timer.unref'),
    '延后定时器必须 unref：不因延后任务阻止进程退出');
  assert.ok(defer[1].includes('result.catch'),
    '延后任务返回的 Promise 必须保留原有的静默降级语义');
  assert.ok(defer[1].includes('catch {'), '延后任务的同步异常必须静默吞掉');
  // 重活清单必须全部错峰：每个调用都必须出现在含 deferStartup( 的那一行里。
  const deferLines = INDEX_SOURCE.split('\n').filter((line) => line.includes('deferStartup('));
  assert.ok(deferLines.length >= 8, `错峰调用不应少于 8 行（实际 ${deferLines.length}）`);
  for (const heavy of [
    'files.ensureIndex', 'netSvc.checkOnline', 'netSvc.startPolling',
    'wallpaperSvc.restore', 'musicPlugins.ensureBundled', 'applyAutoLaunch',
    'refreshShellBridge', 'todos.scheduleReminders'
  ]) {
    assert.ok(deferLines.some((line) => line.includes(heavy)),
      `启动重活 ${heavy} 必须经 deferStartup 错峰（不得留在同步关键路径）`);
  }
  // 文件索引是启动期最重的 I/O，必须排在最后一批。
  const deferCalls = [...INDEX_SOURCE.matchAll(/deferStartup\('([a-z-]+)', (\d+)/g)]
    .map((item) => ({ label: item[1], delay: Number(item[2]) }));
  assert.ok(deferCalls.length >= 8, `错峰任务不应少于 8 个（实际 ${deferCalls.length}）`);
  const fileIndex = deferCalls.find((item) => item.label === 'file-index');
  assert.ok(fileIndex, '文件索引必须有独立的错峰任务');
  const maxDelay = Math.max(...deferCalls.map((item) => item.delay));
  assert.equal(fileIndex.delay, maxDelay, '文件索引（全量扫描）必须排在最后一批');
  // 延后不得无限拖后：1.5s 内必须全部启动。
  assert.ok(maxDelay <= 1500, `错峰总延时不得超过 1500ms（实际 ${maxDelay}）`);
});

test('PERF-BOOT-3 关键路径保持同步：协议 / 托盘 / 快捷键 / Shell 命令行不延后', () => {
  const ready = INDEX_SOURCE.match(/app\.whenReady\(\)\.then\(\(\) => \{([\s\S]*?)\n\}\)\.catch/);
  const body = ready[1];
  for (const critical of ['registerRendererProtocol()', 'registerMediaReferer()', 'createTray(', 'applyToggleHotkey()', 'handleShellCommandLine(process.argv)']) {
    assert.ok(body.includes(critical), `关键路径 ${critical} 必须保留`);
  }
  // 这些不得出现在 deferStartup 的任务体里（必须同步立即完成）。
  for (const critical of ['registerRendererProtocol()', 'createTray(', 'handleShellCommandLine(process.argv)']) {
    assert.ok(!new RegExp(`deferStartup\\([^;]*${critical.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(INDEX_SOURCE),
      `关键路径 ${critical} 不得被延后`);
  }
});

// ───────────────────────── 4. 渲染开销 ─────────────────────────

test('PERF-RENDER-1 桌宠窗常驻元素不得使用 backdrop-filter（透明置顶窗最贵的合成属性）', () => {
  // 气泡与快捷栏是常驻 / 高频可见元素：backdrop-filter 每帧都要回读窗口背后的桌面内容。
  for (const block of ['.bubble {', '.quick-bar {']) {
    const start = PET_CSS.indexOf(block);
    assert.ok(start >= 0, `pet.css 必须保留 ${block}`);
    const end = PET_CSS.indexOf('\n}', start);
    const rule = PET_CSS.slice(start, end);
    assert.ok(!rule.includes('backdrop-filter'),
      `${block} 不得使用 backdrop-filter（透明 + alwaysOnTop 窗口上每帧回读桌面，代价极高）`);
    assert.ok(rule.includes('var(--glass-solid'),
      `${block} 应改用高不透明度玻璃底 --glass-solid，保持玻璃卡片观感`);
  }
  // 高不透明度玻璃底必须有默认值，且 pet.js 主题同步覆盖它。
  assert.ok(PET_CSS.includes('--glass-solid:'), 'pet.css 必须定义 --glass-solid 默认值');
  assert.ok(PET_SOURCE.includes("root.setProperty('--glass-solid'"),
    'pet.js applyPetTheme 必须同步覆盖 --glass-solid，主题调色照常生效');
  // 措辞准确性守护：--glass-solid 是 alpha 0.93 的高不透明度底，仍有约 7% 未模糊桌面透出，
  // 不得在注释里被描述成「完全不透明 / 不透明底色」（会误导后续维护者与 QA 的观感预期）。
  const glassWording = `${PET_CSS}\n${PET_SOURCE}`;
  assert.ok(!/不透明玻璃底|不透明底色/.test(glassWording),
    '--glass-solid 的注释不得称为「不透明玻璃底 / 不透明底色」—— 它是 alpha 0.93，仍有约 7% 透出');
  assert.ok(/高不透明度玻璃底/.test(glassWording),
    '应使用「高不透明度玻璃底」的准确表述');
  // alpha 值本身不得被改动（只改措辞，不改行为）。
  assert.ok(PET_CSS.includes('--glass-solid: rgba(25, 29, 60, 0.93)'),
    'pet.css 的 --glass-solid alpha 必须保持 0.93');
  assert.ok(PET_SOURCE.includes("root.setProperty('--glass-solid', `rgba(${rgb('bgSoft')}, 0.93)`)"),
    'pet.js 的 --glass-solid alpha 必须保持 0.93');
  // 隐藏态（气泡收起 / 半隐藏）不得残留任何 backdrop-filter。
  assert.ok(PET_CSS.includes('.file-confirm.is-hidden { display: none; }'),
    '确认框隐藏时必须是 display:none（残留 backdrop-filter 会持续消耗合成）');
});

test('PERF-RENDER-2 可见动画观感不变：呼吸 / 眨眼 / 表情 / 拖拽 / 3D 旋转全部保留', () => {
  for (const keyframe of ['@keyframes breathe', '@keyframes blink', '@keyframes bounce', '@keyframes tilt', '@keyframes wave', '@keyframes pulse', '@keyframes peek']) {
    assert.ok(PET_CSS.includes(keyframe), `不得删除动画 ${keyframe}`);
  }
  assert.ok(PET_CSS.includes('animation: breathe 3.4s ease-in-out infinite'), '呼吸动画必须保留');
  assert.ok(PET_CSS.includes('animation: blink 5.4s infinite'), '眨眼动画必须保留');
  assert.ok(PET_CSS.includes('.buddy.is-dragging .buddy-shell'), '拖拽抬起反馈必须保留');
  assert.ok(PET_CSS.includes('filter: drop-shadow'), '角色投影不得删除（可见质量）');
  // 表情 / 动作类必须完整。
  for (const cls of ['.expr-happy', '.expr-wink', '.expr-surprised', '.anim-bounce', '.anim-tilt', '.anim-wave']) {
    assert.ok(PET_CSS.includes(cls), `表情/动作类 ${cls} 不得丢失`);
  }
});

test('PERF-RENDER-3 3D 空闲降帧：表情 / 旋转期间保持 30fps，自转按 dt 归一化（角速度不变）', () => {
  assert.ok(BUDDY3D_SOURCE.includes('ACTIVE_FRAME_INTERVAL_MS'), '必须有高帧率节拍常量');
  assert.ok(BUDDY3D_SOURCE.includes('IDLE_FRAME_INTERVAL_MS'), '必须有待机降帧节拍常量');
  assert.ok(BUDDY3D_SOURCE.includes('requestAnimationFrame(renderFrame)'), '待机动画帧机制必须保留');
  assert.ok(BUDDY3D_SOURCE.includes('lastActiveAt'), '必须记录最近一次需要高帧率的时刻');
  // 表情与旋转必须把帧率拉回高档。
  assert.ok(/function rotateBy\([\s\S]*?lastActiveAt = Date\.now\(\)/.test(BUDDY3D_SOURCE),
    '旋转（用户直接操纵）必须立刻切回高帧率，保证跟手');
  assert.ok(/function playEmote\([\s\S]*?lastActiveAt = Date\.now\(\)/.test(BUDDY3D_SOURCE),
    '表情播放必须使用高帧率');
  // 自转必须按 dt 归一化，否则降帧会改变转速。
  assert.ok(BUDDY3D_SOURCE.includes('CORE_SPIN_RAD_PER_SEC * dtSeconds'),
    '核心自转必须按 dt 归一化，降帧不得改变角速度');
  assert.ok(BUDDY3D_SOURCE.includes('BELT_SPIN_RAD_PER_SEC * dtSeconds'),
    '能量带自转必须按 dt 归一化，降帧不得改变角速度');
  assert.ok(!/rig\.core\.rotation\.z \+= 0\.008/.test(BUDDY3D_SOURCE),
    '不得保留逐帧固定增量（降帧后会变慢）');
  // 角速度必须与旧实现 30fps × 0.008 = 0.24 rad/s 一致。
  assert.ok(BUDDY3D_SOURCE.includes('const CORE_SPIN_RAD_PER_SEC = 0.24'),
    '核心角速度必须与旧实现等价（0.24 rad/s）');
  assert.ok(BUDDY3D_SOURCE.includes('const BELT_SPIN_RAD_PER_SEC = 0.09'),
    '能量带角速度必须与旧实现等价（0.09 rad/s）');
  // 对外接口签名与暂停机制不得改变。
  assert.ok(BUDDY3D_SOURCE.includes('return { rotateBy, playEmote, dispose, loadGLB, setSize };'),
    '对外接口签名不得改变');
  assert.ok(BUDDY3D_SOURCE.includes('function setPaused(next)'), '暂停 / 恢复机制不得改变');
});

// ───────────────────────── 5. 零回归铁律 ─────────────────────────

test('PERF-SAFE-1 桌宠窗安全基线与窗口语义不变', () => {
  for (const line of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true']) {
    assert.ok(WINDOWS_SOURCE.includes(line), `安全基线 ${line} 不得改动`);
  }
  for (const line of ['width: 220', 'height: 260', 'transparent: true', 'alwaysOnTop: true', 'frame: false', 'skipTaskbar: true']) {
    assert.ok(WINDOWS_SOURCE.includes(line), `窗口配置 ${line} 不得改动`);
  }
  // 窗口尺寸 / 置顶 / 透明等既有配置语义只允许出现在 createPetWindow 内。
  assert.ok(WINDOWS_SOURCE.includes('function createPetWindow()'), 'createPetWindow 必须保留');
  assert.ok(WINDOWS_SOURCE.includes('sendToPanel'), '既有面板路由应保持原样');
  assert.ok(!WINDOWS_SOURCE.includes('PVP_EVENT'), 'main/windows.js 不得为 PVP_EVENT 改路由');
});

test('PERF-SAFE-2 renderer/pet/** 保持零 innerHTML、零内联 style 标签（CSP 与既有静态测试）', () => {
  assert.ok(!PET_SOURCE.includes('innerHTML'), 'pet.js 不得使用 innerHTML');
  assert.ok(!PET_SOURCE.includes('outerHTML'), 'pet.js 不得使用 outerHTML');
  assert.ok(!PET_SOURCE.includes('document.write'), 'pet.js 不得使用 document.write');
  // 动态样式只允许走 style.setProperty / removeProperty（applyImageStyle 的既有做法）。
  assert.ok(!/<style[\s>]/.test(PET_SOURCE), 'pet.js 不得插入 <style> 标签');
  assert.ok(!/setAttribute\(\s*['"]style['"]/.test(PET_SOURCE), 'pet.js 不得用 setAttribute 写内联 style');
  assert.ok(!PET_SOURCE.includes('insertAdjacentHTML'), 'pet.js 不得使用 insertAdjacentHTML');
});

test('PERF-SAFE-3 穿透判定不得新增请求通道（IPC 总量契约）', () => {
  // v3.7.1：新增 2 个**推送**通道（pet:passthrough-refresh、updater:event）+
  // 1 个更新请求通道（updater:action）。推送通道不在 ipc.registerAll 的 handle 注册里，
  // 因此不增加请求面；请求面只多了 1 个白名单动作通道。
  assert.equal(Object.values(constants.IPC).length, 109, 'IPC 通道总量应为 109（v5.2.0 按键 HUD 推送 +1）（v4.0.0 新增 2 通道 + v4.1.0 壁纸声音 + v4.2.0 接口调试）');
  assert.ok(PET_SOURCE.includes('petMouseIgnore'), '必须复用既有 petMouseIgnore 通道');
  assert.ok(!PET_SOURCE.includes('petMousePass'), '不得新增穿透请求通道');
  // 新增的必须只是推送，不能变成渲染层可主动调用的请求。
  assert.ok(constants.IPC.PET_PASSTHROUGH_REFRESH, '必须有 passthrough-refresh 通道');
  assert.ok(!/invoke\(\s*IPC\.PET_PASSTHROUGH_REFRESH/.test(PET_SOURCE),
    '渲染层不得主动 invoke 该通道，它只能由主进程推送');
});

// ───────────────────────── 6. 行为级：真实执行 pet.js 的穿透状态机 ─────────────────────────

/**
 * 构造一个最小 DOM 元素桩。
 * @param {object} [options] 配置
 * @returns {object} 元素桩
 */
function makeStubElement(options = {}) {
  const classes = new Set(options.classes || []);
  const attributes = {};
  const listeners = new Map();
  const styleProps = {};
  const matches = options.matches || (() => false);
  const el = {
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        const next = force === undefined ? !classes.has(name) : force;
        if (next) classes.add(name); else classes.delete(name);
        return next;
      }
    },
    style: {
      setProperty: (key, value) => { styleProps[key] = value; },
      removeProperty: (key) => { delete styleProps[key]; },
      props: styleProps
    },
    setAttribute: (key, value) => { attributes[key] = String(value); },
    getAttribute: (key) => (key in attributes ? attributes[key] : null),
    removeAttribute: (key) => { delete attributes[key]; },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch: (type, event = {}) => {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    // 命中自身即视为「命中可交互选择器」（真实 DOM 的 closest 语义）。
    closest: (selector) => (matches(selector) ? el : null),
    getBoundingClientRect: () => options.rect || { left: 0, top: 0, width: 0, height: 0 },
    focus() {},
    click() {},
    value: '',
    disabled: false,
    offsetWidth: 0,
    clientWidth: 172,
    clientHeight: 152,
    dataset: {},
    textContent: '',
    _classes: classes,
    _listeners: listeners
  };
  return el;
}

/**
 * 在内存中真实执行 pet.js 顶层代码，返回可驱动穿透状态机的句柄。
 *
 * 虚拟时钟 + 虚拟 rAF：可以精确断言「N 次 pointermove 产生几次命中测试 / 几次 IPC」，
 * 以及「变可交互立即生效、变穿透需稳定」的不对称语义。
 * @param {object} [options] 配置
 * @returns {object} 句柄
 */
function createPassThroughHarness(options = {}) {
  const importLine = /^import\s*\{[^}]*\}\s*from\s*['"]\.\.\/shared\/ui\.js['"]\s*;?/m;
  const dynamicImport = /import\(\s*['"]\.\/buddy3d\.js['"]\s*\)/;
  // options.source 用于「反向对照」：把同一份真实源码的某个常量改坏后重跑，
  // 证明断言在参数被改坏时确实会红（否则就是一条「改了参数也绿」的假守护）。
  const source = options.source || PET_SOURCE;
  assert.ok(importLine.test(source), 'pet.js 静态 import 行未找到，行为设施需要更新');
  assert.ok(dynamicImport.test(source), 'pet.js 动态 import 未找到，行为设施需要更新');
  const transformed = source
    .replace(importLine, () => 'const { $, $$, STRINGS, randomPick, unwrap, rgbOf, DEFAULT_PET_NAME, petNameFor, petWelcome } = __qaUi;')
    .replace(dynamicImport, () => '__qaImport3D()');

  let now = options.startAt || 1000000;
  let nextTimerId = 1;
  const timers = [];
  const ignoreCalls = [];
  const elementFromPointCalls = [];
  const errors = [];
  let rafQueue = [];

  const DateStub = { now: () => now };
  const setTimeoutStub = (fn, ms) => {
    const timer = { id: nextTimerId, at: now + (Number(ms) || 0), fn, cleared: false, fired: false, interval: 0 };
    nextTimerId += 1;
    timers.push(timer);
    return timer.id;
  };
  const clearTimeoutStub = (id) => {
    const timer = timers.find((item) => item.id === id);
    if (timer) timer.cleared = true;
  };
  const setIntervalStub = (fn, ms) => {
    const timer = { id: nextTimerId, at: now + (Number(ms) || 0), fn, cleared: false, fired: false, interval: Number(ms) || 0 };
    nextTimerId += 1;
    timers.push(timer);
    return timer.id;
  };
  const clearIntervalStub = clearTimeoutStub;
  const rafStub = (fn) => {
    const handle = nextTimerId;
    nextTimerId += 1;
    rafQueue.push({ handle, fn, cancelled: false });
    return handle;
  };
  const cancelRafStub = (handle) => {
    const entry = rafQueue.find((item) => item.handle === handle);
    if (entry) entry.cancelled = true;
  };

  /** 推进虚拟时钟：先跑到期定时器，再跑 rAF 队列。 */
  function advance(ms, { frames = 1 } = {}) {
    const target = now + ms;
    for (let guard = 0; guard < 500; guard += 1) {
      const due = timers
        .filter((timer) => !timer.cleared && !timer.fired && timer.at <= target)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      due.fired = true;
      try { due.fn(); } catch (error) { errors.push(error); }
      if (due.interval) {
        due.at = now + due.interval;
        due.fired = false;
      }
    }
    now = target;
    for (let i = 0; i < frames; i += 1) {
      const batch = rafQueue;
      rafQueue = [];
      for (const entry of batch) {
        if (entry.cancelled) continue;
        try { entry.fn(now); } catch (error) { errors.push(error); }
      }
    }
  }

  /** 交互判定：options.interactive(x, y) 返回该点是否命中可交互元素。 */
  const interactiveAt = options.interactive || (() => false);
  const docListeners = new Map();
  const bodyStub = makeStubElement();

  const documentStub = {
    querySelector: (selector) => els[selector] || null,
    querySelectorAll: () => [],
    body: bodyStub,
    documentElement: { style: { setProperty() {}, removeProperty() {} } },
    visibilityState: 'visible',
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch: (type, event = {}) => {
      for (const fn of docListeners.get(type) || []) fn(event);
    },
    elementFromPoint: (x, y) => {
      elementFromPointCalls.push({ x, y, at: now });
      return interactiveAt(x, y) ? interactiveStub : transparentStub;
    }
  };

  const interactiveStub = makeStubElement({ matches: () => true });
  const transparentStub = makeStubElement({ matches: () => false });

  const els = {
    '#bubble': makeStubElement(), '#buddy': makeStubElement(), '.buddy-shell': makeStubElement(),
    '#buddy-img': makeStubElement(), '#buddy-3d': makeStubElement(), '#buddy-loading': makeStubElement(),
    '#carried-file': makeStubElement(), '#carried-file-icon': makeStubElement(), '#carried-file-name': makeStubElement(),
    '#chomp-fx': makeStubElement(), '#chomp-file': makeStubElement(), '#smash-fx': makeStubElement(),
    '#file-confirm': makeStubElement(), '#file-confirm-phrase': makeStubElement(),
    '#file-confirm-ok': makeStubElement(), '#file-confirm-cancel': makeStubElement()
  };

  const api = {
    petMouseIgnore: (ignore) => {
      ignoreCalls.push({ at: now, ignore: Boolean(ignore) });
      return Promise.resolve({ ok: true, data: { ok: true } });
    },
    themeSet: () => Promise.resolve({ ok: true, data: null }),
    getState: () => Promise.resolve({ ok: true, data: { settings: { appearance: { type: '2d', skin: 'rich-cat', model: '' } } } }),
    dragStart: () => Promise.resolve({ ok: true }),
    dragEnd: () => Promise.resolve({ ok: true, data: { snapped: false } }),
    restore: () => Promise.resolve({ ok: true }),
    onThemeChanged() {}, onFileInteraction() {}, onRemind() {}, onPetEmote() {}, onAppearanceChanged() {}
  };
  const windowStub = { buddyAPI: api, addEventListener() {} };

  const uiStub = {
    $: (selector) => documentStub.querySelector(selector),
    $$: () => [],
    STRINGS: { PET_LINES: ['a', 'b'] },
    randomPick: (items) => items[0],
    unwrap: async (promise) => {
      const result = await promise;
      return result && result.ok ? { ok: true, data: result.data } : { ok: false, error: { message: 'stub' } };
    },
    rgbOf: () => '0, 0, 0',
    DEFAULT_PET_NAME: 'Buddy',
    petNameFor: () => 'Buddy',
    petWelcome: () => '欢迎'
  };

  const run = new Function(
    'document', 'window', 'Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'requestAnimationFrame', 'cancelAnimationFrame',
    '__qaUi', '__qaImport3D', transformed
  );
  run(documentStub, windowStub, DateStub, setTimeoutStub, clearTimeoutStub, setIntervalStub, clearIntervalStub,
    rafStub, cancelRafStub, uiStub, () => new Promise(() => {}));

  return {
    ignoreCalls,
    elementFromPointCalls,
    errors,
    advance,
    /** 派发一次 document 级 pointermove。 */
    move: (x, y) => documentStub.dispatch('pointermove', { clientX: x, clientY: y }),
    /** 派发一次 document 级 pointerleave。 */
    leave: () => documentStub.dispatch('pointerleave', {}),
    now: () => now,
    pendingRaf: () => rafQueue.filter((entry) => !entry.cancelled).length
  };
}

/**
 * 断言桩环境运行期间没有吞掉任何异常（否则「零 IPC」可能是异常导致的假通过）。
 * @param {object} h 句柄
 * @returns {void}
 */
function assertNoHarnessErrors(h) {
  assert.equal(h.errors.length, 0,
    `桩环境执行期间出现异常：${h.errors.map((error) => error && error.stack ? error.stack : String(error)).join('\n')}`);
}

test('PERF-BEHAVE-1 启动稳定期内不下发穿透（窗口刚创建时不来回翻转）', () => {
  const h = createPassThroughHarness({ startAt: 1000000, interactive: () => false });
  // 稳定期 700ms 内持续在透明区移动：不得下发任何穿透 IPC。
  for (let i = 0; i < 40; i += 1) {
    h.move(3, 3);
    h.advance(16, { frames: 1 });
  }
  assertNoHarnessErrors(h);
  assert.equal(h.ignoreCalls.length, 0,
    `启动稳定期内不得下发穿透 IPC（实际 ${h.ignoreCalls.length} 次）`);
});

test('PERF-BEHAVE-2 高频抖动不得造成穿透翻转风暴（旧实现每次移动都可能翻转）', () => {
  const h = createPassThroughHarness({ startAt: 1000000, interactive: (x) => x > 100 });
  // 先过启动稳定期。
  h.move(200, 100);
  h.advance(900, { frames: 2 });
  const baseline = h.ignoreCalls.length;
  const efpBaseline = h.elementFromPointCalls.length;

  // 真实鼠标移动远密于帧率：每帧派发 8 个事件，共 40 帧 = 320 个事件，
  // 在「可交互」与「透明」之间逐次交替 —— 最坏情况的边界抖动。
  const EVENTS_PER_FRAME = 8;
  const FRAMES = 40;
  for (let frame = 0; frame < FRAMES; frame += 1) {
    for (let i = 0; i < EVENTS_PER_FRAME; i += 1) {
      h.move((frame * EVENTS_PER_FRAME + i) % 2 === 0 ? 200 : 3, 100);
    }
    h.advance(16, { frames: 1 });
  }
  assertNoHarnessErrors(h);
  const totalEvents = EVENTS_PER_FRAME * FRAMES;
  const flips = h.ignoreCalls.length - baseline;
  const hitTests = h.elementFromPointCalls.length - efpBaseline;
  assert.ok(flips <= 2,
    `${totalEvents} 次边界抖动最多允许 2 次穿透翻转（实际 ${flips} 次）——旧实现会接近 ${totalEvents} 次`);
  // 命中测试必须按帧合并：事件数远多于实际判定次数。
  assert.ok(hitTests <= FRAMES + 2,
    `命中测试必须按帧合并（${totalEvents} 事件 → 实际 ${hitTests} 次，应 ≤ ${FRAMES + 2}）`);
});

test('PERF-BEHAVE-3 停在透明区足够久必须收敛为穿透（功能不得失效）', () => {
  const h = createPassThroughHarness({ startAt: 1000000, interactive: (x) => x > 100 });
  h.move(200, 100);
  h.advance(900, { frames: 2 });
  assertNoHarnessErrors(h);
  const baseline = h.ignoreCalls.length;

  // 移到透明区并停住：稳定期过后必须翻成穿透。
  h.move(3, 100);
  for (let i = 0; i < 20; i += 1) h.advance(16, { frames: 1 });
  const after = h.ignoreCalls.slice(baseline);
  assertNoHarnessErrors(h);
  assert.ok(after.length >= 1, '停在透明区必须最终下发穿透');
  assert.equal(after[after.length - 1].ignore, true, '最终状态必须是「穿透」');
});

test('PERF-BEHAVE-4 移回角色上必须立即变回可交互（不得吞掉用户点击）', () => {
  const h = createPassThroughHarness({ startAt: 1000000, interactive: (x) => x > 100 });
  // 先进入穿透状态。
  h.move(3, 100);
  for (let i = 0; i < 60; i += 1) h.advance(16, { frames: 1 });
  assertNoHarnessErrors(h);
  assert.equal(h.ignoreCalls[h.ignoreCalls.length - 1].ignore, true, '前置：应已处于穿透状态');
  const baseline = h.ignoreCalls.length;

  // 移回角色上：必须在同一帧内立即下发「不穿透」，不能等去抖。
  h.move(200, 100);
  h.advance(16, { frames: 1 });
  const after = h.ignoreCalls.slice(baseline);
  assertNoHarnessErrors(h);
  assert.equal(after.length, 1, `移回角色必须立即下发 1 次（实际 ${after.length} 次）`);
  assert.equal(after[0].ignore, false, '移回角色必须立即变回「不穿透」');
});

test('PERF-BEHAVE-5 pointerleave 走去抖路径，不直接下发穿透', () => {
  const h = createPassThroughHarness({ startAt: 1000000, interactive: (x) => x > 100 });
  h.move(200, 100);
  h.advance(900, { frames: 2 });
  const baseline = h.ignoreCalls.length;

  h.leave();
  // 离开后立刻读：不得已经下发（必须走去抖）。
  assert.equal(h.ignoreCalls.length, baseline, 'pointerleave 不得立即下发穿透 IPC');
  // 稳定期过后才下发。
  for (let i = 0; i < 20; i += 1) h.advance(16, { frames: 1 });
  const after = h.ignoreCalls.slice(baseline);
  assertNoHarnessErrors(h);
  assert.ok(after.length >= 1, '离开窗口后必须最终恢复穿透');
  assert.equal(after[after.length - 1].ignore, true, '离开窗口后最终状态必须是「穿透」');
});

test('PERF-BEHAVE-6 状态未变时绝不重复下发 IPC', () => {
  const h = createPassThroughHarness({ startAt: 1000000, interactive: (x) => x > 100 });
  // 一直停在角色上：始终是「不穿透」，初始状态也是「不穿透」→ 零 IPC。
  for (let i = 0; i < 200; i += 1) {
    h.move(200, 100);
    h.advance(16, { frames: 1 });
  }
  assertNoHarnessErrors(h);
  assert.equal(h.ignoreCalls.length, 0,
    `状态未变时不得下发任何穿透 IPC（实际 ${h.ignoreCalls.length} 次）`);
});

// ───────────────────────── 7. 去抖参数的行为级守护 ─────────────────────────
//
// 背景（QA 变异测试 M12）：把 PASS_THROUGH_SETTLE_MS 从 70 改成 0（去抖完全失效）后，
// 本文件原有断言**全部仍然通过** —— 覆盖缺口。
// 根因：PERF-BEHAVE-2 的「320 次边界抖动」事件序列每帧最后一个事件恒定落在透明区，
// 场景退化成「不抖」，所以去掉抖也能过。
//
// QA 的消融实验证明 70ms 去抖在 **32–64ms 停留带**把翻转从 23–47 次压到 0 次，
// 而现有断言一条都没覆盖这个区间。这里专门补上该区间的压测，并附反向对照。

/** 有效去抖区间（毫秒）：低于 16ms 基本等于没有去抖，高于 100ms 会明显延迟穿透。 */
const SETTLE_MIN_MS = 16;
const SETTLE_MAX_MS = 100;

/**
 * 读取 pet.js 里 PASS_THROUGH_SETTLE_MS 的当前声明值。
 * @returns {number} 声明值
 */
function readSettleMs() {
  const match = PET_SOURCE.match(/const PASS_THROUGH_SETTLE_MS = (\d+);/);
  assert.ok(match, '未找到 `const PASS_THROUGH_SETTLE_MS = <数字>;` 声明');
  return Number(match[1]);
}

/**
 * 构造一份把 PASS_THROUGH_SETTLE_MS 改成指定值的真实源码副本（仅用于反向对照）。
 * @param {number} value 目标值
 * @returns {string} 改写后的源码
 */
function sourceWithSettleMs(value) {
  const re = /const PASS_THROUGH_SETTLE_MS = \d+;/;
  assert.ok(re.test(PET_SOURCE), '未找到 PASS_THROUGH_SETTLE_MS 声明，反向对照无法构造');
  return PET_SOURCE.replace(re, `const PASS_THROUGH_SETTLE_MS = ${Number(value)};`);
}

/**
 * 在「角色 / 透明区」之间交替，每个状态停留 dwellMs（逐帧推进 16ms）。
 *
 * 关键点：与 PERF-BEHAVE-2 不同，这里**每个状态都真实停留 dwellMs**，
 * 且交替发生在两次停留之间 —— 正是去抖需要压制的那类抖动。
 * @param {object} h 句柄
 * @param {number} dwellMs 单个状态的停留时长
 * @param {number} cycles 交替轮数
 * @returns {number} 期间新增的穿透 IPC 翻转次数
 */
function runDwellJitter(h, dwellMs, cycles) {
  const baseline = h.ignoreCalls.length;
  const framesPerDwell = Math.max(1, Math.round(dwellMs / 16));
  for (let i = 0; i < cycles; i += 1) {
    for (const onBuddy of [true, false]) {
      h.move(onBuddy ? 200 : 3, 100);
      // 逐帧推进，让每次提交的时间戳真实递增（不能一次性 advance 跳到末尾）。
      for (let f = 0; f < framesPerDwell; f += 1) h.advance(16, { frames: 1 });
    }
  }
  assertNoHarnessErrors(h);
  return h.ignoreCalls.length - baseline;
}

/**
 * 建一个已过启动稳定期、处于「停在角色上」初始态的 harness。
 * @param {object} [options] 额外配置
 * @returns {object} 句柄
 */
function createSettledHarness(options = {}) {
  const h = createPassThroughHarness({ startAt: 1000000, interactive: (x) => x > 100, ...options });
  h.move(200, 100);
  h.advance(900, { frames: 2 });
  assertNoHarnessErrors(h);
  return h;
}

test('PERF-DEBOUNCE-1 PASS_THROUGH_SETTLE_MS 必须处于有效去抖区间', () => {
  const value = readSettleMs();
  assert.ok(value >= SETTLE_MIN_MS && value <= SETTLE_MAX_MS,
    `PASS_THROUGH_SETTLE_MS 必须在 [${SETTLE_MIN_MS}, ${SETTLE_MAX_MS}] 内（实际 ${value}）—— `
    + '设为 0 即去抖完全失效，鼠标在角色边缘抖动会重新变成穿透翻转风暴');
  // 与文档化的设计值一致，避免有人随手改成「看起来差不多」的值。
  assert.equal(value, 70, '去抖稳定期应为 70ms（设计值）');
});

test('PERF-DEBOUNCE-2 32–64ms 停留带抖动：去抖必须把翻转压到 0', () => {
  // 32 / 48 / 64ms 三个停留点都落在 QA 消融实验证明的「有效带」内。
  for (const dwellMs of [32, 48, 64]) {
    const h = createSettledHarness();
    const flips = runDwellJitter(h, dwellMs, 20);
    assert.equal(flips, 0,
      `每状态停留 ${dwellMs}ms 交替 20 轮应 0 次穿透翻转（实际 ${flips} 次）—— `
      + '去抖失效时这里会是几十次翻转');
  }
});

test('PERF-DEBOUNCE-3 反向对照：同一场景在 PASS_THROUGH_SETTLE_MS=0 时必须产生翻转', () => {
  // 这是防「改了参数也绿」的关键：证明 PERF-DEBOUNCE-2 真的在测去抖，
  // 而不是测了一个与去抖无关的恒真条件。
  for (const dwellMs of [32, 48, 64]) {
    const h = createSettledHarness({ source: sourceWithSettleMs(0) });
    const flips = runDwellJitter(h, dwellMs, 20);
    assert.ok(flips > 0,
      `反向对照失败：PASS_THROUGH_SETTLE_MS=0 时停留 ${dwellMs}ms 交替 20 轮应产生翻转`
      + `（实际 ${flips} 次）—— 若为 0 说明 PERF-DEBOUNCE-2 没有真正压测去抖`);
    assert.ok(flips >= 10,
      `反向对照强度不足：PASS_THROUGH_SETTLE_MS=0 时应接近每轮 2 次翻转`
      + `（实际仅 ${flips} 次）`);
  }
});

test('PERF-DEBOUNCE-4 去抖不得吃掉正常穿透：停留足够久仍必须收敛', () => {
  // 反向保护：把去抖误当成「永不下发穿透」同样是缺陷。
  const h = createSettledHarness();
  const baseline = h.ignoreCalls.length;
  h.move(3, 100);
  // 停留 200ms（> SETTLE_MAX_MS），必须最终下发穿透。
  for (let f = 0; f < 14; f += 1) h.advance(16, { frames: 1 });
  const after = h.ignoreCalls.slice(baseline);
  assertNoHarnessErrors(h);
  assert.ok(after.length >= 1, '去抖不得让穿透永不下发');
  assert.equal(after[after.length - 1].ignore, true, '最终状态必须是「穿透」');
  // 且收敛后不得继续抖动：再停 200ms 不应再产生新的翻转。
  const settledAt = h.ignoreCalls.length;
  for (let f = 0; f < 14; f += 1) h.advance(16, { frames: 1 });
  assert.equal(h.ignoreCalls.length, settledAt, '收敛后不得继续翻转');
});


test('PERF-BOOST-DRAG-1 悬浮球贴边必须用固定逻辑尺寸，不得读漂移的 getBounds()', () => {
  // v3.8.9 实测：150% 缩放下每次 setPosition 都让无边框透明窗宽度 +1 DIP，
  // 拖动几十帧后窗口从 72 膨胀到 140+，向右拖会提前卡在离屏幕边缘很远的位置。
  const src = WINDOWS_SOURCE;
  assert.ok(/const BOOST_BALL_SIZE\s*=\s*72/.test(src),
    '必须定义与页面 CSS 一致的固定逻辑尺寸 72');
  assert.ok(/boostBallWindow\.setMinimumSize\(BOOST_BALL_SIZE, BOOST_BALL_SIZE\)/.test(src)
    && /boostBallWindow\.setMaximumSize\(BOOST_BALL_SIZE, BOOST_BALL_SIZE\)/.test(src),
    '悬浮球窗口必须用 min/max size 锁死尺寸');
  assert.ok(/workArea\.x \+ workArea\.width - BOOST_BALL_SIZE/.test(src),
    '右边界 clamp 必须使用固定尺寸，不得使用 getBounds().width');
  assert.ok(/safeSetPosition\(ball, nextX, nextY, 'boostDrag', BOOST_BALL_SIZE\)/.test(src),
    '拖拽每次写入位置时必须同时锁死 72×72');
  assert.ok(/const size = typeof fixedSize === 'object' \? fixedSize : \{ width: fixedSize, height: fixedSize \}/.test(src),
    'fixedSize 既支持正方形数字，也支持宽高独立的对象（延迟悬浮条 132×34）');
  assert.ok(/win\.setBounds\(\{ x: nx, y: ny, width: size\.width, height: size\.height \}\)/.test(src),
    'safeSetPosition 收到 fixedSize 时必须走 setBounds，避免 setPosition 的 DPI 取整漂移');
});

test('PERF-BOOST-DRAG-1 悬浮球贴边必须用固定逻辑尺寸，不得读漂移的 getBounds()', () => {
  // v3.8.9 实测：150% 缩放下每次 setPosition 都让无边框透明窗宽度 +1 DIP，
  // 拖动几十帧后窗口从 72 膨胀到 140+，向右拖会提前卡在离屏幕边缘很远的位置。
  const src = WINDOWS_SOURCE;
  assert.ok(/const BOOST_BALL_SIZE\s*=\s*72/.test(src),
    '必须定义与页面 CSS 一致的固定逻辑尺寸 72');
  assert.ok(/boostBallWindow\.setMinimumSize\(BOOST_BALL_SIZE, BOOST_BALL_SIZE\)/.test(src)
    && /boostBallWindow\.setMaximumSize\(BOOST_BALL_SIZE, BOOST_BALL_SIZE\)/.test(src),
    '悬浮球窗口必须用 min/max size 锁死尺寸');
  assert.ok(/workArea\.x \+ workArea\.width - BOOST_BALL_SIZE/.test(src),
    '右边界 clamp 必须使用固定尺寸，不得使用 getBounds().width');
  assert.ok(/safeSetPosition\(ball, nextX, nextY, 'boostDrag', BOOST_BALL_SIZE\)/.test(src),
    '拖拽每次写入位置时必须同时锁死 72×72');
  assert.ok(/const size = typeof fixedSize === 'object' \? fixedSize : \{ width: fixedSize, height: fixedSize \}/.test(src),
    'fixedSize 既支持正方形数字，也支持宽高独立的对象（延迟悬浮条 132×34）');
  assert.ok(/win\.setBounds\(\{ x: nx, y: ny, width: size\.width, height: size\.height \}\)/.test(src),
    'safeSetPosition 收到 fixedSize 时必须走 setBounds，避免 setPosition 的 DPI 取整漂移');
});
