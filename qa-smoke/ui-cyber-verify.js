'use strict';

/**
 * 界面融合 + 科技炫彩 视觉验收脚本（仅取证，不修改项目源码 / 项目测试）。
 *
 * 流程：
 *  1. 源码开发模式启动 Electron（清除 ELECTRON_RUN_AS_NODE、独立 user-data-dir、独立 CDP 端口）
 *  2. 通过 CDP 在桌宠页调用 window.buddyAPI.companionOpen('phone') 打开陪伴窗
 *  3. 挂到 companion.html target，按 420×780 与 380×640 两个 CSS 视口取证
 *  4. 覆盖：手机首页 / 背包页（未选中 + 选中 + 赠送按钮态）/ 成就页 / 联机 launcher / #app-pvp 全屏大厅
 *  5. 溢出 / 截断 / 重叠 / 滤镜 / 对比度探针
 *  6. pvp.enabled=false 零联机 DOM 验证
 *  7. 结束时关闭自己启动的 Electron 进程
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.UI_CDP_PORT || 9388);
const UD = path.join(OUT_DIR, `ui-userdata-${Date.now()}`);
const REPORT_PATH = path.join(OUT_DIR, 'ui-cyber-report.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[UI]', ...a);

const report = {
  startedAt: new Date().toISOString(),
  port: PORT,
  userDataDir: UD,
  phases: {},
  assertions: [],
  shots: {}
};

function assert(name, ok, detail) {
  report.assertions.push({ name, ok: Boolean(ok), detail: detail === undefined ? null : detail });
  log(ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail));
}

/* ───────────── HTTP / CDP ───────────── */

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(4000, () => { req.destroy(new Error('timeout ' + url)); });
  });
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
  }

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
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { lastErr = e; }
    await sleep(250);
  }
  throw new Error(`等待超时：${label}${lastErr ? ' / ' + lastErr.message : ''}`);
}

async function listTargets() {
  return httpJson(`http://127.0.0.1:${PORT}/json/list`);
}

async function attach(targetId) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  return sessionId;
}

async function evalIn(sessionId, expr) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: expr, awaitPromise: true, returnByValue: true
  }, sessionId);
  if (r.exceptionDetails) {
    throw new Error('页面求值异常：' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function clickSelector(sessionId, selector) {
  const pt = await evalIn(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const b = el.getBoundingClientRect();
    return { x: +(b.x + b.width / 2).toFixed(1), y: +(b.y + b.height / 2).toFixed(1) };
  })()`);
  if (!pt) throw new Error('clickSelector 找不到元素：' + selector);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, sessionId);
  return pt;
}

async function rightClickSelector(sessionId, selector) {
  const pt = await evalIn(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const b = el.getBoundingClientRect();
    return { x: +(b.x + 8).toFixed(1), y: +(b.y + 8).toFixed(1) };
  })()`);
  if (!pt) throw new Error('rightClickSelector 找不到元素：' + selector);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'right', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'right', clickCount: 1 }, sessionId);
  return pt;
}

async function screenshot(sessionId, file, w, h) {
  const r = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
    clip: { x: 0, y: 0, width: w, height: h, scale: 1 }
  }, sessionId);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return file;
}

async function applyViewport(sessionId, w, h) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, sessionId);
  await sleep(600);
  return evalIn(sessionId, '({w: window.innerWidth, h: window.innerHeight})');
}

/* ───────────── 页面内探针 ───────────── */

