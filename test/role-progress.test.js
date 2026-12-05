'use strict';

/**
 * 角色养成服务单测：档案归一化 / 升级 / 加点 / 签到连续天数 / 每日任务幂等。
 * 注入临时目录与假时钟，不触碰用户数据，零网络。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createRoleProgressService,
  dateKey,
  isDateKey,
  normalizeProfile,
  ATTRS,
  DAILY_TASKS
} = require('../main/role-progress');

/** 建一个隔离的临时目录 + 可控时钟。 */
function setup(startTs = Date.UTC(2026, 11, 2, 4, 0, 0)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'role-progress-test-'));
  let clock = startTs;
  const svc = createRoleProgressService({ dir, now: () => clock });
  return {
    svc,
    dir,
    advance: (ms) => { clock += ms; },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  };
}

test('日期键：本地时区格式 + 校验严格，拒绝畸形输入', () => {
  assert.match(dateKey(new Date(2026, 0, 5, 10, 0, 0).getTime()), /^2026-01-05$/);
  assert.ok(isDateKey('2026-12-02'));
  assert.ok(!isDateKey('2026-2-2'));
  assert.ok(!isDateKey('2026-12-02T00:00:00Z'));
  assert.ok(!isDateKey(123));
});

test('档案归一化：坏字段回落默认，不因损坏数据崩溃', () => {
  assert.deepEqual(normalizeProfile(null), {
    level: 1, exp: 0, points: 0,
    attrs: { power: 0, agility: 0, wisdom: 0, charm: 0 },
    lastCheckin: '', streak: 0, totalCheckins: 0, tasks: {}
  });
  const fixed = normalizeProfile({
    level: -5, exp: 'abc', points: 3.7,
    attrs: { power: -10, agility: 2, wisdom: 'x', charm: 99999 },
    lastCheckin: 'bad', streak: -2, totalCheckins: 4,
    tasks: { '2026-01-01': { done: ['chat', 'evil', 'chat'] }, bad: { done: ['todo'] } }
  });
  assert.equal(fixed.level, 1);
  assert.equal(fixed.exp, 0);
  assert.equal(fixed.points, 0, '非整数属性点回落默认');
  assert.equal(fixed.attrs.power, 0);
  assert.equal(fixed.attrs.agility, 2);
  assert.equal(fixed.attrs.wisdom, 0);
  assert.equal(fixed.attrs.charm, 9999);
  assert.equal(fixed.lastCheckin, '');
  assert.equal(fixed.streak, 0);
  assert.deepEqual(fixed.tasks['2026-01-01'].done, ['chat'], '未知任务过滤且去重');
  assert.ok(!('bad' in fixed.tasks), '非法日期键丢弃');
});

test('角色 id 校验：合法 uuid / 内置皮肤名通过，路径穿越与注入被拒', () => {
  const { svc, cleanup } = setup();
  try {
    assert.equal(svc.get('550e8400-e29b-41d4-a716-446655440000').level, 1);
    assert.equal(svc.get('rich-cat').level, 1);
    assert.throws(() => svc.get('../evil'), /id 不合法/);
    assert.throws(() => svc.get('a/b'), /id 不合法/);
    assert.throws(() => svc.get(''), /id 不合法/);
  } finally {
    cleanup();
  }
});

test('升级：经验达到阈值升级，每级奖励 3 点属性点', () => {
  const { svc, cleanup } = setup();
  try {
    let p = svc.get('hero');
    assert.equal(p.level, 1);
    assert.equal(p.expToNext, 100);
    // Lv1→Lv2 需 100 exp，再给 50 留在 Lv2。
    p = svc.addExp('hero', 150);
    assert.equal(p.level, 2);
    assert.equal(p.exp, 50);
    assert.equal(p.expToNext, 200);
    assert.equal(p.points, 3, '升 1 级奖励 3 点');
    assert.throws(() => svc.addExp('hero', -10), /经验值不合法/);
    assert.throws(() => svc.addExp('hero', 99999), /经验值不合法/);
  } finally {
    cleanup();
  }
});

