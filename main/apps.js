'use strict';

/**
 * 本机创作软件检测与启动（工作便携方式）：
 * 画图（Windows 画图 / Photoshop / Krita / GIMP）、
 * 剪辑（剪映 / 必剪 / Premiere / DaVinci）、
 * 表格（WPS / Excel）、
 * 游戏（Steam / WeGame / 我的世界各版本启动器 / Epic / Battle.net）。
 * 只做只读探测（existsSync / readdir / shell.readShortcutLink），绝不写入系统目录；
 * 启动走 shell.openPath（用户显式点击才触发）。
 * 全部路径探测依赖可注入，便于单测零真实文件系统。
 *
 * 游戏项带 sub 字段标记归属游戏子分类（与 constants.TODO_CATEGORIES.game.subs 对齐）：
 *   sub = '我的世界' / '三角洲行动' / …  → 只在该子分类的「便携方式」里出现；
 *   sub = null                          → 通用平台（Steam/WeGame/Epic/战网），任一游戏子分类兜底。
 * 静态路径之外还会扫描快捷方式（桌面 / 开始菜单），命中关键词的 .lnk 解析出真实 exe，
 * 这样装到非标准目录的启动器也能被认出来。
 */

const fs = require('node:fs');
const path = require('node:path');

/** 我的世界子分类名（与 TODO_CATEGORIES.game.subs 逐字一致）。 */
const MINECRAFT_SUB = '我的世界';
/** 三角洲行动子分类名（与 TODO_CATEGORIES.game.subs 逐字一致）。 */
const DELTA_SUB = '三角洲行动';

/**
 * 快捷方式关键词表：lnk 文件名（或解析出的目标路径）命中即归属该子分类。
 * 新游戏只需在这里加一行关键词，无需改渲染层。
 */
const GAME_SHORTCUT_KEYWORDS = Object.freeze([
  // 网易启动器 / 4399 启动器 / 官方启动器 / 网易发烧游戏平台（我的世界也会从这里启动）。
  Object.freeze({ sub: MINECRAFT_SUB, pattern: /我的世界|minecraft|4399|发烧游戏|fevergames/i }),
  Object.freeze({ sub: DELTA_SUB, pattern: /三角洲|delta/i })
]);

/**
 * 卸载器排除规则：桌面/开始菜单常把「卸载我的世界启动器」这类快捷方式放在一起，
 * 它们同样命中游戏关键词且目标 exe 真实存在，但绝不能当成「启动游戏」的入口。
 */
const UNINSTALLER_RE = /卸载|uninstall|uninst/i;

/**
 * 判断某个名字/路径是否指向卸载器。
 * @param {unknown} text 快捷方式文件名、标签或 exe 路径
 * @returns {boolean} 是否卸载器
 */
function isUninstaller(text) {
  return typeof text === 'string' && UNINSTALLER_RE.test(text);
}

