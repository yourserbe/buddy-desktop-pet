'use strict';

/**
 * 漫剧下载进度独立小窗（v3.8.2）。
 *
 * 渲染层不接触任何 IPC 通道字符串：进度只读订阅 buddyAPI.onStoreDownloadProgress，
 * 「打开漫剧」走已有的 companionAction('shortcutOpen') 白名单动作。
 * 关闭用 window.close()（本窗每次下载重建，无需保留状态）。
 */

const $ = (selector) => document.querySelector(selector);
const root = $('#dp-root');
const badge = $('#dp-badge');
const versionNode = $('#dp-version');
const stageNode = $('#dp-stage');
const fill = $('#dp-fill');
const track = $('#dp-track');
const percentNode = $('#dp-percent');
const bytesNode = $('#dp-bytes');
const noteNode = $('#dp-note');
const openBtn = $('#dp-open');
const doneBtn = $('#dp-done');

const PHASE_BADGE = {
  meta: '准备中',
  download: '下载中',
  verify: '校验中',
  extract: '安装中',
  done: '已完成',
  error: '失败'
};

/** @param {number} bytes 字节 @returns {string} MB 文案 */
function mb(bytes) {
  const value = Number(bytes) || 0;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 渲染一次进度推送。
 * @param {{phase?:string,percent?:number,received?:number,total?:number,message?:string,version?:string,name?:string}} payload
 */
function paint(payload) {
  if (!payload || typeof payload !== 'object') return;
  const phase = String(payload.phase || 'meta');
  const isDone = phase === 'done';
  const isError = phase === 'error';
  const percent = Math.max(0, Math.min(100, Math.round(Number(payload.percent) || 0)));
  const received = Number(payload.received) || 0;
  const total = Number(payload.total) || 0;

  root.classList.toggle('is-done', isDone);
  root.classList.toggle('is-error', isError);
  badge.textContent = PHASE_BADGE[phase] || '下载中';
  stageNode.textContent = String(payload.message || (isDone ? '安装完成' : '正在处理…')).slice(0, 160);
  fill.style.width = `${percent}%`;
  track.setAttribute('aria-valuenow', String(percent));
  percentNode.textContent = `${percent}%`;
  bytesNode.textContent = total > 0 ? `${mb(received)} / ${mb(total)}` : `${mb(received)} 已下载`;

  if (payload.version) versionNode.textContent = `版本 v${payload.version}`;
  else if (isDone) versionNode.textContent = '已完成安装';
  else if (isError) versionNode.textContent = '下载未完成';

  noteNode.textContent = isDone
    ? '已放到手机桌面，点「打开漫剧」即可启动'
    : isError
      ? '可以回到应用商城重新下载，已完成的临时文件会自动清理'
      : '下载完成后会自动在手机桌面创建「漫剧」快捷方式';

  openBtn.classList.toggle('is-hidden', !isDone);
  doneBtn.textContent = isDone ? '完成' : '关闭';
}

function closeWindow() {
  try { window.close(); } catch { /* 窗口可能已被主进程回收 */ }
}

$('#dp-close').addEventListener('click', closeWindow);
doneBtn.addEventListener('click', closeWindow);
openBtn.addEventListener('click', async () => {
  try {
    await window.buddyAPI.companionAction('shortcutOpen', { id: 'shortcut-drama' });
  } catch { /* 打开失败也不阻塞关窗 */ }
  closeWindow();
});

if (window.buddyAPI && typeof window.buddyAPI.onStoreDownloadProgress === 'function') {
  window.buddyAPI.onStoreDownloadProgress(paint);
}
paint({ phase: 'meta', percent: 0, message: '正在准备下载…' });
