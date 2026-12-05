'use strict';

/**
 * QA 独立探针 C：战绩隐私 + 落盘复读。
 *
 * 验证：
 *  - ≤200 局裁剪（201 局 → 保留最新 200，丢弃最旧）；
 *  - 序列化后不含 IP / 端口 / 路径 / 房间码 / 用户目录；
 *  - 写入后用**全新实例**复读验证（跨进程语义）；
 *  - 真实落盘到临时 userData，检查文件内容。
 *
 * 用法：node qa-smoke/probe-records.js
 */

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const R = require(path.join(ROOT, 'main/pvp-records.js'));
const P = require(path.join(ROOT, 'main/pvp-protocol.js'));

const results = [];
let currentGroup = '';
function group(g) { currentGroup = g; }
function check(name, pass, detail = '') {
  results.push({ group: currentGroup, name, pass: Boolean(pass), detail });
}

/** 内存 store 桩（模拟 main/store.js 的 read/write）。 */
function memStore() {
  const files = new Map();
  return {
    files,
    read: (key, dflt) => (files.has(key) ? JSON.parse(JSON.stringify(files.get(key))) : dflt),
    write: (key, val) => { files.set(key, JSON.parse(JSON.stringify(val))); }
  };
}

/** 真实文件 store 桩（落盘到临时目录，模拟 userData/pvp/records.json）。 */
function fileStore(dir) {
  return {
    read(key, dflt) {
      const f = path.join(dir, `${key}.json`);
      if (!fs.existsSync(f)) return dflt;
      try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; }
    },
    write(key, val) {
      const f = path.join(dir, `${key}.json`);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, JSON.stringify(val, null, 2), 'utf8');
    }
  };
}

function rec(over = {}) {
  return {
    roomCode: 'AB2CDE',
    ts: 1_700_000_000_000,
    game: 'xiangqi',
    mode: 'duel',
    via: 'lan',
    outcome: 'win',
    opponent: '对手A',
    metrics: { moves: 30, durationSec: 120 },
    reconnects: 0,
    ...over
  };
}

// ───────────────────────── 1. 200 局裁剪 ─────────────────────────
group('1 200 局裁剪');
{
  check('MAX_MATCHES === 200', R.MAX_MATCHES === 200, String(R.MAX_MATCHES));

  const store = memStore();
  const svc = R.createPvpRecords({ store, now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });
  for (let i = 0; i < 201; i += 1) {
    svc.append(rec({ ts: 1_700_000_000_000 + i, roomCode: 'CODE' + String(i).padStart(2, '0').slice(-4) + 'A' }));
  }
  const data = svc.get();
  check('写入 201 局 → 保留 200 局', data.matches.length === 200, `len=${data.matches.length}`);
  check('丢弃的是最旧一局（ts 最小者）', data.matches[0].ts === 1_700_000_000_001, `首局 ts=${data.matches[0].ts}`);
  check('最新一局仍在（ts 最大者）', data.matches[199].ts === 1_700_000_000_200, `末局 ts=${data.matches[199].ts}`);
  check('version === 1', data.version === 1, String(data.version));

  // 边界：正好 200
  const s2 = memStore();
  const svc2 = R.createPvpRecords({ store: s2, now: () => 1, randomBytes: crypto.randomBytes });
  for (let i = 0; i < 200; i += 1) svc2.append(rec({ ts: i + 1 }));
  check('写入正好 200 局 → 全部保留', svc2.get().matches.length === 200, `len=${svc2.get().matches.length}`);

  // clear
  svc2.clear();
  check('clear 后为空', svc2.get().matches.length === 0, `len=${svc2.get().matches.length}`);
}

