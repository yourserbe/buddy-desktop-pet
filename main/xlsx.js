'use strict';

/**
 * xlsx 读写。xlsx 也是 ZIP 包：
 *   xl/workbook.xml            工作表清单（名称 + r:id）
 *   xl/_rels/workbook.xml.rels r:id → 实际工作表路径
 *   xl/sharedStrings.xml       共享字符串池（单元格 t="s" 时 v 是池下标）
 *   xl/worksheets/sheetN.xml   单元格数据
 *
 * 读：还原成二维文本网格，保留行号列号，便于把「第 3 行第 2 列」这样的改动精确落位。
 * 写：只在 <sheetData> 内重建行与单元格，`<sheetData>` 前后的列宽、合并单元格、
 *     条件格式等一律原样保留；同位置单元格的样式索引（s 属性）也保留。
 */

const zip = require('./zip');
const { decodeEntities, escapeXml, sanitize } = require('./xml');

const SHARED_STRINGS_PATH = 'xl/sharedStrings.xml';
const WORKBOOK_PATH = 'xl/workbook.xml';
const WORKBOOK_RELS_PATH = 'xl/_rels/workbook.xml.rels';

/**
 * 列字母转 0 基下标：A→0，Z→25，AA→26。
 * @param {string} letters 列字母
 * @returns {number} 下标
 */
function columnToIndex(letters) {
  let index = 0;
  for (const char of String(letters || '').toUpperCase()) {
    index = index * 26 + (char.charCodeAt(0) - 64);
  }
  return index - 1;
}

/**
 * 0 基下标转列字母。
 * @param {number} index 下标
 * @returns {string} 列字母
 */
function indexToColumn(index) {
  let value = Number(index) + 1;
  let out = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    out = String.fromCharCode(65 + remainder) + out;
    value = Math.floor((value - 1) / 26);
  }
  return out;
}

/**
 * 解析共享字符串池。
 * @param {string|null} xml sharedStrings.xml 内容
 * @returns {string[]} 字符串数组
 */
function parseSharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    // 一个 <si> 可能由多个富文本 run 组成，需要拼接。
    let text = '';
    for (const run of match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
      text += decodeEntities(run[1]);
    }
    out.push(text);
  }
  return out;
}

/**
 * 解析工作簿第一个工作表：路径 + 名称。
 * @param {Buffer} buffer xlsx 二进制
 * @returns {{path: string, name: string}} 工作表信息
 */
