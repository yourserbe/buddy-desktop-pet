'use strict';

/**
 * QA 独立验收渲染取证脚本（只取证，不修改项目源码 / 项目测试）。
 *
 * 覆盖：
 *  B9  可见观感：桌宠窗气泡 / 快捷栏（backdrop-filter 移除后的不透明玻璃底）
 *  B12 快捷栏融合：两个按钮、居中、无溢出、图标可读
 *  C10 融合功能等价性：签到 / 统计 / 详情 / tooltip / 左键选中 / 右键取消 / 真实赠送
 *  C11 向后兼容：setTab('gift') / data-dock="gift" / 深链 ?tab=gift / IPC 白名单
 *  C13 炫彩风格与可读性：420×780 与 380×640 全页面截图 + 对比度实测
 *  C15 主题变量化：四套主题下炫彩层跟随 + 可读性
 *
 * 结束时关闭自己启动的 Electron 进程。
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.YAN_CDP_PORT || 9399);
const UD = path.join(OUT_DIR, `yan-userdata-${Date.now()}`);
const REPORT_PATH = path.join(OUT_DIR, 'yan-render-report.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[YAN]', ...a);

const report = { startedAt: new Date().toISOString(), port: PORT, userDataDir: UD, assertions: [], shots: {}, data: {} };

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
async function pointOf(sessionId, selector, dx = 0.5, dy = 0.5) {
  const pt = await evalIn(sessionId, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const b = el.getBoundingClientRect();
    return { x: +(b.x + b.width * ${dx}).toFixed(1), y: +(b.y + b.height * ${dy}).toFixed(1) };
  })()`);
  if (!pt) throw new Error('找不到元素：' + selector);
  return pt;
}
async function clickSelector(sessionId, selector) {
  const pt = await pointOf(sessionId, selector);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, sessionId);
  return pt;
}
async function rightClickSelector(sessionId, selector) {
  const pt = await pointOf(sessionId, selector, 0.1, 0.1);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'right', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'right', clickCount: 1 }, sessionId);
  return pt;
}
async function hoverSelector(sessionId, selector) {
  const pt = await pointOf(sessionId, selector);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y }, sessionId);
  await sleep(350);
  return pt;
}
async function screenshot(sessionId, file, w, h) {
  const r = await cdp.send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: false,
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

/* ───────────── 探针 ───────────── */

/** 桌宠窗：快捷栏几何 + 气泡 / 快捷栏合成属性。 */
const PROBE_PET = `(() => {
  const R = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1),
      right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1),
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
      filter: cs.filter || 'none',
      background: cs.backgroundImage + ' | ' + cs.backgroundColor,
      color: cs.color, border: cs.borderColor
    };
  };
  const btns = Array.from(document.querySelectorAll('.quick-btn')).map((el) => {
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const labelNode = el.querySelector('span:last-of-type');
    return {
      companion: el.dataset.companion,
      text: (labelNode ? labelNode.textContent : el.textContent).trim(),
      title: el.title,
      x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1),
      right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1),
      color: cs.color, fontSize: cs.fontSize
    };
  });
  const icons = Array.from(document.querySelectorAll('.quick-btn .quick-icon')).map((el) => {
    const b = el.getBoundingClientRect();
    return { w: +b.width.toFixed(1), h: +b.height.toFixed(1), stroke: getComputedStyle(el).stroke, fill: getComputedStyle(el).fill };
  });
  const bar = R('.quick-bar');
  return {
    inner: { w: window.innerWidth, h: window.innerHeight },
    docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
    bar, btns, icons,
    bubble: R('#bubble'),
    bubbleText: (document.querySelector('#bubble') || {}).textContent || null,
    bubbleHidden: (document.querySelector('#bubble') || { classList: { contains: () => true } }).classList.contains('is-hidden'),
    buddy: R('#buddy'),
    buddyImgFilter: (() => { const el = document.querySelector('#buddy-img'); return el ? getComputedStyle(el).filter : null; })(),
    buddyShellFilter: (() => { const el = document.querySelector('.buddy-shell'); return el ? getComputedStyle(el).filter : null; })(),
    fileConfirmBackdrop: (() => { const el = document.querySelector('#file-confirm'); return el ? (getComputedStyle(el).backdropFilter || 'none') : null; })()
  };
})()`;

