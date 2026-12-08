"""把生成的《烬火纪元》品牌图加工成可用素材。

输入（assets/brand/src/）：
  icon-emblem-raw.png   生成的图标主体（棋盘格底是画上去的，需要抠成真透明）
  cover-raw.png         生成的封面插画（右下角带水印，需要抹掉）

输出：
  assets/brand/legend-icon-{1024,256}.png     方形应用图标（暗色渐变底 + 余烬纹章）
  assets/brand/legend-cover-1024.png          方形封面
  assets/brand/legend-cover-1280x720.png      16:9 横幅封面
  android/app/src/main/res/mipmap-*/          启动图标（自适应前景/背景 + 旧版方形/圆形）

用法： python scripts/build-brand-icons.py
"""
import os
from collections import deque

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "assets", "brand", "src")
OUT = os.path.join(ROOT, "assets", "brand")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")

# 自适应图标：画布 108dp，遮罩安全区只有中心 72dp，所以主体最多占 2/3
ADAPTIVE_SAFE = 0.64
# 旧版方形图标没有遮罩，主体可以大一点
LEGACY_SCALE = 0.76

BG_INNER = (44, 20, 24)
BG_OUTER = (12, 8, 10)
EMBER = (255, 122, 40)


def key_out_checkerboard(path):
    """把画上去的棋盘格抠成真透明：只从四边泛洪，避免误伤纹章内部的高光。"""
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    px = im.load()

    def is_bg(p):
        r, g, b = p[0], p[1], p[2]
        return min(r, g, b) >= 182 and (max(r, g, b) - min(r, g, b)) <= 22

    seen = bytearray(w * h)
    dq = deque()
    for x in range(w):
        for y in (0, h - 1):
            if is_bg(px[x, y]) and not seen[y * w + x]:
                seen[y * w + x] = 1
                dq.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            if is_bg(px[x, y]) and not seen[y * w + x]:
                seen[y * w + x] = 1
                dq.append((x, y))
    while dq:
        x, y = dq.popleft()
        px[x, y] = (0, 0, 0, 0)
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < w and 0 <= ny < h and not seen[ny * w + nx] and is_bg(px[nx, ny]):
                seen[ny * w + nx] = 1
                dq.append((nx, ny))

    # 右下角是生成平台的水印（画在棋盘格上），这一块直接清空
    for y in range(int(h * 0.90), h):
        for x in range(int(w * 0.84), w):
            px[x, y] = (0, 0, 0, 0)
    return im


