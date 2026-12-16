"""Make 수땡's sweater hold together when the body or head tilts. Works on a finished pack; nothing visible at rest changes.

  python sweater.py <pack root> <id> --to <new id> [--out <pack root>] [--collar-top 0.287] [--name "..."]

<pack root> holds public/characters/<id>/ and src/characters/<id>/ (a pack as build.py writes it). The new pack is written
to <out>/public/characters/<new id> and <out>/src/characters/<new id>; everything else in it is copied as it is.

What the delivered pieces get wrong when they part (body_inner = torso with its folded collar, arm_R/L, collar_front):
  * collar_front is the collar picture cut by a box, so it carries a flat strip of the torso below its hem line and a
    jagged edge with stray shoulder outline along its top. It is cut on its own hem line (the dark outline, found per
    column) and its top edge is smoothed. All of it lies over body_inner's identical pixels, so rest does not change.
  * the torso ends where the sleeves begin. Where a sleeve covers it fully, the torso is continued under the sleeve by
    reflecting its own ribbing about its edge, so a sleeve that swings away shows knit, not hair or background.
  * the pack names where the collar's top edge is (render.collarTop), so body_inner above it follows the neck and
    below it follows the body.
Only pixels a fully opaque layer covers are filled, so the composite at rest is checked pixel for pixel.
"""

import argparse
import json
import shutil
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

LUMA = np.array([0.299, 0.587, 0.114], np.float32)


class Pack:
    def __init__(self, root, pid):
        self.root, self.pid = Path(root), pid
        self.dir = self.root / "public" / "characters" / pid
        self.rig = json.loads((self.dir / "rig.json").read_text(encoding="utf-8"))
        first = next(p for p in self.rig["parts"] if p["id"] == "body_inner")
        im = Image.open(self.dir / "parts/body_inner.png")
        self.scale = im.size[0] / first["bounds"]["w"]  # texture pixels per rig pixel
        self.size = (round(self.rig["canvasWidth"] * self.scale), round(self.rig["canvasHeight"] * self.scale))

    def part(self, pid):
        return next(p for p in self.rig["parts"] if p["id"] == pid)

    def load(self, pid):
        """A part on the whole texture canvas, straight RGBA in 0..1."""
        w, h = self.size
        im = Image.open(self.dir / "parts" / f"{pid}.png").convert("RGBA")
        b = self.part(pid)["bounds"]
        x, y = round(b["x"] * self.scale), round(b["y"] * self.scale)
        out = np.zeros((h, w, 4), np.float32)
        out[y : y + im.height, x : x + im.width] = np.asarray(im, np.float32) / 255
        return out


def over(top, bottom):
    ta, ba = top[..., 3:], bottom[..., 3:]
    a = ta + ba * (1 - ta)
    rgb = np.divide(top[..., :3] * ta + bottom[..., :3] * ba * (1 - ta), a, out=np.zeros_like(top[..., :3]), where=a > 1e-6)
    return np.concatenate([rgb, a], -1)


def composite(layers):
    out = layers[0]
    for l in layers[1:]:
        out = over(l, out)
    return out


def hem_of(collar, body):
    """Per column, the row of the collar's own hem line (its darkest outline) and the first row below it that is knit again."""
    lum = collar[..., :3] @ LUMA
    solid = collar[..., 3] > 0.5
    h, w = lum.shape
    ys, xs = np.nonzero(solid)
    hem = np.full(w, -1.0)
    for x in range(xs.min(), xs.max() + 1):
        rows = np.nonzero(solid[:, x])[0]
        if not len(rows):
            continue
        col = ndimage.gaussian_filter1d(np.where(solid[:, x], lum[:, x], 1.0), 1.2)
        lo, hi = rows.max() - 140, rows.max() + 1
        lo = max(lo, rows.min())
        at = lo + int(np.argmin(col[lo:hi]))
        # Back to light knit just under the line: that is where the hem ends.
        light = float(np.median(col[at + 8 : at + 16])) if at + 16 < h else 1.0
        level = (col[at] + light) / 2
        end = at
        while end + 1 < hi and col[end + 1] < level:
            end += 1
        hem[x] = end + 1
    return hem, solid


