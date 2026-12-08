'use strict';

/**
 * API Studio 服务（v4.3.0）：手机「接口调试」应用的请求执行、脚本、代码生成、导入导出与本地数据层。
 *
 * 安全基线（与 network-tool / dll-doctor 同构）：
 *  - 单一 action 白名单通道，渲染层只能传动作名 + 受控参数；
 *  - URL 仅允许 http/https，禁止 file/data/本地协议；方法固定白名单；
 *  - 跨域重定向自动剥离 Authorization / Cookie；请求头禁止 CR/LF 注入；
 *  - 所有请求带超时与取消，响应体封顶，任何失败降级为结构化错误，不抛给渲染层；
 *  - 脚本在 node:vm 沙箱里跑，且导入的脚本默认不启用；
 *  - 集合 / 环境变量 / 历史 / Cookie 只写 userData 下单个 JSON，导出文件只写 userData/api-studio-exports；
 *  - 依赖可注入（fetchImpl / fsImpl / now / transport / scriptRunner），便于无网络单测。
 */

const fs = require('node:fs');
const path = require('node:path');

const transport = require('./api-studio-transport');
const scriptRunner = require('./api-studio-script');
const codegen = require('./api-studio-codegen');
const importer = require('./api-studio-import');

/** 动作白名单。 */
const ACTIONS = Object.freeze([
  'send', 'load', 'save', 'parseCurl',
  'script', 'codegen', 'importCollection', 'exportCollection', 'exportFile',
  'oauthToken', 'cancel',
  'wsOpen', 'wsSend', 'wsClose', 'wsPoll', 'wsList'
]);

/** HTTP 方法白名单。 */
const METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** 请求体类型白名单。 */
const BODY_MODES = Object.freeze(['none', 'json', 'text', 'xml', 'graphql', 'form', 'urlencoded', 'binary']);

/** 默认 / 最大超时（毫秒）。 */
const DEFAULT_TIMEOUT = 30000;
const MAX_TIMEOUT = 120000;

/** 响应体上限（5 MiB），防止大文件把内存打爆。 */
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/** 请求体上限（20 MiB），文件上传用。 */
const MAX_REQUEST_BYTES = 20 * 1024 * 1024;

/** 重定向上限。 */
const MAX_REDIRECTS = 5;

/** 本地数据文件名。 */
const DATA_FILE = 'api-studio.json';

/** 导出目录名（位于 userData 下）。 */
const EXPORT_DIR = 'api-studio-exports';

/** WebSocket 单连接消息队列上限。 */
const MAX_WS_QUEUE = 200;

/** 二进制响应类型判定。 */
const BINARY_TYPES = /^(image|audio|video|font)\/|^application\/(pdf|zip|octet-stream|gzip|x-7z-compressed|x-rar-compressed|wasm)/i;

/** 默认数据结构。 */
function defaultData() {
  return {
    version: 2,
    collections: [],
    environment: { name: '默认环境', variables: {} },
    environments: [],
    globals: {},
    history: [],
    cookies: [],
    tabs: [],
    settings: { timeout: DEFAULT_TIMEOUT, followRedirects: true, maxRedirects: MAX_REDIRECTS, verifySsl: true, keepCookies: true, prettyPrint: true }
  };
}

/** 安全的 URL 校验：只放行 http/https，且必须带主机名。 */
function normalizeUrl(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!text || text.length > 8192) return null;
  if (/[\r\n\0]/.test(text)) return null;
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

/** 请求头数组 [{key, value, enabled}] → 对象；剔除空键、危险逐跳头与 CR/LF 注入。 */
function normalizeHeaders(raw) {
  const out = {};
  const blocked = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade', 'keep-alive', 'proxy-connection']);
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!item || item.enabled === false) continue;
    const key = String(item.key == null ? '' : item.key).trim();
    const value = String(item.value == null ? '' : item.value);
    if (!key || blocked.has(key.toLowerCase())) continue;
    if (key.length > 256 || value.length > 8192) continue;
    if (/[\r\n\0]/.test(key) || /[\r\n\0]/.test(value)) continue;
    out[key] = value;
  }
  return out;
}

