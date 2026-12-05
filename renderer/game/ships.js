/**
 * 雷霆战机 · 机型形态 / 机甲形态 / 科技准星
 *
 * 纯 Canvas 程序化绘制，零外部素材、零网络。每个机型都有独立轮廓与细节，
 * 十二架战机保留现实同绰号战机的轮廓特征（详见 main/game-progress.js 的 PLANES 注释）。
 * 七台机甲均为原创正面微俯视人形：共享金属装甲 / 关节 / 头目 / 胸腰 / 四肢骨架，
 * 再以独立剪影、武器、背包和推进器区分；设计语言借鉴分层机械装甲与能量炉，
 * 不包含任何外部素材或版权角色。战神按 Lv.1–3 逐步融合其余六台机甲的标志结构。
 *
 * 约定：调用方先 ctx.translate(x, y)，本模块内部再按 scale 缩放；
 * 所有形态都以「机头朝 -Y、包围盒约 ±26 × ±26」绘制。
 */

const TAU = Math.PI * 2;

/** 各机型的绘制元信息（颜色与主进程 catalog 保持一致，作为兜底）。 */
export const SHIP_STYLES = Object.freeze({
  'r-falcon': Object.freeze({ color: '#6cc6ff', accent: '#eaf6ff', engines: 1, shape: 'falcon', label: '猎鹰' }),
  'r-sparrow': Object.freeze({ color: '#8fe3a0', accent: '#d5ffe0', engines: 2, shape: 'sparrow', label: '麻雀' }),
  'sr-lightning': Object.freeze({ color: '#ffd166', accent: '#fff3c4', engines: 2, shape: 'lightning', label: '闪电' }),
  'sr-blizzard': Object.freeze({ color: '#a9d8ff', accent: '#ffffff', engines: 4, shape: 'blizzard', label: '暴雪' }),
  'ssr-phoenix': Object.freeze({ color: '#ff8f6b', accent: '#ffd166', engines: 2, shape: 'phoenix', label: '凤凰' }),
  'ssr-void': Object.freeze({ color: '#b79cff', accent: '#e2d4ff', engines: 0, shape: 'void', label: '虚空' }),
  'ur-dragon': Object.freeze({ color: '#ffe38a', accent: '#ff9f43', engines: 2, shape: 'dragon', label: '苍龙' }),
  'ur-nova': Object.freeze({ color: '#ff7bc8', accent: '#ffffff', engines: 0, shape: 'nova', label: '新星' }),
  'r-albatross': Object.freeze({ color: '#9fd8ff', accent: '#f2fbff', engines: 2, shape: 'albatross', label: '信天翁' }),
  'sr-peregrine': Object.freeze({ color: '#ffb86b', accent: '#fff0d4', engines: 1, shape: 'peregrine', label: '游隼' }),
  'ssr-aurora': Object.freeze({ color: '#a8f0ff', accent: '#ffffff', engines: 2, shape: 'aurora', label: '曙光' }),
  'ur-blackbird': Object.freeze({ color: '#8f9bff', accent: '#d8ddff', engines: 2, shape: 'blackbird', label: '黑鸟' }),
  'mech-aegis': Object.freeze({ color: '#5ce1ff', accent: '#d5f6ff', engines: 2, shape: 'aegis', label: '神盾机甲' }),
  'mech-raven': Object.freeze({ color: '#c77dff', accent: '#ff8fd0', engines: 2, shape: 'raven', label: '渡鸦机甲' }),
  'mech-titan': Object.freeze({ color: '#ffd166', accent: '#ff7b4d', engines: 4, shape: 'titan', label: '泰坦机甲' }),
  'mech-skyvault': Object.freeze({ color: '#7ce0ff', accent: '#e8ffff', engines: 4, shape: 'skyvault', label: '天穹机甲' }),
  'mech-nightblade': Object.freeze({ color: '#9a7bff', accent: '#ff9ae0', engines: 2, shape: 'nightblade', label: '夜刃机甲' }),
  'mech-thunderhell': Object.freeze({ color: '#ffe066', accent: '#7ce0ff', engines: 4, shape: 'thunderhell', label: '雷狱机甲' }),
  'mech-wargod': Object.freeze({ color: '#ff7b9c', accent: '#ffe38a', engines: 6, shape: 'wargod', label: '战神机甲' })
});

/** 未知机型回落到猎鹰，避免坏存档让画面崩掉。 */
const FALLBACK = SHIP_STYLES['r-falcon'];

/**
 * 多边形填充（可选描边）。
 * @param {CanvasRenderingContext2D} c 画布
 * @param {Array<Array<number>>} pts 顶点
 * @param {string} fill 填充
 * @param {string} [stroke] 描边
 * @param {number} [lw] 线宽
 */
function poly(c, pts, fill, stroke, lw = 1) {
  c.beginPath();
  c.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) c.lineTo(pts[i][0], pts[i][1]);
  c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = lw; c.stroke(); }
}

/** 线性渐变机身色（左高光 → 主色 → 右暗部）。 */
function bodyGradient(c, s, half) {
  const g = c.createLinearGradient(-half, 0, half, 0);
  g.addColorStop(0, s.accent);
  g.addColorStop(0.32, s.color);
  g.addColorStop(1, shade(s.color, -0.42));
  return g;
}

/** 颜色明暗调整（#rrggbb → 加/减亮度，返回 rgb 字符串）。 */
function shade(hex, amount) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp(((n >> 16) & 255) + amount * 255);
  const g = clamp(((n >> 8) & 255) + amount * 255);
  const b = clamp((n & 255) + amount * 255);
  return `rgb(${r},${g},${b})`;
}

/** 座舱盖：亮青色椭圆 + 一道白色高光。 */
function canopy(c, x, y, w, h, s) {
  c.save();
  c.fillStyle = s.locked ? '#16223a' : 'rgba(120,225,255,.92)';
  c.shadowColor = '#4de2ff';
  c.shadowBlur = s.locked ? 0 : 7;
  c.beginPath(); c.ellipse(x, y, w, h, 0, 0, TAU); c.fill();
  c.shadowBlur = 0;
  if (!s.locked) {
    c.fillStyle = 'rgba(255,255,255,.75)';
    c.beginPath(); c.ellipse(x - w * 0.28, y - h * 0.32, w * 0.32, h * 0.28, -0.4, 0, TAU); c.fill();
  }
  c.restore();
}

/** 翼尖航行灯：随时间明暗呼吸。 */
function navLight(c, x, y, s, t, color) {
  if (s.locked) return;
  c.save();
  c.globalAlpha = 0.55 + 0.45 * Math.sin(t / 220 + x);
  c.fillStyle = color || '#ffffff';
  c.shadowColor = color || '#ffffff';
  c.shadowBlur = 8;
  c.beginPath(); c.arc(x, y, 1.7, 0, TAU); c.fill();
  c.restore();
}

/** 发动机尾焰：三层渐变火舌 + 抖动脉冲。 */
function flame(c, x, y, len, s, t, seed, color) {
  if (s.locked) return;
  const base = color || '#ff9f43';
  c.save();
  c.shadowColor = base;
  c.shadowBlur = 12;
  for (let i = 0; i < 3; i += 1) {
    const l = len * (1 - i * 0.26) * (0.82 + 0.18 * Math.sin(t / 42 + seed + i));
    c.globalAlpha = 0.9 - i * 0.26;
    c.fillStyle = i === 0 ? '#fff6d5' : (i === 1 ? base : shade(base, -0.2));
    c.beginPath();
    c.moveTo(x - 2.6 + i * 0.7, y);
    c.lineTo(x, y + l + i * 2);
    c.lineTo(x + 2.6 - i * 0.7, y);
    c.closePath(); c.fill();
  }
  c.restore();
}

