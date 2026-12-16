"""Open-eye vs smiling-eye numbers of a pack, in canvas px (rig.json space).

    python tools/characters/eye_measure.py <pack dir with rig.json, parts/> [--eyes R,L]
Per side: upper lash line (alpha-weighted mean row of the darkest top edge), sclera top/bottom, open-eye height (upper lash
line -> sclera bottom), the smiling arc's centre line and how far below the lash line it lies (as % of that height).
"""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image

root = Path(sys.argv[1]); rig = json.loads((root / "rig.json").read_text(encoding="utf8"))
parts = {p["id"]: p for p in rig["parts"]}

def rows(pid, thr=40):
    p = parts[pid]; im = np.array(Image.open(root / "parts" / f"{pid}.png").convert("RGBA"))
    a = im[..., 3]; sy = im.shape[0] / p["bounds"]["h"]
    ys = np.where((a > thr).any(1))[0]
    mass = (a.astype(float).sum(1)); mass = mass / mass.sum()
    cy = float((mass * np.arange(len(mass))).sum())
    return dict(top=p["bounds"]["y"] + ys[0] / sy, bot=p["bounds"]["y"] + (ys[-1] + 1) / sy, centre=p["bounds"]["y"] + cy / sy,
                x0=p["bounds"]["x"], x1=p["bounds"]["x"] + p["bounds"]["w"])

out = {}
for s in "RL":
    sc = rows(f"eye_{s}_sclera"); lu = rows(f"eye_{s}_lashes_upper"); cl = rows(f"eye_{s}_closed")
    # the lash line: the mass centre of the upper-lash drawing is the line; its top is the lash tips
    height = sc["bot"] - lu["centre"]
    out[s] = dict(sclera=(round(sc["top"], 1), round(sc["bot"], 1)), lash_line=round(lu["centre"], 1), lash_top=round(lu["top"], 1),
                  open_h=round(height, 1), arc_centre=round(cl["centre"], 1), arc=(round(cl["top"], 1), round(cl["bot"], 1)),
                  arc_below_lash_pct=round((cl["centre"] - lu["centre"]) / height * 100, 1),
                  arc_to_sclera_bottom_pct=round((cl["centre"] - lu["centre"]) / (sc["bot"] - lu["centre"]) * 100, 1))
print(json.dumps(out, ensure_ascii=False, indent=1))
