/* 贪吃蛇大作战：纯数据层。可单测，不依赖 DOM / Canvas / IPC。 */

export const SAVE_KEY = 'buddy-snake-battle.v1';

export const SKINS = Object.freeze([
  Object.freeze({ id: 'classic', name: '经典红', price: 0, rarity: '基础', colors: ['#ff3b46', '#e51e35'], pattern: 'solid', desc: '最初的红色小蛇，永远免费。' }),
  Object.freeze({ id: 'panda', name: '熊猫团子', price: 90, rarity: '稀有', colors: ['#f7f7f7', '#191a22'], pattern: 'panda', desc: '黑白相间，圆滚滚的经典皮肤。' }),
  Object.freeze({ id: 'aurora', name: '极光糖', price: 140, rarity: '稀有', colors: ['#63e6ff', '#8c6dff', '#ff77c8'], pattern: 'gradient', desc: '把极光绕在身上，转弯时流光溢彩。' }),
  Object.freeze({ id: 'ocean', name: '海盐气泡', price: 180, rarity: '史诗', colors: ['#38bdf8', '#0e7490', '#a5f3fc'], pattern: 'bubbles', desc: '蓝海气泡，每一节都亮晶晶。' }),
  Object.freeze({ id: 'sakura', name: '樱花布丁', price: 220, rarity: '史诗', colors: ['#ff9ac1', '#ff5f95', '#ffe1ed'], pattern: 'petals', desc: '粉色花瓣随蛇身缓缓铺开。' }),
  Object.freeze({ id: 'neon', name: '霓虹回路', price: 280, rarity: '传说', colors: ['#102a43', '#00e5ff', '#7c3aed'], pattern: 'circuit', desc: '赛博网格与霓虹描边的专业竞技皮肤。' }),
  Object.freeze({ id: 'gold', name: '冠军金', price: 360, rarity: '传说', colors: ['#ffd45e', '#f59e0b'], pattern: 'stripes', desc: '只靠对局排名奖励兑换的荣誉金。' }),
  Object.freeze({ id: 'galaxy', name: '星河', price: 480, rarity: '典藏', colors: ['#312e81', '#7c3aed', '#22d3ee'], pattern: 'stars', desc: '深邃星河，蛇头自带星芒。' })
]);

export const SKIN_BY_ID = Object.freeze(new Map(SKINS.map((skin) => [skin.id, skin])));
export const MODES = Object.freeze({ endless: '无尽模式', team: '团战模式' });
export const AI_NAMES = Object.freeze([
  '小可爱～', 'Kiss', '好好先生', '楚楚', '热心男子', '夜航星', '布丁', '奶盖', '闪电', '星星糖'
]);

function clampInt(value, min, max, fallback = min) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** 默认存档：零充值、零初始金币，皮肤只靠对局奖励购买。 */
export function createDefaultSave() {
  return {
    version: 1,
    coins: 0,
    owned: ['classic'],
    active: 'classic',
    bestLength: 0,
    bestRank: 0,
    matches: 0,
    kills: 0,
    totalFood: 0,
    history: []
  };
}

export function normalizeSave(raw) {
  const base = createDefaultSave();
  if (!raw || typeof raw !== 'object') return base;
  const known = Array.isArray(raw.owned) ? raw.owned.filter((id) => SKIN_BY_ID.has(id) && id !== 'classic') : [];
  const owned = ['classic', ...new Set(known)];
  const active = SKIN_BY_ID.has(raw.active) && owned.includes(raw.active) ? raw.active : 'classic';
  const history = Array.isArray(raw.history)
    ? raw.history.filter((item) => item && typeof item === 'object' && !Array.isArray(item)).slice(0, 20)
    : [];
  return {
    version: 1,
    coins: clampInt(raw.coins, 0, 99999999, 0),
    owned,
    active,
    bestLength: clampInt(raw.bestLength, 0, 999999, 0),
    bestRank: clampInt(raw.bestRank, 0, 10, 0),
    matches: clampInt(raw.matches, 0, 999999, 0),
    kills: clampInt(raw.kills, 0, 999999, 0),
    totalFood: clampInt(raw.totalFood, 0, 9999999, 0),
    history
  };
}

