'use strict';

/**
 * QA 独立取证：定位上一版（dist-v3.6.0）中所有 backdrop-filter / drop-shadow / blur 滤镜
 * 所在的确切 CSS 选择器，供视觉 A/B 渲染使用。只读。
 */

const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const asar = require(path.join(ROOT, 'node_modules', '@electron', 'asar'));
const ASAR_PATH = path.join(ROOT, 'dist-v3.6.0', 'win-unpacked', 'resources', 'app.asar');

const out = {};

for (const f of ['renderer/companion/companion.css', 'renderer/pet/pet.css', 'renderer/pvp/pvp-ui.css']) {
  let src;
  try {
    src = asar.extractFile(ASAR_PATH, f.replace(/\//g, '\\')).toString('utf8');
  } catch (e) {
    out[f] = { error: String(e && e.message ? e.message : e) };
    continue;
  }
  const lines = src.split('\n');
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/backdrop-filter|filter:\s*drop-shadow|filter:\s*blur/.test(line)) continue;
    // 向上回溯到最近的规则起点，取选择器
    let selector = '';
    for (let j = i; j >= 0; j -= 1) {
      const candidate = lines[j];
      if (/\{/.test(candidate)) {
        selector = candidate.replace(/\s*\{.*$/, '').trim();
        if (!selector && j > 0) selector = lines[j - 1].trim();
        break;
      }
      if (/^\s*\}/.test(candidate)) break;
    }
    hits.push({ line: i + 1, selector, decl: line.trim() });
  }
  out[f] = hits;
}

// 当前版本中这些选择器还在不在、滤镜是否已移除
const cur = {
  'renderer/companion/companion.css': fs.readFileSync(path.join(ROOT, 'renderer/companion/companion.css'), 'utf8'),
  'renderer/pet/pet.css': fs.readFileSync(path.join(ROOT, 'renderer/pet/pet.css'), 'utf8'),
  'renderer/pvp/pvp-ui.css': fs.readFileSync(path.join(ROOT, 'renderer/pvp/pvp-ui.css'), 'utf8')
};
out.currentCheck = {};
for (const [f, hits] of Object.entries(out)) {
  if (!Array.isArray(hits)) continue;
  out.currentCheck[f] = hits.map((h) => {
    const s = cur[f];
    const idx = s.indexOf(h.selector);
    return {
      selector: h.selector,
      stillExists: idx >= 0,
      baselineDecl: h.decl
    };
  });
}

fs.writeFileSync(path.join(__dirname, 'yan-filter-selectors.json'), JSON.stringify(out, null, 2), 'utf8');
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
