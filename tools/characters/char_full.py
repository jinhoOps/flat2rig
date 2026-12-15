"""Full-body pack from a settings sheet plus separately delivered head parts.

  crops["parts"]/  the four head parts of char_layers (a tilted bust), and concept-sheet.png

The head parts are cut as in char_layers, turned upright and laid on the sheet's front figure. Legs, shoes and skirt come from that figure; hoodie, arms, collar, front
locks and rear hair are whole layers drawn by the local image model and registered onto it (register_layers.py).
  crops["whole"]/  layer_body.png, layer_front.png, layer_rear.png
"""

import copy
import json
import os
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

import char_layers
import hairsheet
import lib
import recut

LUMA = np.array([0.299, 0.587, 0.114], np.float32)
PAPER_SHIFT = 16


def paper_cut(rgb):
    """Alpha of a figure on the sheet's gridded paper: what floods in from the border, and holes showing grid lines."""
    b = (rgb * 255).round().astype(int)
    r, g, bl = b[..., 0], b[..., 1], b[..., 2]
    paper = (r > 212) & (r - bl >= 2) & (r - bl < PAPER_SHIFT) & (np.abs(r - g) < 5) & (g >= bl)
    labels, n = ndimage.label(paper)
    idx = np.arange(1, n + 1)
    size = ndimage.sum_labels(paper, labels, idx)
    lines = ndimage.sum_labels(paper & (r < 236), labels, idx)
    take = set(np.unique(np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]])).tolist()) - {0}
    take |= set(idx[(size > 150) & (lines > np.maximum(size * 0.04, 30))].tolist())
    fg = ndimage.binary_opening(~np.isin(labels, list(take)), iterations=2)
    labels, n = ndimage.label(fg)
    sizes = ndimage.sum_labels(fg, labels, np.arange(1, n + 1))
    fg = labels == sizes.argmax() + 1
    return ndimage.gaussian_filter(ndimage.binary_erosion(fg).astype(np.float32), 0.8)


def sheet_crop(sheet, box, scale):
    x0, y0, x1, y1 = box
    big = sheet.crop(box).resize(((x1 - x0) * scale, (y1 - y0) * scale), Image.LANCZOS)
    rgb = np.asarray(big.filter(ImageFilter.UnsharpMask(radius=2, percent=80, threshold=2)), np.float32) / 255
    return lib.layer(rgb, paper_cut(rgb))


def warp(layer, matrix, offset, size):
    """Affine copy (canvas = matrix @ source + offset) done on premultiplied colour."""
    inv = np.linalg.inv(matrix)
    off = -inv @ offset
    data = (inv[0, 0], inv[0, 1], off[0], inv[1, 0], inv[1, 1], off[1])
    pre = layer.copy()
    pre[..., :3] *= layer[..., 3:]
    out = np.stack([np.asarray(Image.fromarray(pre[..., i]).transform(size, Image.AFFINE, data, Image.BICUBIC), np.float32)
                    for i in range(4)], -1)
    a = out[..., 3:].clip(0, 1)
    out[..., :3] = np.where(a > 1e-3, out[..., :3] / np.maximum(a, 1e-3), 0).clip(0, 1)
    out[..., 3:] = a
    return out


def islands(layer, smallest, keep_largest=False):
    """Drop every loose piece smaller than a real strand (or all but the largest one)."""
    labels, n = ndimage.label(layer[..., 3] > 0.08)
    if not n:
        return layer
    sizes = ndimage.sum_labels(labels > 0, labels, np.arange(1, n + 1))
    keep = [int(sizes.argmax()) + 1] if keep_largest else list(np.nonzero(sizes >= smallest)[0] + 1)
    layer[..., 3] *= ndimage.binary_dilation(np.isin(labels, keep), iterations=2)
    return layer


