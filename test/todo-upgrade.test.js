'use strict';

/**
 * 待办升级 + 日历直答测试：
 * - todo.add 分类/子分类归一化（旧两参调用兼容）
 * - handleChat 日历/时钟确定性直答（不走 AI、不联网）
 * - app:getState 下发 TODO_CATEGORIES
 * 全部依赖注入，零真实网络、零真实 Electron。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');

/** 在 electron 桩下加载模块（与其他测试同款，避免 require.cache 串扰）。 */
function loadWithElectron(relativePath, electronMock) {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const resolved = require.resolve(path.join(ROOT, relativePath));
    delete require.cache[resolved];
    return require(resolved);
  } finally {
    Module._load = originalLoad;
  }
}

/** 最小 ipcMain 桩。 */
function makeIpcMain() {
  const registry = new Map();
  return {
    registry,
    handle(channel, fn) { registry.set(channel, fn); },
    removeHandler(channel) { registry.delete(channel); }
  };
}

/** 临时目录 store 桩（真实 store 逻辑，隔离目录）。 */
function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-upgrade-'));
  const { createStore } = require(path.join(ROOT, 'main/store'));
  return createStore(dir);
}

// ───────────────────────── 日历/时钟意图 ─────────────────────────

test('nlp：日历/时钟意图判定（正样例 + 否定排除）', () => {
  const nlp = loadWithElectron('main/nlp.js', {});
  // 日历正样例
  for (const text of ['今天星期几', '明天周几', '今天是几号', '今天日期', '什么日期']) {
    assert.equal(nlp.isCalendarQuery(text), true, `应判为日期查询: ${text}`);
  }
  // 时钟正样例
  for (const text of ['现在几点', '几点了', '现在几点？', '当前时间是多少']) {
    assert.equal(nlp.isClockQuery(text), true, `应判为时间查询: ${text}`);
  }
  // 否定排除：问的是产品/日程，不是问日期或问表
  assert.equal(nlp.isCalendarQuery('推荐个日历软件'), false, '日历软件推荐不得误判');
  assert.equal(nlp.isClockQuery('每天几点开会'), false, '日程问法不得误判');
  assert.equal(nlp.isClockQuery('飞机几点起飞'), false, '航班问法不得误判');
  // 既有意图不受影响
  assert.equal(nlp.isWeatherQuery('今天天气怎么样'), true);
  assert.equal(nlp.isNewsQuery('最新AI新闻'), true);
});

// ───────────────────────── handleChat 日历直答 ─────────────────────────

function makeChatDeps(overrides = {}) {
  const store = makeStore();
  const aiCalls = [];
  const deps = {
    store,
    files: { search: () => [], status: () => ({}) },
    ai: {
      chat: async (text) => {
        aiCalls.push(text);
        return { reply: 'AI-REPLY', usedAI: true, kind: 'text' };
      }
    },
    net: {
      checkOnline: async () => ({ online: true, checkedAt: 1 }),
      cachedStatus: () => ({ online: true, checkedAt: 1 }),
      getWeather: async () => null,
      getHotNews: async () => null,
      searchNews: async () => null,
      locate: async () => null
    },
    ...overrides
  };
  return { deps, aiCalls, store };
}

test('handleChat：「今天星期几」本地直答，绝不打扰 AI 模型', async () => {
  const { handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  const { deps, aiCalls } = makeChatDeps();
  const turn = await handleChat('今天星期几', deps);
  assert.equal(aiCalls.length, 0, '日期是确定性本地数据，不得调用 AI');
  assert.equal(turn.usedAI, false);
  assert.equal(turn.kind, 'calendar');
  assert.match(turn.reply, /星期[一二三四五六日]/, '回复必须包含星期几');
  assert.match(turn.reply, /202\d年/, '回复必须包含年月日');
});

test('handleChat：「现在几点了」本地直答当前时间', async () => {
  const { handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  const { deps, aiCalls } = makeChatDeps();
  const turn = await handleChat('现在几点了', deps);
  assert.equal(aiCalls.length, 0, '当前时间不得调用 AI');
  assert.equal(turn.kind, 'calendar');
  assert.match(turn.reply, /\d{2}:\d{2}/, '回复必须包含 HH:MM');
});

// ───────────────────────── todo 分类 ─────────────────────────

test('todo.add：分类/子分类归一化（非法回落，子分类白名单校验）', () => {
  const { createTodoService, normalizeCategory } = loadWithElectron('main/todo.js', {});
  const store = makeStore();
  const todos = createTodoService({ store, notifier: { send: () => true }, emit: () => {} });

  const work = todos.add('画一张角色立绘', null, 'work', '画图');
  assert.equal(work.category, 'work');
  assert.equal(work.sub, '画图');

  const eat = todos.add('中午吃面', null, 'eat', '午餐');
  assert.equal(eat.category, 'eat');
  assert.equal(eat.sub, '午餐');

  // 非法分类回落 other；非法子分类丢弃
  const bad = todos.add('没有分类的待办', null, 'not-exist', '不存在子类');
  assert.equal(bad.category, 'other');
  assert.equal(bad.sub, '');

  // work 下不存在「吃饭」子分类 → 丢弃
  const wrongSub = todos.add('跨子分类待办', null, 'work', '午餐');
  assert.equal(wrongSub.category, 'work');
  assert.equal(wrongSub.sub, '');

  // 旧调用（两参）兼容：默认 other、无子分类
  const legacy = todos.add('旧数据待办', null);
  assert.equal(legacy.category, 'other');
  assert.equal(legacy.sub, '');

  assert.equal(normalizeCategory('game', '').category, 'game');
});

test('ipc：TODO_ADD 透传分类参数，app:getState 下发 TODO_CATEGORIES', async () => {
  const ipcMain = makeIpcMain();
  const { IPC, registerAll } = loadWithElectron('main/ipc.js', { ipcMain });
  const captured = [];
  const deps = {
    winMgr: { send: () => {} },
    store: makeStore(),
    files: { search: () => [], status: () => ({}), rebuild: async () => ({}), open: async () => {} },
    todos: {
      list: () => [],
      add: (title, dueAt, category, sub) => { captured.push({ title, dueAt, category, sub }); return {}; },
      toggle: () => ({}),
      remove: () => {}
    },
    ai: { chat: async () => ({}) }
  };
  registerAll(deps);
  await ipcMain.registry.get(IPC.TODO_ADD)({}, { title: '做表格', dueAt: null, category: 'work', sub: '表格' });
  assert.deepEqual(captured[0], { title: '做表格', dueAt: null, category: 'work', sub: '表格' });

  const state = await ipcMain.registry.get(IPC.APP_GET_STATE)({}, {});
  const cats = state.data.todoCategories;
  assert.ok(Array.isArray(cats) && cats.length >= 5, '分类定义必须下发渲染层');
  const work = cats.find((cat) => cat.id === 'work');
  assert.ok(work, '必须有工作分类');
  assert.ok(work.subs.includes('画图') && work.subs.includes('视频') && work.subs.includes('表格'),
    '工作子分类必须包含画图/视频/表格');
  for (const id of ['game', 'eat', 'rest']) {
    assert.ok(cats.some((cat) => cat.id === id), `必须包含用户要求的分类: ${id}`);
  }
});
