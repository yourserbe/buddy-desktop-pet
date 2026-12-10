'use strict';

/**
 * 集成/关键路径测试（QA 补充）。
 * 现有 25 个单测覆盖 NLP / 规则 / 文件 / 存储；本文件用 Electron 桩证明：
 * 隐私边界、AI 降级、IPC 一致性、待办提醒与窗口交互的真实行为。
 * 由于本机未安装 Electron 二进制，所有 electron 依赖均通过 Module._load 注入桩。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');

/**
 * 在 electron 桩下加载模块（绕过缺失的二进制并避免 require.cache 串扰）。
 * @param {string} relativePath 相对项目根的模块路径
 * @param {object} electronMock electron 桩
 * @returns {object} 模块导出
 */
function withElectron(electronMock, fn) {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return fn();
  } finally {
    Module._load = originalLoad;
  }
}

/**
 * 在 electron 桩下加载模块（绕过缺失的二进制并避免 require.cache 串扰）。
 * @param {string} relativePath 相对项目根的模块路径
 * @param {object} electronMock electron 桩
 * @returns {object} 模块导出
 */
function loadWithElectron(relativePath, electronMock) {
  const resolved = require.resolve(path.join(ROOT, relativePath));
  delete require.cache[resolved];
  return withElectron(electronMock, () => require(resolved));
}

/** 最小 ipcMain 桩，记录注册的 handler。 */
function makeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); }
  };
}

// ───────────────────────── 1. 隐私边界 ─────────────────────────

test('隐私边界：文件意图直接走本地检索，绝不调用 AI', async () => {
  const { IPC, handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  assert.ok(IPC.CHAT_SEND === 'chat:send');

  const calls = { ai: [], files: [] };
  const deps = {
    store: { getSettings: () => ({ ai: { apiKey: 'sk-real-key-1234', baseUrl: '', model: '', timeoutMs: 100 } }) },
    files: { search: (parsed) => { calls.files.push(parsed); return [{ name: '周报.docx', path: 'C:\\docs\\周报.docx', mtime: 1 }]; } },
    ai: { chat: async (text, cfg) => { calls.ai.push({ text, cfg }); return { reply: 'AI', usedAI: true, kind: 'text' }; } }
  };

  const turn = await handleChat('帮我找上周的周报', deps);

  assert.equal(turn.kind, 'files');
  assert.equal(turn.usedAI, false);
  assert.equal(turn.files.length, 1);
  assert.equal(calls.ai.length, 0, '文件意图不得进入 AI 请求');
  assert.equal(calls.files.length, 1);
  assert.equal(calls.files[0].intent, 'find');
});

test('隐私边界：AI 请求体只含用户文本与固定 system prompt，无文件字段', () => {
  const ai = require('../main/ai');
  const body = ai.buildRequestBody('你好，请问今天天气', { model: 'gpt-4o-mini' });
  assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'temperature']);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].role, 'user');
  assert.equal(body.messages[1].content, '你好，请问今天天气');
  const json = JSON.stringify(body);
  assert.ok(!json.includes('path'));
  assert.ok(!json.includes('mtime'));
  assert.ok(!json.includes('files'));
  assert.equal(ai.buildChatUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(ai.buildChatUrl('https://api.example.com/v1/'), 'https://api.example.com/v1/chat/completions');
  // 用户直接粘贴完整端点时不得重复拼接，否则会 404。
  assert.equal(
    ai.buildChatUrl('https://api.deepseek.com/v1/chat/completions'),
    'https://api.deepseek.com/v1/chat/completions'
  );
  // 国内常见兼容端点的版本号不一定是 /v1（智谱为 /v4），不能强行改写。
  assert.equal(ai.buildChatUrl('https://open.bigmodel.cn/api/paas/v4'), 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
  assert.equal(
    ai.buildChatUrl('https://dashscope.aliyuncs.com/compatible-mode/v1'),
    'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
  );
});

test('AI 测通：成功返回耗时与回显，失败保留真实原因不降级', async () => {
  const ai = require('../main/ai');
  const originalFetch = global.fetch;
  try {
    // 无 Key 直接判失败，且不发出任何请求。
    let requested = 0;
    global.fetch = async () => { requested += 1; return { ok: true, status: 200, json: async () => ({}) }; };
    let result = await ai.testConnection({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'no_key');
    assert.equal(requested, 0, '无 Key 时不得发请求');

    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'OK' } }] })
    });
    result = await ai.testConnection({
      baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-test', model: 'deepseek-chat', timeoutMs: 500
    });
    assert.equal(result.ok, true);
    assert.equal(result.model, 'deepseek-chat');
    assert.equal(result.sample, 'OK');
    assert.equal(typeof result.latencyMs, 'number');

    // 鉴权失败必须原样暴露原因，用户才知道是 Key 的问题而不是网络问题。
    global.fetch = async () => ({ ok: false, status: 401 });
    result = await ai.testConnection({ apiKey: 'sk-bad', timeoutMs: 500 });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'http_401');
    assert.match(result.message, /401/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('无 Key 开箱可对话：走规则引擎并标记 no_key', async () => {
  const rules = require('../main/rules');
  const { handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  let aiCalled = false;
  const turn = await handleChat('你好', {
    store: { getSettings: () => ({ ai: { apiKey: '', model: '', baseUrl: '', timeoutMs: 100 } }) },
    files: { search: () => [] },
    ai: { chat: async () => { aiCalled = true; return {}; } }
  });
  assert.equal(turn.usedAI, false);
  assert.equal(turn.fallbackReason, 'no_key');
  assert.equal(turn.kind, 'text');
  assert.ok(rules.REPLY_POOL.greeting.includes(turn.reply));
  assert.equal(aiCalled, false);
});

test('智能化升级：handleChat 透传意图与回答风格，文件意图仍不进 AI', async () => {
  const { handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  const calls = [];
  const deps = {
    store: {
      getSettings: () => ({
        ai: { apiKey: 'sk-test', model: 'm', replyStyle: 'detailed' },
        appearance: { type: '2d', skin: 'rich-cat', model: '' }
      })
    },
    files: { search: () => [] },
    search: {
      needsWebSearch: () => false,
      searchWeb: async () => null,
      buildDigestReply: () => '摘要'
    },
    ai: {
      chat: async (text, cfg) => {
        calls.push({ text, cfg });
        return { reply: '结论先行', usedAI: true, kind: 'text' };
      }
    }
  };
  const turn = await handleChat('你好', deps);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cfg.intent, 'chitchat');
  assert.equal(calls[0].cfg.replyStyle, 'detailed');
  assert.equal(calls[0].cfg.petName, '暴富喵');
  assert.equal(turn.intent, 'chitchat');

  // 文件意图短路：不进 AI、不带 responseIntent。
  const fileTurn = await handleChat('帮我找周报', {
    ...deps,
    files: { search: () => [{ name: '周报.docx' }] }
  });
  assert.equal(fileTurn.kind, 'files');
  assert.equal(fileTurn.intent, undefined);
  assert.equal(calls.length, 1, '文件意图不得进入 AI');
});

// ───────────────────────── 2. AI 降级 ─────────────────────────

test('AI 降级：401 / 网络错误 / 超时均回落到规则回复', async () => {
  const ai = require('../main/ai');
  const rules = require('../main/rules');
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => ({ status: 401, ok: false });
    let turn = await ai.chat('你好', { apiKey: 'sk-test', timeoutMs: 100 });
    assert.equal(turn.usedAI, false);
    assert.equal(turn.fallbackReason, 'http_401');
    assert.ok(rules.REPLY_POOL.greeting.includes(turn.reply));

    global.fetch = async () => { throw new Error('ECONNRESET'); };
    turn = await ai.chat('你好', { apiKey: 'sk-test', timeoutMs: 100 });
    assert.equal(turn.fallbackReason, 'network');

    global.fetch = (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
    turn = await ai.chat('你好', { apiKey: 'sk-test', timeoutMs: 20 });
    assert.equal(turn.fallbackReason, 'timeout');

    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '  模型回复  ' } }] })
    });
    turn = await ai.chat('你好', { apiKey: 'sk-test', timeoutMs: 100 });
    assert.equal(turn.usedAI, true);
    assert.equal(turn.reply, '模型回复');
  } finally {
    global.fetch = originalFetch;
  }
});

