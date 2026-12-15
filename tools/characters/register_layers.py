"""Whole drawn layers for a full-body pack (builder "full"): prepare the image-model jobs, then register the picks.

  python register_layers.py prepare --figure front3x-cut.png --sheet concept-sheet.png --dir WHOLE
  python qwen_edit.py --jobs WHOLE/jobs.json --comfy-dir <ComfyUI>     # three seeds of body, front and rear
  python register_layers.py register --figure front3x-cut.png --sheet concept-sheet.png --dir WHOLE \\
      --body 2 --front 1 --rear 2                                       # -> WHOLE/layer_{body,front,rear}.png

The figure is the builder's front crop of the sheet (cfg["front"] at cfg["scale"]) keyed to transparency; every
layer comes out in its coordinates, the rear one in those of the back view (cfg["back"]["box"]).
"""

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage, signal

W, H = 1830, 3855
BACK_BOX = (715, 355, 1325, 1640)
CROPS = {"body": (0, 700, W, 2800), "front": (0, 100, W, 2300), "rear": (0, 100, W, 2500)}
SIZES = {"body": (1184, 1360), "front": (1168, 1408), "rear": (1168, 1536)}
GROUND = {"body": (40, 120, 60), "front": (255, 255, 255)}
LUM = np.array([.299, .587, .114], np.float32)
PROMPTS = Path(__file__).parent / "prompts"


def back_view(sheet):
    return Image.open(sheet).convert("RGB").crop(BACK_BOX).resize((W, H), Image.LANCZOS)


def prepare(a):
    a.dir.mkdir(parents=True, exist_ok=True)
    fig = Image.open(a.figure).convert("RGBA")
    for name in ("body", "front"):
        ground = Image.new("RGBA", fig.size, GROUND[name] + (255,))
        ground.alpha_composite(fig)
        ground.convert("RGB").crop(CROPS[name]).save(a.dir / f"in_{name}.png")
    back_view(a.sheet).crop(CROPS["rear"]).save(a.dir / "in_rear.png")
    jobs = [{"out": f"{n}-{seed}.png", "images": [f"in_{n}.png"],
             "prompt": (PROMPTS / f"whole_{n}.txt").read_text(encoding="utf-8").strip(), "size": list(SIZES[n]), "seed": seed}
            for seed in (1, 2, 3) for n in ("body", "front", "rear")]
    (a.dir / "jobs.json").write_text(json.dumps(jobs, indent=1), encoding="utf-8")


def key(rgb,kind):
    r,g,b=rgb[...,0],rgb[...,1],rgb[...,2]
    if kind=='green':
        bg=(g-np.maximum(r,b)>0.06)
    else:
        bg=(rgb.min(-1)>0.90)&(rgb.max(-1)-rgb.min(-1)<0.05)
    solid=~bg
    label,n=ndimage.label(solid)
    size=ndimage.sum_labels(solid,label,range(1,n+1))
    solid=np.isin(label,1+np.nonzero(size>150)[0])
    out=rgb.copy()
    # the rim carries background colour: take it from just inside
    core=ndimage.binary_erosion(solid,iterations=2)
    _,(iy,ix)=ndimage.distance_transform_edt(~core,return_indices=True)
    rim=solid&~core
    if kind=='green':
        spill=rim&(g>np.maximum(r,b))
        out[spill]=rgb[iy[spill],ix[spill]]
    else:
        pale=rim&(rgb@LUM>0.6)
        out[pale]=rgb[iy[pale],ix[pale]]
    alpha=ndimage.gaussian_filter(ndimage.binary_erosion(solid).astype(np.float32),0.8)
    return np.dstack([out,alpha])

def place(rgba,scale,dx,dy):
    """Source pixel (x,y) goes to canvas (x*scale+dx, y*scale+dy); premultiplied resampling."""
    pre=rgba.copy(); pre[...,:3]*=pre[...,3:]
    im=[Image.fromarray(pre[...,i].astype(np.float32),'F').transform((W,H),Image.AFFINE,(1/scale,0,-dx/scale,0,1/scale,-dy/scale),Image.BICUBIC) for i in range(4)]
    a=np.clip(np.asarray(im[3]),0,1)
    c=np.dstack([np.clip(np.asarray(im[i]),0,1) for i in range(3)])/np.maximum(a,1e-4)[...,None]
    return np.dstack([np.clip(c,0,1),a]).astype(np.float32)

def edges(rgb):
    l=ndimage.gaussian_filter(rgb@LUM,1.5)
    return np.hypot(ndimage.sobel(l,0),ndimage.sobel(l,1))

def search(layer,target_rgb,region,s0,d0,reach=60):
    """Best scale and shift near the crop mapping, by correlating line work inside region (y0,y1,x0,x1)."""
    y0,y1,x0,x1=region
    t=edges(target_rgb[y0:y1,x0:x1]); t-=t.mean()
    best=None
    for s in s0*np.linspace(0.95,1.05,21):
        cx,cy=W/2,(y0+y1)/2
        # the region centre stays fixed while scaling
        dx=cx-((cx-d0[0])/s0)*s; dy=cy-((cy-d0[1])/s0)*s
        p=place(layer,s,dx,dy)
        rgb=p[...,:3]*p[...,3:]+(1-p[...,3:])
        e=edges(rgb[y0-reach:y1+reach,x0-reach:x1+reach]); e-=e.mean()
        c=signal.fftconvolve(e,t[::-1,::-1],mode='valid')
        iy,ix=np.unravel_index(np.argmax(c),c.shape)
        score=c[iy,ix]/(np.linalg.norm(t)*np.linalg.norm(edges(rgb[y0:y1,x0:x1])-edges(rgb[y0:y1,x0:x1]).mean())+1e-9)
        if best is None or score>best[0]:
            best=(score,s,dx-(ix-reach),dy-(iy-reach))
    print('score %.3f scale %.4f dx %.1f dy %.1f'%best)
    return best[1:]

def register(a):
    load = lambda p: np.asarray(Image.open(p).convert("RGB"), np.float32) / 255
    fig = np.asarray(Image.open(a.figure).convert("RGBA"), np.float32) / 255
    flat = fig[..., :3] * fig[..., 3:] + (1 - fig[..., 3:])
    back = np.asarray(back_view(a.sheet), np.float32) / 255
    # Target and the region whose line work is the same in both: hem and pocket, the fringe, the back curls.
    targets = {"body": (flat, (1850, 2650, 450, 1380), "green", 60), "front": (flat, (450, 1150, 450, 1380), "white", 60),
               "rear": (back, (1400, 2300, 250, 1580), "white", 90)}
    for name, (target, region, ground, reach) in targets.items():
        layer = key(load(a.dir / f"{name}-{getattr(a, name)}.png"), ground)
        x0, y0, x1, y1 = CROPS[name]
        scale, dx, dy = search(layer, target, region, (x1 - x0) / SIZES[name][0], (x0, y0), reach)
        Image.fromarray((place(layer, scale, dx, dy) * 255 + 0.5).astype(np.uint8), "RGBA").save(a.dir / f"layer_{name}.png")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("step", choices=("prepare", "register"))
    ap.add_argument("--figure", required=True, type=Path)
    ap.add_argument("--sheet", required=True, type=Path)
    ap.add_argument("--dir", required=True, type=Path)
    for name in ("body", "front", "rear"):
        ap.add_argument(f"--{name}", type=int, default=1, help="seed picked")
    args = ap.parse_args()
    {"prepare": prepare, "register": register}[args.step](args)
