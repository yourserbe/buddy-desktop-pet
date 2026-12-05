/**
 * 雷霆战机（第一章 · 云层防线）
 *
 * 纪律：全部本地，零网络。存档、结算、宝箱、合成一律走主进程白名单 IPC；
 * 渲染层只消费主进程下发的存档与图鉴，不自行计算货币或改写存档。
 * 画面用 Canvas 程序化绘制，零外部素材。
 * v2.0.0：机型形态 / 机甲形态 / 科技准星拆到 ships.js，本文件只负责战斗与页面逻辑。
 */

import { drawShip, drawCrosshair } from './ships.js';

const API = window.buddyAPI;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/** ApiResult 解包（失败时 error.message 可读）。 */
async function unwrap(promise) {
  try {
    const result = await promise;
    if (!result || typeof result !== 'object') return { ok: false, error: { message: '无效响应' } };
    return result;
  } catch (error) {
    return { ok: false, error: { message: (error && error.message) || '操作失败' } };
  }
}

/** @type {object|null} 主进程下发的存档（含图鉴与规则） */
let save = null;
/** @type {object|null} 当前角色养成属性 */
let role = null;
/** @type {string} 当前屏幕 id */
let currentScreen = 'home';
/**
 * 当前难度（纯视图筛选条件，不入存档）。解锁与否由主进程 catalog / unlocks 判定，
 * 每次 applySave 都会校验，失效时自动回落到 normal。
 * @type {string}
 */
let currentDifficulty = 'normal';
/** @type {object|null} 战斗运行时状态 */
let battle = null;
/** @type {number|null} requestAnimationFrame 句柄 */
let rafId = null;
/** @type {string} 机库当前选中飞机 uid */
let selectedUid = '';
/** @type {object|null} 上次结算结果 */
let lastResult = null;
/** @type {object|null} 当前角色完整养成档案（签到 / 每日任务 / 属性点） */
let profile = null;
/** @type {object|null} 游戏账号形象（桌宠名字 / 外观） */
let account = null;
/** @type {number} 主进程时钟相对本机时钟的偏移（宝箱倒计时以主进程为准） */
let serverOffset = 0;
/** @type {Set<string>} 本次会话已看过的章节剧情（防异步落盘/对账覆盖导致重复弹） */
const storySeenLocal = new Set();
/** @type {boolean} 鼠标是否已锁定在战斗窗口内（Pointer Lock） */
let pointerLocked = false;

const canvas = $('#game-canvas');
const ctx = canvas ? canvas.getContext('2d') : null;
const homeCanvas = $('#home-canvas');
const homeCtx = homeCanvas ? homeCanvas.getContext('2d') : null;

/* ───────────────────── 通用 UI ───────────────────── */

let toastTimer = null;
function toast(text) {
  const node = $('#toast');
  if (!node) return;
  node.textContent = String(text || '');
  node.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('is-show'), 2600);
}

/** 各屏幕的渲染函数表（进入页面时先渲染缓存，再向主进程对账后重绘）。 */
const SCREEN_RENDERERS = {
  home: () => { renderHome(); drawHomeShip(); },
  levels: () => renderLevels(),
  profile: () => renderProfile(),
  hangar: () => renderHangar(),
  shop: () => renderShop(),
  quests: () => renderQuests(),
  endless: () => renderEndless(),
  dungeons: () => renderDungeons(),
  codex: () => renderCodex()
};

function showScreen(id) {
  currentScreen = id;
  for (const screen of $$('.screen')) screen.classList.toggle('is-active', screen.id === `screen-${id}`);
  // 离开战斗：停帧、解除鼠标锁定、收起 Boss 血条，恢复正常指针行为。
  if (id !== 'battle') {
    stopBattle();
    unlockPointer();
    hideBossHealth();
  }
  if (SCREEN_RENDERERS[id]) SCREEN_RENDERERS[id]();
  // 进入常驻页面时和主进程对一次账：结算 / 另一窗口 / 后台任务都可能改过存档，
  // 只靠内存缓存会让宝箱数量、金币显示过期。
  if (id !== 'battle') void syncSave(id);
}

/**
 * 拉取最新存档并重绘当前页面（页面已被切走则丢弃结果）。
 * @param {string} screenId 发起刷新的页面 id
 * @returns {Promise<void>} 无
 */
