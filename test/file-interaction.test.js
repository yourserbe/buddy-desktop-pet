'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFileInteractionService } = require('../main/file-interaction');
const { createShellBridge } = require('../main/shell-bridge');
const { createStore } = require('../main/store');

const ROOT = path.resolve(__dirname, '..');

function setup() {
  const root = fs.mkdtempSync(path.join(ROOT, 'test-file-interaction-'));
  const userDataDir = path.join(root, 'user-data');
  const desktopDir = path.join(root, 'Desktop');
  const sourceDir = path.join(root, 'Downloads');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(desktopDir, { recursive: true });
  fs.mkdirSync(sourceDir, { recursive: true });
  const events = [];
  const attrib = [];
  const moves = [];
  const svc = createFileInteractionService({
    userDataDir,
    desktopDir,
    platform: 'win32',
    emit: (channel, payload) => events.push({ channel, payload }),
    execFile: (command, args, _options, callback) => {
      attrib.push({ command, args });
      callback(null, command === 'attrib' && args.length === 1 ? 'A    C:\\qa\\file.txt' : '');
    },
    winMgr: {
      show: () => {},
      moveToScreen: async (x, y, duration) => { moves.push({ x, y, duration }); }
    }
  });
  return { root, userDataDir, desktopDir, sourceDir, events, attrib, moves, svc };
}

