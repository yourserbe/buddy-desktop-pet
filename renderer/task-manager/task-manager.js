'use strict';

/**
 * 进程管理小窗（v3.8.1）：只读列全部进程 + 用户主动结束单个进程。
 *
 * 渲染层不接触任何 IPC 通道字符串，全部走白名单 buddyAPI.boostAction：
 *   list 只读 / kill 单点且服务端二次校验 / clean 一键加速 / closeTaskManager 关窗。
 */

const $ = (selector) => document.querySelector(selector);
const list = $('#tm-list');
const searchInput = $('#tm-search');
const hideSystemBox = $('#tm-hide-system');
const boostBtn = $('#tm-boost');
const toastNode = $('#tm-toast');

let snapshot = null;
let sortAsc = false;
let confirmPid = null;
let confirmTimer = null;
let loading = false;
let toastTimer = null;

function toast(text) {
  clearTimeout(toastTimer);
  toastNode.textContent = String(text || '');
  toastNode.classList.remove('is-hidden');
  toastTimer = setTimeout(() => toastNode.classList.add('is-hidden'), 2800);
}

function formatMb(mb) {
  const value = Number(mb) || 0;
  return value >= 1024 ? `${(value / 1024).toFixed(1)}GB` : `${value}MB`;
}

function colorClass(name) {
  let hash = 0;
  for (const ch of String(name)) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return `c${Math.abs(hash) % 8}`;
}

function initialOf(name) {
  const clean = String(name || '').replace(/\.exe$/i, '').trim();
  return clean ? clean[0].toUpperCase() : '?';
}

async function action(name, payload) {
  const result = await window.buddyAPI.boostAction(name, payload);
  if (!result || !result.ok) {
    const message = result && result.error && result.error.message ? result.error.message : '操作失败';
    throw new Error(message);
  }
  return result.data || {};
}

function render() {
  if (!snapshot) return;
  const pct = Number(snapshot.usedPct) || 0;
  $('#tm-used-pct').textContent = snapshot.totalMb ? `${pct}%` : '--';
  $('#tm-track-fill').style.width = `${pct}%`;
  $('#tm-mem-sub').textContent = `${snapshot.processCount} 个进程在使用内存 · ${formatMb(snapshot.usedMb)} / ${formatMb(snapshot.totalMb)}`;

  const query = searchInput.value.trim().toLowerCase();
  const hideSystem = Boolean(hideSystemBox.checked);
  const rows = (snapshot.processes || []).filter((proc) => {
    if (hideSystem && proc.system) return false;
    if (query && !String(proc.name).toLowerCase().includes(query)) return false;
    return true;
  });
  rows.sort((a, b) => (sortAsc ? a.mb - b.mb : b.mb - a.mb) || a.pid - b.pid);
  $('#tm-count').textContent = `共 ${rows.length} 项`;
  $('#tm-sort-arrow').textContent = sortAsc ? '↑' : '↓';
  list.replaceChildren();

  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'tm-empty';
    empty.textContent = '没有匹配的进程';
    list.appendChild(empty);
    return;
  }

  for (const proc of rows) {
    const row = document.createElement('div');
    row.className = 'tm-row';
    row.setAttribute('role', 'listitem');

    const nameWrap = document.createElement('div');
    nameWrap.className = 'tm-name-wrap';
    const icon = document.createElement('span');
    icon.className = `tm-ico ${colorClass(proc.name)}`;
    icon.textContent = initialOf(proc.name);
    const name = document.createElement('span');
    name.className = 'tm-name';
    name.textContent = proc.name;
    name.title = proc.name;
    nameWrap.append(icon, name);
    if (proc.system) {
      const tag = document.createElement('em');
      tag.className = 'tm-sys-tag';
      tag.textContent = '系统';
      nameWrap.appendChild(tag);
    }

    const mem = document.createElement('span');
    mem.className = 'tm-mem';
    mem.textContent = formatMb(proc.mb);

    const operate = document.createElement('span');
    if (proc.system) {
      const disabled = document.createElement('span');
      disabled.className = 'tm-end-disabled';
      disabled.textContent = '系统';
      operate.appendChild(disabled);
    } else {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tm-end';
      btn.dataset.pid = String(proc.pid);
      if (confirmPid === proc.pid) {
        btn.classList.add('is-confirm');
        btn.textContent = '确认?';
      } else {
        btn.textContent = '结束';
      }
      operate.appendChild(btn);
    }

    row.append(nameWrap, mem, operate);
    list.appendChild(row);
  }
}

async function load() {
  if (loading) return;
  loading = true;
  try {
    snapshot = await action('list');
    render();
  } catch (error) {
    list.replaceChildren();
    const empty = document.createElement('div');
    empty.className = 'tm-empty';
    empty.textContent = `读取失败：${error.message}（点右上角 ⟳ 重试）`;
    list.appendChild(empty);
  } finally {
    loading = false;
  }
}

list.addEventListener('click', async (event) => {
  const btn = event.target.closest('.tm-end');
  if (!btn || btn.disabled) return;
  const pid = Number(btn.dataset.pid);
  if (!Number.isInteger(pid) || pid <= 0) return;

  // 首次点击只是「armed」，3 秒内再点才真正结束——防误触丢数据。
  if (confirmPid !== pid) {
    clearTimeout(confirmTimer);
    confirmPid = pid;
    btn.classList.add('is-confirm');
    btn.textContent = '确认?';
    confirmTimer = setTimeout(() => { confirmPid = null; render(); }, 3000);
    return;
  }

  clearTimeout(confirmTimer);
  confirmPid = null;
  btn.disabled = true;
  btn.textContent = '结束中';
  try {
    const result = await action('kill', { pid });
    toast(result.ok ? `已结束 ${result.name}` : `结束失败：${result.reason || '未知原因'}`);
  } catch (error) {
    toast(`结束失败：${error.message}`);
  }
  await load();
});

boostBtn.addEventListener('click', async () => {
  boostBtn.disabled = true;
  boostBtn.textContent = '清理中';
  try {
    const result = await action('clean');
    const killed = Array.isArray(result.killed) ? result.killed.length : 0;
    const mb = Number(result.killedMb) || 0;
    toast(killed
      ? `已清理 ${killed} 个进程${mb ? ` · 约 ${formatMb(mb)}` : ''}`
      : '没有需要清理的后台进程');
  } catch (error) {
    toast(`清理失败：${error.message}`);
  } finally {
    boostBtn.disabled = false;
    boostBtn.textContent = '一键加速';
    await load();
  }
});

searchInput.addEventListener('input', render);
hideSystemBox.addEventListener('change', render);
$('#tm-sort').addEventListener('click', () => { sortAsc = !sortAsc; render(); });
$('#tm-refresh').addEventListener('click', load);
$('#tm-close').addEventListener('click', () => {
  window.buddyAPI.boostAction('closeTaskManager').catch(() => {});
});

load();
setInterval(() => {
  if (document.visibilityState === 'visible' && !loading && !confirmPid) load();
}, 10000);
