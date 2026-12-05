'use strict';

/**
 * 片源抽象层测试：契约 / 域模型 / 选流规则 / 演示 Provider / 注册表与降级。
 *
 * 这层是「换片源不改 UI」的保证，所以重点测三件事：
 *   1. 半成品 Provider 必须被立刻拒绝，而不是等到用户点进页面才白屏；
 *   2. 选流规则不能把无法解码的流当成可播（否则就是静默黑屏）；
 *   3. 真实片源失败必须降级并说明原因，播放类绝不拿演示分镜顶替。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/** 把 ESM 源码桥接成 CJS 纯函数模块（沿用 drama.test.js 的做法）。 */
function loadEsm(rel, names, deps = {}) {
  let src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  src = src.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '');
  // 注意必须覆盖 `export async function`，否则 providers.js 会以 SyntaxError 收场
  src = src.replace(/\bexport\s+(?=(async\s+)?(function|const|let|class)\b)/g, '');
  const keys = Object.keys(deps);
  const fn = new Function(...keys, `${src}\nreturn {${names.join(',')}};`);
  return fn(...keys.map((k) => deps[k]));
}

const R = loadEsm('renderer/drama/repositories.js', [
  'ApiError', 'API_ERROR_MESSAGES', 'toApiError', 'normalizeHex',
  'createDrama', 'createDramaPage', 'createEpisodeInfo', 'createStreamInfo', 'createPlaybackBundle',
  'createDanmakuCue', 'createSearchCandidate', 'createSearchPage', 'createSearchHome',
  'createFilterGroup', 'createRankTab', 'createRankEntry', 'createRankPage', 'createSeriesDetail',
  'UNDECODABLE_CODECS', 'isUndecodableCodec', 'streamIsUndecodable', 'canPlayStream',
  'bundleHasPlayableStream', 'bundleAllUndecodable', 'pickPlayableStream', 'preferredStream', 'streamLabel',
  'CATALOG_METHODS', 'RANK_METHODS', 'PLAYBACK_METHODS',
  'assertCatalogRepository', 'assertRankRepository', 'assertPlaybackRepository', 'assertProvider'
]);

const data = loadEsm('renderer/drama/data.js', ['buildCatalog', 'hashString', 'CATALOG']);

const M = loadEsm('renderer/drama/mock-repositories.js', ['createMockProvider', 'MOCK_PAGE_SIZE'], {
  buildCatalog: data.buildCatalog,
  hashString: data.hashString,
  ApiError: R.ApiError,
  createDrama: R.createDrama,
  createDramaPage: R.createDramaPage,
  createEpisodeInfo: R.createEpisodeInfo,
  createPlaybackBundle: R.createPlaybackBundle,
  createDanmakuCue: R.createDanmakuCue,
  createSearchPage: R.createSearchPage,
  createSearchHome: R.createSearchHome,
  createSearchCandidate: R.createSearchCandidate,
  createFilterGroup: R.createFilterGroup,
  createRankPage: R.createRankPage,
  createRankTab: R.createRankTab,
  createRankEntry: R.createRankEntry,
  createSeriesDetail: R.createSeriesDetail
});

const P = loadEsm('renderer/drama/providers.js', [
  'registerProvider', 'listProviders', 'hasProvider', 'withFallback', 'createRepositories', 'describePlaybackFailure'
], {
  ApiError: R.ApiError,
  toApiError: R.toApiError,
  assertProvider: R.assertProvider,
  bundleHasPlayableStream: R.bundleHasPlayableStream,
  bundleAllUndecodable: R.bundleAllUndecodable,
  CATALOG_METHODS: R.CATALOG_METHODS,
  createMockProvider: M.createMockProvider
});

/* ── 契约 ── */

test('契约：三个仓库的方法清单与上游一致，且演示 Provider 全部满足', () => {
  assert.deepEqual([...R.CATALOG_METHODS], [
    'discoverFeed', 'searchPage', 'suggest', 'searchHome', 'categorySeries', 'filter', 'filterPanel', 'seriesDetail', 'newReleases'
  ]);
  assert.deepEqual([...R.RANK_METHODS], ['rankPage']);
  assert.deepEqual([...R.PLAYBACK_METHODS], ['episodes', 'resolve', 'resolveForPlayback', 'invalidate', 'danmaku']);
  const provider = M.createMockProvider();
  assert.doesNotThrow(() => R.assertProvider(provider, '演示数据'));
});

