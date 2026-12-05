'use strict';

/**
 * 星漫剧场 · 时间轴引擎与程序化分镜绘制。
 * 全部原生 Canvas 2D，零图片素材、零外部请求、零 Math.random（画面可复现）。
 */

import { seeded, mixHex, clamp } from './data.js';

/** 生成分镜时间轴：[{ startMs, endMs, frameIndex, durationMs }]。 */
export function frameTimeline(episode) {
  if (!episode || !Array.isArray(episode.frames)) return [];
  let acc = 0;
  return episode.frames.map((f, i) => {
    const startMs = acc;
    acc += f.durationMs;
    return { startMs, endMs: acc, frameIndex: i, durationMs: f.durationMs };
  });
}

/** 在时间轴上定位（越界安全 clamp）。 */
export function locateFrame(timeline, ms) {
  if (!timeline || !timeline.length) return null;
  const t = clamp(Number(ms) || 0, 0, timeline[timeline.length - 1].endMs);
  for (let i = 0; i < timeline.length; i += 1) {
    const s = timeline[i];
    if (t < s.endMs || i === timeline.length - 1) {
      return { ...s, progress: clamp((t - s.startMs) / s.durationMs, 0, 1), ms: t };
    }
  }
  return null;
}

/** 倍速换算：真实经过毫秒 → 剧内时间毫秒。 */
export function effectiveMs(realMs, speed) {
  const s = Number(speed) > 0 ? Number(speed) : 1;
  return Math.max(0, (Number(realMs) || 0) * clamp(s, 0.25, 4));
}

