'use strict';
/** 临时探针：确认 drama.html 的 CSP 是否拦截内联 style 属性。 */
const { spawn, execSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const PORT = 9395;
const UD = path.join(__dirname, `csp-probe-${Date.now()}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}

class CDP {
  constructor(u) { this.u = u; this.id = 0; this.p = new Map(); this.events = []; }
  async connect() {
    this.ws = new WebSocket(this.u);
    await new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', () => rej(new Error('ws')), { once: true }); });
    this.ws.addEventListener('message', (m) => {
      let d; try { d = JSON.parse(m.data); } catch { return; }
      if (d.id && this.p.has(d.id)) { const { res, rej } = this.p.get(d.id); this.p.delete(d.id); if (d.error) rej(new Error(d.error.message)); else res(d.result); return; }
      if (d.method) this.events.push(d);
    });
    return this;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id; const pl = { id, method, params }; if (sessionId) pl.sessionId = sessionId;
    return new Promise((res, rej) => { this.p.set(id, { res, rej }); this.ws.send(JSON.stringify(pl)); });
  }
}

let child = null; let cdp = null;

async function main() {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(UD, { recursive: true });
  const exe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  child = spawn(exe, [ROOT, `--user-data-dir=${UD}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const t0 = Date.now();
  let version = null;
  while (Date.now() - t0 < 40000) {
    try { version = await httpJson(`http://127.0.0.1:${PORT}/json/version`); if (version) break; } catch { /* retry */ }
    await sleep(300);
  }
  cdp = await new CDP(version.webSocketDebuggerUrl).connect();

  const list = async () => httpJson(`http://127.0.0.1:${PORT}/json/list`);
  let pet = null;
  while (!pet) { const l = await list(); pet = l.find((t) => t.type === 'page' && /pet\.html/.test(t.url)); if (!pet) await sleep(300); }
  const petS = (await cdp.send('Target.attachToTarget', { targetId: pet.id, flatten: true })).sessionId;
  await cdp.send('Runtime.enable', {}, petS);
  await cdp.send('Log.enable', {}, petS);

  await cdp.send('Runtime.evaluate', { expression: `window.buddyAPI.toolOpen('drama')`, awaitPromise: true }, petS);

  let drama = null;
  const t1 = Date.now();
  while (!drama && Date.now() - t1 < 40000) { const l = await list(); drama = l.find((t) => t.type === 'page' && /drama\.html/.test(t.url)); if (!drama) await sleep(300); }
  if (!drama) throw new Error('drama 窗口未打开');
  const dS = (await cdp.send('Target.attachToTarget', { targetId: drama.id, flatten: true })).sessionId;
  await cdp.send('Runtime.enable', {}, dS);
  await cdp.send('Log.enable', {}, dS);
  await cdp.send('Page.enable', {}, dS);
  // 重载一次，确保 CSP 违规从页面开头就被捕获
  await cdp.send('Page.reload', { ignoreCache: true }, dS);
  await sleep(2500);
  // 等首页海报网格真正渲染出来
  const t2 = Date.now();
  let ready = false;
  while (Date.now() - t2 < 30000 && !ready) {
    const r = await cdp.send('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => { const g = document.getElementById('home-grid'); return Boolean(g && g.children.length > 0); })()`
    }, dS);
    ready = r.result.value === true;
    if (!ready) await sleep(400);
  }
  await sleep(1500);

  const probe = await cdp.send('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const el = document.querySelector('[style*="--c1"]');
      const grid = document.getElementById('home-grid');
      const first = grid && grid.children[0];
      const inlineAttr = el ? el.getAttribute('style') : null;
      const computedVar = el ? getComputedStyle(el).getPropertyValue('--c1').trim() : null;
      const bg = el ? getComputedStyle(el).backgroundImage : null;
      const probeEl = document.createElement('div');
      probeEl.style.left = '123px';
      document.body.appendChild(probeEl);
      const cssomOk = probeEl.style.left === '123px';
      probeEl.remove();
      return {
        url: location.href,
        readyState: document.readyState,
        hasHook: typeof window.__buddyDrama,
        hasBuddyAPI: typeof window.buddyAPI,
        appExists: Boolean(document.getElementById('drama-app')),
        gridExists: Boolean(grid),
        gridChildren: grid ? grid.children.length : -1,
        gridInnerLen: grid ? grid.innerHTML.length : -1,
        gridInnerHead: grid ? grid.innerHTML.slice(0, 200) : null,
        viewActive: (document.querySelector('.drama-view.is-active') || {}).id || null,
        firstChildTag: first ? first.tagName + '.' + first.className : null,
        firstChildStyleAttr: first ? first.getAttribute('style') : null,
        found: Boolean(el),
        inlineAttr,
        computedVar,
        bg,
        cssomOk,
        styleAttrCount: document.querySelectorAll('[style]').length,
        scripts: Array.from(document.querySelectorAll('script')).map((s) => s.src || '(inline)')
      };
    })()`
  }, dS);

  const violations = cdp.events.filter((e) => e.method === 'Log.entryAdded' && /Content Security Policy/i.test(JSON.stringify(e.params)));
  const consoleErrs = cdp.events.filter((e) => e.method === 'Log.entryAdded' && e.params && e.params.entry && e.params.entry.level === 'error');
  const allLogs = cdp.events.filter((e) => e.method === 'Log.entryAdded');
  // 未捕获异常：上次 init() 崩溃时控制台 0 报错，只有这里能抓到真实堆栈
  const exceptions = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown');

  console.log('=== 探针结果 ===');
  console.log(JSON.stringify(probe.result.value, null, 2));
  console.log('CSP 违规条数:', violations.length);
  if (violations.length) console.log(JSON.stringify(violations.slice(0, 4).map((v) => v.params.entry.text.slice(0, 300)), null, 2));
  console.log('未捕获异常条数:', exceptions.length);
  if (exceptions.length) console.log(JSON.stringify(exceptions.slice(0, 5).map((x) => {
    const d = x.params.exceptionDetails;
    return { text: d.text, desc: d.exception && d.exception.description, line: d.lineNumber, col: d.columnNumber, url: d.url };
  }), null, 2));
  console.log('控制台 error 条数:', consoleErrs.length);
  if (consoleErrs.length) console.log(JSON.stringify(consoleErrs.slice(0, 6).map((v) => v.params.entry.text.slice(0, 250)), null, 2));
  console.log('全部日志条数:', allLogs.length);
  if (allLogs.length) console.log(JSON.stringify(allLogs.slice(0, 10).map((v) => `[${v.params.entry.level}] ${v.params.entry.text.slice(0, 200)}`), null, 2));
}

main().then(() => {
  try { if (cdp) cdp.ws.close(); } catch {}
  if (child && child.pid) { try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }); } catch {} }
  process.exit(0);
}).catch((e) => {
  console.error('ERR', e && e.stack || e);
  try { if (cdp) cdp.ws.close(); } catch {}
  if (child && child.pid) { try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }); } catch {} }
  process.exit(2);
});