test('文件互动：拒绝盘符根、系统目录与相对路径', async () => {
  const { svc, root } = setup();
  try {
    await assert.rejects(() => svc.handleRequest({ id: 'x', action: 'carry', paths: ['C:\\'] }), /系统关键路径/);
    await assert.rejects(() => svc.handleRequest({ id: 'x', action: 'carry', paths: ['C:\\Windows\\System32\\x.dll'] }), /系统关键路径/);
    await assert.rejects(() => svc.handleRequest({ id: 'x', action: 'carry', paths: ['relative.txt'] }), /绝对文件路径/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('文件互动：举起只隐藏并记录，放下先备份再移动到桌面', async () => {
  const { svc, root, sourceDir, desktopDir, events, moves } = setup();
  const source = path.join(sourceDir, '季度报告.txt');
  fs.writeFileSync(source, 'hello', 'utf8');
  try {
    await svc.handleRequest({ id: 'carry-1', action: 'carry', paths: [source], x: 300, y: 400 });
    assert.equal(moves.length, 1);
    assert.equal(events.at(-1).payload.type, 'carryLift');
    assert.equal(fs.existsSync(source), true, '举起阶段不删除源文件');
    // v3.4.4：状态不依赖动画回执，carryLift 发出时已落盘并可放下。
    assert.equal(svc.getState().carry.name, '季度报告.txt', '举起后立即进入可放下状态');
    assert.equal(fs.existsSync(path.join(root, 'user-data', 'file-interaction', 'carry-name.txt')), true);

    await svc.rendererAction({ id: 'carry-1', action: 'carryLifted' });
    assert.equal(svc.getState().carry.name, '季度报告.txt');

    await svc.handleRequest({ id: 'place-1', action: 'place', paths: [], x: 500, y: 600 });
    assert.equal(events.at(-1).payload.type, 'placeDrop');
    const placed = await svc.rendererAction({ id: 'carry-1', action: 'placeDropped' });
    assert.equal(placed.ok, true);
    assert.equal(fs.existsSync(source), false, '移动到桌面后源路径不再保留');
    assert.equal(fs.readFileSync(placed.destination, 'utf8'), 'hello');
    assert.equal(path.dirname(placed.destination), desktopDir);
    assert.equal(svc.getState().carry, null);
    const backup = path.join(root, 'user-data', 'file-interaction', 'backups', 'carry-1', '季度报告.txt');
    assert.equal(fs.readFileSync(backup, 'utf8'), 'hello', '移动前必须保留备份');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('文件互动：摧毁必须输入准确短语，动画完成后才删除', async () => {
  const { svc, root, sourceDir, events } = setup();
  const source = path.join(sourceDir, '销毁测试.tmp');
  fs.writeFileSync(source, 'temporary', 'utf8');
  try {
    await svc.handleRequest({ id: 'destroy-1', action: 'destroy', paths: [source], x: 200, y: 300 });
    assert.equal(events.at(-1).payload.type, 'destroyConfirm');
    await assert.rejects(() => svc.rendererAction({ id: 'destroy-1', action: 'destroyConfirmed', phrase: '删除' }), /永久删除/);
    assert.equal(fs.existsSync(source), true, '错误短语不得删除文件');

    await svc.rendererAction({ id: 'destroy-1', action: 'destroyConfirmed', phrase: '永久删除' });
    assert.equal(events.at(-1).payload.type, 'destroyImpact');
    assert.equal(fs.existsSync(source), true, '动画结束前不得删除');
    const result = await svc.rendererAction({ id: 'destroy-1', action: 'destroyImpactDone' });
    assert.equal(result.ok, true);
    assert.equal(fs.existsSync(source), false);
    assert.equal(events.at(-1).payload.type, 'destroyDone');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('文件互动：大嘴巴吞吐先隐藏并持久化，动画结束后原样恢复', async () => {
  const { svc, root, sourceDir, events, attrib } = setup();
  const source = path.join(sourceDir, '吐出来.txt');
  fs.writeFileSync(source, 'contents', 'utf8');
  try {
    const started = await svc.handleRequest({ id: 'chomp-1', action: 'chomp', paths: [source], x: 120, y: 240 });
    assert.equal(started.ok, true);
    assert.equal(events.at(-1).payload.type, 'chompStart');
    assert.ok(attrib.some((item) => item.args[0] === '+H'), '吞入时隐藏文件');
    assert.equal(fs.existsSync(path.join(root, 'user-data', 'file-interaction', 'chomp.json')), true);

    const done = await svc.rendererAction({ id: 'chomp-1', action: 'chompDone' });
    assert.equal(done.ok, true);
    assert.equal(events.at(-1).payload.type, 'chompDone');
    assert.ok(attrib.some((item) => item.args[0] === '-H'), '吐出时恢复显示');
    assert.equal(fs.existsSync(source), true);
    assert.equal(fs.readFileSync(source, 'utf8'), 'contents', '文件内容不得改变');
    assert.equal(svc.getState().pendingChomp, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('设置：桌面文件互动默认开启，可关闭并跨读取持久化', () => {
  const root = fs.mkdtempSync(path.join(ROOT, 'test-file-setting-'));
  try {
    const store = createStore(root);
    assert.equal(store.getSettings().general.fileInteractionEnabled, true);
    assert.equal(store.getSettings().general.classicMenuEnabled, true);
    store.setSettings({ general: { fileInteractionEnabled: false, classicMenuEnabled: false } });
    assert.equal(store.getSettings().general.fileInteractionEnabled, false);
    assert.equal(store.getSettings().general.classicMenuEnabled, false);
    assert.equal(createStore(root).getSettings().general.fileInteractionEnabled, false);
    assert.equal(createStore(root).getSettings().general.classicMenuEnabled, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('关于页：展示制作者微信与 QQ 邮箱反馈联系方式', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer/companion/companion.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'renderer/companion/companion.js'), 'utf8');
  assert.match(html, /反馈 联系 微信 邮箱/);
  assert.match(js, /反馈与联系/);
  assert.match(js, /mqsy1228/);
  assert.match(js, /304739448@qq\.com/);
});

test('Shell 桥接：无 DLL 时注册静态命令，所有注册仅限 HKCU', async () => {
  const calls = [];
  const bridge = createShellBridge({
    platform: 'win32',
    execFile: (command, args, _options, callback) => { calls.push({ command, args }); callback(null); }
  });
  const result = await bridge.register({
    exePath: 'C:\\Program Files\\Buddy\\Buddy.exe',
    userDataDir: 'C:\\Users\\qa\\BuddyData',
    petName: '暴富喵',
    dllPath: '',
    dllExists: false,
    enabled: true
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'static');
  assert.ok(calls.every((call) => call.command === 'reg.exe' && call.args[0] === '/reg:64'));
  const text = JSON.stringify(calls);
  assert.match(text, /BuddyCarry/);
  assert.match(text, /BuddyDestroy/);
  assert.match(text, /DesktopBackground/);
  assert.match(text, /--shell-action carry/);
  assert.match(text, /--shell-action destroy/);
  assert.match(text, /--shell-action place/);
  assert.match(text, /暴富喵/);
});

test('渲染层：举起文件图标可点击放下，举起动画回执不得留下忙状态', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'pet', 'pet.js'), 'utf8');
  assert.ok(!src.includes("if (!carriedFile || activeFileTask) return;"), '点击放下不得被举起动画 id 阻塞');
  const click = src.match(/carriedButton\?\.addEventListener\('click'[\s\S]*?\n\}\);/);
  assert.ok(click, '必须存在举起文件按钮点击监听');
  assert.match(click[0], /action: 'place'/);
  const carryDone = src.match(/if \(type === 'carryDone'\) \{[\s\S]*?\n  \}/);
  assert.ok(carryDone, '必须处理 carryDone');
  assert.match(carryDone[0], /activeFileTask = null/);
});

/**
 * v3.7.1 回归：坐标缺失时桌宠必须保持原地，绝不能被甩到屏幕左上角。
 *
 * 旧实现 `movePet` 用 `Number(x) || 0`，undefined / NaN 会被当成 0，
 * 于是「右键举起」时若 Shell 扩展没带坐标，Buddy 会瞬移到 (0, 0)——用户看到的「乱定位」。
 * 同时 0 是合法坐标（屏幕左上角），不能与「缺失」混为一谈。
 */
test('举起/放下：坐标缺失时保持原地，坐标为 0 时必须如实传给窗口管理器', async () => {
  const { svc, root, moves, desktopDir } = setup();
  try {
    // 每次举起都用新文件：carry 状态是单例，重复举同一个会 E_BUSY。
    // 完整走完 举起 → carryLifted → place → placeDropped 才真正释放。
    const fileFor = (name) => {
      const file = path.join(desktopDir, name);
      fs.writeFileSync(file, 'x');
      return file;
    };
    const release = async (id) => {
      await svc.rendererAction({ id, action: 'carryLifted' });
      // place 不传坐标：既验证「放下时缺坐标也保持原地」，也避免污染下面的移动断言。
      await svc.handleRequest({ id: `${id}-p`, action: 'place', paths: [] });
      await svc.rendererAction({ id, action: 'placeDropped' });
    };

    // 1) 坐标完全缺失 → 不得产生任何移动
    await svc.handleRequest({ id: 'c1', action: 'carry', paths: [fileFor('a.txt')] });
    assert.deepEqual(moves, [], '坐标缺失时绝不能移动窗口（旧版会甩到 (0,0)）');
    await release('c1');

    // 2) 坐标为 NaN → 同样不得移动
    await svc.handleRequest({ id: 'c2', action: 'carry', paths: [fileFor('b.txt')], x: NaN, y: NaN });
    assert.deepEqual(moves, [], 'NaN 坐标不得移动窗口');
    await release('c2');

    // 3) 坐标为 0 → 必须如实传 0，不能被当成缺失
    moves.length = 0;
    await svc.handleRequest({ id: 'c3', action: 'carry', paths: [fileFor('c.txt')], x: 0, y: 0 });
    assert.equal(moves.length, 1, '合法坐标必须产生一次移动');
    assert.equal(moves[0].x, 0, 'x=0 必须如实传递，不能回退成其它值');
    assert.equal(moves[0].y, 0, 'y=0 必须如实传递');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
