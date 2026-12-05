'use strict';

/**
 * 最小可用 ZIP 读写器（零依赖，仅用 Node 内置 zlib）。
 *
 * 为什么自己实现：docx / xlsx 本质都是 ZIP 容器，为了读一个段落去引入解压库，
 * 会让安装体积和供应链风险都变重，且本项目坚持"零构建、零第三方运行时依赖"。
 * 这里只实现 OOXML 所需子集：解析中央目录、按条目解压、按条目重新打包。
 *
 * 不支持：加密、ZIP64（>4GB）、分卷、data descriptor 覆盖本地头尺寸的场景。
 * 遇到不支持的结构一律抛错，绝不静默返回残缺内容。
 */

const zlib = require('node:zlib');

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** CRC32 查表（ZIP 校验用）。 */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value;
  }
  return table;
})();

/**
 * 计算 Buffer 的 CRC32。
 * @param {Buffer} buffer 输入
 * @returns {number} 无符号 32 位校验值
 */
function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

/**
 * 从尾部向前定位 EOCD（目录结尾记录）。注释最长 64KB，故最多回退 65557 字节。
 * @param {Buffer} buffer ZIP 数据
 * @returns {number} EOCD 偏移，找不到返回 -1
 */
function findEocd(buffer) {
  if (buffer.length < 22) return -1;
  const limit = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= limit; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) return i;
  }
  return -1;
}

/**
 * 解析 ZIP 中央目录，返回条目表。
 * @param {Buffer} buffer ZIP 数据
 * @returns {Map<string, {name: string, method: number, compSize: number, size: number, offset: number}>} 条目表
 */
function listEntries(buffer) {
  const eocd = findEocd(buffer);
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件（找不到目录结尾记录）');
  const total = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();

  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > buffer.length) throw new Error('ZIP 中央目录越界，文件可能已损坏');
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error('ZIP 中央目录签名错误，文件可能已损坏');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);
    entries.set(name, { name, method, compSize, size, offset: localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * 解压单个条目。
 * @param {Buffer} buffer ZIP 数据
 * @param {{method: number, compSize: number, offset: number}} entry 中央目录条目
 * @returns {Buffer} 解压后的内容
 */
function readEntry(buffer, entry) {
  const local = entry.offset;
  if (local + 30 > buffer.length) throw new Error('ZIP 本地文件头越界');
  if (buffer.readUInt32LE(local) !== LOCAL_SIGNATURE) {
    throw new Error('ZIP 本地文件头签名错误，文件可能已损坏');
  }
  const nameLen = buffer.readUInt16LE(local + 26);
  const extraLen = buffer.readUInt16LE(local + 28);
  const start = local + 30 + nameLen + extraLen;
  const end = start + entry.compSize;
  if (end > buffer.length) throw new Error('ZIP 条目数据越界');
  const raw = buffer.subarray(start, end);
  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) return zlib.inflateRawSync(raw);
  throw new Error(`不支持的 ZIP 压缩方式：${entry.method}`);
}

/**
 * 按名称读取条目文本。
 * @param {Buffer} buffer ZIP 数据
 * @param {string} name 条目名（如 word/document.xml）
 * @returns {string|null} UTF-8 文本，条目不存在返回 null
 */
function readText(buffer, name) {
  const entries = listEntries(buffer);
  const entry = entries.get(name);
  if (!entry) return null;
  return readEntry(buffer, entry).toString('utf8');
}

/**
 * 打包为 ZIP。所有条目使用 deflate 压缩，名称以 UTF-8 存储。
 * @param {Array<{name: string, data: Buffer|string}>} files 条目列表
 * @returns {Buffer} ZIP 二进制
 */
function createZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(String(file.data), 'utf8');
    const compressed = zlib.deflateRawSync(data, { level: 6 });
    const checksum = crc32(data);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(LOCAL_SIGNATURE, 0);
    local.writeUInt16LE(20, 4); // 解压所需版本 2.0
    local.writeUInt16LE(0x0800, 6); // 标志位：名称使用 UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // 修改时间
    local.writeUInt16LE(0, 12); // 修改日期
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(20, 4); // 创建版本
    central.writeUInt16LE(20, 6); // 解压所需版本
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // 磁盘号
    central.writeUInt16LE(0, 36); // 内部属性
    central.writeUInt32LE(0, 38); // 外部属性
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    locals.push(local, compressed);
    centrals.push(central);
    offset += local.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIGNATURE, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

/**
 * 在已有 ZIP 基础上替换若干条目，保留其余条目原样（用于 docx/xlsx 回写）。
 * @param {Buffer} buffer 原始 ZIP
 * @param {Object<string, Buffer|string|null>} replacements 名称 → 新内容；值为 null 表示删除
 * @returns {Buffer} 新 ZIP
 */
function rewriteZip(buffer, replacements) {
  const entries = listEntries(buffer);
  const files = [];
  for (const [name, entry] of entries) {
    if (Object.prototype.hasOwnProperty.call(replacements, name)) {
      if (replacements[name] === null) continue;
      files.push({ name, data: replacements[name] });
      continue;
    }
    files.push({ name, data: readEntry(buffer, entry) });
  }
  for (const [name, data] of Object.entries(replacements)) {
    if (data === null || entries.has(name)) continue;
    files.push({ name, data });
  }
  return createZip(files);
}

module.exports = {
  crc32,
  findEocd,
  listEntries,
  readEntry,
  readText,
  createZip,
  rewriteZip
};
