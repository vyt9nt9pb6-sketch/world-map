"""生成 World Map 的 App 图标：以大西洋为中心的地球仪。

输出：
  public/icons/icon-512.png     网页/PWA 图标
  public/icons/icon-180.png     iOS 主屏图标
  android/res/mipmap-xxhdpi/ic_launcher.png  安卓启动图标
"""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

SIZE = 1024                      # 先画大图再缩小，边缘更干净
CX = CY = SIZE / 2
R = SIZE * 0.415                 # 球半径
LON0, LAT0 = -32.0, 22.0         # 以大西洋为中心

OCEAN_CENTER = (86, 170, 226)
OCEAN_EDGE = (18, 62, 120)
LAND = (74, 158, 96)
LAND_DARK = (52, 120, 74)

# 粗略的大陆轮廓（经度, 纬度）——只为图标可辨识，不追求精确
CONTINENTS = [
    # 北美
    [(-168, 65), (-150, 71), (-120, 72), (-95, 74), (-70, 68), (-58, 55), (-62, 45),
     (-75, 32), (-82, 25), (-97, 17), (-105, 23), (-115, 30), (-125, 40), (-135, 58), (-160, 60)],
    # 中美 / 加勒比
    [(-92, 15), (-83, 9), (-77, 8), (-83, 15)],
    # 南美
    [(-78, 8), (-60, 10), (-50, 0), (-35, -6), (-38, -22), (-48, -28), (-58, -38),
     (-68, -52), (-75, -50), (-72, -30), (-70, -18), (-80, -5), (-80, 5)],
    # 格陵兰
    [(-45, 60), (-25, 62), (-18, 72), (-25, 80), (-45, 82), (-58, 76), (-55, 66)],
    # 欧洲
    [(-10, 36), (-9, 43), (0, 49), (2, 51), (5, 58), (12, 56), (18, 66), (30, 70),
     (40, 66), (38, 55), (30, 47), (20, 40), (12, 38), (0, 37)],
    # 非洲
    [(-17, 15), (-16, 25), (0, 34), (12, 37), (25, 32), (34, 30), (43, 12), (51, 11),
     (42, -2), (40, -15), (33, -25), (26, -34), (18, -34), (12, -18), (9, -1), (0, 5), (-8, 5)],
    # 阿拉伯半岛
    [(35, 30), (48, 30), (57, 24), (52, 14), (43, 12), (35, 22)],
    # 马达加斯加
    [(44, -13), (50, -15), (49, -25), (45, -25), (43, -19)],
    # 冰岛
    [(-24, 64), (-14, 65), (-15, 67), (-23, 67)],
    # 不列颠
    [(-6, 50), (2, 52), (-1, 58), (-6, 57)],
]


def project(lon: float, lat: float) -> tuple[float, float] | None:
    """正交投影（orthographic），返回屏幕坐标；背面返回 None。"""
    lam = math.radians(lon - LON0)
    phi = math.radians(lat)
    phi0 = math.radians(LAT0)
    cos_c = math.sin(phi0) * math.sin(phi) + math.cos(phi0) * math.cos(phi) * math.cos(lam)
    if cos_c < 0:                      # 在球背面
        return None
    x = math.cos(phi) * math.sin(lam)
    y = math.cos(phi0) * math.sin(phi) - math.sin(phi0) * math.cos(phi) * math.cos(lam)
    return CX + R * x, CY - R * y


def build_globe() -> Image.Image:
    # 海洋：径向渐变（中心稍亮，边缘深）
    ocean = Image.new("RGB", (SIZE, SIZE), OCEAN_EDGE)
    d = ImageDraw.Draw(ocean)
    steps = 120
    for i in range(steps, 0, -1):
        t = i / steps
        r = R * t
        # 中心偏左上，模拟光照
        off = R * 0.18 * (1 - t)
        col = tuple(int(OCEAN_EDGE[c] + (OCEAN_CENTER[c] - OCEAN_EDGE[c]) * (1 - t) ** 1.6) for c in range(3))
        d.ellipse([CX - r + off * 0.6, CY - r - off * 0.5, CX + r + off * 0.6, CY + r - off * 0.5], fill=col)

    # 只保留圆内
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).ellipse([CX - R, CY - R, CX + R, CY + R], fill=255)
    globe = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    globe.paste(ocean, (0, 0), mask)

    # 陆地
    land = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ld = ImageDraw.Draw(land)
    for poly in CONTINENTS:
        pts = [p for p in (project(lon, lat) for lon, lat in poly) if p]
        if len(pts) >= 3:
            ld.polygon(pts, fill=LAND + (255,), outline=LAND_DARK + (255,))
    land = land.filter(ImageFilter.GaussianBlur(1.2))   # 稍微柔化边缘，像地图
    globe = Image.alpha_composite(globe, land)

    # 高光
    hl = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(hl).ellipse(
        [CX - R * 0.82, CY - R * 0.95, CX + R * 0.05, CY - R * 0.15],
        fill=(255, 255, 255, 46),
    )
    hl = hl.filter(ImageFilter.GaussianBlur(R * 0.09))
    hl.putalpha(Image.composite(hl.split()[3], Image.new("L", (SIZE, SIZE), 0), mask))
    globe = Image.alpha_composite(globe, hl)

    # 外圈细描边
    ring = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(ring).ellipse(
        [CX - R, CY - R, CX + R, CY + R], outline=(255, 255, 255, 90), width=max(2, int(SIZE * 0.004))
    )
    return Image.alpha_composite(globe, ring)


def rounded_bg(color: tuple[int, int, int], radius_ratio: float = 0.22) -> Image.Image:
    bg = Image.new("RGBA", (SIZE, SIZE), color + (255,))
    radius = int(SIZE * radius_ratio)
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, SIZE - 1, SIZE - 1], radius=radius, fill=255)
    bg.putalpha(mask)
    return bg


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    globe = build_globe()

    # 带深色圆角底的版本（安卓/网页图标更醒目）
    icon = Image.alpha_composite(rounded_bg((14, 22, 34)), globe)

    for path, size in [
        (root / "public/icons/icon-512.png", 512),
        (root / "public/icons/icon-180.png", 180),
        (root.parent / "android/res/mipmap-xxhdpi/ic_launcher.png", 192),
        (root / "docs/icon-preview-1024.png", 1024),
    ]:
        path.parent.mkdir(parents=True, exist_ok=True)
        icon.resize((size, size), Image.LANCZOS).save(path, optimize=True)
        try:
            rel = path.relative_to(root)
        except ValueError:
            rel = path
        print(f"wrote {rel} ({size}px)")


if __name__ == "__main__":
    main()
