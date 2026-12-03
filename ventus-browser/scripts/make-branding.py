#!/usr/bin/env python3
"""Draw the Ventus icon and write it in every format the Firefox build wants.

    scripts/make-branding.py

The icon is a rounded square with a violet-to-coral gradient and a white "V". It is
drawn here rather than kept as artwork so that the PNG, ICO, ICNS and SVG versions all
come from the same few numbers. The output is committed; the build only copies it.

Needs Pillow.
"""

from __future__ import annotations

import pathlib
import sys

from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "branding"

# Geometry, as fractions of the icon's side.
CORNER = 0.225
TOP_COLOR = (124, 92, 255)  # violet
BOTTOM_COLOR = (255, 122, 144)  # coral
MARK = [(0.285, 0.33), (0.5, 0.70), (0.715, 0.33)]
MARK_WIDTH = 0.125
SUPERSAMPLE = 4


def draw_icon(size: int, inset: float = 0.0) -> Image.Image:
    """
    The icon at size x size pixels. inset leaves a transparent margin on every side, as
    a fraction of the side: macOS icons sit inside their canvas, Windows icons fill it.
    """
    big = size * SUPERSAMPLE
    margin = round(big * inset)
    side = big - 2 * margin

    # A top-left to bottom-right gradient: one diagonal line per step.
    gradient = Image.new("RGB", (side, side))
    pen = ImageDraw.Draw(gradient)
    for step in range(2 * side):
        t = step / (2 * side - 1)
        color = tuple(round(a + (b - a) * t) for a, b in zip(TOP_COLOR, BOTTOM_COLOR))
        pen.line([(step, 0), (0, step)], fill=color, width=2)

    mask = Image.new("L", (side, side), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, side - 1, side - 1], radius=round(side * CORNER), fill=255)

    pen = ImageDraw.Draw(gradient)
    points = [(x * side, y * side) for x, y in MARK]
    width = round(side * MARK_WIDTH)
    pen.line(points, fill="white", width=width, joint="curve")
    for x, y in points:  # round caps, and a clean joint
        pen.ellipse([x - width / 2, y - width / 2, x + width / 2, y + width / 2], fill="white")

    icon = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    icon.paste(gradient, (margin, margin), mask)
    return icon.resize((size, size), Image.LANCZOS)


def svg_icon() -> str:
    def rgb(color):
        return "#%02x%02x%02x" % color

    points = " ".join(f"{x * 512:g},{y * 512:g}" for x, y in MARK)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!-- This Source Code Form is subject to the terms of the Mozilla Public
   - License, v. 2.0. If a copy of the MPL was not distributed with this
   - file, You can obtain one at http://mozilla.org/MPL/2.0/. -->
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="{rgb(TOP_COLOR)}"/>
      <stop offset="1" stop-color="{rgb(BOTTOM_COLOR)}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="{CORNER * 512:g}" fill="url(#g)"/>
  <polyline points="{points}" fill="none" stroke="#fff" stroke-width="{MARK_WIDTH * 512:g}" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
"""


def svg_wordmark() -> str:
    return """<?xml version="1.0" encoding="UTF-8"?>
<!-- This Source Code Form is subject to the terms of the Mozilla Public
   - License, v. 2.0. If a copy of the MPL was not distributed with this
   - file, You can obtain one at http://mozilla.org/MPL/2.0/. -->
<svg xmlns="http://www.w3.org/2000/svg" width="172" height="42" viewBox="0 0 172 42">
  <text x="0" y="32" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="34" font-weight="700" letter-spacing="-0.5" fill="context-fill" fill-opacity="context-fill-opacity">Ventus</text>
</svg>
"""


def generate(out: pathlib.Path) -> None:
    (out / "content").mkdir(parents=True, exist_ok=True)

    # Window and taskbar icons (Linux, and the ones the interface itself shows).
    for size in (16, 22, 24, 32, 48, 64, 128, 256):
        draw_icon(size).save(out / f"default{size}.png", optimize=True)

    # Windows: the executable's icon, and the Start menu tiles.
    master = draw_icon(256)
    master.save(out / "firefox.ico", sizes=[(16, 16), (32, 32), (48, 48), (256, 256)])
    draw_icon(64).save(out / "firefox64.ico", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    draw_icon(300, inset=0.18).save(out / "VisualElements_150.png", optimize=True)
    draw_icon(142, inset=0.18).save(out / "VisualElements_70.png", optimize=True)

    # macOS: the application icon, inset in its canvas the way the system expects.
    draw_icon(1024, inset=0.098).save(out / "firefox.icns")

    # About dialog and about: pages.
    draw_icon(192).save(out / "content/about-logo.png", optimize=True)
    draw_icon(384).save(out / "content/about-logo@2x.png", optimize=True)
    (out / "content/about-logo.svg").write_text(svg_icon(), encoding="utf-8")
    (out / "content/about-wordmark.svg").write_text(svg_wordmark(), encoding="utf-8")
    (out / "content/firefox-wordmark.svg").write_text(svg_wordmark(), encoding="utf-8")


def main() -> int:
    generate(OUT)
    print(f"Wrote {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
