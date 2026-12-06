'use strict';

/**
 * v3.8.2：漫剧下载进度独立窗 + 快捷方式中文名 / 重命名。
 * 下载链路全部由 fetch / run 注入桩接管，零网络、零真实 PowerShell 调用。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { createStoreDownloadService, REPO_API } = require('../main/store-download');
const {
  createExeInfoService, cleanName, pickDisplayName, displayNameScript, psQuote, MAX_NAME_LENGTH
} = require('../main/exe-info');
const { createCompanionService } = require('../main/companion');

const ASSET_NAME = 'ApexDrama-1.8.0-windows-x64.zip';
const DOWNLOAD_URL = `https://github.com/Sxuan-Coder/open-apex-drama/releases/download/v1.8.0/${ASSET_NAME}`;

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function jsonResponse(value) {
  const buf = Buffer.from(JSON.stringify(value), 'utf8');
  return { ok: true, status: 200, headers: { get: () => 0 }, arrayBuffer: async () => buf };
}

/** 把 Buffer 伪装成 ReadableStream，分块吐出以触发流式进度。 */
function streamedResponse(buf, chunkSize) {
  let offset = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 0 },
    body: {
      getReader: () => ({
        read: async () => {
          if (offset >= buf.length) return { done: true, value: undefined };
          const end = Math.min(offset + chunkSize, buf.length);
          const value = buf.subarray(offset, end);
          offset = end;
          return { done: false, value };
        },
        cancel: async () => {}
      })
    }
  };
}

function releaseJson(bytes, sha256) {
  return {
    tag_name: 'v1.8.0',
    name: 'ApexDrama v1.8.0',
    assets: [{ name: ASSET_NAME, browser_download_url: DOWNLOAD_URL, size: bytes.length, digest: `sha256:${sha256}` }]
  };
}

/** 假装 Expand-Archive 已把一个 exe 放进解压目录。 */
function fakeUnzip() {
  return async (command, args) => {
    assert.equal(command, 'powershell.exe');
    const script = args.find((item) => String(item).includes('Expand-Archive')) || '';
    const match = script.match(/-DestinationPath '([^']+)'/);
    assert.ok(match, '脚本必须带 -DestinationPath');
    const dir = path.join(match[1], 'ApexDrama-win');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ApexDrama.exe'), 'exe');
    return { code: 0, stdout: '', stderr: '' };
  };
}

test('v3.8.2 下载进度：流式分块按百分比上报，阶段齐全，回调抛错不阻断下载', async () => {
  const root = tmpDir('store-progress-');
  const baseDir = path.join(root, 'store-apps');
  const zipBytes = Buffer.alloc(1024 * 1024 + 512 * 1024, 7); // 1.5MB，超过清单 1MB 下限
  const sha = crypto.createHash('sha256').update(zipBytes).digest('hex');
  const fetchImpl = async (url) => {
    if (url === REPO_API) return jsonResponse(releaseJson(zipBytes, sha));
    if (url === DOWNLOAD_URL) return streamedResponse(zipBytes, 128 * 1024);
    throw new Error(`意外地址：${url}`);
  };

  const progress = [];
  const svc = createStoreDownloadService({ platform: 'win32', baseDir, fetch: fetchImpl, run: fakeUnzip() });
  const result = await svc.install((payload) => {
    progress.push(payload);
    if (payload.phase === 'download') throw new Error('进度窗渲染异常（模拟）');
  });

  assert.equal(result.version, '1.8.0', '进度回调抛错不得影响下载结果');
  const phases = [...new Set(progress.map((item) => item.phase))];
  assert.deepEqual(phases, ['meta', 'download', 'verify', 'extract', 'done']);

  const downloads = progress.filter((item) => item.phase === 'download');
  assert.ok(downloads.length >= 3, '分块下载必须多次上报进度');
  for (let i = 1; i < downloads.length; i += 1) {
    assert.ok(downloads[i].percent >= downloads[i - 1].percent, '百分比不得回退');
    assert.ok(downloads[i].received >= downloads[i - 1].received, '已下载字节不得回退');
  }
  assert.ok(downloads.every((item) => item.percent <= 99), '下载阶段不提前显示 100%');
  assert.equal(downloads[downloads.length - 1].total, zipBytes.length);

  const done = progress.find((item) => item.phase === 'done');
  assert.equal(done.percent, 100);
  assert.equal(done.version, '1.8.0');
  assert.match(done.message, /安装完成/);
  assert.equal(progress.find((item) => item.phase === 'verify').message.includes('SHA-256'), true);

  fs.rmSync(root, { recursive: true, force: true });
});

