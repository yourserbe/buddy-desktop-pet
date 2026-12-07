'use strict';

/**
 * 天天酷跑 · 横版无尽跑酷（渲染与交互层）。
 * 规则来自 logic.js（同一份文件被单测直接 require），这里只负责画面与输入。
 * 零网络、零外部素材，最高分只存本机 localStorage。
 */

const L = window.DashRunnerLogic;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = L.WIDTH;
const H = L.HEIGHT;

const el = {
  score: document.getElementById('hud-score'),
  coins: document.getElementById('hud-coins'),
  distance: document.getElementById('hud-distance'),
  best: document.getElementById('hud-best'),
  shield: document.getElementById('pw-shield'),
  magnet: document.getElementById('pw-magnet'),
  dash: document.getElementById('pw-dash'),
  startPanel: document.getElementById('start-panel'),
  overPanel: document.getElementById('over-panel'),
  start: document.getElementById('btn-start'),
  retry: document.getElementById('btn-retry'),
  home: document.getElementById('btn-home'),
  characters: document.getElementById('character-list'),
  overScore: document.getElementById('over-score'),
  overCoins: document.getElementById('over-coins'),
  overDistance: document.getElementById('over-distance'),
  overBest: document.getElementById('over-best'),
  overNew: document.getElementById('over-new'),
  overTitle: document.getElementById('over-title')
};

const state = {
  phase: 'menu',
  character: 'cat',
  player: null,
  scrollX: 0,
  distance: 0,
  coins: 0,
  score: 0,
  best: L.loadBest(window.localStorage),
  chunks: [],
  nextChunkX: 0,
  floaters: [],
  muted: false,
  lastTs: 0,
  jumpQueued: false,
  slideQueued: false
};

/** Web Audio 简易音效。 */
let audioCtx = null;
function playTone(freq, duration = 0.08) {
  if (state.muted) return;
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return;
    if (!audioCtx) audioCtx = new Ctor();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    const now = audioCtx.currentTime;
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.start(now);
    osc.stop(now + duration);
  } catch { /* 音频不可用静默 */ }
}

/** 渲染角色选择卡片。 */
function renderCharacters() {
  el.characters.textContent = '';
  for (const character of L.CHARACTERS) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'character-card' + (character.id === state.character ? ' is-active' : '');
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', character.id === state.character ? 'true' : 'false');
    const face = document.createElement('div');
    face.className = 'face';
    face.textContent = character.glyph;
    const name = document.createElement('b');
    name.textContent = character.name;
    const desc = document.createElement('small');
    desc.textContent = character.desc;
    card.append(face, name, desc);
    card.addEventListener('click', () => {
      state.character = character.id;
      renderCharacters();
      playTone(620, 0.05);
    });
    el.characters.appendChild(card);
  }
}

/** 开局。 */
function startGame() {
  state.player = L.createPlayer(state.character);
  const character = L.characterById(state.character);
  if (character.powerup !== 'shield') L.applyPowerup(state.player, character.powerup);
  state.scrollX = 0;
  state.distance = 0;
  state.coins = 0;
  state.score = 0;
  state.chunks = [];
  state.nextChunkX = 0;
  state.floaters.length = 0;
  state.jumpQueued = false;
  state.slideQueued = false;
  while (state.nextChunkX < W * 2) {
    const chunk = L.makeChunk(state.nextChunkX, state.chunks.length);
    state.chunks.push(chunk);
    state.nextChunkX = chunk.endX;
  }
  state.phase = 'running';
  el.startPanel.classList.add('is-hidden');
  el.overPanel.classList.add('is-hidden');
  syncHud();
}

/** 结算。 */
function gameOver() {
  state.phase = 'over';
  const previous = state.best;
  const best = L.saveBest(window.localStorage, state.score, previous);
  const isNew = state.score > previous && state.score > 0;
  state.best = best;
  el.overScore.textContent = String(state.score);
  el.overCoins.textContent = String(state.coins);
  el.overDistance.textContent = `${Math.floor(state.distance / 10)} m`;
  el.overBest.textContent = String(best);
  el.overNew.classList.toggle('is-hidden', !isNew);
  el.overTitle.textContent = isNew ? '跑出新纪录！' : '撞到障碍啦';
  el.overPanel.classList.remove('is-hidden');
  playTone(160, 0.35);
  syncHud();
}

