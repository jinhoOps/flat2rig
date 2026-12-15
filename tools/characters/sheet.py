"""Cut face parts out of a supplied sheet and put them in place of a pack's own. Nothing is drawn or reshaped:
pixels are lifted off the skin behind them, levelled, scaled uniformly and moved.

  cfg["sheet"] = {"scale": canvas px per sheet px, "cuts": [cut, ...]}, sheet files in crops["sheet"].
  A cut: {"part": engine id, "file", "box": [x0, y0, x1, y1] on the sheet, "skin": [x, y] a plain skin point there,
          "within": polygon that fences the drawing off from its neighbours, "soft": ellipses [x, y, rx, ry],
          "anchor": [x, y] on the sheet and "at": [x, y] on the canvas where that point lands, "rotate": degrees,
          "scale": overrides the common one}
  A cut may name "eye" ("R" the viewer's left, or "L") instead: the whole open eye, parted into its layers.
  A cut may name "parts" instead of "part" to split an open mouth into its layers.
"""

from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.spatial import ConvexHull

import lib

LUMA = np.array([0.299, 0.587, 0.114], np.float32)


def lift(rgb, skin, full=0.45, noise=0.025):
    """Colour and alpha that give `rgb` again over `skin`: what is darker than the skin, with its soft edges."""
    darker = ((skin - rgb) / np.maximum(skin, 1e-3)).max(-1)
    alpha = np.clip((darker - noise) / (full - noise), 0, 1)
    colour = np.clip(skin + (rgb - skin) / np.maximum(alpha, 1e-3)[..., None], 0, 1)
    return np.where((alpha >= 0.999)[..., None], rgb, colour), alpha


def pieces_near(alpha, core, smallest, reach):
    """Keep what belongs to the drawing: soft pixels within `reach` of its solid pieces."""
    label, n = ndimage.label(core)
    sizes = ndimage.sum_labels(np.ones_like(alpha), label, range(1, n + 1))
    solid = np.isin(label, 1 + np.nonzero(sizes >= smallest)[0])
    return alpha * ndimage.gaussian_filter(ndimage.binary_dilation(solid, iterations=reach).astype(np.float32), 1.0), solid


def place(layer, anchor, at, scale, rotate, shape):
    """Level, scale uniformly and move a cut (sheet crop coordinates) onto the canvas."""
    t = np.radians(rotate)
    m = scale * np.array([[np.cos(t), -np.sin(t)], [np.sin(t), np.cos(t)]])
    inv = np.linalg.inv(m)
    off = np.array(anchor, float) - inv @ np.array(at, float)
    data = (inv[0, 0], inv[0, 1], off[0], inv[1, 0], inv[1, 1], off[1])
    pre = layer.copy()
    pre[..., :3] *= pre[..., 3:]
    size = (shape[1], shape[0])
    out = np.stack([np.asarray(Image.fromarray(np.ascontiguousarray(pre[..., c]), "F").transform(size, Image.AFFINE, data, Image.BICUBIC))
                    for c in range(4)], -1).clip(0, 1)
    out[..., :3] = np.divide(out[..., :3], out[..., 3:], out=np.zeros_like(out[..., :3]), where=out[..., 3:] > 1e-3).clip(0, 1)
    return out.astype(np.float32)


def open_mouth(rgb, colour, alpha, line, outline=None, tongue_luma=0.55, teeth_on=True):
    """Cavity, teeth, tongue and lip line of a drawn open mouth, all from its own pixels."""
    if outline is None:  # the drawn lip line closes around the mouth
        label, _ = ndimage.label(alpha > 0.6)
        ring = label == np.argmax(np.bincount(label.ravel())[1:]) + 1
        # An open mouth is a convex shape. Its hull also takes in what the line leaves open at the top, where
        # white teeth would otherwise stay outside and the face's skin would show in their place.
        ys, xs = np.nonzero(ring)
        points = np.stack([xs, ys], 1)
        mouth = lib.poly_mask(ring.shape, points[ConvexHull(points).vertices].tolist(), smooth=False) > 0.5
    else:  # a line with a gap in it: the mouth is traced
        mouth = outline > 0.5
    inner = ndimage.binary_erosion(mouth, iterations=line)
    lum = rgb @ LUMA
    yy = np.mgrid[0 : rgb.shape[0], 0 : rgb.shape[1]][0]
    middle = np.average(np.nonzero(mouth)[0])
    teeth = inner & (lum > 0.8) & (yy < middle) & teeth_on
    teeth = ndimage.binary_dilation(teeth, iterations=2) & inner  # with their soft edge and line, or a ghost of them stays
    tongue = inner & (lum > tongue_luma) & ~teeth & (yy > middle - 12)
    tongue = ndimage.binary_opening(tongue)
    cavity = inner & ~teeth & ~tongue
    cavity = ndimage.binary_erosion(cavity) | (cavity & (lum < tongue_luma - 0.1))
    soft = lambda m: ndimage.gaussian_filter(m.astype(np.float32), 0.6)
    outside = alpha * ndimage.binary_dilation(mouth, iterations=2)
    # Behind the teeth and the tongue the cavity goes on in its own colour: that area is hidden.
    shown = inner & ~teeth & ~tongue  # in sight: the sheet's own pixels stay; behind the others one flat shade is enough
    under = np.where(shown[..., None], rgb, np.median(rgb[cavity & (lum > 0.4)], axis=0)).astype(np.float32)
    return {
        "mouth_cavity": lib.layer(under, soft(mouth)),
        "mouth_teeth": lib.layer(rgb, soft(teeth)) if teeth.sum() > 20 else None,
        "mouth_tongue": lib.layer(rgb, soft(tongue)),
        "mouth_lip_open": lib.layer(colour, np.where(inner, 0, outside).astype(np.float32)),
    }


