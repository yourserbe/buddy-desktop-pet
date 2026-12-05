'use strict';

/**
 * 联网搜索服务（纯模块，可注入 fetch / now，零 Electron 依赖）。
 *
 * 隐私红线：
 *  - searchWeb() 的唯一业务入参是用户对话文本 query；cfg 仅含开关/超时等控制项。
 *  - 请求 URL 与请求头中只有 encodeURIComponent(query)，绝不含文件名、路径、mtime、
 *    索引内容或任何密钥（AI Key / 搜索 Key）。
 *  - 任何异常都被收敛为 null，由调用方降级到本地规则回复，绝不向渲染层抛出。
 */

const rules = require('./rules');
const { SEARCH_TOP_N, SEARCH_TIMEOUT_MS } = require('./constants');

/** 搜索不可用时的统一轻提示（架构共享知识第 13 条）。 */
const SEARCH_UNAVAILABLE_NOTICE = '联网搜索暂不可用，已用本地知识回答。';

/** 单个搜索源的最长等待：境外源不可达时快速失败，不拖满总预算。 */
const PER_PROVIDER_TIMEOUT_MS = 2200;
/** Bing RSS 国内可达端点（无需密钥）；请求体仅含 encodeURIComponent(query)。 */
const BING_RSS_ENDPOINT = 'https://cn.bing.com/search?format=rss&q=';

/**
 * 本地规则即可回答的问法：问候 / 自我介绍 / 时间 / 日期 / FAQ / 感谢 / 情绪 /
 * 天气 / 待办引导 / 找文件引导。命中则不联网（Q3）。
 * 与 rules.reply() 的分支保持一致，但本模块不修改 rules.js 任何一行。
 */
const LOCAL_ONLY_PATTERNS = Object.freeze([
  /^(你好|您好|嗨|哈喽|hi|hello|hey|早上好|下午好|晚上好|在吗)/i,
  /你好呀|在吗/,
  /你是谁|你叫什么|你的名字|自我介绍|buddy.*是什么|你是什么/i,
  /几点|现在.*时间|当前时间|时间是多少|钟点/,
  /日期|几号|星期几|周几|今天.*号/,
  /你能做什么|你会什么|有什么功能|能干什么|能干啥|你会干|help|帮助/i,
  /谢谢|感谢|thank/i,
  /天气/,
  /累|烦|不开心|难过|压力|加班|加油/,
  /待办|提醒|记事|记一下|任务|清单/,
  /找文件|搜文件|搜索文件|找不到文件|文件.*哪里|打开.*文件|检索文件/
]);

/**
 * 判断普通问答是否需要联网搜索。
 * @param {string} text 用户对话文本
 * @returns {boolean} 需要联网返回 true；纯问候/FAQ/本地引导返回 false
 */
function needsWebSearch(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) return false;
  return !LOCAL_ONLY_PATTERNS.some((pattern) => pattern.test(value));
}

/** 口头请求前缀：检索时属于噪声，去掉后命中率更高。 */
const QUERY_HEAD_NOISE = /^(请问一下|请问|想问一下|帮我查一下|帮我搜一下|帮我找一下|帮我看看|帮我看下|我想知道|我想问|你知道|能不能|可以帮我|麻烦你|麻烦|请帮我|请|给我讲讲|给我讲一下|讲一下|解释一下|介绍一下|说说|聊聊)\s*/;
/** 疑问尾缀：同样是检索噪声。 */
const QUERY_TAIL_NOISE = /(是什么|是啥|怎么样|怎么用|怎么办|如何|为什么|为啥|吗|呢|呀|啊|吧|？|\?|。|！|!)+$/;
/** 口语时间虚词：单独作为关键词会严重跑偏（如把「最近」搜成歌曲《最近》）。 */
const QUERY_TIME_NOISE = /^(最近|最新|现在|目前|今天|这两天|近来|当前)[的\s]*/;
/** 「有什么 X / 有哪些 X」→ X。 */
const QUERY_EXIST_NOISE = /有什么|有哪些|有些什么/g;

/**
 * 把口语化问句改写成检索词（豆包式「先理解再搜」的最小实现）。
 * 例：「最近有什么AI新闻」→「AI新闻」；「量子计算是什么」→「量子计算」。
 * 改写后过短（<2 字）则回退原文，避免丢失关键信息。
 * @param {string} text 用户对话文本
 * @returns {string} 检索用查询词
 */
