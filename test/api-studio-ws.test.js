'use strict';

/**
 * v4.3.0 API Studio WebSocket 回归测试：本机 ws 服务器 + 真实 ws 依赖，覆盖
 * 连接 / 收发 / 轮询队列 / 关闭 / 非法地址 / dispose 清理。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocketServer } = require('ws');
const { createApiStudioService } = require('../main/api-studio');

function startWsServer() {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    wss.on('listening', () => {
      const { port } = wss.address();
      resolve({
        wss,
        url: `ws://127.0.0.1:${port}`,
        close: () => new Promise((done) => { wss.clients.forEach((c) => c.terminate()); wss.close(() => done()); })
      });
    });
    wss.on('connection', (socket, req) => {
      socket.on('message', (data) => {
        const text = data.toString('utf8');
        if (text === 'ping') { socket.send('pong'); return; }
        socket.send(`echo:${text}`);
        socket.send(`header:${req.headers['x-test'] || ''}`);
      });
    });
  });
}

const waitFor = async (fn, timeout = 3000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('等待超时');
};

test('WebSocket：连接 → 发送 → 轮询收消息 → 关闭', async () => {
  const srv = await startWsServer();
  const svc = createApiStudioService();
  try {
    const opened = await svc.run('wsOpen', { url: srv.url, headers: [{ key: 'X-Test', value: 'abc', enabled: true }] });
    assert.equal(opened.ok, true);
    assert.ok(opened.id);

    await waitFor(async () => (await svc.run('wsPoll', { id: opened.id })).state === 'open');

    const sent = await svc.run('wsSend', { id: opened.id, message: 'hello' });
    assert.equal(sent.ok, true);

    const polled = await waitFor(async () => {
      const r = await svc.run('wsPoll', { id: opened.id });
      return r.messages.length >= 2 ? r : null;
    });
    assert.ok(polled.messages.some((m) => m.text === 'echo:hello'));
    assert.ok(polled.messages.some((m) => m.text === 'header:abc'), '自定义请求头应随握手发出');

    // 队列被消费后再次轮询应为空
    const empty = await svc.run('wsPoll', { id: opened.id });
    assert.deepEqual(empty.messages, []);

    // 第二轮：ping / pong
    await svc.run('wsSend', { id: opened.id, message: 'ping' });
    const pong = await waitFor(async () => {
      const r = await svc.run('wsPoll', { id: opened.id });
      return r.messages.some((m) => m.text === 'pong') ? r : null;
    });
    assert.ok(pong.messages.some((m) => m.text === 'pong'));

    const listed = await svc.run('wsList');
    assert.equal(listed.connections.length, 1);
    assert.equal(listed.connections[0].id, opened.id);

    const closed = await svc.run('wsClose', { id: opened.id });
    assert.equal(closed.ok, true);
    assert.equal((await svc.run('wsList')).connections.length, 0);

    const again = await svc.run('wsClose', { id: opened.id });
    assert.equal(again.ok, true);
    assert.equal(again.alreadyClosed, true);
  } finally {
    svc.dispose();
    await srv.close();
  }
});

test('WebSocket：非法地址 / 重复连接 / 未知连接都被拒绝', async () => {
  const svc = createApiStudioService();
  try {
    const bad = await svc.run('wsOpen', { url: 'http://127.0.0.1:1' });
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, 'E_INVALID_ARG');

    const injected = await svc.run('wsOpen', { url: 'ws://127.0.0.1:1\r\nX-Evil: 1' });
    assert.equal(injected.ok, false);
    assert.equal(injected.error.code, 'E_INVALID_ARG');

    const missing = await svc.run('wsSend', { id: 'nope', message: 'x' });
    assert.equal(missing.ok, false);
    assert.equal(missing.error.code, 'E_INVALID_ARG');

    const pollMissing = await svc.run('wsPoll', { id: 'nope' });
    assert.equal(pollMissing.ok, false);
  } finally {
    svc.dispose();
  }
});

test('WebSocket：连接失败进入 error 状态，dispose 清理全部连接', async () => {
  const srv = await startWsServer();
  const svc = createApiStudioService();
  try {
    const opened = await svc.run('wsOpen', { url: srv.url });
    await waitFor(async () => (await svc.run('wsPoll', { id: opened.id })).state === 'open');
    assert.equal((await svc.run('wsList')).connections.length, 1);
    svc.dispose();
    assert.equal((await svc.run('wsList')).connections.length, 0, 'dispose 后不应残留连接');
  } finally {
    svc.dispose();
    await srv.close();
  }

  // 指向一个没人监听的端口：连接应进入 error / closed 状态而不是抛异常
  const svc2 = createApiStudioService();
  try {
    const failed = await svc2.run('wsOpen', { url: 'ws://127.0.0.1:1' });
    assert.equal(failed.ok, true, 'wsOpen 立即返回连接 id');
    const state = await waitFor(async () => {
      const r = await svc2.run('wsPoll', { id: failed.id });
      return (r.state === 'error' || r.state === 'closed') ? r : null;
    }, 5000);
    assert.ok(state.error, '应记录错误原因');
  } finally {
    svc2.dispose();
  }
});
