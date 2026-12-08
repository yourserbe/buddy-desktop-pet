'use strict';

/**
 * v4.3.0 API Studio 渲染层冒烟测试：用最小 DOM 桩加载 core / views / actions / modals / bind，
 * 验证启动、请求组装、发送链路（含脚本）、Body 面板切换、保存、导入、代码生成、运行器与 WebSocket。
 * 不联网：所有 IPC 动作都由注入的 apiStudioAction 桩返回。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const previous = {
  document: global.document,
  window: global.window,
  navigator: global.navigator,
  setTimeout: global.setTimeout,
  clearTimeout: global.clearTimeout,
  setInterval: global.setInterval,
  clearInterval: global.clearInterval
};

/* ---------- DOM 桩 ---------- */
const registry = new Map();
const lists = new Map();
const docListeners = new Map();

function makeEl(extra = {}) {
  const listeners = new Map();
  const attrs = new Map();
  const classSet = new Set();
  const el = {
    id: extra.id || '',
    tagName: extra.tagName || 'DIV',
    value: '',
    checked: false,
    disabled: false,
    textContent: '',
    scrollTop: 0,
    scrollHeight: 0,
    style: {},
    dataset: Object.assign({}, extra.dataset || {}),
    files: null,
    options: [],
    children: [],
    classList: {
      add: (...xs) => xs.forEach((x) => classSet.add(x)),
      remove: (...xs) => xs.forEach((x) => classSet.delete(x)),
      contains: (x) => classSet.has(x),
      toggle: (x, force) => {
        const on = force === undefined ? !classSet.has(x) : Boolean(force);
        if (on) classSet.add(x); else classSet.delete(x);
        return on;
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      const payload = Object.assign({ target: el, preventDefault() {}, stopPropagation() {} }, event);
      for (const fn of listeners.get(type) || []) fn(payload);
    },
    appendChild(child) { this.children.push(child); return child; },
    remove() {},
    click() { this.dispatch('click', { target: el }); },
    focus() {},
    select() {},
    setAttribute(key, value) {
      attrs.set(key, String(value));
      if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = String(value);
      }
    },
    getAttribute(key) {
      if (attrs.has(key)) return attrs.get(key);
      if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        return Object.prototype.hasOwnProperty.call(this.dataset, camel) ? String(this.dataset[camel]) : null;
      }
      return null;
    },
    hasAttribute(key) { return this.getAttribute(key) !== null; },
    closest() { return null; },
    querySelector(sel) { return doc.querySelector(sel); },
    querySelectorAll(sel) { return doc.querySelectorAll(sel); }
  };
  let html = '';
  Object.defineProperty(el, 'innerHTML', {
    get: () => html,
    set: (value) => { html = String(value); if (value === '') el.children = []; }
  });
  return el;
}

const LIST_SPECS = {
  '.as-req-tab': { key: 'req', values: ['params', 'path', 'headers', 'body', 'auth', 'prerequest', 'tests', 'settings'] },
  '.as-req-panel': { key: 'reqPanel', values: ['params', 'path', 'headers', 'body', 'auth', 'prerequest', 'tests', 'settings'] },
  '.as-res-tab': { key: 'res', values: ['body', 'headers', 'cookies', 'tests', 'console', 'timeline', 'examples'] },
  '.as-res-panel': { key: 'resPanel', values: ['body', 'headers', 'cookies', 'tests', 'console', 'timeline', 'examples'] },
  '.as-res-view': { key: 'view', values: ['pretty', 'raw', 'preview'] },
  '.as-side-tab': { key: 'side', values: ['collections', 'history', 'cookies'] },
  '.as-env-tab': { key: 'scope', values: ['environment', 'globals', 'collection'] },
  '.as-env-pane': { key: 'scope', values: ['environment', 'globals', 'collection'] },
  '[data-add]': { key: 'add', values: ['params', 'path', 'headers', 'form', 'urlencoded', 'env', 'global', 'colvar'] },
  '[data-bulk]': { key: 'bulk', values: ['params', 'headers'] },
  '[data-close]': { key: 'close', values: ['env', 'import', 'export', 'codegen', 'docs', 'colvars', 'bulk', 'settings', 'runner', 'ws', 'save'] },
  '.as-modal': { key: '', values: ['', '', ''] }
};

function buildList(selector) {
  const spec = LIST_SPECS[selector];
  if (!spec) return [];
  return spec.values.map((value) => makeEl({ dataset: spec.key ? { [spec.key]: value } : {} }));
}

