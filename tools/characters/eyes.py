"""Per-eye layers cut from the original pixels, so that the rest pose reproduces the drawing exactly.

Per-character input (config "eyes"): upper and lower lid curves, iris ellipse, the zone holding everything that
belongs to the eye, a crease polyline and the curve of the closed eye (all in drawing pixels).
"""

import numpy as np
from scipy import ndimage

import lib


def curve_distance(shape, pts):
    m = lib.stroke_mask(shape, pts, [1.2, 1.2]) > 0.2
    return ndimage.distance_transform_edt(~m)


def build_eye(side, cfg, original, face, hair_mask, clean=None):
    """Returns (parts, inpaint_mask). `face` is the skin under the eye before inpainting.

    With `clean` (a drawn picture of the same face without the open eye) the skin comes from it, and every
    pixel of the eye zone that differs from that skin belongs to an eye layer.
    """
    shape = original.shape[:2]
    rgb = original[..., :3]
    upper, lower = cfg["upper"], cfg["lower"]
    k = max((upper[-1][0] - upper[0][0]) / 100.0, 1.0)  # reach of lids and lashes grows with the eye
    opening = lib.poly_mask(shape, upper + lower[::-1][1:-1], smooth=True)
    zone = lib.poly_mask(shape, cfg["zone"]) > 0.5
    free = ~hair_mask
    du, dl = curve_distance(shape, upper), curve_distance(shape, lower)
    crease_stroke = lib.stroke_mask(shape, cfg["crease"], [3 * k, 9 * k, 9 * k, 3 * k]) > 0.1

    # A first smooth skin estimate, only to find the strongly drawn lash pixels.
    guess_area = zone & (lib.dilate(opening, 6) > 0.1)
    guess = lib.harmonic(face[..., :3], zone, (face[..., 3] > 0.9) & ~hair_mask)
    strong = (np.abs(rgb - guess).max(-1) > 0.16) & zone & free
    lash_core = strong & ((du < 24 * k) | (dl < 9 * k)) & (opening < 0.6)
    crease_core = crease_stroke & (np.abs(rgb - guess).max(-1) > 0.05) & zone & free & ~lash_core & (du > 6 * k)

    inpaint = lib.dilate((lash_core | (opening > 0.05) | crease_core | guess_area).astype(np.float32), 2) > 0.5
    inpaint &= zone | (lib.dilate(zone.astype(np.float32), 2) > 0.5)
    if clean is None:
        skin = lib.harmonic(face[..., :3], inpaint, (face[..., 3] > 0.9) & ~inpaint & ~hair_mask)
    else:
        inpaint = lib.dilate((zone & free).astype(np.float32), 2) > 0.5
        skin = clean

    # Sclera: the opening, pushed a few pixels up under the upper lashes (it is the iris stencil).
    up = np.zeros_like(opening)
    up[:-5] = opening[5:]
    sclera_a = np.maximum(opening, up * (du < 7 * k))
    ir = cfg["iris"]
    iris_full = lib.ellipse_mask(shape, ir["c"], ir["rx"], ir["ry"], ir["angle"])
    iris_grown = lib.ellipse_mask(shape, ir["c"], ir["rx"] + 2.5, ir["ry"] + 2.5, ir["angle"]) > 0.3
    inner = lib.erode(opening, 1) > 0.9
    white_known = inner & ~iris_grown & free
    lum = rgb @ np.array([0.299, 0.587, 0.114], np.float32)
    sclera_rgb = lib.harmonic(rgb, (sclera_a > 0.01) & ~white_known, white_known)
    sclera = lib.layer(sclera_rgb, sclera_a)

    # Highlights: small bright specks inside the iris.
    local = ndimage.median_filter(lum, 9)
    bright = (lum > 0.80) & (lum - local > 0.10) & (iris_full > 0.6) & inner & free
    bright = lib.dilate(bright.astype(np.float32), 1) > 0.5
    iris_known = inner & (iris_full > 0.9) & free & ~bright & (du > 2)
    iris_rgb = lib.harmonic(rgb, (iris_full > 0.01) & ~iris_known, iris_known)
    # The part hidden under the upper lid: darker toward the top, like the visible lid shadow.
    yy = (np.mgrid[0 : shape[0], 0 : shape[1]][0] - (ir["c"][1] - ir["ry"])) / (2 * ir["ry"])
    hidden = (iris_full > 0.01) & (opening < 0.5)
    shade = 0.62 + 0.38 * np.clip(yy * 2.2, 0, 1)
    iris_rgb = np.where(hidden[..., None], iris_rgb * shade[..., None], iris_rgb)
    iris = lib.layer(iris_rgb, iris_full)
    iris_vis = iris.copy()
    iris_vis[..., 3] *= sclera_a

    skin_layer = lib.layer(skin, np.ones(shape, np.float32))
    under = lib.over(iris_vis, lib.over(sclera, skin_layer))
    highlight = lib.unmix(rgb, under[..., :3], strong=0.2, floor=0.04)
    highlight[..., 3] *= bright
    under = lib.over(highlight, under)

    rest = lib.unmix(rgb, under[..., :3], strong=0.2, floor=0.03)
    d = np.abs(rgb - under[..., :3]).max(-1)
    keep = free & zone & (d > 0.03)
    upper_area = (du <= dl) | (du < 4)
    crease_area = keep & crease_stroke & (du > 6 * k) & ~lash_core
    lashes_u = keep & upper_area & ~crease_area & (du < 30 * k) & ((du < 14 * k) | (d > 0.1))
    lashes_l = keep & ~upper_area & (dl < 12 * k) & ((opening < 0.6) | (d > 0.25))
    if clean is not None:
        # Every drawn lash pixel, with its soft rim, moves with a lid: whatever stays behind floats in the open
        # position while the lid comes down. The corner wings belong to the upper lid.
        rim = lib.dilate((free & zone & (d > 0.09)).astype(np.float32), 2) > 0.5
        lashes = rim & free & zone & (d > 0.02)
        above = np.mgrid[0 : shape[0], 0 : shape[1]][0] < ir["c"][1] + 0.45 * ir["ry"]
        lashes_u = lashes & above
        lashes_l = lashes & ~above
        crease_area = keep & crease_stroke & (du > 14 * k) & ~lashes

    def part(mask):
        l = rest.copy()
        l[..., 3] *= mask
        return l

    parts = {
        "sclera": sclera,
        "iris": iris,
        "highlight_main": highlight,
        "crease": part(crease_area),
        "lashes_lower": part(lashes_l),
        "lashes_upper": part(lashes_u),
    }

    dark = rgb[lashes_u & (rest[..., 3] > 0.9)]
    line = np.median(dark[np.argsort(dark.sum(1))][: max(1, len(dark) // 2)], 0) if len(dark) else np.array([0.2, 0.15, 0.4])
    parts["closed"] = closed_eye(shape, side, cfg, line)
    info = {"lineColor": line}
    return parts, inpaint, skin, info


def closed_eye(shape, side, cfg, color):
    """A relaxed closed lid: a tapered line with two lash flicks at the outer corner."""
    pts = cfg["closedCurve"]
    outer_first = side == "R"  # the character's right eye has its outer corner on screen left
    widths = [6.5, 7.5, 5.5, 3.5, 1.5] if outer_first else [1.5, 3.5, 5.5, 7.5, 6.5]
    a = lib.stroke_mask(shape, pts, widths)
    end, prev = (np.array(pts[0], float), np.array(pts[1], float)) if outer_first else (np.array(pts[-1], float), np.array(pts[-2], float))
    out_dir = (end - prev) / np.linalg.norm(end - prev)
    normal = np.array([-out_dir[1], out_dir[0]])
    if normal[1] < 0:
        normal = -normal
    for along, length, drop in ((0.0, 13, 6.0), (-9.0, 10, 9.0)):
        base = end + out_dir * along
        tip = base + out_dir * length * 0.8 + normal * drop
        mid = (base + tip) / 2 + normal * 1.0
        a = np.maximum(a, lib.stroke_mask(shape, [tuple(base), tuple(mid), tuple(tip)], [3.6, 2.2, 0.6]))
    return lib.layer(np.ones(shape + (3,), np.float32) * np.asarray(color, np.float32), a)
