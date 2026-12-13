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
    abyss: { ground: '#2a2340', patch: '#373055', deco: '#5a4790', deco2: '#a77cf5', obstacle: 'spire', fog: 'rgba(70,30,120,0.2)' },
    town: { ground: '#1c2b27', patch: '#2b3d36', deco: '#466055', deco2: '#d6b56d', obstacle: 'none', fog: 'rgba(7,18,17,0.08)' },
    citadel: { ground: '#382e24', patch: '#463a2c', deco: '#5e4d38', deco2: '#d6b56d', obstacle: 'wall', fog: 'rgba(90,60,20,0.18)' },
    // —— 轮回十图：二转至十转主题，障碍形状复用已有绘制分支，保证双端渲染零新增依赖 ——
    ember: { ground: '#331610', patch: '#492016', deco: '#7a3520', deco2: '#ff8a4c', obstacle: 'rock', fog: 'rgba(150,50,20,0.3)' },
    frost: { ground: '#28394d', patch: '#354a62', deco: '#b9d2e8', deco2: '#eaf6ff', obstacle: 'pine', fog: 'rgba(200,225,255,0.22)' },
    storm: { ground: '#2e2747', patch: '#3c325c', deco: '#705eb0', deco2: '#d3b4ff', obstacle: 'spire', fog: 'rgba(120,80,220,0.18)' },
    blood: { ground: '#43202a', patch: '#582832', deco: '#913044', deco2: '#ff7086', obstacle: 'tree', fog: 'rgba(150,25,50,0.2)' },
    star: { ground: '#20294a', patch: '#2d3a60', deco: '#5a74a6', deco2: '#c2e4ff', obstacle: 'spire', fog: 'rgba(60,90,180,0.14)' },
    blight: { ground: '#283a22', patch: '#354e2c', deco: '#628345', deco2: '#b8f27a', obstacle: 'reed', fog: 'rgba(90,140,50,0.2)' },
    time: { ground: '#37332a', patch: '#484332', deco: '#7d6f49', deco2: '#ffe9a8', obstacle: 'wall', fog: 'rgba(180,150,70,0.16)' },
    void: { ground: '#1e1633', patch: '#2a1e42', deco: '#4d3873', deco2: '#c48ff5', obstacle: 'spire', fog: 'rgba(40,15,70,0.28)' },
    throne: { ground: '#332a17', patch: '#453a20', deco: '#8a7440', deco2: '#ffe08a', obstacle: 'wall', fog: 'rgba(220,180,90,0.26)' }
  });

  function theme(name) {
    return THEMES[name] || THEMES.grass;
  }

  /* ───────────────────────── 地形 ───────────────────────── */

  /** 主题化的地表细节：让每张地图的地面有材质感，而不是一张纯色平板。 */
  const STONE_THEMES = ['town', 'citadel', 'throne', 'time'];
  const SNOW_THEMES = ['snow', 'frost'];
  const LAVA_THEMES = ['lava', 'ember', 'blood'];
  const VOID_THEMES = ['abyss', 'star', 'storm', 'void'];

  /** 绘制地面底色、材质纹理与纵深光影（视口裁剪）。 */
  function drawGround(ctx, cam, world, th) {
    const t = world.time || 0;
    const themeName = (world.map && world.map.theme) || 'grass';
    const isStone = STONE_THEMES.indexOf(themeName) >= 0;
    const isSnow = SNOW_THEMES.indexOf(themeName) >= 0;
    const isLava = LAVA_THEMES.indexOf(themeName) >= 0;
    const isVoid = VOID_THEMES.indexOf(themeName) >= 0;

    // 底色：顶亮底暗的纵向渐变，配合轻微暖调，摆脱死板纯色。
    ctx.fillStyle = grad(ctx, 0, 0, 0, cam.h, [
      [0, shade(th.ground, 0.07)], [0.62, th.ground], [1, shade(th.ground, -0.13)]
    ]);
    ctx.fillRect(0, 0, cam.w, cam.h);

    const tile = 150;
    const x0 = Math.floor(cam.x / tile) * tile;
    const y0 = Math.floor(cam.y / tile) * tile;
    for (let wy = y0; wy < cam.y + cam.h + tile; wy += tile) {
      for (let wx = x0; wx < cam.x + cam.w + tile; wx += tile) {
        if (wx < 0 || wy < 0 || wx >= world.w || wy >= world.h) continue;
        const h = hash2(wx, wy);
        const px = wx - cam.x + (h % 38);
        const py = wy - cam.y + ((h >> 3) % 38);
        // 一层不规则地貌斑块：柔光 + 阴影双色，制造地表起伏。
        ctx.fillStyle = th.patch;
        ctx.globalAlpha = 0.24 + (h % 28) / 100;
        ctx.beginPath();
        ctx.ellipse(px, py, 62 + (h % 38), 34 + ((h >> 5) % 26), (h % 7) * 0.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = shade(th.patch, 0.14);
        ctx.globalAlpha = 0.1;
        ctx.beginPath();
        ctx.ellipse(px - 12, py - 10, 40 + (h % 24), 20 + ((h >> 9) % 14), 0.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = th.deco2;
        ctx.globalAlpha = 0.05 + ((h >> 7) % 5) / 100;
        ctx.beginPath();
        ctx.ellipse(px + 30, py - 14, 28 + (h % 18), 13 + ((h >> 9) % 12), 0.35, 0, Math.PI * 2);
        ctx.fill();

        // 按主题叠加材质纹理。
        if (isStone) {
          // 石板砖缝：横竖错缝排布，让城镇地面像真正铺过的石路。
          ctx.globalAlpha = 0.16;
          ctx.strokeStyle = th.deco2;
          ctx.lineWidth = 1;
          ctx.beginPath();
          const gx = wx - cam.x;
          const gy = wy - cam.y;
          ctx.moveTo(gx, gy + 52); ctx.lineTo(gx + tile, gy + 52);
          ctx.moveTo(gx + 74, gy); ctx.lineTo(gx + 74, gy + 52);
          ctx.moveTo(gx + 26, gy + 52); ctx.lineTo(gx + 26, gy + tile);
          ctx.stroke();
          ctx.globalAlpha = 0.08;
          ctx.fillStyle = '#000';
          ctx.fillRect(gx, gy + 53, tile, 2);
        } else if (isSnow) {
          ctx.globalAlpha = 0.22;
          ctx.fillStyle = th.deco2;
          for (let i = 0; i < 5; i += 1) {
            const gx = px + ((h >> (i + 2)) % 92) - 24;
            const gy = py + ((h >> (i + 5)) % 72);
            ctx.fillRect(gx, gy, 2, 2);
          }
        } else if (isLava) {
          ctx.globalAlpha = 0.2 + 0.12 * Math.sin(t * 2 + h);
          ctx.strokeStyle = th.deco2;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(px - 34, py);
          ctx.lineTo(px - 8, py + 11);
          ctx.lineTo(px + 16, py - 5);
          ctx.lineTo(px + 38, py + 6);
          ctx.stroke();
        } else if (isVoid) {
          ctx.globalAlpha = 0.16 + 0.08 * Math.sin(t * 1.6 + h);
          ctx.strokeStyle = th.deco2;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(px, py, 18 + (h % 16), 0.4, 2.4);
          ctx.stroke();
        } else {
          // 草簇 / 植被短线。
          ctx.globalAlpha = 0.18;
          ctx.strokeStyle = th.deco;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let i = 0; i < 3; i += 1) {
            const gx = px + ((h >> (i * 3)) % 74) - 22;
            const gy = py + ((h >> (i * 3 + 2)) % 52);
            ctx.moveTo(gx, gy);
            ctx.lineTo(gx + 1, gy - 7 - (h % 5));
          }
          ctx.stroke();
        }
      }
    }

    // 缓慢横移的斜向光束：让地表有呼吸感，但保持极低透明度不抢战斗主体。
    for (let i = 0; i < 3; i += 1) {
      const px = ((t * 18 + i * 460) % (cam.w + 700)) - 350;
      ctx.fillStyle = grad(ctx, px - 110, 0, px + 110, cam.h, [
        [0, 'rgba(255,255,255,0)'], [0.5, th.deco2], [1, 'rgba(255,255,255,0)']
      ]);
      ctx.globalAlpha = 0.025;
      poly(ctx, [[px - 80, 0], [px + 30, 0], [px + 180, cam.h], [px + 70, cam.h]]);
      ctx.fill();
    }

    // 边缘暗角：把视线收拢到画面中心，增强纵深与电影感。
    if (ctx.createRadialGradient) {
      ctx.globalAlpha = 1;
      ctx.fillStyle = radialGrad(ctx, cam.w / 2, cam.h / 2, Math.min(cam.w, cam.h) * 0.34, Math.max(cam.w, cam.h) * 0.75, [
        [0, 'rgba(0,0,0,0)'], [0.72, 'rgba(0,0,0,0)'], [1, th.fog]
      ]);
      ctx.fillRect(0, 0, cam.w, cam.h);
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
    // 漂浮微光：主题亮点化作缓慢上浮的尘埃，让画面有空气感。
    const motes = 16;
    for (let i = 0; i < motes; i += 1) {
      const mx = ((hash2(i, 7) % 1000) / 1000) * cam.w;
      const drift = ((t * (6 + (i % 5) * 2) + hash2(i, 11) % 1000) % 1000) / 1000;
      const my = cam.h - drift * cam.h - (hash2(i, 13) % 40);
      if (my < -10 || my > cam.h + 10) continue;
      const a = 0.12 + 0.16 * Math.sin(t * 2 + i);
      ctx.globalAlpha = Math.max(0.03, a);
      ctx.fillStyle = th.deco2;
      ctx.beginPath();
      ctx.arc(mx, my, 1 + (i % 3) * 0.5, 0, Math.PI * 2);
      ctx.fill();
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

  /* ───────────────────────── 科技主城与住宅 ───────────────────────── */

  /* ── 皇城砖石、飞檐、宫灯与圣坛的绘制部件 ── */

  /** 宫殿屋顶：重檐 + 飞檐翘角 + 琉璃瓦楞 + 正脊鸱吻。 */
  function drawPalaceRoof(ctx, x, y, w, roofH, style, t) {
    const eave = Math.max(12, w * 0.12);
    const peak = y - roofH;
    const tileColor = style === 'jade' ? ['#2b8f89', '#125455'] : (style === 'ink' ? ['#4a5266', '#20263a'] : ['#8a5a3a', '#4a2a1e']);
    // 屋面主体：左右翘角用二次曲线勾出上扬弧度。
    ctx.fillStyle = grad(ctx, x, peak, x + w, y, [[0, tileColor[0]], [0.55, shade(tileColor[0], -0.28)], [1, tileColor[1]]]);
    ctx.beginPath();
    ctx.moveTo(x - eave, y + 2);
    ctx.quadraticCurveTo(x - eave + 3, y - 12, x + w * 0.08, y - 14);
    ctx.lineTo(x + w * 0.5, peak);
    ctx.lineTo(x + w * 0.92, y - 14);
    ctx.quadraticCurveTo(x + w + eave - 3, y - 12, x + w + eave, y + 2);
    ctx.lineTo(x + w - 2, y + 6);
    ctx.lineTo(x + 2, y + 6);
    ctx.closePath();
    ctx.fill();
    // 檐口厚度暗面：给屋面下沿加一条渐暗带，形成伪 3D 屋瓦厚度。
    ctx.fillStyle = grad(ctx, x, y, x, y + 9, [[0, shade(tileColor[1], -0.1)], [1, 'rgba(0,0,0,0.55)']]);
    ctx.beginPath();
    ctx.moveTo(x - 9, y + 2);
    ctx.quadraticCurveTo(x + w * 0.5, y + 10, x + w + 9, y + 2);
    ctx.lineTo(x + w + 9, y + 8);
    ctx.quadraticCurveTo(x + w * 0.5, y + 16, x - 9, y + 8);
    ctx.closePath(); ctx.fill();
    // 飞檐下沿金边。
    ctx.strokeStyle = 'rgba(232,196,106,0.75)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x - eave, y + 2);
    ctx.quadraticCurveTo(x + w * 0.5, y - 16, x + w + eave, y + 2);
    ctx.stroke();
    // 瓦楞：从屋脊向檐口的放射细线。
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 8; i += 1) {
      const f = i / 8;
      const rx = x + w * f;
      const ey = y - 14 + Math.abs(f - 0.5) * 22;
      ctx.moveTo(x + w * 0.5, peak + 2);
      ctx.lineTo(rx, ey);
    }
    ctx.stroke();
    // 正脊 + 两端鸱吻。
    ctx.strokeStyle = '#e8c46a';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(x + w * 0.28, peak + 2); ctx.lineTo(x + w * 0.72, peak + 2); ctx.stroke();
    ctx.fillStyle = '#f2d98a';
    poly(ctx, [[x + w * 0.26, peak + 4], [x + w * 0.22, peak - 8], [x + w * 0.33, peak + 2]]); ctx.fill();
    poly(ctx, [[x + w * 0.74, peak + 4], [x + w * 0.78, peak - 8], [x + w * 0.67, peak + 2]]); ctx.fill();
  }

  /** 一盏悬宫灯：随风轻摆，暖光晕染。 */
  function drawPalaceLantern(ctx, x, y, t, phase) {
    const sway = Math.sin(t * 1.6 + phase) * 2.2;
    ctx.strokeStyle = '#e8c46a'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, y - 14); ctx.lineTo(x + sway, y - 6); ctx.stroke();
    ctx.save();
    ctx.globalAlpha = 0.28; ctx.fillStyle = '#ff9d4d';
    ctx.beginPath(); ctx.arc(x + sway, y + 3, 15, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#c0392b';
    roundRect(ctx, x + sway - 6, y - 5, 12, 16, 3); ctx.fill();
    ctx.fillStyle = '#ffdda0';
    ctx.fillRect(x + sway - 3, y - 3, 6, 12);
    ctx.fillStyle = '#e8c46a';
    ctx.fillRect(x + sway - 7, y - 6, 14, 2); ctx.fillRect(x + sway - 7, y + 11, 14, 2);
    ctx.strokeStyle = '#e8c46a'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x + sway, y + 13); ctx.lineTo(x + sway, y + 19); ctx.stroke();
  }

  /** 一根御道华灯柱：石座 + 朱柱 + 宫灯 + 金顶。 */
  function drawLampPost(ctx, x, y, t, phase) {
    ctx.fillStyle = '#3b4148'; ctx.fillRect(x - 7, y - 4, 14, 8);
    ctx.fillStyle = '#6d4a2e'; ctx.fillRect(x - 3, y - 46, 6, 44);
    ctx.fillStyle = '#e8c46a'; ctx.fillRect(x - 6, y - 48, 12, 3);
    drawPalaceLantern(ctx, x, y - 50, t, phase);
    ctx.fillStyle = 'rgba(255,190,110,0.14)';
    ctx.beginPath(); ctx.ellipse(x, y + 2, 22, 8, 0, 0, Math.PI * 2); ctx.fill();
  }

  /** 一面旌旗：旗杆 + 飘动的旗面 + 纹章。 */
  function drawBanner(ctx, x, y, t, phase, color) {
    const wave = Math.sin(t * 2 + phase) * 5;
    ctx.strokeStyle = '#caa15a'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - 92); ctx.stroke();
    ctx.fillStyle = '#e8c46a';
    ctx.beginPath(); ctx.arc(x, y - 94, 3.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y - 84);
    ctx.lineTo(x + 40 + wave, y - 78);
    ctx.lineTo(x + 34 + wave, y - 56);
    ctx.lineTo(x + 40 + wave, y - 36);
    ctx.lineTo(x, y - 44);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(232,196,106,0.85)'; ctx.lineWidth = 1.4; ctx.stroke();
    ctx.fillStyle = '#f2d98a'; ctx.font = 'bold 12px serif'; ctx.textAlign = 'center';
    ctx.fillText('烬', x + 20 + wave * 0.6, y - 54);
  }

  /** 中央天穹圣坛：多层圆台 + 悬浮晶体 + 脉动能量环。 */
  function drawSkywardAltar(ctx, cx, cy, t) {
    ctx.save();
    // 台阶式圆形基座。
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.ellipse(cx + 6, cy + 10, 68, 30, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#2b4a46';
    ctx.beginPath(); ctx.ellipse(cx, cy + 6, 62, 26, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#17302d';
    ctx.beginPath(); ctx.ellipse(cx, cy, 54, 22, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#e8c46a'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(cx, cy, 54, 22, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(101,217,208,0.55)'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.ellipse(cx, cy, 40, 16, 0, 0, Math.PI * 2); ctx.stroke();
    // 四方位小灯。
    for (let i = 0; i < 4; i += 1) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      const px = cx + Math.cos(a) * 48;
      const py = cy + Math.sin(a) * 20;
      ctx.fillStyle = '#caa15a'; ctx.fillRect(px - 2, py - 12, 4, 12);
      ctx.save(); ctx.globalAlpha = 0.5; ctx.fillStyle = '#65d9d0';
      ctx.beginPath(); ctx.arc(px, py - 14, 5, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }
    // 悬浮能量晶体与光柱。
    const bob = Math.sin(t * 1.8) * 5;
    const glow = 0.5 + 0.2 * Math.sin(t * 2.4);
    ctx.save();
    ctx.globalAlpha = 0.18 * glow;
    ctx.fillStyle = '#65d9d0';
    poly(ctx, [[cx - 22, cy], [cx, cy - 118 + bob], [cx + 22, cy]]); ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = glow; ctx.fillStyle = '#8ff0e6';
    ctx.beginPath(); ctx.arc(cx, cy - 52 + bob, 9, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#d8fffb';
    poly(ctx, [[cx, cy - 74 + bob], [cx + 7, cy - 50 + bob], [cx, cy - 30 + bob], [cx - 7, cy - 50 + bob]]); ctx.fill();
    // 脉动符文环。
    ctx.save();
    ctx.globalAlpha = 0.35 + 0.25 * Math.sin(t * 2);
    ctx.strokeStyle = '#65d9d0'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.ellipse(cx, cy - 30 + bob, 20, 8, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    ctx.restore();
  }

  /** 一段带垛口的城墙。 */
  function drawCityWall(ctx, x, y, len, horizontal, h) {
    ctx.fillStyle = '#4b4335';
    if (horizontal) ctx.fillRect(x, y - h, len, h + 14);
    else ctx.fillRect(x - h, y, h + 14, len);
    ctx.fillStyle = grad(ctx, x, y - h, x + (horizontal ? 0 : 20), y, [[0, '#6b5f45'], [1, '#383225']]);
    if (horizontal) ctx.fillRect(x, y - h, len, 8);
    else ctx.fillRect(x - h, y, 8, len);
    ctx.fillStyle = '#73664a';
    const step = 26;
    for (let p = 0; p < len; p += step) {
      if (horizontal) ctx.fillRect(x + p, y - h - 10, 16, 10);
      else ctx.fillRect(x - h - 10, y + p, 10, 16);
    }
    ctx.strokeStyle = 'rgba(20,16,10,0.5)'; ctx.lineWidth = 1;
    if (horizontal) { ctx.beginPath(); ctx.moveTo(x, y + 6); ctx.lineTo(x + len, y + 6); ctx.stroke(); }
    else { ctx.beginPath(); ctx.moveTo(x + 6, y); ctx.lineTo(x + 6, y + len); ctx.stroke(); }
  }

  /** 宏伟的城门楼。 */
  function drawGatehouse(ctx, x, y, facingSouth, t) {
    ctx.save();
    const w = 190;
    // 两侧城墙缺口已由调用方留出，这里画门洞与门楼。
    ctx.fillStyle = '#241c14';
    ctx.fillRect(x - w / 2, y - 78, w, 78);
    // 门洞。
    ctx.fillStyle = '#0d0a08';
    ctx.beginPath();
    ctx.moveTo(x - 30, y);
    ctx.lineTo(x - 30, y - 42);
    ctx.quadraticCurveTo(x, y - 68, x + 30, y - 42);
    ctx.lineTo(x + 30, y);
    ctx.closePath(); ctx.fill();
    // 门钉大门。
    ctx.fillStyle = '#5a2c22';
    ctx.fillRect(x - 26, y - 40, 52, 40);
    ctx.fillStyle = '#caa15a';
    for (let ry = 0; ry < 4; ry += 1) for (let rx = 0; rx < 4; rx += 1) {
      ctx.beginPath(); ctx.arc(x - 18 + rx * 12, y - 34 + ry * 10, 1.8, 0, Math.PI * 2); ctx.fill();
    }
    // 门楼屋顶。
    drawPalaceRoof(ctx, x - w / 2 - 8, y - 78, w + 16, 46, 'ink', t);
    // 匾额。
    ctx.fillStyle = '#1a120c'; roundRect(ctx, x - 34, y - 74, 68, 17, 2); ctx.fill();
    ctx.strokeStyle = '#e8c46a'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#f2d98a'; ctx.font = 'bold 12px "Microsoft YaHei", serif'; ctx.textAlign = 'center';
    ctx.fillText(facingSouth ? '烬火门' : '天阙门', x, y - 62);
    ctx.restore();
  }

  /** 程序化绘制整座皇城：城墙、御道、宫殿群、宫灯旌旗与中央圣坛。 */
  function drawCity(ctx, cam, world) {
    ctx.save();
    const t = world.time || 0;
    const sx = (wx) => wx - cam.x;
    const sy = (wy) => wy - cam.y;
    const scale = (cam.w > 1400) ? cam.w / 1400 : 1;

    // ── 远景：北侧天际的连绵山影，缓慢视差漂移 ──
    const drift = -(cam.x * 0.18) % 320;
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = '#16302c';
    ctx.beginPath();
    ctx.moveTo(0, sy(90));
    for (let i = -1; i < Math.ceil(cam.w / 160) + 2; i += 1) {
      const bx = i * 160 + drift;
      ctx.lineTo(bx, sy(90) - 54 - (hash2(i, 3) % 46));
      ctx.lineTo(bx + 80, sy(90) - 20 - (hash2(i, 9) % 30));
    }
    ctx.lineTo(cam.w, sy(90));
    ctx.closePath(); ctx.fill();
    ctx.restore();

    // ── 中轴御道与横街：青石铺装 + 金线镶边 + 中央纹章 ──
    const road = (x, y, w, h) => {
      if (x + w < -20 || y + h < -20 || x > cam.w + 20 || y > cam.h + 20) return;
      ctx.fillStyle = '#2a3c38'; ctx.fillRect(x, y, w, h);
      ctx.fillStyle = grad(ctx, x, y, x + w, y + h, [[0, 'rgba(255,255,255,0.04)'], [0.5, 'rgba(0,0,0,0)'], [1, 'rgba(0,0,0,0.12)']]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = 'rgba(232,196,106,0.35)'; ctx.lineWidth = 1.4;
      ctx.strokeRect(x + 4, y + 4, w - 8, h - 8);
    };
    road(sx(628), sy(120), 144, 880);   // 南北御道
    road(sx(96), sy(452), 1208, 96);    // 东西横街
    // 御道中央的金色引路与菱形纹章。
    ctx.strokeStyle = 'rgba(232,196,106,0.22)'; ctx.lineWidth = 2;
    ctx.setLineDash([18, 22]);
    ctx.beginPath(); ctx.moveTo(sx(700), sy(120)); ctx.lineTo(sx(700), sy(1000)); ctx.stroke();
    ctx.setLineDash([]);
    for (let wy = 200; wy < 1000; wy += 120) {
      const mx = sx(700), my = sy(wy);
      if (my < -20 || my > cam.h + 20) continue;
      ctx.strokeStyle = 'rgba(232,196,106,0.3)'; ctx.lineWidth = 1.2;
      poly(ctx, [[mx, my - 9], [mx + 9, my], [mx, my + 9], [mx - 9, my]]); ctx.stroke();
    }

    // ── 城墙与南北城门 ──
    drawCityWall(ctx, sx(0), sy(120), 1400, true, 66);       // 北墙
    drawCityWall(ctx, sx(0), sy(990), 600, true, 60);        // 南墙西段
    drawCityWall(ctx, sx(800), sy(990), 600, true, 60);      // 南墙东段
    drawCityWall(ctx, sx(90), sy(120), 870, false, 60);      // 西墙
    drawCityWall(ctx, sx(1310), sy(120), 870, false, 60);    // 东墙
    drawGatehouse(ctx, sx(700), sy(120), false, t);          // 北门·天阙
    drawGatehouse(ctx, sx(700), sy(990), true, t);           // 南门·烬火

    // ── 中央天穹圣坛（保留可交互坐标 700,500）──
    drawSkywardAltar(ctx, sx(700), sy(500), t);

    // ── 御道两侧的华灯柱与旌旗 ──
    for (let wy = 250; wy <= 900; wy += 130) {
      drawLampPost(ctx, sx(660), sy(wy), t, wy);
      drawLampPost(ctx, sx(740), sy(wy), t, wy + 3);
    }
    drawBanner(ctx, sx(604), sy(320), t, 0.4, '#8e2b2b');
    drawBanner(ctx, sx(796), sy(320), t, 2.1, '#1c5a57');
    drawBanner(ctx, sx(604), sy(660), t, 1.3, '#1c5a57');
    drawBanner(ctx, sx(796), sy(660), t, 3.0, '#8e2b2b');

    // ── 宫殿建筑群：按 y 排序，近者后画 ──
    const buildings = world.buildings.slice().sort((a, b) => a.y - b.y);
    for (const b of buildings) {
      const x = sx(b.x); const y = sy(b.y); const z = b.z || 130;
      if (x + b.w < -90 || y + b.h < -90 || x > cam.w + 90 || y - z - 60 > cam.h + 90) continue;
      const bw = b.w;
      const roofStyle = b.kind === 'blade' ? 'jade' : (b.kind === 'twin' ? 'ink' : 'amber');
      const layers = b.kind === 'blade' ? 3 : (b.kind === 'twin' ? 2 : 1);

      // 落地阴影与多层台基。
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath(); ctx.ellipse(x + bw / 2 + 8, y + b.h, bw * 0.62, 18, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#5a5347'; ctx.fillRect(x - 10, y + b.h - 12, bw + 20, 18);
      ctx.fillStyle = '#72694f'; ctx.fillRect(x - 8, y + b.h - 16, bw + 16, 6);
      // 台阶。
      ctx.fillStyle = '#8a7d5c';
      for (let s = 0; s < 3; s += 1) ctx.fillRect(x + bw / 2 - 24 + s * 3, y + b.h - 10 + s * 6, 48 - s * 6, 6);

      // 墙体（朱红 / 玄青渐变）。
      const wallTop = y - z;
      const depth = Math.max(10, bw * 0.1); // 侧向厚度，制造伪 3D 盒体感。
      // 侧面暗面：向右上偏移的平行四边形，比正面暗，形成体积。
      ctx.fillStyle = grad(ctx, x + bw, wallTop, x + bw + depth, y + b.h, [
        [0, b.kind === 'ink' ? '#1b2130' : '#4a1d16'],
        [1, '#120a07']
      ]);
      ctx.beginPath();
      ctx.moveTo(x + bw, wallTop);
      ctx.lineTo(x + bw + depth, wallTop - depth * 0.42);
      ctx.lineTo(x + bw + depth, y + b.h - 12 - depth * 0.42);
      ctx.lineTo(x + bw, y + b.h - 12);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1; ctx.stroke();
      // 正面。
      ctx.fillStyle = grad(ctx, x, wallTop, x + bw, y + b.h, [
        [0, b.kind === 'ink' ? '#333b4c' : '#7d332a'],
        [0.5, b.kind === 'ink' ? '#262c3c' : '#5c241e'],
        [1, '#241610']
      ]);
      ctx.fillRect(x, wallTop, bw, z + b.h - 12);
      // 朱红立柱与金箍。
      const colGap = Math.max(28, bw / 4);
      for (let cx = x + 8; cx <= x + bw - 8; cx += colGap) {
        ctx.fillStyle = '#8f3328'; ctx.fillRect(cx - 3, wallTop + 6, 6, z + b.h - 26);
        ctx.fillStyle = '#caa15a'; ctx.fillRect(cx - 4, wallTop + 6, 8, 3); ctx.fillRect(cx - 4, y + b.h - 24, 8, 3);
      }
      // 窗棂：暖光格窗。
      ctx.fillStyle = 'rgba(255,214,140,0.5)';
      for (let wy = wallTop + 24; wy < y + b.h - 34; wy += 34) {
        for (let wx = x + 14; wx < x + bw - 16; wx += 26) ctx.fillRect(wx, wy, 12, 9);
      }
      ctx.strokeStyle = 'rgba(232,196,106,0.4)'; ctx.lineWidth = 1;
      ctx.strokeRect(x, wallTop, bw, z + b.h - 12);

      // 重檐屋顶，逐层收窄。
      for (let L = 0; L < layers; L += 1) {
        const inset = L * bw * 0.13;
        const eaveY = wallTop + 12 + L * (z / (layers + 1)) * 0.9;
        const roofW = bw - inset * 2 + 18;
        const roofH = 30 + (b.kind === 'blade' ? 12 : 0);
        drawPalaceRoof(ctx, x + inset - 9, eaveY, roofW, roofH, roofStyle, t + L);
      }
      // 门口双灯。
      if (b.kind !== 'blade') {
        drawPalaceLantern(ctx, x + bw * 0.32, y + b.h - 30, t, b.x);
        drawPalaceLantern(ctx, x + bw * 0.68, y + b.h - 30, t, b.x + 1);
      }
      // 匾额（建筑名）。
      ctx.fillStyle = '#17100b';
      roundRect(ctx, x + bw / 2 - 30, wallTop + 16, 60, 16, 2); ctx.fill();
      ctx.strokeStyle = '#e8c46a'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#f2d98a'; ctx.font = '10px "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(b.name, x + bw / 2, wallTop + 28);
    }

    // ── 前景：飘落的余烬花瓣，为皇城添生气 ──
    ctx.save();
    for (let i = 0; i < 18; i += 1) {
      const fx = ((hash2(i, 21) % 1300) / 1300) * cam.w;
      const fall = ((t * (12 + (i % 4) * 4) + (hash2(i, 31) % 800)) % 800) / 800;
      const fy = fall * (cam.h + 40) - 20;
      ctx.globalAlpha = 0.25 + 0.35 * Math.sin(t + i);
      ctx.fillStyle = i % 3 === 0 ? '#f2d98a' : '#ff9d6b';
      ctx.beginPath();
      ctx.ellipse(fx + Math.sin(t * 1.3 + i) * 8, fy, 2.2, 1.2, t + i, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    ctx.restore();
  }

  /** 住宅内绘制一件装饰：全部程序绘制，购买后摆放即刻可见。 */
  function drawDecorItem(ctx, d, x, y, t) {
    const c = d.color;
    const glow = ctx.createRadialGradient ? ctx.createRadialGradient(x, y, 2, x, y, 46) : null;
    if (glow && glow.addColorStop) {
      glow.addColorStop(0, c); glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save(); ctx.globalAlpha = 0.12; ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(x, y, 46, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }
    ctx.save();
    switch (d.icon) {
      case 'lamp': {
        ctx.fillStyle = '#6b5433'; ctx.fillRect(x - 2, y, 4, 44);
        ctx.fillStyle = '#3a2d1c'; ctx.fillRect(x - 12, y + 42, 24, 4);
        ctx.fillStyle = '#ffe9a8'; ctx.globalAlpha = 0.9;
        ctx.beginPath(); ctx.moveTo(x - 13, y - 18); ctx.lineTo(x + 13, y - 18); ctx.lineTo(x + 8, y + 2); ctx.lineTo(x - 8, y + 2); ctx.closePath(); ctx.fill();
        ctx.globalAlpha = 1; ctx.strokeStyle = '#d6b56d'; ctx.lineWidth = 1.4; ctx.stroke();
        break;
      }
      case 'rug': {
        ctx.fillStyle = shade(c, -0.25);
        ctx.beginPath(); ctx.ellipse(x, y, 68, 26, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = c; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(x, y, 58, 20, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.ellipse(x, y, 30, 10, 0, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case 'plant': {
        ctx.fillStyle = '#5a402d'; ctx.fillRect(x - 14, y + 12, 28, 20);
        ctx.strokeStyle = '#3f7a4a'; ctx.lineWidth = 3;
        for (let i = -2; i <= 2; i += 1) {
          ctx.beginPath(); ctx.moveTo(x, y + 12); ctx.quadraticCurveTo(x + i * 8, y - 6, x + i * 12, y - 22 + Math.abs(i) * 3); ctx.stroke();
        }
        ctx.fillStyle = c;
        for (let i = -2; i <= 2; i += 1) { ctx.beginPath(); ctx.ellipse(x + i * 12, y - 22 + Math.abs(i) * 3, 6, 3, i * 0.3, 0, Math.PI * 2); ctx.fill(); }
        break;
      }
      case 'shelf': {
        ctx.fillStyle = '#4a3624'; ctx.fillRect(x - 36, y - 34, 72, 68);
        ctx.fillStyle = '#2c2018'; ctx.fillRect(x - 32, y - 30, 64, 60);
        for (let row = 0; row < 3; row += 1) {
          ctx.fillStyle = '#5a402d'; ctx.fillRect(x - 32, y - 12 + row * 20, 64, 3);
          for (let i = 0; i < 6; i += 1) {
            ctx.fillStyle = ['#c95b5b', '#5b8ac9', '#c9a85b', '#7bb98a', '#9a6bc9'][(i + row) % 5];
            ctx.fillRect(x - 29 + i * 10, y - 26 + row * 20, 7, 14);
          }
        }
        break;
      }
      case 'sofa': {
        ctx.fillStyle = shade(c, -0.2); ctx.fillRect(x - 42, y - 6, 84, 30);
        ctx.fillStyle = c; ctx.fillRect(x - 42, y - 20, 84, 18);
        ctx.fillStyle = shade(c, 0.18); ctx.fillRect(x - 38, y - 16, 32, 12); ctx.fillRect(x + 6, y - 16, 32, 12);
        ctx.fillStyle = '#3a2d1c'; ctx.fillRect(x - 38, y + 24, 6, 6); ctx.fillRect(x + 32, y + 24, 6, 6);
        break;
      }
      case 'window': {
        ctx.fillStyle = '#0b1830'; ctx.fillRect(x - 40, y - 50, 80, 94);
        ctx.fillStyle = 'rgba(90,140,220,0.35)'; ctx.fillRect(x - 37, y - 47, 74, 88);
        ctx.fillStyle = '#e8f2ff';
        for (let i = 0; i < 8; i += 1) { const sx = x - 32 + ((i * 29) % 66); const sy = y - 42 + ((i * 17) % 72); ctx.globalAlpha = 0.4 + 0.5 * Math.abs(Math.sin(t + i)); ctx.beginPath(); ctx.arc(sx, sy, 1, 0, Math.PI * 2); ctx.fill(); }
        ctx.globalAlpha = 1; ctx.strokeStyle = '#d6b56d'; ctx.lineWidth = 2; ctx.strokeRect(x - 40, y - 50, 80, 94);
        ctx.beginPath(); ctx.moveTo(x, y - 50); ctx.lineTo(x, y + 44); ctx.moveTo(x - 40, y - 3); ctx.lineTo(x + 40, y - 3); ctx.stroke();
        break;
      }
      case 'fountain': {
        ctx.fillStyle = '#3a4a52'; ctx.beginPath(); ctx.ellipse(x, y + 18, 34, 13, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(101,217,208,0.4)'; ctx.beginPath(); ctx.ellipse(x, y + 16, 28, 9, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#6b7f88'; ctx.fillRect(x - 4, y - 12, 8, 28);
        ctx.strokeStyle = c; ctx.lineWidth = 2;
        for (let i = 0; i < 3; i += 1) {
          const a = t * 2 + i * 2.1;
          ctx.beginPath(); ctx.moveTo(x, y - 12); ctx.quadraticCurveTo(x + Math.cos(a) * 18, y - 26, x + Math.cos(a) * 26, y + 12); ctx.stroke();
        }
        break;
      }
      case 'piano': {
        ctx.fillStyle = '#2a1c14'; ctx.fillRect(x - 46, y - 18, 92, 34);
        ctx.fillStyle = '#3a2518'; ctx.fillRect(x - 46, y - 30, 92, 16);
        ctx.fillStyle = '#e8e5d8'; ctx.fillRect(x - 40, y - 10, 80, 16);
        ctx.fillStyle = '#181818';
        for (let i = 0; i < 11; i += 1) ctx.fillRect(x - 37 + i * 7, y - 10, 3, 10);
        ctx.strokeStyle = '#ffe9a8'; ctx.lineWidth = 1; ctx.strokeRect(x - 46, y - 30, 92, 46);
        break;
      }
      case 'trophy': {
        ctx.fillStyle = '#3a2d1c'; ctx.fillRect(x - 44, y - 40, 88, 76);
        ctx.fillStyle = 'rgba(255,209,102,0.14)'; ctx.fillRect(x - 40, y - 36, 80, 68);
        for (let i = 0; i < 6; i += 1) {
          const bx = x - 32 + (i % 3) * 30; const by = y - 24 + Math.floor(i / 3) * 32;
          ctx.fillStyle = c; ctx.globalAlpha = 0.6 + 0.35 * Math.sin(t * 3 + i);
          ctx.beginPath(); ctx.arc(bx, by, 7, 0, Math.PI * 2); ctx.fill();
          ctx.globalAlpha = 1; ctx.strokeStyle = '#d6b56d'; ctx.stroke();
        }
        break;
      }
      case 'hologram': {
        ctx.fillStyle = '#1a1c26'; ctx.fillRect(x - 6, y + 16, 12, 16);
        ctx.strokeStyle = c; ctx.lineWidth = 1.4; ctx.globalAlpha = 0.8;
        for (let r = 0; r < 3; r += 1) {
          ctx.beginPath(); ctx.ellipse(x, y - 8, 18 + r * 10, 7 + r * 4, 0, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.globalAlpha = 1;
        for (let i = 0; i < 7; i += 1) {
          const a = i * 0.9 + t * 0.5; const bx = x + Math.cos(a) * (12 + i * 2); const by = y - 8 + Math.sin(a) * (5 + i);
          ctx.fillStyle = c; ctx.fillRect(bx, by - 10 - (i % 3) * 5, 4, 10 + (i % 3) * 5);
        }
        break;
      }
      default: {
        ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  }

  function drawHome(ctx, cam, world) {
    const id = world.homeId; const w = world.w; const h = world.h;
    const t = world.time || 0;
    const state = world.homeState || {};
    const decor = state.decor || {};
    const placed = decor.placed && decor.placed[id] || {};
    const LIVE = root.LG && root.LG.LIVE;
    const decorById = (did) => LIVE && LIVE.HOME_DECOR ? LIVE.HOME_DECOR.find((d) => d.id === did) : null;
    ctx.save();
    // 地板铺满整个可视区：竖屏下镜头比房间宽时，不会出现「半屏纯黑 + 金框裁切」。
    const floor = ctx.createLinearGradient ? ctx.createLinearGradient(0, 0, cam.w, cam.h) : null;
    if (floor && floor.addColorStop) {
      floor.addColorStop(0, '#1b2d28'); floor.addColorStop(0.5, '#243a31'); floor.addColorStop(1, '#172722');
      ctx.fillStyle = floor;
    } else ctx.fillStyle = '#24342f';
    ctx.fillRect(0, 0, cam.w, cam.h);
    // 地板木纹 / 瓷砖缝：铺满整个可视区（含竖屏上下超出房间的部分），消除「中间一条」的割裂感。
    ctx.strokeStyle = 'rgba(214,181,109,0.07)'; ctx.lineWidth = 1;
    const gx0 = Math.floor(cam.x / 78) * 78;
    for (let gx = gx0; gx <= cam.x + cam.w + 78; gx += 78) { ctx.beginPath(); ctx.moveTo(gx - cam.x, 0); ctx.lineTo(gx - cam.x, cam.h); ctx.stroke(); }
    const gy0 = Math.floor(cam.y / 78) * 78;
    for (let gy = gy0; gy <= cam.y + cam.h + 78; gy += 78) { ctx.beginPath(); ctx.moveTo(0, gy - cam.y); ctx.lineTo(cam.w, gy - cam.y); ctx.stroke(); }
    // 常驻氛围层：即使没买家具，也有中心光池、地毯纹章与四角暗角，房间不再像空盒子。
    const roomCx = w / 2 - cam.x, roomCy = h / 2 - cam.y;
    if (ctx.createRadialGradient) {
      const pool = ctx.createRadialGradient(roomCx, roomCy, 20, roomCx, roomCy, 420);
      pool.addColorStop(0, 'rgba(255,214,150,0.10)'); pool.addColorStop(0.6, 'rgba(168,85,247,0.05)'); pool.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = pool; ctx.fillRect(0, 0, cam.w, cam.h);
    }
    // 中心地毯纹章（常驻，低强度）。
    ctx.save();
    ctx.translate(roomCx, roomCy + 40);
    ctx.strokeStyle = 'rgba(214,181,109,0.16)'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.ellipse(0, 0, 150, 58, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(0, 0, 128, 47, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(168,85,247,0.14)';
    for (let k = 0; k < 8; k += 1) {
      const a = k * Math.PI / 4;
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * 128, Math.sin(a) * 47); ctx.lineTo(Math.cos(a) * 150, Math.sin(a) * 58); ctx.stroke();
    }
    ctx.restore();
    // 墙面压边：竖屏镜头下这条线不该变成突兀的「金框」，改为低强度内沿。
    ctx.strokeStyle = 'rgba(214,181,109,0.28)'; ctx.lineWidth = 2; ctx.strokeRect(70 - cam.x, 60 - cam.y, w - 140, h - 120);
    // 墙面：带竖向渐变与底部踢脚线。
    const wall = (x, y, rw, rh) => {
      const g = ctx.createLinearGradient ? ctx.createLinearGradient(x - cam.x, y - cam.y, x - cam.x, y + rh - cam.y) : null;
      if (g && g.addColorStop) { g.addColorStop(0, '#1a2f2b'); g.addColorStop(1, '#0c1514'); ctx.fillStyle = g; }
      else ctx.fillStyle = '#101d1a';
      ctx.fillRect(x - cam.x, y - cam.y, rw, rh);
      ctx.strokeStyle = 'rgba(101,217,208,0.25)'; ctx.lineWidth = 1; ctx.strokeRect(x - cam.x, y - cam.y, rw, rh);
      ctx.fillStyle = 'rgba(214,181,109,0.5)'; ctx.fillRect(x - cam.x, y + rh - 6 - cam.y, rw, 6);
    };
    if (id === 'apartment') {
      wall(520, 90, 12, 540); wall(540, 410, 350, 12);
    } else if (id === 'mansion') {
      wall(390, 90, 12, 540); wall(700, 90, 12, 540); wall(90, 410, 900, 12);
    } else {
      wall(330, 90, 12, 540); wall(760, 90, 12, 540); wall(90, 260, 880, 12); wall(90, 500, 880, 12);
      ctx.fillStyle = 'rgba(101,217,208,0.06)'; ctx.fillRect(380 - cam.x, 300 - cam.y, 330, 160);
      ctx.strokeStyle = '#65d9d0'; ctx.beginPath(); ctx.ellipse(545 - cam.x, 380 - cam.y, 75, 34, 0, 0, Math.PI * 2); ctx.stroke();
    }
    // 常驻墙面装饰：壁灯 + 挂画 + 顶部吊灯光晕，让空房间有生活气息与暖色焦点。
    const wallDeco = (wx, wy) => {
      const x = wx - cam.x, y = wy - cam.y;
      // 挂画：金框 + 抽象山河。
      ctx.fillStyle = '#d6b56d'; ctx.fillRect(x - 34, y - 30, 68, 52);
      ctx.fillStyle = '#101d1a'; ctx.fillRect(x - 30, y - 26, 60, 44);
      ctx.fillStyle = 'rgba(101,217,208,0.22)';
      ctx.beginPath(); ctx.moveTo(x - 28, y + 16); ctx.lineTo(x - 8, y - 14); ctx.lineTo(x + 4, y + 4); ctx.lineTo(x + 16, y - 18); ctx.lineTo(x + 28, y + 16); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,214,150,0.3)'; ctx.beginPath(); ctx.arc(x + 16, y - 20, 5, 0, Math.PI * 2); ctx.fill();
      // 壁灯：灯柱 + 呼吸暖光。
      const ly = y + 74;
      ctx.fillStyle = '#8a6d3f'; ctx.fillRect(x - 2, ly - 4, 4, 22);
      if (ctx.createRadialGradient) {
        const lg = ctx.createRadialGradient(x, ly - 8, 1, x, ly - 8, 40);
        lg.addColorStop(0, 'rgba(255,214,150,0.5)'); lg.addColorStop(1, 'rgba(255,214,150,0)');
        ctx.save(); ctx.globalAlpha = 0.5 + 0.16 * Math.sin(t * 2);
        ctx.fillStyle = lg; ctx.beginPath(); ctx.arc(x, ly - 8, 40, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      }
      ctx.fillStyle = '#ffe9a8'; ctx.beginPath(); ctx.arc(x, ly - 8, 5, 0, Math.PI * 2); ctx.fill();
    };
    wallDeco(200, 150); wallDeco(940, 150);
    // 顶部吊灯：从画面上方垂下的暖光锥，给房间一个中心光源。
    const chCx = w / 2 - cam.x;
    ctx.save();
    const cone = ctx.createLinearGradient ? ctx.createLinearGradient(chCx, 60 - cam.y, chCx, 360 - cam.y) : null;
    if (cone && cone.addColorStop) {
      cone.addColorStop(0, 'rgba(255,214,150,0.13)'); cone.addColorStop(1, 'rgba(255,214,150,0)');
      ctx.fillStyle = cone;
      ctx.beginPath(); ctx.moveTo(chCx - 16, 62 - cam.y); ctx.lineTo(chCx + 16, 62 - cam.y);
      ctx.lineTo(chCx + 150, 360 - cam.y); ctx.lineTo(chCx - 150, 360 - cam.y); ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = 'rgba(214,181,109,0.7)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(chCx, 60 - cam.y); ctx.lineTo(chCx, 118 - cam.y); ctx.stroke();
    ctx.fillStyle = '#3a2d1c'; ctx.beginPath(); ctx.moveTo(chCx - 20, 130 - cam.y); ctx.lineTo(chCx + 20, 130 - cam.y); ctx.lineTo(chCx + 12, 150 - cam.y); ctx.lineTo(chCx - 12, 150 - cam.y); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffe9a8'; ctx.beginPath(); ctx.arc(chCx, 152 - cam.y, 6, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    // 生息床铺：床架、床褥、枕头与持续呼吸的光晕锚点。
    ctx.fillStyle = '#3a2d1c'; ctx.fillRect(184 - cam.x, 174 - cam.y, 162, 100);
    ctx.fillStyle = '#e8e5d8'; ctx.fillRect(190 - cam.x, 180 - cam.y, 150, 88);
    ctx.fillStyle = '#b9c7d6'; ctx.fillRect(194 - cam.x, 184 - cam.y, 142, 46);
    ctx.fillStyle = '#f6f2e6'; ctx.fillRect(198 - cam.x, 188 - cam.y, 46, 20); ctx.fillRect(284 - cam.x, 188 - cam.y, 46, 20);
    ctx.strokeStyle = '#65d9d0'; ctx.lineWidth = 2; ctx.globalAlpha = 0.6 + 0.3 * Math.sin(t * 3);
    ctx.beginPath(); ctx.ellipse(265 - cam.x, 228 - cam.y, 52, 22, 0, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillStyle = '#a7b5ae'; ctx.font = '12px "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center'; ctx.fillText('生息床铺', 265 - cam.x, 292 - cam.y);
    // 装备架 / 神器展台。
    const racks = state.racks && state.racks[id] || {}; const displays = state.displays && state.displays[id] || {};
    const count = id === 'apartment' ? 2 : id === 'mansion' ? 4 : 8; const dc = id === 'apartment' ? 1 : id === 'mansion' ? 3 : 6;
    // 空展位也画出线稿轮廓，玩家一眼知道这是「可摆放的展位」，而不是没加载出来的黑框。
    const slotIcon = (sx, sy, sw, sh, kind, active) => {
      const cx = sx + sw / 2;
      ctx.save();
      ctx.strokeStyle = active ? (kind === 'rack' ? '#e8e5d8' : '#b9e2ff') : 'rgba(214,181,109,0.38)';
      ctx.lineWidth = active ? 2 : 1.2;
      if (kind === 'rack') {
        ctx.beginPath();
        ctx.moveTo(cx, sy + 8); ctx.lineTo(cx + 5, sy + 15); ctx.lineTo(cx + 5, sy + sh - 18);
        ctx.lineTo(cx - 5, sy + sh - 18); ctx.lineTo(cx - 5, sy + 15); ctx.closePath();
        ctx.moveTo(cx - 9, sy + sh - 22); ctx.lineTo(cx + 9, sy + sh - 22);
        ctx.moveTo(cx, sy + sh - 18); ctx.lineTo(cx, sy + sh - 6);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(cx, sy + 9); ctx.lineTo(sx + sw - 8, sy + sh / 2);
        ctx.lineTo(cx, sy + sh - 9); ctx.lineTo(sx + 8, sy + sh / 2); ctx.closePath();
        ctx.stroke();
      }
      ctx.restore();
    };
    for (let i = 0; i < count; i += 1) {
      const x = 690 + (i % 4) * 62; const y = 170 + Math.floor(i / 4) * 86;
      const sx = x - cam.x; const sy = y - cam.y;
      ctx.fillStyle = racks[i] ? '#22332c' : '#182521'; ctx.fillRect(sx, sy, 44, 58);
      ctx.strokeStyle = racks[i] ? '#d6b56d' : '#41534d'; ctx.strokeRect(sx, sy, 44, 58);
      slotIcon(sx, sy, 44, 58, 'rack', Boolean(racks[i]));
    }
    for (let i = 0; i < dc; i += 1) {
      const x = 650 + i * 58; const y = 550;
      const sx = x - cam.x; const sy = y - cam.y;
      ctx.fillStyle = displays[i] ? 'rgba(101,217,208,0.18)' : '#182521'; ctx.fillRect(sx, sy, 42, 54);
      ctx.strokeStyle = displays[i] ? '#65d9d0' : '#41534d'; ctx.strokeRect(sx, sy, 42, 54);
      slotIcon(sx, sy, 42, 54, 'display', Boolean(displays[i]));
      if (displays[i]) { ctx.fillStyle = '#b9e2ff'; ctx.beginPath(); ctx.arc(sx + 21, sy + 20, 6, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.fillStyle = '#a7b5ae'; ctx.fillText('装备架 / 神器展台', 800 - cam.x, 632 - cam.y);
    // 购买的装饰按展位真实落位：文案层对每种造型都有独立绘制。
    const spots = {
      rug: [420, 560], lamp: [340, 210], plant: [880, 300], shelf: [1090, 210],
      sofa: [430, 250], window: [250, 530], fountain: [580, 330], piano: [860, 590],
      trophy: [1050, 560], hologram: [720, 420]
    };
    for (const slot of Object.keys(placed)) {
      const d = decorById(placed[slot]); if (!d || !spots[slot]) continue;
      drawDecorItem(ctx, d, spots[slot][0] - cam.x, spots[slot][1] - cam.y, t);
    }
    ctx.restore();
  }

  /* ───────────────────────── 角色 ───────────────────────── */

  /* ───────────────────────── 通用绘制小工具 ───────────────────────── */

  /** 线性渐变；不支持渐变的内核回退为末端纯色。 */
  function grad(ctx, x0, y0, x1, y1, stops) {
    const g = ctx.createLinearGradient ? ctx.createLinearGradient(x0, y0, x1, y1) : null;
    if (!g || !g.addColorStop) return stops[stops.length - 1][1];
    for (const stop of stops) g.addColorStop(stop[0], stop[1]);
    return g;
  }

  /** 径向渐变；用于光晕、宝石与皮肤。 */
  function radialGrad(ctx, x, y, r0, r1, stops) {
    const g = ctx.createRadialGradient ? ctx.createRadialGradient(x, y, r0, x, y, r1) : null;
    if (!g || !g.addColorStop) return stops[stops.length - 1][1];
    for (const stop of stops) g.addColorStop(stop[0], stop[1]);
    return g;
  }

  /** 多边形路径。 */
  function poly(ctx, pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
  }

  /** 柔光点。 */
  function softGlow(ctx, x, y, r, color, alpha) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** 发光眼睛。 */
  function glowEye(ctx, x, y, color, r) {
    softGlow(ctx, x, y, r * 3, color, 0.22);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r * 0.72, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(x - r * 0.25, y - r * 0.2, Math.max(0.5, r * 0.28), 0, Math.PI * 2);
    ctx.fill();
  }

  /** 星芒 / 符文尖角。 */
  function starShape(ctx, x, y, spikes, outer, inner, rot) {
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i += 1) {
      const a = rot + i * Math.PI / spikes;
      const r = i % 2 === 0 ? outer : inner;
      const px = x + Math.cos(a) * r;
      const py = y + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  /* ───────────────────────── 角色 ───────────────────────── */

  /** 时装配色：新时装按 id 直接改变身体、披风与辉光，避免「买了看不见」。 */
  const FASHION_TINT = Object.freeze({
    'dark-armor': '#171022', 'star-armor': '#243159', 'demon-armor': '#3a1020',
    'dark-wings': '#2a1046', 'star-wings': '#2a3d86', 'demon-wings': '#5c0e24',
    'night-blade': '#c084fc', 'star-scepter': '#b9e2ff', 'demon-scythe': '#ff3d6e',
    'frost-crown': '#b9e2ff', 'star-crown': '#e8f4ff', 'demon-horns': '#ff6b7a',
    'ember-cloak': '#8e2323', 'star-cloak': '#4a63b8', 'demon-cloak': '#6c1226'
  });
  const FASHION_GLOW = Object.freeze({
    'star-armor': '#8ab4ff', 'star-wings': '#b9e2ff', 'star-scepter': '#dff3ff', 'star-crown': '#ffe9a8', 'star-cloak': '#9fd4ff',
    'demon-armor': '#ff3d6e', 'demon-wings': '#ff6b7a', 'demon-scythe': '#ff3d6e', 'demon-horns': '#ff8a5c', 'demon-cloak': '#ff3d6e'
  });

  /**
   * 绘制人形角色：职业化盔甲、分层披风、发光眼与武器高光。
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} o {x, y, color, accent, scale, face, walk, swing, weapon, dead, cls, fashion}
   */
  function drawHumanoid(ctx, o) {
    const s = o.scale || 1;
    const bob = Math.sin((o.walk || 0) * 10) * 1.6;
    const face = o.face || 1;
    const fashion = o.fashion || {};
    const cls = o.cls || 'warrior';
    const armorDark = fashion.armor === 'dark-armor' || fashion.armor === 'demon-armor';
    const body = FASHION_TINT[fashion.armor] || (o.color || '#ff7a59');
    const fashionGlow = FASHION_GLOW[fashion.armor] || FASHION_GLOW[fashion.wings] || FASHION_GLOW[fashion.weapon] || FASHION_GLOW[fashion.head] || FASHION_GLOW[fashion.cloak];
    const accent = fashionGlow || o.accent || '#ffd166';
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.scale(face * s, s);
    if (o.dead) ctx.globalAlpha = 0.42;

    // 地面投影：外散 + 中心实。
    ctx.fillStyle = radialGrad(ctx, 0, 16, 1, 16, [
      [0, 'rgba(0,0,0,0.46)'], [1, 'rgba(0,0,0,0)']
    ]);
    ctx.beginPath();
    ctx.ellipse(0, 16, 17, 6.5, 0, 0, Math.PI * 2);
    ctx.fill();

    // 时装之翼：羽片分层，黑天神 / 星轨 / 裂渊三色各自成型。
    const wingStyle = { 'dark-wings': ['#2a1046', '#120a1c', '#050308', '#7c3aed', 'rgba(192,132,252,0.45)'], 'star-wings': ['#3b56ad', '#1b2a63', '#0b1330', '#b9e2ff', 'rgba(185,226,255,0.55)'], 'demon-wings': ['#7d1530', '#3a0a17', '#120208', '#ff3d6e', 'rgba(255,61,110,0.55)'] }[fashion.wings];
    if (wingStyle) {
      for (const dir of [-1, 1]) {
        ctx.save();
        ctx.scale(dir, 1);
        ctx.fillStyle = grad(ctx, 6, -28 + bob, 38, 10 + bob, [
          [0, wingStyle[0]], [0.55, wingStyle[1]], [1, wingStyle[2]]
        ]);
        ctx.strokeStyle = wingStyle[3];
        ctx.lineWidth = 1;
        poly(ctx, [
          [6, -10 + bob], [20, -32 + bob], [40, -18 + bob], [34, -16 + bob],
          [38, -3 + bob], [28, -6 + bob], [26, 10 + bob], [18, -2 + bob], [10, 8 + bob]
        ]);
        ctx.fill(); ctx.stroke();
        ctx.strokeStyle = wingStyle[4];
        ctx.lineWidth = 0.8;
        for (let i = 0; i < 4; i += 1) {
          ctx.beginPath();
          ctx.moveTo(9, -8 + bob);
          ctx.lineTo(30 + i * 2, -18 + i * 7 + bob);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    const sway = Math.sin((o.walk || 0) * 8 + 1) * 2.2;
    // 披风：外层渐变、内褶与金边。
    const cloakColor = FASHION_TINT[fashion.cloak] || (o.accent || '#ffffff');
    ctx.save();
    ctx.globalAlpha *= 0.88;
    ctx.fillStyle = grad(ctx, -10, -10 + bob, -12 + sway, 14, [
      [0, shade(cloakColor, 0.18)], [0.55, cloakColor], [1, shade(cloakColor, -0.55)]
    ]);
    poly(ctx, [
      [-9, -9 + bob], [-17, 3 + bob], [-15 + sway, 14], [-9 + sway, 11],
      [-4 + sway * 0.6, 13], [-3, 0 + bob]
    ]);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,225,160,0.45)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(-9, -7 + bob);
    ctx.quadraticCurveTo(-14, 3, -12 + sway, 12);
    ctx.stroke();
    ctx.restore();

    // 双腿：护胫 + 靴子，走动时错步。
    const leg = Math.sin((o.walk || 0) * 10) * 4;
    for (const side of [-1, 1]) {
      const off = side < 0 ? Math.max(0, leg) : Math.max(0, -leg);
      const x = side < 0 ? -7 : 2;
      ctx.fillStyle = grad(ctx, x, 6, x + 5, 17, [
        [0, '#3b4250'], [1, '#171b24']
      ]);
      ctx.fillRect(x, 6 - off * 0.25, 5, 10);
      ctx.fillStyle = '#0d1016';
      ctx.fillRect(x - 1, 14 - off * 0.3, 7, 3.2);
      ctx.fillStyle = 'rgba(255,255,255,0.2)';
      ctx.fillRect(x + 0.6, 6 - off * 0.25, 1, 7);
    }

    // 躯干：立体渐变 + 黑边 + 胸甲。
    ctx.fillStyle = grad(ctx, 0, -11 + bob, 0, 9 + bob, [
      [0, shade(body, 0.35)], [0.45, body], [1, shade(body, -0.42)]
    ]);
    roundRect(ctx, -9.5, -10 + bob, 19, 18, 5);
    ctx.fill();
    ctx.strokeStyle = 'rgba(5,7,12,0.7)';
    ctx.lineWidth = 1;
    ctx.stroke();
    // 胸甲分片：金属高光带 + 甲片分缝，让小尺寸角色也有立体质感。
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(-6, -9 + bob, 3.6, 8);
    ctx.fillStyle = 'rgba(0,0,0,0.14)';
    ctx.fillRect(2, -9 + bob, 3, 8);
    // 胸甲 V 形结构与宝石。
    ctx.strokeStyle = armorDark ? '#a855f7' : 'rgba(255,236,190,0.62)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-7, -7 + bob); ctx.lineTo(0, -1 + bob); ctx.lineTo(7, -7 + bob);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,240,205,0.3)'; ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(-8, -4 + bob); ctx.lineTo(0, 1 + bob); ctx.lineTo(8, -4 + bob);
    ctx.stroke();
    ctx.fillStyle = armorDark ? '#c084fc' : accent;
    starShape(ctx, 0, -1 + bob, 4, 2.6, 1, 0);
    ctx.fill();
    // 腰带。
    ctx.fillStyle = '#151821';
    ctx.fillRect(-9.5, 3 + bob, 19, 3.4);
    ctx.fillStyle = accent;
    ctx.fillRect(-1.6, 2.6 + bob, 3.2, 4);

    // 肩甲：战士更厚重，法师偏轻，道士带符纹。
    const shoulder = armorDark ? '#241735' : shade(body, -0.22);
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 1);
      ctx.fillStyle = grad(ctx, 4, -14 + bob, 13, -6 + bob, [
        [0, shade(shoulder, 0.35)], [1, shade(shoulder, -0.35)]
      ]);
      poly(ctx, [[4, -12 + bob], [10, -14 + bob], [13, -9 + bob], [10, -6 + bob], [4, -7 + bob]]);
      ctx.fill();
      ctx.strokeStyle = armorDark ? '#7c3aed' : 'rgba(255,230,180,0.5)';
      ctx.lineWidth = 0.8; ctx.stroke();
      // 肩甲高光弧线。
      ctx.strokeStyle = 'rgba(255,255,255,0.3)'; ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(5.5, -11 + bob); ctx.quadraticCurveTo(9, -13 + bob, 12, -10 + bob); ctx.stroke();
      if (cls === 'warrior' && !armorDark) {
        ctx.fillStyle = accent;
        poly(ctx, [[9, -14 + bob], [12, -19 + bob], [12, -12 + bob]]);
        ctx.fill();
      }
      ctx.restore();
    }

    // 头部：脸部、眼睛、发盔。
    ctx.fillStyle = radialGrad(ctx, -2, -19 + bob, 1, 9, [
      [0, '#ffe8cf'], [1, '#d9ac86']
    ]);
    ctx.beginPath();
    ctx.arc(0, -17 + bob, 7.2, 0, Math.PI * 2);
    ctx.fill();
    // 面部阴影让侧脸有体积。
    ctx.fillStyle = 'rgba(30,18,12,0.2)';
    ctx.beginPath();
    ctx.ellipse(face * 3.2, -16 + bob, 3.4, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    glowEye(ctx, face * 1.6, -18 + bob, armorDark ? '#c084fc' : '#20232e', 1.1);
    glowEye(ctx, face * 4.4, -18 + bob, armorDark ? '#c084fc' : '#20232e', 1.1);
    // 眉与鼻梁：强化侧脸立体感。
    ctx.strokeStyle = 'rgba(50,32,22,0.7)'; ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.moveTo(face * 0.8, -20.4 + bob); ctx.lineTo(face * 2.6, -20 + bob);
    ctx.moveTo(face * 3.6, -20 + bob); ctx.lineTo(face * 5.4, -20.4 + bob); ctx.stroke();
    ctx.strokeStyle = 'rgba(150,95,60,0.55)'; ctx.lineWidth = 0.6;
    ctx.beginPath(); ctx.moveTo(face * 3.1, -17.6 + bob); ctx.lineTo(face * 2.9, -15.6 + bob); ctx.stroke();
    ctx.fillStyle = 'rgba(255,110,110,0.3)';
    ctx.beginPath(); ctx.arc(face * 4.6, -14 + bob, 1.5, 0, Math.PI * 2); ctx.fill();

    const hair = armorDark ? '#1a1230' : (o.hair || '#35251d');
    ctx.fillStyle = grad(ctx, 0, -27 + bob, 0, -15 + bob, [
      [0, shade(hair, 0.32)], [1, shade(hair, -0.35)]
    ]);
    ctx.beginPath();
    ctx.arc(0, -19 + bob, 7.6, Math.PI, Math.PI * 2);
    ctx.fill();
    if (cls === 'warrior') {
      ctx.fillStyle = shade(body, 0.1);
      poly(ctx, [[-7, -22 + bob], [-2, -30 + bob], [0, -23 + bob], [3, -30 + bob], [8, -22 + bob]]);
      ctx.fill();
      ctx.fillStyle = accent;
      ctx.fillRect(-1, -27 + bob, 2, 5);
    } else if (cls === 'mage') {
      ctx.fillStyle = shade(body, -0.15);
      poly(ctx, [[-6, -22 + bob], [0, -33 + bob], [7, -22 + bob]]);
      ctx.fill();
      softGlow(ctx, 0, -30 + bob, 2, accent, 0.8);
    } else {
      ctx.fillStyle = hair;
      ctx.beginPath(); ctx.ellipse(0, -25 + bob, 3, 4, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = accent;
      ctx.fillRect(-2.5, -22 + bob, 5, 1.4);
    }
    if (armorDark) {
      ctx.fillStyle = '#a855f7';
      ctx.fillRect(-4, -22 + bob, 8, 1.8);
      ctx.fillStyle = '#6d28d9';
      ctx.fillRect(-6, -17 + bob, 12, 2);
    }
    if (fashion.head === 'frost-crown') {
      ctx.fillStyle = grad(ctx, -8, -30 + bob, 8, -22 + bob, [
        [0, '#eaf6ff'], [1, '#74b9e8']
      ]);
      poly(ctx, [[-8, -22 + bob], [-5, -30 + bob], [0, -24 + bob], [5, -30 + bob], [8, -22 + bob]]);
      ctx.fill();
    } else if (fashion.head === 'star-crown') {
      ctx.fillStyle = grad(ctx, -9, -32 + bob, 9, -22 + bob, [[0, '#ffffff'], [0.5, '#b9e2ff'], [1, '#4a63b8']]);
      poly(ctx, [[-9, -22 + bob], [-6, -32 + bob], [-2, -25 + bob], [0, -35 + bob], [2, -25 + bob], [6, -32 + bob], [9, -22 + bob]]);
      ctx.fill();
      softGlow(ctx, 0, -32 + bob, 2.4, '#ffe9a8', 0.8);
    } else if (fashion.head === 'demon-horns') {
      ctx.fillStyle = grad(ctx, -9, -32 + bob, 9, -22 + bob, [[0, '#ff8a5c'], [1, '#4a0f1e']]);
      for (const dir of [-1, 1]) {
        ctx.save(); ctx.scale(dir, 1);
        poly(ctx, [[4, -22 + bob], [7, -34 + bob], [10, -36 + bob], [9, -26 + bob], [11, -21 + bob]]);
        ctx.fill(); ctx.restore();
      }
      ctx.fillStyle = '#ff3d6e'; ctx.fillRect(-5, -23 + bob, 10, 1.8);
    }

    // 职业悬浮装饰。
    if (cls === 'mage' && !armorDark) {
      softGlow(ctx, -14, -12 + bob + Math.sin((o.walk || 0) * 3) * 2, 3.4, '#8be9ff', 0.7);
    } else if (cls === 'taoist' && !armorDark) {
      ctx.fillStyle = '#ffe9a8';
      ctx.fillRect(-16, -14 + bob + Math.sin((o.walk || 0) * 3) * 2, 3.5, 7);
      ctx.fillStyle = '#c0392b';
      ctx.fillRect(-15, -12 + bob, 1.5, 3);
    }

    // 持武器手臂。
    ctx.save();
    ctx.translate(8, -6 + bob);
    ctx.rotate(-0.5 + (o.swing || 0) * 1.9);
    ctx.fillStyle = grad(ctx, -2, 0, 3, 10, [
      [0, shade(body, 0.2)], [1, shade(body, -0.4)]
    ]);
    roundRect(ctx, -2.2, 0, 4.4, 10, 1.6);
    ctx.fill();
    ctx.fillStyle = '#e6bd96';
    ctx.beginPath(); ctx.arc(0, 9, 2.2, 0, Math.PI * 2); ctx.fill();
    const weaponKind = ({ 'night-blade': 'darkblade', 'star-scepter': 'starscepter', 'demon-scythe': 'scythe' })[fashion.weapon] || o.weapon || 'sword';
    drawWeapon(ctx, weaponKind, accent);
    ctx.restore();
    ctx.restore();
  }

  function drawWeapon(ctx, kind, accent) {
    // 统一辉光：亮色武器在暗地图上也能读出轮廓；用 save/restore 保证不影响其它绘制。
    const glowColor = accent || (kind === 'darkblade' ? '#a855f7' : '#ffe9a8');
    ctx.save();
    if (ctx.shadowColor !== undefined) { ctx.shadowColor = glowColor; ctx.shadowBlur = 6; }
    if (kind === 'gun') {
      ctx.fillStyle = '#283733'; ctx.fillRect(-3, -13, 7, 25);
      ctx.fillStyle = '#d6b56d'; ctx.fillRect(-2, -22, 5, 15);
      ctx.fillStyle = '#65d9d0'; ctx.fillRect(-1, -20, 2, 7);
      ctx.fillStyle = '#17211e'; ctx.fillRect(1, 4, 8, 5);
    } else if (kind === 'staff') {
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
    } else if (kind === 'darkblade') {
      ctx.fillStyle = '#0e0b14';
      ctx.fillRect(-2.5, -27, 5, 33);
      ctx.fillStyle = '#7c3aed';
      ctx.beginPath();
      ctx.moveTo(-2.5, -27); ctx.lineTo(2.5, -27); ctx.lineTo(0, -35); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#c084fc';
      ctx.fillRect(-4, -3, 8, 3);
      ctx.fillStyle = '#a855f7';
      ctx.fillRect(-1, -23, 2, 16);
    } else if (kind === 'starscepter') {
      ctx.fillStyle = '#8fa9d8'; ctx.fillRect(-1.6, -18, 3.2, 32);
      ctx.strokeStyle = accent || '#b9e2ff'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(0, -20, 6, 0, Math.PI * 2); ctx.stroke();
      softGlow(ctx, 0, -20, 3.2, accent || '#dff3ff', 0.9);
      ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(0, -20, 2.1, 0, Math.PI * 2); ctx.fill();
    } else if (kind === 'scythe') {
      ctx.fillStyle = '#210812'; ctx.fillRect(-1.8, -20, 3.6, 35);
      ctx.fillStyle = accent || '#ff3d6e';
      ctx.beginPath();
      ctx.moveTo(-2, -20); ctx.quadraticCurveTo(16, -30, 12, -8); ctx.quadraticCurveTo(9, -17, -2, -15); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#ff8a5c'; ctx.fillRect(-3, -2, 6, 2.4);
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
    ctx.restore();
  }

  /** 六阶以上的破界光环：常驻、随阶位变色并随波纹旋转。 */
  const ASCEND_COLORS = Object.freeze(['#67e8f9', '#ffd166', '#c084fc', '#ff6b7a', '#8be9ff']);

  function drawAscendAura(ctx, p, t, tier, behind) {
    if (tier < 6) return;
    const step = Math.min(5, tier - 5);
    const color = ASCEND_COLORS[step - 1];
    ctx.save();
    ctx.translate(p.x, p.y);
    if (behind) {
      // 只保留一层贴地薄辉光，不再用大半径填充把角色整个托在光球里。
      ctx.globalAlpha = 0.10 + step * 0.018;
      ctx.fillStyle = radialGrad(ctx, 0, 8, 2, 34 + step * 3, [
        [0, color], [1, 'rgba(0,0,0,0)']
      ]);
      ctx.beginPath(); ctx.ellipse(0, 10, 32 + step * 3, 12 + step, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.1;
      ctx.globalAlpha = 0.2 + step * 0.03;
      // 旋转弧从 3 条减到 1 条：只做动态点缀，不环绕成一圈。
      const a = t * 0.5;
      ctx.beginPath();
      ctx.ellipse(0, 11, 26 + step * 3, 9 + step, 0, a, a + 0.8);
      ctx.stroke();
      // 上升灵纹最多 2 点，克制留白。
      const motes = Math.min(2, Math.ceil(step / 2));
      for (let i = 0; i < motes; i += 1) {
        const ma = t * 1.4 + i * Math.PI;
        const rx = Math.cos(ma) * (18 + step * 2);
        const rise = ((t * 26 + i * 27) % 48);
        softGlow(ctx, rx, 12 - rise, 1.4, color, 0.28);
      }
    } else {
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.28 + step * 0.04;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(0, -22, 12 + step, -0.2 + t * 0.8, 1.2 + t * 0.8);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -22, 12 + step, Math.PI - 0.2 + t * 0.8, Math.PI + 1.2 + t * 0.8);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.55;
      for (const dir of [-1, 1]) {
        starShape(ctx, dir * (11 + step), -31 + Math.sin(t * 3 + dir) * 2, 3.4, 1.8 + step * 0.2, 0.8, t);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /**
   * 高清角色立绘：供角色面板静态展示，按职业与时装绘制成年战士全身像。
   * 以 (cx, cy) 为角色脚底中心，scale 决定整体高度（约 160 单位）。
   * 追求写实比例：头小身长、宽肩重甲、分片甲胄与金属高光，Node 桩 ctx 下不抛错。
   */
  function drawPortrait(ctx, o) {
    const cx = o.x || 0;
    const cy = o.y || 0;
    const sc = o.scale || 1;
    const cls = o.cls || 'warrior';
    const rank = Math.max(1, Math.min(30, o.rank || 1));
    const fashion = o.fashion || {};
    const meta = LG.DATA.CLASSES[cls] || LG.DATA.CLASSES.warrior;
    const armorDark = fashion.armor === 'dark-armor' || fashion.armor === 'demon-armor';
    const body = FASHION_TINT[fashion.armor] || meta.color;
    const accent = FASHION_GLOW[fashion.armor] || FASHION_GLOW[fashion.wings] || FASHION_GLOW[fashion.weapon] || meta.accent;
    const plate = grad(ctx, -18, -118, 18, -34, [
      [0, shade(body, 0.5)], [0.22, shade(body, 0.14)], [0.5, shade(body, -0.06)],
      [0.78, shade(body, -0.34)], [1, shade(body, -0.62)]
    ]);
    const gold = grad(ctx, -12, -80, 12, -20, [[0, '#fff4d6'], [0.45, accent], [1, shade(accent, -0.55)]]);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(sc, sc);

    // 背景魔法阵：多层旋转环、刻度与流动符文光点。
    ctx.save();
    ctx.globalAlpha = 0.55; ctx.strokeStyle = accent; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(0, 2, 52, 16, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 0.3;
    ctx.beginPath(); ctx.ellipse(0, 2, 40, 12, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(0, 2, 62, 19, 0, 0, Math.PI * 2); ctx.stroke();
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * Math.PI * 2;
      const rx = Math.cos(a) * 52; const ry = 2 + Math.sin(a) * 16;
      ctx.beginPath(); ctx.moveTo(rx * 0.94, ry * 0.94); ctx.lineTo(rx, ry); ctx.stroke();
      softGlow(ctx, rx, ry, 1.3, accent, 0.6);
    }
    ctx.globalAlpha = 0.22;
    ctx.beginPath(); ctx.arc(0, -78, 58, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke();
    ctx.restore();
    // 脚下投影。
    ctx.fillStyle = radialGrad(ctx, 0, 3, 1, 22, [[0, 'rgba(0,0,0,0.6)'], [1, 'rgba(0,0,0,0)']]);
    ctx.beginPath(); ctx.ellipse(0, 3, 38, 11, 0, 0, Math.PI * 2); ctx.fill();

    // 翅膀：三色时装各自成型，羽片分层描边，向右上展开形成气势。
    const wingStyle = { 'dark-wings': ['#4a1580', '#16081f', '#b07cff'], 'star-wings': ['#5579e0', '#101a3c', '#e8f6ff'], 'demon-wings': ['#b81f43', '#2a0410', '#ff7a8a'] }[fashion.wings];
    if (wingStyle) {
      for (const dir of [-1, 1]) {
        ctx.save(); ctx.scale(dir, 1);
        ctx.fillStyle = grad(ctx, 12, -118, 60, -30, [[0, wingStyle[0]], [1, wingStyle[1]]]);
        ctx.strokeStyle = wingStyle[2]; ctx.lineWidth = 1.2;
        for (let i = 0; i < 4; i += 1) {
          poly(ctx, [[10, -114], [30 + i * 10, -150 - i * 7], [60 + i * 6, -98 + i * 14], [46 + i * 5, -88 + i * 14], [32 + i * 7, -104 + i * 11]]);
          ctx.fill(); ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 披风：外层渐变与金边褶皱，随肩部外扩。
    const cloak = FASHION_TINT[fashion.cloak] || shade(body, -0.42);
    ctx.fillStyle = grad(ctx, -20, -122, -34, -6, [[0, shade(cloak, 0.22)], [0.6, cloak], [1, shade(cloak, -0.62)]]);
    poly(ctx, [[-20, -126], [-40, -18], [-34, 4], [-20, -10], [-8, -2], [-12, -118]]);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,230,170,0.42)'; ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.moveTo(-20, -120); ctx.quadraticCurveTo(-32, -44, -30, 2); ctx.stroke();

    // 双腿：写实比例，护胫 + 膝甲 + 战靴 + 金属缝线。
    for (const side of [-1, 1]) {
      const lx = side * 10;
      ctx.fillStyle = grad(ctx, lx - 7, -56, lx + 7, -2, [[0, '#414856'], [0.5, '#272d39'], [1, '#0e1219']]);
      roundRect(ctx, lx - 7, -58, 14, 52, 4); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.65)'; ctx.lineWidth = 1.2; ctx.stroke();
      // 膝甲。
      ctx.fillStyle = gold; poly(ctx, [[lx - 7, -36], [lx + 7, -36], [lx + 5, -27], [lx - 5, -27]]); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 0.7; ctx.stroke();
      // 护胫高光。
      ctx.strokeStyle = 'rgba(255,255,255,0.16)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(lx - 4, -33); ctx.lineTo(lx - 4, -6); ctx.stroke();
      // 战靴。
      ctx.fillStyle = '#0b0e14'; roundRect(ctx, lx - 8, -6, 16, 8, 3); ctx.fill();
      ctx.fillStyle = accent; ctx.fillRect(lx - 6, -3, 12, 1.4);
    }

    // 躯干：修长立体胸甲（肩宽腰窄），多层甲片 + 中央宝石 + 腹部护甲。
    ctx.fillStyle = plate;
    poly(ctx, [[-26, -122], [26, -122], [22, -74], [12, -60], [-12, -60], [-22, -74]]);
    ctx.fill();
    ctx.strokeStyle = 'rgba(3,5,9,0.8)'; ctx.lineWidth = 1.6; ctx.stroke();
    // 胸肌分块与锁骨线。
    ctx.strokeStyle = armorDark ? '#a855f7' : 'rgba(255,240,200,0.62)'; ctx.lineWidth = 1.3;
    ctx.beginPath(); ctx.moveTo(-22, -110); ctx.quadraticCurveTo(-10, -104, 0, -108); ctx.quadraticCurveTo(10, -104, 22, -110); ctx.stroke();
    for (let i = 0; i < 4; i += 1) {
      const y = -100 + i * 11;
      ctx.beginPath(); ctx.moveTo(-20 + i, y); ctx.lineTo(0, y + 5); ctx.lineTo(20 - i, y); ctx.stroke();
    }
    // 中央竖脊与宝石。
    ctx.strokeStyle = gold; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, -112); ctx.lineTo(0, -66); ctx.stroke();
    softGlow(ctx, 0, -92, 9, accent, 0.75);
    ctx.fillStyle = '#fff'; starShape(ctx, 0, -92, 6, 8, 3, Math.PI / 6); ctx.fill();
    ctx.fillStyle = accent; starShape(ctx, 0, -92, 6, 5.4, 2, Math.PI / 6); ctx.fill();
    // 腰甲与护裆。
    ctx.fillStyle = '#131721'; ctx.fillRect(-14, -62, 28, 8);
    ctx.fillStyle = gold; ctx.fillRect(-4, -63, 8, 10);
    ctx.fillStyle = '#fff'; ctx.fillRect(-1, -60, 2, 6);
    ctx.fillStyle = grad(ctx, -14, -54, 14, -34, [[0, shade(body, 0.2)], [1, shade(body, -0.5)]]);
    poly(ctx, [[-14, -54], [14, -54], [9, -34], [0, -30], [-9, -34]]); ctx.fill();
    ctx.strokeStyle = gold; ctx.lineWidth = 1; ctx.stroke();

    // 护肩：宽大厚重写实肩甲，战士带尖刺。
    for (const side of [-1, 1]) {
      ctx.save(); ctx.scale(side, 1);
      ctx.fillStyle = grad(ctx, 14, -132, 40, -104, [[0, shade(body, 0.5)], [0.5, shade(body, 0.05)], [1, shade(body, -0.55)]]);
      poly(ctx, [[14, -126], [32, -134], [42, -116], [34, -102], [16, -104]]);
      ctx.fill();
      ctx.strokeStyle = armorDark ? '#8b5cf6' : accent; ctx.lineWidth = 1.3; ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.moveTo(18, -122); ctx.quadraticCurveTo(30, -126, 36, -114); ctx.stroke();
      if (cls === 'warrior') {
        ctx.fillStyle = gold; poly(ctx, [[30, -134], [38, -150], [42, -130]]); ctx.fill();
      }
      ctx.restore();
    }

    // 颈部与头：成人比例（头约为身高 1/7），面部立体、五官清晰。
    ctx.fillStyle = '#c9976f'; ctx.fillRect(-6, -132, 12, 10);
    ctx.fillStyle = radialGrad(ctx, -5, -150, 2, 13, [[0, '#ffe9d2'], [0.6, '#e6b98f'], [1, '#b47f58']]);
    ctx.beginPath(); ctx.ellipse(0, -146, 11.5, 13.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(40,22,14,0.24)';
    ctx.beginPath(); ctx.ellipse(5.5, -144, 5, 11, 0, 0, Math.PI * 2); ctx.fill();
    // 眼睛（带高光）与眉。
    glowEye(ctx, -4.5, -148, armorDark ? '#d8b4fe' : '#241c16', 1.9);
    glowEye(ctx, 5, -148, armorDark ? '#d8b4fe' : '#241c16', 1.9);
    ctx.strokeStyle = '#33241c'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(-7, -152); ctx.lineTo(-2, -151); ctx.moveTo(3, -151); ctx.lineTo(8, -152); ctx.stroke();
    // 鼻梁与嘴。
    ctx.strokeStyle = 'rgba(120,70,45,0.6)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0.5, -146); ctx.lineTo(-0.5, -142); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-2.5, -139); ctx.lineTo(2.5, -139); ctx.stroke();
    // 发盔：职业差异。
    const hair = armorDark ? '#160e28' : (o.hair || '#241812');
    ctx.fillStyle = grad(ctx, 0, -164, 0, -146, [[0, shade(hair, 0.45)], [1, shade(hair, -0.4)]]);
    ctx.beginPath(); ctx.arc(0, -152, 12, Math.PI, Math.PI * 2); ctx.fill();
    poly(ctx, [[-12, -153], [-6, -164], [0, -154], [6, -164], [12, -153]]); ctx.fill();
    if (fashion.head === 'frost-crown' || fashion.head === 'star-crown') {
      ctx.fillStyle = grad(ctx, -14, -168, 14, -148, [[0, '#fff'], [0.5, '#b9e2ff'], [1, '#4a63b8']]);
      poly(ctx, [[-14, -150], [-9, -166], [-3, -154], [0, -172], [3, -154], [9, -166], [14, -150]]); ctx.fill();
      softGlow(ctx, 0, -168, 3.4, '#ffe9a8', 0.9);
    } else if (fashion.head === 'demon-horns') {
      ctx.fillStyle = grad(ctx, -12, -168, 12, -148, [[0, '#ff9a6c'], [1, '#4a0f1e']]);
      for (const dir of [-1, 1]) { ctx.save(); ctx.scale(dir, 1); poly(ctx, [[6, -150], [12, -174], [17, -176], [14, -152]]); ctx.fill(); ctx.restore(); }
    } else if (cls === 'mage') {
      ctx.fillStyle = shade(body, -0.1);
      poly(ctx, [[-13, -152], [0, -176], [13, -152]]); ctx.fill();
      softGlow(ctx, 0, -174, 2.4, accent, 0.9);
    }

    // 持武器手臂：上臂 + 前臂护甲 + 手，握住武器。
    ctx.save();
    ctx.translate(30, -108);
    ctx.rotate(-0.58);
    ctx.fillStyle = grad(ctx, -5, 0, 5, 26, [[0, shade(body, 0.35)], [1, shade(body, -0.5)]]);
    roundRect(ctx, -5, 0, 10, 26, 3.5); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.fillStyle = gold; ctx.fillRect(-5, 10, 10, 4);
    ctx.fillStyle = '#e9c19a'; ctx.beginPath(); ctx.arc(0, 27, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.translate(0, 27);
    drawWeapon(ctx, o.weapon || (cls === 'mage' ? 'staff' : cls === 'taoist' ? 'talisman' : 'sword'), accent);
    ctx.restore();

    // 高阶转生：周身上升灵尘与能量环。
    if (rank >= 6) {
      const c = ASCEND_COLORS[Math.min(4, rank - 6)];
      ctx.strokeStyle = c; ctx.globalAlpha = 0.45; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.ellipse(0, -68, 34, 66, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
      for (let i = 0; i < 7; i += 1) softGlow(ctx, -28 + i * 9, -20 - (i % 3) * 26, 1.7, c, 0.65);
    }
    ctx.restore();
  }

  /**
   * 时装视觉叠加层：把玩家穿戴的时装（翅膀/头冠/武器/披风/铠甲辉光）真实画在
   * 写实 PNG 立绘之上——解决「买了时装却一点看不见」的问题。
   * 与 drawPortrait 同一坐标系：以脚底中心 (cx, cy) 定位，scale 决定整体高度。
   * 纯装饰，不改变任何战斗数值；未穿戴任何时装时不绘制。
   * @returns {boolean} 是否绘制了至少一件时装
   */
  function drawFashionOverlay(ctx, o) {
    const f = (o && o.fashion) || {};
    const worn = ['armor', 'wings', 'weapon', 'head', 'cloak'].filter((k) => f[k]);
    if (!worn.length) return false;
    const cx = o.x || 0;
    const cy = o.y || 0;
    const sc = o.scale || 1;
    const accent = FASHION_GLOW[f.armor] || FASHION_GLOW[f.wings] || FASHION_GLOW[f.weapon]
      || FASHION_GLOW[f.head] || FASHION_GLOW[f.cloak] || '#c084fc';
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(sc, sc);

    // 披风染色：半透明罩在人物左后侧，不遮面部与胸甲细节。
    if (f.cloak || f.armor) {
      const cc = FASHION_TINT[f.cloak] || FASHION_TINT[f.armor] || accent;
      ctx.save(); ctx.globalAlpha = 0.3;
      ctx.fillStyle = grad(ctx, -34, -130, -4, 4, [[0, shade(cc, 0.4)], [1, shade(cc, -0.45)]]);
      poly(ctx, [[-18, -128], [-48, -22], [-42, 8], [-24, -8], [-8, 2], [-10, -120]]);
      ctx.fill(); ctx.restore();
    }

    // 翅膀：三色时装羽翼，向斜上外展开，明显超出身体轮廓，一眼可辨。
    const wingStyle = {
      'dark-wings': ['#7c3aed', '#1a0a2e', '#c9a2ff'],
      'star-wings': ['#8ab4ff', '#0e1a3c', '#e8f6ff'],
      'demon-wings': ['#ff3d6e', '#2a0410', '#ff9ab0']
    }[f.wings];
    if (wingStyle) {
      for (const dir of [-1, 1]) {
        ctx.save(); ctx.scale(dir, 1);
        ctx.globalAlpha = 0.88;
        // 从肩部向外上方扇形展开的 5 根梭形羽片，主体在身体外侧，不遮挡面容与胸甲。
        for (let i = 0; i < 5; i += 1) {
          const bx = 13, by = -120;
          const tipX = 40 + i * 7, tipY = -160 + i * 6;
          const endX = 38 + i * 8, endY = -94 + i * 9;
          ctx.fillStyle = grad(ctx, bx, by, tipX, tipY, [[0, wingStyle[0]], [0.55, wingStyle[1]], [1, wingStyle[2]]]);
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.quadraticCurveTo((bx + tipX) / 2 - 6, (by + tipY) / 2 - 8, tipX, tipY);
          ctx.quadraticCurveTo(tipX + 6, tipY + 18, endX, endY);
          ctx.quadraticCurveTo((bx + endX) / 2, (by + endY) / 2, bx, by);
          ctx.fill();
          ctx.strokeStyle = wingStyle[2]; ctx.lineWidth = 0.9; ctx.stroke();
        }
        ctx.restore();
      }
      softGlow(ctx, 0, -120, 20, wingStyle[2], 0.28);
    }

    // 头冠 / 恶魔角：戴在写实立绘头顶。
    const hy = -162;
    if (f.head === 'frost-crown' || f.head === 'star-crown') {
      ctx.fillStyle = grad(ctx, -16, hy - 22, 16, hy + 6, [[0, '#fff'], [0.5, '#b9e2ff'], [1, '#4a63b8']]);
      poly(ctx, [[-15, hy + 6], [-10, hy - 18], [-3, hy - 6], [0, hy - 24], [3, hy - 6], [10, hy - 18], [15, hy + 6]]);
      ctx.fill();
      ctx.strokeStyle = '#ffe9a8'; ctx.lineWidth = 1; ctx.stroke();
      softGlow(ctx, 0, hy - 18, 4, '#ffe9a8', 0.9);
    } else if (f.head === 'demon-horns') {
      ctx.fillStyle = grad(ctx, -14, hy - 24, 14, hy, [[0, '#ff9a6c'], [1, '#4a0f1e']]);
      for (const dir of [-1, 1]) {
        ctx.save(); ctx.scale(dir, 1);
        poly(ctx, [[5, hy + 2], [12, hy - 26], [19, hy - 30], [15, hy - 2]]);
        ctx.fill(); ctx.restore();
      }
    }

    // 武器辉光：在写实立绘持剑手旁画一道发光光刃，让换了武器的时装清晰可见。
    if (f.weapon) {
      const wc = FASHION_TINT[f.weapon] || accent;
      ctx.save();
      ctx.translate(34, -104); ctx.rotate(-0.5);
      ctx.strokeStyle = wc; ctx.lineWidth = 3.5;
      ctx.shadowColor = wc; ctx.shadowBlur = 16;
      ctx.beginPath(); ctx.moveTo(0, 24); ctx.lineTo(2, -46); ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(1, 22); ctx.lineTo(2.5, -44); ctx.stroke();
      softGlow(ctx, 2, -46, 5, '#fff', 0.95);
      ctx.restore();
    }

    // 脚下能量环 + 周身辉光：铠甲/套装时装让角色整体发光，缩放与世界一致。
    if (f.armor || worn.length >= 3) {
      ctx.save();
      ctx.globalAlpha = 0.55; ctx.strokeStyle = accent; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(0, 2, 54, 17, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 0.3;
      ctx.beginPath(); ctx.ellipse(0, 2, 66, 21, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
      for (let i = 0; i < 8; i += 1) softGlow(ctx, -38 + i * 11, -14 - (i % 3) * 34, 1.8, accent, 0.7);
      ctx.restore();
    }

    ctx.restore();
    return true;
  }

  /**
   * 在世界坐标绘制已加载的写实立绘：以脚底中心 (x, y) 定位，保持宽高比。
   * 图片未就绪 / 无 drawImage（Node 桩）时静默返回 false，由调用方回退程序绘制。
   * @returns {boolean} 是否成功绘制
   */
  function drawSpriteFigure(ctx, img, x, y, h, opts) {
    if (!img || typeof ctx.drawImage !== 'function') return false;
    const nw = img.naturalWidth || img.width || 0;
    const nh = img.naturalHeight || img.height || 0;
    if (!nw || !nh) return false;
    opts = opts || {};
    const w = h * (nw / nh);
    const face = opts.face || 1;
    const alpha = opts.alpha == null ? 1 : opts.alpha;
    ctx.save();
    ctx.globalAlpha *= alpha;
    if (face < 0) {
      ctx.translate(x, y);
      ctx.scale(-1, 1);
      ctx.drawImage(img, -w / 2, -h, w, h);
    } else {
      ctx.drawImage(img, x - w / 2, y - h, w, h);
    }
    ctx.restore();
    return true;
  }


  /** 玩家专属：脚下光环与朝向标记。 */
  function drawPlayer(ctx, p, t) {
    const cls = LG.DATA.CLASSES[p.cls];
    const rank = Math.max(1, Math.min(10, p.rank || 1));
    // 破界光环收敛为「衬托」而非「主角」：只留一层极淡的脚下辉光，不再堆满旋转弧与灵纹点。
    drawAscendAura(ctx, p, t, rank, true);
    ctx.save();
    ctx.strokeStyle = cls.accent;
    ctx.globalAlpha = 0.22 + 0.08 * Math.sin(t * 3);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + 16, 20, 8, 0, 0, Math.PI * 2);
    ctx.stroke();
    // 细弧最多 2 条点缀即可；10 阶堆 9 条会糊成一圈，反而看不清角色本体。
    ctx.globalAlpha = 0.3;
    const arcCount = Math.min(2, Math.floor(rank / 4));
    for (let i = 1; i <= arcCount; i += 1) {
      ctx.beginPath();
      ctx.ellipse(p.x, p.y + 16, 22 + i * 4, 9 + i * 1.5, 0, i * 0.7, i * 0.7 + 0.5);
      ctx.stroke();
    }
    ctx.restore();
    // 世界小人物必须用预降采样的紧凑立绘（96x168）：把 480x840 大立绘直接缩到几十 px
    // 会把铠甲与五官挤成一团糊块。穿了时装就换成同套系的紧凑形象。
    // 战斗地图 62px 不挡视野；住宅/安全区放大到 92px 并加展示舞台，让玩家看清自己穿了什么。
    const showcase = Boolean(p.showcase);
    const figH = showcase ? 92 : 62;
    const S = root.LG.sprites;
    // 安全区优先用 192x336 展示立绘（放大不糊），战斗地图用 96x168 紧凑立绘。
    const sprite = (showcase && S && S.fashionShow ? S.fashionShow(p.cls, p.fashion) : null)
      || (showcase && S && S.classShow ? S.classShow(p.cls) : null)
      || (S && S.fashionMini ? S.fashionMini(p.cls, p.fashion) : null)
      || (S ? S.classMini(p.cls) : null);
    if (sprite && !p.dead) {
      ctx.save();
      // 背光只铺在角色脚下到腰部的身后区域，避免半透明色罩在脸上造成「发灰」。
      const haloR = showcase ? 46 : 34;
      const halo = radialGrad(ctx, p.x, p.y + (showcase ? -6 : 6), 2, haloR, [
        [0, 'rgba(214,181,109,0.22)'], [0.55, 'rgba(168,85,247,0.10)'], [1, 'rgba(0,0,0,0)']
      ]);
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.ellipse(p.x, p.y + (showcase ? 2 : 10), showcase ? 40 : 26, showcase ? 30 : 22, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      // 安全区展示舞台：脚下缓慢旋转的双层符文环，衬托角色而非盖过角色。
      if (showcase) {
        ctx.save();
        ctx.translate(p.x, p.y + 18);
        ctx.rotate(t * 0.25);
        ctx.strokeStyle = 'rgba(214,181,109,0.4)'; ctx.lineWidth = 1.2;
        ctx.setLineDash([10, 8]);
        ctx.beginPath(); ctx.ellipse(0, 0, 34, 13, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.rotate(-t * 0.5);
        ctx.strokeStyle = 'rgba(168,85,247,0.34)'; ctx.setLineDash([4, 10]);
        ctx.beginPath(); ctx.ellipse(0, 0, 27, 10, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
    }
    // 待机时轻微呼吸浮动（安全区更明显），让角色看起来是「活的展示」而非贴图。
    const bob = p.dead ? 0 : Math.sin(t * 2.2) * (showcase ? 2.6 : 1.2);
    const drewSprite = drawSpriteFigure(ctx, sprite, p.x, p.y + 16 + bob, figH, {
      face: p.face, alpha: p.dead ? 0.45 : 1
    });
    // 「装备穿在身上」：手持武器的品质色染一圈脚下光环，换装备立刻有反馈（低透明，不喧宾夺主）。
    const wpn = p.equip && p.equip.weapon;
    const q = wpn && LG.DATA && LG.DATA.QUALITIES ? LG.DATA.QUALITIES[wpn.quality] : null;
    if (q) {
      ctx.save();
      ctx.globalAlpha = 0.32;
      ctx.strokeStyle = q.color; ctx.lineWidth = 1.2;
      ctx.shadowColor = q.color; ctx.shadowBlur = 4;
      ctx.beginPath(); ctx.ellipse(p.x, p.y + 16, 24, 9.5, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
    if (!drewSprite) {
      drawHumanoid(ctx, {
        x: p.x, y: p.y, color: cls.color, accent: cls.accent, face: p.face,
        walk: p.walk, swing: p.swing, weapon: p.weapon, dead: p.dead,
        cls: p.cls, rank: p.rank, fashion: p.fashion
      });
    }
    drawAscendAura(ctx, p, t, rank, false);
    // 增益光环：极淡的一圈，避免与脚下多重圈叠加成「法阵」。
    if (p.buffs && p.buffs.length) {
      ctx.save();
      ctx.globalAlpha = 0.24;
      ctx.strokeStyle = p.buffs[0].color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(p.x, p.y - 4, 26 + Math.sin(t * 6) * 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  /** 召唤兽专属：脚下阵纹与上升灵尘。 */
  function drawSummonAura(ctx, s, t, color, rank) {
    ctx.save();
    ctx.translate(s.x, s.y);
    const pulse = 0.5 + 0.5 * Math.sin(t * 3);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.28 + pulse * 0.18;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(0, 14, 20 + rank * 1.5, 7 + rank * 0.4, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 0.18;
    ctx.beginPath();
    ctx.ellipse(0, 14, 12, 4.5, 0, 0, Math.PI * 2);
    ctx.stroke();
    // 旋转符文：随转生阶数增加。
    for (let i = 0; i < Math.min(8, rank + 1); i += 1) {
      const a = t * (0.6 + i * 0.12) + i * Math.PI * 2 / 5;
      const rx = Math.cos(a) * 22;
      const ry = 14 + Math.sin(a) * 7;
      softGlow(ctx, rx, ry, 1.7, color, 0.55);
    }
    ctx.restore();
  }

  /** 战魂：九尾灵狐，转生阶数越多尾数越多。 */
  function drawSpiritBeast(ctx, s, t, rank) {
    const face = s.face || 1;
    const float = Math.sin(t * 3.2) * 2;
    const tails = Math.min(7, 1 + rank);
    ctx.save();
    ctx.translate(s.x, s.y + float);
    ctx.scale(face, 1);
    if (s.hit) ctx.globalAlpha = 0.92;

    // 灵尾：从身后展开，尾尖带火焰光。
    for (let i = 0; i < tails; i += 1) {
      const spread = (i - (tails - 1) / 2) * 5;
      const wave = Math.sin(t * 4 + i * 0.9) * 5;
      ctx.save();
      ctx.translate(-6, -2);
      ctx.rotate(spread * Math.PI / 180);
      ctx.fillStyle = grad(ctx, -26, -8, -2, 6, [
        [0, '#eaffff'], [0.42, '#7ff0f0'], [1, '#1c6f8f']
      ]);
      ctx.strokeStyle = 'rgba(180,255,255,0.6)';
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(0, -3);
      ctx.quadraticCurveTo(-16, -14 + wave, -28, -6 + wave * 0.5);
      ctx.quadraticCurveTo(-22, -2 + wave * 0.4, -28, 4 + wave * 0.5);
      ctx.quadraticCurveTo(-14, 2 + wave * 0.3, 0, 4);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      softGlow(ctx, -26, -1 + wave * 0.5, 3.4, '#d8ffff', 0.55);
      ctx.restore();
    }

    // 后腿与身体。
    ctx.fillStyle = '#1d7f92';
    ctx.beginPath(); ctx.ellipse(-6, 7, 5, 5.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(5, 7, 5, 5.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = grad(ctx, 0, -12, 0, 8, [
      [0, '#d8ffff'], [0.4, '#67dfe0'], [1, '#14677c']
    ]);
    ctx.strokeStyle = 'rgba(4,28,38,0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(-1, 0, 14, 9.5, -0.12, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    // 背脊纹路。
    ctx.strokeStyle = 'rgba(255,240,180,0.7)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-12, -5); ctx.quadraticCurveTo(-2, -11, 9, -5);
    ctx.stroke();
    // 胸甲与核心宝石。
    ctx.fillStyle = grad(ctx, -5, -4, 5, 7, [
      [0, '#ffe9a8'], [1, '#b8863b']
    ]);
    poly(ctx, [[-6, -4], [6, -4], [4, 6], [-4, 6]]);
    ctx.fill();
    ctx.strokeStyle = '#6d4c1d'; ctx.lineWidth = 0.8; ctx.stroke();
    softGlow(ctx, 0, 1, 4.5, '#b6ffff', 0.75);
    ctx.fillStyle = '#eaffff';
    starShape(ctx, 0, 1, 4, 3, 1.2, Math.PI / 4);
    ctx.fill();

    // 头部：尖耳、狐面、额心符文。
    ctx.fillStyle = grad(ctx, 0, -22, 0, -8, [
      [0, '#f2ffff'], [1, '#3fb8c4']
    ]);
    poly(ctx, [[3, -11], [1, -25], [8, -17]]); ctx.fill();
    poly(ctx, [[10, -11], [13, -24], [16, -12]]); ctx.fill();
    ctx.beginPath(); ctx.ellipse(10, -11, 9, 7.5, 0.1, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(4,28,38,0.6)'; ctx.lineWidth = 0.8; ctx.stroke();
    ctx.fillStyle = '#eaffff';
    poly(ctx, [[15, -10], [21, -8], [15, -6]]); ctx.fill();
    glowEye(ctx, 13, -13, '#6ff7ff', 1.7);
    ctx.fillStyle = '#ffe9a8';
    starShape(ctx, 8, -20, 4, 2.4, 0.9, Math.PI / 4); ctx.fill();

    // 环绕灵环。
    ctx.save();
    ctx.rotate(t * 0.7);
    ctx.strokeStyle = '#b6ffff';
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(0, -4, 25, 10, 0.3, 0.4, 2.6); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(0, -4, 25, 10, 0.3, 3.5, 5.7); ctx.stroke();
    ctx.restore();
    if (s.hit) {
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.ellipse(0, -2, 16, 11, 0, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  /** 骸骨战将：角盔、骨甲与镰刀，转生阶数提升冠饰。 */
  function drawBoneWarden(ctx, s, t, rank) {
    const face = s.face || 1;
    const float = Math.sin(t * 2.6) * 1.6;
    ctx.save();
    ctx.translate(s.x, s.y + float);
    ctx.scale(face, 1);
    if (s.hit) ctx.globalAlpha = 0.92;

    // 幽紫火焰底盘。
    ctx.fillStyle = radialGrad(ctx, 0, 8, 1, 24, [
      [0, 'rgba(168,85,247,0.5)'], [1, 'rgba(76,29,149,0)']
    ]);
    ctx.beginPath(); ctx.ellipse(0, 10, 24, 11, 0, 0, Math.PI * 2); ctx.fill();
    for (let i = 0; i < 5; i += 1) {
      const a = t * 2 + i * 1.26;
      softGlow(ctx, Math.cos(a) * 17, 9 + Math.sin(a * 2) * 4, 2.2 + (i % 2), '#c084fc', 0.6);
    }

    // 破披风。
    ctx.fillStyle = grad(ctx, -8, -14, -14, 14, [
      [0, '#3b1d5e'], [1, '#0d0716']
    ]);
    poly(ctx, [[-7, -12], [-17, 2], [-14 + Math.sin(t * 3) * 2, 15], [-8, 11], [-3, 13], [-2, -4]]);
    ctx.fill();

    // 腿骨。
    ctx.strokeStyle = '#d9e7df';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(-4, 5); ctx.lineTo(-6, 14); ctx.moveTo(5, 5); ctx.lineTo(7, 14);
    ctx.stroke();
    ctx.fillStyle = '#9aa9a2';
    ctx.fillRect(-9, 14, 6, 2.5); ctx.fillRect(4, 14, 6, 2.5);

    // 躯干：脊椎 + 肋骨 + 胸甲。
    ctx.strokeStyle = '#e8f2e8';
    ctx.lineWidth = 2.2;
    ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(0, 5); ctx.stroke();
    for (let i = 0; i < 4; i += 1) {
      const y = -7 + i * 3.4;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(-1, y); ctx.quadraticCurveTo(-7, y + 1, -8, y + 3);
      ctx.moveTo(1, y); ctx.quadraticCurveTo(7, y + 1, 8, y + 3);
      ctx.stroke();
    }
    ctx.fillStyle = grad(ctx, -9, -11, 9, 5, [
      [0, '#3c2456'], [0.5, '#191026'], [1, '#0a0610']
    ]);
    poly(ctx, [[-9, -10], [9, -10], [7, -1], [0, 5], [-7, -1]]);
    ctx.fill();
    ctx.strokeStyle = '#7c3aed'; ctx.lineWidth = 0.9; ctx.stroke();
    softGlow(ctx, 0, -4, 3.2, '#c084fc', 0.7);
    ctx.fillStyle = '#e9d5ff';
    starShape(ctx, 0, -4, 4, 2.4, 0.9, 0); ctx.fill();

    // 肩甲：尖刺随阶数增加。
    for (const dir of [-1, 1]) {
      ctx.save(); ctx.scale(dir, 1);
      ctx.fillStyle = grad(ctx, 5, -15, 14, -6, [
        [0, '#6d28d9'], [1, '#1b0c2e']
      ]);
      poly(ctx, [[4, -13], [11, -16], [15, -9], [10, -6], [4, -8]]);
      ctx.fill();
      ctx.strokeStyle = '#a855f7'; ctx.lineWidth = 0.8; ctx.stroke();
      if (rank >= 3) {
        ctx.fillStyle = '#d8b4fe';
        poly(ctx, [[12, -15], [15, -22], [16, -14]]); ctx.fill();
      }
      ctx.restore();
    }

    // 角盔骷髅头。
    ctx.fillStyle = grad(ctx, 0, -27, 0, -12, [
      [0, '#f4f7ee'], [1, '#aab5ac']
    ]);
    ctx.beginPath(); ctx.arc(0, -18, 7.5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#8b9a91'; ctx.lineWidth = 0.8; ctx.stroke();
    ctx.fillStyle = '#dbe4d9';
    roundRect(ctx, -4.5, -14, 9, 4, 1.5); ctx.fill();
    ctx.strokeStyle = '#9aa9a2'; ctx.lineWidth = 0.6;
    for (let i = -1; i <= 1; i += 1) {
      ctx.beginPath(); ctx.moveTo(i * 2.5, -14); ctx.lineTo(i * 2.5, -10); ctx.stroke();
    }
    glowEye(ctx, -3, -19, '#c084fc', 1.8);
    glowEye(ctx, 3, -19, '#c084fc', 1.8);
    // 弯角。
    ctx.fillStyle = '#cfc4e8';
    poly(ctx, [[-6, -23], [-9, -31], [-3, -25]]); ctx.fill();
    poly(ctx, [[6, -23], [9, -31], [3, -25]]); ctx.fill();
    // 转生冠冕。
    if (rank >= 2) {
      ctx.fillStyle = '#e9d5ff';
      for (let i = -1; i <= 1; i += 1) {
        poly(ctx, [[i * 4 - 1.5, -24], [i * 4, -28 - (rank >= 4 ? 3 : 0)], [i * 4 + 1.5, -24]]);
        ctx.fill();
      }
    }

    // 镰刀：骨柄 + 幽紫刃。
    ctx.save();
    ctx.translate(10, -8);
    ctx.rotate(-0.35 + Math.sin(t * 2) * 0.04);
    ctx.strokeStyle = '#5c4a3a'; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(0, 15); ctx.lineTo(2, -18); ctx.stroke();
    ctx.fillStyle = grad(ctx, 2, -24, 18, -12, [
      [0, '#e9d5ff'], [0.5, '#a855f7'], [1, '#4c1d95']
    ]);
    ctx.beginPath();
    ctx.moveTo(2, -18);
    ctx.quadraticCurveTo(14, -27, 20, -16);
    ctx.quadraticCurveTo(12, -21, 4, -14);
    ctx.closePath(); ctx.fill();
    softGlow(ctx, 19, -17, 2.8, '#c084fc', 0.7);
    ctx.restore();

    // 环绕骨屑。
    for (let i = 0; i < 4; i += 1) {
      const a = t * 1.4 + i * Math.PI / 2;
      const bx = Math.cos(a) * 19;
      const by = -6 + Math.sin(a) * 12;
      ctx.fillStyle = '#cbd5cf';
      ctx.fillRect(bx - 1, by - 3, 2, 6);
      softGlow(ctx, bx, by, 1.8, '#a855f7', 0.4);
    }
    if (s.hit) {
      ctx.globalAlpha = 0.4;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.ellipse(0, -6, 13, 14, 0, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  /** 召唤兽（战魂）：按技能来源绘制灵狐或骸骨战将，阶数决定细节等级。 */
  function drawSummon(ctx, s, t) {
    const rank = Math.max(1, Math.min(10, s.rank || 1));
    const sprite = root.LG.sprites ? root.LG.sprites.summonSprite(s.kind) : null;
    if (drawSpriteFigure(ctx, sprite, s.x, s.y + 12, 40, { face: s.face })) return;
    if (s.kind === 'skeleton') {
      drawSummonAura(ctx, s, t, '#a855f7', rank);
      drawBoneWarden(ctx, s, t, rank);
    } else {
      drawSummonAura(ctx, s, t, '#67e8f9', rank);
      drawSpiritBeast(ctx, s, t, rank);
    }
  }

  /* ───────────────────────── 怪物 ───────────────────────── */

  /**
   * 绘制怪物（按 shape 分型）。
   * @param {object} o {x, y, shape, color, size, face, t, hit}
   */
  function drawMonsterShape(ctx, o) {
    const s = o.size || 1;
    const t = o.t || 0;
    const c = o.color || '#9aa9a2';
    const bob = Math.sin(t * 6 + o.x * 0.01) * 1.4;
    // 写实立绘优先（Boss 专属 > 形态通用），受击/死亡透明，精英保留外圈提示。
    const msprite = root.LG.sprites ? root.LG.sprites.monsterSprite(o.shape, o.tpl) : null;
    if (drawSpriteFigure(ctx, msprite, o.x, o.y + 14 * s, 42 * s, {
      face: o.face, alpha: o.hit ? 0.88 : (o.dead ? 0.4 : 1)
    })) {
      if (o.elite) {
        ctx.save();
        ctx.globalAlpha *= 0.3 + 0.1 * Math.sin(t * 3);
        ctx.fillStyle = radialGrad(ctx, o.x, o.y, 4, 26 * s, [[0, o.eliteColor || '#ffd166'], [1, 'rgba(0,0,0,0)']]);
        ctx.beginPath(); ctx.arc(o.x, o.y, 26 * s, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      return;
    }
    ctx.save();
    ctx.translate(o.x, o.y);
    // 统一投影：让单位贴地，不因造型变化而漂浮。
    ctx.fillStyle = radialGrad(ctx, 0, 14 * s, 1, 15 * s, [
      [0, 'rgba(0,0,0,0.42)'], [1, 'rgba(0,0,0,0)']
    ]);
    ctx.beginPath();
    ctx.ellipse(0, 14 * s, 15 * s, 5.5 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.scale((o.face || 1) * s, s);
    if (o.hit) { ctx.translate(0, -2); ctx.globalAlpha = 0.92; }

    // 精英 / 首领外圈辉光。
    if (o.elite) {
      ctx.save();
      ctx.globalAlpha *= 0.28 + 0.1 * Math.sin(t * 3);
      ctx.fillStyle = radialGrad(ctx, 0, 0, 4, 24, [
        [0, o.eliteColor || '#ffd166'], [1, 'rgba(0,0,0,0)']
      ]);
      ctx.beginPath(); ctx.arc(0, 0, 24, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    switch (o.shape) {
      case 'flyer': {
        const flap = Math.sin(t * 14) * 8;
        // 膜翼：主色渐变 + 翼骨。
        ctx.fillStyle = grad(ctx, -20, -14 + flap, -4, 6, [
          [0, shade(c, 0.3)], [1, shade(c, -0.45)]
        ]);
        ctx.strokeStyle = 'rgba(10,8,20,0.65)'; ctx.lineWidth = 0.9;
        poly(ctx, [[0, -6], [-22, -15 + flap], [-13, 5], [-5, -1]]); ctx.fill(); ctx.stroke();
        ctx.save(); ctx.scale(-1, 1);
        poly(ctx, [[0, -6], [-22, -15 + flap], [-13, 5], [-5, -1]]); ctx.fill(); ctx.stroke();
        ctx.restore();
        ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(-2, -5); ctx.lineTo(-19, -13 + flap);
        ctx.moveTo(2, -5); ctx.lineTo(19, -13 + flap);
        ctx.stroke();
        // 躯干与耳。
        ctx.fillStyle = grad(ctx, 0, -12, 0, 10, [
          [0, shade(c, 0.35)], [1, shade(c, -0.4)]
        ]);
        ctx.beginPath(); ctx.ellipse(0, 0, 8.5, 10.5, 0, 0, Math.PI * 2); ctx.fill();
        poly(ctx, [[-5, -8], [-4, -17], [-1, -9]]); ctx.fill();
        poly(ctx, [[5, -8], [4, -17], [1, -9]]); ctx.fill();
        glowEye(ctx, -3.5, -3, '#ff6b7a', 1.5);
        glowEye(ctx, 3.5, -3, '#ff6b7a', 1.5);
        ctx.fillStyle = '#e8e8f0';
        poly(ctx, [[-1.5, 2], [1.5, 2], [0, 5]]); ctx.fill();
        break;
      }
      case 'undead': {
        // 褴褛外袍。
        ctx.fillStyle = grad(ctx, -10, -12 + bob, 10, 14, [
          [0, shade(c, 0.2)], [1, shade(c, -0.5)]
        ]);
        poly(ctx, [[-8, -9 + bob], [8, -9 + bob], [11, 13], [4, 10], [0, 14], [-5, 10], [-11, 13]]);
        ctx.fill();
        ctx.strokeStyle = 'rgba(8,10,12,0.6)'; ctx.lineWidth = 0.9; ctx.stroke();
        // 肋骨与肩甲。
        ctx.strokeStyle = '#eef2e8'; ctx.lineWidth = 1.8;
        for (let i = 0; i < 3; i += 1) {
          const y = -5 + bob + i * 4;
          ctx.beginPath();
          ctx.moveTo(-1, y); ctx.quadraticCurveTo(-6, y + 1, -7, y + 3);
          ctx.moveTo(1, y); ctx.quadraticCurveTo(6, y + 1, 7, y + 3);
          ctx.stroke();
        }
        ctx.fillStyle = shade(c, -0.25);
        poly(ctx, [[-11, -10 + bob], [-5, -13 + bob], [-4, -7 + bob], [-10, -6 + bob]]); ctx.fill();
        poly(ctx, [[11, -10 + bob], [5, -13 + bob], [4, -7 + bob], [10, -6 + bob]]); ctx.fill();
        // 骷髅头与眼眶。
        ctx.fillStyle = grad(ctx, 0, -24 + bob, 0, -10 + bob, [
          [0, '#f6f7ee'], [1, '#b9c2b8']
        ]);
        ctx.beginPath(); ctx.arc(0, -17 + bob, 7, 0, Math.PI * 2); ctx.fill();
        glowEye(ctx, -3, -18 + bob, '#8be9ff', 1.5);
        glowEye(ctx, 3, -18 + bob, '#8be9ff', 1.5);
        ctx.fillStyle = '#dfe6dc';
        roundRect(ctx, -3.5, -13 + bob, 7, 3, 1); ctx.fill();
        // 锈剑。
        ctx.strokeStyle = '#8a8f9c'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.moveTo(11, -8 + bob); ctx.lineTo(14, 14); ctx.stroke();
        ctx.fillStyle = '#c9ced8';
        poly(ctx, [[11, -10 + bob], [14, -22 + bob], [16, -8 + bob]]); ctx.fill();
        break;
      }
      case 'insect': {
        // 八足节肢。
        ctx.strokeStyle = shade(c, -0.15); ctx.lineWidth = 1.7;
        for (let i = 0; i < 4; i += 1) {
          const off = Math.sin(t * 12 + i) * 2;
          const y = -5 + i * 3.4;
          ctx.beginPath();
          ctx.moveTo(-6, y); ctx.lineTo(-13, y - 5 + off); ctx.lineTo(-19, y + 5 + off);
          ctx.moveTo(6, y); ctx.lineTo(13, y - 5 - off); ctx.lineTo(19, y + 5 - off);
          ctx.stroke();
        }
        // 腹节。
        ctx.fillStyle = grad(ctx, 0, -12, 0, 12, [
          [0, shade(c, 0.35)], [1, shade(c, -0.45)]
        ]);
        ctx.beginPath(); ctx.ellipse(-2, 2, 11, 12, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(8,14,8,0.6)'; ctx.lineWidth = 0.8;
        for (let i = 0; i < 3; i += 1) {
          ctx.beginPath();
          ctx.ellipse(-2, -1 + i * 5, 8 - i, 3, 0, 0.2, Math.PI - 0.2);
          ctx.stroke();
        }
        // 头与毒牙。
        ctx.fillStyle = shade(c, -0.1);
        ctx.beginPath(); ctx.arc(0, -10, 6.5, 0, Math.PI * 2); ctx.fill();
        glowEye(ctx, -3, -12, '#c6ff4d', 1.4);
        glowEye(ctx, 3, -12, '#c6ff4d', 1.4);
        ctx.fillStyle = '#e5ffb0';
        poly(ctx, [[-3, -7], [-5, -2], [-1, -5]]); ctx.fill();
        poly(ctx, [[3, -7], [5, -2], [1, -5]]); ctx.fill();
        softGlow(ctx, -8, 4, 3, '#9be33c', 0.35);
        break;
      }
      case 'golem': {
        // 岩块主体与发光裂隙。
        ctx.fillStyle = grad(ctx, -14, -18 + bob * 0.5, 14, 14, [
          [0, shade(c, 0.35)], [0.5, c], [1, shade(c, -0.5)]
        ]);
        ctx.strokeStyle = 'rgba(8,8,12,0.75)'; ctx.lineWidth = 1.2;
        poly(ctx, [[-12, -14], [4, -18], [14, -10], [13, 10], [2, 15], [-14, 10], [-16, -4]]);
        ctx.fill(); ctx.stroke();
        // 分层岩板。
        ctx.fillStyle = shade(c, -0.28);
        poly(ctx, [[-12, -14], [-2, -16], [1, -6], [-10, -3]]); ctx.fill();
        poly(ctx, [[4, -18], [14, -10], [8, -4], [1, -6]]); ctx.fill();
        // 熔核裂隙。
        ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(-8, -6); ctx.lineTo(-3, -1); ctx.lineTo(-6, 5); ctx.lineTo(4, 9);
        ctx.stroke();
        softGlow(ctx, -3, -1, 4, '#ffb84d', 0.55);
        // 双臂。
        ctx.fillStyle = shade(c, -0.35);
        roundRect(ctx, -18, -8, 6, 16, 2); ctx.fill();
        roundRect(ctx, 12, -8, 6, 16, 2); ctx.fill();
        glowEye(ctx, -5, -11, '#ffe08a', 1.7);
        glowEye(ctx, 5, -11, '#ffe08a', 1.7);
        break;
      }
      case 'caster': {
        // 漂浮斗篷。
        ctx.fillStyle = grad(ctx, 0, -22 + bob, 0, 15, [
          [0, shade(c, 0.32)], [0.5, c], [1, shade(c, -0.55)]
        ]);
        ctx.strokeStyle = 'rgba(10,8,18,0.65)'; ctx.lineWidth = 0.9;
        poly(ctx, [[0, -20 + bob], [12, 14], [6, 11], [0, 15], [-6, 11], [-12, 14]]);
        ctx.fill(); ctx.stroke();
        // 兜帽与暗面。
        ctx.fillStyle = shade(c, -0.35);
        ctx.beginPath(); ctx.arc(0, -18 + bob, 7, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#0b0710';
        ctx.beginPath(); ctx.ellipse(0, -17 + bob, 5, 5.5, 0, 0, Math.PI * 2); ctx.fill();
        glowEye(ctx, -2.4, -18 + bob, '#b6ffff', 1.3);
        glowEye(ctx, 2.4, -18 + bob, '#b6ffff', 1.3);
        // 符文飘带。
        ctx.strokeStyle = 'rgba(255,235,170,0.65)'; ctx.lineWidth = 1;
        for (let i = 0; i < 3; i += 1) {
          const y = -2 + i * 6;
          ctx.beginPath(); ctx.moveTo(-6, y); ctx.lineTo(6, y - 2); ctx.stroke();
        }
        // 法杖与宝珠。
        ctx.strokeStyle = '#c9a86a'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(13, 14); ctx.lineTo(13, -18 + bob); ctx.stroke();
        softGlow(ctx, 13, -21 + bob, 6, '#9be9ff', 0.5);
        ctx.fillStyle = '#d8ffff';
        ctx.beginPath(); ctx.arc(13, -21 + bob, 3.4, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'dragon': {
        const wing = Math.sin(t * 8) * 6;
        // 双层翼膜。
        for (const dir of [-1, 1]) {
          ctx.save(); ctx.scale(dir, 1);
          ctx.fillStyle = grad(ctx, 2, -20 + wing, 26, 6, [
            [0, shade(c, 0.3)], [1, shade(c, -0.55)]
          ]);
          ctx.strokeStyle = 'rgba(8,10,18,0.65)'; ctx.lineWidth = 0.9;
          poly(ctx, [[2, -6], [26, -22 + wing], [18, 7], [7, 0]]); ctx.fill(); ctx.stroke();
          ctx.strokeStyle = 'rgba(255,255,255,0.25)';
          ctx.beginPath(); ctx.moveTo(3, -5); ctx.lineTo(24, -20 + wing); ctx.stroke();
          ctx.restore();
        }
        // 蜿蜒躯干与背刺。
        ctx.fillStyle = grad(ctx, 0, -16, 0, 15, [
          [0, shade(c, 0.35)], [0.5, c], [1, shade(c, -0.5)]
        ]);
        ctx.beginPath(); ctx.ellipse(0, 1, 12, 14, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(8,10,18,0.6)'; ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = shade(c, -0.2);
        for (let i = 0; i < 4; i += 1) {
          poly(ctx, [[-6 + i * 4, -12], [-4 + i * 4, -19 - (i % 2) * 2], [-1 + i * 4, -11]]);
          ctx.fill();
        }
        // 头、角与獠牙。
        ctx.fillStyle = shade(c, 0.1);
        ctx.beginPath(); ctx.ellipse(0, -17 + bob, 8.5, 7, 0, 0, Math.PI * 2); ctx.fill();
        poly(ctx, [[-5, -22 + bob], [-8, -31 + bob], [-2, -24 + bob]]); ctx.fill();
        poly(ctx, [[5, -22 + bob], [8, -31 + bob], [2, -24 + bob]]); ctx.fill();
        ctx.fillStyle = '#f6f2e2';
        poly(ctx, [[-3, -13 + bob], [-1, -8 + bob], [-1, -13 + bob]]); ctx.fill();
        poly(ctx, [[3, -13 + bob], [1, -8 + bob], [1, -13 + bob]]); ctx.fill();
        glowEye(ctx, -4, -18 + bob, '#ffe08a', 1.6);
        glowEye(ctx, 4, -18 + bob, '#ffe08a', 1.6);
        softGlow(ctx, 11, -13 + bob, 4, '#ff9a3c', 0.4);
        break;
      }
      case 'demon': {
        const wing = Math.sin(t * 7) * 5;
        for (const dir of [-1, 1]) {
          ctx.save(); ctx.scale(dir, 1);
          ctx.fillStyle = grad(ctx, 4, -18 + wing, 26, 8, [
            [0, shade(c, 0.28)], [1, shade(c, -0.6)]
          ]);
          ctx.strokeStyle = 'rgba(10,4,12,0.7)'; ctx.lineWidth = 0.9;
          poly(ctx, [[5, -8], [26, -20 + wing], [16, 9], [9, 1]]); ctx.fill(); ctx.stroke();
          ctx.restore();
        }
        // 重甲躯干。
        ctx.fillStyle = grad(ctx, -11, -14 + bob, 11, 13, [
          [0, shade(c, 0.35)], [0.5, c], [1, shade(c, -0.55)]
        ]);
        ctx.strokeStyle = 'rgba(10,4,12,0.75)'; ctx.lineWidth = 1.1;
        poly(ctx, [[-10, -11], [10, -11], [13, 10], [0, 15], [-13, 10]]);
        ctx.fill(); ctx.stroke();
        ctx.strokeStyle = '#ff9ac0'; ctx.lineWidth = 1.1;
        ctx.beginPath(); ctx.moveTo(-6, -5); ctx.lineTo(0, 1); ctx.lineTo(6, -5); ctx.stroke();
        softGlow(ctx, 0, 1, 3.5, '#ff5a72', 0.65);
        // 角颅。
        ctx.fillStyle = grad(ctx, 0, -25 + bob, 0, -12 + bob, [
          [0, shade(c, 0.4)], [1, shade(c, -0.3)]
        ]);
        ctx.beginPath(); ctx.arc(0, -18 + bob, 7.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#f0d6b8';
        poly(ctx, [[-6, -23 + bob], [-10, -32 + bob], [-2, -25 + bob]]); ctx.fill();
        poly(ctx, [[6, -23 + bob], [10, -32 + bob], [2, -25 + bob]]); ctx.fill();
        glowEye(ctx, -3.5, -19 + bob, '#ff6b7a', 1.7);
        glowEye(ctx, 3.5, -19 + bob, '#ff6b7a', 1.7);
        // 利爪。
        ctx.fillStyle = shade(c, -0.4);
        poly(ctx, [[-13, 6], [-18, 14], [-10, 12]]); ctx.fill();
        poly(ctx, [[13, 6], [18, 14], [10, 12]]); ctx.fill();
        break;
      }
      default: { // beast
        const b = bob * 0.4;
        // 四肢与爪。
        ctx.fillStyle = shade(c, -0.35);
        for (const x of [-10, -2, 6]) {
          ctx.fillRect(x, 5 + b, 4, 9);
          ctx.fillStyle = '#e8e3d4';
          ctx.fillRect(x - 1, 13 + b, 5, 2);
          ctx.fillStyle = shade(c, -0.35);
        }
        // 躯干分层毛皮。
        ctx.fillStyle = grad(ctx, -12, -9 + b, 8, 9 + b, [
          [0, shade(c, 0.35)], [0.5, c], [1, shade(c, -0.48)]
        ]);
        ctx.strokeStyle = 'rgba(8,12,10,0.6)'; ctx.lineWidth = 0.9;
        ctx.beginPath(); ctx.ellipse(-2, 0 + b, 13, 9.5, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,0.2)';
        ctx.beginPath(); ctx.moveTo(-11, -3 + b); ctx.quadraticCurveTo(-3, -8 + b, 6, -3 + b); ctx.stroke();
        // 头、鬃毛、獠牙。
        ctx.fillStyle = shade(c, -0.12);
        ctx.beginPath(); ctx.arc(10, -6 + b, 7.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = shade(c, -0.3);
        for (let i = 0; i < 4; i += 1) {
          poly(ctx, [[6 - i * 2, -11 + b], [2 - i * 2, -17 + b], [3 - i * 2, -8 + b]]);
          ctx.fill();
        }
        ctx.fillStyle = '#f4f1e6';
        poly(ctx, [[12, -4 + b], [18, -2 + b], [12, -1 + b]]); ctx.fill();
        poly(ctx, [[12, -7 + b], [17, -9 + b], [14, -5 + b]]); ctx.fill();
        glowEye(ctx, 11, -8 + b, '#ff6b7a', 1.4);
        // 摆尾。
        ctx.fillStyle = shade(c, -0.25);
        ctx.beginPath();
        ctx.moveTo(-13, -2 + b);
        ctx.quadraticCurveTo(-23, -9 + Math.sin(t * 9) * 3, -21, 3 + b);
        ctx.quadraticCurveTo(-18, -1 + b, -13, 3 + b);
        ctx.closePath(); ctx.fill();
        break;
      }
    }

    // 受击闪白：不依赖混合模式，旧内核同样可见。
    if (o.hit) {
      ctx.globalAlpha = 0.34;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.ellipse(0, -3, 12, 13, 0, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  /** 地面固定范围预警：几何中心与半径直接读取真实施法状态，不做视觉追踪。 */
  function drawEnemyTelegraphs(ctx, cam, world, reducedMotion) {
    for (const m of world.monsters) {
      const c = !m.dead && m.casting;
      if (!c) continue;
      const x = c.x - cam.x; const y = c.y - cam.y;
      // 普通怪预警圈收敛：一群同类小怪同时读条时，多个大半径填充会叠加成一块糊球。
      // 因此普通怪只画细线边界 + 进度弧（几乎不填充），Boss 保留完整大范围危险区。
      const boss = Boolean(m.st.boss || m.isBoss);
      const radius = boss ? c.radius : Math.min(c.radius, 82);
      if (x + radius < 0 || y + radius < 0 || x - radius > cam.w || y - radius > cam.h) continue;
      const progress = clamp01(c.progress || 0);
      ctx.save();
      ctx.fillStyle = c.color;
      ctx.globalAlpha = boss ? (0.1 + progress * 0.12) : (0.04 + progress * 0.05);
      ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
      // 亮色地面上先铺深色外圈，再画危险色，固定边界始终可读。
      ctx.globalAlpha = boss ? 0.92 : 0.8;
      ctx.strokeStyle = 'rgba(5, 10, 9, 0.92)'; ctx.lineWidth = boss ? 7 : 4;
      ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = boss ? 0.82 : 0.66;
      ctx.strokeStyle = c.color; ctx.lineWidth = boss ? 3 : 1.6;
      ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.stroke();
      // 减少动态效果时保留静态边界和进度弧，省略收缩圆；两种模式都可明确躲避。
      if (!reducedMotion && boss) {
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, Math.max(3, radius * (1 - progress)), 0, Math.PI * 2); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#f4d58a'; ctx.lineWidth = boss ? 3 : 2;
      ctx.beginPath(); ctx.arc(x, y, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress); ctx.stroke();
      if (boss) { ctx.beginPath(); ctx.moveTo(x - 6, y); ctx.lineTo(x + 6, y); ctx.moveTo(x, y - 6); ctx.lineTo(x, y + 6); ctx.stroke(); }
      ctx.restore();
    }
  }

  /** 怪物头顶的短技能名与真实读条进度。 */
  function drawMonsterCast(ctx, m, cam) {
    const c = m.casting;
    if (!c || m.dead) return;
    const x = m.x - cam.x;
    const baseY = m.y - cam.y - 26 * m.st.size - 12;
    const w = m.st.boss ? 82 : 54;
    const y = baseY - 17;
    ctx.save();
    ctx.font = `bold ${m.st.boss ? 11 : 10}px "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.82)';
    const label = `${c.name} ${Math.max(0, c.remaining).toFixed(1)}s`;
    ctx.strokeText(label, x, y - 4); ctx.fillStyle = c.color; ctx.fillText(label, x, y - 4);
    ctx.fillStyle = 'rgba(0,0,0,0.72)'; ctx.fillRect(x - w / 2, y, w, 5);
    ctx.fillStyle = c.color; ctx.fillRect(x - w / 2, y, w * clamp01(c.progress || 0), 5);
    ctx.strokeStyle = '#f4d58a'; ctx.lineWidth = 1; ctx.strokeRect(x - w / 2, y, w, 5);
    ctx.restore();
  }

  /** 怪物血条与名字。 */
  function drawMonsterBar(ctx, m, cam) {
    const st = m.st;
    const x = m.x - cam.x;
    const y = m.y - cam.y - 26 * st.size - 12;
    const ratio = clamp01(m.hp / m.maxHp);
    const elite = st.boss || m.isBoss || st.rank === 'elite';
    // 密集小怪名牌防堆叠：普通怪仅在满血受伤、被锁定或镜头中心附近才显示名字，
    // 远处满血杂兵只保留血条，避免“回声居民 Lv.165”刷屏盖住战斗画面。
    const px = (cam && typeof cam.w === 'number') ? cam.w / 2 : x;
    const py = (cam && typeof cam.h === 'number') ? cam.h / 2 : y;
    const near = Math.abs(x - px) < 120 && Math.abs(y - py) < 100;
    const hurt = ratio < 0.999;
    const focused = Boolean(m.targeted || m.lock || m.hit > 0);
    const showName = elite || hurt || focused || near;

    const w = elite ? 96 : (showName ? 46 : 34);
    const h = elite ? 7 : 4;
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(x - w / 2 - 1, y - 1, w + 2, h + 2);
    const barGrad = ctx.createLinearGradient ? ctx.createLinearGradient(x - w / 2, y, x + w / 2, y) : null;
    if (barGrad && barGrad.addColorStop) {
      barGrad.addColorStop(0, elite ? '#c92a45' : (ratio > 0.5 ? '#2e9c63' : (ratio > 0.25 ? '#c99a2e' : '#c93b4d')));
      barGrad.addColorStop(1, elite ? '#ff6b82' : (ratio > 0.5 ? '#7ce6a6' : (ratio > 0.25 ? '#ffe08a' : '#ff8a9a')));
      ctx.fillStyle = barGrad;
    } else ctx.fillStyle = elite ? '#ff4d6a' : (ratio > 0.5 ? '#58d68d' : (ratio > 0.25 ? '#ffd166' : '#ff6b6b'));
    ctx.fillRect(x - w / 2, y, w * ratio, h);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(x - w / 2, y, w * ratio, Math.max(1, h * 0.35));
    if (!showName) return;
    ctx.font = `${elite ? 12 : 10}px "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    const label = `${st.name} Lv.${st.lv}`;
    const measured = ctx.measureText ? ctx.measureText(label) : null;
    const tw = measured && typeof measured.width === 'number' ? measured.width : (label.length * 7);
    const lx = labelX(x, tw / 2 + 4, cam);
    ctx.fillStyle = 'rgba(6,8,10,0.6)';
    roundRect(ctx, lx - tw / 2 - 4, y - 15, tw + 8, 13, 4);
    ctx.fill();
    ctx.fillStyle = elite ? '#ffd166' : 'rgba(255,255,255,0.9)';
    ctx.fillText(label, lx, y - 5);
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

  /** 贴边名字内收到视口内，避免 NPC / 怪物 / 侠客名牌在屏幕左右缘被裁切。 */
  function labelX(x, halfWidth, cam) {
    if (!cam || !cam.w) return x;
    // pad 按名字半宽取，保证整块名牌都在视口内；极端长名最多退到中线，不做 64px 硬上限。
    const pad = Math.min(cam.w / 2 - 4, halfWidth + 8);
    return Math.max(pad, Math.min(cam.w - pad, x));
  }

  function drawNpc(ctx, n, cam, t) {
    const x = n.x - cam.x;
    const y = n.y - cam.y;
    if (n.fixture) {
      // 住宅功能点画成立体设施 + 悬浮符文标记，不再用程序化 Q 版小人出戏。
      const pulse = 0.5 + 0.5 * Math.sin(t * 2 + n.x);
      if (ctx.createRadialGradient) {
        const g = ctx.createRadialGradient(x, y - 4, 2, x, y - 4, 34);
        g.addColorStop(0, n.fixture === 'bed' ? 'rgba(101,217,208,0.3)' : 'rgba(214,181,109,0.32)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.save(); ctx.globalAlpha = 0.5 + pulse * 0.3; ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y - 4, 34, 0, Math.PI * 2); ctx.fill(); ctx.restore();
      }
      ctx.save();
      ctx.translate(x, y - 30 - pulse * 3);
      ctx.strokeStyle = n.fixture === 'bed' ? '#65d9d0' : '#d6b56d';
      ctx.lineWidth = 2; ctx.fillStyle = 'rgba(10,18,20,0.82)';
      ctx.beginPath(); ctx.arc(0, 0, 15, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.rotate(t * 0.4 * (n.fixture === 'bed' ? -1 : 1));
      ctx.lineWidth = 1; ctx.globalAlpha = 0.7;
      ctx.beginPath(); ctx.arc(0, 0, 19, 0.4, 2.4); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, 19, 3.5, 5.6); ctx.stroke();
      ctx.restore();
      // 设施符号：床=卧榻纹，展台=剑与宝石。
      ctx.save(); ctx.translate(x, y - 30 - pulse * 3);
      ctx.strokeStyle = '#ffe9a8'; ctx.fillStyle = '#ffe9a8'; ctx.lineWidth = 1.8;
      if (n.fixture === 'bed') {
        ctx.fillRect(-8, 2, 16, 3); ctx.fillRect(-8, -6, 16, 3);
        ctx.beginPath(); ctx.moveTo(-8, -6); ctx.lineTo(-8, 5); ctx.moveTo(-4, -6); ctx.lineTo(-4, -2); ctx.moveTo(4, -6); ctx.lineTo(4, -2); ctx.stroke();
      } else {
        ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(2, -2); ctx.lineTo(0, 7); ctx.lineTo(-2, -2); ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.moveTo(-6, 3); ctx.lineTo(6, 3); ctx.stroke();
      }
      ctx.restore();
    } else {
      const sprite = root.LG.sprites ? root.LG.sprites.npcSprite(n.name) : null;
      if (!drawSpriteFigure(ctx, sprite, x, y + 16, 42, { alpha: 1 })) {
        drawHumanoid(ctx, { x, y, color: n.color, accent: n.accent, weapon: n.weapon, walk: 0, swing: 0 });
      }
    }
    ctx.font = '11px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffe9a8';
    const measured = ctx.measureText ? ctx.measureText(n.name) : null;
    const half = (measured && typeof measured.width === 'number' ? measured.width : n.name.length * 6) / 2;
    ctx.fillText(n.name, labelX(x, half, cam), y - (n.fixture ? 60 : 34) - Math.sin(t * 2 + n.x) * 1.5);
  }

  /* ───────────────────────── 特效 ───────────────────────── */

  /** 六阶以上技能特效：旋转符环、星芒碎片与放射光束。 */
  function drawAscendFx(ctx, x, y, e, k) {
    const tier = Math.min(10, e.tier || 1);
    if (tier < 6) return;
    const step = tier - 5;
    const color = ASCEND_COLORS[step - 1] || e.color;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.globalAlpha = (1 - k) * 0.75;
    ctx.lineWidth = 2 + step * 0.4;
    ctx.beginPath();
    ctx.arc(x, y, e.r * (0.7 + 0.45 * k), k * 3, k * 3 + 2.4);
    ctx.stroke();
    const shards = 4 + step;
    for (let i = 0; i < shards; i += 1) {
      const a = k * 2 + i * Math.PI * 2 / shards;
      const px = x + Math.cos(a) * e.r * (0.85 + 0.35 * k);
      const py = y + Math.sin(a) * e.r * (0.85 + 0.35 * k);
      starShape(ctx, px, py, 4, 3 + step * 0.7, 1.1, a);
      ctx.fill();
    }
    ctx.globalAlpha = (1 - k) * 0.3;
    ctx.lineWidth = 1.2;
    for (let i = 0; i < step + 2; i += 1) {
      const a = k + i * Math.PI * 2 / (step + 2);
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * e.r * 0.35, y + Math.sin(a) * e.r * 0.35);
      ctx.lineTo(x + Math.cos(a) * e.r * 1.25, y + Math.sin(a) * e.r * 1.25);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * 绘制特效。
   * @param {object} e {kind, x, y, r, color, t, dur, tier}
   */
  function drawEffect(ctx, e, cam) {
    const k = clamp01(e.t / e.dur);
    const x = e.x - cam.x;
    const y = e.y - cam.y;
    drawAscendFx(ctx, x, y, e, k);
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
      ctx.globalAlpha = (1 - k) * (e.tier >= 6 ? 0.28 : 0.55);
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
    } else if (e.kind === 'blade') {
      ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x - e.r, y + 12); ctx.lineTo(x + e.r * (k * 2 - 1), y - 18); ctx.stroke();
    } else if (e.kind === 'whirl') {
      ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, e.r * 0.75, k * Math.PI * 3, k * Math.PI * 3 + Math.PI * 1.4); ctx.stroke();
    } else if (e.kind === 'shield') {
      ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x, y - e.r * 0.65); ctx.lineTo(x + e.r * 0.5, y - e.r * 0.25); ctx.lineTo(x + e.r * 0.35, y + e.r * 0.45); ctx.lineTo(x, y + e.r * 0.7); ctx.lineTo(x - e.r * 0.35, y + e.r * 0.45); ctx.lineTo(x - e.r * 0.5, y - e.r * 0.25); ctx.closePath(); ctx.stroke();
    } else if (e.kind === 'rage') {
      ctx.lineWidth = 3; for (let i = 0; i < 4; i += 1) { const a = i * Math.PI / 2 + k; ctx.beginPath(); ctx.moveTo(x + Math.cos(a) * 12, y + Math.sin(a) * 12); ctx.lineTo(x + Math.cos(a) * e.r, y + Math.sin(a) * e.r); ctx.stroke(); }
    } else if (e.kind === 'frost') {
      ctx.lineWidth = 2; for (let i = 0; i < 6; i += 1) { const a = i * Math.PI / 3; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * e.r * 0.65, y + Math.sin(a) * e.r * 0.65); ctx.stroke(); }
    } else if (e.kind === 'rune' || e.kind === 'squareRune') {
      ctx.lineWidth = 2; const sides = e.kind === 'rune' ? 6 : 4; ctx.beginPath();
      for (let i = 0; i <= sides; i += 1) { const a = i * Math.PI * 2 / sides + k * 0.5; const px = x + Math.cos(a) * e.r * 0.6; const py = y + Math.sin(a) * e.r * 0.6; if (!i) ctx.moveTo(px, py); else ctx.lineTo(px, py); } ctx.stroke();
    } else if (e.kind === 'summonFx') {
      ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(x, y + 12, e.r * 0.6, e.r * 0.25, 0, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(x, y + 8); ctx.lineTo(x, y - e.r * (0.3 + k * 0.5)); ctx.stroke();
    } else if (e.kind === 'healRing' || e.kind === 'renew') {
      ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(x, y, e.r * (0.25 + k * 0.5), e.r * 0.3, 0, 0, Math.PI * 2); ctx.stroke();
      const n = e.kind === 'renew' ? 4 : 2; for (let i = 0; i < n; i += 1) { ctx.beginPath(); ctx.moveTo(x - 7 + i * 5, y - 18 - i * 4); ctx.lineTo(x + 7 + i * 5, y - 18 - i * 4); ctx.moveTo(x + i * 5, y - 25 - i * 4); ctx.lineTo(x + i * 5, y - 11 - i * 4); ctx.stroke(); }
    } else if (e.kind === 'bones') {
      ctx.lineWidth = 3; for (const d of [-1, 1]) { ctx.beginPath(); ctx.moveTo(x + d * 18, y - 24); ctx.lineTo(x - d * 18, y + 12); ctx.stroke(); ctx.beginPath(); ctx.arc(x + d * 18, y - 24, 4, 0, Math.PI * 2); ctx.stroke(); }
    } else if (e.kind === 'revive') {
      ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(x, y, e.r * (1 - k * 0.4), -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * k); ctx.stroke();
    } else if (e.kind === 'iconBurst') {
      // 技能图标弹出：从角色上方浮起并放大，配合写实图标强化释放反馈。
      const iconImg = root.LG.sprites ? root.LG.sprites.skillIcon(e.icon) : null;
      const rise = 34 * k;
      const size = 30 + 14 * Math.sin(Math.min(1, k * 2) * Math.PI / 2);
      ctx.globalAlpha = (1 - k) * 0.95;
      if (iconImg && typeof ctx.drawImage === 'function') {
        ctx.drawImage(iconImg, x - size / 2, y - 30 - rise - size / 2, size, size);
      } else {
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y - 30 - rise, size / 2, 0, Math.PI * 2); ctx.stroke();
      }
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
    const tier = Math.min(10, p.tier || 1);
    if (tier >= 6) {
      const step = tier - 5;
      const dx = (p.tx || p.x) - p.x;
      const dy = (p.ty || p.y) - p.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = dx / len;
      const ny = dy / len;
      const tail = 20 + step * 8;
      ctx.save();
      ctx.globalAlpha = 0.3 + step * 0.05;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.size + step * 0.7;
      ctx.beginPath();
      ctx.moveTo(x - nx * tail, y - ny * tail);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = ASCEND_COLORS[step - 1] || p.color;
      starShape(ctx, x, y, 4, p.size + step * 1.6, p.size * 0.5, len * 0.02);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = p.color;
    }
    if (p.gun || p.kind === 'gun') {
      ctx.strokeStyle = p.color; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x - 14, y + 3); ctx.lineTo(x + 5, y - 1); ctx.stroke();
      ctx.fillRect(x - 2, y - 3, 6, 6);
    } else {
      ctx.beginPath();
      ctx.arc(x, y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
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

  /**
   * 玩家名牌：带底衬、等级徽章与身份点缀（首富 / 挑战者 / 协战）。
   * @param {object} o {x, y, name, level, tone, badge, active}
   */
  function drawNamePlate(ctx, o, cam) {
    const y = o.y;
    const tone = o.tone || '#7ff0c0';
    const label = `${o.name} Lv.${o.level}${o.clsName ? ' · ' + o.clsName : ''}`;
    ctx.save();
    ctx.font = 'bold 11px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    const measured = ctx.measureText ? ctx.measureText(label) : null;
    const tw = measured && typeof measured.width === 'number' ? measured.width : (label.length * 7);
    const w = tw + 16;
    const x = labelX(o.x, w / 2, cam);
    // 底衬 + 左侧身份色条。
    ctx.fillStyle = 'rgba(6,10,12,0.72)';
    roundRect(ctx, x - w / 2, y - 12, w, 16, 5);
    ctx.fill();
    ctx.strokeStyle = o.active ? '#ff4d6a' : 'rgba(255,255,255,0.16)';
    ctx.lineWidth = o.active ? 1.6 : 1;
    ctx.stroke();
    ctx.fillStyle = tone;
    roundRect(ctx, x - w / 2 + 1, y - 11, 3, 14, 1.5);
    ctx.fill();
    ctx.fillStyle = tone;
    ctx.fillText(label, x + 2, y);
    if (o.badge) {
      ctx.font = '9px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = '#ffd166';
      ctx.fillText(o.badge, x, y - 15);
    }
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
    THEMES, theme, drawGround, drawDeco, drawObstacle, drawCity, drawHome, drawHumanoid, drawPortrait, drawFashionOverlay, drawSpriteFigure, drawPlayer, drawSummon,
    drawMonsterShape, drawMonsterBar, drawEnemyTelegraphs, drawMonsterCast, drawDrop, drawNpc, drawEffect, drawProjectile, drawText, drawNamePlate,
    drawAscendAura, drawAscendFx, ASCEND_COLORS,
    roundRect, shade, hash2, clamp01
  });
}(typeof self !== 'undefined' ? self : this));
