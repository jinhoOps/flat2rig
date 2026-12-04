# Merge a face-crop Ming run into a full-image Ming run: chosen layers come from the crop,
# resampled (premultiplied, LANCZOS) into the full run's working grid at the crop box.
import sys, json, shutil
from pathlib import Path
import numpy as np
from PIL import Image
full, crop, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
box = [int(v) for v in sys.argv[4].split(",")]          # crop box in source px
take = [int(v) for v in sys.argv[5].split(",")]          # layer numbers (same numbering in both prompts)
src_w = int(sys.argv[6])                                  # source image width
out.mkdir(parents=True, exist_ok=True)
run = json.loads((full / "run.json").read_text(encoding="utf-8"))
W, H = run["workingSize"]; s = W / src_w
for f in full.glob("layer_*.png"): shutil.copyfile(f, out / f.name)
shutil.copyfile(full / "input.png", out / "input.png")
x0, y0, x1, y1 = [round(v * s) for v in box]
for n in take:
    a = np.asarray(Image.open(crop / f"layer_{n:02d}.png").convert("RGBA"), np.float32) / 255
    p = np.concatenate([a[..., :3] * a[..., 3:], a[..., 3:]], -1)
    ch = [np.asarray(Image.fromarray(np.ascontiguousarray(p[..., c]), "F").resize((x1 - x0, y1 - y0), Image.LANCZOS)) for c in range(4)]
    p = np.clip(np.stack(ch, -1), 0, 1)
    canvas = np.zeros((H, W, 4), np.float32); canvas[y0:y1, x0:x1] = p
    al = canvas[..., 3:]
    rgb = np.divide(canvas[..., :3], al, out=np.zeros_like(canvas[..., :3]), where=al > 1e-6)
    Image.fromarray((np.clip(np.concatenate([rgb, al], -1), 0, 1) * 255 + .5).astype(np.uint8), "RGBA").save(out / f"layer_{n:02d}.png")
run["mergedFromCrop"] = {"crop": str(crop), "box": box, "layers": take}
(out / "run.json").write_text(json.dumps(run, indent=2, ensure_ascii=False), encoding="utf-8")
print("merged", take, "into", out)
