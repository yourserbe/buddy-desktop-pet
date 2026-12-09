'use strict';

/** 原创程序音频《烬火行军》：120 BPM、D Dorian、32 小节统一 transport。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.LG = root.LG || {}; root.LG.audioEngine = api; }
}(typeof self !== 'undefined' ? self : this, function (root) {
  const BPM = 120;
  const BEAT = 60 / BPM;
  const STEP = BEAT / 2;
  const TOTAL_STEPS = 32 * 8;
  const DORIAN = [146.832, 164.814, 174.614, 195.998, 220, 246.942, 261.626, 293.665];
  const SKILL_SFX = Object.freeze({
    'w-slash': [190, 90, 'sawtooth', 0.12], 'w-whirl': [260, 520, 'triangle', 0.2],
    'w-guard': [130, 125, 'square', 0.25], 'w-rage': [110, 330, 'sawtooth', 0.28],
    'm-fire': [390, 760, 'sine', 0.16], 'm-meteor': [170, 65, 'sawtooth', 0.32],
    'm-ice': [980, 620, 'sine', 0.24], 'm-thunder': [75, 1280, 'square', 0.18],
    't-talisman': [520, 880, 'triangle', 0.14], 't-poison': [220, 150, 'sine', 0.3],
    't-summon': [160, 420, 'triangle', 0.36], 't-heal': [440, 660, 'sine', 0.34],
    'f-fire': [610, 1040, 'sawtooth', 0.14], 'f-poison': [280, 115, 'triangle', 0.3],
    'f-skeleton': [95, 190, 'square', 0.32], 'f-renew': [520, 780, 'sine', 0.38]
  });
  const BASIC = Object.freeze({
    hit: [180, 120, 'square', 0.06], shoot: [520, 420, 'triangle', 0.07], skill: [660, 880, 'sine', 0.12],
    kill: [160, 90, 'sawtooth', 0.09], pick: [760, 1040, 'sine', 0.06], drop: [620, 930, 'triangle', 0.15],
    level: [440, 880, 'sine', 0.32], boss: [95, 55, 'sawtooth', 0.42], death: [150, 55, 'triangle', 0.4],
    potion: [360, 540, 'sine', 0.12], equip: [540, 680, 'triangle', 0.08]
  });
  function createAudio(opts) {
    const options = opts || {}; const getSettings = options.getSettings || (() => ({}));
    let ctx = null; let unlocked = false; let destroyed = false; let hidden = false;
    let musicBus = null; let sfxBus = null; let exploreLayer = null; let combatLayer = null; let bossLayer = null;
    let timer = 0; let nextStep = 0; let nextTime = 0; let epoch = 0; let scene = 'explore'; let contextsCreated = 0;
    const sources = new Set(); const musicSources = new Set();
    function safePromise(value) { if (value && typeof value.catch === 'function') value.catch(() => {}); }
    function settings() {
      const s = getSettings() || {};
      return {
        music: s.music !== false, musicVolume: Number.isFinite(Number(s.musicVolume)) ? Number(s.musicVolume) : 82,
        sfx: typeof s.sfx === 'boolean' ? s.sfx : s.sound !== false,
        sfxVolume: Number.isFinite(Number(s.sfxVolume)) ? Number(s.sfxVolume) : 100
      };
    }
    function ensure() {
      if (ctx || destroyed) return Boolean(ctx);
      const Ctx = root.AudioContext || root.webkitAudioContext;
      if (!Ctx) return false;
      try {
        ctx = new Ctx(); contextsCreated += 1;
        musicBus = ctx.createGain(); sfxBus = ctx.createGain(); exploreLayer = ctx.createGain(); combatLayer = ctx.createGain(); bossLayer = ctx.createGain();
        exploreLayer.connect(musicBus); combatLayer.connect(musicBus); bossLayer.connect(musicBus);
        musicBus.connect(ctx.destination); sfxBus.connect(ctx.destination);
        applyLevels(); return true;
      } catch { ctx = null; return false; }
    }
    function applyLevels() {
      if (!ctx) return;
      const s = settings(); const t = ctx.currentTime;
      try {
        // 全面提亮：音乐 / 音效总线与各场景层增益整体上调，滑块仍可精确控制。
        musicBus.gain.setTargetAtTime(s.music ? Math.max(0, Math.min(100, s.musicVolume)) / 100 * 0.78 : 0, t, 0.025);
        sfxBus.gain.setTargetAtTime(s.sfx ? Math.max(0, Math.min(100, s.sfxVolume)) / 100 * 0.92 : 0, t, 0.015);
        exploreLayer.gain.setTargetAtTime(scene === 'explore' ? 1 : 0.5, t, 0.12);
        combatLayer.gain.setTargetAtTime(scene === 'explore' ? 0 : 0.82, t, 0.08);
        bossLayer.gain.setTargetAtTime(scene === 'boss' ? 1 : 0, t, 0.06);
      } catch { /* 老内核音频参数不可写时静默降级 */ }
    }
    function track(source, music) {
      sources.add(source); if (music) musicSources.add(source);
      const previous = source.onended;
      source.onended = () => { sources.delete(source); musicSources.delete(source); if (typeof previous === 'function') try { previous(); } catch { /* noop */ } };
      return source;
    }
    function tone(freq, endFreq, type, duration, destination, when, volume, music) {
      if (!ctx || !destination) return;
      try {
        const osc = track(ctx.createOscillator(), music); const gain = ctx.createGain();
        const t = Math.max(ctx.currentTime, when == null ? ctx.currentTime : when);
        osc.type = type; osc.frequency.setValueAtTime(Math.max(20, freq), t);
        if (endFreq && endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + duration);
        gain.gain.setValueAtTime(Math.max(0.0001, volume || 0.08), t);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
        osc.connect(gain); gain.connect(destination); osc.start(t); osc.stop(t + duration + 0.015);
      } catch { /* 单个音符失败不影响游戏或后续音符 */ }
    }
    function scheduleStep(step, when) {
      const bar = Math.floor(step / 8); const inBar = step % 8;
      const rootNote = DORIAN[[0, 0, 3, 0, 4, 3, 1, 0][bar % 8]];
      if (inBar === 0) tone(rootNote / 2, rootNote / 2, 'sine', STEP * 7.6, exploreLayer, when, 0.16, true);
      if (inBar % 2 === 0) {
        const idx = [0, 2, 4, 1, 0, 5, 4, 2][(step / 2) % 8];
        tone(DORIAN[idx], DORIAN[idx], 'triangle', STEP * 1.45, exploreLayer, when, 0.1, true);
      }
      if (inBar === 0 || inBar === 4) tone(scene === 'boss' ? 58 : 72, 38, 'sine', 0.12, combatLayer, when, 0.24, true);
      if (inBar === 2 || inBar === 6) tone(190, 110, 'square', 0.035, combatLayer, when, 0.06, true);
      if (inBar % 2 === 1) tone(1250, 820, 'square', 0.018, combatLayer, when, 0.032, true);
      if (inBar === 0) tone(rootNote / 4, rootNote / 4, 'sawtooth', STEP * 7.5, bossLayer, when, 0.13, true);
      if (scene === 'boss' && (inBar === 3 || inBar === 7)) tone(rootNote, rootNote * 1.5, 'sawtooth', 0.09, bossLayer, when, 0.09, true);
    }
    function scheduler() {
      if (!ctx || hidden || destroyed || !settings().music) return;
      if (ctx.state === 'suspended') return;
      while (nextTime < ctx.currentTime + 0.22) {
        scheduleStep(nextStep, nextTime);
        nextStep = (nextStep + 1) % TOTAL_STEPS;
        nextTime += STEP;
        if (nextStep === 0) epoch += 64;
      }
    }
    function startMusic() {
      if (!unlocked || !ctx || hidden || destroyed || !settings().music || timer) return;
      // 场景、静音和页面可见性切换都续接同一 transport，只有初次创建从第 1 小节开始。
      if (!Number.isFinite(nextTime) || nextTime < ctx.currentTime) nextTime = ctx.currentTime + 0.06;
      scheduler(); timer = root.setInterval(scheduler, 80);
    }
    function stopMusicSources() {
      for (const source of Array.from(musicSources)) { try { source.stop(); } catch { /* already stopped */ } }
      musicSources.clear();
    }
    function stopAll() {
      for (const source of Array.from(sources)) { try { source.stop(); } catch { /* already stopped */ } }
      sources.clear(); musicSources.clear();
    }
    function unlock() {
      if (destroyed || hidden) return Promise.resolve(false);
      if (!ensure()) return Promise.resolve(false);
      let result;
      try { result = ctx.state === 'suspended' ? ctx.resume() : Promise.resolve(); }
      catch { return Promise.resolve(false); }
      return Promise.resolve(result).then(() => { unlocked = true; applyLevels(); startMusic(); return true; }, () => false);
    }
    function sync() {
      if (!ctx) return;
      applyLevels(); const s = settings();
      if (!s.music) { clearInterval(timer); timer = 0; stopMusicSources(); }
      else if (unlocked && !hidden) startMusic();
    }
    function sfx(name) {
      const s = settings(); if (!s.sfx || !unlocked || hidden || destroyed || !ensure()) return false;
      if (ctx.state === 'suspended') { safePromise(ctx.resume()); return false; }
      const def = SKILL_SFX[name] || BASIC[name]; if (!def) return false;
      tone(def[0], def[1], def[2], def[3], sfxBus, ctx.currentTime, name.startsWith('w-') ? 0.22 : 0.18, false);
      if (SKILL_SFX[name]) tone(def[0] * 1.5, def[1] * 1.25, 'sine', def[3] * 0.8, sfxBus, ctx.currentTime + 0.018, 0.06, false);
      return true;
    }
    function setScene(next) { scene = next === 'boss' ? 'boss' : next === 'combat' ? 'combat' : 'explore'; applyLevels(); }
    function pause() {
      hidden = true; clearInterval(timer); timer = 0; stopAll();
      if (ctx) try { safePromise(ctx.suspend()); } catch { /* noop */ }
    }
    function visibility() { if (root.document && root.document.hidden) pause(); else hidden = false; }
    if (root.document && root.document.addEventListener) root.document.addEventListener('visibilitychange', visibility);
    function close() {
      destroyed = true; clearInterval(timer); timer = 0; stopAll();
      if (root.document && root.document.removeEventListener) root.document.removeEventListener('visibilitychange', visibility);
      if (ctx) try { safePromise(ctx.close()); } catch { /* noop */ }
      ctx = null; unlocked = false;
    }
    return {
      unlock, sync, sfx, setScene, pause, close,
      debug: () => ({ contextsCreated, contextState: ctx ? ctx.state : 'none', activeSources: sources.size, musicSources: musicSources.size, scheduling: Boolean(timer), scene, bpm: BPM, bars: 32, seconds: 64, transportSeconds: epoch + nextStep * STEP, unlocked })
    };
  }
  return Object.freeze({ createAudio, BPM, DORIAN, SKILL_SFX });
}));
