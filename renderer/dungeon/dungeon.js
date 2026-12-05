/**
 * 地牢探险 · 星核之渊 —— 渲染层（v2.3.0）
 *
 * 纪律：
 *  - 只通过 window.buddyAPI.dungeonState() / dungeonAction() 通信，渲染层不出现任何 IPC 通道字符串；
 *  - 职业 / 武器 / 稀有度 / 地图 / 怪物 / Boss / 剧情 / 教程 / 倍率一律消费主进程下发的 catalog；
 *  - 战斗判定在渲染层实时进行，奖励结算必须走 dungeonAction('finishRun')，本地绝不加金币；
 *  - 所有插入 DOM 的动态文本经本文件内的 escapeHtml()；画布文字不涉及 DOM 注入；
 *  - 单一 screen 状态机 + Canvas requestAnimationFrame 主循环。
 */
import { $, $$, unwrap } from '../shared/ui.js';
// v2.9.0：全新实体造型绘制源（多边形剪影，取代圆形 + emoji 包裹）。
import { drawFacility, drawHero, drawMonster, drawBoss, drawChest, drawAlly } from './art.js';

const API = window.buddyAPI;
const VERSION = '3.3.0';

/* ───────── 纯表现常量（画布尺寸 / 配色 / 局部手感系数，非目录业务数值） ───────── */
const SCREENS = Object.freeze(['loading', 'story', 'tutorial', 'class', 'hall', 'map', 'battle', 'result']);
const VIEW = Object.freeze({ hallW: 960, hallH: 520, battleW: 960, battleH: 540, tutW: 960, tutH: 420 });
const PALETTE = Object.freeze({ ink: '#e9edff', core: '#ffd76a', danger: '#ff5b6e', good: '#5fd08a', primary: '#7c8cff', fallback: '#7c8cff' });
const TUNING = Object.freeze({
  frameMax: 50,
  playerRadius: 16,
  interactDist: 64,
  doorX: 0.94,
  meleeArc: 1.7,
  pelletSpread: 0.13,
  enemyFireMs: 1250,   // v2.9.0 难度提升：怪物射速加快
  bossSkillMs: 2700,   // v2.9.0：Boss 技能更频繁
  invulnMs: 280,       // v2.9.0：无敌帧缩短，战斗更紧张
  blockBase: 0.5,
  armorMaxCut: 0.5,
  maxMobs: 11,         // v2.9.0：同屏怪物上限提升
  // v2.4.0 增量：宝箱 / 随身物品栏 / 技能
  chestTouchDist: 46,
  // v3.6.2：随身物品栏 5 → 10 格（主进程 catalog.runSlots 是单一事实源，这里只是兜底）。
  runSlots: 10,
  reviveHpPct: 50
});
/** 复古像素箭头光标的像素画（. = 空，o = 描边，# = 渐变填充），反复渐变的鲜艳色由 hue 环驱动。 */
const CURSOR_PIXELS = Object.freeze([
  'o.........',
  'oo........',
  'o#o.......',
  'o##o......',
  'o###o.....',
  'o####o....',
  'o#####o...',
  'o##ooo....',
  'oo#o.o....',
  'o...oo....',
  '.....o....'
]);
const CURSOR_CELL = 2;
const LOAD_LINES = Object.freeze([
  '正在唤醒星核…',
  '连接桌宠勇者档案…',
  '读取地牢图鉴与存档…',
  '铺开苔藓回廊的石砖…'
]);

/* ───────── 运行时状态 ───────── */
let screen = 'loading';
/** @type {object|null} 最近一次 dungeonState 的完整 data 快照（QA 只读） */
let stateSnapshot = null;
/** @type {object|null} */
let catalog = null;
/** @type {object|null} */
let save = null;
/** @type {object|null} */
let profile = null;
let petName = '我的桌宠';
let appearance = null;
let petAvatarUrl = '';
/** @type {HTMLImageElement|null} 画布用的桌宠立绘 */
let petImage = null;

let storyIndex = 0;
let tutorialIndex = 0;
/** @type {object|null} */
let tutorialWorld = null;
/** @type {object|null} */
let hallWorld = null;
/** @type {object|null} */
let battle = null;
/** @type {object|null} */
let lastResult = null;
let lastMapId = '';

let modalBusy = false;
let loadProgress = 0;
let loadReady = false;
let loadFailed = false;
let loadEntered = false;
let loadingMessage = '';
let toastTimer = null;
let lastTs = 0;
let hudTick = 0;

/** @type {Set<string>} 当前按下的键（window 级绑定，失焦清空） */
const keys = new Set();
const mouse = { x: 0, y: 0, left: false, right: false, seen: false };

/* ───────── 通用工具 ───────── */

/** 自己实现的 HTML 转义：所有 innerHTML 动态文本必须过这一层。 */
function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '\x26amp;')
    .replace(/</g, '\x26lt;')
    .replace(/>/g, '\x26gt;')
    .replace(/"/g, '\x26quot;')
    .replace(/'/g, '\x26#39;');
}

/** 只信任十六进制色值，避免把目录字符串拼进 style 属性。 */
function safeColor(value) {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(String(value || ''))
    ? String(value) : PALETTE.fallback;
}

/** 十六进制色值 → rgba()。 */
function rgba(hex, alpha) {
  const body = safeColor(hex).slice(1);
  const full = body.length === 3 ? body.split('').map((ch) => ch + ch).join('') : body.slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha))})`;
}

function clamp(value, min, max) { return Math.max(min, Math.min(max, Number(value) || 0)); }
function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }
function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
function setText(target, value) {
  const node = typeof target === 'string' ? $(target) : target;
  if (node) node.textContent = String(value === null || value === undefined ? '' : value);
}
function errText(result) {
  return (result && result.error && result.error.message) || '操作失败，请稍后再试';
}
function toast(text) {
  const node = $('#dg-toast');
  if (!node) return;
  node.textContent = String(text || '');
  node.classList.add('dg-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('dg-show'), 2600);
}

/* ───────── catalog 查询（零硬编码业务数据） ───────── */
function listOf(name) {
  return catalog && Array.isArray(catalog[name]) ? catalog[name] : [];
}
function byId(list, id) {
  return (Array.isArray(list) ? list : []).find((item) => item && item.id === id) || null;
}
function weaponDef(id) { return byId(listOf('weapons'), id); }
function rarityDef(id) { return byId(listOf('rarities'), id); }
function classDef(id) { return byId(listOf('classes'), id); }
function mapDef(id) { return byId(listOf('maps'), id); }
function monsterDef(id) { return byId(listOf('monsters'), id); }
function bossDef(mapId) { return catalog && catalog.bosses ? catalog.bosses[mapId] || null : null; }
function currentClass() { return classDef(save && save.classId) || listOf('classes')[0] || null; }
function equipped() { return (save && save.equipped) || null; }
function equippedWeapon() {
  const item = equipped();
  return (item && weaponDef(item.id)) || listOf('weapons')[0] || null;
}
function equippedRarity() {
  const item = equipped();
  return rarityDef(item && item.rarity) || listOf('rarities')[0] || null;
}

/**
 * 战斗中的实际武器：优先取本局背包里临时装备的 loot 武器（b.bagWeapon），
 * 否则取大厅存档里的常驻武器。战斗内换装只改 b.bagWeapon，不动 save.equipped，
 * 是否真正换装由主进程在结算时按 equipSelection 权威决定。
 * @param {object|null} b 战斗对象
 * @returns {{def: object|null, rarity: object|null, fromBag: boolean, uid: string}} 当前武器
 */
function activeWeapon(b) {
  const idx = b && Number.isInteger(b.bagWeapon) ? b.bagWeapon : -1;
  const entry = idx >= 0 && Array.isArray(b.loot) ? b.loot[idx] : null;
  if (entry && entry.kind === 'weapon' && !entry.used) {
    const def = weaponDef(entry.id);
    if (def) return { def, rarity: rarityDef(entry.rarity) || null, fromBag: true, uid: entry.uid || '' };
  }
  const item = equipped();
  return {
    def: equippedWeapon(), rarity: equippedRarity(), fromBag: false, uid: item && item.uid ? item.uid : ''
  };
}

/** 当前实际武器的职业适配文案。 @param {object|null} b 战斗对象 @returns {string} 文案 */
function activeMatchText(b) {
  const w = activeWeapon(b).def;
  return w && isMatch(w.id) ? `适配 +${bonusPercent()}%` : '无加成';
}

function isMatch(weaponId) {
  const cls = currentClass();
  return Boolean(cls && Array.isArray(cls.weapons) && cls.weapons.includes(weaponId));
}
function bonusPercent() {
  return Math.round(((Number(catalog && catalog.matchBonus) || 1) - 1) * 100);
}
function matchText() { return isMatch(equippedWeapon() && equippedWeapon().id) ? `适配 +${bonusPercent()}%` : '无加成'; }
function matchLabelFor(weaponId) {
  return isMatch(weaponId)
    ? `适配当前职业 +${bonusPercent()}%`
    : '与当前职业不适配 · 无加成（仍可正常使用）';
}

/**
 * 目录里的被动只有文案、没有结构化字段：从文案里解析百分比 / 回复点数 / 召唤数量 / 阈值，
 * 保证被动数值仍然来自 catalog，而不是渲染层另写一份数值表。
 */
function passiveInfo(cls) {
  const text = String((cls && cls.passive) || '');
  const pcts = Array.from(text.matchAll(/(\d+(?:\.\d+)?)\s*%/g), (m) => Number(m[1]) / 100);
  const healM = /回复\s*(\d+)\s*点/.exec(text);
  const countM = /召唤\s*(\d+)\s*只/.exec(text);
  const lowM = /低于\s*(\d+)\s*%/.exec(text);
  return {
    pct: pcts.length ? pcts[pcts.length - 1] : 0,
    threshold: lowM ? Number(lowM[1]) / 100 : 0.5,
    heal: healM ? Number(healM[1]) : 0,
    count: countM ? Number(countM[1]) : 0
  };
}

/* ───────── v2.4.0：宝石 / 道具 / 奇物 / 装备 / 技能书 / 成就 查询 ───────── */
function gemDef(id) { return byId(listOf('gems'), id); }
function itemDef(id) { return byId(listOf('items'), id); }
function relicDef(id) { return byId(listOf('relics'), id); }
function gearDef(id) { return byId(listOf('gear'), id); }
function bookDef(id) { return byId(listOf('skillBooks'), id); }
function achievementList() { return listOf('achievements'); }
function smithyCfg() { return (catalog && catalog.smithy) || { maxHoles: 3, costs: [] }; }
function runSlots() { return Number(catalog && catalog.runSlots) || TUNING.runSlots; }

function weaponHoles(uid) { return Number((save && save.holes && save.holes[uid]) || 0); }
function weaponSocketed(uid) {
  const arr = save && save.socketed && Array.isArray(save.socketed[uid]) ? save.socketed[uid] : [];
  return arr;
}

/** 汇总永久加成：奇物 + 已穿装备（稀有度倍率放大）+ 当前装备武器上镶嵌的宝石。 */
function permanentBonus() {
  const out = { dmgPct: 0, hpPct: 0, hpFlat: 0, atkPct: 0, drPct: 0, speedPct: 0, ratePct: 0, expPct: 0, coinPct: 0, lifestealFlat: 0 };
  const add = (effect, mult = 1) => {
    if (!effect || typeof effect !== 'object') return;
    for (const [key, value] of Object.entries(effect)) {
      if (!(key in out)) continue;
      out[key] += (Number(value) || 0) * mult;
    }
  };
  for (const id of (save && save.relics) || []) add(relicDef(id) && relicDef(id).effect);
  for (const slot of (catalog && catalog.gearSlots) || ['armor', 'amulet', 'boots', 'ring']) {
    const uid = save && save.gearEquipped ? save.gearEquipped[slot] : '';
    if (!uid) continue;
    const inst = (save.gear || []).find((g) => g.uid === uid);
    const def = inst && gearDef(inst.id);
    const r = inst && rarityDef(inst.rarity);
    if (def) add(def.effect, (Number(r && r.mult) || 1));
  }
  const eqUid = save && save.equipped ? save.equipped.uid : '';
  for (const slotVal of weaponSocketed(eqUid)) {
    if (!slotVal || typeof slotVal !== 'object') continue;
    const gem = gemDef(slotVal.id);
    if (gem) add(gem.effect);
  }
  return out;
}

/** 当前职业装备的技能书定义（每个职业只能带一个技能）。 */
function equippedSkillBook() {
  const clsId = save && save.classId;
  const skillId = save && save.equippedSkills ? save.equippedSkills[clsId] : '';
  return skillId ? bookDef(skillId) : null;
}

/** 按掉落权重 roll 一种掉落类别。 */
function rollLootKind() {
  const weights = (catalog && Array.isArray(catalog.lootWeights)) ? catalog.lootWeights : [];
  const total = weights.reduce((sum, w) => sum + (Number(w.weight) || 0), 0) || 1;
  let roll = Math.random() * total;
  for (const w of weights) {
    roll -= (Number(w.weight) || 0);
    if (roll <= 0) return String(w.kind || 'gem');
  }
  return 'gem';
}
function randomOf(list) { return Array.isArray(list) && list.length ? list[Math.floor(Math.random() * list.length)] : null; }
function pickRarityId() {
  const rarities = listOf('rarities');
  const total = rarities.reduce((sum, r) => sum + (Number(r.weight) || 0), 0) || 1;
  let roll = Math.random() * total;
  for (const r of rarities) {
    roll -= (Number(r.weight) || 0);
    if (roll <= 0) return r.id;
  }
  return rarities.length ? rarities[0].id : 'white';
}

/**
 * roll 一条战利品；kind 失败时自动回落宝石。
 * @param {Set<string>} [avoid] 本箱已 roll 出的 `kind:id`，避免同一个箱子里出现重复条目。
 */
function rollLootEntry(avoid) {
  const blocked = avoid instanceof Set ? avoid : null;
  const taken = (kind, id) => Boolean(blocked && blocked.has(`${kind}:${id}`));
  const kind = rollLootKind();
  if (kind === 'weapon') {
    const w = randomOf(listOf('weapons'));
    if (w) return { kind: 'weapon', id: w.id, rarity: pickRarityId() };
  } else if (kind === 'gear') {
    const g = randomOf(listOf('gear'));
    if (g) return { kind: 'gear', id: g.id, rarity: pickRarityId() };
  } else if (kind === 'item') {
    const all = listOf('items');
    const fresh = all.filter((it) => !taken('item', it.id));
    const it = randomOf(fresh.length ? fresh : all);
    if (it) return { kind: 'item', id: it.id };
  } else if (kind === 'book') {
    // v3.6.2：只掉「还没解锁」的技能书（优先本职业）。旧实现会在全部解锁后掉出已拥有的书，
    // 玩家开出来等于白占一格、结算时又被主进程去重丢弃——现在改为回落到宝石。
    const clsId = save && save.classId;
    const owned = (save && save.skills) || [];
    const all = listOf('skillBooks').filter((b) => !owned.includes(b.id) && !taken('book', b.id));
    const mine = all.filter((b) => b.classId === clsId);
    const book = randomOf(mine.length ? mine : all);
    if (book) return { kind: 'book', id: book.id };
  } else if (kind === 'relic') {
    const owned = (save && save.relics) || [];
    const left = listOf('relics').filter((r) => !owned.includes(r.id) && !taken('relic', r.id));
    const relic = randomOf(left);
    if (relic) return { kind: 'relic', id: relic.id };
  }
  const gem = randomOf(listOf('gems'));
  return gem ? { kind: 'gem', id: gem.id } : null;
}

/** 战利品条目的展示信息（宝箱弹层 / 随身物品栏 / 结算通用）。 */
function lootCardHtml(entry, extraHtml = '') {
  if (!entry || typeof entry !== 'object') return '';
  const kindLabel = { weapon: '武器', gem: '宝石', item: '道具', gear: '装备', book: '技能书', relic: '奇物' };
  let glyph = '❔'; let name = ''; let color = '#e9edff'; let sub = '';
  if (entry.kind === 'weapon') {
    const w = weaponDef(entry.id); const r = rarityDef(entry.rarity);
    if (w) { glyph = w.glyph; name = w.name; color = safeColor(r && r.color); sub = `${w.desc || ''} · ${matchLabelFor(entry.id)}`; }
  } else if (entry.kind === 'gem') {
    const g = gemDef(entry.id);
    if (g) { glyph = g.glyph; name = g.name; color = safeColor(g.color); sub = `${g.desc} · 大厅铁匠铺可镶嵌到武器孔位`; }
  } else if (entry.kind === 'item') {
    const it = itemDef(entry.id);
    if (it) { glyph = it.glyph; name = it.name; color = safeColor(it.color); sub = it.desc; }
  } else if (entry.kind === 'gear') {
    const g = gearDef(entry.id); const r = rarityDef(entry.rarity);
    const slotName = (catalog && catalog.gearSlotNames && catalog.gearSlotNames[g && g.slot]) || (g && g.slot) || '';
    if (g) {
      glyph = g.glyph; name = `${g.name}（${slotName}）`; color = safeColor(r && r.color);
      sub = `${g.desc} · 稀有度倍率 ×${(r && r.mult) || 1} · 大厅战利品箱可穿上`;
    }
  } else if (entry.kind === 'book') {
    const b = bookDef(entry.id);
    if (b) { glyph = b.glyph; name = `${b.name}（${b.classId === (save && save.classId) ? '当前职业' : b.classId}）`; color = '#ffd76a'; sub = `${b.desc} 冷却 ${(b.cd / 1000).toFixed(0)} 秒 · 按Q释放，解锁后自动装备`; }
  } else if (entry.kind === 'relic') {
    const rl = relicDef(entry.id);
    if (rl) { glyph = rl.glyph; name = rl.name; color = '#b18cff'; sub = `${rl.desc} · 结算后永久生效，成就殿堂可查看`; }
  }
  return `<div class="dg-item dg-loot-card"><span class="dg-item-glyph" style="color:${color}">${escapeHtml(glyph)}</span>
    <div class="dg-item-info"><b style="color:${color}">［${escapeHtml(kindLabel[entry.kind] || entry.kind)}］${escapeHtml(name || '未知物品')}</b>
    <small>${escapeHtml(sub)}</small>${extraHtml}</div></div>`;
}

/** 装备效果 → 短标签（已按稀有度倍率折算，和大厅装备背包同一算法）。 */
function effectSummary(def, rarity) {
  const mult = Number(rarity && rarity.mult) || 1;
  const label = {
    hpFlat: '生命+', hpPct: '生命+', atkPct: '攻击+', dmgPct: '伤害+', drPct: '减伤+',
    speedPct: '移速+', ratePct: '攻速+', expPct: '经验+', coinPct: '金币+', lifestealFlat: '击杀回复+'
  };
  return Object.entries((def && def.effect) || {}).map(([key, value]) => {
    const scaled = Math.round((Number(value) || 0) * mult * 10) / 10;
    const suffix = key === 'hpFlat' || key === 'lifestealFlat' ? '' : '%';
    return `${label[key] || `${key}+`}${scaled}${suffix}`;
  }).join(' · ');
}

/**
 * 网格背包卡片：战斗内随身物品栏与大厅战利品箱共用。
 * @param {{empty?: boolean, glyph?: string, name?: string, rarity?: string, type?: string,
 *          sub?: string, actions?: string, equipped?: boolean}} card 卡片数据
 * @returns {string} 卡片 HTML
 */
function bagCardHtml(card) {
  const c = card || {};
  if (c.empty) {
    return '<div class="dg-bag-slot dg-bag-empty"><span class="dg-bag-glyph">·</span>'
      + '<span class="dg-bag-name">空位</span><span class="dg-bag-type">可丢弃后开箱</span></div>';
  }
  const rarity = rarityDef(c.rarity);
  const color = safeColor((rarity && rarity.color) || c.color || '#e9edff');
  return `<div class="dg-bag-slot ${c.equipped ? 'dg-bag-equipped' : ''}" style="--dg-card-color:${color}">
    <span class="dg-bag-glyph" style="color:${color}">${escapeHtml(c.glyph || '❔')}</span>
    <span class="dg-bag-name" style="color:${color}">${escapeHtml(c.name || '未知物品')}</span>
    <span class="dg-bag-type">${escapeHtml(c.type || '')}${rarity ? ` · ${escapeHtml(rarity.label)}` : ''}</span>
    <span class="dg-bag-desc">${escapeHtml(c.sub || '')}</span>
    <div class="dg-bag-actions">${c.actions || ''}</div>
    ${c.equipped ? '<span class="dg-tag dg-tag-good">已装备</span>' : ''}
  </div>`;
}

/** 桌宠立绘 URL：内置皮肤走 buddy://app，自定义角色走 buddy://userdata。 */
function petUrl() {
  const skin = appearance && typeof appearance.skin === 'string' ? appearance.skin : '';
  if (!skin) return '';
  if (skin.startsWith('user:')) return `buddy://userdata/user-roles/${encodeURIComponent(skin.slice(5))}.png`;
  return `buddy://app/pet/skins/${encodeURIComponent(skin)}.png`;
}

function syncPetImages() {
  const imgs = [$('#dg-pet-avatar'), $('#dg-story-avatar'), $('#dg-battle-avatar')];
  for (const img of imgs) {
    if (!img) continue;
    img.onerror = () => { img.style.visibility = 'hidden'; };
    img.onload = () => { img.style.visibility = 'visible'; };
    if (petAvatarUrl) { img.src = petAvatarUrl; img.style.visibility = 'visible'; }
    else { img.removeAttribute('src'); img.style.visibility = 'hidden'; }
  }
  petImage = null;
  if (petAvatarUrl) {
    const img = new Image();
    img.onload = () => { petImage = img; };
    img.onerror = () => { petImage = null; };
    img.src = petAvatarUrl;
  }
}

/* ───────── 主进程状态同步 ───────── */
function applyState(data) {
  if (!data || typeof data !== 'object') return;
  stateSnapshot = data;
  catalog = data.catalog || catalog;
  save = data.save || save;
  profile = data.profile || profile;
  petName = String(data.petName || '我的桌宠');
  appearance = data.appearance || appearance;
  petAvatarUrl = petUrl();
  syncPetImages();
  renderHeader();
}

async function loadState() {
  const result = await unwrap(API.dungeonState());
  if (!result.ok || !result.data) {
    loadingMessage = `读取地牢存档失败：${errText(result)}`;
    return false;
  }
  applyState(result.data);
  return true;
}

async function refreshState() {
  const result = await unwrap(API.dungeonState());
  if (result.ok && result.data) applyState(result.data);
}

/**
 * 单一 action 通道。注意：dungeonAction 回带的 state 只有 {save,unlockLevel,catalog,today}，
 * 不含 profile / petName / appearance，因此先合并再向 dungeonState() 要一次完整视图。
 */
