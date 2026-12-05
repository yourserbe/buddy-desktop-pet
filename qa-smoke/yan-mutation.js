'use strict';

/**
 * QA 独立取证：变异测试（mutation test）。
 *
 * 目的：验证本轮新增的关键断言「真的能拦住回归」，而不是形式主义。
 * 做法：在 qa-smoke/mut/ 的项目副本里逐个注入回退型缺陷，跑对应测试文件，
 *      记录该缺陷是否被测试捕获。**绝不修改项目本体源码**。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, 'mut');

/** @returns {string} 读取副本文件 */
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

/** @returns {void} 写回副本文件 */
function write(rel, content) {
  fs.writeFileSync(path.join(ROOT, rel), content, 'utf8');
}

/** @returns {void} 用原项目内容覆盖副本（还原） */
function restore(rel) {
  const original = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  fs.writeFileSync(path.join(ROOT, rel), original, 'utf8');
}

const MUTATIONS = [
  {
    id: 'M1',
    desc: '回退 DRAG_TICK_MS 的导出（复现历史缺陷）',
    file: 'main/constants.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace(/^  DRAG_TICK_MS,\n/m, '');
      if (out === src) throw new Error('M1 未命中');
      return out;
    }
  },
  {
    id: 'M2',
    desc: 'windows.js 拖拽定时器改回直接用未钳制的 DRAG_TICK_MS',
    file: 'main/windows.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace('}, DRAG_TICK_SAFE_MS);', '}, DRAG_TICK_MS);');
      if (out === src) throw new Error('M2 未命中');
      return out;
    }
  },
  {
    id: 'M3',
    desc: '关闭穿透的 forward:true（会造成单向死锁）',
    file: 'main/windows.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace(
        'if (nextForward) petWindow.setIgnoreMouseEvents(nextIgnore, { forward: true });',
        'if (nextForward) petWindow.setIgnoreMouseEvents(nextIgnore);'
      );
      if (out === src) throw new Error('M3 未命中');
      return out;
    }
  },
  {
    id: 'M4',
    desc: '快捷栏塞回第三个 data-companion="gift" 按钮',
    file: 'renderer/pet/pet.html',
    tests: ['test/companion.test.js', 'test/shortcuts.test.js'],
    apply: (src) => {
      const marker = '<span>手机</span>\n      </button>';
      const out = src.replace(marker, `${marker}\n      <button class="quick-btn" type="button" data-companion="gift"><span>赠送</span></button>`);
      if (out === src) throw new Error('M4 未命中');
      return out;
    }
  },
  {
    id: 'M5',
    desc: '快捷栏注释里写回「物品栏 / 赠送」字面量（复现假通过风险）',
    file: 'renderer/pet/pet.html',
    tests: ['test/companion.test.js'],
    apply: (src) => {
      const out = src.replace('<!-- v3.6.1：原先两个入口', '<!-- 物品栏 赠送 data-companion="gift" 原先两个入口');
      if (out === src) throw new Error('M5 未命中');
      return out;
    }
  },
  {
    id: 'M6',
    desc: 'companion.css 加回 backdrop-filter',
    file: 'renderer/companion/companion.css',
    tests: ['test/companion.test.js'],
    apply: (src) => {
      const out = `${src}\n.widget { backdrop-filter: blur(8px); }\n`;
      return out;
    }
  },
  {
    id: 'M7',
    desc: 'pvp-ui.css 加回 backdrop-filter',
    file: 'renderer/pvp/pvp-ui.css',
    tests: ['test/companion.test.js', 'test/pvp-static.test.js'],
    apply: (src) => `${src}\n.pvp-launcher { backdrop-filter: blur(8px); }\n`
  },
  {
    id: 'M8',
    desc: 'pet.css 的 .bubble 加回 backdrop-filter',
    file: 'renderer/pet/pet.css',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace('.bubble {', '.bubble {\n  backdrop-filter: blur(6px);');
      if (out === src) throw new Error('M8 未命中');
      return out;
    }
  },
  {
    id: 'M9',
    desc: '「变可交互」改为也走去抖（会吞掉用户点击）',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const from = `  if (!next) {
    // 变可交互：立即下发，绝不吞掉用户点击。
    ignoreCandidateSince = 0;
    mouseIgnored = false;
    unwrap(window.buddyAPI.petMouseIgnore(false));
    return;
  }`;
      const to = `  if (!next) {
    // 变异：变可交互也走 5000ms 去抖（吞点击）
    if (now - passThroughStartedAt < 5000) {
      scheduleMousePassThrough();
      return;
    }
    ignoreCandidateSince = 0;
    mouseIgnored = false;
    unwrap(window.buddyAPI.petMouseIgnore(false));
    return;
  }`;
      const out = src.replace(from, to);
      if (out === src) throw new Error('M9 未命中');
      return out;
    }
  },
  {
    id: 'M10',
    desc: '删除启动稳定期（回到「刚开启就翻转」）',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace(
        'if (now - passThroughStartedAt < PASS_THROUGH_STARTUP_MS) {',
        'if (false) {'
      );
      if (out === src) throw new Error('M10 未命中');
      return out;
    }
  },
  {
    id: 'M11',
    desc: '删除代次令牌校验（迟到的 rAF 会清掉新兜底定时器）',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace('    if (token !== passThroughToken) return;', '    // 变异：去掉代次校验');
      if (out === src) throw new Error('M11 未命中');
      return out;
    }
  },
  {
    id: 'M12',
    desc: '删除「变穿透」去抖（回到逐帧翻转）',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace('const PASS_THROUGH_SETTLE_MS = 70;', 'const PASS_THROUGH_SETTLE_MS = 0;');
      if (out === src) throw new Error('M12 未命中');
      return out;
    }
  },
  {
    id: 'M13',
    desc: 'pointerleave 改回直接下发穿透 IPC',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const from = `  pointerInside = false;
  passThroughX = NaN;
  passThroughY = NaN;
  scheduleMousePassThrough();`;
      const to = `  pointerInside = false;
  passThroughX = NaN;
  passThroughY = NaN;
  window.buddyAPI.petMouseIgnore(true);`;
      const out = src.replace(from, to);
      if (out === src) throw new Error('M13 未命中');
      return out;
    }
  },
  {
    id: 'M14',
    desc: 'buddy3d.js 自转改回逐帧固定增量（降帧会变慢）',
    file: 'renderer/pet/buddy3d.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src
        .replace('const CORE_SPIN_RAD_PER_SEC = 0.24', 'const CORE_SPIN_RAD_PER_SEC = 0.008')
        .replace('const BELT_SPIN_RAD_PER_SEC = 0.09', 'const BELT_SPIN_RAD_PER_SEC = 0.003');
      if (out === src) throw new Error('M14 未命中');
      return out;
    }
  },
  {
    id: 'M15',
    desc: 'main/index.js 把 files.ensureIndex 挪回同步关键路径',
    file: 'main/index.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const from = "deferStartup('file-index', 1200, () => files.ensureIndex(store.getSettings().indexDirs));";
      const to = 'files.ensureIndex(store.getSettings().indexDirs);';
      const out = src.replace(from, to);
      if (out === src) throw new Error('M15 未命中');
      return out;
    }
  },
  {
    id: 'M16',
    desc: '穿透判定改回「逐 pointermove 事件」旧实现（真正的历史回归）',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const from = `function syncMousePassThrough(event) {
  const x = Number(event && event.clientX);
  const y = Number(event && event.clientY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  passThroughX = x;
  passThroughY = y;
  pointerInside = true;
  scheduleMousePassThrough();
}`;
      const to = `function syncMousePassThrough(event) {
  const x = Number(event && event.clientX);
  const y = Number(event && event.clientY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  passThroughX = x;
  passThroughY = y;
  pointerInside = true;
  const hit = document.elementFromPoint(x, y);
  const interactive = hit && hit.closest('#buddy, .quick-bar');
  if (window.buddyAPI.petMouseIgnore) {
    window.buddyAPI.petMouseIgnore(!interactive);
  }
}`;
      const out = src.replace(from, to);
      if (out === src) throw new Error('M16 未命中');
      return out;
    }
  },
  {
    id: 'M17',
    desc: "companion.js setTab('gift') 不再等价路由到背包页",
    file: 'renderer/companion/companion.js',
    tests: ['test/companion.test.js'],
    apply: (src) => {
      const out = src
        .replace("const page = target === 'gift' ? 'bag' : target;", "const page = target;")
        .replace("bagMode = target === 'gift' ? 'gift' : 'bag';", "bagMode = 'bag';");
      if (out === src) throw new Error('M17 未命中');
      return out;
    }
  },
  {
    id: 'M18',
    desc: '快捷栏文案改回「物品栏 / 赠送」（融合回退）',
    file: 'renderer/pet/pet.html',
    tests: ['test/companion.test.js', 'test/shortcuts.test.js'],
    apply: (src) => {
      const out = src.replace('<span>背包</span>', '<span>物品栏</span>');
      if (out === src) throw new Error('M18 未命中');
      return out;
    }
  },
  // ───── 第二轮：针对 perf-engineer 在 12:39 新增的断言做反向验证 ─────
  {
    id: 'M19',
    desc: '把 --glass-solid 的注释改回「不透明玻璃底」（措辞回退）',
    file: 'renderer/pet/pet.css',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace('高不透明度玻璃底（alpha 0.93）', '不透明玻璃底');
      if (out === src) throw new Error('M19 未命中');
      return out;
    }
  },
  {
    id: 'M20',
    desc: 'pet.css 的 --glass-solid alpha 从 0.93 改成 1.0（行为回退）',
    file: 'renderer/pet/pet.css',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace('--glass-solid: rgba(25, 29, 60, 0.93);', '--glass-solid: rgba(25, 29, 60, 1);');
      if (out === src) throw new Error('M20 未命中');
      return out;
    }
  },
  {
    id: 'M21',
    desc: 'pet.js 主题同步的 --glass-solid alpha 从 0.93 改成 1.0',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace("root.setProperty('--glass-solid', `rgba(${rgb('bgSoft')}, 0.93)`);",
        "root.setProperty('--glass-solid', `rgba(${rgb('bgSoft')}, 1)`);");
      if (out === src) throw new Error('M21 未命中');
      return out;
    }
  },
  {
    id: 'M22',
    desc: 'PASS_THROUGH_SETTLE_MS 改成 150（超出合法区间上限 100ms）',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace('const PASS_THROUGH_SETTLE_MS = 70;', 'const PASS_THROUGH_SETTLE_MS = 150;');
      if (out === src) throw new Error('M22 未命中');
      return out;
    }
  },
  {
    id: 'M23',
    desc: 'PASS_THROUGH_SETTLE_MS 改成 12（低于合法区间下限 16ms）',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace('const PASS_THROUGH_SETTLE_MS = 70;', 'const PASS_THROUGH_SETTLE_MS = 12;');
      if (out === src) throw new Error('M23 未命中');
      return out;
    }
  },
  {
    id: 'M24',
    desc: 'PASS_THROUGH_SETTLE_MS 改成 40（落在合法区间内但去抖变弱）',
    file: 'renderer/pet/pet.js',
    tests: ['test/perf-cursor.test.js'],
    apply: (src) => {
      const out = src.replace('const PASS_THROUGH_SETTLE_MS = 70;', 'const PASS_THROUGH_SETTLE_MS = 40;');
      if (out === src) throw new Error('M24 未命中');
      return out;
    }
  }
];

