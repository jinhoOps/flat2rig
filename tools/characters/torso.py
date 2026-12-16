"""Take the continued-under-the-sleeves knit back out of a sweater.py pack, for arms that rotate.

  python torso.py <pack root> <id> --from <pack root> <id before sweater.py> --to <new id> --out <pack root>

sweater.py's mirror fill paints a sleeve-shaped patch of knit beside the torso. Once ParamArmL/R turns an arm,
that patch shows as a second, grey arm. The pack from before that step already holds the whole torso (its side
outline and the skirt's edge), so its body_inner is taken over; every other part stays as it is.
The one place that does need knit behind the sleeve is the armpit, right under the collar, where the joint would
open: a short web there, tapering to nothing (--armpit 0 0 to leave it out).
Refuses unless the two body_inner pictures agree wherever the earlier one has anything, and checks the rest pose.
"""

import argparse
import json

import numpy as np
from PIL import Image

from sweater import Pack, composite, write


def armpit(body, arm, collar, side, width, depth):
    """Web of knit beside the torso, `width` texture px wide at the collar's lower edge and nothing `depth` rows down.

    `side` is +1 for the arm on the right of the picture, -1 for the left. Only pixels the arm covers fully are
    taken; the knit is the torso's own, reflected about its edge, past its outline.
    """
    out, solid = body.copy(), body[..., 3] > 0.5
    skip = 14
    columns = np.arange(body.shape[1])
    mine = columns[(columns - np.nonzero(solid)[1].mean()) * side > 0]
    # The collar's lower edge where the sleeve meets it: its lowest row over the outer part of the collar.
    ys, xs = np.nonzero(collar[..., 3] > 0.5)
    outer = (xs - xs.mean()) * side > 0.35 * (xs.max() - xs.min())
    top = int(np.percentile(ys[outer], 98))
    for y in range(top - 8, top + depth):
        row = mine[solid[y, mine]]
        if not len(row):
            continue
        edge = row.max() if side > 0 else row.min()
        wide = round(width * min(1.0, 1 - (y - top) / depth))
        for d in range(1, wide + 1):
            x, src = edge + side * d, edge - side * (skip + d)
            if arm[y, x, 3] > 0.998 and body[y, x, 3] < 0.01 and solid[y, src]:
                out[y, x] = body[y, src]
    return out


def premultiplied(x):
    return np.concatenate([x[..., :3] * x[..., 3:], x[..., 3:]], -1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("id")
    ap.add_argument("--from", dest="donor", nargs=2, required=True, metavar=("ROOT", "ID"))
    ap.add_argument("--to", required=True, help="new id")
    ap.add_argument("--out", required=True, help="pack root to write")
    ap.add_argument("--name", help="Korean name of the new pack")
    ap.add_argument("--armpit", type=int, nargs=2, default=(40, 110), metavar=("WIDTH", "DEPTH"), help="texture pixels")
    a = ap.parse_args()
    pack, donor = Pack(a.root, a.id), Pack(*a.donor)
    body, donor_body = pack.load("body_inner"), donor.load("body_inner")
    has = donor_body[..., 3] >= 0.01  # sweater.py filled only where the torso had less
    if pack.size != donor.size or np.abs(body - donor_body).max(-1)[has].max() > 1.5 / 255:
        raise SystemExit("the donor's body_inner is not this pack's torso")
    arm_r, arm_l, collar = (pack.load(n) for n in ("arm_R", "arm_L", "collar_front"))
    new = donor_body
    if min(a.armpit) > 0:
        new = armpit(armpit(new, arm_l, collar, 1, *a.armpit), arm_r, collar, -1, *a.armpit)
    web = int(((new[..., 3] >= 0.01) & ~has).sum())
    print(f"removed {int(((body[..., 3] >= 0.01) & ~has).sum())} texture px of fill, armpit web {web} px")
    rest = [composite([b, arm_r, arm_l, collar]) for b in (body, new)]
    d = np.abs(premultiplied(rest[0]) - premultiplied(rest[1])).max(-1)
    print(f"rest pixel check: max {d.max() * 255:.1f}/255, {int((d > 2 / 255).sum())} px differ by more than 2")
    out = write(pack, a.out, a.to, {"body_inner": new}, 0, a.name)
    keep_box(pack, out, "body_inner", new)
    print("wrote", out)


def keep_box(pack, out, pid, layer):
    """Keep the part's old bounds: the engine lays its meshes out from them, so a tighter crop would move the rest pose."""
    b, s = pack.part(pid)["bounds"], pack.scale
    w, h = Image.open(pack.dir / "parts" / f"{pid}.png").size
    x, y = round(b["x"] * s), round(b["y"] * s)
    crop = (layer[y : y + h, x : x + w].clip(0, 1) * 255 + 0.5).astype(np.uint8)
    Image.fromarray(crop, "RGBA").save(out / "parts" / f"{pid}.png")
    rig = json.loads((out / "rig.json").read_text(encoding="utf-8"))
    next(p for p in rig["parts"] if p["id"] == pid)["bounds"] = b
    (out / "rig.json").write_text(json.dumps(rig, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
