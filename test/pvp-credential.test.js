'use strict';

/**
 * Batch 0 / T-B0-4：地牢合作凭证（Ed25519）单测。
 *
 * 覆盖：签发/验签往返、篡改任一字段、错误公钥、重放、过期（含 ±60s 时钟容差）、
 * 字段越界、未知 mapId、canonicalize 字段顺序稳定、credentialId 稳定。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const C = require('../main/pvp-coop-credential');
const { ERR_CODES } = require('../main/pvp-protocol');

const ROOM = 'K7M2Q9';
const MAP_IDS = ['m1', 'm2', 'm3'];

/** @returns {object} 一组合法字段 */
function fields(overrides = {}) {
  return {
    roomCode: ROOM,
    mapId: 'm1',
    hostKills: 40,
    guestKills: 40,
    rooms: 5,
    chests: 2,
    bossKilled: true,
    cleared: true,
    ts: 1_000_000,
    nonce: 'a'.repeat(32),
    ...overrides
  };
}

test('密钥对：生成 / 导出 base64url 公钥 / 导入往返', () => {
  const pair = C.generateKeyPair(crypto);
  assert.equal(typeof pair.publicKeyB64, 'string');
  assert.ok(pair.publicKeyB64.length <= 64, `公钥 base64url 应 ≤64 字符（实际 ${pair.publicKeyB64.length}）`);
  const imported = C.importPublicKey(pair.publicKeyB64, crypto);
  assert.ok(imported, '公钥应可导入');
  assert.equal(C.importPublicKey('@@@not-base64url@@@', crypto), null);
  assert.equal(C.importPublicKey('', crypto), null);
});

test('签发 → 验签往返成功', () => {
  const pair = C.generateKeyPair(crypto);
  const cred = C.issue(pair.privateKey, fields(), crypto);
  assert.equal(typeof cred.sig, 'string');
  assert.ok(cred.sig.length <= 88);
  const result = C.verify(pair.publicKey, cred, {
    now: () => 1_000_000, usedNonces: new Set(), mapIds: MAP_IDS, crypto
  });
  assert.deepEqual(result, { ok: true });
});

test('篡改任一字段 → E_PVP_CRED_INVALID', () => {
  const pair = C.generateKeyPair(crypto);
  const cred = C.issue(pair.privateKey, fields(), crypto);
  const mutations = [
    (c) => { c.hostKills = 41; },
    (c) => { c.guestKills = 41; },
    (c) => { c.rooms = 6; },
    (c) => { c.chests = 3; },
    (c) => { c.bossKilled = false; },
    (c) => { c.cleared = false; },
    (c) => { c.mapId = 'm2'; },
    (c) => { c.roomCode = 'ABCDEF'; },
    (c) => { c.ts = 1_000_001; },
    (c) => { c.nonce = 'b'.repeat(32); }
  ];
  for (const mutate of mutations) {
    const tampered = { ...cred };
    mutate(tampered);
    const result = C.verify(pair.publicKey, tampered, {
      now: () => 1_000_000, usedNonces: new Set(), mapIds: MAP_IDS, crypto
    });
    assert.equal(result.ok, false, `篡改后应验签失败：${JSON.stringify(tampered)}`);
    assert.equal(result.code, 'E_PVP_CRED_INVALID');
  }
});

test('错误公钥 / 无公钥 → E_PVP_CRED_INVALID', () => {
  const host = C.generateKeyPair(crypto);
  const attacker = C.generateKeyPair(crypto);
  const cred = C.issue(host.privateKey, fields(), crypto);
  const opts = { now: () => 1_000_000, usedNonces: new Set(), mapIds: MAP_IDS, crypto };
  assert.equal(C.verify(attacker.publicKey, cred, opts).code, 'E_PVP_CRED_INVALID');
  assert.equal(C.verify(null, cred, opts).code, 'E_PVP_CRED_INVALID');
});

test('重放：同 nonce 二次 → E_PVP_CRED_REPLAY', () => {
  const pair = C.generateKeyPair(crypto);
  const cred = C.issue(pair.privateKey, fields(), crypto);
  const usedNonces = new Set();
  const opts = { now: () => 1_000_000, usedNonces, mapIds: MAP_IDS, crypto, consume: true };
  assert.deepEqual(C.verify(pair.publicKey, cred, opts), { ok: true });
  assert.equal(usedNonces.size, 1, 'consume 应登记 nonce');
  const second = C.verify(pair.publicKey, cred, opts);
  assert.equal(second.ok, false);
  assert.equal(second.code, 'E_PVP_CRED_REPLAY');
});

