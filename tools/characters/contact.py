"""Labelled contact sheet of screenshots, composited on a solid background.

    python tools/characters/contact.py --out sheet.png --cell 500 [--cols 5] [--crop x0,y0,x1,y1] a.png b.png ...
"""

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def on_bg(path, bg):
    im = Image.open(path).convert("RGBA")
    base = Image.new("RGBA", im.size, bg + (255,))
    base.alpha_composite(im)
    return base.convert("RGB")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+")
    ap.add_argument("--out", required=True)
    ap.add_argument("--cell", type=int, default=500, help="cell width in px")
    ap.add_argument("--cols", type=int, default=5)
    ap.add_argument("--crop", help="x0,y0,x1,y1 in screenshot px")
    ap.add_argument("--bg", default="112,128,112")
    a = ap.parse_args()
    bg = tuple(int(c) for c in a.bg.split(","))
    ims = []
    for f in a.files:
        im = on_bg(f, bg)
        if a.crop:
            im = im.crop(tuple(int(v) for v in a.crop.split(",")))
        ims.append((Path(f).stem, im.resize((a.cell, round(im.height * a.cell / im.width)), Image.LANCZOS)))
    cols = min(a.cols, len(ims))
    rows = (len(ims) + cols - 1) // cols
    ch = max(i.height for _, i in ims) + 34
    sheet = Image.new("RGB", (cols * a.cell, rows * ch), (255, 255, 255))
    d = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=24)
    for k, (name, im) in enumerate(ims):
        x, y = (k % cols) * a.cell, (k // cols) * ch
        d.text((x + 8, y + 4), name, fill=(0, 0, 0), font=font)
        sheet.paste(im, (x, y + 34))
        d.rectangle([x, y, x + a.cell - 1, y + ch - 1], outline=(200, 200, 200))
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    sheet.save(a.out)


if __name__ == "__main__":
    main()
