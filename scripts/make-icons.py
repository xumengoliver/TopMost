#!/usr/bin/env python3
"""Generate TopMost app/tray icons.

Design: layered windows on a graphite squircle with a fine diagonal grid and a
single acid-lime signal accent; the top window carries a large pin mark.
Run with the bundled Pillow python: python3 scripts/make-icons.py
"""

from __future__ import annotations

import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "build")
S = 4  # render scale for crisp edges
SIZE = 1024
BIG = SIZE * S

LIME = (216, 250, 79)
INK = (9, 10, 12)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(size, start, end):
    image = Image.new("RGB", (size, size))
    pixels = image.load()
    for y in range(size):
        for x in range(size):
            t = x / size * 0.55 + y / size * 0.45
            pixels[x, y] = lerp(start, end, max(0.0, min(1.0, t)))
    return image


def squircle_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def draw_window_panel(width, height, fill, border, titlebar, border_width, radius):
    panel = Image.new("RGBA", (width * S, height * S), (0, 0, 0, 0))
    draw = ImageDraw.Draw(panel)
    draw.rounded_rectangle(
        [0, 0, width * S - 1, height * S - 1],
        radius=radius * S,
        fill=fill,
        outline=border,
        width=border_width * S,
    )
    title_h = 62
    draw.rounded_rectangle(
        [border_width * S, border_width * S, width * S - border_width * S, title_h * S],
        radius=(radius - border_width) * S,
        fill=titlebar,
    )
    draw.rectangle(
        [border_width * S, title_h * S - 10 * S, width * S - border_width * S, title_h * S],
        fill=titlebar,
    )
    for cx in (30, 52, 74):
        draw.ellipse(
            [(cx - 5) * S, 24 * S, (cx + 5) * S, 34 * S],
            fill=LIME,
        )
    return panel


def paste_rotated(base, layer, center, angle, shadow_alpha=170):
    shadow = Image.new("RGBA", (layer.width + 180 * S, layer.height + 180 * S), (0, 0, 0, 0))
    alpha = layer.split()[3].point(lambda a: int(a * 0.7))
    black = Image.new("RGBA", layer.size, (0, 0, 0, shadow_alpha))
    black.putalpha(alpha)
    shadow.paste(black, (90 * S, 90 * S), black)
    shadow = shadow.filter(ImageFilter.GaussianBlur(22 * S)).rotate(angle, resample=Image.BICUBIC, expand=False)
    base.alpha_composite(
        shadow,
        (int(center[0] * S - shadow.width / 2), int(center[1] * S - shadow.height / 2)),
    )
    rotated = layer.rotate(angle, resample=Image.BICUBIC, expand=False)
    base.alpha_composite(
        rotated,
        (int(center[0] * S - rotated.width / 2), int(center[1] * S - rotated.height / 2)),
    )