function buildSearchQuery(text) {
  const original = String(text === null || text === undefined ? '' : text).trim();
  if (!original) return '';
  let value = original;
  // 反复剥离首尾噪声，直到稳定（一次替换可能露出新的首/尾噪声）。
  for (let i = 0; i < 4; i += 1) {
    const next = value.replace(QUERY_HEAD_NOISE, '').replace(QUERY_TAIL_NOISE, '').trim();
    if (next === value) break;
    value = next;
  }
  value = value
    .replace(QUERY_TIME_NOISE, '')
    .replace(QUERY_EXIST_NOISE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return value.length >= 2 ? value : original;
}

/** 相关性比对用的停用字/词（高频虚词，命中它们不代表内容相关）。 */
const STOP_CHARS = new Set([...'的了是在和有我你他她它这那什么怎样如何吗呢啊呀吧么就都也还很太更最与及其把被对从向为以于之而且但或如果因为所以一个我们你们他们可以能够这个那个哪些哪个请问帮我']);
const STOP_WORDS = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'what', 'how', 'why', 'who', 'when', 'where', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'it', 'this', 'that', 'be', 'do', 'does']);

/**
 * 提取用于相关性比对的 token 集合：中文按字、英文数字按词，剔除停用项。
 * @param {string} text 文本
 * @returns {Set<string>} token 集合
 */
function tokenSet(text) {
  const set = new Set();
  const value = String(text === null || text === undefined ? '' : text).toLowerCase();
  for (const ch of value.match(/[\u4e00-\u9fa5]/g) || []) {
    if (!STOP_CHARS.has(ch)) set.add(ch);
  }
  for (const word of value.match(/[a-z0-9]{2,}/g) || []) {
    if (!STOP_WORDS.has(word)) set.add(word);
  }
  return set;
}

/**
 * 判断一条搜索结果是否与查询相关（token 有交集即可）。
 * 用于剔除搜索引擎在关键词歧义时返回的无关条目（如把「最近」搜成歌曲）。
 * @param {string} text 结果文本
 * @param {string} query 检索词
 * @returns {boolean} 是否相关
 */
function isRelevant(text, query) {
  const q = tokenSet(query);
  if (q.size === 0) return true;
  const p = tokenSet(text);
  for (const token of q) {
    if (p.has(token)) return true;
  }
  return false;
}

/**
 * 裁剪文本为至多 3 句、长度受限的要点。
 * @param {unknown} value 原始文本
 * @param {number} [maxChars] 最大字符数
 * @returns {string} 裁剪后的要点
 */
