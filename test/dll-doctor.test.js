'use strict';

/**
 * DLL 医生 v3.7.0 专项测试：
 *  - v3.6 假告警回归：powershell.exe 真实路径、注册表读取失败时不得误报「未安装运行库」；
 *  - 真实运行库探测、事件日志崩溃归因、发现的问题清单；
 *  - exe 导入表依赖检查（含延迟加载导入）；
 *  - 一键官方安装的白名单、二次确认与数字签名强制校验；
 *  - 原有安全基线（官方链接白名单、报告导出、UAC 修复命令不可注入）。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  createDllDoctorService, OFFICIAL_LINKS, REPAIRS, INSTALLERS, TOOL_FILES, EXCEPTION_CODES
} = require('../main/dll-doctor');
const pe = require('../main/pe-imports');
const { IPC } = require('../main/constants');
const { TOOLS, TOOL_IDS } = require('../main/tools');
const { PHONE_DOWNLOAD_APPS } = require('../main/companion');

/** 模拟一份「一切正常」的注册表 + 事件日志探测结果。 */
const HEALTHY_PROBE = {
  vc: [
    { arch: 'X64', version: 'v14.44.35211.00' },
    { arch: 'X86', version: 'v14.44.35211.00' }
  ],
  net4: { version: '4.8.10008', release: 534296 },
  netCore: [],
  directx: '4.09.00.0904',
  events: []
};

function fakeDeps(overrides = {}) {
  const calls = { exec: [], opened: [], saved: [], writes: [] };
  const probe = overrides.probe === undefined ? HEALTHY_PROBE : overrides.probe;
  const fsApi = {
    existsSync: overrides.existsSync || (() => true),
    mkdirSync: () => true,
    readFileSync: () => 'DISM output',
    writeFileSync: (file, content) => calls.writes.push({ file, content }),
    statSync: overrides.statSync || (() => ({ isFile: () => true, size: 1024 })),
    createWriteStream: () => ({
      write: () => {},
      on: (ev, cb) => { if (ev === 'finish') setImmediate(cb); },
      close: (cb) => cb && cb(),
      destroy: () => {}
    })
  };
  return {
    calls,
    deps: {
      fs: fsApi,
      os: { release: () => '10.0.26300', tmpdir: () => 'C:/Temp' },
      path: path.win32,
      platform: 'win32',
      arch: 'x64',
      systemRoot: 'C:\\Windows',
      logDir: 'C:\\Temp\\buddy-dll-doctor',
      now: () => 1764810000000,
      execFile: (file, args, options, callback) => {
        calls.exec.push({ file, args, options });
        const script = args[args.length - 1] || '';
        // 探测脚本：返回注册表 + 事件日志 JSON
        if (script.includes('Get-WinEvent')) {
          if (probe === null) { callback(null, 'not json at all', ''); return; }
          callback(null, JSON.stringify(probe), '');
          return;
        }
        // 数字签名校验脚本
        if (script.includes('Get-AuthenticodeSignature')) {
          callback(null, overrides.signature || 'SIG_OK|CN=Microsoft Corporation, O=Microsoft Corporation', '');
          return;
        }
        callback(null, overrides.repairOut || 'EXITCODE=0', '');
      },
      shell: { openExternal: (url) => { calls.opened.push(url); return Promise.resolve(); } },
      dialog: {
        showSaveDialog: async (options) => { calls.saved.push(options); return { canceled: false, filePath: 'C:/Temp/report.txt' }; },
        showOpenDialog: async () => overrides.picked === undefined
          ? { canceled: false, filePaths: ['C:\\Apps\\game.exe'] }
          : overrides.picked
      },
      ...overrides.deps
    }
  };
}

// ───────────────────────── 1. v3.6 假告警回归 ─────────────────────────

test('DLL 医生：powershell.exe 必须按真实路径查找，不得误报严重', () => {
  const ps = TOOL_FILES.find((t) => t.name === 'powershell.exe');
  assert.ok(ps, '必须包含 powershell.exe 检查项');
  assert.ok(
    ps.rel.some((p) => p.toLowerCase().includes('windowspowershell\\v1.0\\powershell.exe')),
    '必须包含 System32\\WindowsPowerShell\\v1.0\\powershell.exe 这个真实路径'
  );

  // 模拟真实 Windows：System32 根目录没有 powershell.exe，但 v1.0 子目录有。
  const { deps } = fakeDeps({
    existsSync: (file) => {
      const f = String(file).toLowerCase();
      if (f.endsWith('system32\\powershell.exe')) return false;
      return true;
    }
  });
  const report = createDllDoctorService(deps).scan();
  return report.then((r) => {
    const item = r.components.find((c) => c.name === 'powershell.exe');
    assert.equal(item.status, 'ok', '正常 Windows 不得把 powershell.exe 判为缺失');
    assert.equal(r.summary.danger, 0, '正常系统不得出现任何「核心异常」');
    assert.equal(r.summary.verdict, 'healthy');
  });
});