/* ───────────────── 8 架战机：各有各的轮廓 ───────────────── */

/** 猎鹰 · F-16 战隼：修长机鼻、后掠梯形中单翼、单垂尾、机腹进气。 */
function drawFalcon(c, s, t) {
  // 主翼（后掠梯形）
  poly(c, [[-3, -2], [-23, 12], [-23, 16], [-3, 8], [3, 8], [23, 16], [23, 12], [3, -2]], bodyGradient(c, s, 23), s.accent, 0.7);
  // 平尾
  poly(c, [[-3, 13], [-12, 20], [-12, 22], [-3, 18]], shade(s.color, -0.12));
  poly(c, [[3, 13], [12, 20], [12, 22], [3, 18]], shade(s.color, -0.12));
  // 细长机身
  poly(c, [[0, -26], [4.5, -10], [4, 17], [-4, 17], [-4.5, -10]], bodyGradient(c, s, 5), s.accent, 0.8);
  // 单垂尾
  poly(c, [[0, -2], [0, 17], [-3.5, 14]], shade(s.color, -0.3));
  // 机腹进气口
  poly(c, [[-3, 4], [-6, 9], [-6, 12], [-3, 10], [3, 10], [6, 12], [6, 9], [3, 4]], shade(s.color, -0.55));
  canopy(c, 0, -15, 3.2, 6.5, s);
  navLight(c, -22, 13, s, t, '#ff8f6b');
  navLight(c, 22, 13, s, t, '#6fe39a');
  flame(c, 0, 17, 15, s, t, 0);
}

/** 麻雀 · 喷火式椭圆翼：圆润短机身、大椭圆翼、双小垂尾。 */
function drawSparrow(c, s, t) {
  // 椭圆主翼
  c.save();
  c.fillStyle = bodyGradient(c, s, 24);
  c.strokeStyle = s.accent; c.lineWidth = 0.8;
  c.beginPath(); c.ellipse(0, 3, 24, 10, 0, 0, TAU); c.fill(); c.stroke();
  c.restore();
  // 翼面分割线（椭圆翼的肋条）
  if (!s.locked) {
    c.strokeStyle = 'rgba(255,255,255,.35)'; c.lineWidth = 0.7;
    for (const x of [-16, -9, 9, 16]) {
      c.beginPath(); c.moveTo(x, -3); c.lineTo(x * 1.05, 9); c.stroke();
    }
  }
  // 短粗机身
  poly(c, [[0, -20], [6, -6], [5, 17], [-5, 17], [-6, -6]], bodyGradient(c, s, 6), s.accent, 0.8);
  // 双小垂尾
  poly(c, [[-6, 10], [-9, 19], [-6, 18], [-4, 12]], shade(s.color, -0.25));
  poly(c, [[6, 10], [9, 19], [6, 18], [4, 12]], shade(s.color, -0.25));
  canopy(c, 0, -11, 3.6, 5.5, s);
  navLight(c, -22, 1, s, t, '#ff8f6b');
  navLight(c, 22, 1, s, t, '#6fe39a');
  flame(c, -3, 17, 11, s, t, 0);
  flame(c, 3, 17, 11, s, t, 1.4);
}

/** 闪电 · P-38「双身恶魔」：双尾撑 + 中央短舱 + 共用矩形平尾 + 电弧。 */
function drawLightning(c, s, t) {
  // 中央梯形翼连接两侧尾撑
  poly(c, [[-19, -3], [-19, 5], [19, 5], [19, -3]], bodyGradient(c, s, 19), s.accent, 0.7);
  // 左右尾撑（细长）
  for (const sign of [-1, 1]) {
    poly(c, [[sign * 14, -12], [sign * 18, -12], [sign * 18, 20], [sign * 14, 20]], bodyGradient(c, s, 18), s.accent, 0.7);
    // 发动机整流罩
    poly(c, [[sign * 14, -14], [sign * 18, -14], [sign * 18, -8], [sign * 14, -8]], shade(s.color, -0.3));
    // 椭圆垂尾
    c.save();
    c.fillStyle = shade(s.color, -0.12);
    c.beginPath(); c.ellipse(sign * 16, 14, 3.2, 8, 0, 0, TAU); c.fill();
    c.restore();
  }
  // 共用矩形平尾
  poly(c, [[-19, 18], [19, 18], [19, 21], [-19, 21]], shade(s.color, -0.3));
  // 中央驾驶短舱
  poly(c, [[0, -24], [5, -8], [4.5, 12], [-4.5, 12], [-5, -8]], bodyGradient(c, s, 5), s.accent, 0.8);
  canopy(c, 0, -14, 3, 5, s);
  // 两撑之间的电磁电弧
  if (!s.locked) {
    c.save();
    c.strokeStyle = '#fff3c4'; c.lineWidth = 1.2;
    c.shadowColor = '#ffe38a'; c.shadowBlur = 10;
    c.globalAlpha = 0.6 + 0.4 * Math.abs(Math.sin(t / 90));
    c.beginPath();
    c.moveTo(-13, -2);
    for (let i = 1; i <= 6; i += 1) c.lineTo(-13 + i * 4.3, -2 + (i % 2 ? -3 : 3));
    c.stroke();
    c.restore();
  }
  navLight(c, -16, -13, s, t, '#ffffff');
  navLight(c, 16, -13, s, t, '#ffffff');
  flame(c, -16, 20, 12, s, t, 0);
  flame(c, 16, 20, 12, s, t, 1.1);
}

/** 暴雪 · 重型轰炸机：宽大平直翼、四具发动机吊舱、双垂尾、冰晶纹。 */
function drawBlizzard(c, s, t) {
  // 宽大平直主翼
  poly(c, [[-26, -4], [26, -4], [26, 7], [-26, 7]], bodyGradient(c, s, 26), s.accent, 0.8);
  // 四具发动机吊舱
  for (const x of [-20, -9, 9, 20]) {
    poly(c, [[x - 2.6, -6], [x + 2.6, -6], [x + 2.6, 8], [x - 2.6, 8]], shade(s.color, -0.28));
    if (!s.locked) {
      c.fillStyle = '#dff3ff';
      c.beginPath(); c.ellipse(x, -6, 2.4, 1.4, 0, 0, TAU); c.fill();
    }
  }
  // 厚机身
  poly(c, [[0, -24], [7, -10], [7, 18], [-7, 18], [-7, -10]], bodyGradient(c, s, 7), s.accent, 0.8);
  // 双垂尾
  poly(c, [[-6, 10], [-8, 21], [-4, 21], [-4, 12]], shade(s.color, -0.22));
  poly(c, [[6, 10], [8, 21], [4, 21], [4, 12]], shade(s.color, -0.22));
  // 冰晶纹
  if (!s.locked) {
    c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = 0.8;
    for (const y of [-2, 3, 10]) {
      c.beginPath(); c.moveTo(-4, y); c.lineTo(4, y); c.moveTo(0, y - 2); c.lineTo(0, y + 2); c.stroke();
    }
  }
  canopy(c, 0, -15, 4.2, 6, s);
  navLight(c, -25, 1, s, t, '#ffffff');
  navLight(c, 25, 1, s, t, '#ffffff');
  for (let i = 0; i < 4; i += 1) flame(c, [-20, -9, 9, 20][i], 8, 10, s, t, i);
}