/** 陪伴窗通用探针。 */
const PROBE = `(() => {
  const R = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1),
      right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1),
      backdrop: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
      filter: cs.filter || 'none',
      color: cs.color, bg: cs.backgroundColor
    };
  };
  const clipped = [];
  for (const el of document.querySelectorAll('button, b, span, small, p, h2, h3, div, li')) {
    if (el.children.length > 0) continue;
    if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
    const cs = getComputedStyle(el);
    if (cs.overflow === 'hidden' && el.scrollWidth - el.clientWidth > 2 && el.textContent.trim()) {
      clipped.push({ tag: el.tagName, cls: String(el.className), text: el.textContent.trim().slice(0, 30), over: el.scrollWidth - el.clientWidth });
    }
  }
  /** 采样所有可见正文文字的对比度（相对最近的非透明祖先背景）。 */
  const parseRgb = (s) => { const m = s.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(',').map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const effBg = (el) => {
    let cur = el;
    let acc = null;
    let gradient = false;
    while (cur && cur !== document.documentElement) {
      const cs = getComputedStyle(cur);
      if (cs.backgroundImage && cs.backgroundImage !== 'none' && /gradient/.test(cs.backgroundImage)) gradient = true;
      const c = parseRgb(cs.backgroundColor);
      if (c && c.a > 0) { acc = acc ? over(acc, c) : c; if (acc.a >= 0.999) break; }
      cur = cur.parentElement;
    }
    const page = parseRgb(getComputedStyle(document.body).backgroundColor) || { r: 0, g: 0, b: 0, a: 1 };
    return { bg: acc ? over(acc, page) : page, gradient };
  };
  const contrastSamples = [];
  const gradientSamples = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (el.children.length > 0) continue;
    const text = (el.textContent || '').trim();
    if (!text || text.length > 60) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) continue;
    if (b.bottom < 0 || b.top > window.innerHeight) continue;
    const fg = parseRgb(cs.color);
    if (!fg) continue;
    const { bg, gradient } = effBg(el);
    const fgc = fg.a < 1 ? over(fg, bg) : fg;
    const l1 = lum(fgc), l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const key = el.tagName + '|' + String(el.className) + '|' + cs.fontSize;
    if (seen.has(key)) continue;
    seen.add(key);
    const row = {
      tag: el.tagName, cls: String(el.className).slice(0, 40), text: text.slice(0, 20),
      fontSize: parseFloat(cs.fontSize), fontWeight: cs.fontWeight,
      color: cs.color, bg: 'rgb(' + [bg.r, bg.g, bg.b].map((v) => Math.round(v)).join(',') + ')',
      ratio: +ratio.toFixed(2), gradientBacked: gradient
    };
    if (gradient) gradientSamples.push(row); else contrastSamples.push(row);
  }
  contrastSamples.sort((a, b) => a.ratio - b.ratio);
  gradientSamples.sort((a, b) => a.ratio - b.ratio);
  return {
    inner: { w: window.innerWidth, h: window.innerHeight },
    docOverflowX: document.documentElement.scrollWidth - window.innerWidth,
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
    detailNote: (document.querySelector('#detail-note') || {}).textContent || null,
    statCells: Array.from(document.querySelectorAll('#bag-stats .stat-cell')).map((n) => n.textContent.trim()),
    checkinText: (document.querySelector('#btn-checkin') || {}).textContent || null,
    checkinDisabled: (document.querySelector('#btn-checkin') || {}).disabled,
    tooltipHidden: (document.querySelector('#bag-tooltip') || { classList: { contains: () => true } }).classList.contains('is-hidden'),
    tooltipText: (document.querySelector('#bag-tooltip') || {}).textContent || null,
    launcher: R('#pvp-launcher'),
    grid: R('#phone-grid'),
    widget: R('.widget-clock'),
    wx: R('.widget-weather'),
    dockBox: R('.phone-dock'),
    search: R('.phone-search'),
    bagPanel: R('.bag-panel'),
    bagDetail: R('.bag-detail'),
    giftBtn: R('#btn-gift'),
    checkinBtn: R('#btn-checkin'),
    clipped: clipped.slice(0, 12),
    contrastWorst: contrastSamples.slice(0, 10),
    contrastCount: contrastSamples.length,
    contrastBelow3: contrastSamples.filter((s) => s.ratio < 3).length,
    contrastBelow45: contrastSamples.filter((s) => s.ratio < 4.5).length,
    gradientBackedSamples: gradientSamples.slice(0, 10),
    gradientBackedCount: gradientSamples.length,
    hook: {
      tab: window.__buddyCompanion ? window.__buddyCompanion.tab() : null,
      mode: window.__buddyCompanion ? window.__buddyCompanion.mode() : null,
      app: window.__buddyCompanion ? window.__buddyCompanion.app() : null,
      affection: window.__buddyCompanion && window.__buddyCompanion.state() ? window.__buddyCompanion.state().affection : null,
      items: window.__buddyCompanion && window.__buddyCompanion.state() ? window.__buddyCompanion.state().items.length : null,
      gifts: window.__buddyCompanion && window.__buddyCompanion.state() ? window.__buddyCompanion.state().giftsGiven : null
    }
  };
})()`;

