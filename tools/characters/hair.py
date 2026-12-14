"""Rear hair: the drawn strands stay, everything hidden becomes the shaded underside."""

import numpy as np
from scipy import ndimage

import lib
from lib import smoothstep


def noise(shape, sigma, seed):
    n = ndimage.gaussian_filter(np.random.default_rng(seed).standard_normal(shape), sigma)
    return (n / (np.abs(n).std() * 2.5 + 1e-6)).clip(-1, 1).astype(np.float32)


def rear_hair(cfg, back, original, fg, owner_back, locks, painted=None):
    """Keep drawn rear hair; repaint everything hidden as the shaded underside with strands."""
    shape = back.shape[:2]
    rh = cfg["rearHair"]
    col = {k: np.array(rh[k], np.float32) / 255 for k in ("shadow", "deep", "light")}
    yy, xx = np.mgrid[0 : shape[0], 0 : shape[1]].astype(np.float32)
    wave = 9 * np.sin(yy / 57.0 + xx / 180.0) + 4 * np.sin(yy / 23.0)
    broad = noise(shape, (60, 7), 1)
    fine = noise(shape, (26, 1.3), 2)
    cols = np.clip(xx + wave, 0, shape[1] - 1)
    broad = ndimage.map_coordinates(broad, [yy, cols], order=1, mode="nearest")
    fine = ndimage.map_coordinates(fine, [yy, cols], order=1, mode="nearest")
    synth = np.ones(shape + (3,), np.float32) * col["shadow"]
    for field, amount in ((broad, 0.9), (fine, 0.55)):
        synth += np.clip(field, 0, None)[..., None] * (col["light"] - col["shadow"]) * amount
        synth += np.clip(-field, 0, None)[..., None] * (col["deep"] - col["shadow"]) * amount

    # Strand line art borrowed from the front locks, pushed into shadow, so the underside is not a smooth curtain.
    mean = (locks[..., :3] * locks[..., 3:]).sum((0, 1)) / max(locks[..., 3].sum(), 1)
    for dx, dy, amount in ((-64, 46, 0.75), (78, -18, 0.75), (20, 140, 0.7), (-30, -90, 0.6)):
        t = ndimage.shift(locks, (dy, dx, 0), order=1, mode="constant")
        tone = (col["shadow"] + (t[..., :3] - mean) * 0.8).clip(0, 1)
        synth = synth + (tone - synth) * (t[..., 3:] * amount)
    if painted is not None:
        # A tighter model pass painted real strands behind the body; prefer them where it did.
        k = smoothstep(0.6, 0.95, ndimage.uniform_filter(painted[..., 3], 9))[..., None]
        synth = synth * (1 - k) + painted[..., :3] * 0.96 * k
    fill = (lib.poly_mask(shape, rh["fill"]) > 0.5) & (lib.erode((fg > 0.98).astype(np.float32), 2) > 0.5)
    alpha = np.maximum(back[..., 3], fill.astype(np.float32))
    drawn = owner_back & (back[..., 3] > 0.5)
    hidden = (alpha > 0.01) & ~drawn
    # Blend from the drawn strands into the synthetic shade so no seam shows.
    near = lib.harmonic(back[..., :3], hidden & (ndimage.distance_transform_edt(~drawn) < 26), drawn)
    dist = ndimage.distance_transform_edt(~drawn)
    t = smoothstep(2, 24, dist)[..., None]
    rgb = np.where(hidden[..., None], near * (1 - t) + synth * t, back[..., :3])
    return lib.layer(rgb, alpha)
