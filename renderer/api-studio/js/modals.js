/* Buddy API Studio v4.3.0 · 弹层与辅助面板：环境变量、导入、导出、代码生成、文档、运行器、WebSocket、示例、设置。
 */
'use strict';

(function initModals(AS) {
  const { $, $$, esc, state, toast, active, findCollectionByItem, countItems, formatBytes, formatTime, formatClock, statusKind, methodKind } = AS.core;
  const views = AS.views;
  const actions = AS.actions;

  function showModal(kind) {
    const node = $(`#as-modal-${kind}`);
    if (node) node.classList.remove('is-hidden');
  }
  function hideModal(kind) {
    const node = $(`#as-modal-${kind}`);
    if (node) node.classList.add('is-hidden');
  }
  function hideAll() {
    $$('.as-modal').forEach((m) => m.classList.add('is-hidden'));
  }

  /* ---------- 导入 ---------- */
  function openImport() {
    $('#as-import-text').value = '';
    $('#as-import-preview').textContent = '';
    showModal('import');
  }
  function readImportFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      $('#as-import-text').value = String(reader.result || '');
      previewImport();
    };
    reader.readAsText(file);
  }
  async function previewImport() {
    const text = String($('#as-import-text').value || '').trim();
    const box = $('#as-import-preview');
    if (!text) { box.textContent = ''; return; }
    try {
      const parsed = JSON.parse(text);
      let hint = '无法识别的格式';
      if (Array.isArray(parsed.item) || (parsed.info && parsed.info.schema)) hint = `Postman 集合：${(parsed.info && parsed.info.name) || '未命名'}`;
      else if (parsed.openapi || parsed.swagger) hint = `OpenAPI / Swagger：${(parsed.info && parsed.info.title) || '未命名'}`;
      else if (Array.isArray(parsed.collections)) hint = `工作区备份：${parsed.collections.length} 个集合`;
      box.textContent = `识别结果：${hint}`;
    } catch {
      box.textContent = '内容不是合法 JSON';
    }
  }
  async function confirmImport() {
    const text = String($('#as-import-text').value || '');
    const result = await actions.importText(text);
    if (result) hideModal('import');
  }

  /* ---------- 导出 ---------- */
  let exportState = { colId: '', format: 'postman', text: '' };
  async function openExport(colId) {
    const cols = state.data.collections || [];
    if (!cols.length) { toast('还没有集合可导出', true); return; }
    exportState = { colId: colId || cols[0].id, format: 'postman', text: '' };
    const select = $('#as-export-collection');
    select.innerHTML = cols.map((c) => `<option value="${esc(c.id)}" ${c.id === exportState.colId ? 'selected' : ''}>${esc(c.name)}（${countItems(c.items)} 个请求）</option>`).join('');
    $('#as-export-format').value = 'postman';
    await refreshExport();
    showModal('export');
  }
  async function refreshExport() {
    const colId = $('#as-export-collection').value;
    const format = $('#as-export-format').value;
    exportState.colId = colId;
    exportState.format = format;
    const box = $('#as-export-text');
    if (format === 'workspace') {
      exportState.text = actions.workspaceBackup();
      box.value = exportState.text;
      return;
    }
    const result = await actions.exportCollection(colId);
    exportState.text = result ? result.text : '';
    box.value = exportState.text;
  }

  /* ---------- 代码生成 ---------- */
  let codegenLang = 'curl';
  async function openCodegen() {
    showModal('codegen');
    const select = $('#as-codegen-lang');
    if (select && !select.options.length) {
      const langs = [
        ['curl', 'cURL'], ['javascript-fetch', 'JavaScript · fetch'], ['node-axios', 'Node.js · axios'],
        ['python-requests', 'Python · requests'], ['java-httpclient', 'Java · HttpClient'], ['go', 'Go · net/http'],
        ['csharp', 'C# · HttpClient'], ['php-curl', 'PHP · cURL'], ['ruby', 'Ruby · Net::HTTP'], ['http-raw', '原始 HTTP']
      ];
      select.innerHTML = langs.map(([id, label]) => `<option value="${id}">${label}</option>`).join('');
    }
    if (select) select.value = codegenLang;
    await refreshCodegen();
  }
  async function refreshCodegen() {
    const select = $('#as-codegen-lang');
    codegenLang = select ? select.value : codegenLang;
    const code = await actions.generateCode(codegenLang);
    $('#as-codegen-text').value = code;
  }

  /* ---------- 文档 ---------- */
  let docsText = '';
  let docsName = 'api-docs.md';
  function openDocs(colId) {
    const cols = state.data.collections || [];
    const id = colId || (cols[0] && cols[0].id);
    if (!id) { toast('还没有集合', true); return; }
    const col = findCollectionByItem(id);
    docsText = actions.buildDocs(id);
    docsName = `${(col && col.name) || 'api'}-docs.md`.replace(/[\\/:*?"<>|]/g, '_');
    $('#as-docs-text').value = docsText;
    showModal('docs');
  }

  /* ---------- 集合变量与认证 ---------- */
  let colVarsId = '';
  function openColVars(colId) {
    const col = findCollectionByItem(colId);
    if (!col) return;
    colVarsId = colId;
    $('#as-colvars-title').textContent = `集合「${col.name}」`;
    $('#as-colvars-desc').value = col.description || '';
    $('#as-colvars-auth').value = (col.auth && col.auth.type) || 'none';
    renderColVarRows();
    showModal('colvars');
  }
  function renderColVarRows() {
    const col = findCollectionByItem(colVarsId);
    const box = $('#as-colvars-rows');
    if (!col || !box) return;
    const vars = col.variables || {};
    const keys = Object.keys(vars);
    box.innerHTML = keys.map((key, i) => `<div class="as-kv-row" data-index="${i}">
      <input type="checkbox" checked disabled aria-label="启用" />
      <input type="text" data-colvar-key="${i}" value="${esc(key)}" spellcheck="false" />
      <input type="text" data-colvar-value="${i}" value="${esc(vars[key])}" spellcheck="false" />
      <button class="as-side-del" type="button" data-colvar-remove="${i}" title="删除">✕</button>
    </div>`).join('') || '<p class="as-empty">还没有集合变量</p>';
  }
  function saveColVars() {
    const col = findCollectionByItem(colVarsId);
    if (!col) return;
    const vars = {};
    $$('#as-colvars-rows .as-kv-row').forEach((row) => {
      const key = row.querySelector('[data-colvar-key]');
      const value = row.querySelector('[data-colvar-value]');
      if (key && value && key.value.trim()) vars[key.value.trim()] = value.value;
    });
    col.variables = vars;
    col.description = String($('#as-colvars-desc').value || '');
    col.auth = Object.assign({ type: 'none' }, col.auth, { type: $('#as-colvars-auth').value });
    views.renderSide();
    AS.core.scheduleSave();
    toast('集合设置已保存');
  }

  /* ---------- 批量编辑 ---------- */
  let bulkKind = 'headers';
  function openBulk(kind) {
    const tab = active();
    if (!tab) return;
    bulkKind = kind;
    const rows = kind === 'params' ? tab.params : tab.headers;
    const text = (rows || []).filter((r) => r && r.key)
      .map((r) => `${r.key}: ${r.value == null ? '' : r.value}`).join('\n');
    $('#as-bulk-title').textContent = kind === 'params' ? '批量编辑查询参数' : '批量编辑请求头';
    $('#as-bulk-text').value = text;
    showModal('bulk');
  }
  function applyBulk() {
    const tab = active();
    if (!tab) return;
    const lines = String($('#as-bulk-text').value || '').split('\n');
    const rows = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const idx = trimmed.indexOf(':');
      if (idx <= 0) continue;
      rows.push({ key: trimmed.slice(0, idx).trim(), value: trimmed.slice(idx + 1).trim(), enabled: true });
    }
    if (bulkKind === 'params') tab.params = rows;
    else tab.headers = rows;
    views.renderRequest();
    AS.core.scheduleSave();
    hideModal('bulk');
    toast(`已更新 ${rows.length} 条`);
  }

  /* ---------- 设置 ---------- */
  function openSettings() {
    const s = state.data.settings || {};
    $('#as-set-timeout').value = String(s.timeout || 30000);
    $('#as-set-redirects').checked = s.followRedirects !== false;
    $('#as-set-maxredirects').value = String(s.maxRedirects || 5);
    $('#as-set-ssl').checked = s.verifySsl !== false;
    $('#as-set-cookies').checked = s.keepCookies !== false;
    $('#as-set-pretty').checked = s.prettyPrint !== false;
    showModal('settings');
  }
  function saveSettings() {
    const s = state.data.settings || {};
    state.data.settings = Object.assign({}, s, {
      timeout: Math.min(120000, Math.max(1000, Number($('#as-set-timeout').value) || 30000)),
      followRedirects: $('#as-set-redirects').checked,
      maxRedirects: Math.min(20, Math.max(0, Number($('#as-set-maxredirects').value) || 5)),
      verifySsl: $('#as-set-ssl').checked,
      keepCookies: $('#as-set-cookies').checked,
      prettyPrint: $('#as-set-pretty').checked
    });
    AS.core.scheduleSave();
    hideModal('settings');
    toast('设置已保存');
  }

  /* ---------- 运行器 ---------- */
  function openRunner(colId) {
    const cols = state.data.collections || [];
    if (!cols.length) { toast('还没有集合', true); return; }
    const select = $('#as-runner-collection');
    const current = colId || cols[0].id;
    select.innerHTML = cols.map((c) => `<option value="${esc(c.id)}" ${c.id === current ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    refreshRunnerFolders();
    $('#as-runner-iterations').value = '1';
    $('#as-runner-delay').value = '0';
    $('#as-runner-stop').checked = false;
    $('#as-runner-data').value = '';
    state.runner = { running: false, stop: false, results: [], progress: 0, total: 0, log: [] };
    renderRunner();
    showModal('runner');
  }
  function refreshRunnerFolders() {
    const colId = $('#as-runner-collection').value;
    const col = findCollectionByItem(colId);
    const select = $('#as-runner-folder');
    if (!select) return;
    const options = [];
    const walk = (items, depth) => {
      for (const item of items || []) {
        if (item && item.type === 'folder') {
          options.push(`<option value="${esc(item.id)}">${'　'.repeat(depth)}${esc(item.name)}</option>`);
          walk(item.items, depth + 1);
        }
      }
    };
    walk(col ? col.items : [], 0);
    select.innerHTML = '<option value="">整个集合</option>' + options.join('');
  }
  function renderRunner() {
    const box = $('#as-runner-results');
    const bar = $('#as-runner-progress');
    const runBtn = $('#as-runner-run');
    const stopBtn = $('#as-runner-stopbtn');
    if (!box) return;
    const r = state.runner;
    if (bar) bar.textContent = r.total ? `${r.progress}/${r.total}` : '未运行';
    if (runBtn) runBtn.disabled = r.running;
    if (stopBtn) stopBtn.disabled = !r.running;
    box.innerHTML = r.results.length
      ? r.results.map((item) => `<div class="as-runner-row" data-kind="${item.error ? 'client' : statusKind(item.status)}">
          <span class="as-method-tag" data-method="${methodKind(item.method)}">${esc(item.method)}</span>
          <span class="as-runner-name">${esc(item.name)}</span>
          <span class="as-status-mini" data-state="${statusKind(item.status)}">${esc(item.status || '—')}</span>
          <span>${esc(formatTime(item.duration))}</span>
          <span>${item.total ? `${item.passed}/${item.total}` : '—'}</span>
          <small>${esc(item.error || item.url)}</small>
        </div>`).join('')
      : '<p class="as-empty">还没有运行结果</p>';
  }
  function startRunner() {
    const colId = $('#as-runner-collection').value;
    const folderId = $('#as-runner-folder').value;
    const iterations = Number($('#as-runner-iterations').value) || 1;
    const delay = Number($('#as-runner-delay').value) || 0;
    const stopOnError = $('#as-runner-stop').checked;
    const raw = String($('#as-runner-data').value || '').trim();
    let data = [];
    if (raw) {
      if (raw.startsWith('[')) {
        try { data = JSON.parse(raw); } catch { toast('数据文件 JSON 解析失败', true); return; }
      } else {
        data = AS.core.parseCsv(raw);
      }
    }
    actions.runCollection(colId, { folderId, iterations, delay, stopOnError, data });
  }
  function readRunnerDataFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { $('#as-runner-data').value = String(reader.result || ''); };
    reader.readAsText(file);
  }

  /* ---------- WebSocket ---------- */
  function openWs() {
    $('#as-ws-url').value = state.ws.url || '';
    $('#as-ws-headers').value = (state.ws.headers || []).map((h) => `${h.key}: ${h.value}`).join('\n');
    renderWs();
    showModal('ws');
  }
  function renderWs() {
    const box = $('#as-ws-log');
    const status = $('#as-ws-status');
    const connectBtn = $('#as-ws-connect');
    const closeBtn = $('#as-ws-close');
    if (!box) return;
    const ws = state.ws;
    if (status) status.textContent = ws.id ? `状态：${ws.state}` : '未连接';
    if (connectBtn) connectBtn.disabled = Boolean(ws.id);
    if (closeBtn) closeBtn.disabled = !ws.id;
    box.innerHTML = ws.messages.length
      ? ws.messages.map((m) => `<div class="as-ws-row" data-dir="${esc(m.dir)}"><b>${m.dir === 'out' ? '→' : (m.dir === 'in' ? '←' : '·')}</b><span>${esc(m.text)}</span><small>${esc(formatClock(m.at))}</small></div>`).join('')
      : '<p class="as-empty">连接后收发消息会显示在这里</p>';
    box.scrollTop = box.scrollHeight;
  }
  function parseHeaderLines(text) {
    const out = [];
    for (const line of String(text || '').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const idx = trimmed.indexOf(':');
      if (idx > 0) out.push({ key: trimmed.slice(0, idx).trim(), value: trimmed.slice(idx + 1).trim(), enabled: true });
    }
    return out;
  }
  function connectWs() {
    const url = String($('#as-ws-url').value || '').trim();
    if (!url) { toast('请填写 ws:// 或 wss:// 地址', true); return; }
    actions.wsConnect(url, parseHeaderLines($('#as-ws-headers').value));
  }
  function sendWs() {
    const input = $('#as-ws-message');
    const text = String(input.value || '');
    if (!text) return;
    input.value = '';
    actions.wsSendMessage(text);
  }

  /* ---------- 示例 ---------- */
  function renderExamples() {
    const tab = active();
    const box = $('#as-examples');
    if (!box) return;
    const list = (tab && tab.examples) || [];
    box.innerHTML = list.length
      ? list.map((ex) => `<div class="as-example-row">
          <button class="as-tree-req" type="button" data-load-example="${esc(ex.id)}">${esc(ex.name)}</button>
          <span class="as-status-mini" data-state="${statusKind(ex.status)}">${esc(ex.status)}</span>
          <small>${esc(formatBytes(ex.size))} · ${esc(formatClock(ex.at))}</small>
          <button class="as-mini" type="button" data-del-example="${esc(ex.id)}" title="删除">✕</button>
        </div>`).join('')
      : '<p class="as-empty">还没有示例。发送请求后点「存为示例」可以留存一份响应。</p>';
  }

  AS.ui = {
    showModal, hideModal, hideAll,
    openImport, readImportFile, previewImport, confirmImport,
    openExport, refreshExport,
    openCodegen, refreshCodegen,
    openDocs,
    openColVars, renderColVarRows, saveColVars,
    openBulk, applyBulk,
    openSettings, saveSettings,
    openRunner, refreshRunnerFolders, renderRunner, startRunner, readRunnerDataFile,
    openWs, renderWs, connectWs, sendWs, parseHeaderLines,
    renderExamples,
    get exportState() { return exportState; },
    get docsText() { return docsText; },
    get docsName() { return docsName; },
    get colVarsId() { return colVarsId; }
  };
}(window.AS));
