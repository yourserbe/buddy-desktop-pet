/* 磁盘清理助手渲染层 v3.3.0：只读扫描 + 永久删除 / 清空回收站二次确认。 */

const VERSION = '3.3.0';
const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** 应用状态。 */
const state = {
  drives: [],
  activeDrive: null,
  tab: 'large',
  large: [],
  apps: [],
  browse: null,
  path: null,
  partial: false,
  pendingDelete: [],
  pendingMode: 'permanent',
  busy: false
};

const TRUST_LABEL = { known: '已识别', guess: '推测', unknown: '未知' };
const TRUST_CLS = { known: 'dc-trust-known', guess: 'dc-trust-guess', unknown: 'dc-trust-unknown' };

/** 拆 ApiResult 包装：IPC 统一返回 {ok, data, error}。 */
function unwrap(res, label) {
  if (res && typeof res === 'object' && 'ok' in res) {
    if (res.ok && res.data && typeof res.data === 'object' && 'error' in res.data) {
      // handler 内部把异常包成 data.error
      throw new Error(res.data.error.message || label + '失败');
    }
    if (!res.ok) throw new Error((res.error && res.error.message) || label + '失败');
    return res.data;
  }
  return res;
}

/** 调用只读扫描通道。 */
async function scan(action, payload = {}) {
  const res = await window.buddyAPI.diskCleanerScan(action, payload);
  const data = unwrap(res, '扫描');
  if (data && data.error) throw new Error(data.error.message || '扫描失败');
  return data;
}

/** 提示条。 */
let toastTimer = null;
function toast(msg, isError = false) {
  const el = $('#dc-toast');
  el.textContent = msg;
  el.classList.toggle('error', !!isError);
  el.classList.remove('dc-hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('dc-hidden'), 3200);
}

/** 加载磁盘列表。 */
async function loadDrives() {
  try {
    const { drives } = await scan('drives');
    state.drives = Array.isArray(drives) ? drives : [];
    renderDrives();
    if (state.drives.length === 0) {
      $('#dc-drives').innerHTML = '<div class="dc-empty">未读取到磁盘，请确认系统环境。</div>';
    }
  } catch (err) {
    $('#dc-drives').innerHTML = `<div class="dc-empty">读取磁盘失败：${esc(err.message)}</div>`;
  }
}

/** 渲染磁盘卡片。 */
function renderDrives() {
  const box = $('#dc-drives');
  if (!state.drives.length) { box.innerHTML = ''; return; }
  box.innerHTML = state.drives.map((d) => {
    const cap = `${fmt(d.used)} / ${fmt(d.total)} · 可用 ${fmt(d.free)}`;
    const hot = Number(d.usedPct) >= 80 ? 'hot' : '';
    return `<div class="dc-drive ${state.activeDrive === d.letter ? 'is-active' : ''}" data-drive="${esc(d.letter)}">
      <div class="dc-drive-top"><span class="dc-drive-letter">${esc(d.letter)}</span><span class="dc-drive-label">${esc(d.label || '本地磁盘')}</span></div>
      <div class="dc-drive-cap">${esc(cap)}</div>
      <div class="dc-bar ${hot}"><i style="width:${Math.max(2, Math.min(100, Number(d.usedPct) || 0))}%"></i></div>
    </div>`;
  }).join('');
  box.querySelectorAll('.dc-drive').forEach((el) => {
    el.addEventListener('click', () => selectDrive(el.dataset.drive));
  });
}

/** 选择磁盘 → 扫描该盘。 */
async function selectDrive(letter) {
  if (state.busy || state.activeDrive === letter) return;
  state.activeDrive = letter;
  state.path = `${letter}\\`;
  renderDrives();
  renderBreadcrumb();
  await rescan();
}

/** 重新扫描当前磁盘：大文件夹 + 已安装应用。 */
async function rescan() {
  if (!state.activeDrive || state.busy) return;
  state.busy = true;
  $('#dc-rescan').disabled = true;
  $('#dc-scan-status').textContent = `正在扫描 ${state.activeDrive}，请稍候（只读，不会改动文件）…`;
  try {
    const [large, apps] = await Promise.all([
      scan('large', { path: state.activeDrive + '\\', limit: 30 }),
      scan('apps', { drive: state.activeDrive })
    ]);
    state.large = Array.isArray(large.items) ? large.items : [];
    state.apps = Array.isArray(apps.apps) ? apps.apps : [];
    state.partial = !!large.partial;
    state.browse = null;
    $('#dc-scan-status').textContent =
      `扫描完成 · 大文件夹 ${state.large.length} 项 / 已装应用 ${state.apps.length} 项${state.partial ? '（部分目录未完全扫描）' : ''}`;
    setTab(state.tab);
  } catch (err) {
    $('#dc-scan-status').textContent = `扫描失败：${err.message}`;
    toast(`扫描失败：${err.message}`, true);
  } finally {
    state.busy = false;
    $('#dc-rescan').disabled = false;
  }
}

/** 切换 Tab。 */
function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.dc-tab').forEach((t) => t.classList.toggle('is-active', t.dataset.tab === tab));
  if (tab === 'large') renderLarge();
  else if (tab === 'apps') renderApps();
  else renderBrowse();
}

