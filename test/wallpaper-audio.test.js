'use strict';

/**
 * v4.1.0 壁纸声音回归测试：
 *  settings 归一化 / 实时切换不重建窗 / 视频页 query / HTML 注入 / WE volume 属性映射 / UI 接线。
 * 全部依赖注入或静态契约，零真实窗口、零网络。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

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

function makeStore() {
  const dir = fs.mkdtempSync(path.join(__dirname, 'wallpaper-audio-store-'));
  const { createStore } = require(path.join(ROOT, 'main/store'));
  return createStore(dir);
}

/** 完整 webContents 桩：记录注入脚本，可模拟 did-finish-load。 */
function makeWindow() {
  const instances = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.loadCalls = [];
      this.scripts = [];
      this.loadFns = [];
      this.webContents = {
        once: (event, fn) => { if (event === 'did-finish-load') this.loadFns.push(fn); },
        executeJavaScript: (script) => { this.scripts.push(script); return Promise.resolve(); },
        setWindowOpenHandler: () => {},
        on: () => {}
      };
      instances.push(this);
    }
    loadFile(file, options) { this.loadCalls.push({ file, options }); return Promise.resolve(); }
    once(event, fn) { if (event === 'ready-to-show') this.readyFn = fn; }
    on() {}
    isDestroyed() { return false; }
    showInactive() {}
    close() {}
    finishLoad() { this.loadFns.forEach((fn) => fn()); }
  }
  return { FakeWindow, instances };
}

const SCREEN = {
  getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } })
};

test('store：壁纸声音默认静音 60%，非法值回落且部分更新不重置另一字段', () => {
  const store = makeStore();
  const initial = store.getSettings().wallpaper;
  assert.equal(initial.muted, true, '旧配置缺省必须静音');
  assert.equal(initial.volume, 60, '旧配置缺省音量为 60');

  store.setSettings({ wallpaper: { muted: false, volume: 130 } });
  let current = store.getSettings().wallpaper;
  assert.equal(current.muted, false);
  assert.equal(current.volume, 100, '音量上限截断为 100');

  store.setSettings({ wallpaper: { volume: -8 } });
  current = store.getSettings().wallpaper;
  assert.equal(current.volume, 0, '负音量截断为 0');
  assert.equal(current.muted, false, '只传 volume 时不得重置 muted');

  store.setSettings({ wallpaper: { volume: Number.NaN, muted: 'yes' } });
  current = store.getSettings().wallpaper;
  assert.equal(current.volume, 0, 'NaN 不得写入音量');
  assert.equal(current.muted, false, '非布尔静音值必须丢弃');
});

test('setWallpaper：视频页 query 携带声音，切换声音不重建壁纸窗且实时下发', () => {
  const { createWallpaperService } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const events = [];
  const { FakeWindow, instances } = makeWindow();
  const svc = createWallpaperService({
    store,
    emit: (channel, payload) => events.push({ channel, payload }),
    BrowserWindow: FakeWindow,
    screen: SCREEN,
    existsSync: (p) => p === 'C:\\videos\\bg.mp4'
  });

  svc.setWallpaper({ mode: 'video', path: 'C:\\videos\\bg.mp4', muted: false, volume: 35 });
  assert.equal(instances.length, 1);
  const query = instances[0].loadCalls[0].options.query;
  assert.equal(query.muted, '0', '非静音必须写入 query.muted=0');
  assert.equal(query.volume, '35', '音量必须写入 query.volume');
  assert.equal(store.getSettings().wallpaper.volume, 35, '应用壁纸时音量应持久化');

  const firstWindow = instances[0];
  const applied = svc.setAudio({ muted: true, volume: 72 });
  assert.deepEqual(applied, { muted: true, volume: 72 });
  assert.equal(instances.length, 1, 'setAudio 不得重建壁纸窗');
  assert.equal(firstWindow.scripts.length, 1, '视频壁纸通过播放器全局函数实时切换');
  assert.match(firstWindow.scripts[0], /window\.__buddyWallpaperAudio\(true,0\.72\)/);
  assert.equal(store.getSettings().wallpaper.muted, true);
  assert.equal(store.getSettings().wallpaper.volume, 72);

  const last = events[events.length - 1];
  assert.equal(last.channel, 'wallpaper:changed');
  assert.deepEqual(last.payload.audio, { muted: true, volume: 72 });
  assert.equal(last.payload.active, true);

  // 只传其中一个字段时，另一个保持当前值。
  svc.setAudio({ volume: 40 });
  assert.equal(store.getSettings().wallpaper.muted, true, '仅改音量不得解除静音');
  assert.equal(store.getSettings().wallpaper.volume, 40);
});