test('v3.8.2 快捷方式中文名：含中文优先、占位符过滤、超长截断、回落文件名', () => {
  assert.equal(cleanName('  百度网盘  '), '百度网盘');
  assert.equal(cleanName('TODO'), '');
  assert.equal(cleanName('n/a'), '');
  assert.equal(cleanName('A'.repeat(200)).length, MAX_NAME_LENGTH);
  assert.equal(pickDisplayName({ FileDescription: 'BaiduNetdisk', ProductName: '百度网盘' }, 'BaiduNetdisk'), '百度网盘');
  assert.equal(pickDisplayName({ FileDescription: '百度网盘', ProductName: 'BaiduNetdisk' }, 'BaiduNetdisk'), '百度网盘');
  assert.equal(pickDisplayName({ FileDescription: 'Google Chrome', ProductName: 'Chrome' }, 'chrome'), 'Google Chrome');
  assert.equal(pickDisplayName({}, 'MyApp'), 'MyApp');
  assert.equal(pickDisplayName(null, ''), '快捷方式');
});

test('v3.8.2 版本信息脚本：路径单引号转义、Base64 输出防中文乱码', () => {
  const target = "C:\\Apps\\O'Brien\\百度网盘.exe";
  const script = displayNameScript(target);
  assert.ok(script.includes("O''Brien"), '路径内单引号必须翻倍');
  assert.ok(script.includes('ToBase64String'));
  assert.ok(script.includes('ConvertTo-Json'));
  assert.ok(script.includes('FileDescription') && script.includes('ProductName'));
  assert.equal(psQuote("a'b"), "'a''b'");
});

test('v3.8.2 exe-info 服务：Base64 中文 JSON 解析为「百度网盘」，失败/非 Windows 回落文件名', async () => {
  const encoded = Buffer.from(JSON.stringify({
    FileDescription: '百度网盘',
    ProductName: 'BaiduNetdisk',
    CompanyName: 'Baidu'
  }), 'utf8').toString('base64');
  let called = 0;
  const ok = createExeInfoService({
    platform: 'win32',
    run: async (command, args) => {
      called += 1;
      assert.equal(command, 'powershell.exe');
      assert.ok(args.join(' ').includes('Base64String'));
      return { code: 0, stdout: encoded, stderr: '' };
    }
  });
  assert.equal(await ok.displayName('C:\\Apps\\BaiduNetdisk.exe'), '百度网盘');
  assert.equal(called, 1);

  const failed = createExeInfoService({
    platform: 'win32', run: async () => ({ code: 1, stdout: '', stderr: 'access denied' })
  });
  assert.equal(await failed.displayName('C:\\Apps\\BaiduNetdisk.exe'), 'BaiduNetdisk');

  const mac = createExeInfoService({
    platform: 'darwin', run: async () => { throw new Error('非 Windows 不应启动进程'); }
  });
  assert.equal(await mac.displayName('C:\\Apps\\BaiduNetdisk.exe'), 'BaiduNetdisk');
});

