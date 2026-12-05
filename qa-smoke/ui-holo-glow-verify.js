'use strict';

/**
 * 角色立绘轮廓辉光 A/B 取证脚本（仅取证，不修改项目源码 / 项目测试）。
 *
 * 用法：
 *   node qa-smoke/ui-holo-glow-verify.js before   # 改动前（当前磁盘 CSS）
 *   node qa-smoke/ui-holo-glow-verify.js after    # 改动后
 *
 * 每个标签产出（420×780 与 380×640 各一套）：
 *   ui-holo-<tag>-current-<vp>.png      磁盘上的当前实现（整窗）
 *   ui-holo-<tag>-current-zoom-<vp>.png  立绘舱 2× 放大
 *   ui-holo-<tag>-refdrop-<vp>.png      运行期注入 <style> 还原基线 filter: drop-shadow（整窗）
 *   ui-holo-<tag>-refdrop-zoom-<vp>.png 同上 2× 放大
 *
 * 「还原 drop-shadow」只走运行期注入，绝不写回源码。
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const TAG = String(process.argv[2] || 'before').replace(/[^a-z0-9-]/gi, '');
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.UI_CDP_PORT || 9399);
const UD = path.join(OUT_DIR, `ui-holo-userdata-${Date.now()}`);
const REPORT_PATH = path.join(OUT_DIR, `ui-holo-${TAG}-report.json`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[HOLO]', ...a);

const report = { tag: TAG, startedAt: new Date().toISOString(), port: PORT, userDataDir: UD, phases: {}, assertions: [], shots: {} };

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
    req.setTimeout(4000, () => { req.destroy(new Error('timeout ' + url)); });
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

async function listTargets() { return httpJson(`http://127.0.0.1:${PORT}/json/list`); }

async function attach(targetId) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  return sessionId;
}

async function evalIn(sessionId, expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
  if (r.exceptionDetails) {
    throw new Error('页面求值异常：' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function applyViewport(sessionId, w, h) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, sessionId);
  await sleep(600);
  return evalIn(sessionId, '({w: window.innerWidth, h: window.innerHeight})');
}

async function shotFull(sessionId, file, w, h) {
  const r = await cdp.send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: false, clip: { x: 0, y: 0, width: w, height: h, scale: 1 }
  }, sessionId);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return file;
}

async function shotZoom(sessionId, file, rect, scale) {
  const r = await cdp.send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: false,
    clip: { x: rect.x, y: rect.y, width: rect.w, height: rect.h, scale }
  }, sessionId);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return file;
}

/** 立绘舱探针：滤镜 / 动画 / 溢出 / 立绘本体清晰度。 */
const PROBE = `(() => {
  const holo = document.querySelector('.app-role .role-holo');
  const img = document.querySelector('#role-holo-img');
  const ring = document.querySelector('.app-role .role-holo-ring');
  const scan = document.querySelector('.app-role .role-holo-scan');
  const hex = document.querySelector('.app-role .role-holo-hex');
  const fallback = document.querySelector('#role-holo-fallback');
  if (!holo || !img) return { missing: true };
  const box = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1) };
  };
  const cs = (el) => (el ? getComputedStyle(el) : null);
  const after = getComputedStyle(holo, '::after');
  const before = getComputedStyle(holo, '::before');
  // 统计立绘舱子树内的无限循环动画数量
  let infinite = 0;
  const anims = [];
  for (const el of [holo, ring, scan, hex, img]) {
    if (!el) continue;
    const s = cs(el);
    if (s.animationName && s.animationName !== 'none') {
      anims.push({ cls: el.className || el.id, name: s.animationName, iter: s.animationIterationCount, dur: s.animationDuration });
      if (s.animationIterationCount === 'infinite') infinite += 1;
    }
  }
  // 全 app-role 子树里的 will-change
  let willChange = 0;
  for (const el of document.querySelectorAll('#app-role, #app-role *')) {
    const s = cs(el);
    if (s.willChange && s.willChange !== 'auto') willChange += 1;
  }
  const imgCs = cs(img);
  return {
    inner: { w: window.innerWidth, h: window.innerHeight },
    docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    holo: box(holo),
    img: box(img),
    imgSrc: img.getAttribute('src'),
    imgNatural: { w: img.naturalWidth, h: img.naturalHeight },
    imgHidden: img.classList.contains('is-hidden'),
    fallbackHidden: fallback ? fallback.classList.contains('is-hidden') : null,
    imgFilter: imgCs.filter,
    imgBackdrop: imgCs.backdropFilter || imgCs.webkitBackdropFilter || 'none',
    imgWillChange: imgCs.willChange,
    imgOpacity: imgCs.opacity,
    imgZIndex: imgCs.zIndex,
    holoBackdrop: cs(holo).backdropFilter || cs(holo).webkitBackdropFilter || 'none',
    holoFilter: cs(holo).filter,
    holoIsolation: cs(holo).isolation,
    holoBg: cs(holo).backgroundImage,
    afterContent: after.content,
    afterBg: after.backgroundImage,
    afterZ: after.zIndex,
    afterPos: after.position,
    beforeContent: before.content,
    beforeBg: before.backgroundImage,
    beforePos: before.position,
    beforeZ: before.zIndex,
    ringBoxShadow: ring ? cs(ring).boxShadow : null,
    ringAnim: ring ? cs(ring).animationName : null,
    scanAnim: scan ? cs(scan).animationName : null,
    hexMask: hex ? (cs(hex).maskImage || cs(hex).webkitMaskImage) : null,
    corners: document.querySelectorAll('.app-role .role-holo-corner').length,
    animations: anims,
    infiniteCount: infinite,
    willChangeCount: willChange,
    holoOverflowX: holo.scrollWidth - holo.clientWidth,
    holoOverflowY: holo.scrollHeight - holo.clientHeight,
    appHidden: document.querySelector('#app-role').classList.contains('is-hidden'),
    hookApp: window.__buddyCompanion ? window.__buddyCompanion.app() : null
  };
})()`;

