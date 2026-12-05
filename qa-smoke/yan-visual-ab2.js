'use strict';

/**
 * QA 独立取证（第二轮修正）：视觉 A/B 补拍。
 *
 * 修正两处：
 *  1. 桌宠窗内对 #bubble 调用 scrollIntoView 会滚动文档，导致裁剪错位 / 气泡移出视口
 *     → 改为不滚动，直接用 getBoundingClientRect + captureBeyondViewport。
 *  2. 角色页（.app-role）第一次未成功打开，导致 #role-holo / #role-radar 裁剪为空
 *     → 改为先切到手机页再 openApp('role')，并断言 #app-role 可见后再截。
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.YAN_AB2_PORT || 9403);
const UD = path.join(OUT_DIR, `yan-ab2-userdata-${Date.now()}`);
const REPORT_PATH = path.join(OUT_DIR, 'yan-visual-ab2.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[AB2]', ...a);
const report = { startedAt: new Date().toISOString(), shots: {}, data: {} };

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => { try { resolve(JSON.parse(buf)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => { req.destroy(new Error('timeout ' + url)); });
  });
}

class CDP {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 0; this.pending = new Map(); }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', (e) => rej(new Error('ws error ' + (e.message || ''))), { once: true });
    });
    this.ws.addEventListener('message', (m) => {
      let d;
      try { d = JSON.parse(m.data); } catch { return; }
      if (d.id && this.pending.has(d.id)) {
        const { res, rej } = this.pending.get(d.id);
        this.pending.delete(d.id);
        if (d.error) rej(new Error(`${d.error.message} (${d.error.code})`));
        else res(d.result);
      }
    });
    return this;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify(payload));
    });
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

let cdp = null;
let child = null;

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await sleep(250);
  }
  throw new Error(`等待超时：${label}${lastErr ? ' / ' + lastErr.message : ''}`);
}

const listTargets = () => httpJson(`http://127.0.0.1:${PORT}/json/list`);
async function attach(targetId) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  return sessionId;
}
async function evalIn(sessionId, expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) {
    throw new Error('页面求值异常：' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function setAbStyle(sessionId, css) {
  await evalIn(sessionId, `(() => {
    const old = document.getElementById('__yan_ab');
    if (old) old.remove();
    if (!${JSON.stringify(css)}) return true;
    const st = document.createElement('style');
    st.id = '__yan_ab';
    st.textContent = ${JSON.stringify(css)};
    document.head.appendChild(st);
    return true;
  })()`);
  await sleep(350);
}

/** 不滚动文档，直接按元素 rect 裁剪（captureBeyondViewport=true）。 */
async function cropNoScroll(sessionId, selector, file, scale = 3, pad = 8) {
  const rect = await evalIn(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: b.x, y: b.y, w: b.width, h: b.height, vw: window.innerWidth, vh: window.innerHeight, hidden: el.classList.contains('is-hidden') };
  })()`);
  if (!rect) { log('找不到元素', selector); return null; }
  if (rect.w < 2 || rect.h < 2) { log('元素尺寸为 0', selector, JSON.stringify(rect)); return null; }
  const clip = {
    x: Math.max(0, rect.x - pad),
    y: Math.max(0, rect.y - pad),
    width: Math.min(rect.vw - Math.max(0, rect.x - pad), rect.w + pad * 2),
    height: Math.min(rect.vh - Math.max(0, rect.y - pad), rect.h + pad * 2),
    scale: 1
  };
  if (clip.width <= 1 || clip.height <= 1) { log('裁剪区无效', selector, JSON.stringify(clip)); return null; }
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true }, sessionId);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return { file, rect, clip };
}

async function styleOf(sessionId, selector) {
  return evalIn(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
      filter: cs.filter || 'none',
      background: cs.backgroundColor,
      boxShadow: cs.boxShadow.slice(0, 140)
    };
  })()`);
}

