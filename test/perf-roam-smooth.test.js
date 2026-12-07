'use strict';

/**
 * 自由活动流畅度回归（v3.8.5）。
 *
 * 用户症状：「开启桌宠自由移动，桌面软件全部刷新还很卡；每次打开软件也卡」。
 * 根因链路：
 *   ① 渲染层每帧（60Hz）发 moveBy → 主进程 setPosition。透明 + alwaysOnTop
 *      无边框窗口每次 setPosition 都让 Windows 重合成桌面图层 → 桌面图标刷新 + 卡顿。
 *   ② 行走期间每 500ms 用已失效的窗口内坐标复查穿透 → 偶发 setIgnoreMouseEvents
 *      翻转（系统级窗口属性变更）→ 又是一次桌面重合成，「莫名其妙卡一下」。
 *   ③ 启动前 1.2 秒挤了多个注册表 / 磁盘 I/O 任务与两个透明窗口创建。
 *
 * 本文件覆盖修复后的三道防线：渲染层降频、IPC 层节流累加不丢位移、启动错峰。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

/**
 * 在 electron 桩下加载模块（本机未安装 Electron 二进制）。
 * @param {string} relativePath 相对项目根的模块路径
 * @param {object} electronMock electron 桩
 * @returns {object} 模块导出
 */
function loadWithElectron(relativePath, electronMock) {
  const resolved = require.resolve(path.join(ROOT, relativePath));
  delete require.cache[resolved];
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require(resolved);
  } finally {
    Module._load = originalLoad;
  }
}

/** @returns {{handlers: Map, handle:Function}} 最小 ipcMain 桩 */
function makeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); }
  };
}

/**
 * 虚拟时钟：让节流器的时间行为可确定性断言，无需真实等待。
 * @returns {object} 时钟句柄
 */
function createFakeClock() {
  let nowMs = 1000000;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => nowMs,
    setTimer: (fn, ms) => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { fn, at: nowMs + (Number(ms) || 0) });
      return id;
    },
    clearTimer: (id) => { timers.delete(id); },
    advance: (ms) => {
      const target = nowMs + ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= target) {
          timers.delete(id);
          nowMs = Math.max(nowMs, timer.at);
          timer.fn();
        }
      }
      nowMs = target;
    },
    pendingTimers: () => timers.size
  };
}

// ───────────────────── 1. 节流器行为 ─────────────────────

test('PERF-ROAM-1 间隔内高频位移合并为一次下发，且总位移不丢失', () => {
  const { createMoveThrottler } = require('../main/move-throttle');
  const clock = createFakeClock();
  const calls = [];
  const throttler = createMoveThrottler({
    intervalMs: 48,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    sink: (dx, dy) => calls.push({ dx, dy })
  });

  // 首次调用（lastFlushAt=0）立即下发，避免起步时桌宠"粘住"。
  throttler.push(1, 0.5);
  assert.equal(calls.length, 1, '首次位移必须立即生效');

  // 同一间隔内再来 59 帧：只累积，不再触碰 setPosition。
  for (let i = 0; i < 59; i += 1) throttler.push(1, 0.5);
  assert.equal(calls.length, 1, `60 次高频 push 在 48ms 内最多下发 1 次（实际 ${calls.length}）`);
  assert.deepEqual(throttler.pending(), { x: 59, y: 29.5 }, '未下发的位移必须完整累积');

  clock.advance(48);
  assert.equal(calls.length, 2, '间隔到点必须冲刷一次');
  assert.deepEqual(calls[1], { dx: 59, dy: 29.5 }, '冲刷必须带走全部累积位移，不能丢帧');
  assert.deepEqual(throttler.pending(), { x: 0, y: 0 });
});

test('PERF-ROAM-2 cancel 丢弃待发位移，不会有"幽灵移动"', () => {
  const { createMoveThrottler } = require('../main/move-throttle');
  const clock = createFakeClock();
  const calls = [];
  const throttler = createMoveThrottler({
    intervalMs: 48,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    sink: (dx, dy) => calls.push({ dx, dy })
  });
  throttler.push(1, 1);
  throttler.push(2, 2);
  throttler.cancel();
  assert.deepEqual(throttler.pending(), { x: 0, y: 0 });
  clock.advance(200);
  assert.equal(calls.length, 1, '取消后定时器不得再冲刷');
});

test('PERF-ROAM-3 零位移 / 非法位移不产生任何下发', () => {
  const { createMoveThrottler } = require('../main/move-throttle');
  const clock = createFakeClock();
  const calls = [];
  const throttler = createMoveThrottler({
    intervalMs: 48,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    sink: (dx, dy) => calls.push({ dx, dy })
  });
  throttler.push(0, 0);
  throttler.push(NaN, undefined);
  assert.equal(calls.length, 0);
  assert.equal(clock.pendingTimers(), 0, '无有效位移时不得排队定时器');
});

// ───────────────────── 2. IPC 通道层 ─────────────────────

