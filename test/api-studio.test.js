'use strict';

/**
 * v4.3.0 API Studio 服务回归测试：依赖注入为主，不访问真实网络、不落真实文件。
 * 真实传输层（重定向 / gzip / 二进制 / multipart）见 api-studio-transport.test.js。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createApiStudioService, ACTIONS, METHODS, BODY_MODES, normalizeUrl, normalizeMethod,
  normalizeHeaders, interpolate, parseCurl, defaultData, buildBody, normalizeCollection
} = require('../main/api-studio');

function fakeResponse(options = {}) {
  const headers = options.headers || { 'content-type': 'application/json' };
  return {
    status: options.status == null ? 200 : options.status,
    statusText: options.statusText || 'OK',
    text: async () => (options.body == null ? '{"ok":true}' : options.body),
    headers: {
      entries: () => Object.entries(headers),
      get: (key) => headers[key] || headers[key.toLowerCase()] || ''
    }
  };
}

function memoryFs() {
  const files = new Map();
  const dirs = new Set();
  return {
    files,
    dirs,
    existsSync: (p) => files.has(p) || dirs.has(p),
    readFileSync: (p) => files.get(p),
    writeFileSync: (p, data) => files.set(p, data),
    renameSync: (from, to) => { files.set(to, files.get(from)); files.delete(from); },
    mkdirSync: (p) => { dirs.add(p); }
  };
}

test('动作与护栏：16 个白名单动作、http/https、方法与安全请求头', () => {
  assert.deepEqual(ACTIONS, [
    'send', 'load', 'save', 'parseCurl',
    'script', 'codegen', 'importCollection', 'exportCollection', 'exportFile',
    'oauthToken', 'cancel',
    'wsOpen', 'wsSend', 'wsClose', 'wsPoll', 'wsList'
  ]);
  assert.ok(METHODS.includes('PATCH') && !METHODS.includes('TRACE'));
  assert.deepEqual(BODY_MODES, ['none', 'json', 'text', 'xml', 'graphql', 'form', 'urlencoded', 'binary']);
  assert.equal(normalizeUrl(' https://api.example.com/v1 '), 'https://api.example.com/v1');
  assert.equal(normalizeUrl('http://localhost:8080/path'), 'http://localhost:8080/path');
  assert.equal(normalizeUrl('file:///C:/Windows/win.ini'), null, '禁止本地协议');
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl('data:text/html,x'), null);
  assert.equal(normalizeMethod('patch'), 'PATCH');
  assert.equal(normalizeMethod('DROP TABLE'), 'GET', '未知方法回落 GET');
  const headers = normalizeHeaders([
    { key: 'X-Token', value: 'abc', enabled: true },
    { key: 'Host', value: 'evil.example', enabled: true },
    { key: 'Content-Length', value: '999', enabled: true },
    { key: 'X-Off', value: 'no', enabled: false },
    { key: '', value: 'x', enabled: true },
    { key: 'X-Inject', value: 'a\r\nX-Evil: 1', enabled: true }
  ]);
  assert.deepEqual(headers, { 'X-Token': 'abc' }, '逐跳头 / 禁用头 / 空键 / CR-LF 注入必须剔除');
});

test('变量替换：{{变量}} 多层展开，缺失变量原样保留', () => {
  const vars = { base: 'https://api.example.com', token: 'abc123', id: '{{token}}' };
  assert.equal(interpolate('{{base}}/users/{{id}}', vars), 'https://api.example.com/users/abc123');
  assert.equal(interpolate('Bearer {{token}}', vars), 'Bearer abc123');
  assert.equal(interpolate('{{missing}}', vars), '{{missing}}');
  assert.equal(interpolate('{{a}}{{a}}', { a: '{{b}}', b: 'x' }), 'xx');
});

test('buildBody：各模式请求体与 Content-Type', () => {
  const json = buildBody('json', '{"a":1}', {}, 'POST');
  assert.equal(json.contentType, 'application/json; charset=utf-8');
  assert.equal(json.body.toString('utf8'), '{"a":1}');
  assert.equal(json.headers['Content-Type'], 'application/json; charset=utf-8');

  const urlencoded = buildBody('urlencoded', 'a=1&b=%E4%B8%AD', {}, 'POST');
  assert.equal(urlencoded.contentType, 'application/x-www-form-urlencoded');
  assert.equal(urlencoded.body.toString('utf8'), 'a=1&b=%E4%B8%AD');

  const graphql = buildBody('graphql', '', {}, 'POST', { graphql: { query: 'query { me }', variables: '{"id":1}' } });
  assert.equal(graphql.contentType, 'application/json; charset=utf-8');
  assert.deepEqual(JSON.parse(graphql.body.toString('utf8')), { query: 'query { me }', variables: { id: 1 } });

  const form = buildBody('form', '', {}, 'POST', {
    form: [
      { key: 'a', value: '1', enabled: true, type: 'text' },
      { key: 'file', type: 'file', filename: 'a.txt', mime: 'text/plain', base64: Buffer.from('hi').toString('base64'), enabled: true },
      { key: 'off', value: 'x', enabled: false, type: 'text' }
    ]
  });
  const formText = form.body.toString('utf8');
  assert.match(form.contentType, /^multipart\/form-data; boundary=/);
  assert.match(formText, /name="a"/);
  assert.match(formText, /filename="a\.txt"/);
  assert.ok(!formText.includes('name="off"'), '禁用的字段不应出现');

  const binary = buildBody('binary', '', {}, 'POST', { binary: { filename: 'a.bin', mime: 'image/png', base64: Buffer.from([1, 2, 3]).toString('base64') } });
  assert.equal(binary.contentType, 'image/png');
  assert.deepEqual([...binary.body], [1, 2, 3]);

  assert.equal(buildBody('json', '{"a":1}', {}, 'GET').body, null, 'GET 不带请求体');
  assert.equal(buildBody('none', 'x', {}, 'POST').body, null);
});

test('send：注入 fetch，校验方法 / 头 / Body / 状态 / 耗时 / 响应头 / 回显', async () => {
  const calls = [];
  let tick = 0;
  const svc = createApiStudioService({
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return fakeResponse({ status: 201, statusText: 'Created', body: '{"id":7}', headers: { 'x-trace': 'abc' } });
    },
    now: () => { tick += 12; return tick; }
  });
  const result = await svc.run('send', {
    method: 'post', url: '{{base}}/users',
    headers: [{ key: 'Authorization', value: 'Bearer {{token}}', enabled: true }],
    bodyMode: 'json', body: '{"name":"{{name}}"}',
    variables: { base: 'https://api.example.com', token: 't1', name: 'Buddy' }
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 201);
  assert.equal(result.statusText, 'Created');
  assert.equal(result.url, 'https://api.example.com/users');
  assert.equal(result.body, '{"id":7}');
  assert.equal(result.duration, 12);
  assert.equal(result.size, 8);
  assert.deepEqual(result.headers, [{ key: 'x-trace', value: 'abc' }]);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer t1');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(String(calls[0].options.body), '{"name":"Buddy"}');
  assert.ok(calls[0].options.signal, '必须带 AbortController 信号');
  assert.ok(result.requestEcho && result.requestEcho.headers.some((h) => h.key === 'Authorization'));
  assert.equal(typeof result.ttfb, 'number');
  assert.ok(Array.isArray(result.redirects));
});

test('send：GET 不带 Body、urlencoded / 表单模式与禁止重定向', async () => {
  const calls = [];
  const svc = createApiStudioService({
    fetchImpl: async (url, options) => { calls.push(options); return fakeResponse({ body: 'hello' }); }
  });
  await svc.run('send', { method: 'GET', url: 'https://a.example', bodyMode: 'json', body: 'ignored' });
  assert.equal(calls[0].body, undefined, 'GET 不得发送请求体');

  await svc.run('send', {
    method: 'PUT', url: 'https://a.example', bodyMode: 'text', body: 'plain text',
    followRedirects: false
  });
  assert.equal(String(calls[1].body), 'plain text');
  assert.equal(calls[1].redirect, 'manual');

  await svc.run('send', {
    method: 'POST', url: 'https://a.example', bodyMode: 'urlencoded', body: 'a=1&b=2'
  });
  assert.equal(calls[2].headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(String(calls[2].body), 'a=1&b=2');

  await svc.run('send', {
    method: 'POST', url: 'https://a.example', bodyMode: 'form',
    form: [{ key: 'a', value: '1', enabled: true, type: 'text' }, { key: 'b', value: '2', enabled: false, type: 'text' }]
  });
  const multipart = String(calls[3].body);
  assert.match(multipart, /name="a"/);
  assert.ok(!multipart.includes('name="b"'), '禁用的表单字段不应发送');
});

test('send：超时 / 取消 / 网络失败都降级为结构化错误，不向渲染层抛异常', async () => {
  const timeout = createApiStudioService({
    fetchImpl: () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); }
  });
  const result = await timeout.run('send', { url: 'https://a.example', timeout: 1000 });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'E_TIMEOUT');
  assert.match(result.error.message, /请求超时/);

  const aborted = createApiStudioService({
    fetchImpl: () => { const err = new Error('aborted'); err.name = 'AbortError'; throw err; }
  });
  const cancelled = await aborted.run('send', { url: 'https://a.example' });
  assert.equal(cancelled.error.code, 'E_ABORTED');

  const offline = createApiStudioService({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  const failed = await offline.run('send', { url: 'https://a.example' });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'E_NETWORK');
  const bad = await offline.run('send', { url: 'ftp://a.example' });
  assert.equal(bad.error.code, 'E_INVALID_ARG');
});

test('send：请求体超限直接拒绝', async () => {
  const svc = createApiStudioService({ fetchImpl: async () => fakeResponse({}) });
  const huge = 'x'.repeat(21 * 1024 * 1024);
  const result = await svc.run('send', { method: 'POST', url: 'https://a.example', bodyMode: 'text', body: huge });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'E_TOO_LARGE');
});

test('Cookie：响应 Set-Cookie 自动入库，后续请求自动带上', async () => {
  let round = 0;
  const calls = [];
  const svc = createApiStudioService({
    fetchImpl: async (url, options) => {
      round += 1;
      calls.push(options);
      return round === 1
        ? fakeResponse({ headers: { 'set-cookie': 'session=abc123; Path=/; HttpOnly; SameSite=Lax', 'x-a': '1' } })
        : fakeResponse({ body: 'second' });
    }
  });
  const first = await svc.run('send', { url: 'https://a.example/login', cookies: [] });
  assert.equal(first.ok, true);
  assert.equal(first.cookies.length, 1);
  assert.equal(first.cookies[0].name, 'session');
  assert.equal(first.cookies[0].value, 'abc123');
  assert.equal(first.cookies[0].httpOnly, true);
  assert.equal(first.cookies[0].sameSite, 'Lax');

  const second = await svc.run('send', { url: 'https://a.example/me', cookies: first.cookies });
  assert.equal(second.ok, true);
  assert.equal(calls[1].headers.Cookie, 'session=abc123');
});

test('parseCurl：解析引号 / 转义 / 方法 / 头 / 认证 / urlencoded，绝不执行命令', () => {
  const parsed = parseCurl(String.raw`curl -X PUT 'https://api.example.com/users/1' -H "Authorization: Bearer abc" -d '{"name":"Buddy"}' -u user:pass`);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.request.method, 'PUT');
  assert.equal(parsed.request.url, 'https://api.example.com/users/1');
  assert.ok(parsed.request.headers.some((h) => h.key === 'Authorization' && h.value === 'Bearer abc'));
  assert.equal(parsed.request.auth.type, 'basic', 'cURL 的 -u 落到 auth 字段，由渲染层生成请求头');
  assert.equal(parsed.request.auth.user, 'user');
  assert.equal(parsed.request.auth.pass, 'pass');
  assert.equal(parsed.request.bodyMode, 'json');

  const implicitPost = parseCurl('curl https://a.example -d "a=1"');
  assert.equal(implicitPost.request.method, 'POST');

  const urlencoded = parseCurl('curl https://a.example --data-urlencode "name=Buddy%20Pet"');
  assert.equal(urlencoded.request.bodyMode, 'urlencoded');
  assert.deepEqual(urlencoded.request.urlencoded, [{ key: 'name', value: 'Buddy Pet', enabled: true }]);

  const rejected = parseCurl('curl file:///C:/Windows/win.ini');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, 'E_INVALID_ARG');
});

test('集合迁移：旧 requests 数组升级为 items 树，urlencoded 行被保留', () => {
  const col = normalizeCollection({
    id: 'c1',
    name: '演示',
    requests: [
      { id: 'r1', name: '旧请求', method: 'get', url: 'https://a.example', bodyMode: 'urlencoded', urlencoded: [{ key: 'a', value: '1' }] },
      { id: 'f1', type: 'folder', name: '分组', items: [{ id: 'r2', name: '子请求', method: 'post', url: 'https://a.example/2' }] }
    ]
  });
  assert.equal(col.items.length, 2);
  assert.equal(col.items[0].type, 'request');
  assert.deepEqual(col.items[0].urlencoded, [{ key: 'a', value: '1' }]);
  assert.equal(col.items[1].type, 'folder');
  assert.equal(col.items[1].items[0].name, '子请求');
});

test('load / save / exportFile：本地数据只读写 userData 下受控路径，坏档回落默认', async () => {
  const fs = memoryFs();
  const svc = createApiStudioService({ userDataDir: 'C:\\fake\\userData', fsImpl: fs });
  const data = defaultData();
  data.collections.push({ id: 'c1', name: '演示', items: [] });
  data.environment.variables.token = 'abc';

  const saved = await svc.run('save', { data });
  assert.equal(saved.ok, true);
  assert.ok(fs.files.has('C:\\fake\\userData\\api-studio.json'));

  const loaded = await svc.run('load');
  assert.equal(loaded.data.collections[0].name, '演示');
  assert.equal(loaded.data.environment.variables.token, 'abc');

  fs.files.set('C:\\fake\\userData\\api-studio.json', '{broken json');
  const broken = await svc.run('load');
  assert.deepEqual(broken.data.collections, []);
  assert.deepEqual(broken.data.environment.variables, {});

  const exported = await svc.run('exportFile', { filename: '../../evil.json', content: 'x' });
  assert.equal(exported.ok, true);
  assert.equal(exported.name, '_.._evil.json', '文件名必须净化，阻止路径穿越');
  assert.ok(exported.path.startsWith('C:\\fake\\userData\\api-studio-exports'));
});

test('cancel：进行中的请求可被取消，未知 requestId 也安全返回', async () => {
  let capturedSignal = null;
  const svc = createApiStudioService({
    fetchImpl: (url, options) => new Promise((resolve, reject) => {
      capturedSignal = options.signal;
      options.signal.addEventListener('abort', () => {
        const err = new Error('aborted'); err.name = 'AbortError'; reject(err);
      });
    })
  });
  const pending = svc.run('send', { url: 'https://a.example', requestId: 'req-1' });
  const cancelled = await svc.run('cancel', { requestId: 'req-1' });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.cancelled, true);
  assert.ok(capturedSignal && capturedSignal.aborted);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'E_ABORTED');

  const missing = await svc.run('cancel', { requestId: 'nope' });
  assert.equal(missing.ok, true);
  assert.equal(missing.cancelled, false);
});

test('未知动作统一失败，渲染层可以直接消费', async () => {
  const svc = createApiStudioService();
  const result = await svc.run('__proto__', {});
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'E_INVALID_ARG');
});
