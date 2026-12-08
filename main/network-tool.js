'use strict';

/**
 * 网络检测工作台服务（v4.0.0）。
 *
 * 设计基线（与 disk-cleaner / dll-doctor / pc-benchmark 同构）：
 *  - 单一 action 白名单通道，渲染层只能传动作名 + 受控参数；
 *  - 命令执行一律 execFile（无 shell）+ 固定参数数组，杜绝命令注入；
 *  - 用户输入的 host / 端口走 net.isIP 与严格域名正则校验；
 *  - 所有网络请求带 AbortController 超时，任何失败降级为 warnings，绝不把异常抛给渲染层；
 *  - 依赖可注入（fetchImpl / execFileImpl / dns / connect / now），便于无网络单测。
 *
 * 能力：
 *  overview   公网IP + 本机网卡 + WiFi 摘要 + 连通性（并发，各自降级）
 *  publicIp   出口公网 IP / 归属地 / 运营商 / ASN
 *  interfaces 本机网卡详情（IP / 掩码 / 网关 / MAC / DNS）
 *  wifi       WiFi SSID / BSSID / 信号 / 频段 / 协商速率（Windows netsh）
 *  speed      下载 / 上传带宽 + 延迟 / 抖动 / 丢包（TCP 握手计时，多次采样）
 *  dns        预设域名 + 可选自定义域名的解析耗时与 A/AAAA 记录
 *  traceroute 路由追踪（预设目标或校验后的 host）
 *  ports      端口连通性（校验后的 host + 端口列表）
 */

/** 动作白名单。 */
const ACTIONS = Object.freeze([
  'overview', 'publicIp', 'interfaces', 'wifi', 'speed', 'dns', 'traceroute', 'ports', 'latency'
]);

/** 统一超时（毫秒）。 */
const TIMEOUT = Object.freeze({
  http: 8000,
  speed: 15000,
  command: 6000,
  dns: 4000,
  connect: 1500
});

/**
 * 公网 IP / 归属地端点（按顺序 fallback，返回 JSON）。
 * v4.1.1：ip-api.com 免费版不再支持 HTTPS（必然 403），改用官方允许的 HTTP 端点。
 * 仅请求非敏感字段，响应体不落地，不上传任何本地数据。
 */
const IP_ENDPOINTS = Object.freeze([
  { url: 'http://ip-api.com/json/?fields=query,status,country,regionName,city,isp,org,as,lat,lon,timezone', kind: 'ipapi' },
  { url: 'https://myip.ipip.net/json', kind: 'ipip' },
  { url: 'https://api.ip.sb/geoip', kind: 'ipsb' }
]);

/** 测速端点（Cloudflare 专用测速端点，无需密钥；下载返回指定字节随机数据）。 */
const SPEED_ENDPOINTS = Object.freeze({
  download: 'https://speed.cloudflare.com/__down?bytes=8000000',
  upload: 'https://speed.cloudflare.com/__up'
});

/**
 * 延迟探测目标：公共 DNS 服务，探测其 DNS 端口 53（TCP 握手）。
 * v4.1.1：此前误用 443，导致 119.29.29.29 / 1.1.1.1 的 443 不通而报 100% 丢包；
 * 这三个地址的 TCP 53 均可达，才代表真实的 DNS 链路质量。
 */
const PING_TARGETS = Object.freeze([
  { host: '223.5.5.5', port: 53 },
  { host: '119.29.29.29', port: 53 },
  { host: '1.1.1.1', port: 53 }
]);

/** DNS 预设域名。 */
const DNS_DOMAINS = Object.freeze(['baidu.com', 'qq.com', 'github.com', 'cloudflare.com']);

/** 路由追踪预设目标。 */
const TRACE_TARGETS = Object.freeze(['223.5.5.5', 'baidu.com', '114.114.114.114']);

/** 域名严格校验：字母数字与短横线分段、点分隔、可含通配前缀。 */
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

/** 默认高频端口（仅当渲染层未传 ports 时使用）。 */
const DEFAULT_PORTS = Object.freeze([21, 22, 25, 53, 80, 110, 143, 443, 3306, 3389, 8080, 8443]);

