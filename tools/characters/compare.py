"""Labelled face crops of single capture frames side by side.   python compare.py --out x.png --crop x0,y0,x1,y1 --cell 420 --cols 4 label=path.jpg ..."""
import argparse
from PIL import Image, ImageDraw, ImageFont
ap = argparse.ArgumentParser(); ap.add_argument("--out", required=True); ap.add_argument("--crop", default="750,490,1050,650")
ap.add_argument("--cell", type=int, default=420); ap.add_argument("--cols", type=int, default=4); ap.add_argument("items", nargs="+")
a = ap.parse_args(); box = tuple(int(v) for v in a.crop.split(","))
ims = []
for it in a.items:
    label, path = it.split("=", 1); im = Image.open(path).convert("RGB").crop(box)
    ims.append((label, im.resize((a.cell, round(im.height * a.cell / im.width)), Image.LANCZOS)))
cols = min(a.cols, len(ims)); rows = (len(ims) + cols - 1) // cols; ch = ims[0][1].height + 28
sheet = Image.new("RGB", (cols * a.cell, rows * ch), (255, 255, 255)); d = ImageDraw.Draw(sheet); f = ImageFont.truetype("C:/Windows/Fonts/malgun.ttf", 20)
for n, (label, im) in enumerate(ims):
    x, y = (n % cols) * a.cell, (n // cols) * ch; sheet.paste(im, (x, y + 28)); d.text((x + 6, y + 3), label, fill=(0, 0, 0), font=f)
sheet.save(a.out)
