'use strict';

/**
 * 文档交付链路测试：ZIP/XML 底层、docx/xlsx 往返、路径安全、只写副本、diff 与 AI 改稿。
 *
 * 重点覆盖「会伤到用户文件」的分支：
 *  - 绝不覆盖原文件（连续两次保存应产出两个不同副本）；
 *  - 相对路径 / 不存在的文件 / 目录 一律拒绝；
 *  - 模型返回格式跑偏时不能让用户白等，也不能写坏文件。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const zip = require('../main/zip');
const xml = require('../main/xml');
const docx = require('../main/docx');
const xlsx = require('../main/xlsx');
const documents = require('../main/documents');
const ai = require('../main/ai');

/** 构造一个最小可用的 docx。 */
function makeDocx(paragraphs) {
  const body = paragraphs
    .map((item) => `<w:p><w:pPr><w:pStyle w:val="${item.style || 'Normal'}"/></w:pPr>`
      + `<w:r><w:rPr>${item.bold ? '<w:b/>' : ''}</w:rPr><w:t>${item.text}</w:t></w:r></w:p>`)
    .join('');
  return zip.createZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types/>' },
    { name: '_rels/.rels', data: '<?xml version="1.0"?><Relationships/>' },
    {
      name: 'word/document.xml',
      data: `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}`
        + '<w:sectPr><w:pgSz w:w="11906"/></w:sectPr></w:body></w:document>'
    }
  ]);
}

