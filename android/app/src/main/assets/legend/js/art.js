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
    town: { ground: '#111b1a', patch: '#1c2a27', deco: '#31443e', deco2: '#d6b56d', obstacle: 'none', fog: 'rgba(7,18,17,0.12)' },
    citadel: { ground: '#382e24', patch: '#463a2c', deco: '#5e4d38', deco2: '#d6b56d', obstacle: 'wall', fog: 'rgba(90,60,20,0.18)' },
    // —— 轮回十图：二转至十转主题，障碍形状复用已有绘制分支，保证双端渲染零新增依赖 ——
    ember: { ground: '#331610', patch: '#492016', deco: '#7a3520', deco2: '#ff8a4c', obstacle: 'rock', fog: 'rgba(150,50,20,0.3)' },
    frost: { ground: '#28394d', patch: '#354a62', deco: '#b9d2e8', deco2: '#eaf6ff', obstacle: 'pine', fog: 'rgba(200,225,255,0.22)' },
    storm: { ground: '#241d3a', patch: '#302750', deco: '#6452a0', deco2: '#c9a0ff', obstacle: 'spire', fog: 'rgba(120,80,220,0.3)' },
    blood: { ground: '#37131c', patch: '#4c1c25', deco: '#7d2434', deco2: '#ff5a72', obstacle: 'tree', fog: 'rgba(150,25,50,0.32)' },
    star: { ground: '#181d38', patch: '#232a4c', deco: '#48608f', deco2: '#a8d8ff', obstacle: 'spire', fog: 'rgba(60,90,180,0.3)' },
    blight: { ground: '#20301c', patch: '#2b4226', deco: '#52713a', deco2: '#a8e86a', obstacle: 'reed', fog: 'rgba(90,140,50,0.3)' },
    time: { ground: '#2d2a20', patch: '#3c3829', deco: '#6b5e3e', deco2: '#ffe9a8', obstacle: 'wall', fog: 'rgba(180,150,70,0.24)' },
    void: { ground: '#150f24', patch: '#1f1533', deco: '#3d2a5e', deco2: '#b478f0', obstacle: 'spire', fog: 'rgba(40,15,70,0.45)' },
    throne: { ground: '#332a17', patch: '#453a20', deco: '#8a7440', deco2: '#ffe08a', obstacle: 'wall', fog: 'rgba(220,180,90,0.26)' }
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

  /* ───────────────────────── 科技主城与住宅 ───────────────────────── */

  function drawCity(ctx, cam, world) {
    ctx.save();
    // 低密可玩地面：64 以上主通道、青黑铺装与玄金导向线。
    ctx.fillStyle = '#22312d';
    ctx.fillRect(330 - cam.x, 470 - cam.y, 1070, 96);
    ctx.fillRect(652 - cam.x, 250 - cam.y, 96, 700);
    ctx.fillRect(430 - cam.x, 650 - cam.y, 920, 82);
    ctx.strokeStyle = 'rgba(101,217,208,0.22)'; ctx.lineWidth = 1;
    ctx.setLineDash([12, 16]);
    for (const y of [500, 690]) { ctx.beginPath(); ctx.moveTo(350 - cam.x, y - cam.y); ctx.lineTo(1370 - cam.x, y - cam.y); ctx.stroke(); }
    ctx.setLineDash([]);
    // 天穹枢是城市中心，不改变中心出生坐标。
    const cx = 700 - cam.x; const cy = 500 - cam.y;
    ctx.strokeStyle = '#65d9d0'; ctx.lineWidth = 2; ctx.globalAlpha = 0.6;
    ctx.beginPath(); ctx.ellipse(cx, cy, 56, 24, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(cx, cy, 34, 14, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1; ctx.fillStyle = '#d6b56d'; ctx.fillRect(cx - 3, cy - 56, 6, 58);
    const buildings = world.buildings.slice().sort((a, b) => a.y - b.y);
    for (const b of buildings) {
      const x = b.x - cam.x; const y = b.y - cam.y; const z = b.z || 130;
      if (x + b.w < -80 || y + b.h < -80 || x > cam.w + 80 || y - z > cam.h + 80) continue;
      ctx.fillStyle = 'rgba(0,0,0,0.32)'; ctx.fillRect(x + 12, y + 12, b.w + 14, b.h + 12);
      const grad = ctx.createLinearGradient ? ctx.createLinearGradient(x, y - z, x + b.w, y + b.h) : null;
      if (grad && grad.addColorStop) { grad.addColorStop(0, '#263b37'); grad.addColorStop(0.55, '#142320'); grad.addColorStop(1, '#0b1413'); ctx.fillStyle = grad; }
      else ctx.fillStyle = '#142320';
      ctx.fillRect(x, y - z, b.w, b.h + z);
      ctx.fillStyle = '#0a1212';
      ctx.beginPath(); ctx.moveTo(x + b.w, y - z); ctx.lineTo(x + b.w + 16, y - z - 12); ctx.lineTo(x + b.w + 16, y + b.h - 12); ctx.lineTo(x + b.w, y + b.h); ctx.closePath(); ctx.fill();
      ctx.fillStyle = b.kind === 'blade' ? '#314a43' : '#263d38';
      ctx.beginPath(); ctx.moveTo(x, y - z); ctx.lineTo(x + 16, y - z - 12); ctx.lineTo(x + b.w + 16, y - z - 12); ctx.lineTo(x + b.w, y - z); ctx.closePath(); ctx.fill();
      if (b.kind === 'blade') { ctx.fillStyle = '#d6b56d'; ctx.fillRect(x + b.w * 0.48, y - z - 36, 3, 36); }
      if (b.kind === 'step') { ctx.fillStyle = '#1b2d29'; ctx.fillRect(x + b.w * 0.18, y - z - 24, b.w * 0.64, 24); }
      if (b.kind === 'twin') { ctx.fillStyle = '#1a2c29'; ctx.fillRect(x + b.w * 0.43, y - z - 34, b.w * 0.14, 34); }
      ctx.fillStyle = 'rgba(101,217,208,0.35)';
      for (let wy = y - z + 18; wy < y + b.h - 20; wy += 28) {
        for (let wx = x + 12; wx < x + b.w - 8; wx += 26) ctx.fillRect(wx, wy, 10, 3);
      }
      ctx.strokeStyle = 'rgba(244,213,138,0.34)'; ctx.strokeRect(x, y - z, b.w, b.h + z);
      ctx.fillStyle = '#a7b5ae'; ctx.font = '10px "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(b.name, x + b.w / 2, y + b.h + 16);
    }
    ctx.restore();
  }

  function drawHome(ctx, cam, world) {
    const id = world.homeId; const w = world.w; const h = world.h;
    ctx.save(); ctx.fillStyle = '#0a1211'; ctx.fillRect(0, 0, cam.w, cam.h);
    ctx.fillStyle = '#24342f'; ctx.fillRect(70 - cam.x, 60 - cam.y, w - 140, h - 120);
    ctx.strokeStyle = '#d6b56d'; ctx.lineWidth = 3; ctx.strokeRect(70 - cam.x, 60 - cam.y, w - 140, h - 120);
    const wall = (x, y, rw, rh) => { ctx.fillStyle = '#101d1a'; ctx.fillRect(x - cam.x, y - cam.y, rw, rh); ctx.strokeStyle = 'rgba(101,217,208,0.25)'; ctx.strokeRect(x - cam.x, y - cam.y, rw, rh); };
    if (id === 'apartment') {
      wall(520, 90, 12, 540); wall(540, 410, 350, 12);
    } else if (id === 'mansion') {
      wall(390, 90, 12, 540); wall(700, 90, 12, 540); wall(90, 410, 900, 12);
    } else {
      wall(330, 90, 12, 540); wall(760, 90, 12, 540); wall(90, 260, 880, 12); wall(90, 500, 880, 12);
      ctx.fillStyle = '#182b25'; ctx.fillRect(380 - cam.x, 300 - cam.y, 330, 160);
      ctx.strokeStyle = '#65d9d0'; ctx.beginPath(); ctx.ellipse(545 - cam.x, 380 - cam.y, 75, 34, 0, 0, Math.PI * 2); ctx.stroke();
    }
    // 床与生息锚点。
    ctx.fillStyle = '#e8e5d8'; ctx.fillRect(190 - cam.x, 180 - cam.y, 150, 88);
    ctx.fillStyle = '#65d9d0'; ctx.fillRect(202 - cam.x, 192 - cam.y, 48, 64);
    ctx.fillStyle = '#a7b5ae'; ctx.font = '12px "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center'; ctx.fillText('生息床铺', 265 - cam.x, 292 - cam.y);
    const state = world.homeState;
    const racks = state && state.racks && state.racks[id] || {}; const displays = state && state.displays && state.displays[id] || {};
    const count = id === 'apartment' ? 2 : id === 'mansion' ? 4 : 8; const dc = id === 'apartment' ? 1 : id === 'mansion' ? 3 : 6;
    for (let i = 0; i < count; i += 1) {
      const x = 690 + (i % 4) * 62; const y = 170 + Math.floor(i / 4) * 86;
      ctx.fillStyle = '#17211e'; ctx.fillRect(x - cam.x, y - cam.y, 44, 58); ctx.strokeStyle = racks[i] ? '#d6b56d' : '#41534d'; ctx.strokeRect(x - cam.x, y - cam.y, 44, 58);
      if (racks[i]) { ctx.strokeStyle = '#e8e5d8'; ctx.beginPath(); ctx.moveTo(x + 22 - cam.x, y + 10 - cam.y); ctx.lineTo(x + 22 - cam.x, y + 45 - cam.y); ctx.stroke(); }
    }
    for (let i = 0; i < dc; i += 1) {
      const x = 650 + i * 58; const y = 550;
      ctx.fillStyle = displays[i] ? 'rgba(101,217,208,0.18)' : '#17211e'; ctx.fillRect(x - cam.x, y - cam.y, 42, 54); ctx.strokeStyle = displays[i] ? '#65d9d0' : '#41534d'; ctx.strokeRect(x - cam.x, y - cam.y, 42, 54);
    }
    ctx.fillStyle = '#a7b5ae'; ctx.fillText('装备架 / 神器展台', 800 - cam.x, 632 - cam.y);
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
    const fashion = o.fashion || {};
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.scale(face * s, s);
    if (o.dead) ctx.globalAlpha = 0.45;
    // 影子
    ctx.fillStyle = 'rgba(0,0,0,0.32)';
    ctx.beginPath();
    ctx.ellipse(0, 16, 13, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    // 黑天神之翼：在身体后方展开，随朝向翻转
    if (fashion.wings === 'dark-wings') {
      ctx.save();
      ctx.strokeStyle = '#6d28d9';
      ctx.lineWidth = 1.2;
      for (const dir of [-1, 1]) {
        ctx.save();
        ctx.scale(dir, 1);
        ctx.fillStyle = '#0b0810';
        ctx.beginPath();
        ctx.moveTo(6, -10 + bob);
        ctx.quadraticCurveTo(28, -34 + bob, 38, -12 + bob);
        ctx.quadraticCurveTo(30, -14 + bob, 26, 2 + bob);
        ctx.quadraticCurveTo(22, -6 + bob, 17, 10 + bob);
        ctx.quadraticCurveTo(13, -2 + bob, 6, 6 + bob);
        ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }
    // 腿
    const legOff = Math.sin((o.walk || 0) * 10) * 4;
    ctx.fillStyle = '#2b2f3a';
    ctx.fillRect(-7, 6 + (legOff > 0 ? 0 : legOff * 0.4), 5, 10);
    ctx.fillRect(2, 6 + (legOff < 0 ? 0 : -legOff * 0.4), 5, 10);
    // 披风
    ctx.fillStyle = fashion.cloak === 'ember-cloak' ? '#7a1f1f' : (o.accent || '#ffffff');
    ctx.globalAlpha *= 0.75;
    ctx.beginPath();
    ctx.moveTo(-9, -8 + bob);
    ctx.lineTo(-14, 12);
    ctx.lineTo(-4, 9);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = o.dead ? 0.45 : 1;
    // 躯干
    ctx.fillStyle = fashion.armor === 'dark-armor' ? '#14101c' : (o.color || '#ff7a59');
    roundRect(ctx, -9, -10 + bob, 18, 18, 5);
    ctx.fill();
    // 黑暗神·铠甲的肩甲与胸甲纹路
    if (fashion.armor === 'dark-armor') {
      ctx.fillStyle = '#241735';
      roundRect(ctx, -12, -13 + bob, 8, 9, 3); ctx.fill();
      roundRect(ctx, 4, -13 + bob, 8, 9, 3); ctx.fill();
      ctx.fillStyle = '#a855f7';
      ctx.fillRect(-12, -13 + bob, 8, 2);
      ctx.fillRect(4, -13 + bob, 8, 2);
      ctx.strokeStyle = '#6d28d9'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, -7 + bob); ctx.lineTo(0, 3 + bob); ctx.stroke();
    }
    // 腰带
    ctx.fillStyle = '#1f232d';
    ctx.fillRect(-9, 2 + bob, 18, 3);
    // 头
    ctx.fillStyle = '#f2d2b0';
    ctx.beginPath();
    ctx.arc(0, -17 + bob, 7, 0, Math.PI * 2);
    ctx.fill();
    // 头发 / 头盔
    ctx.fillStyle = fashion.armor === 'dark-armor' ? '#1c1330' : (o.hair || '#3a2b22');
    ctx.beginPath();
    ctx.arc(0, -19 + bob, 7.4, Math.PI, Math.PI * 2);
    ctx.fill();
    if (fashion.armor === 'dark-armor') {
      ctx.fillStyle = '#a855f7';
      ctx.fillRect(-4, -22 + bob, 8, 2);
      ctx.fillStyle = '#6d28d9';
      ctx.fillRect(-6, -17 + bob, 12, 2);
    }
    // 霜穹王冠
    if (fashion.head === 'frost-crown') {
      ctx.fillStyle = '#b9e2ff';
      ctx.beginPath();
      ctx.moveTo(-8, -22 + bob); ctx.lineTo(-5, -29 + bob); ctx.lineTo(0, -24 + bob);
      ctx.lineTo(5, -29 + bob); ctx.lineTo(8, -22 + bob); ctx.closePath(); ctx.fill();
    }
    // 手臂 + 武器
    const swing = o.swing || 0;
    ctx.save();
    ctx.translate(8, -6 + bob);
    ctx.rotate(-0.5 + swing * 1.9);
    ctx.fillStyle = fashion.armor === 'dark-armor' ? '#1c1330' : (o.color || '#ff7a59');
    ctx.fillRect(-2, 0, 4, 10);
    drawWeapon(ctx, fashion.weapon === 'night-blade' ? 'darkblade' : (o.weapon || 'sword'), o.accent);
    ctx.restore();
    ctx.restore();
  }

  function drawWeapon(ctx, kind, accent) {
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
      walk: p.walk, swing: p.swing, weapon: p.weapon, dead: p.dead,
      fashion: p.fashion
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

  /** 地面固定范围预警：几何中心与半径直接读取真实施法状态，不做视觉追踪。 */
  function drawEnemyTelegraphs(ctx, cam, world, reducedMotion) {
    for (const m of world.monsters) {
      const c = !m.dead && m.casting;
      if (!c) continue;
      const x = c.x - cam.x; const y = c.y - cam.y;
      if (x + c.radius < 0 || y + c.radius < 0 || x - c.radius > cam.w || y - c.radius > cam.h) continue;
      const progress = clamp01(c.progress || 0);
      ctx.save();
      ctx.fillStyle = c.color;
      ctx.globalAlpha = 0.1 + progress * 0.12;
      ctx.beginPath(); ctx.arc(x, y, c.radius, 0, Math.PI * 2); ctx.fill();
      // 熔岩与亮色地面上先铺深色外圈，再画危险色，固定边界始终可读。
      ctx.globalAlpha = 0.92; ctx.strokeStyle = 'rgba(5, 10, 9, 0.92)'; ctx.lineWidth = m.st.boss ? 7 : 6;
      ctx.beginPath(); ctx.arc(x, y, c.radius, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 0.82;
      ctx.strokeStyle = c.color; ctx.lineWidth = m.st.boss ? 3 : 2;
      ctx.beginPath(); ctx.arc(x, y, c.radius, 0, Math.PI * 2); ctx.stroke();
      // 减少动态效果时保留静态边界和进度弧，省略收缩圆；两种模式都可明确躲避。
      if (!reducedMotion) {
        ctx.globalAlpha = 0.8;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, Math.max(3, c.radius * (1 - progress)), 0, Math.PI * 2); ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#f4d58a'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, y, c.radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x - 6, y); ctx.lineTo(x + 6, y); ctx.moveTo(x, y - 6); ctx.lineTo(x, y + 6); ctx.stroke();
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
    THEMES, theme, drawGround, drawDeco, drawObstacle, drawCity, drawHome, drawHumanoid, drawPlayer, drawSummon,
    drawMonsterShape, drawMonsterBar, drawEnemyTelegraphs, drawMonsterCast, drawDrop, drawNpc, drawEffect, drawProjectile, drawText,
    roundRect, shade, hash2, clamp01
  });
}(typeof self !== 'undefined' ? self : this));
