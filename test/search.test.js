'use strict';

/**
 * 联网搜索增量单测：意图判定、隐私红线、摘要裁剪、双 provider 解析、三层降级。
 * 全程注入 fetch 桩，不发起任何真实网络请求。
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const search = require('../main/search');
const ai = require('../main/ai');
const rules = require('../main/rules');

/** @returns {object} 可记录调用的 fetch 桩 */
function makeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  return { fetchImpl, calls };
}

/** @returns {object} DDG Instant Answer 桩响应 */
function ddgResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      Heading: '量子计算',
      AbstractText: '量子计算利用量子叠加与纠缠进行信息处理。它有望在药物研发领域带来突破。这是第三段补充说明。这是第四段不应出现的内容。',
      AbstractURL: 'https://example.com/quantum',
      RelatedTopics: [
        { Text: '量子比特是量子计算的基本单元。', FirstURL: 'https://example.com/qubit' },
        { Text: '量子纠错研究进展。', FirstURL: 'https://example.com/error-correction' },
        { Text: '超出前三条的要点。', FirstURL: 'https://example.com/fourth' }
      ]
    })
  };
}

/** @returns {object} Wikipedia OpenSearch 桩响应 */
function wikiResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ([
      '量子计算',
      ['量子计算', '量子比特'],
      ['一种利用量子力学现象的计算方式。', '量子信息的基本单位。'],
      ['https://zh.wikipedia.org/wiki/量子计算', 'https://zh.wikipedia.org/wiki/量子比特']
    ])
  };
}

/** @returns {object} Bing RSS 桩响应 */
function bingResponse() {
  return {
    ok: true,
    status: 200,
    text: async () => `<?xml version="1.0" encoding="utf-8" ?>
<rss version="2.0"><channel>
<title>必应：量子计算</title>
<item><title>量子计算_百度百科</title><link>https://baike.baidu.com/item/quantum</link>
<description>量子计算是一种遵循量子力学规律调控量子信息单元进行计算的新型计算模式。与经典计算不同，它能突破经典算力瓶颈。</description></item>
<item><title>量子计算研究进展</title><link>https://example.com/quantum-news</link>
<description>近年来量子纠错与量子比特数目持续提升。相关产业链加速落地。</description></item>
<item><title>伪协议应被过滤</title><link>javascript:alert(1)</link>
<description>这条的链接不是 http/https，不应进入来源。</description></item>
</channel></rss>`
  };
}

/** 旧用例固定为 DDG → Wikipedia 链路，保持既有断言语义不变。 */
const LEGACY_PROVIDERS = ['ddg', 'wikipedia'];

// ───────────────────────── 1. 搜索意图 ─────────────────────────

test('needsWebSearch：普通问答联网，本地规则可答的问法不联网', () => {
  for (const text of ['量子计算是什么', '最新的显卡推荐', '解释一下相对论']) {
    assert.equal(search.needsWebSearch(text), true, `${text} 应联网`);
  }
  for (const text of [
    '你好', '你是谁', '现在几点了', '今天几号', '你能做什么', '谢谢',
    '今天天气怎么样', '我很累', '帮我记个待办', '怎么找文件', ''
  ]) {
    assert.equal(search.needsWebSearch(text), false, `${text} 不应联网`);
  }
});

test('needsWebSearch 不修改 nlp.parse 的键集合', () => {
  const parsed = require('../main/nlp').parse('量子计算是什么');
  assert.deepEqual(Object.keys(parsed).sort(), ['intent', 'keywords', 'timeRange']);
  assert.equal(parsed.intent, 'chat');
});

// ───────────────────────── 2. 隐私红线 ─────────────────────────

test('searchWeb 请求只含对话文本派生的检索词，绝无文件字段或密钥', async () => {
  const { fetchImpl, calls } = makeFetch(() => ddgResponse());
  const digest = await search.searchWeb('量子计算是什么', {
    timeoutMs: 1000,
    topN: 3,
    providers: LEGACY_PROVIDERS,
    baseUrl: 'https://secret.example.com',
    apiKey: 'sk-search-secret-12345678'
  }, { fetchImpl, now: 1700000000000 });

  assert.ok(digest);
  assert.equal(calls.length, 1);
  const request = `${calls[0].url} ${JSON.stringify(calls[0].init)}`;
  // 问句会被改写成检索词（去掉「是什么」），请求中只应出现该检索词。
  assert.ok(request.includes(encodeURIComponent(search.buildSearchQuery('量子计算是什么'))));
  for (const forbidden of ['path', 'mtime', 'files', 'apiKey', 'secret', 'index', 'C:']) {
    assert.ok(!request.includes(forbidden), `请求中不应出现 ${forbidden}`);
  }
  // digest.query 保留用户原问句，供回答复述主题。
  assert.equal(digest.query, '量子计算是什么');
  assert.equal(digest.provider, 'ddg');
  assert.equal(digest.fetchedAt, 1700000000000);
});

