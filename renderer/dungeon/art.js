/**
 * 地牢探险 · 全新实体造型绘制模块（v2.9.0）
 *
 * 纯 Canvas 2D 程序化绘制，零外部素材、零依赖、无状态纯函数。
 * 对应文档：docs/DUNGEON-ART-PRD.md / docs/DUNGEON-ART-DESIGN.md。
 *
 * 设计纪律（与 renderer/game/ships.js 同构）：
 * 1. 所有实体主体由 poly() 多边形剪影 + shade() 色相转移阴影 + rim() 轮廓描边构成；
 *    arc() 只允许出现在眼睛 / 铆钉 / 光晕 / 盾牌能量弧等局部细节，绝不作为实体外框。
 * 2. 阴影偏蓝紫（#2a235e）、高光偏黄橙（#ffe7b0），用有限调色板塑造体积。
 * 3. 待机呼吸 / 漂浮微动画（bob）传达生命感；受击统一闪白；Boss 二阶段裂纹发光。
 * 4. 造型以内部设计坐标绘制，调用方给出世界坐标 (x, y) 与半径 r / 尺寸 s，
 *    模块内部自行 translate + scale；每个导出函数 save/restore 配对，不污染 ctx 状态。
 */

const TAU = Math.PI * 2;

/* ═════════════════ 通用造型原语 ═════════════════ */

/** 安全数值：非有限数回落默认值。 */
function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** ctx 可用性检查：null / 伪 ctx 缺方法时直接跳过绘制，不抛错。 */
function ready(ctx) {
  return Boolean(ctx && typeof ctx.save === 'function'
    && typeof ctx.restore === 'function' && typeof ctx.beginPath === 'function');
}

/** 解析 #rgb / #rrggbb / rgb() 为 [r,g,b]；无法解析返回 null。 */
function parseRGB(c) {
  if (typeof c !== 'string') return null;
  const s = c.trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return [0, 1, 2].map((i) => parseInt(m[1][i] + m[1][i], 16));
  m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const p = m[1].split(',').slice(0, 3).map((v) => parseInt(String(v).trim(), 10));
    if (p.length === 3 && p.every((v) => Number.isFinite(v))) return p;
  }
  return null;
}

/** 颜色混合；不可解析的颜色原样返回，保证自定义 CSS 色也能安全使用。 */
function mixColor(a, b, t) {
  const ca = parseRGB(a);
  const cb = parseRGB(b);
  if (!ca || !cb) return a;
  const k = Math.max(0, Math.min(1, t));
  const cl = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return `rgb(${cl(ca[0] + (cb[0] - ca[0]) * k)},${cl(ca[1] + (cb[1] - ca[1]) * k)},${cl(ca[2] + (cb[2] - ca[2]) * k)})`;
}

/**
 * 色相转移：amt > 0 向黄橙高光偏移，amt < 0 向蓝紫阴影偏移。
 * 这是本模块所有体积感的基础（借鉴像素美术进阶着色）。
 */
function tone(base, amt) {
  const t = Math.min(1, Math.abs(amt));
  return amt >= 0 ? mixColor(base, '#ffe7b0', t * 0.66) : mixColor(base, '#2a235e', t * 0.64);
}

/** 多边形路径（不闭合填充以外的用途由 rim 负责）。 */
function pathPoly(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

/** poly：多边形剪影主体（可选填充与描边）。 */
function poly(ctx, pts, fill, stroke, lw = 1) {
  if (!pts || pts.length < 2) return;
  pathPoly(ctx, pts);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}

/** rim：强剪影轮廓描边。 */
function rim(ctx, pts, color, width = 1.2) {
  if (!pts || pts.length < 2) return;
  pathPoly(ctx, pts);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

/** 带方向光的多边形填充：左上高光 → 主色 → 右下蓝紫暗部。 */
function bodyFill(ctx, pts, base) {
  if (typeof ctx.createLinearGradient !== 'function' || !pts || !pts.length) return base;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const [px, py] of pts) {
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  }
  const g = ctx.createLinearGradient(minX, minY, maxX, maxY);
  if (!g || typeof g.addColorStop !== 'function') return base;
  g.addColorStop(0, tone(base, 0.44));
  g.addColorStop(0.46, base);
  g.addColorStop(1, tone(base, -0.9));
  return g;
}

/** 多边形重心（用于内缩高光）。 */
function centroid(pts) {
  let sx = 0; let sy = 0;
  for (const [px, py] of pts) { sx += px; sy += py; }
  return [sx / pts.length, sy / pts.length];
}

/**
 * shade：色相转移阴影层。dir < 0 偏蓝紫，dir > 0 偏黄橙。
 * 与 poly 组合即可在任何剪影上快速塑造体积。
 */
function shade(ctx, pts, base, dir = -0.5, alpha = 1) {
  if (!pts || pts.length < 2) return;
  ctx.save();
  const cur = typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1;
  ctx.globalAlpha = cur * Math.max(0, Math.min(1, alpha));
  poly(ctx, pts, tone(base, dir), null);
  ctx.restore();
}

/** form：主体标准工序 —— 方向光填充 + 内缩高光 + 轮廓描边。 */
function form(ctx, pts, base, edge, lw = 1.3) {
  if (!pts || pts.length < 2) return;
  poly(ctx, pts, bodyFill(ctx, pts, base), null);
  const [cx, cy] = centroid(pts);
  const inner = pts.map(([px, py]) => [cx + (px - cx) * 0.66, cy + (py - cy) * 0.66]);
  shade(ctx, inner, base, 0.5, 0.3);
  rim(ctx, pts, edge || tone(base, -1), lw);
}

/** joint：关节 / 铆钉 / 眼睛等小圆点（允许的小圆，不用于实体外框）。 */
function joint(ctx, x, y, r, color, glowColor) {
  ctx.save();
  if (glowColor) { ctx.shadowColor = glowColor; ctx.shadowBlur = Math.max(3, r * 2.5); }
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.3, num(r, 1)), 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** glow：径向光晕（魔法 / 炉火 / 能量核心，不包裹实体）。 */
function glow(ctx, x, y, r, color, a = 0.55) {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, a));
  if (typeof ctx.createRadialGradient === 'function') {
    const g = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, r));
    if (g && typeof g.addColorStop === 'function') {
      g.addColorStop(0, color);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
    } else ctx.fillStyle = color;
  } else ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1, r), 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** spec：1–2px 菱形镜面高光点。 */
function spec(ctx, x, y, r) {
  const rr = Math.max(0.35, num(r, 1));
  poly(ctx, [[x, y - rr], [x + rr * 0.7, y], [x, y + rr], [x - rr * 0.7, y]], 'rgba(255,255,255,.86)');
}

/** bob：待机呼吸 / 漂浮微动画偏移。 */
function bob(time, phase = 0, period = 640, amp = 1) {
  return Math.sin(num(time) / period + phase) * amp;
}