async function act(action, payload = {}) {
  const result = await unwrap(API.dungeonAction(action, payload));
  if (!result.ok) { toast(errText(result)); return null; }
  const extra = (result.data && typeof result.data === 'object') ? result.data : {};
  if (extra.state) applyState({ ...(stateSnapshot || {}), ...extra.state });
  await refreshState();
  renderActiveStatic();
  return extra;
}

function renderHeader() {
  const s = save || {};
  const p = profile || {};
  const unlock = (stateSnapshot && stateSnapshot.unlockLevel) || p.level || s.level || 1;
  setText('#dg-wallet-coins', s.coins == null ? 0 : s.coins);
  setText('#dg-wallet-materials', s.materials == null ? 0 : s.materials);
  setText('#dg-wallet-level', s.level == null ? 1 : s.level);
  setText('#dg-wallet-profile', unlock);
  setText('#dg-pet-name', petName);
  const cls = classDef(s.classId);
  setText('#dg-pet-class', cls ? cls.name : '未选职业');
  setText('#dg-map-unlock', `养成 Lv.${unlock} 决定地图解锁`);
  const note = $('#dg-hall-daily-note');
  if (note) {
    note.textContent = stateSnapshot && s.lastDaily === stateSnapshot.today
      ? '今日已签到 · 明日 0 点重置' : '每日 0 点重置，与桌宠陪伴档案同源';
  }
}

function renderActiveStatic() {
  if (screen === 'class') renderClassGrid();
  if (screen === 'map') renderMapGrid();
  if (screen === 'hall') renderHallSide();
}

/* ───────── 屏幕状态机 ───────── */
function setScreen(id) {
  if (!SCREENS.includes(id)) return;
  screen = id;
  for (const node of $$('.dg-screen')) node.classList.toggle('dg-active', node.dataset.screen === id);
  document.body.dataset.screen = id;
  // 进入任何屏幕都先收起弹层；战斗中的撤退确认由 requestRetreat() 之后再打开。
  closeModal();
  if (id === 'story') renderStory();
  if (id === 'tutorial') { ensureTutorial(); renderTutorialHud(); }
  if (id === 'class') renderClassGrid();
  if (id === 'hall') { ensureHall(); renderHallSide(); }
  if (id === 'map') renderMapGrid();
  if (id === 'battle') renderBattleHud();
  if (id === 'result') renderResult();
  renderHeader();
}

function enterHall() { ensureHall(); setScreen('hall'); }

/** 首次进入流程：剧情 → 教程 → 职业 → 大厅。QA 的 goto() 可直接绕过。 */
function enterFlow() {
  if (!save) { setScreen('loading'); return; }
  if (!save.storySeen) { storyIndex = 0; setScreen('story'); return; }
  if (!save.tutorialDone) { tutorialIndex = 0; tutorialWorld = null; setScreen('tutorial'); return; }
  if (!save.classId) { setScreen('class'); return; }
  enterHall();
}

/* ───────── 加载屏 ───────── */
function updateLoading(dt) {
  if (loadFailed || loadEntered) return;
  const cap = loadReady ? 100 : 92;
  loadProgress = Math.min(cap, loadProgress + dt * 0.075);
  const bar = $('#dg-load-bar');
  if (bar) bar.style.width = `${loadProgress.toFixed(1)}%`;
  setText('#dg-load-percent', `${Math.floor(loadProgress)}%`);
  const idx = Math.min(LOAD_LINES.length - 1, Math.floor(loadProgress / (100 / LOAD_LINES.length)));
  setText('#dg-load-text', LOAD_LINES[idx]);
  if (loadReady && loadProgress >= 99.9 && !loadEntered) {
    loadEntered = true;
    setTimeout(() => { enterFlow(); }, 220);
  }
}

async function boot() {
  loadFailed = false;
  loadReady = false;
  loadEntered = false;
  loadProgress = 0;
  const retry = $('#dg-load-retry');
  if (retry) retry.classList.add('dg-hidden');
  const ok = await loadState();
  if (ok) { loadReady = true; return; }
  loadFailed = true;
  setText('#dg-load-text', loadingMessage);
  if (retry) retry.classList.remove('dg-hidden');
}

/* ───────── 剧情 ───────── */
function storyLines() { return (catalog && Array.isArray(catalog.story)) ? catalog.story : []; }

function renderStory() {
  const lines = storyLines();
  const idx = Math.min(storyIndex, Math.max(0, lines.length - 1));
  setText('#dg-story-text', lines[idx] || '');
  setText('#dg-story-speaker', `${petName} · 序章`);
  const holder = $('#dg-story-progress');
  if (holder) holder.innerHTML = lines.map((_, i) => `<i class="${i <= idx ? 'dg-on' : ''}"></i>`).join('');
  const next = $('#dg-story-next');
  if (next) next.textContent = idx >= lines.length - 1 ? '进入地牢 ▶' : '继续 ▶';
}

function storyNext() {
  if (storyIndex < storyLines().length - 1) { storyIndex += 1; renderStory(); return; }
  void finishStory();
}

async function finishStory() {
  const result = await act('story');
  if (!result) return;
  if (!save.tutorialDone) { tutorialIndex = 0; tutorialWorld = null; setScreen('tutorial'); }
  else if (!save.classId) setScreen('class');
  else enterHall();
}

/* ───────── 新手教程 ───────── */
function tutorialSteps() { return (catalog && Array.isArray(catalog.tutorial)) ? catalog.tutorial : []; }
function tutorialStep() { return tutorialSteps()[tutorialIndex] || null; }

function ensureTutorial() {
  if (tutorialWorld) return;
  const cls = currentClass();
  const maxHp = Math.max(1, Math.round(Number(cls && cls.baseHp) || 100));
  tutorialWorld = {
    player: { x: VIEW.tutW * 0.08, y: VIEW.tutH * 0.5, r: TUNING.playerRadius, hp: maxHp, maxHp, attackCd: 0, invuln: 0 },
    marker: { x: VIEW.tutW * 0.54, y: VIEW.tutH * 0.5 },
    dummy: { x: VIEW.tutW * 0.68, y: VIEW.tutH * 0.5, r: 22, flash: 0 },
    hits: 0,
    blocks: 0,
    bullets: [],
    counters: [],
    effects: [],
    counterCd: 0,
    time: 0,
    completed: false
  };
}

function renderTutorialHud() {
  const steps = tutorialSteps();
  const step = tutorialStep();
  const t = tutorialWorld;
  setText('#dg-tutorial-step', `${Math.min(tutorialIndex + 1, steps.length || 1)} / ${steps.length || 1}`);
  setText('#dg-tutorial-title', step ? step.title : '教程完成');
  setText('#dg-tutorial-text', step ? step.text : '');
  setText('#dg-tutorial-hint', step ? `提示：${step.hint || ''}（靠近稻草人再攻击）` : '');
  setText('#dg-tutorial-hp', t ? `生命 ${Math.ceil(t.player.hp)} / ${t.player.maxHp}` : '');
  let progress = '进度：完成';
  if (step && step.goal === 'move') progress = '进度：用 W A S D 走向发光标记';
  else if (step && step.goal === 'hits') progress = `击中 ${t ? t.hits : 0} / ${step.target || 1}`;
  else if (step && step.goal === 'blocks') progress = `成功格挡 ${t ? t.blocks : 0} / ${step.target || 1}`;
  setText('#dg-tutorial-progress', progress);
  const back = $('#dg-tutorial-back');
  if (back) back.classList.toggle('dg-hidden', !(step && step.goal === 'done'));
}

function advanceTutorial() {
  if (tutorialIndex < tutorialSteps().length - 1) {
    tutorialIndex += 1;
    const t = tutorialWorld;
    if (t) { t.counterCd = 0; t.counters = []; t.bullets = []; }
    renderTutorialHud();
  }
}

async function finishTutorial() {
  if (tutorialWorld) tutorialWorld.completed = true;
  const result = await act('tutorial');
  if (!result) return;
  if (!save.classId) setScreen('class');
  else enterHall();
}

function tutorialHit(t) {
  t.hits += 1;
  t.dummy.flash = 180;
  t.effects.push({ type: 'text', text: '命中!', x: t.dummy.x, y: t.dummy.y - 34, life: 620, max: 620, color: PALETTE.core });
}

function tutorialAttack(t, aim) {
  const w = equippedWeapon();
  if (!w || t.player.attackCd > 0) return;
  const p = t.player;
  t.player.attackCd = Math.max(60, Number(w.rate) || 300);
  const rarity = equippedRarity();
  const dmg = Number(w.damage || 0)
    * (Number(rarity && rarity.mult) || 1)
    * (isMatch(w.id) ? (Number(catalog && catalog.matchBonus) || 1) : 1)
    * (1 + 0.08 * (Number(save && save.upgrades && save.upgrades.weapon) || 0));
  if (w.kind === 'melee') {
    const range = (Number(w.range) || 60) + 40;
    t.effects.push({ type: 'arc', x: p.x, y: p.y, angle: aim, range, life: 220, max: 220, color: safeColor(rarity && rarity.color) });
    const toDummy = Math.atan2(t.dummy.y - p.y, t.dummy.x - p.x);
    if (dist(p.x, p.y, t.dummy.x, t.dummy.y) <= range + p.r + t.dummy.r
      && Math.abs(angleDiff(toDummy, aim)) <= 1.2) tutorialHit(t);
  } else {
    const pellets = Math.max(1, Math.round(Number(w.pellets) || 1));
    const speed = Number(w.speed) || 8;
    const range = Number(w.range) || 400;
    for (let i = 0; i < pellets; i += 1) {
      const a = aim + (i - (pellets - 1) / 2) * TUNING.pelletSpread;
      t.bullets.push({ x: p.x, y: p.y, angle: a, speed, range, traveled: 0, dmg, radius: 6, dead: false });
    }
  }
}

function spawnCounter(t) {
  const angle = Math.atan2(t.player.y - t.dummy.y, t.player.x - t.dummy.x);
  t.counters.push({ x: t.dummy.x, y: t.dummy.y, angle, speed: 3.2, r: 9, warn: 420, life: 4200, dead: false });
}

function updateTutorial(dt) {
  const t = tutorialWorld;
  const step = tutorialStep();
  if (!t || !step || t.completed) return;
  const p = t.player;
  const stepFactor = dt / 16.67;
  t.time += dt;
  const cls = currentClass();
  const speed = (Number(cls && cls.moveSpeed) || 3) * (isBlocking() ? 0.55 : 1);
  let dx = 0; let dy = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) dy -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) dy += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) dx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) dx += 1;
  if (dx || dy) {
    const len = Math.hypot(dx, dy);
    p.x = clamp(p.x + (dx / len) * speed * stepFactor, 24, VIEW.tutW - 24);
    p.y = clamp(p.y + (dy / len) * speed * stepFactor, 24, VIEW.tutH - 24);
  }
  p.attackCd = Math.max(0, p.attackCd - dt);
  p.invuln = Math.max(0, p.invuln - dt);
  t.dummy.flash = Math.max(0, t.dummy.flash - dt);

  if (keys.has('Space')) tutorialAttack(t, Math.atan2(t.dummy.y - p.y, t.dummy.x - p.x));
  else if (mouse.left) tutorialAttack(t, Math.atan2(mouse.y - p.y, mouse.x - p.x));

  for (const b of t.bullets) {
    const mx = Math.cos(b.angle) * b.speed * stepFactor;
    const my = Math.sin(b.angle) * b.speed * stepFactor;
    b.x += mx; b.y += my; b.traveled += Math.hypot(mx, my);
    if (dist(b.x, b.y, t.dummy.x, t.dummy.y) < t.dummy.r + b.radius) { tutorialHit(t); b.dead = true; }
    if (b.traveled > b.range || b.x < 0 || b.x > VIEW.tutW || b.y < 0 || b.y > VIEW.tutH) b.dead = true;
  }
  t.bullets = t.bullets.filter((b) => !b.dead);

  if (step.goal === 'blocks') {
    t.counterCd -= dt;
    if (t.counterCd <= 0) { spawnCounter(t); t.counterCd = 1800; }
    for (const c of t.counters) {
      if (c.warn > 0) { c.warn -= dt; continue; }
      c.x += Math.cos(c.angle) * c.speed * stepFactor;
      c.y += Math.sin(c.angle) * c.speed * stepFactor;
      c.life -= dt;
      if (dist(c.x, c.y, p.x, p.y) < p.r + c.r) {
        if (isBlocking()) {
          t.blocks += 1;
          t.effects.push({ type: 'text', text: '格挡成功!', x: p.x, y: p.y - 34, life: 760, max: 760, color: PALETTE.primary });
        } else {
          p.hp = Math.max(1, p.hp - 6);
          t.effects.push({ type: 'text', text: '-6', x: p.x, y: p.y - 34, life: 700, max: 700, color: PALETTE.danger });
        }
        c.dead = true;
      }
      if (c.life <= 0) c.dead = true;
    }
    t.counters = t.counters.filter((c) => !c.dead);
  }

  for (const e of t.effects) e.life -= dt;
  t.effects = t.effects.filter((e) => e.life > 0);

  if (step.goal === 'move' && dist(p.x, p.y, t.marker.x, t.marker.y) < 44) advanceTutorial();
  else if (step.goal === 'hits' && t.hits >= (Number(step.target) || 1)) advanceTutorial();
  else if (step.goal === 'blocks' && t.blocks >= (Number(step.target) || 1)) advanceTutorial();
}

/* ───────── 画布通用绘制 ───────── */
function getCtx(canvas) { return canvas ? canvas.getContext('2d') : null; }

function drawFloor(ctx, w, h, tint, time) {
  ctx.fillStyle = '#080d1e';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = rgba(tint, 0.16);
  ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += 48) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y <= h; y += 48) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  for (let i = 0; i < 26; i += 1) {
    const sx = (i * 137.5) % w;
    const sy = (i * 79.3) % h;
    ctx.fillStyle = `rgba(255,215,106,${(0.12 + 0.1 * Math.sin(time / 700 + i)).toFixed(3)})`;
    ctx.fillRect(sx, sy, 2, 2);
  }
  const grad = ctx.createRadialGradient(w / 2, h / 2, h * 0.18, w / 2, h / 2, h * 0.9);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.58)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