const results = [];

for (const mutation of MUTATIONS) {
  restore(mutation.file);
  const original = read(mutation.file);
  write(mutation.file, mutation.apply(original));

  let failedTests = [];
  let exitCode = 0;
  let raw = '';
  try {
    for (const testFile of mutation.tests) {
      const run = spawnSync(process.execPath, ['--test', testFile], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 180000
      });
      const out = `${run.stdout || ''}\n${run.stderr || ''}`;
      raw += out;
      if (run.status !== 0) {
        exitCode = run.status;
        for (const line of out.split('\n')) {
          const hit = line.match(/^not ok \d+ - (.+)$/);
          if (hit) failedTests.push(`${testFile} :: ${hit[1].trim()}`);
        }
      }
    }
  } finally {
    restore(mutation.file);
  }

  results.push({
    id: mutation.id,
    desc: mutation.desc,
    file: mutation.file,
    tests: mutation.tests,
    exitCode,
    caught: exitCode !== 0,
    failedTests: [...new Set(failedTests)]
  });
  process.stdout.write(`${mutation.id} caught=${exitCode !== 0} failed=${failedTests.length}\n`);
}

fs.writeFileSync(
  path.join(__dirname, 'yan-mutation-result.json'),
  JSON.stringify(results, null, 2),
  'utf8'
);

const uncaught = results.filter((item) => !item.caught);
process.stdout.write(`\n=== 变异测试汇总：${results.length - uncaught.length}/${results.length} 被捕获 ===\n`);
if (uncaught.length) {
  process.stdout.write(`未捕获：${uncaught.map((item) => item.id).join(', ')}\n`);
}
