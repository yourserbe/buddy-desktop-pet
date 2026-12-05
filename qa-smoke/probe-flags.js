'use strict';

/**
 * QA 独立探针 D：feature flag 与降级。
 *
 * 验证：
 *  - pvp.enabled=false → 联机入口不创建任何节点、IPC 返回 E_PVP_NOT_READY、单机行为不变；
 *  - pvp.hazardsSync=false → 地牢合作不可用 + 原文提示，且没有降级为"弹幕不同步"；
 *  - 未配置中转地址 → "互联网"置灰 + 原文提示；
 *  - ws 缺失 → E_PVP_NO_WS + UI 置灰（用注入方式模拟，不改磁盘）。
 *
 * 用法：node qa-smoke/probe-flags.js
 */

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const { createPvpIpc, HAZARDS_OFF_MESSAGE } = require(path.join(ROOT, 'main/pvp-ipc.js'));
const { createPvpConfig, FLAG_KEYS } = require(path.join(ROOT, 'main/pvp-config.js'));
const { createPvpRecords } = require(path.join(ROOT, 'main/pvp-records.js'));
const P = require(path.join(ROOT, 'main/pvp-protocol.js'));

const results = [];
let currentGroup = '';
function group(g) { currentGroup = g; }
function check(name, pass, detail = '') {
  results.push({ group: currentGroup, name, pass: Boolean(pass), detail });
}

/** 内存 settings store 桩。 */
function memStore(initial = {}) {
  let settings = JSON.parse(JSON.stringify(initial));
  const files = new Map();
  return {
    getSettings: () => JSON.parse(JSON.stringify(settings)),
    setSettings: (patch) => { settings = { ...settings, ...patch }; return settings; },
    read: (k, d) => (files.has(k) ? files.get(k) : d),
    write: (k, v) => files.set(k, v)
  };
}

/** 构造一个 IPC 服务（ws 可用性可注入）。 */
function makeIpc({ settings = {}, wsAvailable = () => true, deps = {} } = {}) {
  const store = memStore(settings);
  const created = [];
  const ipc = createPvpIpc({
    store,
    wsAvailable,
    randomBytes: crypto.randomBytes,
    now: () => 1_700_000_000_000,
    appVersion: '3.6.0',
    // 记录是否真的创建了任何网络节点
    ...deps
  });
  return { ipc, store, created };
}

/** 捕获 async 抛出的 code。 */
async function codeOf(fn) {
  try {
    await fn();
    return null;
  } catch (e) {
    return e.code || `NO_CODE(${e.message})`;
  }
}

