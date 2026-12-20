"""Build a LangCore character pack and the layer PNGs for the PSD from the drawing and cached model layers.

Run through build.mjs, which prepares the inputs. Output:
  <out>/packs/<id>/{src,public}/characters/<id>/...   the pack
  <out>/work/<id>/layers/*.png + psd.json             full-canvas layers for the PSD
"""

import argparse
import importlib
import json
import shutil
from pathlib import Path

import numpy as np
from scipy import ndimage

import lib
import sheet
from lib import smoothstep

# engine id -> (group, mesh cols, mesh rows, PSD layer name)
PART_INFO = {
    "headdress_back": ("head", 12, 12, "후드 안쪽"),
    "headdress_main": ("accessory", 12, 12, "후드"),
    "glasses": ("accessory", 8, 4, "안경"),
    "collar_front": ("accessory", 10, 6, "카라"),
    "arm_R": ("body", 8, 10, "팔 R"),
    "arm_L": ("body", 8, 10, "팔 L"),
    "arm_R_open": ("body", 8, 10, "팔 R 벌림"),
    "arm_L_open": ("body", 8, 10, "팔 L 벌림"),
    "arm_R_rest": ("body", 8, 10, "팔 R 차렷"),
    "arm_L_rest": ("body", 8, 10, "팔 L 차렷"),
    "back_hair_low": ("body", 14, 12, "뒷머리 아래"),
    "back_hair": ("hair", 16, 14, "뒷머리"),
    "body_inner": ("body", 16, 36, "목"),
    "jacket_torso": ("body", 14, 12, "옷"),
    "jacket_torso_sleeve_R": ("body", 14, 12, "옷 소매 R"),
    "jacket_torso_sleeve_L": ("body", 14, 12, "옷 소매 L"),
    "ear_R": ("head", 4, 6, "귀 R"),
    "ear_L": ("head", 4, 6, "귀 L"),
    "face_base": ("head", 14, 14, "얼굴"),
    "nose": ("face", 4, 4, "코"),
    "mouth_cavity": ("face", 8, 6, "입 속"),
    "mouth_tongue": ("face", 6, 4, "혀"),
    "mouth_teeth": ("face", 6, 4, "이"),
    "mouth_lip_open": ("face", 8, 6, "아랫입술"),
    "mouth_closed": ("face", 8, 4, "입"),
    "mouth_pout": ("face", 8, 6, "오므린 입"),
    "hair_side_R": ("hair", 10, 14, "옆머리 R"),
    "hair_side_L": ("hair", 10, 14, "옆머리 L"),
    "hair_bangs": ("hair", 14, 12, "앞머리"),
    "brow_R": ("face", 8, 2, "눈썹 R"),
    "brow_L": ("face", 8, 2, "눈썹 L"),
}
EYE_INFO = {
    "sclera": (8, 4, "흰자"),
    "iris": (6, 6, "눈동자"),
    "highlight_main": (4, 4, "눈동자 하이라이트"),
    "starry": (4, 4, "눈 반짝"),
    "crease": (6, 2, "쌍꺼풀"),
    "lashes_lower": (6, 2, "아래 속눈썹"),
    "lashes_upper": (8, 4, "속눈썹"),
    "closed": (8, 4, "눈웃음"),
}
for side in "RL":
    for k, (cols, rows, name) in EYE_INFO.items():
        PART_INFO[f"eye_{side}_{k}"] = ("face", cols, rows, f"{name} {side}")

# Alternative arms, off at first: the app swaps them in for arm_R/arm_L, per arm. Open: hands raised (drawn on top);
# rest: arms hanging down (drawn with arm_R/arm_L).
OPEN_ARMS = ("arm_R_open", "arm_L_open")
REST_ARMS = ("arm_R_rest", "arm_L_rest")
ALT_ARMS = OPEN_ARMS + REST_ARMS
ORDER = (
    ["headdress_back", "back_hair_low", "back_hair", "body_inner", "jacket_torso", "jacket_torso_sleeve_R", "jacket_torso_sleeve_L", "arm_R", "arm_L", "arm_R_rest", "arm_L_rest", "collar_front", "ear_R", "ear_L", "face_base", "nose"]
    + [f"eye_{s}_{k}" for s in "RL" for k in EYE_INFO]
    + ["mouth_cavity", "mouth_tongue", "mouth_teeth", "mouth_lip_open", "mouth_closed", "mouth_pout", "brow_R", "brow_L", "hair_side_R", "hair_side_L", "hair_bangs", "glasses", "headdress_main"]
    + list(OPEN_ARMS)
)


