"""Assemble 리땡 v7 from the owner's part set: aligned transparent layers on one 1752x2336 canvas.

Every visible pixel is the owner's. The computer cuts (the generator's sparkle in the corner, the hood painted into the
rear hair, the neck below the collar), splits (left/right, brows/lashes), and fills or moves only what is needed by
motion: the eye white behind the iris, and the shut eye of a smile (the art's own upper lash moved down onto the eye,
as src/engine-pack/smileEye.ts does).

    python char_parts.py <part folder> <out.png> [config]     the layers composited, the "drawing" build.py checks against
"""

import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.spatial import ConvexHull

import lib
import recut

LUMA = np.array([0.299, 0.587, 0.114], np.float32)
MARK = (slice(2184, 2248), slice(1600, 1664))  # the sparkle every layer carries
# The owner's sheets every build reads (ref/ritteang, see its NAMES.md), in the order they are stacked at rest.
# The smiling eyes, lower body, glasses and open-mouth line are named by the configs.
SHEETS = ["hood_back_ears", "hair_rear_strands", "body_neck_base", "body_hoodie", "face_head_base", "face_ears_l_r", "eye_white",
          "eye_iris", "eye_sparkle", "eye_lids", "mouth_default", "hair_bangs_side_r", "hair_bangs_side_l_r",
          "hair_bangs_center", "hood_front", "acc_ribbon_bow", "acc_hair_clip", "body_arms_toward", "body_hoodie_arms"]
EXTRA_SHEETS = ["hair_rear", "mouth_interior", "mouth_tongue"]  # read by build, not part of the rest picture
# Sheets the owner has since moved aside: older sets still read them from there.
MOVED = {name: "no-use/side-hair-old" for name in ("hair_bangs_side_l_r", "hair_bangs_side_r")}
HEIGHT = 2336  # rows the layers are read at: a taller figure (cfg "height") adds empty rows below the parts canvas


def read(src, name):
    """One layer without the watermark and without the nearly invisible strays the generator leaves."""
    path = next(Path(src).glob(f"{name}.*"), None) or next(Path(src, MOVED.get(name, "")).glob(f"{name}.*"))
    a = np.asarray(Image.open(path).convert("RGBA"), np.float32) / 255
    a = a.copy()
    label, _ = ndimage.label(a[..., 3] > 8 / 255)
    inside = np.unique(label[MARK])
    for i in inside[inside > 0]:
        ys, xs = np.nonzero(label == i)
        # only a speck that lies wholly in the corner box is the mark; anything reaching out of it is art
        if ys.min() >= MARK[0].start and ys.max() < MARK[0].stop and xs.min() >= MARK[1].start and xs.max() < MARK[1].stop:
            a[..., 3][label == i] = 0
    a[..., 3] *= a[..., 3] > 8 / 255
    return np.pad(a, ((0, HEIGHT - a.shape[0]), (0, 0), (0, 0))).astype(np.float32)


def loose(src, name):
    """A piece delivered off the parts canvas, without the faint sparkle in its bottom right corner."""
    a = np.asarray(Image.open(next(Path(src).glob(f"{name}.*"))).convert("RGBA"), np.float32) / 255
    a = a.copy()
    a[..., 3] *= a[..., 3] > 8 / 255
    label, _ = ndimage.label(a[..., 3] > 0)
    for i, sl in enumerate(ndimage.find_objects(label), 1):
        corner = sl[0].start > a.shape[0] - 320 and sl[1].start > a.shape[1] - 320
        if corner and a[..., 3][sl][label[sl] == i].max() < 0.5:
            a[..., 3][label == i] = 0
    return a.astype(np.float32)


def cutout(src, name, lean=20, opening=3):
    """A drawing on an opaque grey noise background (no alpha): the figure is what leans violet (the lavender cloth
    and its dark-purple outline lean blue, grey noise does not). The largest such piece is kept, so the sparkle mark
    and speckle go; the edge ring takes the nearest clean colour from inside, so no grey or orange halo is left."""
    rgb = np.asarray(Image.open(next(Path(src).glob(f"{name}.*"))).convert("RGB"), np.float32)
    raw = ndimage.binary_opening(rgb[..., 2] - rgb[..., 1] > lean, iterations=1)
    label, n = ndimage.label(raw)
    keep = ndimage.binary_fill_holes(label == 1 + int(np.argmax(ndimage.sum(raw, label, range(1, n + 1)))))
    disk = np.hypot(*np.mgrid[-opening:opening + 1, -opening:opening + 1]) <= opening + 0.2
    keep = ndimage.binary_opening(keep, structure=disk)  # specks and thin grey bridges
    label, n = ndimage.label(keep)
    keep = label == 1 + int(np.argmax(ndimage.sum(keep, label, range(1, n + 1))))
    core = ndimage.binary_erosion(keep, iterations=3)
    _, near = ndimage.distance_transform_edt(~core, return_indices=True)
    clean = np.where(core[..., None], rgb, rgb[near[0], near[1]])
    alpha = ndimage.gaussian_filter(ndimage.binary_erosion(keep, iterations=1).astype(np.float32), 0.9)
    a = np.dstack([clean / 255, alpha]).astype(np.float32)
    a[..., 3] *= a[..., 3] > 8 / 255
    return np.pad(a, ((0, HEIGHT - a.shape[0]), (0, 0), (0, 0))).astype(np.float32)


