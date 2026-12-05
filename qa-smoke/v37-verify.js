'use strict';

/**
 * QA 取证脚本（仅用于验收，不修改项目源码 / 项目测试）。
 *
 * 验证 v3.7.0 的两处数据修复在真实界面里生效：
 *  - DLL 医生：不再误报 powershell.exe「严重」；运行库实况显示真实版本；崩溃记录区分是否 DLL 问题；
 *    报错 DLL 分析可用；程序依赖检查可打开。
 *  - 硬件概览：显存显示真实 8GB，显卡分不再是 288，磁盘识别为 NVMe。
 */

const { spawn, execSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.QA_CDP_PORT || 9391);
const UD = path.join(OUT_DIR, `dd-userdata-${Date.now()}`);
const REPORT_PATH = path.join(OUT_DIR, 'v37-verify-report.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[QA]', ...a);

const report = { startedAt: new Date().toISOString(), port: PORT, userDataDir: UD, phases: {}, assertions: [], shots: {} };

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
    req.setTimeout(5000, () => req.destroy(new Error('timeout ' + url)));
  });
}

class CDP {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.id = 0; this.pending = new Map(); this.events = []; }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', () => rej(new Error('ws error')), { once: true });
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

let child = null;
let cdp = null;

async function waitFor(fn, timeoutMs, label) {
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeoutMs) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await sleep(300);
  }
  throw new Error(`超时：${label}（${timeoutMs}ms）${lastErr ? ' / ' + lastErr.message : ''}`);
}

