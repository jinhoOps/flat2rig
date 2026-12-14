"""Clean a master drawn on a green background: flatten the background to one colour and, for hair that
picked up the green (chroma bleed), recolour those pixels to the hair's own blue.

    python tools/characters/despill.py in.png out.png [--hair 215 | --repair --protect x0,y0,x1,y1]

Assumes the character itself has no green.
"""

import argparse

import numpy as np
from PIL import Image
from scipy import ndimage


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--hair", type=float, help="hue in degrees for green-tinted pixels; omit to only flatten")
    ap.add_argument("--repair", action="store_true", help="give tinted pixels the colour of the nearest clean blue strands")
    ap.add_argument("--protect", action="append", default=[], help="x0,y0,x1,y1 never repaired (eyes)")
    a = ap.parse_args()
    im = Image.open(a.src).convert("RGB")
    rgb = np.asarray(im).astype(np.int16)
    h, s, v = (np.asarray(c).astype(np.float32) for c in im.convert("HSV").split())
    greenish = (h >= 45) & (h <= 128) & (s > 25)
    bg = np.median(rgb[:8].reshape(-1, 3), axis=0)
    # background: saturated green, not bright (tinted hair is bright and pale)
    back = greenish & (s > 0.62 * 255) & ((np.abs(rgb - bg).sum(axis=2) < 75) | (v < 0.8 * 255))
    out = rgb.copy()
    if a.hair is not None:
        tint = greenish & ~back
        hsv = np.dstack([np.where(tint, a.hair / 360 * 255, h), np.where(tint, s * 0.8, s), np.where(tint, v * 0.94, v)])
        out = np.asarray(Image.fromarray(hsv.round().astype(np.uint8), "HSV").convert("RGB")).astype(np.int16)
        out = np.where(tint[..., None], out, rgb)
    if a.repair:
        ycc = np.asarray(Image.fromarray(out.astype(np.uint8)).convert("YCbCr"), np.float32)
        deg = h / 255 * 360
        tint = (deg >= 55) & (deg <= 197) & (s > 8) & ~back
        clean = (deg >= 203) & (deg <= 232) & (s > 30) & (v > 140)
        for box in a.protect:
            x0, y0, x1, y1 = (int(float(n)) for n in box.split(","))
            tint[y0:y1, x0:x1] = False
        # take in the antialiased rim of each tinted patch
        tint = ndimage.binary_dilation(tint, iterations=2) & ~back & ((deg >= 45) & (deg <= 207))
        fixed = ycc.copy()
        todo = tint.copy()
        for sigma in (8, 24, 72, 220):
            weight = ndimage.gaussian_filter(clean.astype(np.float32), sigma)
            here = todo & (weight > 0.02)
            for c in (1, 2):
                near = ndimage.gaussian_filter(np.where(clean, ycc[..., c], 0).astype(np.float32), sigma)
                fixed[..., c][here] = near[here] / weight[here]
            todo &= ~here
        rgb_fixed = np.asarray(Image.fromarray(fixed.round().clip(0, 255).astype(np.uint8), "YCbCr").convert("RGB"), np.int16)
        out = np.where(tint[..., None], rgb_fixed, out)
    out = np.where(back[..., None], bg, out)
    Image.fromarray(out.astype(np.uint8)).save(a.dst)


if __name__ == "__main__":
    main()