// ───────────────────────── 3. IPC 一致性 ─────────────────────────

test('IPC 一致性：常量枚举与主进程注册一一对应（推送事件除外）', () => {
  const { IPC } = require('../main/constants');
  const ipcMain = makeIpcMain();
  const ipc = loadWithElectron('main/ipc.js', { ipcMain });

  const winMgr = { send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {} };
  const store = {
    getSettings: () => ({ ai: { apiKey: 'sk-secret-1234', model: 'm' }, indexDirs: [] }),
    maskSettings: () => ({ hasKey: true, ai: { apiKey: 'sk-****1234' } })
  };
  const files = { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} };
  const todos = { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} };
  const ai = { chat: async () => ({}) };

  const registered = ipc.registerAll({ winMgr, store, files, todos, ai });
  const expected = Object.values(IPC).filter((channel) => ![
    IPC.PET_REMIND, IPC.PANEL_SET_VIEW, IPC.INDEX_PROGRESS,
    IPC.APPEARANCE_CHANGED, IPC.PET_EMOTE, IPC.DOC_SHARED, IPC.THEME_CHANGED,
    IPC.NET_CHANGED, IPC.WALLPAPER_CHANGED, IPC.APPS_GAME_DOWNLOAD_PROGRESS,
    IPC.COMPANION_NAVIGATE, IPC.FILE_INTERACTION_EVENT, IPC.PVP_EVENT,
    // v3.7.1：纯推送（主进程 → 渲染层），窗口被移动后通知重判穿透 / 更新状态，不是请求通道。
    IPC.PET_PASSTHROUGH_REFRESH, IPC.UPDATER_EVENT,
    // v5.2.0：按键 HUD 状态为纯推送（主进程 → 独立 HUD 窗），不注册 handler。
    IPC.KEY_HUD_STATE,
    // v3.8.2：漫剧下载进度推送到独立进度窗，不是请求通道。
    IPC.STORE_DOWNLOAD_PROGRESS
  ].includes(channel));
  assert.deepEqual([...registered].sort(), expected.sort());
  assert.deepEqual([...ipcMain.handlers.keys()].sort(), expected.sort());
});

test('IPC 一致性：preload 白名单覆盖全部请求通道，渲染层不出现通道字符串', () => {
  const { IPC } = require('../main/constants');
  const ipcMain = makeIpcMain();
  const exposed = {};
  const preload = loadWithElectron('preload/preload.js', {
    contextBridge: { exposeInMainWorld: (key, api) => { exposed[key] = api; } },
    ipcRenderer: { invoke: async () => ({}), on: () => {}, removeListener: () => {} }
  });
  assert.ok(preload);
  const api = exposed.buddyAPI;
  assert.ok(api, 'buddyAPI 必须被暴露');
  for (const method of ['getState', 'moveBy', 'dragStart', 'dragEnd', 'drop', 'restore', 'hide', 'openPanel', 'chatSend',
    'todoList', 'todoAdd', 'todoToggle', 'todoRemove', 'settingsGet', 'settingsSet',
    'indexStatus', 'indexRebuild', 'fileOpen', 'onRemind', 'onPanelView', 'onIndexProgress',
    'setAppearance', 'onAppearanceChanged', 'onPetEmote',
    'roleAdd', 'roleList', 'roleRemove', 'roleRename', 'themeSet', 'onThemeChanged',
    'roleEditorOpen', 'roleEditorPayload', 'roleEditorSubmit', 'onRoleEditorResult',
    'appsDetect', 'appsOpen', 'gameDownload', 'onGameDownloadProgress']) {
    assert.equal(typeof api[method], 'function', `缺少 buddyAPI.${method}`);
  }
  assert.equal(Object.isFrozen(api), true);

  const rendererFiles = [
    'renderer/pet/pet.js', 'renderer/panel/panel.js', 'renderer/panel/chat.js',
    'renderer/panel/todo.js', 'renderer/panel/settings.js', 'renderer/shared/ui.js'
  ];
  const requestChannels = Object.values(IPC).filter((channel) => !channel.startsWith('pet:')
    && !channel.startsWith('panel:setView') && !channel.startsWith('index:progress'));
  for (const file of rendererFiles) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.ok(!source.includes('ipcRenderer'), `${file} 不得直接访问 ipcRenderer`);
    for (const channel of requestChannels) {
      assert.ok(!source.includes(`'${channel}'`) && !source.includes(`"${channel}"`),
        `${file} 不得硬编码通道 ${channel}`);
    }
  }
});

test('ApiResult 统一：成功/失败均按 {ok,data|error} 包装', async () => {
  const ipcMain = makeIpcMain();
  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    winMgr: { send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {} },
    store: { getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }), maskSettings: () => ({ hasKey: false }) },
    files: { status: () => ({ count: 1 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: (title) => { if (!title) { const e = new Error('空标题'); e.code = 'E_INVALID_ARG'; throw e; } return { title }; }, toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) }
  });

  const state = await ipcMain.handlers.get('app:getState')({}, {});
  assert.deepEqual(Object.keys(state).sort(), ['data', 'ok']);
  assert.equal(state.ok, true);
  assert.equal(state.data.indexStatus.count, 1);

  const bad = await ipcMain.handlers.get('todo:add')({ title: '' }, {});
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'E_INVALID_ARG');
  assert.equal(typeof bad.error.message, 'string');
});