function trimPoint(value, maxChars = 240) {
  const text = String(value === null || value === undefined ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const sentences = text.match(/[^。！？.!?；;]+[。！？.!?；;]?/g) || [text];
  let result = sentences.slice(0, 3).join('').trim();
  if (result.length > maxChars) result = `${result.slice(0, maxChars - 1)}…`;
  return result;
}

/**
 * 把 provider 原始数据规范化为 {title, points:[{title,text,url}]}。
 * @param {object} raw DDG JSON
 * @returns {{title: string, points: Array<{title: string, text: string, url: string}>}} 规范化数据
 */
function normalizeDDG(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const points = [];
  if (typeof data.Answer === 'string' && data.Answer.trim()) {
    points.push({ title: String(data.Heading || ''), text: data.Answer, url: String(data.AbstractURL || '') });
  }
  if (typeof data.AbstractText === 'string' && data.AbstractText.trim()) {
    points.push({ title: String(data.Heading || ''), text: data.AbstractText, url: String(data.AbstractURL || '') });
  }
  const topics = Array.isArray(data.RelatedTopics) ? data.RelatedTopics : [];
  for (const topic of topics) {
    if (!topic || typeof topic !== 'object') continue;
    if (typeof topic.Text === 'string' && topic.Text.trim()) {
      points.push({ title: '', text: topic.Text, url: String(topic.FirstURL || '') });
    } else if (Array.isArray(topic.Topics)) {
      for (const nested of topic.Topics) {
        if (nested && typeof nested.Text === 'string' && nested.Text.trim()) {
          points.push({ title: '', text: nested.Text, url: String(nested.FirstURL || '') });
        }
      }
    }
  }
  return { title: String(data.Heading || ''), points };
}

/**
 * Wikipedia OpenSearch 数组 → 规范化数据。
 * @param {unknown} raw OpenSearch JSON 数组
 * @returns {{title: string, points: Array<{title: string, text: string, url: string}>}} 规范化数据
 */
function normalizeWikipedia(raw) {
  if (!Array.isArray(raw) || raw.length < 4) return { title: '', points: [] };
  const titles = Array.isArray(raw[1]) ? raw[1] : [];
  const descriptions = Array.isArray(raw[2]) ? raw[2] : [];
  const urls = Array.isArray(raw[3]) ? raw[3] : [];
  const points = titles
    .map((title, index) => ({
      title: String(title || ''),
      text: String(descriptions[index] || title || ''),
      url: String(urls[index] || '')
    }))
    .filter((point) => point.text.trim().length > 0);
  return { title: points.length > 0 ? points[0].title : '', points };
}

/**
 * 解码常见 XML 实体并去掉残留标签（RSS 描述里可能带 HTML）。
 * @param {string} value 原始文本
 * @returns {string} 干净文本
 */
function decodeXml(value) {
  return String(value === null || value === undefined ? '' : value)
    // 顺序关键：先解 CDATA 与实体（实体里的 &lt;b&gt; 会变回真实标签），最后才剥标签。
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Bing RSS XML → 规范化数据。逐条解析 item 的 title / link / description。
 * 只读取文本内容，不执行任何脚本；结构异常时返回空数据交由调用方降级。
 * @param {string} xml RSS XML 文本
 * @returns {{title: string, points: Array<{title: string, text: string, url: string}>}} 规范化数据
 */
function normalizeBingRSS(xml) {
  const source = typeof xml === 'string' ? xml : '';
  if (!source || source.indexOf('<rss') === -1) return { title: '', points: [] };
  const channelMatch = /<title>([\s\S]*?)<\/title>/.exec(source);
  const title = channelMatch ? decodeXml(channelMatch[1]).replace(/^必应[:：]\s*/, '') : '';
  const points = [];
  const itemPattern = /<item>([\s\S]*?)<\/item>/gi;
  let match = itemPattern.exec(source);
  while (match) {
    const block = match[1];
    const pick = (tag) => {
      const hit = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block);
      return hit ? decodeXml(hit[1]) : '';
    };
    const itemTitle = pick('title');
    const description = pick('description');
    const url = pick('link');
    const text = description || itemTitle;
    if (text) {
      points.push({
        title: itemTitle,
        text,
        // 只允许 http/https 来源，避免把伪协议带进渲染层。
        url: /^https?:\/\//i.test(url) ? url : ''
      });
    }
    match = itemPattern.exec(source);
  }
  return { title, points };
}

/**
 * Bing RSS 搜索（国内直连、无需密钥）。请求仅含对话文本 query。
 * @param {string} query 用户对话文本
 * @param {AbortSignal} signal 超时信号
 * @param {object} opts 注入项 {fetchImpl, now, topN}
 * @returns {Promise<object|null>} SearchDigest 或 null
 */
async function searchBingRSS(query, signal, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;
  const url = BING_RSS_ENDPOINT + encodeURIComponent(query);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/rss+xml, application/xml, text/xml' }
    });
    if (!response || !response.ok || typeof response.text !== 'function') return null;
    const xml = await response.text();
    return buildSearchDigest(normalizeBingRSS(xml), query, 'bing', opts);
  } catch {
    return null;
  }
}

/**
 * 由规范化数据构造 SearchDigest（Top 3、每条 ≤3 句、保留来源 URL）。
 * 会剔除与查询无 token 交集的无关条目，以及明显是网页模板/占位符的垃圾文本。
 * @param {{title: string, points: Array<object>}} raw 规范化数据
 * @param {string} query 检索词（用于相关性判定）
 * @param {'bing'|'ddg'|'wikipedia'|'custom'} provider 来源标识
 * @param {{now?: number, topN?: number, rawQuery?: string}} [opts] 注入项
 * @returns {object|null} SearchDigest 或 null
 */