function drawGlyph(ctx, glyph, x, y, size, color) {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${size}px "Segoe UI Emoji","Apple Color Emoji","Microsoft YaHei",sans-serif`;
  ctx.shadowColor = color || PALETTE.ink;
  ctx.shadowBlur = size * 0.4;
  ctx.fillStyle = color || PALETTE.ink;
  ctx.fillText(String(glyph || '●'), x, y);
  ctx.restore();
}

function drawBar(ctx, x, y, w, h, ratio, color) {
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w * clamp(ratio, 0, 1), h);
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
}

/** 玩家角色：v2.9.0 多边形勇者造型（多边形剪影 + 桌宠面部贴片），不再圆形包裹。 */
function drawPet(ctx, x, y, r, time, opts = {}) {
  if (!ctx) return;
  drawHero(ctx, x, y, r, {
    aim: opts.aim ?? -Math.PI / 2,
    blocking: Boolean(opts.blocking),
    stealth: Number(opts.stealth || 0) > 0,
    flash: Number(opts.flash || 0) > 0,
    time,
    petImage: petImage && petImage.complete && petImage.naturalWidth > 0 ? petImage : null,
    petName
  });
}

function drawEffects(ctx, effects) {
  for (const e of effects) {
    const alpha = clamp(e.life / (e.max || e.life || 1), 0, 1);
    if (e.type === 'arc') {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(e.x, e.y);
      ctx.arc(e.x, e.y, e.range, e.angle - TUNING.meleeArc / 2, e.angle + TUNING.meleeArc / 2);
      ctx.closePath();
      ctx.fillStyle = rgba(e.color || PALETTE.core, 0.3 * alpha);
      ctx.fill();
      ctx.strokeStyle = rgba(e.color || PALETTE.core, 0.8 * alpha);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    } else if (e.type === 'ring') {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.radius * (1.15 - alpha * 0.15), 0, Math.PI * 2);
      ctx.strokeStyle = e.color || PALETTE.core;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.restore();
    } else if (e.type === 'text') {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = 'bold 15px "Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = e.color || PALETTE.ink;
      ctx.fillText(String(e.text), e.x, e.y);
      ctx.restore();
    }
  }
}

/**
 * 自定义复古像素箭头光标（替代系统指针）：鲜艳色相随时间反复渐变。
 * 画布 CSS 已 cursor:none，只在鼠标进入过画布后绘制。
 */
function drawCursor(ctx, time) {
  if (!mouse.seen) return;
  const hue = (time * 0.1) % 360;
  for (let row = 0; row < CURSOR_PIXELS.length; row += 1) {
    const line = CURSOR_PIXELS[row];
    for (let col = 0; col < line.length; col += 1) {
      const ch = line[col];
      if (ch === '.') continue;
      const x = mouse.x + col * CURSOR_CELL;
      const y = mouse.y + row * CURSOR_CELL;
      if (ch === 'o') {
        ctx.fillStyle = 'rgba(10, 12, 28, 0.9)';
      } else {
        ctx.fillStyle = `hsl(${(hue + row * 16) % 360} 95% 62%)`;
      }
      ctx.fillRect(x, y, CURSOR_CELL, CURSOR_CELL);
    }
  }
}

/* ───────── 教程绘制 ───────── */
function drawTutorial() {
  const ctx = getCtx($('#dg-tutorial-canvas'));
  const t = tutorialWorld;
  if (!ctx || !t) return;
  const W = VIEW.tutW; const H = VIEW.tutH;
  drawFloor(ctx, W, H, '#3a4a8a', t.time);
  ctx.fillStyle = 'rgba(95,208,138,0.055)';
  ctx.fillRect(0, 0, W * 0.5, H);
  ctx.fillStyle = 'rgba(177,140,255,0.055)';
  ctx.fillRect(W * 0.5, 0, W * 0.5, H);
  ctx.strokeStyle = rgba(PALETTE.core, 0.45);
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(W * 0.5, 16);
  ctx.lineTo(W * 0.5, H - 16);
  ctx.stroke();
  ctx.font = '13px "Microsoft YaHei",sans-serif';
  ctx.textAlign = 'left';
  ctx.fillStyle = PALETTE.good;
  ctx.fillText('移动训练区', 22, 28);
  ctx.fillStyle = PALETTE.primary;
  ctx.fillText('战斗训练区', W * 0.5 + 22, 28);

  const step = tutorialStep();
  if (step && step.goal === 'move') {
    const pulse = 0.55 + 0.35 * Math.sin(t.time / 220);
    ctx.beginPath();
    ctx.arc(t.marker.x, t.marker.y, 26 + pulse * 10, 0, Math.PI * 2);
    ctx.fillStyle = rgba(PALETTE.core, 0.18 + pulse * 0.18);
    ctx.fill();
    drawGlyph(ctx, '✦', t.marker.x, t.marker.y, 30, PALETTE.core);
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(t.dummy.x, t.dummy.y, t.dummy.r + 6, 0, Math.PI * 2);
  ctx.fillStyle = rgba(PALETTE.core, 0.13);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(t.dummy.x, t.dummy.y, t.dummy.r, 0, Math.PI * 2);
  ctx.fillStyle = t.dummy.flash > 0 ? '#fff3c4' : '#8a6b45';
  ctx.fill();
  ctx.strokeStyle = PALETTE.core;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
  drawGlyph(ctx, '🎯', t.dummy.x, t.dummy.y, 26, '#3a2412');
  ctx.font = '12px "Microsoft YaHei",sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = PALETTE.ink;
  ctx.fillText('稻草人', t.dummy.x, t.dummy.y + t.dummy.r + 16);

  for (const c of t.counters) {
    ctx.beginPath();
    ctx.arc(c.x, c.y, c.r + (c.warn > 0 ? 8 : 2), 0, Math.PI * 2);
    ctx.strokeStyle = c.warn > 0 ? PALETTE.core : PALETTE.danger;
    ctx.lineWidth = c.warn > 0 ? 2 : 3;
    ctx.stroke();
  }
  for (const b of t.bullets) {
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.core;
    ctx.fill();
  }
  drawEffects(ctx, t.effects);
  drawPet(ctx, t.player.x, t.player.y, t.player.r, t.time);
  drawCursor(ctx, t.time);
}

/* ───────── 大厅 ───────── */
function ensureHall() {
  if (hallWorld) return;
  hallWorld = { player: { x: VIEW.hallW * 0.5, y: VIEW.hallH * 0.62, r: TUNING.playerRadius, dir: 1 }, near: '', time: 0 };
}

function hallPoints() {
  const def = (catalog && catalog.hall) || {};
  return Object.values(def)
    .filter((p) => p && typeof p === 'object')
    .map((p) => ({ ...p, px: Number(p.x) * VIEW.hallW, py: Number(p.y) * VIEW.hallH }));
}

function updateHall(dt) {
  const h = hallWorld;
  if (!h) return;
  h.time += dt;
  const cls = currentClass();
  const speed = Number(cls && cls.moveSpeed) || 3;
  const stepFactor = dt / 16.67;
  let dx = 0; let dy = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) dy -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) dy += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) dx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) dx += 1;
  if (dx || dy) {
    const len = Math.hypot(dx, dy);
    h.player.x = clamp(h.player.x + (dx / len) * speed * stepFactor, 30, VIEW.hallW - 30);
    h.player.y = clamp(h.player.y + (dy / len) * speed * stepFactor, 30, VIEW.hallH - 30);
  }
  let near = '';
  let best = Infinity;
  for (const p of hallPoints()) {
    const d = dist(h.player.x, h.player.y, p.px, p.py);
    if (d < TUNING.interactDist && d < best) { near = p.id; best = d; }
  }
  if (near !== h.near) {
    h.near = near;
    const prompt = $('#dg-hall-prompt');
    if (prompt) {
      const p = hallPoints().find((item) => item.id === near);
      if (p) {
        prompt.innerHTML = `<b>E</b> 与「${escapeHtml(p.name)}」交互 <span class="dg-muted">· ${escapeHtml(p.desc)}</span>`;
        prompt.classList.remove('dg-hidden');
      } else prompt.classList.add('dg-hidden');
    }
  }
}

function drawHall() {
  const ctx = getCtx($('#dg-hall-canvas'));
  const h = hallWorld;
  if (!ctx || !h) return;
  const W = VIEW.hallW; const H = VIEW.hallH;
  drawFloor(ctx, W, H, '#4a5aa0', h.time);
  ctx.strokeStyle = rgba(PALETTE.primary, 0.35);
  ctx.lineWidth = 6;
  ctx.strokeRect(14, 14, W - 28, H - 28);
  // v2.9.0：中央星核改为菱形晶体 + 光晕，不再圆形包裹。
  const coreR = 46 + 6 * Math.sin(h.time / 700);
  ctx.save();
  const g = ctx.createRadialGradient(W * 0.5, H * 0.5, 4, W * 0.5, H * 0.5, coreR + 30);
  g.addColorStop(0, rgba(PALETTE.core, 0.22));
  g.addColorStop(1, rgba(PALETTE.core, 0));
  ctx.fillStyle = g;
  ctx.fillRect(W * 0.5 - coreR - 30, H * 0.5 - coreR - 30, (coreR + 30) * 2, (coreR + 30) * 2);
  const spin = h.time / 1400;
  for (let layer = 0; layer < 2; layer++) {
    ctx.save();
    ctx.translate(W * 0.5, H * 0.5);
    ctx.rotate(spin * (layer ? -1 : 1));
    ctx.beginPath();
    const rr = coreR * (layer ? 0.62 : 0.95);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rad = i % 2 === 0 ? rr : rr * 0.42;
      const px = Math.cos(a) * rad, py = Math.sin(a) * rad;
      i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = rgba(layer ? '#fff2c0' : PALETTE.core, layer ? 0.92 : 0.55);
    ctx.fill();
    ctx.strokeStyle = rgba('#fff7d8', 0.85);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
  ctx.font = '12px "Microsoft YaHei",sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = rgba(PALETTE.core, 0.8);
  ctx.fillText('星核之渊 · 大厅', W * 0.5, H * 0.5 + coreR + 16);

  // v2.9.0：六设施改为各自独立的实体造型（实验台 / 转盘 / 传送门 / 宝箱 / 铁砧 / 神殿）。
  for (const p of hallPoints()) {
    const active = h.near === p.id;
    drawFacility(ctx, p.id, p.px, p.py, 27, active ? PALETTE.core : PALETTE.primary, h.time);
    ctx.font = '12px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = active ? PALETTE.core : PALETTE.ink;
    ctx.fillText(String(p.name || ''), p.px, p.py + 48);
    if (active) drawGlyph(ctx, 'E', p.px, p.py - 44, 16, PALETTE.core);
  }
  drawPet(ctx, h.player.x, h.player.y, h.player.r, h.time);
  drawCursor(ctx, h.time);
}

function renderHallSide() {
  const s = save || {};
  const cls = classDef(s.classId);
  const w = equippedWeapon();
  const r = equippedRarity();
  const up = s.upgrades || {};
  const maxUp = (catalog && catalog.maxUpgrade) || 0;
  const profileBox = $('#dg-hall-profile');
  if (profileBox) {
    profileBox.innerHTML = [
      `<div>勇者：<b>${escapeHtml(petName)}</b></div>`,
      `<div>职业：<b>${escapeHtml(cls ? cls.name : '未选择')}</b></div>`,
      `<div>武器：<b>${escapeHtml(w ? `${w.glyph} ${w.name}` : '—')}</b> <span style="color:${safeColor(r && r.color)}">${escapeHtml(r ? r.label : '')}</span></div>`,
      `<div>职业适配：<b>${escapeHtml(matchText())}</b></div>`,
      `<div>研究所：武器 Lv.${escapeHtml(up.weapon || 0)} / 护甲 Lv.${escapeHtml(up.armor || 0)} · 上限 Lv.${escapeHtml(maxUp)}</div>`,
      `<div>金币 <b>${escapeHtml(s.coins || 0)}</b> · 材料 <b>${escapeHtml(s.materials || 0)}</b></div>`,
      `<div>抽奖 <b>${escapeHtml(s.spins || 0)}</b> 次 · 已通关 <b>${escapeHtml(Object.keys(s.cleared || {}).length)}</b> 张地图</div>`
    ].join('');
  }
  const list = $('#dg-hall-list');
  if (list) {
    list.innerHTML = hallPoints().map((p) =>
      `<li><span>${escapeHtml(p.glyph)}</span><span><b>${escapeHtml(p.name)}</b><br><span class="dg-muted">${escapeHtml(p.desc)}</span></span></li>`
    ).join('');
  }
}

/* ───────── 弹层与设施 ───────── */
/**
 * 显示弹层。
 * @param {string} title 标题
 * @param {string} body 内容 HTML
 * @param {string} actions 按钮区 HTML
 * @param {boolean} [wide] 是否使用加宽的背包网格布局
 */
function showModal(title, body, actions, wide = false) {
  setText('#dg-modal-title', title);
  const bodyNode = $('#dg-modal-body');
  const actionsNode = $('#dg-modal-actions');
  if (bodyNode) bodyNode.innerHTML = body || '';
  if (actionsNode) actionsNode.innerHTML = actions || '';
  const panel = $('#dg-modal .dg-modal-panel');
  if (panel) panel.classList.toggle('dg-wide', Boolean(wide));
  const modal = $('#dg-modal');
  if (modal) modal.classList.remove('dg-hidden');
}
function closeModal() {
  const modal = $('#dg-modal');
  if (modal) modal.classList.add('dg-hidden');
  modalBusy = false;
}
function modalOpen() {
  const modal = $('#dg-modal');
  return Boolean(modal && !modal.classList.contains('dg-hidden'));
}

function rewardHtml(item) {
  if (!item) return '';
  const w = weaponDef(item.id);
  const r = rarityDef(item.rarity);
  if (!w || !r) return '';
  return `<div class="dg-big-reward"><span class="dg-reward-glyph" style="color:${safeColor(r.color)}">${escapeHtml(w.glyph)}</span>
    <div class="dg-reward-name" style="color:${safeColor(r.color)}">${escapeHtml(w.name)} · ${escapeHtml(r.label)}</div>
    <p>${escapeHtml(w.desc || '')}</p>
    <p class="dg-muted">基础伤害 ${escapeHtml(w.damage)} · 稀有度倍率 ×${escapeHtml(r.mult)} · ${escapeHtml(matchLabelFor(item.id))}</p></div>`;
}

function itemRow(item, isEquipped) {
  if (!item) return '<p class="dg-muted">无</p>';
  const w = weaponDef(item.id);
  const r = rarityDef(item.rarity);
  if (!w || !r) return '';
  const matched = isMatch(item.id);
  return `<div class="dg-item">
    <span class="dg-item-glyph" style="color:${safeColor(r.color)}">${escapeHtml(w.glyph)}</span>
    <div class="dg-item-info"><b style="color:${safeColor(r.color)}">${escapeHtml(w.name)} · ${escapeHtml(r.label)}</b>
      <small>${escapeHtml(w.kind)} · 伤害 ${escapeHtml(w.damage)} · 攻速 ${escapeHtml(w.rate)}ms · 射程 ${escapeHtml(w.range)} · ${escapeHtml(matchLabelFor(item.id))}</small></div>
    ${isEquipped
      ? '<span class="dg-tag dg-tag-good">装备中</span>'
      : `<span class="dg-tag ${matched ? 'dg-tag-good' : 'dg-tag-none'}">${escapeHtml(matched ? `适配 +${bonusPercent()}%` : '无加成')}</span><button class="dg-btn dg-btn-small" type="button" data-dg-action="equip" data-dg-uid="${escapeHtml(item.uid)}">装备</button>`}
  </div>`;
}

function openLab(last) {
  const s = save || {};
  const up = s.upgrades || {};
  const max = (catalog && catalog.maxUpgrade) || 0;
  const row = (kind, name, glyph) => {
    const level = Number(up[kind]) || 0;
    const disabled = level >= max ? 'disabled' : '';
    return `<div class="dg-row"><div><b>${escapeHtml(glyph)} ${escapeHtml(name)}</b><br>
      <span class="dg-muted">当前 Lv.${escapeHtml(level)} / ${escapeHtml(max)} · 消耗材料与金币由主进程校验</span></div>
      <button class="dg-btn dg-btn-small dg-btn-primary" type="button" data-dg-action="upgrade" data-dg-kind="${escapeHtml(kind)}" ${disabled}>强化</button></div>`;
  };
  const cost = last ? `本次消耗：${escapeHtml(last.costMaterials)} 材料 + ${escapeHtml(last.costCoins)} 金币 → Lv.${escapeHtml(last.level)}` : '';
  showModal('⚗ 研究所',
    `<p>消耗材料与金币强化武器 / 护甲，最高 ${escapeHtml(max)} 级。武器强化提升伤害，护甲强化降低受到的伤害。</p>
     ${row('weapon', '武器强化', '⚔')}${row('armor', '护甲强化', '🛡')}
     <p class="dg-muted">强化消耗与上限统一由主进程结算，成功后回带本次实际消耗。</p>
     <div id="dg-lab-cost" class="dg-muted">${cost}</div>`,
    '<button class="dg-btn" type="button" data-dg-action="close">关闭</button>');
}

async function doUpgrade(kind) {
  if (modalBusy || (kind !== 'weapon' && kind !== 'armor')) return;
  modalBusy = true;
  const result = await act('upgrade', { kind });
  modalBusy = false;
  if (!result) return;
  openLab(result);
  toast(`强化成功 → Lv.${result.level}`);
}

function openWheel(weapon) {
  const s = save || {};
  const cost = (catalog && catalog.spinCost) || 0;
  const body = weapon
    ? `<h4>🎉 抽到了</h4>${rewardHtml(weapon)}`
    : `<p>每次消耗 <b>${escapeHtml(cost)}</b> 金币，按稀有度权重随机抽取一把武器并存入战利品箱。</p>
       <p class="dg-muted">当前金币 ${escapeHtml(s.coins || 0)} · 已抽 ${escapeHtml(s.spins || 0)} 次 · 稀有度与权重由地牢图鉴下发</p>`;
  showModal('🎡 抽奖转盘', body,
    `<button class="dg-btn" type="button" data-dg-action="close">收下</button>
     <button class="dg-btn dg-btn-primary" type="button" data-dg-action="spin">🎡 抽奖（${escapeHtml(cost)} 金币）</button>`);
}

async function doSpin() {
  if (modalBusy) return;
  modalBusy = true;
  const result = await act('spin');
  modalBusy = false;
  if (!result) return;
  openWheel(result.weapon || null);
  const w = result.weapon && weaponDef(result.weapon.id);
  toast(w ? `抽到 ${w.name}` : '抽奖完成');
}

function openChest() {
  const s = save || {};
  const items = Array.isArray(s.inventory) ? s.inventory : [];
  const gearSlotsCfg = (catalog && catalog.gearSlots) || ['armor', 'amulet', 'boots', 'ring'];
  const slotNames = (catalog && catalog.gearSlotNames) || {};
  const equippedGear = gearSlotsCfg.map((slot) => {
    const uid = s.gearEquipped ? s.gearEquipped[slot] : '';
    const inst = uid ? (s.gear || []).find((g) => g.uid === uid) : null;
    const def = inst && gearDef(inst.id);
    const r = inst && rarityDef(inst.rarity);
    if (!def) return '';
    const slotName = slotNames[slot] || slot;
    return `<div>[${escapeHtml(slotName)}] ${escapeHtml(def.glyph)} <b style="color:${safeColor(r && r.color)}">${escapeHtml(def.name)}</b> <small>(${escapeHtml(def.desc)})</small></div>`;
  }).join('');

  // 主进程写入的 uid 不会被渲染层伪造：丢弃只传 kind + uid，由主进程校验后落盘。
  const dropBtn = (kind, uid) => `<button class="dg-btn dg-btn-small dg-btn-danger" type="button" data-dg-action="drop-lobby" data-dg-kind="${kind}" data-dg-uid="${escapeHtml(uid)}">丢弃</button>`;
  const gearCards = (s.gear || []).map((inst) => {
    const def = gearDef(inst.id);
    const r = rarityDef(inst.rarity);
    if (!def) return '';
    const equipped = gearSlotsCfg.some((slot) => s.gearEquipped && s.gearEquipped[slot] === inst.uid);
    const slotName = slotNames[def.slot] || def.slot;
    const actions = equipped
      ? '<span class="dg-tag dg-tag-good">已穿戴 · 先换下再丢</span>'
      : `<button class="dg-btn dg-btn-small" type="button" data-dg-action="equipGear" data-dg-uid="${escapeHtml(inst.uid)}">穿戴</button>${dropBtn('gear', inst.uid)}`;
    return bagCardHtml({ glyph: def.glyph, name: def.name, rarity: inst.rarity, type: slotName,
      sub: effectSummary(def, r), actions, equipped });
  });
  const weaponCards = items.map((item) => {
    const w = weaponDef(item.id);
    const r = rarityDef(item.rarity);
    if (!w) return '';
    const actions = `<button class="dg-btn dg-btn-small dg-btn-primary" type="button" data-dg-action="equip" data-dg-uid="${escapeHtml(item.uid)}">装备</button>${dropBtn('weapon', item.uid)}`;
    return bagCardHtml({ glyph: w.glyph, name: w.name, rarity: item.rarity, type: `${w.kind} · 伤害 ${w.damage}`,
      sub: w.desc, actions });
  });
  // v3.6.2：显示容量，避免玩家在满仓时才被主进程拒绝（equip / spin 满仓现在会抛错而不是静默截断）。
  const invCap = Number(catalog && catalog.maxInventory) || 24;
  const gearCap = Number(catalog && catalog.maxGear) || 12;
  const gemCap = Number(catalog && catalog.maxGems) || 40;
  const pouchCap = Number(catalog && catalog.maxPouch) || 5;
  const invFull = items.length >= invCap;
  const gearFull = (s.gear || []).length >= gearCap;
  const capNote = `<p class="dg-muted">容量：武器 <b class="${invFull ? 'dg-danger-text' : ''}">${items.length} / ${invCap}</b>
    · 装备 <b class="${gearFull ? 'dg-danger-text' : ''}">${(s.gear || []).length} / ${gearCap}</b>
    · 宝石 <b>${(s.gems || []).length} / ${gemCap}</b> · 随行仓库 <b>${(s.pouch || []).length} / ${pouchCap}</b>
    ${invFull ? '<br><b class="dg-danger-text">⚠ 武器背包已满：换装与抽奖都会被拒绝，请先丢弃一把武器。</b>' : ''}</p>`;
  const body = `${capNote}<h4>当前装备</h4>${itemRow(s.equipped, true)}
    <h4>已穿戴装备</h4><div class="dg-hall-profile">${equippedGear || '<p class="dg-muted">四件槽位都是空的。</p>'}</div>
    <h4>装备背包（${escapeHtml((s.gear || []).length)} / ${gearCap} 件）</h4>
    <div class="dg-bag-grid">${gearCards.join('') || '<p class="dg-muted">还没有装备：装备可以从副本宝箱里开出。</p>'}</div>
    <h4>武器背包（${escapeHtml(items.length)} / ${invCap} 件）</h4>
    <div class="dg-bag-grid">${weaponCards.join('') || '<p class="dg-muted">背包是空的，去抽奖转盘抽一把吧。</p>'}</div>
    <p class="dg-muted">不适配的武器可以正常使用，只是没有职业适配加成。丢弃为永久删除，由主进程校验 uid 后落盘。</p>`;
  showModal('🎁 战利品箱', body, '<button class="dg-btn" type="button" data-dg-action="close">关闭</button>', true);
}

/* ───────── v2.4.0：铁匠铺（打孔付费 / 镶嵌免费 / 取下免费） ───────── */
let smithyUid = '';

function smithyWeaponOptions() {
  const list = [];
  if (save && save.equipped && save.equipped.uid !== 'start') list.push(save.equipped);
  for (const item of (save && save.inventory) || []) list.push(item);
  return list;
}

function renderSmithy(lastResult) {
  const cfg = smithyCfg();
  const options = smithyWeaponOptions();
  const uid = smithyUid || (options[0] && options[0].uid) || '';
  const w = options.find((entry) => entry.uid === uid);
  if (!w) {
    showModal('🔨 铁匠铺',
      '<p>还没有可锻造的武器：先去抽奖转盘抽一把，或进入副本打宝。</p>',
      '<button class="dg-btn" type="button" data-dg-action="close">关闭</button>');
    return;
  }
  const holes = weaponHoles(uid);
  const socketed = weaponSocketed(uid);
  const def = weaponDef(w.id);
  const r = rarityDef(w.rarity);
  const nextCost = cfg.costs[holes] || null;
  const slotCells = [];
  for (let i = 0; i < Math.max(holes, 0); i += 1) {
    const slotVal = socketed[i];
    if (slotVal && typeof slotVal === 'object') {
      const gem = gemDef(slotVal.id);
      slotCells.push(`<div class="dg-item"><span class="dg-item-glyph" style="color:${safeColor(gem && gem.color)}">${escapeHtml(gem ? gem.glyph : '💎')}</span>
        <div class="dg-item-info"><b style="color:${safeColor(gem && gem.color)}">孔 ${i + 1} · ${escapeHtml(gem ? gem.name : '宝石')}</b>
        <small>${escapeHtml(gem ? `${gem.desc}（已生效，取下后失效）` : '')}</small></div>
        <button class="dg-btn dg-btn-small" type="button" data-dg-action="unsocket" data-dg-uid="${escapeHtml(uid)}" data-dg-slot="${i}">取下（免费）</button></div>`);
    } else {
      const gems = (save && Array.isArray(save.gems)) ? save.gems : [];
      const picker = gems.length
        ? gems.map((g) => {
          const gd = gemDef(g.id);
          return `<button class="dg-btn dg-btn-small" type="button" data-dg-action="socket" data-dg-uid="${escapeHtml(uid)}" data-dg-slot="${i}" data-dg-gem="${escapeHtml(g.uid)}">${escapeHtml(gd ? `${gd.glyph} ${gd.name}` : g.id)}<br><small>${escapeHtml(gd ? gd.desc : '')}</small></button>`;
        }).join(' ')
        : '<span class="dg-muted">宝石库是空的：去副本开宝箱吧。</span>';
      slotCells.push(`<div class="dg-item"><span class="dg-item-glyph">⚪</span>
        <div class="dg-item-info"><b>孔 ${i + 1} · 空孔位</b><small>镶嵌免费，可随时取下换宝石</small><div class="dg-gem-picker">${picker}</div></div></div>`);
    }
  }
  const weaponRows = options.map((entry) => {
    const wd = weaponDef(entry.id);
    const rd = rarityDef(entry.rarity);
    const active = entry.uid === uid;
    return `<button class="dg-btn dg-btn-small ${active ? 'dg-btn-primary' : ''}" type="button" data-dg-action="smithy-select" data-dg-uid="${escapeHtml(entry.uid)}">${escapeHtml(wd ? `${wd.glyph} ${wd.name}` : entry.id)} · ${escapeHtml(rd ? rd.label : '')}${entry.uid === (save && save.equipped && save.equipped.uid) ? '（装备中）' : ''} · 孔 ${weaponHoles(entry.uid)}/${escapeHtml(cfg.maxHoles)}</button>`;
  }).join(' ');
  const drillBtn = holes < Number(cfg.maxHoles)
    ? `<button class="dg-btn dg-btn-primary" type="button" data-dg-action="drill" data-dg-uid="${escapeHtml(uid)}">🔨 打第 ${holes + 1} 个孔（${escapeHtml(nextCost ? `${nextCost.coins} 金币 + ${nextCost.materials} 材料` : '—')}）</button>`
    : `<span class="dg-tag dg-tag-good">孔位已满（${escapeHtml(cfg.maxHoles)} 个）</span>`;
  const lastTip = lastResult ? `<div id="dg-lab-cost" class="dg-muted">上次操作：${escapeHtml(lastResult.message || '')}</div>` : '';
  showModal('🔨 铁匠铺',
    `<p>选择一把武器进行锻造。<b>打孔付费</b>（越往后越贵），<b>镶嵌与取下永久免费</b>；只有镶在当前装备武器上的宝石才会生效。</p>
     <div class="dg-gem-picker">${weaponRows}</div>
     <div class="dg-item"><span class="dg-item-glyph" style="color:${safeColor(r && r.color)}">${escapeHtml(def ? def.glyph : '⚔')}</span>
       <div class="dg-item-info"><b style="color:${safeColor(r && r.color)}">${escapeHtml(def ? def.name : w.id)} · ${escapeHtml(r ? r.label : '')}</b>
       <small>${escapeHtml(def ? def.desc : '')} · 孔位 ${escapeHtml(holes)} / ${escapeHtml(cfg.maxHoles)}</small></div></div>
     ${drillBtn}
     <div class="dg-item-list">${slotCells.length ? slotCells.join('') : '<p class="dg-muted">这把武器还没有孔：先打孔才能镶嵌宝石。</p>'}</div>
     ${lastTip}`,
    '<button class="dg-btn" type="button" data-dg-action="close">关闭</button>');
}

async function doDrill(uid) {
  if (modalBusy || !uid) return;
  modalBusy = true;
  const result = await act('drill', { uid });
  modalBusy = false;
  if (!result) return;
  renderSmithy({ message: `打孔成功 → ${result.holes} 个孔（${result.costCoins} 金币 + ${result.costMaterials} 材料）` });
  toast(`打孔成功：${result.holes} 个孔`);
}

async function doSocket(uid, slot, gemUid) {
  if (modalBusy || !uid || gemUid === undefined) return;
  modalBusy = true;
  const result = await act('socket', { uid, slot: Number(slot), gemUid });
  modalBusy = false;
  if (!result) return;
  renderSmithy({ message: '镶嵌成功（免费），宝石效果已生效' });
  toast('镶嵌成功');
}

async function doUnsocket(uid, slot) {
  if (modalBusy || !uid) return;
  modalBusy = true;
  const result = await act('unsocket', { uid, slot: Number(slot) });
  modalBusy = false;
  if (!result) return;
  renderSmithy({ message: '宝石已取下（免费），回到宝石库' });
  toast('宝石已取下');
}

/* ───────── v2.4.0：成就殿堂（战斗 / 击杀 / 收藏奇物） ───────── */

function achievementProgress(goal) {
  if (!goal || typeof goal !== 'object') return 0;
  const s = save || {};
  const stats = s.stats || {};
  switch (goal.type) {
    case 'runs': return stats.runs || 0;
    case 'rooms': return stats.rooms || 0;
    case 'clears': return Object.values(s.cleared || {}).reduce((sum, n) => sum + n, 0);
    case 'clearMap': return (s.cleared || {})[goal.map] || 0;
    case 'killsRun': return lastResult ? lastResult.kills : 0;
    case 'kills': return stats.kills || 0;
    case 'bossKills': return stats.bossKills || 0;
    case 'relics': return (s.relics || []).length;
    case 'gemsSocketed': return stats.gemsSocketed || 0;
    case 'drills': return stats.drills || 0;
    case 'skills': return (s.skills || []).length;
    default: return 0;
  }
}

function openShrine() {
  const groups = [
    ['combat', '⚔ 战斗成就'],
    ['kill', '💀 击杀成就'],
    ['relic', '✦ 收藏奇物成就']
  ];
  const sections = groups.map(([cat, title]) => {
    const rows = achievementList().filter((a) => a.cat === cat).map((a) => {
      const done = Boolean((save && save.achievements) && save.achievements[a.id]);
      const value = achievementProgress(a.goal);
      const target = (a.goal && a.goal.n) || 1;
      const reward = a.reward || {};
      return `<div class="dg-item ${done ? 'dg-ach-done' : ''}"><span class="dg-item-glyph">${done ? '🏆' : '🔒'}</span>
        <div class="dg-item-info"><b>${escapeHtml(a.name)}${done ? ' · 已达成' : ''}</b>
        <small>${escapeHtml(a.desc)} · 进度 ${escapeHtml(Math.min(value, target))} / ${escapeHtml(target)} · 奖励 ${escapeHtml(reward.coins || 0)} 金币 + ${escapeHtml(reward.materials || 0)} 材料</small></div>
        ${done ? '<span class="dg-tag dg-tag-good">完成</span>' : ''}
      </div>`;
    }).join('');
    return `<h4>${escapeHtml(title)}</h4><div class="dg-item-list">${rows}</div>`;
  }).join('');
  const bonus = permanentBonus();
  const bonusText = [
    bonus.dmgPct ? `伤害 +${bonus.dmgPct}%` : '',
    bonus.atkPct ? `攻击 +${bonus.atkPct}%` : '',
    bonus.hpPct || bonus.hpFlat ? `生命 +${bonus.hpPct}%${bonus.hpFlat ? ` +${bonus.hpFlat}` : ''}` : '',
    bonus.drPct ? `减伤 +${bonus.drPct}%` : '',
    bonus.speedPct ? `移速 +${bonus.speedPct}%` : '',
    bonus.ratePct ? `攻速 +${bonus.ratePct}%` : '',
    bonus.expPct ? `经验 +${bonus.expPct}%` : '',
    bonus.coinPct ? `金币 +${bonus.coinPct}%` : '',
    bonus.lifestealFlat ? `击杀回血 ${bonus.lifestealFlat}` : ''
  ].filter(Boolean).join(' · ') || '暂无永久加成：去副本里找奇物吧';
  const owned = (save && save.relics) || [];
  const relicRows = listOf('relics').map((relic) => {
    const has = owned.includes(relic.id);
    return `<div class="dg-item ${has ? 'dg-ach-done' : ''}"><span class="dg-item-glyph" style="color:${has ? '#b18cff' : '#5a6390'}">${escapeHtml(relic.glyph)}</span>
      <div class="dg-item-info"><b style="color:${has ? '#b18cff' : ''}">${escapeHtml(relic.name)}${has ? ' · 已收藏' : ' · 未获得'}</b>
      <small>${escapeHtml(relic.desc)}</small></div></div>`;
  }).join('');
  const skills = (save && save.skills) || [];
  const equippedId = save && save.equippedSkills ? save.equippedSkills[save.classId] : '';
  const skillRows = skills.length
    ? skills.map((sid) => {
      const book = bookDef(sid);
      if (!book) return '';
      const mine = book.classId === (save && save.classId);
      const equippedNow = sid === equippedId;
      return `<div class="dg-item"><span class="dg-item-glyph">${escapeHtml(book.glyph)}</span>
        <div class="dg-item-info"><b>${escapeHtml(book.name)}（${escapeHtml(book.classId)}${equippedNow ? ' · 装备中' : ''}）</b>
        <small>${escapeHtml(book.desc)} 冷却 ${(book.cd / 1000).toFixed(0)} 秒</small></div>
        ${mine && !equippedNow ? `<button class="dg-btn dg-btn-small" type="button" data-dg-action="equipSkill" data-dg-skill="${escapeHtml(sid)}">装备（按Q释放）</button>` : ''}
      </div>`;
    }).join('')
    : '<p class="dg-muted">还没有技能书：去副本宝箱里找吧。每个职业只能装备一个技能。</p>';
  showModal('🏛 成就殿堂',
    `<div class="dg-hall-profile"><b>当前永久加成：</b>${escapeHtml(bonusText)}</div>
     ${sections}
     <h4>✦ 奇物图鉴（收藏即永久生效）</h4><div class="dg-item-list">${relicRows}</div>
     <h4>📖 技能书（每职业装备一个，按 Q 释放）</h4><div class="dg-item-list">${skillRows}</div>`,
    '<button class="dg-btn" type="button" data-dg-action="close">关闭</button>');
}

async function doEquipGear(uid) {
  if (modalBusy || !uid) return;
  modalBusy = true;
  const result = await act('equipGear', { uid });
  modalBusy = false;
  if (!result) return;
  openChest();
  toast('已穿戴装备');
}

async function doEquipSkill(skillId) {
  if (modalBusy || !skillId) return;
  modalBusy = true;
  const result = await act('equipSkill', { classId: save && save.classId, skillId });
  modalBusy = false;
  if (!result) return;
  openShrine();
  toast('技能已装备，战斗中按 Q 释放');
}

async function doEquip(uid) {
  if (modalBusy || !uid) return;
  modalBusy = true;
  const result = await act('equip', { uid });
  modalBusy = false;
  if (!result) return;
  openChest();
  toast('已更换武器');
}

/* ───────── v2.4.1：大厅丢弃（主进程按 uid 权威落盘） ───────── */
const DISCARD_KINDS = Object.freeze(['weapon', 'gear', 'gem', 'item']);
const DISCARD_LABELS = Object.freeze({ weapon: '武器', gear: '装备', gem: '宝石', item: '随身道具' });

/**
 * 大厅丢弃二次确认：只传主进程下发的 kind + uid，渲染层不自行构造 uid。
 * @param {string} kind 类别 weapon|gear|gem|item
 * @param {string} uid 实例 uid
 */
function requestLobbyDiscard(kind, uid) {
  if (!DISCARD_KINDS.includes(kind) || typeof uid !== 'string' || !uid) return;
  const label = DISCARD_LABELS[kind] || kind;
  showModal('确认丢弃',
    `<p>确定丢掉这件${escapeHtml(label)}吗？<b class="dg-danger-text">丢弃后不可找回</b>，由主进程校验后从存档永久删除。</p>`,
    `<button class="dg-btn" type="button" data-dg-action="close">取消</button>
     <button class="dg-btn dg-btn-danger" type="button" data-dg-action="discard-confirm" data-dg-kind="${escapeHtml(kind)}" data-dg-uid="${escapeHtml(uid)}">确认丢弃</button>`);
}

/**
 * 真正执行大厅丢弃：成功则刷新战利品箱弹层并提示。
 * @param {string} kind 类别
 * @param {string} uid 实例 uid
 */
async function doLobbyDiscard(kind, uid) {
  if (modalBusy || !DISCARD_KINDS.includes(kind) || typeof uid !== 'string' || !uid) return;
  modalBusy = true;
  const result = await act('discard', { kind, uid });
  modalBusy = false;
  if (!result) return;
  openChest();
  toast(`已丢弃${DISCARD_LABELS[kind] || '物品'}`);
}

function openPortal() {
  const maps = listOf('maps');
  showModal('🌀 副本传送点',
    `<p>确定要进入副本吗？</p>
     <p class="dg-muted">共 ${escapeHtml(maps.length)} 张地图，按桌宠养成等级解锁；每间房清空后开门，最后一间是 Boss 房。中途撤退也会按击杀数结算。</p>`,
    `<button class="dg-btn" type="button" data-dg-action="close">再等等</button>
     <button class="dg-btn dg-btn-primary" type="button" data-dg-action="portal">进入地图选择</button>`);
}

function openFacility(id) {
  if (!id || modalOpen()) return;
  if (id === 'lab') openLab(null);
  else if (id === 'wheel') openWheel(null);
  else if (id === 'chest') openChest();
  else if (id === 'portal') openPortal();
  else if (id === 'smithy') { smithyUid = ''; renderSmithy(null); }
  else if (id === 'shrine') openShrine();
}

async function doDaily() {
  if (modalBusy) return;
  modalBusy = true;
  const result = await act('daily');
  modalBusy = false;
  if (!result) return;
  const body = result.already
    ? '<p>今日已领取，明天再来吧～</p>'
    : `<p>获得 <b>${escapeHtml(result.coins)}</b> 金币 + <b>${escapeHtml(result.materials)}</b> 材料</p>
       <p class="dg-muted">每日签到走桌宠陪伴系统的统一入口，连续签到记录与手机角色页同源。</p>`;
  showModal('📅 每日签到', body, '<button class="dg-btn dg-btn-primary" type="button" data-dg-action="close">好的</button>');
  renderHeader();
}

function requestRetreat() {
  showModal('撤退结算',
    '<p>撤退会按当前击杀数结算经验与金币，但不会判定通关，也不会产生通关材料与掉落。</p>',
    `<button class="dg-btn" type="button" data-dg-action="close">继续战斗</button>
     <button class="dg-btn dg-btn-primary" type="button" data-dg-action="retreat">确定撤退</button>`);
}

async function handleModalAction(action, btn) {
  switch (action) {
    case 'close': closeModal(); break;
    case 'upgrade': await doUpgrade(btn.dataset.dgKind); break;
    case 'spin': await doSpin(); break;
    case 'equip': await doEquip(btn.dataset.dgUid); break;
    case 'portal': closeModal(); setScreen('map'); break;
    case 'retreat': closeModal(); if (battle) await finishBattle(battle, false); break;
    case 'loot-take': takeChestLoot(); break;
    // ── v3.6.2：宝箱逐件处理（满包可开箱、可替换、绝不静默丢弃）──
    case 'chest-take': takeChestOne(Number(btn.dataset.dgSlot)); break;
    case 'chest-take-all': takeChestLoot(); break;
    case 'chest-drop-one': dropChestOne(Number(btn.dataset.dgSlot)); break;
    case 'chest-replace': openChestSwapPicker(Number(btn.dataset.dgSlot)); break;
    case 'chest-swap': swapChestWithBag(Number(btn.dataset.dgSlot), Number(btn.dataset.dgChest)); break;
    case 'chest-back': if (battle && battle.chest) renderChestModal(battle); break;
    case 'chest-leave': leaveChest(); break;
    case 'chest-later': snoozeChest(); break;
    case 'useItem': useCowItem(Number(btn.dataset.dgSlot)); break;
    case 'smithy-select': smithyUid = btn.dataset.dgUid; renderSmithy(null); break;
    case 'drill': await doDrill(btn.dataset.dgUid); break;
    case 'socket': await doSocket(btn.dataset.dgUid, btn.dataset.dgSlot, btn.dataset.dgGem); break;
    case 'unsocket': await doUnsocket(btn.dataset.dgUid, btn.dataset.dgSlot); break;
    case 'equipGear': await doEquipGear(btn.dataset.dgUid); break;
    case 'equipSkill': await doEquipSkill(btn.dataset.dgSkill); break;
    // ── v2.4.1：战斗内背包换装 / 丢弃（全部按 slot 校验，非法 slot 不崩）──
    case 'bag-equip-weapon': bagEquipWeapon(Number(btn.dataset.dgSlot)); break;
    case 'bag-equip-gear': bagEquipGear(Number(btn.dataset.dgSlot)); break;
    case 'bag-unequip': bagUnequip(btn.dataset.dgKind, btn.dataset.dgSlotName); break;
    case 'bag-drop': requestDropRunItem(Number(btn.dataset.dgSlot)); break;
    case 'bag-drop-confirm': dropRunItem(Number(btn.dataset.dgSlot)); break;
    // ── 大厅战利品箱丢弃（主进程校验 uid 后落盘）──
    case 'drop-lobby': requestLobbyDiscard(btn.dataset.dgKind, btn.dataset.dgUid); break;
    case 'discard-confirm': await doLobbyDiscard(btn.dataset.dgKind, btn.dataset.dgUid); break;
    default: break;
  }
}

/* ───────── 职业选择 ───────── */
function renderClassGrid() {
  const classes = listOf('classes');
  const chosen = save && save.classId;
  const grid = $('#dg-class-grid');
  if (!grid) return;
  grid.innerHTML = classes.map((c) => {
    const names = (Array.isArray(c.weapons) ? c.weapons : []).map((id) => {
      const w = weaponDef(id);
      return w ? w.name : id;
    });
    return `<article class="dg-class-card ${c.id === chosen ? 'dg-selected' : ''}" style="--dg-card-color:${safeColor(c.color)}">
      <div class="dg-class-glyph">${escapeHtml(c.glyph)}</div>
      <h3>${escapeHtml(c.name)} ${c.id === chosen ? '<span class="dg-tag dg-tag-good">当前职业</span>' : ''}</h3>
      <div class="dg-class-stats">HP ${escapeHtml(c.baseHp)} · 攻击 ${escapeHtml(c.baseAtk)} · 移速 ${escapeHtml(c.moveSpeed)}</div>
      <p class="dg-passive">被动：${escapeHtml(c.passive)}</p>
      <p class="dg-muted">适配武器：${escapeHtml(names.join(' / '))}</p>
      <p class="dg-class-desc">${escapeHtml(c.desc)}</p>
      <button class="dg-btn dg-btn-primary" type="button" data-dg-class="${escapeHtml(c.id)}">选择 ${escapeHtml(c.name)}</button>
    </article>`;
  }).join('');
}

async function pickClass(classId) {
  const result = await act('selectClass', { classId });
  if (!result) return;
  const cls = classDef(classId);
  toast(`已选择${cls ? cls.name : ''}，赠送一把适配白板武器`);
  enterHall();
}

/* ───────── 地图选择 ───────── */
function renderMapGrid() {
  const maps = listOf('maps');
  const s = save || {};
  const unlock = (stateSnapshot && stateSnapshot.unlockLevel) || 1;
  const grid = $('#dg-map-grid');
  if (!grid) return;
  grid.innerHTML = maps.map((m) => {
    const locked = m.unlocked === false || Number(unlock) < Number(m.level);
    const boss = bossDef(m.id) || m.boss || {};
    const skills = Array.isArray(boss.skills) ? boss.skills : [];
    const cleared = Number((s.cleared || {})[m.id] || 0);
    return `<article class="dg-map-card ${locked ? 'dg-locked' : ''}" style="--dg-card-color:${safeColor(m.color)}">
      <div class="dg-map-glyph">${escapeHtml(m.glyph)}</div>
      <h3>${escapeHtml(m.name)}</h3>
      <p>${escapeHtml(m.desc)}</p>
      <div class="dg-map-meta">
        <span class="dg-chip">解锁 Lv.${escapeHtml(m.level)}</span>
        <span class="dg-chip">${escapeHtml(m.rooms)} 房</span>
        <span class="dg-chip">数值 ×${escapeHtml(m.scale)}</span>
        <span class="dg-chip">奖励 ×${escapeHtml(m.reward)}</span>
      </div>
      <div class="dg-map-boss">👑 ${escapeHtml(boss.name || '—')} · ${escapeHtml(boss.title || '')}</div>
      <div class="dg-map-skills">${skills.map((k) => `<span class="dg-tag">${escapeHtml(k.name)}（${escapeHtml(k.type)}）</span>`).join('')}
        ${cleared ? `<span class="dg-tag dg-tag-good">已通关 ${escapeHtml(cleared)} 次</span>` : ''}</div>
      <button class="dg-btn ${locked ? '' : 'dg-btn-primary'}" type="button" data-dg-map="${escapeHtml(m.id)}" ${locked ? 'disabled' : ''}>
        ${locked ? `需要等级 ${escapeHtml(m.level)}` : '进入副本'}</button>
    </article>`;
  }).join('');
}

async function chooseMap(mapId) {
  const m = mapDef(mapId);
  if (!m) return;
  const payload = { mapId };
  if (stateSnapshot && stateSnapshot.unlockLevel != null) payload.level = stateSnapshot.unlockLevel;
  const result = await act('enterMap', payload);
  if (!result) return;
  closeModal();
  startBattle(mapId);
}

/* ───────── 房间制战斗 ───────── */
function isBlocking() {
  return mouse.right || keys.has('ShiftLeft') || keys.has('ShiftRight') || keys.has('Shift');
}
function nearestEnemy(b) {
  let best = null;
  let bestD = Infinity;
  for (const e of b.enemies) {
    if (e.dead) continue;
    const d = dist(b.player.x, b.player.y, e.x, e.y);
    if (d < bestD) { best = e; bestD = d; }
  }
  return best;
}
function moveEnemy(e, angle, amount) {
  e.x = clamp(e.x + Math.cos(angle) * amount, 24, VIEW.battleW - 24);
  e.y = clamp(e.y + Math.sin(angle) * amount, 24, VIEW.battleH - 24);
}
function makeEnemy(def, isBoss, x, y, scale) {
  const hp = Math.max(1, Math.round((Number(def.hp) || 20) * (isBoss ? 1 : scale)));
  return {
    id: def.id || '', name: def.name || '', glyph: def.glyph || '●', color: safeColor(def.color),
    radius: Number(def.radius) || 14, x, y, hp, maxHp: hp,
    atk: (Number(def.atk) || 4) * (isBoss ? 1 : scale), speed: Number(def.speed) || 1,
    ai: def.ai || 'chase', isBoss, flash: 0, dead: false,
    fireCd: 600 + Math.random() * 800, dashCd: 0, dashTime: 0, dashAngle: 0,
    chargeState: '', chargeCd: 0, chargeTime: 0, chargeAngle: 0
  };
}
function banner(b, text) { b.banner = text; b.bannerT = 1600; }

function spawnRoom(b) {
  const isBossRoom = b.room >= Number(b.map.rooms);
  b.enemies = []; b.bullets = []; b.hazards = []; b.effects = [];
  b.allies = (b.allies || []).filter((a) => a && a.cow && !a.dead);
  b.doorOpen = false; b.boss = null; b.bossHp = 0; b.bossMaxHp = 0;
  b.bossPhase2 = false; b.bossEnraged = false; b.skillIndex = 0; b.skillCd = TUNING.bossSkillMs;
  b.chest = null; b.trap = null;
  b.timers = (b.timers || []).filter((t) => t && (t.type === 'hot' || t.type === 'whirlwind'));
  if (isBossRoom) {
    const def = bossDef(b.mapId) || b.map.boss;
    if (def) {
      const e = makeEnemy(def, true, VIEW.battleW * 0.74, VIEW.battleH * 0.5, 1);
      b.enemies.push(e);
      b.boss = e; b.bossHp = e.hp; b.bossMaxHp = e.maxHp;
    }
  } else {
    const mobs = Array.isArray(b.map.mobs) ? b.map.mobs : [];
    const scale = Number(b.map.scale) || 1;
    const count = Math.min(TUNING.maxMobs, mobs.length + Math.ceil(b.room / 2));
    for (let i = 0; i < count; i += 1) {
      const def = monsterDef(mobs[i % Math.max(1, mobs.length)]);
      if (!def) continue;
      const x = VIEW.battleW * (0.5 + 0.42 * Math.random());
      const y = VIEW.battleH * (0.14 + 0.72 * Math.random());
      b.enemies.push(makeEnemy(def, false, x, y, scale));
    }
  }
  const cls = currentClass();
  if (cls && cls.id === 'summoner') {
    const n = passiveInfo(cls).count;
    for (let i = 0; i < n; i += 1) {
      b.allies.push({ x: b.player.x + 30 + i * 18, y: b.player.y + 30, r: 10, fireCd: 0 });
    }
  }
  const def = bossDef(b.mapId) || b.map.boss || {};
  banner(b, isBossRoom ? `BOSS 房 · ${def.name || ''}` : `第 ${b.room} / ${b.map.rooms} 房`);
}

function startBattle(mapId) {
  const m = mapDef(mapId);
  if (!m) return;
  const cls = currentClass();
  const attrs = (profile && profile.attrs) || {};
  const hpMul = 1 + (Number(attrs.agility) || 0) * 0.04 + (Number(attrs.power) || 0) * 0.02;
  const bonus = permanentBonus();
  const baseHp = (Number(cls && cls.baseHp) || 100) * hpMul;
  const maxHp = Math.max(1, Math.round(baseHp * (1 + bonus.hpPct / 100) + bonus.hpFlat));
  battle = {
    mapId, map: m, room: 1, kills: 0, hp: maxHp, maxHp,
    player: { x: VIEW.battleW * 0.18, y: VIEW.battleH * 0.5, r: TUNING.playerRadius, attackCd: 0, invuln: 0, aim: 0 },
    enemies: [], bullets: [], hazards: [], effects: [], allies: [],
    doorOpen: false, boss: null, bossHp: 0, bossMaxHp: 0, bossPhase2: false, bossEnraged: false,
    skillCd: TUNING.bossSkillMs, skillIndex: 0, banner: '', bannerT: 0,
    time: 0, finished: false, cleared: false,
    // v2.4.0：宝箱 / 随身物品栏 / 技能 / 永久加成
    loot: ((save && Array.isArray(save.pouch)) ? save.pouch : []).map((it) => ({
      kind: 'item', id: it.id, uid: it.uid, fromPouch: true, used: false
    })),
    chest: null, chestsOpened: 0, bossKilled: false,
    skillCdLeft: 0,
    bonus,
    // v2.4.1/v2.4.2：战斗内临时换装（只指向 b.loot 的下标，绝不改 save；结算时由主进程权威落盘）。
    // 装备按四个槽位独立记录，避免穿新装备顶掉其它槽位；bagGear 仅作旧字段兼容，不再参与读写。
    bagWeapon: null,
    bagGearSlots: { armor: null, amulet: null, boots: null, ring: null },
    bagGear: null,
    baseHp,
    buffs: { dmgMul: 1, speedMul: 1, rateMul: 1, rangeMul: 1, until: 0 },
    slow: 0, slowFactor: 1,
    stealth: 0,
    poison: 0, poisonMult: 0,
    trap: null,
    timers: []
  };
  lastMapId = mapId;
  spawnRoom(battle);
  setScreen('battle');
}

function hitEnemy(b, e, dmg) {
  if (e.dead) return;
  e.hp -= dmg;
  e.flash = 140;
  b.effects.push({ type: 'text', text: `-${Math.round(dmg)}`, x: e.x, y: e.y - e.radius - 8, life: 650, max: 650, color: PALETTE.core });
  // 毒刃：命中附加持续伤害
  if (b.poison > 0 && b.poisonMult > 0 && !e.poisoned) {
    e.poisonMs = b.poison;
    e.poisonDps = dmg * b.poisonMult;
    e.poisoned = true;
  }
  if (e.hp > 0) return;
  e.dead = true;
  b.kills += 1;
  const cls = currentClass();
  if (cls && cls.id === 'vampire') {
    b.hp = Math.min(b.maxHp, b.hp + passiveInfo(cls).heal);
  }
  // 奇物血玉髓：击杀回复生命
  if (b.bonus && b.bonus.lifestealFlat > 0) {
    b.hp = Math.min(b.maxHp, b.hp + b.bonus.lifestealFlat);
  }
  if (e.isBoss) {
    b.boss = null; b.bossHp = 0; b.bossKilled = true;
    banner(b, 'Boss 已击破！');
  }
}

/** 武器单发基础伤害（含稀有度 / 适配 / 研究所 / 永久加成 / 技能 buff）。 */
function weaponDamage(b) {
  const active = activeWeapon(b);
  const w = active.def;
  const rarity = active.rarity;
  const cls = currentClass();
  const pi = passiveInfo(cls);
  let dmg = Number(w && w.damage || 0)
    * (Number(rarity && rarity.mult) || 1)
    * (isMatch(w && w.id) ? (Number(catalog && catalog.matchBonus) || 1) : 1)
    * (1 + 0.08 * (Number(save && save.upgrades && save.upgrades.weapon) || 0));
  const bonus = (b && b.bonus) || permanentBonus();
  dmg *= 1 + (bonus.dmgPct + bonus.atkPct) / 100;
  if (b && b.buffs && b.time < b.buffs.until) dmg *= Number(b.buffs.dmgMul) || 1;
  if (cls && cls.id === 'berserker' && b && b.hp <= b.maxHp * pi.threshold) dmg *= 1 + pi.pct;
  if (cls && cls.id === 'hunter' && w && w.kind !== 'melee') dmg *= 1 + pi.pct;
  return dmg;
}

function attack(b, aim) {
  const active = activeWeapon(b);
  const w = active.def;
  const p = b.player;
  if (!w || p.attackCd > 0) return;
  const cls = currentClass();
  const pi = passiveInfo(cls);
  const bonus = b.bonus || permanentBonus();
  const rateMul = (b.buffs && b.time < b.buffs.until ? (Number(b.buffs.rateMul) || 1) : 1)
    * (1 - Math.min(60, bonus.ratePct) / 100);
  p.attackCd = Math.max(60, (Number(w.rate) || 300) * Math.max(0.2, rateMul));
  const dmg = weaponDamage(b);
  if (cls && cls.id === 'assassin' && Math.random() < pi.pct) dmg *= 1 + pi.pct;
  if (w.kind === 'melee') {
    const range = (Number(w.range) || 60) * (b.buffs && b.time < b.buffs.until ? (Number(b.buffs.rangeMul) || 1) : 1);
    b.effects.push({ type: 'arc', x: p.x, y: p.y, angle: aim, range, life: 200, max: 200, color: safeColor(active.rarity && active.rarity.color) });
    for (const e of b.enemies) {
      if (e.dead || dist(p.x, p.y, e.x, e.y) > range + e.radius) continue;
      const ang = Math.atan2(e.y - p.y, e.x - p.x);
      if (Math.abs(angleDiff(ang, aim)) <= TUNING.meleeArc / 2) hitEnemy(b, e, dmg);
    }
  } else {
    let pellets = Math.max(1, Math.round(Number(w.pellets) || 1));
    if (cls && cls.id === 'gunner') pellets = Math.ceil(pellets * (1 + pi.pct));
    let speed = Number(w.speed) || 8;
    if (cls && cls.id === 'mage') speed *= 1 + pi.pct;
    const range = Number(w.range) || 400;
    for (let i = 0; i < pellets; i += 1) {
      const a = aim + (i - (pellets - 1) / 2) * TUNING.pelletSpread;
      b.bullets.push({ x: p.x, y: p.y, angle: a, speed, range, traveled: 0, dmg,
        radius: w.kind === 'magic' ? 7 : 5, color: safeColor(active.rarity && active.rarity.color), dead: false });
    }
  }
}

/** 复活图腾：阵亡时原地复活一次并消失。@returns {boolean} 是否成功复活 */
function tryRevive(b) {
  const totem = (b.loot || []).find((entry) => entry && entry.kind === 'item' && entry.id === 'revive_totem' && !entry.used);
  if (!totem) return false;
  totem.used = true;
  if (totem.fromPouch && totem.uid) void act('useItem', { uid: totem.uid });
  b.hp = Math.max(1, Math.round(b.maxHp * TUNING.reviveHpPct / 100));
  b.player.invuln = 1500;
  banner(b, '🗿 复活图腾发动！原地复活！');
  return true;
}

function damagePlayer(b, raw) {
  const p = b.player;
  if (b.finished || p.invuln > 0) return;
  const cls = currentClass();
  const pi = passiveInfo(cls);
  const armorLv = Number(save && save.upgrades && save.upgrades.armor) || 0;
  const maxUp = Math.max(1, Number(catalog && catalog.maxUpgrade) || 1);
  let mul = 1 - TUNING.armorMaxCut * (armorLv / maxUp);
  mul *= 1 - Math.min(70, ((b.bonus && b.bonus.drPct) || 0)) / 100;
  let blocked = false;
  if (isBlocking()) {
    blocked = true;
    let cut = TUNING.blockBase;
    if (cls && cls.id === 'warrior') cut += pi.pct;
    mul *= Math.max(0.05, 1 - cut);
  }
  const dmg = Math.max(1, Math.round((Number(raw) || 1) * mul));
  b.hp = Math.max(0, b.hp - dmg);
  p.invuln = TUNING.invulnMs;
  b.effects.push({ type: 'text', text: blocked ? `格挡 -${dmg}` : `-${dmg}`,
    x: p.x, y: p.y - p.r - 10, life: 700, max: 700, color: blocked ? PALETTE.primary : PALETTE.danger });
  if (b.hp <= 0 && tryRevive(b)) return;
  if (b.hp <= 0) void finishBattle(b, false);
}

function fireHazardBullet(b, e, angle, speed) {
  b.hazards.push({ type: 'bullet', x: e.x, y: e.y, angle, speed, radius: 7,
    dmg: e.atk, life: 3600, color: e.color, dead: false });
}

function useBossSkill(b, e, skill) {
  const type = String((skill && skill.type) || '');
  const name = String((skill && skill.name) || '技能');
  const angle = Math.atan2(b.player.y - e.y, b.player.x - e.x);
  const dmg = Number(e.atk) || 10;
  const color = safeColor(e.color);
  if (type === 'fan') {
    b.hazards.push({ type: 'fan', x: e.x, y: e.y, angle, radius: 300, spread: 1.05,
      warn: 620, life: 1250, hit: false, dmg: dmg * 1.3, color, name, dead: false });
  } else if (type === 'zone') {
    for (let i = 0; i < 3; i += 1) {
      b.hazards.push({ type: 'zone',
        x: clamp(b.player.x + (i - 1) * 96, 40, VIEW.battleW - 40),
        y: clamp(b.player.y + (i % 2 ? -60 : 60), 40, VIEW.battleH - 40),
        radius: 58, warn: 760, life: 1750, hitCd: 0, dmg: dmg * 1.1, color, name, dead: false });
    }
  } else if (type === 'volley') {
    for (let i = 0; i < 5; i += 1) fireHazardBullet(b, e, angle + (i - 2) * 0.16, 5.2);
  } else if (type === 'summon') {
    const mobs = Array.isArray(b.map.mobs) ? b.map.mobs : [];
    for (let i = 0; i < 2; i += 1) {
      const def = monsterDef(mobs[i % Math.max(1, mobs.length)]);
      if (!def) continue;
      b.enemies.push(makeEnemy(def, false, e.x - 60 - i * 40,
        clamp(e.y + (i ? 70 : -70), 40, VIEW.battleH - 40), Number(b.map.scale) || 1));
    }
  } else if (type === 'charge') {
    e.chargeState = 'dash'; e.chargeTime = 620; e.chargeAngle = angle;
    banner(b, name);
  } else if (type === 'beam') {
    b.hazards.push({ type: 'beam', x: e.x, y: e.y, angle: 0, rot: 0.0018, length: 900,
      life: 2400, hitCd: 0, dmg, color, name, dead: false });
  } else if (type === 'enrage') {
    b.bossEnraged = true; b.bossPhase2 = true;
    b.skillCd = Math.min(b.skillCd, 600);
    banner(b, `${name} · 攻速翻倍！`);
  } else {
    b.hazards.push({ type: 'fan', x: e.x, y: e.y, angle, radius: 260, spread: 0.9,
      warn: 620, life: 1200, hit: false, dmg, color, name, dead: false });
  }
  if (type !== 'charge' && type !== 'enrage') banner(b, name);
}

function bossUpdate(b, e, dt, step, d, angle, slowMul = 1) {
  const def = bossDef(b.mapId) || b.map.boss || {};
  if (!b.bossPhase2 && e.hp <= e.maxHp * 0.5) {
    b.bossPhase2 = true;
    banner(b, '二阶段 · 攻速与技能频率提升！');
  }
  if (e.chargeState === 'dash') {
    e.chargeTime -= dt;
    if (e.chargeTime <= 0) e.chargeState = '';
    else moveEnemy(e, e.chargeAngle, e.speed * step * 3.2 * slowMul);
  } else if (d > 170) moveEnemy(e, angle, e.speed * step * 0.6 * slowMul);
  b.skillCd -= dt * (b.bossPhase2 ? 1.6 : 1) * (b.bossEnraged ? 1.4 : 1);
  if (b.skillCd <= 0) {
    const skills = Array.isArray(def.skills) ? def.skills : [];
    if (skills.length) {
      useBossSkill(b, e, skills[b.skillIndex % skills.length]);
      b.skillIndex += 1;
    }
    b.skillCd = TUNING.bossSkillMs * (b.bossPhase2 ? 0.62 : 1) * (b.bossEnraged ? 0.6 : 1);
  }
  if (dist(e.x, e.y, b.player.x, b.player.y) < e.radius + b.player.r + 2) {
    damagePlayer(b, e.atk * (e.chargeState === 'dash' ? 1.4 : 1));
  }
}

function updateEnemies(b, dt, step) {
  const slowMul = b.slow > 0 ? (Number(b.slowFactor) || 1) : 1;
  for (const e of b.enemies) {
    if (e.dead) continue;
    e.flash = Math.max(0, e.flash - dt);
    if (e.poisonMs > 0) {
      e.poisonMs -= dt;
      e.poisonTick = (e.poisonTick || 0) - dt;
      if (e.poisonTick <= 0 && e.poisonDps > 0) {
        e.poisonTick = 500;
        hitEnemy(b, e, Math.max(1, Math.round(e.poisonDps * 0.5)));
        if (e.dead) continue;
      }
    }
    if (e.stun > 0) { e.stun -= dt; continue; }
    const p = b.player;
    const d = dist(e.x, e.y, p.x, p.y);
    const angle = Math.atan2(p.y - e.y, p.x - e.x);
    if (b.stealth > 0) {
      // 影遁：敌人失去目标，缓慢游荡
      if (e.wanderAngle === undefined || Math.random() < 0.02) e.wanderAngle = Math.random() * Math.PI * 2;
      moveEnemy(e, e.wanderAngle, e.speed * step * 0.4 * slowMul);
      continue;
    }
    if (e.isBoss) bossUpdate(b, e, dt, step, d, angle, slowMul);
    else if (e.ai === 'ranged') {
      if (d > 240) moveEnemy(e, angle, e.speed * step * slowMul);
      else if (d < 150) moveEnemy(e, angle + Math.PI, e.speed * step * 0.8 * slowMul);
      e.fireCd -= dt;
      if (e.fireCd <= 0 && d < 700) { fireHazardBullet(b, e, angle, 4.4); e.fireCd = TUNING.enemyFireMs; }
    } else if (e.ai === 'dart') {
      e.dashCd -= dt;
      if (e.dashCd <= 0) { e.dashAngle = angle; e.dashTime = 260; e.dashCd = 1100; }
      if (e.dashTime > 0) { e.dashTime -= dt; moveEnemy(e, e.dashAngle, e.speed * step * 2.6 * slowMul); }
      else moveEnemy(e, angle, e.speed * step * 0.55 * slowMul);
    } else if (e.ai === 'charge') {
      if (e.chargeState === 'warn') {
        e.chargeTime -= dt;
        if (e.chargeTime <= 0) { e.chargeState = 'dash'; e.chargeTime = 430; e.chargeAngle = angle; }
      } else if (e.chargeState === 'dash') {
        e.chargeTime -= dt;
        moveEnemy(e, e.chargeAngle, e.speed * step * 3.2 * slowMul);
        if (e.chargeTime <= 0) { e.chargeState = ''; e.chargeCd = 1500; }
      } else {
        e.chargeCd -= dt;
        if (e.chargeCd <= 0) { e.chargeState = 'warn'; e.chargeTime = 520; }
        moveEnemy(e, angle, e.speed * step * 0.45 * slowMul);
      }
    } else moveEnemy(e, angle, e.speed * step * slowMul);
    if (!e.dead && dist(e.x, e.y, p.x, p.y) < e.radius + p.r + 2) {
      damagePlayer(b, e.atk * (e.chargeState === 'dash' ? 1.4 : 1));
    }
  }
}

function updateBullets(b, dt, step) {
  for (const bl of b.bullets) {
    const mx = Math.cos(bl.angle) * bl.speed * step;
    const my = Math.sin(bl.angle) * bl.speed * step;
    bl.x += mx; bl.y += my;
    bl.traveled += Math.hypot(mx, my);
    if (bl.traveled > bl.range || bl.x < -20 || bl.x > VIEW.battleW + 20 || bl.y < -20 || bl.y > VIEW.battleH + 20) {
      bl.dead = true;
      continue;
    }
    for (const e of b.enemies) {
      if (e.dead || dist(bl.x, bl.y, e.x, e.y) >= e.radius + bl.radius) continue;
      hitEnemy(b, e, bl.dmg);
      bl.dead = true;
      break;
    }
  }
  b.bullets = b.bullets.filter((bl) => !bl.dead);
}

function updateAllies(b, dt) {
  const stepFactor = dt / 16.67;
  const allyBuffMul = (b.alliesBuffUntil && b.time < b.alliesBuffUntil) ? (Number(b.alliesBuffMul) || 1) : 1;
  const w = equippedWeapon();
  const baseDmg = Math.max(1, Math.round((Number(w && w.damage) || 8) * 0.5));
  for (const a of b.allies) {
    if (a.dead) continue;
    const isCow = Boolean(a.cow);
    a.x += (b.player.x + (isCow ? -42 : 30) - a.x) * 0.06 * stepFactor;
    a.y += (b.player.y + 30 - a.y) * 0.06 * stepFactor;
    a.fireCd -= dt;
    if (a.fireCd > 0) continue;
    a.fireCd = isCow ? 800 : 900;
    const target = nearestEnemy(b);
    if (!target) continue;
    const angle = Math.atan2(target.y - a.y, target.x - a.x);
    const dmg = Math.max(1, isCow ? Math.round(a.dmg) : Math.round(baseDmg * allyBuffMul));
    b.bullets.push({ x: a.x, y: a.y, angle, speed: 8, range: 400, traveled: 0, dmg,
      radius: 5, color: isCow ? '#f0a35c' : '#5ad0c8', dead: false });
  }
  b.allies = b.allies.filter((a) => !a.dead);
}

function updateHazards(b, dt, step) {
  const p = b.player;
  for (const h of b.hazards) {
    h.life -= dt;
    if (h.type === 'bullet') {
      h.x += Math.cos(h.angle) * h.speed * step;
      h.y += Math.sin(h.angle) * h.speed * step;
      if (dist(h.x, h.y, p.x, p.y) < h.radius + p.r) { damagePlayer(b, h.dmg); h.dead = true; }
      if (h.x < 0 || h.x > VIEW.battleW || h.y < 0 || h.y > VIEW.battleH || h.life <= 0) h.dead = true;
    } else if (h.type === 'fan') {
      if (h.warn > 0) {
        h.warn -= dt;
        if (h.warn <= 0 && !h.hit) {
          h.hit = true;
          const d = dist(h.x, h.y, p.x, p.y);
          const a = Math.atan2(p.y - h.y, p.x - h.x);
          if (d < h.radius && Math.abs(angleDiff(a, h.angle)) < h.spread / 2) damagePlayer(b, h.dmg);
        }
      }
      if (h.life <= 0) h.dead = true;
    } else if (h.type === 'zone') {
      if (h.warn > 0) h.warn -= dt;
      else {
        h.hitCd -= dt;
        if (h.hitCd <= 0 && dist(h.x, h.y, p.x, p.y) < h.radius) { damagePlayer(b, h.dmg); h.hitCd = 500; }
      }
      if (h.life <= 0) h.dead = true;
    } else if (h.type === 'beam') {
      h.angle += h.rot * dt;
      h.hitCd -= dt;
      const vx = Math.cos(h.angle); const vy = Math.sin(h.angle);
      const rx = p.x - h.x; const ry = p.y - h.y;
      const proj = rx * vx + ry * vy;
      const perp = Math.abs(rx * vy - ry * vx);
      if (proj > 0 && proj < h.length && perp < 20 && h.hitCd <= 0) { damagePlayer(b, h.dmg); h.hitCd = 500; }
      if (h.life <= 0) h.dead = true;
    } else if (h.life <= 0) h.dead = true;
  }
  b.hazards = b.hazards.filter((h) => !h.dead);
}

/* ───────── v2.4.0：技能引擎（Q 释放，每职业一本装备中的技能书） ───────── */

/** 对半径内敌人造成范围伤害；lifestealPct 回复造成伤害的百分比。 */
function damageAoE(b, x, y, radius, dmg, lifestealPct = 0) {
  let dealt = 0;
  for (const e of b.enemies) {
    if (e.dead) continue;
    if (dist(x, y, e.x, e.y) <= radius + e.radius) {
      dealt += Math.min(e.hp, dmg);
      hitEnemy(b, e, dmg);
    }
  }
  if (lifestealPct > 0 && dealt > 0) {
    b.hp = Math.min(b.maxHp, b.hp + Math.round(dealt * lifestealPct / 100));
    b.effects.push({ type: 'text', text: `+${Math.round(dealt * lifestealPct / 100)}`, x: b.player.x, y: b.player.y - 26, life: 700, max: 700, color: PALETTE.good });
  }
}

function applySkillEffect(b, eff, aim) {
  const p = b.player;
  const bonus = b.bonus || permanentBonus();
  const base = weaponDamage(b);
  const now = b.time;
  const type = String((eff && eff.type) || '');
  switch (type) {
    case 'buff': {
      if (eff.costHpPct) b.hp = Math.max(1, b.hp - Math.round(b.maxHp * eff.costHpPct / 100));
      b.buffs = {
        dmgMul: Number(eff.dmgMul) || 1,
        speedMul: Number(eff.speedMul) || 1,
        rateMul: Number(eff.rateMul) || 1,
        rangeMul: Number(eff.rangeMul) || 1,
        until: now + (Number(eff.dur) || 3000)
      };
      break;
    }
    case 'tornado': {
      const radius = p.r * (Number(eff.radiusMult) || 3.5);
      b.timers.push({ type: 'tornado', x: p.x, y: p.y, angle: aim, speed: Number(eff.speed) || 6,
        range: Number(eff.range) || 420, traveled: 0, radius,
        dmg: base * (Number(eff.dmgMult) || 5), tick: 0 });
      break;
    }
    case 'stunAll': {
      for (const e of b.enemies) {
        if (e.dead) continue;
        e.stun = Math.max(e.stun || 0, Number(eff.dur) || 1000);
        b.effects.push({ type: 'text', text: '✦ 击晕', x: e.x, y: e.y - e.radius - 16, life: 800, max: 800, color: PALETTE.core });
      }
      break;
    }
    case 'aoe': {
      damageAoE(b, p.x, p.y, Number(eff.radius) || 180, base * (Number(eff.dmgMult) || 3), Number(eff.lifestealPct) || 0);
      b.effects.push({ type: 'ring', x: p.x, y: p.y, radius: Number(eff.radius) || 180, life: 420, max: 420, color: PALETTE.accentColor || '#b18cff' });
      break;
    }
    case 'aoeAtMouse': {
      const mx = clamp(mouse.x, 24, VIEW.battleW - 24);
      const my = clamp(mouse.y, 24, VIEW.battleH - 24);
      damageAoE(b, mx, my, Number(eff.radius) || 150, base * (Number(eff.dmgMult) || 3));
      b.effects.push({ type: 'ring', x: mx, y: my, radius: Number(eff.radius) || 150, life: 420, max: 420, color: '#ff9b5c' });
      break;
    }
    case 'slowAll': {
      b.slow = Number(eff.dur) || 4000;
      b.slowFactor = Number(eff.factor) || 0.4;
      break;
    }
    case 'blink': {
      const d = Number(eff.dist) || 200;
      p.x = clamp(p.x + Math.cos(aim) * d, 24, VIEW.battleW - 24);
      p.y = clamp(p.y + Math.sin(aim) * d, 24, VIEW.battleH - 24);
      p.invuln = Math.max(p.invuln, 260);
      break;
    }
    case 'heal': {
      const heal = Math.round(b.maxHp * (Number(eff.healPct) || 20) / 100);
      b.hp = Math.min(b.maxHp, b.hp + heal);
      if (eff.invuln) p.invuln = Math.max(p.invuln, Number(eff.invuln));
      if (eff.speedMul || eff.dur) b.buffs = { dmgMul: 1, speedMul: Number(eff.speedMul) || 1, rateMul: 1, rangeMul: 1, until: now + (Number(eff.dur) || 0) };
      b.effects.push({ type: 'text', text: `+${heal}`, x: p.x, y: p.y - 30, life: 800, max: 800, color: PALETTE.good });
      b.effects.push({ type: 'ring', x: p.x, y: p.y, radius: 90, life: 500, max: 500, color: PALETTE.good });
      break;
    }
    case 'smite': {
      let best = null;
      for (const e of b.enemies) { if (!e.dead && (!best || e.hp > best.hp)) best = e; }
      if (best) {
        hitEnemy(b, best, base * (Number(eff.dmgMult) || 6));
        b.effects.push({ type: 'ring', x: best.x, y: best.y, radius: 70, life: 400, max: 400, color: '#ffd76a' });
      } else toast('场上没有可惩击的敌人');
      break;
    }
    case 'hot': {
      b.timers.push({ type: 'hot', total: Math.round(b.maxHp * (Number(eff.healPct) || 25) / 100),
        dur: Number(eff.dur) || 5000, tick: 0, elapsed: 0 });
      break;
    }
    case 'whirlwind': {
      b.timers.push({ type: 'whirlwind', radius: p.r * (Number(eff.radiusMult) || 2.5),
        dmg: base * (Number(eff.dmgMult) || 2), until: now + (Number(eff.dur) || 3000), tick: 0 });
      break;
    }
    case 'dash': {
      const d = Number(eff.dist) || 240;
      const nx = clamp(p.x + Math.cos(aim) * d, 24, VIEW.battleW - 24);
      const ny = clamp(p.y + Math.sin(aim) * d, 24, VIEW.battleH - 24);
      const oldX = p.x; const oldY = p.y;
      p.x = nx; p.y = ny;
      p.invuln = Math.max(p.invuln, 300);
      // 对路径上的敌人造成伤害
      for (const e of b.enemies) {
        if (e.dead) continue;
        const t = ((e.x - oldX) * (nx - oldX) + (e.y - oldY) * (ny - oldY));
        const lenSq = Math.max(1, (nx - oldX) ** 2 + (ny - oldY) ** 2);
        const proj = clamp(t / lenSq, 0, 1);
        const cx = oldX + (nx - oldX) * proj;
        const cy = oldY + (ny - oldY) * proj;
        if (dist(cx, cy, e.x, e.y) < 40 + e.radius) hitEnemy(b, e, base * (Number(eff.dmgMult) || 2.5));
      }
      break;
    }
    case 'zoneHeal': {
      b.timers.push({ type: 'zoneHeal', x: p.x, y: p.y, radius: Number(eff.radius) || 130,
        total: Math.round(b.maxHp * (Number(eff.healPct) || 30) / 100), dur: Number(eff.dur) || 5000, elapsed: 0, tick: 0 });
      break;
    }
    case 'rain': {
      const mx = clamp(mouse.x, 24, VIEW.battleW - 24);
      const my = clamp(mouse.y, 24, VIEW.battleH - 24);
      b.timers.push({ type: 'rain', x: mx, y: my, radius: Number(eff.radius) || 160,
        dmg: base * (Number(eff.dmgMult) || 4), until: now + (Number(eff.dur) || 1500), tick: 0 });
      break;
    }
    case 'trap': {
      b.trap = { x: p.x, y: p.y, radius: 60, stun: Number(eff.stun) || 2000, armed: true };
      break;
    }
    case 'stealth': {
      b.stealth = Number(eff.dur) || 3000;
      break;
    }
    case 'blinkBehind': {
      let best = null;
      let bestD = Infinity;
      for (const e of b.enemies) {
        if (e.dead) continue;
        const d = dist(p.x, p.y, e.x, e.y);
        if (d < bestD) { best = e; bestD = d; }
      }
      if (best) {
        const behind = Math.atan2(best.y - p.y, best.x - p.x);
        p.x = clamp(best.x - Math.cos(behind) * (best.radius + p.r + 6), 24, VIEW.battleW - 24);
        p.y = clamp(best.y - Math.sin(behind) * (best.radius + p.r + 6), 24, VIEW.battleH - 24);
        hitEnemy(b, best, base * (Number(eff.dmgMult) || 4));
      } else toast('场上没有可背刺的敌人');
      break;
    }
    case 'poison': {
      b.poison = Number(eff.dur) || 5000;
      b.poisonMult = Number(eff.dpsMult) || 0.5;
      break;
    }
    case 'summon': {
      const n = Math.max(1, Math.round(Number(eff.count) || 1));
      for (let i = 0; i < n; i += 1) {
        b.allies.push({ x: p.x + 20 + i * 16, y: p.y + 26, r: 10, fireCd: 300 + i * 120 });
      }
      break;
    }
    case 'buffAllies': {
      b.alliesBuffUntil = now + (Number(eff.dur) || 6000);
      b.alliesBuffMul = Number(eff.dmgMul) || 2;
      break;
    }
    case 'alliesBarrage': {
      const n = Math.max(4, Math.round(Number(eff.count) || 8));
      const w = equippedWeapon();
      const dmg = Math.max(1, Math.round((Number(w && w.damage) || 8) * (b.alliesBuffUntil && now < b.alliesBuffUntil ? (b.alliesBuffMul || 1) : 1)));
      for (const a of b.allies) {
        if (a.dead) continue;
        for (let i = 0; i < n; i += 1) {
          b.bullets.push({ x: a.x, y: a.y, angle: (i / n) * Math.PI * 2, speed: 8, range: 420, traveled: 0, dmg, radius: 5, color: '#5ad0c8', dead: false });
        }
      }
      break;
    }
    case 'barrage': {
      const n = Math.max(8, Math.round(Number(eff.count) || 24));
      const dmg = base;
      for (let i = 0; i < n; i += 1) {
        b.bullets.push({ x: p.x, y: p.y, angle: (i / n) * Math.PI * 2, speed: 10, range: 480, traveled: 0, dmg, radius: 5, color: '#ffd76a', dead: false });
      }
      break;
    }
    default: toast('这本书的技能效果还在锻造中…');
  }
}

function castSkill(b) {
  if (!b || b.finished || modalOpen()) return;
  const book = equippedSkillBook();
  if (!book) { toast('尚未解锁技能：开启技能书后自动装备（成就殿堂可更换）'); return; }
  if (b.skillCdLeft > 0) { toast(`${book.name} 冷却中 · ${Math.ceil(b.skillCdLeft / 1000)} 秒`); return; }
  b.skillCdLeft = Number(book.cd) || 5000;
  applySkillEffect(b, book.effect, b.player.aim || 0);
  banner(b, `${book.glyph} ${book.name}！`);
}

/** 技能持续效果（龙卷风 / 箭雨 / 回复环 / 血池 / 旋风斩）每帧推进。 */
function updateSkillTimers(b, dt, step) {
  const p = b.player;
  b.slow = Math.max(0, b.slow - dt);
  b.stealth = Math.max(0, b.stealth - dt);
  b.poison = Math.max(0, b.poison - dt);
  b.skillCdLeft = Math.max(0, b.skillCdLeft - dt);
  if (b.trap && b.trap.armed) {
    for (const e of b.enemies) {
      if (e.dead || e.isBoss) continue;
      if (dist(e.x, e.y, b.trap.x, b.trap.y) < b.trap.radius + e.radius) {
        e.stun = Math.max(e.stun || 0, b.trap.stun);
        b.effects.push({ type: 'text', text: '⛓ 被困!', x: e.x, y: e.y - e.radius - 14, life: 700, max: 700, color: PALETTE.primary });
        b.trap.armed = false;
        break;
      }
    }
    if (!b.trap.armed) b.trap = null;
  }
  for (const t of b.timers || []) {
    t.tick -= dt;
    if (t.type === 'tornado') {
      const mx = Math.cos(t.angle) * t.speed * step;
      const my = Math.sin(t.angle) * t.speed * step;
      t.x += mx; t.y += my;
      t.traveled += Math.hypot(mx, my);
      if (t.tick <= 0) {
        t.tick = 260;
        damageAoE(b, t.x, t.y, t.radius, t.dmg * 0.34);
      }
      if (t.traveled > t.range || t.x < 0 || t.x > VIEW.battleW || t.y < 0 || t.y > VIEW.battleH) t.done = true;
    } else if (t.type === 'whirlwind') {
      t.until -= dt;
      if (t.tick <= 0) {
        t.tick = 300;
        damageAoE(b, p.x, p.y, t.radius, t.dmg * 0.4);
      }
      if (t.until <= 0) t.done = true;
    } else if (t.type === 'rain') {
      t.until -= dt;
      if (t.tick <= 0) {
        t.tick = 260;
        damageAoE(b, t.x, t.y, t.radius, t.dmg * 0.45);
      }
      if (t.until <= 0) t.done = true;
    } else if (t.type === 'hot') {
      t.elapsed += dt;
      t.tick -= 0;
      if (t.tick <= 0) {
        t.tick = 500;
        const heal = Math.max(1, Math.round(t.total * (500 / t.dur)));
        b.hp = Math.min(b.maxHp, b.hp + heal);
        b.effects.push({ type: 'text', text: `+${heal}`, x: p.x, y: p.y - 28, life: 600, max: 600, color: PALETTE.good });
      }
      if (t.elapsed >= t.dur) t.done = true;
    } else if (t.type === 'zoneHeal') {
      t.elapsed += dt;
      if (t.tick <= 0) {
        t.tick = 500;
        if (dist(p.x, p.y, t.x, t.y) < t.radius) {
          const heal = Math.max(1, Math.round(t.total * (500 / t.dur)));
          b.hp = Math.min(b.maxHp, b.hp + heal);
          b.effects.push({ type: 'text', text: `+${heal}`, x: p.x, y: p.y - 28, life: 600, max: 600, color: PALETTE.danger });
        }
      }
      if (t.elapsed >= t.dur) t.done = true;
    }
  }
  if (Array.isArray(b.timers)) b.timers = b.timers.filter((t) => !t.done);
}

/* ───────── v2.4.0：房间宝箱（清房后房间中心生成；Boss 房巨型宝箱开 3 样） ───────── */

/**
 * v3.6.2 宝箱交互重写：
 * - 背包满也能开箱（旧实现满包直接 toast 拒绝，箱子永远打不开）。
 * - 战利品只 roll 一次并缓存在 chest.lootRoll（旧实现每次打开都重 roll，可反复刷）。
 * - 逐件「收下 / 替换 / 不要了」，放不下的绝不静默丢弃。
 * - 箱子必须处理完（全部收下或明确放弃）才 opened 并开门。
 */

/** 首次打开时 roll 一次并缓存；之后无论开关多少次都返回同一批战利品。 */
function rollChestOnce(b) {
  const chest = b.chest;
  if (!chest || chest.rolled) return;
  chest.rolled = true;
  const count = chest.big ? 3 : 1;
  const entries = [];
  const seen = new Set();
  for (let i = 0; i < count; i += 1) {
    const entry = rollLootEntry(seen);
    if (!entry) continue;
    seen.add(`${entry.kind}:${entry.id}`);
    entries.push(entry);
  }
  chest.lootRoll = entries;
}

/** 箱内尚未处理的战利品。 */
function chestRemaining(b) {
  const chest = b && b.chest;
  return chest && Array.isArray(chest.lootRoll) ? chest.lootRoll : [];
}

/** 箱子处理完毕：标记 opened、计数、开门 / 最后一间触发结算。 */
function resolveChest(b, abandoned) {
  const chest = b && b.chest;
  if (!chest || chest.opened) return;
  chest.opened = true;
  chest.lootRoll = null;
  b.chestsOpened += 1;
  b.doorOpen = b.room < Number(b.map.rooms);
  if (b.room >= Number(b.map.rooms)) banner(b, '星核在召唤…结算中');
  else if (abandoned) banner(b, '已放弃箱内剩余物品 · 门已打开');
}

function openChestModal(b) {
  const chest = b && b.chest;
  if (!chest || chest.opened) return;
  rollChestOnce(b);
  // 极端情况：catalog 为空导致 roll 不出任何东西 —— 直接判为已开箱，绝不把玩家卡在空箱子上。
  if (!chestRemaining(b).length) {
    resolveChest(b, false);
    toast('箱子是空的…门已打开');
    return;
  }
  renderChestModal(b);
}

/** 渲染宝箱弹层：箱内剩余物品 + 当前背包余量，逐件给「收下 / 替换 / 不要了」。 */
function renderChestModal(b) {
  const chest = b && b.chest;
  if (!chest || chest.opened) return;
  const remaining = chestRemaining(b);
  const cap = runSlots();
  const used = b.loot.length;
  const space = Math.max(0, cap - used);
  const full = space === 0;
  const capNote = full
    ? `<b class="dg-danger-text">随身物品栏已满（${used} / ${cap} 格）</b>：可以「替换」把箱内物品换进背包，或「不要了」腾出处理。`
    : `随身物品栏 <b>${used} / ${cap}</b> 格，还能再放 <b>${space}</b> 件。`;
  const tip = chest.big
    ? `<p class="dg-muted">👑 Boss 巨型宝箱：共 <b>${remaining.length}</b> 样待处理战利品。${capNote}</p>`
    : `<p class="dg-muted">普通宝箱：<b>${remaining.length}</b> 样待处理战利品。${capNote}</p>`;

  const listHtml = remaining.map((entry, i) => {
    const actions = [
      `<button class="dg-btn dg-btn-small dg-btn-primary" type="button" data-dg-action="chest-take" data-dg-slot="${i}"${full ? ' disabled title="背包已满，请用替换"' : ''}>收下</button>`,
      `<button class="dg-btn dg-btn-small" type="button" data-dg-action="chest-replace" data-dg-slot="${i}">替换背包物品</button>`,
      `<button class="dg-btn dg-btn-small dg-btn-danger" type="button" data-dg-action="chest-drop-one" data-dg-slot="${i}">不要了</button>`
    ].join('');
    return lootCardHtml(entry, `<div class="dg-loot-actions">${actions}</div>`);
  }).join('');

  const allBtn = remaining.length && remaining.length <= space
    ? '<button class="dg-btn dg-btn-primary" type="button" data-dg-action="chest-take-all">全部收下</button>'
    : '';
  showModal(chest.big ? '🎁 巨型宝箱' : '🎁 宝箱',
    `${tip}<div class="dg-item-list">${listHtml || '<p class="dg-muted">箱子已经空了。</p>'}</div>
     <p class="dg-muted">箱内物品全部处理完（收下或放弃）后门才会打开；「稍后再来」可以先关掉，走开再靠近会重新打开。</p>`,
    `${allBtn}
     <button class="dg-btn" type="button" data-dg-action="chest-later">稍后再来</button>
     <button class="dg-btn dg-btn-danger" type="button" data-dg-action="chest-leave">放弃剩余并离开</button>`,
    true);
}

/** 收下箱内第 index 件（背包必须有空位，否则提示去替换）。 */
function takeChestOne(index) {
  const b = battle;
  const remaining = chestRemaining(b);
  if (!b || !Number.isInteger(index) || index < 0 || index >= remaining.length) return;
  if (b.loot.length >= runSlots()) {
    toast(`随身物品栏已满（${runSlots()} 格），用「替换背包物品」换进来，或先丢弃一件`);
    return;
  }
  const [entry] = remaining.splice(index, 1);
  b.loot.push(entry);
  toast(`已收下：${lootNameOf(entry)}`);
  if (!remaining.length) { resolveChest(b, false); closeModal(); return; }
  renderChestModal(b);
}

/** 全部收下：只在背包放得下全部剩余物品时可用。 */
function takeChestLoot() {
  const b = battle;
  const remaining = chestRemaining(b);
  if (!b || !remaining.length) return;
  if (remaining.length > runSlots() - b.loot.length) {
    toast(`随身物品栏只剩 ${Math.max(0, runSlots() - b.loot.length)} 格，放不下 ${remaining.length} 件，请逐件处理`);
    renderChestModal(b);
    return;
  }
  for (const entry of remaining) b.loot.push(entry);
  b.chest.lootRoll = [];
  toast(`已收下 ${remaining.length} 件战利品`);
  resolveChest(b, false);
  closeModal();
}

/** 不要了：明确放弃箱内第 index 件（玩家主动选择，不算静默丢弃）。 */
function dropChestOne(index) {
  const b = battle;
  const remaining = chestRemaining(b);
  if (!b || !Number.isInteger(index) || index < 0 || index >= remaining.length) return;
  const [entry] = remaining.splice(index, 1);
  toast(`已放弃：${lootNameOf(entry)}`);
  if (!remaining.length) { resolveChest(b, true); closeModal(); return; }
  renderChestModal(b);
}

/** 替换：打开背包物品选择器，选一件换成箱内第 chestIndex 件。 */
function openChestSwapPicker(chestIndex) {
  const b = battle;
  const remaining = chestRemaining(b);
  if (!b || !Number.isInteger(chestIndex) || chestIndex < 0 || chestIndex >= remaining.length) return;
  if (!b.loot.length) { toast('背包里还没有物品可以替换'); return; }
  const target = remaining[chestIndex];
  const cells = b.loot.map((entry, slot) => {
    const equipped = isBagEquipped(b, 'weapon', slot) || isBagEquipped(b, 'gear', slot);
    const note = entry.fromPouch ? '随行仓库道具的副本（替换后仓库不受影响）' : '本局新获得（替换后不再带回大厅）';
    return `<div class="dg-item dg-loot-card"><span class="dg-item-glyph">${escapeHtml(lootGlyphOf(entry))}</span>
      <div class="dg-item-info"><b>${escapeHtml(lootNameOf(entry))}${equipped ? ' <span class="dg-tag dg-tag-good">本局已装备</span>' : ''}</b>
      <small>${escapeHtml(note)}</small>
      <div class="dg-loot-actions"><button class="dg-btn dg-btn-small dg-btn-primary" type="button"
        data-dg-action="chest-swap" data-dg-slot="${slot}" data-dg-chest="${chestIndex}">换成它</button></div></div></div>`;
  }).join('');
  showModal('🔁 选择要被替换的背包物品',
    `<p class="dg-muted">将用箱内的 <b>${escapeHtml(lootNameOf(target))}</b> 替换下列某一件；被替换的那件会离开本局背包。</p>
     <div class="dg-item-list">${cells}</div>`,
    '<button class="dg-btn" type="button" data-dg-action="chest-back">返回宝箱</button>', true);
}

/** 执行替换：移除背包第 slot 件，换入箱内第 chestIndex 件。 */
function swapChestWithBag(slot, chestIndex) {
  const b = battle;
  const remaining = chestRemaining(b);
  if (!b || !Number.isInteger(slot) || slot < 0 || slot >= b.loot.length) return;
  if (!Number.isInteger(chestIndex) || chestIndex < 0 || chestIndex >= remaining.length) return;
  const removed = removeRunItemAt(b, slot);
  const [entry] = remaining.splice(chestIndex, 1);
  b.loot.push(entry);
  toast(`已用「${lootNameOf(entry)}」替换掉「${lootNameOf(removed)}」`);
  if (!remaining.length) { resolveChest(b, false); closeModal(); return; }
  renderChestModal(b);
}

/** 放弃箱内剩余全部物品并离开（开门 / 结算）。 */
function leaveChest() {
  const b = battle;
  if (!b || !b.chest || b.chest.opened) return;
  const left = chestRemaining(b).length;
  resolveChest(b, left > 0);
  closeModal();
  if (left > 0) toast(`已放弃箱内 ${left} 件物品`);
}

/** 稍后再来：关闭弹层但不开门；必须走开再靠近才会重新打开，避免关不掉。 */
function snoozeChest() {
  const b = battle;
  if (b && b.chest && !b.chest.opened) b.chest.needLeave = true;
  closeModal();
  toast('宝箱已保留：走开再靠近（或按 F）即可重新打开');
}

/** 战利品条目名字（宝箱 / 替换选择器共用）。 */
function lootNameOf(entry) {
  if (!entry || typeof entry !== 'object') return '未知物品';
  const def = entry.kind === 'gear' ? gearDef(entry.id)
    : entry.kind === 'weapon' ? weaponDef(entry.id)
      : entry.kind === 'gem' ? gemDef(entry.id)
        : entry.kind === 'book' ? bookDef(entry.id)
          : entry.kind === 'relic' ? relicDef(entry.id)
            : itemDef(entry.id);
  return (def && def.name) || entry.id || '未知物品';
}

/** 战利品条目的图标。 */
function lootGlyphOf(entry) {
  if (!entry || typeof entry !== 'object') return '❔';
  const def = entry.kind === 'gear' ? gearDef(entry.id)
    : entry.kind === 'weapon' ? weaponDef(entry.id)
      : entry.kind === 'gem' ? gemDef(entry.id)
        : entry.kind === 'book' ? bookDef(entry.id)
          : entry.kind === 'relic' ? relicDef(entry.id)
            : itemDef(entry.id);
  return (def && def.glyph) || '❔';
}

/**
 * 按稀有度倍率重算战斗加成：常驻加成（奇物 + 已穿装备 + 已镶宝石）+ 本局背包里的临时装备。
 * HP 上限变化只补差值、不回溯扣当前血——换上低上限装备时当前血量不会被倒扣。
 * @param {object} b 战斗对象
 * @returns {object|null} 当前临时装备的装备定义
 */
/** 本局临时装备的四个槽位键（与 catalog.gearSlots 同源，固定顺序便于逐槽位结算）。 */
const BAG_GEAR_SLOT_KEYS = Object.freeze(['armor', 'amulet', 'boots', 'ring']);

/**
 * 读取（必要时初始化）战斗内按槽位的临时装备映射；键 = 装备槽位，值 = b.loot 下标。
 * @param {object} b 战斗对象
 * @returns {object} 槽位 → loot 下标映射
 */
function bagGearSlots(b) {
  if (!b) return {};
  const slots = b.bagGearSlots;
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) {
    const fresh = {};
    for (const key of BAG_GEAR_SLOT_KEYS) fresh[key] = null;
    b.bagGearSlots = fresh;
    return fresh;
  }
  return slots;
}

/**
 * 按稀有度倍率重算战斗加成：常驻加成（奇物 + 已穿装备 + 已镶宝石）+ 本局四槽位临时装备。
 * 每个槽位独立校验（必须是 gear、未 used、def.slot 与所在键一致），逐件累加，互不顶替。
 * HP 上限变化只补差值、不回溯扣当前血——换上低上限装备时当前血量不会被倒扣。
 * @param {object} b 战斗对象
 * @returns {object} 槽位 → 已应用装备定义的映射（无装备的槽位不出现）
 */
function applyBagGearBonus(b) {
  const out = permanentBonus();
  const applied = {};
  if (!b) return applied;
  const slots = bagGearSlots(b);
  const loot = Array.isArray(b.loot) ? b.loot : [];
  for (const slot of BAG_GEAR_SLOT_KEYS) {
    const idx = slots[slot];
    if (!Number.isInteger(idx) || idx < 0 || idx >= loot.length) continue;
    const entry = loot[idx];
    if (!entry || entry.kind !== 'gear' || entry.used) continue;
    const def = gearDef(entry.id);
    if (!def || def.slot !== slot) continue;
    const rarity = rarityDef(entry.rarity);
    const mult = Number(rarity && rarity.mult) || 1;
    for (const [key, value] of Object.entries(def.effect || {})) {
      if (key in out) out[key] += (Number(value) || 0) * mult;
    }
    applied[slot] = def;
  }
  b.bonus = out;
  const newMax = Math.max(1, Math.round((Number(b.baseHp) || 1) * (1 + out.hpPct / 100) + out.hpFlat));
  if (newMax > b.maxHp) b.hp = Math.min(newMax, b.hp + (newMax - b.maxHp));
  b.maxHp = Math.max(newMax, Math.ceil(b.hp));
  return applied;
}

/** 战斗中该格是否正在临时装备。 @param {object} b 战斗 @param {string} kind 类别 @param {number} slot 下标 @returns {boolean} */
function isBagEquipped(b, kind, slot) {
  if (!b) return false;
  if (kind === 'weapon') return Number.isInteger(b.bagWeapon) && b.bagWeapon === slot;
  if (kind !== 'gear') return false;
  const slots = bagGearSlots(b);
  return BAG_GEAR_SLOT_KEYS.some((key) => Number.isInteger(slots[key]) && slots[key] === slot);
}

/** 战斗内换上背包中的武器（只写 b.bagWeapon，不动存档）。 */
function bagEquipWeapon(slot) {
  const b = battle;
  if (!b || !Number.isInteger(slot)) return;
  const entry = b.loot[slot];
  if (!entry || entry.kind !== 'weapon' || entry.used) { toast('这一格没有可装备的武器'); return; }
  b.bagWeapon = slot;
  openRunInventory();
  const w = weaponDef(entry.id);
  toast(w ? `本局已换上 ${w.name}，结算时由主进程确认` : '已切换武器');
}

/** 战斗内穿上背包中的装备：只写对应槽位，不清除其它三件；不动存档。 */
function bagEquipGear(slot) {
  const b = battle;
  if (!b || !Number.isInteger(slot)) return;
  const entry = b.loot[slot];
  if (!entry || entry.kind !== 'gear' || entry.used) { toast('这一格没有可穿戴的装备'); return; }
  const def = gearDef(entry.id);
  if (!def || !BAG_GEAR_SLOT_KEYS.includes(def.slot)) { toast('这件装备没有可用槽位'); return; }
  const slots = bagGearSlots(b);
  slots[def.slot] = slot; // 只替换同槽位，其它槽位保持原样
  applyBagGearBonus(b);
  openRunInventory();
  const slotName = (catalog && catalog.gearSlotNames && catalog.gearSlotNames[def.slot]) || def.slot;
  toast(`本局已穿上 ${def.name}（${slotName}），其它槽位不变`);
}

/**
 * 卸下本局临时装备。gear 支持按槽位卸下；无 slotname 时兼容旧按钮，卸下全部临时装备。
 * @param {string} kind 类别 weapon|gear
 * @param {string} [slotName] 装备槽位名 armor|amulet|boots|ring
 */
function bagUnequip(kind, slotName) {
  const b = battle;
  if (!b) return;
  if (kind === 'weapon') {
    b.bagWeapon = null;
  } else if (kind === 'gear') {
    const slots = bagGearSlots(b);
    if (typeof slotName === 'string' && BAG_GEAR_SLOT_KEYS.includes(slotName)) {
      slots[slotName] = null; // 只卸下指定槽位，保留其它三件
    } else {
      for (const key of BAG_GEAR_SLOT_KEYS) slots[key] = null; // 旧按钮：卸下全部
    }
    applyBagGearBonus(b);
  } else return;
  openRunInventory();
  toast('已卸下，恢复大厅装备');
}

/** 丢弃二次确认（战斗内随身物品栏）。 */
function requestDropRunItem(slot) {
  const b = battle;
  if (!b || !Number.isInteger(slot) || !b.loot[slot]) return;
  const entry = b.loot[slot];
  const note = entry.fromPouch
    ? '<b class="dg-muted">这是随行仓库道具的副本：只丢掉副本里的这一份，主进程存档里的仓库道具不会删除。</b>'
    : '<b class="dg-muted">这是本局新获得的道具：丢弃后不再结算入库（不会带回大厅）。</b>';
  showModal('确认丢弃',
    `<p>确定要丢掉「${escapeHtml(entry.kind === 'gear' ? (gearDef(entry.id) || {}).name : (weaponDef(entry.id) || itemDef(entry.id) || gemDef(entry.id) || bookDef(entry.id) || relicDef(entry.id) || {}).name || entry.id)}」吗？</p>${note}`,
    `<button class="dg-btn" type="button" data-dg-action="close">再想想</button>
     <button class="dg-btn dg-btn-danger" type="button" data-dg-action="bag-drop-confirm" data-dg-slot="${slot}">确认丢弃</button>`, true);
}

/**
 * 从 b.loot 移除指定下标并修正临时装备下标（丢弃 / 宝箱替换共用）。
 * 随行仓库道具只删除副本内副本，绝不动主进程存档。
 * @param {object} b 战斗对象
 * @param {number} slot b.loot 下标
 * @returns {object|null} 被移除的条目
 */
function removeRunItemAt(b, slot) {
  if (!b || !Number.isInteger(slot) || slot < 0 || slot >= b.loot.length) return null;
  const entry = b.loot[slot];
  // 武器单值下标修正。
  if (Number.isInteger(b.bagWeapon)) {
    if (b.bagWeapon === slot) b.bagWeapon = null;
    else if (b.bagWeapon > slot) b.bagWeapon -= 1;
  }
  // 逐槽位修正：丢弃的格子清空，其后的格子下标前移；未受影响的槽位保持不动。
  const slots = bagGearSlots(b);
  let gearChanged = false;
  for (const key of BAG_GEAR_SLOT_KEYS) {
    const current = slots[key];
    if (!Number.isInteger(current)) continue;
    if (current === slot) { slots[key] = null; gearChanged = true; }
    else if (current > slot) { slots[key] = current - 1; gearChanged = true; }
  }
  b.loot.splice(slot, 1);
  if (gearChanged) applyBagGearBonus(b);
  return entry;
}

/** 真正执行丢弃：从 b.loot 移除，并修正临时装备下标。 */
function dropRunItem(slot) {
  const b = battle;
  const entry = removeRunItemAt(b, slot);
  if (!entry) return;
  openRunInventory();
  toast(entry.fromPouch ? '已丢弃副本内的道具副本，随行仓库不受影响' : '已丢弃，本局结算不再带回大厅');
}

/** 单行战利品展示信息（网格卡片用）。 */
function battleLootCard(entry, slot, b) {
  let glyph = '❔'; let name = entry.id; let type = ''; let sub = '';
  const actions = [];
  if (entry.kind === 'weapon') {
    const w = weaponDef(entry.id);
    const r = rarityDef(entry.rarity);
    if (w) {
      glyph = w.glyph; name = w.name; type = `武器 · 伤害 ${w.damage}`;
      sub = `${w.desc || ''} · ${isMatch(w.id) ? `适配 +${bonusPercent()}%` : '不适配'}`;
    }
    if (entry.used) actions.push('<span class="dg-tag dg-tag-none">已消耗</span>');
    else if (isBagEquipped(b, 'weapon', slot)) {
      actions.push('<span class="dg-tag dg-tag-good">已装备</span>');
      actions.push(`<button class="dg-btn dg-btn-small" type="button" data-dg-action="bag-unequip" data-dg-kind="weapon">卸下</button>`);
    } else {
      actions.push(`<button class="dg-btn dg-btn-small dg-btn-primary" type="button" data-dg-action="bag-equip-weapon" data-dg-slot="${slot}">装备</button>`);
    }
  } else if (entry.kind === 'gear') {
    const def = gearDef(entry.id);
    const r = rarityDef(entry.rarity);
    if (def) {
      glyph = def.glyph; name = def.name;
      type = (catalog && catalog.gearSlotNames && catalog.gearSlotNames[def.slot]) || def.slot;
      sub = effectSummary(def, r);
    }
    if (isBagEquipped(b, 'gear', slot)) {
      actions.push('<span class="dg-tag dg-tag-good">已装备</span>');
      actions.push(`<button class="dg-btn dg-btn-small" type="button" data-dg-action="bag-unequip" data-dg-kind="gear" data-dg-slotname="${escapeHtml(def && def.slot || '')}">卸下</button>`);
    } else {
      actions.push(`<button class="dg-btn dg-btn-small dg-btn-primary" type="button" data-dg-action="bag-equip-gear" data-dg-slot="${slot}">穿戴</button>`);
    }
  } else if (entry.kind === 'item') {
    const it = itemDef(entry.id);
    if (it) { glyph = it.glyph; name = it.name; type = '道具'; sub = it.desc; }
    if (entry.id === 'cow' && !entry.used) {
      actions.push(`<button class="dg-btn dg-btn-small dg-btn-primary" type="button" data-dg-action="useItem" data-dg-slot="${slot}">召唤</button>`);
    } else if (entry.used) actions.push('<span class="dg-tag dg-tag-none">已消耗</span>');
  } else if (entry.kind === 'gem') {
    const gem = gemDef(entry.id);
    if (gem) { glyph = gem.glyph; name = gem.name; type = '宝石'; sub = gem.desc; }
  } else if (entry.kind === 'book') {
    const book = bookDef(entry.id);
    if (book) { glyph = book.glyph; name = book.name; type = '技能书'; sub = book.desc; }
  } else if (entry.kind === 'relic') {
    const relic = relicDef(entry.id);
    if (relic) { glyph = relic.glyph; name = relic.name; type = '奇物'; sub = relic.desc; }
  }
  if (!isBagEquipped(b, 'weapon', slot) && !isBagEquipped(b, 'gear', slot)) {
    actions.push(`<button class="dg-btn dg-btn-small dg-btn-danger" type="button" data-dg-action="bag-drop" data-dg-slot="${slot}">丢弃</button>`);
  }
  const equipped = isBagEquipped(b, 'weapon', slot) || isBagEquipped(b, 'gear', slot);
  return bagCardHtml({ glyph, name, rarity: entry.rarity, type, sub, actions: actions.join(''), equipped,
    color: entry.kind === 'gem' ? '#4aa8ff' : '' });
}

/** 随身物品栏（战斗中按 E）：runSlots() 格网格背包 + 战斗内换装 / 丢弃。 */
function openRunInventory() {
  const b = battle;
  if (!b) return;
  const total = Math.max(runSlots(), b.loot.length);
  const cells = [];
  for (let i = 0; i < total; i += 1) {
    const entry = b.loot[i];
    cells.push(entry ? battleLootCard(entry, i, b) : bagCardHtml({ empty: true }));
  }

  const active = activeWeapon(b);
  const aw = active.def;
  const ar = active.rarity;
  const weaponTop = aw
    ? `<div class="dg-item"><span class="dg-item-glyph" style="color:${safeColor(ar && ar.color)}">${escapeHtml(aw.glyph)}</span>
        <div class="dg-item-info"><b>当前武器：${escapeHtml(aw.name)} · ${escapeHtml(ar ? ar.label : '')}${active.fromBag ? '（本局换装）' : ''}</b>
        <small>伤害 ${escapeHtml(aw.damage)} · 攻速 ${escapeHtml(aw.rate)}ms · 射程 ${escapeHtml(aw.range)} · ${escapeHtml(activeMatchText(b))}</small></div></div>`
    : '<p class="dg-muted">当前没有可用武器。</p>';

  const gearSlotsCfg = (catalog && catalog.gearSlots) || ['armor', 'amulet', 'boots', 'ring'];
  const slotNames = (catalog && catalog.gearSlotNames) || {};
  const bagSlots = bagGearSlots(b);
  const gearTop = gearSlotsCfg.map((slot) => {
    let inst = null;
    // 每个槽位独立读取本局临时装备：穿上骑士重铠后护符槽仍显示原护符。
    const bagIdx = bagSlots[slot];
    if (Number.isInteger(bagIdx) && Array.isArray(b.loot)) {
      const bagEntry = b.loot[bagIdx];
      if (bagEntry && bagEntry.kind === 'gear' && !bagEntry.used) {
        const bagDef = gearDef(bagEntry.id);
        if (bagDef && bagDef.slot === slot) inst = { id: bagEntry.id, rarity: bagEntry.rarity, temp: true };
      }
    }
    if (!inst) {
      const uid = save && save.gearEquipped ? save.gearEquipped[slot] : '';
      const owned = uid ? (save.gear || []).find((g) => g.uid === uid) : null;
      if (owned) inst = { id: owned.id, rarity: owned.rarity, temp: false };
    }
    const def = inst && gearDef(inst.id);
    const r = inst && rarityDef(inst.rarity);
    const unequipBtn = inst && inst.temp
      ? `<div class="dg-bag-gear-unequip"><button class="dg-btn dg-btn-small" type="button" data-dg-action="bag-unequip" data-dg-kind="gear" data-dg-slotname="${escapeHtml(slot)}">卸下</button></div>`
      : '';
    return `<div class="dg-bag-gear-chip" style="--dg-card-color:${safeColor(r && r.color)}">
      <b>${escapeHtml(slotNames[slot] || slot)}</b><br>
      ${def ? `<span style="color:${safeColor(r && r.color)}">${escapeHtml(def.glyph)} ${escapeHtml(def.name)}</span>${inst.temp ? '<small>（本局）</small>' : ''}`
    : '<small class="dg-muted">空</small>'}${unequipBtn}</div>`;
  }).join('');

  const skill = equippedSkillBook();
  const skillInfo = skill
    ? `<div class="dg-item"><span class="dg-item-glyph">${escapeHtml(skill.glyph)}</span><div class="dg-item-info"><b>当前技能 · Q：${escapeHtml(skill.name)}</b><small>${escapeHtml(skill.desc)} 冷却 ${(skill.cd / 1000).toFixed(0)} 秒</small></div></div>`
    : '<p class="dg-muted">尚未装备技能：开出本职业的技能书后会自动装备，按 Q 释放。</p>';
  const totemHint = (save && Array.isArray(save.pouch) && save.pouch.length)
    ? `<p class="dg-muted">随行仓库携带：${save.pouch.map((it) => { const def = itemDef(it.id); return def ? `${def.glyph}${def.name}` : ''; }).join('、')}（带入的道具用完即消耗，副本内丢弃不影响仓库）</p>`
    : '';

  showModal('🎒 随身物品栏',
    `<p class="dg-muted">副本内获得的物品（${b.loot.length} / ${runSlots()} 格）：武器 / 装备可即时换上，丢弃后可继续开箱。结算时只带出未丢弃、未消耗的新物品。</p>
     ${weaponTop}<h4>装备槽（本局换装即时生效，结算由主进程落盘）</h4><div class="dg-bag-gear-row">${gearTop}</div>
     ${skillInfo}
     <h4>随身格子（滚轮可滚动）</h4><div class="dg-bag-grid">${cells.join('')}</div>
     ${totemHint}`,
    '<button class="dg-btn" type="button" data-dg-action="close">关闭（Esc）</button>', true);
}

/** 使用「牛来」：召唤一头属性与玩家相同的牛。 */
function useCowItem(slot) {
  const b = battle;
  if (!b) return;
  const entry = b.loot[slot];
  if (!entry || entry.kind !== 'item' || entry.id !== 'cow' || entry.used) return;
  const active = activeWeapon(b);
  entry.used = true;
  if (entry.fromPouch && entry.uid) void act('useItem', { uid: entry.uid });
  // 召唤物的攻击跟随本局实际武器（含战斗内换装）与稀有度倍率。
  const cowDamage = Math.max(4, Math.round((Number(active.def && active.def.damage) || 8)
    * (Number(active.rarity && active.rarity.mult) || 1)
    * (1 + ((b.bonus && b.bonus.dmgPct) || 0) / 100)));
  b.allies.push({
    cow: true, x: b.player.x - 46, y: b.player.y + 10, r: 16,
    hp: b.maxHp, maxHp: b.maxHp, dmg: cowDamage,
    fireCd: 400, dead: false
  });
  banner(b, '🐄 牛来！为你作战！');
  closeModal();
  setTimeout(() => { if (screen === 'battle') openRunInventory(); }, 60);
}

function nextRoom(b) {
  b.room += 1;
  const cls = currentClass();
  if (cls && cls.id === 'priest') b.hp = Math.min(b.maxHp, b.hp + passiveInfo(cls).heal);
  b.player.x = VIEW.battleW * 0.18;
  b.player.y = VIEW.battleH * 0.5;
  spawnRoom(b);
}

function updateBattle(dt) {
  const b = battle;
  if (!b || b.finished || modalOpen()) return;
  const step = dt / 16.67;
  const p = b.player;
  b.time += dt;
  b.bannerT = Math.max(0, b.bannerT - dt);
  const cls = currentClass();
  const bonus = b.bonus || permanentBonus();
  const speedMul = (b.buffs && b.time < b.buffs.until ? (Number(b.buffs.speedMul) || 1) : 1)
    * (1 + Math.min(80, bonus.speedPct) / 100)
    * (b.slow > 0 ? 1 : 1);
  const speed = (Number(cls && cls.moveSpeed) || 3) * speedMul * (isBlocking() ? 0.55 : 1);
  let dx = 0; let dy = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) dy -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) dy += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) dx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) dx += 1;
  if (dx || dy) {
    const len = Math.hypot(dx, dy);
    p.x = clamp(p.x + (dx / len) * speed * step, 24, VIEW.battleW - 24);
    p.y = clamp(p.y + (dy / len) * speed * step, 24, VIEW.battleH - 24);
  }
  p.attackCd = Math.max(0, p.attackCd - dt);
  p.invuln = Math.max(0, p.invuln - dt);

  const target = nearestEnemy(b);
  if (keys.has('Space') && target) {
    p.aim = Math.atan2(target.y - p.y, target.x - p.x);
    attack(b, p.aim);
  } else if (mouse.left) {
    p.aim = Math.atan2(mouse.y - p.y, mouse.x - p.x);
    attack(b, p.aim);
  }

  updateSkillTimers(b, dt, step);
  // 捕兽陷阱的定身由 updateSkillTimers 处理；敌人接触牛的伤害在这里结算
  for (const a of b.allies) {
    if (a.dead || !a.cow) continue;
    for (const e of b.enemies) {
      if (e.dead) continue;
      if (dist(e.x, e.y, a.x, a.y) < e.radius + a.r) {
        a.hp -= e.atk;
        if (a.hp <= 0) {
          a.dead = true;
          b.effects.push({ type: 'text', text: '🐄 牛倒下了…', x: a.x, y: a.y - 20, life: 900, max: 900, color: PALETTE.danger });
        }
        break;
      }
    }
  }

  updateBullets(b, dt, step);
  updateAllies(b, dt);
  updateEnemies(b, dt, step);
  updateHazards(b, dt, step);
  for (const e of b.effects) { e.life -= dt; if (e.type === 'text') e.y -= dt * 0.03; }
  b.effects = b.effects.filter((e) => e.life > 0);
  b.enemies = b.enemies.filter((e) => !e.dead);
  if (b.boss && b.boss.dead) b.boss = null;
  b.bossHp = b.boss ? b.boss.hp : 0;
  if (b.finished) return;

  // 清房 → 房间中心生成宝箱；开箱后开门 / 最后一间触发结算。
  if (b.enemies.length === 0) {
    const isLast = b.room >= Number(b.map.rooms);
    if (!b.chest) {
      b.chest = {
        x: VIEW.battleW * 0.5, y: VIEW.battleH * 0.5, big: isLast,
        opened: false, lootRoll: null, rolled: false, needLeave: false
      };
      b.doorOpen = false;
      banner(b, isLast ? '👑 巨型宝箱出现了！先开箱再离开！' : `第 ${b.room} 间清空 · 房间中心出现宝箱`);
    }
    // v3.6.2：玩家点「稍后再来」后必须先走开再靠近（或按 F）才重新弹，避免弹层关不掉。
    const chestDist = dist(p.x, p.y, b.chest.x, b.chest.y);
    if (b.chest.needLeave && chestDist >= TUNING.chestTouchDist) b.chest.needLeave = false;
    if (!b.chest.opened && !b.chest.needLeave && !modalOpen() && chestDist < TUNING.chestTouchDist) {
      openChestModal(b);
    }
    if (b.chest.opened) {
      if (isLast) { void finishBattle(b, true); return; }
      b.doorOpen = true;
      if (p.x >= VIEW.battleW * TUNING.doorX) nextRoom(b);
    }
  }
  if (b.hp <= 0) void finishBattle(b, false);
}

async function finishBattle(b, cleared) {
  if (!b || b.finished) return;
  b.finished = true;
  b.cleared = Boolean(cleared);
  banner(b, '结算中…');
  // 战利品带出：本次副本新获得的（从随行仓库带入的不重复结算；已消耗的不结算）。
  // v2.4.1：lootOut 过滤 used/fromPouch 后会索引错位，显式记录「原 loot 下标 → 提交下标」，
  // 保证 equipSelection 指向主进程本次真正入库的同一条目（主进程按 p.loot 下标定位）。
  const lootOut = [];
  const submittedIndex = new Map();
  (Array.isArray(b.loot) ? b.loot : []).forEach((entry, lootIndex) => {
    if (!entry || entry.used || entry.fromPouch) return;
    submittedIndex.set(lootIndex, lootOut.length);
    lootOut.push({ kind: entry.kind, id: entry.id, rarity: entry.rarity });
  });
  // b.bagWeapon 与 b.bagGearSlots[*] 都是 b.loot 原始下标；映射失败（已丢弃 / 已消耗 /
  // 随行仓库副本）就跳过该槽位，不影响其它槽位。
  const equipSelection = {};
  if (Number.isInteger(b.bagWeapon)) {
    const mapped = submittedIndex.get(b.bagWeapon);
    if (Number.isInteger(mapped)) equipSelection.weapon = mapped;
  }
  const gearSelection = {};
  for (const [slot, idx] of Object.entries(bagGearSlots(b))) {
    if (!BAG_GEAR_SLOT_KEYS.includes(slot) || !Number.isInteger(idx)) continue;
    const mapped = submittedIndex.get(idx);
    if (Number.isInteger(mapped)) gearSelection[slot] = mapped;
  }
  if (Object.keys(gearSelection).length) equipSelection.gear = gearSelection;
  const result = await act('finishRun', {
    mapId: b.mapId, kills: b.kills, cleared: b.cleared,
    bossKilled: Boolean(b.bossKilled), rooms: b.room, chests: b.chestsOpened,
    loot: lootOut, equipSelection
  });
  if (!result) {
    b.finished = false;
    b.bannerT = 0;
    toast('结算失败，请点击「撤退结算」重试');
    return;
  }
  lastResult = { ...result, kills: b.kills, mapId: b.mapId };
  // v2.4.1：用主进程回带的权威 equipped / gearEquipped 提示玩家本局换装是否落盘。
  if (Object.keys(equipSelection).length) {
    const names = [];
    if (Number.isInteger(equipSelection.weapon)) {
      const w = weaponDef(result.equipped && result.equipped.id);
      if (w) names.push(w.name);
    }
    if (equipSelection.gear && typeof equipSelection.gear === 'object') {
      for (const uid of Object.values(result.gearEquipped || {})) {
        if (!uid) continue;
        const inst = Array.isArray(save && save.gear) ? save.gear.find((g) => g.uid === uid) : null;
        const def = inst && gearDef(inst.id);
        if (def && !names.includes(def.name)) names.push(def.name);
      }
    }
    if (names.length) toast(`结算装备已更新：${names.join(' / ')}`);
  }
  setScreen('result');
}

function renderBattleHud() {
  const b = battle;
  const active = activeWeapon(b);
  const w = active.def;
  const r = active.rarity;
  setText('#dg-battle-name', petName);
  if (!b) {
    setText('#dg-battle-hp-text', '0 / 0');
    setText('#dg-battle-weapon', '—');
    setText('#dg-battle-match', '—');
    setText('#dg-battle-room', '等待进入副本');
    setText('#dg-battle-kills', '击杀 0');
    setText('#dg-battle-skill', 'Q —');
    setText('#dg-battle-inv', `E 🎒 0 / ${runSlots()}`);
    const bossBar = $('#dg-boss-bar');
    if (bossBar) bossBar.classList.add('dg-hidden');
    return;
  }
  const fill = $('#dg-battle-hp-fill');
  if (fill) fill.style.width = `${(100 * clamp(b.hp / Math.max(1, b.maxHp), 0, 1)).toFixed(1)}%`;
  setText('#dg-battle-hp-text', `${Math.ceil(b.hp)} / ${b.maxHp}`);
  setText('#dg-battle-weapon', w ? `${w.glyph} ${w.name} · ${r ? r.label : ''}${active.fromBag ? '（本局换装）' : ''}` : '—');
  setText('#dg-battle-match', activeMatchText(b));
  setText('#dg-battle-room', `第 ${b.room} / ${b.map.rooms} 房${b.doorOpen ? ' · 门已开' : ''}`);
  setText('#dg-battle-kills', `击杀 ${b.kills}`);
  setText('#dg-battle-block', isBlocking() ? '🛡 格挡中' : '右键 / Shift 格挡');
  // v2.4.0：技能与随身物品栏 HUD
  const skill = equippedSkillBook();
  const skillNode = $('#dg-battle-skill');
  if (skillNode) {
    if (skill) {
      const cd = b.skillCdLeft > 0 ? ` ${Math.ceil(b.skillCdLeft / 1000)}s` : '';
      skillNode.textContent = `Q ${skill.glyph} ${skill.name}${cd}`;
      skillNode.classList.toggle('dg-skill-ready', b.skillCdLeft <= 0);
    } else {
      skillNode.textContent = 'Q 未解锁技能';
      skillNode.classList.remove('dg-skill-ready');
    }
  }
  const invNode = $('#dg-battle-inv');
  if (invNode) invNode.textContent = `E 🎒 ${b.loot.filter((e) => !e.used).length} / ${runSlots()}`;
  const bar = $('#dg-boss-bar');
  if (b.boss && !b.boss.dead) {
    if (bar) bar.classList.remove('dg-hidden');
    const def = bossDef(b.mapId) || b.map.boss || {};
    setText('#dg-boss-name', `${b.boss.name} · ${def.title || ''}`);
    setText('#dg-boss-phase', b.bossPhase2 ? '二阶段' : '一阶段');
    setText('#dg-boss-hp-text', `${Math.ceil(b.boss.hp)} / ${b.boss.maxHp}`);
    const bossFill = $('#dg-boss-fill');
    if (bossFill) bossFill.style.width = `${(100 * clamp(b.boss.hp / Math.max(1, b.boss.maxHp), 0, 1)).toFixed(1)}%`;
  } else if (bar) bar.classList.add('dg-hidden');
}

function drawDoor(ctx, b) {
  const H = VIEW.battleH;
  const x = VIEW.battleW * TUNING.doorX;
  ctx.save();
  ctx.fillStyle = b.doorOpen ? rgba(PALETTE.core, 0.24) : 'rgba(24,32,64,0.6)';
  ctx.fillRect(x - 16, H * 0.34, 32, H * 0.32);
  ctx.strokeStyle = b.doorOpen ? PALETTE.core : '#39446f';
  ctx.lineWidth = 2;
  ctx.strokeRect(x - 16, H * 0.34, 32, H * 0.32);
  drawGlyph(ctx, b.doorOpen ? '🚪' : '🔒', x, H * 0.5, 24, b.doorOpen ? PALETTE.core : '#6c76a0');
  if (b.doorOpen) {
    ctx.font = '13px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = PALETTE.core;
    ctx.fillText('清房完成 →', x - 74, H * 0.5 - 54);
  }
  ctx.restore();
}

/** v2.9.0：把主进程 Boss 的 def.id 映射到 art.js 的造型 id。 */
function bossArtId(e) {
  const id = String((e && e.id) || '');
  if (id.startsWith('moss')) return 'moss';
  if (id.startsWith('bone')) return 'bone';
  if (id.startsWith('forge')) return 'forge';
  if (id.startsWith('frost')) return 'frost';
  if (id.startsWith('void')) return 'void';
  if (id === 'valek' || id.startsWith('dragon')) return 'dragon';
  return 'moss';
}

function drawBattle() {
  const ctx = getCtx($('#dg-battle-canvas'));
  if (!ctx) return;
  const W = VIEW.battleW; const H = VIEW.battleH;
  const b = battle;
  drawFloor(ctx, W, H, b ? b.map.color : '#2b3766', b ? b.time : 0);
  ctx.strokeStyle = rgba(b ? b.map.color : PALETTE.primary, 0.42);
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, W - 20, H - 20);
  if (!b) { drawGlyph(ctx, '✦', W / 2, H / 2, 64, PALETTE.core); drawCursor(ctx, b ? b.time : 0); return; }
  drawDoor(ctx, b);

  // v2.9.0：宝箱改为包角箱体造型（普通 / 巨型），不再圆形包裹。
  if (b.chest) {
    const c = b.chest;
    drawChest(ctx, c.x, c.y, 26, Boolean(c.big), Boolean(c.opened), b.time);
    if (!c.opened) {
      ctx.font = '12px "Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = PALETTE.core;
      ctx.fillText(c.big ? '巨型宝箱 · 走近开启（3 样）' : '走近开启宝箱', c.x, c.y + 46);
    }
    ctx.restore();
  }

  // v2.4.0：技能持续效果的可视化（龙卷风 / 箭雨 / 旋风斩 / 血池 / 陷阱）
  for (const t of b.timers || []) {
    ctx.save();
    if (t.type === 'tornado') {
      ctx.beginPath();
      ctx.arc(t.x, t.y, t.radius, 0, Math.PI * 2);
      ctx.fillStyle = rgba(PALETTE.primary, 0.22);
      ctx.fill();
      drawGlyph(ctx, '🌪', t.x, t.y, t.radius * 0.9, PALETTE.ink);
    } else if (t.type === 'rain') {
      ctx.beginPath();
      ctx.arc(t.x, t.y, t.radius, 0, Math.PI * 2);
      ctx.fillStyle = rgba(PALETTE.good, 0.16);
      ctx.fill();
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = rgba(PALETTE.good, 0.7);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.setLineDash([]);
      drawGlyph(ctx, '🏹', t.x, t.y, 22, PALETTE.good);
    } else if (t.type === 'whirlwind') {
      ctx.beginPath();
      ctx.arc(b.player.x, b.player.y, t.radius, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(PALETTE.danger, 0.75);
      ctx.lineWidth = 3;
      ctx.stroke();
      drawGlyph(ctx, '🌀', b.player.x, b.player.y - t.radius - 8, 20, PALETTE.danger);
    } else if (t.type === 'zoneHeal') {
      ctx.beginPath();
      ctx.arc(t.x, t.y, t.radius, 0, Math.PI * 2);
      ctx.fillStyle = rgba(PALETTE.danger, 0.15);
      ctx.fill();
      drawGlyph(ctx, '🩸', t.x, t.y, 22, PALETTE.danger);
    }
    ctx.restore();
  }
  if (b.trap && b.trap.armed) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(b.trap.x, b.trap.y, b.trap.radius, 0, Math.PI * 2);
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = rgba(PALETTE.primary, 0.7);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);
    drawGlyph(ctx, '⛓', b.trap.x, b.trap.y, 18, PALETTE.primary);
    ctx.restore();
  }

  for (const h of b.hazards) {
    ctx.save();
    if (h.type === 'bullet') {
      ctx.beginPath(); ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
      ctx.fillStyle = rgba(h.color, 0.9); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.stroke();
    } else if (h.type === 'fan') {
      const warn = h.warn > 0;
      ctx.beginPath();
      ctx.moveTo(h.x, h.y);
      ctx.arc(h.x, h.y, h.radius, h.angle - h.spread / 2, h.angle + h.spread / 2);
      ctx.closePath();
      ctx.fillStyle = rgba(h.color, warn ? 0.12 : 0.34);
      ctx.fill();
      ctx.setLineDash(warn ? [8, 8] : []);
      ctx.strokeStyle = rgba(h.color, warn ? 0.7 : 1);
      ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
    } else if (h.type === 'zone') {
      const warn = h.warn > 0;
      ctx.beginPath(); ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
      ctx.fillStyle = rgba(h.color, warn ? 0.1 : 0.3); ctx.fill();
      ctx.setLineDash(warn ? [7, 7] : []);
      ctx.strokeStyle = rgba(h.color, 0.85); ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
      drawGlyph(ctx, warn ? '⚠' : '✹', h.x, h.y, 20, h.color);
    } else if (h.type === 'beam') {
      const ex = h.x + Math.cos(h.angle) * h.length;
      const ey = h.y + Math.sin(h.angle) * h.length;
      ctx.beginPath(); ctx.moveTo(h.x, h.y); ctx.lineTo(ex, ey);
      ctx.strokeStyle = rgba(h.color, 0.18); ctx.lineWidth = 26; ctx.stroke();
      ctx.strokeStyle = rgba(h.color, 0.9); ctx.lineWidth = 4; ctx.stroke();
    }
    ctx.restore();
  }

  for (const bl of b.bullets) {
    ctx.beginPath(); ctx.arc(bl.x, bl.y, bl.radius, 0, Math.PI * 2);
    ctx.fillStyle = rgba(bl.color, 0.95); ctx.fill();
  }

  // v2.9.0：敌人 / Boss 改为独立多边形造型；二阶段与蓄力用裂纹 / 警示角标代替圆圈。
  for (const e of b.enemies) {
    if (e.dead) continue;
    const facing = b.player.x < e.x ? 'left' : 'right';
    const opts = {
      flash: e.flash > 0, time: b.time, color: e.color,
      poison: (e.poisonMs || 0) > 0, stun: (e.stun || 0) > 0, facing,
      phase2: e.isBoss && b.bossPhase2
    };
    if (e.isBoss) drawBoss(ctx, bossArtId(e), e.x, e.y, e.radius, opts);
    else drawMonster(ctx, e.id, e.x, e.y, e.radius, opts);
    if (e.chargeState === 'warn') {
      // 三角警示 + 方向指示线，取代原虚线圆圈。
      ctx.save();
      const wy = e.y - e.radius - 20;
      ctx.beginPath(); ctx.moveTo(e.x, wy - 8); ctx.lineTo(e.x + 7, wy + 4); ctx.lineTo(e.x - 7, wy + 4); ctx.closePath();
      ctx.fillStyle = PALETTE.core; ctx.fill();
      ctx.font = 'bold 11px "Microsoft YaHei",sans-serif'; ctx.textAlign = 'center';
      ctx.fillStyle = PALETTE.core; ctx.fillText('!', e.x, wy + 3);
      ctx.restore();
    }
    drawBar(ctx, e.x - e.radius, e.y - e.radius - 12, e.radius * 2, 5, e.hp / e.maxHp, e.color);
  }

  for (const a of b.allies) drawAlly(ctx, a, b.time);

  const p = b.player;
  if (keys.has('Space')) {
    const target = nearestEnemy(b);
    if (target) {
      ctx.save(); ctx.setLineDash([5, 6]);
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(target.x, target.y);
      ctx.strokeStyle = rgba(PALETTE.core, 0.45); ctx.lineWidth = 1; ctx.stroke(); ctx.restore();
    }
  }
  drawPet(ctx, p.x, p.y, p.r, b.time, { aim: p.aim, blocking: isBlocking(), stealth: b.stealth, flash: p.flash || 0 });
  if (b.stealth > 0) {
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r + 8, 0, Math.PI * 2);
    ctx.fillStyle = '#0b1022';
    ctx.fill();
    ctx.restore();
    drawGlyph(ctx, '🌑', p.x, p.y - p.r - 26, 16, '#8a8fa3');
  }
  const w = equippedWeapon();
  if (w) drawGlyph(ctx, w.glyph, p.x + Math.cos(p.aim) * (p.r + 12), p.y + Math.sin(p.aim) * (p.r + 12), 18, PALETTE.core);
  drawEffects(ctx, b.effects);
  // 复古像素光标（鲜艳色反复渐变）
  drawCursor(ctx, b.time);

  const bannerNode = $('#dg-battle-banner');
  if (bannerNode) {
    if (b.bannerT > 0 && b.banner) { bannerNode.textContent = b.banner; bannerNode.classList.remove('dg-hidden'); }
    else bannerNode.classList.add('dg-hidden');
  }
}

/* ───────── 结算 ───────── */
function renderResult() {
  const r = lastResult;
  const title = $('#dg-result-title');
  const stats = $('#dg-result-stats');
  const drop = $('#dg-result-drop');
  if (!r) {
    setText(title, '探险结算');
    setText('#dg-result-sub', '还没有结算记录，先去副本传送点出发吧。');
    if (stats) stats.innerHTML = '';
    if (drop) drop.classList.add('dg-hidden');
    setText('#dg-result-interop', '');
    const carryEmpty = $('#dg-result-loot');
    if (carryEmpty) { carryEmpty.innerHTML = ''; carryEmpty.classList.add('dg-hidden'); }
    const achEmpty = $('#dg-result-achievements');
    if (achEmpty) { achEmpty.innerHTML = ''; achEmpty.classList.add('dg-hidden'); }
    return;
  }
  const m = mapDef(r.mapId);
  setText(title, r.cleared ? '通关！星核更近一步' : '探险结束');
  setText('#dg-result-sub', `${m ? m.name : ''} · 击杀 ${r.kills} · ${r.cleared ? '已清空全部房间' : '中途撤退 / 阵亡'}`);
  const rows = [
    ['击杀数', r.kills],
    ['经验', `+${r.exp}`],
    ['金币', `+${r.coins}`],
    ['材料', `+${r.materials}`],
    ['地牢等级', `Lv.${r.level}`],
    ['掉落武器', r.drop ? '1 件' : (r.dropConvertedCoins ? `背包已满 · 折算 +${r.dropConvertedCoins} 金币` : '无')]
  ];
  if (stats) stats.innerHTML = rows.map(([k, v]) => `<div><span>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`).join('');
  if (drop) {
    if (r.drop) { drop.innerHTML = `<h4>🎁 战利品</h4>${rewardHtml(r.drop)}`; drop.classList.remove('dg-hidden'); }
    else drop.classList.add('dg-hidden');
  }
  // v2.4.0：随身物品栏带出的战利品与新解锁成就
  const carry = $('#dg-result-loot');
  if (carry) {
    const loot = r.loot || {};
    const lines = [];
    if (Array.isArray(loot.weapons) && loot.weapons.length) lines.push(`⚔ 武器 ×${loot.weapons.length}`);
    if (loot.gems) lines.push(`💎 宝石 ×${loot.gems}`);
    if (loot.items) lines.push(`🎒 道具 ×${loot.items}（已入随行仓库）`);
    if (Array.isArray(loot.relics) && loot.relics.length) lines.push(`✦ 奇物 ×${loot.relics.length}（永久生效）`);
    if (Array.isArray(loot.books) && loot.books.length) lines.push(`📖 技能书 ×${loot.books.length}（已解锁）`);
    if (loot.dropped) lines.push(`⚠ 超出容量丢弃 ×${loot.dropped}`);
    // v3.6.2：主进程因背包满而「本该拿到却没拿到」的两类情况必须明示，不能静默吞掉。
    const notes = [];
    if (r.weaponEquipSkipped) notes.push('武器背包已满，本局换装未落盘：新武器仍在背包里，请回大厅丢弃一把旧武器后再换装。');
    if (r.dropConvertedCoins) notes.push(`通关掉落武器因背包已满改为折算 +${r.dropConvertedCoins} 金币（原有武器一件都没丢）。`);
    carry.innerHTML = `<h4>🎒 本局带出</h4><p>${lines.length ? lines.map(escapeHtml).join(' · ') : '本局没有带回物品'}</p>`
      + notes.map((n) => `<p class="dg-danger-text">⚠ ${escapeHtml(n)}</p>`).join('');
    carry.classList.remove('dg-hidden');
  }
  const achBox = $('#dg-result-achievements');
  if (achBox) {
    const unlocked = Array.isArray(r.achievements) ? r.achievements : [];
    achBox.innerHTML = unlocked.length
      ? `<h4>🏆 新成就</h4>${unlocked.map((a) => `<div class="dg-item"><span class="dg-item-glyph">🏆</span><div class="dg-item-info"><b>${escapeHtml(a.name)}</b><small>奖励：${escapeHtml(a.reward && a.reward.coins || 0)} 金币 + ${escapeHtml(a.reward && a.reward.materials || 0)} 材料</small></div></div>`).join('')}`
      : '';
    achBox.classList.toggle('dg-hidden', !unlocked.length);
  }
  const profileLevel = (r.profile && r.profile.level) || (profile && profile.level) || 1;
  setText('#dg-result-interop',
    `本次经验已由主进程回写桌宠养成档案（手机角色页 Lv.${profileLevel}），与签到 / 角色页同源；金币、材料与掉落只由主进程结算，渲染层不自行加资源。`);
}

/* ───────── 输入与主循环 ───────── */
function activeCanvas() {
  if (screen === 'hall') return $('#dg-hall-canvas');
  if (screen === 'tutorial') return $('#dg-tutorial-canvas');
  if (screen === 'battle') return $('#dg-battle-canvas');
  return null;
}
function setMouseFromEvent(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  mouse.x = (event.clientX - rect.left) * (canvas.width / rect.width);
  mouse.y = (event.clientY - rect.top) * (canvas.height / rect.height);
  mouse.seen = true;
}
function hallClickAt(x, y) {
  for (const p of hallPoints()) {
    if (dist(x, y, p.px, p.py) < TUNING.interactDist + 18) { openFacility(p.id); return; }
  }
}

function bindInput() {
  window.addEventListener('keydown', (event) => {
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code)) event.preventDefault();
    keys.add(event.code);
    if (event.repeat) return;
    if (event.code === 'Escape') { closeModal(); return; }
    if (event.code === 'KeyE' && screen === 'hall' && hallWorld) openFacility(hallWorld.near);
    if (event.code === 'KeyE' && screen === 'battle' && battle && !modalOpen() && !battle.finished) openRunInventory();
    // v3.6.2：靠近未处理的宝箱时按 F 主动重开（配合「稍后再来」）。
    if (event.code === 'KeyF' && screen === 'battle' && battle && !modalOpen() && !battle.finished) {
      const ch = battle.chest;
      const pl = battle.player;
      if (ch && !ch.opened && pl && dist(pl.x, pl.y, ch.x, ch.y) < TUNING.chestTouchDist + 40) {
        ch.needLeave = false;
        openChestModal(battle);
      }
    }
    if (event.code === 'KeyQ' && screen === 'battle' && battle && !modalOpen() && !battle.finished) castSkill(battle);
  });
  window.addEventListener('keyup', (event) => { keys.delete(event.code); });
  window.addEventListener('blur', () => { keys.clear(); mouse.left = false; mouse.right = false; });
  window.addEventListener('contextmenu', (event) => event.preventDefault());
  window.addEventListener('mousedown', (event) => {
    if (event.button === 2) { mouse.right = true; event.preventDefault(); }
    if (event.button !== 0) return;
    const canvas = activeCanvas();
    if (!canvas || event.target !== canvas) return;
    setMouseFromEvent(event, canvas);
    mouse.left = true;
    if (screen === 'hall') hallClickAt(mouse.x, mouse.y);
    else if (screen === 'battle' && battle && !battle.finished && !modalOpen()) {
      const p = battle.player;
      attack(battle, Math.atan2(mouse.y - p.y, mouse.x - p.x));
    } else if (screen === 'tutorial' && tutorialWorld && !tutorialWorld.completed) {
      const p = tutorialWorld.player;
      tutorialAttack(tutorialWorld, Math.atan2(mouse.y - p.y, mouse.x - p.x));
    }
  });
  window.addEventListener('mouseup', (event) => {
    if (event.button === 0) mouse.left = false;
    if (event.button === 2) mouse.right = false;
  });
  window.addEventListener('mousemove', (event) => {
    const canvas = activeCanvas();
    if (canvas) setMouseFromEvent(event, canvas);
  });
}

function bindUI() {
  const on = (selector, handler) => { const node = $(selector); if (node) node.addEventListener('click', handler); };
  on('#dg-load-retry', () => { void boot(); });
  on('#dg-story-next', () => storyNext());
  on('#dg-story-skip', () => { void finishStory(); });
  on('#dg-tutorial-back', () => { void finishTutorial(); });
  on('#dg-class-skip', () => { if (save && save.classId) enterHall(); else toast('请先选择一个职业'); });
  on('#dg-map-back', () => enterHall());
  on('#dg-btn-daily', () => { void doDaily(); });
  on('#dg-hall-daily', () => { void doDaily(); });
  on('#dg-btn-class', () => { if (screen === 'battle') requestRetreat(); else setScreen('class'); });
  on('#dg-btn-hall', () => { if (screen === 'battle') requestRetreat(); else enterHall(); });
  on('#dg-battle-quit', () => requestRetreat());
  on('#dg-result-hall', () => enterHall());
  on('#dg-result-again', () => { if (lastMapId) void chooseMap(lastMapId); });

  const classGrid = $('#dg-class-grid');
  if (classGrid) classGrid.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-dg-class]');
    if (btn) void pickClass(btn.dataset.dgClass);
  });
  const mapGrid = $('#dg-map-grid');
  if (mapGrid) mapGrid.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-dg-map]');
    if (btn && !btn.disabled) void chooseMap(btn.dataset.dgMap);
  });
  const modal = $('#dg-modal');
  if (modal) modal.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-dg-action]');
    if (btn) { void handleModalAction(btn.dataset.dgAction, btn); return; }
    if (event.target === modal) closeModal();
  });
}

function frame(ts) {
  const dt = Math.min(TUNING.frameMax, Math.max(0, ts - (lastTs || ts))) || 16;
  lastTs = ts;
  if (screen === 'loading') updateLoading(dt);
  else if (screen === 'hall') { updateHall(dt); drawHall(); }
  else if (screen === 'tutorial') { updateTutorial(dt); drawTutorial(); }
  else if (screen === 'battle') {
    updateBattle(dt);
    drawBattle();
    hudTick += dt;
    if (hudTick >= 90) { hudTick = 0; renderBattleHud(); }
  }
  requestAnimationFrame(frame);
}

bindInput();
bindUI();
void boot();
requestAnimationFrame(frame);

/* ───────── QA 钩子（真机冒烟用；goto 可绕过首次剧情 / 教程直接进大厅） ───────── */
window.__buddyDungeon = Object.freeze({
  screen: () => screen,
  state: () => stateSnapshot,
  catalog: () => (stateSnapshot ? stateSnapshot.catalog : null),
  goto: (id) => setScreen(id),
  battle: () => ({
    room: battle ? battle.room : 0,
    kills: battle ? battle.kills : 0,
    hp: battle ? battle.hp : 0,
    maxHp: battle ? battle.maxHp : 0,
    blocking: screen === 'battle' ? isBlocking() : false,
    bossHp: battle && battle.boss ? battle.boss.hp : 0,
    chest: battle && battle.chest ? { big: Boolean(battle.chest.big), opened: Boolean(battle.chest.opened), loot: Array.isArray(battle.chest.lootRoll) ? battle.chest.lootRoll.length : 0 } : null,
    lootSlots: battle ? battle.loot.length : 0,
    skillCd: battle ? battle.skillCdLeft || 0 : 0,
    allies: battle ? battle.allies.filter((a) => !a.dead).length : 0
  }),
  version: () => VERSION
});


/* v2.8.0 通用自绘标题栏接线：无框窗窗口控制复用 companion:action，零新增 IPC 通道。 */
(function bindUiWinbar() {
  if (typeof document.querySelector !== 'function') return; // 测试 harness / 旧环境降级
  const bar = document.querySelector('.ui-winbar');
  if (!bar || !window.buddyAPI || typeof window.buddyAPI.companionAction !== 'function') return;
  const target = bar.dataset.win || 'companion';
  const ctl = (action) => {
    try {
      const r = window.buddyAPI.companionAction(action, { target });
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch (_) { /* 测试 harness 无该能力时静默降级 */ }
  };
  bar.querySelector('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
  bar.querySelector('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
  bar.querySelector('.ui-win-close')?.addEventListener('click', () => window.close());
})();