test('密钥脱敏：app:getState 与 settings:get 不回显完整 Key', async () => {
  const ipcMain = makeIpcMain();
  const { maskSettings, getSettings } = require('../main/store').createStore
    ? (() => {
      const fsModule = require('node:fs');
      const os = require('node:os');
      const dir = fsModule.mkdtempSync(path.join(os.tmpdir(), 'buddy-ipc-mask-'));
      const store = require('../main/store').createStore(dir);
      store.setSettings({ ai: { apiKey: 'sk-abcdefghijklmnop' } });
      return { maskSettings: store.maskSettings, getSettings: store.getSettings, dir };
    })()
    : {};
  const ipc = loadWithElectron('main/ipc.js', { ipcMain });
  ipc.registerAll({
    winMgr: { send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {} },
    store: { getSettings, maskSettings },
    files: { status: () => ({}) },
    todos: {},
    ai: {}
  });
  for (const channel of ['app:getState', 'settings:get']) {
    const result = await ipcMain.handlers.get(channel)({}, {});
    assert.equal(result.ok, true);
    assert.ok(!JSON.stringify(result).includes('abcdefghijkl'), `${channel} 泄露了完整 Key`);
    assert.equal(result.data.hasKey, true);
  }
});

test('role:rename：改名落盘并只在当前角色时广播 APPEARANCE_CHANGED{payload.petName}', async () => {
  const os = require('node:os');
  const { IPC } = require('../main/constants');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-rename-ipc-'));
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  try {
    const store = require('../main/store').createStore(dir);
    const { createUserRolesService } = require('../main/user-roles');
    const roles = createUserRolesService({ dir: path.join(dir, 'user-roles') });
    const current = roles.add(PNG, { name: '旧名' });
    const other = roles.add(PNG, { name: '另一个' });
    store.setSettings({ appearance: { type: '2d', skin: `user:${current.id}`, model: '' } });

    const ipcMain = makeIpcMain();
    const sent = [];
    const ipc = loadWithElectron('main/ipc.js', { ipcMain });
    ipc.registerAll({
      winMgr: {
        send: (channel, payload) => sent.push({ channel, payload }),
        moveBy() {}, drop: () => ({}), restore() {}, hideToTray() {}, openPanel() {}
      },
      store,
      files: { status: () => ({}), search: () => [], rebuild: async () => ({}), open: async () => {} },
      todos: { list: () => [] },
      ai: {},
      userRoles: roles
    });

    const renamed = await ipcMain.handlers.get(IPC.ROLE_RENAME)({}, { id: current.id, name: '自家猫主子' });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.data.name, '自家猫主子');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].channel, IPC.APPEARANCE_CHANGED);
    assert.equal(sent[0].payload.petName, '自家猫主子');
    assert.equal(sent[0].payload.skin, `user:${current.id}`);

    // 非当前角色：只写索引，不广播。
    sent.length = 0;
    const renamedOther = await ipcMain.handlers.get(IPC.ROLE_RENAME)({}, { id: other.id, name: '动漫老婆' });
    assert.equal(renamedOther.ok, true);
    assert.equal(sent.length, 0);

    // 非法 id / 不存在角色按既有错误码返回，不崩溃。
    const badId = await ipcMain.handlers.get(IPC.ROLE_RENAME)({}, { id: '../evil', name: 'X' });
    assert.equal(badId.ok, false);
    assert.equal(badId.error.code, 'E_ROLE_INVALID');
    const missing = await ipcMain.handlers.get(IPC.ROLE_RENAME)({}, {
      id: '11111111-1111-1111-1111-111111111111', name: 'X'
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, 'E_ROLE_NOT_FOUND');

    // getState 下发解析后的真名（不新增第三份名字状态）。
    const state = await ipcMain.handlers.get(IPC.APP_GET_STATE)({}, {});
    assert.equal(state.ok, true);
    assert.equal(state.data.currentPetName, '自家猫主子');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ───────────────────────── 4. 待办提醒 ─────────────────────────

test('待办：到期双重提醒、reminded 防重复、重启补提醒', async () => {
  const fsModule = require('node:fs');
  const os = require('node:os');
  const dir = fsModule.mkdtempSync(path.join(os.tmpdir(), 'buddy-todo-test-'));
  try {
    const store = require('../main/store').createStore(dir);
    const sent = [];
    const events = [];
    const { createTodoService } = require('../main/todo');
    const todos = createTodoService({
      store,
      notifier: { send: (title, body) => { sent.push({ title, body }); return true; } },
      emit: (channel, payload) => events.push({ channel, payload })
    });

    const overdue = Date.now() - 1000;
    todos.add('记得提交周报', overdue);
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.equal(sent.length, 1, '应发出系统通知');
    assert.equal(sent[0].body, '记得提交周报');
    assert.equal(events.length, 1, '应推送气泡事件');
    assert.equal(events[0].channel, 'pet:remind');
    assert.equal(store.getTodos()[0].reminded, true, 'reminded 必须落盘');

    todos.fireReminder(store.getTodos()[0].id);
    assert.equal(sent.length, 1, '重复触发不得再次提醒');
    assert.equal(events.length, 1);

    // 模拟重启：同一存储新建服务，过期未提醒项补提醒
    store.setTodos([{ id: 'revive-1', title: '重启补提醒', dueAt: Date.now() - 10, done: false, reminded: false, createdAt: 1 }]);
    const restarted = createTodoService({
      store,
      notifier: { send: (title, body) => { sent.push({ title, body }); return true; } },
      emit: (channel, payload) => events.push({ channel, payload })
    });
    restarted.scheduleReminders();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sent.length, 2, '重启后过期项应补提醒');
    assert.equal(events.length, 2);
    restarted.dispose();
    todos.dispose();
  } finally {
    fsModule.rmSync(dir, { recursive: true, force: true });
  }
});

test('提醒开关：reminderEnabled=false 时系统通知不发出', () => {
  let constructed = 0;
  class FakeNotification {
    constructor() { constructed += 1; }
    show() {}
  }
  FakeNotification.isSupported = () => true;
  // notify.js 在 createNotifier() 调用时才 require('electron')，故调用期间也需保持桩。
  const { createNotifier } = loadWithElectron('main/notify.js', { Notification: FakeNotification });
  withElectron({ Notification: FakeNotification }, () => {
    const off = createNotifier({ getSettings: () => ({ general: { reminderEnabled: false } }) });
    assert.equal(off.send('标题', '内容'), false);
    assert.equal(constructed, 0);
    const on = createNotifier({ getSettings: () => ({ general: { reminderEnabled: true } }) });
    assert.equal(on.send('标题', '内容'), true);
    assert.equal(constructed, 1);
  });
});

/**
 * 构造提醒开关回归环境：真实 store + 待办服务 + 已注册的 SETTINGS_SET handler。
 * @param {boolean} initialEnabled 初始到点提醒开关
 * @returns {{store: object, todos: object, sent: object[], events: object[], IPC: object,
 *   setEnabled: function, dispose: function, cleanup: function}} 测试夹具
 */