test('AI 摘要请求体不含文件字段与任何 Key，仅第三条为搜索摘要', () => {
  const digest = {
    query: '量子计算是什么',
    title: '量子计算',
    points: ['利用量子叠加进行信息处理。'],
    sources: [{ title: '量子计算', url: 'https://example.com/quantum' }],
    provider: 'ddg',
    fetchedAt: 1700000000000
  };
  const body = ai.buildRequestBodyWithDigest('量子计算是什么', { model: 'test-model' }, digest);
  assert.equal(body.messages.length, 3);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].role, 'user');
  assert.equal(body.messages[1].content, '量子计算是什么');
  assert.equal(body.messages[2].role, 'system');
  assert.ok(body.messages[2].content.includes('注明来源'));
  assert.ok(body.messages[2].content.includes('https://example.com/quantum'));

  const json = JSON.stringify(body);
  for (const forbidden of ['mtime', 'files', 'apiKey', 'sk-search-secret']) {
    assert.ok(!json.includes(forbidden), `AI 请求体中不应出现 ${forbidden}`);
  }
  // 原函数保持 2 条消息
  assert.equal(ai.buildRequestBody('量子计算是什么', {}).messages.length, 2);
});

// ───────────────────────── 3. 摘要裁剪与解析 ─────────────────────────

test('buildSearchDigest：Top 3、每条最多 3 句、来源保留 URL', async () => {
  const data = await ddgResponse().json();
  const normalized = search.normalizeDDG(data);
  const digest = search.buildSearchDigest(normalized, '量子计算', 'ddg', { now: 1, topN: 3 });
  assert.equal(digest.points.length, 3);
  assert.equal(digest.sources.length, 3);
  assert.ok(!digest.points[0].includes('第四段'), '第 4 句应被裁剪');
  assert.equal(digest.sources[0].url, 'https://example.com/quantum');
  assert.equal(digest.title, '量子计算');
});

test('trimPoint 限制句数与长度', () => {
  const text = '第一句。第二句！第三句？第四句不应出现。';
  const result = search.trimPoint(text);
  assert.ok(result.includes('第一句'));
  assert.ok(result.includes('第三句'));
  assert.ok(!result.includes('第四句'));
  assert.ok(search.trimPoint('很长'.repeat(300)).length <= 240);
  assert.equal(search.trimPoint(''), '');
});

test('normalizeWikipedia 正确映射 titles/descriptions/urls', () => {
  const normalized = search.normalizeWikipedia([
    'q', ['A', 'B'], ['描述 A', '描述 B'], ['https://a.example', 'https://b.example']
  ]);
  assert.equal(normalized.title, 'A');
  assert.equal(normalized.points.length, 2);
  assert.equal(normalized.points[0].url, 'https://a.example');
  assert.deepEqual(search.normalizeWikipedia(['q']), { title: '', points: [] });
});

// ───────────────────────── 4. 三层降级 ─────────────────────────

test('第一层：DDG 成功直接返回，不请求后续源', async () => {
  const { fetchImpl, calls } = makeFetch(() => ddgResponse());
  const digest = await search.searchWeb('量子计算是什么', { providers: LEGACY_PROVIDERS }, { fetchImpl });
  assert.equal(digest.provider, 'ddg');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith('https://api.duckduckgo.com/'));
});

test('第二层：DDG 失败自动切换 Wikipedia OpenSearch', async () => {
  const { fetchImpl, calls } = makeFetch((url) => {
    if (url.includes('duckduckgo')) return { ok: false, status: 429 };
    return wikiResponse();
  });
  const digest = await search.searchWeb('量子计算是什么', { providers: LEGACY_PROVIDERS }, { fetchImpl });
  assert.equal(calls.length, 2);
  assert.equal(digest.provider, 'wikipedia');
  assert.equal(digest.points.length, 2);
  assert.ok(digest.sources[0].url.includes('wikipedia.org'));
});

test('第三层：全链路失败返回 null，不抛异常', async () => {
  const { fetchImpl, calls } = makeFetch(async () => {
    throw new Error('ECONNRESET');
  });
  const digest = await search.searchWeb('量子计算是什么', { timeoutMs: 200 }, { fetchImpl });
  assert.equal(digest, null);
  assert.equal(calls.length, 3, '默认链路 Bing → DDG → Wikipedia 各尝试一次');
});

