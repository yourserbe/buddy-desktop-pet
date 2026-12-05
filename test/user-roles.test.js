'use strict';

/**
 * 自定义角色回归（决策 B）：
 *  - 随机 UUID 文件名 / 路径穿越与原型污染防护 / dataURL 大小格式校验；
 *  - index CRUD 与持久化；删除当前角色自动回退 previousSkin（C05 重置）；
 *  - 用户删图后 store 归一化回落默认立绘；pet.js 的 user: 前缀渲染路径。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const constants = require('../main/constants');
const { createUserRolesService } = require('../main/user-roles');
const { createStore } = require('../main/store');
const PET_SOURCE = fs.readFileSync(path.join(ROOT, 'renderer', 'pet', 'pet.js'), 'utf8');

/** 1x1 透明 PNG（合法 base64）。 */
const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

/** @returns {string} 临时目录 */
function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-user-roles-'));
}

/**
 * 在 electron 桩下加载模块。
 * @param {string} relativePath 相对根路径
 * @param {object} electronMock electron 桩
 * @returns {object} 模块导出
 */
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

test('add/list/has/remove：随机 UUID 文件名，索引与图片一致，重启仍生效', () => {
  const dir = makeTempDir();
  try {
    const svc = createUserRolesService({ dir: path.join(dir, 'user-roles') });
    const first = svc.add(PNG_DATA_URL, {
      name: '我的头像', source: 'cutout', previousSkin: 'naiwa-frog'
    });

    assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    assert.equal(first.source, 'cutout');
    assert.equal(first.previousSkin, 'naiwa-frog');
    assert.ok(fs.existsSync(path.join(svc.resolveDir(), `${first.id}.png`)), '图片必须按 UUID 落盘');
    assert.equal(svc.has(first.id), true);
    assert.equal(svc.list().length, 1);

    // 重启：新实例从 index.json 恢复。
    const restarted = createUserRolesService({ dir: path.join(dir, 'user-roles') });
    assert.deepEqual(restarted.list(), [first]);
    assert.equal(restarted.has(first.id), true);

    const skin = restarted.skinFor(first.id);
    assert.match(skin, /^user:/);
    assert.equal(constants.petNameFor({ type: '2d', skin }), 'Buddy', '自定义角色统一自称 Buddy');

    const removed = restarted.remove(first.id);
    assert.equal(removed.id, first.id);
    assert.equal(restarted.has(first.id), false);
    assert.equal(fs.existsSync(path.join(svc.resolveDir(), `${first.id}.png`)), false);
    assert.deepEqual(restarted.list(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rename：改名成功 / 空名与非法字符回落 / 超长截断 / 不存在 / 路径穿越', () => {
  const dir = makeTempDir();
  try {
    const svc = createUserRolesService({ dir: path.join(dir, 'user-roles') });
    const role = svc.add(PNG_DATA_URL, { name: '原来的名字' });

    const renamed = svc.rename(role.id, '  自家猫主子  ');
    assert.equal(renamed.name, '自家猫主子', 'trim 后写入');
    assert.equal(createUserRolesService({ dir: svc.resolveDir() }).list()[0].name, '自家猫主子',
      '改名必须落盘，重启仍生效');

    // 空名 / 非法字符回落原名（不报错）。
    assert.equal(svc.rename(role.id, '   ').name, '自家猫主子');
    assert.equal(svc.rename(role.id, null).name, '自家猫主子');
    assert.equal(svc.rename(role.id, 'a/b\\c').name, '自家猫主子');
    assert.equal(svc.rename(role.id, '坏\n名字').name, '自家猫主子');

    // 超长截断到 40 字。
    assert.equal(svc.rename(role.id, '喵'.repeat(60)).name, '喵'.repeat(40));

    // 不存在返回 null；路径穿越 / 原型键按既有约定抛 E_ROLE_INVALID。
    assert.equal(svc.rename('11111111-1111-1111-1111-111111111111', '不存在'), null);
    assert.throws(() => svc.rename('../evil', '注入'), /不合法/);
    assert.throws(() => svc.rename('__proto__', '注入'), /不合法/);

    // 图片文件未被改名操作删除（元数据操作只写 index.json）。
    assert.equal(fs.existsSync(path.join(svc.resolveDir(), `${role.id}.png`)), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('安全防护：路径穿越 / 原型键 / 非法格式 / 超限一律拒绝', () => {
  const dir = makeTempDir();
  try {
    const svc = createUserRolesService({ dir: path.join(dir, 'user-roles') });
    for (const bad of ['../evil', '..\\evil', '__proto__', 'constructor', 'a'.repeat(36), '']) {
      assert.throws(() => svc.resolvePath(bad), /不合法/, `必须拒绝 ${bad}`);
      assert.equal(svc.has(bad), false);
    }
    assert.throws(() => svc.add('data:text/html;base64,AAAA'), /PNG|JPG|WEBP/);
    assert.throws(() => svc.add('not-a-data-url'), /PNG|JPG|WEBP/);
    assert.throws(() => svc.add('data:image/png;base64,!!!!'), /PNG|JPG|WEBP|解码/);
    // base64 长度约为原始字节 ×4/3，构造解码后必然超限的负载。
    const huge = `data:image/png;base64,${'A'.repeat(Math.ceil((constants.MAX_UPLOAD_BYTES * 4) / 3) + 100)}`;
    assert.throws(() => svc.add(huge), /10MB/);

    // 损坏的 index.json 回退空索引，不让桌宠消失。
    fs.mkdirSync(svc.resolveDir(), { recursive: true });
    fs.writeFileSync(path.join(svc.resolveDir(), 'index.json'), '{ broken');
    assert.deepEqual(svc.list(), []);

    // 逐项校验：原型键与非法 id 不得进入索引。
    svc.writeIndex({
      version: 1,
      roles: [
        { id: '11111111-1111-1111-1111-111111111111', name: 'ok' },
        { id: '__proto__', name: 'bad' },
        null
      ]
    });
    assert.deepEqual(svc.list().map((role) => role.id), ['11111111-1111-1111-1111-111111111111']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('store 归一化：user: 皮肤需角色真实存在，用户删图后回落默认立绘', () => {
  const dir = makeTempDir();
  try {
    const store = createStore(dir);
    const svc = createUserRolesService({ dir: path.join(dir, 'user-roles') });
    const role = svc.add(PNG_DATA_URL, {});
    const skin = `user:${role.id}`;

    store.setSettings({ appearance: { type: '2d', skin, model: '' } });
    assert.equal(store.getSettings().appearance.skin, skin, '存在的 user 角色应保持');

    // 用户直接删掉图片文件 → 归一化回落默认立绘（不白屏）。
    fs.rmSync(path.join(svc.resolveDir(), `${role.id}.png`), { force: true });
    assert.equal(store.getSettings().appearance.skin, constants.DEFAULT_SKIN);

    store.setSettings({ appearance: { type: '2d', skin: 'user:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', model: '' } });
    assert.equal(store.getSettings().appearance.skin, constants.DEFAULT_SKIN, '不存在的 user id 必须回落');
    assert.deepEqual(store.getSettings().theme.colors, constants.THEME_DEFAULT_COLORS, '主题字段始终补默认');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('IPC：role:add → appearance:set → role:remove 自动回退 previousSkin 并广播', async () => {
  const dir = makeTempDir();
  try {
    const store = createStore(dir);
    const userRoles = createUserRolesService({ dir: path.join(dir, 'user-roles') });
    const handlers = new Map();
    const sent = [];
    const electronMock = {
      ipcMain: {
        handle(channel, fn) { handlers.set(channel, fn); },
        removeHandler(channel) { handlers.delete(channel); }
      }
    };
    const ipc = loadWithElectron('main/ipc.js', electronMock);
    ipc.registerAll({
      winMgr: {
        send: (channel, payload) => sent.push({ channel, payload }),
        moveBy() {}, drop: () => ({}), restore() {}, hideToTray() {}, openPanel() {}
      },
      store,
      userRoles,
      files: { status: () => ({}), search: () => [], rebuild: async () => ({}), open: async () => {} },
      todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
      ai: { chat: async () => ({}) }
    });

    /** @param {string} channel @param {object} payload @returns {Promise<object>} ApiResult */
    const call = (channel, payload) => handlers.get(channel)({}, payload);

    const added = await call('role:add', {
      dataUrl: PNG_DATA_URL, source: 'cutout', previousSkin: 'naiwa-frog', name: '测试角色'
    });
    assert.equal(added.ok, true, JSON.stringify(added.error || ''));
    const role = added.data;
    assert.equal(role.previousSkin, 'naiwa-frog');

    const applied = await call('appearance:set', { type: '2d', skin: `user:${role.id}`, model: '' });
    assert.equal(applied.ok, true, JSON.stringify(applied.error || ''));
    assert.equal(store.getSettings().appearance.skin, `user:${role.id}`);

    // 非法 id 不得删除成功。
    const badRemove = await call('role:remove', { id: '../evil' });
    assert.equal(badRemove.ok, false);
    assert.equal(badRemove.error.code, 'E_ROLE_INVALID');

    const removed = await call('role:remove', { id: role.id });
    assert.equal(removed.ok, true, JSON.stringify(removed.error || ''));
    assert.equal(store.getSettings().appearance.skin, 'naiwa-frog', '必须回到应用前内置皮肤');
    assert.equal(sent.filter((item) => item.channel === 'appearance:changed').length >= 2, true);
    assert.equal(store.getSettings().theme.colors.primary, constants.THEME_DEFAULT_COLORS.primary);

    const list = await call('role:list', {});
    assert.deepEqual(list.data, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pet.js：user: 前缀走 buddy://userdata 只读协议，onerror 保留 SVG 回退', () => {
  assert.match(PET_SOURCE, /USER_SKIN_RE/);
  assert.match(PET_SOURCE, /buddy:\/\/userdata\/\$\{ROLE_DIR\}/);
  assert.match(PET_SOURCE, /buddyImg\.onerror/);
  assert.match(PET_SOURCE, /buddyShell\?\.classList\.remove\('is-hidden'\)/);
});

// ───────── 角色样式自定义（独立角色应用）─────────

test('角色样式：setStyle 白名单收敛数值，部分字段合并保留，坏数据回落默认', () => {
  const { normalizeStyle, defaultStyle, STYLE_SCHEMA } = require('../main/user-roles');
  const dir = makeTempDir();
  try {
    const svc = createUserRolesService({ dir });
    const role = svc.add(PNG_DATA_URL, { name: '样式测试' });
    // 部分字段更新：其余保留默认。
    const updated = svc.setStyle(role.id, { scale: 1.5, rotate: 45 });
    assert.equal(updated.style.scale, 1.5);
    assert.equal(updated.style.rotate, 45);
    assert.equal(updated.style.opacity, 1, '未传字段保持默认');
    // 再次部分更新：保留上次的 scale。
    const updated2 = svc.setStyle(role.id, { hue: 30 });
    assert.equal(updated2.style.scale, 1.5, '部分更新应合并已有样式');
    assert.equal(updated2.style.hue, 30);
    // 数值收敛 + 注入防护。
    const evil = svc.setStyle(role.id, {
      scale: 999, opacity: -5, flipX: 1,
      brightness: 'url(javascript:alert(1))', __proto__: { polluted: true }
    });
    assert.equal(evil.style.scale, STYLE_SCHEMA.scale.max);
    assert.equal(evil.style.opacity, STYLE_SCHEMA.opacity.min);
    assert.equal(evil.style.brightness, STYLE_SCHEMA.brightness.def, '字符串注入回落默认');
    assert.equal(evil.style.flipX, 1);
    assert.equal({}.polluted, undefined, '原型污染防护');
    // 不存在的角色返回 null。
    assert.equal(svc.setStyle('00000000-0000-4000-8000-000000000000', { scale: 2 }), null);
    // 归一化独立函数：非法字段全部回落默认。
    assert.deepEqual(normalizeStyle(null), defaultStyle());
    assert.deepEqual(normalizeStyle([]), defaultStyle());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('角色样式：list / index.json 返回归一化样式，重启后仍在', () => {
  const dir = makeTempDir();
  try {
    const svc = createUserRolesService({ dir });
    const role = svc.add(PNG_DATA_URL, { name: '持久化' });
    svc.setStyle(role.id, { scale: 2.2, contrast: 1.4, flipX: 1 });
    const listed = svc.list().find((r) => r.id === role.id);
    assert.equal(listed.style.scale, 2.2);
    assert.equal(listed.style.contrast, 1.4);
    assert.equal(listed.style.flipX, 1);
    // 新实例读同一目录（模拟重启）。
    const svc2 = createUserRolesService({ dir });
    const persisted = svc2.list().find((r) => r.id === role.id);
    assert.deepEqual(persisted.style, listed.style, '样式应随索引持久化');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
