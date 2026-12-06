'use strict';

/**
 * Batch 0 / T-B0-6：渲染层大厅 / 房间页**真实执行**测试（最小 DOM 替身）。
 *
 * 目的：证明（不是"读代码推断"）
 *  - `pvp.enabled=false` → 联机入口**不创建任何节点**（单机零感知）；
 *  - 未配置中转 → 互联网（自建中转服务器）选项置灰 + 可操作提示「未配置中转服务器 · 可用 Tailscale/ZeroTier …」；
 *  - `pvp.hazardsSync=false` → 地牢选项置灰 + 提示「危险物同步未启用，地牢合作不可用」；
 *  - 全程**零 innerHTML / outerHTML 赋值**、**零 style 属性**（任何一次赋值都会被替身记录并判失败）；
 *  - 昵称 / 表情 / 提示文本全部走 `textContent`（含 `<script>` 的昵称不会被解析成节点）；
 *  - 表情 24 个、3 秒内连点只发 1 条（与主进程速率限制一致）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

/** 违规记录：任何 innerHTML / outerHTML 赋值、style 属性设置都会被记下来。 */
const violations = [];

/** 最小 DOM 元素替身。 */
function makeEl(tag, doc) {
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    children: [],
    attrs: {},
    listeners: {},
    _text: '',
    value: '',
    type: '',
    disabled: false,
    checked: false,
    maxLength: 0,
    placeholder: '',
    ownerDocument: doc || null,
    classList: { add() {}, remove() {} },
    appendChild(child) { node.children.push(child); return child; },
    prepend(child) { node.children.unshift(child); return child; },
    setAttribute(key, value) {
      if (key === 'style') violations.push({ op: 'style-attr', tag, value: String(value) });
      node.attrs[key] = String(value);
    },
    getAttribute(key) { return node.attrs[key]; },
    addEventListener(type, fn) {
      if (!node.listeners[type]) node.listeners[type] = [];
      node.listeners[type].push(fn);
    },
    removeEventListener() {},
    /** 触发事件（异步回调按 Promise 排空处理）。 */
    async click() {
      for (const fn of node.listeners.click || []) await fn();
    }
  };
  Object.defineProperty(node, 'textContent', {
    get() {
      return node._text + node.children.map((child) => child.textContent).join('');
    },
    set(value) {
      node._text = String(value);
      node.children = [];
    }
  });
  Object.defineProperty(node, 'innerHTML', {
    get() { return ''; },
    set(value) { violations.push({ op: 'innerHTML', tag, value: String(value) }); }
  });
  Object.defineProperty(node, 'outerHTML', {
    get() { return ''; },
    set(value) { violations.push({ op: 'outerHTML', tag, value: String(value) }); }
  });
  return node;
}

/** 最小 document 替身。 */
function makeDoc() {
  const doc = { createElement: (tag) => makeEl(tag, doc) };
  return doc;
}

/**
 * 安装全局 document 替身（`el()` 走全局 `document.createElement`）。
 * @returns {object} document 替身
 */
function installDoc() {
  const doc = { createElement: (tag) => makeEl(tag, doc) };
  globalThis.document = doc;
  return doc;
}

/** 深度收集文本。 */
function collectText(node, out = []) {
  out.push(node._text);
  for (const child of node.children) collectText(child, out);
  return out.filter(Boolean);
}

/** 深度查找满足条件的节点。 */
function findAll(node, predicate, out = []) {
  if (predicate(node)) out.push(node);
  for (const child of node.children) findAll(child, predicate, out);
  return out;
}

/** 假联机客户端。 */
function makeClient(config) {
  const listeners = [];
  const sent = [];
  return {
    state: 'idle',
    label: '未连接',
    room: null,
    sent,
    on(cb) { listeners.push(cb); return () => {}; },
    emit(evt) { for (const cb of listeners) cb(evt); },
    configGet: async () => ({ ok: true, data: config }),
    configSet: async () => ({ ok: true, data: config }),
    hostStart: async () => ({ ok: true, data: { roomCode: 'K7M2Q9', port: 45731 } }),
    join: async () => ({ ok: true, data: {} }),
    discover: async () => ({ ok: true, data: { rooms: [], degraded: false } }),
    send: async (t, d) => { sent.push({ t, d }); return { ok: true, data: { accepted: true, seq: sent.length } }; },
    leave: async () => ({ ok: true, data: { left: true } }),
    recordsGet: async () => ({ ok: true, data: { version: 1, matches: [], stats: {} } })
  };
}

