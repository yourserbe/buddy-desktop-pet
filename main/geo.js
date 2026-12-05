'use strict';

/**
 * IP 定位服务（纯 Node 模块，可注入 fetch，零 Electron 依赖）。
 *
 * 隐私红线：
 *  - 只向定位服务请求本机公网 IP 对应的大致城市与经纬度，绝不携带用户对话、
 *    文件名、路径、索引内容或任何密钥。
 *  - 定位结果仅用于天气查询的城市展示，落点只保留在内存缓存中，不写盘。
 *  - 任何异常都被收敛为 null，由调用方降级，绝不向渲染层抛出。
 */

/** 缓存有效期：定位 6 小时（公网出口很少变化）。 */
const LOCATE_TTL_MS = 6 * 60 * 60 * 1000;
/** 定位失败后的负缓存：10 分钟内不重复打请求。 */
const NEGATIVE_TTL_MS = 10 * 60 * 1000;
/** 单个定位源超时。 */
const LOCATE_TIMEOUT_MS = 4000;

/** 主定位源：ip-api.com 免费无密钥，国内可达（http 直连）。 */
const IP_API_ENDPOINT = 'http://ip-api.com/json/?lang=zh-CN&fields=status,country,regionName,city,lat,lon';
/** 兜底定位源：ipapi.co（https）。 */
const IPAPI_CO_ENDPOINT = 'https://ipapi.co/json/';

/**
 * 带超时地抓取 JSON。
 * @param {Function} fetchImpl fetch 实现
 * @param {string} url 目标地址
 * @param {AbortSignal} signal 超时信号
 * @returns {Promise<unknown>} 解析后的 JSON
 */
async function fetchJson(fetchImpl, url, signal) {
  const response = await fetchImpl(url, {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json' }
  });
  if (!response || !response.ok) return null;
  return response.json();
}

/**
 * 从任意定位响应里防御式提取城市信息（兼容多种字段命名）。
 * @param {unknown} data 定位响应 JSON
 * @returns {object|null} {city, region, country, lat, lon, source} 或 null
 */
function normalizeLocation(data) {
  const d = data && typeof data === 'object' ? data : {};
  const city = String(d.city || d.cityName || '').trim();
  const region = String(d.regionName || d.region || d.prov || '').trim();
  const country = String(d.country || d.countryName || '').trim();
  const lat = Number(d.lat !== undefined ? d.lat : d.latitude);
  const lon = Number(d.lon !== undefined ? d.lon : d.longitude);
  if (!city || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { city, region, country, lat, lon };
}

/**
 * 创建定位服务。
 * @param {object} [deps] 注入项 {fetchImpl, now}
 * @returns {object} {locate, cachedLocation, resetForTest}
 */
function createGeoService(deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now();
  let cache = null; // {location, at}
  let negativeAt = 0;

  /**
   * 查询本机 IP 定位（带缓存）。
   * @param {object} [opts] {force} 强制绕过缓存
   * @returns {Promise<object|null>} {city, region, country, lat, lon} 或 null
   */
  async function locate(opts = {}) {
    const force = opts && opts.force === true;
    const now = nowFn();
    if (!force && cache && now - cache.at < LOCATE_TTL_MS) return cache.location;
    // negativeAt=0 表示从未失败过，不能把「时间还小」误判为负缓存生效。
    if (!force && negativeAt > 0 && now - negativeAt < NEGATIVE_TTL_MS) return null;
    if (typeof fetchImpl !== 'function') return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOCATE_TIMEOUT_MS);
    try {
      // 主源 ip-api.com → 兜底 ipapi.co，任一成功即返回。
      for (const [url, source] of [[IP_API_ENDPOINT, 'ip-api'], [IPAPI_CO_ENDPOINT, 'ipapi.co']]) {
        if (controller.signal.aborted) break;
        try {
          const raw = await fetchJson(fetchImpl, url, controller.signal);
          const location = normalizeLocation(raw);
          if (location) {
            const result = { ...location, source };
            cache = { location: result, at: now };
            return result;
          }
        } catch {
          // 单源失败继续下一个，不向调用方抛出。
        }
      }
      negativeAt = now;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 读取缓存（不发起请求），未定位过返回 null。
   * @returns {object|null} 缓存的定位结果
   */
  function cachedLocation() {
    return cache ? cache.location : null;
  }

  /** 仅测试用：清空缓存。 */
  function resetForTest() {
    cache = null;
    negativeAt = 0;
  }

  return { locate, cachedLocation, resetForTest };
}

module.exports = {
  createGeoService,
  normalizeLocation,
  LOCATE_TTL_MS,
  NEGATIVE_TTL_MS,
  LOCATE_TIMEOUT_MS
};
