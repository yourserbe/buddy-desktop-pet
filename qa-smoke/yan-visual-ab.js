'use strict';

/**
 * QA 独立取证：视觉观感 A/B 渲染。
 *
 * 目的：team-lead 要求把「可见观感变化」单列验收。本轮共移除 8 处滤镜，
 *      需要逐项判断「去掉毛玻璃 / 投影后是否变丑、层次是否丢失、是否像半成品」。
 *
 * 方法：对同一份当前 DOM，用 CDP 在**运行期**注入一段 <style> 把基线滤镜原样加回去，
 *      然后对同一元素各截一张 3× 裁剪图 —— A = 当前实现，B = 还原滤镜。
 *      这样把「滤镜」这一唯一变量隔离出来做 A/B。
 *      **只改运行期 DOM，不修改任何项目源码文件。**
 *
 * 基线声明来源（已核实）：
 *   pet.css        .bubble      backdrop-filter: blur(12px)        ← dist-v3.6.0
 *   pet.css        .quick-bar   backdrop-filter: blur(14px)        ← dist-v3.6.0
 *   companion.css  .widget      backdrop-filter: blur(16px)        ← dist-v3.6.0
 *   companion.css  .phone-dock  backdrop-filter: blur(10px)        ← dist-v3.6.0
 *   pvp-ui.css     .pvp-launcher backdrop-filter: blur(14px)       ← dist-v3.6.0-ui
 *   companion.css  .bag-item    filter: drop-shadow(0 2px 2px rgba(0,0,0,.6))        ← dist-v3.6.0
 *   companion.css  .app-role .role-holo img     filter: drop-shadow(0 0 12px rgba(77,226,255,.55))
 *   companion.css  .app-role .role-radar-data   filter: drop-shadow(0 0 4px rgba(77,226,255,.7))
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.YAN_AB_PORT || 9401);
const UD = path.join(OUT_DIR, `yan-ab-userdata-${Date.now()}`);
const REPORT_PATH = path.join(OUT_DIR, 'yan-visual-ab.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[AB]', ...a);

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

/** 注入 / 移除 A/B 用的运行期样式（仅取证）。 */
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

