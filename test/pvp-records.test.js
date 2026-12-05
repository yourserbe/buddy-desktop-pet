'use strict';

/**
 * Batch 0 / T-B0-4：联机战绩与配置单测。
 *
 * 覆盖：201 局 → 保留 200 且丢弃最旧、胜/负/平统计与胜率、最长连胜、
 * 序列化后不含 ip/port/path/code/home 等隐私键、清空、配置读写与 wss 护栏。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createStore } = require('../main/store');
const { createPvpRecords, MAX_MATCHES, PRIVACY_FORBIDDEN_KEYS } = require('../main/pvp-records');
const { createPvpConfig } = require('../main/pvp-config');

/** 临时 userData 目录。 */
function tmpDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `pvp-${tag}-`));
  return dir;
}

/** @returns {object} 一条合法战绩 */
function rec(overrides = {}) {
  return {
    roomCode: 'K7M2Q9',
    ts: 1_700_000_000_000,
    game: 'xiangqi',
    mode: 'duel',
    via: 'lan',
    outcome: 'win',
    opponent: '对手A',
    metrics: { moves: 30, durationSec: 120 },
    reconnects: 0,
    ...overrides
  };
}

test('store：FILE_KEYS 含 pvpRecords 且落在 pvp/ 子目录', () => {
  const { FILE_KEYS } = require('../main/store');
  assert.equal(FILE_KEYS.pvpRecords, 'pvp/records.json');
});

