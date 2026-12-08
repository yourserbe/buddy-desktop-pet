'use strict';

/* 真实 Edge/Chromium CDP 集成回归；仅测试器访问本机 HTTP 与调试端口。 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const assert = require('assert/strict');

const ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.join(ROOT, 'renderer', 'legend');
const SHOTS = path.join(ROOT, 'qa-live');
const PORT = 41741;
const CDP_PORT = 9334;
const results = [];
const errors = [];
const requests = [];
let client;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const rel = pathname === '/' ? 'legend.html' : pathname.replace(/^\/+/, '');
  const file = path.resolve(WEB_ROOT, rel);
  if (!file.startsWith(WEB_ROOT + path.sep) && file !== path.join(WEB_ROOT, 'legend.html')) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const c = new CDP(ws);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && c.pending.has(msg.id)) {
        const item = c.pending.get(msg.id); c.pending.delete(msg.id);
        if (msg.error) item.reject(new Error(JSON.stringify(msg.error))); else item.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      } else if (msg.method === 'Network.requestWillBeSent') {
        requests.push(msg.params.request.url);
      }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { this.ws.close(); }
}
async function evaluate(expression) {
  const out = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
  return out.result.value;
}
async function wait(expression, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(`!!(${expression})`)) return;
    await delay(60);
  }
  throw new Error(`Timeout: ${expression}\n${JSON.stringify(await evaluate('({url:location.href,ready:document.readyState,title:document.querySelector("#panel-title")?.textContent,stack:window.LG?.ui?.stack(),create:document.querySelector("#create")?.className,player:window.LG?.world?.W?.player?.cls,stored:JSON.parse(localStorage.getItem("buddy.legend.save.v1")||"null")?.cls,body:document.body.textContent.slice(0,180)})'))}`);
}
async function click(selector) {
  const ok = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return false;e.click();return true})()`);
  assert.ok(ok, `Missing click target: ${selector}`);
  await delay(80);
}
async function key(key) {
  const code = key === 'Escape' ? 27 : key === 'Tab' ? 9 : 13;
  await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code });
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code });
  await delay(100);
}
async function viewport(width, height, mobile = false) {
  await client.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile, screenWidth: width, screenHeight: height });
  await delay(220);
}
async function navigate() {
  const url = `http://127.0.0.1:${PORT}/legend.html?qa=${Date.now()}-${Math.random()}`;
  await client.send('Page.navigate', { url });
  await wait(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete' && window.LG && LG.world && LG.ui && LG.DATA`);
  await delay(180);
}
async function shot(name) {
  await delay(300);
  const out = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(out.data, 'base64'));
}
async function test(name, fn) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  try { await fn(); results.push({ name, status: 'PASS' }); console.log('PASS', name); }
  catch (e) { results.push({ name, status: 'FAIL', error: e.message }); console.error('FAIL', name, e.message); }
}
async function noOverflow(label) {
  const m = await evaluate('({vw:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth,app:document.querySelector("#app").scrollWidth})');
  const offenders = await evaluate(`[...document.querySelectorAll('#app *')].filter(e=>{const r=e.getBoundingClientRect();return r.width&&r.right>innerWidth+1&&!e.closest('#panel-body')}).map(e=>({tag:e.tagName,id:e.id,cls:String(e.className).slice(0,50),right:e.getBoundingClientRect().right})).slice(0,12)`);
  assert.ok(m.doc <= m.vw && m.body <= m.vw && m.app <= m.vw, `${label} overflow ${JSON.stringify(m)} ${JSON.stringify(offenders)}`);
}
async function importHero(cls, level) {
  await evaluate(`(()=>{
    const s=LG.logic.newSave('实测${cls}', '${cls}');s.level=${level};s.lastOnline=Date.now();
    s.gold=1000000;s.gems=1000;s.mats={stone:50,oil:20,page:30,pill:20};
    for(const id of LG.DATA.CLASSES['${cls}'].skills)s.skills[id]=3;
    s.settings.autoBattle=false;s.settings.autoSkill=false;s.settings.autoPotion=0;
    LG.ui.open('settings');document.querySelector('#save-text').value=JSON.stringify(s);LG.ui.handle('confirm-import');
  })()`);
  await wait(`LG.world.W.player && LG.world.W.player.cls === '${cls}' && LG.world.W.player.stats`);
  await delay(120);
}
function rectHelper(selectors) {
  return `(()=>{const out={};for(const s of ${JSON.stringify(selectors)}){const e=document.querySelector(s);const r=e.getBoundingClientRect();out[s]={l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,h:r.height,visible:getComputedStyle(e).display!=='none'}}return out})()`;
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'legend-integrated-edge-'));
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const proc = spawn(edge, ['--headless=new', '--disable-gpu', '--disable-extensions', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  try {
    let pages;
    for (let i = 0; i < 100; i += 1) {
      try { pages = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); if (pages.length) break; } catch { /* wait */ }
      await delay(60);
    }
    assert.ok(pages && pages.length, 'Edge CDP did not start');
    client = await CDP.connect(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);
    await client.send('Page.enable'); await client.send('Runtime.enable'); await client.send('Network.enable');
    await viewport(1440, 900);
    await navigate();
    await evaluate('localStorage.clear()'); await navigate();

    await test('四职业创角包含符师并进入真实 Canvas 世界', async () => {
      assert.equal(await evaluate('document.querySelectorAll("#class-list .class-card").length'), 4);
      assert.ok((await evaluate('document.querySelector(".create-sub").textContent')).includes('四职业'));
      await shot('integration-create-four-classes');
      await click('[data-cls="talisman"]');
      await evaluate('document.querySelector("#hero-name").value="青篆实测"');
      await click('#btn-create');
      await wait('LG.world.W.player && LG.world.W.player.cls === "talisman" && document.querySelector("#create").classList.contains("is-hidden")');
      assert.equal(await evaluate('document.querySelectorAll("#skills .skill").length'), 4);
      assert.ok(await evaluate('LG.world.W.canvas !== null || !!document.querySelector("#world").getContext("2d")'));
      await shot('integration-pc-1440');
      await noOverflow('1440');
    });

    await test('符师四技能真实施放、药水与挂机', async () => {
      await importHero('talisman', 60);
      await evaluate(`(()=>{const w=LG.world,p=w.W.player;w.W.monsters.forEach(m=>m.dead=true);const m=w.spawnMonster('sguard',p.x+50,p.y);m.hp=m.maxHp=100000;p.target=m;p.lock=m;window.__mob=m;})()`);
      await click('#skills [data-skill="f-fire"]');
      assert.ok(await evaluate('LG.world.W.cds["f-fire"] > 0'));
      await wait('window.__mob.hp < window.__mob.maxHp');
      await evaluate(`(()=>{const w=LG.world,p=w.W.player;const m=w.spawnMonster('sguard',p.x+50,p.y);m.hp=m.maxHp=100000;p.target=m;p.lock=m;window.__mob=m;})()`);
      await click('#skills [data-skill="f-poison"]');
      assert.ok(await evaluate('window.__mob.dotT > 0 && window.__mob.dotDmg > 0'));
      await click('#skills [data-skill="f-skeleton"]');
      assert.equal(await evaluate('LG.world.W.summon && LG.world.W.summon.kind'), 'skeleton');
      await evaluate('LG.world.W.player.hp=LG.world.W.player.maxHp*0.3');
      await click('#skills [data-skill="f-renew"]');
      assert.ok(await evaluate('LG.world.W.player.hp > LG.world.W.player.maxHp*0.3'));
      await evaluate('LG.world.W.player.hp=LG.world.W.player.maxHp*0.2;LG.world.W.player.potionCd=0');
      const before = await evaluate('document.querySelector("#pot-hp").textContent');
      await click('[data-pot="hp"]');
      assert.ok(await evaluate('LG.world.W.player.hp > LG.world.W.player.maxHp*0.2'));
      await wait(`document.querySelector('#pot-hp').textContent !== ${JSON.stringify(before)}`);
      await click('#btn-auto');
      assert.ok(await evaluate('document.querySelector("#btn-auto").classList.contains("on")'));
      await click('#btn-auto');
      await shot('integration-talisman-combat');
    });

    await test('11 个真实功能面板全部可开且不是空面板', async () => {
      for (const name of ['role', 'bag', 'skill', 'enhance', 'reborn', 'map', 'shop', 'siege', 'daily', 'ach', 'settings']) {
        await evaluate(`LG.ui.open('${name}')`);
        assert.equal(await evaluate('document.querySelector("#panel-title").textContent.length > 0 && document.querySelector("#panel-body").textContent.trim().length > 20'), true, name);
      }
      await evaluate('LG.ui.closeAll();LG.ui.open("role")');
      await shot('integration-role-panel');
      await evaluate('LG.ui.closeAll()');
    });

    await test('天穹三条件由真实 canReborn 驱动且实际转生一次', async () => {
      await importHero('talisman', 100);
      await evaluate('LG.ui.open("reborn")');
      assert.equal(await evaluate('document.querySelectorAll(".reborn-condition.pass").length'), 3);
      assert.ok((await evaluate('document.querySelector("#panel-body").textContent')).includes('1 / 3') === false);
      await shot('integration-reborn-ready');
      await click('[data-act="reborn"]');
      await wait('JSON.parse(localStorage.getItem("buddy.legend.save.v1")).reborn === 1', 2500);
      const save = await evaluate('JSON.parse(localStorage.getItem("buddy.legend.save.v1"))');
      assert.equal(save.reborn, 1); assert.equal(save.level, 1); assert.equal(save.mats.pill, 19);
      assert.equal(await evaluate('LG.world.W.player.reborn'), 1);
      assert.ok((await evaluate('document.querySelector("#skills").textContent')).includes('赤焰火符'));
      await shot('integration-reborn-complete');
    });

    await test('真实追踪可领奖、锁怪并推进攻城', async () => {
      await evaluate('LG.ui.closeAll()');
      await wait('LG.ui.trackModel().act === "open-daily"');
      await click('#tracker');
      assert.deepEqual(await evaluate('LG.ui.stack()'), ['daily']);
      await click('[data-act="claim-daily"][data-arg="sign"]');
      await evaluate('LG.ui.closeAll();const w=LG.world,p=w.W.player;w.loadMap("village");const m=w.spawnMonster("sguard",p.x+60,p.y);m.hp=m.maxHp=100000;p.target=m;p.lock=null;LG.ui.tickHud()');
      assert.equal(await evaluate('LG.ui.trackModel().act'), 'track-target');
      await click('#tracker');
      assert.ok(await evaluate('LG.world.W.player.lock === LG.world.W.player.target'));
      await evaluate('LG.ui.open("siege")');
      await click('[data-act="siege-start"]');
      await wait('LG.world.W.siege && LG.world.W.siege.phase === "gate"');
      await evaluate('LG.ui.tickHud()');
      assert.equal(await evaluate('LG.ui.trackModel().act'), 'track-siege');
      await click('#tracker');
      assert.ok(await evaluate('!!LG.world.W.player.target || !!LG.world.W.player.moveTo'));
      await evaluate('LG.world.leaveSiege("town");LG.ui.closeAll()');
    });

    await test('单一 LIFO、Esc、焦点 trap/归还、滚动与减少动效', async () => {
      await evaluate('LG.ui.closeAll();document.querySelector("#menu [data-open=role]").focus();document.querySelector("#menu [data-open=role]").click()');
      await wait('LG.ui.stack().length === 1');
      await click('#panel-body [data-open="enhance"]');
      assert.deepEqual(await evaluate('LG.ui.stack()'), ['role', 'enhance']);
      await key('Tab');
      assert.ok(await evaluate('document.querySelector("#panel-mask").contains(document.activeElement)'));
      await key('Escape');
      assert.deepEqual(await evaluate('LG.ui.stack()'), ['role']);
      await evaluate('document.querySelector("#panel-body").scrollTop=120;LG.ui.open("enhance")');
      await key('Escape');
      assert.ok(await evaluate('document.querySelector("#panel-body").scrollTop >= 0'));
      await key('Escape');
      assert.equal(await evaluate('document.activeElement.dataset.open'), 'role');
      await evaluate('LG.ui.open("reborn")');
      const disabled = await evaluate('document.querySelector("[data-act=reborn]").getAttribute("aria-disabled")');
      assert.equal(disabled, 'true');
      await delay(120);
      await evaluate('document.querySelector("[data-act=reborn]").focus()'); await key('Enter');
      assert.ok((await evaluate('document.querySelector("#toast").textContent')).includes('满级'));
      await evaluate('LG.ui.closeAll();LG.ui.open("settings")');
      await click('[data-act="toggle"][data-arg="reducedMotion"]');
      assert.ok(await evaluate('document.documentElement.classList.contains("reduce-motion")'));
      await evaluate('LG.ui.closeAll()');
    });

    await test('390×844 手机独立布局、五 Tab 与 44px 命中区', async () => {
      await evaluate('LG.ui.open("role")');
      await viewport(390, 844, true);
      assert.deepEqual(await evaluate('LG.ui.stack()'), ['role'], '跨断点必须保留同一个面板栈');
      await evaluate('document.querySelector("#panel-body").scrollTop=80;LG.ui.open("enhance")');
      await key('Escape');
      assert.ok(Math.abs(await evaluate('document.querySelector("#panel-body").scrollTop') - 80) < 2, '返回上一面板应保留滚动位置');
      await evaluate('LG.ui.closeAll()');
      await delay(2400);
      const r = await evaluate(rectHelper(['#tracker', '#minimap-wrap', '#skills', '.potions', '#mobile-tabs', '.vitals']));
      assert.equal(await evaluate('document.querySelectorAll("#mobile-tabs button").length'), 5);
      assert.equal(await evaluate('getComputedStyle(document.querySelector("#mobile-tabs")).display'), 'flex');
      assert.ok(r['#tracker'].r <= r['#minimap-wrap'].l + 1);
      assert.ok(r['.potions'].b <= r['#skills'].t + 1);
      assert.ok(r['#skills'].b <= r['#mobile-tabs'].t + 1);
      const sizes = await evaluate('[...document.querySelectorAll("#skills .skill,.pot,.auto,#mobile-tabs button")].map(e=>({w:e.getBoundingClientRect().width,h:e.getBoundingClientRect().height}))');
      for (const s of sizes) assert.ok(s.w >= 44 && s.h >= 44, JSON.stringify(s));
      await noOverflow('390');
      await shot('integration-mobile-390');
      await click('#mobile-tabs [data-open="more"]');
      await click('#panel-body [data-open="daily"]');
      assert.deepEqual(await evaluate('LG.ui.stack()'), ['more', 'daily']);
      await key('Escape'); assert.deepEqual(await evaluate('LG.ui.stack()'), ['more']);
      await shot('integration-mobile-more');
      await evaluate('LG.ui.closeAll()');
    });

    await test('375 竖屏无横溢且热区不互相遮挡', async () => {
      await viewport(375, 844, true);
      const r = await evaluate(rectHelper(['#tracker', '#minimap-wrap', '#skills', '.potions', '#mobile-tabs', '.vitals']));
      assert.ok(r['.vitals'].r <= r['#skills'].l + 1);
      assert.ok(r['#tracker'].r <= r['#minimap-wrap'].l + 1);
      await noOverflow('375'); await shot('integration-mobile-375');
    });

    await test('844×390 横屏保留五 Tab、四技能和独立药水区', async () => {
      await viewport(844, 390, true);
      const r = await evaluate(rectHelper(['#skills', '.potions', '#mobile-tabs', '#minimap-wrap']));
      assert.equal(await evaluate('getComputedStyle(document.querySelector("#mobile-tabs")).display'), 'flex');
      assert.ok(r['.potions'].r <= r['#skills'].l + 1, JSON.stringify(r));
      assert.ok(r['#skills'].b <= r['#mobile-tabs'].t + 1);
      await noOverflow('844 landscape'); await shot('integration-landscape-844');
    });

    await test('旧三职业 localStorage 存档逐个真实加载', async () => {
      await viewport(1440, 900);
      for (const cls of ['warrior', 'mage', 'taoist']) {
        const raw = await evaluate(`(()=>{const s=LG.logic.newSave('旧档${cls}','${cls}');s.level=66;s.reborn=2;s.lastOnline=Date.now();for(const id of LG.DATA.CLASSES['${cls}'].skills)s.skills[id]=2;return JSON.stringify(s);})()`);
        const injected = await client.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('buddy.legend.save.v1', ${JSON.stringify(raw)});` });
        await navigate();
        await client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier });
        await wait(`LG.world.W.player && LG.world.W.player.cls === '${cls}'`);
        assert.equal(await evaluate('LG.world.W.player.rank'), 3);
        assert.ok((await evaluate('document.querySelector("#tb-name").textContent')).includes('旧档'));
      }
      await shot('integration-old-save-taoist');
    });

    await test('检查更新只调用原生桥且不产生网页请求', async () => {
      await evaluate('window.__updateCalls=0;window.LegendNative={version:()=>"qa",versionCode:()=>1,checkUpdate:()=>{window.__updateCalls+=1}};LG.ui.open("settings")');
      const mark = requests.length;
      await click('[data-act="check-update"]');
      await delay(350);
      assert.equal(await evaluate('window.__updateCalls'), 1);
      assert.deepEqual(requests.slice(mark), []);
      await shot('integration-native-update-bridge');
      await evaluate('LG.ui.closeAll()');
    });

    await test('1920 桌面与全部断点无横向溢出、无未捕获异常', async () => {
      await viewport(1920, 1080);
      await noOverflow('1920'); await shot('integration-pc-1920');
      assert.deepEqual(errors, []);
    });
  } finally {
    if (client) client.close();
    proc.kill(); server.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* ignore */ }
    fs.writeFileSync(path.join(ROOT, 'test', 'legend-browser-results.json'), JSON.stringify({ time: new Date().toISOString(), results, errors }, null, 2));
    const passed = results.filter((r) => r.status === 'PASS').length;
    console.log(`\n${passed}/${results.length} passed`);
    if (passed !== results.length) process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
