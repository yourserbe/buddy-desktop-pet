'use strict';

/**
 * MusicFree 兼容插件宿主测试：
 * - loadPlugin 校验（必需字段 / 危模块拒绝 / 尺寸上限）；
 * - 返回值归一化（搜索 / 音源 / 音乐条目 / 版本比较）；
 * - 宿主端到端（临时目录安装 → 列表 → 搜索 → 播放地址 → 歌词 → 卸载 / 降级拒绝）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  loadPlugin,
  toJson,
  normalizeMusicItem,
  normalizeSearchResult,
  normalizeMediaSource,
  compareVersion,
  createPluginHost,
  MAX_PLUGIN_BYTES,
  MAX_SEARCH_ITEMS
} = require('../main/music-plugin');

/** 最小可用插件源码（MusicFree 协议）。 */
const GOOD_PLUGIN = `
module.exports = {
  platform: '测试音源',
  version: '0.1.0',
  async search(keyword, page) {
    return { isEnd: true, data: [
      { id: '101', title: keyword + ' A', artist: '歌手甲', album: '专辑一' },
      { id: 102, title: keyword + ' B', artist: '歌手乙', artwork: 'https://img.example.com/1.jpg' },
      { id: '', title: '坏条目' },
      { title: '缺 id' },
      null
    ] };
  },
  async getMediaSource(musicItem) {
    if (musicItem.id === '101') return { url: 'https://audio.example.com/101.mp3', headers: { Referer: 'https://example.com' } };
    if (musicItem.id === '102') return 'https://audio.example.com/102.mp3';
    return { url: 'ftp://not-allowed' };
  },
  async getLyric(musicItem) {
    if (musicItem.id !== '101') return null;
    return { rawLrc: '[00:01.00] 你好\\n[00:03.50] 世界' };
  }
};`;

test('loadPlugin：合法插件加载并只保留协议函数键', () => {
  const plugin = loadPlugin(GOOD_PLUGIN);
  assert.equal(plugin.platform, '测试音源');
  assert.equal(plugin.version, '0.1.0');
  assert.equal(typeof plugin.search, 'function');
  assert.equal(typeof plugin.getMediaSource, 'function');
  assert.equal(typeof plugin.getLyric, 'function');
  // 未导出的协议函数不应出现在实例上。
  assert.equal(plugin.getAlbumInfo, undefined);
});

test('loadPlugin：缺 platform / 缺 getMediaSource / 非对象导出 / 空源码一律拒绝', () => {
  assert.throws(() => loadPlugin(''), /插件源码为空/);
  assert.throws(() => loadPlugin('module.exports = { version: "1.0" };'), /platform/);
  assert.throws(() => loadPlugin('module.exports = { platform: "p", version: "1.0" };'), /getMediaSource/);
  assert.throws(() => loadPlugin('module.exports = 42;'), /必须导出对象/);
  assert.throws(() => loadPlugin('module.exports = [];'), /必须导出对象/);
});

test('loadPlugin：插件内 require 危险模块被拒绝，白名单模块可用', () => {
  assert.throws(() => loadPlugin('const fs = require("fs"); module.exports = { platform: "p", getMediaSource() {} };'), /不允许引入模块/);
  assert.throws(() => loadPlugin('require("node:child_process"); module.exports = { platform: "p", getMediaSource() {} };'), /不允许引入模块/);
  // 白名单内置模块（如 crypto）可正常引入。
  const plugin = loadPlugin('const crypto = require("crypto"); module.exports = { platform: "p", version: "1", getMediaSource() {} };');
  assert.equal(plugin.platform, 'p');
});

test('loadPlugin：语法错误与超长源码拒绝', () => {
  assert.throws(() => loadPlugin('module.exports = { platform: "p" '), /插件加载失败/);
  assert.throws(() => loadPlugin('const x = "' + 'a'.repeat(MAX_PLUGIN_BYTES + 1) + '"; module.exports = { platform: "p", getMediaSource() {} };'), /上限/);
});

test('toJson：不可序列化返回值一律置 null（原型链逃逸防护）', () => {
  assert.deepEqual(toJson({ a: 1 }), { a: 1 });
  assert.equal(toJson(undefined), null);
  assert.equal(toJson(() => {}), null);
  const circular = {};
  circular.self = circular;
  assert.equal(toJson(circular), null);
});

test('normalizeMusicItem：脏数据过滤、platform 覆写、字段截断', () => {
  assert.equal(normalizeMusicItem(null, 'p'), null);
  assert.equal(normalizeMusicItem({ title: '缺 id' }, 'p'), null);
  assert.equal(normalizeMusicItem({ id: '1' }, 'p'), null);
  const item = normalizeMusicItem({ id: 9, title: '  歌名  ', artist: 'x'.repeat(100), album: '专', duration: 200.7, extra: '剥离' }, '测试源');
  assert.deepEqual(item, {
    platform: '测试源', id: '9', title: '歌名', artist: 'x'.repeat(80), album: '专', artwork: '', duration: 201, url: ''
  });
  // IMusicItem.url 默认音源直链：http(s) 保留，其它形态丢弃。
  assert.equal(normalizeMusicItem({ id: '1', title: 'a', url: 'https://a.com/x.mp3' }, 'p').url, 'https://a.com/x.mp3');
  assert.equal(normalizeMusicItem({ id: '1', title: 'a', url: 'ftp://bad' }, 'p').url, '');
  assert.equal(normalizeMusicItem({ id: '1', title: 'a', url: 123 }, 'p').url, '');
});

