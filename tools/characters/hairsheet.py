"""Rritteang's hair, all of it cut from the owner's two sheets (hair-hood-front.png, hair-hood-back.png).

Both sheets share the canvas of the delivered head parts, so the head's own turn-and-scale (M, t in char_full) puts
them on the figure at one scale and place. Nothing visible is drawn or recoloured. The computer only
  - cuts: the hood and the white collar pieces off (char_layers), the sheet's cut-off bottom edge ends in strand tips,
  - fills what no one sees at rest: the face-shaped hole of the back sheet with the neck gap below it and the part of
    the head the hood hides, with the hair's own dark shade (behind the face, the neck and the hood).
"""

import numpy as np
from scipy import ndimage

import lib
import recut

LUMA = np.array([0.299, 0.587, 0.114], np.float32)


def fade_bottom(layer, cfg):
    """The sheets end at their bottom edge in the middle of strands: the last rows thin out instead of stopping in a line."""
    b = cfg["bottom"]
    h = layer.shape[0]
    y = np.arange(h, dtype=np.float32)[:, None]
    out = layer.copy()
    out[..., 3] *= (1 - lib.smoothstep(b["level"], b["level"] + b["depth"], y))
    return out


def without_collar(src, cfg):
    """The front sheet's hair without the white collar pieces: they and the outline round them go, the locks that
    cross them stay (a lock is much thicker than the outline)."""
    front, hair = src["front"], src["hair"].copy()
    h, w = hair.shape[:2]
    yy = np.mgrid[0:h, 0:w][0]
    lum = front[..., :3] @ LUMA
    light = (front[..., 3] > 0.02) & (lum > 0.66) & (yy > cfg["collarBelow"])
    label, n = ndimage.label(ndimage.binary_opening(light, iterations=2))
    sizes = ndimage.sum_labels(light, label, np.arange(1, n + 1))
    pieces = np.isin(label, 1 + np.nonzero(sizes > 4000)[0])
    zone = ndimage.binary_dilation(ndimage.binary_fill_holes(ndimage.binary_closing(pieces, iterations=10)), iterations=cfg["collarReach"])
    strands = ndimage.binary_opening((hair[..., 3] > 0.5) & (lum < 0.62), structure=np.ones((3, 3)), iterations=cfg["collarLine"])
    strands = ndimage.binary_dilation(strands, iterations=cfg["collarLine"]) & (hair[..., 3] > 0.02)
    hair[..., 3] *= np.where(zone, ndimage.gaussian_filter(strands.astype(np.float32), 0.7), 1.0)
    return hair


def key_out(rgb, bg="#00FF00", lo=0.04, hi=0.9):
    """Premultiplied-clean RGBA from a picture on one flat key colour (#00FF00, #FF00FF or #0000FF).

    The key strength of a pixel is how far it lies towards the key colour beyond every other channel, so a pixel half
    hair and half background gets half alpha, and the key colour is taken out of its colour (no green rim). Hair that is
    nowhere near the key colour keeps alpha 1 and its own colour.
    """
    rgb = np.asarray(rgb, np.float32)[..., :3]
    key = np.array([int(bg[i:i + 2], 16) for i in (1, 3, 5)], np.float32) / 255
    on = key > 0.5
    s = rgb[..., on].min(-1) - (rgb[..., ~on].max(-1) if (~on).any() else 0)
    raw = 1 - np.clip(s, 0, 1)
    colour = (rgb - (1 - raw)[..., None] * key) / np.maximum(raw, 1e-3)[..., None]
    a = np.where(s <= 0, 1.0, lib.smoothstep(lo, hi, raw)).astype(np.float32)  # a faint tint is background; near full is hair
    return np.concatenate([np.clip(colour, 0, 1), a[..., None]], -1).astype(np.float32)


