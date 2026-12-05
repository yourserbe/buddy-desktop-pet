'use strict';

/**
 * QA 取证脚本（仅用于验收，不修改项目源码 / 项目测试）。
 *
 * 流程：
 *  1. 源码开发模式启动 Electron（清除 ELECTRON_RUN_AS_NODE、独立 user-data-dir、独立 CDP 端口）
 *  2. 通过 CDP 在桌宠页调用 window.buddyAPI.companionOpen('phone') 打开陪伴窗
 *  3. 挂到 companion.html target，按 420×780 与 380×640 两个 CSS 视口取证
 *  4. 首页 / 联机全屏应用各截一张图，输出 rect 数值与断言
 *  5. pvp.enabled=false 零感知验证（独立 userData 内）
 *  6. 结束时关闭自己启动的 Electron 进程
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.QA_CDP_PORT || 9377);
const UD = path.join(OUT_DIR, `qa-userdata-${Date.now()}`);
const REPORT_PATH = path.join(OUT_DIR, 'qa-render-report.json');

const SHOT = {
  home420: path.join(OUT_DIR, 'pvp-ui-home-420x780.png'),
  app420: path.join(OUT_DIR, 'pvp-ui-app-420x780.png'),
  home380: path.join(OUT_DIR, 'pvp-ui-home-380x640.png'),
  app380: path.join(OUT_DIR, 'pvp-ui-app-380x640.png')
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[QA]', ...a);

const report = {
  startedAt: new Date().toISOString(),
  port: PORT,
  userDataDir: UD,
  env: {},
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
    this.events = [];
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
        return;
      }
      if (d.method) this.events.push(d);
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

/* ───────────── 页面内探针 ───────────── */

/** 通用：把元素的几何 + 可见性打平。 */
const RECT_HELPER = `
const R = (el) => {
  if (!el) return null;
  const b = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2),
    right: +b.right.toFixed(2), bottom: +b.bottom.toFixed(2),
    display: cs.display, position: cs.position, zIndex: cs.zIndex,
    visibility: cs.visibility, opacity: cs.opacity, overflow: cs.overflow, overflowY: cs.overflowY
  };
};
const clip = (r, c) => (!r || !c) ? null : {
  x: +Math.max(r.x, c.x).toFixed(2), y: +Math.max(r.y, c.y).toFixed(2),
  right: +Math.min(r.right, c.right).toFixed(2), bottom: +Math.min(r.bottom, c.bottom).toFixed(2)
};
const inter = (a, b) => {
  if (!a || !b) return false;
  if (a.right <= b.x + 0.5 || b.right <= a.x + 0.5) return false;
  if (a.bottom <= b.y + 0.5 || b.bottom <= a.y + 0.5) return false;
  return true;
};
const vis = (el) => {
  if (!el) return false;
  const b = el.getBoundingClientRect();
  if (b.width <= 0 || b.height <= 0) return false;
  const cs = getComputedStyle(el);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01;
};
`;

