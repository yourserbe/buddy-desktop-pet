/** 实时延迟悬浮条：定时探测公共 DNS 延迟，锁定态鼠标穿透不挡游戏，拖动模式可移动。 */
const bar = document.getElementById('bar');
const valueEl = document.getElementById('value');
const labelEl = document.getElementById('label');
const lockBtn = document.getElementById('lock');
const lockIcon = lockBtn.querySelector('.lock-icon');
const dragHint = document.getElementById('drag-hint');

const api = window.buddyAPI;
let locked = true;
let dragging = false;
let refreshTimer = null;

const REFRESH_MS = 4000;
const LEVEL_TEXT = { excellent: '极佳', good: '良好', fair: '一般', poor: '较高', offline: '离线' };

/**
 * 统一解包：主进程 ipcMain.handle 会经 wrap() 把服务结果包成 { ok, data }，
 * 真正的数据（ms / reachable / locked / position）在 data 里。
 * 兼容未包装的直连结构，避免热键状态与延迟读数永远取不到值。
 */
function unwrap(result) {
  if (!result || typeof result !== 'object') throw new Error('请求失败');
  if (result.ok === false) throw new Error((result.error && result.error.message) || '请求失败');
  const data = (result.data && typeof result.data === 'object') ? result.data : result;
  if (data.ok === false) throw new Error((data.error && data.error.message) || '检测失败');
  return data;
}

/** 从设置同步锁定态（热键 / 手机设置改动后能自动生效）。 */
async function syncLockState() {
  try {
    const state = unwrap(await api.networkToolAction('bar:state'));
    if (state && Boolean(state.locked) !== locked) {
      locked = Boolean(state.locked);
      applyLockState();
    }
  } catch { /* 同步失败维持现状 */ }
}

/** 拉取一次延迟并渲染。 */
async function refresh() {
  await syncLockState();
  try {
    const res = unwrap(await api.networkToolAction('latency'));
    if (!res || res.ok === false) throw new Error((res && res.error && res.error.message) || '检测失败');
    if (res.ms == null || res.reachable === false) {
      bar.dataset.state = 'offline';
      valueEl.textContent = '--';
      labelEl.textContent = '离线';
      return;
    }
    bar.dataset.state = res.level || 'good';
    valueEl.textContent = String(res.ms);
    labelEl.textContent = LEVEL_TEXT[res.level] || '延迟';
  } catch {
    bar.dataset.state = 'offline';
    valueEl.textContent = '--';
    labelEl.textContent = '离线';
  }
}

/** 应用锁定/拖动外观（真正穿透由主进程负责）。 */
function applyLockState() {
  bar.dataset.state = locked ? (bar.dataset.state === 'drag' ? 'loading' : bar.dataset.state) : 'drag';
  lockIcon.textContent = locked ? '🔒' : '✎';
  lockBtn.title = locked ? '当前锁定穿透 · 点击后可拖动' : '当前可拖动 · 点击后锁定穿透';
  if (!locked) {
    dragHint.classList.add('show');
  } else {
    dragHint.classList.remove('show');
    if (bar.dataset.state === 'drag') bar.dataset.state = 'loading';
  }
}

/** 切换锁定态：写设置 + 通知主进程同步穿透。 */
async function setLocked(next) {
  locked = Boolean(next);
  applyLockState();
  try { unwrap(await api.networkToolAction('bar:setLocked', { locked })); } catch { /* 同步失败只影响外观 */ }
}

/** 拖动：按下交主进程跟随系统光标，抬起回传位置落盘。 */
function startDrag(event) {
  if (locked || dragging || event.button !== 0) return;
  if (event.target.closest('.lock')) return;
  dragging = true;
  bar.dataset.state = 'drag';
  api.networkToolAction('bar:dragStart').catch(() => {});
  try { bar.setPointerCapture && bar.setPointerCapture(event.pointerId); } catch { /* ignore */ }
}

function endDrag() {
  if (!dragging) return;
  dragging = false;
  api.networkToolAction('bar:dragEnd').catch(() => {});
  refresh();
}

bar.addEventListener('pointerdown', startDrag);
window.addEventListener('pointerup', endDrag);
window.addEventListener('pointercancel', endDrag);
lockBtn.addEventListener('pointerdown', (event) => event.stopPropagation());
lockBtn.addEventListener('click', () => setLocked(!locked));

/** 主进程热键 Alt+L 切换锁定态：通过轮询 state 感知（穿透态页面收不到键盘，故用主进程直接改设置）。 */
window.addEventListener('latency-lock-changed', (event) => {
  locked = Boolean(event.detail && event.detail.locked);
  applyLockState();
});

async function init() {
  try {
    const state = unwrap(await api.networkToolAction('bar:state'));
    if (state) {
      locked = state.locked !== false;
      applyLockState();
    }
  } catch { /* 默认锁定 */ }
  await refresh();
  refreshTimer = setInterval(refresh, REFRESH_MS);
  if (typeof refreshTimer.unref === 'function') refreshTimer.unref();
}

init();