/** 凤凰 · F-14 变后掠翼：机翼随节奏开合、双垂尾、火焰翼尖、凤冠。 */
function drawPhoenix(c, s, t) {
  // 可变后掠：后掠角在约 20°~68° 之间摆动，形态一眼区别于固定翼。
  const sweep = 0.34 + 0.26 * (0.5 + 0.5 * Math.sin(t / 620));
  for (const sign of [-1, 1]) {
    const tipX = sign * (12 + 14 * (1 - sweep));
    const tipY = 6 + 16 * sweep;
    poly(c, [
      [sign * 4, -6], [tipX, tipY], [tipX, tipY + 4], [sign * 4, 6]
    ], bodyGradient(c, s, 24), s.accent, 0.8);
    // 翼尖火焰
    if (!s.locked) {
      c.save();
      c.shadowColor = '#ff7b4d'; c.shadowBlur = 12;
      c.fillStyle = 'rgba(255,159,67,.85)';
      c.beginPath();
      c.moveTo(tipX - sign * 3, tipY);
      c.lineTo(tipX + sign * 5, tipY + 8 + Math.sin(t / 90) * 3);
      c.lineTo(tipX + sign * 1, tipY + 3);
      c.closePath(); c.fill();
      c.restore();
    }
    navLight(c, tipX, tipY + 2, s, t, '#ffd166');
  }
  // 宽机身 + 双发短舱
  poly(c, [[0, -25], [7, -8], [7, 17], [-7, 17], [-7, -8]], bodyGradient(c, s, 7), s.accent, 0.8);
  poly(c, [[-8, 2], [-4, 2], [-4, 18], [-8, 18]], shade(s.color, -0.3));
  poly(c, [[8, 2], [4, 2], [4, 18], [8, 18]], shade(s.color, -0.3));
  // 外倾双垂尾
  poly(c, [[-5, 8], [-11, 20], [-8, 21], [-3, 11]], shade(s.color, -0.2));
  poly(c, [[5, 8], [11, 20], [8, 21], [3, 11]], shade(s.color, -0.2));
  // 机头凤冠三尖
  poly(c, [[0, -30], [-3, -23], [0, -24], [3, -23]], '#ffe6a0');
  canopy(c, 0, -14, 3.6, 6, s);
  flame(c, -6, 18, 15, s, t, 0, '#ff7b4d');
  flame(c, 6, 18, 15, s, t, 1.2, '#ff7b4d');
}

/** 虚空 · B-2 飞翼 + F-117 锯齿：无垂尾、W 形锯齿后缘、中央湮灭核心。 */
function drawVoid(c, s, t) {
  // 飞翼主体：机头尖、后缘是 B-2 式 W 形锯齿（也带 F-117 的直线棱角）
  poly(c, [
    [0, -25], [10, -6], [26, 12], [18, 10], [12, 17], [0, 10],
    [-12, 17], [-18, 10], [-26, 12], [-10, -6]
  ], bodyGradient(c, s, 26), s.accent, 0.9);
  // 棱面分割线（F-117 的多面体感）
  if (!s.locked) {
    c.strokeStyle = 'rgba(226,212,255,.5)'; c.lineWidth = 0.8;
    c.beginPath();
    c.moveTo(0, -25); c.lineTo(0, 10);
    c.moveTo(-10, -6); c.lineTo(-18, 10);
    c.moveTo(10, -6); c.lineTo(18, 10);
    c.stroke();
  }
  // 中央菱形驾驶舱
  poly(c, [[0, -14], [4.5, -4], [0, 6], [-4.5, -4]], s.locked ? '#16223a' : '#1a1030', s.accent, 0.8);
  // 湮灭核心：紫色旋转能量环
  if (!s.locked) {
    c.save();
    c.translate(0, -4);
    c.rotate(t / 700);
    c.strokeStyle = '#e2d4ff'; c.lineWidth = 1.6;
    c.shadowColor = '#b79cff'; c.shadowBlur = 16;
    c.beginPath(); c.ellipse(0, 0, 7, 3, 0, 0, TAU); c.stroke();
    c.fillStyle = '#ffffff';
    c.beginPath(); c.arc(0, 0, 2.2, 0, TAU); c.fill();
    c.restore();
  }
  navLight(c, -24, 11, s, t, '#c77dff');
  navLight(c, 24, 11, s, t, '#c77dff');
  // 无机尾焰：从锯齿后缘渗出能量粒子
  if (!s.locked) {
    c.save();
    c.fillStyle = '#b79cff'; c.shadowColor = '#b79cff'; c.shadowBlur = 10;
    for (let i = 0; i < 5; i += 1) {
      const px = (i - 2) * 6;
      const py = 14 + ((t / 26 + i * 7) % 14);
      c.globalAlpha = 1 - (py - 14) / 16;
      c.beginPath(); c.arc(px, py, 1.6, 0, TAU); c.fill();
    }
    c.restore();
  }
}

/** 苍龙 · 歼-20：上反鸭翼 + 大后掠菱形主翼 + 双外倾垂尾 + 龙鳞龙须。 */
function drawDragon(c, s, t) {
  // 鸭翼（进气道前部小翼）
  poly(c, [[-5, -12], [-17, -7], [-15, -3], [-5, -6]], shade(s.color, -0.18), s.accent, 0.6);
  poly(c, [[5, -12], [17, -7], [15, -3], [5, -6]], shade(s.color, -0.18), s.accent, 0.6);
  // 大后掠菱形主翼
  poly(c, [[-4, -4], [-25, 15], [-17, 21], [-4, 9], [4, 9], [17, 21], [25, 15], [4, -4]], bodyGradient(c, s, 25), s.accent, 0.8);
  // 菱形机身
  poly(c, [[0, -27], [5.5, -10], [5, 17], [-5, 17], [-5.5, -10]], bodyGradient(c, s, 6), s.accent, 0.8);
  // 外倾双垂尾
  poly(c, [[-4, 8], [-11, 21], [-8, 22], [-2, 11]], shade(s.color, -0.25));
  poly(c, [[4, 8], [11, 21], [8, 22], [2, 11]], shade(s.color, -0.25));
  // 龙鳞纹与龙须
  if (!s.locked) {
    c.strokeStyle = 'rgba(255,159,67,.75)'; c.lineWidth = 0.9;
    for (const y of [-5, 0, 5, 10]) {
      c.beginPath(); c.arc(0, y, 3.6, 0.15 * Math.PI, 0.85 * Math.PI); c.stroke();
    }
    c.strokeStyle = '#ffd166'; c.lineWidth = 1.1;
    c.beginPath();
    c.moveTo(-3, -22); c.quadraticCurveTo(-11, -27, -13, -20);
    c.moveTo(3, -22); c.quadraticCurveTo(11, -27, 13, -20);
    c.stroke();
    // 龙目
    c.fillStyle = '#ff5d3b';
    c.beginPath(); c.arc(-2.2, -19, 1.1, 0, TAU); c.fill();
    c.beginPath(); c.arc(2.2, -19, 1.1, 0, TAU); c.fill();
  }
  canopy(c, 0, -14, 3, 5.5, s);
  navLight(c, -24, 15, s, t, '#ffd166');
  navLight(c, 24, 15, s, t, '#ffd166');
  flame(c, -4, 17, 16, s, t, 0, '#ff9f43');
  flame(c, 4, 17, 16, s, t, 1.3, '#ff9f43');
}

