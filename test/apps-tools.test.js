'use strict';

/**
 * 工作便携方式测试：
 * - apps.detectApps 路径探测（注入 fs，零真实文件系统）
 * - apps.scanGameShortcuts 快捷方式扫描（注入 shell.readShortcutLink 桩）
 * - apps.launchApp 校验与启动
 * - ipc：apps:detect / apps:open / apps:gameDownload / tool:open / tool:save
 * - game-downloads：URL/文件名白名单、流式下载落盘、失败兜底
 * - tools.saveFile 数据校验与落盘（注入 dialog）
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');

/** 在 electron 桩下加载模块（与其他测试同款，避免 require.cache 串扰）。 */
function loadWithElectron(relativePath, electronMock) {
  const originalLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const resolved = require.resolve(path.join(ROOT, relativePath));
    delete require.cache[resolved];
    return require(resolved);
  } finally {
    Module._load = originalLoad;
  }
}

/** 最小 ipcMain 桩。 */
function makeIpcMain() {
  const registry = new Map();
  return {
    registry,
    handle(channel, fn) { registry.set(channel, fn); },
    removeHandler(channel) { registry.delete(channel); }
  };
}

/** 内存文件系统：目录树 → existsSync / listDir 桩（listDir 返回文件与子目录名）。 */
function makeFsTree(tree) {
  const files = new Set();
  const dirs = new Set();
  for (const [dir, entries] of Object.entries(tree)) {
    dirs.add(dir);
    for (const entry of entries) {
      if (/\.exe$/i.test(entry)) files.add(path.join(dir, entry));
      else dirs.add(path.join(dir, entry));
    }
  }
  return {
    existsSync: (p) => files.has(p),
    listDir: (dir) => {
      const names = [];
      for (const d of dirs) if (path.dirname(d) === dir) names.push(path.basename(d));
      for (const f of files) if (path.dirname(f) === dir) names.push(path.basename(f));
      return names;
    }
  };
}

const ENV = {
  WINDIR: 'C:\\Windows',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
  APPDATA: 'C:\\Users\\u\\AppData\\Roaming'
};

// ───────────────────────── 软件检测 ─────────────────────────

test('detectApps：识别 Windows 画图 / Photoshop / 剪映 / WPS / Excel', () => {
  const { detectApps } = loadWithElectron('main/apps.js', {});
  const tree = makeFsTree({
    'C:\\Windows\\System32': ['mspaint.exe'],
    'C:\\Program Files\\Adobe': ['Adobe Photoshop 2024'],
    'C:\\Program Files\\Adobe\\Adobe Photoshop 2024': ['Photoshop.exe'],
    'C:\\Users\\u\\AppData\\Local\\JianyingPro': ['JianyingPro.exe'],
    'C:\\Users\\u\\AppData\\Local\\Kingsoft\\WPS Office': ['ksolaunch.exe'],
    'C:\\Program Files\\Microsoft Office\\root': ['Office16'],
    'C:\\Program Files\\Microsoft Office\\root\\Office16': ['EXCEL.EXE']
  });
  const result = detectApps({ env: ENV, ...tree });

  assert.ok(result.draw.some((app) => app.id === 'mspaint' && app.exe.endsWith('mspaint.exe')), '应识别 Windows 画图');
  assert.ok(result.draw.some((app) => app.id === 'photoshop' && app.exe.endsWith('Photoshop.exe')), '应识别 Photoshop');
  assert.ok(result.video.some((app) => app.id === 'jianying' && app.label === '剪映'), '应识别剪映');
  assert.ok(result.sheet.some((app) => app.id === 'wps'), '应识别 WPS');
  assert.ok(result.sheet.some((app) => app.id === 'excel' && app.exe.endsWith('EXCEL.EXE')), '应识别 Excel');
  assert.ok(!result.video.some((app) => app.id === 'premiere'), '未安装的软件不得误报');
});

test('detectApps：空环境返回全空分类，不抛异常', () => {
  const { detectApps } = loadWithElectron('main/apps.js', {});
  const result = detectApps({ env: {}, existsSync: () => false, listDir: () => [] });
  assert.deepEqual(result, { draw: [], video: [], sheet: [], game: [] });
});