/** line：折线（用于藤蔓 / 蒸汽 / 裂纹 / 链条等细节）。 */
function line(ctx, pts, color, width = 1.2) {
  if (!pts || pts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
  ctx.restore();
}

/** star：四角星（警示 / 星点 / 火星）。 */
function star(ctx, x, y, r, color) {
  const q = r * 0.28;
  poly(ctx, [
    [x, y - r], [x + q, y - q], [x + r, y], [x + q, y + q],
    [x, y + r], [x - q, y + q], [x - r, y], [x - q, y - q]
  ], color);
}

/** eye：一只眼睛（暗底小圆 + 白色高光点，或发光眼）。 */
function eye(ctx, x, y, r, color, glowColor) {
  joint(ctx, x, y, r, color || '#0a1024', glowColor);
  spec(ctx, x - r * 0.3, y - r * 0.35, Math.max(0.35, r * 0.34));
}

/** 正多边形顶点（眼球 / 齿轮 / 法阵等局部多边形，不用 arc 画主体轮廓）。 */
function regular(x, y, radius, n, phase = 0, sy = 1) {
  const pts = [];
  for (let i = 0; i < n; i += 1) {
    const a = phase + (i / n) * TAU;
    pts.push([x + Math.cos(a) * radius, y + Math.sin(a) * radius * sy]);
  }
  return pts;
}

/** 状态角标：中毒 → 绿泡三角角标；眩晕 → 头顶旋转星点（替代虚线圆环）。 */
function status(ctx, st, r) {
  if (st.poison) {
    poly(ctx, [[r * 0.55, -r - 2], [r * 0.55 + 3, -r - 8], [r * 0.55 + 6, -r - 2]], '#8fd86a');
    for (let i = 0; i < 3; i += 1) {
      const yy = -r - 4 - ((st.t / 55 + i * 8) % 20);
      const xx = r * 0.75 + Math.sin(st.t / 260 + i * 2) * 2;
      joint(ctx, xx, yy, 1 + (i % 2) * 0.5, 'rgba(143,216,106,.85)');
    }
  }
  if (st.stun) {
    for (let i = 0; i < 3; i += 1) {
      const a = st.t / 240 + (i / 3) * TAU;
      star(ctx, Math.cos(a) * 6, -r - 9 + Math.sin(a) * 2, 2.2, '#ffe38a');
    }
  }
}

/** Boss 二阶段：悬浮碎片 + 裂纹发光（替代原虚线圆圈 / 危险光环）。 */
function phase2(ctx, st, r) {
  if (!st.phase2) return;
  glow(ctx, 0, 0, r * 1.05, st.flash ? '#ffffff' : 'rgba(255,91,110,.55)', 0.5);
  for (let i = 0; i < 6; i += 1) {
    const a = st.t / 760 + (i / 6) * TAU;
    const sx = Math.cos(a) * r * 0.94;
    const sy = Math.sin(a) * r * 0.62;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(a + st.t / 900);
    poly(ctx, [[0, -3.4], [2.2, 2], [-2.2, 2]], '#ff5b6e');
    ctx.restore();
  }
}

/** 发光裂纹（Boss 二阶段 / 熔炉 / 星核守卫共用）。 */
function cracks(ctx, ptsList, color = '#ff9f43') {
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = 8;
  for (const pts of ptsList) line(ctx, pts, color, 1.4);
  ctx.restore();
}

/* ═════════════════ 大厅六设施 ═════════════════ */

/** 研究所：三腿实验台 + 烧瓶 + 液面波纹 + 蒸汽 + 小书本。 */
function facLab(ctx, st) {
  poly(ctx, [[-25, 22], [25, 22], [20, 27], [-20, 27]], 'rgba(4,8,22,.38)');
  line(ctx, [[-17, 8], [-21, 24]], st.c('#5f6b8f'), 3);
  line(ctx, [[17, 8], [21, 24]], st.c('#5f6b8f'), 3);
  line(ctx, [[-7, 9], [-7, 24]], st.c('#4a5478'), 2.4);
  line(ctx, [[7, 9], [7, 24]], st.c('#4a5478'), 2.4);
  form(ctx, [[-24, 6], [24, 6], [20, 11], [-20, 11]], st.c('#776fa0'), st.edge, 1.2);
  const gy = bob(st.t, 0, 700, 0.8);
  form(ctx, [[-4, -12], [4, -12], [4, -4], [10, 5], [6, 9], [-6, 9], [-10, 5], [-4, -4]],
    st.c(st.base), st.edge, 1.4);
  poly(ctx, [[-8, 3 + gy], [8, 3 + gy], [6, 8], [-6, 8]], st.c('#5fd08a'));
  poly(ctx, [[-5, -13], [5, -13], [4, -11], [-4, -11]], st.c('#c9d6ff'));
  joint(ctx, -3, 5 + gy, 1, 'rgba(255,255,255,.8)');
  joint(ctx, 2, 6 + gy, 0.8, 'rgba(255,255,255,.6)');
  ctx.save();
  ctx.strokeStyle = 'rgba(210,230,255,.5)'; ctx.lineWidth = 1.4;
  for (let i = -1; i <= 1; i += 1) {
    const x = i * 6;
    ctx.beginPath(); ctx.moveTo(x, -15);
    ctx.lineTo(x + 2 + bob(st.t, i, 380, 2.4), -20);
    ctx.lineTo(x - 1 + bob(st.t, i + 1, 340, 1.8), -25);
    ctx.stroke();
  }
  ctx.restore();
  form(ctx, [[10, 0], [20, -2], [21, 4], [11, 6]], st.c('#b58cff'), st.edge, 1);
}

/** 抽奖转盘：八角外框 + 六扇区 + 旋转指针。 */
function facWheel(ctx, st) {
  poly(ctx, [[-27, 23], [27, 23], [22, 28], [-22, 28]], 'rgba(4,8,22,.38)');
  form(ctx, regular(0, 0, 27, 8, Math.PI / 8), st.c('#4b5681'), st.edge, 2);
  form(ctx, regular(0, 0, 22, 8, Math.PI / 8), st.c('#20294d'), st.edge, 1.2);
  const sectors = ['#ff6b6b', '#ffd166', '#5fd08a', '#5ad0c8', '#7c8cff', '#c77dff'];
  for (let i = 0; i < 6; i += 1) {
    const a0 = -Math.PI / 2 + (i / 6) * TAU;
    const a1 = -Math.PI / 2 + ((i + 1) / 6) * TAU;
    poly(ctx, [
      [0, 0], [Math.cos(a0) * 19, Math.sin(a0) * 19],
      [Math.cos((a0 + a1) / 2) * 20, Math.sin((a0 + a1) / 2) * 20],
      [Math.cos(a1) * 19, Math.sin(a1) * 19]
    ], st.c(sectors[i]));
  }
  for (let i = 0; i < 8; i += 1) {
    const a = Math.PI / 8 + (i / 8) * TAU;
    joint(ctx, Math.cos(a) * 24.5, Math.sin(a) * 24.5, 1.2, st.c('#cbd6ff'));
  }
  ctx.save();
  ctx.rotate(st.t / 900);
  poly(ctx, [[0, -21], [3.2, -5], [0, 2], [-3.2, -5]], st.c('#ffe38a'), '#3b2a12', 1);
  ctx.restore();
  joint(ctx, 0, 0, 3.2, st.c('#ffd76a'), st.flash ? null : '#ffd76a');
}

/** 传送点：石门框 + 尖顶拱 + 螺旋漩涡（非实心圆）+ 星点。 */
function facPortal(ctx, st) {
  poly(ctx, [[-27, 24], [27, 24], [22, 29], [-22, 29]], 'rgba(4,8,22,.38)');
  form(ctx, [[-25, 24], [-25, -10], [-20, -19], [-14, -21], [-14, 24]], st.c('#5b6488'), st.edge, 1.4);
  form(ctx, [[14, 24], [14, -21], [20, -19], [25, -10], [25, 24]], st.c('#5b6488'), st.edge, 1.4);
  form(ctx, [[-25, -14], [-17, -27], [0, -31], [17, -27], [25, -14], [18, -12], [10, -22], [0, -24], [-10, -22], [-18, -12]],
    st.c('#6b74a0'), st.edge, 1.4);
  form(ctx, [[-13, 24], [-13, -8], [0, -20], [13, -8], [13, 24]], st.c('#121733'), st.edge, 1.2);
  ctx.save();
  ctx.translate(0, 5);
  ctx.rotate(st.t / 1400);
  ctx.strokeStyle = st.c('rgba(170,155,255,.95)');
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i <= 32; i += 1) {
    const a = i * 0.42;
    const rr = 1 + i * 0.4;
    const px = Math.cos(a) * rr;
    const py = Math.sin(a) * rr * 0.9;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();
  for (let i = 0; i < 4; i += 1) {
    const a = st.t / 700 + (i / 4) * TAU;
    star(ctx, Math.cos(a) * 9, 5 + Math.sin(a) * 13, 1.5, st.c('#ffe38a'));
  }
}

/** 战利品箱：梯形箱体 + 金属包角 + 锁扣 + 翻盖。 */
function facChest(ctx, st) {
  poly(ctx, [[-24, 21], [24, 21], [19, 26], [-19, 26]], 'rgba(4,8,22,.38)');
  form(ctx, [[-22, -2], [22, -2], [19, 18], [-19, 18]], st.c('#7a4f32'), st.edge, 1.5);
  form(ctx, [[-22, -2], [-18, -14], [18, -14], [22, -2]], st.c('#8f5d39'), st.edge, 1.5);
  const gold = st.c('#c9a24a');
  poly(ctx, [[-22, -2], [-16, -2], [-16, 18], [-19, 18]], gold);
  poly(ctx, [[22, -2], [16, -2], [16, 18], [19, 18]], gold);
  poly(ctx, [[-18, -14], [-12, -14], [-12, -2], [-22, -2]], gold);
  poly(ctx, [[18, -14], [12, -14], [12, -2], [22, -2]], gold);
  poly(ctx, [[-12, 5], [12, 5], [12, 8], [-12, 8]], gold);
  form(ctx, [[-5, 0], [5, 0], [3.5, 10], [-3.5, 10]], st.c('#ffd76a'), st.edge, 1);
  joint(ctx, 0, 5, 1.7, '#3a2a12');
  spec(ctx, -1, 3, 0.8);
}

/** 铁匠铺：铁砧 + 斜置锤子 + 火星点。 */
function facSmithy(ctx, st) {
  poly(ctx, [[-25, 23], [25, 23], [20, 28], [-20, 28]], 'rgba(4,8,22,.38)');
  form(ctx, [[-22, -2], [-6, -2], [-4, 3], [10, 3], [18, -1], [22, 1], [14, 7], [10, 7], [8, 13], [-8, 13], [-10, 7], [-20, 7]],
    st.c('#596780'), st.edge, 1.5);
  form(ctx, [[-12, 13], [12, 13], [15, 22], [-15, 22]], st.c('#3f4a63'), st.edge, 1.2);
  ctx.save();
  ctx.translate(8, -16);
  ctx.rotate(-0.5 + bob(st.t, 0, 520, 0.08));
  form(ctx, [[-15, -2], [6, -2], [6, 2], [-15, 2]], st.c('#8a5a34'), st.edge, 1);
  form(ctx, [[4, -6], [13, -6], [13, 6], [4, 6]], st.c('#98a5bd'), st.edge, 1.2);
  ctx.restore();
  for (let i = 0; i < 5; i += 1) {
    const a = st.t / 260 + i * 1.9;
    star(ctx, 15 + Math.cos(a) * 7, -7 + Math.sin(a) * 7, 1.4 + (i % 2), st.c('#ffcf6b'));
  }
}

/** 成就殿堂：三石柱 + 顶梁 + 中央徽记 + 烛光。 */
function facShrine(ctx, st) {
  poly(ctx, [[-27, 23], [27, 23], [22, 28], [-22, 28]], 'rgba(4,8,22,.38)');
  for (const x of [-18, 0, 18]) {
    form(ctx, [[x - 4, 21], [x - 4, -12], [x + 4, -12], [x + 4, 21]], st.c('#77809f'), st.edge, 1.2);
    poly(ctx, [[x - 6, -12], [x + 6, -12], [x + 4, -16], [x - 4, -16]], st.c('#aab4d8'));
    poly(ctx, [[x - 6, 21], [x + 6, 21], [x + 5, 24], [x - 5, 24]], st.c('#5b6488'));
  }
  form(ctx, [[-26, -12], [26, -12], [22, -20], [-22, -20]], st.c('#5f6b8f'), st.edge, 1.4);
  poly(ctx, [[0, -18], [6, -11], [0, -4], [-6, -11]], st.c('#ffd76a'), st.edge, 1);
  star(ctx, 0, -11, 3.4, st.c('#fff3c4'));
  for (const x of [-10, 10]) {
    poly(ctx, [[x - 2, 2], [x + 2, 2], [x + 1, 16], [x - 1, 16]], st.c('#e8e2cf'));
    const f = bob(st.t, x, 360, 1.2);
    poly(ctx, [[x, -4 + f], [x + 2.6, 2], [x, 1], [x - 2.6, 2]], st.c('#ffb45c'));
    glow(ctx, x, 0, 7, 'rgba(255,180,92,.7)', 0.45);
  }
}

const FACILITIES = Object.freeze({
  lab: facLab, wheel: facWheel, portal: facPortal,
  chest: facChest, smithy: facSmithy, shrine: facShrine
});

/**
 * 绘制大厅设施。未知 id 回落到研究所，保证坏数据不崩画面。
 * @param {CanvasRenderingContext2D} ctx 画布上下文
 * @param {string} id lab/wheel/portal/chest/smithy/shrine
 * @param {number} x 世界 X
 * @param {number} y 世界 Y
 * @param {number} s 基准尺寸（约 26）
 * @param {string} color 主色
 * @param {number} time 时间戳（ms）
 */
export function drawFacility(ctx, id, x, y, s, color, time) {
  if (!ready(ctx)) return;
  const t = num(time);
  const base = typeof color === 'string' && color ? color : '#7c8cff';
  const st = {
    t, base,
    edge: tone(base, -1),
    c: (v) => v
  };
  ctx.save();
  ctx.translate(num(x), num(y));
  const u = Math.max(0.2, num(s, 26)) / 26;
  ctx.scale(u, u);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  (FACILITIES[id] || facLab)(ctx, st);
  ctx.restore();
}

/* ═════════════════ 玩家勇者 ═════════════════ */

/**
 * 绘制玩家角色（v3.6.2）：
 * - 有桌宠立绘（opts.petImage）时，**立绘就是角色主体**：只保留地面阴影、指向 aim 的武器、
 *   格挡盾牌、隐身半透明、受击闪白与头顶名字，不再套多边形勇者身体。
 * - 没有立绘时回退到原来的多边形勇者（披风 / 腿靴 / 铠甲 / 兜帽），保证任何环境下都有角色。
 * 纪律：主体一律用 poly 多边形，arc 只允许用于局部特效（格挡能量弧）。
 * @param {CanvasRenderingContext2D} ctx 画布上下文
 * @param {number} x 世界 X
 * @param {number} y 世界 Y
 * @param {number} r 碰撞半径（约 16）
 * @param {{aim?:number,blocking?:boolean,stealth?:boolean,flash?:boolean,time?:number,
 *         petImage?:HTMLImageElement|null,petName?:string,flip?:boolean}} [opts]
 */
export function drawHero(ctx, x, y, r, opts = {}) {
  if (!ready(ctx)) return;
  const o = opts && typeof opts === 'object' ? opts : {};
  const t = num(o.time);
  const aim = num(o.aim, -Math.PI / 2);
  const flash = Boolean(o.flash);
  const stealth = Boolean(o.stealth);
  const C = (v) => (flash ? '#fff7e6' : v);
  const edge = flash ? '#ffffff' : '#1b2445';
  const rr = Math.max(4, num(r, 16));
  const walk = Math.sin(t / 190) * 1.5;
  const sway = -Math.cos(aim) * 2.5 + bob(t, 0, 420, 1.2);

  const img = o.petImage;
  const sprite = img && (typeof img.complete !== 'boolean' || img.complete)
    && (typeof img.naturalWidth !== 'number' || img.naturalWidth > 0)
    && typeof ctx.drawImage === 'function';

  ctx.save();
  ctx.translate(num(x), num(y));
  ctx.scale(rr / 16, rr / 16);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (stealth) ctx.globalAlpha = 0.35;

  if (sprite) {
    // ── 桌宠立绘主体 ──
    // 地面阴影（多边形，不用 arc）。
    poly(ctx, [[-12, 12], [-7, 9.4], [7, 9.4], [12, 12], [7, 14.6], [-7, 14.6]], 'rgba(8,12,28,.45)');
    const hover = bob(t, 0, 420, 1.4);
    const size = 34;
    const nw = Number(img.naturalWidth) || 0;
    const nh = Number(img.naturalHeight) || 0;
    const ratio = nw > 0 && nh > 0 ? Math.min(1, (nw / nh) / 1) : 1;
    const dw = size * Math.max(0.55, Math.min(1, ratio));
    ctx.save();
    if (o.flip) ctx.scale(-1, 1);
    ctx.drawImage(img, -dw / 2, -size / 2 - 1 + hover, dw, size);
    ctx.restore();
    // 受击闪白：叠一层半透明亮色多边形（不改动图片本身）。
    if (flash) {
      poly(ctx, [[-13, -18], [13, -18], [14, 13], [-14, 13]], 'rgba(255,247,230,.5)');
    }
    // 立绘模式下只画剑，不画多边形手臂（避免遮住桌宠本体）。
    drawHeroWeapon(ctx, aim, C, edge, 11, false);
  } else {
    // ── 无立绘回退：多边形勇者 ──
    // 隐身残影：身体剪影整体左移压暗
    if (stealth) {
      ctx.save();
      ctx.globalAlpha = 0.18;
      ctx.translate(-3, 1);
      poly(ctx, [[0, -18], [7, -12], [9, 4], [6, 13], [-6, 13], [-9, 4], [-7, -12]], '#141a33');
      ctx.restore();
    }

    // 披风（随 aim 反向摆动）
    form(ctx, [[-6, -6 + sway * 0.2], [-11, 2 + sway], [-9, 12 + sway], [0, 14 + sway],
      [9, 12 - sway], [11, 2 - sway], [6, -6 - sway * 0.2]], C('#6b54b5'), edge, 1.2);
    // 双腿 + 靴子（走动微摆）
    form(ctx, [[-6, 5], [-1, 5], [-1 + walk * 0.3, 12], [-5 + walk, 12]], C('#39456f'), edge, 1);
    form(ctx, [[1, 5], [6, 5], [5 - walk, 12], [1 - walk * 0.3, 12]], C('#39456f'), edge, 1);
    poly(ctx, [[-6 + walk, 11], [-1 + walk * 0.3, 11], [0 + walk * 0.3, 14], [-7 + walk, 14]], C('#232c50'));
    poly(ctx, [[1 - walk * 0.3, 11], [6 - walk, 11], [7 - walk, 14], [0 - walk * 0.3, 14]], C('#232c50'));

    // 梯形铠甲 + 胸甲纹章 + 肩甲
    form(ctx, [[-7, -6], [7, -6], [9, 5], [5, 8], [-5, 8], [-9, 5]], C('#7c8cff'), edge, 1.4);
    poly(ctx, [[0, -4], [3, 0], [0, 4], [-3, 0]], C('#ffd76a'));
    for (const sign of [-1, 1]) {
      form(ctx, [[sign * 5, -7], [sign * 10, -6], [sign * 11, -1], [sign * 6, 0]],
        C('#a8b8ff'), edge, 1);
    }

    // 头部兜帽（多边形剪影，非圆裁）
    const headPts = [[-6, -15], [0, -18], [6, -15], [7, -8], [3, -5], [-3, -5], [-7, -8]];
    form(ctx, headPts, C('#8fa3ff'), edge, 1.3);
    const facePts = [[-4, -13], [4, -13], [5, -8], [2, -6], [-2, -6], [-5, -8]];
    poly(ctx, facePts, C('#f0d6b4'));
    eye(ctx, -2, -10, 0.9, '#1b2445');
    eye(ctx, 2, -10, 0.9, '#1b2445');

    drawHeroWeapon(ctx, aim, C, edge, 4, true);
  }

  // 格挡：正面盾牌 + 蓝色能量弧（弧为局部特效，非实体外框）
  if (o.blocking) {
    ctx.save();
    ctx.rotate(aim);
    ctx.translate(sprite ? 13 : 9, 0);
    form(ctx, [[0, -8], [6, -6], [7, 0], [6, 6], [0, 8], [-2, 0]], C('#6fa8ff'), '#d8eeff', 1.4);
    poly(ctx, [[1, -4], [4, -3], [4, 3], [1, 4]], C('#ffd76a'));
    if (typeof ctx.arc === 'function') {
      ctx.save();
      ctx.strokeStyle = 'rgba(120,220,255,.9)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(1, 0, 10, -1.1, 1.1); ctx.stroke();
      ctx.restore();
    }
    ctx.restore();
  }

  // 名字标签保留在头顶
  if (o.petName && typeof ctx.fillText === 'function') {
    ctx.save();
    ctx.font = '12px "Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = C('#e9edff');
    ctx.fillText(String(o.petName), 0, sprite ? -22 : -21);
    ctx.restore();
  }
  ctx.restore();
}

/**
 * 绘制指向 aim 的持武器手臂 + 剑（局部 +X 指向 aim）。
 * @param {CanvasRenderingContext2D} ctx 画布上下文（已 translate/scale 到角色原点）
 * @param {number} aim 朝向弧度
 * @param {(v:string)=>string} C 受击闪白取色器
 * @param {string} edge 描边色
 * @param {number} offset 手臂/剑离身体中心的距离（立绘模式更靠外）
 * @param {boolean} withArm 是否绘制多边形手臂（立绘模式不画，避免遮住桌宠）
 */
function drawHeroWeapon(ctx, aim, C, edge, offset, withArm) {
  ctx.save();
  ctx.rotate(aim);
  ctx.translate(offset, 0);
  if (withArm) {
    form(ctx, [[0, -3], [7, -3], [9, 0], [7, 3], [0, 3]], C('#8fa3ff'), edge, 1);
  }
  poly(ctx, [[7, -2], [10, -2], [10, 2], [7, 2]], C('#3b2a1a'));
  poly(ctx, [[9, -4.5], [12.5, -4.5], [12.5, 4.5], [9, 4.5]], C('#ffd76a'));
  form(ctx, [[12, -1.6], [22, -1.2], [26, 0], [22, 1.2], [12, 1.6]], C('#e6f0ff'), edge, 0.9);
  ctx.restore();
}

/* ═════════════════ 13 种怪物 ═════════════════ */

/** slime：有厚度果冻体 + 高光 + 内部气泡（波浪顶沿多边形）。 */
function mobSlime(ctx, st) {
  const w = bob(st.t, 0, 420, 0.9);
  const body = [
    [-12, 8], [-13, 1], [-10, -6], [-5, -11 + w], [0, -12 - w],
    [6, -10 + w], [10, -5], [12, 2], [11, 8], [6, 11], [-6, 11]
  ];
  form(ctx, body, st.c(st.base), st.edge, 1.5);
  poly(ctx, [[-9, -2], [-6, -8 + w], [-1, -10 - w], [-3, -4]], 'rgba(255,255,255,.34)');
  joint(ctx, -5, 4, 1.7, 'rgba(230,255,235,.5)');
  joint(ctx, 4, 6, 1.2, 'rgba(230,255,235,.42)');
  joint(ctx, 6, 1, 0.8, 'rgba(230,255,235,.35)');
  eye(ctx, -4, -2, 1.3, '#0a1024');
  eye(ctx, 4, -2, 1.3, '#0a1024');
  line(ctx, [[-3, 3], [0, 4], [3, 3]], st.c('#2a3a2a'), 1);
}

/** goblin：尖耳小身体 + 棍棒。 */
function mobGoblin(ctx, st) {
  form(ctx, [[-6, -7], [-15, -13], [-10, -1]], st.c(st.base), st.edge, 1.1);
  form(ctx, [[6, -7], [15, -13], [10, -1]], st.c(st.base), st.edge, 1.1);
  form(ctx, [[-6, 3], [6, 3], [8, 11], [-8, 11]], st.c(tone(st.base, -0.22)), st.edge, 1.2);
  form(ctx, [[-6, -9], [6, -9], [8, -2], [4, 4], [-4, 4], [-8, -2]], st.c(st.base), st.edge, 1.3);
  poly(ctx, [[-3, 3], [-1, 6], [-2, 3]], '#fff2d0');
  poly(ctx, [[3, 3], [1, 6], [2, 3]], '#fff2d0');
  eye(ctx, -3, -3, 1.2, st.c('#ffe38a'), st.flash ? null : st.c('#ffe38a'));
  eye(ctx, 3, -3, 1.2, st.c('#ffe38a'), st.flash ? null : st.c('#ffe38a'));
  line(ctx, [[7, 4], [13, -1]], st.c('#7a4f32'), 2.4);
  form(ctx, [[11, -5], [15, -3], [16, 2], [12, 3], [10, -1]], st.c('#8e9ab3'), st.edge, 1);
}

/** archer：哥布林弓手 —— 尖顶兜帽 + 弓弦 + 背后箭筒。 */
function mobArcher(ctx, st) {
  form(ctx, [[-9, 2], [-12, 10], [-5, 10], [-5, 2]], st.c('#6b4f32'), st.edge, 1);
  line(ctx, [[-9, 0], [-10, -11]], st.c('#e8e2cf'), 1);
  line(ctx, [[-7, 0], [-8, -13]], st.c('#e8e2cf'), 1);
  poly(ctx, [[-11, -12], [-9, -15], [-8, -11]], st.c('#ffd76a'));
  poly(ctx, [[-9, -14], [-7, -17], [-6, -13]], st.c('#ffd76a'));
  form(ctx, [[-6, 3], [6, 3], [7, 11], [-7, 11]], st.c(tone(st.base, -0.25)), st.edge, 1.2);
  form(ctx, [[-7, -9], [0, -15], [7, -9], [6, -2], [-6, -2]], st.c(st.base), st.edge, 1.3);
  poly(ctx, [[-5, -8], [5, -8], [4, -4], [-4, -4]], '#131a30');
  eye(ctx, 2, -6, 1.1, st.c('#ff8f6b'), st.flash ? null : st.c('#ff8f6b'));
  // 弓：折线弓臂 + 直线弓弦（不使用 arc 画实体）
  const by = bob(st.t, 0, 520, 0.6);
  line(ctx, [[10, -12], [14, -6 + by], [15, 0], [14, 6 - by], [10, 12]], st.c('#a9743c'), 2.2);
  line(ctx, [[10, -12], [11, 0], [10, 12]], 'rgba(230,240,255,.75)', 0.8);
  line(ctx, [[5, 0], [15, 0]], st.c('#e8e2cf'), 1.2);
  poly(ctx, [[15, -2], [18, 0], [15, 2]], st.c('#ffd76a'));
}

/** skeleton：头骨 + 肋骨 / 脊柱 + 持剑。 */
function mobSkeleton(ctx, st) {
  const b = st.c('#d9dcea');
  form(ctx, [[-6, -11], [6, -11], [8, -5], [5, -1], [3, 3], [-3, 3], [-5, -1], [-8, -5]], b, st.edge, 1.3);
  form(ctx, [[-4, 3], [4, 3], [3, 6], [-3, 6]], b, st.edge, 1);
  poly(ctx, [[0, -1], [1.6, 2], [-1.6, 2]], '#1b2445');
  eye(ctx, -3, -6, 1.7, st.c('#ff5b6e'), st.flash ? null : st.c('#ff5b6e'));
  eye(ctx, 3, -6, 1.7, st.c('#ff5b6e'), st.flash ? null : st.c('#ff5b6e'));
  line(ctx, [[0, 6], [0, 12]], b, 1.6);
  for (let i = 0; i < 3; i += 1) {
    const y = 7 + i * 2.4;
    poly(ctx, [[-7, y], [0, y + 2], [7, y], [6, y + 1.5], [0, y + 3.6], [-6, y + 1.5]], b);
  }
  line(ctx, [[-7, 7], [-10, 12]], b, 1.4);
  line(ctx, [[7, 7], [9, 4]], b, 1.4);
  line(ctx, [[-4, 12], [-6, 16]], b, 1.4);
  line(ctx, [[4, 12], [6, 16]], b, 1.4);
  form(ctx, [[9, 3], [12, 1], [16, -9], [13, -8], [8, 2]], st.c('#c9d6ff'), st.edge, 0.9);
  poly(ctx, [[7, 0], [12, 1], [12, 3], [7, 2]], st.c('#8e9ab3'));
}

/** bat：展翼 + 尖牙（翼面随时间轻拍）。 */
function mobBat(ctx, st) {
  const flap = bob(st.t, 0, 300, 0.14);
  for (const sign of [-1, 1]) {
    ctx.save();
    ctx.scale(1, 1 + flap);
    form(ctx, [
      [sign * 2, -2], [sign * 8, -8], [sign * 16, -6], [sign * 13, 0],
      [sign * 17, 4], [sign * 10, 4], [sign * 8, 10], [sign * 2, 5]
    ], st.c(st.base), st.edge, 1.2);
    ctx.restore();
    poly(ctx, [[sign * 8, -7], [sign * 15, -5], [sign * 12, -1]], st.c(tone(st.base, 0.3)));
  }
  form(ctx, [[0, -9], [4, -3], [4, 8], [-4, 8], [-4, -3]], st.c(tone(st.base, -0.2)), st.edge, 1.2);
  poly(ctx, [[-4, -7], [-6, -14], [-1, -8]], st.c(st.base));
  poly(ctx, [[4, -7], [6, -14], [1, -8]], st.c(st.base));
  eye(ctx, -2, -5, 1.2, st.c('#ff5b6e'), st.flash ? null : st.c('#ff5b6e'));
  eye(ctx, 2, -5, 1.2, st.c('#ff5b6e'), st.flash ? null : st.c('#ff5b6e'));
  poly(ctx, [[-1.6, -2], [-0.4, 1], [-0.2, -2]], '#fff2d0');
  poly(ctx, [[1.6, -2], [0.4, 1], [0.2, -2]], '#fff2d0');
}

/** imp：小鬼 + 火焰角 + 尖尾。 */
function mobImp(ctx, st) {
  const f = bob(st.t, 0, 380, 1.2);
  poly(ctx, [[-4, -8], [-7 + f, -17], [-2, -11], [0, -14], [2, -8]], st.c('#ff8a4a'));
  poly(ctx, [[4, -8], [7 - f, -17], [2, -11], [0, -14], [-2, -8]], st.c('#ff8a4a'));
  line(ctx, [[-6, 8], [-13, 11], [-15, 6]], st.c(st.base), 2);
  poly(ctx, [[-15, 6], [-18, 4], [-15, 2]], st.c('#ff6b6b'));
  form(ctx, [[-6, -6], [6, -6], [7, 9], [-7, 9]], st.c(st.base), st.edge, 1.3);
  form(ctx, [[-7, -8], [7, -8], [6, -1], [-6, -1]], st.c(tone(st.base, 0.15)), st.edge, 1.2);
  poly(ctx, [[-5, 9], [-2, 9], [-3, 13]], st.c('#3a2a12'));
  poly(ctx, [[2, 9], [5, 9], [3, 13]], st.c('#3a2a12'));
  eye(ctx, -3, -4, 1.2, st.c('#ffe38a'), st.flash ? null : st.c('#ffe38a'));
  eye(ctx, 3, -4, 1.2, st.c('#ffe38a'), st.flash ? null : st.c('#ffe38a'));
  line(ctx, [[-5, 1], [0, 2], [5, 1]], st.c('#7a2a1a'), 1);
}

/** mech：铆钉装甲 + 履带 + 炮口。 */
function mobMech(ctx, st) {
  const b = st.c(st.base);
  form(ctx, [[-12, 8], [-12, 14], [12, 14], [12, 8]], st.c('#3c475e'), st.edge, 1.2);
  for (const x of [-8, -3, 3, 8]) joint(ctx, x, 11, 1.6, st.c('#7787a3'));
  form(ctx, [[-9, -8], [9, -8], [11, 8], [-11, 8]], b, st.edge, 1.5);
  poly(ctx, [[-7, -5], [7, -5], [8, 3], [0, 6], [-8, 3]], st.c(tone(st.base, 0.22)));
  for (const [x, y] of [[-8, -6], [8, -6], [-9, 6], [9, 6]]) joint(ctx, x, y, 1.1, st.c('#d8e2ff'));
  // 炮管（斜置多边形 + 方形炮口）
  form(ctx, [[4, -4], [15, -7], [17, -3], [5, 0]], st.c('#98a5bd'), st.edge, 1.1);
  poly(ctx, [[14, -8], [19, -8], [19, -2], [16, -2]], st.c('#4a5478'));
  line(ctx, [[-4, -8], [-4, -14]], st.c('#7787a3'), 1.2);
  star(ctx, -4, -15, 1.6, st.c('#ff5b6e'));
  poly(ctx, [[-5, -2], [5, -2], [4, 0], [-4, 0]], st.c('#ff5b6e'));
  spec(ctx, -4, -1, 0.7);
}

/** wolf：四足 + 尖耳 + 霜息。 */
function mobWolf(ctx, st) {
  const b = st.c(st.base);
  const breath = bob(st.t, 0, 460, 1.5);
  for (const x of [-9, -4, 4, 9]) {
    form(ctx, [[x - 2, 4], [x + 2, 4], [x + 1, 13], [x - 2, 13]], st.c(tone(st.base, -0.3)), st.edge, 1);
  }
  poly(ctx, [[-11, -2], [-18, -9 + breath], [-15, 0], [-11, 3]], b);
  form(ctx, [[-12, -1], [-7, -6], [6, -6], [12, -2], [10, 5], [-10, 5]], b, st.edge, 1.4);
  form(ctx, [[8, -7], [14, -8], [16, -2], [11, 2], [8, 0]], b, st.edge, 1.2);
  poly(ctx, [[9, -6], [11, -14], [13, -6]], b);
  poly(ctx, [[13, -7], [16, -13], [16, -4]], b);
  poly(ctx, [[16, -2], [19, -1], [16, 0]], st.c('#1b2445'));
  eye(ctx, 12, -5, 1.1, st.c('#7ce0ff'), st.flash ? null : st.c('#7ce0ff'));
  for (let i = 0; i < 3; i += 1) {
    poly(ctx, [[18, -3 + i * 2], [21 + breath, -4 + i * 2], [18, -1 + i * 2]], 'rgba(160,230,255,.8)');
  }
}

/** wisp：漂浮灵体 + 拖尾 + 发光核心。 */
function mobWisp(ctx, st) {
  glow(ctx, 0, -2, 14, st.flash ? '#ffffff' : st.c('#7ce0d0'), 0.42);
  const w = bob(st.t, 0, 520, 2);
  form(ctx, [[0, -5], [5, 1], [3 + w, 8], [0, 15], [-3 - w, 8], [-5, 1]], st.c(tone(st.base, -0.3)), st.edge, 1);
  form(ctx, [[0, -13], [6, -7], [7, 1], [0, 6], [-7, 1], [-6, -7]], st.c(st.base), st.edge, 1.3);
  poly(ctx, [[0, -10], [4, -5], [0, 2], [-4, -5]], st.c('#d5fff6'));
  eye(ctx, -2, -4, 0.9, '#0a1024');
  eye(ctx, 2, -4, 0.9, '#0a1024');
  for (let i = 0; i < 2; i += 1) {
    const y = 12 + i * 4 + bob(st.t, i * 2, 480, 1);
    poly(ctx, [[0, y], [2, y + 2], [0, y + 4], [-2, y + 2]], 'rgba(124,224,208,.6)');
  }
}

/** eye：眼球 + 触须（眼球用正十二边形剪影，瞳孔为局部小圆）。 */
function mobEye(ctx, st) {
  for (let i = 0; i < 6; i += 1) {
    const a = Math.PI * 0.15 + (i / 6) * Math.PI * 1.7;
    const sw = Math.sin(st.t / 320 + i) * 2;
    const ex = Math.cos(a) * 15 + sw;
    const ey = Math.sin(a) * 13 + 4;
    line(ctx, [[Math.cos(a) * 7, Math.sin(a) * 7 + 2], [(ex + Math.cos(a) * 7) / 2, (ey + Math.sin(a) * 7) / 2 + sw], [ex, ey]],
      st.c(tone(st.base, -0.25)), 2.4);
    poly(ctx, [[ex, ey - 2], [ex + 2, ey], [ex, ey + 2], [ex - 2, ey]], st.c('#c77dff'));
  }
  form(ctx, regular(0, 0, 11, 12, 0, 0.9), st.c('#e5dfff'), st.edge, 1.5);
  line(ctx, [[-7, -4], [-3, -2], [-6, 2]], 'rgba(255,91,110,.7)', 0.8);
  line(ctx, [[7, 3], [4, 1], [6, -3]], 'rgba(255,91,110,.7)', 0.8);
  form(ctx, regular(1.5, 0, 6, 8, 0.2), st.c(st.base), st.edge, 1);
  joint(ctx, 2, 0, 3.2, '#0a1024');
  spec(ctx, 0.4, -1.8, 1.3);
}

/** shade：兜帽刺客 + 双刃 + 残影。 */
function mobShade(ctx, st) {
  ctx.save();
  ctx.globalAlpha = 0.16;
  ctx.translate(-3, 1);
  poly(ctx, [[0, -14], [8, -8], [10, 8], [3, 13], [-3, 13], [-10, 8], [-8, -8]], st.base);
  ctx.restore();
  form(ctx, [[0, -14], [8, -8], [10, 8], [3, 13], [-3, 13], [-10, 8], [-8, -8]], st.c(st.base), st.edge, 1.4);
  poly(ctx, [[-5, -9], [5, -9], [4, -3], [-4, -3]], '#0b1022');
  poly(ctx, [[-3, -7], [3, -7], [2, -5], [-2, -5]], st.c('#ff5b6e'));
  poly(ctx, [[-9, 4], [9, 4], [8, 6], [-8, 6]], st.c('#3a2a55'));
  for (const sign of [-1, 1]) {
    ctx.save();
    ctx.translate(sign * 9, 3);
    ctx.rotate(sign * 0.7);
    form(ctx, [[-1.4, -2], [1.4, -2], [1.2, 11], [0, 14], [-1.2, 11]], st.c('#d9c8ff'), st.edge, 0.9);
    poly(ctx, [[-3, -1], [3, -1], [3, 1], [-3, 1]], st.c('#8e9ab3'));
    ctx.restore();
  }
}

/** dragonkin：龙首人身 + 鳞甲 + 爪。 */
function mobDragonkin(ctx, st) {
  const b = st.c(st.base);
  form(ctx, [[-6, 11], [-16, 7], [-13, 12], [-6, 13]], b, st.edge, 1);
  form(ctx, [[-8, -4], [8, -4], [10, 10], [-10, 10]], b, st.edge, 1.4);
  for (let i = 0; i < 3; i += 1) {
    const y = -1 + i * 3;
    poly(ctx, [[-5, y], [0, y + 2], [5, y], [0, y + 3.2]], st.c(tone(st.base, 0.28)));
  }
  poly(ctx, [[-6, -2], [-11, 4], [-8, 6], [-4, 2]], b);
  poly(ctx, [[6, -2], [11, 4], [8, 6], [4, 2]], b);
  poly(ctx, [[-11, 4], [-8, 5], [-10, 8]], '#fff2d0');
  poly(ctx, [[11, 4], [8, 5], [10, 8]], '#fff2d0');
  form(ctx, [[-6, -12], [0, -15], [6, -12], [9, -8], [13, -6], [8, -3], [-6, -3], [-9, -8]], b, st.edge, 1.4);
  poly(ctx, [[-4, -11], [-7, -18], [-2, -12]], st.c('#ffe38a'));
  poly(ctx, [[4, -11], [7, -18], [2, -12]], st.c('#ffe38a'));
  poly(ctx, [[8, -4], [13, -5], [11, -1]], st.c('#3a2a12'));
  eye(ctx, -3, -8, 1.2, st.c('#ffd166'), st.flash ? null : st.c('#ffd166'));
  eye(ctx, 4, -8, 1.2, st.c('#ffd166'), st.flash ? null : st.c('#ffd166'));
}

/** coreguard：星核能量体 + 环绕碎片 + 双臂护甲。 */
function mobCoreguard(ctx, st) {
  glow(ctx, 0, 0, 15, st.flash ? '#ffffff' : st.c('#ffd76a'), 0.4);
  for (const sign of [-1, 1]) {
    form(ctx, [[sign * 4, -10], [sign * 12, -6], [sign * 14, 4], [sign * 7, 11], [sign * 3, 5]],
      st.c(tone(st.base, -0.2)), st.edge, 1.2);
  }
  form(ctx, [[0, -12], [9, 0], [0, 12], [-9, 0]], st.c(st.base), st.edge, 1.5);
  poly(ctx, [[0, -7], [5, 0], [0, 7], [-5, 0]], st.c('#fff8dc'));
  joint(ctx, 0, 0, 2.4, st.c('#ff9f43'), st.flash ? null : st.c('#ffe38a'));
  if (st.phase2) cracks(ctx, [[[-5, -2], [-2, 1], [-4, 5]], [[5, -3], [2, 2], [4, 5]]], '#ff5b6e');
  for (let i = 0; i < 4; i += 1) {
    const a = st.t / 620 + (i / 4) * TAU;
    ctx.save();
    ctx.translate(Math.cos(a) * 14, Math.sin(a) * 11);
    ctx.rotate(a);
    poly(ctx, [[0, -2.6], [2, 1.8], [-2, 1.8]], st.c('#ffe38a'));
    ctx.restore();
  }
}

const MONSTERS = Object.freeze({
  slime: mobSlime, goblin: mobGoblin, archer: mobArcher, skeleton: mobSkeleton,
  bat: mobBat, imp: mobImp, mech: mobMech, wolf: mobWolf, wisp: mobWisp,
  eye: mobEye, shade: mobShade, dragonkin: mobDragonkin, coreguard: mobCoreguard
});

/** 怪物主色兜底（与 main/dungeon.js catalog 对齐）。 */
const MONSTER_COLORS = Object.freeze({
  slime: '#7fd08a', goblin: '#a8cf6a', archer: '#b7d46f', skeleton: '#d9dcea',
  bat: '#9b7bd6', imp: '#ff8a4a', mech: '#9fb4c8', wolf: '#8fd0e8',
  wisp: '#7ce0d0', eye: '#c77dff', shade: '#7a6bb5', dragonkin: '#ff9b5c',
  coreguard: '#ffd76a'
});

/**
 * 绘制怪物。未知 id 回落到 slime；facing < 0 水平镜像；受击闪白；
 * 中毒 / 眩晕使用三角角标与旋转星点，不再使用环形指示。
 * @param {CanvasRenderingContext2D} ctx 画布上下文
 * @param {string} id 13 种怪物 id
 * @param {number} x 世界 X
 * @param {number} y 世界 Y
 * @param {number} r 碰撞半径
 * @param {{flash?:boolean,facing?:number|string,time?:number,poison?:boolean,
 *         stun?:boolean,color?:string}} [opts]
 */
export function drawMonster(ctx, id, x, y, r, opts = {}) {
  if (!ready(ctx)) return;
  const o = opts && typeof opts === 'object' ? opts : {};
  const flash = Boolean(o.flash);
  const base = typeof o.color === 'string' && o.color ? o.color : (MONSTER_COLORS[id] || '#7fd08a');
  const st = {
    t: num(o.time), base, flash,
    poison: Boolean(o.poison), stun: Boolean(o.stun), phase2: false,
    edge: flash ? '#ffffff' : tone(base, -1),
    c: (v) => (flash ? '#fff7e6' : v)
  };
  ctx.save();
  ctx.translate(num(x), num(y));
  ctx.scale(Math.max(3, num(r, 14)) / 16, Math.max(3, num(r, 14)) / 16);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const f = o.facing;
  if (f === 'left' || (typeof f === 'number' && Number.isFinite(f) && f < 0)) ctx.scale(-1, 1);
  (MONSTERS[id] || mobSlime)(ctx, st);
  status(ctx, st, 16);
  ctx.restore();
}

/* ═════════════════ 6 个 Boss ═════════════════ */

/** 苔藓巨像：石躯 + 藤蔓 + 苔藓簇。 */
function bossMoss(ctx, st) {
  const b = st.c(st.base);
  glow(ctx, 0, 0, 27, st.flash ? '#ffffff' : 'rgba(95,208,138,.5)', 0.4);
  // 腿 / 石躯 / 双臂
  form(ctx, [[-15, 10], [-5, 10], [-4, 25], [-15, 25]], st.c(tone(st.base, -0.35)), st.edge, 1.6);
  form(ctx, [[5, 10], [15, 10], [15, 25], [4, 25]], st.c(tone(st.base, -0.35)), st.edge, 1.6);
  form(ctx, [[-18, -11], [18, -11], [22, 10], [13, 15], [-13, 15], [-22, 10]], b, st.edge, 2);
  for (const sign of [-1, 1]) {
    form(ctx, [[sign * 18, -12], [sign * 26, -8], [sign * 24, 9], [sign * 17, 8]], st.c(tone(st.base, -0.2)), st.edge, 1.4);
    poly(ctx, [[sign * 13, -12], [sign * 20, -17], [sign * 9, -9]], st.c('#5fd08a'));
  }
  form(ctx, [[-10, -23], [10, -23], [12, -12], [-12, -12]], b, st.edge, 1.6);
  // 苔藓簇
  for (let i = 0; i < 6; i += 1) {
    const x = -16 + i * 6.4;
    poly(ctx, [[x, -10], [x + 3, -15 - (i % 2) * 3], [x + 6, -10]], st.c('#5fd08a'));
  }
  // 藤蔓折线
  line(ctx, [[-19, -6], [-11, -1], [-14, 7], [-5, 12]], st.c('#3f8f5a'), 2.2);
  line(ctx, [[18, -8], [10, -2], [15, 6], [6, 12]], st.c('#3f8f5a'), 2.2);
  eye(ctx, -5, -18, 2, st.c('#ffe38a'), st.flash ? null : st.c('#ffe38a'));
  eye(ctx, 5, -18, 2, st.c('#ffe38a'), st.flash ? null : st.c('#ffe38a'));
  if (st.phase2) cracks(ctx, [[[-16, -8], [-10, -4], [-12, 3]], [[15, -6], [9, 0], [12, 8]]], '#ff5b6e');
}

/** 骸骨领主：王冠 + 骨甲 + 巨镰。 */
function bossBone(ctx, st) {
  const b = st.c('#d9dcea');
  form(ctx, [[-16, 8], [16, 8], [19, 25], [-19, 25]], st.c(tone(st.base, -0.4)), st.edge, 1.6);
  form(ctx, [[-14, -12], [14, -12], [16, 9], [-16, 9]], b, st.edge, 2);
  for (let i = 0; i < 4; i += 1) {
    const y = -9 + i * 5;
    poly(ctx, [[-12, y], [0, y + 3], [12, y], [11, y + 2], [0, y + 5], [-11, y + 2]], b);
  }
  for (const sign of [-1, 1]) {
    form(ctx, [[sign * 12, -14], [sign * 22, -12], [sign * 23, -3], [sign * 13, -4]], b, st.edge, 1.4);
  }
  form(ctx, [[-11, -24], [11, -24], [13, -13], [8, -9], [-8, -9], [-13, -13]], b, st.edge, 1.8);
  poly(ctx, [[-4, -9], [4, -9], [3, -5], [-3, -5]], '#141a30');
  eye(ctx, -5, -19, 2.4, st.c('#c77dff'), st.flash ? null : st.c('#c77dff'));
  eye(ctx, 5, -19, 2.4, st.c('#c77dff'), st.flash ? null : st.c('#c77dff'));
  // 王冠
  poly(ctx, [[-12, -23], [-10, -32], [-5, -25], [0, -34], [5, -25], [10, -32], [12, -23]], st.c('#ffd76a'), st.edge, 1.2);
  joint(ctx, 0, -28, 1.6, st.c('#ff5b6e'), st.flash ? null : st.c('#ff5b6e'));
  // 巨镰
  line(ctx, [[20, 22], [24, -14]], st.c('#6b4f32'), 2.6);
  poly(ctx, [[24, -14], [34, -22], [30, -8], [25, -8]], st.c('#d9e2ff'), st.edge, 1.2);
  if (st.phase2) cracks(ctx, [[[-12, -6], [-6, 0], [-9, 7]], [[12, -4], [7, 3], [11, 8]]], '#ff5b6e');
}

/** 熔炉之心：炉体 + 炉门 + 熔岩裂纹 + 烟囱火星。 */
function bossForge(ctx, st) {
  glow(ctx, 0, 3, 26, st.flash ? '#ffffff' : 'rgba(255,138,74,.6)', 0.5);
  form(ctx, [[-7, -25], [7, -25], [6, -15], [-6, -15]], st.c('#4a3b35'), st.edge, 1.4);
  form(ctx, [[-18, -15], [18, -15], [21, 16], [-21, 16]], st.c(tone(st.base, -0.25)), st.edge, 2);
  form(ctx, [[-11, 15], [-11, -3], [0, -11], [11, -3], [11, 15]], st.c('#2a1b1c'), st.edge, 1.4);
  form(ctx, [[-8, 14], [-8, -1], [0, -8], [8, -1], [8, 14]], st.c('#ff8a4a'), st.edge, 1.2);
  form(ctx, [[-4, 14], [-4, 2], [0, -2], [4, 2], [4, 14]], st.c('#ffe38a'), null, 1);
  // 铆钉
  for (const [x, y] of [[-16, -11], [16, -11], [-18, 11], [18, 11]]) joint(ctx, x, y, 1.6, st.c('#c9a24a'));
  cracks(ctx, [[[-17, -6], [-11, -2], [-14, 5]], [[17, -5], [11, 0], [15, 7]], [[-6, 16], [0, 11], [6, 16]]],
    st.flash ? '#ffffff' : '#ffd166');
  eye(ctx, -6, -18, 2, st.c('#ffd166'), st.flash ? null : st.c('#ff8a4a'));
  eye(ctx, 6, -18, 2, st.c('#ffd166'), st.flash ? null : st.c('#ff8a4a'));
  for (let i = 0; i < 6; i += 1) {
    const a = st.t / 300 + i * 1.7;
    star(ctx, Math.sin(a) * 13, -22 - ((st.t / 40 + i * 11) % 16), 1.6, st.c('#ffb45c'));
  }
  if (st.phase2) cracks(ctx, [[[-14, -13], [-8, -6], [-11, 3]], [[14, -12], [8, -5], [12, 6]]], '#ff5b6e');
}

/** 霜骸幼龙：龙翼 + 冰棱 + 霜息。 */
function bossFrost(ctx, st) {
  const flap = bob(st.t, 0, 520, 0.1);
  const b = st.c(st.base);
  for (const sign of [-1, 1]) {
    ctx.save();
    ctx.scale(1, 1 + flap * sign);
    form(ctx, [[sign * 5, -8], [sign * 16, -22], [sign * 29, -16], [sign * 23, -4],
      [sign * 27, 3], [sign * 15, 2], [sign * 12, 11], [sign * 4, 2]], st.c(tone(st.base, -0.15)), st.edge, 1.5);
    ctx.restore();
    for (let i = 0; i < 3; i += 1) {
      const x = sign * (13 + i * 5);
      poly(ctx, [[x, -3], [x + sign * 2, 5], [x - sign * 2, 3]], '#d9fbff');
    }
  }
  form(ctx, [[-11, 10], [-7, 24], [7, 24], [11, 10]], st.c(tone(st.base, -0.3)), st.edge, 1.4);
  form(ctx, [[-12, -11], [12, -11], [14, 11], [-14, 11]], b, st.edge, 1.8);
  for (let i = 0; i < 4; i += 1) {
    const y = -8 + i * 5;
    poly(ctx, [[-8, y], [0, y + 3], [8, y], [0, y + 5]], st.c('#d9fbff'));
  }
  form(ctx, [[-10, -20], [0, -24], [10, -20], [14, -14], [20, -12], [14, -8], [-10, -8], [-14, -14]], b, st.edge, 1.6);
  poly(ctx, [[-6, -20], [-11, -30], [-3, -21]], '#d9fbff');
  poly(ctx, [[6, -20], [11, -30], [3, -21]], '#d9fbff');
  eye(ctx, -6, -16, 2, st.c('#7ce0ff'), st.flash ? null : st.c('#7ce0ff'));
  eye(ctx, 6, -16, 2, st.c('#7ce0ff'), st.flash ? null : st.c('#7ce0ff'));
  for (let i = 0; i < 3; i += 1) {
    poly(ctx, [[19, -13 + i * 3], [26 + bob(st.t, i, 300, 2), -14 + i * 3], [19, -11 + i * 3]], 'rgba(217,251,255,.85)');
  }
  if (st.phase2) cracks(ctx, [[[-12, -5], [-5, 1], [-9, 8]], [[12, -4], [6, 3], [10, 9]]], '#ff5b6e');
}

/** 虚空观测者：悬浮巨眼 + 触手 + 环绕碎片。 */
function bossVoid(ctx, st) {
  glow(ctx, 0, 0, 30, st.flash ? '#ffffff' : 'rgba(183,156,255,.55)', 0.48);
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * TAU + Math.sin(st.t / 600 + i) * 0.12;
    const ex = Math.cos(a) * 29;
    const ey = Math.sin(a) * 27;
    const mx = Math.cos(a + 0.4) * 18;
    const my = Math.sin(a + 0.4) * 17;
    line(ctx, [[Math.cos(a) * 11, Math.sin(a) * 11], [mx, my], [ex, ey]], st.c(tone(st.base, -0.3)), 3);
    poly(ctx, [[ex, ey - 2.5], [ex + 2.5, ey], [ex, ey + 2.5], [ex - 2.5, ey]], st.c('#c77dff'));
  }
  form(ctx, regular(0, 0, 20, 14, 0, 0.92), st.c('#2a1b48'), st.edge, 2);
  for (let i = 0; i < 7; i += 1) {
    const a = st.t / 900 + (i / 7) * TAU;
    joint(ctx, Math.cos(a) * 17, Math.sin(a) * 16, 1, st.c('#b79cff'));
  }
  form(ctx, regular(1.5, 0, 11, 10, 0.2), st.c(st.base), st.edge, 1.6);
  joint(ctx, 2, 0, 5, '#0a1024');
  spec(ctx, -1, -2.5, 2);
  if (st.phase2) {
    cracks(ctx, [[[-16, -8], [-9, -3], [-13, 6]], [[16, -7], [9, -2], [13, 7]]], '#ff5b6e');
    eye(ctx, -8, -14, 1.5, st.c('#ff5b6e'), st.flash ? null : st.c('#ff5b6e'));
    eye(ctx, 8, -14, 1.5, st.c('#ff5b6e'), st.flash ? null : st.c('#ff5b6e'));
  }
}

