"""Independent checks for the InSys Photo tests.

The tests hand this script pictures the app made and ask a second opinion from
Pillow, NumPy and psd-tools. Nothing here shares code with the app.

Usage: python3 oracle.py <command> <args...>   (prints one JSON object)
"""
import hashlib
import json
import sys
import zipfile

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def rgba(path):
    return np.asarray(Image.open(path).convert("RGBA")).astype(np.float64)


def diff(ours, ref):
    d = np.abs(ours.astype(np.float64) - ref.astype(np.float64))
    return {"max": float(d.max()), "mean": float(d.mean())}


# ---- blend modes, straight from the W3C "Compositing and Blending" text ----
def lum(c):
    return 0.3 * c[..., 0] + 0.59 * c[..., 1] + 0.11 * c[..., 2]


def clip_color(c):
    l = lum(c)[..., None]
    n = c.min(axis=-1, keepdims=True)
    x = c.max(axis=-1, keepdims=True)
    with np.errstate(divide="ignore", invalid="ignore"):
        c = np.where(n < 0, l + (c - l) * l / (l - n), c)
        c = np.where(x > 1, l + (c - l) * (1 - l) / (x - l), c)
    return c


def set_lum(c, l):
    return clip_color(c + (l - lum(c))[..., None])


def sat(c):
    return c.max(axis=-1) - c.min(axis=-1)


def set_sat(c, s):
    out = np.zeros_like(c)
    mx = c.max(axis=-1, keepdims=True)
    mn = c.min(axis=-1, keepdims=True)
    with np.errstate(divide="ignore", invalid="ignore"):
        scaled = (c - mn) * s[..., None] / (mx - mn)
    return np.where(mx > mn, scaled, out)


def blend(mode, cb, cs):
    if mode == "normal":
        return cs
    if mode == "multiply":
        return cb * cs
    if mode == "screen":
        return cb + cs - cb * cs
    if mode == "darken":
        return np.minimum(cb, cs)
    if mode == "lighten":
        return np.maximum(cb, cs)
    if mode == "difference":
        return np.abs(cb - cs)
    if mode == "exclusion":
        return cb + cs - 2 * cb * cs
    if mode == "hard-light":
        return np.where(cs <= 0.5, cb * 2 * cs, cb + (2 * cs - 1) - cb * (2 * cs - 1))
    if mode == "overlay":
        return blend("hard-light", cs, cb)
    if mode == "color-dodge":
        with np.errstate(divide="ignore", invalid="ignore"):
            r = np.minimum(1, cb / (1 - cs))
        return np.where(cb == 0, 0, np.where(cs == 1, 1, r))
    if mode == "color-burn":
        with np.errstate(divide="ignore", invalid="ignore"):
            r = 1 - np.minimum(1, (1 - cb) / cs)
        return np.where(cb == 1, 1, np.where(cs == 0, 0, r))
    if mode == "soft-light":
        d = np.where(cb <= 0.25, ((16 * cb - 12) * cb + 4) * cb, np.sqrt(cb))
        return np.where(cs <= 0.5, cb - (1 - 2 * cs) * cb * (1 - cb), cb + (2 * cs - 1) * (d - cb))
    if mode == "hue":
        return set_lum(set_sat(cs, sat(cb)), lum(cb))
    if mode == "saturation":
        return set_lum(set_sat(cb, sat(cs)), lum(cb))
    if mode == "color":
        return set_lum(cs, lum(cb))
    if mode == "luminosity":
        return set_lum(cb, lum(cs))
    raise SystemExit(f"unknown mode {mode}")