def dome_remap(l, ext, pad, canvas_shape):
    """Continue hair that is cut by the top border up to the crown outline by stretching its top band radially.

    Every strand keeps running along its own direction from the head centre, so nothing is mirrored.
    """
    left, top = pad[0], pad[1]
    cx, cy = ext["center"]
    band = ext["band"]
    H, W = canvas_shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    x, y = xx - left - cx, yy - top - cy
    r = np.hypot(x, y)
    ang = np.arctan2(x, -y)  # 0 = straight up
    outline = np.array(lib.spline(ext["crown"]), float)
    oa = np.arctan2(outline[:, 0] - cx, cy - outline[:, 1])
    order = np.argsort(oa)
    r_dome = np.interp(ang, oa[order], np.hypot(outline[:, 0] - cx, outline[:, 1] - cy)[order])
    inside = (ang >= oa.min()) & (ang <= oa.max())
    r_cut = cy / np.maximum(np.cos(ang), 1e-3)
    r_in = r_cut - band
    zone = inside & (r > r_in)
    q = r_in + np.clip((r - r_in) / np.maximum(r_dome - r_in, 1), 0, 1) * (band - 1.0)
    sx = cx + np.sin(ang) * q
    sy = cy - np.cos(ang) * q
    premul = l.copy()
    premul[..., :3] *= premul[..., 3:]
    s = np.stack([ndimage.map_coordinates(premul[..., c], [sy - 0.5, sx - 0.5], order=1, mode="nearest") for c in range(4)], -1)
    s[..., :3] = np.divide(s[..., :3], s[..., 3:], out=np.zeros_like(s[..., :3]), where=s[..., 3:] > 1e-4)
    s = s.clip(0, 1).astype(np.float32)
    cover = np.clip(r_dome - r, 0, 1)
    s[..., 3] *= cover
    rim = np.clip(1 - (r_dome - r) / 2.5, 0, 1)[..., None]
    s[..., :3] *= 1 - rim * np.array([0.30, 0.28, 0.10], np.float32)
    return zone, s


def extend_canvas(l, pad, ext, dome):
    """Place a drawing-sized layer on the padded canvas; soften the borders the drawing cuts through."""
    left, top, right, bottom = pad
    h, w = l.shape[:2]
    big = np.zeros((h + top + bottom, w + left + right, 4), np.float32)
    big[top : top + h, left : left + w] = l
    if dome:
        zone, s = dome_remap(l, ext, pad, big.shape[:2])
        big[zone] = s[zone]
    yy, xx = np.mgrid[0 : big.shape[0], 0 : big.shape[1]].astype(np.float32)
    x, y = xx - left, yy - top
    fade = smoothstep(0, ext["sideFade"], x) * smoothstep(0, ext["sideFade"], w - 1 - x)
    if ext["bottomFade"]:
        fade *= smoothstep(0, ext["bottomFade"], h - 1 - y + 6 * np.sin(x / 37.0))
    big[..., 3] *= fade
    return big