/** 新星 · 超新星：菱形隐身核 + 旋转星环 + 放射光刺 + 亮核。 */
function drawNova(c, s, t) {
  // 旋转星环（两段弧，反向转）
  if (!s.locked) {
    c.save();
    c.shadowColor = '#ff7bc8'; c.shadowBlur = 16;
    c.strokeStyle = '#ffffff'; c.lineWidth = 1.6;
    c.rotate(t / 900);
    c.beginPath(); c.ellipse(0, 0, 24, 9, 0, 0, Math.PI); c.stroke();
    c.beginPath(); c.ellipse(0, 0, 24, 9, 0, Math.PI, TAU); c.stroke();
    c.strokeStyle = '#ff7bc8'; c.lineWidth = 1;
    c.rotate(-t / 450);
    c.beginPath(); c.ellipse(0, 0, 15, 22, 0, 0, TAU); c.stroke();
    c.restore();
  }
  // 放射光刺
  if (!s.locked) {
    c.save();
    c.strokeStyle = '#ffe6f5'; c.lineWidth = 1.2;
    c.shadowColor = '#ff7bc8'; c.shadowBlur = 10;
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * TAU + t / 2600;
      const r0 = 9, r1 = 17 + Math.sin(t / 200 + i) * 2;
      c.beginPath();
      c.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      c.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      c.stroke();
    }
    c.restore();
  }
  // 菱形隐身核
  poly(c, [[0, -25], [8, -4], [0, 20], [-8, -4]], bodyGradient(c, s, 8), s.accent, 0.9);
  // 核心亮斑
  if (!s.locked) {
    c.save();
    c.shadowColor = '#ffffff'; c.shadowBlur = 20;
    c.fillStyle = '#ffffff';
    c.beginPath(); c.arc(0, -3, 3.4 + Math.sin(t / 180) * 0.7, 0, TAU); c.fill();
    c.restore();
  }
  poly(c, [[0, -14], [3.2, -4], [0, 3], [-3.2, -4]], s.locked ? '#16223a' : '#3a1030', s.accent, 0.7);
  navLight(c, -8, -4, s, t, '#ffffff');
  navLight(c, 8, -4, s, t, '#ffffff');
  // 星芒尾迹
  if (!s.locked) {
    c.save();
    c.fillStyle = '#ff7bc8'; c.shadowColor = '#ff7bc8'; c.shadowBlur = 12;
    for (let i = 0; i < 4; i += 1) {
      const py = 21 + ((t / 24 + i * 8) % 16);
      c.globalAlpha = 1 - (py - 21) / 18;
      c.beginPath(); c.arc((i - 1.5) * 3, py, 1.5, 0, TAU); c.fill();
    }
    c.restore();
  }
}

/* ───────────────── 7 台原创人形机甲：正面微俯视，统一机械骨架 ───────────────── */

/** 带金属明暗的装甲填充，亮边永远位于左上方。 */
function armor(c, s, x0, x1) {
  const g = c.createLinearGradient(x0, -26, x1, 26);
  g.addColorStop(0, s.locked ? '#263349' : shade(s.color, 0.34));
  g.addColorStop(0.38, s.locked ? '#182338' : s.color);
  g.addColorStop(1, s.locked ? '#0b1424' : shade(s.color, -0.48));
  return g;
}

/** 深色机械关节圆，作为四肢与躯干的分界。 */
function joint(c, x, y, r, edge) {
  c.fillStyle = '#080e19'; c.strokeStyle = edge || '#51617a'; c.lineWidth = 0.7;
  c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); c.stroke();
}

/** 一片带倒角、分色与机械刻线的装甲。 */
function plate(c, s, pts, edge, inset = 0.62) {
  poly(c, pts, armor(c, s, -26, 26), edge || s.accent, 0.85);
  const cx = pts.reduce((sum, p) => sum + p[0], 0) / pts.length;
  const cy = pts.reduce((sum, p) => sum + p[1], 0) / pts.length;
  poly(c, pts.map(([x, y]) => [cx + (x - cx) * inset, cy + (y - cy) * inset]),
    shade(s.color, -0.3), null);
  c.strokeStyle = s.locked ? '#35435a' : 'rgba(235,248,255,.42)'; c.lineWidth = 0.55;
  c.beginPath(); c.moveTo(cx, cy - 2); c.lineTo(cx, cy + 2); c.stroke();
}

/** 头、目镜与 V/角冠：每台机体共享清晰可辨的头部比例。 */
function mechHead(c, s, y, horn, eyeColor) {
  plate(c, s, [[0, y - 6], [4.6, y - 3], [4.1, y + 3.3], [0, y + 5], [-4.1, y + 3.3], [-4.6, y - 3]], s.accent, 0.7);
  c.fillStyle = s.locked ? '#344158' : eyeColor;
  c.fillRect(-3.2, y - 0.8, 6.4, 1.5);
  if (horn === 'crown') {
    for (const sign of [-1, 1]) poly(c, [[sign * 3, y - 3], [sign * 8, y - 10], [sign * 6.5, y - 1]], armor(c, s, -10, 10), s.accent, 0.7);
    poly(c, [[0, y - 4], [0, y - 10], [2, y - 5]], s.accent);
  } else if (horn === 'twin') {
    for (const sign of [-1, 1]) poly(c, [[sign * 3, y - 3], [sign * 6, y - 8], [sign * 5, y]], shade(s.color, -0.2), s.accent, 0.8);
  } else if (horn === 'raptor') {
    poly(c, [[-4, y - 2], [0, y - 9], [4, y - 2]], shade(s.color, -0.3), s.accent, 0.8);
  }
}

/** 胸甲与能量炉；所有机甲都有明确的胸/腰分界。 */
function mechTorso(c, s, width, coreColor, heavy = false) {
  plate(c, s, [[0, -13], [width, -9], [width * 0.86, 7], [0, 13], [-width * 0.86, 7], [-width, -9]], s.accent, 0.66);
  poly(c, [[-width * 0.8, -7], [-width * 0.3, -9], [0, -5], [width * 0.3, -9], [width * 0.8, -7], [width * 0.55, 2], [0, 6], [-width * 0.55, 2]], shade(s.color, heavy ? 0.08 : -0.12), s.accent, 0.6);
  poly(c, [[0, -4], [3, 0], [0, 5], [-3, 0]], s.locked ? '#1c2b42' : coreColor, s.accent, 0.8);
  c.fillStyle = shade(s.color, -0.5); c.fillRect(-width * 0.55, 8, width * 1.1, 3);
  for (const sign of [-1, 1]) joint(c, sign * width * 0.68, 10, 2.1, s.accent);
}

