'use strict';

/**
 * v4.3.0 API Studio 导入 / 导出回归测试：Postman v2.1、OpenAPI 3、Swagger 2 与工作区备份。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const importer = require('../main/api-studio-import');

const postmanCollection = {
  info: { name: '示例集合', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json', description: 'demo' },
  item: [
    {
      name: '用户',
      item: [
        {
          name: '创建用户',
          event: [
            { listen: 'prerequest', script: { exec: ["pm.environment.set('nonce', '1');"] } },
            { listen: 'test', script: { exec: ["pm.test('200', () => pm.response.to.have.status(200));"] } }
          ],
          request: {
            method: 'POST',
            header: [{ key: 'Content-Type', value: 'application/json' }, { key: 'X-Off', value: '1', disabled: true }],
            url: { raw: 'https://api.example.com/users?page=1', host: ['api', 'example', 'com'], path: ['users'], query: [{ key: 'page', value: '1' }] },
            body: { mode: 'raw', raw: '{"name":"Buddy"}', options: { raw: { language: 'json' } } },
            auth: { type: 'bearer', bearer: [{ key: 'token', value: 'abc' }] },
            description: '创建用户'
          }
        },
        {
          name: '登录',
          request: {
            method: 'POST',
            header: [],
            url: 'https://api.example.com/login',
            body: { mode: 'urlencoded', urlencoded: [{ key: 'user', value: 'a' }, { key: 'pass', value: 'b', disabled: true }] }
          }
        },
        {
          name: '上传',
          request: {
            method: 'POST',
            header: [],
            url: 'https://api.example.com/upload',
            body: { mode: 'formdata', formdata: [{ key: 'file', type: 'file', src: 'a.txt' }, { key: 'name', value: 'Buddy', type: 'text' }] }
          }
        },
        {
          name: '查询',
          request: {
            method: 'GET',
            header: [],
            url: { raw: 'https://api.example.com/users/:id', host: ['api', 'example', 'com'], path: ['users', ':id'], variable: [{ key: 'id', value: '7' }] }
          }
        }
      ]
    }
  ]
};

test('Postman v2.1 导入：文件夹、请求、参数、认证、脚本、请求体都被还原', () => {
  const result = importer.importAny(JSON.stringify(postmanCollection));
  assert.equal(result.ok, true);
  assert.equal(result.format, 'postman');
  assert.equal(result.collections.length, 1);
  const col = result.collections[0];
  assert.equal(col.name, '示例集合');
  assert.equal(col.items.length, 1);
  const folder = col.items[0];
  assert.equal(folder.type, 'folder');
  assert.equal(folder.items.length, 4);

  const create = folder.items[0];
  assert.equal(create.method, 'POST');
  assert.equal(create.url, 'https://api.example.com/users?page=1');
  assert.deepEqual(create.params, [{ key: 'page', value: '1', enabled: true, description: '' }]);
  assert.equal(create.bodyMode, 'json');
  assert.equal(create.body, '{"name":"Buddy"}');
  assert.equal(create.auth.type, 'bearer');
  assert.equal(create.auth.bearer, 'abc');
  assert.match(create.prerequest, /pm\.environment\.set/);
  assert.match(create.tests, /pm\.test/);
  assert.equal(create.scriptsDisabled, true, '导入的脚本默认停用');
  assert.ok(create.headers.some((h) => h.key === 'Content-Type' && h.enabled !== false));
  assert.ok(create.headers.some((h) => h.key === 'X-Off' && h.enabled === false));

  const login = folder.items[1];
  assert.equal(login.bodyMode, 'urlencoded');
  assert.equal(login.urlencoded.length, 2);
  assert.equal(login.urlencoded[0].enabled, true);
  assert.equal(login.urlencoded[1].enabled, false);

  const upload = folder.items[2];
  assert.equal(upload.bodyMode, 'form');
  assert.equal(upload.form[0].type, 'file');
  assert.equal(upload.form[0].filename, 'a.txt');

  const query = folder.items[3];
  assert.deepEqual(query.pathVars, { id: '7' });
});

test('Postman 导出再导入：结构与关键字段保持一致（往返一致）', () => {
  const imported = importer.importAny(JSON.stringify(postmanCollection));
  const exported = importer.exportPostman(imported.collections[0]);
  assert.equal(exported.ok, true);
  const json = JSON.parse(exported.text);
  assert.equal(json.info.name, '示例集合');
  assert.match(json.info.schema, /collection\/v2\.1\.0/);
  assert.equal(json.item[0].name, '用户');
  assert.equal(json.item[0].item.length, 4);

  const roundtrip = importer.importAny(exported.text);
  assert.equal(roundtrip.ok, true);
  const folder = roundtrip.collections[0].items[0];
  assert.equal(folder.items.length, 4);
  assert.equal(folder.items[0].bodyMode, 'json');
  assert.equal(folder.items[0].auth.type, 'bearer');
  assert.equal(folder.items[1].bodyMode, 'urlencoded');
  assert.equal(folder.items[1].urlencoded.length, 2);
  assert.equal(folder.items[2].form[0].type, 'file');
  assert.deepEqual(folder.items[3].pathVars, { id: '7' });
});

test('OpenAPI 3 导入：按 tag 分文件夹、servers 变集合变量、body / 认证映射', () => {
  const spec = {
    openapi: '3.0.3',
    info: { title: '用户服务', description: 'demo' },
    servers: [{ url: 'https://api.example.com/v1' }],
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } },
    security: [{ bearerAuth: [] }],
    paths: {
      '/users': {
        get: {
          summary: '用户列表',
          tags: ['用户'],
          parameters: [{ name: 'page', in: 'query', schema: { default: '1' }, description: '页码' }]
        },
        post: {
          summary: '创建用户',
          tags: ['用户'],
          requestBody: { content: { 'application/json': { example: { name: 'Buddy' } } } }
        }
      },
      '/login': {
        post: {
          summary: '登录',
          tags: ['认证'],
          requestBody: { content: { 'application/x-www-form-urlencoded': { schema: { properties: { user: { description: '账号' }, pass: {} } } } } }
        }
      },
      '/upload': {
        post: {
          summary: '上传',
          tags: ['文件'],
          requestBody: { content: { 'multipart/form-data': { schema: { properties: { file: { format: 'binary' }, name: {} } } } } }
        }
      }
    }
  };
  const result = importer.importAny(JSON.stringify(spec));
  assert.equal(result.ok, true);
  assert.equal(result.format, 'openapi');
  const col = result.collections[0];
  assert.equal(col.name, '用户服务');
  assert.equal(col.variables.baseUrl, 'https://api.example.com/v1');
  assert.equal(col.items.length, 3);

  const users = col.items.find((f) => f.name === '用户');
  assert.equal(users.items.length, 2);
  const list = users.items.find((r) => r.method === 'GET');
  assert.equal(list.url, 'https://api.example.com/v1/users');
  assert.deepEqual(list.params, [{ key: 'page', value: '1', enabled: true, description: '页码' }]);
  assert.equal(list.auth.type, 'bearer');
  const create = users.items.find((r) => r.method === 'POST');
  assert.equal(create.bodyMode, 'json');
  assert.equal(JSON.parse(create.body).name, 'Buddy');

  const login = col.items.find((f) => f.name === '认证').items[0];
  assert.equal(login.bodyMode, 'urlencoded');
  assert.deepEqual(login.urlencoded.map((r) => r.key), ['user', 'pass']);
  assert.equal(login.urlencoded[0].description, '账号');

  const upload = col.items.find((f) => f.name === '文件').items[0];
  assert.equal(upload.bodyMode, 'form');
  assert.equal(upload.form[0].type, 'file');
});

test('Swagger 2 导入：basePath、body 参数与 securityDefinitions', () => {
  const spec = {
    swagger: '2.0',
    info: { title: '旧接口' },
    host: 'api.example.com',
    basePath: '/v2',
    schemes: ['https'],
    securityDefinitions: { apiKey: { type: 'apiKey', name: 'X-API-Key', in: 'header' } },
    security: [{ apiKey: [] }],
    paths: {
      '/items': {
        post: {
          summary: '新增条目',
          parameters: [
            { name: 'body', in: 'body', example: { a: 1 } },
            { name: 'trace', in: 'query', type: 'string' }
          ]
        }
      }
    }
  };
  const result = importer.importAny(JSON.stringify(spec));
  assert.equal(result.ok, true);
  assert.equal(result.format, 'openapi');
  const col = result.collections[0];
  assert.equal(col.variables.baseUrl, 'https://api.example.com/v2');
  const req = col.items[0].items[0];
  assert.equal(req.method, 'POST');
  assert.equal(req.bodyMode, 'json');
  assert.equal(JSON.parse(req.body).a, 1);
  assert.ok(req.params.some((p) => p.key === 'trace'));
  assert.equal(req.auth.type, 'apikey');
  assert.equal(req.auth.keyName, 'X-API-Key');
});

test('工作区备份与非法输入', () => {
  const workspace = importer.importAny(JSON.stringify({ collections: [{ id: 'c1', name: 'A', items: [] }] }));
  assert.equal(workspace.ok, true);
  assert.equal(workspace.format, 'workspace');
  assert.equal(workspace.collections[0].name, 'A');

  assert.equal(importer.importAny('not json').ok, false);
  assert.equal(importer.importAny('null').ok, false);
  const unknown = importer.importAny(JSON.stringify({ foo: 1 }));
  assert.equal(unknown.ok, false);
  assert.match(unknown.error.message, /无法识别的格式/);

  const empty = importer.importAny(JSON.stringify({ openapi: '3.0.0', info: { title: 'x' }, paths: {} }));
  assert.equal(empty.ok, false);
  assert.match(empty.error.message, /没有可导入的接口/);
});

test('导出：文件夹 / 请求 / 变量 / 认证结构符合 Postman v2.1', () => {
  const exported = importer.exportPostman({
    id: 'c1',
    name: '导出测试',
    description: 'desc',
    variables: { baseUrl: 'https://api.example.com' },
    auth: { type: 'basic', user: 'u', pass: 'p' },
    items: [
      { id: 'f1', type: 'folder', name: '分组', items: [{ id: 'r1', type: 'request', name: '请求', method: 'GET', url: 'https://api.example.com/a', headers: [], params: [] }] }
    ]
  });
  assert.equal(exported.ok, true);
  const json = JSON.parse(exported.text);
  assert.equal(json.info.name, '导出测试');
  assert.equal(json.info.description, 'desc');
  assert.ok(Array.isArray(json.variable));
  assert.equal(json.variable[0].key, 'baseUrl');
  assert.equal(json.auth.type, 'basic');
  assert.equal(json.item[0].name, '分组');
  assert.equal(json.item[0].item[0].request.method, 'GET');
});

test('mapRequest / mapAuth / urlToString：单请求映射细节', () => {
  const mapped = importer.mapRequest({
    name: '单请求',
    request: {
      method: 'patch',
      header: [{ key: 'A', value: '1' }],
      url: { raw: 'https://api.example.com/x?y=2', query: [{ key: 'y', value: '2' }] },
      auth: { type: 'basic', basic: [{ key: 'username', value: 'u' }, { key: 'password', value: 'p' }] }
    }
  });
  assert.equal(mapped.method, 'PATCH');
  assert.equal(mapped.url, 'https://api.example.com/x?y=2');
  assert.equal(mapped.auth.type, 'basic');
  assert.equal(mapped.auth.user, 'u');
  assert.equal(mapped.auth.pass, 'p');

  assert.equal(importer.mapAuth({ type: 'apikey', apikey: [{ key: 'key', value: 'K' }, { key: 'value', value: 'V' }, { key: 'in', value: 'query' }] }).keyIn, 'query');
  assert.equal(importer.mapAuth(null).type, 'none');
  assert.equal(importer.urlToString('https://api.example.com/a'), 'https://api.example.com/a');
  assert.equal(importer.urlToString({ raw: 'https://api.example.com/b' }), 'https://api.example.com/b');
  assert.equal(importer.urlToString({ host: ['api', 'example', 'com'], path: ['c'] }), 'https://api.example.com/c');
  assert.match(importer.newId('req'), /^req-/);
});