/** 通用几何 + 溢出 + 滤镜探针。 */
const PROBE = `(() => {
  const R = (sel) => {
    const el = typeof sel === 'string' ? document.querySelector(sel) : sel;
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1),
      right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1),
      display: cs.display, visibility: cs.visibility,
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
      filter: cs.filter || 'none',
      color: cs.color, bg: cs.backgroundColor
    };
  };
  const overflow = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    return {
      scrollW: el.scrollWidth, clientW: el.clientWidth,
      scrollH: el.scrollHeight, clientH: el.clientHeight,
      xOverflow: el.scrollWidth - el.clientWidth,
      yOverflow: el.scrollHeight - el.clientHeight
    };
  };
  /** 找出被截断（内容宽度 > 可用宽度）的叶子文本节点（装饰性绝对定位容器不算）。 */
  const clipped = [];
  for (const el of document.querySelectorAll('button, b, span, small, p, h2, div')) {
    if (el.children.length > 0) continue;
    if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
    const cs = getComputedStyle(el);
    if (cs.overflow === 'hidden' && el.scrollWidth - el.clientWidth > 2 && el.textContent.trim()) {
      clipped.push({ tag: el.tagName, cls: el.className, text: el.textContent.trim().slice(0, 30), over: el.scrollWidth - el.clientWidth });
    }
  }
  return {
    inner: { w: window.innerWidth, h: window.innerHeight },
    docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    docOverflowY: document.documentElement.scrollHeight - window.innerHeight,
    tabs: Array.from(document.querySelectorAll('.win-tab')).map((n) => ({ tab: n.dataset.tab, text: n.textContent, active: n.classList.contains('is-active') })),
    dock: Array.from(document.querySelectorAll('[data-dock]')).map((n) => ({ dock: n.dataset.dock, text: n.textContent.trim() })),
    bagTitle: (document.querySelector('#bag-title') || {}).textContent || null,
    bagSub: (document.querySelector('#bag-sub') || {}).textContent || null,
    bagTip: (document.querySelector('#bag-tip') || {}).textContent || null,
    bagCount: (document.querySelector('#bag-count') || {}).textContent || null,
    slots: document.querySelectorAll('#bag-grid .bag-slot').length,
    phoneSlots: document.querySelectorAll('#phone-grid .phone-slot').length,
    items: document.querySelectorAll('#bag-grid .bag-slot.has-item').length,
    selected: document.querySelectorAll('#bag-grid .bag-slot.is-selected').length,
    giftDisabled: (document.querySelector('#btn-gift') || {}).disabled,
    giftText: (document.querySelector('#btn-gift') || {}).textContent || null,
    detailHidden: (document.querySelector('#detail-card') || { classList: { contains: () => true } }).classList.contains('is-hidden'),
    detailName: (document.querySelector('#detail-name') || {}).textContent || null,
    detailRarity: (document.querySelector('#detail-rarity') || {}).textContent || null,
    detailLore: (document.querySelector('#detail-lore') || {}).textContent || null,
    statCells: Array.from(document.querySelectorAll('#bag-stats .stat-cell')).map((n) => n.textContent.trim()),
    checkinText: (document.querySelector('#btn-checkin') || {}).textContent || null,
    launcher: R('#pvp-launcher'),
    grid: R('#phone-grid'),
    gridWrap: R('.phone-grid-wrap'),
    widget: R('.widget-clock'),
    wx: R('.widget-weather'),
    dockBox: R('.phone-dock'),
    search: R('.phone-search'),
    bagPanel: R('.bag-panel'),
    bagDetail: R('.bag-detail'),
    giftBtn: R('#btn-gift'),
    checkinBtn: R('#btn-checkin'),
    overflow: {
      pageBag: overflow('#page-bag'),
      gridWrap: overflow('.phone-grid-wrap'),
      appPvpScroll: overflow('.pvp-app-scroll')
    },
    clipped: clipped.slice(0, 12),
    hook: {
      tab: window.__buddyCompanion ? window.__buddyCompanion.tab() : null,
      mode: window.__buddyCompanion ? window.__buddyCompanion.mode() : null,
      app: window.__buddyCompanion ? window.__buddyCompanion.app() : null,
      affection: window.__buddyCompanion && window.__buddyCompanion.state() ? window.__buddyCompanion.state().affection : null
    }
  };
})()`;

const PROBE_ACHV = `(() => {
  const box = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1) };
  };
  const page = document.querySelector('#page-achievement');
  return {
    pageHidden: page ? page.classList.contains('is-hidden') : null,
    head: (document.querySelector('.achv-head h2') || {}).textContent || null,
    sub: (document.querySelector('.achv-head p') || {}).textContent || null,
    tabs: Array.from(document.querySelectorAll('.achv-tab')).map((n) => ({ t: n.dataset.achvTab, active: n.classList.contains('is-active'), text: n.textContent })),
    cards: document.querySelectorAll('.achv-card').length,
    summary: (document.querySelector('.achv-summary') || {}).textContent || null,
    footer: (document.querySelector('#achv-footer') || {}).textContent || null,
    back: box('#achv-back'),
    list: box('#achv-list'),
    page: box('#page-achievement'),
    docOverflowX: document.documentElement.scrollWidth - window.innerWidth
  };
})()`;

