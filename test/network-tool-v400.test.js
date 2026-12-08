'use strict';

/**
 * v4.0.0 网络检测工作台回归测试。
 * 全部依赖注入（fetch / execFile / dns / TCP connect / 时钟），不访问真实网络、不 spawn 真实进程。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  createNetworkToolService, ACTIONS, DEFAULT_PORTS,
  normalizeHost, normalizePorts, bandFromChannel, humanSpeed, median
} = require('../main/network-tool');

/** 仿造一个 TCP socket：由测试决定握手成功 / 失败。 */
function fakeSocket(mode, delay = 0) {
  const socket = new EventEmitter();
  socket.setTimeout = () => {};
  socket.destroy = () => {};
  setImmediate(() => {
    if (mode === 'open') socket.emit('connect');
    else if (mode === 'timeout') socket.emit('timeout');
    else socket.emit('error', new Error('refused'));
  });
  return socket;
}

function tickClock(step) {
  let t = 0;
  return () => { t += step; return t; };
}

test('动作白名单与输入护栏：只放行域名 / IP 与合法端口，杜绝命令串注入', () => {
  for (const action of ['overview', 'publicIp', 'interfaces', 'wifi', 'speed', 'dns', 'traceroute', 'ports', 'latency']) {
    assert.ok(ACTIONS.includes(action), `缺少动作 ${action}`);
  }
  assert.equal(normalizeHost('  BAIDU.COM '), 'baidu.com');
  assert.equal(normalizeHost('223.5.5.5'), '223.5.5.5');
  assert.equal(normalizeHost('8.8.8.8 && calc.exe'), null, '不得接受带命令的主机串');
  assert.equal(normalizeHost('a"; rm -rf /'), null);
  assert.equal(normalizeHost(''), null);
  assert.deepEqual(normalizePorts([443, 80, 443, 0, 70000, '22']), [443, 80, 22]);
  assert.deepEqual(normalizePorts(['oops']), DEFAULT_PORTS, '非法输入回落默认端口');
  assert.equal(normalizePorts(Array.from({ length: 100 }, (_, i) => i + 1)).length, 32, '端口数量必须封顶');
  assert.equal(bandFromChannel(6), '2.4 GHz');
  assert.equal(bandFromChannel(36), '5 GHz');
  assert.equal(humanSpeed(2 * 1024 * 1024), '2.00 MB/s');
  assert.equal(median([1, 3, 9]), 3);
});

test('publicIp：首个端点失败时自动回退，失败也不向渲染层抛异常', async () => {
  const calls = [];
  const svc = createNetworkToolService({
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes('ip-api')) return { ok: false, status: 503 };
      return { ok: true, json: async () => ({ ip: '1.2.3.4', country: '中国', province: '广东', city: '广州', isp: '测试运营商' }) };
    }
  });
  const ok = await svc.run('publicIp');
  assert.equal(ok.ok, true);
  assert.equal(ok.source, 'ipip');
  assert.equal(ok.ip, '1.2.3.4');
  assert.equal(ok.city, '广州');
  assert.ok(ok.warnings.some((w) => w.includes('ipapi')));
  assert.ok(calls.length >= 2, '必须尝试后备端点');

  const down = createNetworkToolService({ fetchImpl: async () => { throw new Error('offline'); } });
  const failed = await down.run('publicIp');
  assert.equal(failed.ok, false);
  assert.equal(failed.ip, '');
  assert.equal(failed.warnings.length, 3);
});

test('wifi：固定 netsh 参数解析信号 / 频段，失败降级为可读错误', async () => {
  const calls = [];
  const sample = [
    'SSID                   : BuddyNet',
    'BSSID                  : aa:bb:cc:dd:ee:ff',
    'Signal                 : 87%',
    'Channel                : 36',
    'Radio type             : 802.11ax',
    'State                  : connected : yes'
  ].join('\r\n');
  const svc = createNetworkToolService({
    execFileImpl: (cmd, args, opts, cb) => {
      calls.push([cmd, args, opts]);
      cb(null, Buffer.from(sample, 'utf8'), Buffer.alloc(0));
    }
  });
  const result = await svc.run('wifi');
  assert.equal(result.ok, true);
  assert.equal(result.ssid, 'BuddyNet');
  assert.equal(result.signal, 87);
  assert.equal(result.dbm, -55);
  assert.equal(result.band, '5 GHz');
  assert.equal(result.connected, true);
  assert.deepEqual(calls[0][1], ['wlan', 'show', 'interfaces'], '命令参数必须是固定数组');
  assert.equal(calls[0][2].shell, undefined, '不得带 shell 选项');

  const blocked = createNetworkToolService({
    execFileImpl: (cmd, args, opts, cb) => cb(new Error('blocked'), Buffer.alloc(0), Buffer.alloc(0))
  });
  const failed = await blocked.run('wifi');
  assert.equal(failed.ok, false);
  assert.equal(failed.connected, false);
  assert.ok(failed.warnings.length > 0);
});

