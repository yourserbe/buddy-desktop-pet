/* Buddy 网络检测工作台 v4.0.0
 * 所有检测由主进程服务执行（execFile 无 shell / 域名端口校验 / 超时降级），
 * 渲染层只通过 buddyAPI.networkToolAction 发动作与受控参数，不直接联网。
 * CSP 为 default-src 'none'：禁止内联 style 与 fetch，动态宽度改走 dataset。
 */
'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const api = window.buddyAPI;

const state = { busy: false, report: {}, tab: 'overview' };

/** ipcMain.handle 经 wrap() 把服务结果包成 { ok, data }，真正数据在 data 里。 */
function unwrap(result) {
  if (!result || typeof result !== 'object') throw new Error('请求失败');
  if (result.ok === false) throw new Error((result.error && result.error.message) || '请求失败');
  return (result.data && typeof result.data === 'object') ? result.data : result;
}
async function call(action, payload = {}) {
  return unwrap(await api.networkToolAction(action, payload));
}

/* ---------- 通用 UI ---------- */
let toastTimer = null;
function toast(message, isError = false) {
  const node = $('#nt-toast');
  if (!node) return;
  node.textContent = String(message || '');
  node.dataset.error = isError ? 'true' : 'false';
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3000);
}

function setBusy(busy) {
  state.busy = Boolean(busy);
  $$('.nt-btn').forEach((button) => { button.disabled = state.busy; });
}

function fmt(value, dash = '—') {
  return (value == null || value === '') ? dash : String(value);
}
function setText(sel, value, dash = '—') {
  const node = $(sel);
  if (node) node.textContent = fmt(value, dash);
}
function setOnline(status) {
  const node = $('#nt-online');
  if (!node) return;
  if (status === true) { node.dataset.online = 'true'; node.textContent = '● 已联网'; }
  else if (status === false) { node.dataset.online = 'false'; node.textContent = '● 离线'; }
  else { node.dataset.online = 'unknown'; node.textContent = '● 未检测'; }
}
function renderDl(sel, pairs) {
  const node = $(sel);
  if (!node) return;
  node.innerHTML = (pairs || [])
    .filter((pair) => pair && pair[1] != null && pair[1] !== '')
    .map(([key, value]) => `<dt>${esc(key)}</dt><dd>${esc(value)}</dd>`)
    .join('');
}
function renderWarnings(sel, warnings) {
  const node = $(sel);
  if (!node) return;
  const list = (Array.isArray(warnings) ? warnings : []).filter(Boolean);
  node.innerHTML = list.map((text) => `<div class="nt-warning">${esc(text)}</div>`).join('');
}
function errorMessage(data, fallback) {
  return (data && data.error && data.error.message) || fallback;
}

