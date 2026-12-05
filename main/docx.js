'use strict';

/**
 * docx 读写。docx 是 ZIP 包，正文在 word/document.xml，段落为 <w:p>，文本片段为 <w:t>。
 *
 * 读：按段落聚合所有 <w:t>，把制表符与换行还原成真实字符。
 * 写：逐段落改写正文，但**保留每段的段落样式（pPr）与首个文本片段的字符样式（rPr）**，
 *     这样标题层级、缩进、字体不会因为改稿而全变成正文。
 *     段落里的图片/图形对象会原样搬运到该段末尾，避免改一次文案把插图弄丢。
 */

const zip = require('./zip');
const { decodeEntities, escapeXml, sanitize } = require('./xml');

const DOCUMENT_PATH = 'word/document.xml';

/** 段落切分：非贪婪匹配一个完整的 <w:p>…</w:p>。 */
const PARAGRAPH_PATTERN = /<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
/** 段落属性。 */
const PPR_PATTERN = /<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/;
/** 字符属性。 */
const RPR_PATTERN = /<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/;
/** 含图片/图形对象的文本运行，改写时要保留。 */
const DRAWING_RUN_PATTERN = /<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<(?:w:drawing|w:pict|w:object)\b[\s\S]*?<\/w:r>/g;

/**
 * 从一个段落的 XML 中提取纯文本。
 * @param {string} paragraphXml 段落 XML
 * @returns {string} 段落文本
 */
function paragraphText(paragraphXml) {
  let out = '';
  const pattern = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\s*\/>/g;
  for (const match of String(paragraphXml || '').matchAll(pattern)) {
    if (match[1] !== undefined) out += decodeEntities(match[1]);
    else out += match[2] === 'tab' ? '\t' : '\n';
  }
  return out;
}

/**
 * 读取 docx 全部段落文本。
 * @param {Buffer} buffer docx 二进制
 * @returns {{paragraphs: string[], text: string}} 段落与合并后的全文
 */
function readDocx(buffer) {
  const documentXml = zip.readText(buffer, DOCUMENT_PATH);
  if (!documentXml) throw new Error('不是有效的 docx：缺少 word/document.xml');
  const paragraphs = [];
  for (const match of documentXml.matchAll(PARAGRAPH_PATTERN)) {
    paragraphs.push(paragraphText(match[0]));
  }
  return { paragraphs, text: paragraphs.join('\n') };
}

/**
 * 拆分文档为「头部 + 段落列表 + 尾部（sectPr）」。
 * @param {string} documentXml document.xml 全文
 * @returns {{head: string, paragraphs: string[], tail: string}} 结构
 */
function splitDocument(documentXml) {
  const bodyMatch = documentXml.match(/<w:body>([\s\S]*)<\/w:body>/);
  if (!bodyMatch) throw new Error('docx 结构异常：找不到 <w:body>');
  const inner = bodyMatch[1];
  const headEnd = bodyMatch.index + '<w:body>'.length;
  // 尾部必须从 </w:body> 开始截，否则闭合标签会丢，Word 打开时报文件损坏。
  const tailStart = bodyMatch.index + bodyMatch[0].length - '</w:body>'.length;
  const head = documentXml.slice(0, headEnd);
  const after = documentXml.slice(tailStart);

  // 末尾的节属性必须留在正文最后一个段落之后，否则页面尺寸/页边距会丢失。
  const sectMatch = inner.match(/<w:sectPr\b[\s\S]*?<\/w:sectPr>\s*$/);
  const sectPr = sectMatch ? sectMatch[0] : '';
  const body = sectPr ? inner.slice(0, sectMatch.index) : inner;

  const paragraphs = [];
  let cursor = 0;
  for (const match of body.matchAll(PARAGRAPH_PATTERN)) {
    paragraphs.push(match[0]);
    cursor = match.index + match[0].length;
  }
  // 段落之外的零散内容（极少见）原样保留在尾部之前。
  const leftovers = body.slice(cursor);
  return { head, paragraphs, tail: `${leftovers}${sectPr}${after}` };
}

/**
 * 用一行新文本重建一个段落，继承原段的段落样式与字符样式。
 * @param {string} line 新文本
 * @param {string} templateParagraph 作为样式模板的原段落
 * @returns {string} 新段落 XML
 */
function buildParagraph(line, templateParagraph) {
  const source = templateParagraph || '';
  const pPr = (source.match(PPR_PATTERN) || [''])[0];
  const rPr = (source.match(RPR_PATTERN) || [''])[0];
  const drawings = [...source.matchAll(DRAWING_RUN_PATTERN)].map((item) => item[0]).join('');
  const safe = escapeXml(sanitize(line));
  const run = `<w:r>${rPr}<w:t xml:space="preserve">${safe}</w:t></w:r>`;
  return `<w:p>${pPr}${run}${drawings}</w:p>`;
}

/**
 * 把 docx 正文改写为给定段落列表。
 *
 * 段落数量不一致时：多出的新段落沿用末尾段落的样式，原文档多余的段落被删除。
 * 这是「按新内容重排」的语义，和用户在面板里看到的 diff 一致。
 *
 * @param {Buffer} buffer 原 docx
 * @param {string[]} lines 新段落列表
 * @returns {Buffer} 新 docx
 */
function writeDocx(buffer, lines) {
  const documentXml = zip.readText(buffer, DOCUMENT_PATH);
  if (!documentXml) throw new Error('不是有效的 docx：缺少 word/document.xml');
  const { head, paragraphs, tail } = splitDocument(documentXml);
  const template = paragraphs[paragraphs.length - 1] || '';
  const rebuilt = lines.map((line, index) => buildParagraph(line, paragraphs[index] || template));
  const nextXml = `${head}${rebuilt.join('')}${tail}`;
  return zip.rewriteZip(buffer, { [DOCUMENT_PATH]: nextXml });
}

module.exports = {
  DOCUMENT_PATH,
  paragraphText,
  readDocx,
  splitDocument,
  buildParagraph,
  writeDocx
};
