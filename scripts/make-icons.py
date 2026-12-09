#!/usr/bin/env python3
"""Generate TopMost app/tray icons (run with the bundled Pillow python)."""

from __future__ import annotations

import math
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "build")
S = 2  # supersampling / design scale factor


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def gradient(size, start, end):
    image = Image.new("RGB", (size, size))
    pixels = image.load()
    for y in range(size):
        for x in range(size):
            t = (x / size * 0.6 + y / size * 0.4)
            pixels[x, y] = lerp(start, end, max(0.0, min(1.0, t)))
    return image


def draw_glyph(draw: ImageDraw.ImageDraw, cx: float, cy: float, width: float, color=(255, 255, 255, 255)):
    """Draw an "always on top" glyph: top bar + bold up arrow."""
    half = width / 2
    bar_h = width * 0.14
    bar_top = cy - width * 0.42
    draw.rounded_rectangle(
        [cx - half, bar_top, cx + half, bar_top + bar_h],
        radius=bar_h / 2,
        fill=color,
    )

    arrow_top = bar_top + bar_h + width * 0.1
    head_h = width * 0.3
    head_w = width * 0.82
    draw.polygon(
        [
            (cx, arrow_top),
            (cx - head_w / 2, arrow_top + head_h),
            (cx + head_w / 2, arrow_top + head_h),
        ],
        fill=color,
    )
    stem_w = width * 0.26
    draw.rounded_rectangle(
        [cx - stem_w / 2, arrow_top + head_h - 2, cx + stem_w / 2, cy + width * 0.42],
        radius=stem_w * 0.18,
        fill=color,
    )


def squircle_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def app_icon(size=1024):
    big = size * S
    base = gradient(big, (108, 141, 255), (56, 41, 214)).convert("RGBA")
    mask = squircle_mask(big, int(big * 0.225))
    icon = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    icon.paste(base, (0, 0), mask)

    # soft top-left highlight
    highlight = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    hdraw = ImageDraw.Draw(highlight)
    hdraw.ellipse(
        [-big * 0.35, -big * 0.55, big * 0.85, big * 0.5],
        fill=(255, 255, 255, 34),
    )
    highlight = highlight.filter(ImageFilter.GaussianBlur(big * 0.06))
    icon = Image.alpha_composite(icon, Image.composite(highlight, Image.new("RGBA", (big, big), (0, 0, 0, 0)), mask))

    # inner border
    border = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    bdraw = ImageDraw.Draw(border)
    bdraw.rounded_rectangle(
        [big * 0.012, big * 0.012, big * 0.988, big * 0.988],
        radius=big * 0.215,
        outline=(255, 255, 255, 70),
        width=max(2, int(big * 0.006)),
    )
    icon = Image.alpha_composite(icon, border)

    # subtle drop shadow behind glyph
    shadow = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shadow)
    glyph_layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glyph_layer)
    draw_glyph(gdraw, big / 2, big / 2 + big * 0.02, big * 0.52, (11, 18, 45, 130))
    sdraw.bitmap((0, 0), glyph_layer.split()[3], fill=(10, 14, 34, 150))
    shadow = Image.composite(
        shadow.filter(ImageFilter.GaussianBlur(big * 0.035)),
        Image.new("RGBA", (big, big), (0, 0, 0, 0)),
        mask,
    )
    icon = Image.alpha_composite(icon, shadow)

    # main glyph
    glyph_layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glyph_layer)
    draw_glyph(gdraw, big / 2, big / 2 - big * 0.01, big * 0.52, (255, 255, 255, 255))
    icon = Image.alpha_composite(icon, glyph_layer)

    return icon.resize((size, size), Image.LANCZOS)


def tray_template(size=44):
    """Monochrome template icon (macOS tints it automatically)."""
    big = size * 8
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw_glyph(draw, big / 2, big / 2 + big * 0.01, big * 0.74, (0, 0, 0, 255))
    return image.resize((size, size), Image.LANCZOS)


def tray_color(size=64):
    big = size * 8
    base = gradient(big, (108, 141, 255), (66, 48, 226)).convert("RGBA")
    mask = squircle_mask(big, int(big * 0.24))
    icon = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    icon.paste(base, (0, 0), mask)
    glyph = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(glyph)
    draw_glyph(draw, big / 2, big / 2 + big * 0.01, big * 0.62, (255, 255, 255, 255))
    icon = Image.alpha_composite(icon, glyph)
    return icon.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(BUILD, exist_ok=True)
    icon = app_icon(1024)
    icon.save(os.path.join(BUILD, "icon.png"))
    icon.save(
        os.path.join(BUILD, "icon.ico"),
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    iconset = os.path.join(BUILD, "icon.iconset")
    os.makedirs(iconset, exist_ok=True)
    specs = [
        ("icon_16x16.png", 16),
        ("icon_16x16@2x.png", 32),
        ("icon_32x32.png", 32),
        ("icon_32x32@2x.png", 64),
        ("icon_128x128.png", 128),
        ("icon_128x128@2x.png", 256),
        ("icon_256x256.png", 256),
        ("icon_256x256@2x.png", 512),
        ("icon_512x512.png", 512),
        ("icon_512x512@2x.png", 1024),
    ]
    for name, size in specs:
        icon.resize((size, size), Image.LANCZOS).save(os.path.join(iconset, name))

    if sys.platform == "darwin":
        subprocess.run(
            ["iconutil", "-c", "icns", iconset, "-o", os.path.join(BUILD, "icon.icns")],
            check=True,
        )

    tray_template(22).save(os.path.join(BUILD, "trayTemplate.png"))
    tray_template(44).save(os.path.join(BUILD, "trayTemplate@2x.png"))
    tray_color(32).save(os.path.join(BUILD, "tray.png"))
    tray_color(64).save(os.path.join(BUILD, "tray@2x.png"))

    print("icons written to", BUILD)


if __name__ == "__main__":
    main()
