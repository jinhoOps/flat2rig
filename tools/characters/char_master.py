"""Layer assembly for an approved front master (long hair, both eyes open).

Inputs (all on the master canvas):
  original          the cut-out master
  crops["whole"]    a Ming pass over the whole master: who owns each visible pixel, and the hidden paint of
                    the face, neck, sweater and rear hair
  crops["parts"]    registered single redraws: eyes_closed.png
Eye and mouth geometry is measured from the Ming masks, so choosing another master only needs new images.
"""

from pathlib import Path

import numpy as np
from scipy import ndimage

import lib
from eyes import build_eye
from lib import smoothstep, soften_hidden
from mouth import build_mouth

# Ming layers, front to back, as listed in prompts/ming_*_master.txt
WHOLE = ["front_hair", "eyelash", "irides", "eyewhite", "eyebrow", "mouth", "face", "neck", "topwear", "back_hair"]


def biggest(mask, count):
    labels, n = ndimage.label(mask)
    if not n:
        return []
    sizes = ndimage.sum_labels(mask, labels, np.arange(1, n + 1))
    return [labels == i + 1 for i in np.argsort(sizes)[::-1][:count]]


def outline(mask):
    """A closed polygon around a filled blob: its top and bottom edge at a few columns."""
    ys, xs = np.nonzero(mask)
    cols = np.linspace(xs.min() + 1, xs.max() - 1, 11)
    top = [[float(x), float(ys[np.abs(xs - x) <= 2].min())] for x in cols]
    bottom = [[float(x), float(ys[np.abs(xs - x) <= 2].max())] for x in cols[::-1]]
    return top + bottom


def eye_geometry(white, iris, lash, skin_hint):
    """Lid curves, iris ellipse, eye zone, crease and closed curve of one eye, from its masks."""
    opening = ndimage.binary_fill_holes(ndimage.binary_closing(white | iris, iterations=3))
    ys, xs = np.nonzero(opening)
    x0, x1 = np.percentile(xs, 0.5), np.percentile(xs, 99.5)
    cols = np.linspace(x0 + 1, x1 - 1, 8)
    top, bottom = [], []
    for x in cols:
        near = ys[np.abs(xs - x) <= 3]
        top.append(near.min())
        bottom.append(near.max())
    ends_y = [(top[0] + bottom[0]) / 2, (top[-1] + bottom[-1]) / 2]
    upper = [[float(x), float(y)] for x, y in zip(cols, top)]
    lower = [[float(x), float(y)] for x, y in zip(cols, bottom)]
    upper[0] = lower[0] = [float(x0), float(ends_y[0])]
    upper[-1] = lower[-1] = [float(x1), float(ends_y[1])]

    iy, ix = np.nonzero(iris)
    cx, cy = (ix.min() + ix.max()) / 2, (iy.min() + iy.max()) / 2
    rx = (ix.max() - ix.min()) / 2
    ry = max((iy.max() - iy.min()) / 2, rx * 0.9)

    everything = ndimage.binary_dilation(opening | lash, iterations=10)
    ey, ex = np.nonzero(everything)
    hull_x = [x for x in np.linspace(ex.min(), ex.max(), 9) if (np.abs(ex - x) <= 4).any()]
    hull_top = [ey[np.abs(ex - x) <= 4].min() for x in hull_x]
    hull_bot = [ey[np.abs(ex - x) <= 4].max() for x in hull_x]
    zone = [[float(x), float(y)] for x, y in zip(hull_x, hull_top)] + [[float(x), float(y)] for x, y in zip(hull_x[::-1], hull_bot[::-1])]

    height = max(b - t for t, b in zip(top, bottom))
    crease = [[float(cols[i]), float(top[i] - height * 0.30)] for i in (1, 2, 4, 6)]
    closed = [[float(x), float(t + (b - t) * 0.74)] for x, t, b in zip(cols[[0, 1, 3, 4, 6, 7]], np.array(top)[[0, 1, 3, 4, 6, 7]], np.array(bottom)[[0, 1, 3, 4, 6, 7]])]
    return {"upper": upper, "lower": lower, "iris": {"c": [float(cx), float(cy)], "rx": float(rx), "ry": float(ry), "angle": 0},
            "zone": zone, "crease": crease, "closedCurve": closed}


