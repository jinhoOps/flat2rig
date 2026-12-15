"""Finish an approved master: fill small spots, lighten the knit, and cut it off its flat background.

    python tools/characters/master_clean.py in.png out.png [--spot x,y,r ...] [--lighten y0,amount] [--smooth x0,y0,x1,y1] [--blue y0,hue] [--flat x,y;...]

`out.png` is RGBA; `out_grey.png` next to it is the same on mid grey (the background for later part edits).
"""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

import lib


def matte(rgb, bg):
    """Alpha for a character on a flat background: hard inside, unmixed in the two pixels of the rim."""
    back = np.abs(rgb - bg).sum(-1) < 6 / 255
    inner = ndimage.distance_transform_edt(~back) > 3
    fore = lib.nearest_fill(rgb, inner)
    span = fore - bg
    a = np.clip(((rgb - bg) * span).sum(-1) / np.maximum((span * span).sum(-1), 1e-4), 0, 1)
    a = np.where(back, 0, np.where(inner, 1, a))
    colour = np.where((a[..., None] < 0.98) & (a[..., None] > 0), fore, rgb)
    # Rim pixels that kept a green cast take the colour of the nearest clean one (the character has no green).
    cast = (colour[..., 1] > colour[..., 0] + 0.02) & (colour[..., 1] > colour[..., 2] + 0.02)
    colour = np.where(cast[..., None], lib.nearest_fill(colour, ~cast & (a > 0.9)), colour)
    # Smooth the jagged silhouette, then give a rim that is paler than its inside the inside colour.
    a = lib.smoothstep(0.28, 0.82, ndimage.gaussian_filter(a, 0.9))
    depth = ndimage.distance_transform_edt(a > 0.5)
    inside = lib.nearest_fill(colour, depth > 3)
    lum = np.array([0.299, 0.587, 0.114], np.float32)
    pale = (a > 0) & (depth <= 2.5) & (colour @ lum - inside @ lum > 0.06)
    colour = np.where(pale[..., None], inside, colour)
    return lib.layer(colour, a)