/** 独立大腿、膝盖、小腿和脚，保证小尺寸也是人形。 */
function mechLegs(c, s, spread, heavy, t) {
  for (const sign of [-1, 1]) {
    const x = sign * spread;
    plate(c, s, [[x - 2.8, 10], [x + 2.8, 10], [x + sign * 1.4, 19], [x - sign * 1.4, 19]], s.accent, 0.62);
    joint(c, x, 19, 2.3, s.accent);
    plate(c, s, [[x - 3.1, 20], [x + 3.1, 20], [x + sign * 1.5, 27], [x - sign * 1.7, 27]], s.accent, 0.56);
    poly(c, [[x - 4, 26], [x + 4, 26], [x + sign * 2, 30], [x - sign * 4, 30]], shade(s.color, -0.42), s.accent, 0.75);
    if (!s.locked && heavy) flame(c, x, 30, 5, s, t, sign, s.accent);
  }
}

/** 上臂、肘关节与前臂；返回前臂外端坐标供武器挂载。 */
function mechArms(c, s, shoulderX, heavy = false) {
  for (const sign of [-1, 1]) {
    const x = shoulderX;
    joint(c, sign * x, -6, 2.6, s.accent);
    plate(c, s, [[sign * (x - 2), -4], [sign * (x + 2), -4], [sign * (x + 2.7), 6], [sign * (x - 2.7), 6]], s.accent, 0.58);
    joint(c, sign * x, 6.5, 2.1, s.accent);
    plate(c, s, [[sign * (x - (heavy ? 3.4 : 2.6)), 8], [sign * (x + (heavy ? 3.4 : 2.6)), 8], [sign * (x + 2), 15], [sign * (x - 2), 15]], s.accent, 0.58);
  }
}

/** 单次低频能量呼吸，限制发光次数，避免战斗时高频闪烁。 */
function mechGlow(c, s, x, y, radius, color, t) {
  if (s.locked) return;
  c.save(); c.globalAlpha = 0.72 + 0.16 * Math.sin(t / 650);
  c.fillStyle = color; c.shadowColor = color; c.shadowBlur = 7;
  c.beginPath(); c.arc(x, y, radius, 0, TAU); c.fill(); c.restore();
}

/** 神盾：蓝白重装，宽肩方胸，双臂巨型塔盾与中央蓝核。 */
function drawAegis(c, s, t) {
  for (const sign of [-1, 1]) {
    poly(c, [[sign * 10, -13], [sign * 19, -12], [sign * 22, 10], [sign * 11, 12]], shade(s.color, -0.28), s.accent, 0.8);
  }
  plate(c, s, [[-13, -11], [-6, -13], [-5, -4], [-12, 0], [-16, -4]], s.accent, 0.7);
  plate(c, s, [[13, -11], [6, -13], [5, -4], [12, 0], [16, -4]], s.accent, 0.7);
  mechTorso(c, s, 9.5, '#a9f4ff', true);
  mechHead(c, s, -21, 'twin', '#d5f6ff');
  mechArms(c, s, 13.5, true);
  mechLegs(c, s, 6.2, true, t);
  for (const sign of [-1, 1]) {
    plate(c, s, [[sign * 11, -2], [sign * 24, -4], [sign * 25, 14], [sign * 19, 19], [sign * 12, 12]], s.accent, 0.72);
    poly(c, [[sign * 15, 0], [sign * 21, -1], [sign * 21, 12], [sign * 16, 14]], s.locked ? '#1c2b42' : '#277da5', s.accent, 0.6);
    mechGlow(c, s, sign * 18, 6, 1.5, '#8ff0ff', t);
  }
  mechGlow(c, s, 0, -1, 2.4, '#d5f6ff', t);
}

/** 渡鸦：紫黑刺客，窄身轻薄双腿、角冠、单臂长刃与低频残影。 */
function drawRaven(c, s, t) {
  if (!s.locked) {
    c.save(); c.globalAlpha = 0.12; c.translate(-3, 2);
    poly(c, [[0, -28], [6, -18], [13, -9], [16, 14], [5, 28], [-5, 28], [-13, 5], [-8, -15]], s.color); c.restore();
  }
  plate(c, s, [[-8, -12], [-4, -15], [-5, 7], [-9, 5]], s.accent, 0.65);
  plate(c, s, [[8, -12], [4, -15], [5, 7], [9, 5]], s.accent, 0.65);
  mechTorso(c, s, 7, '#ff8fd0');
  mechHead(c, s, -21, 'crown', '#ff4d6d');
  mechArms(c, s, 10.5);
  mechLegs(c, s, 4.8, false, t);
  plate(c, s, [[12, -12], [19, -15], [18, 2], [12, 0]], s.accent, 0.62);
  poly(c, [[16, 0], [19, -1], [25, 19], [22, 21]], s.locked ? '#28364c' : '#d9c8ff', s.accent, 0.75);
  poly(c, [[-11, -8], [-18, -15], [-14, -3]], shade(s.color, -0.25), s.accent, 0.65);
  mechGlow(c, s, 0, -1, 1.7, '#ff8fd0', t);
}

/** 泰坦：橙金力量型，超宽肩炮、厚重胸甲与粗腿四推进器。 */
function drawTitan(c, s, t) {
  for (const sign of [-1, 1]) {
    plate(c, s, [[sign * 8, -15], [sign * 23, -16], [sign * 24, -2], [sign * 10, 0]], s.accent, 0.66);
    plate(c, s, [[sign * 12, -15], [sign * 20, -15], [sign * 20, -1], [sign * 12, -1]], s.accent, 0.5);
    poly(c, [[sign * 13, -2], [sign * 19, -2], [sign * 19, 2], [sign * 13, 2]], '#241b14', s.accent, 0.7);
    mechGlow(c, s, sign * 16, -0.5, 1.6, '#ffd166', t);
  }
  mechTorso(c, s, 10.5, '#ffe38a', true);
  mechHead(c, s, -22, 'raptor', '#ffd166');
  mechArms(c, s, 16, true);
  mechLegs(c, s, 7.3, true, t);
  for (const sign of [-1, 1]) plate(c, s, [[sign * 8, 9], [sign * 14, 9], [sign * 15, 18], [sign * 7, 18]], s.accent, 0.58);
  mechGlow(c, s, 0, -1, 2.8, '#fff0b0', t);
}

/* ───────────────── 4 架新增战机：形态来源互不相同 ───────────────── */

/** 信天翁 · 上单双翼：上下两层平直翼 + 支柱 + 粗短机身，弹道上下两排。 */
function drawAlbatross(c, s, t) {
  // 下单翼（略短）
  poly(c, [[-4, 6], [-22, 12], [-22, 17], [-4, 12], [4, 12], [22, 17], [22, 12], [4, 6]],
    bodyGradient(c, s, 22), s.accent, 0.8);
  // 上单翼（架在机身上方）
  poly(c, [[-4, -10], [-25, -6], [-25, -1], [-4, -4], [4, -4], [25, -1], [25, -6], [4, -10]],
    bodyGradient(c, s, 25), s.accent, 0.8);
  // 双翼间的支撑柱
  if (!s.locked) {
    c.save();
    c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = 1;
    for (const sign of [-1, 1]) {
      c.beginPath(); c.moveTo(sign * 18, -3); c.lineTo(sign * 15, 13); c.stroke();
      c.beginPath(); c.moveTo(sign * 10, -3); c.lineTo(sign * 8, 12); c.stroke();
    }
    c.restore();
  }
  // 粗短机身
  poly(c, [[0, -20], [6, -9], [6, 18], [-6, 18], [-6, -9]], bodyGradient(c, s, 6), s.accent, 0.9);
  // 双平尾
  poly(c, [[-5, 15], [-13, 23], [-13, 25], [-5, 20]], shade(s.color, -0.2));
  poly(c, [[5, 15], [13, 23], [13, 25], [5, 20]], shade(s.color, -0.2));
  canopy(c, 0, -13, 4, 6, s);
  navLight(c, -24, -3, s, t, '#9fd8ff');
  navLight(c, 24, -3, s, t, '#f2fbff');
  flame(c, -3, 18, 10, s, t, 0);
  flame(c, 3, 18, 10, s, t, 1.3);
}