/** 安全读目录：目录不存在或不可读时返回空数组（含文件与子目录名）。 */
function safeListDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** 规范化环境变量根目录（缺失时返回 null）。 */
function rootDir(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * 在目录列表中查找第一个存在的文件。
 * @param {function} existsSync 注入的存在性检查
 * @param {string[]} candidates 候选绝对路径
 * @returns {string|null} 命中的路径
 */
function firstExisting(existsSync, candidates) {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * 在父目录下查找名称匹配正则的子目录。
 * @param {function} listDir 注入的目录列举
 * @param {string} parent 父目录
 * @param {RegExp} pattern 名称匹配
 * @returns {string[]} 命中的子目录绝对路径
 */
function matchSubDirs(listDir, parent, pattern) {
  return listDir(parent)
    .filter((name) => pattern.test(name))
    .map((name) => path.join(parent, name));
}

/**
 * 解析可访问路径：候选路径可能是「应用执行别名」（指向真实 exe 的符号链接，
 * stat 常被 EACCES 拒绝但 readlink 可解析）。命中即返回可直接启动的真实路径。
 * @param {string|null} candidate 候选路径
 * @param {function} existsSync 注入的存在性检查
 * @param {function} readlink 注入的符号链接解析
 * @returns {string|null} 可访问的真实路径
 */
function resolveAccessible(candidate, existsSync, readlink) {
  if (candidate && existsSync(candidate)) return candidate;
  try {
    const target = readlink(candidate);
    if (target && existsSync(target)) return target;
  } catch {
    // 非符号链接或无权限：忽略
  }
  return null;
}

/**
 * 安全列举目录（目录不可读 / 桩返回非数组时按空处理）。
 * @param {function} listDir 注入的目录列举
 * @param {string} dir 目录
 * @returns {string[]} 条目名
 */
function safeList(listDir, dir) {
  try {
    const names = listDir(dir);
    return Array.isArray(names) ? names : [];
  } catch {
    return [];
  }
}

/**
 * 判断路径是否是「可启动的本地 exe」。
 * @param {unknown} target 候选路径
 * @param {function} existsSync 注入的存在性检查
 * @returns {boolean} 是否可作为启动目标
 */
function isLaunchableExe(target, existsSync) {
  if (typeof target !== 'string' || !target.trim()) return false;
  if (!(/\.exe$/i).test(target)) return false;
  // 绝对路径：Windows 盘符路径或 POSIX 绝对路径都接受（便于跨平台单测）。
  if (!path.isAbsolute(target) && !(/^[A-Za-z]:[\\/]/).test(target)) return false;
  // UWP 应用的 .lnk 常指向 explorer.exe shell:<AppID>，这不是真实 exe，跳掉。
  if (/(^|[\\/])explorer\.exe$/i.test(target)) return false;
  // 卸载器（uninstall.exe 等）不是「便携方式」，跳掉。
  if (isUninstaller(path.basename(target))) return false;
  return Boolean(existsSync(target));
}

/**
 * 收集某个目录（含一级子目录）里的 .lnk 绝对路径。
 * 开始菜单里的应用常放在同名文件夹中，故下探一层。
 * @param {function} listDir 注入的目录列举
 * @param {string} root 根目录
 * @returns {string[]} .lnk 绝对路径
 */
function collectShortcutLinks(listDir, root) {
  const links = [];
  const subDirs = [];
  for (const name of safeList(listDir, root)) {
    if ((/\.lnk$/i).test(name)) links.push(path.join(root, name));
    else if (!path.extname(name)) subDirs.push(name);
  }
  for (const dir of subDirs) {
    for (const name of safeList(listDir, path.join(root, dir))) {
      if ((/\.lnk$/i).test(name)) links.push(path.join(root, dir, name));
    }
  }
  return links;
}

/**
 * 默认的快捷方式解析：Electron 内置 shell.readShortcutLink（仅 Windows 可用）。
 * 非 Electron 运行时或调用失败时返回 null，探测直接跳过。
 * @param {string} lnk .lnk 绝对路径
 * @returns {{target?: string}|null} 解析结果
 */
function defaultReadShortcutLink(lnk) {
  try {
    const electron = require('electron');
    const shell = electron && electron.shell;
    if (!shell || typeof shell.readShortcutLink !== 'function') return null;
    return shell.readShortcutLink(lnk);
  } catch {
    return null;
  }
}

/**
 * 按关键词表匹配游戏子分类。
 * @param {string} text 快捷方式文件名 + 目标路径
 * @returns {string|null} 命中的子分类名，未命中返回 null
 */
function matchGameSub(text) {
  for (const item of GAME_SHORTCUT_KEYWORDS) {
    if (item.pattern.test(text)) return item.sub;
  }
  return null;
}

/**
 * 扫描桌面 / 开始菜单快捷方式，解析出可启动的游戏启动器 exe。
 * 只读探测：仅读取 .lnk 与目标存在性，不写任何文件。
 * @param {{env?: object, listDir?: function, readShortcutLink?: function, existsSync?: function}} [deps] 注入项
 * @returns {Array<{id: string, label: string, exe: string, sub: string}>} 命中的启动器
 */
function scanGameShortcuts(deps = {}) {
  const env = deps.env || process.env;
  const listDir = deps.listDir || safeListDir;
  const existsSync = deps.existsSync || ((p) => { try { return fs.existsSync(p); } catch { return false; } });
  const readShortcutLink = deps.readShortcutLink || defaultReadShortcutLink;

  const home = rootDir(env.USERPROFILE);
  const publicDir = rootDir(env.PUBLIC);
  const appData = rootDir(env.APPDATA);
  const programData = rootDir(env.ProgramData);

  const roots = [];
  if (home) roots.push(path.join(home, 'Desktop'));
  if (publicDir) roots.push(path.join(publicDir, 'Desktop'));
  if (appData) roots.push(path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  if (programData) roots.push(path.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));

  const found = [];
  const seen = new Set();
  for (const root of roots) {
    for (const lnk of collectShortcutLinks(listDir, root)) {
      let info = null;
      try {
        info = readShortcutLink(lnk);
      } catch {
        // 破损快捷方式 / 无权限：跳过
        info = null;
      }
      const target = info && typeof info === 'object' && typeof info.target === 'string' ? info.target : '';
      if (!isLaunchableExe(target, existsSync)) continue;
      // 卸载类快捷方式（「卸载我的世界启动器.lnk」）同样命中关键词，必须先排除。
      if (isUninstaller(lnk)) continue;
      const sub = matchGameSub(`${lnk} ${target}`);
      if (!sub) continue;
      const key = target.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        id: 'lnk',
        label: path.basename(lnk, path.extname(lnk)),
        exe: target,
        sub
      });
    }
  }
  return found;
}