// ───────────────────────── 2. 隐私红线 ─────────────────────────
group('2 隐私红线');
{
  const store = memStore();
  const svc = R.createPvpRecords({ store, now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });

  // 试图把敏感信息塞进各个字段（S-4 修复后必须被**拒绝**）
  const hostile = rec({
    roomCode: 'AB2CDE',
    opponent: '192.168.1.5',
    metrics: {
      moves: 30,
      mapId: 'C:\\Users\\huhang\\secret',
      score: 100
    }
  });
  const appended = svc.append(hostile);
  check('★ S-4 修复：metrics.mapId 含路径 → append 拒绝（返回 null）', appended === null,
    `append 返回 ${JSON.stringify(appended)}`);
  check('★ 拒绝后未写脏数据（战绩仍为空）', svc.get().matches.length === 0, `len=${svc.get().matches.length}`);

  // 对照：合法 mapId 仍可写入（不能误伤）
  const good = svc.append(rec({ metrics: { moves: 30, mapId: 'moss', score: 100 } }));
  check('对照：合法 mapId=moss → append 成功', good !== null && good.metrics.mapId === 'moss', JSON.stringify(good));

  const text = JSON.stringify(svc.get());
  const forbiddenKeys = R.PRIVACY_FORBIDDEN_KEYS;
  const leakedKeys = forbiddenKeys.filter((k) => new RegExp(`"${k}"\\s*:`).test(text));
  check('序列化后不含任何隐私红线键（ip/port/path/code/home/host/roomCode/token/file/cwd）',
    leakedKeys.length === 0, leakedKeys.length ? `泄露键：${leakedKeys.join(',')}` : `红线键 ${forbiddenKeys.length} 个全部未出现`);

  // 值层面：不得出现 IP / 端口 / 路径 / 房间码明文
  const valueLeaks = [];
  if (/192\.168\.\d+\.\d+/.test(text)) valueLeaks.push('IPv4 字面量');
  if (/[A-Za-z]:\\\\/.test(text) || /\/home\/|\/Users\//.test(text)) valueLeaks.push('绝对路径');
  if (/AB2CDE/.test(text)) valueLeaks.push('房间码明文');
  if (/45731|45732/.test(text)) valueLeaks.push('端口号');
  if (/huhang/i.test(text)) valueLeaks.push('用户名');
  check('★ 序列化后不含 IP / 端口 / 绝对路径 / 房间码明文 / 用户名（值层面）',
    valueLeaks.length === 0,
    valueLeaks.length ? `泄露：${valueLeaks.join(',')}` : `已扫描 ${text.length} 字符`);

  // S-4 定位：三类危险值全部被拒
  const bad1 = P.validateMetrics({ mapId: 'C:\\Users\\huhang\\secret' });
  const bad2 = P.validateMetrics({ mapId: '../../etc/passwd' });
  const bad3 = P.validateMetrics({ mapId: '192.168.1.5:45731' });
  check('★ S-4：validateMetrics 拒绝含路径分隔符的 mapId', bad1 === null, JSON.stringify(bad1));
  check('★ S-4：validateMetrics 拒绝含 ../ 的 mapId', bad2 === null, JSON.stringify(bad2));
  check('★ S-4：validateMetrics 拒绝含 IP:端口 的 mapId', bad3 === null, JSON.stringify(bad3));
  // 凭证侧同样加了字符集护栏
  const credBad = P.validateCredShape({
    roomCode: 'AB2CDE', mapId: 'C:\\x', hostKills: 1, guestKills: 1, rooms: 1, chests: 1,
    bossKilled: false, cleared: false, ts: 1, nonce: 'a'.repeat(32), sig: 'A'.repeat(86)
  });
  check('★ S-4：validateCredShape 也拒绝含路径的 mapId（records 侧不再是唯一防线）', credBad === null, JSON.stringify(credBad));
  // 不能误伤：6 张真实地图 id
  const MAPS = ['moss', 'bone', 'forge', 'frost', 'void', 'dragon'];
  const mapOk = MAPS.map((m) => P.validateMetrics({ mapId: m }) !== null);
  check('★ 不能误伤：6 张真实地图 id（moss/bone/forge/frost/void/dragon）全部通过',
    mapOk.every(Boolean), MAPS.map((m, i) => `${m}=${mapOk[i]}`).join(','));

  // 房间码只参与 id 哈希
  const a = R.sanitizeRecord(rec({ roomCode: 'AB2CDE' }), { now: () => 1, randomBytes: crypto.randomBytes });
  const b = R.sanitizeRecord(rec({ roomCode: 'ZZ9ZZZ' }), { now: () => 1, randomBytes: crypto.randomBytes });
  check('不同房间码 → 不同 id（房间码参与哈希）', a.id !== b.id, `${a.id} vs ${b.id}`);
  check('房间码本身不落盘', !Object.prototype.hasOwnProperty.call(a, 'roomCode'), Object.keys(a).join(','));

  // 顶层键白名单
  check('落盘记录只含 RECORD_KEYS 声明的 9 个键',
    Object.keys(a).length === 9 && R.RECORD_KEYS.every((k) => Object.prototype.hasOwnProperty.call(a, k)),
    `实际键：${Object.keys(a).join(',')}`);

  // metrics 白名单：注入未知键被剥离
  const c = R.sanitizeRecord(rec({ metrics: { moves: 1, evil: 'x', ip: '1.2.3.4' } }), { now: () => 1, randomBytes: crypto.randomBytes });
  check('metrics 未知键 / 敏感键被剥离',
    !Object.prototype.hasOwnProperty.call(c.metrics, 'evil') && !Object.prototype.hasOwnProperty.call(c.metrics, 'ip'),
    JSON.stringify(c.metrics));

  // opponent 昵称规范化（不能塞 IP / 路径）
  const d = R.sanitizeRecord(rec({ opponent: '192.168.1.5:45731' }), { now: () => 1, randomBytes: crypto.randomBytes });
  check('opponent 含冒号/点（非法昵称）→ 回落「玩家XXXX」',
    /^玩家[0-9A-F]{4}$/.test(d.opponent), d.opponent);

  // 非法记录被拒
  const bads = [
    ['game 非法', { game: 'chess' }],
    ['mode 不属于该 game', { game: 'xiangqi', mode: 'coop' }],
    ['via 非法', { via: 'internet' }],
    ['outcome 非法', { outcome: 'victory' }],
    ['metrics 类型错', { metrics: { moves: 'x' } }],
    ['metrics 超 1024 字节', { metrics: { mapId: 'x'.repeat(2000) } }]
  ];
  for (const [name, over] of bads) {
    const r = R.sanitizeRecord(rec(over), { now: () => 1, randomBytes: crypto.randomBytes });
    check(`${name} → 拒绝（返回 null）`, r === null, JSON.stringify(r));
  }
  check('sanitizeRecord 对非对象返回 null',
    R.sanitizeRecord(null) === null && R.sanitizeRecord([]) === null && R.sanitizeRecord('x') === null, 'ok');
}

// ───────────────────────── 3. 落盘 + 全新实例复读 ─────────────────────────
group('3 落盘与全新实例复读');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-pvp-records-'));
  const store1 = fileStore(dir);
  const svc1 = R.createPvpRecords({ store: store1, now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });
  for (let i = 0; i < 205; i += 1) {
    svc1.append(rec({ ts: 1_700_000_000_000 + i, roomCode: 'AB2CDE', outcome: i % 3 === 0 ? 'win' : i % 3 === 1 ? 'lose' : 'draw' }));
  }

  const file = path.join(dir, 'pvpRecords.json');
  check('文件已落盘', fs.existsSync(file), file);
  const rawText = fs.readFileSync(file, 'utf8');
  check('落盘文件不含 IP / 端口 / 路径 / 房间码',
    !/192\.168\.|45731|AB2CDE|[A-Za-z]:\\\\/.test(rawText), `文件 ${rawText.length} 字节`);

  // 全新实例复读（模拟进程重启）
  const store2 = fileStore(dir);
  const svc2 = R.createPvpRecords({ store: store2, now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });
  const reread = svc2.get();
  check('全新实例复读：200 局', reread.matches.length === 200, `len=${reread.matches.length}`);
  check('全新实例复读：最旧一局已被裁剪（ts = base+5）',
    reread.matches[0].ts === 1_700_000_000_005, `首局 ts=${reread.matches[0].ts}`);
  check('全新实例复读：最新一局在（ts = base+204）',
    reread.matches[199].ts === 1_700_000_000_204, `末局 ts=${reread.matches[199].ts}`);

  // ★ id 稳定性：append 返回的 id 与复读后的 id 是否一致
  const svc3 = R.createPvpRecords({ store: fileStore(dir), now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });
  const appended = svc3.append(rec({ ts: 1_800_000_000_000, roomCode: 'AB2CDE' }));
  const idAtAppend = appended.id;
  const idAfterReread = svc3.get().matches[svc3.get().matches.length - 1].id;
  check('★ append 返回的 id 与复读后的 id 一致（id 稳定）', idAtAppend === idAfterReread,
    `append 时 id=${idAtAppend}，复读后 id=${idAfterReread}`);

  // ★ id 唯一性：同 ts + 同 game 的两局（不同房间码）复读后是否撞 id
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-pvp-records2-'));
  const svc4 = R.createPvpRecords({ store: fileStore(dir2), now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });
  svc4.append(rec({ ts: 1_700_000_000_000, roomCode: 'AB2CDE' }));
  svc4.append(rec({ ts: 1_700_000_000_000, roomCode: 'ZZ9ZZZ' }));
  const ids = svc4.get().matches.map((m) => m.id);
  check('★ 同 ts + 同 game、不同房间码的两局复读后 id 不撞', new Set(ids).size === ids.length,
    `ids=${ids.join(',')} —— 若撞 id 则说明房间码在复读时丢失导致 id 退化`);

  // 统计
  const stats = svc2.stats('xiangqi');
  check('stats 结构完整', typeof stats.win === 'number' && typeof stats.rate === 'number' && typeof stats.bestStreak === 'number',
    JSON.stringify(stats));
  const all = svc2.statsAll();
  check('statsAll 覆盖 5 款游戏', Object.keys(all).length === 5 && P.GAMES.every((g) => all[g]), Object.keys(all).join(','));

  // 清理临时目录
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  try { fs.rmSync(dir2, { recursive: true, force: true }); } catch { /* 忽略 */ }
}

