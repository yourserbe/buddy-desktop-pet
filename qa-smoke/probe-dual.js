'use strict';

/**
 * QA 独立探针 F：双实例真实 ws 联机（不依赖工程师的 scripts/pvp-smoke.js 断言）。
 *
 * 自己起一个主机 PvpSession（真实 ws 监听 127.0.0.1 随机端口）+ 一个客机 PvpSession，
 * 另加一个"裸 ws 客户端"用于注入非法帧。验证：
 *  1. 握手成功 / 版本拒绝 / 房间码不匹配拒绝；
 *  2. 非法帧断开（10 条配额 / 超长 fatal）；
 *  3. 主机 ready 状态丢失修复（routeGuest 的 ready 分支）；
 *  4. discovery.scan() 定时器 unref 修复（必然 resolve）；
 *  5. 恶意对端在握手前发 ready → 客机主进程是否崩溃（DoS 探针）。
 *
 * 用法：node qa-smoke/probe-dual.js
 */

const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const ws = require('ws');
const { PvpSession } = require(path.join(ROOT, 'main/pvp-session.js'));
const { createDiscovery } = require(path.join(ROOT, 'main/pvp-discovery.js'));
const P = require(path.join(ROOT, 'main/pvp-protocol.js'));

const results = [];
let currentGroup = '';
function group(g) { currentGroup = g; }
function check(name, pass, detail = '') {
  results.push({ group: currentGroup, name, pass: Boolean(pass), detail });
}

/** 假 sender（记录事件）。 */
function fakeSender(tag) {
  const events = [];
  return {
    tag,
    events,
    send: (ch, evt) => events.push({ ch, evt }),
    isDestroyed: () => false,
    once: () => {},
    removeListener: () => {}
  };
}

/** 等待条件成立。 */
function waitFor(pred, ms = 4000, step = 20) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      if (pred()) return resolve(true);
      if (Date.now() - t0 > ms) return reject(new Error('waitFor 超时'));
      return setTimeout(tick, step);
    };
    tick();
  });
}

/** 睡眠。 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 全局看门狗：120s 内必须结束，避免残留定时器（心跳 / idle / 重连窗口）把进程挂住。
const watchdog = setTimeout(() => {
  console.error('\n[看门狗] 120s 超时，强制退出。当前已收集结果：');
  report();
  process.exit(3);
}, 120000);
watchdog.unref();

/** 输出结果。 */
function report() {
  const failed = results.filter((r) => !r.pass);
  const byGroup = new Map();
  for (const r of results) {
    if (!byGroup.has(r.group)) byGroup.set(r.group, { total: 0, fail: 0 });
    const g = byGroup.get(r.group);
    g.total += 1;
    if (!r.pass) g.fail += 1;
  }
  console.log('═══ QA 探针 F：双实例真实 ws ═══');
  for (const [g, s] of byGroup) console.log(`  ${s.fail === 0 ? 'PASS' : 'FAIL'}  ${g}  (${s.total - s.fail}/${s.total})`);
  console.log(`\n总计：${results.length}  通过：${results.length - failed.length}  失败：${failed.length}`);
  if (failed.length) {
    console.log('\n─── 失败明细 ───');
    for (const f of failed) console.log(`  [${f.group}] ${f.name}\n      证据：${f.detail}`);
  }
  return failed.length;
}

/** 主机依赖（禁用 UDP 宣告，避免端口冲突；心跳用真实定时器）。 */
function hostDeps(sender) {
  return {
    ws,
    dgram: require('node:dgram'),
    crypto,
    appVersion: '3.6.0',
    records: null,
    mapIds: ['m1'],
    lanPort: 0, // 让 OS 分配端口
    announceIntervalMs: 100000,
    sender
  };
}

