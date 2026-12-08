'use strict';

/**
 * API Studio 服务（v4.2.0）：手机「接口调试」应用的请求执行与本地数据层。
 *
 * 安全基线（与 network-tool / dll-doctor 同构）：
 *  - 单一 action 白名单通道，渲染层只能传动作名 + 受控参数；
 *  - URL 仅允许 http/https，禁止 file/data/本地协议；方法固定白名单；
 *  - 所有请求带 AbortController 超时，响应体封顶，任何失败降级为结构化错误，不抛给渲染层；
 *  - 集合 / 环境变量 / 历史 / Cookie 只写 userData 下单个 JSON，绝不碰其他文件；
 *  - 依赖可注入（fetchImpl / fsImpl / now），便于无网络单测。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 动作白名单。 */
const ACTIONS = Object.freeze(['send', 'load', 'save', 'parseCurl']);

/** HTTP 方法白名单。 */
const METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** 请求体类型白名单。 */
const BODY_MODES = Object.freeze(['none', 'json', 'text', 'form', 'urlencoded']);

/** 默认 / 最大超时（毫秒）。 */
const DEFAULT_TIMEOUT = 30000;
const MAX_TIMEOUT = 120000;

/** 响应体上限（5 MiB），防止大文件把内存打爆。 */
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/** 重定向上限。 */
const MAX_REDIRECTS = 5;

/** 本地数据文件名。 */
const DATA_FILE = 'api-studio.json';

/** 默认数据结构。 */
function defaultData() {
  return {
    collections: [],
    environment: { name: '默认环境', variables: {} },
    environments: [],
    history: [],
    cookies: [],
    tabs: [],
    settings: { timeout: DEFAULT_TIMEOUT, followRedirects: true, keepCookies: true }
  };
}

/** 安全的 URL 校验：只放行 http/https，且必须带主机名。 */
function normalizeUrl(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text || text.length > 8192) return null;
  // 模板变量允许出现在 URL 中（发送前会被替换），这里允许 {{...}} 作为字符。
  try {
    const probe = text.replace(/\{\{[^{}]{1,80}\}\}/g, 'https://example.invalid');
    const parsed = new URL(probe);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return text;
  } catch {
    return null;
  }
}

/** 方法归一化。 */
function normalizeMethod(raw) {
  const method = String(raw == null ? '' : raw).trim().toUpperCase();
  return METHODS.includes(method) ? method : 'GET';
}

/** 请求头数组 [{key, value, enabled}] → 对象；剔除空键与危险逐跳头。 */
function normalizeHeaders(raw) {
  const out = {};
  const blocked = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade']);
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!item || item.enabled === false) continue;
    const key = String(item.key == null ? '' : item.key).trim();
    const value = String(item.value == null ? '' : item.value);
    if (!key || blocked.has(key.toLowerCase())) continue;
    if (key.length > 256 || value.length > 8192) continue;
    out[key] = value;
  }
  return out;
}

/** 请求行/Header/Body 中的 {{var}} 变量替换（最多 8 轮，防循环引用）。 */
function interpolate(text, variables) {
  let result = String(text == null ? '' : text);
  const vars = variables && typeof variables === 'object' ? variables : {};
  for (let round = 0; round < 8; round += 1) {
    const next = result.replace(/\{\{\s*([\w.-]{1,80})\s*\}\}/g, (match, key) => {
      const value = Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : undefined;
      return value == null ? match : String(value);
    });
    if (next === result) break;
    result = next;
  }
  return result;
}

/** 把 Set-Cookie 头解析进 cookie jar（按 domain/path 简化匹配）。 */
function mergeCookies(jar, setCookieRaw, url) {
  const list = Array.isArray(jar) ? jar.slice() : [];
  if (!setCookieRaw) return list;
  const lines = Array.isArray(setCookieRaw) ? setCookieRaw : String(setCookieRaw).split(/\n,/);
  let host = '';
  try { host = new URL(url).hostname; } catch { /* ignore */ }
  for (const line of lines) {
    const pair = String(line || '').split(';', 1)[0].trim();
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name || name.length > 128 || value.length > 2048) continue;
    const idx = list.findIndex((c) => c.name === name && (!c.domain || c.domain === host));
    const entry = { name, value, domain: host, path: '/', updatedAt: Date.now() };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
  }
  return list.slice(-200);
}

