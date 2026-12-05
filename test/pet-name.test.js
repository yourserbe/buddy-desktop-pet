'use strict';

/**
 * 桌宠自称回归：皮肤→显示名映射、面板/气泡文案、本地规则与 AI 降级，
 * 以及宠物窗启动气泡的时序（名字必须等持久化形象加载完才生成）。
 *
 * renderer/shared/ui.js 与 pet.js 是浏览器 ESM，Node CJS 无法直接 require；
 * 沿用项目既有做法：读源码、去掉 export 关键字（或替换静态 import 行），
 * 再用 new Function 注入最小 DOM / window 桩求值，只断言纯数据与真实行为。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const UI_SOURCE = fs.readFileSync(path.join(ROOT, 'renderer/shared/ui.js'), 'utf8');
const PET_SOURCE = fs.readFileSync(path.join(ROOT, 'renderer/pet/pet.js'), 'utf8');
const PANEL_HTML = fs.readFileSync(path.join(ROOT, 'renderer/panel/panel.html'), 'utf8');
const PANEL_JS = fs.readFileSync(path.join(ROOT, 'renderer/panel/panel.js'), 'utf8');
const CHAT_JS = fs.readFileSync(path.join(ROOT, 'renderer/panel/chat.js'), 'utf8');
const constants = require('../main/constants');
const rules = require('../main/rules');
const ai = require('../main/ai');

/** 在纯 Node 环境加载 ui.js 的全部导出。 @returns {object} ui 导出 */
function loadUi() {
  const body = UI_SOURCE.replace(/^export\s+/gm, '')
    + '\nreturn { STRINGS, SKIN_NAMES, DEFAULT_PET_NAME, petNameFor, fillPetName,'
    + ' petWelcome, chatTitle, chatWelcome, chatDropHint, escapeHtml, randomPick, unwrap, $, $$ };';
  return new Function(body)();
}

const ui = loadUi();
const EXPECTED = Object.freeze({
  'rich-cat': '暴富喵',
  'scientist-cat': '物理喵',
  'steampunk-cat': '蒸汽喵',
  'naiwa-frog': '奶蛙',
  'xiaofeiyu': '小肥鱼'
});

/** 在 electron 桩下重新加载主进程模块，避免 require.cache 串扰。 */
function loadWithElectron(relativePath, electronMock) {
  const resolved = require.resolve(path.join(ROOT, relativePath));
  delete require.cache[resolved];
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return require(resolved);
  } finally {
    Module._load = originalLoad;
  }
}

// ───────────────────────── 1. 映射与文案 ─────────────────────────

