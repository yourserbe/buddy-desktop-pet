'use strict';

/**
 * 零依赖 PE 导入表解析器。
 *
 * 为什么自己写而不用 pe-library：
 *  - pe-library 只是 resedit 的传递依赖，不在 package.json 的 dependencies 里，
 *    electron-builder 打包时不会把它带进 asar，发布版会直接 require 失败；
 *  - 我们只需要「导入表 + 架构」，这部分 PE 格式稳定且体量很小。
 *
 * 只读：仅读取文件字节，不执行、不修改目标文件。
 */

const fs = require('node:fs');

const MACHINE = Object.freeze({
  0x014c: { arch: 'x86', label: '32 位 (x86)' },
  0x8664: { arch: 'x64', label: '64 位 (x64)' },
  0xaa64: { arch: 'arm64', label: '64 位 (ARM64)' },
  0x01c4: { arch: 'arm', label: '32 位 (ARM)' },
  0x01c0: { arch: 'arm', label: '32 位 (ARM)' },
  0x0200: { arch: 'ia64', label: '64 位 (Itanium)' }
});

/** 导入表里由 API Set 架构虚拟提供的名字，永远不会以文件形式存在。 */
function isApiSetName(name) {
  return /^(api-ms-win-|ext-ms-win-)/i.test(String(name || ''));
}

class PeParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PeParseError';
  }
}

/**
 * 解析一个 PE 文件的导入表。
 * @param {string} filePath 目标 exe / dll 的绝对路径
 * @param {object} [deps] 可注入 fs（测试用）
 * @returns {{arch: string, archLabel: string, machine: number, isDll: boolean, imports: Array, delayImports: Array, subsystem: number}}
 */
function parsePeImports(filePath, deps = {}) {
  const fsApi = deps.fs || fs;
  const stat = fsApi.statSync(filePath);
  // 导入表在超大文件里位置不定，但整个文件读进内存对本机 exe 完全可接受（上限 512MB）。
  if (stat.size > 512 * 1024 * 1024) {
    throw new PeParseError('文件过大（超过 512MB），已跳过解析。');
  }
  const buf = fsApi.readFileSync(filePath);
  return parsePeImportsFromBuffer(buf);
}