def split_sleeves(full, cfg, at=(0, 0)):
    """Torso for raised arms, per side. The base layer "jacket_torso" is the owner's torso drawn with the arms raised
    (no sleeves); the drawing with the sleeves hanging is cut into one layer per side. The app shows a sleeve layer
    only while that arm hangs, so a raised arm leaves no forearm behind and one arm can be up while the other is down.

    cfg["sleeves"]["polygons"][side] holds the sleeve in parts-canvas pixels (`at` is where that canvas sits); the layer reaches "overlap" px past it with a
    soft edge and draws above the base, so with both shown the old drawing is back and the base's own outline at the
    side lies under the sleeve."""
    from PIL import Image, ImageDraw
    conf = cfg.get("sleeves")
    if not conf or "jacket_torso_down" not in full:
        return
    down = full.pop("jacket_torso_down")
    h, w = down.shape[:2]
    overlap = conf.get("overlap", 14)
    for side, poly in conf["polygons"].items():
        img = Image.new("L", (w, h), 0)
        ImageDraw.Draw(img).polygon([(p[0] + at[0], p[1] + at[1]) for p in poly], fill=255)
        inside = np.asarray(img) > 127
        reach = ndimage.distance_transform_edt(~inside)
        weight = np.clip(1 - reach / overlap, 0, 1).astype(np.float32)
        sleeve = down.copy()
        sleeve[..., 3] = down[..., 3] * weight
        full[f"jacket_torso_sleeve_{side}"] = sleeve
    # The bare body under the hoodie keeps neck, collarbones, shoulders and chest; its bare upper arms would peek out
    # beside the torso once a sleeve is hidden, so below the shoulder only the strip between the folds stays.
    if "body_inner" in full and conf.get("bodyKeepBelow"):
        y0 = conf["bodyKeepBelow"]
        yy = np.arange(h)[:, None]
        xx = np.arange(w)[None, :]
        left = conf["fold"]["R"]
        right = conf["fold"]["L"]
        edge_l = np.interp(yy[:, 0], [p[1] for p in left] + [h], [p[0] for p in left] + [left[-1][0]])
        edge_r = np.interp(yy[:, 0], [p[1] for p in right] + [h], [p[0] for p in right] + [right[-1][0]])
        inset = conf.get("bodyInset", 14)  # the torso hides this much of the body at each side
        outside = (yy >= y0) & ((xx < edge_l[:, None] + inset) | (xx > edge_r[:, None] - inset))
        body = full["body_inner"].copy()
        body[..., 3] = np.where(outside, 0, body[..., 3])
        full["body_inner"] = body


def apply_overrides(cfg, full, source, canvas, offset):
    """cfg["overrides"] = {part: {"file": ..., "offset": [x, y]}}: the owner's finished picture of a part takes the
    built one's place, pixel for pixel. "offset" is its top left corner on the parts canvas. Returns the rectangle of
    each, which the pack keeps as the part's bounds, transparent rows and columns included."""
    rects = {}
    for name, spec in cfg.get("overrides", {}).items():
        art = lib.load(next(Path(source).glob(f"{spec['file']}.*")))
        x, y = spec["offset"][0] + offset[0], spec["offset"][1] + offset[1]
        h, w = art.shape[:2]
        if name not in full or x < 0 or y < 0 or x + w > canvas[0] or y + h > canvas[1]:
            raise ValueError(f"override {name}: no such part, or it leaves the canvas")
        full[name] = np.zeros((canvas[1], canvas[0], 4), np.float32)
        full[name][y : y + h, x : x + w] = art
        rects[name] = (np.array([y + 2, y + h - 3]), np.array([x + 2, x + w - 3]))
    return rects


def raster_line(points, width, size):
    from PIL import Image, ImageDraw
    img = Image.new("L", size, 0)
    ImageDraw.Draw(img).line([tuple(p) for p in points], fill=255, width=width, joint="curve")
    return np.asarray(img) > 127


def draw_order(cfg):
    """ORDER, with the parts a config names moved to just before another ({"after": {part: next part}})."""
    order = list(ORDER)
    for name, before in cfg.get("after", {}).items():
        order.remove(name)
        order.insert(order.index(before), name)
    return order


def soft_edge_once(parts, fg, order):
    """On the soft silhouette edge only the front-most layer draws, so stacked layers do not thicken it."""
    edge = (fg > 0) & (fg < 0.98)
    covered = np.zeros(fg.shape, bool)
    for name in reversed([n for n in order if n in parts]):
        if name.endswith("_closed") or name in ("mouth_cavity", "mouth_tongue", "mouth_teeth", "mouth_lip_open", "mouth_pout") + ALT_ARMS:
            continue
        l = parts[name]
        solid = l[..., 3] > 0.5 * np.maximum(fg, 1e-3)
        l[..., 3] = np.where(edge & covered, 0, l[..., 3])
        covered |= solid