def key_flat(rgb, bg=None, tol=0.06, band=3):
    """RGBA from a picture on one flat background colour that is not a pure key colour (the owner's pictures: #86B68A).

    The background colour is the median of the picture's corners unless given. Pixels within `tol` of it are background
    (also the pockets between locks); a thin band (`band` px) round them is the soft edge, whose alpha is where the pixel
    lies on the line from the background to the nearest colour beyond the band, so the edge keeps its own colour and
    leaves no halo. Everything else is solid, whatever its colour (mid-tone hair is not far from a green).
    """
    rgb = np.asarray(rgb, np.float32)[..., :3]
    if bg is None:
        c = 40
        bg = np.median(np.concatenate([rgb[:c, :c].reshape(-1, 3), rgb[:c, -c:].reshape(-1, 3), rgb[-c:, :c].reshape(-1, 3)]), 0)
    bg = np.asarray(bg, np.float32)
    away = np.linalg.norm(rgb - bg, axis=-1) > tol
    away = ndimage.binary_opening(away, structure=np.ones((2, 2)))  # lone noise pixels of the background
    dist = ndimage.distance_transform_edt(away)
    inner = dist > band
    near = ndimage.distance_transform_edt(~inner, return_distances=False, return_indices=True)
    ref = rgb[near[0], near[1]]
    axis = ref - bg
    proj = ((rgb - bg) * axis).sum(-1) / np.maximum((axis * axis).sum(-1), 1e-4)
    a = np.where(inner, 1.0, np.where(away, np.clip(proj, 0, 1), 0.0)).astype(np.float32)
    colour = np.where((a[..., None] > 0.05) & ~inner[..., None], (rgb - (1 - a)[..., None] * bg) / np.maximum(a, 0.05)[..., None], rgb)
    return np.concatenate([np.clip(colour, 0, 1), a[..., None]], -1).astype(np.float32)


def whole_transform(cfg):
    """Matrix and offset taking the whole picture onto the figure canvas (v5 = M @ picture + t): level it by the tilt
    measured on its eyes, scale it uniformly, and put its eye-and-glasses centre on v5's. A tilt of 2 degrees or less is
    left alone."""
    th = np.radians(cfg["angle"]) if abs(cfg["angle"]) > cfg.get("minAngle", 2.0) else 0.0
    rot = np.array([[np.cos(th), np.sin(th)], [-np.sin(th), np.cos(th)]])  # the picture's tilt, counter-clockwise on screen
    M = rot.T / cfg["scale"]
    t = np.array(cfg["to"], np.float64) - M @ np.array(cfg["centre"], np.float64)
    return M, t


def hair_of_picture(k, not_hair, cfg):
    """The hair of a keyed whole picture, as a mask: the dark thick colour of the hair (with its thin tips), not the
    outlines of hood and sweater and not the eyes."""
    from scipy import ndimage as nd
    rgb, a = k[..., :3], k[..., 3]
    lum = rgb @ LUMA
    dark = (lum < cfg["dark"]) & (a > 0.5)
    r = cfg["open"]
    yy, xx = np.mgrid[-r:r + 1, -r:r + 1]
    thick = nd.binary_opening(dark, structure=(yy ** 2 + xx ** 2) <= r * r)
    label, n = nd.label(thick)
    area = nd.sum_labels(thick, label, np.arange(1, n + 1))
    eye_hit = nd.sum_labels(not_hair, label, np.arange(1, n + 1)) > 0.2 * area  # a lens or an iris, not a lock
    core = np.isin(label, 1 + np.nonzero((area > cfg["keepArea"]) & ~eye_hit)[0])
    hair = core
    for _ in range(cfg["reach"]):  # the thin tips and the outline of the locks come back, no further than `reach` px
        hair = nd.binary_dilation(hair) & dark
    # The lighter ends and highlights between dark outlines: small closed gaps in the hair are hair.
    closed = nd.binary_closing(np.pad(hair, 30), iterations=cfg["close"])[30:-30, 30:-30] & (a > 0.5)
    filled = nd.binary_fill_holes(closed)
    holes = filled & ~closed
    hl, hn = nd.label(holes)
    harea = nd.sum_labels(holes, hl, np.arange(1, hn + 1))
    # ...but only what is hair-coloured: the pale hood and sweater bits between the locks are not.
    pale = (lum < cfg["paleHair"]) | np.isin(hl, 1 + np.nonzero(harea < cfg["tinyHole"])[0])  # a loop of the hair pin is no gap
    gap = np.isin(hl, 1 + np.nonzero(harea < cfg["holeArea"])[0]) & pale
    return closed | gap