function makeReminderHarness(initialEnabled) {
  const fsModule = require('node:fs');
  const os = require('node:os');
  const dir = fsModule.mkdtempSync(path.join(os.tmpdir(), 'buddy-reminder-test-'));
  const store = require('../main/store').createStore(dir);
  store.setSettings({ general: { reminderEnabled: initialEnabled } });

  const sent = [];
  const events = [];
  const ipcMain = makeIpcMain();
  const ipc = loadWithElectron('main/ipc.js', { ipcMain });
  const { createTodoService } = require('../main/todo');
  const todos = createTodoService({
    store,
    notifier: { send: (title, body) => { sent.push({ title, body }); return true; } },
    emit: (channel, payload) => events.push({ channel, payload }),
    getSettings: store.getSettings
  });
  ipc.registerAll({
    winMgr: { send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {} },
    store,
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos,
    ai: { chat: async () => ({}) }
  });

  return {
    IPC: ipc.IPC,
    store,
    todos,
    sent,
    events,
    /** @param {boolean} enabled 目标开关值 */
    setEnabled: async (enabled) => ipcMain.handlers.get(ipc.IPC.SETTINGS_SET)(
      {}, { patch: { general: { reminderEnabled: enabled } } }
    ),
    dispose: () => todos.dispose(),
    cleanup: () => fsModule.rmSync(dir, { recursive: true, force: true })
  };
}

test('提醒开关：关闭时到点不发通知也不弹气泡，且不标记 reminded', async () => {
  const h = makeReminderHarness(false);
  try {
    h.todos.add('关闭期间到期', Date.now() - 10);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(h.sent.length, 0, '关闭时不得发送系统通知');
    assert.equal(h.events.length, 0, '关闭时不得推送 PET_REMIND 气泡');
    assert.equal(h.store.getTodos()[0].reminded, false, '关闭时不得消费过期待办');

    // 手动触发同样保持静默，timers.delete(id) 后重复触发仍幂等。
    h.todos.fireReminder(h.store.getTodos()[0].id);
    h.todos.fireReminder(h.store.getTodos()[0].id);
    assert.equal(h.sent.length, 0);
    assert.equal(h.events.length, 0);
    assert.equal(h.store.getTodos()[0].reminded, false);
  } finally {
    h.dispose();
    h.cleanup();
  }
});

test('提醒开关：关闭期间过期待办在重新开启后补发气泡与通知', async () => {
  const h = makeReminderHarness(false);
  try {
    h.todos.add('等开启再提醒', Date.now() - 10);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(h.sent.length, 0);
    assert.equal(h.events.length, 0);

    const result = await h.setEnabled(true);
    assert.equal(result.ok, true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(h.sent.length, 1, '重新开启后应补发系统通知');
    assert.equal(h.sent[0].body, '等开启再提醒');
    assert.equal(h.events.length, 1, '重新开启后应补发气泡');
    assert.equal(h.events[0].channel, h.IPC.PET_REMIND);
    assert.equal(h.events[0].payload.title, '等开启再提醒');
    assert.equal(h.store.getTodos()[0].reminded, true);

    // 已提醒项在后续开关切换中不得重复提醒。
    await h.setEnabled(false);
    await h.setEnabled(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(h.sent.length, 1);
    assert.equal(h.events.length, 1);
  } finally {
    h.dispose();
    h.cleanup();
  }
});

test('提醒开关：开启状态下到期行为保持不变（通知 + 气泡 + 落盘）', async () => {
  const h = makeReminderHarness(true);
  try {
    h.todos.add('开启时正常提醒', Date.now() - 10);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].title, 'Buddy 提醒');
    assert.equal(h.sent[0].body, '开启时正常提醒');
    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].channel, h.IPC.PET_REMIND);
    assert.equal(h.store.getTodos()[0].reminded, true);
  } finally {
    h.dispose();
    h.cleanup();
  }
});

test('提醒开关：关闭时清掉已排程定时器，重新开启后仍会补提醒', async () => {
  const h = makeReminderHarness(true);
  try {
    h.todos.add('切换前已排程', Date.now() + 80);
    const result = await h.setEnabled(false);
    assert.equal(result.ok, true);
    await new Promise((resolve) => setTimeout(resolve, 140));
    assert.equal(h.sent.length, 0, '关闭后旧定时器不得再触发提醒');
    assert.equal(h.events.length, 0);
    assert.equal(h.store.getTodos()[0].reminded, false);

    await h.setEnabled(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(h.sent.length, 1, '重新开启后过期项应立刻补提醒');
    assert.equal(h.events.length, 1);
    assert.equal(h.store.getTodos()[0].reminded, true);
  } finally {
    h.dispose();
    h.cleanup();
  }
});

// ───────────────────────── 5. 窗口交互 ─────────────────────────

test('窗口交互：5px 阈值、40px 边缘吸附、高可见度探出停靠与恢复', () => {
  const constants = require('../main/constants');
  assert.equal(constants.DRAG_THRESHOLD, 5);
  assert.equal(constants.EDGE_SNAP, 40);
  // 停靠需露出 Buddy 本体（含脸部），不能像旧版那样近乎隐身。
  assert.equal(constants.HIDDEN_OPACITY, 0.9);
  assert.ok(constants.HALF_VISIBLE_PX >= 120, '停靠露出面积须足够大，避免 Buddy 看起来消失');

  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.opacity = 1;
      this.ignored = false;
      this.url = '';
      this.webContents = { isLoading: () => false, isDestroyed: () => false, send: () => {} };
      FakeWindow.instances.push(this);
    }
    isDestroyed() { return false; }
    isVisible() { return true; }
    getBounds() { return { ...this.bounds }; }
    getPosition() { return [this.bounds.x, this.bounds.y]; }
    setPosition(x, y) { this.bounds.x = x; this.bounds.y = y; }
    setOpacity(value) { this.opacity = value; }
    setIgnoreMouseEvents(value) { this.ignored = value; }
    show() {}
    hide() {}
    focus() {}
    loadURL(url) { this.url = url; }
  }
  FakeWindow.instances = [];

  const electronMock = {
    BrowserWindow: FakeWindow,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) }
  };
  const { createWindowManager } = loadWithElectron('main/windows.js', electronMock);
  const winMgr = createWindowManager();
  const pet = winMgr.createPetWindow();
  assert.equal(pet.options.alwaysOnTop, true);
  assert.equal(pet.options.transparent, true);
  assert.equal(pet.options.webPreferences.contextIsolation, true);
  assert.equal(pet.options.webPreferences.nodeIntegration, false);
  assert.equal(pet.options.webPreferences.sandbox, true);

  // 右边缘吸附
  const original = pet.getBounds();
  const dropRight = winMgr.drop({ screenX: 1915, screenY: 500, width: 220, height: 260 });
  assert.deepEqual(dropRight, { snapped: true, edge: 'right' });
  assert.equal(pet.opacity, constants.HIDDEN_OPACITY);
  assert.equal(pet.bounds.x, 1920 - constants.HALF_VISIBLE_PX);
  assert.equal(pet.ignored, false, '停靠态仍需接收鼠标事件以恢复');

  // 恢复原位
  winMgr.restore();
  assert.equal(pet.opacity, 1);
  assert.deepEqual(pet.getBounds(), original);
  assert.equal(winMgr.isHidden(), false);

  // 左/上/下边缘与中央
  assert.equal(winMgr.drop({ screenX: 5, screenY: 500 }).edge, 'left');
  winMgr.restore();
  assert.equal(winMgr.drop({ screenX: 500, screenY: 3 }).edge, 'top');
  winMgr.restore();
  assert.equal(winMgr.drop({ screenX: 500, screenY: 1075 }).edge, 'bottom');
  winMgr.restore();
  // 先把窗口拖到屏幕中央，再验证中央松手不吸附（默认停靠位在右下角 30px 处）。
  winMgr.moveBy(-700, -400);
  assert.deepEqual(winMgr.drop({ screenX: 800, screenY: 500 }), { snapped: false });

  // 拖拽增量
  const before = pet.getBounds();
  winMgr.moveBy(7, -3);
  assert.equal(pet.bounds.x, before.x + 7);
  assert.equal(pet.bounds.y, before.y - 3);

  // 托盘菜单所需能力
  for (const method of ['show', 'hideToTray', 'isVisible', 'openPanel', 'send']) {
    assert.equal(typeof winMgr[method], 'function', `缺少 winMgr.${method}`);
  }
  const { createTray } = loadWithElectron('main/tray.js', {
    Tray: class { constructor() { this.handlers = {}; } setToolTip() {} setContextMenu() {} on(name, fn) { this.handlers[name] = fn; } },
    Menu: { buildFromTemplate: (template) => template },
    nativeImage: { createFromBuffer: () => ({}) },
    app: { quit: () => {} }
  });
  assert.equal(typeof createTray, 'function');
});