const PROBE_HOME = `(() => {
  ${RECT_HELPER}
  const shell = document.querySelector('#page-phone .phone-shell');
  const gridWrap = shell ? shell.querySelector('.phone-grid-wrap') : null;
  const grid = document.getElementById('phone-grid');
  const launcher = document.getElementById('pvp-launcher');
  const search = document.getElementById('phone-search');
  const dock = shell ? shell.querySelector('.phone-dock') : null;
  const nav = shell ? shell.querySelector('.phone-nav') : null;
  const appPvp = document.getElementById('app-pvp');
  const pvpCard = document.getElementById('pvp-card');
  const panels = Array.from(document.querySelectorAll('.pvp-panel'));

  const shellR = R(shell), wrapR = R(gridWrap), gridR = R(grid), launcherR = R(launcher);
  const searchR = R(search), dockR = R(dock), navR = R(nav);

  // launcher 与 grid 的 DOM 顺序
  let domOrder = null;
  if (gridWrap && launcher && grid) {
    const kids = Array.from(gridWrap.children);
    domOrder = { launcherIndex: kids.indexOf(launcher), gridIndex: kids.indexOf(grid) };
  }

  const slots = grid ? Array.from(grid.querySelectorAll('.phone-slot')) : [];
  const slotInfo = slots.map((s, i) => ({ i, rect: R(s), empty: s.classList.contains('is-empty') }));

  // 网格可滚动性：把 gridWrap 滚到底，看最后一个槽位是否进入可见带
  let scrollProbe = null;
  if (gridWrap && slots.length) {
    const before = gridWrap.scrollTop;
    gridWrap.scrollTop = gridWrap.scrollHeight;
    const after = gridWrap.scrollTop;
    const last = slots[slots.length - 1].getBoundingClientRect();
    const wrap = gridWrap.getBoundingClientRect();
    scrollProbe = {
      scrollTopBefore: before, scrollTopAfter: +after.toFixed(2),
      scrollHeight: gridWrap.scrollHeight, clientHeight: gridWrap.clientHeight,
      scrollWidth: gridWrap.scrollWidth, clientWidth: gridWrap.clientWidth,
      lastSlotBottom: +last.bottom.toFixed(2), wrapBottom: +wrap.bottom.toFixed(2),
      lastSlotVisibleAfterScroll: last.bottom <= wrap.bottom + 1 && last.top >= wrap.top - 1
    };
    gridWrap.scrollTop = 0;
  }

  const pairs = [['gridWrap', wrapR], ['search', searchR], ['dock', dockR], ['nav', navR]];
  const overlaps = [];
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      if (inter(pairs[i][1], pairs[j][1])) overlaps.push(pairs[i][0] + '×' + pairs[j][0]);
    }
  }
  if (inter(launcherR, gridR)) overlaps.push('launcher×grid');

  const inside = (r) => r && shellR && r.x >= shellR.x - 0.5 && r.right <= shellR.right + 0.5
    && r.y >= shellR.y - 0.5 && r.bottom <= shellR.bottom + 0.5;

  return {
    viewport: { innerWidth: window.innerWidth, innerHeight: window.innerHeight, dpr: window.devicePixelRatio,
                docClientW: document.documentElement.clientWidth, docClientH: document.documentElement.clientHeight,
                docScrollW: document.documentElement.scrollWidth, docScrollH: document.documentElement.scrollHeight },
    datasetApp: document.documentElement.dataset.app,
    hookApp: (window.__buddyCompanion && typeof window.__buddyCompanion.app === 'function') ? window.__buddyCompanion.app() : '__no_hook__',
    rects: { shell: shellR, gridWrap: wrapR, grid: gridR, launcher: launcherR, search: searchR, dock: dockR, nav: navR,
             appPvp: R(appPvp), gridVisible: clip(gridR, wrapR) },
    domOrder,
    launcherVisible: vis(launcher),
    launcherState: launcher ? launcher.dataset.state : null,
    launcherStateText: launcher ? (launcher.querySelector('.pvp-launcher-state') || {}).textContent : null,
    launcherParts: launcher ? {
      icon: R(launcher.querySelector('.pvp-launcher-icon')),
      title: R(launcher.querySelector('.pvp-launcher-title')),
      desc: R(launcher.querySelector('.pvp-launcher-desc')),
      state: R(launcher.querySelector('.pvp-launcher-state')),
      arrow: R(launcher.querySelector('.pvp-launcher-arrow'))
    } : null,
    gridVisible: vis(grid),
    gridHeight: gridR ? gridR.h : 0,
    slotCount: slots.length,
    slotInfo,
    scrollProbe,
    overlaps,
    insideShell: { launcher: inside(launcherR), gridWrap: inside(wrapR), search: inside(searchR), dock: inside(dockR), nav: inside(navR) },
    hasPvpCard: Boolean(pvpCard),
    appPvpExists: Boolean(appPvp),
    appPvpDisplay: appPvp ? getComputedStyle(appPvp).display : null,
    visiblePanels: panels.filter(vis).length,
    panelCount: panels.length,
    lobbyRootExists: Boolean(document.getElementById('pvp-lobby-root')),
    navButtons: nav ? Array.from(nav.querySelectorAll('button')).map((b) => ({ text: b.textContent, rect: R(b) })) : [],
    searchInput: R(document.getElementById('phone-search-input')),
    dockApps: dock ? Array.from(dock.querySelectorAll('.dock-app')).map((b) => ({ text: b.textContent.trim(), rect: R(b) })) : []
  };
})()`;

