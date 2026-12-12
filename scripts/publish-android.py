"""烬火纪元安卓版：生成更新清单并把安装包发到 GitHub Releases 的 android-latest 通道。

用法：
    python scripts/publish-android.py --apk dist-android/JinHuoJiYuan-1.1.0-release.apk --manifest-only
    python scripts/publish-android.py --apk dist-android/JinHuoJiYuan-1.1.0-release.apk --note "..." --note "..."

行为：
  1. 读 android/app/build.gradle 里的 versionCode / versionName（更新器只认这两个字段）；
  2. 算安装包 SHA-256 与字节数，写出 android/latest.json（提交进 main，同时作为 Release 附件）；
  3. 创建或复用 tag=android-latest 的 Release，替换其中同名附件后上传 APK 与清单。

android-latest 一律标记为 prerelease：GitHub 的 /releases/latest 只返回正式版，
这样桌面端 electron-updater 读取的 latest.yml 不会被安卓通道顶掉。

令牌取自 git credential helper（和桌面端发布脚本一致），全程不回显。
"""
import argparse
import hashlib
import http.client
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

REPO = "yourserbe/buddy-desktop-pet"
TAG = "android-latest"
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
        "User-Agent": "legend-android-release-bot",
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
            # 国内直连 GitHub 偶发断连，重试两次再放弃
            last = e
            print(f"[retry] {method} {url} 第 {attempt + 1} 次失败：{e}")
            time.sleep(3)
    raise RuntimeError(f"网络不稳定，{method} {url} 连续失败：{last}")


def gradle_version():
    text = open(os.path.join(ROOT, "android", "app", "build.gradle"), encoding="utf-8").read()
    code = int(re.search(r"versionCode\s+(\d+)", text).group(1))
    name = re.search(r"versionName\s+'([^']+)'", text).group(1)
    return code, name


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def find_apksigner():
    """优先用 ANDROID_HOME / 工作区 .android-sdk 下的 apksigner。"""
    candidates = []
    for env in ("ANDROID_HOME", "ANDROID_SDK_ROOT", "LOCALAPPDATA"):
        v = os.environ.get(env, "")
        if env == "LOCALAPPDATA" and v:
            candidates.append(os.path.join(v, "Android", "Sdk", "build-tools"))
        elif v:
            candidates.append(os.path.join(v, "build-tools"))
    candidates.append(os.path.join(ROOT, ".android-sdk", "build-tools"))
    candidates.append(os.path.join(os.path.dirname(ROOT), ".android-sdk", "build-tools"))
    for base in candidates:
        if not os.path.isdir(base):
            continue
        for ver in sorted(os.listdir(base), reverse=True):
            exe = os.path.join(base, ver, "apksigner.bat" if os.name == "nt" else "apksigner")
            if os.path.exists(exe):
                return exe
    return None