async function syncSave(screenId) {
  const result = await unwrap(API.gameState());
  if (!result.ok || !result.data || currentScreen !== screenId) return;
  applySave(result.data);
  if (SCREEN_RENDERERS[screenId]) SCREEN_RENDERERS[screenId]();
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** @returns {object} 主进程下发的难度规则表（坏数据回落空表） */
function catalogDifficulties() {
  return (save && save.catalog && save.catalog.difficulty) || {};
}

/** @param {string} diff 难度键 @returns {boolean} 该档是否已解锁 */
function difficultyUnlocked(diff) {
  if (diff === 'normal') return true;
  if (!save || !save.unlocks) return false;
  return Boolean(save.unlocks[diff]);
}

/**
 * 战斗难度校验：只接受 catalog 中已解锁的档位，否则回落普通，避免绕过主进程解锁。
 * @param {string} value 传入难度
 * @returns {string} 合法难度
 */
function resolveBattleDifficulty(value) {
  const defs = catalogDifficulties();
  return Object.prototype.hasOwnProperty.call(defs, value) && difficultyUnlocked(value) ? value : 'normal';
}

/** @returns {object} 当前难度档的关卡进度表 */
function levelRecords() {
  if (!save) return {};
  const buckets = save.levelsByDifficulty || {};
  return buckets[currentDifficulty] || save.levels || {};
}

/** @param {string} id 关卡 id @returns {object} 当前难度档的关卡记录 */
function levelProgress(id) {
  return levelRecords()[id] || { cleared: false, stars: 0, best: 0 };
}

/**
 * 战神绘制参数：把 wargod 等级与融合机甲 id 透传给 ships.js。
 * @param {string} id 机型 id
 * @param {object} [opts] 原绘制选项
 * @returns {object} 增强后的绘制选项
 */
function shipDrawOptions(id, opts = {}) {
  if (id !== 'mech-wargod' || !save) return opts;
  return { ...opts, wargodLevel: (save.wargod && save.wargod.level) || 1, fused: (save.wargod && save.wargod.fused) || [] };
}

/** @returns {object|null} 当前出战飞机实例 */
function selectedPlane() {
  if (!save) return null;
  return save.planes.find((p) => p.uid === save.selectedUid) || save.planes[0] || null;
}

/** @returns {object} 图鉴定义 */
function planeDef(plane) {
  if (!plane || !save) return { name: '未知战机', rarity: 'R', atk: 10, hp: 100, speed: 5, color: '#6cc6ff' };
  const catalog = save.catalog;
  return catalog.planes[plane.id] || catalog.mechs[plane.id] || { name: plane.id, rarity: 'R', atk: 10, hp: 100, speed: 5, color: '#6cc6ff' };
}

/**
 * 计算飞机最终属性：等级成长 + 配件 + 角色四维属性。
 * @param {object} plane 飞机实例
 * @returns {{atk:number, hp:number, speed:number, coinBonus:number, crit:number}}
 */
function computeStats(plane) {
  const def = planeDef(plane);
  const isMech = def.rarity === 'MECH';
  const level = plane.level;
  let atk = def.atk * (1 + (level - 1) * (isMech ? 0.16 : 0.25));
  let hp = def.hp * (1 + (level - 1) * (isMech ? 0.14 : 0.2));
  let speed = def.speed;
  const parts = save ? save.catalog.parts : {};
  const partLevels = (save && save.partLevels) || {};
  for (const id of plane.parts || []) {
    const part = parts[id];
    if (!part) continue;
    // 配件升级：每级 +50% 基础加成（Lv.5 时为 3 倍）。
    const mul = 1 + Math.max(0, (Number(partLevels[id]) || 1) - 1) * 0.5;
    if (part.type === 'atk') atk += part.value * mul;
    if (part.type === 'hp') hp += part.value * mul;
    if (part.type === 'speed') speed += part.value * mul;
  }
  const attrs = (role && role.attrs) || {};
  atk *= 1 + (attrs.power || 0) * 0.05;
  hp *= 1 + (attrs.agility || 0) * 0.04;
  speed += (attrs.wisdom || 0) * 0.08;
  return {
    atk: Math.round(atk),
    hp: Math.round(hp),
    speed: Math.round(speed * 10) / 10,
    coinBonus: 1 + (attrs.charm || 0) * 0.05,
    crit: Math.min(0.5, (attrs.wisdom || 0) * 0.02)
  };
}

function renderWallet() {
  if (!save) return;
  const coins = $('#wallet-coins');
  const gems = $('#wallet-gems');
  const roleNode = $('#wallet-role');
  const expNode = $('#wallet-exp');
  if (coins) coins.textContent = String(save.coins);
  if (gems) gems.textContent = String(save.diamonds);
  if (expNode) expNode.textContent = String(save.upgradeExp || 0);
  if (roleNode) roleNode.textContent = role ? `Lv.${role.level}` : 'Lv.1';
}

function applySave(data) {
  save = data;
  role = data.role || role;
  account = data.account || account;
  profile = data.profile || profile;
  if (Number.isFinite(Number(data.serverNow))) serverOffset = Number(data.serverNow) - Date.now();
  // 本地已读优先：markStory 与 gameState 是两条异步链，先看完再被旧快照覆盖会重复弹剧情。
  if (save.story && Array.isArray(save.story.chapters)) {
    for (const id of storySeenLocal) if (!save.story.chapters.includes(id)) save.story.chapters.push(id);
  }
  if (!save.planes.some((p) => p.uid === save.selectedUid)) {
    save.selectedUid = save.planes[0] ? save.planes[0].uid : '';
  }
  if (!selectedUid || !save.planes.some((p) => p.uid === selectedUid)) {
    selectedUid = save.selectedUid;
  }
  // 当前档失效（例如存档来自另一窗口且战神被重置）时静默回落到普通。
  if (!Object.prototype.hasOwnProperty.call(catalogDifficulties(), currentDifficulty)
    || !difficultyUnlocked(currentDifficulty)) currentDifficulty = 'normal';
  renderWallet();
}

/* ───────────────────── 主菜单 ───────────────────── */

function renderHome() {
  if (!save) return;
  const plane = selectedPlane();
  const def = planeDef(plane);
  const node = $('#home-plane');
  if (node) node.textContent = `${def.name} Lv.${plane ? plane.level : 1}`;
  const chapters = save.catalog.chapters;
  const total = chapters.reduce((sum, ch) => sum + ch.levels.length, 0);
  const cleared = chapters.reduce((sum, ch) => sum + ch.levels.filter((lv) => save.levels[lv.id] && save.levels[lv.id].cleared).length, 0);
  // 当前章节 = 第一处还有未通关关卡的章节；全部通关则停在最后一章。
  const current = chapters.find((ch) => ch.levels.some((lv) => !(save.levels[lv.id] && save.levels[lv.id].cleared)))
    || chapters[chapters.length - 1];
  const sub = $('#home-sub');
  if (sub && current) sub.textContent = current.name;
  const progress = $('#home-progress');
  if (progress) progress.textContent = `已通关 ${cleared} / ${total} 关 · ${current ? current.subtitle : ''}`;
  // 主菜单直接把存放栏数量显示出来，通关宝箱不再「找不到」。
  const chestNode = $('#home-chest-count');
  if (chestNode) {
    const count = Array.isArray(save.chests) ? save.chests.length : 0;
    chestNode.textContent = `${count}/${chestSlots()}`;
  }
  // 可领取任务红点：主线 + 日常一起算。
  const badge = $('#home-quests-badge');
  if (badge) {
    const ready = claimableQuestCount();
    badge.textContent = String(ready);
    badge.classList.toggle('is-hidden', ready <= 0);
  }
}

/**
 * 统计当前可领取的任务数（主线需按顺序，故只看第一条未领取且达标的）。
 * @returns {number} 可领取数量
 */
function claimableQuestCount() {
  if (!save || !save.quests) return 0;
  const defs = save.catalog.quests;
  let count = 0;
  const mainClaimed = save.quests.main.claimed || [];
  const mainDef = defs.main.find((q) => !mainClaimed.includes(q.id));
  if (mainDef && (Number(save.quests.main.progress[mainDef.type]) || 0) >= mainDef.count) count += 1;
  for (const q of defs.daily) {
    if ((save.quests.daily.claimed || []).includes(q.id)) continue;
    if ((Number(save.quests.daily.progress[q.type]) || 0) >= q.count) count += 1;
  }
  return count;
}

/** 主菜单的程序化战机展示动画。 */
function drawHomeShip() {
  if (!homeCtx) return;
  const c = homeCtx;
  const w = homeCanvas.width;
  const h = homeCanvas.height;
  c.clearRect(0, 0, w, h);
  // 星空
  for (let i = 0; i < 40; i += 1) {
    const x = (i * 73) % w;
    const y = (i * 41 + Date.now() / 90) % h;
    c.fillStyle = `rgba(150,200,255,${0.2 + (i % 5) * 0.12})`;
    c.fillRect(x, y, 2, 2);
  }
  const plane = selectedPlane();
  const def = planeDef(plane);
  const cx = w / 2;
  const cy = h / 2 + Math.sin(Date.now() / 500) * 5;
  // 机身下方一圈扫描光环，衬托当前出战机型。
  c.save();
  c.translate(cx, cy + 62);
  c.strokeStyle = def.color;
  c.globalAlpha = 0.35;
  c.lineWidth = 1;
  c.beginPath(); c.ellipse(0, 0, 46, 8, 0, 0, Math.PI * 2); c.stroke();
  c.restore();
  c.save();
  c.translate(cx, cy);
  const shipId = plane ? plane.id : 'r-falcon';
  drawShip(c, shipId, shipDrawOptions(shipId, {
    scale: 1.85, time: Date.now(), color: def.color, accent: def.accent
  }));
  c.restore();
  if (currentScreen === 'home') requestAnimationFrame(drawHomeShip);
}

/* ───────────────────── 关卡选择 ───────────────────── */

/**
 * 难度分段控件：锁定档保留点击能力（aria-disabled 而非 disabled），
 * 由事件委托弹 catalog.unlockHints 中主进程下发的逐字文案。
 */
function renderDifficultyBar() {
  const bar = $('#difficulty-bar');
  if (!bar || !save) return;
  const defs = catalogDifficulties();
  bar.innerHTML = ['normal', 'hard', 'hero'].map((diff) => {
    const def = defs[diff];
    if (!def) return '';
    const unlocked = difficultyUnlocked(diff);
    const active = diff === currentDifficulty;
    return `<button class="difficulty-btn${active ? ' is-active' : ''}${unlocked ? '' : ' is-locked'}"
      type="button" role="tab" data-difficulty="${diff}"
      aria-selected="${active ? 'true' : 'false'}" aria-disabled="${unlocked ? 'false' : 'true'}">
      ${unlocked ? '' : '<span class="difficulty-lock">🔒</span>'}
      <b>${escapeHtml(def.label)}</b>
      <small>${unlocked ? `奖励 ×${def.rewardMul}` : '未解锁'}</small>
    </button>`;
  }).join('');
}

function renderLevels() {
  const list = $('#level-list');
  if (!list || !save) return;
  renderDifficultyBar();
  const chapters = save.catalog.chapters;
  const records = levelRecords();
  const mul = Number((catalogDifficulties()[currentDifficulty] || {}).rewardMul) || 1;
  // 解锁按「全章节扁平顺序」判断：上一关通关才解锁下一关，跨章节同样生效。
  const flat = chapters.flatMap((ch) => ch.levels);
  list.innerHTML = chapters.map((ch) => {
    const cleared = ch.levels.filter((lv) => records[lv.id] && records[lv.id].cleared).length;
    const firstIndex = flat.findIndex((lv) => lv.id === ch.levels[0].id);
    const before = firstIndex > 0 ? flat[firstIndex - 1] : null;
    const chLocked = Boolean(before) && !(records[before.id] && records[before.id].cleared);
    const cards = ch.levels.map((lv) => {
      const index = flat.findIndex((item) => item.id === lv.id);
      const prev = index > 0 ? flat[index - 1] : null;
      const locked = Boolean(prev) && !(records[prev.id] && records[prev.id].cleared);
      const progress = records[lv.id] || { cleared: false, stars: 0 };
      return `<button class="level-card${locked ? ' is-locked' : ''}${lv.boss ? ' boss' : ''}" type="button"
                      data-level="${lv.id}" aria-disabled="${locked ? 'true' : 'false'}">
        <span class="level-no">${lv.id}</span>
        <span class="level-name">${escapeHtml(lv.name)}</span>
        <span class="level-stars">${'★'.repeat(progress.stars)}${'☆'.repeat(3 - progress.stars)}</span>
        <span class="level-meta">${lv.boss ? '⚠ BOSS 关 · ' : ''}${lv.waves} 波 · 金币 ${Math.round(lv.coins * mul)}${lv.diamonds ? ` · 钻石 ${Math.round(lv.diamonds * mul)}` : ''}</span>
        ${locked ? '<span class="level-lock">🔒</span>' : ''}
      </button>`;
    }).join('');
    return `<div class="chapter-head${chLocked ? ' is-locked' : ''}">
      <div><b>${escapeHtml(ch.name)}</b> <span class="muted">${cleared} / ${ch.levels.length} 关${chLocked ? ' · 通关上一章解锁' : ''}</span></div>
      <button class="back-btn" type="button" data-story="${ch.id}" aria-disabled="${chLocked ? 'true' : 'false'}">📖 剧情</button>
    </div>
    <div class="level-grid">${cards}</div>`;
  }).join('');
}

/* ───────────────────── 飞机图鉴 ───────────────────── */

/** 未获得机型的获取引导：按稀有度给一句最短提示。 */
const CODEX_HINTS = Object.freeze({
  R: '普通宝箱 / 青铜通关宝箱',
  SR: '普通宝箱 / 白银以上通关宝箱',
  SSR: '高级宝箱 / 黄金以上通关宝箱',
  UR: '高级宝箱 / 钻石以上通关宝箱',
  MECH: '两架不同的满级战机合成'
});

/**
 * 渲染飞机图鉴：全部机型都列出来，未获得的用黑色剪影 + 锁标记。
 * 「获得」以主进程下发的 codex（曾获得）为准，合成消耗掉的机型不会变回未获得。
 */
function renderCodex() {
  const grid = $('#codex-grid');
  if (!grid || !save) return;
  const owned = new Set(Array.isArray(save.codex) ? save.codex : []);
  const all = [];
  for (const [id, def] of Object.entries(save.catalog.planes)) all.push({ id, def });
  for (const [id, def] of Object.entries(save.catalog.mechs)) all.push({ id, def });
  const got = all.filter((item) => owned.has(item.id)).length;
  const total = all.length || 1;
  const summary = $('#codex-summary');
  if (summary) {
    summary.innerHTML = `<span>已收集 <b>${got}</b> / ${total}</span>
      <div class="codex-bar"><i style="width:${Math.round((got / total) * 100)}%"></i></div>
      <span>机库在役 <b>${save.planes.length}</b> 架</span>`;
  }
  grid.innerHTML = all.map(({ id, def }) => {
    const has = owned.has(id);
    const items = save.planes.filter((item) => item.id === id);
    const best = items.reduce((max, item) => Math.max(max, item.level), 0);
    const fuse = def.fuse ? `<br />融合：${escapeHtml(def.fuse)}` : '';
    return `<div class="codex-card ${has ? 'is-owned' : 'is-locked'}">
      <div class="codex-avatar">
        <canvas class="codex-ship" width="72" height="72" data-ship="${id}" data-locked="${has ? 0 : 1}"></canvas>
        ${has ? '' : '<span class="codex-lock">🔒</span>'}
      </div>
      <div class="codex-name">${escapeHtml(def.name)} <span class="rarity r-${def.rarity}">${def.rarity}</span></div>
      <div class="codex-stats">攻 ${def.atk} · 血 ${def.hp} · 速 ${def.speed}<br />${escapeHtml(def.desc)}</div>
      <div class="codex-trait">${escapeHtml(def.trait || '形态特性待解锁')}${fuse}</div>
      <div class="codex-own">${has ? `已获得${best ? ` · Lv.${best}` : ''}${items.length > 1 ? ` · ${items.length} 架` : ''}` : '未获得'}</div>
      ${has ? '' : `<div class="codex-hint">获取：${CODEX_HINTS[def.rarity] || '开宝箱获得'}</div>`}
    </div>`;
  }).join('');
  // 图鉴缩略图用同一套形态绘制器，未获得画成黑色剪影；循环让变后掠翼 / 星环动起来。
  if (codexRaf !== null) cancelAnimationFrame(codexRaf);
  drawCodexShips();
}

/** @type {number|null} 图鉴缩略图的动画帧句柄 */
let codexRaf = null;

/** 逐帧重绘图鉴里所有机型的 Canvas 缩略图（只在图鉴页运行）。 */
function drawCodexShips() {
  codexRaf = null;
  if (!save || currentScreen !== 'codex') return;
  const t = Date.now();
  for (const node of $$('.codex-ship')) {
    const c = node.getContext && node.getContext('2d');
    if (!c) continue;
    const id = node.dataset.ship;
    const def = save.catalog.planes[id] || save.catalog.mechs[id];
    if (!def) continue;
    c.clearRect(0, 0, 72, 72);
    c.save();
    // 机甲含头冠 / 脚部推进焰的真实纵向包围盒比战机大，需单独收紧并上移。
    const isMech = def.rarity === 'MECH';
    c.translate(36, isMech ? 35 : 38);
    drawShip(c, id, shipDrawOptions(id, {
      scale: isMech ? 0.66 : 1.12, time: t, color: def.color, accent: def.accent,
      locked: node.dataset.locked === '1'
    }));
    c.restore();
  }
  codexRaf = requestAnimationFrame(drawCodexShips);
}

/**
 * 机库列表里的小尺寸形态预览（静态一帧即可，避免每架飞机都开 rAF）。
 * @param {string} selector canvas 选择器
 * @param {number} size canvas 边长
 */
function drawMiniShips(selector, size) {
  if (!save) return;
  for (const node of $$(selector)) {
    const c = node.getContext && node.getContext('2d');
    if (!c) continue;
    const id = node.dataset.ship;
    const def = save.catalog.planes[id] || save.catalog.mechs[id];
    if (!def) continue;
    c.clearRect(0, 0, size, size);
    c.save();
    const isMech = def.rarity === 'MECH';
    c.translate(size / 2, isMech ? size / 2 - 1 : size / 2 + 1);
    drawShip(c, id, shipDrawOptions(id, {
      scale: isMech ? size / 106 : size / 62,
      time: Date.now(), color: def.color, accent: def.accent
    }));
    c.restore();
  }
}

/* ───────────────────── 机库 ───────────────────── */

function renderHangar() {
  if (!save) return;
  const list = $('#plane-list');
  const count = $('#hangar-count');
  const partList = $('#part-list');
  if (count) count.textContent = `共 ${save.planes.length} 架 · 星尘 ${save.stardust || 0}`;
  if (list) {
    list.innerHTML = save.planes.map((plane) => {
      const def = planeDef(plane);
      const used = plane.uid === save.selectedUid;
      return `<div class="plane-card${plane.uid === selectedUid ? ' is-selected' : ''}" data-uid="${plane.uid}">
        <div class="plane-avatar"><canvas class="plane-ship" width="42" height="42" data-ship="${plane.id}"></canvas></div>
        <div class="plane-info"><b>${escapeHtml(def.name)} <span class="rarity r-${def.rarity}">${def.rarity}</span></b>
          <small>攻 ${def.atk} · 血 ${def.hp} · 速 ${def.speed}${plane.parts.length ? ` · 配件 ${plane.parts.length}` : ''}</small></div>
        <span class="lv-tag">Lv.${plane.level}</span>
        <div class="plane-actions">
          <button class="action-btn" type="button" data-equip="${plane.uid}" ${used ? 'disabled' : ''}>${used ? '出战中' : '出战'}</button>
          <button class="action-btn danger" type="button" data-smelt="${plane.uid}" ${used || def.rarity === 'MECH' ? 'disabled' : ''}>熔炼</button>
          <button class="action-btn" type="button" data-refine="${plane.uid}" ${def.rarity === 'MECH' || plane.level >= (save.rules.planeMaxLevel || 6) ? 'disabled' : ''}>精炼</button>
        </div>
      </div>`;
    }).join('');
    drawMiniShips('.plane-ship', 42);
  }
  // 合成下拉
  const options = save.planes.map((p) => {
    const def = planeDef(p);
    return `<option value="${p.uid}">${escapeHtml(def.name)} Lv.${p.level} (${p.uid})</option>`;
  }).join('');
  for (const id of ['#synth-a', '#synth-b', '#mech-material']) {
    const select = $(id);
    if (select) select.innerHTML = options;
  }
  // 选中详情
  const detail = $('#selected-plane');
  const plane = save.planes.find((p) => p.uid === selectedUid);
  if (detail) {
    if (!plane) {
      detail.textContent = '点左侧战机查看详情';
    } else {
      const def = planeDef(plane);
      const stats = computeStats(plane);
      const partNames = plane.parts.map((id) => {
        const part = save.catalog.parts[id];
        return `<button type="button" data-unequip="${id}" title="点击卸下">${part ? part.name : id} ✕</button>`;
      }).join(' ') || '<span class="muted">未装配配件</span>';
      detail.innerHTML = `<b>${escapeHtml(def.name)}</b> <span class="rarity r-${def.rarity}">${def.rarity}</span> Lv.${plane.level}
        <div class="muted">最终属性：攻 ${stats.atk} · 血 ${stats.hp} · 速 ${stats.speed} · 暴击 ${Math.round(stats.crit * 100)}%</div>
        <div class="muted">配件槽（${plane.parts.length}/${save.rules.partSlots}）：${partNames}</div>`;
    }
  }
  renderUpgradeBox();
  renderWargodPanel();
  if (partList) {
    const entries = Object.entries(save.parts).filter(([, n]) => n > 0);
    partList.innerHTML = entries.length
      ? entries.map(([id, n]) => {
        const part = save.catalog.parts[id];
        const lv = (save.partLevels && save.partLevels[id]) || 1;
        return `<div class="part-card"><span class="rarity r-${part.rarity}">${part.rarity}</span>
          <b>${escapeHtml(part.name)} <span class="muted">Lv.${lv}</span></b><span class="muted">${escapeHtml(part.desc)}</span>
          <span class="count">×${n}</span>
          <button type="button" data-part="${id}">装配</button></div>`;
      }).join('')
      : '<p class="empty-note">暂无配件，开宝箱可获得。</p>';
  }
}

/**
 * 改装面板：战机升级 + 配件升级，统一显示「改装经验 + 金币」消耗。
 * 具体数值以主进程为准，这里只按同一公式预览。
 */
function renderUpgradeBox() {
  const box = $('#upgrade-box');
  if (!box || !save) return;
  const rules = (save.catalog && save.catalog.upgrade) || { plane: { expBase: 60, coinBase: 120 }, part: { expBase: 50, coinBase: 100, maxLevel: 5 } };
  const rows = [];
  const plane = save.planes.find((p) => p.uid === selectedUid);
  if (plane) {
    const def = planeDef(plane);
    const max = def.rarity === 'MECH' ? save.rules.mechMaxLevel : save.rules.planeMaxLevel;
    const cost = { exp: rules.plane.expBase * plane.level, coins: rules.plane.coinBase * plane.level };
    const full = plane.level >= max;
    rows.push(`<div class="upgrade-row">
      <div><b>${escapeHtml(def.name)}</b> Lv.${plane.level}${full ? ' · 已满级' : ` → Lv.${plane.level + 1}`}</div>
      <small>${full ? '无需继续升级' : `🧪 ${cost.exp} · ◈ ${cost.coins}`}</small>
      <button type="button" data-upgrade-plane="${plane.uid}" ${full ? 'disabled' : ''}>${full ? '满级' : '升级'}</button>
    </div>`);
    // 精炼升级：星尘 + 金币，与改装并存的第三条成长路径（消耗由 catalog.smelt 下发）。
    const smeltCfg = save.catalog.smelt;
    const refineMax = smeltCfg ? smeltCfg.refine.maxLevel : save.rules.planeMaxLevel;
    if (smeltCfg && def.rarity !== 'MECH' && plane.level < refineMax) {
      const dust = smeltCfg.refine.stardustPerLevel * plane.level;
      const coins = smeltCfg.refine.coinsPerLevel * plane.level;
      rows.push(`<div class="upgrade-row refine-row">
        <div><b>${escapeHtml(def.name)}</b> 精炼 Lv.${plane.level} → Lv.${plane.level + 1}</div>
        <small>✦ ${dust} 星尘 · ◈ ${coins}</small>
        <button type="button" data-refine-plane="${plane.uid}">精炼</button>
      </div>`);
    }
  }
  const parts = Object.entries(save.parts).filter(([, n]) => n > 0);
  for (const [id] of parts) {
    const part = save.catalog.parts[id];
    const lv = (save.partLevels && save.partLevels[id]) || 1;
    const max = rules.part.maxLevel || 5;
    const cost = { exp: rules.part.expBase * lv, coins: rules.part.coinBase * lv };
    const full = lv >= max;
    rows.push(`<div class="upgrade-row">
      <div><b>${escapeHtml(part ? part.name : id)}</b> Lv.${lv}${full ? ' · 已满级' : ` → Lv.${lv + 1}`}</div>
      <small>${full ? '无需继续升级' : `🧪 ${cost.exp} · ◈ ${cost.coins}`}</small>
      <button type="button" data-upgrade-part="${id}" ${full ? 'disabled' : ''}>${full ? '满级' : '升级'}</button>
    </div>`);
  }
  box.innerHTML = rows.length ? rows.join('') : '<p class="muted">暂无可用配件，开宝箱可获得。</p>';
}

/* ───────────────────── 商店 ───────────────────── */

function renderShop() {
  if (!save) return;
  for (const btn of $$('#screen-shop .buy-btn')) {
    const box = save.catalog.boxes[btn.dataset.box];
    if (!box) { btn.disabled = true; continue; }
    const count = Number(btn.dataset.count) === 10 ? 10 : 1;
    const cost = count * ((btn.dataset.currency === 'coin') ? box.coinCost : box.diamondCost);
    const balance = btn.dataset.currency === 'coin' ? save.coins : save.diamonds;
    btn.disabled = !cost || balance < cost;
    btn.textContent = `${count === 10 ? '十连抽 ×10' : '单抽 ×1'} · ${btn.dataset.currency === 'coin' ? '◈' : '◆'}${cost}`;
  }
}

/** @type {string} 概率弹层当前选中的宝箱 */
let oddsBoxId = 'normal';

/**
 * 奖池概率弹层：稀有度概率 / 单机型概率 / 配件概率全部由 catalog.boxes 派生，
 * 渲染层零硬编码概率数字（PRD §4.2）。
 * @param {string} [boxId] 宝箱 id
 * @returns {void}
 */
function renderOddsModal(boxId) {
  if (!save) return;
  const boxes = (save.catalog && save.catalog.boxes) || {};
  const copy = (save.catalog && save.catalog.oddsCopy) || {};
  if (boxes[boxId]) oddsBoxId = boxId;
  const tabs = $('#odds-tabs');
  const body = $('#odds-body');
  const title = $('#odds-title');
  const note = $('#odds-note');
  if (title) title.textContent = copy.title || '奖池概率';
  if (note) note.textContent = [copy.duplicate, copy.note].filter(Boolean).join(' ');
  if (tabs) {
    tabs.innerHTML = Object.entries(boxes).map(([id, box]) =>
      `<button class="odds-tab${id === oddsBoxId ? ' is-active' : ''}" type="button" data-odds-box="${id}">${escapeHtml(box.name || id)}</button>`
    ).join('');
  }
  if (!body) return;
  const box = boxes[oddsBoxId] || Object.values(boxes)[0];
  if (!box) return;
  const price = box.coinCost ? `◈ ${box.coinCost} 金币` : `◆ ${box.diamondCost} 钻石`;
  const rarityRows = Object.entries(box.weights || {}).map(([rarity, weight]) => {
    const pct = (Number(weight) || 0) / 100;
    const pool = Object.entries(save.catalog.planes).filter(([, def]) => def.rarity === rarity);
    const names = pool.map(([id, def]) => {
      const single = pool.length ? pct * (1 - box.partChance) / pool.length : 0;
      return `${escapeHtml(def.name)} ${(single * 100).toFixed(1)}%`;
    }).join(' / ') || '—';
    return `<div class="odds-row">
      <div class="odds-row-head"><b class="r-${rarity}">${rarity}</b><span>${(pct * 100).toFixed(1)}%</span></div>
      <div class="odds-bar"><i style="width:${Math.min(100, pct * 100).toFixed(1)}%"></i></div>
      <small>${copy.singleLabel || '单机型概率'}：${names}</small>
    </div>`;
  }).join('');
  body.innerHTML = `<p class="odds-price">${escapeHtml(box.name || oddsBoxId)} · ${price}</p>${rarityRows}
    <p class="odds-part">${copy.partLabel || '配件概率'}：<b>${((Number(box.partChance) || 0) * 100).toFixed(1)}%</b></p>`;
}

/** 十连结果弹层：10 张卡一次展示，遍历顺序与抽取顺序一致。 */
function showBox10Result(rewards) {
  const grid = $('#box10-grid');
  if (!grid) return;
  grid.innerHTML = (Array.isArray(rewards) ? rewards : []).map((r, index) => {
    const rarity = /^[A-Z]{1,4}$/.test(r.rarity || '') ? r.rarity : 'R';
    return `<div class="box10-card">
      <span class="box10-seq">${index + 1}</span>
      <span class="box10-icon">${r.kind === 'part' ? '🔧' : '✈'}</span>
      <b>${escapeHtml(r.name || '奖励')}</b>
      <span class="rarity r-${rarity}">${rarity}</span>
      <small>${r.duplicate ? `重复 → Lv.${r.level}` : (r.kind === 'part' ? '配件 ×1' : '新战机 Lv.1')}</small>
    </div>`;
  }).join('');
  setModal('#box10-modal', true);
}

/**
 * 熔炼二次确认：展示值由 catalog.smelt 按稀有度×等级算出，仅作预览，权威在主进程。
 * @param {object} plane 待熔炼飞机实例
 * @returns {void}
 */
function showSmeltConfirm(plane) {
  const detail = $('#smelt-detail');
  if (!detail || !save || !plane) return;
  const def = planeDef(plane);
  const cfg = save.catalog.smelt;
  const base = (cfg && cfg.base && cfg.base[def.rarity]) || { stardust: 0, coins: 0 };
  const factor = 1 + (cfg ? cfg.levelFactor : 0) * (plane.level - 1);
  const dust = Math.floor(base.stardust * factor);
  const coins = Math.floor(base.coins * factor);
  detail.textContent = `熔炼「${def.name} Lv.${plane.level}」→ 星尘 +${dust} / 金币 +${coins}${plane.parts.length ? `，配件 ${plane.parts.length} 件退回库存` : ''}？`;
  detail.dataset.uid = plane.uid;
  setModal('#smelt-modal', true);
}

/** 战神面板：Lv.0/3 三段进度 + 满级机甲合成入口，解锁文案由 catalog 下发。 */
function renderWargodPanel() {
  const panel = $('#wargod-panel');
  if (!panel || !save) return;
  const wg = save.wargod || { level: 0, fused: [] };
  const unlocked = Boolean(save.unlocks && save.unlocks.hard);
  const segmented = [1, 2, 3].map((n) => `<i class="${wg.level >= n ? 'is-on' : ''}"></i>`).join('');
  const mechs = save.planes.filter((p) => p.id !== 'mech-wargod' && save.catalog.mechs[p.id]);
  const options = mechs.map((p) => {
    const def = planeDef(p);
    return `<option value="${p.uid}">${escapeHtml(def.name)} Lv.${p.level}${p.level >= (save.rules.mechMaxLevel || 10) ? ' ✓' : ''}</option>`;
  }).join('');
  const controls = unlocked && wg.level < 3
    ? `<label>主 A <select id="wargod-a">${options}</select></label>
       <label>副 B <select id="wargod-b">${options}</select></label>
       <button id="btn-synth-wargod" class="action-btn" type="button">2 台满级机甲合成 → Lv.${wg.level + 1}</button>`
    : `<p class="muted">${escapeHtml(unlocked ? '战神机甲已满级 Lv.3' : ((save.catalog.unlockHints || {}).wargod || ''))}</p>`;
  panel.innerHTML = `<h3>战神机甲 <span class="muted">Lv.${wg.level}/3</span></h3>
    <div class="wargod-progress">${segmented}</div>
    <div class="muted">已融合：${(wg.fused || []).map((id) => escapeHtml((save.catalog.mechs[id] || {}).name || id)).join(' + ') || '—'}</div>
    ${controls}`;
}

/** 统一控制开箱弹层显隐：class 与 inline style 双保险，避免样式表异常时卡死。 */
function setBoxModal(visible) {
  const modal = $('#box-modal');
  if (!modal) return;
  modal.classList.toggle('is-hidden', !visible);
  modal.style.display = visible ? '' : 'none';
}

function showBoxReward(reward) {
  const modal = $('#box-modal');
  const icon = $('#box-reward-icon');
  const name = $('#box-reward-name');
  const detail = $('#box-reward-detail');
  if (!modal) return;
  const r = reward && typeof reward === 'object' ? reward : {};
  if (icon) icon.textContent = r.kind === 'plane' ? '✈' : '🔧';
  const rarity = /^[A-Z]{1,4}$/.test(r.rarity || '') ? r.rarity : 'R';
  if (name) {
    name.innerHTML = `${escapeHtml(r.name || '奖励')} <span class="rarity r-${rarity}">${rarity}</span>`;
  }
  if (detail) {
    const parts = [];
    if (r.kind === 'plane') {
      const maxLevel = (save && save.rules && save.rules.planeMaxLevel) || 6;
      parts.push(r.duplicate ? `重复战机 → ${r.level >= maxLevel ? '已满级，折算 10 钻石' : `直接升到 Lv.${r.level}`}` : '获得新战机 Lv.1');
    } else {
      parts.push('获得配件 ×1，可在机库装配');
    }
    if (r.coins) parts.push(`金币 +${r.coins}`);
    if (r.diamonds) parts.push(`钻石 +${r.diamonds}`);
    detail.textContent = parts.join(' · ');
  }
  setBoxModal(true);
}

/* ───────────────────── 角色形象 · 账号 / 宝箱存放栏 ───────────────────── */

/** @returns {number} 以主进程时钟为准的当前时间 */
function nowMs() { return Date.now() + serverOffset; }

/** @returns {number} 存放栏容量 */
function chestSlots() {
  return (save && save.rules && save.rules.chestSlots) || 5;
}

/**
 * 剩余毫秒 → 倒计时文案。
 * @param {number} ms 剩余毫秒
 * @returns {string} 文案
 */
function formatDuration(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h} 小时 ${String(m).padStart(2, '0')} 分 ${String(s).padStart(2, '0')} 秒`;
  if (m) return `${m} 分 ${String(s).padStart(2, '0')} 秒`;
  return `${s} 秒`;
}

/** 重新拉取账号 / 养成 / 战机存档（签到、任务、加点后调用）。 */
async function refreshAccount() {
  const result = await unwrap(API.gameState());
  if (!result.ok) return;
  applySave(result.data);
  renderWallet();
  renderHome();
}

/** 渲染「角色形象」页：桌宠账号信息 + 签到 + 每日任务 + 属性加成 + 宝箱存放栏。 */
function renderProfile() {
  if (!save) return;
  const ap = (account && account.appearance) || { type: '2d', skin: 'rich-cat' };
  const nameNode = $('#profile-name');
  if (nameNode) nameNode.textContent = (account && account.name) || '我的桌宠';
  const skinNode = $('#profile-skin');
  if (skinNode) {
    const custom = typeof ap.skin === 'string' && ap.skin.startsWith('user:');
    skinNode.textContent = ap.type === '3d' ? '3D 机甲形象' : (custom ? '自定义桌宠形象' : '内置 2D 形象');
  }

  // 立绘：自定义角色走 buddy://userdata，内置皮肤走 ../pet/skins；3D 用 🤖 占位。
  const img = $('#profile-avatar-img');
  const fallback = $('#profile-avatar-fallback');
  let src = '';
  if (ap.type !== '3d' && typeof ap.skin === 'string' && ap.skin.startsWith('user:')) {
    src = `buddy://userdata/user-roles/${encodeURIComponent(ap.skin.slice(5))}.png`;
    if (fallback) fallback.textContent = '🐱';
  } else if (ap.type !== '3d' && typeof ap.skin === 'string' && ap.skin) {
    src = `../pet/skins/${encodeURIComponent(ap.skin)}.png`;
    if (fallback) fallback.textContent = '🐱';
  } else if (fallback) {
    fallback.textContent = '🤖';
  }
  if (img) {
    if (src) {
      img.onload = () => { img.style.display = 'block'; if (fallback) fallback.style.display = 'none'; };
      img.onerror = () => { img.style.display = 'none'; if (fallback) fallback.style.display = ''; };
      img.src = src;
    } else {
      img.removeAttribute('src');
      img.style.display = 'none';
      if (fallback) fallback.style.display = '';
    }
  }

  const p = profile || {};
  const level = p.level || (save.role && save.role.level) || 1;
  const exp = p.exp || 0;
  const expToNext = p.expToNext || level * 100;
  const points = p.points || 0;
  const setText = (id, text) => { const node = $(id); if (node) node.textContent = text; };
  setText('#profile-level', String(level));
  setText('#profile-exp', `${exp} / ${expToNext}`);
  setText('#profile-points', String(points));

  const attrs = p.attrs || (save.role && save.role.attrs) || { power: 0, agility: 0, wisdom: 0, charm: 0 };
  const attrDefs = [
    ['力量', 'power', '攻击 +5% / 点'],
    ['敏捷', 'agility', '生命 +4% / 点'],
    ['智慧', 'wisdom', '速度 +0.08 · 暴击 +2%'],
    ['魅力', 'charm', '金币收益 +5% / 点']
  ];
  const attrsNode = $('#profile-attrs');
  if (attrsNode) {
    attrsNode.innerHTML = attrDefs.map(([label, key, desc]) => `<div class="attr-row">
      <b>${label}</b>
      <span><small>${desc}</small></span>
      <span>${Number(attrs[key]) || 0} <button type="button" data-attr="${key}" ${points > 0 ? '' : 'disabled'} title="消耗 1 点属性点">＋</button></span>
    </div>`).join('');
  }

  const checkin = p.checkin || {};
  const checkinNode = $('#profile-checkin');
  if (checkinNode) {
    checkinNode.textContent = checkin.checkedToday
      ? `今日已签到 · 连续 ${checkin.streak || 0} 天 · 累计 ${checkin.total || 0} 次`
      : `连续签到 ${checkin.streak || 0} 天 · 今日签到可得 20 经验`;
  }
  const checkinBtn = $('#profile-checkin-btn');
  if (checkinBtn) {
    checkinBtn.disabled = Boolean(checkin.checkedToday);
    checkinBtn.textContent = checkin.checkedToday ? '✅ 今日已签到' : '📅 今日签到 +20 经验';
  }

  const taskLabels = { chat: '和桌宠聊天', todo: '完成一条待办', interact: '和桌宠互动（摸头 / 双击）' };
  const tasks = Array.isArray(p.tasks) ? p.tasks : [];
  const taskNode = $('#profile-tasks');
  if (taskNode) {
    taskNode.innerHTML = tasks.length ? tasks.map((task) => `<div class="task-row${task.done ? ' done' : ''}">
      <span class="task-name">${taskLabels[task.id] || escapeHtml(task.id)}</span>
      <span class="task-reward">+${Number(task.reward) || 0} 经验</span>
      <button type="button" data-task="${escapeHtml(task.id)}" ${task.done ? 'disabled' : ''}>${task.done ? '已完成' : '完成任务'}</button>
    </div>`).join('') : '<p class="muted">暂无每日任务</p>';
  }

  const plane = selectedPlane();
  const planeNode = $('#profile-plane');
  if (planeNode && plane) {
    const def = planeDef(plane);
    const stats = computeStats(plane);
    planeNode.innerHTML = `<b>${escapeHtml(def.name)}</b> Lv.${plane.level}
      <div>攻击 <b>${stats.atk}</b> · 生命 <b>${stats.hp}</b> · 速度 <b>${stats.speed}</b> · 暴击 <b>${Math.round(stats.crit * 100)}%</b> · 金币 <b>×${stats.coinBonus.toFixed(2)}</b></div>
      <div class="muted">四维属性已计入最终数值，属性点分配后立即生效。</div>`;
  }

  renderChests();
}

