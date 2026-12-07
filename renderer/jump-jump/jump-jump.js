'use strict';

/**
 * 跳一跳 · 方块跳跃（渲染与交互层）。
 * 规则全部来自 logic.js（同一份文件被单测直接 require），这里只负责画面、
 * 输入与流程。零网络、零外部素材，存档只有本机 localStorage 的最高分。
 */

const L = window.JumpJumpLogic;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = canvas.width;
const H = canvas.height;

const el = {
  score: document.getElementById('hud-score'),
  combo: document.getElementById('hud-combo'),
  best: document.getElementById('hud-best'),
  startPanel: document.getElementById('start-panel'),
  overPanel: document.getElementById('over-panel'),
  start: document.getElementById('btn-start'),
  retry: document.getElementById('btn-retry'),
  overScore: document.getElementById('over-score'),
  overCombo: document.getElementById('over-combo'),
  overBest: document.getElementById('over-best'),
  overNew: document.getElementById('over-new'),
  chargeWrap: document.getElementById('charge-wrap'),
  chargeFill: document.getElementById('charge-fill'),
  floatLayer: document.getElementById('float-layer')
};

/** 游戏相位：menu / idle / charging / jumping / over。 */
const state = {
  phase: 'menu',
  platforms: [],
  current: 0,
  player: { x: 0, y: 0 },
  jump: null,
  charge: 0,
  chargeDir: 1,
  score: 0,
  combo: 0,
  maxCombo: 0,
  best: L.loadBest(window.localStorage),
  camera: { x: 0, y: 0 },
  particles: [],
  shake: 0,
  muted: false,
  lastTs: 0,
  spaceHeld: false
};

/** Web Audio 简易音效（无音频文件，失败静默）。 */
let audioCtx = null;
function playTone(freq, duration = 0.09) {
  if (state.muted) return;
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    if (!audioCtx) audioCtx = new Ctor();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    const now = audioCtx.currentTime;
    gain.gain.setValueAtTime(0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.start(now);
    osc.stop(now + duration);
  } catch { /* 音频不可用时静默 */ }
}

/** 创建一块普通起始平台。 */
function makeStartPlatform() {
  return {
    x: 0, y: 0, halfW: 36, halfD: 21,
    special: false, type: 'normal', label: '', glyph: '',
    color: '', bonus: 0, specialTaken: false
  };
}

/** 重置并开局。 */
function startGame() {
  state.platforms = [makeStartPlatform()];
  while (state.platforms.length < 4) {
    const prev = state.platforms[state.platforms.length - 1];
    state.platforms.push(L.nextPlatform(prev, state.platforms.length));
  }
  state.current = 0;
  state.player = { x: 0, y: 0 };
  state.camera = { x: 0, y: 0 };
  state.jump = null;
  state.charge = 0;
  state.chargeDir = 1;
  state.score = 0;
  state.combo = 0;
  state.maxCombo = 0;
  state.particles.length = 0;
  state.shake = 0;
  state.phase = 'idle';
  el.startPanel.classList.add('is-hidden');
  el.overPanel.classList.add('is-hidden');
  el.chargeWrap.classList.remove('is-hidden');
  syncHud();
}

/** 开始蓄力（只在站稳时有效）。 */
function beginCharge() {
  if (state.phase !== 'idle') return;
  state.phase = 'charging';
  state.charge = 0;
  state.chargeDir = 1;
}

/** 松手起跳。 */
function releaseJump() {
  if (state.phase !== 'charging') return;
  const from = state.platforms[state.current];
  const target = state.platforms[state.current + 1];
  if (!from || !target) return;
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const rawDistance = Math.hypot(dx, dy) || 1;
  const jumpDistance = L.powerToDistance(state.charge);
  state.jump = {
    fromX: from.x,
    fromY: from.y,
    toX: from.x + (dx / rawDistance) * jumpDistance,
    toY: from.y + (dy / rawDistance) * jumpDistance,
    t: 0,
    duration: 300 + jumpDistance * 1.5
  };
  state.phase = 'jumping';
  playTone(420 + state.charge * 320, 0.07);
}