test('DLL 医生：注册表读取失败时不得误报「未安装运行库」', async () => {
  const { deps } = fakeDeps({ probe: null });
  const report = await createDllDoctorService(deps).scan();
  assert.equal(report.probeAvailable, false);
  const falseAlarms = report.findings.filter((f) => /^vc-missing|^net4-missing/.test(f.id));
  assert.equal(falseAlarms.length, 0, '探测失败时不得生成「未安装」结论，否则又是一次假告警');
  assert.ok(report.findings.some((f) => f.id === 'probe-unavailable'), '必须如实告知无法读取');
  assert.equal(report.summary.verdict, 'healthy', '探测失败本身不是系统风险');
});

// ───────────────────────── 2. 真实运行库与崩溃归因 ─────────────────────────

test('DLL 医生：读取注册表真实运行库版本并按架构判断缺失', async () => {
  const { deps } = fakeDeps({
    probe: { ...HEALTHY_PROBE, vc: [{ arch: 'X64', version: 'v14.44.35211.00' }] }
  });
  const report = await createDllDoctorService(deps).scan();
  assert.equal(report.probeAvailable, true);
  assert.deepEqual(report.runtimes.vc.map((r) => r.arch), ['x64']);
  assert.equal(report.runtimes.net4.semantic, '4.8.1', 'Release 534296 应映射到 4.8.1');
  const x86 = report.findings.find((f) => f.id === 'vc-missing-x86');
  assert.ok(x86, '只装 64 位时必须指出缺 32 位运行库');
  assert.equal(x86.fix.type, 'install');
  assert.equal(x86.fix.key, 'vcredist-x86');
  assert.equal(report.findings.find((f) => f.id === 'vc-missing-x64'), undefined);
});

test('DLL 医生：崩溃记录必须区分「与 DLL 有关」和「与 DLL 无关」', async () => {
  const { deps } = fakeDeps({
    probe: {
      ...HEALTHY_PROBE,
      events: [
        { time: '2026-12-05T06:00:00.000Z', provider: 'Application Error', id: 1000, data: { AppName: 'game.exe', ModuleName: 'unknown', ExceptionCode: 'c0000005', AppPath: 'C:\\g\\game.exe' } },
        { time: '2026-12-05T05:00:00.000Z', provider: 'Application Error', id: 1000, data: { AppName: 'game.exe', ModuleName: 'unknown', ExceptionCode: 'c0000005', AppPath: 'C:\\g\\game.exe' } },
        { time: '2026-12-05T04:00:00.000Z', provider: 'Application Error', id: 1000, data: { AppName: 'old.exe', ModuleName: 'msvcp140.dll', ExceptionCode: 'c0000135' } }
      ]
    }
  });
  const report = await createDllDoctorService(deps).scan();
  const access = report.crashes.find((c) => c.app === 'game.exe');
  assert.equal(access.count, 2, '同一崩溃必须聚合而不是刷屏');
  assert.equal(access.dllRelated, false, '0xc0000005 是访问违例，不是 DLL 问题');
  assert.equal(access.codeName, '访问违例');
  const dllMiss = report.crashes.find((c) => c.app === 'old.exe');
  assert.equal(dllMiss.dllRelated, true, '0xc0000135 是找不到 DLL');
  // 发现的问题里必须明确告诉用户「与 DLL 无关」，而不是让他去跑 DISM
  const unrelated = report.findings.find((f) => f.id.startsWith('crash-other-game.exe'));
  assert.ok(unrelated, '必须生成与 DLL 无关的结论');
  assert.match(unrelated.detail, /DISM \/ SFC 对这类问题没有帮助/);
});

