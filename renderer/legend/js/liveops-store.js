'use strict';

/** v2 三区服十二角色存档仓库；所有存储对象均可注入，旧 key 永不主动删除。 */
(function (root, factory) {
  let L;
  let LIVE;
  if (typeof module === 'object' && module.exports) {
    L = require('./logic.js');
    LIVE = require('./liveops-data.js');
  } else {
    L = root.LG.logic;
    LIVE = root.LG.LIVE;
  }
  const api = factory(L, LIVE);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.LG = root.LG || {}; root.LG.saveStore = api; }
}(typeof self !== 'undefined' ? self : this, function (L, LIVE) {
  const DAY = 86400000;
  function emptyProfile() {
    return {
      v: 2,
      servers: LIVE.SERVER_NAMES.map((name, id) => ({ id, name, slots: [null, null, null, null] })),
      active: null
    };
  }
  function normalizeProfile(raw) {
    if (!raw || raw.v !== 2 || !Array.isArray(raw.servers)) return null;
    const out = emptyProfile();
    for (let s = 0; s < 3; s += 1) {
      const slots = raw.servers[s] && Array.isArray(raw.servers[s].slots) ? raw.servers[s].slots : [];
      for (let i = 0; i < 4; i += 1) {
        const fixed = L.normalizeSave(slots[i]);
        if (fixed) { fixed.slotId = `${s + 1}-${i + 1}`; out.servers[s].slots[i] = fixed; }
      }
    }
    const a = raw.active;
    if (a && Number.isInteger(a.server) && a.server >= 0 && a.server < 3 && Number.isInteger(a.slot) && a.slot >= 0 && a.slot < 4 && out.servers[a.server].slots[a.slot]) {
      out.active = { server: a.server, slot: a.slot };
    }
    return out;
  }
  function createStore(storage, now) {
    const clock = typeof now === 'function' ? now : () => Date.now();
    let profile = emptyProfile();
    let migrated = false;
    let lastError = '';
    function parse(key) {
      try { const raw = storage.getItem(key); return raw ? JSON.parse(raw) : null; }
      catch { return null; }
    }
    function persistProfile() {
      const text = JSON.stringify(profile);
      storage.setItem(LIVE.SAVE_KEY, text);
      const back = parse(LIVE.SAVE_KEY);
      if (!back || back.v !== 2) throw new Error('v2 存档回读失败');
      return true;
    }
    function activeSave() {
      if (!profile.active) return null;
      return profile.servers[profile.active.server].slots[profile.active.slot];
    }
    function load() {
      const raw = parse(LIVE.SAVE_KEY);
      const fixed = normalizeProfile(raw);
      if (fixed) profile = fixed;
      const legacy = parse(LIVE.LEGACY_KEY);
      if (!raw && legacy) {
        const save = L.normalizeSave(legacy.save || legacy);
        if (save) {
          save.slotId = '1-1';
          profile.servers[0].slots[0] = save;
          profile.active = { server: 0, slot: 0 };
          persistProfile();
          migrated = true;
        }
      }
      return activeSave();
    }
    function writeActive(save) {
      if (!save || !profile.active) return false;
      const fixed = L.normalizeSave(save);
      if (!fixed) return false;
      profile.servers[profile.active.server].slots[profile.active.slot] = fixed;
      try {
        persistProfile();
        // 兼容旧版本与既有导出工具；v2 是唯一角色仓库，v1 只镜像当前角色。
        storage.setItem(LIVE.LEGACY_KEY, JSON.stringify(fixed));
        lastError = '';
        return true;
      } catch (e) {
        lastError = e && e.message ? e.message : '存储不可用';
        return false;
      }
    }
    function select(server, slot) {
      if (!Number.isInteger(server) || !Number.isInteger(slot) || server < 0 || server >= 3 || slot < 0 || slot >= 4) return { ok: false, reason: '区服或角色槽无效' };
      const target = profile.servers[server].slots[slot];
      if (!target) return { ok: false, reason: '该角色槽为空' };
      profile.active = { server, slot };
      try { persistProfile(); } catch (e) { lastError = e.message; return { ok: false, reason: lastError }; }
      return { ok: true, save: target };
    }
    function createHero(name, cls, server, slot) {
      if (!Number.isInteger(server) || !Number.isInteger(slot) || server < 0 || server >= 3 || slot < 0 || slot >= 4) return { ok: false, reason: '区服或角色槽无效' };
      if (profile.servers[server].slots[slot]) return { ok: false, reason: '该角色槽已占用，不会覆盖' };
      const save = L.newSave(name, cls);
      save.slotId = `${server + 1}-${slot + 1}`;
      profile.servers[server].slots[slot] = save;
      profile.active = { server, slot };
      try { persistProfile(); storage.setItem(LIVE.LEGACY_KEY, JSON.stringify(save)); }
      catch (e) { profile.servers[server].slots[slot] = null; profile.active = null; return { ok: false, reason: e.message || '无法写入存档' }; }
      return { ok: true, save };
    }
    function requestDelete(name) {
      const save = activeSave();
      if (!save) return { ok: false, reason: '没有当前角色' };
      if (String(name || '') !== save.name) return { ok: false, reason: '请输入完整角色名确认' };
      if (save.deletePending && save.deletePending.confirmAfter > clock()) return { ok: true, pending: save.deletePending };
      save.deletePending = { name: save.name, requestedAt: clock(), confirmAfter: clock() + 7 * DAY };
      writeActive(save);
      return { ok: true, pending: save.deletePending };
    }
    function undoDelete() {
      const save = activeSave();
      if (!save || !save.deletePending) return { ok: false, reason: '没有待删除角色' };
      delete save.deletePending;
      writeActive(save);
      return { ok: true };
    }
    function finalizeDelete(name) {
      const save = activeSave();
      if (!save || !save.deletePending) return { ok: false, reason: '请先申请删除' };
      if (String(name || '') !== save.name || save.deletePending.name !== save.name) return { ok: false, reason: '角色名确认不一致' };
      if (clock() < save.deletePending.confirmAfter) return { ok: false, reason: '七天等待期尚未结束，可撤销删除' };
      const at = { server: profile.active.server, slot: profile.active.slot };
      profile.servers[at.server].slots[at.slot] = null;
      profile.active = null;
      try { persistProfile(); } catch (e) { profile.servers[at.server].slots[at.slot] = save; profile.active = at; return { ok: false, reason: e.message }; }
      return { ok: true };
    }
    function replaceActive(next) {
      if (!profile.active) return false;
      profile.servers[profile.active.server].slots[profile.active.slot] = next;
      return writeActive(next);
    }
    return {
      load, writeActive, replaceActive, select, createHero, requestDelete, undoDelete, finalizeDelete,
      activeSave,
      profile: () => profile,
      wasMigrated: () => migrated,
      lastError: () => lastError,
      slots: () => profile.servers.map((s) => ({ id: s.id, name: s.name, slots: s.slots.slice() }))
    };
  }
  return Object.freeze({ emptyProfile, normalizeProfile, createStore, DELETE_WAIT: 7 * DAY });
}));
