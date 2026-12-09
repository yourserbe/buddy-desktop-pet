'use strict';

/**
 * 贪吃蛇大作战专项测试：
 *  - 纯数据层 engine.mjs（动态 import，零 DOM 依赖）；
 *  - 应用商城 / 独立工具窗 / 窗口控制白名单的实际接线；
 *  - 大地图、鼠标指针锁定、全屏与「零充值」静态契约。
 * 纪律：注入隔离临时目录，零网络、不碰用户数据。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { TOOLS, TOOL_IDS } = require('../main/tools');
const { PHONE_DOWNLOAD_APPS, PHONE_APPS, createCompanionService } = require('../main/companion');

const ENGINE = () => import('../renderer/snake-battle/engine.mjs');

// ───────────────────────── 1. 目录与默认存档 ─────────────────────────

test('贪吃蛇：皮肤目录、模式与零充值默认存档', async () => {
  const E = await ENGINE();
  assert.equal(E.SKINS.length, 8);
  assert.equal(E.SKINS[0].id, 'classic');
  assert.equal(E.SKINS[0].price, 0, '经典红免费');
  assert.ok(E.SKINS.slice(1).every((skin) => skin.price > 0), '其余时装均为金币兑换');
  assert.equal(new Set(E.SKINS.map((skin) => skin.id)).size, 8, '皮肤 id 不得重复');
  assert.equal(E.SKIN_BY_ID.get('galaxy').price, 480);
  assert.deepEqual(Object.keys(E.MODES), ['endless', 'team']);
  assert.ok(E.AI_NAMES.length >= 10, '大地图 10 蛇同场需要足够多的对手名');

  const save = E.createDefaultSave();
  assert.equal(save.coins, 0, '初始零金币：没有充值、没有赠送');
  assert.deepEqual(save.owned, ['classic']);
  assert.equal(save.active, 'classic');
  assert.deepEqual(save.history, []);
  assert.equal(save.matches, 0);
});

test('贪吃蛇：坏档归一化严格过滤越界 / 未知皮肤 / 非法历史', async () => {
  const E = await ENGINE();
  assert.deepEqual(E.normalizeSave(null), E.createDefaultSave());
  assert.deepEqual(E.normalizeSave('bad'), E.createDefaultSave());
  const n = E.normalizeSave({
    coins: -50,
    owned: ['galaxy', 'not-a-skin', 'classic', 'galaxy'],
    active: 'ghost-skin',
    bestLength: 'abc',
    bestRank: 99,
    matches: -3,
    kills: 1e9,
    totalFood: 3.7,
    history: [{ rank: 1 }, null, 'x', ...Array.from({ length: 30 }, (_, i) => ({ at: i }))]
  });
  assert.equal(n.coins, 0);
  assert.deepEqual(n.owned, ['classic', 'galaxy']);
  assert.equal(n.active, 'classic', '未拥有的 active 回落免费皮肤');
  assert.equal(n.bestLength, 0);
  assert.equal(n.bestRank, 10, '越界排名夹紧到 10');
  assert.equal(n.matches, 0);
  assert.equal(n.kills, 999999);
  assert.equal(n.totalFood, 3);
  assert.equal(n.history.length, 20, '历史最多 20 条');
  assert.ok(n.history.every((item) => item && typeof item === 'object'));
});

test('贪吃蛇：本地存档读写与坏数据容错（不联网）', async () => {
  const E = await ENGINE();
  const mem = new Map();
  const storage = {
    getItem: (key) => (mem.has(key) ? mem.get(key) : null),
    setItem: (key, value) => { mem.set(key, String(value)); }
  };
  assert.deepEqual(E.loadSave(storage), E.createDefaultSave());
  const save = { ...E.createDefaultSave(), coins: 120, owned: ['classic', 'aurora'], active: 'aurora' };
  assert.equal(E.writeSave(storage, save), true);
  assert.equal(E.loadSave(storage).coins, 120);
  assert.deepEqual(E.loadSave(storage).owned, ['classic', 'aurora']);
  mem.set(E.SAVE_KEY, '{broken json');
  assert.deepEqual(E.loadSave(storage), E.createDefaultSave(), '坏 JSON 回落默认存档');
  assert.deepEqual(E.loadSave(null), E.createDefaultSave(), '无 storage 回落默认存档');
  assert.equal(E.writeSave({}, save), false);
  assert.equal(E.writeSave({ setItem: () => { throw new Error('quota'); } }, save), false);
});

// ───────────────────────── 2. 经济系统：只靠排名奖励 ─────────────────────────

test('贪吃蛇：排名奖励只由对局数据决定，没有任何充值 / 广告加成', async () => {
  const E = await ENGINE();
  const base = { rank: 5, total: 10, length: 60, kills: 2, food: 20, mode: 'endless' };
  const r = E.rankReward(base);
  assert.equal(r.rankBonus, 40, '(10 - 5) * 8');
  assert.equal(r.lengthBonus, 4, '60 / 15');
  assert.equal(r.killBonus, 36, '2 * 18');
  assert.equal(r.foodBonus, 2, '20 / 10');
  assert.equal(r.modeBonus, 0);
  assert.equal(r.total, 40 + 4 + 36 + 2);

  assert.ok(E.rankReward({ ...base, rank: 1 }).total > r.total, '排名越高金币越多');
  assert.ok(E.rankReward({ ...base, length: 300 }).total > r.total);
  assert.ok(E.rankReward({ ...base, kills: 10 }).total > r.total);
  assert.equal(E.rankReward({ ...base, mode: 'team' }).total, r.total + 10);
  assert.equal(E.rankReward({ rank: 10, total: 10, length: 0, kills: 0, food: 0 }).total, 5, '保底 5 金币');

  // 关键：外部塞入任何充值 / VIP / 广告字段都不得改变产出
  const paid = E.rankReward({ ...base, vip: 999, paid: 1e9, recharge: true, adBonus: 9999, coins: 999999 });
  assert.deepEqual(paid, r, '充值字段不得影响金币产出');
  const src = E.rankReward.toString();
  assert.ok(!/vip|paid|recharge|adBonus|Math\.random/.test(src), '奖励函数不得含付费或随机逻辑');

  for (const bad of [null, undefined, 'x', NaN, Infinity, -1]) {
    const out = E.rankReward({ ...base, rank: bad });
    assert.ok(Number.isFinite(out.total) && out.total >= 5, `非法 rank ${String(bad)} 应回落保底`);
  }
  assert.equal(E.percentile(1, 10), 90);
  assert.equal(E.percentile(10, 10), 0);
  assert.equal(E.rankTitle(1), '蛇王');
  assert.equal(E.rankTitle(3), '巅峰蛇');
  assert.equal(E.rankTitle(6), '成长中');
});

test('贪吃蛇：结算落盘累加金币、刷新纪录且保留 20 条历史', async () => {
  const E = await ENGINE();
  const start = E.createDefaultSave();
  const match = { rank: 1, total: 10, length: 150, kills: 4, food: 50, mode: 'team', at: 1764810000000 };
  const { save, reward, entry } = E.applyMatch(start, match);
  assert.equal(save.coins, reward.total);
  assert.equal(save.matches, 1);
  assert.equal(save.bestLength, 150);
  assert.equal(save.bestRank, 1);
  assert.equal(save.kills, 4);
  assert.equal(save.totalFood, 50);
  assert.equal(save.history.length, 1);
  assert.equal(entry.coins, reward.total);
  assert.equal(entry.percentile, 90);
  assert.equal(start.coins, 0, '纯函数：不得修改传入存档');

  const second = E.applyMatch(save, { rank: 3, total: 10, length: 90, kills: 1, food: 10, mode: 'endless' });
  assert.equal(second.save.bestLength, 150, '最佳长度不回退');
  assert.equal(second.save.bestRank, 1, '最佳排名取最小值');
  assert.equal(second.save.coins, save.coins + second.reward.total);
  assert.equal(second.save.matches, 2);

  let many = E.createDefaultSave();
  for (let i = 0; i < 25; i += 1) many = E.applyMatch(many, match).save;
  assert.equal(many.history.length, 20, '历史上限 20');
  assert.equal(many.matches, 25);
});

test('贪吃蛇：时装只用金币兑换，扣款与装备逻辑严格', async () => {
  const E = await ENGINE();
  const poor = E.createDefaultSave();
  const fail = E.purchaseSkin(poor, 'panda');
  assert.equal(fail.ok, false);
  assert.match(fail.error, /还差 90 金币/);
  assert.equal(fail.save.coins, 0, '金币不足不扣款');
  assert.deepEqual(fail.save.owned, ['classic']);

  const rich = { ...poor, coins: 100 };
  const ok = E.purchaseSkin(rich, 'panda');
  assert.equal(ok.ok, true);
  assert.equal(ok.save.coins, 10);
  assert.deepEqual(ok.save.owned, ['classic', 'panda']);
  assert.equal(ok.save.active, 'panda', '购买成功自动装备');
  assert.equal(rich.coins, 100, '纯函数：不得修改传入存档');

  const again = E.purchaseSkin(ok.save, 'panda');
  assert.equal(again.ok, true);
  assert.equal(again.alreadyOwned, true);
  assert.equal(again.save.coins, 10, '重复购买不扣款');
  assert.equal(E.purchaseSkin(ok.save, 'ghost').ok, false);

  const equip = E.equipSkin({ ...ok.save, active: 'classic' }, 'panda');
  assert.equal(equip.ok, true);
  assert.equal(equip.save.active, 'panda');
  assert.equal(E.equipSkin(poor, 'galaxy').ok, false, '未拥有不得装备');

  // 只靠开一局拿排名奖励，也攒得够典藏皮肤，全程无充值
  let save = E.createDefaultSave();
  for (let i = 0; i < 40; i += 1) {
    save = E.applyMatch(save, { rank: 1, total: 10, length: 200, kills: 5, food: 60, mode: 'team' }).save;
  }
  assert.ok(save.coins >= 480, `对局奖励应足以兑换典藏皮肤，实得 ${save.coins}`);
  const top = E.purchaseSkin(save, 'galaxy');
  assert.equal(top.ok, true);
  assert.equal(top.save.active, 'galaxy');
});

test('贪吃蛇：本机排行榜按奖励金币排序、最多 10 条', async () => {
  const E = await ENGINE();
  assert.deepEqual(E.leaderboard(E.createDefaultSave()), []);
  const history = Array.from({ length: 12 }, (_, i) => ({
    coins: (i % 6) * 10, length: 50 + i, at: 1000 + i,
    rank: 1, total: 10, kills: 0, food: 0, mode: 'endless', percentile: 90
  }));
  const rows = E.leaderboard({ ...E.createDefaultSave(), history });
  assert.equal(rows.length, 10);
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(rows[i - 1].coins >= rows[i].coins, '按金币降序');
    if (rows[i - 1].coins === rows[i].coins) assert.ok(rows[i - 1].length >= rows[i].length, '同金币按长度降序');
  }
  assert.ok(rows.every((row) => Number.isInteger(row.index) && row.index >= 1 && row.index <= 10));
});

// ───────────────────────── 3. 应用商城 / 工具窗口接线 ─────────────────────────

test('贪吃蛇：应用商城可下载并落到手机桌面槽位', () => {
  const app = PHONE_DOWNLOAD_APPS.find((item) => item.id === 'snake-battle');
  assert.ok(app, '商城必须包含贪吃蛇大作战');
  assert.equal(app.kind, 'tool');
  assert.equal(app.tool, 'snake-battle');
  assert.match(app.name, /贪吃蛇/);
  assert.match(app.desc, /无充值/);
  assert.match(app.desc, /排名奖励/);
  assert.equal(new Set(PHONE_APPS.map((item) => item.id)).size, PHONE_APPS.length, '应用 id 不得重复');
  assert.equal(PHONE_DOWNLOAD_APPS.length, 23);
  assert.equal(PHONE_APPS.length, 27);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snake-battle-test-'));
  try {
    const svc = createCompanionService({ dir, now: () => new Date(2026, 11, 4, 12, 0, 0).getTime() });
    const before = svc.state();
    assert.ok(before.phone.downloadable.some((item) => item.id === 'snake-battle'));
    assert.ok(!before.phone.installed.includes('snake-battle'));
    const result = svc.installApp('snake-battle');
    assert.equal(result.appId, 'snake-battle');
    assert.ok(Number.isInteger(result.slot) && result.slot >= 0 && result.slot < 24);
    const after = svc.state();
    assert.ok(after.phone.installed.includes('snake-battle'));
    // 预装应用会在 normalizeState 时补进槽位，最终位置由读档后的完整布局决定；
    // 这里只契约「已安装且落在合法桌面槽位」，不绑定安装瞬间的临时序号。
    const finalSlot = after.phone.slots['snake-battle'];
    assert.ok(Number.isInteger(finalSlot) && finalSlot >= 0 && finalSlot < 24);
    const removed = svc.removeApp('snake-battle');
    assert.ok(!removed.state.phone.installed.includes('snake-battle'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('贪吃蛇：独立工具窗口、安全基线与窗口控制 target 命中白名单', () => {
  assert.ok(TOOL_IDS.includes('snake-battle'));
  const def = TOOLS['snake-battle'];
  assert.equal(def.url, 'buddy://app/snake-battle/snake-battle.html');
  assert.ok(fs.existsSync(path.join(ROOT, 'renderer', 'snake-battle', 'snake-battle.html')));
  assert.ok(def.width >= 1000 && def.height >= 700, '默认窗口足够看清大地图');
  const ipc = read('main/ipc.js');
  assert.match(ipc, /ids\.includes\(name\)/, 'windowMax/windowMin 通过 TOOL_IDS 白名单解析工具窗');
  assert.match(ipc, /getToolWindow\(name\)/);
  const html = read('renderer/snake-battle/snake-battle.html');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /connect-src 'none'/, '游戏不得联网');
  assert.match(html, /data-win="snake-battle"/, '自绘标题栏的窗口 target 必须与工具 id 一致');
  assert.match(html, /script type="module" src="snake-battle\.js"/);
});

// ───────────────────────── 4. 大地图 / 指针锁定 / 全屏 ─────────────────────────

test('贪吃蛇：大地图、鼠标指针锁定转向与全屏对局的结构契约', () => {
  const js = read('renderer/snake-battle/snake-battle.js');
  const html = read('renderer/snake-battle/snake-battle.html');
  const css = read('renderer/snake-battle/snake-battle.css');

  // 大地图：4200×3000、10 蛇同场、230 颗食物
  assert.match(js, /WORLD\s*=\s*Object\.freeze\(\{\s*w:\s*4200,\s*h:\s*3000,\s*grid:\s*40\s*\}\)/);
  assert.match(js, /TOTAL_SNAKES\s*=\s*10/);
  assert.match(js, /FOOD_COUNT\s*=\s*230/);
  assert.match(html, /id="game-canvas"/);
  assert.match(html, /id="mini-map"/);

  // 开始后鼠标不能移出游戏窗口：pointer lock + movementX/Y + 虚拟指针夹紧在视口内
  assert.match(js, /requestPointerLock/);
  assert.match(js, /document\.exitPointerLock/);
  assert.match(js, /pointerlockchange/);
  assert.match(js, /event\.movementX/);
  assert.match(js, /event\.movementY/);
  // 准星不再用「绝对位置 + 直接改方向」，改为平滑目标点 + 巨跳过滤 + 方向限速。
  assert.match(js, /state\.pointerTarget\.x = clamp\(state\.pointerTarget\.x \+ mx/);
  assert.match(js, /state\.pointerTarget\.y = clamp\(state\.pointerTarget\.y \+ my/);
  assert.match(js, /AIM\.maxDelta/, '单帧鼠标巨跳必须被过滤，杜绝瞬移');
  assert.match(js, /AIM\.follow/, '准星平滑跟随');
  assert.match(js, /AIM\.maxTurn/, '方向限速，禁止越过中心时 180° 瞬转');
  assert.match(js, /updateInputFromPointer/, '蛇头方向跟随虚拟指针');
  assert.match(js, /joystick/);
  assert.match(html, /id="pointer-status"/);

  // 全屏：DOM fullscreen + 最大化窗口兜底
  assert.match(js, /requestFullscreen/);
  assert.match(js, /exitFullscreen/);
  assert.match(js, /fullscreenchange/);
  assert.match(js, /'windowMax', \{ target: 'snake-battle' \}/);
  assert.match(html, /id="fullscreen-btn"/);
  assert.match(css, /\.hud-fullscreen/);
  assert.match(css, /\.ui-winbar/);
  assert.match(js, /KeyF/, 'F 键全屏快捷键');
});

// ───────────────────────── 5. 安全基线 ─────────────────────────

test('贪吃蛇：零充值、零联网、零付费入口与本地存档', () => {
  const js = read('renderer/snake-battle/snake-battle.js');
  const engine = read('renderer/snake-battle/engine.mjs');
  const html = read('renderer/snake-battle/snake-battle.html');
  const pkg = JSON.parse(read('package.json'));

  assert.match(html, /纯对局奖励 · 无任何付费入口/);
  assert.match(html, /connect-src 'none'/);
  for (const [name, src] of [['engine.mjs', engine], ['snake-battle.js', js]]) {
    assert.ok(!/fetch\s*\(|XMLHttpRequest|WebSocket\s*\(|https?:\/\//.test(src), `${name} 不得联网`);
    assert.ok(!/ipcRenderer|require\s*\(|process\./.test(src), `${name} 不得绕过 preload`);
    assert.ok(!/recharge|checkout|vipLevel|payAmount|orderId|立即充值|首充/.test(src), `${name} 不得有付费入口`);
  }
  assert.match(js, /window\.localStorage/, '存档只落本地');
  assert.match(js, /window\.__buddySnakeBattle/, 'QA 钩子');
  assert.match(js, /VERSION\s*=\s*'3\.6\.0'/);
  assert.equal(pkg.version, '4.9.0');
  assert.ok(!/addCoins|grantCoins|rechargeCoins|setCoins/.test(engine), '金币唯一来源是排名奖励');
  assert.match(engine, /export function rankReward/);
  assert.match(engine, /export function applyMatch/);
});

test('贪吃蛇：边界显示、敌人攻击意图与鼠标防瞬移的结构契约', () => {
  const js = read('renderer/snake-battle/snake-battle.js');
  const html = read('renderer/snake-battle/snake-battle.html');
  const css = read('renderer/snake-battle/snake-battle.css');

  // 1) 边界：界外暗色、内侧警戒带、发光红墙、角标、屏幕边缘渐晕、HUD 距离预警、小地图红框。
  assert.match(js, /地图边界 · 撞上即结束/);
  assert.match(js, /function drawEdgeWarning/);
  assert.match(js, /strokeRect\(ox, oy, WORLD\.w, WORLD\.h\)/);
  assert.match(js, /g\.addColorStop\(0, 'rgba\(255,64,86,\.32\)'\)/, '内侧警戒带');
  assert.match(js, /#ff4056'; ctx\.lineWidth = 2; ctx\.strokeRect\(2, 2/, '小地图边界高亮');
  assert.match(html, /id="edge-warning"/);
  assert.match(css, /\.hud-alert-edge/);

  // 2) 敌人攻击意图：预判拦截、切头、冲刺、并发上限、视觉锁定提示。
  assert.match(js, /function decideAi/);
  assert.match(js, /function activeHunters/);
  assert.match(js, /activeHunters\(now, snake\) < 3/, '同时最多 3 条蛇围堵，避免开局被围死');
  assert.match(js, /player\.angle\) \* lead/, '按玩家前进方向预判拦截点');
  assert.match(js, /snake\.hunt = true/);
  assert.match(js, /snake\.boostUntil = now \+ 900/, '猎杀冲刺（消耗长度，与玩家加速对等）');
  assert.match(js, /snake\.aiDrain/, 'AI 冲刺消耗长度');
  assert.match(js, /function drawHuntCues/);
  assert.match(js, /snake\.hunt \? '#ff4056'/, '小地图标出猎杀者');
  assert.match(html, /id="hunt-warning"/);
  assert.match(css, /\.hud-alert/);
  assert.match(js, /cruise: options\.isPlayer \? 168 : rand\(142, 156\)/, '巡航速度按蛇固定，不逐帧抖动');

  // 3) 鼠标防瞬移：死区、平滑、巨跳过滤、锁定切换重置、摇杆/鼠标互斥。
  assert.match(js, /AIM\.deadZone/);
  assert.match(js, /state\.lastMouse = \{ x: null, y: null \}/);
  assert.match(js, /mag > AIM\.maxDelta/, '过滤系统补偿巨跳');
  assert.match(js, /inputSource === 'joystick'/, '摇杆接管时忽略鼠标微动');
  assert.match(js, /updateAim\(dt\)/, '方向在每帧平滑转动');
  assert.match(js, /state\.pointerTarget = \{ x: state\.view\.w \/ 2, y: state\.view\.h \/ 2 - AIM\.radius \}/, '开局方向与准星一致');
});

test('贪吃蛇：渲染层不使用被 CSP 拦截的内联 style 属性', () => {
  const js = read('renderer/snake-battle/snake-battle.js');
  const css = read('renderer/snake-battle/snake-battle.css');
  assert.ok(!/style="/.test(js), 'innerHTML 中不得出现内联 style 属性');
  assert.match(js, /data-color/);
  assert.match(js, /node\.style\.background = node\.dataset\.color/, '用 CSSOM 写入皮肤预览色');
  assert.match(css, /\.rank-empty/, '空排行榜样式走 CSS 类');
});
