'use strict';

/**
 * 《烬火纪元》程序美术：地形、角色、怪物、掉落与特效全部用 Canvas 2D 现画，
 * 不引用任何外部图片 / 字体 / 音频素材。
 */
(function (root) {
  const LG = root.LG = root.LG || {};

  /** 地图主题配色。 */
  const THEMES = Object.freeze({
    grass: { ground: '#2b4528', patch: '#36552f', deco: '#4f7d3f', deco2: '#6a9a4a', obstacle: 'tree', fog: 'rgba(20,40,20,0.35)' },
    cave: { ground: '#27232d', patch: '#332d3c', deco: '#4a4458', deco2: '#5c5670', obstacle: 'rock', fog: 'rgba(8,6,14,0.55)' },
    swamp: { ground: '#22362b', patch: '#2c4434', deco: '#3d5c45', deco2: '#5b8a5a', obstacle: 'reed', fog: 'rgba(40,70,50,0.35)' },
    lava: { ground: '#341c17', patch: '#45241d', deco: '#7a2e1e', deco2: '#ff6a3c', obstacle: 'rock', fog: 'rgba(120,30,10,0.28)' },
    snow: { ground: '#364457', patch: '#44546b', deco: '#cfdcec', deco2: '#eef5ff', obstacle: 'pine', fog: 'rgba(200,225,255,0.18)' },
    abyss: { ground: '#21183a', patch: '#2d2249', deco: '#4a347a', deco2: '#8a5cf0', obstacle: 'spire', fog: 'rgba(60,20,110,0.35)' },
    town: { ground: '#3a332c', patch: '#473f35', deco: '#5c5144', deco2: '#7d6f5c', obstacle: 'none', fog: 'rgba(60,40,20,0.12)' },
    citadel: { ground: '#382e24', patch: '#463a2c', deco: '#5e4d38', deco2: '#d6b56d', obstacle: 'wall', fog: 'rgba(90,60,20,0.18)' }
  });

  function theme(name) {
    return THEMES[name] || THEMES.grass;
  }

  /* ───────────────────────── 地形 ───────────────────────── */

  /** 绘制地面底色与世界坐标网格块（视口裁剪）。 */
  function drawGround(ctx, cam, world, th) {
    ctx.fillStyle = th.ground;
    ctx.fillRect(0, 0, cam.w, cam.h);
    const tile = 160;
    const x0 = Math.floor(cam.x / tile) * tile;
    const y0 = Math.floor(cam.y / tile) * tile;
    for (let wy = y0; wy < cam.y + cam.h + tile; wy += tile) {
      for (let wx = x0; wx < cam.x + cam.w + tile; wx += tile) {
        if (wx < 0 || wy < 0 || wx >= world.w || wy >= world.h) continue;
        const h = hash2(wx, wy);
        ctx.fillStyle = th.patch;
        ctx.globalAlpha = 0.25 + (h % 40) / 100;
        const px = wx - cam.x + (h % 60);
        const py = wy - cam.y + ((h >> 3) % 60);
        ctx.beginPath();
        ctx.ellipse(px, py, 40 + (h % 50), 26 + ((h >> 5) % 30), 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** 绘制地面点缀（草、石、雪等）。 */
  function drawDeco(ctx, cam, world, th) {
    const t = world.time;
    for (const d of world.decos) {
      const sx = d.x - cam.x;
      const sy = d.y - cam.y;
      if (sx < -30 || sy < -30 || sx > cam.w + 30 || sy > cam.h + 30) continue;
      ctx.globalAlpha = d.a;
      ctx.fillStyle = d.c ? th.deco2 : th.deco;
      if (d.k === 0) {
        ctx.beginPath();
        ctx.ellipse(sx, sy, d.r, d.r * 0.6, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (d.k === 1) {
        ctx.fillRect(sx - d.r * 0.4, sy - d.r, d.r * 0.8, d.r * 1.6);
      } else {
        ctx.beginPath();
        ctx.moveTo(sx, sy - d.r);
        ctx.lineTo(sx + d.r * 0.7, sy + d.r * 0.5);
        ctx.lineTo(sx - d.r * 0.7, sy + d.r * 0.5);
        ctx.closePath();
        ctx.fill();
      }
      // 熔岩 / 魔域的点缀带呼吸闪烁。
      if (d.c && d.glow) {
        ctx.globalAlpha = 0.18 + 0.12 * Math.sin(t * 2 + d.x);
        ctx.beginPath();
        ctx.arc(sx, sy, d.r * 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** 绘制障碍物（树 / 石 / 芦苇 / 尖塔 / 城墙）。 */
  function drawObstacle(ctx, cam, ob, th) {
    const sx = ob.x - cam.x;
    const sy = ob.y - cam.y;
    if (sx < -80 || sy < -80 || sx > cam.w + 80 || sy > cam.h + 80) return;
    const r = ob.r;
    ctx.save();
    ctx.translate(sx, sy);
    if (th.obstacle === 'tree' || th.obstacle === 'pine') {
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.beginPath();
      ctx.ellipse(0, r * 0.5, r * 0.9, r * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#5a4030';
      ctx.fillRect(-r * 0.14, -r * 0.2, r * 0.28, r * 0.7);
      ctx.fillStyle = th.obstacle === 'pine' ? '#3d6b5a' : '#3f7a3a';
      ctx.beginPath();
      ctx.arc(0, -r * 0.55, r * 0.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = th.obstacle === 'pine' ? '#e8f2ff' : '#4f9a45';
      ctx.beginPath();
      ctx.arc(-r * 0.2, -r * 0.75, r * 0.45, 0, Math.PI * 2);
      ctx.fill();
    } else if (th.obstacle === 'reed') {
      ctx.strokeStyle = '#6a9a5a';
      ctx.lineWidth = 2;
      for (let i = -2; i <= 2; i += 1) {
        ctx.beginPath();
        ctx.moveTo(i * 5, r * 0.4);
        ctx.quadraticCurveTo(i * 7, -r * 0.3, i * 9, -r * 0.9);
        ctx.stroke();
      }
      ctx.fillStyle = '#4f7a55';
      ctx.beginPath();
      ctx.ellipse(0, r * 0.45, r * 0.7, r * 0.25, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (th.obstacle === 'spire') {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(0, r * 0.5, r * 0.8, r * 0.3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#4a347a';
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.5);
      ctx.lineTo(r * 0.55, r * 0.5);
      ctx.lineTo(-r * 0.55, r * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#8a5cf0';
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.5);
      ctx.lineTo(r * 0.2, r * 0.3);
      ctx.lineTo(-r * 0.2, r * 0.3);
      ctx.closePath();
      ctx.fill();
    } else if (th.obstacle === 'wall') {
      ctx.fillStyle = '#5e4d38';
      ctx.fillRect(-r, -r * 0.9, r * 2, r * 1.8);
      ctx.strokeStyle = '#2a2118';
      ctx.lineWidth = 2;
      ctx.strokeRect(-r, -r * 0.9, r * 2, r * 1.8);
      ctx.fillStyle = '#7a664a';
      for (let i = -1; i <= 1; i += 1) ctx.fillRect(i * r * 0.6 - r * 0.2, -r * 1.15, r * 0.4, r * 0.3);
    } else {
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.beginPath();
      ctx.ellipse(0, r * 0.45, r * 0.9, r * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#5b5568';
      ctx.beginPath();
      ctx.moveTo(-r * 0.8, r * 0.4);
      ctx.lineTo(-r * 0.5, -r * 0.5);
      ctx.lineTo(r * 0.1, -r * 0.8);
      ctx.lineTo(r * 0.8, -r * 0.1);
      ctx.lineTo(r * 0.7, r * 0.45);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#77708a';
      ctx.beginPath();
      ctx.moveTo(-r * 0.4, -r * 0.45);
      ctx.lineTo(r * 0.1, -r * 0.75);
      ctx.lineTo(r * 0.3, -r * 0.2);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  /* ───────────────────────── 角色 ───────────────────────── */

  /**
   * 绘制人形角色。
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} o {x, y, color, accent, scale, face, walk, swing, weapon, dead}
   */
  function drawHumanoid(ctx, o) {
    const s = o.scale || 1;
    const bob = Math.sin((o.walk || 0) * 10) * 2;
    const face = o.face || 1;
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.scale(face * s, s);
    if (o.dead) ctx.globalAlpha = 0.45;
    // 影子
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.beginPath();
    ctx.ellipse(0, 16, 13, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    // 腿
    const legOff = Math.sin((o.walk || 0) * 10) * 4;
    ctx.fillStyle = '#2b2f3a';
    ctx.fillRect(-7, 6 + (legOff > 0 ? 0 : legOff * 0.4), 5, 10);
    ctx.fillRect(2, 6 + (legOff < 0 ? 0 : -legOff * 0.4), 5, 10);
    // 披风
    ctx.fillStyle = o.accent || '#ffffff';
    ctx.globalAlpha *= 0.75;
    ctx.beginPath();
    ctx.moveTo(-9, -8 + bob);
    ctx.lineTo(-14, 12);
    ctx.lineTo(-4, 9);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = o.dead ? 0.45 : 1;
    // 躯干
    ctx.fillStyle = o.color || '#ff7a59';
    roundRect(ctx, -9, -10 + bob, 18, 18, 5);
    ctx.fill();
    // 腰带
    ctx.fillStyle = '#1f232d';
    ctx.fillRect(-9, 2 + bob, 18, 3);
    // 头
    ctx.fillStyle = '#f2d2b0';
    ctx.beginPath();
    ctx.arc(0, -17 + bob, 7, 0, Math.PI * 2);
    ctx.fill();
    // 头发 / 头饰
    ctx.fillStyle = o.hair || '#3a2b22';
    ctx.beginPath();
    ctx.arc(0, -19 + bob, 7.4, Math.PI, Math.PI * 2);
    ctx.fill();
    // 手臂 + 武器
    const swing = o.swing || 0;
    ctx.save();
    ctx.translate(8, -6 + bob);
    ctx.rotate(-0.5 + swing * 1.9);
    ctx.fillStyle = o.color || '#ff7a59';
    ctx.fillRect(-2, 0, 4, 10);
    drawWeapon(ctx, o.weapon || 'sword', o.accent);
    ctx.restore();
    ctx.restore();
  }

  function drawWeapon(ctx, kind, accent) {
    if (kind === 'staff') {
      ctx.fillStyle = '#7a5a3a';
      ctx.fillRect(-1.5, -16, 3, 30);
      ctx.fillStyle = accent || '#b9e2ff';
      ctx.beginPath();
      ctx.arc(0, -18, 4.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'talisman') {
      ctx.fillStyle = '#7a5a3a';
      ctx.fillRect(-1.5, -12, 3, 24);
      ctx.fillStyle = '#ffe9a8';
      ctx.fillRect(-4, -18, 8, 10);
      ctx.fillStyle = '#c0392b';
      ctx.fillRect(-2, -16, 4, 2);
    } else {
      ctx.fillStyle = '#dfe6f2';
      ctx.beginPath();
      ctx.moveTo(-2, -22);
      ctx.lineTo(2, -22);
      ctx.lineTo(1.5, 6);
      ctx.lineTo(-1.5, 6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = accent || '#ffd166';
      ctx.fillRect(-5, 4, 10, 3);
    }
  }

  /** 玩家专属：脚下光环与朝向标记。 */
  function drawPlayer(ctx, p, t) {
    const cls = LG.DATA.CLASSES[p.cls];
    ctx.save();
    ctx.strokeStyle = cls.accent;
    ctx.globalAlpha = 0.35 + 0.15 * Math.sin(t * 3);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + 16, 20, 8, 0, 0, Math.PI * 2);
    ctx.stroke();
    // 1..5 阶只增加细弧数量，不改变碰撞、属性或 Canvas 布局。
    const rank = Math.max(1, Math.min(5, p.rank || 1));
    ctx.globalAlpha = 0.5;
    for (let i = 1; i < rank; i += 1) {
      ctx.beginPath();
      ctx.ellipse(p.x, p.y + 16, 20 + i * 2.5, 8 + i, 0, i * 0.7, i * 0.7 + 0.55);
      ctx.stroke();
    }
    ctx.restore();
    drawHumanoid(ctx, {
      x: p.x, y: p.y, color: cls.color, accent: cls.accent, face: p.face,
      walk: p.walk, swing: p.swing, weapon: p.weapon, dead: p.dead
    });
    // 增益光环
    if (p.buffs && p.buffs.length) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = p.buffs[0].color;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y - 4, 24 + Math.sin(t * 6) * 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** 召唤兽（战魂）。 */
  function drawSummon(ctx, s, t) {
    drawMonsterShape(ctx, {
      x: s.x, y: s.y, shape: s.kind === 'skeleton' ? 'undead' : 'beast', color: s.kind === 'skeleton' ? '#d9e7df' : '#7ff0c0', size: 0.9, face: s.face, t, hit: s.hit
    });
  }

  /* ───────────────────────── 怪物 ───────────────────────── */

  /**
   * 绘制怪物（按 shape 分型）。
   * @param {object} o {x, y, shape, color, size, face, t, hit}
   */
  function drawMonsterShape(ctx, o) {
    const s = o.size || 1;
    const t = o.t || 0;
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(0, 14 * s, 14 * s, 5 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.scale((o.face || 1) * s, s);
    if (o.hit) { ctx.translate(0, -2); ctx.globalAlpha = 0.9; }
    const c = o.color;
    const bob = Math.sin(t * 6 + o.x * 0.01) * 1.5;
    switch (o.shape) {
      case 'flyer': {
        const flap = Math.sin(t * 14) * 8;
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.moveTo(0, -6);
        ctx.lineTo(-20, -14 + flap);
        ctx.lineTo(-12, 4);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(0, -6);
        ctx.lineTo(20, -14 + flap);
        ctx.lineTo(12, 4);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(0, 0, 8, 10, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ff4d6a';
        ctx.fillRect(-4, -4, 2, 2);
        ctx.fillRect(2, -4, 2, 2);
        break;
      }
      case 'undead': {
        ctx.fillStyle = c;
        roundRect(ctx, -8, -10 + bob, 16, 18, 4);
        ctx.fill();
        ctx.fillStyle = '#f4f1e6';
        ctx.beginPath();
        ctx.arc(0, -16 + bob, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#1b1b1b';
        ctx.fillRect(-4, -17 + bob, 3, 3);
        ctx.fillRect(1, -17 + bob, 3, 3);
        ctx.fillStyle = '#8a8f9c';
        ctx.fillRect(9, -12 + bob, 3, 22);
        ctx.fillStyle = '#c9ced8';
        ctx.fillRect(-12, -8 + bob, 5, 14);
        break;
      }
      case 'insect': {
        ctx.strokeStyle = c;
        ctx.lineWidth = 2;
        for (let i = 0; i < 4; i += 1) {
          const off = Math.sin(t * 12 + i) * 2;
          ctx.beginPath();
          ctx.moveTo(-6, -4 + i * 3);
          ctx.lineTo(-18, -8 + i * 4 + off);
          ctx.moveTo(6, -4 + i * 3);
          ctx.lineTo(18, -8 + i * 4 - off);
          ctx.stroke();
        }
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.ellipse(0, 0, 10, 12, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ff4d6a';
        ctx.fillRect(-3, -10, 2, 2);
        ctx.fillRect(1, -10, 2, 2);
        break;
      }
      case 'golem': {
        ctx.fillStyle = c;
        roundRect(ctx, -14, -16 + bob * 0.5, 28, 28, 6);
        ctx.fill();
        ctx.fillStyle = shade(c, -0.25);
        ctx.fillRect(-16, -8, 6, 14);
        ctx.fillRect(10, -8, 6, 14);
        ctx.fillStyle = '#ffe08a';
        ctx.fillRect(-5, -10, 4, 3);
        ctx.fillRect(1, -10, 4, 3);
        break;
      }
      case 'caster': {
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.moveTo(0, -20 + bob);
        ctx.lineTo(11, 14);
        ctx.lineTo(-11, 14);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = shade(c, -0.3);
        ctx.beginPath();
        ctx.arc(0, -18 + bob, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff3c4';
        ctx.fillRect(-4, -19 + bob, 3, 2);
        ctx.fillRect(1, -19 + bob, 3, 2);
        ctx.strokeStyle = '#e8d9b0';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(12, 12);
        ctx.lineTo(12, -16 + bob);
        ctx.stroke();
        ctx.fillStyle = '#7ff0ff';
        ctx.beginPath();
        ctx.arc(12, -18 + bob, 3.5, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'dragon': {
        const wing = Math.sin(t * 8) * 6;
        ctx.fillStyle = shade(c, -0.2);
        ctx.beginPath();
        ctx.moveTo(-4, -6);
        ctx.lineTo(-26, -20 + wing);
        ctx.lineTo(-18, 6);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(4, -6);
        ctx.lineTo(26, -20 - wing);
        ctx.lineTo(18, 6);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.ellipse(0, 0, 12, 14, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(0, -16 + bob, 8, 7, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff08a';
        ctx.fillRect(-4, -18 + bob, 3, 3);
        ctx.fillRect(1, -18 + bob, 3, 3);
        break;
      }
      case 'demon': {
        const wing = Math.sin(t * 7) * 5;
        ctx.fillStyle = shade(c, -0.35);
        ctx.beginPath();
        ctx.moveTo(-6, -8);
        ctx.lineTo(-24, -18 + wing);
        ctx.lineTo(-14, 8);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(6, -8);
        ctx.lineTo(24, -18 - wing);
        ctx.lineTo(14, 8);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = c;
        roundRect(ctx, -11, -12 + bob, 22, 24, 6);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, -18 + bob, 7.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffd9a8';
        ctx.beginPath();
        ctx.moveTo(-6, -24 + bob);
        ctx.lineTo(-3, -31 + bob);
        ctx.lineTo(-1, -24 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(6, -24 + bob);
        ctx.lineTo(3, -31 + bob);
        ctx.lineTo(1, -24 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#fff08a';
        ctx.fillRect(-4, -19 + bob, 3, 2);
        ctx.fillRect(1, -19 + bob, 3, 2);
        break;
      }
      default: { // beast
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.ellipse(-2, 0 + bob * 0.4, 13, 9, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(10, -6 + bob * 0.4, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = shade(c, -0.3);
        ctx.fillRect(-10, 5, 4, 8);
        ctx.fillRect(-2, 6, 4, 8);
        ctx.fillRect(6, 5, 4, 8);
        ctx.beginPath();
        ctx.moveTo(-13, -2 + bob * 0.4);
        ctx.lineTo(-22, -8 + Math.sin(t * 9) * 3);
        ctx.lineTo(-13, 3);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#1b1b1b';
        ctx.fillRect(11, -8 + bob * 0.4, 2, 2);
        ctx.fillStyle = '#f4f1e6';
        ctx.fillRect(14, -3 + bob * 0.4, 3, 2);
        break;
      }
    }
    ctx.restore();
  }

  /** 怪物血条与名字。 */
  function drawMonsterBar(ctx, m, cam) {
    const st = m.st;
    const x = m.x - cam.x;
    const y = m.y - cam.y - 26 * st.size - 12;
    const w = st.boss ? 96 : 46;
    const h = st.boss ? 7 : 4;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(x - w / 2 - 1, y - 1, w + 2, h + 2);
    const ratio = clamp01(m.hp / m.maxHp);
    ctx.fillStyle = st.boss ? '#ff4d6a' : (ratio > 0.5 ? '#58d68d' : (ratio > 0.25 ? '#ffd166' : '#ff6b6b'));
    ctx.fillRect(x - w / 2, y, w * ratio, h);
    ctx.font = `${st.boss ? 12 : 10}px "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = st.boss ? '#ffd166' : 'rgba(255,255,255,0.82)';
    ctx.fillText(`${st.name} Lv.${st.lv}`, x, y - 4);
  }

  /* ───────────────────────── 掉落与 NPC ───────────────────────── */

  function drawDrop(ctx, d, cam, t) {
    const x = d.x - cam.x;
    const y = d.y - cam.y - Math.abs(Math.sin(t * 3 + d.x)) * 3;
    if (d.type === 'gold') {
      ctx.fillStyle = '#ffd166';
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#b8860b';
      ctx.fillRect(x - 1, y - 3, 2, 6);
      return;
    }
    if (d.type === 'material') {
      const mat = LG.DATA.MATERIALS[d.id];
      ctx.fillStyle = mat.color;
      ctx.beginPath();
      ctx.moveTo(x, y - 7);
      ctx.lineTo(x + 6, y);
      ctx.lineTo(x, y + 7);
      ctx.lineTo(x - 6, y);
      ctx.closePath();
      ctx.fill();
      return;
    }
    const q = LG.DATA.QUALITIES[d.item.quality];
    if (q.id >= 3) {
      // 高品质掉落：竖直光柱 + 呼吸描边，远处也能一眼看到
      ctx.save();
      const pulse = 0.5 + 0.5 * Math.sin(t * 4 + d.x);
      ctx.globalAlpha = 0.26 + 0.16 * pulse;
      const beam = ctx.createLinearGradient ? ctx.createLinearGradient(0, y - 58, 0, y + 6) : null;
      if (beam && beam.addColorStop) {
        beam.addColorStop(0, 'rgba(255,255,255,0)');
        beam.addColorStop(1, q.color);
        ctx.fillStyle = beam;
      } else {
        ctx.fillStyle = q.color;
      }
      ctx.fillRect(x - 5, y - 58, 10, 64);
      ctx.globalAlpha = 0.4 + 0.25 * pulse;
      ctx.strokeStyle = q.color;
      ctx.lineWidth = 3;
      ctx.strokeRect(x - 12, y - 12, 24, 24);
      ctx.restore();
    }
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(x - 9, y - 9, 18, 18);
    ctx.strokeStyle = q.color;
    ctx.lineWidth = 2;
    ctx.strokeRect(x - 9, y - 9, 18, 18);
    ctx.fillStyle = q.color;
    ctx.font = '10px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(q.name[0], x, y + 4);
  }

  function drawNpc(ctx, n, cam, t) {
    const x = n.x - cam.x;
    const y = n.y - cam.y;
    drawHumanoid(ctx, { x, y, color: n.color, accent: n.accent, weapon: n.weapon, walk: 0, swing: 0 });
    ctx.font = '11px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffe9a8';
    ctx.fillText(n.name, x, y - 34 - Math.sin(t * 2 + n.x) * 1.5);
  }

  /* ───────────────────────── 特效 ───────────────────────── */

  /**
   * 绘制特效。
   * @param {object} e {kind, x, y, r, color, t, dur, a, b}
   */
  function drawEffect(ctx, e, cam) {
    const k = clamp01(e.t / e.dur);
    const x = e.x - cam.x;
    const y = e.y - cam.y;
    ctx.save();
    ctx.globalAlpha = 1 - k;
    ctx.strokeStyle = e.color;
    ctx.fillStyle = e.color;
    if (e.kind === 'ring') {
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, e.r * (0.3 + 0.7 * k), 0, Math.PI * 2);
      ctx.stroke();
    } else if (e.kind === 'slash') {
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(x, y, e.r, -0.9 + k * 0.5, 0.9 - k * 0.2);
      ctx.stroke();
    } else if (e.kind === 'blast') {
      ctx.globalAlpha = (1 - k) * 0.55;
      ctx.beginPath();
      ctx.arc(x, y, e.r * (0.4 + 0.6 * k), 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1 - k;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, e.r * (0.6 + 0.4 * k), 0, Math.PI * 2);
      ctx.stroke();
    } else if (e.kind === 'bolt') {
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x, y - 120);
      ctx.lineTo(x - 10, y - 60);
      ctx.lineTo(x + 8, y - 30);
      ctx.lineTo(x, y);
      ctx.stroke();
    } else if (e.kind === 'plus') {
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x - 10, y);
      ctx.lineTo(x + 10, y);
      ctx.moveTo(x, y - 10);
      ctx.lineTo(x, y + 10);
      ctx.stroke();
    } else if (e.kind === 'poison') {
      ctx.globalAlpha = (1 - k) * 0.3;
      ctx.beginPath();
      ctx.arc(x, y, e.r, 0, Math.PI * 2);
      ctx.fill();
    } else if (e.kind === 'meteor') {
      const fall = 1 - k;
      ctx.beginPath();
      ctx.arc(x + fall * 40, y - fall * 160, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = (1 - k) * 0.5;
      ctx.beginPath();
      ctx.arc(x, y, e.r * k, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** 弹道（普攻远程 / 单体技能）。 */
  function drawProjectile(ctx, p, cam) {
    const x = p.x - cam.x;
    const y = p.y - cam.y;
    ctx.save();
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(x, y, p.size, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.3;
    ctx.beginPath();
    ctx.arc(x, y, p.size * 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** 浮动伤害 / 提示文字。 */
  function drawText(ctx, tx, cam) {
    const k = clamp01(tx.t / tx.dur);
    const x = tx.x - cam.x;
    const y = tx.y - cam.y - 18 - k * 26;
    // 刚冒出来时放大一下再回落，伤害/暴击更有打击感
    const pop = 1 + Math.max(0, 0.32 - tx.t) * 1.5;
    ctx.save();
    ctx.globalAlpha = 1 - k * k;
    ctx.font = `bold ${Math.round((tx.size || 13) * pop)}px "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.strokeText(tx.text, x, y);
    ctx.fillStyle = tx.color;
    ctx.fillText(tx.text, x, y);
    ctx.restore();
  }

  /* ───────────────────────── 小工具 ───────────────────────── */

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }

  /** 调整十六进制颜色明度。 */
  function shade(hex, amount) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const f = (v) => {
      const out = Math.round(v + (amount > 0 ? (255 - v) * amount : v * amount));
      return Math.max(0, Math.min(255, out));
    };
    const r = f((n >> 16) & 255);
    const g = f((n >> 8) & 255);
    const b = f(n & 255);
    return `rgb(${r},${g},${b})`;
  }

  /** 稳定的二维哈希（地形用，避免每帧随机）。 */
  function hash2(x, y) {
    let h = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
    h = (h ^ (h >>> 13)) * 1274126177;
    return Math.abs(h ^ (h >>> 16));
  }

  LG.art = Object.freeze({
    THEMES, theme, drawGround, drawDeco, drawObstacle, drawHumanoid, drawPlayer, drawSummon,
    drawMonsterShape, drawMonsterBar, drawDrop, drawNpc, drawEffect, drawProjectile, drawText,
    roundRect, shade, hash2, clamp01
  });
}(typeof self !== 'undefined' ? self : this));