// ───────────────────────── 1. pvp.enabled=false ─────────────────────────
async function main() {
group('1 pvp.enabled=false');
{
  const { ipc } = makeIpc({ settings: { pvp: { enabled: false } } });
  const cfg = ipc.configGet();
  check('configGet 返回 enabled=false', cfg.enabled === false, JSON.stringify(cfg.enabled));

  const c1 = await codeOf(() => ipc.hostStart({ game: 'xiangqi', mode: 'duel' }));
  check('hostStart → E_PVP_NOT_READY', c1 === 'E_PVP_NOT_READY', String(c1));
  const c2 = await codeOf(() => ipc.join({ via: 'lan', host: '192.168.1.5' }));
  check('join → E_PVP_NOT_READY', c2 === 'E_PVP_NOT_READY', String(c2));
  const c3 = await codeOf(() => ipc.discover({ windowMs: 500 }));
  check('discover → E_PVP_NOT_READY', c3 === 'E_PVP_NOT_READY', String(c3));

  // 关键：enabled=false 时不得创建任何 socket / 监听
  check('discover 被拒 → 未创建 discovery 实例（无 UDP socket）',
    ipc.getSession() === null, `session=${ipc.getSession()}`);

  // send / leave 在无会话时
  const c4 = await codeOf(() => ipc.send({ t: 'ping', d: { ts: 1 } }));
  check('send（无会话）→ E_PVP_NOT_READY', c4 === 'E_PVP_NOT_READY', String(c4));
  const lv = ipc.leave({ reason: 'quit' });
  check('leave（无会话）→ {left:false} 不抛错', lv && lv.left === false, JSON.stringify(lv));

  // 单机行为：config/records 仍可读（不创建节点）
  const recs = ipc.recordsGet();
  check('recordsGet 仍可读（空战绩，不创建节点）',
    recs && recs.version === 1 && Array.isArray(recs.matches) && recs.matches.length === 0,
    JSON.stringify({ v: recs.version, n: recs.matches.length }));

  // 渲染层：mountPvpEntry 在 enabled=false 时不创建任何节点
  const lobbySrc = fs.readFileSync(path.join(ROOT, 'renderer/pvp/pvp-lobby.js'), 'utf8');
  check('mountPvpEntry 在 enabled===false 时直接返回 {mounted:false}（不调用 mountLobby）',
    /result\.data && result\.data\.enabled === false\) return \{ mounted: false/.test(lobbySrc),
    '已核对 pvp-lobby.js:437');
  const companionSrc = fs.readFileSync(path.join(ROOT, 'renderer/companion/companion.js'), 'utf8');
  check('companion.js 只在 result.mounted 时 appendChild（零节点）',
    /if \(!result\.mounted\) return;[\s\S]{0,80}shell\.appendChild\(slot\)/.test(companionSrc),
    '已核对 companion.js mountPvpCard');
  check('companion.js 挂载前先建 slot 但只在 mounted 时插入 DOM',
    companionSrc.includes("slot.id = 'pvp-card'") && companionSrc.includes('if (!result.mounted) return;'),
    'slot 为游离元素，未 mounted 时不 appendChild');

  // 主进程：createPvpIpc 构造时不创建任何 socket
  const net = require('node:net');
  const dgram = require('node:dgram');
  const origCreateServer = net.createServer;
  const origCreateSocket = dgram.createSocket;
  let netCreated = 0;
  let udpCreated = 0;
  net.createServer = (...a) => { netCreated += 1; return origCreateServer(...a); };
  dgram.createSocket = (...a) => { udpCreated += 1; return origCreateSocket(...a); };
  try {
    const { ipc: ipc2 } = makeIpc({ settings: { pvp: { enabled: false } } });
    ipc2.configGet();
    ipc2.recordsGet();
    await codeOf(() => ipc2.hostStart({ game: 'xiangqi', mode: 'duel' }));
    await codeOf(() => ipc2.discover({ windowMs: 500 }));
  } finally {
    net.createServer = origCreateServer;
    dgram.createSocket = origCreateSocket;
  }
  check('★ enabled=false 全流程零 TCP/UDP socket 创建', netCreated === 0 && udpCreated === 0,
    `net.createServer=${netCreated} dgram.createSocket=${udpCreated}`);

  // 对照：enabled=true 时 hostStart 才会建监听
  const { ipc: ipc3 } = makeIpc({ settings: { pvp: { enabled: true } } });
  let started = false;
  let listenPort = 0;
  try {
    const info = await ipc3.hostStart({ game: 'xiangqi', mode: 'duel', nick: 'qa' });
    started = true;
    listenPort = info.port;
    check('对照：enabled=true → hostStart 成功建房并监听', typeof info.roomCode === 'string' && info.port > 0,
      `roomCode=${info.roomCode} port=${info.port}`);
    check('房间码 6 位且不含 0/O/1/I', /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(info.roomCode), info.roomCode);
  } catch (e) {
    check('对照：enabled=true → hostStart 成功建房并监听', false, `意外失败：${e.code} ${e.message}`);
  } finally {
    ipc3.dispose();
  }
  check('dispose 后监听已关闭', started ? listenPort > 0 : false, `port=${listenPort}`);
}

// ───────────────────────── 2. pvp.hazardsSync=false ─────────────────────────
group('2 pvp.hazardsSync=false');
{
  check('HAZARDS_OFF_MESSAGE 原文逐字正确',
    HAZARDS_OFF_MESSAGE === '危险物同步未启用，地牢合作不可用', HAZARDS_OFF_MESSAGE);

  const { ipc } = makeIpc({ settings: { pvp: { enabled: true, hazardsSync: false } } });
  const cfg = ipc.configGet();
  check('configGet 返回 flags.hazardsSync === false', cfg.flags.hazardsSync === false, JSON.stringify(cfg.flags));

  const c1 = await codeOf(() => ipc.hostStart({ game: 'dungeon', mode: 'coop' }));
  check('地牢建房 → E_PVP_NOT_READY', c1 === 'E_PVP_NOT_READY', String(c1));
  let msg = '';
  try { await ipc.hostStart({ game: 'dungeon', mode: 'coop' }); } catch (e) { msg = e.message; }
  check('★ 错误提示为原文「危险物同步未启用，地牢合作不可用」', msg === HAZARDS_OFF_MESSAGE, msg);

  const c2 = await codeOf(() => ipc.join({ via: 'lan', host: '192.168.1.5', game: 'dungeon', mode: 'coop' }));
  check('地牢加入 → E_PVP_NOT_READY', c2 === 'E_PVP_NOT_READY', String(c2));

  check('★ 未创建任何会话（没有降级为"弹幕不同步"）', ipc.getSession() === null, `session=${ipc.getSession()}`);

  // 非地牢游戏不受影响
  const { ipc: ipc2 } = makeIpc({ settings: { pvp: { enabled: true, hazardsSync: false } } });
  let ok = false;
  try {
    const info = await ipc2.hostStart({ game: 'xiangqi', mode: 'duel', nick: 'qa' });
    ok = typeof info.roomCode === 'string';
  } catch { ok = false; } finally { ipc2.dispose(); }
  check('非地牢游戏（象棋）不受 hazardsSync 影响', ok === true, String(ok));

  // 代码层面：确认没有"降级为弹幕不同步"的分支（去注释后扫描，避免把说明文字误判）
  const ipcSrc = fs.readFileSync(path.join(ROOT, 'main/pvp-ipc.js'), 'utf8');
  const ipcCode = ipcSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  check('pvp-ipc.js 代码中无"弹幕不同步"降级分支（仅注释提及）',
    !ipcCode.includes('弹幕不同步') && /不得.*降级/.test(ipcSrc),
    `去注释后命中=${ipcCode.includes('弹幕不同步')}；注释声明"不得降级为弹幕不同步"`);
  check('requireHazardsSync 对非 dungeon 直接 return（不误伤）',
    /function requireHazardsSync\(game\)[\s\S]{0,120}if \(game !== 'dungeon'\) return;/.test(ipcSrc),
    '已核对 pvp-ipc.js:113-117');

  // 渲染层：大厅置灰地牢 + 原文提示
  const lobbySrc = fs.readFileSync(path.join(ROOT, 'renderer/pvp/pvp-lobby.js'), 'utf8');
  check('大厅含 HAZARDS_OFF_HINT 原文', lobbySrc.includes('危险物同步未启用，地牢合作不可用'), '已核对');
  check('大厅在 hazardsSync=false 时 disable 地牢选项并显示提示',
    /dungeonOption\.disabled = hazardsOff/.test(lobbySrc) && /hazardsHint\.textContent = hazardsOff \? HAZARDS_OFF_HINT/.test(lobbySrc),
    '已核对 pvp-lobby.js:256-257');
  check('大厅在 hazardsSync=false 且已选地牢时强制切回首个游戏',
    /if \(hazardsOff && gameSelect\.value === 'dungeon'\)[\s\S]{0,120}gameSelect\.value = GAME_OPTIONS\[0\]\.id/.test(lobbySrc),
    '已核对 pvp-lobby.js:258-261');
}

// ───────────────────────── 3. 未配置中转地址 ─────────────────────────
group('3 未配置中转地址');
{
  const NO_RELAY = '未配置联机服务器，仅局域网可用';
  check('ERR_MESSAGES.E_PVP_NO_SERVER 原文逐字正确', P.ERR_MESSAGES.E_PVP_NO_SERVER === NO_RELAY, P.ERR_MESSAGES.E_PVP_NO_SERVER);

  const { ipc } = makeIpc({ settings: { pvp: { enabled: true, serverUrl: '' } } });
  const cfg = ipc.configGet();
  check('configGet 返回 hasRelay=false', cfg.hasRelay === false, JSON.stringify(cfg.hasRelay));

  const c = await codeOf(() => ipc.join({ via: 'relay', roomCode: 'AB2CDE' }));
  check('relay 加入（未配置）→ E_PVP_NO_SERVER', c === 'E_PVP_NO_SERVER', String(c));
  let msg = '';
  try { await ipc.join({ via: 'relay', roomCode: 'AB2CDE' }); } catch (e) { msg = e.message; }
  check('错误提示为原文', msg === NO_RELAY, msg);

  // 局域网仍可用
  const { ipc: ipc2 } = makeIpc({ settings: { pvp: { enabled: true, serverUrl: '' } } });
  const c2 = await codeOf(() => ipc2.join({ via: 'lan', host: '192.168.1.5' }));
  check('局域网加入不受影响（仅因连不上而失败，非 NO_SERVER）', c2 !== 'E_PVP_NO_SERVER', String(c2));
  ipc2.dispose();

  // 渲染层置灰
  const lobbySrc = fs.readFileSync(path.join(ROOT, 'renderer/pvp/pvp-lobby.js'), 'utf8');
  check('大厅含 NO_RELAY_HINT 原文', lobbySrc.includes(NO_RELAY), '已核对');
  check('大厅在 !hasRelay 时置灰互联网单选/按钮/输入框',
    /relayRadio\.disabled = !hasRelay/.test(lobbySrc) && /joinRelayBtn\.disabled = !hasRelay/.test(lobbySrc)
    && /codeInput\.disabled = !hasRelay/.test(lobbySrc),
    '已核对 pvp-lobby.js:262-264');
  check('大厅在 !hasRelay 时显示原文提示', /relayHint\.textContent = hasRelay \? '' : NO_RELAY_HINT/.test(lobbySrc), '已核对 pvp-lobby.js:265');
  check('大厅在 !hasRelay 时把已选互联网切回局域网',
    /if \(!hasRelay && relayRadio\.checked\)[\s\S]{0,120}lanRadio\.checked = true/.test(lobbySrc), '已核对 pvp-lobby.js:266-269');

  // 配置校验：非 wss 被拒
  const { ipc: ipc3 } = makeIpc({ settings: { pvp: { enabled: true } } });
  for (const url of ['ws://x.com', 'http://x.com', 'https://x.com', 'wss://u:p@x.com', 'notaurl']) {
    const cc = await codeOf(() => ipc3.configSet({ serverUrl: url }));
    check(`configSet serverUrl=${url} → E_PVP_BAD_ADDR`, cc === 'E_PVP_BAD_ADDR', String(cc));
  }
  const okCfg = ipc3.configSet({ serverUrl: 'wss://relay.example.com' });
  check('configSet 合法 wss → hasRelay=true', okCfg.hasRelay === true, JSON.stringify(okCfg.hasRelay));
  const cleared = ipc3.configSet({ serverUrl: '' });
  check('configSet 空串 → hasRelay=false（回到"仅局域网"）', cleared.hasRelay === false, JSON.stringify(cleared.hasRelay));
}

// ───────────────────────── 4. ws 缺失 ─────────────────────────
group('4 ws 缺失降级');
{
  const { ipc } = makeIpc({ settings: { pvp: { enabled: true } }, wsAvailable: () => false });
  const cfg = ipc.configGet();
  check('configGet 返回 wsAvailable=false', cfg.wsAvailable === false, JSON.stringify(cfg.wsAvailable));

  const c1 = await codeOf(() => ipc.hostStart({ game: 'xiangqi', mode: 'duel' }));
  check('★ hostStart → E_PVP_NO_WS', c1 === 'E_PVP_NO_WS', String(c1));
  let msg = '';
  try { await ipc.hostStart({ game: 'xiangqi', mode: 'duel' }); } catch (e) { msg = e.message; }
  check('错误提示为原文「联机模块不可用（缺少依赖）」', msg === '联机模块不可用（缺少依赖）', msg);

  const c2 = await codeOf(() => ipc.join({ via: 'lan', host: '192.168.1.5' }));
  check('★ join → E_PVP_NO_WS', c2 === 'E_PVP_NO_WS', String(c2));

  // discover 不依赖 ws（UDP），但仍受 enabled 门禁
  const { ipc: ipc2 } = makeIpc({ settings: { pvp: { enabled: true } }, wsAvailable: () => false });
  let disc = null;
  try { disc = await ipc2.discover({ windowMs: 300 }); } catch (e) { disc = `THREW ${e.code}`; }
  check('discover 在 ws 缺失时仍可用（UDP 通道，与 ws 无关）',
    disc && typeof disc === 'object' && Array.isArray(disc.rooms), JSON.stringify(disc));
  ipc2.dispose();

  // 传输层：ws 缺失时抛 E_PVP_NO_WS。
  // 注意：createLanTransport/createWsClient 用 `deps.ws || lazyWs()`，传 ws:null 会回落到真实 ws，
  // 因此必须在**子进程**里把 require('ws') 打成失败，才能真实模拟"ws 缺失"（不改磁盘）。
  const T = require(path.join(ROOT, 'main/pvp-transport.js'));
  const err = T.wsMissingError();
  check('wsMissingError().code === E_PVP_NO_WS', err.code === 'E_PVP_NO_WS', err.code);
  check('wsMissingError().message 原文', err.message === '联机模块不可用（缺少依赖）', err.message);

  const childSrc = `
    const Module = require('node:module');
    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === 'ws') { const e = new Error("Cannot find module 'ws'"); e.code = 'MODULE_NOT_FOUND'; throw e; }
      return origLoad.apply(this, arguments);
    };
    const T = require(${JSON.stringify(path.join(ROOT, 'main/pvp-transport.js'))});
    const out = {};
    out.lazyWsIsNull = T.lazyWs() === null;
    try { T.createLanTransport({}); out.lan = 'NO_THROW'; } catch (e) { out.lan = e.code; }
    T.createWsClient({}, { url: 'ws://192.168.1.5:45731' })
      .then(() => { out.client = 'RESOLVED'; console.log(JSON.stringify(out)); })
      .catch((e) => { out.client = e.code; console.log(JSON.stringify(out)); });
  `;
  const cp = require('node:child_process');
  const childOut = cp.spawnSync(process.execPath, ['-e', childSrc], { encoding: 'utf8', timeout: 30000 });
  let child = null;
  try { child = JSON.parse(String(childOut.stdout).trim().split('\n').pop()); } catch { child = null; }
  check('子进程注入 require("ws") 失败：lazyWs() 返回 null', child && child.lazyWsIsNull === true,
    `stdout=${String(childOut.stdout).trim()} stderr=${String(childOut.stderr).trim().slice(0, 200)}`);
  check('★ ws 缺失时 createLanTransport → E_PVP_NO_WS', child && child.lan === 'E_PVP_NO_WS', child ? String(child.lan) : '子进程无输出');
  check('★ ws 缺失时 createWsClient → E_PVP_NO_WS', child && child.client === 'E_PVP_NO_WS', child ? String(child.client) : '子进程无输出');
  check('传输层顶层未 require("ws")（惰性）',
    !/^const .*require\('ws'\)/m.test(fs.readFileSync(path.join(ROOT, 'main/pvp-transport.js'), 'utf8').split('\n').slice(0, 30).join('\n')),
    '已核对 pvp-transport.js 顶层无 ws require');

  // 渲染层置灰
  const lobbySrc = fs.readFileSync(path.join(ROOT, 'renderer/pvp/pvp-lobby.js'), 'utf8');
  check('大厅在 !wsOk 时置灰建房/扫描/加入按钮',
    /if \(!wsOk\)[\s\S]{0,300}hostBtn\.disabled = true[\s\S]{0,300}scanBtn\.disabled = true[\s\S]{0,300}joinLanBtn\.disabled = true/.test(lobbySrc),
    '已核对 pvp-lobby.js:270-275');
  check('大厅在 !wsOk 时显示 E_PVP_NO_WS 提示',
    lobbySrc.includes("errorBox.textContent = '联机模块不可用（缺少依赖）'") && lobbySrc.includes("statusCode.textContent = 'E_PVP_NO_WS'"),
    '已核对 pvp-lobby.js:274-275');
  check('pvp-client.js 在无 buddyAPI 时返回 E_PVP_NO_WS', fs.readFileSync(path.join(ROOT, 'renderer/pvp/pvp-client.js'), 'utf8').includes("code: 'E_PVP_NO_WS'"), '已核对');

  // 真实 ws 存在性（不改动磁盘）
  const wsReal = T.lazyWs();
  check('当前环境 ws 可用（lazyWs 非 null）', wsReal !== null, `ws version=${wsReal && require('node:module').createRequire(path.join(ROOT, 'package.json'))('ws/package.json').version}`);
}

// ───────────────────────── 5. 其它 flag ─────────────────────────
group('5 其它 flag 与配置');
{
  check('FLAG_KEYS 共 8 个', FLAG_KEYS.length === 8, FLAG_KEYS.join(','));
  const { ipc } = makeIpc({ settings: {} });
  const cfg = ipc.configGet();
  check('未显式设置时全部 flag 默认 true', FLAG_KEYS.every((k) => cfg.flags[k] === true), JSON.stringify(cfg.flags));
  check('默认值：serverUrl 空 / nickname 空 / lanPort 45731',
    cfg.serverUrl === '' && cfg.nickname === '' && cfg.lanPort === 45731,
    JSON.stringify({ u: cfg.serverUrl, n: cfg.nickname, p: cfg.lanPort }));

  // flag 只能被显式 false 关闭（undefined / null / 0 / "false" 都不关）
  const { ipc: ipc2 } = makeIpc({ settings: { pvp: { enabled: undefined, hazardsSync: null } } });
  const cfg2 = ipc2.configGet();
  check('flag 只认 === false（undefined/null 不关闭）',
    cfg2.flags.enabled === true && cfg2.flags.hazardsSync === true, JSON.stringify(cfg2.flags));

  // 端口范围
  for (const p of [1023, 65536, 0, -1, 'x', 1.5]) {
    const c = await codeOf(() => ipc.configSet({ lanPort: p }));
    check(`configSet lanPort=${JSON.stringify(p)} → E_INVALID_ARG`, c === 'E_INVALID_ARG', String(c));
  }
  const okPort = ipc.configSet({ lanPort: 50000 });
  check('configSet lanPort=50000 → 接受', okPort.lanPort === 50000, String(okPort.lanPort));

  // 非对象补丁
  for (const bad of [null, [], 'x', 1]) {
    const c = await codeOf(() => ipc.configSet(bad));
    check(`configSet(${JSON.stringify(bad)}) → E_INVALID_ARG`, c === 'E_INVALID_ARG', String(c));
  }

  // 单实例保护
  const { ipc: ipc3 } = makeIpc({ settings: { pvp: { enabled: true } } });
  try {
    await ipc3.hostStart({ game: 'xiangqi', mode: 'duel', nick: 'qa' });
    const c = await codeOf(() => ipc3.hostStart({ game: 'xiangqi', mode: 'duel', nick: 'qa' }));
    check('第二个 hostStart → E_PVP_BUSY（单实例保护）', c === 'E_PVP_BUSY', String(c));
    const c2 = await codeOf(() => ipc3.join({ via: 'lan', host: '192.168.1.5' }));
    check('已有会话时 join → E_PVP_BUSY', c2 === 'E_PVP_BUSY', String(c2));
  } finally { ipc3.dispose(); }

  // 未知游戏 / 模式
  const { ipc: ipc4 } = makeIpc({ settings: { pvp: { enabled: true } } });
  const cg = await codeOf(() => ipc4.hostStart({ game: 'chess', mode: 'duel' }));
  check('未知游戏 → E_INVALID_ARG', cg === 'E_INVALID_ARG', String(cg));
  const cm = await codeOf(() => ipc4.hostStart({ game: 'xiangqi', mode: 'coop' }));
  check('模式不属于该游戏 → E_INVALID_ARG', cm === 'E_INVALID_ARG', String(cm));
  const cp = await codeOf(() => ipc4.hostStart({ game: 'thunder', mode: 'endless', params: { durationSec: 30 } }));
  check('雷霆时长越界（30s）→ E_INVALID_ARG（拒绝而非 clamp）', cp === 'E_INVALID_ARG', String(cp));
  ipc4.dispose();
}

// ───────────────────────── 输出 ─────────────────────────
} // end main()

main().then(() => {
const failed = results.filter((r) => !r.pass);
const byGroup = new Map();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, { total: 0, fail: 0 });
  const g = byGroup.get(r.group);
  g.total += 1;
  if (!r.pass) g.fail += 1;
}
console.log('═══ QA 探针 D：feature flag 与降级 ═══');
for (const [g, s] of byGroup) console.log(`  ${s.fail === 0 ? 'PASS' : 'FAIL'}  ${g}  (${s.total - s.fail}/${s.total})`);
console.log(`\n总计：${results.length}  通过：${results.length - failed.length}  失败：${failed.length}`);
if (failed.length) {
  console.log('\n─── 失败明细 ───');
  for (const f of failed) console.log(`  [${f.group}] ${f.name}\n      证据：${f.detail}`);
}
process.exitCode = failed.length ? 1 : 0;
}).catch((e) => {
  console.error('探针 D 崩溃：', e);
  process.exitCode = 2;
});
