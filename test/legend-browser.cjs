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
const RUN_ID = new Date().toISOString().replace(/[:.]/g, '-');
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
  await wait('document.querySelector("#studio-boot").classList.contains("is-hidden")', 3500);
  await delay(300);
  const out = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(SHOTS, `${RUN_ID}-${name}.png`), Buffer.from(out.data, 'base64'));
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
      await evaluate('LG.ui.open("more")');
      assert.ok((await evaluate('document.querySelector("#panel-body").textContent')).includes('主线任务'), '更多功能应显示主线任务入口');
      await click('[data-open="story"]');
      assert.equal(await evaluate('document.querySelector("#panel-title").textContent'), '天穹主线');
      await evaluate('LG.ui.closeAll();LG.ui.open("role")');
      await shot('integration-role-panel');
      await evaluate('LG.ui.closeAll()');
    });

    await test('轮回十图：面板分组展示十张转生图，逐转解锁且可真实前往', async () => {
      const tiers = await evaluate('LG.DATA.MAPS.filter(m=>m.rebornTier).slice().sort((a,b)=>a.rebornTier-b.rebornTier).map(m=>({id:m.id,tier:m.rebornTier,name:m.name,boss:m.boss}))');
      assert.equal(tiers.length, 10, '应有十张轮回地图');
      assert.deepEqual(tiers.map((m) => m.tier), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

      // 零转状态：轮回十图全部锁住，面板显示 N 转门槛与 0/10 进度。
      await evaluate('(()=>{const s=LG.debug.getSave();s.reborn=0;s.level=1;LG.ui.open("map");return true})()');
      const mapText = await evaluate('document.querySelector("#panel-body").textContent');
      assert.ok(mapText.includes('历练之地') && mapText.includes('轮回十图'), '地图面板应分组展示');
      assert.ok(mapText.includes('0/10'), '应显示轮回十图解锁进度');
      assert.ok(mapText.includes('10 转') && mapText.includes('1 转'), '应显示各图转生门槛');
      assert.ok(mapText.includes('烬火王座'), '十转终局图应出现在面板');

      // 逐转解锁：把转生数推到 10，所有图应全部可前往。
      await evaluate('(()=>{const s=LG.debug.getSave();s.reborn=10;s.level=1;LG.ui.open("map");return true})()');
      const unlocked = await evaluate('LG.DATA.MAPS.filter(m=>m.rebornTier).every(m=>LG.logic.mapUnlocked(LG.debug.getSave(),m.id))');
      assert.equal(unlocked, true, '十转后所有轮回地图应解锁');
      assert.ok((await evaluate('document.querySelector("#panel-body").textContent')).includes('10/10'), '进度应更新为 10/10');

      // 真实前往十转终局图：应刷出该图专属首领与普通怪，主题已注册。
      await evaluate('LG.ui.handle("goto-map","throne")');
      await wait('LG.world.W.mapId === "throne"', 2500);
      assert.equal(await evaluate('LG.world.W.map.theme'), 'throne');
      assert.equal(await evaluate('LG.art.THEMES[LG.world.W.map.theme] !== undefined'), true, '十转主题必须已注册');
      const spawned = await evaluate('(()=>{const w=LG.world;return {mobs:w.W.monsters.length,types:[...new Set(w.W.monsters.map(m=>m.tpl))]}})()');
      assert.ok(spawned.mobs > 0 && spawned.types.every((id) => ['skyPage', 'sunGolem', 'decreeHerald'].includes(id)), '终局图应只刷出本图专属怪');
      await shot('integration-reborn-map-throne');
      await evaluate('LG.ui.closeAll();(()=>{const s=LG.debug.getSave();s.reborn=1;return true})()');
    });

    await test('天穹三条件由真实 canReborn 驱动且实际转生一次', async () => {
      await importHero('talisman', 100);
      await evaluate('LG.ui.open("reborn")');
      assert.equal(await evaluate('document.querySelectorAll(".reborn-condition.pass").length'), 3);
      const rebornText = await evaluate('document.querySelector("#panel-body").textContent');
      assert.ok(rebornText.includes('轮回主线'));
      assert.ok(rebornText.includes('天穹签发轮回权'));
      assert.ok(rebornText.includes('特殊任务') === false, '转生面板不应再显示旧特殊任务');
      assert.ok(rebornText.includes('1 / 3') === false);
      await shot('integration-reborn-ready');
      await click('[data-act="reborn"]');
      await wait('JSON.parse(localStorage.getItem("buddy.legend.save.v1")).reborn === 1', 2500);
      const save = await evaluate('JSON.parse(localStorage.getItem("buddy.legend.save.v1"))');
      assert.equal(save.reborn, 1); assert.equal(save.level, 1); assert.equal(save.mats.pill, 19);
      assert.equal(save.rebornStory && save.rebornStory['1'], true, '轮回主线章节应随转生完成并记录');
      assert.equal(await evaluate('LG.world.W.player.reborn'), 1);
      assert.ok((await evaluate('document.querySelector("#skills").textContent')).includes('赤焰火符'));
      await shot('integration-reborn-complete');
    });

    await test('真实追踪可领奖、锁怪并推进攻城', async () => {
      await evaluate('LG.ui.closeAll()');
      const quest = await evaluate('LG.ui.trackModel()');
      assert.ok(['主线任务', '主线可完成', '轮回主线', '轮回主线可完成'].includes(quest.kind), '下方追踪卡应优先显示任务需求');
      assert.ok(quest.detail.length > 0, '下方追踪卡应显示具体完成目标');
      await evaluate('(()=>{const s=LG.debug.getSave();s.story.chapter=11;s.reborn=LG.DATA.MAX_REBORN;return true})()');
      await wait('LG.ui.trackModel().act === "open-daily"');
      await evaluate('LG.ui.tickHud()');
      await click('#tracker');
      assert.deepEqual(await evaluate('LG.ui.stack()'), ['daily']);
      await click('[data-act="claim-daily"][data-arg="sign"]');
      await evaluate('(()=>{const s=LG.debug.getSave();s.reborn=1;return true})()');
      await evaluate('LG.ui.closeAll();const w=LG.world,p=w.W.player;w.loadMap("village");const m=w.spawnMonster("sguard",p.x+60,p.y);m.hp=m.maxHp=100000;p.target=m;p.lock=null;LG.ui.tickHud()');
      assert.ok((await evaluate('document.querySelector("#tg-name").textContent')).length > 1, '上方目标血条仍保持目标信息不变');
      await evaluate('LG.ui.handle("track-target")');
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
        const injected = await client.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.removeItem('buddy.legend.save.v2');localStorage.setItem('buddy.legend.save.v1', ${JSON.stringify(raw)});` });
        await navigate();
        await client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier });
        await wait(`LG.world.W.player && LG.world.W.player.cls === '${cls}'`);
        assert.equal(await evaluate('LG.world.W.player.rank'), 3);
        assert.ok((await evaluate('document.querySelector("#tb-name").textContent')).includes('旧档'));
      }
      await shot('integration-old-save-taoist');
    });

    await test('本地模拟订单、全额券首充与完成订单防重真实入账', async () => {
      await importHero('mage', 40);
      await evaluate(`(()=>{const s=LG.debug.getSave();s.voucherCents=600;s.diamonds=0;s.firstChargeAt=0;LG.ui.open('shop');LG.ui.handle('live-shop-tab','charge');LG.ui.handle('live-product','recharge6');})()`);
      assert.ok((await evaluate('document.querySelector("#panel-body").textContent')).includes('本地模拟支付，无真实扣款'));
      await click('[data-act="live-pay-confirm"]');
      const paid = await evaluate(`(()=>{const s=LG.debug.getSave(),o=s.orders[s.orders.length-1];return {diamonds:s.diamonds,voucher:s.voucherCents,first:s.firstChargeAt,status:o.status,applied:o.applied,id:o.orderId,weapon:s.bag.some(it=>it.slot==='weapon'&&it.quality===4),stored:localStorage.getItem('buddy.legend.save.v2').includes(o.orderId)}})()`);
      assert.equal(paid.diamonds, 60); assert.equal(paid.voucher, 0);
      assert.ok(paid.first > 0 && paid.status === 'completed' && paid.applied && paid.weapon && paid.stored);
      const duplicate = await evaluate(`(()=>{const s=LG.debug.getSave(),id=s.orders[s.orders.length-1].orderId,before=s.diamonds,r=LG.liveops.confirmOrder(s,id,{now:LG.debug.now()});return {ok:r.ok,duplicate:r.duplicate,before,after:s.diamonds}})()`);
      assert.ok(duplicate.ok && duplicate.duplicate); assert.equal(duplicate.before, duplicate.after);
      await shot('live-order-first-charge');
      await evaluate('LG.ui.closeAll()');
    });

    await test('十四个新增面板均有真实数据与操作入口', async () => {
      for (const name of ['more', 'seven', 'month', 'artifacts', 'mounts', 'worldboss', 'rank', 'ai', 'housing', 'story', 'gun', 'stone', 'servers', 'shop']) {
        await evaluate(`LG.ui.open('${name}')`);
        assert.equal(await evaluate('document.querySelector("#panel-title").textContent.length > 0 && document.querySelector("#panel-body").textContent.trim().length > 20'), true, name);
      }
      await shot('live-panels-shop');
      await evaluate('LG.ui.closeAll()');
    });

    await test('魔神转盘显示每次抽取结果并累积铸片', async () => {
      await evaluate(`(()=>{const s=LG.debug.getSave();s.activities.paid.demon=99;s.activities.demonPity=0;s.activities.demonHistory=[];s.activities.materials.demonShard=0;LG.debug.setNow(new Date(2026,10,8,10,0,0).getTime());LG.liveops.ensureMonth(s,LG.debug.now());LG.ui.open('month');LG.ui.handle('live-activity-tab','demon');})()`);
      const before = await evaluate('LG.debug.getSave().activities.materials.demonShard');
      await evaluate('window.__legendRandom=Math.random;Math.random=()=>0.5');
      await evaluate('LG.ui.handle("live-activity-action","demon")');
      await evaluate('Math.random=window.__legendRandom;delete window.__legendRandom');
      const after = await evaluate('LG.debug.getSave().activities.demonHistory');
      assert.equal(await evaluate('LG.debug.getSave().activities.materials.demonShard'), before + 1);
      assert.equal(after[after.length - 1].result, 'miss');
      const text = await evaluate('document.querySelector("#panel-body").textContent');
      assert.ok(text.includes('上次抽取'));
      assert.ok(text.includes('未命中'));
      assert.ok(text.includes('魔神铸片 +1'));
      await shot('live-demon-draw-result');
      await evaluate('LG.ui.closeAll()');
    });

    await test('七日盲盒显示抽到内容、世界聊天可发言、钻石时装真实改变外观与属性', async () => {
      await importHero('mage', 60);
      await evaluate(`(()=>{const s=LG.debug.getSave();s.newcomer.tickets=3;s.newcomer.history=[];LG.ui.open('seven');})()`);
      await click('[data-act="live-seven-draw"]');
      await click('[data-act="live-seven-draw"]');
      const seven = await evaluate(`(()=>{const s=LG.debug.getSave();return {text:document.querySelector('#panel-body').textContent,history:s.newcomer.history}})()`);
      assert.equal(seven.history.length, 2);
      assert.ok(seven.text.includes('上次盲盒'));
      assert.ok(seven.history[1].label.length > 0);
      assert.ok(seven.text.includes(seven.history[1].label), '面板必须显示这次抽到的具体奖励');
      await shot('live-seven-draw-result');
      await evaluate('LG.ui.closeAll()');

      await evaluate(`(()=>{const s=LG.debug.getSave();s.chat.messages=[];s.chat.nextAt=0;LG.liveops.pushChat(s,{kind:'system',name:'系统',text:'进入地图：深渊魔域'},{now:LG.debug.now()});LG.ui.open('chat');})()`);
      assert.ok((await evaluate('document.querySelector("#panel-body").textContent')).includes('进入地图：深渊魔域'));
      await evaluate('document.querySelector("#world-chat-input").value="有人一起打boss吗"');
      await click('[data-act="live-chat-send"]');
      const chat = await evaluate(`(()=>{const s=LG.debug.getSave();return {msgs:s.chat.messages.map(m=>m.kind),text:document.querySelector('#panel-body').textContent}})()`);
      assert.ok(chat.msgs.includes('player'));
      assert.ok(chat.text.includes('有人一起打boss吗'));
      const auto = await evaluate(`(()=>{const s=LG.debug.getSave();const r=LG.liveops.tickChat(s,{now:LG.debug.now()+60000,random:()=>0.5});return {ok:r.ok,text:r.entry&&r.entry.text}})()`);
      assert.equal(auto.ok, true);
      assert.ok(auto.text && auto.text.length > 0);
      await shot('live-world-chat');
      await evaluate('LG.ui.closeAll()');

      await evaluate(`(()=>{const s=LG.debug.getSave();s.diamonds=100000;LG.ui.open('fashion');})()`);
      const before = await evaluate('LG.logic.computeStats(LG.debug.getSave()).hp');
      await click('[data-act="live-fashion-buy"][data-arg="dark-armor"]');
      const fashion = await evaluate(`(()=>{const s=LG.debug.getSave();return {diamonds:s.diamonds,equipped:s.fashion.equipped.armor,hp:LG.logic.computeStats(s).hp,text:document.querySelector('#panel-body').textContent}})()`);
      assert.equal(fashion.diamonds, 70000);
      assert.equal(fashion.equipped, 'dark-armor');
      assert.equal(fashion.hp - before, 1800);
      assert.ok(fashion.text.includes('已穿戴'));
      await shot('live-fashion-dark-armor');
      await evaluate('LG.ui.closeAll()');
    });

    await test('敌对 AI 主动挑战：击败掉装备，战败也掉一件装备', async () => {
      await importHero('warrior', 80);
      const spawn = await evaluate(`(()=>{const w=LG.world,s=LG.debug.getSave();s.settings.autoBattle=true;s.settings.autoSkill=false;s.settings.autoPotion=100;w.loadMap('village');w.W.monsters=[];w.W.obstacles=[];const p=w.W.player;p.x=700;p.y=500;p.moveTo=null;p.manualT=0;p.range=200;p.invuln=999;const m=w.spawnRival({ok:true,actor:s.ai.actors[0]});m.x=p.x+30;m.y=p.y;m.homeX=m.x;m.homeY=m.y;m.hp=1;m.st.atk=0;m.atkTimer=999;m.skillDelay=999;p.target=m;p.lock=m;p.atkTimer=0;return {name:m.rivalName,loot:m.loot.name}})()`);
      assert.ok(spawn.name && spawn.loot, '挑战者应携带一件可掉落装备');
      await wait(`LG.debug.getSave().chat.messages.some(m=>m.text.includes('挑战获胜')) || LG.debug.getSave().bag.some(it=>it.name===${JSON.stringify(spawn.loot)})`, 8000);
      const won = await evaluate(`(()=>{const s=LG.debug.getSave();return {chat:s.chat.messages.some(m=>m.text.includes('挑战获胜')),bag:s.bag.some(it=>it.name===${JSON.stringify(spawn.loot)}),drop:LG.world.W.drops.some(d=>d.item)}})()`);
      assert.ok(won.chat || won.bag || won.drop, '击败挑战者应真实获得其装备');
      const lost = await evaluate(`(()=>{const w=LG.world,s=LG.debug.getSave(),p=w.W.player;w.loadMap('village');w.W.monsters=[];w.W.obstacles=[];p.x=900;p.y=800;p.inCamp=false;p.invuln=0;p.hp=1;p.retreating=false;const before=Object.values(s.equip).filter(Boolean).length;const m=w.spawnRival({ok:true,actor:s.ai.actors[1]});m.x=p.x+5;m.y=p.y;m.st.atk=10000000;m.atkTimer=0;m.skillDelay=999;return {before}})()`);
      await wait(`Object.values(LG.debug.getSave().equip).filter(Boolean).length < ${lost.before}`, 8000);
      assert.equal(await evaluate(`LG.debug.getSave().chat.messages.some(m=>m.text.includes('挑战落败'))`), true, '战败应真实掉一件装备');
      await evaluate('LG.ui.closeAll()');
    });

    await test('灭世剑与救世甲由真实战场击杀结算无伤和限时任务', async () => {
      await importHero('mage', 100);
      await evaluate(`(()=>{const s=LG.debug.getSave();s.reborn=3;s.equip.weapon.main.value=900000;s.settings.autoBattle=true;s.settings.autoSkill=false;LG.world.refreshStats();LG.debug.setNow(new Date(2026,10,16,10,0,0).getTime());LG.liveops.ensureMonth(s,LG.debug.now());LG.ui.open('month');LG.ui.handle('live-activity-tab','sword');})()`);
      await click('[data-act="live-activity-action"][data-arg="sword:1"]');
      await wait('LG.world.W.activityChallenge && LG.world.W.activityChallenge.id === "sword"');
      await evaluate(`(()=>{const w=LG.world,m=w.W.activityChallenge.monster;m.hp=1000;m.atkTimer=30;m.skillDelay=30;w.W.player.atkTimer=0;})()`);
      await wait('LG.debug.getSave().activities.points.sword >= 10', 8000);
      assert.equal(await evaluate('LG.debug.getSave().rebornTasks["4"]'), true);
      await wait('!LG.world.W.activityChallenge', 5000);
      await evaluate(`(()=>{const s=LG.debug.getSave();s.reborn=4;LG.debug.setNow(new Date(2026,10,23,10,0,0).getTime());LG.liveops.ensureMonth(s,LG.debug.now());LG.ui.open('month');LG.ui.handle('live-activity-tab','armor');})()`);
      await click('[data-act="live-activity-action"][data-arg="armor:1"]');
      await wait('LG.world.W.activityChallenge && LG.world.W.activityChallenge.id === "armor"');
      await evaluate(`(()=>{const w=LG.world,m=w.W.activityChallenge.monster;m.hp=1000;m.atkTimer=30;m.skillDelay=30;w.W.player.atkTimer=0;})()`);
      await wait('LG.debug.getSave().activities.points.armor >= 10', 8000);
      assert.equal(await evaluate('LG.debug.getSave().rebornTasks["5"]'), true);
      assert.equal(await evaluate('LG.debug.getSave().activities.dailyActions["2026-11-16:sword"]'), 1);
      assert.equal(await evaluate('LG.debug.getSave().activities.dailyActions["2026-11-23:armor"]'), 1);
      await wait('!LG.world.W.activityChallenge', 5000);
      await shot('live-activity-real-combat');
    });

    await test('世界 Boss 真实伤害、第一名奖励、回执防重与结算返图', async () => {
      await importHero('warrior', 100);
      await evaluate(`(()=>{const s=LG.debug.getSave();s.reborn=9;s.voucherCents=0;s.gems=0;s.equip.weapon.main.value=1000;s.settings.autoBattle=true;s.settings.autoSkill=false;LG.world.refreshStats();LG.debug.setNow(new Date(2026,10,30,11,30,0).getTime());LG.ui.open('worldboss');})()`);
      await click('[data-act="live-worldboss-enter"]');
      await wait('LG.world.W.mapId === "worldboss" && LG.world.W.monsters.some(m=>m.worldBoss)');
      const eventId = await evaluate('LG.world.W.worldBossEvent.eventId');
      await evaluate('LG.world.W.monsters.find(m=>m.worldBoss).atkTimer=30;LG.world.W.player.atkTimer=0');
      await wait(`(LG.debug.getSave().worldBoss.events[${JSON.stringify(eventId)}].participants[LG.debug.getSave().slotId]||{damage:0}).damage > 0`, 8000);
      await evaluate(`(()=>{const s=LG.debug.getSave(),w=LG.world,e=w.W.worldBossEvent,m=w.W.monsters.find(x=>x.worldBoss);s.equip.weapon.main.value=900000;e.hp=1;m.hp=1;m.atkTimer=30;w.refreshStats();w.W.player.atkTimer=0;})()`);
      await wait(`LG.debug.getSave().worldBoss.events[${JSON.stringify(eventId)}].status === "settled"`, 8000);
      const rewarded = await evaluate(`(()=>{const s=LG.debug.getSave(),id=${JSON.stringify(eventId)};return {v:s.voucherCents,g:s.gems,receipt:s.worldBoss.receipts[id],duplicate:LG.liveops.settleWorldBoss(s,id,{now:LG.debug.now()}),afterV:s.voucherCents,afterG:s.gems}})()`);
      assert.equal(rewarded.v, 600); assert.equal(rewarded.g, 300); assert.equal(rewarded.receipt, true);
      assert.equal(rewarded.afterV, 600); assert.equal(rewarded.afterG, 300);
      await shot('live-worldboss-settled');
      await wait('LG.world.W.mapId !== "worldboss"', 7000);
    });

    await test('独立 Boss HUD 与固定预警可躲，390/360/320 普通及双通道减少动效无遮挡', async () => {
      await importHero('warrior', 70);
      await evaluate(`(()=>{const s=LG.debug.getSave(),w=LG.world;s.settings.autoBattle=false;s.settings.autoSkill=false;s.settings.autoPotion=0;s.settings.reducedMotion=false;LG.ui.refreshTop();w.loadMap('activity:sword');w.W.monsters=[];w.W.obstacles=[];const p=w.W.player;p.x=900;p.y=500;p.hp=p.maxHp;p.invuln=0;const m=w.spawnMonster('firedragon',p.x+50,p.y,{isBoss:true,event:true});m.atkTimer=999;m.skillDelay=0;p.target=m;p.lock=m;window.__phaseBoss=m;})()`);
      await wait('window.__phaseBoss.casting && window.__phaseBoss.casting.progress > 0.05');
      await evaluate('LG.ui.tickHud()');
      const desktop = await evaluate(`(()=>{const w=LG.world,m=window.__phaseBoss,h=w.hud(),b=document.querySelector('#boss-hud'),t=document.querySelector('#target-box');return {boss:h.boss.name,casting:h.boss.casting.name,x:m.casting.x,y:m.casting.y,r:m.casting.radius,px:w.W.player.x,py:w.W.player.y,bossVisible:!b.classList.contains('is-hidden'),targetVisible:!t.classList.contains('is-hidden'),aria:b.getAttribute('aria-live'),pointer:getComputedStyle(b).pointerEvents,text:b.textContent}})()`);
      assert.equal(desktop.boss, '炎龙王'); assert.ok(desktop.casting && desktop.bossVisible && desktop.targetVisible);
      assert.equal(desktop.aria, null); assert.equal(desktop.pointer, 'none'); assert.match(desktop.text, /阶段 1\/3/);
      const desktopRects = await evaluate(rectHelper(['#boss-hud', '#target-box', '.vitals', '#skills']));
      const br = desktopRects['#boss-hud']; const tr = desktopRects['#target-box'];
      assert.ok(br.r <= tr.l || br.l >= tr.r || br.b <= tr.t || br.t >= tr.b, '桌面 Boss HUD 不得遮挡原目标框');
      await shot('live-boss-telegraph-desktop');
      await evaluate('LG.world.W.player.x += window.__phaseBoss.casting.radius + 100');
      const fixed = await evaluate('({x:window.__phaseBoss.casting.x,y:window.__phaseBoss.casting.y,r:window.__phaseBoss.casting.r})');
      await wait('!window.__phaseBoss.casting');
      const dodged = await evaluate(`(()=>{const p=LG.world.W.player;return {casting:window.__phaseBoss.casting,hp:p.hp,maxHp:p.maxHp}})()`);
      assert.equal(dodged.casting, null); assert.equal(dodged.hp, dodged.maxHp, '走出固定预警圈必须无伤');
      assert.ok(Math.abs(fixed.x - desktop.px) < 1 && Math.abs(fixed.y - desktop.py) < 1);

      // 每次通过真实换图取消旧读条，再生成三阶段 Boss；不直接伪造 casting 对象。
      await evaluate(`(()=>{window.__resetBossTelegraph=()=>{const w=LG.world;w.loadMap('activity:sword');w.W.monsters=[];w.W.obstacles=[];const p=w.W.player;p.x=900;p.y=500;p.hp=p.maxHp;p.mp=p.maxMp;p.dead=false;p.invuln=0;const m=w.spawnMonster('firedragon',p.x+50,p.y,{isBoss:true,event:true});m.hp=m.maxHp*.32;m.atkTimer=999;m.skillDelay=0;p.target=m;p.lock=m;window.__phaseBoss=m;};})()`);
      await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

      async function verifyBossViewport(width, height, mode, reduced) {
        await viewport(width, height, true);
        await evaluate('window.__resetBossTelegraph()');
        await wait('window.__phaseBoss.casting && window.__phaseBoss.casting.progress > 0.08 && document.querySelector("#boss-phase").textContent.includes("阶段 3/3") && !document.querySelector("#banner").classList.contains("is-hidden")');
        await evaluate('LG.ui.tickHud()');
        await noOverflow(`boss ${mode} ${width}x${height}`);
        const r = await evaluate(rectHelper(['#boss-hud', '#target-box', '#skills', '.vitals', '#mobile-tabs', '#banner']));
        const boss = r['#boss-hud']; const announcement = r['#banner'];
        assert.ok(boss.l >= 0 && boss.r <= width + 1 && boss.h > 55, JSON.stringify(r));
        assert.ok(announcement.visible && announcement.h > 0, `${mode} ${width} 阶段公告必须可见`);
        assert.ok(boss.r <= announcement.l || boss.l >= announcement.r || boss.b <= announcement.t || boss.t >= announcement.b, `${mode} ${width} 阶段公告不得遮挡 Boss HP/读条`);
        const touchSizes = await evaluate(`[...document.querySelectorAll('#skills .skill,.potions .pot,.potions .auto')].map(e=>{const r=e.getBoundingClientRect();return {w:r.width,h:r.height}})`);
        assert.ok(touchSizes.every(r => r.w >= 44 && r.h >= 44), `${mode} ${width} 触控区不得小于 44px: ${JSON.stringify(touchSizes)}`);
        for (const sel of ['#skills', '.vitals', '#mobile-tabs', '#target-box']) {
          const other = r[sel];
          assert.ok(boss.r <= other.l || boss.l >= other.r || boss.b <= other.t || boss.t >= other.b, `${mode} ${width} Boss HUD 遮挡 ${sel}: ${JSON.stringify(r)}`);
        }
        const geometry = await evaluate(`(()=>{const w=LG.world,c=window.__phaseBoss.casting,canvas=document.querySelector('#world'),cr=canvas.getBoundingClientRect(),z=w.W.cam.zoom||1,cx=cr.left+(c.x-w.W.cam.x)*z,cy=cr.top+(c.y-w.W.cam.y)*z,r=c.radius*z;const points={center:{x:cx,y:cy},right:{x:cx+r,y:cy},bottom:{x:cx,y:cy+r}};if(${width}<=380){points.top={x:cx,y:cy-r};points.left={x:cx-r,y:cy}}const selectors=['#boss-hud','#target-box','#banner','#tracker','#minimap-wrap','#skills','.vitals','.potions','#mobile-tabs'];const blocked=[];for(const [name,pt] of Object.entries(points)){if(pt.x<0||pt.x>innerWidth||pt.y<0||pt.y>innerHeight)blocked.push(name+':viewport');for(const sel of selectors){const e=document.querySelector(sel);if(!e||getComputedStyle(e).display==='none')continue;const r=e.getBoundingClientRect();if(pt.x>=r.left&&pt.x<=r.right&&pt.y>=r.top&&pt.y<=r.bottom)blocked.push(name+':'+sel);}}return {blocked,points}})()`);
        assert.deepEqual(geometry.blocked, [], `${mode} ${width} 角色/圈心与撤离边界被遮挡：${JSON.stringify(geometry)}`);
        const canvasProbe = await evaluate(`(()=>{const c=window.__phaseBoss.casting,arcs=[],rendered=[];const proto=CanvasRenderingContext2D.prototype,originalArc=proto.arc;proto.arc=function(){if(this.strokeStyle===c.color)rendered.push(arguments[2]);return originalArc.apply(this,arguments)};let renderReduced;try{LG.world.render();renderReduced=!rendered.some(r=>r<c.radius-1)}finally{proto.arc=originalArc}const ctx={save(){},restore(){},beginPath(){},fill(){},stroke(){},moveTo(){},lineTo(){},arc(x,y,r){arcs.push(r)}};LG.art.drawEnemyTelegraphs(ctx,{x:0,y:0,w:5000,h:5000},LG.world.W,${reduced});return {outer:arcs.filter(r=>Math.abs(r-c.radius)<.001).length,contracting:arcs.some(r=>r<c.radius-1),renderReduced,game:LG.debug.getSave().settings.reducedMotion,system:matchMedia('(prefers-reduced-motion: reduce)').matches}})()`);
        assert.ok(canvasProbe.outer >= 2, '深色与亮色固定外边界及进度弧必须保留');
        assert.equal(canvasProbe.contracting, !reduced, `${mode} 的 Canvas 收缩分支错误`);
        assert.equal(canvasProbe.renderReduced, reduced, `${mode} 的 world.render 未合并系统/游戏减少动效`);
        assert.equal(canvasProbe.system, mode === 'system-reduced');
        assert.equal(canvasProbe.game, mode === 'game-reduced');
        await shot(`live-boss-mobile-${width}-${mode}`);
      }

      for (const [width, height] of [[390, 844], [360, 640], [320, 568]]) await verifyBossViewport(width, height, 'normal', false);
      await evaluate('LG.ui.handle("toggle","reducedMotion");LG.ui.refreshTop()');
      assert.ok(await evaluate('LG.debug.getSave().settings.reducedMotion && document.documentElement.classList.contains("reduce-motion")'));
      for (const [width, height] of [[390, 844], [360, 640], [320, 568]]) await verifyBossViewport(width, height, 'game-reduced', true);
      await evaluate('LG.ui.handle("toggle","reducedMotion");LG.ui.refreshTop()');
      await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await wait('matchMedia("(prefers-reduced-motion: reduce)").matches && !LG.debug.getSave().settings.reducedMotion');
      for (const [width, height] of [[390, 844], [360, 640], [320, 568]]) await verifyBossViewport(width, height, 'system-reduced', true);
      await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      await evaluate('LG.world.loadMap("town");LG.ui.tickHud()');
      assert.ok(await evaluate('document.querySelector("#boss-hud").classList.contains("is-hidden")'));
    });

    await test('AI 离线成长不被回游压低且 whale 始终战力榜一', async () => {
      const rank = await evaluate(`(()=>{const s=LG.debug.getSave(),LO=LG.liveops;s.level=100;s.reborn=9;s.equip.weapon.main.value=900000;LG.world.refreshStats();LO.updateAI(s,{now:LG.debug.now()+3600000});const old=s.ai.actors[0].power;s.level=1;s.reborn=0;s.equip.weapon.main.value=1;LG.world.refreshStats();LO.updateAI(s,{now:LG.debug.now()+7200000});const power=LG.world.W.player.stats.power,r=LO.aiRankings(s,'power');return {old,kept:s.ai.actors[0].power,player:power,first:r[0].id,whale:s.ai.actors.find(a=>a.id==='whale').power,maxNormal:Math.max(...s.ai.actors.filter(a=>!a.whale).map(a=>a.power)),sorted:r.every((v,i,a)=>!i||a[i-1].power>=v.power)}})()`);
      assert.ok(rank.kept >= rank.old && rank.kept > rank.player);
      assert.equal(rank.first, 'whale'); assert.ok(rank.whale > rank.maxNormal && rank.sorted);
      await evaluate('LG.ui.open("ai");LG.ui.handle("live-ai-talk","ai-1:map")');
      assert.ok((await evaluate('document.querySelector("#panel-body").textContent')).includes('本地模拟侠客'));
      await shot('live-ai-local-ranking');
      await evaluate('LG.ui.closeAll()');
    });

    await test('三住宅真实购买、路径入门、休息、全容量展示与重载恢复', async () => {
      await importHero('warrior', 100);
      await evaluate(`(()=>{const s=LG.debug.getSave();s.gold=1000000;s.gems=10000;s.artifacts.pieces['overlord-crown']=true;s.settings.autoBattle=false;})()`);
      for (const id of ['apartment', 'mansion', 'villa']) {
        await evaluate(`LG.ui.open('housing');LG.ui.handle('live-home-buy','${id}');LG.ui.handle('live-home-enter','${id}')`);
        await wait(`LG.world.W.homeId === '${id}'`, 15000);
        assert.equal(await evaluate('LG.debug.getSave().housing.current'), id);
        assert.equal(await evaluate('LG.world.W.map.safe'), true);
        const caps = await evaluate(`(()=>{const h=LG.LIVE.HOMES.find(x=>x.id==='${id}');LG.ui.open('housing');return {expected:h.racks+h.displays,actual:document.querySelectorAll('[data-act="live-home-display"]').length}})()`);
        assert.equal(caps.actual, caps.expected);
        await evaluate('LG.debug.advance(600001);LG.world.W.player.hp=1;LG.world.W.player.mp=1');
        await click('[data-act="live-home-rest"]');
        const rested = await evaluate(`(()=>{const s=LG.debug.getSave(),p=LG.world.W.player;return {hp:p.hp,maxHp:p.maxHp,mp:p.mp,maxMp:p.maxMp,last:s.housing.lastRestAt,now:LG.debug.now(),toast:document.querySelector('#toast').textContent}})()`);
        assert.ok(rested.hp === rested.maxHp && rested.mp === rested.maxMp, JSON.stringify(rested));
        if (id === 'apartment') {
          await evaluate(`(()=>{const s=LG.debug.getSave(),id=s.equip.weapon.id;document.querySelector('#home-display-ref').value='item:'+id;LG.ui.handle('live-home-display','racks:0');LG.ui.handle('live-home-display','racks:1');document.querySelector('#home-display-ref').value='artifact:overlord-crown';LG.ui.handle('live-home-display','displays:0');window.__displayItem=id;})()`);
          const shown = await evaluate(`(()=>{const s=LG.debug.getSave(),it=s.equip.weapon;return {r0:s.housing.racks.apartment[0].id,r1:s.housing.racks.apartment[1].id,a:s.housing.displays.apartment[0].id,equipped:s.equip.weapon.id===window.__displayItem,locked:it.locked,display:it.displayLocked}})()`);
          assert.equal(shown.r0, shown.r1); assert.equal(shown.a, 'overlord-crown'); assert.ok(shown.equipped && shown.locked && shown.display);
          await evaluate(`LG.ui.handle('live-home-remove','racks:0')`);
          assert.equal(await evaluate('LG.debug.getSave().equip.weapon.locked'), true, '另一展示引用仍应保留锁');
          await evaluate(`LG.ui.handle('live-home-remove','racks:1')`);
          assert.equal(await evaluate('LG.debug.getSave().equip.weapon.displayLocked'), false);
          await shot('live-home-apartment-display');
        }
        if (id === 'villa') await shot('live-home-villa');
        await evaluate('LG.ui.handle("live-home-leave")');
        assert.equal(await evaluate('LG.world.W.mapId'), 'town');
        assert.equal(await evaluate('LG.debug.getSave().housing.current'), null);
      }
      await evaluate(`LG.ui.open('housing');LG.ui.handle('live-home-enter','villa');LG.debug.flush()`);
      await wait('LG.world.W.homeId === "villa"', 15000);
      await evaluate('LG.debug.flush()');
      await navigate();
      await wait('LG.world.W.homeId === "villa" && LG.debug.getSave().housing.current === "villa"');
      assert.equal(await evaluate('LG.debug.getSave().housing.displays.apartment[0].id'), 'overlord-crown');
      await evaluate('LG.ui.open("housing");LG.ui.handle("live-home-leave");LG.ui.closeAll()');
    });

    await test('主线真实击杀发奖、石剑资格防重与第十章分权行动', async () => {
      await importHero('warrior', 100);
      await evaluate(`(()=>{const s=LG.debug.getSave();s.reborn=9;s.equip.weapon.main.value=900000;s.settings.autoBattle=true;s.settings.autoSkill=false;LG.world.refreshStats();LG.world.loadMap('town');LG.world.W.player.x=700;LG.world.W.player.y=285;window.__storyAction=LG.world.storyAction('enterCity');})()`);
      assert.equal(await evaluate('window.__storyAction.ok'), true);
      await evaluate(`(()=>{const s=LG.debug.getSave(),w=LG.world;s.story.kills.normal=30;w.loadMap('village');w.W.monsters.forEach(m=>m.dead=true);const p=w.W.player,m=w.spawnMonster('wolfking',p.x+40,p.y,{isBoss:true,event:true,trial:true});m.hp=100;m.atkTimer=30;p.target=m;p.lock=m;p.atkTimer=0;})()`);
      await wait('LG.debug.getSave().story.kills.wolfking >= 1', 8000);
      await evaluate('LG.ui.open("story");LG.ui.handle("live-story-complete")');
      assert.equal(await evaluate('LG.debug.getSave().story.chapter'), 2);
      assert.equal(await evaluate('LG.debug.getSave().artifacts.pieces["overlord-crown"]'), true);
      await evaluate(`(()=>{const s=LG.debug.getSave(),w=LG.world;s.story.chapter=5;s.reborn=4;s.story.kills.swordPhantom=1;s.story.actions.refusePower=false;w.loadMap('town');w.W.player.x=955;w.W.player.y=335;window.__storyAction=w.storyAction('refusePower');LG.ui.open('story');LG.ui.handle('live-story-complete');})()`);
      assert.equal(await evaluate('window.__storyAction.ok'), true);
      assert.equal(await evaluate('LG.debug.getSave().story.stoneSwordEligible'), true);
      await evaluate('LG.ui.open("stone")');
      await click('[data-act="live-pull-sword"]');
      assert.equal(await evaluate('LG.debug.getSave().story.stoneSwordPulled'), true);
      const secondPull = await evaluate('LG.liveops.pullStoneSword(LG.debug.getSave())');
      assert.equal(secondPull.ok, false);
      await shot('live-stone-sword-qualified');
      await evaluate(`(()=>{const s=LG.debug.getSave(),w=LG.world;s.story.chapter=10;s.reborn=9;s.story.kills.skyExecutioner=1;s.story.actions.rewrite=false;w.loadMap('town');w.W.player.x=700;w.W.player.y=285;window.__storyAction=w.storyAction('rewrite');LG.ui.open('story');LG.ui.handle('live-story-complete');})()`);
      assert.equal(await evaluate('window.__storyAction.ok'), true);
      const final = await evaluate(`(()=>{const s=LG.debug.getSave();return {chapter:s.story.chapter,title:s.title,core:s.artifacts.pieces['overlord-core'],done:s.story.completed['10']}})()`);
      assert.equal(final.chapter, 11); assert.equal(final.title, 'covenant'); assert.ok(final.core && final.done);
      await shot('live-story-complete');
      await evaluate('LG.ui.closeAll()');
    });

    await test('救世甲由真实致死攻击原地复活并保留 60 秒恢复余数', async () => {
      await importHero('mage', 100);
      const before = await evaluate(`(()=>{const s=LG.debug.getSave(),w=LG.world;s.story.chapter=7;s.artifacts.savior.repaired=true;s.artifacts.savior.charges=1;s.artifacts.savior.anchorAt=0;s.settings.autoBattle=false;w.loadMap('village');w.W.monsters.forEach(m=>m.dead=true);w.W.obstacles=[];const p=w.W.player;p.x=900;p.y=800;p.inCamp=false;p.hp=1;p.invuln=0;const m=w.spawnMonster('sguard',p.x+5,p.y);m.st.atk=10000000;m.atkTimer=0;window.__revivePos={x:p.x,y:p.y};return {now:LG.debug.now()}})()`);
      await wait('LG.debug.getSave().artifacts.savior.charges === 0 && !LG.world.W.player.dead && LG.world.W.player.hp === LG.world.W.player.maxHp', 5000);
      const revived = await evaluate(`(()=>{const s=LG.debug.getSave(),p=LG.world.W.player;return {action:s.story.actions.saviorRevive,invuln:p.invuln,x:p.x,y:p.y,anchor:s.artifacts.savior.anchorAt}})()`);
      assert.ok(revived.action && revived.invuln > 0);
      const revivePos = await evaluate('window.__revivePos');
      assert.ok(Math.abs(revived.x - revivePos.x) < 1 && Math.abs(revived.y - revivePos.y) < 1, JSON.stringify({ revived, revivePos }));
      await evaluate('LG.debug.advance(60500)');
      await wait('LG.debug.getSave().artifacts.savior.charges === 1', 4000);
      assert.equal(await evaluate('LG.debug.getSave().artifacts.savior.anchorAt'), revived.anchor + 60000);
      await shot('live-savior-real-revive');
    });

    await test('四职业燧星铳均为真实单体弹道、命中和击杀', async () => {
      for (const cls of ['warrior', 'mage', 'taoist', 'talisman']) {
        await importHero(cls, 100);
        await evaluate(`(()=>{const s=LG.debug.getSave();s.gun.unlocked=true;s.gold=100000;s.settings.autoBattle=true;s.settings.autoSkill=false;LG.ui.open('gun');LG.ui.handle('live-buy-gun');const gun=s.bag.find(it=>it.gun);LG.ui.handle('equip',gun.id);s.equip.weapon.main.value=5000;LG.world.refreshStats();})()`);
        const weapon = await evaluate(`(()=>{const s=LG.debug.getSave(),w=s.equip.weapon;return {gun:w.gun,range:LG.world.W.player.range,speed:w.projectileSpeed,radius:w.radius,power:w.damagePower}})()`);
        assert.ok(weapon.gun && weapon.range === 320 && weapon.speed === 720 && weapon.radius === 6 && weapon.power === 1.25);
        await evaluate(`(()=>{const w=LG.world,p=w.W.player;w.loadMap('village');w.W.monsters.forEach(m=>m.dead=true);const m=w.spawnMonster('sguard',p.x+300,p.y);m.hp=m.maxHp=100000;m.atkTimer=30;p.target=m;p.lock=m;p.atkTimer=0;p.manualT=0;window.__gunMob=m;window.__gunKills=LG.debug.getSave().gun.kills;})()`);
        await wait('LG.world.W.projectiles.some(p=>p.gun)', 5000);
        const projectile = await evaluate(`(()=>{const p=LG.world.W.projectiles.find(p=>p.gun);return {single:p.single,pierce:p.pierce,speed:p.speed,size:p.size}})()`);
        assert.ok(projectile.single && !projectile.pierce && projectile.speed === 720 && projectile.size === 6);
        await wait('window.__gunMob.hp < window.__gunMob.maxHp', 5000);
        await evaluate('window.__gunMob.hp=100;LG.world.W.player.atkTimer=0');
        await wait('LG.debug.getSave().gun.kills > window.__gunKills', 6000);
        if (cls === 'warrior') await shot('live-gun-four-classes');
      }
      await evaluate('LG.ui.closeAll()');
    });

    await test('科技主城出生点、四旧 NPC 与新地点均可沿短路径抵达', async () => {
      await importHero('warrior', 100);
      const paths = await evaluate(`(()=>{const w=LG.world;w.loadMap('town');const targets=w.W.npcs.slice(0,4).map(n=>({id:n.id,x:n.x,y:n.y})).concat([{id:'north',x:700,y:285},{id:'hangar',x:455,y:385},{id:'stone',x:955,y:335},{id:'alley',x:525,y:715}].concat(LG.LIVE.HOMES.map(h=>({id:h.id,x:h.door.x,y:h.door.y-55}))));const out=[];for(const t of targets){const p=w.W.player;p.x=700;p.y=500;p.moveTo=null;w.W.path=[];w.W.pendingHome=null;w.setDestination(t.x,t.y);let steps=0;while(p.moveTo&&steps<2000){w.update(.05);steps++}out.push({id:t.id,steps,d:Math.hypot(p.x-t.x,p.y-t.y),inside:w.W.buildings.some(b=>p.x>b.x&&p.x<b.x+b.w&&p.y>b.y&&p.y<b.y+b.h)})}return out})()`);
      for (const p of paths) assert.ok(p.d < 4 && !p.inside, JSON.stringify(p));
      await shot('live-tech-city-paths');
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

    await test('美术升级后角色、怪物与装饰均可绘制且住宅无幽灵玩家', async () => {
      await importHero('warrior', 90);
      const field = await evaluate(`(()=>{const w=LG.world;w.loadMap('village');w.render();return {monsters:w.W.monsters.length,ok:true}})()`);
      assert.ok(field.ok);
      const home = await evaluate(`(()=>{const w=LG.world,s=LG.debug.getSave();s.housing.owned.apartment=true;w.loadMap('home:apartment');w.render();return {home:w.W.homeId,others:w.minimap().others.length}})()`);
      assert.equal(home.home, 'apartment');
      assert.equal(home.others, 0, '住宅不显示其它玩家');
      await evaluate('LG.ui.closeAll()');
    });

    await test('第八章发现枪商即可解锁购买并可在章节内买枪', async () => {
      await importHero('warrior', 90);
      const before = await evaluate(`(()=>{const s=LG.debug.getSave();s.story.chapter=8;s.gold=0;s.gun.unlocked=false;s.gun.owned=false;LG.world.loadMap('town');return s.bag.some(i=>i.gun)})()`);
      assert.equal(before, false);
      const merchant = await evaluate(`LG.world.W.npcs.some(n=>n.id==='gun')`);
      assert.equal(merchant, true, '第八章主城可见暗巷枪商');
      await evaluate(`(()=>{LG.world.W.player.x=525;LG.world.W.player.y=715;LG.ui.open('story');LG.ui.handle('live-story-action','enterAlley');LG.ui.closeAll();})()`);
      const after = await evaluate(`(()=>{const s=LG.debug.getSave();return {unlocked:s.gun.unlocked,gold:s.gold}})()`);
      assert.equal(after.unlocked, true, '对话后解锁购买权限');
      assert.ok(after.gold >= 36000, '发放采购额度');
      await shot('live-chapter8-gun-unlock');
      await evaluate('LG.ui.closeAll()');
    });

    await test('原创音频单上下文、场景续播、独立静音、隐藏暂停与切角色不叠播', async () => {
      await importHero('talisman', 60);
      const audioDefaults = await evaluate('LG.debug.getSave().settings');
      assert.equal(audioDefaults.musicVolume, 82);
      assert.equal(audioDefaults.sfxVolume, 100);
      await evaluate(`(()=>{const s=LG.debug.getSave();s.settings.music=true;s.settings.sfx=true;s.settings.musicVolume=30;s.settings.sfxVolume=65;s.settings.autoBattle=false;LG.debug.unlockAudio();})()`);
      await wait('LG.debug.audio() && LG.debug.audio().contextState === "running" && LG.debug.audio().scheduling', 5000);
      const initial = await evaluate('LG.debug.audio()');
      assert.equal(initial.contextsCreated, 1); assert.equal(initial.bpm, 120); assert.equal(initial.bars, 32); assert.equal(initial.seconds, 64);
      await evaluate(`(()=>{const w=LG.world;w.loadMap('village');const p=w.W.player,m=w.spawnMonster('sguard',p.x+200,p.y);p.target=m;p.lock=m;})()`);
      await wait('LG.debug.audio().scene === "combat"');
      await evaluate('LG.world.W.player.target.st.boss=true');
      await wait('LG.debug.audio().scene === "boss"');
      const continued = await evaluate('LG.debug.audio()');
      assert.equal(continued.contextsCreated, 1); assert.ok(continued.transportSeconds >= initial.transportSeconds);
      await evaluate('LG.world.W.player.target=null;LG.world.W.player.lock=null;LG.ui.open("settings");if(LG.debug.getSave().settings.music)LG.ui.handle("toggle","music")');
      await wait('!LG.debug.audio().scheduling && LG.debug.audio().musicSources === 0');
      const sfxOn = await evaluate(`(()=>{const w=LG.world,p=w.W.player,s=LG.debug.getSave();p.hp=p.maxHp/2;p.potionCd=0;s.potions.hp=10;const used=w.usePotion('hp');return {used,sfx:s.settings.sfx,music:s.settings.music,active:LG.debug.audio().activeSources,contexts:LG.debug.audio().contextsCreated}})()`);
      assert.ok(sfxOn.used && sfxOn.sfx && !sfxOn.music && sfxOn.active > 0 && sfxOn.contexts === 1);
      await delay(400);
      await evaluate('if(LG.debug.getSave().settings.sfx)LG.ui.handle("toggle","sfx")');
      const sfxOff = await evaluate(`(()=>{const w=LG.world,p=w.W.player;p.hp=p.maxHp/2;p.potionCd=0;const used=w.usePotion('hp');return {used,active:LG.debug.audio().activeSources,sfx:LG.debug.getSave().settings.sfx}})()`);
      assert.ok(sfxOff.used && !sfxOff.sfx && sfxOff.active === 0);
      await evaluate('LG.ui.handle("toggle","music");LG.ui.handle("toggle","sfx")');
      await wait('LG.debug.audio().scheduling');
      await evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'))`);
      await wait('!LG.debug.audio().scheduling && LG.debug.audio().activeSources === 0 && LG.debug.audio().contextState === "suspended"');
      await evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'));LG.debug.unlockAudio()`);
      await wait('LG.debug.audio().contextState === "running" && LG.debug.audio().scheduling');
      await importHero('mage', 60);
      const switched = await evaluate('LG.debug.audio()');
      assert.equal(switched.contextsCreated, 1); assert.ok(switched.activeSources < 40);
      await shot('live-audio-independent-settings');
      await evaluate('LG.ui.closeAll()');
    });

    await test('414/430/768/1024/1920 与既有断点均无横向溢出、无外部请求和未捕获异常', async () => {
      for (const [width, height, mobile] of [[414, 896, true], [430, 932, true], [768, 1024, true], [1024, 768, false], [1440, 900, false], [1920, 1080, false]]) {
        await viewport(width, height, mobile);
        await noOverflow(`${width}x${height}`);
        await shot(`live-viewport-${width}`);
      }
      const external = requests.filter((url) => !url.startsWith(`http://127.0.0.1:${PORT}/`) && !url.startsWith('data:') && !url.startsWith('blob:'));
      assert.deepEqual(external, []);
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
