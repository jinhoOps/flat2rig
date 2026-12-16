"""Layer assembly from hand-delivered separated parts of one bust drawing, all on one canvas with alpha:

  crops["parts"]/  hair-hood-back.png    plain hood and the whole hair, painted behind the head
                   hair-hood-front.png   hood with face and bow, the front hair and clips
                   face-body.png         bald face with ears, hands and sleeves
                   eyes-glasses-mouth.png  eyes behind clear lenses, glasses, brows, blush, mouth

The drawing is their composite. What is not separated in the delivery is cut here from config coordinates.
"""

from pathlib import Path

import numpy as np
from scipy import ndimage

import lib
import recut
from char_master import biggest, eye_geometry
from lib import smoothstep

LUMA = np.array([0.299, 0.587, 0.114], np.float32)
FILES = ("hair-hood-back", "hair-hood-front", "face-body", "eyes-glasses-mouth")


def cut(layer, mask, soft=0.6):
    out = layer.copy()
    out[..., 3] = layer[..., 3] * ndimage.gaussian_filter(mask.astype(np.float32), soft).clip(0, 1)
    return out


def hood_mask(layer, limit_y):
    """The light mass at the top with its outline and the drawings inside it (face, bow)."""
    a = layer[..., 3]
    light = (a > 0.5) & (layer[..., :3] @ LUMA > 0.72)
    light = ndimage.binary_opening(light, iterations=2)
    labels, n = ndimage.label(light)
    sizes = ndimage.sum_labels(light, labels, np.arange(1, n + 1))
    tops = np.array([s[0].start for s in ndimage.find_objects(labels)])
    hood = np.isin(labels, np.nonzero((sizes > 6000) & (tops < limit_y))[0] + 1)
    closed = ndimage.binary_closing(np.pad(hood, 60), iterations=16)
    hood = ndimage.binary_fill_holes(closed)[60:-60, 60:-60] & (a > 0.02)
    dark_line = (layer[..., :3] @ LUMA < 0.5) & (a > 0.02)
    return hood | (ndimage.binary_dilation(hood, iterations=10) & dark_line)


def drop_crumbs(layer, smallest=2500):
    """Loose slivers that would drift on their own when the piece moves."""
    labels, n = ndimage.label(layer[..., 3] > 0.05)
    if n:
        sizes = ndimage.sum_labels(labels > 0, labels, np.arange(1, n + 1))
        layer[..., 3] *= ~np.isin(labels, np.nonzero(sizes < smallest)[0] + 1)


def conic(points):
    """Least-squares ellipse through hand-picked points, as a function giving the signed distance in pixels."""
    p = np.array(points, float)
    mean = p.mean(0)
    x, y = (p - mean).T
    a, b, c, d, e = np.linalg.lstsq(np.stack([x * x, x * y, y * y, x, y], 1), np.ones(len(p)), rcond=None)[0]

    def dist(xx, yy):
        u, v = xx - mean[0], yy - mean[1]
        f = a * u * u + b * u * v + c * v * v + d * u + e * v - 1
        g = np.hypot(2 * a * u + b * v + d, b * u + 2 * c * v + e)
        return f / np.maximum(g, 1e-9)

    return dist


def rim_line(points, lum):
    """Distance from the bright line the frame actually shows, followed round the lens: the hand-fitted ellipse is
    a few pixels off it, too much to tell the frame from a lash lying against it."""
    rough, centre = conic(points), np.array(points, float).mean(0)
    angles, offsets = [], []
    for angle in np.radians(np.arange(-180, 180, 2)):
        ray = np.array([np.cos(angle), np.sin(angle)])
        steps = np.arange(20, 400, 0.5)
        spots = centre + steps[:, None] * ray
        t0 = steps[np.argmin(np.abs(rough(spots[:, 0], spots[:, 1])))]
        for t in np.arange(t0 + 10, t0 - 10, -0.5):  # from outside in: bright, with a dark line or lash just beyond
            (x, y), (ox, oy) = (centre + t * ray).astype(int), (centre + (t + 4) * ray).astype(int)
            if lum[y, x] > 0.85 and lum[oy, ox] < 0.45:
                angles.append(angle)
                offsets.append(t - t0)
                break
    offsets = ndimage.median_filter(np.array(offsets), size=9, mode="wrap")

    def dist(xx, yy):
        return rough(xx, yy) - np.interp(np.arctan2(yy - centre[1], xx - centre[0]), angles, offsets, period=2 * np.pi)

    return dist


