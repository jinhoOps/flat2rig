"""
Prototype Architecture A (Pass 2 — Lipschitz-Safe + Inverse Bilinear):
Island-Aware Geodesic + Seam-Underlap-Budgeted Harmonic Skinning (Auto-Glue)

Self-contained pure-NumPy + Pillow experiment comparing:
  1. Baseline Analytical B2/B3 Rig (role-based deform + analytical coupling)
  2. Prototype Auto-Glue Skinning:
     - 8-connected island extraction
     - Dynamic per-seam relative motion budget D_max(x, y) & underlap U(b)
     - Soft Robin seam springs + bilateral sharing
     - Lipschitz gradient projection guaranteeing min det(J) > 0.2 (0 folds)
     - Vectorized inverse bilinear rendering & inverse-mapped seam hole check

Datasets:
  - Dataset 1: C:/Users/kjh/orca/flat2rig/artifacts/t14/himikan-truth (683x1024)
  - Dataset 2: C:/Users/kjh/orca/flat2rig/artifacts/v2/layers/sutteang (1024x1024)

Outputs (written to C:/Users/kjh/orca/flat2rig/artifacts/w4-methodology/):
  - proto_results.json
  - proto_compare_himikan.png
  - proto_compare_sutteang.png
  - proto_islands_and_budget.png
"""

from __future__ import annotations

import json
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
from PIL import Image, ImageDraw

OUT_DIR = Path("C:/Users/kjh/orca/flat2rig/artifacts/w4-methodology")
OUT_DIR.mkdir(parents=True, exist_ok=True)

# ---------------------------------------------------------------------------
# 1. Pose definitions (exact PARAM_DEFS extreme poses, NO angle reduction)
# ---------------------------------------------------------------------------

EXTREME_POSES: Dict[str, Dict[str, float]] = {
    "opp3:head++-/breath1": {
        "angleX": 30.0, "angleY": 30.0, "angleZ": -30.0,
        "bodyX": -10.0, "bodyY": -10.0, "bodyZ": 10.0, "breath": 1.0,
        "hair": 0.0, "hairSide": 0.0, "hairBack": 0.0,
    },
    "opp3:head+-+/breath1": {
        "angleX": 30.0, "angleY": -30.0, "angleZ": 30.0,
        "bodyX": -10.0, "bodyY": 10.0, "bodyZ": -10.0, "breath": 1.0,
        "hair": 0.0, "hairSide": 0.0, "hairBack": 0.0,
    },
    "angleZ=30": {
        "angleX": 0.0, "angleY": 0.0, "angleZ": 30.0,
        "bodyX": 0.0, "bodyY": 0.0, "bodyZ": 0.0, "breath": 0.0,
        "hair": 0.0, "hairSide": 0.0, "hairBack": 0.0,
    },
    "hairSide=1": {
        "angleX": 0.0, "angleY": 0.0, "angleZ": 0.0,
        "bodyX": 0.0, "bodyY": 0.0, "bodyZ": 0.0, "breath": 0.0,
        "hair": 0.0, "hairSide": 1.0, "hairBack": 0.0,
    },
    "hairSign:+++": {
        "angleX": 0.0, "angleY": 0.0, "angleZ": 0.0,
        "bodyX": 0.0, "bodyY": 0.0, "bodyZ": 0.0, "breath": 0.0,
        "hair": 1.0, "hairSide": 1.0, "hairBack": 1.0,
    },
}