test('拖拽跟随：按系统光标绝对定位，不漂移不震荡，松手就地判定', async () => {
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.opacity = 1;
      this.webContents = { isLoading: () => false, isDestroyed: () => false, send: () => {} };
      this.setPositionCalls = 0;
    }
    isDestroyed() { return false; }
    isVisible() { return true; }
    getBounds() { return { ...this.bounds }; }
    getPosition() { return [this.bounds.x, this.bounds.y]; }
    setPosition(x, y) {
      this.setPositionCalls += 1;
      this.bounds.x = x;
      this.bounds.y = y;
    }
    setOpacity(value) { this.opacity = value; }
    setIgnoreMouseEvents() {}
    show() {}
    hide() {}
    focus() {}
    loadURL() {}
  }

  const cursor = { x: 0, y: 0 };
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
  const { createWindowManager } = loadWithElectron('main/windows.js', {
    BrowserWindow: FakeWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea }),
      getCursorScreenPoint: () => ({ x: cursor.x, y: cursor.y })
    }
  });
  const winMgr = createWindowManager();
  const pet = winMgr.createPetWindow();
  pet.setPosition(500, 400);

  // 光标落在窗口内 (60, 20) 处按下：偏移量应被记住。
  cursor.x = 560; cursor.y = 420;
  winMgr.dragStart();
  await new Promise((resolve) => setTimeout(resolve, 40));
  // 光标不动时窗口必须纹丝不动（无回授震荡）。
  assert.deepEqual(pet.getPosition(), [500, 400]);

  // 光标位移 (+300, +180) → 窗口应精确跟随同样的位移。
  cursor.x = 860; cursor.y = 600;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(pet.getPosition(), [800, 580]);

  // 继续移动再回拉，位置仍是绝对量，不会累加漂移。
  cursor.x = 760; cursor.y = 550;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(pet.getPosition(), [700, 530]);

  // 拖到右缘松手：就地吸附并停靠。
  cursor.x = 1920 - 10;
  await new Promise((resolve) => setTimeout(resolve, 60));
  const result = winMgr.dragEnd();
  assert.deepEqual(result, { snapped: true, edge: 'right' });
  assert.equal(pet.bounds.x, 1920 - require('../main/constants').HALF_VISIBLE_PX);

  // 取消拖拽只停止跟随，不改位置也不吸附。
  winMgr.restore();
  pet.setPosition(300, 300);
  cursor.x = 320; cursor.y = 320;
  winMgr.dragStart();
  cursor.x = 500; cursor.y = 500;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(winMgr.dragEnd({ snap: false }), { snapped: false });
  const frozen = pet.getPosition();
  cursor.x = 900; cursor.y = 900;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(pet.getPosition(), frozen, 'dragEnd 之后不得继续跟随光标');
});

test('文件互动移动：缺失或非法坐标不得触发 setPosition 异常', async () => {
  class FakeWindow {
    constructor(options) {
      this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.webContents = { isLoading: () => false, isDestroyed: () => false, send: () => {} };
    }
    isDestroyed() { return false; }
    isVisible() { return true; }
    getBounds() { return { ...this.bounds }; }
    getPosition() { return [this.bounds.x, this.bounds.y]; }
    setPosition(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('非法窗口坐标');
      this.bounds.x = x; this.bounds.y = y;
    }
    setOpacity() {}
    setIgnoreMouseEvents() {}
    show() {}
    hide() {}
    focus() {}
    loadURL() {}
  }
  const { createWindowManager } = loadWithElectron('main/windows.js', {
    BrowserWindow: FakeWindow,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) }
  });
  const winMgr = createWindowManager();
  const pet = winMgr.createPetWindow();
  const before = pet.getPosition();
  await winMgr.moveToScreen(undefined, NaN, 100);
  assert.deepEqual(pet.getPosition(), before, '非法坐标应保持原地');
  await winMgr.moveToScreen(800, 600, 0);
  assert.ok(pet.getPosition().every(Number.isFinite), '合法坐标仍可正常移动');
});

test('形象白名单：立绘皮肤为默认，素材文件真实存在且为合法 PNG', () => {
  const constants = require('../main/constants');
  const fs = require('node:fs');
  const path = require('node:path');
  assert.equal(constants.DEFAULT_SKIN, 'rich-cat', '默认形象应为暴富喵立绘');
  assert.deepEqual(constants.IMAGE_SKINS, ['rich-cat', 'scientist-cat', 'steampunk-cat', 'naiwa-frog', 'xiaofeiyu']);
  for (const skin of constants.IMAGE_SKINS) {
    assert.ok(constants.SKINS.includes(skin), `${skin} 必须在皮肤白名单内`);
    const file = path.join(__dirname, '..', 'renderer', 'pet', 'skins', `${skin}.png`);
    assert.ok(fs.existsSync(file), `缺少立绘素材 ${skin}.png`);
    const buf = fs.readFileSync(file);
    assert.deepEqual([...buf.subarray(1, 4)], [0x50, 0x4e, 0x47], `${skin}.png 必须是 PNG`);
    assert.ok(buf.length > 30 * 1024, `${skin}.png 过小，疑似拷贝失败`);
  }
});