def build(cfg, original, fg, fused, crops, shape):
    H, W = shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    pdir = Path(crops["parts"])
    back, front, body, eyes = (lib.load(pdir / f"{n}.png", (W, H)) for n in FILES)
    for l in (back, front, body, eyes):
        l[..., 3][(xx > 1850) & (yy > 1850) & (l[..., :3] @ LUMA > 0.9)] = 0  # generator watermark
    parts = {}

    # Face, ears, and what lies in front of the chin.
    mask_of = lambda pts, smooth=True: lib.poly_mask(shape, pts, smooth=smooth) > 0.5
    pts_ = np.array(cfg["chinLine"], float)
    xs_ = np.arange(pts_[0, 0], pts_[-1, 0] + 1, 3.0)
    # The jaw's own outline (just under the picked line) stays with the face.
    chin_line = [[float(x), float(y) + 7] for x, y in zip(xs_, np.interp(xs_, pts_[:, 0], pts_[:, 1]))]
    below = mask_of([*chin_line, [chin_line[-1][0] + 500, chin_line[-1][1] - 70], [2047, 2047], [0, 2047],
                     [chin_line[0][0] - 500, chin_line[0][1] - 20]], False)
    hands = np.zeros(shape, bool)
    for pts in cfg["hands"]:
        hands |= mask_of(pts)
    hands = ndimage.binary_dilation(hands, iterations=9)
    torso = (below | hands) & (body[..., 3] > 0.02)
    ears = {side: mask_of(cfg["ears"][side]) & (body[..., 3] > 0.02) for side in "RL"}
    head = (body[..., 3] > 0.02) & ~torso & ~ears["R"] & ~ears["L"]
    head = biggest(head, 1)[0]
    # The jaw goes on behind the hands and a little under the sweater, so nothing opens when the head moves.
    under_hands = mask_of([[chin_line[0][0], chin_line[0][1] - 90], *chin_line, [chin_line[-1][0], chin_line[-1][1] - 90]], False)
    face_area = ndimage.binary_opening(head | under_hands, iterations=2)
    skin = lib.nearest_fill(body[..., :3], head & (body[..., :3] @ LUMA > 0.8) & (body[..., 3] > 0.9))
    face_rgb = np.where(head[..., None], body[..., :3], skin)
    face = lib.layer(face_rgb, np.where(head, body[..., 3], face_area.astype(np.float32)))
    jaw = lib.stroke_mask(shape, chin_line, [8.0] * 6, offset=(0, -4)) * (hands > 0)
    face = lib.over(lib.layer(np.ones(shape + (3,), np.float32) * np.array(cfg["jawLine"], np.float32) / 255, jaw), face)
    for side in "RL":
        root = ndimage.binary_dilation(ears[side], iterations=16) & face_area
        ear = cut(body, ears[side])
        ear[..., :3][root & ~ears[side]] = skin[root & ~ears[side]]
        ear[..., 3] = np.maximum(ear[..., 3], (root & ~ears[side]).astype(np.float32))
        parts[f"ear_{side}"] = ear

    sweater = cut(body, torso, 0.5)
    stem = mask_of(cfg["neck"])
    neck_tone = np.median(body[..., :3][mask_of(cfg["neckSample"]) & (body[..., 3] > 0.9)], axis=0)
    parts["body_inner"] = lib.layer(np.ones(shape + (3,), np.float32) * neck_tone, ndimage.gaussian_filter(stem.astype(np.float32), 0.8))

    # Eyes, glasses, brows, blush and mouth.
    ea, erg = eyes[..., 3], eyes[..., :3]
    lum = erg @ LUMA
    sat = erg.max(-1) - erg.min(-1)
    labels, n = ndimage.label(ea > 0.55)
    comp = lambda x, y: labels == labels[int(y), int(x)]
    marks = {}
    for key, pt in cfg["marks"].items():
        near = (labels > 0) & (np.hypot(xx - pt[0], yy - pt[1]) < 14)
        ids = np.unique(labels[near])
        marks[key] = np.isin(labels, ids) & (ea > 0.02) if len(ids) else np.zeros(shape, bool)
        marks[key] = ndimage.binary_dilation(marks[key], iterations=3) & (ea > 0.02)
    mouth = marks["mouth"]
    drawn = marks["brow_R"] | marks["brow_L"] | marks["crease_R"] | marks["crease_L"] | mouth

    frame = np.zeros(shape, bool)
    lens = {}
    hardware = np.zeros(shape, bool)
    for pts in cfg["hardware"]:
        hardware |= mask_of(pts)
    by_hardware = ndimage.binary_dilation(hardware, iterations=14) if "rimTop" in cfg else hardware
    wide = np.zeros(shape, bool)  # the band all round, hardware and all
    for side in "RL":
        d = conic(cfg["lens"][side])(xx, yy)
        lens[side] = d < 0
        band = (d > -9) & (d < 8)
        wide |= band
        if "rimTop" in cfg:  # on top the band is only the frame's own lines: a wider one carries lash and white with it
            cx, cy, rx, ry = cfg["iris"][side]
            top = (yy < cy - ry * 0.35) & (np.abs(xx - cx) < rx * 1.9) & ~by_hardware
            line = rim_line(cfg["lens"][side], lum)(xx, yy)
            band = np.where(top, (line > cfg["rimTop"][0]) & (line < cfg["rimTop"][1]), band)
        frame |= band
    # The lash crosses the top of the frames: its mauve must not travel with the glasses, or it stays when the lid moves.
    mauve = (erg[..., 0] > erg[..., 2] + 0.01) & (lum < 0.62) & (yy < cfg["iris"]["R"][1] - 60)
    keep = lambda m, lashy: (m | hardware) & (ea > 0.3) & ~ndimage.binary_opening(lashy, iterations=2)
    # The lash is cut against the wide band even where the glasses take less of it: what the narrow rim lets go is the
    # frame's own shading, and as part of the lash it trails a thin tail to the bridge that the blink bends with it.
    by_lash = keep(wide, mauve)
    if "rimTop" in cfg:
        mauve &= yy > min(cfg["iris"][s][1] - cfg["iris"][s][3] * 0.35 for s in "RL")
    frame = keep(frame, mauve)

    split = float(np.mean([cfg["iris"]["R"][0], cfg["iris"]["L"][0]]))
    eyes_cfg = {}
    used = drawn | frame
    for side in "RL":
        cx, cy, rx, ry = cfg["iris"][side]
        r2 = np.hypot((xx - cx) / rx, (yy - cy) / ry)
        half = (xx < split) if side == "R" else (xx >= split)
        box = half & (np.abs(xx - cx) < rx * 1.9) & (np.abs(yy - cy) < ry * 1.9)
        white = box & (ea > 0.9) & (lum > 0.66) & (sat < 0.2) & ~drawn & (r2 > 1.0)
        white = ndimage.binary_opening(white & ~frame, iterations=3)
        labels_w, nw = ndimage.label(white)
        sizes = ndimage.sum_labels(white, labels_w, np.arange(1, nw + 1))
        white = np.isin(labels_w, np.nonzero(sizes > 800)[0] + 1)
        disc = r2 <= 1.0
        opening = ndimage.binary_fill_holes(ndimage.binary_closing(np.pad(white | disc, 40), iterations=14))[40:-40, 40:-40]
        white_rgb = lib.nearest_fill(erg, white)
        sclera = lib.layer(white_rgb, ndimage.gaussian_filter(opening.astype(np.float32), 0.8))
        iris_rgb = np.where((frame | (ea < 0.9))[..., None], lib.nearest_fill(erg, disc & ~frame & (ea > 0.9)), erg)
        iris = lib.layer(iris_rgb, np.clip((1.0 - r2) * min(rx, ry) + 0.5, 0, 1).astype(np.float32))
        shine = lib.layer(iris_rgb, ((r2 < 0.92) & (lum > 0.9) & (yy < cy - ry * 0.05) & ~frame).astype(np.float32))
        # The lash: every dark or mauve pixel above the iris that is neither iris, white nor frame; where the frame
        # crosses it, the lash goes on underneath in its own colour.
        def cut_lash(rim):
            m = box & (ea > 0.3) & (lum < 0.6) & (r2 > 1.0) & (yy < cy + ry * 0.1) & ~drawn & ~rim & ~opening
            m |= box & (ea > 0.3) & (lum < 0.5) & (r2 > 1.04) & (yy < cy - ry * 0.45) & ~drawn & ~rim
            m = biggest(ndimage.binary_opening(m, iterations=1), 1)[0]
            return m, rim & ndimage.binary_dilation(m, iterations=18) & (yy < cy - ry * 0.55)
        lash, under = cut_lash(frame)
        # The lash ends where it ends against the wide band: what a narrowed rim lets go beyond that is the frame's own
        # shading, a thin tail to the bridge that the blink would bend with the lash into a bucket.
        lash_wide, under_wide = cut_lash(by_lash)
        ends = (lash_wide | under_wide).any(0)
        lash, under = lash & ends, under & ends
        # The lash also goes on under the rim's own light line, which the glasses then draw over it: at rest nothing
        # changes, and the shut lid keeps its full thickness.
        over_light = under_wide & ends & ~frame & ~lash & (lum > 0.7)
        frame, under = frame | over_light, under | over_light
        lash_rgb = np.where(lash[..., None], erg, lib.nearest_fill(erg, lash & (lum < 0.45)))
        lash_u = lib.layer(lash_rgb, ndimage.gaussian_filter((lash | under).astype(np.float32), 0.6).clip(0, 1) * np.where(under, 1, ea))
        closed_y = cy + ry * 0.35
        curve = [[cx - rx * 1.35, closed_y - ry * 0.12], [cx - rx * 0.6, closed_y + ry * 0.2], [cx, closed_y + ry * 0.28],
                 [cx + rx * 0.6, closed_y + ry * 0.2], [cx + rx * 1.35, closed_y - ry * 0.12]]
        tone = np.median(erg[lash & (lum < 0.3)], axis=0)
        closed = lib.layer(np.ones(shape + (3,), np.float32) * tone, lib.stroke_mask(shape, curve, [8, 22, 26, 22, 8]))
        for k, v in (("sclera", sclera), ("iris", iris), ("highlight_main", shine), ("lashes_upper", lash_u), ("closed", closed)):
            parts[f"eye_{side}_{k}"] = v
        eyes_cfg[side] = eye_geometry(opening, disc, lash, None)
        used |= opening | lash
        parts[f"brow_{side}"] = cut(eyes, marks[f"brow_{side}"])
    cfg["eyes"] = eyes_cfg
    parts["glasses"] = cut(eyes, frame, 0.5)

    # The face delivery has its own blush; only the lid creases come over from the eye sheet.
    face = lib.over(cut(eyes, marks["crease_R"] | marks["crease_L"]), face)
    parts["face_base"] = face

    # Mouth: the delivered open mouth is the open state; the rest mouth is a closed smile drawn in its line colour.
    my, mx = np.nonzero(mouth & (ea > 0.6))
    x0, x1, y0, y1 = mx.min(), mx.max(), my.min(), my.max()
    mc = [float(x0 + x1) / 2, float(y0 + y1) / 2]
    mw, mh = float(x1 - x0), float(y1 - y0)
    inner = ndimage.binary_erosion(mouth & (ea > 0.6), iterations=5)
    line_px = mouth & (ea > 0.9) & (lum < 0.45)
    line = np.median(erg[line_px], axis=0)
    tongue = inner & (yy > mc[1] - mh * 0.05)
    parts["mouth_cavity"] = cut(eyes, inner)
    parts["mouth_tongue"] = cut(eyes, tongue)
    parts["mouth_lip_open"] = cut(eyes, mouth & ~inner)
    a = cfg["mouthTilt"]
    c, s = np.cos(np.radians(a)), np.sin(np.radians(a))
    arc = [[mc[0] + x * c - y * s, mc[1] + x * s + y * c] for x, y in
           ((-mw * 0.3, -mh * 0.22), (-mw * 0.14, -mh * 0.06), (0, 0), (mw * 0.14, -mh * 0.06), (mw * 0.3, -mh * 0.22))]
    parts["mouth_closed"] = lib.layer(np.ones(shape + (3,), np.float32) * line, lib.stroke_mask(shape, arc, [3, 8, 9, 8, 3]))
    cfg["mouth"] = {"center": mc}

    # Hood and hair.
    hood_f = hood_mask(front, cfg["hoodTop"])
    scraps = (front[..., 3] > 0.02) & (front[..., :3] @ LUMA > 0.72) & (yy > cfg["scrapsBelow"])
    scraps = ndimage.binary_dilation(ndimage.binary_opening(scraps, iterations=3), iterations=7) \
        & ((front[..., :3] @ LUMA > 0.66) | (front[..., :3] @ LUMA < 0.3))
    # The hood's outer line, and the slivers of hood that show between the locks, belong to the hood too.
    outside = ndimage.distance_transform_edt(front[..., 3] > 0.3)
    near_hood = ndimage.binary_dilation(hood_f, iterations=28) & (front[..., 3] > 0.02)
    hood_f |= near_hood & (outside < 16) & (front[..., :3] @ LUMA < 0.55) & (yy < cfg["hoodTop"] + 250)
    x0_, y0_, x1_, y1_ = cfg["clips"]
    clips = (xx >= x0_) & (xx <= x1_) & (yy >= y0_) & (yy <= y1_)
    slivers = (front[..., 3] > 0.02) & (front[..., :3] @ LUMA > 0.74) & ~clips & (yy < cfg["scrapsBelow"])
    hood_f |= ndimage.binary_dilation(ndimage.binary_opening(slivers, iterations=2), iterations=2) \
        & (front[..., :3] @ LUMA > 0.66)
    parts["headdress_main"] = cut(front, hood_f)
    hair = cut(front, ~hood_f & ~scraps, 0.5)
    eye_y = float(np.mean([cfg["iris"]["R"][1], cfg["iris"]["L"][1]]))
    gap = float(cfg["iris"]["L"][0] - cfg["iris"]["R"][0])
    bangs, side_r, side_l = recut.front_pieces(hair, split, xx, yy, eye_y, gap, cfg.get("singleFront"))
    # The strands are drawn with real gaps; keep them as delivered.
    keep = hair[..., 3] < 0.02
    for piece in (bangs, side_r, side_l):
        if piece is not None:
            piece[..., 3][keep] = 0
    # Under the hood the hair goes on well past what is seen, so a turn never opens a gap below the rim.
    cover = ndimage.binary_closing(np.pad(hood_f | (hair[..., 3] > 0.5), 60), iterations=20)
    cover = ndimage.binary_fill_holes(cover)[60:-60, 60:-60]
    inside = ndimage.binary_erosion(cover, iterations=cfg.get("underInset", 45))
    seen_hair = bangs[..., 3] > 0.9
    under = inside & hood_f & (yy < eye_y - gap * 0.35) \
        & (ndimage.distance_transform_edt(~seen_hair) < cfg.get("underReach", 90)) & (bangs[..., 3] < 0.9)
    shade = np.median(hair[..., :3][(hair[..., 3] > 0.9) & (yy < eye_y - gap * 0.5)], axis=0)
    bangs[..., :3][under] = shade
    bangs[..., 3][under] = 1
    for piece in (bangs, side_r, side_l):
        if piece is not None:
            drop_crumbs(piece)
    parts["hair_bangs"] = bangs
    if side_r is not None:
        parts["hair_side_R"], parts["hair_side_L"] = side_r, side_l

    hood_b = hood_mask(back, cfg["hoodTop"])
    parts["headdress_back"] = cut(back, hood_b)
    rear = cut(back, ~hood_b, 0.5)
    # What the owner's sheets hold of the hair itself, for builders that take it whole (char_full, hairSheets).
    cfg["_src"] = {"front": front, "hair": hair, "rear": rear.copy(), "hood_f": hood_f, "hood_b": hood_b}
    tone = np.median(rear[..., :3][(rear[..., 3] > 0.9) & (yy > cfg["chin"]) & (np.abs(xx - split) < gap * 0.5)], axis=0)
    rear = recut.plain_crown(rear, hair, tone, eye_y, shape)
    # Above the eyes the rear hair fills the hood and never stands beside it.
    narrow = ndimage.binary_erosion(cover, iterations=110)
    dome = narrow & (yy < eye_y - gap * 0.45)
    empty = dome & (rear[..., 3] < 0.9)
    rear[..., :3][empty] = tone
    rear[..., 3][empty] = 1
    above = recut.jagged(xx, yy, eye_y - gap * 0.35, gap * 0.25)
    rear[..., 3] *= 1 - above * (1 - ndimage.gaussian_filter(narrow.astype(np.float32), 1.0))
    drop_crumbs(rear)
    split_y = cfg["chin"] + gap * 0.2
    low = rear.copy()
    low[..., 3] *= 1 - recut.jagged(xx, yy, split_y - 120, 80)
    rear[..., 3] *= recut.jagged(xx, yy, split_y + 40, 80)
    drop_crumbs(low)
    parts["back_hair"], parts["back_hair_low"] = rear, low

    # The sweater (hands, cuffs, sleeves) is drawn over the jaw; the hood's soft scraps at the neck go with it.
    parts["collar_front"] = lib.over(cut(front, scraps), sweater)

    chin = cfg["chin"]
    cfg["headPivot"] = [split, chin - (chin - eye_y) * 0.25]
    cfg["neckPivot"] = [split, chin + (chin - eye_y) * 0.25]
    root = [split, eye_y - gap * 1.1]
    cfg["pivots"] = {"hair_bangs": root, "hair_side_R": [split - gap * 0.6, eye_y], "hair_side_L": [split + gap * 0.6, eye_y],
                     "back_hair": [split, eye_y - gap * 0.6], "body_inner": cfg["neckPivot"], "face_base": cfg["headPivot"],
                     "glasses": [split, eye_y], "headdress_main": cfg["headPivot"], "headdress_back": cfg["headPivot"]}
    return parts