/** 渲染 5 格宝箱存放栏（空位 / 倒计时 / 可开启）。 */
function renderChests() {
  if (!save) return;
  const list = $('#chest-slots');
  const catalog = (save.catalog && save.catalog.chests) || {};
  const chests = Array.isArray(save.chests) ? save.chests : [];
  const slots = chestSlots();
  const countNode = $('#chest-count');
  if (countNode) countNode.textContent = `${chests.length} / ${slots}`;
  if (!list) return;
  const cells = [];
  for (let i = 0; i < slots; i += 1) {
    const chest = chests[i];
    if (!chest) {
      cells.push(`<div class="chest-slot is-empty">
        <div class="chest-icon">＋</div><b>空位</b><span class="muted">通关可获得宝箱</span>
      </div>`);
      continue;
    }
    const def = catalog[chest.type] || { name: '宝箱', icon: '🎁', color: '#8ea3c8' };
    // 钻石加速：每分钟 1 钻，最少 1 钻（与主进程同一公式，仅用于展示）。
    const leftMin = Math.max(1, Math.ceil(((Number(chest.readyAt) || 0) - nowMs()) / 60000));
    const diamondCost = Math.max(1, Math.ceil(leftMin * ((save.catalog.diamond && save.catalog.diamond.chestPerMinute) || 1)));
    cells.push(`<div class="chest-slot" data-chest-id="${escapeHtml(chest.id)}" data-ready-at="${Number(chest.readyAt) || 0}">
      <div class="chest-icon">${def.icon || '🎁'}</div>
      <b style="color:${def.color || '#eaf2ff'}">${escapeHtml(def.name)}</b>
      <span class="chest-timer" data-timer>—</span>
      <button class="chest-open" type="button" data-chest-open="${escapeHtml(chest.id)}" disabled>倒计时中…</button>
      <button class="chest-speed" type="button" data-chest-speed="${escapeHtml(chest.id)}" data-speed-cost="${diamondCost}">◆ ${diamondCost} 立即开启</button>
    </div>`);
  }
  list.innerHTML = cells.join('');
  updateChestTimers();
}

/** 每秒刷新倒计时文案与「开启」按钮可用态（不重建 DOM，避免点击丢失）。 */
function updateChestTimers() {
  if (!save || currentScreen !== 'profile') return;
  const ts = nowMs();
  for (const node of $$('#chest-slots .chest-slot[data-ready-at]')) {
    const left = (Number(node.dataset.readyAt) || 0) - ts;
    const timer = node.querySelector('[data-timer]');
    const btn = node.querySelector('[data-chest-open]');
    const ready = left <= 0;
    node.classList.toggle('is-ready', ready);
    if (timer) timer.textContent = ready ? '✨ 可以开启' : `⏳ ${formatDuration(left)}`;
    if (btn) {
      btn.disabled = !ready;
      btn.textContent = ready ? '开启宝箱' : '倒计时中…';
    }
    const speed = node.querySelector('[data-chest-speed]');
    if (speed) speed.classList.toggle('is-hidden', ready);
  }
}

/* ───────────────────── 任务 ───────────────────── */

/** @type {'main'|'daily'} 当前任务页签 */
let questTab = 'main';

/** 奖励文案：金币 / 钻石 / 改装经验 / 配件 / 宝箱。 */
function formatReward(rewards) {
  const r = rewards || {};
  const parts = [];
  if (r.coins) parts.push(`◈ ${r.coins}`);
  if (r.diamonds) parts.push(`◆ ${r.diamonds}`);
  if (r.exp) parts.push(`🧪 ${r.exp}`);
  if (r.part) parts.push(save && save.catalog.parts[r.part] ? save.catalog.parts[r.part].name : '配件');
  if (r.chest) parts.push(save && save.catalog.chests[r.chest] ? save.catalog.chests[r.chest].name : '宝箱');
  return parts.join(' · ') || '—';
}

/** 渲染任务列表（主线顺序解锁 / 日常跨天重置）。 */
function renderQuests() {
  const list = $('#quest-list');
  if (!list || !save) return;
  const defs = save.catalog.quests[questTab];
  const bucket = save.quests[questTab] || { progress: {}, claimed: [] };
  const claimed = bucket.claimed || [];
  const progress = bucket.progress || {};
  const firstOpen = questTab === 'main' ? (defs.find((q) => !claimed.includes(q.id)) || {}).id : '';
  list.innerHTML = defs.map((q) => {
    const got = Number(progress[q.type]) || 0;
    const pct = Math.min(100, Math.round((got / q.count) * 100));
    const done = got >= q.count;
    const isClaimed = claimed.includes(q.id);
    const locked = questTab === 'main' && !isClaimed && q.id !== firstOpen;
    const state = isClaimed ? 'is-claimed' : (done ? 'is-done' : (locked ? 'is-locked' : ''));
    let label = '领取';
    if (isClaimed) label = '已领取';
    else if (locked) label = '前置未领';
    else if (!done) label = '进行中';
    return `<div class="quest-row ${state}">
      <div class="quest-title">${escapeHtml(q.title)}${locked ? '<span class="tag">🔒 需先领取前置</span>' : ''}${done && !isClaimed && !locked ? '<span class="tag">✅ 可领取</span>' : ''}</div>
      <div class="quest-desc">${escapeHtml(q.desc)}</div>
      <div class="quest-reward">奖励：${escapeHtml(formatReward(q.rewards))}</div>
      <div class="quest-side">
        <span class="quest-progress-text">${Math.min(got, q.count)} / ${q.count}</span>
        <div class="quest-bar"><i style="width:${pct}%"></i></div>
        <button class="quest-claim" type="button" data-quest="${q.id}" data-claim-scope="${questTab}" ${(!done || isClaimed || locked) ? 'disabled' : ''}>${label}</button>
      </div>
    </div>`;
  }).join('');
  // 页签高亮与日常重置提示
  for (const tab of $$('[data-quest-tab]')) tab.classList.toggle('is-active', tab.dataset.questTab === questTab);
}