def over(backdrop, source, mode="normal", opacity=1.0, mask=None):
    """Composite source over backdrop (float RGBA 0..255, straight alpha)."""
    cb, ab = backdrop[..., :3] / 255, backdrop[..., 3] / 255
    cs, a_s = source[..., :3] / 255, source[..., 3] / 255 * opacity
    if mask is not None:
        a_s = a_s * mask / 255
    mixed = (1 - ab)[..., None] * cs + ab[..., None] * blend(mode, cb, cs)
    ao = a_s + ab * (1 - a_s)
    with np.errstate(divide="ignore", invalid="ignore"):
        co = (a_s[..., None] * mixed + ((1 - a_s) * ab)[..., None] * cb) / ao[..., None]
    co = np.where(ao[..., None] > 0, co, 0)
    return np.dstack([np.clip(co, 0, 1) * 255, ao * 255])


def cmd_blend(mode, backdrop, source, ours, opacity="1"):
    ref = over(rgba(backdrop), rgba(source), mode, float(opacity))
    o = rgba(ours)
    # colour under fully transparent pixels does not matter
    vis = ref[..., 3] > 0.5
    d = np.abs(o - np.round(ref))
    d[~vis, :3] = 0
    return {"max": float(d.max()), "mean": float(d.mean())}


def cmd_flatten(spec, ours):
    """spec: JSON file { width, height, layers: [{ file, x, y, opacity, mode, mask }] }, bottom layer first."""
    s = json.load(open(spec))
    w, h = s["width"], s["height"]
    canvas = np.zeros((h, w, 4))
    for l in s["layers"]:
        src = rgba(l["file"])
        placed = np.zeros((h, w, 4))
        m = None
        lh, lw = src.shape[:2]
        x, y = l["x"], l["y"]
        x0, y0, x1, y1 = max(0, x), max(0, y), min(w, x + lw), min(h, y + lh)
        if x1 > x0 and y1 > y0:
            placed[y0:y1, x0:x1] = src[y0 - y:y1 - y, x0 - x:x1 - x]
            if l.get("mask"):
                mk = np.asarray(Image.open(l["mask"]).convert("L")).astype(np.float64)
                m = np.zeros((h, w))
                m[y0:y1, x0:x1] = mk[y0 - y:y1 - y, x0 - x:x1 - x]
        canvas = over(canvas, placed, l.get("mode", "normal"), l.get("opacity", 1), m)
    o = rgba(ours)
    d = np.abs(o - np.round(canvas))
    d[canvas[..., 3] < 0.5, :3] = 0
    return {"max": float(d.max()), "mean": float(d.mean())}


# ---- geometry ----
def cmd_geom(op, src, ours):
    a = np.asarray(Image.open(src).convert("RGBA"))
    ref = {"rot90": lambda: np.rot90(a, -1), "rot180": lambda: np.rot90(a, 2), "rot270": lambda: np.rot90(a, 1),
           "fliph": lambda: a[:, ::-1], "flipv": lambda: a[::-1]}[op]()
    o = np.asarray(Image.open(ours).convert("RGBA"))
    return {"same_size": list(o.shape) == list(ref.shape), **(diff(o, ref) if o.shape == ref.shape else {"max": 999, "mean": 999})}


def cmd_resize(method, src, ours):
    o = Image.open(ours).convert("RGB")
    f = {"nearest": Image.NEAREST, "bilinear": Image.BILINEAR, "bicubic": Image.BICUBIC, "lanczos": Image.LANCZOS}[method]
    ref = Image.open(src).convert("RGB").resize(o.size, f)
    return diff(np.asarray(o), np.asarray(ref))


def cmd_gauss(sigma, src, ours):
    ref = Image.open(src).convert("RGB").filter(ImageFilter.GaussianBlur(float(sigma)))
    return diff(np.asarray(Image.open(ours).convert("RGB")), np.asarray(ref))


def cmd_boxblur(radius, src, ours):
    ref = Image.open(src).convert("RGB").filter(ImageFilter.BoxBlur(float(radius)))
    return diff(np.asarray(Image.open(ours).convert("RGB")), np.asarray(ref))


