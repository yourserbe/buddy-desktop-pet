'use strict';

/**
 * 文档读写统一入口。
 *
 * 安全底线（对应用户明确选择的「另存副本 + 先看改动」）：
 *  1. 读：只接受绝对路径、只接受白名单扩展名、只读普通文件；
 *  2. 写：**永不覆盖原文件**。目标名固定为「原名-修改版.扩展名」，重名自动加序号；
 *  3. PDF 只读，不提供写回（PDF 排版结构无法可靠改写）。
 */

const fs = require('node:fs');
const path = require('node:path');
const docx = require('./docx');
const xlsx = require('./xlsx');
const pdf = require('./pdf');

/** 纯文本类扩展名（直接按 UTF-8 读写）。 */
const TEXT_EXTENSIONS = Object.freeze([
  '.txt', '.md', '.markdown', '.json', '.csv', '.tsv', '.log', '.yml', '.yaml', '.ini', '.xml',
  '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx', '.py', '.java', '.c',
  '.h', '.cpp', '.hpp', '.cs', '.go', '.rs', '.rb', '.php', '.sh', '.bat', '.sql'
]);
/** 可读写的富文本/表格扩展名。 */
const DOC_EXTENSIONS = Object.freeze(['.docx', '.xlsx']);
/** 只读扩展名。 */
const READONLY_EXTENSIONS = Object.freeze(['.pdf']);
/** 单个文件读取上限，超出则截断并提示（避免把巨型文件塞进模型上下文）。 */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
/** 送给模型的正文上限（字符）。 */
const MAX_CONTEXT_CHARS = 12000;
/** diff 计算的行数上限，超过则退化为段落级摘要。 */
const MAX_DIFF_LINES = 3000;

/**
 * 判断扩展名对应的文档类型。
 * @param {string} filePath 文件路径
 * @returns {'text'|'docx'|'xlsx'|'pdf'|'unsupported'} 类型
 */
function kindOf(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (TEXT_EXTENSIONS.includes(ext)) return 'text';
  if (ext === '.docx') return 'docx';
  if (ext === '.xlsx') return 'xlsx';
  if (READONLY_EXTENSIONS.includes(ext)) return 'pdf';
  return 'unsupported';
}

/**
 * 校验并规范化用户给的路径。
 * @param {string} filePath 绝对路径
 * @returns {{resolved: string, stat: fs.Stats}} 解析结果
 */
function validatePath(filePath) {
  const raw = String(filePath || '').trim();
  if (!raw) throw new Error('文件路径不能为空');
  if (!path.isAbsolute(raw)) throw new Error('只接受绝对路径');
  const resolved = path.resolve(raw);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error('文件不存在或无法访问');
  }
  if (!stat.isFile()) throw new Error('这不是一个文件');
  if (stat.size > MAX_TEXT_BYTES * 4) throw new Error('文件过大（超过 8MB），暂不支持');
  return { resolved, stat };
}

/**
 * 把二维网格渲染成便于模型阅读的文本（每行以制表符分隔）。
 * @param {string[][]} rows 网格
 * @returns {string} 文本
 */
function gridToText(rows) {
  return rows.map((line) => line.join('\t').replace(/\t+$/, '')).join('\n');
}

/**
 * 把文本还原成二维网格（与 gridToText 互逆）。
 * @param {string} text 文本
 * @returns {string[][]} 网格
 */
function textToGrid(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.split('\t'));
}

/**
 * 读取文档。
 * @param {string} filePath 绝对路径
 * @param {object} [options] { maxRows }
 * @returns {object} { ok, kind, path, name, size, text, paragraphs, grid, truncated, hint, editable }
 */