const baseConfig = {
  serverUrl: '',
  nickname: '',
  lanPort: 45731,
  hasRelay: false,
  wsAvailable: true,
  enabled: true,
  flags: {
    enabled: true, thunderDeterministic: true, thunderTickWaves: true, hazardsSync: true,
    coopSettle: true, coopDowned: true, prediction: true, relayEnabled: true
  }
};

const importUrl = (rel) => pathToFileURL(path.resolve(__dirname, '..', rel)).href;

test('pvp.enabled=false → 联机入口不创建任何节点（单机零感知）', async () => {
  violations.length = 0;
  const { mountPvpEntry } = await import(importUrl('renderer/pvp/pvp-lobby.js'));
  const doc = installDoc();
  const root = makeEl('div', doc);
  const client = makeClient({ ...baseConfig, enabled: false, flags: { ...baseConfig.flags, enabled: false } });
  const result = await mountPvpEntry(root, { client });
  assert.equal(result.mounted, false);
  assert.equal(root.children.length, 0, '根节点不得被追加任何子节点');
  assert.equal(root.className, '', '不得给宿主节点加联机 class');
  assert.deepEqual(violations, [], '不得出现 innerHTML / style 违规');
});

test('未配置中转 → 互联网选项置灰 + 原文提示', async () => {
  violations.length = 0;
  const { mountPvpEntry, NO_RELAY_HINT, LAN_VPN_HINT } = await import(importUrl('renderer/pvp/pvp-lobby.js'));
  const doc = installDoc();
  const root = makeEl('div', doc);
  const client = makeClient({ ...baseConfig });
  const result = await mountPvpEntry(root, { client });
  assert.equal(result.mounted, true);

  const texts = collectText(root);
  assert.ok(texts.includes(NO_RELAY_HINT), `必须出现原文提示：${NO_RELAY_HINT}`);
  assert.equal(NO_RELAY_HINT, '未配置中转服务器 · 可用 Tailscale/ZeroTier 组虚拟局域网后填写主机地址（支持 100.x 内网地址）');
  assert.ok(texts.includes(LAN_VPN_HINT), `必须出现虚拟局域网直连提示：${LAN_VPN_HINT}`);

  const radios = findAll(root, (n) => n.tagName === 'INPUT' && n.type === 'radio');
  const relay = radios.find((n) => n.value === 'relay');
  const lan = radios.find((n) => n.value === 'lan');
  assert.ok(relay && lan, '必须同时存在局域网 / 互联网单选');
  assert.equal(relay.disabled, true, '未配置中转时互联网选项必须置灰');
  assert.equal(lan.disabled, false);
  assert.equal(lan.checked, true, '必须回落选中局域网');

  const codeInput = findAll(root, (n) => n.tagName === 'INPUT' && n.maxLength === 6)[0];
  assert.ok(codeInput, '必须存在房间码输入框');
  assert.equal(codeInput.disabled, true, '未配置中转时房间码输入必须置灰');
  assert.deepEqual(violations, []);
});

test('pvp.hazardsSync=false → 地牢选项置灰 + 明确提示（不降级为弹幕不同步）', async () => {
  violations.length = 0;
  const { mountPvpEntry, HAZARDS_OFF_HINT } = await import(importUrl('renderer/pvp/pvp-lobby.js'));
  const doc = installDoc();
  const root = makeEl('div', doc);
  const client = makeClient({ ...baseConfig, flags: { ...baseConfig.flags, hazardsSync: false } });
  await mountPvpEntry(root, { client });

  const texts = collectText(root);
  assert.ok(texts.includes(HAZARDS_OFF_HINT), `必须出现提示：${HAZARDS_OFF_HINT}`);
  const options = findAll(root, (n) => n.tagName === 'OPTION');
  const dungeon = options.find((n) => n.value === 'dungeon');
  assert.ok(dungeon, '必须存在地牢选项');
  assert.equal(dungeon.disabled, true, 'hazardsSync 关闭时地牢必须置灰');
  const select = findAll(root, (n) => n.tagName === 'SELECT')[0];
  assert.notEqual(select.value, 'dungeon', '不得停留在已禁用的地牢选项');
  assert.deepEqual(violations, []);
});

