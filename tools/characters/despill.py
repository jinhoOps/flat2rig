"""Clean a master drawn on a green background: flatten the background to one colour and, for hair that
picked up the green (chroma bleed), recolour those pixels to the hair's own blue.

    python tools/characters/despill.py in.png out.png [--hair 215]

Assumes the character itself has no green.
"""

import argparse

import numpy as np
from PIL import Image


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--hair", type=float, help="hue in degrees for green-tinted pixels; omit to only flatten")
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
    out = np.where(back[..., None], bg, out)
    Image.fromarray(out.astype(np.uint8)).save(a.dst)


if __name__ == "__main__":
    main()
