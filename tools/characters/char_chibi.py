"""Layer assembly for an approved chibi master with a hood and glasses.

Inputs (all on the master canvas):
  original          the cut-out master
  crops["whole"]    a Ming pass over the whole master (13 layers, front to back). For this kind of drawing its
                    layers are complete paintings, so they are used directly for everything that is hidden
  crops["parts"]    registered redraws: no_glasses.png and eyes_closed.png
"""

from pathlib import Path

import numpy as np
from scipy import ndimage

import lib
import recut
from char_master import biggest, eye_geometry
from lib import smoothstep
from mouth import build_mouth

LUMA = np.array([0.299, 0.587, 0.114], np.float32)
# Ming layers, front to back, as listed in prompts/ming_rritteang_master.txt
WHOLE = ["eyewear", "clips", "front_hair", "arms", "eyelash", "irides", "eyewhite", "mouth", "head", "topwear",
         "headwear", "back_hair"]


def build(cfg, original, fg, fused, crops, shape):
    H, W = shape
    size = (W, H)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    whole = dict(zip(WHOLE, lib.crop_pass(crops["whole"], [0, 0, W, H], size)))
    pdir = Path(crops["parts"])
    degl = lib.load(pdir / "no_glasses.png", size)[..., :3]
    closed_img = lib.load(pdir / "eyes_closed.png", size)[..., :3]
    idx = WHOLE.index
    rgb = original[..., :3]
    lum = rgb @ LUMA

    original = original.copy()
    rgb = original[..., :3]
    wedge = np.zeros(shape, bool)
    for x0, y0, x1, y1 in cfg.get("notches", []):
        wedge |= (xx >= x0) & (xx <= x1) & (yy >= y0) & (yy <= y1) & (lum < 0.2) & (fg > 0.9)
    wedge = ndimage.binary_dilation(wedge, iterations=3) & (lum < 0.28)
    rgb[wedge] = lib.nearest_fill(rgb, (lum > 0.26) & (lum < 0.4) & (fg > 0.9))[wedge]
    lum = rgb @ LUMA

    owner = np.full(shape, -1)
    for i in range(len(WHOLE) - 1, -1, -1):
        owner[whole[WHOLE[i]][..., 3] > 0.45] = i
    owner = np.where(fg > 0.02, owner, -1)
    loose = (fg > 0.02) & (owner < 0)
    owner[loose] = lib.nearest_fill(owner[..., None], owner >= 0)[..., 0][loose]

    # Eyes first: their centres fix every other measure.
    white_all = whole["eyewhite"][..., 3] > 0.5
    disc = (whole["irides"][..., 3] > 0.5) & ndimage.binary_dilation(white_all, iterations=4)
    irises = sorted(biggest(ndimage.binary_opening(disc, iterations=12), 2), key=lambda m: np.nonzero(m)[1].mean())
    centres = [(np.nonzero(m)[1].mean(), np.nonzero(m)[0].mean()) for m in irises]
    split, eye_y = float(np.mean([c[0] for c in centres])), float(np.mean([c[1] for c in centres]))
    gap = float(centres[1][0] - centres[0][0])

    # The hood is light, the hair under it is dark. The pass paints a whole lining disc behind the face, so the
    # visible hood is only the light mass above the eyes that reaches its own top.
    light = (whole["headwear"][..., 3] > 0.45) & (lum > 0.62) & (fg > 0.02) & (yy < eye_y - gap * 0.2) \
        & (owner != idx("clips")) & (owner != idx("eyewear"))
    hood = biggest(ndimage.binary_opening(light, iterations=3), 1)[0]
    hood = ndimage.binary_dilation(hood, iterations=14) & (whole["headwear"][..., 3] > 0.45) & (fg > 0.02) \
        & ((lum > 0.5) | (ndimage.binary_dilation(~(fg > 0.5), iterations=14)))
    owner[hood] = idx("headwear")
    lining = (owner == idx("headwear")) & ~hood & (yy < eye_y - gap * 0.2) & (lum < 0.62)
    owner[lining & (whole["front_hair"][..., 3] > 0.3)] = idx("front_hair")

    def paint(name, above=()):
        """The pass's painting where something drawn over it hides it, the master's pixels where it is seen."""
        out = whole[name].copy()
        seen = owner == idx(name)
        hidden = np.isin(owner, [idx(n) for n in above])
        out[..., 3] = np.where(hidden & (out[..., 3] > 0.02), out[..., 3], 0) * (fg > 0.02)
        out[seen] = original[seen]
        return out

    features = np.isin(owner, [idx(n) for n in ("eyelash", "irides", "eyewhite", "mouth")])
    hair = owner == idx("front_hair")

    # Under the glasses the face is the redraw without them.
    frames = ndimage.binary_dilation(whole["eyewear"][..., 3] > 0.15, iterations=5)
    plain = original.copy()
    plain[..., :3][frames] = degl[frames]
    # Face: the pass paints a complete bald head; the ears are what a rounded contour leaves out.
    head = paint("head", [n for n in WHOLE if n not in ("head", "topwear", "headwear", "back_hair")])
    head_full = whole["head"][..., 3] > 0.5
    # The cheek line runs straight past the ears, from above them to the jaw, with a slight bulge.
    y_top, y_low = int(eye_y - gap * 0.25), int(eye_y + gap * 0.42)
    rows = np.arange(H, dtype=np.float32)
    t = np.clip((rows - y_top) / (y_low - y_top), 0, 1)
    contour = head_full.copy()
    for sign in (-1, 1):
        def edge(y):
            xs = np.nonzero(head_full[y] & ((xx[y] - split) * sign > 0))[0]
            return np.abs(xs - split).max()

        half = edge(y_top) + (edge(y_low) - edge(y_top)) * t + gap * 0.035 * np.sin(np.pi * t)
        beyond = ((xx - split) * sign > half[:, None]) & (yy >= y_top) & (yy <= y_low)
        contour &= ~beyond
    contour = ndimage.binary_opening(contour, iterations=8)
    face = head.copy()
    tone = np.median((rgb - whole["head"][..., :3])[(owner == idx("head")) & (lum > 0.85)], axis=0)
    painted = np.clip(whole["head"][..., :3] + tone, 0, 1)
    face[..., :3] = painted
    face[..., 3] = ndimage.gaussian_filter(contour.astype(np.float32), 1.0)
    ears = {}
    outside = ndimage.binary_opening(head_full & ~contour, iterations=3)
    for side, sign in (("R", -1), ("L", 1)):
        labels, n = ndimage.label(outside & ((xx - split) * sign > 0) & (yy > eye_y - gap * 0.3) & (yy < y_low + 10))
        if not n:
            continue
        sizes = ndimage.sum_labels(labels > 0, labels, np.arange(1, n + 1))
        if sizes.max() < 400:
            continue
        ear = labels == sizes.argmax() + 1
        root = ndimage.binary_dilation(ear, iterations=22) & contour
        part = whole["head"].copy()
        part[..., :3] = np.clip(part[..., :3] + tone, 0, 1)
        seen = ear & (owner == idx("head"))
        part[seen] = original[seen]
        part[..., 3] = ndimage.gaussian_filter((ear | root).astype(np.float32), 0.8)
        ears[f"ear_{side}"] = part

    eyes = {}
    for side, iris in zip("RL", irises):
        cx, cy = np.nonzero(iris)[1].mean(), np.nonzero(iris)[0].mean()
        r = max(np.ptp(np.nonzero(iris)[1]), np.ptp(np.nonzero(iris)[0])) / 2
        box = (np.abs(xx - cx) < r * 1.9) & (np.abs(yy - cy) < r * 1.9)
        white = white_all & box
        lash = ((whole["irides"][..., 3] > 0.5) | (whole["eyelash"][..., 3] > 0.5)) & box & (plain[..., :3] @ LUMA < 0.3) \
            & (yy > cy - r * 1.45) & ~hair
        eyes[side] = eye_geometry(white | iris, iris, lash, None)
    cfg["eyes"] = eyes

    # Eyes come from the pass's clean eye layers: a plain white, a whole iris disc and one upper lash piece that
    # holds every dark lash pixel, so nothing stays behind when the lid moves.
    skin_rgb = face[..., :3].copy()
    parts = {}
    ink = lib.over(whole["eyelash"], whole["irides"])
    seen_ink = np.isin(owner, [idx("eyelash"), idx("irides"), idx("eyewhite")])
    ink_rgb = ink[..., :3].copy()
    ink_rgb[seen_ink] = plain[..., :3][seen_ink]
    # Inside the iris the master's own colours hold wherever no lock or frame lies over it.
    open_eye = ~np.isin(owner, [idx("front_hair"), idx("eyewear"), idx("clips")])
    for iris in irises:
        inside = ndimage.binary_fill_holes(iris) & open_eye
        ink_rgb[inside] = rgb[inside]
    # The lash arc is solid in the master even where the pass's eye layer frays along its top.
    lid_band = np.zeros(shape, bool)
    for side in "RL":
        cx, cy = eyes[side]["iris"]["c"]
        lid_band |= (np.abs(xx - cx) < gap * 0.42) & (yy < cy - gap * 0.2) & (yy > cy - gap * 0.6)
    arc = (plain[..., :3] @ LUMA < 0.6) & ndimage.binary_dilation(ink[..., 3] > 0.3, iterations=6) & lid_band & ~hair
    ink_rgb[arc] = plain[..., :3][arc]
    ink[..., 3] = np.maximum(ink[..., 3], arc.astype(np.float32))
    ink_lum = ink_rgb @ LUMA
    for side, iris in zip("RL", irises):
        cx, cy = eyes[side]["iris"]["c"]
        r = max(np.ptp(np.nonzero(iris)[1]), np.ptp(np.nonzero(iris)[0])) / 2 + 3
        dist = np.hypot(xx - cx, yy - cy)
        box = (np.abs(xx - cx) < r * 1.9) & (np.abs(yy - cy) < r * 1.9)
        disc = smoothstep(r - 1.5, r + 1.5, dist)
        disc = 1 - disc
        opening = ndimage.binary_fill_holes(ndimage.binary_closing((white_all & box) | (dist < r), iterations=6))
        white_rgb = lib.nearest_fill(whole["eyewhite"][..., :3], ndimage.binary_erosion(white_all & (dist > r + 6), iterations=3))
        sclera = lib.layer(white_rgb, ndimage.gaussian_filter(opening.astype(np.float32), 0.8))
        iris_layer = lib.layer(ink_rgb, disc * (ink[..., 3] > 0.02))
        shine = lib.layer(ink_rgb, ((dist < r - 8) & (ink_lum > 0.9) & (yy < cy - r * 0.1)).astype(np.float32))
        dark = box & (ink[..., 3] > 0.3) & ((ink_lum < 0.45) | arc) & (dist > r - 2)
        upper = dark & (yy < cy + r * 0.25)
        lower = dark & (yy > cy + r * 0.75)
        lash_u = lib.layer(ink_rgb, ndimage.gaussian_filter(upper.astype(np.float32), 0.6).clip(0, 1) * (ink[..., 3] > 0.02))
        lash_l = lib.layer(ink_rgb, ndimage.gaussian_filter(lower.astype(np.float32), 0.6).clip(0, 1) * (ink[..., 3] > 0.02))

        # The closed lash: the dark drawing of the redraw, without the locks that hang over it.
        ring = box & (dist > r * 1.25) & (owner == idx("head"))
        shift = np.median((plain[..., :3] - closed_img)[ring], axis=0) if ring.sum() > 50 else 0
        redraw = np.clip(closed_img + shift, 0, 1)
        low = ndimage.gaussian_filter(redraw @ LUMA, 18)
        lid = lib.layer(redraw, smoothstep(0.08, 0.25, low - redraw @ LUMA))
        lid[..., 3] *= (np.abs(xx - cx) < r * 1.55) & (yy > cy - r * 0.3) & (yy < cy + r * 1.1) \
            & ~ndimage.binary_dilation(hair, iterations=2)
        labels, n = ndimage.label(lid[..., 3] > 0.2)
        if n:  # only the lash itself, not flecks of hair or cheek shading
            sizes = ndimage.sum_labels(lid[..., 3] > 0.2, labels, np.arange(1, n + 1))
            lid[..., 3] *= ndimage.binary_dilation(np.isin(labels, np.nonzero(sizes > sizes.max() * 0.08)[0] + 1), iterations=2)
        for k, v in (("sclera", sclera), ("iris", iris_layer), ("highlight_main", shine), ("lashes_lower", lash_l),
                     ("lashes_upper", lash_u), ("closed", lid)):
            parts[f"eye_{side}_{k}"] = v

    # Mouth: the drawn small "o" stays as the rest mouth; the open one is a little larger and soft.
    near = (np.abs(xx - split) < gap * 0.25) & (yy > eye_y + gap * 0.12) & (yy < eye_y + gap * 0.55)
    drawn = near & (whole["mouth"][..., 3] > 0.3) & (np.abs(rgb - skin_rgb).max(-1) > 0.12)
    mouth_mask = biggest(ndimage.binary_closing(drawn, iterations=3), 1)[0]
    mouth_mask = ndimage.binary_fill_holes(mouth_mask)
    my, mx = np.nonzero(mouth_mask)
    mc = [float((mx.min() + mx.max()) / 2), float((my.min() + my.max()) / 2)]
    mw, mh = float(mx.max() - mx.min()), float(my.max() - my.min())
    zone = [[mc[0] + dx * mw * 1.0, mc[1] + dy * mh * 0.9] for dx, dy in ((-1, 0), (-0.7, -0.8), (0.7, -0.8), (1, 0), (0.7, 0.9), (0, 1.1), (-0.7, 0.9))]
    pix = rgb[mouth_mask]
    line = pix[np.argsort(pix.sum(1))][: max(1, len(pix) // 10)].mean(0)
    cfg["mouth"] = {"center": mc, "zone": zone, "width": mw * 1.55, "height": mh * 1.35, "angle": 0, "line": 1.9, "teeth": False,
                    "lip": (line * 255).tolist(), "cavity": [178, 84, 112], "tongue": [240, 140, 158]}
    mouth, under, mzone = build_mouth(cfg["mouth"], original, skin_rgb, hair)
    skin_rgb[mzone] = under[mzone]
    parts.update(mouth)
    reddish = (plain[..., 0] - plain[..., 2]) - (painted[..., 0] - painted[..., 2])
    for iris in irises:
        cy, cx = [v.mean() for v in np.nonzero(iris)]
        r = max(np.ptp(np.nonzero(iris)[1]), np.ptp(np.nonzero(iris)[0])) / 2
        lid_line = (reddish > 0.06) & (yy < cy - r * 1.3) & (yy > cy - r * 2.1) & (np.abs(xx - cx) < r * 1.3) & ~hair
        skin_rgb[lid_line] = plain[..., :3][lid_line]
    face = lib.layer(skin_rgb, face[..., 3])

    chin = float(np.percentile(np.nonzero(contour)[0], 99.8))
    cfg["chin"] = chin
    cfg["headPivot"] = [split, chin - (chin - eye_y) * 0.25]
    cfg["neckPivot"] = [split, chin + (chin - eye_y) * 0.25]

    # Body: the sweater painting is complete; neck and collar are lifted out as their own layers.
    top_full = whole["topwear"]
    t_rgb, t_a = top_full[..., :3], top_full[..., 3]
    body = paint("topwear", ["front_hair", "arms", "head", "eyewear", "clips"])
    neck_mask = (t_a > 0.5) & (t_rgb[..., 0] > t_rgb[..., 2] + 0.02) & (t_rgb @ LUMA > 0.6) \
        & (np.abs(xx - split) < gap * 0.3) & (yy < chin + gap * 0.3)
    neck_mask = ndimage.binary_opening(neck_mask, iterations=3)
    ny, nx = np.nonzero(neck_mask)
    neck = lib.layer(t_rgb.copy(), ndimage.gaussian_filter(neck_mask.astype(np.float32), 0.8))
    seen = neck_mask & (owner == idx("topwear"))
    neck[seen] = original[seen]
    stem = (xx >= nx.min() + 4) & (xx <= nx.max() - 4) & (yy > chin - gap * 0.25) & (yy < ny.min() + 12)
    neck[..., :3][stem] = np.median(t_rgb[neck_mask], axis=0)
    neck[..., 3] = np.maximum(neck[..., 3], stem.astype(np.float32))

    collar_area = lib.poly_mask(shape, cfg["collar"]) > 0.5
    collar_mask = collar_area & (t_a > 0.5) & ~neck_mask & ((owner == idx("topwear")) | (t_rgb @ LUMA > 0.2))
    collar = body.copy()
    collar[..., 3] = np.where(collar_mask, np.maximum(collar[..., 3], t_a), 0)
    hidden = collar_mask & (owner != idx("topwear"))
    collar[..., :3][hidden] = t_rgb[hidden]
    # Hard dark notches where the collar meets the shoulders: take the pass's clean paint there.
    for x0, y0, x1, y1 in cfg.get("notches", []):
        bad = collar_mask & (xx >= x0) & (xx <= x1) & (yy >= y0) & (yy <= y1) & (lum < 0.45)
        bad = ndimage.binary_dilation(bad, iterations=3) & collar_mask
        collar[..., :3][bad] = t_rgb[bad]
    def no_smears(layer, name):
        """Black bits of the hair behind that the master's pixels carry at the shoulders."""
        clean = whole[name]
        smear = (layer[..., 3] > 0.3) & (layer[..., :3] @ LUMA < 0.3) & (np.abs(layer[..., :3] - clean[..., :3]).max(-1) > 0.15)
        smear = ndimage.binary_dilation(smear, iterations=2) & (layer[..., 3] > 0.05)
        layer[..., :3][smear] = clean[..., :3][smear]
        layer[..., 3][smear] = np.minimum(layer[..., 3][smear], clean[..., 3][smear])

    no_smears(body, "topwear")
    no_smears(collar, "topwear")
    seen_sleeve = owner == idx("arms")
    body[seen_sleeve] = original[seen_sleeve]
    body[..., 3] = np.maximum(body[..., 3], seen_sleeve * original[..., 3])
    body[..., 3] *= ~(collar_area & (owner != idx("topwear")) & (t_a < 0.3))

    # Front hair: one piece down to the eye line, the lower locks under it.
    front = paint("front_hair", ["headwear", "eyewear", "clips"])
    # On the forehead the pass leaves checker noise between the strands. There the master itself is matted against
    # the face's skin instead, so the bangs hold exactly what differs from the skin.
    eye_parts = np.zeros(shape, bool)
    for k, v in parts.items():
        if k.startswith("eye_") and not k.endswith("closed"):
            eye_parts |= v[..., 3] > 0.2
    face_in = ndimage.binary_erosion(contour, iterations=6) & (np.abs(xx - split) < gap * 1.0) & (owner != idx("clips"))
    near_eyes = ndimage.binary_dilation(eye_parts, iterations=4)
    forehead = face_in & (yy < eye_y + gap * 0.05) & (yy > eye_y - gap * 1.1) & ~near_eyes
    matte = np.clip((np.abs(plain[..., :3] - skin_rgb).max(-1) - 0.035) / 0.09, 0, 1)
    weight = ndimage.gaussian_filter(ndimage.binary_erosion(forehead, iterations=3).astype(np.float32), 2.0) * forehead
    front[..., :3] = np.where(forehead[..., None], plain[..., :3], front[..., :3])
    front[..., 3] = front[..., 3] * (1 - weight) + matte * weight
    # Over the eyes the pass's strands stay, but in the master's own colours, and only where the master shows hair:
    # neither the whites nor the dark lash line may travel with the bangs.
    over_eye = face_in & (yy < eye_y + gap * 0.45) & (yy > eye_y - gap * 0.75) & near_eyes
    tone_l = plain[..., :3] @ LUMA
    hairness = (1 - smoothstep(0.7, 0.82, tone_l)) * smoothstep(0.2, 0.28, tone_l)
    front[..., :3][over_eye] = plain[..., :3][over_eye]
    front[..., 3] = np.where(over_eye, front[..., 3] * hairness, front[..., 3])
    # Lower down, beside and between the eyes, only skin-coloured pixels and loose specks leave.
    skin_like = np.abs(front[..., :3] - skin_rgb).max(-1) < 0.05
    fringe = (yy > eye_y - gap * 0.75) & (yy < eye_y + gap * 0.45) & (np.abs(xx - split) < gap * 1.15)
    front[..., 3] *= 1 - ndimage.gaussian_filter((skin_like & fringe).astype(np.float32), 0.8)
    labels, n = ndimage.label(front[..., 3] > 0.2)
    sizes = ndimage.sum_labels(labels > 0, labels, np.arange(1, n + 1))
    front[..., 3] *= ~(fringe & np.isin(labels, np.nonzero(sizes < 250)[0] + 1))
    bangs, side_r, side_l = recut.front_pieces(front, split, xx, yy, eye_y, gap, cfg.get("singleFront"))
    # Over the face the gaps between strands are real: the pinhole filling would smear hair colour into them.
    open_skin = ndimage.binary_erosion(contour, iterations=6) & (np.abs(xx - split) < gap * 1.15) \
        & (yy > eye_y - gap * 1.1) & (yy < eye_y + gap * 0.45)
    bangs[open_skin] = front[open_skin]
    clips = paint("clips")
    bangs = lib.over(clips, bangs)
    # The lock that hooks under the chin ends beside the cheek instead.
    from_mid = np.abs(xx - split)
    hook = (from_mid < gap * 0.95) & (yy > eye_y + gap * 0.3 + np.maximum(from_mid - gap * 0.7, 0) * 1.6)
    for piece in (bangs, side_r, side_l):
        if piece is not None:
            piece[..., 3] *= 1 - ndimage.gaussian_filter(hook.astype(np.float32), 0.8)

    rear = paint("back_hair", [n for n in WHOLE if n != "back_hair"])
    split_y = chin + gap * 0.45
    low_rear = rear.copy()
    low_rear[..., 3] *= 1 - recut.jagged(xx, yy, split_y - 150, 90)
    rear[..., 3] *= recut.jagged(xx, yy, split_y + 40, 90)

    glasses = original.copy()
    glasses[..., 3] = original[..., 3] * ndimage.gaussian_filter(
        ndimage.binary_dilation(owner == idx("eyewear"), iterations=1).astype(np.float32), 0.6).clip(0, 1)

    # Hood: behind everything only the lining inside its outer outline; in front only the fluffy rim and bow.
    cover = whole["headwear"][..., 3]
    silhouette = ndimage.binary_fill_holes(cover > 0.5) & (fg > 0.02)
    paint_rgb = whole["headwear"][..., :3]
    lining_tone = np.median(paint_rgb[(np.abs(xx - split) < gap * 0.2) & (np.abs(yy - eye_y) < gap * 0.3) & (cover > 0.9)], axis=0)
    opening = biggest(silhouette & (np.abs(paint_rgb - lining_tone).max(-1) < 0.07), 1)[0]
    opening = ndimage.binary_dilation(ndimage.binary_fill_holes(opening), iterations=3)
    edge_dist = ndimage.distance_transform_edt(silhouette)
    back_rgb = np.where((edge_dist < 10)[..., None], paint_rgb, lining_tone)
    hood_back = lib.layer(back_rgb.astype(np.float32), ndimage.gaussian_filter(silhouette.astype(np.float32), 0.7))
    rim = (owner == idx("headwear")) & ~opening & (yy < eye_y + gap * 0.1) & ((lum > 0.6) | (edge_dist < 16))
    rim = ndimage.binary_opening(rim, iterations=2)
    labels, n = ndimage.label(rim)
    sizes = ndimage.sum_labels(rim, labels, np.arange(1, n + 1))
    rim = np.isin(labels, np.nonzero(sizes > sizes.max() * 0.05)[0] + 1)
    # High on the head everything light is hood or bow, even where its lavender matches the lining.
    rim |= (cover > 0.5) & (fg > 0.02) & (yy < eye_y - gap * 0.62) & (lum > 0.6) & (owner != idx("clips")) \
        & (np.abs(xx - split) > gap * 0.55)
    # The cat face and the bow's knot are dark drawings inside the fluff.
    rim = ndimage.binary_fill_holes(ndimage.binary_closing(np.pad(rim, 40), iterations=25))[40:-40, 40:-40] \
        & silhouette & ~opening
    rim |= ndimage.binary_dilation(rim, iterations=3) & (owner == idx("headwear")) & ~opening & (yy < eye_y)
    # The dark line round the fluff's inner edge belongs to the hood.
    rim |= ndimage.binary_dilation(rim, iterations=7) & (lum < 0.5) & (yy < eye_y - gap * 0.3) \
        & (np.abs(original[..., :3] - whole["headwear"][..., :3]).max(-1) < 0.2)
    hood_front = original.copy()
    hood_front[..., 3] = original[..., 3] * ndimage.gaussian_filter(rim.astype(np.float32), 0.7).clip(0, 1)

    # Above the hood's lower rim no hair is wider than the hood, or it shows beside it on a turn.
    within = ndimage.gaussian_filter(ndimage.binary_erosion(silhouette, iterations=40).astype(np.float32), 1.0)
    above = recut.jagged(xx, yy, eye_y - gap * 0.45, gap * 0.3)
    for piece in (bangs, side_r, side_l, rear, low_rear):
        if piece is not None:
            piece[..., 3] *= 1 - above * (1 - within)

    parts.update(ears)
    parts.update({
        "headdress_back": hood_back, "back_hair_low": low_rear, "back_hair": rear, "body_inner": neck,
        "jacket_torso": body, "collar_front": collar, "face_base": face, "hair_bangs": bangs, "glasses": glasses, "headdress_main": hood_front,
    })
    if side_r is not None:
        parts.update({"hair_side_R": side_r, "hair_side_L": side_l})
    root = [split, eye_y - gap * 1.1]
    cfg["pivots"] = {
        "hair_side_R": [split - gap * 0.6, eye_y - gap * 0.2],
        "hair_side_L": [split + gap * 0.6, eye_y - gap * 0.2], "hair_bangs": root, "back_hair": [split, eye_y - gap * 0.6],
        "body_inner": cfg["neckPivot"], "face_base": cfg["headPivot"], "glasses": [split, eye_y],
        "headdress_main": cfg["headPivot"], "headdress_back": cfg["headPivot"],
       
    }
    return parts