test('ws 缺失 → 建房 / 扫描 / 加入置灰并提示', async () => {
  const { mountPvpEntry } = await import(importUrl('renderer/pvp/pvp-lobby.js'));
  const doc = installDoc();
  const root = makeEl('div', doc);
  const client = makeClient({ ...baseConfig, wsAvailable: false });
  await mountPvpEntry(root, { client });
  const texts = collectText(root);
  assert.ok(texts.includes('联机模块不可用（缺少依赖）'), '必须提示缺少依赖');
  const buttons = findAll(root, (n) => n.tagName === 'BUTTON');
  const host = buttons.find((n) => n._text === '创建房间');
  assert.ok(host, '必须存在创建房间按钮');
  assert.equal(host.disabled, true, 'ws 缺失时建房必须置灰');
});

test('昵称 / 提示文本一律 textContent：<script> 不会被解析成节点', async () => {
  violations.length = 0;
  const { mountLobby } = await import(importUrl('renderer/pvp/pvp-lobby.js'));
  const doc = installDoc();
  const root = makeEl('div', doc);
  const client = makeClient({ ...baseConfig, nickname: '<script>alert(1)</script>' });
  const handle = mountLobby(root, { client });
  await new Promise((resolve) => { setImmediate(resolve); });
  const nickInput = findAll(root, (n) => n.tagName === 'INPUT' && n.maxLength === 12)[0];
  assert.ok(nickInput, '必须存在昵称输入框');
  assert.equal(nickInput.value, '<script>alert(1)</script>', '昵称只能作为纯文本值');
  // 没有任何 SCRIPT 节点被创建。
  assert.equal(findAll(root, (n) => n.tagName === 'SCRIPT').length, 0);
  assert.deepEqual(violations, [], '不得出现 innerHTML / style 违规');
  handle.destroy();
});

test('房间页：24 个表情、3 秒内连点只发 1 条、表情只渲染 emoji', async () => {
  violations.length = 0;
  const { mountRoom, EMOTE_MIN_INTERVAL_MS } = await import(importUrl('renderer/pvp/pvp-room.js'));
  const { EMOTES } = await import(importUrl('renderer/pvp/emotes.js'));
  assert.equal(EMOTES.length, 24);
  assert.equal(EMOTE_MIN_INTERVAL_MS, 3000);

  const doc = installDoc();
  const root = makeEl('div', doc);
  const client = makeClient({ ...baseConfig });
  client.room = { code: 'K7M2Q9', game: 'xiangqi', mode: 'duel', params: {}, hostNick: '房主', guestNick: '客机' };
  mountRoom(root, { client, role: 'host' });

  const buttons = findAll(root, (n) => n.tagName === 'BUTTON' && String(n.className).includes('pvp-emote'));
  assert.equal(buttons.length, 24, '必须渲染 24 个表情按钮');

  await buttons[3].click();
  await buttons[4].click();
  const emotes = client.sent.filter((m) => m.t === 'emote');
  assert.equal(emotes.length, 1, '3 秒内连点只允许发出 1 条');
  assert.equal(emotes[0].d.id, 3);
  assert.deepEqual(Object.keys(emotes[0].d), ['id'], '表情只允许携带 id，不得带文本');

  // 收到对端表情 → 只写 textContent。
  client.emit({ type: 'msg', env: { t: 'emote', d: { id: 5 } } });
  const bubble = findAll(root, (n) => String(n.className).includes('pvp-bubble'))[0];
  assert.equal(bubble.textContent, EMOTES[5]);
  assert.deepEqual(violations, [], '不得出现 innerHTML / style 违规');
});

test('房间页：成员昵称走 textContent（不解析 HTML）', async () => {
  violations.length = 0;
  const { mountRoom } = await import(importUrl('renderer/pvp/pvp-room.js'));
  const doc = installDoc();
  const root = makeEl('div', doc);
  const client = makeClient({ ...baseConfig });
  client.room = {
    code: 'K7M2Q9', game: 'xiangqi', mode: 'duel', params: {},
    hostNick: '<img src=x onerror=alert(1)>', guestNick: '客机'
  };
  mountRoom(root, { client, role: 'guest' });
  const member = findAll(root, (n) => String(n.className).includes('pvp-member'))[0];
  assert.ok(member.textContent.includes('<img src=x onerror=alert(1)>'), '昵称必须是纯文本');
  assert.equal(findAll(root, (n) => n.tagName === 'IMG').length, 0, '不得创建 IMG 节点');
  assert.deepEqual(violations, []);
});
