'use strict';

/**
 * 网络能力测试：连通性探测 / IP 定位 / 天气 / 新闻 / ipc.handleChat 网络直答。
 * 全部请求通过注入 fetch 桩完成，零真实网络。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');

/**
 * 在 electron 桩下加载模块（与 integration.test.js 同款，避免 require.cache 串扰）。
 * @param {string} relativePath 模块路径
 * @param {object} electronMock electron 桩
 * @returns {object} 模块导出
 */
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
  const handlers = new Map();
  return {
    handlers,
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); }
  };
}

/** 构造 fetch 桩：按 URL 前缀路由到响应工厂。 */
function makeFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    for (const [prefix, factory] of routes) {
      if (String(url).startsWith(prefix)) {
        const response = typeof factory === 'function' ? factory(url) : factory;
        if (response instanceof Error) throw response;
        return response;
      }
    }
    throw new Error(`fetch 桩未覆盖: ${url}`);
  };
  return { impl, calls };
}

function jsonResponse(body, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body, text: async () => JSON.stringify(body) };
}

function xmlResponse(xml, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => { throw new Error('not json'); }, text: async () => xml };
}

// ───────────────────────── 连通性探测 ─────────────────────────

test('net-status：探测成功视为在线（任何 HTTP 响应都算可达）', async () => {
  const { createNetService, probeOnce } = loadWithElectron('main/net-status.js', {});
  assert.equal(await probeOnce(async () => ({ ok: false, status: 404 }), 'https://x', new AbortController().signal), true,
    '404 也证明网络可达');
  const { impl } = makeFetch([['https://www.baidu.com', { ok: true, status: 200 }]]);
  const svc = createNetService({ fetchImpl: impl, now: () => 1000 });
  const status = await svc.checkOnline();
  assert.equal(status.online, true);
  assert.equal(status.checkedAt, 1000);
});

test('net-status：全部探测失败视为离线，缓存 30 秒内不再探测', async () => {
  const { createNetService } = loadWithElectron('main/net-status.js', {});
  let now = 1000;
  const { impl, calls } = makeFetch([
    ['https://www.baidu.com', new Error('ECONNREFUSED')],
    ['https://cn.bing.com', new Error('ECONNREFUSED')]
  ]);
  const svc = createNetService({ fetchImpl: impl, now: () => now });
  assert.equal((await svc.checkOnline()).online, false);
  assert.equal(calls.length, 2, '两个探测端点都被尝试');
  // 缓存生效：不新增请求
  const cached = await svc.checkOnline();
  assert.equal(cached.online, false);
  assert.equal(calls.length, 2);
  // 强制绕过缓存 + 过期：恢复探测
  now += 30001;
  await svc.checkOnline();
  assert.equal(calls.length, 4);
  assert.deepEqual(svc.cachedStatus(), { online: false, checkedAt: now });
});

test('net-status：轮询状态变化时触发回调，恢复时再触发', async () => {
  const { createNetService, POLL_INTERVAL_MS } = loadWithElectron('main/net-status.js', {});
  assert.ok(POLL_INTERVAL_MS > 0);
  const events = [];
  let online = false;
  const { impl } = makeFetch([['https://www.baidu.com', () => (online ? { ok: true, status: 200 } : new Error('down'))]]);
  const svc = createNetService({ fetchImpl: impl });
  const stop = svc.startPolling({ emit: (channel, payload) => events.push({ channel, payload }), intervalMs: 10 });
  await new Promise((resolve) => setTimeout(resolve, 40));
  online = true;
  await new Promise((resolve) => setTimeout(resolve, 40));
  stop();
  assert.ok(events.length >= 1, '至少推送一次状态变化');
  assert.ok(events.some((event) => event.payload.online === true), '恢复联网时推送携带最新状态');
});

// ───────────────────────── IP 定位 ─────────────────────────

test('geo：解析 ip-api 成功响应并缓存', async () => {
  const { createGeoService } = loadWithElectron('main/geo.js', {});
  const { impl, calls } = makeFetch([
    ['http://ip-api.com', jsonResponse({ status: 'success', country: '中国', regionName: '广东省', city: '深圳', lat: 22.54, lon: 114.06 })]
  ]);
  const geo = createGeoService({ fetchImpl: impl, now: () => 1000 });
  const location = await geo.locate();
  assert.equal(location.city, '深圳');
  assert.equal(location.region, '广东省');
  assert.equal(location.lat, 22.54);
  await geo.locate();
  assert.equal(calls.length, 1, '缓存期内不重复请求');
  assert.deepEqual(geo.cachedLocation(), location);
});

