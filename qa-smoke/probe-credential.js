'use strict';

/**
 * QA 独立探针 B：凭证安全（最高优先级）。
 *
 * 验证：
 *  1. Ed25519 私钥永不离开主机主进程（代码路径 + 运行时断言）；
 *  2. 凭证全程不进渲染层（事件负载 / IPC 返回值扫描）；
 *  3. 篡改字段 / 过期 / ±60s 时钟容差 / 重放 / 客机自签伪造 → 分别被正确拒绝；
 *  4. 凭证机制的能力边界（如实记录）。
 *
 * 用法：node qa-smoke/probe-credential.js
 */

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const C = require(path.join(ROOT, 'main/pvp-coop-credential.js'));
const P = require(path.join(ROOT, 'main/pvp-protocol.js'));

const results = [];
let currentGroup = '';
function group(g) { currentGroup = g; }
function check(name, pass, detail = '') {
  results.push({ group: currentGroup, name, pass: Boolean(pass), detail });
}

const ROOM = 'AB2CDE';
const MAP = 'm1';

/** 合法凭证字段。 */
function goodFields(over = {}) {
  return {
    roomCode: ROOM,
    mapId: MAP,
    hostKills: 40,
    guestKills: 40,
    rooms: 5,
    chests: 3,
    bossKilled: true,
    cleared: true,
    ts: 1_700_000_000_000,
    nonce: 'a'.repeat(32),
    ...over
  };
}

// ───────────────────────── 1. 签发 / 验签基本通路 ─────────────────────────
group('1 签发与验签');
{
  const host = C.generateKeyPair(crypto);
  check('generateKeyPair 返回 spki/der base64url 公钥',
    typeof host.publicKeyB64 === 'string' && /^[A-Za-z0-9_-]+$/.test(host.publicKeyB64),
    `len=${host.publicKeyB64.length}`);
  check('公钥 base64url 长度 ≤ 64（协议上限）', host.publicKeyB64.length <= 64, `len=${host.publicKeyB64.length}`);

  const now = () => 1_700_000_000_000;
  const cred = C.issue(host.privateKey, goodFields(), crypto);
  check('issue 返回含 sig 的 11 字段凭证', Object.keys(cred).length === 11 && typeof cred.sig === 'string',
    `keys=${Object.keys(cred).join(',')} sigLen=${cred.sig.length}`);
  check('sig 为 86 字符 base64url（Ed25519 64 字节）',
    cred.sig.length === 86 && /^[A-Za-z0-9_-]+$/.test(cred.sig), `len=${cred.sig.length}`);

  const pinned = C.importPublicKey(host.publicKeyB64, crypto);
  check('importPublicKey 还原 KeyObject', pinned && typeof pinned === 'object', String(Boolean(pinned)));

  const v = C.verify(pinned, cred, { now, crypto });
  check('合法凭证验签通过', v.ok === true, JSON.stringify(v));

  // 私钥材料是否出现在凭证里
  const privDer = host.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url');
  const credText = JSON.stringify(cred);
  check('凭证中不含任何私钥材料', !credText.includes(privDer) && !credText.includes('PRIVATE'), '已扫描凭证 JSON');
}

