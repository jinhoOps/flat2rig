"""Take the continued-under-the-sleeves knit back out of a sweater.py pack, for arms that rotate.

  python torso.py <pack root> <id> --from <pack root> <id before sweater.py> --to <new id> --out <pack root>

sweater.py's mirror fill paints a sleeve-shaped patch of knit beside the torso. Once ParamArmL/R turns an arm,
that patch shows as a second, grey arm. The pack from before that step already holds the whole torso (its side
outline and the skirt's edge), so its body_inner is copied over unchanged; every other part stays as it is.
Refuses unless the two body_inner pictures agree wherever the earlier one has anything, and checks the rest pose.
"""

import argparse

import numpy as np

from sweater import Pack, composite, write


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("id")
    ap.add_argument("--from", dest="donor", nargs=2, required=True, metavar=("ROOT", "ID"))
    ap.add_argument("--to", required=True, help="new id")
    ap.add_argument("--out", required=True, help="pack root to write")
    ap.add_argument("--name", help="Korean name of the new pack")
    a = ap.parse_args()
    pack, donor = Pack(a.root, a.id), Pack(*a.donor)
    body, donor_body = pack.load("body_inner"), donor.load("body_inner")
    has = donor_body[..., 3] >= 0.01  # sweater.py filled only where the torso had less
    if pack.size != donor.size or np.abs(body - donor_body).max(-1)[has].max() > 1.5 / 255:
        raise SystemExit("the donor's body_inner is not this pack's torso")
    print(f"removed {int(((body[..., 3] >= 0.01) & ~has).sum())} texture px of fill")
    arms = [pack.load(n) for n in ("arm_R", "arm_L", "collar_front")]
    d = np.abs(premultiplied(composite([body, *arms])) - premultiplied(composite([donor_body, *arms]))).max(-1)
    print(f"rest pixel check: max {d.max() * 255:.1f}/255, {int((d > 2 / 255).sum())} px differ by more than 2")
    print("wrote", write(pack, a.out, a.to, {"body_inner": donor_body}, 0, a.name))


def premultiplied(x):
    return np.concatenate([x[..., :3] * x[..., 3:], x[..., 3:]], -1)


if __name__ == "__main__":
    main()