test('空结果同样降级：provider 返回空数据时返回 null', async () => {
  const { fetchImpl } = makeFetch(() => ({ ok: true, json: async () => ({}), text: async () => '' }));
  assert.equal(await search.searchWeb('一个冷门问题', {}, { fetchImpl }), null);
  assert.equal(await search.searchWeb('   ', {}, { fetchImpl }), null);
});

test('超时后不再发起后续请求，直接降级', async () => {
  const { fetchImpl, calls } = makeFetch((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      const error = new Error('aborted');
      error.name = 'AbortError';
      reject(error);
    });
  }));
  const digest = await search.searchWeb('量子计算是什么', { timeoutMs: 10 }, { fetchImpl });
  assert.equal(digest, null);
  assert.equal(calls.length, 1);
});

// ───────────────────────── 5. 摘要回复 ─────────────────────────

test('buildDigestReply：自然连贯回答，不堆编号列表与裸 URL', () => {
  const text = '量子计算是什么';
  const digest = {
    query: text,
    title: '量子计算',
    points: ['利用量子叠加进行信息处理。', '有望用于药物研发。'],
    sources: [{ title: '量子计算', url: 'https://example.com/quantum' }],
    provider: 'bing',
    fetchedAt: 1
  };
  const reply = search.buildDigestReply(text, digest);
  assert.ok(reply.includes('量子计算'), '应复述主题');
  assert.ok(reply.includes('利用量子叠加进行信息处理。'));
  // 智能化升级增量：改为「结论 + ①② 要点 + 来源」，去掉「另外/还有/补充一点」套话。
  assert.ok(reply.startsWith('结论：'), '必须结论先行');
  assert.ok(reply.includes('① 有望用于药物研发。'), '要点用 ①② 直接列出');
  assert.ok(!/另外|还有|补充一点/.test(reply), '不得堆砌连接词套话');
  assert.ok(reply.includes('来源：'), '必须带来源标识');
  assert.ok(reply.includes('以上来自 1 个网页'), '来源数量提示');
  assert.ok(!reply.includes('1. 利用'), '不应是干巴巴的编号列表');
  assert.ok(!reply.startsWith(rules.reply(text)), '有摘要时不再套规则骨架');
});

test('buildDigestReply 无摘要时等价于 rules.reply，Function 不改 rules.js', () => {
  const text = '宇宙的意义是什么';
  assert.equal(search.buildDigestReply(text, null), rules.reply(text));
  assert.equal(search.buildDigestReply(text, { points: [] }), rules.reply(text));
  assert.ok(rules.REPLY_POOL.fallback.includes(rules.reply(text)));
});

// ───────────────────── 6. Bing RSS（国内可达首选源） ─────────────────────

test('normalizeBingRSS 解析 title/link/description，过滤伪协议', async () => {
  const xml = await bingResponse().text();
  const normalized = search.normalizeBingRSS(xml);
  assert.equal(normalized.title, '量子计算', '应去掉「必应：」前缀');
  assert.equal(normalized.points.length, 3);
  assert.equal(normalized.points[0].title, '量子计算_百度百科');
  assert.equal(normalized.points[0].url, 'https://baike.baidu.com/item/quantum');
  assert.ok(normalized.points[0].text.includes('遵循量子力学规律'));
  assert.equal(normalized.points[2].url, '', 'javascript: 伪协议应被清空');
  assert.deepEqual(search.normalizeBingRSS('not xml'), { title: '', points: [] });
  assert.deepEqual(search.normalizeBingRSS(''), { title: '', points: [] });
});

test('decodeXml 处理 CDATA、HTML 标签与常见实体', () => {
  assert.equal(search.decodeXml('&lt;b&gt;量子&lt;/b&gt;'), '量子');
  assert.equal(search.decodeXml('<![CDATA[量子 计算]]>'), '量子 计算');
  assert.equal(search.decodeXml('A &amp; B &quot;ok&quot;'), 'A & B "ok"');
  assert.equal(search.decodeXml('数字&#65292;符号'), '数字，符号');
});

test('默认链路 Bing 优先：成功即返回，不请求境外源', async () => {
  const { fetchImpl, calls } = makeFetch(() => bingResponse());
  const digest = await search.searchWeb('量子计算是什么', {}, { fetchImpl });
  assert.equal(digest.provider, 'bing');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith('https://cn.bing.com/search'));
  assert.ok(calls[0].url.includes(encodeURIComponent('量子计算')), '请求应使用改写后的检索词');
  assert.equal(digest.sources.length, 2, '伪协议来源被过滤后仅剩 2 条');
});

