'use strict';

/**
 * 地牢合作凭证（Batch 0 / T-B0-4，Ed25519 非对称签名）。
 *
 * 威胁模型（§0.6 / §5.5）：
 *  - 主机建房时生成**临时** Ed25519 密钥对，私钥**永不离开主机主进程**；
 *  - 公钥经 `helloAck.hostPubKey` 交给客机主进程并 pin（仅内存）；
 *  - 凭证**全程不进渲染层**：主机渲染层只发 `coopSettle` 请求，客机渲染层只发 `coopFinishRun` 信号；
 *  - 客机主进程验签 + 防重放 + 有效期后，才调用自己的 `finishRun`。
 *
 * 纪律：纯 Node + `node:crypto`，顶层不 require('electron')，crypto 可注入。
 */

const { fnv1a32, validateCredShape } = require('./pvp-protocol');

/** 凭证字段固定顺序（canonicalize 依赖此顺序）。 */
const CRED_FIELDS = Object.freeze([
  'roomCode', 'mapId', 'hostKills', 'guestKills', 'rooms', 'chests',
  'bossKilled', 'cleared', 'ts', 'nonce'
]);
/** 凭证有效期：10 分钟。 */
const CRED_TTL_MS = 10 * 60 * 1000;
/** 两端时钟容差：±60s（Q-H）。 */
const CRED_CLOCK_SKEW_MS = 60 * 1000;
/** 字段上限（与 main/dungeon.js 的既有夹取一致，凭证侧先拦一层）。 */
const MAX_KILLS = 200;
const MAX_ROOMS = 20;
const MAX_CHESTS = 20;

/**
 * 取默认 crypto 模块（惰性，便于测试注入）。
 * @returns {object} node:crypto
 */
function defaultCrypto() {
  // eslint-disable-next-line global-require
  return require('node:crypto');
}

/**
 * 生成主机临时密钥对。
 * @param {object} [crypto] crypto 模块
 * @returns {{publicKey: object, privateKey: object, publicKeyB64: string}} 密钥对与 base64url 公钥
 */
function generateKeyPair(crypto = defaultCrypto()) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return { publicKey, privateKey, publicKeyB64: Buffer.from(der).toString('base64url') };
}

/**
 * 导入 base64url（spki/der）公钥。
 * @param {string} b64 base64url 公钥
 * @param {object} [crypto] crypto 模块
 * @returns {object|null} KeyObject；非法返回 null
 */
function importPublicKey(b64, crypto = defaultCrypto()) {
  if (typeof b64 !== 'string' || !b64) return null;
  try {
    return crypto.createPublicKey({
      key: Buffer.from(b64, 'base64url'),
      format: 'der',
      type: 'spki'
    });
  } catch {
    return null;
  }
}

/**
 * 规范化：固定字段顺序 + JSON.stringify（签名与验签的唯一字节序列）。
 * @param {object} fields 凭证字段（不含 sig）
 * @returns {string} 规范化字符串
 */
function canonicalize(fields) {
  const ordered = {};
  for (const key of CRED_FIELDS) ordered[key] = fields[key];
  return JSON.stringify(ordered);
}

/**
 * 签发凭证（主机主进程）。
 * @param {object} privateKey 主机私钥 KeyObject
 * @param {object} fields 凭证字段
 * @param {object} [crypto] crypto 模块
 * @returns {object} 含 sig 的完整凭证
 */
function issue(privateKey, fields, crypto = defaultCrypto()) {
  const shape = validateCredShape({ ...fields, sig: 'A'.repeat(86) });
  if (!shape) {
    const error = new Error('对局凭证无效');
    error.code = 'E_PVP_CRED_INVALID';
    throw error;
  }
  const clean = {};
  for (const key of CRED_FIELDS) clean[key] = shape[key];
  const sig = crypto.sign(null, Buffer.from(canonicalize(clean), 'utf8'), privateKey);
  return { ...clean, sig: Buffer.from(sig).toString('base64url') };
}

/**
 * 凭证唯一 id（用于日志与去重，不含房间码明文）。
 * @param {object} cred 凭证
 * @returns {string} 8 位十六进制
 */
function credentialId(cred) {
  const fields = {};
  for (const key of CRED_FIELDS) fields[key] = cred[key];
  return fnv1a32(canonicalize(fields) + String(cred.sig || ''));
}

/**
 * 验签（客机主进程）。
 *
 * @param {object} publicKey 握手时 pin 的主机公钥 KeyObject
 * @param {object} cred 凭证
 * @param {{now?: () => number, usedNonces?: Set<string>, mapIds?: string[], consume?: boolean, crypto?: object}} [opts] 选项
 * @returns {{ok: true}|{ok: false, code: string}} 结果
 */
function verify(publicKey, cred, opts = {}) {
  const crypto = opts.crypto || defaultCrypto();
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const invalid = { ok: false, code: 'E_PVP_CRED_INVALID' };

  const shape = validateCredShape(cred);
  if (!shape) return invalid;
  if (!publicKey) return invalid;

  // 字段上限二次护栏（签名通过前先拦明显越界值，避免无谓的密码学运算）。
  if (shape.hostKills > MAX_KILLS || shape.guestKills > MAX_KILLS) return invalid;
  if (shape.rooms > MAX_ROOMS || shape.chests > MAX_CHESTS) return invalid;
  if (Array.isArray(opts.mapIds) && !opts.mapIds.includes(shape.mapId)) return invalid;

  let sigOk = false;
  try {
    sigOk = crypto.verify(
      null,
      Buffer.from(canonicalize(shape), 'utf8'),
      publicKey,
      Buffer.from(shape.sig, 'base64url')
    );
  } catch {
    sigOk = false;
  }
  if (!sigOk) return invalid;

  // 有效期：接受 [now - TTL - 容差, now + 容差]。
  if (now - shape.ts > CRED_TTL_MS + CRED_CLOCK_SKEW_MS) {
    return { ok: false, code: 'E_PVP_CRED_EXPIRED' };
  }
  if (shape.ts - now > CRED_CLOCK_SKEW_MS) {
    return { ok: false, code: 'E_PVP_CRED_EXPIRED' };
  }

  // 防重放：nonce 仅内存，不落盘。
  const used = opts.usedNonces;
  if (used instanceof Set) {
    if (used.has(shape.nonce)) return { ok: false, code: 'E_PVP_CRED_REPLAY' };
    if (opts.consume) used.add(shape.nonce);
  }

  return { ok: true };
}

module.exports = {
  CRED_FIELDS,
  CRED_TTL_MS,
  CRED_CLOCK_SKEW_MS,
  MAX_KILLS,
  MAX_ROOMS,
  MAX_CHESTS,
  generateKeyPair,
  importPublicKey,
  canonicalize,
  issue,
  verify,
  credentialId
};
