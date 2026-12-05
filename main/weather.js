'use strict';

/**
 * 天气服务（纯 Node 模块，可注入 fetch，零 Electron 依赖）。
 * 使用 Open-Meteo 免费接口（无需密钥），定位来自 geo.js 的 IP 定位结果。
 *
 * 隐私红线：请求只包含经纬度数字，绝不含用户对话、文件信息或密钥；
 * 任何异常收敛为 null，由调用方降级。
 */

/** 请求超时。 */
const WEATHER_TIMEOUT_MS = 5000;

/** Open-Meteo 预报端点（免费无密钥，国内可达）。 */
const OPEN_METEO_ENDPOINT = 'https://api.open-meteo.com/v1/forecast';

/**
 * WMO weather code → 中文描述。
 * @param {number} code WMO 天气码
 * @returns {string} 中文描述
 */
function describeWeatherCode(code) {
  const value = Number(code);
  if (!Number.isFinite(value)) return '未知';
  if (value === 0) return '晴';
  if (value <= 2) return '多云';
  if (value === 3) return '阴';
  if (value === 45 || value === 48) return '有雾';
  if (value >= 51 && value <= 57) return '毛毛雨';
  if (value >= 61 && value <= 67) return '有雨';
  if (value >= 71 && value <= 77) return '有雪';
  if (value >= 80 && value <= 82) return '阵雨';
  if (value === 85 || value === 86) return '阵雪';
  if (value >= 95) return '雷雨';
  return '多云';
}

/**
 * 请求 Open-Meteo 当前天气。
 * @param {{lat: number, lon: number}} point 经纬度
 * @param {object} [deps] 注入项 {fetchImpl, timeoutMs}
 * @returns {Promise<object|null>} {temperature, apparent, humidity, weatherCode, windSpeed} 或 null
 */
async function fetchCurrentWeather(point, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;
  if (!point || !Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lon))) return null;
  const lat = Number(point.lat);
  const lon = Number(point.lon);
  const timeoutMs = Number(deps.timeoutMs) > 0 ? Number(deps.timeoutMs) : WEATHER_TIMEOUT_MS;
  const url = `${OPEN_METEO_ENDPOINT}?latitude=${lat}&longitude=${lon}`
    + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m'
    + '&wind_speed_unit=kmh&timezone=auto';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' }
    });
    if (!response || !response.ok) return null;
    const data = await response.json();
    const current = data && typeof data === 'object' && data.current && typeof data.current === 'object'
      ? data.current
      : {};
    const temperature = Number(current.temperature_2m);
    if (!Number.isFinite(temperature)) return null;
    return {
      temperature,
      apparent: Number(current.apparent_temperature),
      humidity: Number(current.relative_humidity_2m),
      weatherCode: Number(current.weather_code),
      windSpeed: Number(current.wind_speed_10m)
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 把定位 + 天气合并对象格式化为用户可读的一句话回复。
 * @param {object} wx {city, region, temperature, apparent, humidity, weatherCode, windSpeed}
 * @returns {string} 天气回复
 */
function formatWeatherReply(wx) {
  const data = wx && typeof wx === 'object' ? wx : {};
  const place = [data.region, data.city].filter((part) => part && String(part).trim()).join('·')
    || '你所在的位置';
  const desc = describeWeatherCode(data.weatherCode);
  const temp = Number(data.temperature);
  const parts = [`今天 ${place} 的天气：${desc}，气温 ${Math.round(temp)}℃`];
  const apparent = Number(data.apparent);
  if (Number.isFinite(apparent)) parts.push(`体感 ${Math.round(apparent)}℃`);
  const humidity = Number(data.humidity);
  if (Number.isFinite(humidity)) parts.push(`湿度 ${Math.round(humidity)}%`);
  const wind = Number(data.windSpeed);
  if (Number.isFinite(wind) && wind > 0) parts.push(`风速 ${Math.round(wind)} km/h`);
  let reply = `${parts.join('，')}。`;
  if (desc.includes('雨') || desc.includes('雪')) reply += '出门记得带伞～';
  else if (temp >= 32) reply += '天气很热，注意防晒补水～';
  else if (temp <= 5) reply += '天冷，多穿一点～';
  return reply;
}

module.exports = {
  OPEN_METEO_ENDPOINT,
  WEATHER_TIMEOUT_MS,
  describeWeatherCode,
  fetchCurrentWeather,
  formatWeatherReply
};