function firstSheetInfo(buffer) {
  const workbook = zip.readText(buffer, WORKBOOK_PATH);
  const rels = zip.readText(buffer, WORKBOOK_RELS_PATH);
  let name = '';
  let sheetPath = '';
  if (workbook && rels) {
    const sheet = workbook.match(/<sheet\b[^>]*\/?>/);
    if (sheet) {
      name = (sheet[0].match(/\bname="([^"]+)"/) || [])[1] || '';
      name = name ? decodeEntities(name) : '';
      const rid = (sheet[0].match(/r:id="([^"]+)"/) || [])[1];
      if (rid) {
        const rel = rels.match(new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*/>`));
        if (rel) {
          const target = rel[0].match(/Target="([^"]+)"/);
          if (target) {
            const cleaned = target[1].replace(/^\/?xl\//, '').replace(/^\//, '');
            const candidate = `xl/${cleaned}`;
            if (zip.readText(buffer, candidate) !== null) sheetPath = candidate;
          }
        }
      }
    }
  }
  if (!sheetPath) {
    for (const candidate of ['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet.xml']) {
      if (zip.readText(buffer, candidate) !== null) {
        sheetPath = candidate;
        break;
      }
    }
  }
  if (!sheetPath) throw new Error('不是有效的 xlsx：找不到工作表');
  return { path: sheetPath, name };
}

/**
 * 解析工作簿第一个工作表的实际路径。
 * @param {Buffer} buffer xlsx 二进制
 * @returns {string} 工作表在 ZIP 内的路径
 */
function firstSheetPath(buffer) {
  return firstSheetInfo(buffer).path;
}

/**
 * 解析单元格取值。
 * @param {string} inner <c> 的内部 XML
 * @param {string} type t 属性
 * @param {string[]} shared 共享字符串池
 * @returns {string} 单元格文本
 */
function cellValue(inner, type, shared) {
  if (type === 'inlineStr') {
    let text = '';
    for (const run of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) text += decodeEntities(run[1]);
    return text;
  }
  const raw = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
  if (!raw) return '';
  const value = decodeEntities(raw[1]);
  if (type === 's') {
    const index = Number(value);
    return Number.isInteger(index) && shared[index] !== undefined ? shared[index] : '';
  }
  return value;
}

/**
 * 读取 xlsx 第一个工作表为二维网格。
 * @param {Buffer} buffer xlsx 二进制
 * @param {object} [options] { maxRows, maxCols }
 * @returns {{rows: string[][], sheetPath: string, sheetName: string, rowCount: number, colCount: number}} 网格与元信息
 */
function readXlsx(buffer, options = {}) {
  const maxRows = Number(options.maxRows) > 0 ? Number(options.maxRows) : 2000;
  const maxCols = Number(options.maxCols) > 0 ? Number(options.maxCols) : 60;
  const shared = parseSharedStrings(zip.readText(buffer, SHARED_STRINGS_PATH));
  const sheetInfo = firstSheetInfo(buffer);
  const sheetPath = sheetInfo.path;
  const sheetXml = zip.readText(buffer, sheetPath) || '';
  const sheetData = (sheetXml.match(/<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/) || ['', ''])[1];

  const grid = [];
  let maxRow = 0;
  let maxCol = 0;
  for (const rowMatch of sheetData.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowNumber = Number((rowMatch[1].match(/\br="(\d+)"/) || [])[1]) || grid.length + 1;
    if (rowNumber > maxRows) continue;
    const cells = [];
    for (const cellMatch of rowMatch[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1];
      const ref = (attrs.match(/\br="([A-Z]+\d+)"/) || [])[1];
      if (!ref) continue;
      const col = columnToIndex((ref.match(/^([A-Z]+)/) || [])[1]);
      if (col >= maxCols) continue;
      const type = (attrs.match(/\bt="([^"]+)"/) || [])[1] || '';
      cells[col] = cellValue(cellMatch[2] || '', type, shared);
      if (col + 1 > maxCol) maxCol = col + 1;
    }
    grid[rowNumber - 1] = cells;
    if (rowNumber > maxRow) maxRow = rowNumber;
  }

  const rows = [];
  for (let r = 0; r < maxRow; r += 1) {
    const source = grid[r] || [];
    const line = [];
    for (let c = 0; c < maxCol; c += 1) line.push(source[c] === undefined ? '' : source[c]);
    rows.push(line);
  }

  return {
    rows,
    sheetPath,
    sheetName: sheetInfo.name,
    rowCount: rows.length,
    colCount: maxCol
  };
}

/**
 * 把二维网格写成 xlsx（仅重建 sheetData，其余结构保留）。
 *
 * 数值型文本会写成数字单元格，其余写 inlineStr——inlineStr 不依赖共享字符串池，
 * 因此不必同步维护 xl/sharedStrings.xml，出错面更小。
 *
 * @param {Buffer} buffer 原 xlsx
 * @param {string[][]} rows 新网格
 * @returns {Buffer} 新 xlsx
 */
function writeXlsx(buffer, rows) {
  const sheetPath = firstSheetPath(buffer);
  const sheetXml = zip.readText(buffer, sheetPath) || '';
  const dataMatch = sheetXml.match(/(<sheetData\b[^>]*>)([\s\S]*?)(<\/sheetData>)/);
  if (!dataMatch) throw new Error('xlsx 结构异常：找不到 <sheetData>');

  // 记录原单元格样式索引，回写时按位置沿用。
  const styles = new Map();
  for (const cellMatch of dataMatch[2].matchAll(/<c\b([^>]*?)(?:\/>|>[\s\S]*?<\/c>)/g)) {
    const ref = (cellMatch[1].match(/\br="([A-Z]+\d+)"/) || [])[1];
    const style = (cellMatch[1].match(/\bs="(\d+)"/) || [])[1];
    if (ref && style) styles.set(ref, style);
  }

  const rowXml = [];
  let maxCol = 0;
  rows.forEach((line, rowIndex) => {
    const cells = [];
    line.forEach((value, colIndex) => {
      const text = sanitize(value);
      if (text === '') return;
      const ref = `${indexToColumn(colIndex)}${rowIndex + 1}`;
      const style = styles.has(ref) ? ` s="${styles.get(ref)}"` : '';
      if (colIndex + 1 > maxCol) maxCol = colIndex + 1;
      const isNumeric = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text);
      cells.push(isNumeric
        ? `<c r="${ref}"${style}><v>${text}</v></c>`
        : `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`);
    });
    if (cells.length) rowXml.push(`<row r="${rowIndex + 1}">${cells.join('')}</row>`);
  });

  const dimension = `<dimension ref="A1:${indexToColumn(Math.max(0, maxCol - 1))}${Math.max(1, rows.length)}"/>`;
  let nextXml = sheetXml.replace(dataMatch[0], `${dataMatch[1]}${rowXml.join('')}${dataMatch[3]}`);
  if (/<dimension\b[^>]*\/>/.test(nextXml)) {
    nextXml = nextXml.replace(/<dimension\b[^>]*\/>/, dimension);
  }
  return zip.rewriteZip(buffer, { [sheetPath]: nextXml });
}

module.exports = {
  columnToIndex,
  indexToColumn,
  parseSharedStrings,
  firstSheetInfo,
  firstSheetPath,
  readXlsx,
  writeXlsx
};
