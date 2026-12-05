'use strict';

/**
 * 星漫剧场同步服务（主进程受控网络边界）。
 * - 仅允许用户显式配置的 http/https WebDAV 或更新清单 URL；
 * - Basic Auth、10 秒超时、2MB 响应上限、禁止跨域重定向；
 * - 不记录账号密码，不请求任何第三方短剧平台接口。
 * 全部依赖可注入，单测不触网。
 */

const DRAMA_VERSION = '3.6.0';
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10000;
const SYNC_FILE = 'buddy-drama/sync.json';

function validHttpUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  return u;
}

function syncEndpoint(raw) {
  const u = validHttpUrl(raw);
  if (!u) return null;
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/${SYNC_FILE}`;
  u.search = '';
  u.hash = '';
  return u.toString();
}

function authHeader(config) {
  const username = String((config && config.username) || '');
  const password = String((config && config.password) || '');
  if (!username && !password) return null;
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

async function readLimited(res, maxBytes = MAX_BYTES) {
  const declared = Number(res.headers && res.headers.get ? res.headers.get('content-length') : 0) || 0;
  if (declared > maxBytes) throw new Error('响应内容超过 2MB 上限');
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* 已超限，忽略取消异常 */ }
        throw new Error('响应内容超过 2MB 上限');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('响应内容超过 2MB 上限');
  return text;
}

/**
 * @param {{fetch?: function, AbortController?: function, setTimeout?: function, clearTimeout?: function, now?: function}} [deps]
 */
function createDramaSyncService(deps = {}) {
  const fetchFn = deps.fetch || globalThis.fetch;
  const AbortCtor = deps.AbortController || globalThis.AbortController;
  const setTimer = deps.setTimeout || setTimeout;
  const clearTimer = deps.clearTimeout || clearTimeout;

  async function request(url, options = {}, config = null) {
    if (typeof fetchFn !== 'function') return { ok: false, error: '当前运行环境不支持网络请求' };
    const controller = new AbortCtor();
    const timer = setTimer(() => controller.abort(), TIMEOUT_MS);
    const headers = { ...(options.headers || {}) };
    const auth = authHeader(config);
    if (auth) headers.Authorization = auth;
    try {
      const res = await fetchFn(url, {
        method: options.method || 'GET',
        headers,
        body: options.body,
        signal: controller.signal,
        redirect: 'error'
      });
      return { ok: true, res };
    } catch (err) {
      if (err && err.name === 'AbortError') return { ok: false, error: '请求超时（10 秒）' };
      return { ok: false, error: (err && err.message ? err.message : String(err)) };
    } finally {
      clearTimer(timer);
    }
  }

  async function webdav(payload = {}) {
    const config = payload.config || {};
    const endpoint = syncEndpoint(config.url);
    if (!endpoint) return { ok: false, error: 'WebDAV 地址必须是合法的 http/https 目录地址' };
    const op = payload.op;
    if (!['test', 'get', 'put'].includes(op)) return { ok: false, error: '未知 WebDAV 操作' };

    if (op === 'put') {
      let body;
      try { body = JSON.stringify(payload.data || {}); } catch { return { ok: false, error: '同步数据无法序列化' }; }
      if (Buffer.byteLength(body, 'utf8') > MAX_BYTES) return { ok: false, error: '同步数据超过 2MB 上限' };
      const r = await request(endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body }, config);
      if (!r.ok) return r;
      if (r.res.status < 200 || r.res.status >= 300) return { ok: false, status: r.res.status, error: `上传失败 · HTTP ${r.res.status}` };
      return { ok: true, status: r.res.status };
    }

    const r = await request(endpoint, { method: 'GET' }, config);
    if (!r.ok) return r;
    const status = r.res.status;
    if (status === 404) return op === 'test' ? { ok: true, status, connected: true, data: null } : { ok: true, status, data: null };
    if (status < 200 || status >= 300) return { ok: false, status, error: `连接失败 · HTTP ${status}` };
    if (op === 'test') return { ok: true, status, connected: true };
    let data;
    try { data = JSON.parse(await readLimited(r.res)); }
    catch (err) { return { ok: false, status, error: `同步数据读取失败：${err.message}` }; }
    return { ok: true, status, data };
  }

  async function updateCheck(payload = {}) {
    const raw = String(payload.url || '').trim();
    if (!raw) return { ok: true, currentVersion: DRAMA_VERSION, latestVersion: DRAMA_VERSION, notes: '本地构建版本', local: true };
    const u = validHttpUrl(raw);
    if (!u) return { ok: false, error: '更新清单地址必须是合法的 http/https URL' };
    const r = await request(u.toString(), { method: 'GET', headers: { Accept: 'application/json' } });
    if (!r.ok) return r;
    if (r.res.status < 200 || r.res.status >= 300) return { ok: false, status: r.res.status, error: `检查失败 · HTTP ${r.res.status}` };
    let data;
    try { data = JSON.parse(await readLimited(r.res)); }
    catch (err) { return { ok: false, error: `更新清单解析失败：${err.message}` }; }
    const latestVersion = String(data.latestVersion || data.version || DRAMA_VERSION);
    return {
      ok: true,
      currentVersion: DRAMA_VERSION,
      latestVersion,
      notes: String(data.notes || data.changelog || '').slice(0, 2000),
      url: typeof data.url === 'string' && validHttpUrl(data.url) ? data.url : null
    };
  }

  return { webdav, updateCheck };
}

module.exports = { createDramaSyncService, DRAMA_VERSION, MAX_BYTES, TIMEOUT_MS, syncEndpoint };
