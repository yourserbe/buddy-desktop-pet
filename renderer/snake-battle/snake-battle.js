/* 贪吃蛇大作战：大厅 / 大地图对局 / 排名结算 / 时装工坊 / 本机排行榜。 */
import {
  SKINS, SKIN_BY_ID, MODES, AI_NAMES,
  loadSave, writeSave, rankReward, percentile, rankTitle,
  applyMatch, purchaseSkin, equipSkin, leaderboard as rankHistory
} from './engine.mjs';

const VERSION = '3.6.0';
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const WORLD = Object.freeze({ w: 4200, h: 3000, grid: 40 });
/* 鼠标控制参数：准星平滑跟随 + 巨跳过滤 + 方向限速，杜绝「指针瞬移 / 蛇头突然反转」。 */
const AIM = Object.freeze({
  deadZone: 18,   // 准星太靠近中心时不改方向，避免越过中心时 180° 瞬转
  maxDelta: 90,   // 单帧鼠标位移上限：过滤 pointer lock / 系统补偿产生的巨跳
  follow: 0.30,   // 准星平滑跟随系数
  maxTurn: 4.2,   // 目标方向最大角速度（rad/s）
  radius: 96      // 初始化 / 尺寸变化时准星回到该半径，方向保持不变
});
const GAP = 14;
const FOOD_COUNT = 230;
const FOOD_COLORS = ['#ff4f5e', '#ffca3a', '#43c6ff', '#65d46e', '#b47cff', '#ff8cc6', '#ff9b45'];
const TOTAL_SNAKES = 10;

const state = {
  save: loadSave(window.localStorage),
  screen: 'lobby',
  mode: 'endless',
  running: false,
  raf: 0,
  lastTime: 0,
  snakes: [],
  food: [],
  particles: [],
  camera: { x: 0, y: 0 },
  view: { w: 1, h: 1, dpr: 1 },
  inputAngle: -Math.PI / 2,
  virtualPointer: { x: 0, y: 0 },
  pointerTarget: { x: 0, y: 0 },
  lastMouse: { x: null, y: null },
  inputSource: 'pointer',
  lastJoyAt: 0,
  hunters: 0,
  boost: false,
  boostDrain: 0,
  pointerLocked: false,
  fullscreen: false,
  soundEnabled: true,
  ownedOnly: false,
  ranked: [],
  lastResult: null,
  hudTimer: 0,
  audio: null
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
}
function rand(min, max) {
  return min + Math.random() * (max - min);
}
function angleDelta(from, to) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}
function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
function toast(message) {
  const node = $('#snake-toast');
  if (!node) return;
  node.textContent = String(message || '');
  node.classList.remove('dd-hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.add('dd-hidden'), 2200);
}
function tone(frequency, duration = 0.06, type = 'sine') {
  if (!state.soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!state.audio) state.audio = new AudioCtx();
    const osc = state.audio.createOscillator();
    const gain = state.audio.createGain();
    osc.type = type;
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, state.audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.08, state.audio.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, state.audio.currentTime + duration);
    osc.connect(gain).connect(state.audio.destination);
    osc.start();
    osc.stop(state.audio.currentTime + duration + 0.02);
  } catch (_) { /* 音频不可用不影响游戏 */ }
}

function fitCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h, dpr };
}

function skinFor(id) {
  return SKIN_BY_ID.get(id) || SKINS[0];
}

function segmentColor(skin, index) {
  if (skin.pattern === 'panda') return index % 2 === 0 ? '#f9f9fb' : '#1b1d28';
  return skin.colors[index % skin.colors.length];
}