test('契约：半成品 Provider 必须被立刻拒绝并指出缺哪个方法', () => {
  const broken = { catalog: { discoverFeed: async () => ({}) }, rank: {}, playback: {} };
  assert.throws(() => R.assertCatalogRepository(broken.catalog, '测试源'), /缺少方法：searchPage, suggest/);
  assert.throws(() => R.assertRankRepository(broken.rank, '测试源'), /缺少方法：rankPage/);
  assert.throws(() => R.assertPlaybackRepository(broken.playback, '测试源'), /缺少方法：episodes, resolve, resolveForPlayback, invalidate, danmaku/);
  assert.throws(() => R.assertProvider(null, '测试源'), /不是一个对象/);
  assert.throws(() => R.assertProvider({ catalog: {}, rank: {}, playback: {} }, '测试源'), /缺少方法/);
});

/* ── 域模型 ── */

test('域模型：createDrama 归一化脏数据（色板 / 评分越界 / 缺字段）', () => {
  const d = R.createDrama({
    id: 'x', title: '测试', kind: '短剧', category: '都市', tags: ['甜宠', '', null],
    episodeCount: '12', rating: 99, viewers: '1.2万', description: 'desc',
    coverColors: ['#ABCDEF', 'not-a-color'], badge: '新剧', seasonCount: 3
  });
  assert.equal(d.episodeCount, 12);
  assert.equal(d.rating, 10, '评分必须夹到 0–10');
  assert.deepEqual(d.tags, ['甜宠'], '空标签要丢掉');
  assert.deepEqual(d.coverColors, ['#ABCDEF', '#666666', '#999999'], '非法色值要退回默认');
  assert.deepEqual(d.cover, { from: '#ABCDEF', to: '#666666', glow: '#999999', angle: 135 });
  assert.equal(d.seasonCount, 3);
  assert.equal(d.coverUrl, '');
  assert.equal(d.badge, '新剧');
  // 缺字段也不能崩
  const bare = R.createDrama({});
  assert.equal(bare.title, '未命名');
  assert.equal(bare.episodeCount, 0);
  assert.equal(bare.badge, null);
  assert.equal(bare.coverColors.length, 3);
});

test('域模型：StreamInfo 区分真实地址与程序化分镜，frame 流无地址也保留时间轴', () => {
  const frame = R.createStreamInfo({ definition: '标清', source: 'frame', timeline: { frames: [{ durationMs: 100 }], durationMs: 100 } });
  assert.equal(frame.source, 'frame');
  assert.equal(frame.url, '');
  assert.equal(frame.timeline.frames.length, 1);
  const broken = R.createStreamInfo({ definition: '标清', source: 'frame', timeline: { frames: [] } });
  assert.equal(broken.timeline, null, '空时间轴必须归一成 null，否则会被当成可播');
  const video = R.createStreamInfo({ url: 'https://example.com/a.m3u8', hls: true, height: 720, codec: 'avc1' });
  assert.equal(video.source, 'video');
  assert.equal(video.hls, true);
  assert.equal(R.streamLabel(video), '标清 · HLS');
});

test('域模型：PlaybackBundle 同时给出毫秒与秒时长，并带回分集信息', () => {
  const b = R.createPlaybackBundle({ episodeId: 'e1', durationMs: 18150, episode: { id: 'e1', seriesId: 's1', number: 2, title: '第二集', durationMs: 18150 } });
  assert.equal(b.durationMs, 18150);
  assert.equal(b.durationSeconds, 18);
  assert.equal(b.episode.number, 2);
  assert.equal(b.contentKeyHex, '');
});

/* ── 选流规则 ── */

test('选流：优先未加密，其次分辨率最高', () => {
  const bundle = R.createPlaybackBundle({
    episodeId: 'e1',
    streams: [
      { definition: '高清', url: 'a', height: 1080, protected: true, encryption: 'cenc-aes-ctr' },
      { definition: '标清', url: 'b', height: 720 },
      { definition: '高清', url: 'c', height: 1080 }
    ],
    contentKeyHex: '00112233445566778899aabbccddeeff'
  });
  const picked = R.pickPlayableStream(bundle);
  assert.equal(picked.url, 'c', '有未加密的 1080p 就不要选加密的');
  assert.equal(R.pickPlayableStream(bundle, { definition: '标清' }).url, 'b');
  assert.equal(R.pickPlayableStream(bundle, { definition: '4K' }), null, '不存在的档位必须返回 null');
  assert.equal(R.preferredStream(bundle).url, 'c');
});

