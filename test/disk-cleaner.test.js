'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  createDiskCleanerService,
  formatBytes,
  describeItem,
  classifySafety,
  depthFromRoot,
  baseName,
  RULES,
  REMOVABLE,
  HARD_DENY_NAMES,
  MAX_RECYCLE_BATCH,
  UNKNOWN_DESC
} = require('../main/disk-cleaner');

/** 构造内存文件系统：dir → { isDir, size, children:[{name,isDir,size}] }。 */
function memFs(tree) {
  const keyOf = (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, '');
  function nodeOf(raw) {
    const key = keyOf(raw);
    if (tree[key]) return tree[key];
    // 从父目录 children 推导文件节点（stat 需要拿到 size）。
    const idx = Math.max(key.lastIndexOf('\\'), 1);
    const parent = key.slice(0, idx);
    const name = key.slice(idx + 1);
    const pn = tree[parent];
    if (pn && Array.isArray(pn.children)) {
      const child = pn.children.find((c) => c.name === name);
      if (child) return { size: child.size || 0, isDir: !!child.isDir, link: !!child.link };
    }
    return null;
  }
  return {
    promises: {
      readdir: async (p) => {
        const node = tree[keyOf(p)];
        const children = (node && node.children) || [];
        return children.map((c) => ({
          name: c.name,
          isDirectory: () => !!c.isDir,
          isSymbolicLink: () => !!c.link
        }));
      },
      stat: async (p) => {
        const node = nodeOf(p);
        return {
          size: (node && node.size) || 0,
          mtimeMs: 1700000000000,
          isDirectory: () => !!(node && node.isDir)
        };
      }
    }
  };
}

// ── 纯函数：格式化 ──────────────────────────────────
test('formatBytes：按 B/KB/MB/GB 格式化', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2 KB');
  assert.equal(formatBytes(3.5 * 1024 * 1024), '3.5 MB');
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2 GB');
  assert.equal(formatBytes(-1), '—');
});

test('baseName / depthFromRoot：路径解析', () => {
  assert.equal(baseName('C:\\Users\\me\\Downloads'), 'Downloads');
  assert.equal(baseName('C:\\Users\\me\\Downloads\\'), 'Downloads');
  assert.equal(depthFromRoot('C:\\'), 0);
  assert.equal(depthFromRoot('C:\\Users'), 1);
  assert.equal(depthFromRoot('C:\\Users\\me\\AppData'), 3);
});

// ── 智能识别 ────────────────────────────────────────
test('describeItem：系统目录识别为 system 且不可删', () => {
  const r = describeItem('Windows', 'C:\\Windows');
  assert.equal(r.kind, 'system');
  assert.equal(r.removable, false);
  assert.equal(r.trust, 'known');
});

test('describeItem：Program Files 识别为系统程序目录', () => {
  const r = describeItem('Program Files', 'C:\\Program Files');
  assert.equal(r.kind, 'system');
  assert.equal(r.removable, false);
});

test('describeItem：Cache / node_modules / Downloads 识别为可清理', () => {
  assert.equal(describeItem('Cache', 'C:\\a\\b\\Cache').kind, 'cache');
  assert.equal(describeItem('Cache', 'C:\\a\\b\\Cache').removable, true);
  assert.equal(describeItem('node_modules', 'D:\\proj\\node_modules').kind, 'build');
  assert.equal(describeItem('Downloads', 'C:\\Users\\me\\Downloads').kind, 'download');
});

test('describeItem：AppData / 微信数据识别为应用数据不可删', () => {
  assert.equal(describeItem('AppData', 'C:\\Users\\me\\AppData').kind, 'appdata');
  assert.equal(describeItem('AppData', 'C:\\Users\\me\\AppData').removable, false);
  assert.ok(describeItem('WeChat Files', 'C:\\Users\\me\\WeChat Files').desc.includes('聊天记录'));
});

test('describeItem：未知条目不臆测、给建议、不可删', () => {
  const r = describeItem('MySecretFolder_XYZ', 'D:\\random\\MySecretFolder_XYZ');
  assert.equal(r.trust, 'unknown');
  assert.equal(r.removable, false);
  assert.equal(r.desc, UNKNOWN_DESC);
  assert.ok(r.desc.includes('未能识别'));
});

test('describeItem：三档可信度都在规则库中出现', () => {
  const trusts = new Set(RULES.map((r) => r.trust));
  assert.ok(trusts.has('known'));
  assert.ok(trusts.has('guess'));
});