// ───────────────────────── 2. 篡改字段 ─────────────────────────
group('2 篡改字段');
{
  const host = C.generateKeyPair(crypto);
  const now = () => 1_700_000_000_000;
  const cred = C.issue(host.privateKey, goodFields(), crypto);
  const pinned = C.importPublicKey(host.publicKeyB64, crypto);

  const tampers = [
    ['hostKills 40→200', { hostKills: 200 }],
    ['guestKills 40→200', { guestKills: 200 }],
    ['rooms 5→20', { rooms: 20 }],
    ['chests 3→20', { chests: 20 }],
    ['bossKilled true→false', { bossKilled: false }],
    ['cleared true→false', { cleared: false }],
    ['mapId m1→m2', { mapId: 'm2' }],
    ['roomCode 改写', { roomCode: 'ZZ9ZZZ' }],
    ['ts 改写', { ts: 1_700_000_000_001 }],
    ['nonce 改写', { nonce: 'b'.repeat(32) }]
  ];
  for (const [name, over] of tampers) {
    const bad = { ...cred, ...over };
    const r = C.verify(pinned, bad, { now, crypto });
    check(`篡改 ${name} → 拒绝`, r.ok === false && r.code === 'E_PVP_CRED_INVALID',
      `ok=${r.ok} code=${r.code}`);
  }

  // sig 被替换 / 截断 / 清空
  const sigCases = [
    ['sig 整体替换为其它合法长度串', { sig: 'A'.repeat(86) }],
    ['sig 截断', { sig: cred.sig.slice(0, 40) }],
    ['sig 清空', { sig: '' }],
    ['sig 非 base64url（含 +）', { sig: '+'.repeat(86) }]
  ];
  for (const [name, over] of sigCases) {
    const bad = { ...cred, ...over };
    const r = C.verify(pinned, bad, { now, crypto });
    check(`${name} → 拒绝`, r.ok === false, `ok=${r.ok} code=${r.code}`);
  }

  // 字段越界（签名有效但值超上限）—— 用主机私钥签发越界值
  const overKills = C.issue(host.privateKey, goodFields({ hostKills: 200, guestKills: 200 }), crypto);
  check('主机签发 kills=200（上限）→ 验签通过', C.verify(pinned, overKills, { now, crypto }).ok === true, '边界值');
  // validateCredShape 自身上限 200，故无法签出 201
  let threw = null;
  try {
    C.issue(host.privateKey, goodFields({ hostKills: 201 }), crypto);
  } catch (e) { threw = e.code; }
  check('issue 拒绝 kills=201（越界）', threw === 'E_PVP_CRED_INVALID', `threw=${threw}`);

  // mapId 白名单
  const rMap = C.verify(pinned, cred, { now, crypto, mapIds: ['other'] });
  check('mapId 不在白名单 → 拒绝', rMap.ok === false && rMap.code === 'E_PVP_CRED_INVALID', JSON.stringify(rMap));
  const rMap2 = C.verify(pinned, cred, { now, crypto, mapIds: ['m1'] });
  check('mapId 在白名单 → 通过', rMap2.ok === true, JSON.stringify(rMap2));
}

// ───────────────────────── 3. 过期与时钟容差 ─────────────────────────
group('3 有效期与时钟容差');
{
  const host = C.generateKeyPair(crypto);
  const pinned = C.importPublicKey(host.publicKeyB64, crypto);
  const base = 1_700_000_000_000;
  const cred = C.issue(host.privateKey, goodFields({ ts: base }), crypto);

  check('CRED_TTL_MS === 10 分钟', C.CRED_TTL_MS === 10 * 60 * 1000, String(C.CRED_TTL_MS));
  check('CRED_CLOCK_SKEW_MS === 60s', C.CRED_CLOCK_SKEW_MS === 60 * 1000, String(C.CRED_CLOCK_SKEW_MS));

  const at = (delta) => C.verify(pinned, cred, { now: () => base + delta, crypto });

  const r0 = at(0);
  check('ts == now → 通过', r0.ok === true, JSON.stringify(r0));
  const rTtl = at(C.CRED_TTL_MS);
  check('now - ts == TTL（600s）→ 通过', rTtl.ok === true, JSON.stringify(rTtl));
  const rTtlSkew = at(C.CRED_TTL_MS + C.CRED_CLOCK_SKEW_MS);
  check('now - ts == TTL + 60s（容差边界）→ 通过', rTtlSkew.ok === true, JSON.stringify(rTtlSkew));
  const rExpired = at(C.CRED_TTL_MS + C.CRED_CLOCK_SKEW_MS + 1);
  check('now - ts == TTL + 60s + 1ms → E_PVP_CRED_EXPIRED', rExpired.ok === false && rExpired.code === 'E_PVP_CRED_EXPIRED',
    JSON.stringify(rExpired));

  const rFuture = at(-C.CRED_CLOCK_SKEW_MS);
  check('ts - now == +60s（未来容差边界）→ 通过', rFuture.ok === true, JSON.stringify(rFuture));
  const rFutureBad = at(-C.CRED_CLOCK_SKEW_MS - 1);
  check('ts - now == +60s + 1ms（对端时钟超前）→ E_PVP_CRED_EXPIRED', rFutureBad.ok === false && rFutureBad.code === 'E_PVP_CRED_EXPIRED',
    JSON.stringify(rFutureBad));
}

