/**
 * 联机大厅 UI（Batch 0 / T-B0-6）。
 *
 * 纪律（§14 铁律 3）：
 *  - 全部样式在 `renderer/pvp/pvp-ui.css`（CSP `style-src 'self'`），**禁止 `style="…"` 属性与 `<style>` 块**；
 *  - 所有文本节点用 `textContent`，**禁止 `innerHTML`**；
 *  - 渲染层零网络调用：只通过 `window.buddyAPI` 白名单方法与主进程通信。
 */

import { createPvpClient, CONNECTION_STATES } from './pvp-client.js';

/** 联机支持的游戏与模式（与主进程 `main/pvp-protocol.js` 的 MODES 镜像）。 */
export const GAME_OPTIONS = Object.freeze([
  Object.freeze({ id: 'xiangqi', name: '中国象棋', modes: Object.freeze(['duel']) }),
  Object.freeze({ id: 'gomoku', name: '五子棋', modes: Object.freeze(['duel']) }),
  Object.freeze({ id: 'snake', name: '贪吃蛇大作战', modes: Object.freeze(['duel', 'scoreRush', 'shrink', 'coop']) }),
  Object.freeze({ id: 'thunder', name: '雷霆战机', modes: Object.freeze(['endless']) }),
  Object.freeze({ id: 'dungeon', name: '地牢探险', modes: Object.freeze(['coop']) })
]);

/** 模式中文名。 */
export const MODE_NAMES = Object.freeze({
  duel: '双人对决',
  scoreRush: '抢分赛',
  shrink: '缩圈生存',
  coop: '双人合作',
  endless: '无尽积分'
});

/**
 * 未配置中转时的可操作引导（§2.4 / K-07）：需与 ERR_MESSAGES.E_PVP_NO_SERVER 逐字一致。
 * 两条跨网路径：Tailscale/ZeroTier 虚拟局域网直连（填 100.x 主机地址）或自建 wss 中转。
 */
export const NO_RELAY_HINT = '未配置中转服务器 · 可用 Tailscale/ZeroTier 组虚拟局域网后填写主机地址（支持 100.x 内网地址）';

/** 局域网面板内的虚拟局域网提示，与自建中转形成清晰的两条路径。 */
export const LAN_VPN_HINT = '跨网也可直接用 Tailscale/ZeroTier 组虚拟局域网，在「主机地址」填对方的 100.x 地址直连。';

/** `pvp.hazardsSync=false` 时的提示（§12.2 / K-20，与主进程 HAZARDS_OFF_MESSAGE 逐字一致）。 */
export const HAZARDS_OFF_HINT = '危险物同步未启用，地牢合作不可用';

/** 首次联机的防火墙提示（§3.7）。 */
export const FIREWALL_HINT = '首次联机可能弹出 Windows 防火墙提示，请勾选「专用网络」并允许访问，否则对方无法加入。';

/**
 * 创建元素辅助（只用 createElement + textContent）。
 * @param {string} tag 标签
 * @param {string} [className] class
 * @param {string} [text] 文本
 * @returns {HTMLElement} 元素
 */
export function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

/**
 * 挂载联机大厅。
 *
 * @param {HTMLElement} root 容器
 * @param {{client?: object, gameId?: string}} [options] 选项
 * @returns {{destroy: function, client: object}} 句柄
 */
