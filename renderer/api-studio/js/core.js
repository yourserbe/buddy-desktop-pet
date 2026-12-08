/* Buddy API Studio v4.3.0 · 核心：命名空间、状态、请求模型、变量作用域、持久化。
 * 渲染层 CSP 为 connect-src 'none'：所有网络动作都通过 window.buddyAPI.apiStudioAction 交给主进程。
 * 约束：渲染层不得出现任何直接联网的调用，也不得出现 http(s):// 字面量。
 */
'use strict';

window.AS = window.AS || {};

(function initCore(AS) {
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const esc = (value) => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const api = window.buddyAPI;

  const state = {
    tabs: [],
    activeId: '',
    sideTab: 'collections',
    reqTab: 'params',
    resTab: 'body',
    resView: 'pretty',
    bodySearch: '',
    busy: false,
    currentRequestId: '',
    saveTimer: null,
    toastTimer: null,
    wsTimer: null,
    ws: { id: '', url: '', messages: [], state: 'idle', headers: [] },
    runner: { running: false, stop: false, results: [], progress: 0, total: 0, log: [] },
    sideSearch: '',
    data: {
      version: 2,
      collections: [],
      environment: { name: '默认环境', variables: {} },
      environments: [],
      globals: {},
      history: [],
      cookies: [],
      tabs: [],
      settings: { timeout: 30000, followRedirects: true, maxRedirects: 5, verifySsl: true, keepCookies: true, prettyPrint: true }
    }
  };

  const uid = (prefix) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  /* ---------- 提示 ---------- */
  function toast(message, isError) {
    const node = $('#as-toast');
    if (!node) return;
    node.textContent = String(message || '');
    node.dataset.error = isError ? 'true' : 'false';
    node.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => node.classList.remove('show'), 2600);
  }

  /* ---------- IPC ---------- */
  function unwrap(result) {
    if (!result || typeof result !== 'object') throw new Error('请求失败');
    if (result.ok === false) throw new Error((result.error && result.error.message) || '请求失败');
    return (result.data && typeof result.data === 'object') ? result.data : result;
  }
  async function call(action, payload) {
    if (!api || typeof api.apiStudioAction !== 'function') throw new Error('当前环境不支持接口调试');
    return unwrap(await api.apiStudioAction(action, payload || {}));
  }

  /* ---------- 请求模型 ---------- */
  function newRequest(patch) {
    return Object.assign({
      method: 'GET',
      url: '',
      params: [],
      pathVars: {},
      headers: [],
      bodyMode: 'none',
      body: '',
      form: [],
      urlencoded: [],
      graphql: { query: '', variables: '' },
      binary: null,
      auth: { type: 'none', bearer: '', user: '', pass: '', keyName: 'X-API-Key', keyValue: '', keyIn: 'header', oauth: null },
      prerequest: '',
      tests: '',
      scriptsDisabled: false,
      settings: { timeout: 0, followRedirects: true, verifySsl: true },
      description: '',
      examples: [],
      source: null
    }, patch || {});
  }

  function newTab(patch) {
    const tab = Object.assign({
      id: uid('tab'),
      name: '未命名请求',
      dirty: false,
      response: null,
      testResults: [],
      consoleLogs: [],
      lastError: ''
    }, newRequest(patch || {}));
    state.tabs.push(tab);
    state.activeId = tab.id;
    return tab;
  }

  const active = () => state.tabs.find((t) => t.id === state.activeId) || null;

  /* ---------- 变量作用域 ---------- */
  function envVariables() {
    const env = state.data.environment || { variables: {} };
    return env.variables && typeof env.variables === 'object' ? env.variables : {};
  }
  function globalVariables() {
    return state.data.globals && typeof state.data.globals === 'object' ? state.data.globals : {};
  }
  function collectionVariablesFor(tab) {
    const col = findCollectionByItem(tab && tab.source ? tab.source.collectionId : '');
    return col && col.variables && typeof col.variables === 'object' ? col.variables : {};
  }
  function scopeFor(tab) {
    const local = (tab && tab.localVars) || {};
    const data = (tab && tab.dataVars) || {};
    return {
      environment: envVariables(),
      collection: collectionVariablesFor(tab),
      globals: globalVariables(),
      local,
      data
    };
  }
  function mergedVariables(tab) {
    const scope = scopeFor(tab);
    return Object.assign({}, scope.data, scope.globals, scope.collection, scope.environment, scope.local);
  }
  /** 把主进程脚本返回的变量写回各作用域。 */
  function applyScriptVariables(tab, variables) {
    if (!tab || !variables) return;
    if (variables.environment) {
      state.data.environment.variables = Object.assign({}, envVariables(), variables.environment);
      const name = state.data.environment.name;
      const idx = (state.data.environments || []).findIndex((e) => e.name === name);
      if (idx >= 0) state.data.environments[idx] = JSON.parse(JSON.stringify(state.data.environment));
    }
    if (variables.globals) state.data.globals = Object.assign({}, globalVariables(), variables.globals);
    if (variables.collection) {
      const col = findCollectionByItem(tab.source ? tab.source.collectionId : '');
      if (col) col.variables = Object.assign({}, col.variables || {}, variables.collection);
    }
    if (variables.local) tab.localVars = Object.assign({}, tab.localVars || {}, variables.local);
    if (variables.data) tab.dataVars = Object.assign({}, tab.dataVars || {}, variables.data);
  }

  /* ---------- URL / 认证 / 请求体 ---------- */
  function enabledRows(rows) {
    return (Array.isArray(rows) ? rows : []).filter((r) => r && r.enabled !== false && String(r.key || '').trim());
  }

  /** 路径变量：把 URL 里的 :name 换成 pathVars 里的值。 */
  function applyPathVars(url, pathVars) {
    let out = String(url || '');
    const vars = pathVars && typeof pathVars === 'object' ? pathVars : {};
    for (const [key, value] of Object.entries(vars)) {
      if (!key) continue;
      const re = new RegExp(`:${key}(?![\\w-])`, 'g');
      out = out.replace(re, encodeURIComponent(String(value == null ? '' : value)));
    }
    return out;
  }

  /** 从 URL 里提取 :name 形式的路径变量名。 */
  function detectPathVars(url) {
    const names = [];
    const re = /:([A-Za-z_][\w-]{0,40})/g;
    const text = String(url || '');
    let match = re.exec(text);
    while (match) {
      if (!names.includes(match[1])) names.push(match[1]);
      match = re.exec(text);
    }
    return names;
  }

  /** 把 Params 拼到 URL 查询串。 */
  function urlWithParams(tab) {
    const base = applyPathVars(String(tab.url || '').trim(), tab.pathVars);
    const rows = enabledRows(tab.params);
    if (!rows.length) return base;
    const query = rows.map((p) => `${encodeURIComponent(String(p.key).trim())}=${encodeURIComponent(String(p.value == null ? '' : p.value))}`).join('&');
    if (!base) return `?${query}`;
    return `${base}${base.includes('?') ? '&' : '?'}${query}`;
  }

  /** 认证 → 请求头（发送时生成，不写进 URL）。 */
  function authHeaders(tab) {
    const auth = tab.auth || {};
    const out = [];
    let effective = auth;
    if (auth.type === 'inherit') {
      const col = findCollectionByItem(tab.source ? tab.source.collectionId : '');
      effective = (col && col.auth) || { type: 'none' };
    }
    if (effective.type === 'bearer' && effective.bearer) {
      out.push({ key: 'Authorization', value: `Bearer ${effective.bearer}`, enabled: true });
    } else if (effective.type === 'basic' && (effective.user || effective.pass)) {
      const raw = `${effective.user || ''}:${effective.pass || ''}`;
      out.push({ key: 'Authorization', value: `Basic ${btoa(unescape(encodeURIComponent(raw)))}`, enabled: true });
    } else if (effective.type === 'apikey' && effective.keyName) {
      if (effective.keyIn === 'query') return { headers: out, query: [{ key: effective.keyName, value: effective.keyValue || '', enabled: true }] };
      out.push({ key: effective.keyName, value: effective.keyValue || '', enabled: true });
    } else if (effective.type === 'oauth2' && effective.oauth && effective.oauth.accessToken) {
      out.push({ key: 'Authorization', value: `Bearer ${effective.oauth.accessToken}`, enabled: true });
    }
    return { headers: out, query: [] };
  }

  /** 表单编码：保留 {{变量}} 占位符不编码，便于主进程替换变量。 */
  function encodeFormPart(text) {
    return String(text == null ? '' : text)
      .split(/(\{\{\s*[\w.$@-]{1,80}\s*\}\})/)
      .map((part, i) => (i % 2 === 1 ? part : encodeURIComponent(part)))
      .join('');
  }

  /** x-www-form-urlencoded 行 → 请求体文本。 */
  function urlencodedText(tab) {
    return enabledRows(tab.urlencoded)
      .map((row) => `${encodeFormPart(String(row.key).trim())}=${encodeFormPart(row.value == null ? '' : row.value)}`)
      .join('&');
  }

  /** 组装发给主进程的请求载荷。 */
  function toPayload(tab, extra) {
    const auth = authHeaders(tab);
    const url = urlWithParams(tab);
    const withAuthQuery = auth.query.length
      ? `${url}${url.includes('?') ? '&' : '?'}${auth.query.map((q) => `${encodeURIComponent(q.key)}=${encodeURIComponent(q.value)}`).join('&')}`
      : url;
    const settings = state.data.settings || {};
    const tabSettings = tab.settings || {};
    const bodyMode = tab.bodyMode || 'none';
    const body = bodyMode === 'urlencoded' && enabledRows(tab.urlencoded).length
      ? urlencodedText(tab)
      : (tab.body || '');
    return Object.assign({
      requestId: state.currentRequestId,
      method: tab.method,
      url: withAuthQuery,
      headers: [...(tab.headers || []), ...auth.headers],
      bodyMode,
      body,
      form: tab.form || [],
      urlencoded: tab.urlencoded || [],
      graphql: tab.graphql || { query: '', variables: '' },
      binary: tab.binary || null,
      variables: mergedVariables(tab),
      cookies: state.data.cookies || [],
      keepCookies: settings.keepCookies !== false,
      timeout: Number(tabSettings.timeout) > 0 ? Number(tabSettings.timeout) : (Number(settings.timeout) || 30000),
      followRedirects: tabSettings.followRedirects !== false && settings.followRedirects !== false,
      maxRedirects: Number(settings.maxRedirects) || 5,
      verifySsl: tabSettings.verifySsl !== false && settings.verifySsl !== false
    }, extra || {});
  }

  /* ---------- 集合树 ---------- */
  function walkItems(items, visit, parent) {
    for (const item of Array.isArray(items) ? items : []) {
      if (!item) continue;
      visit(item, parent);
      if (item.type === 'folder') walkItems(item.items, visit, item);
    }
  }
  function findItem(items, id) {
    let found = null;
    walkItems(items, (item) => { if (!found && item.id === id) found = item; });
    return found;
  }
  function findCollectionByItem(collectionId) {
    if (!collectionId) return null;
    return (state.data.collections || []).find((c) => c.id === collectionId) || null;
  }
  function findCollectionOfItem(itemId) {
    for (const col of state.data.collections || []) {
      if (findItem(col.items, itemId)) return col;
    }
    return null;
  }
  function removeItem(items, id) {
    const list = Array.isArray(items) ? items : [];
    const idx = list.findIndex((i) => i && i.id === id);
    if (idx >= 0) { list.splice(idx, 1); return true; }
    for (const item of list) {
      if (item && item.type === 'folder' && removeItem(item.items, id)) return true;
    }
    return false;
  }
  function cloneItem(item) {
    return JSON.parse(JSON.stringify(item));
  }
  function duplicateItem(item) {
    const copy = cloneItem(item);
    copy.id = uid(copy.type === 'folder' ? 'folder' : 'req');
    copy.name = `${item.name} 副本`;
    const reId = (list) => (list || []).map((child) => {
      const next = Object.assign({}, child, { id: uid(child.type === 'folder' ? 'folder' : 'req') });
      if (child.type === 'folder') next.items = reId(child.items);
      return next;
    });
    if (copy.type === 'folder') copy.items = reId(copy.items);
    return copy;
  }
  /** 收集集合（或文件夹）下的全部请求（深度优先）。 */
  function flattenRequests(items, out) {
    const list = out || [];
    for (const item of Array.isArray(items) ? items : []) {
      if (!item) continue;
      if (item.type === 'folder') flattenRequests(item.items, list);
      else list.push(item);
    }
    return list;
  }
  function countItems(items) {
    return flattenRequests(items).length;
  }
  /** 所有文件夹（用于保存对话框）。 */
  function folderOptions(collection) {
    const out = [];
    const walk = (items, depth) => {
      for (const item of Array.isArray(items) ? items : []) {
        if (item && item.type === 'folder') {
          out.push({ id: item.id, name: `${'　'.repeat(depth)}${item.name}` });
          walk(item.items, depth + 1);
        }
      }
    };
    walk(collection ? collection.items : [], 0);
    return out;
  }
  function parentFolderOf(collection, itemId) {
    let found = null;
    const walk = (items, parent) => {
      for (const item of Array.isArray(items) ? items : []) {
        if (!item) continue;
        if (item.id === itemId) { found = parent; return; }
        if (item.type === 'folder') walk(item.items, item);
      }
    };
    walk(collection ? collection.items : [], null);
    return found;
  }

  /* ---------- 格式化 ---------- */
  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  }
  function formatTime(ms) {
    const n = Number(ms) || 0;
    return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`;
  }
  function formatClock(at) {
    if (!at) return '';
    const d = new Date(at);
    const pad = (v) => String(v).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  function statusKind(code) {
    const n = Number(code) || 0;
    if (n >= 500) return 'server';
    if (n >= 400) return 'client';
    if (n >= 300) return 'redirect';
    if (n >= 200) return 'ok';
    return 'idle';
  }
  function methodKind(method) {
    const m = String(method || 'GET').toLowerCase();
    return ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(m) ? m : 'get';
  }

  /** CSV → 对象数组（首行为表头）。 */
  function parseCsv(text) {
    const rows = [];
    const lines = String(text || '').replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim());
    if (!lines.length) return rows;
    const split = (line) => {
      const out = [];
      let cur = '';
      let quoted = false;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (quoted) {
          if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
          else if (ch === '"') quoted = false;
          else cur += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { out.push(cur); cur = ''; }
        else cur += ch;
      }
      out.push(cur);
      return out;
    };
    const header = split(lines[0]).map((h) => h.trim());
    for (let i = 1; i < lines.length; i += 1) {
      const cells = split(lines[i]);
      const row = {};
      header.forEach((key, idx) => { if (key) row[key] = cells[idx] == null ? '' : cells[idx]; });
      rows.push(row);
    }
    return rows;
  }

  /* ---------- 持久化 ---------- */
  function snapshot() {
    const tabs = state.tabs.map((t) => {
      const copy = Object.assign({}, t);
      delete copy.response;
      delete copy.testResults;
      delete copy.consoleLogs;
      delete copy.localVars;
      delete copy.dataVars;
      if (copy.binary) copy.binary = { filename: copy.binary.filename, mime: copy.binary.mime, base64: '' };
      if (Array.isArray(copy.form)) {
        copy.form = copy.form.map((f) => (f && f.type === 'file' ? Object.assign({}, f, { base64: '' }) : f));
      }
      return copy;
    });
    return Object.assign({}, state.data, { tabs });
  }
  function scheduleSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      call('save', { data: snapshot() }).catch((err) => toast(`本地保存失败：${err.message}`, true));
    }, 700);
  }
  async function loadData() {
    const result = await call('load');
    if (result && result.data) state.data = Object.assign({}, state.data, result.data);
    const savedTabs = Array.isArray(state.data.tabs) ? state.data.tabs : [];
    if (savedTabs.length) {
      state.tabs = savedTabs.map((t) => Object.assign(newRequest(t), {
        id: t.id || uid('tab'),
        response: null,
        testResults: [],
        consoleLogs: [],
        localVars: {},
        dataVars: {}
      }));
      state.activeId = state.tabs[0].id;
    } else {
      newTab({ name: '示例 · 网络状态', method: 'GET', url: 'https:' + '//api.ipify.org?format=json' });
    }
    if (!(state.data.environments || []).length) {
      state.data.environments = [JSON.parse(JSON.stringify(state.data.environment || { name: '默认环境', variables: {} }))];
    }
  }

  AS.core = {
    $, $$, esc, api, state, uid, toast, call, unwrap,
    newRequest, newTab, active,
    envVariables, globalVariables, scopeFor, mergedVariables, applyScriptVariables,
    enabledRows, applyPathVars, detectPathVars, urlWithParams, authHeaders, encodeFormPart, urlencodedText, toPayload,
    walkItems, findItem, findCollectionByItem, findCollectionOfItem, removeItem, cloneItem,
    duplicateItem, flattenRequests, countItems, folderOptions, parentFolderOf,
    formatBytes, formatTime, formatClock, statusKind, methodKind, parseCsv,
    snapshot, scheduleSave, loadData
  };
}(window.AS));
