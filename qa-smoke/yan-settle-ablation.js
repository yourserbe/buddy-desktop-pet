'use strict';

/**
 * QA 独立取证：验证 70ms 去抖（PASS_THROUGH_SETTLE_MS）在「慢速边界抖动」下是否真的起作用，
 * 以及现有测试是否覆盖该行为。
 *
 * 场景：每隔 N 帧在角色 / 透明区之间切换一次（N = 2/3/4/6/8 帧，即 32/48/64/96/128ms）。
 */

const fs = require('node:fs');
const path = require('node:path');

function buildHarness(sourcePath) {
  const PET_SOURCE = fs.readFileSync(sourcePath, 'utf8');
  const importLine = /^import\s*\{[^}]*\}\s*from\s*['"]\.\.\/shared\/ui\.js['"]\s*;?/m;
  const dynamicImport = /import\(\s*['"]\.\/buddy3d\.js['"]\s*\)/;
  const transformed = PET_SOURCE
    .replace(importLine, () => 'const { $, $$, STRINGS, randomPick, unwrap, rgbOf, DEFAULT_PET_NAME, petNameFor, petWelcome } = __qaUi;')
    .replace(dynamicImport, () => '__qaImport3D()');

  let now = 1000000;
  let nextId = 1;
  const timers = [];
  const ignoreCalls = [];
  const errors = [];
  let rafQueue = [];

  const setTimeoutStub = (fn, ms) => {
    const t = { id: nextId++, at: now + (Number(ms) || 0), fn, cleared: false, fired: false, interval: 0 };
    timers.push(t);
    return t.id;
  };
  const clearTimeoutStub = (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; };
  const setIntervalStub = (fn, ms) => {
    const t = { id: nextId++, at: now + (Number(ms) || 0), fn, cleared: false, fired: false, interval: Number(ms) || 0 };
    timers.push(t);
    return t.id;
  };
  const rafStub = (fn) => { const h = nextId++; rafQueue.push({ handle: h, fn, cancelled: false }); return h; };
  const cancelRafStub = (h) => { const e = rafQueue.find((x) => x.handle === h); if (e) e.cancelled = true; };

  function advance(ms, { frames = 1 } = {}) {
    const target = now + ms;
    for (let g = 0; g < 2000; g += 1) {
      const due = timers.filter((t) => !t.cleared && !t.fired && t.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at; due.fired = true;
      try { due.fn(); } catch (e) { errors.push(e); }
      if (due.interval) { due.at = now + due.interval; due.fired = false; }
    }
    now = target;
    for (let i = 0; i < frames; i += 1) {
      const batch = rafQueue; rafQueue = [];
      for (const entry of batch) { if (entry.cancelled) continue; try { entry.fn(now); } catch (e) { errors.push(e); } }
    }
  }

  const docListeners = new Map();
  function stubEl(matches) {
    const el = {
      classList: { add() {}, remove() {}, contains: () => false, toggle: () => false },
      style: { setProperty() {}, removeProperty() {} },
      setAttribute() {}, getAttribute: () => null, removeAttribute() {},
      addEventListener() {}, focus() {}, click() {},
      closest: (s) => (matches(s) ? el : null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
      value: '', disabled: false, offsetWidth: 0, clientWidth: 172, clientHeight: 152, dataset: {}, textContent: ''
    };
    return el;
  }
  const interactiveStub = stubEl(() => true);
  const transparentStub = stubEl(() => false);
  const els = {};
  for (const sel of ['#bubble', '#buddy', '.buddy-shell', '#buddy-img', '#buddy-3d', '#buddy-loading',
    '#carried-file', '#carried-file-icon', '#carried-file-name', '#chomp-fx', '#chomp-file',
    '#smash-fx', '#file-confirm', '#file-confirm-phrase', '#file-confirm-ok', '#file-confirm-cancel']) els[sel] = stubEl(() => false);

  const documentStub = {
    querySelector: (s) => els[s] || null,
    querySelectorAll: () => [],
    body: stubEl(() => false),
    documentElement: { style: { setProperty() {}, removeProperty() {} } },
    visibilityState: 'visible',
    addEventListener: (type, fn) => { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn); },
    dispatch: (type, ev = {}) => { for (const fn of docListeners.get(type) || []) fn(ev); },
    elementFromPoint: (x) => (x > 100 ? interactiveStub : transparentStub)
  };
  const api = {
    petMouseIgnore: (ignore) => { ignoreCalls.push({ at: now, ignore: Boolean(ignore) }); return Promise.resolve({ ok: true, data: { ok: true } }); },
    themeSet: () => Promise.resolve({ ok: true, data: null }),
    getState: () => Promise.resolve({ ok: true, data: { settings: { appearance: { type: '2d', skin: 'rich-cat', model: '' } } } }),
    dragStart: () => Promise.resolve({ ok: true }),
    dragEnd: () => Promise.resolve({ ok: true, data: { snapped: false } }),
    restore: () => Promise.resolve({ ok: true }),
    onThemeChanged() {}, onFileInteraction() {}, onRemind() {}, onPetEmote() {}, onAppearanceChanged() {}
  };
  const uiStub = {
    $: (s) => documentStub.querySelector(s), $$: () => [],
    STRINGS: { PET_LINES: ['a', 'b'] }, randomPick: (i) => i[0],
    unwrap: async (p) => { const r = await p; return r && r.ok ? { ok: true, data: r.data } : { ok: false, error: { message: 's' } }; },
    rgbOf: () => '0, 0, 0', DEFAULT_PET_NAME: 'Buddy', petNameFor: () => 'Buddy', petWelcome: () => '欢迎'
  };
  const run = new Function('document', 'window', 'Date', 'setTimeout', 'clearTimeout', 'setInterval',
    'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', '__qaUi', '__qaImport3D', transformed);
  run(documentStub, { buddyAPI: api, addEventListener() {} }, { now: () => now },
    setTimeoutStub, clearTimeoutStub, setIntervalStub, clearTimeoutStub, rafStub, cancelRafStub, uiStub, () => new Promise(() => {}));

  return { ignoreCalls, errors, advance, move: (x, y) => documentStub.dispatch('pointermove', { clientX: x, clientY: y }) };
}

function runScenario(sourcePath, holdFrames, totalFrames) {
  const h = buildHarness(sourcePath);
  h.move(200, 100);
  h.advance(900, { frames: 2 });
  const base = h.ignoreCalls.length;
  for (let f = 0; f < totalFrames; f += 1) {
    const onBuddy = Math.floor(f / holdFrames) % 2 === 0;
    h.move(onBuddy ? 200 : 3, 100);
    h.advance(16, { frames: 1 });
  }
  return { flips: h.ignoreCalls.length - base, errors: h.errors.length };
}

const REAL = path.resolve(__dirname, '..', 'renderer/pet/pet.js');
const NOSETTLE = path.resolve(__dirname, 'yan-petjs-nosettle.js');

const rows = [];
for (const hold of [1, 2, 3, 4, 6, 8, 12]) {
  const real = runScenario(REAL, hold, 96);
  const nosettle = runScenario(NOSETTLE, hold, 96);
  rows.push({
    holdFrames: hold,
    holdMs: hold * 16,
    flipsWith70msSettle: real.flips,
    flipsWith0msSettle: nosettle.flips,
    debounceMatters: real.flips !== nosettle.flips,
    errors: real.errors + nosettle.errors
  });
}

const out = { scenario: '96 帧，每 holdFrames 帧在角色/透明之间切换一次', rows };
fs.writeFileSync(path.join(__dirname, 'yan-settle-ablation.json'), JSON.stringify(out, null, 2), 'utf8');
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
