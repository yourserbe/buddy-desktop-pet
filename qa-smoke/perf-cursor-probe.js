'use strict';

/**
 * 性能 / 光标验证探针（CDP）。
 *
 * 观测项：
 *  1. 启动后 pointermove 期间 document.elementFromPoint 的调用次数（应远小于事件数）；
 *  2. petMouseIgnore IPC 下发次数（应只在状态真正翻转时出现）；
 *  3. 穿透状态是否正确收敛（移到角色上=可交互，移到透明区=穿透）。
 *
 * 用法：node qa-smoke/perf-cursor-probe.js [port]
 */

const WebSocket = require('ws');

const PORT = Number(process.argv[2]) || 9333;
const ENDPOINT = `http://127.0.0.1:${PORT}/json/list`;

/**
 * 拉取 CDP 目标列表。
 * @returns {Promise<object[]>} 目标数组
 */
async function listTargets() {
  const response = await fetch(ENDPOINT);
  return response.json();
}

/**
 * 建立一个极简 CDP 会话。
 * @param {string} wsUrl 目标 websocket 地址
 * @returns {Promise<{send: Function, close: Function}>} 会话句柄
 */
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    socket.on('open', () => resolve({
      send: (method, params = {}) => new Promise((res, rej) => {
        const id = nextId;
        nextId += 1;
        pending.set(id, { res, rej });
        socket.send(JSON.stringify({ id, method, params }));
      }),
      close: () => socket.close()
    }));
    socket.on('error', reject);
    socket.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (!msg.id || !pending.has(msg.id)) return;
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
    });
  });
}

/**
 * 在页面里执行表达式并取回 JSON 结果。
 * @param {object} cdp 会话
 * @param {string} expression 表达式
 * @returns {Promise<any>} 结果
 */
async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (result.exceptionDetails) {
    throw new Error(`页面执行失败: ${result.exceptionDetails.text} ${result.exceptionDetails.exception && result.exceptionDetails.exception.description || ''}`);
  }
  return result.result.value;
}