def place(layer, scale, offset, shape, angle=0.0):
    """canvas = scale * source + offset, on premultiplied colour: no warp. `angle` turns the source about its middle
    first (degrees, counter-clockwise on screen), to lean a level piece with the face."""
    im = Image.fromarray((layer * 255 + 0.5).astype(np.uint8), "RGBA").convert("RGBa")
    if angle:
        im = im.rotate(angle, resample=Image.BICUBIC)
    data = (1 / scale, 0, -offset[0] / scale, 0, 1 / scale, -offset[1] / scale)
    out = im.transform((shape[1], shape[0]), Image.AFFINE, data, Image.BICUBIC).convert("RGBA")
    return np.asarray(out, np.float32) / 255


def arm_art(src, name):
    """An arm drawing cut from the owner's sheet: its own transparent canvas, without the sparkle in the corner."""
    a = np.asarray(Image.open(next(Path(src).glob(f"{name}.*"))).convert("RGBA"), np.float32) / 255
    a = a.copy()
    a[..., 3] *= a[..., 3] > 8 / 255
    label, _ = ndimage.label(a[..., 3] > 0)
    for i, sl in enumerate(ndimage.find_objects(label), 1):
        if sl[0].start >= a.shape[0] - 400 and sl[1].start >= a.shape[1] - 400:  # wholly in the corner: the mark
            a[..., 3][label == i] = 0
    return a


def place_about(layer, scale, angle, anchor_src, anchor_dst, shape):
    """canvas = anchor_dst + scale * R(angle) (source - anchor_src); angle in degrees, counter-clockwise on screen."""
    im = Image.fromarray((layer * 255 + 0.5).astype(np.uint8), "RGBA").convert("RGBa")
    t = np.deg2rad(angle)
    m = np.array([[np.cos(t), -np.sin(t)], [np.sin(t), np.cos(t)]]) / scale
    off = np.array(anchor_src) - m @ np.array(anchor_dst)
    out = im.transform((shape[1], shape[0]), Image.AFFINE, (m[0, 0], m[0, 1], off[0], m[1, 0], m[1, 1], off[1]), Image.BICUBIC)
    return np.asarray(out.convert("RGBA"), np.float32) / 255


def feather_cut(layer, reach):
    """Soften the edge where the drawing was cut off (no outline there) so it can lie on the body without a seam."""
    solid = layer[..., 3] > 0.5
    edge = solid & ~ndimage.binary_erosion(solid, iterations=2)
    line = ndimage.binary_dilation(edge & (layer[..., :3] @ LUMA < 0.5), iterations=10)  # the drawn outline, not a cut
    cut = edge & ~line
    if not cut.any():
        return layer
    out = layer.copy()
    out[..., 3] *= lib.smoothstep(0, reach, ndimage.distance_transform_edt(~cut))
    return out


def arm_piece(src, spec, shape, pad=(0, 0, 0, 0)):
    """One arm as the config places it: which drawing, which half or flip, then scale, lean and where its anchor lands.
    With "pad" the layer spans the padded canvas, so a hand that reaches past the parts canvas is not cut off."""
    art = arm_art(src, spec["file"])
    if "half" in spec:
        keep = np.zeros(art.shape[1], np.float32)
        mid = art.shape[1] // 2
        keep[:mid] = spec["half"] == "left"
        keep[mid:] = spec["half"] == "right"
        art = only(art, keep[None, :])
    if spec.get("flip"):
        art = art[:, ::-1].copy()
    if "anchor" in spec:  # the lowest rows of the sleeve are its shoulder end
        ys, xs = np.nonzero(art[..., 3] > 0.5)
        low = ys > ys.max() - 150
        anchor_src = [float(xs[low].mean()), float(ys[low].mean())]
        anchor_dst, angle = spec["anchor"], spec.get("angle", 0.0)
    else:
        anchor_src, anchor_dst, angle = [0, 0], spec["offset"], 0.0
    if pad[0] or pad[2]:
        shape = (shape[0] + pad[1] + pad[3], shape[1] + pad[0] + pad[2])
        anchor_dst = [anchor_dst[0] + pad[0], anchor_dst[1] + pad[1]]
    placed = place_about(art, spec["scale"], angle, anchor_src, anchor_dst, shape)
    if "feather" in spec:
        placed = feather_cut(placed, spec["feather"])
    return placed.astype(np.float32)