/* ---------- 概览 ---------- */
function renderOverview(data) {
  state.report.overview = data;
  const ip = data.publicIp || {};
  setText('#ov-ip', ip.ip || (ip.ok === false ? '获取失败' : ''));
  const location = [ip.country, ip.region, ip.city].filter(Boolean).join(' · ');
  const meta = $('#ov-ip-meta');
  if (meta) meta.textContent = ip.ip ? (location || '已获取出口 IP') : (ip.ok === false ? '公网查询服务暂不可用' : '—');
  renderDl('#ov-ip-detail', [
    ['运营商', ip.isp], ['组织', ip.org], ['ASN', ip.asn], ['时区', ip.timezone],
    ['查询源', ip.source],
    ['经纬度', (ip.lat != null && ip.lon != null) ? `${ip.lat}, ${ip.lon}` : '']
  ]);

  const latency = data.latency || {};
  setText('#ov-latency', latency.avg != null ? `${latency.avg} ms` : '');
  const latencySub = $('#ov-latency-sub');
  if (latencySub) {
    latencySub.textContent = latency.avg != null
      ? `最低 ${fmt(latency.min)} ms · 抖动 ${fmt(latency.jitter)} ms · 丢包 ${fmt(latency.loss)}%`
      : `公共 DNS:53 探测全部失败 · 丢包 ${fmt(latency.loss)}%`;
  }
  const bars = $('#ov-ping-bars');
  if (bars) {
    const targets = Array.isArray(latency.targets) ? latency.targets : [];
    bars.innerHTML = targets.length
      ? targets.map((t) => `<div class="nt-ping-bar"><b>${t.avg == null ? '—' : esc(t.avg)}</b><small>${esc(t.host)}:${esc(t.port)} · 丢包 ${fmt(t.loss)}%</small></div>`).join('')
      : '<p class="nt-empty">暂无延迟采样</p>';
  }
  setOnline(latency.avg != null);

  const wifi = data.wifi || {};
  setText('#ov-wifi', wifi.connected ? (wifi.ssid || '已连接') : (wifi.ok === false ? 'Wi-Fi 信息不可用' : '未连接 Wi-Fi'));
  const wifiSub = $('#ov-wifi-sub');
  if (wifiSub) {
    wifiSub.textContent = wifi.connected
      ? [wifi.band, wifi.signal != null ? `信号 ${wifi.signal}%` : '', wifi.channel ? `信道 ${wifi.channel}` : ''].filter(Boolean).join(' · ')
      : (wifi.ok === false ? '未检测到可用的 WLAN 接口，或 netsh 被安全策略拦截' : '当前可能是有线网络，或无线网卡未连接');
  }

  const nics = data.interfaces || {};
  const items = Array.isArray(nics.items) ? nics.items : [];
  // v4.1.1：优先用主进程按网卡名聚合的适配器数；旧数据回退按 name 去重，
  // 绝不把同一张网卡的 IPv4 + IPv6 两个地址算成两张网卡。
  const adapters = Array.isArray(nics.adapters) ? nics.adapters.filter((a) => !a.internal) : [];
  const active = adapters.length
    ? adapters.map((a) => ({ name: a.name, address: ((a.addresses || []).find((x) => x.address) || {}).address || '' }))
    : Array.from(new Set(items.filter((n) => !n.internal).map((n) => n.name)))
        .map((name) => ({ name, address: ((items.find((n) => n.name === name && !n.internal) || {}).address) || '' }));
  setText('#ov-nic-count', active.length ? `${active.length} 个` : '');
  const nicSub = $('#ov-nic-sub');
  if (nicSub) nicSub.textContent = active.length
    ? active.slice(0, 2).map((n) => `${n.name}: ${n.address}`).join(' / ')
    : '未读取到活动网卡';

  const warnings = [];
  if (ip.ok === false) warnings.push(`公网 IP / 归属地查询失败：${errorMessage(ip, '所有公开端点均不可用')}`);
  if (Array.isArray(ip.warnings)) warnings.push(...ip.warnings.slice(0, 2));
  if (wifi.ok === false) warnings.push(errorMessage(wifi, 'Wi-Fi 信息不可用（可能使用有线网络）'));
  if (Array.isArray(latency.warnings)) warnings.push(...latency.warnings.slice(0, 2));
  renderWarnings('#ov-warnings', warnings);
}

/* ---------- 测速 ---------- */
function renderSpeed(data) {
  state.report.speed = data;
  const down = data.download || {};
  const up = data.upload || {};
  const latency = data.latency || {};
  setText('#sp-down', down.mbps != null ? down.mbps : '');
  setText('#sp-down-mbps', down.text || 'Mbps', 'Mbps');
  setText('#sp-up', up.mbps != null ? up.mbps : '');
  setText('#sp-up-mbps', up.text || 'Mbps', 'Mbps');
  setText('#sp-ping', latency.avg != null ? latency.avg : '');
  setText('#sp-jitter', latency.jitter != null ? latency.jitter : '');
  setText('#sp-loss', latency.loss != null ? latency.loss : '');

  const box = $('#sp-targets');
  if (box) {
    const targets = Array.isArray(latency.targets) ? latency.targets : [];
    box.innerHTML = targets.length
      ? targets.map((t) => `<div class="nt-target"><b>${esc(t.host)}:${esc(t.port)}</b><span>最小 ${fmt(t.min)} ms</span><span>平均 ${fmt(t.avg)} ms</span><span>抖动 ${fmt(t.jitter)} ms</span><span>丢包 ${fmt(t.loss)}%</span></div>`).join('')
      : '<p class="nt-empty">暂无延迟采样数据</p>';
  }
  const warnings = [];
  [['下载', down], ['上传', up]].forEach(([label, part]) => {
    if (Array.isArray(part.warnings)) warnings.push(...part.warnings.slice(0, 2).map((w) => `${label}：${w}`));
  });
  if (Array.isArray(latency.warnings) && latency.warnings.length) warnings.push(...latency.warnings.slice(0, 2));
  else if (latency.avg == null) warnings.push('延迟探测失败，可能暂时无法访问公共 DNS:53 目标');
  renderWarnings('#sp-warnings', warnings);
}