def cut_hem(collar):
    hem, solid = hem_of(collar, None)
    xs = np.nonzero(hem >= 0)[0]
    bottom = np.array([np.nonzero(solid[:, x])[0].max() if solid[:, x].any() else -1 for x in range(len(hem))], float)
    smooth = hem.copy()
    smooth[xs] = ndimage.median_filter(hem[xs], 31, mode="nearest")
    # Only where the picture runs on below its hem (the strip) is anything cut; the rounded ends already stop there.
    # The strip is where the picture ends on the flat line of the box it was cut with.
    flat = bottom >= bottom.max() - 3
    extra = flat & (bottom - smooth > 6) & (hem >= 0)
    extra = ndimage.binary_closing(extra, np.ones(61)) & flat
    rows = np.arange(collar.shape[0], dtype=np.float32)[:, None]
    keep = np.clip(smooth[None, :] + 1 - rows, 0, 1)  # 1 above the hem, a pixel of ramp under it, 0 below
    alpha = np.where(extra[None, :], np.minimum(collar[..., 3], keep), collar[..., 3])
    out = collar.copy()
    out[..., 3] = alpha
    return out


def smooth_top(collar, body_alpha):
    """The collar's top edge, drawn from a skin mask, is a row of steps with shoulder outline stuck at the ends. It becomes a smooth line."""
    solid = collar[..., 3] > 0.5
    h, w = solid.shape
    xs = np.nonzero(solid.any(0))[0]
    top = np.full(w, np.nan)
    for x in xs:
        top[x] = np.nonzero(solid[:, x])[0].min()
    ok = ~np.isnan(top)
    line = top.copy()
    line[ok] = ndimage.median_filter(top[ok], 25, mode="nearest")
    line[ok] = ndimage.gaussian_filter1d(line[ok], 6, mode="nearest")
    rows = np.arange(h, dtype=np.float32)[:, None]
    above = np.clip(rows - (line[None, :] - 1), 0, 1)  # 0 above the line, ramps in over one pixel
    # Only the top edge is smoothed: nothing is added above what the picture has, and the outline's own pixels stay.
    out = collar.copy()
    out[..., 3] = np.where(ok[None, :], collar[..., 3] * above, collar[..., 3])
    return out


def mirror_fill(body, arm, reach):
    """Continue the torso sideways under a sleeve that covers it fully, by reflecting its own ribbing about its edge."""
    h, w = body.shape[:2]
    covered = (arm[..., 3] > 0.998) & (body[..., 3] < 0.01)
    out = body.copy()
    solid = body[..., 3] > 0.5
    for y in np.nonzero(covered.any(1))[0]:
        row = np.nonzero(solid[y])[0]
        if not len(row):
            continue
        for side, edge in (("L", row.min()), ("R", row.max())):
            sign = -1 if side == "L" else 1
            span = np.nonzero(covered[y])[0]
            span = span[(span - edge) * sign > 0]
            span = span[np.abs(span - edge) <= reach]
            if not len(span):
                continue
            skip = 26  # the torso's own edge outline is not copied
            for x in span:
                d = abs(x - edge)
                src = edge - sign * (skip + d)
                if 0 <= src < w and solid[y, src]:
                    out[y, x] = body[y, src]
    return out


