'use strict';

/**
 * Windows 桌面右键桥接。
 *
 * 优先注册每用户 Shell COM 扩展（BuddyShellExtension.dll）；在 Windows 11 上
 * 可同时打开“经典右键菜单”，让静态动词直接出现在第一层。DLL 不可用时回退为
 * 每用户静态菜单命令。所有注册均限 HKCU，不写系统目录。
 */

const path = require('node:path');
const { execFile } = require('node:child_process');

const FILE_CLSID = '{6F3A9D4C-2B7E-4F1A-9C6D-5A8B7C9D0E1F}';
const DESKTOP_CLSID = '{7A4B0E5D-3C8F-4A2B-9D7E-6B9C8D0E1F2A}';
const SETTINGS_KEY = 'HKCU\\Software\\WorkBuddyDesktopPet\\ShellBridge';
const CLASSES = 'HKCU\\Software\\Classes';
// Windows 11 22H2+ 经典右键菜单开关；默认值为空字符串即启用经典菜单。
const CLASSIC_MENU_KEY = 'HKCU\\Software\\Classes\\CLSID\\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}\\InprocServer32';

function psQuote(value) {
  return `'${String(value == null ? '' : value).replace(/'/g, "''")}'`;
}

function toPsPath(key) {
  return String(key).replace(/^HKCU\\/, 'HKCU:\\').replace(/^HKLM\\/, 'HKLM:\\');
}

/** reg.exe 被安全软件拦截时，改用 PowerShell Registry Provider 完成同一写入。 */
function toPowerShellScript(args) {
  const key = toPsPath(args[1] || '');
  if (args[0] === 'delete') {
    return `$p=${psQuote(key)}; Remove-Item -Path $p -Recurse -Force -ErrorAction SilentlyContinue; exit 0`;
  }
  const nameIndex = args.indexOf('/v');
  const name = nameIndex >= 0 ? String(args[nameIndex + 1] || '') : '';
  const valueIndex = args.indexOf('/d');
  const data = valueIndex >= 0 ? String(args[valueIndex + 1] || '') : '';
  // 注意：对已存在的注册表键用 New-Item -Force 会清空其已有值，必须先判断。
  const header = `$p=${psQuote(key)}; if (-not (Test-Path $p)) { New-Item -Path $p -Force | Out-Null };`;
  if (!name) {
    return `${header} Set-ItemProperty -Path $p -Name '(default)' -Value ${psQuote(data)} -Force; exit 0`;
  }
  return `${header} New-ItemProperty -Path $p -Name ${psQuote(name)} -Value ${psQuote(data)} -PropertyType String -Force | Out-Null; exit 0`;
}