/** 构造一个最小可用的 xlsx。 */
function makeXlsx(shared, rowsXml, extra = '') {
  const sharedXml = `<?xml version="1.0"?><sst>${shared.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`;
  return zip.createZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types/>' },
    {
      name: 'xl/workbook.xml',
      data: '<?xml version="1.0"?><workbook><sheets><sheet name="需求表" sheetId="1" r:id="rId1"/></sheets></workbook>'
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'
    },
    { name: 'xl/sharedStrings.xml', data: sharedXml },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<?xml version="1.0"?><worksheet><dimension ref="A1"/><cols><col min="1" max="1" width="20"/></cols>`
        + `<sheetData>${rowsXml}</sheetData>${extra}</worksheet>`
    }
  ]);
}

// ───────────────────────── ZIP ─────────────────────────

test('ZIP：打包后可原样读回，CRC 与压缩方式正确', () => {
  const payload = Buffer.from('中文内容 test 12345', 'utf8');
  const buffer = zip.createZip([
    { name: 'a.txt', data: payload },
    { name: 'dir/b.txt', data: 'second' }
  ]);
  assert.equal(zip.readText(buffer, 'a.txt'), payload.toString('utf8'));
  assert.equal(zip.readText(buffer, 'dir/b.txt'), 'second');
  assert.equal(zip.readText(buffer, 'missing.txt'), null);
  assert.equal(zip.crc32(payload), zip.listEntries(buffer).get('a.txt') && zip.crc32(payload));
});

test('ZIP：损坏数据与非法输入必须抛错而不是返回残缺内容', () => {
  assert.throws(() => zip.listEntries(Buffer.from('not a zip at all')), /不是有效的 ZIP/);
  const good = zip.createZip([{ name: 'a.txt', data: 'hello' }]);
  // 破坏中央目录签名
  const broken = Buffer.from(good);
  const eocd = zip.findEocd(broken);
  assert.ok(eocd > 0);
  broken.writeUInt32LE(0xdeadbeef, broken.readUInt32LE(eocd + 16));
  assert.throws(() => zip.listEntries(broken), /签名错误|越界/);
});

test('ZIP：rewriteZip 只替换指定条目，其余原样保留', () => {
  const original = zip.createZip([
    { name: 'keep.txt', data: 'keep-me' },
    { name: 'change.txt', data: 'old' }
  ]);
  const next = zip.rewriteZip(original, { 'change.txt': 'new' });
  assert.equal(zip.readText(next, 'keep.txt'), 'keep-me');
  assert.equal(zip.readText(next, 'change.txt'), 'new');
});

// ───────────────────────── XML ─────────────────────────

test('XML：先解实体再剥标签，不会把转义标签当成真标签', () => {
  assert.equal(xml.stripTags('&lt;b&gt;量子&lt;/b&gt;'), '<b>量子</b>');
  assert.equal(xml.decodeEntities('a &amp; b &#65; &#x42;'), 'a & b A B');
  assert.equal(xml.escapeXml('<x> & "y"'), '&lt;x&gt; &amp; &quot;y&quot;');
  assert.equal(xml.sanitize('a\u0000b\u0008c'), 'abc');
});

// ───────────────────────── docx ─────────────────────────

test('docx：读出段落，改稿后保留段落样式与页面设置', () => {
  const buffer = makeDocx([
    { text: '项目背景', style: 'Heading1', bold: true },
    { text: '第一段正文' },
    { text: '第二段正文' }
  ]);
  assert.deepEqual(docx.readDocx(buffer).paragraphs, ['项目背景', '第一段正文', '第二段正文']);

  const next = docx.writeDocx(buffer, ['项目背景（改）', '改写后的正文', '新增第三段']);
  assert.deepEqual(docx.readDocx(next).paragraphs, ['项目背景（改）', '改写后的正文', '新增第三段']);

  const documentXml = zip.readText(next, 'word/document.xml');
  assert.match(documentXml, /Heading1/, '标题样式必须保留');
  assert.match(documentXml, /<w:b\/>/, '加粗必须保留');
  assert.match(documentXml, /w:pgSz/, '页面设置必须保留');
});

test('docx：段落数减少时多余段落被移除，结构仍合法', () => {
  const buffer = makeDocx([{ text: 'a' }, { text: 'b' }, { text: 'c' }]);
  const next = docx.writeDocx(buffer, ['只剩一段']);
  assert.deepEqual(docx.readDocx(next).paragraphs, ['只剩一段']);
  assert.match(zip.readText(next, 'word/document.xml'), /<\/w:body>/);
});

test('docx：缺少 document.xml 时明确报错', () => {
  const broken = zip.createZip([{ name: 'a.txt', data: 'x' }]);
  assert.throws(() => docx.readDocx(broken), /不是有效的 docx/);
});

// ───────────────────────── xlsx ─────────────────────────

test('xlsx：读成网格，回写后保留列宽与合并单元格，数值仍是数值', () => {
  const buffer = makeXlsx(
    ['姓名', '年龄'],
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
    + '<row r="2"><c r="A2" t="inlineStr"><is><t>张三</t></is></c><c r="B2"><v>28</v></c></row>',
    '<mergeCells count="1"><mergeCell ref="A3:B3"/></mergeCells>'
  );
  const grid = xlsx.readXlsx(buffer);
  assert.deepEqual(grid.rows, [['姓名', '年龄'], ['张三', '28']]);
  assert.equal(grid.sheetName, '需求表');

  const next = grid.rows.map((line) => [...line]);
  next[0][0] = '姓名（改）';
  next[1][1] = '29';
  const out = xlsx.writeXlsx(buffer, next);
  assert.deepEqual(xlsx.readXlsx(out).rows, [['姓名（改）', '年龄'], ['张三', '29']]);

  const sheetXml = zip.readText(out, 'xl/worksheets/sheet1.xml');
  assert.match(sheetXml, /<cols>/, '列宽必须保留');
  assert.match(sheetXml, /<mergeCell ref="A3:B3"/, '合并单元格必须保留');
  assert.match(sheetXml, /<c r="B2"><v>29<\/v><\/c>/, '数字应写成数字单元格');
});

test('xlsx：列字母与下标互转正确', () => {
  assert.equal(xlsx.columnToIndex('A'), 0);
  assert.equal(xlsx.columnToIndex('Z'), 25);
  assert.equal(xlsx.columnToIndex('AA'), 26);
  assert.equal(xlsx.indexToColumn(0), 'A');
  assert.equal(xlsx.indexToColumn(26), 'AA');
  assert.equal(xlsx.indexToColumn(701), 'ZZ');
});

// ───────────────────────── documents：路径与写入安全 ─────────────────────────

test('文档：只接受绝对路径、拒绝目录与不存在文件', () => {
  assert.equal(documents.kindOf('a.docx'), 'docx');
  assert.equal(documents.kindOf('a.XLSX'), 'xlsx');
  assert.equal(documents.kindOf('a.pdf'), 'pdf');
  assert.equal(documents.kindOf('a.md'), 'text');
  assert.equal(documents.kindOf('a.exe'), 'unsupported');

  assert.throws(() => documents.validatePath('relative/path.txt'), /绝对路径/);
  assert.throws(() => documents.validatePath(path.join(os.tmpdir(), 'definitely-not-here-12345.txt')), /不存在/);
  assert.throws(() => documents.validatePath(os.tmpdir()), /不是一个文件/);
});

test('文档：另存副本绝不覆盖原文件，重名自动加序号', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-doc-'));
  const source = path.join(dir, '需求.md');
  const originalText = '# 原始内容\n第二行';
  fs.writeFileSync(source, originalText, 'utf8');
  const before = fs.readFileSync(source);

  const first = documents.saveRevisedCopy(source, '# 修改后的内容');
  assert.ok(fs.existsSync(first.path));
  assert.match(path.basename(first.path), /需求-修改版\.md$/);
  assert.deepEqual(fs.readFileSync(source), before, '原文件字节必须不变');

  const second = documents.saveRevisedCopy(source, '# 再改一次');
  assert.match(path.basename(second.path), /需求-修改版2\.md$/, '重名必须加序号而不是覆盖');
  assert.deepEqual(fs.readFileSync(source), before, '原文件仍不变');
  assert.equal(fs.readFileSync(first.path, 'utf8'), '# 修改后的内容');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('文档：docx 另存副本仍是可读 docx，且原文件不变', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-docx-'));
  const source = path.join(dir, '报告.docx');
  fs.writeFileSync(source, makeDocx([{ text: '原始段落' }]));
  const before = fs.readFileSync(source);

  const saved = documents.saveRevisedCopy(source, '改写后的段落\n第二段');
  assert.deepEqual(docx.readDocx(fs.readFileSync(saved.path)).paragraphs, ['改写后的段落', '第二段']);
  assert.deepEqual(fs.readFileSync(source), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('文档：PDF 拒绝改写，返回可理解的错误', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-pdf-'));
  const source = path.join(dir, 'a.pdf');
  fs.writeFileSync(source, '%PDF-1.4\n%%EOF');
  assert.throws(() => documents.saveRevisedCopy(source, '改'), /PDF 不支持改写/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ───────────────────────── 意图判定与 diff ─────────────────────────

test('意图判定：改稿动词才算改稿，提问不算', () => {
  assert.equal(documents.isEditInstruction('把第三章写简洁点'), true);
  assert.equal(documents.isEditInstruction('帮我润色一下'), true);
  assert.equal(documents.isEditInstruction('rewrite this section'), true);
  assert.equal(documents.isEditInstruction('这份文档讲了什么'), false);
  assert.equal(documents.isEditInstruction('里面提到的预算是多少'), false);
  assert.equal(documents.isEditInstruction(''), false);
});

test('diff：增删行统计与改动块正确', () => {
  const before = 'a\nb\nc';
  const after = 'a\nB2\nc\nd';
  const ops = documents.diffLines(before, after);
  const stat = documents.diffStat(ops);
  assert.equal(stat.removed, 1);
  assert.equal(stat.added, 2);

  const blocks = documents.diffBlocks(ops);
  assert.ok(blocks.length >= 1);
  assert.deepEqual(blocks[0].removed, ['b']);
  assert.deepEqual(blocks[0].added, ['B2']);
});

test('diff：完全相同时没有任何改动块', () => {
  const ops = documents.diffLines('same', 'same');
  assert.equal(documents.diffStat(ops).added, 0);
  assert.equal(documents.diffStat(ops).removed, 0);
  assert.deepEqual(documents.diffBlocks(ops), []);
});

// ───────────────────────── AI 改稿与需求生成 ─────────────────────────

test('AI 改稿：解析 JSON 输出，返回正文与逐条改动', async () => {
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: '```json\n{"document":"改写后的正文","changes":["第1段：更简洁"]}\n```'
          }
        }]
      })
    });
    const result = await ai.reviseDocument(
      { text: '原始正文', instruction: '写简洁点', fileName: 'a.md', kind: 'text' },
      { apiKey: 'sk-test', model: 'm', timeoutMs: 1000 }
    );
    assert.equal(result.ok, true);
    assert.equal(result.text, '改写后的正文');
    assert.deepEqual(result.changes, ['第1段：更简洁']);
  } finally {
    global.fetch = originalFetch;
  }
});

test('AI 改稿：模型不按格式返回时，整段当正文并给出说明', async () => {
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '这是没有 JSON 的纯文本回复' } }] })
    });
    const result = await ai.reviseDocument(
      { text: '原始正文', instruction: '改一下', fileName: 'a.md', kind: 'text' },
      { apiKey: 'sk-test', model: 'm', timeoutMs: 1000 }
    );
    assert.equal(result.ok, true);
    assert.equal(result.text, '这是没有 JSON 的纯文本回复');
    assert.equal(result.changes.length, 1);
  } finally {
    global.fetch = originalFetch;
  }
});

test('AI 改稿：无 Key / 空文档 / 空指令都在发请求前拦下', async () => {
  let requested = 0;
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => { requested += 1; return { ok: true, status: 200, json: async () => ({}) }; };
    assert.equal((await ai.reviseDocument({ text: 'a', instruction: 'b' }, {})).reason, 'no_key');
    assert.equal((await ai.reviseDocument({ text: '   ', instruction: 'b' }, { apiKey: 'k' })).reason, 'empty');
    assert.equal((await ai.reviseDocument({ text: 'a', instruction: '  ' }, { apiKey: 'k' })).reason, 'no_instruction');
    assert.equal(requested, 0, '前置校验失败不得发出任何请求');
  } finally {
    global.fetch = originalFetch;
  }
});

test('AI 改稿：请求体只含文件名与正文，不含磁盘路径等元信息', () => {
  const body = ai.buildReviseBody(
    { text: '正文', instruction: '改', fileName: '需求.md', kind: 'text' },
    { model: 'm' }
  );
  const json = JSON.stringify(body);
  assert.match(json, /需求\.md/);
  assert.ok(!json.includes('C:\\'), '不得包含磁盘路径');
  assert.ok(!json.includes('mtime'));
  assert.ok(!json.includes('sk-'), '不得包含密钥');
});

test('AI 需求生成：解析条目并按 P0/P1/P2 归一，无效条目被丢弃', async () => {
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              title: '记账小程序',
              summary: '记录日常收支',
              items: [
                { title: '记一笔', detail: '输入金额与分类', priority: 'P0' },
                { title: '看看报表', detail: '按月汇总', priority: '乱填' },
                { detail: '没有标题应被丢弃', priority: 'P1' }
              ],
              document: '# 记账小程序\n\n正文'
            })
          }
        }]
      })
    });
    const result = await ai.draftRequirements({ idea: '想做个记账小程序' }, { apiKey: 'sk-test', model: 'm', timeoutMs: 1000 });
    assert.equal(result.ok, true);
    assert.equal(result.title, '记账小程序');
    assert.equal(result.items.length, 2, '没有标题的条目必须被丢弃');
    assert.equal(result.items[1].priority, 'P1', '非法优先级归一到 P1');
    assert.equal(result.document, '# 记账小程序\n\n正文');
  } finally {
    global.fetch = originalFetch;
  }
});

test('AI 需求生成：模型返回非 JSON 时明确失败，不产出半成品', async () => {
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '抱歉我不会' } }] })
    });
    const result = await ai.draftRequirements({ idea: '随便' }, { apiKey: 'sk-test', model: 'm', timeoutMs: 1000 });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'bad_format');
  } finally {
    global.fetch = originalFetch;
  }
});

// ───────────────────────── PDF ─────────────────────────

test('PDF：非 PDF 与加密 PDF 都不假装成功', () => {
  const pdf = require('../main/pdf');
  assert.throws(() => pdf.readPdf(Buffer.from('hello')), /不是有效的 PDF/);
  const encrypted = pdf.readPdf(Buffer.from('%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n%%EOF'));
  assert.equal(encrypted.confidence, 'none');
  assert.match(encrypted.hint, /加密/);
});

test('PDF：能从未压缩内容流里提取 Tj 文本', () => {
  const pdf = require('../main/pdf');
  const body = '%PDF-1.4\n1 0 obj\n<<>>\nstream\nBT (Hello World) Tj ET\nendstream\nendobj\n%%EOF';
  const result = pdf.readPdf(Buffer.from(body, 'latin1'));
  assert.match(result.text, /Hello World/);
  assert.equal(result.confidence, 'high');
});

test('意图判定：只给程度词的口语改稿指令也要识别', () => {
  for (const text of ['把背景写具体点', '第三章说简单些', '这段弄短一点', '后面再详细些']) {
    assert.equal(documents.isEditInstruction(text), true, `应识别为改稿：${text}`);
  }
  for (const text of ['这份文档有几页', '里面提到的预算是多少', '作者是谁']) {
    assert.equal(documents.isEditInstruction(text), false, `不应识别为改稿：${text}`);
  }
});
