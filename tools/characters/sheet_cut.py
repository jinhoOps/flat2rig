"""Clean delivered part sheets: drop the corner sparkle and tiny strays, clear the hidden colour under alpha 0.

  python sheet_cut.py <sheet folder> <out folder> [--mark x0,y0,x1,y1]

Alpha is edited, and the hidden colour under alpha 0 is cleared. The only pixels that change colour are the ones a
config names as a blemish (--config, "sheetPatches": {sheet: [x0,y0,x1,y1]}): a stray patch of another part's colour
inside that box is refilled from the cloth round it (smooth interpolation, nothing generated). Outlines stay.
"""

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

import lib

LUMA = np.array([0.299, 0.587, 0.114])


def clean(a, mark, stray=200, floor=8):
    """RGBA uint8 -> the same without faint pixels, specks under `stray` px and anything wholly inside `mark`."""
    a = a.copy()
    seen = a[..., 3] > floor
    label, n = ndimage.label(seen)
    keep = np.zeros(seen.shape, bool)
    for i, sl in enumerate(ndimage.find_objects(label), 1):
        piece = label[sl] == i
        in_mark = sl[1].start >= mark[0] and sl[0].start >= mark[1] and sl[1].stop <= mark[2] and sl[0].stop <= mark[3]
        if piece.sum() >= stray and not in_mark:
            keep[sl] |= piece
    a[~keep] = 0
    return a


def patch(a, box):
    """Refill the mauve pixels (hair colour on lavender cloth: red close to blue, and not as dark as the line) in box.
    Returns the picture and the mask of changed pixels."""
    rgb = a[..., :3].astype(float)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    lum = rgb @ LUMA
    inbox = np.zeros(a.shape[:2], bool)
    x0, y0, x1, y1 = box
    inbox[y0:y1, x0:x1] = True
    stain = inbox & (a[..., 3] > 200) & (lum > 95) & (lum < 185) & (b - r < 28) & (r - g > 12)
    label, n = ndimage.label(ndimage.binary_opening(stain))
    if not n:
        return a, stain
    big = label == 1 + int(np.argmax(ndimage.sum(label > 0, label, range(1, n + 1))))
    # its soft rim too, without stepping onto the outline
    zone = ndimage.binary_dilation(big, iterations=3) & inbox & (a[..., 3] > 200) & (lum > 95) & (b - r < 32)
    cloth = (a[..., 3] > 250) & (b - r > 28) & (lum > 160) & ~zone
    assert (cloth & ndimage.binary_dilation(zone, iterations=2)).any(), f"no cloth beside the blemish in {box}"
    near = ndimage.binary_dilation(zone, iterations=12)
    ys, xs = np.nonzero(near)
    win = (slice(ys.min(), ys.max() + 1), slice(xs.min(), xs.max() + 1))
    filled = lib.harmonic((rgb[win] / 255).astype(np.float64), zone[win], cloth[win])
    out = a.copy()
    out[..., :3][win] = np.where(zone[win][..., None], (filled * 255 + 0.5).astype(np.uint8), out[..., :3][win])
    return out, zone


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--mark", default="1580,2150,1690,2250", help="box of the sparkle watermark")
    ap.add_argument("--config", help="character config with \"sheetPatches\"")
    args = ap.parse_args()
    patches = json.loads(Path(args.config).read_text(encoding="utf-8")).get("sheetPatches", {}) if args.config else {}
    mark = [int(v) for v in args.mark.split(",")]
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for path in sorted(Path(args.src).glob("*.png")):
        a = np.asarray(Image.open(path).convert("RGBA"))
        done = clean(a, mark)
        if path.stem in patches:
            done, zone = patch(done, patches[path.stem])
            ys, xs = np.nonzero(zone)
            print("patched", path.stem, int(zone.sum()), "px, box", [int(v) for v in (xs.min(), ys.min(), xs.max(), ys.max())])
        Image.fromarray(done).save(out / path.name)
        print("cut", path.name)