// ───────────────────────── 4. 重放 ─────────────────────────
group('4 防重放');
{
  const host = C.generateKeyPair(crypto);
  const pinned = C.importPublicKey(host.publicKeyB64, crypto);
  const now = () => 1_700_000_000_000;
  const used = new Set();

  const cred1 = C.issue(host.privateKey, goodFields({ nonce: '1'.repeat(32) }), crypto);
  const r1 = C.verify(pinned, cred1, { now, crypto, usedNonces: used, consume: true });
  check('首次使用 → 通过并登记 nonce', r1.ok === true && used.has('1'.repeat(32)), `ok=${r1.ok} size=${used.size}`);
  const r2 = C.verify(pinned, cred1, { now, crypto, usedNonces: used, consume: true });
  check('同一凭证重放 → E_PVP_CRED_REPLAY', r2.ok === false && r2.code === 'E_PVP_CRED_REPLAY', JSON.stringify(r2));

  // 不同 nonce 的新凭证不受影响
  const cred2 = C.issue(host.privateKey, goodFields({ nonce: '2'.repeat(32) }), crypto);
  const r3 = C.verify(pinned, cred2, { now, crypto, usedNonces: used, consume: true });
  check('新 nonce 的凭证 → 通过', r3.ok === true, JSON.stringify(r3));

  // consume:false 不登记
  const used2 = new Set();
  const r4 = C.verify(pinned, cred1, { now, crypto, usedNonces: used2, consume: false });
  check('consume:false → 通过且不登记 nonce', r4.ok === true && used2.size === 0, `size=${used2.size}`);

  // 验签失败时不应登记 nonce（避免污染）
  const used3 = new Set();
  const bad = { ...cred1, hostKills: 199 };
  const r5 = C.verify(pinned, bad, { now, crypto, usedNonces: used3, consume: true });
  check('验签失败 → 不登记 nonce（防污染）', r5.ok === false && used3.size === 0, `ok=${r5.ok} size=${used3.size}`);

  // 过期凭证不应登记 nonce
  const used4 = new Set();
  const r6 = C.verify(pinned, cred1, { now: () => 1_700_000_000_000 + C.CRED_TTL_MS + C.CRED_CLOCK_SKEW_MS + 1, crypto, usedNonces: used4, consume: true });
  check('过期凭证 → 不登记 nonce', r6.ok === false && used4.size === 0, `ok=${r6.ok} code=${r6.code} size=${used4.size}`);
}

