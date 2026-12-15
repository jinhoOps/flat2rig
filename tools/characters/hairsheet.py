"""Rritteang's hair, all of it cut from the owner's two sheets (hair-hood-front.png, hair-hood-back.png).

Both sheets share the canvas of the delivered head parts, so the head's own turn-and-scale (M, t in char_full) puts
them on the figure at one scale and place. Nothing visible is drawn or recoloured. The computer only
  - cuts: the hood and the white collar pieces off (char_layers), the sheet's cut-off bottom edge ends in strand tips,
  - fills what no one sees at rest: the face-shaped hole of the back sheet with the neck gap below it and the part of
    the head the hood hides, with the hair's own dark shade (behind the face, the neck and the hood).
"""

import numpy as np
from scipy import ndimage

import lib
import recut

LUMA = np.array([0.299, 0.587, 0.114], np.float32)


def fade_bottom(layer, cfg):
    """The sheets end at their bottom edge in the middle of strands: the last rows thin out instead of stopping in a line."""
    b = cfg["bottom"]
    h = layer.shape[0]
    y = np.arange(h, dtype=np.float32)[:, None]
    out = layer.copy()
    out[..., 3] *= (1 - lib.smoothstep(b["level"], b["level"] + b["depth"], y))
    return out


def without_collar(src, cfg):
    """The front sheet's hair without the white collar pieces: they and the outline round them go, the locks that
    cross them stay (a lock is much thicker than the outline)."""
    front, hair = src["front"], src["hair"].copy()
    h, w = hair.shape[:2]
    yy = np.mgrid[0:h, 0:w][0]
    lum = front[..., :3] @ LUMA
    light = (front[..., 3] > 0.02) & (lum > 0.66) & (yy > cfg["collarBelow"])
    label, n = ndimage.label(ndimage.binary_opening(light, iterations=2))
    sizes = ndimage.sum_labels(light, label, np.arange(1, n + 1))
    pieces = np.isin(label, 1 + np.nonzero(sizes > 4000)[0])
    zone = ndimage.binary_dilation(ndimage.binary_fill_holes(ndimage.binary_closing(pieces, iterations=10)), iterations=cfg["collarReach"])
    strands = ndimage.binary_opening((hair[..., 3] > 0.5) & (lum < 0.62), structure=np.ones((3, 3)), iterations=cfg["collarLine"])
    strands = ndimage.binary_dilation(strands, iterations=cfg["collarLine"]) & (hair[..., 3] > 0.02)
    hair[..., 3] *= np.where(zone, ndimage.gaussian_filter(strands.astype(np.float32), 0.7), 1.0)
    return hair


def sheet_hair(src, cfg, warp, M, t, size):
    """The front sheet's hair (no hood, no collar pieces) on the canvas."""
    return warp(fade_bottom(without_collar(src, cfg), cfg), M, t, size)


def rear_hair(src, cfg, warp, M, t, size, debug=False):
    """The back sheet's hair on the canvas, its hidden parts filled with its own dark shade. Returns (rear, fill)."""
    hair = warp(fade_bottom(src["rear"], cfg), M, t, size)
    hood = warp(lib.layer(np.ones(src["hood_b"].shape + (3,), np.float32), src["hood_b"].astype(np.float32)), M, t, size)[..., 3] > 0.5
    solid = hair[..., 3] > 0.5
    seen = solid | hood
    # What the sheet's hair and hood enclose and show nothing of is the head: the face-shaped hole and the neck gap under
    # it (behind the face and the neck), and what the hood covers. Small gaps between curls are background and stay so.
    holes, n = ndimage.label(ndimage.binary_fill_holes(seen) & ~seen)
    area = ndimage.sum_labels(np.ones_like(holes), holes, np.arange(1, n + 1))
    face = np.isin(holes, 1 + np.nonzero(area > cfg["holeArea"])[0])
    # What the hood covers ends inside the hood's outline, so a turn shows no dome.
    mass = ndimage.binary_erosion(np.pad(seen | face, 200), iterations=cfg["inset"])[200:-200, 200:-200]
    fill = (face | (hood & mass)) & ~solid
    fill = ndimage.binary_dilation(fill, iterations=2) & ~solid & (face | hood | fill)
    # The hair's own dark shade, taken beside the hole.
    ring = ndimage.binary_dilation(fill, iterations=40) & solid
    lum = hair[..., :3] @ LUMA
    dark = ring & (lum < np.percentile(lum[ring], 35))
    shade = np.median(hair[..., :3][dark], axis=0)
    paint = np.ones(hair.shape[:2] + (3,), np.float32) * (np.array([1.0, 0.0, 1.0], np.float32) if debug else shade)
    base = lib.layer(paint, ndimage.gaussian_filter(fill.astype(np.float32), 0.8).clip(0, 1))
    return lib.over(hair, base).astype(np.float32), fill