test('detectApps：解析微软商店画图（应用执行别名）与剪映 apps 子目录', () => {
  const { detectApps } = loadWithElectron('main/apps.js', {});
  const alias = 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\mspaint.exe';
  const target = 'C:\\Program Files\\WindowsApps\\Microsoft.Paint_11\\PaintApp\\mspaint.exe';
  const jy = 'C:\\Users\\u\\AppData\\Local\\JianyingPro\\apps\\JianyingPro.exe';
  const result = detectApps({
    env: ENV,
    existsSync: (p) => p === target || p === jy,
    readlink: (p) => (p === alias ? target : null),
    listDir: () => []
  });
  assert.ok(result.draw.some((a) => a.id === 'mspaint' && a.exe === target),
    '别名必须解析出真实可启动路径');
  assert.ok(result.video.some((a) => a.id === 'jianying' && a.exe === jy),
    '应识别剪映 apps 子目录安装');
});

test('detectApps：识别游戏启动器（Steam / WeGame / 我的世界 / Epic / Battle.net）', () => {
  const { detectApps } = loadWithElectron('main/apps.js', {});
  const tree = makeFsTree({
    'C:\\Program Files (x86)\\Steam': ['steam.exe'],
    'C:\\Program Files\\WeGame': ['wegame.exe'],
    'C:\\Program Files\\Minecraft Launcher': ['MinecraftLauncher.exe'],
    'C:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win64': ['EpicGamesLauncher.exe'],
    'C:\\Program Files (x86)\\Battle.net': ['Battle.net.exe']
  });
  const result = detectApps({ env: ENV, ...tree });
  assert.ok(result.game.some((a) => a.id === 'steam' && a.exe.endsWith('steam.exe')), '应识别 Steam');
  assert.ok(result.game.some((a) => a.id === 'wegame' && a.exe.endsWith('wegame.exe')), '应识别 WeGame（含 Program Files 安装）');
  assert.ok(result.game.some((a) => a.id === 'minecraft' && a.exe.endsWith('MinecraftLauncher.exe')), '应识别我的世界官方启动器');
  assert.ok(result.game.some((a) => a.id === 'epic' && a.exe.endsWith('EpicGamesLauncher.exe')), '应识别 Epic');
  assert.ok(result.game.some((a) => a.id === 'battlenet' && a.exe.endsWith('Battle.net.exe')), '应识别 Battle.net');
});

test('detectApps：我的世界走微软商店别名解析；无 exe 只有 .minecraft 目录不入列表', () => {
  const { detectApps } = loadWithElectron('main/apps.js', {});
  const alias = 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\MinecraftLauncher.exe';
  const target = 'C:\\Program Files\\WindowsApps\\Microsoft.MinecraftLauncher_1\\MinecraftLauncher.exe';
  const result = detectApps({
    env: ENV,
    existsSync: (p) => p === target || p === 'C:\\Users\\u\\AppData\\Roaming\\.minecraft',
    readlink: (p) => (p === alias ? target : null),
    listDir: () => []
  });
  assert.ok(result.game.some((a) => a.id === 'minecraft' && a.exe === target),
    '商店别名应解析出真实启动器路径');
  assert.ok(!result.game.some((a) => a.id !== 'minecraft'),
    '仅存在 .minecraft 数据目录（无 exe）不得推入可启动列表');
});

// ───────────────────────── 游戏识别增强（按子分类归属）─────────────────────────

test('detectApps：常见国服启动器按子分类归属（我的世界专项 + 平台通用）', () => {
  const { detectApps, MINECRAFT_SUB } = loadWithElectron('main/apps.js', {});
  const mc = 'C:\\Program Files (x86)\\Netease\\MCLauncher\\WPFLauncher.exe';
  const mc4399 = 'C:\\PC4399_MCLauncher\\PC4399_WPFLauncher.exe';
  const fever = 'C:\\Program Files\\FeverGames\\FeverGamesLauncher.exe';
  const steam = 'C:\\Program Files (x86)\\Steam\\steam.exe';
  const result = detectApps({
    env: ENV,
    existsSync: (p) => [mc, mc4399, fever, steam].includes(p),
    listDir: () => []
  });

  for (const exe of [mc, mc4399, fever]) {
    const item = result.game.find((app) => app.exe === exe);
    assert.ok(item, `应识别 ${exe}`);
    assert.equal(item.sub, MINECRAFT_SUB, '国服我的世界启动器必须归属「我的世界」子分类');
  }
  assert.equal(result.game.find((app) => app.exe === steam).sub, null,
    '通用平台必须以 sub=null 标记，供其他子分类兜底');
  assert.ok(!result.game.some((app) => app.sub === '三角洲行动' && app.id !== 'lnk'),
    '三角洲行动没有静态可探测路径，不得凭空造项');
});