test('PERF-ROAM-4 WINDOW_MOVE_BY 高频调用经节流后只有少量 moveBy', async () => {
  const ipcMain = makeIpcMain();
  const { IPC } = require('../main/constants');
  const moves = [];
  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    winMgr: {
      send: () => {},
      moveBy: (dx, dy) => { moves.push({ dx, dy }); },
      drop: () => ({}),
      restore: () => {},
      hideToTray: () => {},
      openPanel: () => {}
    },
    store: {
      getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }),
      maskSettings: () => ({ hasKey: false })
    },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }) },
    todos: { list: () => [] },
    ai: { chat: async () => ({}) }
  });

  const invoke = (payload) => ipcMain.handlers.get(IPC.WINDOW_MOVE_BY)({}, payload);

  // 模拟 60Hz 跑一秒：每帧 1px，共 60 次（旧实现会直接打 60 次 setPosition）。
  for (let i = 0; i < 60; i += 1) invoke({ dx: 1, dy: 0.5 });
  const immediate = moves.length;
  assert.ok(immediate <= 2, `同步高频调用期间最多 2 次 moveBy（实际 ${immediate}）`);

  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.ok(moves.length <= 3, `一整秒的位移最多 3 次下发（实际 ${moves.length}）`);
  const totalX = moves.reduce((sum, item) => sum + item.dx, 0);
  const totalY = moves.reduce((sum, item) => sum + item.dy, 0);
  assert.equal(totalX, 60, '水平总位移不得丢失');
  assert.equal(totalY, 30, '垂直总位移不得丢失');
});

// ───────────────────── 3. 静态契约 ─────────────────────

test('PERF-ROAM-5 渲染层散步步长与速度已下调（降频不靠"假装没动"）', () => {
  const js = read('renderer/pet/pet.js');
  const speed = Number(js.match(/const ROAM_SPEED_PX_PER_SEC = (\d+);/)[1]);
  const step = Number(js.match(/const ROAM_MIN_STEP_PX = (\d+);/)[1]);
  assert.ok(speed > 0 && speed <= 50, `散步速度应适度下调（实际 ${speed}px/s）`);
  assert.ok(step >= 4, `单次下发最小位移应 ≥4px（实际 ${step}px）`);
  assert.ok(js.includes('if (roamCarry < ROAM_MIN_STEP_PX) return;'),
    '必须按累计位移阈值下发，不能恢复成每帧 1px');
});

test('PERF-ROAM-6 行走期间不再复查穿透（只在停步时一次）', () => {
  const js = read('renderer/pet/pet.js');
  assert.doesNotMatch(js, /roamPassCheckAt/, '不得保留行走期间的穿透复查计时器');
  const body = js.match(/function roamStep\(now\) \{([\s\S]*?)\n\}/);
  assert.ok(body, '必须能定位 roamStep 函数体');
  const checks = body[1].match(/scheduleMousePassThrough\(\)/g) || [];
  assert.equal(checks.length, 1, '每次 roamStep 只允许一条穿透复查路径');
  // 该路径必须位于「到达目标 / 距离不足」分支，而不是行走途中。
  const stopBranch = body[1].match(/if \(!Number\.isFinite\(distance\) \|\| distance < 2\) \{([\s\S]*?)\n  \}/);
  assert.ok(stopBranch, '必须保留到达目标后的停步分支');
  assert.ok(stopBranch[1].includes('scheduleMousePassThrough()'), '穿透复查必须在停步分支内');
});

test('PERF-ROAM-7 启动重活已移出关键路径并保持错峰上限', () => {
  const index = read('main/index.js');
  const ready = index.match(/app\.whenReady\(\)\.then\(\(\) => \{([\s\S]*?)\n\}\)\.catch/);
  assert.ok(ready, '必须能定位 whenReady 回调体');
  // 只检查「错峰注释」之前的同步关键路径，deferStartup 任务体不算在内。
  const critical = ready[1].split('// —— 以下全部错峰')[0];
  assert.ok(!critical.includes('applyBoostBall();'), '加速球创建不得留在关键路径');
  assert.ok(!critical.includes('restoreCarryOnStartup'), '文件恢复不得留在关键路径');

  assert.ok(/deferStartup\('boost-ball', 80,/.test(index), '加速球必须错峰创建');
  assert.ok(/deferStartup\('restore-carry', 300,/.test(index), '文件恢复必须错峰执行');
  const delays = [...index.matchAll(/deferStartup\('[a-z-]+', (\d+)/g)].map((item) => Number(item[1]));
  assert.ok(delays.length >= 10, `错峰任务数量不足（实际 ${delays.length}）`);
  const fileIndexDelay = Number(index.match(/deferStartup\('file-index', (\d+)/)[1]);
  assert.equal(fileIndexDelay, Math.max(...delays), '文件索引仍是最后一批');
  assert.ok(Math.max(...delays) <= 1500, '错峰总延时仍不得超过 1500ms');
});