function createShellBridge(deps = {}) {
  const exec = deps.execFile || execFile;
  const platform = deps.platform || process.platform;
  const logger = deps.logger || console;

  function runRaw(file, args) {
    return new Promise((resolve) => {
      exec(file, args, { windowsHide: true, timeout: 10000 }, (error) => {
        resolve(!error);
      });
    });
  }

  async function runReg(args) {
    if (await runRaw('reg.exe', ['/reg:64', ...args])) return true;
    // 回退：部分安全软件会拦截 reg.exe，PowerShell 写相同的 HKCU 键。
    return runRaw('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command', toPowerShellScript(args)
    ]);
  }

  async function add(key, name, value) {
    const args = ['add', key];
    if (name) args.push('/v', name);
    else args.push('/ve');
    args.push('/t', 'REG_SZ', '/d', value, '/f');
    return runReg(args);
  }

  async function remove(key) {
    return runReg(['delete', key, '/f']);
  }

  /**
   * 通知 Explorer 重建右键菜单缓存。
   * 静态动词写入注册表后，已运行的 Explorer 不会立即枚举新键；
   * 借 DLL 的 DllInstall 导出广播 SHCNE_ASSOCCHANGED，避免要求用户注销。
   */
  async function refreshShellMenu(dllPath) {
    if (platform !== 'win32' || typeof dllPath !== 'string' || !dllPath.trim()) return true;
    return runRaw('regsvr32.exe', ['/s', '/n', '/i', dllPath]);
  }

  async function register(options = {}) {
    if (platform !== 'win32') return { ok: true, supported: false, mode: 'unsupported' };
    const exePath = options.exePath || process.execPath;
    const userDataDir = options.userDataDir || '';
    const dllPath = options.dllPath || '';
    // 静态模式下 DLL 可能不参与菜单注册，但仍可用于广播 shell 刷新。
    const refreshDll = options.dllExists === false ? '' : dllPath;
    const petName = options.petName || 'Buddy';
    const enabled = options.enabled !== false;
    const classicMenu = options.classicMenu === true;
    if (!userDataDir) return { ok: false, supported: true, mode: 'none', message: '缺少用户数据目录' };

    const steps = [];
    steps.push(await add(SETTINGS_KEY, 'ExePath', exePath));
    steps.push(await add(SETTINGS_KEY, 'UserDataDir', userDataDir));
    steps.push(await add(SETTINGS_KEY, 'PetName', petName));
    steps.push(await add(SETTINGS_KEY, 'DllPath', dllPath));
    steps.push(await add(SETTINGS_KEY, 'Enabled', enabled ? '1' : '0'));
    steps.push(await add(SETTINGS_KEY, 'ClassicMenu', classicMenu ? '1' : '0'));

    // 清理上一模式，避免动态与静态菜单同时出现；关闭开关时也不留残余菜单。
    const staticKeys = [
      `${CLASSES}\\AllFilesystemObjects\\shell\\BuddyCarry`,
      `${CLASSES}\\AllFilesystemObjects\\shell\\BuddyChomp`,
      `${CLASSES}\\AllFilesystemObjects\\shell\\BuddyDestroy`,
      `${CLASSES}\\DesktopBackground\\shell\\BuddyPlace`,
      `${CLASSES}\\Directory\\Background\\shell\\BuddyPlace`,
      `${CLASSES}\\AllFilesystemObjects\\shellex\\ContextMenuHandlers\\BuddyFileInteraction`,
      `${CLASSES}\\DesktopBackground\\shellex\\ContextMenuHandlers\\BuddyDesktopInteraction`
    ];
    for (const key of staticKeys) await remove(key);

    // Windows 11 经典菜单：用户显式关闭时撤销；未传入时保持现状。
    if (options.classicMenu === true) steps.push(await add(CLASSIC_MENU_KEY, null, ''));
    else if (options.classicMenu === false) steps.push(await remove(CLASSIC_MENU_KEY));

    if (!enabled) {
      const ok = steps.every(Boolean);
      if (!ok) logger.warn?.('[Buddy] 桌面右键设置写入部分失败');
      await refreshShellMenu(refreshDll);
      return { ok, supported: true, mode: 'disabled', enabled, classicMenu };
    }

    let mode = 'static';
    // 经典菜单模式下坚持使用静态动词：不依赖 COM 注册，且标题稳定可见。
    if (dllPath && options.dllExists !== false && !classicMenu) {
      mode = 'native';
      for (const clsid of [FILE_CLSID, DESKTOP_CLSID]) {
        const base = `${CLASSES}\\CLSID\\${clsid}`;
        steps.push(await add(base, null, 'Buddy Desktop Pet Context Menu'));
        steps.push(await add(`${base}\\InprocServer32`, null, dllPath));
        steps.push(await add(`${base}\\InprocServer32`, 'ThreadingModel', 'Apartment'));
      }
      steps.push(await add(`${CLASSES}\\AllFilesystemObjects\\shellex\\ContextMenuHandlers\\BuddyFileInteraction`, null, FILE_CLSID));
      steps.push(await add(`${CLASSES}\\DesktopBackground\\shellex\\ContextMenuHandlers\\BuddyDesktopInteraction`, null, DESKTOP_CLSID));
    } else {
      const quote = (value) => `"${value}"`;
      const carryCmd = `${quote(exePath)} --shell-action carry "%1"`;
      const destroyCmd = `${quote(exePath)} --shell-action destroy "%1"`;
      const chompCmd = `${quote(exePath)} --shell-action chomp "%1"`;
      const placeCmd = `${quote(exePath)} --shell-action place`;
      const staticVerb = (key, label, command, icon) => [
        add(key, null, label),
        add(key, 'Position', 'Top'),
        add(key, 'MultiSelectModel', 'Single'),
        add(key, 'Icon', icon),
        add(`${key}\\command`, null, command)
      ];
      steps.push(...staticVerb(`${CLASSES}\\AllFilesystemObjects\\shell\\BuddyCarry`, 'Buddy 举起文件', carryCmd, exePath));
      steps.push(...staticVerb(`${CLASSES}\\AllFilesystemObjects\\shell\\BuddyDestroy`, 'Buddy 摧毁文件', destroyCmd, exePath));
      steps.push(...staticVerb(`${CLASSES}\\AllFilesystemObjects\\shell\\BuddyChomp`, 'Buddy 大嘴巴吞吐', chompCmd, exePath));
      steps.push(...staticVerb(`${CLASSES}\\DesktopBackground\\shell\\BuddyPlace`, 'Buddy 放下文件', placeCmd, exePath));
      steps.push(...staticVerb(`${CLASSES}\\Directory\\Background\\shell\\BuddyPlace`, 'Buddy 放下文件', placeCmd, exePath));
      if (classicMenu) mode = 'static-classic';
    }

    const ok = steps.every(Boolean);
    if (!ok) logger.warn?.('[Buddy] 桌面右键注册部分失败');
    await refreshShellMenu(refreshDll);
    return { ok, supported: true, mode, enabled, classicMenu };
  }

  async function update(options = {}) {
    return register(options);
  }

  return { register, update, remove, SETTINGS_KEY, FILE_CLSID, DESKTOP_CLSID, CLASSIC_MENU_KEY };
}

module.exports = {
  createShellBridge,
  FILE_CLSID,
  DESKTOP_CLSID,
  SETTINGS_KEY,
  CLASSIC_MENU_KEY
};