test('设置面板的 AI 服务商预设：地址可拼成唯一端点，且免费渠道置顶', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const ai = require('../main/ai');
  const html = fs.readFileSync(
    path.join(__dirname, '..', 'renderer', 'panel', 'panel.html'), 'utf8'
  );
  const presets = [...html.matchAll(/data-base="([^"]+)"\s+data-model="([^"]+)"/g)]
    .map((item) => ({ base: item[1], model: item[2] }));
  assert.ok(presets.length >= 6, '预设数量不应少于 6 个');
  for (const preset of presets) {
    const url = ai.buildChatUrl(preset.base);
    assert.equal(
      (url.match(/\/chat\/completions/g) || []).length, 1,
      `${preset.base} 被拼成了重复端点：${url}`
    );
    assert.ok(url.startsWith('https://'), `${preset.base} 必须使用 https`);
    assert.ok(preset.model.trim().length > 0, `${preset.base} 缺少默认模型`);
  }
  // 免费渠道必须排在最前，避免用户默认落在付费渠道上。
  const firstGroup = html.slice(html.indexOf('<optgroup label="永久免费'));
  const firstFree = firstGroup.match(/data-base="([^"]+)"/);
  assert.ok(firstFree && /bigmodel\.cn/.test(firstFree[1]), '首个免费渠道应为智谱 GLM-4-Flash');
});

test('错误码可区分：402 余额不足 / 429 限流 / 401 鉴权，提示各不相同', async () => {
  const ai = require('../main/ai');
  const originalFetch = global.fetch;
  try {
    for (const [status, reason, pattern] of [
      [401, 'http_401', /API Key 无效/],
      [402, 'http_402', /余额不足/],
      [429, 'http_429', /限流/]
    ]) {
      global.fetch = async () => ({ ok: false, status });
      const result = await ai.testConnection({ apiKey: 'sk-x', timeoutMs: 500 });
      assert.equal(result.ok, false);
      assert.equal(result.reason, reason, `${status} 应映射为 ${reason}`);
      assert.match(result.message, pattern);
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test('文档改稿：主进程链路产出改动预览，预览阶段绝不写盘', async () => {
  const { IPC } = require('../main/constants');
  const os = require('node:os');
  const ipcMain = makeIpcMain();
  const ipc = loadWithElectron('main/ipc.js', { ipcMain });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-revise-'));
  const file = path.join(dir, '方案.md');
  fs.writeFileSync(file, '第一行\n第二行\n第三行', 'utf8');

  const calls = { revise: 0, answer: 0 };
  const winMgr = {
    send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {},
    hideToTray: () => {}, openPanel: () => {}
  };
  const store = {
    getSettings: () => ({ ai: { apiKey: 'sk-test', model: 'm', timeoutMs: 1000 } }),
    maskSettings: () => ({ hasKey: true })
  };
  const files = { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({}), open: async () => {} };
  const todos = { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} };
  const ai = {
    chat: async () => ({}),
    reviseDocument: async () => {
      calls.revise += 1;
      return { ok: true, text: '第一行\n改写后的第二行\n第三行', changes: ['第2行：表达更清楚'] };
    },
    answerAboutDocument: async () => {
      calls.answer += 1;
      return { ok: true, reply: '这份文档讲了三行内容' };
    }
  };
  ipc.registerAll({ winMgr, store, files, todos, ai });

  const revise = await ipcMain.handlers.get(IPC.DOC_REVISE)(null, { path: file, text: '把第二行改清楚点' });
  assert.equal(revise.ok, true);
  assert.equal(revise.data.mode, 'revise');
  assert.equal(revise.data.stat.added, 1);
  assert.equal(revise.data.stat.removed, 1);
  assert.ok(revise.data.blocks.length >= 1);
  assert.deepEqual(fs.readFileSync(file, 'utf8').split('\n'), ['第一行', '第二行', '第三行'],
    '预览阶段绝不能改动原文件');

  // 提问走只读分支，不得触发改稿
  const ask = await ipcMain.handlers.get(IPC.DOC_REVISE)(null, { path: file, text: '这份文档讲什么' });
  assert.equal(ask.data.mode, 'answer');
  assert.equal(calls.revise, 1, '提问不得走改稿');
  assert.equal(calls.answer, 1);

  // 确认保存才落盘，且是副本
  const applied = await ipcMain.handlers.get(IPC.DOC_APPLY)(null, { path: file, text: revise.data.after });
  assert.equal(applied.ok, true);
  assert.match(path.basename(applied.data.path), /方案-修改版\.md$/);
  assert.deepEqual(fs.readFileSync(file, 'utf8').split('\n'), ['第一行', '第二行', '第三行']);
  assert.deepEqual(fs.readFileSync(applied.data.path, 'utf8').split('\n'),
    ['第一行', '改写后的第二行', '第三行']);

  fs.rmSync(dir, { recursive: true, force: true });
});

// ───────────────────────── v3.6.3：小肥鱼立绘素材契约 ─────────────────────────

/**
 * 极简 PNG 解码（8bit RGBA、非隔行）：只为在测试里验证素材是透明底，
 * 不引入任何第三方依赖。
 * @param {Buffer} buf PNG 文件内容
 * @returns {{width:number,height:number,pixels:Buffer}} RGBA 像素（每像素 4 字节）
 */
function decodeRgbaPng(buf) {
  const zlib = require('node:zlib');
  assert.deepEqual([...buf.subarray(1, 4)], [0x50, 0x4e, 0x47], '必须是 PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      assert.equal(data[12], 0, '不支持隔行 PNG');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  assert.equal(bitDepth, 8, '只支持 8bit');
  assert.equal(colorType, 6, '立绘必须是 RGBA（带透明通道）');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? pixels[y * stride + x - bpp] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = x >= bpp && y > 0 ? pixels[(y - 1) * stride + x - bpp] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      pixels[y * stride + x] = value & 0xff;
    }
  }
  return { width, height, pixels };
}

test('v3.6.3：小肥鱼立绘是透明底 RGBA PNG，四角透明且主体不透明', () => {
  const file = path.join(ROOT, 'renderer', 'pet', 'skins', 'xiaofeiyu.png');
  assert.ok(fs.existsSync(file), '缺少立绘素材 xiaofeiyu.png');
  const { width, height, pixels } = decodeRgbaPng(fs.readFileSync(file));
  assert.ok(width >= 200 && height >= 200, `立绘尺寸过小（${width}x${height}）`);
  const alphaAt = (x, y) => pixels[(y * width + x) * 4 + 3];
  // 四角必须完全透明：素材若被重新导出成白底，桌宠会带一块白色方块。
  for (const [x, y] of [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]]) {
    assert.equal(alphaAt(x, y), 0, `(${x},${y}) 必须是透明像素`);
  }
  // 中心区域必须不透明：防止整张被抠穿。
  let opaque = 0;
  for (let y = 0; y < height; y += 8) {
    for (let x = 0; x < width; x += 8) {
      if (alphaAt(x, y) > 200) opaque += 1;
    }
  }
  const total = Math.ceil(height / 8) * Math.ceil(width / 8);
  const ratio = opaque / total;
  assert.ok(ratio > 0.25 && ratio < 0.95, `不透明占比异常（${(ratio * 100).toFixed(1)}%），疑似白底或被抠穿`);
});

test('v3.8.7：windowClose 关闭目标工具窗口，不误关陪伴窗', async () => {
  const ipcMain = makeIpcMain();
  const { IPC } = require('../main/constants');
  const closed = [];
  const gameWin = { isDestroyed: () => false, close: () => closed.push('jump-jump') };
  const companionWin = { isDestroyed: () => false, close: () => closed.push('companion') };
  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    winMgr: { send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {} },
    store: { getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }), maskSettings: () => ({ hasKey: false }) },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    companion: { state: () => ({ today: '2026-12-07' }) },
    tools: {
      TOOL_IDS: ['jump-jump'],
      getToolWindow: (id) => id === 'jump-jump' ? gameWin : null,
      getCompanionWindow: () => companionWin,
      openCompanion: () => ({ opened: true, existing: true })
    }
  });
  const invoke = (action, payload = {}) => ipcMain.handlers.get(IPC.COMPANION_ACTION)({}, { action, ...payload });
  const result = await invoke('windowClose', { target: 'jump-jump' });
  assert.equal(result.ok, true);
  assert.equal(result.data.closed, true);
  assert.deepEqual(closed, ['jump-jump'], '只能关闭目标游戏窗口');
});