test('geo：主源失败自动切换兜底源，全失败返回 null', async () => {
  const { createGeoService, normalizeLocation } = loadWithElectron('main/geo.js', {});
  const { impl, calls } = makeFetch([
    ['http://ip-api.com', new Error('timeout')],
    ['https://ipapi.co', jsonResponse({ city: '北京', region: '北京市', latitude: 39.9, longitude: 116.4 })]
  ]);
  const geo = createGeoService({ fetchImpl: impl, now: () => 1000 });
  const location = await geo.locate({ force: true });
  assert.equal(location.city, '北京');
  assert.equal(calls.length, 2);
  assert.equal(await createGeoService({
    fetchImpl: async () => { throw new Error('down'); },
    now: () => 1000
  }).locate({ force: true }), null, '全失败收敛为 null');
  assert.equal(normalizeLocation({ city: 'x', lat: 'bad', lon: 1 }), null, '非法坐标拒绝');
});

// ───────────────────────── 天气 ─────────────────────────

test('weather：解析 Open-Meteo 当前天气并生成中文回复', async () => {
  const weather = loadWithElectron('main/weather.js', {});
  const { impl, calls } = makeFetch([
    ['https://api.open-meteo.com', jsonResponse({ current: { temperature_2m: 12.4, apparent_temperature: 10.1, relative_humidity_2m: 45, weather_code: 3, wind_speed_10m: 8 } })]
  ]);
  const wx = await weather.fetchCurrentWeather({ lat: 22.54, lon: 114.06 }, { fetchImpl: impl });
  assert.equal(wx.temperature, 12.4);
  assert.equal(weather.describeWeatherCode(3), '阴');
  assert.equal(weather.describeWeatherCode(61), '有雨');
  assert.equal(weather.describeWeatherCode(95), '雷雨');
  assert.equal(weather.describeWeatherCode(0), '晴');
  const reply = weather.formatWeatherReply({ city: '深圳', region: '广东省', ...wx });
  assert.match(reply, /深圳/);
  assert.match(reply, /12℃/);
  assert.match(reply, /湿度/);
  assert.ok(calls[0].includes('latitude=22.54'), '请求只携带经纬度数字');
  assert.equal(await weather.fetchCurrentWeather(null, { fetchImpl: impl }), null, '非法入参收敛为 null');
});

// ───────────────────────── 新闻 ─────────────────────────

test('news：解析百度热搜榜并格式化 TOP 榜回复', async () => {
  const news = loadWithElectron('main/news.js', {});
  const baiduBody = {
    success: true,
    data: { cards: [{ content: [
      { word: '热搜一', desc: '描述一', rawUrl: 'https://www.baidu.com/s?wd=1' },
      { word: '热搜二', desc: '', url: 'https://www.baidu.com/s?wd=2' },
      { word: '坏数据', desc: '', url: 'javascript:alert(1)' },
      { word: '' }
    ] }] }
  };
  const normalized = news.normalizeBaiduHot(baiduBody, 1000);
  assert.equal(normalized.items.length, 3, '无标题条目剔除，坏链接条目保留正文');
  assert.equal(normalized.items[0].title, '热搜一');
  assert.equal(normalized.items[2].url, '', '伪协议链接不进入条目');
  assert.equal(normalized.digest.provider, 'baidu');
  assert.equal(normalized.digest.sources.length, 2, '两个有效链接进入来源，伪协议被剔除');
  assert.equal(news.normalizeBaiduHot({}, 1).items.length, 0, '结构变化时收敛为空');
  const reply = news.formatHotReply(normalized.items);
  assert.match(reply, /百度热搜 TOP3/);
  assert.match(reply, /1\. 热搜一/);
  assert.equal(news.formatHotReply([]), '');
});

