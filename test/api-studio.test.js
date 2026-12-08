'use strict';

/**
 * v4.2.0 API Studio 回归测试：全部依赖注入，不访问真实网络、不落真实文件。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createApiStudioService, ACTIONS, METHODS, normalizeUrl, normalizeMethod,
  normalizeHeaders, interpolate, parseCurl, defaultData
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
  return {
    files,
    existsSync: (p) => files.has(p),
    readFileSync: (p) => files.get(p),
    writeFileSync: (p, data) => files.set(p, data),
    renameSync: (from, to) => { files.set(to, files.get(from)); files.delete(from); }
  };
}

test('动作与护栏：仅放行 http/https、白名单方法与安全请求头', () => {
  assert.deepEqual(ACTIONS, ['send', 'load', 'save', 'parseCurl']);
  assert.ok(METHODS.includes('PATCH') && !METHODS.includes('TRACE'));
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
    { key: '', value: 'x', enabled: true }
  ]);
  assert.deepEqual(headers, { 'X-Token': 'abc' }, '逐跳头 / 禁用头 / 空键必须剔除');
});

test('变量替换：{{变量}} 多层展开，缺失变量原样保留', () => {
  const vars = { base: 'https://api.example.com', token: 'abc123', id: '{{token}}' };
  assert.equal(interpolate('{{base}}/users/{{id}}', vars), 'https://api.example.com/users/abc123');
  assert.equal(interpolate('Bearer {{token}}', vars), 'Bearer abc123');
  assert.equal(interpolate('{{missing}}', vars), '{{missing}}');
  assert.equal(interpolate('{{a}}{{a}}', { a: '{{b}}', b: 'x' }), 'xx');
});

test('send：注入 fetch，校验方法 / 头 / Body / 状态 / 耗时 / 响应头', async () => {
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
  assert.equal(calls[0].options.body, '{"name":"Buddy"}');
  assert.ok(calls[0].options.signal, '必须带 AbortController 信号');
});

test('send：GET 不带 Body、Raw/表单模式与禁止重定向', async () => {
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
  assert.equal(calls[1].body, 'plain text');
  assert.equal(calls[1].redirect, 'manual');

  await svc.run('send', {
    method: 'POST', url: 'https://a.example', bodyMode: 'form',
    body: [{ key: 'a', value: '1', enabled: true }, { key: 'b', value: '2', enabled: false }]
  });
  assert.ok(calls[2].body, 'form-data 应构造 FormData');
});

test('send：超时与失败都降级为结构化错误，不向渲染层抛异常', async () => {
  const timeout = createApiStudioService({
    fetchImpl: () => {
      const err = new Error('aborted'); err.name = 'AbortError'; throw err;
    }
  });
  const result = await timeout.run('send', { url: 'https://a.example', timeout: 1000 });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'E_TIMEOUT');
  assert.match(result.error.message, /请求超时/);

  const offline = createApiStudioService({ fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  const failed = await offline.run('send', { url: 'https://a.example' });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'E_NETWORK');
  const bad = await offline.run('send', { url: 'ftp://a.example' });
  assert.equal(bad.error.code, 'E_INVALID_ARG');
});

test('Cookie：响应 Set-Cookie 自动入库，后续请求自动带上', async () => {
  let round = 0;
  const svc = createApiStudioService({
    fetchImpl: async (url, options) => {
      round += 1;
      return round === 1
        ? fakeResponse({ headers: { 'set-cookie': 'session=abc123; Path=/; HttpOnly', 'x-a': '1' } })
        : fakeResponse({ body: 'second' });
    }
  });
  const first = await svc.run('send', { url: 'https://a.example/login', cookies: [] });
  assert.equal(first.ok, true);
  assert.equal(first.cookies.length, 1);
  assert.equal(first.cookies[0].name, 'session');
  assert.equal(first.cookies[0].value, 'abc123');

  const second = await svc.run('send', { url: 'https://a.example/me', cookies: first.cookies });
  assert.equal(second.ok, true);
});

test('parseCurl：解析引号 / 转义 / 方法 / 头 / 认证，绝不执行命令', () => {
  const parsed = parseCurl(String.raw`curl -X PUT 'https://api.example.com/users/1' -H "Authorization: Bearer abc" -d '{"name":"Buddy"}' -u user:pass`);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.request.method, 'PUT');
  assert.equal(parsed.request.url, 'https://api.example.com/users/1');
  assert.ok(parsed.request.headers.some((h) => h.key === 'Authorization' && h.value === 'Bearer abc'));
  assert.ok(parsed.request.headers.some((h) => h.key === 'Authorization' && h.value.startsWith('Basic ')));
  assert.equal(parsed.request.bodyMode, 'json');
  const implicitPost = parseCurl('curl https://a.example -d "a=1"');
  assert.equal(implicitPost.request.method, 'POST');
  const rejected = parseCurl('curl file:///C:/Windows/win.ini');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error.code, 'E_INVALID_ARG');
});

test('load / save：本地数据只读写 userData 下单个 JSON，坏档回落默认', () => {
  const fs = memoryFs();
  const svc = createApiStudioService({ userDataDir: 'C:\\fake\\userData', fsImpl: fs });
  const empty = svc.run('load');
  assert.equal(typeof empty.then, 'function');
  const data = defaultData();
  data.collections.push({ id: 'c1', name: '演示', requests: [] });
  data.environment.variables.token = 'abc';
  return svc.run('save', { data }).then((saved) => {
    assert.equal(saved.ok, true);
    assert.ok(fs.files.has('C:\\fake\\userData\\api-studio.json'));
    return svc.run('load');
  }).then((loaded) => {
    assert.equal(loaded.data.collections[0].name, '演示');
    assert.equal(loaded.data.environment.variables.token, 'abc');
    fs.files.set('C:\\fake\\userData\\api-studio.json', '{broken json');
    return svc.run('load');
  }).then((broken) => {
    assert.deepEqual(broken.data.collections, []);
    assert.deepEqual(broken.data.environment.variables, {});
  });
});

test('未知动作统一失败，渲染层可以直接消费', async () => {
  const svc = createApiStudioService();
  const result = await svc.run('__proto__', {});
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'E_INVALID_ARG');
});
