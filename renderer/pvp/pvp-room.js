/**
 * 房间等待页（Batch 0 / T-B0-6）。
 *
 * 职责：房间码 / 成员 / 准备 / 开始 / 表情 / 离开。
 * 纪律：外部 CSS、只用 `textContent`、禁止 `innerHTML` 与 `style="…"`。
 */

import { EMOTES, isValidEmoteId } from './emotes.js';
import { el } from './pvp-lobby.js';
import { decideHostSide } from './board-session.mjs';

/** 表情发送最小间隔（与主进程速率限制一致：每人每 3 秒 ≤ 1 条）。 */
export const EMOTE_MIN_INTERVAL_MS = 3000;

/**
 * 挂载房间等待页。
 *
 * @param {HTMLElement} root 容器
 * @param {{client: object, role: 'host'|'guest'}} options 选项
 * @returns {{destroy: function}} 句柄
 */
export function mountRoom(root, options) {
  const client = options.client;
  const role = options.role === 'guest' ? 'guest' : 'host';

  root.textContent = '';
  root.classList.add('pvp-room');

  const panel = el('section', 'pvp-panel');
  panel.setAttribute('aria-label', '联机房间');
  root.appendChild(panel);

  panel.appendChild(el('h2', 'pvp-title', '联机房间'));

  const codeRow = el('div', 'pvp-row');
  codeRow.appendChild(el('span', 'pvp-label', '房间码'));
  const codeText = el('span', 'pvp-roomcode', '');
  codeRow.appendChild(codeText);
  panel.appendChild(codeRow);

  const infoRow = el('div', 'pvp-row');
  infoRow.appendChild(el('span', 'pvp-label', '对局'));
  const infoText = el('span', 'pvp-info', '');
  infoRow.appendChild(infoText);
  panel.appendChild(infoRow);

  const memberRow = el('div', 'pvp-row');
  memberRow.appendChild(el('span', 'pvp-label', '成员'));
  const memberText = el('span', 'pvp-member', '');
  memberRow.appendChild(memberText);
  panel.appendChild(memberRow);

  const status = el('div', 'pvp-status');
  status.setAttribute('role', 'status');
  const statusText = el('span', 'pvp-status-text', '');
  status.appendChild(statusText);
  panel.appendChild(status);

  // ── 表情 ──
  const emoteRow = el('div', 'pvp-row pvp-emote-row');
  emoteRow.appendChild(el('span', 'pvp-label', '表情'));
  let lastEmoteAt = 0;
  for (let id = 0; id < EMOTES.length; id += 1) {
    const btn = el('button', 'pvp-emote', EMOTES[id]);
    btn.type = 'button';
    btn.setAttribute('aria-label', `表情 ${id}`);
    const emoteId = id;
    btn.addEventListener('click', async () => {
      const now = Date.now();
      if (now - lastEmoteAt < EMOTE_MIN_INTERVAL_MS) return;
      if (!isValidEmoteId(emoteId)) return;
      lastEmoteAt = now;
      await client.send('emote', { id: emoteId });
    });
    emoteRow.appendChild(btn);
  }
  panel.appendChild(emoteRow);

  const bubble = el('div', 'pvp-bubble', '');
  panel.appendChild(bubble);

  // ── 操作 ──
  const actionRow = el('div', 'pvp-row');
  const readyBtn = el('button', 'pvp-btn', '准备');
  readyBtn.type = 'button';
  actionRow.appendChild(readyBtn);
  const startBtn = el('button', 'pvp-btn pvp-btn-primary', '开始对局');
  startBtn.type = 'button';
  startBtn.disabled = role !== 'host';
  actionRow.appendChild(startBtn);
  const leaveBtn = el('button', 'pvp-btn pvp-btn-danger', '离开');
  leaveBtn.type = 'button';
  actionRow.appendChild(leaveBtn);
  panel.appendChild(actionRow);

  const errorBox = el('p', 'pvp-error', '');
  errorBox.setAttribute('role', 'alert');
  panel.appendChild(errorBox);

  let ready = false;
  let room = client.room;

  /**
   * 刷新房间信息。
   */
  function render() {
    room = client.room;
    codeText.textContent = room && room.code ? room.code : '';
    infoText.textContent = room ? `${room.game} · ${room.mode}` : '';
    const host = room && room.hostNick ? room.hostNick : '房主';
    const guest = room && room.guestNick ? room.guestNick : '等待加入…';
    memberText.textContent = `${host} / ${guest}`;
    statusText.textContent = client.label;
  }
  render();

  readyBtn.addEventListener('click', async () => {
    ready = !ready;
    readyBtn.textContent = ready ? '取消准备' : '准备';
    const result = await client.send('ready', { ready });
    if (!result.ok) {
      ready = !ready;
      readyBtn.textContent = ready ? '取消准备' : '准备';
      errorBox.textContent = result.error.message || '操作失败';
    }
  });

  startBtn.addEventListener('click', async () => {
    errorBox.textContent = '';
    const params = room && room.params ? room.params : {};
    // 先手归属只由主机决定一次并随 `start.side` 下发，双端不各自掷骰（否则必然分叉）。
    // `firstMove` 缺省按 PRD 默认「随机」处理。
    const side = decideHostSide(params.firstMove);
    const result = await client.send('start', {
      startAt: Date.now() + 1500,
      params,
      side
    });
    if (!result.ok) errorBox.textContent = result.error.message || '无法开始';
  });

  leaveBtn.addEventListener('click', async () => {
    await client.leave('quit');
  });

  const off = client.on((evt) => {
    if (evt.type === 'state') {
      render();
      return;
    }
    if (evt.type === 'error') {
      errorBox.textContent = evt.message || evt.reason || '操作失败';
      return;
    }
    if (evt.type === 'msg' && evt.env && evt.env.t === 'emote') {
      // 表情只渲染 emoji，用 textContent。
      bubble.textContent = EMOTES[evt.env.d.id] || '';
    }
  });

  return {
    destroy() {
      off();
      root.textContent = '';
      root.classList.remove('pvp-room');
    }
  };
}
