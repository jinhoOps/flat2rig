"""Cuts that must survive a head turn of 30 degrees: whole front locks, a plain crown behind, a closed face
contour, ears of their own and clean skin under the hair. No part ends in a feathered straight line."""

import numpy as np
from scipy import ndimage

import lib
from lib import smoothstep

LUMA = np.array([0.299, 0.587, 0.114], np.float32)


def jagged(xx, yy, level, depth):
    """1 above a row of pointed strand tips that hang `depth` below `level`, 0 below them (2 px soft).
    The tips lean away from the head and differ in width and length, so the edge does not read as a saw."""
    lean = 0.45 * np.where(xx < xx.shape[1] / 2, 1.0, -1.0) * (yy - level)
    u = (xx + lean + 26 * np.sin(yy / 53.0) + 31 * np.sin(xx / 67.0)) / 58.0
    cell = np.floor(u)
    tip = (1 - np.abs((u % 1.0) * 2 - 1)) ** 2.6
    end = level + tip * depth * (0.55 + 0.45 * np.abs(np.sin(cell * 2.3)))
    return 1 - smoothstep(-2, 2, yy - end)


def close_pinholes(layer, size=9):
    """Fill the nicks and pinholes a mask cut leaves inside a lock."""
    a = layer[..., 3]
    closed = ndimage.grey_closing(a, size=(size, size))
    holes = ndimage.binary_fill_holes(a > 0.5) & (a <= 0.5)
    labels, n = ndimage.label(holes)
    if n:
        area = ndimage.sum_labels(holes, labels, np.arange(1, n + 1))
        closed = np.where(np.isin(labels, np.nonzero(area < 900)[0] + 1), 1.0, closed)
    new = closed > a + 0.05
    out = layer.copy()
    out[..., :3][new] = lib.nearest_fill(layer[..., :3], a > 0.7)[new]
    out[..., 3] = np.maximum(a, closed)
    return out


def front_pieces(front, split, xx, yy, eye_y, gap, single):
    """The whole front hair is one piece (hair_bangs) from the crown to below the eye line, so the parting is
    drawn once and the engine's fixed root zone stays high. Only the lower locks are separate, and they start
    well under it. With `single` there are no separate locks at all."""
    bangs = close_pinholes(front)
    if single:
        return bangs, None, None
    bangs[..., 3] *= jagged(xx, yy, eye_y + gap * 0.15, gap * 0.35)
    lower = close_pinholes(front)
    lower[..., 3] *= smoothstep(-2, 2, yy - (eye_y - gap * 0.2))
    right, left = lower.copy(), lower.copy()
    right[..., 3] *= xx < split
    left[..., 3] *= xx >= split
    return bangs, right, left


def plain_crown(rear, front, tone, eye_y, shape):
    """Above the eyes the rear hair is a smooth mid-tone dome, a little inside the front crown: no parting,
    no bright rim, so a turn never shows a second head."""
    H, W = shape
    yy = np.mgrid[0:H, 0:W][0].astype(np.float32)
    solid = front[..., 3] > 0.5
    cols = solid.any(0)
    top = np.where(cols, solid.argmax(0), H).astype(np.float32)
    top = ndimage.grey_closing(top * -1, size=121) * -1  # fill the parting notch
    xs = np.nonzero(cols)[0]
    inner = slice(xs[0], xs[-1] + 1)
    top[inner] = ndimage.gaussian_filter1d(np.minimum(top[inner], ndimage.minimum_filter1d(top[inner], 121)), 30)
    upper = 1 - smoothstep(eye_y - 40, eye_y + 80, yy)
    below = smoothstep(-2, 2, yy - (top[None, :] + 70))
    out = rear.copy()
    lum = ndimage.gaussian_filter(rear[..., :3] @ LUMA, 6)
    flat = np.clip(tone + ((lum - lum[rear[..., 3] > 0.5].mean()) * 0.18)[..., None], 0, 1)
    paint = upper[..., None]
    out[..., :3] = out[..., :3] * (1 - paint) + flat * paint
    dome = ndimage.binary_erosion(ndimage.binary_fill_holes(solid | (rear[..., 3] > 0.5)), iterations=70)
    keep = ndimage.gaussian_filter(dome.astype(np.float32), 1.0) * below
    domed = np.maximum(rear[..., 3], dome) * keep
    edge = jagged(np.mgrid[0:H, 0:W][1].astype(np.float32), yy, eye_y - 40, 110)  # strand tips, no soft band
    out[..., 3] = rear[..., 3] * (1 - edge) + domed * edge
    return out