test('v3.8.2 快捷方式重命名：只改显示名，不动目标与槽位，空名/未知 id 拒绝', () => {
  const dir = tmpDir('shortcut-rename-');
  const svc = createCompanionService({ dir, now: () => 123456 });
  const target = 'C:\\Apps\\BaiduNetdisk\\BaiduNetdisk.exe';
  const added = svc.addShortcut({ id: 'shortcut-baidu', name: 'BaiduNetdisk', target });
  const slot = added.slot;

  const renamed = svc.renameShortcut('shortcut-baidu', '百度网盘');
  assert.equal(renamed.name, '百度网盘');
  assert.equal(svc.shortcutTarget('shortcut-baidu'), target, '重命名不得改动目标路径');
  assert.equal(svc.state().phone.slots['shortcut-baidu'], slot, '重命名不得改动槽位');
  const app = svc.state().phone.apps.find((item) => item.id === 'shortcut-baidu');
  assert.equal(app.name, '百度网盘');
  assert.equal(app.kind, 'shortcut');

  // 重新读取存档（模拟重启）后仍然生效。
  const reloaded = createCompanionService({ dir, now: () => 123456 });
  assert.equal(reloaded.state().phone.shortcuts.find((item) => item.id === 'shortcut-baidu').name, '百度网盘');

  assert.throws(() => svc.renameShortcut('shortcut-baidu', '   '), /名称不能为空/);
  assert.throws(() => svc.renameShortcut('shortcut-missing', 'X'), /不存在/);
  assert.throws(() => svc.renameShortcut('../bad', 'X'), /未知快捷方式/);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('v3.8.2 静态契约：进度窗页面 / 通道镜像 / 推送分支 / 重命名入口齐备', () => {
  const html = read('renderer/download-progress/download-progress.html');
  const css = read('renderer/download-progress/download-progress.css');
  const js = read('renderer/download-progress/download-progress.js');
  assert.ok(html.includes('id="dp-fill"') && html.includes('id="dp-percent"') && html.includes('id="dp-bytes"'));
  assert.ok(html.includes('download-progress.css') && html.includes('download-progress.js'));
  assert.ok(css.includes('.dp-track') && css.includes('.dp-fill') && css.includes('is-error'));
  assert.ok(js.includes('onStoreDownloadProgress'), '进度窗必须订阅主进程推送');
  assert.ok(js.includes('window.close()'), '关闭必须由本窗自行完成');
  assert.ok(js.includes("companionAction('shortcutOpen'"), '打开漫剧必须走已有白名单动作');
  assert.ok(!/ipcRenderer/.test(js), '渲染层不得直连 IPC');

  const constants = read('main/constants.js');
  const preload = read('preload/preload.js');
  const windows = read('main/windows.js');
  const ipc = read('main/ipc.js');
  assert.ok(constants.includes("STORE_DOWNLOAD_PROGRESS: 'store:downloadProgress'"));
  assert.ok(preload.includes("STORE_DOWNLOAD_PROGRESS: 'store:downloadProgress'"));
  assert.ok(preload.includes('onStoreDownloadProgress'));
  assert.ok(windows.includes('DOWNLOAD_PROGRESS_URL') && windows.includes('openDownloadWindow'));
  assert.ok(windows.includes('sendToDownloadWindow') && windows.includes('IPC.STORE_DOWNLOAD_PROGRESS'));
  assert.ok(ipc.includes('pushStoreProgress') && ipc.includes('openStoreProgressWindow'));
  assert.ok(ipc.includes("case 'shortcutRename'"));
  assert.ok(ipc.includes('exeInfoService(deps).displayName(target)'));
  assert.ok(ipc.includes('phase: \'error\''));

  const companion = read('main/companion.js');
  assert.ok(companion.includes('function renameShortcut'));
  const companionHtml = read('renderer/companion/companion.html');
  const companionJs = read('renderer/companion/companion.js');
  assert.ok(companionHtml.includes('id="ctx-rename"') && companionHtml.includes('data-ctx="rename"'));
  assert.ok(companionJs.includes("action === 'rename'") && companionJs.includes("act('shortcutRename'"));
  assert.ok(companionJs.includes("app.kind !== 'shortcut'"), '重命名菜单只对快捷方式显示');
});

test('v3.8.2 收尾修复：补发事件名、推送容错与页面内重命名输入齐备', () => {
  const ipc = read('main/ipc.js');
  const windows = read('main/windows.js');
  const compJs = read('renderer/companion/companion.js');
  const compHtml = read('renderer/companion/companion.html');
  const compCss = read('renderer/companion/companion.css');
  assert.ok(ipc.includes("once('did-finish-load', deliver)"), '补发必须监听 Electron 真实的 did-finish-load');
  assert.ok(!ipc.includes('did-finish-loading'), '不得保留永不触发的错误事件名');
  assert.ok(ipc.includes('try { emit(IPC.STORE_DOWNLOAD_PROGRESS, lastStoreProgress); } catch'),
    '进度推送失败不得中断下载');

  const sendToDownload = windows.slice(windows.indexOf('function sendToDownloadWindow'), windows.indexOf('function getBoostBallWindow'));
  assert.ok(sendToDownload.includes('try { contents.send(channel, payload); } catch'),
    '窗口在推送瞬间销毁时不得抛到主流程');

  const start = compJs.indexOf("if (action === 'rename')");
  const end = compJs.indexOf("if (action === 'remove')", start);
  assert.ok(start >= 0 && end > start, '右键菜单必须含重命名分支');
  const renameBranch = compJs.slice(start, end);
  assert.ok(renameBranch.includes('openRenameInput(appId, app.name)'), '重命名必须走页面内输入层');
  assert.ok(!renameBranch.includes('window.prompt'), 'Electron 下不得依赖 window.prompt 输入中文名');
  assert.ok(!compJs.includes('window.prompt('), '角色 / 快捷方式改名都不应再调用 window.prompt');
  assert.ok(compJs.includes("act('shortcutRename'") && compJs.includes("act('shortcutAutoName'"),
    '手动重命名与自动识别都要走 companion:action 白名单');
  assert.ok(compHtml.includes('id="rename-sheet"') && compHtml.includes('id="rename-input"')
    && compHtml.includes('id="ctx-autoname"'), '页面内输入层与自动识别入口必须在 DOM 中');
  assert.ok(compCss.includes(':not(.rename-sheet)'), '重命名弹层不能被普通内容层级规则覆盖');
});

test('v3.8.2 临时文件清理：写盘失败也不残留 zip 与解压目录', async () => {
  const root = tmpDir('store-write-fail-');
  const baseDir = path.join(root, 'store-apps');
  const zipBytes = Buffer.alloc(1024 * 1024 + 1, 3);
  const sha = crypto.createHash('sha256').update(zipBytes).digest('hex');
  const fetchImpl = async (url) => {
    if (url === REPO_API) return jsonResponse(releaseJson(zipBytes, sha));
    if (url === DOWNLOAD_URL) {
      return { ok: true, status: 200, headers: { get: () => 0 }, arrayBuffer: async () => zipBytes };
    }
    throw new Error(`意外地址：${url}`);
  };
  const failingFs = {
    promises: {
      mkdir: (...args) => fs.promises.mkdir(...args),
      writeFile: async () => { throw new Error('模拟写盘失败'); },
      rm: (...args) => fs.promises.rm(...args)
    },
    readdirSync: fs.readdirSync
  };
  const svc = createStoreDownloadService({
    platform: 'win32', baseDir, fetch: fetchImpl, run: async () => ({ code: 0, stdout: '', stderr: '' }), fs: failingFs
  });
  await assert.rejects(() => svc.install(), /模拟写盘失败/);
  const staging = path.join(baseDir, '.staging');
  assert.equal(fs.existsSync(path.join(staging, ASSET_NAME)), false, '失败后不得残留压缩包');
  assert.equal(fs.existsSync(path.join(staging, 'apex-drama-1.8.0')), false, '失败后不得残留解压目录');
  fs.rmSync(root, { recursive: true, force: true });
});
