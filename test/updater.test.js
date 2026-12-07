'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  createUpdaterService, parseManifest, parseVersion, compareVersions
} = require('../main/updater');

const ROOT = path.resolve(__dirname, '..');

/** 构造一个「更新目录 + 用户数据目录」的临时环境。 */
function setup(options = {}) {
  const root = fs.mkdtempSync(path.join(ROOT, 'test-updater-'));
  const updateDir = path.join(root, 'updates');
  const userDataDir = path.join(root, 'user-data');
  fs.mkdirSync(updateDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  const events = [];
  const spawned = [];
  const svc = createUpdaterService({
    userDataDir,
    currentVersion: options.currentVersion || '3.7.1',
    emit: (channel, payload) => events.push({ channel, payload }),
    spawn: (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { unref() {} }; },
    getUpdateDir: () => (options.updateDir === undefined ? updateDir : options.updateDir)
  });
  return { root, updateDir, userDataDir, events, spawned, svc };
}

/** 写一个真实可校验的安装包 + latest.yml。 */
function publish(updateDir, { version = '3.8.0', name = 'WorkBuddy Desktop Pet Setup.exe', bytes = 'fake-installer-bytes', size, sha512 } = {}) {
  const file = path.join(updateDir, name);
  fs.writeFileSync(file, bytes);
  const realSize = size === undefined ? Buffer.byteLength(bytes) : size;
  const realSha = sha512 === undefined ? crypto.createHash('sha512').update(bytes).digest('base64') : sha512;
  fs.writeFileSync(
    path.join(updateDir, 'latest.yml'),
    `version: ${version}\npath: ${name}\nsha512: ${realSha}\nsize: ${realSize}\nreleaseDate: '2026-12-05T00:00:00.000Z'\n`
  );
  return { file, size: realSize, sha512: realSha };
}

/** 记录更新目录的完整快照，用于证明「源目录只读」。 */
function snapshot(dir) {
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    out[name] = { size: st.size, mtimeMs: st.mtimeMs };
  }
  return out;
}

// ───────────────────────── 版本比较 ─────────────────────────

test('版本比较：语义化比较正确，非法版本返回 0', () => {
  assert.equal(compareVersions('3.8.0', '3.7.1'), 1);
  assert.equal(compareVersions('3.7.1', '3.8.0'), -1);
  assert.equal(compareVersions('3.7.1', '3.7.1'), 0);
  assert.equal(compareVersions('3.10.0', '3.9.0'), 1, '必须按数字比较，3.10 > 3.9');
  assert.equal(compareVersions('2.0.0', '10.0.0'), -1);
  assert.equal(compareVersions('abc', '1.0.0'), 0, '非法版本不得抛错');
  assert.equal(parseVersion('1.2'), null);
  assert.equal(parseVersion('1.2.3.4'), null);
  assert.deepEqual(parseVersion('3.7.1'), [3, 7, 1]);
});

// ───────────────────────── 清单解析 ─────────────────────────

test('清单解析：正常清单可解析', () => {
  const m = parseManifest("version: 3.8.0\npath: Setup.exe\nsha512: abc123==\nsize: 12345\nreleaseDate: '2026-12-05'\n");
  assert.equal(m.version, '3.8.0');
  assert.equal(m.path, 'Setup.exe');
  assert.equal(m.sha512, 'abc123==');
  assert.equal(m.size, 12345);
});

test('清单解析：缺字段 / 格式非法必须拒绝', () => {
  assert.throws(() => parseManifest('path: Setup.exe\nsha512: x\nsize: 1\n'), /缺少 version/);
  assert.throws(() => parseManifest('version: 3.8.0\nsha512: x\nsize: 1\n'), /缺少 path/);
  assert.throws(() => parseManifest('version: 3.8.0\npath: Setup.exe\nsize: 1\n'), /缺少 sha512/);
  assert.throws(() => parseManifest('version: 3.8.0\npath: Setup.exe\nsha512: x\n'), /size/);
  assert.throws(() => parseManifest('version: 3.8\npath: Setup.exe\nsha512: x\nsize: 1\n'), /版本号格式非法/);
});

