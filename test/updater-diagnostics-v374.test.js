// v3.7.4 回归：更新器的错误可诊断性。
//
// 背景（真实缺陷）：用户截图显示「检查失败：没有可下载的更新」且「上次检查」为「—」。
// 根因有三：
//   1. download() 在 error 状态下不重新 check，manifest 已被清成 null，
//      于是真实原因（地址写错 / 超时 / 404）被「没有可下载的更新」彻底吞掉。
//   2. 原始异常直接抛给界面：用户看到「This operation was aborted」「fetch failed」。
//   3. checkedAt 只在成功路径写入，失败时界面永远显示「—」，看不出到底试过没有。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createUpdaterService } = require('../main/updater.js');

const URL_OK = 'https://github.com/o/r/releases/latest/download/latest.yml';

function mkSvc(overrides = {}) {
  return createUpdaterService({
    currentVersion: '3.7.2',
    getUpdateUrl: () => URL_OK,
    getUpdateDir: () => '',
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'v374-')),
    emit: () => {},
    ...overrides,
  });
}

function abortError() {
  const e = new Error('This operation was aborted');
  e.name = 'AbortError';
  return e;
}

function resp(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    body: null,
    arrayBuffer: async () => Buffer.from(body || '', 'utf8'),
  };
}

test('error 状态下再点「立即检查更新」必须重新 check，不得吞掉真实原因', async () => {
  const svc = mkSvc({ fetch: () => { throw new Error('fetch failed'); } });
  const first = await svc.check();
  assert.equal(first.status, 'error');

  // 前端「立即检查更新」直接调 download()，这里就是用户第二次点击的路径。
  const second = await svc.download();
  assert.equal(second.status, 'error');
  assert.notEqual(second.error, '没有可下载的更新', '真实原因被吞掉了');
  assert.equal(second.error, first.error, '两次应当报同一个真实原因');
});

test('超时报错必须中文化，并带上超时秒数', async () => {
  const svc = mkSvc({ fetch: () => { throw abortError(); } });
  const r = await svc.check();
  assert.equal(r.status, 'error');
  assert.doesNotMatch(r.error, /This operation was aborted/, '不应裸露英文原始异常');
  assert.match(r.error, /超时/);
  assert.match(r.error, /\d+\s*秒/, '应告知用户超时了多久');
});

test('断网报错必须中文化', async () => {
  const svc = mkSvc({ fetch: () => { throw new Error('fetch failed'); } });
  const r = await svc.check();
  assert.match(r.error, /无法连接更新源/);
  assert.doesNotMatch(r.error, /fetch failed/);
});

test('404 必须点明「地址可能写错」——这是最常见的真实原因', async () => {
  const svc = mkSvc({ fetch: async () => resp(404, 'Not Found') });
  const r = await svc.check();
  assert.equal(r.status, 'error');
  assert.match(r.error, /HTTP 404/);
  assert.match(r.error, /地址/);
});

test('403 必须点明权限 / 仓库未公开', async () => {
  const svc = mkSvc({ fetch: async () => resp(403, 'Forbidden') });
  const r = await svc.check();
  assert.equal(r.status, 'error');
  assert.match(r.error, /403/);
  assert.match(r.error, /拒绝访问/);
});

test('5xx 归类为服务端问题，提示稍后重试', async () => {
  const svc = mkSvc({ fetch: async () => resp(503, 'oops') });
  const r = await svc.check();
  assert.match(r.error, /服务器出错/);
  assert.match(r.error, /稍后重试/);
});

test('失败也必须记录检查时间（界面「上次检查」不能永远是「—」）', async () => {
  const svc = mkSvc({ fetch: () => { throw abortError(); } });
  const before = Date.now();
  const r = await svc.check();
  assert.equal(r.status, 'error');
  assert.ok(r.checkedAt > 0, '失败时 checkedAt 仍为 0，界面会显示「—」');
  assert.ok(r.checkedAt >= before && r.checkedAt <= Date.now(), 'checkedAt 应是本次检查的时间');
});

test('未配置更新源也要记录检查时间', async () => {
  const svc = mkSvc({ getUpdateUrl: () => '', getUpdateDir: () => '' });
  const r = await svc.check();
  assert.equal(r.status, 'idle');
  assert.ok(r.checkedAt > 0);
});

test('成功路径不受影响：仍能发现新版并带时间', async () => {
  const yaml = [
    'version: 3.7.4',
    'files:',
    '  - url: Setup.exe',
    '    sha512: AAA=',
    '    size: 10',
    'path: Setup.exe',
    'sha512: AAA=',
  ].join('\n');
  const svc = mkSvc({ fetch: async () => resp(200, yaml) });
  const r = await svc.check();
  assert.equal(r.status, 'available');
  assert.equal(r.manifest.version, '3.7.4');
  assert.ok(r.checkedAt > 0);
});

test('体积超限的报错保持原样，不被网络错误翻译误伤', async () => {
  const svc = mkSvc({
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k === 'content-length' ? String(999 * 1024 * 1024) : null) },
      body: null,
      arrayBuffer: async () => Buffer.from(''),
    }),
  });
  const r = await svc.check();
  assert.equal(r.status, 'error');
  assert.match(r.error, /字节上限/, '体积超限文案被改坏了');
});