test('加点：消耗 1 属性点，四维白名单校验，点数不足报错', () => {
  const { svc, cleanup } = setup();
  try {
    assert.throws(() => svc.allocate('hero', 'power'), /没有可用的属性点/);
    svc.addExp('hero', 100); // +3 点
    let p = svc.allocate('hero', 'power');
    assert.equal(p.attrs.power, 1);
    assert.equal(p.points, 2);
    p = svc.allocate('hero', 'charm');
    assert.equal(p.attrs.charm, 1);
    assert.equal(p.points, 1);
    assert.throws(() => svc.allocate('hero', 'evil'), /属性类型不合法/);
    assert.throws(() => svc.allocate('hero', 'constructor'), /属性类型不合法/);
    assert.equal(ATTRS.length, 4);
  } finally {
    cleanup();
  }
});

test('签到：当日幂等，连续天数累加，断签重置为 1，+20 经验', () => {
  const { svc, advance, cleanup } = setup();
  try {
    let r = svc.checkin('hero');
    assert.equal(r.already, false);
    assert.equal(r.profile.checkin.streak, 1);
    assert.equal(r.profile.exp, 20);
    // 同日重复签到不重复奖励。
    r = svc.checkin('hero');
    assert.equal(r.already, true);
    assert.equal(r.profile.exp, 20);
    assert.equal(r.profile.checkin.total, 1);
    // 次日：连续 +1。
    advance(24 * 60 * 60 * 1000);
    r = svc.checkin('hero');
    assert.equal(r.profile.checkin.streak, 2);
    assert.equal(r.profile.checkin.total, 2);
    assert.equal(r.profile.exp, 40);
    // 跳过一天后再签：断签重置为 1。
    advance(48 * 60 * 60 * 1000);
    r = svc.checkin('hero');
    assert.equal(r.profile.checkin.streak, 1);
    assert.equal(r.profile.checkin.total, 3);
  } finally {
    cleanup();
  }
});

test('每日任务：完成奖励经验，重复点击幂等，未知任务拒绝', () => {
  const { svc, cleanup } = setup();
  try {
    let r = svc.completeTask('hero', 'chat');
    assert.equal(r.already, false);
    assert.equal(r.profile.exp, DAILY_TASKS.chat);
    r = svc.completeTask('hero', 'chat');
    assert.equal(r.already, true);
    assert.equal(r.profile.exp, DAILY_TASKS.chat, '重复完成不重复奖励');
    r = svc.completeTask('hero', 'todo');
    assert.equal(r.profile.exp, DAILY_TASKS.chat + DAILY_TASKS.todo);
    assert.throws(() => svc.completeTask('hero', 'evil'), /任务类型不合法/);
    assert.throws(() => svc.completeTask('hero', '__proto__'), /任务类型不合法/);
  } finally {
    cleanup();
  }
});

test('get 附带当日任务状态，跨天自动重置；remove 清理档案', () => {
  const { svc, advance, cleanup } = setup();
  try {
    svc.completeTask('hero', 'interact');
    let p = svc.get('hero');
    assert.equal(p.tasks.find((t) => t.id === 'interact').done, true);
    assert.equal(p.tasks.length, 3);
    advance(24 * 60 * 60 * 1000);
    p = svc.get('hero');
    assert.equal(p.tasks.find((t) => t.id === 'interact').done, false, '新的一天任务重置');
    assert.equal(svc.remove('hero'), true);
    assert.equal(svc.get('hero').level, 1, '删除后回到全新档案');
    assert.equal(svc.remove('hero'), false, '重复删除幂等');
  } finally {
    cleanup();
  }
});

test('落盘原子写 + 损坏 JSON 回落：重启服务数据仍在，坏文件不崩溃', () => {
  const { svc, dir, cleanup } = setup();
  try {
    svc.addExp('hero', 350); // 100(Lv1→2) + 200(Lv2→3) = 300，余 50
    // 用新实例读同一目录（模拟应用重启）。
    const svc2 = createRoleProgressService({ dir });
    assert.equal(svc2.get('hero').level, 3);
    assert.ok(fs.existsSync(path.join(dir, 'progress.json')));
    // 写坏文件后新实例应回落空档案而不是抛错。
    fs.writeFileSync(path.join(dir, 'progress.json'), '{broken', 'utf8');
    const svc3 = createRoleProgressService({ dir });
    assert.equal(svc3.get('hero').level, 1);
  } finally {
    cleanup();
  }
});
