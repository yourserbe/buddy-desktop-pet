'use strict';

/**
 * 《烬火纪元》界面层：顶栏、底栏、战斗日志与 11 个功能面板。
 * 所有动态文本都经过 esc() 转义；动态样式只走 CSSOM（不写内联 style 属性）。
 */
(function (root) {
  const LG = root.LG = root.LG || {};
  const DATA = LG.DATA;
  const L = LG.logic;

  const PANEL_TITLES = Object.freeze(Object.assign({
    role: '角色', bag: '背包', skill: '技能', enhance: '强化与祝福', reborn: '天穹转生',
    map: '世界地图', shop: '商城', siege: '王城攻城', daily: '每日任务', ach: '成就与称号', settings: '设置', more: '更多功能'
  }, LG.LIVE_PANEL_TITLES || {}));
  const icon = (name) => LG.icons ? LG.icons.svg(name) : '';
  const skillIcon = (id) => {
    const path = LG.sprites ? LG.sprites.skillPath(id) : '';
    if (path) return `<img class="skill-icon-img" src="${path}" alt="" loading="lazy">`;
    return LG.icons ? LG.icons.skill(id) : '';
  };
  const POTION_MAP = Object.freeze({ potionHp: 'hp', potionMp: 'mp', potionHpBig: 'hpBig', potionMpBig: 'mpBig' });

  function createUI(opts) {
    const getSave = opts.getSave;
    const world = opts.world;
    const hooks = opts.hooks || {};
    const $ = (sel) => document.querySelector(sel);
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
    const state = { panel: null, stack: [], returnFocus: [], scroll: {}, bagSel: null, enhSel: null, resetArmed: false, trackKey: '' };
    let bannerTimer = 0;
    let toastTimer = 0;
    let reasonTimer = 0;
    let live = null;

    function applyMotion() {
      const save = getSave();
      if (!save || !document.documentElement || !document.documentElement.classList) return;
      document.documentElement.classList.toggle('reduce-motion', Boolean(save.settings.reducedMotion));
    }

    function focusPanel() {
      if (typeof requestAnimationFrame !== 'function') return;
      requestAnimationFrame(() => {
        const panel = $('#panel');
        if (!panel || !panel.isConnected && typeof panel.isConnected === 'boolean') return;
        const closeBtn = panel.querySelector ? panel.querySelector('.panel-close') : null;
        const target = closeBtn || panel;
        if (target && target.focus) target.focus({ preventScroll: true });
      });
    }

    function syncLayer(closedOrigin) {
      const openNow = Boolean(state.panel);
      const mask = $('#panel-mask');
      mask.classList.toggle('is-hidden', !openNow);
      mask.setAttribute('aria-hidden', openNow ? 'false' : 'true');
      const stage = $('#stage');
      if (stage && stage.children) {
        for (const child of stage.children) {
          if (child === mask || child.id === 'toast') continue;
          child.inert = openNow;
        }
      }
      if (!openNow) {
        const origin = closedOrigin || state.returnFocus[0];
        state.returnFocus.length = 0;
        if (origin && origin.isConnected && origin.focus) origin.focus({ preventScroll: true });
      }
    }

    /* ───────────── 通用渲染片段 ───────────── */

    function statText(stat, value) {
      const meta = DATA.STAT_META[stat] || { name: stat, unit: '' };
      return `${meta.name} +${L.fmt(value)}${meta.unit}`;
    }

    function itemTitle(item) {
      const q = DATA.QUALITIES[item.quality];
      const enh = item.enhance ? ` +${item.enhance}` : '';
      return `<div class="item-title">${esc(item.name)}${enh}</div>
        <div class="item-sub">${q.name} · ${item.level} 级${item.bless ? ` · 祝福 ${item.bless}/10` : ''}</div>`;
    }

    function itemLines(item) {
      const out = [];
      if (item.main) out.push(`<div class="affix main">${esc(statText(item.main.stat, item.main.value))}</div>`);
      if (item.sub) out.push(`<div class="affix main">${esc(statText(item.sub.stat, item.sub.value))}</div>`);
      for (const af of item.affixes || []) out.push(`<div class="affix extra">${esc(statText(af.stat, af.value))}</div>`);
      if ((item.enhance || 0) > 0) out.push(`<div class="affix extra">强化 +${item.enhance}（主属性 +${item.enhance * 8}%）</div>`);
      if ((item.bless || 0) >= 10) out.push('<div class="affix extra">祝福圆满（主属性 +10%）</div>');
      return out.join('');
    }

    function slotCell(item, extraAttr) {
      const slot = L.slotById(item ? item.slot : extraAttr.slotId);
      const gear = (name, color, opts) => LG.icons && LG.icons.gear ? LG.icons.gear(name, color, opts) : icon(name);
      if (!item) {
        return `<div class="slot"><span class="sl-glyph">${gear(slot.id, '#6b5748', { gem: false })}</span><span class="sl-name">${slot.name}</span></div>`;
      }
      const q = DATA.QUALITIES[item.quality];
      return `<div class="slot filled${extraAttr.selected ? ' selected' : ''}" role="button" tabindex="0" ${extraAttr.attr || ''}>
        <span class="sl-enh">${item.enhance ? `+${item.enhance}` : ''}</span>
        <span class="sl-glyph">${gear(slot.id, q.color)}</span>
        <span class="sl-name">${esc(item.name)}</span>
      </div>`;
    }

    /* ───────────── 顶栏 / 底栏 ───────────── */

    function refreshTop() {
      const save = getSave();
      if (!save) return;
      const cls = DATA.CLASSES[save.cls];
      const stats = L.computeStats(save);
      $('#tb-avatar').dataset.cls = save.cls;
      $('#tb-glyph').innerHTML = icon(save.cls === 'warrior' ? 'sword' : (save.cls === 'mage' ? 'meteor' : 'skill'));
      $('#tb-lv').textContent = String(save.level);
      $('#tb-name').textContent = save.name;
      $('#tb-title').textContent = DATA.TITLES[save.title] ? DATA.TITLES[save.title].name : '—';
      const rank = L.classRank(save.cls, save.reborn);
      const ascendRank = (save.ascend && save.ascend.rank) || 0;
      $('#tb-cls').textContent = `${cls.name} · ${rank.tier}阶 ${rank.title}${save.reborn ? ` · ${save.reborn}转` : ''}${ascendRank ? ` · 超越${ascendRank}境` : ''}`;
      applyMotion();
      $('#tb-power').textContent = L.fmt(stats.power);
      $('#tb-level').textContent = String(save.level);
      $('#tb-gold').textContent = L.fmt(save.gold);
      $('#tb-gems').textContent = L.fmt(save.gems);
      if ($('#tb-diamonds')) $('#tb-diamonds').textContent = L.fmt(save.diamonds || 0);
      if ($('#tb-voucher')) $('#tb-voucher').textContent = ((save.voucherCents || 0) / 100).toFixed(2);
      $('#tb-map').textContent = world.W.map.name;
      const need = L.expForLevel(save.level);
      const full = save.level >= DATA.MAX_LEVEL;
      $('#tb-exp').classList.toggle('full', full);
      $('#tb-exp-fill').style.width = full ? '100%' : `${Math.min(100, (save.exp / need) * 100)}%`;
      $('#tb-exp-text').textContent = full ? '满级' : `${L.fmt(save.exp)} / ${L.fmt(need)}`;
      $('#btn-auto').classList.toggle('on', Boolean(save.settings.autoBattle));
      for (const key of ['hp', 'mp', 'hpBig', 'mpBig']) {
        const el = document.getElementById(`pot-${key}`);
        if (el) el.textContent = String(save.potions[key] || 0);
      }
      // 每日任务可领取时给菜单加红点。
      const claimable = DATA.DAILY.some((t) => {
        const p = L.dailyProgress(save, t.id);
        return p && p.done && !p.claimed;
      });
      const btn = document.querySelector('#menu button[data-open="daily"]');
      if (btn) btn.classList.toggle('has-dot', claimable);
    }

    function renderSkillBar() {
      const save = getSave();
      const box = $('#skills');
      if (!save || !box) return;
      const ids = DATA.CLASSES[save.cls].skills;
      box.innerHTML = ids.map((id, i) => {
        const sk = DATA.SKILLS[id];
        const lv = save.skills[id] || 0;
        const locked = lv === 0;
        const name = L.skillName(id, save.reborn);
        const reason = locked ? `未学习：需要 ${sk.unlock} 级，可在技能面板学习` : `${name}：${sk.cd} 秒冷却，耗魔 ${sk.mp}`;
        return `<div class="skill${locked ? ' locked' : ''}" data-skill="${id}" role="button" tabindex="0" aria-label="${esc(name)}，快捷键 ${i + 1}" aria-disabled="${locked}" data-reason="${esc(reason)}" title="${esc(reason)}">
          <span class="sk-key">${i + 1}</span>
          <span class="sk-glyph">${skillIcon(id)}</span>
          <span class="sk-name">${esc(name)}${locked ? '' : `<span class="sk-lv"> Lv.${lv}</span>`}</span>
          <i class="sk-cd"></i>
          <span class="sk-cd-text"></span>
        </div>`;
      }).join('');
    }

    function tickHud() {
      const save = getSave();
      const h = world.hud();
      if (!save || !h) return;
      $('#hp-fill').style.width = `${h.maxHp ? (h.hp / h.maxHp) * 100 : 0}%`;
      $('#hp-text').textContent = `${h.hp} / ${h.maxHp}`;
      // 残血告警：血量低于 30% 时血条整体闪烁（满血时不加这个类）
      const hpBar = document.querySelector('.vitals .bar.hp');
      if (hpBar) hpBar.classList.toggle('low', h.maxHp > 0 && h.hp / h.maxHp < 0.3 && h.hp > 0);
      $('#mp-fill').style.width = `${h.maxMp ? (h.mp / h.maxMp) * 100 : 0}%`;
      $('#mp-text').textContent = `${h.mp} / ${h.maxMp}`;
      const sumBar = $('#sum-bar');
      sumBar.classList.toggle('is-hidden', !h.summon);
      if (h.summon) $('#sum-fill').style.width = `${(h.summon.hp / h.summon.maxHp) * 100}%`;
      // 技能冷却遮罩
      const ids = DATA.CLASSES[save.cls].skills;
      for (const id of ids) {
        const el = document.querySelector(`#skills .skill[data-skill="${id}"]`);
        if (!el) continue;
        const sk = DATA.SKILLS[id];
        const cd = h.cds[id] || 0;
        const lv = save.skills[id] || 0;
        const pct = lv ? Math.min(100, (cd / sk.cd) * 100) : 0;
        const cdEl = el.querySelector('.sk-cd');
        // 优先用 CSS 变量驱动扇形冷却遮罩；没有 setProperty 的环境（旧内核 / 测试桩）退回高度遮罩
        if (cdEl.style.setProperty) cdEl.style.setProperty('--cd', pct.toFixed(1));
        else cdEl.style.height = `${pct}%`;
        el.querySelector('.sk-cd-text').textContent = cd > 0 ? cd.toFixed(cd < 1 ? 1 : 0) : '';
        el.classList.toggle('ready', lv > 0 && cd <= 0 && h.mp >= sk.mp);
        el.classList.toggle('nomp', lv > 0 && h.mp < sk.mp);
        const reason = !lv ? `未学习：需要 ${sk.unlock} 级，可在技能面板学习`
          : (cd > 0 ? `冷却中：还需 ${cd.toFixed(1)} 秒` : (h.mp < sk.mp ? `魔法不足：需要 ${sk.mp} 点` : '可以施放'));
        el.dataset.reason = reason;
        el.setAttribute('aria-disabled', String(!lv || cd > 0 || h.mp < sk.mp));
      }
      renderTracker();
      // 目标
      const tb = $('#target-box');
      tb.classList.toggle('is-hidden', !h.target);
      if (h.target) {
        $('#tg-name').textContent = `${h.target.name}${h.target.boss ? '（首领）' : ''}`;
        $('#tg-hp').style.width = `${(h.target.hp / h.target.maxHp) * 100}%`;
        $('#tg-hp-text').textContent = `${Math.max(0, Math.round(h.target.hp))} / ${h.target.maxHp}`;
      }
      // 独立首领 HUD：不使用 aria-live，避免每帧进度被读屏软件重复朗读。
      const bossBox = $('#boss-hud');
      if (bossBox) {
        bossBox.classList.toggle('is-hidden', !h.boss);
        bossBox.classList.toggle('with-siege', Boolean(h.siege));
        if (h.boss) {
          const boss = h.boss;
          bossBox.dataset.phase = String(boss.phase);
          $('#boss-name').textContent = boss.name;
          $('#boss-phase').textContent = `阶段 ${boss.phase}/3 · ${boss.phaseName}`;
          $('#boss-hp-fill').style.width = `${boss.maxHp ? Math.max(0, Math.min(100, boss.hp / boss.maxHp * 100)) : 0}%`;
          $('#boss-hp-text').textContent = `${Math.max(0, Math.round(boss.hp))} / ${Math.round(boss.maxHp)}`;
          const castBox = $('#boss-casting');
          castBox.classList.toggle('is-hidden', !boss.casting);
          if (boss.casting) {
            const c = boss.casting;
            $('#boss-cast-name').textContent = c.name;
            $('#boss-cast-time').textContent = `${c.remaining.toFixed(1)}s`;
            $('#boss-cast-fill').style.width = `${Math.round(c.progress * 100)}%`;
            $('#boss-cast-progress').setAttribute('aria-valuenow', String(Math.round(c.progress * 100)));
          }
        }
      }
      // 攻城
      const sb = $('#siege-bar');
      sb.classList.toggle('is-hidden', !h.siege);
      if (h.siege) {
        const s = h.siege;
        const target = L.siegeTarget(s);
        let text = '';
        let ratio = 0;
        if (s.phase === 'gate') {
          text = `第 ${s.gate + 1}/${DATA.SIEGE.gates} 道城门 · 守卫 ${s.killed}/${DATA.SIEGE.gateGuards}`;
          ratio = (s.gate * DATA.SIEGE.gateGuards + s.killed) / (DATA.SIEGE.gates * DATA.SIEGE.gateGuards);
        } else if (s.phase === 'general') {
          text = '击杀守城将军';
          ratio = 0.66;
        } else if (s.phase === 'flag') {
          text = `夺取王旗 ${Math.floor(s.flag)}/${DATA.SIEGE.flagTime} 秒（站到旗旁）`;
          ratio = 0.66 + 0.1 * (s.flag / DATA.SIEGE.flagTime);
        } else if (s.phase === 'defend') {
          text = `击退反扑 第 ${s.wave + 1}/${DATA.SIEGE.waves} 波 · ${s.killed}/${DATA.SIEGE.waveSize}`;
          ratio = 0.76 + 0.24 * ((s.wave * DATA.SIEGE.waveSize + s.killed) / (DATA.SIEGE.waves * DATA.SIEGE.waveSize));
        } else if (s.phase === 'win') { text = '攻城胜利'; ratio = 1; }
        else if (s.phase === 'fail') { text = '攻城失败'; }
        $('#sb-text').textContent = `阵亡 ${s.deaths}/${DATA.SIEGE.maxDeaths} · ${text}`;
        $('#sb-fill').style.width = `${Math.min(100, ratio * 100)}%`;
      }
    }

    /** 下方追踪卡优先呈现真实主线 / 轮回主线任务需求；上方目标血条不受影响。 */
    function liveTaskModel(save) {
      if (!LG.liveops || !LG.liveops.storyStatus) return null;
      const st = LG.liveops.storyStatus(save);
      if (!st.complete && st.chapter) {
        const kills = Object.entries(st.kills || {}).map(([key, p]) => {
          const labels = LG.LIVE && LG.LIVE.STORY_KILL_LABELS;
          const name = DATA.MONSTERS[key] ? DATA.MONSTERS[key].name : (labels && labels[key]) || key;
          return `${name} ${Math.min(p.value, p.target)}/${p.target}`;
        });
        const actions = Object.entries(st.actions || {}).filter(([, done]) => !done).map(([key]) => st.chapter.actionNames[key] || key);
        const bits = [];
        if (kills.length) bits.push(kills.join(' · '));
        if (st.chapter.reborn) bits.push(`转生 ${save.reborn || 0}/${st.chapter.reborn}`);
        if (actions.length) bits.push(`待办 ${actions.join('、')}`);
        // v5.6.1：已在目标地图时不要再说“前往”，否则玩家会反复点击、反复重载地图。
        const atBattle = !st.done && !actions.length && world.atStoryBattleMap && world.atStoryBattleMap(st.chapter.id);
        return {
          key: `story:${st.chapter.id}:${bits.join('|')}:${st.done}:${atBattle}`,
          kind: st.done ? '主线可完成' : (atBattle ? '主线进行中' : '主线任务'),
          title: `第 ${st.chapter.id} 章 · ${st.chapter.title}`,
          detail: bits.join(' · ') || '目标已达成',
          act: st.done ? 'open-story' : 'live-story-go',
          step: st.done ? '点击打开主线并领取奖励' : (atBattle ? '已在目标地图 · 挂机击杀即可推进' : '点击前往当前主线目标')
        };
      }
      if (LG.liveops.rebornStoryStatus) {
        const rq = LG.liveops.rebornStoryStatus(save);
        if (!rq.complete && rq.step) {
          const detail = rq.objectives.map((o) => `${o.label} ${Math.floor(o.value)}/${o.target}`).join(' · ');
          return {
            key: `reborn-story:${rq.reborn}:${rq.done}:${detail}`,
            kind: rq.done ? '轮回主线可完成' : '轮回主线',
            title: `第 ${rq.reborn} 转 · ${rq.step.title}`,
            detail,
            act: rq.done ? 'open-reborn' : 'open-story',
            step: rq.done ? '点击打开转生完成轮回主线' : '点击查看轮回主线要求'
          };
        }
      }
      return null;
    }

    /** 追踪只描述真实世界 / 主线 / 每日 / 转生状态，并给出可执行的下一步。 */
    function trackModel() {
      const save = getSave();
      if (!save) return null;
      const s = world.W.siege;
      if (s && !s.done) {
        const target = L.siegeTarget(s);
        return { key: `siege:${s.phase}:${s.gate}:${s.wave}:${s.killed}`, kind: '攻城目标', title: s.phase === 'flag' ? '前往王旗夺旗' : `推进${s.phase === 'gate' ? '城门' : (s.phase === 'general' ? '守城将军' : '反扑防线')}`, detail: s.phase === 'flag' ? `${Math.floor(s.flag)} / ${DATA.SIEGE.flagTime} 秒` : `当前阶段 ${s.killed} / ${target.count}`, act: 'track-siege', step: '寻路至当前攻城目标' };
      }
      const task = liveTaskModel(save);
      if (task) return task;
      const h = world.hud();
      if (h && h.target) return { key: `target:${h.target.name}:${Math.round(h.target.hp)}`, kind: '当前目标', title: h.target.name, detail: `生命 ${Math.max(0, Math.round(h.target.hp))} / ${h.target.maxHp}`, act: 'track-target', step: '锁定并接近目标' };
      const claimable = DATA.DAILY.find((t) => { const p = L.dailyProgress(save, t.id); return p.done && !p.claimed; });
      if (claimable) return { key: `claim:${claimable.id}`, kind: '奖励可领取', title: claimable.name, detail: '目标已完成，奖励尚未领取', act: 'open-daily', step: '打开每日任务领奖' };
      const todo = DATA.DAILY.find((t) => !L.dailyProgress(save, t.id).claimed);
      if (todo) {
        const p = L.dailyProgress(save, todo.id);
        const act = todo.type === 'enhances' ? 'open-enhance' : (todo.type === 'sign' ? 'open-daily' : 'track-farm');
        return { key: `daily:${todo.id}:${p.value}`, kind: '每日追踪', title: todo.name, detail: `${Math.floor(p.value)} / ${p.target} · ${todo.desc}`, act, step: todo.type === 'enhances' ? '前往强化' : (todo.type === 'sign' ? '领取签到' : '前往合适野外地图') };
      }
      const check = L.canReborn(save);
      if (!check.ok && save.reborn < DATA.MAX_REBORN) {
        const cost = L.rebornCost(save.reborn);
        return { key: `reborn:${save.level}:${save.mats.pill}:${save.gold}`, kind: '转生缺口', title: check.reason, detail: `等级 ${save.level}/${DATA.MAX_LEVEL} · 转生丹 ${save.mats.pill || 0}/${cost.pill}`, act: save.level < DATA.MAX_LEVEL ? 'track-farm' : 'open-reborn', step: save.level < DATA.MAX_LEVEL ? '继续战斗升级' : '查看转生条件与材料来源' };
      }
      return { key: `farm:${world.W.mapId}:${save.level}`, kind: '成长目标', title: world.W.map.safe ? '前往野外历练' : '继续清剿当前区域', detail: `${world.W.map.name} · 累计击杀 ${save.stats.kills}`, act: 'track-farm', step: '选择最高已解锁野外地图' };
    }

    function renderTracker() {
      const model = trackModel();
      const box = $('#tracker');
      if (!model || !box) return;
      const key = `${model.key}:${model.act}`;
      if (state.trackKey === key) return;
      state.trackKey = key;
      box.dataset.act = model.act;
      box.dataset.reason = model.step;
      box.setAttribute('aria-label', `${model.kind}：${model.title}。${model.step}`);
      const kind = box.querySelector('.tr-kind');
      const title = box.querySelector('.tr-title');
      const detail = box.querySelector('.tr-detail');
      const step = box.querySelector('.tr-step');
      if (kind) kind.textContent = model.kind;
      if (title) title.textContent = model.title;
      if (detail) detail.textContent = model.detail;
      if (step) step.textContent = model.step;
    }

    function bestFarmMap() {
      const save = getSave();
      const list = DATA.MAPS.filter((m) => !m.safe && !m.siege && L.mapUnlocked(save, m.id));
      return list.length ? list[list.length - 1].id : 'village';
    }

    function drawMinimap() {
      const cv = $('#minimap');
      if (!cv) return;
      const g = cv.getContext('2d');
      const mm = world.minimap();
      const scale = Math.min(cv.width / mm.w, cv.height / mm.h);
      g.clearRect(0, 0, cv.width, cv.height);
      g.fillStyle = '#1d1518';
      g.fillRect(0, 0, cv.width, cv.height);
      // 网格：让小地图一眼是「地图」，而不是深色空卡上飘两个点。
      g.strokeStyle = 'rgba(214,181,109,0.13)'; g.lineWidth = 1;
      for (let gx = 24; gx < cv.width; gx += 24) { g.beginPath(); g.moveTo(gx, 0); g.lineTo(gx, cv.height); g.stroke(); }
      for (let gy = 24; gy < cv.height; gy += 24) { g.beginPath(); g.moveTo(0, gy); g.lineTo(cv.width, gy); g.stroke(); }
      const dot = (x, y, r, color) => {
        g.fillStyle = color;
        g.beginPath();
        g.arc(x * scale, y * scale, r, 0, Math.PI * 2);
        g.fill();
      };
      for (const mk of mm.marks) dot(mk.x, mk.y, mk.kind === 'flag' ? 5 : 4, mk.kind === 'flag' ? '#ff4d6a' : '#d6b56d');
      for (const n of mm.npcs) dot(n.x, n.y, 3.5, '#7ff0c0');
      for (const d of mm.drops) dot(d.x, d.y, 2.2, d.item ? '#b978ff' : '#7fd8ff');
      for (const m of mm.monsters) dot(m.x, m.y, m.boss ? 4.5 : 2.6, m.boss ? '#ff4d6a' : '#e2566c');
      for (const p of mm.others || []) {
        dot(p.x, p.y, p.whale ? 4.2 : 3.2, p.whale ? '#ff9f68' : '#7ff0c0');
        if (p.whale) {
          g.strokeStyle = 'rgba(255,159,104,0.8)'; g.lineWidth = 1;
          g.beginPath(); g.arc(p.x * scale, p.y * scale, 6, 0, Math.PI * 2); g.stroke();
        }
      }
      if (mm.player) dot(mm.player.x, mm.player.y, 4, '#ffd166');
    }

    /* ───────────── 日志 / 公告 / 提示 ───────────── */

    function appendLogLine(msg, kind, name) {
      const box = $('#log');
      if (!box) return;
      const div = document.createElement('div');
      if (kind) div.className = kind;
      if (name) {
        const who = document.createElement('b');
        who.textContent = `${name}：`;
        div.appendChild(who);
      }
      const text = document.createElement('span');
      text.textContent = msg;
      div.appendChild(text);
      box.appendChild(div);
      while (box.children.length > 40) box.removeChild(box.firstChild);
    }
    function log(msg, kind) {
      appendLogLine(msg, kind);
      const s = getSave();
      if (s && LG.liveops && LG.liveops.pushChat) LG.liveops.pushChat(s, { kind: 'system', name: '系统', text: msg });
    }
    /** 世界频道消息只渲染（事务写入已在 liveops 完成），避免重复入档。 */
    function say(entry) {
      if (!entry || !entry.text) return;
      const cls = entry.kind === 'ai' ? 'level' : entry.kind === 'player' ? 'skill' : entry.kind === 'rival' ? 'boss' : 'system';
      appendLogLine(entry.text, cls, entry.name);
    }

    function banner(msg) {
      const el = $('#banner');
      if (!el) return;
      el.textContent = msg;
      el.classList.remove('is-hidden');
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => el.classList.add('is-hidden'), 2200);
    }

    function toast(msg, kind) {
      const el = $('#toast');
      if (!el) return;
      el.textContent = msg;
      el.className = kind || '';
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.add('is-hidden'), 1900);
    }

    /* ───────────── 面板 ───────────── */

    function open(name) {
      if (!PANEL_TITLES[name]) return;
      const body = $('#panel-body');
      if (state.panel) state.scroll[state.panel] = body.scrollTop || 0;
      if (state.panel === name) { render(); return; }
      state.stack.push(name);
      state.returnFocus.push(document.activeElement || null);
      state.panel = name;
      state.resetArmed = false;
      $('#panel-title').textContent = PANEL_TITLES[name];
      syncLayer();
      render();
      focusPanel();
    }

    /** 关闭 LIFO 最上层；只有栈空时才归还游戏焦点与交互。 */
    function close() {
      if (!state.stack.length) return false;
      if (state.panel) state.scroll[state.panel] = $('#panel-body').scrollTop || 0;
      state.stack.pop();
      const closedOrigin = state.returnFocus.pop();
      state.panel = state.stack.length ? state.stack[state.stack.length - 1] : null;
      state.resetArmed = false;
      if (state.panel) {
        $('#panel-title').textContent = PANEL_TITLES[state.panel];
        render();
        focusPanel();
      }
      syncLayer(closedOrigin);
      return true;
    }

    function closeAll() {
      while (state.stack.length) close();
      return true;
    }

    function render() {
      if (!state.panel) return;
      const body = $('#panel-body');
      const builders = Object.assign({
        role: panelRole, bag: panelBag, skill: panelSkill, enhance: panelEnhance, reborn: panelReborn,
        map: panelMap, shop: panelShop, siege: panelSiege, daily: panelDaily, ach: panelAch, settings: panelSettings, more: panelMore
      }, live ? live.panels() : {});
      const html = builders[state.panel]();
      body.innerHTML = html.replace(/<button([^>]*?) disabled>/g, '<button$1 aria-disabled="true" data-reason="当前条件未满足；请查看该行说明">');
      body.scrollTop = state.scroll[state.panel] || 0;
      // 装备 / 背包格子的品质色（走 CSSOM，避免内联样式）。
      for (const el of body.querySelectorAll('[data-color]')) {
        el.style.color = el.getAttribute('data-color');
      }
      for (const el of body.querySelectorAll('[data-border]')) {
        el.style.borderColor = el.getAttribute('data-border');
      }
      for (const el of body.querySelectorAll('[data-width]')) {
        el.style.width = `${el.getAttribute('data-width')}%`;
      }
      // 时装卡片底色 / 住宅装饰主题色（走 CSSOM，避免内联 style 被 CSP 拦截）。
      for (const el of body.querySelectorAll('[data-bg]')) {
        el.style.backgroundColor = el.getAttribute('data-bg');
      }
      for (const el of body.querySelectorAll('[data-decor-color]')) {
        el.style.setProperty('--decor-color', el.getAttribute('data-decor-color'));
      }
      if (state.panel === 'role') drawRolePortrait(body);
    }

    /** 角色面板：写实立绘优先，程序化 canvas 立绘兜底。 */
    function drawRolePortrait(body) {
      const cv = body.querySelector ? body.querySelector('#role-portrait') : null;
      const sprite = body.querySelector ? body.querySelector('[data-role-sprite]') : null;
      const save = getSave(); if (!save) return;
      const fashion = (save.fashion && save.fashion.equipped) || {};
      const fpath = LG.sprites && LG.sprites.fashionPath ? LG.sprites.fashionPath(save.cls, fashion) : '';
      const ratio = 2;
      const cssW = 240; const cssH = 250;
      let g = null;
      if (cv && cv.getContext) {
        cv.width = cssW * ratio; cv.height = cssH * ratio;
        g = cv.getContext('2d');
        if (g) {
          g.setTransform ? g.setTransform(ratio, 0, 0, ratio, 0, 0) : g.scale(ratio, ratio);
          g.clearRect(0, 0, cssW, cssH);
        }
      }
      // 程序化立绘只作图片加载失败时的兜底：用干净的本体（不带几何翅膀），
      // 避免从写实 PNG 的透明区域透出来形成「写实重甲 + 塑料色块」的撕裂画风。
      const paintFallback = () => {
        if (!g || !LG.art || !LG.art.drawPortrait) return;
        const bgg = g.createRadialGradient ? g.createRadialGradient(cssW / 2, cssH * 0.46, 8, cssW / 2, cssH * 0.46, 118) : null;
        if (bgg && bgg.addColorStop) {
          bgg.addColorStop(0, 'rgba(255,180,110,0.16)');
          bgg.addColorStop(0.6, 'rgba(120,80,160,0.08)');
          bgg.addColorStop(1, 'rgba(0,0,0,0)');
          g.fillStyle = bgg; g.fillRect(0, 0, cssW, cssH);
        }
        LG.art.drawPortrait(g, {
          x: cssW / 2, y: cssH - 26, scale: 1.28, cls: save.cls, rank: save.reborn || 1,
          weapon: save.equip && save.equip.weapon && save.equip.weapon.gun ? 'gun' : undefined,
          fashion: {}
        });
      };
      if (sprite) {
        const showSprite = () => { sprite.style.display = ''; };
        const showCanvas = () => { sprite.style.display = 'none'; paintFallback(); };
        sprite.style.display = 'none'; // 加载期间先露程序立绘，避免空白
        if (sprite.complete && sprite.naturalWidth > 0) showSprite();
        else { sprite.onload = showSprite; sprite.onerror = showCanvas; }
      }
      // 有完整写实时装形象时，canvas 保持透明，只让图片显示；否则画程序立绘兜底。
      if (!fpath) paintFallback();
    }

    function panelRole() {
      const save = getSave();
      const stats = L.computeStats(save);
      const cls = DATA.CLASSES[save.cls];
      const rank = L.classRank(save.cls, save.reborn);
      const gear = (name, color, opts) => LG.icons && LG.icons.gear ? LG.icons.gear(name, color, opts) : icon(name);

      // 经典传奇装备栏：按左右两列围绕中央角色立绘排布。
      const leftSlots = ['helm', 'neck', 'weapon', 'bracer', 'ring'];
      const rightSlots = ['charm', 'medal', 'armor', 'belt', 'boots'];
      const slotPaper = (id) => {
        const s = DATA.SLOTS.find((x) => x.id === id);
        const item = save.equip[id];
        const q = item ? DATA.QUALITIES[item.quality] : null;
        const inner = gear(id, q ? q.color : '#6b5748', { gem: Boolean(item), equipped: Boolean(item) });
        const name = item ? esc(item.name) : s.name;
        // title 保留完整装备名，窄屏两行显示不全时仍可长按/悬浮查看。
        return `<div class="paper-slot${item ? ' filled' : ''}" role="button" tabindex="0" data-act="live-equip-open" data-arg="${id}" data-border="${q ? q.color : 'rgba(255,255,255,0.14)'}" title="${name}">
          <span class="ps-icon">${inner}</span>
          <span class="ps-name">${name}</span>
          ${item && item.enhance ? `<span class="ps-enh">+${item.enhance}</span>` : ''}
        </div>`;
      };
      const column = (ids) => ids.map(slotPaper).join('');

      const bar = (label, value, max, kind) => {
        const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((value / max) * 100))) : 0;
        return `<div class="legend-stat-bar"><div class="lsb-label"><span>${label}</span><b>${L.fmt(value)} / ${L.fmt(max)}</b></div>
          <div class="lsb-track ${kind}"><span data-width="${pct}"></span></div></div>`;
      };
      const maxHp = Math.max(1, stats.hp);
      const maxMp = Math.max(1, stats.mp);
      const hp = Math.max(0, Math.min(maxHp, save.hp == null ? maxHp : save.hp));
      const mp = Math.max(0, Math.min(maxMp, save.mp == null ? maxMp : save.mp));
      const expNeed = L.expForLevel ? L.expForLevel(save.level) : 0;
      const statRows = [
        ['物理攻击', `${L.fmt(stats.atk)}`], ['魔法防御', `${L.fmt(stats.def)}`],
        ['暴击', `${L.fmt(stats.crit)}%`], ['暴击伤害', `${L.fmt(stats.critDmg)}%`],
        ['吸血', `${L.fmt(stats.lifesteal)}%`], ['闪避', `${L.fmt(stats.dodge)}%`],
        ['攻速', `${L.fmt(stats.aspd)}%`], ['移速', `${L.fmt(stats.mspd)}%`],
        ['命中', `${L.fmt(stats.hit)}%`], ['伤害减免', `${L.fmt(stats.dmgRed)}%`],
        ['幸运', `${L.fmt(stats.luck)}`]
      ].map(([k, v]) => `<div class="row"><span>${k}</span><b>${v}</b></div>`).join('');
      const titles = L.availableTitles(save).map((id) => (
        `<option value="${id}"${id === save.title ? ' selected' : ''}>${esc(DATA.TITLES[id].name)}</option>`
      )).join('');
      const bonus = DATA.TITLES[save.title] ? DATA.TITLES[save.title].bonus : {};
      const bonusText = Object.keys(bonus).map((k) => statText(k, bonus[k])).join(' · ') || '无属性加成';

      return `<div class="legend-role">
        <section class="lr-paperdoll" aria-label="角色装备与形象">
          <div class="lr-doll-grid">
            <div class="lr-col">${column(leftSlots)}</div>
            <div class="lr-stage">
              ${(() => {
                // 穿了时装就整体换成同画风的写实套装形象；没穿则用职业立绘。
                const equipped = (save.fashion && save.fashion.equipped) || {};
                const fpath = LG.sprites && LG.sprites.fashionPath ? LG.sprites.fashionPath(save.cls, equipped) : '';
                const path = fpath || (LG.sprites ? LG.sprites.classPath(save.cls) : '');
                return path ? `<img class="role-portrait-img${fpath ? ' is-fashion' : ''}" src="${path}" alt="${esc(cls.name)}立绘" data-role-sprite="1">` : '';
              })()}
              <canvas id="role-portrait" width="480" height="500" aria-label="${esc(cls.name)}立绘"></canvas>
              <div class="lr-nameplate"><b>${esc(save.name)}</b><span>${esc(cls.name)} · ${rank.tier}阶 ${esc(rank.title)}</span>
                ${(() => {
                  // 「装备穿在身上」的可见反馈：名牌下直接列出当前手持武器与身上时装，
                  // 换装备/换时装后这一行立刻变，玩家不用靠猜。
                  const w = save.equip && save.equip.weapon;
                  const eq = (save.fashion && save.fashion.equipped) || {};
                  const setId = LG.sprites && LG.sprites.fashionSet ? LG.sprites.fashionSet(eq) : null;
                  const setName = setId && LG.LIVE && LG.LIVE.FASHION_SETS && LG.LIVE.FASHION_SETS[setId]
                    ? LG.LIVE.FASHION_SETS[setId].name : '无时装';
                  return `<span class="lr-wearing">持 ${w ? esc(w.name) : '空手'} · ${esc(setName)}</span>`;
                })()}
              </div>
            </div>
            <div class="lr-col">${column(rightSlots)}</div>
          </div>
          <div class="lr-actions">
            <button class="btn" data-act="equip-best">一键装备最强</button>
            <button class="btn" data-open="enhance">前往强化</button>
          </div>
        </section>
        <section class="lr-attributes" aria-label="角色属性">
          <div class="lr-power"><span>战斗力</span><b>${L.fmt(stats.power)}</b></div>
          <div class="lr-idcard">
            <div class="row"><span>等级</span><b>${save.level} / ${DATA.MAX_LEVEL}</b></div>
            <div class="row"><span>行会</span><b>烬火行会</b></div>
            <div class="row"><span>职业</span><b>${esc(cls.name)}</b></div>
            <div class="row"><span>转生</span><b>${save.reborn} / ${DATA.MAX_REBORN}</b></div>
            <div class="row"><span>称号</span><b>${esc(DATA.TITLES[save.title] ? DATA.TITLES[save.title].name : '无名')}</b></div>
          </div>
          ${bar('生命', hp, maxHp, 'hp')}
          ${bar('魔法', mp, maxMp, 'mp')}
          ${bar('经验', save.exp || 0, expNeed || 1, 'exp')}
          <h3 class="sec-title">详细属性</h3>
          <div class="lr-stat-grid">${statRows}</div>
          <h3 class="sec-title">战绩</h3>
          <div class="lr-stat-grid">
            <div class="row"><span>累计击杀</span><b>${L.fmt(save.stats.kills)}</b></div>
            <div class="row"><span>首领击杀</span><b>${L.fmt(save.stats.bossKills)}</b></div>
            <div class="row"><span>累计金币</span><b>${L.fmt(save.stats.goldEarned)}</b></div>
            <div class="row"><span>攻城胜利</span><b>${save.stats.siegeWins}</b></div>
            <div class="row"><span>最高强化</span><b>+${save.stats.enhanceMax}</b></div>
          </div>
          <h3 class="sec-title">称号加成</h3>
          <select id="title-select">${titles}</select>
          <p class="muted">当前加成：${esc(bonusText)}</p>
        </section>
      </div>`;
    }

    function panelBag() {
      const save = getSave();
      const cells = [];
      for (let i = 0; i < DATA.BAG_SIZE; i += 1) {
        const it = save.bag[i];
        if (!it) { cells.push('<div class="cell"></div>'); continue; }
        const q = DATA.QUALITIES[it.quality];
        const slot = L.slotById(it.slot);
        cells.push(`<div class="cell filled${state.bagSel === it.id ? ' selected' : ''}" role="button" tabindex="0" data-act="bag-sel" data-arg="${it.id}" data-border="${q.color}" title="${esc(it.name)}" aria-label="${esc(it.name)}">
          <span data-color="${q.color}">${icon(slot.id)}</span>
          ${it.enhance ? `<span class="c-enh">+${it.enhance}</span>` : ''}
          ${it.locked ? `<span class="c-lock">${icon('lock')}</span>` : ''}
        </div>`);
      }
      const sel = save.bag.find((it) => it.id === state.bagSel) || null;
      let detail = '<p class="muted">点击左侧格子查看装备详情。装备可穿戴、锁定、回收，或送去强化。</p>';
      if (sel) {
        const cur = save.equip[sel.slot];
        const diff = L.itemScore(sel) - (cur ? L.itemScore(cur) : 0);
        const curText = cur ? `当前：${esc(cur.name)}（评分 ${L.itemScore(cur)}）` : '该部位尚未装备';
        detail = `${itemTitle(sel)}
          ${itemLines(sel)}
          <div class="compare">${curText}<br>换上后评分 <b class="${diff >= 0 ? 'up' : 'down'}">${diff >= 0 ? '+' : ''}${diff}</b></div>
          <div class="btn-row">
            <button class="btn primary" data-act="equip" data-arg="${sel.id}">装备</button>
            <button class="btn" data-act="lock" data-arg="${sel.id}">${sel.locked ? '解锁' : '锁定'}</button>
            <button class="btn" data-act="recycle-one" data-arg="${sel.id}">回收（+${L.recycleValue(sel)} 金币）</button>
            <button class="btn" data-act="enh-from-bag" data-arg="${sel.id}">强化</button>
          </div>`;
      }
      const auto = save.settings.autoRecycle;
      return `<div class="grid-2">
        <div>
          <div class="btn-row">
            <button class="btn primary" data-act="equip-best">一键装备最强</button>
            <button class="btn" data-act="recycle-q" data-arg="0">回收普通</button>
            <button class="btn" data-act="recycle-q" data-arg="1">回收 ≤优秀</button>
            <button class="btn" data-act="recycle-q" data-arg="2">回收 ≤精良</button>
            <button class="btn" data-act="sort-bag">整理</button>
          </div>
          <div class="bag-grid">${cells.join('')}</div>
          <p class="muted">背包 ${save.bag.length}/${DATA.BAG_SIZE} · 自动回收：${auto < 0 ? '关闭' : `品质 ≤${DATA.QUALITIES[auto].name}`}（在设置里调整）</p>
        </div>
        <div class="card item-detail">${detail}</div>
      </div>`;
    }

    function panelSkill() {
      const save = getSave();
      const ids = DATA.CLASSES[save.cls].skills;
      return ids.map((id, skillIndex) => {
        const sk = DATA.SKILLS[id];
        const displayName = L.skillName(id, save.reborn);
        const lv = save.skills[id] || 0;
        const locked = lv === 0;
        const cost = locked ? { page: 0, gold: 500 } : L.skillCost(id, lv);
        const cap = DATA.SKILL_CAPS[skillIndex] || DATA.MAX_SKILL_LEVEL;
        const maxed = lv >= cap;
        const power = locked ? sk.power : L.skillPower(id, lv, save.reborn, save.ascend && save.ascend.rank);
        const can = !maxed && (locked ? save.level >= sk.unlock : ((save.mats.page || 0) >= cost.page && save.gold >= cost.gold));
        const label = maxed ? '已满级' : (locked ? `学习（${sk.unlock} 级）` : '升级');
        return `<div class="skill-card">
          <div class="sc-icon">${skillIcon(id)}</div>
          <div class="sc-main">
            <div class="sc-name">${esc(displayName)} ${locked ? '<span class="tag warn">未学习</span>' : `<span class="tag ok">Lv.${lv}/${cap}</span>`}</div>
            <div class="sc-desc">${esc(sk.desc)}${sk.power ? ` 当前倍率 ${Math.round(power * 100)}%。` : ''}</div>
            <div class="sc-desc">冷却 ${sk.cd} 秒 · 耗魔 ${sk.mp}${maxed ? '' : ` · 消耗 ${cost.page ? `残页 ${cost.page} · ` : ''}金币 ${L.fmt(cost.gold)}`}</div>
          </div>
          <button class="btn${can ? ' primary' : ''}" data-act="skill-up" data-arg="${id}"${can ? '' : ' disabled'}>${label}</button>
        </div>`;
      }).join('') + `<p class="muted">技能残页：${save.mats.page || 0} · 技能倍率每级 +8%，四技能上限依次为 10/20/30/30/30（按职业技能数取前四项）。<br>当前为 ${L.classRank(save.cls, save.reborn).tier} 阶「${esc(L.classRank(save.cls, save.reborn).title)}」形态；前五转每转 +8% 技能倍率，六至十转每转 +22%（十转累计 +150%），与技能等级加成叠乘，技能 id 保持不变。</p>`;
    }

    function allItems() {
      const save = getSave();
      const list = [];
      for (const slot of DATA.SLOT_IDS) {
        if (save.equip[slot]) list.push({ where: 'equip', id: slot, item: save.equip[slot] });
      }
      for (const it of save.bag) list.push({ where: 'bag', id: it.id, item: it });
      return list;
    }

    function panelEnhance() {
      const save = getSave();
      const list = allItems();
      if (!state.enhSel || !list.some((e) => e.where === state.enhSel.where && e.id === state.enhSel.id)) {
        state.enhSel = list.length ? { where: list[0].where, id: list[0].id } : null;
      }
      const cells = list.map((e) => {
        const q = DATA.QUALITIES[e.item.quality];
        const slot = L.slotById(e.item.slot);
        const selected = state.enhSel && state.enhSel.where === e.where && state.enhSel.id === e.id;
        return `<div class="cell filled${selected ? ' selected' : ''}" role="button" tabindex="0" data-act="enh-sel" data-arg="${e.where}:${e.id}" data-border="${q.color}" title="${esc(e.item.name)}" aria-label="${esc(e.item.name)}">
          <span data-color="${q.color}">${icon(slot.id)}</span>
          ${e.item.enhance ? `<span class="c-enh">+${e.item.enhance}</span>` : ''}
        </div>`;
      }).join('');
      const sel = state.enhSel ? list.find((e) => e.where === state.enhSel.where && e.id === state.enhSel.id) : null;
      let detail = '<p class="muted">没有可强化的装备。</p>';
      if (sel) {
        const it = sel.item;
        const maxed = it.enhance >= DATA.MAX_ENHANCE;
        const cost = L.enhanceCost(it);
        const chance = Math.round(L.enhanceChance(it) * 100);
        const canEnh = !maxed && (save.mats.stone || 0) >= cost.stone && save.gold >= cost.gold;
        const canBless = (it.bless || 0) < 10 && (save.mats.oil || 0) >= 1;
        detail = `${itemTitle(it)}
          ${itemLines(it)}
          <div class="compare">评分 ${L.itemScore(it)} · ${sel.where === 'equip' ? '已装备' : '在背包中'}</div>
          <div class="btn-row">
            <button class="btn${canEnh ? ' primary' : ''}" data-act="enhance"${canEnh ? '' : ' disabled'}>
              ${maxed ? '强化已满' : `强化 +${it.enhance + 1}（成功率 ${chance}% · 强化石 ${cost.stone} · 金币 ${L.fmt(cost.gold)}）`}
            </button>
            <button class="btn${canBless ? ' primary' : ''}" data-act="bless"${canBless ? '' : ' disabled'}>
              ${(it.bless || 0) >= 10 ? '祝福已满' : '祝福（消耗 1 祝福油）'}
            </button>
          </div>
          <p class="muted">强化失败不掉级，只消耗材料；祝福值满 10 时主属性额外 +10%。<br>持有：强化石 ${save.mats.stone || 0} · 祝福油 ${save.mats.oil || 0} · 金币 ${L.fmt(save.gold)}</p>`;
      }
      return `<div class="grid-2">
        <div>
          <h3 class="sec-title">选择装备（已装备的在前）</h3>
          <div class="bag-grid">${cells}</div>
        </div>
        <div class="card item-detail">${detail}</div>
      </div>`;
    }

    function panelReborn() {
      const save = getSave();
      // 唯一判定源仍是 logic；这里的三个条件只是对同一成本与存档的可视化。
      const check = L.canReborn(save);
      const cost = L.rebornCost(save.reborn);
      const next = Math.min(DATA.MAX_REBORN, save.reborn + 1);
      const rank = L.classRank(save.cls, save.reborn);
      const nextRank = L.classRank(save.cls, save.reborn + 1);
      const ascend = rank.tier >= 6;
      const statGain = save.reborn >= 5 ? 35 : 15;
      const statTotal = L.rebornStatMultiplier(next).toFixed(2);
      const conditions = [
        { name: '烬火等级', value: `${save.level} / ${DATA.MAX_LEVEL}`, pass: save.level >= DATA.MAX_LEVEL, action: 'track-farm', next: '前往野外战斗升级' },
        { name: '转生丹', value: `${save.mats.pill || 0} / ${cost.pill}`, pass: (save.mats.pill || 0) >= cost.pill, action: 'open-shop', next: '首领掉落，或商城元宝兑换' },
        { name: '转生金币', value: `${L.fmt(save.gold)} / ${L.fmt(cost.gold)}`, pass: save.gold >= cost.gold, action: 'track-farm', next: '战斗、任务与回收装备获取' }
      ];
      const passed = conditions.filter((c) => c.pass).length;
      const rows = conditions.map((c) => `<div class="reborn-condition${c.pass ? ' pass' : ''}">
        <span class="rc-mark" aria-hidden="true">${c.pass ? '✓' : '—'}</span>
        <div><b>${c.name}</b><span>${c.value}</span><small>${c.pass ? '条件已满足' : esc(c.next)}</small></div>
        ${c.pass ? '<span class="tag ok">通过</span>' : `<button class="btn small" data-act="${c.action}">前往</button>`}
      </div>`).join('');
      const quest = save.liveopsReady && LG.liveops ? LG.liveops.rebornStoryStatus(save) : null;
      const questBlock = !quest ? '' : quest.complete
        ? `<div class="card reborn-special"><div class="row"><span>轮回主线 · 全部完成</span><b class="tag ok">十转已记录</b></div><p class="muted">十次轮回都已写进天穹协约。转生条件仍按满级、转生丹与金币的真实规则执行。</p></div>`
        : `<div class="card reborn-special"><div class="row"><span>轮回主线 · 第 ${quest.reborn} 转「${esc(quest.step.title)}」</span><b>${quest.done ? '可完成' : '进行中'}</b></div><p class="muted">${esc(quest.step.text)}</p><blockquote>${esc(quest.step.quote)}</blockquote>${quest.objectives.map((o) => `<div class="row"><span>${esc(o.label)}</span><b>${Math.floor(o.value)}/${o.target}</b></div>`).join('')}<div class="btn-row">${quest.done ? '<button class="btn small primary" data-act="reborn">完成轮回主线并转生</button>' : '<button class="btn small" data-open="story">查看天穹主线</button>'}</div></div>`;
      const asc = save.reborn >= DATA.MAX_REBORN && save.liveopsReady && LG.liveops ? LG.liveops.ascendStatus(save) : null;
      const ascendBlock = !asc ? '' : `<section class="card reborn-special ascension-endgame">
        <p class="eyebrow">BEYOND REBIRTH · 满转之后</p>
        <h3>超越境界 · ${asc.rank}/${asc.max}${asc.next ? ` 「${esc(asc.next.name)}」` : ' · 已修满'}</h3>
        <p class="muted">${asc.next ? esc(asc.next.desc) : '十境修满不是成神，是终于能替别人守住做人的位置。'}</p>
        ${asc.next ? `<div class="grid-2">
          <div><div class="row"><span>主属性</span><b>×${asc.next.statMul.toFixed(2)}</b></div><div class="row"><span>技能倍率</span><b>×${asc.next.skillMul.toFixed(2)}</b></div><div class="row"><span>金币</span><b>${L.fmt(asc.next.gold)}</b></div></div>
          <div><div class="row"><span>强化石</span><b>${asc.next.stone}</b></div><div class="row"><span>技能残页</span><b>${asc.next.page}</b></div><div class="row"><span>魔神铸片 / 钻石</span><b>${asc.next.shard} / ${L.fmt(asc.next.diamonds)}</b></div></div>
        </div><div class="btn-row"><button class="btn primary" data-act="live-ascend" data-arg="${asc.canPayShard ? 'shard' : 'diamonds'}"${asc.materialOk ? '' : ' aria-disabled="true"'}>${asc.materialOk ? `突破第 ${asc.next.rank} 境` : asc.reason || '材料不足'}</button></div>` : '<p class="muted">你已把星神、恶魔与终焉留下的答案全部写回自己身上。新的传说从你守着的城市开始。</p>'}
      </section>`;
      return `${ascendBlock}<div class="ascension-shell">
        <div class="ascension-hero">
          <div class="tier-sigil${ascend ? ' ascend' : ''}" aria-label="${rank.tier} 阶"><b>${rank.tier}</b><span>阶</span></div>
          <div><p class="eyebrow">${ascend ? 'BEYOND THE SKY · 破界升阶' : 'SKYBOUND REBIRTH'}</p><h3>${esc(rank.title)} <span>→ ${esc(nextRank.title)}</span></h3><p>第 ${save.reborn} 转 → 第 ${next} 转 · 基础属性永久 +${statGain}%（累计 ×${statTotal}）</p></div>
          <strong>${passed} / 3</strong>
        </div>
        <div class="ascension-progress" aria-label="转生条件进度"><i data-width="${Math.round(passed / 3 * 100)}"></i></div>
        <div class="reborn-conditions">${rows}</div>
        ${questBlock}
        <div class="grid-2 reborn-summary">
          <div class="card"><h3 class="sec-title">保留</h3><p class="muted">装备、技能等级、材料与全部成就保留。技能 id 不变，名称与倍率随 ${rank.tier} 阶同源进阶；六阶起技能特效全面升华。</p></div>
          <div class="card"><h3 class="sec-title">重置与解锁</h3><p class="muted">等级回到 1 级；前五转属性每转 +15%，六到十转每转 +35% 并解锁破界光环。100 级、10 转规则不变。</p></div>
        </div>
        <div class="btn-row ascension-action"><button class="btn primary" data-act="reborn"${check.ok ? '' : ' aria-disabled="true"'} data-reason="${esc(check.reason)}">${check.ok ? `完成第 ${next} 转` : esc(check.reason)}</button></div>
      </div>`;
    }

    function panelMore() {
      const entries = ['story', 'enhance', 'map', 'shop', 'siege', 'daily', 'ach', 'settings'];
      return `<p class="muted">其余系统都在这里。进入后可按 Esc 或安卓返回键回到本页。</p><div class="more-grid">${entries.map((id) => `<button class="btn more-entry" data-open="${id}">${icon(id)}<span>${PANEL_TITLES[id]}</span></button>`).join('')}</div>`;
    }

    function panelMap() {
      const save = getSave();
      const item = (m) => {
        const unlocked = L.mapUnlocked(save, m.id);
        const current = world.W.mapId === m.id;
        const mobs = m.mobs.map((id) => DATA.MONSTERS[id].name).join('、');
        const desc = m.siege
          ? m.desc
          : `${m.desc}<br>怪物：${mobs || '无'}${m.boss ? ` · 首领：${DATA.MONSTERS[m.boss].name}` : ''}`;
        const btn = current
          ? '<span class="tag ok">当前</span>'
          : (unlocked ? `<button class="btn small primary" data-act="goto-map" data-arg="${m.id}">前往</button>` : `<span class="tag warn">${esc(L.mapLockReason(save, m.id))}</span>`);
        const tag = m.siege ? '攻城' : (m.safe ? '安全区' : (m.ngPlus ? `${m.ngPlus <= 3 ? '二周目' : '三周目'} ${m.ngPlus - (m.ngPlus <= 3 ? 0 : 3)}` : (m.rebornTier ? `${m.rebornTier} 转` : `${m.minLv} 级+`)));
        return `<div class="list-item${unlocked ? '' : ' locked'}">
          <div class="li-icon">${icon(m.siege ? 'siege' : (m.safe ? 'shop' : 'sword'))}</div>
          <div class="li-main"><div class="li-name">${esc(m.name)} <span class="tag${m.rebornTier ? ' glow' : ''}">${tag}</span></div><div class="li-desc">${desc}</div></div>
          ${btn}
        </div>`;
      };
      const base = DATA.MAPS.filter((m) => !m.rebornTier && !m.siege && !m.ngPlus);
      const reborn = DATA.MAPS.filter((m) => m.rebornTier).sort((a, b) => a.rebornTier - b.rebornTier);
      const ngPlus = DATA.MAPS.filter((m) => m.ngPlus && m.ngPlus <= 3).sort((a, b) => a.ngPlus - b.ngPlus);
      const ngTriple = DATA.MAPS.filter((m) => m.ngPlus > 3).sort((a, b) => a.ngPlus - b.ngPlus);
      const siege = DATA.MAPS.filter((m) => m.siege);
      const rebornDone = reborn.filter((m) => L.mapUnlocked(save, m.id)).length;
      const ngDone = ngPlus.filter((m) => L.mapUnlocked(save, m.id)).length;
      return `<div class="map-groups">
        <h3 class="sec-title">历练之地</h3>${base.map(item).join('')}
        <h3 class="sec-title">轮回十图 <span class="tag glow">${rebornDone}/${reborn.length}</span></h3>
        <p class="muted">每完成一转，解锁一张全新的轮回地图：更高等级的首领、更稀有掉落，也是挂机收益最高的去处。</p>
        ${reborn.map(item).join('')}
        <h3 class="sec-title">二周目 · 星神与终焉 <span class="tag glow">${ngDone}/${ngPlus.length}</span></h3>
        <p class="muted">主线第十章完成后开启。星神观星台、渊魔裂隙与无名终焉互相咬合，掉落星神与凡人套装部件。</p>
        ${ngPlus.map(item).join('')}
        <h3 class="sec-title">三周目 · 回声纪元 <span class="tag glow">${ngTriple.filter((m) => L.mapUnlocked(save, m.id)).length}/${ngTriple.length}</span></h3>
        <p class="muted">主线第十八章完成后开启。零号把每个人的最优解都算好了，你只需要守住自己的那一句“可是”。</p>
        ${ngTriple.map(item).join('')}
        ${siege.length ? `<h3 class="sec-title">特殊战场</h3>${siege.map(item).join('')}` : ''}
      </div>`;
    }

    function panelShop() {
      const save = getSave();
      const render = (list, currency) => list.map((g) => {
        const price = g.price;
        const can = currency === 'gold' ? save.gold >= price : save.gems >= price;
        return `<div class="list-item">
          <div class="li-icon" data-color="${g.color}">${icon(/^hp|^mp/.test(g.id) ? 'potion' : (g.id === 'chest' ? 'bag' : (g.id === 'pill' ? 'reborn' : (g.id === 'page' ? 'skill' : 'enhance'))))}</div>
          <div class="li-main"><div class="li-name">${esc(g.name)}</div><div class="li-desc">${esc(g.desc)}</div></div>
          <button class="btn small${can ? ' primary' : ''}" data-act="buy" data-arg="${currency}:${g.id}"${can ? '' : ' disabled'}>${currency === 'gold' ? `${L.fmt(price)} 金币` : `${price} 元宝`}</button>
        </div>`;
      }).join('');
      return `<div class="grid-2">
        <div><h3 class="sec-title">金币商品（持有 ${L.fmt(save.gold)}）</h3>${render(DATA.SHOP.gold, 'gold')}</div>
        <div><h3 class="sec-title">元宝商品（持有 ${L.fmt(save.gems)}）</h3>${render(DATA.SHOP.gem, 'gem')}
          <p class="muted">元宝来自元宝祈愿池（每日祈愿、在线礼、活跃度、击杀掉落、境界里程碑）以及每日任务、成就与攻城奖励，无法充值。</p></div>
      </div>`;
    }

    function panelSiege() {
      const save = getSave();
      const unlocked = L.mapUnlocked(save, 'citadel');
      const available = L.siegeAvailable(save);
      const active = Boolean(world.W.siege && !world.W.siege.done);
      const s = world.W.siege;
      const reward = L.siegeReward();
      return `<div class="grid-2">
        <div class="card">
          <h3 class="sec-title">流程</h3>
          <p class="muted">1. 连破 ${DATA.SIEGE.gates} 道城门（每道 ${DATA.SIEGE.gateGuards} 名守卫）<br>
            2. 斩杀守城将军<br>
            3. 站到王旗旁读条 ${DATA.SIEGE.flagTime} 秒夺旗<br>
            4. 击退 ${DATA.SIEGE.waves} 波反扑（每波 ${DATA.SIEGE.waveSize} 人）<br>
            阵亡 ${DATA.SIEGE.maxDeaths} 次即失败。每日可挑战 1 次。</p>
          <div class="row"><span>今日状态</span><b>${available ? '可挑战' : '已挑战'}</b></div>
          <div class="row"><span>历史胜利</span><b>${save.stats.siegeWins} 次</b></div>
          <div class="btn-row">
            ${active
    ? '<button class="btn danger" data-act="siege-leave">放弃攻城（回主城）</button>'
    : `<button class="btn primary" data-act="siege-start"${unlocked && available ? '' : ' disabled'}>${!unlocked ? esc(L.mapLockReason(save, 'citadel')) : (available ? '开始攻城' : '今日已挑战')}</button>`}
          </div>
        </div>
        <div class="card">
          <h3 class="sec-title">奖励</h3>
          <div class="row"><span>元宝</span><b>${reward.gems}</b></div>
          <div class="row"><span>金币</span><b>${L.fmt(reward.gold)}</b></div>
          <div class="row"><span>装备</span><b>传说 / 神话装备一件</b></div>
          <div class="row"><span>称号</span><b>王城霸主（攻击 +120 · 防御 +80 · 生命 +3000 · 暴击 +5%）</b></div>
          ${s ? `<h3 class="sec-title">本次进度</h3><div class="row"><span>阶段</span><b>${esc(s.phase)}</b></div><div class="row"><span>阵亡</span><b>${s.deaths} / ${DATA.SIEGE.maxDeaths}</b></div>` : ''}
        </div>
      </div>`;
    }

    function panelDaily() {
      const save = getSave();
      const rows = DATA.DAILY.map((t) => {
        const p = L.dailyProgress(save, t.id);
        const rewards = [`元宝 ${t.gems || 0}`, `金币 ${L.fmt(t.gold || 0)}`];
        if (t.give) for (const k of Object.keys(t.give)) rewards.push(`${DATA.MATERIALS[k].name} ×${t.give[k]}`);
        const btn = p.claimed
          ? '<span class="tag ok">已领取</span>'
          : (p.done ? `<button class="btn small primary" data-act="claim-daily" data-arg="${t.id}">领取</button>` : `<span class="tag">${Math.floor(p.value)}/${p.target}</span>`);
        return `<div class="list-item">
          <div class="li-icon">${icon(t.type === 'sign' ? 'daily' : 'target')}</div>
          <div class="li-main"><div class="li-name">${esc(t.name)}</div><div class="li-desc">${esc(t.desc)} · 奖励：${rewards.join('、')}</div></div>
          ${btn}
        </div>`;
      }).join('');
      return `${rows}<p class="muted">每日任务按本机自然日重置（${esc(save.daily.date)}）。</p>`;
    }

    function panelAch() {
      const save = getSave();
      const ach = DATA.ACHIEVEMENTS.map((a) => {
        const done = Boolean(save.achievements[a.id]);
        const cur = Math.min(a.value, save.stats[a.stat] || 0);
        return `<div class="list-item${done ? '' : ' locked'}">
          <div class="li-icon">${icon(done ? 'ach' : 'lock')}</div>
          <div class="li-main"><div class="li-name">${esc(a.name)} <span class="tag">${L.fmt(cur)} / ${L.fmt(a.value)}</span></div><div class="li-desc">${esc(a.desc)} · 奖励元宝 ${a.gems}</div></div>
          ${done ? '<span class="tag ok">已达成</span>' : ''}
        </div>`;
      }).join('');
      const titles = Object.keys(DATA.TITLES).map((id) => {
        const t = DATA.TITLES[id];
        const unlocked = L.titleUnlocked(save, id);
        const bonus = Object.keys(t.bonus).map((k) => statText(k, t.bonus[k])).join(' · ') || '无加成';
        const btn = save.title === id
          ? '<span class="tag ok">佩戴中</span>'
          : (unlocked ? `<button class="btn small" data-act="set-title" data-arg="${id}">佩戴</button>` : '<span class="tag warn">未解锁</span>');
        return `<div class="list-item${unlocked ? '' : ' locked'}">
          <div class="li-icon">${icon('medal')}</div>
          <div class="li-main"><div class="li-name">${esc(t.name)}</div><div class="li-desc">${esc(t.desc)} · ${esc(bonus)}</div></div>
          ${btn}
        </div>`;
      }).join('');
      return `<div class="grid-2"><div><h3 class="sec-title">成就（达成即自动发放元宝）</h3>${ach}</div><div><h3 class="sec-title">称号（同时生效一个）</h3>${titles}</div></div>`;
    }

    function panelSettings() {
      const save = getSave();
      const s = save.settings;
      const sw = (key, label) => `<div class="switch-row"><span>${label}</span><button type="button" class="switch${s[key] ? ' on' : ''}" data-act="toggle" data-arg="${key}" aria-label="${label}"></button></div>`;
      const recycleOpts = [[-1, '关闭'], [0, '普通'], [1, '优秀及以下'], [2, '精良及以下'], [3, '史诗及以下']]
        .map(([v, label]) => `<option value="${v}"${s.autoRecycle === v ? ' selected' : ''}>${label}</option>`).join('');
      const potionOpts = [[0, '关闭'], [30, '生命低于 30%'], [45, '生命低于 45%'], [60, '生命低于 60%'], [80, '生命低于 80%']]
        .map(([v, label]) => `<option value="${v}"${s.autoPotion === v ? ' selected' : ''}>${label}</option>`).join('');
      const viewOpts = [[1, '标准（近）'], [2, '广角（推荐）'], [3, '超广（看得最远）']]
        .map(([v, label]) => `<option value="${v}"${s.view === v ? ' selected' : ''}>${label}</option>`).join('');
      // 只有安卓外壳才注入 LegendNative（版本号 + 检查更新）；桌面端没有桥，这一段整体不渲染。
      const native = (typeof window !== 'undefined' && window.LegendNative) || null;
      const verBlock = native
        ? `<h3 class="sec-title">版本</h3>
          <p class="muted">当前版本 ${native.version()}。启动时会自动检查更新，也可以手动检查；更新只下载安装包，不会动存档。</p>
          <div class="btn-row"><button class="btn" data-act="check-update">检查更新</button></div>`
        : '';
      return `<div class="grid-2">
        <div class="card">
          <h3 class="sec-title">挂机</h3>
          ${sw('autoBattle', '自动战斗（寻怪 / 追击 / 普攻）')}
          ${sw('autoQuest', '任务自动化（自动领主线 / 每日奖励）')}
          ${sw('autoSkill', '自动施放技能')}
          ${sw('autoPick', '自动拾取掉落')}
          <div class="switch-row"><span>自动回收品质</span><select id="set-recycle">${recycleOpts}</select></div>
          <div class="switch-row"><span>自动喝药</span><select id="set-potion">${potionOpts}</select></div>
          ${sw('sound', '音效（兼容旧设置）')}
          ${sw('music', '原创音乐《烬火行军》')}
          <div class="switch-row"><span>音乐音量</span><input id="set-music-volume" type="range" min="0" max="100" value="${s.musicVolume}"></div>
          ${sw('sfx', '独立音效')}
          <div class="switch-row"><span>音效音量</span><input id="set-sfx-volume" type="range" min="0" max="100" value="${s.sfxVolume}"></div>
          ${sw('skillFx', '技能特效')}
          <p class="muted">音乐 120 BPM · D Dorian · 32 小节；探索、战斗与 Boss 只切换层级。手势启用，页面隐藏暂停，减少动效不会静音。</p>
        </div>
        <div class="card">
          <h3 class="sec-title">画面</h3>
          <div class="switch-row"><span>视野范围</span><select id="set-view">${viewOpts}</select></div>
          ${sw('reducedMotion', '减少界面动效')}
          <p class="muted">拉远后同一屏能看到更多怪物与掉落。减少动效会关闭界面循环动画与位移动效；系统“减少动态效果”设置也会生效。</p>
          <h3 class="sec-title">区服角色与存档</h3>
          <div class="btn-row"><button class="btn" data-open="servers">区服与角色</button><button class="btn" data-open="story">天穹主线</button></div>
          <p class="muted">存档只保存在本机浏览器存储中。导出的文本可复制备份；导入会覆盖当前进度。</p>
          <div class="btn-row">
            <button class="btn" data-act="export">导出存档</button>
            <button class="btn" data-act="import">导入存档</button>
            <button class="btn danger" data-act="reset">${state.resetArmed ? '再点一次确认清空' : '清空存档'}</button>
          </div>
          <textarea id="save-text" placeholder="导出后在此显示存档文本；导入时把备份文本粘贴到这里再点「确认导入」" spellcheck="false"></textarea>
          <div class="btn-row"><button class="btn small" data-act="copy-save">复制文本</button><button class="btn small primary" data-act="confirm-import">确认导入</button></div>
          ${verBlock}
        </div>
      </div>`;
    }

    /* ───────────── 行为 ───────────── */

    function afterChange(rebuild) {
      world.refreshStats();
      applyMotion();
      refreshTop();
      if (rebuild) renderSkillBar();
      if (state.panel) render();
      if (typeof hooks.changed === 'function') hooks.changed();
    }

    function openChest() {
      const save = getSave();
      const item = L.makeItem(Math.min(200, save.level + 2), { quality: Math.random() < 0.35 ? 5 : 4, cls: save.cls });
      const res = L.addItem(save, item);
      if (!res.ok) { toast(res.reason || '背包已满', 'bad'); return; }
      toast(`开启宝匣获得：${item.name}`, 'warn');
      log(`【宝匣】获得 ${DATA.QUALITIES[item.quality].name}装备：${item.name}`, 'drop');
    }

    function explainDisabled(el) {
      if (!el || el.getAttribute('aria-disabled') !== 'true') return false;
      toast(el.dataset.reason || el.textContent.trim() || '当前不可用', 'warn');
      return true;
    }

    function handle(act, arg) {
      const save = getSave();
      if (!save) return;
      if (live && live.handle(act, arg)) return;
      switch (act) {
        case 'close': close(); return;
        case 'open-daily': open('daily'); return;
        case 'open-reborn': open('reborn'); return;
        case 'open-shop': open('shop'); return;
        case 'open-month': open('month'); return;
        case 'open-worldboss': open('worldboss'); return;
        case 'open-story': open('story'); return;
        case 'open-chat': open('chat'); return;
        case 'open-enhance': open('enhance'); return;
        case 'track-target':
          if (world.routeTarget && world.routeTarget()) toast('已锁定目标，正在接近');
          else toast('当前没有可追踪目标', 'warn');
          return;
        case 'track-player': {
          const res = world.duelNearest ? world.duelNearest() : { ok: false, reason: '附近没有可挑战的侠客' };
          toast(res.ok ? `已锁定 ${res.rival.st.name}，点击技能或开启挂机即可攻击` : (res.reason || '附近没有可挑战的侠客'), res.ok ? '' : 'warn');
          return;
        }
        case 'track-siege':
          if (world.routeSiege && world.routeSiege()) toast('正在前往当前攻城目标');
          return;
        case 'track-farm': {
          const mapId = bestFarmMap();
          if (world.W.mapId !== mapId || world.W.map.safe) world.loadMap(mapId);
          if (world.routeNearest) world.routeNearest();
          closeAll();
          refreshTop();
          toast(`目标：${DATA.MAP_BY_ID[mapId].name}，自动战斗将继续推进`);
          return;
        }
        case 'unequip': {
          const res = L.unequipSlot(save, arg);
          if (!res.ok) toast(res.reason, 'bad');
          afterChange(); return;
        }
        case 'bag-sel': state.bagSel = arg; render(); return;
        case 'equip': {
          const res = L.equipItem(save, arg);
          if (!res.ok) toast(res.reason, 'bad');
          else { state.bagSel = null; emit('sfx', 'equip'); }
          afterChange(); return;
        }
        case 'lock': {
          const it = save.bag.find((x) => x.id === arg);
          if (it) it.locked = !it.locked;
          afterChange(); return;
        }
        case 'recycle-one': {
          const idx = save.bag.findIndex((x) => x.id === arg);
          if (idx < 0) return;
          const it = save.bag[idx];
          if (it.locked) { toast('已锁定的装备不能回收', 'bad'); return; }
          save.bag.splice(idx, 1);
          const gain = L.recycleValue(it);
          save.gold += gain;
          save.stats.goldEarned = (save.stats.goldEarned || 0) + gain;
          state.bagSel = null;
          toast(`回收获得 ${gain} 金币`);
          afterChange(); return;
        }
        case 'recycle-q': {
          const q = Number(arg);
          const res = L.recycleByQuality(save, q);
          state.bagSel = null;
          toast(res.count ? `回收 ${res.count} 件，获得 ${L.fmt(res.gold)} 金币` : '没有符合条件的装备');
          afterChange(); return;
        }
        case 'sort-bag': {
          save.bag.sort((a, b) => (b.quality - a.quality) || (L.itemScore(b) - L.itemScore(a)));
          afterChange(); return;
        }
        case 'equip-best': {
          const n = L.equipBest(save);
          toast(n ? `已换上 ${n} 件更强的装备` : '当前已是最佳装备');
          if (n) emit('sfx', 'equip');
          afterChange(); return;
        }
        case 'skill-up': {
          const res = L.upgradeSkill(save, arg);
          if (!res.ok) toast(res.reason, 'bad');
          else emit('sfx', 'equip');
          afterChange(true); return;
        }
        case 'enh-sel': {
          const [where, id] = String(arg).split(':');
          state.enhSel = { where, id };
          render(); return;
        }
        case 'enh-from-bag': state.enhSel = { where: 'bag', id: arg }; open('enhance'); return;
        case 'enhance': {
          const entry = allItems().find((e) => state.enhSel && e.where === state.enhSel.where && e.id === state.enhSel.id);
          if (!entry) return;
          const res = L.tryEnhance(save, entry.item);
          if (!res.ok) { toast(res.reason, 'bad'); return; }
          if (res.success) { toast(`强化成功：${entry.item.name} +${entry.item.enhance}`, 'warn'); emit('sfx', 'level'); }
          else toast('强化失败，材料已消耗（等级未掉）', 'bad');
          afterChange(); return;
        }
        case 'bless': {
          const entry = allItems().find((e) => state.enhSel && e.where === state.enhSel.where && e.id === state.enhSel.id);
          if (!entry) return;
          const res = L.tryBless(save, entry.item);
          if (!res.ok) toast(res.reason, 'bad');
          else toast(`祝福值 ${res.bless}/10${res.bless >= 10 ? '（已圆满）' : ''}`, 'warn');
          afterChange(); return;
        }
        case 'reborn': {
          const res = L.doReborn(save);
          if (!res.ok) { toast(res.reason, 'bad'); return; }
          banner(`转生成功：第 ${res.reborn} 转`);
          const gain = res.reborn > 5 ? 35 : 15;
          const rank = L.classRank(save.cls, res.reborn);
          log(`【转生】你完成了第 ${res.reborn} 转（${rank.tier} 阶 ${rank.title}），基础属性永久 +${gain}%。`, 'level');
          if (LG.liveops && LG.liveops.completeRebornStory) {
            const chapter = LG.liveops.completeRebornStory(save, res.reborn);
            if (chapter.ok) log(`【轮回主线】${chapter.step.title} 完成：元宝 +${chapter.reward.gems}、金币 +${L.fmt(chapter.reward.gold)}、强化石 +${chapter.reward.stone}。`, 'level');
          }
          emit('sfx', 'level');
          world.loadMap(save.mapId);
          afterChange(true); return;
        }
        case 'goto-map': {
          if (world.W.siege && !world.W.siege.done) { toast('攻城进行中，无法离开', 'bad'); return; }
          if (!L.mapUnlocked(save, arg)) { toast(L.mapLockReason(save, arg), 'bad'); return; }
          world.loadMap(arg);
          closeAll();
          refreshTop();
          log(`你来到了 ${DATA.MAP_BY_ID[arg].name}。`, 'system');
          return;
        }
        case 'buy': {
          const [currency, id] = String(arg).split(':');
          const list = currency === 'gold' ? DATA.SHOP.gold : DATA.SHOP.gem;
          const good = list.find((g) => g.id === id);
          if (!good) return;
          if (currency === 'gold') {
            if (save.gold < good.price) { toast('金币不足', 'bad'); return; }
            save.gold -= good.price;
          } else {
            if (save.gems < good.price) { toast('元宝不足', 'bad'); return; }
            save.gems -= good.price;
          }
          for (const key of Object.keys(good.give)) {
            const n = good.give[key];
            if (POTION_MAP[key]) save.potions[POTION_MAP[key]] = (save.potions[POTION_MAP[key]] || 0) + n;
            else if (DATA.MATERIAL_IDS.includes(key)) save.mats[key] = (save.mats[key] || 0) + n;
            else if (key === 'chest') openChest();
          }
          toast(`购买成功：${good.name}`);
          emit('sfx', 'pick');
          afterChange(); return;
        }
        case 'siege-start': {
          const res = world.startSiege();
          if (!res.ok) { toast(res.reason, 'bad'); return; }
          close();
          refreshTop();
          return;
        }
        case 'siege-leave': world.leaveSiege('town'); close(); refreshTop(); return;
        case 'claim-daily': {
          const res = L.claimDaily(save, arg);
          if (!res.ok) toast(res.reason, 'bad');
          else { toast(`领取成功：元宝 +${res.task.gems || 0}`); emit('sfx', 'level'); }
          afterChange(); return;
        }
        case 'set-title': {
          if (!L.titleUnlocked(save, arg)) return;
          save.title = arg;
          toast(`已佩戴称号：${DATA.TITLES[arg].name}`);
          afterChange(); return;
        }
        case 'toggle': {
          save.settings[arg] = !save.settings[arg];
          if (arg === 'sound') { save.settings.sfx = save.settings.sound; emit('soundToggle', save.settings.sound); }
          if (arg === 'sfx') save.settings.sound = save.settings.sfx;
          if (arg === 'music' || arg === 'sfx') emit('audioSync');
          afterChange(); return;
        }
        case 'export': {
          const area = document.getElementById('save-text');
          if (area) area.value = L.exportSave(save);
          toast('存档已导出到下方文本框');
          return;
        }
        case 'import': {
          const area = document.getElementById('save-text');
          if (area) area.value = '';
          toast('请把备份文本粘贴到文本框，再点「确认导入」');
          return;
        }
        case 'copy-save': {
          const area = document.getElementById('save-text');
          if (!area || !area.value) { toast('请先导出存档', 'bad'); return; }
          area.select();
          const done = () => toast('已复制到剪贴板');
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(area.value).then(done, () => { document.execCommand('copy'); done(); });
          } else { document.execCommand('copy'); done(); }
          return;
        }
        case 'confirm-import': {
          const area = document.getElementById('save-text');
          const next = L.importSave(area ? area.value : '');
          if (!next) { toast('存档文本无效', 'bad'); return; }
          emit('replaceSave', next);
          toast('导入成功');
          return;
        }
        case 'reset': {
          if (!state.resetArmed) { state.resetArmed = true; render(); return; }
          emit('resetSave');
          return;
        }
        case 'offline-ok': $('#offline-mask').classList.add('is-hidden'); return;
        case 'check-update': {
          const bridge = typeof window !== 'undefined' ? window.LegendNative : null;
          if (!bridge || typeof bridge.checkUpdate !== 'function') { toast('当前环境不支持自动更新', 'warn'); return; }
          toast('正在检查更新…');
          bridge.checkUpdate();
          return;
        }
        default:
      }
    }

    function emit(name, a) {
      if (typeof hooks[name] === 'function') hooks[name](a);
    }

    /* ───────────── 事件绑定 ───────────── */

    function bind() {
      const mask = $('#panel-mask');
      mask.addEventListener('click', (e) => {
        if (e.target === mask) { close(); return; }
        const opener = e.target.closest('[data-open]');
        if (opener) { open(opener.dataset.open); return; }
        const el = e.target.closest('[data-act]');
        if (el && !el.disabled && !explainDisabled(el)) handle(el.dataset.act, el.dataset.arg);
      });
      mask.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab' || !state.panel) return;
        const panel = $('#panel');
        const list = panel.querySelectorAll ? Array.from(panel.querySelectorAll('button:not([disabled]), [href], input, select, textarea, [tabindex="0"]')).filter((el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true') : [];
        if (!list.length) { e.preventDefault(); return; }
        const first = list[0];
        const last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      });
      const body = $('#panel-body');
      body.addEventListener('change', (e) => {
        const save = getSave();
        if (!save) return;
        if (e.target.id === 'title-select') {
          if (L.titleUnlocked(save, e.target.value)) { save.title = e.target.value; afterChange(); }
        } else if (e.target.id === 'set-recycle') {
          save.settings.autoRecycle = Number(e.target.value);
          afterChange();
        } else if (e.target.id === 'set-potion') {
          save.settings.autoPotion = Number(e.target.value);
          afterChange();
        } else if (e.target.id === 'set-view') {
          save.settings.view = Number(e.target.value);
          emit('viewChange', save.settings.view);
          afterChange();
        } else if (e.target.id === 'set-music-volume' || e.target.id === 'set-sfx-volume') {
          save.settings[e.target.id === 'set-music-volume' ? 'musicVolume' : 'sfxVolume'] = Number(e.target.value);
          emit('audioSync');
          afterChange();
        }
      });
      const menu = $('#menu');
      menu.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-open]');
        if (btn) open(btn.dataset.open);
      });
      const tabs = $('#mobile-tabs');
      if (tabs) tabs.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-open]');
        if (btn) open(btn.dataset.open);
      });
      const tracker = $('#tracker');
      if (tracker) tracker.addEventListener('click', (e) => {
        const el = e.target.closest('[data-act]');
        if (el) handle(el.dataset.act, el.dataset.arg);
      });
      const logBox = $('#log');
      if (logBox) {
        logBox.addEventListener('click', () => handle('open-chat'));
        logBox.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handle('open-chat'); }
        });
      }
      const skills = $('#skills');
      skills.addEventListener('click', (e) => {
        const el = e.target.closest('[data-skill]');
        if (!el || explainDisabled(el)) return;
        if (!world.manualCast(el.dataset.skill)) toast(el.dataset.reason || '技能未就绪或没有目标', 'warn');
      });
      const pots = document.querySelector('.potions');
      pots.addEventListener('click', (e) => {
        const el = e.target.closest('[data-pot]');
        if (el) {
          if (!world.usePotion(el.dataset.pot)) toast('药水不足或状态已满', 'warn');
          return;
        }
        if (e.target.closest('#btn-duel')) handle('track-player');
        if (e.target.closest('#btn-auto')) handle('toggle', 'autoBattle');
      });
      $('#offline-mask').addEventListener('click', (e) => {
        const el = e.target.closest('[data-act="offline-ok"]');
        if (el) handle('offline-ok');
      });
      // 非原生按钮保留完整键盘路径；aria-disabled 不夺焦，只解释原因。
      document.addEventListener('keydown', (e) => {
        if ((e.key !== 'Enter' && e.key !== ' ') || !e.target || !e.target.closest) return;
        const el = e.target.closest('[role="button"][data-act], [role="button"][data-skill], button[aria-disabled="true"][data-act]');
        if (!el) return;
        e.preventDefault();
        if (explainDisabled(el)) return;
        el.click();
      });
      document.addEventListener('pointerdown', (e) => {
        if (!e.target || !e.target.closest) return;
        const el = e.target.closest('[data-reason]');
        if (!el) return;
        clearTimeout(reasonTimer);
        reasonTimer = setTimeout(() => toast(el.dataset.reason || '当前不可用', 'warn'), 500);
      });
      for (const name of ['pointerup', 'pointercancel', 'pointerleave']) {
        document.addEventListener(name, () => clearTimeout(reasonTimer));
      }
    }

    if (LG.createLivePanels) {
      live = LG.createLivePanels({
        getSave, world, hooks, state, store: opts.store, getNow: opts.getNow,
        baseTitles: PANEL_TITLES, esc, icon, itemTitle, itemLines,
        open, close, closeAll, render, afterChange, toast, log, say
      });
    }

    return {
      bind, open, close, closeAll, render, refreshTop, renderSkillBar, tickHud, drawMinimap,
      log, say, banner, toast, handle, trackModel,
      isOpen: () => Boolean(state.panel),
      stack: () => state.stack.slice()
    };
  }

  LG.createUI = createUI;
}(typeof self !== 'undefined' ? self : this));
