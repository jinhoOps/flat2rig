"""Small image operations for the character pack builder. All images are float32 straight RGBA in 0..1."""

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage, sparse
from scipy.sparse.linalg import spsolve


def load(path, size=None):
    im = Image.open(path).convert("RGBA")
    if size and im.size != size:
        im = im.resize(size, Image.LANCZOS)
    return np.asarray(im, np.float32) / 255.0


def save(path, rgba):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray((np.clip(rgba, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(path)


def empty(shape):
    return np.zeros((shape[0], shape[1], 4), np.float32)


def layer(rgb, alpha):
    return np.dstack([rgb, alpha]).astype(np.float32)


def over(top, bottom):
    """Straight-alpha 'top over bottom'."""
    ta, ba = top[..., 3:], bottom[..., 3:]
    a = ta + ba * (1 - ta)
    rgb = (top[..., :3] * ta + bottom[..., :3] * ba * (1 - ta)) / np.maximum(a, 1e-6)
    return np.concatenate([rgb, a], -1).astype(np.float32)


def composite(layers, shape):
    out = empty(shape)
    for l in layers:
        out = over(l, out)
    return out


def spline(points, closed=False, steps=16):
    """Catmull-Rom through the points."""
    p = [np.array(v, float) for v in points]
    n = len(p)
    if n < 3:
        return [tuple(v) for v in p]
    out = []
    for i in range(n if closed else n - 1):
        p0 = p[(i - 1) % n] if closed or i > 0 else p[0]
        p1, p2 = p[i], p[(i + 1) % n]
        p3 = p[(i + 2) % n] if closed or i + 2 < n else p[-1]
        for k in range(steps):
            t = k / steps
            v = 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3)
            out.append(tuple(v))
    if not closed:
        out.append(tuple(p[-1]))
    return out


def poly_mask(shape, points, smooth=True, offset=(0, 0), ss=4):
    """Anti-aliased coverage of a closed polygon given in source pixels."""
    h, w = shape[:2]
    pts = spline(points, closed=True) if smooth else points
    im = Image.new("L", (w * ss, h * ss), 0)
    ImageDraw.Draw(im).polygon([((x + offset[0]) * ss, (y + offset[1]) * ss) for x, y in pts], fill=255)
    return np.asarray(im.resize((w, h), Image.BOX), np.float32) / 255.0


def stroke_mask(shape, points, widths, offset=(0, 0), ss=4):
    """Anti-aliased tapered stroke along a spline; widths are given at evenly spaced positions."""
    h, w = shape[:2]
    pts = spline(points)
    im = Image.new("L", (w * ss, h * ss), 0)
    d = ImageDraw.Draw(im)
    n = len(pts)
    xs = np.linspace(0, 1, len(widths))
    for i, (x, y) in enumerate(pts):
        r = np.interp(i / max(n - 1, 1), xs, widths) / 2
        cx, cy = (x + offset[0]) * ss, (y + offset[1]) * ss
        d.ellipse([cx - r * ss, cy - r * ss, cx + r * ss, cy + r * ss], fill=255)
    return np.asarray(im.resize((w, h), Image.BOX), np.float32) / 255.0


def ellipse_mask(shape, center, rx, ry, angle=0.0, soft=1.0):
    h, w = shape[:2]
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    x = x + 0.5 - center[0]
    y = y + 0.5 - center[1]
    c, s = np.cos(np.radians(angle)), np.sin(np.radians(angle))
    u, v = x * c + y * s, -x * s + y * c
    d = (np.sqrt((u / rx) ** 2 + (v / ry) ** 2) - 1) * min(rx, ry)
    return np.clip(0.5 - d / soft, 0, 1)


def dilate(mask, r):
    y, x = np.mgrid[-r : r + 1, -r : r + 1]
    return ndimage.grey_dilation(mask, footprint=(x * x + y * y) <= r * r + r)


def erode(mask, r):
    y, x = np.mgrid[-r : r + 1, -r : r + 1]
    return ndimage.grey_erosion(mask, footprint=(x * x + y * y) <= r * r + r)


def harmonic(rgb, unknown, known=None):
    """Fill `unknown` pixels with the smooth (Laplace) interpolation of their known neighbours.

    Neighbours that are neither unknown nor `known` are ignored, so foreign colours do not bleed in.
    """
    out = rgb.copy()
    unknown = unknown.astype(bool)
    if not unknown.any():
        return out
    if known is None:
        known = ~unknown
    known = known & ~unknown
    ys, xs = np.nonzero(unknown)
    h, w = unknown.shape
    index = -np.ones((h, w), np.int64)
    index[ys, xs] = np.arange(len(ys))
    n = len(ys)
    rows, cols, vals = [], [], []
    b = np.zeros((n, rgb.shape[2]))
    diag = np.zeros(n)
    for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        ny, nx = ys + dy, xs + dx
        ok = (ny >= 0) & (ny < h) & (nx >= 0) & (nx < w)
        i = np.arange(n)[ok]
        ny, nx = ny[ok], nx[ok]
        u = unknown[ny, nx]
        diag[i[u]] += 1
        rows.append(i[u])
        cols.append(index[ny[u], nx[u]])
        vals.append(-np.ones(u.sum()))
        k = known[ny, nx]
        diag[i[k]] += 1
        np.add.at(b, i[k], rgb[ny[k], nx[k]])
    # Tiny regularisation keeps islands with no known neighbour solvable.
    diag = diag + 1e-6
    b = b + 1e-6 * rgb[known].mean(0) if known.any() else b
    rows.append(np.arange(n))
    cols.append(np.arange(n))
    vals.append(diag)
    A = sparse.csr_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(n, n))
    sol = spsolve(A, b)
    out[ys, xs] = np.clip(sol.reshape(n, -1), 0, 1)
    return out


def unmix(color, under, strong=0.22, floor=0.012):
    """Layer (F, a) with a*F + (1-a)*under == color. Strong differences become opaque original pixels."""
    diff = np.abs(color - under).max(-1)
    a = np.clip((diff - floor) / (strong - floor), 0, 1)
    # Smallest alpha for which F stays inside 0..1.
    need = np.where(color > under, (color - under) / np.maximum(1 - under, 1e-6), (under - color) / np.maximum(under, 1e-6))
    a = np.maximum(a, np.clip(need.max(-1), 0, 1) * (diff > floor))
    f = (color - (1 - a[..., None]) * under) / np.maximum(a[..., None], 1e-6)
    return layer(np.clip(f, 0, 1), a)


def nearest_fill(rgb, known):
    """Every pixel takes the colour of the nearest known pixel."""
    _, (iy, ix) = ndimage.distance_transform_edt(~known, return_indices=True)
    return rgb[iy, ix]


def split_owned(original, models, region):
    """Split original pixels in `region` between model layers (listed front to back).

    The layer the model shows at a pixel gets the original colour there; layers behind it keep the model's
    own pixels (hidden content); layers in front are empty there.
    """
    w = []
    cover = np.zeros(region.shape, np.float32)
    for m in models:
        vis = m[..., 3] * (1 - cover)
        w.append(vis)
        cover = cover + vis
    w = np.stack(w)
    owner = w.argmax(0)
    sure = (w.max(0) > 0.35) & region
    if sure.any():
        owner = nearest_fill(owner[..., None], sure)[..., 0]
    out = []
    for i, m in enumerate(models):
        l = m.copy()
        l[..., 3] = np.where(owner > i, m[..., 3], 0)  # hidden content behind the owner
        mine = owner == i
        l[mine] = original[mine]
        l[~region] = 0
        out.append(l)
    return out


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def load_fused(d, size):
    return {p.stem: load(p, size) for p in Path(d).glob("*.png")}


def crop_pass(run_dir, box, size):
    """Layers of a tighter Ming run, resampled back to drawing pixels (full canvas)."""
    x0, y0, x1, y1 = box
    out = []
    for p in sorted(Path(run_dir).glob("layer_*.png"))[1:]:
        full = empty((size[1], size[0]))
        a = load(p)
        premul = a.copy()
        premul[..., :3] *= premul[..., 3:]
        small = np.stack(
            [np.asarray(Image.fromarray(np.ascontiguousarray(premul[..., c]), "F").resize((x1 - x0, y1 - y0), Image.LANCZOS)) for c in range(4)],
            -1,
        ).clip(0, 1)
        small[..., :3] = np.divide(small[..., :3], small[..., 3:], out=np.zeros_like(small[..., :3]), where=small[..., 3:] > 1e-4).clip(0, 1)
        full[y0:y1, x0:x1] = small
        out.append(full)
    return out


def part_line_x(points, ys):
    p = np.array(points, float)
    return np.interp(ys, p[:, 1], p[:, 0])


def soften_hidden(layer_, visible, sigma=4):
    """Blur the model-painted (hidden) pixels of a layer; drawn pixels stay."""
    premul = layer_[..., :3] * layer_[..., 3:]
    b = ndimage.gaussian_filter(premul, (sigma, sigma, 0))
    wa = ndimage.gaussian_filter(layer_[..., 3], sigma)
    b = b / np.maximum(wa[..., None], 1e-4)
    far = smoothstep(1, 8, ndimage.distance_transform_edt(~visible))[..., None]
    out = layer_.copy()
    out[..., :3] = layer_[..., :3] * (1 - far) + b.clip(0, 1) * far
    return out