const PROBE_ACHV = `(() => {
  const box = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1) }; };
  const page = document.querySelector('#page-achievement');
  return {
    pageHidden: page ? page.classList.contains('is-hidden') : null,
    tabs: Array.from(document.querySelectorAll('.achv-tab')).map((n) => ({ t: n.dataset.achvTab, active: n.classList.contains('is-active') })),
    cards: document.querySelectorAll('.achv-card').length,
    back: box('#achv-back'),
    list: box('#achv-list'),
    docOverflowX: document.documentElement.scrollWidth - window.innerWidth
  };
})()`;

const PROBE_PVP_APP = `(() => {
  const app = document.getElementById('app-pvp');
  const lobby = document.getElementById('pvp-lobby-root');
  const over = (el) => el ? el.scrollWidth - el.clientWidth : null;
  return {
    exists: Boolean(app),
    hidden: app ? app.classList.contains('is-hidden') : null,
    lobbyChildren: lobby ? lobby.children.length : 0,
    inputOverflow: Array.from(document.querySelectorAll('.pvp-app-lobby .pvp-input, .pvp-app-lobby .pvp-select')).map(over).filter((v) => v > 1).length,
    btnOverflow: Array.from(document.querySelectorAll('.pvp-app-lobby .pvp-btn')).map(over).filter((v) => v > 1).length,
    appOverflowX: app ? app.scrollWidth - app.clientWidth : null
  };
})()`;

/* ───────────── 主流程 ───────────── */

