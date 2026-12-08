'use strict';

/**
 * v4.1.1 网络检测数据准确性回归测试。
 * 覆盖截图核查发现的 5 项错误：Wi-Fi 编码误报、丢包统计口径、网卡计数、DNS 探测端口、ipapi HTTPS。
 * 全部依赖注入，不访问真实网络、不 spawn 真实进程。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const os = require('node:os');
const {
  createNetworkToolService, IP_ENDPOINTS, PING_TARGETS,
  decodeBuffer, wifiConnected
} = require('../main/network-tool');

function fakeSocket(mode) {
  const socket = new EventEmitter();
  socket.setTimeout = () => {};
  socket.destroy = () => {};
  setImmediate(() => {
    if (mode === 'open') socket.emit('connect');
    else socket.emit(mode === 'timeout' ? 'timeout' : 'error', new Error('refused'));
  });
  return socket;
}

function tickClock(step) {
  let t = 0;
  return () => { t += step; return t; };
}

test('Wi-Fi：UTF-8 中文输出正确解码并识别已连接，GBK 旧系统仍能回退', async () => {
  // 与本机中文 Windows 的真实 netsh 输出字段保持一致
  const utf8Sample = [
    '状态                   : 已连接',
    'SSID                   : 东1-living',
    '波段                   : 5 GHz',
    '通道                   : 157',
    'AP BSSID               : aa:bb:cc:dd:ee:ff',
    '无线电类型             : 802.11ax',
    '接收速率(Mbps)         : 573.5',
    '信号                   : 84%',
    'Rssi                   : -52'
  ].join('\r\n');
  const buf = Buffer.from(utf8Sample, 'utf8');
  const decoded = decodeBuffer(buf);
  assert.ok(decoded.includes('已连接'), 'UTF-8 中文不应被解成乱码');
  assert.ok(decoded.includes('东1-living'));
  assert.ok(wifiConnected(decoded), '应识别中文「状态 : 已连接」');

  const svc = createNetworkToolService({
    execFileImpl: (cmd, args, opts, cb) => cb(null, buf, Buffer.alloc(0))
  });
  const wifi = await svc.run('wifi');
  assert.equal(wifi.ok, true);
  assert.equal(wifi.connected, true, 'UTF-8 中文系统不得误报未连接');
  assert.equal(wifi.ssid, '东1-living');
  assert.equal(wifi.signal, 84);
  assert.equal(wifi.dbm, -52, '优先采用网卡上报的 Rssi，而非百分比估算');
  assert.equal(wifi.band, '5 GHz', '真实字段名为「波段」');
  assert.equal(wifi.channel, '157', '真实字段名为「通道」');
  assert.equal(wifi.bssid, 'aa:bb:cc:dd:ee:ff');
  assert.equal(wifi.receiveRate, '573.5', '带 (Mbps) 后缀的字段也要解析');

  const gbkBuf = Buffer.from([0xD2, 0xD1, 0xC1, 0xAC, 0xBD, 0xD3]); // “已连接” CP936
  assert.equal(decodeBuffer(gbkBuf), '已连接', '旧 GBK 输出必须回退解码成功');

  const english = createNetworkToolService({
    execFileImpl: (cmd, args, opts, cb) => cb(null, Buffer.from('State  : connected\r\nSignal : 60%', 'utf8'), Buffer.alloc(0))
  });
  assert.equal((await english.run('wifi')).connected, true, '英文 State: connected 也应识别');
  const disconnected = createNetworkToolService({
    execFileImpl: (cmd, args, opts, cb) => cb(null, Buffer.from('状态 : 未连接\r\nSSID : ', 'utf8'), Buffer.alloc(0))
  });
  assert.equal((await disconnected.run('wifi')).connected, false, '未连接不得误判');
});

test('丢包率：不可达目标必须计入整体统计，不再只算成功目标', async () => {
  const svc = createNetworkToolService({
    fetchImpl: async () => ({ ok: false, status: 503 }),
    connectImpl: (port, host) => fakeSocket(host === '223.5.5.5' ? 'open' : 'timeout'),
    now: tickClock(20)
  });
  const speed = await svc.run('speed');
  const latency = speed.latency;
  assert.equal(latency.targets.length, 3);
  assert.equal(latency.targets[0].loss, 0, '可达目标 0% 丢包');
  assert.equal(latency.targets[1].loss, 100, '不可达目标必须显示 100% 丢包');
  assert.equal(latency.targets[2].loss, 100);
  assert.equal(latency.loss, 66.7, '整体丢包 = 16 次失败 / 24 次采样');
  assert.ok(latency.avg != null, '可达目标的延迟仍应可用');
  assert.equal(latency.reachableTargets, 1);
  assert.ok(latency.warnings.some((w) => w.includes('119.29.29.29:53')), '必须提示不可达目标');

  const offline = createNetworkToolService({
    fetchImpl: async () => ({ ok: false, status: 503 }),
    connectImpl: () => fakeSocket('error'),
    now: tickClock(10)
  });
  const allDown = (await offline.run('speed')).latency;
  assert.equal(allDown.avg, null);
  assert.equal(allDown.loss, 100, '全部失败时必须显示 100%，不得回落 0%');
  assert.equal(allDown.reachableTargets, 0);
});

test('DNS 延迟探测使用 TCP 53，悬浮条轻量探测同理', async () => {
  assert.deepEqual(PING_TARGETS.map((t) => t.port), [53, 53, 53], '公共 DNS 必须探测 53 而非 443');
  const seen = [];
  const svc = createNetworkToolService({
    connectImpl: (port, host) => { seen.push([host, port]); return fakeSocket('open'); },
    now: tickClock(15)
  });
  const fast = await svc.run('latency');
  assert.equal(fast.ok, true);
  assert.equal(fast.reachable, true);
  assert.equal(fast.host, '223.5.5.5');
  assert.deepEqual(seen[0], ['223.5.5.5', 53], '轻量探测也必须走 53');
});

test('公网 IP：ipapi 免费端点改用 HTTP，成功时不再产生 403 警告', async () => {
  assert.ok(IP_ENDPOINTS[0].url.startsWith('http://'), 'ip-api.com 免费版不支持 HTTPS');
  assert.equal(IP_ENDPOINTS[0].kind, 'ipapi');
  const svc = createNetworkToolService({
    fetchImpl: async (url) => {
      assert.ok(url.startsWith('http://'));
      return {
        ok: true,
        json: async () => ({ status: 'success', query: '27.47.13.250', country: '中国', city: '广州', isp: '中国联通', as: 'AS17622' })
      };
    }
  });
  const ip = await svc.run('publicIp');
  assert.equal(ip.ok, true);
  assert.equal(ip.source, 'ipapi');
  assert.equal(ip.ip, '27.47.13.250');
  assert.deepEqual(ip.warnings, [], '首个端点成功时不应有 403 警告');
});

test('网卡计数：同一网卡的 IPv4/IPv6 地址只算一张网卡', async () => {
  const original = os.networkInterfaces;
  os.networkInterfaces = () => ({
    WLAN: [
      { address: '10.50.92.185', family: 'IPv4', netmask: '255.255.255.0', mac: 'aa-bb-cc-dd-ee-ff', internal: false, cidr: '10.50.92.185/24' },
      { address: 'fe80::1234', family: 'IPv6', netmask: 'ffff:ffff::', mac: 'aa-bb-cc-dd-ee-ff', internal: false, cidr: 'fe80::1234/64', scopeid: 8 }
    ],
    'Lo0': [
      { address: '127.0.0.1', family: 'IPv4', netmask: '255.0.0.0', mac: '00-00-00-00-00-00', internal: true, cidr: '127.0.0.1/8' }
    ]
  });
  try {
    const svc = createNetworkToolService();
    const nics = await svc.run('interfaces');
    assert.equal(nics.items.length, 3, '地址条目仍是 3 条');
    assert.equal(nics.adapterCount, 2, '网卡应为 WLAN + Lo0 两张');
    assert.equal(nics.activeAdapterCount, 1, '活动网卡只应算 WLAN 一张');
    assert.equal(nics.addressCount, 3);
    assert.equal(nics.adapters[0].addresses.length, 2, 'WLAN 下含 IPv4/IPv6 两个地址');
    assert.equal(nics.adapters[0].mac, 'aa-bb-cc-dd-ee-ff');
  } finally {
    os.networkInterfaces = original;
  }
});

test('渲染层准确展示：网卡按适配器计数、丢包为 0% 时不可误标全部通畅', () => {
  const renderer = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'network-tool', 'network-tool.js'), 'utf8');
  assert.ok(renderer.includes('activeAdapterCount') || renderer.includes('nics.adapters'), '概览必须按聚合后的网卡数展示');
  assert.ok(renderer.includes('latency.warnings'), '延迟不可达目标必须在界面提示');
  assert.ok(!/公共 DNS 延迟探测不可用';/.test(renderer), '全不通时不得只写不可用而隐藏丢包率');
});
