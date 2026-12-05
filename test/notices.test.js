'use strict';

/**
 * 合规署名与打包配置回归（C13/C14）：
 *  - 随包 THIRD_PARTY_NOTICES.txt 内容齐全，奶蛙 NC / 自研 MIT / 依赖许可 / 用户图片责任；
 *  - 应用内「关于」读 renderer/shared/notices.js 常量，与随包文件要点一致；
 *  - package.json 的 build.files 显式含署名文件，产物排除 test/docs/.git；
 *  - ZIP 兜底脚本用 Python 标准库，不删除 electron 目录。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const notices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
const rendererNotices = fs.readFileSync(path.join(ROOT, 'renderer', 'shared', 'notices.js'), 'utf8');
const frogNotice = fs.readFileSync(path.join(ROOT, 'renderer', 'pet', 'skinS'.replace('S', 's'), 'naiwa-frog', 'NOTICE.md'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const zipScript = fs.readFileSync(path.join(ROOT, 'scripts', 'package-zip.py'), 'utf8');
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');

test('随包署名：奶蛙 PolyForm NC + 自研 MIT + Three/Electron + 用户图片责任', () => {
  for (const phrase of [
    'yugh6/Naiwa',
    'PolyForm Noncommercial License 1.0.0',
    '仅限个人非商业使用',
    '不得冒充原创',
    'MIT License',
    'Three.js 0.160.1',
    'Electron 20.16.0',
    '版权与合规性由上传者自行负责'
  ]) {
    assert.ok(notices.includes(phrase), `THIRD_PARTY_NOTICES.txt 缺少「${phrase}」`);
  }
  assert.ok(frogNotice.includes('PolyForm Noncommercial License 1.0.0'));
  assert.ok(frogNotice.includes('yugh6/Naiwa'));
});

test('应用内「关于」与随包署名要点一致，且被设置面板引用', () => {
  for (const phrase of ['PolyForm Noncommercial', 'MIT', 'yugh6/Naiwa', '用户上传内容']) {
    assert.ok(rendererNotices.includes(phrase), `notices.js 缺少「${phrase}」`);
  }
  const settings = fs.readFileSync(path.join(ROOT, 'renderer', 'panel', 'settings.js'), 'utf8');
  assert.match(settings, /from '\.\.\/shared\/notices\.js'/);
  assert.match(settings, /THIRD_PARTY_NOTICES/);
  assert.match(settings, /about-open/);
});

test('打包配置：产物含署名，排除 test/docs/.git；dist:zip 脚本就绪', () => {
  assert.ok(packageJson.build.files.includes('THIRD_PARTY_NOTICES.txt'), 'build.files 必须显式含署名文件');
  assert.deepEqual(packageJson.build.win.target, ['nsis']);
  assert.equal(packageJson.scripts['dist:zip'], 'python scripts/package-zip.py');
  assert.ok(!packageJson.build.files.some((item) => /^(test|docs|\.git)\//.test(item)), '产物不得包含测试/文档源码');

  assert.match(zipScript, /zipfile/);
  assert.match(zipScript, /ZIP_DEFLATED/);
  assert.match(zipScript, /WorkBuddy Desktop Pet-win32-x64\.zip/);
  assert.match(zipScript, /resources.*app/);
  assert.ok(!/rmtree\(\s*ROOT/.test(zipScript), 'ZIP 脚本不得删除项目根');
  assert.ok(!/rmtree\(\s*electron/.test(zipScript), 'ZIP 脚本不得删除 electron 目录');
});

test('README 说明下载安装、绿色版兜底、署名与隐私红线', () => {
  for (const phrase of ['安装包', '绿色版', 'PolyForm', 'MIT', '上传', '隐私']) {
    assert.ok(readme.includes(phrase), `README 缺少「${phrase}」`);
  }
});
