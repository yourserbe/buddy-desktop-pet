'use strict';

/**
 * QA 独立取证脚本（重新打包验收 · 可选加分项）
 *
 * 目的：验证【新打包产物】(dist-v3.6.0-ui/win-unpacked) 的联机界面真的能渲染，
 *       而不只是文件进了包。
 *
 * 做法：
 *  1. 启动【打包后的 exe】（不是源码开发模式），清除 ELECTRON_RUN_AS_NODE，
 *     独立 --user-data-dir（放 qa-smoke/）、独立 --remote-debugging-port。
 *  2. CDP 找到桌宠页 → 调 window.buddyAPI.companionOpen('phone')。
 *  3. 挂到 companion.html target，按 420×780 取证：
 *       - 首页：#pvp-launcher 存在、位于 .phone-grid-wrap 内且在 #phone-grid 之前、
 *         高度约 60px、网格未被挤压（grid 高度与 launcher 无关）。
 *       - 点击 launcher → #app-pvp 全屏可见、#pvp-lobby-root 存在。
 *       - 点返回 → 回到桌面首页。
 *  4. 结束时关闭自己启动的进程。
 *
 * 只读项目文件；仅在 qa-smoke/ 写取证产物。
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = __dirname;
const PORT = Number(process.env.QA_CDP_PORT || 9391);
const UD = path.join(OUT_DIR, `qa-pkg-userdata-${Date.now()}`);
const REPORT = path.join(OUT_DIR, 'qa-repack-render-report.json');
const EXE = path.join(ROOT, 'dist-v3.6.0-ui/win-unpacked/WorkBuddy Desktop Pet.exe');

const SHOTS = {
  home: path.join(OUT_DIR, 'qa-repack-pkg-home-420x780.png'),
  app: path.join(OUT_DIR, 'qa-repack-pkg-app-420x780.png'),
  back: path.join(OUT_DIR, 'qa-repack-pkg-back-420x780.png'),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[QA]', ...a);

const report = {
  startedAt: new Date().toISOString(),
  exe: EXE,
  exeBytes: fs.existsSync(EXE) ? fs.statSync(EXE).size : null,
  port: PORT,
  userDataDir: UD,
  assertions: [],
  shots: {},
  errors: [],
};

function assert(name, ok, detail) {
  report.assertions.push({ name, ok: Boolean(ok), detail: detail === undefined ? null : detail });
  log(ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail));
}

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(buf));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('timeout ' + url)));
  });
}

async function listTargets() {
  try {
    return await httpJson(`http://127.0.0.1:${PORT}/json/list`);
  } catch {
    return null;
  }
}

/** 极简 CDP 客户端 */
class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
      this.ws.on('open', () => resolve(this));
      this.ws.on('error', (e) => reject(e));
      this.ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: rs, reject: rj } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rj(new Error(JSON.stringify(msg.error)));
          else rs(msg.result);
        } else if (msg.method) {
          this.events.push(msg);
        }
      });
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
    }
    return r.result.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function waitForTarget(pred, timeoutMs, label) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    const list = await listTargets();
    if (list) {
      last = list;
      const hit = list.find(pred);
      if (hit) return hit;
    }
    await sleep(400);
  }
  throw new Error(
    `等待 target 超时(${label})；最后可见: ` +
      JSON.stringify((last || []).map((t) => ({ type: t.type, url: t.url, title: t.title }))).slice(0, 1200)
  );
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error('打包 exe 不存在: ' + EXE);
  log('exe =', EXE, 'bytes =', report.exeBytes);
  log('userDataDir =', UD);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  report.env = { ELECTRON_RUN_AS_NODE: env.ELECTRON_RUN_AS_NODE || '(cleared)' };

  const child = spawn(
    EXE,
    [`--user-data-dir=${UD}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'],
    { env, cwd: path.dirname(EXE), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );
  report.pid = child.pid;
  let stderrBuf = '';
  child.stdout.on('data', (d) => (stderrBuf += d.toString()));
  child.stderr.on('data', (d) => (stderrBuf += d.toString()));
  child.on('error', (e) => report.errors.push('spawn error: ' + e.message));

  const killAll = () => {
    try {
      child.kill('SIGTERM');
    } catch {}
    try {
      // Windows 下连同子进程一起结束
      require('node:child_process').execSync(
        `taskkill /PID ${child.pid} /T /F`,
        { stdio: 'ignore', windowsHide: true }
      );
    } catch {}
  };

  let petCdp = null;
  let compCdp = null;
  try {
    // ---- 1. 等待 CDP 就绪 ----
    const t0 = Date.now();
    let ok = false;
    while (Date.now() - t0 < 60000) {
      const list = await listTargets();
      if (list && list.length) {
        ok = true;
        break;
      }
      await sleep(500);
    }
    assert('CDP 端口就绪（打包 exe 成功启动）', ok, { port: PORT, waitedMs: Date.now() - t0 });
    if (!ok) throw new Error('CDP 未就绪；stderr=' + stderrBuf.slice(-800));

    const targets = await listTargets();
    report.targetsAtStart = targets.map((t) => ({ type: t.type, url: t.url, title: t.title }));
    log('启动时 targets:', JSON.stringify(report.targetsAtStart));

    // ---- 2. 找桌宠页并打开陪伴窗 ----
    const pet = targets.find((t) => t.type === 'page' && /pet\.html/.test(t.url)) ||
      targets.find((t) => t.type === 'page');
    assert('找到桌宠主页面 target', !!pet, pet ? pet.url : null);
    if (!pet) throw new Error('无 page target');

    petCdp = await new CDP(pet.webSocketDebuggerUrl).connect();
    await petCdp.send('Runtime.enable');
    const hasApi = await petCdp.eval('typeof window.buddyAPI === "object" && typeof window.buddyAPI.companionOpen === "function"');
    assert('桌宠页暴露 window.buddyAPI.companionOpen', hasApi === true, { hasApi });

    await petCdp.eval('window.buddyAPI.companionOpen("phone")');
    log('已调用 companionOpen("phone")');

    // ---- 3. 挂到陪伴窗 ----
    const comp = await waitForTarget(
      (t) => t.type === 'page' && /companion\.html/.test(t.url),
      30000,
      'companion.html'
    );
    assert('陪伴窗 target 已创建', !!comp, comp.url);
    log('陪伴窗 url =', comp.url);

    compCdp = await new CDP(comp.webSocketDebuggerUrl).connect();
    await compCdp.send('Page.enable');
    await compCdp.send('Runtime.enable');
    await compCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 420,
      height: 780,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(1800); // 等 ESM 引导 + mountPvpCard 异步完成

    // ---- 4. 首页取证 ----
    const homeProbe = `(() => {
      const q = (s) => document.querySelector(s);
      const launcher = q('#pvp-launcher');
      const grid = q('#phone-grid');
      const gridWrap = q('#page-phone .phone-grid-wrap');
      const shell = q('#page-phone .phone-shell');
      const appPvp = q('#app-pvp');
      const lobbyRoot = q('#pvp-lobby-root');
      const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect();
        return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
      let order = null;
      if (gridWrap && launcher && grid) {
        const kids = Array.from(gridWrap.children);
        order = { launcherIndex: kids.indexOf(launcher), gridIndex: kids.indexOf(grid),
                  launcherBeforeGrid: kids.indexOf(launcher) > -1 && kids.indexOf(launcher) < kids.indexOf(grid) };
      }
      return {
        hasLauncher: !!launcher,
        launcherRect: r(launcher),
        launcherClass: launcher ? launcher.className : null,
        launcherParentIsGridWrap: !!(launcher && gridWrap && launcher.parentElement === gridWrap),
        launcherInShellDirectly: !!(launcher && shell && launcher.parentElement === shell),
        gridRect: r(grid),
        gridWrapRect: r(gridWrap),
        shellRect: r(shell),
        order,
        hasAppPvp: !!appPvp,
        appPvpHidden: appPvp ? (appPvp.hidden || getComputedStyle(appPvp).display === 'none') : null,
        hasLobbyRoot: !!lobbyRoot,
        hasOldPvpCard: !!q('#pvp-card'),
        hasPvpCardClass: !!document.querySelector('.pvp-card'),
        launcherComputedHeight: launcher ? getComputedStyle(launcher).height : null,
        launcherState: launcher ? launcher.dataset.state : null,
        gridSlotCount: grid ? grid.children.length : null,
      };
    })()`;
    const home = await compCdp.eval(homeProbe);
    report.home = home;
    log('首页探针 =', JSON.stringify(home));

    assert('首页存在 #pvp-launcher', home.hasLauncher === true, home.launcherRect);
    assert('launcher 使用 .pvp-launcher 类', /pvp-launcher/.test(home.launcherClass || ''), home.launcherClass);
    assert('launcher 挂在 .phone-grid-wrap 内（非 phone-shell 末尾大卡片）', home.launcherParentIsGridWrap === true);
    assert('launcher 不是 phone-shell 的直接子节点（旧实现已移除）', home.launcherInShellDirectly === false);
    assert('launcher 位于 #phone-grid 之前', home.order && home.order.launcherBeforeGrid === true, home.order);
    assert('launcher 高度约 60px', Math.abs((home.launcherRect?.h ?? 0) - 60) <= 2, home.launcherRect);
    assert('launcher 计算高度为 60px', home.launcherComputedHeight === '60px', home.launcherComputedHeight);
    assert('网格未被挤压（grid 高度 > 0 且仍有多槽位）', (home.gridRect?.h ?? 0) > 100 && (home.gridSlotCount ?? 0) > 0,
      { gridRect: home.gridRect, slots: home.gridSlotCount });
    assert('首页不存在旧 #pvp-card 大卡片', home.hasOldPvpCard === false);
    assert('首页不存在 .pvp-card 类元素', home.hasPvpCardClass === false);
    assert('首页 #app-pvp 默认不可见', home.hasAppPvp === true ? home.appPvpHidden === true : true,
      { hasAppPvp: home.hasAppPvp, hidden: home.appPvpHidden });
    assert('首页 #pvp-lobby-root 已在 DOM 内', home.hasLobbyRoot === true);

    const shotHome = await compCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(SHOTS.home, Buffer.from(shotHome.data, 'base64'));
    report.shots.home = SHOTS.home;
    assert('首页截图已生成', fs.existsSync(SHOTS.home) && fs.statSync(SHOTS.home).size > 1000,
      fs.existsSync(SHOTS.home) ? fs.statSync(SHOTS.home).size : 0);

    // ---- 5. 点击 launcher → 全屏应用 ----
    await compCdp.eval(`(() => { const b = document.querySelector('#pvp-launcher'); if (b) b.click(); return !!b; })()`);
    await sleep(1200);

    const appProbe = `(() => {
      const q = (s) => document.querySelector(s);
      const app = q('#app-pvp');
      const lobby = q('#pvp-lobby-root');
      const shell = q('#page-phone .phone-shell');
      const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect();
        return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
      const cs = app ? getComputedStyle(app) : null;
      return {
        hasApp: !!app,
        hidden: app ? (app.hidden || cs.display === 'none') : null,
        display: cs ? cs.display : null,
        rect: r(app),
        shellRect: r(shell),
        hasLobby: !!lobby,
        lobbyRect: r(lobby),
        lobbyChildren: lobby ? lobby.children.length : 0,
        lobbyText: lobby ? (lobby.innerText || '').slice(0, 200) : null,
        scrollPresent: !!document.querySelector('#app-pvp .pvp-app-scroll'),
        backBtn: !!document.querySelector('#app-pvp .app-back, #app-pvp [data-role="back"], #app-pvp .app-head-back'),
      };
    })()`;
    const app = await compCdp.eval(appProbe);
    report.app = app;
    log('全屏应用探针 =', JSON.stringify(app));

    assert('点击 launcher 后 #app-pvp 可见', app.hasApp === true && app.hidden === false,
      { hidden: app.hidden, display: app.display });
    assert('#app-pvp 铺满手机容器（全屏）',
      app.rect && app.shellRect && app.rect.w >= app.shellRect.w - 2 && app.rect.h >= app.shellRect.h - 2,
      { app: app.rect, shell: app.shellRect });
    assert('#pvp-lobby-root 可见且已挂载大厅内容', app.hasLobby === true && (app.lobbyChildren ?? 0) > 0,
      { children: app.lobbyChildren });
    assert('全屏应用内存在 .pvp-app-scroll 滚动容器', app.scrollPresent === true);

    const shotApp = await compCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(SHOTS.app, Buffer.from(shotApp.data, 'base64'));
    report.shots.app = SHOTS.app;
    assert('全屏应用截图已生成', fs.existsSync(SHOTS.app) && fs.statSync(SHOTS.app).size > 1000,
      fs.existsSync(SHOTS.app) ? fs.statSync(SHOTS.app).size : 0);

    // ---- 6. 返回桌面 ----
    const backClicked = await compCdp.eval(`(() => {
      const app = document.querySelector('#app-pvp');
      if (!app) return { ok: false, why: 'no app' };
      const cands = Array.from(app.querySelectorAll('button, [role="button"], .app-back, .app-head-back, [data-role="back"]'));
      const back = cands.find((b) => /返回|back|‹|←/i.test((b.textContent || '') + (b.getAttribute('aria-label') || '') + (b.className || '')));
      if (back) { back.click(); return { ok: true, how: 'button', text: (back.textContent || '').trim().slice(0, 40) }; }
      return { ok: false, why: 'no back button found', cands: cands.length };
    })()`);
    log('返回点击 =', JSON.stringify(backClicked));
    await sleep(1000);

    const backProbe = `(() => {
      const app = document.querySelector('#app-pvp');
      const launcher = document.querySelector('#pvp-launcher');
      const cs = app ? getComputedStyle(app) : null;
      return {
        appHidden: app ? (app.hidden || cs.display === 'none') : null,
        launcherVisible: !!launcher && launcher.getBoundingClientRect().height > 0,
      };
    })()`;
    const back = await compCdp.eval(backProbe);
    report.back = { backClicked, back };
    log('返回后探针 =', JSON.stringify(back));

    assert('点击返回后 #app-pvp 收起', back.appHidden === true, back);
    assert('返回后桌面 launcher 仍可见', back.launcherVisible === true, back);

    const shotBack = await compCdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(SHOTS.back, Buffer.from(shotBack.data, 'base64'));
    report.shots.back = SHOTS.back;
    assert('返回后截图已生成', fs.existsSync(SHOTS.back) && fs.statSync(SHOTS.back).size > 1000);

    report.stderrTail = stderrBuf.slice(-1500);
  } catch (e) {
    report.errors.push(String(e && e.stack ? e.stack : e));
    log('ERROR:', e && e.message);
    log('stderr tail:', stderrBuf.slice(-1200));
  } finally {
    try { petCdp && petCdp.close(); } catch {}
    try { compCdp && compCdp.close(); } catch {}
    killAll();
    await sleep(1200);
    // 确认进程已退出
    let stillAlive = false;
    try {
      process.kill(child.pid, 0);
      stillAlive = true;
    } catch {
      stillAlive = false;
    }
    report.processCleanedUp = !stillAlive;
    log('进程清理 =', !stillAlive ? '已退出' : '仍在运行(已尝试 taskkill)');
    if (stillAlive) {
      try {
        require('node:child_process').execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore', windowsHide: true });
      } catch {}
    }
  }

  const total = report.assertions.length;
  const passed = report.assertions.filter((a) => a.ok).length;
  report.total = total;
  report.passed = passed;
  report.failed = total - passed;
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2), 'utf8');

  console.log('\n===== 打包产物渲染验收汇总 =====');
  console.log(`总断言: ${total}  通过: ${passed}  失败: ${total - passed}`);
  if (report.errors.length) {
    console.log('错误:');
    report.errors.forEach((e) => console.log('  - ' + e.slice(0, 600)));
  }
  const failed = report.assertions.filter((a) => !a.ok);
  if (failed.length) {
    console.log('失败明细:');
    failed.forEach((f) => console.log(`  - ${f.name} :: ${JSON.stringify(f.detail)}`));
  }
  console.log('报告: ' + REPORT);
  process.exit(report.errors.length || failed.length ? 1 : 0);
}

main();