def smile_eyes(src, parts, centres, mid, shape, cfg):
    """The owner's shut smiling eyes, each set on its own eye: centred across on the open upper lash, the arch centred on
    the iris. One scale for both; returns where each went."""
    art = loose(src, cfg["smile"]["file"])
    half = art.shape[1] // 2
    k, placed = cfg["smile"]["scale"], {}
    for s, columns in (("R", slice(0, half)), ("L", slice(half, None))):
        piece = art.copy()
        keep = np.zeros(art.shape[1], np.float32)
        keep[columns] = 1
        piece[..., 3] *= keep[None, :]
        label, n = ndimage.label(piece[..., 3] > 0.5)
        big = max(range(1, n + 1), key=lambda i: (label == i).sum())
        ys, xs = np.nonzero(label == big)
        _, lx = np.nonzero(parts[f"eye_{s}_lashes_upper"][..., 3] > 0.5)
        at = ((lx.min() + lx.max()) / 2, centres[s][1])
        offset = (at[0] - k * (xs.min() + xs.max()) / 2, at[1] - k * (ys.min() + ys.max()) / 2)
        parts[f"eye_{s}_closed"] = place(piece, k, offset, shape)
        placed[s] = [round(float(v), 1) for v in offset]
    return placed


def tuck(arm, torso, overlap, pad):
    """An arm that has to draw above the hair but should look to come out from behind the hoodie: its shoulder end is cut
    away where the hoodie is, except for "overlap" px along the hoodie's edge so that a tilt opens no gap."""
    deep = ndimage.binary_erosion(torso > 0.5, iterations=overlap)
    keep = 1 - ndimage.gaussian_filter(deep.astype(np.float32), 1.5)
    h, w = torso.shape
    full = np.ones(arm.shape[:2], np.float32)
    full[pad[1] : pad[1] + h, pad[0] : pad[0] + w] = keep
    return only(arm, full)


def under_torso(body, torso, mid, spec):
    """The bare body kept to what the hoodie covers: a torso narrower than the body it was drawn over would let bare
    shoulders and arms stick out. The neck above the collar stays."""
    solid = torso > 0.5
    cols = np.arange(solid.shape[1])[None, :]
    any_row = solid.any(1)
    left = np.where(any_row, solid.argmax(1), solid.shape[1])
    right = np.where(any_row, solid.shape[1] - 1 - solid[:, ::-1].argmax(1), -1)
    inside = (cols >= left[:, None]) & (cols <= right[:, None])  # spans the collar's V notch too
    inside = ndimage.binary_erosion(inside, iterations=spec["inset"])
    neck = (np.abs(cols - mid) <= spec["neckHalf"]) & (np.arange(solid.shape[0])[:, None] < spec["neckTo"])
    return only(body, ndimage.gaussian_filter((inside | neck).astype(np.float32), 1))


def neck_in_opening(src, torso, spec, shape):
    """The owner's bare neck drawing, scaled and moved (only), and kept to the inside of the hoodie's neck opening. It
    draws above the hoodie, so the collar's line stays whole and the chest never shows. The opening is read off the torso
    sheet, column by column between "columns": below the top rim line, down to the next drawn line (the collar).
    torso is the config entry of the torso the opening belongs to."""
    art = loose(src, torso["file"])
    solid = art[..., 3] > 0.5
    dark = solid & (art[..., :3] @ LUMA < spec["lum"])
    opening = np.zeros(solid.shape, np.float32)
    for x in range(*spec["columns"]):
        y = int(np.argmax(solid[:, x]))
        while dark[y, x] or art[y, x, 3] <= 0.99:  # the rim line at the top
            y += 1
        end = y + int(np.argmax(dark[y:, x]))
        opening[y : end + 1, x] = 1  # one row under the line, so no lining shows between the neck and the line
    inside = lib.layer(np.zeros(art.shape[:2] + (3,), np.float32), opening)
    inside = place(inside, torso["scale"], torso["offset"], shape)[..., 3]
    neck = place(loose(src, "body_neck_base"), spec["scale"], spec["offset"], shape)
    return only(neck, inside)


def only(layer, mask):
    out = layer.copy()
    out[..., 3] *= mask
    return out.astype(np.float32)


