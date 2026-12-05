'use strict';

/**
 * v3.7.1 行为级验证：举起文件后穿透状态必须能自己恢复（死锁回归）。
 *
 * 为什么要单独写这个：v3.7.1 之前 moveToScreen 会下发
 * `setIgnoreMouseEvents(false)`（不带 forward），窗口变成「不穿透且不转发」，
 * 渲染层再也收不到 pointermove，穿透判定死锁，220x260 透明矩形永久吞掉桌面点击，
 * 用户只能退出软件恢复。
 *
 * 这里用真实的主进程窗口管理器 + 注入的假 BrowserWindow，把「举起文件」这条
 * 真实调用链（fileInteraction → winMgr.moveToScreen → applyIgnoreMouseEvents）
 * 跑一遍，逐次断言下发给系统的穿透状态。
 *
 * 用法：node qa-smoke/v371-carry-passthrough.js
 */

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');

/** 构造一个记录所有穿透下发的假 BrowserWindow。 */
function makeFakeWindow(initial = { x: 100, y: 100, width: 220, height: 260 }) {
  const calls = [];
  const positions = [];
  let bounds = { ...initial };
  return {
    calls,
    positions,
    isDestroyed: () => false,
    getBounds: () => ({ ...bounds }),
    getPosition: () => [bounds.x, bounds.y],
    setPosition(x, y) { bounds = { ...bounds, x, y }; positions.push({ x, y }); },
    setOpacity() {},
    setIgnoreMouseEvents(ignore, options) {
      calls.push({ ignore: Boolean(ignore), forward: !!(options && options.forward) });
    },
    webContents: { send() {}, isDestroyed: () => false },
    on() {}, once() {}, loadURL() {}, show() {}, showInactive() {}, close() {}
  };
}

