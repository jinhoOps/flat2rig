# Contact sheet of Ming layer outputs on a checkerboard: input | composite | layer_01..N.
import sys, json
from pathlib import Path
from PIL import Image, ImageDraw
d = Path(sys.argv[1]); out = Path(sys.argv[2]); cell = int(sys.argv[3]) if len(sys.argv) > 3 else 256
run = json.loads((d / "run.json").read_text(encoding="utf-8"))
labels = ["input", "composite"] + [l.split(":", 1)[1].strip().split(".")[0] for l in run["prompt"].splitlines() if l.strip().startswith("Layer ")]
files = [d / "input.png"] + sorted(d.glob("layer_*.png"))
w, h = Image.open(files[1]).size
cw, ch = cell, round(cell * h / w)
cols = 5; rows = (len(files) + cols - 1) // cols
sheet = Image.new("RGB", (cols * cw, rows * (ch + 18)), (255, 255, 255))
chk = Image.new("RGB", (cw, ch))
dr = ImageDraw.Draw(chk)
for y in range(0, ch, 12):
    for x in range(0, cw, 12):
        dr.rectangle([x, y, x + 11, y + 11], fill=(200, 200, 200) if (x // 12 + y // 12) % 2 else (240, 240, 240))
for i, f in enumerate(files):
    im = Image.open(f).convert("RGBA").resize((cw, ch), Image.LANCZOS)
    tile = chk.copy(); tile.paste(im, (0, 0), im)
    x, y = (i % cols) * cw, (i // cols) * (ch + 18)
    sheet.paste(tile, (x, y + 18))
    ImageDraw.Draw(sheet).text((x + 3, y + 3), f"{i-1 if i>1 else ''} {labels[i] if i < len(labels) else f.name}", fill=(0, 0, 0))
sheet.save(out)
print(out, sheet.size)