def write(pack_from, pack_to_root, new_id, parts, collar_top, name=None):
    """Write the pack under a new id with changed parts, and a rig whose bounds follow."""
    src_dir, to = pack_from.dir, Path(pack_to_root)
    pub = to / "public" / "characters" / new_id
    src = to / "src" / "characters" / new_id
    shutil.rmtree(pub, ignore_errors=True)
    shutil.rmtree(src, ignore_errors=True)
    shutil.copytree(src_dir, pub)
    src.mkdir(parents=True)
    rig = json.loads(json.dumps(pack_from.rig))
    S = pack_from.scale
    for pid, layer in parts.items():
        ys, xs = np.nonzero(layer[..., 3] > 1.5 / 255)
        x0, x1 = max(xs.min() - 2, 0), min(xs.max() + 3, layer.shape[1])
        y0, y1 = max(ys.min() - 2, 0), min(ys.max() + 3, layer.shape[0])
        crop = (layer[y0:y1, x0:x1].clip(0, 1) * 255 + 0.5).astype(np.uint8)
        Image.fromarray(crop, "RGBA").save(pub / "parts" / f"{pid}.png")
        p = next(p for p in rig["parts"] if p["id"] == pid)
        p["bounds"] = {"x": round(x0 / S, 2), "y": round(y0 / S, 2), "w": round((x1 - x0) / S, 2), "h": round((y1 - y0) / S, 2)}
    for p in rig["parts"]:
        p["src"] = p["src"].replace(pack_from.pid, new_id)
    rig["modelName"] = rig.get("modelName", "").replace(pack_from.pid, new_id)
    (pub / "rig.json").write_text(json.dumps(rig, ensure_ascii=False, indent=1), encoding="utf-8")
    pack = json.loads((pack_from.root / "src" / "characters" / pack_from.pid / "pack.json").read_text(encoding="utf-8"))
    pack["id"] = new_id
    pack["assetBase"] = f"./characters/{new_id}"
    if name:
        pack["i18n"]["ko"]["name"] = name
    if collar_top:
        pack["render"]["collarTop"] = collar_top
    (src / "pack.json").write_text(json.dumps(pack, ensure_ascii=False, indent=1), encoding="utf-8")
    return pub


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("id")
    ap.add_argument("--to", required=True, help="new id")
    ap.add_argument("--out", help="pack root to write (default: the same root)")
    ap.add_argument("--name", help="Korean name of the new pack")
    ap.add_argument("--collar-top", type=float, default=0.0)
    ap.add_argument("--reach", type=int, default=150, help="how far under a sleeve the torso is continued, in texture pixels; a rotating arm shows this as a ghost (see torso.py)")
    a = ap.parse_args()
    pack = Pack(a.root, a.id)
    body, collar, arm_r, arm_l = (pack.load(n) for n in ("body_inner", "collar_front", "arm_R", "arm_L"))
    before = composite([body, arm_r, arm_l, collar])

    collar2 = smooth_top(cut_hem(collar), body[..., 3])
    # An arm that reached up under the removed strip is cut where the strip covered it, as at rest only the knit shows there.
    gone = (collar[..., 3] > 0.5) & (collar2[..., 3] < 0.5) & (body[..., 3] > 0.5)
    arm_r, arm_l = (np.concatenate([a[..., :3], a[..., 3:] * ~gone[..., None]], -1) for a in (arm_r, arm_l))
    body2 = mirror_fill(mirror_fill(body, arm_r, a.reach), arm_l, a.reach)
    after = composite([body2, arm_r, arm_l, collar2])

    d = np.abs(after[..., :3] * after[..., 3:] - before[..., :3] * before[..., 3:]).max(-1)
    d = np.maximum(d, np.abs(after[..., 3] - before[..., 3]))
    print(f"rest pixel check: max {d.max() * 255:.1f}/255, {int((d > 2 / 255).sum())} px differ by more than 2")
    lab, n = ndimage.label(ndimage.binary_dilation(d > 2 / 255, iterations=15))
    for sl in ndimage.find_objects(lab):
        print(f"  x {sl[1].start}-{sl[1].stop} y {sl[0].start}-{sl[0].stop}: {int((d[sl] > 2 / 255).sum())} px, max {d[sl].max() * 255:.0f}")
    out = write(pack, a.out or a.root, a.to, {"body_inner": body2, "collar_front": collar2, "arm_R": arm_r, "arm_L": arm_l}, a.collar_top, a.name)
    print("wrote", out)


if __name__ == "__main__":
    main()
