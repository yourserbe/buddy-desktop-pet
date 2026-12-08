'use strict';

/**
 * API Studio 脚本沙箱（v4.3.0）：Pre-request Script 与 Tests。
 *
 * 设计取舍：
 *  - 使用 node:vm 提供独立的全局对象，脚本内没有 require / process / fs / 网络能力；
 *  - 暴露 Postman 风格的 pm API（变量、请求改写、响应读取、pm.test、pm.expect、console）；
 *  - 同步执行 + 超时中止；脚本长度、断言数量、日志条数都有上限；
 *  - vm 不是安全沙箱（用户可通过 constructor 链逃逸），因此只允许执行「用户自己写的本地脚本」，
 *    绝不执行导入的第三方脚本：导入集合时脚本默认不启用，需用户手动点「启用脚本」。
 */

const vm = require('node:vm');
const crypto = require('node:crypto');

/** 脚本源码上限（64 KiB）。 */
const MAX_SCRIPT_BYTES = 64 * 1024;
/** 单次执行超时（毫秒）。 */
const DEFAULT_SCRIPT_TIMEOUT = 5000;
/** 断言数量上限。 */
const MAX_TESTS = 200;
/** 日志条数上限。 */
const MAX_LOGS = 200;
/** 单条日志文本上限。 */
const MAX_LOG_TEXT = 2000;

/** 动态变量取值（Postman 兼容子集）。 */
const DYNAMIC_VARS = {
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoTimestamp: () => new Date().toISOString(),
  $randomInt: () => String(Math.floor(Math.random() * 1000)),
  $guid: () => crypto.randomUUID(),
  $randomUUID: () => crypto.randomUUID(),
  $randomBoolean: () => String(Math.random() < 0.5),
  $randomEmail: () => `user${Math.floor(Math.random() * 1e6)}@example.com`,
  $randomUserName: () => `user${Math.floor(Math.random() * 1e6)}`,
  $randomFirstName: () => ['Alex', 'Sam', 'Taylor', 'Jordan', 'Casey'][Math.floor(Math.random() * 5)],
  $randomLastName: () => ['Smith', 'Chen', 'Wang', 'Lee', 'Garcia'][Math.floor(Math.random() * 5)],
  $randomFullName: () => `${DYNAMIC_VARS.$randomFirstName()} ${DYNAMIC_VARS.$randomLastName()}`,
  $randomPhoneNumber: () => `13${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`,
  $randomPassword: () => crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, 'x'),
  $randomWord: () => ['alpha', 'bravo', 'delta', 'echo', 'kilo'][Math.floor(Math.random() * 5)],
  $randomLoremWord: () => ['lorem', 'ipsum', 'dolor', 'sit', 'amet'][Math.floor(Math.random() * 5)],
  $randomColor: () => ['red', 'green', 'blue', 'amber', 'violet'][Math.floor(Math.random() * 5)],
  $randomIP: () => Array.from({ length: 4 }, () => Math.floor(Math.random() * 255)).join('.'),
  $randomPrice: () => (Math.random() * 1000).toFixed(2),
  $randomDate: () => new Date(Date.now() - Math.floor(Math.random() * 3.15e10)).toISOString().slice(0, 10)
};

/** 判断变量名是否为动态变量。 */
function isDynamicVar(name) {
  return Object.prototype.hasOwnProperty.call(DYNAMIC_VARS, name);
}

/** 取动态变量值。 */
function dynamicValue(name) {
  return DYNAMIC_VARS[name] ? String(DYNAMIC_VARS[name]()) : undefined;
}