def without_hood(rear, cfg):
    """The rear hair picture has the hood painted on it; the hood is its own layer (and moves differently)."""
    pale = (rear[..., 3] > 0.5) & (rear[..., :3] @ LUMA > cfg["hoodLum"])
    pale = ndimage.binary_opening(pale, iterations=3)
    label, n = ndimage.label(pale)
    sizes = ndimage.sum_labels(pale, label, np.arange(1, n + 1))
    hood = np.isin(label, 1 + np.nonzero(sizes > 3000)[0])
    hood = ndimage.binary_fill_holes(ndimage.binary_closing(hood, iterations=12))
    hood = ndimage.binary_dilation(hood, iterations=cfg["hoodRim"])
    return only(rear, ~hood)


def inside_hood(back, front, cfg):
    """The back of the hood, drawn in from the hood's outer edge: it has the front hood's own rim, which shows as a second
    outline as soon as a turn moves the two apart."""
    sil = ndimage.binary_closing(np.pad((back[..., 3] > 0.5) | (front[..., 3] > 0.5), 100), iterations=40)
    sil = ndimage.binary_fill_holes(sil)[100:-100, 100:-100]
    inner = ndimage.binary_erosion(sil, iterations=cfg["hoodBackInset"])
    return only(back, ndimage.gaussian_filter(inner.astype(np.float32), 4))


def open_mouth(src, parts, cfg):
    """The owner's open-mouth outline (the lip line, the upper teeth peeking over it) on top, and under it an opening
    that ends at the outline, with the interior and tongue drawings fitted to the opening's box. No separate teeth."""
    spec = cfg["openMouth"]
    line = read(src, spec["file"])
    a, lum = line[..., 3], line[..., :3] @ LUMA
    # The faint see-through fill inside the outline only marks the opening: the cavity takes its place.
    fill = (a < 120 / 255) & (lum > 100 / 255) & (lum < 195 / 255)
    parts["mouth_lip_open"] = only(line, ~fill)
    dark = (a > 0.5) & (lum < 110 / 255)
    cover = np.zeros(a.shape, np.float32)
    for x in np.nonzero(dark.any(0))[0]:  # from the middle of the upper line down to the outline's own lower edge
        top = bottom = int(np.argmax(dark[:, x]))
        while dark[bottom + 1, x]:
            bottom += 1
        mid = (top + bottom + 1) // 2
        end = int(np.nonzero(a[:, x] > 8 / 255)[0].max())
        cover[mid : end + 1, x] = 1
        rim = slice(max(mid, end - 3), end + 1)  # soft only at the outline's outer edge, as soft as that is
        cover[rim, x] = np.clip(a[rim, x] / (60 / 255), 0, 1)
    ys, xs = np.nonzero(cover)
    to = (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)

    inside = read(src, "mouth_interior")
    core = ndimage.binary_erosion(inside[..., 3] > 0.9, iterations=spec["rim"])  # without the drawing's own rim line
    iys, ixs = np.nonzero(core)
    box = (int(ixs.min()), int(iys.min()), int(ixs.max()) + 1, int(iys.max()) + 1)

    def fitted(layer):
        im = Image.fromarray((layer * 255 + 0.5).astype(np.uint8), "RGBA").convert("RGBa")
        im = im.resize((int(to[2] - to[0]), int(to[3] - to[1])), Image.LANCZOS, box=box).convert("RGBA")
        out = np.zeros_like(layer)
        out[to[1] : to[3], to[0] : to[2]] = np.asarray(im, np.float32) / 255
        return out

    colour = lib.layer(lib.nearest_fill(inside[..., :3], core), np.ones(a.shape, np.float32))
    colour = fitted(colour.astype(np.float32))
    parts["mouth_cavity"] = lib.layer(colour[..., :3], cover).astype(np.float32)
    tongue = read(src, "mouth_tongue")
    ys, _ = np.nonzero(tongue[..., 3] > 0.5)
    low = lib.smoothstep(-6, 6, np.arange(a.shape[0])[:, None] - (ys.min() + (ys.max() - ys.min()) * cfg["tongueFrom"]))
    # The engine drops the tongue as the mouth opens: raised by tongueLift px so that it stays in the opening.
    parts["mouth_tongue"] = np.roll(fitted(only(tongue, low)), -spec["tongueLift"], axis=0)