/** 端口上限，防止渲染层一次塞入海量端口。 */
const MAX_PORTS = 32;

/** 计时函数（毫秒，单调时钟）。 */
function defaultNow() {
  try { return Number(process.hrtime.bigint() / 1000000n); }
  catch { return Date.now(); }
}

/** 校验 host：合法 IP 或域名字面量；否则返回 null。 */
function normalizeHost(raw) {
  const host = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!host || host.length > 253) return null;
  if (require('node:net').isIP(host)) return host;
  if (DOMAIN_RE.test(host)) return host;
  return null;
}

/** 校验端口数组：去重、范围 1-65535、数量上限。 */
function normalizePorts(raw) {
  const arr = Array.isArray(raw) ? raw : DEFAULT_PORTS;
  const out = [];
  for (const value of arr) {
    const port = Number(value);
    if (Number.isInteger(port) && port >= 1 && port <= 65535 && !out.includes(port)) out.push(port);
    if (out.length >= MAX_PORTS) break;
  }
  return out.length ? out : [...DEFAULT_PORTS];
}

/** 中位数。 */
function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** 平均值（保留一位小数）。 */
function average(values) {
  if (!values.length) return 0;
  return Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10;
}

/** 把字节数格式化为可读速度字符串。 */
function humanSpeed(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let value = bytesPerSecond;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[i]}`;
}

/**
 * 从 netsh 文本中抓取 “键 : 值” 的第一个匹配。
 * v4.1.1：name 支持正则片段（如 `接收速率(?:\\(Mbps\\))?`），兼容不同系统语言的字段名。
 */
function field(text, names) {
  for (const name of names) {
    const re = new RegExp(`(?:^|\\s)${name}\\s*[:：]\\s*(.+)$`, 'im');
    const m = re.exec(text);
    if (m && m[1]) return m[1].trim();
  }
  return '';
}

/** 由信道推断无线频段。 */
function bandFromChannel(channelRaw) {
  const channel = parseInt(String(channelRaw).replace(/[^\d]/g, ''), 10);
  if (!Number.isFinite(channel)) return '';
  if (channel >= 1 && channel <= 14) return '2.4 GHz';
  if (channel >= 36 && channel <= 196) return '5 GHz';
  if (channel >= 1 && channel <= 233) return '6 GHz';
  return `信道 ${channel}`;
}

/**
 * 解码 Windows 命令输出。
 * v4.1.1：此前固定用 GBK，把现代中文 Windows 的 UTF-8 输出（netsh）解成乱码，
 * 导致「状态 : 已连接」匹配失败、误报未连接 Wi-Fi。
 * 现在先严格 UTF-8 解码（非法字节序列会抛错），失败才回退 GBK/CP936。
 */
function decodeBuffer(buf) {
  if (!buf) return '';
  if (typeof buf === 'string') return buf;
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try { return new TextDecoder('gbk').decode(bytes); }
    catch { return bytes.toString('utf8'); }
  }
}

/** 判断 netsh WLAN 输出是否处于已连接状态（兼容中文/英文与旧测试格式）。 */
function wifiConnected(text) {
  const state = field(text, ['状态', 'State']);
  return /已连接/.test(state) || /\bconnected\b/i.test(state) || /connected\s*:\s*yes/i.test(text);
}

/**
 * 创建网络检测服务。
 * @param {object} [deps] 注入项 {fetchImpl, execFileImpl, dns, connectImpl, now}
 * @returns {object} 服务对象
 */
function createNetworkToolService(deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const execFileImpl = deps.execFileImpl || null;
  const dnsImpl = deps.dns || require('node:dns').promises;
  const connectImpl = deps.connectImpl || null;
  const nowFn = typeof deps.now === 'function' ? deps.now : defaultNow;

  /** 统一错误载荷。 */
  function failure(action, message) {
    return { action, ok: false, error: { code: 'E_NET_TOOL', message: String(message || '检测失败') } };
  }

  /** fetch + 超时。 */
  async function timedFetch(url, options = {}, timeoutMs = TIMEOUT.http) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /** execFile（无 shell）+ 超时。 */
  function execCommand(command, args, timeoutMs = TIMEOUT.command) {
    return new Promise((resolve, reject) => {
      let runner = execFileImpl;
      if (!runner) {
        const cp = require('node:child_process');
        runner = (cmd, argv, opts, cb) => cp.execFile(cmd, argv, opts, cb);
      }
      runner(command, args, { encoding: 'buffer', timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) return reject(err);
          resolve({ stdout: decodeBuffer(stdout), stderr: decodeBuffer(stderr) });
        });
    });
  }

  /** 单次 TCP 握手计时。 */
  function probeTcp(host, port, timeoutMs = TIMEOUT.connect) {
    return new Promise((resolve) => {
      let settled = false;
      let socket;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        const ms = Math.round(nowFn() - start);
        try { if (socket) socket.destroy(); } catch { /* ignore */ }
        resolve({ ok, ms });
      };
      const start = nowFn();
      try {
        if (connectImpl && typeof connectImpl === 'function') {
          socket = connectImpl(port, host);
        } else {
          socket = require('node:net').createConnection({ host, port, timeout: timeoutMs });
        }
        if (socket.setTimeout) socket.setTimeout(timeoutMs);
        socket.once('connect', () => finish(true));
        socket.once('timeout', () => finish(false));
        socket.once('error', () => finish(false));
      } catch {
        finish(false);
      }
    });
  }

  /** 公网 IP（多端点 fallback）。 */
  async function getPublicIp() {
    const warnings = [];
    for (const endpoint of IP_ENDPOINTS) {
      try {
        const response = await timedFetch(endpoint.url, {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 WorkBuddy-NetTool/4.0' }
        });
        if (!response || !response.ok) { warnings.push(`${endpoint.kind}: HTTP ${response && response.status}`); continue; }
        const data = await response.json();
        let info = null;
        if (endpoint.kind === 'ipapi') {
          if (data && data.status === 'success') {
            info = {
              ip: data.query, country: data.country, region: data.regionName, city: data.city,
              isp: data.isp, org: data.org, asn: data.as, lat: data.lat, lon: data.lon, timezone: data.timezone
            };
          }
        } else if (endpoint.kind === 'ipip') {
          if (data && data.ip) {
            info = { ip: data.ip, country: data.country || '', region: data.province || '', city: data.city || '', isp: data.isp || '', org: '', asn: '', lat: null, lon: null, timezone: '' };
          }
        } else if (data && (data.ip || data.ipAddress)) {
          info = {
            ip: data.ip || data.ipAddress, country: (data.country && data.country.name) || data.country || '',
            region: data.region || '', city: data.city || '', isp: data.organization || data.isp || '',
            org: '', asn: data.asn || '', lat: data.latitude != null ? data.latitude : null,
            lon: data.longitude != null ? data.longitude : null, timezone: data.timezone && data.timezone.id ? data.timezone.id : ''
          };
        }
        if (info && info.ip) return { ok: true, action: 'publicIp', source: endpoint.kind, ...info, warnings };
      } catch (err) {
        warnings.push(`${endpoint.kind}: ${err && err.name === 'AbortError' ? '超时' : (err && err.message) || '请求失败'}`);
      }
    }
    return { ok: false, action: 'publicIp', ip: '', warnings: warnings.length ? warnings : ['全部端点不可用'] };
  }

  /**
   * 本机网卡详情（os.networkInterfaces）。
   * v4.1.1：同一张网卡常有 IPv6 + IPv4 两个地址条目，此前把地址条数当网卡数显示。
   * 这里按接口名聚合出 adapters（一张网卡一条，含地址列表），并给出明确计数。
   */
  function getInterfaces() {
    try {
      const os = require('node:os');
      const raw = os.networkInterfaces();
      const items = [];
      const adaptersMap = new Map();
      for (const [name, list] of Object.entries(raw || {})) {
        let adapter = null;
        for (const nic of list || []) {
          const family = nic.family === 4 || nic.family === 'IPv4' ? 4 : 6;
          const item = {
            name, address: nic.address, family,
            netmask: nic.netmask || '', mac: nic.mac || '', internal: Boolean(nic.internal),
            cidr: nic.cidr || '', scopeid: nic.scopeid != null ? nic.scopeid : null
          };
          items.push(item);
          if (!adapter) {
            adapter = { name, mac: '', internal: true, addresses: [] };
            adaptersMap.set(name, adapter);
          }
          if (item.mac && !/^00[-:](00[-:]){4}00$/.test(item.mac)) adapter.mac = item.mac;
          if (!item.internal) adapter.internal = false;
          adapter.addresses.push({
            address: item.address, family: item.family,
            netmask: item.netmask, cidr: item.cidr, internal: item.internal
          });
        }
      }
      const adapters = Array.from(adaptersMap.values());
      return {
        ok: true, action: 'interfaces', items, adapters,
        adapterCount: adapters.length,
        activeAdapterCount: adapters.filter((a) => !a.internal).length,
        addressCount: items.length,
        checkedAt: Date.now()
      };
    } catch (err) {
      return failure('interfaces', (err && err.message) || '读取网卡失败');
    }
  }

  /** WiFi 详情（Windows netsh）。 */
  async function getWifi() {
    try {
      const { stdout } = await execCommand('netsh', ['wlan', 'show', 'interfaces']);
      const ssid = field(stdout, ['SSID']);
      const bssid = field(stdout, ['AP BSSID', 'BSSID']);
      const signalRaw = field(stdout, ['信号', 'Signal']);
      const signalPercent = parseInt(String(signalRaw).replace(/[^\d]/g, ''), 10);
      // 中文 Windows 用「波段 / 通道」；旧版本与英文系统用「信道 / Channel」。
      const channel = field(stdout, ['通道', '信道', 'Channel']);
      const bandRaw = field(stdout, ['波段', '频段', 'Band']);
      const radio = field(stdout, ['无线电类型', 'Radio type', '无线类型']);
      const receive = field(stdout, ['接收速率(?:\\(Mbps\\))?', 'Receive rate(?:\\(Mbps\\))?', '接收速度']);
      const transmit = field(stdout, ['传输速率(?:\\(Mbps\\))?', 'Transmit rate(?:\\(Mbps\\))?', '发送速度']);
      const auth = field(stdout, ['身份验证', 'Authentication']);
      const cipher = field(stdout, ['密码', '加密', 'Cipher']);
      const profile = field(stdout, ['配置文件', 'Profile']);
      const rssiRaw = field(stdout, ['Rssi']);
      const connected = wifiConnected(stdout);
      // 网关 / DNS 从同一次输出里抓取（netsh interfaces 也含这些字段）。
      const gateway = field(stdout, ['默认网关', 'Default Gateway', '网关']);
      const dnsServers = field(stdout, ['DNS 服务器', 'DNS Servers', 'DNS 配置']);
      const rssi = parseInt(String(rssiRaw).replace(/[^\d-]/g, ''), 10);
      // 优先使用网卡直接上报的 Rssi；没有时才用百分比线性近似（-50dBm≈100%，-90dBm≈0%）。
      const dbm = Number.isFinite(rssi) && rssi < 0 ? rssi
        : (Number.isFinite(signalPercent) && signalPercent > 0 ? Math.round(-90 + (signalPercent / 100) * 40) : null);
      return {
        ok: true, action: 'wifi', connected, ssid, bssid,
        signal: Number.isFinite(signalPercent) ? signalPercent : null,
        dbm,
        band: bandRaw || bandFromChannel(channel), channel: String(channel).replace(/[^\d]/g, ''),
        radio, receiveRate: receive, transmitRate: transmit,
        auth, cipher, profile, gateway, dns: dnsServers,
        checkedAt: Date.now()
      };
    } catch (err) {
      return {
        ok: false, action: 'wifi', connected: false,
        error: { code: 'E_NET_TOOL', message: (err && err.message) || 'WiFi 信息不可用（可能无无线网卡或未连接）' },
        warnings: ['本机未检测到可用的 WLAN 接口，或 netsh 命令被安全策略拦截']
      };
    }
  }

  /**
   * 延迟 / 抖动 / 丢包（多目标 TCP 握手，多次采样）。
   * v4.1.1：整体丢包必须按「全部目标 × 全部采样」计算，
   * 此前只统计成功目标，导致有目标 100% 不通时仍显示丢包 0%，严重误导。
   * 延迟/抖动仍只取可达目标，避免 null 污染；不可达目标单独给出 warning。
   */
  async function measureLatency(samples = 8) {
    const perTarget = [];
    let totalAttempts = 0;
    let totalFailures = 0;
    for (const target of PING_TARGETS) {
      const results = [];
      for (let i = 0; i < samples; i += 1) results.push(await probeTcp(target.host, target.port));
      const okTimes = results.filter((r) => r.ok).map((r) => r.ms);
      const deltas = [];
      for (let i = 1; i < okTimes.length; i += 1) deltas.push(Math.abs(okTimes[i] - okTimes[i - 1]));
      totalAttempts += results.length;
      totalFailures += results.length - okTimes.length;
      perTarget.push({
        host: target.host, port: target.port,
        min: okTimes.length ? Math.min(...okTimes) : null,
        avg: okTimes.length ? average(okTimes) : null,
        max: okTimes.length ? Math.max(...okTimes) : null,
        jitter: deltas.length ? average(deltas) : null,
        loss: Math.round(((results.length - okTimes.length) / results.length) * 1000) / 10
      });
    }
    const allOk = perTarget.filter((t) => t.avg != null);
    const unreachable = perTarget.filter((t) => t.avg == null).map((t) => `${t.host}:${t.port}`);
    return {
      targets: perTarget,
      avg: allOk.length ? average(allOk.map((t) => t.avg)) : null,
      min: allOk.length ? Math.min(...allOk.map((t) => t.min)) : null,
      jitter: allOk.length ? average(allOk.map((t) => t.jitter || 0)) : null,
      loss: totalAttempts ? Math.round((totalFailures / totalAttempts) * 1000) / 10 : 100,
      reachableTargets: allOk.length,
      totalTargets: perTarget.length,
      warnings: unreachable.length
        ? [`以下 DNS 目标不可达：${unreachable.join('、')}（已计入整体丢包率）`]
        : []
    };
  }

  /** 下载测速：流式读取固定字节数，多次采样取中位数。 */
  async function measureDownload(rounds = 3) {
    const speeds = [];
    const warnings = [];
    for (let i = 0; i < rounds; i += 1) {
      try {
        const start = nowFn();
        const response = await timedFetch(`${SPEED_ENDPOINTS.download}&r=${Date.now()}_${i}`, {
          method: 'GET', headers: { Accept: '*/*', 'Cache-Control': 'no-store' }
        }, TIMEOUT.speed);
        if (!response || !response.ok) throw new Error(`HTTP ${response && response.status}`);
        let total = 0;
        if (response.body && typeof response.body.getReader === 'function') {
          const reader = response.body.getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              total += (value && value.byteLength) || 0;
              if (total >= 16 * 1024 * 1024) break;
            }
          } finally {
            try { reader.cancel(); } catch { /* ignore */ }
          }
        } else {
          const buf = await response.arrayBuffer();
          total = (buf && buf.byteLength) || 0;
        }
        const seconds = (nowFn() - start) / 1000;
        if (seconds > 0 && total > 0) speeds.push(total / seconds);
      } catch (err) {
        warnings.push(`下载第 ${i + 1} 轮：${err && err.name === 'AbortError' ? '超时' : (err && err.message) || '失败'}`);
      }
    }
    const bytesPerSecond = median(speeds);
    return { bytesPerSecond, mbps: Math.round((bytesPerSecond * 8 / 1e6) * 10) / 10, text: humanSpeed(bytesPerSecond), rounds: speeds.length, warnings };
  }

  /** 上传测速：POST 固定大小随机数据，多次采样取中位数。 */
  async function measureUpload(rounds = 2) {
    const speeds = [];
    const warnings = [];
    const payload = Buffer.alloc(4 * 1024 * 1024, 0x5a);
    for (let i = 0; i < rounds; i += 1) {
      try {
        const start = nowFn();
        const response = await timedFetch(SPEED_ENDPOINTS.upload, {
          method: 'POST', body: payload, headers: { 'Content-Type': 'application/octet-stream' }
        }, TIMEOUT.speed);
        if (!response) throw new Error('无响应');
        const seconds = (nowFn() - start) / 1000;
        if (seconds > 0) speeds.push(payload.length / seconds);
      } catch (err) {
        warnings.push(`上传第 ${i + 1} 轮：${err && err.name === 'AbortError' ? '超时' : (err && err.message) || '失败'}`);
      }
    }
    const bytesPerSecond = median(speeds);
    return { bytesPerSecond, mbps: Math.round((bytesPerSecond * 8 / 1e6) * 10) / 10, text: humanSpeed(bytesPerSecond), rounds: speeds.length, warnings };
  }

  /** DNS 解析（预设域名 + 可选自定义域名）。 */
  async function getDns(domainsRaw) {
    const requested = Array.isArray(domainsRaw) ? domainsRaw.slice(0, 8) : DNS_DOMAINS;
    const domains = [];
    for (const raw of requested) {
      const host = String(raw || '').trim().toLowerCase();
      if (DOMAIN_RE.test(host) && !domains.includes(host)) domains.push(host);
    }
    const targets = domains.length ? domains : [...DNS_DOMAINS];
    const results = [];
    for (const domain of targets) {
      const start = nowFn();
      try {
        const [a, aaaa] = await Promise.all([
          Promise.race([dnsImpl.resolve4(domain), new Promise((_, rej) => setTimeout(() => rej(new Error('超时')), TIMEOUT.dns))]),
          Promise.race([dnsImpl.resolve6(domain), new Promise((_, rej) => setTimeout(() => rej(new Error('超时')), TIMEOUT.dns))]).catch(() => [])
        ]);
        results.push({
          domain, ok: true, ms: Math.round(nowFn() - start),
          a: Array.isArray(a) ? a : [], aaaa: Array.isArray(aaaa) ? aaaa : []
        });
      } catch (err) {
        results.push({ domain, ok: false, ms: Math.round(nowFn() - start), a: [], aaaa: [], message: (err && err.message) || '解析失败' });
      }
    }
    return { ok: true, action: 'dns', results, checkedAt: Date.now() };
  }

  /** 路由追踪（Windows tracert；host 严格校验）。 */
  async function getTraceroute(rawHost) {
    const host = normalizeHost(rawHost || TRACE_TARGETS[0]);
    if (!host) return failure('traceroute', '目标地址不合法，仅支持域名或 IP');
    try {
      const { stdout } = await execCommand('tracert', ['-d', '-w', '800', '-h', '20', host], 30000);
      const hops = [];
      const lines = stdout.split(/\r?\n/);
      for (const line of lines) {
        const m = /^\s*(\d{1,2})\s+(.+?)\s+(\d{1,3}(?:\.\d{1,3}){3})\s*$/.exec(line);
        if (m) {
          const times = (m[2].match(/(?:<)?\d+\s*ms/g) || []).map((s) => s.replace(/[^\d]/g, ''));
          hops.push({ hop: parseInt(m[1], 10), ip: m[3], times, avg: average(times.map(Number)) });
        }
      }
      if (!hops.length) {
        return { ok: true, action: 'traceroute', host, hops: [], raw: stdout.slice(0, 2000), warnings: ['未解析出跳数（可能被防火墙拦截 ICMP）'] };
      }
      return { ok: true, action: 'traceroute', host, hops, checkedAt: Date.now() };
    } catch (err) {
      return failure('traceroute', (err && err.message) || '路由追踪失败');
    }
  }

  /** 端口连通性（host 严格校验 + execFile 之外用纯 net 连接）。 */
  async function getPorts(rawHost, rawPorts) {
    const host = normalizeHost(rawHost || 'baidu.com');
    if (!host) return failure('ports', '目标地址不合法，仅支持域名或 IP');
    const ports = normalizePorts(rawPorts);
    const tasks = ports.map(async (port) => {
      const result = await probeTcp(host, port, TIMEOUT.connect);
      return { port, open: result.ok, ms: result.ok ? result.ms : null };
    });
    const results = await Promise.all(tasks);
    return {
      ok: true, action: 'ports', host, results,
      open: results.filter((r) => r.open).length,
      checkedAt: Date.now()
    };
  }

  /** 综合概览：并发跑 IP / 网卡 / WiFi / 延迟，各自降级。 */
  async function getOverview() {
    const [ip, nic, wifi, latency] = await Promise.all([
      getPublicIp().catch((e) => failure('publicIp', (e && e.message) || '失败')),
      Promise.resolve(getInterfaces()),
      getWifi().catch((e) => failure('wifi', (e && e.message) || '失败')),
      measureLatency(5).catch(() => null)
    ]);
    return {
      ok: true, action: 'overview', checkedAt: Date.now(),
      publicIp: ip, interfaces: nic, wifi, latency
    };
  }

  /**
   * 统一动作入口。
   * @param {string} action 动作名
   * @param {object} payload 参数
   * @returns {Promise<object>} 结果（永不抛异常）
   */
  async function run(action, payload = {}) {
    if (!ACTIONS.includes(action)) return failure(action, '未知网络检测动作');
    const p = payload || {};
    try {
      switch (action) {
        case 'overview': return await getOverview();
        case 'publicIp': return await getPublicIp();
        case 'interfaces': return getInterfaces();
        case 'wifi': return await getWifi();
        case 'speed': {
          const [download, upload, latency] = await Promise.all([
            measureDownload(3).catch(() => ({ text: '不可用', warnings: ['下载测速失败'] })),
            measureUpload(2).catch(() => ({ text: '不可用', warnings: ['上传测速失败'] })),
            measureLatency(8).catch(() => ({ avg: null, targets: [], warnings: ['延迟探测失败'] }))
          ]);
          return { ok: true, action: 'speed', download, upload, latency, checkedAt: Date.now() };
        }
        case 'dns': return await getDns(p.domains);
        case 'traceroute': return await getTraceroute(p.host);
        case 'ports': return await getPorts(p.host, p.ports);
        case 'latency': {
          // 悬浮条用的轻量延迟：单次 TCP 握手，避免 tunneling 全套 measureLatency 的 24 次探测。
          const target = PING_TARGETS[0];
          const probe = await probeTcp(target.host, target.port, TIMEOUT.connect);
          const level = !probe.ok ? 'offline'
            : probe.ms <= 50 ? 'excellent'
              : probe.ms <= 100 ? 'good'
                : probe.ms <= 200 ? 'fair' : 'poor';
          return {
            ok: true, action: 'latency', ms: probe.ok ? probe.ms : null,
            reachable: probe.ok, level, host: target.host, checkedAt: Date.now()
          };
        }
        default: return failure(action, '未知网络检测动作');
      }
    } catch (err) {
      return failure(action, (err && err.message) || '检测失败');
    }
  }

  return { run, ACTIONS, normalizeHost, normalizePorts, bandFromChannel, humanSpeed, decodeBuffer, wifiConnected };
}

module.exports = {
  createNetworkToolService,
  ACTIONS,
  TIMEOUT,
  IP_ENDPOINTS,
  SPEED_ENDPOINTS,
  PING_TARGETS,
  DNS_DOMAINS,
  TRACE_TARGETS,
  DEFAULT_PORTS,
  DOMAIN_RE,
  normalizeHost,
  normalizePorts,
  bandFromChannel,
  humanSpeed,
  decodeBuffer,
  wifiConnected,
  median,
  average
};