test('选流：加密流没拿到密钥时不可播；全部不可解码必须能被识别', () => {
  const noKey = R.createPlaybackBundle({
    episodeId: 'e1',
    streams: [{ definition: '高清', url: 'a', height: 1080, protected: true }]
  });
  assert.equal(R.canPlayStream(noKey.streams[0], noKey), false);
  assert.equal(R.bundleHasPlayableStream(noKey), false);
  assert.equal(R.bundleAllUndecodable(noKey), false, '没有地址以外的候选时不算「全部不可解码」');

  const badCodec = R.createPlaybackBundle({
    episodeId: 'e1',
    streams: [
      { definition: '高清', url: 'a', codec: 'bytevc2', height: 1080 },
      { definition: '标清', url: 'b', codec: 'bytevc2', height: 720 },
      { definition: '流畅', url: '' }
    ]
  });
  assert.equal(R.bundleAllUndecodable(badCodec), true);
  assert.equal(R.bundleHasPlayableStream(badCodec), false);
  assert.equal(R.pickPlayableStream(badCodec), null, '不可解码的流绝不能被选中，否则就是静默黑屏');
  assert.match(P.describePlaybackFailure(null, badCodec), /编码本机播放器解不了/);

  const empty = R.createPlaybackBundle({ episodeId: 'e1', streams: [{ definition: '高清', url: 'a', height: 1080, protected: true }] });
  assert.match(P.describePlaybackFailure(null, empty), /没有可播放的线路/);
  assert.match(P.describePlaybackFailure(new R.ApiError({ code: 'TRANSPORT' }), null), /网络异常/);
});

test('选流：frame 流靠时间轴判定可播，没有时间轴就不算', () => {
  const bundle = R.createPlaybackBundle({
    episodeId: 'e1',
    streams: [{ definition: '标清', source: 'frame', timeline: { frames: [{ durationMs: 100 }], durationMs: 100 } }]
  });
  assert.equal(R.bundleHasPlayableStream(bundle), true);
  const broken = R.createPlaybackBundle({ episodeId: 'e1', streams: [{ definition: '标清', source: 'frame' }] });
  assert.equal(R.bundleHasPlayableStream(broken), false);
});

/* ── 错误模型 ── */

test('错误模型：ApiError 给面向用户的中文文案，未知错误码保持中性', () => {
  assert.equal(new R.ApiError({ code: 'RATE_LIMITED' }).userMessage, '请求太频繁了，稍等一下再试');
  assert.equal(new R.ApiError({ code: 'CONTENT_UNAVAILABLE' }).userMessage, '内容已下架或暂不可用');
  assert.equal(new R.ApiError({ code: 'SOMETHING_NEW' }).userMessage, '内容暂时获取失败，请稍后重试');
  const e = new R.ApiError({ code: 'RATE_LIMITED', retryable: true, retryAfterMs: 1500 });
  assert.equal(e.retryable, true);
  assert.equal(e.retryAfterMs, 1500);
  assert.equal(R.ApiError.is(e), true);
  assert.equal(R.ApiError.is(new Error('x')), false);
  // 底层异常必须被归一化，不能把栈甩给 UI
  const wrapped = R.toApiError(new TypeError('boom'));
  assert.equal(wrapped.name, 'ApiError');
  assert.equal(wrapped.code, 'TRANSPORT');
  assert.equal(wrapped.retryable, true);
  assert.equal(R.toApiError(e), e, '已经是 ApiError 就原样返回');
  for (const code of Object.keys(R.API_ERROR_MESSAGES)) {
    assert.ok(R.API_ERROR_MESSAGES[code].length > 0, `${code} 必须有文案`);
  }
});

/* ── 演示 Provider ── */

test('演示 Provider：discoverFeed 游标分页，两页正好 12 部且不重复', async () => {
  const p = M.createMockProvider();
  const first = await p.catalog.discoverFeed('推荐');
  assert.equal(first.items.length, M.MOCK_PAGE_SIZE);
  assert.equal(first.hasMore, true);
  assert.ok(first.cursor, '有下一页就必须给游标');
  const second = await p.catalog.discoverFeed('推荐', { cursor: first.cursor });
  assert.equal(second.items.length, 12 - M.MOCK_PAGE_SIZE);
  assert.equal(second.hasMore, false);
  assert.equal(second.cursor, '', '到底了游标必须为空');
  const ids = new Set([...first.items, ...second.items].map((d) => d.id));
  assert.equal(ids.size, 12);
  const beyond = await p.catalog.discoverFeed('推荐', { cursor: '999' });
  assert.deepEqual(beyond.items, []);
  assert.equal(beyond.hasMore, false);
  // 频道过滤
  const short = await p.catalog.discoverFeed('短剧');
  assert.ok(short.items.every((d) => d.kind === '短剧'));
});