const PROBE_PVP_APP = `(() => {
  const app = document.getElementById('app-pvp');
  const lobby = document.getElementById('pvp-lobby-root');
  const panel = document.querySelector('.pvp-app-lobby .pvp-panel');
  const inputs = Array.from(document.querySelectorAll('.pvp-app-lobby .pvp-input, .pvp-app-lobby .pvp-select'));
  const btns = Array.from(document.querySelectorAll('.pvp-app-lobby .pvp-btn'));
  const over = (el) => el ? { scrollW: el.scrollWidth, clientW: el.clientWidth, over: el.scrollWidth - el.clientWidth } : null;
  return {
    exists: Boolean(app),
    hidden: app ? app.classList.contains('is-hidden') : null,
    lobbyChildren: lobby ? lobby.children.length : 0,
    panel: panel ? (() => { const b = panel.getBoundingClientRect(); return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), right: +b.right.toFixed(1) }; })() : null,
    inputOverflow: inputs.map((el) => ({ id: el.id || el.className, ...over(el) })).filter((r) => r.over > 1),
    btnOverflow: btns.map((el) => ({ text: el.textContent.trim().slice(0, 12), ...over(el) })).filter((r) => r.over > 1),
    scrollOverflow: over(document.querySelector('.pvp-app-scroll')),
    appOverflowX: app ? app.scrollWidth - app.clientWidth : null
  };
})()`;

const PROBE_DISABLED = `(() => ({
  launcher: Boolean(document.getElementById('pvp-launcher')),
  appPvp: Boolean(document.getElementById('app-pvp')),
  pvpNodes: document.querySelectorAll('[class*="pvp-"]').length,
  panels: document.querySelectorAll('.pvp-panel').length,
  gridH: document.getElementById('phone-grid') ? document.getElementById('phone-grid').getBoundingClientRect().height : 0,
  slots: document.querySelectorAll('#phone-grid .phone-slot').length,
  dock: Array.from(document.querySelectorAll('[data-dock]')).map((n) => n.dataset.dock)
}))()`;

/* ───────────── 断言 ───────────── */

function checkCommon(p, tag) {
  assert(`[${tag}] 根文档无横向溢出`, p.docOverflowX <= 0, p.docOverflowX);
  assert(`[${tag}] 顶部仅两个页签（手机 / 背包）`, p.tabs.length === 2
    && p.tabs.map((t) => t.tab).join(',') === 'phone,bag', p.tabs);
  assert(`[${tag}] dock 仅一个背包入口 + 桌面 + 设置`, p.dock.map((d) => d.dock).join(',') === 'bag,home,settings', p.dock);
  assert(`[${tag}] 标题栏 / 小组件 / dock 零 backdrop-filter`,
    p.widget.backdrop === 'none' && p.dockBox.backdrop === 'none' && p.launcher && p.launcher.backdrop === 'none',
    { widget: p.widget.backdrop, dock: p.dockBox.backdrop, launcher: p.launcher && p.launcher.backdrop });
  assert(`[${tag}] 关键元素零 filter（无 blur / drop-shadow）`,
    [p.widget, p.dockBox, p.bagPanel, p.bagDetail, p.giftBtn, p.launcher].every((r) => !r || r.filter === 'none'),
    { widget: p.widget.filter, dock: p.dockBox.filter, bagPanel: p.bagPanel.filter, gift: p.giftBtn.filter });
}

function checkHome(p, tag) {
  checkCommon(p, tag);
  assert(`[${tag}] 首页：#pvp-launcher 存在且高 60px`, p.launcher && Math.abs(p.launcher.h - 60) <= 1, p.launcher);
  assert(`[${tag}] 首页：launcher 在 #phone-grid 之上（无重叠）`,
    p.launcher && p.grid && p.launcher.bottom <= p.grid.y + 0.5,
    { launcherBottom: p.launcher && p.launcher.bottom, gridTop: p.grid && p.grid.y });
  assert(`[${tag}] 首页：24 个桌面槽位仍在`, p.phoneSlots === 24, p.phoneSlots);
  assert(`[${tag}] 首页：天气 / 时钟小组件可见`, p.widget.w > 0 && p.wx.w > 0, { clock: p.widget, wx: p.wx });
  assert(`[${tag}] 首页：dock 与搜索栏在视口内`, p.dockBox.bottom <= p.inner.h + 0.5 && p.search.bottom <= p.inner.h + 0.5,
    { dockBottom: p.dockBox.bottom, searchBottom: p.search.bottom, vh: p.inner.h });
  assert(`[${tag}] 首页：无文本截断`, p.clipped.length === 0, p.clipped);
}