test('news：extractNewsQuery 改写检索词，概念问法不触发新闻意图', async () => {
  const news = loadWithElectron('main/news.js', {});
  const nlp = loadWithElectron('main/nlp.js', {});
  assert.equal(news.extractNewsQuery('最新AI新闻'), 'AI');
  assert.equal(news.extractNewsQuery('今天有什么新闻'), '');
  assert.equal(news.extractNewsQuery('帮我看看新能源汽车的热点'), '新能源汽车');
  assert.equal(nlp.isNewsQuery('看看今日新闻'), true);
  assert.equal(nlp.isNewsQuery('新闻稿怎么写'), false, '新闻写作概念不触发新闻直答');
  assert.equal(nlp.isNewsQuery('今天天气怎么样'), false);
  assert.equal(nlp.isWeatherQuery('今天天气怎么样'), true);
  assert.equal(nlp.isWeatherQuery('天气 API 怎么调用'), false, '天气开发问法不触发天气直答');
  assert.equal(nlp.isWeatherQuery('我好累'), false);
});

test('news：Bing 新闻 RSS 检索产出 SearchDigest', async () => {
  const news = loadWithElectron('main/news.js', {});
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Bing: News</title>
  <item><title>AI 取得新突破</title><link>https://news.example.com/1</link><description>AI 领域的最新进展。</description></item>
  <item><title>与检索无关的内容</title><link>https://news.example.com/2</link><description>完全无关的话题。</description></item>
  </channel></rss>`;
  const { impl, calls } = makeFetch([['https://cn.bing.com/search?format=rss', xmlResponse(rss)]]);
  const digest = await news.searchNewsDigest('AI', { fetchImpl: impl, now: 5000 });
  assert.ok(digest, '应产出摘要');
  assert.equal(digest.provider, 'bing-news');
  assert.ok(digest.points.some((point) => point.includes('AI')), '无关条目被相关性过滤');
  assert.ok(calls[0].includes('AI'), '请求仅携带编码后的检索词');
  assert.ok(calls[0].includes('%20'), '检索词追加新闻关键词聚焦资讯源');
  assert.equal(await news.searchNewsDigest('', { fetchImpl: impl }), null);
});

// ───────────────────────── handleChat 网络直答 ─────────────────────────

function makeChatDeps(overrides = {}) {
  return {
    store: {
      getSettings: () => ({
        ai: { apiKey: '', model: '', baseUrl: '', timeoutMs: 100 },
        appearance: { type: '2d', skin: 'rich-cat', model: '' }
      })
    },
    files: { search: () => [] },
    ai: { chat: async () => ({ reply: 'AI', usedAI: true, kind: 'text' }) },
    ...overrides
  };
}

test('handleChat：离线时返回明确的「无法访问互联网」回复，不调用 AI/搜索', async () => {
  const { handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  const calls = { ai: 0, search: 0 };
  const deps = makeChatDeps({
    ai: { chat: async () => { calls.ai += 1; return { reply: 'AI', usedAI: true }; } },
    search: {
      needsWebSearch: () => true,
      searchWeb: async () => { calls.search += 1; return null; },
      buildDigestReply: (text) => `摘要:${text}`
    },
    net: { checkOnline: async () => ({ online: false, checkedAt: 1 }), cachedStatus: () => ({ online: false, checkedAt: 1 }) }
  });
  const turn = await handleChat('量子计算是什么', deps);
  assert.equal(turn.offline, true, '离线须显式标记');
  assert.match(turn.reply, /无法访问互联网/);
  assert.equal(turn.fallbackReason, 'offline');
  assert.equal(calls.ai, 0, '离线不得调用 AI');
  assert.equal(calls.search, 0, '离线不得发起联网搜索');
});

test('handleChat：天气问题走 IP 定位直答，不打模型', async () => {
  const { handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  const calls = { ai: 0, weather: 0 };
  const deps = makeChatDeps({
    ai: { chat: async () => { calls.ai += 1; return { reply: 'AI', usedAI: true }; } },
    net: {
      checkOnline: async () => ({ online: true, checkedAt: 1 }),
      cachedStatus: () => ({ online: true, checkedAt: 1 }),
      getWeather: async () => {
        calls.weather += 1;
        return { city: '深圳', region: '广东省', temperature: 25, apparent: 26, humidity: 60, weatherCode: 1, windSpeed: 5 };
      },
      getHotNews: async () => null,
      searchNews: async () => null
    }
  });
  const turn = await handleChat('今天天气怎么样', deps);
  assert.equal(turn.kind, 'weather');
  assert.match(turn.reply, /深圳/);
  assert.match(turn.reply, /25℃/);
  assert.equal(calls.ai, 0, '确定性天气数据不打模型');
  assert.equal(calls.weather, 1);
  assert.equal(turn.offline, false);
});

test('handleChat：热搜问题返回百度热搜榜并携带摘要来源', async () => {
  const { handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  const deps = makeChatDeps({
    net: {
      checkOnline: async () => ({ online: true, checkedAt: 1 }),
      cachedStatus: () => ({ online: true, checkedAt: 1 }),
      getWeather: async () => null,
      getHotNews: async () => ({
        items: [{ title: '热搜A', url: 'https://www.baidu.com/s?wd=a' }],
        digest: {
          query: '百度热搜', title: '百度实时热搜榜', points: ['热搜A'],
          sources: [{ title: '热搜A', url: 'https://www.baidu.com/s?wd=a' }], provider: 'baidu', fetchedAt: 1
        }
      }),
      searchNews: async () => null
    }
  });
  const turn = await handleChat('今天有什么新闻', deps);
  assert.equal(turn.kind, 'news');
  assert.match(turn.reply, /百度热搜/);
  assert.match(turn.reply, /热搜A/);
  assert.equal(turn.digest.provider, 'baidu', 'UI 依据 digest 渲染来源链接');
  assert.equal(turn.usedAI, false);
});

test('handleChat：带关键词的新闻问题走 Bing 新闻检索 + 结构化摘要回复', async () => {
  const { handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  const calls = { newsQuery: '' };
  const deps = makeChatDeps({
    net: {
      checkOnline: async () => ({ online: true, checkedAt: 1 }),
      cachedStatus: () => ({ online: true, checkedAt: 1 }),
      getWeather: async () => null,
      getHotNews: async () => null,
      searchNews: async (query) => {
        calls.newsQuery = query;
        return {
          query, searchQuery: query, title: query, points: ['AI 芯片需求大涨'],
          sources: [{ title: '报道', url: 'https://news.example.com/1' }], provider: 'bing-news', fetchedAt: 1
        };
      }
    }
  });
  const turn = await handleChat('最新AI新闻', deps);
  assert.equal(turn.kind, 'news');
  assert.equal(calls.newsQuery, 'AI', '新闻词噪声被剔除后再检索');
  assert.match(turn.reply, /AI 芯片需求大涨/);
  assert.match(turn.reply, /来源/);
});

test('handleChat：在线但天气/新闻源全部失败时，回退到原有搜索/AI 流程', async () => {
  const { handleChat } = loadWithElectron('main/ipc.js', { ipcMain: makeIpcMain() });
  const calls = { ai: 0 };
  const deps = makeChatDeps({
    store: {
      getSettings: () => ({
        ai: { apiKey: 'sk-test', model: '', baseUrl: '', timeoutMs: 100 },
        appearance: { type: '2d', skin: 'rich-cat', model: '' }
      })
    },
    ai: { chat: async () => { calls.ai += 1; return { reply: 'AI', usedAI: true, kind: 'text' }; } },
    net: {
      checkOnline: async () => ({ online: true, checkedAt: 1 }),
      cachedStatus: () => ({ online: true, checkedAt: 1 }),
      getWeather: async () => null,
      getHotNews: async () => null,
      searchNews: async () => null
    }
  });
  const turn = await handleChat('今天天气怎么样', deps);
  assert.equal(turn.reply, 'AI', '天气源失败回退 AI 原流程');
  assert.equal(calls.ai, 1);
});

test('IPC：net:status 返回在线状态与定位城市（不泄露经纬度到渲染层）', async () => {
  const ipcMain = makeIpcMain();
  const { IPC, registerAll } = loadWithElectron('main/ipc.js', { ipcMain });
  const deps = {
    winMgr: { send: () => {} },
    store: {
      getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }),
      maskSettings: () => ({})
    },
    files: { status: () => ({}), search: () => [], rebuild: async () => ({}), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    net: {
      checkOnline: async () => ({ online: true, checkedAt: 42 }),
      cachedStatus: () => ({ online: true, checkedAt: 42 }),
      locate: async () => ({ city: '深圳', region: '广东省', country: '中国', lat: 22.54, lon: 114.06 })
    }
  };
  registerAll(deps);
  const handler = ipcMain.handlers.get(IPC.NET_STATUS);
  assert.ok(handler, 'net:status 必须注册 handler');
  const result = await handler({}, {});
  assert.equal(result.ok, true);
  assert.equal(result.data.online, true);
  assert.equal(result.data.location.city, '深圳');
  assert.ok(!('lat' in result.data.location), '经纬度不下发渲染层');
  assert.ok(!('lon' in result.data.location), '经纬度不下发渲染层');
});