/**
 * 检测本机可用的创作软件与游戏启动器。
 * @param {{env?: object, existsSync?: function, listDir?: function, readlink?: function,
 *          readShortcutLink?: function}} [deps] 注入项
 * @returns {{draw: Array<{id: string, label: string, exe: string}>, video: Array<object>, sheet: Array<object>,
 *          game: Array<{id: string, label: string, exe: string, sub: string|null}>}} 分类检测结果
 */
function detectApps(deps = {}) {
  const env = deps.env || process.env;
  const existsSync = deps.existsSync || ((p) => { try { return fs.existsSync(p); } catch { return false; } });
  const listDir = deps.listDir || safeListDir;
  const readlink = deps.readlink || ((p) => { try { return fs.readlinkSync(p); } catch { return null; } });

  const winDir = rootDir(env.WINDIR) || 'C:\\Windows';
  const programFiles = rootDir(env.ProgramFiles) || 'C:\\Program Files';
  const programFilesX86 = rootDir(env['ProgramFiles(x86)']) || 'C:\\Program Files (x86)';
  const localAppData = rootDir(env.LOCALAPPDATA);
  const appData = rootDir(env.APPDATA);

  const draw = [];
  const video = [];
  const sheet = [];
  const game = [];

  // ── 画图 ──
  // Windows 画图：传统桌面版（System32）或微软商店版（应用执行别名 → 真实 exe）。
  const mspaint = resolveAccessible(path.join(winDir, 'System32', 'mspaint.exe'), existsSync, readlink)
    || resolveAccessible(
      localAppData ? path.join(localAppData, 'Microsoft', 'WindowsApps', 'mspaint.exe') : null,
      existsSync,
      readlink
    );
  if (mspaint) draw.push({ id: 'mspaint', label: 'Windows 画图', exe: mspaint });

  const adobeDirs = matchSubDirs(listDir, programFiles, /^(Adobe|Adobe \(x86\))$/i).length > 0
    ? [path.join(programFiles, 'Adobe')]
    : [];
  const adobeX86Dirs = [path.join(programFilesX86, 'Adobe')];
  for (const adobeDir of [...adobeDirs, ...adobeX86Dirs]) {
    for (const dir of matchSubDirs(listDir, adobeDir, /Photoshop/i)) {
      const exe = firstExisting(existsSync,
        listDir(dir).filter((name) => /\.exe$/i.test(name) && /Photoshop/i.test(name))
          .map((name) => path.join(dir, name)));
      if (exe) {
        draw.push({ id: 'photoshop', label: 'Photoshop', exe });
        break;
      }
    }
  }

  const krita = firstExisting(existsSync, [
    path.join(programFiles, 'Krita (x64)', 'bin', 'krita.exe'),
    path.join(programFiles, 'Krita', 'bin', 'krita.exe'),
    path.join(programFilesX86, 'Krita (x86)', 'bin', 'krita.exe')
  ]);
  if (krita) draw.push({ id: 'krita', label: 'Krita', exe: krita });

  for (const dir of matchSubDirs(listDir, programFiles, /^GIMP/i)) {
    const binDir = path.join(dir, 'bin');
    const exe = firstExisting(existsSync,
      listDir(binDir).filter((name) => /^gimp.*\.exe$/i.test(name)).map((name) => path.join(binDir, name)));
    if (exe) {
      draw.push({ id: 'gimp', label: 'GIMP', exe });
      break;
    }
  }

  // ── 剪辑 ──
  if (localAppData) {
    // 剪映新版安装在 apps\<ver> 平级目录，exe 直接位于 apps\ 下。
    const jianying = firstExisting(existsSync, [
      path.join(localAppData, 'JianyingPro', 'apps', 'JianyingPro.exe'),
      path.join(localAppData, 'JianyingPro', 'JianyingPro.exe'),
      path.join(localAppData, 'CapCut', 'apps', 'CapCut.exe'),
      path.join(localAppData, 'CapCut', 'CapCut.exe')
    ]);
    if (jianying) {
      video.push({ id: 'jianying', label: /CapCut/i.test(jianying) ? '剪映 CapCut' : '剪映', exe: jianying });
    }
    const bcuc = firstExisting(existsSync, [
      path.join(localAppData, 'Bcut', 'Bcut.exe'),
      path.join(localAppData, 'Bcut', '必剪.exe')
    ]);
    if (bcuc) video.push({ id: 'bcut', label: '必剪', exe: bcuc });
  }
  if (appData) {
    const jianyingRoaming = firstExisting(existsSync, [
      path.join(appData, 'JianyingPro', 'JianyingPro.exe')
    ]);
    if (jianyingRoaming && !video.some((item) => item.id === 'jianying')) {
      video.push({ id: 'jianying', label: '剪映', exe: jianyingRoaming });
    }
  }
  for (const adobeDir of [path.join(programFiles, 'Adobe'), path.join(programFilesX86, 'Adobe')]) {
    for (const dir of matchSubDirs(listDir, adobeDir, /Premiere/i)) {
      const exe = firstExisting(existsSync,
        listDir(dir).filter((name) => /\.exe$/i.test(name) && /Premiere/i.test(name))
          .map((name) => path.join(dir, name)));
      if (exe) {
        video.push({ id: 'premiere', label: 'Premiere Pro', exe });
        break;
      }
    }
  }
  const davinci = firstExisting(existsSync, [
    path.join(programFiles, 'Blackmagic Design', 'DaVinci Resolve', 'Resolve.exe')
  ]);
  if (davinci) video.push({ id: 'davinci', label: 'DaVinci Resolve', exe: davinci });

  // ── 表格 ──
  if (localAppData) {
    const wps = firstExisting(existsSync, [
      path.join(localAppData, 'Kingsoft', 'WPS Office', 'ksolaunch.exe')
    ]);
    if (wps) sheet.push({ id: 'wps', label: 'WPS Office', exe: wps });
  }
  for (const officeRoot of [
    path.join(programFiles, 'Microsoft Office', 'root'),
    path.join(programFilesX86, 'Microsoft Office', 'root')
  ]) {
    for (const dir of matchSubDirs(listDir, officeRoot, /^Office\d+$/i)) {
      const exe = firstExisting(existsSync, [path.join(dir, 'EXCEL.EXE')]);
      if (exe) {
        sheet.push({ id: 'excel', label: 'Excel', exe });
        break;
      }
    }
  }

  // ── 游戏（待办游戏分类「🚀 快捷启动」）──
  // 每项带 sub 字段：具体游戏子分类，或 null 表示通用平台（任意子分类的兜底入口）。
  // 同一 exe 只保留一次（静态探测与快捷方式扫描可能命中同一个启动器）。
  const gameIndex = new Set();
  /**
   * 按 exe 去重后推入游戏列表。
   * 同时兜一层卸载器过滤：静态候选若命中 uninstall.exe 一类路径也不收录。
   * @param {{id: string, label: string, exe: string, sub: string|null}} entry 启动器项
   */
  function pushGame(entry) {
    if (!entry || typeof entry.exe !== 'string' || !entry.exe) return;
    if (isUninstaller(entry.exe) || isUninstaller(entry.label)) return;
    const key = entry.exe.toLowerCase();
    if (gameIndex.has(key)) return;
    gameIndex.add(key);
    game.push(entry);
  }

  // 我的世界：网易启动器（国服主流）/ 4399 启动器 / 网易发烧游戏平台 / 官方启动器。
  // 仅 %APPDATA%\.minecraft 目录存在而无 exe 时不入列表（launchApp 要求 exe 存在）。
  const neteaseMc = firstExisting(existsSync, [
    path.join(programFilesX86, 'Netease', 'MCLauncher', 'WPFLauncher.exe'),
    path.join(programFiles, 'Netease', 'MCLauncher', 'WPFLauncher.exe')
  ]);
  if (neteaseMc) {
    pushGame({ id: 'netease-mc', label: '网易我的世界启动器', exe: neteaseMc, sub: MINECRAFT_SUB });
  }

  // 4399 版启动器常驻 C:\PC4399_MCLauncher（不依赖 Program Files 环境变量）。
  const mc4399 = firstExisting(existsSync, [
    'C:\\PC4399_MCLauncher\\PC4399_WPFLauncher.exe',
    path.join(programFilesX86, 'PC4399_MCLauncher', 'PC4399_WPFLauncher.exe')
  ]);
  if (mc4399) {
    pushGame({ id: 'mc4399', label: '4399 我的世界启动器', exe: mc4399, sub: MINECRAFT_SUB });
  }

  // 网易发烧游戏平台：网易版我的世界也会从这里启动。
  const feverGames = firstExisting(existsSync, [
    path.join(programFiles, 'FeverGames', 'FeverGamesLauncher.exe'),
    path.join(programFilesX86, 'FeverGames', 'FeverGamesLauncher.exe')
  ]);
  if (feverGames) {
    pushGame({ id: 'fevergames', label: '网易发烧游戏', exe: feverGames, sub: MINECRAFT_SUB });
  }

  // 我的世界官方启动器：Program Files 常规安装或微软商店应用执行别名（readlink 解析）。
  const minecraft = firstExisting(existsSync, [
    path.join(programFiles, 'Minecraft Launcher', 'MinecraftLauncher.exe')
  ]) || resolveAccessible(
    localAppData ? path.join(localAppData, 'Microsoft', 'WindowsApps', 'MinecraftLauncher.exe') : null,
    existsSync,
    readlink
  );
  if (minecraft) pushGame({ id: 'minecraft', label: '我的世界', exe: minecraft, sub: MINECRAFT_SUB });

  // Steam：Steam 客户端（从库启动 CS2 / 英雄联盟等）。
  const steam = firstExisting(existsSync, [
    path.join(programFilesX86, 'Steam', 'steam.exe'),
    path.join(programFiles, 'Steam', 'steam.exe')
  ]);
  if (steam) pushGame({ id: 'steam', label: 'Steam', exe: steam, sub: null });

  // WeGame：三角洲行动 / 英雄联盟国服从这里启动。
  const wegame = firstExisting(existsSync, [
    path.join(programFilesX86, 'WeGame', 'wegame.exe'),
    path.join(programFiles, 'WeGame', 'wegame.exe')
  ]);
  if (wegame) pushGame({ id: 'wegame', label: 'WeGame', exe: wegame, sub: null });

  // Epic Games 启动器（堡垒之夜 / 无畏契约外服等）。
  const epic = firstExisting(existsSync, [
    path.join(programFilesX86, 'Epic Games', 'Launcher', 'Portal', 'Binaries', 'Win64', 'EpicGamesLauncher.exe')
  ]);
  if (epic) pushGame({ id: 'epic', label: 'Epic Games', exe: epic, sub: null });

  // Battle.net（暴雪战网：炉石 / 魔兽 / 暗黑）。
  const battlenet = firstExisting(existsSync, [
    path.join(programFilesX86, 'Battle.net', 'Battle.net.exe')
  ]);
  if (battlenet) pushGame({ id: 'battlenet', label: 'Battle.net', exe: battlenet, sub: null });

  // 快捷方式兜底：装到非标准目录的启动器（网易 / 4399 / 第三方整合包）靠桌面与开始菜单 .lnk 认出。
  const shortcuts = scanGameShortcuts({
    env,
    existsSync,
    listDir,
    readShortcutLink: deps.readShortcutLink
  });
  for (const item of shortcuts) pushGame(item);

  return { draw, video, sheet, game };
}

/**
 * 启动外部应用。
 * @param {unknown} exe 可执行文件绝对路径
 * @param {{shell?: object, existsSync?: function}} [deps] 注入项
 * @returns {Promise<{ok: boolean, message: string}>} 启动结果
 */
async function launchApp(exe, deps = {}) {
  const shell = deps.shell || require('electron').shell;
  const existsSync = deps.existsSync || ((p) => { try { return fs.existsSync(p); } catch { return false; } });
  if (typeof exe !== 'string' || !path.isAbsolute(exe) || /\.\.[\\/]/.test(exe)) {
    return { ok: false, message: '路径不合法，已取消启动' };
  }
  if (!existsSync(exe)) {
    return { ok: false, message: '软件可能已卸载或被移动，重新检测后再试' };
  }
  try {
    const errorMessage = await shell.openPath(exe);
    return errorMessage
      ? { ok: false, message: String(errorMessage) }
      : { ok: true, message: '' };
  } catch (error) {
    return { ok: false, message: error && error.message ? error.message : '启动失败' };
  }
}

module.exports = {
  detectApps,
  launchApp,
  scanGameShortcuts,
  safeListDir,
  GAME_SHORTCUT_KEYWORDS,
  MINECRAFT_SUB,
  DELTA_SUB
};
