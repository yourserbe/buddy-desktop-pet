'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { PHONE_HOTKEY, shortcutPlan, registerShortcuts } = require('../main/shortcuts');
const { normalizeHotkey, DEFAULT_TOGGLE_HOTKEY } = require('../main/hotkeys');

test('Alt+C 固定保留：显隐快捷键计划始终包含手机入口且不重复', () => {
  assert.equal(PHONE_HOTKEY, 'Alt+C');
  assert.deepEqual(shortcutPlan('Alt+B'), [
    { id: 'toggle', accelerator: 'Alt+B' },
    { id: 'phone', accelerator: 'Alt+C' }
  ]);
  assert.deepEqual(shortcutPlan('Alt+C'), [{ id: 'toggle', accelerator: 'Alt+C' }],
    '防御性分支：即使调用方绕过归一化，也不重复注册同一按键');
});

test('normalizeHotkey 拒绝把 Alt+C 设为显隐键并回落默认值', () => {
  assert.equal(normalizeHotkey('Alt+C'), DEFAULT_TOGGLE_HOTKEY);
  assert.equal(normalizeHotkey('alt+c'), DEFAULT_TOGGLE_HOTKEY);
  assert.equal(normalizeHotkey('Ctrl+Alt+C'), 'Ctrl+Alt+C', '仅保留精确的 Alt+C，不误伤扩展组合');
});

test('双快捷键逐项注册：单项失败不阻断另一项，回调绑定正确', () => {
  const calls = [];
  const registrations = new Map();
  const result = registerShortcuts({
    unregisterAll: () => calls.push('unregisterAll'),
    register: (accelerator, callback) => {
      calls.push(accelerator);
      registrations.set(accelerator, callback);
      return accelerator !== 'Alt+B';
    }
  }, {
    toggleHotkey: 'Alt+B',
    onToggle: () => calls.push('toggle'),
    onOpenPhone: () => calls.push('phone')
  });
  assert.deepEqual(result, {
    toggle: false,
    phone: true,
    plan: [
      { id: 'toggle', accelerator: 'Alt+B', registered: false },
      { id: 'phone', accelerator: 'Alt+C', registered: true }
    ]
  });
  registrations.get('Alt+C')();
  assert.deepEqual(calls, ['unregisterAll', 'Alt+B', 'Alt+C', 'phone']);
});

test('注册抛错被隔离，仍返回完整可诊断状态', () => {
  const result = registerShortcuts({
    unregisterAll: () => { throw new Error('stub'); },
    register: (accelerator) => {
      if (accelerator === 'Alt+B') throw new Error('occupied');
      return true;
    }
  }, { toggleHotkey: 'Alt+B', onToggle: () => {}, onOpenPhone: () => {} });
  assert.equal(result.toggle, false);
  assert.equal(result.phone, true);
  assert.equal(result.plan.length, 2);
});

