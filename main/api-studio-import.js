'use strict';

/**
 * API Studio 集合导入导出（v4.3.0）。
 *
 * 支持：
 *  - Postman Collection v2.1（导入 + 导出，保留脚本 / 认证 / 变量 / 文件夹层级）；
 *  - OpenAPI 3.x 与 Swagger 2.0（导入为集合，按 tag 分文件夹）。
 *
 * 安全：只做 JSON 解析与结构映射，不执行任何脚本、不发起任何请求。
 * 导入的脚本默认标记 scriptsDisabled，由用户在界面上手动启用后才允许运行。
 */

const crypto = require('node:crypto');

/** 新建 id。 */
function newId(prefix) {
  return `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}

/** 安全字符串。 */
function str(value, fallback = '') {
  return value == null ? fallback : String(value);
}

/** Postman 的 url 字段可能是字符串或对象。 */
function urlToString(url) {
  if (!url) return '';
  if (typeof url === 'string') return url;
  if (typeof url === 'object') {
    if (url.raw) return str(url.raw);
    const protocol = url.protocol ? `${str(url.protocol)}:` : 'https:';
    const host = Array.isArray(url.host) ? url.host.join('.') : str(url.host);
    const path = Array.isArray(url.path) ? `/${url.path.join('/')}` : str(url.path || '');
    const port = url.port ? `:${url.port}` : '';
    const query = Array.isArray(url.query)
      ? url.query.filter((q) => q && q.disabled !== true && q.key)
        .map((q) => `${encodeURIComponent(str(q.key))}=${encodeURIComponent(str(q.value))}`).join('&')
      : '';
    return `${protocol}//${host}${port}${path}${query ? `?${query}` : ''}`;
  }
  return '';
}

/** Postman header 数组 → 内部数组。 */
function mapHeaders(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((h) => h && h.key).map((h) => ({
    key: str(h.key).trim(),
    value: str(h.value),
    enabled: h.disabled !== true,
    description: str(h.description)
  }));
}

/** Postman query 参数 → 内部 params。 */
function mapQuery(url) {
  if (!url || typeof url !== 'object' || !Array.isArray(url.query)) return [];
  return url.query.filter((q) => q && q.key).map((q) => ({
    key: str(q.key),
    value: str(q.value),
    enabled: q.disabled !== true,
    description: str(q.description)
  }));
}

/** Postman path 变量 → 内部 pathVars。 */
function mapPathVars(url) {
  if (!url || typeof url !== 'object' || !Array.isArray(url.variable)) return {};
  const out = {};
  for (const item of url.variable) {
    if (item && item.key) out[str(item.key)] = str(item.value);
  }
  return out;
}

/** Postman auth → 内部 auth。 */
function mapAuth(auth) {
  const base = { type: 'none', bearer: '', user: '', pass: '', keyName: 'X-API-Key', keyValue: '', keyIn: 'header' };
  if (!auth || typeof auth !== 'object') return base;
  const pick = (list, key) => {
    if (!Array.isArray(list)) return '';
    const found = list.find((item) => item && str(item.key).toLowerCase() === key);
    return found ? str(found.value) : '';
  };
  const type = str(auth.type).toLowerCase();
  if (type === 'bearer') return { ...base, type: 'bearer', bearer: pick(auth.bearer, 'token') };
  if (type === 'basic') return { ...base, type: 'basic', user: pick(auth.basic, 'username'), pass: pick(auth.basic, 'password') };
  if (type === 'apikey') {
    return {
      ...base,
      type: 'apikey',
      keyName: pick(auth.apikey, 'key') || 'X-API-Key',
      keyValue: pick(auth.apikey, 'value'),
      keyIn: pick(auth.apikey, 'in') === 'query' ? 'query' : 'header'
    };
  }
  if (type === 'oauth2') {
    return {
      ...base,
      type: 'oauth2',
      oauth: {
        grantType: pick(auth.oauth2, 'grant_type') || 'client_credentials',
        accessTokenUrl: pick(auth.oauth2, 'accessTokenUrl'),
        clientId: pick(auth.oauth2, 'clientId'),
        clientSecret: pick(auth.oauth2, 'clientSecret'),
        scope: pick(auth.oauth2, 'scope'),
        username: pick(auth.oauth2, 'username'),
        password: pick(auth.oauth2, 'password')
      }
    };
  }
  return base;
}