/** 游隼 · 无尾三角翼：大三角主翼 + 单垂尾 + 机头贯穿炮。 */
function drawPeregrine(c, s, t) {
  // 大三角翼
  poly(c, [[0, -24], [26, 14], [26, 18], [0, 10], [-26, 18], [-26, 14]],
    bodyGradient(c, s, 26), s.accent, 0.9);
  if (!s.locked) {
    c.save(); c.strokeStyle = 'rgba(255,255,255,.4)'; c.lineWidth = 0.8;
    for (const sign of [-1, 1]) { c.beginPath(); c.moveTo(0, -22); c.lineTo(sign * 24, 16); c.stroke(); }
    c.restore();
  }
  // 单垂尾（无平尾）
  poly(c, [[0, 4], [0, 20], [-5, 17]], shade(s.color, -0.3));
  // 细长机身与针状机鼻
  poly(c, [[0, -30], [3.6, -12], [4.5, 14], [-4.5, 14], [-3.6, -12]], bodyGradient(c, s, 5), s.accent, 0.9);
  canopy(c, 0, -16, 3, 6, s);
  navLight(c, -25, 16, s, t, '#ffb86b');
  navLight(c, 25, 16, s, t, '#fff0d4');
  flame(c, 0, 14, 16, s, t, 0, '#ffb86b');
}

/** 曙光 · 前掠翼：翼尖朝机头倾斜 + 翼根边条 + 交叉光刃。 */
function drawAurora(c, s, t) {
  // 前掠主翼（翼尖在机头方向）
  poly(c, [[-4, 2], [-27, -14], [-25, -8], [-5, 10], [5, 10], [25, -8], [27, -14], [4, 2]],
    bodyGradient(c, s, 27), s.accent, 0.9);
  // 翼根边条
  poly(c, [[-6, -12], [-10, 6], [-4, 4]], shade(s.color, -0.25));
  poly(c, [[6, -12], [10, 6], [4, 4]], shade(s.color, -0.25));
  // 交叉光刃（前掠翼高机动的视觉标识）
  if (!s.locked) {
    c.save();
    c.globalAlpha = 0.7 + 0.3 * Math.sin(t / 170);
    c.strokeStyle = '#a8f0ff'; c.shadowColor = '#a8f0ff'; c.shadowBlur = 12; c.lineWidth = 2;
    c.beginPath(); c.moveTo(-24, -10); c.lineTo(12, 8); c.moveTo(24, -10); c.lineTo(-12, 8); c.stroke();
    c.restore();
  }
  poly(c, [[0, -22], [4, -8], [4, 18], [-4, 18], [-4, -8]], bodyGradient(c, s, 4), s.accent, 0.8);
  canopy(c, 0, -13, 3.2, 5.5, s);
  navLight(c, -26, -12, s, t, '#a8f0ff');
  navLight(c, 26, -12, s, t, '#ffffff');
  flame(c, -2.5, 18, 12, s, t, 0, '#a8f0ff');
  flame(c, 2.5, 18, 12, s, t, 1.2, '#a8f0ff');
}

/** 黑鸟 · 超音速长机身：细长机体 + 菱形面积律 + 双大发动机吊舱 + 残影。 */
function drawBlackbird(c, s, t) {
  if (!s.locked) {
    c.save(); c.globalAlpha = 0.2 + 0.1 * Math.sin(t / 200);
    c.translate(-5, 3);
    poly(c, [[0, -32], [14, -2], [9, 18], [-9, 18], [-14, -2]], '#6a72c8');
    c.restore();
  }
  // 菱形面积律主翼
  poly(c, [[0, -14], [21, 2], [0, 16], [-21, 2]], bodyGradient(c, s, 21), s.accent, 0.8);
  // 细长机身与超长机鼻
  poly(c, [[0, -34], [2.8, -14], [4, 16], [-4, 16], [-2.8, -14]], bodyGradient(c, s, 4), s.accent, 0.9);
  // 双大发动机吊舱
  for (const sign of [-1, 1]) {
    poly(c, [[sign * 7, -2], [sign * 12, -2], [sign * 12, 18], [sign * 7, 18]],
      shade(s.color, -0.2), s.accent, 0.8);
    c.save();
    c.fillStyle = shade(s.color, -0.55);
    c.beginPath(); c.ellipse(sign * 9.5, 18, 2.5, 1.5, 0, 0, TAU); c.fill();
    c.restore();
    flame(c, sign * 9.5, 18, 13, s, t, sign, '#8f9bff');
  }
  canopy(c, 0, -19, 2.6, 5, s);
  navLight(c, -20, 2, s, t, '#8f9bff');
  navLight(c, 20, 2, s, t, '#d8ddff');
}

/* ───────────────── 新增机甲：天空 / 夜战 / 电击 / 六机融合 ───────────────── */

/** 天穹：冰蓝空战，分层光翼、四个浮游单元、流线胸甲与悬浮推进。 */
function drawSkyvault(c, s, t) {
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 3; i += 1) {
      poly(c, [[sign * 5, -5 - i * 2], [sign * (24 - i * 3), -16 - i * 5], [sign * (19 - i * 2), -1 - i * 2], [sign * 6, 4]],
        i === 1 ? s.accent : armor(c, s, -26, 26), s.accent, 0.8);
    }
    for (let i = 0; i < 2; i += 1) {
      const x = sign * (22 + i * 3); const y = -8 + i * 12;
      poly(c, [[x, y - 3], [x + sign * 4, y], [x, y + 3], [x - sign * 3, y]], shade(s.color, -0.15), s.accent, 0.8);
      mechGlow(c, s, x, y, 1.1, '#e8ffff', t);
    }
    poly(c, [[sign * 5, 9], [sign * 13, 12], [sign * 10, 22], [sign * 4, 17]], shade(s.color, -0.3), s.accent, 0.8);
  }
  plate(c, s, [[-8, -12], [-3, -15], [-4, 3], [-10, 0]], s.accent, 0.65);
  plate(c, s, [[8, -12], [3, -15], [4, 3], [10, 0]], s.accent, 0.65);
  mechTorso(c, s, 8, '#e8ffff');
  poly(c, [[0, -12], [5, -5], [0, 3], [-5, -5]], s.locked ? '#1c2b42' : '#d9fbff', s.accent, 0.6);
  mechHead(c, s, -22, 'twin', '#e8ffff');
  mechArms(c, s, 12);
  mechLegs(c, s, 5.6, false, t);
  for (const sign of [-1, 1]) flame(c, sign * 5.6, 30, 7, s, t, sign, '#7ce0ff');
}