const doc = {
  readyState: 'complete',
  body: makeEl({ tagName: 'BODY' }),
  querySelector(selector) {
    if (!registry.has(selector)) registry.set(selector, makeEl({ id: selector.startsWith('#') ? selector.slice(1) : '' }));
    return registry.get(selector);
  },
  querySelectorAll(selector) {
    if (!lists.has(selector)) lists.set(selector, buildList(selector));
    return lists.get(selector);
  },
  createElement(tag) { return makeEl({ tagName: String(tag).toUpperCase() }); },
  createTextNode(text) { return { nodeType: 3, textContent: String(text) }; },
  addEventListener(type, fn) {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push(fn);
  },
  dispatch(type, event = {}) {
    for (const fn of docListeners.get(type) || []) fn(event);
  },
  execCommand() { return true; }
};

function dispatchDoc(type, target, extra = {}) {
  doc.dispatch(type, Object.assign({
    target,
    preventDefault() {},
    stopPropagation() {},
    ctrlKey: false,
    metaKey: false,
    key: ''
  }, extra));
}

/* ---------- IPC 桩 ---------- */
const ipcCalls = [];
let sendResponse = null;
let scriptResult = null;

function apiStub(action, payload) {
  ipcCalls.push({ action, payload });
  switch (action) {
    case 'load':
      // IPC wrap 一次（{ok, data}）+ 服务层 load 再包一层 data，渲染层读的是里层。
      return Promise.resolve({
        ok: true,
        data: {
          ok: true,
          action: 'load',
          data: {
            version: 2,
            collections: [{ id: 'col-1', name: '我的请求', description: '', variables: { baseUrl: 'https://api.example.com' }, auth: { type: 'none' }, items: [] }],
            environment: { name: '默认环境', variables: { token: 't1' } },
            environments: [{ name: '默认环境', variables: { token: 't1' } }],
            globals: { g: 'g1' },
            history: [],
            cookies: [],
            tabs: [],
            settings: { timeout: 30000, followRedirects: true, maxRedirects: 5, verifySsl: true, keepCookies: true, prettyPrint: true }
          }
        }
      });
    case 'save':
      return Promise.resolve({ ok: true, data: { ok: true, savedAt: 1 } });
    case 'send':
      return Promise.resolve({ ok: true, data: sendResponse || {
        ok: true,
        status: 200,
        statusText: 'OK',
        url: payload.url,
        method: payload.method,
        headers: [{ key: 'content-type', value: 'application/json' }],
        body: '{"id":7,"name":"Buddy"}',
        bodyBase64: '',
        isBinary: false,
        contentType: 'application/json',
        truncated: false,
        size: 20,
        duration: 30,
        ttfb: 10,
        download: 20,
        redirects: [],
        requestEcho: { method: payload.method, url: payload.url, headers: [], body: '' },
        cookies: [{ name: 'session', value: 's1', domain: 'api.example.com', path: '/' }]
      } });
    case 'script':
      return Promise.resolve({ ok: true, data: scriptResult || { ok: true, phase: payload.phase, tests: [], logs: [], variables: null, request: null, error: null } });
    case 'codegen':
      return Promise.resolve({ ok: true, data: { ok: true, lang: payload.lang, code: `// ${payload.lang}\n// ${payload.request.method} ${payload.request.url}` } });
    case 'importCollection':
      return Promise.resolve({
        ok: true,
        data: {
          ok: true,
          format: 'postman',
          requestCount: 1,
          collections: [{ id: 'col-imported', name: '导入的集合', description: '', variables: {}, auth: { type: 'none' }, items: [{ id: 'req-i1', type: 'request', name: '导入请求', method: 'GET', url: 'https://api.example.com/i', params: [], headers: [], bodyMode: 'none', body: '', form: [], urlencoded: [], graphql: { query: '', variables: '' }, auth: { type: 'none' }, prerequest: '', tests: '', settings: {}, examples: [] }] }]
        }
      });
    case 'exportCollection':
      return Promise.resolve({ ok: true, data: { ok: true, text: '{"info":{"name":"我的请求"}}' } });
    case 'exportFile':
      return Promise.resolve({ ok: true, data: { ok: true, path: 'C:\\fake\\exports\\x.json' } });
    case 'wsOpen':
      return Promise.resolve({ ok: true, data: { ok: true, id: 'ws-1', url: payload.url, state: 'connecting' } });
    case 'wsPoll':
      return Promise.resolve({ ok: true, data: { ok: true, id: payload.id, state: 'open', messages: [{ at: 1, text: 'hi' }], error: '', closeCode: null, closeReason: '' } });
    case 'wsSend':
    case 'wsClose':
      return Promise.resolve({ ok: true, data: { ok: true, id: payload.id } });
    default:
      return Promise.resolve({ ok: true, data: { ok: true } });
  }
}

