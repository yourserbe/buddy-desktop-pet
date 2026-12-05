'use strict';

/**
 * 系统托盘：使用代码生成的内嵌 PNG 图标（无外部图片依赖），
 * 菜单支持显示/隐藏 Buddy、打开聊天/待办/设置与退出。
 */

const zlib = require('node:zlib');
const { Menu, Tray, nativeImage, app } = require('electron');
const { IPC } = require('./constants');

const ICON_SIZE = 32;

/**
 * CRC32 校验（PNG chunk 需要）。
 * @param {Buffer} buffer 输入数据
 * @returns {number} 32 位无符号 CRC
 */
function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc ^= buffer[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 构造 PNG chunk。
 * @param {string} type chunk 类型
 * @param {Buffer} data chunk 数据
 * @returns {Buffer} 完整 chunk
 */
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, checksum]);
}

/**
 * 生成蓝紫渐变圆形 Buddy 托盘图标。
 * @returns {Electron.NativeImage} 托盘图标
 */
function createTrayImage() {
  const rowBytes = ICON_SIZE * 4 + 1;
  const raw = Buffer.alloc(rowBytes * ICON_SIZE);
  for (let y = 0; y < ICON_SIZE; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0; // PNG filter: none
    for (let x = 0; x < ICON_SIZE; x += 1) {
      const offset = rowStart + 1 + x * 4;
      const dx = x - ICON_SIZE / 2;
      const dy = y - ICON_SIZE / 2;
      const distance = Math.sqrt(dx * dx + dy * dy);
      const isEye = (Math.abs(x - 12) <= 1 && Math.abs(y - 13) <= 2)
        || (Math.abs(x - 21) <= 1 && Math.abs(y - 13) <= 2);
      if (distance <= 14) {
        raw[offset] = isEye ? 255 : Math.round(84 + y * 4);
        raw[offset + 1] = isEye ? 255 : Math.round(128 - y * 1.5);
        raw[offset + 2] = isEye ? 255 : 242;
        raw[offset + 3] = 255;
      } else {
        raw[offset] = 0;
        raw[offset + 1] = 0;
        raw[offset + 2] = 0;
        raw[offset + 3] = 0;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ICON_SIZE, 0);
  ihdr.writeUInt32BE(ICON_SIZE, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
  return nativeImage.createFromBuffer(png, { scaleFactor: 1 });
}

/**
 * 构建托盘菜单模板。显隐与手机分区展示，固定 Alt+C 与自定义显隐键分别标注注册状态。
 * 纯模板函数便于无 Electron 环境下回归菜单层级、快捷键与降级文案。
 *
 * v3.6.9：聊天 / 待办 / 设置 / 控制台全部改为「打开手机并切到手机内应用」。
 * 旧独立面板窗（winMgr.openPanel）不再作为入口——手机内已有同能力的全屏应用，
 * 开旧面板只会让人看到两套界面。只有地牢探险仍保留独立工具窗（它是游戏窗口，不是页面）。
 *
 * @param {object} options 菜单状态与动作
 * @returns {Array<object>} Electron MenuItemConstructorOptions[]
 */
function buildTrayMenu(options = {}) {
  const hotkey = typeof options.hotkey === 'string' ? options.hotkey : 'Alt+B';
  const phoneHotkey = typeof options.phoneHotkey === 'string' ? options.phoneHotkey : 'Alt+C';
  const registered = options.registered !== false;
  const phoneRegistered = options.phoneRegistered !== false;
  const visible = options.visible !== false;
  const toggle = typeof options.onToggle === 'function' ? options.onToggle : () => {};
  const openPhone = typeof options.onOpenPhone === 'function' ? options.onOpenPhone : () => {};
  const openApp = typeof options.onOpenApp === 'function' ? options.onOpenApp : () => {};
  const openDungeon = typeof options.openDungeon === 'function' ? options.openDungeon : () => {};
  const openConsole = typeof options.openConsole === 'function' ? options.openConsole : () => {};
  const onPlace = typeof options.onPlace === 'function' ? options.onPlace : () => {};
  const onFileHelp = typeof options.onFileHelp === 'function' ? options.onFileHelp : () => openConsole();
  const carry = options.carry && typeof options.carry === 'object' ? options.carry : null;
  const quit = typeof options.quit === 'function' ? options.quit : () => {};
  return [
    { label: 'BUDDY  ·  陪伴中心', enabled: false },
    {
      label: visible ? '◉  隐藏 Buddy 到托盘' : '◎  从托盘显示 Buddy',
      toolTip: visible ? '只隐藏桌宠，不退出软件' : '恢复桌宠显示',
      ...(registered ? { accelerator: hotkey } : {}),
      click: toggle
    },
    {
      label: '▣  打开 / 聚焦手机',
      toolTip: phoneRegistered ? `固定快捷键 ${phoneHotkey}` : `${phoneHotkey} 被占用，可继续从托盘打开`,
      ...(phoneRegistered ? { accelerator: phoneHotkey } : {}),
      click: openPhone
    },
    { type: 'separator' },
    { label: '◇  聊天', toolTip: '在手机内打开聊天', click: () => openApp('chat') },
    { label: '✓  待办事项', toolTip: '在手机内打开待办', click: () => openApp('todo') },
    { label: '⚙  设置', toolTip: '在手机内打开设置', click: () => openApp('settings') },
    { label: '⚔  地牢探险 · 星核之渊', toolTip: '独立游戏窗口', click: () => openDungeon() },
    { type: 'separator' },
    {
      label: registered ? `显隐快捷键：${hotkey}` : `显隐快捷键不可用：${hotkey} 被占用`,
      enabled: false,
      toolTip: '可在手机 Buddy 控制台修改显隐快捷键'
    },
    {
      label: phoneRegistered ? `手机快捷键：${phoneHotkey}（固定）` : `手机快捷键不可用：${phoneHotkey} 被占用`,
      enabled: false,
      toolTip: '托盘入口始终可用；Alt+C 不可用做显隐快捷键'
    },
    {
      label: '⌘  Buddy 控制台 / 使用说明',
      toolTip: '在手机中管理显隐、查看快捷键与软件说明',
      click: () => openConsole()
    },
    {
      label: carry ? `♻  放下「${carry.name || '文件'}」到桌面` : '♻  文件互动：当前未举起文件',
      toolTip: carry ? '不依赖右键菜单，直接让 Buddy 在当前位置放下' : '右键文件 → Buddy 举起文件（Win11 请开启经典菜单）',
      enabled: Boolean(carry),
      click: onPlace
    },
    {
      label: '🐾  桌面文件互动说明',
      toolTip: '查看 Windows 11 右键入口与托盘入口',
      click: onFileHelp
    },
    { type: 'separator' },
    { label: '×  退出 WorkBuddy', click: () => quit() }
  ];
}

/**
 * 创建托盘图标（分组菜单 + 固定手机快捷键 + 显隐状态与占用降级提示）。
 *
 * @param {object} winMgr 窗口管理器
 * @param {object} [options] 可选配置
 * @param {string} [options.hotkey] 当前生效的显隐快捷键
 * @param {boolean} [options.registered] 显隐快捷键是否注册成功
 * @param {string} [options.phoneHotkey] 固定手机快捷键
 * @param {boolean} [options.phoneRegistered] 手机快捷键是否注册成功
 * @param {function} [options.onToggle] 显隐切换回调（与全局快捷键共用）
 * @param {function} [options.onOpenPhone] 打开 / 聚焦手机并切页
 * @param {function} [options.getFileState] 返回文件互动状态，用于托盘展示「放下」
 * @param {function} [options.onPlace] 托盘触发「放下文件」
 * @param {function} [options.onFileHelp] 托盘触发「文件互动说明」
 * @param {object} [options.tools] 共享的工具窗口服务（避免开出第二个陪伴窗）
 * @returns {Tray} 托盘实例，附带 refresh(next) 用于设置变更后重建菜单
 */
function createTray(winMgr, options = {}) {
  const tray = new Tray(createTrayImage());
  tray.setToolTip('WorkBuddy Buddy · Alt+C 打开手机');

  const tools = options.tools || require('./tools').createToolService({});
  const status = {
    hotkey: typeof options.hotkey === 'string' ? options.hotkey : 'Alt+B',
    registered: options.registered !== false,
    phoneHotkey: typeof options.phoneHotkey === 'string' ? options.phoneHotkey : 'Alt+C',
    phoneRegistered: options.phoneRegistered !== false
  };

  const toggle = () => {
    if (typeof options.onToggle === 'function') options.onToggle();
    else if (winMgr.isVisible()) winMgr.hideToTray();
    else winMgr.show();
    tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenu(menuOptions())));
  };
  const openPhone = () => {
    if (typeof options.onOpenPhone === 'function') { options.onOpenPhone(); return; }
    try {
      const result = tools.openCompanion('phone');
      const existing = tools.getCompanionWindow && tools.getCompanionWindow();
      if (result && result.existing && existing && existing.webContents) {
        existing.webContents.send(IPC.COMPANION_NAVIGATE, { tab: 'phone' });
      }
    } catch { /* 窗口能力不可用时静默 */ }
  };
  /**
   * 打开 / 聚焦陪伴窗并切到手机内指定应用（v3.6.9）。
   * 窗口刚创建时渲染层还没拉到 state，导航会排队（companion.js 的 pendingNavigateApp）。
   * @param {string} appId 手机内应用 id（chat / todo / settings / buddy …）
   */
  const openPhoneApp = (appId) => {
    if (typeof options.onOpenApp === 'function') { options.onOpenApp(appId); return; }
    try {
      const result = tools.openCompanion('phone');
      const send = () => {
        const win = tools.getCompanionWindow && tools.getCompanionWindow();
        if (win && !win.isDestroyed() && win.webContents) {
          win.webContents.send(IPC.COMPANION_NAVIGATE, { tab: 'phone', app: appId });
        }
      };
      if (result && result.existing) send();
      else {
        const win = tools.getCompanionWindow && tools.getCompanionWindow();
        if (win && win.webContents && !win.webContents.isLoading()) send();
        else if (win && win.webContents) win.webContents.once('did-finish-load', send);
      }
    } catch { /* 窗口能力不可用时静默 */ }
  };
  const openFileHelp = () => {
    if (typeof options.onFileHelp === 'function') { options.onFileHelp(); return; }
    openPhoneApp('settings');
  };
  const safe = (fn) => { try { fn(); } catch { /* 窗口能力不可用时静默 */ } };
  const menuOptions = () => ({
    ...status,
    visible: typeof winMgr.isVisible === 'function' ? winMgr.isVisible() : true,
    carry: typeof options.getFileState === 'function' ? (options.getFileState().carry || null) : null,
    onToggle: toggle,
    onOpenPhone: openPhone,
    onOpenApp: openPhoneApp,
    onPlace: typeof options.onPlace === 'function' ? options.onPlace : () => {},
    onFileHelp: openFileHelp,
    onDungeon: () => safe(() => tools.openTool('dungeon')),
    openConsole: () => openPhoneApp('buddy'),
    quit: () => app.quit()
  });

  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenu(menuOptions())));
  tray.on('double-click', toggle);
  // 设置里改了快捷键后由 index.js 调用，菜单文字实时刷新。
  tray.refresh = (next = {}) => {
    if (typeof next.hotkey === 'string') status.hotkey = next.hotkey;
    if (typeof next.registered === 'boolean') status.registered = next.registered;
    if (typeof next.phoneHotkey === 'string') status.phoneHotkey = next.phoneHotkey;
    if (typeof next.phoneRegistered === 'boolean') status.phoneRegistered = next.phoneRegistered;
    tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenu(menuOptions())));
  };
  return tray;
}

module.exports = { createTray, buildTrayMenu, createTrayImage, crc32, pngChunk };