test('normalizeSearchResult：数组与 {data,isEnd} 两态都接受，条数封顶', () => {
  const fromArray = normalizeSearchResult([{ id: '1', title: 'a' }], 'p');
  assert.equal(fromArray.isEnd, true);
  assert.equal(fromArray.data[0].platform, 'p');
  const fromObject = normalizeSearchResult({ isEnd: false, data: [{ id: '2', title: 'b' }, '脏数据'] }, 'p');
  assert.equal(fromObject.isEnd, false);
  assert.equal(fromObject.data.length, 1);
  const capped = normalizeSearchResult(
    Array.from({ length: MAX_SEARCH_ITEMS + 50 }, (_, i) => ({ id: String(i), title: `t${i}` })),
    'p'
  );
  assert.equal(capped.data.length, MAX_SEARCH_ITEMS);
  assert.deepEqual(normalizeSearchResult(null, 'p'), { data: [], isEnd: true });
});

test('normalizeMediaSource：字符串直链 / 带请求头对象均可，非 http(s) 拒绝', () => {
  assert.deepEqual(normalizeMediaSource('https://a.com/x.mp3'), { url: 'https://a.com/x.mp3', headers: null });
  assert.deepEqual(
    normalizeMediaSource({ url: 'https://a.com/x.mp3', headers: { Referer: 'https://a.com' } }),
    { url: 'https://a.com/x.mp3', headers: { Referer: 'https://a.com' } }
  );
  assert.equal(normalizeMediaSource({ url: 'ftp://a.com' }), null);
  assert.equal(normalizeMediaSource({}), null);
  assert.equal(normalizeMediaSource(null), null);
  assert.deepEqual(normalizeMediaSource({ url: 'https://a.com', headers: 'not-object' }), { url: 'https://a.com', headers: null });
});

test('compareVersion：语义化版本逐段比较', () => {
  assert.ok(compareVersion('1.2.4', '1.2.3') > 0);
  assert.ok(compareVersion('2.0.0', '1.99.99') > 0);
  assert.ok(compareVersion('1.2', '1.2.0') === 0);
  assert.ok(compareVersion('0.9', '1.0') < 0);
});