/* ---------- Wi-Fi 详情 ---------- */
function renderWifiTab(wifi, nics) {
  state.report.wifi = wifi;
  state.report.interfaces = nics;
  const connected = Boolean(wifi.connected);
  setText('#wf-ssid', connected ? (wifi.ssid || '已连接') : '未连接 Wi-Fi');
  const signal = $('#wf-signal');
  if (signal) signal.textContent = connected && wifi.signal != null
    ? `${wifi.signal}%${wifi.dbm != null ? ` (≈${wifi.dbm} dBm)` : ''}` : '—';
  const fill = $('#wf-meter-fill');
  if (fill) {
    const level = connected && wifi.signal != null ? Math.round(wifi.signal / 10) : 0;
    fill.dataset.level = String(Math.max(0, Math.min(10, level)));
  }
  const pairs = [
    ['BSSID', wifi.bssid], ['频段', wifi.band], ['信道', wifi.channel],
    ['无线电类型', wifi.radio], ['接收速率', wifi.receiveRate], ['传输速率', wifi.transmitRate],
    ['身份验证', wifi.auth], ['加密', wifi.cipher], ['配置文件', wifi.profile],
    ['默认网关', wifi.gateway], ['DNS', wifi.dns]
  ];
  if (wifi.ok === false) pairs.unshift(['提示', errorMessage(wifi, '未检测到可用的 WLAN 接口，可能使用有线网络')]);
  renderDl('#wf-detail', pairs);

  const items = (nics && Array.isArray(nics.items)) ? nics.items : [];
  const box = $('#wf-nics');
  if (box) {
    box.innerHTML = items.length
      ? items.map((n) => `<div class="nt-nic"><b>${esc(n.name)}</b><span>${esc(n.address)}</span><span>${n.family === 4 ? 'IPv4' : 'IPv6'}${n.internal ? ' · 回环' : ''}</span>${n.mac ? `<span>MAC ${esc(n.mac)}</span>` : ''}</div>`).join('')
      : '<p class="nt-empty">未读取到网卡信息</p>';
  }
}

/* ---------- DNS ---------- */
function renderDns(data) {
  state.report.dns = data;
  const box = $('#dns-list');
  if (!box) return;
  const results = Array.isArray(data.results) ? data.results : [];
  box.innerHTML = results.length
    ? results.map((r) => {
        const ips = [].concat(r.a || [], r.aaaa || []);
        return `<div class="nt-dns-row"><span class="nt-dns-name">${esc(r.domain)}</span>` +
          `<span class="nt-dns-ms ${r.ok ? '' : 'nt-dns-bad'}">${r.ok ? esc(r.ms) + ' ms' : '解析失败'}</span>` +
          `<span class="nt-dns-ip">${esc(ips.length ? ips.join(' · ') : (r.message || '无记录'))}</span></div>`;
      }).join('')
    : `<p class="nt-empty">${esc(errorMessage(data, '暂无解析结果'))}</p>`;
}

/* ---------- 路由追踪 ---------- */
function renderTrace(data) {
  state.report.traceroute = data;
  const box = $('#trace-list');
  if (!box) return;
  if (data.ok === false) {
    box.innerHTML = `<p class="nt-empty">${esc(errorMessage(data, '追踪失败'))}</p>`;
    return;
  }
  const hops = Array.isArray(data.hops) ? data.hops : [];
  box.innerHTML = hops.length
    ? hops.map((h) => {
        const times = Array.isArray(h.times) && h.times.length
          ? h.times.map((t) => `${esc(t)} ms`).join(' / ')
          : (h.avg != null ? `${esc(h.avg)} ms` : '*');
        return `<div class="nt-hop"><span class="nt-hop-index">${esc(h.hop)}</span><span class="nt-hop-ip">${esc(h.ip)}</span><span class="nt-hop-times">${times}</span></div>`;
      }).join('')
    : `<p class="nt-empty">${esc((data.warnings && data.warnings[0]) || '未解析出跳数（可能被防火墙拦截 ICMP，或目标不可达）')}</p>`;
}

