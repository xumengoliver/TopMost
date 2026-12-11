#!/usr/bin/env python3
"""Generate all TopMost icons from the official logo artwork.

Source of truth: build/logo-source.png (also mirrored from the supplied
desktop logo) for the app icon and in-app brand assets.
build/pin-glyph.png is the monochrome pushpin mark used for the trays so that
the menu-bar icon stays legible at 16-22px (the full logo turns into a light
square at menu-bar size).

Produces:
  - build/icon.png / icon.icns / icon.ico + icon.iconset
  - build/tray.png / tray@2x.png (Windows/Linux tray, orange pin)
  - build/trayTemplate.png / trayTemplate@2x.png (macOS template, black pin)
  - src/renderer/assets/logo.png and logo-mark.png (in-app brand assets)

Requires Pillow; run with the bundled Python.
"""

from __future__ import annotations

import os
import subprocess
import sys

from PIL import Image, ImageChops, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "build")
ASSETS = os.path.join(ROOT, "src", "renderer", "assets")
SOURCE = os.path.join(BUILD, "logo-source.png")
PIN_GLYPH = os.path.join(BUILD, "pin-glyph.png")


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


def pin_template(mask: Image.Image, size: int) -> Image.Image:
    glyph = mask.getchannel("A").resize((size, size), Image.LANCZOS)
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    image.paste((0, 0, 0, 255), (0, 0), glyph)
    return image


def pin_colored(mask: Image.Image, size: int) -> Image.Image:
    glyph = mask.getchannel("A").resize((size, size), Image.LANCZOS)
    gradient = Image.new("RGBA", (size, size))
    pixels = gradient.load()
    for y in range(size):
        t = y / max(1, size - 1)
        color = (
            round(255 - t * 8),
            round(200 - t * 62),
            round(50 - t * 44),
            255,
        )
        for x in range(size):
            pixels[x, y] = color
    fill = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    fill.paste(gradient, (0, 0), glyph)
    # A one-pixel dark rim keeps the orange readable on light taskbars.
    grown = glyph.filter(ImageFilter.MaxFilter(3 if size <= 32 else 5))
    rim_alpha = ImageChops.subtract(grown, glyph)
    outline = Image.new("RGBA", (size, size), (58, 32, 4, 0))
    outline.putalpha(rim_alpha.point(lambda v: int(v * 0.9)))
    result = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    result.alpha_composite(outline)
    result.alpha_composite(fill)
    return result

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

    # Tray: the full logo collapses into a pale square at menu-bar size.
    # Use the brand's pushpin mark instead: monochrome template on macOS,
    # warm orange pin on Windows/Linux.
    if not os.path.exists(PIN_GLYPH):
        raise SystemExit(f"missing {PIN_GLYPH}; it is committed with the tray assets")
    pin_mask = Image.open(PIN_GLYPH).convert("RGBA")
    pin_template(pin_mask, 22).save(os.path.join(BUILD, "trayTemplate.png"))
    pin_template(pin_mask, 44).save(os.path.join(BUILD, "trayTemplate@2x.png"))
    pin_colored(pin_mask, 32).save(os.path.join(BUILD, "tray.png"))
    pin_colored(pin_mask, 64).save(os.path.join(BUILD, "tray@2x.png"))

    # In-app branding.
    save_resized(source, os.path.join(ASSETS, "logo.png"), 512)
    logo_mark(source).save(os.path.join(ASSETS, "logo-mark.png"))
    print("icons written from", SOURCE)


if __name__ == "__main__":
    main()
