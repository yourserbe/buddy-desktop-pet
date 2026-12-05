'use strict';

/**
 * 桌面嵌入桥（Windows WorkerW 方案，Wallpaper Engine 同款原理）：
 * 核心原则——壁纸必须挂进「可见的、且 z 序在图标层之下」的独立 WorkerW。
 *
 * 历史缺陷（v3.6.4 及以前）：FindHost() 找到的是「包含 SHELLDLL_DefView 的窗口」，
 * Win11 上该窗口通常是 Progman，脚本会再找 Progman 下独立的 WorkerW，恰好正确；
 * 但 Win10 上 DefView 通常挂在 WorkerW 里，脚本就把壁纸挂进这个**图标层宿主**，
 * 壁纸与 DefView 成为兄弟窗口，于是盖住桌面图标并吞掉右键。
 *
 * 现在的选点规则（与桌面结构无关，只认 z 序）：
 * 1. 找到图标层宿主（SHELLDLL_DefView 的父窗口：Progman 或 WorkerW）；
 * 2. 在顶层窗口中按 z 序列出宿主**之后**（即更靠下）的 WorkerW，且自身不含
 *    DefView、可见、接近全屏 —— 取其中最靠下的一个挂入；
 * 3. 若没有顶层候选（Win11 常见：DefView 在 Progman 内），再找 Progman 里位于
 *    DefView 之后、可见且全屏的 WorkerW 子窗口；
 * 4. 仍找不到则发 0x052C 让 Explorer 生成 WorkerW 并重试（异步生成，需等待）；
 * 5. 仍找不到就返回失败，由 wallpaper 服务做「鼠标穿透」兜底，绝不盖住桌面交互。
 *
 * SetParent 跨进程改父会让窗口隐藏，因此挂入后必须 MoveWindow + ShowWindow 重新显示；
 * 挂入后 HWND_BOTTOM 压到父窗口底层。注意：跨进程 SetParent 在部分 Win11 环境
 * 只改 owner / z 序，GetParent 仍为 0，不能用它判定失败（v3.6.5 回归根因）。
 *
 * 实现说明：不引入原生模块，通过 PowerShell + Add-Type P/Invoke 一次性完成；
 * 仅 Windows 平台启用，任何失败（PS 缺失/超时/结构异常）都安全回落，
 * 绝不影响应用主流程。每次执行结果写入 logFile（若提供），便于排查挂载点。
 */

const fs = require('node:fs');
const { spawn } = require('node:child_process');

