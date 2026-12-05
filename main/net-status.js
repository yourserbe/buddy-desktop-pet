'use strict';

/**
 * 网络状态门面服务（纯 Node 模块，可注入 fetch，零 Electron 依赖）。
 * 职责：
 *  1. 连通性探测（探测成功 = 能访问互联网）与 30s 缓存；
 *  2. 周期轮询，状态变化时通过回调通知（ipc.emit → NET_CHANGED）；
 *  3. 组合 geo / weather / news，向 ipc.js 暴露统一的四步能力：
 *     checkOnline / locate / getWeather / getHotNews / searchNews。
 *
 * 隐私红线：探测与业务请求均只含端点自身参数；任何异常收敛为 null/false，
 * 绝不向渲染层抛出。
 */

const { IPC } = require('./constants');
const { createGeoService } = require('./geo');
const weather = require('./weather');
const news = require('./news');

/** 连通性缓存有效期。 */
const STATUS_TTL_MS = 30 * 1000;
/** 探测超时。 */
const PROBE_TIMEOUT_MS = 3000;
/** 轮询默认间隔。 */
const POLL_INTERVAL_MS = 60 * 1000;

/** 探测端点：任一响应（不论状态码）即视为能访问互联网。 */
const PROBE_ENDPOINTS = Object.freeze([
  'https://www.baidu.com/favicon.ico',
  'https://cn.bing.com/favicon.ico'
]);

/**
 * 探测单个端点：任何 HTTP 响应都证明 TCP/TLS 可达。
 * @param {Function} fetchImpl fetch 实现
 * @param {string} url 探测地址
 * @param {AbortSignal} signal 超时信号
 * @returns {Promise<boolean>} 可达返回 true
 */
async function probeOnce(fetchImpl, url, signal) {
  try {
    const response = await fetchImpl(url, {
      method: 'HEAD',
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) WorkBuddyBuddy/1.2' }
    });
    // 任何 HTTP 状态码都证明网络可达（404/403 也算通了）。
    return Boolean(response);
  } catch {
    return false;
  }
}

/**
 * 创建网络状态门面服务。
 * @param {object} [deps] 注入项 {fetchImpl, now, geo}（geo 用于测试替换定位）
 * @returns {object} 服务对象
 */
function createNetService(deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const geo = deps.geo || createGeoService({ fetchImpl, now: nowFn });
  let cache = { online: null, checkedAt: 0 };

  /**
   * 检测当前能否访问互联网（带 30s 缓存）。
   * @param {object} [opts] {force} 绕过缓存
   * @returns {Promise<{online: boolean, checkedAt: number}>} 状态
   */
  async function checkOnline(opts = {}) {
    const force = opts && opts.force === true;
    const now = nowFn();
    if (!force && cache.online !== null && now - cache.checkedAt < STATUS_TTL_MS) {
      return { online: cache.online === true, checkedAt: cache.checkedAt };
    }
    if (typeof fetchImpl !== 'function') {
      cache = { online: false, checkedAt: now };
      return { online: false, checkedAt: now };
    }
    let online = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      for (const url of PROBE_ENDPOINTS) {
        if (controller.signal.aborted) break;
        if (await probeOnce(fetchImpl, url, controller.signal)) {
          online = true;
          break;
        }
      }
    } finally {
      clearTimeout(timer);
    }
    cache = { online, checkedAt: now };
    return { online, checkedAt: now };
  }

  /**
   * 读取缓存状态（不发起请求）：{online: true|false|null, checkedAt}。
   * @returns {{online: boolean|null, checkedAt: number}} 缓存状态
   */
  function cachedStatus() {
    return { online: cache.online, checkedAt: cache.checkedAt };
  }

  /**
   * 启动周期轮询，状态变化时调用 emit(IPC.NET_CHANGED, {online, checkedAt})。
   * @param {object} [opts] {emit, intervalMs}
   * @returns {function(): void} 停止轮询函数
   */
  function startPolling(opts = {}) {
    const emitFn = typeof opts.emit === 'function' ? opts.emit : () => {};
    const intervalMs = Number(opts.intervalMs) > 0 ? Number(opts.intervalMs) : POLL_INTERVAL_MS;
    let last = cache.online;
    const timer = setInterval(() => {
      checkOnline({ force: true })
        .then((status) => {
          if (status.online !== last) {
            last = status.online;
            emitFn(IPC.NET_CHANGED, { online: status.online, checkedAt: status.checkedAt });
          }
        })
        .catch(() => {});
    }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }

  /**
   * IP 定位（透传 geo 服务，带缓存）。
   * @param {object} [opts] {force}
   * @returns {Promise<object|null>} {city, region, country, lat, lon} 或 null
   */
  function locate(opts = {}) {
    return geo.locate(opts);
  }

  /**
   * 定位 + 当前天气：任一步失败返回 null，由调用方降级。
   * @returns {Promise<object|null>} {city, region, temperature, ...} 或 null
   */
  async function getWeather() {
    const location = await geo.locate().catch(() => null);
    if (!location) return null;
    const current = await weather.fetchCurrentWeather(
      { lat: location.lat, lon: location.lon },
      { fetchImpl }
    ).catch(() => null);
    if (!current) return null;
    return {
      city: location.city,
      region: location.region,
      country: location.country,
      ...current
    };
  }

  /**
   * 抓取百度实时热搜榜。
   * @returns {Promise<{items: Array, digest: object|null}|null>} 热搜数据或 null
   */
  function getHotNews() {
    return news.fetchBaiduHot({ fetchImpl, now: nowFn() });
  }

  /**
   * 按关键词检索新闻（Bing 新闻 RSS → SearchDigest）。
   * @param {string} query 检索词
   * @returns {Promise<object|null>} SearchDigest 或 null
   */
  function searchNews(query) {
    return news.searchNewsDigest(query, { fetchImpl, now: nowFn() });
  }

  return {
    checkOnline,
    cachedStatus,
    startPolling,
    locate,
    getWeather,
    getHotNews,
    searchNews
  };
}

/** 离线时的统一回复文案。 */
const OFFLINE_REPLY = '我现在无法访问互联网：请检查一下 Wi-Fi 或网线，恢复后我再帮你查天气、新闻和资料～';

module.exports = {
  createNetService,
  probeOnce,
  OFFLINE_REPLY,
  STATUS_TTL_MS,
  PROBE_TIMEOUT_MS,
  POLL_INTERVAL_MS,
  PROBE_ENDPOINTS
};