/* ---------- 端口 ---------- */
function renderPorts(data) {
  state.report.ports = data;
  const grid = $('#ports-grid');
  const summary = $('#ports-summary');
  if (data.ok === false) {
    if (summary) summary.textContent = errorMessage(data, '端口检测失败');
    if (grid) grid.innerHTML = '';
    return;
  }
  const results = Array.isArray(data.results) ? data.results : [];
  if (summary) summary.textContent = `目标 ${data.host || ''} · 共 ${results.length} 个端口 · ${data.open || 0} 个开放`;
  if (grid) {
    grid.innerHTML = results.map((r) =>
      `<div class="nt-port" data-open="${r.open ? 'true' : 'false'}"><b>${r.open ? '开放' : '关闭'}</b>${esc(r.port)}${r.ms != null ? `<small> · ${esc(r.ms)} ms</small>` : ''}</div>`
    ).join('');
  }
}

/* ---------- 数据加载 ---------- */
async function fetchOverview() { renderOverview(await call('overview')); }
async function fetchSpeed() { renderSpeed(await call('speed')); }
async function fetchWifi() {
  const [wifi, nics] = await Promise.all([call('wifi'), call('interfaces')]);
  renderWifiTab(wifi, nics);
}
function parseDomains(text) {
  return String(text || '').split(/[\s,，;；]+/)
    .map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 8);
}
function parsePorts(text) {
  return String(text || '').split(/[\s,，;；]+/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 65535)
    .slice(0, 32);
}
async function fetchDns() {
  const input = $('#dns-input');
  const domains = parseDomains(input ? input.value : '');
  renderDns(await call('dns', domains.length ? { domains } : {}));
}
async function fetchTrace() {
  const input = $('#trace-input');
  const host = input ? input.value.trim() : '';
  renderTrace(await call('traceroute', host ? { host } : {}));
}
async function fetchPorts() {
  const hostInput = $('#ports-host');
  const portsInput = $('#ports-list');
  const host = hostInput ? hostInput.value.trim() : '';
  const ports = parsePorts(portsInput ? portsInput.value : '');
  renderPorts(await call('ports', { ...(host ? { host } : {}), ...(ports.length ? { ports } : {}) }));
}

const REFRESH = Object.freeze({
  overview: { label: '网络概览', fn: fetchOverview },
  speed: { label: '网速测速', fn: fetchSpeed },
  wifi: { label: 'Wi-Fi 详情', fn: fetchWifi },
  dns: { label: 'DNS 解析', fn: fetchDns },
  trace: { label: '路由追踪', fn: fetchTrace },
  ports: { label: '端口检测', fn: fetchPorts }
});

async function runOne(key) {
  const entry = REFRESH[key];
  if (!entry) return;
  if (state.busy) { toast('正在检测中，请稍候…'); return; }
  setBusy(true);
  try {
    await entry.fn();
    toast(`${entry.label} 已完成`);
  } catch (err) {
    toast(`${entry.label}：${(err && err.message) || '检测失败'}`, true);
  } finally {
    setBusy(false);
  }
}

async function runAll() {
  if (state.busy) { toast('正在检测中，请稍候…'); return; }
  setBusy(true);
  toast('全面检测进行中，测速与路由追踪可能需要 1 分钟左右…');
  const failures = [];
  const steps = [
    ['概览', fetchOverview], ['测速', fetchSpeed], ['Wi-Fi', fetchWifi],
    ['DNS', fetchDns], ['路由', fetchTrace], ['端口', fetchPorts]
  ];
  for (const [label, fn] of steps) {
    try { await fn(); }
    catch (err) { failures.push(`${label}: ${(err && err.message) || '失败'}`); }
  }
  setBusy(false);
  toast(failures.length ? `全面检测完成，${failures.length} 项未成功` : '全面检测完成，报告已生成', failures.length > 0);
}