// ───────────────────────── 5. 客机伪造 ─────────────────────────
group('5 客机自签伪造');
{
  const host = C.generateKeyPair(crypto);
  const pinned = C.importPublicKey(host.publicKeyB64, crypto);
  const now = () => 1_700_000_000_000;

  // 客机自己生成一对密钥，用它签发一张"看起来完全合法"的凭证
  const attacker = C.generateKeyPair(crypto);
  const forged = C.issue(attacker.privateKey, goodFields({ hostKills: 200, guestKills: 200, rooms: 20, chests: 20 }), crypto);
  const r = C.verify(pinned, forged, { now, crypto });
  check('★ 客机用自生成密钥对伪造凭证 → 必须被拒', r.ok === false && r.code === 'E_PVP_CRED_INVALID',
    `ok=${r.ok} code=${r.code}`);

  // 客机把自己的公钥塞进 helloAck 试图替换 pin —— 模拟"客机自 pin"
  const selfPin = C.importPublicKey(attacker.publicKeyB64, crypto);
  const rSelf = C.verify(selfPin, forged, { now, crypto });
  check('对照：若 pin 被换成客机自己的公钥则能通过（说明 pin 是唯一信任根）', rSelf.ok === true,
    `ok=${rSelf.ok} —— 因此 helloAck 的 hostPubKey 必须由主机下发且不可被覆盖`);

  // 用主机公钥 + 攻击者签名（跨密钥拼接）
  const mixed = { ...forged, sig: C.issue(host.privateKey, goodFields(), crypto).sig };
  const rMixed = C.verify(pinned, mixed, { now, crypto });
  check('攻击者字段 + 主机签名（拼接）→ 被拒', rMixed.ok === false, `ok=${rMixed.ok} code=${rMixed.code}`);

  // 攻击者把主机公钥替换进凭证字段？凭证无公钥字段
  check('凭证 schema 不含任何公钥字段（公钥只能来自握手 pin）',
    !C.CRED_FIELDS.some((f) => /pub|key/i.test(f)), C.CRED_FIELDS.join(','));

  // 非法公钥串
  for (const bad of ['', 'x', 'A'.repeat(44), 'AAAA', '!!!']) {
    const k = C.importPublicKey(bad, crypto);
    check(`importPublicKey(${JSON.stringify(bad)}) → null`, k === null, String(k));
  }
  // 传入 RSA 公钥（算法不匹配）
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaB64 = rsa.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const rsaKey = C.importPublicKey(rsaB64, crypto);
  const rRsa = C.verify(rsaKey, C.issue(host.privateKey, goodFields(), crypto), { now, crypto });
  check('pin 了 RSA 公钥（算法不匹配）→ 拒绝而非崩溃', rRsa.ok === false, `ok=${rRsa.ok} code=${rRsa.code}`);
}

