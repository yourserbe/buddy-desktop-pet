'use strict';

/** 本地自绘线性 SVG 图标：无字体图标、无图片请求、无 emoji。 */
(function (root) {
  const LG = root.LG = root.LG || {};
  const PATHS = Object.freeze({
    role: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2M8 4l4-2 4 2"/>',
    bag: '<path d="M5 8h14l1 13H4L5 8Z"/><path d="M9 9V6a3 3 0 0 1 6 0v3M8 13h8"/>',
    skill: '<path d="M4 4h6a4 4 0 0 1 4 4v12a4 4 0 0 0-4-4H4V4Zm16 0h-2a4 4 0 0 0-4 4v12a4 4 0 0 1 4-4h2V4Z"/><path d="M7 8h4M7 11h4"/>',
    enhance: '<path d="m14 5 5 5-9 10-5 1 1-5 8-11Z"/><path d="m12 7 5 5M4 4l4 4M3 9l6-6"/>',
    reborn: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 8a7 7 0 0 1 12-1l2 5M18 16a7 7 0 0 1-12 1l-2-5"/>',
    map: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z"/><path d="M9 3v15M15 6v15"/>',
    shop: '<path d="M4 10v11h16V10M3 10l2-7h14l2 7"/><path d="M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0M9 21v-6h6v6"/>',
    siege: '<path d="M4 21V8h16v13H4ZM3 8V3h4v3h3V3h4v3h3V3h4v5M9 21v-6a3 3 0 0 1 6 0v6"/>',
    daily: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 10h18M8 14l2 2 5-4"/>',
    ach: '<circle cx="12" cy="9" r="6"/><path d="m8 14-2 8 6-3 6 3-2-8M9 9l2 2 4-4"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    power: '<path d="m4 20 5-5M7 4l13 13-3 3L4 7l3-3ZM13 4l7 7M4 13l7 7"/>',
    gold: '<circle cx="12" cy="12" r="9"/><path d="M8 9h8M8 15h8M12 7v10"/>',
    gem: '<path d="m12 21-9-12 4-6h10l4 6-9 12Z"/><path d="m3 9 9 3 9-3M7 3l5 9 5-9"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
    potion: '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3"/><path d="M7 15h10"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    route: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h3a3 3 0 0 0 3-3V9a3 3 0 0 1 3-3"/>',
    fire: '<path d="M13 2c1 5-4 6-2 10 1-3 4-3 5-6 4 4 5 7 3 11a7 7 0 0 1-12 1c-4-5 0-10 4-13 0 4 1 5 2 6"/>',
    poison: '<path d="M8 3h8v5l4 7a4 4 0 0 1-4 6H8a4 4 0 0 1-4-6l4-7V3Z"/><path d="M8 8h8M8 15h8"/><circle cx="11" cy="17" r="1"/><circle cx="15" cy="13" r="1"/>',
    summon: '<path d="M5 20v-6a7 7 0 0 1 14 0v6M8 20v-5M16 20v-5M12 3v4M3 9l3 2M21 9l-3 2"/>',
    heal: '<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6V3Z"/>',
    sword: '<path d="m4 20 5-5M3 21l4-1-3-3-1 4ZM14 4l6-2-2 6L8 18l-4-4L14 4ZM13 13l4 4"/>',
    whirl: '<path d="M4 8a8 8 0 0 1 14-2l2 2M20 3v5h-5M20 16a8 8 0 0 1-14 2l-2-2M4 21v-5h5"/>',
    shield: '<path d="m12 2 8 3v6c0 5-3 9-8 11-5-2-8-6-8-11V5l8-3Z"/><path d="m8 12 3 3 5-6"/>',
    meteor: '<path d="m21 3-9 9M17 3h4v4M14 12a6 6 0 1 1-8 8 6 6 0 0 1 8-8Z"/>',
    ice: '<path d="M12 2v20M4 7l16 10M4 17 20 7M8 4l4 3 4-3M8 20l4-3 4 3"/>',
    thunder: '<path d="m13 2-8 12h7l-1 8 8-12h-7l1-8Z"/>',
    weapon: '<path d="m4 20 5-5M3 21l4-1-3-3-1 4ZM14 4l6-2-2 6L8 18l-4-4L14 4Z"/>',
    armor: '<path d="m8 3 4 2 4-2 5 4-3 4v10H6V11L3 7l5-4Z"/>',
    helm: '<path d="M4 14V9a8 8 0 0 1 16 0v5l-3 7h-3v-6h-4v6H7l-3-7Z"/>',
    neck: '<path d="M5 3a7 7 0 0 0 14 0M12 10v4"/><circle cx="12" cy="17" r="4"/>',
    bracer: '<path d="M7 4h10l2 16H5L7 4Z"/><path d="M6 9h12M6 15h12"/>',
    ring: '<circle cx="12" cy="14" r="7"/><path d="m8 7 4-5 4 5-4 3-4-3Z"/>',
    belt: '<path d="M3 8h18v8H3V8Z"/><rect x="9" y="6" width="6" height="12"/><path d="M12 10v4"/>',
    boots: '<path d="M7 3h7v10l4 4h3v4H4v-6l3-4V3Z"/>',
    charm: '<path d="m12 2 8 5v10l-8 5-8-5V7l8-5Z"/><path d="m12 7 3 5-3 5-3-5 3-5Z"/>',
    medal: '<circle cx="12" cy="14" r="7"/><path d="m8 9-4-7h5l3 6 3-6h5l-4 7M12 10v8M8 14h8"/>',
    flag: '<path d="M5 22V3M5 4h13l-3 5 3 5H5"/>',
    diamond: '<path d="m12 2 8 7-8 13L4 9l8-7ZM4 9h16M8 4l4 5 4-5M8 9l4 13 4-13"/>',
    voucher: '<path d="M3 6h18v12H3V6Z"/><path d="M7 6v12M11 9h6M11 13h6"/>',
    artifact: '<path d="m12 2 7 5-2 11-5 4-5-4L5 7l7-5Z"/><path d="m12 6 3 5-3 7-3-7 3-5Z"/>',
    month: '<path d="M4 5h16v16H4V5ZM8 3v4M16 3v4M4 10h16"/><path d="m12 12 1 2 2 1-2 1-1 2-1-2-2-1 2-1 1-2Z"/>',
    mount: '<path d="M4 16c2-5 5-7 9-6l3-5 3 2-2 5c2 2 2 5 1 8h-3v-4H9v4H6v-4H4Z"/><path d="M6 10 3 7M9 8 8 4"/>',
    gun: '<path d="M3 8h14l4 3-4 3h-7l-2 7H4l2-7H3V8Z"/><path d="M13 14v4M17 8V5h3"/>',
    seven: '<path d="M5 4h12l-7 16H6l7-12H5V4Z"/>',
    worldboss: '<circle cx="12" cy="12" r="9"/><path d="m12 3 2 6 6 3-6 2-2 7-2-7-6-2 6-3 2-6Z"/>',
    rank: '<path d="M5 21V11h4v10H5Zm5 0V3h4v18h-4Zm5 0v-7h4v7h-4Z"/>',
    ai: '<rect x="5" y="6" width="14" height="13" rx="3"/><path d="M12 2v4M8 11h1M15 11h1M9 15h6"/>',
    housing: '<path d="m3 11 9-8 9 8M5 9v12h14V9M9 21v-7h6v7"/>',
    story: '<path d="M4 4h12a4 4 0 0 1 4 4v12H8a4 4 0 0 1-4-4V4Z"/><path d="M8 4v16M11 8h5M11 12h5"/>',
    servers: '<rect x="3" y="3" width="18" height="6" rx="1"/><rect x="3" y="15" width="18" height="6" rx="1"/><path d="M7 6h1M7 18h1M12 9v6"/>'
  });
  const SKILL_ICONS = Object.freeze({
    'w-slash': 'sword', 'w-whirl': 'whirl', 'w-guard': 'shield', 'w-rage': 'fire',
    'm-fire': 'fire', 'm-meteor': 'meteor', 'm-ice': 'ice', 'm-thunder': 'thunder',
    't-talisman': 'fire', 't-poison': 'poison', 't-summon': 'summon', 't-heal': 'heal',
    'f-fire': 'fire', 'f-poison': 'poison', 'f-skeleton': 'summon', 'f-renew': 'heal'
  });
  function svg(name, className) {
    const body = PATHS[name] || PATHS.skill;
    return `<svg class="ui-icon${className ? ` ${className}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
  }

  /** 把 #rrggbb 提亮（ratio>0）或压暗（ratio<0），用于金属渐变高光与暗部。 */
  function tone(hex, ratio) {
    const m = /^#?([\da-f]{6})$/i.exec(String(hex || ''));
    if (!m) return '#ffd166';
    const v = parseInt(m[1], 16);
    const r = Math.min(1, Math.abs(ratio));
    const target = ratio >= 0 ? 255 : 0;
    const ch = (shift) => Math.round(((v >> shift) & 255) + (target - ((v >> shift) & 255)) * r)
      .toString(16).padStart(2, '0');
    return `#${ch(16)}${ch(8)}${ch(0)}`;
  }

  let gearSeq = 0;

  /**
   * 装备 / 神器「图片样式」图标：切角金属外框 + 品质渐变 + 镶嵌宝石 + 高光。
   * 全程内联 SVG 属性，不含 http(s) 字面量、不含内联 style、不请求外部资源，符合渲染层 CSP。
   * 渐变 id 自增，保证同一面板内多个图标不会串色。
   */
  function gear(kind, color, opts) {
    opts = opts || {};
    const id = `gear${(gearSeq += 1)}`;
    const c = color || '#ffd166';
    const bright = tone(c, 0.5);
    const deep = tone(c, -0.6);
    const body = PATHS[kind] || PATHS.artifact;
    const dim = opts.active === false ? ' opacity="0.5"' : '';
    const gem = opts.gem === false ? ''
      : `<circle cx="30.5" cy="9.5" r="2.7" fill="${bright}" stroke="${deep}" stroke-width="0.7"/>`
        + `<path d="M29.5 9.5h2M30.5 8.5v2" stroke="#fff" stroke-width="0.6" opacity="0.85"/>`;
    // 已穿戴装备：圆形品质辉光 + 实心部位造型，和空槽的暗色方牌明显拉开层次，
    // 十个部位各有自己的轮廓，不再是清一色小牌子。
    if (opts.equipped) {
      return `<svg class="gear-icon is-equipped" viewBox="0 0 40 40" fill="none" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id="${id}f" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bright}"/><stop offset="0.45" stop-color="${c}"/><stop offset="1" stop-color="${deep}"/></linearGradient>
          <radialGradient id="${id}g" cx="0.5" cy="0.42" r="0.7"><stop offset="0" stop-color="${c}" stop-opacity="0.45"/><stop offset="1" stop-color="${deep}" stop-opacity="0.05"/></radialGradient>
        </defs>
        <circle cx="20" cy="20" r="18" fill="url(#${id}g)"/>
        <circle cx="20" cy="20" r="17" fill="none" stroke="url(#${id}f)" stroke-width="1.5"/>
        <circle cx="20" cy="20" r="14.5" fill="none" stroke="${bright}" stroke-width="0.5" opacity="0.5"/>
        <g transform="translate(7 7) scale(1.08)" fill="url(#${id}f)" fill-opacity="0.3" stroke="url(#${id}f)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</g>
        <path d="M10 9l7-2" stroke="#fff" stroke-width="1" opacity="0.4"/>
        ${gem}
      </svg>`;
    }
    return `<svg class="gear-icon" viewBox="0 0 40 40" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="${id}f" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bright}"/><stop offset="0.45" stop-color="${c}"/><stop offset="1" stop-color="${deep}"/></linearGradient>
        <radialGradient id="${id}b" cx="0.5" cy="0.38" r="0.72"><stop offset="0" stop-color="${tone(c, -0.12)}"/><stop offset="1" stop-color="#0b080c"/></radialGradient>
      </defs>
      <path d="M8 3h24l5 5v24l-5 5H8l-5-5V8l5-5Z" fill="url(#${id}b)" stroke="url(#${id}f)" stroke-width="1.4"${dim}/>
      <path d="M8 6h22l4 4v20l-4 4H8l-4-4V10l4-4Z" stroke="${bright}" stroke-width="0.6" opacity="0.45"/>
      <g transform="translate(8 8)" stroke="url(#${id}f)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"${dim}>${body}</g>
      <path d="M7 7l9-2" stroke="#fff" stroke-width="0.8" opacity="0.35"/>
      ${gem}
      ${opts.locked ? '<path d="M10 30 30 10" stroke="#ff6b7a" stroke-width="1.2" opacity="0.7"/>' : ''}
    </svg>`;
  }

  const SET_TONES = Object.freeze({
    overlord: '#ffd166', demon: '#ff4d6a', star: '#8ab4ff', mortal: '#c084fc', echo: '#5fe6d0',
    covenant: '#ffd166', hope: '#ffe6a8', echo_fashion: '#5fe6d0'
  });

  /** 神器部件图标：按 id 名称推断部位造型，按 set 取专属配色。 */
  function artifact(id, owned, set) {
    const name = String(id || '');
    let kind = 'artifact';
    if (/blade|刃|scythe|sword/.test(name)) kind = 'sword';
    else if (/crown|冠|helm/.test(name)) kind = 'helm';
    else if (/armor|甲/.test(name)) kind = 'armor';
    else if (/boots|靴/.test(name)) kind = 'boots';
    else if (/bracelet|镯|bracer/.test(name)) kind = 'bracer';
    else if (/core|心|核/.test(name)) kind = 'charm';
    const color = SET_TONES[set] || (name.indexOf('demon') >= 0 ? '#ff4d6a'
      : name.indexOf('star') >= 0 ? '#8ab4ff' : name.indexOf('mortal') >= 0 ? '#c084fc'
        : name.indexOf('echo') >= 0 ? '#5fe6d0' : '#ffd166');
    return gear(kind, color, { active: owned !== false });
  }

  /** 套装徽章：已激活时高亮，未激活时压暗。 */
  function crest(set, active) {
    return `<span class="set-crest${active ? ' on' : ''}">${gear('medal', SET_TONES[set] || '#ffd166', { active })}</span>`;
  }
  function skill(id) { return svg(SKILL_ICONS[id] || 'skill'); }
  function mount(scope) {
    if (!scope || !scope.querySelectorAll) return;
    for (const el of scope.querySelectorAll('[data-icon]')) el.innerHTML = svg(el.dataset.icon);
  }
  LG.icons = Object.freeze({ svg, skill, mount, gear, artifact, crest, tone, SET_TONES });
}(typeof self !== 'undefined' ? self : this));