test('DLL 医生：异常代码表覆盖常见崩溃且标注是否 DLL 相关', () => {
  assert.equal(EXCEPTION_CODES.c0000005.dllRelated, false);
  assert.equal(EXCEPTION_CODES.c0000135.dllRelated, true);
  assert.equal(EXCEPTION_CODES.c0000139.dllRelated, true);
  assert.equal(EXCEPTION_CODES.c000007b.dllRelated, true);
  assert.equal(EXCEPTION_CODES.c000041d.dllRelated, false);
});

test('DLL 医生：只读体检返回系统信息、组件状态与官方链接', async () => {
  const { deps } = fakeDeps();
  const report = await createDllDoctorService(deps).run('scan');
  assert.equal(report.supported, true);
  assert.equal(report.os.arch, 'x64');
  assert.equal(report.summary.verdict, 'healthy');
  assert.ok(report.components.length >= 25);
  assert.ok(report.components.every((item) => item.status === 'ok'));
  assert.equal(report.links, OFFICIAL_LINKS);
  assert.equal(report.repairs, REPAIRS);
  assert.equal(report.installers, INSTALLERS);
  assert.match(report.safety.join(' '), /不下载、不复制、不注册、不删除/);
});

test('DLL 医生：核心文件缺失判严重，可选运行库缺失只判提示', async () => {
  const { deps } = fakeDeps({
    existsSync: (file) => !String(file).toLowerCase().includes('kernel32.dll')
  });
  const report = await createDllDoctorService(deps).scan();
  assert.equal(report.summary.verdict, 'system-risk');
  assert.ok(report.summary.danger >= 1);
  const finding = report.findings.find((f) => f.id === 'core-missing');
  assert.ok(finding);
  assert.equal(finding.fix.type, 'repair');
  assert.equal(finding.fix.key, 'dismRestore');
});

// ───────────────────────── 3. exe 依赖检查 ─────────────────────────

test('DLL 医生：exe 依赖检查解析导入表并定位缺失 DLL', async () => {
  // 构造一个最小 PE：只导入一个本机不存在的 DLL。
  const { buildFakePe } = require('./helpers/fake-pe');
  const buf = buildFakePe({ arch: 'x64', imports: ['kernel32.dll', 'totally_missing.dll'] });
  const realFs = fs;
  const tmp = path.join(ROOT, 'test', `fake-pe-${Date.now()}.exe`);
  realFs.writeFileSync(tmp, buf);
  try {
    const { deps } = fakeDeps({ deps: { fs: { ...realFs } } });
    // 用真实 fs 读取真实文件
    const svc = createDllDoctorService({
      ...deps,
      fs: {
        existsSync: realFs.existsSync,
        statSync: realFs.statSync,
        readFileSync: realFs.readFileSync,
        mkdirSync: () => {},
        writeFileSync: () => {}
      }
    });
    const result = await svc.inspectExe({ path: tmp });
    assert.equal(result.canceled, false);
    assert.equal(result.arch, 'x64');
    const names = result.dependencies.map((d) => d.name.toLowerCase());
    assert.ok(names.includes('totally_missing.dll'));
    const missing = result.missing.map((m) => m.name.toLowerCase());
    assert.ok(missing.includes('totally_missing.dll'), '本机不存在的 DLL 必须被判为缺失');
    assert.ok(!missing.includes('kernel32.dll'), '系统 DLL 不应判为缺失');
  } finally {
    realFs.unlinkSync(tmp);
  }
});

test('DLL 医生：exe 依赖检查拒绝非可执行文件与不存在路径', async () => {
  const { deps } = fakeDeps({
    statSync: (file) => {
      if (String(file).includes('nope')) throw new Error('ENOENT');
      return { isFile: () => true, size: 1024 };
    }
  });
  const svc = createDllDoctorService(deps);
  await assert.rejects(() => svc.inspectExe({ path: 'C:\\Windows\\System32\\drivers\\etc\\hosts' }), /只能检查 \.exe 或 \.dll/);
  await assert.rejects(() => svc.inspectExe({ path: 'C:\\nope\\none.exe' }), /不存在或无法读取/);
  const canceled = createDllDoctorService({ ...deps, dialog: { showOpenDialog: async () => ({ canceled: true }) } });
  assert.deepEqual(await canceled.inspectExe({}), { canceled: true });
});

