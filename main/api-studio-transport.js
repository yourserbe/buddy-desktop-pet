'use strict';

/**
 * API Studio 传输层（v4.3.0）。
 *
 * 为什么不用 fetch：
 *  - 需要「手动重定向」才能拿到完整跳转链（Postman 的 Timeline / 3xx 展示）；
 *  - 需要 TTFB 与下载耗时分段计时；
 *  - 打包版 Electron 的 Node 版本不保证有全局 FormData / Blob，multipart 必须手工拼；
 *  - 需要二进制响应原样取回（图片 / PDF / octet-stream）。
 *
 * 安全边界：
 *  - 只放行 http/https；跨域重定向时剥离 Authorization / Cookie / Proxy-Authorization；
 *  - 响应体按 maxBytes 封顶，超限即截断并标记 truncated；
 *  - 证书校验默认开启，仅在用户显式关闭时放行（与 Postman 的 SSL 开关一致）。
 */

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');

/** 默认 User-Agent：用户未显式设置时使用。 */
const DEFAULT_UA = 'Buddy-API-Studio/4.3.0';

/** 会被剥离的逐跳头（与旧版 normalizeHeaders 一致，传输层再兜一层）。 */
const HOP_HEADERS = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'upgrade', 'keep-alive', 'proxy-connection']);

/** 跨域跳转时必须丢弃的敏感头。 */
const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization', 'www-authenticate']);

/** 触发重定向的状态码。 */
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

/** 错误码 → 用户可读说明。 */
function describeError(err) {
  const code = (err && err.code) || '';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || /timeout/i.test(String(err && err.message))) return '请求超时';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '域名无法解析，请检查地址是否正确';
  if (code === 'ECONNREFUSED') return '目标拒绝连接（端口未开放或服务未启动）';
  if (code === 'ECONNRESET') return '连接被对方重置';
  if (code === 'EPROTO' || code === 'ERR_TLS_CERT_ALTNAME_INVALID' || /certificate|self.signed|SSL|TLS/i.test(String(err && err.message))) {
    return '证书校验失败（可在请求设置里关闭 SSL 校验后重试）';
  }
  if (code === 'ERR_TOO_MANY_REDIRECTS') return '重定向次数过多';
  if (code === 'EABORTED') return '请求已取消';
  return (err && err.message) || '请求失败';
}

/** 把 headers 对象规范成小写键数组，便于按名取值。 */
function toHeaderList(headers) {
  const list = [];
  if (!headers) return list;
  if (Array.isArray(headers)) {
    for (const item of headers) {
      if (Array.isArray(item)) list.push([String(item[0]).toLowerCase(), String(item[1])]);
      else if (item && item.key) list.push([String(item.key).toLowerCase(), String(item.value == null ? '' : item.value)]);
    }
    return list;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (Array.isArray(value)) for (const v of value) list.push([String(key).toLowerCase(), String(v)]);
    else list.push([String(key).toLowerCase(), String(value == null ? '' : value)]);
  }
  return list;
}

/** 从 header 列表里取第一个值（兼容 [key, value] 对与 {key, value} 对象）。 */
function headerValue(list, name) {
  const target = String(name).toLowerCase();
  for (const item of Array.isArray(list) ? list : []) {
    if (Array.isArray(item)) {
      if (String(item[0]).toLowerCase() === target) return String(item[1]);
    } else if (item && item.key != null && String(item.key).toLowerCase() === target) {
      return String(item.value == null ? '' : item.value);
    }
  }
  return '';
}

/** 按 content-encoding 解压，失败时原样返回。 */
function decompress(buffer, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (!buffer || !buffer.length) return buffer;
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buffer);
    if (enc === 'deflate') return zlib.inflateSync(buffer);
    if (enc === 'br') return zlib.brotliDecompressSync(buffer);
  } catch {
    return buffer;
  }
  return buffer;
}

/**
 * 手工拼装 multipart/form-data（不依赖 FormData / Blob）。
 * @param {Array<object>} fields [{key, value, type:'text'|'file', filename, mime, base64}]
 * @param {string} boundary boundary 字符串
 * @returns {Buffer} 请求体
 */
