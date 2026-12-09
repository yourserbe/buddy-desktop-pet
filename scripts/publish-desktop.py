"""发布桌面安装包到 GitHub Releases 正式更新通道。

用法：
    python scripts/publish-desktop.py "更新说明一" "更新说明二"

行为：
  1. 从 package.json 读取版本，创建或复用 tag=v<version> 的正式 Release；
  2. 上传安装包、blockmap 与 latest.yml 到该 Release；
  3. 校验 /releases/latest 已指向本次版本，保证 electron-updater 能检测到更新。

令牌取自 git credential helper，不在终端回显。
"""
import http.client
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

REPO = "yourserbe/buddy-desktop-pet"
API = "https://api.github.com"
UPLOADS = "https://uploads.github.com"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def get_token():
    p = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        text=True, capture_output=True, check=True,
    )
    for line in p.stdout.splitlines():
        if line.startswith("password="):
            return line.split("=", 1)[1]
    raise RuntimeError("git credential helper 里没有 GitHub 凭据")


def api(token, url, method="GET", payload=None, data=None, headers=None, timeout=120):
    hdr = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "legend-desktop-release-bot",
    }
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        hdr["Content-Type"] = "application/json"
    if data is not None:
        body = data
    if headers:
        hdr.update(headers)
    req = urllib.request.Request(url, data=body, method=method, headers=hdr)
    last = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
                return resp.status, (json.loads(raw.decode("utf-8")) if raw else None)
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")
            raise RuntimeError(f"HTTP {e.code} {method} {url}: {detail[:600]}") from e
        except (urllib.error.URLError, http.client.RemoteDisconnected, ConnectionError, TimeoutError) as e:
            last = e
            print(f"[retry] {method} {url} 第 {attempt + 1} 次失败：{e}")
            time.sleep(3)
    raise RuntimeError(f"网络不稳定，{method} {url} 连续失败：{last}")


def upload(token, release_id, path, name):
    with open(path, "rb") as f:
        blob = f.read()
    api(
        token,
        f"{UPLOADS}/repos/{REPO}/releases/{release_id}/assets?name={name}",
        method="POST", data=blob,
        headers={"Content-Type": "application/octet-stream"}, timeout=600,
    )
    print(f"[upload] {name} {len(blob)} bytes")


def delete_asset(token, asset_id, name):
    try:
        api(token, f"{API}/repos/{REPO}/releases/assets/{asset_id}", method="DELETE")
        print(f"[clean] 删除旧附件 {name}")
    except RuntimeError as e:
        if "HTTP 404" not in str(e):
            raise


def main():
    version = json.load(open(os.path.join(ROOT, "package.json"), encoding="utf-8"))["version"]
    tag = f"v{version}"
    notes = sys.argv[1:] or [f"桌面端 {version} 更新"]
    folder = os.path.join(ROOT, f"release-v{version}")
    base = f"WorkBuddy-Desktop-Pet-Setup-{version}.exe"
    files = [
        (os.path.join(folder, base), base),
        (os.path.join(folder, base + ".blockmap"), base + ".blockmap"),
        (os.path.join(folder, "latest.yml"), "latest.yml"),
    ]
    for path, _ in files:
        if not os.path.exists(path):
            raise SystemExit(f"缺少构建产物：{path}")

    token = get_token()
    try:
        _, release = api(token, f"{API}/repos/{REPO}/releases/tags/{tag}")
        print(f"[release] 复用已有发布 id={release['id']} tag={tag}")
    except RuntimeError as e:
        if "HTTP 404" not in str(e):
            raise
        _, release = api(
            token, f"{API}/repos/{REPO}/releases", method="POST",
            payload={
                "tag_name": tag,
                "target_commitish": "main",
                "name": f"WorkBuddy Desktop Pet {version}",
                "body": "\n".join(f"- {n}" for n in notes),
                "draft": False,
                "prerelease": False,
            },
        )
        print(f"[release] 已创建发布 id={release['id']} tag={tag}")

    _, assets = api(token, f"{API}/repos/{REPO}/releases/{release['id']}/assets")
    existing = {a["name"]: a for a in assets or []}
    for path, name in files:
        size = os.path.getsize(path)
        old = existing.get(name)
        if old and old["size"] == size:
            print(f"[skip] {name} 已是最新（{size} bytes）")
            continue
        if old:
            delete_asset(token, old["id"], name)
        upload(token, release["id"], path, name)

    _, latest = api(token, f"{API}/repos/{REPO}/releases/latest")
    print(f"[verify] /releases/latest -> {latest['tag_name']}")
    if latest["tag_name"] != tag:
        raise SystemExit(f"桌面端正式版未指向 {tag}，请检查是否误标为 prerelease")


if __name__ == "__main__":
    main()