/** Attach 脚本模板（HWND 运行时替换；仅 ASCII，避免编码问题）。 */
const SCRIPT_TEMPLATE = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -TypeDefinition @'",
  'using System;',
  'using System.Collections.Generic;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'public static class DesktopEmbed {',
  '  [DllImport("user32.dll", CharSet = CharSet.Auto)]',
  '  public static extern IntPtr FindWindow(string cls, string win);',
  '  [DllImport("user32.dll", CharSet = CharSet.Auto)]',
  '  public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string win);',
  '  [DllImport("user32.dll", SetLastError = true)]',
  '  public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);',
  '  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);',
  '  [DllImport("user32.dll")]',
  '  public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);',
  '  [DllImport("user32.dll")]',
  '  public static extern bool SetParent(IntPtr child, IntPtr parent);',
  '  [DllImport("user32.dll")]',
  '  public static extern bool ShowWindow(IntPtr hWnd, int cmd);',
  '  [DllImport("user32.dll")]',
  '  public static extern bool MoveWindow(IntPtr hWnd, int x, int y, int w, int h, bool repaint);',
  '  [DllImport("user32.dll")]',
  '  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int w, int h, uint flags);',
  '  [DllImport("user32.dll")]',
  '  public static extern bool IsWindowVisible(IntPtr hWnd);',
  '  [DllImport("user32.dll")]',
  '  public static extern bool IsWindow(IntPtr hWnd);',
  '  [DllImport("user32.dll")]',
  '  public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  public struct RECT { public int Left, Top, Right, Bottom; }',
  '  [DllImport("user32.dll")]',
  '  public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);',
  '  // 实测部分 Win11 上 FindWindow("Progman", null) 返回 0，',
  '  // 而 EnumWindows 能稳定枚举到 Progman，因此统一用枚举方式定位。',
  '  public static IntPtr FindProgman() {',
  '    IntPtr found = IntPtr.Zero;',
  '    EnumWindows(delegate(IntPtr h, IntPtr l) {',
  '      if (ClassOf(h) == "Progman") { found = h; return false; }',
  '      return true;',
  '    }, IntPtr.Zero);',
  '    return found;',
  '  }',
  '  public static string ClassOf(IntPtr h) {',
  '    StringBuilder sb = new StringBuilder(256);',
  '    GetClassName(h, sb, 256);',
  '    return sb.ToString();',
  '  }',
  '  // 图标层宿主：包含 SHELLDLL_DefView 的顶层窗口（Win10=WorkerW，Win11=Progman）。',
  '  public static IntPtr FindIconHost() {',
  '    IntPtr host = IntPtr.Zero;',
  '    EnumWindows(delegate(IntPtr h, IntPtr l) {',
  '      string c = ClassOf(h);',
  '      if (c == "WorkerW" || c == "Progman") {',
  '        if (FindWindowEx(h, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero) { host = h; return false; }',
  '      }',
  '      return true;',
  '    }, IntPtr.Zero);',
  '    return host;',
  '  }',
  '  // 可用挂载点：可见、接近全屏、自身不含图标层。',
  '  public static bool IsUsable(IntPtr h) {',
  '    if (h == IntPtr.Zero || !IsWindow(h) || !IsWindowVisible(h)) return false;',
  '    if (FindWindowEx(h, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero) return false;',
  '    RECT r;',
  '    if (!GetWindowRect(h, out r)) return false;',
  '    return (r.Right - r.Left) > 200 && (r.Bottom - r.Top) > 150;',
  '  }',
  '  // EnumWindows 按 z 序自顶向下：宿主之后出现的 WorkerW 才在图标层之下。',
  '  private static IntPtr TopLevelHostBelow(IntPtr iconHost) {',
  '    List<IntPtr> list = new List<IntPtr>();',
  '    bool passed = iconHost == IntPtr.Zero;',
  '    EnumWindows(delegate(IntPtr h, IntPtr l) {',
  '      if (!passed) { if (h == iconHost) passed = true; return true; }',
  '      if (ClassOf(h) == "WorkerW" && IsUsable(h)) list.Add(h);',
  '      return true;',
  '    }, IntPtr.Zero);',
  '    // 取 z 序最靠下的一个，远离图标层和其他覆盖窗口。',
  '    if (list.Count == 0) return IntPtr.Zero;',
  '    return list[list.Count - 1];',
  '  }',
  '  public static IntPtr FindWallpaperHost(IntPtr iconHost, IntPtr progman) {',
  '    // 1) Win10 常见：DefView 在顶层 WorkerW 内，挂到它下面那个空 WorkerW。',
  '    IntPtr target = TopLevelHostBelow(iconHost);',
  '    if (target != IntPtr.Zero) return target;',
  '    // 2) Win11 常见：DefView 在 Progman 内，挂到 DefView 之后的 WorkerW 子窗口。',
  '    if (progman != IntPtr.Zero) {',
  '      IntPtr defView = FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);',
  '      IntPtr cur = FindWindowEx(progman, defView, "WorkerW", null);',
  '      while (cur != IntPtr.Zero) {',
  '        if (cur != iconHost && IsUsable(cur)) return cur;',
  '        cur = FindWindowEx(progman, cur, "WorkerW", null);',
  '      }',
  '    }',
  '    return IntPtr.Zero;',
  '  }',
  '  public static string Attach(IntPtr hwnd) {',
  '    try {',
  '      IntPtr progman = FindProgman();',
  '      IntPtr iconHost = FindIconHost();',
  '      IntPtr target = FindWallpaperHost(iconHost, progman);',
  '      if (target == IntPtr.Zero && progman != IntPtr.Zero) {',
  '        // 某些环境 WorkerW 由 Explorer 异步生成：请求后重试（最多 20 x 150ms）。',
  '        IntPtr res;',
  '        SendMessageTimeout(progman, 0x052C, IntPtr.Zero, IntPtr.Zero, 0x0002, 1000, out res);',
  '        for (int i = 0; i < 20 && target == IntPtr.Zero; i++) {',
  '          System.Threading.Thread.Sleep(150);',
  '          iconHost = FindIconHost();',
  '          target = FindWallpaperHost(iconHost, progman);',
  '        }',
  '      }',
  '      // 绝不挂进图标层宿主：那会让壁纸盖住图标并吞掉桌面右键。',
  '      if (target == IntPtr.Zero || target == iconHost || !IsUsable(target)) return "NO_SAFE_TARGET";',
  '      if (!SetParent(hwnd, target)) return "SET_PARENT_FAILED";',
  '      RECT tr;',
  '      if (GetWindowRect(target, out tr)) {',
  '        MoveWindow(hwnd, 0, 0, tr.Right - tr.Left, tr.Bottom - tr.Top, true);',
  '      }',
  '      ShowWindow(hwnd, 5);',
  '      SetWindowPos(hwnd, new IntPtr(1), 0, 0, 0, 0, 0x0003);',
  '      // 不能用 GetParent(hwnd) != target 判定失败：跨进程 SetParent 在 Win11',
  '      // 上可能只改 owner / z 序，GetParent 仍为 0，但壁纸实际已正确嵌入。',
  '      if (!IsWindow(hwnd)) return "WINDOW_GONE";',
  '      return "OK:" + ClassOf(target);',
  '    } catch (Exception e) { return "EX:" + e.Message; }',
  '  }',
  '}',
  "'@",
  '$result = [DesktopEmbed]::Attach([IntPtr]__HWND__)',
  "if ($result -like 'OK*') {",
  "  Write-Output ('EMBED_OK ' + $result)",
  '  Start-Sleep -Seconds 3',
  '  if ([DesktopEmbed]::IsWindow([IntPtr]__HWND__)) { Write-Output \'EMBED_ALIVE\' } else { Write-Output \'EMBED_DEAD_EARLY\' }',
  "} else { Write-Output ('EMBED_FAIL ' + $result) }"
].join('\r\n');