function buildSearchDigest(raw, query, provider, opts = {}) {
  if (!raw || !Array.isArray(raw.points) || raw.points.length === 0) return null;
  const topN = Number(opts.topN) > 0 ? Number(opts.topN) : SEARCH_TOP_N;
  const points = [];
  const sources = [];
  for (const point of raw.points) {
    if (points.length >= topN) break;
    const text = trimPoint(point && point.text);
    if (!text) continue;
    // 明显是模板代码/占位符（含 {if ...}、${...} 之类）直接丢弃。
    if (/\{[a-z_$][\s\S]{0,40}\}/i.test(text) || /^[\s{}[\]$#<>|=&*+-]+$/.test(text)) continue;
    // 相关性过滤：搜索引擎在歧义时会把「最近」搜成歌曲，这类条目要剔除。
    if (!isRelevant(text, query)) continue;
    points.push(text);
    const url = point && typeof point.url === 'string' ? point.url.trim() : '';
    if (url && /^https?:\/\//i.test(url)) {
      sources.push({
        title: String((point && point.title) || text.slice(0, 24)),
        url
      });
    }
  }
  if (points.length === 0) return null;
  return {
    query: String(opts.rawQuery || query || ''),
    searchQuery: String(query || ''),
    title: String(raw.title || query || ''),
    points,
    sources: sources.slice(0, topN),
    provider: provider || 'bing',
    fetchedAt: Number.isFinite(opts.now) ? opts.now : Date.now()
  };
}

/**
 * DuckDuckGo Instant Answer（无需密钥）。请求仅含 query 文本。
 * @param {string} query 用户对话文本
 * @param {AbortSignal} signal 总超时信号
 * @param {object} opts 注入项 {fetchImpl, now, topN}
 * @returns {Promise<object|null>} SearchDigest 或 null
 */
async function searchDDG(query, signal, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;
  const url = 'https://api.duckduckgo.com/?q=' + encodeURIComponent(query)
    + '&format=json&no_html=1&skip_disambig=1';
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json' }
    });
    if (!response || !response.ok) return null;
    const data = await response.json();
    return buildSearchDigest(normalizeDDG(data), query, 'ddg', opts);
  } catch {
    return null;
  }
}

/**
 * Wikipedia OpenSearch（无需密钥，作为 DDG 的顺序兜底）。请求仅含 query 文本。
 * @param {string} query 用户对话文本
 * @param {AbortSignal} signal 总超时信号
 * @param {object} opts 注入项 {fetchImpl, now, topN}
 * @returns {Promise<object|null>} SearchDigest 或 null
 */
async function searchWikipedia(query, signal, opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;
  const topN = Number(opts.topN) > 0 ? Number(opts.topN) : SEARCH_TOP_N;
  const url = 'https://zh.wikipedia.org/w/api.php?action=opensearch&search='
    + encodeURIComponent(query) + `&limit=${topN}&namespace=0&format=json&origin=*`;
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      signal,
      headers: { Accept: 'application/json' }
    });
    if (!response || !response.ok) return null;
    const data = await response.json();
    return buildSearchDigest(normalizeWikipedia(data), query, 'wikipedia', opts);
  } catch {
    return null;
  }
}

/**
 * 顺序兜底搜索：Bing RSS（国内直连）→ DDG Instant Answer → Wikipedia OpenSearch。
 * 每个源有独立超时，境外源不可达时快速失败；整条链共享一个总 AbortController 预算。
 * 任何一步失败/空结果都不抛异常，最终返回 null 由调用方降级。
 *
 * @param {string} query 用户对话文本（唯一业务入参）
 * @param {object} [cfg] 控制项 {timeoutMs, topN, perProviderMs, providers}，不含任何密钥字段的业务用途
 * @param {object} [deps] 测试注入项 {fetchImpl, now}
 * @returns {Promise<object|null>} SearchDigest 或 null
 */