def redraw_jaw(face, low, ink):
    """One smooth cheek and chin contour with its outline, below `low`; stubs of the old line go."""
    solid = face[..., 3] > 0.5
    smooth = ndimage.gaussian_filter(solid.astype(np.float32), 9) > 0.5
    alpha = np.where(low, ndimage.gaussian_filter(smooth.astype(np.float32), 0.8), face[..., 3])
    inside = np.where(low, smooth, solid)
    depth = ndimage.distance_transform_edt(inside)
    rgb = face[..., :3].copy()
    skin = (face[..., :3] @ LUMA > 0.82) & (face[..., 3] > 0.95) & (depth > 14)
    rim = low & (depth < 14) & (alpha > 0)
    rgb[rim] = lib.nearest_fill(face[..., :3], skin)[rim]
    line = np.clip(6.5 - depth, 0, 1) * low * ndimage.gaussian_filter((depth > 0).astype(np.float32), 0.5).clip(0, 1)
    line = np.where(low & (depth <= 6), 1.0, line)[..., None]
    return lib.layer((rgb * (1 - line) + ink * line).astype(np.float32), alpha)


def smooth_fill(rgb, known, hole):
    """Close a hole in flat cloth with a smooth shade taken only from clean cloth around it."""
    ys, xs = np.nonzero(hole)
    box = np.s_[max(ys.min() - 40, 0) : ys.max() + 41, max(xs.min() - 40, 0) : xs.max() + 41]
    small, ok = rgb[box][::4, ::4], known[box][::4, ::4]
    guess = lib.nearest_fill(small, ok)
    for _ in range(300):
        guess = ndimage.uniform_filter(guess, (5, 5, 1))
        guess[ok] = small[ok]
    full = ndimage.zoom(guess, (4, 4, 1), order=1)
    h, w = rgb[box].shape[:2]
    full = np.pad(full, ((0, max(h - full.shape[0], 0)), (0, max(w - full.shape[1], 0)), (0, 0)), mode="edge")[:h, :w]
    out = rgb.copy()
    out[box][hole[box]] = full[hole[box]]
    return out