/** 恶龙瓦勒克：巨翼 + 星核冠 + 龙首 + 尾。 */
function bossDragon(ctx, st) {
  const flap = bob(st.t, 0, 680, 0.08);
  const b = st.c(st.base);
  for (const sign of [-1, 1]) {
    ctx.save();
    ctx.scale(1, 1 + flap * sign);
    form(ctx, [[sign * 6, -10], [sign * 18, -28], [sign * 32, -22], [sign * 27, -10],
      [sign * 34, -4], [sign * 21, -1], [sign * 17, 12], [sign * 5, 3]], st.c(tone(st.base, -0.15)), st.edge, 1.6);
    ctx.restore();
    poly(ctx, [[sign * 18, -27], [sign * 22, -34], [sign * 24, -20]], st.c('#ffe38a'));
  }
  poly(ctx, [[-10, 10], [-24, 20], [-17, 20], [-26, 27], [-8, 20]], b, st.edge, 1.4);
  form(ctx, [[-13, -12], [13, -12], [16, 12], [-16, 12]], b, st.edge, 2);
  for (let i = 0; i < 4; i += 1) {
    const y = -8 + i * 5;
    poly(ctx, [[-9, y], [0, y + 3], [9, y], [0, y + 5]], st.c(tone(st.base, 0.25)));
  }
  poly(ctx, [[0, -6], [5, 0], [0, 6], [-5, 0]], st.c('#fff8dc'));
  glow(ctx, 0, 0, 11, st.flash ? '#ffffff' : '#ffd76a', 0.5);
  form(ctx, [[-11, -19], [0, -24], [11, -19], [16, -13], [23, -11], [16, -6], [-10, -6], [-16, -13]], b, st.edge, 1.8);
  poly(ctx, [[-7, -19], [-13, -31], [-3, -21]], st.c('#ffe38a'));
  poly(ctx, [[7, -19], [13, -31], [3, -21]], st.c('#ffe38a'));
  poly(ctx, [[16, -7], [23, -8], [19, -3]], st.c('#3a2a12'));
  eye(ctx, -6, -15, 2.2, st.c('#ff5b6e'), st.flash ? null : st.c('#ff5b6e'));
  eye(ctx, 6, -15, 2.2, st.c('#ff5b6e'), st.flash ? null : st.c('#ff5b6e'));
  // 星核冠：三枚菱形尖刺
  for (let i = -1; i <= 1; i += 1) {
    const x = i * 7;
    const sh = -29 + Math.abs(i) * 2;
    poly(ctx, [[x, -23], [x + 2.4, sh], [x, -35 + Math.abs(i) * 2], [x - 2.4, sh]], st.c('#ffe38a'));
  }
  if (st.phase2) cracks(ctx, [[[-13, -6], [-6, 1], [-10, 9]], [[13, -5], [7, 2], [11, 10]]], '#ff5b6e');
}