def cmd_pixelate(size, src, ours):
    a = np.asarray(Image.open(src).convert("RGB")).astype(np.float64)
    n = int(size)
    ref = a.copy()
    for y in range(0, a.shape[0], n):
        for x in range(0, a.shape[1], n):
            ref[y:y + n, x:x + n] = a[y:y + n, x:x + n].mean(axis=(0, 1))
    return diff(np.asarray(Image.open(ours).convert("RGB")), np.round(ref))


# ---- adjustments ----
def luma(a):
    return 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]


def cmd_adjust(name, params, src, ours):
    p = json.loads(params)
    a = rgba(src)
    c = a[..., :3]
    if name == "invert":
        r = 255 - c
    elif name == "desaturate":
        r = np.repeat(luma(c)[..., None], 3, axis=2)
    elif name == "threshold":
        r = np.repeat((np.where(luma(c) >= p["level"], 255, 0))[..., None], 3, axis=2)
    elif name == "levels":
        t = np.clip((c - p["inBlack"]) / (p["inWhite"] - p["inBlack"]), 0, 1)
        r = p["outBlack"] + (p["outWhite"] - p["outBlack"]) * t ** (1 / p["gamma"])
    elif name == "posterize":
        n = p["levels"]
        r = np.minimum(n - 1, np.floor(c * n / 256)) * 255 / (n - 1)
    elif name == "sepia":
        m = np.array([[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]])
        r = np.minimum(255, c @ m.T)
    elif name == "channel-mixer":
        m = np.array([[p["rr"], p["rg"], p["rb"]], [p["gr"], p["gg"], p["gb"]], [p["br"], p["bg"], p["bb"]]]) / 100
        r = c @ m.T
    elif name == "brightness-contrast":
        k = p["contrast"] * 1.275
        f = 259 * (k + 255) / (255 * (259 - k))
        r = f * (c - 128) + 128 + p["brightness"] * 1.275
    elif name == "gradient-map":
        dark = np.array([int(p["dark"][i:i + 2], 16) for i in (1, 3, 5)], dtype=np.float64)
        light = np.array([int(p["light"][i:i + 2], 16) for i in (1, 3, 5)], dtype=np.float64)
        l = np.round(luma(c))[..., None]
        r = dark + (light - dark) * l / 255
    else:
        raise SystemExit(f"no reference for {name}")
    ref = np.dstack([np.round(np.clip(r, 0, 255)), a[..., 3]])
    return diff(rgba(ours), ref)


def cmd_hist(src):
    a = np.asarray(Image.open(src).convert("RGBA"))
    vis = a[..., 3] > 0
    out = {k: np.bincount(a[..., i][vis], minlength=256).tolist() for i, k in enumerate("rgb")}
    out["l"] = np.bincount(np.round(luma(a[..., :3].astype(np.float64))[vis]).astype(int), minlength=256).tolist()
    out["count"] = int(vis.sum())
    return out


# ---- selections ----
def gray(path):
    return np.asarray(Image.open(path).convert("L")).astype(np.int32)


def cmd_polygon(points, ours):
    o = gray(ours)
    img = Image.new("L", (o.shape[1], o.shape[0]), 0)
    ImageDraw.Draw(img).polygon([tuple(p) for p in json.loads(points)], fill=255)
    ref = np.asarray(img).astype(np.int32)
    return {"different": int(((o >= 128) != (ref >= 128)).sum()), "area_ours": int((o >= 128).sum()), "area_ref": int((ref >= 128).sum())}


def cmd_wand(src, x, y, tolerance, contiguous, ours):
    a = np.asarray(Image.open(src).convert("RGBA")).astype(np.int32)
    h, w = a.shape[:2]
    x, y, tol = int(x), int(y), int(tolerance)
    d = np.abs(a - a[y, x]).max(axis=2)
    d[(a[..., 3] == 0) & (a[y, x, 3] == 0)] = 0
    ok = d <= tol
    if contiguous == "1":
        seen = np.zeros((h, w), dtype=bool)
        stack = [(y, x)]
        while stack:
            cy, cx = stack.pop()
            if cy < 0 or cx < 0 or cy >= h or cx >= w or seen[cy, cx] or not ok[cy, cx]:
                continue
            seen[cy, cx] = True
            stack.extend([(cy + 1, cx), (cy - 1, cx), (cy, cx + 1), (cy, cx - 1)])
        ok = seen
    o = gray(ours)
    return {"different": int(((o == 255) != ok).sum()), "selected": int(ok.sum())}