def build(cfg, original, fg, fused, crops, shape):
    H, W = shape
    size = (W, H)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    pdir = Path(crops["parts"])
    scale = cfg["scale"]
    origin = np.array(cfg["front"][:2], float)
    to_canvas = lambda p: (np.array(p, float) - origin) * scale
    mask_of = lambda pts, smooth=True: lib.poly_mask(shape, [list(to_canvas(p)) for p in pts], smooth=smooth) > 0.5

    # Head parts, cut on their own canvas, then turned upright and laid on the sheet's face.
    hcfg = json.loads(Path(cfg["head"]).read_text(encoding="utf-8"))
    probe = lib.load(pdir / "face-body.png")
    hshape = probe.shape[:2]
    hcfg.update(cfg.get("headOverride", {}))
    head = char_layers.build(hcfg, probe, probe[..., 3], {}, crops, hshape)
    eye_r, eye_l = (np.array(hcfg["iris"][s][:2]) for s in "RL")
    tilt = np.arctan2(*(eye_l - eye_r)[::-1])
    sheet_r, sheet_l = (to_canvas(cfg["sheetEyes"][s]) for s in "RL")
    k = cfg["headScale"] * np.linalg.norm(sheet_l - sheet_r) / np.linalg.norm(eye_l - eye_r)
    M = np.array([[np.cos(-tilt), -np.sin(-tilt)], [np.sin(-tilt), np.cos(-tilt)]]) * k
    t = (sheet_r + sheet_l) / 2 - M @ ((eye_r + eye_l) / 2) + [0, cfg["headDrop"]]
    at = lambda p: [float(v) for v in M @ np.array(p, float) + t]

    skip = ("body_inner", "collar_front", "back_hair", "back_hair_low", "headdress_back")
    parts = {name: warp(l, M, t, size) for name, l in head.items() if name not in skip}

    eyes = {}
    for side, e in hcfg["eyes"].items():
        e = copy.deepcopy(e)
        for key in ("upper", "lower", "zone", "crease", "closedCurve"):
            e[key] = [at(p) for p in e[key]]
        e["iris"] = {"c": at(e["iris"]["c"]), "rx": e["iris"]["rx"] * k, "ry": e["iris"]["ry"] * k, "angle": 0}
        eyes[side] = e
    cfg["eyes"] = eyes
    split = (eyes["R"]["iris"]["c"][0] + eyes["L"]["iris"]["c"][0]) / 2
    eye_y = (eyes["R"]["iris"]["c"][1] + eyes["L"]["iris"]["c"][1]) / 2
    gap = eyes["L"]["iris"]["c"][0] - eyes["R"]["iris"]["c"][0]
    cfg["mouth"] = {"center": at(hcfg["mouth"]["center"])}
    face = parts["face_base"]
    low = float(np.percentile(np.nonzero(face[..., 3] > 0.5)[0], 99.7))
    want = to_canvas([0, cfg["sheetChin"]])[1]
    y0 = eye_y + gap * 0.2
    # The delivered face is shorter than the sheet's: its lower part is drawn out to the sheet's chin.
    src_y = np.where(yy > y0, y0 + (yy - y0) * (low - y0) / (want - y0), yy)
    face = np.stack([ndimage.map_coordinates(face[..., i], [src_y, xx], order=1) for i in range(4)], -1)
    # One smooth head contour: hull wedges and the waist left where the ears came off both go.
    outline = lib.poly_mask(shape, cfg["faceContour"]) > 0.5
    skin = (face[..., :3] @ LUMA > 0.82) & (face[..., 3] > 0.95) & ndimage.binary_erosion(face[..., 3] > 0.5, iterations=20)
    low_side = yy > eye_y - gap * 0.25
    old = outline & (ndimage.distance_transform_edt(outline) < 110)
    old &= ((face[..., :3] @ LUMA < 0.82) & low_side) | (face[..., 3] < 0.95)
    old = ndimage.binary_dilation(old, iterations=5) & outline
    face[..., :3][old] = ndimage.gaussian_filter(lib.nearest_fill(face[..., :3], skin & ~old), (4, 4, 0))[old]
    face[..., 3] = ndimage.gaussian_filter(outline.astype(np.float32), 0.8)
    parts["face_base"] = redraw_jaw(face, yy > eye_y - gap * 0.4, np.array(cfg["jaw"], np.float32) / 255)
    for side in ("ear_R", "ear_L"):
        parts[side][..., 3] *= 1 - ndimage.binary_erosion(parts["face_base"][..., 3] > 0.5, iterations=14)
    face_a = parts["face_base"][..., 3]
    chin = float(np.percentile(np.nonzero(face_a > 0.5)[0], 99.7))
    cfg["chin"] = chin
    cfg["headPivot"] = [split, chin - (chin - eye_y) * 0.25]
    cfg["neckPivot"] = [split, chin + (chin - eye_y) * 0.25]

    # The viewer's-left upper lash is hidden by a lock in the delivery: mirror the other one onto it.
    cr, cl = eyes["R"]["iris"]["c"], eyes["L"]["iris"]["c"]
    lash = parts["eye_L_lashes_upper"]
    flip = np.array([[-1.0, 0.0], [0.0, 1.0]])
    parts["eye_R_lashes_upper"] = warp(lash, flip, np.array([cr[0] + cl[0], cr[1] - cl[1]]), size)

    # Closed eyes for a smile: happy arcs with a flick at the outer end.
    for side, sign in (("R", -1), ("L", 1)):
        cx, cy = eyes[side]["iris"]["c"]
        rx, ry = eyes[side]["iris"]["rx"], eyes[side]["iris"]["ry"]
        arc = [[cx + dx * rx, cy + dy * ry] for dx, dy in ((-1.12, 0.36), (-0.62, 0.02), (0, -0.1), (0.62, 0.02), (1.12, 0.36))]
        ink = lib.stroke_mask(shape, arc, [9, 20, 24, 20, 9])
        end = arc[-1] if sign > 0 else arc[0]
        for dx, dy, width in ((0.3, 0.02, 11), (0.2, 0.24, 8)):
            tip = [end[0] + sign * dx * rx, end[1] + dy * ry]
            ink = np.maximum(ink, lib.stroke_mask(shape, [[end[0] - sign * 0.12 * rx, end[1] - 0.07 * ry], tip], [width + 6, 3]))
        parts[f"eye_{side}_closed"] = lib.layer(np.ones(shape + (3,), np.float32) * np.array(cfg["lashTone"], np.float32) / 255, ink)

    # The laughing mouth a little larger, as on the target sheet.
    mc = np.array(cfg["mouth"]["center"])
    grow = cfg["laugh"]
    for name in ("mouth_cavity", "mouth_tongue", "mouth_lip_open"):
        parts[name] = warp(parts[name], np.eye(2) * grow, mc * (1 - grow), size)
    arc = [[mc[0] + dx, mc[1] + dy] for dx, dy in ((-30, -10), (-14, 2), (0, 6), (14, 2), (30, -10))]
    line = np.median(parts["mouth_lip_open"][..., :3][parts["mouth_lip_open"][..., 3] > 0.9], axis=0)
    line = np.minimum(line, np.array(cfg["lipTone"], np.float32) / 255)
    parts["mouth_closed"] = lib.layer(np.ones(shape + (3,), np.float32) * line, lib.stroke_mask(shape, arc, [4, 9, 10, 9, 4]))

    # Hood: one piece in front; behind, its outer silhouette with a plain lining down to its lower rim.
    hood = islands(parts["headdress_main"], 0, keep_largest=True)
    hood_mask = hood[..., 3] > 0.5
    rim_y = chin + gap * 0.22
    sil = ndimage.binary_closing(np.pad(hood_mask, 200), iterations=60)
    sil = ndimage.binary_fill_holes(sil)[200:-200, 200:-200]
    sil &= yy < rim_y - ((xx - split) / (gap * 1.9)) ** 4 * gap * 0.5
    sil = ndimage.binary_erosion(sil, iterations=cfg["hoodBackInset"])
    sil &= yy < eye_y - gap * 0.5
    sil = ndimage.binary_opening(sil, iterations=95)
    sil = ndimage.gaussian_filter(sil.astype(np.float32), 26) > 0.5  # no points where the outline was cut off
    white = (hood[..., 3] > 0.9) & (hood[..., :3] @ LUMA > 0.85)
    fur = np.median(hood[..., :3][white], axis=0) * np.array([0.95, 0.94, 0.97], np.float32)
    line = np.array(cfg["outline"], np.float32) / 255
    rim = np.clip(9 - ndimage.distance_transform_edt(sil), 0, 1)[..., None]
    fur_rgb = fur * (1 - rim) + line * rim
    parts["headdress_back"] = lib.layer(fur_rgb.astype(np.float32), ndimage.gaussian_filter(sil.astype(np.float32), 0.8))

    # The head art keeps the fringe: everything of it below the eye line beside the fringe is redrawn hair.
    seen = hood_mask | (parts["hair_bangs"][..., 3] > 0.5)
    outer = ndimage.distance_transform_edt(ndimage.binary_fill_holes(ndimage.binary_closing(seen, iterations=12)))
    for name in ("hair_side_R", "hair_side_L"):
        parts.pop(name, None)
    bangs = parts["hair_bangs"]
    across = np.abs(xx - split)
    # Its end drops smoothly from the temples into the fringe, so no straight edge is left.
    bangs[..., 3] *= recut.jagged(xx, yy, eye_y - gap * 0.2 + np.clip(gap * cfg["fringe"] * 1.3 - across, 0, None) * 2.5, gap * 0.3)
    if not cfg.get("hairSheets"):
        # The head art ends in a torn tip past the hood on the viewer's left: it becomes one pointed strand instead.
        tip = cfg["leftStrand"]
        shade = np.median(bangs[..., :3][(bangs[..., 3] > 0.95) & (bangs[..., :3] @ LUMA < 0.4) & (yy < eye_y - gap * 0.3)], axis=0)
        bangs[..., 3] *= 1 - lib.poly_mask(shape, tip["cut"])
        strand = lib.layer(np.ones(shape + (3,), np.float32) * shade, lib.poly_mask(shape, tip["shape"]))
        bangs = lib.over(bangs, strand).astype(np.float32)
        edge = lib.stroke_mask(shape, lib.spline(tip["edge"]), [5, 9, 8, 3])
        bangs[..., :3] = bangs[..., :3] * (1 - edge[..., None]) + np.array(cfg["outline"], np.float32) / 255 * 0.7 * edge[..., None]
        bangs[..., 3] = np.maximum(bangs[..., 3], edge)
        bangs[..., 3] *= ~((outer < 34) & (yy < eye_y) & ndimage.binary_dilation(hood_mask, iterations=26))
        # Where the hood's side arches away from the hair you look into it: lining, not background. It is part of
        # the front piece so that it turns with the hood.
        lining = np.ones(shape + (3,), np.float32) * (fur * np.array([0.9, 0.87, 0.93], np.float32)).astype(np.float32)
        bangs = lib.over(bangs, lib.layer(lining, lib.poly_mask(shape, cfg["hoodLining"], smooth=False))).astype(np.float32)
    parts["hair_bangs"] = islands(bangs, 2500)
    for name in ("ear_R", "ear_L"):
        parts[name] = islands(parts[name], 800)

    # Whole layers drawn by the image model and registered to the figure (register_layers.py).
    whole = Path(crops["whole"])
    drawn = {name: lib.load(whole / f"layer_{name}.png").astype(np.float32) for name in ("body", "front", "rear")}
    sheet = Image.open(pdir / "concept-sheet.png").convert("RGB")
    figure = sheet_crop(sheet, cfg["front"], scale)
    assert figure.shape[:2] == shape == drawn["body"].shape[:2], (figure.shape, drawn["body"].shape, shape)
    ink = lambda l, low, high: (l[..., 3] > 0.95) & (l[..., :3] @ LUMA > low) & (l[..., :3] @ LUMA < high)

    def tint(layer, ref, low, high):
        """Shift a drawn layer so its typical colour is the sheet's; lines and highlights move less."""
        offset = np.median(ref, axis=0) - np.median(layer[..., :3][ink(layer, low, high)], axis=0)
        weight = lib.smoothstep(0.12, low, layer[..., :3] @ LUMA)[..., None]
        layer[..., :3] = np.clip(layer[..., :3] + offset * weight, 0, 1)
        return layer

    hair_ref = parts["hair_bangs"][..., :3][ink(parts["hair_bangs"], 0.2, 0.5) & (yy < eye_y - gap * 0.3)]
    body_new = drawn["body"]
    seam = to_canvas([0, cfg["bodySeam"]])[1]
    cloth_ref = figure[..., :3][ink(figure, 0.74, 0.9) & (yy > to_canvas([0, 1000])[1]) & (yy < seam - 100)]
    body_new = tint(body_new, cloth_ref, 0.74, 0.9)
    # Hoodie, arms and collar are the new drawing; skirt hem, legs and shoes stay the sheet's.
    take = lib.smoothstep(seam + 4, seam - 4, yy)[..., None]
    body = body_new * take + figure * (1 - take)
    keep = ~mask_of(cfg["headCut"], smooth=False)
    body[..., 3] *= ndimage.gaussian_filter(keep.astype(np.float32), 0.7)
    rgb = body[..., :3]
    a, lum = body[..., 3], rgb @ LUMA

    # The sleeve is traced on the new drawing, whole down to its own inner line and cuff; the right one is its mirror.
    mirror = lambda pts: [[810 - x, y] for x, y in pts]
    arms = {"R": mask_of(cfg["sleeve"], smooth=False), "L": mask_of(mirror(cfg["sleeve"]), smooth=False)}
    arm_any = arms["R"] | arms["L"]
    # The hoodie's sides run on under the sleeves to where the drawn outline comes out again below them.
    side_line = lib.spline(cfg["trunkSide"])  # one dense curve for the fill and its outline
    trunk = mask_of(side_line + mirror(side_line)[::-1], smooth=False)
    torso = body.copy()
    torso[..., 3] = a * ~arm_any
    cloth = (a > 0.9) & (lum > 0.74) & trunk & ~arm_any
    under = trunk & arm_any
    # Behind the face the inner collar goes on as flat shade, leaving the neck opening to the neck part.
    hidden = mask_of(cfg["underChin"], smooth=False) & ~mask_of(cfg["neck"], smooth=False) & (torso[..., 3] < 0.5)
    shade = body[..., :3][ndimage.binary_dilation(hidden, iterations=30) & (a > 0.99) & (lum > 0.55) & (rgb[..., 2] > rgb[..., 0])]
    torso[..., :3][under] = smooth_fill(rgb, cloth, under)[under]
    torso[..., :3][hidden] = np.median(shade, axis=0)
    fill = under | hidden
    # The neck keeps its outline against that shade.
    for pts in cfg["neckLines"]:
        stroke = (lib.stroke_mask(shape, [list(to_canvas(p)) for p in pts], [9, 10, 9]) * ndimage.binary_dilation(hidden, iterations=8))[..., None]
        torso[..., :3] = torso[..., :3] * (1 - stroke) + np.array(cfg["jaw"], np.float32) / 255 * stroke
        torso[..., 3] = np.maximum(torso[..., 3], stroke[..., 0])
    torso[..., 3][fill] = 1
    ink_line = np.array(cfg["outline"], np.float32) / 255
    for flip in (False, True):
        pts = lib.spline([list(to_canvas([810 - x if flip else x, y])) for x, y in side_line])  # no beading
        stroke = (lib.stroke_mask(shape, pts, [11] * len(pts)) * ndimage.binary_dilation(arm_any, iterations=6))[..., None]
        torso[..., :3] = torso[..., :3] * (1 - stroke) + ink_line * stroke
        torso[..., 3] = np.maximum(torso[..., 3], stroke[..., 0])
    parts["jacket_torso"] = islands(torso, 3000)
    for side in "RL":
        arm = body.copy()
        arm[..., 3] = a * ndimage.gaussian_filter(arms[side].astype(np.float32), 0.7)
        parts[f"arm_{side}"] = islands(arm, 3000, keep_largest=True)

    # The sheet's paper leaves a pale rim outside the ink line, which shows on any darker background.
    outline_names = ("jacket_torso", "arm_R", "arm_L")
    outside = ~np.logical_or.reduce([parts[name][..., 3] > 0.5 for name in outline_names])
    near = ndimage.distance_transform_edt(~outside) <= 6
    for name in outline_names:
        colour = parts[name][..., :3]
        # Paper caught between two shapes is a neutral pale patch open to the outside; drawn white is closed by ink.
        pale = (colour.min(-1) > 0.86) & (colour.max(-1) - colour.min(-1) < 0.04) & ~outside
        label, _ = ndimage.label(pale)
        scrap = np.isin(label, np.setdiff1d(label[pale & ndimage.binary_dilation(outside, iterations=2)], 0))
        rim = scrap | near & (colour @ LUMA > 0.72) & ((yy > seam) | (colour[..., 2] >= colour[..., 0]))  # skin is warm: fingers stay whole
        parts[name][..., 3] *= 1 - ndimage.gaussian_filter(rim.astype(np.float32), 0.7)

    skin = mask_of(cfg["neck"]) & (rgb[..., 0] > rgb[..., 2] + 0.02) & (lum > 0.6) & (a > 0.9)
    neck_tone = np.median(rgb[skin & (yy > to_canvas([0, cfg["neckShade"]])[1])], axis=0)
    pink = skin & (yy > to_canvas([0, cfg["neckShade"]])[1])
    neck_rgb = np.where(pink[..., None], rgb, neck_tone).astype(np.float32)
    jaw_ink = np.array(cfg["jaw"], np.float32) / 255
    for pts in cfg["neckLines"]:
        stroke = lib.stroke_mask(shape, [list(to_canvas(p)) for p in pts], [7, 8, 7])[..., None]
        neck_rgb = neck_rgb * (1 - stroke) + jaw_ink * stroke
    parts["body_inner"] = lib.layer(neck_rgb.astype(np.float32), ndimage.gaussian_filter(mask_of(cfg["neck"]).astype(np.float32), 1.0))

    collar = parts["jacket_torso"].copy()
    collar[..., 3] *= ndimage.gaussian_filter((mask_of(cfg["collar"]) & ~skin).astype(np.float32), 0.7)
    parts["collar_front"] = islands(collar, 2000)

    # Front and side locks, whole from the temple to the tip, under the fringe, the glasses and the lashes.
    # The owner's hair is wider than the figure once the head is levelled: its layers get `wide` columns on both sides.
    sheet_hair = cfg.get("hairSheets")
    P = sheet_hair["wide"] if sheet_hair else 0
    wsize = (W + 2 * P, H)
    t_w = t + [P, 0]
    pad_w = lambda a: np.pad(a, ((0, 0), (P, P)) + ((0, 0),) * (a.ndim - 2), mode="edge")
    yyw = pad_w(yy)
    xxw = np.arange(-P, W + P, dtype=np.float32)[None, :] + 0 * yyw
    acrossw = np.abs(xxw - split)
    frame = sheet_hair.get("frame") if sheet_hair else None
    whole = sheet_hair.get("whole") if sheet_hair else None
    if sheet_hair:  # the owner's sheet as it is: no redrawing, no recolouring
        if frame:  # a full-frame sheet in front-ref's framing: placed by scaling alone, no rotation
            front = hairsheet.frame_layer(lib.load(frame["front"]), frame, wsize, P)
            bangs_w = front.copy()
        elif whole:  # the owner's whole picture: its hair is cut out, nothing is drawn
            solid = lambda *names: np.logical_or.reduce([parts[n][..., 3] > 0.3 for n in names])
            front = hairsheet.whole_hair(whole, warp, wsize, P, solid("brow_R", "brow_L", "eye_R_sclera", "eye_L_sclera", "eye_R_iris", "eye_L_iris", "glasses"),
                                         parts["face_base"][..., 3] > 0.5)
            bangs_w = front.copy()
        else:
            front = hairsheet.sheet_hair(hcfg["_src"], sheet_hair, warp, M, t_w, wsize)
    else:
        front = tint(drawn["front"], hair_ref, 0.2, 0.5)
    # The lock's inner edge slants in under the fringe towards the temple, so a turn shows no straight cut.
    inner = gap * (0.72 - 0.24 * np.clip((eye_y - yyw) / (gap * 0.7), 0, 1))
    fringe = (acrossw < inner) & (yyw < eye_y + gap * 0.1 - (acrossw / gap) ** 2 * gap * 0.2)
    front[..., 3] *= ~fringe
    crown = ndimage.binary_fill_holes(ndimage.binary_closing(hood_mask | (parts["hair_bangs"][..., 3] > 0.5), iterations=12))
    front[..., 3] *= ~((yyw < eye_y - gap * 0.85) & ~pad_w(ndimage.binary_erosion(crown, iterations=cfg["crownInset"])))
    front[..., 3] *= yyw > eye_y - gap * 1.1
    if frame or whole:  # the fringe too comes from the new sheet (the head art's fringe is the tilted one): cut where v5's fringe ended
        fringe_a = bangs_w[..., 3] * recut.jagged(xxw, yyw, eye_y - gap * 0.2 + np.clip(gap * cfg["fringe"] * 1.3 - acrossw, 0, None) * 2.5, gap * 0.3)
        parts["hair_bangs"] = islands(np.concatenate([bangs_w[..., :3], fringe_a[..., None]], -1), 2500)
    for side, half in (("R", xxw < split), ("L", xxw >= split)):
        piece = front.copy()
        piece[..., 3] *= half
        parts[f"hair_side_{side}"] = islands(piece, 1500)
        if "lockEdge" in cfg:  # the drawn layer's edge is stepped, and shows as a dotted line against the eye white
            a = parts[f"hair_side_{side}"][..., 3]
            parts[f"hair_side_{side}"][..., 3] = np.clip((ndimage.gaussian_filter(a, cfg["lockEdge"]) - 0.5) * 2 + 0.5, 0, 1)

    # Rear hair: the owner's back sheet; drawn as seen from behind in the old way, mirrored onto the front.
    mid = cfg["back"]
    if sheet_hair:
        if whole:  # nothing of the rear hair is visible at rest: only the hidden mass behind head, neck and body
            hide = pad_w((parts["face_base"][..., 3] > 0.5) | (parts["body_inner"][..., 3] > 0.5) | (parts["jacket_torso"][..., 3] > 0.5))
            rear, fill = hairsheet.hidden_fill(bangs_w, pad_w(hood_mask) > 0, hide, sheet_hair, debug=bool(os.environ.get("F2R_FILL_DEBUG")),
                                              face=pad_w(parts["face_base"][..., 3] > 0.5), split=split + P)
            split_y = sheet_hair["split"]
        elif frame:
            placed = hairsheet.frame_layer(lib.load(frame["back"]), frame, wsize, P)
            hood_w = pad_w(hood_mask.astype(np.uint8)) > 0
            rear, fill = hairsheet.rear_hair(None, sheet_hair, warp, M, t_w, wsize, debug=bool(os.environ.get("F2R_FILL_DEBUG")), placed=placed, hood=hood_w)
            split_y = sheet_hair["split"]
        else:
            rear, fill = hairsheet.rear_hair(hcfg["_src"], sheet_hair, warp, M, t_w, wsize, debug=bool(os.environ.get("F2R_FILL_DEBUG")))
            split_y = to_canvas([0, sheet_hair["split"]])[1]
    else:
        back = tint(drawn["rear"], hair_ref, 0.2, 0.5)
        mirrored = np.array([[-1.0, 0.0], [0.0, 1.0]])
        shift = np.array([to_canvas([mid["frontCentre"], 0])[0] + (mid["centre"] - mid["box"][0]) * scale,
                          (mid["box"][1] - origin[1]) * scale + mid["dy"] * scale])
        rear = warp(back, mirrored, shift, size)
        # Above the eyes it stays inside the hood and the fringe, so no dome shows when the head turns.
        over_head = ndimage.binary_closing(np.pad(crown, 200), iterations=60)
        over_head = ndimage.binary_erosion(ndimage.binary_fill_holes(over_head)[200:-200, 200:-200], iterations=cfg["massInset"])
        rear[..., 3] *= (yy > eye_y - gap * 0.5) | over_head
        split_y = to_canvas([0, mid["split"]])[1]
    low = rear.copy()
    low[..., 3] *= 1 - recut.jagged(xxw, yyw, split_y - 150, 90)
    rear[..., 3] *= recut.jagged(xxw, yyw, split_y + 40, 90)
    parts["back_hair"], parts["back_hair_low"] = islands(rear, 2500), islands(low, 2500)

    # The engine moves an accessory more slowly than hair; a hood worn over the hair has to travel with it.
    if cfg.get("hoodInBangs"):
        parts["hair_bangs"] = lib.over(pad_w(hood) if (frame or whole) else hood, parts["hair_bangs"])
        del parts["headdress_main"]
    else:
        parts["headdress_main"] = hood
    root = [split, eye_y - gap * 1.1]
    cfg["pivots"] = {"hair_bangs": root, "hair_side_R": [split - gap * 0.85, eye_y - gap * 0.6], "hair_side_L": [split + gap * 0.85, eye_y - gap * 0.6],
                     "back_hair": [split, chin], "body_inner": cfg["neckPivot"], "face_base": cfg["headPivot"],
                     "glasses": [split, eye_y], "headdress_main": cfg["headPivot"], "headdress_back": cfg["headPivot"],
                     "arm_R": list(to_canvas(cfg["shoulders"]["R"])), "arm_L": list(to_canvas(cfg["shoulders"]["L"]))}
    return parts