def matte_over_skin(k, mask, face, keep_out, cfg):
    """The bangs fade into the forehead: their ends are hair over skin, drawn as a blend. Where a pixel on the face lies on
    the colour line from the skin to the hair beside it, its share of hair is its alpha and its colour is the hair's own
    (the skin is taken out of it), so the end stays soft and the hair keeps its colour. Pixels that are not on that line
    (lashes, blush, lenses) and the places v5 draws brows and eyes are left alone. Returns (rgb, alpha)."""
    from scipy import ndimage as nd
    rgb = k[..., :3]
    lum = rgb @ LUMA
    solid = face & ~nd.binary_dilation(mask, iterations=40) & (lum > cfg["skinLum"])
    skin = np.median(rgb[solid], axis=0)
    # The hair colour beside each pixel: the local mean of the hair's own pixels (the dark core, not its outline).
    core = nd.binary_erosion(mask, iterations=6) if mask.sum() else mask
    w = nd.gaussian_filter(core.astype(np.float32), 18)
    hair_c = np.stack([nd.gaussian_filter(rgb[..., c] * core, 18) for c in range(3)], -1) / np.maximum(w, 1e-4)[..., None]
    near = nd.distance_transform_edt(~mask, return_distances=False, return_indices=True)
    near_d = nd.distance_transform_edt(~mask)
    h = hair_c[near[0], near[1]]
    axis = h - skin
    alpha = ((rgb - skin) * axis).sum(-1) / np.maximum((axis * axis).sum(-1), 1e-4)
    resid = np.linalg.norm(rgb - skin - alpha[..., None] * axis, axis=-1)
    ok = face & ~mask & ~keep_out & (near_d < cfg["matteReach"]) & (resid < cfg["matteLine"]) & (alpha > cfg["matteMin"]) & (k[..., 3] > 0.5)
    alpha = np.where(ok, np.clip(alpha, 0, 1), 0.0).astype(np.float32)
    alpha = nd.gaussian_filter(alpha, 0.8) * ok
    colour = np.clip((rgb - (1 - alpha)[..., None] * skin) / np.maximum(alpha, 0.05)[..., None], 0, 1)
    return np.where(ok[..., None], colour, h).astype(np.float32), alpha


def whole_hair(cfg, warp, size, P, not_hair, face):
    """The hair of the owner's whole picture on the wide figure canvas. `not_hair` is a mask (figure canvas) of what v5
    draws as eyes, brows and glasses, `face` the one of v5's face."""
    from scipy import ndimage as nd
    pic = lib.load(cfg["picture"])
    k = key_flat(pic[..., :3], cfg.get("bg"))
    lab, n = nd.label(k[..., 3] > 0.1)  # the figure; a watermark in the corner is a speck of its own
    keep = lab == (1 + int(np.argmax(nd.sum_labels(k[..., 3] > 0.1, lab, np.arange(1, n + 1)))))
    k[..., 3] *= nd.binary_dilation(keep, iterations=3)
    M, t = whole_transform(cfg)
    tw = t + [P, 0]
    inv = np.linalg.inv(M)
    to_picture = lambda m: warp(lib.layer(np.ones(m.shape + (3,), np.float32), np.pad(m, ((0, 0), (P, P))).astype(np.float32)) if False else
                                lib.layer(np.ones((m.shape[0], m.shape[1] + 2 * P, 3), np.float32), np.pad(m, ((0, 0), (P, P))).astype(np.float32)),
                                inv, -inv @ tw, pic.shape[:2][::-1])[..., 3] > 0.5
    zone = to_picture(nd.binary_dilation(not_hair, iterations=cfg["eyeReach"]))
    mask = hair_of_picture(k, zone, cfg)
    rgb_m, alpha_m = matte_over_skin(k, mask, to_picture(face), zone, cfg)
    soft = nd.gaussian_filter(nd.binary_dilation(mask, iterations=1).astype(np.float32), 0.8).clip(0, 1)
    out = k.copy()
    out[..., 3] = np.maximum(k[..., 3] * soft, alpha_m)
    out[..., :3] = np.where((alpha_m > k[..., 3] * soft)[..., None], rgb_m, k[..., :3])
    return warp(out, M, tw, size)