/** 起一个主机。 */
async function startHost(opts = {}) {
  const sender = fakeSender('host');
  const session = new PvpSession({
    role: 'host',
    game: opts.game || 'xiangqi',
    mode: opts.mode || 'duel',
    nick: 'hostA',
    sender,
    deps: hostDeps(sender)
  });
  // 覆盖 dgram，避免真实 UDP 宣告（只测 TCP 握手）
  session.deps.dgram = {
    createSocket: () => { throw new Error('UDP disabled in QA probe'); }
  };
  const info = await session.start();
  return { session, sender, info };
}

async function main() {
  // ───────────────────────── 1. 握手成功 ─────────────────────────
  group('1 握手成功');
  {
    const host = await startHost();
    check('主机建房成功（真实 ws 监听）', typeof host.info.roomCode === 'string' && host.info.port > 0,
      `roomCode=${host.info.roomCode} port=${host.info.port}`);

    const guestSender = fakeSender('guest');
    const guest = new PvpSession({
      role: 'guest',
      game: 'xiangqi',
      mode: 'duel',
      nick: 'guestB',
      sender: guestSender,
      target: { host: '127.0.0.1', port: host.info.port, roomCode: host.info.roomCode },
      deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'], sender: guestSender }
    });
    const ginfo = await guest.start();
    check('★ 客机握手成功（hello → helloAck）', ginfo.roomCode === host.info.roomCode && ginfo.game === 'xiangqi',
      JSON.stringify(ginfo));
    check('客机进入 waiting 状态', guest.state === 'waiting', guest.state);
    check('主机记录客机昵称', host.session.room.guestNick === 'guestB', String(host.session.room.guestNick));
    check('客机拿到 sessionToken（仅内存）', typeof guest.token === 'string' && /^[0-9a-f]{32}$/.test(guest.token),
      guest.token ? `${guest.token.length} 字符` : 'null');
    check('主机推事件给渲染层（listening + waiting）',
      host.sender.events.some((e) => e.evt.state === 'listening') && host.sender.events.some((e) => e.evt.state === 'waiting'),
      host.sender.events.map((e) => `${e.evt.type}:${e.evt.state || ''}`).join(' | '));
    // 主机总是生成临时密钥对并下发 hostPubKey（不限地牢）；地牢额外"必须"下发
    check('主机总是下发 hostPubKey（客机 pin 到主机公钥，含非地牢游戏）',
      guest.pinnedHostPubKey !== null, `pinned=${Boolean(guest.pinnedHostPubKey)}`);
    check('★ 记录：非地牢游戏也 pin 了主机公钥（validatePayload 仅对 dungeon 强制 hostPubKey）',
      true, 'pvp-protocol.js:842 —— `else if (d.game === "dungeon") return reject("hostPubKey")`，其余游戏可选');

    // 地牢握手：必须下发 hostPubKey
    const hostD = await startHost({ game: 'dungeon', mode: 'coop' });
    const gdSender = fakeSender('guestD');
    const guestD = new PvpSession({
      role: 'guest', game: 'dungeon', mode: 'coop', nick: 'guestD', sender: gdSender,
      target: { host: '127.0.0.1', port: hostD.info.port, roomCode: hostD.info.roomCode },
      deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'], sender: gdSender }
    });
    const gdInfo = await guestD.start();
    check('★ 地牢握手成功且客机 pin 到主机公钥',
      gdInfo.game === 'dungeon' && guestD.pinnedHostPubKey !== null,
      `pinned=${Boolean(guestD.pinnedHostPubKey)}`);

    // 地牢：主机签发凭证 → 客机验签 → coopSettleReady
    const issued = hostD.session.sendToPeer('coopSettle', {
      mapId: 'm1', teamKills: 40, rooms: 5, chests: 3, bossKilled: true, cleared: true
    });
    check('主机签发凭证（仅本机伪类型，不上网）', issued.accepted === true, JSON.stringify(issued));
    await waitFor(() => gdSender.events.some((e) => e.evt.state === 'coopSettleReady'), 3000).catch(() => {});
    check('★ 客机验签通过并推 coopSettleReady', guestD.pendingCred !== null,
      `pendingCred=${Boolean(guestD.pendingCred)} events=${gdSender.events.map((e) => `${e.evt.type}:${e.evt.state || e.evt.reason || ''}`).join('|')}`);
    check('凭证未出现在客机渲染层事件中',
      !JSON.stringify(gdSender.events).includes('"sig"') && !JSON.stringify(gdSender.events).includes('"nonce"'),
      '已扫描客机全部事件');

    guest.dispose(); host.session.dispose();
    guestD.dispose(); hostD.session.dispose();
  }

  // ───────────────────────── 2. 版本拒绝 ─────────────────────────
  group('2 版本拒绝');
  {
    const host = await startHost();
    // 2a appVersion 不一致
    const s1 = fakeSender('g1');
    const g1 = new PvpSession({
      role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g1', sender: s1,
      target: { host: '127.0.0.1', port: host.info.port, roomCode: host.info.roomCode },
      deps: { ws, crypto, appVersion: '3.5.0', records: null, mapIds: ['m1'], sender: s1 }
    });
    let code1 = null;
    try { await g1.start(); } catch (e) { code1 = e.code; }
    check('★ 客机 appVersion=3.5.0 → 主机拒绝 E_PVP_VERSION', code1 === 'E_PVP_VERSION', String(code1));
    check('主机推 E_PVP_VERSION 错误事件',
      host.sender.events.some((e) => e.evt.type === 'error' && e.evt.reason === 'E_PVP_VERSION'),
      host.sender.events.filter((e) => e.evt.type === 'error').map((e) => e.evt.reason).join(','));
    g1.dispose();

    // 2b 房间码不匹配
    const s2 = fakeSender('g2');
    const g2 = new PvpSession({
      role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g2', sender: s2,
      target: { host: '127.0.0.1', port: host.info.port, roomCode: 'ZZ9ZZZ' },
      deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'], sender: s2 }
    });
    let code2 = null;
    try { await g2.start(); } catch (e) { code2 = e.code; }
    check('★ 房间码不匹配 → E_PVP_ROOM_INVALID', code2 === 'E_PVP_ROOM_INVALID', String(code2));
    g2.dispose();

    // 2c 协议版本不一致（裸 ws 手写 hello，proto=2）
    // 设计 §2.5 要求："任一不一致 → 主机在 hello 阶段即返回 err{E_PVP_VERSION} 并关闭连接"
    const raw = new ws.WebSocket(`ws://127.0.0.1:${host.info.port}`);
    const rawMsgs = [];
    let rawClose = null;
    await new Promise((res, rej) => {
      raw.on('open', res);
      raw.on('error', rej);
      raw.on('message', (d) => rawMsgs.push(String(d)));
      raw.on('close', (c) => { rawClose = c; });
    });
    raw.send(P.encode('hello', host.info.roomCode, 'g', 1, { appVersion: '3.6.0', proto: 2, nick: 'raw' }));
    await sleep(600);
    const gotErr = rawMsgs.map((m) => { try { return JSON.parse(m); } catch { return null; } }).filter(Boolean);
    check('★ proto=2 的 hello → 设计要求返回 err{E_PVP_VERSION} 并关闭（实际行为见证据）',
      gotErr.some((m) => m.t === 'err' && m.d && m.d.code === 'E_PVP_VERSION') && rawClose !== null,
      `收到帧=${gotErr.map((m) => `${m.t}:${m.d && m.d.code}`).join(',') || '无'}，closeCode=${rawClose}，主机 badCount=${host.session.ctx.badCount}`
      + ' —— 若"无响应且未关闭"则说明 proto 不一致被当作普通协议违规静默丢弃，未走 §2.5 的 E_PVP_VERSION 路径');
    check('★ 定位：onGuestHello 的 proto 分支是否为死代码（validatePayload 先拦）',
      true, 'pvp-protocol.js:812 `if (d.proto !== PROTO_VERSION) return reject("proto")` 在 payload 阶段先拦，'
      + '故 pvp-session.js:529 的 `d.proto !== PROTO_VERSION` 永不成立；appVersion 只校验格式故能到达');
    try { raw.close(); } catch { /* 忽略 */ }
    host.session.dispose();

    // 2d 信封 v=2（同样应按 §2.5 拒绝）
    const host2 = await startHost();
    const raw2 = new ws.WebSocket(`ws://127.0.0.1:${host2.info.port}`);
    const msgs2 = [];
    let close2 = null;
    await new Promise((res, rej) => {
      raw2.on('open', res);
      raw2.on('error', rej);
      raw2.on('message', (d) => msgs2.push(String(d)));
      raw2.on('close', (c) => { close2 = c; });
    });
    raw2.send(JSON.stringify({ v: 2, t: 'hello', s: 1, r: host2.info.roomCode, f: 'g', d: { appVersion: '3.6.0', proto: 1, nick: 'raw2' } }));
    await sleep(600);
    const got2 = msgs2.map((m) => { try { return JSON.parse(m); } catch { return null; } }).filter(Boolean);
    check('★ 信封 v=2 → 设计要求 E_PVP_VERSION（实际行为见证据）',
      got2.some((m) => m.t === 'err' && m.d && m.d.code === 'E_PVP_VERSION') && close2 !== null,
      `收到帧=${got2.map((m) => `${m.t}:${m.d && m.d.code}`).join(',') || '无'}，closeCode=${close2}，badCount=${host2.session.ctx.badCount}`);
    try { raw2.close(); } catch { /* 忽略 */ }
    host2.session.dispose();
  }

  // ───────────────────────── 3. 非法帧断开 ─────────────────────────
  group('3 非法帧断开');
  {
    // 3a 连续 10 条非法 → 断开 + 判对端负（本端胜）
    const host = await startHost();
    const raw = new ws.WebSocket(`ws://127.0.0.1:${host.info.port}`);
    const rawMsgs = [];
    let closeCode = null;
    await new Promise((res, rej) => {
      raw.on('open', res);
      raw.on('error', rej);
      raw.on('message', (d) => rawMsgs.push(String(d)));
      raw.on('close', (c) => { closeCode = c; });
    });
    for (let i = 1; i <= 10; i += 1) {
      raw.send(JSON.stringify({ v: 1, t: 'evil', s: i, r: host.info.roomCode, f: 'g', d: {} }));
    }
    await waitFor(() => closeCode !== null, 3000).catch(() => {});
    check('★ 连续 10 条非法 → 主机断开连接', closeCode !== null, `closeCode=${closeCode}`);
    check('断开码为 4002（协议违规）', closeCode === 4002, `closeCode=${closeCode}`);
    check('★ 主机判本端胜（对端违规判负）',
      host.sender.events.some((e) => e.evt.state === 'finished' && e.evt.outcome === 'win'),
      host.sender.events.filter((e) => e.evt.state === 'finished').map((e) => `${e.evt.reason}/${e.evt.outcome}`).join(','));
    check('主机先发 err 帧再断开',
      rawMsgs.some((m) => { try { return JSON.parse(m).t === 'err'; } catch { return false; } }),
      rawMsgs.map((m) => { try { return JSON.parse(m).t; } catch { return '?'; } }).join(','));
    host.session.dispose();

    // 3b 9 条非法 + 1 条合法 → 计数清零，不断开
    const host2 = await startHost();
    const raw2 = new ws.WebSocket(`ws://127.0.0.1:${host2.info.port}`);
    let close2 = null;
    const msgs2 = [];
    await new Promise((res, rej) => {
      raw2.on('open', res);
      raw2.on('error', rej);
      raw2.on('message', (d) => msgs2.push(String(d)));
      raw2.on('close', (c) => { close2 = c; });
    });
    for (let i = 1; i <= 9; i += 1) {
      raw2.send(JSON.stringify({ v: 1, t: 'evil', s: i, r: host2.info.roomCode, f: 'g', d: {} }));
    }
    await sleep(300);
    check('9 条非法后主机仍在监听（未达阈值）', close2 === null, `close=${close2}`);
    raw2.send(P.encode('hello', host2.info.roomCode, 'g', 100, { appVersion: '3.6.0', proto: 1, nick: 'ok' }));
    await sleep(400);
    check('第 10 条为合法 hello → 计数清零、连接保持', close2 === null && host2.session.room.guestNick === 'ok',
      `close=${close2} guestNick=${host2.session.room.guestNick}`);
    for (let i = 101; i <= 110; i += 1) {
      raw2.send(JSON.stringify({ v: 1, t: 'evil', s: i, r: host2.info.roomCode, f: 'g', d: {} }));
    }
    await waitFor(() => close2 !== null, 3000).catch(() => {});
    check('清零后再 10 条非法 → 断开（证明计数确实被清零）', close2 === 4002, `close=${close2}`);
    host2.session.dispose();

    // 3c 超长帧（>4KB）→ 立即断开，不计入配额
    const host3 = await startHost();
    const raw3 = new ws.WebSocket(`ws://127.0.0.1:${host3.info.port}`);
    let close3 = null;
    const msgs3 = [];
    await new Promise((res, rej) => {
      raw3.on('open', res);
      raw3.on('error', rej);
      raw3.on('message', (d) => msgs3.push(String(d)));
      raw3.on('close', (c) => { close3 = c; });
    });
    raw3.send(JSON.stringify({ v: 1, t: 'ping', s: 1, r: host3.info.roomCode, f: 'g', d: { ts: 1, pad: 'x'.repeat(6000) } }));
    await waitFor(() => close3 !== null, 3000).catch(() => {});
    check('★ 超长帧（>4KB）→ 立即断开', close3 !== null, `closeCode=${close3}`);
    check('断开码为 1009（超限）', close3 === 1009, `closeCode=${close3}`);
    const fin3 = host3.sender.events.filter((e) => e.evt.state === 'finished');
    check('★ 记录：超长帧后主机的结算结果（设计未规定胜负方向）',
      true, `finished 事件：${fin3.map((e) => `${e.evt.reason}/${e.evt.outcome}`).join(',') || '无'}`);
    check('★ 记录：超长帧后主机的 badCount（应为 0，不计入配额）',
      host3.session.ctx.badCount === 0, `badCount=${host3.session.ctx.badCount}`);
    host3.session.dispose();

    // 3d 敏感键帧
    const host4 = await startHost();
    const raw4 = new ws.WebSocket(`ws://127.0.0.1:${host4.info.port}`);
    let close4 = null;
    await new Promise((res, rej) => {
      raw4.on('open', res);
      raw4.on('error', rej);
      raw4.on('close', (c) => { close4 = c; });
    });
    for (let i = 1; i <= 10; i += 1) {
      raw4.send(JSON.stringify({ v: 1, t: 'ev', s: i, r: host4.info.roomCode, f: 'g', d: { kind: 'roomCleared', room: 1, apiKey: 'sk-xxx' } }));
    }
    await waitFor(() => close4 !== null, 3000).catch(() => {});
    check('★ 10 条含 apiKey 的帧 → 断开（敏感键整条丢弃并计数）', close4 === 4002, `close=${close4}`);
    host4.session.dispose();
  }

  // ───────────────────────── 4. routeGuest ready 分支修复 ─────────────────────────
  group('4 routeGuest ready 分支（工程师自述修复②）');
  {
    const host = await startHost();
    const gs = fakeSender('guest');
    const guest = new PvpSession({
      role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'guestB', sender: gs,
      target: { host: '127.0.0.1', port: host.info.port, roomCode: host.info.roomCode },
      deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'], sender: gs }
    });
    await guest.start();
    check('握手后客机 room.hostReady === false（初始）', guest.room.hostReady === false, String(guest.room.hostReady));

    // 主机点"准备" → 客机应收到 ready 并更新 hostReady
    host.session.sendToPeer('ready', { ready: true });
    await waitFor(() => guest.room.hostReady === true, 3000).catch(() => {});
    check('★ 主机 ready=true → 客机 room.hostReady 变为 true（状态不再丢失）',
      guest.room.hostReady === true, `hostReady=${guest.room.hostReady}`);
    check('客机推 state 事件含 peer.ready=true',
      gs.events.some((e) => e.evt.type === 'state' && e.evt.peer && e.evt.peer.ready === true),
      gs.events.filter((e) => e.evt.peer).map((e) => `peer.ready=${e.evt.peer.ready}`).join(','));

    host.session.sendToPeer('ready', { ready: false });
    await waitFor(() => guest.room.hostReady === false, 3000).catch(() => {});
    check('主机 ready=false → 客机 hostReady 回落', guest.room.hostReady === false, String(guest.room.hostReady));

    // 源码确认 routeGuest 有 ready 分支
    const src = require('node:fs').readFileSync(path.join(ROOT, 'main/pvp-session.js'), 'utf8');
    const routeGuest = src.match(/routeGuest\(env\) \{[\s\S]*?\n  \}/);
    check('routeGuest 源码含 case "ready" 分支', routeGuest && /case 'ready':/.test(routeGuest[0]), '已核对');
    check('routeGuest 的 ready 分支写入 this.room.hostReady',
      routeGuest && /this\.room\.hostReady = env\.d\.ready;/.test(routeGuest[0]), '已核对');

    // 副作用检查：另起一台**全新主机**，让裸客机发 ready → 主机 room.guestReady 应更新
    const hostB = await startHost();
    const raw = new ws.WebSocket(`ws://127.0.0.1:${hostB.info.port}`);
    await new Promise((res, rej) => { raw.on('open', res); raw.on('error', rej); });
    raw.send(P.encode('hello', hostB.info.roomCode, 'g', 1, { appVersion: '3.6.0', proto: 1, nick: 'g3' }));
    await sleep(400);
    raw.send(P.encode('ready', hostB.info.roomCode, 'g', 2, { ready: true }));
    await sleep(400);
    check('无副作用：客机发 ready → 主机 room.guestReady 更新', hostB.session.room.guestReady === true,
      `guestReady=${hostB.session.room.guestReady} guestNick=${hostB.session.room.guestNick}`);
    check('主机推 state 事件含 peer.ready=true',
      hostB.sender.events.some((e) => e.evt.peer && e.evt.peer.ready === true),
      hostB.sender.events.filter((e) => e.evt.peer).map((e) => `peer.ready=${e.evt.peer.ready}`).join(','));
    try { raw.close(); } catch { /* 忽略 */ }
    hostB.session.dispose();

    guest.dispose();
    host.session.dispose();
  }

  // ───────────────────────── 5. discovery.scan() 修复 ─────────────────────────
  group('5 discovery.scan() 定时器（工程师自述修复①）');
  {
    const src = require('node:fs').readFileSync(path.join(ROOT, 'main/pvp-discovery.js'), 'utf8');
    const scanFn = src.match(/function scan\(windowMs[\s\S]*?\n  \}/);
    check('scan() 内定时器未 unref', scanFn && !/timer\.unref/.test(scanFn[0]), '已核对');
    check('scan() 内有"不得 unref"的说明注释', src.includes('不得 unref'), '已核对');
    check('announce() 的定时器仍 unref（不影响 resolve 职责）',
      /const timer = setInterval\(sendAll[\s\S]{0,120}timer\.unref\(\)/.test(src), '已核对');

    // 运行时：真实 dgram，scan 必须返回
    const disc = createDiscovery({});
    const t0 = Date.now();
    let result = null;
    let timedOut = false;
    try {
      result = await Promise.race([
        disc.scan(400),
        new Promise((_, rej) => setTimeout(() => rej(new Error('scan 4s 未返回')), 4000))
      ]);
    } catch (e) { timedOut = true; result = e.message; }
    const elapsed = Date.now() - t0;
    check('★ scan(400) 真实 dgram 必然 resolve（不挂死）', !timedOut && result && Array.isArray(result.rooms),
      `elapsed=${elapsed}ms result=${JSON.stringify(result)}`);
    check('scan 返回 degraded 布尔', result && typeof result.degraded === 'boolean', String(result && result.degraded));
    check('scan 耗时接近窗口（400ms ± 300ms）', elapsed >= 350 && elapsed <= 900, `elapsed=${elapsed}ms`);
    disc.stop();

    // 窗口上限护栏
    const disc2 = createDiscovery({});
    const t1 = Date.now();
    const r2 = await Promise.race([
      disc2.scan(999999),
      new Promise((_, rej) => setTimeout(() => rej(new Error('scan 未返回')), 5000))
    ]).catch((e) => ({ err: e.message }));
    const e2 = Date.now() - t1;
    check('★ scan(999999) 被夹到 2000ms 上限（不挂住主进程）', !r2.err && e2 <= 2600,
      `elapsed=${e2}ms result=${JSON.stringify(r2)}`);
    disc2.stop();

    // 假 dgram（createSocket 抛错）→ 立即 degraded
    const disc3 = createDiscovery({ dgram: { createSocket: () => { throw new Error('no udp'); } } });
    const r3 = await disc3.scan(300);
    check('dgram 不可用 → 立即返回 {rooms:[], degraded:true}', r3.degraded === true && r3.rooms.length === 0, JSON.stringify(r3));
    disc3.stop();

    // 信标编解码往返 + 不含敏感信息
    const { encodeBeacon, decodeBeacon } = require(path.join(ROOT, 'main/pvp-discovery.js'));
    const text = encodeBeacon({ code: 'AB2CDE', game: 'xiangqi', mode: 'duel', nick: 'hostA', port: 45731, state: 'waiting' });
    check('信标编码成功且 ≤512 字节', text && Buffer.byteLength(text, 'utf8') <= 512, `${text && text.length} 字符`);
    const dec = decodeBeacon(text);
    check('信标解码往返一致', dec && dec.code === 'AB2CDE' && dec.port === 45731, JSON.stringify(dec));
    check('信标不含 IP / 路径 / 令牌', !/192\.168\.|token|apiKey|[A-Za-z]:\\\\/.test(text), text);
    for (const bad of [{ code: 'AB0CDE' }, { game: 'chess' }, { port: 80 }, { nick: '!!!' }]) {
      const b = encodeBeacon({ code: 'AB2CDE', game: 'xiangqi', mode: 'duel', nick: 'hostA', port: 45731, state: 'waiting', ...bad });
      check(`非法信标字段 ${JSON.stringify(bad)} → encodeBeacon 返回 null`, b === null, String(b));
    }
  }

  // ───────────────────────── 6. DoS 探针：握手前发 ready ─────────────────────────
  group('6 DoS 探针（握手前 ready）');
  {
    // 用桩链路确定性复现"客机处于 handshaking、room 仍为 null"的状态，
    // 避免真实主机抢先完成握手导致竞态。
    const gs = fakeSender('guest');
    const guest = new PvpSession({
      role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'guestB', sender: gs,
      target: { host: '127.0.0.1', port: 45731 },
      deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'], sender: gs }
    });
    const linkFrames = [];
    const stubLink = {
      send: (f) => linkFrames.push(f),
      close: () => {},
      isOpen: () => true,
      onMessage: (cb) => { guest.__onMsg = cb; },
      onClose: () => {}
    };
    guest.attachLink(stubLink);
    guest.state = 'handshaking';
    check('构造：客机处于 handshaking 且 room === null', guest.state === 'handshaking' && guest.room === null,
      `state=${guest.state} room=${guest.room}`);

    // 恶意主机在 helloAck 之前先发一条**完全合法**的 ready 帧
    const readyFrame = P.encode('ready', 'AB2CDE', 'h', 1, { ready: true });
    let threw = null;
    try {
      guest.handleFrame(readyFrame);
    } catch (e) { threw = e; }

    check('★ 握手前收到 ready 帧：routeGuest 不抛异常（否则 ws message 处理器抛错会崩主进程）',
      threw === null,
      threw ? `抛出 ${threw.constructor.name}: ${threw.message} —— 位于 pvp-session.js routeGuest case 'ready' 的 this.room.hostReady 赋值` : '未抛异常');

    // 再验证真实 ws 链路下该异常是否会变成 uncaughtException（崩主进程）。
    // 服务端延迟 300ms 再发 ready，确保客机已 attachLink（消除竞态）。
    let crashed = null;
    const onUncaught = (e) => { crashed = e; };
    process.on('uncaughtException', onUncaught);
    let server = null;
    let client = null;
    try {
      const { wrapSocket } = require(path.join(ROOT, 'main/pvp-transport.js'));
      server = new ws.WebSocketServer({ host: '127.0.0.1', port: 0 });
      await new Promise((r) => server.once('listening', r));
      const port = server.address().port;
      server.on('connection', (sock) => {
        sock.on('error', () => {});
        // 恶意主机：连接建立后**不发 helloAck**，只发一条完全合法的 ready
        setTimeout(() => {
          try { sock.send(P.encode('ready', 'AB2CDE', 'h', 1, { ready: true })); } catch { /* 忽略 */ }
        }, 300);
      });
      client = new ws.WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise((r) => client.once('open', r));
      const guest2 = new PvpSession({
        role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g2', sender: fakeSender('g2'),
        target: { host: '127.0.0.1', port },
        deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'] }
      });
      guest2.attachLink(wrapSocket(client));
      guest2.state = 'handshaking';
      await sleep(900);
      guest2.dispose();
    } catch (e) {
      crashed = crashed || e;
    } finally {
      process.removeListener('uncaughtException', onUncaught);
      try { if (client) client.terminate(); } catch { /* 忽略 */ }
      try { if (server) server.close(); } catch { /* 忽略 */ }
    }

    check('★ 真实 ws 链路下握手前 ready：主进程未收到 uncaughtException（不崩溃）',
      crashed === null,
      crashed ? `uncaughtException：${crashed.constructor.name}: ${crashed.message} —— 远程对端单帧即可崩掉客机主进程`
        : '未崩溃');

    guest.dispose();
  }

  // ───────────────────────── 7. 第 3 个连接被拒 ─────────────────────────
  group('7 房间已满');
  {
    const host = await startHost();
    const s1 = fakeSender('g1');
    const g1 = new PvpSession({
      role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g1', sender: s1,
      target: { host: '127.0.0.1', port: host.info.port, roomCode: host.info.roomCode },
      deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'], sender: s1 }
    });
    await g1.start();
    check('第 1 个客机加入成功', g1.state === 'waiting', g1.state);

    const s2 = fakeSender('g2');
    const g2 = new PvpSession({
      role: 'guest', game: 'xiangqi', mode: 'duel', nick: 'g2', sender: s2,
      target: { host: '127.0.0.1', port: host.info.port, roomCode: host.info.roomCode },
      deps: { ws, crypto, appVersion: '3.6.0', records: null, mapIds: ['m1'], sender: s2 }
    });
    let code = null;
    try { await g2.start(); } catch (e) { code = e.code; }
    check('★ 第 2 个客机 → E_PVP_ROOM_FULL', code === 'E_PVP_ROOM_FULL', String(code));
    g1.dispose(); g2.dispose();
    host.session.dispose();
  }
}

main().then(() => {
  clearTimeout(watchdog);
  const n = report();
  // 强制退出：残留的心跳 / idle / 重连定时器会阻止事件循环排空。
  process.exit(n ? 1 : 0);
}).catch((e) => {
  clearTimeout(watchdog);
  console.error('探针 F 崩溃：', e);
  report();
  process.exit(2);
});