function checkBag(p, tag, expectSelected) {
  checkCommon(p, tag);
  assert(`[${tag}] 背包：标题统一为「背包 · 赠送」`, p.bagTitle === '背包 · 赠送', p.bagTitle);
  assert(`[${tag}] 背包：格子数与物品数合理`, p.slots >= 45 && p.items > 0, { slots: p.slots, items: p.items });
  assert(`[${tag}] 背包：统计四格齐全`, p.statCells.length === 4, p.statCells);
  assert(`[${tag}] 背包：签到按钮在视口内`, p.checkinBtn.right <= p.inner.w + 0.5 && p.checkinBtn.x >= -0.5, p.checkinBtn);
  assert(`[${tag}] 背包：详情区在视口内`, p.bagDetail.bottom <= p.inner.h + 0.5, p.bagDetail);
  if (expectSelected) {
    assert(`[${tag}] 背包：已选中 1 件`, p.selected === 1, p.selected);
    assert(`[${tag}] 背包：选中后赠送按钮可用（无需切页）`, p.giftDisabled === false, p.giftText);
    assert(`[${tag}] 背包：详情卡显示名称 / 稀有度 / 背景故事`,
      !p.detailHidden && Boolean(p.detailName) && Boolean(p.detailRarity) && Boolean(p.detailLore),
      { name: p.detailName, rarity: p.detailRarity, lore: (p.detailLore || '').slice(0, 24) });
  } else {
    assert(`[${tag}] 背包：未选中时赠送按钮禁用并给出引导`,
      p.giftDisabled === true && /先点一件纪念物/.test(p.giftText || ''), p.giftText);
  }
  assert(`[${tag}] 背包：页面无横向溢出`, !p.overflow.pageBag || p.overflow.pageBag.xOverflow <= 0, p.overflow.pageBag);
  assert(`[${tag}] 背包：无文本截断`, p.clipped.length === 0, p.clipped);
}

/* ───────────── 主流程 ───────────── */