/* ───────────────────── 无尽模式 ───────────────────── */

function renderEndless() {
  if (!save) return;
  const node = $('#endless-best');
  if (!node) return;
  const e = save.endless || { bestWave: 0, bestScore: 0, runs: 0 };
  node.innerHTML = `<div><b>${e.bestWave || 0}</b>最高波次</div>
    <div><b>${e.bestScore || 0}</b>最高得分</div>
    <div><b>${e.runs || 0}</b>挑战次数</div>`;
}

/** 无尽模式使用的伪关卡配置：波次无限，难度在引擎内逐波提升。 */
function endlessLevel() {
  return { id: 'endless', name: '无尽模式', waves: 9999, hp: 1, speed: 1, boss: false, coins: 0, diamonds: 0 };
}

function startEndless() {
  startBattle(endlessLevel(), { mode: 'endless' });
}

/* ───────────────────── 每日副本 ───────────────────── */

function renderDungeons() {
  const list = $('#dungeon-list');
  if (!list || !save) return;
  const catalog = save.catalog.dungeons;
  const used = (save.dungeons && save.dungeons.used) || {};
  const bought = (save.dungeons && save.dungeons.bought) || {};
  list.innerHTML = Object.values(catalog).map((d) => {
    const total = d.attempts + (bought[d.id] || 0);
    const left = Math.max(0, total - (used[d.id] || 0));
    const price = (save.catalog.diamond && save.catalog.diamond.dungeonAttemptCost) || 10;
    return `<div class="dungeon-card">
      <div class="dungeon-icon" style="color:${d.color}">${d.icon}</div>
      <h3 style="color:${d.color}">${escapeHtml(d.name)}</h3>
      <p>${escapeHtml(d.desc)}</p>
      <div class="dungeon-meta">每次：${d.reward.coins ? `◈ ${d.reward.coins}` : ''}${d.reward.exp ? `🧪 ${d.reward.exp}` : ''}${d.reward.diamonds ? `◆ ${d.reward.diamonds}` : ''} · ${d.waves} 波</div>
      <div class="dungeon-meta">剩余次数：<b>${left}</b> / ${total}</div>
      <div class="dungeon-actions">
        <button class="primary" type="button" data-dungeon="${d.id}" ${left <= 0 ? 'disabled' : ''}>${left > 0 ? '挑战' : '次数已用完'}</button>
        <button class="buy" type="button" data-dungeon-buy="${d.id}" title="钻石购买 1 次额外挑战">+1 ◆${price}</button>
      </div>
    </div>`;
  }).join('');
}

/* ───────────────────── 剧情 / Boss 简报 ───────────────────── */

/** @type {Array<object>} 当前剧情的台词队列 */
let storyQueue = [];
let storyIndex = 0;
let storyChapterId = '';
let storyOnDone = null;
/** @type {object|null} 等待确认开战的 Boss 关卡 */
let pendingBossLevel = null;

/** 统一控制弹层显隐（class + inline style 双保险）。 */
function setModal(id, visible) {
  const modal = $(id);
  if (!modal) return;
  modal.classList.toggle('is-hidden', !visible);
  modal.style.display = visible ? '' : 'none';
}

/**
 * 说话人信息：铁砧是 3D 机甲 AI，另一侧直接复用桌宠形象与名字。
 * @param {string} who robot / pet / boss
 * @returns {{name: string, avatar: string, cls: string}} 展示信息
 */
function speakerInfo(who) {
  if (who === 'robot') return { name: '铁砧 · 3D 机甲 AI', avatar: '🤖', cls: '' };
  if (who === 'boss') return { name: (pendingBossLevel && bossData(pendingBossLevel) ? bossData(pendingBossLevel).name : '敌机指挥官'), avatar: '🛡', cls: 'is-boss' };
  return { name: (account && account.name) || '我', avatar: '🐱', cls: 'is-pet' };
}

/** @param {object} level @returns {object|null} 该关所属章节的 Boss 简报 */
function bossData(level) {
  if (!level || !save) return null;
  for (const ch of save.catalog.chapters) {
    if (ch.story && ch.story.boss && ch.story.boss.levelId === level.id) return ch.story.boss;
  }
  return null;
}

function renderStoryStep() {
  const line = storyQueue[storyIndex];
  if (!line) return;
  const info = speakerInfo(line.who);
  const avatar = $('#story-avatar');
  if (avatar) {
    avatar.textContent = info.avatar;
    avatar.className = `story-avatar ${info.cls}`;
  }
  const speaker = $('#story-speaker');
  if (speaker) {
    speaker.textContent = info.name;
    speaker.style.color = line.who === 'boss' ? '#ff9db8' : (line.who === 'robot' ? 'var(--cyan)' : 'var(--rose)');
  }
  const text = $('#story-text');
  if (text) {
    text.textContent = line.text;
    // 轻微淡入，避免逐句切换时太生硬。
    text.style.animation = 'none';
    void text.offsetWidth;
    text.style.animation = 'storyFade .24s ease-out';
  }
  const dots = $('#story-progress');
  if (dots) dots.innerHTML = storyQueue.map((_, i) => `<i class="${i === storyIndex ? 'is-active' : ''}"></i>`).join('');
  const next = $('#story-next');
  if (next) next.textContent = storyIndex >= storyQueue.length - 1 ? '进入战场 ▶' : '继续 ▶';
}

/**
 * 播放章节开场剧情。
 * @param {object} chapter 章节
 * @param {Function} [onDone] 播完回调
 * @returns {void}
 */
function playStory(chapter, onDone) {
  const intro = chapter && chapter.story && chapter.story.intro;
  if (!Array.isArray(intro) || !intro.length) { if (onDone) onDone(); return; }
  storyQueue = intro.slice();
  storyIndex = 0;
  storyChapterId = chapter.id;
  storyOnDone = typeof onDone === 'function' ? onDone : null;
  const title = $('#story-chapter');
  if (title) title.textContent = chapter.name;
  renderStoryStep();
  setModal('#story-modal', true);
}

function closeStory() {
  setModal('#story-modal', false);
  const chapterId = storyChapterId;
  storyQueue = [];
  storyIndex = 0;
  storyChapterId = '';
  // 先在本地记下「已看」，再异步落盘：否则玩家手快立刻点关卡，
  // 存档还没写完，会二次弹出同一段剧情。
  if (chapterId) {
    storySeenLocal.add(chapterId);
    if (save && save.story && Array.isArray(save.story.chapters) && !save.story.chapters.includes(chapterId)) {
      save.story.chapters.push(chapterId);
    }
  }
  storeStorySeen('chapter', chapterId);
  const done = storyOnDone;
  storyOnDone = null;
  if (done) done();
}

/**
 * 该章剧情是否已看过（会话内集合优先，其次存档）。
 * @param {object} chapter 章节
 * @returns {boolean} 是否已读
 */
function chapterSeen(chapter) {
  if (!chapter) return false;
  if (storySeenLocal.has(chapter.id)) return true;
  return Boolean(save && save.story && Array.isArray(save.story.chapters) && save.story.chapters.includes(chapter.id));
}

/** 记录剧情已读（失败不影响游玩）。 */
function storeStorySeen(kind, id) {
  if (!id || !API || typeof API.gameAction !== 'function') return;
  unwrap(API.gameAction('storySeen', { kind, id })).then((result) => {
    if (result.ok && result.data && result.data.save) applySave(result.data.save);
  });
}

/**
 * 显示 Boss 作战简报（每次开战前都给，可随时复习打法）。
 * @param {object} level Boss 关卡
 * @returns {boolean} true 表示弹层已展示
 */
function showBossBrief(level) {
  const boss = bossData(level);
  if (!boss) return false;
  pendingBossLevel = level;
  const setText = (id, text) => { const n = $(id); if (n) n.textContent = text; };
  setText('#boss-icon', boss.icon || '🛡');
  setText('#boss-name', boss.name);
  setText('#boss-title', boss.title || '最终关');
  setText('#boss-hp', boss.hp || '—');
  const traits = $('#boss-traits');
  if (traits) {
    traits.innerHTML = `<span>耐久 ${escapeHtml(boss.hp || '—')}</span>`
      + (boss.traits || []).map((t) => `<span>${escapeHtml(t)}</span>`).join('');
  }
  const skills = $('#boss-skills');
  if (skills) skills.innerHTML = (boss.skills || []).map((sk) => `<li><b>${escapeHtml(sk.name)}</b>：${escapeHtml(sk.desc)}</li>`).join('');
  const tips = $('#boss-tips');
  if (tips) tips.innerHTML = (boss.tips || []).map((t) => `<li>${escapeHtml(t)}</li>`).join('');
  const dialogue = $('#boss-dialogue');
  if (dialogue) {
    dialogue.innerHTML = (boss.dialogue || []).map((line) => {
      const info = speakerInfo(line.who);
      return `<p class="${line.who === 'boss' ? 'boss-line' : ''}"><b>${escapeHtml(info.name.split(' · ')[0])}</b>${escapeHtml(line.text)}</p>`;
    }).join('');
  }
  setModal('#boss-modal', true);
  return true;
}

/* 剧情文字淡入 */
if (!document.getElementById('story-fade-style')) {
  const style = document.createElement('style');
  style.id = 'story-fade-style';
  style.textContent = '@keyframes storyFade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}';
  document.head.appendChild(style);
}

/* ───────────────────── 战斗引擎 ───────────────────── */

const W = 480;
/** 战场纵向加长（v1.6.1 为 640），敌机来袭路径更长、视野更纵深。 */
const H = 800;

/** 点进关卡后的自动开战倒计时：3 秒后进入战斗，无需按任何键。 */
const COUNTDOWN_MS = 3000;
/** 节奏系数：统一放慢操控、敌机、子弹与背景滚动，避免「太快看不清」。 */
const MOVE_SCALE = 0.68;        // 玩家移动
const ENEMY_MOVE_SCALE = 0.62;   // 敌机下落
const BULLET_SCALE = 0.62;      // 双方子弹
const STAR_SCALE = 0.6;         // 背景星空滚动

/**
 * 各机型弹道特性：把「外形特点」真正落到战斗手感上。
 * lanes 是基础路数（等级成长只会往上加，不会削弱机型特色）；
 * dmg 单发系数、speed 弹速、size 弹体、crit 额外暴击、passive 机甲被动。
 */
const FIRE_PROFILES = Object.freeze({
  'r-falcon': Object.freeze({ lanes: 1, spread: 0, dmg: 1, speed: 1, size: 1, crit: 0, passive: '' }),
  'r-sparrow': Object.freeze({ lanes: 2, spread: 12, dmg: 0.64, speed: 0.95, size: 1, crit: 0, passive: '' }),
  'sr-lightning': Object.freeze({ lanes: 2, spread: 10, dmg: 0.72, speed: 1.18, size: 1, crit: 0, passive: '' }),
  'sr-blizzard': Object.freeze({ lanes: 4, spread: 9, dmg: 0.5, speed: 0.9, size: 1, crit: 0, passive: '' }),
  'ssr-phoenix': Object.freeze({ lanes: 3, spread: 11, dmg: 0.68, speed: 1.05, size: 1, crit: 0, passive: '' }),
  'ssr-void': Object.freeze({ lanes: 1, spread: 0, dmg: 1.3, speed: 1.4, size: 1.25, crit: 0, passive: '' }),
  'ur-dragon': Object.freeze({ lanes: 4, spread: 9, dmg: 0.6, speed: 1.1, size: 1, crit: 0, passive: '' }),
  'ur-nova': Object.freeze({ lanes: 5, spread: 8, dmg: 0.52, speed: 1.1, size: 1, crit: 0, passive: '' }),
  'mech-aegis': Object.freeze({ lanes: 5, spread: 10, dmg: 0.52, speed: 1, size: 1, crit: 0, passive: 'shield' }),
  'mech-raven': Object.freeze({ lanes: 2, spread: 9, dmg: 0.8, speed: 1.42, size: 1, crit: 0.18, passive: 'crit' }),
  'mech-titan': Object.freeze({ lanes: 3, spread: 12, dmg: 0.92, speed: 0.95, size: 1.6, crit: 0, passive: 'heavy' })
});
function fireProfile(id) { return FIRE_PROFILES[id] || FIRE_PROFILES['r-falcon']; }

/** 敌机型号表。 */
const ENEMY_TYPES = Object.freeze({
  scout: { hp: 18, speed: 1.15, score: 100, color: '#ff7b7b', size: 16, fire: 0.016, shape: 'diamond' },
  fighter: { hp: 38, speed: 0.95, score: 180, color: '#ffb36b', size: 19, fire: 0.026, shape: 'arrow' },
  heavy: { hp: 90, speed: 0.55, score: 320, color: '#c77dff', size: 25, fire: 0.02, shape: 'square' },
  boss: { hp: 900, speed: 0.42, score: 3000, color: '#ff5d8f', size: 48, fire: 0.05, shape: 'boss' }
});

/**
 * 战斗内掉落道具（不写入存档，纯当局增益）：
 *  - overdrive：3 秒火力全开，7 路散射 + 极短射击间隔；
 *  - heal：立即恢复 28% 最大生命；
 *  - shield：展开可吸收 35% 最大生命的护盾，持续 9 秒。
 */
const DROP_TYPES = Object.freeze({
  overdrive: { label: '超频', glyph: '⚡', color: '#ffe38a', weight: 30 },
  heal: { label: '治疗', glyph: '✚', color: '#6fe39a', weight: 40 },
  shield: { label: '护盾', glyph: '⛨', color: '#4de2ff', weight: 30 }
});
/** 各机型掉落概率：小兵 7%~20%，Boss 不掉（Boss 已经给结算奖励）。 */
const DROP_CHANCE = Object.freeze({ scout: 0.07, fighter: 0.11, heavy: 0.2, boss: 0 });
/** 连续击杀未掉落时的保底次数，避免整局一个道具都吃不到。 */
const DROP_PITY = 20;
// 增益时长用真实毫秒，而不是帧数：低帧率下 updateBattle 每帧会补多步，
// 按帧计时会把「3 秒」压成 1 秒多。
const OVERDRIVE_MS = 3000;
const SHIELD_MS = 9000;
const SHIELD_RATIO = 0.35;
const HEAL_RATIO = 0.28;

function initStars() {
  battle.stars = Array.from({ length: 70 }, (_, i) => ({
    x: Math.random() * W,
    y: Math.random() * H,
    speed: 0.4 + Math.random() * 1.8,
    size: Math.random() > 0.85 ? 2 : 1,
    alpha: 0.2 + Math.random() * 0.6
  }));
}

/**
 * 从关卡列表真正进入一关：Boss 关先弹作战简报，其余直接开打。
 * @param {object} level 关卡配置
 * @returns {void}
 */
function enterLevel(level) {
  if (!level) return;
  if (level.boss && showBossBrief(level)) return;
  startBattle(level, { difficulty: currentDifficulty });
}

/**
 * 进入战斗。
 * @param {object} level 关卡配置（无尽模式传伪关卡）
 * @param {{mode?: 'level'|'endless'|'dungeon', dungeonType?: string,
 *          difficulty?: string}} [opts] 模式与难度
 * @returns {void}
 */