export function loadSave(storage = globalThis.localStorage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return createDefaultSave();
    return normalizeSave(JSON.parse(storage.getItem(SAVE_KEY) || 'null'));
  } catch (_) {
    return createDefaultSave();
  }
}

export function writeSave(storage, save) {
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    storage.setItem(SAVE_KEY, JSON.stringify(normalizeSave(save)));
    return true;
  } catch (_) {
    return false;
  }
}

/** 一局奖励：只由排名、长度、击杀、拾取与模式决定，没有任何充值或广告加成。 */
export function rankReward(match = {}) {
  const rank = clampInt(match.rank, 1, 10, 10);
  const total = clampInt(match.total, 2, 10, 10);
  const length = clampInt(match.length, 0, 9999, 0);
  const kills = clampInt(match.kills, 0, 999, 0);
  const food = clampInt(match.food, 0, 9999, 0);
  const mode = match.mode === 'team' ? 'team' : 'endless';
  const rankBonus = Math.max(0, total - rank) * 8;
  const lengthBonus = Math.floor(length / 15);
  const killBonus = kills * 18;
  const foodBonus = Math.floor(food / 10);
  const modeBonus = mode === 'team' ? 10 : 0;
  const totalCoins = Math.max(5, rankBonus + lengthBonus + killBonus + foodBonus + modeBonus);
  return { rankBonus, lengthBonus, killBonus, foodBonus, modeBonus, total: totalCoins };
}

/** 本局超越的百分比，用于结算页展示。 */
export function percentile(rank, total = 10) {
  const r = clampInt(rank, 1, total, total);
  return Math.max(0, Math.round(((total - r) / total) * 1000) / 10);
}

export function rankTitle(rank) {
  if (rank === 1) return '蛇王';
  if (rank <= 3) return '巅峰蛇';
  if (rank <= 5) return '精英蛇';
  return '成长中';
}

/** 结算落盘：奖励金币、更新纪录与本机排行榜。 */
export function applyMatch(save, match = {}) {
  const current = normalizeSave(save);
  const reward = rankReward(match);
  const rank = clampInt(match.rank, 1, 10, 10);
  const length = clampInt(match.length, 0, 9999, 0);
  const kills = clampInt(match.kills, 0, 999, 0);
  const food = clampInt(match.food, 0, 9999, 0);
  const mode = match.mode === 'team' ? 'team' : 'endless';
  const entry = {
    at: Number(match.at) || Date.now(),
    rank,
    total: clampInt(match.total, 2, 10, 10),
    length,
    kills,
    food,
    mode,
    coins: reward.total,
    percentile: percentile(rank, clampInt(match.total, 2, 10, 10))
  };
  const next = {
    ...current,
    coins: current.coins + reward.total,
    bestLength: Math.max(current.bestLength, length),
    bestRank: current.bestRank === 0 ? rank : Math.min(current.bestRank, rank),
    matches: current.matches + 1,
    kills: current.kills + kills,
    totalFood: current.totalFood + food,
    history: [entry, ...current.history].slice(0, 20)
  };
  return { save: next, reward, entry };
}

/** 购买皮肤：金币不足或已拥有都不会扣款；购买成功后自动装备。 */
export function purchaseSkin(save, skinId) {
  const current = normalizeSave(save);
  const skin = SKIN_BY_ID.get(skinId);
  if (!skin) return { ok: false, save: current, error: '没有这件时装' };
  if (current.owned.includes(skinId)) {
    return { ok: true, save: { ...current, active: skinId }, alreadyOwned: true, skin };
  }
  if (current.coins < skin.price) return { ok: false, save: current, error: `还差 ${skin.price - current.coins} 金币` };
  return {
    ok: true,
    skin,
    save: { ...current, coins: current.coins - skin.price, owned: [...current.owned, skinId], active: skinId }
  };
}

export function equipSkin(save, skinId) {
  const current = normalizeSave(save);
  if (!current.owned.includes(skinId)) return { ok: false, save: current, error: '尚未拥有这件时装' };
  return { ok: true, save: { ...current, active: skinId } };
}

/** 本地排行榜：按金币奖励排序，其次按长度。 */
export function leaderboard(save) {
  return normalizeSave(save).history
    .sort((a, b) => b.coins - a.coins || b.length - a.length || a.at - b.at)
    .slice(0, 10)
    .map((item, index) => ({ ...item, index: index + 1 }));
}
