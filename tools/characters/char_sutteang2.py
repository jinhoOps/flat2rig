"""Assemble the second 수땡 pack from a delivered set: a front master, aligned layers and larger originals.

The canvas is the master scaled by cfg["scale"]. Layers aligned to the master are upscaled cleanly; the originals
in raw/ are placed through their crop boxes.
"""

from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

import lib

LUMA = np.array([0.299, 0.587, 0.114], np.float32)


def resized(im, size, sharpen):
    """Lanczos resize in premultiplied colour, with a light unsharp mask when enlarging."""
    a = np.asarray(im.convert("RGBA"), np.float32) / 255
    a[..., :3] *= a[..., 3:]
    out = np.stack([np.asarray(Image.fromarray(np.ascontiguousarray(a[..., c]), "F").resize(size, Image.LANCZOS)) for c in range(4)], -1).clip(0, 1)
    out[..., :3] = np.divide(out[..., :3], out[..., 3:], out=np.zeros_like(out[..., :3]), where=out[..., 3:] > 1e-3).clip(0, 1)
    if sharpen:
        out[..., :3] = (out[..., :3] + sharpen * (out[..., :3] - ndimage.gaussian_filter(out[..., :3], (1.6, 1.6, 0)))).clip(0, 1)
    return out.astype(np.float32)


def firm(layer, soft, lo=0.3, hi=0.7):
    """A smooth, firm edge: no jagged steps and no faint veil."""
    out = layer.copy()
    out[..., 3] = lib.smoothstep(lo, hi, ndimage.gaussian_filter(layer[..., 3], soft))
    return out


def pieces(layer, smallest=0, keep=0):
    """Drop loose pieces below `smallest` pixels, or keep only the `keep` largest."""
    label, count = ndimage.label(layer[..., 3] > 0.15)
    if not count:
        return layer
    sizes = ndimage.sum_labels(np.ones_like(layer[..., 3]), label, range(1, count + 1))
    ids = 1 + (np.argsort(sizes)[::-1][:keep] if keep else np.nonzero(sizes >= smallest)[0])
    out = layer.copy()
    out[..., 3] *= ndimage.binary_dilation(np.isin(label, ids), iterations=2)
    return out


def trim(layer):
    """Generator layers carry nearly invisible stray pixels far from the drawing."""
    out = layer.copy()
    out[..., 3] *= out[..., 3] > 8 / 255
    return out


