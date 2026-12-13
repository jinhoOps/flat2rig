"""Second pass on the face at higher resolution, blended back into the master.

    face_refine.py crop  master.png crop.png --box x0,y0,x1,y1 --size 1104
    face_refine.py blend master.png edited.png out.png --box x0,y0,x1,y1 --ellipse cx,cy,rx,ry [--ellipse ...]

Only the ellipses (master pixels) are taken from the edit, feathered; a small scale/shift search registers the edit first.
"""

import argparse

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def nums(s):
    return [float(v) for v in s.split(",")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["crop", "blend"])
    ap.add_argument("files", nargs="+")
    ap.add_argument("--box", type=nums, required=True)
    ap.add_argument("--size", type=int, default=1104)
    ap.add_argument("--ellipse", type=nums, action="append", default=[])
    ap.add_argument("--feather", type=float, default=7)
    a = ap.parse_args()
    master = Image.open(a.files[0]).convert("RGB")
    box = [int(v) for v in a.box]
    w, h = box[2] - box[0], box[3] - box[1]
    if a.mode == "crop":
        master.crop(box).resize((a.size, round(a.size * h / w)), Image.LANCZOS).save(a.files[1])
        return
    base = master.crop(box)
    edit = Image.open(a.files[1]).convert("RGB")
    mask = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(mask)
    for cx, cy, rx, ry in a.ellipse:
        d.ellipse([cx - rx - box[0], cy - ry - box[1], cx + rx - box[0], cy + ry - box[1]], fill=255)
    outside = np.asarray(mask.filter(ImageFilter.GaussianBlur(a.feather * 2)), np.float32) < 2
    ref = np.asarray(base.convert("L"), np.float32)

    def warped(s, dx, dy):
        # Scale about the crop centre, then shift.
        return edit.resize((w, h), Image.LANCZOS).transform(
            (w, h), Image.AFFINE, (1 / s, 0, w / 2 - (w / 2 + dx) / s, 0, 1 / s, h / 2 - (h / 2 + dy) / s), Image.BICUBIC)

    def error(p):
        g = np.asarray(warped(*p).convert("L"), np.float32)
        diff = np.abs(g - ref)[8:-8, 8:-8][outside[8:-8, 8:-8]]
        return float(np.minimum(diff, 60).mean())

    best = (1.0, 0.0, 0.0)
    score = error(best)
    for ds, step in ((0.01, 4), (0.004, 1.5), (0.0015, 0.5)):
        improved = True
        while improved:
            improved = False
            for delta in ((ds, 0, 0), (-ds, 0, 0), (0, step, 0), (0, -step, 0), (0, 0, step), (0, 0, -step)):
                cand = tuple(x + y for x, y in zip(best, delta))
                e = error(cand)
                if e < score - 1e-3:
                    best, score, improved = cand, e, True
    out = master.copy()
    out.paste(Image.composite(warped(*best), base, mask.filter(ImageFilter.GaussianBlur(a.feather))), box[:2])
    out.save(a.files[2])
    print(f"registered scale {best[0]:.4f} shift {best[1]:.1f},{best[2]:.1f} residual {score:.1f}")


if __name__ == "__main__":
    main()
