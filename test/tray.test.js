'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildTrayMenu } = require('../main/tray');

test('托盘菜单：按陪伴、效率、状态、退出分区，图标与 Alt+C 清晰可见', () => {
  const menu = buildTrayMenu({ hotkey: 'Alt+B', phoneHotkey: 'Alt+C', visible: true });
  const byLabel = (text) => menu.find((item) => String(item.label || '').includes(text));
  assert.match(byLabel('陪伴中心').label, /BUDDY/);
  assert.match(byLabel('隐藏 Buddy').label, /◉/);
  assert.equal(byLabel('隐藏 Buddy').accelerator, 'Alt+B');
  assert.match(byLabel('打开 / 聚焦手机').label, /▣/);
  assert.equal(byLabel('打开 / 聚焦手机').accelerator, 'Alt+C');
  assert.equal(menu.filter((item) => item.type === 'separator').length, 3);
  assert.ok(menu.findIndex((item) => item.label === '×  退出 WorkBuddy') > menu.findIndex((item) => item.label && item.label.includes('控制台')));
});

test('托盘菜单：隐藏态显示恢复入口，动作路由到对应能力', () => {
  const calls = [];
  const menu = buildTrayMenu({
    visible: false,
    onToggle: () => calls.push('toggle'),
    onOpenPhone: () => calls.push('phone'),
    onOpenApp: (app) => calls.push(app),
    openDungeon: () => calls.push('dungeon'),
    openConsole: () => calls.push('console'),
    quit: () => calls.push('quit')
  });
  const toggle = menu.find((item) => String(item.label || '').includes('从托盘显示 Buddy'));
  assert.equal(toggle.accelerator, 'Alt+B');
  toggle.click();
  menu.find((item) => String(item.label || '').includes('打开 / 聚焦手机')).click();
  menu.find((item) => item.label === '◇  聊天').click();
  menu.find((item) => String(item.label || '').includes('地牢探险')).click();
  menu.find((item) => String(item.label || '').includes('控制台')).click();
  menu.find((item) => String(item.label || '').includes('退出 WorkBuddy')).click();
  assert.deepEqual(calls, ['toggle', 'phone', 'chat', 'dungeon', 'console', 'quit']);
});

// v3.6.9：托盘入口一律落手机内应用，不得再开旧独立面板窗。
test('v3.6.9 托盘：聊天 / 待办 / 设置跳手机内应用，不再调用 openPanel 旧面板', () => {
  const calls = [];
  const menu = buildTrayMenu({
    onOpenApp: (app) => calls.push(app),
    onOpenPhone: () => calls.push('phone')
  });
  menu.find((item) => item.label === '◇  聊天').click();
  menu.find((item) => item.label === '✓  待办事项').click();
  menu.find((item) => item.label === '⚙  设置').click();
  assert.deepEqual(calls, ['chat', 'todo', 'settings'], '三项必须走手机内应用导航');

  const src = fs.readFileSync(path.resolve(__dirname, '..', 'main', 'tray.js'), 'utf8');
  assert.ok(!/openPanel: \(panel\) => safe/.test(src), '不得再把托盘入口接到 winMgr.openPanel 旧面板');
  assert.match(src, /const openPhoneApp = \(appId\) =>/, '必须实现手机内应用导航');
  assert.match(src, /IPC\.COMPANION_NAVIGATE, \{ tab: 'phone', app: appId \}/, '必须推送手机内应用 id');
  assert.match(src, /openConsole: \(\) => openPhoneApp\('buddy'\)/, '控制台也必须落手机内 buddy 应用');
});

test('托盘菜单：两个快捷键分别显示占用降级，不移除可点击入口', () => {
  const menu = buildTrayMenu({ registered: false, phoneRegistered: false });
  const phone = menu.find((item) => String(item.label || '').includes('打开 / 聚焦手机'));
  assert.equal(phone.accelerator, undefined);
  assert.equal(typeof phone.click, 'function');
  assert.match(phone.toolTip, /被占用/);
  const toggle = menu.find((item) => String(item.label || '').includes('隐藏 Buddy'));
  assert.equal(toggle.accelerator, undefined);
  assert.equal(typeof toggle.click, 'function');
  assert.match(menu.find((item) => String(item.label || '').includes('显隐快捷键不可用')).label, /被占用/);
  assert.match(menu.find((item) => String(item.label || '').includes('手机快捷键不可用')).label, /被占用/);
});

test('托盘菜单：文件互动入口随举起状态切换，放下与说明均可直达', () => {
  const idle = buildTrayMenu({});
  const idleEntry = idle.find((item) => String(item.label || '').includes('文件互动：当前未举起'));
  assert.equal(idleEntry.enabled, false);

  const calls = [];
  const menu = buildTrayMenu({
    carry: { name: '作业.txt' },
    onPlace: () => calls.push('place'),
    onFileHelp: () => calls.push('help')
  });
  const place = menu.find((item) => String(item.label || '').includes('放下「作业.txt」'));
  assert.equal(place.enabled, true);
  place.click();
  menu.find((item) => String(item.label || '').includes('桌面文件互动说明')).click();
  assert.deepEqual(calls, ['place', 'help']);
  assert.equal(menu.filter((item) => item.type === 'separator').length, 3);
});

test('角色档案与控制台静态契约：全身contain、底部对齐、隐藏状态和固定快捷键提示齐全', () => {
  const root = path.resolve(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const css = read('renderer/companion/companion.css');
  assert.match(css, /\.app-role \.role-holo \{[^}]*height: 224px/s);
  assert.match(css, /\.app-role \.role-holo img \{[^}]*align-self: end/s);
  assert.match(css, /\.app-role \.role-holo img \{[^}]*min-height: 0/s);
  assert.match(css, /\.app-role \.role-holo img \{[^}]*object-fit: contain/s);
  assert.match(read('renderer/companion/companion.js'), /Buddy 已安全收进托盘/);
  assert.match(read('renderer/companion/companion.html'), /不会退出软件，也不会中断音乐、下载或提醒/);
  assert.match(read('renderer/companion/companion.html'), /经典右键菜单/);
  assert.match(read('renderer/companion/companion.html'), /右键菜单管理/);
  assert.match(read('renderer/companion/companion.html'), /大嘴巴吞吐/);
  assert.match(read('renderer/pet/pet.html'), /id="chomp-fx"/);
  assert.match(read('renderer/pet/pet.css'), /@keyframes chomp-open/);
  assert.match(read('renderer/companion/companion.html'), /Shift\+F10/);
});
