#!/usr/bin/env python3
"""Draw the Ventus icon and write it in every format the Firefox build wants.

    scripts/make-branding.py

Ventus is Latin for wind. The icon is a "V" drawn as a gust: one stroke that comes down,
turns, and is carried off to the right, with two shorter streams beside it, in a
mint-to-violet gradient on a midnight-blue tile. It is drawn here rather than kept as
artwork so that the PNG, ICO, ICNS and SVG versions all come from the same few numbers.
The output is committed; the build only copies it.

Needs Pillow.
"""

from __future__ import annotations

import pathlib
import re
import sys

from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "branding"

# Everything below is in the units of a 512 x 512 canvas.
UNITS = 512
CORNER = 115
TILE = [(0.0, (42, 31, 110)), (1.0, (18, 13, 51))]  # top left to bottom right
# The gradient of the strokes runs along this line, from mint through blue to violet.
MARK_LINE = ((100, 150), (450, 300))
MARK = [(0.0, (94, 242, 214)), (0.55, (111, 168, 255)), (1.0, (197, 139, 255))]
# (width, opacity, path). Paths use absolute M and C only; ends and joints are round.
STROKES = [
    (38, 1.0, "M96,186 C136,250 176,318 212,360 C230,380 256,378 268,354 C292,304 314,248 346,200 C372,162 418,142 452,150"),
    (38, 0.6, "M176,172 C200,214 222,254 244,288"),
    (38, 0.6, "M384,240 C400,232 420,228 440,228"),
]
# At 24 pixels and below there is room for the gust alone, drawn heavier.
SMALL_STROKES = [(54, 1.0, STROKES[0][2])]
SMALL = 24
SUPERSAMPLE = 4


def flatten(path: str, steps: int = 160) -> list[tuple[float, float]]:
    """Points along a path of cubic curves, close together."""
    numbers = [float(n) for n in re.findall(r"-?\d+(?:\.\d+)?", path)]
    if re.sub(r"[-\d.,\s]", "", path).strip("C") != "M" or (len(numbers) - 2) % 6:
        raise ValueError(f"only M followed by C segments is understood: {path}")
    points = [(numbers[0], numbers[1])]
    for i in range(2, len(numbers), 6):
        (x0, y0), (x1, y1, x2, y2, x3, y3) = points[-1], numbers[i : i + 6]
        for step in range(1, steps + 1):
            t = step / steps
            a, b, c, d = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t**2, t**3
            points.append((a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3))
    return points


def gradient(side: int, line, stops) -> Image.Image:
    """A side x side picture of a linear gradient along a line given in canvas units."""
    (x1, y1), (x2, y2) = line
    dx, dy = x2 - x1, y2 - y1
    length = dx * dx + dy * dy
    small = 128  # a gradient is smooth, so it is worked out small and enlarged
    picture = Image.new("RGB", (small, small))
    pixels = picture.load()
    for row in range(small):
        for column in range(small):
            x, y = (column + 0.5) * UNITS / small, (row + 0.5) * UNITS / small
            t = min(1.0, max(0.0, ((x - x1) * dx + (y - y1) * dy) / length))
            for (start, first), (end, second) in zip(stops, stops[1:]):
                if t <= end:
                    part = (t - start) / (end - start)
                    pixels[column, row] = tuple(round(a + (b - a) * part) for a, b in zip(first, second))
                    break
    return picture.resize((side, side), Image.BICUBIC)


def draw_icon(size: int, inset: float = 0.0) -> Image.Image:
    """
    The icon at size x size pixels. inset leaves a transparent margin on every side, as
    a fraction of the side: macOS icons sit inside their canvas, Windows icons fill it.
    """
    big = size * SUPERSAMPLE
    margin = round(big * inset)
    side = big - 2 * margin
    scale = side / UNITS

    tile = gradient(side, ((0, 0), (UNITS, UNITS)), TILE)
    colour = gradient(side, MARK_LINE, MARK)
    for width, opacity, path in SMALL_STROKES if size <= SMALL else STROKES:
        mask = Image.new("L", (side, side), 0)
        pen = ImageDraw.Draw(mask)
        # A round brush pressed down all along the path: smooth sides and round ends.
        radius = width * scale / 2
        for x, y in flatten(path):
            pen.ellipse([x * scale - radius, y * scale - radius, x * scale + radius, y * scale + radius], fill=255)
        tile.paste(colour, (0, 0), mask.point(lambda value: round(value * opacity)))

    shape = Image.new("L", (side, side), 0)
    ImageDraw.Draw(shape).rounded_rectangle([0, 0, side - 1, side - 1], radius=round(CORNER * scale), fill=255)
    icon = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    icon.paste(tile, (margin, margin), shape)
    return icon.resize((size, size), Image.LANCZOS)


def svg_icon() -> str:
    def stops(colours):
        return "\n".join(
            f'      <stop offset="{offset:g}" stop-color="#{"%02x%02x%02x" % colour}"/>' for offset, colour in colours
        )

    (x1, y1), (x2, y2) = MARK_LINE
    strokes = "\n".join(
        f'    <path stroke-width="{width}" d="{path}"' + (f' opacity="{opacity:g}"' if opacity < 1 else "") + "/>"
        for width, opacity, path in STROKES
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!-- This Source Code Form is subject to the terms of the Mozilla Public
   - License, v. 2.0. If a copy of the MPL was not distributed with this
   - file, You can obtain one at http://mozilla.org/MPL/2.0/. -->
<svg xmlns="http://www.w3.org/2000/svg" width="{UNITS}" height="{UNITS}" viewBox="0 0 {UNITS} {UNITS}">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1">
{stops(TILE)}
    </linearGradient>
    <linearGradient id="mark" gradientUnits="userSpaceOnUse" x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}">
{stops(MARK)}
    </linearGradient>
  </defs>
  <rect width="{UNITS}" height="{UNITS}" rx="{CORNER}" fill="url(#tile)"/>
  <g fill="none" stroke="url(#mark)" stroke-linecap="round" stroke-linejoin="round">
{strokes}
  </g>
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


def installer_header(mirrored: bool) -> Image.Image:
    """The strip at the top of the Windows installer's pages: the icon on white."""
    width, height, size = 150, 57, 45
    header = Image.new("RGB", (width, height), (255, 255, 255))
    icon = draw_icon(size)
    header.paste(icon, (5 if mirrored else width - size - 5, (height - size) // 2), icon)
    return header


def installer_watermark() -> Image.Image:
    """The panel down the side of the installer's first and last pages."""
    width, height, size = 164, 314, 104
    side = gradient(height, ((0, 0), (UNITS, UNITS)), TILE).crop((0, 0, width, height))
    icon = draw_icon(size)
    side.paste(icon, ((width - size) // 2, 64), icon)
    return side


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

    # The Windows installer's pages. NSIS wants plain 24-bit bitmaps of exactly these sizes.
    installer_header(mirrored=False).save(out / "wizHeader.bmp")
    installer_header(mirrored=True).save(out / "wizHeaderRTL.bmp")
    installer_watermark().save(out / "wizWatermark.bmp")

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
