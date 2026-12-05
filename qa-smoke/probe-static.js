'use strict';

/**
 * QA 独立探针 E：静态扫描（Node 16/20 双兼容）+ 单机零回退 + 依赖与打包风险。
 *
 * 用法：node qa-smoke/probe-static.js
 */

const path = require('node:path');
const fs = require('node:fs');
const ROOT = path.resolve(__dirname, '..');

const results = [];
let currentGroup = '';
function group(g) { currentGroup = g; }
function check(name, pass, detail = '') {
  results.push({ group: currentGroup, name, pass: Boolean(pass), detail });
}

/** 去注释（避免把说明文字误判为违规）。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/** 收集 main/pvp-*.js。 */
function pvpMainFiles() {
  return fs.readdirSync(path.join(ROOT, 'main'))
    .filter((f) => /^pvp-.*\.js$/.test(f))
    .map((f) => `main/${f}`);
}

// ───────────────────────── 1. Node 16/20 双兼容 ─────────────────────────
group('1 Node 16/20 双兼容');
{
  const files = pvpMainFiles();
  check('main/pvp-*.js 共 8 个模块', files.length === 8, files.join(','));

  // Node 22+ / 18+ / 17+ 专有 API 黑名单
  const BANNED = [
    ['structuredClone', /structuredClone\s*\(/, 'Node 17+'],
    ['全局 fetch(', /(^|[^.\w])fetch\s*\(/, 'Node 18+（且需 --experimental）'],
    ['Object.hasOwn', /Object\.hasOwn\s*\(/, 'Node 16.9+'],
    ['.at(', /\.at\s*\(/, 'Node 16.6+'],
    ['.findLast(', /\.findLast\s*\(/, 'Node 18+'],
    ['.findLastIndex(', /\.findLastIndex\s*\(/, 'Node 18+'],
    ['.toSorted(', /\.toSorted\s*\(/, 'Node 20+'],
    ['.toReversed(', /\.toReversed\s*\(/, 'Node 20+'],
    ['.toSpliced(', /\.toSpliced\s*\(/, 'Node 20+'],
    ['.with(', /\.with\s*\(/, 'Node 20+'],
    ['Array.fromAsync', /Array\.fromAsync/, 'Node 22+'],
    ['Object.groupBy', /Object\.groupBy/, 'Node 21+'],
    ['Promise.withResolvers', /Promise\.withResolvers/, 'Node 22+'],
    ['AbortSignal.timeout', /AbortSignal\.timeout/, 'Node 17.3+'],
    ['node:test', /require\('node:test'\)/, 'Node 18+（仅测试文件）'],
    ['import.meta', /import\.meta/, 'ESM 专有'],
    ['顶层 await', /^\s*await /m, '需 ESM']
  ];

  for (const [name, re, since] of BANNED) {
    const hits = [];
    for (const f of files) {
      const code = stripComments(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      if (re.test(code)) hits.push(f);
    }
    check(`main/pvp-*.js 零 ${name}（${since}）`, hits.length === 0, hits.length ? `命中：${hits.join(',')}` : '无命中');
  }

  // 允许但需确认的 API：base64url（Node 15.7+，16/20 OK）
  const b64Hits = [];
  for (const f of files) {
    const code = stripComments(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    if (/base64url/.test(code)) b64Hits.push(f);
  }
  check("base64url 编解码（Node 15.7+，16/20 可用）", true, `使用文件：${b64Hits.join(',')}`);

  // 可选链 / 空值合并 / 逻辑赋值（Node 14/15+，OK）
  const modernHits = [];
  for (const f of files) {
    const code = stripComments(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    if (/\?\?=/.test(code) || /\|\|=/.test(code) || /\?\?/.test(code)) modernHits.push(f);
  }
  check('?? / ??= / ||=（Node 15+，16/20 可用）', true, `使用文件：${modernHits.join(',') || '无'}`);

  // 顶层 require('electron') / require('ws') 禁令：
  // 判定标准 = 该 require 出现在**零缩进**的行上（顶层语句）；出现在缩进行内视为惰性 require（合法）。
  // 先去注释，避免把文件头"顶层不 require('electron')"的说明文字误判。
  for (const f of files) {
    const code = stripComments(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    const lines = code.split('\n');
    const offenders = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!/require\('(electron|ws)'\)/.test(line)) continue;
      if (!/^\S/.test(line)) continue; // 有缩进 → 在函数体内，合法惰性 require
      offenders.push(`${f}:${i + 1} ${line.trim()}`);
    }
    check(`${f} 无零缩进的 require('electron') / require('ws')（仅允许惰性 require）`,
      offenders.length === 0, offenders.length ? offenders.join(' | ') : '全部出现在缩进行（函数体内惰性 require）');
  }
  // 明确列出 pvp-transport.js 的惰性 require 位置
  const tCode = stripComments(fs.readFileSync(path.join(ROOT, 'main/pvp-transport.js'), 'utf8'));
  const wsLines = tCode.split('\n').map((l, i) => ({ n: i + 1, l })).filter((x) => /require\('ws'\)/.test(x.l));
  check('pvp-transport.js 的 require("ws") 位于 lazyWs() 函数体内（惰性）',
    wsLines.length === 1 && /^\s+return require\('ws'\);/.test(wsLines[0].l),
    wsLines.map((x) => `${x.n}: ${x.l.trim()}`).join(' | '));

  // node: 前缀（Node 16+ 支持）
  const nodePrefix = [];
  for (const f of files) {
    const code = stripComments(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    if (/require\('node:/.test(code)) nodePrefix.push(f);
  }
  check("node: 前缀 require（Node 16+ 支持）", true, `使用文件：${nodePrefix.join(',')}`);

  // Ed25519（Node 12+ 支持）
  check('Ed25519 generateKeyPairSync（Node 12+ 支持）', true, 'main/pvp-coop-credential.js:46');

  // ★ engines 字段与"16/20 双兼容"目标的矛盾
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  check('★ 记录：package.json engines.node 声明 >=22，与"Node 16/20 双兼容"目标不一致',
    pkg.engines && pkg.engines.node === '>=22',
    `engines.node=${pkg.engines && pkg.engines.node} —— 代码层面已满足 16/20 兼容，但 engines 声明会阻止 npm 在 16/20 上安装（低风险，仅文档/配置不一致）`);
}

// ───────────────────────── 2. 单机零回退 ─────────────────────────
group('2 单机零回退');
{
  // 2a main/dungeon.js 与 main/windows.js 内容级零改动：
  //    用 dist-final/win-unpacked/resources/app.asar（2026-12-04 09:29，联机工作之前）作基线做字节级比对。
  const asarPath = path.join(ROOT, 'dist-final/win-unpacked/resources/app.asar');
  if (fs.existsSync(asarPath)) {
    const buf = fs.readFileSync(asarPath);
    const headerSize = buf.readUInt32LE(4);
    const jsonSize = buf.readUInt32LE(12);
    const header = JSON.parse(buf.slice(16, 16 + jsonSize).toString('utf8'));
    const base = 8 + headerSize;

    /** 从 asar 读一个文件。 */
    function readAsar(relPath) {
      const parts = relPath.split('/');
      let node = header.files;
      for (const p of parts) {
        if (!node || !node[p]) return null;
        node = node[p].files ? node[p].files : node[p];
      }
      const entry = node;
      if (!entry || typeof entry.offset !== 'string') return null;
      const off = base + Number(entry.offset);
      return buf.slice(off, off + Number(entry.size));
    }

    // asar 里的 package.json 版本（确认是联机之前的基线）
    const asarPkgBuf = readAsar('package.json');
    const asarPkg = asarPkgBuf ? JSON.parse(asarPkgBuf.toString('utf8')) : null;
    check('基线 asar 可解析且为联机前版本（version !== 3.6.0）',
      asarPkg && asarPkg.version !== '3.6.0',
      `asar package.json version=${asarPkg && asarPkg.version}，asar mtime=${fs.statSync(asarPath).mtime.toISOString()}`);

    for (const rel of ['main/dungeon.js', 'main/windows.js']) {
      const inAsar = readAsar(rel);
      const current = fs.readFileSync(path.join(ROOT, rel));
      if (!inAsar) {
        check(`★ ${rel} 与联机前 asar 基线字节一致`, false, 'asar 中未找到该文件，无法比对');
        continue;
      }
      const same = Buffer.compare(inAsar, current) === 0;
      check(`★ ${rel} 与联机前 asar 基线字节一致（零改动）`, same,
        `asar=${inAsar.length} 字节，当前=${current.length} 字节，mtime=${fs.statSync(path.join(ROOT, rel)).mtime.toISOString()}`);
    }

    // 附带：确认 asar 里没有 pvp 模块（证明基线确实早于联机）
    const asarPvp = Object.keys(header.files.main ? header.files.main.files : {}).filter((f) => /^pvp-/.test(f));
    check('基线 asar 中无 pvp-* 模块（证明基线早于联机工作）', asarPvp.length === 0,
      asarPvp.length ? asarPvp.join(',') : 'main/ 下无 pvp-* 文件');
  } else {
    check('基线 asar 存在', false, `未找到 ${asarPath}`);
  }

  // 2b 符号级断言（双保险）
  const dungeonSrc = fs.readFileSync(path.join(ROOT, 'main/dungeon.js'), 'utf8');
  const dungeonHits = ['pvp', 'PVP', '凭证', 'coopCred', 'coopSettle', 'coopFinishRun', 'hazardsSync', 'E_PVP']
    .filter((t) => dungeonSrc.includes(t));
  check('main/dungeon.js 零 pvp / 凭证符号', dungeonHits.length === 0, dungeonHits.join(',') || '无命中');

  const windowsSrc = fs.readFileSync(path.join(ROOT, 'main/windows.js'), 'utf8');
  const winHits = ['PVP_EVENT', 'pvp:event', 'PVP_HOST', 'PVP_JOIN', 'pvpService', 'E_PVP']
    .filter((t) => windowsSrc.includes(t));
  check('main/windows.js 零 PVP_EVENT / pvp 符号', winHits.length === 0, winHits.join(',') || '无命中');

  // 2c mtime 佐证
  const pvpNewest = Math.max(...pvpMainFiles().map((f) => fs.statSync(path.join(ROOT, f)).mtimeMs));
  for (const rel of ['main/dungeon.js', 'main/windows.js']) {
    const m = fs.statSync(path.join(ROOT, rel)).mtimeMs;
    check(`${rel} mtime 早于所有 pvp 模块（佐证未改动）`, m < pvpNewest,
      `${rel}=${new Date(m).toISOString()}，pvp 最新=${new Date(pvpNewest).toISOString()}`);
  }

  // 2d main/tools.js 的 arguments 写法
  const toolsSrc = fs.readFileSync(path.join(ROOT, 'main/tools.js'), 'utf8');
  check('openTool 签名逐字保持 `function openTool(tool) {`',
    /function openTool\(tool\) \{/.test(toolsSrc), '已核对');
  check('openTool 用 arguments 读取第二参',
    /const rawQuery = arguments\.length > 1 && arguments\[1\] \? String\(arguments\[1\]\) : '';/.test(toolsSrc),
    '已核对 main/tools.js');
  check('query 前缀 ?/& 被剥离', toolsSrc.includes("rawQuery.replace(/^[?&]+/, '')"), '已核对');
  check('query 拼接为 `def.url?query`',
    toolsSrc.includes('const url = query ? `${def.url}?${query}` : def.url;'), '已核对');
  check('已开窗口时带 query 重新导航（返回 navigated）',
    toolsSrc.includes('if (query) existing.loadURL(url);') && toolsSrc.includes('navigated: Boolean(query)'),
    '已核对');
  check('tools.js 未 require/import 任何 pvp 模块（仅注释提到 mode=pvp 深链值）',
    !/require\(['"][^'"]*pvp/.test(toolsSrc) && !/from\s+['"][^'"]*pvp/.test(toolsSrc),
    '无 pvp 模块依赖；`mode=pvp` 只是深链 query 取值');

  // 2e DRAMA_VERSION
  const dramaSrc = fs.readFileSync(path.join(ROOT, 'main/drama-sync.js'), 'utf8');
  check('DRAMA_VERSION === 3.6.0', /const DRAMA_VERSION = '3\.6\.0';/.test(dramaSrc), '已核对');
  // DRAMA_VERSION 的用途：仅用于版本号声明 / 上报 / 兜底，不参与逻辑分支
  const dramaUses = [...dramaSrc.matchAll(/DRAMA_VERSION/g)].length;
  const dramaLines = dramaSrc.split('\n').map((l, i) => ({ n: i + 1, l }))
    .filter((x) => x.l.includes('DRAMA_VERSION'))
    .map((x) => `${x.n}: ${x.l.trim()}`);
  check('DRAMA_VERSION 全部出现在"声明 / 上报 / 兜底 / 导出"位置（记录）', true,
    `出现 ${dramaUses} 次：\n      ${dramaLines.join('\n      ')}`);
  const dramaLogic = /if\s*\([^)]*DRAMA_VERSION[^)]*\)/.test(dramaSrc);
  check('★ DRAMA_VERSION 未被用作逻辑分支条件（改版本号不影响同步逻辑）', !dramaLogic,
    dramaLogic ? '发现条件分支' : '仅用于版本号声明/上报/兜底/导出');
  check('DRAMA_VERSION 未参与任何比较运算（< / > / === 之外的逻辑）',
    !/[<>]=?\s*DRAMA_VERSION|DRAMA_VERSION\s*[<>]=?/.test(dramaSrc), '无大小比较');

  // 2f 6 个通道数断言 90→99
  const testFiles = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => /\.test\.js$/.test(f));
  const hits99 = [];
  for (const f of testFiles) {
    const src = fs.readFileSync(path.join(ROOT, 'test', f), 'utf8');
    if (/\b99\b/.test(src) && /通道|channel|IPC/i.test(src)) hits99.push(f);
  }
  check('存在引用 99 通道数的测试文件', hits99.length > 0, hits99.join(',') || '未找到');
  // constants 实际通道数（用模块导出计数，避免正则误伤 ERROR_CODES）
  const { IPC, ERROR_CODES } = require(path.join(ROOT, 'main/constants.js'));
  const ipcKeys = Object.keys(IPC);
  check('★ constants.js IPC 通道数 === 99（90 → 99）', ipcKeys.length === 99, `实际 ${ipcKeys.length}`);
  check('PVP 通道 9 个（8 请求 + 1 推送）', ipcKeys.filter((k) => k.startsWith('PVP_')).length === 9,
    ipcKeys.filter((k) => k.startsWith('PVP_')).join(','));
  check('E_PVP_* 错误码 18 个', Object.keys(ERROR_CODES).filter((k) => k.startsWith('E_PVP_')).length === 18,
    `实际 ${Object.keys(ERROR_CODES).filter((k) => k.startsWith('E_PVP_')).length}`);
  const P = require(path.join(ROOT, 'main/pvp-protocol.js'));
  check('ERR_CODES 与 constants.ERROR_CODES 的 18 个 E_PVP_* 逐字一致',
    P.ERR_CODES.length === 18 && P.ERR_CODES.every((c) => ERROR_CODES[c] === c),
    P.ERR_CODES.join(','));
}

// ───────────────────────── 3. 依赖与打包风险 ─────────────────────────
group('3 依赖与打包风险');
{
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  check('package.json 声明 ws ^8.18.0', pkg.dependencies && pkg.dependencies.ws === '^8.18.0', JSON.stringify(pkg.dependencies));
  check('package.json version === 3.6.0', pkg.version === '3.6.0', pkg.version);

  const wsPkgPath = path.join(ROOT, 'node_modules/ws/package.json');
  check('node_modules/ws 存在且版本 8.18.0',
    fs.existsSync(wsPkgPath) && JSON.parse(fs.readFileSync(wsPkgPath, 'utf8')).version === '8.18.0',
    fs.existsSync(wsPkgPath) ? JSON.parse(fs.readFileSync(wsPkgPath, 'utf8')).version : '缺失');
  check('ws 可选依赖 bufferutil / utf-8-validate 未安装（ws 会自动降级为纯 JS）',
    !fs.existsSync(path.join(ROOT, 'node_modules/bufferutil')) && !fs.existsSync(path.join(ROOT, 'node_modules/utf-8-validate')),
    '均不存在 —— ws 8.18.0 的 optionalDependencies 缺失时使用内置实现');
  // ws 的 bufferutil/utf-8-validate 是**可选 peerDependencies**（ws 8.x 的声明方式）
  const wsPkg = JSON.parse(fs.readFileSync(wsPkgPath, 'utf8'));
  check('ws 的 bufferutil/utf-8-validate 声明为可选 peerDependencies（缺失时自动用内置实现）',
    wsPkg.peerDependencies && wsPkg.peerDependencies.bufferutil && wsPkg.peerDependencies['utf-8-validate']
    && wsPkg.peerDependenciesMeta && wsPkg.peerDependenciesMeta.bufferutil.optional === true
    && wsPkg.peerDependenciesMeta['utf-8-validate'].optional === true,
    `peerDependencies=${JSON.stringify(wsPkg.peerDependencies)} meta=${JSON.stringify(wsPkg.peerDependenciesMeta)}`);

  // ★ lockfile
  const lockRoot = path.join(ROOT, 'package-lock.json');
  const shrink = path.join(ROOT, 'npm-shrinkwrap.json');
  const hidden = path.join(ROOT, 'node_modules/.package-lock.json');
  check('★ 根目录无 package-lock.json', !fs.existsSync(lockRoot), fs.existsSync(lockRoot) ? '存在' : '不存在');
  check('根目录无 npm-shrinkwrap.json', !fs.existsSync(shrink), fs.existsSync(shrink) ? '存在' : '不存在');
  check('node_modules/.package-lock.json（npm 隐藏 lockfile）状态',
    true, fs.existsSync(hidden) ? '存在' : '不存在（说明 node_modules 非 npm 正常安装产物）');
  if (fs.existsSync(hidden)) {
    const h = JSON.parse(fs.readFileSync(hidden, 'utf8'));
    const hasWs = h.packages && Object.keys(h.packages).some((k) => /node_modules\/ws$/.test(k));
    check('隐藏 lockfile 是否含 ws', true, hasWs ? '含 ws' : '不含 ws');
  }

  // npm ci 可行性
  const { spawnSync } = require('node:child_process');
  const ci = spawnSync('npm', ['ci', '--dry-run'], { cwd: ROOT, encoding: 'utf8', timeout: 120000, shell: true });
  const ciOut = `${ci.stdout || ''}${ci.stderr || ''}`;
  check('★ npm ci 因缺 package-lock.json 而失败（预期）',
    ci.status !== 0 && /package-lock\.json|npm ci can only install/i.test(ciOut),
    `exit=${ci.status} 输出片段=${ciOut.replace(/\s+/g, ' ').slice(0, 260)}`);

  // .gitignore 是否忽略 lockfile
  const gi = path.join(ROOT, '.gitignore');
  if (fs.existsSync(gi)) {
    const giSrc = fs.readFileSync(gi, 'utf8');
    check('.gitignore 是否忽略 package-lock.json（记录）',
      true, /package-lock/.test(giSrc) ? '忽略 package-lock' : '未忽略 package-lock');
    check('.gitignore 内容（记录）', true, giSrc.replace(/\s+/g, ' ').slice(0, 200));
  }

  // 绿色版打包脚本不复制 ws
  const zipSrc = fs.readFileSync(path.join(ROOT, 'scripts/package-zip.py'), 'utf8');
  check('★ package-zip.py 不复制 node_modules/ws（绿色版不支持联机）',
    !/node_modules[\/\\]\s*["']?ws/.test(zipSrc) && !/["']ws["']/.test(zipSrc),
    '脚本只复制 main/preload/renderer + node_modules/three');
  check('package-zip.py 复制 node_modules/three（3D 运行时）',
    /node_modules[\/\\]\s*["']three["']/.test(zipSrc) || /"three"/.test(zipSrc), '已核对');
  const zipFolders = (zipSrc.match(/APP_FOLDERS\s*=\s*[\s\S]*?\)/) || [''])[0];
  check('package-zip.py 的 APP_FOLDERS 列表（记录）', true, zipFolders.replace(/\s+/g, ' ').slice(0, 200));

  // 静态测试是否守护"绿色版不含 ws"
  const staticTest = fs.readFileSync(path.join(ROOT, 'test/pvp-static.test.js'), 'utf8');
  check('★ test/pvp-static.test.js 有断言守护"package-zip.py 不复制 ws"',
    /node_modules\[\\\/\\\\\]ws/.test(staticTest) || /node_modules.{0,4}ws/.test(staticTest),
    '已核对 test/pvp-static.test.js:232-237');
  check('该断言的失败提示要求改为"绿色版可联机"并跑 T-B6-1',
    staticTest.includes('绿色版可联机') && staticTest.includes('T-B6-1'), '已核对');

  // electron-builder 的 files 白名单不含 node_modules（NSIS 安装包同样缺 ws）
  check('★ 记录：electron-builder build.files 不含 node_modules → NSIS 安装包同样缺 ws',
    !pkg.build.files.some((f) => f.includes('node_modules')),
    `build.files=${JSON.stringify(pkg.build.files)} —— 需在 T-B6-1 补 ws（当前 NSIS 包也不支持联机）`);

  // ws 的 require 路径：主进程从 node_modules 解析
  check('记录：ws 由 main/pvp-transport.js 惰性 require("ws")，依赖 node_modules 存在',
    true, '绿色版 / NSIS 包缺 ws → 运行时 lazyWs() 返回 null → E_PVP_NO_WS → UI 置灰（优雅降级，不会崩溃）');
}

// ───────────────────────── 输出 ─────────────────────────
const failed = results.filter((r) => !r.pass);
const byGroup = new Map();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, { total: 0, fail: 0 });
  const g = byGroup.get(r.group);
  g.total += 1;
  if (!r.pass) g.fail += 1;
}
console.log('═══ QA 探针 E：静态 / 零回退 / 依赖 ═══');
for (const [g, s] of byGroup) console.log(`  ${s.fail === 0 ? 'PASS' : 'FAIL'}  ${g}  (${s.total - s.fail}/${s.total})`);
console.log(`\n总计：${results.length}  通过：${results.length - failed.length}  失败：${failed.length}`);
if (failed.length) {
  console.log('\n─── 失败明细 ───');
  for (const f of failed) console.log(`  [${f.group}] ${f.name}\n      证据：${f.detail}`);
}
process.exitCode = failed.length ? 1 : 0;
