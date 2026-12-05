'use strict';

/**
 * 新闻资讯服务（纯 Node 模块，可注入 fetch，零 Electron 依赖）。
 * 两个数据源：
 *  1. 百度实时热搜榜（top.baidu.com 公开接口，无需密钥）；
 *  2. Bing 新闻 RSS 检索（国内直连，复用 search.js 的 RSS 解析）。
 *
 * 隐私红线：请求只含热搜参数或用户对话文本的编码串，绝不含文件信息或密钥；
 * 任何异常收敛为 null，由调用方降级。
 */

const { SEARCH_TOP_N } = require('./constants');
const search = require('./search');

/** 百度实时热搜端点（公开 JSON，无需密钥）。 */
const BAIDU_HOT_ENDPOINT = 'https://top.baidu.com/api/board?platform=wise&tab=realtime';
/** Bing 检索端点（普通搜索 RSS，国内直连；新闻检索通过追加「新闻」关键词实现，
 *  cn.bing.com/news/search 的 RSS 通道在国内会重定向回 HTML，不可用）。 */
const BING_NEWS_RSS_ENDPOINT = 'https://cn.bing.com/search?format=rss&q=';
/** 热搜榜取前几条。 */
const HOT_TOP_N = 8;
/** 单源超时。 */
const NEWS_TIMEOUT_MS = 5000;
/** 请求头：百度接口对无 UA 请求可能返回 403，携带常规浏览器 UA。 */
const REQUEST_HEADERS = Object.freeze({
  Accept: 'application/json, text/xml',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
});

/** 新闻口语词，改写成检索词时剔除。 */
const NEWS_QUERY_NOISE_RE = /(新闻|资讯|热搜|热点|头条|要闻|大事)/g;

/**
 * 判断响应是否为 JSON 并解析。
 * @param {object} response fetch 响应
 * @returns {Promise<unknown>} JSON 或 null
 */
async function readJson(response) {
  if (!response || !response.ok) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * 防御式解析百度热搜榜 JSON → {items, digest}。
 * @param {unknown} raw 百度接口响应 JSON
 * @param {number} [now] 时间戳注入
 * @returns {{items: Array<{title, text, url}>, digest: object|null}} 热搜条目与摘要
 */
function normalizeBaiduHot(raw, now = Date.now()) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const payload = data.data && typeof data.data === 'object' ? data.data : {};
  const cards = Array.isArray(payload.cards) ? payload.cards : [];
  const items = [];
  const sources = [];

  /**
   * 递归收集条目（实测接口为双层嵌套 {content:[{content:[{word,url}]}]}，
   * 部分卡片为单层 {content:[{word,...}]}）：带 word 的对象视为条目，
   * 带 content 数组的继续下钻；结构变化时自然收敛为空。
   * @param {unknown} node 任意层级节点
   */
  function collect(node) {
    if (items.length >= HOT_TOP_N || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) collect(child);
      return;
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) collect(child);
      return;
    }
    const title = String(node.word || '').trim();
    if (!title) return;
    const text = String(node.desc || '').trim();
    const url = String(node.rawUrl || node.url || node.jumpUrl || '').trim();
    items.push({
      title,
      text: text || title,
      url: /^https?:\/\//i.test(url) ? url : ''
    });
    if (/^https?:\/\//i.test(url)) sources.push({ title, url });
  }

  for (const card of cards) collect(card);
  if (items.length === 0) return { items, digest: null };
  const digest = {
    query: '百度热搜',
    searchQuery: '百度热搜',
    title: '百度实时热搜榜',
    points: items.map((item) => item.title),
    sources: sources.slice(0, SEARCH_TOP_N),
    provider: 'baidu',
    fetchedAt: Number.isFinite(now) ? now : Date.now()
  };
  return { items, digest };
}

/**
 * 抓取百度实时热搜榜。
 * @param {object} [deps] 注入项 {fetchImpl, timeoutMs, now}
 * @returns {Promise<{items: Array, digest: object|null}|null>} 热搜数据，失败 null
 */
async function fetchBaiduHot(deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : NEWS_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(BAIDU_HOT_ENDPOINT, {
      method: 'GET',
      signal: controller.signal,
      headers: REQUEST_HEADERS
    });
    const raw = await readJson(response);
    if (!raw) return null;
    const normalized = normalizeBaiduHot(raw, deps.now);
    return normalized.items.length > 0 ? normalized : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 把「最新AI新闻」这类口语文本改写成新闻检索词：剔除新闻词噪声后取剩余关键词。
 * @param {string} text 用户输入
 * @returns {string} 检索词（空串表示该输入就是在问热搜榜本身）
 */
function extractNewsQuery(text) {
  const value = String(text === null || text === undefined ? '' : text).trim();
  if (!value) return '';
  const stripped = value
    .replace(NEWS_QUERY_NOISE_RE, ' ')
    .replace(/^(最新|今天|今日|近期|现在|目前|看看|查一下|有什么|有哪些|给我讲讲|帮我看看|帮我查一下|看看有什么)+/g, ' ')
    .replace(/[？?。！!，,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[的]+$/, '')
    .trim();
  return stripped.length >= 2 ? stripped : '';
}

/**
 * 用 Bing 检索 RSS 按关键词检索新闻（检索词追加「新闻」聚焦资讯来源），
 * 产出与联网搜索一致的 SearchDigest。
 * @param {string} query 检索词
 * @param {object} [deps] 注入项 {fetchImpl, timeoutMs, now, topN}
 * @returns {Promise<object|null>} SearchDigest 或 null
 */
async function searchNewsDigest(query, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const value = typeof query === 'string' ? query.trim() : '';
  if (!value || typeof fetchImpl !== 'function') return null;
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : NEWS_TIMEOUT_MS;
  // 检索词追加「新闻」：普通搜索 RSS 在国内稳定返回 XML，新闻频道 RSS 会重定向回 HTML。
  const url = BING_NEWS_RSS_ENDPOINT + encodeURIComponent(`${value} 新闻`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: REQUEST_HEADERS
    });
    if (!response || !response.ok) return null;
    const xml = await response.text();
    const raw = search.normalizeBingRSS(xml);
    return search.buildSearchDigest(raw, value, 'bing-news', {
      now: Number.isFinite(deps.now) ? deps.now : undefined,
      topN: Number(deps.topN) > 0 ? Number(deps.topN) : undefined,
      rawQuery: value
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 热搜榜格式化为用户可读回复。
 * @param {Array<{title: string}>} items 热搜条目
 * @returns {string} 回复文本
 */
function formatHotReply(items) {
  const list = Array.isArray(items) ? items.filter((item) => item && item.title) : [];
  if (list.length === 0) return '';
  const lines = list.slice(0, HOT_TOP_N)
    .map((item, index) => `${index + 1}. ${item.title}`)
    .join('\n');
  return `这是刚抓到的百度热搜 TOP${Math.min(list.length, HOT_TOP_N)}：\n${lines}\n点下方来源可以看详情，想了解哪一条直接问我～`;
}

module.exports = {
  BAIDU_HOT_ENDPOINT,
  BING_NEWS_RSS_ENDPOINT,
  HOT_TOP_N,
  NEWS_TIMEOUT_MS,
  normalizeBaiduHot,
  fetchBaiduHot,
  extractNewsQuery,
  searchNewsDigest,
  formatHotReply
};