global.document = doc;
global.window = {
  buddyAPI: {
    apiStudioAction: (action, payload) => apiStub(action, payload),
    companionAction: () => Promise.resolve({ ok: true })
  },
  prompt: () => '输入的名称',
  confirm: () => true,
  AS: undefined
};
// Node 22 的 global.navigator 只有 getter，必须用 defineProperty 覆盖。
Object.defineProperty(global, 'navigator', {
  value: { clipboard: { writeText: async () => {} } },
  configurable: true,
  writable: true
});
// 定时器同步执行，避免测试进程被挂住。
global.setTimeout = (fn) => { try { fn(); } catch { /* ignore */ } return 0; };
global.clearTimeout = () => {};
global.setInterval = () => 0;
global.clearInterval = () => {};

let AS = null;

test('API Studio 渲染层：启动、请求组装与发送链路', async () => {
  try {
    await import('../renderer/api-studio/js/core.js');
    await import('../renderer/api-studio/js/views.js');
    await import('../renderer/api-studio/js/actions.js');
    await import('../renderer/api-studio/js/modals.js');
    await import('../renderer/api-studio/js/bind.js');
    AS = global.window.AS;
    assert.ok(AS && typeof AS.boot === 'function', '五个脚本应挂出 AS.boot');

    await AS.boot();
    assert.equal(AS.core.state.tabs.length, 1, '没有存档标签时应建一个示例标签');
    assert.equal(AS.core.state.data.collections.length, 1);
    assert.ok(ipcCalls.some((c) => c.action === 'load'), '启动必须读取本地数据');

    /* ---- 请求组装：params / path 变量 / 认证 / urlencoded ---- */
    const tab = AS.core.active();
    tab.method = 'POST';
    tab.url = 'https://api.example.com/users/:id';
    tab.pathVars = { id: '7' };
    tab.params = [{ key: 'page', value: '1', enabled: true }, { key: 'off', value: 'x', enabled: false }];
    tab.headers = [{ key: 'X-App', value: 'buddy', enabled: true }];
    tab.auth = { type: 'bearer', bearer: '{{token}}' };
    tab.bodyMode = 'urlencoded';
    tab.urlencoded = [
      { key: 'name', value: 'Buddy Pet', enabled: true },
      { key: 'token', value: '{{token}}', enabled: true },
      { key: 'skip', value: 'x', enabled: false }
    ];

    const payload = AS.core.toPayload(tab);
    assert.equal(payload.url, 'https://api.example.com/users/7?page=1', 'path 变量与启用的 params 生效');
    assert.ok(payload.headers.some((h) => h.key === 'Authorization' && h.value === 'Bearer {{token}}'));
    assert.equal(payload.bodyMode, 'urlencoded');
    assert.equal(payload.body, 'name=Buddy%20Pet&token={{token}}', 'urlencoded 行序列化，且保留变量占位符');
    assert.equal(payload.variables.token, 't1', '环境变量进入变量表');
    assert.equal(payload.timeout, 30000);
    assert.equal(payload.followRedirects, true);
    assert.equal(payload.verifySsl, true);

    /* ---- Body 面板：切换到 urlencoded 只显示对应面板 ---- */
    const modeSelect = doc.querySelector('#as-body-mode');
    modeSelect.value = 'urlencoded';
    dispatchDoc('change', modeSelect);
    assert.equal(tab.bodyMode, 'urlencoded');
    assert.equal(doc.querySelector('#as-urlencoded-wrap').classList.contains('is-hidden'), false);
    assert.equal(doc.querySelector('#as-form-wrap').classList.contains('is-hidden'), true);
    assert.equal(doc.querySelector('#as-body-text-wrap').classList.contains('is-hidden'), true);

    modeSelect.value = 'form';
    dispatchDoc('change', modeSelect);
    assert.equal(doc.querySelector('#as-form-wrap').classList.contains('is-hidden'), false);
    assert.equal(doc.querySelector('#as-urlencoded-wrap').classList.contains('is-hidden'), true);

    /* ---- 发送链路：pre-request 脚本 → send → tests 脚本 ---- */
    ipcCalls.length = 0;
    scriptResult = {
      ok: true,
      phase: 'test',
      tests: [{ name: '状态码 200', passed: true, error: '' }, { name: '包含 id', passed: false, error: '缺少 id' }],
      logs: [{ type: 'log', text: '来自脚本' }],
      variables: { environment: { token: 't2' }, collection: {}, globals: {}, local: {}, data: {} },
      request: null,
      error: null
    };
    tab.bodyMode = 'json';
    tab.body = '{"name":"Buddy"}';
    tab.prerequest = "pm.environment.set('nonce', '1');";
    tab.tests = "pm.test('状态码 200', () => { pm.response.to.have.status(200); });";
    await AS.actions.sendRequest();

    const order = ipcCalls.map((c) => c.action);
    assert.deepEqual(order.filter((a) => ['script', 'send', 'script'].includes(a)).slice(0, 3), ['script', 'send', 'script']);
    assert.equal(tab.response.status, 200);
    assert.equal(tab.testResults.length, 2);
    assert.equal(tab.testResults[1].passed, false);
    assert.ok(tab.consoleLogs.some((l) => l.text === '来自脚本'));
    assert.equal(AS.core.envVariables().token, 't2', '脚本写入的环境变量要回写到渲染层');
    assert.equal(AS.core.state.data.cookies.length, 1, '响应 Cookie 入库');
    assert.equal(AS.core.state.data.history.length, 1, '历史记录新增一条');

    /* ---- 响应渲染不抛异常，耗时条走 CSSOM ---- */
    AS.views.renderResponse();
    const bars = doc.querySelector('#as-res-timeline');
    assert.ok(bars, 'Timeline 容器存在');

    /* ---- 保存到集合 ---- */
    doc.querySelector('#as-save-name').value = '创建用户';
    doc.querySelector('#as-save-collection').value = 'col-1';
    doc.querySelector('#as-save-folder').value = '';
    AS.actions.saveToCollection();
    const col = AS.core.state.data.collections[0];
    assert.equal(col.items.length, 1);
    assert.equal(col.items[0].name, '创建用户');
    assert.equal(col.items[0].bodyMode, 'json');
    assert.deepEqual(tab.source, { collectionId: 'col-1', itemId: col.items[0].id });

    /* ---- 导入 / 代码生成 ---- */
    const imported = await AS.actions.importText('{"info":{"name":"x"},"item":[]}');
    assert.equal(imported.requestCount, 1);
    assert.equal(AS.core.state.data.collections.length, 2);

    const code = await AS.actions.generateCode('python-requests');
    assert.match(code, /python-requests/);
    assert.match(code, /POST https:\/\/api\.example\.com\/users\/7\?page=1/);

    /* ---- 集合运行器 ---- */
    ipcCalls.length = 0;
    scriptResult = { ok: true, phase: 'test', tests: [{ name: 'ok', passed: true, error: '' }], logs: [], variables: null, request: null, error: null };
    await AS.actions.runCollection('col-1', { iterations: 2, delay: 0 });
    const runner = AS.core.state.runner;
    assert.equal(runner.running, false);
    assert.equal(runner.results.length, 2, '1 个请求 × 2 轮');
    assert.equal(runner.results[0].passed, 1);
    assert.match(AS.actions.runnerCsv(), /"名称","方法","地址"/);

    /* ---- WebSocket ---- */
    await AS.actions.wsConnect('ws://127.0.0.1:1234', []);
    assert.equal(AS.core.state.ws.id, 'ws-1');
    await AS.actions.pollWs();
    assert.ok(AS.core.state.ws.messages.some((m) => m.text === 'hi' && m.dir === 'in'));
    await AS.actions.wsSendMessage('hello');
    assert.ok(AS.core.state.ws.messages.some((m) => m.dir === 'out' && m.text === 'hello'));
    await AS.actions.wsClose();
    assert.equal(AS.core.state.ws.id, '');

    /* ---- 脚本错误不应中断界面 ---- */
    scriptResult = { ok: false, phase: 'test', tests: [], logs: [], variables: null, request: null, error: { code: 'E_SCRIPT', message: '脚本炸了' } };
    await AS.actions.sendRequest();
    assert.equal(AS.core.active().lastError, '脚本炸了');
  } finally {
    global.document = previous.document;
    global.window = previous.window;
    Object.defineProperty(global, 'navigator', { value: previous.navigator, configurable: true, writable: true });
    global.setTimeout = previous.setTimeout;
    global.clearTimeout = previous.clearTimeout;
    global.setInterval = previous.setInterval;
    global.clearInterval = previous.clearInterval;
  }
});
