"""Clean delivered part sheets: drop the corner sparkle and tiny strays, clear the hidden colour under alpha 0.

  python sheet_cut.py <sheet folder> <out folder> [--mark x0,y0,x1,y1]

Only alpha is edited, and the hidden colour under alpha 0 is cleared; every pixel that stays keeps its colour. No
piece is painted or redrawn.
"""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage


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


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--mark", default="1580,2150,1690,2250", help="box of the sparkle watermark")
    args = ap.parse_args()
    mark = [int(v) for v in args.mark.split(",")]
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for path in sorted(Path(args.src).glob("*.png")):
        a = np.asarray(Image.open(path).convert("RGBA"))
        Image.fromarray(clean(a, mark)).save(out / path.name)
        print("cut", path.name)