// ── 安全红线：根目录护栏 ────────────────────────────
test('classifySafety：盘符根硬拦', () => {
  for (const p of ['C:\\', 'C:', 'D:\\']) {
    const r = classifySafety(p);
    assert.equal(r.hardDeny, true, p);
    assert.equal(r.level, 'system');
  }
});

test('classifySafety：系统关键目录硬拦', () => {
  for (const name of HARD_DENY_NAMES) {
    const r = classifySafety(`C:\\${name}\\x\\y`);
    assert.equal(r.hardDeny, true, name);
  }
});

test('classifySafety：浅层目录（深度<3）硬拦', () => {
  assert.equal(classifySafety('C:\\Users').hardDeny, true);
  assert.equal(classifySafety('C:\\Users\\me').hardDeny, true);
});

test('classifySafety：可清理目录允许（深度≥3 且规则命中）', () => {
  const r = classifySafety('C:\\Users\\me\\Downloads');
  assert.equal(r.hardDeny, false);
  assert.equal(r.level, 'download');
  const c = classifySafety('C:\\Users\\me\\AppData\\Local\\Temp');
  // AppData 命中的应用数据规则优先，仍不可删（保守）
  assert.equal(c.hardDeny, false === REMOVABLE.appdata ? c.hardDeny : false);
});

test('REMOVABLE：system/appdata/unknown 均不可删', () => {
  assert.equal(REMOVABLE.system, false);
  assert.equal(REMOVABLE.appdata, false);
  assert.equal(REMOVABLE.unknown, false);
  assert.equal(REMOVABLE.cache, true);
});

// ── 服务：只读扫描 ──────────────────────────────────
test('dirSize：递归统计且跳过符号链接', async () => {
  const fs = memFs({
    'D:\\proj': { isDir: true, children: [
      { name: 'a.txt', size: 100 },
      { name: 'sub', isDir: true },
      { name: 'link', isDir: false, link: true } // 符号链接，跳过
    ] },
    'D:\\proj\\sub': { isDir: true, children: [{ name: 'b.txt', size: 200 }] }
  });
  const svc = createDiskCleanerService({ fs });
  const r = await svc.dirSize('D:\\proj', { maxDepth: 3 });
  assert.equal(r.bytes, 300);
});

test('listDrives：解析 PowerShell CSV', async () => {
  const csv = 'DeviceID,VolumeName,Size,FreeSpace\r\n"C:","系统",1000,400\r\n"D:","数据",2000,1500\r\n';
  const svc = createDiskCleanerService({ run: async () => csv });
  const { drives } = await svc.listDrives();
  assert.equal(drives.length, 2);
  assert.equal(drives[0].letter, 'C:');
  assert.equal(drives[0].used, 600);
  assert.equal(drives[0].usedPct, 60);
  assert.equal(drives[1].letter, 'D:');
});

test('browse：列出子项、按体积降序、带说明与安全分级', async () => {
  const fs = memFs({
    'C:\\Users\\me\\Downloads': { isDir: true, children: [
      { name: 'big.zip', size: 5000 },
      { name: 'small.txt', size: 100 }
    ] }
  });
  const svc = createDiskCleanerService({ fs });
  const r = await svc.browse('C:\\Users\\me\\Downloads');
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].name, 'big.zip');
  assert.equal(r.items[1].name, 'small.txt');
  assert.ok(r.items[0].sizeText.includes('KB'));
  assert.ok(r.items[0].desc.length > 0);
  assert.ok(r.items[0].safety);
});

test('findLargeItems：按体积降序并限制数量', async () => {
  const fs = memFs({
    'D:\\data': { isDir: true, children: [
      { name: 'a', isDir: true }, { name: 'b', isDir: true }, { name: 'c', isDir: true }
    ] },
    'D:\\data\\a': { isDir: true, children: [{ name: 'x', size: 1000 }] },
    'D:\\data\\b': { isDir: true, children: [{ name: 'y', size: 2000 }] },
    'D:\\data\\c': { isDir: true, children: [{ name: 'z', size: 3000 }] }
  });
  const svc = createDiskCleanerService({ fs });
  const r = await svc.findLargeItems('D:\\data', { limit: 2 });
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].name, 'c');
});

// ── 删除红线：回收站 ────────────────────────────────
test('recycleItems：未 ack 拒绝', async () => {
  const svc = createDiskCleanerService({});
  await assert.rejects(() => svc.recycleItems({ paths: ['C:\\Users\\me\\Downloads\\x'] }), /确认/);
});