test('演示 Provider：搜索 / 联想 / 搜索首页 / 分类 / 筛选面板', async () => {
  const p = M.createMockProvider();
  const hit = await p.catalog.searchPage('闪婚');
  assert.ok(hit.items.some((d) => d.id === 'flash-marriage'), '标题命中必须出现');
  // 搜索范围含简介，「夫人你马甲掉了」的简介里也有「闪婚」，所以不能断言只有一部
  assert.ok(hit.items.every((d) => [d.title, d.category, d.kind, d.description, ...d.tags].some((f) => f.includes('闪婚'))));
  assert.equal(hit.hasMore, false);
  const none = await p.catalog.searchPage('不存在的剧名xyz');
  assert.deepEqual(none.items, []);
  assert.deepEqual(await p.catalog.suggest('闪婚'), ['闪婚 短剧', '闪婚 完结', '闪婚 第一季']);
  assert.deepEqual(await p.catalog.suggest('  '), []);
  const home = await p.catalog.searchHome();
  assert.equal(home.guesses.length, 6);
  assert.ok(home.hotBoard.length > 0);
  assert.ok(home.hotBoard.every((c) => c.score.endsWith('分')));
  const cat = await p.catalog.categorySeries('古装');
  assert.ok(cat.length > 0 && cat.every((d) => d.category === '古装'));
  const panel = await p.catalog.filterPanel();
  assert.deepEqual(panel.map((g) => g.key), ['kind', 'genre', 'tags']);
  assert.ok(panel.every((g) => g.options.length > 0 && g.options.every((o) => o.label && o.value)));
  // 纯字符串选项必须原样变成 label=value（早先会静默产出空标签）
  assert.deepEqual(R.createFilterGroup({ key: 'k', name: 'n', options: ['短剧', '电影'] }).options,
    [{ label: '短剧', value: '短剧' }, { label: '电影', value: '电影' }]);
  assert.deepEqual(R.createFilterGroup({ key: 'k', name: 'n', options: [['全部', 'all'], { label: '热播' }, '', null] }).options,
    [{ label: '全部', value: 'all' }, { label: '热播', value: '热播' }]);
});

test('演示 Provider：filter 支持多维筛选与游标', async () => {
  const p = M.createMockProvider();
  const all = await p.catalog.filter({});
  assert.equal(all.items.length, M.MOCK_PAGE_SIZE);
  assert.equal(all.hasMore, true);
  const genre = await p.catalog.filter({ selections: { genre: ['古装'] } });
  assert.ok(genre.items.every((d) => d.category === '古装'));
  const combo = await p.catalog.filter({ selections: { genre: ['都市'], tags: ['甜宠'] } });
  assert.ok(combo.items.every((d) => d.category === '都市' && d.tags.includes('甜宠')));
  const none = await p.catalog.filter({ selections: { genre: ['不存在的分类'] } });
  assert.deepEqual(none.items, []);
  // 「全部」必须被当成不筛选
  const ignoreAll = await p.catalog.filter({ selections: { genre: ['全部'] } });
  assert.equal(ignoreAll.items.length, M.MOCK_PAGE_SIZE);
});

test('演示 Provider：详情 / 上新 / 未知剧集必须抛 NOT_FOUND', async () => {
  const p = M.createMockProvider();
  const detail = await p.catalog.seriesDetail('flash-marriage');
  assert.equal(detail.drama.id, 'flash-marriage');
  assert.ok(detail.related.every((d) => d.id !== 'flash-marriage'));
  await assert.rejects(() => p.catalog.seriesDetail('nope'), (err) => err.code === 'NOT_FOUND');
  const fresh = await p.catalog.newReleases();
  assert.ok(fresh.length > 0 && fresh.every((d) => d.badge === '新剧' || d.badge === '热播'));
});