test('UI 与主进程静态契约：Alt+C 提示、保留规则和手机切页均已接线', () => {
  const root = path.resolve(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  assert.match(read('renderer/pet/pet.html'), /aria-keyshortcuts="Alt\+C"/);
  assert.match(read('renderer/companion/companion.html'), /固定快捷键：随时打开手机/);
  assert.match(read('main/index.js'), /COMPANION_NAVIGATE, \{ tab: 'phone' \}/);
  assert.match(read('main/tray.js'), /phoneHotkey/);
});

test('桌宠快捷入口可隐藏：设置持久化、控制台开关与桌宠同步均已接线', () => {
  const root = path.resolve(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const { createDefaultSettings } = require('../main/constants');
  assert.equal(createDefaultSettings().general.hideQuickBar, false);
  assert.match(read('main/store.js'), /hideQuickBar/);
  assert.match(read('main/ipc.js'), /hideQuickBar: next\.general\.hideQuickBar/);
  // v3.6.2：快捷栏在「背包 / 手机」之间新增了「自由 / 停留」模式开关，
  // 控制台开关文案同步更新（断言强度不变：仍逐字校验按钮名称）。
  assert.match(read('renderer/companion/companion.html'), /隐藏底部「背包 \/ 自由·停留 \/ 手机」三个按钮/);
  assert.doesNotMatch(read('renderer/companion/companion.html'), /隐藏底部「物品栏 \/ 赠送 \/ 手机」三个按钮/,
    '旧的三按钮文案不得残留');
  assert.doesNotMatch(read('renderer/companion/companion.html'), /隐藏底部「背包 \/ 手机」两个按钮/,
    'v3.6.2 之前的双按钮文案不得残留');
  assert.match(read('renderer/pet/pet.js'), /applyQuickBarVisibility/);
  assert.match(read('renderer/pet/pet.css'), /\.quick-bar\.is-hidden-by-setting/);
});

test('v3.6.2：自由 / 停留 模式开关在快捷栏正中，持久化与行走引擎均已接线', () => {
  const root = path.resolve(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const pet = read('renderer/pet/pet.html');
  const bagAt = pet.indexOf('data-companion="bag"');
  const modeAt = pet.indexOf('id="pet-mode-toggle"');
  const phoneAt = pet.indexOf('data-companion="phone"');
  assert.ok(bagAt > 0 && modeAt > bagAt && phoneAt > modeAt, '模式开关必须位于背包与手机之间（快捷栏正中）');
  // 模式按钮不得使用 quick-btn 类：那是陪伴中心入口专用类。
  assert.ok(!/class="quick-btn"[^>]*id="pet-mode-toggle"/.test(pet), '模式开关不得占用 quick-btn 类');
  const js = read('renderer/pet/pet.js');
  assert.match(js, /function applyPetMode/);
  assert.match(js, /function roamStep/);
  assert.match(js, /settingsSet\(\{ general: \{ petMode: next \} \}\)/);
  const { createDefaultSettings } = require('../main/constants');
  assert.equal(createDefaultSettings().general.petMode, 'stay', '默认必须是停留');
  assert.match(read('main/store.js'), /petMode === 'free' \? 'free'/);
  assert.match(read('main/ipc.js'), /活动模式不合法/);
});

test('v3.6.3：自由活动必须流畅 —— rAF 驱动、IPC 门闩、穿透低频复查、行走期关投影', () => {
  const root = path.resolve(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const js = read('renderer/pet/pet.js');
  // 1) 必须用 rAF 驱动，而不是 setInterval 固定节拍（固定节拍在 60Hz 屏上必然一卡一卡）。
  assert.match(js, /roamFrame = requestAnimationFrame\(roamLoop\)/, '行走主循环必须走 rAF');
  // 2) 位移按真实帧间隔归一化：速度与帧率无关。
  assert.match(js, /ROAM_SPEED_PX_PER_SEC \* dt/, '位移必须按帧间隔换算');
  // 3) 上一帧 moveBy 未返回时不得再发 —— IPC 堆积正是卡顿与「突然跳一段」的来源。
  assert.match(js, /if \(roamPending\) return;/, '必须有 in-flight 门闩');
  // 4) v3.8.5：行走途中完全不复查穿透。旧的「500ms 一次」仍会用已失效的窗口内坐标
  //    做 elementFromPoint，偶发翻转就会调用 setIgnoreMouseEvents（系统级属性变更），
  //    这正是「莫名其妙卡一下、桌面全部刷新」的来源。现在只在停步歇脚时复查一次。
  assert.doesNotMatch(js, /roamPassCheckAt/, '不得再保留行走期间的穿透复查计时器');
  const roamBody = js.match(/function roamStep\(now\) \{([\s\S]*?)\n\}/);
  assert.ok(roamBody, '必须能定位 roamStep 函数体');
  assert.equal((roamBody[1].match(/scheduleMousePassThrough\(\)/g) || []).length, 1,
    '每次 roamStep 只允许一条穿透复查路径，且必须位于停步分支');
  // 5) 行走期间关掉立绘投影（filter 每帧重新栅格化）。
  assert.match(read('renderer/pet/pet.css'), /body\.is-roaming \.buddy-img[\s\S]{0,80}filter: none/);
  // 6) 主进程 moveBy：取整后位置没变就不下发 setPosition。
  assert.match(read('main/windows.js'), /if \(nextX === x && nextY === y\) return;/,
    '位置未变时不得下发 setPosition');
});

test('桌宠快捷栏融合为两个入口：仅「背包 / 手机」，且 gift 旧入口仍兼容', () => {
  const root = path.resolve(__dirname, '..');
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
  const pet = read('renderer/pet/pet.html');
  // 快捷栏必须正好两个按钮。
  const quickButtons = (pet.match(/class="quick-btn"/g) || []).length;
  assert.equal(quickButtons, 2, `桌宠快捷栏应只剩 2 个按钮（实际 ${quickButtons}）`);
  // 必须保留 bag 与 phone；gift 按钮已合并掉。
  assert.ok(pet.includes('data-companion="bag"'), '必须保留背包入口');
  assert.ok(pet.includes('data-companion="phone"'), '必须保留手机入口');
  assert.ok(!pet.includes('data-companion="gift"'), '赠送按钮应已并入背包');
  assert.ok(pet.includes('背包') && pet.includes('手机'), '按钮文案应为「背包 / 手机」');
  // 兼容性：'gift' 仍必须被主进程白名单与陪伴窗旧页签接受，绝不失效。
  const { COMPANION_TABS } = require('../main/constants');
  assert.ok(COMPANION_TABS.includes('gift'), "COMPANION_TABS 必须继续接受 'gift'");
  assert.match(read('renderer/companion/companion.js'), /const LEGACY_TABS = Object\.freeze\(\['gift'\]\)/);
});
