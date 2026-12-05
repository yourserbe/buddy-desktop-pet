'use strict';

/**
 * 雷霆战机「角色形象 · 游戏账号」与「宝箱存放栏」UI 契约（v1.6.3）。
 *
 * 用户反馈：通关宝箱在结算页只提示「去商店开启」，但商店只有购买、没有开启入口，
 * 导致宝箱「找不到」。本契约守护三件事：
 *  1. 主菜单有常驻的「角色形象 · 宝箱存放栏」入口，并显示存放数量；
 *  2. 角色页能看到桌宠形象、等级、签到、每日任务、四维属性与战机加成；
 *  3. 存放栏 5 格、逐秒倒计时、到点才能开启，结算页/商店页都能直接跳过去。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const html = read('renderer/game/game.html');
const js = read('renderer/game/game.js');
const css = read('renderer/game/game.css');
const ipc = read('main/ipc.js');

test('主菜单与商店/结算页都有宝箱存放栏入口，不会再「找不到开启方式」', () => {
  assert.match(html, /id="home-profile"[^>]*>[^<]*角色形象[^<]*宝箱/, '主菜单必须有角色形象入口');
  assert.match(html, /id="home-chest-count"/, '主菜单入口需带存放数量占位');
  assert.match(html, /id="shop-to-chests"/, '商店页应能一键跳到存放栏');
  assert.match(html, /id="result-chests"/, '结算页应能一键跳到存放栏');
  assert.match(js, /\$\('#home-profile'\)\?\.addEventListener\('click', \(\) => showScreen\('profile'\)\)/);
  assert.match(js, /\$\('#shop-to-chests'\)\?\.addEventListener\('click', \(\) => showScreen\('profile'\)\)/);
  assert.match(js, /\$\('#result-chests'\)\?\.addEventListener\('click', \(\) => showScreen\('profile'\)\)/);
  // 主菜单按钮直接显示存放数量，通关后立刻可见。
  assert.match(js, /\$\{count\}\/\$\{chestSlots\(\)\}/);
});

test('角色形象页：桌宠立绘 / 等级经验 / 签到 / 每日任务 / 四维加成齐全', () => {
  for (const id of [
    'screen-profile', 'profile-avatar-img', 'profile-name', 'profile-level', 'profile-exp',
    'profile-points', 'profile-attrs', 'profile-checkin', 'profile-checkin-btn',
    'profile-tasks', 'profile-plane'
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `缺少 #${id}`);
  }
  assert.match(js, /function renderProfile\(\)/, '应有 renderProfile');
  assert.match(js, /API\.roleCheckin\(\)/, '签到应走角色养成 IPC');
  assert.match(js, /API\.roleTaskDone\(btn\.dataset\.task\)/, '每日任务应走角色养成 IPC');
  assert.match(js, /API\.roleAllocate\(btn\.dataset\.attr\)/, '属性加点应走角色养成 IPC');
  assert.match(js, /buddy:\/\/userdata\/user-roles\//, '自定义桌宠形象走 buddy://userdata 协议');
  assert.match(js, /\.\.\/pet\/skins\//, '内置 2D 形象走 pet/skins');
  assert.match(js, /四维属性已计入最终数值/, '应说明属性对战机的加成');
});

test('宝箱存放栏：5 格、逐秒倒计时、到点才能开启', () => {
  assert.match(html, /id="chest-slots"/);
  assert.match(html, /id="chest-count"/);
  assert.match(js, /function renderChests\(\)/, '应有 renderChests');
  assert.match(js, /function updateChestTimers\(\)/, '应有倒计时刷新');
  assert.match(js, /setInterval\(updateChestTimers, 1000\)/, '每秒刷新倒计时');
  assert.match(js, /API\.gameAction\('chestOpen', \{ chestId: btn\.dataset\.chestOpen \}\)/, '开启走主进程校验');
  assert.match(js, /data-ready-at="\$\{Number\(chest\.readyAt\) \|\| 0\}"/, '槽位需带 readyAt 供倒计时');
  assert.match(js, /btn\.disabled = !ready/, '未到时间必须禁用开启按钮');
  assert.match(css, /\.chest-slots \{ display: grid; grid-template-columns: repeat\(5,/, '存放栏必须 5 列');
});

test('主进程下发账号与完整养成档案，并支持 chestOpen 动作', () => {
  assert.match(ipc, /profile,\s*\n\s*\/\/ 账号形象/, 'GAME_STATE 应下发完整养成档案');
  assert.match(ipc, /account: \{[\s\S]*?name: petNameFor\(/, 'GAME_STATE 应下发桌宠名字');
  assert.match(ipc, /case 'chestOpen': return svc\.openChest\(p\.chestId\);/, 'GAME_ACTION 应支持 chestOpen');
});

test('结算页按存放栏结果显示文案，满栏时说明折算补偿', () => {
  assert.match(js, /reward\.chest \|\| reward\.chestOverflow/, '结算需区分入栏与满栏补偿');
  assert.match(js, /已存入宝箱存放栏/, '入栏提示');
  assert.match(js, /存放栏已满，\$\{def\.name \|\| '宝箱'\}已折算为/, '满栏补偿提示');
  assert.match(js, /const chestBtn = \$\('#result-chests'\);[\s\S]*?classList\.remove\('is-hidden'\)/,
    '有宝箱时显示「去宝箱存放栏」按钮');
});