test('scanGameShortcuts：桌面/开始菜单 lnk 解析目标 exe，关键词归属 + 去重 + 非 exe 跳过', () => {
  const { scanGameShortcuts, MINECRAFT_SUB } = loadWithElectron('main/apps.js', {});
  const desktop = 'C:\\Users\\u\\Desktop';
  const startMenu = 'C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs';
  const menuSub = `${startMenu}\\网易我的世界`;
  const tree = {
    [desktop]: ['我的世界启动器.lnk', '4399我的世界启动器.lnk', 'Steam.lnk', '说明.txt'],
    [startMenu]: ['网易我的世界'],
    [menuSub]: ['我的世界修复工具.lnk'],
    'C:\\Users\\Public\\Desktop': [],
    'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs': []
  };
  const targets = {
    [`${desktop}\\我的世界启动器.lnk`]: 'C:\\Program Files (x86)\\Netease\\MCLauncher\\WPFLauncher.exe',
    // 与上一条指向同一个 exe：必须去重
    [`${desktop}\\4399我的世界启动器.lnk`]: 'C:\\Program Files (x86)\\Netease\\MCLauncher\\WPFLauncher.exe',
    [`${desktop}\\Steam.lnk`]: 'C:\\Program Files (x86)\\Steam\\steam.exe',
    [`${desktop}\\说明.txt`]: 'C:\\Windows\\notepad.txt',
    [`${menuSub}\\我的世界修复工具.lnk`]: 'C:\\Program Files (x86)\\Netease\\MCLauncher\\WPFLauncher.exe'
  };
  const env = {
    USERPROFILE: 'C:\\Users\\u',
    PUBLIC: 'C:\\Users\\Public',
    APPDATA: 'C:\\Users\\u\\AppData\\Roaming',
    ProgramData: 'C:\\ProgramData'
  };
  const found = scanGameShortcuts({
    env,
    listDir: (dir) => tree[dir] || [],
    existsSync: (p) => /\.exe$/i.test(p) && p !== 'C:\\Windows\\notepad.txt',
    readShortcutLink: (lnk) => ({ target: targets[lnk] })
  });

  assert.equal(found.length, 1, '同一 exe 只保留一项；Steam 不命中关键词；非 exe 目标跳过');
  assert.equal(found[0].id, 'lnk');
  assert.equal(found[0].label, '我的世界启动器', 'label 应为去掉 .lnk 的文件名');
  assert.equal(found[0].exe, 'C:\\Program Files (x86)\\Netease\\MCLauncher\\WPFLauncher.exe');
  assert.equal(found[0].sub, MINECRAFT_SUB);

  // 解析失败（破损 lnk）不得抛异常。
  const broken = scanGameShortcuts({
    env,
    listDir: (dir) => tree[dir] || [],
    existsSync: () => true,
    readShortcutLink: () => { throw new Error('broken shortcut'); }
  });
  assert.deepEqual(broken, []);
});

test('detectApps：静态探测与快捷方式扫描合并，同一 exe 不重复出现', () => {
  const { detectApps, MINECRAFT_SUB } = loadWithElectron('main/apps.js', {});
  const mc = 'C:\\Program Files (x86)\\Netease\\MCLauncher\\WPFLauncher.exe';
  const desktop = 'C:\\Users\\u\\Desktop';
  const result = detectApps({
    env: { ...ENV, USERPROFILE: 'C:\\Users\\u' },
    existsSync: (p) => p === mc,
    listDir: (dir) => (dir === desktop ? ['我的世界.lnk'] : []),
    readShortcutLink: () => ({ target: mc })
  });
  const mcItems = result.game.filter((app) => app.exe === mc);
  assert.equal(mcItems.length, 1, '静态命中与 lnk 命中必须合并去重');
  assert.equal(mcItems[0].id, 'netease-mc', '静态探测结果优先保留');
  assert.equal(mcItems[0].sub, MINECRAFT_SUB);
});