test('PE 解析器：延迟加载导入必须按 32 字节布局解析', () => {
  const { buildFakePe } = require('./helpers/fake-pe');
  // 回归：曾按 20 字节解析延迟导入，读出 "4+"、"è0" 这类乱码 DLL 名。
  const buf = buildFakePe({ arch: 'x64', imports: ['kernel32.dll'], delayImports: ['oleaut32.dll'] });
  const parsed = pe.parsePeImportsFromBuffer(buf);
  assert.deepEqual(parsed.imports.map((i) => i.name), ['kernel32.dll']);
  assert.deepEqual(parsed.delayImports.map((i) => i.name), ['oleaut32.dll']);
  for (const entry of [...parsed.imports, ...parsed.delayImports]) {
    assert.match(entry.name, /^[A-Za-z0-9._+\-]+\.dll$/i, '不得出现乱码 DLL 名');
  }
});

test('PE 解析器：拒绝非 PE 文件', () => {
  assert.throws(() => pe.parsePeImportsFromBuffer(Buffer.from('hello world, not a pe file at all')), /MZ|PE/);
});

test('PE 解析器：api-ms-win-* 等虚拟 DLL 不得判为缺失', () => {
  assert.equal(pe.isApiSetName('api-ms-win-crt-runtime-l1-1-0.dll'), true);
  assert.equal(pe.isApiSetName('ext-ms-win-ntuser-window-l1-1-0.dll'), true);
  assert.equal(pe.isApiSetName('kernel32.dll'), false);
});

// ───────────────────────── 4. 一键官方安装 ─────────────────────────

