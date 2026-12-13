'use strict';

/** 月度系统面板：所有按钮调用 liveops 事务或 world 实体行为，无展示型假按钮。 */
(function (root) {
  const LG = root.LG = root.LG || {};
  const DATA = LG.DATA; const LIVE = LG.LIVE; const L = LG.logic; const LO = LG.liveops;
  const TITLES = Object.freeze({
    seven: '新手七日狂欢', month: '月度活动', artifacts: '神器与故事', mounts: '坐骑灵兽',
    gold: '聚宝盆', gems: '元宝祈愿', sidequest: '支线任务', eggs: '彩蛋图鉴',
    chat: '世界聊天', fashion: '时装衣橱', worldboss: '世界 Boss', rank: '侠客排行', ai: '本地模拟侠客', housing: '天穹住宅',
    story: '天穹主线', gun: '西南暗巷枪商', stone: '东北石剑庭', servers: '区服与角色', equipDetail: '装备详情'
  });
  function createLivePanels(ctx) {
    const state = {
      shopTab: 'shop', selectedProduct: 'recharge6', activityId: '', rankKind: 'power',
      lastAI: '', lastDraw: null, lastActivityDraw: null, equipSlot: null, homeId: 'apartment'
    };
    const now = () => ctx.getNow ? ctx.getNow() : Date.now();
    const save = () => ctx.getSave();
    const esc = ctx.esc; const icon = ctx.icon;
    const art = (name, color, opts) => {
      const icons = LG.icons;
      return icons && icons.gear ? icons.gear(name, color, opts) : icon(name);
    };
    function assets() {
      const s = save();
      return `<div class="asset-strip" aria-label="四货币摘要"><span>金币 <b>${L.fmt(s.gold)}</b></span><span>元宝 <b>${L.fmt(s.gems)}</b></span><span>钻石 <b>${L.fmt(s.diamonds)}</b></span><span>代金券 <b>${(s.voucherCents / 100).toFixed(2)} 元</b></span></div>`;
    }
    function result(res, success) {
      if (!res) return;
      if (!res.ok) ctx.toast(res.reason || '操作未完成', 'bad');
      else {
        if (success) ctx.toast(typeof success === 'function' ? success(res) : success, 'warn');
        for (const egg of res.eggs || []) ctx.toast(`彩蛋解锁「${egg.name}」：${egg.text}`, 'warn');
        for (const ev of res.sideEvents || []) ctx.toast(`支线「${ev.name}」完成：${ev.text}`, 'warn');
      }
      if (res.ok) ctx.afterChange();
    }
    function panelMore() {
      const groups = [
        ['成长', ['story', 'sidequest', 'enhance', 'map', 'artifacts', 'mounts', 'fashion']],
        ['福利', ['daily', 'gold', 'gems', 'seven', 'month', 'shop', 'eggs']],
        ['世界', ['chat', 'worldboss', 'rank', 'ai', 'siege', 'ach']],
        ['系统', ['settings', 'servers']]
      ];
      return `<div class="more-groups">${groups.map(([name, ids]) => `<section><h3 class="sec-title">${name}</h3><div class="more-grid">${ids.map((id) => {
        const titles = Object.assign({}, ctx.baseTitles, TITLES);
        const label = id === 'story' ? '主线任务' : titles[id];
        return `<button class="btn more-entry" data-open="${id}">${icon(id)}<span>${label}</span></button>`;
      }).join('')}</div></section>`).join('')}</div>`;
    }
    function productCard(p) {
      const selected = state.selectedProduct === p.id;
      return `<button class="list-item product-card${selected ? ' selected' : ''}" data-act="live-product" data-arg="${p.id}" aria-pressed="${selected}">
        <span class="li-icon">${icon(p.membership ? 'daily' : p.actions ? 'month' : 'diamond')}</span>
        <span class="li-main"><span class="li-name">${esc(p.name)}</span><span class="li-desc">到账钻 ${p.diamonds || 0}${p.actions ? ` · 活动次数 ${p.actions} · 材料 ${p.materials}` : ''}${p.membership ? ' · 每日 15 钻、10 元宝、强化石 2、残页 1' : ''}</span></span>
        <b>${(p.originalCents / 100).toFixed(0)} 元</b></button>`;
    }
    function panelShop() {
      const s = save(); const tab = state.shopTab;
      const tabs = [['shop', '商城'], ['charge', '模拟充值'], ['pack', '礼包'], ['member', '会员']];
      let content = '';
      if (tab === 'shop') {
        const goods = (list, currency) => list.map((g) => `<div class="list-item"><div class="li-icon" data-color="${g.color}">${icon(/^hp|^mp/.test(g.id) ? 'potion' : g.id === 'chest' ? 'bag' : g.id === 'pill' ? 'reborn' : g.id === 'page' ? 'skill' : 'enhance')}</div><div class="li-main"><div class="li-name">${esc(g.name)}</div><div class="li-desc">${esc(g.desc)}</div></div><button class="btn small" data-act="buy" data-arg="${currency}:${g.id}">${L.fmt(g.price)} ${currency === 'gold' ? '金币' : '元宝'}</button></div>`).join('');
        content = `<div class="grid-2"><div><h3 class="sec-title">金币商品</h3>${goods(DATA.SHOP.gold, 'gold')}</div><div><h3 class="sec-title">元宝商品</h3>${goods(DATA.SHOP.gem, 'gem')}</div></div>`;
      } else {
        let products = LIVE.RECHARGES;
        if (tab === 'pack') products = LIVE.PACKS;
        if (tab === 'member') products = LIVE.PRODUCTS.filter((p) => p.membership);
        if (!products.some((p) => p.id === state.selectedProduct)) state.selectedProduct = products[0].id;
        const product = LO.productById(state.selectedProduct);
        const voucher = Math.min(s.voucherCents, product.originalCents);
        content = `<div class="grid-2"><div>${products.map(productCard).join('')}</div><div class="card order-summary">
          <h3 class="sec-title">订单摘要</h3><div class="row"><span>商品</span><b>${esc(product.name)}</b></div>
          <div class="row"><span>商品原价</span><b>${(product.originalCents / 100).toFixed(2)} 元</b></div>
          <div class="row"><span>代金券抵扣</span><b>${(voucher / 100).toFixed(2)} 元</b></div>
          <div class="row"><span>本地模拟金额</span><b>${((product.originalCents - voucher) / 100).toFixed(2)} 元</b></div>
          <p class="muted">代金券全额抵到 0 元仍按商品原价激活首充。商品卡只选择，确认按钮唯一发货。</p>
          <div class="panel-actions"><button class="btn primary" data-act="live-pay-confirm">确认本地模拟订单</button></div>
          ${tab === 'member' ? `<div class="row"><span>有效期至</span><b>${s.membership.expiresAt ? new Date(s.membership.expiresAt).toLocaleDateString() : '未开通'}</b></div><button class="btn" data-act="live-member-claim">领取今日会员礼</button>` : ''}
        </div></div>`;
      }
      const pending = s.orders.filter((o) => o.status === 'pending').slice(-3);
      return `${assets()}<div class="panel-tabs">${tabs.map(([id, name]) => `<button class="btn${tab === id ? ' primary' : ''}" data-act="live-shop-tab" data-arg="${id}">${name}</button>`).join('')}</div>
        <p class="payment-notice"><b>本地模拟支付，无真实扣款</b> · 无商户、无提现、无现金收益，订单仅写入本机存档。</p>${content}
        ${pending.length ? `<h3 class="sec-title">可恢复的待确认订单</h3>${pending.map((o) => `<div class="list-item"><div class="li-main"><div class="li-name">${esc(o.orderId)}</div><div class="li-desc">${esc(o.productId)} · 重启后确认不会重复发货</div></div><button class="btn small primary" data-act="live-pay-resume" data-arg="${esc(o.orderId)}">确认</button><button class="btn small" data-act="live-pay-cancel" data-arg="${esc(o.orderId)}">取消</button></div>`).join('')}` : ''}`;
    }
    function panelGold() {
      const s = save(); const gv = LO.vaultOf(s, { now: now() }); const amount = LO.vaultGoldAmount(s);
      return `${assets()}<div class="relic-stage"><div><p class="eyebrow">GOLD VAULT</p><h3>聚宝盆 · 金币获取</h3><p>金币来自击杀、任务、装备回收与挂机。聚宝盆补充每日固定来源，随等级与转生提高；在线每 10 分钟还可领一次挂机礼。</p></div>${icon('daily')}</div>
        <div class="grid-3">
          <div class="card"><h3 class="sec-title">每日免费金币</h3><div class="row"><span>单次可得</span><b>${L.fmt(amount)}</b></div><div class="row"><span>今日剩余</span><b>${3 - gv.claimed} / 3</b></div><button class="btn primary" data-act="live-gold-claim"${gv.claimed >= 3 ? ' disabled' : ''}>领取免费金币</button></div>
          <div class="card"><h3 class="sec-title">在线挂机礼</h3><div class="row"><span>今日已领</span><b>${gv.onlineClaimed} / 6</b></div><div class="row"><span>结算依据</span><b>当前地图收益</b></div><button class="btn" data-act="live-gold-online"${gv.onlineClaimed >= 6 ? ' disabled' : ''}>领取在线金币</button></div>
          <div class="card"><h3 class="sec-title">钻石兑换</h3><div class="row"><span>汇率</span><b>10 钻 = 5000 金币</b></div><div class="row"><span>今日已兑</span><b>${gv.exchanged} / 50</b></div><div class="btn-row"><button class="btn small primary" data-act="live-gold-exchange" data-arg="1">×1</button><button class="btn small" data-act="live-gold-exchange" data-arg="10">×10</button><button class="btn small" data-act="live-gold-exchange" data-arg="50">×50</button></div></div>
        </div><p class="muted">免费次数与在线礼跨自然日重置；钻石兑换每日上限 50 次。所有金币直接入账并计入累计收入统计。元宝来源请见「元宝祈愿」面板。</p>`;
    }
    function panelGems() {
      const s = save(); const st = LO.shrineStatus(s, { now: now() });
      const tierRows = st.tiers.map((t) => `<div class="list-item${t.claimed ? '' : t.done ? ' ready' : ' locked'}">
        <div class="li-icon">${icon(t.claimed ? 'daily' : 'artifact')}</div>
        <div class="li-main"><div class="li-name">${esc(t.name)} · 元宝 ${t.gems}</div><div class="li-desc">今日活跃度 ${L.fmt(t.points)}${t.done ? ' · 已达成' : ` · 还差 ${L.fmt(t.points - st.active)}`}</div></div>
        ${t.claimed ? '<span class="tag ok">已领取</span>' : `<button class="btn small${t.done ? ' primary' : ''}" data-act="live-gems-active" data-arg="${t.id}"${t.done ? '' : ' disabled'}>领取</button>`}</div>`).join('');
      const msRows = st.milestones.map((m) => `<div class="list-item${m.claimed ? '' : m.done ? ' ready' : ' locked'}">
        <div class="li-icon">${icon(m.claimed ? 'daily' : 'medal')}</div>
        <div class="li-main"><div class="li-name">${esc(m.name)} · 元宝 ${L.fmt(m.gems)}</div><div class="li-desc">${esc(m.desc)} · ${L.fmt(m.progress)} / ${L.fmt(m.value)}</div></div>
        ${m.claimed ? '<span class="tag ok">已领取</span>' : `<button class="btn small${m.done ? ' primary' : ''}" data-act="live-gems-milestone" data-arg="${m.id}"${m.done ? '' : ' disabled'}>领取</button>`}</div>`).join('');
      return `${assets()}<div class="relic-stage"><div><p class="eyebrow">GEM SHRINE</p><h3>元宝祈愿池 · 六条获取途径</h3><p>元宝是硬通货，全部来自真实玩法：每日免费祈愿、在线礼、活跃度宝箱、击杀掉落、境界里程碑与钻石结算。无现金购买，进度全部写进本机存档。</p></div>${icon('diamond')}</div>
        <div class="grid-3">
          <div class="card"><h3 class="sec-title">每日免费祈愿</h3><div class="row"><span>单次可得</span><b>${L.fmt(st.freeAmount)} 元宝</b></div><div class="row"><span>今日剩余</span><b>${st.freeRemaining} / 3</b></div><button class="btn primary" data-act="live-gems-free"${st.freeRemaining ? '' : ' disabled'}>免费祈愿</button></div>
          <div class="card"><h3 class="sec-title">在线祈愿礼</h3><div class="row"><span>今日已领</span><b>${st.onlineClaimed} / 6</b></div><div class="row"><span>结算依据</span><b>当前地图收益 + 转生</b></div><button class="btn" data-act="live-gems-online"${st.onlineRemaining ? '' : ' disabled'}>领取在线元宝</button></div>
          <div class="card"><h3 class="sec-title">钻石结算</h3><div class="row"><span>汇率</span><b>100 钻 = 200 元宝</b></div><div class="row"><span>今日已兑</span><b>${st.exchanged} / 10</b></div><div class="btn-row"><button class="btn small primary" data-act="live-gems-exchange" data-arg="1"${st.exchangeRemaining ? '' : ' disabled'}>×1</button><button class="btn small" data-act="live-gems-exchange" data-arg="5"${st.exchangeRemaining >= 5 ? '' : ' disabled'}>×5</button><button class="btn small" data-act="live-gems-exchange" data-arg="10"${st.exchangeRemaining >= 10 ? '' : ' disabled'}>×10</button></div></div>
        </div>
        <h3 class="sec-title">活跃度宝箱 · 今日 ${L.fmt(st.active)} 点</h3>
        <p class="muted">击杀普通怪 +1、精英 +2、首领 +5、盲盒 +3、月度活动 +2、主线 +5、彩蛋 +5。击杀同时直接掉落元宝（普通 2 / 精英 8 / 首领 30）。</p>
        ${tierRows}
        <h3 class="sec-title">境界里程碑 · 永久一次</h3>${msRows}
        <p class="muted">每日项跨自然日重置；活跃度宝箱重置后需重新达成。里程碑永久保留领取记录，读档不会重复发放。</p>`;
    }
    function panelSideQuest() {
      const s = save(); const list = LO.sideQuestStatus(s, { now: now() });
      const done = list.filter((q) => q.complete).length;
      const cards = list.map((q) => `<details class="story-card"${q.current ? ' open' : ''}><summary>${esc(q.name)} · ${esc(q.chapter)} ${q.complete ? '<span class="tag ok">已完成</span>' : ''}</summary>
        <p>${esc(q.intro)}</p>${q.stages.map((st) => `<div class="row"><span>${esc(st.desc)}</span><b>${st.done ? '已完成' : `${Math.floor(st.value)}/${st.target}`}</b></div>`).join('')}
        ${q.current ? `<p class="muted">完成奖励：${esc(Object.entries(q.current.reward).map(([k, v]) => `${k === 'gems' ? '元宝' : k === 'diamonds' ? '钻石' : k === 'gold' ? '金币' : k === 'stone' ? '强化石' : k === 'voucherCents' ? '代金券' : k}${v}`).join(' · '))}</p>` : `<blockquote>${esc(q.outro)}</blockquote>`}</details>`).join('');
      return `${assets()}<div class="relic-stage"><div><p class="eyebrow">SIDE STORIES</p><h3>支线任务 · ${done}/${list.length} 完成</h3><p>四条支线同时推进，只认真实行为：击杀、升级、活动、抽奖、强化、聊天与购买。阶段奖励自动入账，故事文本在完成后解锁。</p></div>${icon('skill')}</div>${cards}`;
    }
    function panelEggs() {
      const list = LO.eggStatus(save(), { now: now() }); const unlocked = list.filter((e) => e.unlocked).length;
      const rows = list.map((e) => `<div class="list-item${e.unlocked ? '' : ' locked'}"><div class="li-icon">${icon(e.unlocked ? 'artifact' : 'skill')}</div><div class="li-main"><div class="li-name">${e.unlocked ? esc(e.name) : '未知的彩蛋'}</div><div class="li-desc">${e.unlocked ? esc(e.text) : esc(e.hint)}</div></div>${e.unlocked ? '<span class="tag ok">已解锁</span>' : '<span class="tag">待探索</span>'}</div>`).join('');
      return `${assets()}<div class="relic-stage"><div><p class="eyebrow">EASTER EGGS</p><h3>彩蛋图鉴 · ${unlocked}/${list.length}</h3><p>未解锁时只显示线索；触发后永久记录完整故事与已到账奖励。彩蛋藏在购买、抽奖、聊天、深夜登录、时装与转生里。</p></div>${icon('artifact')}</div>${rows}`;
    }
    function panelSeven() {
      const s = save(); const n = s.newcomer; const day = n.loginDays.length;
      const history = (n.history || []).slice(-8).reverse();
      const last = history[0];
      const ten = state.lastDraw && state.lastDraw.length > 1
        ? `<div class="draw-grid">${state.lastDraw.map((label, i) => `<span>${i + 1} · ${esc(label)}</span>`).join('')}</div>` : '';
      const drawResult = `<section class="draw-result-card">
        <div class="row"><span>上次盲盒</span><b>${last ? esc(last.label) : '尚无抽取记录'}</b></div>
        <p class="muted">奖励已自动入账：金币 / 元宝 / 灵食直接到账；星轨灵驹会解锁对应坐骑。${history.length ? `最近记录：${history.map((h) => esc(h.label)).join('、')}` : ''}</p>${ten}
      </section>`;
      const rewards = Array.from({ length: 7 }, (_, i) => `<div class="list-item${i < day ? '' : ' locked'}"><div class="li-icon">${icon('daily')}</div><div class="li-main"><div class="li-name">累计第 ${i + 1} 登录日</div><div class="li-desc">登录礼已自动入账${i === 6 ? ' · 600 代金券与自动巡航' : ` · 金币 ${2000 * (i + 1)} · 元宝 ${10 * (i + 1)}`}</div></div>${i < day ? '<span class="tag ok">已解锁</span>' : '<span class="tag">未解锁</span>'}</div>`).join('');
      return `${assets()}<div class="relic-stage"><div><p class="eyebrow">SEVEN NATURAL DAYS</p><h3>累计 ${day} / 7 个自然登录日</h3><p>无需连续，不设永久错过。每日首次登录免费盲盒；每 20 击杀与解锁新地图积累足迹。</p></div><div class="wheel-stage"><b>${n.draws}</b><span>累计盲盒</span><small>${Math.max(0, 24 - n.draws)} 抽内必得星轨灵驹</small></div></div>
        ${drawResult}
        <div class="grid-3"><div class="card"><div class="row"><span>抽奖券</span><b>${n.tickets}</b></div><div class="row"><span>足迹</span><b>${n.footprints}</b></div><div class="btn-row"><button class="btn primary" data-act="live-seven-draw" data-arg="1">抽 1 次</button><button class="btn" data-act="live-seven-draw" data-arg="10">十连抽</button></div><div class="btn-row"><button class="btn small" data-act="live-buy-tickets" data-arg="1">10 钻 ×1 张</button><button class="btn small" data-act="live-buy-tickets" data-arg="10">100 钻 ×10 张</button><button class="btn small" data-act="live-buy-tickets" data-arg="50">500 钻 ×50 张</button></div></div>
        <div class="card"><div class="row"><span>今日击杀</span><b>${n.killCounter}</b></div><div class="row"><span>今日地图足迹</span><b>${n.mapToday}/5</b></div><button class="btn" data-act="live-seven-task" data-arg="footprints">领取足迹任务礼</button></div>
        <div class="card"><div class="row"><span>今日 Boss 积分</span><b>${n.bossScore}/9</b></div><div class="row"><span>3/6/9 分额外票</span><b>自动防重入账</b></div><button class="btn" data-act="live-seven-task" data-arg="boss">领取首领任务礼</button></div></div>
        <p class="muted">免费券优先，其次每 10 足迹抽 1 次。十连逐抽结算，上方一次显示全部结果。</p>${rewards}`;
    }
    const FASHION_LABELS = { hp: '生命', mp: '魔法', atk: '攻击', def: '防御', crit: '暴击', critDmg: '暴伤', dmgRed: '减伤', mspd: '移速', hit: '命中', dodge: '闪避', aspd: '攻速', lifesteal: '吸血', luck: '幸运' };
    const FASHION_PERCENT = new Set(['crit', 'critDmg', 'dmgRed', 'mspd', 'hit', 'dodge', 'aspd', 'lifesteal']);
    function panelFashion() {
      const s = save();
      const owned = (s.fashion && s.fashion.owned) || {};
      const equipped = (s.fashion && s.fashion.equipped) || {};
      const slotNames = Object.fromEntries(LIVE.FASHION_SLOTS.map((x) => [x.id, x.name]));
      const setColor = (name) => {
        const tones = LG.icons && LG.icons.SET_TONES ? LG.icons.SET_TONES : {};
        const key = Object.keys(tones).find((k) => name.indexOf(k) >= 0 || name.indexOf(k === 'echo_fashion' ? '回声' : k) >= 0);
        return key ? tones[key] : '#ffd166';
      };
      const sets = LO.fashionSetStatus(s).map((set) => `<div class="list-item${set.active ? ' on' : ''}"><div class="li-icon">${art('medal', setColor(set.name), { active: set.active })}</div><div class="li-main"><div class="li-name">${esc(set.name)} <span class="tag ${set.active ? 'ok' : ''}">${set.count}/${set.need}${set.active ? ' · 已激活' : ''}</span></div><div class="li-desc">${esc(set.desc)}<br>加成：${esc(Object.entries(set.bonus).map(([k, v]) => `${FASHION_LABELS[k] || k} +${v}${FASHION_PERCENT.has(k) ? '%' : ''}`).join(' · '))}</div></div></div>`).join('');
      const cardOf = (f) => {
        const has = Boolean(owned[f.id]);
        const on = equipped[f.slot] === f.id;
        const stats = Object.keys(f.stats || {}).map((k) => `${FASHION_LABELS[k] || k} +${f.stats[k]}${FASHION_PERCENT.has(k) ? '%' : ''}`).join(' · ');
        const act = has ? 'live-fashion-toggle' : 'live-fashion-buy';
        const afford = (s.diamonds || 0) >= f.price;
        const label = has ? (on ? '卸下' : '穿上')
          : (afford ? `${L.fmt(f.price)} 钻石购买` : `还差 ${L.fmt(f.price - (s.diamonds || 0))} 钻`);
        return `<div class="list-item${on ? ' on' : ''}"><div class="li-icon fashion-icon" data-bg="${f.color}" data-color="${f.accent}">✦</div>
          <div class="li-main"><div class="li-name">${esc(f.name)} <span class="tag">${slotNames[f.slot] || f.slot}</span>${on ? '<span class="tag ok">已穿戴</span>' : has ? '<span class="tag">已拥有</span>' : ''}</div>
          <div class="li-desc">${esc(f.desc)}<br><b class="gold-text">${esc(stats)}</b></div></div>
          <button class="btn small${has || !afford ? '' : ' primary'}" data-act="${act}" data-arg="${f.id}">${label}</button></div>`;
      };
      // 按套系折叠：默认只展开第一套，衣橱不再需要滚四屏才能看到能买的东西。
      const groups = Object.keys(LIVE.FASHION_SETS || {}).map((setId, i) => {
        const pieces = LIVE.FASHIONS.filter((f) => f.set === setId);
        const got = pieces.filter((f) => owned[f.id]).length;
        const meta = LIVE.FASHION_SETS[setId];
        return `<details class="fashion-group"${i === 0 ? ' open' : ''}><summary>${esc(meta.name)} <span class="tag">${got}/${pieces.length} 件</span></summary><div class="fg-list">${pieces.map(cardOf).join('')}</div></details>`;
      }).join('');
      return `${assets()}<div class="relic-stage"><div><p class="eyebrow">DIAMOND ATELIER</p><h3>时装衣橱</h3><p>用钻石兑换限定外观。购买后立即穿戴，角色形象与面板属性同步改变；可随时卸下或换回。同时穿上任意三件会解锁彩蛋，同系列三件还有额外套装属性。</p><p class="muted diamond-hint">钻石不够？可通过每日任务、七日盲盒、主线章节奖励、境界里程碑与充值礼包获取；按钮上会直接显示还差多少钻。</p></div>
        <div class="wheel-stage"><b>${L.fmt(s.diamonds)}</b><span>当前钻石</span><small>已收集 ${Object.keys(owned).length}/${LIVE.FASHIONS.length} 件</small></div></div><details class="fashion-sets"><summary>三件套图鉴</summary>${sets}</details><h3 class="sec-title">套装外观</h3>${groups}`;
    }
    function panelChat() {
      const s = save();
      const list = LO.chatMessages(s).slice(-60).reverse();
      const clsOf = (k) => k === 'ai' ? 'chat-ai' : k === 'player' ? 'chat-player' : k === 'rival' ? 'chat-rival' : 'chat-system';
      const rows = list.length ? list.map((m) => {
        const time = new Date(m.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
        return `<div class="chat-line ${clsOf(m.kind)}"><span class="chat-time">${esc(time)}</span><b>${esc(m.name)}</b><span class="chat-text">${esc(m.text)}</span></div>`;
      }).join('') : '<p class="muted">还没有消息，说一句试试。AI 侠客也会自己在这里聊天。</p>';
      return `<section class="chat-panel"><p class="muted">系统与战斗公告、AI 侠客自发发言、你的消息都会汇聚在这里。点击游戏内左侧日志也能随时展开。</p>
        <div class="chat-list">${rows}</div>
        <div class="chat-compose"><input id="world-chat-input" type="text" maxlength="80" placeholder="发送到世界频道…" aria-label="世界聊天输入" /><button class="btn primary" data-act="live-chat-send">发送</button></div>
      </section>`;
    }
    function currentActivity() {
      const open = LO.activeActivities(now());
      if (!open.some((a) => a.id === state.activityId)) state.activityId = open.length ? open[0].id : LIVE.ACTIVITIES.find((a) => new Date(now()).getDate() < a.start)?.id || 'armor';
      return LIVE.ACTIVITIES.find((a) => a.id === state.activityId);
    }
    function activityDetail(a) {
      const s = save(); const ac = s.activities; const open = LO.activityOpen(s, a.id, now());
      let body = `<p>${esc(a.desc)}</p><div class="row"><span>免费券 / 已付费用次数</span><b>${ac.free[a.id] || 0} / ${ac.paid[a.id] || 0}</b></div><div class="row"><span>今日首次免费行动</span><b>${ac.dailyActions[`${LO.dayKey(now())}:${a.id}`] ? '已使用' : LO.dailyActionCount(ac, a.id) >= 7 ? '本窗 7 次已用完' : '可用'}</b></div>`;
      if (a.id === 'merchant') {
        body += `<div class="row"><span>连续未遇</span><b>${ac.merchantMiss}/6</b></div><div class="row"><span>活动材料</span><b>${ac.materials.activity}</b></div>${LIVE.MERCHANT_EXCHANGES.map((e) => `<div class="list-item"><div class="li-main"><div class="li-name">${e.name}</div><div class="li-desc">${e.cost} 材料 · 已兑换 ${ac.exchanges[e.id] || 0}/${e.limit}</div></div><button class="btn small" data-act="live-exchange" data-arg="${e.id}">兑换</button></div>`).join('')}`;
      } else if (a.id === 'demon') {
        const last = (ac.demonHistory || []).slice(-1)[0];
        const lastText = !last ? '尚无抽取记录' : last.result === 'miss'
          ? `未命中 · 魔神铸片 +${last.shards} · 第 ${last.pity} 抽`
          : last.result === 'duplicate' ? `重复 ${last.name} · 魔神铸片 +${last.shards}` : `抽中 ${last.name}，已装进神器系统`;
        const recent = (ac.demonHistory || []).slice(-5).reverse().map((h) => h.result === 'miss' ? `未命中+${h.shards}片` : h.result === 'duplicate' ? `重复+${h.shards}片` : h.name).join('、');
        const ten = state.lastActivityDraw && state.lastActivityDraw.length > 1
          ? `<div class="draw-grid">${state.lastActivityDraw.map((label, i) => `<span>${i + 1} · ${esc(label)}</span>`).join('')}</div><p class="muted">上次十连共获得 ${state.lastActivityDraw.filter((x) => x.indexOf('铸片') === -1).length} 件部件、${state.lastActivityDraw.reduce((sum, x) => { const m = /\+(\d+)片/.exec(x); return sum + (m ? Number(m[1]) : 0); }, 0)} 魔神铸片。</p>` : '';
        body += `<div class="wheel-stage demon-wheel"><b>${ac.demonPity}</b><span>/ 200 未中</span><small>任意一件 0.1% · 第 201 抽必得未拥有部位</small></div><div class="row"><span>上次抽取</span><b>${esc(lastText)}</b></div><div class="row"><span>魔神铸片</span><b>${ac.materials.demonShard}</b></div><p class="muted">未命中也获得 1 魔神铸片；重复部件转 20 铸片；80 铸片可指定兑换。最近记录：${esc(recent || '暂无')}</p>${ten}<div class="grid-3">${Array.from({ length: 6 }, (_, i) => `<button class="btn" data-act="live-demon-exchange" data-arg="${i}"${s.artifacts.pieces[`demon-${i}`] ? ' disabled' : ''}>${s.artifacts.pieces[`demon-${i}`] ? '已拥有' : `80 铸片换 ${i + 1} 号位`}</button>`).join('')}</div>`;
      } else {
        const key = a.id === 'sword' ? 'swordDust' : 'armorPlate'; const repaired = a.id === 'sword' ? s.artifacts.sword.repaired : s.artifacts.savior.repaired;
        body += `<div class="row"><span>窗内 Boss 积分</span><b>${ac.points[a.id]}/300</b></div><div class="row"><span>${a.id === 'sword' ? '剑尘' : '甲片'}</span><b>${ac.materials[key]}/120</b></div><p class="muted">50/150/300 分分别发 5/10/15 材料，窗内自动防重入账；修复后剩余材料保留。</p><button class="btn" data-act="live-repair" data-arg="${a.id}"${repaired ? ' disabled' : ''}>${repaired ? '已修复' : '使用 120 材料修复'}</button>`;
      }
      return `<div class="card"><h3>${esc(a.name)} ${open ? '<span class="tag ok">开放中</span>' : '<span class="tag warn">未到日期</span>'}</h3>${body}<div class="panel-actions"><button class="btn primary" data-act="live-activity-action" data-arg="${a.id}:1"${open ? '' : ' disabled'}>${a.id === 'demon' ? '转盘 1 次' : a.id === 'merchant' ? '探索 1 次' : '挑战 1 次'}</button><button class="btn" data-act="live-activity-action" data-arg="${a.id}:10"${open ? '' : ' disabled'}>十连${a.id === 'demon' ? '转盘' : '探索'}</button></div><div class="panel-actions"><button class="btn small" data-act="live-buy-action" data-arg="${a.id}:1">10 钻买 1 次</button><button class="btn small" data-act="live-buy-action" data-arg="${a.id}:10">100 钻买 10 次</button><button class="btn small" data-act="live-buy-action" data-arg="${a.id}:50">500 钻买 50 次</button></div></div>`;
    }
    function panelMonth() {
      const s = save(); const a = currentActivity();
      const tasks = LIVE.MONTH_TASKS.map((t) => `<div class="list-item"><div class="li-main"><div class="li-name">${t.name}</div><div class="li-desc">${Math.min(t.target, s.activities.task[t.id] || 0)}/${t.target} · 7 活动材料 + 每活动 2 免费次数</div></div>${s.activities.taskClaims[t.id] ? '<span class="tag ok">已领取</span>' : `<button class="btn small" data-act="live-month-claim" data-arg="${t.id}">领取</button>`}</div>`).join('');
      return `${assets()}<div class="panel-tabs date-tabs">${LIVE.ACTIVITIES.map((it) => `<button class="btn${it.id === a.id ? ' primary' : ''}" data-act="live-activity-tab" data-arg="${it.id}">${it.start}–${it.end}<br>${it.name}</button>`).join('')}</div>
        <p class="muted">29 日至月末为返场：只续做未完成、补领和兑换，共享原限购与库存。当前自然月 ${esc(s.activities.month)}。</p>${activityDetail(a)}
        <h3 class="sec-title">五周任务（四项活动共用进度）</h3>${tasks}<p class="muted">永久继承神器、活动材料、魔神保底和已付费未用次数；免费次数、任务、积分、限购按新月窗重置。</p>`;
    }
    function panelArtifacts() {
      const s = save();
      const pieces = Object.keys(LIVE.ARTIFACTS).map((id) => {
        const a = LIVE.ARTIFACTS[id]; const owned = Boolean(s.artifacts.pieces[id]);
        const artIcon = LG.icons && LG.icons.artifact ? LG.icons.artifact(id, owned, a.set) : icon('artifact');
        return `<div class="list-item${owned ? '' : ' locked'}"><div class="li-icon">${artIcon}</div><div class="li-main"><div class="li-name">${a.name}</div><div class="li-desc">${Object.entries(a.stats).map(([k, v]) => `${DATA.STAT_META[k] ? DATA.STAT_META[k].name : k} +${v}`).join(' · ')}</div></div>${owned ? '<span class="tag ok">已修复</span>' : '<span class="tag">未获得</span>'}</div>`;
      }).join('');
      const stories = (kind) => LIVE.RELIC_STORIES[kind].map((p) => `<details class="story-card"><summary>${p.title}</summary><p>${p.text}</p></details>`).join('');
      return `${assets()}<div class="grid-2"><div class="relic-stage"><div><h3>灭世神剑</h3><p>普通怪亲手击杀时 4% 清图，冷却 180 秒；低血斩杀按单位类型结算，世界 Boss 与特殊副本免疫。</p><div class="row"><span>状态</span><b>${s.artifacts.sword.repaired ? '已修复' : s.artifacts.sword.pulled ? '已拔取·待修复' : '石封'}</b></div></div>${icon('sword')}</div><div class="relic-stage"><div><h3>救世者铠甲</h3><p>三份生息镜像，致死原地满状态复起并无敌 2.5 秒；每 60 秒恢复一份，离线保留余数。</p><div class="row"><span>充能</span><b>${s.artifacts.savior.charges}/3</b></div></div>${icon('armor')}</div></div>
        <h3 class="sec-title">独立六部位与套装属性</h3>${pieces}<div class="grid-2"><div><h3 class="sec-title">灭世剑短篇</h3>${stories('sword')}</div><div><h3 class="sec-title">救世甲短篇</h3>${stories('armor')}${stories('demon')}${stories('overlord')}</div></div>`;
    }
    function panelMounts() {
      const s = save();
      return `<div class="relic-stage"><div><h3>灵宠与坐骑同生</h3><p>首只灵宠解锁对应坐骑；移速 10% + 2% ×（宠物等级−1），进入真实移动公式，总倍率上限 1.45。</p></div><div><b>当前移速 ×${LO.mountSpeed(s).toFixed(2)}</b><p>灵食 ${s.pets.food} · 连续未出 ${s.pets.dry}/600</p></div></div>
        ${LIVE.PETS.map((p) => { const owned = s.pets.owned[p.id]; return `<div class="list-item${owned ? '' : ' locked'}"><div class="li-icon">${icon('mount')}</div><div class="li-main"><div class="li-name">${p.name}</div><div class="li-desc">${owned ? `等级 ${owned.level}/5 · 坐骑已解锁` : '未拥有 · 普通 0.08% / 精英 0.5% / Boss 3%'}</div></div>${owned ? `<button class="btn" data-act="live-feed-pet" data-arg="${p.id}">喂养</button>` : '<span class="tag">未获得</span>'}</div>`; }).join('')}`;
    }
    function panelWorldBoss() {
      const s = save(); const tick = LO.tickWorldBoss(s, { now: now() }); const e = tick.current;
      const lastId = Object.keys(s.worldBoss.events).slice(-1)[0]; const shown = e || s.worldBoss.events[lastId];
      const ranking = shown ? LO.rankWorldBoss(shown) : [];
      return `${assets()}<div class="relic-stage"><div><p class="eyebrow">LOCAL SCHEDULED EVENT</p><h3>界壁吞光者</h3><p>每日 11:30–12:00、16:30–17:00。仅 active 累计真实伤害；死亡或到点结算，无人参战无奖励。</p></div><div><b>${e ? '开放中' : '未开放'}</b><p>${e ? `${Math.ceil(e.hp)}/${e.maxHp} 核心完整度` : '启动先结算旧事件，再开放当前事件'}</p></div></div>
        <div class="panel-actions"><button class="btn primary" data-act="live-worldboss-enter"${e ? '' : ' disabled'}>${e ? '进入世界 Boss 战场' : '等待下一个时间窗'}</button></div>
        <div class="grid-2"><div class="card"><h3 class="sec-title">奖励</h3><p>第 1：600 代金券分 + 300 元宝<br>第 2–3：200 元宝<br>第 4–10：100 元宝<br>其他有效参与者：30 元宝</p><p class="muted">伤害降序；同伤害先达到时间、再 participantId，不随机。eventId + 角色防重自动入账。</p></div><div class="card"><h3 class="sec-title">伤害排行</h3>${ranking.length ? ranking.map((p, i) => `<div class="row"><span>${i + 1}. ${esc(p.name)}</span><b>${L.fmt(p.damage)}</b></div>`).join('') : '<p class="muted">尚无有效伤害。</p>'}</div></div>`;
    }
    function panelRank() {
      const list = LO.aiRankings(save(), state.rankKind, { now: now() });
      const arena = save().aiArena || { wins: 0, losses: 0, streak: 0, best: 0, rating: 1000, history: [] };
      const recent = (arena.history || []).slice(-6).reverse().map((h) => `<span class="tag ${h.win ? 'ok' : 'warn'}">${h.win ? '胜' : '负'}·${esc(h.name)}</span>`).join(' ');
      return `<div class="card"><h3 class="sec-title">竞技战绩</h3><p class="muted">积分 ${L.fmt(arena.rating || 1000)} · ${arena.wins || 0} 胜 ${arena.losses || 0} 负 · 当前连胜 ${arena.streak || 0} · 最高连胜 ${arena.best || 0}</p><div>${recent || '<span class="muted">尚无切磋记录，去野外挑战侠客。</span>'}</div></div>
        <div class="panel-tabs"><button class="btn${state.rankKind === 'power' ? ' primary' : ''}" data-act="live-rank-tab" data-arg="power">战力榜</button><button class="btn${state.rankKind === 'level' ? ' primary' : ''}" data-act="live-rank-tab" data-arg="level">等级榜</button></div><p class="muted">其余名次均为明确标注的本地模拟侠客，不代表联网玩家。每名侠客都有固定职业与性格，实战属性、技能和排行榜战力同源；普通 AI 离线成长不被回游压低，whale 始终战力榜一。</p>${list.map((a, i) => `<div class="list-item${a.player ? ' selected' : ''}"><div class="li-icon rank-number">${i + 1}</div><div class="li-main"><div class="li-name">${esc(a.name)} ${a.clsName ? `<span class="tag">${esc(a.clsName)}·${esc(a.rankTitle)}</span>` : ''} ${a.traitName ? `<span class="tag warn">${esc(a.traitName)}</span>` : ''} ${a.whale ? '<span class="tag warn">本地 whale</span>' : a.player ? '<span class="tag ok">你</span>' : '<span class="tag">本地 AI</span>'}</div><div class="li-desc">旅途 ${Math.floor(a.journey)} · ${a.reborn} 转 ${a.level} 级</div></div><b>${L.fmt(a.power)} 战力</b></div>`).join('')}`;
    }
    function panelAI() {
      const s = save(); LO.updateAI(s, { now: now() });
      return `<p class="muted">12 名普通 AI + 1 名本地 whale。对话按地图、主线、住宅、Boss、装备分类；单 AI 冷却 10 分钟，全局 90 秒。副本 18% 偶遇，协战攻击为玩家 15%，不掉落、不拾取、不分经验。</p>${state.lastAI ? `<div class="card ai-quote">${esc(state.lastAI)}</div>` : ''}<div class="grid-2">${s.ai.actors.map((a) => `<div class="card"><div class="row"><b>${esc(a.name)}</b><span>${Math.floor(a.journey)} 旅途</span></div><p class="muted">本地模拟侠客 · 战力 ${L.fmt(a.power)}</p><div class="btn-row">${['map', 'story', 'housing', 'boss', 'equip'].map((cat) => `<button class="btn small" data-act="live-ai-talk" data-arg="${a.id}:${cat}">${{ map: '地图', story: '主线', housing: '住宅', boss: 'Boss', equip: '装备' }[cat]}</button>`).join('')}</div></div>`).join('')}</div>`;
    }
    function panelHousing() {
      const s = save(); const current = s.housing.current;
      // 装饰商店：购买后可在已拥有住宅摆放，摆放后真实出现在室内并生效。
      const decorStatus = current ? LO.homeDecorStatus(s, current) : { owned: LIVE.HOME_DECOR.map((d) => Object.assign({}, d, { owned: Boolean(s.housing.decor.owned[d.id]), placedIn: [] })), placed: {}, bonus: {} };
      const bonusText = (b) => {
        const parts = [];
        if (b.hpRegen) parts.push(`生命恢复 +${Math.round(b.hpRegen * 100)}%`);
        if (b.mpRegen) parts.push(`魔法恢复 +${Math.round(b.mpRegen * 100)}%`);
        if (b.goldFind) parts.push(`床休金币 +${b.goldFind * 260}`);
        if (b.expGain) parts.push(`经验获取 +${b.expGain}%`);
        return parts.join(' · ') || '暂无摆放加成';
      };
      const decorCard = (d) => {
        const placedHere = Boolean(decorStatus.placed[d.icon] === d.id);
        const elsewhere = (d.placedIn || []).filter((id) => id !== current);
        return `<div class="card decor-card" data-decor-color="${d.color}"><div class="row"><b>${esc(d.name)}</b><span class="tag ${placedHere ? 'ok' : d.owned ? '' : 'warn'}">${placedHere ? '已摆放' : d.owned ? '已拥有' : '未购买'}</span></div><p class="muted">${esc(d.desc)}</p><div class="row"><span>${d.currency === 'gold' ? '金币' : d.currency === 'gems' ? '元宝' : '钻石'} ${d.price}</span><span>${bonusText(d.bonus || {})}</span></div>${elsewhere.length ? `<p class="muted">已摆放在：${elsewhere.map((id) => esc((LIVE.HOMES.find((h) => h.id === id) || {}).name || id)).join('、')}</p>` : ''}<div class="btn-row">${d.owned ? (placedHere ? `<button class="btn small" data-act="live-home-decor-remove" data-arg="${d.icon}">收回</button>` : `<button class="btn small primary" data-act="live-home-decor-place" data-arg="${d.id}">${current ? '摆放到当前住宅' : '需先进入住宅'}</button>`) : `<button class="btn small" data-act="live-home-decor-buy" data-arg="${d.id}"${(s[d.currency] || 0) < d.price ? ' disabled' : ''}>购买</button>`}</div></div>`;
      };
      const options = [];
      for (const it of s.bag.concat(DATA.SLOT_IDS.map((id) => s.equip[id]).filter(Boolean))) options.push(`<option value="item:${it.id}">装备：${esc(it.name)}</option>`);
      for (const id of Object.keys(s.artifacts.pieces)) if (s.artifacts.pieces[id]) options.push(`<option value="artifact:${id}">神器：${esc(LIVE.ARTIFACTS[id].name)}</option>`);
      const refName = (ref) => {
        if (!ref) return '空位';
        if (ref.type === 'artifact') return LIVE.ARTIFACTS[ref.id] ? LIVE.ARTIFACTS[ref.id].name : '未知神器';
        const item = s.bag.concat(DATA.SLOT_IDS.map((id) => s.equip[id]).filter(Boolean)).find((it) => it.id === ref.id);
        return item ? item.name : '引用待恢复';
      };
      const slots = (home, kind) => {
        const cap = kind === 'racks' ? home.racks : home.displays;
        return Array.from({ length: cap }, (_, index) => {
          const ref = s.housing[kind][home.id][index];
          const name = kind === 'racks' ? '装备架' : '神器展台';
          return `<div class="row"><span>${name} ${index + 1} · ${esc(refName(ref))}</span><span><button class="btn small" data-act="live-home-display" data-arg="${kind}:${index}">放入</button>${ref ? ` <button class="btn small" data-act="live-home-remove" data-arg="${kind}:${index}">取下</button>` : ''}</span></div>`;
        }).join('');
      };
      return `${assets()}<p class="muted">三档住宅均可购买、门外进入、床休息回满（10 分钟冷却）、装备架与神器展台；重载保留，无战斗属性。展示只锁定引用，不复制不销毁。</p><div class="grid-3">${LIVE.HOMES.map((h) => `<div class="card"><h3>${h.name}</h3><p class="muted">${h.rooms}<br>架 ${h.racks} / 展 ${h.displays}</p><div class="row"><span>价格</span><b>${h.price} ${h.currency === 'gold' ? '金币' : '元宝'}</b></div>${s.housing.owned[h.id] ? `<button class="btn primary" data-act="live-home-enter" data-arg="${h.id}">${current === h.id ? '已在住宅内' : '从门外进入'}</button>` : `<button class="btn" data-act="live-home-buy" data-arg="${h.id}">购买</button>`}</div>`).join('')}</div>
        ${current ? (() => { const home = LIVE.HOMES.find((h) => h.id === current); return `<div class="card"><h3>当前：${home.name}</h3><div class="panel-actions"><button class="btn primary" data-act="live-home-rest">床休息并回满 HP/MP</button><button class="btn" data-act="live-home-leave">离开并返回原门口</button><button class="btn" data-act="live-story-action" data-arg="activateAnchor">激活生息锚点</button><button class="btn" data-act="live-story-action" data-arg="preserveAnchor">保留居民锚点</button></div><h3 class="sec-title">展示引用</h3><select id="home-display-ref">${options.join('')}</select><p class="muted">装备架仅接受装备；神器展台仅接受已拥有神器。所有容量均可独立使用。</p>${slots(home, 'racks')}${slots(home, 'displays')}</div>`; })() : '<p class="muted">尚未进入住宅。主城东南三个门外入口均可交互。</p>'}
        <section class="decor-shop"><h3 class="sec-title">住宅装饰 · 购买与摆放</h3><p class="muted">装饰是私人空间专属：购买一次永久拥有，可在任意已拥有住宅摆放，摆放后立刻出现在室内，并提供休息加成。床铺休息会按摆放加成结算额外金币。${current ? `当前住宅加成：<b>${esc(bonusText(decorStatus.bonus))}</b>` : '进入住宅后可查看并摆放。'}</p><div class="grid-3">${decorStatus.owned.map(decorCard).join('')}</div></section>`;
    }
    function panelStory() {
      const s = save(); const status = LO.storyStatus(s); const rq = LO.rebornStoryStatus(s);
      const rebornQuest = rq.complete
        ? `<section class="story-chapter"><p class="eyebrow">SKYBOUND REBIRTH</p><h3>轮回主线 · 十转完成</h3><p>十次轮回都已写进天穹协约。新的执行者会从这里读到同一句话：回来，不是为了成为主宰。</p><blockquote>${esc(rq.step.quote)}</blockquote></section>`
        : `<section class="story-chapter"><p class="eyebrow">SKYBOUND REBIRTH</p><h3>轮回主线 · 第 ${rq.reborn} 转「${esc(rq.step.title)}」</h3><p>${esc(rq.step.text)}</p><blockquote>${esc(rq.step.quote)}</blockquote><div class="card"><h3 class="sec-title">本轮任务目标</h3>${rq.objectives.map((o) => `<div class="row"><span>${esc(o.label)}</span><b>${Math.floor(o.value)}/${o.target}</b></div>`).join('')}<p class="muted">轮回主线只要求当前转生的真实条件，不再依赖限时活动任务；完成后在转生界面交差。</p><div class="panel-actions"><button class="btn primary" data-open="reborn">${rq.done ? '完成轮回主线并转生' : '查看转生条件'}</button></div></div></section>`;
      const chapter = status.complete
        ? `<div class="relic-stage"><div><h3>三周目 · 众声的回答</h3><p>${esc(LIVE.STORY_CHAPTERS[LIVE.STORY_CHAPTERS.length - 1].text)}</p><p>连“最优解”也不再替你回答。剩下的，是每个人自己的那一句。</p></div>${icon('artifact')}</div>`
        : (() => {
          const ch = status.chapter;
          const kills = Object.entries(status.kills).map(([key, p]) => `<div class="row"><span>${esc((DATA.MONSTERS[key] || {}).name || LIVE.STORY_KILL_LABELS[key] || key)}</span><b>${Math.min(p.value, p.target)}/${p.target}</b></div>`).join('');
          const actions = Object.entries(status.actions).map(([key, done]) => `<div class="row"><span>${esc(ch.actionNames[key] || key)}</span>${done ? '<b class="tag ok">已完成</b>' : key === 'saviorRevive' ? '<span class="tag warn">需真实战斗复活</span>' : key === 'enterHome' ? '<button class="btn small" data-open="housing">前往住宅</button>' : `<button class="btn small" data-act="live-story-action" data-arg="${key}">执行</button>`}</div>`).join('');
          const cycle = ch.cycle === 3 ? '三周目 · 回声纪元' : ch.cycle === 2 ? '二周目 · 星神与终焉' : '一周目 · 天穹协议';
          const eyebrow = ch.cycle === 3 ? 'ECHO OF ANSWERS' : ch.cycle === 2 ? 'MORTAL ANSWER' : 'ORIGINAL CITY PROTOCOL';
          return `<div class="story-progress">${cycle} · ${ch.id}/${LIVE.STORY_CHAPTERS.length} · ${s.reborn} 转</div><article class="story-chapter"><p class="eyebrow">${eyebrow}</p><h3>第 ${ch.id} 章 · ${ch.title}</h3><p>${esc(ch.text)}</p><blockquote>${esc(ch.quote)}</blockquote><div class="grid-2"><div class="card"><h3 class="sec-title">战斗目标</h3>${kills || '<p class="muted">无普通击杀目标</p>'}${ch.reborn ? `<div class="row"><span>转生要求</span><b>${s.reborn}/${ch.reborn}</b></div>` : ''}<button class="btn" data-act="live-story-go">前往当前战斗目标</button></div><div class="card"><h3 class="sec-title">选择与行动</h3>${actions || '<p class="muted">完成战斗目标即可继续</p>'}</div></div><div class="card"><h3 class="sec-title">章节奖励</h3><p>${esc(ch.reward)}</p></div><div class="panel-actions"><button class="btn primary" data-act="live-story-complete"${status.done ? '' : ' disabled'}>${status.done ? '完成本章并领取奖励' : '章节目标尚未全部完成'}</button></div></article>`;
        })();
      return `${rebornQuest}${chapter}<details class="story-card"><summary>序章 · 被重新选择的人</summary><p>${esc(LIVE.PROLOGUE)}</p></details>`;
    }
    function panelGun() {
      const s = save(); const guns = s.bag.filter((it) => it.gun);
      const inCh8 = s.story.chapter === 8;
      const unlocked = s.gun.unlocked || Boolean(s.story.completed['8']);
      const discovered = Boolean(s.story.actions.enterAlley);
      const unlockHint = !unlocked && inCh8
        ? `<div class="card"><h3>发现暗巷枪商</h3><p class="muted">与闻九对话即可解锁购买权限，并获得 36000 金币采购额度；随后用燧星铳完成第 8 章的 30 次击杀。</p><div class="panel-actions"><button class="btn primary" data-act="live-story-action" data-arg="enterAlley">${discovered ? '再次确认' : '与闻九对话 · 解锁购买'} </button></div></div>`
        : !unlocked ? `<p class="muted">推进主线至第八章，即可在主城西南暗巷发现闻九。</p>` : '';
      return `<div class="relic-stage"><div><p class="eyebrow">SOUTHWEST ALLEY</p><h3>闻九：大人，时代变了</h3><p>${unlocked ? '可不管哪一代，枪口都该知道避开谁。购买权限已解锁。' : '完成主线第八章并在西南暗巷发现闻九后解锁。'}</p></div>${icon('gun')}</div>${unlockHint}<div class="card"><div class="row"><span>燧星铳</span><b>36000 金币</b></div><div class="row"><span>购买权限</span><b class="tag ${unlocked ? 'ok' : 'warn'}">${unlocked ? '已解锁' : '未解锁'}</b></div><div class="row"><span>第 8 章枪械击杀</span><b>${s.story.kills.gunKills || 0} / 30</b></div><p>全职业 weapon 槽 · 射程 320 · 弹速 720 · 半径 6 · 单体不穿透 · calcDamage 1.25 · 攻击间隔沿用攻速 · 职业技能不变。</p><div class="panel-actions"><button class="btn primary" data-act="live-buy-gun"${unlocked && !s.gun.owned && s.gold >= 36000 ? '' : ' disabled'}>${s.gun.owned ? '已购买（可继续装备）' : '购买燧星铳'}</button>${guns.map((it) => `<button class="btn" data-act="equip" data-arg="${it.id}">装备 ${esc(it.name)}</button>`).join('')}</div></div>`;
    }
    function panelStone() {
      const s = save();
      return `<div class="relic-stage"><div><h3>石中剑 · 灭世剑封印形态</h3><p>资格只读 story.stoneSwordEligible，由第五章拒绝居民供能获得。付费与随机不可绕。</p><div class="row"><span>资格</span><b>${s.story.stoneSwordEligible ? '已获得' : '未获得'}</b></div><div class="row"><span>拔剑</span><b>${s.story.stoneSwordPulled ? '已完成，不可重复' : '尚未拔取'}</b></div></div>${icon('sword')}</div><div class="panel-actions"><button class="btn primary" data-act="live-pull-sword"${s.story.stoneSwordEligible && !s.story.stoneSwordPulled ? '' : ' disabled'}>亲手拔剑</button><button class="btn" data-open="month">前往灭世剑修复</button></div>`;
    }
    function panelEquipDetail() {
      const s = save(); const item = state.equipSlot && s.equip[state.equipSlot];
      if (!item) return '<p class="muted">该部位没有装备。</p>';
      return `<div class="card item-detail">${ctx.itemTitle(item)}${ctx.itemLines(item)}${item.gun ? '<p class="muted">燧星铳：射程 320 · 弹速 720 · 单体不穿透 · 普攻倍率 1.25</p>' : ''}<div class="panel-actions"><button class="btn primary" data-act="live-equip-enhance" data-arg="${state.equipSlot}">前往强化</button><button class="btn" data-act="live-equip-unequip" data-arg="${state.equipSlot}">卸下</button></div></div>`;
    }
    function panelServers() {
      const profile = ctx.store ? ctx.store.profile() : null;
      if (!profile) return '<p class="muted">角色仓库尚未就绪。</p>';
      return `<p class="muted">3 个本地区服，每区 4 个独立角色槽。切换不会覆盖占用槽；v1 旧 key 保留作兼容备份。</p>${profile.servers.map((server, si) => `<section class="server-row"><h3>${server.name}</h3><div class="grid-3">${server.slots.map((s, i) => `<div class="card"><b>${s ? esc(s.name) : '空角色槽'}</b><p class="muted">${s ? `${DATA.CLASSES[s.cls].name} · ${s.level} 级 · ${s.reborn} 转${s.deletePending ? ' · 七天内待删除' : ''}` : `槽位 ${i + 1}`}</p>${s ? `<button class="btn" data-act="live-server-select" data-arg="${si}:${i}">进入角色</button>` : `<button class="btn primary" data-act="live-server-create" data-arg="${si}:${i}">在此创角</button>`}</div>`).join('')}</div></section>`).join('')}<div class="panel-actions"><button class="btn" data-act="live-server-manage">管理当前区服角色</button></div>`;
    }
    function panels() {
      return { more: panelMore, shop: panelShop, gold: panelGold, gems: panelGems, seven: panelSeven, month: panelMonth, artifacts: panelArtifacts, mounts: panelMounts, chat: panelChat, fashion: panelFashion, sidequest: panelSideQuest, eggs: panelEggs, worldboss: panelWorldBoss, rank: panelRank, ai: panelAI, housing: panelHousing, story: panelStory, gun: panelGun, stone: panelStone, servers: panelServers, equipDetail: panelEquipDetail };
    }
    function handle(act, arg) {
      const s = save(); if (!s) return false;
      let res;
      switch (act) {
        case 'live-shop-tab': state.shopTab = arg; state.selectedProduct = arg === 'pack' ? 'pack6' : arg === 'member' ? 'member30' : 'recharge6'; ctx.render(); return true;
        case 'live-product': state.selectedProduct = arg; ctx.render(); return true;
        case 'live-pay-confirm': {
          const created = LO.createOrder(s, state.selectedProduct, { now: now() });
          if (!created.ok) { result(created); return true; }
          res = LO.confirmOrder(s, created.order.orderId, { now: now() });
          if (res.ok && ctx.hooks.orderCommitted) ctx.hooks.orderCommitted(res);
          result(res, (r) => r.receipt || '订单已完成'); return true;
        }
        case 'live-pay-resume': res = LO.confirmOrder(s, arg, { now: now() }); if (res.ok && ctx.hooks.orderCommitted) ctx.hooks.orderCommitted(res); result(res, '待确认订单已恢复且仅发货一次'); return true;
        case 'live-pay-cancel': result(LO.cancelOrder(s, arg), '订单已取消，未扣代金券'); return true;
        case 'live-member-claim': result(LO.claimMembership(s, { now: now() }), '会员每日礼已到账'); return true;
        case 'live-seven-draw': {
          const n = Math.max(1, Math.min(100, Number(arg) || 1));
          result(LO.drawNewcomer(s, { now: now(), count: n }), (r) => {
            if (n > 1 && r.labels) { state.lastDraw = r.labels.slice(); return `${n} 连抽完成，全部结果已展开`; }
            state.lastDraw = null; return `盲盒开出：${r.label || '奖励已入账'}`;
          });
          return true;
        }
        case 'live-buy-tickets': result(LO.buyNewcomerTickets(s, Number(arg) || 1, { now: now() }), (r) => `${r.count} 张抽奖券已到账，花费 ${r.cost} 钻`); return true;
        case 'live-seven-task': result(LO.claimNewcomerTask(s, arg, { now: now() }), '任务礼与抽奖券已领取'); return true;
        case 'live-gold-claim': result(LO.claimGoldVault(s, { now: now() }), (r) => `聚宝盆到账 ${L.fmt(r.gold)} 金币，今日还剩 ${r.remaining} 次`); return true;
        case 'live-gold-online': result(LO.claimOnlineGold(s, { now: now() }), (r) => `在线金币到账 ${L.fmt(r.gold)}，今日还剩 ${r.remaining} 次`); return true;
        case 'live-gold-exchange': result(LO.exchangeGold(s, Number(arg) || 1, { now: now() }), (r) => `${L.fmt(r.gold)} 金币已到账，花费 ${r.cost} 钻`); return true;
        case 'live-gems-free': result(LO.claimFreeGems(s, { now: now() }), (r) => `祈愿到账 ${L.fmt(r.gems)} 元宝，今日还剩 ${r.remaining} 次`); return true;
        case 'live-gems-online': result(LO.claimOnlineGems(s, { now: now() }), (r) => `在线元宝到账 ${L.fmt(r.gems)}，今日还剩 ${r.remaining} 次`); return true;
        case 'live-gems-exchange': result(LO.exchangeGems(s, Number(arg) || 1, { now: now() }), (r) => `${L.fmt(r.gems)} 元宝已到账，花费 ${r.cost} 钻`); return true;
        case 'live-gems-active': result(LO.claimActiveGems(s, arg, { now: now() }), (r) => `活跃度宝箱到账 ${L.fmt(r.gems)} 元宝`); return true;
        case 'live-gems-milestone': result(LO.claimMilestoneGems(s, arg, { now: now() }), (r) => `「${r.milestone.name}」到账 ${L.fmt(r.gems)} 元宝`); return true;
        case 'live-fashion-buy': result(LO.buyFashion(s, arg, { now: now() }), (r) => `已购入并穿上「${r.fashion.name}」，属性已生效`); return true;
        case 'live-fashion-toggle': result(LO.toggleFashion(s, arg, { now: now() }), (r) => `${r.fashion.name} 已${r.equipped ? '穿上' : '卸下'}`); return true;
        case 'live-chat-send': {
          const input = document.getElementById('world-chat-input');
          res = LO.sendChat(s, input ? input.value : '', { now: now() });
          if (res.ok) {
            for (const entry of res.entries) if (ctx.say) ctx.say(entry);
            if (input) input.value = '';
            ctx.render(); ctx.toast('已发送到世界频道', 'warn');
          } else result(res);
          return true;
        }
        case 'live-activity-tab': state.activityId = arg; ctx.render(); return true;
        case 'live-month-claim': result(LO.claimMonthTask(s, arg, { now: now() }), '材料与四项活动免费次数已到账'); return true;
        case 'live-activity-action': {
          const [actId, countArg] = String(arg).split(':'); const count = Math.max(1, Math.min(10, Number(countArg) || 1));
          if (actId === 'sword' || actId === 'armor') {
            res = ctx.world.startActivityChallenge(actId);
            if (res.ok) ctx.closeAll();
            result(res, '已进入真实活动战场，击败目标后结算');
          } else {
            result(LO.activityAction(s, actId, { now: now(), count }), (r) => {
              if (count > 1 && r.results) {
                state.lastActivityDraw = r.results.map((x) => {
                  if (actId === 'demon') return !x.hit ? `未命中+${x.shards}片` : x.duplicate ? `重复+${x.shards}片` : x.name;
                  return x.found ? `材料+${x.materials}` : '未遇商人+800金币';
                });
                return `${count} 连完成，全部结果已展开`;
              }
              state.lastActivityDraw = null;
              if (actId === 'demon') {
                if (r.hit && r.duplicate) return `重复 ${r.name || '魔神部件'}：转为 ${r.shards} 魔神铸片`;
                if (r.hit) return `抽中魔神部件：${r.name}，已装进神器系统`;
                return `未命中：魔神铸片 +${r.shards}，第 ${r.pity} 抽`;
              }
              if (r.hit) return r.duplicate ? '重复部件转为 20 魔神铸片' : `获得 ${r.name}`;
              return r.found === false ? `未遇商人，第 ${7 - r.miss} 次后保底` : '探索奖励已入账';
            });
          }
          return true;
        }
        case 'live-buy-action': {
          const [actId, countArg] = String(arg).split(':'); const count = Math.max(1, Math.min(100, Number(countArg) || 1));
          result(LO.buyActivityAction(s, actId, { now: now(), count }), (r) => `已用 ${r.cost} 钻购买 ${r.count} 次行动`);
          return true;
        }
        case 'live-exchange': result(LO.exchangeMerchant(s, arg, { now: now() }), '兑换完成'); return true;
        case 'live-demon-exchange': result(LO.exchangeDemon(s, Number(arg)), '指定未拥有部位已兑换，保底未清零'); return true;
        case 'live-repair': result(LO.repairArtifact(s, arg), '神器修复完成，属性与战斗效果已启用'); return true;
        case 'live-feed-pet': result(LO.feedPet(s, arg), '灵宠升级，真实移速已提升'); return true;
        case 'live-worldboss-enter': res = ctx.world.enterWorldBoss(); if (res.ok) ctx.closeAll(); result(res, '已进入世界 Boss 战场'); return true;
        case 'live-rank-tab': state.rankKind = arg; ctx.render(); return true;
        case 'live-ai-talk': { const [id, cat] = arg.split(':'); res = LO.talkAI(s, id, cat, { now: now() }); if (res.ok) state.lastAI = `${res.actor}：${res.text}（本地模拟侠客）`; result(res); return true; }
        case 'live-home-buy': result(LO.buyHome(s, arg), '住宅购买成功，可从门外进入'); return true;
        case 'live-home-enter': res = ctx.world.enterHome(arg); if (res.ok) ctx.closeAll(); result(res, (r) => r.travelling ? '正在前往住宅门外，抵达后自动进入' : '已进入住宅'); return true;
        case 'live-home-rest': res = LO.restHome(s, { now: now() }); if (res.ok && ctx.world.W.player) { ctx.world.W.player.hp = ctx.world.W.player.maxHp; ctx.world.W.player.mp = ctx.world.W.player.maxMp; } result(res, (r) => `床铺休息完成，HP/MP 已回满${r.gold ? `，装饰加成带回 ${r.gold} 金币` : ''}`); return true;
        case 'live-home-leave': if (ctx.world.leaveHome) ctx.world.leaveHome(); else LO.leaveHome(s); ctx.afterChange(); return true;
        case 'live-home-decor-buy': result(LO.buyHomeDecor(s, arg), (r) => `已购买「${r.decor.name}」，进入或停留在住宅即可摆放`); return true;
        case 'live-home-decor-place': {
          const d = LO.decorById(arg);
          if (!s.housing.current) { ctx.toast('请先进入住宅再摆放装饰', 'warn'); return true; }
          result(LO.placeHomeDecor(s, s.housing.current, arg), (r) => `已摆放「${d ? d.name : arg}」${r.replaced ? '，原装饰已收回藏品' : ''}，室内立即可见`);
          return true;
        }
        case 'live-home-decor-remove': {
          const d = (LO.homeDecorStatus(s, s.housing.current).owned || []).find((it) => it.icon === arg);
          result(LO.removeHomeDecor(s, s.housing.current, arg), () => `已收回「${d ? d.name : arg}」，装饰仍在藏品中`);
          return true;
        }
        case 'live-home-display': case 'live-home-remove': {
          const [kind, index] = arg.split(':');
          if (act === 'live-home-remove') res = LO.removeDisplay(s, kind, s.housing.current, Number(index));
          else { const el = root.document && root.document.querySelector('#home-display-ref'); const [type, id] = el && el.value ? el.value.split(':') : ['', '']; res = LO.placeDisplay(s, kind, s.housing.current, Number(index), type, id); }
          result(res, '展台状态已保存，物品仅作引用'); return true;
        }
        case 'live-story-action': res = ctx.world.storyAction ? ctx.world.storyAction(arg) : LO.storyAction(s, arg); result(res, '章节选择已记录'); return true;
        case 'live-story-go': res = ctx.world.goStoryTarget(); if (res.ok) ctx.closeAll(); result(res); return true;
        case 'live-story-complete': result(LO.completeStory(s), (r) => `第 ${r.chapter} 章完成，奖励已发放`); return true;
        case 'live-ascend': result(LO.doAscend(s, { pay: arg, now: now() }), (r) => `超越第 ${r.rank} 境「${r.config.name}」突破成功：主属性 ×${r.config.statMul.toFixed(2)}`); return true;
        case 'live-buy-gun': if (s.gun.owned) { ctx.toast('燧星铳已在背包或装备栏'); ctx.render(); return true; } result(LO.buyGun(s), '燧星铳已入背包，可装备后真实射击'); return true;
        case 'live-pull-sword': result(LO.pullStoneSword(s), '拔剑成功；本次角色不可重复获得'); return true;
        case 'live-equip-open': state.equipSlot = arg; ctx.open('equipDetail'); return true;
        case 'live-equip-enhance': ctx.state.enhSel = { where: 'equip', id: arg }; ctx.open('enhance'); return true;
        case 'live-equip-unequip': res = L.unequipSlot(s, arg); if (res.ok) ctx.close(); result(res, '装备已卸下并同步背包与属性'); return true;
        case 'live-server-select': if (ctx.hooks.selectCharacter) ctx.hooks.selectCharacter(arg); return true;
        case 'live-server-create': case 'live-server-manage': if (ctx.hooks.manageCharacters) ctx.hooks.manageCharacters(act === 'live-server-create' ? arg : ''); return true;
        default: return false;
      }
    }
    return { panels, handle, state, assets };
  }
  LG.LIVE_PANEL_TITLES = TITLES;
  LG.createLivePanels = createLivePanels;
}(typeof self !== 'undefined' ? self : this));
