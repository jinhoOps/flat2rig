"""Local Qwen-Image-Edit-2511 through ComfyUI's native nodes. Runs one job list; images never leave the machine.

    python tools/characters/qwen_edit.py --jobs jobs.json --comfy-dir artifacts/ming [--comfy http://127.0.0.1:8188]

jobs.json: [{"out": "x.png", "images": ["ref1.png", "ref2.png"], "prompt_file": "p.txt" | "prompt": "...",
             "size": [1104, 1472], "seed": 1, "steps": 8, "lora": true}]
Paths are relative to the jobs file. Existing outputs are skipped. A sidecar .json records settings and time.
"""

import argparse
import json
import shutil
import time
import urllib.request
import uuid
from pathlib import Path

DIT = "qwen_image_edit_2511_int8_convrot.safetensors"
TE = "qwen_2.5_vl_7b_fp8_scaled.safetensors"
VAE = "qwen_image_vae.safetensors"
LORA = "Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors"


def call(url, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.load(r)


def graph(images, prompt, w, h, seed, steps, cfg, lora, prefix):
    g = {
        "unet": {"class_type": "UNETLoader", "inputs": {"unet_name": DIT, "weight_dtype": "default"}},
        "clip": {"class_type": "CLIPLoader", "inputs": {"clip_name": TE, "type": "qwen_image", "device": "default"}},
        "vae": {"class_type": "VAELoader", "inputs": {"vae_name": VAE}},
        "lora": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["unet", 0], "lora_name": LORA, "strength_model": 1.0}},
        "shift": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["lora" if lora else "unet", 0], "shift": 3.1}},
        "norm": {"class_type": "CFGNorm", "inputs": {"model": ["shift", 0], "strength": 1.0}},
        "latent": {"class_type": "EmptySD3LatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}},
    }
    refs = {}
    for i, name in enumerate(images, 1):
        g[f"img{i}"] = {"class_type": "LoadImage", "inputs": {"image": name}}
        refs[f"image{i}"] = [f"img{i}", 0]
    for key, text in (("pos", prompt), ("neg", " ")):
        g[key] = {"class_type": "TextEncodeQwenImageEditPlus", "inputs": {"clip": ["clip", 0], "vae": ["vae", 0], "prompt": text, **refs}}
        g[key + "_m"] = {"class_type": "FluxKontextMultiReferenceLatentMethod",
                         "inputs": {"conditioning": [key, 0], "reference_latents_method": "index_timestep_zero"}}
    g["sample"] = {"class_type": "KSampler", "inputs": {"model": ["norm", 0], "positive": ["pos_m", 0], "negative": ["neg_m", 0],
                                                       "latent_image": ["latent", 0], "seed": seed, "steps": steps, "cfg": cfg,
                                                       "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}}
    g["decode"] = {"class_type": "VAEDecode", "inputs": {"samples": ["sample", 0], "vae": ["vae", 0]}}
    g["save"] = {"class_type": "SaveImage", "inputs": {"images": ["decode", 0], "filename_prefix": prefix}}
    return g


def run(job, base, comfy, comfy_dir):
    out = base / job["out"]
    if out.exists():
        return
    prompt = job.get("prompt") or (base / job["prompt_file"]).read_text(encoding="utf-8").strip()
    tag = f"c1_{uuid.uuid4().hex[:8]}"
    (comfy_dir / "input").mkdir(parents=True, exist_ok=True)
    names = []
    for i, p in enumerate(job["images"]):
        name = f"{tag}_{i}.png"
        shutil.copyfile(base / p, comfy_dir / "input" / name)
        names.append(name)
    lora = job.get("lora", True)
    w, h = job["size"]
    steps, cfg = job.get("steps", 8 if lora else 30), job.get("cfg", 1.0 if lora else 4.0)
    t0 = time.time()
    pid = call(f"{comfy}/prompt", {"prompt": graph(names, prompt, w, h, job["seed"], steps, cfg, lora, tag), "client_id": tag})["prompt_id"]
    while True:
        hist = call(f"{comfy}/history/{pid}")
        if pid in hist:
            break
        time.sleep(2)
    for name in names:
        (comfy_dir / "input" / name).unlink(missing_ok=True)
    status = hist[pid].get("status", {})
    if status.get("status_str") != "success":
        raise SystemExit(f"{job['out']}: {json.dumps(status)[:3000]}")
    image = next(im for node in hist[pid]["outputs"].values() for im in node.get("images", []))
    out.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(comfy_dir / "output" / image.get("subfolder", "") / image["filename"], out)
    meta = {**job, "prompt": prompt, "steps": steps, "cfg": cfg, "dit": DIT, "te": TE, "lora": LORA if lora else None,
            "elapsedSec": round(time.time() - t0, 1)}
    out.with_suffix(".json").write_text(json.dumps(meta, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"{job['out']} {meta['elapsedSec']}s", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", required=True)
    ap.add_argument("--comfy", default="http://127.0.0.1:8188")
    ap.add_argument("--comfy-dir", required=True, help="ComfyUI --base-directory")
    a = ap.parse_args()
    jobs = Path(a.jobs).resolve()
    for job in json.loads(jobs.read_text(encoding="utf-8")):
        run(job, jobs.parent, a.comfy, Path(a.comfy_dir).resolve())


if __name__ == "__main__":
    main()