test('DLL 医生：安装包白名单只含微软官方地址', () => {
  for (const [key, def] of Object.entries(INSTALLERS)) {
    assert.match(def.url, /^https:\/\/(aka\.ms|download\.microsoft\.com|go\.microsoft\.com)\//, `${key} 必须来自微软官方域名`);
    assert.ok(Array.isArray(def.steps) && def.steps.length >= 1);
    assert.ok(Array.isArray(def.okCodes) && def.okCodes.length >= 1);
  }
  assert.ok(INSTALLERS['vcredist-x64'] && INSTALLERS['vcredist-x86'] && INSTALLERS.directx && INSTALLERS.dotnet48);
});

test('DLL 医生：一键安装必须二次确认且拒绝未知安装包', async () => {
  const { deps, calls } = fakeDeps();
  const svc = createDllDoctorService(deps);
  await assert.rejects(() => svc.run('installRuntime', { key: 'https://evil.example/x.exe' }), /未知的官方安装包/);
  await assert.rejects(() => svc.run('installRuntime', { key: 'vcredist-x64' }), /请先勾选/);
  await assert.rejects(() => svc.run('installRuntime', { key: 'vcredist-x64', ack: true, confirm: '随便写' }), /请先勾选/);
  assert.equal(calls.exec.length, 0, '未通过确认时不得执行任何命令');
});

test('DLL 医生：数字签名校验不通过时必须拒绝执行', async () => {
  const { deps, calls } = fakeDeps({
    signature: 'SIG_NOT_MS|CN=Evil Corp',
    deps: {
      https: {
        get: (url, opts, cb) => {
          const res = {
            statusCode: 200,
            headers: { 'content-length': '10' },
            on: (ev, fn) => { if (ev === 'data') fn(Buffer.from('0123456789')); return res; },
            pipe: (out) => { out.on('finish', () => {}); },
            resume: () => {}
          };
          setImmediate(() => cb(res));
          return { on: () => {}, setTimeout: () => {}, destroy: () => {} };
        }
      }
    }
  });
  const svc = createDllDoctorService(deps);
  await assert.rejects(
    () => svc.run('installRuntime', { key: 'vcredist-x64', ack: true, confirm: '确认安装' }),
    /数字签名校验失败/
  );
  // 关键：验签失败后不得出现任何 Start-Process 执行脚本
  const executed = calls.exec.filter((c) => String(c.args[c.args.length - 1]).includes('Start-Process'));
  assert.equal(executed.length, 0, '验签失败后绝不能执行安装程序');
});

// ───────────────────────── 5. 原有安全基线 ─────────────────────────

test('DLL 医生：本地分析报错 DLL 且拒绝非法文件名', () => {
  const { deps } = fakeDeps();
  const svc = createDllDoctorService(deps);
  assert.equal(svc.analyzeDll('msvcp140.dll').link, 'vcredist');
  assert.equal(svc.analyzeDll('d3dx9_43.dll').link, 'directx');
  assert.equal(svc.analyzeDll('api-ms-win-crt-runtime-l1-1-0.dll').link, 'sfc');
  assert.equal(svc.analyzeDll('../../evil.dll').ok, false);
  assert.match(svc.analyzeDll('unknown.dll').advice, /不要从 DLL 下载站/);
  // 新增：必须给出可执行安装项与本机存在性
  const vc = svc.analyzeDll('msvcp140.dll');
  assert.deepEqual(vc.installers, ['vcredist-x64', 'vcredist-x86']);
  assert.ok(Array.isArray(vc.local.found));
});

test('DLL 医生：官方链接白名单与报告导出护栏', async () => {
  const { deps, calls } = fakeDeps();
  const svc = createDllDoctorService(deps);
  await assert.rejects(() => svc.run('openOfficial', { key: 'https://evil.example' }), /未知的官方链接/);
  const opened = await svc.run('openOfficial', { key: 'vcredist' });
  assert.equal(opened.opened, true);
  assert.deepEqual(calls.opened, [OFFICIAL_LINKS.vcredist.url]);
  await assert.rejects(() => svc.run('exportReport', { content: 'x'.repeat(300 * 1024) }), /过大/);
  const exported = await svc.run('exportReport', { content: '诊断报告' });
  assert.equal(exported.path, 'C:/Temp/report.txt');
  assert.deepEqual(calls.writes[0], { file: 'C:/Temp/report.txt', content: '诊断报告' });
});

test('DLL 医生：系统修复必须二次确认，命令固定且经过 UAC 启动', async () => {
  const { deps, calls } = fakeDeps();
  const svc = createDllDoctorService(deps);
  await assert.rejects(() => svc.run('sfc', { ack: false, confirm: '确认修复' }), /请先勾选/);
  const result = await svc.run('dismRestore', { ack: true, confirm: '确认修复', evil: 'calc.exe' });
  assert.equal(result.success, true);
  assert.equal(result.exitCode, 0);
  assert.equal(calls.exec.length, 1);
  const script = calls.exec[0].args[3];
  assert.match(script, /Start-Process/);
  assert.match(script, /Verb RunAs/);
  assert.match(script, /RestoreHealth/);
  assert.ok(!script.includes('calc.exe'), '渲染层输入不得进入修复脚本');
  assert.match(result.command, /dism\.exe \/Online \/Cleanup-Image \/RestoreHealth/);
});

test('DLL 医生：接入应用商城、独立窗口、IPC 三处与安全基线', () => {
  assert.equal(IPC.DLL_DOCTOR_ACTION, 'dll-doctor:action');
  const constants = read('main/constants.js');
  const preload = read('preload/preload.js');
  const ipc = read('main/ipc.js');
  const html = read('renderer/dll-doctor/dll-doctor.html');
  const js = read('renderer/dll-doctor/dll-doctor.js');
  const css = read('renderer/dll-doctor/dll-doctor.css');
  assert.match(constants, /DLL_DOCTOR_ACTION: 'dll-doctor:action'/);
  assert.match(preload, /DLL_DOCTOR_ACTION: 'dll-doctor:action'/);
  assert.match(preload, /dllDoctorAction: \(action, payload\)/);
  assert.match(ipc, /handle\(IPC\.DLL_DOCTOR_ACTION/);
  assert.ok(TOOL_IDS.includes('dll-doctor'));
  assert.match(TOOLS['dll-doctor'].url, /dll-doctor\/dll-doctor\.html/);
  const app = PHONE_DOWNLOAD_APPS.find((item) => item.id === 'dll-doctor');
  assert.ok(app && app.kind === 'tool' && app.tool === 'dll-doctor');
  assert.match(app.desc, /不下载或替换第三方 DLL/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /data-win="dll-doctor"/);
  assert.match(css, /\.dd-repairs/);
  assert.match(js, /window\.buddyAPI\.dllDoctorAction/);
  assert.ok(!js.includes(IPC.DLL_DOCTOR_ACTION), '渲染层不得硬编码 IPC 通道字符串');
  assert.match(js, /确认修复/);
  // v3.7.0 新增界面契约
  assert.match(html, /id="dd-findings"/, '必须有问题清单面板');
  assert.match(html, /id="dd-runtimes"/, '必须有运行库实况面板');
  assert.match(html, /id="dd-crashes"/, '必须有崩溃记录面板');
  assert.match(html, /id="dd-inspect"/, '必须有程序依赖检查入口');
  assert.match(js, /确认安装/, '安装确认口令必须独立于修复口令');
  assert.ok(!/style="/.test(js), 'innerHTML 中不得出现被 CSP 拦截的内联 style 属性');
});