/** Postman event → 脚本字符串。 */
function mapEvents(events) {
  const out = { prerequest: '', tests: '' };
  if (!Array.isArray(events)) return out;
  for (const event of events) {
    if (!event || !event.script) continue;
    const exec = event.script.exec;
    const code = Array.isArray(exec) ? exec.join('\n') : str(exec);
    if (str(event.listen) === 'prerequest') out.prerequest = code;
    else if (str(event.listen) === 'test') out.tests = code;
  }
  return out;
}

/** Postman body → 内部 body 字段。 */
function mapBody(body) {
  const result = { bodyMode: 'none', body: '', form: [], urlencoded: [], graphql: { query: '', variables: '' }, binary: null };
  if (!body || typeof body !== 'object') return result;
  const mode = str(body.mode).toLowerCase();
  if (mode === 'raw') {
    const language = body.options && body.options.raw ? str(body.options.raw.language).toLowerCase() : '';
    result.bodyMode = language === 'json' ? 'json' : (language === 'xml' ? 'xml' : 'text');
    result.body = str(body.raw);
    return result;
  }
  if (mode === 'urlencoded') {
    result.bodyMode = 'urlencoded';
    result.urlencoded = (Array.isArray(body.urlencoded) ? body.urlencoded : [])
      .filter((item) => item && item.key)
      .map((item) => ({
        key: str(item.key),
        value: str(item.value),
        enabled: item.disabled !== true,
        description: str(item.description)
      }));
    result.body = result.urlencoded
      .filter((row) => row.enabled)
      .map((row) => `${encodeURIComponent(row.key)}=${encodeURIComponent(row.value)}`)
      .join('&');
    return result;
  }
  if (mode === 'formdata') {
    result.bodyMode = 'form';
    result.form = (Array.isArray(body.formdata) ? body.formdata : [])
      .filter((item) => item && item.key)
      .map((item) => ({
        key: str(item.key),
        value: item.type === 'file' ? '' : str(item.value),
        enabled: item.disabled !== true,
        type: item.type === 'file' ? 'file' : 'text',
        filename: item.type === 'file' ? str(Array.isArray(item.src) ? item.src[0] : item.src, 'file') : '',
        mime: str(item.contentType, 'application/octet-stream'),
        base64: ''
      }));
    return result;
  }
  if (mode === 'graphql') {
    result.bodyMode = 'graphql';
    const gql = body.graphql && typeof body.graphql === 'object' ? body.graphql : {};
    result.graphql = { query: str(gql.query), variables: str(gql.variables) };
    return result;
  }
  if (mode === 'file') {
    result.bodyMode = 'binary';
    const file = body.file && typeof body.file === 'object' ? body.file : {};
    result.binary = { filename: str(file.src, 'file.bin'), mime: 'application/octet-stream', base64: '' };
    return result;
  }
  return result;
}

/** Postman request → 内部请求。 */
function mapRequest(item) {
  const req = item && item.request ? item.request : {};
  const url = req.url;
  const body = mapBody(req.body);
  const events = mapEvents(item && item.event);
  return {
    id: newId('req'),
    type: 'request',
    name: str(item && item.name, `${str(req.method, 'GET')} 请求`),
    description: str(req.description),
    method: str(req.method, 'GET').toUpperCase(),
    url: urlToString(url),
    params: mapQuery(url),
    pathVars: mapPathVars(url),
    headers: mapHeaders(req.header),
    bodyMode: body.bodyMode,
    body: body.body,
    form: body.form,
    urlencoded: body.urlencoded,
    graphql: body.graphql,
    binary: body.binary,
    auth: mapAuth(req.auth),
    prerequest: events.prerequest,
    tests: events.tests,
    scriptsDisabled: Boolean(events.prerequest || events.tests),
    settings: {},
    examples: []
  };
}