def face_contour(face, eye_mid, gap, mouth_y, shape):
    """face_base keeps skin, hairline and scalp inside one closed smooth contour; what stands outside it at
    ear height becomes the ear parts."""
    H, W = shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    cx, ey = eye_mid
    rgb, a = face[..., :3], face[..., 3]
    skin = (a > 0.6) & (rgb[..., 0] > rgb[..., 2] - 0.005) & (rgb @ LUMA > 0.6)

    def reach(y, sign):
        row = skin[int(y)] & ((np.arange(W) - cx) * sign > 0)
        xs = np.nonzero(row)[0]
        return np.abs(xs - cx).max() if len(xs) else 0

    def paint_reach(y):
        xs = np.nonzero(a[int(y)] > 0.6)[0]
        return min(cx - xs.min(), xs.max() - cx) if len(xs) else 0

    jaw_y = mouth_y + gap * 0.02
    half_jaw = paint_reach(jaw_y)
    half_eye = min(paint_reach(ey), gap * 1.02)
    half_eye = max(half_eye, half_jaw * 1.04)
    t = np.clip((yy - ey) / (jaw_y - ey), 0, 1)
    half = half_eye - (half_eye - half_jaw) * t ** 1.8
    top = ey - gap * 0.95
    scalp = ((xx - cx) / half_eye) ** 2 + ((yy - ey) / (ey - top)) ** 2 <= 1
    sides = (yy >= ey) & (yy <= jaw_y) & (np.abs(xx - cx) <= half)
    chin = (yy > jaw_y) & (a > 0.5) & (np.abs(xx - cx) <= half_jaw)
    # Above the eyes the drawn hairline and scalp stay as the pass painted them.
    wide = half_eye + (gap * 1.15 - half_eye) * np.clip((ey - yy) / (gap * 0.6), 0, 1)  # no step at eye level
    drawn = (a > 0.5) & (yy < ey) & (np.abs(xx - cx) <= wide) & (yy > ey - gap * 1.3)
    contour = ndimage.binary_opening((scalp & (yy < ey)) | sides | chin | drawn, iterations=6)
    return ndimage.binary_fill_holes(contour), jaw_y


def face_and_ears(face, contour, jaw_y, eye_mid, gap, mouth_y, line, covered, shape):
    """face_base keeps skin, hairline and scalp inside one closed smooth contour; what stands outside it at
    ear height becomes the ear parts."""
    H, W = shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    cx, ey = eye_mid
    rgb, a = face[..., :3], face[..., 3]
    soft = ndimage.gaussian_filter(contour.astype(np.float32), 1.0)

    out = face.copy()
    missing = contour & (a < 0.9)
    out[..., :3][missing] = lib.nearest_fill(rgb, a > 0.9)[missing]
    out[..., 3] = soft
    rim = contour & ~ndimage.binary_erosion(contour, iterations=3) & (yy > ey + gap * 0.15) & (yy < jaw_y + 8)
    edge = ndimage.gaussian_filter((rim & covered).astype(np.float32), 0.8)[..., None] * 0.6
    out[..., :3] = out[..., :3] * (1 - edge) + np.asarray(line, np.float32) * edge

    ears = {}
    ear_top, ear_low = ey - gap * 0.3, mouth_y + gap * 0.02
    for side, sign in (("R", -1), ("L", 1)):
        outside = (a > 0.5) & ~contour & ((xx - cx) * sign > 0) & (yy > ear_top) & (yy < ear_low) \
            & (rgb[..., 0] > rgb[..., 2] - 0.005)
        outside = ndimage.binary_opening(outside, iterations=3)
        labels, n = ndimage.label(outside)
        if not n:
            continue
        sizes = ndimage.sum_labels(outside, labels, np.arange(1, n + 1))
        if sizes.max() < 400:
            continue
        ear = labels == sizes.argmax() + 1
        root = ndimage.binary_dilation(ear, iterations=18) & contour
        part = face.copy()
        part[..., 3] = ndimage.gaussian_filter((ear | root).astype(np.float32), 0.8) * np.maximum(a, root)
        ears[f"ear_{side}"] = part
    return out, ears