/** 夜刃：紫黑潜行装甲，红色单眼，双臂长条光束刃。 */
function drawNightblade(c, s, t) {
  if (!s.locked) {
    c.save(); c.globalAlpha = 0.1; c.translate(-4, 3);
    poly(c, [[0, -27], [7, -15], [15, 14], [5, 28], [-5, 28], [-15, 14], [-7, -15]], s.color); c.restore();
  }
  plate(c, s, [[-9, -11], [-4, -14], [-5, 7], [-10, 4]], shade(s.color, -0.35), s.accent, 0.65);
  plate(c, s, [[9, -11], [4, -14], [5, 7], [10, 4]], shade(s.color, -0.35), s.accent, 0.65);
  mechTorso(c, s, 7.5, '#ff9ae0');
  mechHead(c, s, -22, 'raptor', '#ff3d71');
  c.fillStyle = '#160c22'; c.fillRect(-4, -22.8, 8, 2.6);
  c.fillStyle = s.locked ? '#344158' : '#ff3d71'; c.fillRect(-2.8, -22.1, 5.6, 1.1);
  mechArms(c, s, 11.5);
  mechLegs(c, s, 5, false, t);
  for (const sign of [-1, 1]) {
    poly(c, [[sign * 11, 7], [sign * 15, 8], [sign * 15, 16], [sign * 11, 15]], shade(s.color, -0.4), s.accent, 0.65);
    poly(c, [[sign * 14, 10], [sign * 16, 10], [sign * 22, 30], [sign * 19, 29]], s.locked ? '#28364c' : '#ffd4f4', s.accent, 0.7);
    if (!s.locked) {
      c.save(); c.strokeStyle = '#ff77c8'; c.shadowColor = '#ff77c8'; c.shadowBlur = 6; c.lineWidth = 1;
      c.beginPath(); c.moveTo(sign * 15, 11); c.lineTo(sign * 20.5, 28); c.stroke(); c.restore();
    }
  }
  mechGlow(c, s, 0, -1, 1.7, '#ff9ae0', t);
}

/** 雷狱：金黄电击重装，双侧电磁线圈、重型拳甲与高能核心。 */
function drawThunderhell(c, s, t) {
  for (const sign of [-1, 1]) {
    plate(c, s, [[sign * 9, -14], [sign * 17, -15], [sign * 19, -5], [sign * 11, -3]], s.accent, 0.65);
    for (let i = 0; i < 3; i += 1) {
      c.strokeStyle = s.locked ? '#3b4b62' : '#ffe066'; c.lineWidth = 1.3;
      c.beginPath(); c.ellipse(sign * 19, 0 + i * 4, 4, 1.5, 0, 0, TAU); c.stroke();
    }
    if (!s.locked) {
      c.save(); c.strokeStyle = '#fff4b0'; c.lineWidth = 0.8;
      c.beginPath(); c.moveTo(sign * 19, -4); c.lineTo(sign * 23, -1); c.lineTo(sign * 19, 2); c.lineTo(sign * 22, 6); c.stroke(); c.restore();
    }
  }
  mechTorso(c, s, 10, '#fff0a8', true);
  mechHead(c, s, -22, 'twin', '#ffe066');
  mechArms(c, s, 16, true);
  mechLegs(c, s, 7, true, t);
  for (const sign of [-1, 1]) {
    plate(c, s, [[sign * 12.5, 8], [sign * 19.5, 8], [sign * 18.5, 17], [sign * 13.5, 17]], s.accent, 0.52);
    mechGlow(c, s, sign * 16, 12, 1.5, '#ffe066', t);
  }
  mechGlow(c, s, 0, -1, 2.7, '#fff8d6', t);
}

/**
 * 战神：红金终极人形机体，六机特点按等级融合。
 * Lv.1 神盾骨架与核心；Lv.2 泰坦重肩 + 天穹光翼 + 夜刃双刃；
 * Lv.3 渡鸦头冠 + 六翼 / 浮游炮 + 雷狱电环 + 六推进器。
 */
function drawWargod(c, s, t) {
  // 外部还有 1.25–1.55 等级缩放；内部收敛包围盒，避免 Lv.3 头冠 / 光翼被裁切。
  c.save(); c.scale(0.62, 0.62);
  const level = Math.max(1, Math.min(3, Number(s.wargodLevel) || 1));
  const fused = Array.isArray(s.fused) ? s.fused : [];
  if (level >= 2) {
    for (const sign of [-1, 1]) {
      for (let i = 0; i < (level >= 3 ? 3 : 1); i += 1) {
        poly(c, [[sign * 5, -8 - i * 3], [sign * (23 + i * 2), -18 - i * 6], [sign * (20 + i), -3 - i * 3], [sign * 6, 5]],
          i % 2 ? s.accent : armor(c, s, -26, 26), s.accent, 0.8);
      }
    }
  }
  mechLegs(c, s, 6.5 + level * 0.5, true, t);
  for (const sign of [-1, 1]) {
    plate(c, s, [[sign * 8, -12], [sign * 19, -14], [sign * 18, -2], [sign * 8, 1]], s.accent, 0.66);
    if (level >= 2) {
      plate(c, s, [[sign * 10, -15], [sign * 23, -17], [sign * 24, -5], [sign * 11, -1]], s.accent, 0.62);
      poly(c, [[sign * 13, -3], [sign * 16, -3], [sign * 24, 22], [sign * 21, 24]], s.locked ? '#28364c' : '#fff0c0', s.accent, 0.72);
    }
  }
  mechTorso(c, s, 8.5 + level, '#fff0c0', true);
  mechArms(c, s, 14 + level, true);
  mechHead(c, s, -22, level >= 3 ? 'crown' : 'twin', '#ffe38a');
  if (level >= 3) {
    c.save(); c.strokeStyle = s.locked ? '#35435a' : '#ffe38a'; c.lineWidth = 1.8;
    c.shadowColor = '#ffe38a'; c.shadowBlur = s.locked ? 0 : 8;
    c.beginPath(); c.ellipse(0, -1, 23, 29, t / 2200, 0, TAU); c.stroke();
    c.globalAlpha = 0.55; c.lineWidth = 0.9;
    c.beginPath(); c.ellipse(0, -1, 19, 25, -t / 1700, 0, TAU); c.stroke(); c.restore();
    for (let i = 0; i < 3; i += 1) {
      for (const sign of [-1, 1]) {
        const x = sign * (21 + i * 2); const y = -17 + i * 12;
        poly(c, [[x, y - 3], [x + sign * 5, y], [x, y + 3], [x - sign * 3, y]], shade(s.color, -0.2), s.accent, 0.7);
        mechGlow(c, s, x, y, 1.2, '#ffe38a', t);
      }
    }
  }
  const coreSize = 2.5 + fused.length * 0.25;
  poly(c, [[0, -6], [coreSize, -1], [0, 6], [-coreSize, -1]], s.locked ? '#1c2b42' : '#fff8dc', s.accent, 0.8);
  mechGlow(c, s, 0, -1, 2.6 + level * 0.35, '#ffffff', t);
  const flames = level >= 3 ? 6 : 2;
  for (let i = 0; i < flames; i += 1) {
    const x = ((i / (flames - 1)) - 0.5) * (level >= 3 ? 19 : 12);
    flame(c, x, 30, 5 + level * 1.5, s, t, i * 1.2, s.accent);
  }
  c.restore();
}

const SHAPE_DRAWERS = Object.freeze({
  falcon: drawFalcon, sparrow: drawSparrow, lightning: drawLightning, blizzard: drawBlizzard,
  phoenix: drawPhoenix, void: drawVoid, dragon: drawDragon, nova: drawNova,
  albatross: drawAlbatross, peregrine: drawPeregrine, aurora: drawAurora, blackbird: drawBlackbird,
  aegis: drawAegis, raven: drawRaven, titan: drawTitan,
  skyvault: drawSkyvault, nightblade: drawNightblade, thunderhell: drawThunderhell,
  wargod: drawWargod
});