test('演示 Provider：榜单三个 Tab 各自排序正确且条目带剧集', async () => {
  const p = M.createMockProvider();
  const heat = await p.rank.rankPage();
  assert.equal(heat.boardId, 'heat');
  assert.equal(heat.tabs.length, 3);
  assert.equal(heat.tabs.filter((t) => t.selected).length, 1, '只能有一个选中 Tab');
  assert.deepEqual(heat.entries.map((e) => e.rank), heat.entries.map((_, i) => i + 1));
  assert.ok(heat.entries.every((e) => e.drama && e.score));
  for (let i = 1; i < heat.entries.length; i += 1) {
    assert.ok(heat.entries[i - 1].drama.heat >= heat.entries[i].drama.heat, '热度榜必须降序');
  }
  const rating = await p.rank.rankPage({ boardId: 'rating' });
  for (let i = 1; i < rating.entries.length; i += 1) {
    assert.ok(rating.entries[i - 1].drama.rating >= rating.entries[i].drama.rating, '评分榜必须降序');
  }
  const unknown = await p.rank.rankPage({ boardId: '不存在' });
  assert.equal(unknown.boardId, 'heat', '未知榜单必须退回默认榜，而不是报错');
});

test('演示 Provider：分集 / 播放解析缓存 / invalidate / 弹幕', async () => {
  const p = M.createMockProvider();
  const eps = await p.playback.episodes('flash-marriage');
  assert.equal(eps.length, 80);
  assert.equal(eps[0].number, 1);
  assert.ok(eps.every((e) => e.seriesId === 'flash-marriage' && e.playable && e.durationMs > 0));
  await assert.rejects(() => p.playback.episodes('nope'), (err) => err.code === 'NOT_FOUND');

  const b1 = await p.playback.resolve(eps[0].id);
  const b2 = await p.playback.resolve(eps[0].id);
  assert.equal(b1, b2, '同一集必须命中缓存（真实片源的解析往往有次数限制）');
  assert.equal(b1.streams.length, 3, '演示流提供流畅/标清/高清三个档位');
  assert.deepEqual(b1.streams.map((s) => s.definition), ['流畅', '标清', '高清']);
  assert.ok(b1.streams.every((s) => s.source === 'frame' && s.timeline && s.timeline.frames.length === 6));
  assert.deepEqual(b1.streams.map((s) => s.height), [540, 720, 1080], '档位之间的分辨率必须真的不同');
  assert.equal(R.pickPlayableStream(b1, { definition: '标清' }).height, 720);
  assert.equal(b1.episode.id, eps[0].id);
  assert.equal(R.bundleHasPlayableStream(b1), true);
  p.playback.invalidate(eps[0].id);
  const b3 = await p.playback.resolve(eps[0].id);
  assert.notEqual(b3, b1, 'invalidate 之后必须重新解析');
  await assert.rejects(() => p.playback.resolve('nope-ep'), (err) => err.code === 'NOT_FOUND');
  assert.equal((await p.playback.resolveForPlayback(eps[1].id)).episodeId, eps[1].id);

  const cues = await p.playback.danmaku('flash-marriage', eps[0].id);
  assert.ok(cues.length >= 6 && cues.length <= 14);
  for (let i = 1; i < cues.length; i += 1) assert.ok(cues[i].offsetMs >= cues[i - 1].offsetMs, '弹幕必须按时间排序');
  assert.ok(cues.every((c) => c.offsetMs >= 0 && c.offsetMs <= eps[0].durationMs));
});

/* ── 注册表与降级 ── */

test('注册表：登记新片源后可按 id 创建；未知 id 降级到演示数据并说明原因', async () => {
  P.registerProvider('unit-test-empty', { label: '空片源', create: () => ({ catalog: {}, rank: {}, playback: {} }) });
  assert.equal(P.hasProvider('unit-test-empty'), true);
  assert.ok(P.listProviders().some((x) => x.id === 'unit-test-empty' && x.label === '空片源'));
  assert.throws(() => P.registerProvider('', { create: () => ({}) }), /id 不能为空/);
  assert.throws(() => P.registerProvider('bad', { label: 'x' }), /必须提供 create/);

  const unknown = await P.createRepositories('根本没登记过');
  assert.equal(unknown.mode, 'mock');
  assert.equal(unknown.status.isFallback, true);
  assert.match(unknown.status.fallbackReason, /未知片源/);

  const broken = await P.createRepositories('unit-test-empty');
  assert.equal(broken.mode, 'mock');
  assert.equal(broken.status.isFallback, true);
  assert.match(broken.status.fallbackReason, /不可用/);
  // 降级后依然能正常取数
  assert.equal((await broken.catalog.discoverFeed('推荐')).items.length, M.MOCK_PAGE_SIZE);
});

