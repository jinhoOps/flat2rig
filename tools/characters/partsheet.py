"""Fixed check of a built pack: each part drawn alone at its rig.json place, so a wrong cut is visible.

    python tools/characters/partsheet.py <pack public dir> <out.jpg> [id,id,...]

Look for: an ear or scraps in face_base, side hair in hair_bangs, feathered straight edges, a second crown in
back_hair, holes in the locks, patches in the bare skin.
"""

import json
import os
import sys

from PIL import Image, ImageDraw

IDS = "face_base,hair_bangs,hair_side_L,hair_side_R,back_hair,back_hair_low,jacket_torso,body_inner,ear_R,ear_L"

folder, out = sys.argv[1], sys.argv[2]
rig = json.load(open(folder + "/rig.json", encoding="utf-8"))
parts = {p["id"]: p for p in rig["parts"]}
ids = [i for i in (sys.argv[3] if len(sys.argv) > 3 else IDS).split(",") if i in parts]
W, H = rig["canvasWidth"], rig["canvasHeight"]
tiles = []
for i in ids:
    bounds = parts[i]["bounds"]
    image = Image.open(folder + "/parts/" + os.path.basename(parts[i]["src"])).convert("RGBA")
    layer = Image.new("RGBA", (W, H))
    layer.paste(image.resize((round(bounds["w"]), round(bounds["h"]))), (round(bounds["x"]), round(bounds["y"])))
    tile = Image.new("RGBA", (W, H), (112, 128, 112, 255))
    tile.alpha_composite(layer)
    ImageDraw.Draw(tile).text((8, 8), i, fill="white")
    tiles.append(tile)
cols = min(4, len(tiles))
sheet = Image.new("RGB", (W * cols, H * ((len(tiles) + cols - 1) // cols)))
for k, tile in enumerate(tiles):
    sheet.paste(tile.convert("RGB"), (W * (k % cols), H * (k // cols)))
sheet.save(out, quality=88)