test('dns / traceroute：域名校验 + 超时兜底 + 固定 tracert 参数', async () => {
  const dnsSvc = createNetworkToolService({
    dns: {
      resolve4: async () => ['1.1.1.1'],
      resolve6: async () => { throw new Error('no AAAA'); }
    },
    now: tickClock(10)
  });
  const dns = await dnsSvc.run('dns', { domains: ['baidu.com', 'bad;host', 'baidu.com'] });
  assert.equal(dns.ok, true);
  assert.equal(dns.results.length, 1, '非法域名必须丢弃且去重');
  assert.deepEqual(dns.results[0].a, ['1.1.1.1']);
  assert.deepEqual(dns.results[0].aaaa, []);
  assert.ok(dns.results[0].ms > 0);

  const calls = [];
  const trace = createNetworkToolService({
    execFileImpl: (cmd, args, opts, cb) => {
      calls.push([cmd, args]);
      const out = ['  1    <1 ms    <1 ms    <1 ms  192.168.1.1',
        '  2    12 ms    13 ms    14 ms  223.5.5.5'].join('\r\n');
      cb(null, Buffer.from(out, 'utf8'), Buffer.alloc(0));
    },
    now: tickClock(1)
  });
  const hops = await trace.run('traceroute', { host: '223.5.5.5' });
  assert.equal(hops.ok, true);
  assert.equal(hops.hops.length, 2);
  assert.deepEqual(calls[0][1], ['-d', '-w', '800', '-h', '20', '223.5.5.5']);
  const rejected = await trace.run('traceroute', { host: '223.5.5.5 && calc' });
  assert.equal(rejected.ok, false);
  assert.equal(calls.length, 1, '非法主机不得触发任何命令');
});

test('ports / latency：TCP 探测计数与延迟分级，离线目标返回 offline', async () => {
  const svc = createNetworkToolService({
    connectImpl: (port) => fakeSocket(port === 53 || port === 443 ? 'open' : 'refused'),
    now: tickClock(20)
  });
  const ports = await svc.run('ports', { host: 'baidu.com', ports: [80, 443, 8080] });
  assert.equal(ports.ok, true);
  assert.equal(ports.open, 1);
  assert.equal(ports.results.find((r) => r.port === 443).open, true);
  assert.equal(ports.results.find((r) => r.port === 80).open, false);

  const fast = await svc.run('latency');
  assert.equal(fast.ok, true);
  assert.equal(fast.level, 'excellent');
  assert.equal(fast.reachable, true);
  assert.equal(fast.ms, 20);

  const slow = createNetworkToolService({
    connectImpl: () => fakeSocket('open'),
    now: tickClock(300)
  });
  assert.equal((await slow.run('latency')).level, 'poor');

  const offline = createNetworkToolService({
    connectImpl: () => fakeSocket('error'),
    now: tickClock(5)
  });
  const down = await offline.run('latency');
  assert.equal(down.level, 'offline');
  assert.equal(down.reachable, false);
  assert.equal(down.ms, null);
});

test('overview 聚合每个子维度；未知动作统一 E_INVALID_ARG 语义失败', async () => {
  const svc = createNetworkToolService({
    fetchImpl: async () => ({ ok: true, json: async () => ({ query: '1.1.1.1', status: 'success' }) }),
    execFileImpl: (cmd, args, opts, cb) => cb(new Error('no wifi'), Buffer.alloc(0), Buffer.alloc(0)),
    dns: { resolve4: async () => [], resolve6: async () => [] },
    connectImpl: () => fakeSocket('open'),
    now: tickClock(10)
  });
  const overview = await svc.run('overview');
  assert.equal(overview.ok, true);
  assert.equal(overview.publicIp.ip, '1.1.1.1');
  assert.ok(Array.isArray(overview.interfaces.items));
  assert.equal(overview.wifi.ok, false, '无 WiFi 时只降级，不影响概览');
  assert.ok(overview.latency.avg > 0);

  const unknown = await svc.run('__proto__', {});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'E_NET_TOOL');
});