def cmd_grow(src, r, ours):
    a = gray(src)
    r = int(r)
    h, w = a.shape
    if r >= 0:
        p = np.pad(a, r, constant_values=0)
        ref = np.zeros_like(a)
        for dy in range(2 * r + 1):
            for dx in range(2 * r + 1):
                ref = np.maximum(ref, p[dy:dy + h, dx:dx + w])
    else:
        r = -r
        p = np.pad(a, r, constant_values=255)  # shrinking does not pull away from the edges of the picture
        ref = np.full_like(a, 255)
        for dy in range(2 * r + 1):
            for dx in range(2 * r + 1):
                ref = np.minimum(ref, p[dy:dy + h, dx:dx + w])
    return diff(gray(ours), ref)


# ---- files ----
def cmd_rgba_hash(path):
    im = Image.open(path)
    return {"mode": im.mode, "size": list(im.size), "format": im.format, "sha": hashlib.sha256(im.convert("RGBA").tobytes()).hexdigest()}


def cmd_gray_hash(path):
    im = Image.open(path)
    return {"mode": im.mode, "size": list(im.size), "sha": hashlib.sha256(im.convert("L").tobytes()).hexdigest()}


def cmd_makepngs(folder):
    """Write PNG files of every kind Pillow can make, with the RGBA bytes each one stands for."""
    rs = np.random.RandomState(7)
    w, h = 37, 23
    base = rs.randint(0, 256, (h, w, 4), dtype=np.uint8)
    out = {}

    def save(name, im, **kw):
        im.save(f"{folder}/{name}.png", **kw)
        back = Image.open(f"{folder}/{name}.png")
        if back.mode.startswith("I"):  # 16 bits a channel: Pillow's own conversion clips instead of scaling, so do it by hand
            g = (np.asarray(back).astype(np.uint32) >> 8).astype(np.uint8)
            back = Image.fromarray(np.dstack([g, g, g, np.full_like(g, 255)]), "RGBA")
        out[name] = hashlib.sha256(back.convert("RGBA").tobytes()).hexdigest()

    save("rgba", Image.fromarray(base, "RGBA"))
    save("rgb", Image.fromarray(base[..., :3], "RGB"))
    save("gray", Image.fromarray(base[..., 0], "L"))
    save("gray-alpha", Image.fromarray(base[..., :2], "LA"))
    save("palette", Image.fromarray(base[..., :3], "RGB").quantize(64))
    pal = Image.fromarray(base[..., :3], "RGB").quantize(16)
    save("palette-transparent", pal, transparency=3)
    save("one-bit", Image.fromarray(base[..., 0], "L").convert("1"))
    save("rgb-optimized", Image.fromarray(base[..., :3], "RGB"), optimize=True, compress_level=9)
    save("gray-16", Image.fromarray(base[..., 0].astype(np.uint16) * 257))
    save("big", Image.fromarray(rs.randint(0, 256, (300, 400, 4), dtype=np.uint8), "RGBA"))
    return out


def cmd_imginfo(path):
    im = Image.open(path)
    im.load()
    a = np.asarray(im.convert("RGBA")).astype(np.float64)
    return {"format": im.format, "mode": im.mode, "size": list(im.size), "mean": [float(a[..., i].mean()) for i in range(4)]}


def cmd_imgdiff(a, b):
    x, y = rgba(a), rgba(b)
    if x.shape != y.shape:
        return {"max": 999, "mean": 999, "shapes": [list(x.shape), list(y.shape)]}
    return diff(x[..., :3], y[..., :3])