/** 渲染大文件夹榜。 */
function renderLarge() {
  const box = $('#dc-list');
  if (!state.large.length) {
    box.innerHTML = '<div class="dc-empty">该磁盘没有可展示的大文件夹，或扫描被中断。可尝试「重新扫描」。</div>';
    return;
  }
  box.innerHTML = state.large.map((it, i) => rowHtml(it, i, 'large')).join('');
  bindRows(box, 'large');
}

/** 渲染已安装应用（不可删，仅查看）。 */
function renderApps() {
  const box = '#dc-list';
  if (!state.apps.length) {
    $(box).innerHTML = '<div class="dc-empty">未在常见安装位置发现应用，或该盘没有安装程序。</div>';
    return;
  }
  $(box).innerHTML = state.apps.map((it, i) => rowHtml(it, i, 'apps')).join('');
  bindRows($(box), 'apps');
}

/** 渲染路径浏览。 */
function renderBrowse() {
  const box = $('#dc-list');
  if (!state.browse) {
    box.innerHTML = `<div class="dc-empty">选择磁盘后，在「大文件 / 大文件夹」或「已安装应用」里点「查看此路径」逐级浏览；也可点下方按钮在资源管理器中打开当前磁盘。</div>`;
    $('#dc-open-explorer').classList.toggle('dc-hidden', !state.path);
    return;
  }
  const items = state.browse.items || [];
  if (!items.length) {
    box.innerHTML = '<div class="dc-empty">此文件夹为空或不可读。</div>';
  } else {
    box.innerHTML = items.map((it, i) => rowHtml(it, i, 'browse')).join('');
    bindRows(box, 'browse');
  }
  $('#dc-open-explorer').classList.remove('dc-hidden');
}

/** 单条 HTML。 */
function rowHtml(it, idx, source) {
  const trust = it.trust || 'unknown';
  const canDel = source !== 'apps' && it.safety && !it.safety.hardDeny && it.removableSuggestion !== false;
  const icon = it.isDir === false ? '▤' : '▣';
  const desc = it.desc || '—';
  const delBtn = canDel
    ? `<button class="dc-btn dc-btn-mini dc-btn-del" data-act="del" data-idx="${idx}" type="button">永久删除</button>`
    : `<span class="dc-no-del" title="${esc(it.safety?.reason || '出于安全考虑不可删除')}">不可删</span>`;
  const viewBtn = it.isDir !== false
    ? `<button class="dc-btn dc-btn-mini" data-act="view" data-idx="${idx}" type="button">查看此路径</button>`
    : '';
  return `<div class="dc-row">
    <div class="dc-row-icon">${icon}</div>
    <div class="dc-row-main">
      <div class="dc-row-name">${esc(it.name)}</div>
      <div class="dc-row-path">${esc(it.path)}</div>
      <div class="dc-row-desc"><span class="dc-trust ${TRUST_CLS[trust]}">${TRUST_LABEL[trust]}</span><span>${esc(desc)}</span></div>
    </div>
    <span class="dc-row-size">${it.sizeText || fmt(it.size) || '—'}</span>
    <div class="dc-row-actions">${viewBtn}${delBtn}</div>
  </div>`;
}

/** 获取列表当前数据源数组。 */
function currentItems() {
  if (state.tab === 'large') return state.large;
  if (state.tab === 'apps') return state.apps;
  return (state.browse && state.browse.items) || [];
}

