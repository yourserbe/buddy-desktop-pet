'use strict';

/**
 * v4.0.0 Wallpaper Engine 创意工坊壁纸发现回归测试。
 * 用临时目录模拟 Steam 库，不启动 WE、不解析 scene.pkg、不访问真实用户目录。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  scan, discoverRoots, parseWallpaper, normalizeProperties, normalizeRoot,
  WE_APP_ID, PROP_TYPES
} = require('../main/we-wallpaper');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function mkdirp(dir) { fs.mkdirSync(dir, { recursive: true }); }
function writeJson(dir, value) { fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(value), 'utf8'); }

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bpet-we-'));
  const steam = path.join(tmp, 'Steam');
  const library = path.join(tmp, 'Library');
  const content = path.join(steam, 'steamapps', 'workshop', 'content', WE_APP_ID);
  const libraryContent = path.join(library, 'steamapps', 'workshop', 'content', WE_APP_ID);
  mkdirp(content);
  mkdirp(libraryContent);
  mkdirp(path.join(steam, 'steamapps'));
  const vdf = `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${library.replace(/\\/g, '\\\\')}"\n\t}\n}\n`;
  fs.writeFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), vdf, 'utf8');
  return { tmp, steam, library, content, libraryContent };
}

test('normalizeRoot / discoverRoots：注册表路径、库目录与多盘符候选统一到 431960', () => {
  const f = fixture();
  try {
    assert.equal(normalizeRoot(f.steam), path.join(f.steam, 'steamapps', 'workshop', 'content', WE_APP_ID));
    assert.equal(normalizeRoot(f.content), f.content);
    assert.equal(normalizeRoot('  "D:\\Games\\Steam"  '), path.join('D:\\Games\\Steam', 'steamapps', 'workshop', 'content', WE_APP_ID));
    const roots = discoverRoots({ steamRoots: [f.steam] });
    assert.ok(roots.includes(f.content), '必须发现主库创意工坊壁纸目录');
    assert.ok(roots.includes(f.libraryContent), '必须按 libraryfolders.vdf 找到附加库');
    assert.equal(new Set(roots).size, roots.length, '根目录不得重复');
  } finally {
    fs.rmSync(f.tmp, { recursive: true, force: true });
  }
});

test('normalizeProperties：只保留可交互属性，排序并过滤危险值', () => {
  const props = normalizeProperties({
    bright: { type: 'slider', value: 1.2, min: 0, max: 3, order: 2, text: '亮度' },
    scheme: { type: 'color', value: '0.1 0.2 0.3', order: 1, text: 'ui_browse_properties_scheme_color' },
    rate: { type: 'slider', value: 1, text: 'ui_browse_properties_playback_rate' },
    note: { type: 'text', value: '说明文字', order: 0 },
    weird: { type: '__proto__', value: 1 }
  });
  assert.deepEqual(props.map((p) => p.id), ['scheme', 'bright', 'rate'], '按 order 排序，text 类型不生成控件');
  assert.equal(props[0].text, '主题配色', '本地化键应映射为中文');
  assert.equal(props[2].text, '播放速度');
  assert.ok(props.every((p) => PROP_TYPES.includes(p.type)));
  assert.equal(normalizeProperties(null).length, 0);
});

test('parseWallpaper / scan：视频与网页可直接使用，场景类明确标记不可用', () => {
  const f = fixture();
  try {
    const videoDir = path.join(f.content, '111');
    mkdirp(videoDir);
    fs.writeFileSync(path.join(videoDir, 'loop.mp4'), 'fake');
    fs.writeFileSync(path.join(videoDir, 'preview.jpg'), 'fake');
    writeJson(videoDir, {
      workshopid: '111', title: '测试视频', type: 'video', file: 'loop.mp4', preview: 'preview.jpg',
      tags: ['测试'], general: { properties: { brightness: { type: 'slider', value: 1.2, text: '亮度' } } }
    });

    const webDir = path.join(f.content, '222');
    mkdirp(webDir);
    fs.writeFileSync(path.join(webDir, 'index.html'), '<html>wallpaper</html>');
    writeJson(webDir, { workshopid: '222', title: '测试网页', type: 'web', file: 'index.html' });

    const sceneDir = path.join(f.libraryContent, '333');
    mkdirp(sceneDir);
    writeJson(sceneDir, { workshopid: '333', title: '测试场景', type: 'scene', file: 'scene.pkg' });

    const video = parseWallpaper(videoDir, fs, (p) => fs.existsSync(p));
    assert.equal(video.usable, true);
    assert.equal(video.mode, 'video');
    assert.equal(video.title, '测试视频');
    assert.equal(video.previewPath, path.join(videoDir, 'preview.jpg'));
    assert.equal(video.properties.length, 1);

    const web = parseWallpaper(webDir, fs, (p) => fs.existsSync(p));
    assert.equal(web.usable, true);
    assert.equal(web.mode, 'html');

    const scene = parseWallpaper(sceneDir, fs, (p) => fs.existsSync(p));
    assert.equal(scene.usable, false);
    assert.equal(scene.mode, '');
    assert.match(scene.reason, /场景壁纸|渲染器/);

    // 只让临时目录里的候选路径存在，避免本机真实 Steam 库混入断言。
    const inFixture = (p) => String(p).startsWith(f.tmp) && fs.existsSync(p);
    const result = scan({ steamRoots: [f.steam], existsSync: inFixture });
    assert.equal(result.counts.total, 3);
    assert.equal(result.counts.usable, 2);
    assert.equal(result.counts.video, 1);
    assert.equal(result.counts.web, 1);
    assert.equal(result.counts.scene, 1);
    assert.ok(result.items[0].usable, '可用壁纸必须排在前面');
    assert.ok(result.checkedAt > 0);
  } finally {
    fs.rmSync(f.tmp, { recursive: true, force: true });
  }
});

test('v4.0.0 静态契约：扫描通道与预览控件三处接线，WE 文件保持只读', () => {
  const { IPC } = require('../main/constants');
  assert.equal(IPC.WE_WALLPAPER_SCAN, 'we-wallpaper:scan');
  assert.ok(read('preload/preload.js').includes('weWallpaperScan: () => invoke(IPC.WE_WALLPAPER_SCAN)'));
  const ipc = read('main/ipc.js');
  assert.ok(ipc.includes('handle(IPC.WE_WALLPAPER_SCAN,'));
  assert.ok(ipc.includes('weWallpaper.scan('));
  assert.ok(!/writeFile|mkdir|unlink|rmSync/.test(read('main/we-wallpaper.js')), 'WE 扫描服务必须只读');
  const companion = read('renderer/companion/companion.js');
  const html = read('renderer/companion/companion.html');
  assert.ok(html.includes('id="wallpaper-scan-we"'), '壁纸分区缺少扫描按钮');
  assert.ok(html.includes('data-wallpaper-cat="we"'), '缺少 WE 工坊筛选页');
  assert.ok(html.includes('id="wallpaper-we-props"'), '缺少 WE 属性面板');
  assert.ok(companion.includes('async function scanWeWallpapers('));
  assert.ok(companion.includes('payload.properties = wePropsValues'));
});
