'use strict';

const params = new URLSearchParams(location.search);
const version = params.get('version') || '';
const title = document.getElementById('title');
const subtitle = document.getElementById('subtitle');
const status = document.getElementById('status');
const progress = document.getElementById('progress');
const install = document.getElementById('install');
const later = document.getElementById('later');

title.textContent = version ? `发现新版本 v${version}` : '发现新版本';
install.disabled = true;

/** 自动安装的绝对时间戳（主进程下发）；0 表示未排定。 */
let autoInstallAt = 0;
/** 已进入安装流程：此后任何关闭动作都不再取消倒计时。 */
let installing = false;

function finish(text) {
  progress.classList.add('done');
  status.textContent = text;
}

function stopCountdown() {
  autoInstallAt = 0;
}

/** 按主进程下发的 autoInstallAt 实时算剩余秒数，不靠解析文案，避免数字错位。 */
function renderCountdown() {
  if (!autoInstallAt) return;
  const seconds = Math.max(0, Math.ceil((autoInstallAt - Date.now()) / 1000));
  finish(seconds > 0 ? `下载完成，${seconds} 秒后自动重启安装` : '下载完成，即将自动重启安装');
  if (seconds <= 0) stopCountdown();
}

async function cancel() {
  if (installing) return;
  later.disabled = true;
  try { await window.buddyAPI?.updaterAction?.('cancel-auto'); } catch { /* 关闭窗口不影响取消结果 */ }
  window.close();
}

install.addEventListener('click', async () => {
  install.disabled = true;
  later.disabled = true;
  installing = true;
  stopCountdown();
  finish('正在启动安装器，桌宠即将重启…');
  try {
    const result = await window.buddyAPI?.updaterAction?.('install');
    if (result && result.data && result.data.ok === false) {
      installing = false;
      later.disabled = false;
      finish(`安装失败：${result.data.error || '请稍后重试'}`);
    }
  } catch {
    installing = false;
    later.disabled = false;
    finish('安装启动失败，请稍后重试');
  }
});

later.addEventListener('click', cancel);

// 关窗（含点右上角关闭）视为「稍后安装」；已进入安装流程时不得再取消。
window.addEventListener('beforeunload', () => {
  if (installing) return;
  try { window.buddyAPI?.updaterAction?.('cancel-auto'); } catch { /* ignore */ }
});

window.buddyAPI?.onUpdaterEvent?.((state) => {
  if (!state) return;
  if (state.status === 'ready') {
    install.disabled = false;
    autoInstallAt = Number(state.autoInstallAt) || 0;
    if (autoInstallAt) renderCountdown();
    else finish('下载完成，可点「立即安装」升级');
  } else if (state.status === 'error') {
    stopCountdown();
    finish(`更新失败：${state.error || '请稍后重试'}`);
  } else if (state.status === 'installing') {
    installing = true;
    install.disabled = true;
    later.disabled = true;
    stopCountdown();
    finish('正在安装新版本，桌宠即将重启…');
  } else if (state.status === 'downloading') {
    subtitle.textContent = '新版正在后台下载并校验，请保持网络连接。';
  } else if (state.status === 'available') {
    progress.classList.remove('done');
    status.textContent = '正在准备下载…';
  }
});

const timer = setInterval(renderCountdown, 500);
window.addEventListener('beforeunload', () => clearInterval(timer), { once: true });