function startBattle(level, opts = {}) {
  const plane = selectedPlane();
  if (!plane) return toast('请先到机库选择一架战机');
  const stats = computeStats(plane);
  const difficulty = opts.mode === 'level'
    ? resolveBattleDifficulty(opts.difficulty) : 'normal';
  const difficultyCfg = catalogDifficulties()[difficulty] || { hpMul: 1 };
  // 只放大敌人血量：玩家受伤、敌机速度与弹幕密度保持现状（PRD §4.5 默认口径）。
  const hpMul = (level.hp || 1) * (Number(difficultyCfg.hpMul) || 1);
  const speedMul = level.speed || 1;
  const mode = opts.mode === 'endless' ? 'endless' : (opts.mode === 'dungeon' ? 'dungeon' : 'level');
  battle = {
    level, stats, hpMul, speedMul, mode, difficulty, dungeonType: opts.dungeonType || '',
    shipId: plane.id,
    waves: mode === 'endless' ? Infinity : (level.waves || 3),
    player: { x: W / 2, y: H - 70, w: 30, h: 38, hp: stats.hp, maxHp: stats.hp, invuln: 0, fireCd: 0 },
    // 准星与机体位置分离：倒计时期间准星可动、飞机不可动，开战后机体才跟随。
    aim: { x: W / 2, y: H - 170 },
    bullets: [], enemies: [], enemyBullets: [], particles: [], stars: [],
    drops: [], floats: [], overdriveUntil: 0, shieldHp: 0, shieldUntil: 0, killsSinceDrop: 0,
    wave: 0, waveDelay: 60, spawnQueue: [], spawnTimer: 0,
    score: 0, kills: 0, time: 0, bossSpawned: false, bossDead: false,
    phase: 'countdown', countdownEndsAt: performance.now() + COUNTDOWN_MS, pauseStartedAt: 0,
    paused: false, over: false,
    // 预置按键表，否则 hasOwnProperty 判定永远为 false，方向键 / WASD 会失效。
    keys: {
      ArrowLeft: false, ArrowRight: false, ArrowUp: false, ArrowDown: false,
      KeyA: false, KeyD: false, KeyW: false, KeyS: false
    },
    fireHold: false
  };
  initStars();
  showScreen('battle');
  const levelNode = $('#battle-level');
  if (levelNode) {
    levelNode.textContent = mode === 'endless' ? '无尽模式 · 第 1 波'
      : (mode === 'dungeon' ? `${level.name} · 副本`
        : `${level.id} ${level.name} · ${(catalogDifficulties()[difficulty] || {}).label || '普通'}`);
  }
  const modeNode = $('#battle-mode');
  if (modeNode) {
    modeNode.classList.toggle('is-hidden', mode === 'level');
    modeNode.textContent = mode === 'endless' ? '♾ 无尽' : (mode === 'dungeon' ? '🗝 副本' : '');
  }
  updateBattleHud();
  $('#battle-overlay')?.classList.add('is-hidden');
  // 关键：这里只能取消上一局的帧循环，绝不能调用 stopBattle()，
  // 否则新战斗会被立刻置为 paused，卡在「准备战斗…」必须按 P 才能开打。
  cancelBattleLoop();
  lastTime = performance.now();
  rafId = requestAnimationFrame(loop);
  requestAnimationFrame(fitStage);
  hideBossHealth();
  // 由点击关卡的用户手势触发：把系统指针锁在战斗窗口内，改用 Canvas 科技准星。
  lockPointer();
}

let lastTime = 0;
/** 只取消帧循环，不改变战斗状态（开局重入用）。 */
function cancelBattleLoop() {
  if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
}
/** 离开战斗界面时用：停帧并暂停，避免后台空跑。 */
function stopBattle() {
  cancelBattleLoop();
  if (battle) battle.paused = true;
}

/**
 * 鼠标锁定：战斗开始后系统指针被锁在窗口内，画面里用 Canvas 科技准星代替。
 * 部分环境（无用户手势 / 远程调试）不允许锁定，此时自动退化为「坐标硬钳制」，
 * 准星仍不会跑出 480×800 战场。
 */
