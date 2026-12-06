'use strict';

/**
 * v3.8.1：商城漫剧一键下载 + 手机桌面自定义快捷方式。
 * 下载链路全部由 fetch / run 桩接管，只写隔离临时目录，零网络、零真实进程调用。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  createStoreDownloadService,
  pickWindowsAsset,
  findExecutable,
  safeVersion,
  psQuote,
  REPO_API
} = require('../main/store-download');
const { createCompanionService, normalizeState } = require('../main/companion');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function response(body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  return {
    ok: true,
    status: 200,
    headers: { get: () => 0 },
    arrayBuffer: async () => buf
  };
}

const ASSET_NAME = 'ApexDrama-1.8.0-windows-x64.zip';
const DOWNLOAD_URL = `https://github.com/Sxuan-Coder/open-apex-drama/releases/download/v1.8.0/${ASSET_NAME}`;

function releaseJson(bytes, sha256) {
  return JSON.stringify({
    tag_name: 'v1.8.0',
    name: 'ApexDrama v1.8.0',
    assets: [
      { name: 'ApexDrama-1.8.0-macos-universal.zip', browser_download_url: 'https://github.com/Sxuan-Coder/open-apex-drama/releases/download/v1.8.0/ApexDrama-1.8.0-macos-universal.zip', size: 46819099, digest: 'sha256:' + 'a'.repeat(64) },
      { name: ASSET_NAME, browser_download_url: DOWNLOAD_URL, size: bytes.length, digest: `sha256:${sha256}` }
    ]
  });
}

test('发布清单解析：只挑固定仓库的 Windows x64 zip，校验 sha256 与大小', async () => {
  const bytes = Buffer.alloc(2 * 1024 * 1024 + 1, 7);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  const meta = pickWindowsAsset(JSON.parse(releaseJson(bytes, sha)));
  assert.equal(meta.version, '1.8.0');
  assert.equal(meta.fileName, ASSET_NAME);
  assert.equal(meta.url, DOWNLOAD_URL);
  assert.equal(meta.sha256, sha);
  assert.equal(meta.size, bytes.length);

  assert.throws(() => pickWindowsAsset(null), /有效的发布信息/);
  assert.throws(() => pickWindowsAsset({ tag_name: 'v1.8.0' }), /Windows x64/);
  assert.throws(() => pickWindowsAsset({
    tag_name: 'v1.8.0',
    assets: [{ name: ASSET_NAME, browser_download_url: 'https://evil.example.com/x.zip', size: bytes.length, digest: 'sha256:' + sha }]
  }), /Windows x64/, '非官方仓库直链不能被选中');
});

test('版本与 PowerShell 路径转义：拒绝路径穿越，单引号翻倍', () => {
  assert.equal(safeVersion('v1.8.0'), '1.8.0');
  assert.equal(safeVersion('../../etc/passwd'), '');
  assert.equal(safeVersion(''), '');
  assert.equal(psQuote("C:\\a'b\\x.zip"), "'C:\\a''b\\x.zip'");
});

test('findExecutable：限制深度与数量，优先 ApexDrama.exe', () => {
  const dir = tmpDir('store-find-');
  fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'nested', 'Other.exe'), 'x');
  fs.writeFileSync(path.join(dir, 'nested', 'ApexDrama.exe'), 'x');
  assert.equal(findExecutable(dir, fs, path), path.join(dir, 'nested', 'ApexDrama.exe'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('漫剧一键下载：校验 sha256 → 解压 → 返回 exe 路径，失败不留半成品', async () => {
  const root = tmpDir('store-download-');
  const baseDir = path.join(root, 'store-apps');
  const zipBytes = Buffer.alloc(1024 * 1024 + 24, 7);
  const sha = crypto.createHash('sha256').update(zipBytes).digest('hex');
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url === REPO_API) return response(releaseJson(zipBytes, sha));
    if (url === DOWNLOAD_URL) return response(zipBytes);
    throw new Error(`意外地址：${url}`);
  };
  let unpackedDir = '';
  const run = async (command, args) => {
    const script = args.find((item) => String(item).includes('Expand-Archive')) || '';
    assert.equal(command, 'powershell.exe');
    assert.match(script, /Expand-Archive -LiteralPath/);
    assert.match(script, /-Force/);
    const match = script.match(/-DestinationPath '([^']+)'/);
    unpackedDir = match[1];
    fs.mkdirSync(path.join(unpackedDir, 'ApexDrama-win'), { recursive: true });
    fs.writeFileSync(path.join(unpackedDir, 'ApexDrama-win', 'ApexDrama.exe'), 'exe');
    return { code: 0, stdout: '', stderr: '' };
  };
  const svc = createStoreDownloadService({ platform: 'win32', baseDir, fetch: fetchImpl, run });
  const result = await svc.install();
  assert.equal(result.version, '1.8.0');
  assert.equal(result.exePath, path.join(baseDir, 'apex-drama-1.8.0', 'ApexDrama-win', 'ApexDrama.exe'));
  assert.ok(fs.existsSync(result.exePath), '主程序必须落在正式目录');
  assert.equal(fs.existsSync(path.join(baseDir, '.staging', ASSET_NAME)), false, '临时压缩包应被清理');
  assert.deepEqual(calls, [REPO_API, DOWNLOAD_URL]);

  // sha256 不符：不得解压、不得留下正式目录。
  const root2 = tmpDir('store-download-bad-');
  const base2 = path.join(root2, 'store-apps');
  let extracted = false;
  const bad = createStoreDownloadService({
    platform: 'win32', baseDir: base2,
    fetch: async (url) => url === REPO_API
      ? response(releaseJson(zipBytes, '0'.repeat(64)))
      : response(zipBytes),
    run: async () => { extracted = true; return { code: 0, stdout: '', stderr: '' }; }
  });
  await assert.rejects(() => bad.install(), /校验失败/);
  assert.equal(extracted, false, '校验失败时绝不能解压');
  assert.equal(fs.existsSync(path.join(base2, 'apex-drama-1.8.0')), false);

  // 非 Windows 直接拒绝，不发任何请求。
  let network = false;
  const unsupported = createStoreDownloadService({
    platform: 'darwin', baseDir: base2,
    fetch: async () => { network = true; return response(''); }
  });
  await assert.rejects(() => unsupported.install(), (error) => error.code === 'E_UNSUPPORTED');
  assert.equal(network, false);

  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(root2, { recursive: true, force: true });
});

test('桌面快捷方式：添加 / 落槽 / 持久化 / 移动 / 打开路径 / 移除', () => {
  const dir = tmpDir('shortcut-state-');
  const svc = createCompanionService({ dir, now: () => 123456 });
  const target = 'D:\\Apps\\My Player\\player.exe';
  const added = svc.addShortcut({ name: '我的播放器', target });
  assert.equal(added.appId.startsWith('shortcut-'), true);
  assert.ok(Number.isInteger(added.slot));
  assert.equal(svc.shortcutTarget(added.appId), target);

  const s = svc.state();
  const shortcutApp = s.phone.apps.find((app) => app.id === added.appId);
  assert.equal(shortcutApp.kind, 'shortcut');
  assert.equal(shortcutApp.target, target);
  assert.equal(s.phone.slots[added.appId], added.slot);
  assert.equal(s.phone.shortcuts.length, 1);

  // 重新读取（模拟重启）后仍在，且能移动 / 覆盖目标路径 / 移除。
  const reloaded = createCompanionService({ dir, now: () => 123456 });
  assert.equal(reloaded.shortcutTarget(added.appId), target);
  reloaded.moveApp(added.appId, 0);
  assert.equal(reloaded.state().phone.slots[added.appId], 0);
  reloaded.addShortcut({ id: added.appId, name: '我的播放器', target: 'D:\\Apps\\New\\player.exe' });
  assert.equal(reloaded.shortcutTarget(added.appId), 'D:\\Apps\\New\\player.exe');
  assert.equal(reloaded.state().phone.shortcuts.length, 1, '同 id 覆盖不应重复添加');
  reloaded.removeApp(added.appId);
  assert.equal(reloaded.shortcutTarget(added.appId), '');
  assert.equal(reloaded.state().phone.slots[added.appId], undefined);

  // 非法目标一律拒绝（脚本、相对路径、网络路径、超长）。
  for (const bad of ['C:\\Windows\\System32\\cmd.bat', 'player.exe', '\\\\server\\share\\a.exe', 'C:\\a.exe\ncalc']) {
    assert.throws(() => svc.addShortcut({ name: '坏快捷方式', target: bad }), /Windows 可执行程序/);
  }

  // 坏档归一化：非法快捷方式直接丢弃，不污染槽位。
  const normalized = normalizeState({
    phone: {
      shortcuts: [
        { id: 'shortcut-ok', name: 'OK', target: 'C:\\Apps\\ok.exe' },
        { id: 'shortcut-bad', name: 'Bad', target: 'javascript:alert(1)' },
        { id: '../bad', name: 'Bad2', target: 'C:\\Apps\\ok.exe' }
      ],
      slots: { 'shortcut-ok': 5, 'shortcut-bad': 6 }
    }
  });
  assert.equal(normalized.phone.shortcuts.length, 1);
  assert.equal(normalized.phone.shortcuts[0].id, 'shortcut-ok');
  assert.equal(normalized.phone.slots['shortcut-bad'], undefined);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('静态契约：商城一键下载入口、桌面添加快捷方式、IPC 动作白名单齐备', () => {
  const ipc = read('main/ipc.js');
  const html = read('renderer/companion/companion.html');
  const js = read('renderer/companion/companion.js');
  const companion = read('main/companion.js');

  for (const action of ['appDownload', 'shortcutPick', 'shortcutAdd', 'shortcutOpen']) {
    assert.ok(ipc.includes(`case '${action}':`), `companion:action 缺少 ${action}`);
  }
  assert.ok(ipc.includes("createStoreDownloadService"));
  assert.ok(companion.includes("SHORTCUT_DRAMA_ID = 'shortcut-drama'"));
  assert.ok(html.includes('id="store-local-add"') && html.includes('id="ctx-empty"'));
  assert.ok(html.includes('id="ctx-add-shortcut"'));
  assert.ok(js.includes("act('shortcutPick')") && js.includes("act('shortcutAdd'"));
  assert.ok(js.includes("act('shortcutOpen'") && js.includes("act('appDownload'"));
  assert.ok(js.includes("app.kind === 'shortcut'"));
  assert.ok(!/ipcRenderer/.test(js));
});