const BOSSES = Object.freeze({
  moss: bossMoss, bone: bossBone, forge: bossForge,
  frost: bossFrost, void: bossVoid, dragon: bossDragon
});

const BOSS_COLORS = Object.freeze({
  moss: '#7fd08a', bone: '#d9dcea', forge: '#ff8a4a',
  frost: '#8fd0e8', void: '#b79cff', dragon: '#ff5b6e'
});

/**
 * 绘制 Boss。未知 id 回落到 moss；phase2 触发裂纹发光、危险色轮廓与悬浮碎片。
 * @param {CanvasRenderingContext2D} ctx 画布上下文
 * @param {string} id moss/bone/forge/frost/void/dragon
 * @param {number} x 世界 X
 * @param {number} y 世界 Y
 * @param {number} r 碰撞半径（约 34–36）
 * @param {{phase2?:boolean,flash?:boolean,time?:number,color?:string}} [opts]
 */
export function drawBoss(ctx, id, x, y, r, opts = {}) {
  if (!ready(ctx)) return;
  const o = opts && typeof opts === 'object' ? opts : {};
  const flash = Boolean(o.flash);
  const p2 = Boolean(o.phase2);
  const base = typeof o.color === 'string' && o.color ? o.color : (BOSS_COLORS[id] || '#7fd08a');
  const st = {
    t: num(o.time), base, flash, phase2: p2,
    poison: false, stun: false,
    edge: p2 ? '#ff5b6e' : (flash ? '#ffffff' : tone(base, -1)),
    c: (v) => (flash ? '#fff7e6' : v)
  };
  const rr = Math.max(8, num(r, 34));
  ctx.save();
  ctx.translate(num(x), num(y));
  ctx.scale(rr / 26, rr / 26);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  (BOSSES[id] || bossMoss)(ctx, st);
  phase2(ctx, st, 26);
  ctx.restore();
}

