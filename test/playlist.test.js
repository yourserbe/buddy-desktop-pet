'use strict';

/**
 * 歌单功能测试（第十一轮增量）：
 * - formatDuration 时长格式化（修复音乐分区误用 formatTime 的 1970-01-01 bug）；
 * - normalizeTrack / normalizePlaylists 归一化（脏数据丢弃 / 截断 / key 去重 / 上限）；
 * - PlaylistService CRUD 与持久化（真实 store，merge 不丢 dirs）；
 * - IPC 接线（playlist:* 五通道全部由服务承接）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');

/** 在 electron 桩下加载主进程模块。 */
function loadMain(relativePath) {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return {};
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

/** 临时 store（真实 createStore，落临时目录）。 */
function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playlist-store-'));
  const { createStore } = require(path.join(ROOT, 'main/store'));
  return createStore(dir);
}

/** 从 ui.js 源码提取 formatDuration（渲染层 ESM 无依赖，直接去 export 求值）。 */
function loadFormatDuration() {
  const source = fs.readFileSync(path.join(ROOT, 'renderer/shared/ui.js'), 'utf8')
    .replace(/^export\s+/gm, '');
  return new Function(`${source}\nreturn formatDuration;`)();
}

test('formatDuration：秒 → m:ss / h:mm:ss，非法输入回落 0:00', () => {
  const formatDuration = loadFormatDuration();
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(-3), '0:00');
  assert.equal(formatDuration(NaN), '0:00');
  assert.equal(formatDuration(Infinity), '0:00');
  assert.equal(formatDuration('abc'), '0:00');
  assert.equal(formatDuration(59), '0:59');
  assert.equal(formatDuration(60), '1:00');
  assert.equal(formatDuration(185), '3:05');
  assert.equal(formatDuration(200.7), '3:20', '小数向下取整');
  assert.equal(formatDuration(3600), '1:00:00');
  assert.equal(formatDuration(3723), '1:02:03');
});

test('normalizeTrack：非法丢弃 / 字段截断 / 本地与在线双形态', () => {
  const { normalizeTrack } = loadMain('main/playlist.js');
  assert.equal(normalizeTrack(null), null);
  assert.equal(normalizeTrack('歌'), null);
  assert.equal(normalizeTrack({ title: '缺 id' }), null);
  assert.equal(normalizeTrack({ kind: 'online', id: '1' }), null, '在线曲目必须有平台');
  const local = normalizeTrack({
    kind: 'local', id: 'abc123', title: '  曲  ', artist: 'x'.repeat(100), extra: '剥离'
  });
  assert.deepEqual(local, {
    kind: 'local', id: 'abc123', title: '曲', artist: 'x'.repeat(80), album: '', hasLrc: false, key: 'local:abc123'
  });
  const online = normalizeTrack({
    kind: 'online', id: 9, title: '歌', platform: '开放音乐·ccMixter',
    duration: 200.6, artwork: 'https://a/x.jpg', url: 'javascript:alert(1)'
  });
  assert.equal(online.id, '9');
  assert.equal(online.duration, 201);
  assert.equal(online.url, '', '非 http(s) 直链一律丢弃');
  assert.equal(online.artwork, 'https://a/x.jpg');
  assert.equal(online.key, 'online:开放音乐·ccMixter:9');
});

test('normalizePlaylists：脏歌单丢弃 / 缺 id 补 uuid / 曲目去重与上限', () => {
  const { normalizePlaylists, MAX_PLAYLIST_TRACKS } = loadMain('main/playlist.js');
  assert.deepEqual(normalizePlaylists(null), []);
  assert.deepEqual(normalizePlaylists([{ name: '' }, '垃圾', 42]), []);
  const out = normalizePlaylists([{
    id: 'pl-1x3',
    name: '我的歌单',
    tracks: [
      { kind: 'local', id: 'a1', title: 'T1' },
      { kind: 'local', id: 'a1', title: '重复应去重' },
      { kind: 'online', id: 'o1', platform: 'p', title: 'O1' },
      null
    ]
  }, { name: '缺 id 自动补', tracks: [] }]);
  assert.equal(out.length, 2);
  assert.equal(out[0].id, 'pl-1x3');
  assert.equal(out[0].tracks.length, 2, '重复 key 去重');
  assert.notEqual(out[1].id, '');
  assert.ok(/^[\w-]{4,36}$/.test(out[1].id));
  // 上限：只保留前 MAX_PLAYLIST_TRACKS 条。
  const flood = Array.from({ length: MAX_PLAYLIST_TRACKS + 10 }, (_, i) => ({
    kind: 'local', id: `t${i}`, title: `T${i}`
  }));
  const capped = normalizePlaylists([{ name: '上限', tracks: flood }]);
  assert.equal(capped[0].tracks.length, MAX_PLAYLIST_TRACKS);
});

