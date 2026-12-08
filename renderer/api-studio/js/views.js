/* Buddy API Studio v4.3.0 · 视图：标签页、请求面板、响应面板、侧栏。
 * 全部走 DOM / class / data 属性，不使用内联 style（CSP style-src 'self'）。
 */
'use strict';

(function initViews(AS) {
  const { $, $$, esc, state, active, enabledRows, formatBytes, formatTime, formatClock, statusKind, methodKind,
    detectPathVars, findCollectionByItem, flattenRequests, countItems, folderOptions } = AS.core;

  /* ---------- 标签页 ---------- */
  function renderTabs() {
    const box = $('#as-tabs');
    if (!box) return;
    box.innerHTML = state.tabs.map((t) => `<div class="as-tab ${t.id === state.activeId ? 'is-active' : ''} ${t.dirty ? 'is-dirty' : ''}" data-tab="${esc(t.id)}" draggable="true" title="${esc(t.url || t.name)}">
      <span class="as-tab-method" data-method="${methodKind(t.method)}">${esc(t.method)}</span>
      <span class="as-tab-name">${esc(t.name)}</span>
      <button class="as-tab-close" type="button" data-close-tab="${esc(t.id)}" title="关闭标签（Ctrl+W）">✕</button>
    </div>`).join('');
  }

  /* ---------- 键值表 ---------- */
  const KV_KINDS = {
    params: { label: '参数', hasDesc: true },
    headers: { label: '请求头', hasDesc: true },
    form: { label: '字段', hasDesc: false },
    urlencoded: { label: '字段', hasDesc: false },
    path: { label: '路径变量', hasDesc: false }
  };

  function rowsOf(tab, kind) {
    if (kind === 'params') return tab.params || [];
    if (kind === 'headers') return tab.headers || [];
    if (kind === 'form') return tab.form || [];
    if (kind === 'urlencoded') return tab.urlencoded || [];
    if (kind === 'path') {
      const names = detectPathVars(tab.url);
      const vars = tab.pathVars || {};
      for (const name of names) if (!(name in vars)) vars[name] = '';
      tab.pathVars = vars;
      return names.map((name) => ({ key: name, value: vars[name], enabled: true, readonlyKey: true }));
    }
    return [];
  }

  function renderKv(kind) {
    const tab = active();
    const box = $(`#as-${kind}-rows`);
    if (!tab || !box) return;
    const rows = rowsOf(tab, kind);
    const meta = KV_KINDS[kind] || { hasDesc: false };
    box.innerHTML = rows.map((row, i) => {
      const isFile = kind === 'form' && row.type === 'file';
      const valueCell = isFile
        ? `<div class="as-file-cell"><input type="text" class="as-file-name" data-kv-filename="${kind}" data-index="${i}" value="${esc(row.filename || '')}" placeholder="选择文件后显示文件名" readonly />
             <button class="as-text-btn" type="button" data-kv-pick="${kind}" data-index="${i}">选择文件</button>
             <input type="file" class="as-hidden-file" data-kv-file="${kind}" data-index="${i}" /></div>`
        : `<input type="text" data-kv-value="${kind}" data-index="${i}" value="${esc(row.value == null ? '' : row.value)}" placeholder="值" spellcheck="false" />`;
      const typeCell = kind === 'form'
        ? `<select data-kv-type="${kind}" data-index="${i}" aria-label="字段类型">
             <option value="text" ${row.type === 'file' ? '' : 'selected'}>文本</option>
             <option value="file" ${row.type === 'file' ? 'selected' : ''}>文件</option>
           </select>`
        : '';
      return `<div class="as-kv-row" data-index="${i}" data-kind="${kind}">
        <input type="checkbox" data-kv-enable="${kind}" data-index="${i}" ${row.enabled !== false ? 'checked' : ''} aria-label="启用" />
        <input type="text" data-kv-key="${kind}" data-index="${i}" value="${esc(row.key)}" placeholder="键" spellcheck="false" ${row.readonlyKey ? 'readonly' : ''} />
        ${typeCell}
        ${valueCell}
        ${meta.hasDesc ? `<input type="text" data-kv-desc="${kind}" data-index="${i}" value="${esc(row.description || '')}" placeholder="说明" spellcheck="false" />` : ''}
        <button class="as-side-del" type="button" data-kv-remove="${kind}" data-index="${i}" title="删除">✕</button>
      </div>`;
    }).join('') || `<p class="as-empty">还没有${(KV_KINDS[kind] || {}).label || '条目'}，点下方按钮添加。</p>`;
    const counter = $(`#as-${kind}-count`);
    if (counter) counter.textContent = String(enabledRows(rows).length);
  }

  /* ---------- 请求面板 ---------- */
  function renderBody() {
    const tab = active();
    if (!tab) return;
    const mode = tab.bodyMode || 'none';
    $('#as-body-mode').value = mode;
    const isForm = mode === 'form';
    const isUrlencoded = mode === 'urlencoded';
    const isGraphql = mode === 'graphql';
    const isBinary = mode === 'binary';
    const showText = mode === 'json' || mode === 'text' || mode === 'xml';
    $('#as-body-text-wrap').classList.toggle('is-hidden', !showText);
    $('#as-form-wrap').classList.toggle('is-hidden', !isForm);
    $('#as-urlencoded-wrap').classList.toggle('is-hidden', !isUrlencoded);
    $('#as-graphql-wrap').classList.toggle('is-hidden', !isGraphql);
    $('#as-binary-wrap').classList.toggle('is-hidden', !isBinary);
    if (showText) $('#as-body-text').value = tab.body || '';
    if (isGraphql) {
      $('#as-graphql-query').value = (tab.graphql && tab.graphql.query) || '';
      $('#as-graphql-variables').value = (tab.graphql && tab.graphql.variables) || '';
    }
    if (isBinary) {
      const bin = tab.binary || {};
      $('#as-binary-name').textContent = bin.filename ? `${bin.filename}（${formatBytes(bin.size || 0)}）` : '尚未选择文件';
    }
    const hint = $('#as-body-hint');
    if (hint) {
      if (mode === 'none') hint.textContent = '此请求不发送 Body';
      else if (['GET', 'HEAD'].includes(tab.method)) hint.textContent = 'GET / HEAD 不会发送请求体';
      else if (mode === 'form') hint.textContent = 'multipart/form-data，可上传文件';
      else if (mode === 'urlencoded') hint.textContent = 'application/x-www-form-urlencoded';
      else if (mode === 'graphql') hint.textContent = '发送为 {"query":…,"variables":…}';
      else if (mode === 'binary') hint.textContent = '直接发送文件内容';
      else hint.textContent = '支持 {{变量}} 替换';
    }
    const formatBtn = $('#as-body-format');
    if (formatBtn) formatBtn.classList.toggle('is-hidden', !(mode === 'json' || mode === 'graphql'));
    if (isForm) renderKv('form');
    if (isUrlencoded) renderKv('urlencoded');
  }

  function renderAuth() {
    const tab = active();
    const box = $('#as-auth-fields');
    if (!tab || !box) return;
    const a = tab.auth || {};
    $('#as-auth-type').value = a.type || 'none';
    const field = (label, key, type, value, placeholder) => `<label class="as-field">${label}
      <input type="${type}" data-auth="${key}" value="${esc(value == null ? '' : value)}" placeholder="${esc(placeholder || '')}" spellcheck="false" /></label>`;
    if (a.type === 'bearer') {
      box.innerHTML = field('Token', 'bearer', 'text', a.bearer, '粘贴 Token，支持 {{变量}}');
    } else if (a.type === 'basic') {
      box.innerHTML = field('用户名', 'user', 'text', a.user, '用户名') + field('密码', 'pass', 'password', a.pass, '密码');
    } else if (a.type === 'apikey') {
      box.innerHTML = field('键名', 'keyName', 'text', a.keyName, 'X-API-Key')
        + field('键值', 'keyValue', 'text', a.keyValue, '支持 {{变量}}')
        + `<label class="as-field">位置
             <select data-auth="keyIn">
               <option value="header" ${a.keyIn === 'query' ? '' : 'selected'}>Header</option>
               <option value="query" ${a.keyIn === 'query' ? 'selected' : ''}>Query 参数</option>
             </select></label>`;
    } else if (a.type === 'oauth2') {
      const o = a.oauth || {};
      box.innerHTML = `<div class="as-body-bar">
          <label>授权模式
            <select data-oauth="grantType">
              <option value="client_credentials" ${o.grantType === 'password' || o.grantType === 'refresh_token' ? '' : 'selected'}>client_credentials</option>
              <option value="password" ${o.grantType === 'password' ? 'selected' : ''}>password</option>
              <option value="refresh_token" ${o.grantType === 'refresh_token' ? 'selected' : ''}>refresh_token</option>
            </select></label>
          <label>客户端认证
            <select data-oauth="clientAuth">
              <option value="header" ${o.clientAuth === 'body' ? '' : 'selected'}>Basic Header</option>
              <option value="body" ${o.clientAuth === 'body' ? 'selected' : ''}>请求体</option>
            </select></label>
        </div>
        ${field('令牌地址', 'accessTokenUrl', 'text', o.accessTokenUrl, '令牌端点（http/https）')}
        ${field('Client ID', 'clientId', 'text', o.clientId, '支持 {{变量}}')}
        ${field('Client Secret', 'clientSecret', 'password', o.clientSecret, '支持 {{变量}}')}
        ${field('Scope', 'scope', 'text', o.scope, '可选，多个用空格分隔')}
        ${o.grantType === 'password' ? field('用户名', 'username', 'text', o.username, '') + field('密码', 'password', 'password', o.password, '') : ''}
        ${o.grantType === 'refresh_token' ? field('Refresh Token', 'refreshToken', 'text', o.refreshToken, '') : ''}
        <div class="as-body-bar">
          <button class="as-primary" type="button" id="as-oauth-fetch">获取令牌</button>
          <span id="as-oauth-status" class="as-hint-inline">${o.accessToken ? `已获取令牌（${esc(o.tokenType || 'Bearer')}，有效期 ${Number(o.expiresIn) || 0}s）` : '尚未获取令牌'}</span>
        </div>
        ${field('Access Token', 'accessToken', 'text', o.accessToken, '获取后自动填入，也可手动粘贴')}`;
    } else if (a.type === 'inherit') {
      const col = findCollectionByItem(tab.source ? tab.source.collectionId : '');
      const parent = col && col.auth ? col.auth : null;
      box.innerHTML = `<p class="as-empty">继承父级认证：${parent && parent.type && parent.type !== 'none' ? `集合「${esc(col.name)}」使用 ${esc(parent.type)}` : '父级未设置认证'}</p>`;
    } else {
      box.innerHTML = '<p class="as-empty">当前请求不使用认证。</p>';
    }
  }

  const SNIPPETS = {
    prerequest: [
      ['设置环境变量', "pm.environment.set('token', 'abc123');"],
      ['读取变量', "const base = pm.environment.get('baseUrl');"],
      ['生成随机值', "pm.variables.set('nonce', pm.variables.replaceIn('{{$guid}}'));"],
      ['改写请求头', "pm.request.headers.upsert({ key: 'X-Trace-Id', value: pm.variables.replaceIn('{{$guid}}') });"],
      ['改写请求体', "pm.request.body.raw = JSON.stringify({ ts: Date.now() });"]
    ],
    tests: [
      ['状态码 200', "pm.test('状态码 200', () => { pm.response.to.have.status(200); });"],
      ['响应是 JSON', "pm.test('响应是 JSON', () => { pm.response.to.be.json; });"],
      ['字段断言', "pm.test('包含 id', () => { const data = pm.response.json(); pm.expect(data).to.have.property('id'); });"],
      ['响应时间', "pm.test('响应时间 < 800ms', () => { pm.expect(pm.response.responseTime).to.be.below(800); });"],
      ['写入变量', "const data = pm.response.json();\nif (data && data.token) pm.environment.set('token', data.token);"],
      ['打印日志', "console.log('响应体', pm.response.text().slice(0, 200));"]
    ]
  };

  function renderScripts() {
    const tab = active();
    if (!tab) return;
    const pre = $('#as-prerequest-text');
    const tests = $('#as-tests-text');
    if (pre) pre.value = tab.prerequest || '';
    if (tests) tests.value = tab.tests || '';
    const toggle = $('#as-scripts-enable');
    if (toggle) {
      toggle.checked = !tab.scriptsDisabled;
      toggle.disabled = !tab.prerequest && !tab.tests;
    }
    const note = $('#as-scripts-note');
    if (note) {
      note.textContent = tab.scriptsDisabled
        ? '脚本已停用（导入的脚本默认停用，确认安全后再启用）'
        : '脚本在主进程沙箱中执行，可访问 pm.*，不能访问文件系统与网络';
    }
    ['prerequest', 'tests'].forEach((kind) => {
      const box = $(`#as-${kind}-snippets`);
      if (box && !box.dataset.ready) {
        box.innerHTML = SNIPPETS[kind].map((item, i) => `<button class="as-chip" type="button" data-snippet="${kind}" data-index="${i}">${esc(item[0])}</button>`).join('');
        box.dataset.ready = '1';
      }
    });
  }

  function renderSettings() {
    const tab = active();
    if (!tab) return;
    const s = tab.settings || {};
    $('#as-req-timeout').value = s.timeout ? String(s.timeout) : '';
    $('#as-req-follow').checked = s.followRedirects !== false;
    $('#as-req-ssl').checked = s.verifySsl !== false;
    $('#as-req-desc').value = tab.description || '';
  }

  function renderRequest() {
    const tab = active();
    if (!tab) return;
    $('#as-method').value = tab.method;
    $('#as-url').value = tab.url || '';
    renderKv('params');
    renderKv('headers');
    renderKv('path');
    renderBody();
    renderAuth();
    renderScripts();
    renderSettings();
    const counter = $('#as-params-count');
    if (counter) counter.textContent = String(enabledRows(tab.params).length);
    const hCounter = $('#as-headers-count');
    if (hCounter) hCounter.textContent = String(enabledRows(tab.headers).length);
    const pCounter = $('#as-path-count');
    if (pCounter) pCounter.textContent = String(detectPathVars(tab.url).length);
    const hasScript = Boolean(tab.prerequest || tab.tests);
    const scriptBadge = $('#as-script-badge');
    if (scriptBadge) scriptBadge.classList.toggle('is-hidden', !hasScript);
  }

  /* ---------- 响应 ---------- */
  function highlight(container, text, term) {
    container.textContent = '';
    const source = String(text == null ? '' : text);
    if (!term) { container.textContent = source; return; }
    const lower = source.toLowerCase();
    const needle = term.toLowerCase();
    let from = 0;
    let idx = lower.indexOf(needle, from);
    while (idx >= 0) {
      if (idx > from) container.appendChild(document.createTextNode(source.slice(from, idx)));
      const mark = document.createElement('mark');
      mark.textContent = source.slice(idx, idx + needle.length);
      container.appendChild(mark);
      from = idx + needle.length;
      idx = lower.indexOf(needle, from);
    }
    container.appendChild(document.createTextNode(source.slice(from)));
  }

  function jsonNode(value, name, depth) {
    const wrap = document.createElement('div');
    wrap.className = 'as-json-node';
    if (value === null || typeof value !== 'object') {
      const leaf = document.createElement('div');
      leaf.className = 'as-json-leaf';
      const key = document.createElement('span');
      key.className = 'as-json-key';
      key.textContent = name ? `${name}: ` : '';
      const val = document.createElement('span');
      val.className = `as-json-val as-json-${value === null ? 'null' : typeof value}`;
      val.textContent = typeof value === 'string' ? `"${value}"` : String(value);
      leaf.appendChild(key);
      leaf.appendChild(val);
      wrap.appendChild(leaf);
      return wrap;
    }
    const isArray = Array.isArray(value);
    const entries = isArray ? value.map((item, i) => [String(i), item]) : Object.entries(value);
    const details = document.createElement('details');
    details.open = depth < 2;
    const summary = document.createElement('summary');
    summary.className = 'as-json-summary';
    summary.textContent = `${name ? `${name}: ` : ''}${isArray ? `[${entries.length}]` : `{${entries.length}}`}`;
    details.appendChild(summary);
    const body = document.createElement('div');
    body.className = 'as-json-children';
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'as-json-leaf';
      empty.textContent = isArray ? '[]' : '{}';
      body.appendChild(empty);
    }
    for (const [key, child] of entries) body.appendChild(jsonNode(child, isArray ? `[${key}]` : key, depth + 1));
    details.appendChild(body);
    wrap.appendChild(details);
    return wrap;
  }

  function renderBodyView() {
    const tab = active();
    const box = $('#as-res-body');
    if (!box || !tab) return;
    const r = tab.response;
    box.textContent = '';
    if (!r) { box.textContent = '尚未发送请求。'; return; }
    if (r.ok === false) { box.textContent = ''; return; }
    const view = state.resView;
    if (r.isBinary) {
      if (view === 'preview' && /^image\//i.test(r.contentType || '')) {
        const img = document.createElement('img');
        img.className = 'as-res-image';
        img.alt = '响应图片预览';
        img.src = `data:${r.contentType};base64,${r.bodyBase64 || ''}`;
        box.appendChild(img);
        return;
      }
      const info = document.createElement('p');
      info.className = 'as-empty';
      info.textContent = `二进制响应（${r.contentType || '未知类型'}，${formatBytes(r.size)}）。${/^image\//i.test(r.contentType || '') ? '切换到「预览」可查看图片。' : '可点「下载」保存。'}`;
      box.appendChild(info);
      return;
    }
    const text = r.body || '';
    if (view === 'raw') {
      const pre = document.createElement('pre');
      pre.className = 'as-res-pre';
      highlight(pre, text, state.bodySearch);
      box.appendChild(pre);
      return;
    }
    if (view === 'preview') {
      const note = document.createElement('p');
      note.className = 'as-empty';
      note.textContent = '预览仅支持图片响应；文本与 JSON 请使用「美化」或「原文」。';
      box.appendChild(note);
      return;
    }
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    if (parsed !== null && typeof parsed === 'object') {
      const term = state.bodySearch.trim().toLowerCase();
      const tree = jsonNode(parsed, '', 0);
      if (term) {
        const blocks = tree.querySelectorAll('.as-json-leaf, .as-json-summary');
        blocks.forEach((node) => {
          if (!node.textContent.toLowerCase().includes(term)) node.classList.add('is-dim');
        });
      }
      box.appendChild(tree);
      return;
    }
    const pre = document.createElement('pre');
    pre.className = 'as-res-pre';
    highlight(pre, text, state.bodySearch);
    box.appendChild(pre);
  }

  function renderResponse() {
    const tab = active();
    if (!tab) return;
    const r = tab.response;
    const status = $('#as-status');
    const duration = $('#as-duration');
    const size = $('#as-size');
    const error = $('#as-error');
    const heads = $('#as-res-headers');
    const cookies = $('#as-res-cookies');
    const tests = $('#as-res-tests');
    const consoleBox = $('#as-res-console');
    const timeline = $('#as-res-timeline');
    const toolbar = $('#as-res-toolbar');

    if (!r) {
      status.textContent = '—'; status.dataset.state = 'idle';
      duration.textContent = '—'; size.textContent = '—';
      error.classList.add('is-hidden');
      toolbar.classList.add('is-hidden');
      heads.innerHTML = '<p class="as-empty">无响应头</p>';
      cookies.innerHTML = '<p class="as-empty">未收到 Cookie</p>';
      tests.innerHTML = '<p class="as-empty">尚未运行测试脚本</p>';
      consoleBox.innerHTML = '<p class="as-empty">脚本日志会出现在这里</p>';
      timeline.innerHTML = '<p class="as-empty">发送请求后显示耗时与跳转链</p>';
      renderBodyView();
      return;
    }
    if (r.ok === false) {
      status.textContent = '失败'; status.dataset.state = 'server';
      duration.textContent = '—'; size.textContent = '—';
      error.textContent = (r.error && r.error.message) || '请求失败';
      error.classList.remove('is-hidden');
      toolbar.classList.add('is-hidden');
      heads.innerHTML = '<p class="as-empty">无响应头</p>';
      cookies.innerHTML = '<p class="as-empty">未收到 Cookie</p>';
      tests.innerHTML = '<p class="as-empty">请求失败，未运行测试</p>';
      timeline.innerHTML = '<p class="as-empty">无耗时数据</p>';
      renderBodyView();
      return;
    }
    error.classList.add('is-hidden');
    toolbar.classList.remove('is-hidden');
    const code = Number(r.status) || 0;
    status.textContent = `${code} ${r.statusText || ''}`.trim();
    status.dataset.state = statusKind(code);
    duration.textContent = formatTime(r.duration);
    size.textContent = formatBytes(r.size) + (r.truncated ? '（已截断）' : '');

    const requestHeaders = (r.requestEcho && r.requestEcho.headers) || [];
    const responseHeaders = r.headers || [];
    heads.innerHTML = `<div class="as-res-section">响应头（${responseHeaders.length}）</div>`
      + (responseHeaders.map((h) => `<div class="as-res-row"><b>${esc(h.key)}</b><span>${esc(h.value)}</span></div>`).join('') || '<p class="as-empty">无响应头</p>')
      + `<div class="as-res-section">请求头（${requestHeaders.length}）</div>`
      + (requestHeaders.map((h) => `<div class="as-res-row"><b>${esc(h.key)}</b><span>${esc(h.value)}</span></div>`).join('') || '<p class="as-empty">无请求头</p>');

    cookies.innerHTML = (r.cookies || []).map((c) => `<div class="as-res-row"><b>${esc(c.name)}</b><span>${esc(c.value)}</span><small>${esc(c.domain || '')}${c.path ? ` · ${esc(c.path)}` : ''}${c.httpOnly ? ' · HttpOnly' : ''}${c.secure ? ' · Secure' : ''}</small></div>`).join('')
      || '<p class="as-empty">未收到 Cookie</p>';

    const results = tab.testResults || [];
    if (results.length) {
      const passed = results.filter((t) => t.passed).length;
      tests.innerHTML = `<div class="as-res-section" data-kind="${passed === results.length ? 'ok' : 'client'}">${passed}/${results.length} 通过</div>`
        + results.map((t) => `<div class="as-test-row" data-passed="${t.passed ? 'true' : 'false'}"><b>${t.passed ? '✔' : '✘'}</b><span>${esc(t.name)}</span>${t.error ? `<small>${esc(t.error)}</small>` : ''}</div>`).join('');
    } else {
      tests.innerHTML = '<p class="as-empty">没有测试结果（Tests 面板为空或脚本已停用）</p>';
    }

    const logs = tab.consoleLogs || [];
    consoleBox.innerHTML = logs.length
      ? logs.map((l) => `<div class="as-log-row" data-type="${esc(l.type)}"><b>${esc(l.type)}</b><span>${esc(l.text)}</span></div>`).join('')
      : '<p class="as-empty">脚本日志会出现在这里</p>';

    const redirects = r.redirects || [];
    const total = Math.max(1, Number(r.duration) || 1);
    const ttfb = Math.min(total, Number(r.ttfb) || 0);
    const download = Math.max(0, total - ttfb);
    timeline.innerHTML = `<div class="as-timeline">
        <div class="as-timeline-row"><span>首字节（TTFB）</span><div class="as-bar"><i data-kind="ttfb"></i></div><b>${formatTime(r.ttfb)}</b></div>
        <div class="as-timeline-row"><span>内容下载</span><div class="as-bar"><i data-kind="download"></i></div><b>${formatTime(r.download)}</b></div>
        <div class="as-timeline-row"><span>总耗时</span><div class="as-bar"><i data-kind="total"></i></div><b>${formatTime(r.duration)}</b></div>
      </div>
      <div class="as-res-section">跳转链（${redirects.length}）</div>
      ${redirects.map((hop, i) => `<div class="as-res-row"><b>${i + 1}. ${esc(hop.status)}</b><span>${esc(hop.url)} → ${esc(hop.location)}</span></div>`).join('') || '<p class="as-empty">没有发生重定向</p>'}
      <div class="as-res-section">最终地址</div>
      <div class="as-res-row"><b>${esc(r.method)}</b><span>${esc(r.url)}</span></div>`;

    // 耗时条宽度走 CSSOM（CSP 只禁止内联 style 属性，不禁止脚本写样式对象）。
    const bars = timeline.querySelectorAll('.as-bar i');
    if (bars.length === 3) {
      bars[0].style.width = `${Math.max(2, Math.round((ttfb / total) * 100))}%`;
      bars[1].style.width = `${Math.max(2, Math.round((download / total) * 100))}%`;
      bars[2].style.width = '100%';
    }
    renderBodyView();
  }

  /* ---------- 侧栏 ---------- */
  function renderCollections(box) {
    const term = state.sideSearch.trim().toLowerCase();
    const cols = state.data.collections || [];
    if (!cols.length) {
      box.innerHTML = '<p class="as-empty">还没有集合。调好一个请求后点「保存」，或用「导入」把 Postman / OpenAPI 文档引进来。</p>';
      return;
    }
    const renderItems = (items, depth) => (items || []).map((item) => {
      if (!item) return '';
      if (item.type === 'folder') {
        const inner = renderItems(item.items, depth + 1);
        return `<div class="as-tree-folder" data-item="${esc(item.id)}">
          <div class="as-tree-row" data-depth="${depth}">
            <button class="as-tree-toggle" type="button" data-toggle-folder="${esc(item.id)}">▾</button>
            <span class="as-tree-name" data-rename-item="${esc(item.id)}">${esc(item.name)}</span>
            <span class="as-tree-count">${countItems(item.items)}</span>
            <span class="as-tree-actions">
              <button class="as-mini" type="button" data-add-request="${esc(item.id)}" title="在此新建请求">＋</button>
              <button class="as-mini" type="button" data-add-folder="${esc(item.id)}" title="新建子文件夹">📁</button>
              <button class="as-mini" type="button" data-dup-item="${esc(item.id)}" title="复制">⧉</button>
              <button class="as-mini" type="button" data-del-item="${esc(item.id)}" title="删除">✕</button>
            </span>
          </div>
          <div class="as-tree-children">${inner}</div>
        </div>`;
      }
      const hit = !term || item.name.toLowerCase().includes(term) || String(item.url || '').toLowerCase().includes(term);
      if (!hit) return '';
      return `<div class="as-tree-row" data-depth="${depth}" data-item="${esc(item.id)}">
        <span class="as-method-tag" data-method="${methodKind(item.method)}">${esc(item.method)}</span>
        <button class="as-tree-req" type="button" data-open-req="${esc(item.id)}" title="${esc(item.url || item.name)}">${esc(item.name)}</button>
        <span class="as-tree-actions">
          <button class="as-mini" type="button" data-dup-item="${esc(item.id)}" title="复制">⧉</button>
          <button class="as-mini" type="button" data-del-item="${esc(item.id)}" title="删除">✕</button>
        </span>
      </div>`;
    }).join('');

    box.innerHTML = cols.map((col) => `<div class="as-side-group" data-col="${esc(col.id)}">
      <div class="as-side-group-title">
        <b data-rename-col="${esc(col.id)}">${esc(col.name)}</b>
        <span class="as-tree-count">${countItems(col.items)}</span>
        <span class="as-tree-actions">
          <button class="as-mini" type="button" data-add-request="${esc(col.id)}" title="新建请求">＋</button>
          <button class="as-mini" type="button" data-add-folder="${esc(col.id)}" title="新建文件夹">📁</button>
          <button class="as-mini" type="button" data-run-col="${esc(col.id)}" title="运行集合">▶</button>
          <button class="as-mini" type="button" data-export-col="${esc(col.id)}" title="导出">⤓</button>
          <button class="as-mini" type="button" data-docs-col="${esc(col.id)}" title="生成文档">📄</button>
          <button class="as-mini" type="button" data-col-vars="${esc(col.id)}" title="集合变量与认证">⚙</button>
          <button class="as-mini" type="button" data-del-col="${esc(col.id)}" title="删除集合">✕</button>
        </span>
      </div>
      ${renderItems(col.items, 0) || '<p class="as-empty">空集合</p>'}
    </div>`).join('');
  }

  function renderHistory(box) {
    const term = state.sideSearch.trim().toLowerCase();
    const items = (state.data.history || []).filter((h) => !term
      || String(h.url || '').toLowerCase().includes(term)
      || String(h.method || '').toLowerCase().includes(term));
    box.innerHTML = items.length
      ? items.map((h) => `<div class="as-side-item" data-history="${esc(h.id)}">
          <span class="as-method-tag" data-method="${methodKind(h.method)}">${esc(h.method)}</span>
          <button class="as-tree-req" type="button" data-open-history="${esc(h.id)}" title="${esc(h.url)}">${esc(h.url)}</button>
          <span class="as-status-mini" data-state="${statusKind(h.status)}">${esc(h.status || '—')}</span>
          <small>${esc(formatClock(h.at))}</small>
          <button class="as-mini" type="button" data-del-history="${esc(h.id)}" title="删除">✕</button>
        </div>`).join('')
      : '<p class="as-empty">发送过的请求会出现在这里，点击可恢复。</p>';
  }

  function renderCookies(box) {
    const jar = state.data.cookies || [];
    const term = state.sideSearch.trim().toLowerCase();
    const groups = new Map();
    for (const cookie of jar) {
      if (!cookie || !cookie.name) continue;
      if (term && !`${cookie.name} ${cookie.value} ${cookie.domain}`.toLowerCase().includes(term)) continue;
      const key = cookie.domain || '未知域';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(cookie);
    }
    const blocks = Array.from(groups.entries()).map(([domain, list]) => `<div class="as-side-group">
      <div class="as-side-group-title"><b>${esc(domain)}</b><span class="as-tree-count">${list.length}</span>
        <span class="as-tree-actions"><button class="as-mini" type="button" data-clear-domain="${esc(domain)}" title="清空该域">✕</button></span></div>
      ${list.map((c) => `<div class="as-side-item"><span class="as-method-tag">🍪</span>
        <span class="as-cookie-text">${esc(c.name)} = ${esc(c.value)}<br /><small>${esc(c.path || '/')}${c.httpOnly ? ' · HttpOnly' : ''}${c.secure ? ' · Secure' : ''}</small></span>
        <button class="as-mini" type="button" data-del-cookie="${esc(c.domain || '')}|${esc(c.name)}" title="删除">✕</button></div>`).join('')}
    </div>`).join('');
    box.innerHTML = blocks || '<p class="as-empty">响应里的 Set-Cookie 会自动收集到这里。</p>';
  }

  function renderSide() {
    $$('.as-side-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.side === state.sideTab));
    const box = $('#as-side-body');
    if (!box) return;
    if (state.sideTab === 'collections') renderCollections(box);
    else if (state.sideTab === 'history') renderHistory(box);
    else renderCookies(box);
    const foot = $('#as-side-foot');
    if (foot) {
      foot.classList.toggle('is-hidden', state.sideTab !== 'collections');
    }
  }

  /* ---------- 环境变量 ---------- */
  function renderEnvSelect() {
    const select = $('#as-env-select');
    const envs = state.data.environments || [];
    const current = (state.data.environment && state.data.environment.name) || '默认环境';
    if (select) {
      select.innerHTML = envs.map((e) => `<option ${e.name === current ? 'selected' : ''}>${esc(e.name)}</option>`).join('') || '<option>默认环境</option>';
    }
    const nameSelect = $('#as-env-name-select');
    if (nameSelect) {
      nameSelect.innerHTML = envs.map((e) => `<option ${e.name === current ? 'selected' : ''}>${esc(e.name)}</option>`).join('') || '<option>默认环境</option>';
    }
  }

  function renderVarRows(boxId, vars, scope) {
    const box = $(boxId);
    if (!box) return;
    const keys = Object.keys(vars || {});
    box.innerHTML = keys.map((key, i) => `<div class="as-kv-row" data-index="${i}">
      <input type="checkbox" checked disabled aria-label="启用" />
      <input type="text" data-var-key="${scope}" data-index="${i}" value="${esc(key)}" spellcheck="false" />
      <input type="text" data-var-value="${scope}" data-index="${i}" value="${esc(vars[key])}" spellcheck="false" />
      <button class="as-side-del" type="button" data-var-remove="${scope}" data-index="${i}" title="删除">✕</button>
    </div>`).join('') || '<p class="as-empty">还没有变量</p>';
  }

  function renderEnvModal() {
    renderEnvSelect();
    renderVarRows('#as-env-rows', AS.core.envVariables(), 'environment');
    renderVarRows('#as-global-rows', AS.core.globalVariables(), 'globals');
    const tab = active();
    const col = findCollectionByItem(tab && tab.source ? tab.source.collectionId : '');
    const colBox = $('#as-colvar-rows');
    const colLabel = $('#as-colvar-name');
    if (colLabel) colLabel.textContent = col ? `集合「${col.name}」变量` : '集合变量（先打开集合里的请求）';
    if (colBox) {
      colBox.innerHTML = col
        ? Object.keys(col.variables || {}).map((key, i) => `<div class="as-kv-row" data-index="${i}">
            <input type="checkbox" checked disabled aria-label="启用" />
            <input type="text" data-var-key="collection" data-index="${i}" value="${esc(key)}" spellcheck="false" />
            <input type="text" data-var-value="collection" data-index="${i}" value="${esc(col.variables[key])}" spellcheck="false" />
            <button class="as-side-del" type="button" data-var-remove="collection" data-index="${i}" title="删除">✕</button>
          </div>`).join('') || '<p class="as-empty">该集合还没有变量</p>'
        : '<p class="as-empty">当前标签不属于任何集合</p>';
    }
  }

  /* ---------- 保存对话框 ---------- */
  function renderSaveModal() {
    const tab = active();
    if (!tab) return;
    const cols = state.data.collections || [];
    if (!cols.length) state.data.collections.push({ id: AS.core.uid('col'), name: '我的请求', description: '', variables: {}, auth: { type: 'none' }, items: [] });
    const colSelect = $('#as-save-collection');
    const currentColId = (tab.source && tab.source.collectionId) || (cols[0] && cols[0].id) || '';
    colSelect.innerHTML = cols.map((c) => `<option value="${esc(c.id)}" ${c.id === currentColId ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    renderSaveFolders();
    $('#as-save-name').value = tab.name && tab.name !== '未命名请求' ? tab.name : `${tab.method} ${tab.url || '新请求'}`;
  }
  function renderSaveFolders() {
    const colSelect = $('#as-save-collection');
    const folderSelect = $('#as-save-folder');
    if (!colSelect || !folderSelect) return;
    const col = (state.data.collections || []).find((c) => c.id === colSelect.value);
    const folders = folderOptions(col);
    folderSelect.innerHTML = '<option value="">（集合根目录）</option>'
      + folders.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('');
  }

  /* ---------- 汇总渲染 ---------- */
  function renderAll() {
    renderTabs();
    renderRequest();
    renderResponse();
    renderSide();
    renderEnvSelect();
  }

  AS.views = {
    renderTabs, renderKv, renderBody, renderAuth, renderScripts, renderSettings, renderRequest,
    renderBodyView, renderResponse, renderSide, renderCollections, renderHistory, renderCookies,
    renderEnvSelect, renderEnvModal, renderVarRows, renderSaveModal, renderSaveFolders,
    rowsOf, KV_KINDS, SNIPPETS, renderAll
  };
}(window.AS));