function buildMultipart(fields, boundary) {
  const chunks = [];
  for (const field of fields || []) {
    if (!field || !field.key) continue;
    const name = String(field.key).replace(/["\r\n]/g, '');
    chunks.push(Buffer.from(`--${boundary}\r\n`, 'utf8'));
    if (field.type === 'file') {
      const filename = String(field.filename || 'file').replace(/["\r\n\\]/g, '_');
      const mime = String(field.mime || 'application/octet-stream');
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${name}"; filename="${filename}"\r\n`, 'utf8'));
      chunks.push(Buffer.from(`Content-Type: ${mime}\r\n\r\n`, 'utf8'));
      chunks.push(Buffer.from(String(field.base64 || ''), 'base64'));
    } else {
      chunks.push(Buffer.from(`Content-Disposition: form-data; name="${name}"\r\n\r\n`, 'utf8'));
      chunks.push(Buffer.from(String(field.value == null ? '' : field.value), 'utf8'));
    }
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks);
}

/** 生成 multipart boundary。 */
function makeBoundary() {
  return `----BuddyFormBoundary${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
}

/**
 * 发起一次底层请求（不含重定向循环）。
 * @param {string} targetUrl 完整地址
 * @param {object} options {method, headers, body, timeout, maxBytes, verifySsl, signal}
 * @returns {Promise<object>} {status, statusText, headers, body, ttfb, download, truncated}
 */
function requestOnce(targetUrl, options = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(targetUrl); } catch { reject(Object.assign(new Error('地址不合法'), { code: 'E_INVALID_URL' })); return; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      reject(Object.assign(new Error('仅支持 http/https 协议'), { code: 'E_INVALID_URL' }));
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : 5 * 1024 * 1024;
    const headers = {};
    for (const [key, value] of toHeaderList(options.headers)) {
      if (!key || HOP_HEADERS.has(key)) continue;
      headers[key] = value;
    }
    if (!Object.keys(headers).some((k) => k === 'accept-encoding')) headers['accept-encoding'] = 'gzip, deflate, br';
    if (!Object.keys(headers).some((k) => k === 'user-agent')) headers['user-agent'] = DEFAULT_UA;

    const body = options.body == null ? null : (Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), 'utf8'));
    if (body) headers['content-length'] = String(body.length);

    const reqOptions = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname || '/'}${parsed.search || ''}`,
      method: String(options.method || 'GET').toUpperCase(),
      // 不复用连接池：调试工具的请求彼此独立，避免残留 keep-alive 套接字拖住进程退出。
      agent: false,
      headers
    };
    if (isHttps && options.verifySsl === false) reqOptions.rejectUnauthorized = false;

    const started = Date.now();
    let settled = false;
    let ttfb = 0;
    let req = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => {
      try { if (req) req.destroy(); } catch { /* ignore */ }
      finish(reject, Object.assign(new Error('请求已取消'), { code: 'EABORTED' }));
    };
    const timer = setTimeout(() => {
      try { if (req) req.destroy(); } catch { /* ignore */ }
      finish(reject, Object.assign(new Error('请求超时'), { code: 'ETIMEDOUT' }));
    }, Math.max(500, Number(options.timeout) || 30000));

    const onResponse = (res) => {
      ttfb = Date.now() - started;
      const chunks = [];
      let total = 0;
      let truncated = false;
      /** 把已收集的字节收尾成结果（正常结束与超限截断共用）。 */
      const settleBody = (destroyAfter) => {
        const raw = Buffer.concat(chunks);
        const encoding = res.headers['content-encoding'];
        const body2 = decompress(raw, encoding);
        const clipped = body2.length > maxBytes ? body2.subarray(0, maxBytes) : body2;
        finish(resolve, {
          status: res.statusCode || 0,
          statusText: res.statusMessage || '',
          headers: toHeaderList(res.rawHeaders ? pairsFromRaw(res.rawHeaders) : res.headers),
          body: clipped,
          truncated: truncated || body2.length > maxBytes,
          ttfb,
          download: Date.now() - started - ttfb
        });
        if (destroyAfter) {
          try { res.destroy(); } catch { /* ignore */ }
          try { if (req) req.destroy(); } catch { /* ignore */ }
        }
      };
      res.on('data', (chunk) => {
        if (truncated) return;
        total += chunk.length;
        if (total > maxBytes) {
          truncated = true;
          // 保留到上限为止的内容，随后立刻收尾并断开，避免大文件继续占用内存。
          chunks.push(chunk.subarray(0, Math.max(0, chunk.length - (total - maxBytes))));
          res.pause();
          settleBody(true);
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => { if (!truncated) settleBody(false); });
      res.on('error', (err) => finish(reject, err));
      res.on('aborted', () => finish(reject, Object.assign(new Error('响应被中断'), { code: 'ECONNRESET' })));
    };

    try {
      req = lib.request(reqOptions, onResponse);
    } catch (err) {
      // 例如请求头含 CR/LF 等非法字符：必须清掉超时定时器，否则进程会被挂到超时。
      finish(reject, Object.assign(new Error(`请求无法发起：${(err && err.message) || err}`), { code: 'E_INVALID_HEADER' }));
      return;
    }
    req.on('error', (err) => finish(reject, err));
    if (options.signal) {
      if (options.signal.aborted) { onAbort(); return; }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      if (body) req.write(body);
      req.end();
    } catch (err) {
      finish(reject, err);
    }
  });
}

/** 把 Node 的 rawHeaders 数组转成 [key, value] 对。 */
function pairsFromRaw(rawHeaders) {
  const pairs = [];
  for (let i = 0; i < rawHeaders.length; i += 2) pairs.push([rawHeaders[i], rawHeaders[i + 1]]);
  return pairs;
}

/**
 * 带重定向链的请求。
 * @param {string} targetUrl 初始地址
 * @param {object} options {method, headers, body, timeout, maxBytes, followRedirects, maxRedirects, verifySsl, signal}
 * @returns {Promise<object>} {status, statusText, url, headers, body, redirects, ttfb, download, truncated}
 */
async function request(targetUrl, options = {}) {
  const follow = options.followRedirects !== false;
  const maxRedirects = Math.min(20, Math.max(0, Number(options.maxRedirects) || 5));
  const redirects = [];
  const setCookies = [];
  let currentUrl = targetUrl;
  let method = String(options.method || 'GET').toUpperCase();
  let body = options.body == null ? null : options.body;
  let headers = toHeaderList(options.headers);
  let totalTtfb = 0;
  let totalDownload = 0;

  const collectCookies = (headerList) => {
    for (const [key, value] of toHeaderList(headerList)) {
      if (String(key).toLowerCase() === 'set-cookie') setCookies.push(String(value));
    }
  };

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await requestOnce(currentUrl, {
      method,
      headers,
      body,
      timeout: options.timeout,
      maxBytes: options.maxBytes,
      verifySsl: options.verifySsl,
      signal: options.signal
    });
    totalTtfb += response.ttfb;
    totalDownload += response.download;
    collectCookies(response.headers);
    const location = headerValue(response.headers, 'location');
    if (!follow || !REDIRECT_CODES.has(response.status) || !location) {
      return { ...response, url: currentUrl, redirects, setCookies, ttfb: totalTtfb, download: totalDownload, method };
    }
    if (hop === maxRedirects) {
      throw Object.assign(new Error('重定向次数过多'), { code: 'ERR_TOO_MANY_REDIRECTS' });
    }
    let nextUrl;
    try { nextUrl = new URL(location, currentUrl).toString(); } catch { break; }
    if (!/^https?:$/i.test(new URL(nextUrl).protocol)) {
      throw Object.assign(new Error('重定向目标不是 http/https 协议'), { code: 'E_INVALID_URL' });
    }
    redirects.push({ status: response.status, url: currentUrl, location: nextUrl });
    const prevHost = new URL(currentUrl).host;
    const nextHost = new URL(nextUrl).host;
    // 303 一律转 GET；301/302 遇 POST 也转 GET（与浏览器一致）；307/308 保留方法与请求体。
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
      method = 'GET';
      body = null;
      headers = headers.filter(([key]) => key !== 'content-type' && key !== 'content-length');
    }
    if (prevHost !== nextHost) {
      headers = headers.filter(([key]) => !SENSITIVE_HEADERS.has(key));
    }
    currentUrl = nextUrl;
  }
  throw Object.assign(new Error('重定向次数过多'), { code: 'ERR_TOO_MANY_REDIRECTS' });
}

/**
 * fetch 适配器：把注入的 fetchImpl 包装成与 request() 相同的返回结构，
 * 仅用于兼容既有测试与未来替换传输实现。
 * @param {Function} fetchImpl fetch 实现
 * @param {string} targetUrl 地址
 * @param {object} options 选项
 * @returns {Promise<object>} 同 request()
 */
async function fetchAdapter(fetchImpl, targetUrl, options = {}) {
  const started = Date.now();
  const response = await fetchImpl(targetUrl, {
    method: options.method,
    headers: options.headersObject || undefined,
    body: options.body == null ? undefined : options.body,
    signal: options.signal,
    redirect: options.followRedirects === false ? 'manual' : 'follow'
  });
  const ttfb = Date.now() - started;
  let buffer = Buffer.alloc(0);
  if (options.method !== 'HEAD' && response && typeof response.text === 'function') {
    buffer = Buffer.from(String(await response.text()), 'utf8');
  }
  const headers = response && response.headers && typeof response.headers.entries === 'function'
    ? toHeaderList(Array.from(response.headers.entries()))
    : [];
  return {
    status: response ? response.status : 0,
    statusText: response ? (response.statusText || '') : '',
    url: (response && response.url) || targetUrl,
    headers,
    body: buffer,
    redirects: [],
    setCookies: headers.filter(([key]) => key === 'set-cookie').map(([, value]) => value),
    truncated: false,
    ttfb,
    download: Date.now() - started - ttfb,
    method: options.method
  };
}

module.exports = {
  DEFAULT_UA,
  HOP_HEADERS,
  SENSITIVE_HEADERS,
  REDIRECT_CODES,
  request,
  requestOnce,
  fetchAdapter,
  buildMultipart,
  makeBoundary,
  decompress,
  toHeaderList,
  headerValue,
  describeError
};
