'use strict';

/**
 * 本地音乐功能测试（第八轮增量）：
 * - ID3v2 文本帧解析（v2.3/v2.4 / 编码声明 / 非法头回落）；
 * - LRC 歌词解析（多时间戳 / 毫秒 / 非法行跳过 / 排序）；
 * - 曲库扫描（扩展名白名单 / 深度与数量上限 / id 稳定 / 路径不下发）；
 * - 协议守卫（resolve 只放行注册表内音频文件）；
 * - IPC 接线与持久化（music:list / addDir 桩 / removeDir / lrc / getState 无关通道不受影响）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');

/** 在 electron 桩下加载模块。 */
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

/** 临时 store（真实 createStore，落临时目录）。 */
function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'music-store-'));
  const { createStore } = require(path.join(ROOT, 'main/store'));
  return createStore(dir);
}

/** 构造最小 ID3v2.3 头：TIT2/TPE1 均用 utf8 编码声明（0x03）。 */
function makeId3Buffer(title, artist) {
  const enc = Buffer.from([0x03]);
  const tit = Buffer.concat([enc, Buffer.from(title, 'utf8')]);
  const tpe = Buffer.concat([enc, Buffer.from(artist, 'utf8')]);
  const titSize = Buffer.alloc(4);
  titSize.writeUInt32BE(tit.length, 0);
  const tpeSize = Buffer.alloc(4);
  tpeSize.writeUInt32BE(tpe.length, 0);
  const framesBuf = Buffer.concat([
    Buffer.from('TIT2'), titSize, Buffer.from([0x00, 0x00]), tit,
    Buffer.from('TPE1'), tpeSize, Buffer.from([0x00, 0x00]), tpe
  ]);
  const header = Buffer.alloc(10);
  header.write('ID3', 0, 'latin1');
  header[3] = 3; header[4] = 0;
  const size = framesBuf.length;
  header[6] = (size >> 21) & 0x7f;
  header[7] = (size >> 14) & 0x7f;
  header[8] = (size >> 7) & 0x7f;
  header[9] = size & 0x7f;
  return Buffer.concat([header, framesBuf, Buffer.from('audio-payload')]);
}

test('music.parseId3v2：v2.3 文本帧解析标题/歌手，非法头返回空对象', () => {
  const { parseId3v2 } = loadWithElectron('main/music.js', {});
  const buf = makeId3Buffer('晴天', '周杰伦');
  const meta = parseId3v2(buf);
  assert.equal(meta.title, '晴天');
  assert.equal(meta.artist, '周杰伦');

  assert.deepEqual(parseId3v2(Buffer.from('not an id3 file')), { title: '', artist: '', album: '' });
  assert.deepEqual(parseId3v2(Buffer.alloc(0)), { title: '', artist: '', album: '' });
});

test('music.parseLrc：多时间戳/毫秒/排序/非法行跳过', () => {
  const { parseLrc } = loadWithElectron('main/music.js', {});
  const text = [
    '[ti:晴天]',
    '[00:10.00]第一句',
    '[00:05]第二句',
    '[00:01.50][00:30.25]重复行',
    '没有时间戳的行',
    '[00:xx]非法行'
  ].join('\n');
  const lines = parseLrc(text);
  assert.deepEqual(lines.map((l) => l.time), [1.5, 5, 10, 30.25], '必须按时间升序');
  assert.equal(lines[0].text, '重复行');
  assert.equal(lines[2].text, '第一句');
  assert.deepEqual(parseLrc(''), []);
  assert.deepEqual(parseLrc(null), []);
});

test('music.scan：白名单过滤/递归/id 稳定/列表不含真实路径', async () => {
  const { createMusicService, trackIdFor, AUDIO_EXTS } = loadWithElectron('main/music.js', {});
  assert.ok(AUDIO_EXTS.includes('.mp3'), '音频白名单必须包含 mp3');

  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'music-lib-'));
  const sub = path.join(rootDir, 'sub');
  fs.mkdirSync(sub);
  const mp3 = path.join(rootDir, 'song.mp3');
  fs.writeFileSync(mp3, makeId3Buffer('晴天', '周杰伦'));
  fs.writeFileSync(path.join(sub, 'another.flac'), Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00data'));
  fs.writeFileSync(path.join(rootDir, 'ignore.txt'), 'not audio');

  const store = makeStore();
  store.setSettings({ music: { dirs: [rootDir] } });
  const svc = createMusicService({ store });
  const tracks = await svc.scan();
  assert.equal(tracks.length, 2, 'txt 文件不得进入曲库');
  const song = tracks.find((t) => t.title === '晴天');
  assert.ok(song, 'ID3 标题须成为曲目名');
  assert.equal(song.artist, '周杰伦');
  assert.equal(song.id, trackIdFor(mp3), 'id 必须由路径稳定生成');
  assert.ok(!JSON.stringify(tracks).includes(rootDir), '曲库列表不得下发真实路径');
  assert.ok(svc.size() === 2, '协议注册表应包含全部曲目');
});

