'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createShellBridge, FILE_CLSID, DESKTOP_CLSID } = require('../main/shell-bridge');

function mockExec(calls) {
  return (file, args, options, callback) => {
    // shell-bridge 对 reg.exe 统一前置 /reg:64，测试里去掉前缀直接看 reg 动作。
    calls.push({ file, args: file === 'reg.exe' ? args.slice(1) : args });
    callback(null, '', '');
  };
}

function bridgeWith(calls) {
  return createShellBridge({ execFile: mockExec(calls), platform: 'win32', logger: { warn() {} } });
}

const baseOptions = {
  exePath: 'C:\\Apps\\Buddy.exe',
  userDataDir: 'C:\\Users\\huhang\\AppData\\Roaming\\Buddy',
  petName: 'Buddy'
};

test('Shell 右键注册：关闭开关时撤销全部菜单点，不留下可点击的残留命令', async () => {
  const calls = [];
  const result = await bridgeWith(calls).register({ ...baseOptions, enabled: false });
  assert.equal(result.mode, 'disabled');
  assert.equal(result.enabled, false);
  const deleted = calls.filter((item) => item.args[0] === 'delete').map((item) => item.args[1]);
  assert.ok(deleted.includes('HKCU\\Software\\Classes\\AllFilesystemObjects\\shell\\BuddyCarry'));
  assert.ok(deleted.includes('HKCU\\Software\\Classes\\DesktopBackground\\shell\\BuddyPlace'));
  assert.ok(deleted.includes('HKCU\\Software\\Classes\\AllFilesystemObjects\\shellex\\ContextMenuHandlers\\BuddyFileInteraction'));
  assert.ok(!calls.some((item) => item.args[0] === 'add' && String(item.args[1]).includes('\\shell\\Buddy')));
});

test('Shell 右键注册：无 DLL 时写静态动词，桌面与资源管理器背景均覆盖，并置顶', async () => {
  const calls = [];
  const result = await bridgeWith(calls).register({ ...baseOptions, dllPath: 'C:\\Apps\\BuddyShellExtension.dll', dllExists: false });
  assert.equal(result.mode, 'static');
  const adds = calls.filter((item) => item.args[0] === 'add');
  const has = (key, name) => adds.some((item) => item.args[1] === key && item.args[3] === name);
  const valueOf = (item) => item.args[item.args[2] === '/ve' ? 6 : 7];
  const carryKey = 'HKCU\\Software\\Classes\\AllFilesystemObjects\\shell\\BuddyCarry';
  const chompKey = 'HKCU\\Software\\Classes\\AllFilesystemObjects\\shell\\BuddyChomp';
  const desktopKey = 'HKCU\\Software\\Classes\\DesktopBackground\\shell\\BuddyPlace';
  const explorerKey = 'HKCU\\Software\\Classes\\Directory\\Background\\shell\\BuddyPlace';
  for (const key of [carryKey, chompKey, desktopKey, explorerKey]) {
    assert.ok(has(key, 'Position'), `${key} 应声明 Position`);
    assert.ok(adds.some((item) => item.args[1] === key && item.args[3] === 'MultiSelectModel' && valueOf(item) === 'Single'));
    assert.ok(adds.some((item) => item.args[1] === `${key}\\command` && valueOf(item).includes('--shell-action')));
  }
  assert.ok(has(desktopKey, 'Icon'));
  assert.ok(!calls.some((item) => item.file === 'regsvr32.exe'), '无 DLL 时不应调用刷新入口');
});

test('Shell 右键注册：Windows 11 经典菜单模式写入开关并强制使用静态动词', async () => {
  const calls = [];
  const result = await bridgeWith(calls).register({
    ...baseOptions,
    dllPath: 'C:\\Apps\\BuddyShellExtension.dll',
    dllExists: true,
    classicMenu: true
  });
  assert.equal(result.mode, 'static-classic');
  const adds = calls.filter((item) => item.args[0] === 'add');
  const valueOf = (item) => item.args[item.args[2] === '/ve' ? 6 : 7];
  const classicKey = 'HKCU\\Software\\Classes\\CLSID\\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}\\InprocServer32';
  assert.ok(adds.some((item) => item.args[1] === classicKey && valueOf(item) === ''));
  assert.ok(adds.some((item) => item.args[1] === 'HKCU\\Software\\Classes\\AllFilesystemObjects\\shell\\BuddyCarry'));
  assert.ok(adds.some((item) => item.args[1] === 'HKCU\\Software\\Classes\\AllFilesystemObjects\\shell\\BuddyChomp\\command' && valueOf(item).includes('--shell-action chomp')));
  assert.ok(!adds.some((item) => String(item.args[1]).includes('shellex\\ContextMenuHandlers\\Buddy')));
  const refresh = calls.find((item) => item.file === 'regsvr32.exe');
  assert.ok(refresh, '注册后必须通知 Explorer 刷新右键菜单缓存');
  assert.deepEqual(refresh.args, ['/s', '/n', '/i', 'C:\\Apps\\BuddyShellExtension.dll']);
});

test('Shell 右键注册：关闭经典菜单时撤销 Windows 11 开关', async () => {
  const calls = [];
  await bridgeWith(calls).register({ ...baseOptions, classicMenu: false });
  const deleted = calls.filter((item) => item.args[0] === 'delete').map((item) => item.args[1]);
  assert.ok(deleted.includes('HKCU\\Software\\Classes\\CLSID\\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}\\InprocServer32'));
});

test('Shell 右键注册：reg.exe 被拦截时回退用 PowerShell 写入同一注册表', async () => {
  const calls = [];
  const bridge = createShellBridge({
    platform: 'win32',
    logger: { warn() {} },
    execFile: (file, args, options, callback) => {
      calls.push({ file, args });
      if (file === 'reg.exe') callback(new Error('blocked'));
      else callback(null, '', '');
    }
  });
  const result = await bridge.register({ ...baseOptions, dllExists: false, classicMenu: true });
  assert.equal(result.ok, true);
  assert.ok(calls.some((item) => item.file === 'powershell.exe'));
  assert.ok(calls.some((item) => item.file === 'powershell.exe' && item.args.some((part) => String(part).includes('BuddyCarry'))));
});

test('Shell 右键注册：DLL 存在时改为 COM 菜单，静态动词与 DLL 不同时出现', async () => {
  const calls = [];
  const result = await bridgeWith(calls).register({
    ...baseOptions,
    dllPath: 'C:\\Apps\\BuddyShellExtension.dll',
    dllExists: true
  });
  assert.equal(result.mode, 'native');
  const adds = calls.filter((item) => item.args[0] === 'add');
  const valueOf = (item) => item.args[item.args[2] === '/ve' ? 6 : 7];
  assert.ok(adds.some((item) => item.args[1] === 'HKCU\\Software\\Classes\\AllFilesystemObjects\\shellex\\ContextMenuHandlers\\BuddyFileInteraction' && valueOf(item) === FILE_CLSID));
  assert.ok(adds.some((item) => item.args[1] === 'HKCU\\Software\\Classes\\DesktopBackground\\shellex\\ContextMenuHandlers\\BuddyDesktopInteraction' && valueOf(item) === DESKTOP_CLSID));
  assert.ok(!adds.some((item) => item.args[1].includes('\\shell\\Buddy')));
});