test('v3.7.5：windowPin 只切窗口层级并持久化，不切页、不导航', async () => {
  const ipcMain = makeIpcMain();
  const { IPC } = require('../main/constants');
  let top = false;
  const saved = [];
  const applied = [];
  const win = {
    isDestroyed: () => false,
    isAlwaysOnTop: () => top,
    setAlwaysOnTop: (value) => { top = value; applied.push(value); },
    webContents: { send: () => { throw new Error('置顶不得推送切页事件'); } }
  };
  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    winMgr: { send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {} },
    store: {
      getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }),
      maskSettings: () => ({ hasKey: false }),
      setSettings: (patch) => { saved.push(patch); return patch; }
    },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    companion: { state: () => ({ today: '2026-12-06' }) },
    tools: {
      TOOL_IDS: [],
      getCompanionWindow: () => win,
      openCompanion: () => ({ opened: true, existing: true })
    }
  });

  const invoke = (action, payload = {}) => ipcMain.handlers.get(IPC.COMPANION_ACTION)({}, { action, ...payload });
  const first = await invoke('windowPin');
  assert.equal(first.ok, true);
  assert.equal(first.data.pinned, true);
  assert.deepEqual(applied, [true]);
  assert.deepEqual(saved, [{ general: { companionAlwaysOnTop: true } }]);

  const second = await invoke('windowPin');
  assert.equal(second.data.pinned, false, '再次点击应取消置顶');
  assert.deepEqual(applied, [true, false]);
  assert.equal(saved.length, 2);
});

test('v3.8.0：boost:action 白名单——预览只读、清理可回执、关闭同步设置', async () => {
  const ipcMain = makeIpcMain();
  const { IPC } = require('../main/constants');
  const calls = [];
  const saved = [];
  let enabled = true;
  let cleanCalls = 0;
  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    winMgr: {
      send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {},
      hideToTray: () => {}, openPanel: () => {},
      isBoostBallVisible: () => enabled,
      applyBoostBall: (value) => { enabled = value; calls.push(['applyBoostBall', value]); },
      moveBoostBall: (dx, dy) => { calls.push(['moveBoostBall', dx, dy]); },
      boostDragStart: () => { calls.push(['boostDragStart']); return { started: true }; },
      boostDragEnd: (options) => { calls.push(['boostDragEnd', options]); return { moved: false }; },
      openTaskManager: () => { calls.push(['openTaskManager']); return { visible: true }; },
      closeTaskManager: () => { calls.push(['closeTaskManager']); return { visible: false }; }
    },
    store: {
      getSettings: () => ({ ai: { apiKey: '', model: '' }, general: { boostBallEnabled: enabled }, indexDirs: [] }),
      maskSettings: () => ({ hasKey: false }),
      setSettings: (patch) => { saved.push(patch); return patch; }
    },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    boost: {
      preview: async () => ({ count: 2, estimatedMb: 20 }),
      clean: async () => { cleanCalls += 1; return { killed: [{ pid: 7, name: 'A.exe' }], killedMb: 10 }; },
      list: async () => ({ processCount: 2, processes: [{ pid: 31, name: 'svchost.exe', system: true }, { pid: 32, name: 'App.exe', system: false }] }),
      kill: async (pid) => ({ pid, ok: true })
    },
    telemetry: {
      read: async () => ({ available: true, celsius: 52, source: 'wmi', reason: null })
    }
  });

  const invoke = (action, payload = {}) => ipcMain.handlers.get(IPC.BOOST_ACTION)({}, { action, ...payload });
  const state = await invoke('state');
  assert.equal(state.ok, true);
  assert.equal(state.data.enabled, true);
  assert.equal(state.data.visible, true);

  const move = await ipcMain.handlers.get(IPC.BOOST_ACTION)({}, { action: 'moveBy', dx: 8, dy: -4 });
  assert.equal(move.ok, true);
  assert.deepEqual(calls, [['moveBoostBall', 8, -4]]);
  calls.length = 0;

  const preview = await invoke('preview');
  assert.equal(preview.data.count, 2);
  assert.equal(cleanCalls, 0, 'preview 不得清理进程');

  // v3.8.4：CPU 温度只读遥测走独立服务，不得触发任何清理。
  const telemetry = await invoke('telemetry');
  assert.equal(telemetry.data.celsius, 52);
  assert.equal(cleanCalls, 0, 'telemetry 只读，不得清理进程');

  const clean = await invoke('clean');
  assert.equal(clean.data.killed.length, 1);
  assert.equal(cleanCalls, 1);

  // v3.8.1：拖动起止由主进程跟随光标，dragEnd 回传 moved 区分点击。
  calls.length = 0;
  const dragStart = await invoke('dragStart');
  assert.equal(dragStart.data.started, true);
  const dragEnd = await invoke('dragEnd', { cancel: true });
  assert.equal(dragEnd.data.moved, false, '未移动应触发点击清理');
  assert.deepEqual(calls, [['boostDragStart'], ['boostDragEnd', { cancel: true }]]);

  // v3.8.1：进程列表只读、结束单个进程需有效 pid、小窗开关不改设置页。
  calls.length = 0;
  const procs = await invoke('list');
  assert.equal(procs.data.processCount, 2);
  const killed = await invoke('kill', { pid: 32 });
  assert.deepEqual(killed.data, { pid: 32, ok: true });
  assert.equal((await invoke('kill', { pid: 0 })).error.code, 'E_INVALID_ARG');
  assert.equal((await invoke('openTaskManager')).data.visible, true);
  assert.equal((await invoke('closeTaskManager')).data.visible, false);
  assert.deepEqual(calls, [['openTaskManager'], ['closeTaskManager']]);
  assert.equal(cleanCalls, 1, '列进程与结束单项不得触发一键清理');

  calls.length = 0;
  const disabled = await invoke('disable');
  assert.equal(disabled.data.enabled, false);
  assert.deepEqual(saved, [{ general: { boostBallEnabled: false } }]);
  assert.deepEqual(calls, [['applyBoostBall', false]]);

  const bad = await invoke('unknown');
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'E_INVALID_ARG');
});