def hidden_fill(front, hood, hide, cfg, debug=False, face=None, split=0):
    """The rear hair when the visible hair comes whole from a picture: only what nobody sees at rest, in the hair's own dark
    shade (the median of the darkest 35% of the hair beside it). It lies behind the head, the neck and the top of the body
    (`hide`) and the hood, no further than `inset` from their outer edge, down to canvas row `fillTo`, so a turn or tilt
    that moves the face or the body shows dark hair there and not the background. Returns (rear, fill)."""
    solid = front[..., 3] > 0.5
    yy = np.mgrid[0:solid.shape[0], 0:solid.shape[1]][0]
    union = (solid | hood | hide) & (yy <= cfg["fillTo"] + cfg["inset"])
    union = ndimage.binary_fill_holes(ndimage.binary_closing(np.pad(union, 100), iterations=cfg["closeFill"]))[100:-100, 100:-100]
    mass = ndimage.binary_erosion(np.pad(union, 200), iterations=cfg["inset"])[200:-200, 200:-200]
    # Only where something opaque covers it at rest (face, neck, body, hood, the hair itself): nothing of it is seen unless a
    # turn or a tilt moves the cover away.
    cover = ndimage.binary_erosion(hide | hood | (front[..., 3] > 0.97), iterations=2)
    fill = mass & cover & ~solid & (yy <= cfg["fillTo"])
    # Behind the neck the picture has hair, where its own sweater and hands stood; here the neck is narrower and two small
    # pockets between the chin, the collar and the locks show the background. They are filled the same way.
    pocket = np.zeros_like(fill)
    weight = fill.astype(np.float32)
    if face is not None:
        # within reach of the chin and neck, fading out over `neckFade` px so that no straight or round cut is left
        near = ndimage.distance_transform_edt(~face)
        bottom = np.nonzero(face.any(1))[0].max()
        below = lib.smoothstep(bottom - cfg["neckUp"], bottom - cfg["neckUp"] + 80, yy.astype(np.float32))  # not up at the temples
        pocket = (near < cfg["neckReach"]) & ~(solid | hood | hide | (front[..., 3] > 0.02))
        pocket = ndimage.binary_dilation(pocket, iterations=2) & ~solid & ~hide & (near < cfg["neckReach"])
        weight = np.maximum(weight, pocket * below * (1 - lib.smoothstep(cfg["neckReach"] - cfg["neckFade"], cfg["neckReach"], near)))
        fill = fill | (pocket & (weight > 0.02))
    ring = ndimage.binary_dilation(fill, iterations=60) & solid
    lum = front[..., :3] @ LUMA
    dark = ring & (lum < np.percentile(lum[ring], 35))
    shade = np.median(front[..., :3][dark], axis=0)
    paint = np.ones(front.shape[:2] + (3,), np.float32) * (np.array([1.0, 0.0, 1.0], np.float32) if debug else shade)
    if debug:
        paint[pocket] = [0.0, 1.0, 1.0]  # the pockets that show at rest are cyan
    return lib.layer(paint, ndimage.gaussian_filter(weight, 0.8).clip(0, 1)).astype(np.float32), fill