/**
 * 绘制一架战机 / 机甲。
 * @param {CanvasRenderingContext2D} c 画布上下文（调用方已 translate 到机体中心）
 * @param {string} id 机型 id
 * @param {{scale?:number, time?:number, color?:string, accent?:string,
 *          overdrive?:boolean, locked?:boolean, dim?:boolean,
 *          wargodLevel?:number, fused?:string[]}} [opts] 绘制选项
 * @returns {void}
 */
export function drawShip(c, id, opts = {}) {
  const base = SHIP_STYLES[id] || FALLBACK;
  const locked = Boolean(opts.locked);
  const wargodLevel = Math.max(0, Math.min(3, Math.floor(Number(opts.wargodLevel) || 0)));
  const s = {
    color: locked ? '#0b1424' : (opts.color || base.color),
    accent: locked ? '#0b1424' : (opts.accent || base.accent),
    engines: base.engines,
    locked,
    wargodLevel: wargodLevel || 1,
    fused: Array.isArray(opts.fused) ? opts.fused : []
  };
  const t = typeof opts.time === 'number' ? opts.time : 0;
  const baseScale = typeof opts.scale === 'number' ? opts.scale : 1;
  // 战神体型逐级放大：Lv.1 = 1.25 / Lv.2 = 1.40 / Lv.3 = 1.55。
  const wargodScale = base.shape === 'wargod' && wargodLevel > 0
    ? 1.25 + 0.15 * (wargodLevel - 1) : 1;
  const scale = baseScale * wargodScale;
  c.save();
  if (scale !== 1) c.scale(scale, scale);
  if (opts.dim) c.globalAlpha = 0.55;
  c.lineJoin = 'round';
  // 默认关闭整机投影；仅能量炉 / 电弧等少数元素按需发光，降低战斗绘制开销。
  c.shadowBlur = 0;
  const drawer = SHAPE_DRAWERS[base.shape] || drawFalcon;
  drawer(c, s, t);
  // 超频变身：统一加金色能量场 + 两侧展开副翼（各机型都保留自己的底形）。
  if (opts.overdrive && !locked) {
    c.save();
    c.globalAlpha = 0.45 + 0.2 * Math.sin(t / 90);
    c.fillStyle = '#ffe38a';
    c.shadowColor = '#ffd166'; c.shadowBlur = 26;
    c.beginPath(); c.arc(0, 0, 30, 0, TAU); c.fill();
    c.restore();
    c.save();
    c.fillStyle = 'rgba(255,209,102,.9)';
    c.shadowColor = '#ffd166'; c.shadowBlur = 14;
    poly(c, [[-16, 4], [-31, 15], [-12, 13]], '#ffe38a');
    poly(c, [[16, 4], [31, 15], [12, 13]], '#ffe38a');
    c.restore();
  }
  c.restore();
}

/**
 * 科技准星：旋转断裂外环 + 反向虚线内环 + 四角 HUD 括号 + 中心菱形 + 呼吸光环。
 * 战斗时系统指针隐藏，改由它跟随鼠标（并钳制在战场内）。
 * @param {CanvasRenderingContext2D} c 画布上下文
 * @param {number} x 逻辑 X
 * @param {number} y 逻辑 Y
 * @param {number} t 时间戳（ms）
 * @param {{locked?:boolean, label?:string}} [opts] locked=锁定 Boss 时变警示色
 * @returns {void}
 */
export function drawCrosshair(c, x, y, t, opts = {}) {
  const warn = Boolean(opts.locked);
  const color = warn ? '#ff8fb0' : '#4de2ff';
  const accent = warn ? '#ffd166' : '#eaf6ff';
  const spin = t / 1000;
  c.save();
  c.translate(x, y);
  c.lineCap = 'round';
  c.shadowColor = color;
  c.shadowBlur = 10;

  // 外圈：4 段断裂圆弧，缓慢旋转
  c.strokeStyle = color; c.lineWidth = 1.5;
  for (let i = 0; i < 4; i += 1) {
    const a = spin + (i * Math.PI) / 2;
    c.beginPath(); c.arc(0, 0, 15, a + 0.2, a + Math.PI / 2 - 0.2); c.stroke();
  }
  // 内圈：反向虚线
  c.setLineDash([3, 5]);
  c.strokeStyle = accent; c.globalAlpha = 0.8; c.lineWidth = 1;
  c.beginPath(); c.arc(0, 0, 9, -spin * 0.7, -spin * 0.7 + TAU); c.stroke();
  c.setLineDash([]);
  // 四角 HUD 括号
  c.globalAlpha = 1; c.strokeStyle = color; c.lineWidth = 2;
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    c.beginPath();
    c.moveTo(sx * 22, sy * 22 - sy * 7);
    c.lineTo(sx * 22, sy * 22);
    c.lineTo(sx * 22 - sx * 7, sy * 22);
    c.stroke();
  }
  // 十字刻度
  c.globalAlpha = 0.75; c.lineWidth = 1;
  for (let i = 0; i < 4; i += 1) {
    const a = (i * Math.PI) / 2;
    c.beginPath();
    c.moveTo(Math.cos(a) * 20, Math.sin(a) * 20);
    c.lineTo(Math.cos(a) * 26, Math.sin(a) * 26);
    c.stroke();
  }
  // 中心菱形 + 白点
  c.globalAlpha = 1; c.fillStyle = accent;
  c.beginPath(); c.moveTo(0, -4); c.lineTo(4, 0); c.lineTo(0, 4); c.lineTo(-4, 0); c.closePath(); c.fill();
  c.fillStyle = '#ffffff';
  c.beginPath(); c.arc(0, 0, 1.2, 0, TAU); c.fill();
  // 呼吸光环
  c.globalAlpha = 0.16 + 0.12 * Math.sin(t / 260);
  c.strokeStyle = color; c.lineWidth = 1;
  c.beginPath(); c.arc(0, 0, 18 + Math.sin(t / 300) * 1.5, 0, TAU); c.stroke();
  // 右下角坐标读数（HUD 味道）
  c.globalAlpha = 0.7; c.shadowBlur = 0;
  c.fillStyle = color;
  c.font = '9px monospace';
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  c.fillText(opts.label || `${Math.round(x).toString().padStart(3, '0')}:${Math.round(y).toString().padStart(3, '0')}`, 28, 20);
  c.restore();
}

/** 供 CSS 与静态测试共用的准星光标（data URI，无需外部文件）。 */
export const CROSSHAIR_CURSOR = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'%3E%3Cg fill='none' stroke='%234de2ff' stroke-width='1.6' stroke-linecap='round'%3E%3Ccircle cx='16' cy='16' r='9' stroke-dasharray='11 7'/%3E%3Cpath d='M16 1v6M16 25v6M1 16h6M25 16h6'/%3E%3Cpath d='M8 5l3 3M24 5l-3 3M8 27l3-3M24 27l-3-3'/%3E%3C/g%3E%3Cpath d='M16 10l2 4 4 2-4 2-2 4-2-4-4-2 4-2z' fill='%23ffe38a'/%3E%3Ccircle cx='16' cy='16' r='1.4' fill='%23fff'/%3E%3C/svg%3E\") 16 16, crosshair";