def pout_mouth(src, cavity, cfg):
    """The rounded mouth: the engine drops the open mouth for it when pucker or funnel passes 0.36, and shows nothing
    at all without it. It is the interior drawing scaled down to "size" round the opening's middle, with its own rim
    line kept "line" px wide (scaling it along with the rest would leave it thinner than the other mouth lines)."""
    spec = cfg["poutMouth"]
    inside = read(src, "mouth_interior")
    solid = inside[..., 3] > 0.5
    ys, xs = np.nonzero(solid)
    box = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    rim = solid & ~ndimage.binary_erosion(solid, iterations=cfg["openMouth"]["rim"])
    line = np.median(inside[..., :3][rim], axis=0)  # the drawing's own line colour
    core = ndimage.binary_erosion(inside[..., 3] > 0.9, iterations=cfg["openMouth"]["rim"])

    w, h = spec["size"]
    cy, cx = [(int(v.min()) + int(v.max())) // 2 for v in np.nonzero(cavity[..., 3] > 0.5)]
    x0, y0 = cx - w // 2, cy - h // 2

    def fitted(rgba):
        im = Image.fromarray((rgba * 255 + 0.5).astype(np.uint8), "RGBA").convert("RGBa")
        return np.asarray(im.resize((w, h), Image.LANCZOS, box=box).convert("RGBA"), np.float32) / 255

    shape = fitted(inside)[..., 3]
    colour = fitted(np.concatenate([lib.nearest_fill(inside[..., :3], core), inside[..., 3:] * 0 + 1], -1))[..., :3]
    depth = ndimage.distance_transform_edt(np.pad(shape > 0.5, 1))[1:-1, 1:-1]
    k = np.clip(spec["line"] + 0.5 - depth, 0, 1)[..., None]
    out = np.zeros_like(inside)
    out[y0 : y0 + h, x0 : x0 + w] = np.concatenate([colour * (1 - k) + line * k, shape[..., None]], -1)
    return out


KIT_NAMES = {"hair_bangs_side_l_r": "bangs_side_L_R", "hair_bangs_center": "bangs_center", "hood_front": "hood_front"}


def glasses_from(src, hair_names, cfg):
    """The frames as they sit on the canvas: what the glasses composite shows that the hair layers alone do not."""
    both = read(src, cfg["glassesSheet"])
    hair = lib.empty(both.shape[:2])
    for name in hair_names:  # the composite was made with the first bangs and hood, so those are compared with
        first = KIT_NAMES.get(name)
        hair = lib.over(read(cfg["glassesBangs"], first) if first else read(src, name), hair)
    pm = lambda l: np.concatenate([l[..., :3] * l[..., 3:], l[..., 3:]], -1)
    d = np.abs(pm(both) - pm(hair)).max(-1)
    x0, y0, x1, y1 = cfg["glassesBox"]
    box = np.zeros(d.shape, bool)
    box[y0:y1, x0:x1] = True
    core = box & (d > 0.12)
    label, n = ndimage.label(core, structure=np.ones((3, 3)))
    sizes = ndimage.sum_labels(core, label, np.arange(1, n + 1))
    core = np.isin(label, 1 + np.nonzero(sizes > 250)[0])
    zone = ndimage.binary_dilation(core, iterations=2) & box
    return only(both, zone * lib.smoothstep(0.02, 0.14, d))


def eye_white(white, iris, side, cfg):
    """The delivered white is a rim round the iris. What the iris hides is filled with the rim's own white, so the iris
    can look about inside it. The eye's outline is the hull of the rim and the iris."""
    ring = (white[..., 3] > 0.5) & side
    ball = (iris[..., 3] > 0.5) & side
    ys, xs = np.nonzero(ring | ball)
    pts = np.stack([xs, ys], 1).astype(np.float64)
    hull = pts[ConvexHull(pts).vertices]
    inside = lib.poly_mask(ring.shape, hull.tolist(), smooth=False)
    bright = ring & (white[..., :3] @ LUMA > 0.93)
    colour = np.median(white[..., :3][bright], axis=0)
    fill = lib.layer(np.ones(white.shape[:2] + (3,), np.float32) * colour, inside.astype(np.float32))
    return lib.over(only(white, side), fill).astype(np.float32)


def lash_on_lid(lash, opening, eye_l, eye_r, lid=0.55, keep_above=0.65, keep_below=0.4, reach=0.3):
    """src/engine-pack/smileEye.ts in numpy: the art's lash moved down to where a smiling eye sits, thinned a little."""
    span = np.hypot(eye_l[0] - eye_r[0], eye_l[1] - eye_r[1])
    ax, ay = (eye_l[0] - eye_r[0]) / span, (eye_l[1] - eye_r[1]) / span
    h, w = lash.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w] + 0.5
    u, v = xx * ax + yy * ay, yy * ax - xx * ay
    solid = opening[..., 3] > 0.5
    cu, cv = np.round(u[solid]).astype(int), v[solid]
    first, last = cu.min(), cu.max()
    wide = last - first + 1
    lo, hi = np.full(wide, np.inf), np.full(wide, -np.inf)
    np.minimum.at(lo, cu - first, cv)
    np.maximum.at(hi, cu - first, cv)
    have = np.isfinite(lo)
    top, bottom = lo[have].min(), hi[have].max()
    lid_v = top + lid * (bottom - top)
    s = max(1, int(round(wide * 0.05)))
    total = np.convolve(np.where(have, lo, 0), np.ones(2 * s + 1), "same")
    count = np.convolve(have.astype(float), np.ones(2 * s + 1), "same")
    tops = np.where(count > 0, total / np.maximum(count, 1), top)

    def column(uu):
        inside = np.clip(uu, first, last)
        frm = tops[np.round(inside).astype(int) - first]
        r = np.maximum(0, 1 - np.abs(uu - inside) / (reach * wide))
        return frm, frm + (lid_v - frm) * r, 1 - (1 - keep_above) * r, 1 - (1 - keep_below) * r

    pm = np.concatenate([lash[..., :3] * lash[..., 3:], lash[..., 3:]], -1)
    out = np.zeros((h, w, 4), np.float32)
    ys, xs = np.nonzero(lash[..., 3] > 0.02)
    y0, y1 = max(ys.min() - 4, 0), min(ys.max() + int(bottom - top), h)
    x0, x1 = max(xs.min() - 4, 0), min(xs.max() + 4, w)
    uu, vv = u[y0:y1, x0:x1], v[y0:y1, x0:x1]
    frm, to, above, below = column(uu)
    acc = np.zeros(uu.shape + (4,), np.float32)
    for off in (-1 / 3, 0, 1 / 3):  # a few samples down each pixel, so thinned strands do not break into dots
        down = vv + off - to
        source = frm + down / np.where(down < 0, above, below)
        px, py = uu * ax - source * ay, uu * ay + source * ax
        for c in range(4):
            acc[..., c] += ndimage.map_coordinates(pm[..., c], [py - 0.5, px - 0.5], order=1, mode="constant")
    acc /= 3
    a = acc[..., 3:]
    out[y0:y1, x0:x1] = np.concatenate([acc[..., :3] / np.maximum(a, 1e-4), a], -1).clip(0, 1)
    return out


