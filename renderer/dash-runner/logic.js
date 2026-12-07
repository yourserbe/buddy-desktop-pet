'use strict';

/**
 * 天天酷跑核心规则（纯逻辑，零 DOM / 零 Electron 依赖）。
 *
 * 参考国民级横版跑酷的经典框架：自动奔跑 + 跳跃/二段跳 + 滑铲，
 * 躲地刺、横杆与坑，收集金币，磁铁 / 护盾 / 冲刺三种道具，
 * 速度随距离递增。规则全部集中于此，渲染层只消费状态。
 *
 * UMD：浏览器 <script> 引入挂 window.DashRunnerLogic，Node 测试直接 require。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DashRunnerLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** 逻辑画布尺寸（渲染层可等比缩放）。 */
  const WIDTH = 960;
  const HEIGHT = 540;
  /** 地面线。 */
  const GROUND_Y = 456;
  /** 角色固定屏幕 X（场景向左滚动）。 */
  const PLAYER_X = 180;
  /** 站立时角色高度。 */
  const STAND_HEIGHT = 46;
  /** 滑铲时角色高度。 */
  const SLIDE_HEIGHT = 22;
  /** 重力（每 16ms 的位移增量）。 */
  const GRAVITY = 0.62;
  /** 第一段跳跃初速度。 */
  const JUMP_V = -11.2;
  /** 第二段跳跃初速度。 */
  const DOUBLE_JUMP_V = -9.6;
  /** 滑铲持续时间。 */
  const SLIDE_MS = 620;
  /** 磁铁持续时间。 */
  const MAGNET_MS = 8000;
  /** 冲刺持续时间。 */
  const DASH_MS = 4200;
  /** 冲刺期间速度倍率。 */
  const DASH_MULTIPLIER = 1.5;
  /** 基础速度（像素 / 帧，按 16ms 归一化）。 */
  const BASE_SPEED = 6.2;
  /** 速度上限。 */
  const MAX_SPEED = 12.5;

  /** 可选角色：差异体现在跳跃高度、滑铲时长与起步道具。 */
  const CHARACTERS = Object.freeze([
    Object.freeze({ id: 'cat', name: '暴富喵', glyph: '🐱', color: '#ffd166', jumpScale: 1, slideScale: 1, powerup: 'magnet', desc: '均衡：标准跳跃与滑铲，起步送磁铁。' }),
    Object.freeze({ id: 'robot', name: '铁砧', glyph: '🤖', color: '#7ce0a8', jumpScale: 1.12, slideScale: 0.9, powerup: 'shield', desc: '二段跳更高，滑铲略短，起步送护盾。' }),
    Object.freeze({ id: 'dragon', name: '小火龙', glyph: '🐲', color: '#ff8f6b', jumpScale: 0.96, slideScale: 1.3, powerup: 'dash', desc: '滑铲更久，起步送冲刺。' })
  ]);

  /**
   * 数值夹取。
   * @param {number} value 输入
   * @param {number} low 下界
   * @param {number} high 上界
   * @returns {number} 结果
   */
  function clamp(value, low, high) {
    const n = Number(value);
    if (!Number.isFinite(n)) return low;
    return Math.min(high, Math.max(low, n));
  }

  /**
   * 查找角色配置，非法 id 回落到第一个。
   * @param {string} id 角色 id
   * @returns {object} 角色配置
   */
  function characterById(id) {
    return CHARACTERS.find((item) => item.id === id) || CHARACTERS[0];
  }

  /**
   * 创建初始玩家状态。
   * @param {string} [characterId] 角色 id
   * @returns {object} 玩家状态
   */
  function createPlayer(characterId) {
    const character = characterById(characterId);
    return {
      character: character.id,
      x: PLAYER_X,
      y: GROUND_Y - STAND_HEIGHT,
      vy: 0,
      jumps: 0,
      sliding: false,
      slideUntil: 0,
      magnetUntil: 0,
      dashUntil: 0,
      shield: character.powerup === 'shield' ? 1 : 0,
      time: 0,
      alive: true
    };
  }

  /**
   * 玩家的碰撞盒（滑铲时变矮）。
   * @param {object} player 玩家状态
   * @returns {{x:number,y:number,w:number,h:number}} 碰撞盒
   */
  function playerBox(player) {
    const height = player && player.sliding ? SLIDE_HEIGHT : STAND_HEIGHT;
    // 站立/跳跃必须跟随角色实时 Y，否则跳到空中仍按地面位置判定，会“隔空撞刺”。
    // 滑铲只允许在地面发生，碰撞盒底部对齐地面，避免错误地悬在地面上方。
    const sliding = Boolean(player && player.sliding);
    const top = sliding ? GROUND_Y - SLIDE_HEIGHT
      : (player && Number.isFinite(player.y) ? player.y : GROUND_Y - STAND_HEIGHT);
    return { x: PLAYER_X - 14, y: top, w: 28, h: height };
  }

  /**
   * 推进一帧玩家物理。
   * @param {object} player 玩家状态（原地修改）
   * @param {number} dt 帧间隔毫秒
   * @param {{jump?:boolean, slide?:boolean}} input 本帧输入
   * @returns {object} 同一玩家对象
   */
  function stepPlayer(player, dt, input) {
    if (!player || !player.alive) return player;
    const step = clamp(Number(dt) || 16, 0, 50) / 16;
    player.time += step * 16;
    player.sliding = player.time < (player.slideUntil || 0);

    const character = characterById(player.character);
    if (input && input.jump && !player.sliding && player.jumps < 2) {
      const base = player.jumps === 0 ? JUMP_V : DOUBLE_JUMP_V;
      player.vy = base * character.jumpScale;
      player.jumps += 1;
    }
    if (input && input.slide && !player.sliding && player.jumps === 0) {
      player.sliding = true;
      player.slideUntil = player.time + SLIDE_MS * character.slideScale;
    }

    player.vy += GRAVITY * step;
    player.y += player.vy * step;
    if (player.y >= GROUND_Y - STAND_HEIGHT) {
      player.y = GROUND_Y - STAND_HEIGHT;
      player.vy = 0;
      player.jumps = 0;
    }
    return player;
  }

  /**
   * 当前滚动速度。
   * @param {number} distance 已跑距离
   * @param {object} [player] 玩家状态（冲刺加速）
   * @returns {number} 每 16ms 的像素位移
   */
  function speedForDistance(distance, player) {
    const d = Math.max(0, Number(distance) || 0);
    const speed = Math.min(MAX_SPEED, BASE_SPEED + d / 2600);
    const dashing = player && player.time < (player.dashUntil || 0);
    return dashing ? speed * DASH_MULTIPLIER : speed;
  }

  /**
   * 生成一段赛道内容（障碍 + 金币 + 道具）。
   * @param {number} startX 段起点世界 X
   * @param {number} index 段序号
   * @param {()=>number} [rng] 随机源，注入以便确定性测试
   * @returns {{obstacles:Array, coins:Array, powerups:Array, endX:number}}
   */
  function makeChunk(startX, index, rng) {
    const random = typeof rng === 'function' ? rng : Math.random;
    const start = Math.max(0, Number(startX) || 0);
    const step = Math.max(0, Math.floor(Number(index) || 0));
    const gap = 240 + Math.min(120, step * 6) + random() * 70;
    const endX = start + gap;
    const obstacles = [];
    const coins = [];
    const powerups = [];

    // 难度逐步提升：前两段只放金币，之后障碍种类变多。
    const kind = step < 2 ? 'coins' : ['spike', 'spike', 'bar', 'pit', 'coins'][Math.floor(random() * 5)];
    const x = start + gap * 0.55;

    if (kind === 'spike') {
      const count = step > 8 ? 3 : 2;
      for (let i = 0; i < count; i += 1) {
        obstacles.push({ type: 'spike', x: x + i * 34, y: GROUND_Y - 22, w: 26, h: 22 });
      }
    } else if (kind === 'bar') {
      obstacles.push({ type: 'bar', x, y: GROUND_Y - 84, w: 62, h: 24 });
    } else if (kind === 'pit') {
      obstacles.push({ type: 'pit', x, y: GROUND_Y - 6, w: 76, h: 46 });
    }

    // 金币：障碍上方弧形排列，鼓励跳跃线路。
    const coinCount = 5 + Math.floor(random() * 3);
    for (let i = 0; i < coinCount; i += 1) {
      const t = i / Math.max(1, coinCount - 1);
      coins.push({
        x: x - 40 + i * 22,
        y: GROUND_Y - 46 - Math.sin(t * Math.PI) * (kind === 'coins' ? 24 : 58),
        r: 9,
        taken: false
      });
    }

    // 道具：每 5 段左右出一个。
    if (step > 2 && step % 5 === 0) {
      const kinds = ['magnet', 'shield', 'dash'];
      powerups.push({
        x: x + 12,
        y: GROUND_Y - 96,
        kind: kinds[Math.floor(random() * kinds.length)],
        taken: false
      });
    }
    return { obstacles, coins, powerups, endX };
  }

  /**
   * 轴对齐矩形相交。
   * @param {{x:number,y:number,w:number,h:number}} a 矩形 A
   * @param {{x:number,y:number,w:number,h:number}} b 矩形 B
   * @returns {boolean} 是否相交
   */
  function aabbOverlap(a, b) {
    return Boolean(a && b
      && a.x < b.x + b.w && a.x + a.w > b.x
      && a.y < b.y + b.h && a.y + a.h > b.y);
  }

  /**
   * 检测玩家与赛道元素的交互。
   * 赛道元素用世界 X，角色固定屏幕 X；传入 playerWorldX = scrollX + PLAYER_X
   * 即可在世界坐标下比较。省略时按角色屏幕 X 计算，便于单测直接使用。
   * @param {object} player 玩家状态
   * @param {Array} obstacles 障碍列表
   * @param {Array} coins 金币列表
   * @param {Array} powerups 道具列表
   * @param {number} pickupRadius 磁铁吸附半径（0 表示无磁铁）
   * @param {number} [playerWorldX] 角色世界 X
   * @returns {{hit:object|null, coins:number, powerups:string[]}}
   */
  function checkCollisions(player, obstacles, coins, powerups, pickupRadius, playerWorldX) {
    const centerX = Number.isFinite(Number(playerWorldX)) ? Number(playerWorldX) : PLAYER_X;
    const box = playerBox(player);
    box.x = centerX - 14;
    let hit = null;
    for (const obstacle of obstacles || []) {
      if (aabbOverlap(box, obstacle)) { hit = obstacle; break; }
    }

    let collected = 0;
    for (const coin of coins || []) {
      if (coin.taken) continue;
      const dx = Math.abs(coin.x - centerX);
      const dy = Math.abs(coin.y - (box.y + box.h / 2));
      const attracted = pickupRadius > 0 && Math.hypot(dx, dy) <= pickupRadius;
      const touched = dx <= coin.r + box.w / 2 && dy <= coin.r + box.h / 2;
      if (attracted || touched) { coin.taken = true; collected += 1; }
    }

    const gained = [];
    for (const item of powerups || []) {
      if (item.taken) continue;
      const dx = Math.abs(item.x - centerX);
      const dy = Math.abs(item.y - (box.y + box.h / 2));
      if (dx <= 24 && dy <= 34) {
        item.taken = true;
        gained.push(String(item.kind));
      }
    }
    return { hit, coins: collected, powerups: gained };
  }

  /**
   * 应用一次碰撞结果：护盾 / 冲刺可免伤，否则判定死亡。
   * @param {object} player 玩家状态（原地修改）
   * @param {object} result checkCollisions 的结果
   * @returns {boolean} 是否仍然存活
   */
  function applyCollision(player, result) {
    if (!result || !result.hit) return true;
    if (player.time < (player.dashUntil || 0)) return true;
    if (player.shield > 0) {
      player.shield -= 1;
      return true;
    }
    player.alive = false;
    return false;
  }

  /**
   * 应用道具效果。
   * @param {object} player 玩家状态（原地修改）
   * @param {string} kind 道具类型
   * @returns {void}
   */
  function applyPowerup(player, kind) {
    if (!player) return;
    if (kind === 'magnet') player.magnetUntil = player.time + MAGNET_MS;
    else if (kind === 'shield') player.shield = Math.min(2, (player.shield || 0) + 1);
    else if (kind === 'dash') player.dashUntil = player.time + DASH_MS;
  }

  /**
   * 计算跑酷得分：距离每 10px 1 分，金币每枚 10 分。
   * @param {number} distance 距离
   * @param {number} coins 金币数
   * @returns {number} 总分
   */
  function scoreForRun(distance, coins) {
    return Math.floor(Math.max(0, Number(distance) || 0) / 10)
      + Math.max(0, Math.floor(Number(coins) || 0)) * 10;
  }

  /**
   * 安全读取最高分。
   * @param {Storage|null} storage localStorage 或等价对象
   * @returns {number} 最高分
   */
  function loadBest(storage) {
    try {
      if (!storage) return 0;
      const value = Number(storage.getItem('buddy-dash-runner-best'));
      return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
    } catch {
      return 0;
    }
  }

  /**
   * 保存最高分。
   * @param {Storage|null} storage localStorage 或等价对象
   * @param {number} score 本次得分
   * @param {number} best 旧纪录
   * @returns {number} 新纪录
   */
  function saveBest(storage, score, best) {
    const next = Math.max(Number(best) || 0, Math.floor(Number(score) || 0));
    try {
      if (storage && next > (Number(best) || 0)) storage.setItem('buddy-dash-runner-best', String(next));
    } catch { /* 隐私模式静默降级 */ }
    return next;
  }

  return {
    WIDTH, HEIGHT, GROUND_Y, PLAYER_X, STAND_HEIGHT, SLIDE_HEIGHT,
    GRAVITY, JUMP_V, DOUBLE_JUMP_V, SLIDE_MS, MAGNET_MS, DASH_MS,
    BASE_SPEED, MAX_SPEED, CHARACTERS,
    clamp, characterById, createPlayer, playerBox, stepPlayer,
    speedForDistance, makeChunk, aabbOverlap, checkCollisions,
    applyCollision, applyPowerup, scoreForRun, loadBest, saveBest
  };
});