def open_eye(cut, sheet):
    """An open eye as the sheet shows it, parted into whites, iris, glints and lashes."""
    x0, y0, x1, y1 = cut["box"]
    rgb = sheet[y0:y1, x0:x1]
    shape = rgb.shape[:2]
    white = sheet[cut["white"][1], cut["white"][0]]
    colour, alpha = lift(rgb, white, 0.45, 0.025)
    poly = lambda pts: ndimage.gaussian_filter(lib.poly_mask(shape, [[x - x0, y - y0] for x, y in pts]).astype(np.float32), 0.6)
    opening, upper = poly(cut["opening"]), poly(cut["upper"])
    yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
    cx, cy, rx, ry = cut["iris"]
    ellipse = lambda ex, ey, ax, ay: np.clip((1 - np.hypot((xx - ex) / ax, (yy - ey) / ay)) * min(ax, ay) + 0.5, 0, 1)
    disc = ellipse(cx, cy, rx, ry).astype(np.float32)
    lum = rgb @ LUMA
    open_ = opening > 0.5
    # The glints are pointed out one by one: found by brightness alone, the white beside the iris would join them.
    glint = np.zeros(shape, bool)
    for spot in cut["glints"]:
        glint |= (ellipse(*spot) > 0.5) & (lum > 0.72)
    # White caught just inside the rim, or the soft edge of a glint, would show as dots round the iris.
    rim = ellipse(cx, cy, rx - 3, ry - 3) < 0.99
    seen = open_ & (disc > 0.99) & ~ndimage.binary_dilation(glint, iterations=2) & ~(rim & (lum > 0.72))
    iris = np.where(seen[..., None], rgb, lib.nearest_fill(rgb, seen))  # under the lid and the glints it goes on
    clean = open_ & (ellipse(cx, cy, rx + 2, ry + 2) < 0.01) & (lum > 0.6)
    soft = ndimage.gaussian_filter(lib.nearest_fill(rgb, clean), (2, 2, 0))
    whites = np.where(clean[..., None], rgb, soft)
    # White and iris run on a little way under the lid, so no skin shows through where they meet.
    tucked = ndimage.binary_dilation(open_, iterations=3) & ndimage.binary_dilation(lum < 0.62, iterations=2) & (upper > 0.5)
    sclera = np.maximum(opening, ndimage.gaussian_filter(tucked.astype(np.float32), 0.5))
    lash = (lum < 0.62) & (upper > 0.5) & ~ndimage.binary_erosion(open_, iterations=2) & (~open_ | (ellipse(cx, cy, rx + 4, ry + 4) < 0.01) | (yy < cy - 0.55 * ry))
    dark = ndimage.binary_dilation(lash, iterations=1)
    outside = alpha * (1 - opening)
    lashes = np.where(lash, np.maximum(alpha, outside), outside * dark) * upper
    over = np.where(open_[..., None], rgb, colour)
    # A glint takes its soft edge and rays with it: how much of each pixel round it is glint, solved against the iris under it.
    near = ndimage.binary_dilation(glint, iterations=3) & open_
    under = iris @ LUMA
    shine = np.where(glint, 1.0, np.clip((lum - under) / np.maximum(0.95 - under, 0.1), 0, 1) * near).astype(np.float32)
    shine_colour = np.where(glint[..., None], rgb, np.clip(iris + (rgb - iris) / np.maximum(shine, 1e-3)[..., None], 0, 1))
    # The lid fold goes with the lash: cut apart, the pieces a lash tip crosses stay behind as dashes when the eye shuts.
    # A lash bent down takes its own fold with it, whole.
    # The soft edge runs round the whole opening. The lower lashes keep only its lower part: a ring left over the top
    # of the eye would stay standing there as the lid comes down.
    low = np.clip((yy - cy + 0.2 * ry) / 4, 0, 1)
    lower = outside * (1 - upper) * low
    lashes = np.maximum(lashes, outside * np.maximum(upper, 1 - low))
    layers = {
        "sclera": lib.layer(whites, sclera),
        "iris": lib.layer(iris, disc),
        "highlight_main": lib.layer(shine_colour, shine),
        "crease": lib.layer(colour, np.zeros(shape, np.float32)),
        "lashes_upper": lib.layer(over, lashes),
        "lashes_lower": lib.layer(colour, lower),
    }
    return {f"eye_{cut['eye']}_{kind}": layer.astype(np.float32) for kind, layer in layers.items()}