/** 绑定行按钮事件。 */
function bindRows(box, source) {
  box.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const it = currentItems()[Number(btn.dataset.idx)];
      if (!it) return;
      if (btn.dataset.act === 'view') openPath(it.path);
      else if (btn.dataset.act === 'del') askDelete(it);
    });
  });
}

/** 进入路径浏览。 */
async function openPath(p) {
  state.busy = true;
  $('#dc-scan-status').textContent = `正在读取 ${p} …`;
  try {
    state.browse = await scan('browse', { path: p });
    state.path = p;
    renderBreadcrumb();
    setTab('browse');
    // 进入新路径时回到列表顶部，避免沿用上一目录的滚动位置。
    $('#dc-list').scrollTop = 0;
    $('#dc-scan-status').textContent = `路径浏览 · ${p}`;
  } catch (err) {
    toast(`读取路径失败：${err.message}`, true);
  } finally {
    state.busy = false;
  }
}

/** 面包屑导航。 */
function renderBreadcrumb() {
  const box = $('#dc-breadcrumb');
  if (!state.path) { box.innerHTML = '<span class="dc-muted">未选择磁盘</span>'; return; }
  const parts = state.path.replace(/\//g, '\\').split('\\').filter(Boolean);
  const crumbs = [];
  let acc = '';
  for (const part of parts) {
    acc = acc ? `${acc}\\${part}` : part;
    crumbs.push(`<span class="dc-crumb" data-path="${esc(acc)}">${esc(part)}</span>`);
  }
  box.innerHTML = crumbs.join('<span class="dc-sep">›</span>') || '<span class="dc-muted">—</span>';
  box.querySelectorAll('.dc-crumb').forEach((el) => {
    el.addEventListener('click', () => openPath(el.dataset.path));
  });
}

/** 打开高危操作确认弹层。 */
function openConfirm(mode, items = []) {
  state.pendingMode = mode;
  state.pendingDelete = items;
  const empty = mode === 'emptyRecycle';
  $('#dc-confirm-title').textContent = empty ? '确认清空回收站' : '确认永久删除';
  $('#dc-confirm-warn').innerHTML = empty
    ? '此操作会<b>永久清空整个 Windows 回收站</b>，其中所有文件都无法恢复。'
    : '以下项目将被<b>永久删除</b>，<b>无法恢复</b>。请逐条核对，确认不再需要。';
  $('#dc-confirm-list').innerHTML = empty
    ? '<li><b>Windows 回收站（所有磁盘）</b><div class="dc-cpath">清空后无法还原任何已删除文件</div></li>'
    : items.map((d) => `<li><b>${esc(d.name)}</b> · ${esc(d.size)}<div class="dc-cpath">${esc(d.path)}</div><div>${esc(d.desc)}</div></li>`).join('');
  $('#dc-confirm-ack-text').innerHTML = empty
    ? '我已知晓此操作会<b>永久清空回收站、无法恢复、概不负责</b>。'
    : '我已确认以上文件/文件夹的用途，并已知晓<b>删除后无法恢复、概不负责</b>。';
  $('#dc-confirm-phrase-label').textContent = empty ? '清空回收站' : '永久删除';
  $('#dc-confirm-phrase').placeholder = empty ? '清空回收站' : '永久删除';
  $('#dc-confirm-phrase').value = '';
  $('#dc-confirm-ack').checked = false;
  $('#dc-confirm-ok').textContent = empty ? '确认清空回收站' : '确认永久删除';
  $('#dc-confirm-ok').disabled = true;
  $('#dc-confirm').classList.remove('dc-hidden');
}

function askDelete(it) {
  openConfirm('permanent', [{ path: it.path, name: it.name, size: it.sizeText || fmt(it.size), desc: it.desc }]);
}
function askEmptyRecycle() { openConfirm('emptyRecycle'); }

/** 关闭确认弹层。 */
function closeConfirm() {
  $('#dc-confirm').classList.add('dc-hidden');
  state.pendingDelete = [];
}

function confirmReady() {
  const phrase = state.pendingMode === 'emptyRecycle' ? '清空回收站' : '永久删除';
  return $('#dc-confirm-ack').checked && $('#dc-confirm-phrase').value.trim() === phrase;
}

/** 执行永久删除或清空回收站；两者均不可恢复。 */
async function doDelete() {
  if (!confirmReady()) return;
  const mode = state.pendingMode;
  const paths = state.pendingDelete.map((d) => d.path);
  const phrase = $('#dc-confirm-phrase').value.trim();
  closeConfirm();
  try {
    const raw = mode === 'emptyRecycle'
      ? await window.buddyAPI.diskCleanerEmptyRecycle(true, phrase)
      : await window.buddyAPI.diskCleanerDelete(paths, true, phrase);
    const res = unwrap(raw, '操作');
    if (res && res.error) throw new Error(res.error.message || '操作失败');
    if (mode === 'emptyRecycle') toast('回收站已清空（永久删除，无法恢复）');
    else {
      const deleted = (res.deleted || []).length;
      const rejected = (res.rejected || []).length;
      const failed = (res.failed || []).length;
      toast(`完成：永久删除 ${deleted} 项，拒绝 ${rejected} 项，失败 ${failed} 项`, failed || rejected > 0);
      if (deleted > 0) {
        await rescan();
        if (state.browse && paths.some((p) => p === state.path)) state.browse = null;
      }
    }
  } catch (err) {
    toast(`操作失败：${err.message}`, true);
  }
}

/** 在资源管理器中打开当前路径（复用 appsOpen → shell.openPath，零新增通道）。 */
async function openExplorer() {
  if (!state.path) return;
  try {
    const raw = await window.buddyAPI.appsOpen(state.path);
    const res = unwrap(raw, '打开路径');
    if (!res || res.launched !== true) throw new Error((res && res.message) || '资源管理器未能打开');
    toast(`已在资源管理器中打开：${state.path}`);
  } catch (err) {
    toast(`无法打开资源管理器：${err.message}`, true);
  }
}

/** 字节格式化（与 main 侧一致）。 */
function fmt(bytes) {
  const n = Number(bytes) || 0;
  if (n < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${Number.isInteger(v) ? v : v.toFixed(1)} ${units[i]}`;
}

/** 初始化事件。 */
function init() {
  document.querySelectorAll('.dc-tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
  $('#dc-rescan').addEventListener('click', rescan);
  $('#dc-confirm-cancel').addEventListener('click', closeConfirm);
  $('#dc-confirm-ok').addEventListener('click', doDelete);
  const syncConfirm = () => { $('#dc-confirm-ok').disabled = !confirmReady(); };
  $('#dc-confirm-ack').addEventListener('change', syncConfirm);
  $('#dc-confirm-phrase').addEventListener('input', syncConfirm);
  $('#dc-empty-recycle').addEventListener('click', askEmptyRecycle);
  $('#dc-open-explorer').addEventListener('click', openExplorer);
  loadDrives();
}

/** QA 钩子：只读暴露内部状态，便于真机断言。 */
window.__buddyDiskCleaner = {
  version: VERSION,
  drives: () => state.drives,
  scan: (action, payload) => scan(action, payload),
  // QA 用：保留 handler 内的 error 结构（如 E_NO_ACK），便于断言安全护栏。
  recycle: async (paths, ack) => {
    const raw = await window.buddyAPI.diskCleanerRecycle(paths, ack);
    return raw && raw.data ? raw.data : raw;
  },
  permanentDelete: async (paths, ack, confirmText) => {
    const raw = await window.buddyAPI.diskCleanerDelete(paths, ack, confirmText);
    return raw && raw.data ? raw.data : raw;
  },
  emptyRecycle: async (ack, confirmText) => {
    const raw = await window.buddyAPI.diskCleanerEmptyRecycle(ack, confirmText);
    return raw && raw.data ? raw.data : raw;
  },
  state: () => JSON.parse(JSON.stringify({ ...state, pendingDelete: state.pendingDelete.length })),
  selectDrive,
  openPath,
  setTab
};

/* 自绘标题栏接线（与五个工具窗统一）。 */
(function bindUiWinbar() {
  if (typeof document.querySelector !== 'function') return;
  const bar = document.querySelector('.ui-winbar');
  if (!bar || !window.buddyAPI || typeof window.buddyAPI.companionAction !== 'function') return;
  const target = bar.dataset.win || 'disk-cleaner';
  const ctl = (action) => {
    const r = window.buddyAPI.companionAction(action, { target });
    if (r && typeof r.catch === 'function') r.catch(() => {});
  };
  bar.querySelector('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
  bar.querySelector('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
  bar.querySelector('.ui-win-close')?.addEventListener('click', () => window.close());
})();

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