test('皮肤→显示名：五名齐全且与 panel.html 卡片文字逐字一致', () => {
  assert.deepEqual({ ...ui.SKIN_NAMES }, EXPECTED);
  assert.deepEqual({ ...constants.SKIN_NAMES }, EXPECTED);
  const cards = {};
  for (const match of PANEL_HTML.matchAll(/<button[^>]*data-skin="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)) {
    const label = match[2].match(/<span>([^<]+)<\/span>/);
    assert.ok(label, `皮肤卡片 ${match[1]} 缺少显示名`);
    cards[match[1]] = label[1].trim();
  }
  assert.equal(Object.keys(cards).length, 5, '面板应有五张皮肤卡片');
  assert.deepEqual(cards, EXPECTED, '卡片显示名必须与映射完全一致');
});

test('主/渲染两侧映射逐字一致；未知皮肤 / 3D / 原型键均回退 Buddy', () => {
  assert.deepEqual({ ...constants.SKIN_NAMES }, { ...ui.SKIN_NAMES }, '两侧映射不得漂移');
  assert.equal(constants.DEFAULT_PET_NAME, ui.DEFAULT_PET_NAME);
  assert.equal(constants.DEFAULT_PET_NAME, 'Buddy');
  const invalid = [
    null, undefined, {}, 'naiwa-frog',
    { type: '3d', skin: 'naiwa-frog', model: '' },
    { type: '4d', skin: 'rich-cat' },
    { type: '2d', skin: 'not-a-skin' },
    { type: '2d', skin: 'constructor' },
    { type: '2d', skin: '__proto__' },
    { type: '2d', skin: 'user:11111111-1111-1111-1111-111111111111' },
    { type: '2d' }
  ];
  for (const config of invalid) {
    const main = constants.petNameFor(config);
    const rendered = ui.petNameFor(config);
    assert.equal(main, 'Buddy', `主进程 ${JSON.stringify(config)} 应回退 Buddy`);
    assert.equal(rendered, main, '两侧解析结果必须一致');
  }
  for (const skin of constants.SKINS) {
    const appearance = { type: '2d', skin, model: '' };
    assert.equal(constants.petNameFor(appearance), ui.petNameFor(appearance));
    assert.equal(ui.petNameFor(appearance), EXPECTED[skin]);
  }
});

test('改名解析：petNameFor 第二参主/渲染双端一致，1 参行为完全不变', () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const appearance = { type: '2d', skin: `user:${id}`, model: '' };
  const roles = [{ id, name: '自家猫主子' }, { id: 'other', name: '别的角色' }];

  // 2 参：主进程按 UserRole[] 解析真名；渲染层消费已解析好的字符串。
  assert.equal(constants.petNameFor(appearance, roles), '自家猫主子');
  assert.equal(ui.petNameFor(appearance, '自家猫主子'), '自家猫主子');
  assert.equal(constants.petNameFor(appearance, roles), ui.petNameFor(appearance, '自家猫主子'));

  // 1 参旧行为零改动：user: 仍回 Buddy。
  assert.equal(constants.petNameFor(appearance), 'Buddy');
  assert.equal(ui.petNameFor(appearance), 'Buddy');

  // 找不到 / 空名字 / 原型键一律回落 Buddy。
  assert.equal(constants.petNameFor(appearance, [{ id: 'nope', name: 'X' }]), 'Buddy');
  assert.equal(constants.petNameFor(appearance, [{ id: '__proto__', name: '注入' }]), 'Buddy',
    '原型键作为 id 不得命中真实角色');
  assert.equal(ui.petNameFor(appearance, ''), 'Buddy');
  assert.equal(ui.petNameFor(appearance, null), 'Buddy');

  // 3D 不受第二参影响。
  const threeD = { type: '3d', skin: `user:${id}` };
  assert.equal(constants.petNameFor(threeD, roles), 'Buddy');
  assert.equal(ui.petNameFor(threeD, '自家猫主子'), 'Buddy');
});

test('PET_WELCOME / CHAT_TITLE / CHAT_WELCOME 按皮肤生成，语气与默认文案不变', () => {
  for (const skin of constants.SKINS) {
    const name = ui.petNameFor({ type: '2d', skin });
    assert.equal(ui.petWelcome(name), `嗨，我是 ${name}！点我一下试试～`);
    assert.equal(ui.chatTitle(name), `和 ${name} 聊天`);
    assert.equal(ui.chatWelcome(name), `嗨！我是 ${name}。没有配置密钥也能和我聊天哦～`);
    assert.equal(ui.chatDropHint(name), `松开就把文件交给 ${name}`);
  }
  for (const key of ['PET_WELCOME', 'CHAT_TITLE', 'CHAT_WELCOME', 'CHAT_DROP_HINT']) {
    assert.ok(ui.STRINGS[key].includes('{NAME}'), `${key} 必须是可填充模板`);
    assert.ok(!ui.STRINGS[key].includes('Buddy'), `${key} 不得写死 Buddy`);
  }
  // 3D / 未知皮肤 / 空名字都必须回退，且语气与旧版一致。
  assert.equal(ui.petWelcome(ui.petNameFor({ type: '3d', skin: 'naiwa-frog' })),
    '嗨，我是 Buddy！点我一下试试～');
  assert.equal(ui.chatWelcome(ui.petNameFor({ type: '2d', skin: 'unknown' })),
    '嗨！我是 Buddy。没有配置密钥也能和我聊天哦～');
  assert.equal(ui.chatTitle(), '和 Buddy 聊天');
  assert.equal(ui.fillPetName('我是 {NAME}', ''), '我是 Buddy');
  assert.equal(ui.fillPetName('我是 {NAME}', null), '我是 Buddy');
});

// ───────────────────────── 2. 本地规则台词 ─────────────────────────