def build(cfg, original, fg, fused, crops, shape):
    src = Path(crops["source"])
    s = cfg["scale"]
    height, width = shape
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)

    def part(name, sharpen=0.6):
        return resized(Image.open(src / "parts" / f"{name}.png"), (width, height), sharpen)

    def raw(name, box, sharpen=0.0):
        x, y, side = cfg["boxes"][box]
        out = lib.empty(shape)
        small = resized(Image.open(src / "raw" / f"{name}.png"), (side * s, side * s), sharpen)
        out[y * s : y * s + side * s, x * s : x * s + side * s] = small[: height - y * s, : width - x * s]
        return out

    def area(points):
        return lib.poly_mask(shape, [[px * s, py * s] for px, py in points], smooth=False) > 0.5

    parts = {}

    # Eyes, from the large originals, split at the middle.
    mid = cfg["eyeMid"] * s
    sides = {"R": xx < mid, "L": xx >= mid}

    def one(layer, side):
        out = layer.copy()
        out[..., 3] *= sides[side]
        return out

    # "raws" names later redraws (and extra parts such as the starry sparkle) in place of the first delivery's.
    names = {"sclera": "p4_sclera_clamped_reg", "iris": "p4_iris_reg", "highlight_main": "p4_highlights_reg",
             "lashes_lower": "p4_lashes_lower_reg", "lashes_upper": "p4_lashes_upper_reg", "crease": "p4_crease_reg",
             "closed": "extra_eyes_closed_reg"}
    redrawn = cfg.get("raws", {})
    eyes = {k: raw(n, "eye") for k, n in {**names, **redrawn}.items()}
    eyes = {k: trim(v) if k in redrawn else v for k, v in eyes.items()}
    cfg["eyes"] = {}
    for side in "RL":
        for kind, layer in eyes.items():
            piece = one(layer, side)
            if kind in ("lashes_upper", "closed") and kind not in redrawn:
                # One lash mass per eye: the crease has its own layer, and loose grey wisps go.
                piece = pieces(firm(piece, 1.0, 0.25, 0.75), keep=1)
            parts[f"eye_{side}_{kind}"] = piece
        ys, xs = np.nonzero(parts[f"eye_{side}_iris"][..., 3] > 0.5)
        cfg["eyes"][side] = {"iris": {"c": [float((xs.min() + xs.max()) / 2), float((ys.min() + ys.max()) / 2)]}}
    eye_y = (cfg["eyes"]["R"]["iris"]["c"][1] + cfg["eyes"]["L"]["iris"]["c"][1]) / 2
    gap = cfg["eyes"]["L"]["iris"]["c"][0] - cfg["eyes"]["R"]["iris"]["c"][0]
    split = mid

    face = firm(raw("p2_face_base_reg", "head"), 0.8)
    parts["face_base"] = face
    face_a = face[..., 3] > 0.5
    chin = float(np.percentile(np.nonzero(face_a)[0], 99.7))

    for name, source in (("mouth_cavity", "extra_mouth_cavity_reg"), ("mouth_lip_open", "extra_mouth_lip_open_reg"),
                         ("mouth_pout", "extra_mouth_pout_reg"), ("mouth_closed", "extra_mouth_closed_v2_reg")):
        parts[name] = trim(raw(source, "head"))
    # Teeth and tongue share one picture, split by a line; the teeth sit a little lower than drawn.
    teeth = trim(raw("extra_mouth_teeth_tongue", "head", 0.3))
    split_row = cfg["teethSplit"] * s
    parts["mouth_teeth"] = np.roll(np.where((yy < split_row)[..., None], teeth, 0), cfg["teethDrop"] * s, axis=0)
    parts["mouth_tongue"] = np.where((yy >= split_row)[..., None], teeth, 0).astype(np.float32)
    nose = trim(raw("p2_nose_mouth", "head", 0.3))
    nose[..., 3] *= yy < cfg["noseSplit"] * s
    parts["nose"] = nose
    brows = trim(raw("p2_brows", "head", 0.3))
    for side in "RL":
        parts[f"brow_{side}"] = one(brows, side)
    if cfg.get("ears"):  # one picture of both, drawn behind the face
        ears = trim(raw(cfg["ears"], "head"))
        for side in "RL":
            parts[f"ear_{side}"] = one(ears, side)
    ys, xs = np.nonzero(parts["mouth_cavity"][..., 3] > 0.5)
    cfg["mouth"] = {"center": [float((xs.min() + xs.max()) / 2), float((ys.min() + ys.max()) / 2)]}

    # One whole front hair with its single parting; the side hair ends under it, short of the parting.
    parts["hair_bangs"] = pieces(firm(raw("p3_hair_bangs_wide_reg", "wide"), 0.8), smallest=400)
    for side, name, sign in (("R", "p3_hair_side_R_wide_v2_reg", -1), ("L", "p3_hair_side_L_wide_reg", 1)):
        hair = firm(raw(name, "wide"), 0.8, 0.35, 0.75)
        hair[..., 3] *= ~((sign * (xx - split) < gap * cfg["sideClear"]) & (yy < eye_y - gap))
        parts[f"hair_side_{side}"] = pieces(hair, smallest=400)

    parts["back_hair"] = firm(part("01_back_hair", 0.5), 0.8)

    body = firm(part("02_body_inner"), 1.0)
    parts["body_inner"] = lib.over(part("neck_shadow", 0.0), body) if cfg.get("neckShadow") else body
    for side in "RL":
        arm = firm(part(f"arm_{side}"), 2.0)
        arm[..., 3] *= yy > cfg["armTop"] * s  # the shoulders are bare above the folded collar
        parts[f"arm_{side}"] = pieces(arm, keep=1)
    # The folded collar lies over the tops of the sleeves, as on the master.
    rgb = body[..., :3]
    skin = (rgb[..., 0] > rgb[..., 2] + 0.02) & (rgb @ LUMA > 0.7)
    collar = body.copy()
    collar[..., 3] *= area(cfg["collar"]) & ~ndimage.binary_opening(skin, iterations=2)
    parts["collar_front"] = pieces(collar, keep=1)

    root = [split, eye_y - gap * 1.1]
    cfg["chin"] = chin
    cfg["headPivot"] = [split, chin - (chin - eye_y) * 0.25]
    cfg["neckPivot"] = [split, chin + (chin - eye_y) * 0.25]
    cfg["pivots"] = {"hair_bangs": root, "hair_side_R": [split - gap * 0.3, root[1]], "hair_side_L": [split + gap * 0.3, root[1]],
                     "back_hair": [split, eye_y], "face_base": cfg["headPivot"], "body_inner": [split, height * 0.55],
                     "arm_R": [v * s for v in cfg["shoulders"]["R"]], "arm_L": [v * s for v in cfg["shoulders"]["L"]]}
    return parts