def split_lashes(layer, eye_y, mid):
    """The one layer of brows, fold lines and lashes, sorted by piece: where it lies and what colour it is."""
    label, n = ndimage.label(layer[..., 3] > 0.05, structure=np.ones((3, 3)))
    kinds = {}
    for i, sl in enumerate(ndimage.find_objects(label), 1):
        m = label[sl] == i
        area = int(m.sum())
        ys, xs = np.nonzero(m)
        cy, cx = ys.mean() + sl[0].start, xs.mean() + sl[1].start
        side = "R" if cx < mid else "L"
        red = layer[sl][..., 0][m].mean()
        if cy > eye_y:
            kind = "lashes_lower"
        elif area > 3000:
            kind = "lashes_upper"
        elif red > 0.5:
            kind = "crease"
        else:
            kind = "brow"
        key = (side, kind)
        kinds.setdefault(key, np.zeros(label.shape, bool))[sl] |= m
    return {k: only(layer, m) for k, m in kinds.items()}


def interior_mouth(src, parts, cfg, yy):
    """The interior drawing whole as the open mouth, with the teeth and tongue cut from their drawings."""
    parts["mouth_cavity"] = read(src, "mouth_interior")
    teeth = read(src, "no-use/mouth_teeth")  # only configs without "openMouth"
    ys, _ = np.nonzero(teeth[..., 3] > 0.5)
    white_tooth = ndimage.binary_dilation((teeth[..., :3] @ LUMA > 0.85) & (yy < (ys.min() + ys.max()) / 2), iterations=2)
    parts["mouth_teeth"] = only(teeth, white_tooth)
    tongue = read(src, "mouth_tongue")
    ys, _ = np.nonzero(tongue[..., 3] > 0.5)
    parts["mouth_tongue"] = only(tongue, lib.smoothstep(-6, 6, yy - (ys.min() + (ys.max() - ys.min()) * cfg["tongueFrom"])))