const INJECT_REF = `(() => {
  const old = document.getElementById('ab-ref-dropshadow');
  if (old) old.remove();
  const st = document.createElement('style');
  st.id = 'ab-ref-dropshadow';
  st.textContent = '.app-role .role-holo img { filter: drop-shadow(0 0 12px rgba(77,226,255,.55)) !important; }';
  document.head.appendChild(st);
  return true;
})()`;

const REMOVE_REF = `(() => { const el = document.getElementById('ab-ref-dropshadow'); if (el) el.remove(); return true; })()`;

/**
 * 运行期还原「改动前」状态：关掉 ::before 辉光层，并把容器底部辉光还原成 v3.6.0 的 .16 / 62%。
 * 只走注入，绝不写回源码 —— 用于在同一轮里做严格 A/B/C 对照。
 */
const INJECT_NOGLOW = `(() => {
  const old = document.getElementById('ab-ref-noglow');
  if (old) old.remove();
  const st = document.createElement('style');
  st.id = 'ab-ref-noglow';
  st.textContent = [
    '.app-role .role-holo::before { content: none !important; }',
    '.app-role .role-holo { background: radial-gradient(ellipse at 50% 100%, rgba(77, 226, 255, .16), transparent 62%), linear-gradient(180deg, rgba(14, 20, 48, .6), rgba(7, 10, 24, .9)) !important; }'
  ].join('\\n');
  document.head.appendChild(st);
  return true;
})()`;

const REMOVE_NOGLOW = `(() => { const el = document.getElementById('ab-ref-noglow'); if (el) el.remove(); return true; })()`;

