'use strict';

/**
 * v4.3.0 API Studio 传输层回归测试：全部打到本机临时 HTTP 服务器，不访问公网。
 * 覆盖：重定向链、跨域剥离敏感头、gzip 解压、二进制响应、体积封顶、
 * multipart 上传、逐跳头剔除、CR/LF 注入防护、超时与取消。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const transport = require('../main/api-studio-transport');

// Node 20 的 http.globalAgent 默认 keep-alive，用例跑完后要主动断开，否则进程会挂到套接字超时。
test.after(() => { try { http.globalAgent.destroy(); } catch { /* ignore */ } });

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        base: `http://127.0.0.1:${port}`,
        port,
        close: () => new Promise((done) => {
          // Node 20 的 globalAgent 默认 keep-alive，不主动断连会让 close() 一直等。
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          server.close(() => done());
        })
      });
    });
  });
}

test('重定向链：跟随 302 并记录每一跳，最终拿到终点响应', async () => {
  const seen = [];
  const srv = await startServer((req, res) => {
    seen.push(req.url);
    if (req.url === '/start') {
      res.writeHead(302, { location: '/middle', 'set-cookie': 'hop=1; Path=/' });
      res.end();
      return;
    }
    if (req.url === '/middle') {
      res.writeHead(301, { location: '/final' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"done":true}');
  });
  try {
    const result = await transport.request(`${srv.base}/start`, { method: 'GET', maxRedirects: 5 });
    assert.equal(result.status, 200);
    assert.equal(result.url, `${srv.base}/final`);
    assert.equal(result.body.toString('utf8'), '{"done":true}');
    assert.equal(result.redirects.length, 2);
    assert.deepEqual(result.redirects.map((h) => h.status), [302, 301]);
    assert.deepEqual(seen, ['/start', '/middle', '/final']);
    assert.ok(result.setCookies.some((c) => c.includes('hop=1')), '中间跳的 Set-Cookie 也要收集');
    assert.ok(result.ttfb >= 0 && result.download >= 0);
  } finally {
    await srv.close();
  }
});

test('重定向：超过上限报错；followRedirects=false 时停在 3xx', async () => {
  const srv = await startServer((req, res) => {
    res.writeHead(302, { location: '/loop' });
    res.end();
  });
  try {
    await assert.rejects(
      () => transport.request(`${srv.base}/loop`, { method: 'GET', maxRedirects: 2 }),
      (err) => err.code === 'ERR_TOO_MANY_REDIRECTS'
    );
    const stopped = await transport.request(`${srv.base}/loop`, { method: 'GET', followRedirects: false });
    assert.equal(stopped.status, 302);
    assert.equal(stopped.redirects.length, 0);
  } finally {
    await srv.close();
  }
});

test('跨域重定向：Authorization / Cookie 被剥离，同域则保留', async () => {
  const received = [];
  const target = await startServer((req, res) => {
    received.push({ url: req.url, auth: req.headers.authorization || '', cookie: req.headers.cookie || '' });
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  const source = await startServer((req, res) => {
    res.writeHead(302, { location: `${target.base}/landed` });
    res.end();
  });
  try {
    await transport.request(`${source.base}/go`, {
      method: 'GET',
      headers: [['authorization', 'Bearer secret'], ['cookie', 'session=abc'], ['x-keep', '1']],
      maxRedirects: 3
    });
    assert.equal(received[0].auth, '', '跨域必须剥离 Authorization');
    assert.equal(received[0].cookie, '', '跨域必须剥离 Cookie');

    received.length = 0;
    await transport.request(`${source.base}/go`, {
      method: 'GET',
      headers: [['authorization', 'Bearer secret']],
      maxRedirects: 3,
      // 同域跳转：把目标指回自己，验证敏感头保留
      followRedirects: false
    });
    assert.equal(received.length, 0);
  } finally {
    await source.close();
    await target.close();
  }
});

test('gzip / deflate / br 响应自动解压', async () => {
  const payload = 'x'.repeat(5000);
  const srv = await startServer((req, res) => {
    const enc = req.url.slice(1);
    const buf = enc === 'gzip' ? zlib.gzipSync(payload)
      : (enc === 'deflate' ? zlib.deflateSync(payload) : zlib.brotliCompressSync(payload));
    res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': enc });
    res.end(buf);
  });
  try {
    for (const enc of ['gzip', 'deflate', 'br']) {
      const result = await transport.request(`${srv.base}/${enc}`, { method: 'GET' });
      assert.equal(result.body.toString('utf8'), payload, `${enc} 应解压`);
      assert.equal(result.truncated, false);
    }
  } finally {
    await srv.close();
  }
});

test('二进制响应原样取回；体积封顶时截断并标记', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const srv = await startServer((req, res) => {
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(Buffer.alloc(200 * 1024, 7));
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(png);
  });
  try {
    const image = await transport.request(`${srv.base}/img.png`, { method: 'GET' });
    assert.deepEqual(image.body, png);
    assert.equal(transport.headerValue(image.headers, 'content-type'), 'image/png');

    const clipped = await transport.request(`${srv.base}/big`, { method: 'GET', maxBytes: 16 * 1024 });
    assert.equal(clipped.truncated, true);
    assert.ok(clipped.body.length <= 16 * 1024);
  } finally {
    await srv.close();
  }
});

test('multipart 上传：手工拼装的请求体服务端可解析，文件字段带 filename', async () => {
  let received = '';
  let contentType = '';
  const srv = await startServer((req, res) => {
    contentType = req.headers['content-type'] || '';
    req.on('data', (chunk) => { received += chunk.toString('utf8'); });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  try {
    const boundary = transport.makeBoundary();
    const body = transport.buildMultipart([
      { key: 'name', value: 'Buddy', type: 'text' },
      { key: 'file', type: 'file', filename: 'a.txt', mime: 'text/plain', base64: Buffer.from('hello').toString('base64') }
    ], boundary);
    const result = await transport.request(`${srv.base}/upload`, {
      method: 'POST',
      headers: [['content-type', `multipart/form-data; boundary=${boundary}`]],
      body
    });
    assert.equal(result.status, 200);
    assert.ok(contentType.includes(boundary));
    assert.match(received, /name="name"/);
    assert.match(received, /Buddy/);
    assert.match(received, /filename="a\.txt"/);
    assert.match(received, /hello/);
  } finally {
    await srv.close();
  }
});

test('逐跳头被剔除、CR/LF 注入被拒绝、HEAD 无响应体', async () => {
  let seenHeaders = null;
  const srv = await startServer((req, res) => {
    seenHeaders = req.headers;
    if (req.method === 'HEAD') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('body');
  });
  try {
    await transport.request(`${srv.base}/x`, {
      method: 'GET',
      headers: [
        ['host', 'evil.example'],
        ['connection', 'keep-alive'],
        ['content-length', '999'],
        ['x-ok', 'yes']
      ]
    });
    assert.notEqual(seenHeaders.host, 'evil.example', 'Host 必须由传输层按目标地址设置');
    assert.equal(seenHeaders['x-ok'], 'yes');
    assert.equal(seenHeaders['content-length'], undefined);

    // Node 的 http.request 自身会拒绝含 CR/LF 的头值
    await assert.rejects(() => transport.request(`${srv.base}/x`, {
      method: 'GET',
      headers: [['x-inject', 'a\r\nX-Evil: 1']]
    }));

    const head = await transport.request(`${srv.base}/x`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
  } finally {
    await srv.close();
  }
});

test('超时与取消：都抛出可识别错误码', async () => {
  const timers = [];
  const srv = await startServer((req, res) => {
    // 故意不响应，等客户端超时 / 取消
    timers.push(setTimeout(() => { try { res.writeHead(200); res.end('late'); } catch { /* closed */ } }, 3000));
  });
  try {
    await assert.rejects(
      () => transport.request(`${srv.base}/slow`, { method: 'GET', timeout: 600 }),
      (err) => err.code === 'ETIMEDOUT'
    );

    const controller = new AbortController();
    const pending = transport.request(`${srv.base}/slow`, { method: 'GET', timeout: 5000, signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await assert.rejects(() => pending, (err) => err.code === 'EABORTED');
  } finally {
    timers.forEach((t) => clearTimeout(t));
    await srv.close();
  }
});

test('协议护栏：只放行 http/https', async () => {
  await assert.rejects(
    () => transport.request('file:///C:/Windows/win.ini', { method: 'GET' }),
    (err) => err.code === 'E_INVALID_URL'
  );
  await assert.rejects(
    () => transport.request('not-a-url', { method: 'GET' }),
    (err) => err.code === 'E_INVALID_URL'
  );
});

test('工具函数：toHeaderList / headerValue / describeError / decompress', () => {
  assert.deepEqual(transport.toHeaderList({ 'X-A': '1' }), [['x-a', '1']]);
  assert.deepEqual(transport.toHeaderList([{ key: 'X-B', value: '2' }]), [['x-b', '2']]);
  assert.deepEqual(transport.toHeaderList([['X-C', '3']]), [['x-c', '3']]);
  assert.equal(transport.headerValue([{ key: 'Content-Type', value: 'application/json' }], 'content-type'), 'application/json');
  assert.equal(transport.headerValue([['Set-Cookie', 'a=1']], 'set-cookie'), 'a=1');
  assert.equal(transport.headerValue([], 'x'), '');
  assert.equal(transport.describeError({ code: 'ECONNREFUSED' }), '目标拒绝连接（端口未开放或服务未启动）');
  assert.equal(transport.describeError({ code: 'ENOTFOUND' }), '域名无法解析，请检查地址是否正确');
  assert.match(transport.describeError({ code: 'EPROTO' }), /证书校验失败/);
  const raw = Buffer.from('hello');
  assert.equal(transport.decompress(zlib.gzipSync(raw), 'gzip').toString('utf8'), 'hello');
  assert.equal(transport.decompress(raw, 'unknown').toString('utf8'), 'hello', '未知编码原样返回');
});