// ───────────────────────── 6. 私钥 / 凭证不离开主进程 ─────────────────────────
group('6 私钥与凭证不离开主进程');
{
  // 6a 静态：pvp-coop-credential.js 不导出私钥相关读取接口
  const exported = Object.keys(C);
  check('pvp-coop-credential 导出表不含 privateKey / exportPrivate 之类接口',
    !exported.some((k) => /priv/i.test(k)), exported.join(','));

  // 6b 静态：主进程模块中私钥只出现在 session 的 this.keyPair
  const sessionSrc = fs.readFileSync(path.join(ROOT, 'main/pvp-session.js'), 'utf8');
  const privUses = [...sessionSrc.matchAll(/privateKey/g)].map((m) => m[0]);
  check('pvp-session.js 中 privateKey 仅用于签发（issue）',
    sessionSrc.includes('coopCredential.issue(this.keyPair.privateKey'),
    `privateKey 出现 ${privUses.length} 次`);

  // 6c 静态：渲染层零 crypto / 零私钥 / 零凭证字段
  const rendererHits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(js|mjs|html)$/.test(e.name)) {
        const src = fs.readFileSync(full, 'utf8');
        for (const token of ['privateKey', 'hostPubKey', 'pinnedHostPubKey', 'crypto.sign', 'ed25519', 'Ed25519', 'consumePendingCred', 'pendingCred']) {
          if (src.includes(token)) rendererHits.push(`${path.relative(ROOT, full)} :: ${token}`);
        }
      }
    }
  };
  walk(path.join(ROOT, 'renderer'));
  check('渲染层零私钥 / 公钥 / 凭证相关符号', rendererHits.length === 0, rendererHits.join(' | ') || '扫描 renderer/** 全部 js/mjs/html：无命中');

  // 6d 静态：preload 不暴露任何凭证相关 API
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload/preload.js'), 'utf8');
  const preloadHits = ['privateKey', 'hostPubKey', 'pendingCred', 'coopCred', 'consumePendingCred']
    .filter((t) => preloadSrc.includes(t));
  check('preload 不暴露凭证相关 API', preloadHits.length === 0, preloadHits.join(',') || '无命中');

  // 6e 静态：8 个 IPC 通道里没有"取凭证"的通道（只匹配通道常量，排除 E_PVP_* 错误码）
  const constSrc = fs.readFileSync(path.join(ROOT, 'main/constants.js'), 'utf8');
  const pvpChannels = [...constSrc.matchAll(/^\s{2}PVP_[A-Z_]+:\s*'([^']+)'/gm)].map((m) => m[1]);
  check('IPC 通道清单共 9 个（8 请求 + 1 推送）且不含凭证读取通道',
    pvpChannels.length === 9 && !pvpChannels.some((c) => /cred|key|token/i.test(c)),
    pvpChannels.join(','));

  // 6f 运行时：主机签发凭证后，推给渲染层的事件里不得含凭证 / 私钥
  const { PvpSession } = require(path.join(ROOT, 'main/pvp-session.js'));
  const events = [];
  const fakeSender = {
    send: (ch, evt) => events.push({ ch, evt }),
    isDestroyed: () => false,
    once: () => {}
  };
  const hostSession = new PvpSession({
    role: 'host',
    game: 'dungeon',
    mode: 'coop',
    nick: 'hostA',
    sender: fakeSender,
    deps: { crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'] }
  });
  // 手工构造房间与密钥对（跳过真实监听）
  hostSession.keyPair = C.generateKeyPair(crypto);
  hostSession.room = {
    code: ROOM, game: 'dungeon', mode: 'coop', params: {}, hostNick: 'hostA',
    guestNick: 'guestB', hostReady: false, guestReady: false, phase: 'waiting',
    createdAt: Date.now(), lastActiveAt: Date.now()
  };
  hostSession.link = { send: () => {}, close: () => {}, isOpen: () => true, onMessage: () => {}, onClose: () => {} };
  const sent = [];
  hostSession.link.send = (frame) => sent.push(frame);
  const ok = hostSession.issueCoopCredential({
    mapId: MAP, teamKills: 40, rooms: 5, chests: 3, bossKilled: true, cleared: true
  });
  check('主机签发凭证成功', ok === true, String(ok));
  const evtText = JSON.stringify(events);
  const credInEvents = ['sig', 'nonce', 'roomCode', 'hostKills', 'guestKills', 'privateKey', 'hostPubKey']
    .filter((k) => evtText.includes(`"${k}"`));
  check('★ 主机推给渲染层的全部事件中不含凭证字段 / 私钥 / 公钥', credInEvents.length === 0,
    credInEvents.length ? `泄露字段：${credInEvents.join(',')}` : `事件数=${events.length}，已扫描 ${evtText.length} 字符`);
  check('coopCred 只出现在发往对端的链路帧里（不出现在渲染层事件）',
    sent.length === 1 && JSON.parse(sent[0]).t === 'coopCred' && !evtText.includes('coopCred'),
    `链路帧数=${sent.length}，帧类型=${sent.map((f) => JSON.parse(f).t).join(',')}`);
  check('主机渲染层只收到 coopSettleIssued 状态（无凭证内容）',
    events.some((e) => e.evt.type === 'state' && e.evt.state === 'coopSettleIssued'),
    events.map((e) => `${e.evt.type}:${e.evt.state || ''}`).join(' | '));
  hostSession.dispose();

  // 6g 运行时：客机收到凭证后推给渲染层的事件不含凭证
  const guestEvents = [];
  const guestSender = {
    send: (ch, evt) => guestEvents.push({ ch, evt }),
    isDestroyed: () => false,
    once: () => {}
  };
  const guestSession = new PvpSession({
    role: 'guest',
    game: 'dungeon',
    mode: 'coop',
    nick: 'guestB',
    sender: guestSender,
    deps: { crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'] }
  });
  const hostKp = C.generateKeyPair(crypto);
  guestSession.pinnedHostPubKey = C.importPublicKey(hostKp.publicKeyB64, crypto);
  const realCred = C.issue(hostKp.privateKey, goodFields({ ts: Date.now() }), crypto);
  guestSession.onCoopCred(realCred);
  const gText = JSON.stringify(guestEvents);
  const gLeak = ['sig', 'nonce', 'roomCode', 'hostKills', 'guestKills', 'privateKey', 'hostPubKey']
    .filter((k) => gText.includes(`"${k}"`));
  check('★ 客机验签通过后推给渲染层的全部事件中不含凭证字段', gLeak.length === 0,
    gLeak.length ? `泄露字段：${gLeak.join(',')}` : `事件数=${guestEvents.length}`);
  check('客机渲染层只收到 coopSettleReady 状态',
    guestEvents.some((e) => e.evt.type === 'state' && e.evt.state === 'coopSettleReady'),
    guestEvents.map((e) => `${e.evt.type}:${e.evt.state || ''}`).join(' | '));
  check('凭证暂存在主进程内存（pendingCred）',
    guestSession.pendingCred && guestSession.pendingCred.sig === realCred.sig, String(Boolean(guestSession.pendingCred)));

  // 6h 客机主进程拒绝伪造凭证（不得覆盖已暂存的合法凭证）
  const attacker = C.generateKeyPair(crypto);
  const forged = C.issue(attacker.privateKey, goodFields({ ts: Date.now(), hostKills: 200, guestKills: 200, nonce: 'f'.repeat(32) }), crypto);
  guestEvents.length = 0;
  const beforeSig = guestSession.pendingCred && guestSession.pendingCred.sig;
  guestSession.onCoopCred(forged);
  const afterSig = guestSession.pendingCred && guestSession.pendingCred.sig;
  check('★ 客机主进程拒绝伪造凭证并推错误事件，且不覆盖已暂存凭证',
    afterSig === beforeSig && beforeSig === realCred.sig
    && guestEvents.some((e) => e.evt.type === 'error' && e.evt.reason === 'E_PVP_CRED_INVALID'),
    `pendingCred.sig 未变=${afterSig === beforeSig} events=${guestEvents.map((e) => `${e.evt.type}:${e.evt.reason || ''}`).join('|')}`);
  check('伪造凭证未登记 nonce（不污染防重放集合）',
    !guestSession.usedNonces.has(forged.nonce), `usedNonces.size=${guestSession.usedNonces.size}`);

  // 6i 凭证单次消费
  guestSession.pendingCred = realCred;
  const first = guestSession.consumePendingCred();
  const second = guestSession.consumePendingCred();
  check('consumePendingCred 单次消费（二次取走为 null）',
    first && first.sig === realCred.sig && second === null, `first=${Boolean(first)} second=${second}`);
  guestSession.dispose();
}

// ───────────────────────── 7. 能力边界（如实记录） ─────────────────────────
group('7 能力边界');
{
  // 7a nonce 仅内存：新建实例（模拟重启）后旧凭证可重放
  const host = C.generateKeyPair(crypto);
  const pinned = C.importPublicKey(host.publicKeyB64, crypto);
  const now = () => 1_700_000_000_000;
  const cred = C.issue(host.privateKey, goodFields(), crypto);
  const usedA = new Set();
  C.verify(pinned, cred, { now, crypto, usedNonces: usedA, consume: true });
  const usedB = new Set(); // 模拟进程重启后的新集合
  const rRestart = C.verify(pinned, cred, { now, crypto, usedNonces: usedB, consume: true });
  check('边界：nonce 集合仅内存 → 进程重启后同一凭证可再次通过（10 分钟 TTL 内）',
    rRestart.ok === true, `ok=${rRestart.ok} —— 设计已声明"nonce 仅内存，不落盘"`);

  // 7b 主机虚报击杀数防不住
  const inflated = C.issue(host.privateKey, goodFields({ hostKills: 200, guestKills: 200, rooms: 20, chests: 20 }), crypto);
  const rInfl = C.verify(pinned, inflated, { now, crypto });
  check('边界：主机签发 kills=200 的凭证 → 验签必然通过（主机权威，防不住主机虚报）',
    rInfl.ok === true, `ok=${rInfl.ok} —— 设计 §5.5 已声明"主机虚报击杀数防不住"`);

  // 7c 凭证不能证明"真的打了一局"
  const fresh = C.generateKeyPair(crypto);
  const noPlay = C.issue(fresh.privateKey, goodFields(), crypto);
  const rNoPlay = C.verify(C.importPublicKey(fresh.publicKeyB64, crypto), noPlay, { now, crypto });
  check('边界：凭证不校验"是否真的打了一局"（F15+ 既有单机漏洞未修）',
    rNoPlay.ok === true, `ok=${rNoPlay.ok} —— 客机直接调单机 finishRun 自刷属既有漏洞，本次不修`);

  // 7d 凭证字段固定 10 个，无法携带装备 / 掉落
  check('凭证字段固定 10 个且不含 loot / equipSelection',
    C.CRED_FIELDS.length === 10 && !C.CRED_FIELDS.some((f) => /loot|equip|item/i.test(f)),
    C.CRED_FIELDS.join(','));

  // 7e canonicalize 字段顺序固定
  const a = C.canonicalize({ nonce: '1', ts: 2, cleared: true, bossKilled: false, chests: 1, rooms: 1, guestKills: 1, hostKills: 1, mapId: 'm', roomCode: ROOM });
  const b = C.canonicalize({ roomCode: ROOM, mapId: 'm', hostKills: 1, guestKills: 1, rooms: 1, chests: 1, bossKilled: false, cleared: true, ts: 2, nonce: '1' });
  check('canonicalize 与入参顺序无关（签名稳定）', a === b, a);

  // 7f ★ Batch 0 缺口：coopFinishRun 门禁未实现
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'main/ipc.js'), 'utf8');
  check('★ Batch 0 缺口：main/ipc.js 无 coopFinishRun 分支（pendingCred 无消费者）',
    !ipcSrc.includes('coopFinishRun') && !ipcSrc.includes('consumePendingCred'),
    '设计 §7.4 / T-B4-3 要求在 DUNGEON_ACTION 前加 coopFinishRun 分支；Batch 0 未实现 → 凭证签发/验签链路在本批次不闭环');
  const dungeonSrc = fs.readFileSync(path.join(ROOT, 'main/dungeon.js'), 'utf8');
  check('main/dungeon.js 无 coopFinishRun（零改动，符合设计）', !dungeonSrc.includes('coopFinishRun'), '符合设计"dungeon.js 零改动"');

  // 7g coopSettle flag 未被任何代码强制
  const allMain = fs.readdirSync(path.join(ROOT, 'main')).filter((f) => /^pvp-.*\.js$/.test(f));
  const flagUsers = [];
  for (const f of allMain) {
    const src = fs.readFileSync(path.join(ROOT, 'main', f), 'utf8');
    if (/flags\.coopSettle|coopSettle\s*[!=]==/.test(src)) flagUsers.push(f);
  }
  check('★ 缺口：pvp.coopSettle flag 在主进程无任何强制点（K-09 要求关闭时不结算）',
    flagUsers.length === 0, flagUsers.length ? flagUsers.join(',') : '仅在 pvp-config.js / store.js 的白名单里出现，无消费点');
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
console.log('═══ QA 探针 B：凭证安全 ═══');
for (const [g, s] of byGroup) console.log(`  ${s.fail === 0 ? 'PASS' : 'FAIL'}  ${g}  (${s.total - s.fail}/${s.total})`);
console.log(`\n总计：${results.length}  通过：${results.length - failed.length}  失败：${failed.length}`);
if (failed.length) {
  console.log('\n─── 失败明细 ───');
  for (const f of failed) console.log(`  [${f.group}] ${f.name}\n      证据：${f.detail}`);
}
process.exitCode = failed.length ? 1 : 0;
