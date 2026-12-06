'use strict';

/**
 * v3.8.4 手机桌面扩容与分类文件夹回归。
 * 零新增依赖、零真实进程；所有状态写入独立临时目录。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const {
  createCompanionService,
  normalizeState,
  PHONE_SLOTS,
  MAX_FOLDERS,
  FOLDER_MAX_APPS
} = require('../main/companion');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('v3.8.4 容量：桌面 48 槽位 / 6 页，文件夹上限 12，每夹 9 个应用', () => {
  assert.equal(PHONE_SLOTS, 48);
  assert.equal(MAX_FOLDERS, 12);
  assert.equal(FOLDER_MAX_APPS, 9);

  const html = read('renderer/companion/companion.html');
  const js = read('renderer/companion/companion.js');
  const css = read('renderer/companion/companion.css');
  const ipc = read('main/ipc.js');

  assert.match(js, /const PHONE_PAGE_COUNT = 6;/);
  assert.match(js, /const PHONE_SLOTS_PER_PAGE = 8;/);
  assert.equal((html.match(/data-page="\d"/g) || []).length, 6, 'HTML 应有 6 个分页点');

  assert.match(html, /id="ctx-new-folder"/);
  assert.match(html, /id="folder-sheet"/);
  assert.match(html, /data-ctx="folderDelete"/);
  assert.match(css, /\.phone-folder \{/);
  assert.match(css, /\.folder-sheet \{/);
  assert.match(js, /function folderTileHtml\(folder, apps, target\)/);
  assert.match(js, /function renderFolderSheet\(\)/);
  assert.match(js, /act\('folderAddApp', \{ appId, folderId: folderBtn\.dataset\.folderId \}\)/);
  assert.match(ipc, /case 'folderCreate': return svc\.createFolder/);
  assert.match(ipc, /case 'folderAddApp': return svc\.addAppToFolder/);
});

test('v3.8.4 文件夹：新建 → 收纳 → 落盘重启 → 重命名 → 移出 → 删除', () => {
  const dir = tmpDir('phone-folder-');
  try {
    const svc = createCompanionService({ dir });
    const created = svc.createFolder({ name: '工具' });
    const folderId = created.folderId;
    assert.match(folderId, /^folder-[\w-]+$/);
    assert.ok(Number.isInteger(created.slot) && created.slot >= 0 && created.slot < PHONE_SLOTS);
    assert.equal(created.state.phone.folders.length, 1);

    const added = svc.addAppToFolder('chat', folderId);
    assert.deepEqual(added.state.phone.folders[0].appIds, ['chat']);
    assert.equal(added.state.phone.slots.chat, undefined, '收进文件夹后不再单独占槽位');

    // 真实落盘 + 重启读取
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'companion.json'), 'utf8'));
    assert.equal(disk.phone.folders[0].appIds[0], 'chat');
    const reloaded = createCompanionService({ dir });
    assert.deepEqual(reloaded.state().phone.folders[0].appIds, ['chat']);
    assert.equal(reloaded.state().phone.slots.chat, undefined);

    const renamed = reloaded.renameFolder(folderId, '效率工具');
    assert.equal(renamed.state.phone.folders[0].name, '效率工具');

    const movedOut = reloaded.removeAppFromFolder('chat');
    assert.deepEqual(movedOut.state.phone.folders[0].appIds, []);
    assert.ok(Number.isInteger(movedOut.slot));
    assert.equal(movedOut.state.phone.slots.chat, movedOut.slot);

    const readded = reloaded.addAppToFolder('chat', folderId);
    const deleted = reloaded.deleteFolder(folderId);
    assert.equal(deleted.restored, 1);
    assert.equal(deleted.state.phone.folders.length, 0);
    assert.ok(Number.isInteger(deleted.state.phone.slots.chat), '删除文件夹后应用必须回到桌面');
    assert.equal(readded.state.phone.folders[0].appIds[0], 'chat');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v3.8.4 坏档：非法文件夹被过滤，文件夹内应用不重复占槽位，老存档兼容', () => {
  const legacy = normalizeState({ phone: { installed: [], slots: {}, shortcuts: [] } });
  assert.deepEqual(legacy.phone.folders, []);
  assert.ok(Object.values(legacy.phone.slots).every((slot) => slot < PHONE_SLOTS));

  const normalized = normalizeState({
    phone: {
      installed: [],
      shortcuts: [],
      slots: { chat: 0, todo: 1 },
      folders: [
        { id: 'folder-ok', name: '  社交  ', slot: 3, appIds: ['chat', 'chat', 'bogus'] },
        { id: '../bad', name: '坏档', slot: 4, appIds: [] },
        { id: 'folder-dup', name: '重复槽位', slot: 3, appIds: [] }
      ]
    }
  });
  assert.equal(normalized.phone.folders.length, 2, '非法 id 被丢弃，重复槽位自动重排');
  assert.equal(normalized.phone.folders[0].name, '社交');
  assert.deepEqual(normalized.phone.folders[0].appIds, ['chat'], '重复 / 未知应用 id 被过滤');
  assert.equal(normalized.phone.slots.chat, undefined, '文件夹内应用不得同时占桌面槽位');
  assert.equal(normalized.phone.slots.todo, 1, '未入夹应用保持原槽位');
  assert.ok(normalized.phone.folders[1].slot !== 3, '冲突槽位已自动重排');
});

test('v3.8.4 边界：空名拒绝、满夹拒绝、删除快捷方式清理文件夹引用', () => {
  const dir = tmpDir('phone-folder-edge-');
  try {
    const svc = createCompanionService({ dir });
    assert.throws(() => svc.createFolder({ name: '   ' }), /不能为空/);
    const folder = svc.createFolder({ name: '影音' });
    const id = folder.folderId;
    assert.throws(() => svc.addAppToFolder('not-an-app', id), /未知应用/);
    assert.throws(() => svc.renameFolder(id, ''), /不能为空/);
    for (const appId of ['music', 'wallpaper', 'role']) svc.installApp(appId);
    for (const appId of ['chat', 'todo', 'store', 'settings', 'buddy', 'guide', 'dungeon', 'music', 'wallpaper']) {
      svc.addAppToFolder(appId, id);
    }
    assert.equal(svc.state().phone.folders[0].appIds.length, FOLDER_MAX_APPS);
    assert.throws(() => svc.addAppToFolder('role', id), /装满|不在文件夹|还没在桌面/);

    const shortcut = svc.addShortcut({ name: '测试软件', target: 'D:\\Apps\\test.exe' });
    const shortcutId = shortcut.appId;
    // 第一个文件夹已满，用第二个验证「删除快捷方式清理文件夹引用」。
    const another = svc.createFolder({ name: '工具' });
    svc.addAppToFolder(shortcutId, another.folderId);
    assert.ok(svc.state().phone.folders[1].appIds.includes(shortcutId));
    assert.ok(!svc.state().phone.folders[0].appIds.includes(shortcutId), '同一应用不得留在两个文件夹');
    const removed = svc.removeShortcut(shortcutId);
    assert.ok(!removed.state.phone.folders.some((f) => f.appIds.includes(shortcutId)), '删除快捷方式必须清理文件夹引用');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