async function main() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(UD, { recursive: true });

  const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const args = [ROOT, `--user-data-dir=${UD}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'];
  log('启动 Electron');
  child = spawn(electronExe, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

  /* ───── B9 / B12：桌宠窗 ───── */
  const petGeo = await evalIn(P, PROBE_PET);
  report.data.pet = petGeo;
  assert('桌宠窗：快捷栏正好两个按钮（bag + phone）',
    petGeo.btns.length === 2 && petGeo.btns.map((b) => b.companion).join(',') === 'bag,phone', petGeo.btns);
  assert('桌宠窗：快捷栏无 gift 按钮', !petGeo.btns.some((b) => b.companion === 'gift'), petGeo.btns);
  assert('桌宠窗：快捷栏文案为「背包 / 手机」',
    petGeo.btns.map((b) => b.text).join('/') === '背包/手机', petGeo.btns.map((b) => b.text));
  assert('桌宠窗：快捷栏无横向溢出', petGeo.docOverflowX <= 0, petGeo.docOverflowX);
  assert('桌宠窗：快捷栏整体在窗口内',
    petGeo.bar.x >= -0.5 && petGeo.bar.right <= petGeo.inner.w + 0.5, { bar: petGeo.bar, inner: petGeo.inner });
  if (petGeo.bar && petGeo.btns.length === 2) {
    const barCenter = (petGeo.bar.x + petGeo.bar.right) / 2;
    const btnCenter = (petGeo.btns[0].x + petGeo.btns[1].right) / 2;
    assert('桌宠窗：两个按钮在快捷栏内水平居中', Math.abs(barCenter - btnCenter) <= 2, { barCenter, btnCenter });
    assert('桌宠窗：两个按钮不重叠',
      petGeo.btns[0].right <= petGeo.btns[1].x + 0.5, { a: petGeo.btns[0], b: petGeo.btns[1] });
  }
  assert('桌宠窗：图标尺寸可读（≥14px）', petGeo.icons.every((i) => i.w >= 14 && i.h >= 14), petGeo.icons);
  assert('桌宠窗：.quick-bar 零 backdrop-filter（性能改动生效）', petGeo.bar.backdrop === 'none', petGeo.bar.backdrop);
  assert('桌宠窗：#bubble 零 backdrop-filter（性能改动生效）', petGeo.bubble.backdrop === 'none', petGeo.bubble.backdrop);
  assert('桌宠窗：角色 .buddy-img / .buddy-shell 的 drop-shadow 保留（可见质量特征）',
    /drop-shadow/.test(petGeo.buddyImgFilter || '') && /drop-shadow/.test(petGeo.buddyShellFilter || ''),
    { img: petGeo.buddyImgFilter, shell: petGeo.buddyShellFilter });

  // 截图 1：原始透明底
  report.shots['pet-default'] = await screenshot(P, path.join(OUT_DIR, 'yan-pet-default.png'), petGeo.inner.w, petGeo.inner.h);

  // 截图 1b：快捷栏 4 倍放大（判断图标是否会被误读成挂锁）
  if (petGeo.bar) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: petGeo.inner.w, height: petGeo.inner.h, deviceScaleFactor: 4, mobile: false
    }, P);
    await sleep(500);
    const zoom = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: {
        x: Math.max(0, petGeo.bar.x - 4), y: Math.max(0, petGeo.bar.y - 4),
        width: Math.min(petGeo.inner.w, petGeo.bar.w + 8), height: Math.min(petGeo.inner.h, petGeo.bar.h + 8),
        scale: 1
      }
    }, P);
    fs.writeFileSync(path.join(OUT_DIR, 'yan-pet-quickbar-zoom4x.png'), Buffer.from(zoom.data, 'base64'));
    report.shots['pet-quickbar-zoom4x'] = path.join(OUT_DIR, 'yan-pet-quickbar-zoom4x.png');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: petGeo.inner.w, height: petGeo.inner.h, deviceScaleFactor: 1, mobile: false
    }, P);
    await sleep(300);
  }

  // 截图 2：显示气泡（运行期只改 class/text，不动源码），并把页面底色临时设成杂乱桌面渐变，
  //         用来判断「不透明玻璃底」在真实桌面背景上的观感。
  await evalIn(P, `(() => {
    const b = document.querySelector('#bubble');
    b.textContent = '已切换到「深空蓝」配色';
    b.classList.remove('is-hidden');
    document.documentElement.style.background =
      'linear-gradient(135deg, #2b6cb0 0%, #f6ad55 35%, #ffffff 50%, #48bb78 70%, #e53e3e 100%)';
  })()`);
  await sleep(500);
  const petWithBubble = await evalIn(P, PROBE_PET);
  report.data.petWithBubble = petWithBubble;
  assert('桌宠窗：气泡可见时仍是零 backdrop-filter', petWithBubble.bubble.backdrop === 'none', petWithBubble.bubble.backdrop);
  report.shots['pet-bubble-busy-bg'] = await screenshot(P, path.join(OUT_DIR, 'yan-pet-bubble-busy-bg.png'), petWithBubble.inner.w, petWithBubble.inner.h);
  await evalIn(P, `(() => {
    document.documentElement.style.background = '';
    document.querySelector('#bubble').classList.add('is-hidden');
  })()`);
  await sleep(300);

  /* ───── 打开陪伴窗 ───── */
  const openRes = await evalIn(P, `(async () => ({ r: await window.buddyAPI.companionOpen('phone') }))()`);
  assert('陪伴窗：companionOpen("phone") 成功', openRes && openRes.r && openRes.r.ok, openRes);

  const compTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /companion\.html/.test(t.url));
  }, 30000, 'companion.html');
  const S = await attach(compTarget.id);
  await cdp.send('Page.enable', {}, S);
  await cdp.send('Runtime.enable', {}, S);
  await waitFor(async () => evalIn(S, `Boolean(window.__buddyCompanion && window.__buddyCompanion.state())`), 25000, 'state');

  /* ───── C11：IPC 白名单接受 gift ───── */
  const ipcGift = await evalIn(P, `(async () => ({ r: await window.buddyAPI.companionOpen('gift') }))()`);
  assert('IPC：companionOpen("gift") 不报错（白名单仍接受旧值）', ipcGift && ipcGift.r && ipcGift.r.ok, ipcGift);
  await sleep(700);
  const afterIpcGift = await evalIn(S, `({ tab: window.__buddyCompanion.tab(), mode: window.__buddyCompanion.mode() })`);
  assert('IPC：companionOpen("gift") 路由到背包页 + 可赠送态',
    afterIpcGift.tab === 'bag' && afterIpcGift.mode === 'gift', afterIpcGift);

  /* ───── C10：签到领物品 ───── */
  await evalIn(S, `window.__buddyCompanion.setTab('bag')`);
  await sleep(400);
  for (let i = 0; i < 4; i += 1) {
    await clickSelector(S, '#btn-checkin');
    await sleep(900);
    const got = await evalIn(S, `window.__buddyCompanion.state().items.length`);
    if (got >= 2) break;
  }
  const seeded = await evalIn(S, `window.__buddyCompanion.state().items.length`);
  assert('背包：签到后有纪念物', seeded >= 1, seeded);

  /* ───── C11：data-dock="gift" 仍工作（注入到真实 .phone-dock 容器内，走事件委托） ───── */
  const dockGift = await evalIn(S, `(() => {
    const dock = document.querySelector('.phone-dock');
    if (!dock) return { error: 'no .phone-dock' };
    const btn = document.createElement('button');
    btn.dataset.dock = 'gift';
    btn.id = '__yan_dock_gift';
    dock.appendChild(btn);
    btn.click();
    const r = { tab: window.__buddyCompanion.tab(), mode: window.__buddyCompanion.mode() };
    btn.remove();
    return r;
  })()`);
  assert('data-dock="gift" 仍可用且等价路由到背包页 + 可赠送态',
    dockGift.tab === 'bag' && dockGift.mode === 'gift', dockGift);
  await evalIn(S, `window.__buddyCompanion.setTab('bag')`);
  await sleep(400);

  /* ───── 逐视口取证 ───── */
  for (const [w, h] of [[420, 780], [380, 640]]) {
    const tag = `${w}x${h}`;
    const vp = await applyViewport(S, w, h);
    assert(`[${tag}] CSS 视口 = ${w}×${h}`, vp.w === w && vp.h === h, vp);

    // ① 手机首页
    await evalIn(S, `(() => { window.__buddyCompanion.setTab('phone'); const g = document.querySelector('.phone-grid-wrap'); if (g) g.scrollTop = 0; })()`);
    await sleep(500);
    const home = await evalIn(S, PROBE);
    report.data['home-' + tag] = home;
    assert(`[${tag}] 首页：顶部仅手机 / 背包两页签`,
      home.tabs.length === 2 && home.tabs.map((t) => t.tab).join(',') === 'phone,bag', home.tabs);
    assert(`[${tag}] 首页：dock 仅 bag,home,settings`, home.dock.map((d) => d.dock).join(',') === 'bag,home,settings', home.dock);
    assert(`[${tag}] 首页：#pvp-launcher 高 60px`, home.launcher && Math.abs(home.launcher.h - 60) <= 1, home.launcher);
    assert(`[${tag}] 首页：launcher 在 #phone-grid 之前（无重叠）`,
      home.launcher && home.grid && home.launcher.bottom <= home.grid.y + 0.5,
      { launcherBottom: home.launcher && home.launcher.bottom, gridTop: home.grid && home.grid.y });
    assert(`[${tag}] 首页：24 个桌面槽位完整`, home.phoneSlots === 24, home.phoneSlots);
    assert(`[${tag}] 首页：小组件零 backdrop-filter`,
      home.widget.backdrop === 'none' && home.wx.backdrop === 'none' && home.dockBox.backdrop === 'none' && home.launcher.backdrop === 'none',
      { widget: home.widget.backdrop, wx: home.wx.backdrop, dock: home.dockBox.backdrop, launcher: home.launcher.backdrop });
    assert(`[${tag}] 首页：关键元素零 filter`,
      [home.widget, home.wx, home.dockBox, home.launcher].every((r) => !r || r.filter === 'none'),
      { widget: home.widget.filter, dock: home.dockBox.filter, launcher: home.launcher.filter });
    assert(`[${tag}] 首页：无横向溢出`, home.docOverflowX <= 0, home.docOverflowX);
    assert(`[${tag}] 首页：无文本截断`, home.clipped.length === 0, home.clipped);
    assert(`[${tag}] 首页：正文对比度全部 ≥ 4.5`, home.contrastBelow45 === 0,
      { below45: home.contrastBelow45, below3: home.contrastBelow3, worst: home.contrastWorst.slice(0, 4) });
    report.shots['home-' + tag] = await screenshot(S, path.join(OUT_DIR, `yan-home-${tag}.png`), w, h);

    // ② 背包页（未选中）
    await clickSelector(S, '.win-tab[data-tab="bag"]');
    await sleep(350);
    await rightClickSelector(S, '#bag-grid');
    await sleep(350);
    const bag0 = await evalIn(S, PROBE);
    report.data['bag-' + tag] = bag0;
    assert(`[${tag}] 背包：标题统一「背包 · 赠送」`, bag0.bagTitle === '背包 · 赠送', bag0.bagTitle);
    assert(`[${tag}] 背包：统计四格齐全（连续 / 累计签到 / 已赠件数等）`, bag0.statCells.length === 4, bag0.statCells);
    assert(`[${tag}] 背包：未选中时赠送按钮禁用并给出引导`,
      bag0.giftDisabled === true && /先点一件纪念物/.test(bag0.giftText || ''), bag0.giftText);
    assert(`[${tag}] 背包：未选中时详情卡隐藏`, bag0.detailHidden === true, bag0.detailHidden);
    assert(`[${tag}] 背包：无横向溢出`, bag0.docOverflowX <= 0, bag0.docOverflowX);
    assert(`[${tag}] 背包：无文本截断`, bag0.clipped.length === 0, bag0.clipped);
    assert(`[${tag}] 背包：正文对比度全部 ≥ 4.5`, bag0.contrastBelow45 === 0,
      { below45: bag0.contrastBelow45, worst: bag0.contrastWorst.slice(0, 4) });
    report.shots['bag-' + tag] = await screenshot(S, path.join(OUT_DIR, `yan-bag-${tag}.png`), w, h);

    // ③ 悬停 tooltip
    await hoverSelector(S, '#bag-grid .bag-slot.has-item');
    const tip = await evalIn(S, PROBE);
    report.data['bag-tooltip-' + tag] = { hidden: tip.tooltipHidden, text: tip.tooltipText };
    assert(`[${tag}] 背包：悬停物品出现 tooltip`, tip.tooltipHidden === false && Boolean(tip.tooltipText), tip.tooltipText);
    report.shots['bag-tooltip-' + tag] = await screenshot(S, path.join(OUT_DIR, `yan-bag-tooltip-${tag}.png`), w, h);

    // ④ 左键选中
    await clickSelector(S, '#bag-grid .bag-slot.has-item');
    await sleep(400);
    const bag1 = await evalIn(S, PROBE);
    report.data['bag-selected-' + tag] = bag1;
    assert(`[${tag}] 背包：左键选中 1 件`, bag1.selected === 1, bag1.selected);
    assert(`[${tag}] 背包：选中后赠送按钮直接可用（无需切页）`, bag1.giftDisabled === false, bag1.giftText);
    assert(`[${tag}] 背包：详情卡显示名称 / 稀有度 / 背景故事`,
      !bag1.detailHidden && Boolean(bag1.detailName) && Boolean(bag1.detailRarity) && Boolean(bag1.detailLore),
      { name: bag1.detailName, rarity: bag1.detailRarity, lore: (bag1.detailLore || '').slice(0, 26) });
    report.shots['bag-selected-' + tag] = await screenshot(S, path.join(OUT_DIR, `yan-bag-selected-${tag}.png`), w, h);

    // ⑤ 右键取消选择
    await rightClickSelector(S, '#bag-grid .bag-slot.has-item');
    await sleep(400);
    const bag2 = await evalIn(S, PROBE);
    assert(`[${tag}] 背包：右键取消选择`, bag2.selected === 0 && bag2.giftDisabled === true, { selected: bag2.selected, disabled: bag2.giftDisabled });

    // ⑥ setTab('gift') 向后兼容
    const legacy = await evalIn(S, `(() => {
      window.__buddyCompanion.setTab('gift');
      return {
        tab: window.__buddyCompanion.tab(), mode: window.__buddyCompanion.mode(),
        bagVisible: !document.querySelector('#page-bag').classList.contains('is-hidden'),
        phoneHidden: document.querySelector('#page-phone').classList.contains('is-hidden'),
        activeTabs: Array.from(document.querySelectorAll('.win-tab.is-active')).map((n) => n.dataset.tab)
      };
    })()`);
    report.data['legacy-gift-' + tag] = legacy;
    assert(`[${tag}] 向后兼容：setTab('gift') → 背包页 + 可赠送态`,
      legacy.tab === 'bag' && legacy.mode === 'gift' && legacy.bagVisible && legacy.phoneHidden
      && legacy.activeTabs.join(',') === 'bag', legacy);
    report.shots['bag-giftmode-' + tag] = await screenshot(S, path.join(OUT_DIR, `yan-bag-giftmode-${tag}.png`), w, h);

    // ⑦ 成就页
    await evalIn(S, `window.__buddyCompanion.setTab('achievement')`);
    await sleep(500);
    const achv = await evalIn(S, PROBE_ACHV);
    report.data['achv-' + tag] = achv;
    assert(`[${tag}] 成就页：可见 + 双子页签 + 返回键`,
      achv.pageHidden === false && achv.tabs.length === 2 && achv.back && achv.docOverflowX <= 0, achv);
    report.shots['achv-' + tag] = await screenshot(S, path.join(OUT_DIR, `yan-achv-${tag}.png`), w, h);
    await clickSelector(S, '#achv-back');
    await sleep(400);

    // ⑧ 联机 launcher → 全屏大厅
    await evalIn(S, `window.__buddyCompanion.setTab('phone')`);
    await sleep(350);
    await clickSelector(S, '#pvp-launcher');
    await sleep(900);
    const pvpApp = await evalIn(S, PROBE_PVP_APP);
    report.data['pvp-app-' + tag] = pvpApp;
    assert(`[${tag}] #app-pvp 全屏大厅可见且已挂载`,
      pvpApp.exists && pvpApp.hidden === false && pvpApp.lobbyChildren > 0, pvpApp);
    assert(`[${tag}] #app-pvp 输入 / 按钮无横向溢出`,
      pvpApp.inputOverflow === 0 && pvpApp.btnOverflow === 0 && (pvpApp.appOverflowX === null || pvpApp.appOverflowX <= 0), pvpApp);
    report.shots['pvp-app-' + tag] = await screenshot(S, path.join(OUT_DIR, `yan-pvp-app-${tag}.png`), w, h);
    await clickSelector(S, '#pvp-back');
    await sleep(500);
    const afterBack = await evalIn(S, `({ app: window.__buddyCompanion.app(), launcher: Boolean(document.getElementById('pvp-launcher')), slots: document.querySelectorAll('#phone-grid .phone-slot').length })`);
    assert(`[${tag}] 大厅返回后 launcher 与 24 槽位仍在（联机入口布局未回退）`,
      afterBack.app === '' && afterBack.launcher && afterBack.slots === 24, afterBack);
  }

  /* ───── C10：真实赠送一次 ───── */
  await applyViewport(S, 420, 780);
  await evalIn(S, `window.__buddyCompanion.setTab('bag')`);
  await sleep(400);
  await rightClickSelector(S, '#bag-grid');
  await sleep(350);
  const before = await evalIn(S, `({ aff: window.__buddyCompanion.state().affection, items: window.__buddyCompanion.state().items.length, gifts: window.__buddyCompanion.state().giftsGiven })`);
  await clickSelector(S, '#bag-grid .bag-slot.has-item');
  await sleep(350);
  await clickSelector(S, '#btn-gift');
  await sleep(1300);
  const after = await evalIn(S, `({
    aff: window.__buddyCompanion.state().affection,
    items: window.__buddyCompanion.state().items.length,
    gifts: window.__buddyCompanion.state().giftsGiven,
    toast: (document.querySelector('#toast') || {}).textContent || null,
    toastHidden: (document.querySelector('#toast') || { classList: { contains: () => true } }).classList.contains('is-hidden'),
    selected: document.querySelectorAll('#bag-grid .bag-slot.is-selected').length,
    giftDisabled: document.querySelector('#btn-gift').disabled,
    renderedItems: document.querySelectorAll('#bag-grid .bag-slot.has-item').length
  })`);
  report.data.gift = { before, after };
  assert('真实赠送：库存 -1', after.items === before.items - 1, { before, after });
  assert('真实赠送：已赠件数 +1', after.gifts === before.gifts + 1, { before, after });
  assert('真实赠送：好感度上升', after.aff > before.aff, { before, after });
  assert('真实赠送：选中态清空', after.selected === 0, after.selected);
  assert('真实赠送：赠送按钮回到禁用', after.giftDisabled === true, after.giftDisabled);
  assert('真实赠送：出现中文 toast 反馈', Boolean(after.toast) && /送出/.test(after.toast), after.toast);
  assert('真实赠送：渲染层物品数同步减少', after.renderedItems === after.items, { rendered: after.renderedItems, state: after.items });
  report.shots['bag-after-gift'] = await screenshot(S, path.join(OUT_DIR, 'yan-bag-after-gift-420x780.png'), 420, 780);

  /* ───── C15：四套主题下炫彩层跟随 + 可读性 ───── */
  await applyViewport(S, 420, 780);
  await evalIn(S, `window.__buddyCompanion.setTab('bag')`);
  await sleep(350);
  for (const preset of ['deep-space', 'warm-sun', 'forest', 'sakura']) {
    const setRes = await evalIn(S, `(async () => {
      const btn = document.querySelector('#theme-presets .preset-btn[data-preset="${preset}"]');
      if (!btn) return { ok: false, reason: 'preset-btn not found' };
      btn.click();
      await new Promise((r) => setTimeout(r, 500));
      return { ok: true };
    })()`);
    if (!setRes.ok) {
      assert(`[${preset}] 主题预设按钮存在`, false, setRes);
      continue;
    }
    await sleep(500);
    const p = await evalIn(S, PROBE);
    const rootVars = await evalIn(S, `(() => {
      const cs = getComputedStyle(document.documentElement);
      return {
        cyberCyan: cs.getPropertyValue('--cyber-cyan').trim(),
        cyberInk: cs.getPropertyValue('--cyber-ink').trim(),
        cyberMuted: cs.getPropertyValue('--cyber-muted').trim(),
        petPrimary: cs.getPropertyValue('--pet-primary').trim(),
        petAccent: cs.getPropertyValue('--pet-accent').trim(),
        petAccentRgb: cs.getPropertyValue('--pet-accent-rgb').trim(),
        ink: cs.getPropertyValue('--ink').trim(),
        muted: cs.getPropertyValue('--muted').trim()
      };
    })()`);
    report.data['theme-' + preset] = { vars: rootVars, contrastBelow45: p.contrastBelow45, worst: p.contrastWorst.slice(0, 5), gradientBacked: p.gradientBackedSamples };
    assert(`[${preset}] 主题切换后正文对比度全部 ≥ 4.5（渐变底元素另行目视确认）`, p.contrastBelow45 === 0,
      { below45: p.contrastBelow45, worst: p.contrastWorst.slice(0, 4), gradientBackedCount: p.gradientBackedCount });
    assert(`[${preset}] 炫彩层主色跟随用户主题（--pet-primary / --pet-accent-rgb 非空）`,
      Boolean(rootVars.petPrimary) && Boolean(rootVars.petAccentRgb), rootVars);
    assert(`[${preset}] 炫彩层文字色变量已定义`, Boolean(rootVars.cyberInk) && Boolean(rootVars.cyberMuted), rootVars);
    report.shots['theme-' + preset] = await screenshot(S, path.join(OUT_DIR, `yan-theme-${preset}-bag.png`), 420, 780);
  }

  /* ───── B8：3D 形象渲染与动画存在性（切换到 3D 后截图 + 采样画面变化） ───── */
  const to3d = await evalIn(P, `(async () => ({ r: await window.buddyAPI.setAppearance({ type: '3d', skin: 'rich-cat', model: '', style3d: 'vanguard-blue' }) }))()`);
  await sleep(6000);
  const three = await evalIn(P, `(() => {
    const c = document.querySelector('#buddy-3d');
    const img = document.querySelector('#buddy-img');
    const loading = document.querySelector('#buddy-loading');
    return {
      canvasHidden: c ? c.classList.contains('is-hidden') : null,
      canvasW: c ? c.width : 0, canvasH: c ? c.height : 0,
      imgHidden: img ? img.classList.contains('is-hidden') : null,
      loadingHidden: loading ? loading.classList.contains('is-hidden') : null
    };
  })()`);
  report.data.threeD = { setResult: to3d, state: three };
  assert('3D 模式：canvas 可见且已渲染（非 0 尺寸）',
    three.canvasHidden === false && three.canvasW > 0 && three.canvasH > 0 && three.imgHidden === true, three);
  // 采样两次截图的字节差异，证明待机动画确实在跑（自转 / 呼吸）
  const shotA = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: petGeo.inner.w, height: petGeo.inner.h, scale: 1 } }, P);
  await sleep(1200);
  const shotB = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: petGeo.inner.w, height: petGeo.inner.h, scale: 1 } }, P);
  const animated = shotA.data !== shotB.data;
  report.data.threeD.animatedFramesDiffer = animated;
  assert('3D 模式：1.2s 间隔两帧画面不同（待机动画在运行）', animated, { animated });
  fs.writeFileSync(path.join(OUT_DIR, 'yan-pet-3d.png'), Buffer.from(shotB.data, 'base64'));
  report.shots['pet-3d'] = path.join(OUT_DIR, 'yan-pet-3d.png');
  // 还原 2D
  await evalIn(P, `(async () => { await window.buddyAPI.setAppearance({ type: '2d', skin: 'rich-cat', model: '', style3d: 'vanguard-blue' }); return true; })()`);
  await sleep(2500);

  /* ───── C11：深链 ?tab=gift ───── */
  const deep = await evalIn(S, `(async () => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'gift');
    window.location.href = url.toString();
    return true;
  })()`);
  void deep;
  await sleep(2500);
  await waitFor(async () => evalIn(S, `Boolean(window.__buddyCompanion && window.__buddyCompanion.state())`), 25000, '深链重载后 state');
  const deepState = await evalIn(S, `({ tab: window.__buddyCompanion.tab(), mode: window.__buddyCompanion.mode(), href: window.location.search })`);
  report.data.deepLink = deepState;
  assert('深链 ?tab=gift：路由到背包页 + 可赠送态，不报错',
    deepState.tab === 'bag' && deepState.mode === 'gift', deepState);

  report.finishedAt = new Date().toISOString();
  report.summary = { total: report.assertions.length, passed: report.assertions.filter((a) => a.ok).length, failed: report.assertions.filter((a) => !a.ok).length };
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
      await sleep(700);
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    log('Electron 已关闭');
  });