/** 落地结算。 */
function finishJump() {
  const target = state.platforms[state.current + 1];
  if (!target) { gameOver(); return; }
  const landing = { x: state.jump.toX, y: state.jump.toY };
  const result = L.judgeLanding(landing, target);
  if (!result.onPlatform) {
    state.player = landing;
    gameOver();
    return;
  }

  const gain = L.scoreForLanding(result, state.combo, target);
  target.specialTaken = true;
  state.score += gain.score;
  state.combo = gain.combo;
  state.maxCombo = Math.max(state.maxCombo, state.combo);
  state.current += 1;
  state.player = { x: target.x, y: target.y };

  while (state.platforms.length < state.current + 4) {
    const prev = state.platforms[state.platforms.length - 1];
    state.platforms.push(L.nextPlatform(prev, state.platforms.length));
  }

  spawnParticles(target.x, target.y, result.center ? 10 : 5);
  showFloat(`+${gain.score}`, target.x, target.y, false);
  if (gain.bonus) showFloat(`+${gain.bonus} ${gain.specialLabel}`, target.x, target.y - 22, true);
  playTone(result.center ? 880 : 560, result.center ? 0.14 : 0.08);
  if (result.center) state.shake = 4;

  state.jump = null;
  state.charge = 0;
  state.chargeDir = 1;
  state.phase = 'idle';
  syncHud();
}

/** 游戏结束面板。 */
function gameOver() {
  state.phase = 'over';
  const previous = state.best;
  const best = L.saveBest(window.localStorage, state.score, previous);
  const isNew = state.score > previous && state.score > 0;
  state.best = best;
  el.overScore.textContent = String(state.score);
  el.overCombo.textContent = String(state.maxCombo);
  el.overBest.textContent = String(best);
  el.overNew.classList.toggle('is-hidden', !isNew);
  el.overPanel.classList.remove('is-hidden');
  el.chargeWrap.classList.add('is-hidden');
  el.floatLayer.textContent = '';
  playTone(180, 0.3);
  syncHud();
}

/** 同步 HUD 数字。 */
function syncHud() {
  el.score.textContent = String(state.score);
  el.combo.textContent = String(state.combo);
  el.best.textContent = String(state.best);
}

/**
 * 在浮动层显示一次加分。
 * @param {string} text 文案
 * @param {number} worldX 世界坐标 X
 * @param {number} worldY 世界坐标 Y
 * @param {boolean} bonus 是否特殊奖励
 */
function showFloat(text, worldX, worldY, bonus) {
  const node = document.createElement('div');
  node.className = bonus ? 'float-score bonus' : 'float-score';
  node.textContent = text;
  node.style.left = `${Math.round(worldX - state.camera.x)}px`;
  node.style.top = `${Math.round(worldY - state.camera.y - 30)}px`;
  el.floatLayer.appendChild(node);
  setTimeout(() => node.remove(), 920);
}

/** 落地粒子。 */
function spawnParticles(worldX, worldY, count) {
  for (let i = 0; i < count; i += 1) {
    const angle = (Math.PI * 2 * i) / count;
    state.particles.push({
      x: worldX, y: worldY,
      vx: Math.cos(angle) * (1.2 + Math.random() * 1.6),
      vy: Math.sin(angle) * (0.8 + Math.random() * 1.2) - 1,
      life: 1,
      color: i % 2 ? '#ffd166' : '#b36cff'
    });
  }
}

/** 每帧推进逻辑。 */
function update(dt) {
  if (state.phase === 'charging') {
    state.charge += state.chargeDir * dt / 820;
    if (state.charge >= 1) { state.charge = 1; state.chargeDir = -1; }
    else if (state.charge <= 0) { state.charge = 0; state.chargeDir = 1; }
    el.chargeFill.style.width = `${Math.round(state.charge * 100)}%`;
  }

  if (state.phase === 'jumping' && state.jump) {
    state.jump.t += dt;
    if (state.jump.t >= state.jump.duration) finishJump();
  }

  if (state.phase !== 'menu') {
    const targetX = state.player.x - W / 2;
    const targetY = state.player.y - H * 0.68;
    const k = Math.min(1, dt / 200);
    state.camera.x += (targetX - state.camera.x) * k;
    state.camera.y += (targetY - state.camera.y) * k;
  }

  if (state.shake > 0) state.shake = Math.max(0, state.shake - dt / 45);
  for (const particle of state.particles) {
    particle.x += particle.vx * dt / 16;
    particle.y += particle.vy * dt / 16;
    particle.vy += 0.06 * dt / 16;
    particle.life -= dt / 620;
  }
  state.particles = state.particles.filter((particle) => particle.life > 0);
}