test('过期：11 分钟前 → EXPIRED；±60s 容差内通过；未来超容差 → EXPIRED', () => {
  const pair = C.generateKeyPair(crypto);
  const base = 10_000_000;
  const cred = C.issue(pair.privateKey, fields({ ts: base }), crypto);
  const verifyAt = (now) => C.verify(pair.publicKey, cred, {
    now: () => now, usedNonces: new Set(), mapIds: MAP_IDS, crypto
  });

  // 恰好 10 分钟 + 60s 容差内 → 通过。
  assert.deepEqual(verifyAt(base + C.CRED_TTL_MS + C.CRED_CLOCK_SKEW_MS), { ok: true });
  // 11 分钟前（超出 TTL + 容差）→ 过期。
  const expired = C.verify(pair.publicKey, cred, {
    now: () => base + C.CRED_TTL_MS + C.CRED_CLOCK_SKEW_MS + 1,
    usedNonces: new Set(), mapIds: MAP_IDS, crypto
  });
  assert.equal(expired.code, 'E_PVP_CRED_EXPIRED');
  // 客机时钟慢 60s 以内 → 通过。
  assert.deepEqual(verifyAt(base - C.CRED_CLOCK_SKEW_MS), { ok: true });
  // 客机时钟慢超过 60s → 过期。
  assert.equal(verifyAt(base - C.CRED_CLOCK_SKEW_MS - 1).code, 'E_PVP_CRED_EXPIRED');
});

test('字段越界与未知 mapId → 拒绝', () => {
  const pair = C.generateKeyPair(crypto);
  const opts = { now: () => 1_000_000, usedNonces: new Set(), mapIds: MAP_IDS, crypto };
  // issue 阶段就拦下越界值。
  assert.throws(() => C.issue(pair.privateKey, fields({ hostKills: 201 }), crypto), /凭证/);
  assert.throws(() => C.issue(pair.privateKey, fields({ rooms: 21 }), crypto), /凭证/);
  assert.throws(() => C.issue(pair.privateKey, fields({ chests: 21 }), crypto), /凭证/);

  // 合法签发但 mapId 不在白名单 → verify 拒绝。
  const cred = C.issue(pair.privateKey, fields({ mapId: 'unknown-map' }), crypto);
  assert.equal(C.verify(pair.publicKey, cred, opts).code, 'E_PVP_CRED_INVALID');
});

test('canonicalize 字段顺序稳定，credentialId 稳定且不含房间码明文', () => {
  const a = C.canonicalize(fields());
  const b = C.canonicalize({
    nonce: 'a'.repeat(32), ts: 1_000_000, cleared: true, bossKilled: true, chests: 2,
    rooms: 5, guestKills: 40, hostKills: 40, mapId: 'm1', roomCode: ROOM
  });
  assert.equal(a, b, '字段顺序必须固定');
  assert.ok(a.startsWith('{"roomCode":'), 'roomCode 必须是第一个字段');

  const pair = C.generateKeyPair(crypto);
  const cred = C.issue(pair.privateKey, fields(), crypto);
  const id1 = C.credentialId(cred);
  const id2 = C.credentialId({ ...cred });
  assert.equal(id1, id2);
  assert.match(id1, /^[0-9a-f]{8}$/);
  assert.ok(!id1.includes(ROOM));
});

test('形状非法（缺字段 / 类型错）→ E_PVP_CRED_INVALID', () => {
  const pair = C.generateKeyPair(crypto);
  const opts = { now: () => 1_000_000, usedNonces: new Set(), mapIds: MAP_IDS, crypto };
  for (const bad of [null, {}, { ...fields(), sig: 'short' }, { ...fields(), nonce: 'x' }, { ...fields(), ts: -1 }]) {
    const result = C.verify(pair.publicKey, bad, opts);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'E_PVP_CRED_INVALID');
  }
});

test('18 个错误码包含凭证三兄弟', () => {
  for (const code of ['E_PVP_CRED_INVALID', 'E_PVP_CRED_REPLAY', 'E_PVP_CRED_EXPIRED']) {
    assert.ok(ERR_CODES.includes(code), `缺少 ${code}`);
  }
});
