/* Buddy API Studio v4.3.0 · 动作：发送（含脚本）、集合运行器、导入导出、代码生成、文档、WebSocket。
 * 所有网络与文件写入都经由主进程动作；渲染层不直接联网。
 */
'use strict';

(function initActions(AS) {
  const {
    $, $$, esc, state, uid, toast, call, active, newRequest, newTab, scopeFor, mergedVariables,
    applyScriptVariables, toPayload, findItem, findCollectionByItem, findCollectionOfItem, removeItem,
    duplicateItem, flattenRequests, countItems, parentFolderOf, formatBytes, formatTime, parseCsv,
    scheduleSave, snapshot, statusKind
  } = AS.core;
  const views = AS.views;

  /* ---------- 复制 ---------- */
  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(String(text == null ? '' : text));
      toast(label || '已复制到剪贴板');
    } catch {
      const tmp = document.createElement('textarea');
      tmp.value = String(text == null ? '' : text);
      document.body.appendChild(tmp);
      tmp.select();
      try { document.execCommand('copy'); toast(label || '已复制到剪贴板'); }
      catch { toast('复制失败', true); }
      tmp.remove();
    }
  }

  /* ---------- 脚本 ---------- */
  async function runScript(tab, phase, response, requestEcho) {
    const code = phase === 'prerequest' ? tab.prerequest : tab.tests;
    if (!code || tab.scriptsDisabled) return { tests: [], logs: [], request: null };
    const scope = scopeFor(tab);
    const context = {
      request: requestEcho || {
        url: toPayload(tab).url,
        method: tab.method,
        headers: (tab.headers || []).concat(AS.core.authHeaders(tab).headers),
        bodyMode: tab.bodyMode,
        body: tab.body || ''
      },
      response: response || null,
      variables: {
        environment: scope.environment,
        collection: scope.collection,
        globals: scope.globals,
        local: scope.local || {},
        data: scope.data || {}
      },
      info: {
        requestName: tab.name,
        requestId: tab.id,
        iteration: Number(tab.iteration) || 1,
        iterationCount: Number(tab.iterationCount) || 1
      }
    };
    const result = await call('script', { phase, code, context, timeout: 5000 });
    if (result.variables) applyScriptVariables(tab, result.variables);
    if (result.ok === false && result.error) {
      return { tests: result.tests || [], logs: result.logs || [], request: result.request || null, error: result.error.message };
    }
    return { tests: result.tests || [], logs: result.logs || [], request: result.request || null, error: '' };
  }

  /* ---------- 发送 ---------- */
  async function executeRequest(tab, options) {
    const opts = options || {};
    const payload = toPayload(tab);
    state.currentRequestId = uid('req');
    payload.requestId = state.currentRequestId;

    // 1) Pre-request 脚本可改写请求
    const pre = await runScript(tab, 'prerequest', null, {
      url: payload.url,
      method: payload.method,
      headers: payload.headers,
      bodyMode: payload.bodyMode,
      body: payload.body
    });
    if (pre.request) {
      payload.url = pre.request.url || payload.url;
      payload.method = pre.request.method || payload.method;
      payload.headers = Array.isArray(pre.request.headers) ? pre.request.headers : payload.headers;
      payload.bodyMode = pre.request.bodyMode || payload.bodyMode;
      payload.body = pre.request.body != null ? pre.request.body : payload.body;
      payload.variables = mergedVariables(tab);
    }

    // 2) 发请求
    const result = await call('send', payload);

    // 3) Cookie 与历史
    if (result.ok !== false && Array.isArray(result.cookies)) {
      state.data.cookies = result.cookies;
    }
    if (!opts.noHistory && result.ok !== false) {
      state.data.history.unshift({
        id: uid('h'),
        at: Date.now(),
        method: payload.method,
        url: payload.url,
        status: result.status,
        duration: result.duration,
        request: {
          method: tab.method,
          url: tab.url,
          params: tab.params,
          pathVars: tab.pathVars,
          headers: tab.headers,
          bodyMode: tab.bodyMode,
          body: tab.body,
          form: tab.form,
          urlencoded: tab.urlencoded,
          graphql: tab.graphql,
          auth: tab.auth,
          prerequest: tab.prerequest,
          tests: tab.tests,
          settings: tab.settings
        }
      });
      state.data.history = state.data.history.slice(0, 200);
    }

    // 4) Tests 脚本
    const post = result.ok === false
      ? { tests: [], logs: [], error: '' }
      : await runScript(tab, 'test', result, {
        url: payload.url,
        method: payload.method,
        headers: payload.headers,
        bodyMode: payload.bodyMode,
        body: payload.body
      });

    return { result, pre, post, payload };
  }

  async function sendRequest() {
    const tab = active();
    if (!tab || state.busy) return;
    if (!String(tab.url || '').trim()) { toast('请先填写请求地址', true); return; }
    state.busy = true;
    const sendBtn = $('#as-send');
    const cancelBtn = $('#as-cancel');
    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = '发送中…'; }
    if (cancelBtn) cancelBtn.classList.remove('is-hidden');
    try {
      const { result, pre, post } = await executeRequest(tab, {});
      tab.response = result;
      tab.testResults = post.tests || [];
      tab.consoleLogs = [...(pre.logs || []), ...(post.logs || [])];
      tab.lastError = pre.error || post.error || '';
      if (tab.lastError) toast(`脚本错误：${tab.lastError}`, true);
      views.renderResponse();
      views.renderSide();
      scheduleSave();
      toast(result.ok === false ? `请求失败：${(result.error && result.error.message) || ''}` : `${result.status} · ${formatTime(result.duration)}`,
        result.ok === false);
    } catch (err) {
      tab.response = { ok: false, error: { message: err.message } };
      tab.testResults = [];
      tab.consoleLogs = [];
      views.renderResponse();
      toast(err.message, true);
    } finally {
      state.busy = false;
      state.currentRequestId = '';
      if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = '发送'; }
      if (cancelBtn) cancelBtn.classList.add('is-hidden');
    }
  }

  async function cancelRequest() {
    if (!state.currentRequestId) return;
    try { await call('cancel', { requestId: state.currentRequestId }); toast('已取消请求'); }
    catch (err) { toast(err.message, true); }
  }

  /* ---------- OAuth2 ---------- */
  async function fetchOAuthToken() {
    const tab = active();
    if (!tab) return;
    const auth = tab.auth || {};
    const oauth = auth.oauth || {};
    const vars = mergedVariables(tab);
    const resolve = (text) => String(text == null ? '' : text).replace(/\{\{\s*([\w.$@-]{1,80})\s*\}\}/g, (m, key) => (
      Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : m
    ));
    const status = $('#as-oauth-status');
    if (status) status.textContent = '正在获取令牌…';
    try {
      const result = await call('oauthToken', {
        grantType: oauth.grantType || 'client_credentials',
        clientAuth: oauth.clientAuth || 'header',
        accessTokenUrl: resolve(oauth.accessTokenUrl),
        clientId: resolve(oauth.clientId),
        clientSecret: resolve(oauth.clientSecret),
        scope: resolve(oauth.scope),
        username: resolve(oauth.username),
        password: resolve(oauth.password),
        refreshToken: resolve(oauth.refreshToken)
      });
      if (result.ok === false) throw new Error((result.error && result.error.message) || '获取令牌失败');
      tab.auth.oauth = Object.assign({}, oauth, {
        accessToken: result.accessToken || '',
        tokenType: result.tokenType || 'Bearer',
        expiresIn: result.expiresIn || 0
      });
      views.renderAuth();
      scheduleSave();
      toast(result.accessToken ? '令牌获取成功' : '响应里没有 access_token', !result.accessToken);
    } catch (err) {
      if (status) status.textContent = `获取失败：${err.message}`;
      toast(err.message, true);
    }
  }

  /* ---------- 集合 / 标签 ---------- */
  function openItem(itemId) {
    const col = findCollectionOfItem(itemId);
    const item = col ? findItem(col.items, itemId) : null;
    if (!item || item.type === 'folder') return;
    const tab = active();
    if (!tab) return;
    Object.assign(tab, newRequest(item), {
      id: tab.id,
      name: item.name,
      response: null,
      testResults: [],
      consoleLogs: [],
      dirty: false,
      source: { collectionId: col.id, itemId: item.id }
    });
    views.renderTabs();
    views.renderRequest();
    views.renderResponse();
    toast(`已载入「${item.name}」`);
  }

  function openHistory(id) {
    const item = (state.data.history || []).find((h) => h.id === id);
    if (!item || !item.request) return;
    const tab = active();
    if (!tab) return;
    Object.assign(tab, newRequest(item.request), {
      id: tab.id,
      name: `${item.method} ${item.url}`.slice(0, 40),
      response: null,
      testResults: [],
      consoleLogs: [],
      dirty: true,
      source: null
    });
    views.renderTabs();
    views.renderRequest();
    views.renderResponse();
    toast('已恢复历史请求');
  }

  function addCollection() {
    const name = window.prompt('新集合名称', '我的请求');
    if (!name) return;
    state.data.collections.push({
      id: uid('col'), name: name.trim(), description: '', variables: {}, auth: { type: 'none' }, items: []
    });
    views.renderSide();
    scheduleSave();
  }

  function addFolder(parentId) {
    const col = findCollectionByItem(parentId) || (state.data.collections || []).find((c) => c.id === parentId);
    if (!col) return;
    const name = window.prompt('新文件夹名称', '新文件夹');
    if (!name) return;
    const folder = { id: uid('folder'), type: 'folder', name: name.trim(), description: '', items: [] };
    const parent = findItem(col.items, parentId);
    if (parent && parent.type === 'folder') parent.items.push(folder);
    else col.items.push(folder);
    views.renderSide();
    scheduleSave();
  }

  function addRequestTo(parentId) {
    const col = findCollectionByItem(parentId) || (state.data.collections || []).find((c) => c.id === parentId);
    if (!col) return;
    const request = newRequest({ id: uid('req'), type: 'request', name: '新请求' });
    const parent = findItem(col.items, parentId);
    if (parent && parent.type === 'folder') parent.items.push(request);
    else col.items.push(request);
    views.renderSide();
    scheduleSave();
    openItem(request.id);
  }

  function duplicateById(itemId) {
    const col = findCollectionOfItem(itemId);
    if (!col) return;
    const parent = parentFolderOf(col, itemId);
    const list = parent ? parent.items : col.items;
    const idx = list.findIndex((i) => i && i.id === itemId);
    if (idx < 0) return;
    list.splice(idx + 1, 0, duplicateItem(list[idx]));
    views.renderSide();
    scheduleSave();
  }

  function deleteById(itemId) {
    const col = findCollectionOfItem(itemId);
    if (!col) return;
    if (!window.confirm('确定删除？')) return;
    removeItem(col.items, itemId);
    state.tabs.forEach((t) => { if (t.source && t.source.itemId === itemId) t.source = null; });
    views.renderSide();
    scheduleSave();
  }

  function renameItem(itemId) {
    const col = findCollectionOfItem(itemId);
    const item = col ? findItem(col.items, itemId) : null;
    if (!item) return;
    const name = window.prompt('重命名', item.name);
    if (!name) return;
    item.name = name.trim();
    views.renderSide();
    scheduleSave();
  }

  function renameCollection(colId) {
    const col = findCollectionByItem(colId);
    if (!col) return;
    const name = window.prompt('集合名称', col.name);
    if (!name) return;
    col.name = name.trim();
    views.renderSide();
    scheduleSave();
  }

  function deleteCollection(colId) {
    if (!window.confirm('确定删除整个集合？')) return;
    state.data.collections = (state.data.collections || []).filter((c) => c.id !== colId);
    state.tabs.forEach((t) => { if (t.source && t.source.collectionId === colId) t.source = null; });
    views.renderSide();
    scheduleSave();
  }

  function saveToCollection() {
    const tab = active();
    if (!tab) return;
    const name = String($('#as-save-name').value || '').trim() || `${tab.method} 请求`;
    const colId = $('#as-save-collection').value;
    const folderId = $('#as-save-folder').value;
    const col = findCollectionByItem(colId);
    if (!col) { toast('请选择集合', true); return; }
    const target = folderId ? findItem(col.items, folderId) : null;
    const list = target && target.type === 'folder' ? target.items : col.items;
    const payload = Object.assign({}, newRequest(tab), {
      id: uid('req'),
      type: 'request',
      name,
      savedAt: Date.now()
    });
    delete payload.response;
    delete payload.testResults;
    delete payload.consoleLogs;
    delete payload.localVars;
    delete payload.dataVars;
    // 覆盖同名请求，避免重复堆积。
    const sameName = list.findIndex((i) => i && i.type !== 'folder' && i.name === name);
    if (sameName >= 0) { payload.id = list[sameName].id; list[sameName] = payload; }
    else list.push(payload);
    tab.name = name;
    tab.dirty = false;
    tab.source = { collectionId: col.id, itemId: payload.id };
    views.renderTabs();
    views.renderSide();
    scheduleSave();
    AS.ui.hideModal('save');
    toast(`已保存到「${col.name}」`);
  }

  /* ---------- 导入 / 导出 ---------- */
  async function importText(text) {
    const raw = String(text || '').trim();
    if (!raw) { toast('请先粘贴或选择文件', true); return null; }
    try {
      const result = await call('importCollection', { text: raw });
      if (result.ok === false) throw new Error((result.error && result.error.message) || '导入失败');
      for (const col of result.collections || []) state.data.collections.push(col);
      views.renderSide();
      scheduleSave();
      toast(`已导入 ${result.collections.length} 个集合、${result.requestCount} 个请求`);
      return result;
    } catch (err) {
      toast(err.message, true);
      return null;
    }
  }

  async function exportCollection(colId) {
    const col = findCollectionByItem(colId);
    if (!col) return null;
    try {
      const result = await call('exportCollection', { collection: col });
      if (result.ok === false) throw new Error((result.error && result.error.message) || '导出失败');
      return result;
    } catch (err) {
      toast(err.message, true);
      return null;
    }
  }

  async function saveExportFile(filename, content) {
    try {
      const result = await call('exportFile', { filename, content });
      toast(`已保存到 ${result.path}`);
      return result;
    } catch (err) {
      toast(err.message, true);
      return null;
    }
  }

  function workspaceBackup() {
    return JSON.stringify(Object.assign({}, snapshot(), { tabs: [] }), null, 2);
  }

  /* ---------- 代码生成 ---------- */
  async function generateCode(lang) {
    const tab = active();
    if (!tab) return '';
    try {
      const payload = toPayload(tab);
      const result = await call('codegen', {
        lang,
        request: {
          method: payload.method,
          url: payload.url,
          headers: payload.headers,
          bodyMode: payload.bodyMode,
          body: payload.body,
          form: payload.form,
          graphql: payload.graphql,
          binary: payload.binary
        }
      });
      if (result.ok === false) throw new Error((result.error && result.error.message) || '生成失败');
      return result.code || '';
    } catch (err) {
      toast(err.message, true);
      return '';
    }
  }

  /* ---------- 文档 ---------- */
  function buildDocs(colId) {
    const col = findCollectionByItem(colId);
    if (!col) return '';
    const lines = [`# ${col.name}`, ''];
    if (col.description) lines.push(col.description, '');
    lines.push(`> 共 ${countItems(col.items)} 个请求`, '');
    const walk = (items, depth) => {
      for (const item of items || []) {
        if (!item) continue;
        if (item.type === 'folder') {
          lines.push(`${'#'.repeat(Math.min(6, depth + 2))} ${item.name}`, '');
          walk(item.items, depth + 1);
          continue;
        }
        lines.push(`${'#'.repeat(Math.min(6, depth + 3))} ${item.name}`, '');
        lines.push(`\`${item.method} ${item.url}\``, '');
        if (item.description) lines.push(item.description, '');
        const params = (item.params || []).filter((p) => p && p.key);
        if (params.length) {
          lines.push('**查询参数**', '', '| 键 | 值 | 说明 |', '| --- | --- | --- |');
          for (const p of params) lines.push(`| ${p.key} | ${p.value == null ? '' : p.value} | ${p.description || ''} |`);
          lines.push('');
        }
        const headers = (item.headers || []).filter((h) => h && h.key);
        if (headers.length) {
          lines.push('**请求头**', '', '| 键 | 值 |', '| --- | --- |');
          for (const h of headers) lines.push(`| ${h.key} | ${h.value == null ? '' : h.value} |`);
          lines.push('');
        }
        if (item.bodyMode && item.bodyMode !== 'none') {
          lines.push(`**请求体（${item.bodyMode}）**`, '', '```', String(item.body || '').slice(0, 4000), '```', '');
        }
        if (item.tests) {
          lines.push('**测试脚本**', '', '```javascript', item.tests, '```', '');
        }
      }
    };
    walk(col.items, 0);
    return lines.join('\n');
  }

  /* ---------- 集合运行器 ---------- */
  async function runCollection(colId, options) {
    const col = findCollectionByItem(colId);
    if (!col || state.runner.running) return;
    const opts = options || {};
    const folder = opts.folderId ? findItem(col.items, opts.folderId) : null;
    const requests = flattenRequests(folder && folder.type === 'folder' ? folder.items : col.items);
    if (!requests.length) { toast('这个范围里没有请求', true); return; }
    const iterations = Math.min(50, Math.max(1, Number(opts.iterations) || 1));
    const delay = Math.max(0, Number(opts.delay) || 0);
    const dataset = Array.isArray(opts.data) ? opts.data : [];
    const stopOnError = Boolean(opts.stopOnError);

    state.runner = { running: true, stop: false, results: [], progress: 0, total: requests.length * iterations, log: [] };
    AS.ui.renderRunner();
    for (let round = 0; round < iterations; round += 1) {
      for (const item of requests) {
        if (state.runner.stop) break;
        const tab = Object.assign(newRequest(item), {
          id: uid('run'),
          name: item.name,
          source: { collectionId: col.id, itemId: item.id },
          iteration: round + 1,
          iterationCount: iterations,
          dataVars: dataset.length ? (dataset[round % dataset.length] || {}) : {},
          localVars: {}
        });
        const startedAt = Date.now();
        let record;
        try {
          const { result, post } = await executeRequest(tab, { noHistory: true });
          const tests = post.tests || [];
          record = {
            name: item.name,
            method: tab.method,
            url: result.url || toPayload(tab).url,
            status: result.ok === false ? 0 : result.status,
            duration: result.duration || (Date.now() - startedAt),
            passed: tests.filter((t) => t.passed).length,
            total: tests.length,
            error: result.ok === false ? ((result.error && result.error.message) || '请求失败') : ''
          };
        } catch (err) {
          record = { name: item.name, method: tab.method, url: item.url, status: 0, duration: Date.now() - startedAt, passed: 0, total: 0, error: err.message };
        }
        state.runner.results.push(record);
        state.runner.progress += 1;
        AS.ui.renderRunner();
        if (stopOnError && record.error) { state.runner.stop = true; }
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      }
      if (state.runner.stop) break;
    }
    state.runner.running = false;
    AS.ui.renderRunner();
    const failed = state.runner.results.filter((r) => r.error || (r.total && r.passed !== r.total)).length;
    toast(failed ? `运行完成：${failed} 个请求有问题` : '运行完成：全部通过', failed > 0);
  }

  function stopRunner() {
    state.runner.stop = true;
  }

  function runnerCsv() {
    const rows = [['名称', '方法', '地址', '状态码', '耗时(ms)', '断言通过', '断言总数', '错误']];
    for (const r of state.runner.results) {
      rows.push([r.name, r.method, r.url, String(r.status), String(r.duration), String(r.passed), String(r.total), r.error || '']);
    }
    return rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
  }

  /* ---------- WebSocket ---------- */
  async function wsConnect(url, headers) {
    if (state.ws.id) await wsClose();
    try {
      const result = await call('wsOpen', { url, headers });
      state.ws = { id: result.id, url, messages: [], state: result.state, headers: headers || [] };
      AS.ui.renderWs();
      state.wsTimer = setInterval(pollWs, 400);
      return result;
    } catch (err) {
      toast(err.message, true);
      return null;
    }
  }

  async function pollWs() {
    if (!state.ws.id) return;
    try {
      const result = await call('wsPoll', { id: state.ws.id });
      state.ws.state = result.state;
      if (result.error) state.ws.error = result.error;
      if (Array.isArray(result.messages) && result.messages.length) {
        for (const msg of result.messages) state.ws.messages.push({ dir: 'in', at: msg.at, text: msg.text });
      }
      if (result.state === 'closed' || result.state === 'error') {
        clearInterval(state.wsTimer);
        state.wsTimer = null;
        if (result.closeCode != null) {
          state.ws.messages.push({ dir: 'sys', at: Date.now(), text: `连接已关闭（${result.closeCode} ${result.closeReason || ''}）` });
        }
      }
      AS.ui.renderWs();
    } catch {
      clearInterval(state.wsTimer);
      state.wsTimer = null;
    }
  }

  async function wsSendMessage(text) {
    if (!state.ws.id) { toast('请先连接', true); return; }
    try {
      await call('wsSend', { id: state.ws.id, message: text });
      state.ws.messages.push({ dir: 'out', at: Date.now(), text: String(text) });
      AS.ui.renderWs();
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function wsClose() {
    clearInterval(state.wsTimer);
    state.wsTimer = null;
    if (!state.ws.id) return;
    try { await call('wsClose', { id: state.ws.id }); } catch { /* ignore */ }
    state.ws = { id: '', url: '', messages: [], state: 'idle', headers: [] };
    AS.ui.renderWs();
  }

  /* ---------- 响应辅助 ---------- */
  async function downloadResponse() {
    const tab = active();
    if (!tab || !tab.response || tab.response.ok === false) { toast('没有可下载的响应', true); return; }
    const r = tab.response;
    const ext = /json/i.test(r.contentType || '') ? 'json'
      : (/html/i.test(r.contentType || '') ? 'html'
        : (/png/i.test(r.contentType || '') ? 'png'
          : (/jpeg|jpg/i.test(r.contentType || '') ? 'jpg'
            : (/pdf/i.test(r.contentType || '') ? 'pdf' : 'txt'))));
    const name = `response-${Date.now()}.${ext}`;
    const content = r.isBinary ? r.bodyBase64 : r.body;
    if (r.isBinary) {
      try {
        const binary = atob(r.bodyBase64 || '');
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: r.contentType || 'application/octet-stream' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        toast('已开始下载');
        return;
      } catch { /* 落到主进程保存 */ }
    }
    await saveExportFile(name, content);
  }

  function saveExample() {
    const tab = active();
    if (!tab || !tab.response || tab.response.ok === false) { toast('没有可保存的响应', true); return; }
    const name = window.prompt('示例名称', `${tab.response.status} ${tab.name}`);
    if (!name) return;
    const r = tab.response;
    const example = {
      id: uid('ex'),
      name: name.trim(),
      at: Date.now(),
      status: r.status,
      statusText: r.statusText,
      headers: r.headers,
      body: r.body,
      bodyBase64: r.bodyBase64 || '',
      isBinary: Boolean(r.isBinary),
      contentType: r.contentType || '',
      size: r.size,
      duration: r.duration
    };
    tab.examples = tab.examples || [];
    tab.examples.push(example);
    const col = findCollectionByItem(tab.source ? tab.source.collectionId : '');
    const item = col && tab.source ? findItem(col.items, tab.source.itemId) : null;
    if (item) { item.examples = item.examples || []; item.examples.push(example); }
    AS.ui.renderExamples();
    scheduleSave();
    toast('已保存为示例');
  }

  function loadExample(id) {
    const tab = active();
    if (!tab) return;
    const example = (tab.examples || []).find((e) => e.id === id);
    if (!example) return;
    tab.response = {
      ok: true,
      status: example.status,
      statusText: example.statusText,
      headers: example.headers || [],
      body: example.body || '',
      bodyBase64: example.bodyBase64 || '',
      isBinary: Boolean(example.isBinary),
      contentType: example.contentType || '',
      size: example.size || 0,
      duration: example.duration || 0,
      ttfb: 0,
      download: 0,
      redirects: [],
      cookies: [],
      requestEcho: { headers: [] },
      url: tab.url
    };
    tab.testResults = [];
    tab.consoleLogs = [];
    views.renderResponse();
    toast(`已载入示例「${example.name}」`);
  }

  function deleteExample(id) {
    const tab = active();
    if (!tab) return;
    tab.examples = (tab.examples || []).filter((e) => e.id !== id);
    const col = findCollectionByItem(tab.source ? tab.source.collectionId : '');
    const item = col && tab.source ? findItem(col.items, tab.source.itemId) : null;
    if (item && item.examples) item.examples = item.examples.filter((e) => e.id !== id);
    AS.ui.renderExamples();
    scheduleSave();
  }

  /* ---------- 文件选择 ---------- */
  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const idx = result.indexOf(',');
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      reader.onerror = () => reject(new Error('读取文件失败'));
      reader.readAsDataURL(file);
    });
  }

  async function applyPickedFile(kind, index, file) {
    const tab = active();
    if (!tab || !file) return;
    if (file.size > 20 * 1024 * 1024) { toast('文件超过 20MB 上限', true); return; }
    const base64 = await readFileAsBase64(file);
    if (kind === 'form') {
      const row = (tab.form || [])[index];
      if (row) {
        row.type = 'file';
        row.filename = file.name;
        row.mime = file.type || 'application/octet-stream';
        row.base64 = base64;
        row.size = file.size;
      }
    } else if (kind === 'binary') {
      tab.binary = { filename: file.name, mime: file.type || 'application/octet-stream', base64, size: file.size };
    }
    views.renderBody();
    scheduleSave();
    toast(`已选择 ${file.name}（${formatBytes(file.size)}）`);
  }

  /* ---------- 杂项 ---------- */
  function clearHistory() {
    if (!window.confirm('清空全部历史记录？')) return;
    state.data.history = [];
    views.renderSide();
    scheduleSave();
  }

  function deleteHistory(id) {
    state.data.history = (state.data.history || []).filter((h) => h.id !== id);
    views.renderSide();
    scheduleSave();
  }

  function clearCookies(domain) {
    if (domain) {
      state.data.cookies = (state.data.cookies || []).filter((c) => (c.domain || '') !== domain);
    } else {
      if (!window.confirm('清空全部 Cookie？')) return;
      state.data.cookies = [];
    }
    views.renderSide();
    scheduleSave();
  }

  function deleteCookie(domain, name) {
    state.data.cookies = (state.data.cookies || []).filter((c) => !((c.domain || '') === domain && c.name === name));
    views.renderSide();
    scheduleSave();
  }

  function addCookie(domain, name, value) {
    if (!name) { toast('请填写 Cookie 名', true); return; }
    state.data.cookies.push({
      name: String(name).trim(),
      value: String(value == null ? '' : value),
      domain: String(domain || '').trim(),
      path: '/',
      updatedAt: Date.now()
    });
    views.renderSide();
    scheduleSave();
  }

  AS.actions = {
    copyText, runScript, executeRequest, sendRequest, cancelRequest, fetchOAuthToken,
    openItem, openHistory, addCollection, addFolder, addRequestTo, duplicateById, deleteById,
    renameItem, renameCollection, deleteCollection, saveToCollection,
    importText, exportCollection, saveExportFile, workspaceBackup, generateCode, buildDocs,
    runCollection, stopRunner, runnerCsv,
    wsConnect, wsSendMessage, wsClose, pollWs,
    downloadResponse, saveExample, loadExample, deleteExample, applyPickedFile, readFileAsBase64,
    clearHistory, deleteHistory, clearCookies, deleteCookie, addCookie, parseCsv, statusKind
  };
}(window.AS));
