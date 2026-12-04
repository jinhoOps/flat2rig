"""V3: decompose one illustration into RGBA layers with Ming-Image-0.2-Design-Layer through a local ComfyUI server.

The server must already be running (artifacts/ming/start_comfy.sh). The graph is the stock ComfyUI Ming layer
workflow (TextEncodeMingImageEdit -> KSampler on EmptyQwenImageLayeredLatentImage -> LatentCutToBatch -> VAEDecode),
the same nodes as the StudioYebisu FineQuant rigging workflow.

Outputs in --out:
  input.png         the RGB image given to the model (transparent pixels composited on --matte)
  layer_00.png      the model's composite frame
  layer_01.png ...  RGBA layers, front (1) to back (N), at the model's working size
  run.json          settings, prompt, timings, nvidia-smi peak memory
"""

import argparse
import json
import shutil
import subprocess
import threading
import time
import urllib.request
import uuid
from pathlib import Path

from PIL import Image


def post(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.load(r)


def get(url):
    with urllib.request.urlopen(url) as r:
        return json.load(r)


def working_size(w, h, area, multiple=16):
    scale = (area / (w * h)) ** 0.5
    return max(multiple, round(w * scale / multiple) * multiple), max(multiple, round(h * scale / multiple) * multiple)


class VramSampler(threading.Thread):
    def __init__(self):
        super().__init__(daemon=True)
        self.peak = 0
        self.baseline = None
        self.stop = False

    def run(self):
        while not self.stop:
            try:
                out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                                     capture_output=True, text=True, timeout=5).stdout.strip().splitlines()[0]
                used = int(out)
                if self.baseline is None:
                    self.baseline = used
                self.peak = max(self.peak, used)
            except Exception:
                pass
            time.sleep(0.5)


def graph(image_name, prompt, w, h, layers, seed, steps, cfg, dit, te, vae, prefix):
    return {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": dit, "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": te, "type": "lumina2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": vae}},
        "4": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "5": {"class_type": "ImageScale", "inputs": {"image": ["4", 0], "upscale_method": "lanczos", "width": w, "height": h, "crop": "disabled"}},
        "6": {"class_type": "ModelSamplingFlux", "inputs": {"model": ["1", 0], "max_shift": 1.15, "base_shift": 0.5, "width": w, "height": h}},
        "7": {"class_type": "TextEncodeMingImageEdit", "inputs": {"clip": ["2", 0], "vae": ["3", 0], "prompt": prompt, "images.image_1": ["5", 0]}},
        "8": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["7", 0]}},
        "9": {"class_type": "EmptyQwenImageLayeredLatentImage", "inputs": {"width": w, "height": h, "layers": layers, "batch_size": 1}},
        "10": {"class_type": "KSampler", "inputs": {"model": ["6", 0], "positive": ["7", 0], "negative": ["8", 0], "latent_image": ["9", 0],
                                                     "seed": seed, "steps": steps, "cfg": cfg, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}},
        "11": {"class_type": "LatentCutToBatch", "inputs": {"samples": ["10", 0], "dim": "t", "slice_size": 1}},
        "12": {"class_type": "VAEDecode", "inputs": {"samples": ["11", 0], "vae": ["3", 0]}},
        "13": {"class_type": "SaveImage", "inputs": {"images": ["12", 0], "filename_prefix": prefix}},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=True)
    ap.add_argument("--prompt-file", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--comfy", default="http://127.0.0.1:8188")
    ap.add_argument("--comfy-dir", default="artifacts/ming", help="ComfyUI --base-directory (has input/ and output/)")
    ap.add_argument("--area", type=int, default=1024 * 1024, help="working pixel area; size keeps the aspect ratio, multiples of 16")
    ap.add_argument("--size", default=None, help="explicit WxH, overrides --area")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--steps", type=int, default=12)
    ap.add_argument("--cfg", type=float, default=2.0)
    ap.add_argument("--matte", default="255,255,255")
    ap.add_argument("--dit", default="ming_image_0.2_design_layer_yebisu_w4a8_mix.safetensors")
    ap.add_argument("--te", default="ming_image_0.2_ling_mini_2.0_layer_yebisu_w4a8_mix.safetensors")
    ap.add_argument("--vae", default="ming_image_vae_bf16.safetensors")
    a = ap.parse_args()

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    comfy_dir = Path(a.comfy_dir)
    prompt = Path(a.prompt_file).read_text(encoding="utf-8").strip()
    layers = sum(1 for line in prompt.splitlines() if line.strip().startswith("Layer "))

    src = Image.open(a.image)
    matte = tuple(int(c) for c in a.matte.split(","))
    if src.mode in ("RGBA", "LA", "P"):
        src = src.convert("RGBA")
        bg = Image.new("RGBA", src.size, matte + (255,))
        rgb = Image.alpha_composite(bg, src).convert("RGB")
    else:
        rgb = src.convert("RGB")
    rgb.save(out / "input.png")
    tag = f"v3_{uuid.uuid4().hex[:8]}"
    (comfy_dir / "input").mkdir(parents=True, exist_ok=True)
    rgb.save(comfy_dir / "input" / f"{tag}.png")

    if a.size:
        w, h = (int(v) for v in a.size.lower().split("x"))
    else:
        w, h = working_size(*rgb.size, a.area)

    g = graph(f"{tag}.png", prompt, w, h, layers, a.seed, a.steps, a.cfg, a.dit, a.te, a.vae, tag)
    sampler = VramSampler()
    sampler.start()
    t0 = time.time()
    pid = post(f"{a.comfy}/prompt", {"prompt": g, "client_id": tag})["prompt_id"]
    while True:
        hist = get(f"{a.comfy}/history/{pid}")
        if pid in hist:
            break
        time.sleep(1)
    elapsed = time.time() - t0
    sampler.stop = True
    entry = hist[pid]
    status = entry.get("status", {})
    if status.get("status_str") != "success":
        (out / "run.json").write_text(json.dumps({"error": status}, indent=2), encoding="utf-8")
        raise SystemExit(f"ComfyUI run failed: {json.dumps(status)[:2000]}")
    files = [im for node in entry["outputs"].values() for im in node.get("images", [])]
    files.sort(key=lambda im: im["filename"])
    for i, im in enumerate(files):
        p = comfy_dir / "output" / im.get("subfolder", "") / im["filename"]
        shutil.copyfile(p, out / f"layer_{i:02d}.png")

    run = {
        "image": str(a.image), "sourceSize": list(rgb.size), "workingSize": [w, h], "layers": layers,
        "seed": a.seed, "steps": a.steps, "cfg": a.cfg, "dit": a.dit, "te": a.te, "vae": a.vae,
        "matte": list(matte), "prompt": prompt, "elapsedSec": round(elapsed, 1), "outputFrames": len(files),
        "vramMiB": {"baseline": sampler.baseline, "peak": sampler.peak},
    }
    (out / "run.json").write_text(json.dumps(run, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({k: run[k] for k in ("workingSize", "layers", "elapsedSec", "outputFrames", "vramMiB")}))


if __name__ == "__main__":
    main()