function readDocument(filePath, options = {}) {
  const { resolved, stat } = validatePath(filePath);
  const kind = kindOf(resolved);
  const name = path.basename(resolved);
  const base = { kind, path: resolved, name, size: stat.size };

  if (kind === 'unsupported') {
    throw new Error(`暂不支持这种文件类型（${path.extname(resolved) || '无扩展名'}）`);
  }

  if (kind === 'pdf') {
    const result = pdf.readPdf(fs.readFileSync(resolved));
    return {
      ...base,
      text: result.text,
      truncated: false,
      editable: false,
      hint: result.hint
    };
  }

  if (kind === 'docx') {
    const result = docx.readDocx(fs.readFileSync(resolved));
    const truncated = result.text.length > MAX_CONTEXT_CHARS;
    return {
      ...base,
      text: truncated ? result.text.slice(0, MAX_CONTEXT_CHARS) : result.text,
      paragraphs: result.paragraphs,
      truncated,
      editable: true,
      hint: truncated ? '文档较长，已截取前一部分用于修改' : ''
    };
  }

  if (kind === 'xlsx') {
    const result = xlsx.readXlsx(fs.readFileSync(resolved), options);
    const text = gridToText(result.rows);
    const truncated = text.length > MAX_CONTEXT_CHARS;
    return {
      ...base,
      text: truncated ? text.slice(0, MAX_CONTEXT_CHARS) : text,
      grid: result.rows,
      sheetName: result.sheetName,
      rowCount: result.rowCount,
      colCount: result.colCount,
      truncated,
      editable: true,
      hint: truncated ? '表格较大，已截取前一部分用于修改' : ''
    };
  }

  // 纯文本
  let text = fs.readFileSync(resolved, 'utf8');
  const truncated = text.length > MAX_CONTEXT_CHARS;
  if (truncated) text = text.slice(0, MAX_CONTEXT_CHARS);
  return {
    ...base,
    text,
    truncated,
    editable: true,
    hint: truncated ? '文件较长，已截取前一部分用于修改' : ''
  };
}

/**
 * 生成不冲突的副本路径：「原名-修改版.ext」，已存在则追加序号。
 * @param {string} sourcePath 原文件路径
 * @returns {string} 可写的副本路径
 */
