'use strict';

/**
 * QA 独立取证（第四轮）：桌宠气泡 / 快捷栏 A/B 补拍（确定性版本）。
 *
 * 根因定位：前两轮气泡「发白 / 不可见」不是产品缺陷，而是 QA 工具问题 ——
 *   `.bubble` 有 `transition: opacity .25s`，且 pet.js 启动时会 showBubble(欢迎语) 并挂
 *   `bubbleTimer = setTimeout(() => bubble.classList.add('is-hidden'), 时长)`。
 *   QA 手动 remove('is-hidden') 后，那个遗留的隐藏定时器仍会到点把气泡收起来，
 *   于是截图落在淡出过程 / 已隐藏态。yan-verify.js 里气泡是晚很多才显示的，所以没踩到。
 *
 * 修正：① 等启动欢迎气泡的隐藏定时器先跑完（6s）；
 *      ② 运行期把气泡 opacity/transform/transition 钉死为终态（仅取证，不改源码文件）；
 *      ③ 每次截图前后都断言 computed opacity === '1' 且文本未被换掉。
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.YAN_AB4_PORT || 9407);
const UD = path.join(OUT_DIR, `yan-ab4-userdata-${Date.now()}`);
const REPORT_PATH = path.join(OUT_DIR, 'yan-visual-ab4.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[AB4]', ...a);
const report = { startedAt: new Date().toISOString(), shots: {}, data: {}, assertions: [] };

function assert(name, ok, detail) {
  report.assertions.push({ name, ok: Boolean(ok), detail: detail === undefined ? null : detail });
  log(ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail));
}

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

const bubbleState = (S) => evalIn(S, `(() => {
  const b = document.querySelector('#bubble');
  const cs = getComputedStyle(b);
  return {
    text: b.textContent,
    hidden: b.classList.contains('is-hidden'),
    opacity: cs.opacity,
    transform: cs.transform,
    backdrop: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
    backgroundColor: cs.backgroundColor,
    backgroundImage: cs.backgroundImage.slice(0, 130),
    color: cs.color,
    borderColor: cs.borderColor,
    boxShadow: cs.boxShadow.slice(0, 150),
    glassSolid: getComputedStyle(document.documentElement).getPropertyValue('--glass-solid').trim()
  };
})()`);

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

  // ① 等启动欢迎气泡的隐藏定时器跑完
  log('等待启动欢迎气泡定时器结束…');
  await sleep(7000);

  const BUBBLE_CSS = '.bubble { backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); }';
  const BAR_CSS = '.quick-bar { backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); }';
  const TEXT = '已切换到「深空蓝」配色';

  const BACKGROUNDS = {
    busy: 'linear-gradient(135deg, #2b6cb0 0%, #f6ad55 30%, #ffffff 48%, #48bb78 68%, #e53e3e 100%)',
    dark: 'linear-gradient(160deg, #1f2933 0%, #3e4c59 55%, #616e7c 100%)',
    light: 'linear-gradient(160deg, #f5f7fa 0%, #e4e9f0 60%, #cfd8e3 100%)'
  };

  for (const [tag, bg] of Object.entries(BACKGROUNDS)) {
    // ② 钉死终态（仅运行期，不改源码文件）
    await evalIn(P, `(() => {
      document.documentElement.style.background = ${JSON.stringify(bg)};
      const b = document.querySelector('#bubble');
      b.textContent = ${JSON.stringify(TEXT)};
      b.classList.remove('is-hidden');
      b.style.transition = 'none';
      b.style.opacity = '1';
      b.style.transform = 'none';
      return true;
    })()`);
    await sleep(500);

    // A = 当前实现
    await setAbStyle(P, '');
    const beforeA = await bubbleState(P);
    const a = await crop(P, '#bubble', path.join(OUT_DIR, `yan-ab4-bubble-${tag}-A-current.png`));
    const afterA = await bubbleState(P);
    assert(`[${tag}] A 截图前后气泡均完全可见且文本未被换掉`,
      beforeA.opacity === '1' && afterA.opacity === '1' && afterA.text === TEXT && !afterA.hidden && beforeA.backdrop === 'none',
      { before: beforeA, after: afterA });

    // B = 还原毛玻璃
    await setAbStyle(P, BUBBLE_CSS);
    const beforeB = await bubbleState(P);
    const b = await crop(P, '#bubble', path.join(OUT_DIR, `yan-ab4-bubble-${tag}-B-blur.png`));
    const afterB = await bubbleState(P);
    assert(`[${tag}] B 截图前后气泡均完全可见且滤镜已生效`,
      beforeB.opacity === '1' && afterB.opacity === '1' && afterB.text === TEXT && beforeB.backdrop === 'blur(12px)',
      { before: beforeB, after: afterB });

    await setAbStyle(P, '');
    report.shots[`bubble-${tag}-A`] = a && a.file;
    report.shots[`bubble-${tag}-B`] = b && b.file;
    report.data[`bubble-${tag}`] = { A: beforeA, B: beforeB };

    // 快捷栏（始终可见，无定时器问题）
    await setAbStyle(P, '');
    const q1 = await crop(P, '.quick-bar', path.join(OUT_DIR, `yan-ab4-quickbar-${tag}-A-current.png`));
    await setAbStyle(P, BAR_CSS);
    const q2 = await crop(P, '.quick-bar', path.join(OUT_DIR, `yan-ab4-quickbar-${tag}-B-blur.png`));
    await setAbStyle(P, '');
    report.shots[`quickbar-${tag}-A`] = q1 && q1.file;
    report.shots[`quickbar-${tag}-B`] = q2 && q2.file;
  }

  // 整窗 A/B（busy 桌面，气泡可见）
  await evalIn(P, `(() => {
    document.documentElement.style.background = ${JSON.stringify(BACKGROUNDS.busy)};
    const b = document.querySelector('#bubble');
    b.textContent = ${JSON.stringify(TEXT)};
    b.classList.remove('is-hidden');
    b.style.transition = 'none';
    b.style.opacity = '1';
    b.style.transform = 'none';
    return true;
  })()`);
  await sleep(500);
  await setAbStyle(P, '');
  const f1 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 220, height: 260, scale: 2 } }, P);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab4-pet-full-A-current.png'), Buffer.from(f1.data, 'base64'));
  const stFull = await bubbleState(P);
  assert('整窗 A 截图时气泡完全可见', stFull.opacity === '1' && stFull.text === TEXT && !stFull.hidden, stFull);
  await setAbStyle(P, BUBBLE_CSS + BAR_CSS);
  const f2 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 220, height: 260, scale: 2 } }, P);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab4-pet-full-B-blur.png'), Buffer.from(f2.data, 'base64'));
  await setAbStyle(P, '');
  report.shots['pet-full-A'] = path.join(OUT_DIR, 'yan-ab4-pet-full-A-current.png');
  report.shots['pet-full-B'] = path.join(OUT_DIR, 'yan-ab4-pet-full-B-blur.png');

  report.finishedAt = new Date().toISOString();
  report.summary = { total: report.assertions.length, failed: report.assertions.filter((x) => !x.ok).length };
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
  log('报告：', REPORT_PATH, JSON.stringify(report.summary), 'shots=', Object.keys(report.shots).length);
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