async function main() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(UD, { recursive: true });

  const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const args = [ROOT, `--user-data-dir=${UD}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'];
  log('启动 Electron：', electronExe, args.join(' '));
  child = spawn(electronExe, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});

  const version = await waitFor(() => httpJson(`http://127.0.0.1:${PORT}/json/version`), 30000, 'CDP /json/version');
  log('CDP 就绪：', version.Browser);
  cdp = await new CDP(version.webSocketDebuggerUrl).connect();

  const petTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /pet\.html/.test(t.url));
  }, 30000, 'pet.html target');
  const petSession = await attach(petTarget.id);
  await cdp.send('Runtime.enable', {}, petSession);

  const openRes = await evalIn(petSession, `(async () => {
    const r = await window.buddyAPI.companionOpen('phone');
    return { ok: true, r };
  })()`);
  assert('陪伴窗：companionOpen("phone") 成功', openRes.ok, openRes);

  const compTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /companion\.html/.test(t.url));
  }, 30000, 'companion.html target');
  const S = await attach(compTarget.id);
  await cdp.send('Page.enable', {}, S);
  await cdp.send('Runtime.enable', {}, S);

  await waitFor(async () => evalIn(S, `Boolean(document.getElementById('pvp-launcher'))`), 20000, '#pvp-launcher 挂载');
  await waitFor(async () => evalIn(S, `Boolean(window.__buddyCompanion && window.__buddyCompanion.state())`), 20000, 'state 就绪');
  await sleep(800);

  // 全新 userData 背包是空的：先签到领几件纪念物，才能验证「选中 → 赠送」链路。
  await evalIn(S, `window.__buddyCompanion.setTab('bag')`);
  await sleep(300);
  for (let i = 0; i < 3; i += 1) {
    await clickSelector(S, '#btn-checkin');
    await sleep(900);
    const got = await evalIn(S, `window.__buddyCompanion.state().items.length`);
    if (got >= 2) break;
  }
  const seeded = await evalIn(S, `window.__buddyCompanion.state().items.length`);
  assert('签到后背包有纪念物可供验证', seeded >= 1, seeded);
  await evalIn(S, `window.__buddyCompanion.setTab('phone')`);
  await sleep(300);

  const VIEWPORTS = [[420, 780], [380, 640]];

  for (const [w, h] of VIEWPORTS) {
    const tag = `${w}x${h}`;
    const vp = await applyViewport(S, w, h);
    report.phases['viewport-' + tag] = vp;
    assert(`[${tag}] CSS 视口 = ${w}×${h}`, vp.w === w && vp.h === h, vp);

    // ① 手机首页
    await evalIn(S, `(() => { window.__buddyCompanion.setTab('phone'); const g = document.querySelector('.phone-grid-wrap'); if (g) g.scrollTop = 0; })()`);
    await sleep(500);
    const home = await evalIn(S, PROBE);
    report.phases['home-' + tag] = home;
    checkHome(home, tag);
    report.shots['home-' + tag] = await screenshot(S, path.join(OUT_DIR, `ui-cyber-home-${tag}.png`), w, h);

    // ② 背包页（未选中）——先右键清掉上一轮遗留的选中态
    await clickSelector(S, '.win-tab[data-tab="bag"]');
    await sleep(300);
    await rightClickSelector(S, '#bag-grid');
    await sleep(300);
    const bag0 = await evalIn(S, PROBE);
    report.phases['bag-empty-' + tag] = bag0;
    checkBag(bag0, tag, false);
    assert(`[${tag}] 背包：setTab('bag') 后 currentTab=bag`, bag0.hook.tab === 'bag', bag0.hook);
    report.shots['bag-' + tag] = await screenshot(S, path.join(OUT_DIR, `ui-cyber-bag-${tag}.png`), w, h);

    // ③ 选中第一件物品 → 赠送按钮直接可用（融合后少一次点击）
    await clickSelector(S, '#bag-grid .bag-slot.has-item');
    await sleep(400);
    const bag1 = await evalIn(S, PROBE);
    report.phases['bag-selected-' + tag] = bag1;
    checkBag(bag1, tag, true);
    report.shots['bag-selected-' + tag] = await screenshot(S, path.join(OUT_DIR, `ui-cyber-bag-selected-${tag}.png`), w, h);

    // ④ 向后兼容：setTab('gift') 等价路由到背包并进入可赠送态
    const legacy = await evalIn(S, `(() => {
      window.__buddyCompanion.setTab('gift');
      return {
        tab: window.__buddyCompanion.tab(),
        mode: window.__buddyCompanion.mode(),
        bagVisible: !document.querySelector('#page-bag').classList.contains('is-hidden'),
        phoneHidden: document.querySelector('#page-phone').classList.contains('is-hidden'),
        activeTabs: Array.from(document.querySelectorAll('.win-tab.is-active')).map((n) => n.dataset.tab),
        sub: document.querySelector('#bag-sub').textContent
      };
    })()`);
    report.phases['legacy-gift-' + tag] = legacy;
    assert(`[${tag}] 向后兼容：setTab('gift') → 背包页 + 可赠送态`, legacy.tab === 'bag' && legacy.mode === 'gift'
      && legacy.bagVisible && legacy.phoneHidden && legacy.activeTabs.join(',') === 'bag', legacy);
    report.shots['bag-gift-mode-' + tag] = await screenshot(S, path.join(OUT_DIR, `ui-cyber-bag-giftmode-${tag}.png`), w, h);

    // ⑤ 成就页
    await evalIn(S, `window.__buddyCompanion.setTab('achievement')`);
    await sleep(500);
    const achv = await evalIn(S, PROBE_ACHV);
    report.phases['achv-' + tag] = achv;
    assert(`[${tag}] 成就页：可见 + 返回键 + 双子页签`,
      achv.pageHidden === false && achv.back && achv.tabs.length === 2 && achv.page && achv.page.w > 0, achv);
    assert(`[${tag}] 成就页：返回键与列表在视口内、无横向溢出`,
      achv.back.right <= w + 0.5 && achv.list.x >= -0.5 && achv.docOverflowX <= 0,
      { back: achv.back, list: achv.list, docOverflowX: achv.docOverflowX });
    report.shots['achv-' + tag] = await screenshot(S, path.join(OUT_DIR, `ui-cyber-achv-${tag}.png`), w, h);
    await clickSelector(S, '#achv-back');
    await sleep(400);

    // ⑥ 联机 launcher → 全屏大厅
    await evalIn(S, `window.__buddyCompanion.setTab('phone')`);
    await sleep(300);
    await clickSelector(S, '#pvp-launcher');
    await sleep(800);
    const pvpApp = await evalIn(S, PROBE_PVP_APP);
    report.phases['pvp-app-' + tag] = pvpApp;
    assert(`[${tag}] #app-pvp 全屏大厅可见且大厅已挂载`, pvpApp.exists && pvpApp.hidden === false && pvpApp.lobbyChildren > 0, pvpApp);
    assert(`[${tag}] #app-pvp 输入 / 按钮无横向溢出`, pvpApp.inputOverflow.length === 0 && pvpApp.btnOverflow.length === 0
      && (pvpApp.appOverflowX === null || pvpApp.appOverflowX <= 0), pvpApp);
    report.shots['pvp-app-' + tag] = await screenshot(S, path.join(OUT_DIR, `ui-cyber-pvp-app-${tag}.png`), w, h);
    await clickSelector(S, '#pvp-back');
    await sleep(500);
    const afterBack = await evalIn(S, `({
      app: window.__buddyCompanion.app(),
      launcher: Boolean(document.getElementById('pvp-launcher')),
      slots: document.querySelectorAll('#phone-grid .phone-slot').length
    })`);
    assert(`[${tag}] 大厅返回后 launcher 与 24 槽位仍在（联机入口布局未回退）`,
      afterBack.app === '' && afterBack.launcher && afterBack.slots === 24, afterBack);
  }

  // ⑦ 真实赠送一次：好感度变化 + 反馈
  await applyViewport(S, 420, 780);
  await evalIn(S, `window.__buddyCompanion.setTab('bag')`);
  await sleep(400);
  await rightClickSelector(S, '#bag-grid');
  await sleep(300);
  const before = await evalIn(S, `({
    aff: window.__buddyCompanion.state().affection,
    items: window.__buddyCompanion.state().items.length,
    gifts: window.__buddyCompanion.state().giftsGiven
  })`);
  await clickSelector(S, '#bag-grid .bag-slot.has-item');
  await sleep(300);
  await clickSelector(S, '#btn-gift');
  await sleep(1200);
  const after = await evalIn(S, `({
    aff: window.__buddyCompanion.state().affection,
    items: window.__buddyCompanion.state().items.length,
    gifts: window.__buddyCompanion.state().giftsGiven,
    toast: (document.querySelector('#toast') || {}).textContent || null,
    selected: document.querySelectorAll('#bag-grid .bag-slot.is-selected').length,
    giftDisabled: document.querySelector('#btn-gift').disabled
  })`);
  report.phases.gift = { before, after };
  assert('真实赠送：库存 -1、已赠 +1、好感度上升、选中态清空、按钮回到禁用',
    after.items === before.items - 1 && after.gifts === before.gifts + 1 && after.aff > before.aff
    && after.selected === 0 && after.giftDisabled === true,
    { before, after });
  assert('真实赠送：给出中文反馈 toast', Boolean(after.toast) && /送出/.test(after.toast), after.toast);
  report.shots['bag-after-gift'] = await screenshot(S, path.join(OUT_DIR, 'ui-cyber-bag-after-gift-420x780.png'), 420, 780);

  // ⑧ pvp.enabled=false 零联机 DOM
  const setOff = await evalIn(S, `(async () => {
    const r = await window.buddyAPI.pvpConfigSet({ enabled: false });
    return { ok: r && r.ok, data: r && r.data };
  })()`);
  assert('禁用开关：pvpConfigSet({enabled:false}) 生效', setOff.ok && setOff.data && setOff.data.enabled === false, setOff);
  await cdp.send('Page.reload', {}, S);
  await sleep(2500);
  await waitFor(async () => evalIn(S, `Boolean(window.__buddyCompanion && window.__buddyCompanion.state())`), 20000, '重载后 state');
  await applyViewport(S, 420, 780);
  const dis = await evalIn(S, PROBE_DISABLED);
  report.phases.disabled = dis;
  assert('pvp.enabled=false：零 launcher、零 #app-pvp、零 pvp 节点', !dis.launcher && !dis.appPvp && dis.pvpNodes === 0 && dis.panels === 0, dis);
  assert('pvp.enabled=false：桌面 24 槽位与 dock 正常', dis.slots === 24 && dis.gridH > 0 && dis.dock.join(',') === 'bag,home,settings', dis);
  report.shots.disabled = await screenshot(S, path.join(OUT_DIR, 'ui-cyber-pvp-disabled-420x780.png'), 420, 780);

  report.finishedAt = new Date().toISOString();
  report.summary = {
    total: report.assertions.length,
    failed: report.assertions.filter((a) => !a.ok).length
  };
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
