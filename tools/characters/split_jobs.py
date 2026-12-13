"""Write the edit jobs that draw the single parts of an approved master (hidden areas painted).

    python tools/characters/split_jobs.py --master final-1_grey.png --out <dir> [--seeds 1,2] [--size 1104x1472]

Then run qwen_edit.py on <dir>/jobs.json. Every returned part must be registered onto the master canvas
(face_refine.py blend --search) and looked at before use.
"""

import argparse
import json
import os
from pathlib import Path

PARTS = ["bald", "body", "rear_hair", "eyes_closed", "mouth_half", "mouth_open"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--master", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--seeds", default="1,2")
    ap.add_argument("--size", default="1104x1472")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    prompts = Path(__file__).resolve().parent / "prompts"
    master = os.path.relpath(Path(a.master).resolve(), out.resolve()).replace("\\", "/")
    size = [int(v) for v in a.size.split("x")]
    jobs = [
        {"out": f"{part}-s{seed}.png", "images": [master], "prompt_file": (prompts / f"part_{part}.txt").as_posix(), "size": size, "seed": int(seed)}
        for part in PARTS
        for seed in a.seeds.split(",")
    ]
    (out / "jobs.json").write_text(json.dumps(jobs, indent=1), encoding="utf-8")
    print(f"{len(jobs)} jobs -> {out / 'jobs.json'}")


if __name__ == "__main__":
    main()
