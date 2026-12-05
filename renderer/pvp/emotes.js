/**
 * 联机表情白名单（24 个）。
 *
 * 与主进程 `main/pvp-protocol.js` 的 `EMOTE_COUNT = 24` 保持一致：
 * 渲染层只允许发送 0..23 的整数 id，**不传任何文本**（S-09 / §2.3）。
 * 展示时一律用 `textContent`，禁止 `innerHTML`。
 */

/** 24 个表情（id → emoji）。 */
export const EMOTES = Object.freeze([
  '😀', '😄', '😂', '🙂', '😉', '😍',
  '😎', '🤔', '😮', '😢', '😭', '😡',
  '👍', '👎', '👏', '🙌', '🤝', '✌',
  '🔥', '✨', '🎉', '💪', '🍀', '☕'
]);

/** 表情数量（必须与主进程一致）。 */
export const EMOTE_COUNT = EMOTES.length;

/**
 * @param {number} id 表情 id
 * @returns {string} emoji；越界返回空字符串
 */
export function emoteOf(id) {
  return Number.isInteger(id) && id >= 0 && id < EMOTE_COUNT ? EMOTES[id] : '';
}

/**
 * @param {number} id 表情 id
 * @returns {boolean} 是否在白名单内
 */
export function isValidEmoteId(id) {
  return Number.isInteger(id) && id >= 0 && id < EMOTE_COUNT;
}