def write_pack(out_dir, cfg, parts, canvas, offset, rects=None):
    pid = cfg["id"]
    pub = out_dir / "packs" / pid / "public" / "characters" / pid
    src = out_dir / "packs" / pid / "src" / "characters" / pid
    shutil.rmtree(out_dir / "packs" / pid, ignore_errors=True)
    (pub / "parts").mkdir(parents=True)
    src.mkdir(parents=True)
    ox, oy = offset

    # The engine's motion is in canvas pixels tuned for eyes about 40-120 px apart. With "eyeDistance" the rig
    # is written at that scale while the part pictures keep their full resolution (bounds and texture differ).
    apart = abs(cfg["eyes"]["L"]["iris"]["c"][0] - cfg["eyes"]["R"]["iris"]["c"][0])
    k = cfg["eyeDistance"] / apart if cfg.get("eyeDistance") else 1.0

    def scaled(v):
        return round(v * k, 2) if k != 1.0 else int(v)

    def shift(p):
        return [round((p[0] + ox) * k, 2), round((p[1] + oy) * k, 2)]

    # The engine deforms an open-mouth layer about its own bounds: layers that must stay on each other share them.
    extent = {}
    groups = list(cfg.get("sameBounds", []))
    if "jacket_torso_sleeve_R" in parts:
        groups.append(["jacket_torso", "jacket_torso_sleeve_R", "jacket_torso_sleeve_L"])
    for group in groups:
        ys, xs = np.nonzero(np.max([parts[n][..., 3] for n in group], axis=0) > 1.5 / 255)
        extent.update({n: (ys, xs) for n in group})
    extent.update(rects or {})

    rig_parts = []
    z = 0
    for name in draw_order(cfg):
        if name not in parts:
            continue
        l = parts[name]
        ys, xs = extent[name] if name in extent else np.nonzero(l[..., 3] > 1.5 / 255)
        if not len(xs):
            continue
        x0, x1 = max(xs.min() - 2, 0), min(xs.max() + 3, canvas[0])
        y0, y1 = max(ys.min() - 2, 0), min(ys.max() + 3, canvas[1])
        lib.save(pub / "parts" / f"{name}.png", l[y0:y1, x0:x1])
        group, cols, rows, _ = PART_INFO[name]
        bounds = {"x": scaled(x0), "y": scaled(y0), "w": scaled(x1 - x0), "h": scaled(y1 - y0)}
        pivot = cfg["pivots"].get(name)
        pivot = shift(pivot) if pivot else [bounds["x"] + bounds["w"] / 2, bounds["y"] + bounds["h"] / 2]
        part = {"id": name, "name": name, "group": group, "zIndex": z, "pivot": pivot, "meshCols": cols, "meshRows": rows,
                "src": f"./characters/{pid}/parts/{name}.png", "bounds": bounds, "visible": name not in ALT_ARMS, "opacity": 1}
        if name.endswith("_iris") or name.endswith("highlight_main") or name.endswith("_starry"):
            part["clipBy"] = f"eye_{name.split('_')[1]}_sclera"
        if name in ("mouth_tongue", "mouth_teeth"):
            part["clipBy"] = "mouth_cavity"
        rig_parts.append(part)
        z += 1

    # A lock that passes behind another part when the head turns far one way.
    for name, turn in cfg.get("behindAtTurn", {}).items():
        at = {p["id"]: p["zIndex"] for p in rig_parts}
        down = at[turn["behind"]] - 0.5 - at[name]
        shift_by = {"neg": 0, "pos": 0, "threshold": turn["threshold"], turn["side"]: down}
        next(p for p in rig_parts if p["id"] == name)["zShiftByAngleX"] = shift_by

    center = lambda e: shift(cfg["eyes"][e]["iris"]["c"])
    rig = {"schema": 2, "modelName": cfg["name"], "version": "1.0.0", "canvasWidth": round(canvas[0] * k), "canvasHeight": round(canvas[1] * k),
           "headPivot": shift(cfg["headPivot"]), "neckPivot": shift(cfg["neckPivot"]), "eyeLCenter": center("L"),
           "eyeRCenter": center("R"), "mouthCenter": shift(cfg["mouth"]["center"]), "bust": False, "parts": rig_parts}
    if "chin" in cfg:
        eye_y = (cfg["eyes"]["L"]["iris"]["c"][1] + cfg["eyes"]["R"]["iris"]["c"][1]) / 2
        rig["faceTurn"] = {"chinHeight": round(float(np.clip((cfg["chin"] - eye_y) / apart, 0.5, 1.5)), 2)}
    if "turn" in cfg:
        # How far the head turns and nods, as a share of the engine's own range. The nine-pose table that carries
        # the factor wants one grid, so the hair gets one that moves nothing.
        still = [0] * 16
        rig["head9Axis"] = {"version": 1, "parallaxScale": cfg["turn"], "groups": {"hair": {"center": {"dx": still, "dy": still}}}}
    (pub / "rig.json").write_text(json.dumps(rig, ensure_ascii=False, indent=1), encoding="utf-8")

    # Avatar: a square head crop.
    face = parts["face_base"]
    ys, xs = np.nonzero(face[..., 3] > 0.5)
    cx, cy = (xs.min() + xs.max()) // 2, (ys.min() + ys.max()) // 2
    r = int(max(xs.max() - xs.min(), ys.max() - ys.min()) * 0.65)
    flat = lib.composite([parts[n] for n in draw_order(cfg) if n in parts and not n.startswith("mouth_c") and n not in
                          ("mouth_tongue", "mouth_teeth", "mouth_lip_open", "mouth_pout") + ALT_ARMS and not n.endswith(("_closed", "_starry"))] + [parts["mouth_closed"]], canvas[::-1])
    a = flat[max(cy - r, 0) : cy + r, max(cx - r, 0) : cx + r]
    lib.Image.fromarray((a * 255).astype(np.uint8), "RGBA").resize((256, 256), lib.Image.LANCZOS).save(pub / "avatar.png")

    names = {"name": cfg["name"], "studioTitle": f"{cfg['name']} Studio", "tagline": "flat2rig", "featureHint": "flat2rig",
             "keywords": "flat2rig"}
    pack = {"schema": 1, "id": pid, "order": 900, "accent": cfg["accent"], "assetBase": f"./characters/{pid}", "rig": "rig.json",
            "avatar": {"candidates": ["avatar.png"], "badgeStyle": "portrait"},
            "render": {"bangsShadow": {"alpha": cfg.get("bangsShadow", 0.1), "offsetY": 7}, "lashBend": cfg.get("lashBend", False), "mouthLine": True},
            "license": "All Rights Reserved",
            "i18n": {"zh-CN": names, "en": names, "ko": {**names, "name": cfg.get("nameKo", cfg["name"])}}}
    if "armMax" in cfg:
        pack["flat2rig"] = {"armMax": cfg["armMax"]}
    if "armPoses" in cfg:  # degrees the arm drawings are drawn at: {"rest": .., "clasped": .., "open": ..}
        pack.setdefault("flat2rig", {})["armPoses"] = cfg["armPoses"]
    if "motions" in cfg:  # played by the app without a camera: [{"id", "name", "loop", "clips": [{"arms", "keyframes"}]}]
        pack.setdefault("flat2rig", {})["motions"] = cfg["motions"]
    (src / "pack.json").write_text(json.dumps(pack, ensure_ascii=False, indent=1), encoding="utf-8")
    return rig


