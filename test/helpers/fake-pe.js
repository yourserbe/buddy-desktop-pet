'use strict';

/**
 * 构造最小可解析的 PE 文件，专供导入表解析测试使用。
 *
 * 只需要让 main/pe-imports.js 能读出「架构 + 静态导入 + 延迟加载导入」，
 * 不追求能被 Windows 加载执行。
 *
 * 布局：
 *   0x00  DOS 头（MZ，e_lfanew = 0x80）
 *   0x80  PE 签名
 *   0x84  COFF 头（20 字节）
 *   0x98  可选头（PE32 96+16*n / PE32+ 112+16*n 字节）
 *   ...   节表（每节 40 字节）
 *   ...   .idata 节原始数据（导入描述符 + thunk 数组 + 名称字符串）
 */

const SECTION_RVA = 0x1000;

/**
 * @param {object} options
 * @param {'x64'|'x86'} [options.arch]
 * @param {string[]} [options.imports] 静态导入的 DLL 名
 * @param {string[]} [options.delayImports] 延迟加载导入的 DLL 名
 * @returns {Buffer}
 */
function buildFakePe(options = {}) {
  const arch = options.arch === 'x86' ? 'x86' : 'x64';
  const isPe32Plus = arch === 'x64';
  const imports = options.imports || [];
  const delayImports = options.delayImports || [];

  const machine = isPe32Plus ? 0x8664 : 0x014c;
  const thunkSize = isPe32Plus ? 8 : 4;
  const numberOfRvaAndSizes = 16;
  const optHeaderSize = (isPe32Plus ? 112 : 96) + numberOfRvaAndSizes * 8;

  // ── 先在内存里排好 .idata 的内容，同时记录每个结构的 RVA ──
  const chunks = [];
  let cursor = 0;
  const push = (buf) => {
    const offset = cursor;
    chunks.push(buf);
    cursor += buf.length;
    return offset;
  };
  const align = (n) => {
    const pad = (4 - (cursor % 4)) % 4;
    if (pad) push(Buffer.alloc(pad));
    return n;
  };

  const nameRvas = new Map();
  const thunkRvas = new Map();

  const buildNames = (list) => {
    for (const dll of list) {
      if (nameRvas.has(dll)) continue;
      const str = Buffer.from(`${dll}\0`, 'latin1');
      align();
      nameRvas.set(dll, SECTION_RVA + push(str));
    }
  };

  const buildThunks = (list) => {
    for (const dll of list) {
      if (thunkRvas.has(dll)) continue;
      // 每个 DLL 只给一个导入函数：Hint(2) + 函数名 + 结尾 0
      align();
      const hintName = Buffer.concat([
        Buffer.alloc(2),
        Buffer.from(`${dll.replace(/\.dll$/i, '')}_Init\0`, 'latin1')
      ]);
      const hintRva = SECTION_RVA + push(hintName);
      const entries = Buffer.alloc(thunkSize * 2);
      if (isPe32Plus) entries.writeBigUInt64LE(BigInt(hintRva), 0);
      else entries.writeUInt32LE(hintRva, 0);
      align();
      thunkRvas.set(dll, SECTION_RVA + push(entries));
    }
  };

  buildNames(imports);
  buildThunks(imports);
  buildNames(delayImports);
  buildThunks(delayImports);

  // ── 静态导入描述符表（20 字节/项，以全零项结尾）──
  let importDirRva = 0;
  let importDirSize = 0;
  if (imports.length) {
    const table = Buffer.alloc(20 * (imports.length + 1));
    imports.forEach((dll, i) => {
      const at = i * 20;
      table.writeUInt32LE(thunkRvas.get(dll), at + 0); // OriginalFirstThunk
      table.writeUInt32LE(0, at + 4);
      table.writeUInt32LE(0, at + 8);
      table.writeUInt32LE(nameRvas.get(dll), at + 12);
      table.writeUInt32LE(thunkRvas.get(dll), at + 16); // FirstThunk
    });
    align();
    importDirRva = SECTION_RVA + push(table);
    importDirSize = table.length;
  }

  // ── 延迟加载导入描述符表（ImgDelayDescr，32 字节/项）──
  let delayDirRva = 0;
  let delayDirSize = 0;
  if (delayImports.length) {
    const table = Buffer.alloc(32 * (delayImports.length + 1));
    delayImports.forEach((dll, i) => {
      const at = i * 32;
      table.writeUInt32LE(1, at + 0);                  // grAttrs = dlattrRva
      table.writeUInt32LE(nameRvas.get(dll), at + 4);  // rvaDLLName
      table.writeUInt32LE(0, at + 8);                  // rvaHmod
      table.writeUInt32LE(thunkRvas.get(dll), at + 12); // rvaIAT
      table.writeUInt32LE(thunkRvas.get(dll), at + 16); // rvaINT（解析器读这一项）
      table.writeUInt32LE(0, at + 20);
      table.writeUInt32LE(0, at + 24);
      table.writeUInt32LE(0, at + 28);
    });
    align();
    delayDirRva = SECTION_RVA + push(table);
    delayDirSize = table.length;
  }

  const idata = Buffer.concat(chunks);
  // 原始数据按 512 字节对齐，贴近真实文件布局。
  const rawSize = Math.ceil(idata.length / 512) * 512;
  const idataPadded = Buffer.concat([idata, Buffer.alloc(rawSize - idata.length)]);

  // ── 头部 ──
  const dos = Buffer.alloc(0x80);
  dos.writeUInt16LE(0x5a4d, 0);
  dos.writeUInt32LE(0x80, 0x3c);

  const coff = Buffer.alloc(20);
  coff.writeUInt16LE(machine, 0);
  coff.writeUInt16LE(1, 2);              // NumberOfSections
  coff.writeUInt32LE(0, 4);
  coff.writeUInt32LE(0, 8);
  coff.writeUInt32LE(0, 12);
  coff.writeUInt16LE(optHeaderSize, 16);
  coff.writeUInt16LE(0x0022, 18);        // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE

  const opt = Buffer.alloc(optHeaderSize);
  opt.writeUInt16LE(isPe32Plus ? 0x20b : 0x10b, 0);
  opt.writeUInt16LE(0x0400, 32);         // SectionAlignment 0x400（占位）
  opt.writeUInt32LE(0x1000, 32);         // SectionAlignment
  opt.writeUInt32LE(0x200, 36);          // FileAlignment
  opt.writeUInt16LE(3, 68);              // Subsystem = CUI
  opt.writeUInt32LE(numberOfRvaAndSizes, isPe32Plus ? 108 : 92);

  const dirBase = isPe32Plus ? 112 : 96;
  if (importDirRva) {
    opt.writeUInt32LE(importDirRva, dirBase + 1 * 8);
    opt.writeUInt32LE(importDirSize, dirBase + 1 * 8 + 4);
  }
  if (delayDirRva) {
    opt.writeUInt32LE(delayDirRva, dirBase + 13 * 8);
    opt.writeUInt32LE(delayDirSize, dirBase + 13 * 8 + 4);
  }

  const sectionTable = Buffer.alloc(40);
  sectionTable.write('.idata\0\0', 0, 'latin1');
  sectionTable.writeUInt32LE(rawSize, 8);         // VirtualSize
  sectionTable.writeUInt32LE(SECTION_RVA, 12);    // VirtualAddress
  sectionTable.writeUInt32LE(rawSize, 16);        // SizeOfRawData
  const headersSize = dos.length + 4 + coff.length + opt.length + sectionTable.length;
  const rawPointer = Math.ceil(headersSize / 512) * 512;
  sectionTable.writeUInt32LE(rawPointer, 20);     // PointerToRawData
  sectionTable.writeUInt32LE(0xc0000040, 36);     // INITIALIZED_DATA | READ | WRITE

  const header = Buffer.concat([dos, Buffer.from('PE\0\0', 'latin1'), coff, opt, sectionTable]);
  const headerPadded = Buffer.concat([header, Buffer.alloc(rawPointer - header.length)]);

  return Buffer.concat([headerPadded, idataPadded]);
}

module.exports = { buildFakePe };