function lockPointer() {
  const el = $('#screen-battle');
  if (!el || typeof el.requestPointerLock !== 'function') return;
  try {
    const pending = el.requestPointerLock();
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch (_) { /* 退化路径由钳制逻辑兜住 */ }
}

/** 解除锁定（暂停 / 离开战斗时），让系统指针回来点按钮。 */
function unlockPointer() {
  pointerLocked = false;
  if (typeof document !== 'undefined' && document.pointerLockElement && typeof document.exitPointerLock === 'function') {
    try { document.exitPointerLock(); } catch (_) { /* 忽略 */ }
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('pointerlockchange', () => {
    pointerLocked = Boolean(document.pointerLockElement);
  });
}

/** @returns {object|null} 当前关卡所属章节的 Boss 简报（名字 / 称号） */
function battleBossMeta() {
  if (!battle || !save || !save.catalog) return null;
  const chapter = save.catalog.chapters.find((ch) => ch.levels.some((lv) => lv.id === battle.level.id));
  const boss = chapter && chapter.story && chapter.story.boss;
  return boss && boss.levelId === battle.level.id ? boss : null;
}

/** 收起 Boss 血条（离开战斗 / 无 Boss 在场）。 */
function hideBossHealth() {
  const box = $('#boss-health');
  if (box) box.classList.add('is-hidden');
  if (canvas) {
    delete canvas.dataset.bossHp;
    delete canvas.dataset.bossName;
  }
}

/**
 * Boss 专属血条：固定在战场顶部、条上是 Boss 名字，随扣血更新。
 * 小兵血条仍在各自机体上方，Boss 不再画那条小血条。
 */
function updateBossHealth() {
  const box = $('#boss-health');
  if (!box || !battle) return;
  const boss = battle.enemies.find((enemy) => enemy.type === 'boss');
  if (!boss) { hideBossHealth(); return; }
  const meta = battleBossMeta();
  const name = meta ? meta.name : (battle.level.name || 'BOSS');
  const title = meta ? meta.title : '';
  // 防御坏数据：任何非有限血量都不该把宽度算成 NaN% / Infinity。
  const hp = Number.isFinite(boss.hp) ? Math.max(0, Math.ceil(boss.hp)) : 0;
  const maxHp = Number.isFinite(boss.maxHp) && boss.maxHp > 0 ? Math.ceil(boss.maxHp) : Math.max(1, hp);
  box.classList.remove('is-hidden');
  const nameNode = $('#boss-health-name');
  if (nameNode) nameNode.textContent = title ? `${name} · ${title}` : name;
  const numNode = $('#boss-health-num');
  if (numNode) numNode.textContent = `${hp} / ${maxHp}`;
  const fill = $('#boss-health-fill');
  if (fill) fill.style.width = `${Math.max(0, Math.min(100, (hp / maxHp) * 100))}%`;
  if (canvas) {
    canvas.dataset.bossHp = `${hp}/${maxHp}`;
    canvas.dataset.bossName = name;
  }
}

/**
 * 战场加长后按可用高度等比缩放画布，并让 HUD / 遮罩与画布同宽。
 * 逻辑坐标仍是 W×H，鼠标映射用 getBoundingClientRect 归一化，缩放不会改变判定。
 */
function fitStage() {
  if (!canvas) return;
  const wrap = canvas.parentElement;
  if (!wrap) return;
  const availH = wrap.clientHeight;
  if (!availH) return;
  const scale = Math.min(1, availH / H);
  const w = Math.max(240, Math.round(W * scale));
  const h = Math.round(H * scale);
  wrap.style.width = `${w}px`;
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const hud = $('.battle-hud');
  if (hud) hud.style.width = `${w}px`;
  // Boss 血条跟随缩放后的画布：贴在画布顶部、与画布同宽（覆盖层不参与布局）。
  const bossBox = $('#boss-health');
  if (bossBox) {
    bossBox.style.top = `${(canvas.offsetTop || 0) + 8}px`;
    bossBox.style.width = `${Math.max(220, w - 24)}px`;
  }
}

/**
 * 进场倒计时读数（秒），夹在 1..3。
 * rAF 时间戳可能略早于创建 battle 时的 performance.now()，直接向上取整会闪出「4 秒」。
 * @param {number} now 当前时间戳
 * @returns {number} 1~3
 */
function countdownSeconds(now) {
  if (!battle) return COUNTDOWN_MS / 1000;
  const left = Math.ceil((battle.countdownEndsAt - now) / 1000);
  return Math.max(1, Math.min(Math.round(COUNTDOWN_MS / 1000), left));
}

function updateBattleHud() {
  if (!battle) return;
  const hp = $('#battle-hp');
  const hpmax = $('#battle-hpmax');
  const score = $('#battle-score');
  if (hp) hp.textContent = String(Math.max(0, Math.ceil(battle.player.hp)));
  if (hpmax) hpmax.textContent = String(battle.player.maxHp);
  if (score) score.textContent = String(battle.score);
}

/** 生成一波敌机。 */
function queueWave() {
  if (!battle) return;
  battle.wave += 1;
  // 神盾机甲被动：每波开始自动展开一层护盾（「麻雀厚甲 + 暴雪宽翼」融合出的特性）。
  const profile = fireProfile(battle.shipId);
  if (profile.passive === 'shield' && battle.shieldHp <= 0) {
    battle.shieldHp = Math.round(battle.player.maxHp * 0.12);
    battle.shieldUntil = Date.now() + SHIELD_MS;
  }
  // 无尽模式敌机数量封顶 18 架/波，避免后期同屏爆炸导致掉帧。
  const count = Math.min(4 + battle.wave * 2, 18);
  for (let i = 0; i < count; i += 1) {
    const roll = Math.random();
    const type = roll < 0.55 - battle.wave * 0.03 ? 'scout'
      : (roll < 0.88 - battle.wave * 0.02 ? 'fighter' : 'heavy');
    battle.spawnQueue.push({ type, delay: i * 34, dir: i % 3 - 1 });
  }
  // 最后一波 Boss（仅关卡模式）
  if (battle.mode === 'level' && battle.level.boss && battle.wave >= battle.waves) {
    battle.spawnQueue.push({ type: 'boss', delay: 60, dir: 0 });
    battle.bossSpawned = true;
  }
  battle.spawnTimer = 0;
  if (battle.mode === 'endless') {
    const label = $('#battle-level');
    if (label) label.textContent = `无尽模式 · 第 ${battle.wave} 波`;
    const modeNode = $('#battle-mode');
    if (modeNode) modeNode.textContent = `♾ 第 ${battle.wave} 波`;
  }
}

function spawnEnemy(item) {
  const def = ENEMY_TYPES[item.type];
  // 无尽模式：每波 +15% 血量、+3% 速度，封顶 4 倍 / 1.5 倍。
  const endlessHp = battle.mode === 'endless' ? Math.min(4, 1 + (battle.wave - 1) * 0.15) : 1;
  const hp = Math.round(def.hp * battle.hpMul * endlessHp * (item.type === 'boss' ? 1 + battle.waves * 0.12 : 1));
  battle.enemies.push({
    type: item.type, def,
    x: def.size + Math.random() * (W - def.size * 2),
    y: -def.size - 10,
    hp, maxHp: hp,
    speed: def.speed * battle.speedMul * (battle.mode === 'endless' ? Math.min(1.5, 1 + (battle.wave - 1) * 0.03) : 1),
    fireCd: Math.random() * 60,
    dir: item.dir,
    phase: Math.random() * Math.PI * 2,
    r: def.size
  });
}

/**
 * 击杀小兵后按概率掉落道具（带保底）。
 * @param {object} enemy 被击落的敌机
 * @returns {void}
 */
function maybeDrop(enemy) {
  if (!battle) return;
  const b = battle;
  b.killsSinceDrop += 1;
  const chance = DROP_CHANCE[enemy.type] || 0;
  const forced = b.killsSinceDrop >= DROP_PITY;
  if (!forced && (chance <= 0 || Math.random() >= chance)) return;
  if (chance <= 0 && !forced) return;
  b.killsSinceDrop = 0;
  const total = Object.values(DROP_TYPES).reduce((sum, item) => sum + item.weight, 0);
  let roll = Math.random() * total;
  let type = 'heal';
  for (const [id, item] of Object.entries(DROP_TYPES)) {
    roll -= item.weight;
    if (roll < 0) { type = id; break; }
  }
  b.drops.push({ x: enemy.x, y: enemy.y, vy: 1.1, type, t: 0 });
}

/**
 * 战斗内飘字（拾取道具 / 护盾破碎时给一句即时反馈）。
 * @param {number} x x @param {number} y y @param {string} text 文案 @param {string} color 颜色
 * @returns {void}
 */
function addFloat(x, y, text, color) {
  if (!battle) return;
  battle.floats.push({ x, y, text, color, life: 70, max: 70 });
}

/**
 * 拾取道具并立即生效。
 * @param {'overdrive'|'heal'|'shield'} type 道具类型
 * @returns {void}
 */
function applyDrop(type) {
  const b = battle;
  if (!b) return;
  const def = DROP_TYPES[type];
  if (!def) return;
  const p = b.player;
  if (type === 'heal') {
    const before = p.hp;
    p.hp = Math.min(p.maxHp, p.hp + p.maxHp * HEAL_RATIO);
    addFloat(p.x, p.y - 34, `+${Math.round(p.hp - before)} HP`, def.color);
  } else if (type === 'shield') {
    b.shieldHp = Math.round(p.maxHp * SHIELD_RATIO);
    b.shieldUntil = Date.now() + SHIELD_MS;
    addFloat(p.x, p.y - 34, `护盾 ${b.shieldHp}`, def.color);
  } else {
    b.overdriveUntil = Date.now() + OVERDRIVE_MS;
    addFloat(p.x, p.y - 34, '超频 · 火力全开', def.color);
  }
  burst(p.x, p.y, def.color, 14);
  if (canvas) canvas.dataset.lastDrop = type;
}

function burst(x, y, color, count = 14) {
  for (let i = 0; i < count; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 1 + Math.random() * 3.5;
    battle.particles.push({
      x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
      life: 24 + Math.random() * 22, max: 46, color, size: 1.5 + Math.random() * 2.5
    });
  }
}

function firePlayer() {
  const p = battle.player;
  const atk = battle.stats.atk;
  const level = selectedPlane() ? selectedPlane().level : 1;
  // 每种机型有自己的弹道：单束集中 / 双路电磁 / 四路扇形 / 高速穿透 / 五路星芒 / 机甲重炮。
  const profile = fireProfile(battle.shipId);
  const overdrive = Date.now() < battle.overdriveUntil;
  // 等级成长只往上加路数，不覆盖机型本身的形态特色。
  const levelLanes = level >= 4 ? 3 : (level >= 2 ? 2 : 1);
  const shots = overdrive ? 7 : Math.max(profile.lanes, levelLanes);
  const spread = overdrive ? 11 : (profile.spread || 14);
  const dmgBase = overdrive ? 0.58 : profile.dmg;
  const crit = Math.min(0.75, (battle.stats.crit || 0) + profile.crit);
  for (let i = 0; i < shots; i += 1) {
    const offset = shots === 1 ? 0 : (i - (shots - 1) / 2) * spread;
    battle.bullets.push({
      x: p.x + offset, y: p.y - 18,
      vx: offset * (overdrive ? 0.045 : 0.02),
      vy: (overdrive ? -13.5 : -11) * BULLET_SCALE * (overdrive ? 1 : profile.speed),
      dmg: atk * dmgBase * (Math.random() < crit ? 1.8 : 1),
      r: (overdrive ? 5 : 4) * (overdrive ? 1 : profile.size),
      od: overdrive
    });
  }
}

function fireEnemy(enemy) {
  const { x, y, def } = enemy;
  if (enemy.type === 'boss') {
    // Boss 扇形弹幕
    for (let i = -2; i <= 2; i += 1) {
      battle.enemyBullets.push({ x, y: y + 30, vx: i * 1.5 * BULLET_SCALE, vy: 3.4 * BULLET_SCALE, r: 5, dmg: battle.stats.hp * 0.06 });
    }
  } else if (enemy.type === 'heavy') {
    for (let i = -1; i <= 1; i += 1) {
      battle.enemyBullets.push({ x, y: y + 16, vx: i * 1.6 * BULLET_SCALE, vy: 3.2 * BULLET_SCALE, r: 4, dmg: battle.stats.hp * 0.05 });
    }
  } else {
    battle.enemyBullets.push({ x, y: y + 14, vx: 0, vy: 4.2 * BULLET_SCALE, r: 4, dmg: battle.stats.hp * 0.045 });
  }
}

function hitPlayer(dmg) {
  const p = battle.player;
  if (p.invuln > 0) return;
  // 护盾优先吃伤害，吸满后剩余部分才进血量；破碎时给一句提示。
  if (battle.shieldHp > 0 && Date.now() < battle.shieldUntil) {
    const absorbed = Math.min(battle.shieldHp, dmg);
    battle.shieldHp = Math.max(0, battle.shieldHp - absorbed);
    dmg -= absorbed;
    burst(p.x, p.y, '#4de2ff', 8);
    p.invuln = 16;
    if (battle.shieldHp <= 0) addFloat(p.x, p.y - 34, '护盾破碎', '#8ea3c8');
    if (dmg <= 0) return;
  }
  p.hp -= dmg;
  p.invuln = 42;
  burst(p.x, p.y, '#ff5d5d', 10);
  if (p.hp <= 0) endBattle(false);
}

function updateBattle() {
  if (!battle || battle.over || battle.paused || battle.phase !== 'playing') return;
  const b = battle;
  const p = b.player;
  b.time += 1;

  // 星空
  for (const star of b.stars) {
    star.y += star.speed * 2.2 * STAR_SCALE;
    if (star.y > H) { star.y = -2; star.x = Math.random() * W; }
  }

  // 玩家移动
  const speed = b.stats.speed * MOVE_SCALE;
  let dx = 0;
  let dy = 0;
  if (b.keys.ArrowLeft || b.keys.KeyA) dx -= speed;
  if (b.keys.ArrowRight || b.keys.KeyD) dx += speed;
  if (b.keys.ArrowUp || b.keys.KeyW) dy -= speed;
  if (b.keys.ArrowDown || b.keys.KeyS) dy += speed;
  p.x = Math.max(p.w, Math.min(W - p.w, p.x + dx));
  p.y = Math.max(H / 2, Math.min(H - 30, p.y + dy));
  if (p.invuln > 0) p.invuln -= 1;

  // 自动射击
  p.fireCd -= 1;
  if (p.fireCd <= 0) {
    firePlayer();
    const lv = selectedPlane() ? selectedPlane().level : 1;
    p.fireCd = Date.now() < b.overdriveUntil ? 4 : Math.max(6, 15 - lv);
  }

  // 波次生成
  if (b.wave === 0) {
    b.waveDelay -= 1;
    if (b.waveDelay <= 0) queueWave();
  } else if (b.spawnQueue.length) {
    b.spawnTimer += 1;
    for (const item of b.spawnQueue.slice()) {
      item.delay -= 1;
      if (item.delay <= 0) {
        spawnEnemy(item);
        b.spawnQueue.splice(b.spawnQueue.indexOf(item), 1);
      }
    }
  } else if (!b.enemies.length && !b.bossDead) {
    if (b.bossSpawned) {
      b.bossDead = true;
      endBattle(true);
      return;
    }
    if (b.mode === 'endless') {
      // 无尽模式永不结束：清完一波立刻排队下一波。
      queueWave();
    } else if (b.wave < b.waves) {
      queueWave();
    } else {
      b.bossDead = true;
      endBattle(true);
      return;
    }
  }

  // 子弹
  for (const bullet of b.bullets) {
    bullet.x += bullet.vx;
    bullet.y += bullet.vy;
  }
  b.bullets = b.bullets.filter((bullet) => bullet.y > -20 && bullet.x > -20 && bullet.x < W + 20);

  // 敌机
  for (const enemy of b.enemies) {
    enemy.phase += 0.02;
    if (enemy.type === 'boss') {
      enemy.x = W / 2 + Math.sin(enemy.phase) * (W / 2 - enemy.r - 20);
      enemy.y = Math.min(H * 0.16, enemy.y + enemy.speed * 3 * ENEMY_MOVE_SCALE);
    } else {
      enemy.x += Math.sin(enemy.phase) * enemy.dir * 0.7;
      enemy.x = Math.max(enemy.r, Math.min(W - enemy.r, enemy.x));
      enemy.y += enemy.speed * 2.2 * ENEMY_MOVE_SCALE;
    }
    enemy.fireCd -= 1;
    if (enemy.fireCd <= 0 && enemy.y > 10 && enemy.y < H - 120) {
      fireEnemy(enemy);
      enemy.fireCd = Math.round(60 * enemy.def.fire / Math.max(0.4, enemy.fireCd > 0 ? 1 : 1)) + 40;
    }
  }
  // 敌机越过底部则移除（Boss 不移除）
  b.enemies = b.enemies.filter((enemy) => enemy.type === 'boss' || enemy.y < H + 50);

  // 掉落道具：缓慢下落并左右漂移，靠近机体即拾取。
  for (const drop of b.drops) {
    drop.t += 1;
    drop.y += drop.vy;
    drop.x += Math.sin(drop.t * 0.07) * 0.7;
    drop.x = Math.max(14, Math.min(W - 14, drop.x));
  }
  b.drops = b.drops.filter((drop) => {
    const ddx = drop.x - p.x;
    const ddy = drop.y - p.y;
    if (ddx * ddx + ddy * ddy < 30 * 30) {
      applyDrop(drop.type);
      return false;
    }
    return drop.y < H + 24;
  });

  // 飘字
  for (const float of b.floats) {
    float.y -= 0.7;
    float.life -= 1;
  }
  b.floats = b.floats.filter((float) => float.life > 0);

  // 碰撞：玩家子弹 × 敌机
  for (const bullet of b.bullets) {
    for (const enemy of b.enemies) {
      if (bullet.dead) break;
      const dx = bullet.x - enemy.x;
      const dy = bullet.y - enemy.y;
      if (dx * dx + dy * dy < (enemy.r + bullet.r) ** 2) {
        enemy.hp -= bullet.dmg;
        bullet.dead = true;
        burst(bullet.x, bullet.y, enemy.def.color, 4);
        if (enemy.hp <= 0) {
          b.score += enemy.def.score;
          b.kills += 1;
          burst(enemy.x, enemy.y, enemy.def.color, enemy.type === 'boss' ? 60 : 18);
          if (enemy.type === 'boss') { b.bossDead = true; endBattle(true); return; }
          maybeDrop(enemy);
          b.enemies.splice(b.enemies.indexOf(enemy), 1);
        }
      }
    }
  }
  b.bullets = b.bullets.filter((bullet) => !bullet.dead);

  // 碰撞：敌弹 × 玩家
  for (const eb of b.enemyBullets) {
    eb.x += eb.vx;
    eb.y += eb.vy;
    const dx = eb.x - p.x;
    const dy = eb.y - p.y;
    if (dx * dx + dy * dy < (eb.r + 14) ** 2) {
      eb.dead = true;
      hitPlayer(eb.dmg);
      if (b.over) return;
    }
  }
  b.enemyBullets = b.enemyBullets.filter((eb) => !eb.dead && eb.y < H + 20 && eb.x > -20 && eb.x < W + 20);

  // 碰撞：敌机 × 玩家
  for (const enemy of b.enemies) {
    const dx = enemy.x - p.x;
    const dy = enemy.y - p.y;
    if (dx * dx + dy * dy < (enemy.r + 15) ** 2) {
      hitPlayer(b.stats.hp * 0.22);
      enemy.hp -= b.stats.atk * 2;
      if (enemy.hp <= 0 && enemy.type !== 'boss') {
        b.score += enemy.def.score;
        b.kills += 1;
        burst(enemy.x, enemy.y, enemy.def.color, 18);
        maybeDrop(enemy);
        b.enemies.splice(b.enemies.indexOf(enemy), 1);
      }
      if (b.over) return;
    }
  }

  // 粒子
  for (const particle of b.particles) {
    particle.x += particle.vx;
    particle.y += particle.vy;
    particle.life -= 1;
  }
  b.particles = b.particles.filter((particle) => particle.life > 0);

  updateBattleHud();
}

function drawBattle(now) {
  if (!ctx || !battle) return;
  const b = battle;
  const c = ctx;
  c.clearRect(0, 0, W, H);
  // Boss 血条是独立的 DOM 覆盖层：每帧按实际血量刷新，名字固定在条上。
  updateBossHealth();
  // 背景渐变
  const grad = c.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#071129');
  grad.addColorStop(1, '#050a16');
  c.fillStyle = grad;
  c.fillRect(0, 0, W, H);
  for (const star of b.stars) {
    c.fillStyle = `rgba(180,220,255,${star.alpha})`;
    c.fillRect(star.x, star.y, star.size, star.size);
  }

  // 玩家飞机：改用专属机型形态（8 架战机 + 3 台机甲各有独立轮廓与细节）
  const p = b.player;
  const planeDefNow = planeDef(selectedPlane());
  const overdrive = Date.now() < b.overdriveUntil;
  const shieldOn = b.shieldHp > 0 && Date.now() < b.shieldUntil;
  // 护盾：机体外一圈青色能量环，剩余量越低越淡。
  if (shieldOn) {
    const ratio = Math.max(0.15, b.shieldHp / Math.max(1, p.maxHp * SHIELD_RATIO));
    c.save();
    c.globalAlpha = 0.45 + ratio * 0.35;
    c.strokeStyle = '#4de2ff';
    c.lineWidth = 2;
    c.shadowColor = '#4de2ff';
    c.shadowBlur = 16;
    c.beginPath(); c.arc(p.x, p.y, 30 + Math.sin(b.time * 0.12) * 2, 0, Math.PI * 2); c.stroke();
    c.restore();
  }
  if (p.invuln <= 0 || Math.floor(b.time / 4) % 2 === 0) {
    c.save();
    c.translate(p.x, p.y);
    drawShip(c, b.shipId, shipDrawOptions(b.shipId, {
      scale: overdrive ? 1.14 : 1,
      time: now,
      color: planeDefNow.color,
      accent: planeDefNow.accent,
      overdrive
    }));
    c.restore();
  }

  // 子弹
  c.shadowBlur = 8;
  for (const bullet of b.bullets) {
    const od = Boolean(bullet.od);
    c.fillStyle = od ? '#ffe38a' : '#8ef1ff';
    c.shadowColor = od ? '#ffd166' : '#4de2ff';
    const w = od ? 5 : 4;
    c.fillRect(bullet.x - w / 2, bullet.y - 8, w, od ? 14 : 12);
  }
  c.shadowBlur = 0;

  // 敌机
  for (const enemy of b.enemies) {
    c.save();
    c.translate(enemy.x, enemy.y);
    c.fillStyle = enemy.def.color;
    c.shadowColor = enemy.def.color;
    c.shadowBlur = 10;
    const r = enemy.r;
    c.beginPath();
    if (enemy.def.shape === 'diamond') {
      c.moveTo(0, r); c.lineTo(r * 0.7, 0); c.lineTo(0, -r); c.lineTo(-r * 0.7, 0);
    } else if (enemy.def.shape === 'arrow') {
      c.moveTo(0, r); c.lineTo(r, -r * 0.6); c.lineTo(0, -r * 0.2); c.lineTo(-r, -r * 0.6);
    } else if (enemy.def.shape === 'square') {
      c.rect(-r * 0.8, -r * 0.8, r * 1.6, r * 1.6);
    } else {
      c.moveTo(0, r); c.lineTo(r, r * 0.2); c.lineTo(r * 0.7, -r); c.lineTo(-r * 0.7, -r); c.lineTo(-r, r * 0.2);
    }
    c.closePath(); c.fill();
    c.shadowBlur = 0;
    c.fillStyle = '#10182c';
    c.beginPath(); c.arc(0, 0, r * 0.28, 0, Math.PI * 2); c.fill();
    c.restore();
    // 小兵血条；Boss 不用这条，改为战场顶部固定、带名字的独立血条。
    if (enemy.type !== 'boss' && enemy.hp < enemy.maxHp) {
      const w = r * 2;
      c.fillStyle = 'rgba(0,0,0,.5)';
      c.fillRect(enemy.x - r, enemy.y - r - 9, w, 3);
      c.fillStyle = '#6fe39a';
      c.fillRect(enemy.x - r, enemy.y - r - 9, w * Math.max(0, enemy.hp / enemy.maxHp), 3);
    }
  }

  // 敌弹
  c.fillStyle = '#ff6b9d';
  c.shadowColor = '#ff5d8f';
  c.shadowBlur = 7;
  for (const eb of b.enemyBullets) {
    c.beginPath(); c.arc(eb.x, eb.y, eb.r, 0, Math.PI * 2); c.fill();
  }
  c.shadowBlur = 0;

  // 掉落道具
  for (const drop of b.drops) {
    const def = DROP_TYPES[drop.type];
    if (!def) continue;
    c.save();
    c.translate(drop.x, drop.y);
    c.shadowColor = def.color;
    c.shadowBlur = 14;
    c.fillStyle = 'rgba(6,12,26,.88)';
    c.beginPath(); c.arc(0, 0, 12, 0, Math.PI * 2); c.fill();
    c.strokeStyle = def.color;
    c.lineWidth = 2;
    c.stroke();
    c.shadowBlur = 0;
    c.fillStyle = def.color;
    c.font = 'bold 13px sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(def.glyph, 0, 1);
    c.restore();
  }
  c.textBaseline = 'alphabetic';

  // 粒子
  for (const particle of b.particles) {
    c.globalAlpha = Math.max(0, particle.life / particle.max);
    c.fillStyle = particle.color;
    c.fillRect(particle.x, particle.y, particle.size, particle.size);
  }
  c.globalAlpha = 1;

  // 飘字（拾取反馈）
  for (const float of b.floats) {
    c.globalAlpha = Math.max(0, float.life / float.max);
    c.fillStyle = float.color;
    c.font = 'bold 13px sans-serif';
    c.textAlign = 'center';
    c.fillText(float.text, float.x, float.y);
  }
  c.globalAlpha = 1;

  // 左上角增益状态：让玩家随时知道超频 / 护盾还剩多久
  const pills = [];
  if (overdrive) pills.push({ glyph: '⚡', text: `超频 ${Math.max(0, (b.overdriveUntil - Date.now()) / 1000).toFixed(1)}s`, color: '#ffe38a' });
  if (shieldOn) pills.push({ glyph: '⛨', text: `护盾 ${Math.ceil(b.shieldHp)}`, color: '#4de2ff' });
  pills.forEach((pill, index) => {
    const y = 10 + index * 24;
    c.fillStyle = 'rgba(6,12,26,.72)';
    c.fillRect(8, y, 108, 19);
    c.strokeStyle = pill.color;
    c.lineWidth = 1;
    c.strokeRect(8.5, y + 0.5, 107, 18);
    c.fillStyle = pill.color;
    c.font = 'bold 11px sans-serif';
    c.textAlign = 'left';
    c.fillText(`${pill.glyph} ${pill.text}`, 15, y + 13.5);
  });
  c.textAlign = 'center';

  // 进场 3 秒倒计时 / 开战提示
  c.textAlign = 'center';
  const t = typeof now === 'number' ? now : performance.now();
  if (b.phase === 'countdown') {
    const left = countdownSeconds(t);
    c.fillStyle = 'rgba(6,12,26,.62)';
    c.fillRect(0, 0, W, H);
    c.shadowColor = '#4de2ff';
    c.shadowBlur = 28;
    c.fillStyle = '#eaf2ff';
    c.font = 'bold 96px sans-serif';
    c.fillText(String(left), W / 2, H / 2 + 20);
    c.shadowBlur = 0;
    c.fillStyle = '#4de2ff';
    c.font = 'bold 22px sans-serif';
    c.fillText('秒后开始战斗', W / 2, H / 2 + 62);
    c.fillStyle = '#8ea3c8';
    c.font = '13px sans-serif';
    c.fillText('鼠标已锁定 · 科技准星跟随 · 方向键 / WASD · 自动射击 · P 暂停', W / 2, H / 2 + 96);
  } else if (b.wave === 0) {
    c.fillStyle = 'rgba(255,255,255,.9)';
    c.font = 'bold 26px sans-serif';
    c.fillText('开始战斗！', W / 2, H / 2);
  }

  // 科技准星：系统指针已隐藏并锁定，准星恒被钳制在战场内，Boss 在场时切警示色。
  // 倒计时期间准星可见，但飞机不会跟着动（飞机移动只在 playing 阶段生效）。
  const bossOnField = b.enemies.some((enemy) => enemy.type === 'boss');
  drawCrosshair(c, b.aim.x, b.aim.y, t, { locked: bossOnField });
}

/** 把战斗阶段同步到 DOM，便于真机冒烟与调试观测（不参与游戏逻辑）。 */
function syncBattleUi(now) {
  if (!canvas || !battle) return;
  const phase = battle.paused ? 'paused' : battle.phase;
  if (canvas.dataset.phase !== phase) canvas.dataset.phase = phase;
  if (phase === 'countdown') {
    canvas.dataset.countdown = String(countdownSeconds(now));
  } else if (canvas.dataset.countdown) {
    delete canvas.dataset.countdown;
  }
  // 增益状态与道具数量同步到 DOM，真机冒烟据此判定（不参与游戏逻辑）。
  const buffs = [];
  if (Date.now() < battle.overdriveUntil) buffs.push('overdrive');
  if (battle.shieldHp > 0 && Date.now() < battle.shieldUntil) buffs.push('shield');
  canvas.dataset.buffs = buffs.join(' ');
  canvas.dataset.drops = String(battle.drops.length);
  // v2.0.0 观测点：出战机型形态、准星是否启用、准星坐标（供真机冒烟判定）。
  canvas.dataset.ship = battle.shipId || '';
  canvas.dataset.crosshair = '1';
  canvas.dataset.aim = `${Math.round(battle.aim.x)},${Math.round(battle.aim.y)}`;
}

function loop(now) {
  if (!battle || battle.over) return;
  if (!battle.paused) {
    // 倒计时结束自动开战：不需要按 P，也不会停在「准备战斗」。
    if (battle.phase === 'countdown' && now >= battle.countdownEndsAt) {
      battle.phase = 'playing';
      lastTime = now;
    }
    if (battle.phase === 'playing') {
      const delta = Math.min(50, now - lastTime);
      lastTime = now;
      const steps = Math.max(1, Math.min(3, Math.round(delta / 16)));
      for (let i = 0; i < steps; i += 1) updateBattle();
    } else {
      // 暂停或倒计时期间仍重绘当前帧，但不推进物理。
      // 游戏开始前飞机不可移动：清空按键状态，避免倒计时按住方向键在开战瞬间窜出去。
      if (battle.phase === 'countdown') {
        for (const key of Object.keys(battle.keys)) battle.keys[key] = false;
      }
      lastTime = now;
    }
  } else {
    lastTime = now;
  }
  syncBattleUi(now);
  drawBattle(now);
  if (battle && !battle.over) rafId = requestAnimationFrame(loop);
}

/**
 * 结果提示条：统一写入 #result-box（无尽 / 副本 / 宝箱都复用它）。
 * @param {string} text 文案
 * @returns {void}
 */
function setResultBox(text) {
  const boxNode = $('#result-box');
  if (!boxNode) return;
  boxNode.textContent = text;
  boxNode.classList.remove('is-hidden');
}

/**
 * 无尽结算：按抵达波次发放奖励。
 * @param {number} wave 波次
 * @param {number} score 得分
 * @param {number} kills 击落
 * @returns {Promise<void>} 无
 */
async function settleEndless(wave, score, kills) {
  const result = await unwrap(API.gameAction('endlessFinish', { wave, score, kills }));
  if (!result.ok) return toast(result.error.message || '无尽结算失败');
  applySave(result.data.save);
  const reward = result.data.reward || {};
  setResultBox(`♾ 抵达第 ${reward.wave || wave} 波${reward.newRecord ? ' · 新纪录！' : ' · 奖励已发放'}`);
  renderResultReward(reward);
}

/**
 * 副本结算：按战果发放对应资源。
 * @param {string} type 副本 id
 * @param {object} base 战斗结果
 * @returns {Promise<void>} 无
 */
async function settleDungeon(type, base) {
  const result = await unwrap(API.gameAction('dungeonFinish', {
    type, win: base.win, score: base.score, kills: base.kills
  }));
  if (!result.ok) return toast(result.error.message || '副本结算失败');
  applySave(result.data.save);
  const reward = result.data.reward || {};
  setResultBox(`🗝 ${base.win ? '副本完成' : '副本中断'} · ${reward.label || '奖励'}已发放`);
  renderResultReward(reward);
}

function endBattle(win) {
  if (!battle || battle.over) return;
  battle.over = true;
  stopBattle();
  const ratio = battle.player.hp / battle.player.maxHp;
  const stars = win ? (ratio > 0.7 ? 3 : (ratio > 0.4 ? 2 : 1)) : 0;
  const base = {
    mode: battle.mode, dungeonType: battle.dungeonType, win,
    score: battle.score, kills: battle.kills, stars, wave: battle.wave,
    difficulty: battle.difficulty
  };
  if (battle.mode === 'endless') {
    // 无尽模式没有胜负，只有「撑到第几波」。
    lastResult = { ...base, levelId: 'endless', win: false };
    showResult(lastResult);
    settleEndless(battle.wave, battle.score, battle.kills);
    return;
  }
  if (battle.mode === 'dungeon') {
    lastResult = { ...base, levelId: battle.dungeonType };
    showResult(lastResult);
    settleDungeon(battle.dungeonType, base);
    return;
  }
  lastResult = { ...base, levelId: battle.level.id };
  showResult(lastResult);
  unwrap(API.gameFinish(battle.level.id, lastResult)).then((result) => {
    if (!result.ok) return toast(result.error.message || '结算失败');
    applySave(result.data.save);
    const reward = result.data.reward || {};
    const boxNode = $('#result-box');
    const chestBtn = $('#result-chests');
    const chestCatalog = (save.catalog && save.catalog.chests) || {};
    const def = chestCatalog[reward.box] || {};
    if (reward.chest || reward.chestOverflow) {
      if (boxNode) {
        if (reward.chest) {
          const wait = Math.max(0, (Number(reward.chest.readyAt) || 0) - nowMs());
          boxNode.textContent = `🎁 ${def.name || '宝箱'} 已存入宝箱存放栏，${formatDuration(wait)}后可开启`;
        } else {
          const comp = reward.chestCompensation || { coins: 0, diamonds: 0 };
          boxNode.textContent = `🎁 存放栏已满，${def.name || '宝箱'}已折算为 ${comp.coins} 金币 + ${comp.diamonds} 钻石`;
        }
        boxNode.classList.remove('is-hidden');
      }
      if (chestBtn) chestBtn.classList.remove('is-hidden');
    }
    renderResultReward(reward);
  });
}

function renderResultReward(reward) {
  if (!reward) return;
  const coins = $('#result-coins');
  const gems = $('#result-gems');
  const exp = $('#result-exp');
  if (coins) coins.textContent = `+${reward.coins || 0}`;
  if (gems) gems.textContent = `+${reward.diamonds || 0}`;
  if (exp) exp.textContent = `+${reward.exp || 0}`;
}

function showResult(result) {
  showScreen('result');
  const mode = result.mode || 'level';
  const title = $('#result-title');
  const stars = $('#result-stars');
  if (title) {
    const text = mode === 'endless' ? '♾ 无尽结束' : (mode === 'dungeon' ? '🗝 副本结算' : (result.win ? '任务完成' : '任务失败'));
    title.textContent = text;
    title.classList.toggle('fail', mode === 'level' && !result.win);
  }
  if (stars) {
    // 无尽 / 副本没有星级，清空避免显示三颗空心星造成误解。
    stars.textContent = mode === 'level'
      ? (result.win ? '★'.repeat(result.stars) + '☆'.repeat(3 - result.stars) : '☆☆☆')
      : (mode === 'endless' ? `第 ${result.wave} 波` : '');
    stars.classList.toggle('is-mode-label', mode !== 'level');
  }
  const score = $('#result-score');
  const kills = $('#result-kills');
  if (score) score.textContent = String(result.score);
  if (kills) kills.textContent = String(result.kills);
  const expNode = $('#result-exp');
  if (expNode) expNode.textContent = '+0';
  const boxNode = $('#result-box');
  if (boxNode) { boxNode.classList.add('is-hidden'); boxNode.textContent = ''; }
  const chestBtn = $('#result-chests');
  if (chestBtn) chestBtn.classList.add('is-hidden');
  const coins = $('#result-coins');
  const gems = $('#result-gems');
  if (coins) coins.textContent = '+0';
  if (gems) gems.textContent = '+0';
  // 下一关是否解锁
  const nextBtn = $('#result-next');
  if (nextBtn) {
    const levels = save.catalog.chapters.flatMap((ch) => ch.levels);
    const index = levels.findIndex((lv) => lv.id === result.levelId);
    const next = levels[index + 1];
    const isLevel = mode === 'level';
    nextBtn.disabled = !isLevel || !result.win || !next;
    nextBtn.dataset.next = isLevel && next ? next.id : '';
    nextBtn.classList.toggle('is-hidden', !isLevel);
  }
  const retryBtn = $('#result-retry');
  if (retryBtn) retryBtn.textContent = mode === 'endless' ? '再挑战一次' : '再打一次';
  const backBtn = $('#result-back');
  if (backBtn) {
    backBtn.textContent = mode === 'endless' ? '返回无尽' : (mode === 'dungeon' ? '返回副本' : '返回关卡');
    backBtn.dataset.back = mode === 'endless' ? 'endless' : (mode === 'dungeon' ? 'dungeons' : 'levels');
  }
}

/* ───────────────────── 事件绑定 ───────────────────── */

function bind() {
  window.addEventListener('resize', fitStage);
  $('#btn-home')?.addEventListener('click', () => showScreen('home'));
  // 首次进入章节先播开场剧情（铁砧与桌宠对话），看过之后直接进关卡列表。
  $('#home-start')?.addEventListener('click', () => {
    if (!save) return;
    // 当前章节 = 第一处还有未通关关卡的章节（全部通关则停在最后一章）。
    const chapters = save.catalog.chapters;
    const chapter = chapters.find((ch) => ch.levels.some((lv) => !(save.levels[lv.id] && save.levels[lv.id].cleared)))
      || chapters[chapters.length - 1];
    if (chapter && !chapterSeen(chapter)) playStory(chapter, () => showScreen('levels'));
    else showScreen('levels');
  });
  $('#home-profile')?.addEventListener('click', () => showScreen('profile'));
  $('#home-hangar')?.addEventListener('click', () => showScreen('hangar'));
  $('#home-shop')?.addEventListener('click', () => showScreen('shop'));
  $('#home-quests')?.addEventListener('click', () => showScreen('quests'));
  $('#home-endless')?.addEventListener('click', () => showScreen('endless'));
  $('#home-dungeons')?.addEventListener('click', () => showScreen('dungeons'));
  $('#home-codex')?.addEventListener('click', () => showScreen('codex'));
  // 关卡页「剧情回顾」：随时重看开场对话。
  $('#levels-story')?.addEventListener('click', () => {
    if (!save) return;
    const chapters = save.catalog.chapters;
    const chapter = chapters.find((ch) => ch.levels.some((lv) => !(save.levels[lv.id] && save.levels[lv.id].cleared)))
      || chapters[chapters.length - 1];
    if (chapter) playStory(chapter);
  });

  // ── 剧情弹层 ──
  $('#story-next')?.addEventListener('click', () => {
    if (storyIndex < storyQueue.length - 1) { storyIndex += 1; renderStoryStep(); }
    else closeStory();
  });
  $('#story-skip')?.addEventListener('click', closeStory);

  // ── Boss 简报 ──
  $('#boss-fight')?.addEventListener('click', () => {
    const level = pendingBossLevel;
    setModal('#boss-modal', false);
    if (!level) return;
    // 每次开战前都记录一次「已看简报」，关卡卡片可据此显示标记。
    storeStorySeen('boss', level.id);
    startBattle(level);
  });
  $('#boss-cancel')?.addEventListener('click', () => {
    pendingBossLevel = null;
    setModal('#boss-modal', false);
    showScreen('levels');
  });
  for (const btn of $$('[data-go]')) btn.addEventListener('click', () => showScreen(btn.dataset.go));

  // 宝箱入口：商店页与结算页都能一键跳到存放栏，避免「通关后找不到开启方式」。
  $('#shop-to-chests')?.addEventListener('click', () => showScreen('profile'));
  $('#result-chests')?.addEventListener('click', () => showScreen('profile'));

  $('#profile-checkin-btn')?.addEventListener('click', async () => {
    if (!API || typeof API.roleCheckin !== 'function') return toast('游戏接口不可用，请更新到最新版本');
    const result = await unwrap(API.roleCheckin());
    if (!result.ok) return toast(result.error.message || '签到失败');
    const data = result.data || {};
    if (data.profile) profile = data.profile;
    await refreshAccount();
    renderProfile();
    toast(data.already ? '今天已经签到过啦' : '签到成功，经验 +20');
  });

  $('#profile-tasks')?.addEventListener('click', async (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-task]') : null;
    if (!btn || btn.disabled) return;
    const result = await unwrap(API.roleTaskDone(btn.dataset.task));
    if (!result.ok) return toast(result.error.message || '任务提交失败');
    const data = result.data || {};
    if (data.profile) profile = data.profile;
    await refreshAccount();
    renderProfile();
    toast(data.already ? '这个任务今天已经完成过' : '任务完成，经验到账');
  });

  $('#profile-attrs')?.addEventListener('click', async (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-attr]') : null;
    if (!btn || btn.disabled) return;
    const result = await unwrap(API.roleAllocate(btn.dataset.attr));
    if (!result.ok) return toast(result.error.message || '加点失败');
    if (result.data) profile = result.data;
    await refreshAccount();
    renderProfile();
    toast('属性点已分配，战机加成立即生效');
  });

  $('#chest-slots')?.addEventListener('click', async (event) => {
    // 钻石加速：先把倒计时拉满，再让玩家点开启（省一次误触）。
    const speedBtn = event.target && event.target.closest ? event.target.closest('[data-chest-speed]') : null;
    if (speedBtn) {
      const result = await unwrap(API.gameAction('chestSpeedUp', { chestId: speedBtn.dataset.chestSpeed }));
      if (!result.ok) return toast(result.error.message || '加速失败');
      applySave(result.data.save);
      renderWallet();
      renderProfile();
      toast(`已用 ◆${result.data.cost} 加速，宝箱可以开启了`);
      return;
    }
    const btn = event.target && event.target.closest ? event.target.closest('[data-chest-open]') : null;
    if (!btn || btn.disabled) return;
    const result = await unwrap(API.gameAction('chestOpen', { chestId: btn.dataset.chestOpen }));
    if (!result.ok) return toast(result.error.message || '开启失败');
    applySave(result.data.save);
    renderWallet();
    renderProfile();
    showBoxReward(result.data.reward);
  });

  // 宝箱倒计时每秒刷新（只在角色形象页更新 DOM，不做无谓重排）。
  setInterval(updateChestTimers, 1000);

  // 难度切换：锁定档保留点击能力，点中即按主进程文案提示，不进入关卡。
  $('#difficulty-bar')?.addEventListener('click', (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-difficulty]') : null;
    if (!btn || !save) return;
    const diff = btn.dataset.difficulty;
    if (!difficultyUnlocked(diff)) {
      const hints = save.catalog.unlockHints || {};
      toast(hints[diff] || '该难度尚未解锁');
      return;
    }
    currentDifficulty = diff;
    renderLevels();
  });

  $('#level-list')?.addEventListener('click', (event) => {
    const target = event.target && event.target.closest ? event.target : null;
    // 章节标题上的「剧情」按钮：随时重看该章开场。
    const storyBtn = target && target.closest('[data-story]');
    if (storyBtn) {
      if (storyBtn.getAttribute('aria-disabled') === 'true') return;
      const chapter = save.catalog.chapters.find((ch) => ch.id === storyBtn.dataset.story);
      if (chapter) playStory(chapter);
      return;
    }
    const card = target && target.closest('[data-level]');
    if (!card || card.getAttribute('aria-disabled') === 'true') return;
    const level = save.catalog.chapters.flatMap((ch) => ch.levels).find((lv) => lv.id === card.dataset.level);
    if (!level) return;
    const chapter = save.catalog.chapters.find((ch) => ch.levels.some((lv) => lv.id === level.id));
    // 第一次踏进新章节：先播这一章的开场剧情，播完自动进入该关。
    if (chapter && !chapterSeen(chapter)) {
      playStory(chapter, () => enterLevel(level));
      return;
    }
    enterLevel(level);
  });

  // ── 任务页签与领取 ──
  for (const tab of $$('[data-quest-tab]')) {
    tab.addEventListener('click', () => { questTab = tab.dataset.questTab === 'daily' ? 'daily' : 'main'; renderQuests(); });
  }
  $('#quest-list')?.addEventListener('click', async (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-quest]') : null;
    if (!btn || btn.disabled) return;
    const result = await unwrap(API.gameAction('claimQuest', { scope: btn.dataset.claimScope, questId: btn.dataset.quest }));
    if (!result.ok) return toast(result.error.message || '领取失败');
    applySave(result.data.save);
    renderQuests();
    renderHome();
    const got = result.data.got || {};
    if (got.chest) toast(`任务完成：宝箱已存入存放栏`);
    else toast(`任务奖励已到账：${formatReward({ coins: got.coins, diamonds: got.diamonds, exp: got.exp, part: got.part })}`);
  });

  // ── 无尽模式 ──
  $('#endless-start')?.addEventListener('click', startEndless);

  // ── 每日副本 ──
  $('#dungeon-list')?.addEventListener('click', async (event) => {
    const challenge = event.target.closest ? event.target.closest('[data-dungeon]') : null;
    if (challenge && !challenge.disabled) {
      const type = challenge.dataset.dungeon;
      const result = await unwrap(API.gameAction('dungeonStart', { type }));
      if (!result.ok) return toast(result.error.message || '进入副本失败');
      applySave(result.data.save);
      const dungeon = result.data.dungeon;
      // 复用战斗引擎：副本就是一个固定波次的短关卡。
      startBattle({
        id: `dungeon-${type}`, name: dungeon.name, waves: dungeon.waves,
        hp: dungeon.hp, speed: dungeon.speed, boss: false, coins: 0, diamonds: 0
      }, { mode: 'dungeon', dungeonType: type });
      return;
    }
    const buy = event.target.closest ? event.target.closest('[data-dungeon-buy]') : null;
    if (buy) {
      const result = await unwrap(API.gameAction('buyDungeonAttempt', { type: buy.dataset.dungeonBuy }));
      if (!result.ok) return toast(result.error.message || '购买失败');
      applySave(result.data.save);
      renderDungeons();
      renderWallet();
      toast(`已购买 1 次额外挑战（◆${result.data.cost}）`);
    }
  });

  $('#battle-pause')?.addEventListener('click', togglePause);
  $('#battle-resume')?.addEventListener('click', togglePause);
  $('#battle-quit')?.addEventListener('click', () => showScreen('levels'));
  document.addEventListener('keydown', (event) => {
    if (currentScreen !== 'battle') return;
    if (event.code === 'KeyP' || event.code === 'Escape') { togglePause(); return; }
    // 游戏开始前（倒计时 / 暂停）飞机不可移动，方向键一律不生效。
    if (battle && battle.phase === 'playing' && !battle.paused
      && Object.prototype.hasOwnProperty.call(battle.keys, event.code)) {
      battle.keys[event.code] = true;
      event.preventDefault();
    }
  });
  document.addEventListener('keyup', (event) => {
    if (battle && Object.prototype.hasOwnProperty.call(battle.keys, event.code)) battle.keys[event.code] = false;
  });
  if (canvas) {
    /**
     * 鼠标 / 触摸 → 准星坐标。Pointer Lock 下用 movementX/Y 累加，
     * 否则按 clientX/Y 归一化；两条路径都硬钳制在 480×800 战场内，
     * 指针永远跑不出屏幕。只有 playing 阶段飞机才跟随准星。
     */
    const onPointerMove = (event) => {
      if (!battle || currentScreen !== 'battle' || battle.over) return;
      const b = battle;
      const rect = canvas.getBoundingClientRect();
      const rw = rect.width > 0 ? rect.width : W;
      const rh = rect.height > 0 ? rect.height : H;
      if (pointerLocked && !event.touches) {
        b.aim.x += (event.movementX || 0) / (rw / W);
        b.aim.y += (event.movementY || 0) / (rh / H);
      } else {
        const clientX = event.touches ? event.touches[0].clientX : event.clientX;
        const clientY = event.touches ? event.touches[0].clientY : event.clientY;
        b.aim.x = (clientX - rect.left) / rw * W;
        b.aim.y = (clientY - rect.top) / rh * H;
      }
      b.aim.x = Math.max(12, Math.min(W - 12, b.aim.x));
      b.aim.y = Math.max(12, Math.min(H - 12, b.aim.y));
      if (b.phase === 'playing' && !b.paused) {
        b.player.x = Math.max(20, Math.min(W - 20, b.aim.x));
        b.player.y = Math.max(H / 2, Math.min(H - 30, b.aim.y));
      }
    };
    // 监听 document：Pointer Lock 后 mousemove 不再只落在 canvas 上。
    document.addEventListener('mousemove', onPointerMove);
    canvas.addEventListener('touchmove', (event) => { onPointerMove(event); event.preventDefault(); }, { passive: false });
  }

  $('#result-retry')?.addEventListener('click', () => {
    if (!lastResult) return;
    if (lastResult.mode === 'endless') return startEndless();
    // 副本次数已在开始时扣除，重试需要重新扣次数，交给副本页决定。
    if (lastResult.mode === 'dungeon') return showScreen('dungeons');
    const level = save.catalog.chapters.flatMap((ch) => ch.levels).find((lv) => lv.id === lastResult.levelId);
    if (level) startBattle(level);
  });
  $('#result-back')?.addEventListener('click', (event) => {
    const target = (event.currentTarget && event.currentTarget.dataset.back) || 'levels';
    showScreen(target);
  });
  $('#result-next')?.addEventListener('click', (event) => {
    const id = event.currentTarget.dataset.next;
    if (!id) return;
    const level = save.catalog.chapters.flatMap((ch) => ch.levels).find((lv) => lv.id === id);
    if (level) startBattle(level);
  });

  $('#plane-list')?.addEventListener('click', async (event) => {
    const target = event.target;
    const smeltBtn = target && target.closest ? target.closest('[data-smelt]') : null;
    if (smeltBtn && !smeltBtn.disabled) {
      const plane = save.planes.find((p) => p.uid === smeltBtn.dataset.smelt);
      if (plane) showSmeltConfirm(plane);
      return;
    }
    const refineBtn = target && target.closest ? target.closest('[data-refine]') : null;
    if (refineBtn && !refineBtn.disabled) {
      const result = await unwrap(API.gameAction('refinePlane', { uid: refineBtn.dataset.refine }));
      if (!result.ok) return toast(result.error.message || '精炼失败');
      applySave(result.data.save);
      renderHangar();
      toast(`精炼成功：${planeDef(result.data.plane).name} Lv.${result.data.plane.level}`);
      return;
    }
    const equipBtn = target && target.closest ? target.closest('[data-equip]') : null;
    if (equipBtn && !equipBtn.disabled) {
      const result = await unwrap(API.gameAction('selectPlane', { uid: equipBtn.dataset.equip }));
      if (!result.ok) return toast(result.error.message || '出战设置失败');
      applySave(result.data.save);
      renderHangar();
      renderHome();
      drawHomeShip();
      return toast('已设置为出战战机');
    }
    const card = target && target.closest ? target.closest('[data-uid]') : null;
    if (card) { selectedUid = card.dataset.uid; renderHangar(); }
  });

  $('#part-list')?.addEventListener('click', async (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-part]') : null;
    if (!btn) return;
    if (!selectedUid) return toast('请先点选一架战机');
    const result = await unwrap(API.gameAction('equipPart', { planeUid: selectedUid, partId: btn.dataset.part, mode: 'equip' }));
    if (!result.ok) return toast(result.error.message || '装配失败');
    applySave(result.data.save);
    renderHangar();
    toast('配件已装配');
  });

  $('#selected-plane')?.addEventListener('click', async (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('[data-unequip]') : null;
    if (!btn) return;
    const result = await unwrap(API.gameAction('equipPart', { planeUid: selectedUid, partId: btn.dataset.unequip, mode: 'unequip' }));
    if (!result.ok) return toast(result.error.message || '卸下失败');
    applySave(result.data.save);
    renderHangar();
    toast('配件已卸下');
  });

  $('#btn-synth-plane')?.addEventListener('click', async () => {
    const uidA = $('#synth-a')?.value;
    const uidB = $('#synth-b')?.value;
    const result = await unwrap(API.gameAction('synthPlane', { uidA, uidB }));
    if (!result.ok) return toast(result.error.message || '合成失败');
    applySave(result.data.save);
    selectedUid = result.data.plane.uid;
    renderHangar();
    toast(`合成成功！${planeDef(result.data.plane).name} Lv.${result.data.plane.level}`);
  });

  $('#btn-synth-mech')?.addEventListener('click', async () => {
    const uidA = $('#synth-a')?.value;
    const uidB = $('#synth-b')?.value;
    const result = await unwrap(API.gameAction('synthMech', { uidA, uidB }));
    if (!result.ok) return toast(result.error.message || '合成失败');
    applySave(result.data.save);
    selectedUid = result.data.plane.uid;
    renderHangar();
    toast(`机甲合成成功！${planeDef(result.data.plane).name} Lv.1`);
  });

  $('#upgrade-box')?.addEventListener('click', async (event) => {
    const refineBtn = event.target.closest ? event.target.closest('[data-refine-plane]') : null;
    if (refineBtn) {
      const result = await unwrap(API.gameAction('refinePlane', { uid: refineBtn.dataset.refinePlane }));
      if (!result.ok) return toast(result.error.message || '精炼失败');
      applySave(result.data.save);
      renderHangar();
      toast(`精炼成功：${planeDef(result.data.plane).name} Lv.${result.data.plane.level}`);
      return;
    }
    const planeBtn = event.target.closest ? event.target.closest('[data-upgrade-plane]') : null;
    if (planeBtn && !planeBtn.disabled) {
      const result = await unwrap(API.gameAction('upgradePlane', { uid: planeBtn.dataset.upgradePlane }));
      if (!result.ok) return toast(result.error.message || '升级失败');
      applySave(result.data.save);
      renderHangar();
      renderHome();
      toast(`升级成功：${planeDef(result.data.plane).name} Lv.${result.data.plane.level}`);
      return;
    }
    const partBtn = event.target.closest ? event.target.closest('[data-upgrade-part]') : null;
    if (partBtn && !partBtn.disabled) {
      const result = await unwrap(API.gameAction('upgradePart', { partId: partBtn.dataset.upgradePart }));
      if (!result.ok) return toast(result.error.message || '升级失败');
      applySave(result.data.save);
      renderHangar();
      const name = save.catalog.parts[partBtn.dataset.upgradePart];
      toast(`配件强化成功：${name ? name.name : '配件'} Lv.${result.data.level}`);
    }
  });

  $('#btn-upgrade-mech')?.addEventListener('click', async () => {
    const mechUid = selectedUid;
    const materialUid = $('#mech-material')?.value;
    const result = await unwrap(API.gameAction('upgradeMech', { mechUid, materialUid }));
    if (!result.ok) return toast(result.error.message || '升级失败');
    applySave(result.data.save);
    renderHangar();
    toast(`机甲升级成功！Lv.${result.data.plane.level}`);
  });

  $('#wargod-panel')?.addEventListener('click', async (event) => {
    const btn = event.target && event.target.closest ? event.target.closest('#btn-synth-wargod') : null;
    if (!btn) return;
    const result = await unwrap(API.gameAction('synthWargod', {
      uidA: $('#wargod-a')?.value, uidB: $('#wargod-b')?.value
    }));
    if (!result.ok) return toast(result.error.message || '战神合成失败');
    applySave(result.data.save);
    selectedUid = result.data.plane.uid;
    renderHangar();
    toast(`战神合成成功！Lv.${result.data.wargod.level}/3`);
  });

  // 商店统一事件委托：覆盖单抽 / 十连 / 概率弹层，避免新增按钮漏绑（R2）。
  $('#screen-shop')?.addEventListener('click', async (event) => {
    const oddsTab = event.target && event.target.closest ? event.target.closest('[data-odds-box]') : null;
    if (oddsTab) { renderOddsModal(oddsTab.dataset.oddsBox); return; }
    const buy = event.target && event.target.closest ? event.target.closest('.buy-btn') : null;
    if (buy && !buy.disabled) {
      const count = Number(buy.dataset.count) === 10 ? 10 : 1;
      const action = count === 10 ? 'boxOpen10' : 'boxOpen';
      const result = await unwrap(API.gameAction(action, { boxId: buy.dataset.box, currency: buy.dataset.currency }));
      if (!result.ok) return toast(result.error.message || '开箱失败');
      applySave(result.data.save);
      renderShop();
      if (count === 10 && Array.isArray(result.data.rewards)) showBox10Result(result.data.rewards);
      else showBoxReward(result.data.reward);
      return;
    }
  });
  $('#shop-odds')?.addEventListener('click', () => { renderOddsModal(oddsBoxId); setModal('#odds-modal', true); });
  $('#odds-close')?.addEventListener('click', () => setModal('#odds-modal', false));
  $('#odds-modal')?.addEventListener('click', (event) => {
    if (event.target === $('#odds-modal')) setModal('#odds-modal', false);
  });
  $('#box10-close')?.addEventListener('click', () => setModal('#box10-modal', false));
  $('#box10-modal')?.addEventListener('click', (event) => {
    if (event.target === $('#box10-modal')) setModal('#box10-modal', false);
  });
  $('#smelt-cancel')?.addEventListener('click', () => setModal('#smelt-modal', false));
  $('#smelt-modal')?.addEventListener('click', (event) => {
    if (event.target === $('#smelt-modal')) setModal('#smelt-modal', false);
  });
  $('#smelt-confirm')?.addEventListener('click', async () => {
    const uid = $('#smelt-detail')?.dataset.uid;
    if (!uid) return;
    const result = await unwrap(API.gameAction('smeltPlane', { uid }));
    if (!result.ok) return toast(result.error.message || '熔炼失败');
    setModal('#smelt-modal', false);
    applySave(result.data.save);
    renderHangar();
    toast(`熔炼完成：星尘 +${result.data.gain.stardust} / 金币 +${result.data.gain.coins}`);
  });
  $('#box-close')?.addEventListener('click', () => setBoxModal(false));
  $('#box-modal')?.addEventListener('click', (event) => {
    if (event.target === $('#box-modal')) setBoxModal(false);
  });
}