test('本地规则：默认名保持原池，按皮肤在组装层注入名字且 WorkBuddy 不被误伤', () => {
  assert.equal(rules.DEFAULT_NAME, 'Buddy');
  assert.equal(rules.buildReplyPool(), rules.REPLY_POOL);
  assert.equal(rules.buildReplyPool('Buddy'), rules.REPLY_POOL);
  assert.equal(rules.buildReplyPool(''), rules.REPLY_POOL);
  assert.equal(rules.buildReplyPool(null), rules.REPLY_POOL);

  const pool = rules.buildReplyPool('奶蛙');
  assert.equal(pool.fallback, rules.REPLY_POOL.fallback, '不含自称的池必须共享引用');
  assert.equal(pool.capability, rules.REPLY_POOL.capability);
  for (const line of pool.selfIntro) {
    assert.match(line, /奶蛙/);
    assert.ok(!/\bBuddy\b/.test(line), `自我介绍不应残留独立 Buddy：${line}`);
  }
  assert.ok(pool.selfIntro.some((line) => line.includes('WorkBuddy')), '产品名 WorkBuddy 必须原样保留');
  assert.match(pool.greeting[2], /嘿！奶蛙 在线/);

  assert.ok(pool.selfIntro.includes(rules.reply('你是谁', 1000, '奶蛙')));
  assert.ok(pool.greeting.includes(rules.reply('你好', 1000, '奶蛙')));
  assert.match(rules.reply('自我介绍', 1000, '蒸汽喵'), /蒸汽喵/);
  assert.equal(rules.reply('你好', 1000, '奶蛙'), rules.reply('你好', 2000, '奶蛙'),
    '注入名字后仍需稳定可复现');

  // 旧行为：不传名字时回复必须仍来自原始池（不许破坏既有断言）。
  assert.ok(rules.REPLY_POOL.selfIntro.includes(rules.reply('你是谁')));
  assert.ok(rules.REPLY_POOL.greeting.includes(rules.reply('你好')));
});

test('组装层：handleChat 从 store 读 appearance 注入本地规则与 AI 配置', async () => {
  const { handleChat } = loadWithElectron('main/ipc.js', {
    ipcMain: { handle() {}, removeHandler() {} }
  });
  const makeDeps = (appearance, aiCalls) => ({
    store: {
      getSettings: () => ({
        ai: { apiKey: '', model: '', baseUrl: '', timeoutMs: 100 },
        appearance
      })
    },
    files: { search: () => [] },
    ai: {
      chat: async (text, cfg) => {
        aiCalls.push({ text, cfg });
        return { reply: 'AI', usedAI: true, kind: 'text' };
      }
    }
  });

  const frog = await handleChat('你是谁', makeDeps({ type: '2d', skin: 'naiwa-frog', model: '' }, []));
  assert.equal(frog.usedAI, false);
  assert.match(frog.reply, /奶蛙/);
  assert.ok(!/\bBuddy\b/.test(frog.reply), '本地自我介绍不得残留独立 Buddy');

  const threeD = await handleChat('你是谁', makeDeps({ type: '3d', skin: 'naiwa-frog', model: '' }, []));
  assert.ok(rules.REPLY_POOL.selfIntro.includes(threeD.reply), '3D 应回退 Buddy 原始池');

  const aiCalls = [];
  const deps = makeDeps({ type: '2d', skin: 'steampunk-cat', model: '' }, aiCalls);
  deps.store.getSettings = () => ({
    ai: { apiKey: 'sk-test', model: 'm', baseUrl: '', timeoutMs: 100 },
    appearance: { type: '2d', skin: 'steampunk-cat', model: '' }
  });
  await handleChat('我好累', deps);
  assert.equal(aiCalls.length, 1);
  assert.equal(aiCalls[0].cfg.petName, '蒸汽喵', 'AI 配置须带上当前自称');
});

