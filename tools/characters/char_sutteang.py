"""Layer assembly for a long-haired bust with bare shoulders (config/sutteang.json)."""

import numpy as np
from scipy import ndimage

import lib
from eyes import build_eye
from hair import rear_hair
from lib import crop_pass, part_line_x, smoothstep, soften_hidden
from mouth import build_mouth


def build(cfg, original, fg, fused, crops, shape):
    size = (shape[1], shape[0])
    order = ["back hair", "topwear", "neck", "face", "mouth", "eyebrow", "eyewhite", "irides", "eyelash", "front hair"]
    owner = np.full(shape, -1)
    for i, name in enumerate(order):
        owner[fused[name][..., 3] > 0.5] = i
    idx = order.index

    back = fused["back hair"].copy()
    front = fused["front hair"].copy()
    top = fused["topwear"].copy()
    neck = fused["neck"].copy()
    face = fused["face"].copy()
    hair_visible = owner == idx("front hair")
    # Pixels of the model's face-feature layers are drawn pixels of the face; the parts are recut below.
    features = np.isin(owner, [idx(n) for n in ("face", "mouth", "eyebrow", "eyewhite", "irides", "eyelash")])
    face[features] = original[features]
    face[..., 3] = np.where(features, original[..., 3], face[..., 3])

    # Tighter pass over the chest: hair on the sweater is lifted off, sweater and skin are painted complete.
    back_painted = None
    if "sweater" in crops:
        box = cfg["sweaterCrop"]
        loose, sweater, skin, back2 = crop_pass(crops["sweater"], box, size)[:4]
        region = np.zeros(shape, bool)
        region[box[1] : box[3], box[0] : box[2]] = True
        region &= np.isin(owner, [idx("topwear"), idx("neck"), idx("front hair")]) & (fg > 0.02)
        back_painted = back2
        loose_o, sweater_o, skin_o, _ = lib.split_owned(original, [loose, sweater, skin, back2], region)
        # Feather the crop border so it joins the full pass.
        ramp = np.ones(shape, np.float32)
        ramp[: box[1] + 24] = 0
        ramp = ndimage.uniform_filter(ramp, 24)
        front[region] = 0
        front = lib.over(front, lib.layer(loose_o[..., :3], loose_o[..., 3] * region))
        hair_visible = hair_visible & ~region | region & (loose_o[..., 3] > 0.5) & (owner >= 0)
        knit = lib.over(lib.layer(sweater_o[..., :3], sweater_o[..., 3]), lib.layer(top[..., :3], top[..., 3] * (1 - ramp)))
        knit[region & (loose_o[..., 3] > 0.5)] = sweater[region & (loose_o[..., 3] > 0.5)]
        knit_mask = sweater[..., 3] * region
        jacket = lib.layer(knit[..., :3], np.where(region, sweater_o[..., 3], 0))
        jacket = lib.over(jacket, lib.layer(top[..., :3], top[..., 3] * (~region) * (knit_mask > 0.5)))
        body_skin = lib.over(skin_o, lib.layer(top[..., :3], top[..., 3] * (~region)))
        body = lib.over(neck, body_skin)
    else:
        jacket = top.copy()
        jacket[owner == idx("neck")] = 0
        body = lib.over(neck, top)

    body = soften_hidden(body, (owner == idx("neck")) | (owner == idx("topwear")), sigma=5)

    # Skin under eyes, brows and mouth, then the parts themselves.
    parts = {}
    skin_rgb = face[..., :3].copy()
    eye_hair = hair_visible
    for side in "RL":
        eye, inpaint, skin, info = build_eye(side, cfg["eyes"][side], original, lib.layer(skin_rgb, face[..., 3]), eye_hair)
        skin_rgb[inpaint] = skin[inpaint]
        face[..., 3] = np.maximum(face[..., 3], inpaint.astype(np.float32))
        for k, v in eye.items():
            parts[f"eye_{side}_{k}"] = v

    for side in "RL":
        zone = lib.poly_mask(shape, cfg["brows"][side]) > 0.5
        under = lib.harmonic(skin_rgb, zone, (face[..., 3] > 0.9) & ~zone & ~hair_visible)
        brow = lib.unmix(original[..., :3], under, strong=0.14, floor=0.03)
        brow[..., 3] *= zone & ~hair_visible
        parts[f"brow_{side}"] = brow
        skin_rgb[zone] = under[zone]
        face[..., 3] = np.maximum(face[..., 3], zone.astype(np.float32))

    mouth, under, zone = build_mouth(cfg["mouth"], original, skin_rgb, hair_visible)
    skin_rgb[zone] = under[zone]
    parts.update(mouth)
    face = lib.layer(skin_rgb, face[..., 3])

    # Front hair: two locks split along the parting line, a crown cap over the roots.
    ys = np.arange(shape[0])
    line = part_line_x(cfg["hair"]["part"], ys)
    xx = np.mgrid[0 : shape[0], 0 : shape[1]][1]
    right_of_line = smoothstep(-3, 3, xx - line[:, None])  # screen right = character left
    crown_y = cfg["hair"]["crownBelow"]
    yy = np.mgrid[0 : shape[0], 0 : shape[1]][0].astype(np.float32)
    bangs = front.copy()
    bangs[..., 3] *= 1 - smoothstep(crown_y - 40, crown_y + 20, yy)
    side_r, side_l = front.copy(), front.copy()
    side_r[..., 3] *= 1 - right_of_line * (yy > crown_y)
    side_l[..., 3] *= np.maximum(right_of_line, yy <= crown_y)
    side_r[..., 3] *= (yy > crown_y) | (xx < line[:, None] + 4)
    side_l[..., 3] *= (yy > crown_y) | (xx > line[:, None] - 4)

    parts.update({
        "back_hair": rear_hair(cfg, back, original, fg, owner == idx("back hair"), front, back_painted),
        "body_inner": body,
        "jacket_torso": jacket,
        "face_base": face,
        "hair_side_R": side_r,
        "hair_side_L": side_l,
        "hair_bangs": bangs,
    })
    cfg["pivots"] = {
        "hair_side_R": [470, 110], "hair_side_L": [610, 120], "hair_bangs": [525, 60], "back_hair": [560, 90],
        "body_inner": cfg["neckPivot"], "face_base": cfg["headPivot"],
    }
    return parts