test('setWallpaper：HTML 壁纸注入声音适配脚本（含动态媒体节点监听）', () => {
  const { createWallpaperService } = loadWithElectron('main/wallpaper.js', {});
  const store = makeStore();
  const { FakeWindow, instances } = makeWindow();
  const fixture = path.join(__dirname, 'fixture-wallpaper-audio.html');
  fs.writeFileSync(fixture, '<html><body><video></video></body></html>');
  try {
    const svc = createWallpaperService({
      store, BrowserWindow: FakeWindow, screen: SCREEN,
      existsSync: (p) => p === fixture
    });
    svc.setWallpaper({ mode: 'html', path: fixture, muted: false, volume: 25 });
    const win = instances[0];
    win.finishLoad();
    assert.ok(win.scripts.length >= 1, 'HTML 壁纸应注入声音脚本');
    const script = win.scripts.join('\n');
    assert.match(script, /window\.__buddyWallpaperAudio\s*=\s*function/);
    assert.match(script, /MutationObserver/, '动态创建的 video/audio 也要被接管');
    assert.match(script, /volume=0\.25/, '音量 25% 应换算成 0.25');
    assert.match(script, /muted=false/, '非静音应写入 false');
  } finally {
    fs.rmSync(fixture, { force: true });
  }
});

test('视频播放器：不硬编码 muted，暴露实时声音函数并映射 WE volume 属性', () => {
  const html = read('renderer/wallpaper/wallpaper.html');
  assert.doesNotMatch(html, /<video[^>]*\smuted[\s>]/i, '静音必须由 JS 控制，不能写死在标签上');

  const js = read('renderer/wallpaper/wallpaper.js');
  assert.match(js, /window\.__buddyWallpaperAudio\s*=/, '必须暴露主进程实时调用入口');
  assert.match(js, /params\.get\('muted'\)/, '必须从 query 读取静音状态');
  assert.match(js, /params\.get\('volume'\)/, '必须从 query 读取音量');
  assert.match(js, /video\.volume\s*=\s*volume\s*\/\s*100/, '音量必须作用到 <video>');
  assert.match(js, /id\.includes\('volume'\)/, '必须识别 WE 的 volume 属性');
  assert.match(js, /id\.includes\('音量'\)/, '必须识别中文音量属性');
  assert.match(js, /num \* 100/, '0-1 比例音量必须换算为百分数');
});

test('IPC 与陪伴中心：声音通道和控件接线完整', () => {
  const { IPC } = require('../main/constants');
  assert.equal(IPC.WALLPAPER_AUDIO, 'wallpaper:audio');
  assert.ok(read('preload/preload.js').includes("WALLPAPER_AUDIO: 'wallpaper:audio'"), 'preload 内联表必须同步');
  assert.match(read('main/ipc.js'), /handle\(IPC\.WALLPAPER_AUDIO/, '主进程必须注册 handler');

  const html = read('renderer/companion/companion.html');
  for (const id of ['wallpaper-preview-mute', 'wallpaper-preview-volume', 'wallpaper-sound-toggle', 'wallpaper-sound-volume']) {
    assert.ok(html.includes(`id="${id}"`), `缺少声音控件 ${id}`);
  }
  const js = read('renderer/companion/companion.js');
  assert.match(js, /api\.wallpaperAudio\(patch\)/, '快捷控件必须走 IPC 实时下发');
  assert.match(js, /muted: wallpaperMuted, volume: wallpaperVolume/, '应用壁纸必须携带声音设置');
  assert.match(js, /payload\.audio/, '壁纸变化事件必须回读声音状态');
});