test('AI 模式：system prompt 与降级回复按皮肤注入自称，默认保持原固定文案', async () => {
  const ORIGINAL = '你是 WorkBuddy 的桌面宠物 Buddy，性格可爱友好、简明幽默。请用中文回答，控制在 120 字以内。';
  assert.equal(ai.SYSTEM_PROMPT, ORIGINAL);
  assert.equal(ai.systemPromptFor(), ai.SYSTEM_PROMPT);
  assert.equal(ai.systemPromptFor(''), ai.SYSTEM_PROMPT);
  const personalized = ai.systemPromptFor('奶蛙');
  assert.equal(personalized,
    '你是 WorkBuddy 的桌面宠物 奶蛙，性格可爱友好、简明幽默。请用中文回答，控制在 120 字以内。');
  assert.ok(personalized.includes('WorkBuddy'), '产品名不得被替换');

  // 智能化升级增量：生产链路改用 smart prompt；旧 SYSTEM_PROMPT 仅作兼容导出（上方断言原样保留）。
  assert.equal(ai.buildRequestBody('你好', { model: 'm', petName: '奶蛙' }).messages[0].content,
    ai.smartSystemPromptFor('奶蛙'));
  assert.equal(ai.buildRequestBody('你好', { model: 'm' }).messages[0].content,
    ai.smartSystemPromptFor());

  // U01④：新 prompt 必须包含「结论先行 / 80 字 / 我不确定」三类约束，且不含旧卖萌话术。
  const smart = ai.smartSystemPromptFor('奶蛙');
  assert.ok(smart.includes('结论先行'), '新 prompt 缺少结论先行约束');
  assert.ok(smart.includes('80 字'), '新 prompt 缺少长度自律约束');
  assert.ok(smart.includes('我不确定'), '新 prompt 缺少诚实边界约束');
  assert.ok(!smart.includes('可爱友好'), '新 prompt 不得保留旧卖萌话术');
  assert.ok(smart.includes('奶蛙'), '新 prompt 必须注入自称');
  assert.ok(!smart.includes('{NAME}') && !smart.includes('{STYLE_HINT}') && !smart.includes('{INTENT_HINT}'),
    '模板占位符必须全部替换');

  // U09：简洁/详细两种风格产出不同 system 文案，但不改变请求体结构与消息数。
  const concise = ai.smartSystemPromptFor('奶蛙', { replyStyle: 'concise', intent: 'knowledge' });
  const detailed = ai.smartSystemPromptFor('奶蛙', { replyStyle: 'detailed', intent: 'knowledge' });
  assert.notEqual(concise, detailed);
  assert.ok(detailed.includes('200 字'), '详细模式应放宽字数上限');
  const conciseBody = ai.buildRequestBody('你好', { model: 'm', petName: '奶蛙', replyStyle: 'concise', intent: 'web' });
  assert.equal(conciseBody.messages.length, 2, '意图策略不得追加消息');
  assert.ok(conciseBody.messages[0].content.includes('意图=联网'));
  assert.deepEqual(Object.keys(conciseBody).sort(), ['max_tokens', 'messages', 'model', 'temperature']);
  assert.equal(conciseBody.temperature, 0.5);

  assert.match(ai.fallbackTurn('你是谁', 'no_key', '奶蛙').reply, /奶蛙/);
  assert.equal(ai.fallbackTurn('你是谁', 'no_key').reply, rules.reply('你是谁'), '默认降级行为不变');

  const turn = await ai.chat('你是谁', { apiKey: '', petName: '物理喵' });
  assert.equal(turn.fallbackReason, 'no_key');
  assert.match(turn.reply, /物理喵/);
});

// ───────────────────────── 3. 宠物窗启动气泡时序 ─────────────────────────

/** 极简 DOM 元素桩：只需 classList / 属性 / 文本。 @returns {object} 元素桩 */
function makeEl() {
  const classes = new Set();
  const attrs = new Map();
  return {
    className: '',
    dataset: {},
    textContent: '',
    onerror: null,
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name)
    },
    addEventListener() {},
    setAttribute: (name, value) => attrs.set(name, String(value)),
    getAttribute: (name) => (attrs.has(name) ? attrs.get(name) : null),
    removeAttribute: (name) => attrs.delete(name),
    setPointerCapture() {},
    releasePointerCapture() {}
  };
}

/**
 * 真实执行 pet.js 顶层代码；getState 可挂起以验证启动时序。
 * @param {object} appearance 持久化形象
 * @param {boolean} [defer] 是否延迟 resolve getState
 * @returns {{bubble: object, resolveState: Function|null, appearanceChanged: Function}} 句柄
 */
