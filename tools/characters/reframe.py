"""Crop/zoom/level a master draft on its own flat background, so framing is exact before a refine pass.

    python tools/characters/reframe.py in.png out.png --scale 1.2 --top -40 [--center 552]
"""

import argparse

from PIL import Image


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--scale", type=float, required=True)
    ap.add_argument("--top", type=float, default=0, help="source y that becomes the top edge (negative adds headroom)")
    ap.add_argument("--center", type=float, help="source x that becomes the middle")
    ap.add_argument("--rotate", type=float, default=0, help="degrees, positive = counter-clockwise; levels tilted eyes before a refine pass")
    a = ap.parse_args()
    im = Image.open(a.src).convert("RGB")
    W, H = im.size
    w, h = W / a.scale, H / a.scale
    cx = a.center if a.center is not None else W / 2
    x0, y0 = cx - w / 2, a.top
    bg = im.getpixel((6, 6))
    pad = int(max(W, H) / 2)
    canvas = Image.new("RGB", (W + 2 * pad, H + 2 * pad), bg)
    canvas.paste(im, (pad, pad))
    if a.rotate:
        # on the padded canvas, so hair near a border is not clipped by the turn
        canvas = canvas.rotate(a.rotate, Image.BICUBIC, fillcolor=bg)
    canvas.crop((round(x0 + pad), round(y0 + pad), round(x0 + w + pad), round(y0 + h + pad))).resize((W, H), Image.LANCZOS).save(a.dst)


if __name__ == "__main__":
    main()