export function mountLobby(root, options = {}) {
  const client = options.client || createPvpClient();
  const doc = root.ownerDocument || document;

  root.textContent = '';
  root.classList.add('pvp-root');

  const panel = el('section', 'pvp-panel');
  panel.setAttribute('aria-label', '联机对战大厅');
  root.appendChild(panel);

  const title = el('h2', 'pvp-title', '联机对战');
  panel.appendChild(title);

  const note = el('p', 'pvp-note', FIREWALL_HINT);
  panel.appendChild(note);

  // ── 状态条 ──
  const status = el('div', 'pvp-status');
  status.setAttribute('role', 'status');
  const statusText = el('span', 'pvp-status-text', CONNECTION_STATES.idle);
  status.appendChild(statusText);
  const statusCode = el('span', 'pvp-status-code', '');
  status.appendChild(statusCode);
  panel.appendChild(status);

  // ── 昵称 ──
  const nickRow = el('div', 'pvp-row');
  nickRow.appendChild(el('label', 'pvp-label', '昵称'));
  const nickInput = el('input', 'pvp-input');
  nickInput.type = 'text';
  nickInput.maxLength = 12;
  nickInput.placeholder = '1-12 位中文/字母/数字/下划线';
  nickInput.setAttribute('aria-label', '昵称');
  nickRow.appendChild(nickInput);
  panel.appendChild(nickRow);

  // ── 连接方式 ──
  const viaRow = el('div', 'pvp-row');
  viaRow.appendChild(el('span', 'pvp-label', '连接方式'));
  const lanRadio = el('input', 'pvp-radio');
  lanRadio.type = 'radio';
  lanRadio.name = 'pvp-via';
  lanRadio.value = 'lan';
  lanRadio.checked = true;
  const lanLabel = el('label', 'pvp-radio-label', '局域网');
  lanLabel.prepend(lanRadio);
  viaRow.appendChild(lanLabel);

  const relayRadio = el('input', 'pvp-radio');
  relayRadio.type = 'radio';
  relayRadio.name = 'pvp-via';
  relayRadio.value = 'relay';
  const relayLabel = el('label', 'pvp-radio-label', '互联网');
  relayLabel.prepend(relayRadio);
  viaRow.appendChild(relayLabel);
  panel.appendChild(viaRow);

  const relayHint = el('p', 'pvp-hint', '');
  panel.appendChild(relayHint);

  // ── 游戏与模式 ──
  const gameRow = el('div', 'pvp-row');
  gameRow.appendChild(el('label', 'pvp-label', '游戏'));
  const gameSelect = el('select', 'pvp-select');
  gameSelect.setAttribute('aria-label', '游戏');
  /** @type {HTMLOptionElement|null} 地牢选项（hazardsSync 关闭时置灰） */
  let dungeonOption = null;
  for (const game of GAME_OPTIONS) {
    const option = el('option', '', game.name);
    option.value = game.id;
    if (game.id === 'dungeon') dungeonOption = option;
    gameSelect.appendChild(option);
  }
  if (options.gameId) gameSelect.value = options.gameId;
  gameRow.appendChild(gameSelect);

  const modeSelect = el('select', 'pvp-select');
  modeSelect.setAttribute('aria-label', '模式');
  gameRow.appendChild(modeSelect);
  panel.appendChild(gameRow);

  const hazardsHint = el('p', 'pvp-hint', '');
  panel.appendChild(hazardsHint);

  // ── 棋类房间参数（Batch 1 / PRD §4.1 §4.2） ──
  const paramsRow = el('div', 'pvp-row');
  paramsRow.appendChild(el('label', 'pvp-label', '先手'));
  const firstMoveSelect = el('select', 'pvp-select');
  firstMoveSelect.setAttribute('aria-label', '先手');
  for (const [value, text] of [['random', '随机'], ['host', '房主先手']]) {
    const option = el('option', '', text);
    option.value = value;
    firstMoveSelect.appendChild(option);
  }
  paramsRow.appendChild(firstMoveSelect);

  paramsRow.appendChild(el('label', 'pvp-label', '每步限时'));
  const stepLimitSelect = el('select', 'pvp-select');
  stepLimitSelect.setAttribute('aria-label', '每步限时');
  for (const [value, text] of [['60', '60 秒'], ['30', '30 秒'], ['0', '不限']]) {
    const option = el('option', '', text);
    option.value = value;
    stepLimitSelect.appendChild(option);
  }
  paramsRow.appendChild(stepLimitSelect);
  panel.appendChild(paramsRow);

  /** 棋类才显示房间参数行；其它游戏由主进程 `validateParams` 补默认值。 */
  function syncParamsRow() {
    const game = gameSelect.value;
    paramsRow.hidden = game !== 'xiangqi' && game !== 'gomoku';
  }
  syncParamsRow();

  /**
   * 按选中游戏刷新模式下拉。
   */
  function syncModes() {
    const game = GAME_OPTIONS.find((item) => item.id === gameSelect.value) || GAME_OPTIONS[0];
    modeSelect.textContent = '';
    for (const mode of game.modes) {
      const option = el('option', '', MODE_NAMES[mode] || mode);
      option.value = mode;
      modeSelect.appendChild(option);
    }
    syncParamsRow();
  }
  syncModes();
  gameSelect.addEventListener('change', syncModes);

  // ── 建房 ──
  const hostRow = el('div', 'pvp-row');
  const hostBtn = el('button', 'pvp-btn pvp-btn-primary', '创建房间');
  hostBtn.type = 'button';
  hostRow.appendChild(hostBtn);
  const roomCodeBox = el('span', 'pvp-roomcode', '');
  hostRow.appendChild(roomCodeBox);
  const copyBtn = el('button', 'pvp-btn', '复制房间码');
  copyBtn.type = 'button';
  copyBtn.disabled = true;
  hostRow.appendChild(copyBtn);
  panel.appendChild(hostRow);

  // ── 局域网：扫描 + 手动 IP ──
  const lanBox = el('div', 'pvp-box');
  lanBox.appendChild(el('h3', 'pvp-subtitle', '局域网'));
  const scanRow = el('div', 'pvp-row');
  const scanBtn = el('button', 'pvp-btn', '扫描房间');
  scanBtn.type = 'button';
  scanRow.appendChild(scanBtn);
  const scanHint = el('span', 'pvp-hint', '');
  scanRow.appendChild(scanHint);
  lanBox.appendChild(scanRow);

  const list = el('ul', 'pvp-list');
  list.setAttribute('aria-label', '发现的房间');
  lanBox.appendChild(list);

  const manualRow = el('div', 'pvp-row');
  manualRow.appendChild(el('label', 'pvp-label', '主机地址'));
  const hostInput = el('input', 'pvp-input');
  hostInput.type = 'text';
  hostInput.placeholder = '192.168.1.5 / 100.x.x.x（可带 :45731）';
  hostInput.setAttribute('aria-label', '主机地址');
  manualRow.appendChild(hostInput);
  const joinLanBtn = el('button', 'pvp-btn', '加入');
  joinLanBtn.type = 'button';
  manualRow.appendChild(joinLanBtn);
  lanBox.appendChild(manualRow);
  lanBox.appendChild(el('p', 'pvp-hint', LAN_VPN_HINT));
  panel.appendChild(lanBox);

  // ── 互联网：自建中转服务器房间码（与上面的虚拟局域网直连是两条独立路径） ──
  const relayBox = el('div', 'pvp-box');
  relayBox.appendChild(el('h3', 'pvp-subtitle', '互联网（自建中转服务器）'));
  const relayRow = el('div', 'pvp-row');
  relayRow.appendChild(el('label', 'pvp-label', '房间码'));
  const codeInput = el('input', 'pvp-input');
  codeInput.type = 'text';
  codeInput.maxLength = 6;
  codeInput.placeholder = '6 位房间码';
  codeInput.setAttribute('aria-label', '房间码');
  relayRow.appendChild(codeInput);
  const joinRelayBtn = el('button', 'pvp-btn', '加入');
  joinRelayBtn.type = 'button';
  relayRow.appendChild(joinRelayBtn);
  relayBox.appendChild(relayRow);
  panel.appendChild(relayBox);

  // ── 离开 ──
  const footRow = el('div', 'pvp-row');
  const leaveBtn = el('button', 'pvp-btn pvp-btn-danger', '离开房间');
  leaveBtn.type = 'button';
  leaveBtn.disabled = true;
  footRow.appendChild(leaveBtn);
  panel.appendChild(footRow);

  const errorBox = el('p', 'pvp-error', '');
  errorBox.setAttribute('role', 'alert');
  panel.appendChild(errorBox);

  /** @type {object|null} */
  let config = null;

  /**
   * 统一错误展示。
   * @param {object} error 错误对象
   */
  function showError(error) {
    if (!error) {
      errorBox.textContent = '';
      return;
    }
    errorBox.textContent = error.message || error.code || '操作失败';
    statusCode.textContent = error.code || '';
  }

  /**
   * 应用配置：未配置中转时互联网选项置灰 + 原文提示。
   * @param {object} data 配置
   */
  function applyConfig(data) {
    config = data;
    const hasRelay = Boolean(data && data.hasRelay);
    const wsOk = Boolean(data && data.wsAvailable);
    // §12.2 K-20：hazardsSync 关闭 → 地牢合作不可用（置灰 + 明确提示），不降级为"弹幕不同步"。
    const hazardsOff = Boolean(data && data.flags && data.flags.hazardsSync === false);
    if (dungeonOption) dungeonOption.disabled = hazardsOff;
    hazardsHint.textContent = hazardsOff ? HAZARDS_OFF_HINT : '';
    if (hazardsOff && gameSelect.value === 'dungeon') {
      gameSelect.value = GAME_OPTIONS[0].id;
      syncModes();
    }
    relayRadio.disabled = !hasRelay;
    joinRelayBtn.disabled = !hasRelay;
    codeInput.disabled = !hasRelay;
    relayHint.textContent = hasRelay ? '' : NO_RELAY_HINT;
    if (!hasRelay && relayRadio.checked) {
      relayRadio.checked = false;
      lanRadio.checked = true;
    }
    if (!wsOk) {
      hostBtn.disabled = true;
      scanBtn.disabled = true;
      joinLanBtn.disabled = true;
      errorBox.textContent = '联机模块不可用（缺少依赖）';
      statusCode.textContent = 'E_PVP_NO_WS';
    } else {
      hostBtn.disabled = false;
      scanBtn.disabled = false;
      joinLanBtn.disabled = false;
    }
    if (data && typeof data.nickname === 'string' && data.nickname && !nickInput.value) {
      nickInput.value = data.nickname;
    }
  }

  /** @returns {string} 当前昵称 */
  function currentNick() {
    return nickInput.value.trim();
  }

  // ── 事件接线 ──
  const off = client.on((evt) => {
    if (evt.type === 'state') {
      statusText.textContent = evt.label || CONNECTION_STATES.idle;
      if (evt.reason) statusCode.textContent = evt.reason;
      if (evt.room && evt.room.code) {
        roomCodeBox.textContent = evt.room.code;
        copyBtn.disabled = false;
      }
      leaveBtn.disabled = evt.state === 'idle' || evt.state === 'failed';
      if (evt.state === 'failed') {
        showError({ code: evt.reason || '', message: evt.message || CONNECTION_STATES.failed });
      }
      return;
    }
    if (evt.type === 'error') {
      showError({ code: evt.reason || '', message: evt.message || '' });
      return;
    }
    if (evt.type === 'closed') {
      statusText.textContent = CONNECTION_STATES.idle;
      roomCodeBox.textContent = '';
      copyBtn.disabled = true;
      leaveBtn.disabled = true;
    }
  });

  hostBtn.addEventListener('click', async () => {
    showError(null);
    hostBtn.disabled = true;
    const game = gameSelect.value;
    // 棋类房间参数（PRD §4.1 §4.2）：先手 + 每步限时；由主进程 `validateParams` 收敛并补默认值。
    const params = game === 'xiangqi' || game === 'gomoku'
      ? { firstMove: firstMoveSelect.value, timeLimitSec: Number(stepLimitSelect.value) }
      : {};
    const result = await client.hostStart({
      game,
      mode: modeSelect.value,
      nick: currentNick(),
      params
    });
    hostBtn.disabled = false;
    if (!result.ok) {
      showError(result.error);
      return;
    }
    roomCodeBox.textContent = result.data.roomCode;
    copyBtn.disabled = false;
    leaveBtn.disabled = false;
    statusText.textContent = CONNECTION_STATES.waiting;
  });

  copyBtn.addEventListener('click', async () => {
    const code = roomCodeBox.textContent;
    if (!code) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(code);
        scanHint.textContent = '房间码已复制';
      }
    } catch {
      scanHint.textContent = '复制失败，请手动选择房间码';
    }
  });

  scanBtn.addEventListener('click', async () => {
    showError(null);
    scanBtn.disabled = true;
    scanHint.textContent = '正在扫描…';
    const result = await client.discover(1500);
    scanBtn.disabled = false;
    list.textContent = '';
    if (!result.ok) {
      scanHint.textContent = '';
      showError(result.error);
      return;
    }
    const rooms = Array.isArray(result.data.rooms) ? result.data.rooms : [];
    if (result.data.degraded) {
      scanHint.textContent = '自动发现不可用，请手动输入主机地址';
    } else {
      scanHint.textContent = rooms.length ? `发现 ${rooms.length} 个房间` : '未发现房间';
    }
    for (const room of rooms) {
      const item = el('li', 'pvp-list-item');
      const text = el('span', 'pvp-list-text', `${room.nick} · ${room.game} · ${room.code}`);
      item.appendChild(text);
      const btn = el('button', 'pvp-btn', '加入');
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        showError(null);
        const joined = await client.join({
          via: 'lan', host: room.host, port: room.port, roomCode: room.code, nick: currentNick()
        });
        if (!joined.ok) showError(joined.error);
      });
      item.appendChild(btn);
      list.appendChild(item);
    }
  });

  joinLanBtn.addEventListener('click', async () => {
    showError(null);
    const result = await client.join({ via: 'lan', host: hostInput.value.trim(), nick: currentNick() });
    if (!result.ok) showError(result.error);
  });

  joinRelayBtn.addEventListener('click', async () => {
    showError(null);
    const result = await client.join({
      via: 'relay', roomCode: codeInput.value.trim().toUpperCase(), nick: currentNick()
    });
    if (!result.ok) showError(result.error);
  });

  leaveBtn.addEventListener('click', async () => {
    await client.leave('quit');
    roomCodeBox.textContent = '';
    copyBtn.disabled = true;
    leaveBtn.disabled = true;
  });

  // 初次加载配置
  client.configGet().then((result) => {
    if (result.ok) applyConfig(result.data);
    else showError(result.error);
  });

  return {
    client,
    destroy() {
      off();
      root.textContent = '';
      root.classList.remove('pvp-root');
    },
    /** @returns {object|null} 当前配置快照 */
    getConfig: () => config
  };
}