/** 同步 HUD 与道具栏。 */
function syncHud() {
  el.score.textContent = String(state.score);
  el.coins.textContent = String(state.coins);
  el.distance.textContent = String(Math.floor(state.distance / 10));
  el.best.textContent = String(state.best);
  const player = state.player;
  el.shield.classList.toggle('is-hidden', !player || player.shield <= 0);
  el.magnet.classList.toggle('is-hidden', !player || player.time >= (player.magnetUntil || 0));
  el.dash.classList.toggle('is-hidden', !player || player.time >= (player.dashUntil || 0));
}

/** 浮动提示（吃金币 / 道具）。 */
function addFloater(text, worldX, y, color) {
  state.floaters.push({
    text,
    x: worldX - state.scrollX,
    y,
    color: color || '#ffd166',
    life: 1
  });
}

/** 推进一帧。 */
function update(dt) {
  if (state.phase !== 'running' || !state.player) return;
  const player = state.player;
  const speed = L.speedForDistance(state.distance, player);
  const step = dt / 16;

  state.scrollX += speed * step;
  state.distance += speed * step;
  L.stepPlayer(player, dt, { jump: state.jumpQueued, slide: state.slideQueued });
  state.jumpQueued = false;
  state.slideQueued = false;

  // 预生成赛道，清理已离开屏幕的段落。
  while (state.nextChunkX < state.scrollX + W * 1.6) {
    const chunk = L.makeChunk(state.nextChunkX, state.chunks.length);
    state.chunks.push(chunk);
    state.nextChunkX = chunk.endX;
  }
  state.chunks = state.chunks.filter((chunk) => chunk.endX > state.scrollX - 160);

  const nearbyObstacles = [];
  const nearbyCoins = [];
  const nearbyPowerups = [];
  for (const chunk of state.chunks) {
    for (const obstacle of chunk.obstacles) {
      if (obstacle.x > state.scrollX - 60 && obstacle.x < state.scrollX + W + 60) nearbyObstacles.push(obstacle);
    }
    for (const coin of chunk.coins) {
      if (!coin.taken && coin.x > state.scrollX - 140 && coin.x < state.scrollX + W + 140) nearbyCoins.push(coin);
    }
    for (const item of chunk.powerups) {
      if (!item.taken && item.x > state.scrollX - 60 && item.x < state.scrollX + W + 60) nearbyPowerups.push(item);
    }
  }

  const magnetRadius = player.time < (player.magnetUntil || 0) ? 130 : 0;
  const worldX = state.scrollX + L.PLAYER_X;
  const result = L.checkCollisions(player, nearbyObstacles, nearbyCoins, nearbyPowerups, magnetRadius, worldX);

  if (result.coins > 0) {
    state.coins += result.coins;
    addFloater(`+${result.coins * 10}`, worldX, L.GROUND_Y - 90, '#ffd166');
    playTone(920, 0.05);
  }
  for (const kind of result.powerups) {
    L.applyPowerup(player, kind);
    const labels = { magnet: '🧲 磁铁', shield: '🛡 护盾', dash: '⚡ 冲刺' };
    addFloater(labels[kind] || kind, worldX, L.GROUND_Y - 110, '#7ce0a8');
    playTone(1180, 0.12);
  }
  if (!L.applyCollision(player, result)) {
    gameOver();
    return;
  }

  state.score = L.scoreForRun(state.distance, state.coins);

  for (const floater of state.floaters) {
    floater.y -= dt / 22;
    floater.life -= dt / 720;
  }
  state.floaters = state.floaters.filter((item) => item.life > 0);
  syncHud();
}

