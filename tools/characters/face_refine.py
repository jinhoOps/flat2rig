"""Second pass on the face at higher resolution, blended back into the master.

    face_refine.py crop  master.png crop.png --box x0,y0,x1,y1 --size 1104
    face_refine.py register master.png part.png out.png --box x0,y0,x1,y1   (whole redrawn part onto the master canvas)
    face_refine.py blend master.png edited.png out.png --box x0,y0,x1,y1 (--ellipse cx,cy,rx,ry | --poly x,y;x,y;...) [--match] [--search]

Only the ellipses (master pixels) are taken from the edit, feathered; a small scale/shift search registers the edit first.
"""

import argparse

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def nums(s):
    return [float(v) for v in s.split(",")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["crop", "blend", "register"])
    ap.add_argument("files", nargs="+")
    ap.add_argument("--box", type=nums, help="crop/blend: the region the edit was made from; register: the region both pictures share")
    ap.add_argument("--size", type=int, default=1104)
    ap.add_argument("--ellipse", type=nums, action="append", default=[])
    ap.add_argument("--poly", action="append", default=[], help="x,y;x,y;... region to take from the edit")
    ap.add_argument("--feather", type=float, default=7)
    ap.add_argument("--search", action="store_true", help="wide scale/shift search first, for edits the model moved")
    ap.add_argument("--match", action="store_true", help="colour-match the patch to the master around the seam")
    a = ap.parse_args()
    master = Image.open(a.files[0]).convert("RGB")
    box = [int(v) for v in a.box] if a.box else [0, 0, *master.size]
    if a.mode == "register":
        # Put a whole redrawn part onto the master canvas, matching on the pixels inside --box only.
        edit = Image.open(a.files[1]).convert("RGB").resize(master.size, Image.LANCZOS)
        k = 4
        sw, sh = master.width // k, master.height // k
        inner = tuple(v // k for v in box)
        ref = np.asarray(master.convert("L").resize((sw, sh), Image.BOX), np.float32)[inner[1]:inner[3], inner[0]:inner[2]]
        small = edit.convert("L").resize((sw, sh), Image.BOX)

        def move(im, p, unit):
            s, dx, dy = p
            W, H = im.size
            return im.transform((W, H), Image.AFFINE, (1 / s, 0, W / 2 - (W / 2 + dx / unit) / s, 0, 1 / s, H / 2 - (H / 2 + dy / unit) / s), Image.BICUBIC)

        def err(p):
            g = np.asarray(move(small, p, k), np.float32)[inner[1]:inner[3], inner[0]:inner[2]]
            return float(np.minimum(np.abs(g - ref), 60).mean())

        best = min([(s, float(dx), float(dy)) for s in (1 + 0.02 * i for i in range(-6, 7)) for dx in range(-48, 49, 8) for dy in range(-64, 65, 8)], key=err)
        score = err(best)
        for ds, step in ((0.008, 4), (0.003, 2), (0.001, 1)):
            improved = True
            while improved:
                improved = False
                for delta in ((ds, 0, 0), (-ds, 0, 0), (0, step, 0), (0, -step, 0), (0, 0, step), (0, 0, -step)):
                    cand = tuple(x + y for x, y in zip(best, delta))
                    e = err(cand)
                    if e < score - 1e-3:
                        best, score, improved = cand, e, True
        move(edit, best, 1).save(a.files[2])
        print(f"registered scale {best[0]:.4f} shift {best[1]:.1f},{best[2]:.1f} residual {score:.1f}")
        return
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
    for poly in a.poly:
        d.polygon([(x - box[0], y - box[1]) for x, y in (map(float, pt.split(",")) for pt in poly.split(";"))], fill=255)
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
    if a.search:
        # Coarse grid at quarter size for edits the model zoomed or moved; refined below.
        sw, sh = w // 4, h // 4
        small_ref = np.asarray(base.convert("L").resize((sw, sh), Image.BOX), np.float32)
        keep = np.asarray(Image.fromarray(outside.astype(np.uint8) * 255).resize((sw, sh), Image.NEAREST)) > 0
        small = edit.convert("L").resize((sw, sh), Image.BOX)

        def coarse(p):
            s, dx, dy = p
            g = small.transform((sw, sh), Image.AFFINE, (1 / s, 0, sw / 2 - (sw / 2 + dx / 4) / s, 0, 1 / s, sh / 2 - (sh / 2 + dy / 4) / s), Image.BILINEAR)
            return float(np.minimum(np.abs(np.asarray(g, np.float32) - small_ref), 60)[keep].mean())

        grid = [(float(s), float(dx), float(dy)) for s in np.arange(0.8, 1.26, 0.025) for dx in range(-96, 97, 12) for dy in range(-144, 145, 12)]
        best = min(grid, key=coarse)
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
    patch = warped(*best)
    if a.match:
        # Remove the tone step at the seam: shift the patch by the mean difference in a ring around the ellipses.
        ring = np.asarray(mask.filter(ImageFilter.GaussianBlur(a.feather * 2)), np.float32)
        ring = (ring > 4) & (ring < 90)
        e, b = np.asarray(patch, np.float32), np.asarray(base, np.float32)
        patch = Image.fromarray((e + np.median((b - e)[ring], axis=0)).round().clip(0, 255).astype(np.uint8))
    out = master.copy()
    out.paste(Image.composite(patch, base, mask.filter(ImageFilter.GaussianBlur(a.feather))), box[:2])
    out.save(a.files[2])
    print(f"registered scale {best[0]:.4f} shift {best[1]:.1f},{best[2]:.1f} residual {score:.1f}")


if __name__ == "__main__":
    main()