/* ═════════════════ 宝箱 ═════════════════ */

/** 宝箱箱体 / 箱盖 / 包角 / 锁扣（普通与巨型共用底色工序）。 */
function chestShape(ctx, st, opened, big, t) {
  const wood = st.c('#7a4f32');
  const gold = st.c(big ? '#ffd76a' : '#c9a24a');
  poly(ctx, [[-19, 16], [19, 16], [15, 21], [-15, 21]], 'rgba(4,8,22,.4)');
  // 箱身梯形
  form(ctx, [[-17, -2], [17, -2], [15, 14], [-15, 14]], wood, st.edge, 1.4);
  poly(ctx, [[-12, 4], [12, 4], [12, 6.5], [-12, 6.5]], gold);
  poly(ctx, [[-17, -2], [-12, -2], [-11, 14], [-15, 14]], gold);
  poly(ctx, [[17, -2], [12, -2], [11, 14], [15, 14]], gold);
  // 箱盖（开启则绕后沿上翻）
  ctx.save();
  if (opened) { ctx.translate(0, -2); ctx.rotate(-0.95); ctx.translate(0, 2); }
  form(ctx, [[-17, -2], [-14, -12], [14, -12], [17, -2]], st.c('#8f5d39'), st.edge, 1.4);
  poly(ctx, [[-14, -12], [-9, -12], [-10, -2], [-17, -2]], gold);
  poly(ctx, [[14, -12], [9, -12], [10, -2], [17, -2]], gold);
  if (big) {
    for (const x of [-7, 0, 7]) {
      poly(ctx, [[x, -11], [x + 2.4, -8], [x, -5], [x - 2.4, -8]], st.c('#7ce0ff'));
    }
  }
  ctx.restore();
  // 锁扣
  form(ctx, [[-5, -1], [5, -1], [3.5, 9], [-3.5, 9]], gold, st.edge, 1);
  joint(ctx, 0, 4, 1.7, '#3a2a12');
  spec(ctx, -1, 2, 0.8);
  if (big) {
    // 巨型：宝石镶嵌 + 光柱 + 星芒
    poly(ctx, [[0, 9], [3, 12], [0, 15], [-3, 12]], st.c('#7ce0ff'));
    const beam = ctx.createLinearGradient ? ctx.createLinearGradient(0, -40, 0, 0) : null;
    if (beam && typeof beam.addColorStop === 'function') {
      beam.addColorStop(0, 'rgba(140,220,255,0)');
      beam.addColorStop(1, 'rgba(190,240,255,.5)');
      poly(ctx, [[-6, -36], [6, -36], [16, 0], [-16, 0]], beam);
    }
    for (let i = 0; i < 3; i += 1) {
      star(ctx, -10 + i * 10, -16 + bob(t, i * 2, 520, 2), 2, st.c('#ffe38a'));
    }
  }
}