/** Postman item 列表 → 内部 items（支持文件夹嵌套）。 */
function mapItems(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.item)) {
      out.push({
        id: newId('folder'),
        type: 'folder',
        name: str(item.name, '未命名文件夹'),
        description: str(item.description),
        items: mapItems(item.item)
      });
      continue;
    }
    if (item.request) out.push(mapRequest(item));
  }
  return out;
}

/** Postman 变量数组 → 对象。 */
function mapVariables(list) {
  const out = {};
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (item && item.key) out[str(item.key)] = str(item.value);
  }
  return out;
}

/**
 * 导入 Postman Collection（v2.0 / v2.1）。
 * @param {object} json 集合对象
 * @returns {object} {ok, collections} 或 {ok:false, error}
 */
function importPostman(json) {
  if (!json || typeof json !== 'object') {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: '不是合法的 Postman 集合 JSON' } };
  }
  const info = json.info && typeof json.info === 'object' ? json.info : {};
  const name = str(info.name, '导入的集合');
  const collection = {
    id: newId('col'),
    name,
    description: str(info.description),
    variables: mapVariables(json.variable),
    auth: mapAuth(json.auth),
    items: mapItems(json.item)
  };
  if (!collection.items.length) {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: '集合里没有可导入的请求' } };
  }
  return { ok: true, collections: [collection] };
}

/** 内部请求 → Postman request。 */
function toPostmanRequest(request) {
  const headers = (Array.isArray(request.headers) ? request.headers : [])
    .filter((h) => h && h.key)
    .map((h) => ({ key: str(h.key), value: str(h.value), disabled: h.enabled === false, description: str(h.description) }));
  const query = (Array.isArray(request.params) ? request.params : [])
    .filter((p) => p && p.key)
    .map((p) => ({ key: str(p.key), value: str(p.value), disabled: p.enabled === false }));
  const variable = Object.entries(request.pathVars || {}).map(([key, value]) => ({ key, value: str(value) }));
  const url = { raw: str(request.url) };
  if (query.length) url.query = query;
  if (variable.length) url.variable = variable;

  const out = { method: str(request.method, 'GET').toUpperCase(), header: headers, url };
  const mode = str(request.bodyMode, 'none');
  if (mode === 'json' || mode === 'text' || mode === 'xml') {
    out.body = { mode: 'raw', raw: str(request.body), options: { raw: { language: mode === 'json' ? 'json' : (mode === 'xml' ? 'xml' : 'text') } } };
  } else if (mode === 'urlencoded') {
    const rows = Array.isArray(request.urlencoded) && request.urlencoded.length
      ? request.urlencoded.filter((r) => r && r.key)
      : str(request.body).split('&').filter(Boolean).map((pair) => {
        const idx = pair.indexOf('=');
        const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
        return { key: decode(idx > 0 ? pair.slice(0, idx) : pair), value: decode(idx > 0 ? pair.slice(idx + 1) : ''), enabled: true };
      });
    out.body = {
      mode: 'urlencoded',
      urlencoded: rows.map((r) => ({
        key: str(r.key),
        value: str(r.value),
        disabled: r.enabled === false,
        description: str(r.description)
      }))
    };
  } else if (mode === 'form') {
    out.body = {
      mode: 'formdata',
      formdata: (Array.isArray(request.form) ? request.form : []).filter((f) => f && f.key).map((f) => ({
        key: str(f.key),
        value: f.type === 'file' ? undefined : str(f.value),
        type: f.type === 'file' ? 'file' : 'text',
        src: f.type === 'file' ? str(f.filename) : undefined,
        disabled: f.enabled === false
      }))
    };
  } else if (mode === 'graphql') {
    const gql = request.graphql || {};
    out.body = { mode: 'graphql', graphql: { query: str(gql.query), variables: str(gql.variables) } };
  } else if (mode === 'binary') {
    out.body = { mode: 'file', file: { src: str(request.binary && request.binary.filename, 'file.bin') } };
  }

  const auth = request.auth || {};
  if (auth.type === 'bearer') out.auth = { type: 'bearer', bearer: [{ key: 'token', value: str(auth.bearer) }] };
  else if (auth.type === 'basic') out.auth = { type: 'basic', basic: [{ key: 'username', value: str(auth.user) }, { key: 'password', value: str(auth.pass) }] };
  else if (auth.type === 'apikey') {
    out.auth = { type: 'apikey', apikey: [{ key: 'key', value: str(auth.keyName) }, { key: 'value', value: str(auth.keyValue) }, { key: 'in', value: str(auth.keyIn, 'header') }] };
  } else if (auth.type === 'oauth2') {
    const oauth = auth.oauth || {};
    out.auth = {
      type: 'oauth2',
      oauth2: Object.entries(oauth).map(([key, value]) => ({ key, value: str(value) }))
    };
  }
  return out;
}