test('Bing 失败自动降级到 DDG', async () => {
  const { fetchImpl, calls } = makeFetch((url) => {
    if (url.includes('bing.com')) return { ok: false, status: 500 };
    return ddgResponse();
  });
  const digest = await search.searchWeb('量子计算是什么', {}, { fetchImpl });
  assert.equal(digest.provider, 'ddg');
  assert.equal(calls.length, 2);
});

test('Bing RSS 请求不含任何文件字段或密钥', async () => {
  const { fetchImpl, calls } = makeFetch(() => bingResponse());
  await search.searchWeb('量子计算是什么', { apiKey: 'sk-secret-abcdef123456' }, { fetchImpl });
  const request = `${calls[0].url} ${JSON.stringify(calls[0].init)}`;
  assert.ok(request.includes(encodeURIComponent('量子计算')));
  for (const forbidden of ['sk-secret', 'mtime', 'files', 'C:', 'apiKey']) {
    assert.ok(!request.includes(forbidden), `Bing 请求中不应出现 ${forbidden}`);
  }
});

// ───────────────────── 7. 查询改写与相关性过滤 ─────────────────────

test('buildSearchQuery：剥离口语前缀与疑问尾，保留核心词', () => {
  assert.equal(search.buildSearchQuery('最近有什么AI新闻'), 'AI新闻');
  assert.equal(search.buildSearchQuery('量子计算是什么'), '量子计算');
  assert.equal(search.buildSearchQuery('帮我查一下今年的诺贝尔奖'), '今年的诺贝尔奖');
  assert.equal(search.buildSearchQuery('解释一下相对论'), '相对论');
  assert.equal(search.buildSearchQuery('请说说 Rust 的优缺点'), 'Rust 的优缺点');
  // 改写后过短则回退原文，避免丢信息
  assert.equal(search.buildSearchQuery('是什么'), '是什么');
  assert.equal(search.buildSearchQuery(''), '');
  assert.equal(search.buildSearchQuery(null), '');
});

test('isRelevant：过滤关键词歧义导致的无关结果', () => {
  // 「最近」被搜成歌曲，应判为不相关
  assert.equal(
    search.isRelevant('《最近》是由李圣杰演唱的华语流行歌曲，于2006年发行。', 'AI新闻'),
    false
  );
  assert.equal(search.isRelevant('量子计算是一种遵循量子力学规律的计算模式。', '量子计算'), true);
  assert.equal(search.isRelevant('AI 行业最新动态与大模型进展。', 'AI新闻'), true);
  // 查询为空时不误杀
  assert.equal(search.isRelevant('任意文本', ''), true);
});

test('buildSearchDigest 剔除无关条目与模板垃圾', () => {
  const normalized = {
    title: 'AI新闻',
    points: [
      { title: 'AI日报', text: '提供最新的人工智能行业资讯与技术动态。', url: 'https://example.com/ai' },
      { title: '最近-歌曲', text: '《最近》是由李圣杰演唱的华语流行歌曲。', url: 'https://music.example.com' },
      { title: '模板残留', text: '{if suggests.length == 0} 轻敲空格完成输入 {/if}', url: 'https://x.example.com' }
    ]
  };
  const digest = search.buildSearchDigest(normalized, 'AI新闻', 'bing', { now: 1, topN: 3 });
  assert.ok(digest);
  assert.equal(digest.points.length, 1, '只保留相关且非模板的条目');
  assert.ok(digest.points[0].includes('人工智能行业资讯'));
  assert.equal(digest.sources.length, 1);
});

test('digest 同时保留原问句（query）与检索词（searchQuery）', () => {
  const normalized = {
    title: '量子计算',
    points: [{ title: 'A', text: '量子计算利用量子叠加处理信息。', url: 'https://a.example' }]
  };
  const digest = search.buildSearchDigest(normalized, '量子计算', 'bing', {
    now: 1,
    topN: 3,
    rawQuery: '量子计算是什么'
  });
  assert.equal(digest.query, '量子计算是什么');
  assert.equal(digest.searchQuery, '量子计算');
});

test('createCustomProvider 为 P1 空位，不发起任何请求', () => {
  assert.equal(search.createCustomProvider({ baseUrl: 'https://x', apiKey: 'secret', engine: 'tavily' }), null);
});

test('search 模块不依赖 electron，可在纯 Node 环境加载', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main', 'search.js'), 'utf8');
  assert.ok(!source.includes("require('electron')"));
});