test('战绩：写入 201 局 → 保留 200 且丢弃最旧', () => {
  const dir = tmpDir('records');
  try {
    const store = createStore(dir);
    const records = createPvpRecords({ store, now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });
    for (let i = 0; i < 201; i += 1) {
      records.append(rec({ ts: 1_700_000_000_000 + i, roomCode: `ROOM${String(i).padStart(2, '0')}` }));
    }
    const data = records.get();
    assert.equal(data.matches.length, MAX_MATCHES);
    assert.equal(MAX_MATCHES, 200);
    // 最旧的一条（i=0）已被丢弃，最小 ts 应为第 2 条。
    const minTs = Math.min(...data.matches.map((m) => m.ts));
    assert.equal(minTs, 1_700_000_000_001, '应丢弃最旧一局');
    // 落盘文件确实存在。
    assert.ok(fs.existsSync(path.join(dir, 'pvp', 'records.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('战绩：胜/负/平统计、胜率与最长连胜', () => {
  const dir = tmpDir('stats');
  try {
    const store = createStore(dir);
    const records = createPvpRecords({ store, randomBytes: crypto.randomBytes });
    const seq = ['win', 'win', 'lose', 'win', 'draw', 'win', 'win', 'win', 'lose'];
    seq.forEach((outcome, i) => records.append(rec({ outcome, ts: 1000 + i })));
    // 另一款游戏不计入。
    records.append(rec({ game: 'gomoku', mode: 'duel', outcome: 'lose', ts: 2000 }));

    const s = records.stats('xiangqi');
    assert.equal(s.win, 6);
    assert.equal(s.lose, 2);
    assert.equal(s.draw, 1);
    assert.equal(s.rate, Math.round((6 / 9) * 1000) / 1000);
    assert.equal(s.bestStreak, 3, '最长连胜应为 3');
    assert.equal(s.curStreak, 0, '最后一句为负 → 当前连胜归零');

    const all = records.statsAll();
    assert.equal(all.gomoku.lose, 1);
    assert.equal(all.gomoku.win, 0);
    assert.equal(all.snake.win, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('战绩：序列化后不含任何隐私键（含房间码 / IP / 端口 / 路径）', () => {
  const dir = tmpDir('privacy');
  try {
    const store = createStore(dir);
    const records = createPvpRecords({ store, randomBytes: crypto.randomBytes });
    const saved = records.append(rec({
      roomCode: 'SECRET',
      opponent: '对手B',
      // 试图夹带敏感字段：应全部剥离。
      ip: '192.168.1.5',
      port: 45731,
      path: 'C:/Users/x',
      home: 'C:/Users/x',
      host: '192.168.1.5',
      token: 'abc',
      metrics: { moves: 1, ip: '1.2.3.4', port: 1, path: '/x', home: '/y', code: 'SECRET' }
    }));
    const text = JSON.stringify(saved);
    for (const key of PRIVACY_FORBIDDEN_KEYS) {
      assert.ok(!text.includes(`"${key}"`), `战绩不得含 ${key} 键：${text}`);
    }
    assert.ok(!text.includes('SECRET'), '房间码不得落盘（只参与 id 哈希）');
    assert.ok(!text.includes('192.168.1.5'), 'IP 不得落盘');
    assert.deepEqual(saved.metrics, { moves: 1 }, 'metrics 未知键被剥离');

    const onDisk = fs.readFileSync(path.join(dir, 'pvp', 'records.json'), 'utf8');
    for (const key of PRIVACY_FORBIDDEN_KEYS) {
      assert.ok(!onDisk.includes(`"${key}"`), `落盘文件不得含 ${key} 键`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('战绩：非法记录被拒；清空生效', () => {
  const dir = tmpDir('invalid');
  try {
    const store = createStore(dir);
    const records = createPvpRecords({ store, randomBytes: crypto.randomBytes });
    assert.equal(records.append(null), null);
    assert.equal(records.append({ game: 'unknown', mode: 'duel', via: 'lan', outcome: 'win' }), null);
    assert.equal(records.append(rec({ outcome: 'nope' })), null);
    assert.equal(records.append(rec({ via: 'pigeon' })), null);
    assert.equal(records.get().matches.length, 0, '非法记录不得落盘');
    records.append(rec());
    assert.equal(records.get().matches.length, 1);
    records.clear();
    assert.equal(records.get().matches.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('战绩：合作 outcome 计入胜负，房间码只进 id 哈希', () => {
  const dir = tmpDir('coop');
  try {
    const store = createStore(dir);
    const records = createPvpRecords({ store, randomBytes: crypto.randomBytes });
    records.append(rec({ game: 'dungeon', mode: 'coop', outcome: 'coopWin', metrics: { mapId: 'm1', cleared: true, teamKills: 40 } }));
    const s = records.stats('dungeon');
    assert.equal(s.win, 1);
    const saved = records.get().matches[0];
    assert.equal(saved.outcome, 'coopWin');
    assert.equal(saved.metrics.mapId, 'm1');
    assert.match(saved.id, /^[0-9a-f]{8}$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('配置：默认值、写入、wss 护栏与 flag', () => {
  const dir = tmpDir('config');
  try {
    const store = createStore(dir);
    const config = createPvpConfig({ store, randomBytes: crypto.randomBytes, wsAvailable: () => true });
    const initial = config.get();
    assert.equal(initial.serverUrl, '');
    assert.equal(initial.lanPort, 45731);
    assert.equal(initial.hasRelay, false, '未配置时 hasRelay 必须为 false');
    assert.equal(initial.wsAvailable, true);
    assert.equal(initial.enabled, true);
    assert.equal(config.hasRelay(), false);

    const after = config.set({ serverUrl: 'wss://relay.example.com', nickname: '玩家A', lanPort: 46000 });
    assert.equal(after.hasRelay, true);
    assert.equal(after.lanPort, 46000);
    assert.equal(after.nickname, '玩家A');

    // 重新创建实例（模拟重启）→ 配置持久化在 settings.json 的 pvp 分组。
    const reloaded = createPvpConfig({ store, randomBytes: crypto.randomBytes, wsAvailable: () => true });
    assert.equal(reloaded.get().serverUrl, 'wss://relay.example.com');
    assert.equal(reloaded.get().lanPort, 46000);

    // 非 wss 一律拒绝。
    for (const bad of ['ws://x.com', 'http://x.com', 'javascript:alert(1)', 'not-a-url']) {
      assert.throws(() => reloaded.set({ serverUrl: bad }), /wss/, `${bad} 应被拒`);
    }
    // 清空允许。
    assert.equal(reloaded.set({ serverUrl: '' }).hasRelay, false);

    // 端口护栏。
    assert.throws(() => reloaded.set({ lanPort: 80 }), /端口/);
    assert.throws(() => reloaded.set({ lanPort: 70000 }), /端口/);

    // flag 关闭。
    const off = reloaded.set({ enabled: false, relayEnabled: false });
    assert.equal(off.enabled, false);
    assert.equal(off.flags.relayEnabled, false);
    assert.equal(off.flags.coopSettle, true, '未显式关闭的 flag 保持默认 true');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('配置：ws 缺失时 wsAvailable=false（UI 置灰依据）', () => {
  const dir = tmpDir('nows');
  try {
    const store = createStore(dir);
    const config = createPvpConfig({ store, randomBytes: crypto.randomBytes, wsAvailable: () => false });
    assert.equal(config.get().wsAvailable, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('配置：settings.json 的 pvp 分组不被其它设置写入抹掉', () => {
  const dir = tmpDir('keep');
  try {
    const store = createStore(dir);
    const config = createPvpConfig({ store, randomBytes: crypto.randomBytes, wsAvailable: () => true });
    config.set({ serverUrl: 'wss://relay.example.com', nickname: '玩家A' });
    // 其它模块写设置（不带 pvp）→ 联机配置必须保留。
    store.setSettings({ general: { reminderEnabled: false } });
    assert.equal(config.get().serverUrl, 'wss://relay.example.com');
    assert.equal(config.get().nickname, '玩家A');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ───────────────────────── QA 缺陷修复回归（S-5：战绩 id 稳定性 / 唯一性） ─────────────────────────

test('S-5：战绩 id 在 append 时计算一次并持久化，复读不得重算', () => {
  const dir = tmpDir('idstable');
  try {
    const store = createStore(dir);
    const records = createPvpRecords({ store, now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });
    const appended = records.append(rec({ roomCode: 'K7M2Q9', ts: 1_700_000_000_000, game: 'xiangqi' }));
    assert.ok(appended, '必须写入');
    assert.match(appended.id, /^[0-9a-f]{8}$/, 'id 必须是 8 位十六进制');

    // 同进程复读：id 不变。
    const first = records.get().matches[0];
    assert.equal(first.id, appended.id, 'get() 复读不得重算 id');

    // 落盘文件里的 id 与 append 返回的一致（证明是持久化的，不是读时算的）。
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'pvp', 'records.json'), 'utf8'));
    assert.equal(onDisk.matches[0].id, appended.id, 'id 必须落盘');

    // 新实例复读（模拟重启）：id 仍然不变。
    const store2 = createStore(dir);
    const records2 = createPvpRecords({ store: store2, now: () => 1_999_999_999_999, randomBytes: crypto.randomBytes });
    const reread = records2.get().matches[0];
    assert.equal(reread.id, appended.id, '重启后复读不得重算 id（roomCode 已不在记录里）');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S-5：同 ts + 同 game、不同房间码的两局 id 必须不同（不得撞 id）', () => {
  const dir = tmpDir('idunique');
  try {
    const store = createStore(dir);
    const records = createPvpRecords({ store, now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });
    const a = records.append(rec({ roomCode: 'K7M2Q9', ts: 1_700_000_000_000, game: 'xiangqi' }));
    const b = records.append(rec({ roomCode: 'W3X8YZ', ts: 1_700_000_000_000, game: 'xiangqi' }));
    assert.notEqual(a.id, b.id, '不同房间码必须得到不同 id');

    // 复读后仍然不同（修复前两局复读后 id 会撞成同一个）。
    const matches = records.get().matches;
    assert.equal(matches.length, 2);
    assert.notEqual(matches[0].id, matches[1].id, '复读后 id 不得相撞');
    assert.equal(matches[0].id, a.id);
    assert.equal(matches[1].id, b.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('S-5：非法 / 缺失的持久化 id 会被重新计算（脏数据兜底）', () => {
  const dir = tmpDir('iddirty');
  try {
    const store = createStore(dir);
    const records = createPvpRecords({ store, now: () => 1_700_000_000_000, randomBytes: crypto.randomBytes });
    // 手工写入脏 id（超长 / 含非法字符 / 非字符串）。
    store.write('pvpRecords', {
      version: 1,
      matches: [
        { id: 'not-hex!!', ts: 1, game: 'xiangqi', mode: 'duel', via: 'lan', outcome: 'win', opponent: '', metrics: {}, reconnects: 0 },
        { id: 'abcdef0123', ts: 2, game: 'xiangqi', mode: 'duel', via: 'lan', outcome: 'win', opponent: '', metrics: {}, reconnects: 0 },
        { id: 12345, ts: 3, game: 'xiangqi', mode: 'duel', via: 'lan', outcome: 'win', opponent: '', metrics: {}, reconnects: 0 }
      ]
    });
    const matches = records.get().matches;
    assert.equal(matches.length, 3);
    for (const m of matches) {
      assert.match(m.id, /^[0-9a-f]{8}$/, `脏 id 必须被重算：${m.id}`);
    }
    const ids = new Set(matches.map((m) => m.id));
    assert.equal(ids.size, 3, '重算后 id 仍需唯一');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