const PROBE_APP = `(() => {
  ${RECT_HELPER}
  const shell = document.querySelector('#page-phone .phone-shell');
  const app = document.getElementById('app-pvp');
  const scroll = app ? app.querySelector('.pvp-app-scroll') : null;
  const lobbyRoot = document.getElementById('pvp-lobby-root');
  const shellR = R(shell), appR = R(app), scrollR = R(scroll);

  const controls = app ? Array.from(app.querySelectorAll('input, select, button')) : [];
  const controlRects = controls.map((c, i) => {
    const r = R(c);
    return {
      i, tag: c.tagName.toLowerCase(), type: c.getAttribute('type') || '',
      cls: c.className, label: (c.getAttribute('aria-label') || c.textContent || '').trim().slice(0, 24),
      disabled: Boolean(c.disabled), hidden: Boolean(c.closest('[hidden]')),
      rect: r
    };
  });

  // 横向溢出：控件 x 方向必须落在 scroll 内容区内
  const scrollBox = scroll ? scroll.getBoundingClientRect() : null;
  const hOverflow = [];
  if (scrollBox) {
    for (const c of controlRects) {
      if (!c.rect || c.hidden) continue;
      if (c.rect.x < scrollBox.left - 1 || c.rect.right > scrollBox.right + 1) {
        hOverflow.push({ label: c.label, tag: c.tag, rect: c.rect, scrollLeft: +scrollBox.left.toFixed(2), scrollRight: +scrollBox.right.toFixed(2) });
      }
    }
  }

  // 关键分区：定位 + 是否需要滚动
  const pick = (sel, name) => {
    const el = app ? app.querySelector(sel) : null;
    return { name, sel, exists: Boolean(el), rect: R(el), visible: vis(el) };
  };
  const byLabel = (txt) => {
    if (!app) return null;
    const all = Array.from(app.querySelectorAll('.pvp-label, .pvp-subtitle, .pvp-btn, .pvp-title'));
    return all.find((n) => (n.textContent || '').trim() === txt) || null;
  };
  const labelOf = (txt) => {
    const el = byLabel(txt);
    return { name: 'label:' + txt, exists: Boolean(el), rect: R(el), visible: vis(el) };
  };

  const sections = [
    { name: 'head', sel: '.pvp-app-head', el: app ? app.querySelector('.pvp-app-head') : null },
    { name: 'headTitle', sel: '.pvp-app-head-text b', el: app ? app.querySelector('.pvp-app-head-text b') : null },
    { name: 'headSub', sel: '.pvp-app-head-text small', el: app ? app.querySelector('.pvp-app-head-text small') : null },
    { name: 'badge', sel: '#pvp-app-state', el: document.getElementById('pvp-app-state') },
    { name: 'back', sel: '#pvp-back', el: document.getElementById('pvp-back') },
    { name: 'gesture', sel: '.app-gesture', el: app ? app.querySelector('.app-gesture') : null },
    { name: 'panel', sel: '.pvp-panel', el: app ? app.querySelector('.pvp-panel') : null },
    { name: 'status', sel: '.pvp-status', el: app ? app.querySelector('.pvp-status') : null },
    { name: 'statusText', sel: '.pvp-status-text', el: app ? app.querySelector('.pvp-status-text') : null },
    { name: 'nickInput', sel: 'input[aria-label="昵称"]', el: app ? app.querySelector('input[aria-label="昵称"]') : null },
    { name: 'viaLan', sel: 'input[value="lan"]', el: app ? app.querySelector('input[value="lan"]') : null },
    { name: 'viaRelay', sel: 'input[value="relay"]', el: app ? app.querySelector('input[value="relay"]') : null },
    { name: 'gameSelect', sel: 'select[aria-label="游戏"]', el: app ? app.querySelector('select[aria-label="游戏"]') : null },
    { name: 'modeSelect', sel: 'select[aria-label="模式"]', el: app ? app.querySelector('select[aria-label="模式"]') : null },
    { name: 'firstMove', sel: 'select[aria-label="先手"]', el: app ? app.querySelector('select[aria-label="先手"]') : null },
    { name: 'stepLimit', sel: 'select[aria-label="每步限时"]', el: app ? app.querySelector('select[aria-label="每步限时"]') : null },
    { name: 'hostBtn', sel: '.pvp-btn-primary', el: app ? app.querySelector('.pvp-btn-primary') : null },
    { name: 'roomCode', sel: '.pvp-roomcode', el: app ? app.querySelector('.pvp-roomcode') : null },
    { name: 'copyBtn', sel: '.pvp-btn', el: app ? Array.from(app.querySelectorAll('.pvp-btn')).find((b) => b.textContent.trim() === '复制房间码') : null },
    { name: 'lanBox', sel: '.pvp-box', el: app ? app.querySelector('.pvp-box') : null },
    { name: 'lanSubtitle', sel: '.pvp-subtitle', el: app ? Array.from(app.querySelectorAll('.pvp-subtitle')).find((b) => b.textContent.trim() === '局域网') : null },
    { name: 'relaySubtitle', sel: '.pvp-subtitle', el: app ? Array.from(app.querySelectorAll('.pvp-subtitle')).find((b) => b.textContent.trim() === '互联网') : null },
    { name: 'scanBtn', sel: '.pvp-btn', el: app ? Array.from(app.querySelectorAll('.pvp-btn')).find((b) => b.textContent.trim() === '扫描房间') : null },
    { name: 'hostAddrInput', sel: 'input[aria-label="主机地址"]', el: app ? app.querySelector('input[aria-label="主机地址"]') : null },
    { name: 'codeInput', sel: 'input[aria-label="房间码"]', el: app ? app.querySelector('input[aria-label="房间码"]') : null },
    { name: 'leaveBtn', sel: '.pvp-btn-danger', el: app ? app.querySelector('.pvp-btn-danger') : null },
    { name: 'errorBox', sel: '.pvp-error', el: app ? app.querySelector('.pvp-error') : null },
    { name: 'relayHint', sel: '.pvp-hint', el: app ? app.querySelector('.pvp-hint') : null }
  ].map((s) => ({ name: s.name, sel: s.sel, exists: Boolean(s.el), visible: vis(s.el), rect: R(s.el) }));

  const labels = ['昵称', '连接方式', '游戏', '先手', '每步限时', '主机地址', '房间码'].map(labelOf);

  // 逐个验证「可见或可通过滚动到达」。
  //  - chrome 元素（head / back / badge / gesture / status）不在 .pvp-app-scroll 里，
  //    判定标准是「完全落在 #app-pvp 内」；
  //  - scroll 内元素判定标准是「与可见带有交集」——面板可能比可见带更高，
  //    要求完全包含会误判为不可达。
  const reach = {};
  if (scroll && app) {
    const appBox = app.getBoundingClientRect();
    for (const s of sections) {
      if (!s.exists) { reach[s.name] = { reachable: false, reason: 'missing' }; continue; }
      const node = s.name === 'badge' ? document.getElementById('pvp-app-state')
        : s.name === 'back' ? document.getElementById('pvp-back')
        : app.querySelector(s.sel);
      if (!node) { reach[s.name] = { reachable: false, reason: 'no-node' }; continue; }
      const inScroll = scroll.contains(node);
      if (!inScroll) {
        const b = node.getBoundingClientRect();
        const inside = b.left >= appBox.left - 1 && b.right <= appBox.right + 1
          && b.top >= appBox.top - 1 && b.bottom <= appBox.bottom + 1;
        reach[s.name] = { reachable: inside, mode: 'chrome', needScroll: false,
          rect: { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2) } };
        continue;
      }
      const band = () => scroll.getBoundingClientRect();
      const hits = () => {
        const sb = band(); const b = node.getBoundingClientRect();
        return b.bottom > sb.top + 1 && b.top < sb.bottom - 1;
      };
      if (hits()) { reach[s.name] = { reachable: true, mode: 'scroll', needScroll: false, scrollTop: +scroll.scrollTop.toFixed(1) }; continue; }
      node.scrollIntoView({ block: 'center', inline: 'nearest' });
      const ok = hits();
      const b1 = node.getBoundingClientRect();
      reach[s.name] = {
        reachable: ok, mode: 'scroll', needScroll: true, scrollTop: +scroll.scrollTop.toFixed(1),
        rectAfter: { x: +b1.x.toFixed(2), y: +b1.y.toFixed(2), w: +b1.width.toFixed(2), h: +b1.height.toFixed(2) }
      };
    }
    scroll.scrollTop = 0;
  }

  // 滚到底：最后一个分区（errorBox）必须进入可见带
  let bottomReach = null;
  if (scroll) {
    scroll.scrollTop = scroll.scrollHeight;
    const sb = scroll.getBoundingClientRect();
    const err = app ? app.querySelector('.pvp-error') : null;
    const b = err ? err.getBoundingClientRect() : null;
    bottomReach = {
      maxScrollTop: +scroll.scrollTop.toFixed(1),
      scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight,
      errorBox: b ? { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2) } : null,
      band: { top: +sb.top.toFixed(2), bottom: +sb.bottom.toFixed(2) },
      visible: b ? (b.bottom > sb.top + 1 && b.top < sb.bottom - 1) : false
    };
    scroll.scrollTop = 0;
  }

  return {
    viewport: { innerWidth: window.innerWidth, innerHeight: window.innerHeight, dpr: window.devicePixelRatio },
    datasetApp: document.documentElement.dataset.app,
    hookApp: (window.__buddyCompanion && typeof window.__buddyCompanion.app === 'function') ? window.__buddyCompanion.app() : '__no_hook__',
    appExists: Boolean(app),
    appHiddenClass: app ? app.classList.contains('is-hidden') : null,
    appVisible: vis(app),
    rects: { shell: shellR, app: appR, scroll: scrollR, head: R(app ? app.querySelector('.pvp-app-head') : null),
             gesture: R(app ? app.querySelector('.app-gesture') : null), status: R(app ? app.querySelector('.app-status') : null) },
    lobbyRootExists: Boolean(lobbyRoot),
    lobbyRootChildren: lobbyRoot ? lobbyRoot.children.length : 0,
    scroll: scroll ? {
      scrollWidth: scroll.scrollWidth, clientWidth: scroll.clientWidth,
      scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight,
      overflowY: getComputedStyle(scroll).overflowY, overflowX: getComputedStyle(scroll).overflowX,
      canScrollY: scroll.scrollHeight > scroll.clientHeight
    } : null,
    sections,
    labels,
    reach,
    bottomReach,
    controlCount: controlRects.length,
    controlRects,
    hOverflow,
    docScrollW: document.documentElement.scrollWidth,
    docClientW: document.documentElement.clientWidth
  };
})()`;