def cmd_psdinfo(path, flat=None):
    from psd_tools import PSDImage
    psd = PSDImage.open(path)
    layers = []
    for l in psd:
        layers.append({"name": l.name, "left": l.left, "top": l.top, "width": l.width, "height": l.height, "opacity": l.opacity,
                       "blend": l.blend_mode.name.lower(), "visible": bool(l.visible), "mask": l.mask is not None, "kind": l.kind})
    out = {"size": [psd.width, psd.height], "layers": layers}
    if flat:
        comp = np.asarray(psd.composite(force=True).convert("RGBA")).astype(np.float64)
        ref = rgba(flat)
        d = np.abs(comp - ref)
        d[ref[..., 3] < 1, :3] = 0
        out["composite"] = {"max": float(d.max()), "mean": float(d.mean())}
        if psd.has_preview():
            out["preview"] = diff(np.asarray(psd.topil().convert("RGBA")).astype(np.float64)[..., :3] * (ref[..., 3:] > 254), ref[..., :3] * (ref[..., 3:] > 254))
    return out


def cmd_makepsd(path):
    """A Photoshop file written by psd-tools: two pixel layers, the upper one half see-through and offset."""
    from psd_tools import PSDImage
    rs = np.random.RandomState(3)
    w, h = 60, 40
    psd = PSDImage.new("RGB", (w, h))
    bottom = Image.fromarray(np.dstack([rs.randint(0, 256, (h, w, 3), dtype=np.uint8), np.full((h, w), 255, np.uint8)]), "RGBA")
    top_px = rs.randint(0, 256, (12, 20, 4), dtype=np.uint8)
    top = Image.fromarray(top_px, "RGBA")
    a = psd.create_pixel_layer(bottom, name="Bottom")
    b = psd.create_pixel_layer(top, name="Top patch", left=7, top=5)
    b.opacity = 128
    psd.save(path)
    # what psd-tools itself reads back from the file it wrote is the reference
    again = PSDImage.open(path)
    layers = []
    for l, name in zip(again, ["bottom", "top"]):
        l.topil().convert("RGBA").save(f"{path}.{name}.png")
        layers.append({"name": l.name, "left": l.left, "top": l.top, "opacity": l.opacity, "mask": l.mask is not None and l.mask.width > 0})
    return {"size": [w, h], "layers": layers}


def cmd_zipinfo(path):
    with zipfile.ZipFile(path) as z:
        bad = z.testzip()
        names = z.namelist()
        manifest = json.loads(z.read("manifest.json"))
        shas = {}
        for n in names:
            if n.endswith(".png"):
                import io
                im = Image.open(io.BytesIO(z.read(n)))
                shas[n] = {"mode": im.mode, "size": list(im.size), "sha": hashlib.sha256(im.convert("RGBA" if im.mode != "L" else "L").tobytes()).hexdigest()}
    return {"bad": bad, "names": names, "manifest": manifest, "images": shas}


def cmd_makejpeg(path, kind="plain"):
    rs = np.random.RandomState(11)
    a = np.zeros((48, 64, 3), dtype=np.uint8)
    a[:, :32] = [200, 30, 40]
    a[:, 32:] = [20, 60, 210]
    a[:8] = [240, 240, 240]
    im = Image.fromarray(a, "RGB")
    if kind == "rotated":  # stored sideways, with a note for the viewer to turn it upright
        ex = Image.Exif()
        ex[0x0112] = 6
        im.rotate(90, expand=True).save(path, quality=95, exif=ex)
    elif kind == "webp":
        im.save(path, lossless=True)
    elif kind == "gif":
        im.convert("P").save(path)
    elif kind == "bmp":
        im.save(path)
    else:
        im.save(path, quality=95)
    return {"size": [64, 48]}


if __name__ == "__main__":
    fn = globals().get("cmd_" + sys.argv[1].replace("-", "_"))
    if not fn:
        raise SystemExit(f"unknown command {sys.argv[1]}")
    print(json.dumps(fn(*sys.argv[2:])))