/** 把十六进制颜色调暗（用于立方体侧面）。 */
function darken(hex, amount) {
  const value = String(hex || '#6f7ee8').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(value)) return '#3b447f';
  const num = parseInt(value, 16);
  const r = Math.max(0, (num >> 16) - amount);
  const g = Math.max(0, ((num >> 8) & 0xff) - amount);
  const b = Math.max(0, (num & 0xff) - amount);
  return `rgb(${r}, ${g}, ${b})`;
}

/** 绘制一块等距立方体平台。 */
function drawPlatform(platform, index) {
  const sx = Math.round(platform.x - state.camera.x);
  const sy = Math.round(platform.y - state.camera.y);
  const hw = platform.halfW;
  const hd = platform.halfD;
  const depth = 13;
  if (sy < -80 || sy > H + 140 || sx < -140 || sx > W + 140) return;

  const isCurrent = index === state.current;
  const base = platform.special ? platform.color : (isCurrent ? '#6f7ee8' : '#5866c4');
  ctx.save();

  // 地面投影
  ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
  ctx.beginPath();
  ctx.ellipse(sx, sy + hd + depth + 6, hw * 0.92, hd * 0.68, 0, 0, Math.PI * 2);
  ctx.fill();

  // 右侧面
  ctx.fillStyle = darken(base, 42);
  ctx.beginPath();
  ctx.moveTo(sx + hw, sy);
  ctx.lineTo(sx + hw, sy + depth);
  ctx.lineTo(sx, sy + hd + depth);
  ctx.lineTo(sx, sy + hd);
  ctx.closePath();
  ctx.fill();

  // 左侧面
  ctx.fillStyle = darken(base, 66);
  ctx.beginPath();
  ctx.moveTo(sx - hw, sy);
  ctx.lineTo(sx - hw, sy + depth);
  ctx.lineTo(sx, sy + hd + depth);
  ctx.lineTo(sx, sy + hd);
  ctx.closePath();
  ctx.fill();

  // 顶面菱形
  const gradient = ctx.createLinearGradient(sx - hw, sy - hd, sx + hw, sy + hd);
  gradient.addColorStop(0, base);
  gradient.addColorStop(1, darken(base, 22));
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.moveTo(sx, sy - hd);
  ctx.lineTo(sx + hw, sy);
  ctx.lineTo(sx, sy + hd);
  ctx.lineTo(sx - hw, sy);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // 中心点 / 特殊方块图标
  if (platform.special) {
    ctx.fillStyle = 'rgba(12, 14, 34, 0.78)';
    ctx.beginPath();
    ctx.arc(sx, sy, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(platform.glyph, sx, sy + 1);
    if (platform.specialTaken) {
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.font = '10px sans-serif';
      ctx.fillText('✓', sx + 11, sy - 10);
    }
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath();
    ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** 绘制角色（蓄力压扁、跳跃拉伸）。 */
function drawPlayer() {
  let x = state.player.x;
  let y = state.player.y;
  let stretch = 1;
  let squash = 1;

  if (state.phase === 'charging') {
    squash = 1 - state.charge * 0.34;
    stretch = 1 + state.charge * 0.12;
  } else if (state.phase === 'jumping' && state.jump) {
    const t = Math.min(1, state.jump.t / state.jump.duration);
    x = state.jump.fromX + (state.jump.toX - state.jump.fromX) * t;
    y = state.jump.fromY + (state.jump.toY - state.jump.fromY) * t - Math.sin(t * Math.PI) * 78;
    stretch = 1.12;
  }

  const sx = Math.round(x - state.camera.x);
  const sy = Math.round(y - state.camera.y);
  ctx.save();

  // 投影
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.beginPath();
  ctx.ellipse(sx, sy + 4, 12 * stretch, 5, 0, 0, Math.PI * 2);
  ctx.fill();

  // 身体
  const bodyGradient = ctx.createLinearGradient(sx, sy - 30, sx, sy);
  bodyGradient.addColorStop(0, '#ffd166');
  bodyGradient.addColorStop(1, '#ff8f6b');
  ctx.fillStyle = bodyGradient;
  ctx.beginPath();
  ctx.ellipse(sx, sy - 13 * squash, 12 * stretch, 15 * squash, 0, 0, Math.PI * 2);
  ctx.fill();

  // 头
  ctx.fillStyle = '#fff3d6';
  ctx.beginPath();
  ctx.arc(sx, sy - 30 * squash, 9, 0, Math.PI * 2);
  ctx.fill();

  // 眼睛
  ctx.fillStyle = '#2b2f4a';
  ctx.beginPath();
  ctx.arc(sx - 3, sy - 31 * squash, 1.4, 0, Math.PI * 2);
  ctx.arc(sx + 3, sy - 31 * squash, 1.4, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

/** 绘制背景网格与光晕。 */
function drawBackground() {
  ctx.fillStyle = '#0d1026';
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W / 2, H * 0.28, 20, W / 2, H * 0.28, H * 0.7);
  glow.addColorStop(0, 'rgba(124, 140, 255, 0.20)');
  glow.addColorStop(1, 'rgba(10, 12, 28, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // 随相机缓慢移动的网格，强化前进感
  ctx.strokeStyle = 'rgba(150, 166, 255, 0.05)';
  ctx.lineWidth = 1;
  const offsetY = ((-state.camera.y * 0.35) % 64 + 64) % 64;
  for (let y = offsetY - 64; y < H + 64; y += 64) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  for (let x = 0; x < W; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
}

/** 绘制一帧。 */
function render() {
  ctx.save();
  if (state.shake > 0) {
    ctx.translate((Math.random() - 0.5) * state.shake, (Math.random() - 0.5) * state.shake);
  }
  drawBackground();

  for (let i = 0; i < state.platforms.length; i += 1) {
    drawPlatform(state.platforms[i], i);
  }

  for (const particle of state.particles) {
    ctx.globalAlpha = Math.max(0, particle.life);
    ctx.fillStyle = particle.color;
    ctx.beginPath();
    ctx.arc(
      Math.round(particle.x - state.camera.x),
      Math.round(particle.y - state.camera.y),
      2.5, 0, Math.PI * 2
    );
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  if (state.phase !== 'menu' && state.phase !== 'over') drawPlayer();
  ctx.restore();
}

/** 主循环。 */
function frame(timestamp) {
  const dt = Math.min(48, timestamp - (state.lastTs || timestamp));
  state.lastTs = timestamp;
  update(dt);
  render();
  requestAnimationFrame(frame);
}

// ── 输入 ──
canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== undefined && event.button !== 0) return;
  event.preventDefault();
  beginCharge();
});
window.addEventListener('pointerup', () => releaseJump());
window.addEventListener('pointercancel', () => releaseJump());

window.addEventListener('keydown', (event) => {
  if (event.code === 'Space') {
    event.preventDefault();
    if (!state.spaceHeld) { state.spaceHeld = true; beginCharge(); }
    return;
  }
  if (event.key === 'r' || event.key === 'R') { startGame(); return; }
  if (event.key === 'm' || event.key === 'M') state.muted = !state.muted;
});
window.addEventListener('keyup', (event) => {
  if (event.code === 'Space') {
    event.preventDefault();
    state.spaceHeld = false;
    releaseJump();
  }
});

el.start.addEventListener('click', startGame);
el.retry.addEventListener('click', startGame);

// 标准窗口栏：关闭直接关闭当前 BrowserWindow，和其余工具窗一致；
// 最小化/最大化走主进程白名单，避免误关整个桌宠进程。
document.querySelectorAll('.ui-winbar-ctl button').forEach((button) => {
  button.addEventListener('click', () => {
    if (button.classList.contains('ui-win-close')) { window.close(); return; }
    const action = button.classList.contains('ui-win-min') ? 'windowMin' : 'windowMax';
    try {
      window.buddyAPI?.companionAction?.(action, { target: 'jump-jump' });
    } catch { /* 窗口能力不可用时静默 */ }
  });
});

syncHud();
requestAnimationFrame(frame);
