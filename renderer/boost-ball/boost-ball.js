'use strict';

/**
 * 加速悬浮球（v3.8.0）：拖拽用 Buddy API 的 moveBy，点击才触发清理。
 * 渲染层不出现任何 IPC 通道字符串，全部经白名单 buddyAPI.boostAction 完成。
 */

const root = document.getElementById('ball-root');
const cleanBtn = document.getElementById('ball-clean');
const label = document.getElementById('ball-label');
const sub = document.getElementById('ball-sub');
const toast = document.getElementById('ball-toast');
const closeBtn = document.getElementById('ball-close');

let toastTimer = null;
let down = null;
let moved = false;

function showToast(text) {
  if (!toast) return;
  clearTimeout(toastTimer);
  toast.textContent = String(text || '');
  toast.classList.remove('is-hidden');
  toastTimer = setTimeout(() => toast.classList.add('is-hidden'), 3200);
}

function setBusy(busy, text) {
  cleanBtn.classList.toggle('is-busy', Boolean(busy));
  label.textContent = busy ? '清理中' : '加速';
  sub.textContent = busy ? (text || '请稍候') : '点击清理';
}

async function doClean() {
  setBusy(true, '分析中');
  try {
    const result = await window.buddyAPI.boostAction('clean');
    if (!result || !result.ok) {
      const message = result && result.error && result.error.message ? result.error.message : '清理失败，请重试';
      showToast(`清理失败：${message}`);
      return;
    }
    const data = result.data || {};
    const killed = Array.isArray(data.killed) ? data.killed.length : 0;
    const failed = Array.isArray(data.failed) ? data.failed.length : 0;
    const mb = Number(data.killedMb) || 0;
    if (killed === 0) showToast('没有需要清理的后台进程，系统很干净');
    else showToast(`已清理 ${killed} 个后台进程${mb ? ` · 约 ${mb} MB` : ''}${failed ? `，${failed} 个跳过` : ''}`);
  } catch (error) {
    showToast(`清理失败：${error && error.message ? error.message : '未知错误'}`);
  } finally {
    setBusy(false);
  }
}

cleanBtn.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  down = { x: event.clientX, y: event.clientY };
  moved = false;
  cleanBtn.setPointerCapture?.(event.pointerId);
});

cleanBtn.addEventListener('pointermove', (event) => {
  if (!down) return;
  const dx = event.clientX - down.x;
  const dy = event.clientY - down.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
  if (!moved) return;
  // 以最后一次事件为基准累加，避免 pointer capture 下坐标跳变。
  down = { x: event.clientX, y: event.clientY };
  const x = Math.round(dx);
  const y = Math.round(dy);
  if (x || y) window.buddyAPI.boostAction('moveBy', { dx: x, dy: y });
});

cleanBtn.addEventListener('pointerup', () => {
  const wasMoved = moved;
  down = null;
  moved = false;
  if (!wasMoved) doClean();
});

cleanBtn.addEventListener('pointercancel', () => {
  down = null;
  moved = false;
});

closeBtn.addEventListener('click', async () => {
  try {
    await window.buddyAPI.boostAction('disable');
  } catch { /* 关闭失败时保留当前状态 */ }
});

root.addEventListener('contextmenu', (event) => event.preventDefault());
