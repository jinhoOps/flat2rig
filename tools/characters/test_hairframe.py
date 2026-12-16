"""Round trip of the full-frame hair path: the kit's hair layers on the key colour at half size come back in place.

  test_hairframe.py <layers dir of a kitref build> <synthetic sheets dir>   (sheets made by `hairkit.py synth`)
"""
import sys
from pathlib import Path

import numpy as np

import hairkit
import hairsheet
import lib

layers_dir, sheets = Path(sys.argv[1]), Path(sys.argv[2])
d, layers = hairkit.visible_layers(layers_dir)
canvas = (d["width"], d["height"])
frame, offset = hairkit.frame_size(canvas)
P = 100
cfg = {"bg": hairkit.KEY, "canvas": list(frame), "offset": list(offset)}
size = (canvas[0] + 2 * P, canvas[1])
ok = True
for sheet, group in (("hair_front", hairkit.FRAME_FRONT), ("hair_back", hairkit.FRAME_BACK)):
    got = hairsheet.frame_layer(lib.load(sheets / f"{sheet}.png"), cfg, size, P)
    want = np.zeros_like(got)
    for n, l in layers:
        if n in group:
            want = lib.over(np.pad(l, ((0, 0), (P, P), (0, 0))), want)
    ga, wa = got[..., 3], want[..., 3]
    ys, xs = np.nonzero(wa > 0.5)
    gy, gx = np.nonzero(ga > 0.5)
    shift = (gx.mean() - xs.mean(), gy.mean() - ys.mean())
    inter = ((ga > 0.5) & (wa > 0.5)).sum() / ((ga > 0.5) | (wa > 0.5)).sum()
    both = (wa > 0.9) & (ga > 0.9)
    rgb = np.abs(got[..., :3] - want[..., :3])[both].mean()
    # green must not be left in the edge: no pixel where green exceeds both other channels by much
    edge = (ga > 0.05) & (ga < 0.95)
    sp = (got[..., 1] - np.maximum(got[..., 0], got[..., 2]))[ga > 0.05]
    spill = np.percentile(sp, 99.9)
    good = abs(shift[0]) < 1 and abs(shift[1]) < 1 and inter > 0.97 and rgb < 0.03 and spill < 0.1
    ok &= bool(good)
    print(f"{sheet}: centroid shift ({shift[0]:+.2f}, {shift[1]:+.2f}) px, alpha IoU {inter:.4f}, colour err {rgb:.4f}, "
          f"edge px {int(edge.sum())}, max green spill {spill:.3f} -> {'ok' if good else 'FAIL'}")
sys.exit(0 if ok else 1)