function togglePause() {
  if (!battle || battle.over) return;
  const now = performance.now();
  battle.paused = !battle.paused;
  // 暂停期间倒计时冻结：恢复时把暂停时长补回截止时间，避免一暂停就直接跳过倒计时。
  if (battle.paused) {
    battle.pauseStartedAt = now;
    // 暂停时释放系统指针，玩家才点得到「继续战斗」按钮。
    unlockPointer();
  } else {
    if (battle.phase === 'countdown' && battle.pauseStartedAt) {
      battle.countdownEndsAt += now - battle.pauseStartedAt;
    }
    battle.pauseStartedAt = 0;
    // 恢复战斗时把指针重新锁回战场。
    lockPointer();
  }
  lastTime = now;
  const overlay = $('#battle-overlay');
  if (!overlay) return;
  overlay.classList.toggle('is-hidden', !battle.paused);
  const title = $('#battle-overlay-title');
  const tip = $('#battle-overlay-tip');
  if (battle.paused) {
    if (title) title.textContent = '⏸ 已暂停';
    if (tip) tip.textContent = '按 P 或点击继续';
  }
}

/**
 * QA 钩子：仅供真机冒烟在战斗内注入道具，验证「掉落 → 拾取 → 生效」链路。
 * 正式玩法不会调用，也不写入存档。
 */
