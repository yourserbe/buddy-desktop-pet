'use strict';

/**
 * XML 文本处理小工具。只覆盖 OOXML 解析所需的最小集合，不追求通用性。
 *
 * 顺序约束（踩过坑）：解码实体必须在剥离标签之前完成。否则「&lt;b&gt;」会先被当成
 * 标签剥掉，或剥完再解码又冒出新的尖括号，两种情况都会污染正文。
 */

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0'
});

/**
 * 解码 XML 实体（命名实体 + 十进制/十六进制字符引用）。
 * @param {string} text 含实体的文本
 * @returns {string} 解码结果
 */
function decodeEntities(text) {
  return String(text == null ? '' : text).replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g,
    (whole, body) => {
      if (body[0] === '#') {
        const code = body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
        if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
        try {
          return String.fromCodePoint(code);
        } catch {
          return whole;
        }
      }
      const named = NAMED_ENTITIES[body];
      return named === undefined ? whole : named;
    }
  );
}

/**
 * 转义为可安全放入 XML 文本节点的字符串。
 * @param {string} text 原文
 * @returns {string} 转义结果
 */
function escapeXml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * 提取所有指定标签的文本并拼接。
 * @param {string} xml XML 片段
 * @param {string} tag 标签名（不含尖括号，可带命名空间前缀）
 * @returns {string} 拼接后的纯文本
 */
function textOfTag(xml, tag) {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  let out = '';
  for (const match of String(xml || '').matchAll(pattern)) {
    out += decodeEntities(match[1].replace(/<[^>]*>/g, ''));
  }
  return out;
}

/**
 * 去掉所有标签，仅保留文本（实体先解码，见文件头的顺序说明）。
 * @param {string} xml XML 片段
 * @returns {string} 纯文本
 */
function stripTags(xml) {
  return decodeEntities(String(xml || '').replace(/<[^>]*>/g, ''));
}

/** XML 1.0 不允许的控制字符，写入前必须清掉，否则 Word/Excel 打不开。 */
const INVALID_XML_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

/**
 * 清洗文本中的非法 XML 字符。
 * @param {string} text 原文
 * @returns {string} 可安全写入 XML 的文本
 */
function sanitize(text) {
  return String(text == null ? '' : text).replace(INVALID_XML_CHARS, '');
}

module.exports = {
  decodeEntities,
  escapeXml,
  textOfTag,
  stripTags,
  sanitize
};
