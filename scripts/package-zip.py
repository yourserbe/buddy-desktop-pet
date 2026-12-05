#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""绿色版 ZIP 兜底打包（Python 标准库 zipfile，零新增依赖）。

直接把文件流式写入 ZIP（用 arcname 指定包内路径），不创建暂存目录、不删除任何文件。

包内结构（win-unpacked 布局）：
  WorkBuddy Desktop Pet.exe          ← Electron 运行时（electron.exe 重命名）
  locales/ resources/ ...            ← Electron dist 全量
  resources/app/                     ← main/ preload/ renderer/ package.json / 署名
  resources/app/node_modules/three/  ← 3D 协议别名运行时依赖
  resources/app/node_modules/ws/     ← 联机（PVP）运行时依赖，整目录复制
  resources/shell-extension/         ← Shell 扩展源码与编译好的 BuddyShellExtension.dll

明确排除 test/ docs/ .git/ 与开发脚本。
绝不删除或修改任何 electron 目录；只读取后写入 ZIP。
"""

from __future__ import annotations

import os
import sys
import zipfile
from pathlib import Path
from typing import Iterator, Tuple

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
OUT = DIST / "WorkBuddy Desktop Pet-win32-x64.zip"
APP_EXE = "WorkBuddy Desktop Pet.exe"
APP_DIR = Path("resources") / "app"

ELECTRON_CANDIDATES = (
    ROOT / "node_modules" / "electron" / "dist",
    # Electron 安装中断残留，但 dist 完整，可作恢复/打包源（清理 node_modules 时勿删）。
    ROOT / "node_modules" / ".electron-T1P2pqZg" / "dist",
)
APP_FOLDERS = ("main", "preload", "renderer")
APP_FILES = ("package.json", "THIRD_PARTY_NOTICES.txt")
THREE_FOLDERS = ("build", "examples/jsm")
SHELL_PREFIX = Path("resources") / "shell-extension"


def find_electron_dist() -> Path:
    """返回包含 electron.exe 的完整运行时目录。"""
    for candidate in ELECTRON_CANDIDATES:
        if (candidate / "electron.exe").is_file():
            return candidate
    raise SystemExit(
        "找不到完整的 Electron 运行时（electron.exe）。"
        "请确认 node_modules/electron/dist 或 node_modules/.electron-T1P2pqZg/dist 存在。"
    )


def iter_files(base: Path) -> Iterator[Tuple[Path, Path]]:
    """遍历目录下的所有文件，产出（绝对路径，相对 base 的路径）。"""
    for root, dirs, files in os.walk(base):
        dirs.sort()
        for name in sorted(files):
            path = Path(root) / name
            yield path, path.relative_to(base)


def add_tree(archive: zipfile.ZipFile, source: Path, prefix: Path) -> int:
    """把目录树按 prefix 写入 ZIP，返回文件数。"""
    if not source.is_dir():
        return 0
    count = 0
    for path, rel in iter_files(source):
        archive.write(path, (prefix / rel).as_posix())
        count += 1
    return count


def add_electron(archive: zipfile.ZipFile, electron_dist: Path) -> int:
    """写入 Electron 运行时；顶层 electron.exe 重命名为产品名。"""
    count = 0
    found_exe = False
    for path, rel in iter_files(electron_dist):
        if rel == Path("electron.exe"):
            arcname = APP_EXE
            found_exe = True
        else:
            arcname = rel.as_posix()
        archive.write(path, arcname)
        count += 1
    if not found_exe:
        raise SystemExit("Electron 运行时缺少 electron.exe，无法组装绿色版")
    return count


def add_app(archive: zipfile.ZipFile) -> int:
    """写入 resources/app（仅运行必需文件）与 three / ws 运行时依赖。"""
    count = 0
    app_root = APP_DIR
    for folder in APP_FOLDERS:
        count += add_tree(archive, ROOT / folder, app_root / folder)
    for name in APP_FILES:
        source = ROOT / name
        if source.is_file():
            archive.write(source, (app_root / name).as_posix())
            count += 1

    # 3D 协议别名：包内保持与源码一致的 node_modules/three/... 路径。
    three_root = ROOT / "node_modules" / "three"
    if three_root.is_dir():
        manifest = three_root / "package.json"
        if manifest.is_file():
            archive.write(manifest, (app_root / "node_modules" / "three" / "package.json").as_posix())
            count += 1
        for folder in THREE_FOLDERS:
            count += add_tree(
                archive,
                three_root / folder,
                app_root / "node_modules" / "three" / folder,
            )

    # 联机（PVP）依赖：node_modules/ws 整目录按原相对路径写入，
    # 保证绿色版可直接 require('ws')，不再退化为 E_PVP_NO_WS。
    ws_root = ROOT / "node_modules" / "ws"
    if not ws_root.is_dir():
        raise SystemExit("找不到 node_modules/ws，请先执行 npm install")
    required = ("package.json", "index.js", "browser.js", "wrapper.mjs", "LICENSE", "lib/websocket.js")
    for name in required:
        if not (ws_root / name).is_file():
            raise SystemExit(f"node_modules/ws 缺少运行必需文件：{name}")
    count += add_tree(archive, ws_root, app_root / "node_modules" / "ws")
    return count


def main() -> int:
    """打包入口。@returns 进程退出码"""
    electron_dist = find_electron_dist()
    DIST.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        electron_count = add_electron(archive, electron_dist)
        app_count = add_app(archive)
        shell_count = add_tree(archive, ROOT / "shell-extension", SHELL_PREFIX)

    size_mb = OUT.stat().st_size / (1024 * 1024)
    print(f"[OK] ZIP 产物：{OUT}")
    print(f"[OK] Electron 文件 {electron_count} 个 / 应用文件 {app_count} 个 / Shell 扩展 {shell_count} 个")
    print(f"[OK] 体积：{size_mb:.1f} MB（解压即可运行，无需 Node/Python）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
