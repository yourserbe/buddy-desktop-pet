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
const tempEl = document.getElementById('ball-temp');
const fpsEl = document.getElementById('ball-fps');

let toastTimer = null;
let dragging = false;

/**
 * v3.8.4 实时帧率：requestAnimationFrame 每秒采样一次真实回调数。
 * 空闲窗口可能被系统节流到 1 FPS，属正常现象，不伪造数字。
 */
let fpsFrames = 0;
let fpsLast = 0;
function tickFps(now) {
  fpsFrames += 1;
  if (!fpsLast) fpsLast = now;
  if (now - fpsLast >= 1000) {
    const fps = Math.round(fpsFrames * 1000 / (now - fpsLast));
    if (fpsEl) {
      fpsEl.textContent = `⚡ ${fps} FPS`;
      fpsEl.classList.toggle('is-mid', fps < 50 && fps >= 30);
      fpsEl.classList.toggle('is-low', fps < 30);
      fpsEl.title = '实时帧率（当前窗口渲染回调）';
    }
    fpsFrames = 0;
    fpsLast = now;
  }
  requestAnimationFrame(tickFps);
}

/**
 * v3.8.4 CPU 温度：只读遥测，60 秒轮询一次（主进程另有缓存）。
 * 无传感器 / 读取失败统一显示「--°」，绝不编造温度。
 */
function applyTemperature(data) {
  if (!tempEl) return;
  const ok = Boolean(data && data.available && Number.isFinite(data.celsius));
  tempEl.classList.remove('is-warm', 'is-hot');
  if (!ok) {
    tempEl.textContent = '🌡 --°';
    tempEl.title = '当前设备无法读取 CPU 温度（未检测到硬件传感器）';
    return;
  }
  const c = data.celsius;
  tempEl.textContent = `🌡 ${Math.round(c)}°`;
  tempEl.title = `CPU 温度 ${c}°C（只读传感器）`;
  if (c >= 75) tempEl.classList.add('is-hot');
  else if (c >= 60) tempEl.classList.add('is-warm');
}

async function refreshTemperature() {
  try {
    const result = await window.buddyAPI.boostAction('telemetry');
    applyTemperature(result && result.ok ? result.data : null);
  } catch {
    applyTemperature(null);
  }
}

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

// v3.8.4：启动帧率采样与温度轮询（失败降级，不影响清理/拖拽主流程）。
// v3.8.9：温度探测每次要拉起 PowerShell（实测阻塞约 1450ms），本机无传感器时
// 每分钟白跑一次会让整机周期性顿挫。改为：主进程确认无传感器后渲染层直接停掉轮询。
requestAnimationFrame(tickFps);

let temperatureTimer = null;

function stopTemperaturePolling() {
  if (temperatureTimer !== null) {
    clearInterval(temperatureTimer);
    temperatureTimer = null;
  }
}

async function pollTemperature() {
  await refreshTemperature();
  // 读不到温度（无传感器 / 探针不可用）时不再轮询：继续轮询只会反复拉起
  // PowerShell，换不来任何有效读数。
  if (tempEl && tempEl.textContent.includes('--')) {
    stopTemperaturePolling();
  }
}

pollTemperature();
temperatureTimer = setInterval(pollTemperature, 60_000);