/** 内部 items → Postman item 列表。 */
function toPostmanItems(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    if (!item) return null;
    if (item.type === 'folder') {
      return { name: str(item.name, '文件夹'), description: str(item.description), item: toPostmanItems(item.items) };
    }
    const events = [];
    if (str(item.prerequest)) events.push({ listen: 'prerequest', script: { type: 'text/javascript', exec: str(item.prerequest).split('\n') } });
    if (str(item.tests)) events.push({ listen: 'test', script: { type: 'text/javascript', exec: str(item.tests).split('\n') } });
    const out = { name: str(item.name, '请求'), request: toPostmanRequest(item) };
    if (events.length) out.event = events;
    if (str(item.description)) out.request.description = str(item.description);
    return out;
  }).filter(Boolean);
}

/**
 * 导出为 Postman Collection v2.1。
 * @param {object} collection 内部集合
 * @returns {object} {ok, text, name}
 */
function exportPostman(collection) {
  if (!collection || typeof collection !== 'object') {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: '缺少集合' } };
  }
  const doc = {
    info: {
      name: str(collection.name, '未命名集合'),
      description: str(collection.description),
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
    },
    item: toPostmanItems(collection.items)
  };
  if (collection.variables && Object.keys(collection.variables).length) {
    doc.variable = Object.entries(collection.variables).map(([key, value]) => ({ key, value: str(value) }));
  }
  const auth = collection.auth || {};
  if (auth.type && auth.type !== 'none') {
    const mapped = toPostmanRequest({ ...collection, headers: [], params: [], bodyMode: 'none', auth });
    if (mapped.auth) doc.auth = mapped.auth;
  }
  return { ok: true, name: doc.info.name, text: JSON.stringify(doc, null, 2) };
}

/** OpenAPI / Swagger 的参数 → 内部 params / headers / pathVars。 */
function mapOpenApiParameters(parameters, bucket) {
  for (const param of Array.isArray(parameters) ? parameters : []) {
    if (!param || !param.name) continue;
    const location = str(param.in).toLowerCase();
    const value = str(param.example != null ? param.example : (param.default != null ? param.default : (param.schema && param.schema.default)));
    if (location === 'query') {
      bucket.params.push({ key: str(param.name), value, enabled: !param.deprecated, description: str(param.description) });
    } else if (location === 'header') {
      bucket.headers.push({ key: str(param.name), value, enabled: true, description: str(param.description) });
    } else if (location === 'path') {
      bucket.pathVars[str(param.name)] = value;
    }
  }
}

