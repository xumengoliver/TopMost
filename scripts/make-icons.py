#!/usr/bin/env python3
"""Generate all TopMost icons from the official logo artwork.

Source of truth: build/logo-source.png (also mirrored from the supplied
desktop logo). Produces:
  - build/icon.png / icon.icns / icon.ico + icon.iconset
  - build/tray.png / tray@2x.png (Windows/Linux tray, colored)
  - build/trayTemplate.png / trayTemplate@2x.png (macOS tray, colored logo)
  - src/renderer/assets/logo.png and logo-mark.png (in-app brand assets)

Requires Pillow; run with the bundled Python.
"""

from __future__ import annotations

import os
import subprocess
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "build")
ASSETS = os.path.join(ROOT, "src", "renderer", "assets")
SOURCE = os.path.join(BUILD, "logo-source.png")


def load_source() -> Image.Image:
    if not os.path.exists(SOURCE):
        raise SystemExit(
            f"missing {SOURCE}. Copy the product logo there before generating icons."
        )
    image = Image.open(SOURCE).convert("RGBA")
    width, height = image.size
    if width != height:
        side = max(width, height)
        canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        canvas.paste(image, ((side - width) // 2, (side - height) // 2), image)
        image = canvas
    return image


def save_resized(image: Image.Image, path: str, size: int) -> None:
    image.resize((size, size), Image.LANCZOS).save(path)


def app_icon(source: Image.Image) -> Image.Image:
    return source.resize((1024, 1024), Image.LANCZOS)


def logo_mark(source: Image.Image) -> Image.Image:
    alpha = source.getchannel("A")
    bbox = alpha.point(lambda a: 255 if a > 8 else 0).getbbox() or (0, 0, *source.size)
    crop = source.crop(bbox)
    side = max(crop.size)
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.paste(crop, ((side - crop.width) // 2, (side - crop.height) // 2), crop)
    pad = max(1, int(side * 0.045))
    padded = Image.new("RGBA", (side + pad * 2, side + pad * 2), (0, 0, 0, 0))
    padded.paste(square, (pad, pad), square)
    return padded.resize((512, 512), Image.LANCZOS)


def main() -> None:
    os.makedirs(BUILD, exist_ok=True)
    os.makedirs(ASSETS, exist_ok=True)
    source = load_source()
    icon = app_icon(source)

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
        save_resized(source, os.path.join(iconset, name), size)

    if sys.platform == "darwin":
        subprocess.run(
            ["iconutil", "-c", "icns", iconset, "-o", os.path.join(BUILD, "icon.icns")],
            check=True,
        )

    # Tray: colored product logo at menu-bar friendly sizes.
    save_resized(source, os.path.join(BUILD, "trayTemplate.png"), 22)
    save_resized(source, os.path.join(BUILD, "trayTemplate@2x.png"), 44)
    save_resized(source, os.path.join(BUILD, "tray.png"), 32)
    save_resized(source, os.path.join(BUILD, "tray@2x.png"), 64)

    # In-app branding.
    save_resized(source, os.path.join(ASSETS, "logo.png"), 512)
    logo_mark(source).save(os.path.join(ASSETS, "logo-mark.png"))
    print("icons written from", SOURCE)


if __name__ == "__main__":
    main()
