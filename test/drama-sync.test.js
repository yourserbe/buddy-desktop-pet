'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createDramaSyncService, DRAMA_VERSION, MAX_BYTES, TIMEOUT_MS, syncEndpoint
} = require('../main/drama-sync');

function response(status, text = '', headers = {}) {
  return {
    status,
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    text: async () => text
  };
}

function streamResponse(status, chunks, contentLength = null) {
  let index = 0;
  return {
    status,
    headers: { get: (name) => String(name).toLowerCase() === 'content-length' && contentLength != null ? String(contentLength) : null },
    body: {
      getReader() {
        return {
          async read() {
            if (index >= chunks.length) return { done: true };
            return { done: false, value: Buffer.from(chunks[index++]) };
          },
          async cancel() {}
        };
      }
    }
  };
}

function service(fetchFn, extra = {}) {
  return createDramaSyncService({
    fetch: fetchFn,
    setTimeout: () => 1,
    clearTimeout: () => {},
    ...extra
  });
}

test('同步常量与端点：版本、2MB / 10 秒边界、目录拼接且清除查询哈希', () => {
  assert.equal(DRAMA_VERSION, '3.6.0');
  assert.equal(MAX_BYTES, 2 * 1024 * 1024);
  assert.equal(TIMEOUT_MS, 10000);
  assert.equal(syncEndpoint('https://example.com/dav/'), 'https://example.com/dav/buddy-drama/sync.json');
  assert.equal(syncEndpoint('http://example.com/dav?x=1#top'), 'http://example.com/dav/buddy-drama/sync.json');
  for (const bad of ['', 'file:///tmp/x', 'ftp://example.com/x', 'https://user:pass@example.com/dav', 'not a url']) {
    assert.equal(syncEndpoint(bad), null, `应拒绝 ${bad}`);
  }
});

test('WebDAV GET：解析同步数据，带 Basic Auth，禁止重定向', async () => {
  let captured;
  const svc = service(async (url, options) => {
    captured = { url, options };
    return response(200, JSON.stringify({ favs: ['a'], history: [] }));
  });
  const result = await svc.webdav({
    op: 'get',
    config: { url: 'https://example.com/dav', username: 'u', password: 'p' }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { favs: ['a'], history: [] });
  assert.equal(captured.url, 'https://example.com/dav/buddy-drama/sync.json');
  assert.equal(captured.options.method, 'GET');
  assert.equal(captured.options.redirect, 'error');
  assert.equal(captured.options.headers.Authorization, `Basic ${Buffer.from('u:p').toString('base64')}`);
});

test('WebDAV test：404 视为可连接空库，401 明确失败，未知 op 拒绝', async () => {
  const missing = service(async () => response(404));
  assert.deepEqual(await missing.webdav({ op: 'test', config: { url: 'https://example.com/dav' } }),
    { ok: true, status: 404, connected: true, data: null });
  const denied = service(async () => response(401));
  const r = await denied.webdav({ op: 'test', config: { url: 'https://example.com/dav' } });
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
  assert.match(r.error, /401/);
  assert.equal((await denied.webdav({ op: 'evil', config: { url: 'https://example.com/dav' } })).ok, false);
  assert.match((await denied.webdav({ op: 'get', config: { url: 'file:///tmp' } })).error, /http\/https/);
});

test('WebDAV PUT：JSON 序列化、请求头与 2MB 上传上限', async () => {
  let captured;
  const svc = service(async (url, options) => { captured = { url, options }; return response(201); });
  const ok = await svc.webdav({ op: 'put', config: { url: 'https://example.com/dav' }, data: { favs: ['x'] } });
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 201);
  assert.equal(captured.options.method, 'PUT');
  assert.equal(captured.options.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.deepEqual(JSON.parse(captured.options.body), { favs: ['x'] });
  const huge = await svc.webdav({ op: 'put', config: { url: 'https://example.com/dav' }, data: { text: 'x'.repeat(MAX_BYTES) } });
  assert.equal(huge.ok, false);
  assert.match(huge.error, /2MB/);
});

test('WebDAV 响应上限：Content-Length 与流式读取都能阻断超过 2MB', async () => {
  const declared = service(async () => response(200, '', { 'content-length': String(MAX_BYTES + 1) }));
  assert.match((await declared.webdav({ op: 'get', config: { url: 'https://example.com/dav' } })).error, /2MB/);
  const streamed = service(async () => streamResponse(200, ['x'.repeat(1024), 'y'.repeat(MAX_BYTES)]));
  assert.match((await streamed.webdav({ op: 'get', config: { url: 'https://example.com/dav' } })).error, /2MB/);
});

test('网络失败与超时：返回可展示错误，不抛出未捕获异常', async () => {
  const failed = service(async () => { throw new Error('offline'); });
  assert.deepEqual(await failed.webdav({ op: 'get', config: { url: 'https://example.com/dav' } }), { ok: false, error: 'offline' });
  let fire;
  let cleared = false;
  const timeout = service(async (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      const err = new Error('aborted'); err.name = 'AbortError'; reject(err);
    });
  }), {
    setTimeout: (fn) => { fire = fn; return 9; },
    clearTimeout: (id) => { assert.equal(id, 9); cleared = true; }
  });
  const pending = timeout.webdav({ op: 'get', config: { url: 'https://example.com/dav' } });
  assert.equal(typeof fire, 'function');
  fire();
  assert.deepEqual(await pending, { ok: false, error: '请求超时（10 秒）' });
  assert.equal(cleared, true);
});

test('更新清单：本地版本、字段兼容、非法 URL 与非法下载地址回落', async () => {
  const local = service(async () => { throw new Error('不应请求'); });
  assert.deepEqual(await local.updateCheck({}), { ok: true, currentVersion: '3.6.0', latestVersion: '3.6.0', notes: '本地构建版本', local: true });
  const svc = service(async () => response(200, JSON.stringify({ version: '3.4.4', changelog: '新功能', url: 'javascript:alert(1)' })));
  const result = await svc.updateCheck({ url: 'https://example.com/update.json' });
  assert.equal(result.ok, true);
  assert.equal(result.currentVersion, '3.6.0');
  assert.equal(result.latestVersion, '3.4.4');
  assert.equal(result.notes, '新功能');
  assert.equal(result.url, null);
  assert.equal((await svc.updateCheck({ url: 'file:///tmp/update.json' })).ok, false);
});