/* ---------- 导出报告（走主进程写盘，绕开 CSP 对 blob 下载的限制） ---------- */
function buildReport() {
  const lines = ['# Buddy 网络检测报告', ''];
  lines.push(`- 生成时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`);
  lines.push('- 说明：所有检测在本机完成，结果仅本地展示，未上传。');
  lines.push('');

  const overview = state.report.overview;
  if (overview) {
    const ip = overview.publicIp || {};
    const latency = overview.latency || {};
    const wifi = overview.wifi || {};
    lines.push('## 网络概览', '');
    lines.push(`- 出口公网 IP：${fmt(ip.ip)}`);
    lines.push(`- 归属地：${[ip.country, ip.region, ip.city].filter(Boolean).join(' · ') || '—'}`);
    lines.push(`- 运营商 / ASN：${fmt(ip.isp)} / ${fmt(ip.asn)}`);
    lines.push(`- 平均延迟 / 抖动 / 丢包：${fmt(latency.avg)} ms / ${fmt(latency.jitter)} ms / ${fmt(latency.loss)}%`);
    lines.push(`- 当前 Wi-Fi：${wifi.connected ? fmt(wifi.ssid) : '未连接'}（${fmt(wifi.band)} 信号 ${fmt(wifi.signal)}%）`);
    lines.push('');
  }
  const speed = state.report.speed;
  if (speed) {
    const d = speed.download || {}, u = speed.upload || {}, l = speed.latency || {};
    lines.push('## 测速', '');
    lines.push(`- 下载：${fmt(d.mbps)} Mbps（${fmt(d.text)}）`);
    lines.push(`- 上传：${fmt(u.mbps)} Mbps（${fmt(u.text)}）`);
    lines.push(`- 延迟 / 抖动 / 丢包：${fmt(l.avg)} ms / ${fmt(l.jitter)} ms / ${fmt(l.loss)}%`);
    lines.push('');
  }
  const dns = state.report.dns;
  if (dns && Array.isArray(dns.results)) {
    lines.push('## DNS 解析', '');
    for (const r of dns.results) {
      const ips = [].concat(r.a || [], r.aaaa || []).join(' · ');
      lines.push(`- ${r.domain}：${r.ok ? `${r.ms} ms` : '失败'} ${ips || (r.message || '')}`);
    }
    lines.push('');
  }
  const trace = state.report.traceroute;
  if (trace && Array.isArray(trace.hops) && trace.hops.length) {
    lines.push(`## 路由追踪（${fmt(trace.host)}）`, '');
    for (const h of trace.hops) lines.push(`- ${h.hop}. ${h.ip} ${(h.times || []).map((t) => `${t}ms`).join(' / ')}`);
    lines.push('');
  }
  const ports = state.report.ports;
  if (ports && Array.isArray(ports.results)) {
    lines.push(`## 端口连通性（${fmt(ports.host)}）`, '');
    lines.push(`- 开放 ${fmt(ports.open)} / ${ports.results.length}`);
    lines.push(`- 明细：${ports.results.map((r) => `${r.port}${r.open ? '✓' : '✕'}`).join('  ')}`);
    lines.push('');
  }
  if (lines.length <= 5) lines.push('> 尚未执行任何检测，请先点击「一键全面检测」或各分区的刷新按钮。');
  return lines.join('\n');
}

async function exportReport() {
  if (state.busy) { toast('正在检测中，请稍候…'); return; }
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  try {
    const result = unwrap(await api.reqExport(`网络检测报告-${stamp}`, buildReport()));
    toast(`报告已保存：${(result && (result.name || result.path)) || '文档目录'}`);
  } catch (err) {
    toast(`导出失败：${(err && err.message) || '请稍后重试'}`, true);
  }
}

/* ---------- 标签与事件绑定 ---------- */
function switchTab(tab) {
  if (!REFRESH[tab]) return;
  state.tab = tab;
  $$('.nt-nav-item').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
  $$('.nt-panel').forEach((p) => p.classList.toggle('is-active', p.dataset.panel === tab));
}

function bind() {
  $$('.nt-nav-item').forEach((button) => {
    button.addEventListener('click', () => switchTab(button.dataset.tab));
  });
  $$('.nt-refresh').forEach((button) => {
    button.addEventListener('click', () => runOne(button.dataset.action));
  });
  $('#nt-run-all')?.addEventListener('click', runAll);
  $('#nt-export')?.addEventListener('click', exportReport);

  $('#dns-add')?.addEventListener('click', () => runOne('dns'));
  $('#dns-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') runOne('dns'); });

  const traceInput = $('#trace-input');
  $$('.nt-quick button[data-trace]').forEach((button) => {
    button.addEventListener('click', () => {
      if (traceInput) traceInput.value = button.dataset.trace;
      runOne('trace');
    });
  });
  traceInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') runOne('trace'); });

  [$('#ports-host'), $('#ports-list')].forEach((input) => {
    input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') runOne('ports'); });
  });

  const bar = $('.ui-winbar');
  if (bar && api && typeof api.companionAction === 'function') {
    const ctl = (action) => {
      const result = api.companionAction(action, { target: bar.dataset.win });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    };
    bar.querySelector('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
    bar.querySelector('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
    bar.querySelector('.ui-win-close')?.addEventListener('click', () => window.close());
  }
}

function init() {
  bind();
  setOnline('unknown');
  runOne('overview');
}

init();