function drawPattern(ctx, x, y, r, skin, index) {
  ctx.save();
  ctx.globalAlpha = 0.5;
  if (skin.pattern === 'stripes') {
    ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x - r / 2, y + r / 2); ctx.lineTo(x + r / 2, y - r / 2); ctx.stroke();
  } else if (skin.pattern === 'bubbles' || skin.pattern === 'petals') {
    ctx.fillStyle = skin.pattern === 'bubbles' ? 'rgba(255,255,255,.8)' : 'rgba(255,255,255,.65)';
    ctx.beginPath(); ctx.arc(x - r / 3, y - r / 4, r / 6, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(x + r / 4, y + r / 3, r / 8, 0, Math.PI * 2); ctx.fill();
  } else if (skin.pattern === 'circuit') {
    ctx.strokeStyle = '#57f4ff'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x - r / 2, y); ctx.lineTo(x, y); ctx.lineTo(x, y - r / 2); ctx.stroke();
  } else if (skin.pattern === 'stars') {
    ctx.fillStyle = index % 2 ? '#ffe66d' : '#ffffff';
    ctx.beginPath(); ctx.arc(x - r / 3, y - r / 4, 1.7, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(x + r / 3, y + r / 5, 1.2, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

function drawHead(ctx, x, y, r, angle, skin, isPlayer) {
  const fx = Math.cos(angle);
  const fy = Math.sin(angle);
  const px = -fy;
  const py = fx;
  const headColor = skin.pattern === 'panda' ? '#f9f9fb' : skin.colors[0];
  ctx.save();
  ctx.shadowColor = isPlayer ? 'rgba(30,80,180,.35)' : 'rgba(0,0,0,.18)';
  ctx.shadowBlur = isPlayer ? 12 : 6;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = headColor;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  const gloss = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, 1, x, y, r);
  gloss.addColorStop(0, 'rgba(255,255,255,.42)');
  gloss.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gloss;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  for (const side of [-1, 1]) {
    const ex = x + fx * r * 0.30 + px * side * r * 0.42;
    const ey = y + fy * r * 0.30 + py * side * r * 0.42;
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(ex, ey, r * 0.33, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#151827';
    ctx.beginPath(); ctx.arc(ex + fx * r * 0.13, ey + fy * r * 0.13, r * 0.15, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(ex + fx * r * 0.17 - 1, ey + fy * r * 0.17 - 1, r * 0.045, 0, Math.PI * 2); ctx.fill();
  }
  if (skin.pattern === 'panda') {
    ctx.fillStyle = '#1b1d28';
    for (const side of [-1, 1]) {
      const ex = x + fx * r * 0.30 + px * side * r * 0.42;
      const ey = y + fy * r * 0.30 + py * side * r * 0.42;
      ctx.beginPath(); ctx.ellipse(ex, ey, r * 0.37, r * 0.42, angle, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function drawSnake(ctx, snake, camera) {
  if (!snake.alive) return;
  const skin = snake.skin;
  const r = 11 + Math.min(7, snake.length / 35);
  for (let i = Math.min(snake.length, snake.path.length - 1); i >= 1; i -= 1) {
    const p = snake.path[i];
    if (!p) continue;
    const x = p.x - camera.x;
    const y = p.y - camera.y;
    if (x < -40 || y < -40 || x > state.view.w + 40 || y > state.view.h + 40) continue;
    ctx.fillStyle = segmentColor(skin, i);
    ctx.beginPath(); ctx.arc(x, y, r * 0.92, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.16)';
    ctx.beginPath(); ctx.arc(x - r * 0.25, y - r * 0.28, r * 0.22, 0, Math.PI * 2); ctx.fill();
    drawPattern(ctx, x, y, r, skin, i);
  }
  const hx = snake.x - camera.x;
  const hy = snake.y - camera.y;
  drawHead(ctx, hx, hy, r * 1.08, snake.angle, skin, snake.isPlayer);
  // 正在猎杀玩家的蛇：脉冲红环 + 感叹号，攻击意图一眼可见。
  if (!snake.isPlayer && snake.hunt) {
    const pulse = 1 + 0.16 * Math.sin(performance.now() / 150);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,64,86,.9)'; ctx.lineWidth = 2; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.arc(hx, hy, r * 1.8 * pulse, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#ff4056'; ctx.font = 'bold 15px Microsoft YaHei'; ctx.textAlign = 'center';
    ctx.fillText('!', hx, hy - r * 2.05);
    ctx.restore();
  }
  if (snake.isPlayer || (state.ranked[0] && state.ranked[0].id === snake.id)) {
    ctx.save();
    ctx.font = snake.isPlayer ? 'bold 12px Microsoft YaHei' : '11px Microsoft YaHei';
    ctx.textAlign = 'center';
    ctx.fillStyle = snake.isPlayer ? '#25477e' : '#5a4b12';
    ctx.fillText(snake.isPlayer ? '你' : '♛ 蛇王', hx, hy - r * 1.6);
    ctx.restore();
  }
}

function drawPreview(canvas, skin) {
  if (!canvas) return;
  const { ctx, w, h } = fitCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  const cx = w / 2;
  const top = h * 0.20;
  const r = Math.min(34, w * 0.09);
  for (let i = 5; i >= 1; i -= 1) {
    ctx.fillStyle = segmentColor(skin, i);
    ctx.beginPath(); ctx.arc(cx, top + i * r * 0.78, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.18)';
    ctx.beginPath(); ctx.arc(cx - r * 0.25, top + i * r * 0.78 - r * 0.28, r * 0.22, 0, Math.PI * 2); ctx.fill();
    drawPattern(ctx, cx, top + i * r * 0.78, r, skin, i);
  }
  drawHead(ctx, cx, top, r * 1.12, Math.PI / 2, skin, true);
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.fillStyle = '#2f5b9e';
  ctx.beginPath(); ctx.ellipse(cx, top + r * 5.4, r * 1.7, r * 0.35, 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function createSnake(options) {
  const length = options.length;
  const angle = options.angle;
  const path = [];
  for (let i = 0; i < length + 5; i += 1) {
    path.push({ x: options.x - Math.cos(angle) * i * GAP, y: options.y - Math.sin(angle) * i * GAP });
  }
  return {
    id: options.id,
    name: options.name,
    isPlayer: Boolean(options.isPlayer),
    team: options.team || 'neutral',
    skin: options.skin,
    x: options.x,
    y: options.y,
    angle,
    targetAngle: angle,
    length,
    score: options.isPlayer ? length * 100 : length * 100 + Math.floor(rand(0, 600)),
    kills: 0,
    food: 0,
    alive: true,
    respawnAt: 0,
    think: rand(0, 0.6),
    path,
    boost: false,
    // 每蛇固定巡航速度，避免逐帧 rand() 造成抖动；攻击性 / 猎杀状态用于增强敌人意图。
    cruise: options.isPlayer ? 168 : rand(142, 156),
    aggression: options.isPlayer ? 0 : rand(0.35, 0.95),
    hunt: false,
    huntUntil: 0,
    boostUntil: 0,
    aiDrain: 0
  };
}

function spawnFood() {
  const shapes = ['circle', 'star', 'diamond', 'moon'];
  return {
    x: rand(40, WORLD.w - 40),
    y: rand(40, WORLD.h - 40),
    r: rand(5, 9),
    value: Math.random() < 0.12 ? 3 : 1,
    color: FOOD_COLORS[Math.floor(Math.random() * FOOD_COLORS.length)],
    shape: shapes[Math.floor(Math.random() * shapes.length)]
  };
}

function dropFood(snake) {
  for (let i = 2; i < Math.min(snake.path.length, snake.length); i += 3) {
    const p = snake.path[i];
    state.food.push({ ...spawnFood(), x: p.x + rand(-12, 12), y: p.y + rand(-12, 12), value: 2 });
  }
}

function initWorld(mode) {
  state.mode = mode === 'team' ? 'team' : 'endless';
  state.snakes = [];
  state.food = [];
  state.particles = [];
  state.boost = false;
  state.boostDrain = 0;
  state.inputAngle = -Math.PI / 2;
  state.hudTimer = 0;
  const playerSkin = skinFor(state.save.active);
  const player = createSnake({
    id: 'player', name: '贪吃蛇玩家', isPlayer: true, team: 'red', skin: playerSkin,
    x: WORLD.w / 2, y: WORLD.h / 2, angle: -Math.PI / 2, length: 12
  });
  state.snakes.push(player);
  for (let i = 0; i < TOTAL_SNAKES - 1; i += 1) {
    const angle = rand(0, Math.PI * 2);
    const team = state.mode === 'team' ? (i % 2 === 0 ? 'red' : 'blue') : 'neutral';
    const skin = SKINS[(i + 1) % SKINS.length];
    state.snakes.push(createSnake({
      id: `ai-${i}`, name: AI_NAMES[i % AI_NAMES.length], team, skin,
      x: rand(260, WORLD.w - 260), y: rand(260, WORLD.h - 260), angle,
      length: Math.floor(rand(22, 72))
    }));
  }
  for (let i = 0; i < FOOD_COUNT; i += 1) state.food.push(spawnFood());
  state.camera.x = clamp(player.x - 600, 0, Math.max(0, WORLD.w - 1200));
  state.camera.y = clamp(player.y - 360, 0, Math.max(0, WORLD.h - 720));
  // 开局准星与初始朝上方向一致，避免第一帧就突然改向。
  state.pointerTarget = { x: state.view.w / 2, y: state.view.h / 2 - AIM.radius };
  state.virtualPointer = { ...state.pointerTarget };
  state.lastMouse = { x: null, y: null };
  state.inputSource = 'pointer';
  state.hunters = 0;
  updateInputFromPointer();
  updateRanking();
  renderHud();
}

function pushPath(snake) {
  const last = snake.path[0];
  if (!last) { snake.path.unshift({ x: snake.x, y: snake.y }); return; }
  let dx = snake.x - last.x;
  let dy = snake.y - last.y;
  let d = Math.hypot(dx, dy);
  let guard = 0;
  while (d >= GAP && guard < 12) {
    const nx = last.x + (dx / d) * GAP;
    const ny = last.y + (dy / d) * GAP;
    snake.path.unshift({ x: nx, y: ny });
    dx = snake.x - nx;
    dy = snake.y - ny;
    d = Math.hypot(dx, dy);
    guard += 1;
  }
  while (snake.path.length > snake.length + 5) snake.path.pop();
}

function nearestFood(snake) {
  let best = null;
  let bestD = Infinity;
  for (const food of state.food) {
    const d = (food.x - snake.x) ** 2 + (food.y - snake.y) ** 2;
    if (d < bestD) { bestD = d; best = food; }
  }
  return best;
}

function activeHunters(now, except) {
  let count = 0;
  for (const other of state.snakes) {
    if (other === except || other.isPlayer || !other.alive) continue;
    if (other.hunt && now < other.huntUntil) count += 1;
  }
  return count;
}

/** AI 决策：贴边回中 → 有条件锁定玩家并切入其前进路线 → 常规吃食物。 */
function decideAi(snake, now) {
  const player = state.snakes[0];
  const edge = 210;
  // 1) 先保命：靠近边界时朝世界中心折返。
  if (snake.x < edge || snake.x > WORLD.w - edge || snake.y < edge || snake.y > WORLD.h - edge) {
    snake.targetAngle = Math.atan2(WORLD.h / 2 - snake.y, WORLD.w / 2 - snake.x);
    snake.hunt = false;
    return;
  }
  const playerAlive = player && player.alive;
  const dx = playerAlive ? player.x - snake.x : 0;
  const dy = playerAlive ? player.y - snake.y : 0;
  const dist = Math.hypot(dx, dy);
  // 2) 猎杀：体型不吃亏 + 距离够近 + 性格够凶，且全局最多 3 条同时围堵，避免开局被围死。
  const canHunt = playerAlive && dist < 820 && snake.length >= player.length * 0.7 && snake.aggression > 0.5;
  if (canHunt && (snake.hunt || activeHunters(now, snake) < 3)) {
    snake.hunt = true;
    snake.huntUntil = now + 2600;
    // 预判玩家前进方向取拦截点，提前量随距离增长。
    const lead = clamp(dist * 0.55, 90, 320);
    const ix = player.x + Math.cos(player.angle) * lead;
    const iy = player.y + Math.sin(player.angle) * lead;
    let angle = Math.atan2(iy - snake.y, ix - snake.x);
    // 贴身时横向切头，逼玩家撞上自己的身体（贪吃蛇大作战的经典击杀方式）。
    if (dist < 210) {
      const side = (snake.id.charCodeAt(snake.id.length - 1) % 2) ? 1 : -1;
      angle = Math.atan2(dy, dx) + side * 1.15;
    }
    snake.targetAngle = angle;
    // 冲刺拦截会消耗长度，与玩家加速对等，保持公平。
    if (dist < 460 && snake.length > 26) snake.boostUntil = now + 900;
    return;
  }
  if (snake.hunt && now >= snake.huntUntil) snake.hunt = false;
  // 3) 常规：追食物 / 小幅游走。
  const food = nearestFood(snake);
  if (food && Math.random() < 0.78) {
    snake.targetAngle = Math.atan2(food.y - snake.y, food.x - snake.x) + rand(-0.2, 0.2);
  } else {
    snake.targetAngle += rand(-0.8, 0.8);
  }
}

function updateSnake(snake, dt, now) {
  if (!snake.alive) {
    if (now >= snake.respawnAt) respawnSnake(snake, now);
    return;
  }
  if (snake.isPlayer) {
    snake.targetAngle = state.inputAngle;
  } else {
    snake.think -= dt;
    if (snake.think <= 0) { snake.think = rand(0.22, 0.5); decideAi(snake, now); }
  }
  const turn = clamp(angleDelta(snake.angle, snake.targetAngle), -3.2 * dt, 3.2 * dt);
  snake.angle += turn;
  const boosting = snake.isPlayer && state.boost && snake.length > 14;
  const aiBoost = !snake.isPlayer && now < snake.boostUntil && snake.length > 26;
  snake.boost = boosting || aiBoost;
  // 巡航速度按蛇固定，不再逐帧 rand()；猎杀冲刺速度介于巡航与玩家加速之间。
  const speed = boosting ? 260 : (snake.isPlayer ? 168 : (aiBoost ? 208 : snake.cruise));
  if (aiBoost) {
    snake.aiDrain += dt;
    if (snake.aiDrain >= 0.5) { snake.aiDrain = 0; snake.length = Math.max(16, snake.length - 1); }
  } else snake.aiDrain = 0;
  snake.x += Math.cos(snake.angle) * speed * dt;
  snake.y += Math.sin(snake.angle) * speed * dt;
  if (snake.isPlayer) {
    if (snake.x < 22 || snake.y < 22 || snake.x > WORLD.w - 22 || snake.y > WORLD.h - 22) {
      endGame('撞到了地图边界');
      return;
    }
    if (boosting) {
      state.boostDrain += dt;
      while (state.boostDrain >= 0.32 && snake.length > 14) {
        state.boostDrain -= 0.32;
        snake.length -= 1;
        const tail = snake.path[snake.path.length - 1];
        if (tail) state.food.push({ ...spawnFood(), x: tail.x, y: tail.y, value: 1 });
      }
    } else state.boostDrain = 0;
  } else {
    if (snake.x < 30 || snake.x > WORLD.w - 30 || snake.y < 30 || snake.y > WORLD.h - 30) {
      snake.x = clamp(snake.x, 30, WORLD.w - 30);
      snake.y = clamp(snake.y, 30, WORLD.h - 30);
      snake.targetAngle = Math.atan2(WORLD.h / 2 - snake.y, WORLD.w / 2 - snake.x);
    }
  }
  pushPath(snake);
  eatFood(snake);
}

function respawnSnake(snake, now) {
  const fresh = createSnake({
    id: snake.id, name: snake.name, team: snake.team, skin: snake.skin,
    x: rand(220, WORLD.w - 220), y: rand(220, WORLD.h - 220),
    angle: rand(0, Math.PI * 2), length: Math.floor(rand(24, 60))
  });
  Object.assign(snake, fresh, { isPlayer: false, alive: true, respawnAt: now });
}

function eatFood(snake) {
  const r = 11 + Math.min(7, snake.length / 35) + 5;
  for (let i = state.food.length - 1; i >= 0; i -= 1) {
    const food = state.food[i];
    if ((food.x - snake.x) ** 2 + (food.y - snake.y) ** 2 < (r + food.r) ** 2) {
      snake.length += food.value;
      snake.food += 1;
      snake.score += food.value * 100;
      state.food[i] = spawnFood();
      state.particles.push({ x: food.x, y: food.y, text: `+${food.value}`, life: 0.8 });
      if (snake.isPlayer) tone(520 + food.value * 90, 0.05);
    }
  }
}

function killSnake(snake, killerIsPlayer, now) {
  if (!snake.alive) return;
  snake.alive = false;
  snake.hunt = false; snake.boostUntil = 0;
  snake.score = Math.floor(snake.score * 0.25);
  snake.respawnAt = now + 1800;
  dropFood(snake);
  if (killerIsPlayer) {
    const player = state.snakes[0];
    player.kills += 1;
    player.score += 1200;
    state.particles.push({ x: snake.x, y: snake.y, text: '击杀 +1', life: 1.2 });
    tone(180, 0.12, 'sawtooth');
  }
}

function checkCollisions(now) {
  const headR = (snake) => 11 + Math.min(7, snake.length / 35);
  for (const snake of state.snakes) {
    if (!snake.alive) continue;
    for (const other of state.snakes) {
      if (other === snake || !other.alive) continue;
      const limit = Math.min(other.path.length - 1, other.length);
      for (let i = 3; i <= limit; i += 1) {
        const p = other.path[i];
        if (!p) continue;
        if ((p.x - snake.x) ** 2 + (p.y - snake.y) ** 2 < (headR(snake) * 1.02) ** 2) {
          if (snake.isPlayer) {
            endGame('撞上了其他蛇的身体');
            return;
          }
          killSnake(snake, other.isPlayer, now);
          break;
        }
      }
    }
  }
}

function updateRanking() {
  state.ranked = [...state.snakes].sort((a, b) => b.score - a.score || b.length - a.length);
}

function playerRank() {
  updateRanking();
  return state.ranked.findIndex((snake) => snake.isPlayer) + 1 || TOTAL_SNAKES;
}

function renderHud() {
  const player = state.snakes[0];
  if (!player) return;
  const rank = playerRank();
  $('#hud-length').textContent = player.length;
  $('#hud-kills').textContent = player.kills;
  $('#hud-rank').textContent = rank;
  $('#hud-mode').textContent = MODES[state.mode];
  $('#live-leaderboard').innerHTML = state.ranked.slice(0, 10).map((snake, index) => `
    <li class="${snake.isPlayer ? 'is-player' : ''}"><span class="lb-rank">${index + 1}</span><span class="lb-name">${esc(snake.name)}</span><b>${snake.score}</b></li>
  `).join('');
  const knob = $('#joystick-knob');
  if (knob) {
    knob.style.transform = `translate(calc(-50% + ${Math.cos(state.inputAngle) * 27}px), calc(-50% + ${Math.sin(state.inputAngle) * 27}px))`;
  }
  // 攻击意图与边界预警：让敌人「想杀你」和「快撞边」都看得见。
  const hunters = state.snakes.filter((snake) => !snake.isPlayer && snake.alive && snake.hunt && distance(snake, player) < 900).length;
  state.hunters = hunters;
  const huntWarn = $('#hunt-warning');
  if (huntWarn) {
    huntWarn.textContent = hunters ? `⚠ ${hunters} 条蛇正在锁定你 · 小心被切头` : '';
    huntWarn.classList.toggle('dd-hidden', !hunters);
  }
  const edgeWarn = $('#edge-warning');
  if (edgeWarn) {
    const edge = Math.min(player.x, player.y, WORLD.w - player.x, WORLD.h - player.y);
    const near = edge < 340;
    edgeWarn.textContent = near ? `⚠ 距地图边界 ${Math.max(0, Math.round(edge))} · 撞边即结束` : '';
    edgeWarn.classList.toggle('dd-hidden', !near);
  }
}

function drawStar(ctx, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const radius = i % 2 === 0 ? r : r * 0.45;
    const a = -Math.PI / 2 + i * Math.PI / 5;
    const px = x + Math.cos(a) * radius;
    const py = y + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath(); ctx.fill();
}

function drawFood(ctx, food, camera) {
  const x = food.x - camera.x;
  const y = food.y - camera.y;
  if (x < -20 || y < -20 || x > state.view.w + 20 || y > state.view.h + 20) return;
  ctx.save();
  ctx.shadowColor = food.color;
  ctx.shadowBlur = 8;
  ctx.fillStyle = food.color;
  if (food.shape === 'star') drawStar(ctx, x, y, food.r * 1.25, food.color);
  else if (food.shape === 'diamond') {
    ctx.beginPath(); ctx.moveTo(x, y - food.r); ctx.lineTo(x + food.r, y); ctx.lineTo(x, y + food.r); ctx.lineTo(x - food.r, y); ctx.closePath(); ctx.fill();
  } else if (food.shape === 'moon') {
    ctx.beginPath(); ctx.arc(x, y, food.r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.beginPath(); ctx.arc(x + food.r * 0.4, y - food.r * 0.3, food.r * 0.75, 0, Math.PI * 2); ctx.fill();
  } else {
    ctx.beginPath(); ctx.arc(x, y, food.r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

function drawGrid(ctx) {
  const { w, h } = state.view;
  const ox = -state.camera.x, oy = -state.camera.y;
  // 世界之外：明显更暗，一眼分辨「不能去的区域」。
  ctx.fillStyle = '#b6c4e4';
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.beginPath(); ctx.rect(ox, oy, WORLD.w, WORLD.h); ctx.clip();
  ctx.fillStyle = '#e9effc'; ctx.fillRect(ox, oy, WORLD.w, WORLD.h);
  ctx.strokeStyle = 'rgba(120, 145, 200, .20)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  const startX = Math.floor(state.camera.x / WORLD.grid) * WORLD.grid;
  const startY = Math.floor(state.camera.y / WORLD.grid) * WORLD.grid;
  for (let x = startX; x <= state.camera.x + w + WORLD.grid; x += WORLD.grid) {
    const sx = Math.round(x - state.camera.x) + 0.5;
    ctx.moveTo(sx, 0); ctx.lineTo(sx, h);
  }
  for (let y = startY; y <= state.camera.y + h + WORLD.grid; y += WORLD.grid) {
    const sy = Math.round(y - state.camera.y) + 0.5;
    ctx.moveTo(0, sy); ctx.lineTo(w, sy);
  }
  ctx.stroke();
  // 内侧警戒带：距边界 180 内红色渐强，提前给出「快到边了」的信号。
  const band = 180;
  const warn = (x0, y0, bw, bh, gx0, gy0, gx1, gy1) => {
    const g = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
    g.addColorStop(0, 'rgba(255,64,86,.32)');
    g.addColorStop(1, 'rgba(255,64,86,0)');
    ctx.fillStyle = g; ctx.fillRect(x0, y0, bw, bh);
  };
  warn(ox, oy, WORLD.w, band, ox, oy, ox, oy + band);
  warn(ox, oy + WORLD.h - band, WORLD.w, band, ox, oy + WORLD.h, ox, oy + WORLD.h - band);
  warn(ox, oy, band, WORLD.h, ox, oy, ox + band, oy);
  warn(ox + WORLD.w - band, oy, band, WORLD.h, ox + WORLD.w, oy, ox + WORLD.w - band, oy);
  ctx.restore();

  // 边界主线：发光红墙 + 白色内描边 + 四角标记，贴边时非常醒目。
  ctx.save();
  ctx.shadowColor = 'rgba(255,64,86,.7)'; ctx.shadowBlur = 16;
  ctx.strokeStyle = '#ff4056'; ctx.lineWidth = 7;
  ctx.strokeRect(ox, oy, WORLD.w, WORLD.h);
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.lineWidth = 2;
  ctx.strokeRect(ox + 5, oy + 5, WORLD.w - 10, WORLD.h - 10);
  ctx.strokeStyle = '#ffd2d8'; ctx.lineWidth = 3;
  for (const [cx, cy, sx, sy] of [
    [ox, oy, 1, 1], [ox + WORLD.w, oy, -1, 1],
    [ox, oy + WORLD.h, 1, -1], [ox + WORLD.w, oy + WORLD.h, -1, -1]
  ]) {
    ctx.beginPath();
    ctx.moveTo(cx + sx * 34, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * 34);
    ctx.stroke();
  }
  ctx.fillStyle = '#c2283c'; ctx.font = 'bold 12px Microsoft YaHei'; ctx.textAlign = 'center';
  if (oy >= -24 && oy <= h) ctx.fillText('⚠ 地图边界 · 撞上即结束', w / 2, oy + 21);
  if (oy + WORLD.h >= 0 && oy + WORLD.h <= h + 24) ctx.fillText('⚠ 地图边界 · 撞上即结束', w / 2, oy + WORLD.h - 12);
  ctx.restore();
}

/** 锁定玩家的敌人：画一条脉冲虚线，明示「谁在瞄着你」。 */
function drawHuntCues(ctx) {
  const player = state.snakes[0];
  if (!player || !player.alive) return;
  const pulse = 0.45 + 0.3 * Math.sin(performance.now() / 170);
  for (const snake of state.snakes) {
    if (snake.isPlayer || !snake.alive || !snake.hunt) continue;
    if (distance(snake, player) > 1000) continue;
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.strokeStyle = '#ff4056'; ctx.lineWidth = 1.5; ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.moveTo(snake.x - state.camera.x, snake.y - state.camera.y);
    ctx.lineTo(player.x - state.camera.x, player.y - state.camera.y);
    ctx.stroke();
    ctx.restore();
  }
}

/** 临近边界时，在对应的屏幕边缘叠加红色渐晕，配合 HUD 文字双重预警。 */
function drawEdgeWarning(ctx) {
  const player = state.snakes[0];
  if (!player || !player.alive) return;
  const margin = 340;
  const d = Math.min(player.x, player.y, WORLD.w - player.x, WORLD.h - player.y);
  if (d >= margin) return;
  const strength = (1 - d / margin) * 0.5;
  const { w, h } = state.view;
  const band = 90;
  const gradient = (x0, y0, x1, y1) => {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, `rgba(255,64,86,${strength.toFixed(3)})`);
    g.addColorStop(1, 'rgba(255,64,86,0)');
    return g;
  };
  ctx.save();
  if (player.x < margin) { ctx.fillStyle = gradient(0, 0, band, 0); ctx.fillRect(0, 0, band, h); }
  if (WORLD.w - player.x < margin) { ctx.fillStyle = gradient(w, 0, w - band, 0); ctx.fillRect(w - band, 0, band, h); }
  if (player.y < margin) { ctx.fillStyle = gradient(0, 0, 0, band); ctx.fillRect(0, 0, w, band); }
  if (WORLD.h - player.y < margin) { ctx.fillStyle = gradient(0, h, 0, h - band); ctx.fillRect(0, h - band, w, band); }
  ctx.restore();
}

function drawVirtualPointer(ctx) {
  const { x, y } = state.virtualPointer;
  ctx.save();
  ctx.strokeStyle = state.pointerLocked ? 'rgba(255,70,90,.85)' : 'rgba(70,110,180,.6)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x - 14, y); ctx.lineTo(x - 5, y); ctx.moveTo(x + 5, y); ctx.lineTo(x + 14, y);
  ctx.moveTo(x, y - 14); ctx.lineTo(x, y - 5); ctx.moveTo(x, y + 5); ctx.lineTo(x, y + 14); ctx.stroke();
  ctx.restore();
}

function drawMiniMap() {
  const canvas = $('#mini-map');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#e3ecff'; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#ff4056'; ctx.lineWidth = 2; ctx.strokeRect(2, 2, w - 4, h - 4);
  const sx = (w - 8) / WORLD.w;
  const sy = (h - 8) / WORLD.h;
  for (let i = 0; i < state.food.length; i += 8) {
    const food = state.food[i];
    ctx.fillStyle = food.color;
    ctx.fillRect(4 + food.x * sx, 4 + food.y * sy, 2, 2);
  }
  for (const snake of state.snakes) {
    if (!snake.alive) continue;
    ctx.fillStyle = snake.isPlayer ? '#31d07f' : (snake.hunt ? '#ff4056' : snake.skin.colors[0]);
    ctx.beginPath(); ctx.arc(4 + snake.x * sx, 4 + snake.y * sy, snake.isPlayer ? 4 : (snake.hunt ? 3.5 : 2.5), 0, Math.PI * 2); ctx.fill();
  }
  const player = state.snakes[0];
  if (player) {
    ctx.strokeStyle = '#31d07f';
    ctx.strokeRect(4 + state.camera.x * sx, 4 + state.camera.y * sy, state.view.w * sx, state.view.h * sy);
  }
}

function drawFrame() {
  const canvas = $('#game-canvas');
  const ctx = canvas.getContext('2d');
  const player = state.snakes[0];
  if (player) {
    state.camera.x = clamp(player.x - state.view.w / 2, 0, Math.max(0, WORLD.w - state.view.w));
    state.camera.y = clamp(player.y - state.view.h / 2, 0, Math.max(0, WORLD.h - state.view.h));
  }
  drawGrid(ctx);
  drawHuntCues(ctx);
  for (const food of state.food) drawFood(ctx, food, state.camera);
  const ordered = [...state.snakes].filter((snake) => snake.alive).sort((a, b) => a.length - b.length);
  for (const snake of ordered) drawSnake(ctx, snake, state.camera);
  for (let i = state.particles.length - 1; i >= 0; i -= 1) {
    const p = state.particles[i];
    if (p.life <= 0) { state.particles.splice(i, 1); continue; }
    ctx.save(); ctx.globalAlpha = Math.min(1, p.life); ctx.fillStyle = '#ffb22e'; ctx.font = 'bold 13px Microsoft YaHei';
    ctx.fillText(p.text, p.x - state.camera.x, p.y - state.camera.y - (1 - p.life) * 24); ctx.restore();
  }
  drawEdgeWarning(ctx);
  drawVirtualPointer(ctx);
  drawMiniMap();
}

function loop(now) {
  if (!state.running) return;
  const dt = Math.min(0.032, Math.max(0.001, (now - state.lastTime) / 1000));
  state.lastTime = now;
  updateAim(dt);
  for (const snake of state.snakes) updateSnake(snake, dt, now);
  if (!state.running) return;
  checkCollisions(now);
  if (!state.running) return;
  for (const p of state.particles) p.life -= dt;
  updateRanking();
  state.hudTimer -= dt;
  if (state.hudTimer <= 0) { state.hudTimer = 0.2; renderHud(); }
  drawFrame();
  state.raf = requestAnimationFrame(loop);
}

function lockPointer() {
  const canvas = $('#game-canvas');
  if (!canvas || typeof canvas.requestPointerLock !== 'function') return;
  try {
    const result = canvas.requestPointerLock();
    if (result && typeof result.catch === 'function') result.catch(() => {
      state.pointerLocked = false;
      $('#pointer-status').textContent = '鼠标未锁定，点击画面重试';
    });
  } catch (_) {
    state.pointerLocked = false;
    $('#pointer-status').textContent = '鼠标未锁定，点击画面重试';
  }
}

function releasePointer() {
  try { if (document.pointerLockElement) document.exitPointerLock(); } catch (_) { /* ignore */ }
}

async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      const maximize = window.buddyAPI?.companionAction?.('windowMax', { target: 'snake-battle' });
      if (maximize && typeof maximize.catch === 'function') maximize.catch(() => {});
      if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
      $('#fullscreen-btn').textContent = '⛶ 退出全屏';
    } else {
      if (document.exitFullscreen) await document.exitFullscreen();
      const restore = window.buddyAPI?.companionAction?.('windowMax', { target: 'snake-battle' });
      if (restore && typeof restore.catch === 'function') restore.catch(() => {});
      $('#fullscreen-btn').textContent = '⛶ 全屏';
    }
  } catch (_) {
    toast('全屏切换未生效，可继续使用最大化窗口');
  }
  setTimeout(resizeGame, 80);
}

function resizeGame() {
  if (state.screen !== 'game') return;
  const fit = fitCanvas($('#game-canvas'));
  state.view.w = fit.w; state.view.h = fit.h; state.view.dpr = fit.dpr;
  // 视口变化会让「中心」移动：把准星放回当前方向上，方向保持不变，避免全屏切换时突然改向。
  state.pointerTarget = {
    x: clamp(fit.w / 2 + Math.cos(state.inputAngle) * AIM.radius, 12, Math.max(13, fit.w - 12)),
    y: clamp(fit.h / 2 + Math.sin(state.inputAngle) * AIM.radius, 12, Math.max(13, fit.h - 12))
  };
  state.virtualPointer = { ...state.pointerTarget };
  state.lastMouse = { x: null, y: null };
}

/** 立即对齐方向（仅用于开局 / 尺寸变化）；正常对局走 updateAim 的逐帧平滑。 */
function updateInputFromPointer() {
  const dx = state.virtualPointer.x - state.view.w / 2;
  const dy = state.virtualPointer.y - state.view.h / 2;
  if (Math.hypot(dx, dy) >= AIM.deadZone) state.inputAngle = Math.atan2(dy, dx);
}

/** 每帧平滑：准星跟随目标点、方向按最大角速度转动，消除指针瞬移与突然反转。 */
function updateAim(dt) {
  state.virtualPointer.x += (state.pointerTarget.x - state.virtualPointer.x) * AIM.follow;
  state.virtualPointer.y += (state.pointerTarget.y - state.virtualPointer.y) * AIM.follow;
  if (state.inputSource !== 'pointer') return;
  const dx = state.virtualPointer.x - state.view.w / 2;
  const dy = state.virtualPointer.y - state.view.h / 2;
  if (Math.hypot(dx, dy) < AIM.deadZone) return;
  const target = Math.atan2(dy, dx);
  state.inputAngle += clamp(angleDelta(state.inputAngle, target), -AIM.maxTurn * dt, AIM.maxTurn * dt);
}

function showScreen(name) {
  const target = name === 'bag' ? 'shop' : name;
  if (state.screen === 'game' && target !== 'game') {
    state.running = false;
    cancelAnimationFrame(state.raf);
    releasePointer();
  }
  if (target !== 'result' && document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }
  state.screen = target;
  $$('.screen').forEach((screen) => screen.classList.toggle('is-active', screen.dataset.screen === target));
  $$('.nav-btn').forEach((button) => button.classList.toggle('is-active', button.dataset.nav === name));
  if (target === 'lobby') requestAnimationFrame(() => drawPreview($('#snake-preview'), skinFor(state.save.active)));
  if (target === 'shop') renderShop(state.ownedOnly);
  if (target === 'rank') renderRank();
  if (target === 'game') resizeGame();
  if (target === 'result' && state.lastResult) requestAnimationFrame(() => drawPreview($('#result-snake'), skinFor(state.save.active)));
  updateWallet();
}

function updateWallet() {
  const coins = state.save.coins;
  for (const id of ['#coin-count', '#shop-coins', '#rank-coins']) {
    const node = $(id);
    if (node) node.textContent = coins;
  }
  const skin = skinFor(state.save.active);
  $('#profile-skin').textContent = `${skin.name} · 皮肤工坊可更换`;
  $('#active-skin-badge').textContent = skin.name;
  const avatar = $('#profile-avatar');
  if (avatar) avatar.style.background = `radial-gradient(circle at 50% 40%, #fff 0 36%, ${skin.colors[0]} 38% 100%)`;
}

function renderShop(ownedOnly = false) {
  state.ownedOnly = ownedOnly;
  $('#shop-title').textContent = ownedOnly ? '我的背包' : '皮肤工坊';
  $('#shop-note').textContent = ownedOnly
    ? '这里只显示已拥有的时装，点击可直接装备；新时装在对局获得排名金币后兑换。'
    : '所有时装只使用对局排名奖励兑换。没有抽奖、没有付费入口。';
  const list = ownedOnly ? SKINS.filter((skin) => state.save.owned.includes(skin.id)) : SKINS;
  $('#skin-grid').innerHTML = list.map((skin) => {
    const owned = state.save.owned.includes(skin.id);
    const active = state.save.active === skin.id;
    return `
      <article class="skin-card ${active ? 'is-active' : ''}">
        <span class="skin-rarity">${esc(skin.rarity)}</span>
        <div class="skin-preview">${[0, 1, 2, 3].map((i) => `<i data-color="${esc(segmentColor(skin, i))}"></i>`).join('')}</div>
        <h3>${esc(skin.name)}</h3>
        <p>${esc(skin.desc)}</p>
        <div class="skin-foot">
          <span class="skin-price">${owned ? (active ? '已装备' : '已拥有') : `<span class="coin-icon">●</span>${skin.price}`}</span>
          <button class="skin-buy ${owned ? 'is-owned' : ''}" type="button" data-skin="${esc(skin.id)}" ${active ? 'disabled' : ''}>${active ? '使用中' : owned ? '装备' : '兑换'}</button>
        </div>
      </article>`;
  }).join('');
  // CSP 为 style-src 'self'：innerHTML 里的内联 style 属性会被拦截，改用 CSSOM 写入预览色。
  $$('#skin-grid .skin-preview i[data-color]').forEach((node) => {
    node.style.background = node.dataset.color;
  });
  $$('[data-skin]').forEach((button) => button.addEventListener('click', () => {
    const skinId = button.dataset.skin;
    const result = state.save.owned.includes(skinId) ? equipSkin(state.save, skinId) : purchaseSkin(state.save, skinId);
    if (!result.ok) { toast(result.error); return; }
    state.save = result.save;
    writeSave(window.localStorage, state.save);
    toast(result.alreadyOwned ? '已装备' : '兑换成功并已装备');
    tone(720, 0.09);
    renderShop(state.ownedOnly);
    updateWallet();
  }));
}

function renderRank() {
  const summary = [
    ['最佳长度', state.save.bestLength], ['最佳排名', state.save.bestRank || '—'],
    ['对局数', state.save.matches], ['累计击杀', state.save.kills]
  ];
  $('#rank-summary').innerHTML = summary.map(([label, value]) => `<div class="rank-stat"><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join('');
  const rows = rankHistory(state.save);
  if (!rows.length) {
    $('#rank-list').innerHTML = '<div class="rank-row header"><span>名次</span><span>模式</span><span>长度</span><span>击杀</span><span>排名</span><span>奖励</span></div><div class="rank-empty">还没有对局记录，先开一把吧。</div>';
    return;
  }
  $('#rank-list').innerHTML = '<div class="rank-row header"><span>名次</span><span>模式</span><span>长度</span><span>击杀</span><span>排名</span><span>奖励</span></div>'
    + rows.map((item, index) => `
      <div class="rank-row">
        <span class="rank-medal">${index < 3 ? ['🥇', '🥈', '🥉'][index] : index + 1}</span>
        <span>${esc(MODES[item.mode] || '无尽模式')}</span>
        <span>${item.length}</span><span>${item.kills}</span><span>第 ${item.rank} 名</span>
        <span><span class="coin-icon">●</span>${item.coins}</span>
      </div>`).join('');
}

function startGame(mode = 'endless') {
  cancelAnimationFrame(state.raf);
  state.running = false;
  showScreen('game');
  resizeGame();
  initWorld(mode);
  $('#fullscreen-btn').textContent = '⛶ 全屏';
  $('#pointer-status').textContent = '正在锁定鼠标 · 移动即可转向';
  state.running = true;
  state.lastTime = performance.now();
  lockPointer();
  drawFrame();
  state.raf = requestAnimationFrame(loop);
  tone(440, 0.08);
}

function endGame(reason = '游戏结束') {
  if (!state.running) return;
  state.running = false;
  cancelAnimationFrame(state.raf);
  releasePointer();
  const player = state.snakes[0];
  const rank = playerRank();
  const total = TOTAL_SNAKES;
  const reward = rankReward({ rank, total, length: player.length, kills: player.kills, food: player.food, mode: state.mode });
  const applied = applyMatch(state.save, {
    rank, total, length: player.length, kills: player.kills, food: player.food, mode: state.mode, at: Date.now()
  });
  state.save = applied.save;
  writeSave(window.localStorage, state.save);
  state.lastResult = { ...applied.entry, reason, reward };
  $('#result-length').textContent = player.length;
  $('#result-kills').textContent = player.kills;
  $('#result-rank').textContent = `${rank} / ${total} · ${rankTitle(rank)}`;
  $('#result-coins').textContent = reward.total;
  $('#result-percentile').textContent = `超越了 ${percentile(rank, total)}% 的对局 · ${esc(reason)}`;
  $('#reward-breakdown').innerHTML = [
    ['排名奖励', reward.rankBonus], ['长度奖励', reward.lengthBonus],
    ['击杀奖励', reward.killBonus], ['拾取奖励', reward.foodBonus],
    ['团战加成', reward.modeBonus]
  ].map(([label, value]) => `<span>${label} +${value}</span>`).join('');
  showScreen('result');
  tone(160, 0.2, 'triangle');
  toast(`本局获得 ${reward.total} 金币`);
}

function bind() {
  $$('[data-nav]').forEach((button) => button.addEventListener('click', () => {
    const target = button.dataset.nav;
    if (target === 'bag') { state.ownedOnly = true; showScreen('bag'); return; }
    if (target === 'shop') state.ownedOnly = false;
    showScreen(target);
  }));
  $$('[data-start]').forEach((card) => {
    const start = () => startGame(card.dataset.start);
    card.addEventListener('click', start);
    card.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') start(); });
  });
  $$('.task-chip').forEach((button) => button.addEventListener('click', () => toast('完成目标会体现在长度、击杀与排名奖励中')));
  $('#sound-btn').addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    $('#sound-btn').textContent = state.soundEnabled ? '♪' : '♪̸';
    toast(state.soundEnabled ? '音效已开启' : '音效已关闭');
  });
  $('#play-again').addEventListener('click', () => startGame(state.mode));
  $('#quit-game').addEventListener('click', () => endGame('主动结束本局'));
  $('#fullscreen-btn').addEventListener('click', toggleFullscreen);

  const canvas = $('#game-canvas');
  document.addEventListener('mousemove', (event) => {
    if (state.screen !== 'game') return;
    // 摇杆刚被使用时短暂忽略鼠标微动，避免两套输入互相抢方向。
    if (state.inputSource === 'joystick' && performance.now() - state.lastJoyAt < 1200) {
      state.lastMouse.x = event.clientX; state.lastMouse.y = event.clientY;
      return;
    }
    let mx = Number.isFinite(event.movementX) ? event.movementX : 0;
    let my = Number.isFinite(event.movementY) ? event.movementY : 0;
    // 未锁定环境可能不给 movement，退化为相邻两帧 client 坐标之差。
    if (!state.pointerLocked && mx === 0 && my === 0 && state.lastMouse.x != null) {
      mx = event.clientX - state.lastMouse.x;
      my = event.clientY - state.lastMouse.y;
    }
    state.lastMouse.x = event.clientX; state.lastMouse.y = event.clientY;
    // 过滤 pointer lock / 系统补偿造成的单帧巨跳，这是准星「瞬移」的主要来源。
    const mag = Math.hypot(mx, my);
    if (mag > AIM.maxDelta) { mx = mx / mag * AIM.maxDelta; my = my / mag * AIM.maxDelta; }
    if (!Number.isFinite(mx) || !Number.isFinite(my)) return;
    state.inputSource = 'pointer';
    state.pointerTarget.x = clamp(state.pointerTarget.x + mx, 12, Math.max(13, state.view.w - 12));
    state.pointerTarget.y = clamp(state.pointerTarget.y + my, 12, Math.max(13, state.view.h - 12));
  });
  canvas.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    if (!state.pointerLocked) lockPointer();
    state.boost = true;
    $('#boost-btn').classList.add('is-active');
  });
  window.addEventListener('mouseup', () => {
    state.boost = false;
    $('#boost-btn').classList.remove('is-active');
  });
  window.addEventListener('keydown', (event) => {
    if (state.screen !== 'game') return;
    if (event.code === 'Space') {
      event.preventDefault();
      state.boost = true;
      $('#boost-btn').classList.add('is-active');
    } else if (event.code === 'KeyF') {
      event.preventDefault();
      toggleFullscreen();
    } else if (event.code === 'KeyQ') {
      event.preventDefault();
      endGame('主动结束本局');
    }
  });
  window.addEventListener('keyup', (event) => {
    if (event.code === 'Space') {
      state.boost = false;
      $('#boost-btn').classList.remove('is-active');
    }
  });
  const boostBtn = $('#boost-btn');
  boostBtn.addEventListener('pointerdown', (event) => { event.preventDefault(); state.boost = true; boostBtn.classList.add('is-active'); });
  boostBtn.addEventListener('pointerup', () => { state.boost = false; boostBtn.classList.remove('is-active'); });
  boostBtn.addEventListener('pointercancel', () => { state.boost = false; boostBtn.classList.remove('is-active'); });

  const joy = $('#joystick');
  const setJoy = (event) => {
    const rect = joy.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    if (Math.hypot(dx, dy) > 8) {
      state.inputAngle = Math.atan2(dy, dx);
      state.inputSource = 'joystick';
      state.lastJoyAt = performance.now();
      state.pointerTarget.x = clamp(state.view.w / 2 + Math.cos(state.inputAngle) * AIM.radius, 12, Math.max(13, state.view.w - 12));
      state.pointerTarget.y = clamp(state.view.h / 2 + Math.sin(state.inputAngle) * AIM.radius, 12, Math.max(13, state.view.h - 12));
    }
  };
  joy.addEventListener('pointerdown', (event) => { event.preventDefault(); joy.setPointerCapture(event.pointerId); setJoy(event); });
  joy.addEventListener('pointermove', (event) => { if (joy.hasPointerCapture(event.pointerId)) setJoy(event); });
  joy.addEventListener('pointerup', (event) => { if (joy.hasPointerCapture(event.pointerId)) joy.releasePointerCapture(event.pointerId); });

  document.addEventListener('pointerlockchange', () => {
    state.pointerLocked = document.pointerLockElement === canvas;
    // 锁定状态切换时丢弃上一帧坐标，避免补偿跳变把准星甩到边缘。
    state.lastMouse = { x: null, y: null };
    const status = $('#pointer-status');
    if (status) status.textContent = state.pointerLocked ? '鼠标已锁定' : '鼠标未锁定，点击画面重试';
  });
  document.addEventListener('fullscreenchange', () => {
    state.fullscreen = Boolean(document.fullscreenElement);
    $('#fullscreen-btn').textContent = state.fullscreen ? '⛶ 退出全屏' : '⛶ 全屏';
    setTimeout(resizeGame, 60);
  });
  window.addEventListener('resize', resizeGame);

  const bar = document.querySelector('.ui-winbar');
  if (bar && window.buddyAPI && typeof window.buddyAPI.companionAction === 'function') {
    const ctl = (action) => {
      const result = window.buddyAPI.companionAction(action, { target: bar.dataset.win });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    };
    bar.querySelector('.ui-win-min')?.addEventListener('click', () => ctl('windowMin'));
    bar.querySelector('.ui-win-max')?.addEventListener('click', () => ctl('windowMax'));
    bar.querySelector('.ui-win-close')?.addEventListener('click', () => window.close());
  }
}

function init() {
  bind();
  updateWallet();
  showScreen('lobby');
}

window.__buddySnakeBattle = {
  version: VERSION,
  state: () => ({
    screen: state.screen, running: state.running, mode: state.mode,
    world: WORLD, coins: state.save.coins, skins: SKINS.length,
    pointerLocked: state.pointerLocked, fullscreen: state.fullscreen,
    hunters: state.hunters, inputAngle: state.inputAngle
  }),
  start: startGame,
  end: endGame,
  show: showScreen,
  reward: rankReward,
  purchase: (id) => { const r = purchaseSkin(state.save, id); if (r.ok) { state.save = r.save; writeSave(window.localStorage, state.save); } return r.ok; }
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