// ───────────────────────── 4. store 集成 ─────────────────────────
group('4 store.js 集成');
{
  const storeSrc = fs.readFileSync(path.join(ROOT, 'main/store.js'), 'utf8');
  check('store.js 含 pvpRecords: "pvp/records.json"', /pvpRecords:\s*'pvp\/records\.json'/.test(storeSrc),
    (storeSrc.match(/pvpRecords:[^\n]*/) || ['未找到'])[0]);
  check('store.js 的 pvp flag 白名单与 pvp-config.js 一致',
    R && (() => {
      const { FLAG_KEYS } = require(path.join(ROOT, 'main/pvp-config.js'));
      return FLAG_KEYS.every((k) => storeSrc.includes(`'${k}'`));
    })(), '逐键比对');
  check('store.js 保留 pvp 分组（其它设置写入不抹掉联机配置）',
    /pvp/.test(storeSrc) && storeSrc.includes('联机配置分组'), '已确认存在保留逻辑');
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
console.log('═══ QA 探针 C：战绩隐私 ═══');
for (const [g, s] of byGroup) console.log(`  ${s.fail === 0 ? 'PASS' : 'FAIL'}  ${g}  (${s.total - s.fail}/${s.total})`);
console.log(`\n总计：${results.length}  通过：${results.length - failed.length}  失败：${failed.length}`);
if (failed.length) {
  console.log('\n─── 失败明细 ───');
  for (const f of failed) console.log(`  [${f.group}] ${f.name}\n      证据：${f.detail}`);
}
process.exitCode = failed.length ? 1 : 0;