def verify_release_signature(apk):
    """发布前硬性校验：APK 必须由正式 keystore 签名，绝不能是 debug 签名。

    背景：曾有一次 release 构建因 keystore 临时缺失静默回退到 debug 签名，
    导致老版本（正式签名）无法覆盖安装。这里直接从 keystore.properties 指向的
    keystore 读取证书指纹，与 APK 实际签名逐一比对，不一致就拒绝发布。
    """
    props_path = os.path.join(ROOT, "android", "keystore.properties")
    if not os.path.exists(props_path):
        raise SystemExit("发布中止：缺少 android/keystore.properties，无法确认正式签名")
    props = {}
    with open(props_path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                props[k.strip()] = v.strip()
    store = props.get("storeFile", "")
    password = props.get("storePassword", "")
    if not store or not password:
        raise SystemExit("发布中止：keystore.properties 缺少 storeFile / storePassword")
    if not os.path.exists(store):
        raise SystemExit(f"发布中止：正式 keystore 不存在：{store}")

    keytool = os.path.join(os.environ.get("JAVA_HOME", ""), "bin", "keytool.bat" if os.name == "nt" else "keytool")
    if not os.path.exists(keytool):
        keytool = "keytool"
    def run_text(argv):
        """抓子进程输出并按系统区域容错解码（中文 Windows 的控制台是 GBK）。"""
        p = subprocess.run(argv, capture_output=True)
        def dec(b):
            if not b:
                return ""
            for enc in ("utf-8", "gbk", "cp1252"):
                try:
                    return b.decode(enc)
                except UnicodeDecodeError:
                    continue
            return b.decode("utf-8", "replace")
        return dec(p.stdout) + "\n" + dec(p.stderr)

    kt_text = run_text([keytool, "-list", "-v", "-keystore", store, "-storepass", password])
    expected = set(re.findall(r"SHA256:\s*([0-9A-Fa-f:]{40,})", kt_text))
    if not expected:
        raise SystemExit("发布中止：无法从正式 keystore 读取 SHA-256 指纹")

    signer = find_apksigner()
    if not signer:
        raise SystemExit("发布中止：找不到 apksigner，无法校验安装包签名")
    av_text = run_text([signer, "verify", "--print-certs", apk])
    actual = set(re.findall(r"SHA-256 digest:\s*([0-9a-fA-F:]{40,})", av_text))
    def norm(values):
        return {re.sub(r"[^0-9a-fA-F]", "", v).lower() for v in values}
    if not actual:
        raise SystemExit("发布中止：无法读取安装包签名证书")
    if not norm(actual) & norm(expected):
        raise SystemExit(
            "发布中止：安装包签名与正式 keystore 不一致（很可能是 debug 签名），"
            "老版本将无法覆盖安装！请用正式签名重新构建。\n"
            f"  期望指纹: {sorted(norm(expected))}\n  实际指纹: {sorted(norm(actual))}"
        )
    print(f"[signature] OK 安装包使用正式签名 {sorted(norm(actual))[0][:16]}…")


def write_manifest(apk, notes):
    code, name = gradle_version()
    apk_name = os.path.basename(apk)
    expected = f"JinHuoJiYuan-{name}-release.apk"
    if apk_name != expected:
        raise SystemExit(f"安装包名应为 {expected}，实际是 {apk_name}")
    manifest = {
        "versionCode": code,
        "versionName": name,
        "apkName": apk_name,
        "apkUrl": f"https://github.com/{REPO}/releases/download/{TAG}/{apk_name}",
        "sha256": sha256_of(apk),
        "size": os.path.getsize(apk),
        "publishedAt": subprocess.run(
            ["git", "log", "-1", "--format=%cs"], cwd=ROOT, text=True, capture_output=True
        ).stdout.strip() or None,
        "notes": notes,
    }
    out = os.path.join(ROOT, "android", "latest.json")
    with open(out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"[manifest] {out}")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return manifest


def ensure_release(token, notes):
    try:
        status, release = api(token, f"{API}/repos/{REPO}/releases/tags/{TAG}")
        if status == 200 and release:
            print(f"[release] 复用已有发布 id={release['id']}")
            return release
    except RuntimeError as e:
        if "HTTP 404" not in str(e):
            raise
        print(f"[release] {TAG} 还不存在，准备创建")
    body = "\n".join(f"- {n}" for n in notes)
    status, release = api(
        token,
        f"{API}/repos/{REPO}/releases",
        method="POST",
        payload={
            "tag_name": TAG,
            "target_commitish": "main",
            "name": "烬火纪元 · 安卓版（自动更新通道）",
            "body": (
                "安卓安装包的滚动更新通道：App 启动时读取这里的 `android-latest.json` 判断有没有新版本。\n\n"
                f"本次版本：{notes[0] if notes else ''}\n\n"
                "（标记为 pre-release，避免顶掉桌面端自动更新使用的正式版 latest.yml。）\n\n"
                f"{body}"
            ),
            "draft": False,
            "prerelease": True,
        },
    )
    print(f"[release] 已创建发布 id={release['id']} tag={release['tag_name']}")
    return release


def upload(token, release_id, path, name):
    with open(path, "rb") as f:
        blob = f.read()
    status, asset = api(
        token,
        f"{UPLOADS}/repos/{REPO}/releases/{release_id}/assets?name={name}",
        method="POST",
        data=blob,
        headers={"Content-Type": "application/octet-stream"},
        timeout=600,
    )
    print(f"[upload] {name} {len(blob)} bytes status={status}")


def delete_asset(token, asset_id, name):
    # 注意：删除附件的端点是 /releases/assets/{asset_id}，不是 /releases/{release_id}/assets/{asset_id}
    try:
        api(token, f"{API}/repos/{REPO}/releases/assets/{asset_id}", method="DELETE")
        print(f"[clean] 删除旧附件 {name}")
    except RuntimeError as e:
        if "HTTP 404" not in str(e):
            raise


def drop_existing(token, release_id, names):
    status, assets = api(token, f"{API}/repos/{REPO}/releases/{release_id}/assets")
    for asset in assets or []:
        if asset["name"] in names:
            delete_asset(token, asset["id"], asset["name"])


def sync_assets(token, release_id, items):
    """幂等上传：同名同尺寸的附件直接跳过，只替换真正变了的那些。

    顺带清掉通道里旧版本的安装包：android-latest 是滚动通道，只该留最新的一份。
    """
    status, assets = api(token, f"{API}/repos/{REPO}/releases/{release_id}/assets")
    existing = {a["name"]: a for a in assets or []}
    keep = {name for _, name in items}
    for name, asset in existing.items():
        if name.endswith(".apk") and name not in keep:
            delete_asset(token, asset["id"], name)
    for path, name in items:
        size = os.path.getsize(path)
        old = existing.get(name)
        if old and old["size"] == size:
            print(f"[skip] {name} 已是最新（{size} bytes）")
            continue
        if old:
            delete_asset(token, old["id"], name)
        upload(token, release_id, path, name)


def verify(token, manifest):
    for url in (
        f"https://github.com/{REPO}/releases/download/{TAG}/android-latest.json",
        f"https://raw.githubusercontent.com/{REPO}/main/android/latest.json",
    ):
        req = urllib.request.Request(url, headers={"User-Agent": "legend-android-release-bot"})
        with urllib.request.urlopen(req, timeout=60) as resp:
            got = json.loads(resp.read().decode("utf-8"))
        ok = got.get("versionCode") == manifest["versionCode"] and got.get("sha256") == manifest["sha256"]
        print(f"[verify] {'OK ' if ok else 'MISMATCH'} {url} -> versionCode={got.get('versionCode')}")
        if not ok:
            raise SystemExit("清单校验不一致")
    status, latest = api(token, f"{API}/repos/{REPO}/releases/latest")
    print(f"[verify] 桌面端 latest 仍指向 {latest['tag_name']}")
    if latest["tag_name"] == TAG:
        raise SystemExit("android-latest 顶掉了桌面端的正式版，请确认 prerelease=true")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apk", required=True)
    parser.add_argument("--note", action="append", default=[])
    parser.add_argument("--manifest-only", action="store_true", help="只生成 android/latest.json，不上传")
    args = parser.parse_args()

    apk = os.path.abspath(args.apk)
    if not os.path.exists(apk):
        raise SystemExit(f"找不到安装包：{apk}")
    verify_release_signature(apk)
    notes = args.note or ["例行更新"]
    manifest = write_manifest(apk, notes)
    if args.manifest_only:
        return

    token = get_token()
    release = ensure_release(token, notes)
    apk_name = manifest["apkName"]
    sync_assets(token, release["id"], [
        (apk, apk_name),
        (os.path.join(ROOT, "android", "latest.json"), "android-latest.json"),
    ])
    verify(token, manifest)


if __name__ == "__main__":
    main()
