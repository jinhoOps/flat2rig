"""Finish an approved master: fill small spots, lighten the knit, and cut it off its flat background.

    python tools/characters/master_clean.py in.png out.png [--spot x,y,r ...] [--lighten y0,amount] [--smooth x0,y0,x1,y1]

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
    return lib.layer(colour, a)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--spot", action="append", default=[], help="x,y,r: repaint a stray mark from its surroundings")
    ap.add_argument("--lighten", help="y0,amount: paler violet knit below y0")
    ap.add_argument("--smooth", help="x0,y0,x1,y1: median-filter away fine texture in this box")
    a = ap.parse_args()
    rgb = lib.load(a.src)[..., :3]
    bg = np.median(rgb[:8].reshape(-1, 3), axis=0)
    for spot in a.spot:
        x, y, r = (float(v) for v in spot.split(","))
        mask = lib.ellipse_mask(rgb.shape[:2], (x, y), r, r) > 0.2
        rgb = lib.harmonic(rgb, mask)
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
    out = matte(rgb, bg)
    lib.save(a.dst, out)
    grey = np.full_like(out, 0.5)
    grey[..., 3] = 1
    lib.save(Path(a.dst).with_name(Path(a.dst).stem + "_grey.png"), lib.over(out, grey))


if __name__ == "__main__":
    main()