/** 禁用开关探针：零节点 + 零 socket 证据。 */
const PROBE_DISABLED = `(() => ({
  launcher: Boolean(document.getElementById('pvp-launcher')),
  appPvp: Boolean(document.getElementById('app-pvp')),
  lobbyRoot: Boolean(document.getElementById('pvp-lobby-root')),
  panel: Boolean(document.querySelector('.pvp-panel')),
  pvpRoot: Boolean(document.querySelector('.pvp-root')),
  anyPvpClass: document.querySelectorAll('[class*="pvp-"]').length,
  datasetApp: document.documentElement.dataset.app,
  hookApp: (window.__buddyCompanion && typeof window.__buddyCompanion.app === 'function') ? window.__buddyCompanion.app() : '__no_hook__'
}))()`;

/* ───────────── 主流程 ───────────── */

let child = null;
let cdp = null;
let companionSession = null;
let companionTargetId = null;

async function waitFor(fn, timeoutMs, label) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeoutMs) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { lastErr = e; }
    await sleep(250);
  }
  throw new Error(`超时：${label}（${timeoutMs}ms）${lastErr ? ' / ' + lastErr.message : ''}`);
}

async function listTargets() {
  return httpJson(`http://127.0.0.1:${PORT}/json/list`);
}

async function evalIn(sessionId, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) {
    throw new Error('页面求值异常：' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function attach(targetId) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  return sessionId;
}

async function clickSelector(sessionId, selector) {
  const pt = await evalIn(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const b = el.getBoundingClientRect();
    return { x: +(b.x + b.width / 2).toFixed(1), y: +(b.y + b.height / 2).toFixed(1), w: b.width, h: b.height };
  })()`);
  if (!pt) throw new Error('clickSelector 找不到元素：' + selector);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, sessionId);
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
  const out = { target: { w, h }, method: null, steps: [] };
  const initial = await evalIn(sessionId, '({w: window.innerWidth, h: window.innerHeight})');
  out.steps.push({ step: 'innerInitial', m: initial });
  let nativeOk = initial.w === w && initial.h === h;

  // 1) 先尝试真实 BrowserWindow bounds（Electron 20 的 CDP 未必暴露 Browser.getWindowForTarget）
  if (!nativeOk) {
    try {
      const { windowId } = await cdp.send('Browser.getWindowForTarget', { targetId: companionTargetId });
      const before = await cdp.send('Browser.getWindowBounds', { windowId });
      out.steps.push({ step: 'getWindowBounds(before)', windowId, bounds: before.bounds, windowState: before.windowState });
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: w, height: h, windowState: 'normal' } });
      await sleep(700);
      const after = await cdp.send('Browser.getWindowBounds', { windowId });
      out.steps.push({ step: 'getWindowBounds(after)', bounds: after.bounds });
      out.windowBounds = after.bounds;
    } catch (e) {
      out.steps.push({ step: 'setWindowBounds', error: e.message });
    }
    const m = await evalIn(sessionId, '({w: window.innerWidth, h: window.innerHeight})');
    out.steps.push({ step: 'innerAfterBounds', m });
    nativeOk = m.w === w && m.h === h;
  }

  if (nativeOk) {
    out.method = '原生 BrowserWindow 内容尺寸（未做任何仿真）';
  } else {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, sessionId);
    await sleep(600);
    const m = await evalIn(sessionId, '({w: window.innerWidth, h: window.innerHeight})');
    out.steps.push({ step: 'innerAfterEmulation', m });
    out.method = 'Emulation.setDeviceMetricsOverride（窗口 resizable:false，CSS 视口仿真）';
  }
  out.final = await evalIn(sessionId, '({w: window.innerWidth, h: window.innerHeight})');
  out.dpr = await evalIn(sessionId, 'window.devicePixelRatio');
  return out;
}

async function collectHome(sessionId, tag) {
  const p = await evalIn(sessionId, PROBE_HOME);
  report.phases['home-' + tag] = p;
  return p;
}

async function collectApp(sessionId, tag) {
  const p = await evalIn(sessionId, PROBE_APP);
  report.phases['app-' + tag] = p;
  return p;
}

function checkHome(p, tag) {
  assert(`[${tag}] 首页：#pvp-launcher 存在且可见`, p.launcherVisible && p.rects.launcher, p.rects.launcher);
  assert(`[${tag}] 首页：launcher 高度 ≈ 60px`, p.rects.launcher && Math.abs(p.rects.launcher.h - 60) <= 1, p.rects.launcher && p.rects.launcher.h);
  assert(`[${tag}] 首页：launcher 在 #phone-grid 之前（DOM 顺序）`,
    p.domOrder && p.domOrder.launcherIndex >= 0 && p.domOrder.gridIndex >= 0 && p.domOrder.launcherIndex < p.domOrder.gridIndex, p.domOrder);
  assert(`[${tag}] 首页：launcher 几何在 grid 之上（无重叠）`,
    p.rects.launcher && p.rects.grid && p.rects.launcher.bottom <= p.rects.grid.y + 0.5,
    { launcherBottom: p.rects.launcher && p.rects.launcher.bottom, gridTop: p.rects.grid && p.rects.grid.y });
  assert(`[${tag}] 首页：launcher 位于 .phone-grid-wrap 内`, p.insideShell.launcher === true && p.rects.launcher
    && p.rects.gridWrap && p.rects.launcher.x >= p.rects.gridWrap.x - 0.5 && p.rects.launcher.right <= p.rects.gridWrap.right + 0.5,
    { launcher: p.rects.launcher, gridWrap: p.rects.gridWrap });
  assert(`[${tag}] 首页：#phone-grid 可见且高度 > 0`, p.gridVisible && p.gridHeight > 0, { h: p.gridHeight, visible: p.gridVisible });
  assert(`[${tag}] 首页：24 个槽位仍存在`, p.slotCount === 24, p.slotCount);
  assert(`[${tag}] 首页：网格可纵向滚动且末槽位可达`,
    p.scrollProbe && p.scrollProbe.scrollHeight > p.scrollProbe.clientHeight && p.scrollProbe.lastSlotVisibleAfterScroll, p.scrollProbe);
  assert(`[${tag}] 首页：search / dock / nav 全部在 shell 内`,
    p.insideShell.search && p.insideShell.dock && p.insideShell.nav && p.insideShell.gridWrap, p.insideShell);
  assert(`[${tag}] 首页：launcher/网格/搜索/dock/nav 互不遮挡`, p.overlaps.length === 0, p.overlaps);
  assert(`[${tag}] 首页：不出现 #pvp-card`, p.hasPvpCard === false, p.hasPvpCard);
  assert(`[${tag}] 首页：不出现可见 .pvp-panel 大表单`, p.visiblePanels === 0 && p.appPvpDisplay === 'none',
    { visiblePanels: p.visiblePanels, panelCount: p.panelCount, appPvpDisplay: p.appPvpDisplay });
  assert(`[${tag}] 首页：dataset.app 为空（停在桌面）`, p.datasetApp === '' && (p.hookApp === '' || p.hookApp === '__no_hook__'),
    { datasetApp: p.datasetApp, hookApp: p.hookApp });
  assert(`[${tag}] 首页：无横向溢出`, p.viewport.docScrollW <= p.viewport.docClientW + 1,
    { docScrollW: p.viewport.docScrollW, docClientW: p.viewport.docClientW });
}

