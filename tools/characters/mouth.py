"""Mouth: the drawn mouth stays as `mouth_closed` (rest); the open mouth is drawn in code to match it."""

import numpy as np

import lib


def rot(center, angle, pts):
    c, s = np.cos(np.radians(angle)), np.sin(np.radians(angle))
    return [(center[0] + x * c - y * s, center[1] + x * s + y * c) for x, y in pts]


def build_mouth(cfg, original, skin, hair_mask):
    shape = original.shape[:2]
    rgb = original[..., :3]
    zone = lib.poly_mask(shape, cfg["zone"]) > 0.5
    under = lib.harmonic(skin, zone, ~zone & ~hair_mask)
    closed = lib.unmix(rgb, under, strong=0.18, floor=0.025)
    closed[..., 3] *= zone & ~hair_mask

    cx, cy = cfg["center"]
    w, h, ang = cfg["width"], cfg["height"], cfg["angle"]
    # Upper lip nearly flat, lower lip round: a small open anime mouth.
    k = cfg.get("line", w / 34.0)  # outline thickness grows with the picture
    outline = [(-w * 0.46, -h * 0.20), (-w * 0.24, -h * 0.34), (0, -h * 0.33), (w * 0.24, -h * 0.34), (w * 0.46, -h * 0.20),
               (w * 0.36, h * 0.24), (0, h * 0.46), (-w * 0.36, h * 0.24)]
    pts = rot((cx, cy), ang, outline)
    hole = lib.poly_mask(shape, pts)
    lip = np.array(cfg["lip"], np.float32) / 255
    cav = np.array(cfg["cavity"], np.float32) / 255
    tongue_c = np.array(cfg["tongue"], np.float32) / 255
    yy = np.mgrid[0 : shape[0], 0 : shape[1]][0]
    t = np.clip((yy - (cy - h / 2)) / h, 0, 1)[..., None]
    cavity = lib.layer(np.clip(cav * (0.78 + 0.5 * t), 0, 1).astype(np.float32), hole)
    if cfg.get("teeth"):
        upper = hole * (yy < cy - h * 0.14)
        cavity = lib.over(lib.layer(np.ones(shape + (3,), np.float32) * np.array([0.97, 0.94, 0.96], np.float32), upper * 0.95), cavity)
    tcenter = rot((cx, cy), ang, [(0, h * 0.34)])[0]
    tongue = lib.layer(np.ones(shape + (3,), np.float32) * tongue_c, lib.ellipse_mask(shape, tcenter, w * 0.30, h * 0.24, ang, soft=1.5))
    ring = lib.stroke_mask(shape, pts + [pts[0], pts[1]], [v * k for v in (2.2, 2.2, 1.6, 2.4, 1.8, 1.6, 1.6, 2.0, 2.2)])
    lips = lib.layer(np.ones(shape + (3,), np.float32) * lip, ring * 0.92)
    return {"mouth_cavity": cavity, "mouth_tongue": tongue, "mouth_lip_open": lips, "mouth_closed": closed}, under, zone
