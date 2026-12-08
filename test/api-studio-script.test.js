'use strict';

/**
 * v4.3.0 API Studio 脚本沙箱回归测试：Pre-request Script 与 Tests。
 * 重点：pm API 行为、变量作用域与回写、断言链、沙箱边界（无 require / process / fs / 网络）、超时与上限。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  runScript, createExpect, createHeaderList, createScope, safeString,
  isDynamicVar, dynamicValue, DYNAMIC_VARS, MAX_SCRIPT_BYTES, MAX_TESTS
} = require('../main/api-studio-script');

const baseContext = (extra) => Object.assign({
  request: {
    url: 'https://api.example.com/users',
    method: 'POST',
    headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
    bodyMode: 'json',
    body: '{"name":"Buddy"}'
  },
  response: null,
  variables: {
    environment: { token: 'env-token', base: 'https://api.example.com' },
    collection: { colVar: 'c1' },
    globals: { g: 'g1', base: 'https://global.example.com' },
    local: {},
    data: { row: '1' }
  },
  info: { requestName: '创建用户', requestId: 'tab-1', iteration: 2, iterationCount: 5 }
}, extra || {});

const responseContext = () => baseContext({
  response: {
    status: 200,
    statusText: 'OK',
    duration: 120,
    size: 42,
    headers: [{ key: 'content-type', value: 'application/json' }, { key: 'x-trace', value: 'abc' }],
    body: '{"id":7,"name":"Buddy","tags":["a","b"],"nested":{"ok":true}}',
    cookies: [{ name: 'session', value: 's1' }]
  }
});

test('空脚本直接跳过，不产生断言与日志', () => {
  const result = runScript({ code: '   ', phase: 'test' });
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.deepEqual(result.tests, []);
  assert.deepEqual(result.logs, []);
});

test('Pre-request：改写请求头 / 请求体 / 方法 / 地址，并回写环境变量', () => {
  const result = runScript({
    phase: 'prerequest',
    code: `
      pm.environment.set('nonce', pm.variables.replaceIn('{{$guid}}'));
      pm.request.headers.upsert({ key: 'X-Trace-Id', value: 't-1' });
      pm.request.headers.remove('Content-Type');
      pm.request.body.raw = JSON.stringify({ ts: 1 });
      pm.request.method = 'PUT';
      pm.request.url = pm.environment.get('base') + '/users/7';
      console.log('准备完成', 1, true);
    `,
    context: baseContext()
  });
  assert.equal(result.ok, true);
  assert.equal(result.request.method, 'PUT');
  assert.equal(result.request.url, 'https://api.example.com/users/7');
  assert.equal(result.request.body, '{"ts":1}');
  assert.ok(result.request.headers.some((h) => h.key === 'X-Trace-Id' && h.value === 't-1'));
  assert.ok(!result.request.headers.some((h) => h.key === 'Content-Type'), 'remove 之后不应再有该头');
  assert.match(result.variables.environment.nonce, /^[0-9a-f-]{36}$/);
  assert.equal(result.logs.length, 1);
  assert.equal(result.logs[0].type, 'log');
  assert.equal(result.logs[0].text, '准备完成 1 true');
});

test('变量作用域：环境 > 集合 > 全局 > data，local 只在本次生效', () => {
  const result = runScript({
    phase: 'prerequest',
    code: `
      pm.variables.set('onlyLocal', 'L');
      const all = pm.variables.toObject();
      console.log(all.base, all.token, all.colVar, all.g, all.row, all.onlyLocal);
      console.log(pm.variables.has('nope'), pm.variables.get('nope'));
      pm.collectionVariables.set('fromScript', 'yes');
      pm.globals.set('g2', 'g2v');
      pm.iterationData.set('row2', '2');
    `,
    context: baseContext()
  });
  assert.equal(result.ok, true);
  assert.equal(result.logs[0].text, 'https://api.example.com env-token c1 g1 1 L');
  assert.equal(result.logs[1].text, 'false undefined');
  assert.equal(result.variables.collection.fromScript, 'yes');
  assert.equal(result.variables.globals.g2, 'g2v');
  assert.equal(result.variables.data.row2, '2');
  assert.equal(result.variables.local.onlyLocal, 'L');
});

test('作用域 replaceIn：优先本作用域，其次合并视图，最后动态变量', () => {
  const result = runScript({
    phase: 'prerequest',
    code: `
      console.log(pm.environment.replaceIn('{{token}}/{{colVar}}/{{$timestamp}}'));
      console.log(pm.environment.replaceIn('{{missing}}'));
    `,
    context: baseContext()
  });
  assert.equal(result.ok, true);
  assert.match(result.logs[0].text, /^env-token\/c1\/\d{10}$/);
  assert.equal(result.logs[1].text, '{{missing}}');
});

test('Tests：pm.test 断言通过与失败都被记录，脚本本身不抛异常', () => {
  const result = runScript({
    phase: 'test',
    code: `
      pm.test('状态码 200', () => { pm.response.to.have.status(200); });
      pm.test('响应是 JSON', () => { pm.response.to.be.json; });
      pm.test('包含 id', () => { pm.expect(pm.response.json()).to.have.property('id', 7); });
      pm.test('响应时间', () => { pm.expect(pm.response.responseTime).to.be.below(800); });
      pm.test('故意失败', () => { pm.response.to.have.status(404); });
      pm.test('响应头', () => { pm.response.to.have.header('x-trace', 'abc'); });
      pm.test('JSON 路径', () => { pm.response.to.have.jsonBody('nested.ok', true); });
      pm.test('响应体包含', () => { pm.response.to.have.body('Buddy'); });
      pm.test('Cookie', () => { pm.expect(pm.response.cookies.get('session')).to.equal('s1'); });
    `,
    context: responseContext()
  });
  assert.equal(result.ok, true);
  assert.equal(result.tests.length, 9);
  const failed = result.tests.filter((t) => !t.passed);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].name, '故意失败');
  assert.match(failed[0].error, /期望状态码 404/);
});

test('pm.expect 断言链：类型 / 相等 / 深度 / 包含 / 长度 / 区间 / 取反', () => {
  const expect = createExpect;
  assert.doesNotThrow(() => expect('abc').to.be.a('string'));
  assert.doesNotThrow(() => expect([1, 2, 3]).to.be.an('array'));
  assert.doesNotThrow(() => expect(7).to.equal(7));
  assert.doesNotThrow(() => expect({ a: 1 }).to.eql({ a: 1 }));
  assert.doesNotThrow(() => expect('hello').to.include('ell'));
  assert.doesNotThrow(() => expect([1, 2]).to.have.length(2));
  assert.doesNotThrow(() => expect([1, 2]).to.have.lengthOf(2));
  assert.doesNotThrow(() => expect(5).to.be.above(1).and.below(10));
  assert.doesNotThrow(() => expect(5).to.be.within(1, 10));
  assert.doesNotThrow(() => expect(true).to.be.true);
  assert.doesNotThrow(() => expect(null).to.be.null);
  assert.doesNotThrow(() => expect(undefined).to.be.undefined);
  assert.doesNotThrow(() => expect('').to.be.empty);
  assert.doesNotThrow(() => expect('abc').to.match(/^a/));
  assert.doesNotThrow(() => expect(1).to.not.equal(2));
  assert.doesNotThrow(() => expect(1).to.be.oneOf([1, 2]));
  assert.throws(() => expect(1).to.equal(2), /期望 1 等于 2/);
  assert.throws(() => expect('a').to.be.a('number'), /类型为/);
  assert.throws(() => expect(1).to.not.equal(1), /期望不满足/);
});

test('沙箱边界：没有 require / process / fs / 网络，定时器与死循环被拦截', () => {
  const probe = runScript({
    phase: 'test',
    code: `
      const names = ['require', 'process', 'fs', 'globalThis.process', 'XMLHttpRequest', 'WebSocket', 'fetch', 'setTimeout', 'Buffer'];
      for (const n of names) console.log(n, typeof (n.includes('.') ? eval(n) : globalThis[n]));
    `,
    context: responseContext()
  });
  assert.equal(probe.ok, true);
  const text = probe.logs.map((l) => l.text).join('\n');
  assert.match(text, /require undefined/);
  assert.match(text, /process undefined/);
  assert.match(text, /fs undefined/);
  assert.match(text, /XMLHttpRequest undefined/);
  assert.match(text, /WebSocket undefined/);
  assert.match(text, /fetch undefined/);
  assert.match(text, /setTimeout undefined/);
  assert.match(text, /Buffer undefined/);

  const loop = runScript({ phase: 'test', code: 'while (true) {}', timeout: 300, context: responseContext() });
  assert.equal(loop.ok, false);
  assert.equal(loop.error.code, 'E_SCRIPT');
  assert.match(loop.error.message, /timed out|超时/i);
});

test('脚本里的语法错误与运行错误都变成结构化错误', () => {
  const syntax = runScript({ phase: 'test', code: 'const = ;', context: responseContext() });
  assert.equal(syntax.ok, false);
  assert.equal(syntax.error.code, 'E_SCRIPT');

  const runtime = runScript({ phase: 'test', code: 'throw new Error("boom");', context: responseContext() });
  assert.equal(runtime.ok, false);
  assert.match(runtime.error.message, /boom/);
});

test('上限：脚本体积、断言数量、日志条数都有封顶', () => {
  const huge = runScript({ phase: 'test', code: `// ${'x'.repeat(MAX_SCRIPT_BYTES + 10)}`, context: responseContext() });
  assert.equal(huge.ok, false);
  assert.equal(huge.error.code, 'E_TOO_LARGE');

  const many = runScript({
    phase: 'test',
    code: Array.from({ length: MAX_TESTS + 20 }, (_, i) => `pm.test('t${i}', () => { pm.expect(1).to.equal(1); });`).join('\n'),
    context: responseContext()
  });
  assert.equal(many.ok, true);
  assert.equal(many.tests.length, MAX_TESTS);

  const logs = runScript({
    phase: 'test',
    code: 'for (let i = 0; i < 400; i += 1) console.log("line", i);',
    context: responseContext()
  });
  assert.equal(logs.logs.length, 200);
});

test('pm.info 与响应只读视图', () => {
  const result = runScript({
    phase: 'test',
    code: `
      console.log(pm.info.eventName, pm.info.requestName, pm.info.iteration, pm.info.iterationCount);
      console.log(pm.response.code, pm.response.status, pm.response.responseSize);
      console.log(pm.response.headers.get('content-type'), pm.response.headers.has('nope'));
      console.log(pm.response.cookies.has('session'), JSON.stringify(pm.response.cookies.toObject()));
      console.log(pm.response.text().slice(0, 10));
    `,
    context: responseContext()
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.logs.map((l) => l.text), [
    'test 创建用户 2 5',
    '200 OK 42',
    'application/json false',
    'true {"session":"s1"}',
    '{"id":7,"n'
  ]);
});

test('工具函数：headerList / scope / safeString / 动态变量', () => {
  const headers = createHeaderList([{ key: 'A', value: '1' }]);
  headers.add('B: 2');
  headers.upsert({ key: 'a', value: '11' });
  assert.equal(headers.count, 2);
  assert.equal(headers.get('A'), '11');
  assert.deepEqual(headers.toObject(), { A: '11', B: '2' });
  headers.remove('b');
  assert.equal(headers.count, 1);

  const store = { x: '1' };
  let changed = 0;
  const scope = createScope(store, () => { changed += 1; });
  scope.set('y', 2);
  assert.equal(scope.get('y'), 2);
  assert.equal(scope.has('z'), false);
  scope.unset('x');
  assert.deepEqual(scope.toObject(), { y: 2 });
  assert.equal(changed, 2);
  scope.clear();
  assert.deepEqual(scope.toObject(), {});

  assert.equal(safeString('abc'), 'abc');
  assert.equal(safeString(null), 'null');
  assert.equal(safeString(undefined), 'undefined');
  assert.equal(safeString([1, 2]), '[1, 2]');
  assert.equal(safeString({ a: 1 }), '{a: 1}');
  assert.match(safeString(() => {}), /^\[Function/);

  assert.equal(isDynamicVar('$guid'), true);
  assert.equal(isDynamicVar('$nope'), false);
  assert.equal(dynamicValue('$nope'), undefined);
  for (const name of Object.keys(DYNAMIC_VARS)) {
    const value = dynamicValue(name);
    assert.equal(typeof value, 'string', `${name} 应返回字符串`);
    assert.ok(value.length > 0, `${name} 不应为空`);
  }
  assert.match(dynamicValue('$guid'), /^[0-9a-f-]{36}$/);
});
