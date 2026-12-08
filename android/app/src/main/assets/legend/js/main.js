'use strict';

/**
 * 《烬火纪元》启动与主循环：存档读写、输入、音效、帧循环与界面接线。
 * 纯本地：只读写 localStorage，不发起任何网络请求。
 */
(function (root) {
  const LG = root.LG;
  const DATA = LG.DATA;
  const L = LG.logic;
  const STORAGE_KEY = 'buddy.legend.save.v1';

  const $ = (sel) => document.querySelector(sel);
  let save = null;
  let world = null;
  let ui = null;
  let selectedClass = 'warrior';
  let saveTimer = 0;
  let pendingSave = false;
  let lastSfx = 0;
  let audio = null;
  let siegeLeaveTimer = 0;

  /* ───────────── 存档 ───────────── */

  function loadSave() {
    try {
      const raw = root.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return L.normalizeSave(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  function writeSave() {
    if (!save) return;
    try {
      save.lastOnline = Date.now();
      root.localStorage.setItem(STORAGE_KEY, JSON.stringify(save));
    } catch { /* 存储不可用时静默降级 */ }
  }

  function scheduleSave() {
    pendingSave = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { pendingSave = false; writeSave(); }, 600);
  }

  /* ───────────── 音效（WebAudio 合成，无外部素材） ───────────── */

  const SFX = Object.freeze({
    hit: [220, 0.05, 'square'], shoot: [520, 0.06, 'triangle'], skill: [660, 0.12, 'sine'],
    kill: [180, 0.08, 'sawtooth'], pick: [880, 0.05, 'sine'], drop: [740, 0.14, 'triangle'],
    level: [523, 0.3, 'sine'], boss: [140, 0.5, 'sawtooth'], death: [110, 0.4, 'sawtooth'],
    potion: [400, 0.1, 'sine'], equip: [600, 0.07, 'triangle']
  });

  function sfx(name) {
    if (!save || !save.settings.sound) return;
    const def = SFX[name];
    if (!def) return;
    const now = Date.now();
    if (now - lastSfx < 60) return;
    lastSfx = now;
    try {
      if (!audio) {
        const Ctx = root.AudioContext || root.webkitAudioContext;
        if (!Ctx) return;
        audio = new Ctx();
      }
      if (audio.state === 'suspended') audio.resume();
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = def[2];
      osc.frequency.value = def[0];
      gain.gain.setValueAtTime(0.06, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0008, audio.currentTime + def[1]);
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start();
      osc.stop(audio.currentTime + def[1]);
    } catch { /* 音频不可用时静默 */ }
  }

  /* ───────────── 接线 ───────────── */

  function checkAchievements() {
    const fresh = L.checkAchievements(save);
    for (const id of fresh) {
      const a = DATA.ACHIEVEMENTS.find((x) => x.id === id);
      if (!a) continue;
      ui.toast(`成就达成：${a.name}（元宝 +${a.gems}）`, 'warn');
      ui.log(`【成就】${a.name} —— ${a.desc}，获得元宝 ${a.gems}。`, 'level');
      sfx('level');
    }
    if (fresh.length) ui.refreshTop();
  }

  function onChanged() {
    checkAchievements();
    ui.refreshTop();
    scheduleSave();
  }

  /** 视野档位 → 镜头缩放（越小看得越广）。 */
  const VIEW_ZOOM = { 1: 1, 2: 0.8, 3: 0.66 };
  function applyView(level) {
    if (world) world.setZoom(VIEW_ZOOM[level] || 0.8);
  }

  function boot() {
    // 没有 buddyAPI 说明运行在安卓 WebView 等嵌入环境：隐藏桌面窗口栏与键位提示。
    if (!root.buddyAPI) document.body.classList.add('is-embedded');
    if (LG.icons) LG.icons.mount(document);
    world = LG.createWorld({
      canvas: $('#world'),
      getSave: () => save,
      hooks: {
        log: (msg, kind) => ui.log(msg, kind),
        toast: (msg, kind) => ui.toast(msg, kind),
        announce: (msg) => ui.banner(msg),
        sfx,
        changed: onChanged,
        openPanel: (name) => ui.open(name),
        mapChanged: () => { ui.refreshTop(); ui.log(`进入地图：${world.W.map.name}`, 'system'); },
        siegeEnd: (win) => {
          clearTimeout(siegeLeaveTimer);
          siegeLeaveTimer = setTimeout(() => {
            if (world.W.mapId === 'citadel') {
              world.leaveSiege('town');
              ui.refreshTop();
            }
          }, win ? 7000 : 4000);
        }
      }
    });
    ui = LG.createUI({
      getSave: () => save,
      world,
      hooks: {
        changed: scheduleSave,
        sfx,
        viewChange: (level) => applyView(level),
        replaceSave: (next) => { save = next; applySave(true); },
        resetSave: () => {
          try { root.localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
          save = null;
          showCreate();
        }
      }
    });
    // 暴露给外部宿主（如安卓 WebView 的返回键）调用。
    LG.world = world;
    LG.ui = ui;
    ui.bind();
    bindInput();
    bindWinbar();

    const loaded = loadSave();
    if (loaded) {
      save = loaded;
      applySave(false);
    } else {
      showCreate();
    }
    resize();
    root.addEventListener('resize', resize);
    root.addEventListener('beforeunload', () => { if (save) writeSave(); });
    setInterval(() => {
      if (!save) return;
      if (L.dailyReset(save)) { ui.toast('新的一天：每日任务已重置', 'warn'); ui.refreshTop(); }
      writeSave();
    }, 60000);
    let last = performance.now();
    let hudAcc = 0;
    let mapAcc = 0;
    const frame = (now) => {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      if (save) {
        world.update(dt);
        world.render();
        hudAcc += dt;
        mapAcc += dt;
        if (hudAcc >= 0.1) { hudAcc = 0; ui.tickHud(); }
        if (mapAcc >= 0.35) { mapAcc = 0; ui.drawMinimap(); }
      }
      root.requestAnimationFrame(frame);
    };
    root.requestAnimationFrame(frame);
  }

  /** 载入 / 替换存档后刷新界面。 */
  function applySave(isReplace) {
    const offline = (Date.now() - (save.lastOnline || Date.now())) / 1000;
    L.dailyReset(save);
    save.lastOnline = Date.now();
    showGame();
    applyView(save.settings.view);
    world.refreshStats();
    world.loadMap(save.mapId && DATA.MAP_BY_ID[save.mapId] ? save.mapId : 'town');
    world.refreshStats();
    const p = world.W.player;
    if (p) { p.hp = p.maxHp; p.mp = p.maxMp; }
    ui.renderSkillBar();
    ui.refreshTop();
    ui.tickHud();
    // 立刻画一次小地图：否则要等主循环的 0.35s 节流（后台/离屏窗口帧率低时会明显空着）
    ui.drawMinimap();
    if (isReplace) {
      ui.closeAll();
      ui.log('存档已替换。', 'system');
    } else {
      ui.log(`欢迎回来，${save.name}。当前 ${save.level} 级。`, 'system');
    }
    if (offline >= 60) {
      const r = L.offlineReward(save, offline);
      if (r.exp || r.gold) {
        const mins = Math.round(r.seconds / 60);
        $('#offline-body').innerHTML = `离线 <b>${mins}</b> 分钟（上限 8 小时）<br>经验 <b>+${L.fmt(r.exp)}</b>${r.ups ? `（升 ${r.ups} 级）` : ''}<br>金币 <b>+${L.fmt(r.gold)}</b>${r.stone ? `<br>强化石 <b>+${r.stone}</b>` : ''}`;
        $('#offline-mask').classList.remove('is-hidden');
        world.refreshStats();
        ui.refreshTop();
      }
    }
    writeSave();
  }

  function showGame() {
    $('#create').classList.add('is-hidden');
    for (const id of ['#topbar', '#left', '#menu', '#log', '#bottom', '#mobile-tabs']) $(id).classList.remove('is-hidden');
  }

  function showCreate() {
    if (ui) ui.closeAll();
    $('#create').classList.remove('is-hidden');
    for (const id of ['#topbar', '#left', '#menu', '#log', '#bottom', '#mobile-tabs', '#siege-bar', '#panel-mask', '#offline-mask']) $(id).classList.add('is-hidden');
    const box = $('#class-list');
    box.innerHTML = DATA.CLASS_IDS.map((id) => {
      const c = DATA.CLASSES[id];
      return `<div class="class-card${id === selectedClass ? ' selected' : ''}" data-cls="${id}" role="button" tabindex="0" aria-pressed="${id === selectedClass}">
        <div class="cc-glyph">${LG.icons ? LG.icons.svg(id === 'warrior' ? 'sword' : (id === 'mage' ? 'meteor' : (id === 'talisman' ? 'fire' : 'skill'))) : c.name}</div>
        <div class="cc-name">${c.name}</div>
        <div class="cc-desc">${c.desc}</div>
      </div>`;
    }).join('');
  }

  function createHero() {
    const name = ($('#hero-name').value || '').trim();
    save = L.newSave(name, selectedClass);
    writeSave();
    applySave(false);
    ui.log('已在新手村郊野自动战斗；想购物、强化或转生可点「地图」回烬火主城。', 'system');
  }

  /* ───────────── 输入 ───────────── */

  function resize() {
    const stage = $('#stage');
    if (!stage || !world) return;
    world.resize(stage.clientWidth, stage.clientHeight, root.devicePixelRatio || 1);
  }

  function bindInput() {
    const canvas = $('#world');
    // pointerdown 同时覆盖鼠标与触屏；触屏没有右键，button 恒为 0。
    canvas.addEventListener('pointerdown', (e) => {
      if ((e.pointerType === 'mouse' && e.button !== 0) || !save) return;
      const rect = canvas.getBoundingClientRect();
      world.click(e.clientX - rect.left, e.clientY - rect.top);
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    const keyMap = { w: 'up', arrowup: 'up', s: 'down', arrowdown: 'down', a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right' };
    root.addEventListener('keydown', (e) => {
      if (!save) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') { ui.close(); e.preventDefault(); return; }
      if (ui.isOpen()) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      if (keyMap[k]) { world.setKey(keyMap[k], true); e.preventDefault(); return; }
      if (k >= '1' && k <= '4') {
        const id = DATA.CLASSES[save.cls].skills[Number(k) - 1];
        if (id && !world.manualCast(id)) ui.toast('技能未就绪或没有目标', 'warn');
        return;
      }
      if (k === 'h') { if (!world.usePotion('hp')) world.usePotion('hpBig'); return; }
      if (k === 'm') { if (!world.usePotion('mp')) world.usePotion('mpBig'); return; }
      if (k === ' ') {
        save.settings.autoBattle = !save.settings.autoBattle;
        ui.refreshTop();
        ui.toast(save.settings.autoBattle ? '挂机已开启' : '挂机已关闭');
        scheduleSave();
        e.preventDefault();
      }
    });
    root.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      if (keyMap[k]) world.setKey(keyMap[k], false);
    });
    root.addEventListener('blur', () => world.setKey('up', false) || world.setKey('down', false) || world.setKey('left', false) || world.setKey('right', false));
    $('#class-list').addEventListener('click', (e) => {
      const card = e.target.closest('[data-cls]');
      if (!card) return;
      selectedClass = card.dataset.cls;
      for (const el of document.querySelectorAll('.class-card')) {
        const selected = el.dataset.cls === selectedClass;
        el.classList.toggle('selected', selected);
        el.setAttribute('aria-pressed', String(selected));
      }
    });
    $('#class-list').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('[data-cls]');
      if (!card) return;
      e.preventDefault();
      card.click();
    });
    $('#btn-create').addEventListener('click', createHero);
    $('#hero-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') createHero(); });
  }

  function bindWinbar() {
    document.querySelectorAll('.ui-winbar-ctl button').forEach((button) => {
      button.addEventListener('click', () => {
        if (button.classList.contains('ui-win-close')) { if (save) writeSave(); root.close(); return; }
        const action = button.classList.contains('ui-win-min') ? 'windowMin' : 'windowMax';
        try {
          root.buddyAPI && root.buddyAPI.companionAction && root.buddyAPI.companionAction(action, { target: 'legend' });
        } catch { /* 窗口能力不可用时静默 */ }
      });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
}(typeof self !== 'undefined' ? self : this));