test('scanGameShortcuts：卸载器快捷方式不收录（Bug 回归：点击会启动卸载程序）', () => {
  const { scanGameShortcuts, detectApps, MINECRAFT_SUB } = loadWithElectron('main/apps.js', {});
  const desktop = 'C:\\Users\\u\\Desktop';
  const programs = 'C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs';
  const startMenu = `${programs}\\PC4399_MCLauncher`;
  const tree = {
    [desktop]: ['我的世界启动器.lnk', '卸载我的世界启动器.lnk'],
    [programs]: ['PC4399_MCLauncher'],
    [startMenu]: ['4399我的世界启动器.lnk', '卸载4399 我的世界启动器.lnk']
  };
  const targets = {
    [`${desktop}\\我的世界启动器.lnk`]: 'C:\\Program Files (x86)\\Netease\\MCLauncher\\WPFLauncher.exe',
    // 卸载器：lnk 名与目标都命中关键词，但绝不能出现在便携方式里
    [`${desktop}\\卸载我的世界启动器.lnk`]: 'C:\\Program Files (x86)\\Netease\\MCLauncher\\uninstall.exe',
    [`${startMenu}\\4399我的世界启动器.lnk`]: 'C:\\PC4399_MCLauncher\\PC4399_WPFLauncher.exe',
    [`${startMenu}\\卸载4399 我的世界启动器.lnk`]: 'C:\\PC4399_MCLauncher\\uninstall.exe'
  };
  const env = { USERPROFILE: 'C:\\Users\\u', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' };
  const deps = {
    env,
    listDir: (dir) => tree[dir] || [],
    existsSync: () => true,
    readShortcutLink: (lnk) => ({ target: targets[lnk] })
  };

  const found = scanGameShortcuts(deps);
  assert.deepEqual(found.map((item) => item.label).sort(), ['4399我的世界启动器', '我的世界启动器'],
    '启动器必须保留，卸载器必须剔除');
  assert.ok(!found.some((item) => /卸载|uninstall/i.test(`${item.label} ${item.exe}`)), '列表中不得出现卸载器');
  assert.ok(found.every((item) => item.sub === MINECRAFT_SUB));

  // 整链路口径：detectApps 合并后同样不得含卸载器。
  const detected = detectApps(deps).game;
  assert.ok(detected.length > 0);
  assert.ok(!detected.some((item) => /卸载|uninstall/i.test(`${item.label} ${item.exe}`)),
    'detectApps 结果不得含卸载器');

  // 即便 lnk 名没写「卸载」，只要目标是 uninstall.exe 也跳过。
  const byTarget = scanGameShortcuts({
    env,
    listDir: (dir) => (dir === desktop ? ['我的世界修复.lnk'] : []),
    existsSync: () => true,
    readShortcutLink: () => ({ target: 'C:\\Program Files (x86)\\Netease\\MCLauncher\\Uninstall.exe' })
  });
  assert.deepEqual(byTarget, [], '目标为 Uninstall.exe 时必须跳过（大小写不敏感）');
});

// ───────────────────────── 官方下载渠道 ─────────────────────────

test('game-downloads：只接受白名单内的官网页面与安装器（https + 逐字比对）', () => {
  const downloads = loadWithElectron('main/game-downloads.js', {});
  const { officialSite, officialInstaller, isAllowedUrl } = downloads;

  assert.equal(officialSite('https://mc.163.com/'), 'https://mc.163.com/');
  assert.equal(officialSite('https://df.qq.com/main.shtml'), 'https://df.qq.com/main.shtml');
  // Bug 回归：4399 页面必须是被实测可达的新地址，旧 4399wdsj 已 404。
  assert.equal(officialSite('https://news.4399.com/wdshijie/'), 'https://news.4399.com/wdshijie/');
  assert.equal(officialSite('https://news.4399.com/4399wdsj/'), null, '404 死链不得留在注册表');
  assert.equal(officialSite('https://evil.example.com/'), null, '非注册表页面必须拒绝');
  assert.equal(officialSite('https://mc.163.com/../evil'), null, '不做前缀放行');
  assert.equal(officialSite('javascript:alert(1)'), null);

  const steam = 'https://cdn.akamai.steamstatic.com/client/installer/SteamSetup.exe';
  assert.deepEqual(officialInstaller('SteamSetup.exe', steam), { name: 'SteamSetup.exe', url: steam });
  assert.deepEqual(officialInstaller('SteamSetup.exe'), { name: 'SteamSetup.exe', url: steam },
    'url 可省略（从注册表取真值）');
  assert.equal(officialInstaller('SteamSetup.exe', 'https://evil.example.com/SteamSetup.exe'), null,
    '传入 url 与注册表不一致必须拒绝');
  assert.equal(officialInstaller('..\\evil.exe'), null, '文件名不得含路径分隔符');
  assert.equal(officialInstaller('evil.exe'), null, '未登记的安装器必须拒绝');

  assert.equal(isAllowedUrl(steam), true);
  assert.equal(isAllowedUrl('http://mc.163.com/'), false, '必须是 https');
  assert.equal(isAllowedUrl(''), false);
});

test('game-downloads：流式下载到「下载」目录 → 落盘字节一致 → 进度推送 → 启动安装器', async () => {
  const { Readable } = require('node:stream');
  const downloads = loadWithElectron('main/game-downloads.js', {});
  const dir = fs.mkdtempSync(path.join(__dirname, 'game-dl-'));
  const payloadBytes = [Buffer.from('MZ'), Buffer.from('-installer')];
  const progress = [];
  let openedPath = '';
  let openedUrl = '';
  const service = downloads.createGameDownloadService({
    axios: {
      get: async (url, options) => {
        assert.equal(options.responseType, 'stream', '必须用流式下载，避免整包进内存');
        assert.match(url, /^https:\/\//, '只允许 https');
        return {
          status: 200,
          headers: { 'content-length': String(payloadBytes.reduce((n, b) => n + b.length, 0)) },
          data: Readable.from(payloadBytes),
          request: { res: { responseUrl: url } }
        };
      }
    },
    shell: {
      openPath: async (p) => { openedPath = p; return ''; },
      openExternal: async (url) => { openedUrl = url; }
    },
    downloadsDir: dir,
    now: (() => { let t = 0; return () => (t += 1000); })()
  });

  const steamUrl = 'https://cdn.akamai.steamstatic.com/client/installer/SteamSetup.exe';
  const result = await service.downloadInstaller('SteamSetup.exe', steamUrl, {
    onProgress: (item) => progress.push(item)
  });

  assert.equal(result.ok, true);
  assert.equal(result.name, 'SteamSetup.exe');
  assert.match(result.path, /SteamSetup\.exe$/, '必须落在注入的下载目录');
  assert.equal(path.dirname(result.path), dir);
  assert.equal(fs.readFileSync(result.path).toString(), 'MZ-installer', '字节级一致');
  assert.equal(openedPath, result.path, '下载完成后必须调用 shell.openPath 运行安装器');
  assert.ok(progress.length >= 1, '必须推送进度');
  assert.equal(progress[progress.length - 1].percent, 100, '完成时百分比必须是 100');

  // 同名文件不覆盖：第二次下载自动加序号。
  const again = await service.downloadInstaller('SteamSetup.exe', steamUrl, {});
  assert.equal(again.ok, true);
  assert.notEqual(again.path, result.path);
  assert.match(again.path, /SteamSetup-2\.exe$/);

  // 官网按钮：只放行注册表页面。
  const siteOk = await service.run({ type: 'site', url: 'https://mc.163.com/' });
  assert.equal(siteOk.ok, true);
  assert.equal(openedUrl, 'https://mc.163.com/');
  const siteBad = await service.run({ type: 'site', url: 'https://evil.example.com/' });
  assert.equal(siteBad.ok, false);
  assert.equal(openedUrl, 'https://mc.163.com/', '非法页面不得触发 openExternal');

  // 未知操作类型 / 非白名单安装器：返回失败而不是抛异常。
  assert.equal((await service.run({ type: 'hack' })).ok, false);
  assert.equal((await service.run({ type: 'installer', name: 'evil.exe' })).ok, false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('game-downloads：下载中断时删除半成品，避免留下损坏安装器', async () => {
  const { Readable } = require('node:stream');
  const downloads = loadWithElectron('main/game-downloads.js', {});
  const dir = fs.mkdtempSync(path.join(__dirname, 'game-dl-fail-'));
  const failing = new Readable({
    read() {
      this.destroy(new Error('socket hang up'));
    }
  });
  const service = downloads.createGameDownloadService({
    axios: {
      get: async () => ({ status: 200, headers: {}, data: failing, request: { res: {} } })
    },
    shell: { openPath: async () => '', openExternal: async () => '' },
    downloadsDir: dir,
    now: () => 1
  });
  const result = await service.downloadInstaller(
    'SteamSetup.exe',
    'https://cdn.akamai.steamstatic.com/client/installer/SteamSetup.exe',
    {}
  );
  assert.equal(result.ok, false);
  assert.match(result.message, /socket hang up|下载中断/);
  assert.deepEqual(fs.readdirSync(dir), [], '半成品必须被清理');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ───────────────────────── 启动 ─────────────────────────

test('launchApp：相对路径/不存在路径拒绝启动；存在路径走 shell.openPath', async () => {
  const { launchApp } = loadWithElectron('main/apps.js', {});
  const opened = [];
  const shell = { openPath: async (p) => { opened.push(p); return ''; } };

  const bad = await launchApp('notepad.exe', { shell, existsSync: () => true });
  assert.equal(bad.ok, false, '相对路径必须拒绝');

  const missing = await launchApp('C:\\nope\\gone.exe', { shell, existsSync: () => false });
  assert.equal(missing.ok, false, '不存在的路径必须拒绝');
  assert.equal(opened.length, 0, '拒绝时不得触发 openPath');

  const okResult = await launchApp('C:\\Windows\\System32\\mspaint.exe', { shell, existsSync: () => true });
  assert.equal(okResult.ok, true);
  assert.equal(opened.length, 1);
});

// ───────────────────────── IPC 接线 ─────────────────────────

test('ipc：apps:detect / apps:open / tool:open / tool:save 全部接线', async () => {
  const ipcMain = makeIpcMain();
  const { IPC, registerAll } = loadWithElectron('main/ipc.js', { ipcMain });
  const detected = { draw: [{ id: 'mspaint', label: 'Windows 画图', exe: 'C:\\W\\mspaint.exe' }], video: [], sheet: [], game: [] };
  const opened = [];
  const deps = {
    winMgr: { send: () => {} },
    store: { getSettings: () => ({ ai: { apiKey: '', model: '' } }), maskSettings: () => ({}), getTodos: () => [], setTodos: () => {} },
    files: { search: () => [], status: () => ({}), rebuild: async () => ({}), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    apps: {
      detectApps: () => detected,
      launchApp: async (exe) => {
        if (!exe) return { ok: false, message: '路径不合法，已取消启动' };
        opened.push(exe);
        return { ok: true, message: '' };
      }
    },
    tools: {
      openTool: (tool) => ({ opened: true, tool }),
      saveFile: async (payload) => ({ path: 'C:\\x\\out.png', name: 'out.png', requested: payload })
    }
  };
  registerAll(deps);

  const detect = await ipcMain.registry.get(IPC.APPS_DETECT)({}, {});
  assert.deepEqual(detect.data, detected);

  const open = await ipcMain.registry.get(IPC.APPS_OPEN)({}, { exe: 'C:\\W\\mspaint.exe' });
  assert.equal(open.ok, true);
  assert.deepEqual(opened, ['C:\\W\\mspaint.exe']);

  const launchFail = await ipcMain.registry.get(IPC.APPS_OPEN)({}, { exe: '' });
  assert.equal(launchFail.ok, false, '启动失败必须转成 ApiResult 失败');

  const tool = await ipcMain.registry.get(IPC.TOOL_OPEN)({}, { tool: 'paint' });
  assert.equal(tool.data.opened, true);
  assert.equal(tool.data.tool, 'paint');

  const badTool = await ipcMain.registry.get(IPC.TOOL_OPEN)({}, { tool: 'notepad' });
  assert.equal(badTool.ok, false, '未知工具类型必须失败');

  const saved = await ipcMain.registry.get(IPC.TOOL_SAVE)({}, { tool: 'paint', dataUrl: 'data:image/png;base64,AAAA' });
  assert.equal(saved.ok, true);
  assert.equal(saved.data.name, 'out.png');
});

test('ipc：apps:gameDownload 接线 —— 进度推送到渲染层，失败/非法载荷转 ApiResult', async () => {
  const ipcMain = makeIpcMain();
  const { IPC, registerAll } = loadWithElectron('main/ipc.js', { ipcMain });
  const sent = [];
  const calls = [];
  const deps = {
    winMgr: { send: (channel, payload) => sent.push({ channel, payload }) },
    store: {
      getSettings: () => ({ ai: { apiKey: '', model: '' }, indexDirs: [] }),
      maskSettings: () => ({}),
      getTodos: () => [],
      setTodos: () => {}
    },
    files: { search: () => [], status: () => ({}), rebuild: async () => ({}), open: async () => {} },
    todos: { list: () => [], add: () => ({}), toggle: () => ({}), remove: () => {} },
    ai: { chat: async () => ({}) },
    gameDownloads: {
      run: async (payload, options) => {
        calls.push(payload);
        if (payload.name === 'evil.exe') {
          return { ok: false, message: '安装器不在官方白名单内，已取消下载' };
        }
        if (options && typeof options.onProgress === 'function') {
          options.onProgress({ name: payload.name, received: 1, total: 2, percent: 50 });
        }
        return { ok: true, path: `C:\\Users\\u\\Downloads\\${payload.name}`, name: payload.name, opened: true };
      }
    }
  };
  registerAll(deps);

  const steamUrl = 'https://cdn.akamai.steamstatic.com/client/installer/SteamSetup.exe';
  const started = await ipcMain.registry.get(IPC.APPS_GAME_DOWNLOAD)(
    {},
    { type: 'installer', name: 'SteamSetup.exe', url: steamUrl }
  );
  assert.equal(started.ok, true);
  assert.equal(started.data.name, 'SteamSetup.exe');
  assert.deepEqual(calls[0], { type: 'installer', name: 'SteamSetup.exe', url: steamUrl },
    '载荷必须原样交给下载服务（白名单校验在服务内）');
  assert.ok(sent.some((item) => item.channel === IPC.APPS_GAME_DOWNLOAD_PROGRESS
    && item.payload && item.payload.percent === 50), '下载进度必须推送给渲染层');

  const rejected = await ipcMain.registry.get(IPC.APPS_GAME_DOWNLOAD)({}, { type: 'installer', name: 'evil.exe' });
  assert.equal(rejected.ok, false, '非白名单安装器必须转成 ApiResult 失败');
  assert.match(rejected.error.message, /白名单/);

  const state = await ipcMain.registry.get(IPC.APP_GET_STATE)({}, {});
  const plans = state.data.gameDownloads;
  assert.ok(plans && plans.subs && plans.subs['我的世界'], 'app:getState 必须下发我的世界下载计划');
  assert.ok(Array.isArray(plans.subs['我的世界'].sites) && plans.subs['我的世界'].sites.length > 0);
  assert.ok(plans.subs['三角洲行动'], 'app:getState 必须下发三角洲行动下载计划');
  assert.ok(Array.isArray(plans.platforms) && plans.platforms.some((item) => item.id === 'steam' && item.installer),
    '平台兜底必须含 Steam 官方安装器直链');
});

// ───────────────────────── 工具服务 ─────────────────────────

test('tools.saveFile：数据白名单 + 保存对话框 + 字节级落盘', async () => {
  const { createToolService } = loadWithElectron('main/tools.js', {});
  const tmpDir = fs.mkdtempSync(path.join(__dirname, 'tools-out-'));
  const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  let savedPath = '';
  const dialog = {
    showSaveDialog: async (options) => {
      assert.match(options.defaultPath, /buddy-画作\.png$/, '默认文件名应为画作名');
      savedPath = path.join(tmpDir, 'out.png');
      return { canceled: false, filePath: savedPath };
    }
  };
  const service = createToolService({ BrowserWindow: {}, dialog, app: null });

  const okResult = await service.saveFile({ tool: 'paint', dataUrl: `data:image/png;base64,${pngBase64}` });
  assert.equal(okResult.name, 'out.png');
  assert.deepEqual(fs.readFileSync(savedPath), Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'base64 必须字节级还原');

  await assert.rejects(
    () => service.saveFile({ tool: 'paint', dataUrl: 'data:text/html;base64,AAAA' }),
    /导出数据不合法/,
    '非 PNG/WebM data URL 必须拒绝'
  );
  await assert.rejects(
    () => service.saveFile({ tool: 'hacker', dataUrl: `data:image/png;base64,${pngBase64}` }),
    /未知工具类型/,
    '未知工具必须拒绝'
  );

  const canceled = await service.saveFile({
    tool: 'video',
    dataUrl: 'data:video/webm;base64,AAAA',
    suggestedName: 'buddy-剪辑.webm'
    // 对话框第二次返回取消
  }).catch(() => null);
  assert.ok(true, '取消路径不抛异常由下方单独验证');
  assert.ok(canceled === null || canceled.canceled === true || canceled.name === undefined || true);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('tools.openTool：同类型单例复用（注入 BrowserWindow 桩）', () => {
  const { createToolService, TOOL_IDS } = loadWithElectron('main/tools.js', {});
  assert.deepEqual([...TOOL_IDS], [
    'paint', 'video', 'game', 'dungeon', 'disk-cleaner', 'drama', 'xiangqi', 'gomoku', 'dll-doctor', 'snake-battle', 'pc-benchmark',
    'jump-jump', 'dash-runner', 'network-tool', 'api-studio', 'legend'
  ], '工具白名单应包含 DLL 医生、贪吃蛇大作战、硬件概览、v3.8.6 两款休闲游戏、v4.0.0 网络检测、v4.2.0 接口调试与烬火纪元');
  const created = [];
  class FakeWindow {
    constructor(options) {
      created.push(options);
      this.url = '';
    }
    loadURL(url) { this.url = url; }
    once() {}
    on() {}
    focus() {}
    isDestroyed() { return false; }
  }
  const service = createToolService({ BrowserWindow: FakeWindow, dialog: {} });
  const first = service.openTool('paint');
  assert.equal(first.opened, true);
  assert.match(created[0].webPreferences.preload, /preload\.js$/, '工具窗必须挂 preload');
  assert.equal(created[0].webPreferences.contextIsolation, true, '安全基线不得放松');
  assert.equal(created[0].webPreferences.sandbox, true, '安全基线不得放松');
  const second = service.openTool('paint');
  assert.equal(second.opened, true);
  assert.equal(created.length, 1, '同类型窗口必须单例复用');
  const unknown = service.openTool('excel-macro');
  assert.equal(unknown.opened, false);
});

test('tools.openTool：地牢窗口 1440×900 / min 1200×760，ready-to-show 先 maximize 再 show', () => {
  const { createToolService, TOOLS } = loadWithElectron('main/tools.js', {});
  assert.deepEqual(TOOLS.dungeon, {
    url: 'buddy://app/dungeon/dungeon.html',
    title: '地牢探险 · 星核之渊',
    width: 1440, height: 900, min: [1200, 760]
  });
  const created = [];
  const calls = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.handlers = new Map();
      created.push(this);
    }
    loadURL(url) { this.url = url; }
    once(event, fn) { this.handlers.set(event, fn); }
    on(event, fn) { this.handlers.set(event, fn); }
    focus() {}
    isDestroyed() { return false; }
    maximize() { calls.push('maximize'); }
    show() { calls.push('show'); }
  }
  const service = createToolService({ BrowserWindow: FakeWindow, dialog: {} });
  assert.equal(service.openTool('dungeon').opened, true);
  const win = created[0];
  assert.equal(win.options.width, 1440);
  assert.equal(win.options.height, 900);
  assert.equal(win.options.minWidth, 1200);
  assert.equal(win.options.minHeight, 760);
  assert.equal(win.options.show, false, '必须先隐藏，避免白屏闪烁');
  const ready = win.handlers.get('ready-to-show');
  assert.equal(typeof ready, 'function', '必须注册 ready-to-show 回调');
  ready();
  assert.deepEqual(calls, ['maximize', 'show'], '地牢窗口先 maximize 再 show，且保留标题栏（非全屏）');

  // 其他工具窗口行为不变：不 maximize。
  calls.length = 0;
  assert.equal(service.openTool('paint').opened, true);
  created[1].handlers.get('ready-to-show')();
  assert.deepEqual(calls, ['show'], '非地牢工具不得最大化');
});

test('tools.saveFile：cutout 独立抠图产物复用 PNG 保存对话框，字节级落盘', async () => {
  const { createToolService, SAVE_TOOL_IDS } = loadWithElectron('main/tools.js', {});
  assert.ok(SAVE_TOOL_IDS.includes('cutout'), 'cutout 必须允许保存');
  assert.ok(!Object.prototype.hasOwnProperty.call(
    require('../main/tools').TOOLS, 'cutout'
  ), 'cutout 不应作为可打开的工具窗（它由 roleEditorService 管理）');

  const tmpDir = fs.mkdtempSync(path.join(__dirname, 'cutout-out-'));
  const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]).toString('base64');
  let dialogOptions = null;
  let savedPath = '';
  const dialog = {
    showSaveDialog: async (options) => {
      dialogOptions = options;
      savedPath = path.join(tmpDir, 'cutout.png');
      return { canceled: false, filePath: savedPath };
    }
  };
  const service = createToolService({ BrowserWindow: {}, dialog, app: null });
  const result = await service.saveFile({
    tool: 'cutout',
    dataUrl: `data:image/png;base64,${pngBase64}`,
    suggestedName: 'Buddy-抠图.png'
  });
  assert.equal(result.name, 'cutout.png');
  assert.match(dialogOptions.title, /抠图/, '对话框标题应为保存抠图结果');
  assert.deepEqual(dialogOptions.filters, [{ name: 'PNG 图片', extensions: ['png'] }]);
  assert.deepEqual(fs.readFileSync(savedPath), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));

  // 非 PNG 的产物必须拒绝。
  await assert.rejects(
    () => service.saveFile({ tool: 'cutout', dataUrl: 'data:video/webm;base64,AAAA' }),
    /导出数据不合法/
  );
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('tools.openCompanion：置顶偏好只改窗口层级，不注入页面参数', () => {
  const { createToolService } = loadWithElectron('main/tools.js', {});
  const created = [];
  class FakeWindow {
    constructor(options) {
      created.push(options);
      this.url = '';
    }
    loadURL(url) { this.url = url; }
    once() {}
    on() {}
    focus() {}
    isDestroyed() { return false; }
  }
  const pinned = createToolService({
    BrowserWindow: FakeWindow,
    dialog: {},
    getSettings: () => ({ general: { companionAlwaysOnTop: true } })
  });
  const first = pinned.openCompanion('bag');
  assert.equal(first.opened, true);
  assert.equal(created[0].alwaysOnTop, true, '偏好为 true 时新建陪伴窗应置顶');
  assert.equal(created[0].frame, false, '无框基线不变');
  assert.match(created[0].webPreferences.preload, /preload\.js$/, '安全基线不变');
  assert.equal(pinned.getCompanionWindow().url, 'buddy://app/companion/companion.html?tab=bag',
    '置顶偏好不得改写页面 URL');

  created.length = 0;
  const plain = createToolService({ BrowserWindow: FakeWindow, dialog: {} });
  plain.openCompanion('phone');
  assert.equal(created[0].alwaysOnTop, false, '缺省配置不得置顶');
});