/**
 * 挂载联机入口卡片（陪伴中心 / 游戏标题页复用）。
 * `pvp.enabled === false` 时**不创建任何节点**（单机零感知）。
 *
 * @param {HTMLElement} root 容器
 * @param {{client?: object, gameId?: string}} [options] 选项
 * @returns {Promise<{mounted: boolean, destroy: function, handle?: object}>} 结果
 */
/**
 * 判定联机是否可用（`pvp.enabled` feature flag，§12.2）。
 *
 * 各入口（陪伴中心卡片、棋类页面内的「单机 / 联机」开关）统一走这个判定：
 * 关闭时**不创建任何联机 DOM 节点、不订阅 PVP_EVENT、零 socket**。
 *
 * @param {object} [client] 联机客户端（缺省新建）
 * @returns {Promise<boolean>} 是否可用
 */
export async function isPvpEnabled(client) {
  const probe = client || createPvpClient();
  const result = await probe.configGet();
  if (!result.ok) return false;
  return !(result.data && result.data.enabled === false);
}

export async function mountPvpEntry(root, options = {}) {
  const client = options.client || createPvpClient();
  const result = await client.configGet();
  if (!result.ok) return { mounted: false, destroy: () => {} };
  if (result.data && result.data.enabled === false) return { mounted: false, destroy: () => {} };
  const handle = mountLobby(root, { ...options, client });
  return { mounted: true, destroy: handle.destroy, handle };
}