/** OpenAPI requestBody / Swagger body → 内部 body。 */
function mapOpenApiBody(operation) {
  const result = { bodyMode: 'none', body: '', form: [], urlencoded: [], graphql: { query: '', variables: '' } };
  // OpenAPI 3
  const content = operation.requestBody && operation.requestBody.content;
  if (content && typeof content === 'object') {
    const types = Object.keys(content);
    const pickJson = types.find((t) => t.includes('json'));
    const pickForm = types.find((t) => t.includes('x-www-form-urlencoded'));
    const pickMultipart = types.find((t) => t.includes('multipart'));
    if (pickJson) {
      const example = content[pickJson].example
        || (content[pickJson].examples && Object.values(content[pickJson].examples)[0] && Object.values(content[pickJson].examples)[0].value);
      result.bodyMode = 'json';
      result.body = example != null ? JSON.stringify(example, null, 2) : '{}';
      return result;
    }
    if (pickForm) {
      result.bodyMode = 'urlencoded';
      const schema = content[pickForm].schema || {};
      result.urlencoded = Object.entries(schema.properties || {}).map(([key, prop]) => ({
        key,
        value: '',
        enabled: true,
        description: str(prop && prop.description)
      }));
      result.body = result.urlencoded.map((row) => `${encodeURIComponent(row.key)}=`).join('&');
      return result;
    }
    if (pickMultipart) {
      result.bodyMode = 'form';
      const schema = content[pickMultipart].schema || {};
      result.form = Object.entries(schema.properties || {}).map(([key, prop]) => ({
        key,
        value: '',
        enabled: true,
        type: prop && prop.format === 'binary' ? 'file' : 'text',
        filename: prop && prop.format === 'binary' ? 'file' : '',
        mime: 'application/octet-stream',
        base64: ''
      }));
      return result;
    }
  }
  // Swagger 2
  const bodyParam = (Array.isArray(operation.parameters) ? operation.parameters : []).find((p) => p && p.in === 'body');
  if (bodyParam) {
    result.bodyMode = 'json';
    result.body = bodyParam.example != null ? JSON.stringify(bodyParam.example, null, 2) : '{}';
  }
  return result;
}

/** OpenAPI security → 内部 auth。 */
function mapOpenApiSecurity(operation, spec) {
  const base = { type: 'none', bearer: '', user: '', pass: '', keyName: 'X-API-Key', keyValue: '', keyIn: 'header' };
  const requirements = Array.isArray(operation.security) ? operation.security : (Array.isArray(spec.security) ? spec.security : []);
  const schemes = (spec.components && spec.components.securitySchemes) || spec.securityDefinitions || {};
  for (const requirement of requirements) {
    for (const name of Object.keys(requirement || {})) {
      const scheme = schemes[name];
      if (!scheme) continue;
      const type = str(scheme.type).toLowerCase();
      if (type === 'http' && str(scheme.scheme).toLowerCase() === 'bearer') return { ...base, type: 'bearer', bearer: '{{token}}' };
      if (type === 'http' && str(scheme.scheme).toLowerCase() === 'basic') return { ...base, type: 'basic', user: '{{user}}', pass: '{{pass}}' };
      if (type === 'apikey') return { ...base, type: 'apikey', keyName: str(scheme.name, 'X-API-Key'), keyIn: str(scheme.in) === 'query' ? 'query' : 'header' };
      if (type === 'oauth2') return { ...base, type: 'bearer', bearer: '{{accessToken}}' };
    }
  }
  return base;
}

/**
 * 导入 OpenAPI 3.x / Swagger 2.0。
 * @param {object} spec 规范对象
 * @returns {object} {ok, collections}
 */