function copyPathFor(sourcePath) {
  const dir = path.dirname(sourcePath);
  const ext = path.extname(sourcePath);
  const stem = path.basename(sourcePath, ext);
  let candidate = path.join(dir, `${stem}-修改版${ext}`);
  let index = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}-修改版${index}${ext}`);
    index += 1;
  }
  return candidate;
}

/**
 * 按类型把新内容编码为文件二进制。
 * @param {Buffer} original 原文件二进制
 * @param {string} kind 文档类型
 * @param {string} text 新内容
 * @returns {Buffer} 新文件二进制
 */
function encodeRevised(original, kind, text) {
  if (kind === 'text') return Buffer.from(String(text), 'utf8');
  if (kind === 'docx') {
    const lines = String(text).replace(/\r\n/g, '\n').split('\n');
    // 末尾空行会导致多出一个空段落，去掉尾部空串。
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    return docx.writeDocx(original, lines);
  }
  if (kind === 'xlsx') return xlsx.writeXlsx(original, textToGrid(text));
  throw new Error('PDF 不支持改写，请把内容贴进对话里让我重写');
}

/**
 * 另存修改版。原文件字节级不变。
 * @param {string} filePath 原文件绝对路径
 * @param {string} text 修改后全文
 * @returns {{ok: true, path: string, name: string, kind: string}} 落盘结果
 */
function saveRevisedCopy(filePath, text) {
  const { resolved } = validatePath(filePath);
  const kind = kindOf(resolved);
  if (kind === 'pdf') throw new Error('PDF 不支持改写，请把内容贴进对话里让我重写');
  if (kind === 'unsupported') throw new Error('暂不支持这种文件类型');

  const original = fs.readFileSync(resolved);
  const next = encodeRevised(original, kind, text);
  const target = copyPathFor(resolved);
  fs.writeFileSync(target, next);
  return { ok: true, path: target, name: path.basename(target), kind };
}

/**
 * 行级 diff（LCS）。行数过多时退化为「整段替换」以保证响应速度。
 * @param {string} before 原文本
 * @param {string} after 新文本
 * @returns {Array<{type: 'equal'|'add'|'del', text: string, beforeLine: number, afterLine: number}>} 操作序列
 */
function diffLines(before, after) {
  const a = String(before == null ? '' : before).replace(/\r\n/g, '\n').split('\n');
  const b = String(after == null ? '' : after).replace(/\r\n/g, '\n').split('\n');

  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) {
    return [
      { type: 'del', text: `${a.length} 行原文`, beforeLine: 1, afterLine: 0 },
      { type: 'add', text: `${b.length} 行新文`, beforeLine: 0, afterLine: 1 }
    ];
  }

  // LCS 动态规划，空间用两行滚动。
  const rows = a.length + 1;
  const cols = b.length + 1;
  const table = new Uint32Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * cols + j] = a[i] === b[j]
        ? table[(i + 1) * cols + (j + 1)] + 1
        : Math.max(table[(i + 1) * cols + j], table[i * cols + (j + 1)]);
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ type: 'equal', text: a[i], beforeLine: i + 1, afterLine: j + 1 });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * cols + j] >= table[i * cols + (j + 1)]) {
      ops.push({ type: 'del', text: a[i], beforeLine: i + 1, afterLine: 0 });
      i += 1;
    } else {
      ops.push({ type: 'add', text: b[j], beforeLine: 0, afterLine: j + 1 });
      j += 1;
    }
  }
  while (i < a.length) {
    ops.push({ type: 'del', text: a[i], beforeLine: i + 1, afterLine: 0 });
    i += 1;
  }
  while (j < b.length) {
    ops.push({ type: 'add', text: b[j], beforeLine: 0, afterLine: j + 1 });
    j += 1;
  }
  return ops;
}

/**
 * 把 diff 操作序列压成「改动块」列表，供面板逐条展示。
 * @param {Array} ops diffLines 的结果
 * @param {number} [maxBlocks] 最多返回多少块
 * @returns {Array<{removed: string[], added: string[], line: number}>} 改动块
 */
function diffBlocks(ops, maxBlocks = 40) {
  const blocks = [];
  let current = null;
  for (const op of ops) {
    if (op.type === 'equal') {
      if (current) {
        blocks.push(current);
        current = null;
        if (blocks.length >= maxBlocks) return blocks;
      }
      continue;
    }
    if (!current) current = { removed: [], added: [], line: op.beforeLine || op.afterLine || 0 };
    if (op.type === 'del') current.removed.push(op.text);
    else current.added.push(op.text);
  }
  if (current && blocks.length < maxBlocks) blocks.push(current);
  return blocks;
}

/**
 * 统计 diff 的增删行数。
 * @param {Array} ops diffLines 的结果
 * @returns {{added: number, removed: number}} 统计
 */
function diffStat(ops) {
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === 'add') added += 1;
    else if (op.type === 'del') removed += 1;
  }
  return { added, removed };
}

/**
 * 判断一句话是不是「改稿指令」而不是「提问」。
 *
 * 有这个判断的原因：附件在场时，问「这份文档讲了什么」和说「把第三章删掉」需要走
 * 完全不同的路径——前者只回答，绝不能顺手改文件。靠关键词判定比让模型自己决定更可控，
 * 而且结果可解释（面板会显示当前是「改稿」还是「问答」）。
 *
 * @param {string} text 用户输入
 * @returns {boolean} 是否改稿指令
 */
function isEditInstruction(text) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  const verbs = [
    '改', '修改', '改写', '重写', '润色', '优化', '精简', '压缩', '扩写', '补充', '完善',
    '删掉', '删除', '去掉', '移除', '加上', '添加', '增加', '插入', '调整', '规范',
    '排版', '格式化', '校对', '纠错', '翻译', '缩写', '扩成', '改成', '换成', '替换',
    '统一', '整理', '梳理', '精简一下', '改成正式', '改成口语',
    // 用户常直接说风格形容词而不带动词，如「把第三章写简洁点」。
    '简洁', '简练', '详细', '具体些', '生动', '正式', '口语化', '分点', '分段',
    '加粗', '总结', '概括', '提炼', '展开', '通俗',
    '拆细', '细化', '分条', '列成', '表格化', '短一点', '长一点'
  ];
  if (verbs.some((verb) => raw.includes(verb))) return true;
  // 「把背景写具体点」「第三章说简单些」这类只给程度词、不带明确动词的说法：
  // 动词 + 若干修饰 + 「点/些」，覆盖绝大多数口语改稿指令。
  if (/(?:写|改|弄|整理|表达|描述|说|列)[^，。！？]{0,10}?(?:点|些)/.test(raw)) return true;
  // 英文指令常见形态
  return /\b(rewrite|revise|polish|summarize|translate|fix|edit|shorten|expand|reformat)\b/i.test(raw);
}

module.exports = {
  TEXT_EXTENSIONS,
  DOC_EXTENSIONS,
  READONLY_EXTENSIONS,
  MAX_TEXT_BYTES,
  MAX_CONTEXT_CHARS,
  kindOf,
  validatePath,
  gridToText,
  textToGrid,
  isEditInstruction,
  readDocument,
  copyPathFor,
  encodeRevised,
  saveRevisedCopy,
  diffLines,
  diffBlocks,
  diffStat
};