/** Monitor 脚本模板（HWND 运行时替换；轮询 IsWindow，死亡即报告并退出）。
 * 注意：只查 IsWindow、不做父子关系校验、不触发自动重建——
 * 实测部分 Win11 环境挂入的窗口会在数秒内被系统摘回顶层，
 * 若据此自动重建会造成壁纸每 10 秒重挂一次（桌面闪烁），故仅记录日志。 */
const MONITOR_SCRIPT_TEMPLATE = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -TypeDefinition @'",
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class EmbedMonitor {',
  '  [DllImport("user32.dll")]',
  '  public static extern bool IsWindow(IntPtr hWnd);',
  '}',
  "'@",
  'while ($true) {',
  '  Start-Sleep -Seconds 2',
  '  if (-not [EmbedMonitor]::IsWindow([IntPtr]__HWND__)) {',
  "    Write-Output 'EMBED_DIED'",
  '    exit 0',
  '  }',
  '}'
].join('\r\n');

/** 诊断日志上限（超过后不再追加，避免无限增长）。 */
const LOG_MAX_BYTES = 64 * 1024;

/**
 * 创建桌面嵌入服务。
 * @param {{spawn?: function, platform?: string, isWin?: boolean,
 *          logFile?: string}} deps 依赖（可注入测试桩；logFile 为诊断日志路径）
 */