(async () => {
  const targets = await listTargets();
  const pet = targets.find((t) => t.url && t.url.includes('pet.html'));
  if (!pet) throw new Error(`未找到桌宠窗目标，实际目标：${targets.map((t) => t.url).join(', ')}`);

  const cdp = await connect(pet.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  // ── 0. 重载页面，确保加载的是当前源码的 pet.js；并在文档最早期装探针 ──
  // 用 Page.addScriptToEvaluateOnNewDocument 在 pet.js 之前包住 petMouseIgnore，
  // 这样启动阶段的每一次穿透翻转都能被完整记录（旧实现最容易在这里抖动）。
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      window.__probe = { elementFromPointCalls: 0, ignoreCalls: [], events: 0 };
      const origEfp = Document.prototype.elementFromPoint;
      Document.prototype.elementFromPoint = function (...args) {
        window.__probe.elementFromPointCalls += 1;
        return origEfp.apply(this, args);
      };
      // buddyAPI 由 preload 的 contextBridge 注入；用 defineProperty 拦截首次赋值。
      let api;
      const wrap = (target) => {
        if (!target || typeof target.petMouseIgnore !== 'function' || target.__wrapped) return;
        const orig = target.petMouseIgnore;
        try {
          Object.defineProperty(target, 'petMouseIgnore', {
            configurable: true,
            writable: true,
            value: function (arg) {
              window.__probe.ignoreCalls.push({ t: Math.round(performance.now()), ignore: Boolean(arg) });
              return orig.call(target, arg);
            }
          });
          target.__wrapped = true;
        } catch (error) { window.__probe.wrapError = String(error && error.message); }
      };
      Object.defineProperty(window, 'buddyAPI', {
        configurable: true,
        get() { return api; },
        set(value) { api = value; wrap(value); }
      });
    })();`
  });
  await cdp.send('Page.reload', { ignoreCache: true });
  // 等页面与 getState 全部就绪，并让启动稳定期（700ms）走完。
  await new Promise((resolve) => setTimeout(resolve, 2500));

  const startup = await evaluate(cdp, `({
    readyState: document.readyState,
    hasBuddy: Boolean(document.querySelector('#buddy')),
    ignoreCallsDuringStartup: window.__probe.ignoreCalls.slice(),
    elementFromPointDuringStartup: window.__probe.elementFromPointCalls
  })`);
  console.log('[探针] 启动阶段（重载后 2.5s 内）:');
  console.log('  readyState              :', startup.readyState, '| #buddy 存在:', startup.hasBuddy);
  console.log('  elementFromPoint 调用   :', startup.elementFromPointDuringStartup);
  console.log('  petMouseIgnore IPC 次数 :', startup.ignoreCallsDuringStartup.length,
    JSON.stringify(startup.ignoreCallsDuringStartup));

  // ── 2. 在窗口内来回移动指针：跨角色边界抖动（最坏情况）──
  const burst = await evaluate(cdp, `(async () => {
    const buddy = document.querySelector('#buddy');
    const rect = buddy.getBoundingClientRect();
    const cx = Math.round(rect.left + rect.width / 2);
    const cy = Math.round(rect.top + rect.height / 2);
    const cornerX = 3;
    const cornerY = 3;
    const before = { efp: window.__probe.elementFromPointCalls, ignore: window.__probe.ignoreCalls.length };
    const events = 600;
    // 600 次移动，在「角色中心」与「透明角落」之间来回抖动，模拟真实高频鼠标移动。
    for (let i = 0; i < events; i += 1) {
      const onBuddy = i % 2 === 0;
      const x = onBuddy ? cx : cornerX;
      const y = onBuddy ? cy : cornerY;
      document.dispatchEvent(new PointerEvent('pointermove', {
        clientX: x, clientY: y, bubbles: true, pointerType: 'mouse'
      }));
      // 每 8 个事件让出一帧，模拟真实的帧节拍。
      if (i % 8 === 7) await new Promise((r) => requestAnimationFrame(() => r()));
    }
    await new Promise((r) => setTimeout(r, 400));
    return {
      events,
      buddyRect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
      elementFromPointBefore: before.efp,
      elementFromPointAfter: window.__probe.elementFromPointCalls,
      ignoreCallsBefore: before.ignore,
      ignoreCallsAfter: window.__probe.ignoreCalls.length,
      ignoreCalls: window.__probe.ignoreCalls.slice(-20)
    };
  })()`);
  console.log('[探针] 600 次抖动移动结果:');
  console.log('  指针事件数        :', burst.events);
  console.log('  elementFromPoint  :', burst.elementFromPointBefore, '→', burst.elementFromPointAfter,
    `（新增 ${burst.elementFromPointAfter - burst.elementFromPointBefore}）`);
  console.log('  petMouseIgnore IPC:', burst.ignoreCallsBefore, '→', burst.ignoreCallsAfter,
    `（新增 ${burst.ignoreCallsAfter - burst.ignoreCallsBefore}）`);
  console.log('  最近 IPC 记录     :', JSON.stringify(burst.ignoreCalls));

  // ── 3. 收敛性：停在角色上 / 停在透明区，状态必须正确 ──
  const settle = await evaluate(cdp, `(async () => {
    const buddy = document.querySelector('#buddy');
    const rect = buddy.getBoundingClientRect();
    const probe = window.__probe;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const move = (x, y) => document.dispatchEvent(new PointerEvent('pointermove', {
      clientX: x, clientY: y, bubbles: true, pointerType: 'mouse'
    }));
    const snap = () => probe.ignoreCalls.length ? probe.ignoreCalls[probe.ignoreCalls.length - 1].ignore : null;

    // 停在角色上 → 必须是「不穿透」（可点击）。
    move(Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2));
    await wait(500);
    const onBuddy = snap();

    // 停在透明角落 → 必须翻成「穿透」。
    move(3, 3);
    await wait(500);
    const onTransparent = snap();

    // 再回到角色上 → 必须立刻变回「不穿透」（不吞点击）。
    const beforeReturn = probe.ignoreCalls.length;
    move(Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2));
    await wait(120);
    const backOnBuddy = snap();
    const returnLatencyCalls = probe.ignoreCalls.length - beforeReturn;

    return { onBuddy, onTransparent, backOnBuddy, returnLatencyCalls };
  })()`);
  console.log('[探针] 收敛性:', JSON.stringify(settle));

  // ── 4. 快捷栏 / 气泡 是否仍算可交互（既有行为不得回归）──
  const interactive = await evaluate(cdp, `(async () => {
    const probe = window.__probe;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const move = (x, y) => document.dispatchEvent(new PointerEvent('pointermove', {
      clientX: x, clientY: y, bubbles: true, pointerType: 'mouse'
    }));
    const snap = () => probe.ignoreCalls.length ? probe.ignoreCalls[probe.ignoreCalls.length - 1].ignore : null;
    const result = {};
    for (const selector of ['.quick-bar', '#buddy']) {
      const el = document.querySelector(selector);
      if (!el) { result[selector] = 'missing'; continue; }
      const r = el.getBoundingClientRect();
      move(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
      await wait(400);
      result[selector] = snap() === false ? 'interactive' : 'ignored(' + String(snap()) + ')';
    }
    return result;
  })()`);
  console.log('[探针] 可交互区域:', JSON.stringify(interactive));

  // ── 5. 拖拽节拍（主进程常量，渲染层不可见，用静态值佐证）──
  const constants = require('../main/constants');
  console.log('[探针] DRAG_TICK_MS =', constants.DRAG_TICK_MS,
    `(区间 ${constants.DRAG_TICK_MIN_MS}–${constants.DRAG_TICK_MAX_MS})`);

  cdp.close();
  console.log('[探针] 完成');
})().catch((error) => {
  console.error('[探针] 失败:', error && error.stack ? error.stack : error);
  process.exit(1);
});