test('PlaylistService：CRUD、同名拒绝、重复收藏拒绝、持久化 round-trip', () => {
  const { createPlaylistService } = loadMain('main/playlist.js');
  const store = makeStore();
  const service = createPlaylistService({ store });
  assert.deepEqual(service.list(), []);

  const created = service.create('我的歌单');
  assert.equal(created.ok, true);
  assert.equal(created.playlist.tracks.length, 0);
  assert.equal(service.create('我的歌单').ok, false, '同名拒绝');
  assert.equal(service.create('   ').ok, false, '空名拒绝');
  assert.equal(service.create('x'.repeat(50)).playlist.name.length, 30, '超长截断');

  const pid = created.playlist.id;
  const add = service.addTrack(pid, {
    kind: 'local', id: 'abc123def45678', title: '本地歌', artist: '歌手', album: '专辑', hasLrc: true
  });
  assert.equal(add.ok, true);
  assert.equal(service.addTrack(pid, { kind: 'local', id: 'abc123def45678', title: '重复' }).ok, false, '重复收藏拒绝');
  assert.equal(service.addTrack(pid, { kind: 'online', id: 'no-platform' }).ok, false, '非法曲目拒绝');
  assert.equal(service.addTrack('不存在', { kind: 'local', id: 'x', title: 'x' }).ok, false, '歌单不存在');

  const addOnline = service.addTrack(pid, {
    kind: 'online', id: 'o-9', title: '在线歌', artist: 'A', platform: '开放音乐·ccMixter', duration: 210
  });
  assert.equal(addOnline.ok, true);

  // 持久化 round-trip：新建独立 service 读取同一 store。
  const service2 = createPlaylistService({ store });
  const list = service2.list();
  assert.equal(list.length, 2);
  const pl = list.find((p) => p.id === pid);
  assert.equal(pl.tracks.length, 2);
  assert.equal(pl.tracks[0].key, 'local:abc123def45678');
  assert.equal(pl.tracks[1].key, 'online:开放音乐·ccMixter:o-9');

  // 按 key 移除。
  assert.equal(service2.removeTrack(pid, 'local:abc123def45678').ok, true);
  assert.equal(service2.removeTrack(pid, 'local:abc123def45678').ok, false, '再移除应失败');
  assert.equal(service2.list().find((p) => p.id === pid).tracks.length, 1);

  // 删除歌单。
  assert.equal(service2.remove(pid).ok, true);
  assert.equal(service2.remove(pid).ok, false);
  assert.equal(service2.list().length, 1);
});

test('store：playlists 归一化落盘，merge 时 dirs 与 playlists 互不影响', () => {
  const { normalizePlaylists } = loadMain('main/playlist.js');
  const store = makeStore();
  store.setSettings({ music: { dirs: ['C:/音乐'] } });
  store.setSettings({
    music: {
      playlists: [{
        id: 'pl-1', name: '夜跑', tracks: [
          { kind: 'online', id: '9', title: 'O', platform: 'p', duration: 100 },
          { kind: 'garbage' }
        ]
      }, { name: '脏歌单无 id 也保留', tracks: 'not-array' }]
    }
  });
  const music = store.getSettings().music;
  assert.deepEqual(music.dirs, ['C:/音乐'], 'dirs 不因 playlists patch 丢失');
  const playlists = normalizePlaylists(music.playlists);
  assert.equal(playlists.length, 2);
  assert.equal(playlists[0].tracks.length, 1, '脏曲目丢弃');
  assert.equal(playlists[1].tracks.length, 0, '非法 tracks 归一化为空数组');
  // 再写 dirs 不丢 playlists。
  store.setSettings({ music: { dirs: ['C:/音乐', 'D:/收藏'] } });
  const again = store.getSettings().music;
  assert.equal(normalizePlaylists(again.playlists).length, 2);
  assert.deepEqual(again.dirs, ['C:/音乐', 'D:/收藏']);
});

test('IPC：playlist 五通道由服务承接（stub 注入）', async () => {
  const { IPC } = require(path.join(ROOT, 'main/constants.js'));
  const ipcMainStub = {
    registry: new Map(),
    handle(ch, fn) { this.registry.set(ch, fn); },
    removeHandler(ch) { this.registry.delete(ch); }
  };
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return { ipcMain: ipcMainStub };
    return originalLoad.call(this, request, parent, isMain);
  };
  let ipc;
  try {
    const resolved = require.resolve(path.join(ROOT, 'main/ipc.js'));
    delete require.cache[resolved];
    ipc = require(resolved);
  } finally {
    Module._load = originalLoad;
  }
  const calls = [];
  const stub = {
    list: () => { calls.push('list'); return [{ id: 'p', name: 'n', tracks: [] }]; },
    create: (name) => { calls.push(`create:${name}`); return { ok: true }; },
    remove: (id) => { calls.push(`remove:${id}`); return { ok: true }; },
    addTrack: (id, track) => { calls.push(`add:${id}:${track.id}`); return { ok: true }; },
    removeTrack: (id, key) => { calls.push(`del:${id}:${key}`); return { ok: true }; }
  };
  ipc.registerAll({
    winMgr: {},
    store: {
      getSettings: () => ({ music: { dirs: [], playlists: [] } }),
      maskSettings: () => ({})
    },
    files: {}, todos: {}, ai: {},
    playlist: stub
  });
  await ipcMainStub.registry.get(IPC.PLAYLIST_LIST)({}, {});
  await ipcMainStub.registry.get(IPC.PLAYLIST_CREATE)({}, { name: 'x' });
  await ipcMainStub.registry.get(IPC.PLAYLIST_REMOVE)({}, { id: 'p' });
  await ipcMainStub.registry.get(IPC.PLAYLIST_ADD_TRACK)({}, { id: 'p', track: { id: 't1' } });
  await ipcMainStub.registry.get(IPC.PLAYLIST_REMOVE_TRACK)({}, { id: 'p', key: 'local:t1' });
  assert.deepEqual(calls, ['list', 'create:x', 'remove:p', 'add:p:t1', 'del:p:local:t1']);
});