/** 视差背景。 */
function drawBackground() {
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#7ec8f5');
  sky.addColorStop(0.62, '#d6eaff');
  sky.addColorStop(1, '#b9ccec');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  // 太阳
  ctx.fillStyle = 'rgba(255, 236, 168, 0.9)';
  ctx.beginPath();
  ctx.arc(W - 140, 92, 42, 0, Math.PI * 2);
  ctx.fill();

  // 云：三层不同速度
  for (let layer = 0; layer < 3; layer += 1) {
    const speed = 0.06 + layer * 0.05;
    const baseY = 70 + layer * 42;
    ctx.fillStyle = `rgba(255,255,255,${0.48 - layer * 0.09})`;
    for (let i = -1; i < 8; i += 1) {
      const x = ((i * 210 - state.scrollX * speed) % (W + 420) + W + 420) % (W + 420) - 210;
      ctx.beginPath();
      ctx.ellipse(x, baseY, 54, 15, 0, 0, Math.PI * 2);
      ctx.ellipse(x + 34, baseY - 8, 34, 13, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 远山
  ctx.fillStyle = 'rgba(112, 148, 196, 0.45)';
  ctx.beginPath();
  ctx.moveTo(0, L.GROUND_Y);
  for (let x = 0; x <= W; x += 12) {
    const wave = Math.sin((x + state.scrollX * 0.12) / 92) * 26 + Math.sin((x + state.scrollX * 0.12) / 41) * 9;
    ctx.lineTo(x, L.GROUND_Y - 66 - wave);
  }
  ctx.lineTo(W, L.GROUND_Y);
  ctx.closePath();
  ctx.fill();

  // 中景丘陵
  ctx.fillStyle = 'rgba(84, 166, 132, 0.55)';
  ctx.beginPath();
  ctx.moveTo(0, L.GROUND_Y);
  for (let x = 0; x <= W; x += 10) {
    const wave = Math.sin((x + state.scrollX * 0.24) / 68) * 18;
    ctx.lineTo(x, L.GROUND_Y - 28 - wave);
  }
  ctx.lineTo(W, L.GROUND_Y);
  ctx.closePath();
  ctx.fill();
}

/** 绘制地面（坑处留空）。 */
function drawGround() {
  const pits = [];
  for (const chunk of state.chunks) {
    for (const obstacle of chunk.obstacles) {
      if (obstacle.type === 'pit') pits.push(obstacle);
    }
  }
  ctx.fillStyle = '#5fbf78';
  ctx.fillRect(0, L.GROUND_Y, W, H - L.GROUND_Y);
  ctx.fillStyle = '#3f8f5a';
  ctx.fillRect(0, L.GROUND_Y, W, 8);

  // 坑：用背景色盖出缺口
  for (const pit of pits) {
    const sx = pit.x - state.scrollX;
    if (sx > W || sx + pit.w < 0) continue;
    ctx.fillStyle = '#1b2b4a';
    ctx.fillRect(sx, L.GROUND_Y - 2, pit.w, H - L.GROUND_Y);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(sx, L.GROUND_Y - 2, 5, H - L.GROUND_Y);
    ctx.fillRect(sx + pit.w - 5, L.GROUND_Y - 2, 5, H - L.GROUND_Y);
  }

  // 地面纹理
  ctx.strokeStyle = 'rgba(255,255,255,0.13)';
  ctx.lineWidth = 2;
  const offset = ((-state.scrollX * 0.9) % 48 + 48) % 48;
  for (let x = offset - 48; x < W; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, L.GROUND_Y + 12);
    ctx.lineTo(x - 12, H);
    ctx.stroke();
  }
}

/** 绘制障碍。 */
function drawObstacle(obstacle) {
  const sx = obstacle.x - state.scrollX;
  if (sx > W + 40 || sx + obstacle.w < -40) return;
  if (obstacle.type === 'pit') return; // 坑由地面绘制

  if (obstacle.type === 'spike') {
    ctx.fillStyle = '#e2566c';
    ctx.beginPath();
    ctx.moveTo(sx, L.GROUND_Y);
    ctx.lineTo(sx + obstacle.w / 2, L.GROUND_Y - obstacle.h);
    ctx.lineTo(sx + obstacle.w, L.GROUND_Y);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath();
    ctx.moveTo(sx + obstacle.w / 2 - 3, L.GROUND_Y - obstacle.h + 4);
    ctx.lineTo(sx + obstacle.w / 2, L.GROUND_Y - obstacle.h);
    ctx.lineTo(sx + obstacle.w / 2 + 3, L.GROUND_Y - obstacle.h + 4);
    ctx.closePath();
    ctx.fill();
  } else if (obstacle.type === 'bar') {
    ctx.fillStyle = '#58627d';
    ctx.fillRect(sx, L.GROUND_Y - 8, 6, 8);
    ctx.fillRect(sx + obstacle.w - 6, L.GROUND_Y - 8, 6, 8);
    ctx.fillStyle = '#ff8f6b';
    ctx.fillRect(sx, obstacle.y, obstacle.w, obstacle.h);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(sx + 2, obstacle.y + 2, obstacle.w - 4, 3);
  }
}

/** 绘制金币与道具。 */
function drawPickups() {
  for (const chunk of state.chunks) {
    for (const coin of chunk.coins) {
      if (coin.taken) continue;
      const sx = coin.x - state.scrollX;
      if (sx < -20 || sx > W + 20) continue;
      const bob = Math.sin((coin.x + state.scrollX) / 60) * 3;
      ctx.fillStyle = '#ffd166';
      ctx.beginPath();
      ctx.arc(sx, coin.y + bob, coin.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#c98d24';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#fff3c4';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('¥', sx, coin.y + bob + 1);
    }
    for (const item of chunk.powerups) {
      if (item.taken) continue;
      const sx = item.x - state.scrollX;
      if (sx < -30 || sx > W + 30) continue;
      const glyph = item.kind === 'magnet' ? '🧲' : item.kind === 'shield' ? '🛡' : '⚡';
      const ring = item.kind === 'magnet' ? '#7ce0a8' : item.kind === 'shield' ? '#4fd1ff' : '#ffd166';
      ctx.fillStyle = 'rgba(12, 20, 44, 0.75)';
      ctx.beginPath();
      ctx.arc(sx, item.y, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = ring;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = '18px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(glyph, sx, item.y + 1);
    }
  }
}

/** 绘制角色。 */
function drawPlayer() {
  const player = state.player;
  if (!player) return;
  const character = L.characterById(player.character);
  const y = player.sliding ? L.GROUND_Y - L.SLIDE_HEIGHT : player.y;
  const dashing = player.time < (player.dashUntil || 0);

  if (dashing) {
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.75)';
    ctx.lineWidth = 3;
    for (let i = 1; i <= 3; i += 1) {
      ctx.beginPath();
      ctx.moveTo(L.PLAYER_X - 18 - i * 13, y + 20);
      ctx.lineTo(L.PLAYER_X - 30 - i * 13, y + 26);
      ctx.stroke();
    }
  }
  if (player.shield > 0) {
    ctx.strokeStyle = 'rgba(79, 209, 255, 0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(L.PLAYER_X, y + 22, 26, 30, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.font = `${player.sliding ? 24 : 40}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(character.glyph, L.PLAYER_X, y + (player.sliding ? L.SLIDE_HEIGHT : L.STAND_HEIGHT));
}

/** 绘制浮动提示。 */
function drawFloaters() {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 16px sans-serif';
  for (const floater of state.floaters) {
    ctx.globalAlpha = Math.max(0, floater.life);
    ctx.fillStyle = floater.color;
    ctx.fillText(floater.text, floater.x, floater.y);
  }
  ctx.globalAlpha = 1;
}

/** 绘制一帧。 */
function render() {
  drawBackground();
  drawGround();
  for (const chunk of state.chunks) {
    for (const obstacle of chunk.obstacles) drawObstacle(obstacle);
  }
  drawPickups();
  if (state.phase !== 'menu') drawPlayer();
  drawFloaters();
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
window.addEventListener('keydown', (event) => {
  if (event.code === 'Space' || event.code === 'ArrowUp') {
    event.preventDefault();
    if (state.phase === 'running') state.jumpQueued = true;
    else if (state.phase === 'menu') startGame();
    return;
  }
  if (event.code === 'ArrowDown') {
    event.preventDefault();
    if (state.phase === 'running') state.slideQueued = true;
    return;
  }
  if (event.key === 'r' || event.key === 'R') { startGame(); return; }
  if (event.key === 'm' || event.key === 'M') state.muted = !state.muted;
});

canvas.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  if (state.phase !== 'running') return;
  if (event.button === 2) state.slideQueued = true;
  else state.jumpQueued = true;
});
canvas.addEventListener('contextmenu', (event) => event.preventDefault());

el.start.addEventListener('click', startGame);
el.retry.addEventListener('click', startGame);
el.home.addEventListener('click', () => {
  state.phase = 'menu';
  el.overPanel.classList.add('is-hidden');
  el.startPanel.classList.remove('is-hidden');
  renderCharacters();
});

// 标准窗口栏：关闭当前游戏窗口，不退出桌宠主程序。
document.querySelectorAll('.ui-winbar-ctl button').forEach((button) => {
  button.addEventListener('click', () => {
    if (button.classList.contains('ui-win-close')) { window.close(); return; }
    const action = button.classList.contains('ui-win-min') ? 'windowMin' : 'windowMax';
    try {
      window.buddyAPI?.companionAction?.(action, { target: 'dash-runner' });
    } catch { /* 窗口能力不可用时静默 */ }
  });
});

renderCharacters();
syncHud();
requestAnimationFrame(frame);
