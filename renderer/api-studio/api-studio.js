/* Buddy API Studio v4.2.0
 * 所有网络请求由主进程服务发出（URL / 方法 / 体积 / 超时均有护栏），
 * 渲染层 CSP 为 connect-src 'none'，不直接联网；集合 / 历史 / 环境变量只存本地 JSON。
 */
'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const api = window.buddyAPI;

const state = {
  tabs: [], activeId: '', sideTab: 'collections', reqTab: 'params', resTab: 'body',
  busy: false, saveTimer: null, toastTimer: null,
  data: {
    collections: [], environment: { name: '默认环境', variables: {} },
    environments: [], history: [], cookies: [], tabs: [],
    settings: { timeout: 30000, followRedirects: true, keepCookies: true }
  }
};

const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const active = () => state.tabs.find((t) => t.id === state.activeId) || null;

function toast(message, isError = false) {
  const node = $('#as-toast');
  if (!node) return;
  node.textContent = String(message || '');
  node.dataset.error = isError ? 'true' : 'false';
  node.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => node.classList.remove('show'), 2800);
}

/** ipcMain.handle 经 wrap() 包成 { ok, data }；服务结果自身也带 ok。 */
function unwrap(result) {
  if (!result || typeof result !== 'object') throw new Error('请求失败');
  if (result.ok === false) throw new Error((result.error && result.error.message) || '请求失败');
  return (result.data && typeof result.data === 'object') ? result.data : result;
}
async function call(action, payload = {}) {
  if (!api || typeof api.apiStudioAction !== 'function') throw new Error('当前环境不支持接口调试');
  return unwrap(await api.apiStudioAction(action, payload));
}

function newRequest(patch = {}) {
  return {
    method: 'GET', url: '', params: [], headers: [],
    bodyMode: 'none', body: '', form: [],
    auth: { type: 'none', bearer: '', user: '', pass: '', keyName: 'X-API-Key', keyValue: '', keyIn: 'header' },
    ...patch
  };
}
function newTab(patch = {}) {
  const tab = { id: uid('tab'), name: '未命名请求', dirty: false, response: null, ...newRequest(patch) };
  state.tabs.push(tab);
  state.activeId = tab.id;
  return tab;
}