def load_config(path):
    """A config, over the one it "extends" (a file beside it)."""
    cfg = json.loads(path.read_text(encoding="utf-8"))
    base = load_config(path.parent / cfg.pop("extends")) if "extends" in cfg else {}
    return {**base, **cfg}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--drawing", required=True, help="the original drawing")
    ap.add_argument("--matte", help="transparent cutout of the same drawing (when the drawing is opaque)")
    ap.add_argument("--fused", help="directory of fused full-image layers (psd.mjs extract)")
    ap.add_argument("--crop", action="append", default=[], help="name=RUN_DIR of a tighter Ming pass")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    cfg = load_config(Path(args.config))
    original = lib.load(args.drawing)
    H, W = original.shape[:2]
    size = (W, H)
    if args.matte:
        matte = lib.load(args.matte, size)
        original[..., 3] = matte[..., 3]
        original[..., :3] = np.where(matte[..., 3:] < 0.999, matte[..., :3], original[..., :3])
    fg = original[..., 3]
    shape = (H, W)
    fused = lib.load_fused(args.fused, size) if args.fused else {}
    crops = dict(c.split("=", 1) for c in args.crop)

    builder = importlib.import_module("char_" + cfg["builder"]).build
    parts = builder(cfg, original, fg, fused, crops, shape)
    sheet.apply(cfg, parts, crops)

    # Every part stays inside the drawing's own silhouette (hidden content included).
    # A pack assembled from several drawings has its own silhouette: there is nothing to clip it to.
    if not cfg.get("ownSilhouette"):
        for name, l in parts.items():
            if not name.startswith("mouth_") or name == "mouth_closed":
                l[..., 3] = np.minimum(l[..., 3], lib.dilate(fg, 1))
        soft_edge_once(parts, fg, draw_order(cfg))

    pad = cfg["pad"]
    canvas = (W + pad[0] + pad[2], H + pad[1] + pad[3])
    full = {}
    hair_layers = ("back_hair", "hair_side_R", "hair_side_L", "hair_bangs")
    for name, l in parts.items():
        # A builder may hand over a layer that already spans the padded canvas (Rritteang's hair reaches past the figure).
        full[name] = l if l.shape[:2] == canvas[::-1] and pad[0] + pad[2] else extend_canvas(l, pad, cfg["extend"], dome=name in hair_layers and "crown" in cfg["extend"])

    split_sleeves(full, cfg, (pad[0], pad[1]))
    rects = apply_overrides(cfg, full, crops.get("source"), canvas, (pad[0], pad[1]))
    out = Path(args.out)
    cfg.setdefault("pivots", {})
    rig = write_pack(out, cfg, full, canvas, (pad[0], pad[1]), rects)

    layers_dir = out / "work" / cfg["id"] / "layers"
    shutil.rmtree(layers_dir, ignore_errors=True)
    listing = []
    for part in rig["parts"]:
        name = part["id"]
        lib.save(layers_dir / f"{name}.png", full[name])
        hidden = name.endswith("_closed") and not name.startswith("mouth") or name.endswith("_starry") or name in ("mouth_cavity", "mouth_tongue", "mouth_teeth", "mouth_lip_open", "mouth_pout") + ALT_ARMS
        listing.append({"name": PART_INFO[name][3], "png": f"layers/{name}.png", "hidden": hidden})
    (out / "work" / cfg["id"] / "psd.json").write_text(
        json.dumps({"width": canvas[0], "height": canvas[1], "layers": listing}, ensure_ascii=False), encoding="utf-8")

    # Rest check: the visible layers must reproduce the drawing.
    rest = lib.composite([full[p["id"]] for p, l in zip(rig["parts"], listing) if not l["hidden"]], canvas[::-1])
    m = cfg["extend"]
    box = (slice(0, H - m["bottomFade"] - 8), slice(m["sideFade"], W - m["sideFade"]))
    crop = rest[pad[1] : pad[1] + H, pad[0] : pad[0] + W][box]
    ref = original[box]
    diff = np.abs(crop[..., :3] * crop[..., 3:] - ref[..., :3] * ref[..., 3:]).max(-1)
    lib.save(out / "work" / cfg["id"] / "rest.png", rest)
    err = lib.layer(np.dstack([np.clip(diff * 6, 0, 1)] * 3), np.ones_like(diff))
    lib.save(out / "work" / cfg["id"] / "rest_diff.png", err)
    print(f"{cfg['id']}: {len(rig['parts'])} parts, canvas {canvas}, rest diff mean {diff.mean() * 255:.2f}, "
          f">24/255: {(diff > 24 / 255).sum()} px")


if __name__ == "__main__":
    main()
