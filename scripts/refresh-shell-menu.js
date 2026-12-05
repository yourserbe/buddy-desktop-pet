'use strict';

/**
 * 手动刷新 Windows 右键菜单缓存。
 * 通过 BuddyShellExtension.dll 的 DllInstall 导出广播 SHCNE_ASSOCCHANGED。
 * 用法：node scripts/refresh-shell-menu.js [dllPath]
 */

const path = require('node:path');
const { execFile } = require('node:child_process');

const fallback = path.join(__dirname, '..', 'shell-extension', 'bin', 'Release', 'BuddyShellExtension.dll');
const dllPath = process.argv[2] || fallback;

execFile('regsvr32.exe', ['/s', '/n', '/i', dllPath], { windowsHide: true }, (error) => {
  if (error) {
    console.error(`刷新失败：${error.message}`);
    process.exitCode = 1;
    return;
  }
  console.log('已通知系统刷新右键菜单。');
});
