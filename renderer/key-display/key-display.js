/** 按键显示 HUD：键盘高亮 + 左右键 1 秒滚动 CPS。鼠标全程穿透，不挡游戏点击。 */
const hud = document.getElementById('hud');
const topbar = document.getElementById('topbar');
const dragTip = document.getElementById('drag-tip');
const comboEl = document.getElementById('combo');
const modeLabel = document.getElementById('mode-label');
const api = window.buddyAPI;

/** 本地键盘事件兜底（窗口无焦点时主要依赖主进程全局轮询）。 */
const KEY_CODES = {
  Digit1: '1', Digit2: '2', Digit3: '3', Digit4: '4', Digit5: '5',
  Digit6: '6', Digit7: '7', Digit8: '8', Digit9: '9', Digit0: '0',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  KeyQ: 'Q', KeyW: 'W', KeyE: 'E', KeyR: 'R', KeyT: 'T', KeyY: 'Y',
  KeyU: 'U', KeyI: 'I', KeyO: 'O', KeyP: 'P',
  KeyA: 'A', KeyS: 'S', KeyD: 'D', KeyF: 'F', KeyG: 'G', KeyH: 'H',
  KeyJ: 'J', KeyK: 'K', KeyL: 'L', Semicolon: ';', Quote: "'",
  KeyZ: 'Z', KeyX: 'X', KeyC: 'C', KeyV: 'V', KeyB: 'B', KeyN: 'N', KeyM: 'M',
  Comma: ',', Period: '.', Slash: '/',
  ControlLeft: 'Ctrl', ControlRight: 'Ctrl', ShiftLeft: 'Shift', ShiftRight: 'Shift',
  AltLeft: 'Alt', AltRight: 'Alt', Space: 'Space',
  Enter: 'Enter', Escape: 'Esc', Tab: 'Tab', Backspace: 'Bksp',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→'
};

/** 全键模式布局，顺序与主进程 KEY_DEFS 的 label 一致。 */
const FULL_ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', 'Bksp'],
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'", 'Enter'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/', 'Shift'],
  ['Ctrl', 'Alt', 'Space', 'Alt', 'Ctrl', '←', '↓', '↑', '→']
];

const WIDE_KEYS = new Set(['Bksp', 'Enter', 'Shift', 'Ctrl', 'Alt']);
const ARROW_KEYS = new Set(['↑', '↓', '←', '→']);
const fullkey = document.getElementById('fullkey');
for (const row of FULL_ROWS) {
  const rowEl = document.createElement('div');
  rowEl.className = 'frow';
  for (const label of row) {
    const el = document.createElement('div');
    el.className = 'fkey';
    if (WIDE_KEYS.has(label)) el.classList.add('wide');
    if (label === 'Space') el.classList.add('space');
    if (ARROW_KEYS.has(label)) el.classList.add('arrow');
    el.dataset.key = label;
    el.textContent = label;
    rowEl.appendChild(el);
  }
  fullkey.appendChild(rowEl);
}

const held = Object.create(null);
const keyEls = Object.create(null);
let keyCount = 0;
let totalClicks = 0;
let peak = 0;

function elementsFor(key) {
  if (!keyEls[key]) keyEls[key] = Array.from(document.querySelectorAll(`[data-key="${key}"]`));
  return keyEls[key];
}

const state = {
  left: { times: [], display: 0, history: [], bars: [], timer: 0 },
  right: { times: [], display: 0, history: [], bars: [], timer: 0 }
};

function byId(id) { return document.getElementById(id); }
state.left.el = { card: byId('card-left'), vis: byId('vis-left'), value: byId('cps-left'), bar: byId('bar-left'), spark: byId('spark-left') };
state.right.el = { card: byId('card-right'), vis: byId('vis-right'), value: byId('cps-right'), bar: byId('bar-right'), spark: byId('spark-right') };

for (const which of ['left', 'right']) {
  for (let i = 0; i < 14; i += 1) {
    const barEl = document.createElement('i');
    state[which].el.spark.appendChild(barEl);
    state[which].bars.push(barEl);
  }
}

function flash(element, className) {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
}

function updateCombo() {
  const active = Object.keys(held).filter((key) => held[key]).sort();
  if (!active.length) { comboEl.textContent = '--'; return; }
  const shown = active.slice(0, 10);
  comboEl.textContent = shown.join(' + ') + (active.length > shown.length ? ` +${active.length - shown.length}` : '');
}

/** 统一按键状态入口：本地键盘事件与主进程全局轮询都走这里。 */
function setKeyState(key, pressed) {
  if (!key) return;
  const next = Boolean(pressed);
  if (held[key] === next) return;
  held[key] = next;
  const els = elementsFor(key);
  for (const el of els) {
    if (next) {
      el.classList.add('active');
      flash(el, 'pulse');
    } else {
      el.classList.remove('active');
    }
  }
  if (next) keyCount += 1;
  updateCombo();
}

/** 全局轮询捕获的鼠标点击：穿透窗口收不到 mousedown，这里是唯一计数来源。 */
function addClicks(which, count) {
  const s = state[which];
  const n = Math.max(0, Math.min(200, Math.floor(count)));
  if (!n) return;
  const now = performance.now();
  for (let i = 0; i < n; i += 1) s.times.push(now);
  totalClicks += n;
  s.el.vis.classList.add('active');
  flash(s.el.card, 'hit');
  clearTimeout(s.timer);
  s.timer = setTimeout(() => s.el.vis.classList.remove('active'), 130);
}