test('注册表：isReady 返回 false 或抛错时降级，并保留真实原因', async () => {
  P.registerProvider('unit-test-not-ready', { label: '未配置片源', create: () => ({ ...M.createMockProvider(), label: '未配置片源', isReady: async () => false }) });
  const notReady = await P.createRepositories('unit-test-not-ready');
  assert.equal(notReady.mode, 'mock');
  assert.match(notReady.status.fallbackReason, /还没有配置好/);

  P.registerProvider('unit-test-throws', { label: '会抛错的片源', create: () => ({ ...M.createMockProvider(), label: '会抛错的片源', isReady: async () => { throw new Error('boom'); } }) });
  const throws = await P.createRepositories('unit-test-throws');
  assert.equal(throws.mode, 'mock');
  assert.match(throws.status.fallbackReason, /不可用/);
});

test('降级：浏览类失败降级到演示数据，播放类绝不降级，弹幕失败返回空数组', async () => {
  const status = { mode: 'real', label: '真实片源', isFallback: false, fallbackReason: '', lastError: null };
  const boom = () => { throw new R.ApiError({ code: 'TRANSPORT' }); };
  const real = {
    catalog: {
      discoverFeed: boom, searchPage: boom, suggest: boom, searchHome: boom, categorySeries: boom,
      filter: boom, filterPanel: boom, seriesDetail: boom, newReleases: boom
    },
    rank: { rankPage: boom },
    playback: { episodes: boom, resolve: boom, resolveForPlayback: boom, invalidate: boom, danmaku: boom }
  };
  const wrapped = P.withFallback(real, M.createMockProvider(), status);

  const feed = await wrapped.catalog.discoverFeed('推荐');
  assert.equal(feed.items.length, M.MOCK_PAGE_SIZE, '浏览类必须降级');
  assert.equal(status.isFallback, true);
  assert.match(status.fallbackReason, /网络异常/);
  assert.ok((await wrapped.rank.rankPage()).entries.length > 0);
  assert.equal((await wrapped.catalog.filterPanel()).length, 3);
  assert.equal((await wrapped.catalog.searchHome()).guesses.length, 6);

  await assert.rejects(() => wrapped.playback.episodes('x'), (err) => err.code === 'TRANSPORT');
  await assert.rejects(() => wrapped.playback.resolve('x'), (err) => err.code === 'TRANSPORT');
  await assert.rejects(() => wrapped.playback.resolveForPlayback('x'), (err) => err.code === 'TRANSPORT');
  assert.deepEqual(await wrapped.playback.danmaku('x', 'y'), [], '弹幕失败必须返回空数组而不是抛错');
  assert.doesNotThrow(() => wrapped.playback.invalidate('x'));
});

test('降级：真实片源恢复后 isFallback 必须清零，不能一直挂着降级标记', async () => {
  const status = { mode: 'real', label: '真实片源', isFallback: false, fallbackReason: '', lastError: null };
  let fail = true;
  const base = M.createMockProvider();
  const real = {
    ...base,
    catalog: {
      ...base.catalog,
      discoverFeed: async (...a) => {
        if (fail) throw new R.ApiError({ code: 'TRANSPORT' });
        return M.createMockProvider().catalog.discoverFeed(...a);
      }
    }
  };
  const wrapped = P.withFallback(real, M.createMockProvider(), status);
  await wrapped.catalog.discoverFeed('推荐');
  assert.equal(status.isFallback, true);
  fail = false;
  await wrapped.catalog.discoverFeed('推荐');
  assert.equal(status.isFallback, false, '成功后必须清零');
  assert.equal(status.fallbackReason, '');
  assert.equal(status.lastError, null);
});

test('演示模式：createRepositories("mock") 不标记降级，三个仓库都可用', async () => {
  const repos = await P.createRepositories('mock');
  assert.equal(repos.mode, 'mock');
  assert.equal(repos.label, '演示数据');
  assert.equal(repos.status.isFallback, false);
  assert.equal(repos.status.fallbackReason, '');
  assert.equal((await repos.catalog.discoverFeed('推荐')).items.length, M.MOCK_PAGE_SIZE);
  assert.ok((await repos.rank.rankPage()).entries.length === 12);
  assert.equal((await repos.playback.episodes('flash-marriage')).length, 80);
});