def clean_skin(layer, original, hair, chin, gap, shape):
    """Repaint the bare skin of a body layer as one smooth gradient with one clean-edged chin shadow, keeping
    its outline and the lines that were never near a lock (the collarbones)."""
    H, W = shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    rgb, a = layer[..., :3], layer[..., 3]
    lum = rgb @ LUMA
    skin = (a > 0.6) & (rgb[..., 0] >= rgb[..., 2] - 0.01) & (lum > 0.58) & (yy > chin - 40)
    skin = ndimage.binary_opening(skin, iterations=2)
    skin = ndimage.binary_fill_holes(ndimage.binary_closing(skin, iterations=22)) & (a > 0.6)
    labels, n = ndimage.label(skin)
    if not n:
        return layer
    sizes = ndimage.sum_labels(skin, labels, np.arange(1, n + 1))
    skin = labels == sizes.argmax() + 1
    near = ndimage.binary_dilation(hair, iterations=26)
    inner = ndimage.binary_erosion(skin, iterations=7)
    good = inner & ~near & (lum > 0.78)
    if good.sum() < 500:
        return layer
    u, v = (xx - W / 2) / W, (yy - chin) / H
    basis = [np.ones_like(u), u, v, u * u, u * v, v * v, u ** 3, v ** 3, u ** 4]
    A = np.stack([b[good] for b in basis], 1)
    coef = np.linalg.lstsq(A, rgb[good], rcond=None)[0]
    fit = np.clip(sum(b[..., None] * coef[i] for i, b in enumerate(basis)), 0, 1)

    # The shadow the chin casts, as the master draws it; where a lock hid it, its outline is closed smoothly.
    drawn = original[..., :3]
    cast = skin & ~ndimage.binary_dilation(hair, iterations=3) & (yy < chin + gap * 0.75) \
        & (fit @ LUMA - drawn @ LUMA > 0.07) & (drawn[..., 2] > drawn[..., 1] + 0.05)
    cast = ndimage.binary_opening(cast, iterations=3)
    shade = np.zeros(shape, np.float32)
    if cast.sum() > 500:
        tone = np.median(drawn[cast], axis=0)
        closed = ndimage.binary_fill_holes(ndimage.binary_closing(np.pad(cast, 60), iterations=45))[60:-60, 60:-60]
        labels, n = ndimage.label(closed)
        sizes = ndimage.sum_labels(closed, labels, np.arange(1, n + 1))
        closed = labels == sizes.argmax() + 1
        shape_smooth = ndimage.gaussian_filter(closed.astype(np.float32), 9) > 0.5
        shade = ndimage.gaussian_filter(shape_smooth.astype(np.float32), 1.2)
        fit = fit * (1 - shade[..., None]) + tone * shade[..., None]

    low = ndimage.gaussian_filter(lum, 9)
    lines = ndimage.binary_dilation(inner & ~near & (low - lum > 0.07), iterations=2) & ~near \
        & ~ndimage.binary_dilation(shade > 0.01, iterations=14)
    body = (inner & ~lines) | (skin & (lum > 0.9))
    paint = ndimage.gaussian_filter(body.astype(np.float32), 2.0) * skin
    out = layer.copy()
    out[..., :3] = rgb * (1 - paint[..., None]) + fit * paint[..., None]
    return out


def no_specks(layer, hair):
    """Blue hair specks and dark dots left on the sweater and shoulders: replace them with what is around."""
    rgb = layer[..., :3]
    near = ndimage.binary_dilation(hair, iterations=30) & (layer[..., 3] > 0.6)
    calm = np.stack([ndimage.median_filter(rgb[..., i], 21) for i in range(3)], -1)
    blue = (rgb[..., 2] - rgb[..., 0]) - (calm[..., 2] - calm[..., 0]) > 0.035
    dark = calm @ LUMA - rgb @ LUMA > 0.1
    labels, n = ndimage.label(near & dark)
    if n:
        sizes = ndimage.sum_labels(near & dark, labels, np.arange(1, n + 1))
        dark = np.isin(labels, np.nonzero(sizes < 260)[0] + 1)
    speck = ndimage.binary_dilation(near & (blue | dark), iterations=2) & near
    out = layer.copy()
    out[..., :3][speck] = calm[speck]
    return out