def build(cfg, original, fg, fused, crops, shape):
    luma = np.array([0.299, 0.587, 0.114], np.float32)
    H, W = shape
    size = (W, H)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    whole = dict(zip(WHOLE, lib.crop_pass(crops["whole"], [0, 0, W, H], size)))
    pdir = Path(crops["parts"])
    closed_img = lib.load(pdir / "eyes_closed.png", size)

    owner = np.full(shape, -1)
    for i in range(len(WHOLE) - 1, -1, -1):
        owner[whole[WHOLE[i]][..., 3] > 0.45] = i
    seen = (fg > 0.02) & (owner >= 0)
    owner = np.where(seen, owner, -1)
    loose = (fg > 0.02) & (owner < 0)
    if (owner >= 0).any():
        owner[loose] = lib.nearest_fill(owner[..., None], owner >= 0)[..., 0][loose]
    idx = WHOLE.index

    hair = owner == idx("front_hair")
    features = np.isin(owner, [idx(n) for n in ("eyelash", "irides", "eyewhite", "eyebrow", "mouth")])

    # Eyes: two biggest iris blobs, screen left is the character's right.
    irises = sorted(biggest(whole["irides"][..., 3] > 0.5, 2), key=lambda m: np.nonzero(m)[1].mean())
    eyes = {}
    for side, iris in zip("RL", irises):
        iy, ix = np.nonzero(iris)
        r = max(np.ptp(ix), np.ptp(iy)) / 2
        box = (np.abs(xx - ix.mean()) < r * 2.6) & (np.abs(yy - iy.mean()) < r * 2.0)
        white = (whole["eyewhite"][..., 3] > 0.5) & box
        lash = (whole["eyelash"][..., 3] > 0.5) & box
        eyes[side] = eye_geometry(white, iris, lash, None)
    cfg["eyes"] = eyes
    eye_mid = np.mean([eyes[s]["iris"]["c"] for s in "RL"], axis=0)
    eye_gap = abs(eyes["L"]["iris"]["c"][0] - eyes["R"]["iris"]["c"][0])

    # Lash tips the pass handed to the front hair would stay behind when the eyes shut.
    near_eyes = np.zeros(shape, bool)
    for side in "RL":
        near_eyes |= ndimage.binary_dilation(lib.poly_mask(shape, eyes[side]["zone"]) > 0.5, iterations=34)
    lum = original[..., :3] @ luma
    navy = near_eyes & (lum < 0.40) & (original[..., 2] > original[..., 0])
    navy |= ndimage.binary_dilation(navy, iterations=4) & near_eyes & (lum < 0.66)
    features |= navy
    hair &= ~navy

    mouth_mask = biggest((whole["mouth"][..., 3] > 0.5) & (yy > eye_mid[1]), 1)[0]
    my, mx = np.nonzero(mouth_mask)
    mc = [float((mx.min() + mx.max()) / 2), float((my.min() + my.max()) / 2)]
    mw = max(float(mx.max() - mx.min()), eye_gap * 0.16)
    zone = [[mc[0] + dx * mw * 0.95, mc[1] + dy * mw * 0.62] for dx, dy in ((-1, -0.3), (-0.5, -1), (0.5, -1), (1, -0.3), (0.7, 0.9), (0, 1.1), (-0.7, 0.9))]
    pix = original[..., :3][mouth_mask]
    line = pix[np.argsort(pix.sum(1))][: max(1, len(pix) // 12)].mean(0)  # the drawing's own dark red line
    cfg["mouth"] = {"center": mc, "zone": zone, "width": mw * 0.98, "height": mw * 0.78, "angle": 0, "line": 1.6, "teeth": True,
                    "lip": (line * 255).tolist(), "cavity": [156, 62, 96], "tongue": [226, 122, 150]}

    face_rows = np.nonzero((whole["face"][..., 3] > 0.5).any(1))[0]
    chin = float(np.percentile(np.nonzero(whole["face"][..., 3] > 0.5)[0], 99.6)) if len(face_rows) else mc[1] + mw * 2
    cfg["chin"] = chin
    cfg["headPivot"] = [float(eye_mid[0]), float(chin - (chin - eye_mid[1]) * 0.25)]
    cfg["neckPivot"] = [float(eye_mid[0]), float(chin + (chin - eye_mid[1]) * 0.20)]

    # Hidden paint comes from the Ming layers; what is seen keeps the master's own pixels.
    def layer_of(name, extra=None):
        out = whole[name].copy()
        out[..., 3] = np.where(out[..., 3] > 0.02, out[..., 3], 0) * (fg > 0.02)
        mine = owner == idx(name)
        if extra is not None:
            mine |= extra
        out[mine] = original[mine]
        return out

    face = layer_of("face", features)

    # The nose is a small drawn mark of its own: it must never be taken for part of an eye, and the head turn
    # moves it across the face.
    gap = eye_gap
    band = (np.abs(xx - eye_mid[0]) < gap * 0.22) & (yy > eye_mid[1] + gap * 0.18) & (yy < mc[1] - gap * 0.1)
    grey = original[..., :3] @ luma
    marks = biggest(band & (ndimage.median_filter(grey, 15) - grey > 0.07) & ~hair, 1)
    nose_area = ndimage.binary_dilation(marks[0], iterations=4) if marks else np.zeros(shape, bool)

    parts = {}
    skin_rgb = face[..., :3].copy()
    for side in "RL":
        # Lid skin and the closed lash both come from the closed-eye redraw, tone-matched around the eye.
        area = ndimage.binary_dilation(lib.poly_mask(shape, eyes[side]["zone"]) > 0.5, iterations=12)
        cx = eyes[side]["iris"]["c"][0]
        half = (eyes[side]["upper"][-1][0] - eyes[side]["upper"][0][0]) / 2
        wide = ndimage.binary_dilation(area, iterations=10) & (np.abs(xx - cx) < half * 1.7) & (np.abs(xx - eye_mid[0]) > gap * 0.2) & ~nose_area
        ring = wide & ~ndimage.binary_dilation(area, iterations=4) & ~hair & (fg > 0.9)
        redraw = np.clip(closed_img[..., :3] + np.median((original[..., :3] - closed_img[..., :3])[ring], axis=0), 0, 1)
        low = ndimage.gaussian_filter(redraw @ luma, 14)
        lash = wide & (low - redraw @ luma > 0.10)
        clean = lib.harmonic(redraw, ndimage.binary_dilation(lash, iterations=3))
        eye, inpaint, skin, info = build_eye(side, dict(eyes[side], zone=outline(area & wide)), original, lib.layer(skin_rgb, face[..., 3]), hair & ~features, clean)
        soft = np.maximum(ndimage.gaussian_filter(ndimage.binary_dilation(inpaint, iterations=6).astype(np.float32), 2), inpaint)
        skin = skin_rgb + (clean - skin_rgb) * soft[..., None]
        skin_rgb[inpaint] = skin[inpaint]
        face[..., 3] = np.maximum(face[..., 3], inpaint.astype(np.float32))
        lid = lib.layer(redraw, smoothstep(0.05, 0.22, low - redraw @ luma))
        lid[..., 3] *= wide & ~hair & (yy > eyes[side]["upper"][3][1] + 10)
        eye["closed"] = lid
        for k, v in eye.items():
            parts[f"eye_{side}_{k}"] = v

    brows = whole["eyebrow"][..., 3] > 0.3
    for side, m in zip("RL", sorted(biggest(brows, 2), key=lambda m: np.nonzero(m)[1].mean())):
        area = ndimage.binary_dilation(m, iterations=6)
        under = lib.harmonic(skin_rgb, area, (face[..., 3] > 0.9) & ~area & ~hair)
        brow = lib.unmix(original[..., :3], under, strong=0.14, floor=0.03)
        brow[..., 3] *= area & ~hair
        parts[f"brow_{side}"] = brow
        skin_rgb[area] = under[area]

    if marks:
        under = lib.harmonic(skin_rgb, nose_area, (face[..., 3] > 0.9) & ~nose_area & ~hair)
        nose = lib.unmix(original[..., :3], under, strong=0.12, floor=0.015)
        nose[..., 3] *= nose_area
        parts["nose"] = nose
        skin_rgb[nose_area] = under[nose_area]

    mouth, under, mzone = build_mouth(cfg["mouth"], original, skin_rgb, hair)
    skin_rgb[mzone] = under[mzone]
    parts.update(mouth)
    face = lib.layer(skin_rgb, face[..., 3])

    neck = layer_of("neck")
    knit = layer_of("topwear")

    # Under the front locks the skin and sweater come from the hairless redraw, so no strand or pale patch
    # of one stays behind when a lock swings away.
    bare = lib.load(pdir / "body.png", size)[..., :3]
    drawn_bare = np.abs(bare - 0.5).max(-1) > 0.08
    covered = ndimage.binary_dilation(hair, iterations=9) & (yy > chin - 30)
    clear = drawn_bare & ~ndimage.binary_dilation(hair, iterations=30)
    for under, name in ((knit, "topwear"), (neck, "neck")):
        tone = (original[..., :3] - bare)[clear & (owner == idx(name))]
        fix = covered & (under[..., 3] > 0.5) & drawn_bare
        under[..., :3][fix] = np.clip(bare[fix] + (np.median(tone, axis=0) if len(tone) else 0), 0, 1)

    # A pixel the pass calls front hair but that looks exactly like the sweater or neck paint is not hair:
    # left in the hair layers it would swing across the body as a ghost patch.
    for under, name in ((knit, "topwear"), (neck, "neck")):
        same = hair & (whole[name][..., 3] > 0.9) & (np.abs(original[..., :3] - whole[name][..., :3]).max(-1) < 0.06)
        same = ndimage.binary_opening(same, iterations=2)
        under[same] = original[same]
        hair &= ~same

    # Front hair: roots as bangs, two long side groups split at the parting.
    front = original.copy()
    front[..., 3] = original[..., 3] * ndimage.gaussian_filter(hair.astype(np.float32), 0.7).clip(0, 1)
    front[hair] = original[hair]
    # Over the body only what differs from the bare redraw is hair.
    over_body = (knit[..., 3] > 0.5) & (yy > chin + 20)
    differs = smoothstep(0.035, 0.10, np.abs(original[..., :3] - bare).max(-1))
    front[..., 3] = np.where(over_body, front[..., 3] * differs, front[..., 3])
    split = eye_mid[0]
    crown = eye_mid[1] - eye_gap * 0.55
    right_of = smoothstep(-6, 6, xx - split)
    bangs = front.copy()
    bangs[..., 3] *= 1 - smoothstep(crown + 70, crown + 150, yy)
    side_r, side_l = front.copy(), front.copy()
    side_r[..., 3] *= smoothstep(crown - 130, crown - 60, yy) * (1 - right_of)
    side_l[..., 3] *= smoothstep(crown - 130, crown - 60, yy) * right_of

    # Rear hair: seen pixels are the master's; what is hidden takes the strands of the rear-hair redraw.
    rear = layer_of("back_hair")
    seen_back = owner == idx("back_hair")
    redraw = lib.load(pdir / "rear_hair.png", size)[..., :3]
    hue = np.asarray(lib.Image.fromarray((redraw * 255).astype(np.uint8)).convert("HSV"), np.float32)[..., 0] * 360 / 255
    strands = redraw * np.array([0.93, 0.93, 0.97], np.float32)
    hairy = ndimage.gaussian_filter(((hue > 190) & (hue < 233)).astype(np.float32), 2)  # not its shoulders or sweater
    mix = (smoothstep(2, 16, ndimage.distance_transform_edt(~seen_back)) * smoothstep(0.4, 0.9, hairy))[..., None]
    rear[..., :3] = np.where(seen_back[..., None], rear[..., :3], rear[..., :3] * (1 - mix) + strands * mix)
    side_tone = np.median(original[..., :3][hair & (yy > chin)], axis=0) * 0.93
    hidden = ~seen_back & (rear[..., 3] > 0.5)
    mean = rear[..., :3][hidden].mean(0)
    rear[..., :3] = np.where(hidden[..., None], np.clip(side_tone + (rear[..., :3] - mean) * 0.55, 0, 1), rear[..., :3])
    u = (xx + 22 * np.sin(yy / 41.0) + 14 * np.sin(xx / 53.0)) / 78.0
    tip = (1 - np.abs((u % 1.0) * 2 - 1)) ** 1.8  # one pointed lock per period
    end = H * 0.795 + tip * (105 + 45 * np.sin(np.floor(u) * 2.3)) + 24 * np.sin(xx / 97.0)
    rear[..., 3] *= np.where(seen_back, 1, 1 - smoothstep(-3, 3, yy - end))
    # Below the shoulders the lengths rest on the body, so a rolling head does not swing them as one sheet.
    split_y = chin + (chin - eye_mid[1]) * 0.75
    low_rear = rear.copy()
    low_rear[..., 3] *= smoothstep(split_y - 220, split_y - 140, yy)
    rear[..., 3] *= 1 - smoothstep(split_y - 60, split_y + 120, yy)

    dome = rear.copy()
    dome[..., 3] *= 1 - smoothstep(crown - 20, crown + 90, yy)
    bare_face = ndimage.binary_dilation((owner == idx("face")) | features, iterations=1)
    dome[..., 3] *= 1 - ndimage.gaussian_filter(bare_face.astype(np.float32), 0.8)  # never over the forehead
    bangs = lib.over(bangs, dome)
    # The back hair moves against the face on a turn, so the face carries its own crown or a hole opens between them.
    cap = rear.copy()
    inside = ndimage.binary_erosion(front[..., 3] > 0.5, iterations=8)
    cap[..., 3] *= (1 - smoothstep(crown + 190, crown + 290, yy)) * ndimage.gaussian_filter(inside.astype(np.float32), 2)
    face = lib.over(face, cap)

    # Ears go behind the cheek when the head turns: cut off what stands out past the line of the face.
    solid = ndimage.binary_fill_holes(face[..., 3] > 0.5)
    rows = np.arange(H)
    top, low = int(eye_mid[1] - eye_gap * 0.45), int(mc[1] + eye_gap * 0.05)
    for side, sign in (("R", -1), ("L", 1)):
        edge = lambda y: (np.nonzero(solid[y] & ((xx[y] - eye_mid[0]) * sign > 0))[0].max() if sign > 0
                          else np.nonzero(solid[y] & ((xx[y] - eye_mid[0]) * sign > 0))[0].min())
        line = np.interp(rows, [top, low], [edge(top), edge(low)])
        outside = solid & ((xx - line[:, None]) * sign > 0) & (yy > top) & (yy < low)
        if outside.sum() < 200:
            continue
        ear = face.copy()
        ear[..., 3] *= ndimage.binary_dilation(outside, iterations=14) & (yy > top - 10) & (yy < low + 10)
        parts[f"ear_{side}"] = ear
        face[..., 3] *= 1 - ndimage.gaussian_filter(outside.astype(np.float32), 0.8)

    parts.update({
        "back_hair_low": low_rear,
        "back_hair": rear,
        "body_inner": neck,
        "jacket_torso": knit,
        "face_base": face,
        "hair_side_R": side_r,
        "hair_side_L": side_l,
        "hair_bangs": bangs,
    })
    top = cfg["eyes"]["R"]["iris"]["c"][1]
    cfg["pivots"] = {
        "hair_side_R": [split - eye_gap * 0.4, crown - eye_gap * 0.2], "hair_side_L": [split + eye_gap * 0.4, crown - eye_gap * 0.2],
        "hair_bangs": [split, crown - eye_gap * 0.5], "back_hair": [split, top - eye_gap],
        "body_inner": cfg["neckPivot"], "face_base": cfg["headPivot"],
    }
    return parts