test('清单解析：path 必须是纯 .exe 文件名（防目录穿越与任意文件）', () => {
  const base = 'version: 3.8.0\nsha512: abc==\nsize: 10\n';
  assert.throws(() => parseManifest(`${base}path: ../../evil.exe\n`), /纯文件名/);
  assert.throws(() => parseManifest(`${base}path: C:\\Windows\\System32\\evil.exe\n`), /纯文件名/);
  assert.throws(() => parseManifest(`${base}path: sub/dir/setup.exe\n`), /纯文件名/);
  assert.throws(() => parseManifest(`${base}path: setup.bat\n`), /\.exe/);
  // 纯文件名 + .exe 是唯一合法形态，必须放行
  assert.equal(parseManifest(`${base}path: setup.exe\n`).path, 'setup.exe');
});

test('清单解析：超大安装包必须拒绝（防异常大文件）', () => {
  assert.throws(
    () => parseManifest('version: 3.8.0\npath: Setup.exe\nsha512: abc==\nsize: 999999999999\n'),
    /上限/
  );
});

// ───────────────────────── 目录归一化 ─────────────────────────

test('目录归一化：只接受本地绝对路径 / UNC / file://，其余拒绝', () => {
  const { svc, root } = setup();
  try {
    assert.equal(svc.normalizeDir('C:\\updates'), path.normalize('C:\\updates'));
    assert.equal(svc.normalizeDir('"C:\\my updates"'), path.normalize('C:\\my updates'), '应容忍用户复制路径时带的引号');
    assert.equal(svc.normalizeDir('\\\\NAS\\share\\updates'), path.normalize('\\\\NAS\\share\\updates'));
    assert.equal(svc.normalizeDir('file:///C:/updates'), path.normalize('C:\\updates'));
    assert.equal(svc.normalizeDir(''), '');
    assert.equal(svc.normalizeDir('updates'), '', '相对路径必须拒绝');
    assert.equal(svc.normalizeDir('http://example.com/updates'), '', '不允许 http（本服务不联网）');
    assert.equal(svc.normalizeDir('https://example.com/updates'), '', '不允许 https');
    assert.equal(svc.normalizeDir('file://server/share'), '', '非 localhost 的 file:// 主机必须拒绝');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ───────────────────────── 检查流程 ─────────────────────────

test('检查：未配置目录 / 目录为空 / 清单指向的包不存在都不报错', async () => {
  const a = setup({ updateDir: '' });
  try {
    const r = await a.svc.check();
    assert.equal(r.status, 'idle');
    assert.match(r.error, /未配置更新目录/);
  } finally { fs.rmSync(a.root, { recursive: true, force: true }); }

  const b = setup();
  try {
    const r = await b.svc.check();
    assert.equal(r.status, 'idle', '空目录应安静返回，不该是 error');
  } finally { fs.rmSync(b.root, { recursive: true, force: true }); }

  const c = setup();
  try {
    fs.writeFileSync(path.join(c.updateDir, 'latest.yml'),
      'version: 3.8.0\npath: Missing.exe\nsha512: abc==\nsize: 10\n');
    const r = await c.svc.check();
    assert.equal(r.status, 'idle');
    assert.match(r.error, /安装包不存在/);
  } finally { fs.rmSync(c.root, { recursive: true, force: true }); }
});

test('检查：发现更新版本 / 已是最新 / 同版本都要正确区分', async () => {
  const a = setup({ currentVersion: '3.7.1' });
  try {
    publish(a.updateDir, { version: '3.8.0' });
    const r = await a.svc.check();
    assert.equal(r.status, 'available');
    assert.equal(r.manifest.version, '3.8.0');
  } finally { fs.rmSync(a.root, { recursive: true, force: true }); }

  const b = setup({ currentVersion: '3.8.0' });
  try {
    publish(b.updateDir, { version: '3.8.0' });
    assert.equal((await b.svc.check()).status, 'idle', '同版本不算更新');
  } finally { fs.rmSync(b.root, { recursive: true, force: true }); }

  const c = setup({ currentVersion: '3.9.0' });
  try {
    publish(c.updateDir, { version: '3.8.0' });
    assert.equal((await c.svc.check()).status, 'idle', '更新目录比本机旧不算更新');
  } finally { fs.rmSync(c.root, { recursive: true, force: true }); }
});

test('检查：安装包大小与清单不符必须判为错误（防传了一半的包）', async () => {
  const { svc, root, updateDir } = setup();
  try {
    publish(updateDir, { size: 999999 });
    const r = await svc.check();
    assert.equal(r.status, 'error');
    assert.match(r.error, /大小与清单不符/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ───────────────────────── 下载与校验 ─────────────────────────

test('下载：正常包复制到暂存区并通过校验', async () => {
  const { svc, root, updateDir, userDataDir } = setup();
  try {
    const pub = publish(updateDir, { version: '3.8.0' });
    const r = await svc.checkAndDownload();
    assert.equal(r.status, 'ready');
    const local = path.join(userDataDir, 'updater', 'WorkBuddy Desktop Pet Setup.exe');
    assert.ok(fs.existsSync(local), '安装包必须落在用户数据目录的 updater/ 下');
    assert.equal(fs.statSync(local).size, pub.size);
    // 暂存区不应留下 .partial 半成品
    assert.ok(!fs.readdirSync(path.join(userDataDir, 'updater')).some((n) => n.endsWith('.partial')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('下载：SHA-512 不符必须丢弃半成品，绝不留下损坏的包', async () => {
  const { svc, root, updateDir, userDataDir } = setup();
  try {
    publish(updateDir, { version: '3.8.0', sha512: crypto.createHash('sha512').update('other').digest('base64') });
    const r = await svc.checkAndDownload();
    assert.equal(r.status, 'error');
    assert.match(r.error, /校验失败/);
    const staging = path.join(userDataDir, 'updater');
    const left = fs.existsSync(staging) ? fs.readdirSync(staging) : [];
    assert.deepEqual(left.filter((n) => n.includes('Setup')), [], '校验失败必须删除半成品');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('下载：源目录必须保持只读（不写入、不改名、不删除）', async () => {
  const { svc, root, updateDir } = setup();
  try {
    publish(updateDir, { version: '3.8.0' });
    const before = snapshot(updateDir);
    await svc.checkAndDownload();
    const after = snapshot(updateDir);
    assert.deepEqual(Object.keys(after), Object.keys(before), '源目录文件集合不得变化');
    for (const name of Object.keys(before)) {
      assert.equal(after[name].size, before[name].size, `${name} 大小不得变化`);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ───────────────────────── 安装 ─────────────────────────

test('安装：未就绪时拒绝；就绪后以 /S 静默启动安装器', async () => {
  const { svc, root, updateDir, spawned } = setup();
  try {
    assert.equal(svc.installAndRestart().ok, false, '未下载时不得安装');

    publish(updateDir, { version: '3.8.0' });
    await svc.checkAndDownload();
    const r = svc.installAndRestart();
    assert.equal(r.ok, true);
    assert.equal(spawned.length, 1);
    assert.deepEqual(spawned[0].args, ['/S'], '必须静默安装');
    assert.equal(spawned[0].opts.detached, true, '安装器必须脱离本进程');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('安装：spawn 抛错必须转为 error 状态而不是崩溃', async () => {
  const root = fs.mkdtempSync(path.join(ROOT, 'test-updater-'));
  try {
    const updateDir = path.join(root, 'updates');
    const userDataDir = path.join(root, 'user-data');
    fs.mkdirSync(updateDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    publish(updateDir, { version: '3.8.0' });
    const svc = createUpdaterService({
      userDataDir,
      currentVersion: '3.7.1',
      getUpdateDir: () => updateDir,
      spawn: () => { throw new Error('EACCES'); }
    });
    await svc.checkAndDownload();
    const r = svc.installAndRestart();
    assert.equal(r.ok, false);
    assert.match(r.error, /EACCES/);
    assert.equal(svc.getState().status, 'error');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('自动更新：发现新版弹提醒，校验完成后倒计时自动静默安装', async () => {
  const { svc, root, updateDir, spawned, events } = setup();
  let notices = 0;
  // 用独立实例注入倒计时与提醒回调，避免影响其它用例。
  const auto = createUpdaterService({
    userDataDir: path.join(root, 'user-data'),
    currentVersion: '3.7.1',
    getUpdateDir: () => updateDir,
    autoInstallDelayMs: 20,
    emit: (channel, payload) => events.push({ channel, payload }),
    spawn: (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { unref() {} }; },
    onNotice: () => { notices += 1; }
  });
  try {
    publish(updateDir, { version: '3.8.0' });
    const ready = await auto.checkAndDownload({ autoInstall: true });
    assert.equal(ready.status, 'ready');
    assert.equal(notices, 1, '发现新版必须弹提醒');
    assert.ok(ready.autoInstallAt > Date.now(), '必须设置自动安装时间');
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(spawned.length, 1, '倒计时结束必须自动启动安装器');
    assert.equal(auto.getState().status, 'installing');
  } finally {
    auto.cancelAutoInstall();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('自动更新：点稍后安装必须取消倒计时但保留安装包', async () => {
  const { svc, root, updateDir, spawned } = setup();
  try {
    publish(updateDir, { version: '3.8.0' });
    await svc.checkAndDownload({ autoInstall: true });
    const cancelled = svc.cancelAutoInstall();
    assert.equal(cancelled.status, 'ready');
    assert.equal(cancelled.autoInstallAt, 0);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(spawned.length, 0, '取消后不得自动安装');
    assert.equal(svc.installAndRestart().ok, true, '仍允许用户手动安装');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('状态推送：每次状态变化都要发 updater:event', async () => {
  const { svc, root, updateDir, events } = setup();
  try {
    publish(updateDir, { version: '3.8.0' });
    await svc.checkAndDownload();
    const statuses = events.map((e) => e.payload.status);
    assert.ok(events.every((e) => e.channel === 'updater:event'));
    assert.ok(statuses.includes('checking'), '应推送 checking');
    assert.ok(statuses.includes('available'), '应推送 available');
    assert.ok(statuses.includes('downloading'), '应推送 downloading');
    assert.ok(statuses.includes('ready'), '应推送 ready');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ───────────────────────── 网址模式（GitHub Releases 等） ─────────────────────────

/** 构造一个只认固定 URL 的假 fetch。 */
function fakeFetch(routes) {
  return async (url) => {
    const key = String(url);
    const route = routes[key];
    if (!route) throw new Error(`未注册的请求：${key}`);
    if (route.throw) throw new Error(route.throw);
    const body = Buffer.from(route.body || '');
    return {
      ok: route.status ? route.status >= 200 && route.status < 300 : true,
      status: route.status || 200,
      headers: { get: (name) => (String(name).toLowerCase() === 'content-length' ? String(body.length) : null) },
      body: null,
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)
    };
  };
}

test('网址模式：清单地址只允许 http/https 且不得带凭据', () => {
  const { svc, root } = setup();
  try {
    assert.equal(svc.normalizeManifestUrl('https://github.com/o/r/releases/latest/download/latest.yml'),
      'https://github.com/o/r/releases/latest/download/latest.yml');
    assert.equal(svc.normalizeManifestUrl('http://192.168.1.10:8080/latest.yml'), 'http://192.168.1.10:8080/latest.yml');
    assert.equal(svc.normalizeManifestUrl('ftp://x/latest.yml'), null);
    assert.equal(svc.normalizeManifestUrl('C://updates'), null, '目录路径不是网址');
    assert.equal(svc.normalizeManifestUrl('https://user:pass@github.com/x'), null, '不得带账号密码');
    assert.equal(svc.normalizeManifestUrl(''), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('网址模式：GitHub Releases 完整流程（检查 → 下载 → 校验）', async () => {
  const root = fs.mkdtempSync(path.join(ROOT, 'test-updater-'));
  try {
    const userDataDir = path.join(root, 'user-data');
    fs.mkdirSync(userDataDir, { recursive: true });
    const bytes = 'installer-from-github';
    const sha = crypto.createHash('sha512').update(bytes).digest('base64');
    const manifestUrl = 'https://github.com/owner/repo/releases/latest/download/latest.yml';
    const installerUrl = 'https://github.com/owner/repo/releases/latest/download/WorkBuddy%20Desktop%20Pet%20Setup.exe';
    const svc = createUpdaterService({
      userDataDir,
      currentVersion: '3.7.1',
      getUpdateUrl: () => manifestUrl,
      getUpdateDir: () => '',
      fetch: fakeFetch({
        [manifestUrl]: { body: `version: 3.8.0\npath: WorkBuddy Desktop Pet Setup.exe\nsha512: ${sha}\nsize: ${Buffer.byteLength(bytes)}\n` },
        [installerUrl]: { body: bytes }
      })
    });

    const checked = await svc.check();
    assert.equal(checked.status, 'available');
    assert.equal(checked.mode, 'url');
    assert.equal(checked.manifest.version, '3.8.0');
    assert.equal(checked.sourceUrl, installerUrl, '安装包地址必须由清单地址 + path 解析');

    const done = await svc.checkAndDownload();
    assert.equal(done.status, 'ready');
    const local = path.join(userDataDir, 'updater', 'WorkBuddy Desktop Pet Setup.exe');
    assert.ok(fs.existsSync(local));
    assert.equal(fs.readFileSync(local, 'utf8'), bytes);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('网址模式：清单 404 / 网络异常必须转成 error，不崩溃', async () => {
  const root = fs.mkdtempSync(path.join(ROOT, 'test-updater-'));
  try {
    const userDataDir = path.join(root, 'user-data');
    fs.mkdirSync(userDataDir, { recursive: true });
    const url = 'https://github.com/o/r/releases/latest/download/latest.yml';

    const notFound = createUpdaterService({
      userDataDir, currentVersion: '3.7.1', getUpdateUrl: () => url,
      fetch: fakeFetch({ [url]: { status: 404, body: 'Not Found' } })
    });
    const a = await notFound.check();
    assert.equal(a.status, 'error');
    // v3.7.4：不再裸露原始 HTTP 串，要点明「地址可能写错」这个最常见的原因。
    assert.match(a.error, /HTTP 404/);
    assert.match(a.error, /地址/);

    const offline = createUpdaterService({
      userDataDir, currentVersion: '3.7.1', getUpdateUrl: () => url,
      fetch: fakeFetch({ [url]: { throw: 'fetch failed' } })
    });
    const b = await offline.check();
    assert.equal(b.status, 'error');
    // v3.7.4：英文原始串「fetch failed」必须翻译成中文，否则用户看不懂该做什么。
    assert.match(b.error, /无法连接更新源/);
    assert.doesNotMatch(b.error, /fetch failed/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('网址模式：下载内容被篡改（sha512 不符）必须丢弃', async () => {
  const root = fs.mkdtempSync(path.join(ROOT, 'test-updater-'));
  try {
    const userDataDir = path.join(root, 'user-data');
    fs.mkdirSync(userDataDir, { recursive: true });
    const goodSha = crypto.createHash('sha512').update('original').digest('base64');
    const manifestUrl = 'https://github.com/o/r/releases/latest/download/latest.yml';
    const installerUrl = 'https://github.com/o/r/releases/latest/download/Setup.exe';
    const tampered = 'tampered!!'; // 与清单声明的 8 字节不同
    const svc = createUpdaterService({
      userDataDir, currentVersion: '3.7.1', getUpdateUrl: () => manifestUrl,
      fetch: fakeFetch({
        [manifestUrl]: { body: `version: 3.8.0\npath: Setup.exe\nsha512: ${goodSha}\nsize: ${Buffer.byteLength(tampered)}\n` },
        [installerUrl]: { body: tampered }
      })
    });
    const r = await svc.checkAndDownload();
    assert.equal(r.status, 'error');
    assert.match(r.error, /校验失败/);
    const staging = path.join(userDataDir, 'updater');
    const left = fs.existsSync(staging) ? fs.readdirSync(staging) : [];
    assert.deepEqual(left, [], '校验失败后不得留下任何文件（含 .partial）');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('网址优先于目录：两个都配时必须走网址', async () => {
  const root = fs.mkdtempSync(path.join(ROOT, 'test-updater-'));
  try {
    const updateDir = path.join(root, 'updates');
    const userDataDir = path.join(root, 'user-data');
    fs.mkdirSync(updateDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    publish(updateDir, { version: '3.9.0' }); // 目录里是 3.9.0
    const url = 'https://github.com/o/r/releases/latest/download/latest.yml';
    const svc = createUpdaterService({
      userDataDir, currentVersion: '3.7.1',
      getUpdateDir: () => updateDir,
      getUpdateUrl: () => url,
      fetch: fakeFetch({ [url]: { body: 'version: 3.8.0\npath: Setup.exe\nsha512: abc==\nsize: 10\n' } })
    });
    const r = await svc.check();
    assert.equal(r.mode, 'url', '网址必须优先');
    assert.equal(r.manifest.version, '3.8.0', '应取网址里的版本，不是目录里的 3.9.0');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