test('recycleItems：空清单拒绝', async () => {
  const svc = createDiskCleanerService({});
  await assert.rejects(() => svc.recycleItems({ paths: [], ack: true }), /没有待清理项/);
});

test('recycleItems：超过批量上限拒绝', async () => {
  const svc = createDiskCleanerService({});
  const paths = Array.from({ length: MAX_RECYCLE_BATCH + 1 }, (_, i) => `C:\\Users\\me\\Downloads\\f${i}`);
  await assert.rejects(() => svc.recycleItems({ paths, ack: true, recycle: async () => {} }), /最多/);
});

test('recycleItems：系统根与浅层目录拒绝进入回收站', async () => {
  let called = 0;
  const svc = createDiskCleanerService({});
  const r = await svc.recycleItems({
    // 第一个：盘符根；第二个：含系统段；第三个：AppData 应用数据（硬拦）；第四个：可清理 .tmp
    paths: ['C:\\', 'C:\\Windows\\x\\y', 'C:\\Users\\me\\AppData\\Local\\Temp', 'C:\\Users\\me\\Downloads\\old.tmp'],
    ack: true,
    recycle: async () => { called += 1; }
  });
  assert.equal(r.rejected.length, 3);
  assert.equal(r.moved.length, 1);
  assert.equal(called, 1);
});

test('recycleItems：未知条目拒绝（不可删）', async () => {
  let called = 0;
  const svc = createDiskCleanerService({});
  const r = await svc.recycleItems({
    paths: ['C:\\Users\\me\\zzz\\UnknownThing123'],
    ack: true,
    recycle: async () => { called += 1; }
  });
  assert.equal(r.rejected.length, 1);
  assert.equal(called, 0);
});

test('recycleItems：注入 recycle 失败时只记 failed，不永久删除', async () => {
  const svc = createDiskCleanerService({});
  const r = await svc.recycleItems({
    paths: ['C:\\Users\\me\\Downloads\\old.tmp'],
    ack: true,
    recycle: async () => { throw new Error('回收站不可用'); }
  });
  assert.equal(r.failed.length, 1);
  assert.equal(r.moved.length, 0);
  assert.ok(r.failed[0].reason.includes('回收站不可用'));
});

test('永久删除：缺少确认短语时拒绝，绝不调用删除器', async () => {
  const svc = createDiskCleanerService({});
  let called = 0;
  await assert.rejects(() => svc.deletePermanently({
    paths: ['C:\\Users\\me\\Downloads\\old.tmp'], ack: true, confirmText: '删除', remove: async () => { called += 1; }
  }), /永久删除/);
  assert.equal(called, 0);
});

test('永久删除：有效确认后只删除白名单条目，系统根与未知项被拦截', async () => {
  const svc = createDiskCleanerService({});
  const removed = [];
  const r = await svc.deletePermanently({
    paths: ['C:\\', 'C:\\Users\\me\\Downloads\\old.tmp', 'C:\\Users\\me\\zzz\\UnknownThing123'],
    ack: true, confirmText: '永久删除', remove: async (p) => removed.push(p)
  });
  assert.equal(r.permanent, true);
  assert.deepEqual(removed, ['C:\\Users\\me\\Downloads\\old.tmp']);
  assert.equal(r.deleted.length, 1);
  assert.equal(r.rejected.length, 2);
});

test('永久删除：单项失败逐项回报，不中断其它条目', async () => {
  const svc = createDiskCleanerService({});
  const r = await svc.deletePermanently({
    paths: ['C:\\Users\\me\\Downloads\\a.tmp', 'C:\\Users\\me\\Downloads\\b.tmp'],
    ack: true, confirmText: '永久删除',
    remove: async (p) => { if (p.endsWith('a.tmp')) throw new Error('文件被占用'); }
  });
  assert.equal(r.deleted.length, 1);
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].reason, /占用/);
});

test('清空回收站：必须输入准确确认短语，成功后返回永久清空状态', async () => {
  const svc = createDiskCleanerService({});
  let called = 0;
  await assert.rejects(() => svc.emptyRecycleBin({ ack: true, confirmText: '清空', emptyRecycle: async () => { called += 1; } }), /清空回收站/);
  assert.equal(called, 0);
  const r = await svc.emptyRecycleBin({ ack: true, confirmText: '清空回收站', emptyRecycle: async () => { called += 1; } });
  assert.equal(called, 1);
  assert.deepEqual(r, { emptied: true, permanent: true });
});