def apply(cfg, parts, crops):
    if "sheet" not in cfg:
        return
    spec, root = cfg["sheet"], Path(crops["sheet"])
    shape = parts["face_base"].shape[:2]
    images = {}
    for cut in spec["cuts"]:
        if cut["file"] not in images:
            images[cut["file"]] = np.asarray(Image.open(root / cut["file"]).convert("RGB"), np.float32) / 255
        sheet = images[cut["file"]]
        scale, rotate = cut.get("scale", spec["scale"]), cut.get("rotate", 0)
        x0, y0, x1, y1 = cut["box"]
        if "eye" in cut:
            anchor = [cut["anchor"][0] - x0, cut["anchor"][1] - y0]
            for name, layer in open_eye(cut, sheet).items():
                parts[name] = place(layer, anchor, cut["at"], scale, rotate, shape)
            continue
        rgb = sheet[y0:y1, x0:x1]
        sx, sy = cut["skin"]
        skin = np.median(sheet[sy - 3 : sy + 4, sx - 3 : sx + 4].reshape(-1, 3), axis=0)
        colour, alpha = lift(rgb, skin, cut.get("full", 0.45), cut.get("noise", 0.025))
        alpha, solid = pieces_near(alpha, alpha > cut.get("core", 0.8), cut.get("smallest", 12), cut.get("reach", 4))
        if cut.get("fill", True):  # glints and whites inside a drawn shape stay as they are
            holes = ndimage.binary_fill_holes(solid) & ~solid
            colour = np.where(holes[..., None], rgb, colour)
            alpha = np.where(holes, 1.0, alpha)
        def region(points):
            mask = lib.poly_mask(rgb.shape[:2], [[x - x0, y - y0] for x, y in points], smooth=False)
            return ndimage.gaussian_filter(mask.astype(np.float32), 0.7)

        if "within" in cut:  # what else is on the sheet inside the box stays out
            alpha = alpha * region(cut["within"])
        for extra in cut.get("soft", []):  # a soft area beside the line art, such as a blush, inside an ellipse
            ex, ey, rx, ry = extra
            yy, xx = np.mgrid[y0:y1, x0:x1]
            weight = np.clip(2.0 * (1 - np.hypot((xx - ex) / rx, (yy - ey) / ry)), 0, 1).astype(np.float32)
            c2, a2 = lift(rgb, skin, cut.get("full", 0.45), 0.012)
            a2 = a2 * weight
            colour = np.where((a2 > alpha)[..., None], c2, colour)
            alpha = np.maximum(alpha, a2)
        # Without an anchor or a target the piece is centred where the part it replaces was.
        if "anchor" in cut:
            anchor = [cut["anchor"][0] - x0, cut["anchor"][1] - y0]
        else:
            ys, xs = np.nonzero(alpha > 0.5)
            anchor = [(xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2]
        at = cut.get("at")
        if at is None:
            ys, xs = np.nonzero(parts[cut["part"]][..., 3] > 0.5)
            at = [(xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2]
        if cut.get("solid"):  # no plain skin to solve against: the traced outline is the alpha, the pixels stay as drawn
            colour, alpha = rgb, region(cut["outline"])
        if "parts" in cut:
            made = open_mouth(rgb, colour, alpha.astype(np.float32), cut.get("line", 3),
                              region(cut["outline"]) if "outline" in cut else None, cut.get("tongueLuma", 0.55), cut.get("teeth", True))
        else:
            made = {cut["part"]: lib.layer(colour.astype(np.float32), alpha.astype(np.float32))}
        for name, layer in made.items():
            if layer is None:
                parts.pop(name, None)
            elif not cut.get("parts") or name in cut["parts"]:
                parts[name] = place(layer.astype(np.float32), anchor, at, scale, rotate, shape)