/** 把当前标签的 Params 拼到 URL 查询串。 */
function urlWithParams(tab) {
  let url = String(tab.url || '').trim();
  const enabled = (tab.params || []).filter((p) => p.enabled !== false && p.key);
  if (!enabled.length) return url;
  try {
    const parsed = new URL(url.replace(/\{\{[^{}]{1,80}\}\}/g, 'https:' + '//example.invalid'));
    for (const p of enabled) parsed.searchParams.append(p.key, String(p.value == null ? '' : p.value));
    return parsed.toString();
  } catch {
    const query = enabled.map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(String(p.value || ''))}`).join('&');
    return `${url}${ url.includes('?') ? '&' : '?' }${query}`;
  }
}

/** 认证配置 → 请求头（只在发送时生成，不写进本地 URL）。 */
function authHeaders(tab) {
  const auth = tab.auth || {};
  const out = [];
  if (auth.type === 'bearer' && auth.bearer) out.push({ key: 'Authorization', value: `Bearer ${auth.bearer}`, enabled: true });
  if (auth.type === 'basic' && (auth.user || auth.pass)) {
    out.push({ key: 'Authorization', value: `Basic ${btoa(unescape(encodeURIComponent(`${auth.user || ''}:${auth.pass || ''}`)))}`, enabled: true });
  }
  if (auth.type === 'apikey' && auth.keyName) {
    out.push({ key: auth.keyName, value: auth.keyValue || '', enabled: true });
  }
  return out;
}

function toRequest(tab) {
  return {
    method: tab.method, url: urlWithParams(tab),
    headers: [...(tab.headers || []), ...authHeaders(tab)],
    bodyMode: tab.bodyMode, body: tab.body || '',
    form: tab.form || []
  };
}

/* ---------- 持久化 ---------- */
function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    const snapshot = { ...state.data, tabs: state.tabs.map((t) => ({ ...t, response: null })) };
    call('save', { data: snapshot }).catch((err) => toast(`本地保存失败：${err.message}`, true));
  }, 700);
}
async function loadData() {
  const result = await call('load');
  if (result && result.data) state.data = { ...state.data, ...result.data };
  const savedTabs = Array.isArray(state.data.tabs) ? state.data.tabs : [];
  if (savedTabs.length) {
    state.tabs = savedTabs.map((t) => newRequest({ ...t, id: t.id || uid('tab'), response: null }));
    state.activeId = state.tabs[0].id;
  } else {
    newTab({ name: '示例 · 网络状态', method: 'GET', url: 'https:' + '//api.ipify.org?format=json' });
  }
}
function currentVariables() {
  const env = state.data.environment || { variables: {} };
  return env.variables && typeof env.variables === 'object' ? env.variables : {};
}

/* ---------- 渲染：标签 / 请求 ---------- */
function renderTabs() {
  const box = $('#as-tabs');
  if (!box) return;
  box.innerHTML = state.tabs.map((t) => `<div class="as-tab ${t.id === state.activeId ? 'is-active' : ''} ${t.dirty ? 'is-dirty' : ''}" data-tab="${esc(t.id)}" title="${esc(t.url || t.name)}">
    <span class="as-tab-method">${esc(t.method)}</span><span class="as-tab-name">${esc(t.name)}</span>
    <button class="as-tab-close" type="button" data-close-tab="${esc(t.id)}" title="关闭标签">✕</button>
  </div>`).join('');
}
function renderKv(kind) {
  const tab = active();
  if (!tab) return;
  const rows = kind === 'params' ? tab.params : kind === 'headers' ? tab.headers : kind === 'form' ? tab.form : [];
  const box = $(`#as-${kind}-rows`);
  if (!box) return;
  box.innerHTML = rows.map((row, i) => `<div class="as-kv-row" data-index="${i}">
    <input type="checkbox" data-kv-enable="${kind}" data-index="${i}" ${row.enabled !== false ? 'checked' : ''} aria-label="启用" />
    <input type="text" data-kv-key="${kind}" data-index="${i}" value="${esc(row.key)}" placeholder="键" spellcheck="false" />
    <input type="text" data-kv-value="${kind}" data-index="${i}" value="${esc(row.value)}" placeholder="值" spellcheck="false" />
    <button class="as-side-del" type="button" data-kv-remove="${kind}" data-index="${i}" title="删除">✕</button>
  </div>`).join('');
  const counter = $(`#as-${kind}-count`);
  if (counter) counter.textContent = String(rows.filter((r) => r.enabled !== false && r.key).length);
}
function renderAuth() {
  const tab = active();
  const box = $('#as-auth-fields');
  if (!tab || !box) return;
  const a = tab.auth || {};
  const field = (label, key, type, value, placeholder) => `<label class="as-field">${label}
    <input type="${type}" data-auth="${key}" value="${esc(value)}" placeholder="${esc(placeholder || '')}" spellcheck="false" /></label>`;
  if (a.type === 'bearer') box.innerHTML = field('Token', 'bearer', 'text', a.bearer, '粘贴 Token，支持 {{变量}}');
  else if (a.type === 'basic') box.innerHTML = field('用户名', 'user', 'text', a.user, '用户名') + field('密码', 'pass', 'password', a.pass, '密码');
  else if (a.type === 'apikey') box.innerHTML = field('键名', 'keyName', 'text', a.keyName, 'X-API-Key') + field('键值', 'keyValue', 'text', a.keyValue, 'KeyValue');
  else box.innerHTML = '<p class="as-empty">当前请求不使用认证。</p>';
}
function renderRequest() {
  const tab = active();
  if (!tab) return;
  $('#as-method').value = tab.method;
  $('#as-url').value = tab.url || '';
  $('#as-body-mode').value = tab.bodyMode || 'none';
  $('#as-body-text').value = tab.body || '';
  $('#as-auth-type').value = (tab.auth && tab.auth.type) || 'none';
  const isForm = tab.bodyMode === 'form';
  $('#as-form-wrap').classList.toggle('is-hidden', !isForm);
  $('#as-body-text').classList.toggle('is-hidden', isForm || tab.bodyMode === 'none');
  const hint = $('#as-body-hint');
  if (hint) hint.textContent = tab.bodyMode === 'none' ? '此请求不发送 Body' : (['GET', 'HEAD'].includes(tab.method) ? 'GET / HEAD 不会发送请求体' : '支持 {{变量}} 替换');
  renderKv('params'); renderKv('headers'); renderKv('form'); renderAuth();
}
function renderResponse() {
  const tab = active();
  if (!tab) return;
  const r = tab.response;
  const status = $('#as-status');
  const duration = $('#as-duration');
  const size = $('#as-size');
  const error = $('#as-error');
  const body = $('#as-res-body');
  const heads = $('#as-res-headers');
  const cookies = $('#as-res-cookies');
  if (!r) {
    status.textContent = '—'; status.dataset.state = 'idle';
    duration.textContent = '— ms'; size.textContent = '— B';
    body.textContent = '尚未发送请求。';
    heads.innerHTML = ''; cookies.innerHTML = '';
    error.classList.add('is-hidden');
    return;
  }
  if (r.ok === false) {
    status.textContent = '失败'; status.dataset.state = 'server';
    duration.textContent = '— ms'; size.textContent = '— B';
    error.textContent = (r.error && r.error.message) || '请求失败';
    error.classList.remove('is-hidden');
    body.textContent = '';
    heads.innerHTML = ''; cookies.innerHTML = '';
    return;
  }
  error.classList.add('is-hidden');
  const code = Number(r.status) || 0;
  status.textContent = `${code} ${r.statusText || ''}`.trim();
  status.dataset.state = code >= 500 ? 'server' : code >= 400 ? 'client' : code >= 300 ? 'redirect' : 'ok';
  duration.textContent = `${r.duration} ms`;
  size.textContent = `${r.size} B${r.truncated ? '（已截断）' : ''}`;
  let text = r.body || '';
  try { const parsed = JSON.parse(text); text = JSON.stringify(parsed, null, 2); } catch { /* 原样显示 */ }
  body.textContent = text || '(空响应体)';
  heads.innerHTML = (r.headers || []).map((h) => `<div class="as-res-row"><b>${esc(h.key)}</b><span>${esc(h.value)}</span></div>`).join('') || '<p class="as-empty">无响应头</p>';
  cookies.innerHTML = (r.cookies || []).map((c) => `<div class="as-res-row"><b>${esc(c.name)}</b><span>${esc(c.value)}${c.domain ? ` · ${esc(c.domain)}` : ''}</span></div>`).join('') || '<p class="as-empty">未收到 Cookie</p>';
}