test('music.resolve 协议守卫：仅放行注册表内音频，lrc 可解析', async () => {
  const { createMusicService } = loadWithElectron('main/music.js', {});
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'music-lib2-'));
  const mp3 = path.join(rootDir, 'song.mp3');
  fs.writeFileSync(mp3, Buffer.from('audio'));
  fs.writeFileSync(path.join(rootDir, 'song.lrc'), '[00:01]hello');
  const store = makeStore();
  store.setSettings({ music: { dirs: [rootDir] } });
  const svc = createMusicService({ store });
  await svc.scan();

  const id = require(path.join(ROOT, 'main/music')).trackIdFor(mp3);
  assert.equal(svc.resolve(id), mp3, '注册表内曲目必须可解析');
  assert.equal(svc.resolve('deadbeef'), null, '未知 id 拒绝');
  assert.equal(svc.resolve('../etc/passwd'), null, '路径穿越串不是合法 id');
  const lrc = await svc.lyrics(id);
  assert.ok(Array.isArray(lrc) && lrc[0].text === 'hello', '同名 lrc 必须可解析');
  assert.equal(await svc.lyrics('deadbeef'), null);
});

test('ipc：music 四通道接线，removeDir 持久化并重扫', async () => {
  const ipcMain = makeIpcMain();
  const { IPC, registerAll } = loadWithElectron('main/ipc.js', { ipcMain });
  const removed = [];
  const tracksStub = [{ id: 'a1', title: 'T', artist: 'A', album: '', hasLrc: false }];
  const deps = {
    winMgr: { send: () => {} },
    store: makeStore(),
    files: { status: () => ({}), search: () => [], rebuild: async () => ({}), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    net: { checkOnline: async () => ({ online: true }), cachedStatus: () => ({ online: true }) },
    music: {
      scan: async () => tracksStub,
      dirs: () => ['C:/music'],
      addDir: async () => ({ ok: true, dirs: ['C:/music'], tracks: tracksStub }),
      removeDir: async (dir) => { removed.push(dir); return { ok: true, dirs: [], tracks: [] }; },
      lyrics: async (id) => (id === 'a1' ? [{ time: 1, text: 'hi' }] : null)
    }
  };
  registerAll(deps);

  const list = await ipcMain.registry.get(IPC.MUSIC_LIST)({}, {});
  assert.equal(list.ok, true);
  assert.deepEqual(list.data, { dirs: ['C:/music'], tracks: tracksStub });

  const removedResult = await ipcMain.registry.get(IPC.MUSIC_REMOVE_DIR)({}, { dir: 'C:/music' });
  assert.equal(removedResult.ok, true);
  assert.equal(removedResult.data.ok, true);
  assert.deepEqual(removed, ['C:/music']);

  const lrc = await ipcMain.registry.get(IPC.MUSIC_LRC)({}, { id: 'a1' });
  assert.equal(lrc.ok, true);
  assert.deepEqual(lrc.data, { lines: [{ time: 1, text: 'hi' }] });
});

test('music.addDir：重复/超限/取消路径均拒绝，成功路径持久化', async () => {
  const { createMusicService, MAX_DIRS } = loadWithElectron('main/music.js', {});
  const store = makeStore();
  const dialogStub = {
    showOpenDialog: async () => ({ canceled: false, filePaths: ['C:/new-music'] })
  };
  const svc = createMusicService({ store, dialog: dialogStub, existsSync: () => true });
  const empty = await createMusicService({ store, dialog: { showOpenDialog: async () => ({ canceled: true }) } }).addDir();
  assert.equal(empty.ok, false, '取消选择不得写入配置');

  const added = await svc.addDir();
  assert.equal(added.ok, true);
  assert.deepEqual(svc.dirs(), ['C:/new-music'], '成功路径必须持久化');
  assert.equal((await svc.addDir()).message, '该文件夹已在列表中', '重复添加必须拒绝');

  const many = Array.from({ length: MAX_DIRS }, (_, i) => `C:/m${i}`);
  store.setSettings({ music: { dirs: many } });
  const capped = await svc.addDir();
  assert.equal(capped.ok, false, '超过上限必须拒绝');
});