def crop_to_content(im, pad_ratio=0.04):
    box = im.getchannel("A").point(lambda a: 255 if a > 12 else 0).getbbox()
    if not box:
        raise SystemExit("图标抠图后没有内容，检查 key_out 阈值")
    x0, y0, x1, y1 = box
    side = max(x1 - x0, y1 - y0)
    pad = int(side * pad_ratio)
    side += pad * 2
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(im, (side // 2 - cx, side // 2 - cy), im)
    return canvas


def background(size):
    """暗色余烬底：中心偏暖、四角压暗，底部带一点火光。"""
    im = Image.new("RGB", (size, size), BG_OUTER)
    d = ImageDraw.Draw(im)
    steps = 64
    for i in range(steps, 0, -1):
        t = i / steps
        r = int(size * 0.62 * t)
        c = tuple(int(BG_OUTER[k] + (BG_INNER[k] - BG_OUTER[k]) * (1 - t) ** 1.6) for k in range(3))
        d.ellipse([size // 2 - r, size // 2 - r, size // 2 + r, size // 2 + r], fill=c)
    glow = Image.new("RGB", (size, size), (0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gr = int(size * 0.5)
    gd.ellipse([size // 2 - gr, size - int(gr * 0.75), size // 2 + gr, size + int(gr * 0.75)], fill=EMBER)
    glow = glow.filter(ImageFilter.GaussianBlur(size * 0.14))
    return Image.blend(im, glow, 0.16)


def compose(emblem, size, scale, offset_y=0.0):
    base = background(size).convert("RGBA")
    target = max(1, int(size * scale))
    e = emblem.resize((target, target), Image.LANCZOS)
    x = (size - target) // 2
    y = int((size - target) / 2 + size * offset_y)
    base.alpha_composite(e, (x, y))
    return base.convert("RGB")


def round_mask(size):
    mask = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size * 4 - 1, size * 4 - 1], fill=255)
    return mask.resize((size, size), Image.LANCZOS)


def remove_watermark(im):
    """右下角水印用邻近同高度的纹理克隆覆盖。

    遮罩只羽化左、上两条边（与画面内容接壤的一侧），右、下是图片边界，必须整条盖满，
    否则边缘会留下一条没盖到的水印残影。
    """
    w, h = im.size
    box = (int(w * 0.84), int(h * 0.90), w, h)
    src_dx = int(w * 0.24)
    patch = im.crop((box[0] - src_dx, box[1], box[2] - src_dx, box[3]))
    bw, bh = box[2] - box[0], box[3] - box[1]
    mask = Image.new("L", (bw, bh), 0)
    d = ImageDraw.Draw(mask)
    d.rectangle([14, 14, bw - 1, bh - 1], fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(9))
    d = ImageDraw.Draw(mask)
    d.rectangle([bw - 18, 0, bw - 1, bh - 1], fill=255)
    d.rectangle([0, bh - 18, bw - 1, bh - 1], fill=255)
    out = im.copy()
    out.paste(patch, (box[0], box[1]), mask)
    return out


def main():
    emblem_raw = os.path.join(SRC, "icon-emblem-raw.png")
    cover_raw = os.path.join(SRC, "cover-raw.png")
    for p in (emblem_raw, cover_raw):
        if not os.path.exists(p):
            raise SystemExit(f"缺少源图：{p}")

    emblem = crop_to_content(key_out_checkerboard(emblem_raw))
    os.makedirs(OUT, exist_ok=True)
    emblem.resize((1024, 1024), Image.LANCZOS).save(os.path.join(OUT, "legend-emblem-1024.png"))

    icon = compose(emblem, 1024, 0.74)
    icon.save(os.path.join(OUT, "legend-icon-1024.png"))
    icon.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT, "legend-icon-256.png"))

    cover = remove_watermark(Image.open(cover_raw).convert("RGB"))
    cover.save(os.path.join(OUT, "legend-cover-1024.png"))
    # 16:9 横幅：取原图中部偏下（战士与城门所在高度）
    cw, ch = cover.size
    bh = int(cw * 9 / 16)
    top = int((ch - bh) * 0.62)
    cover.crop((0, top, cw, top + bh)).resize((1280, 720), Image.LANCZOS) \
        .save(os.path.join(OUT, "legend-cover-1280x720.png"))

    # ── 安卓启动图标 ──
    densities = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
    for name, k in densities.items():
        folder = os.path.join(RES, f"mipmap-{name}")
        os.makedirs(folder, exist_ok=True)
        fg_size = int(108 * k)
        legacy = int(48 * k)
        # 前景：透明底，主体压在中心安全区内
        fg = Image.new("RGBA", (fg_size, fg_size), (0, 0, 0, 0))
        t = int(fg_size * ADAPTIVE_SAFE)
        e = emblem.resize((t, t), Image.LANCZOS)
        fg.alpha_composite(e, ((fg_size - t) // 2, (fg_size - t) // 2))
        fg.save(os.path.join(folder, "ic_launcher_foreground.png"))
        background(fg_size).save(os.path.join(folder, "ic_launcher_background.png"))
        square = compose(emblem, legacy, LEGACY_SCALE)
        square.save(os.path.join(folder, "ic_launcher.png"))
        rnd = Image.new("RGBA", (legacy, legacy), (0, 0, 0, 0))
        rnd.paste(square, (0, 0), round_mask(legacy))
        rnd.save(os.path.join(folder, "ic_launcher_round.png"))

    print("图标与封面已生成：")
    for f in sorted(os.listdir(OUT)):
        if f.endswith(".png"):
            print("  assets/brand/" + f, os.path.getsize(os.path.join(OUT, f)), "bytes")
    for name in densities:
        folder = os.path.join(RES, f"mipmap-{name}")
        print(f"  res/mipmap-{name}:", ", ".join(sorted(os.listdir(folder))))


if __name__ == "__main__":
    main()