/** 请求行/Header/Body 中的 {{var}} 变量替换（含 {{$guid}} 等动态变量，最多 8 轮防循环）。 */
function interpolate(text, variables) {
  let result = String(text == null ? '' : text);
  const vars = variables && typeof variables === 'object' ? variables : {};
  for (let round = 0; round < 8; round += 1) {
    const next = result.replace(/\{\{\s*([\w.$@-]{1,80})\s*\}\}/g, (match, key) => {
      if (Object.prototype.hasOwnProperty.call(vars, key) && vars[key] != null) return String(vars[key]);
      if (scriptRunner.isDynamicVar(key)) return scriptRunner.dynamicValue(key);
      return match;
    });
    if (next === result) break;
    result = next;
  }
  return result;
}

/** 解析一条 Set-Cookie。 */
function parseSetCookie(line, host) {
  const parts = String(line || '').split(';');
  const pair = parts.shift() || '';
  const eq = pair.indexOf('=');
  if (eq <= 0) return null;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (!name || name.length > 128 || value.length > 4096) return null;
  const cookie = { name, value, domain: host, path: '/', updatedAt: Date.now() };
  for (const attr of parts) {
    const [rawKey, ...rest] = attr.split('=');
    const key = String(rawKey || '').trim().toLowerCase();
    const attrValue = rest.join('=').trim();
    if (key === 'domain' && attrValue) cookie.domain = attrValue.replace(/^\./, '').toLowerCase();
    else if (key === 'path' && attrValue) cookie.path = attrValue;
    else if (key === 'expires' && attrValue) cookie.expires = Date.parse(attrValue) || null;
    else if (key === 'max-age' && attrValue) cookie.expires = Date.now() + Number(attrValue) * 1000;
    else if (key === 'secure') cookie.secure = true;
    else if (key === 'httponly') cookie.httpOnly = true;
    else if (key === 'samesite' && attrValue) cookie.sameSite = attrValue;
  }
  return cookie;
}

/** 把 Set-Cookie 头解析进 cookie jar。 */
function mergeCookies(jar, setCookieRaw, url) {
  const list = Array.isArray(jar) ? jar.slice() : [];
  if (!setCookieRaw) return list;
  const lines = Array.isArray(setCookieRaw) ? setCookieRaw : [String(setCookieRaw)];
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* ignore */ }
  for (const line of lines) {
    for (const piece of String(line || '').split('\n')) {
      const cookie = parseSetCookie(piece, host);
      if (!cookie) continue;
      const idx = list.findIndex((c) => c.name === cookie.name && c.domain === cookie.domain && c.path === cookie.path);
      if (idx >= 0) list[idx] = cookie;
      else list.push(cookie);
    }
  }
  return list.slice(-200);
}

/** 为请求 URL 拼 Cookie 头（域名 / 路径 / 过期 / Secure 匹配）。 */
function cookieHeader(jar, url) {
  if (!Array.isArray(jar) || !jar.length) return '';
  let parsed;
  try { parsed = new URL(url); } catch { return ''; }
  const host = parsed.hostname.toLowerCase();
  const isSecure = parsed.protocol === 'https:';
  const now = Date.now();
  const pairs = jar
    .filter((c) => {
      if (!c || !c.name) return false;
      if (c.expires && Number(c.expires) < now) return false;
      if (c.secure && !isSecure) return false;
      const domain = String(c.domain || '').toLowerCase();
      if (domain && host !== domain && !host.endsWith(`.${domain}`)) return false;
      const cookiePath = String(c.path || '/');
      if (cookiePath !== '/' && !parsed.pathname.startsWith(cookiePath)) return false;
      return true;
    })
    .map((c) => `${c.name}=${c.value}`);
  return pairs.join('; ');
}

