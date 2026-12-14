"""Full-body pack from a settings sheet plus separately delivered head parts.

  crops["parts"]/  the four head parts of char_layers (a tilted bust), and concept-sheet.png

The head parts are cut as in char_layers, turned upright and laid on the sheet's front figure. Body, arms, legs and
the loose front locks come from that figure, the rear hair from the sheet's back view, all upscaled by cfg["scale"].
"""

import copy
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

import char_layers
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

    # Front hair ends beside the jaw; the loose locks below come from the sheet. No hood line travels with it.
    seen = hood_mask | (parts["hair_bangs"][..., 3] > 0.5)
    outer = ndimage.distance_transform_edt(ndimage.binary_fill_holes(ndimage.binary_closing(seen, iterations=12)))
    side_out = lib.smoothstep(gap * 0.66, gap * 1.0, np.abs(xx - split))
    end = recut.jagged(xx, yy, eye_y + gap * 0.3 + side_out * (chin - eye_y + gap * 0.3), gap * 0.3)
    for name in ("hair_bangs", "hair_side_R", "hair_side_L"):
        piece = parts.pop(name, None)
        if piece is None:
            continue
        piece[..., 3] *= end
        piece[..., 3] *= ~((outer < 34) & (yy < eye_y) & ndimage.binary_dilation(hood_mask, iterations=26))
        parts[name] = piece
    bangs = parts.pop("hair_bangs")
    for side in ("hair_side_R", "hair_side_L"):
        if side in parts:
            bangs = lib.over(bangs, parts.pop(side))
    # Hood scraps and locks that hooked under the jaw do not belong to a level head.
    pale = (bangs[..., :3] @ LUMA > 0.6) & (yy > eye_y + gap * 0.3)
    bangs[..., 3] *= ~ndimage.binary_dilation(ndimage.binary_opening(pale, iterations=1), iterations=4)
    far = np.abs(xx - split) - gap * cfg["bangsReach"]
    below = recut.jagged(xx, yy, eye_y + gap * 0.15 - np.clip(far, 0, gap) * 0.6, gap * 0.3)
    bangs[..., 3] *= np.where(far > -gap * 0.3, below, 1)
    parts["hair_bangs"] = islands(bangs, 2500)
    for name in ("ear_R", "ear_L"):
        parts[name] = islands(parts[name], 800)

    # Body from the sheet's front figure.
    sheet = Image.open(pdir / "concept-sheet.png").convert("RGB")
    front = sheet_crop(sheet, cfg["front"], scale)
    assert front.shape[:2] == shape, (front.shape, shape)
    rgb, a = front[..., :3], front[..., 3]
    lum = rgb @ LUMA
    hairish = (lum < 0.66) & (a > 0.05)

    locks = {}
    for side, pts in cfg["locks"].items():
        area = mask_of(pts)
        strand = area & hairish
        strand = ndimage.binary_opening(ndimage.binary_closing(strand, iterations=4), iterations=2) & area & (lum < 0.8)
        locks[side] = strand
        lock = front.copy()
        hair_only = ndimage.binary_opening(strand & (lum < 0.74), iterations=2)
        lock[..., 3] = a * ndimage.gaussian_filter(hair_only.astype(np.float32), 0.7).clip(0, 1)
        # Its upper end thins into strand tips under the front hair.
        lock[..., 3] *= 1 - recut.jagged(xx, yy, to_canvas([0, cfg["lockTop"]])[1], 60)
        # The outer strands end in tips at chin height; only the front lock runs down onto the chest.
        hem = recut.jagged(xx, yy, to_canvas([0, cfg["outerEnd"]])[1] + ((np.abs(xx - split) / gap - 1.7) * -90).clip(-60, 90), 90)
        lock[..., 3] *= np.where(np.abs(xx - split) > gap * 1.2, hem, 1)
        parts[f"hair_side_{side}"] = islands(lock, 1500)
    covered = ndimage.binary_dilation(locks["R"] | locks["L"], iterations=cfg["lockCover"])
    covered |= ndimage.binary_dilation((lum < 0.66) & ndimage.binary_dilation(covered, iterations=55), iterations=7)

    arms = {side: mask_of(pts) & ~mask_of(cfg["skirt"]) for side, pts in cfg["arms"].items()}
    torso_area = mask_of(cfg["torso"]) & ~arms["R"] & ~arms["L"]
    neck_area = mask_of(cfg["neck"])
    skin = neck_area & (rgb[..., 0] > rgb[..., 2] + 0.02) & (lum > 0.6) & (a > 0.9)
    torso_mask = torso_area & (a > 0.02) & ~skin
    # Where a lock lay on the sweater, paint the sweater back and close the lines it crossed.
    cloth = ndimage.binary_erosion((a > 0.9) & (lum > 0.74) & ~covered & ~skin, iterations=3)
    fill = torso_mask & covered & (yy > chin)
    torso_rgb = smooth_fill(rgb, cloth, fill)
    seam = np.array(cfg["outline"], np.float32) / 255
    torso = lib.layer(torso_rgb, np.where(fill, 1.0, a * torso_mask))
    # Its sides go on a little under the arms.
    under = ndimage.binary_dilation(torso_mask & (yy > chin + gap * 0.3), iterations=40) & (arms["R"] | arms["L"]) & (a > 0.5)
    under &= yy < to_canvas([0, cfg["underArmBottom"]])[1]
    torso[..., :3][under] = lib.nearest_fill(torso_rgb, torso_mask & (lum > 0.6) & (a > 0.9))[under]
    torso[..., 3][under] = 1
    torso[..., 3] *= ndimage.binary_dilation(ndimage.binary_opening(torso[..., 3] > 0.5, iterations=8), iterations=2)
    cloth_tone = np.median(rgb[cloth & torso_area & (yy > chin) & (yy < chin + gap * 1.5)], axis=0)
    painted = np.zeros(shape, np.float32)
    for flip in (False, True):
        def side(points):
            return [list(to_canvas([810 - px if flip else px, py])) for px, py in points]

        shoulder = lib.poly_mask(shape, side(cfg["shoulder"]["shape"]), smooth=False)
        edge = np.zeros(shape, np.float32)
        for pts in cfg["shoulder"]["outline"]:
            edge = np.maximum(edge, lib.stroke_mask(shape, side(pts), [8, 9, 8]))
        shade = cloth_tone * (1 - 0.09 * np.clip(1 - ndimage.distance_transform_edt(edge < 0.5) / 34, 0, 1))[..., None]
        for pts in cfg["shoulder"]["lines"]:
            stroke = lib.stroke_mask(shape, side(pts), [8, 9, 8])[..., None]
            shade = shade * (1 - stroke) + seam * stroke
        shade = shade * (1 - edge[..., None]) + seam * edge[..., None]
        # The paint fades into the drawn cloth on its inner and lower sides.
        sheet_x = xx / scale + cfg["front"][0]
        across_x = 810 - sheet_x if flip else sheet_x
        sheet_y = yy / scale + cfg["front"][1]
        fade = lib.smoothstep(358, 336, across_x) * lib.smoothstep(1004, 970, sheet_y)
        alpha = np.maximum(shoulder * fade, edge)
        # Whatever stuck out past the new outline on this side goes.
        outer = lib.poly_mask(shape, side(cfg["shoulder"]["clear"]), smooth=False) > 0.5
        torso[..., 3][outer & (shoulder < 0.5)] = 0
        torso = lib.over(lib.layer(shade.astype(np.float32), alpha.astype(np.float32)), torso).astype(np.float32)
        painted = np.maximum(painted, np.maximum(alpha, outer.astype(np.float32)))
    parts["jacket_torso"] = islands(torso, 3000)
    # Bits of paper left between hair and clothes are neither.
    paper = (rgb.min(-1) > 0.9) & (rgb.max(-1) - rgb.min(-1) < 0.035)
    for side in "RL":
        arm = front.copy()
        arm[..., 3] = a * ndimage.gaussian_filter((arms[side] & ~(covered & (yy < cfg["armTop"]))).astype(np.float32), 0.7)
        arm_fill = arms[side] & covered & (a > 0.5)
        if arm_fill.any():
            arm[..., :3] = smooth_fill(arm[..., :3], cloth & arms[side], arm_fill)
        arm[..., 3][arm_fill] = 1
        # The sleeve is its pale cloth plus one line width around it; the rear hair behind it is not.
        label, count = ndimage.label(ndimage.binary_opening(arms[side] & (lum > 0.62) & (a > 0.5) & ~paper, iterations=2))
        sizes = ndimage.sum_labels(np.ones_like(lum), label, range(1, count + 1))
        cloth_arm = np.isin(label, 1 + np.nonzero(sizes > 600)[0])
        cloth_arm = ndimage.binary_fill_holes(ndimage.binary_closing(cloth_arm, iterations=14))
        low_arm = yy > to_canvas([0, cfg["cuffFrom"]])[1]
        arm[..., 3] *= ndimage.binary_dilation(cloth_arm, iterations=11) | (low_arm & arms[side])
        arm[..., 3] *= ndimage.binary_dilation(ndimage.binary_opening(arm[..., 3] > 0.5, iterations=8), iterations=1) | low_arm
        parts[f"arm_{side}"] = islands(arm, 3000, keep_largest=True)
        # The repainted shoulder lies over the sleeve's top, only where the sweater under it is solid.
        parts[f"arm_{side}"][..., 3] *= 1 - painted * (parts["jacket_torso"][..., 3] > 0.99)

    # The sheet's paper leaves a pale rim outside the ink line, which shows on any darker background.
    body = ("jacket_torso", "arm_R", "arm_L")
    outside = ~np.logical_or.reduce([parts[name][..., 3] > 0.5 for name in body])
    near = ndimage.distance_transform_edt(~outside) <= 6
    for name in body:
        colour = parts[name][..., :3]
        # Paper caught between two shapes is a neutral pale patch open to the outside; drawn white is closed by ink.
        pale = (colour.min(-1) > 0.86) & (colour.max(-1) - colour.min(-1) < 0.04) & ~outside
        label, _ = ndimage.label(pale)
        scrap = np.isin(label, np.setdiff1d(label[pale & ndimage.binary_dilation(outside, iterations=2)], 0))
        rim = scrap | near & (colour @ LUMA > 0.72)
        parts[name][..., 3] *= 1 - ndimage.gaussian_filter(rim.astype(np.float32), 0.7)

    pink = skin & (yy > to_canvas([0, cfg["neckShade"]])[1])
    neck_tone = np.median(rgb[pink], axis=0)
    neck_rgb = np.where(pink[..., None], rgb, neck_tone).astype(np.float32)
    ink = np.array(cfg["jaw"], np.float32) / 255
    for pts in cfg["neckLines"]:
        stroke = lib.stroke_mask(shape, [list(to_canvas(p)) for p in pts], [7, 8, 7])[..., None]
        neck_rgb = neck_rgb * (1 - stroke) + ink * stroke
    parts["body_inner"] = lib.layer(neck_rgb.astype(np.float32), ndimage.gaussian_filter(neck_area.astype(np.float32), 1.0))

    collar_area = mask_of(cfg["collar"]) & (a > 0.02) & ~skin
    collar = torso.copy()
    collar[..., 3] = torso[..., 3] * ndimage.gaussian_filter(collar_area.astype(np.float32), 0.7)
    parts["collar_front"] = islands(collar, 2000)

    # Rear hair: the back view, mirrored onto the front, and only below the hood's lower rim.
    mid = cfg["back"]
    back = sheet_crop(sheet, mid["box"], scale)
    brgb, ba = back[..., :3], back[..., 3]
    mirrored = np.array([[-1.0, 0.0], [0.0, 1.0]])
    shift = np.array([to_canvas([mid["frontCentre"], 0])[0] + (mid["centre"] - mid["box"][0]) * scale,
                      (mid["box"][1] - origin[1]) * scale + mid["dy"] * scale])
    strands = (ba > 0.05) & (brgb @ LUMA < 0.68)
    strands = ndimage.binary_closing(strands, iterations=6) & (ba > 0.05) & (brgb @ LUMA < 0.84)
    strands = ndimage.binary_dilation(strands, iterations=2) & (ba > 0.05) & (brgb @ LUMA < 0.9)
    back[..., 3] = ba * ndimage.gaussian_filter(strands.astype(np.float32), 0.7).clip(0, 1)
    rear = warp(back, mirrored, shift, size)
    top = to_canvas([0, mid["top"]])[1]
    rear[..., 3] *= yy < to_canvas([0, mid["bottom"]])[1]
    # Under the hood the hair is one mass behind the whole face, well inside the hood and front hair on every turn.
    across = np.abs(xx - split)
    corner = top + np.maximum(across - gap * 1.55, 0) * 1.1
    rear[..., 3] *= 1 - recut.jagged(xx, yy, corner, gap * 0.25)
    over_head = ndimage.binary_closing(np.pad(hood_mask | (face_a > 0.5) | (parts["hair_bangs"][..., 3] > 0.5), 200), iterations=60)
    over_head = ndimage.binary_erosion(ndimage.binary_fill_holes(over_head)[200:-200, 200:-200], iterations=cfg["massInset"])
    oval = (across / (gap * 1.1)) ** 2 + ((yy - eye_y - gap * 0.15) / (gap * 1.2)) ** 2 < 1
    mass = over_head & oval & (recut.jagged(xx, yy, eye_y + gap * 0.75 - (across / gap) ** 2 * gap * 0.45, gap * 0.4) > 0.5)
    mass |= (across < gap * 0.9) & (yy >= top) & (yy < top + mid["band"] * scale)
    dark = np.median(rear[..., :3][(rear[..., 3] > 0.9) & (yy < top + gap * 0.9) & (rear[..., :3] @ LUMA < 0.45)], axis=0)
    mass_rgb = np.ones(shape + (3,), np.float32) * dark
    mass_rgb *= (1 + 0.08 * np.clip((yy - eye_y) / (gap * 2), 0, 1))[..., None]
    mass_layer = lib.layer(mass_rgb.astype(np.float32), ndimage.gaussian_filter(mass.astype(np.float32), 1.0))
    rear = lib.over(rear, mass_layer).astype(np.float32)
    split_y = to_canvas([0, mid["split"]])[1]
    low = rear.copy()
    low[..., 3] *= 1 - recut.jagged(xx, yy, split_y - 150, 90)
    rear[..., 3] *= recut.jagged(xx, yy, split_y + 40, 90)
    parts["back_hair"], parts["back_hair_low"] = islands(rear, 2500), islands(low, 2500)

    # The engine moves an accessory more slowly than hair; a hood worn over the hair has to travel with it.
    if cfg.get("hoodInBangs"):
        parts["hair_bangs"] = lib.over(hood, parts["hair_bangs"])
        del parts["headdress_main"]
    else:
        parts["headdress_main"] = hood
    root = [split, eye_y - gap * 1.1]
    cfg["pivots"] = {"hair_bangs": root, "hair_side_R": [split - gap * 0.85, eye_y - gap * 0.6], "hair_side_L": [split + gap * 0.85, eye_y - gap * 0.6],
                     "back_hair": [split, chin], "body_inner": cfg["neckPivot"], "face_base": cfg["headPivot"],
                     "glasses": [split, eye_y], "headdress_main": cfg["headPivot"], "headdress_back": cfg["headPivot"],
                     "arm_R": list(to_canvas(cfg["shoulders"]["R"])), "arm_L": list(to_canvas(cfg["shoulders"]["L"]))}
    return parts
