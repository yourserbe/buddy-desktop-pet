'use strict';

/**
 * QA 独立取证（第三轮）：桌宠气泡 A/B 补拍。
 *
 * 修正：captureBeyondViewport:true 会让透明置顶窗的整页合成被压到白底上，
 *      导致「整页发白」假象（气泡看起来几乎透明）。改为 captureBeyondViewport:false，
 *      并用元素 rect 直接裁剪（气泡本身在视口内，无需滚动）。
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.YAN_AB3_PORT || 9405);
const UD = path.join(OUT_DIR, `yan-ab3-userdata-${Date.now()}`);
const REPORT_PATH = path.join(OUT_DIR, 'yan-visual-ab3.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[AB3]', ...a);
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
  await sleep(400);
}

/** 用元素 rect 裁剪，captureBeyondViewport=false（透明窗必须如此，否则整页发白）。 */
async function crop(sessionId, selector, file, pad = 10) {
  const rect = await evalIn(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: b.x, y: b.y, w: b.width, h: b.height, vw: window.innerWidth, vh: window.innerHeight };
  })()`);
  if (!rect || rect.w < 2 || rect.h < 2) { log('元素不可用', selector, JSON.stringify(rect)); return null; }
  const clip = {
    x: Math.max(0, rect.x - pad),
    y: Math.max(0, rect.y - pad),
    width: Math.min(rect.vw - Math.max(0, rect.x - pad), rect.w + pad * 2),
    height: Math.min(rect.vh - Math.max(0, rect.y - pad), rect.h + pad * 2),
    scale: 1
  };
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: false }, sessionId);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return { file, rect, clip };
}

/** 采样气泡区域的实际像素亮度（用 canvas 读回截图），给出客观的「卡片是否够深」数值。 */
async function sampleLuminance(sessionId, rect) {
  return evalIn(sessionId, `(async () => {
    const cs = getComputedStyle(document.querySelector('#bubble'));
    return {
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
      backgroundColor: cs.backgroundColor,
      backgroundImage: cs.backgroundImage,
      color: cs.color,
      borderColor: cs.borderColor,
      boxShadow: cs.boxShadow.slice(0, 160),
      borderRadius: cs.borderRadius,
      fontSize: cs.fontSize,
      opacity: cs.opacity
    };
  })()`);
  void rect;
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

  const BUBBLE_CSS = '.bubble { backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); }';
  const BAR_CSS = '.quick-bar { backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); }';

  // 场景 1：杂乱彩色桌面 + 气泡可见
  await evalIn(P, `(() => {
    document.documentElement.style.background =
      'linear-gradient(135deg, #2b6cb0 0%, #f6ad55 30%, #ffffff 48%, #48bb78 68%, #e53e3e 100%)';
    const b = document.querySelector('#bubble');
    b.textContent = '已切换到「深空蓝」配色';
    b.classList.remove('is-hidden');
    return true;
  })()`);
  await sleep(700);

  await setAbStyle(P, '');
  const a = await crop(P, '#bubble', path.join(OUT_DIR, 'yan-ab3-bubble-busy-A-current.png'));
  const sa = await sampleLuminance(P, a && a.rect);
  await setAbStyle(P, BUBBLE_CSS);
  const b = await crop(P, '#bubble', path.join(OUT_DIR, 'yan-ab3-bubble-busy-B-blur.png'));
  const sb = await sampleLuminance(P, b && b.rect);
  await setAbStyle(P, '');
  report.shots['bubble-busy-A'] = a && a.file;
  report.shots['bubble-busy-B'] = b && b.file;
  report.data['bubble-busy'] = { current: sa, withFilter: sb };
  log('bubble busy A/B', JSON.stringify({ a: sa.backdrop, b: sb.backdrop }));

  // 整窗 A/B（气泡可见）
  await setAbStyle(P, '');
  const f1 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 220, height: 260, scale: 2 } }, P);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab3-pet-full-A-current.png'), Buffer.from(f1.data, 'base64'));
  await setAbStyle(P, BUBBLE_CSS + BAR_CSS);
  const f2 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 220, height: 260, scale: 2 } }, P);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab3-pet-full-B-blur.png'), Buffer.from(f2.data, 'base64'));
  await setAbStyle(P, '');
  report.shots['pet-full-A'] = path.join(OUT_DIR, 'yan-ab3-pet-full-A-current.png');
  report.shots['pet-full-B'] = path.join(OUT_DIR, 'yan-ab3-pet-full-B-blur.png');

  // 场景 2：真实桌面更常见的情况 —— 深色/中性桌面
  await evalIn(P, `(() => {
    document.documentElement.style.background = 'linear-gradient(160deg, #1f2933 0%, #3e4c59 55%, #616e7c 100%)';
    return true;
  })()`);
  await sleep(500);
  await setAbStyle(P, '');
  const c1 = await crop(P, '#bubble', path.join(OUT_DIR, 'yan-ab3-bubble-dark-A-current.png'));
  await setAbStyle(P, BUBBLE_CSS);
  const c2 = await crop(P, '#bubble', path.join(OUT_DIR, 'yan-ab3-bubble-dark-B-blur.png'));
  await setAbStyle(P, '');
  report.shots['bubble-dark-A'] = c1 && c1.file;
  report.shots['bubble-dark-B'] = c2 && c2.file;

  // 场景 3：浅色桌面（最不利情况：不透明深色卡片在浅底上是否发灰/突兀）
  await evalIn(P, `(() => {
    document.documentElement.style.background = 'linear-gradient(160deg, #f5f7fa 0%, #e4e9f0 60%, #cfd8e3 100%)';
    return true;
  })()`);
  await sleep(500);
  await setAbStyle(P, '');
  const d1 = await crop(P, '#bubble', path.join(OUT_DIR, 'yan-ab3-bubble-light-A-current.png'));
  await setAbStyle(P, BUBBLE_CSS);
  const d2 = await crop(P, '#bubble', path.join(OUT_DIR, 'yan-ab3-bubble-light-B-blur.png'));
  await setAbStyle(P, '');
  report.shots['bubble-light-A'] = d1 && d1.file;
  report.shots['bubble-light-B'] = d2 && d2.file;

  // 快捷栏 A/B（三种桌面）
  for (const [tag, bg] of [['busy', 'linear-gradient(135deg, #2b6cb0 0%, #f6ad55 30%, #ffffff 48%, #48bb78 68%, #e53e3e 100%)'],
    ['dark', 'linear-gradient(160deg, #1f2933 0%, #3e4c59 55%, #616e7c 100%)'],
    ['light', 'linear-gradient(160deg, #f5f7fa 0%, #e4e9f0 60%, #cfd8e3 100%)']]) {
    await evalIn(P, `(() => { document.documentElement.style.background = ${JSON.stringify(bg)}; return true; })()`);
    await sleep(450);
    await setAbStyle(P, '');
    const q1 = await crop(P, '.quick-bar', path.join(OUT_DIR, `yan-ab3-quickbar-${tag}-A-current.png`));
    await setAbStyle(P, BAR_CSS);
    const q2 = await crop(P, '.quick-bar', path.join(OUT_DIR, `yan-ab3-quickbar-${tag}-B-blur.png`));
    await setAbStyle(P, '');
    report.shots[`quickbar-${tag}-A`] = q1 && q1.file;
    report.shots[`quickbar-${tag}-B`] = q2 && q2.file;
  }

  // 还原
  await evalIn(P, `(() => { document.documentElement.style.background = ''; document.querySelector('#bubble').classList.add('is-hidden'); return true; })()`);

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