/** 构造请求体与 Content-Type（手工拼 multipart，不依赖 FormData / Blob）。 */
function buildBody(mode, raw, headers, method, extras = {}) {
  const result = { body: null, headers: { ...headers }, contentType: '' };
  const hasBody = !['GET', 'HEAD'].includes(method);
  if (!hasBody || mode === 'none') return result;
  const text = typeof raw === 'string' ? raw : '';
  const hasContentType = Object.keys(result.headers).some((k) => k.toLowerCase() === 'content-type');

  if (mode === 'json') {
    result.body = Buffer.from(text, 'utf8');
    result.contentType = 'application/json; charset=utf-8';
  } else if (mode === 'xml') {
    result.body = Buffer.from(text, 'utf8');
    result.contentType = 'application/xml; charset=utf-8';
  } else if (mode === 'text') {
    result.body = Buffer.from(text, 'utf8');
    result.contentType = 'text/plain; charset=utf-8';
  } else if (mode === 'urlencoded') {
    result.body = Buffer.from(text, 'utf8');
    result.contentType = 'application/x-www-form-urlencoded';
  } else if (mode === 'graphql') {
    const gql = extras.graphql && typeof extras.graphql === 'object' ? extras.graphql : {};
    let variables = {};
    const rawVars = String(gql.variables || '').trim();
    if (rawVars) { try { variables = JSON.parse(rawVars); } catch { variables = {}; } }
    result.body = Buffer.from(JSON.stringify({ query: String(gql.query || ''), variables }), 'utf8');
    result.contentType = 'application/json; charset=utf-8';
  } else if (mode === 'form') {
    let fields = extras.form;
    if (!Array.isArray(fields)) {
      // 兼容旧版：body 传数组或 "key=value\n" 文本。
      fields = Array.isArray(raw) ? raw : String(text).split('\n').map((line) => {
        const eq = line.indexOf('=');
        return eq > 0 ? { key: line.slice(0, eq).trim(), value: line.slice(eq + 1) } : null;
      }).filter(Boolean);
    }
    // 禁用的字段不参与 multipart 拼装。
    fields = fields.filter((f) => f && f.key && f.enabled !== false);
    const boundary = transport.makeBoundary();
    result.body = transport.buildMultipart(fields, boundary);
    result.contentType = `multipart/form-data; boundary=${boundary}`;
  } else if (mode === 'binary') {
    const bin = extras.binary && typeof extras.binary === 'object' ? extras.binary : {};
    result.body = Buffer.from(String(bin.base64 || ''), 'base64');
    result.contentType = String(bin.mime || 'application/octet-stream');
  }

  if (result.body && !hasContentType && result.contentType) {
    result.headers['Content-Type'] = result.contentType;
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
  const request = { method: 'GET', url: '', headers: [], body: '', bodyMode: 'none', form: [], urlencoded: [], params: [], pathVars: {}, auth: { type: 'none' } };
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
      const raw = String(tokens[++i] || '');
      request.body = raw;
      request.bodyMode = /--data-urlencode/i.test(token) ? 'urlencoded' : 'text';
      if (request.bodyMode === 'urlencoded') {
        const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
        request.urlencoded = raw.split('&').filter(Boolean).map((pair) => {
          const eq = pair.indexOf('=');
          return { key: decode(eq > 0 ? pair.slice(0, eq) : pair), value: decode(eq > 0 ? pair.slice(eq + 1) : ''), enabled: true };
        });
      }
      if (request.method === 'GET') request.method = 'POST';
      continue;
    }
    if (/^-F$|^--form$/i.test(token)) {
      const raw = String(tokens[++i] || '');
      const eq = raw.indexOf('=');
      if (eq > 0) {
        const value = raw.slice(eq + 1);
        request.form.push(value.startsWith('@')
          ? { key: raw.slice(0, eq), value: '', type: 'file', filename: value.slice(1), enabled: true }
          : { key: raw.slice(0, eq), value, type: 'text', enabled: true });
        request.bodyMode = 'form';
        if (request.method === 'GET') request.method = 'POST';
      }
      continue;
    }
    if (/^-u$|^--user$/i.test(token)) {
      const cred = String(tokens[++i] || '');
      const idx = cred.indexOf(':');
      request.auth = { type: 'basic', user: idx > 0 ? cred.slice(0, idx) : cred, pass: idx > 0 ? cred.slice(idx + 1) : '' };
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
    if (/^-G$|^--get$/i.test(token)) { request.method = 'GET'; continue; }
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

/** 迁移旧版集合结构（requests 数组 → items 树）。 */
function normalizeCollection(col) {
  if (!col || typeof col !== 'object') return null;
  const out = {
    id: String(col.id || importer.newId('col')),
    name: String(col.name || '未命名集合'),
    description: String(col.description || ''),
    variables: col.variables && typeof col.variables === 'object' ? col.variables : {},
    auth: col.auth && typeof col.auth === 'object' ? col.auth : { type: 'none' },
    items: []
  };
  const source = Array.isArray(col.items) ? col.items : (Array.isArray(col.requests) ? col.requests : []);
  out.items = source.map(normalizeItem).filter(Boolean);
  return out;
}

/** 迁移 / 补全单个条目。 */
function normalizeItem(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.type === 'folder' || Array.isArray(item.items)) {
    return {
      id: String(item.id || importer.newId('folder')),
      type: 'folder',
      name: String(item.name || '未命名文件夹'),
      description: String(item.description || ''),
      items: (Array.isArray(item.items) ? item.items : []).map(normalizeItem).filter(Boolean)
    };
  }
  return {
    id: String(item.id || importer.newId('req')),
    type: 'request',
    name: String(item.name || '未命名请求'),
    description: String(item.description || ''),
    method: normalizeMethod(item.method),
    url: String(item.url || ''),
    params: Array.isArray(item.params) ? item.params : [],
    pathVars: item.pathVars && typeof item.pathVars === 'object' ? item.pathVars : {},
    headers: Array.isArray(item.headers) ? item.headers : [],
    bodyMode: BODY_MODES.includes(item.bodyMode) ? item.bodyMode : 'none',
    body: typeof item.body === 'string' ? item.body : '',
    form: Array.isArray(item.form) ? item.form : [],
    urlencoded: Array.isArray(item.urlencoded) ? item.urlencoded : [],
    graphql: item.graphql && typeof item.graphql === 'object' ? item.graphql : { query: '', variables: '' },
    binary: item.binary && typeof item.binary === 'object' ? item.binary : null,
    auth: item.auth && typeof item.auth === 'object' ? item.auth : { type: 'none' },
    prerequest: typeof item.prerequest === 'string' ? item.prerequest : '',
    tests: typeof item.tests === 'string' ? item.tests : '',
    scriptsDisabled: item.scriptsDisabled !== false && Boolean(item.prerequest || item.tests) ? Boolean(item.scriptsDisabled) : false,
    settings: item.settings && typeof item.settings === 'object' ? item.settings : {},
    examples: Array.isArray(item.examples) ? item.examples : []
  };
}

/** 安全读取本地数据（坏档回落默认结构）。 */
function readData(userDataDir, fsImpl) {
  const base = defaultData();
  if (!userDataDir) return base;
  try {
    const file = path.join(userDataDir, DATA_FILE);
    if (!fsImpl.existsSync(file)) return base;
    const parsed = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    const out = { ...base };
    for (const key of Object.keys(base)) {
      if (parsed && Object.prototype.hasOwnProperty.call(parsed, key)) out[key] = parsed[key];
    }
    out.collections = (Array.isArray(out.collections) ? out.collections : []).map(normalizeCollection).filter(Boolean);
    if (!Array.isArray(out.history)) out.history = [];
    if (!Array.isArray(out.cookies)) out.cookies = [];
    if (!Array.isArray(out.environments)) out.environments = [];
    if (!Array.isArray(out.tabs)) out.tabs = [];
    if (!out.globals || typeof out.globals !== 'object') out.globals = {};
    if (!out.environment || typeof out.environment !== 'object') out.environment = base.environment;
    if (!out.environment.variables || typeof out.environment.variables !== 'object') out.environment.variables = {};
    if (!out.settings || typeof out.settings !== 'object') out.settings = base.settings;
    return out;
  } catch {
    return base;
  }
}

/** 统计集合里的请求数量。 */
function countRequests(items) {
  let total = 0;
  for (const item of Array.isArray(items) ? items : []) {
    if (!item) continue;
    if (item.type === 'folder') total += countRequests(item.items);
    else total += 1;
  }
  return total;
}

/** 文件名净化：只留安全字符，避免路径穿越。 */
function safeFileName(name, fallback) {
  const text = String(name == null ? '' : name).replace(/[\\/:*?"<>|\r\n\0]/g, '_').replace(/^\.+/, '').trim();
  return text || fallback;
}

/**
 * 创建 API Studio 服务。
 * @param {object} [deps] {userDataDir, fetchImpl, fsImpl, now, transportImpl, scriptRunnerImpl, wsImpl}
 * @returns {object} 服务对象
 */
function createApiStudioService(deps = {}) {
  const userDataDir = typeof deps.userDataDir === 'string' ? deps.userDataDir : '';
  const fetchImpl = typeof deps.fetchImpl === 'function' ? deps.fetchImpl : null;
  const fsImpl = deps.fsImpl || fs;
  const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const transportImpl = typeof deps.transportImpl === 'function' ? deps.transportImpl : transport.request;
  const scriptImpl = deps.scriptRunnerImpl || scriptRunner.runScript;
  const wsFactory = deps.wsImpl || (() => {
    try { return require('ws'); } catch { return null; }
  })();

  /** 进行中的请求（用于取消）。 */
  const inflight = new Map();
  /** WebSocket 连接表。 */
  const sockets = new Map();

  function failure(action, code, message) {
    return { ok: false, action, error: { code, message: String(message || '请求失败') } };
  }

  /** 走注入的 fetch（兼容旧测试）或真实传输层。 */
  async function perform(url, options) {
    if (fetchImpl) {
      return transport.fetchAdapter(fetchImpl, url, {
        method: options.method,
        headersObject: options.headersObject,
        body: options.body,
        signal: options.signal,
        followRedirects: options.followRedirects
      });
    }
    return transportImpl(url, options);
  }

  /** 发起一次请求（传输层 + 超时 + 体积封顶 + Cookie）。 */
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
    const jar = Array.isArray(p.cookies) ? p.cookies : [];
    if (p.keepCookies !== false && jar.length) {
      const cookie = cookieHeader(jar, finalUrl);
      if (cookie && !Object.keys(headers).some((k) => k.toLowerCase() === 'cookie')) headers.Cookie = cookie;
    }

    const mode = BODY_MODES.includes(p.bodyMode) ? p.bodyMode : 'none';
    const built = buildBody(
      mode,
      interpolate(typeof p.body === 'string' ? p.body : (Array.isArray(p.body) ? '' : p.body), variables),
      headers,
      method,
      {
        form: Array.isArray(p.form) ? p.form.map((f) => ({
          key: interpolate(f && f.key, variables),
          value: f && f.type === 'file' ? '' : interpolate(f && f.value, variables),
          enabled: f && f.enabled,
          type: f && f.type,
          filename: f && f.filename,
          mime: f && f.mime,
          base64: f && f.base64
        })) : null,
        graphql: p.graphql && typeof p.graphql === 'object'
          ? { query: interpolate(p.graphql.query, variables), variables: interpolate(p.graphql.variables, variables) }
          : null,
        binary: p.binary && typeof p.binary === 'object' ? p.binary : null
      }
    );
    if (built.body && built.body.length > MAX_REQUEST_BYTES) {
      return failure('send', 'E_TOO_LARGE', `请求体超过 ${MAX_REQUEST_BYTES} 字节上限`);
    }

    const timeout = Math.min(MAX_TIMEOUT, Math.max(1000, Number(p.timeout) || DEFAULT_TIMEOUT));
    const controller = new AbortController();
    const requestId = typeof p.requestId === 'string' ? p.requestId : '';
    if (requestId) inflight.set(requestId, controller);
    const start = nowFn();
    try {
      const result = await perform(finalUrl, {
        method,
        headers: built.headers,
        headersObject: built.headers,
        body: ['GET', 'HEAD'].includes(method) ? null : built.body,
        timeout,
        maxBytes: Math.min(MAX_RESPONSE_BYTES, Math.max(1024, Number(p.maxBytes) || MAX_RESPONSE_BYTES)),
        followRedirects: p.followRedirects !== false,
        maxRedirects: Math.min(20, Math.max(0, Number(p.maxRedirects) || MAX_REDIRECTS)),
        verifySsl: p.verifySsl !== false,
        signal: controller.signal
      });
      const duration = Math.max(0, Math.round(nowFn() - start));
      const buffer = Buffer.isBuffer(result.body) ? result.body : Buffer.from(String(result.body || ''), 'utf8');
      const headerList = transport.toHeaderList(result.headers).map(([key, value]) => ({ key, value }));
      const contentType = transport.headerValue(headerList, 'content-type');
      const isBinary = BINARY_TYPES.test(contentType);
      const setCookieLines = [
        ...(Array.isArray(result.setCookies) ? result.setCookies : []),
        ...headerList.filter((h) => h.key === 'set-cookie').map((h) => h.value)
      ];
      const cookies = mergeCookies(jar, setCookieLines, finalUrl);
      const bodyText = isBinary ? '' : buffer.toString('utf8');
      return {
        ok: true,
        action: 'send',
        status: result.status,
        statusText: result.statusText,
        url: result.url || finalUrl,
        method,
        headers: headerList,
        body: bodyText,
        bodyBase64: isBinary ? buffer.toString('base64') : '',
        isBinary,
        contentType,
        truncated: Boolean(result.truncated),
        size: buffer.length,
        duration,
        ttfb: Math.max(0, Math.round(result.ttfb || 0)),
        download: Math.max(0, Math.round(result.download || 0)),
        redirects: Array.isArray(result.redirects) ? result.redirects : [],
        requestEcho: {
          method,
          url: finalUrl,
          headers: Object.entries(built.headers).map(([key, value]) => ({ key, value })),
          body: built.body ? built.body.toString('utf8').slice(0, 4096) : ''
        },
        cookies,
        checkedAt: nowFn()
      };
    } catch (err) {
      const aborted = err && (err.name === 'AbortError' || err.code === 'EABORTED' || /abort/i.test(String(err.message)));
      const timeoutErr = err && (err.code === 'ETIMEDOUT' || /timeout|超时/i.test(String(err.message)));
      return failure('send',
        aborted ? 'E_ABORTED' : (timeoutErr ? 'E_TIMEOUT' : 'E_NETWORK'),
        aborted ? '请求已取消' : (timeoutErr ? `请求超时（${timeout}ms）` : transport.describeError(err)));
    } finally {
      if (requestId) inflight.delete(requestId);
    }
  }

  /** OAuth 2.0 取 token（client_credentials / password / refresh_token）。 */
  async function oauthToken(payload) {
    const p = payload || {};
    const tokenUrl = normalizeUrl(p.accessTokenUrl);
    if (!tokenUrl) return failure('oauthToken', 'E_INVALID_ARG', '令牌地址必须是合法的 http/https 地址');
    const grantType = ['client_credentials', 'password', 'refresh_token'].includes(p.grantType) ? p.grantType : 'client_credentials';
    const form = new URLSearchParams();
    form.set('grant_type', grantType);
    if (p.scope) form.set('scope', String(p.scope));
    if (grantType === 'password') {
      form.set('username', String(p.username || ''));
      form.set('password', String(p.password || ''));
    }
    if (grantType === 'refresh_token') form.set('refresh_token', String(p.refreshToken || ''));
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
    if (p.clientAuth !== 'body' && (p.clientId || p.clientSecret)) {
      headers.Authorization = `Basic ${Buffer.from(`${p.clientId || ''}:${p.clientSecret || ''}`, 'utf8').toString('base64')}`;
    } else {
      if (p.clientId) form.set('client_id', String(p.clientId));
      if (p.clientSecret) form.set('client_secret', String(p.clientSecret));
    }
    try {
      const result = await perform(tokenUrl, {
        method: 'POST',
        headers,
        headersObject: headers,
        body: Buffer.from(form.toString(), 'utf8'),
        timeout: Math.min(MAX_TIMEOUT, Math.max(1000, Number(p.timeout) || 20000)),
        maxBytes: 1024 * 1024,
        followRedirects: true,
        maxRedirects: MAX_REDIRECTS,
        verifySsl: p.verifySsl !== false
      });
      const buffer = Buffer.isBuffer(result.body) ? result.body : Buffer.from(String(result.body || ''), 'utf8');
      const text = buffer.toString('utf8');
      let data = {};
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
      return {
        ok: true,
        action: 'oauthToken',
        status: result.status,
        token: data,
        accessToken: String(data.access_token || ''),
        tokenType: String(data.token_type || ''),
        expiresIn: Number(data.expires_in) || 0,
        scope: String(data.scope || ''),
        raw: text.slice(0, 4096)
      };
    } catch (err) {
      return failure('oauthToken', 'E_NETWORK', transport.describeError(err));
    }
  }

  /** WebSocket：建立连接。 */
  function wsOpen(payload) {
    const p = payload || {};
    const url = String(p.url || '').trim();
    if (!/^wss?:\/\//i.test(url) || /[\r\n\0]/.test(url)) {
      return failure('wsOpen', 'E_INVALID_ARG', '仅支持 ws:// 或 wss:// 地址');
    }
    if (!wsFactory) return failure('wsOpen', 'E_UNSUPPORTED', '当前环境不支持 WebSocket');
    const id = typeof p.id === 'string' && p.id ? p.id : importer.newId('ws');
    if (sockets.has(id)) return failure('wsOpen', 'E_INVALID_ARG', '连接已存在');
    const headers = normalizeHeaders(Array.isArray(p.headers) ? p.headers : []);
    let socket;
    try {
      socket = new wsFactory(url, { headers, handshakeTimeout: 15000, maxPayload: 4 * 1024 * 1024 });
    } catch (err) {
      return failure('wsOpen', 'E_NETWORK', (err && err.message) || 'WebSocket 连接失败');
    }
    const entry = { id, url, socket, queue: [], state: 'connecting', openedAt: nowFn(), closedAt: 0 };
    sockets.set(id, entry);
    socket.on('open', () => { entry.state = 'open'; });
    socket.on('message', (data) => {
      if (entry.queue.length >= MAX_WS_QUEUE) entry.queue.shift();
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      entry.queue.push({ at: nowFn(), text: text.slice(0, 100000), binary: Buffer.isBuffer(data) });
    });
    socket.on('close', (code, reason) => {
      entry.state = 'closed';
      entry.closedAt = nowFn();
      entry.closeCode = code;
      entry.closeReason = Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason || '');
    });
    socket.on('error', (err) => {
      entry.state = 'error';
      entry.error = String((err && err.message) || err);
    });
    return { ok: true, action: 'wsOpen', id, url, state: entry.state };
  }

  /** WebSocket：发送消息。 */
  function wsSend(payload) {
    const p = payload || {};
    const entry = sockets.get(String(p.id || ''));
    if (!entry) return failure('wsSend', 'E_INVALID_ARG', '连接不存在');
    if (entry.state !== 'open') return failure('wsSend', 'E_INVALID_ARG', `连接未就绪（${entry.state}）`);
    try {
      entry.socket.send(String(p.message == null ? '' : p.message));
      return { ok: true, action: 'wsSend', id: entry.id, sentAt: nowFn() };
    } catch (err) {
      return failure('wsSend', 'E_NETWORK', (err && err.message) || '发送失败');
    }
  }

  /** WebSocket：关闭连接。 */
  function wsClose(payload) {
    const p = payload || {};
    const id = String(p.id || '');
    const entry = sockets.get(id);
    if (!entry) return { ok: true, action: 'wsClose', id, alreadyClosed: true };
    try { entry.socket.close(); } catch { /* ignore */ }
    sockets.delete(id);
    return { ok: true, action: 'wsClose', id };
  }

  /** WebSocket：拉取消息队列（渲染层轮询，不新增推送通道）。 */
  function wsPoll(payload) {
    const p = payload || {};
    const entry = sockets.get(String(p.id || ''));
    if (!entry) return failure('wsPoll', 'E_INVALID_ARG', '连接不存在');
    const messages = entry.queue.splice(0, entry.queue.length);
    return {
      ok: true,
      action: 'wsPoll',
      id: entry.id,
      state: entry.state,
      messages,
      error: entry.error || '',
      closeCode: entry.closeCode == null ? null : entry.closeCode,
      closeReason: entry.closeReason || ''
    };
  }

  /** WebSocket：列出连接。 */
  function wsList() {
    return {
      ok: true,
      action: 'wsList',
      connections: Array.from(sockets.values()).map((entry) => ({
        id: entry.id, url: entry.url, state: entry.state, openedAt: entry.openedAt, pending: entry.queue.length
      }))
    };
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
        case 'script': {
          const result = scriptImpl({
            code: p.code,
            phase: p.phase,
            timeout: p.timeout,
            context: p.context && typeof p.context === 'object' ? p.context : {}
          });
          return { ...result, action: 'script' };
        }
        case 'codegen': {
          const result = codegen.generate(p.lang, p.request);
          return { ...result, action: 'codegen' };
        }
        case 'importCollection': {
          const result = importer.importAny(p.text != null ? p.text : p.json);
          if (!result.ok) return { ...result, action: 'importCollection' };
          const collections = (result.collections || []).map(normalizeCollection).filter(Boolean);
          const requestCount = collections.reduce((sum, col) => sum + countRequests(col.items), 0);
          return { ok: true, action: 'importCollection', format: result.format, collections, requestCount };
        }
        case 'exportCollection': {
          const result = importer.exportPostman(p.collection);
          return { ...result, action: 'exportCollection' };
        }
        case 'exportFile': {
          if (!userDataDir) return failure('exportFile', 'E_INVALID_ARG', '未配置本地数据目录');
          const dir = path.join(userDataDir, EXPORT_DIR);
          if (!fsImpl.existsSync(dir)) fsImpl.mkdirSync(dir, { recursive: true });
          const name = safeFileName(p.filename, 'api-studio-export.json');
          const target = path.join(dir, name);
          fsImpl.writeFileSync(target, String(p.content == null ? '' : p.content), 'utf8');
          return { ok: true, action: 'exportFile', path: target, name };
        }
        case 'oauthToken': return await oauthToken(p);
        case 'cancel': {
          const controller = inflight.get(String(p.requestId || ''));
          if (controller) { try { controller.abort(); } catch { /* ignore */ } }
          return { ok: true, action: 'cancel', cancelled: Boolean(controller) };
        }
        case 'wsOpen': return wsOpen(p);
        case 'wsSend': return wsSend(p);
        case 'wsClose': return wsClose(p);
        case 'wsPoll': return wsPoll(p);
        case 'wsList': return wsList();
        default: return failure(action, 'E_INVALID_ARG', '未知接口调试动作');
      }
    } catch (err) {
      return failure(action, 'E_INTERNAL', (err && err.message) || '操作失败');
    }
  }

  /** 退出前清理 WebSocket 连接。 */
  function dispose() {
    for (const entry of sockets.values()) {
      try { entry.socket.close(); } catch { /* ignore */ }
    }
    sockets.clear();
    for (const controller of inflight.values()) {
      try { controller.abort(); } catch { /* ignore */ }
    }
    inflight.clear();
  }

  return {
    run,
    dispose,
    ACTIONS,
    METHODS,
    BODY_MODES,
    normalizeUrl,
    normalizeMethod,
    interpolate,
    parseCurl,
    defaultData
  };
}

module.exports = {
  createApiStudioService,
  ACTIONS,
  METHODS,
  BODY_MODES,
  DEFAULT_TIMEOUT,
  MAX_TIMEOUT,
  MAX_RESPONSE_BYTES,
  MAX_REQUEST_BYTES,
  MAX_REDIRECTS,
  DATA_FILE,
  EXPORT_DIR,
  normalizeUrl,
  normalizeMethod,
  normalizeHeaders,
  interpolate,
  parseCurl,
  tokenizeCurl,
  mergeCookies,
  cookieHeader,
  parseSetCookie,
  buildBody,
  normalizeCollection,
  normalizeItem,
  readData,
  countRequests,
  defaultData
};
