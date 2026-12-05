'use strict';

/**
 * PDF 文本提取（只读，尽力而为）。
 *
 * 做法：扫描所有 `stream … endstream`，尝试 zlib 解压（PDF 绝大多数内容流是
 * FlateDecode），再从内容流里抠出 Tj / TJ / ' / " 四种文本操作符的字符串。
 *
 * 能力边界（必须如实告知用户，不能假装成功）：
 *  - 只处理未加密、未使用自定义 CID 编码的 PDF；
 *  - 中文 PDF 常带 ToUnicode 映射表，这里不做完整映射，可能出现乱码或空白；
 *  - 图片型（扫描件）PDF 没有任何可提取文本。
 * 因此返回值带 confidence 与 hint，渲染层据此提示用户「改成贴文本」。
 */

const zlib = require('node:zlib');

/**
 * 解码 PDF 字符串字面量的转义序列。
 * @param {string} raw 括号内的原始内容
 * @returns {string} 解码文本
 */
function decodePdfString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i];
    if (char !== '\\') {
      out += char;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    if (next === 'n') { out += '\n'; i += 1; continue; }
    if (next === 'r') { out += '\r'; i += 1; continue; }
    if (next === 't') { out += '\t'; i += 1; continue; }
    if (next === 'b') { out += '\b'; i += 1; continue; }
    if (next === 'f') { out += '\f'; i += 1; continue; }
    if (next === '(' || next === ')' || next === '\\') { out += next; i += 1; continue; }
    if (/[0-7]/.test(next)) {
      const octal = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/);
      if (octal) {
        out += String.fromCharCode(parseInt(octal[0], 8));
        i += octal[0].length;
        continue;
      }
    }
    // 未知转义：保留反斜杠后的字符本身。
    out += next;
    i += 1;
  }
  return out;
}

/**
 * 从一段内容流里提取文本。
 * @param {string} content 解压后的内容流（latin1 字符串）
 * @returns {string} 提取到的文本
 */
function extractFromContentStream(content) {
  const pieces = [];
  const pattern = /\((?:[^()\\]|\\.)*\)|<[0-9A-Fa-f\s]+>/g;
  for (const match of content.matchAll(pattern)) {
    const token = match[0];
    if (token.startsWith('<')) {
      const hex = token.slice(1, -1).replace(/\s+/g, '');
      if (hex.length % 2 !== 0 || hex.length === 0) continue;
      let text = '';
      for (let i = 0; i < hex.length; i += 2) {
        text += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
      }
      pieces.push(text);
    } else {
      pieces.push(decodePdfString(token.slice(1, -1)));
    }
  }
  return pieces.join(' ');
}

/**
 * 提取 PDF 文本。
 * @param {Buffer} buffer PDF 二进制
 * @param {object} [options] { maxStreams }
 * @returns {{text: string, confidence: 'high'|'low'|'none', hint: string}} 提取结果
 */
function readPdf(buffer, options = {}) {
  const maxStreams = Number(options.maxStreams) > 0 ? Number(options.maxStreams) : 400;
  const raw = buffer.toString('latin1');
  if (!raw.startsWith('%PDF-')) {
    throw new Error('不是有效的 PDF 文件');
  }
  if (/\/(?:Encrypt)\b/.test(raw)) {
    return { text: '', confidence: 'none', hint: '这个 PDF 已加密，无法读取内容' };
  }

  const chunks = [];
  let count = 0;
  let cursor = 0;
  while (count < maxStreams) {
    const start = raw.indexOf('stream', cursor);
    if (start < 0) break;
    let dataStart = start + 'stream'.length;
    if (raw[dataStart] === '\r') dataStart += 1;
    if (raw[dataStart] === '\n') dataStart += 1;
    const end = raw.indexOf('endstream', dataStart);
    if (end < 0) break;
    const slice = buffer.subarray(dataStart, end);
    cursor = end + 'endstream'.length;
    count += 1;
    try {
      chunks.push(extractFromContentStream(zlib.inflateSync(slice).toString('latin1')));
    } catch {
      // 非 FlateDecode 或本身就是明文，直接用原文尝试。
      if (/[()]\s*Tj|TJ/.test(slice.toString('latin1'))) {
        chunks.push(extractFromContentStream(slice.toString('latin1')));
      }
    }
  }

  const text = chunks.join('\n').replace(/[ \t]{2,}/g, ' ').trim();
  const readable = text.replace(/[\s\p{P}]/gu, '').length;
  if (!readable) {
    return {
      text: '',
      confidence: 'none',
      hint: '没能从这个 PDF 里提取到文字，可能是扫描件或用了特殊字体编码'
    };
  }
  // 可读字符占比低，说明大概率是编码没映射对（中文 PDF 常见）。
  const confidence = readable >= text.length * 0.3 ? 'high' : 'low';
  return {
    text,
    confidence,
    hint: confidence === 'high' ? '' : '提取到的文字可能有乱码，建议直接把内容粘贴给我'
  };
}

module.exports = {
  decodePdfString,
  extractFromContentStream,
  readPdf
};