/** 安全字符串化（限制深度与长度，避免日志爆内存）。 */
function safeString(value, depth = 0) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return value.length > MAX_LOG_TEXT ? `${value.slice(0, MAX_LOG_TEXT)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (typeof value === 'function') return `[Function ${value.name || 'anonymous'}]`;
  if (depth >= 3) return '[Object]';
  try {
    if (Array.isArray(value)) return `[${value.slice(0, 20).map((item) => safeString(item, depth + 1)).join(', ')}${value.length > 20 ? ', …' : ''}]`;
    const keys = Object.keys(value).slice(0, 20);
    return `{${keys.map((key) => `${key}: ${safeString(value[key], depth + 1)}`).join(', ')}${Object.keys(value).length > 20 ? ', …' : ''}}`;
  } catch {
    return '[Unserializable]';
  }
}

/** 断言失败错误。 */
class AssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AssertionError';
  }
}

/** 断言链（chai 风格子集，足够覆盖常见接口测试）。 */
function createExpect(value, negated = false) {
  const fail = (message) => {
    throw new AssertionError(negated ? `期望不满足：${message}` : message);
  };
  const check = (pass, message) => {
    if (negated ? pass : !pass) fail(message);
    return api;
  };
  const api = {
    get not() { return createExpect(value, !negated); },
    get to() { return api; },
    get be() { return api; },
    get been() { return api; },
    get is() { return api; },
    get that() { return api; },
    get and() { return api; },
    get have() { return api; },
    get with() { return api; },
    get deep() { return api; },
    a: (type) => check(typeof value === String(type).toLowerCase() || (type === 'array' && Array.isArray(value)),
      `期望 ${safeString(value)} 类型为 ${safeString(type)}`),
    an: (type) => api.a(type),
    equal: (expected) => check(value === expected, `期望 ${safeString(value)} 等于 ${safeString(expected)}`),
    equals: (expected) => check(value === expected, `期望 ${safeString(value)} 等于 ${safeString(expected)}`),
    eql: (expected) => check(safeString(value) === safeString(expected) || JSON.stringify(value) === JSON.stringify(expected),
      `期望 ${safeString(value)} 深度等于 ${safeString(expected)}`),
    get true() { return check(value === true, `期望 ${safeString(value)} 为 true`); },
    get false() { return check(value === false, `期望 ${safeString(value)} 为 false`); },
    get null() { return check(value === null, `期望 ${safeString(value)} 为 null`); },
    get undefined() { return check(value === undefined, `期望 ${safeString(value)} 为 undefined`); },
    get ok() { return check(Boolean(value), `期望 ${safeString(value)} 为真值`); },
    get empty() { return check(value != null && value.length === 0, `期望 ${safeString(value)} 为空`); },
    above: (n) => check(Number(value) > Number(n), `期望 ${safeString(value)} 大于 ${safeString(n)}`),
    below: (n) => check(Number(value) < Number(n), `期望 ${safeString(value)} 小于 ${safeString(n)}`),
    least: (n) => check(Number(value) >= Number(n), `期望 ${safeString(value)} 不小于 ${safeString(n)}`),
    most: (n) => check(Number(value) <= Number(n), `期望 ${safeString(value)} 不大于 ${safeString(n)}`),
    include: (needle) => check(
      (typeof value === 'string' && value.includes(String(needle)))
        || (Array.isArray(value) && value.includes(needle))
        || (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, needle)),
      `期望 ${safeString(value)} 包含 ${safeString(needle)}`
    ),
    contain: (needle) => api.include(needle),
    match: (re) => check(re instanceof RegExp ? re.test(String(value)) : new RegExp(String(re)).test(String(value)),
      `期望 ${safeString(value)} 匹配 ${safeString(re)}`),
    property: (key, expected) => {
      const has = value != null && Object.prototype.hasOwnProperty.call(value, key);
      if (expected === undefined) return check(has, `期望对象包含属性 ${safeString(key)}`);
      return check(has && value[key] === expected, `期望属性 ${safeString(key)} 等于 ${safeString(expected)}`);
    },
    lengthOf: (n) => check(value != null && value.length === Number(n), `期望长度等于 ${safeString(n)}，实际 ${value == null ? '无' : value.length}`),
    length: (n) => api.lengthOf(n),
    within: (min, max) => check(Number(value) >= Number(min) && Number(value) <= Number(max),
      `期望 ${safeString(value)} 落在 [${safeString(min)}, ${safeString(max)}]`),
    instanceOf: (ctor) => check(value instanceof ctor, `期望 ${safeString(value)} 是 ${ctor && ctor.name} 实例`),
    oneOf: (list) => check(Array.isArray(list) && list.includes(value), `期望 ${safeString(value)} 属于 ${safeString(list)}`)
  };
  return api;
}

/** 可读写的变量作用域。 */
function createScope(store, onChange, resolveAll) {
  const data = store && typeof store === 'object' ? store : {};
  const api = {
    get: (key) => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : undefined),
    set: (key, value) => { data[String(key)] = value == null ? '' : value; if (onChange) onChange(); return api; },
    unset: (key) => { delete data[String(key)]; if (onChange) onChange(); return api; },
    has: (key) => Object.prototype.hasOwnProperty.call(data, key),
    clear: () => { for (const key of Object.keys(data)) delete data[key]; if (onChange) onChange(); return api; },
    toObject: () => ({ ...data }),
    /** {{变量}} 替换：优先本作用域，其次全局合并视图，最后动态变量。 */
    replaceIn: (text) => String(text == null ? '' : text).replace(/\{\{\s*([\w.$@-]{1,80})\s*\}\}/g, (match, key) => {
      if (Object.prototype.hasOwnProperty.call(data, key)) return String(data[key]);
      const all = typeof resolveAll === 'function' ? resolveAll() : null;
      if (all && Object.prototype.hasOwnProperty.call(all, key)) return String(all[key]);
      if (isDynamicVar(key)) return dynamicValue(key);
      return match;
    })
  };
  return api;
}

/** 请求头容器：支持 add / upsert / remove / get / has / toObject。 */
function createHeaderList(initial) {
  const list = (Array.isArray(initial) ? initial : []).map((item) => ({
    key: String(item.key == null ? '' : item.key),
    value: String(item.value == null ? '' : item.value),
    enabled: item.enabled !== false
  }));
  const api = {
    add: (item) => {
      if (typeof item === 'string') {
        const idx = item.indexOf(':');
        if (idx > 0) list.push({ key: item.slice(0, idx).trim(), value: item.slice(idx + 1).trim(), enabled: true });
        return api;
      }
      if (item && item.key) list.push({ key: String(item.key), value: String(item.value == null ? '' : item.value), enabled: item.enabled !== false });
      return api;
    },
    upsert: (item) => {
      if (!item || !item.key) return api;
      const found = list.find((h) => h.key.toLowerCase() === String(item.key).toLowerCase());
      if (found) { found.value = String(item.value == null ? '' : item.value); found.enabled = item.enabled !== false; }
      else api.add(item);
      return api;
    },
    remove: (key) => {
      const target = String(key).toLowerCase();
      for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].key.toLowerCase() === target) list.splice(i, 1);
      return api;
    },
    get: (key) => {
      const found = list.find((h) => h.key.toLowerCase() === String(key).toLowerCase());
      return found ? found.value : undefined;
    },
    has: (key) => list.some((h) => h.key.toLowerCase() === String(key).toLowerCase()),
    each: (fn) => { list.forEach((h) => fn(h)); return api; },
    toObject: () => {
      const out = {};
      for (const h of list) if (h.enabled !== false && h.key) out[h.key] = h.value;
      return out;
    },
    toList: () => list.map((h) => ({ ...h })),
    get count() { return list.length; }
  };
  return api;
}

/**
 * 运行一段脚本。
 * @param {object} payload {code, phase, timeout, context}
 *   context: { request, response, variables: {environment, collection, globals, local, data}, info }
 * @returns {object} {ok, phase, tests, logs, variables, request, error}
 */
function runScript(payload = {}) {
  const code = String(payload.code == null ? '' : payload.code);
  const phase = payload.phase === 'prerequest' ? 'prerequest' : 'test';
  const timeout = Math.min(20000, Math.max(200, Number(payload.timeout) || DEFAULT_SCRIPT_TIMEOUT));
  if (!code.trim()) {
    return { ok: true, phase, tests: [], logs: [], variables: null, request: null, error: null, skipped: true };
  }
  if (Buffer.byteLength(code, 'utf8') > MAX_SCRIPT_BYTES) {
    return { ok: false, phase, tests: [], logs: [], variables: null, request: null, error: { code: 'E_TOO_LARGE', message: `脚本超过 ${MAX_SCRIPT_BYTES} 字节上限` } };
  }

  const context = payload.context && typeof payload.context === 'object' ? payload.context : {};
  const vars = context.variables && typeof context.variables === 'object' ? context.variables : {};
  const scopes = {
    environment: createScope(vars.environment),
    collection: createScope(vars.collection),
    globals: createScope(vars.globals),
    local: createScope(vars.local),
    data: createScope(vars.data)
  };
  const merged = () => ({
    ...scopes.data.toObject(),
    ...scopes.globals.toObject(),
    ...scopes.collection.toObject(),
    ...scopes.environment.toObject(),
    ...scopes.local.toObject()
  });
  for (const scope of Object.values(scopes)) scope.replaceIn = (text) => String(text == null ? '' : text)
    .replace(/\{\{\s*([\w.$@-]{1,80})\s*\}\}/g, (match, key) => {
      const all = merged();
      if (Object.prototype.hasOwnProperty.call(all, key)) return String(all[key]);
      if (isDynamicVar(key)) return dynamicValue(key);
      return match;
    });

  const tests = [];
  const logs = [];
  const pushLog = (type, args) => {
    if (logs.length >= MAX_LOGS) return;
    logs.push({ type, text: args.map((item) => safeString(item)).join(' ').slice(0, MAX_LOG_TEXT) });
  };

  const requestIn = context.request && typeof context.request === 'object' ? context.request : {};
  const requestHeaders = createHeaderList(requestIn.headers);
  const pmRequest = {
    url: String(requestIn.url || ''),
    method: String(requestIn.method || 'GET').toUpperCase(),
    headers: requestHeaders,
    body: {
      mode: String(requestIn.bodyMode || 'none'),
      raw: String(requestIn.body || ''),
      update: (next) => {
        if (!next || typeof next !== 'object') return;
        if (next.mode != null) pmRequest.body.mode = String(next.mode);
        if (next.raw != null) pmRequest.body.raw = String(next.raw);
      }
    },
    addHeader: (item) => requestHeaders.add(item),
    removeHeader: (key) => requestHeaders.remove(key)
  };

  const responseIn = context.response && typeof context.response === 'object' ? context.response : null;
  let pmResponse = null;
  if (responseIn) {
    const resHeaders = createHeaderList(responseIn.headers);
    let cachedText = null;
    const text = () => {
      if (cachedText == null) cachedText = String(responseIn.body == null ? '' : responseIn.body);
      return cachedText;
    };
    const json = () => JSON.parse(text());
    const cookies = Array.isArray(responseIn.cookies) ? responseIn.cookies : [];
    pmResponse = {
      code: Number(responseIn.status) || 0,
      status: String(responseIn.statusText || ''),
      responseTime: Number(responseIn.duration) || 0,
      responseSize: Number(responseIn.size) || 0,
      text,
      json,
      headers: {
        get: (key) => resHeaders.get(key),
        has: (key) => resHeaders.has(key),
        toObject: () => resHeaders.toObject()
      },
      cookies: {
        get: (name) => {
          const found = cookies.find((c) => c && c.name === name);
          return found ? found.value : undefined;
        },
        has: (name) => cookies.some((c) => c && c.name === name),
        toObject: () => cookies.reduce((acc, c) => { if (c && c.name) acc[c.name] = c.value; return acc; }, {})
      },
      to: {
        have: {
          status: (expected) => {
            if (expected == null) throw new AssertionError('pm.response.to.have.status 需要状态码');
            const ok = Number(responseIn.status) === Number(expected);
            if (!ok) throw new AssertionError(`期望状态码 ${expected}，实际 ${responseIn.status}`);
            return true;
          },
          header: (key, expected) => {
            const actual = resHeaders.get(key);
            if (actual == null) throw new AssertionError(`响应缺少头 ${key}`);
            if (expected != null && actual !== expected) throw new AssertionError(`响应头 ${key} 期望 ${expected}，实际 ${actual}`);
            return true;
          },
          jsonBody: (path, value) => {
            let data;
            try { data = json(); } catch { throw new AssertionError('响应体不是合法 JSON'); }
            const parts = String(path || '').split('.').filter(Boolean);
            let cur = data;
            for (const part of parts) cur = cur == null ? undefined : cur[part];
            if (value === undefined) {
              if (cur === undefined) throw new AssertionError(`响应 JSON 缺少字段 ${path}`);
            } else if (safeString(cur) !== safeString(value)) {
              throw new AssertionError(`响应字段 ${path} 期望 ${safeString(value)}，实际 ${safeString(cur)}`);
            }
            return true;
          },
          body: (needle) => {
            if (!text().includes(String(needle))) throw new AssertionError(`响应体不包含 ${safeString(needle)}`);
            return true;
          }
        },
        be: {
          get ok() { if (!(Number(responseIn.status) >= 200 && Number(responseIn.status) < 300)) throw new AssertionError(`期望 2xx，实际 ${responseIn.status}`); return true; },
          get json() { try { json(); } catch { throw new AssertionError('响应体不是合法 JSON'); } return true; },
          get success() { if (!(Number(responseIn.status) >= 200 && Number(responseIn.status) < 400)) throw new AssertionError(`期望 2xx/3xx，实际 ${responseIn.status}`); return true; },
          get clientError() { if (!(Number(responseIn.status) >= 400 && Number(responseIn.status) < 500)) throw new AssertionError(`期望 4xx，实际 ${responseIn.status}`); return true; },
          get serverError() { if (!(Number(responseIn.status) >= 500)) throw new AssertionError(`期望 5xx，实际 ${responseIn.status}`); return true; },
          get redirect() { if (!(Number(responseIn.status) >= 300 && Number(responseIn.status) < 400)) throw new AssertionError(`期望 3xx，实际 ${responseIn.status}`); return true; }
        }
      }
    };
  }

  const pm = {
    info: {
      eventName: phase === 'prerequest' ? 'prerequest' : 'test',
      iteration: Number(context.info && context.info.iteration) || 1,
      iterationCount: Number(context.info && context.info.iterationCount) || 1,
      requestName: String((context.info && context.info.requestName) || ''),
      requestId: String((context.info && context.info.requestId) || '')
    },
    environment: scopes.environment,
    collectionVariables: scopes.collection,
    globals: scopes.globals,
    iterationData: scopes.data,
    variables: {
      get: (key) => {
        const all = merged();
        return Object.prototype.hasOwnProperty.call(all, key) ? all[key] : undefined;
      },
      set: (key, value) => { scopes.local.set(key, value); return pm.variables; },
      unset: (key) => { scopes.local.unset(key); return pm.variables; },
      has: (key) => Object.prototype.hasOwnProperty.call(merged(), key),
      toObject: () => merged(),
      replaceIn: (text) => String(text == null ? '' : text).replace(/\{\{\s*([\w.$@-]{1,80})\s*\}\}/g, (match, key) => {
        const all = merged();
        if (Object.prototype.hasOwnProperty.call(all, key)) return String(all[key]);
        if (isDynamicVar(key)) return dynamicValue(key);
        return match;
      })
    },
    request: pmRequest,
    response: pmResponse,
    expect: (value) => createExpect(value),
    test: (name, fn) => {
      if (tests.length >= MAX_TESTS) return;
      const label = String(name == null ? `断言 ${tests.length + 1}` : name);
      try {
        fn();
        tests.push({ name: label, passed: true, error: '' });
      } catch (err) {
        tests.push({ name: label, passed: false, error: String((err && err.message) || err) });
      }
    }
  };

  const sandbox = {
    pm,
    console: {
      log: (...args) => pushLog('log', args),
      info: (...args) => pushLog('info', args),
      warn: (...args) => pushLog('warn', args),
      error: (...args) => pushLog('error', args),
      debug: (...args) => pushLog('debug', args)
    },
    JSON, Math, Date, RegExp, Number, String, Boolean, Array, Object, Error, TypeError,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
    btoa: (text) => Buffer.from(String(text), 'utf8').toString('base64'),
    atob: (text) => Buffer.from(String(text), 'base64').toString('utf8')
  };
  sandbox.globalThis = sandbox;
  const vmContext = vm.createContext(sandbox);

  let error = null;
  try {
    const script = new vm.Script(String(code), { filename: `api-studio-${phase}.js` });
    script.runInContext(vmContext, { timeout });
  } catch (err) {
    error = {
      code: err && err.name === 'AssertionError' ? 'E_ASSERT' : 'E_SCRIPT',
      message: String((err && err.message) || err)
    };
  }

  const requestOut = {
    url: String(pmRequest.url || ''),
    method: String(pmRequest.method || 'GET').toUpperCase(),
    headers: requestHeaders.toList(),
    bodyMode: pmRequest.body.mode,
    body: pmRequest.body.raw
  };

  return {
    ok: !error,
    phase,
    tests,
    logs,
    error,
    request: requestOut,
    variables: {
      environment: scopes.environment.toObject(),
      collection: scopes.collection.toObject(),
      globals: scopes.globals.toObject(),
      local: scopes.local.toObject(),
      data: scopes.data.toObject()
    }
  };
}

module.exports = {
  runScript,
  createExpect,
  createHeaderList,
  createScope,
  safeString,
  isDynamicVar,
  dynamicValue,
  DYNAMIC_VARS,
  MAX_SCRIPT_BYTES,
  MAX_TESTS,
  MAX_LOGS,
  DEFAULT_SCRIPT_TIMEOUT
};
