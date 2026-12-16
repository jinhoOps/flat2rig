"""Write the layered PSD of a finished pack: one full-canvas layer per part in draw order, as build.py names them.

  python pack_psd.py <pack root> <id> <out.psd>

Part pictures with a resolution of their own (the owner's eyes) are scaled to the canvas the other parts are drawn on.
"""

import json
import subprocess
import sys
from pathlib import Path

from PIL import Image

import build

root, pid, out = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
pack = root / "public" / "characters" / pid
rig = json.loads((pack / "rig.json").read_text(encoding="utf-8"))
body = next(p for p in rig["parts"] if p["id"] == "body_inner")
scale = Image.open(pack / "parts/body_inner.png").size[0] / body["bounds"]["w"]
size = (int(rig["canvasWidth"] * scale), int(rig["canvasHeight"] * scale) + 2)  # the rig is written a pixel short
work = out.parent / f"{pid}-psd"
(work / "layers").mkdir(parents=True, exist_ok=True)
STATES = ("mouth_cavity", "mouth_tongue", "mouth_teeth", "mouth_lip_open", "mouth_pout")
layers = []
for p in rig["parts"]:
    name = p["id"]
    im = Image.open(pack / "parts" / f"{name}.png").convert("RGBA")
    b = p["bounds"]
    want = (round(b["w"] * scale), round(b["h"] * scale))
    if im.size != want:
        im = im.resize(want, Image.LANCZOS)
    canvas = Image.new("RGBA", size)
    canvas.paste(im, (round(b["x"] * scale), round(b["y"] * scale)))
    canvas.save(work / "layers" / f"{name}.png")
    hidden = (name.endswith("_closed") and not name.startswith("mouth")) or name.endswith("_starry") or name in STATES
    label = build.PART_INFO[name][3] if name in build.PART_INFO else name
    layers.append({"name": label, "png": f"layers/{name}.png", "hidden": hidden})
(work / "psd.json").write_text(json.dumps({"width": size[0], "height": size[1], "layers": layers}, ensure_ascii=False), encoding="utf-8")
subprocess.run(["node", str(Path(__file__).with_name("psd.mjs")), "write", str(work / "psd.json"), str(out)], check=True)
