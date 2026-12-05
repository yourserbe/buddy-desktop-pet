'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStore, FILE_KEYS } = require('../main/store');
const { DEFAULT_TIMEOUT_MS, DEFAULT_STYLE3D, STYLE3D_IDS } = require('../main/constants');

/** @returns {string} 临时目录 */
function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-store-test-'));
}

test('读写 JSON 数据并返回默认值', () => {
  const root = makeTempDir();
  try {
    const store = createStore(root);
    assert.deepEqual(store.read('todos', []), []);
    store.write('todos', [{ id: '1', title: '测试' }]);
    assert.deepEqual(store.read('todos', []), [{ id: '1', title: '测试' }]);
    assert.throws(() => store.read('unknown-key', null), /未知的存储键/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('原子写入后不残留 tmp 文件', () => {
  const root = makeTempDir();
  try {
    const store = createStore(root);
    store.write('index', { version: 1, entries: [] });
    store.write('index', { version: 2, entries: [] });
    assert.equal(fs.existsSync(path.join(root, `${FILE_KEYS.index}.tmp`)), false);
    assert.equal(store.read('index', null).version, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('设置与默认值深合并、索引目录校验', () => {
  const root = makeTempDir();
  try {
    const store = createStore(root);
    const defaults = store.getSettings();
    assert.equal(defaults.ai.baseUrl, '');
    assert.equal(defaults.ai.timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(defaults.indexDirs.length, 3);
    assert.equal(defaults.general.reminderEnabled, true);

    const updated = store.setSettings({
      ai: { model: 'gpt-4o-mini' },
      general: { reminderEnabled: false },
      indexDirs: ['/tmp/a']
    });
    assert.equal(updated.ai.model, 'gpt-4o-mini');
    assert.equal(updated.ai.timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(updated.general.reminderEnabled, false);
    assert.deepEqual(updated.indexDirs, ['/tmp/a']);
    assert.throws(() => store.setSettings({ indexDirs: 'not-array' }), /数组/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('3D 款式归一化：旧配置缺字段补默认，非法值回落', () => {
  const root = makeTempDir();
  try {
    const store = createStore(root);
    assert.equal(store.getSettings().appearance.style3d, DEFAULT_STYLE3D);

    // 模拟旧配置：完全没有 style3d 字段。
    fs.writeFileSync(path.join(root, FILE_KEYS.settings), JSON.stringify({
      appearance: { type: '3d', skin: 'rich-cat', model: '' }
    }), 'utf8');
    assert.equal(createStore(root).getSettings().appearance.style3d, 'vanguard-blue');

    // 写入合法款式并重启仍在。
    store.setSettings({ appearance: { style3d: 'strike-red' } });
    assert.equal(store.getSettings().appearance.style3d, 'strike-red');
    assert.equal(createStore(root).getSettings().appearance.style3d, 'strike-red');

    // 非法值在 store 层再收敛一次（IPC 层已拒绝）。
    store.setSettings({ appearance: { style3d: 'not-a-mech' } });
    assert.equal(store.getSettings().appearance.style3d, 'strike-red');
    assert.equal(STYLE3D_IDS.length, 4);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('密钥脱敏：完整 Key 不出现在返回值中', () => {
  const root = makeTempDir();
  try {
    const store = createStore(root);
    store.setSettings({ ai: { apiKey: 'sk-abcdefghijklmnop' } });
    const masked = store.maskSettings();
    assert.equal(masked.hasKey, true);
    assert.equal(masked.ai.hasKey, true);
    assert.equal(masked.ai.apiKey, 'sk-****mnop');
    assert.equal(masked.ai.apiKeyMask, 'sk-****mnop');
    assert.ok(!JSON.stringify(masked).includes('abcdefghijkl'));
    assert.equal(store.getSettings().ai.apiKey, 'sk-abcdefghijklmnop');

    store.setSettings({ ai: { apiKey: '' } });
    assert.equal(store.maskSettings().hasKey, false);
    assert.equal(store.maskSettings().ai.apiKey, '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('待办与索引重启后仍在', () => {
  const root = makeTempDir();
  try {
    const first = createStore(root);
    first.setTodos([{ id: 'todo-1', title: '记得休息', done: false }]);
    first.setIndex({ version: 1, builtAt: 123, roots: ['/tmp'], entries: [] });

    const second = createStore(root);
    assert.equal(second.getTodos()[0].title, '记得休息');
    assert.equal(second.getIndex().builtAt, 123);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('损坏的 JSON 回退默认值而不抛异常', () => {
  const root = makeTempDir();
  try {
    fs.writeFileSync(path.join(root, FILE_KEYS.settings), '{ broken json');
    const store = createStore(root);
    assert.equal(store.getSettings().ai.timeoutMs, DEFAULT_TIMEOUT_MS);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