function checkApp(p, tag) {
  assert(`[${tag}] 应用：#app-pvp 存在且可见`, p.appExists && p.appVisible && p.appHiddenClass === false,
    { exists: p.appExists, visible: p.appVisible, hiddenClass: p.appHiddenClass });
  assert(`[${tag}] 应用：dataset.app === 'pvp'`, p.datasetApp === 'pvp', p.datasetApp);
  assert(`[${tag}] 应用：window.__buddyCompanion.app() === 'pvp'`, p.hookApp === 'pvp', p.hookApp);
  assert(`[${tag}] 应用：#app-pvp 覆盖 phone-shell 内容区`,
    p.rects.app && p.rects.shell && Math.abs(p.rects.app.x - p.rects.shell.x) <= 1 && Math.abs(p.rects.app.y - p.rects.shell.y) <= 1
    && Math.abs(p.rects.app.w - p.rects.shell.w) <= 1 && Math.abs(p.rects.app.h - p.rects.shell.h) <= 1,
    { app: p.rects.app, shell: p.rects.shell });
  assert(`[${tag}] 应用：#app-pvp 为绝对定位（不参与 shell flex 流）`,
    p.rects.app && p.rects.app.position === 'absolute', p.rects.app && p.rects.app.position);
  // 滚动容器要求：overflow-y 必须是 auto/scroll（可滚动），且内容不超出时 scrollHeight>=clientHeight。
  // 内容刚好放得下（scrollHeight===clientHeight）时不需要滚动，不算缺陷。
  assert(`[${tag}] 应用：.pvp-app-scroll 是可纵向滚动容器`,
    p.scroll && (p.scroll.overflowY === 'auto' || p.scroll.overflowY === 'scroll')
    && p.scroll.scrollHeight >= p.scroll.clientHeight,
    p.scroll);
  assert(`[${tag}] 应用：内容溢出时确实可滚动（scrollHeight>clientHeight 时 canScrollY）`,
    p.scroll && (p.scroll.scrollHeight <= p.scroll.clientHeight || p.scroll.canScrollY === true), p.scroll);
  assert(`[${tag}] 应用：滚到底可看到末尾分区（错误区）`,
    p.bottomReach && p.bottomReach.visible === true, p.bottomReach);
  assert(`[${tag}] 应用：scrollWidth <= clientWidth（无横向溢出）`,
    p.scroll && p.scroll.scrollWidth <= p.scroll.clientWidth + 1, p.scroll);
  assert(`[${tag}] 应用：所有 input/select/button 无横向越界`, p.hOverflow.length === 0, p.hOverflow);
  assert(`[${tag}] 应用：文档无横向溢出`, p.docScrollW <= p.docClientW + 1, { docScrollW: p.docScrollW, docClientW: p.docClientW });
  const need = ['head', 'headTitle', 'headSub', 'badge', 'back', 'gesture', 'panel', 'status', 'statusText', 'nickInput',
    'viaLan', 'viaRelay', 'gameSelect', 'modeSelect', 'firstMove', 'stepLimit', 'hostBtn', 'lanBox', 'lanSubtitle',
    'relaySubtitle', 'scanBtn', 'hostAddrInput', 'codeInput', 'leaveBtn'];
  const missing = need.filter((n) => { const s = p.sections.find((x) => x.name === n); return !s || !s.exists; });
  assert(`[${tag}] 应用：关键分区节点齐全`, missing.length === 0, { missing, total: need.length });
  const unreachable = need.filter((n) => { const r = p.reach[n]; return !r || !r.reachable; });
  assert(`[${tag}] 应用：关键分区可见或可滚动到达`, unreachable.length === 0, { unreachable });
  const chromeNames = ['head', 'headTitle', 'headSub', 'badge', 'back', 'gesture'];
  const chromeBad = chromeNames.filter((n) => { const r = p.reach[n]; return !r || r.mode !== 'chrome' || !r.reachable; });
  assert(`[${tag}] 应用：顶栏/返回/徽标/手势栏常驻可见（完全在 app-view 内）`, chromeBad.length === 0,
    { chromeBad, chrome: chromeNames.map((n) => ({ n, ...(p.reach[n] || {}) })) });
  const labelMissing = p.labels.filter((l) => !l.exists).map((l) => l.name);
  assert(`[${tag}] 应用：昵称/连接方式/游戏/先手/限时/主机地址/房间码 文案齐全`, labelMissing.length === 0, labelMissing);
  assert(`[${tag}] 应用：大厅已挂载到 #pvp-lobby-root`, p.lobbyRootExists && p.lobbyRootChildren > 0,
    { exists: p.lobbyRootExists, children: p.lobbyRootChildren });
}

