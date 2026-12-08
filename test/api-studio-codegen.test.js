'use strict';

/**
 * v4.3.0 API Studio 代码生成回归测试：纯字符串拼接，不联网、不落文件。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { generate, LANGUAGES, describeBody, contentType, shellQuote } = require('../main/api-studio-codegen');

const baseRequest = {
  method: 'POST',
  url: 'https://api.example.com/v1/users?page=1',
  headers: [
    { key: 'Authorization', value: 'Bearer abc', enabled: true },
    { key: 'X-Off', value: 'no', enabled: false },
    { key: '', value: 'x', enabled: true }
  ],
  bodyMode: 'json',
  body: '{"name":"Buddy"}'
};

test('语言清单：10 种，顺序即界面下拉顺序', () => {
  assert.deepEqual(LANGUAGES.map((l) => l.id), [
    'curl', 'javascript-fetch', 'node-axios', 'python-requests', 'java-httpclient',
    'go', 'csharp', 'php-curl', 'ruby', 'http-raw'
  ]);
  for (const lang of LANGUAGES) assert.ok(lang.label, '每种语言都要有展示名');
});

test('所有语言都能生成包含方法与地址的代码，禁用头不出现', () => {
  for (const lang of LANGUAGES) {
    const result = generate(lang.id, baseRequest);
    assert.equal(result.ok, true, `${lang.id} 应成功`);
    assert.equal(result.lang, lang.id);
    assert.ok(result.code.length > 20, `${lang.id} 代码不应为空`);
    assert.match(result.code, /api\.example\.com/, `${lang.id} 应包含地址`);
    assert.match(result.code, /POST/i, `${lang.id} 应包含方法`);
    assert.ok(!result.code.includes('X-Off'), `${lang.id} 不应包含禁用的头`);
  }
});

test('cURL：单引号转义、请求头与 JSON 请求体', () => {
  const result = generate('curl', {
    method: 'PUT',
    url: "https://api.example.com/a?b=it's",
    headers: [{ key: 'X-A', value: "it's", enabled: true }],
    bodyMode: 'json',
    body: '{"a":1}'
  });
  assert.equal(result.ok, true);
  assert.match(result.code, /curl -X PUT/);
  assert.match(result.code, /-H 'X-A: it'\\''s'/);
  assert.match(result.code, /--data/);
  assert.match(result.code, /application\/json/);
  assert.equal(shellQuote("a'b"), `'a'\\''b'`);
});

test('describeBody：各模式归一化', () => {
  assert.deepEqual(describeBody({ bodyMode: 'none' }), { mode: 'none', text: '', fields: [] });

  const json = describeBody({ bodyMode: 'json', body: '{"a":1}' });
  assert.equal(json.text, '{"a":1}');

  const urlencoded = describeBody({ bodyMode: 'urlencoded', body: 'a=1&b=2' });
  assert.equal(urlencoded.mode, 'urlencoded');
  assert.equal(urlencoded.text, 'a=1&b=2');

  const form = describeBody({
    bodyMode: 'form',
    form: [
      { key: 'a', value: '1', enabled: true, type: 'text' },
      { key: 'f', type: 'file', filename: 'a.txt', enabled: true },
      { key: 'off', value: 'x', enabled: false, type: 'text' }
    ]
  });
  assert.equal(form.fields.length, 2);
  assert.deepEqual(form.fields[1], { key: 'f', value: '', type: 'file', filename: 'a.txt' });

  const graphql = describeBody({ bodyMode: 'graphql', graphql: { query: 'query { me }', variables: '{"id":1}' } });
  assert.deepEqual(JSON.parse(graphql.text), { query: 'query { me }', variables: { id: 1 } });

  const binary = describeBody({ bodyMode: 'binary', binary: { filename: 'a.png' } });
  assert.equal(binary.filename, 'a.png');
});

test('contentType：用户已写 Content-Type 时不再补默认', () => {
  assert.equal(contentType({ headers: [], bodyMode: 'json' }, { mode: 'json' }), 'application/json');
  assert.equal(contentType({ headers: [], bodyMode: 'urlencoded' }, { mode: 'urlencoded' }), 'application/x-www-form-urlencoded');
  assert.equal(contentType({ headers: [], bodyMode: 'form' }, { mode: 'form' }), 'multipart/form-data');
  assert.equal(contentType({ headers: [], bodyMode: 'binary' }, { mode: 'binary' }), 'application/octet-stream');
  assert.equal(contentType({ headers: [], bodyMode: 'text' }, { mode: 'text' }), '');
  assert.equal(
    contentType({ headers: [{ key: 'content-type', value: 'application/xml', enabled: true }], bodyMode: 'json' }, { mode: 'json' }),
    '',
    '用户显式设置时不应覆盖'
  );
});

test('form-data / GraphQL / binary 在各语言里都有对应片段', () => {
  const form = generate('curl', {
    method: 'POST',
    url: 'https://api.example.com/upload',
    headers: [],
    bodyMode: 'form',
    form: [{ key: 'file', type: 'file', filename: 'a.txt', enabled: true }, { key: 'name', value: 'Buddy', type: 'text', enabled: true }]
  });
  assert.match(form.code, /-F/);
  assert.match(form.code, /a\.txt/);

  const graphql = generate('python-requests', {
    method: 'POST',
    url: 'https://api.example.com/graphql',
    headers: [],
    bodyMode: 'graphql',
    graphql: { query: 'query { me }', variables: '{}' }
  });
  assert.match(graphql.code, /query/);
  assert.match(graphql.code, /requests\.request\('POST'/);

  const binary = generate('javascript-fetch', {
    method: 'POST',
    url: 'https://api.example.com/raw',
    headers: [],
    bodyMode: 'binary',
    binary: { filename: 'a.bin' }
  });
  assert.match(binary.code, /fetch/);
  assert.match(binary.code, /a\.bin/);
});

test('原始 HTTP：请求行、头与请求体格式正确', () => {
  const raw = generate('http-raw', baseRequest);
  assert.equal(raw.ok, true);
  const lines = raw.code.split('\n');
  assert.match(lines[0], /^POST \/v1\/users\?page=1 HTTP\/1\.1$/);
  assert.ok(lines.some((l) => /^Host: api\.example\.com$/i.test(l)));
  assert.ok(raw.code.includes('{"name":"Buddy"}'));
});

test('非法输入：未知语言 / 缺少地址都返回结构化错误', () => {
  const unknown = generate('brainfuck', baseRequest);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'E_INVALID_ARG');
  assert.match(unknown.error.message, /不支持的语言/);

  const noUrl = generate('curl', { method: 'GET', url: '' });
  assert.equal(noUrl.ok, false);
  assert.match(noUrl.error.message, /缺少请求地址/);

  const fallback = generate(undefined, baseRequest);
  assert.equal(fallback.lang, 'curl', '未指定语言时默认 cURL');
});