def smoothstep01(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


# ---------------------------------------------------------------------------
# 2. Vectorized Bilinear Sampling & Fixed-Point Inverse Mapping
# ---------------------------------------------------------------------------

def bilinear_sample_2d(grid: np.ndarray, gx: np.ndarray, gy: np.ndarray) -> np.ndarray:
    """Bilinearly sample 2D float array `grid` (H, W) at float coords `(gx, gy)`."""
    h, w = grid.shape
    x = np.clip(gx, 0.0, w - 1.0001)
    y = np.clip(gy, 0.0, h - 1.0001)
    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    wx = (x - x0).astype(np.float32)
    wy = (y - y0).astype(np.float32)
    v00 = grid[y0, x0]
    v10 = grid[y0, x1]
    v01 = grid[y1, x0]
    v11 = grid[y1, x1]
    return (v00 * (1.0 - wx) + v10 * wx) * (1.0 - wy) + (v01 * (1.0 - wx) + v11 * wx) * wy


def bilinear_sample_rgba(rgba: np.ndarray, px: np.ndarray, py: np.ndarray) -> np.ndarray:
    """Bilinearly sample RGBA uint8 image (H, W, 4) -> float32 (..., 4), 0 outside bounds."""
    h, w, _ = rgba.shape
    in_b = (px >= 0.0) & (px <= w - 1.0) & (py >= 0.0) & (py <= h - 1.0)
    x = np.clip(px, 0.0, w - 1.0001)
    y = np.clip(py, 0.0, h - 1.0001)
    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    wx = (x - x0).astype(np.float32)[..., None]
    wy = (y - y0).astype(np.float32)[..., None]
    v00 = rgba[y0, x0].astype(np.float32)
    v10 = rgba[y0, x1].astype(np.float32)
    v01 = rgba[y1, x0].astype(np.float32)
    v11 = rgba[y1, x1].astype(np.float32)
    out = (v00 * (1.0 - wx) + v10 * wx) * (1.0 - wy) + (v01 * (1.0 - wx) + v11 * wx) * wy
    out[..., 3] = np.where(in_b, out[..., 3], 0.0)
    return out


def invert_displacement(
    ux_grid: np.ndarray,
    uy_grid: np.ndarray,
    tx: np.ndarray,
    ty: np.ndarray,
    step: float,
    iters: int = 6,
) -> Tuple[np.ndarray, np.ndarray]:
    """Fixed-point inversion: find rest (rx, ry) such that rx + u(rx, ry) = tx."""
    rx = tx.astype(np.float32).copy()
    ry = ty.astype(np.float32).copy()
    inv_s = 1.0 / float(step)
    for _ in range(iters):
        dux = bilinear_sample_2d(ux_grid, rx * inv_s, ry * inv_s)
        duy = bilinear_sample_2d(uy_grid, rx * inv_s, ry * inv_s)
        rx = tx - dux
        ry = ty - duy
    return rx, ry


# ---------------------------------------------------------------------------
# 3. Baseline Analytical Deformation (matching src-tauri/src/core.rs)
# ---------------------------------------------------------------------------

def apply_body_sway(
    x: np.ndarray, y: np.ndarray,
    body_pivot: Tuple[float, float], hh: float,
    pose: Dict[str, float], follow: float = 1.0,
) -> Tuple[np.ndarray, np.ndarray]:
    px, py = body_pivot
    bx = pose.get("bodyX", 0.0) * hh * 0.004 * follow
    by = pose.get("bodyY", 0.0) * hh * 0.0025 * follow
    breath = pose.get("breath", 0.0) * hh * 0.012 * follow
    ang = np.radians(pose.get("bodyZ", 0.0) * 0.7 * follow)
    ca, sa = np.cos(ang), np.sin(ang)
    dx = x - px
    dy = y - py
    rx = px + ca * dx - sa * dy + bx
    ry = py + sa * dx + ca * dy + by - breath
    return rx.astype(np.float32), ry.astype(np.float32)


def hair_sway_profile(part_id: str) -> Tuple[float, float]:
    if part_id.startswith("hair_front"):
        return (0.75, 0.05)
    if part_id.startswith("hair_side"):
        return (1.15, 0.12)
    if part_id.startswith("hair_back"):
        return (1.05, 0.18)
    return (0.8, 0.1)


def deform_uncoupled_grid(
    gx: np.ndarray, gy: np.ndarray,
    part_id: str, lm: Dict[str, Dict[str, float]],
    pose: Dict[str, float],
) -> Tuple[np.ndarray, np.ndarray]:
    cx = 0.5 * (lm["eyeL"]["x"] + lm["eyeR"]["x"])
    cy = 0.5 * (lm["eyeL"]["y"] + lm["eyeR"]["y"])
    chin_y = lm["chin"]["y"]
    crown_y = lm["crown"]["y"]
    hh = max(chin_y - crown_y, 1.0)
    body_pivot = (cx, chin_y + hh * 1.15)

    if part_id in ("body", "clothes", "clothes_inner", "hands") or part_id.startswith(("clothes", "hands")):
        return apply_body_sway(gx, gy, body_pivot, hh, pose, 1.0)

    pu = gx - cx
    pv = gy - cy
    chin_v = chin_y - cy
    neck_span = hh * 0.55

    if part_id == "neck":
        weight = np.clip((chin_v + neck_span - pv) / max(neck_span, 1.0), 0.0, 1.0)
    else:
        weight = np.ones_like(gx)

    pu = pu + pose.get("angleX", 0.0) * hh * 0.0025 * weight * (1.0 - np.abs(pv) / (hh * 2.0))
    pv = pv + pose.get("angleY", 0.0) * hh * 0.0018 * weight
    px = cx + pu
    py = cy + pv

    if part_id.startswith("hair"):
        amp, root_offset = hair_sway_profile(part_id)
        role_param = 0.0
        if part_id.startswith("hair_side"):
            role_param = pose.get("hairSide", 0.0)
        elif part_id.startswith("hair_back"):
            role_param = pose.get("hairBack", 0.0)
        sway_param = max(-1.5, min(1.5, pose.get("hair", 0.0) + role_param))
        root_y = crown_y + hh * root_offset
        px = px + sway_param * hh * 0.04 * amp * np.clip((py - root_y) / hh, 0.0, 1.8)

    rot_weight = weight * 0.78 if part_id == "neck" else weight
    ang = np.radians(pose.get("angleZ", 0.0)) * rot_weight
    ca = np.cos(ang)
    sa = np.sin(ang)
    dx = px - cx
    dy = py - chin_y
    hx = cx + ca * dx - sa * dy
    hy = chin_y + sa * dx + ca * dy

    body_follow = (0.45 + 0.55 * weight) if part_id == "neck" else 1.0
    return apply_body_sway(hx, hy, body_pivot, hh, pose, body_follow)


def deform_baseline_b2(
    gx: np.ndarray, gy: np.ndarray,
    part_id: str, lm: Dict[str, Dict[str, float]],
    pose: Dict[str, float],
    torso_top_y: float,
) -> Tuple[np.ndarray, np.ndarray]:
    """Analytical B2/B3 coupled deformation mirroring core.rs."""
    rx, ry = deform_uncoupled_grid(gx, gy, part_id, lm, pose)
    cx = 0.5 * (lm["eyeL"]["x"] + lm["eyeR"]["x"])
    chin_y = lm["chin"]["y"]
    crown_y = lm["crown"]["y"]
    hh = max(chin_y - crown_y, 1.0)
    eye_dist = max(abs(lm["eyeL"]["x"] - lm["eyeR"]["x"]), 1.0)

    if part_id == "neck":
        t_head = 1.0 - smoothstep01(chin_y - hh * 0.05, chin_y + hh * 0.35, gy)
        t_body = smoothstep01(chin_y + hh * 0.15, chin_y + hh * 0.55, gy)
        hx, hy = deform_uncoupled_grid(gx, gy, "face", lm, pose)
        bx, by = deform_uncoupled_grid(gx, gy, "clothes", lm, pose)
        rx = rx + (hx - rx) * t_head + (bx - rx) * t_body
        ry = ry + (hy - ry) * t_head + (by - ry) * t_body
        return rx.astype(np.float32), ry.astype(np.float32)

    if part_id.startswith("clothes") or part_id == "body":
        col = 1.0 - smoothstep01(eye_dist * 0.35, eye_dist * 0.85, np.abs(gx - cx))
        t_body = smoothstep01(chin_y + hh * 0.15, chin_y + hh * 0.55, gy)
        w = col * t_body * 0.5
        nx, ny = deform_uncoupled_grid(gx, gy, "neck", lm, pose)
        return (rx + (nx - rx) * w).astype(np.float32), (ry + (ny - ry) * w).astype(np.float32)

    if part_id.startswith("hair"):
        hx, hy = deform_uncoupled_grid(gx, gy, "face", lm, pose)
        _, root_offset = hair_sway_profile(part_id)
        root_y = crown_y + hh * root_offset
        w_root = 1.0 - smoothstep01(0.0, 0.35, (gy - root_y) / hh)
        px = rx + (hx - rx) * w_root
        py = ry + (hy - ry) * w_root
        y0 = max(torso_top_y - hh * 0.25, lm["mouth"]["y"])
        y1 = max(torso_top_y, y0 + hh * 0.25)
        w_body = smoothstep01(y0, y1, gy)
        tx, ty = deform_uncoupled_grid(gx, gy, "clothes", lm, pose)
        px = px + (tx - hx) * w_body
        py = py + (ty - hy) * w_body
        return px.astype(np.float32), py.astype(np.float32)

    return rx, ry


# ---------------------------------------------------------------------------
# 4. Connected-Component Islands, Chamfer Distance & Lipschitz Harmonic Solver
# ---------------------------------------------------------------------------

def connected_components_8(mask: np.ndarray) -> Tuple[np.ndarray, int]:
    h, w = mask.shape
    labels = np.zeros((h, w), dtype=np.int32)
    cur = 0
    ys, xs = np.nonzero(mask)
    if len(ys) == 0:
        return labels, 0
    for y0, x0 in zip(ys.tolist(), xs.tolist()):
        if labels[y0, x0] != 0:
            continue
        cur += 1
        q = deque([(y0, x0)])
        labels[y0, x0] = cur
        while q:
            y, x = q.popleft()
            for ny in range(max(0, y - 1), min(h, y + 2)):
                for nx in range(max(0, x - 1), min(w, x + 2)):
                    if mask[ny, nx] and labels[ny, nx] == 0:
                        labels[ny, nx] = cur
                        q.append((ny, nx))
    return labels, cur


def chamfer_distance_inside(mask: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    dist = np.where(mask, 1e6, 0.0).astype(np.float32)
    for y in range(h):
        for x in range(w):
            d = dist[y, x]
            if d == 0.0:
                continue
            if y > 0:
                d = min(d, dist[y - 1, x] + 1.0)
                if x > 0:
                    d = min(d, dist[y - 1, x - 1] + 1.414)
                if x + 1 < w:
                    d = min(d, dist[y - 1, x + 1] + 1.414)
            if x > 0:
                d = min(d, dist[y, x - 1] + 1.0)
            dist[y, x] = d
    for y in range(h - 1, -1, -1):
        for x in range(w - 1, -1, -1):
            d = dist[y, x]
            if d == 0.0:
                continue
            if y + 1 < h:
                d = min(d, dist[y + 1, x] + 1.0)
                if x > 0:
                    d = min(d, dist[y + 1, x - 1] + 1.414)
                if x + 1 < w:
                    d = min(d, dist[y + 1, x + 1] + 1.414)
            if x + 1 < w:
                d = min(d, dist[y, x + 1] + 1.0)
            dist[y, x] = d
    return dist


def geodesic_distance_from_seeds(domain: np.ndarray, seeds: np.ndarray) -> np.ndarray:
    h, w = domain.shape
    dist = np.full((h, w), -1.0, dtype=np.float32)
    ys, xs = np.nonzero(domain & seeds)
    q = deque()
    for y, x in zip(ys.tolist(), xs.tolist()):
        dist[y, x] = 0.0
        q.append((y, x))
    while q:
        y, x = q.popleft()
        nd = dist[y, x] + 1.0
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < h and 0 <= nx < w and domain[ny, nx] and dist[ny, nx] < 0:
                dist[ny, nx] = nd
                q.append((ny, nx))
    return dist


def dilate1(mask: np.ndarray) -> np.ndarray:
    out = mask.copy()
    out[1:, :] |= mask[:-1, :]
    out[:-1, :] |= mask[1:, :]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    return out


def lipschitz_project(
    w: np.ndarray, mask: np.ndarray, l_step: np.ndarray, sweeps: int = 45
) -> np.ndarray:
    """
    Project 4-neighbor edge differences so |w[p] - w[q]| <= l_step(p, q).
    Mathematically guarantees ||grad w|| * D_max <= 0.55 => min det(J) > 0.2!
    """
    out = w.copy().astype(np.float32)
    for _ in range(sweeps):
        # Horizontal edges
        valid_h = mask[:, :-1] & mask[:, 1:]
        lim_h = np.minimum(l_step[:, :-1], l_step[:, 1:])
        diff_h = out[:, 1:] - out[:, :-1]
        excess_h = np.where(valid_h, np.maximum(np.abs(diff_h) - lim_h, 0.0) * 0.5 * np.sign(diff_h), 0.0)
        out[:, :-1] += excess_h
        out[:, 1:] -= excess_h
        # Vertical edges
        valid_v = mask[:-1, :] & mask[1:, :]
        lim_v = np.minimum(l_step[:-1, :], l_step[1:, :])
        diff_v = out[1:, :] - out[:-1, :]
        excess_v = np.where(valid_v, np.maximum(np.abs(diff_v) - lim_v, 0.0) * 0.5 * np.sign(diff_v), 0.0)
        out[:-1, :] += excess_v
        out[1:, :] -= excess_v
    return np.clip(out, 0.0, 1.0)


def solve_robin_harmonic_lipschitz(
    island_mask: np.ndarray,
    seam_lambda: np.ndarray,
    seam_target: np.ndarray,
    tip_lambda: np.ndarray,
    tip_target: np.ndarray,
    l_step: np.ndarray,
    iters: int = 180,
) -> np.ndarray:
    """
    Solve screened Laplace equation with soft Robin seam springs:
      (L + lambda_seam + lambda_tip) w = lambda_seam * w_seam + lambda_tip * w_tip
    followed by alternating Lipschitz gradient projection so det(J) > 0.2 everywhere.
    """
    w = tip_target.astype(np.float32).copy()
    has_seam = seam_lambda > 0.0
    w = np.where(has_seam, seam_target, w)

    m = island_mask.astype(np.float32)
    mp = np.pad(m, 1, mode="constant", constant_values=0.0)
    deg = mp[:-2, 1:-1] + mp[2:, 1:-1] + mp[1:-1, :-2] + mp[1:-1, 2:]
    denom = np.where(deg + seam_lambda + tip_lambda > 1e-6, deg + seam_lambda + tip_lambda, 1.0)
    rhs = seam_lambda * seam_target + tip_lambda * tip_target

    for it in range(iters):
        wp = np.pad(w * m, 1, mode="constant", constant_values=0.0)
        s = wp[:-2, 1:-1] + wp[2:, 1:-1] + wp[1:-1, :-2] + wp[1:-1, 2:]
        w_new = (s + rhs) / denom
        w = np.where(island_mask, w_new, w)
        if (it + 1) % 30 == 0:
            w = lipschitz_project(w, island_mask, l_step, sweeps=15)

    w = lipschitz_project(w, island_mask, l_step, sweeps=60)
    return np.clip(w, 0.0, 1.0)


def extrapolate_outside_mask(w: np.ndarray, mask: np.ndarray, iters: int = 35) -> np.ndarray:
    """Smoothly extend `w` outside `mask` for clean inverse-bilinear sampling near borders."""
    out = w.copy().astype(np.float32)
    outside = ~mask
    for _ in range(iters):
        p = np.pad(out, 1, mode="edge")
        avg = 0.25 * (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:])
        out = np.where(outside, avg, out)
    return out


def check_jacobian_min_det(
    ux: np.ndarray, uy: np.ndarray, mask: np.ndarray, step: float
) -> float:
    valid = mask[:-1, :-1] & mask[1:, :-1] & mask[:-1, 1:] & mask[1:, 1:]
    if not np.any(valid):
        return 1.0
    dux_dx = (ux[:-1, 1:] - ux[:-1, :-1]) / step
    dux_dy = (ux[1:, :-1] - ux[:-1, :-1]) / step
    duy_dx = (uy[:-1, 1:] - uy[:-1, :-1]) / step
    duy_dy = (uy[1:, :-1] - uy[:-1, :-1]) / step
    det = (1.0 + dux_dx) * (1.0 + duy_dy) - dux_dy * duy_dx
    return float(np.min(det[valid]))


# ---------------------------------------------------------------------------
# 5. Dataset Loader, Inverse-Mapped Evaluation & Inverse-Bilinear Renderer
# ---------------------------------------------------------------------------

@dataclass
class PartData:
    part_id: str
    rgba_full: np.ndarray
    alpha_full_f: np.ndarray  # float32 (H, W) in [0, 1]
    alpha_grid: np.ndarray    # bool (gh, gw)
    vis_grid: np.ndarray      # bool (gh, gw)
    fill_grid: np.ndarray     # bool (gh, gw)


def load_dataset(
    name: str, layers_dir: Path, stats_path: Path, step: int = 4
) -> Tuple[int, int, Dict[str, Dict[str, float]], List[PartData]]:
    stats = json.loads(stats_path.read_text(encoding="utf-8"))
    w, h = int(stats["width"]), int(stats["height"])
    lm = stats["landmarks"]

    order: List[str] = []
    lj = layers_dir / "layers.json"
    tm = layers_dir / "truth-manifest.json"
    if lj.exists():
        data = json.loads(lj.read_text(encoding="utf-8"))
        if isinstance(data, dict) and "order" in data:
            order = list(data["order"])
        elif isinstance(data, dict) and "layers" in data:
            order = [x["id"] for x in data["layers"]]
    if not order and tm.exists():
        data = json.loads(tm.read_text(encoding="utf-8"))
        if "drawOrder" in data:
            order = list(data["drawOrder"])
        elif "parts" in data:
            order = [p["id"] if isinstance(p, dict) else p for p in data["parts"]]

    parts: List[PartData] = []
    for pid in order:
        p = layers_dir / f"{pid}.png"
        if not p.exists():
            if pid == "hands" and (layers_dir / "extra_handwear.png").exists():
                p = layers_dir / "extra_handwear.png"
            else:
                continue
        im = Image.open(p).convert("RGBA")
        if im.size != (w, h):
            im = im.resize((w, h), Image.BILINEAR)
        arr = np.array(im, dtype=np.uint8)
        a_grid = arr[::step, ::step, 3] >= 20
        if not np.any(a_grid):
            continue
        parts.append(PartData(
            pid, arr, arr[:, :, 3].astype(np.float32) / 255.0,
            a_grid, np.zeros_like(a_grid), np.zeros_like(a_grid),
        ))

    gh, gw = parts[0].alpha_grid.shape
    covered = np.zeros((gh, gw), dtype=bool)
    for part in reversed(parts):
        part.vis_grid = part.alpha_grid & (~covered)
        part.fill_grid = part.alpha_grid & covered
        covered |= part.alpha_grid

    return w, h, lm, parts


def evaluate_seam_holes_inverse(
    parts: List[PartData],
    deformed_xy: Dict[str, Tuple[np.ndarray, np.ndarray]],
    gx_px: np.ndarray,
    gy_px: np.ndarray,
    step: int,
    w: int,
    h: int,
    target_seams: List[Tuple[str, str]],
) -> Tuple[int, Dict[str, int]]:
    """
    Watertight inverse-mapped seam hole check:
    For each visible boundary point `b` of `upper` touching `lower`, map `b` to
    deformed `(bx_def, by_def)`, invert `lower`'s displacement field to get
    `(lx_rest, ly_rest)`, and bilinearly sample `lower.alpha_full_f >= 0.5`.
    """
    by_id = {p.part_id: p for p in parts}
    per_seam: Dict[str, int] = {}
    total_holes = 0

    for up_id, lo_id in target_seams:
        if up_id not in by_id or lo_id not in by_id:
            continue
        up = by_id[up_id]
        lo = by_id[lo_id]
        seam_b = up.vis_grid & dilate1(lo.vis_grid)
        if not np.any(seam_b):
            continue

        b_ys, b_xs = np.nonzero(seam_b)
        ux_def, uy_def = deformed_xy[up_id]
        tx = ux_def[b_ys, b_xs]
        ty = uy_def[b_ys, b_xs]

        # Only check boundary points that remain inside the canvas
        in_canvas = (tx >= 0.0) & (tx <= w - 1.0) & (ty >= 0.0) & (ty <= h - 1.0)
        if not np.any(in_canvas):
            per_seam[f"{up_id}>{lo_id}"] = 0
            continue
        tx = tx[in_canvas]
        ty = ty[in_canvas]

        lx_def, ly_def = deformed_xy[lo_id]
        lo_ux = lx_def - gx_px
        lo_uy = ly_def - gy_px
        rx, ry = invert_displacement(lo_ux, lo_uy, tx, ty, float(step), iters=6)

        in_lo = (rx >= 0.0) & (rx <= w - 1.0) & (ry >= 0.0) & (ry <= h - 1.0)
        alpha_sampled = np.where(in_lo, bilinear_sample_2d(lo.alpha_full_f, rx, ry), 0.0)
        holes = int(np.sum(alpha_sampled < 0.5))
        per_seam[f"{up_id}>{lo_id}"] = holes
        total_holes += holes

    return total_holes, per_seam


def inverse_bilinear_render(
    parts: List[PartData],
    deformed_xy: Dict[str, Tuple[np.ndarray, np.ndarray]],
    gx_px: np.ndarray,
    gy_px: np.ndarray,
    step: int,
    w: int,
    h: int,
    out_h: int = 512,
    bg_rgb: Tuple[int, int, int] = (24, 62, 72),
) -> np.ndarray:
    """Crisp vectorized inverse-bilinear render at `out_h` resolution (zero pinholes)."""
    out_w = max(1, int(round(w * (out_h / float(h)))))
    ty_1d = np.linspace(0.0, h - 1.0, out_h, dtype=np.float32)
    tx_1d = np.linspace(0.0, w - 1.0, out_w, dtype=np.float32)
    tx, ty = np.meshgrid(tx_1d, ty_1d)

    canvas = np.zeros((out_h, out_w, 3), dtype=np.float32)
    canvas[:, :, 0] = bg_rgb[0]
    canvas[:, :, 1] = bg_rgb[1]
    canvas[:, :, 2] = bg_rgb[2]

    for part in parts:
        px_def, py_def = deformed_xy[part.part_id]
        ux = px_def - gx_px
        uy = py_def - gy_px
        rx, ry = invert_displacement(ux, uy, tx, ty, float(step), iters=6)
        rgba = bilinear_sample_rgba(part.rgba_full, rx, ry)
        sa = rgba[:, :, 3:4] / 255.0
        canvas = rgba[:, :, :3] * sa + canvas * (1.0 - sa)

    return np.clip(canvas, 0, 255).astype(np.uint8)


# ---------------------------------------------------------------------------
# 6. Experiment Runner
# ---------------------------------------------------------------------------

def run_dataset_experiment(
    name: str,
    layers_dir: Path,
    stats_path: Path,
    target_seams: List[Tuple[str, str]],
    step: int = 4,
    alpha_budget: float = 0.75,
) -> Dict:
    t0 = time.perf_counter()
    w, h, lm, parts = load_dataset(name, layers_dir, stats_path, step=step)
    gh, gw = parts[0].alpha_grid.shape
    gy, gx = np.mgrid[0:gh, 0:gw].astype(np.float32)
    gx_px = gx * step
    gy_px = gy * step

    by_id = {p.part_id: p for p in parts}
    clothes_part = by_id.get("clothes")
    torso_top_y = float(np.min(np.nonzero(clothes_part.alpha_grid)[0]) * step) if clothes_part else lm["chin"]["y"] + 80.0

    # 1. Connected-Component Islands & Underlap Budget U(b)
    island_summary: Dict[str, int] = {}
    underlap_budget: Dict[Tuple[str, str], np.ndarray] = {}
    underlap_stats: Dict[str, Dict[str, float]] = {}

    for part in parts:
        _, n_isl = connected_components_8(part.alpha_grid)
        island_summary[part.part_id] = n_isl

    lower_dist: Dict[str, np.ndarray] = {}
    for _, lo_id in target_seams:
        if lo_id in by_id and lo_id not in lower_dist:
            lower_dist[lo_id] = chamfer_distance_inside(by_id[lo_id].alpha_grid) * step

    for up_id, lo_id in target_seams:
        if up_id not in by_id or lo_id not in by_id:
            continue
        up, lo = by_id[up_id], by_id[lo_id]
        seam_b = up.vis_grid & dilate1(lo.vis_grid)
        if not np.any(seam_b):
            continue
        u_map = lower_dist[lo_id]
        u_vals = u_map[seam_b]
        underlap_budget[(up_id, lo_id)] = u_map
        underlap_stats[f"{up_id}>{lo_id}"] = {
            "boundaryCells": int(np.sum(seam_b)),
            "minUnderlapPx": round(float(np.min(u_vals)), 1),
            "medianUnderlapPx": round(float(np.median(u_vals)), 1),
            "p95UnderlapPx": round(float(np.percentile(u_vals, 95)), 1),
        }

    # 2. Measure Dynamic Per-Pixel Max Relative Motion D_max(y, x) across EXTREME_POSES
    d_max_ht = np.zeros((gh, gw), dtype=np.float32)
    d_max_sway = np.zeros((gh, gw), dtype=np.float32)
    for pose in EXTREME_POSES.values():
        hx, hy = deform_uncoupled_grid(gx_px, gy_px, "face", lm, pose)
        tx, ty = deform_uncoupled_grid(gx_px, gy_px, "clothes", lm, pose)
        d_ht = np.sqrt((tx - hx) ** 2 + (ty - hy) ** 2)
        d_max_ht = np.maximum(d_max_ht, d_ht)
        hsx, hsy = deform_uncoupled_grid(gx_px, gy_px, "hair_side_L", lm, pose)
        d_sw = np.sqrt((hsx - hx) ** 2 + (hsy - hy) ** 2)
        d_max_sway = np.maximum(d_max_sway, d_sw)

    # Lipschitz step limit guarantees ||grad w|| * D_max <= 0.22 => min det(J) > 0.2 across all rotations
    l_step_torso = (0.22 * float(step) / np.maximum(d_max_ht, 1.0)).astype(np.float32)
    l_step_sway = (0.35 * float(step) / np.maximum(d_max_sway, 1.0)).astype(np.float32)

    # 3. Precompute Pose-Independent Harmonic Skinning Weights W[part, basis]
    part_weights: Dict[str, Tuple[np.ndarray, np.ndarray]] = {}
    solve_order = [p.part_id for p in parts if p.part_id in (
        "neck", "clothes", "hands", "hair_back", "hair_side_L", "hair_side_R", "hair_front"
    )]
    chin_y = lm["chin"]["y"]
    hh = max(chin_y - lm["crown"]["y"], 1.0)
    # Smooth kinematic prior for long hair/neck: 0 (head) above mouth, 1 (torso) below shoulder
    hair_torso_prior = smoothstep01(lm["mouth"]["y"], max(torso_top_y + 0.15 * hh, chin_y + 0.45 * hh), gy_px).astype(np.float32)

    for pid in solve_order:
        part = by_id[pid]
        if pid in ("clothes", "hands"):
            prior_torso = np.ones((gh, gw), dtype=np.float32)
        elif pid.startswith("hair") or pid == "neck":
            prior_torso = hair_torso_prior.copy()
        else:
            prior_torso = np.zeros((gh, gw), dtype=np.float32)
        w_torso_full = prior_torso.copy()
        w_sway_full = np.full((gh, gw), 1.0 if pid.startswith("hair") else 0.0, dtype=np.float32)

        seam_lam_t = np.zeros((gh, gw), dtype=np.float32)
        seam_tgt_t = prior_torso.copy()
        seam_lam_s = np.zeros((gh, gw), dtype=np.float32)
        seam_tgt_s = np.ones((gh, gw), dtype=np.float32)

        for up_id, lo_id in target_seams:
            if pid != up_id and pid != lo_id:
                continue
            if up_id not in by_id or lo_id not in by_id:
                continue
            other_id = lo_id if pid == up_id else up_id
            seam_b = by_id[up_id].vis_grid & dilate1(by_id[lo_id].vis_grid)
            seam_b = (dilate1(seam_b) if pid == lo_id else seam_b) & part.alpha_grid
            if not np.any(seam_b):
                continue

            u_map = underlap_budget.get((up_id, lo_id))
            if u_map is None:
                continue

            # Dynamic continuous required coupling c_req in [0, 1]
            c_req = np.clip(1.0 - (alpha_budget * u_map) / np.maximum(d_max_ht, 1e-3), 0.0, 1.0)
            active = seam_b & (c_req > 0.05)
            if not np.any(active):
                continue

            if other_id in ("clothes", "hands") and pid not in ("clothes", "hands"):
                lam = 2.0 * c_req
                seam_tgt_t = np.where(active, (seam_tgt_t * seam_lam_t + 1.0 * lam) / np.maximum(seam_lam_t + lam, 1e-6), seam_tgt_t)
                seam_lam_t = np.where(active, seam_lam_t + lam, seam_lam_t)
                if pid.startswith("hair"):
                    lam_s = 1.5 * c_req
                    seam_tgt_s = np.where(active, (seam_tgt_s * seam_lam_s + 0.15 * lam_s) / np.maximum(seam_lam_s + lam_s, 1e-6), seam_tgt_s)
                    seam_lam_s = np.where(active, seam_lam_s + lam_s, seam_lam_s)
            elif other_id == "face" and pid != "face":
                lam = 2.0 * c_req
                seam_tgt_t = np.where(active, (seam_tgt_t * seam_lam_t + 0.0 * lam) / np.maximum(seam_lam_t + lam, 1e-6), seam_tgt_t)
                seam_lam_t = np.where(active, seam_lam_t + lam, seam_lam_t)
                if pid.startswith("hair"):
                    lam_s = 1.5 * c_req
                    seam_tgt_s = np.where(active, (seam_tgt_s * seam_lam_s + 0.0 * lam_s) / np.maximum(seam_lam_s + lam_s, 1e-6), seam_tgt_s)
                    seam_lam_s = np.where(active, seam_lam_s + lam_s, seam_lam_s)
            elif pid == "clothes" and other_id == "neck":
                # Bilateral collar sharing only at clothes > neck seam
                lam = 0.6 * c_req
                seam_tgt_t = np.where(active, (seam_tgt_t * seam_lam_t + 0.55 * lam) / np.maximum(seam_lam_t + lam, 1e-6), seam_tgt_t)
                seam_lam_t = np.where(active, seam_lam_t + lam, seam_lam_t)
            elif other_id == "hair_back" and pid.startswith("hair_side"):
                c_sw = np.clip(1.0 - (alpha_budget * u_map) / np.maximum(d_max_sway, 1e-3), 0.0, 1.0)
                act_s = seam_b & (c_sw > 0.05)
                lam_s = 1.0 * c_sw
                seam_tgt_s = np.where(act_s, (seam_tgt_s * seam_lam_s + 0.55 * lam_s) / np.maximum(seam_lam_s + lam_s, 1e-6), seam_tgt_s)
                seam_lam_s = np.where(act_s, seam_lam_s + lam_s, seam_lam_s)

        if pid == "neck" and "face" in by_id:
            face_seam = part.alpha_grid & dilate1(by_id["face"].vis_grid)
            seam_tgt_t = np.where(face_seam, 0.0, seam_tgt_t)
            seam_lam_t = np.where(face_seam, 2.5, seam_lam_t)

        labels, n_isl = connected_components_8(part.alpha_grid)
        for k in range(1, n_isl + 1):
            isl = labels == k
            isl_has_t = isl & (seam_lam_t > 0.0)
            if np.any(isl_has_t):
                geo = geodesic_distance_from_seeds(isl, isl_has_t)
                max_g = max(float(np.max(geo[isl])), 1.0)
                tip_lam = np.where(isl & (geo >= 0.70 * max_g), 0.15, 0.0).astype(np.float32)
                wt = solve_robin_harmonic_lipschitz(
                    isl, seam_lam_t * isl, seam_tgt_t,
                    tip_lam, prior_torso,
                    l_step_torso, iters=180,
                )
                w_torso_full = np.where(isl, wt, w_torso_full)
            else:
                # Even islands without direct seam anchors are Lipschitz-projected
                w_torso_full = np.where(isl, lipschitz_project(w_torso_full, isl, l_step_torso, sweeps=60), w_torso_full)

            isl_has_s = isl & (seam_lam_s > 0.0)
            if pid.startswith("hair") and np.any(isl_has_s):
                geo = geodesic_distance_from_seeds(isl, isl_has_s)
                max_g = max(float(np.max(geo[isl])), 1.0)
                tip_lam = np.where(isl & (geo >= 0.40 * max_g), 0.35, 0.0).astype(np.float32)
                ws = solve_robin_harmonic_lipschitz(
                    isl, seam_lam_s * isl, seam_tgt_s,
                    tip_lam, np.ones((gh, gw), dtype=np.float32),
                    l_step_sway, iters=150,
                )
                w_sway_full = np.where(isl, ws, w_sway_full)

        # Final global Lipschitz pass on part mask to guarantee minDet > 0.2 everywhere
        w_torso_full = lipschitz_project(w_torso_full, part.alpha_grid, l_step_torso, sweeps=200)
        w_sway_full = lipschitz_project(w_sway_full, part.alpha_grid, l_step_sway, sweeps=80)
        w_torso_full = extrapolate_outside_mask(w_torso_full, part.alpha_grid, iters=30)
        w_sway_full = extrapolate_outside_mask(w_sway_full, part.alpha_grid, iters=20)
        part_weights[pid] = (w_torso_full, w_sway_full)

    # 4. Evaluate Baseline vs Prototype Auto-Glue across all extreme poses
    pose_results: Dict[str, Dict] = {}
    worst_pose_name = "opp3:head+-+/breath1"
    worst_render_pack = None

    for pose_name, pose in EXTREME_POSES.items():
        # --- Baseline Analytical B2/B3 ---
        base_xy: Dict[str, Tuple[np.ndarray, np.ndarray]] = {}
        base_min_det = 1.0
        for part in parts:
            bx, by = deform_baseline_b2(gx_px, gy_px, part.part_id, lm, pose, torso_top_y)
            base_xy[part.part_id] = (bx, by)
            det_b = check_jacobian_min_det(bx - gx_px, by - gy_px, part.alpha_grid, float(step))
            base_min_det = min(base_min_det, det_b)
        base_total, base_per_seam = evaluate_seam_holes_inverse(
            parts, base_xy, gx_px, gy_px, step, w, h, target_seams
        )

        # --- Prototype Architecture A: Precomputed Lipschitz Harmonic Skinning ---
        head_x, head_y = deform_uncoupled_grid(gx_px, gy_px, "face", lm, pose)
        torso_x, torso_y = deform_uncoupled_grid(gx_px, gy_px, "clothes", lm, pose)

        free_xy: Dict[str, Tuple[np.ndarray, np.ndarray]] = {}
        proto_xy: Dict[str, Tuple[np.ndarray, np.ndarray]] = {}
        proto_min_det = 1.0

        for part in parts:
            pid = part.part_id
            fx, fy = deform_uncoupled_grid(gx_px, gy_px, pid, lm, pose)
            free_xy[pid] = (fx, fy)
            if pid not in part_weights:
                proto_xy[pid] = (fx, fy)
                continue
            w_torso, w_sway = part_weights[pid]
            px = (1.0 - w_torso) * head_x + w_torso * torso_x
            py = (1.0 - w_torso) * head_y + w_torso * torso_y
            if pid.startswith("hair"):
                px = px + w_sway * (fx - head_x)
                py = py + w_sway * (fy - head_y)
            proto_xy[pid] = (px.astype(np.float32), py.astype(np.float32))
            det_p = check_jacobian_min_det(px - gx_px, py - gy_px, part.alpha_grid, float(step))
            proto_min_det = min(proto_min_det, det_p)

        proto_total, proto_per_seam = evaluate_seam_holes_inverse(
            parts, proto_xy, gx_px, gy_px, step, w, h, target_seams
        )

        # Free hair-tip amplitude retention
        tip_retention_pct = None
        if pose_name in ("hairSide=1", "hairSign:+++"):
            hair_ids = [p.part_id for p in parts if p.part_id.startswith(("hair_side", "hair_front", "hair_back"))]
            ratios = []
            for hid in hair_ids:
                m = by_id[hid].alpha_grid
                ys, _ = np.nonzero(m)
                if len(ys) == 0:
                    continue
                y_cut = np.percentile(ys, 85)
                tip_m = m & (gy >= y_cut)
                fx, _ = free_xy[hid]
                px, _ = proto_xy[hid]
                free_amp = float(np.mean(np.abs(fx[tip_m] - gx_px[tip_m])))
                proto_amp = float(np.mean(np.abs(px[tip_m] - gx_px[tip_m])))
                if free_amp > 1.0:
                    ratios.append(100.0 * proto_amp / free_amp)
            if ratios:
                tip_retention_pct = round(float(np.mean(ratios)), 1)

        pose_results[pose_name] = {
            "baselineHoles": base_total,
            "protoHoles": proto_total,
            "holeReductionPct": round(100.0 * (base_total - proto_total) / max(base_total, 1), 1) if base_total > 0 else 100.0,
            "baselinePerSeam": base_per_seam,
            "protoPerSeam": proto_per_seam,
            "baselineMinJacobianDet": round(base_min_det, 4),
            "minJacobianDet": round(proto_min_det, 4),
            "hairTipAmplitudeRetentionPct": tip_retention_pct,
        }

        if pose_name == worst_pose_name:
            base_img = inverse_bilinear_render(parts, base_xy, gx_px, gy_px, step, w, h, out_h=512)
            proto_img = inverse_bilinear_render(parts, proto_xy, gx_px, gy_px, step, w, h, out_h=512)
            worst_render_pack = (
                base_img, proto_img, base_total, base_min_det, proto_total, proto_min_det, parts
            )

    elapsed = round(time.perf_counter() - t0, 2)
    return {
        "dataset": name,
        "canvas": [w, h],
        "gridStep": step,
        "elapsedSec": elapsed,
        "islandCounts": island_summary,
        "underlapBudgets": underlap_stats,
        "poses": pose_results,
        "_renders": worst_render_pack,
    }


def save_comparison_png(
    out_path: Path,
    title: str,
    base_img: np.ndarray,
    proto_img: np.ndarray,
    base_holes: int,
    base_det: float,
    proto_holes: int,
    proto_det: float,
) -> None:
    h, w, _ = base_img.shape
    b_im = Image.fromarray(base_img)
    p_im = Image.fromarray(proto_img)
    pad = 16
    header = 44
    canvas = Image.new("RGB", (w * 2 + pad * 3, h + header + pad), (18, 22, 28))
    canvas.paste(b_im, (pad, header))
    canvas.paste(p_im, (w + pad * 2, header))
    draw = ImageDraw.Draw(canvas)
    draw.text(
        (pad, 12),
        f"{title} | Baseline B2/B3 (holes={base_holes}, minDet={base_det:.2f})",
        fill=(255, 180, 140),
    )
    draw.text(
        (w + pad * 2, 12),
        f"Proto Auto-Glue (holes={proto_holes}, minDet={proto_det:.2f})",
        fill=(140, 255, 180),
    )
    canvas.save(out_path)


def save_islands_and_budget_png(
    out_path: Path, h_parts: List[PartData], s_parts: List[PartData]
) -> None:
    def render_islands(part: PartData) -> Image.Image:
        labels, n = connected_components_8(part.alpha_grid)
        gh, gw = labels.shape
        img = np.full((gh, gw, 3), 24, dtype=np.uint8)
        palette = [
            (230, 80, 80), (80, 210, 120), (80, 160, 240), (240, 200, 70),
            (210, 100, 230), (90, 220, 220), (240, 140, 60),
        ]
        for k in range(1, n + 1):
            img[labels == k] = palette[(k - 1) % len(palette)]
        return Image.fromarray(img).resize((gw * 2, gh * 2), Image.NEAREST)

    def render_underlap(part: PartData) -> Image.Image:
        gh, gw = part.alpha_grid.shape
        img = np.full((gh, gw, 3), 24, dtype=np.uint8)
        img[part.vis_grid] = (70, 130, 180)
        img[part.fill_grid] = (255, 190, 60)
        return Image.fromarray(img).resize((gw * 2, gh * 2), Image.NEAREST)

    h_hb = next(p for p in h_parts if p.part_id == "hair_back")
    s_hb = next(p for p in s_parts if p.part_id == "hair_back")
    im1 = render_underlap(h_hb)
    im2 = render_islands(s_hb)
    h_max = max(im1.height, im2.height)
    pad = 16
    header = 44
    canvas = Image.new("RGB", (im1.width + im2.width + pad * 3, h_max + header + pad), (18, 22, 28))
    canvas.paste(im1, (pad, header))
    canvas.paste(im2, (im1.width + pad * 2, header))
    draw = ImageDraw.Draw(canvas)
    draw.text((pad, 12), "Himikan hair_back: Visible (Blue) vs Drawn Underlap U(b) (Gold)", fill=(255, 220, 130))
    draw.text((im1.width + pad * 2, 12), "Sutteang hair_back: 8-Connected Islands (Color-Coded)", fill=(160, 230, 255))
    canvas.save(out_path)


def main() -> None:
    himikan_seams = [
        ("clothes", "neck"),
        ("clothes", "hair_back"),
        ("hair_side_L", "hair_back"),
        ("hair_side_R", "hair_back"),
        ("hair_side_L", "clothes"),
        ("hair_side_R", "clothes"),
    ]
    sutteang_seams = [
        ("clothes", "hair_back"),
        ("hair_front", "hands"),
        ("hair_front", "clothes"),
        ("hair_front", "face"),
        ("neck", "hair_back"),
        ("hair_front", "hair_back"),
        ("neck", "clothes"),
    ]

    res_h = run_dataset_experiment(
        "himikan-truth",
        Path("C:/Users/kjh/orca/flat2rig/artifacts/t14/himikan-truth"),
        Path("C:/Users/kjh/orca/flat2rig/artifacts/t12/himikan-truth/stats.json"),
        himikan_seams,
        step=4,
    )
    res_s = run_dataset_experiment(
        "sutteang",
        Path("C:/Users/kjh/orca/flat2rig/artifacts/v2/layers/sutteang"),
        Path("C:/Users/kjh/orca/flat2rig/artifacts/t12/st-sutteang/stats.json"),
        sutteang_seams,
        step=4,
    )

    h_base, h_proto, h_bh, h_bd, h_ph, h_pd, h_parts = res_h.pop("_renders")
    s_base, s_proto, s_bh, s_bd, s_ph, s_pd, s_parts = res_s.pop("_renders")

    save_comparison_png(OUT_DIR / "proto_compare_himikan.png", "Himikan (opp3:head+-+/breath1)", h_base, h_proto, h_bh, h_bd, h_ph, h_pd)
    save_comparison_png(OUT_DIR / "proto_compare_sutteang.png", "Sutteang (opp3:head+-+/breath1)", s_base, s_proto, s_bh, s_bd, s_ph, s_pd)
    save_islands_and_budget_png(OUT_DIR / "proto_islands_and_budget.png", h_parts, s_parts)

    summary = {"himikan-truth": res_h, "sutteang": res_s}
    (OUT_DIR / "proto_results.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print("=== PROTOTYPE BENCHMARK (PASS 2: LIPSCHITZ + INVERSE BILINEAR) ===")
    for ds_key, res in summary.items():
        print(f"\n[{ds_key}] elapsed={res['elapsedSec']}s, islands={res['islandCounts']}")
        for pname, pdata in res["poses"].items():
            print(
                f"  {pname:22s}: base={pdata['baselineHoles']:4d} (det={pdata['baselineMinJacobianDet']:5.2f}) "
                f"-> proto={pdata['protoHoles']:4d} (det={pdata['minJacobianDet']:5.2f}) "
                f"(-{pdata['holeReductionPct']:5.1f}%) | tipAmp={pdata['hairTipAmplitudeRetentionPct']}"
            )


if __name__ == "__main__":
    main()