/** 截取某元素的 3× 裁剪图。 */
async function cropElement(sessionId, selector, file, scale = 3, pad = 8) {
  const rect = await evalIn(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const b = el.getBoundingClientRect();
    return { x: b.x, y: b.y, w: b.width, h: b.height, vw: window.innerWidth, vh: window.innerHeight };
  })()`);
  if (!rect) { log('找不到元素', selector); return null; }
  await sleep(300);
  const clip = {
    x: Math.max(0, rect.x - pad),
    y: Math.max(0, rect.y - pad),
    width: Math.min(rect.vw - Math.max(0, rect.x - pad), rect.w + pad * 2),
    height: Math.min(rect.vh - Math.max(0, rect.y - pad), rect.h + pad * 2),
    scale: 1
  };
  if (clip.width <= 1 || clip.height <= 1) { log('裁剪区无效', selector, JSON.stringify(clip)); return null; }
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: false }, sessionId);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return { file, rect, clip };
}

/** 采样元素的计算样式（用于报告里给出客观数值）。 */
async function styleOf(sessionId, selector) {
  return evalIn(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
      filter: cs.filter || 'none',
      background: cs.backgroundColor,
      backgroundImage: cs.backgroundImage.slice(0, 120),
      boxShadow: cs.boxShadow.slice(0, 160),
      border: cs.border,
      borderRadius: cs.borderRadius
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

  /* ───── 桌宠窗：把页面底色临时设为杂乱桌面，让 backdrop-filter 有东西可模糊 ───── */
  await evalIn(P, `(() => {
    document.documentElement.style.background =
      'linear-gradient(135deg, #2b6cb0 0%, #f6ad55 30%, #ffffff 48%, #48bb78 68%, #e53e3e 100%)';
    const b = document.querySelector('#bubble');
    b.textContent = '已切换到「深空蓝」配色';
    b.classList.remove('is-hidden');
    return true;
  })()`);
  await sleep(600);

  const PET_AB = {
    bubble: '.bubble { backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); }',
    quickbar: '.quick-bar { backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); }'
  };

  for (const [key, css] of Object.entries(PET_AB)) {
    const selector = key === 'bubble' ? '#bubble' : '.quick-bar';
    await setAbStyle(P, '');
    const a = await cropElement(P, selector, path.join(OUT_DIR, `yan-ab-pet-${key}-A-current.png`));
    const sa = await styleOf(P, selector);
    await setAbStyle(P, css);
    const b = await cropElement(P, selector, path.join(OUT_DIR, `yan-ab-pet-${key}-B-blur.png`));
    const sb = await styleOf(P, selector);
    await setAbStyle(P, '');
    report.shots[`pet-${key}-A`] = a && a.file;
    report.shots[`pet-${key}-B`] = b && b.file;
    report.data[`pet-${key}`] = { selector, current: sa, withFilter: sb };
    log(`pet ${key}`, JSON.stringify({ a: sa && sa.backdrop, b: sb && sb.backdrop }));
  }

  // 桌宠整窗 A/B（1×，便于看整体协调性）
  await setAbStyle(P, '');
  const full = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 220, height: 260, scale: 2 } }, P);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab-pet-full-A-current.png'), Buffer.from(full.data, 'base64'));
  await setAbStyle(P, PET_AB.bubble + PET_AB.quickbar);
  const full2 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 220, height: 260, scale: 2 } }, P);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab-pet-full-B-blur.png'), Buffer.from(full2.data, 'base64'));
  await setAbStyle(P, '');
  report.shots['pet-full-A'] = path.join(OUT_DIR, 'yan-ab-pet-full-A-current.png');
  report.shots['pet-full-B'] = path.join(OUT_DIR, 'yan-ab-pet-full-B-blur.png');

  /* ───── 陪伴中心 ───── */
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

  // 签到领物品，让 .bag-item 有内容
  await evalIn(S, `window.__buddyCompanion.setTab('bag')`);
  await sleep(400);
  for (let i = 0; i < 4; i += 1) {
    await evalIn(S, `(() => { const b = document.querySelector('#btn-checkin'); if (b) b.click(); return true; })()`);
    await sleep(900);
    const got = await evalIn(S, `window.__buddyCompanion.state().items.length`);
    if (got >= 2) break;
  }

  const COMP_AB = {
    widget: { sel: '.widget', css: '.widget { backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px); }' },
    dock: { sel: '.phone-dock', css: '.phone-dock { backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px); }' },
    launcher: { sel: '#pvp-launcher', css: '.pvp-launcher { backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); }' },
    bagitem: { sel: '#bag-grid .bag-slot.has-item .bag-item', css: '.bag-item { filter: drop-shadow(0 2px 2px rgba(0,0,0,.6)); }' }
  };

  // 手机首页三件（widget / dock / launcher）
  await evalIn(S, `(() => { window.__buddyCompanion.setTab('phone'); const g = document.querySelector('.phone-grid-wrap'); if (g) g.scrollTop = 0; return true; })()`);
  await sleep(600);
  for (const key of ['widget', 'dock', 'launcher']) {
    const { sel, css } = COMP_AB[key];
    await setAbStyle(S, '');
    const a = await cropElement(S, sel, path.join(OUT_DIR, `yan-ab-comp-${key}-A-current.png`));
    const sa = await styleOf(S, sel);
    await setAbStyle(S, css);
    const b = await cropElement(S, sel, path.join(OUT_DIR, `yan-ab-comp-${key}-B-filter.png`));
    const sb = await styleOf(S, sel);
    await setAbStyle(S, '');
    report.shots[`comp-${key}-A`] = a && a.file;
    report.shots[`comp-${key}-B`] = b && b.file;
    report.data[`comp-${key}`] = { selector: sel, current: sa, withFilter: sb };
    log(`comp ${key}`, JSON.stringify({ a: sa && sa.backdrop, b: sb && sb.backdrop }));
  }

  // 背包格子（drop-shadow）
  await evalIn(S, `window.__buddyCompanion.setTab('bag')`);
  await sleep(500);
  {
    const { sel, css } = COMP_AB.bagitem;
    await setAbStyle(S, '');
    const a = await cropElement(S, sel, path.join(OUT_DIR, 'yan-ab-comp-bagitem-A-current.png'), 4, 10);
    const sa = await styleOf(S, sel);
    await setAbStyle(S, css);
    const b = await cropElement(S, sel, path.join(OUT_DIR, 'yan-ab-comp-bagitem-B-filter.png'), 4, 10);
    const sb = await styleOf(S, sel);
    await setAbStyle(S, '');
    report.shots['comp-bagitem-A'] = a && a.file;
    report.shots['comp-bagitem-B'] = b && b.file;
    report.data['comp-bagitem'] = { selector: sel, current: sa, withFilter: sb };
    log('comp bagitem', JSON.stringify({ a: sa && sa.filter, b: sb && sb.filter }));
  }

  // 角色页：立绘 + 雷达
  await evalIn(S, `window.__buddyCompanion.openApp('role')`);
  await sleep(1500);
  const ROLE_AB = {
    holo: { sel: '#role-holo', css: '.app-role .role-holo img { filter: drop-shadow(0 0 12px rgba(77, 226, 255, .55)); }' },
    radar: { sel: '#role-radar', css: '.app-role .role-radar-data { filter: drop-shadow(0 0 4px rgba(77, 226, 255, .7)); }' }
  };
  for (const key of ['holo', 'radar']) {
    const { sel, css } = ROLE_AB[key];
    await setAbStyle(S, '');
    const a = await cropElement(S, sel, path.join(OUT_DIR, `yan-ab-role-${key}-A-current.png`), 3, 10);
    const sa = await styleOf(S, key === 'holo' ? '#role-holo-img' : '#role-radar-poly');
    await setAbStyle(S, css);
    const b = await cropElement(S, sel, path.join(OUT_DIR, `yan-ab-role-${key}-B-filter.png`), 3, 10);
    const sb = await styleOf(S, key === 'holo' ? '#role-holo-img' : '#role-radar-poly');
    await setAbStyle(S, '');
    report.shots[`role-${key}-A`] = a && a.file;
    report.shots[`role-${key}-B`] = b && b.file;
    report.data[`role-${key}`] = { selector: sel, current: sa, withFilter: sb };
    log(`role ${key}`, JSON.stringify({ a: sa && sa.filter, b: sb && sb.filter }));
  }

  // 角色页整页 A/B
  await setAbStyle(S, '');
  const rf = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 420, height: 780, scale: 1 } }, S);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab-role-full-A-current.png'), Buffer.from(rf.data, 'base64'));
  await setAbStyle(S, ROLE_AB.holo.css + ROLE_AB.radar.css);
  const rf2 = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 420, height: 780, scale: 1 } }, S);
  fs.writeFileSync(path.join(OUT_DIR, 'yan-ab-role-full-B-filter.png'), Buffer.from(rf2.data, 'base64'));
  await setAbStyle(S, '');
  report.shots['role-full-A'] = path.join(OUT_DIR, 'yan-ab-role-full-A-current.png');
  report.shots['role-full-B'] = path.join(OUT_DIR, 'yan-ab-role-full-B-filter.png');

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