/** 毫秒 → mm:ss。 */
export function formatTime(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 弹幕布局（纯函数）。
 * @param {Array<{id:string,text:string,atMs:number,mode?:string,size?:number}>} list
 * @param {number} width 画布宽
 * @param {number} nowMs 当前剧内时间
 * @param {{speed?:number,lanes?:number,fontSize?:number,height?:number}} [opts]
 */
export function danmuLayout(list, width, nowMs, opts = {}) {
  const o = { speed: 110, lanes: 6, fontSize: 16, height: 360, ...opts };
  const now = Number(nowMs) || 0;
  const out = [];
  (Array.isArray(list) ? list : []).forEach((d, i) => {
    if (!d || typeof d.text !== 'string') return;
    const size = Number(d.size) > 0 ? Number(d.size) : o.fontSize;
    const mode = d.mode || 'scroll';
    const age = now - (Number(d.atMs) || 0);
    if (age < 0 || age > 30000) return;
    const textW = d.text.length * size * 0.92;
    const lane = i % Math.max(1, o.lanes);
    const laneH = Math.max(18, Math.floor(o.height / Math.max(1, o.lanes)));
    let x;
    if (mode === 'top' || mode === 'bottom') {
      // 固定位置显示 4 秒
      if (age > 4000) return;
      x = (width - textW) / 2;
    } else {
      x = width - (age / 1000) * o.speed - textW * 0.15;
      if (x + textW < 0) return;
    }
    const y = mode === 'bottom'
      ? o.height - (lane + 1) * laneH
      : 8 + lane * laneH;
    out.push({
      id: d.id || String(i), text: d.text, mode, size,
      x: Math.round(x), y: Math.max(0, Math.round(y)),
      alpha: clamp(1 - Math.abs(age - 1500) / 20000, 0.35, 1)
    });
  });
  return out;
}

/* ───────────────────────── Canvas 绘制原语 ───────────────────────── */

function poly(ctx, pts, fill, stroke, lw = 1) {
  if (!pts || pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}

function line(ctx, x1, y1, x2, y2, color, lw = 1) {
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
  ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.stroke();
}

function textWidth(ctx, s, size) {
  const m = ctx.measureText ? ctx.measureText(s) : null;
  return m && typeof m.width === 'number' && m.width > 0 ? m.width : s.length * size;
}

/** 场景专属几何层。 */
function drawScene(ctx, scene, w, h, p, rnd, o) {
  const light = o.theme === 'light';
  const ink = light ? 'rgba(30,40,70,.34)' : 'rgba(255,255,255,.24)';
  const glow = p.glow;
  const horizon = h * 0.62;

  if (scene === 'starfield') {
    for (let i = 0; i < 70; i += 1) {
      const x = rnd() * w, y = rnd() * horizon, s = 0.6 + rnd() * 1.8;
      ctx.globalAlpha = 0.25 + rnd() * 0.7;
      ctx.fillStyle = glow;
      ctx.fillRect(x, y, s, s);
    }
    ctx.globalAlpha = 1;
    // 轨道弧（用折线近似，避免大圆包裹）
    poly(ctx, [[-20, horizon + 30], [w * 0.24, h * 0.44], [w * 0.5, h * 0.40], [w * 0.78, h * 0.48], [w + 20, horizon + 46],
      [w + 20, horizon + 52], [w * 0.78, h * 0.52], [w * 0.5, h * 0.44], [w * 0.24, h * 0.48], [-20, horizon + 36]],
    'rgba(255,255,255,.06)', 'rgba(255,255,255,.16)', 1);
    // 远处多边形行星
    poly(ctx, [[w * 0.72, h * 0.16], [w * 0.79, h * 0.13], [w * 0.85, h * 0.17], [w * 0.86, h * 0.24],
      [w * 0.80, h * 0.28], [w * 0.73, h * 0.24]], mixHex(p.to, glow, 0.35), 'rgba(255,255,255,.22)', 1);
  } else if (scene === 'rain') {
    for (let i = 0; i < 90; i += 1) {
      const x = rnd() * (w + 60) - 30, y = rnd() * h, len = 12 + rnd() * 26;
      ctx.globalAlpha = 0.12 + rnd() * 0.3;
      line(ctx, x, y, x - len * 0.3, y + len, glow, 1);
    }
    ctx.globalAlpha = 1;
    // 湿地反光
    poly(ctx, [[0, h * 0.78], [w, h * 0.76], [w, h], [0, h]], mixHex(p.from, glow, 0.12));
    for (let i = 0; i < 8; i += 1) {
      const x = rnd() * w, y = h * (0.8 + rnd() * 0.18);
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = glow; ctx.fillRect(x, y, 26 + rnd() * 40, 1.5);
    }
    ctx.globalAlpha = 1;
    // 远处的伞（三角 + 弧柄）
    const ux = w * 0.78, uy = h * 0.60;
    poly(ctx, [[ux - 42, uy], [ux, uy - 26], [ux + 42, uy], [ux + 20, uy - 4], [ux, uy - 12], [ux - 20, uy - 4]],
      mixHex(p.to, glow, 0.4), 'rgba(255,255,255,.3)', 1);
    line(ctx, ux, uy, ux, uy + 52, 'rgba(255,255,255,.5)', 2);
  } else if (scene === 'hangar') {
    // 桁架
    for (let i = 0; i <= 6; i += 1) {
      const x = (w / 6) * i;
      line(ctx, x, 0, x, horizon + 20, 'rgba(255,255,255,.10)', 2);
    }
    for (let i = 0; i < 5; i += 1) {
      const y = (horizon / 5) * i;
      line(ctx, 0, y, w, y + 8, 'rgba(255,255,255,.08)', 2);
      line(ctx, 0, y, w, y + 44, 'rgba(255,255,255,.05)', 1);
    }
    // 机库门框
    poly(ctx, [[w * 0.20, h], [w * 0.20, h * 0.24], [w * 0.80, h * 0.24], [w * 0.80, h]],
      null, 'rgba(255,255,255,.16)', 3);
    // 齿轮（多边形）
    const gx = w * 0.16, gy = h * 0.36, gr = 46;
    const gp = [];
    for (let i = 0; i < 16; i += 1) {
      const a = (Math.PI * 2 * i) / 16, r = i % 2 ? gr : gr * 0.82;
      gp.push([gx + Math.cos(a) * r, gy + Math.sin(a) * r]);
    }
    poly(ctx, gp, 'rgba(255,255,255,.05)', mixHex(p.to, glow, 0.5), 1.5);
    for (let i = 0; i < 4; i += 1) {
      const y = h * (0.78 + i * 0.05);
      ctx.globalAlpha = 0.18; poly(ctx, [[0, y], [w * 0.1, y], [w * 0.06, y + 8], [0, y + 8]], glow);
    }
    ctx.globalAlpha = 1;
  } else if (scene === 'mountain') {
    for (let layer = 0; layer < 3; layer += 1) {
      const base = horizon + layer * h * 0.1;
      const pts = [[0, h], [0, base]];
      for (let i = 0; i <= 8; i += 1) {
        pts.push([(w / 8) * i, base - (0.35 + rnd() * 0.65) * h * (0.24 - layer * 0.04)]);
      }
      pts.push([w, h]);
      poly(ctx, pts, mixHex(p.from, glow, 0.06 + layer * 0.07));
    }
    // 云带
    for (let i = 0; i < 5; i += 1) {
      const y = h * (0.22 + rnd() * 0.3), x = rnd() * w;
      ctx.globalAlpha = 0.14;
      poly(ctx, [[x, y], [x + 60, y - 8], [x + 130, y - 6], [x + 190, y + 2], [x + 120, y + 8], [x + 40, y + 7]], glow);
    }
    ctx.globalAlpha = 1;
    // 月（多边形，不用圆）
    poly(ctx, [[w * 0.80, h * 0.12], [w * 0.84, h * 0.10], [w * 0.88, h * 0.13], [w * 0.88, h * 0.18],
      [w * 0.84, h * 0.21], [w * 0.80, h * 0.18]], glow);
  } else if (scene === 'deepsea') {
    // 光束
    for (let i = 0; i < 3; i += 1) {
      const x = w * (0.2 + i * 0.3);
      poly(ctx, [[x, 0], [x + 40, 0], [x + 190, h], [x - 80, h]], 'rgba(255,255,255,.045)');
    }
    // 气泡（局部小圆，允许）
    for (let i = 0; i < 26; i += 1) {
      const x = rnd() * w, y = rnd() * h, r = 1 + rnd() * 3;
      ctx.globalAlpha = 0.16 + rnd() * 0.3;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.strokeStyle = glow; ctx.lineWidth = 1; ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // 声呐波纹（弧线）
    for (let i = 0; i < 4; i += 1) {
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.52, 30 + i * 34, Math.PI * 1.15, Math.PI * 1.85);
      ctx.strokeStyle = `rgba(255,255,255,${0.18 - i * 0.035})`; ctx.lineWidth = 1.5; ctx.stroke();
    }
    // 水草
    for (let i = 0; i < 7; i += 1) {
      const x = rnd() * w;
      ctx.beginPath(); ctx.moveTo(x, h);
      ctx.quadraticCurveTo(x + 18, h * 0.82, x - 10, h * (0.68 + rnd() * 0.1));
      ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = 3; ctx.stroke();
    }
  } else if (scene === 'train') {
    // 车窗框
    poly(ctx, [[w * 0.10, h * 0.14], [w * 0.90, h * 0.14], [w * 0.90, h * 0.62], [w * 0.10, h * 0.62]],
      'rgba(255,255,255,.035)', 'rgba(255,255,255,.20)', 3);
    line(ctx, w * 0.5, h * 0.14, w * 0.5, h * 0.62, 'rgba(255,255,255,.16)', 3);
    // 窗外飞云
    for (let i = 0; i < 9; i += 1) {
      const x = rnd() * w, y = h * (0.2 + rnd() * 0.34);
      ctx.globalAlpha = 0.1 + rnd() * 0.16;
      poly(ctx, [[x, y], [x + 70, y - 10], [x + 150, y - 4], [x + 190, y + 8], [x + 60, y + 10]], glow);
    }
    ctx.globalAlpha = 1;
    // 电线杆与轨道
    for (let i = 0; i < 5; i += 1) {
      const x = (w / 4) * i + 20;
      line(ctx, x, h * 0.18, x, h * 0.60, 'rgba(255,255,255,.12)', 2);
    }
    for (let i = 0; i < 12; i += 1) {
      const y = h * (0.68 + i * 0.028);
      ctx.globalAlpha = 0.12; line(ctx, 0, y, w, y - i * 2, glow, 1.5);
    }
    ctx.globalAlpha = 1;
  } else if (scene === 'city') {
    // 楼宇剪影
    for (let i = 0; i < 14; i += 1) {
      const bw = w / 14 + 6, x = i * (w / 14) - 3;
      const bh = h * (0.18 + rnd() * 0.34), y = horizon + h * 0.16 - bh;
      poly(ctx, [[x, horizon + h * 0.2], [x, y], [x + bw, y], [x + bw, horizon + h * 0.2]],
        mixHex(p.from, '#000000', 0.18 + (i % 3) * 0.06));
      for (let r = 0; r < 4; r += 1) {
        for (let c = 0; c < 2; c += 1) {
          if (rnd() > 0.55) {
            ctx.globalAlpha = 0.25 + rnd() * 0.4;
            ctx.fillStyle = glow;
            ctx.fillRect(x + 6 + c * (bw / 2), y + 10 + r * 16, 4, 6);
          }
        }
      }
      ctx.globalAlpha = 1;
    }
    poly(ctx, [[0, horizon + h * 0.2], [w, horizon + h * 0.2], [w, h], [0, h]], mixHex(p.from, '#000000', 0.28));
  } else {
    // room：窗框 + 桌面 + 灯光
    poly(ctx, [[w * 0.56, h * 0.10], [w * 0.90, h * 0.10], [w * 0.90, h * 0.56], [w * 0.56, h * 0.56]],
      'rgba(255,255,255,.05)', 'rgba(255,255,255,.20)', 3);
    line(ctx, w * 0.73, h * 0.10, w * 0.73, h * 0.56, 'rgba(255,255,255,.16)', 2);
    line(ctx, w * 0.56, h * 0.33, w * 0.90, h * 0.33, 'rgba(255,255,255,.16)', 2);
    poly(ctx, [[w * 0.73, 0], [w * 0.80, 0], [w * 0.99, h * 0.72], [w * 0.52, h * 0.72]], 'rgba(255,255,255,.045)');
    poly(ctx, [[0, h * 0.76], [w, h * 0.74], [w, h], [0, h]], mixHex(p.from, '#000000', 0.22));
    line(ctx, 0, h * 0.76, w, h * 0.74, 'rgba(255,255,255,.20)', 2);
    // 桌上小物
    poly(ctx, [[w * 0.18, h * 0.72], [w * 0.24, h * 0.68], [w * 0.30, h * 0.72], [w * 0.30, h * 0.76], [w * 0.18, h * 0.76]],
      mixHex(p.to, glow, 0.3), 'rgba(255,255,255,.22)', 1);
  }

  // 通用氛围：顶部渐隐 + 底部压暗，增强层次
  const vg = ctx.createLinearGradient(0, 0, 0, h);
  vg.addColorStop(0, 'rgba(0,0,0,.22)');
  vg.addColorStop(0.45, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,.42)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, w, h);
  void ink;
}

/** 人物几何剪影（多边形，不用大圆包裹）。 */
function drawFigure(ctx, frame, w, h, p, o) {
  const rnd = seeded((frame.seed || 1) ^ 0x9e3779b9);
  const who = frame.who || '';
  const shift = (frame.index % 3 - 1) * w * 0.035;
  const cx = w * (who === '旁白' ? 0.34 : 0.68) + shift;
  const base = h * 0.86;
  const scale = h / 520;
  const tone = mixHex(p.from, '#000000', o.theme === 'light' ? 0.12 : 0.42);
  const edge = mixHex(p.to, p.glow, 0.55);
  const s = (v) => v * scale;

  // 身体（梯形肩 + 收腰）
  poly(ctx, [
    [cx - s(78), base], [cx - s(62), base - s(150)], [cx - s(38), base - s(184)],
    [cx + s(38), base - s(184)], [cx + s(62), base - s(150)], [cx + s(78), base]
  ], tone, edge, 1.4);
  // 头（六边形）
  const hy = base - s(184);
  poly(ctx, [
    [cx - s(30), hy - s(6)], [cx - s(22), hy - s(40)], [cx + s(22), hy - s(40)],
    [cx + s(30), hy - s(6)], [cx + s(18), hy + s(20)], [cx - s(18), hy + s(20)]
  ], mixHex(tone, p.glow, 0.12), edge, 1.4);
  // 发 / 饰（随角色变化的多边形）
  poly(ctx, [
    [cx - s(34), hy - s(30)], [cx - s(16) - rnd() * s(10), hy - s(56)],
    [cx + s(16) + rnd() * s(10), hy - s(52)], [cx + s(34), hy - s(30)],
    [cx + s(20), hy - s(38)], [cx - s(20), hy - s(38)]
  ], mixHex(p.from, '#000000', 0.3), null);
  // 轮廓光（肩线）
  line(ctx, cx - s(62), base - s(150), cx - s(38), base - s(184), edge, 2);
  line(ctx, cx + s(38), base - s(184), cx + s(62), base - s(150), edge, 2);
}

/** 字幕层。 */
function drawSubtitle(ctx, frame, w, h, p, o) {
  const size = Math.max(13, Math.round(h * 0.036)) * (o.subtitleScale || 1);
  const padX = Math.max(14, w * 0.03);
  const boxW = w - padX * 2;
  const maxW = boxW - 32;
  const lines = [];
  let cur = '';
  const text = String(frame.text || '');
  for (const ch of text) {
    if (textWidth(ctx, cur + ch, size) > maxW && cur) { lines.push(cur); cur = ch; }
    else cur += ch;
  }
  if (cur) lines.push(cur);
  const lineH = size * 1.5;
  const boxH = 30 + lines.length * lineH;
  const y = h - boxH - Math.max(16, h * 0.05);

  ctx.save();
  ctx.globalAlpha = 0.82;
  poly(ctx, [[padX, y], [padX + boxW, y], [padX + boxW, y + boxH], [padX, y + boxH]],
    o.theme === 'light' ? 'rgba(255,255,255,.86)' : 'rgba(8,10,24,.86)',
    mixHex(p.to, p.glow, 0.5), 1);
  ctx.globalAlpha = 1;
  // 角色名
  ctx.font = `600 ${Math.round(size * 0.78)}px system-ui, sans-serif`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillStyle = mixHex(p.glow, '#ffffff', 0.25);
  ctx.fillText(frame.who || '', padX + 16, y + 10);
  // 台词
  ctx.font = `${frame.narration ? 'italic ' : ''}${size}px system-ui, sans-serif`;
  ctx.fillStyle = o.theme === 'light' ? '#1a2036' : '#f2f5ff';
  lines.forEach((ln, i) => ctx.fillText(ln, padX + 16, y + 28 + i * lineH));
  ctx.restore();
}

/**
 * 绘制一个分镜。
 * @returns {boolean} 是否完成绘制（ctx / frame 无效时返回 false，不抛错）
 */
export function drawFrame(ctx, frame, w, h, opts = {}) {
  if (!ctx || !frame || !(w > 0) || !(h > 0)) return false;
  const o = {
    theme: 'dark', fade: 1, showSubtitle: true, subtitleScale: 1, ...opts
  };
  const p = frame.palette || { from: '#1b1b2f', to: '#4b3f7a', glow: '#ffd0e8' };
  const rnd = seeded(frame.seed || 1);

  ctx.save();
  ctx.globalAlpha = clamp(o.fade, 0, 1);
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, p.from);
  bg.addColorStop(1, p.to);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  drawScene(ctx, frame.scene, w, h, p, rnd, o);
  drawFigure(ctx, frame, w, h, p, o);

  // 局部光晕（径向，仅作为光照而非包裹实体的圆）
  const rg = ctx.createRadialGradient(w * 0.7, h * 0.3, 0, w * 0.7, h * 0.3, Math.max(w, h) * 0.5);
  rg.addColorStop(0, 'rgba(255,255,255,.10)');
  rg.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, w, h);

  if (o.showSubtitle) drawSubtitle(ctx, frame, w, h, p, o);
  ctx.restore();
  return true;
}