/**
 * 绘制宝箱：梯形箱体 + 金属包角 + 锁扣；巨型加宝石与光柱；开启后盖上翻。
 * @param {CanvasRenderingContext2D} ctx 画布上下文
 * @param {number} x 世界 X
 * @param {number} y 世界 Y
 * @param {number} size 基准尺寸
 * @param {boolean} big 是否巨型
 * @param {boolean} opened 是否开启
 * @param {number} time 时间戳（ms）
 */
export function drawChest(ctx, x, y, size, big, opened, time) {
  if (!ready(ctx)) return;
  const t = num(time);
  ctx.save();
  ctx.translate(num(x), num(y));
  ctx.scale(Math.max(0.2, num(size, 18)) / 20, Math.max(0.2, num(size, 18)) / 20);
  ctx.lineJoin = 'round';
  chestShape(ctx, { t, edge: '#3a2a19', c: (v) => v }, Boolean(opened), Boolean(big), t);
  ctx.restore();
}

/* ═════════════════ 盟友：牛伙伴 / 召唤物 ═════════════════ */

/** 牛伙伴：四足 + 牛头 + 角 + 尾，全部多边形剪影。 */
function allyCow(ctx, st) {
  const b = st.c('#f0a35c');
  const edge = '#6b4324';
  for (const x of [-9, -3, 4, 9]) {
    form(ctx, [[x - 2, 4], [x + 2, 4], [x + 1.5, 13], [x - 2, 13]], st.c('#d98f4c'), edge, 1);
  }
  line(ctx, [[-11, -3], [-17, -9 + bob(st.t, 0, 480, 2)], [-16, -2]], st.c('#d98f4c'), 2);
  poly(ctx, [[-17, -4], [-20, -5], [-17, -1]], b);
  form(ctx, [[-12, -4], [-9, -9], [7, -9], [12, -3], [11, 5], [-11, 5]], b, edge, 1.4);
  poly(ctx, [[-7, -7], [-3, -7], [-4, -3], [-8, -3]], st.c('#fff0d8'));
  poly(ctx, [[3, -6], [8, -6], [7, -2], [2, -2]], st.c('#fff0d8'));
  form(ctx, [[9, -9], [15, -10], [17, -4], [13, 0], [9, -1]], b, edge, 1.2);
  poly(ctx, [[11, -9], [10, -14], [14, -10]], st.c('#fff0d8'));
  poly(ctx, [[15, -9], [17, -14], [17, -8]], st.c('#fff0d8'));
  poly(ctx, [[13, -2], [16, -2], [15, 1], [12, 0]], st.c('#e8b98f'));
  eye(ctx, 13, -6, 1, '#3a2412');
  joint(ctx, 11, -1, 0.6, '#6b4324');
  joint(ctx, 15, -1, 0.6, '#6b4324');
}

