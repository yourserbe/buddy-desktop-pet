'use strict';

/**
 * v3.8.0 加速悬浮球单测：清理计划的四重安全边界、命令注入面、失败降级。
 * 所有平台命令均由 run 桩接管，测试绝不碰真实进程。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  createBoostService,
  normalizeName,
  isProtectedName,
  isWindowsPath,
  isInstalledAppPath,
  planCleanup,
  snapshotScript,
  PROTECTED_NAMES,
  MAX_KILLS
} = require('../main/boost');

const PROC = (id, name, extra = {}) => ({
  Id: id,
  ProcessName: name,
  MainWindowHandle: 0,
  Path: `C:\\Apps\\${name}\\${name}.exe`,
  WorkingSet64: 10 * 1048576,
  ...extra
});

test('进程名归一化和保护名单：系统 / 浏览器 / 本项目自身一律拒绝', () => {
  assert.equal(normalizeName('  Chrome.EXE '), 'chrome');
  assert.equal(isProtectedName('svchost.exe'), true);
  assert.equal(isProtectedName('explorer'), true);
  assert.equal(isProtectedName('msedge.exe'), true);
  assert.equal(isProtectedName('WorkBuddy Desktop Pet.exe'), true);
  assert.equal(isProtectedName('workbuddy-app.exe'), true, '宿主应用自身必须保护');
  assert.equal(isProtectedName('WeChatAppEx.exe'), true, '微信后台进程必须保护');
  assert.equal(isProtectedName('Weixin.exe'), true);
  assert.equal(isProtectedName('SomeUnknownHelper.exe'), false);
  assert.ok(PROTECTED_NAMES.size > 30);
});

test('Windows 目录判定：系统文件不会被当作可清理进程', () => {
  assert.equal(isWindowsPath('C:\\Windows\\System32\\cmd.exe'), true);
  assert.equal(isWindowsPath('c:\\windows\\foo.exe'), true);
  assert.equal(isWindowsPath('D:\\Apps\\foo.exe'), false);
  assert.equal(isWindowsPath(''), false);
  assert.equal(isInstalledAppPath('C:\\Program Files\\Foo\\foo.exe'), true);
  assert.equal(isInstalledAppPath('C:\\Users\\huhang\\AppData\\Local\\foo.exe'), true);
  assert.equal(isInstalledAppPath('D:\\Portable\\foo.exe'), false);
  assert.equal(isInstalledAppPath('D:\\Weixin\\4.2\\crashpad_handler.exe'), true, '微信目录必须整体保护');
});

test('已安装软件目录下的后台进程一律跳过（即使名字不在名单里）', () => {
  const plan = planCleanup([
    PROC(31, 'UnknownTool.exe', { Path: 'C:\\Program Files\\Vendor\\UnknownTool.exe' }),
    PROC(32, 'UnknownTool.exe', { Path: 'D:\\Portable\\UnknownTool.exe' })
  ]);
  assert.deepEqual(plan.candidates.map((p) => p.pid), [32]);
  assert.equal(plan.skipped.systemPath, 1);
});

test('planCleanup 四重跳过 + 去重 + 单次上限', () => {
  const list = [
    PROC(100, 'svchost.exe'),                                  // 保护名单
    PROC(101, 'chrome.exe'),                                   // 浏览器
    PROC(102, 'Notepad.exe', { MainWindowHandle: 123 }),       // 有窗口
    PROC(103, 'Empty.exe', { Path: '' }),                      // 无路径
    PROC(104, 'SystemTool.exe', { Path: 'C:\\Windows\\System32\\SystemTool.exe' }),
    PROC(105, 'Helper.exe'),
    PROC(105, 'Helper.exe'),                                   // 重复 pid
    PROC(106, 'BigHelper.exe', { WorkingSet64: 80 * 1048576 })
  ];
  const plan = planCleanup(list, { excludePids: [999] });
  assert.deepEqual(plan.candidates.map((p) => p.pid), [106, 105]);
  assert.equal(plan.skipped.protected, 2);
  assert.equal(plan.skipped.window, 1);
  assert.equal(plan.skipped.noPath, 1);
  assert.equal(plan.skipped.systemPath, 1);
  assert.equal(plan.skipped.invalid, 1);
  assert.equal(plan.candidatesMb, 90);

  const many = Array.from({ length: MAX_KILLS + 12 }, (_, i) => PROC(1000 + i, `Helper${i}.exe`));
  assert.equal(planCleanup(many).candidates.length, MAX_KILLS, '单次清理必须封顶');
});

test('snapshotScript：pid 为整数，无字符串拼接注入面', () => {
  const script = snapshotScript(4242);
  assert.match(script, /Get-Process/);
  assert.match(script, /ConvertTo-Json/);
  assert.match(script, /\$_.Id -ne 4242/);
  assert.match(snapshotScript('not-a-number'), /\$_.Id -ne 0/);
});

test('boost.clean：只读快照 → 只杀计划内进程，逐项回执', async () => {
  const calls = [];
  const snapshot = JSON.stringify([
    PROC(11, 'svchost.exe'),
    PROC(12, 'Helper.exe'),
    PROC(13, 'Viewer.exe', { MainWindowHandle: 99 })
  ]);
  const run = async (command, args) => {
    calls.push([command, args]);
    if (command === 'powershell.exe') return { code: 0, stdout: snapshot, stderr: '' };
    return { code: args[1] === '12' ? 0 : 1, stdout: '', stderr: args[1] === '12' ? '' : 'access denied' };
  };
  const svc = createBoostService({ platform: 'win32', run, selfPid: 7, now: () => 1234 });
  const preview = await svc.preview();
  assert.equal(preview.count, 1);
  assert.equal(preview.candidates[0].pid, 12);
  assert.equal(preview.at, 1234);
  assert.equal(calls.length, 1, 'preview 绝不结束进程');

  const result = await svc.clean();
  assert.equal(result.killed.length, 1);
  assert.equal(result.killed[0].pid, 12);
  assert.equal(result.failed.length, 0);
  assert.equal(result.scanned, 3);
  assert.equal(result.killedMb, 10);
  assert.equal(calls.filter(([cmd]) => cmd === 'taskkill.exe').length, 1, '只调用一次 taskkill.exe');
  assert.deepEqual(calls.find(([cmd]) => cmd === 'taskkill.exe')[1], ['/PID', '12', '/F'], '不得带 /T 递归杀子进程');
});

test('boost.clean：taskkill 失败逐项记录，不中断其余清理', async () => {
  const calls = [];
  const snapshot = JSON.stringify([PROC(21, 'A.exe'), PROC(22, 'B.exe')]);
  const run = async (command, args) => {
    if (command === 'powershell.exe') return { code: 0, stdout: snapshot, stderr: '' };
    calls.push(args[1]);
    return { code: args[1] === '21' ? 0 : 5, stdout: '', stderr: args[1] === '21' ? '' : 'denied' };
  };
  const result = await createBoostService({ platform: 'win32', run }).clean();
  assert.deepEqual(calls, ['21', '22']);
  assert.equal(result.killed.length, 1);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].reason, /denied/);
});

test('boost：非 Windows 平台直接拒绝，且不执行任何命令', async () => {
  let called = false;
  const svc = createBoostService({ platform: 'darwin', run: async () => { called = true; return { code: 0, stdout: '[]' }; } });
  await assert.rejects(() => svc.clean(), (error) => error.code === 'E_UNSUPPORTED');
  assert.equal(called, false);
});

test('boost：快照读取失败抛 E_SNAPSHOT，不允许拿空结果继续清理', async () => {
  const svc = createBoostService({
    platform: 'win32',
    run: async () => ({ code: 1, stdout: '', stderr: 'boom' })
  });
  await assert.rejects(() => svc.clean(), (error) => error.code === 'E_SNAPSHOT');
});

test('静态契约：preload API / 设置开关 / 悬浮球页面 / IPC 白名单齐备', () => {
  const preload = read('preload/preload.js');
  const ipc = read('main/ipc.js');
  const html = read('renderer/companion/companion.html');
  const js = read('renderer/companion/companion.js');
  const ballHtml = read('renderer/boost-ball/boost-ball.html');
  const ballJs = read('renderer/boost-ball/boost-ball.js');

  assert.ok(preload.includes('boostAction: (action, payload)'));
  for (const action of ['state', 'moveBy', 'preview', 'clean', 'disable']) {
    assert.ok(ipc.includes(`action === '${action}'`), `boost:action 缺少动作 ${action}`);
  }
  assert.ok(html.includes('data-set-toggle="boostBallEnabled"'), '设置页缺少加速球开关');
  assert.ok(js.includes('boostBallEnabled: Boolean(general.boostBallEnabled)'));
  assert.ok(ballHtml.includes('id="ball-clean"') && ballHtml.includes('id="ball-close"'));
  assert.ok(ballJs.includes("boostAction('clean')") && ballJs.includes("boostAction('disable')"));
  assert.ok(!/ipcRenderer/.test(ballJs), '悬浮球渲染层不得直连 IPC');
});