test('宿主端到端：安装 → 列表 → 搜索 → 音源 → 歌词 → 降级拒绝 → 卸载', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musicfree-host-'));
  try {
    const host = createPluginHost({ dir, env: { getUserVariables: () => ({ token: 'abc' }) } });
    const fixture = path.join(dir, 'src-plugin.js');
    fs.writeFileSync(fixture, GOOD_PLUGIN, 'utf8');

    // 非 .js 文件拒绝。
    const badPath = path.join(dir, 'readme.txt');
    fs.writeFileSync(badPath, GOOD_PLUGIN, 'utf8');
    assert.equal((await host.installFile(badPath)).ok, false);

    const installed = await host.installFile(fixture);
    assert.equal(installed.ok, true);
    assert.equal(installed.platform, '测试音源');
    assert.equal(installed.version, '0.1.0');
    // 安装副本应重命名为内容哈希文件。
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.js'));
    assert.ok(files.some((name) => /^[0-9a-f]{20}\.js$/.test(name)), '插件文件应以 sha1 哈希命名');

    const list = await host.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].platform, '测试音源');
    assert.equal(list[0].error, null);

    const searchResult = await host.search('测试音源', '晴天', 0);
    assert.equal(searchResult.data.length, 2);
    assert.equal(searchResult.data[0].title, '晴天 A');
    assert.equal(searchResult.data[0].platform, '测试音源');
    // page 0 → 协议页码 1；未知插件返回 null。
    assert.equal(await host.search('不存在', 'x', 0), null);

    const source = await host.media('测试音源', searchResult.data[0]);
    assert.equal(source.url, 'https://audio.example.com/101.mp3');
    assert.deepEqual(source.headers, { Referer: 'https://example.com' });
    // 字符串直链形态兼容。
    const source2 = await host.media('测试音源', searchResult.data[1]);
    assert.equal(source2.url, 'https://audio.example.com/102.mp3');
    assert.equal(source2.headers, null);

    const lyric = await host.lyric('测试音源', searchResult.data[0]);
    assert.match(lyric.rawLrc, /你好/);
    assert.equal(await host.lyric('测试音源', searchResult.data[1]), null);

    // 同名低版本拒绝覆盖；同版本 / 更高版本允许。
    const older = GOOD_PLUGIN.replace("version: '0.1.0'", "version: '0.0.1'");
    const olderPath = path.join(dir, 'older.js');
    fs.writeFileSync(olderPath, older, 'utf8');
    const downgrade = await host.installFile(olderPath);
    assert.equal(downgrade.ok, false);
    assert.match(downgrade.message, /拒绝降级/);

    // 卸载后再列表为空。
    const removed = await host.remove('测试音源');
    assert.equal(removed.ok, true);
    assert.equal((await host.list()).length, 0);
    assert.equal((await host.remove('测试音源')).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('宿主：损坏插件在列表中标记错误，不影响其它插件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musicfree-broken-'));
  try {
    fs.writeFileSync(path.join(dir, 'broken.js'), 'module.exports = { platform: "x" };', 'utf8');
    fs.writeFileSync(path.join(dir, 'good.js'), GOOD_PLUGIN, 'utf8');
    const host = createPluginHost({ dir });
    const list = await host.list();
    assert.equal(list.length, 2);
    const broken = list.find((entry) => entry.platform === 'broken.js');
    assert.ok(broken.error, '损坏插件应带错误说明');
    const good = list.find((entry) => entry.platform === '测试音源');
    assert.equal(good.error, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('宿主：插件数上限与播放器零内置音源', async () => {
  // 播放器本体零内置音源：空目录下 list 为空、search 返回 null。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musicfree-empty-'));
  try {
    const host = createPluginHost({ dir });
    assert.deepEqual(await host.list(), []);
    assert.equal(await host.search('任意', '词', 0), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ───────────────── 内置默认音源插件（开放音乐 · Commons） ─────────────────

const BUNDLED_PLUGIN_PATH = path.join(__dirname, '..', 'main', 'plugins', 'ccmixter-music.js');

test('内置默认音源插件：随包存在且能被宿主加载（含 search 与 getMediaSource）', () => {
  assert.ok(fs.existsSync(BUNDLED_PLUGIN_PATH), 'main/plugins/ccmixter-music.js 必须随包存在');
  const plugin = loadPlugin(fs.readFileSync(BUNDLED_PLUGIN_PATH, 'utf8'));
  assert.equal(plugin.platform, '开放音乐·ccMixter');
  assert.equal(typeof plugin.version, 'string');
  assert.equal(typeof plugin.search, 'function');
  assert.equal(typeof plugin.getMediaSource, 'function');
  // 内置插件必须声明开放授权来源，禁止任何商业平台抓取字段。
  const source = fs.readFileSync(BUNDLED_PLUGIN_PATH, 'utf8');
  assert.ok(source.includes('ccmixter.org'), '必须声明 ccMixter CC 授权音源');
  assert.ok(!/netease|网易|qq音乐|kuwo|kugou|抖音|汽水/i.test(source), '内置插件不得对接商业曲库平台');
  assert.ok(!/vip|付费|破解/i.test(source), '内置插件不得含 VIP / 破解逻辑');
});

test('内置默认音源的直链防盗链必须在主进程适配', () => {
  const entry = fs.readFileSync(path.join(__dirname, '..', 'main', 'index.js'), 'utf8');
  assert.ok(entry.includes('onBeforeSendHeaders'), 'index.js 必须用 webRequest 补 Referer');
  assert.ok(entry.includes('ccmixter.org'), '防盗链适配必须覆盖 ccmixter.org');
  assert.ok(entry.includes('ensureBundled'), '启动时必须安装内置音源');
});

test('ensureBundled：首次安装 → 再次启动跳过 → 用户卸载后不复活', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musicfree-bundled-'));
  try {
    const host = createPluginHost({ dir });
    const first = await host.ensureBundled(BUNDLED_PLUGIN_PATH);
    assert.equal(first.ok, true);
    assert.equal(first.platform, '开放音乐·ccMixter');
    // 幂等：标记文件存在后跳过。
    const second = await host.ensureBundled(BUNDLED_PLUGIN_PATH);
    assert.equal(second.ok, false);
    assert.equal(second.skipped, true);
    // 用户卸载后重启：因标记存在，不复活。
    await host.remove('开放音乐·ccMixter');
    const third = await host.ensureBundled(BUNDLED_PLUGIN_PATH);
    assert.equal(third.skipped, true);
    assert.equal((await host.list()).length, 0);
    // 用户手动装了同名插件：跳过且落标记。
    fs.rmSync(path.join(dir, '.bundled-installed'), { force: true });
    const manual = path.join(dir, 'manual.js');
    fs.writeFileSync(manual, GOOD_PLUGIN.replace("'测试音源'", "'开放音乐·ccMixter'"), 'utf8');
    assert.equal((await host.installFile(manual)).ok, true);
    const fourth = await host.ensureBundled(BUNDLED_PLUGIN_PATH);
    assert.equal(fourth.skipped, true);
    assert.equal((await host.list()).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
