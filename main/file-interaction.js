'use strict';

/**
 * 桌宠文件互动：举起 / 放下 / 摧毁 / 大嘴巴吞吐。
 *
 * 安全边界：
 * - 只接受绝对文件系统路径，拒绝盘符根、系统目录、AppData、回收站、符号链接。
 * - 举起 / 吞吐仅添加 Hidden 属性并记录原属性；应用退出或下次启动时自动恢复。
 * - 放下前先把文件备份到 userData，再移动到桌面，避免跨卷移动失败造成丢失。
 * - 摧毁必须输入准确短语「永久删除」，且只在坠落动画完成后执行。
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const DESTROY_PHRASE = '永久删除';

function createFileInteractionService(deps = {}) {
  const fsImpl = deps.fs || fs;
  const exec = deps.execFile || execFile;
  const userDataDir = deps.userDataDir || '';
  const desktopDir = deps.desktopDir || '';
  const winMgr = deps.winMgr || null;
  const emit = typeof deps.emit === 'function' ? deps.emit : () => {};
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const platform = deps.platform || process.platform;
  const stateDir = path.join(userDataDir, 'file-interaction');
  const carryFile = path.join(stateDir, 'carry.json');
  const carryNameFile = path.join(stateDir, 'carry-name.txt');
  const chompFile = path.join(stateDir, 'chomp.json');
  let carry = null;
  let pendingCarry = null;
  let pendingChomp = null;
  let busy = false;
  let pendingDestroy = null;

  function ensureDirs() {
    fsImpl.mkdirSync(stateDir, { recursive: true });
  }

  function fail(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function normalizePath(value) {
    if (typeof value !== 'string' || !value.trim()) throw fail('E_INVALID_ARG', '文件路径不能为空');
    const raw = value.trim().replace(/^file:\/\//i, '');
    if (!path.isAbsolute(raw)) throw fail('E_INVALID_ARG', '只接受绝对文件路径');
    return path.normalize(raw);
  }

  function isSafePath(value) {
    const normalized = path.normalize(value);
    const lower = normalized.toLowerCase();
    const root = path.parse(normalized).root.toLowerCase();
    if (lower === root) return false;
    if (userDataDir && lower.startsWith(path.normalize(userDataDir).toLowerCase() + path.sep)) return false;
    const blocked = [
      '\\windows', '\\program files', '\\program files (x86)', '\\programdata',
      '\\systemvolumeinformation', '\\$recycle.bin', '\\appdata\\local\\temp',
      '\\users\\default', '\\config\\systemprofile'
    ];
    if (blocked.some((part) => lower.includes(part))) return false;
    return true;
  }

  function inspectPath(value) {
    const target = normalizePath(value);
    if (!isSafePath(target)) throw fail('E_PATH_DENIED', '系统关键路径或应用数据目录不允许操作');
    let stat;
    try {
      stat = fsImpl.lstatSync(target);
    } catch {
      throw fail('E_FILE_NOT_FOUND', '文件或文件夹不存在');
    }
    if (stat.isSymbolicLink()) throw fail('E_PATH_DENIED', '符号链接和 Junction 不允许操作');
    return { target, stat, name: path.basename(target), isDir: stat.isDirectory() };
  }

  function runAttrib(args) {
    return new Promise((resolve, reject) => {
      exec('attrib', args, { windowsHide: true, timeout: 10000 }, (error, stdout) => {
        if (error) reject(error);
        else resolve(String(stdout || ''));
      });
    });
  }

  async function readAttributes(target) {
    try {
      const output = await runAttrib([target]);
      return output.trim().split(/\s+/)[0] || '';
    } catch {
      return '';
    }
  }

  async function hide(target) {
    await runAttrib(['+H', target]);
  }

  async function unhide(target) {
    await runAttrib(['-H', target]);
  }

  function saveCarry(item) {
    ensureDirs();
    fsImpl.writeFileSync(carryFile, JSON.stringify(item, null, 2), 'utf8');
    fsImpl.writeFileSync(carryNameFile, item.name, 'utf8');
    carry = item;
  }

  function clearCarry() {
    carry = null;
    pendingCarry = null;
    for (const file of [carryFile, carryNameFile]) {
      try { fsImpl.unlinkSync(file); } catch { /* 不存在时忽略 */ }
    }
  }

  function saveChomp(item) {
    ensureDirs();
    fsImpl.writeFileSync(chompFile, JSON.stringify(item, null, 2), 'utf8');
  }

  function clearChomp() {
    pendingChomp = null;
    try { fsImpl.unlinkSync(chompFile); } catch { /* 不存在时忽略 */ }
  }

  function publicFile(item) {
    return item ? { id: item.id, path: item.path, name: item.name, isDir: item.isDir, ext: path.extname(item.name).toLowerCase() } : null;
  }

  function send(type, payload = {}) {
    emit('file-interaction:event', { type, ...payload });
  }

  /**
   * 让桌宠走到目标点。
   *
   * v3.7.1：坐标缺失时**保持原地**，不再回退到 (0, 0)。
   * 旧实现 `Number(x) || 0` 会把 undefined / NaN 变成 0，桌宠会被甩到屏幕左上角
   * （用户看到的「乱定位」之一）。0 是合法坐标（左上角），不能与「缺失」混为一谈。
   *
   * @param {number} x 屏幕逻辑坐标 X
   * @param {number} y 屏幕逻辑坐标 Y
   * @param {number} [duration] 动画时长（毫秒）
   * @returns {Promise<void>}
   */
  async function movePet(x, y, duration = 850) {
    if (!winMgr || typeof winMgr.moveToScreen !== 'function') return;
    if (typeof winMgr.show === 'function') winMgr.show();
    const targetX = Number(x);
    const targetY = Number(y);
    // 坐标非法时保持原地，绝不甩到 (0, 0)。
    if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) return;
    await winMgr.moveToScreen(targetX, targetY, duration);
  }

  async function startCarry(request) {
    if (carry) throw fail('E_BUSY', 'Buddy 已经举着一个文件，请先放下');
    const info = inspectPath(request.paths && request.paths[0]);
    const id = String(request.id || `carry-${now()}`);
    const item = { id, path: info.target, name: info.name, isDir: info.isDir, attributes: await readAttributes(info.target), target: { x: request.x, y: request.y } };
    // v3.4.4：立即隐藏并落盘，不依赖桌宠动画回执。
    // 旧版把这一步放在 carryLifted 回执里，一旦动画被打断 / IPC 回执丢失，
    // 就会出现「桌宠显示举着但系统里没有记录」的假状态，导致托盘和右键都无法放下。
    try {
      await hide(item.path);
      saveCarry(item);
    } catch (error) {
      throw error;
    }
    pendingCarry = item;
    await movePet(item.target.x, item.target.y, 900);
    send('carryLift', { id, file: publicFile(item) });
  }

  async function finishCarry(id) {
    const item = pendingCarry;
    if (!item || item.id !== id) {
      // 状态已由 startCarry 落盘：重复回执直接按幂等成功处理。
      if (carry && carry.id === id) return { ok: true, file: publicFile(carry) };
      throw fail('E_INVALID_ARG', '举起任务已失效');
    }
    pendingCarry = null;
    send('carryDone', { id, file: publicFile(item) });
    return { ok: true, file: publicFile(item) };
  }

  function uniqueDesktopPath(name) {
    const ext = path.extname(name);
    const base = ext ? name.slice(0, -ext.length) : name;
    let target = path.join(desktopDir, name);
    let index = 2;
    while (fsImpl.existsSync(target)) {
      target = path.join(desktopDir, `${base} (${index})${ext}`);
      index += 1;
    }
    return target;
  }

  async function backupFile(item) {
    const backupDir = path.join(stateDir, 'backups', item.id);
    fsImpl.mkdirSync(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, item.name);
    await fsImpl.promises.cp(item.path, backupPath, { recursive: true, errorOnExist: true, force: false });
    return backupPath;
  }

  async function startPlace(request) {
    if (!carry) throw fail('E_NO_CARRY', 'Buddy 现在没有举着文件');
    const item = { ...carry, target: { x: request.x, y: request.y } };
    await movePet(item.target.x, item.target.y, 700);
    send('placeDrop', { id: item.id, file: publicFile(item) });
  }

  async function finishPlace(id) {
    const item = carry;
    if (!item || item.id !== id) throw fail('E_INVALID_ARG', '放下任务已失效');
    if (!fsImpl.existsSync(item.path)) throw fail('E_FILE_NOT_FOUND', '原文件已被外部移动或删除');
    let destination = item.path;
    if (path.normalize(path.dirname(item.path)).toLowerCase() !== path.normalize(desktopDir).toLowerCase()) {
      const backupPath = await backupFile(item);
      destination = uniqueDesktopPath(item.name);
      try {
        await fsImpl.promises.rename(item.path, destination);
      } catch (error) {
        if (error && error.code !== 'EXDEV') throw error;
        await fsImpl.promises.cp(item.path, destination, { recursive: true, errorOnExist: true, force: false });
        await fsImpl.promises.rm(item.path, { recursive: item.isDir, force: false });
      }
      item.backupPath = backupPath;
    }
    await unhide(destination);
    clearCarry();
    send('placeDone', { id, file: { ...publicFile(item), destination } });
    return { ok: true, destination };
  }

  /** 大嘴巴吞吐：隐藏文件并播放吞入/吐出动画，结束后原样恢复。 */
  async function startChomp(request) {
    if (pendingChomp) throw fail('E_BUSY', 'Buddy 正在吞吐另一个文件');
    const info = inspectPath(request.paths && request.paths[0]);
    const id = String(request.id || `chomp-${now()}`);
    const item = {
      id,
      path: info.target,
      name: info.name,
      isDir: info.isDir,
      attributes: await readAttributes(info.target),
      target: { x: request.x, y: request.y }
    };
    pendingChomp = item;
    try {
      await movePet(item.target.x, item.target.y, 600);
      await hide(item.path);
      saveChomp(item);
    } catch (error) {
      pendingChomp = null;
      throw error;
    }
    send('chompStart', { id, file: publicFile(item) });
    return { ok: true, id, file: publicFile(item) };
  }

  async function finishChomp(id) {
    const item = pendingChomp;
    if (!item || item.id !== id) throw fail('E_INVALID_ARG', '吞吐任务已失效');
    await unhide(item.path);
    clearChomp();
    send('chompDone', { id, file: publicFile(item) });
    return { ok: true, file: publicFile(item) };
  }

  async function startDestroy(request) {
    const source = carry && carry.path === normalizePath(request.paths && request.paths[0])
      ? carry
      : inspectPath(request.paths && request.paths[0]);
    const item = {
      id: String(request.id || `destroy-${now()}`),
      path: source.path || source.target,
      name: source.name,
      isDir: source.isDir,
      attributes: source.attributes || await readAttributes(source.path),
      target: { x: request.x, y: request.y }
    };
    pendingDestroy = item;
    send('destroyConfirm', { id: item.id, file: publicFile(item), phrase: DESTROY_PHRASE });
    return { ok: true, awaitingConfirmation: true, id: item.id };
  }

  async function confirmDestroy(id, phrase) {
    if (!pendingDestroy || pendingDestroy.id !== id) throw fail('E_INVALID_ARG', '摧毁确认已失效');
    if (phrase !== DESTROY_PHRASE) throw fail('E_NO_ACK', '请输入「永久删除」完成二次确认');
    const item = pendingDestroy;
    await movePet(item.target.x, Math.max(0, item.target.y - 220), 650);
    send('destroyImpact', { id, file: publicFile(item) });
    return { ok: true, id };
  }

  async function finishDestroy(id) {
    const item = pendingDestroy;
    if (!item || item.id !== id) throw fail('E_INVALID_ARG', '摧毁任务已失效');
    const info = inspectPath(item.path);
    await fsImpl.promises.rm(info.target, { recursive: info.isDir, force: false, maxRetries: 2 });
    if (carry && carry.path === info.target) clearCarry();
    pendingDestroy = null;
    send('destroyDone', { id, file: publicFile(item) });
    return { ok: true, deleted: publicFile(item) };
  }

  function cancelDestroy(id) {
    if (pendingDestroy && (!id || pendingDestroy.id === id)) pendingDestroy = null;
    return { ok: true };
  }

  async function handleRequest(request = {}) {
    if (busy) throw fail('E_BUSY', 'Buddy 正在处理上一个文件互动');
    if (!['carry', 'place', 'destroy', 'chomp'].includes(request.action)) throw fail('E_INVALID_ARG', '未知文件互动动作');
    busy = true;
    try {
      if (request.action === 'carry') return await startCarry(request);
      if (request.action === 'place') return await startPlace(request);
      if (request.action === 'chomp') return await startChomp(request);
      return await startDestroy(request);
    } finally {
      busy = false;
    }
  }

  async function rendererAction(payload = {}) {
    const { id, action, phrase } = payload;
    if (action === 'carryLifted') return finishCarry(id);
    if (action === 'placeDropped') return finishPlace(id);
    if (action === 'chompDone') return finishChomp(id);
    if (action === 'destroyConfirmed') return confirmDestroy(id, phrase);
    if (action === 'destroyImpactDone') return finishDestroy(id);
    if (action === 'destroyCancelled') return cancelDestroy(id);
    throw fail('E_INVALID_ARG', '未知文件互动回执');
  }

  async function readShellRequest(filePath) {
    const target = normalizePath(filePath);
    let raw = '';
    try { raw = fsImpl.readFileSync(target, 'utf8'); } catch { throw fail('E_FILE_NOT_FOUND', '右键请求文件不存在'); }
    let request;
    try { request = JSON.parse(raw); } catch { throw fail('E_INVALID_ARG', '右键请求格式错误'); }
    try { fsImpl.unlinkSync(target); } catch { /* 已读取即可 */ }
    if (!request || request.source !== 'shell') throw fail('E_INVALID_ARG', '非法右键请求来源');
    return handleRequest(request);
  }

  async function restoreCarryOnStartup() {
    let restored = false;
    if (fsImpl.existsSync(carryFile)) {
      try {
        const item = JSON.parse(fsImpl.readFileSync(carryFile, 'utf8'));
        if (item && typeof item.path === 'string' && fsImpl.existsSync(item.path)) await unhide(item.path);
      } catch { /* 恢复失败不阻塞启动 */ }
      clearCarry();
      restored = true;
    }
    if (fsImpl.existsSync(chompFile)) {
      try {
        const item = JSON.parse(fsImpl.readFileSync(chompFile, 'utf8'));
        if (item && typeof item.path === 'string' && fsImpl.existsSync(item.path)) await unhide(item.path);
      } catch { /* 恢复失败不阻塞启动 */ }
      clearChomp();
      restored = true;
    }
    return { restored };
  }

  /** 退出前同步恢复隐藏属性，避免异常退出后文件一直不可见。 */
  function restoreCarrySync() {
    let restored = false;
    for (const stateFile of [carryFile, chompFile]) {
      if (!fsImpl.existsSync(stateFile)) continue;
      try {
        const item = JSON.parse(fsImpl.readFileSync(stateFile, 'utf8'));
        if (item && typeof item.path === 'string' && fsImpl.existsSync(item.path) && platform === 'win32') {
          execFileSync('attrib', ['-H', item.path], { windowsHide: true, timeout: 5000, stdio: 'ignore' });
        }
      } catch { /* 恢复失败不阻塞退出 */ }
      if (stateFile === carryFile) clearCarry();
      else clearChomp();
      restored = true;
    }
    return { restored };
  }

  return {
    handleRequest,
    rendererAction,
    readShellRequest,
    restoreCarryOnStartup,
    restoreCarrySync,
    cancelDestroy,
    getState: () => ({ carry: publicFile(carry), busy, pendingChomp: publicFile(pendingChomp), pendingDestroy: publicFile(pendingDestroy) }),
    DESTROY_PHRASE
  };
}

module.exports = { createFileInteractionService, DESTROY_PHRASE };
