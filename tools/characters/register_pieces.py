"""Where a redelivered piece (bigger, off the character canvas) belongs on it: uniform scale and offset only.

    register_pieces.py <old aligned layer(s), comma separated> <new layer> [--half left|right] [--scales 0.4,1.2]

Normalised cross-correlation of the two pictures' dark-hair signal over scales and positions; canvas = scale * source + offset.
Prints the best fit, and its alpha overlap (IoU) with the old layer.
"""

import argparse

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.signal import fftconvolve

import char_parts
import lib

LUMA = np.array([0.299, 0.587, 0.114], np.float32)


def load(path):
    p = char_parts.Path(path)
    return char_parts.read(p.parent, p.stem)


def signal(layer):
    return layer[..., 3] * (1.3 - layer[..., :3] @ LUMA)


def shrink(x, f):
    w, h = max(1, round(x.shape[1] * f)), max(1, round(x.shape[0] * f))
    return np.asarray(Image.fromarray(x.astype(np.float32)).resize((w, h), Image.LANCZOS))


def ncc(image, t):
    n = t.size
    t0 = t - t.mean()
    s1 = fftconvolve(image, np.ones(t.shape, np.float32), "valid")
    s2 = fftconvolve(image ** 2, np.ones(t.shape, np.float32), "valid")
    num = fftconvolve(image, t0[::-1, ::-1], "valid")
    return num / np.sqrt(np.maximum(s2 - s1 ** 2 / n, 1e-3) * (t0 ** 2).sum())


def fit(old, new, scales, ds):
    """(score, scale, tx, ty) over `scales`, searched at 1/ds."""
    image = np.pad(shrink(old, 1 / ds), 600 // ds)
    ys, xs = np.nonzero(new > 0.05)
    crop = new[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    best = None
    for s in scales:
        t = shrink(crop, s / ds)
        if t.shape[0] >= image.shape[0] or t.shape[1] >= image.shape[1]:
            continue
        r = ncc(image, t)
        j = np.unravel_index(np.argmax(r), r.shape)
        score = float(r[j])
        if best is None or score > best[0]:
            best = (score, float(s), float(j[1] * ds - 600 - s * xs.min()), float(j[0] * ds - 600 - s * ys.min()))
    return best


def register(old, new, lo=0.4, hi=1.2):
    a, b = signal(old), signal(new)
    _, s, _, _ = fit(a, b, np.arange(lo, hi + 1e-6, 0.025), 6)
    return fit(a, b, np.arange(s - 0.03, s + 0.0301, 0.005), 2)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("old")
    ap.add_argument("new")
    ap.add_argument("--half", choices=("left", "right"))
    ap.add_argument("--side", choices=("left", "right"), help="keep only this half of the old layers")
    a = ap.parse_args()
    old = None
    for p in a.old.split(","):
        l = load(p)
        old = l if old is None else lib.over(l, old)
    new = load(a.new)
    for layer, half in ((old, a.side), (new, a.half)):
        if half:
            x = np.arange(layer.shape[1])[None, :]
            layer[..., 3] *= (x < layer.shape[1] // 2) if half == "left" else (x >= layer.shape[1] // 2)
    score, s, tx, ty = register(old, new)
    h, w = old.shape[:2]
    moved = np.asarray(Image.fromarray(new[..., 3].astype(np.float32)).transform((w, h), Image.AFFINE, (1 / s, 0, -tx / s, 0, 1 / s, -ty / s), Image.BILINEAR))
    iou = ((moved > 0.5) & (old[..., 3] > 0.5)).sum() / ((moved > 0.5) | (old[..., 3] > 0.5)).sum()
    print(f"score {score:.3f}  scale {s:.3f}  offset ({tx:.0f}, {ty:.0f})  alpha IoU {iou:.3f}")
