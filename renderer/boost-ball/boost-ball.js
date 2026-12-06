'use strict';

/**
 * 加速悬浮球（v3.8.1）：拖动由主进程跟随系统光标，渲染层只发「开始/结束」信号。
 *
 * 旧版用 pointermove 的 clientX 差值逐帧 moveBy：窗口跟随光标后 clientX 不再变化，
 * 表现为球跟不上手、松手又误触发清理。现在拖动手感与桌宠一致，
 * 且由主进程回传 moved 判定点击，拖动结束绝不会误清理。
 *
 * 渲染层不出现任何 IPC 通道字符串，全部经白名单 buddyAPI.boostAction 完成。
 */

const root = document.getElementById('ball-root');
const cleanBtn = document.getElementById('ball-clean');
const managerBtn = document.getElementById('ball-manager');
const label = document.getElementById('ball-label');
const sub = document.getElementById('ball-sub');
const toast = document.getElementById('ball-toast');
const closeBtn = document.getElementById('ball-close');

let toastTimer = null;
let dragging = false;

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
  dragging = true;
  cleanBtn.classList.add('is-dragging');
  cleanBtn.setPointerCapture?.(event.pointerId);
  // 不 await：主进程立即开始跟随光标，渲染层不做任何坐标换算。
  window.buddyAPI.boostAction('dragStart').catch(() => {});
});

cleanBtn.addEventListener('pointerup', async () => {
  if (!dragging) return;
  dragging = false;
  cleanBtn.classList.remove('is-dragging');
  let result = null;
  try {
    result = await window.buddyAPI.boostAction('dragEnd');
  } catch { /* 主进程异常时按点击处理 */ }
  const moved = Boolean(result && result.ok && result.data && result.data.moved);
  if (!moved) doClean();
});

cleanBtn.addEventListener('pointercancel', () => {
  if (!dragging) return;
  dragging = false;
  cleanBtn.classList.remove('is-dragging');
  window.buddyAPI.boostAction('dragEnd', { cancel: true }).catch(() => {});
});

managerBtn?.addEventListener('click', (event) => {
  event.stopPropagation();
  window.buddyAPI.boostAction('openTaskManager').catch(() => {});
});

closeBtn.addEventListener('click', (event) => {
  event.stopPropagation();
  window.buddyAPI.boostAction('disable').catch(() => { /* 关闭失败时保留当前状态 */ });
});

root.addEventListener('contextmenu', (event) => event.preventDefault());