async function searchWeb(query, cfg = {}, deps = {}) {
  const text = typeof query === 'string' ? query.trim() : '';
  if (!text) return null;
  // 豆包式「先理解再搜」：去掉「最近有什么…是什么」这类口语噪声再检索，
  // 否则「最近」会被搜索引擎当成实词，返回歌曲《最近》之类完全无关的结果。
  const searchQuery = buildSearchQuery(text);
  // 第三方 API 是 P1 扩展位，本期不实现请求适配：直接走公开兜底链。
  const options = {
    fetchImpl: deps.fetchImpl || globalThis.fetch,
    now: Number.isFinite(deps.now) ? deps.now : Date.now(),
    topN: Number(cfg.topN) > 0 ? Number(cfg.topN) : SEARCH_TOP_N,
    rawQuery: text
  };
  const timeoutMs = Number(cfg.timeoutMs) > 0 ? Number(cfg.timeoutMs) : SEARCH_TIMEOUT_MS;
  const perProviderMs = Number(cfg.perProviderMs) > 0
    ? Math.min(Number(cfg.perProviderMs), timeoutMs)
    : Math.min(PER_PROVIDER_TIMEOUT_MS, timeoutMs);
  // providers 仅供测试注入以固定链路；生产恒为 Bing → DDG → Wikipedia。
  const chain = Array.isArray(cfg.providers) && cfg.providers.length
    ? cfg.providers
    : ['bing', 'ddg', 'wikipedia'];
  const runners = { bing: searchBingRSS, ddg: searchDDG, wikipedia: searchWikipedia };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    for (const name of chain) {
      if (controller.signal.aborted) break;
      const run = runners[name];
      if (typeof run !== 'function') continue;
      // 单源独立超时：由总预算控制器统一取消，避免境外源拖满整条链。
      const perController = new AbortController();
      const onAbort = () => perController.abort();
      controller.signal.addEventListener('abort', onAbort, { once: true });
      const perTimer = setTimeout(() => perController.abort(), perProviderMs);
      try {
        const digest = await run(searchQuery, perController.signal, options);
        if (digest) return digest;
      } catch {
        // 单源失败继续下一个，不向渲染层抛出。
      } finally {
        clearTimeout(perTimer);
        controller.signal.removeEventListener('abort', onAbort);
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 无模型 Key 时的回复：按「一句话结论 + ≤3 条要点 + 来源」组织（智能化升级增量 U03）。
 * 复用纯函数 rules.reply() 作为「无摘要」时的降级骨架，不改动 rules.js 任何返回值，
 * 两参调用形式保持不变（search.js:444 的既有约束）。
 * 来源链接由渲染层单独渲染成可点击卡片，正文只提示来源数量，避免堆一长串 URL。
 * @param {string} text 用户对话文本
 * @param {object|null} digest SearchDigest
 * @returns {string} 回复文本
 */
function buildDigestReply(text, digest) {
  const skeleton = rules.reply(text);
  if (!digest || !Array.isArray(digest.points) || digest.points.length === 0) return skeleton;
  const points = digest.points
    .slice(0, SEARCH_TOP_N)
    .map((point) => String(point || '').trim())
    .filter(Boolean);
  if (points.length === 0) return skeleton;

  const topic = String(digest.query || digest.title || text || '').trim();
  // 结论先行：第一句直接给答案，不写「我帮你查了一下」这类无信息量铺垫。
  const lead = `结论：${topic ? `${topic}——` : ''}${points[0]}`;
  // 其余要点最多 2 条（连同结论共 ≤3），用 ①② 代替「另外/还有/补充一点」套话。
  const rest = points.slice(1, SEARCH_TOP_N);
  const body = rest.length > 0
    ? `\n\n要点：\n${rest.map((point, index) => `${'①②'[index]} ${point}`).join('\n')}`
    : '';
  const sources = Array.isArray(digest.sources)
    ? digest.sources.slice(0, SEARCH_TOP_N).filter((source) => source && source.url)
    : [];
  const sourceLine = sources.length > 0
    ? `\n\n来源：以上来自 ${sources.length} 个网页，点下方来源可以看原文。`
    : '\n\n来源：本次摘要未附带可核验链接，具体细节建议再查一下。';
  return `${lead}${body}${sourceLine}`;
}

/**
 * P1 扩展位：第三方搜索 API 适配器。本期仅定义接口，不实现请求。
 * @param {object} cfg SearchConfig（baseUrl / apiKey / engine）
 * @returns {null} 本期始终返回 null，调用方据此走公开兜底链
 */
function createCustomProvider(cfg) {
  // 显式忽略 cfg：本期不发起任何第三方请求，也不把 Key 带入任何请求体。
  void cfg;
  return null;
}

module.exports = {
  SEARCH_UNAVAILABLE_NOTICE,
  needsWebSearch,
  buildSearchQuery,
  trimPoint,
  decodeXml,
  tokenSet,
  isRelevant,
  normalizeDDG,
  normalizeWikipedia,
  normalizeBingRSS,
  buildSearchDigest,
  searchBingRSS,
  searchDDG,
  searchWikipedia,
  searchWeb,
  buildDigestReply,
  createCustomProvider
};