/** 为请求 URL 拼 Cookie 头。 */
function cookieHeader(jar, url) {
  if (!Array.isArray(jar) || !jar.length) return '';
  let host = '';
  try { host = new URL(url).hostname; } catch { return ''; }
  const pairs = jar
    .filter((c) => c && c.name && (!c.domain || c.domain === host || host.endsWith(`.${c.domain}`)))
    .map((c) => `${c.name}=${c.value}`);
  return pairs.join('; ');
}

/** 构造请求体与 Content-Type。 */
function buildBody(mode, raw, headers, method) {
  const result = { body: undefined, headers: { ...headers } };
  const hasBody = !['GET', 'HEAD'].includes(method);
  if (!hasBody || mode === 'none') return result;
  const text = String(raw == null ? '' : raw);
  if (mode === 'json') {
    try { JSON.parse(text); } catch { /* 允许发送原始文本，由服务端判定 */ }
    result.body = text;
    if (!Object.keys(result.headers).some((k) => k.toLowerCase() === 'content-type')) {
      result.headers['Content-Type'] = 'application/json; charset=utf-8';
    }
  } else if (mode === 'text') {
    result.body = text;
  } else if (mode === 'urlencoded') {
    result.body = text;
    if (!Object.keys(result.headers).some((k) => k.toLowerCase() === 'content-type')) {
      result.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
  } else if (mode === 'form') {
    // 键值表 → 标准 multipart/form-data（由 fetch 的 FormData 生成 boundary）。
    const FormDataCtor = globalThis.FormData;
    if (FormDataCtor) {
      const form = new FormDataCtor();
      let fields = raw;
      if (typeof raw === 'string') {
        fields = String(raw).split('\n').map((line) => {
          const eq = line.indexOf('=');
          return eq > 0 ? { key: line.slice(0, eq).trim(), value: line.slice(eq + 1) } : null;
        }).filter(Boolean);
      }
      if (Array.isArray(fields)) {
        for (const field of fields) {
          if (field && field.enabled !== false && field.key) form.append(String(field.key), String(field.value == null ? '' : field.value));
        }
      }
      result.body = form;
    } else {
      result.body = text;
    }
  }
  return result;
}

/** cURL 命令分词（支持单引号 / 双引号 / 反斜杠转义）。 */
function tokenizeCurl(command) {
  const tokens = [];
  let current = '';
  let quote = '';
  let escaping = false;
  for (const ch of String(command || '')) {
    if (escaping) { current += ch; escaping = false; continue; }
    if (ch === '\\' && quote !== "'") { escaping = true; continue; }
    if (quote) {
      if (ch === quote) quote = '';
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (current) { tokens.push(current); current = ''; }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

/** 解析 cURL → 请求配置（只取常用参数，绝不执行命令）。 */
function parseCurl(command) {
  const tokens = tokenizeCurl(command).filter((t) => t !== 'curl');
  if (!tokens.length) return { ok: false, error: { code: 'E_INVALID_ARG', message: 'cURL 命令为空' } };
  const request = { method: 'GET', url: '', headers: [], body: '', bodyMode: 'none' };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (/^-X$|^--request$/i.test(token)) { request.method = normalizeMethod(tokens[++i]); continue; }
    if (/^-H$|^--header$/i.test(token)) {
      const raw = String(tokens[++i] || '');
      const idx = raw.indexOf(':');
      if (idx > 0) request.headers.push({ key: raw.slice(0, idx).trim(), value: raw.slice(idx + 1).trim(), enabled: true });
      continue;
    }
    if (/^-d$|^--data(-raw|-binary)?$|^--data-urlencode$/i.test(token)) {
      request.body = String(tokens[++i] || '');
      request.bodyMode = /--data-urlencode/i.test(token) ? 'urlencoded' : 'text';
      if (request.method === 'GET') request.method = 'POST';
      continue;
    }
    if (/^-u$|^--user$/i.test(token)) {
      const cred = Buffer.from(String(tokens[++i] || '')).toString('base64');
      request.headers.push({ key: 'Authorization', value: `Basic ${cred}`, enabled: true });
      continue;
    }
    if (/^-b$|^--cookie$/i.test(token)) {
      request.headers.push({ key: 'Cookie', value: String(tokens[++i] || ''), enabled: true });
      continue;
    }
    if (/^-A$|^--user-agent$/i.test(token)) {
      request.headers.push({ key: 'User-Agent', value: String(tokens[++i] || ''), enabled: true });
      continue;
    }
    if (/^--compressed$|^-[kLsSv]$/i.test(token)) continue;
    if (/^-/.test(token)) continue;
    if (!request.url) request.url = token;
  }
  if (!normalizeUrl(request.url)) {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: 'cURL 中没有合法的 http/https 地址' } };
  }
  if (request.bodyMode === 'text') {
    try { JSON.parse(request.body); request.bodyMode = 'json'; } catch { /* keep text */ }
  }
  return { ok: true, action: 'parseCurl', request };
}

/** 安全读取本地数据（坏档回落默认结构）。 */
function readData(userDataDir, fsImpl) {
  if (!userDataDir) return defaultData();
  try {
    const file = path.join(userDataDir, DATA_FILE);
    if (!fsImpl.existsSync(file)) return defaultData();
    const parsed = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    const base = defaultData();
    const out = { ...base };
    for (const key of Object.keys(base)) {
      if (parsed && Object.prototype.hasOwnProperty.call(parsed, key)) out[key] = parsed[key];
    }
    if (!Array.isArray(out.collections)) out.collections = [];
    if (!Array.isArray(out.history)) out.history = [];
    if (!Array.isArray(out.cookies)) out.cookies = [];
    if (!Array.isArray(out.environments)) out.environments = [];
    if (!Array.isArray(out.tabs)) out.tabs = [];
    if (!out.environment || typeof out.environment !== 'object') out.environment = base.environment;
    if (!out.environment.variables || typeof out.environment.variables !== 'object') out.environment.variables = {};
    return out;
  } catch {
    return defaultData();
  }
}

/**
 * 创建 API Studio 服务。
 * @param {object} [deps] {userDataDir, fetchImpl, fsImpl, now}
 * @returns {object} {run, ACTIONS, METHODS, normalizeUrl, interpolate, parseCurl, defaultData}
 */
function createApiStudioService(deps = {}) {
  const userDataDir = typeof deps.userDataDir === 'string' ? deps.userDataDir : '';
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const fsImpl = deps.fsImpl || fs;
  const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now();

  function failure(action, code, message) {
    return { ok: false, action, error: { code, message: String(message || '请求失败') } };
  }

  /** 发起一次请求（fetch + 超时 + 体积封顶）。 */
  async function send(payload) {
    const p = payload || {};
    const url = normalizeUrl(p.url);
    if (!url) return failure('send', 'E_INVALID_ARG', '仅支持合法的 http/https 地址');
    const method = normalizeMethod(p.method);
    const variables = (p.variables && typeof p.variables === 'object') ? p.variables : {};
    const finalUrl = interpolate(url, variables);
    if (!normalizeUrl(finalUrl)) return failure('send', 'E_INVALID_ARG', '变量替换后的地址不合法');

    const headers = normalizeHeaders(
      Array.isArray(p.headers) ? p.headers.map((h) => ({
        key: interpolate(h && h.key, variables),
        value: interpolate(h && h.value, variables),
        enabled: h && h.enabled
      })) : []
    );
    if (p.cookies !== false && p.jar !== false) {
      const cookie = cookieHeader(Array.isArray(p.cookies) ? p.cookies : [], finalUrl);
      if (cookie && !Object.keys(headers).some((k) => k.toLowerCase() === 'cookie')) headers.Cookie = cookie;
    }

    const mode = BODY_MODES.includes(p.bodyMode) ? p.bodyMode : 'none';
    const built = buildBody(mode, interpolate(p.body, variables), headers, method);
    const timeout = Math.min(MAX_TIMEOUT, Math.max(1000, Number(p.timeout) || DEFAULT_TIMEOUT));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const start = nowFn();
    try {
      if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持发起网络请求');
      const response = await fetchImpl(finalUrl, {
        method,
        headers: built.headers,
        body: ['GET', 'HEAD'].includes(method) ? undefined : built.body,
        signal: controller.signal,
        redirect: p.followRedirects === false ? 'manual' : 'follow'
      });
      let text = '';
      let truncated = false;
      if (method !== 'HEAD' && response && typeof response.text === 'function') {
        const raw = await response.text();
        text = String(raw == null ? '' : raw);
        if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
          text = text.slice(0, MAX_RESPONSE_BYTES);
          truncated = true;
        }
      }
      const duration = Math.max(0, Math.round(nowFn() - start));
      const rawHeaders = response && response.headers && typeof response.headers.entries === 'function'
        ? Array.from(response.headers.entries()).map(([key, value]) => ({ key, value }))
        : [];
      const setCookie = response && response.headers && typeof response.headers.get === 'function'
        ? response.headers.get('set-cookie') : '';
      const cookies = mergeCookies(
        Array.isArray(p.cookies) ? p.cookies : [],
        setCookie,
        finalUrl
      );
      return {
        ok: true, action: 'send',
        status: response ? response.status : 0,
        statusText: response ? (response.statusText || '') : '',
        url: finalUrl,
        method,
        headers: rawHeaders,
        body: text,
        truncated,
        size: Buffer.byteLength(text, 'utf8'),
        duration,
        cookies,
        checkedAt: nowFn()
      };
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || /abort/i.test(String(err.message)));
      return failure('send', aborted ? 'E_TIMEOUT' : 'E_NETWORK',
        aborted ? `请求超时（${timeout}ms）` : ((err && err.message) || '请求失败'));
    } finally {
      clearTimeout(timer);
    }
  }

  /** 统一动作入口。 */
  async function run(action, payload = {}) {
    if (!ACTIONS.includes(action)) return failure(action, 'E_INVALID_ARG', '未知接口调试动作');
    const p = payload || {};
    try {
      switch (action) {
        case 'send': return await send(p);
        case 'load': return { ok: true, action: 'load', data: readData(userDataDir, fsImpl) };
        case 'save': {
          if (!userDataDir) return failure('save', 'E_INVALID_ARG', '未配置本地数据目录');
          const data = p.data && typeof p.data === 'object' ? p.data : {};
          const file = path.join(userDataDir, DATA_FILE);
          const tmp = `${file}.${process.pid}.tmp`;
          fsImpl.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
          fsImpl.renameSync(tmp, file);
          return { ok: true, action: 'save', savedAt: nowFn() };
        }
        case 'parseCurl': return parseCurl(p.command);
        default: return failure(action, 'E_INVALID_ARG', '未知接口调试动作');
      }
    } catch (err) {
      return failure(action, 'E_INTERNAL', (err && err.message) || '操作失败');
    }
  }

  return { run, ACTIONS, METHODS, BODY_MODES, normalizeUrl, normalizeMethod, interpolate, parseCurl, defaultData };
}

module.exports = {
  createApiStudioService,
  ACTIONS,
  METHODS,
  BODY_MODES,
  DEFAULT_TIMEOUT,
  MAX_TIMEOUT,
  MAX_RESPONSE_BYTES,
  DATA_FILE,
  normalizeUrl,
  normalizeMethod,
  normalizeHeaders,
  interpolate,
  parseCurl,
  tokenizeCurl,
  defaultData
};
