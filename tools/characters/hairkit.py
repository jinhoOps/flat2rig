"""The request kit for new Rritteang hair sheets: the reference pictures the owner hands to an image AI.

  hairkit.py refs   <layers dir of a build> <original png> <out dir>      front-ref, nohair-ref, look-ref, contact
  hairkit.py synth  <layers dir of a build> <out dir>                      synthetic full-frame hair sheets for the test

`front-ref.png` is the figure at rest on a flat key-colour background; the frame is 2:3 (the figure's canvas in the
middle, margins left and right) so that an image generator can keep it. A sheet drawn in that framing is placed with
no rotation by plain scaling (hairsheet.frame_layer).
"""

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

import lib

HAIR = ("back_hair_low", "back_hair", "hair_side_R", "hair_side_L", "hair_bangs")
FRAME_BACK = ("back_hair_low", "back_hair")
FRAME_FRONT = ("hair_side_R", "hair_side_L", "hair_bangs")
KEY = "#00FF00"


def frame_size(canvas):
    """Width and height of the 2:3 frame around the figure canvas, and where the canvas sits in it."""
    w, h = canvas
    fw = int(round(h * 2 / 3 / 2)) * 2
    return (fw, h), ((fw - w) // 2, 0)


def visible_layers(layers_dir):
    d = json.loads((Path(layers_dir).parent / "psd.json").read_text(encoding="utf8"))
    return d, [(Path(l["png"]).stem, lib.load(Path(layers_dir).parent / l["png"])) for l in d["layers"] if not l["hidden"]]


def on_frame(layer, canvas, frame, offset):
    out = np.zeros((frame[1], frame[0], 4), np.float32)
    h, w = layer.shape[:2]
    out[:h, offset[0]:offset[0] + w] = layer
    return out


def flat(layers, bg, canvas, frame, offset):
    rgb = np.array([int(bg[i:i + 2], 16) for i in (1, 3, 5)], np.float32) / 255
    img = lib.layer(np.ones((frame[1], frame[0], 3), np.float32) * rgb, np.ones(frame[::-1], np.float32))
    for _, l in layers:
        img = lib.over(on_frame(l, canvas, frame, offset), img)
    return img


def refs(layers_dir, original, out, bg=KEY):
    d, layers = visible_layers(layers_dir)
    canvas = (d["width"], d["height"])
    frame, offset = frame_size(canvas)
    out = Path(out)
    lib.save(out / "front-ref.png", flat(layers, bg, canvas, frame, offset))
    lib.save(out / "nohair-ref.png", flat([(n, l) for n, l in layers if n not in HAIR], bg, canvas, frame, offset))
    ref = Image.open(original).convert("RGBA")
    grey = Image.new("RGBA", ref.size, (232, 232, 236, 255))
    look = Image.alpha_composite(grey, ref).crop((0, 250, ref.width, ref.height))
    look.convert("RGB").save(out / "look-ref.png")
    print(json.dumps({"frame": frame, "offset": offset, "canvas": canvas}))
    return frame, offset


def synth(layers_dir, out, bg=KEY, scale=0.5):
    """The v5 hair layers drawn as the new sheets would be: full frame on the key colour, at another size."""
    d, layers = visible_layers(layers_dir)
    canvas = (d["width"], d["height"])
    frame, offset = frame_size(canvas)
    out = Path(out)
    size = (int(frame[0] * scale), int(frame[1] * scale))
    for name, group in (("hair_front", FRAME_FRONT), ("hair_back", FRAME_BACK)):
        img = flat([(n, l) for n, l in layers if n in group], bg, canvas, frame, offset)
        # key colour background is solid: no alpha in the file, as an image generator delivers it
        rgb = Image.fromarray((img[..., :3] * 255 + 0.5).astype(np.uint8), "RGB").resize(size, Image.LANCZOS)
        rgb.save(out / f"{name}.png")
    return frame, offset


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "refs":
        refs(*sys.argv[2:5])
    elif cmd == "synth":
        Path(sys.argv[3]).mkdir(parents=True, exist_ok=True)
        print(synth(*sys.argv[2:4]))