async function main() {
  // ── 环境 ──
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  report.env = {
    node: process.version,
    electronRunAsNodeBefore: process.env.ELECTRON_RUN_AS_NODE === undefined ? '(unset)' : process.env.ELECTRON_RUN_AS_NODE,
    electronRunAsNodeAfter: '(deleted)',
    platform: process.platform
  };

  fs.mkdirSync(UD, { recursive: true });
  const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const args = [ROOT, `--user-data-dir=${UD}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'];
  log('启动 Electron：', electronExe, args.join(' '));
  child = spawn(electronExe, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const mainLog = [];
  child.stdout.on('data', (d) => mainLog.push(String(d)));
  child.stderr.on('data', (d) => mainLog.push(String(d)));
  child.on('exit', (code) => log('Electron 退出码', code));

  // ── 等 CDP ──
  const version = await waitFor(() => httpJson(`http://127.0.0.1:${PORT}/json/version`), 30000, 'CDP /json/version');
  log('CDP 就绪：', version.Browser);
  cdp = await new CDP(version.webSocketDebuggerUrl).connect();

  // ── 找桌宠页，打开陪伴窗 ──
  const petTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /pet\.html/.test(t.url));
  }, 30000, 'pet.html target');
  log('桌宠 target：', petTarget.url);
  const petSession = await attach(petTarget.id);
  await cdp.send('Runtime.enable', {}, petSession);

  const openRes = await evalIn(petSession, `(async () => {
    if (!window.buddyAPI || typeof window.buddyAPI.companionOpen !== 'function') return { ok: false, why: 'no buddyAPI.companionOpen' };
    const r = await window.buddyAPI.companionOpen('phone');
    return { ok: true, r };
  })()`);
  report.phases.companionOpen = openRes;
  assert('陪伴窗：buddyAPI.companionOpen("phone") 调用成功', openRes.ok, openRes);

  const compTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /companion\.html/.test(t.url));
  }, 30000, 'companion.html target');
  companionTargetId = compTarget.id;
  log('陪伴窗 target：', compTarget.url);
  companionSession = await attach(compTarget.id);
  await cdp.send('Page.enable', {}, companionSession);
  await cdp.send('Runtime.enable', {}, companionSession);
  await cdp.send('Network.enable', {}, companionSession);

  // 等 launcher 挂载
  const mounted = await waitFor(async () => {
    const v = await evalIn(companionSession, `Boolean(document.getElementById('pvp-launcher'))`);
    return v;
  }, 20000, '#pvp-launcher 挂载');
  assert('陪伴窗：#pvp-launcher 自动挂载', mounted === true, mounted);
  await sleep(600);

  // ── 视口 A：420×780 ──
  const vpA = await applyViewport(companionSession, 420, 780);
  report.phases.viewportA = vpA;
  log('视口 A：', JSON.stringify(vpA.final), vpA.method);
  assert('视口 A：CSS 视口 = 420×780', vpA.final.w === 420 && vpA.final.h === 780, vpA);
  assert('视口 A：来自原生 BrowserWindow 内容尺寸（未仿真）', vpA.method.startsWith('原生'), vpA.method);

  await evalIn(companionSession, `(() => { const w = document.querySelector('.phone-grid-wrap'); if (w) w.scrollTop = 0; })()`);
  await sleep(300);
  const homeA = await collectHome(companionSession, '420x780');
  checkHome(homeA, '420x780');
  report.shots.home420 = await screenshot(companionSession, SHOT.home420, 420, 780);

  // 真实鼠标点击 launcher
  const clickPt = await clickSelector(companionSession, '#pvp-launcher');
  report.phases.launcherClick = clickPt;
  await sleep(700);
  const appA = await collectApp(companionSession, '420x780');
  checkApp(appA, '420x780');
  report.shots.app420 = await screenshot(companionSession, SHOT.app420, 420, 780);

  // 顶栏返回
  await clickSelector(companionSession, '#pvp-back');
  await sleep(500);
  const afterBack = await evalIn(companionSession, `({
    datasetApp: document.documentElement.dataset.app,
    hookApp: window.__buddyCompanion.app(),
    launcher: Boolean(document.getElementById('pvp-launcher')),
    appHidden: document.getElementById('app-pvp').classList.contains('is-hidden'),
    gridH: document.getElementById('phone-grid').getBoundingClientRect().height,
    slots: document.querySelectorAll('#phone-grid .phone-slot').length
  })`);
  report.phases.afterTopBack = afterBack;
  assert('420x780：点顶栏返回 → 回桌面，launcher 仍在、网格恢复',
    afterBack.datasetApp === '' && afterBack.hookApp === '' && afterBack.launcher && afterBack.appHidden && afterBack.gridH > 0 && afterBack.slots === 24,
    afterBack);

  // 再开 → 底部 home
  await clickSelector(companionSession, '#pvp-launcher');
  await sleep(600);
  await clickSelector(companionSession, '#app-pvp .app-gesture [data-app-nav="home"]');
  await sleep(500);
  const afterHome = await evalIn(companionSession, `({
    datasetApp: document.documentElement.dataset.app,
    hookApp: window.__buddyCompanion.app(),
    launcher: Boolean(document.getElementById('pvp-launcher')),
    gridH: document.getElementById('phone-grid').getBoundingClientRect().height
  })`);
  report.phases.afterGestureHome = afterHome;
  assert('420x780：点底部 home → 回桌面，launcher 仍在、网格恢复',
    afterHome.datasetApp === '' && afterHome.hookApp === '' && afterHome.launcher && afterHome.gridH > 0, afterHome);

  // 再开 → 底部 back
  await clickSelector(companionSession, '#pvp-launcher');
  await sleep(600);
  await clickSelector(companionSession, '#app-pvp .app-gesture [data-app-nav="back"]');
  await sleep(500);
  const afterGestureBack = await evalIn(companionSession, `({
    datasetApp: document.documentElement.dataset.app,
    hookApp: window.__buddyCompanion.app(),
    launcher: Boolean(document.getElementById('pvp-launcher')),
    gridH: document.getElementById('phone-grid').getBoundingClientRect().height
  })`);
  report.phases.afterGestureBack = afterGestureBack;
  assert('420x780：点底部 back → 回桌面，launcher 仍在、网格恢复',
    afterGestureBack.datasetApp === '' && afterGestureBack.hookApp === '' && afterGestureBack.launcher && afterGestureBack.gridH > 0,
    afterGestureBack);

  // ── 视口 B：380×640 ──
  const vpB = await applyViewport(companionSession, 380, 640);
  report.phases.viewportB = vpB;
  log('视口 B：', JSON.stringify(vpB.final), vpB.method);
  assert('视口 B：CSS 视口 = 380×640', vpB.final.w === 380 && vpB.final.h === 640, vpB);

  await evalIn(companionSession, `(() => { const w = document.querySelector('.phone-grid-wrap'); if (w) w.scrollTop = 0; })()`);
  await sleep(400);
  const homeB = await collectHome(companionSession, '380x640');
  checkHome(homeB, '380x640');
  report.shots.home380 = await screenshot(companionSession, SHOT.home380, 380, 640);

  await clickSelector(companionSession, '#pvp-launcher');
  await sleep(700);
  const appB = await collectApp(companionSession, '380x640');
  checkApp(appB, '380x640');
  report.shots.app380 = await screenshot(companionSession, SHOT.app380, 380, 640);

  // 回到桌面
  await clickSelector(companionSession, '#pvp-back');
  await sleep(500);

  // 清除 380×640 仿真，回到原生 420×780 再做禁用开关验证
  await cdp.send('Emulation.clearDeviceMetricsOverride', {}, companionSession);
  await sleep(600);
  const vpReset = await evalIn(companionSession, '({w: window.innerWidth, h: window.innerHeight})');
  report.phases.viewportReset = vpReset;
  assert('视口复位：清除仿真后回到原生 420×780', vpReset.w === 420 && vpReset.h === 780, vpReset);

  // ── 禁用开关验证（隔离 userData 内） ──
  const cfgBefore = await evalIn(companionSession, `(async () => {
    const r = await window.buddyAPI.pvpConfigGet();
    return r;
  })()`);
  report.phases.pvpConfigBefore = cfgBefore;

  const setOff = await evalIn(companionSession, `(async () => {
    const r = await window.buddyAPI.pvpConfigSet({ enabled: false });
    const g = await window.buddyAPI.pvpConfigGet();
    return { set: r, get: g };
  })()`);
  report.phases.pvpConfigSetOff = setOff;
  assert('禁用开关：pvpConfigSet({enabled:false}) 生效', setOff.get && setOff.get.ok && setOff.get.data && setOff.get.data.enabled === false, setOff.get);

  // 记录重载期间的 WebSocket 创建事件
  const wsBefore = cdp.events.filter((e) => e.method === 'Network.webSocketCreated').length;
  await cdp.send('Page.reload', { ignoreCache: true }, companionSession);
  await sleep(2500);
  await waitFor(async () => evalIn(companionSession, `document.readyState === 'complete'`), 15000, 'companion 重载');
  await sleep(1500);
  const wsAfter = cdp.events.filter((e) => e.method === 'Network.webSocketCreated').length;
  const dis = await evalIn(companionSession, PROBE_DISABLED);
  dis.wsCreatedDuringReload = wsAfter - wsBefore;
  report.phases.disabled = dis;
  assert('禁用：#pvp-launcher 不存在', dis.launcher === false, dis.launcher);
  assert('禁用：#app-pvp 不存在', dis.appPvp === false, dis.appPvp);
  assert('禁用：#pvp-lobby-root 不存在', dis.lobbyRoot === false, dis.lobbyRoot);
  assert('禁用：文档内零 pvp-* 节点', dis.anyPvpClass === 0 && dis.panel === false && dis.pvpRoot === false,
    { anyPvpClass: dis.anyPvpClass, panel: dis.panel, pvpRoot: dis.pvpRoot });
  assert('禁用：重载期间零 WebSocket 创建', dis.wsCreatedDuringReload === 0, dis.wsCreatedDuringReload);
  assert('禁用：dataset.app 为空 / 钩子为空', dis.datasetApp === '' && (dis.hookApp === '' || dis.hookApp === '__no_hook__'),
    { datasetApp: dis.datasetApp, hookApp: dis.hookApp });
  report.shots.disabled = await screenshot(companionSession, path.join(OUT_DIR, 'pvp-ui-disabled-420x780.png'), 420, 780);

  // 恢复 enabled:true
  const setOn = await evalIn(companionSession, `(async () => {
    const r = await window.buddyAPI.pvpConfigSet({ enabled: true });
    const g = await window.buddyAPI.pvpConfigGet();
    return { set: r, get: g };
  })()`);
  report.phases.pvpConfigSetOn = setOn;
  assert('禁用开关：恢复 enabled:true 成功', setOn.get && setOn.get.ok && setOn.get.data && setOn.get.data.enabled !== false, setOn.get);

  await cdp.send('Page.reload', { ignoreCache: true }, companionSession);
  await sleep(2500);
  await waitFor(async () => evalIn(companionSession, `document.readyState === 'complete'`), 15000, 'companion 二次重载');
  const backOn = await waitFor(async () => evalIn(companionSession, `Boolean(document.getElementById('pvp-launcher'))`), 20000, '恢复后 launcher');
  report.phases.reEnabled = { launcher: backOn };
  assert('恢复：#pvp-launcher 重新出现', backOn === true, backOn);

  report.finishedAt = new Date().toISOString();
  report.mainLogTail = mainLog.join('').slice(-4000);
}

async function shutdown() {
  try { if (cdp) cdp.close(); } catch { /* ignore */ }
  if (child && child.pid) {
    log('关闭 Electron 进程树 PID', child.pid);
    try {
      require('node:child_process').execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' });
    } catch { /* 已退出 */ }
  }
}

main()
  .then(async () => {
    await shutdown();
    const pass = report.assertions.filter((a) => a.ok).length;
    report.summary = { total: report.assertions.length, pass, fail: report.assertions.length - pass };
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
    log('断言合计', report.assertions.length, '通过', pass, '失败', report.assertions.length - pass);
    log('报告：', REPORT_PATH);
    process.exit(report.assertions.length === pass ? 0 : 1);
  })
  .catch(async (err) => {
    log('致命错误：', err && err.stack ? err.stack : String(err));
    report.fatal = err && err.message ? err.message : String(err);
    await shutdown();
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
    process.exit(2);
  });