def frame_layer(img, cfg, size, P):
    """A full-frame sheet drawn in front-ref.png's framing, on the wide figure canvas (width W + 2P).

    No rotation: the sheet is keyed, scaled to the frame (cfg['canvas'], which holds the figure canvas at cfg['offset']) and
    cut to the canvas. `img` is float RGBA (lib.load): a picture on the key colour (no transparency), or one already keyed.
    """
    from PIL import Image
    arr = np.asarray(img, np.float32)
    keyed = key_out(arr[..., :3], cfg["bg"]) if arr[..., 3].min() > 0.99 else arr
    w, h = cfg["canvas"]
    # Scale premultiplied, so the keyed edge does not pick up the colour of what lies beyond it.
    pm = np.concatenate([keyed[..., :3] * keyed[..., 3:], keyed[..., 3:]], -1)
    chans = [np.asarray(Image.fromarray(pm[..., c]).resize((w, h), Image.LANCZOS)) for c in range(4)]
    pm = np.stack(chans, -1).clip(0, 1)
    ox, oy = cfg["offset"]
    W, H = size
    out = np.zeros((H, W, 4), np.float32)
    x0, y0 = ox - P, oy
    xs, ys = max(0, -x0), max(0, -y0)
    xe, ye = min(W, w - x0), min(H, h - y0)
    out[ys:ye, xs:xe] = pm[y0 + ys:y0 + ye, x0 + xs:x0 + xe]
    a = out[..., 3:]
    return np.concatenate([out[..., :3] / np.maximum(a, 1e-3), a], -1).astype(np.float32)


def sheet_hair(src, cfg, warp, M, t, size):
    """The front sheet's hair (no hood, no collar pieces) on the canvas."""
    return warp(fade_bottom(without_collar(src, cfg), cfg), M, t, size)


def rear_hair(src, cfg, warp, M, t, size, debug=False, placed=None, hood=None):
    """The back sheet's hair on the canvas, its hidden parts filled with its own dark shade. Returns (rear, fill).

    `placed` (and `hood`, the hood's mask on the canvas) stand in for the head-canvas sheet when the back sheet is a
    full-frame one that is already on the canvas."""
    if placed is not None:
        hair = placed
    else:
        hair = warp(fade_bottom(src["rear"], cfg), M, t, size)
        hood = warp(lib.layer(np.ones(src["hood_b"].shape + (3,), np.float32), src["hood_b"].astype(np.float32)), M, t, size)[..., 3] > 0.5
    solid = hair[..., 3] > 0.5
    seen = solid | hood
    # What the sheet's hair and hood enclose and show nothing of is the head: the face-shaped hole and the neck gap under
    # it (behind the face and the neck), and what the hood covers. Small gaps between curls are background and stay so.
    holes, n = ndimage.label(ndimage.binary_fill_holes(seen) & ~seen)
    area = ndimage.sum_labels(np.ones_like(holes), holes, np.arange(1, n + 1))
    face = np.isin(holes, 1 + np.nonzero(area > cfg["holeArea"])[0])
    # What the hood covers ends inside the hood's outline, so a turn shows no dome.
    mass = ndimage.binary_erosion(np.pad(seen | face, 200), iterations=cfg["inset"])[200:-200, 200:-200]
    fill = (face | (hood & mass)) & ~solid
    fill = ndimage.binary_dilation(fill, iterations=2) & ~solid & (face | hood | fill)
    # The hair's own dark shade, taken beside the hole.
    if not fill.any():
        return hair.astype(np.float32), fill
    ring = ndimage.binary_dilation(fill, iterations=40) & solid
    lum = hair[..., :3] @ LUMA
    dark = ring & (lum < np.percentile(lum[ring], 35))
    shade = np.median(hair[..., :3][dark], axis=0)
    paint = np.ones(hair.shape[:2] + (3,), np.float32) * (np.array([1.0, 0.0, 1.0], np.float32) if debug else shade)
    base = lib.layer(paint, ndimage.gaussian_filter(fill.astype(np.float32), 0.8).clip(0, 1))
    return lib.over(hair, base).astype(np.float32), fill
