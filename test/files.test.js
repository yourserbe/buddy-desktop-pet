'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  hashId,
  shouldSkip,
  filterEntries,
  scoreEntry,
  searchEntries,
  scanRoots,
  createFileIndexer
} = require('../main/files');
const { createStore } = require('../main/store');
const { MAX_DEPTH } = require('../main/constants');

/** @returns {string} 临时目录 */
function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-files-test-'));
}

test('排除 node_modules/.git/dist/build/vendor 与系统文件', () => {
  for (const name of ['node_modules', '.git', 'dist', 'build', 'vendor', 'desktop.ini', 'Thumbs.db', '.DS_Store']) {
    assert.equal(shouldSkip(name), true, `${name} 应被排除`);
  }
  assert.equal(shouldSkip('周报.docx'), false);
  assert.equal(shouldSkip('README.md'), false);
});

test('路径 hash 稳定且为 16 位十六进制', () => {
  const id = hashId('C:\\Users\\test\\周报.docx');
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(id, hashId('C:\\Users\\test\\周报.docx'));
  assert.notEqual(id, hashId('C:\\Users\\test\\日报.docx'));
});

test('按时间范围与关键词过滤（左闭右开）', () => {
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  const entries = [
    { name: '周报.docx', path: '/docs/周报.docx', mtime: now - 1000, ext: '.docx' },
    { name: '周报-old.docx', path: '/docs/周报-old.docx', mtime: now - 86400000, ext: '.docx' },
    { name: '日报.docx', path: '/docs/日报.docx', mtime: now - 500, ext: '.docx' }
  ];
  const ranged = filterEntries(entries, { keywords: ['周报'], timeRange: { from: now - 2000, to: now } });
  assert.equal(ranged.length, 1);
  assert.equal(ranged[0].name, '周报.docx');
  assert.equal(filterEntries(entries, { keywords: ['不存在'], timeRange: null }).length, 0);
});

test('打分排序并限制 Top20', () => {
  const entries = Array.from({ length: 25 }, (_unused, index) => ({
    name: `报告${index}.md`,
    path: `/docs/报告${index}.md`,
    mtime: index * 1000,
    ext: '.md'
  }));
  const hits = searchEntries(entries, { keywords: ['报告'], timeRange: null });
  assert.equal(hits.length, 20);
  assert.ok(hits.every((hit) => hit.score > 0));
  assert.ok(hits.every((hit, index) => index === 0 || hits[index - 1].score >= hit.score));
  assert.ok(scoreEntry(entries[0], ['报告']) > scoreEntry(entries[0], ['不存在']));
});

test('无关键词且无时间范围时不返回全部文件', () => {
  assert.deepEqual(searchEntries([{ name: 'a.txt', path: '/a.txt', mtime: 1 }], { keywords: [], timeRange: null }), []);
});

test('scanRoots 遵守排除目录、文件数与深度上限', async () => {
  const root = makeTempDir();
  try {
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.writeFileSync(path.join(root, 'node_modules', 'huge.js'), 'x');
    fs.writeFileSync(path.join(root, 'a.txt'), 'a');
    fs.writeFileSync(path.join(root, 'b.txt'), 'b');
    fs.writeFileSync(path.join(root, 'c.txt'), 'c');
    fs.mkdirSync(path.join(root, 'sub'));
    fs.writeFileSync(path.join(root, 'sub', 'deep.txt'), 'd');

    const excluded = await scanRoots([root]);
    assert.ok(excluded.every((entry) => !entry.path.includes('node_modules')));
    assert.ok(excluded.some((entry) => entry.name === 'deep.txt'));

    const limited = await scanRoots([root], { maxFiles: 2, maxDepth: MAX_DEPTH });
    assert.equal(limited.length, 2);

    const shallow = await scanRoots([root], { maxFiles: 100, maxDepth: 0 });
    assert.ok(shallow.every((entry) => path.dirname(entry.path) === root));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('索引器构建后状态与本地检索可用', async () => {
  const root = makeTempDir();
  try {
    fs.writeFileSync(path.join(root, '项目周报.md'), 'content');
    const events = [];
    const store = createStore(path.join(root, 'data'));
    const indexer = createFileIndexer({ store, emit: (channel, payload) => events.push({ channel, payload }) });
    const result = await indexer.rebuild([root]);

    assert.equal(result.count, 1);
    assert.equal(indexer.status().count, 1);
    assert.equal(indexer.status().building, false);
    assert.equal(events.length, 2);
    assert.deepEqual(events.map((event) => event.payload.phase), ['start', 'done']);
    const hits = indexer.search({ intent: 'find', keywords: ['周报'], timeRange: null });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].name, '项目周报.md');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