async function main() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(UD, { recursive: true });
  const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  child = spawn(electronExe, [ROOT, `--user-data-dir=${UD}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});

  const version = await waitFor(() => httpJson(`http://127.0.0.1:${PORT}/json/version`), 40000, 'CDP');
  cdp = await new CDP(version.webSocketDebuggerUrl).connect();

  const petTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /pet\.html/.test(t.url));
  }, 30000, 'pet.html');
  const P = await attach(petTarget.id);
  await cdp.send('Runtime.enable', {}, P);
  await cdp.send('Page.enable', {}, P);
  await sleep(2500);

  /* ───── 桌宠气泡 A/B（不滚动） ───── */
  const petState = await evalIn(P, `(() => {
    document.documentElement.style.background =
      'linear-gradient(135deg, #2b6cb0 0%, #f6ad55 30%, #ffffff 48%, #48bb78 68%, #e53e3e 100%)';
    const b = document.querySelector('#bubble');
    b.textContent = '已切换到「深空蓝」配色';
    b.classList.remove('is-hidden');
    const r = b.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, vw: window.innerWidth, vh: window.innerHeight, scrollY: window.scrollY };
  })()`);
  report.data.petBubbleRect = petState;
  log('bubble rect', JSON.stringify(petState));
  await sleep(500);

  const BUBBLE_CSS = '.bubble { backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); }';
  await setAbStyle(P, '');
  const a = await cropNoScroll(P, '#bubble', path.join(OUT_DIR, 'yan-ab2-pet-bubble-A-current.png'), 3, 10);
  const sa = await styleOf(P, '#bubble');
  await setAbStyle(P, BUBBLE_CSS);
  const b = await cropNoScroll(P, '#bubble', path.join(OUT_DIR, 'yan-ab2-pet-bubble-B-blur.png'), 3, 10);
  const sb = await styleOf(P, '#bubble');
  await setAbStyle(P, '');
  report.shots['pet-bubble-A'] = a && a.file;
  report.shots['pet-bubble-B'] = b && b.file;
  report.data['pet-bubble'] = { current: sa, withFilter: sb };
  log('bubble A/B', JSON.stringify({ a: sa && sa.backdrop, b: sb && sb.backdrop }));

  // 整窗 A/B（气泡可见版）
  await setAbStyle(P, '');
  const f1 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 220, height: 260, scale: 2 } }, P);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab2-pet-full-A-current.png'), Buffer.from(f1.data, 'base64'));
  await setAbStyle(P, BUBBLE_CSS + '.quick-bar { backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); }');
  const f2 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 220, height: 260, scale: 2 } }, P);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab2-pet-full-B-blur.png'), Buffer.from(f2.data, 'base64'));
  await setAbStyle(P, '');
  report.shots['pet-full-A'] = path.join(OUT_DIR, 'yan-ab2-pet-full-A-current.png');
  report.shots['pet-full-B'] = path.join(OUT_DIR, 'yan-ab2-pet-full-B-blur.png');

  /* ───── 角色页 A/B ───── */
  await evalIn(P, `(async () => { await window.buddyAPI.companionOpen('phone'); return true; })()`);
  const compTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /companion\.html/.test(t.url));
  }, 30000, 'companion.html');
  const S = await attach(compTarget.id);
  await cdp.send('Page.enable', {}, S);
  await cdp.send('Runtime.enable', {}, S);
  await waitFor(async () => evalIn(S, `Boolean(window.__buddyCompanion && window.__buddyCompanion.state())`), 25000, 'state');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 780, deviceScaleFactor: 1, mobile: false }, S);
  await sleep(800);

  await evalIn(S, `window.__buddyCompanion.setTab('phone')`);
  await sleep(400);
  await evalIn(S, `window.__buddyCompanion.openApp('role')`);
  await sleep(1800);
  const roleState = await evalIn(S, `(() => {
    const app = document.querySelector('#app-role');
    const holo = document.querySelector('#role-holo');
    const img = document.querySelector('#role-holo-img');
    const radar = document.querySelector('#role-radar');
    const poly = document.querySelector('#role-radar-poly');
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; };
    return {
      appExists: Boolean(app),
      appHidden: app ? app.classList.contains('is-hidden') : null,
      holo: box(holo), img: box(img), imgSrc: img ? (img.getAttribute('src') || '').slice(0, 60) : null,
      imgFilter: img ? getComputedStyle(img).filter : null,
      radar: box(radar), poly: box(poly),
      polyFilter: poly ? getComputedStyle(poly).filter : null,
      polyFill: poly ? getComputedStyle(poly).fill : null,
      polyStroke: poly ? getComputedStyle(poly).stroke : null
    };
  })()`);
  report.data.roleState = roleState;
  log('role state', JSON.stringify(roleState));

  if (roleState.appExists && roleState.appHidden === false && roleState.holo && roleState.holo.w > 4) {
    const HOLO_CSS = '.app-role .role-holo img { filter: drop-shadow(0 0 12px rgba(77, 226, 255, .55)); }';
    const RADAR_CSS = '.app-role .role-radar-data { filter: drop-shadow(0 0 4px rgba(77, 226, 255, .7)); }';

    await setAbStyle(S, '');
    const ha = await cropNoScroll(S, '#role-holo', path.join(OUT_DIR, 'yan-ab2-role-holo-A-current.png'), 3, 12);
    const hsa = await styleOf(S, '#role-holo-img');
    await setAbStyle(S, HOLO_CSS);
    const hb = await cropNoScroll(S, '#role-holo', path.join(OUT_DIR, 'yan-ab2-role-holo-B-filter.png'), 3, 12);
    const hsb = await styleOf(S, '#role-holo-img');
    await setAbStyle(S, '');
    report.shots['role-holo-A'] = ha && ha.file;
    report.shots['role-holo-B'] = hb && hb.file;
    report.data['role-holo'] = { current: hsa, withFilter: hsb };
    log('holo A/B', JSON.stringify({ a: hsa && hsa.filter, b: hsb && hsb.filter }));

    await setAbStyle(S, '');
    const ra = await cropNoScroll(S, '#role-radar', path.join(OUT_DIR, 'yan-ab2-role-radar-A-current.png'), 3, 12);
    const rsa = await styleOf(S, '#role-radar-poly');
    await setAbStyle(S, RADAR_CSS);
    const rb = await cropNoScroll(S, '#role-radar', path.join(OUT_DIR, 'yan-ab2-role-radar-B-filter.png'), 3, 12);
    const rsb = await styleOf(S, '#role-radar-poly');
    await setAbStyle(S, '');
    report.shots['role-radar-A'] = ra && ra.file;
    report.shots['role-radar-B'] = rb && rb.file;
    report.data['role-radar'] = { current: rsa, withFilter: rsb };
    log('radar A/B', JSON.stringify({ a: rsa && rsa.filter, b: rsb && rsb.filter }));

    await setAbStyle(S, '');
    const rf1 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 420, height: 780, scale: 1 } }, S);
    fs.writeFileSync(path.join(OUT_DIR, 'yan-ab2-role-full-A-current.png'), Buffer.from(rf1.data, 'base64'));
    await setAbStyle(S, HOLO_CSS + RADAR_CSS);
    const rf2 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 420, height: 780, scale: 1 } }, S);
    fs.writeFileSync(path.join(OUT_DIR, 'yan-ab2-role-full-B-filter.png'), Buffer.from(rf2.data, 'base64'));
    await setAbStyle(S, '');
    report.shots['role-full-A'] = path.join(OUT_DIR, 'yan-ab2-role-full-A-current.png');
    report.shots['role-full-B'] = path.join(OUT_DIR, 'yan-ab2-role-full-B-filter.png');
  } else {
    log('角色页未打开，跳过立绘 / 雷达 A/B');
    report.data.roleSkipped = true;
  }

  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
  log('报告：', REPORT_PATH, 'shots=', Object.keys(report.shots).length);
}

main()
  .catch((e) => {
    log('FATAL', e && e.stack ? e.stack : e);
    report.fatal = String(e && e.message ? e.message : e);
    try { fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2)); } catch { /* ignore */ }
    process.exitCode = 1;
  })
  .finally(async () => {
    try { if (cdp) cdp.close(); } catch { /* ignore */ }
    await sleep(300);
    if (child && !child.killed) {
      try { child.kill(); } catch { /* ignore */ }
      await sleep(700);
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    log('Electron 已关闭');
  });