function resetStats() {
  totalClicks = 0;
  keyCount = 0;
  peak = 0;
  state.left.times.length = 0;
  state.right.times.length = 0;
  state.left.history.length = 0;
  state.right.history.length = 0;
  for (const key of Object.keys(held)) {
    held[key] = false;
    for (const el of elementsFor(key)) el.classList.remove('active');
  }
  updateCombo();
}

const COMPACT_KEYS = new Set(['W', 'A', 'S', 'D']);

/** Alt+K：锁定态半透明穿透；解锁态取消虚化并可拖动标题栏调位置。 */
function setLocked(locked) {
  const next = locked !== false;
  hud.dataset.locked = next ? 'true' : 'false';
  dragTip.textContent = next ? 'Alt+K 解锁调位置' : '编辑中 · 拖动标题栏 · Alt+K 锁定';
}

function setMode(mode) {
  const next = mode === 'full' ? 'full' : 'compact';
  const changed = hud.dataset.mode !== next;
  hud.dataset.mode = next;
  modeLabel.textContent = next === 'full' ? 'FULL' : 'WASD';
  // 从全键切回紧凑：清掉不再展示的按键高亮，避免组合栏残留。
  if (changed && next === 'compact') {
    for (const key of Object.keys(held)) {
      if (!COMPACT_KEYS.has(key)) setKeyState(key, false);
    }
  }
}

document.addEventListener('keydown', (event) => {
  if (event.code === 'KeyR' && !event.repeat) { resetStats(); return; }
  const key = KEY_CODES[event.code];
  if (key) setKeyState(key, true);
});

document.addEventListener('keyup', (event) => {
  const key = KEY_CODES[event.code];
  if (key) setKeyState(key, false);
});

window.addEventListener('blur', () => {
  for (const key of Object.keys(held)) setKeyState(key, false);
  for (const which of ['left', 'right']) {
    state[which].el.vis.classList.remove('active');
    clearTimeout(state[which].timer);
  }
});

// 主进程全局轮询：游戏拥有键盘/鼠标焦点时依然能实时高亮与计 CPS。
if (api && typeof api.onKeyHudState === 'function') {
  api.onKeyHudState((payload) => {
    if (!payload || typeof payload !== 'object') return;
    if (payload.mode) setMode(payload.mode);
    if (typeof payload.locked === 'boolean') setLocked(payload.locked);
    if (payload.reset) resetStats();
    for (const [key, value] of Object.entries(payload)) {
      if (typeof value !== 'boolean' || key === 'mode' || key === 'locked') continue;
      // 紧凑窗只统计 WASD，其余按键状态不进入组合栏。
      if (hud.dataset.mode === 'compact' && !COMPACT_KEYS.has(key)) continue;
      setKeyState(key, value);
    }
    if (payload.clicks && typeof payload.clicks === 'object') {
      addClicks('left', payload.clicks.left || 0);
      addClicks('right', payload.clicks.right || 0);
    }
  });
}

// 启动时拉取一次模式，避免首次按键前仍显示旧布局。
if (api && typeof api.networkToolAction === 'function') {
  api.networkToolAction('keyHud:state').then((result) => {
    const data = result && result.data ? result.data : result;
    if (data && data.mode) setMode(data.mode);
    if (data && typeof data.locked === 'boolean') setLocked(data.locked);
  }).catch(() => {});
}

document.addEventListener('contextmenu', (event) => event.preventDefault());

// 标题栏拖动交给主进程跟随系统光标（窗口始终鼠标穿透，原生拖不动）。
topbar.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !api || typeof api.networkToolAction !== 'function') return;
  api.networkToolAction('keyHud:dragStart').catch(() => {});
});
function stopDrag() {
  if (api && typeof api.networkToolAction === 'function') api.networkToolAction('keyHud:dragEnd').catch(() => {});
}
window.addEventListener('pointerup', stopDrag);
window.addEventListener('pointercancel', stopDrag);

function sample(which, now) {
  const s = state[which];
  while (s.times.length && now - s.times[0] > 1000) s.times.shift();
  const cps = s.times.length;
  s.display += (cps - s.display) * 0.35;
  if (Math.abs(s.display - cps) < 0.05) s.display = cps;
  if (cps > peak) peak = cps;
  s.el.value.textContent = s.display >= 10 ? s.display.toFixed(1) : String(Math.round(s.display));
  s.el.bar.style.width = `${Math.min(100, (s.display / 16) * 100)}%`;
}

let lastSample = 0;
function frame(now) {
  if (now - lastSample >= 80) {
    lastSample = now;
    sample('left', now);
    sample('right', now);
    for (const which of ['left', 'right']) {
      const s = state[which];
      s.history.push(s.times.length);
      if (s.history.length > s.bars.length) s.history.shift();
      for (let i = 0; i < s.bars.length; i += 1) {
        const value = s.history[i] || 0;
        s.bars[i].style.height = `${Math.max(6, Math.min(100, 6 + value * 9))}%`;
      }
    }
    byId('peak').textContent = String(peak);
    byId('total').textContent = String(totalClicks);
    byId('keycount').textContent = String(keyCount);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