async function main() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(UD, { recursive: true });

  const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const args = [ROOT, `--user-data-dir=${UD}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'];
  log('标签', TAG, '｜启动 Electron：', args.join(' '));
  child = spawn(electronExe, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});

  const version = await waitFor(() => httpJson(`http://127.0.0.1:${PORT}/json/version`), 30000, 'CDP /json/version');
  cdp = await new CDP(version.webSocketDebuggerUrl).connect();

  const petTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /pet\.html/.test(t.url));
  }, 30000, 'pet.html target');
  const petSession = await attach(petTarget.id);
  await cdp.send('Runtime.enable', {}, petSession);
  await evalIn(petSession, `window.buddyAPI.companionOpen('phone')`);

  const compTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /companion\.html/.test(t.url));
  }, 30000, 'companion.html target');
  const S = await attach(compTarget.id);
  await cdp.send('Page.enable', {}, S);
  await cdp.send('Runtime.enable', {}, S);

  await waitFor(async () => evalIn(S, `Boolean(window.__buddyCompanion && window.__buddyCompanion.state())`), 20000, 'state 就绪');
  await sleep(600);

  // 打开手机内「Buddy 控制台」角色页
  await evalIn(S, `window.__buddyCompanion.openApp('role')`);
  await sleep(1200);
  await waitFor(async () => evalIn(S, `(() => {
    const img = document.querySelector('#role-holo-img');
    return Boolean(img && img.getAttribute('src') && img.naturalWidth > 0 && !img.classList.contains('is-hidden'));
  })()`), 20000, '立绘加载完成');

  const VIEWPORTS = [[420, 780], [380, 640]];
  for (const [w, h] of VIEWPORTS) {
    const vp = `${w}x${h}`;
    const m = await applyViewport(S, w, h);
    assert(`[${vp}] CSS 视口 = ${w}×${h}`, m.w === w && m.h === h, m);
    // 立绘舱滚到可见位置
    await evalIn(S, `(() => { const s = document.querySelector('.app-role .role-scroll'); if (s) s.scrollTop = 0; })()`);
    await sleep(500);

    const cur = await evalIn(S, PROBE);
    report.phases['current-' + vp] = cur;
    assert(`[${vp}] #app-role 可见`, cur.appHidden === false && cur.hookApp === 'role', { appHidden: cur.appHidden, hookApp: cur.hookApp });
    assert(`[${vp}] 立绘已加载（非 🐣 回落）`, !cur.imgHidden && cur.imgNatural.w > 0, { src: cur.imgSrc, natural: cur.imgNatural });
    assert(`[${vp}] 当前实现：立绘零 filter`, cur.imgFilter === 'none', cur.imgFilter);
    assert(`[${vp}] 当前实现：立绘舱零 backdrop-filter`, cur.holoBackdrop === 'none', cur.holoBackdrop);
    assert(`[${vp}] 立绘舱无横向 / 纵向溢出`, cur.holoOverflowX <= 0 && cur.holoOverflowY <= 0, { x: cur.holoOverflowX, y: cur.holoOverflowY });
    assert(`[${vp}] 根文档无横向溢出`, cur.docOverflowX <= 0, cur.docOverflowX);
    assert(`[${vp}] 立绘舱保留 ring / scan / hex / 四角标`,
      cur.ringAnim === 'hd-ring' && cur.scanAnim === 'hd-scan' && Boolean(cur.hexMask) && cur.corners === 4,
      { ring: cur.ringAnim, scan: cur.scanAnim, hex: cur.hexMask, corners: cur.corners });
    assert(`[${vp}] 立绘舱无限动画仍为 2 个（hd-ring / hd-scan），未新增`, cur.infiniteCount === 2, cur.animations);
    assert(`[${vp}] #app-role 子树零 will-change`, cur.willChangeCount === 0, cur.willChangeCount);
    assert(`[${vp}] 立绘本体未变暗（opacity = 1）且 z-index 仍在最上层`, cur.imgOpacity === '1' && Number(cur.imgZIndex) >= 2,
      { opacity: cur.imgOpacity, z: cur.imgZIndex });
    // 零 filter 辉光层：::before 伪元素必须真的生效（内容非 none、静态径向渐变、不引入 filter / 动画 / 合成层提升）
    assert(`[${vp}] 轮廓辉光层（.role-holo::before）已生效且为静态径向渐变`,
      cur.beforeContent !== 'none' && /radial-gradient/.test(cur.beforeBg || '') && cur.beforePos === 'absolute',
      { content: cur.beforeContent, pos: cur.beforePos, z: cur.beforeZ, bg: (cur.beforeBg || '').slice(0, 160) });
    assert(`[${vp}] 辉光层未引入 filter / backdrop-filter / will-change / transform`,
      !/blur|drop-shadow/.test(cur.beforeBg || '') && cur.holoFilter === 'none' && cur.holoBackdrop === 'none' && cur.willChangeCount === 0,
      { holoFilter: cur.holoFilter, holoBackdrop: cur.holoBackdrop, willChange: cur.willChangeCount });

    report.shots[`current-${vp}`] = await shotFull(S, path.join(OUT_DIR, `ui-holo-${TAG}-current-${vp}.png`), w, h);
    report.shots[`current-zoom-${vp}`] = await shotZoom(S, path.join(OUT_DIR, `ui-holo-${TAG}-current-zoom-${vp}.png`), cur.holo, 2);

    // 运行期注入还原基线 drop-shadow（仅取证，不写回源码）
    await evalIn(S, INJECT_REF);
    await sleep(500);
    const ref = await evalIn(S, PROBE);
    report.phases['refdrop-' + vp] = ref;
    assert(`[${vp}] 对照组：注入后立绘 filter = drop-shadow`, /drop-shadow/.test(ref.imgFilter), ref.imgFilter);
    report.shots[`refdrop-${vp}`] = await shotFull(S, path.join(OUT_DIR, `ui-holo-${TAG}-refdrop-${vp}.png`), w, h);
    report.shots[`refdrop-zoom-${vp}`] = await shotZoom(S, path.join(OUT_DIR, `ui-holo-${TAG}-refdrop-zoom-${vp}.png`), ref.holo, 2);

    await evalIn(S, REMOVE_REF);
    await sleep(400);
    const back = await evalIn(S, PROBE);
    assert(`[${vp}] 移除注入后恢复零 filter`, back.imgFilter === 'none', back.imgFilter);

    // 运行期还原「改动前」状态（关掉 ::before + 还原容器底部辉光），做严格 A/B/C
    await evalIn(S, INJECT_NOGLOW);
    await sleep(500);
    const noglow = await evalIn(S, PROBE);
    report.phases['noglow-' + vp] = noglow;
    assert(`[${vp}] 对照组：改动前状态（::before 已关闭）`, noglow.beforeContent === 'none', noglow.beforeContent);
    report.shots[`noglow-${vp}`] = await shotFull(S, path.join(OUT_DIR, `ui-holo-${TAG}-noglow-${vp}.png`), w, h);
    report.shots[`noglow-zoom-${vp}`] = await shotZoom(S, path.join(OUT_DIR, `ui-holo-${TAG}-noglow-zoom-${vp}.png`), noglow.holo, 2);

    await evalIn(S, REMOVE_NOGLOW);
    await sleep(400);
    const restored = await evalIn(S, PROBE);
    assert(`[${vp}] 移除「改动前」注入后辉光层恢复`, restored.beforeContent !== 'none', restored.beforeContent);
  }

  report.finishedAt = new Date().toISOString();
  report.summary = { total: report.assertions.length, failed: report.assertions.filter((a) => !a.ok).length };
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
  log('报告：', REPORT_PATH, JSON.stringify(report.summary));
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
      await sleep(600);
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    log('Electron 已关闭');
  });