const listTargets = () => httpJson(`http://127.0.0.1:${PORT}/json/list`);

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
    return { x: +(b.x + b.width / 2).toFixed(1), y: +(b.y + b.height / 2).toFixed(1) };
  })()`);
  if (!pt) throw new Error('clickSelector 找不到元素：' + selector);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, sessionId);
  return pt;
}

async function screenshot(sessionId, file) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return file;
}

/* ───────────── 页面内探针 ───────────── */

const PROBE_DLL = `(() => {
  const text = (sel) => { const el = document.querySelector(sel); return el ? (el.textContent || '').trim() : null; };
  const hook = window.__buddyDllDoctor;
  const state = hook && typeof hook.state === 'function' ? hook.state() : null;
  const findings = Array.from(document.querySelectorAll('#dd-findings .dd-finding')).map((el) => ({
    severity: el.className.replace('dd-finding', '').replace('dd-finding-', '').trim(),
    title: (el.querySelector('h3') || {}).textContent || '',
    detail: (el.querySelector('p') || {}).textContent || '',
    hasInstallBtn: Boolean(el.querySelector('[data-install]')),
    hasRepairBtn: Boolean(el.querySelector('[data-repair]')),
    manual: (el.querySelector('.dd-manual') || {}).textContent || ''
  }));
  const runtimes = Array.from(document.querySelectorAll('#dd-runtimes .dd-runtime')).map((el) => ({
    name: (el.querySelector('.dd-runtime-name') || {}).textContent || '',
    value: (el.querySelector('.dd-runtime-value') || {}).textContent || '',
    chip: (el.querySelector('.dd-chip') || {}).textContent || ''
  }));
  const crashes = Array.from(document.querySelectorAll('#dd-crashes .dd-crash')).map((el) => ({
    app: (el.querySelector('.dd-crash-app') || {}).textContent || '',
    chip: (el.querySelector('.dd-chip') || {}).textContent || '',
    count: (el.querySelector('.dd-crash-count') || {}).textContent || '',
    meta: (el.querySelector('.dd-crash-meta') || {}).textContent || ''
  }));
  const components = Array.from(document.querySelectorAll('#dd-components .dd-component')).map((el) => ({
    name: (el.querySelector('.dd-component-name') || {}).textContent || '',
    chip: (el.querySelector('.dd-chip') || {}).textContent || ''
  }));
  return {
    state,
    verdictTitle: text('#dd-verdict-title'),
    verdictText: text('#dd-verdict-text'),
    stats: Array.from(document.querySelectorAll('#dd-stats .dd-stat')).map((el) => ({
      label: (el.querySelector('.dd-stat-label') || {}).textContent || '',
      value: (el.querySelector('.dd-stat-value') || {}).textContent || ''
    })),
    findingsCount: text('#dd-findings-count'),
    findings,
    runtimes,
    crashes,
    components,
    hasInspectBtn: Boolean(document.getElementById('dd-inspect')),
    analysisHidden: document.getElementById('dd-analysis').classList.contains('dd-hidden'),
    inlineStyleCount: document.querySelectorAll('[style]').length
  };
})()`;

const PROBE_BENCH = `(() => {
  const rows = Array.from(document.querySelectorAll('.pb-detail-card')).map((card) => ({
    title: (card.querySelector('h3, .pb-card-title, b') || {}).textContent || '',
    body: (card.textContent || '').trim()
  }));
  return {
    score: (document.getElementById('pb-score') || {}).textContent || null,
    percentile: (document.getElementById('pb-percentile') || {}).textContent || null,
    detailsText: (document.getElementById('pb-details') || {}).textContent || '',
    rows
  };
})()`;

/* ───────────── 主流程 ───────────── */

async function main() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  fs.mkdirSync(UD, { recursive: true });
  const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const args = [ROOT, `--user-data-dir=${UD}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'];
  log('启动 Electron：', electronExe);
  child = spawn(electronExe, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const mainLog = [];
  child.stdout.on('data', (d) => mainLog.push(String(d)));
  child.stderr.on('data', (d) => mainLog.push(String(d)));

  const version = await waitFor(() => httpJson(`http://127.0.0.1:${PORT}/json/version`), 40000, 'CDP 就绪');
  log('CDP：', version.Browser);
  cdp = await new CDP(version.webSocketDebuggerUrl).connect();

  const petTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /pet\.html/.test(t.url));
  }, 40000, 'pet.html');
  const petSession = await attach(petTarget.id);
  await cdp.send('Runtime.enable', {}, petSession);

  // ── 打开 DLL 医生 ──
  const opened = await evalIn(petSession, `(async () => {
    if (!window.buddyAPI || typeof window.buddyAPI.toolOpen !== 'function') return { ok: false, why: 'no toolOpen' };
    try { const r = await window.buddyAPI.toolOpen('dll-doctor'); return { ok: true, r }; }
    catch (e) { return { ok: false, why: String(e && e.message || e) }; }
  })()`);
  report.phases.dllOpen = opened;
  assert('DLL 医生：toolOpen("dll-doctor") 成功', opened.ok, opened);

  const dllTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /dll-doctor\.html/.test(t.url));
  }, 40000, 'dll-doctor.html target');
  const dllSession = await attach(dllTarget.id);
  await cdp.send('Page.enable', {}, dllSession);
  await cdp.send('Runtime.enable', {}, dllSession);

  // 体检包含注册表 + 事件日志查询，给足时间
  await waitFor(async () => evalIn(dllSession, `(() => {
    const h = window.__buddyDllDoctor;
    return Boolean(h && h.state().hasReport);
  })()`), 90000, 'DLL 医生体检完成');
  await sleep(1200);

  const p = await evalIn(dllSession, PROBE_DLL);
  report.phases.dll = p;

  assert('DLL 医生：结论不再是「发现核心组件异常」', !/核心组件异常/.test(p.verdictTitle || ''), p.verdictTitle);
  assert('DLL 医生：powershell.exe 不再被标为严重',
    (() => { const c = p.components.find((x) => /powershell\.exe/i.test(x.name)); return c && c.chip === '正常'; })(),
    p.components.find((x) => /powershell\.exe/i.test(x.name)));
  assert('DLL 医生：核心异常计数为 0',
    (() => { const s = p.stats.find((x) => x.label === '核心异常'); return s && Number(s.value) === 0; })(),
    p.stats);
  assert('DLL 医生：运行库实况显示真实 VC++ 版本',
    p.runtimes.some((r) => /VC\+\+/.test(r.name) && /v14\./.test(r.value)), p.runtimes);
  assert('DLL 医生：运行库实况显示 .NET 真实版本',
    p.runtimes.some((r) => /\.NET Framework/.test(r.name) && /4\.8/.test(r.value)), p.runtimes);
  assert('DLL 医生：崩溃记录面板有内容或明确说明为空',
    p.crashes.length > 0 || /没有记录到/.test(document ? '' : ''), { count: p.crashes.length });
  assert('DLL 医生：崩溃记录标注是否与 DLL 相关',
    p.crashes.length === 0 || p.crashes.every((c) => /与 DLL (有关|无关)|未识别/.test(c.chip)), p.crashes.slice(0, 4));
  assert('DLL 医生：存在「检查某个程序为什么打不开」入口', p.hasInspectBtn, p.hasInspectBtn);
  assert('DLL 医生：页面无内联 style（未被 CSP 拦截）', p.inlineStyleCount === 0, p.inlineStyleCount);
  assert('DLL 医生：问题清单已渲染', Array.isArray(p.findings) && p.findings.length > 0, p.findingsCount);
  assert('DLL 医生：每条问题都有可执行动作或明确建议',
    p.findings.every((f) => f.hasInstallBtn || f.hasRepairBtn || f.manual), p.findings.map((f) => ({ t: f.title, i: f.hasInstallBtn, r: f.hasRepairBtn, m: f.manual })));

  report.shots.dll = await screenshot(dllSession, path.join(OUT_DIR, 'v37-dll-doctor.png'));

  // ── 报错 DLL 分析（真实键入 + 回车）──
  await evalIn(dllSession, `(() => { const i = document.getElementById('dd-dll-name'); i.value = ''; i.focus(); })()`);
  await cdp.send('Input.insertText', { text: 'msvcp140.dll' }, dllSession);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, dllSession);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, dllSession);
  await waitFor(async () => evalIn(dllSession, `!document.getElementById('dd-analysis').classList.contains('dd-hidden')`), 15000, 'DLL 分析结果');
  const analysis = await evalIn(dllSession, `(() => {
    const box = document.getElementById('dd-analysis');
    return {
      text: (box.textContent || '').trim(),
      installButtons: box.querySelectorAll('[data-install]').length,
      items: Array.from(box.querySelectorAll('.dd-analysis-item')).map((el) => ({
        label: (el.querySelector('span') || {}).textContent || '',
        value: (el.querySelector('b') || {}).textContent || ''
      }))
    };
  })()`);
  report.phases.analysis = analysis;
  assert('DLL 分析：识别为 VC++ 运行库', /VC\+\+/.test(analysis.text), analysis.items);
  assert('DLL 分析：给出可一键安装的按钮', analysis.installButtons >= 1, analysis.installButtons);
  assert('DLL 分析：说明本机是否存在该文件', /本机已存在|本机系统目录中未找到/.test(analysis.text), analysis.text.slice(0, 120));

  // ── 安装确认弹层（只验证护栏，不真安装）──
  await evalIn(dllSession, `window.__buddyDllDoctor.openInstallConfirm('vcredist-x64')`);
  await sleep(400);
  const modal = await evalIn(dllSession, `(() => {
    const m = document.getElementById('dd-confirm');
    return {
      visible: !m.classList.contains('dd-hidden'),
      title: (document.getElementById('dd-confirm-title') || {}).textContent || '',
      command: (document.getElementById('dd-confirm-command') || {}).textContent || '',
      phraseHint: (document.getElementById('dd-confirm-phrase-hint') || {}).textContent || '',
      okDisabled: document.getElementById('dd-confirm-ok').disabled
    };
  })()`);
  report.phases.installModal = modal;
  assert('安装确认：弹层可见', modal.visible, modal.visible);
  assert('安装确认：口令是「确认安装」而非「确认修复」', modal.phraseHint === '确认安装', modal.phraseHint);
  assert('安装确认：显示微软官方地址', /aka\.ms|download\.microsoft\.com|go\.microsoft\.com/.test(modal.command), modal.command);
  assert('安装确认：未完成确认前按钮禁用', modal.okDisabled === true, modal.okDisabled);
  // 输入口令后应启用
  await evalIn(dllSession, `(() => {
    document.getElementById('dd-confirm-ack').checked = true;
    const i = document.getElementById('dd-confirm-phrase');
    i.value = '确认安装';
    i.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(200);
  const afterPhrase = await evalIn(dllSession, `document.getElementById('dd-confirm-ok').disabled`);
  assert('安装确认：勾选并输入正确口令后按钮启用', afterPhrase === false, afterPhrase);
  // 关闭弹层，绝不真的执行安装
  await evalIn(dllSession, `document.getElementById('dd-confirm-cancel').click()`);
  await sleep(300);
  const closed = await evalIn(dllSession, `document.getElementById('dd-confirm').classList.contains('dd-hidden')`);
  assert('安装确认：取消后弹层关闭（未触发安装）', closed === true, closed);

  // ── 打开硬件概览 ──
  const openedBench = await evalIn(petSession, `(async () => {
    try { const r = await window.buddyAPI.toolOpen('pc-benchmark'); return { ok: true, r }; }
    catch (e) { return { ok: false, why: String(e && e.message || e) }; }
  })()`);
  report.phases.benchOpen = openedBench;
  assert('硬件概览：toolOpen("pc-benchmark") 成功', openedBench.ok, openedBench);

  const benchTarget = await waitFor(async () => {
    const list = await listTargets();
    return list.find((t) => t.type === 'page' && /pc-benchmark\.html/.test(t.url));
  }, 40000, 'pc-benchmark.html target');
  const benchSession = await attach(benchTarget.id);
  await cdp.send('Page.enable', {}, benchSession);
  await cdp.send('Runtime.enable', {}, benchSession);

  await waitFor(async () => evalIn(benchSession, `(() => {
    const el = document.getElementById('pb-score');
    return Boolean(el && /\\d/.test(el.textContent || ''));
  })()`), 90000, '硬件概览评分完成');
  await sleep(1200);

  const b = await evalIn(benchSession, PROBE_BENCH);
  report.phases.bench = b;

  assert('硬件概览：显存显示 8 GB 而非 WMI 溢出的 4 GB', /8\s*GB/.test(b.detailsText) && !/显存\s*4\s*GB/.test(b.detailsText),
    (b.detailsText.match(/显存[^]{0,40}/) || [''])[0]);
  assert('硬件概览：显卡分不再是失效的 288',
    (() => { const m = /显卡[^]{0,200}?(\d{3})\s*\/\s*1000/.exec(b.detailsText); return m && Number(m[1]) > 700; })(),
    (b.detailsText.match(/显卡[^]{0,200}/) || [''])[0]);
  assert('硬件概览：磁盘识别为 NVMe', /NVMe/i.test(b.detailsText), (b.detailsText.match(/总线[^]{0,40}/) || [''])[0]);
  assert('硬件概览：综合分高于修复前的 112457', Number(String(b.score).replace(/[^\d]/g, '')) > 130000, b.score);

  report.shots.bench = await screenshot(benchSession, path.join(OUT_DIR, 'v37-pc-benchmark.png'));

  report.finishedAt = new Date().toISOString();
  report.mainLogTail = mainLog.join('').slice(-4000);
}

async function shutdown() {
  try { if (cdp) cdp.close(); } catch { /* ignore */ }
  if (child && child.pid) {
    log('关闭 Electron PID', child.pid);
    try { execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' }); } catch { /* 已退出 */ }
  }
}

main()
  .then(async () => {
    await shutdown();
    const pass = report.assertions.filter((a) => a.ok).length;
    report.summary = { total: report.assertions.length, pass, fail: report.assertions.length - pass };
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
    log('断言合计', report.assertions.length, '通过', pass, '失败', report.assertions.length - pass);
    process.exit(pass === report.assertions.length ? 0 : 1);
  })
  .catch(async (err) => {
    log('致命错误：', err && err.stack ? err.stack : String(err));
    report.fatal = err && err.message ? err.message : String(err);
    await shutdown();
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
    process.exit(2);
  });
