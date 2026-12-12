'use strict';

/** 《烬火纪元》启动链：v2 角色仓库、输入、原创音频与唯一世界 rAF。 */
(function (root) {
  const LG = root.LG;
  const DATA = LG.DATA;
  const L = LG.logic;
  const LIVE = LG.LIVE;
  const LO = LG.liveops;
  const $ = (sel) => document.querySelector(sel);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let save = null;
  let world = null;
  let ui = null;
  let store = null;
  let selectedClass = 'warrior';
  let selectedServer = 0;
  let selectedSlot = 0;
  let saveTimer = 0;
  let siegeLeaveTimer = 0;
  let debugNow = 0;
  let randomSource = Math.random;
  const now = () => debugNow || Date.now();
  const gameRandom = () => randomSource();
  const audio = LG.audioEngine ? LG.audioEngine.createAudio({ getSettings: () => save ? save.settings : {} }) : null;

  /* ───────────── v2 存档仓库 ───────────── */
  function makeStore() { store = LG.saveStore.createStore(root.localStorage, () => now()); }
  function loadSave() {
    try { return store.load(); }
    catch {
      try { const raw = root.localStorage.getItem(LIVE.LEGACY_KEY); return raw ? L.normalizeSave(JSON.parse(raw)) : null; }
      catch { return null; }
    }
  }
  function writeSave() {
    if (!save || !store) return false;
    try { save.lastOnline = now(); return store.writeActive(save); }
    catch { return false; }
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(writeSave, 600);
  }

  /* ───────────── 原创音频：单引擎、手势启用、切角色不重建 ───────────── */
  function unlockAudio() { if (audio) audio.unlock().then(() => audio.sync()).catch(() => {}); }
  function sfx(name) { if (audio) audio.sfx(name); }
  function syncAudio() { if (audio) audio.sync(); }

  /* ───────────── 世界与界面接线 ───────────── */
  function checkAchievements() {
    if (!save || !ui) return;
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
  function onChanged() { checkAchievements(); if (ui) ui.refreshTop(); scheduleSave(); }
  const VIEW_ZOOM = { 1: 1, 2: 0.8, 3: 0.66 };
  function applyView(level) { if (world) world.setZoom(VIEW_ZOOM[level] || 0.8); }

  function boot() {
    if (!root.buddyAPI) document.body.classList.add('is-embedded');
    if (LG.icons) LG.icons.mount(document);
    // 预加载写实立绘 / 技能图标；缺失或未就绪时游戏自动回退到程序化绘制。
    if (LG.sprites) LG.sprites.preload();
    makeStore();
    world = LG.createWorld({
      canvas: $('#world'), getSave: () => save, getNow: () => now(), random: gameRandom,
      hooks: {
        log: (msg, kind) => ui && ui.log(msg, kind),
        toast: (msg, kind) => ui && ui.toast(msg, kind),
        announce: (msg) => ui && ui.banner(msg),
        sfx, changed: onChanged,
        openPanel: (name) => ui && ui.open(name),
        mapChanged: () => {
          if (!ui) return;
          ui.refreshTop(); ui.log(`进入地图：${world.W.map.name}`, 'system');
          updateAudioScene();
        },
        siegeEnd: (win) => {
          clearTimeout(siegeLeaveTimer);
          siegeLeaveTimer = setTimeout(() => {
            if (world.W.mapId === 'citadel') { world.leaveSiege('town'); ui.refreshTop(); }
          }, win ? 7000 : 4000);
        }
      }
    });
    ui = LG.createUI({
      getSave: () => save, world, store, getNow: () => now(),
      hooks: {
        changed: scheduleSave, sfx, audioSync: syncAudio,
        orderCommitted: writeSave,
        viewChange: applyView,
        replaceSave: (next) => {
          next.slotId = save && save.slotId || next.slotId || `${selectedServer + 1}-${selectedSlot + 1}`;
          save = next; if (store) store.replaceActive(next); applySave(true);
        },
        resetSave: () => {
          clearTimeout(saveTimer);
          try { root.localStorage.removeItem(LIVE.SAVE_KEY); root.localStorage.removeItem(LIVE.LEGACY_KEY); } catch { /* 存储不可用 */ }
          save = null; makeStore(); selectedServer = 0; selectedSlot = 0; showCreate();
        },
        selectCharacter: (arg) => selectCharacter(arg),
        manageCharacters: (arg) => manageCharacters(arg)
      }
    });
    LG.world = world; LG.ui = ui;
    ui.bind(); bindInput(); bindWinbar();
    const loaded = loadSave();
    if (loaded) {
      save = loaded;
      const active = store.profile().active; if (active) { selectedServer = active.server; selectedSlot = active.slot; }
      applySave(false);
    } else showCreate();
    startStudioBoot();
    resize(); root.addEventListener('resize', resize);
    root.addEventListener('beforeunload', () => { if (save) writeSave(); if (audio) audio.close(); });
    setInterval(() => {
      if (!save) return;
      if (L.dailyReset(save)) { ui.toast('新的一天：每日任务已重置', 'warn'); ui.refreshTop(); }
      LO.dailyLogin(save, { now: now() }); LO.tickWorldBoss(save, { now: now() });
      for (const quest of LO.sideQuestEvent(save, 'level', save.level || 1, { now: now() })) ui.toast(`支线「${quest.name}」完成：${quest.text}`, 'warn');
      for (const quest of LO.sideQuestEvent(save, 'reborn', save.reborn || 0, { now: now() })) ui.toast(`支线「${quest.name}」完成：${quest.text}`, 'warn');
      for (const egg of LO.checkEggs(save, 'reborn10', { now: now() })) ui.toast(`彩蛋解锁「${egg.name}」：${egg.text}`, 'warn');
      writeSave();
    }, 60000);
    // 任务自动化：每 2 秒检查一次，自动领取已达成的主线章节与每日任务奖励。
    // 放在外壳而非 world 帧循环，既不打断挂机战斗，也不改变纯逻辑层的确定性（测试不加载本文件）。
    setInterval(() => {
      if (save && world.autoQuestTick) world.autoQuestTick(save);
    }, 2000);
    let last = performance.now(); let hudAcc = 0; let mapAcc = 0; let chatAcc = 0;
    let frameErrors = 0; let frameWarned = false;
    const frame = (time) => {
      const dt = Math.min(0.05, Math.max(0, (time - last) / 1000)); last = time;
      // v5.6.1：单帧异常不能终止 requestAnimationFrame 链。任何一次 update/render
      // 抛错都只跳过该帧并计数，连续异常才提示，避免画面永久冻结、按钮仍可点却不动。
      try {
        if (save) {
          world.update(dt); world.render(); hudAcc += dt; mapAcc += dt; chatAcc += dt;
          if (hudAcc >= 0.1) { hudAcc = 0; ui.tickHud(); updateAudioScene(); }
          if (mapAcc >= 0.35) { mapAcc = 0; ui.drawMinimap(); }
          if (chatAcc >= 5) {
            chatAcc = 0;
            const line = LO.tickChat(save, { now: now() });
            if (line.ok && line.entry) ui.say(line.entry);
          }
          if (frameErrors > 0 && frameErrors % 120 === 0 && !frameWarned) {
            frameWarned = true;
            ui.toast('检测到短暂渲染异常，已自动恢复；如频繁出现请反馈。', 'warn');
          }
          frameErrors = 0;
        }
      } catch (err) {
        frameErrors += 1;
        if (frameErrors === 1 && typeof console !== 'undefined' && console.warn) console.warn('[legend] frame recovered:', err);
      }
      root.requestAnimationFrame(frame);
    };
    root.requestAnimationFrame(frame);
    installDebug();
  }

  function updateAudioScene() {
    if (!audio || !save || !world || !world.W.player) return;
    const target = world.W.player.target;
    audio.setScene(world.W.mapId === 'worldboss' || target && !target.dead && target.st.boss ? 'boss' : target && !target.dead ? 'combat' : 'explore');
  }

  /** 替换角色后恢复全部系统；住宅恢复房内，事件战场不跨重启伪造挑战。 */
  function applySave(isReplace) {
    const currentNow = now();
    const offline = Math.max(0, (currentNow - (save.lastOnline || currentNow)) / 1000);
    save.slotId = save.slotId || `${selectedServer + 1}-${selectedSlot + 1}`;
    LO.ensureSave(save, { now: currentNow });
    L.dailyReset(save);
    const login = LO.dailyLogin(save, { now: currentNow });
    LO.tickWorldBoss(save, { now: currentNow }); LO.updateAI(save, { now: currentNow });
    save.lastOnline = currentNow;
    showGame(); applyView(save.settings.view); world.refreshStats();
    let mapId = save.mapId && DATA.MAP_BY_ID[save.mapId] ? save.mapId : 'town';
    if (save.housing.current && save.housing.owned[save.housing.current]) mapId = `home:${save.housing.current}`;
    else if (save.housing.current) { save.housing.current = null; save.housing.returnDoor = null; }
    world.loadMap(mapId); world.refreshStats();
    const p = world.W.player; if (p) { p.hp = p.maxHp; p.mp = p.maxMp; }
    ui.renderSkillBar(); ui.refreshTop(); ui.tickHud(); ui.drawMinimap(); syncAudio();
    if (isReplace) { ui.closeAll(); ui.log('存档已替换。', 'system'); }
    else ui.log(`欢迎回来，${save.name}。当前 ${save.level} 级。${login.length ? ` ${login.join('、')}。` : ''}`, 'system');
    if (offline >= 60) {
      const r = L.offlineReward(save, offline);
      if (r.exp || r.gold) {
        const mins = Math.round(r.seconds / 60);
        $('#offline-body').innerHTML = `离线 <b>${mins}</b> 分钟（上限 8 小时）<br>经验 <b>+${L.fmt(r.exp)}</b>${r.ups ? `（升 ${r.ups} 级）` : ''}<br>金币 <b>+${L.fmt(r.gold)}</b>${r.stone ? `<br>强化石 <b>+${r.stone}</b>` : ''}`;
        $('#offline-mask').classList.remove('is-hidden'); world.refreshStats(); ui.refreshTop();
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
    renderClassList(); renderServerList();
  }
  function renderClassList() {
    $('#class-list').innerHTML = DATA.CLASS_IDS.map((id) => {
      const c = DATA.CLASSES[id];
      return `<div class="class-card${id === selectedClass ? ' selected' : ''}" data-cls="${id}" role="button" tabindex="0" aria-pressed="${id === selectedClass}"><div class="cc-glyph">${LG.icons ? LG.icons.svg(id === 'warrior' ? 'sword' : id === 'mage' ? 'meteor' : id === 'talisman' ? 'fire' : 'skill') : c.name}</div><div class="cc-name">${c.name}</div><div class="cc-desc">${c.desc}</div></div>`;
    }).join('');
  }
  function renderServerList() {
    if (!store) return;
    const servers = store.slots();
    $('#server-list').innerHTML = servers.map((server, si) => `<section class="server-row"><h3>${esc(server.name)}</h3><div class="server-slots">${server.slots.map((s, i) => {
      const selected = si === selectedServer && i === selectedSlot;
      return `<div class="server-slot${selected ? ' selected' : ''}"><button type="button" class="btn" data-server-slot="${si}:${i}" aria-pressed="${selected}">${s ? esc(s.name) : `空槽 ${i + 1}`}</button><small>${s ? `${DATA.CLASSES[s.cls].name} · ${s.level} 级 · ${s.reborn} 转${s.deletePending ? ' · 待删除' : ''}` : '可创建，不覆盖其他角色'}</small>${s ? `<button type="button" class="btn small primary" data-server-enter="${si}:${i}">进入角色</button>` : ''}</div>`;
    }).join('')}</div></section>`).join('');
    const current = servers[selectedServer] && servers[selectedServer].slots[selectedSlot];
    $('#character-manage').classList.toggle('is-hidden', !current);
    $('#create-heading').textContent = current ? '已选占用槽；进入角色或在其他空槽创角' : '在空角色槽创建新角色';
    $('#btn-create').disabled = Boolean(current);
  }
  function createHero() {
    const name = ($('#hero-name').value || '').trim();
    const created = store.createHero(name, selectedClass, selectedServer, selectedSlot);
    if (!created.ok) { ui.toast(created.reason, 'bad'); renderServerList(); return; }
    save = created.save; applySave(false);
    ui.log('已在新手村郊野自动战斗；想购物、强化或转生可点「地图」回烬火主城。', 'system');
  }
  function parseSlot(arg) { const [server, slot] = String(arg || '').split(':').map(Number); return { server, slot }; }
  function selectCharacter(arg) {
    const at = parseSlot(arg); if (save) writeSave();
    const selected = store.select(at.server, at.slot);
    if (!selected.ok) { ui.toast(selected.reason, 'bad'); return false; }
    selectedServer = at.server; selectedSlot = at.slot; save = selected.save; applySave(true); return true;
  }
  function manageCharacters(arg) {
    if (arg) { const at = parseSlot(arg); selectedServer = at.server; selectedSlot = at.slot; }
    else if (save && store.profile().active) { const a = store.profile().active; selectedServer = a.server; selectedSlot = a.slot; }
    if (save) writeSave(); save = null; showCreate();
  }

  /* ───────────── 梦清工作室开场：读档不等待动画 ───────────── */
  function startStudioBoot() {
    const bootEl = $('#studio-boot'); const skip = $('#btn-skip-boot');
    bootEl.classList.remove('is-hidden'); skip.disabled = true;
    let done = false;
    const finish = () => { if (done) return; done = true; bootEl.classList.add('is-hidden'); };
    skip.addEventListener('click', finish);
    setTimeout(() => { skip.disabled = false; }, 400);
    const reduced = save && save.settings.reducedMotion || root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(finish, reduced ? 450 : 1800);
  }

  /* ───────────── 输入 ───────────── */
  function resize() {
    const stage = $('#stage'); if (!stage || !world) return;
    world.resize(stage.clientWidth, stage.clientHeight, root.devicePixelRatio || 1);
  }
  function bindInput() {
    root.addEventListener('pointerdown', unlockAudio, { capture: true });
    root.addEventListener('keydown', unlockAudio, { capture: true });
    const canvas = $('#world');
    canvas.addEventListener('pointerdown', (e) => {
      if ((e.pointerType === 'mouse' && e.button !== 0) || !save) return;
      const rect = canvas.getBoundingClientRect(); world.click(e.clientX - rect.left, e.clientY - rect.top);
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    const keyMap = { w: 'up', arrowup: 'up', s: 'down', arrowdown: 'down', a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right' };
    root.addEventListener('keydown', (e) => {
      if (!save) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') { ui.close(); e.preventDefault(); return; }
      if (ui.isOpen()) return;
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (keyMap[k]) { world.setKey(keyMap[k], true); e.preventDefault(); return; }
      if (k >= '1' && k <= '4') {
        const id = DATA.CLASSES[save.cls].skills[Number(k) - 1];
        if (id && !world.manualCast(id)) ui.toast('技能未就绪或没有目标', 'warn'); return;
      }
      if (k === 'h') { if (!world.usePotion('hp')) world.usePotion('hpBig'); return; }
      if (k === 'm') { if (!world.usePotion('mp')) world.usePotion('mpBig'); return; }
      if (k === 'v') {
        const res = world.duelNearest ? world.duelNearest() : { ok: false, reason: '当前地图没有可挑战的侠客' };
        ui.toast(res.ok ? `已锁定 ${res.rival.st.name}，点击技能或开启挂机即可攻击` : (res.reason || '附近没有可挑战的侠客'), res.ok ? '' : 'warn');
        return;
      }
      if (k === ' ') {
        save.settings.autoBattle = !save.settings.autoBattle; ui.refreshTop(); ui.toast(save.settings.autoBattle ? '挂机已开启' : '挂机已关闭'); scheduleSave(); e.preventDefault();
      }
    });
    root.addEventListener('keyup', (e) => { const k = e.key.toLowerCase(); if (keyMap[k]) world.setKey(keyMap[k], false); });
    root.addEventListener('blur', () => { for (const k of ['up', 'down', 'left', 'right']) world.setKey(k, false); });
    $('#class-list').addEventListener('click', (e) => {
      const card = e.target.closest('[data-cls]'); if (!card) return;
      selectedClass = card.dataset.cls; renderClassList();
    });
    $('#class-list').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('[data-cls]'); if (!card) return; e.preventDefault(); card.click();
    });
    $('#btn-create').addEventListener('click', createHero);
    $('#hero-name').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('#btn-create').disabled) createHero(); });
    $('#mobile-assets').addEventListener('click', () => ui.open('shop'));
    $('#server-list').addEventListener('click', (e) => {
      const enter = e.target.closest('[data-server-enter]');
      if (enter) { selectCharacter(enter.dataset.serverEnter); return; }
      const button = e.target.closest('[data-server-slot]'); if (!button) return;
      const at = parseSlot(button.dataset.serverSlot); selectedServer = at.server; selectedSlot = at.slot;
      const occupied = store.slots()[at.server].slots[at.slot];
      if (occupied && !save) store.select(at.server, at.slot);
      renderServerList();
    });
    $('#btn-delete-hero').addEventListener('click', () => {
      const r = store.requestDelete($('#delete-name').value); ui.toast(r.ok ? '已进入七天待删除，可随时撤销' : r.reason, r.ok ? 'warn' : 'bad'); renderServerList();
    });
    $('#btn-undo-delete').addEventListener('click', () => { const r = store.undoDelete(); ui.toast(r.ok ? '已撤销删除' : r.reason, r.ok ? 'warn' : 'bad'); renderServerList(); });
    $('#btn-final-delete').addEventListener('click', () => {
      const r = store.finalizeDelete($('#delete-name').value); ui.toast(r.ok ? '角色已删除，其他槽位不受影响' : r.reason, r.ok ? 'warn' : 'bad');
      if (r.ok) { save = null; selectedSlot = 0; } renderServerList();
    });
  }
  function bindWinbar() {
    document.querySelectorAll('.ui-winbar-ctl button').forEach((button) => {
      button.addEventListener('click', () => {
        if (button.classList.contains('ui-win-close')) { if (save) writeSave(); if (audio) audio.close(); root.close(); return; }
        const action = button.classList.contains('ui-win-min') ? 'windowMin' : 'windowMax';
        try { root.buddyAPI && root.buddyAPI.companionAction && root.buddyAPI.companionAction(action, { target: 'legend' }); } catch { /* 静默降级 */ }
      });
    });
  }

  /** 仅供自动化与原生调试调用；正式 UI 不提供跳月、必中或结算按钮。 */
  function installDebug() {
    LG.debug = Object.freeze({
      setNow: (value) => { debugNow = Number(value) || 0; return now(); },
      advance: (ms) => { debugNow = now() + Number(ms || 0); return now(); },
      resetNow: () => { debugNow = 0; },
      now,
      setRandom: (fn) => { randomSource = typeof fn === 'function' ? fn : Math.random; },
      seedRandom: (seed) => { let a = seed >>> 0; randomSource = () => { a += 0x6D2B79F5; let t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }; },
      getSave: () => save,
      getStore: () => store,
      flush: writeSave,
      audio: () => audio && audio.debug(),
      unlockAudio,
      selectCharacter,
      startActivityChallenge: (id) => world.startActivityChallenge(id),
      enterWorldBoss: () => world.enterWorldBoss()
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
}(typeof self !== 'undefined' ? self : this));