function runPet(appearance, defer = false) {
  const importLine = /^import\s*\{[^}]*\}\s*from\s*['"]\.\.\/shared\/ui\.js['"]\s*;?/m;
  assert.ok(importLine.test(PET_SOURCE), 'pet.js 静态 import 行未找到，行为设施需要更新');
  const transformed = PET_SOURCE
    .replace(importLine, () => 'const { $, $$, STRINGS, randomPick, unwrap, DEFAULT_PET_NAME, petNameFor, petWelcome } = __qaUi;')
    .replace(/import\(\s*['"]\.\/buddy3d\.js['"]\s*\)/, () => '__qaImport3D()');

  const els = {
    '#bubble': makeEl(), '#buddy': makeEl(), '.buddy-shell': makeEl(),
    '#buddy-img': makeEl(), '#buddy-3d': makeEl(), '#buddy-loading': makeEl()
  };
  const documentStub = {
    querySelector: (selector) => els[selector] || null,
    querySelectorAll: () => [],
    body: makeEl(),
    addEventListener() {}
  };
  let resolveState = null;
  const statePromise = defer
    ? new Promise((resolve) => { resolveState = resolve; })
    : Promise.resolve({ ok: true, data: { settings: { appearance } } });
  let appearanceChanged = null;
  const api = {
    getState: () => statePromise,
    dragStart: () => Promise.resolve({ ok: true }),
    dragEnd: () => Promise.resolve({ ok: true, data: { snapped: false } }),
    restore: () => Promise.resolve({ ok: true }),
    openPanel: () => Promise.resolve({ ok: true }),
    docShare: () => Promise.resolve({ ok: true }),
    onRemind() {},
    onPetEmote() {},
    onAppearanceChanged: (fn) => { appearanceChanged = fn; }
  };
  const windowStub = { buddyAPI: api, addEventListener() {} };
  // ui.js 的 $ / $$ 默认参数绑定的是其自身闭包里的全局 document，
  // 这里换成绑定到本次 DOM 桩的实现，其余导出全部使用真实模块。
  const petUi = Object.assign({}, ui, {
    $: (selector) => documentStub.querySelector(selector),
    $$: () => []
  });
  const run = new Function(
    'document', 'window', 'Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    '__qaUi', '__qaImport3D', transformed
  );
  // 3D 动态 import 挂起，避免异步失败回退覆盖刚生成的欢迎气泡。
  run(documentStub, windowStub, Date, () => 1, () => {}, () => 1, () => {},
    petUi, () => new Promise(() => {}));
  return {
    bubble: els['#bubble'],
    resolveState,
    appearanceChanged: (payload) => appearanceChanged(payload)
  };
}

test('启动气泡：必须等 getState 加载完持久化形象后才出现，名字与实际皮肤一致', async () => {
  const h = runPet({ type: '2d', skin: 'naiwa-frog', model: '' }, true);
  assert.equal(h.bubble.textContent, '', '持久化形象加载前不得先弹出固定 Buddy 气泡');
  h.resolveState({ ok: true, data: { settings: { appearance: { type: '2d', skin: 'naiwa-frog', model: '' } } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.bubble.textContent, '嗨，我是 奶蛙！点我一下试试～');
});

test('启动气泡：四套立绘各自的名字、3D 回退 Buddy', async () => {
  for (const [skin, name] of Object.entries(EXPECTED)) {
    const h = runPet({ type: '2d', skin, model: '' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.bubble.textContent, `嗨，我是 ${name}！点我一下试试～`, `${skin} 气泡名字`);
  }
  const threeD = runPet({ type: '3d', skin: 'naiwa-frog', model: '' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(threeD.bubble.textContent, '嗨，我是 Buddy！点我一下试试～');
});

test('换肤即时生效：欢迎气泡显示中原地改用新名字，不留旧称呼', async () => {
  const h = runPet({ type: '2d', skin: 'naiwa-frog', model: '' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.bubble.textContent, '嗨，我是 奶蛙！点我一下试试～');
  h.appearanceChanged({ type: '2d', skin: 'rich-cat', model: '' });
  assert.equal(h.bubble.textContent, '嗨，我是 暴富喵！点我一下试试～');
  h.appearanceChanged({ type: '3d', skin: 'rich-cat', model: '' });
  assert.equal(h.bubble.textContent, '嗨，我是 Buddy！点我一下试试～');
});

// ───────────────────────── 4. 面板接线 ─────────────────────────

test('面板接线：静态标题不再写死 Buddy，聊天视图支持按形象刷新欢迎语', () => {
  assert.ok(!PANEL_HTML.includes('和 Buddy 聊天'), '面板标题静态文案不得写死 Buddy');
  assert.ok(!PANEL_HTML.includes('松开就把文件交给 Buddy'), '拖放提示不得写死 Buddy');
  assert.ok(!PET_SOURCE.includes('showBubble(STRINGS.PET_WELCOME'),
    '启动气泡不得在 getState 回调外同步生成');
  assert.match(PANEL_JS, /onAppearanceChanged/, '面板必须监听换肤广播');
  assert.match(PANEL_JS, /applyPetName/);
  assert.match(PANEL_JS, /chatTitle\(/);
  assert.match(CHAT_JS, /return \{ activate, setPetName \}/, '聊天视图须暴露 setPetName');
  assert.match(CHAT_JS, /chatWelcome\(currentPetName\)/);
  assert.ok(!CHAT_JS.includes('STRINGS.CHAT_WELCOME'), '欢迎语不得再直接取固定字符串');
});

// ───────────────────────── 5. 决策 C：面板名字单一事实源 ─────────────────────────

/**
 * 真实执行 panel.js 顶层代码，注入 chat/todo/settings 视图桩与 DOM 桩。
 * getState 可延迟，用来验证「先名字就绪、再切视图」的时序。
 * @param {object|null} appearance getState 返回的持久化形象
 * @param {boolean} [defer] 是否挂起 getState
 */
function runPanel(appearance, defer = false) {
  /** makeEl 的 classList 只有 add/remove/contains，这里补 panel.js 用到的 toggle。 */
  const withToggle = (el) => {
    el.classList.toggle = (name, on) => {
      if (on) el.classList.add(name);
      else el.classList.remove(name);
    };
    return el;
  };
  const titleEl = withToggle(makeEl());
  titleEl.textContent = '聊天';
  const closeEl = withToggle(makeEl());
  const tabButtons = ['chat', 'todo', 'settings'].map((view) => {
    const el = withToggle(makeEl());
    el.dataset.view = view;
    return el;
  });
  const viewEls = ['chat', 'todo', 'settings'].map((view) => {
    const el = withToggle(makeEl());
    el.dataset.view = view;
    return el;
  });
  const $ = (selector) => (selector === '#panel-title' ? titleEl
    : selector === '#close-panel' ? closeEl : null);
  const $$ = (selector) => (selector === '.tab-btn' ? tabButtons
    : selector === '.view' ? viewEls : []);

  const chatState = { activated: 0, names: [] };
  const chatView = {
    activate: () => { chatState.activated += 1; },
    setPetName: (name) => { chatState.names.push(name); }
  };
  const plainView = { activate() {} };
  const importLine = /^import \{[^}]*\} from '\.\.\/shared\/ui\.js';/m;
  assert.ok(importLine.test(PANEL_JS), 'panel.js 的 ui.js 静态 import 行未找到');
  const transformed = PANEL_JS
    .replace(importLine, () => 'const { $, $$, STRINGS, unwrap, DEFAULT_PET_NAME, petNameFor, chatTitle } = __qaUi;')
    .replace(/^import \{ initChat \} from '\.\/chat\.js';/m, 'const { initChat } = __qaChat;')
    .replace(/^import \{ initTodo \} from '\.\/todo\.js';/m, 'const { initTodo } = __qaTodo;')
    .replace(/^import \{ initSettings \} from '\.\/settings\.js';/m, 'const { initSettings } = __qaSettings;')
    .replace(/^import \{ initWallpaper \} from '\.\/wallpaper-panel\.js';/m, 'const { initWallpaper } = __qaWallpaper;')
    .replace(/^import \{ initMusic \} from '\.\/music\.js';/m, 'const { initMusic } = __qaMusic;')
    .replace(/^import \{ initApps \} from '\.\/apps\.js';/m, 'const { initApps } = __qaApps;')
    .replace(/^import \{ initRole \} from '\.\/role-app\.js';/m, 'const { initRole } = __qaRole;');

  let resolveState = null;
  const statePromise = defer
    ? new Promise((resolve) => { resolveState = resolve; })
    : Promise.resolve({ ok: true, data: { settings: { appearance } } });
  let appearanceChanged = null;
  let panelView = null;
  const windowStub = {
    location: { search: '?view=chat' },
    buddyAPI: {
      getState: () => statePromise,
      onPanelView: (fn) => { panelView = fn; },
      onAppearanceChanged: (fn) => { appearanceChanged = fn; }
    }
  };
  const uiPatch = Object.assign({}, ui, { $, $$ });
  const run = new Function('window', '__qaUi', '__qaChat', '__qaTodo', '__qaSettings', '__qaWallpaper', '__qaMusic', '__qaApps', '__qaRole', transformed);
  run(
    windowStub,
    uiPatch,
    { initChat: () => chatView },
    { initTodo: () => plainView },
    { initSettings: () => plainView },
    { initWallpaper: () => plainView },
    { initMusic: () => plainView },
    { initApps: () => plainView }, { initRole: () => plainView }
  );
  return {
    titleEl,
    chatState,
    resolveState: (value) => resolveState && resolveState(value),
    appearanceChanged: (payload) => appearanceChanged && appearanceChanged(payload),
    reopen: (view) => panelView && panelView({ view })
  };
}

test('决策 C 源码约束：panel 单一事实源、chat 不再自行解析名字', () => {
  assert.match(PANEL_JS, /nameReady/, 'panel.js 必须引入 nameReady');
  assert.match(PANEL_JS, /nameReady\.then\(\(\) => setView/, '必须等名字就绪后再切视图');
  assert.match(PANEL_JS, /views\.chat\.setPetName\(currentPetName\)/, '切到 chat 后必须回灌同一份名字');
  assert.ok(!CHAT_JS.includes('petNameFor'), 'chat.js 不得再调用 petNameFor');
  assert.ok(!/setPetName\(petNameFor/.test(CHAT_JS), 'chat.js 不得在 getState 回调里解析名字');
});

test('决策 C 时序：getState 挂起时不切视图，就绪后标题/欢迎语/拖放提示同名', async () => {
  const h = runPanel({ type: '2d', skin: 'rich-cat', model: '' }, true);
  assert.equal(h.chatState.activated, 0, '名字就绪前不得激活聊天视图');
  assert.equal(h.titleEl.textContent, '聊天');

  h.resolveState({ ok: true, data: { settings: { appearance: { type: '2d', skin: 'rich-cat', model: '' } } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.chatState.activated, 1);
  assert.equal(h.titleEl.textContent, '和 暴富喵 聊天');
  assert.equal(h.chatState.names[h.chatState.names.length - 1], '暴富喵');

  // 面板常驻时换肤：标题与聊天副本必须由同一次 applyPetName 同步刷新。
  h.appearanceChanged({ type: '2d', skin: 'naiwa-frog', model: '' });
  assert.equal(h.titleEl.textContent, '和 奶蛙 聊天');
  assert.equal(h.chatState.names[h.chatState.names.length - 1], '奶蛙');
});

test('决策 C 重开：面板关闭期间换肤，重开后标题与欢迎语同为最新名且无旧名残留', async () => {
  // 面板关闭期间的换肤持久化到主进程；重开等于重新执行 panel.js 并读到新 skin。
  const h = runPanel({ type: '2d', skin: 'naiwa-frog', model: '' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.titleEl.textContent, '和 奶蛙 聊天');
  assert.ok(!h.titleEl.textContent.includes('暴富喵'), '不得残留旧名');
  assert.equal(h.chatState.names[h.chatState.names.length - 1], '奶蛙');

  // 3D / user: 自定义角色统一 Buddy，且三者一致。
  const threeD = runPanel({ type: '3d', skin: 'naiwa-frog', model: '' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(threeD.titleEl.textContent, '和 Buddy 聊天');
  assert.equal(threeD.chatState.names[threeD.chatState.names.length - 1], 'Buddy');

  const custom = runPanel({ type: '2d', skin: 'user:12345678-1234-1234-1234-123456789abc', model: '' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(custom.titleEl.textContent, '和 Buddy 聊天');
  assert.equal(custom.chatState.names[custom.chatState.names.length - 1], 'Buddy');
});