def flatten_cloth(rgb, outline):
    """Two flat tones and one thin dark purple line, like the rest of the knit.

    The cloth is whatever the edit's own heavy outline encloses inside `outline`.
    """
    zone = lib.poly_mask(rgb.shape[:2], outline, smooth=False) > 0.5
    lum = rgb @ np.array([0.299, 0.587, 0.114], np.float32)
    black = ndimage.binary_closing(zone & (lum < 0.24), iterations=2)
    labels, count = ndimage.label(zone & ~black)
    lavender = (rgb[..., 2] - rgb[..., 1] > 0.05) & (rgb[..., 2] > 0.5)
    share = ndimage.mean(lavender.astype(np.float32), labels, np.arange(1, count + 1))
    sizes = ndimage.sum_labels(np.ones_like(lum), labels, np.arange(1, count + 1))
    boxes = ndimage.find_objects(labels)
    # the sweater below the outline starts lower than the middle of the region; the collar does not
    middle = np.mean([y for _, y in outline])
    keep = [i + 1 for i in range(count) if share[i] > 0.5 and sizes[i] > 1500 and boxes[i][0].start < middle - 20]
    cloth = np.isin(labels, keep) & ndimage.binary_dilation(lavender, iterations=4)
    cloth = ndimage.binary_fill_holes(ndimage.binary_closing(cloth, iterations=3))
    cloth[: int(min(y for _, y in outline)) + 40] = False  # nothing of the collar reaches the chin
    soft = ndimage.median_filter(np.where(cloth, lum, 0.75), 17)
    shade = ndimage.gaussian_filter((soft < 0.74).astype(np.float32), 3) > 0.5
    base, dark = np.array([222, 210, 251], np.float32) / 255, np.array([180, 163, 229], np.float32) / 255
    line = np.array([92, 62, 112], np.float32) / 255
    away = ndimage.distance_transform_edt(~cloth)
    # the heavy rim left by the edit gives way to whatever lies behind it
    top = min(y for _, y in outline)
    heavy = (lum < 0.42) & (away <= 14) & ~cloth & zone
    heavy[: int(top) + 45] = False  # keep the chin line above
    source = ~ndimage.binary_dilation(heavy, iterations=7) & ~cloth
    out = np.where(heavy[..., None], lib.nearest_fill(rgb, source), rgb)
    out = np.where(cloth[..., None], np.where(shade[..., None], dark, base), out)
    # fold lines the edit drew inside the cloth, long ones only (not its texture)
    fold = cloth & (lum < 0.45) & ~black
    fold |= cloth & black
    parts, n = ndimage.label(fold)
    long = [i + 1 for i, box in enumerate(ndimage.find_objects(parts)) if max(box[0].stop - box[0].start, box[1].stop - box[1].start) > 28]
    fold = np.isin(parts, long)
    edge = (~cloth & (away <= 2.6)) | (cloth & ~ndimage.binary_erosion(cloth))
    ink = ndimage.gaussian_filter((edge | fold).astype(np.float32), 0.7)[..., None]
    return (out + (line - out) * np.clip(ink * 1.3, 0, 1)).astype(np.float32)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--spot", action="append", default=[], help="x,y,r: repaint a stray mark from its surroundings")
    ap.add_argument("--lighten", help="y0,amount: paler violet knit below y0")
    ap.add_argument("--smooth", help="x0,y0,x1,y1: median-filter away fine texture in this box")
    ap.add_argument("--blue", help="y0,hue: pull mint and teal hair below y0 to this hue (degrees)")
    ap.add_argument("--flat", help="x,y;x,y;...: redraw the lavender cloth inside this outline as two flat tones with a thin line")
    a = ap.parse_args()
    rgb = lib.load(a.src)[..., :3]
    bg = np.median(rgb[:8].reshape(-1, 3), axis=0)
    for spot in a.spot:
        x, y, r = (float(v) for v in spot.split(","))
        mask = lib.ellipse_mask(rgb.shape[:2], (x, y), r, r) > 0.2
        lum = rgb @ np.array([0.299, 0.587, 0.114], np.float32)
        around = (lib.ellipse_mask(rgb.shape[:2], (x, y), r + 6, r + 6) > 0.5) & ~mask
        rgb = lib.harmonic(rgb, mask, ~mask & (lum < np.median(lum[around]) + 0.12))
    if a.smooth:
        x0, y0, x1, y1 = (int(float(v)) for v in a.smooth.split(","))
        rgb[y0:y1, x0:x1] = ndimage.median_filter(rgb[y0:y1, x0:x1], (7, 7, 1))
    if a.lighten:
        y0, amount = (float(v) for v in a.lighten.split(","))
        hsv = np.asarray(Image.fromarray((rgb * 255).round().astype(np.uint8)).convert("HSV"), np.float32)
        h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
        rows = np.arange(rgb.shape[0], dtype=np.float32)[:, None]
        knit = ((h >= 160) & (h <= 204) & (s > 35)).astype(np.float32) * lib.smoothstep(y0 - 60, y0 + 60, rows)
        knit = ndimage.gaussian_filter(knit, 2) * amount
        lit = np.dstack([h, s * (1 - 0.6 * knit), v + (255 - v) * knit]).round().clip(0, 255).astype(np.uint8)
        rgb = np.where((knit > 0.004)[..., None], np.asarray(Image.fromarray(lit, "HSV").convert("RGB"), np.float32) / 255, rgb)
    if a.blue:
        y0, hue = (float(v) for v in a.blue.split(","))
        hsv = np.asarray(Image.fromarray((rgb * 255).round().astype(np.uint8)).convert("HSV"), np.float32)
        h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
        rows = np.arange(rgb.shape[0])[:, None]
        back = np.abs(rgb - bg).sum(-1) < 6 / 255
        teal = (h >= 100) & (h <= 214 / 360 * 255) & (s > 10) & (v > 130) & (rows > y0) & ~back
        weight = ndimage.gaussian_filter(ndimage.binary_dilation(teal).astype(np.float32), 1.2) * ~back
        cooled = np.dstack([np.where(weight > 0.01, hue / 360 * 255, h), np.maximum(s, 72 * (weight > 0.01)), v]).round().clip(0, 255)
        cooled = np.asarray(Image.fromarray(cooled.astype(np.uint8), "HSV").convert("RGB"), np.float32) / 255
        rgb = rgb + (cooled - rgb) * weight[..., None]
    if a.flat:
        rgb = flatten_cloth(rgb, [tuple(map(float, p.split(","))) for p in a.flat.split(";")])
    out = matte(rgb, bg)
    lib.save(a.dst, out)
    grey = np.full_like(out, 0.5)
    grey[..., 3] = 1
    lib.save(Path(a.dst).with_name(Path(a.dst).stem + "_grey.png"), lib.over(out, grey))


if __name__ == "__main__":
    main()