def build(cfg, original, fg, fused, crops, shape):
    global HEIGHT
    src = Path(crops["source"])
    height, width = HEIGHT, _ = shape
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
    parts = {}

    iris = read(src, "eye_iris")
    label, _ = ndimage.label(iris[..., 3] > 0.5)
    boxes = sorted((s for s in ndimage.find_objects(label) if s[1].stop - s[1].start > 50), key=lambda s: s[1].start)
    centres = {side: [(s[1].start + s[1].stop) / 2, (s[0].start + s[0].stop) / 2] for side, s in zip("RL", boxes)}
    mid = (centres["R"][0] + centres["L"][0]) / 2
    eye_y = (centres["R"][1] + centres["L"][1]) / 2
    gap = centres["L"][0] - centres["R"][0]
    sides = {"R": xx < mid, "L": xx >= mid}
    cfg["eyes"] = {s: {"iris": {"c": centres[s]}} for s in "RL"}

    white, spark = read(src, "eye_white"), read(src, "eye_sparkle")
    lines = split_lashes(read(src, "eye_lids"), eye_y, mid)
    for s in "RL":
        parts[f"eye_{s}_sclera"] = eye_white(white, iris, sides[s], cfg)
        parts[f"eye_{s}_iris"] = only(iris, sides[s])
        parts[f"eye_{s}_highlight_main"] = only(spark, sides[s])
        for kind in ("crease", "lashes_lower", "lashes_upper"):
            parts[f"eye_{s}_{kind}"] = lines[s, kind]
        parts[f"brow_{s}"] = lines[s, "brow"]
        parts[f"eye_{s}_closed"] = lash_on_lid(lines[s, "lashes_upper"], parts[f"eye_{s}_sclera"], centres["L"], centres["R"],
                                               lid=cfg["lid"])

    if "smile" in cfg:
        print("smile eyes: scale", cfg["smile"]["scale"], "offset", smile_eyes(src, parts, centres, mid, shape, cfg))

    face = read(src, "face_head_base")
    parts["face_base"] = face
    widths = (face[..., 3] > 0.5).sum(1)
    low = np.nonzero((widths < widths.max() * cfg["chinWidth"]) & (np.arange(height) > eye_y))[0]
    chin = float(low[0])
    ears = read(src, "face_ears_l_r")
    for s in "RL":
        parts[f"ear_{s}"] = only(ears, sides[s])

    # The mouth: the resting line, the open inside, and the teeth and tongue cut from their drawings.
    parts["mouth_closed"] = read(src, "mouth_default")
    if "openMouth" in cfg:
        open_mouth(src, parts, cfg)
    else:
        interior_mouth(src, parts, cfg, yy)
    if "poutMouth" in cfg:
        parts["mouth_pout"] = pout_mouth(src, parts["mouth_cavity"], cfg)
    ys, xs = np.nonzero(parts["mouth_cavity"][..., 3] > 0.5)
    cfg["mouth"] = {"center": [float((xs.min() + xs.max()) / 2), float((ys.min() + ys.max()) / 2)]}

    # The character's right lock (viewer's left) has its own, newer drawing; the left one is the right half of the pair.
    if "sideHair" not in cfg:
        parts["hair_side_R"] = read(src, "hair_bangs_side_r")
        parts["hair_side_L"] = only(read(src, "hair_bangs_side_l_r"), sides["L"])
    else:  # one drawn lock for the character's right, mirrored for the left: scale and offsets only
        lock = cfg["sideHair"]
        art = arm_art(src, lock["file"])
        parts["hair_side_R"] = place(art, lock["scale"], lock["offset"]["R"], shape)
        parts["hair_side_L"] = place(art[:, ::-1].copy(), lock["scale"], lock["offset"]["L"], shape)
    hood = lib.empty(shape)
    for name in ("hood_front", "acc_ribbon_bow", "acc_hair_clip"):
        hood = lib.over(read(src, name), hood)
    bangs = read(src, "hair_bangs_center")
    parts["hair_bangs"] = lib.over(hood, bangs).astype(np.float32)  # the hood travels with the hair under it
    if "glassesFile" in cfg:  # the owner's own glasses, lenses as see-through as delivered
        g = cfg["glassesFile"]
        parts["glasses"] = place(loose(src, g["file"]), g["scale"], g["offset"], shape, g.get("angle", 0.0))
    else:
        parts["glasses"] = glasses_from(src, ["hair_bangs_side_l_r", "hair_bangs_center", "hood_front", "acc_ribbon_bow", "acc_hair_clip"], cfg)
    back = read(src, "hood_back_ears")  # hoodBackInset 0: as drawn, with its ears, outline and side flaps
    parts["headdress_back"] = inside_hood(back, read(src, "hood_front"), cfg) if cfg["hoodBackInset"] else back

    rear = lib.over(read(src, "hair_rear_strands"), without_hood(read(src, "hair_rear"), cfg)).astype(np.float32)
    split_y = cfg["rearSplit"]
    parts["back_hair"] = only(rear, recut.jagged(xx, yy, split_y + 40, 90))
    parts["back_hair_low"] = only(rear, 1 - recut.jagged(xx, yy, split_y - 150, 90))

    body = read(src, "body_hoodie")
    collar_y = np.nonzero(body[:, int(mid), 3] > 0.5)[0].min()
    def dressed(top):
        if "lower" not in cfg:
            return top
        low = cfg["lower"]  # skirt and legs under the hoodie's hem, one layer with it so a sway cannot part them
        return lib.over(top, place(loose(src, low["file"]), low["scale"], low["offset"], shape)).astype(np.float32)

    if "torso" in cfg:  # a set of its own torsos (arms down, arms raised), each placed by one scale and offset
        placed = {k: place(loose(src, v["file"]), v["scale"], v["offset"], shape) for k, v in cfg["torso"].items()}
        parts["jacket_torso_down"] = dressed(placed["down"])
        parts["jacket_torso"] = dressed(placed["up"])
    else:
        parts["jacket_torso"] = dressed(body)
    if cfg.get("raisedTorso") and "torso" not in cfg:
        # The owner's torso with both arms raised (no sleeves at the sides) is the base; the drawing with the sleeves
        # hanging stays as a spare the build cuts the per-side sleeve layers from.
        parts["jacket_torso_down"] = parts["jacket_torso"]
        parts["jacket_torso"] = dressed(cutout(src, cfg["raisedTorso"]))
    parts["body_inner"] = only(read(src, "body_neck_base"), yy < collar_y + cfg["neckBelow"])  # the rest is under the hoodie
    if "bodyUnderTorso" in cfg:
        parts["body_inner"] = under_torso(parts["body_inner"], placed["down"][..., 3], mid, cfg["bodyUnderTorso"])
    if "neckBase" in cfg:
        parts["body_inner"] = neck_in_opening(src, cfg["torso"]["down"], cfg["neckBase"], shape)
    arms = lib.over(read(src, "body_hoodie_arms"), read(src, "body_arms_toward")).astype(np.float32)
    for s in "RL":
        parts[f"arm_{s}"] = only(arms, sides[s])
    shoulder_art = cfg.get("arms", {})

    root = [mid, eye_y - gap * 1.1]
    cfg["chin"] = chin
    cfg["headPivot"] = [mid, chin - (chin - eye_y) * 0.25]
    cfg["neckPivot"] = [mid, chin + (chin - eye_y) * 0.25]
    shoulder = {}
    for s in "RL":
        ys, xs = np.nonzero(parts[f"arm_{s}"][..., 3] > 0.5)
        outer = xs.min() if s == "R" else xs.max()
        shoulder[s] = [float((outer + mid) / 2), float(ys.min() + (ys.max() - ys.min()) * 0.25)]
    # The owner's newer arm drawings replace the cut of the old sheet; the shoulders (turn points) stay where they were.
    for key, spec in shoulder_art.items():
        parts[f"arm_{key}"] = arm_piece(src, spec, (height, width), cfg["pad"])
        if "tuck" in spec:  # behind the raised torso: that is what shows while the arm is up
            parts[f"arm_{key}"] = tuck(parts[f"arm_{key}"], placed["up"][..., 3], spec["tuck"], cfg["pad"])
    cfg["pivots"] = {"hair_bangs": root, "hair_side_R": [mid - gap * 0.6, root[1]], "hair_side_L": [mid + gap * 0.6, root[1]],
                     "back_hair": [mid, eye_y], "face_base": cfg["headPivot"], "glasses": [mid, eye_y],
                     "headdress_back": cfg["headPivot"], "body_inner": cfg["neckPivot"], "arm_R": shoulder["R"], "arm_L": shoulder["L"]}
    for s in "RL":
        for kind in ("open", "rest"):
            if f"arm_{s}_{kind}" in parts:
                cfg["pivots"][f"arm_{s}_{kind}"] = shoulder[s]
    return parts


def drawing(src, out, cfg=None):
    """What the set looks like at rest, in the order it is meant to be stacked."""
    order = SHEETS
    global HEIGHT
    cfg = cfg or {}
    HEIGHT = cfg.get("height", HEIGHT)
    img = lib.empty((HEIGHT, 1752))
    if "lower" in cfg:
        low = cfg["lower"]
        img = place(loose(src, low["file"]), low["scale"], low["offset"], (HEIGHT, 1752))
    for name in order:
        img = lib.over(read(src, name), img)
    lib.save(out, img)


if __name__ == "__main__":
    import build

    drawing(sys.argv[1], sys.argv[2], build.load_config(Path(sys.argv[3])) if len(sys.argv) > 3 else None)