function parsePeImportsFromBuffer(buf) {
  if (!buf || buf.length < 0x40) throw new PeParseError('文件太小，不是有效的 PE 文件。');
  if (buf.readUInt16LE(0) !== 0x5a4d) throw new PeParseError('缺少 MZ 签名，不是 Windows 可执行文件。');

  const peOffset = buf.readUInt32LE(0x3c);
  if (peOffset <= 0 || peOffset + 24 > buf.length) throw new PeParseError('PE 头偏移越界，文件可能已损坏。');
  if (buf.readUInt32LE(peOffset) !== 0x00004550) throw new PeParseError('缺少 PE 签名，文件可能已损坏。');

  const coff = peOffset + 4;
  const machine = buf.readUInt16LE(coff);
  const numberOfSections = buf.readUInt16LE(coff + 2);
  const sizeOfOptionalHeader = buf.readUInt16LE(coff + 16);
  const characteristics = buf.readUInt16LE(coff + 18);
  const optStart = coff + 20;
  if (optStart + sizeOfOptionalHeader > buf.length) throw new PeParseError('可选头越界，文件可能已损坏。');

  const magic = buf.readUInt16LE(optStart);
  const isPe32Plus = magic === 0x20b;
  if (!isPe32Plus && magic !== 0x10b) throw new PeParseError('无法识别的可选头格式。');

  const subsystem = buf.readUInt16LE(optStart + 68);
  // 数据目录起始偏移：PE32 在 96，PE32+ 在 112。
  const dirBase = optStart + (isPe32Plus ? 112 : 96);
  const numberOfRvaAndSizes = buf.readUInt32LE(optStart + (isPe32Plus ? 108 : 92));

  const sectionTable = optStart + sizeOfOptionalHeader;
  const sections = [];
  for (let i = 0; i < numberOfSections; i += 1) {
    const base = sectionTable + i * 40;
    if (base + 40 > buf.length) break;
    sections.push({
      virtualSize: buf.readUInt32LE(base + 8),
      virtualAddress: buf.readUInt32LE(base + 12),
      sizeOfRawData: buf.readUInt32LE(base + 16),
      pointerToRawData: buf.readUInt32LE(base + 20)
    });
  }

  function rvaToOffset(rva) {
    for (const section of sections) {
      const span = Math.max(section.virtualSize, section.sizeOfRawData);
      if (span <= 0) continue;
      if (rva >= section.virtualAddress && rva < section.virtualAddress + span) {
        const offset = section.pointerToRawData + (rva - section.virtualAddress);
        return offset >= 0 && offset < buf.length ? offset : -1;
      }
    }
    return -1;
  }

  function readCString(rva) {
    const offset = rvaToOffset(rva);
    if (offset < 0) return '';
    let end = offset;
    while (end < buf.length && buf[end] !== 0) end += 1;
    return buf.toString('latin1', offset, end);
  }

  function dataDirectory(index) {
    if (index >= numberOfRvaAndSizes) return { rva: 0, size: 0 };
    const base = dirBase + index * 8;
    if (base + 8 > buf.length) return { rva: 0, size: 0 };
    return { rva: buf.readUInt32LE(base), size: buf.readUInt32LE(base + 4) };
  }

  function readThunks(rva) {
    if (!rva) return [];
    const thunkSize = isPe32Plus ? 8 : 4;
    const ordinalFlag = isPe32Plus ? 0x8000000000000000n : 0x80000000n;
    const entries = [];
    let offset = rvaToOffset(rva);
    if (offset < 0) return entries;
    // 上限保护：正常模块不会有上万条导入。
    for (let i = 0; i < 20000; i += 1) {
      const at = offset + i * thunkSize;
      if (at + thunkSize > buf.length) break;
      const value = isPe32Plus ? buf.readBigUInt64LE(at) : BigInt(buf.readUInt32LE(at));
      if (value === 0n) break;
      if ((value & ordinalFlag) !== 0n) {
        entries.push({ ordinal: Number(value & 0xffffn), name: null });
      } else {
        const hintNameRva = Number(value);
        const hintOffset = rvaToOffset(hintNameRva);
        if (hintOffset < 0) continue;
        // Hint 占 2 字节，其后是以 0 结尾的函数名。
        const nameOffset = hintOffset + 2;
        let end = nameOffset;
        while (end < buf.length && buf[end] !== 0) end += 1;
        entries.push({ ordinal: null, name: buf.toString('latin1', nameOffset, end) });
      }
    }
    return entries;
  }

  /**
   * 读取导入描述符表。
   * 注意两种布局完全不同，不能复用：
   *  - 普通导入（目录 1）：20 字节，Name 在 +12，thunk 用 OriginalFirstThunk(+0) 或 FirstThunk(+16)。
   *  - 延迟加载导入（目录 13，ImgDelayDescr）：32 字节，rvaDLLName 在 +4，thunk 用 rvaINT(+16)。
   * 早期版本把延迟导入也按 20 字节解析，导致 notepad.exe 读出 "4+"、"è0" 这类乱码 DLL 名。
   */
  function readDescriptors(directoryIndex, kind) {
    const dir = dataDirectory(directoryIndex);
    if (!dir.rva) return [];
    const isDelay = kind === 'delay';
    const stride = isDelay ? 32 : 20;
    const list = [];
    let offset = rvaToOffset(dir.rva);
    if (offset < 0) return list;
    for (let i = 0; i < 4096; i += 1) {
      const at = offset + i * stride;
      if (at + stride > buf.length) break;
      const nameRva = isDelay ? buf.readUInt32LE(at + 4) : buf.readUInt32LE(at + 12);
      const thunkRva = isDelay
        ? buf.readUInt32LE(at + 16)
        : (buf.readUInt32LE(at) || buf.readUInt32LE(at + 16));
      // 终止条件：普通导入要求三项全零；延迟导入要求 name 与 INT 同时为零。
      if (!nameRva && !thunkRva) break;
      const dllName = readCString(nameRva);
      // 防御：解析错位时读出的名字是乱码，必须丢弃而不是当成真实依赖。
      if (!dllName || !/^[A-Za-z0-9._+\-]+\.dll$/i.test(dllName)) continue;
      list.push({ name: dllName, functions: readThunks(thunkRva) });
    }
    return list;
  }

  const machineInfo = MACHINE[machine] || { arch: 'unknown', label: `未知架构 (0x${machine.toString(16)})` };

  return {
    machine,
    arch: machineInfo.arch,
    archLabel: machineInfo.label,
    isDll: (characteristics & 0x2000) !== 0,
    subsystem,
    imports: readDescriptors(1, 'static'),
    // 延迟加载导入（目录项 13）：部分大型程序用得到，缺失时同样会报错。
    delayImports: readDescriptors(13, 'delay')
  };
}