test('v3.8.1：商城漫剧一键下载与桌面快捷方式走 companion:action 白名单', async () => {
  const ipcMain = makeIpcMain();
  const { IPC } = require('../main/constants');
  const calls = [];
  const exe = 'C://Apps//ApexDrama//ApexDrama.exe';

  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    winMgr: { send: () => {}, moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {} },
    store: {
      getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }),
      maskSettings: () => ({ hasKey: false }),
      setSettings: (patch) => patch
    },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    companion: {
      state: () => ({ today: '2026-12-06' }),
      addShortcut: (input) => { calls.push(['addShortcut', input]); return { appId: input.id, slot: 9, state: { ok: true } }; },
      shortcutTarget: (id) => (id === 'shortcut-drama' ? exe : '')
    },
    storeDownload: {
      install: async () => { calls.push(['install']); return { version: '1.8.0', exePath: exe }; }
    },
    // v3.8.2：注入中文名服务，避免测试去启动真实 PowerShell 读取版本资源。
    exeInfo: { displayName: async () => 'My Player' },
    dialog: {
      showOpenDialog: async () => ({ canceled: false, filePaths: ['C://Apps//My Player.exe'] })
    },
    shell: {
      openPath: async (target) => { calls.push(['openPath', target]); return ''; }
    }
  });

  const invoke = (action, payload = {}) => ipcMain.handlers.get(IPC.COMPANION_ACTION)({}, { action, ...payload });

  const downloaded = await invoke('appDownload', { appId: 'drama' });
  assert.equal(downloaded.ok, true);
  assert.equal(downloaded.data.version, '1.8.0');
  assert.deepEqual(calls.find(([name]) => name === 'addShortcut')[1], {
    id: 'shortcut-drama', name: '漫剧', target: exe
  });
  assert.equal((await invoke('appDownload', { appId: 'game' })).ok, false, '只有漫剧允许一键下载');

  const picked = await invoke('shortcutPick');
  assert.equal(picked.ok, true);
  assert.equal(picked.data.name, 'My Player');
  assert.equal(picked.data.target, path.resolve('C:\\Apps\\My Player.exe'));
  const added = await invoke('shortcutAdd', { name: 'My Player', target: path.resolve('C:\\Apps\\My Player.exe') });
  assert.equal(added.data.slot, 9);

  const opened = await invoke('shortcutOpen', { id: 'shortcut-drama' });
  assert.equal(opened.data.opened, true);
  assert.deepEqual(calls.find(([name]) => name === 'openPath'), ['openPath', exe]);
  assert.equal((await invoke('shortcutOpen', { id: 'shortcut-missing' })).ok, false);
});

test('v3.8.2：漫剧下载进度推送到独立窗、快捷方式中文名与重命名走白名单', async () => {
  const { IPC } = require('../main/constants');
  const pushed = [];
  const delivered = [];
  const failedPushed = [];
  const calls = [];
  const exe = 'C:/Apps/ApexDrama/ApexDrama.exe';
  const fakeWin = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      isLoading: () => false,
      send: (channel, payload) => delivered.push([channel, payload])
    }
  };
  const base = {
    winMgr: {
      send: (channel, payload) => { if (channel === IPC.STORE_DOWNLOAD_PROGRESS) pushed.push(payload); },
      moveBy: () => {}, drop: () => ({}), restore: () => {}, hideToTray: () => {}, openPanel: () => {},
      openDownloadWindow: () => { calls.push(['openDownloadWindow']); return fakeWin; }
    },
    store: {
      getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }),
      maskSettings: () => ({ hasKey: false }),
      setSettings: (patch) => patch
    },
    files: { status: () => ({ count: 0 }), search: () => [], rebuild: async () => ({ count: 0 }), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    companion: {
      state: () => ({}),
      addShortcut: (input) => ({ appId: input.id, slot: 9, state: {} }),
      shortcutTarget: () => exe,
      renameShortcut: (id, name) => { calls.push(['renameShortcut', id, name]); return { appId: id, name, state: {} }; }
    },
    exeInfo: { displayName: async () => '百度网盘' },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: ['C:/Apps/BaiduNetdisk.exe'] }) },
    shell: { openPath: async () => '' }
  };

  const ipcMain = makeIpcMain();
  loadWithElectron('main/ipc.js', { ipcMain }).registerAll({
    ...base,
    storeDownload: {
      install: async (onProgress) => {
        assert.equal(typeof onProgress, 'function', 'appDownload 必须传入进度回调');
        onProgress({ phase: 'download', percent: 42, received: 420, total: 1000, message: '正在下载…' });
        onProgress({ phase: 'done', percent: 100, version: '1.8.0', message: '安装完成' });
        return { version: '1.8.0', exePath: exe };
      }
    }
  });
  const invoke = (action, payload = {}) => ipcMain.handlers.get(IPC.COMPANION_ACTION)({}, { action, ...payload });

  const downloaded = await invoke('appDownload', { appId: 'drama' });
  assert.equal(downloaded.ok, true);
  assert.equal(calls.filter(([name]) => name === 'openDownloadWindow').length, 1);
  assert.deepEqual(pushed.map((item) => item.phase), ['meta', 'download', 'done']);
  assert.equal(pushed[1].percent, 42);
  assert.equal(delivered.length, 1, '窗口刚打开时应补发一次最新状态，避免首屏空白');
  assert.equal(delivered[0][0], IPC.STORE_DOWNLOAD_PROGRESS);
  assert.equal(delivered[0][1].phase, 'meta');

  const picked = await invoke('shortcutPick');
  assert.equal(picked.data.name, '百度网盘', '快捷方式名必须来自 exe 版本信息的中文描述');

  const renamed = await invoke('shortcutRename', { id: 'shortcut-baidu', name: '我的网盘' });
  assert.equal(renamed.data.name, '我的网盘');
  assert.ok(calls.some(([name]) => name === 'renameShortcut'));

  // 下载失败：推送 error 状态，错误仍按 ApiResult 返回。
  const ipcMain2 = makeIpcMain();
  loadWithElectron('main/ipc.js', { ipcMain: ipcMain2 }).registerAll({
    ...base,
    winMgr: {
      ...base.winMgr,
      send: (channel, payload) => { if (channel === IPC.STORE_DOWNLOAD_PROGRESS) failedPushed.push(payload); }
    },
    storeDownload: { install: async () => { throw new Error('网络中断'); } }
  });
  const failed = await ipcMain2.handlers.get(IPC.COMPANION_ACTION)({}, { action: 'appDownload', appId: 'drama' });
  assert.equal(failed.ok, false);
  assert.equal(failedPushed[failedPushed.length - 1].phase, 'error');
  assert.match(failedPushed[failedPushed.length - 1].message, /网络中断/);
});
