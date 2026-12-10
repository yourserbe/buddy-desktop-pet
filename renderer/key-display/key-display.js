/** 按键显示 HUD：WASD 高亮 + 左右键 1 秒滚动 CPS。鼠标全程穿透，不挡游戏点击。 */
const topbar = document.getElementById('topbar');
const comboEl = document.getElementById('combo');
const api = window.buddyAPI;

const KEY_CODES = { KeyW: 'W', KeyA: 'A', KeyS: 'S', KeyD: 'D' };
const keyEls = {};
for (const key of ['W', 'A', 'S', 'D']) {
  keyEls[key] = document.querySelector(`.key[data-key="${key}"]`);
}

const held = { W: false, A: false, S: false, D: false };
let keyCount = 0;
let totalClicks = 0;
let peak = 0;

const state = {
  left: { times: [], display: 0, history: [], bars: [] },
  right: { times: [], display: 0, history: [], bars: [] }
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
  comboEl.textContent = active.length ? active.join(' + ') : '--';
}

/** 统一按键状态入口：本地键盘事件与主进程全局轮询都走这里。 */
function setKeyState(key, pressed) {
  if (!Object.prototype.hasOwnProperty.call(held, key)) return;
  const next = Boolean(pressed);
  if (held[key] === next) return;
  held[key] = next;
  if (next) {
    keyCount += 1;
    keyEls[key].classList.add('active');
    flash(keyEls[key], 'pulse');
  } else {
    keyEls[key].classList.remove('active');
  }
  updateCombo();
}

document.addEventListener('keydown', (event) => {
  if (event.code === 'KeyR' && !event.repeat) {
    totalClicks = 0;
    keyCount = 0;
    peak = 0;
    state.left.times.length = 0;
    state.right.times.length = 0;
    return;
  }
  const key = KEY_CODES[event.code];
  if (key) setKeyState(key, true);
});

document.addEventListener('keyup', (event) => {
  const key = KEY_CODES[event.code];
  if (key) setKeyState(key, false);
});

window.addEventListener('blur', () => {
  for (const key of ['W', 'A', 'S', 'D']) setKeyState(key, false);
  state.left.el.vis.classList.remove('active');
  state.right.el.vis.classList.remove('active');
});

// 主进程全局轮询：即使游戏拥有键盘焦点，WASD 也能实时高亮。
if (api && typeof api.onKeyHudState === 'function') {
  api.onKeyHudState((payload) => {
    if (!payload || typeof payload !== 'object') return;
    for (const key of ['W', 'A', 'S', 'D']) {
      if (typeof payload[key] === 'boolean') setKeyState(key, payload[key]);
    }
  });
}

document.addEventListener('contextmenu', (event) => event.preventDefault());

document.addEventListener('mousedown', (event) => {
  if (event.target.closest('#topbar')) return; // 标题栏拖动不计入 CPS
  const which = event.button === 0 ? 'left' : event.button === 2 ? 'right' : null;
  if (!which) return;
  state[which].times.push(performance.now());
  totalClicks += 1;
  state[which].el.vis.classList.add('active');
  flash(state[which].el.card, 'hit');
});

document.addEventListener('mouseup', (event) => {
  const which = event.button === 0 ? 'left' : event.button === 2 ? 'right' : null;
  if (!which) return;
  state[which].el.vis.classList.remove('active');
});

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