/**
 * 解析一个 PE 的依赖在本机是否可满足。
 * @param {string} filePath 目标 exe 路径
 * @param {object} options
 * @param {string} options.systemRoot Windows 目录
 * @param {boolean} options.is64BitWindows 宿主系统是否为 64 位
 * @param {string[]} [options.extraDirs] 额外搜索目录
 * @param {string[]} [options.pathDirs] PATH 中的目录
 * @param {object} [deps] 可注入 fs / path
 */
function resolveImports(filePath, options = {}, deps = {}) {
  const fsApi = deps.fs || fs;
  const pathApi = deps.path || require('node:path');
  const parsed = parsePeImports(filePath, { fs: fsApi });

  const systemRoot = String(options.systemRoot || 'C:\\Windows').replace(/[\\/]+$/, '');
  const exeDir = pathApi.dirname(filePath);
  // 32 位程序在 64 位 Windows 上要到 SysWOW64 找系统 DLL。
  const systemDirs = [];
  if (parsed.arch === 'x86' && options.is64BitWindows) {
    systemDirs.push(pathApi.join(systemRoot, 'SysWOW64'));
  }
  systemDirs.push(pathApi.join(systemRoot, 'System32'));
  systemDirs.push(systemRoot);

  const searchDirs = [
    exeDir,
    ...(options.extraDirs || []),
    ...systemDirs,
    ...(options.pathDirs || [])
  ];

  const seen = new Map();
  const all = [
    ...parsed.imports.map((item) => ({ ...item, kind: 'static' })),
    ...parsed.delayImports.map((item) => ({ ...item, kind: 'delay' }))
  ];

  for (const entry of all) {
    const key = entry.name.toLowerCase();
    if (seen.has(key)) {
      seen.get(key).functions.push(...entry.functions);
      continue;
    }
    let resolvedPath = null;
    for (const dir of searchDirs) {
      if (!dir) continue;
      const candidate = pathApi.join(dir, entry.name);
      try {
        if (fsApi.existsSync(candidate)) { resolvedPath = candidate; break; }
      } catch (_) { /* 目录不可读时跳过 */ }
    }
    const record = {
      name: entry.name,
      kind: entry.kind,
      functions: entry.functions,
      functionCount: entry.functions.length,
      resolvedPath,
      missing: !resolvedPath,
      // API Set 名称由系统虚拟解析，不存在对应文件，不应判为缺失。
      virtual: isApiSetName(entry.name)
    };
    if (record.virtual) record.missing = false;
    seen.set(key, record);
  }

  const dependencies = Array.from(seen.values());
  return {
    filePath,
    arch: parsed.arch,
    archLabel: parsed.archLabel,
    isDll: parsed.isDll,
    dependencies,
    missing: dependencies.filter((item) => item.missing),
    searchDirs
  };
}

module.exports = {
  parsePeImports,
  parsePeImportsFromBuffer,
  resolveImports,
  isApiSetName,
  PeParseError,
  MACHINE
};
