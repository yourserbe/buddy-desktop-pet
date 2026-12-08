/* Buddy API Studio v4.3.0 · 事件绑定与启动。
 */
'use strict';

(function initBind(AS) {
  const { $, $$, esc, state, uid, toast, active, newTab, newRequest, scheduleSave, detectPathVars } = AS.core;
  const views = AS.views;
  const actions = AS.actions;
  const ui = AS.ui;

  const ROW_LIST = {
    params: (t) => t.params,
    headers: (t) => t.headers,
    form: (t) => t.form,
    urlencoded: (t) => t.urlencoded,
    path: (t) => null
  };

  function listFor(tab, kind) {
    if (!tab) return null;
    if (kind === 'params') return tab.params || (tab.params = []);
    if (kind === 'headers') return tab.headers || (tab.headers = []);
    if (kind === 'form') return tab.form || (tab.form = []);
    if (kind === 'urlencoded') return tab.urlencoded || (tab.urlencoded = []);
    return null;
  }

  function switchReqTab(name) {
    state.reqTab = name;
    $$('.as-req-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.req === name));
    $$('.as-req-panel').forEach((p) => p.classList.toggle('is-active', p.dataset.reqPanel === name));
  }

  function switchResTab(name) {
    state.resTab = name;
    $$('.as-res-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.res === name));
    $$('.as-res-panel').forEach((p) => p.classList.toggle('is-active', p.dataset.resPanel === name));
  }

  function switchResView(view) {
    state.resView = view;
    $$('.as-res-view').forEach((b) => b.classList.toggle('is-active', b.dataset.view === view));
    views.renderBodyView();
  }

  function refreshAfterEdit() {
    views.renderTabs();
    views.renderRequest();
  }

  /* ---------- 顶部与标签 ---------- */
  function bindTopbar() {
    $('#as-tab-add')?.addEventListener('click', () => {
      newTab();
      refreshAfterEdit();
      views.renderResponse();
    });

    const tabsBox = $('#as-tabs');
    tabsBox?.addEventListener('click', (event) => {
      const close = event.target.closest('[data-close-tab]');
      if (close) {
        event.stopPropagation();
        const id = close.dataset.closeTab;
        state.tabs = state.tabs.filter((t) => t.id !== id);
        if (!state.tabs.length) newTab();
        if (!state.tabs.some((t) => t.id === state.activeId)) state.activeId = state.tabs[0].id;
        refreshAfterEdit();
        views.renderResponse();
        scheduleSave();
        return;
      }
      const tabEl = event.target.closest('[data-tab]');
      if (tabEl) {
        state.activeId = tabEl.dataset.tab;
        refreshAfterEdit();
        views.renderResponse();
        ui.renderExamples();
      }
    });
    tabsBox?.addEventListener('dblclick', (event) => {
      const tabEl = event.target.closest('[data-tab]');
      const tab = tabEl && state.tabs.find((t) => t.id === tabEl.dataset.tab);
      if (!tab) return;
      const name = window.prompt('请求名称', tab.name);
      if (name) { tab.name = name.trim(); views.renderTabs(); scheduleSave(); }
    });
    // 标签拖拽排序
    let dragId = '';
    tabsBox?.addEventListener('dragstart', (event) => {
      const tabEl = event.target.closest('[data-tab]');
      dragId = tabEl ? tabEl.dataset.tab : '';
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    tabsBox?.addEventListener('dragover', (event) => event.preventDefault());
    tabsBox?.addEventListener('drop', (event) => {
      event.preventDefault();
      const target = event.target.closest('[data-tab]');
      if (!target || !dragId || target.dataset.tab === dragId) return;
      const from = state.tabs.findIndex((t) => t.id === dragId);
      const to = state.tabs.findIndex((t) => t.id === target.dataset.tab);
      if (from < 0 || to < 0) return;
      const [moved] = state.tabs.splice(from, 1);
      state.tabs.splice(to, 0, moved);
      dragId = '';
      views.renderTabs();
      scheduleSave();
    });

    $('#as-env-select')?.addEventListener('change', (e) => {
      const env = (state.data.environments || []).find((x) => x.name === e.target.value);
      if (env) {
        state.data.environment = JSON.parse(JSON.stringify(env));
        views.renderEnvSelect();
        scheduleSave();
        toast(`已切换到「${env.name}」`);
      }
    });
    $('#as-env-manage')?.addEventListener('click', () => { views.renderEnvModal(); ui.showModal('env'); });
    $('#as-import')?.addEventListener('click', ui.openImport);
    $('#as-export')?.addEventListener('click', () => ui.openExport(''));
    $('#as-runner')?.addEventListener('click', () => ui.openRunner(''));
    $('#as-codegen')?.addEventListener('click', ui.openCodegen);
    $('#as-ws')?.addEventListener('click', ui.openWs);
    $('#as-settings')?.addEventListener('click', ui.openSettings);
  }

  /* ---------- 请求区 ---------- */
  function bindRequest() {
    $('#as-method')?.addEventListener('change', (e) => {
      const t = active();
      if (!t) return;
      t.method = e.target.value;
      t.dirty = true;
      views.renderTabs();
      views.renderBody();
    });
    $('#as-url')?.addEventListener('input', (e) => {
      const t = active();
      if (!t) return;
      t.url = e.target.value;
      t.dirty = true;
      views.renderTabs();
      views.renderKv('path');
      const counter = $('#as-path-count');
      if (counter) counter.textContent = String(detectPathVars(t.url).length);
      scheduleSave();
    });
    $('#as-url')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions.sendRequest(); });
    $('#as-send')?.addEventListener('click', actions.sendRequest);
    $('#as-cancel')?.addEventListener('click', actions.cancelRequest);
    $('#as-save')?.addEventListener('click', () => { views.renderSaveModal(); ui.showModal('save'); });
    $('#as-code')?.addEventListener('click', ui.openCodegen);

    $$('.as-req-tab').forEach((b) => b.addEventListener('click', () => switchReqTab(b.dataset.req)));

    $$('[data-add]').forEach((b) => b.addEventListener('click', () => {
      const kind = b.dataset.add;
      const t = active();
      if (!t) return;
      if (kind === 'env' || kind === 'global' || kind === 'colvar') {
        addVarRow(kind);
        return;
      }
      const list = listFor(t, kind);
      if (!list) return;
      list.push({ key: '', value: '', enabled: true, type: kind === 'form' ? 'text' : undefined });
      views.renderKv(kind);
      scheduleSave();
    }));

    $$('[data-bulk]').forEach((b) => b.addEventListener('click', () => ui.openBulk(b.dataset.bulk)));

    // 键值表：输入 / 勾选 / 类型 / 删除 / 选文件
    document.addEventListener('input', (event) => {
      const target = event.target;
      if (!target || !target.getAttribute) return;
      const t = active();
      const kindKey = target.getAttribute('data-kv-key');
      const kindValue = target.getAttribute('data-kv-value');
      const kindDesc = target.getAttribute('data-kv-desc');
      const kindFile = target.getAttribute('data-kv-filename');
      if (kindKey || kindValue || kindDesc || kindFile) {
        if (!t) return;
        const kind = kindKey || kindValue || kindDesc || kindFile;
        const index = Number(target.dataset.index);
        const list = listFor(t, kind);
        const row = list && list[index];
        if (row) {
          if (kindKey) row.key = target.value;
          else if (kindValue) row.value = target.value;
          else if (kindDesc) row.description = target.value;
          else row.filename = target.value;
          t.dirty = true;
          const counter = $(`#as-${kind}-count`);
          if (counter) counter.textContent = String(AS.core.enabledRows(list).length);
          scheduleSave();
        }
        return;
      }
      if (target.id === 'as-body-text') {
        const tab = active();
        if (tab) { tab.body = target.value; tab.dirty = true; scheduleSave(); }
        return;
      }
      if (target.id === 'as-graphql-query' || target.id === 'as-graphql-variables') {
        const tab = active();
        if (!tab) return;
        tab.graphql = tab.graphql || { query: '', variables: '' };
        if (target.id === 'as-graphql-query') tab.graphql.query = target.value;
        else tab.graphql.variables = target.value;
        tab.dirty = true;
        scheduleSave();
        return;
      }
      if (target.id === 'as-prerequest-text' || target.id === 'as-tests-text') {
        const tab = active();
        if (!tab) return;
        if (target.id === 'as-prerequest-text') tab.prerequest = target.value;
        else tab.tests = target.value;
        tab.dirty = true;
        const badge = $('#as-script-badge');
        if (badge) badge.classList.toggle('is-hidden', !(tab.prerequest || tab.tests));
        const toggle = $('#as-scripts-enable');
        if (toggle) toggle.disabled = !(tab.prerequest || tab.tests);
        scheduleSave();
        return;
      }
      if (target.dataset && target.dataset.auth) {
        const tab = active();
        if (!tab) return;
        tab.auth = tab.auth || {};
        tab.auth[target.dataset.auth] = target.value;
        tab.dirty = true;
        scheduleSave();
        return;
      }
      if (target.dataset && target.dataset.oauth) {
        const tab = active();
        if (!tab) return;
        tab.auth = tab.auth || {};
        tab.auth.oauth = Object.assign({}, tab.auth.oauth, { [target.dataset.oauth]: target.value });
        tab.dirty = true;
        scheduleSave();
        return;
      }
      if (target.dataset && target.dataset.varKey != null) {
        collectVarRows(target.dataset.varKey);
        return;
      }
      if (target.dataset && target.dataset.colvarKey != null) {
        ui.saveColVars();
        return;
      }
      if (target.id === 'as-req-desc') {
        const tab = active();
        if (tab) { tab.description = target.value; scheduleSave(); }
      }
    });

    document.addEventListener('change', (event) => {
      const target = event.target;
      if (!target || !target.dataset) return;
      const t = active();
      if (target.dataset.kvEnable && t) {
        const list = listFor(t, target.dataset.kvEnable);
        const row = list && list[Number(target.dataset.index)];
        if (row) { row.enabled = target.checked; scheduleSave(); }
        return;
      }
      if (target.dataset.kvType && t) {
        const list = listFor(t, target.dataset.kvType);
        const row = list && list[Number(target.dataset.index)];
        if (row) {
          row.type = target.value;
          if (row.type === 'text') { row.base64 = ''; row.filename = ''; }
          views.renderKv(target.dataset.kvType);
          scheduleSave();
        }
        return;
      }
      if (target.dataset.kvFile) {
        const file = target.files && target.files[0];
        actions.applyPickedFile(target.dataset.kvFile, Number(target.dataset.index), file);
        return;
      }
      if (target.id === 'as-body-mode' && t) {
        t.bodyMode = target.value;
        t.dirty = true;
        views.renderBody();
        scheduleSave();
        return;
      }
      if (target.id === 'as-auth-type' && t) {
        t.auth = t.auth || {};
        t.auth.type = target.value;
        if (target.value === 'oauth2' && !t.auth.oauth) {
          t.auth.oauth = { grantType: 'client_credentials', clientAuth: 'header', accessTokenUrl: '', clientId: '', clientSecret: '', scope: '', accessToken: '' };
        }
        t.dirty = true;
        views.renderAuth();
        scheduleSave();
        return;
      }
      if (target.dataset && target.dataset.oauth && target.tagName === 'SELECT' && t) {
        t.auth.oauth = Object.assign({}, t.auth.oauth, { [target.dataset.oauth]: target.value });
        views.renderAuth();
        scheduleSave();
        return;
      }
      if (target.id === 'as-scripts-enable' && t) {
        t.scriptsDisabled = !target.checked;
        views.renderScripts();
        scheduleSave();
        return;
      }
      if (target.id === 'as-binary-file') {
        const file = target.files && target.files[0];
        actions.applyPickedFile('binary', 0, file);
        return;
      }
      if (target.id === 'as-import-file') { ui.readImportFile(target.files && target.files[0]); return; }
      if (target.id === 'as-runner-datafile') { ui.readRunnerDataFile(target.files && target.files[0]); return; }
      if (target.id === 'as-req-timeout' && t) {
        t.settings = t.settings || {};
        t.settings.timeout = Number(target.value) || 0;
        scheduleSave();
        return;
      }
      if (target.id === 'as-req-follow' && t) { t.settings = t.settings || {}; t.settings.followRedirects = target.checked; scheduleSave(); return; }
      if (target.id === 'as-req-ssl' && t) { t.settings = t.settings || {}; t.settings.verifySsl = target.checked; scheduleSave(); return; }
      if (target.id === 'as-save-collection') { views.renderSaveFolders(); return; }
      if (target.id === 'as-export-collection' || target.id === 'as-export-format') { ui.refreshExport(); return; }
      if (target.id === 'as-codegen-lang') { ui.refreshCodegen(); return; }
      if (target.id === 'as-runner-collection') { ui.refreshRunnerFolders(); return; }
    });

    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!target || !target.getAttribute) return;
      const remove = target.getAttribute('data-kv-remove');
      if (remove) {
        const tab = active();
        const list = listFor(tab, remove);
        if (list) list.splice(Number(target.dataset.index), 1);
        views.renderKv(remove);
        scheduleSave();
        return;
      }
      const pick = target.getAttribute('data-kv-pick');
      if (pick) {
        const input = document.querySelector(`[data-kv-file="${pick}"][data-index="${target.dataset.index}"]`);
        if (input) input.click();
        return;
      }
      const snippet = target.getAttribute('data-snippet');
      if (snippet) {
        const tab = active();
        if (!tab) return;
        const item = views.SNIPPETS[snippet][Number(target.dataset.index)];
        if (!item) return;
        const box = snippet === 'prerequest' ? $('#as-prerequest-text') : $('#as-tests-text');
        const next = box.value ? `${box.value}\n${item[1]}` : item[1];
        box.value = next;
        if (snippet === 'prerequest') tab.prerequest = next; else tab.tests = next;
        tab.dirty = true;
        scheduleSave();
        return;
      }
      if (target.id === 'as-body-format') {
        const tab = active();
        if (!tab) return;
        if (tab.bodyMode === 'graphql') {
          const vars = $('#as-graphql-variables');
          try { vars.value = JSON.stringify(JSON.parse(vars.value || '{}'), null, 2); tab.graphql.variables = vars.value; toast('变量已格式化'); }
          catch { toast('变量不是合法 JSON', true); }
          return;
        }
        const node = $('#as-body-text');
        try {
          node.value = JSON.stringify(JSON.parse(node.value), null, 2);
          tab.body = node.value;
          scheduleSave();
          toast('JSON 已格式化');
        } catch { toast('不是合法 JSON，未做修改', true); }
        return;
      }
      if (target.id === 'as-body-minify') {
        const tab = active();
        const node = $('#as-body-text');
        try {
          node.value = JSON.stringify(JSON.parse(node.value));
          tab.body = node.value;
          scheduleSave();
          toast('JSON 已压缩');
        } catch { toast('不是合法 JSON，未做修改', true); }
        return;
      }
      if (target.id === 'as-oauth-fetch') { actions.fetchOAuthToken(); return; }
      if (target.id === 'as-binary-pick') { $('#as-binary-file')?.click(); return; }

      // 侧栏动作
      const openReq = target.getAttribute('data-open-req');
      if (openReq) { actions.openItem(openReq); return; }
      const openHistory = target.getAttribute('data-open-history');
      if (openHistory) { actions.openHistory(openHistory); return; }
      const delHistory = target.getAttribute('data-del-history');
      if (delHistory) { actions.deleteHistory(delHistory); return; }
      const dupItem = target.getAttribute('data-dup-item');
      if (dupItem) { actions.duplicateById(dupItem); return; }
      const delItem = target.getAttribute('data-del-item');
      if (delItem) { actions.deleteById(delItem); return; }
      const renameItem = target.getAttribute('data-rename-item');
      if (renameItem) { actions.renameItem(renameItem); return; }
      const addReq = target.getAttribute('data-add-request');
      if (addReq) { actions.addRequestTo(addReq); return; }
      const addFolder = target.getAttribute('data-add-folder');
      if (addFolder) { actions.addFolder(addFolder); return; }
      const toggleFolder = target.getAttribute('data-toggle-folder');
      if (toggleFolder) {
        const node = target.closest('.as-tree-folder');
        if (node) node.classList.toggle('is-collapsed');
        return;
      }
      const runCol = target.getAttribute('data-run-col');
      if (runCol) { ui.openRunner(runCol); return; }
      const exportCol = target.getAttribute('data-export-col');
      if (exportCol) { ui.openExport(exportCol); return; }
      const docsCol = target.getAttribute('data-docs-col');
      if (docsCol) { ui.openDocs(docsCol); return; }
      const colVars = target.getAttribute('data-col-vars');
      if (colVars) { ui.openColVars(colVars); return; }
      const delCol = target.getAttribute('data-del-col');
      if (delCol) { actions.deleteCollection(delCol); return; }
      const renameCol = target.getAttribute('data-rename-col');
      if (renameCol) { actions.renameCollection(renameCol); return; }
      const delCookie = target.getAttribute('data-del-cookie');
      if (delCookie) {
        const [domain, name] = delCookie.split('|');
        actions.deleteCookie(domain, name);
        return;
      }
      const clearDomain = target.getAttribute('data-clear-domain');
      if (clearDomain) { actions.clearCookies(clearDomain); return; }

      // 示例
      const loadExample = target.getAttribute('data-load-example');
      if (loadExample) { actions.loadExample(loadExample); return; }
      const delExample = target.getAttribute('data-del-example');
      if (delExample) { actions.deleteExample(delExample); return; }

      // 变量行删除
      const varRemove = target.getAttribute('data-var-remove');
      if (varRemove) { removeVarRow(varRemove, Number(target.dataset.index)); return; }
      const colvarRemove = target.getAttribute('data-colvar-remove');
      if (colvarRemove) {
        const col = AS.core.findCollectionByItem(ui.colVarsId);
        if (col && col.variables) {
          delete col.variables[Object.keys(col.variables)[Number(colvarRemove)]];
          ui.renderColVarRows();
          scheduleSave();
        }
        return;
      }
    });

    $('#as-collection-add')?.addEventListener('click', actions.addCollection);
    $('#as-folder-add')?.addEventListener('click', () => {
      const col = (state.data.collections || [])[0];
      if (!col) { toast('请先新建集合', true); return; }
      actions.addFolder(col.id);
    });
    $('#as-history-clear')?.addEventListener('click', actions.clearHistory);
    $('#as-cookie-clear')?.addEventListener('click', () => actions.clearCookies(''));
    $('#as-cookie-add')?.addEventListener('click', () => {
      actions.addCookie($('#as-cookie-domain').value, $('#as-cookie-name').value, $('#as-cookie-value').value);
      $('#as-cookie-name').value = '';
      $('#as-cookie-value').value = '';
    });
    $('#as-side-search')?.addEventListener('input', (e) => {
      state.sideSearch = e.target.value || '';
      views.renderSide();
    });
    $$('.as-side-tab').forEach((b) => b.addEventListener('click', () => {
      state.sideTab = b.dataset.side;
      views.renderSide();
      const clearBtn = $('#as-history-clear');
      const cookieBox = $('#as-cookie-tools');
      if (clearBtn) clearBtn.classList.toggle('is-hidden', state.sideTab !== 'history');
      if (cookieBox) cookieBox.classList.toggle('is-hidden', state.sideTab !== 'cookies');
    }));
  }

  /* ---------- 响应区 ---------- */
  function bindResponse() {
    $$('.as-res-tab').forEach((b) => b.addEventListener('click', () => switchResTab(b.dataset.res)));
    $$('.as-res-view').forEach((b) => b.addEventListener('click', () => switchResView(b.dataset.view)));
    $('#as-res-search')?.addEventListener('input', (e) => {
      state.bodySearch = e.target.value || '';
      views.renderBodyView();
    });
    $('#as-copy-body')?.addEventListener('click', () => {
      const tab = active();
      if (!tab || !tab.response) { toast('没有可复制的响应', true); return; }
      const r = tab.response;
      actions.copyText(r.isBinary ? r.bodyBase64 : (r.body || ''), '响应已复制');
    });
    $('#as-download-body')?.addEventListener('click', actions.downloadResponse);
    $('#as-save-example')?.addEventListener('click', actions.saveExample);
  }

  /* ---------- 变量 ---------- */
  function scopeVars(scope) {
    if (scope === 'environment') return AS.core.envVariables();
    if (scope === 'globals') return AS.core.globalVariables();
    const tab = active();
    const col = AS.core.findCollectionByItem(tab && tab.source ? tab.source.collectionId : '');
    if (!col) return {};
    col.variables = col.variables || {};
    return col.variables;
  }
  function setScopeVars(scope, vars) {
    if (scope === 'environment') {
      state.data.environment.variables = vars;
      const name = state.data.environment.name;
      const idx = (state.data.environments || []).findIndex((e) => e.name === name);
      if (idx >= 0) state.data.environments[idx] = JSON.parse(JSON.stringify(state.data.environment));
    } else if (scope === 'globals') {
      state.data.globals = vars;
    } else {
      const tab = active();
      const col = AS.core.findCollectionByItem(tab && tab.source ? tab.source.collectionId : '');
      if (col) col.variables = vars;
    }
  }
  function addVarRow(scope) {
    const vars = scopeVars(scope);
    vars[`变量${Object.keys(vars).length + 1}`] = '';
    setScopeVars(scope, vars);
    views.renderEnvModal();
    scheduleSave();
  }
  function removeVarRow(scope, index) {
    const vars = scopeVars(scope);
    delete vars[Object.keys(vars)[index]];
    setScopeVars(scope, vars);
    views.renderEnvModal();
    scheduleSave();
  }
  function collectVarRows(scope) {
    const box = scope === 'environment' ? '#as-env-rows' : (scope === 'globals' ? '#as-global-rows' : '#as-colvar-rows');
    const vars = {};
    $$(`${box} .as-kv-row`).forEach((row) => {
      const key = row.querySelector('[data-var-key]');
      const value = row.querySelector('[data-var-value]');
      if (key && value && key.value.trim()) vars[key.value.trim()] = value.value;
    });
    setScopeVars(scope, vars);
    scheduleSave();
  }

  /* ---------- 弹层 ---------- */
  function bindModals() {
    $$('[data-close]').forEach((b) => b.addEventListener('click', () => ui.hideModal(b.dataset.close)));
    $$('.as-modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('is-hidden'); }));

    // 环境
    $('#as-env-name-select')?.addEventListener('change', (e) => {
      const env = (state.data.environments || []).find((x) => x.name === e.target.value);
      if (env) {
        state.data.environment = JSON.parse(JSON.stringify(env));
        views.renderEnvModal();
        scheduleSave();
      }
    });
    $('#as-env-add')?.addEventListener('click', () => {
      const name = window.prompt('新环境名称', `环境${(state.data.environments || []).length + 1}`);
      if (!name) return;
      const env = { name: name.trim(), variables: {} };
      state.data.environments.push(env);
      state.data.environment = JSON.parse(JSON.stringify(env));
      views.renderEnvModal();
      scheduleSave();
    });
    $('#as-env-delete')?.addEventListener('click', () => {
      const name = state.data.environment && state.data.environment.name;
      state.data.environments = (state.data.environments || []).filter((e) => e.name !== name);
      state.data.environment = state.data.environments[0] || { name: '默认环境', variables: {} };
      views.renderEnvModal();
      scheduleSave();
    });
    $$('.as-env-tab').forEach((b) => b.addEventListener('click', () => {
      const scope = b.dataset.scope;
      $$('.as-env-tab').forEach((x) => x.classList.toggle('is-active', x === b));
      $$('.as-env-pane').forEach((p) => p.classList.toggle('is-active', p.dataset.scope === scope));
    }));

    // 导入 / 导出 / 代码 / 文档
    $('#as-import-preview-btn')?.addEventListener('click', ui.previewImport);
    $('#as-import-confirm')?.addEventListener('click', ui.confirmImport);
    $('#as-export-copy')?.addEventListener('click', () => actions.copyText(ui.exportState.text, '导出内容已复制'));
    $('#as-export-save')?.addEventListener('click', () => {
      const name = ui.exportState.format === 'workspace' ? 'api-studio-workspace.json' : 'collection.postman.json';
      actions.saveExportFile(name, ui.exportState.text);
    });
    $('#as-codegen-copy')?.addEventListener('click', () => actions.copyText($('#as-codegen-text').value, '代码已复制'));
    $('#as-docs-copy')?.addEventListener('click', () => actions.copyText(ui.docsText, '文档已复制'));
    $('#as-docs-save')?.addEventListener('click', () => actions.saveExportFile(ui.docsName, ui.docsText));

    // 集合变量
    $('#as-colvars-add')?.addEventListener('click', () => {
      const col = AS.core.findCollectionByItem(ui.colVarsId);
      if (!col) return;
      col.variables = col.variables || {};
      col.variables[`变量${Object.keys(col.variables).length + 1}`] = '';
      ui.renderColVarRows();
    });
    $('#as-colvars-save')?.addEventListener('click', ui.saveColVars);

    // 批量编辑 / 设置
    $('#as-bulk-apply')?.addEventListener('click', ui.applyBulk);
    $('#as-settings-save')?.addEventListener('click', ui.saveSettings);
    $('#as-settings-reset')?.addEventListener('click', () => {
      if (!window.confirm('清空全部集合、历史与 Cookie？此操作不可撤销。')) return;
      state.data.collections = [];
      state.data.history = [];
      state.data.cookies = [];
      state.data.globals = {};
      views.renderSide();
      scheduleSave();
      ui.hideModal('settings');
      toast('数据已清空');
    });

    // 运行器
    $('#as-runner-run')?.addEventListener('click', ui.startRunner);
    $('#as-runner-stopbtn')?.addEventListener('click', actions.stopRunner);
    $('#as-runner-export')?.addEventListener('click', () => actions.saveExportFile('runner-results.csv', actions.runnerCsv()));

    // WebSocket
    $('#as-ws-connect')?.addEventListener('click', ui.connectWs);
    $('#as-ws-close')?.addEventListener('click', actions.wsClose);
    $('#as-ws-send')?.addEventListener('click', ui.sendWs);
    $('#as-ws-message')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') ui.sendWs(); });

    // 保存请求
    $('#as-save-confirm')?.addEventListener('click', actions.saveToCollection);
  }

  /* ---------- 快捷键 ---------- */
  function bindShortcuts() {
    document.addEventListener('keydown', (event) => {
      const ctrl = event.ctrlKey || event.metaKey;
      if (!ctrl) {
        if (event.key === 'Escape') ui.hideAll();
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'enter') { event.preventDefault(); actions.sendRequest(); }
      else if (key === 's') { event.preventDefault(); views.renderSaveModal(); ui.showModal('save'); }
      else if (key === 'n') { event.preventDefault(); newTab(); refreshAfterEdit(); views.renderResponse(); }
      else if (key === 'w') {
        event.preventDefault();
        const tab = active();
        if (!tab) return;
        state.tabs = state.tabs.filter((t) => t.id !== tab.id);
        if (!state.tabs.length) newTab();
        if (!state.tabs.some((t) => t.id === state.activeId)) state.activeId = state.tabs[0].id;
        refreshAfterEdit();
        views.renderResponse();
        scheduleSave();
      } else if (key === 'e') { event.preventDefault(); views.renderEnvModal(); ui.showModal('env'); }
      else if (key === 'i') { event.preventDefault(); ui.openImport(); }
      else if (key === 'k') { event.preventDefault(); ui.openCodegen(); }
    });
  }

  /* ---------- 窗口控制 ---------- */
  function bindWindow() {
    const bar = $('.ui-winbar');
    if (!bar || !AS.core.api || typeof AS.core.api.companionAction !== 'function') return;
    const ctl = (action) => {
      const result = AS.core.api.companionAction(action, { target: bar.dataset.win });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    };
    bar.querySelector('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
    bar.querySelector('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
    bar.querySelector('.ui-win-close')?.addEventListener('click', () => window.close());
  }

  /* ---------- 启动 ---------- */
  async function boot() {
    bindTopbar();
    bindRequest();
    bindResponse();
    bindModals();
    bindShortcuts();
    bindWindow();
    try {
      await AS.core.loadData();
    } catch (err) {
      newTab();
      toast(`读取本地数据失败：${err.message}`, true);
    }
    views.renderAll();
    ui.renderExamples();
    ui.renderWs();
    switchResView(state.resView);
  }

  AS.boot = boot;
}(window.AS));