/* ---------- 渲染：侧栏 ---------- */
function renderSide() {
  $$('.as-side-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.side === state.sideTab));
  const box = $('#as-side-body');
  if (!box) return;
  if (state.sideTab === 'collections') {
    const groups = (state.data.collections || []).map((col) => {
      const items = (col.requests || []).map((req) => `<button class="as-side-item" type="button" data-open-req="${esc(col.id)}|${esc(req.id)}">
        <span class="as-method-tag">${esc(req.method)}</span><span>${esc(req.name)}</span>
        <span class="as-side-del" role="button" data-del-req="${esc(col.id)}|${esc(req.id)}" title="删除">✕</span></button>`).join('');
      return `<div class="as-side-group"><div class="as-side-group-title"><b>${esc(col.name)}</b>
        <button class="as-side-del" type="button" data-del-col="${esc(col.id)}" title="删除集合">✕</button></div>
        ${items || '<p class="as-empty">还没有保存的请求</p>'}</div>`;
    }).join('');
    box.innerHTML = groups || '<p class="as-empty">还没有集合。调好一个请求后点「保存」创建第一个集合。</p>';
  } else if (state.sideTab === 'history') {
    const items = (state.data.history || []).map((h) => `<button class="as-side-item" type="button" data-open-history="${esc(h.id)}">
      <span class="as-method-tag">${esc(h.method)}</span><span>${esc(h.url)}</span></button>`).join('');
    box.innerHTML = items || '<p class="as-empty">发送过的请求会出现在这里，点击可恢复。</p>';
  } else {
    const items = (state.data.cookies || []).map((c, i) => `<div class="as-side-item"><span class="as-method-tag">🍪</span>
      <span>${esc(c.name)} = ${esc(c.value)}<br /><small>${esc(c.domain || '')}</small></span>
      <button class="as-side-del" type="button" data-del-cookie="${i}" title="删除">✕</button></div>`).join('');
    box.innerHTML = items || '<p class="as-empty">响应里的 Set-Cookie 会自动收集到这里。</p>';
  }
}
function renderEnvSelect() {
  const select = $('#as-env-select');
  const nameSelect = $('#as-env-name-select');
  const envs = state.data.environments || [];
  const current = (state.data.environment && state.data.environment.name) || '默认环境';
  if (select) select.innerHTML = envs.map((e) => `<option ${e.name === current ? 'selected' : ''}>${esc(e.name)}</option>`).join('') || '<option>默认环境</option>';
  if (nameSelect) nameSelect.innerHTML = envs.map((e) => `<option ${e.name === current ? 'selected' : ''}>${esc(e.name)}</option>`).join('') || '<option>默认环境</option>';
  renderEnvRows();
}
function renderEnvRows() {
  const box = $('#as-env-rows');
  if (!box) return;
  const vars = currentVariables();
  const rows = Object.keys(vars).map((key, i) => ({ key, value: vars[key], enabled: true }));
  box.innerHTML = rows.map((row, i) => `<div class="as-kv-row" data-index="${i}">
    <input type="checkbox" checked disabled aria-label="启用" />
    <input type="text" data-env-key="${i}" value="${esc(row.key)}" spellcheck="false" />
    <input type="text" data-env-value="${i}" value="${esc(row.value)}" spellcheck="false" />
    <button class="as-side-del" type="button" data-env-remove="${i}" title="删除">✕</button>
  </div>`).join('');
}

/* ---------- 发送请求 ---------- */
async function sendRequest() {
  const tab = active();
  if (!tab || state.busy) return;
  if (!String(tab.url || '').trim()) { toast('请先填写请求地址', true); return; }
  const req = toRequest(tab);
  state.busy = true;
  $('#as-send').disabled = true;
  $('#as-send').textContent = '发送中…';
  try {
    const variables = currentVariables();
    const body = tab.bodyMode === 'form'
      ? (tab.form || []).filter((f) => f.enabled !== false && f.key).map((f) => ({ key: f.key, value: f.value }))
      : tab.body || '';
    const result = await call('send', {
      method: req.method, url: req.url, headers: req.headers,
      bodyMode: req.bodyMode, body,
      variables,
      cookies: state.data.cookies || [],
      timeout: (state.data.settings && state.data.settings.timeout) || 30000,
      followRedirects: !state.data.settings || state.data.settings.followRedirects !== false
    });
    tab.response = result;
    if (result.ok !== false) {
      state.data.cookies = Array.isArray(result.cookies) ? result.cookies : state.data.cookies;
      state.data.history.unshift({
        id: uid('h'), at: Date.now(), method: req.method, url: req.url,
        status: result.status, duration: result.duration, request: {
          method: tab.method, url: tab.url, params: tab.params, headers: tab.headers,
          bodyMode: tab.bodyMode, body: tab.body, form: tab.form, auth: tab.auth
        }
      });
      state.data.history = state.data.history.slice(0, 100);
      renderSide();
      scheduleSave();
    }
    renderResponse();
    const status = result.ok === false ? '请求失败' : `${result.status} · ${result.duration} ms`;
    toast(status, result.ok === false);
  } catch (err) {
    tab.response = { ok: false, error: { message: err.message } };
    renderResponse();
    toast(err.message, true);
  } finally {
    state.busy = false;
    $('#as-send').disabled = false;
    $('#as-send').textContent = '发送';
  }
}

/* ---------- 集合 / 历史 ---------- */
function applyRequest(req) {
  const tab = active();
  if (!tab) return;
  Object.assign(tab, newRequest(req), { id: tab.id, name: req.name || tab.name, response: null, dirty: true });
  renderTabs(); renderRequest(); renderResponse();
}
function openCollectionRequest(key) {
  const [colId, reqId] = key.split('|');
  const col = (state.data.collections || []).find((c) => c.id === colId);
  const req = col && (col.requests || []).find((r) => r.id === reqId);
  if (req) { applyRequest(req); toast(`已载入「${req.name}」`); }
}
function openHistory(id) {
  const item = (state.data.history || []).find((h) => h.id === id);
  if (item && item.request) { applyRequest(item.request); toast('已恢复历史请求'); }
}
function openSaveModal() {
  const tab = active();
  if (!tab) return;
  const select = $('#as-save-collection');
  const cols = state.data.collections || [];
  if (!cols.length) state.data.collections.push({ id: uid('col'), name: '我的请求', requests: [] });
  select.innerHTML = state.data.collections.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  $('#as-save-name').value = tab.name && tab.name !== '未命名请求' ? tab.name : `${tab.method} ${tab.url || '新请求'}`;
  showModal('save');
}
function confirmSave() {
  const tab = active();
  if (!tab) return;
  const name = String($('#as-save-name').value || '').trim() || `${tab.method} 请求`;
  const col = (state.data.collections || []).find((c) => c.id === $('#as-save-collection').value);
  if (!col) { toast('请选择集合', true); return; }
  const req = { ...toRequest(tab), id: uid('req'), name, savedAt: Date.now() };
  const existing = (col.requests || []).findIndex((r) => r.name === name);
  if (existing >= 0) col.requests[existing] = req;
  else col.requests.push(req);
  tab.name = name; tab.dirty = false;
  scheduleSave(); renderTabs(); renderSide();
  hideModal('save'); toast(`已保存到「${col.name}」`);
}

/* ---------- 环境变量 / cURL ---------- */
function showModal(kind) { $(`#as-modal-${kind}`)?.classList.remove('is-hidden'); }
function hideModal(kind) { $(`#as-modal-${kind}`)?.classList.add('is-hidden'); }
function collectEnvRows() {
  const vars = {};
  $$('#as-env-rows .as-kv-row').forEach((row) => {
    const key = row.querySelector('[data-env-key]');
    const value = row.querySelector('[data-env-value]');
    if (key && value && key.value.trim()) vars[key.value.trim()] = value.value;
  });
  const env = state.data.environment || { name: '默认环境', variables: {} };
  env.variables = vars;
  const envs = state.data.environments || [];
  const idx = envs.findIndex((e) => e.name === env.name);
  if (idx >= 0) envs[idx] = { ...env };
  else envs.push({ ...env });
  renderEnvSelect();
  scheduleSave();
}
async function importCurl() {
  const text = String($('#as-curl-text').value || '').trim();
  if (!text) { toast('请先粘贴 cURL 命令', true); return; }
  try {
    const result = await call('parseCurl', { command: text });
    if (result.ok === false) throw new Error((result.error && result.error.message) || '解析失败');
    const tab = active();
    if (!tab) return;
    Object.assign(tab, newRequest(result.request), { id: tab.id, name: 'cURL 导入', dirty: true });
    renderTabs(); renderRequest();
    hideModal('curl'); toast('cURL 已解析并填入');
  } catch (err) { toast(err.message, true); }
}

/* ---------- 事件绑定 ---------- */
function bind() {
  $('#as-tab-add')?.addEventListener('click', () => { newTab(); renderTabs(); renderRequest(); renderResponse(); });
  $('#as-tabs')?.addEventListener('click', (event) => {
    const close = event.target.closest('[data-close-tab]');
    if (close) {
      event.stopPropagation();
      const id = close.dataset.closeTab;
      state.tabs = state.tabs.filter((t) => t.id !== id);
      if (!state.tabs.length) newTab();
      if (!state.tabs.some((t) => t.id === state.activeId)) state.activeId = state.tabs[0].id;
      renderTabs(); renderRequest(); renderResponse(); scheduleSave();
      return;
    }
    const tabEl = event.target.closest('[data-tab]');
    if (tabEl) { state.activeId = tabEl.dataset.tab; renderTabs(); renderRequest(); renderResponse(); }
  });
  $('#as-tabs')?.addEventListener('dblclick', (event) => {
    const tabEl = event.target.closest('[data-tab]');
    const tab = tabEl && state.tabs.find((t) => t.id === tabEl.dataset.tab);
    if (tab) { const name = window.prompt('请求名称', tab.name); if (name) { tab.name = name.trim(); renderTabs(); scheduleSave(); } }
  });

  $('#as-send')?.addEventListener('click', sendRequest);
  $('#as-url')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendRequest(); });
  $('#as-save')?.addEventListener('click', openSaveModal);
  $('#as-save-confirm')?.addEventListener('click', confirmSave);
  $('#as-method')?.addEventListener('change', (e) => { const t = active(); if (t) { t.method = e.target.value; t.dirty = true; renderTabs(); renderRequest(); } });
  $('#as-url')?.addEventListener('input', (e) => { const t = active(); if (t) { t.url = e.target.value; t.dirty = true; renderTabs(); scheduleSave(); } });

  $$('.as-req-tab').forEach((b) => b.addEventListener('click', () => {
    state.reqTab = b.dataset.req;
    $$('.as-req-tab').forEach((x) => x.classList.toggle('is-active', x === b));
    $$('.as-req-panel').forEach((p) => p.classList.toggle('is-active', p.dataset.reqPanel === state.reqTab));
  }));
  $$('.as-res-tab').forEach((b) => b.addEventListener('click', () => {
    state.resTab = b.dataset.res;
    $$('.as-res-tab').forEach((x) => x.classList.toggle('is-active', x === b));
    [['body', '#as-res-body'], ['headers', '#as-res-headers'], ['cookies', '#as-res-cookies']].forEach(([key, sel]) => {
      $(sel)?.classList.toggle('is-active', key === state.resTab);
    });
  }));

  $$('[data-add]').forEach((b) => b.addEventListener('click', () => {
    const kind = b.dataset.add;
    if (kind === 'env') {
      const vars = currentVariables();
      vars[`变量${Object.keys(vars).length + 1}`] = '';
      state.data.environment.variables = vars;
      renderEnvRows(); collectEnvRows();
      return;
    }
    const t = active();
    if (!t) return;
    const list = kind === 'params' ? t.params : kind === 'headers' ? t.headers : t.form;
    list.push({ key: '', value: '', enabled: true });
    renderKv(kind); scheduleSave();
  }));

  document.addEventListener('input', (e) => {
    const target = e.target;
    const t = active();
    const kindField = target.getAttribute && target.getAttribute('data-kv-key');
    const valueField = target.getAttribute && target.getAttribute('data-kv-value');
    if (kindField || valueField) {
      const kind = kindField || valueField;
      const i = Number(target.dataset.index);
      const list = kind === 'params' ? t?.params : kind === 'headers' ? t?.headers : t?.form;
      if (list && list[i]) { list[i][kindField ? 'key' : 'value'] = target.value; scheduleSave(); }
      return;
    }
    if (target.dataset && target.dataset.auth && t) {
      t.auth[target.dataset.auth] = target.value; scheduleSave();
    }
    if (target.dataset && target.dataset.envKey != null) { collectEnvRows(); }
    if (target.dataset && target.dataset.envValue != null) { collectEnvRows(); }
  });
  document.addEventListener('change', (e) => {
    const target = e.target;
    const t = active();
    if (target.dataset && target.dataset.kvEnable) {
      const list = target.dataset.kvEnable === 'params' ? t?.params : target.dataset.kvEnable === 'headers' ? t?.headers : t?.form;
      if (list && list[Number(target.dataset.index)]) list[Number(target.dataset.index)].enabled = target.checked;
      scheduleSave();
    }
  });
  document.addEventListener('click', (e) => {
    const target = e.target;
    const remove = target.getAttribute && target.getAttribute('data-kv-remove');
    if (remove) {
      const list = remove === 'params' ? active()?.params : remove === 'headers' ? active()?.headers : active()?.form;
      if (list) list.splice(Number(target.dataset.index), 1);
      renderKv(remove); scheduleSave(); return;
    }
    if (target.dataset && target.dataset.envRemove != null) {
      const vars = currentVariables();
      delete vars[Object.keys(vars)[Number(target.dataset.envRemove)]];
      state.data.environment.variables = vars; renderEnvRows(); collectEnvRows(); return;
    }
  });

  $('#as-body-mode')?.addEventListener('change', (e) => {
    const t = active(); if (!t) return;
    t.bodyMode = e.target.value; t.dirty = true;
    $('#as-form-wrap').classList.toggle('is-hidden', t.bodyMode !== 'form');
    $('#as-body-text').classList.toggle('is-hidden', t.bodyMode === 'form' || t.bodyMode === 'none');
    if (t.bodyMode === 'form') renderKv('form');
    scheduleSave();
  });
  $('#as-body-text')?.addEventListener('input', (e) => { const t = active(); if (t) { t.body = e.target.value; scheduleSave(); } });
  $('#as-body-format')?.addEventListener('click', () => {
    const node = $('#as-body-text');
    try { node.value = JSON.stringify(JSON.parse(node.value), null, 2); const t = active(); if (t) t.body = node.value; toast('JSON 已格式化'); }
    catch { toast('不是合法 JSON，未做修改', true); }
  });
  $('#as-auth-type')?.addEventListener('change', (e) => { const t = active(); if (t) { t.auth.type = e.target.value; renderAuth(); scheduleSave(); } });

  $$('.as-side-tab').forEach((b) => b.addEventListener('click', () => { state.sideTab = b.dataset.side; renderSide(); }));
  $('#as-side-body')?.addEventListener('click', (e) => {
    const target = e.target;
    if (target.dataset && target.dataset.openReq) { openCollectionRequest(target.dataset.openReq); return; }
    if (target.dataset && target.dataset.openHistory) { openHistory(target.dataset.openHistory); return; }
    if (target.dataset && target.dataset.delReq) {
      const [colId, reqId] = target.dataset.delReq.split('|');
      const col = (state.data.collections || []).find((c) => c.id === colId);
      if (col) col.requests = (col.requests || []).filter((r) => r.id !== reqId);
      renderSide(); scheduleSave(); return;
    }
    if (target.dataset && target.dataset.delCol) {
      state.data.collections = (state.data.collections || []).filter((c) => c.id !== target.dataset.delCol);
      renderSide(); scheduleSave(); return;
    }
    if (target.dataset && target.dataset.delCookie) {
      state.data.cookies.splice(Number(target.dataset.delCookie), 1);
      renderSide(); scheduleSave();
    }
  });
  $('#as-collection-add')?.addEventListener('click', () => {
    const name = window.prompt('新集合名称', '我的请求');
    if (!name) return;
    state.data.collections.push({ id: uid('col'), name: name.trim(), requests: [] });
    renderSide(); scheduleSave();
  });

  $('#as-env-manage')?.addEventListener('click', () => { renderEnvSelect(); showModal('env'); });
  $('#as-env-select')?.addEventListener('change', (e) => {
    const env = (state.data.environments || []).find((x) => x.name === e.target.value);
    if (env) { state.data.environment = JSON.parse(JSON.stringify(env)); renderEnvRows(); scheduleSave(); }
  });
  $('#as-env-name-select')?.addEventListener('change', (e) => {
    const env = (state.data.environments || []).find((x) => x.name === e.target.value);
    if (env) { state.data.environment = JSON.parse(JSON.stringify(env)); renderEnvRows(); scheduleSave(); }
  });
  $('#as-env-add')?.addEventListener('click', () => {
    const name = window.prompt('新环境名称', `环境${(state.data.environments || []).length + 1}`);
    if (!name) return;
    const env = { name: name.trim(), variables: {} };
    state.data.environments.push(env); state.data.environment = JSON.parse(JSON.stringify(env));
    renderEnvSelect(); scheduleSave();
  });
  $('#as-env-delete')?.addEventListener('click', () => {
    const name = state.data.environment && state.data.environment.name;
    state.data.environments = (state.data.environments || []).filter((e) => e.name !== name);
    state.data.environment = state.data.environments[0] || { name: '默认环境', variables: {} };
    renderEnvSelect(); scheduleSave();
  });

  $('#as-curl-import')?.addEventListener('click', () => showModal('curl'));
  $('#as-curl-apply')?.addEventListener('click', importCurl);
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => hideModal(b.dataset.close)));
  $$('.as-modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('is-hidden'); }));

  $('#as-copy-body')?.addEventListener('click', async () => {
    const text = $('#as-res-body').textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制到剪贴板');
    } catch {
      const tmp = document.createElement('textarea');
      tmp.value = text; document.body.appendChild(tmp); tmp.select();
      try { document.execCommand('copy'); toast('已复制到剪贴板'); }
      catch { toast('复制失败', true); }
      tmp.remove();
    }
  });

  const bar = $('.ui-winbar');
  if (bar && api && typeof api.companionAction === 'function') {
    const ctl = (action) => {
      const result = api.companionAction(action, { target: bar.dataset.win });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    };
    bar.querySelector('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
    bar.querySelector('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
    bar.querySelector('.ui-win-close')?.addEventListener('click', () => window.close());
  }
}

async function init() {
  bind();
  try {
    await loadData();
    if (!(state.data.environments || []).length) {
      state.data.environments = [JSON.parse(JSON.stringify(state.data.environment || { name: '默认环境', variables: {} }))];
    }
  } catch (err) {
    newTab();
    toast(`读取本地数据失败：${err.message}`, true);
  }
  renderTabs(); renderRequest(); renderResponse(); renderSide(); renderEnvSelect();
}

init();
