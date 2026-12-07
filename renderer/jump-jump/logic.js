'use strict';

/**
 * 跳一跳核心规则（纯逻辑，零 DOM / 零 Electron 依赖）。
 *
 * 玩法参考当前最热门的「跳一跳 3D / 方块跳跃」一类：按住蓄力 → 松手起跳，
 * 精准落在方块中心得分并有连击加成，落到特殊方块（音乐盒 / 便利店 / 魔方 /
 * 井盖）触发额外加分，方块间距随分数逐步拉大。
 *
 * 用 UMD 写法：浏览器直接 <script> 引入后挂 window.JumpJumpLogic，
 * Node 测试可 require 同一份文件，保证测的就是实际运行的代码。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JumpJumpLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** 最短跳跃距离（屏幕像素，世界坐标同尺度）。 */
  const MIN_JUMP = 42;
  /** 最长跳跃距离：足够覆盖后期最大平台间距。 */
  const MAX_JUMP = 230;
  /** 中心命中半径 = 平台半宽 × 该系数。 */
  const CENTER_RATIO = 0.3;
  /** 落在平台上的判定半径 = 平台半宽 × 该系数（略宽松，容错边角）。 */
  const LAND_RATIO = 0.96;
  /** 连击加成的计数上限，避免分数无限膨胀。 */
  const MAX_COMBO_STEP = 10;

  /** 特殊方块：落到中心才触发额外分。 */
  const SPECIALS = Object.freeze([
    Object.freeze({ type: 'music', label: '音乐盒', glyph: '♪', color: '#ff8ac4', bonus: 30 }),
    Object.freeze({ type: 'store', label: '便利店', glyph: '▦', color: '#7ce0a8', bonus: 15 }),
    Object.freeze({ type: 'cube', label: '魔方', glyph: '◈', color: '#8ab4ff', bonus: 10 }),
    Object.freeze({ type: 'manhole', label: '井盖', glyph: '◎', color: '#c7cbd8', bonus: 5 })
  ]);

  /**
   * 数值夹取。
   * @param {number} value 输入
   * @param {number} low 下界
   * @param {number} high 上界
   * @returns {number} 夹取结果
   */
  function clamp(value, low, high) {
    const n = Number(value);
    if (!Number.isFinite(n)) return low;
    return Math.min(high, Math.max(low, n));
  }

  /**
   * 蓄力值归一化为 0..1。
   * @param {number} charge 原始蓄力
   * @returns {number} 归一化蓄力
   */
  function chargeToPower(charge) {
    return clamp(charge, 0, 1);
  }

  /**
   * 蓄力 → 跳跃距离（线性映射，满蓄力可跨越最远平台）。
   * @param {number} charge 蓄力 0..1
   * @returns {number} 跳跃距离
   */
  function powerToDistance(charge) {
    return MIN_JUMP + (MAX_JUMP - MIN_JUMP) * chargeToPower(charge);
  }

  /**
   * 由当前平台生成下一个平台。
   * @param {{x:number,y:number}} previous 上一块平台中心
   * @param {number} index 新平台序号（0 为第一块）
   * @param {()=>number} [rng] 随机源，注入以便确定性测试
   * @returns {object} 新平台
   */
  function nextPlatform(previous, index, rng) {
    const random = typeof rng === 'function' ? rng : Math.random;
    const step = Number(index) || 0;
    // 难度随进度上升：间距变大、平台变小，但设上限保证仍可命中。
    const difficulty = clamp(step / 32, 0, 1);
    const angle = -0.95 + random() * 1.9; // 相对屏幕正上方 ±54°
    const distance = 72 + difficulty * 58 + random() * 24;
    const halfW = Math.round(36 - difficulty * 13);
    const halfD = Math.round(halfW * 0.58);

    const platform = {
      x: (Number(previous && previous.x) || 0) + Math.sin(angle) * distance,
      y: (Number(previous && previous.y) || 0) - Math.cos(angle) * distance,
      halfW,
      halfD,
      special: false,
      type: 'normal',
      label: '',
      glyph: '',
      color: '',
      bonus: 0,
      specialTaken: false
    };

    // 前三块保持普通，之后有概率出现特殊方块。
    if (step > 2 && random() < 0.18) {
      const special = SPECIALS[Math.min(SPECIALS.length - 1, Math.floor(random() * SPECIALS.length))];
      platform.special = true;
      platform.type = special.type;
      platform.label = special.label;
      platform.glyph = special.glyph;
      platform.color = special.color;
      platform.bonus = special.bonus;
    }
    return platform;
  }

  /**
   * 判定落点相对目标平台的结果。
   * @param {{x:number,y:number}} landing 落点世界坐标
   * @param {object} platform 目标平台
   * @returns {{onPlatform:boolean, center:boolean, distance:number}}
   */
  function judgeLanding(landing, platform) {
    const dx = (Number(landing && landing.x) || 0) - (Number(platform && platform.x) || 0);
    const dy = (Number(landing && landing.y) || 0) - (Number(platform && platform.y) || 0);
    const distance = Math.hypot(dx, dy);
    const halfW = Math.max(1, Number(platform && platform.halfW) || 1);
    const onPlatform = distance <= halfW * LAND_RATIO;
    return {
      onPlatform,
      center: onPlatform && distance <= halfW * CENTER_RATIO,
      distance
    };
  }

  /**
   * 计算一次成功落地的得分与连击。
   * 中心命中：基础 2 分 + 连击递增（每连 +2，最多 10 档）；
   * 普通落点：1 分并打断连击；特殊方块中心命中额外加分且只触发一次。
   * @param {{center:boolean}} result judgeLanding 的结果
   * @param {number} combo 落点前的连击数
   * @param {object} [platform] 目标平台
   * @returns {{score:number, combo:number, bonus:number, specialLabel:string}}
   */
  function scoreForLanding(result, combo, platform) {
    if (!result || !result.onPlatform) return { score: 0, combo: 0, bonus: 0, specialLabel: '' };
    const before = Math.max(0, Math.floor(Number(combo) || 0));
    const nextCombo = result.center ? before + 1 : 0;
    const base = result.center ? 2 + Math.min(nextCombo, MAX_COMBO_STEP) * 2 : 1;
    let bonus = 0;
    let specialLabel = '';
    if (result.center && platform && platform.special && !platform.specialTaken) {
      bonus = Math.max(0, Math.floor(Number(platform.bonus) || 0));
      specialLabel = String(platform.label || '');
    }
    return { score: base + bonus, combo: nextCombo, bonus, specialLabel };
  }

  /**
   * 安全读取本地最高分（存档损坏时回退 0，绝不抛错）。
   * @param {Storage|null} storage localStorage 或等价对象
   * @returns {number} 最高分
   */
  function loadBest(storage) {
    try {
      if (!storage) return 0;
      const value = Number(storage.getItem('buddy-jump-jump-best'));
      return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
    } catch {
      return 0;
    }
  }

  /**
   * 保存最高分（只在超过旧纪录时写入）。
   * @param {Storage|null} storage localStorage 或等价对象
   * @param {number} score 本次得分
   * @param {number} best 旧纪录
   * @returns {number} 新纪录
   */
  function saveBest(storage, score, best) {
    const next = Math.max(Number(best) || 0, Math.floor(Number(score) || 0));
    try {
      if (storage && next > (Number(best) || 0)) storage.setItem('buddy-jump-jump-best', String(next));
    } catch { /* 隐私模式下 localStorage 可能不可用，静默降级 */ }
    return next;
  }

  return {
    MIN_JUMP, MAX_JUMP, CENTER_RATIO, LAND_RATIO, MAX_COMBO_STEP, SPECIALS,
    clamp, chargeToPower, powerToDistance, nextPlatform,
    judgeLanding, scoreForLanding, loadBest, saveBest
  };
});