function createDesktopEmbed(deps = {}) {
  const spawnFn = deps.spawn || spawn;
  const isWin = typeof deps.isWin === 'boolean' ? deps.isWin : process.platform === 'win32';
  const logFile = typeof deps.logFile === 'string' && deps.logFile ? deps.logFile : '';

  /** 追加一行诊断日志（任何异常静默，日志绝不影响主流程）。 */
  function logLine(text) {
    if (!logFile) return;
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > LOG_MAX_BYTES) return;
      fs.appendFileSync(logFile, `${new Date().toISOString()} ${text}\n`, 'utf8');
    } catch { /* 日志失败忽略 */ }
  }

  /**
   * 构造 PowerShell 脚本（纯函数，便于测试断言）。
   * @param {number} hwnd 窗口句柄（整数）
   * @returns {string} 脚本
   */
  function buildScript(hwnd) {
    if (!Number.isFinite(hwnd) || hwnd <= 0) throw new Error('非法窗口句柄');
    // replaceAll：__HWND__ 在脚本中出现多处（Attach 与存活复检）。
    return SCRIPT_TEMPLATE.replaceAll('__HWND__', String(Math.floor(hwnd)));
  }

  /** PowerShell -EncodedCommand 要求 UTF-16LE Base64（避免命令行编码问题）。 */
  function encodeCommand(script) {
    return Buffer.from(script, 'utf16le').toString('base64');
  }

  /**
   * 把窗口嵌入桌面层（自适应结构）。任何失败都 resolve(false)，绝不 reject。
   * @param {object} win Electron BrowserWindow（需 getNativeWindowHandle()）
   * @param {{timeoutMs?: number}} [options] 超时（默认 20s：Add-Type 编译 + 重试较慢）
   * @returns {Promise<boolean>} 是否嵌入成功
   */
  function attachWindow(win, options = {}) {
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 20000;
    if (!isWin || !win || typeof win.getNativeWindowHandle !== 'function') {
      logLine(`attach skip: not-win=${!isWin} win=${Boolean(win)}`);
      return Promise.resolve(false);
    }
    let hwnd = 0;
    try {
      const buffer = win.getNativeWindowHandle();
      // HWND 值在 64 位系统上仍在低 32 位；缓冲区含完整指针。
      hwnd = buffer.readUInt32LE(0);
    } catch (error) {
      logLine(`attach skip: handle error ${error && error.message}`);
      return Promise.resolve(false);
    }
    let script;
    try {
      script = buildScript(hwnd);
    } catch (error) {
      logLine(`attach skip: script error ${error && error.message}`);
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (value, note) => {
        logLine(`attach hwnd=${hwnd} result=${value ? 'OK' : 'FAIL'}${note ? ` (${note})` : ''}`);
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      let child;
      try {
        child = spawnFn('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy', 'Bypass',
          '-WindowStyle', 'Hidden',
          '-EncodedCommand', encodeCommand(script)
        ], { windowsHide: true });
      } catch (error) {
        done(false, `spawn throw ${error && error.message}`);
        return;
      }
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* 已退出 */ }
        done(false, 'timeout');
      }, timeoutMs);
      let output = '';
      child.stdout && child.stdout.on('data', (chunk) => { output += String(chunk); });
      child.stderr && child.stderr.on('data', (chunk) => { output += String(chunk); });
      child.on('error', (error) => {
        clearTimeout(timer);
        done(false, `spawn error ${error && error.message}`);
      });
      child.on('close', () => {
        clearTimeout(timer);
        done(output.includes('EMBED_OK'), `exit output=${output.trim().slice(0, 200)}`);
      });
    });
  }

  /**
   * 构造监控脚本（纯函数，便于测试断言）。
   * @param {number} hwnd 窗口句柄
   * @returns {string} 脚本
   */
  function buildMonitorScript(hwnd) {
    if (!Number.isFinite(hwnd) || hwnd <= 0) throw new Error('非法窗口句柄');
    // replaceAll：__HWND__ 在脚本中出现多处。
    return MONITOR_SCRIPT_TEMPLATE.replaceAll('__HWND__', String(Math.floor(hwnd)));
  }

  /**
   * 启动 Win32 层存活监控：实测 Explorer 重建桌面等场景会把挂进去的壁纸窗
   * 在 Win32 层直接销毁，而 Electron 的 BrowserWindow 收不到 closed 事件
   * （对象仍「存活」）——只有独立的 IsWindow 轮询能发现。检测到死亡立即回调。
   * @param {number} hwnd 被 SetParent 后的窗口句柄
   * @param {{onDead?: function, onLog?: function}} handlers 回调
   * @returns {{stop: function}} 监控控制器（stop 停止并杀掉监控进程）
   */
  function monitorWindow(hwnd, handlers = {}) {
    const onDead = typeof handlers.onDead === 'function' ? handlers.onDead : () => {};
    let script;
    try {
      script = buildMonitorScript(hwnd);
    } catch {
      return { stop() {} };
    }
    let child = null;
    let stopped = false;
    const start = () => {
      try {
        child = spawnFn('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy', 'Bypass',
          '-WindowStyle', 'Hidden',
          '-EncodedCommand', encodeCommand(script)
        ], { windowsHide: true });
      } catch {
        return;
      }
      let output = '';
      child.stdout && child.stdout.on('data', (chunk) => { output += String(chunk); });
      child.on('error', () => { child = null; });
      child.on('close', () => {
        const died = !stopped && output.includes('EMBED_DIED');
        child = null;
        if (died) {
          logLine(`monitor hwnd=${hwnd} DEAD → 通知重建`);
          onDead(hwnd);
        }
      });
    };
    start();
    return {
      stop() {
        stopped = true;
        try { if (child) child.kill(); } catch { /* 已退出 */ }
        child = null;
      }
    };
  }

  return { attachWindow, monitorWindow, buildScript, buildMonitorScript, encodeCommand, log: logLine };
}

module.exports = { createDesktopEmbed };