window.__thunderDebug = {
  drop(type) {
    if (!battle || battle.over || battle.phase !== 'playing') return false;
    if (!DROP_TYPES[type]) return false;
    battle.drops.push({ x: battle.player.x, y: battle.player.y - 70, vy: 1.1, type, t: 0 });
    return true;
  },
  damage(amount) {
    if (!battle || battle.over) return false;
    battle.player.hp = Math.max(1, battle.player.hp - Math.abs(Number(amount) || 1));
    return true;
  },
  /** 直接召出 Boss，验证顶部独立血条与名字（正式玩法不会调用）。 */
  spawnBoss() {
    if (!battle || battle.over || battle.phase !== 'playing') return false;
    if (!battle.enemies.some((enemy) => enemy.type === 'boss')) {
      // 无尽模式 waves = Infinity，必须夹成有限波次，否则血量变 Infinity / NaN%。
      const wave = Number.isFinite(battle.waves) ? Math.min(battle.waves, 30) : 1;
      const hp = Math.max(1, Math.round(ENEMY_TYPES.boss.hp * battle.hpMul * (1 + wave * 0.12)));
      battle.enemies.push({
        type: 'boss', def: ENEMY_TYPES.boss,
        x: W / 2, y: 92, hp, maxHp: hp,
        speed: ENEMY_TYPES.boss.speed * battle.speedMul,
        fireCd: 30, dir: 0, phase: 0, r: ENEMY_TYPES.boss.size
      });
      battle.bossSpawned = true;
    }
    return true;
  },
  /** 对 Boss 造成伤害，验证独立血条按比例下降。 */
  hitBoss(amount) {
    if (!battle) return false;
    const boss = battle.enemies.find((enemy) => enemy.type === 'boss');
    if (!boss) return false;
    boss.hp = Math.max(1, boss.hp - Math.abs(Number(amount) || 1));
    return true;
  },
  state() {
    if (!battle) return null;
    return {
      mode: battle.mode,
      phase: battle.phase,
      ship: battle.shipId,
      hp: Math.round(battle.player.hp),
      maxHp: battle.player.maxHp,
      shieldHp: battle.shieldHp,
      overdrive: Date.now() < battle.overdriveUntil,
      drops: battle.drops.length,
      buffs: canvas ? canvas.dataset.buffs : '',
      player: `${Math.round(battle.player.x)},${Math.round(battle.player.y)}`,
      aim: `${Math.round(battle.aim.x)},${Math.round(battle.aim.y)}`,
      bossHp: canvas ? canvas.dataset.bossHp || '' : ''
    };
  }
};

/* ───────────────────── 启动 ───────────────────── */

async function boot() {
  bind();
  if (!API || typeof API.gameState !== 'function') {
    toast('游戏接口不可用，请更新到最新版本');
    return;
  }
  const result = await unwrap(API.gameState());
  if (!result.ok) {
    toast(result.error.message || '读取存档失败');
    return;
  }
  applySave(result.data);
  showScreen('home');
}

boot();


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