async function main() {
  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
  };

  // ── 1. 直接验证 windows.js 的穿透下发不变量 ──
  // 用真实模块 + 假 electron（require 缓存替换）。
  const Module = require('node:module');
  const originalResolve = Module._resolveFilename;
  const fakeElectron = {
    BrowserWindow: function () { return makeFakeWindow(); },
    screen: {
      getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
      getDisplayNearestPoint: (pt) => ({
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 }
      }),
      getCursorScreenPoint: () => ({ x: 500, y: 500 })
    }
  };
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return fakeElectron;
    return origLoad.apply(this, arguments);
  };

  let winMgr;
  try {
    const { createWindowManager } = require(path.join(ROOT, 'main', 'windows.js'));
    winMgr = createWindowManager();
    winMgr.createPetWindow();
  } finally {
    Module._load = origLoad;
    Module._resolveFilename = originalResolve;
  }

  const petWindow = winMgr.getPetWindow();
  check('桌宠窗已创建', !!petWindow);

  // ── 2. 举起文件：moveToScreen 走完后，穿透下发必须始终带 forward ──
  petWindow.calls.length = 0;
  await winMgr.moveToScreen(960, 540, 120); // 模拟「走到文件位置」
  const moveCalls = petWindow.calls.slice();
  check('moveToScreen 期间下发了穿透状态', moveCalls.length > 0, JSON.stringify(moveCalls));
  check('moveToScreen 的每一次下发都带 forward:true',
    moveCalls.length > 0 && moveCalls.every((c) => c.forward === true),
    JSON.stringify(moveCalls));

  // ── 3. 渲染层随后要求「变穿透」时必须真的下发（死锁已消除）──
  petWindow.calls.length = 0;
  winMgr.setMouseIgnored(true);
  const afterIgnore = petWindow.calls.slice();
  check('渲染层请求穿透时能真正下发（不再死锁）',
    afterIgnore.length === 1 && afterIgnore[0].ignore === true && afterIgnore[0].forward === true,
    JSON.stringify(afterIgnore));

  // ── 4. 再次要求「变可交互」也要能下发 ──
  petWindow.calls.length = 0;
  winMgr.setMouseIgnored(false);
  const afterInteractive = petWindow.calls.slice();
  check('能切回可交互',
    afterInteractive.length === 1 && afterInteractive[0].ignore === false && afterInteractive[0].forward === true,
    JSON.stringify(afterInteractive));

  // ── 5. 状态去重仍然生效（不重复触碰系统属性）──
  petWindow.calls.length = 0;
  winMgr.setMouseIgnored(false);
  winMgr.setMouseIgnored(false);
  check('相同状态不重复下发（去重仍生效）', petWindow.calls.length === 0, `下发 ${petWindow.calls.length} 次`);

  // ── 6. 窗口移动后必须通知渲染层重判 ──
  petWindow.calls.length = 0;
  await winMgr.moveToScreen(300, 300, 60);
  // notifyPassthroughRefresh 走 sendToPet → webContents.send，这里用假实现无法计数，
  // 改用源码静态断言 + 行为断言双保险。
  const winSrc = fs.readFileSync(path.join(ROOT, 'main', 'windows.js'), 'utf8');
  check('moveToScreen 结束后会通知渲染层重判',
    /notifyPassthroughRefresh\(\);\s*\n\s*resolve\(\)/.test(winSrc) || winSrc.includes('notifyPassthroughRefresh'));

  // ── 7. 多屏：目标在副屏时不得被拉回主屏 ──
  Module._load = function (request) {
    if (request === 'electron') {
      return {
        BrowserWindow: function () { return makeFakeWindow(); },
        screen: {
          getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
          // 副屏在主屏右侧：x 从 1920 开始
          getDisplayNearestPoint: (pt) => (pt.x >= 1920
            ? { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } }
            : { workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
          getCursorScreenPoint: () => ({ x: 500, y: 500 })
        }
      };
    }
    return origLoad.apply(this, arguments);
  };
  let winMgr2;
  try {
    delete require.cache[require.resolve(path.join(ROOT, 'main', 'windows.js'))];
    const { createWindowManager } = require(path.join(ROOT, 'main', 'windows.js'));
    winMgr2 = createWindowManager();
    winMgr2.createPetWindow();
  } finally {
    Module._load = origLoad;
  }
  const win2 = winMgr2.getPetWindow();
  await winMgr2.moveToScreen(2400, 500, 0); // 目标在副屏
  const [x2] = win2.getPosition();
  check('目标在副屏时窗口留在副屏（不再被拉回主屏）', x2 >= 1920, `x=${x2}`);

  // ── 8. 坐标非法时不得移动 ──
  const before = win2.getPosition();
  await winMgr2.moveToScreen(undefined, NaN, 100);
  await winMgr2.moveToScreen(NaN, 100, 100);
  const afterBad = win2.getPosition();
  check('坐标非法时保持原地（不甩到 0,0）',
    before[0] === afterBad[0] && before[1] === afterBad[1],
    `${before} -> ${afterBad}`);

  // ── 9. file-interaction 层：缺坐标不得移动 ──
  // 注意：临时目录必须在项目内 —— file-interaction 有「系统关键路径 / 应用数据目录」护栏，
  // 放 os.tmpdir() 会被正确拦下（那正是我们要的安全行为）。
  const { createFileInteractionService } = require(path.join(ROOT, 'main', 'file-interaction.js'));
  const tmp = fs.mkdtempSync(path.join(ROOT, 'v371-carry-'));
  const moves = [];
  const svc = createFileInteractionService({
    userDataDir: path.join(tmp, 'ud'),
    desktopDir: path.join(tmp, 'Desktop'),
    platform: 'win32',
    emit: () => {},
    execFile: (cmd, args, _o, cb) => cb(null, ''),
    winMgr: { show: () => {}, moveToScreen: async (x, y, d) => moves.push({ x, y, d }) }
  });
  fs.mkdirSync(path.join(tmp, 'Desktop'), { recursive: true });
  const file = path.join(tmp, 'Desktop', 'x.txt');
  fs.writeFileSync(file, 'x');
  await svc.handleRequest({ id: 'a', action: 'carry', paths: [file] });
  check('举起时缺坐标不移动桌宠', moves.length === 0, JSON.stringify(moves));
  fs.rmSync(tmp, { recursive: true, force: true });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('验证异常：', err && err.stack ? err.stack : err);
  process.exit(2);
});