function importOpenApi(spec) {
  if (!spec || typeof spec !== 'object') {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: '不是合法的 OpenAPI / Swagger 文档' } };
  }
  const isV3 = Boolean(spec.openapi);
  const isV2 = str(spec.swagger).startsWith('2');
  if (!isV3 && !isV2) {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: '仅支持 OpenAPI 3.x 与 Swagger 2.0' } };
  }
  const info = spec.info && typeof spec.info === 'object' ? spec.info : {};
  let baseUrl = '';
  if (isV3) {
    const server = Array.isArray(spec.servers) && spec.servers[0] ? spec.servers[0] : null;
    baseUrl = server ? str(server.url).replace(/\/$/, '') : '';
  } else {
    const scheme = Array.isArray(spec.schemes) && spec.schemes[0] ? str(spec.schemes[0]) : 'https';
    const host = str(spec.host);
    baseUrl = host ? `${scheme}://${host}${str(spec.basePath).replace(/\/$/, '')}` : '';
  }

  const folders = new Map();
  const ensureFolder = (tag) => {
    const key = str(tag, '默认分组');
    if (!folders.has(key)) folders.set(key, { id: newId('folder'), type: 'folder', name: key, description: '', items: [] });
    return folders.get(key);
  };

  const paths = spec.paths && typeof spec.paths === 'object' ? spec.paths : {};
  let count = 0;
  for (const [pathTemplate, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    for (const method of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
      const operation = pathItem[method];
      if (!operation || typeof operation !== 'object') continue;
      const bucket = { params: [], headers: [], pathVars: {} };
      mapOpenApiParameters([...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []), ...(Array.isArray(operation.parameters) ? operation.parameters : [])], bucket);
      const queryParams = bucket.params;
      const pathVars = bucket.pathVars;
      const headers = bucket.headers;
      const body = mapOpenApiBody(operation);
      const url = `${baseUrl}${pathTemplate}`;
      const request = {
        id: newId('req'),
        type: 'request',
        name: str(operation.summary, `${method.toUpperCase()} ${pathTemplate}`),
        description: str(operation.description),
        method: method.toUpperCase(),
        url,
        params: queryParams,
        pathVars,
        headers,
        bodyMode: body.bodyMode,
        body: body.body,
        form: body.form,
        urlencoded: body.urlencoded,
        graphql: body.graphql,
        binary: null,
        auth: mapOpenApiSecurity(operation, spec),
        prerequest: '',
        tests: '',
        scriptsDisabled: false,
        settings: {},
        examples: []
      };
      const tag = Array.isArray(operation.tags) && operation.tags[0] ? operation.tags[0] : '默认分组';
      ensureFolder(tag).items.push(request);
      count += 1;
    }
  }
  if (!count) {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: '文档里没有可导入的接口' } };
  }
  return {
    ok: true,
    collections: [{
      id: newId('col'),
      name: str(info.title, 'OpenAPI 导入'),
      description: str(info.description),
      variables: { baseUrl },
      auth: { type: 'none' },
      items: Array.from(folders.values())
    }]
  };
}

/**
 * 自动识别并导入。
 * @param {string|object} input JSON 文本或对象
 * @returns {object} {ok, format, collections}
 */
function importAny(input) {
  let json = input;
  if (typeof input === 'string') {
    try { json = JSON.parse(input); } catch {
      return { ok: false, error: { code: 'E_INVALID_ARG', message: '内容不是合法 JSON' } };
    }
  }
  if (!json || typeof json !== 'object') {
    return { ok: false, error: { code: 'E_INVALID_ARG', message: '内容不是合法 JSON 对象' } };
  }
  if (Array.isArray(json.item) || (json.info && json.info.schema)) {
    const result = importPostman(json);
    return result.ok ? { ...result, format: 'postman' } : result;
  }
  if (json.openapi || json.swagger) {
    const result = importOpenApi(json);
    return result.ok ? { ...result, format: 'openapi' } : result;
  }
  if (Array.isArray(json.collections)) {
    return { ok: true, format: 'workspace', collections: json.collections };
  }
  return { ok: false, error: { code: 'E_INVALID_ARG', message: '无法识别的格式（支持 Postman 集合、OpenAPI / Swagger、工作区备份）' } };
}

module.exports = {
  importAny,
  importPostman,
  importOpenApi,
  exportPostman,
  mapRequest,
  mapAuth,
  urlToString,
  newId
};
