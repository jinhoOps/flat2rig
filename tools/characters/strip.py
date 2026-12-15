"""Face strip of a lid.mjs capture: every frame k0..k1 cropped around the eyes, labelled with the frame number.

    python tools/characters/strip.py --dir <out>/f30 --k0 25 --k1 60 --out strip.png [--crop 360,230,540,330 (1x px)] [--scale 3] [--cols 9] [--cell 200] [--step 1]
"""
import argparse
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ap = argparse.ArgumentParser()
ap.add_argument("--dir", required=True)
ap.add_argument("--k0", type=int, default=0)
ap.add_argument("--k1", type=int, required=True)
ap.add_argument("--step", type=int, default=1)
ap.add_argument("--out", required=True)
ap.add_argument("--crop", default="375,245,525,325")
ap.add_argument("--scale", type=float, default=3)
ap.add_argument("--cols", type=int, default=8)
ap.add_argument("--cell", type=int, default=240)
ap.add_argument("--t0", type=int, default=0, help="frame number that is t=0 in the labels")
a = ap.parse_args()
box = tuple(int(float(v) * a.scale) for v in a.crop.split(","))
ims = []
for k in range(a.k0, a.k1 + 1, a.step):
    im = Image.open(Path(a.dir) / f"{k:04d}.jpg").convert("RGB").crop(box)
    ims.append((k, im.resize((a.cell, round(im.height * a.cell / im.width)), Image.LANCZOS)))
cols = min(a.cols, len(ims)); rows = (len(ims) + cols - 1) // cols
ch = ims[0][1].height + 24
sheet = Image.new("RGB", (cols * a.cell, rows * ch), (255, 255, 255))
d = ImageDraw.Draw(sheet); f = ImageFont.load_default(size=18)
for n, (k, im) in enumerate(ims):
    x, y = (n % cols) * a.cell, (n // cols) * ch
    sheet.paste(im, (x, y + 24)); d.text((x + 4, y + 2), f"f{k - a.t0}  {(k - a.t0) * 1000 / 30:.0f}ms", fill=(0, 0, 0), font=f)
    d.rectangle((x, y + 24, x + a.cell - 1, y + ch - 1), outline=(200, 200, 200))
sheet.save(a.out)