/** 召唤物：三角头 + 梯形身的小型发光人形剪影。 */
function allySummon(ctx, st) {
  glow(ctx, 0, -1, 13, st.flash ? '#ffffff' : 'rgba(90,208,200,.55)', 0.45);
  form(ctx, [[-5, -2], [5, -2], [7, 10], [-7, 10]], st.c(st.base || '#5ad0c8'), '#14545a', 1.2);
  form(ctx, [[0, -13], [5, -5], [-5, -5]], st.c('#8ff0e8'), '#14545a', 1.1);
  poly(ctx, [[-6, 0], [-10, 6], [-6, 8]], st.c('#5ad0c8'));
  poly(ctx, [[6, 0], [10, 6], [6, 8]], st.c('#5ad0c8'));
  eye(ctx, 0, -7, 1.1, '#06202a');
}

/**
 * 绘制盟友。a.dead 时跳过；牛用四足剪影，其他为召唤物；
 * 血条为造型化条带（分段刻度），不是纯色矩形。
 * @param {CanvasRenderingContext2D} ctx 画布上下文
 * @param {{x:number,y:number,r:number,cow?:boolean,hp?:number,maxHp?:number,dead?:boolean}} a 盟友数据
 * @param {number} time 时间戳（ms）
 */
export function drawAlly(ctx, a, time) {
  if (!ready(ctx) || !a || typeof a !== 'object' || a.dead) return;
  const t = num(time);
  const rr = Math.max(3, num(a.r, 16));
  const cow = Boolean(a.cow);
  const st = { t, base: cow ? '#f0a35c' : '#5ad0c8', flash: false, c: (v) => v };
  ctx.save();
  ctx.translate(num(a.x), num(a.y));
  ctx.scale(rr / 16, rr / 16);
  ctx.lineJoin = 'round';
  if (cow) allyCow(ctx, st); else allySummon(ctx, st);

  // 造型化血条：黑底梯形 + 比例填充 + 分段刻度
  const maxHp = num(a.maxHp, 0);
  const hp = num(a.hp, 0);
  if (maxHp > 0 && hp > 0) {
    const ratio = Math.max(0, Math.min(1, hp / maxHp));
    const y = -16;
    poly(ctx, [[-12, y], [12, y], [11, y + 4], [-11, y + 4]], 'rgba(0,0,0,.65)');
    poly(ctx, [[-11, y + 0.6], [-11 + ratio * 22, y + 0.6], [-11 + ratio * 21, y + 3.4], [-11, y + 3.4]],
      cow ? '#f0a35c' : '#5ad0c8');
    for (let i = 1; i < 4; i += 1) {
      const x = -11 + (i / 4) * 22;
      line(ctx, [[x, y + 0.6], [x, y + 3.4]], 'rgba(255,255,255,.35)', 0.6);
    }
  }
  ctx.restore();
}