def pin_layer(pin_size):
    """A crisp map-pin silhouette (head + tail + transparent eye)."""
    width = int(pin_size * 0.78)
    height = int(pin_size)
    image = Image.new("RGBA", (width * S, height * S), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    cx = width / 2
    r = width * 0.43
    cy = r * 1.07
    draw.polygon(
        [
            ((cx - r * 0.62) * S, (cy + r * 0.36) * S),
            (cx * S, (cy + r * 1.62) * S),
            ((cx + r * 0.62) * S, (cy + r * 0.36) * S),
        ],
        fill=LIME,
    )
    draw.ellipse(
        [((cx - r) * S), ((cy - r) * S), ((cx + r) * S), ((cy + r) * S)],
        fill=LIME,
    )
    eye = r * 0.42
    draw.ellipse(
        [((cx - eye) * S), ((cy - eye) * S), ((cx + eye) * S), ((cy + eye) * S)],
        fill=(9, 12, 16, 255),
    )
    return image.rotate(-8, resample=Image.BICUBIC, expand=True)


def app_icon(size=SIZE):
    mask = squircle_mask(BIG, int(BIG * 0.225))
    icon = Image.new("RGBA", (BIG, BIG), (0, 0, 0, 0))
    icon.paste(gradient(BIG, (24, 27, 32), (7, 8, 10)).convert("RGBA"), (0, 0), mask)

    grid = Image.new("RGBA", (BIG, BIG), (0, 0, 0, 0))
    grid_draw = ImageDraw.Draw(grid)
    step = 56 * S
    for i in range(-BIG, BIG * 2, step):
        grid_draw.line([(i, 0), (i + BIG, BIG)], fill=(255, 255, 255, 9), width=S)
        grid_draw.line([(i, 0), (i - BIG, BIG)], fill=(255, 255, 255, 9), width=S)
    icon = Image.alpha_composite(
        icon,
        Image.composite(grid, Image.new("RGBA", (BIG, BIG), (0, 0, 0, 0)), mask),
    )

    ambience = Image.new("RGBA", (BIG, BIG), (0, 0, 0, 0))
    ImageDraw.Draw(ambience).ellipse(
        [BIG * 0.16, BIG * 0.10, BIG * 0.84, BIG * 0.70],
        fill=(216, 250, 79, 22),
    )
    ambience = ambience.filter(ImageFilter.GaussianBlur(70 * S))
    icon = Image.alpha_composite(
        icon,
        Image.composite(ambience, Image.new("RGBA", (BIG, BIG), (0, 0, 0, 0)), mask),
    )

    back_one = draw_window_panel(560, 392, (22, 26, 31, 255), (44, 50, 60, 255), (28, 33, 40, 255), 4, 54)
    paste_rotated(icon, back_one, (592, 590), 11)
    back_two = draw_window_panel(560, 392, (31, 36, 42, 255), (66, 74, 86, 255), (40, 46, 55, 255), 4, 54)
    paste_rotated(icon, back_two, (556, 508), 5)

    front = draw_window_panel(584, 400, (9, 12, 16, 255), LIME, (17, 22, 28, 255), 7, 48)
    pin = pin_layer(300)
    front.alpha_composite(
        pin,
        (int(292 * S - pin.width / 2), int(225 * S - pin.height / 2)),
    )
    paste_rotated(icon, front, (505, 395), 0, 190)

    frame = ImageDraw.Draw(icon)
    frame.rounded_rectangle(
        [BIG * 0.012, BIG * 0.012, BIG * 0.988, BIG * 0.988],
        radius=BIG * 0.215,
        outline=(255, 255, 255, 42),
        width=2 * S,
    )
    return icon.resize((size, size), Image.LANCZOS)


def tray_template(size):
    """Monochrome template glyph: the pin mark, filled black on transparency."""
    big = size * 8
    canvas = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    r = big * 0.30
    cx = big / 2
    cy = big * 0.36
    draw.polygon(
        [
            ((cx - r * 0.68), (cy + r * 0.30)),
            (cx, (cy + r * 1.7)),
            ((cx + r * 0.68), (cy + r * 0.30)),
        ],
        fill=(0, 0, 0, 255),
    )
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(0, 0, 0, 255))
    eye = r * 0.40
    draw.ellipse([cx - eye, cy - eye, cx + eye, cy + eye], fill=(0, 0, 0, 0))
    return canvas.resize((size, size), Image.LANCZOS)


def tray_color(size):
    big = size * 8
    mask = squircle_mask(big, int(big * 0.24))
    icon = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    icon.paste(gradient(big, (24, 27, 32), (10, 12, 15)).convert("RGBA"), (0, 0), mask)
    pin = pin_layer(int(big * 0.64))
    icon.alpha_composite(pin, (int(big / 2 - pin.width / 2), int(big / 2 - pin.height / 2)))
    return icon.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(BUILD, exist_ok=True)
    icon = app_icon()
    icon.save(os.path.join(BUILD, "icon.png"))
    icon.save(
        os.path.join(BUILD, "icon.ico"),
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    iconset = os.path.join(BUILD, "icon.iconset")
    os.makedirs(iconset, exist_ok=True)
    for name, size in [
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
    ]:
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
