import Delaunator from "delaunator";
import {
  PART_DEFS,
  REST,
  inferPartRole,
  isHairPart,
  type Landmarks,
  type Mesh,
  type Parameters,
  type Part,
  type Point,
} from "./types";
import { POSE_ENVELOPE, type EnvelopePose } from "./rig/poseEnvelope";

export const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, v));

/** Cover every texel in preview; transparent pixels keep holes transparent.
 * Exported topology remains the boundary-validated mesh from meshFor/Rust.
 */
export function textureMesh(mask: Uint8Array, w: number, h: number): Mesh {
  const box = bounds(mask, w, h);
  if (!box) return { vertices: [], triangles: [], uv: [] };
  const steps = 8,
    vertices: Point[] = [],
    triangles: number[] = [];
  for (let y = 0; y <= steps; y++)
    for (let x = 0; x <= steps; x++)
      vertices.push({
        x: box.left + (box.width * x) / steps,
        y: box.top + (box.height * y) / steps,
      });
  for (let y = 0; y < steps; y++)
    for (let x = 0; x < steps; x++) {
      const a = y * (steps + 1) + x,
        b = a + 1,
        c = a + steps + 1,
        d = c + 1;
      triangles.push(a, b, c, b, d, c);
    }
  return {
    vertices,
    triangles,
    uv: vertices.map((p) => ({ x: p.x / w, y: p.y / h })),
  };
}
export function defaultLandmarks(w: number, h: number): Landmarks {
  return {
    eyeR: { x: w * 0.39, y: h * 0.31 },
    eyeL: { x: w * 0.61, y: h * 0.31 },
    mouth: { x: w * 0.5, y: h * 0.415 },
    chin: { x: w * 0.5, y: h * 0.48 },
    crown: { x: w * 0.5, y: h * 0.08 },
  };
}
export function faceBoxLandmarks(a: Point, b: Point): Landmarks {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y),
    w = Math.abs(a.x - b.x),
    h = Math.abs(a.y - b.y);
  return {
    eyeR: { x: x + w * 0.28, y: y + h * 0.52 },
    eyeL: { x: x + w * 0.72, y: y + h * 0.52 },
    mouth: { x: x + w * 0.5, y: y + h * 0.81 },
    chin: { x: x + w * 0.5, y: y + h },
    crown: { x: x + w * 0.5, y },
  };
}
/** Border-connected color flood, deliberately limited to simple backgrounds. */
export function foregroundMask(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  tolerance: number,
): Uint8Array {
  const n = w * h,
    mask = new Uint8Array(n),
    seen = new Uint8Array(n),
    queue = new Int32Array(n);
  for (let i = 0; i < n; i++) mask[i] = data[i * 4 + 3];
  if (tolerance <= 0) return mask;
  const samples = [0, w - 1, (h - 1) * w, n - 1].map((i) => [
    data[i * 4],
    data[i * 4 + 1],
    data[i * 4 + 2],
  ]);
  let start = 0,
    end = 0;
  const visit = (i: number) => {
    if (seen[i]) return;
    seen[i] = 1;
    const k = i * 4;
    if (
      mask[i] < 4 ||
      samples.some(
        (c) =>
          Math.hypot(data[k] - c[0], data[k + 1] - c[1], data[k + 2] - c[2]) <
          tolerance,
      )
    ) {
      queue[end++] = i;
      mask[i] = 0;
    }
  };
  for (let x = 0; x < w; x++) {
    visit(x);
    visit((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    visit(y * w);
    visit(y * w + w - 1);
  }
  while (start < end) {
    const i = queue[start++],
      x = i % w;
    if (x > 0) visit(i - 1);
    if (x + 1 < w) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < n - w) visit(i + w);
  }
  return mask;
}
const ellipse = (
  x: number,
  y: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
) => ((x - cx) / Math.max(1, rx)) ** 2 + ((y - cy) / Math.max(1, ry)) ** 2 <= 1;
interface HeadFrame {
  originX: number;
  originY: number;
  exX: number;
  exY: number;
  eyX: number;
  eyY: number;
  eyeDist: number;
  hh: number;
  chinV: number;
  crownV: number;
}

export function buildHeadFrame(lm: Landmarks, w: number, h: number): HeadFrame {
  const originX = (lm.eyeL.x + lm.eyeR.x) / 2;
  const originY = (lm.eyeL.y + lm.eyeR.y) / 2;
  const dx = lm.eyeL.x - lm.eyeR.x;
  const dy = lm.eyeL.y - lm.eyeR.y;
  const rawLen = Math.hypot(dx, dy);
  const eyeDist = Math.max(1, w * 0.05, rawLen);
  const exX = rawLen > 1e-4 && dx >= 0 ? dx / rawLen : 1;
  const exY = rawLen > 1e-4 && dx >= 0 ? dy / rawLen : 0;
  const eyX = -exY;
  const eyY = exX;
  const crownV = (lm.crown.x - originX) * eyX + (lm.crown.y - originY) * eyY;
  const chinV = (lm.chin.x - originX) * eyX + (lm.chin.y - originY) * eyY;
  const hh = Math.max(1, h * 0.12, lm.chin.y - lm.crown.y, chinV - crownV);
  return {
    originX,
    originY,
    exX,
    exY,
    eyX,
    eyY,
    eyeDist,
    hh,
    chinV,
    crownV,
  };
}

export function toHeadLocal(hf: HeadFrame, x: number, y: number): [number, number] {
  const dx = x - hf.originX;
  const dy = y - hf.originY;
  return [dx * hf.exX + dy * hf.exY, dx * hf.eyX + dy * hf.eyY];
}

export function toHeadWorld(hf: HeadFrame, u: number, v: number): [number, number] {
  return [
    hf.originX + hf.exX * u + hf.eyX * v,
    hf.originY + hf.exY * u + hf.eyY * v,
  ];
}

/** Geometric starting masks. Not a trained semantic segmentation model. */
export function separate(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  lm: Landmarks,
  tolerance = 32,
): Part[] {
  const parts = PART_DEFS.map(([id, name, group, color]) => ({
    id,
    name,
    group,
    color,
    visible: true,
    status: "draft" as const,
    mask: new Uint8Array(w * h),
  }));
  const indices = new Map<string, number>(parts.map((p, i) => [p.id, i]));
  const fg = foregroundMask(data, w, h, tolerance);
  const frame = buildHeadFrame(lm, w, h);
  const toLocal = (px: number, py: number): [number, number] => {
    const dx = px - frame.originX;
    const dy = py - frame.originY;
    return [
      dx * frame.exX + dy * frame.exY,
      dx * frame.eyX + dy * frame.eyY,
    ];
  };
  const eyeDist = frame.eyeDist;
  const eyeWidth = eyeDist * 0.32,
    eyeHeight = eyeDist * 0.16;
  const headHeight = frame.hh;
  const faceCv = frame.crownV + headHeight * 0.55,
    rx = eyeDist * 1.02,
    ry = headHeight * 0.49;
  const [eyeRU, eyeRV] = toLocal(lm.eyeR.x, lm.eyeR.y);
  const [eyeLU, eyeLV] = toLocal(lm.eyeL.x, lm.eyeL.y);
  const [mouthU, mouthV] = toLocal(lm.mouth.x, lm.mouth.y);
  let skinR = 0,
    skinG = 0,
    skinB = 0,
    skinCnt = 0;
  const ringR0 = eyeDist * 0.2;
  const ringR1 = eyeDist * 0.36;
  const mMinX = Math.max(0, Math.floor(lm.mouth.x - ringR1));
  const mMaxX = Math.min(w - 1, Math.ceil(lm.mouth.x + ringR1));
  const mMinY = Math.max(0, Math.floor(lm.mouth.y - ringR1));
  const mMaxY = Math.min(h - 1, Math.ceil(lm.mouth.y + ringR1));
  for (let y = mMinY; y <= mMaxY; y++) {
    for (let x = mMinX; x <= mMaxX; x++) {
      const idx = y * w + x;
      if (!fg[idx]) continue;
      const [u, v] = toLocal(x, y);
      const du = u - mouthU;
      const dv = v - mouthV;
      const d = Math.hypot(du, dv);
      if (d < ringR0 || d > ringR1 || !ellipse(u, v, 0, faceCv, rx, ry)) continue;
      skinR += data[idx * 4];
      skinG += data[idx * 4 + 1];
      skinB += data[idx * 4 + 2];
      skinCnt++;
    }
  }
  const hasSkinRef = skinCnt >= 8;
  const refSkin: [number, number, number] = hasSkinRef
    ? [skinR / skinCnt, skinG / skinCnt, skinB / skinCnt]
    : [0, 0, 0];
  const refLuma = 0.299 * refSkin[0] + 0.587 * refSkin[1] + 0.114 * refSkin[2];
  let detectedMouthInk = 0;
  if (hasSkinRef) {
    for (let y = mMinY; y <= mMaxY; y++) {
      for (let x = mMinX; x <= mMaxX; x++) {
        const idx = y * w + x;
        if (!fg[idx]) continue;
        const [u, v] = toLocal(x, y);
        if (!ellipse(u, v, mouthU, mouthV, eyeDist * 0.17, eyeDist * 0.06)) continue;
        const k = idx * 4;
        const dist = Math.hypot(
          data[k] - refSkin[0],
          data[k + 1] - refSkin[1],
          data[k + 2] - refSkin[2],
        );
        const luma = 0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2];
        if (dist > 26 || Math.abs(luma - refLuma) > 18) detectedMouthInk++;
      }
    }
  }
  const filterByMouthInk = hasSkinRef && detectedMouthInk >= 8;
  for (let i = 0; i < fg.length; i++) {
    if (!fg[i]) continue;
    const x = i % w,
      y = Math.floor(i / w);
    const [u, v] = toLocal(x, y);
    let id = "hair_back";
    if (v > frame.chinV + headHeight * 0.22) id = "body";
    else if (v > frame.chinV && Math.abs(u) < rx * 0.42) id = "neck";
    if (ellipse(u, v, 0, faceCv, rx, ry)) id = "face";
    if (
      v < Math.min(eyeLV, eyeRV) - headHeight * 0.22 &&
      ellipse(u, v, 0, faceCv, rx * 1.1, ry * 1.1)
    )
      id = "hair_front";
    for (const [side, eu, ev] of [
      ["R", eyeRU, eyeRV],
      ["L", eyeLU, eyeLV],
    ] as const) {
      if (
        ellipse(u, v, eu, ev - eyeHeight * 2.1, eyeWidth * 1.02, eyeHeight * 0.3)
      )
        id = `brow${side}`;
      if (ellipse(u, v, eu, ev, eyeWidth, eyeHeight)) {
        id = `eye${side}_white`;
        if (ellipse(u, v, eu, ev, eyeWidth * 0.46, eyeHeight * 0.95))
          id = `eye${side}_iris`;
        if (v < ev - eyeHeight * 0.55) id = `eye${side}_upper`;
        if (v > ev + eyeHeight * 0.65) id = `eye${side}_lower`;
      }
    }
    const mouthRx = filterByMouthInk ? eyeDist * 0.17 : eyeDist * 0.13;
    const mouthRy = filterByMouthInk ? eyeDist * 0.06 : eyeDist * 0.048;
    if (ellipse(u, v, mouthU, mouthV, mouthRx, mouthRy)) {
      let isMouthPixel = true;
      if (filterByMouthInk) {
        const k = i * 4;
        const dist = Math.hypot(
          data[k] - refSkin[0],
          data[k + 1] - refSkin[1],
          data[k + 2] - refSkin[2],
        );
        const luma = 0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2];
        isMouthPixel =
          dist > 24 ||
          Math.abs(luma - refLuma) > 16 ||
          ellipse(u, v, mouthU, mouthV, eyeDist * 0.06, eyeDist * 0.02);
      }
      if (isMouthPixel) {
        id =
          v < mouthV - eyeDist * 0.015
            ? "mouth_upper"
            : v > mouthV + eyeDist * 0.015
              ? "mouth_lower"
              : "mouth_inner";
      }
    }
    parts[indices.get(id)!].mask[i] = fg[i];
  }
  return parts;
}
export function paint(
  mask: Uint8Array,
  w: number,
  h: number,
  a: Point,
  b: Point,
  radius: number,
  erase: boolean,
  sourceAlpha?: Uint8ClampedArray,
) {
  const length = Math.hypot(b.x - a.x, b.y - a.y),
    steps = Math.max(1, Math.ceil(length / Math.max(1, radius * 0.35)));
  for (let s = 0; s <= steps; s++) {
    const cx = a.x + ((b.x - a.x) * s) / steps,
      cy = a.y + ((b.y - a.y) * s) / steps;
    for (
      let y = Math.max(0, Math.floor(cy - radius));
      y <= Math.min(h - 1, Math.ceil(cy + radius));
      y++
    )
      for (
        let x = Math.max(0, Math.floor(cx - radius));
        x <= Math.min(w - 1, Math.ceil(cx + radius));
        x++
      ) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2) {
          const i = y * w + x;
          mask[i] = erase ? 0 : sourceAlpha ? sourceAlpha[i * 4 + 3] : 255;
        }
      }
  }
}
export function bounds(mask: Uint8Array, w: number, h: number) {
  let left = w,
    top = h,
    right = -1,
    bottom = -1;
  for (let i = 0; i < mask.length; i++)
    if (mask[i] > 8) {
      const x = i % w,
        y = Math.floor(i / w);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  return right < left
    ? null
    : { left, top, width: right - left + 1, height: bottom - top + 1 };
}
export function effectiveMask(part: {
  mask: Uint8Array;
  fillMask?: Uint8Array;
}): Uint8Array {
  if (!part.fillMask || part.fillMask.length !== part.mask.length)
    return part.mask;
  const out = new Uint8Array(part.mask.length);
  for (let i = 0; i < out.length; i++)
    out[i] = Math.max(part.mask[i], part.fillMask[i]);
  return out;
}

export function maskedPixels(
  source: Uint8ClampedArray,
  mask: Uint8Array,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(source.length);
  for (let i = 0; i < mask.length; i++) {
    const k = i * 4;
    out[k] = source[k];
    out[k + 1] = source[k + 1];
    out[k + 2] = source[k + 2];
    out[k + 3] = Math.min(source[k + 3], mask[i]);
  }
  return out;
}

/** Composites a part's RGBA buffer, recovering original pixels when visible masks are expanded past an older generated texture. */
export function compositePartTexture(
  part: Pick<Part, "mask" | "fillMask" | "fillKind">,
  sourcePixels: Uint8ClampedArray,
  texturePixels?: Uint8ClampedArray,
): Uint8ClampedArray {
  const mask = effectiveMask(part);
  if (!texturePixels) return maskedPixels(sourcePixels, mask);
  if (part.fillKind === "external") return maskedPixels(texturePixels, mask);

  const out = new Uint8ClampedArray(sourcePixels.length);
  for (let i = 0; i < mask.length; i++) {
    const eff = mask[i];
    if (eff === 0) continue;
    const k = i * 4;
    const texA = texturePixels[k + 3];
    const vis = part.mask[i];
    const useSource = vis > 0 && texA < vis && sourcePixels[k + 3] > texA;
    const rgb = useSource ? sourcePixels : texturePixels;
    out[k] = rgb[k];
    out[k + 1] = rgb[k + 1];
    out[k + 2] = rgb[k + 2];
    out[k + 3] = Math.min(rgb[k + 3], eff);
  }
  return out;
}

type ArtMeshRole =
  | "eyelid"
  | "iris"
  | "eyeAperture"
  | "linearBrowOrLip"
  | "hair"
  | "face"
  | "structuralBody"
  | "generic";

function classifyArtMeshRole(id: string): ArtMeshRole {
  if (!id) return "generic";
  if ((id.endsWith("_upper") || id.endsWith("_lower")) && id.startsWith("eye"))
    return "eyelid";
  if (id.startsWith("eye") && id.endsWith("_iris")) return "iris";
  if ((id.startsWith("eye") && id.endsWith("_white")) || id === "mouth_inner")
    return "eyeAperture";
  if (id.startsWith("brow") || id === "mouth_upper" || id === "mouth_lower")
    return "linearBrowOrLip";
  if (id.startsWith("hair_") || id === "hair") return "hair";
  if (id === "face") return "face";
  return "structuralBody";
}

function traceContourLoops(
  mask: Uint8Array,
  w: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
): Array<{ pts: Point[]; isOuter: boolean }> {
  const bw = right - left + 1;
  const bh = bottom - top + 1;
  const gw = bw + 1;
  const outBits = new Uint8Array(gw * (bh + 1));
  const active = (lx: number, ly: number) =>
    lx >= 0 &&
    ly >= 0 &&
    lx < bw &&
    ly < bh &&
    mask[(top + ly) * w + (left + lx)] > 8;

  for (let py = 0; py < bh; py++) {
    for (let px = 0; px < bw; px++) {
      if (!active(px, py)) continue;
      if (!active(px, py + 1)) outBits[(py + 1) * gw + px] |= 1 << 0;
      if (!active(px + 1, py)) outBits[(py + 1) * gw + (px + 1)] |= 1 << 1;
      if (!active(px, py - 1)) outBits[py * gw + (px + 1)] |= 1 << 2;
      if (!active(px - 1, py)) outBits[py * gw + px] |= 1 << 3;
    }
  }

  const DX = [1, 0, -1, 0];
  const DY = [0, -1, 0, 1];
  const loops: Array<{ pts: Point[]; isOuter: boolean }> = [];
  for (let startIdx = 0; startIdx < outBits.length; startIdx++) {
    while (outBits[startIdx] !== 0) {
      let startDir = 0;
      while ((outBits[startIdx] & (1 << startDir)) === 0) startDir++;
      let curX = startIdx % gw;
      let curY = Math.floor(startIdx / gw);
      let dir = startDir;
      const pts: Point[] = [];
      let area2 = 0;
      const maxSteps = gw * (bh + 1) * 4;
      for (let step = 0; step < maxSteps; step++) {
        const idx = curY * gw + curX;
        if ((outBits[idx] & (1 << dir)) === 0) break;
        outBits[idx] &= ~(1 << dir);
        const cx = left + curX;
        const cy = top + curY;
        const mid: Point =
          dir === 0
            ? { x: cx + 0.5, y: cy - 0.14 }
            : dir === 1
              ? { x: cx - 0.14, y: cy - 0.5 }
              : dir === 2
                ? { x: cx - 0.5, y: cy + 0.14 }
                : { x: cx + 0.14, y: cy + 0.5 };
        if (pts.length > 0) {
          const prev = pts[pts.length - 1];
          area2 += prev.x * mid.y - mid.x * prev.y;
        }
        pts.push(mid);
        curX += DX[dir];
        curY += DY[dir];
        const nextIdx = curY * gw + curX;
        if (
          nextIdx === startIdx &&
          step > 0 &&
          (outBits[nextIdx] & (1 << startDir)) === 0
        ) {
          break;
        }
        const turnOrder = [(dir + 1) & 3, dir, (dir + 3) & 3, (dir + 2) & 3];
        const nd = turnOrder.find((cand) => (outBits[nextIdx] & (1 << cand)) !== 0);
        if (nd === undefined) break;
        dir = nd;
      }
      if (pts.length >= 3) {
        const first = pts[0];
        const last = pts[pts.length - 1];
        area2 += last.x * first.y - first.x * last.y;
        loops.push({ pts, isOuter: area2 < 0 });
      }
    }
  }
  return loops;
}

function smoothAndResampleLoop(
  raw: Point[],
  contourStep: number,
  valid: (x: number, y: number) => boolean,
): Array<{ pt: Point; inNormal: Point }> {
  const m = raw.length;
  if (m < 3) return [];
  let cur = raw.slice();
  if (m >= 8) {
    for (let pass = 0; pass < 2; pass++) {
      const next = cur.slice();
      for (let i = 0; i < m; i++) {
        const prev = cur[(i + m - 1) % m];
        const p = cur[i];
        const nxt = cur[(i + 1) % m];
        const v1x = p.x - prev.x;
        const v1y = p.y - prev.y;
        const v2x = nxt.x - p.x;
        const v2y = nxt.y - p.y;
        const l1 = Math.hypot(v1x, v1y);
        const l2 = Math.hypot(v2x, v2y);
        if (l1 > 1e-6 && l2 > 1e-6 && (v1x * v2x + v1y * v2y) / (l1 * l2) < 0.35)
          continue;
        const cx = prev.x * 0.25 + p.x * 0.5 + nxt.x * 0.25;
        const cy = prev.y * 0.25 + p.y * 0.5 + nxt.y * 0.25;
        if (valid(cx, cy)) next[i] = { x: cx, y: cy };
      }
      cur = next;
    }
  }

  let perim = 0;
  for (let i = 0; i < m; i++) {
    const a = cur[i];
    const b = cur[(i + 1) % m];
    perim += Math.hypot(b.x - a.x, b.y - a.y);
  }
  if (perim < 1) return [];
  const step = Math.max(0.8, Math.min(contourStep, Math.max(0.8, perim / 6)));
  const sampled: Point[] = [cur[0]];
  let acc = 0;
  let pdx = cur[1].x - cur[0].x;
  let pdy = cur[1].y - cur[0].y;
  const plen = Math.hypot(pdx, pdy);
  if (plen > 1e-6) {
    pdx /= plen;
    pdy /= plen;
  } else {
    pdx = 0;
    pdy = 0;
  }
  for (let i = 0; i < m; i++) {
    const a = cur[i];
    const b = cur[(i + 1) % m];
    const sx = b.x - a.x;
    const sy = b.y - a.y;
    const segLen = Math.hypot(sx, sy);
    if (segLen < 1e-6) continue;
    const dx = sx / segLen;
    const dy = sy / segLen;
    const last = sampled[sampled.length - 1];
    if (
      pdx * dx + pdy * dy < 0.65 &&
      Math.hypot(last.x - a.x, last.y - a.y) >= Math.max(0.6, step * 0.35) &&
      valid(a.x, a.y)
    ) {
      sampled.push(a);
      acc = 0;
    }
    acc += segLen;
    if (acc >= step) {
      const cand = valid(b.x, b.y) ? b : a;
      const tail = sampled[sampled.length - 1];
      if (
        Math.hypot(tail.x - cand.x, tail.y - cand.y) >=
          Math.max(0.5, step * 0.35) &&
        valid(cand.x, cand.y)
      ) {
        sampled.push(cand);
        acc = 0;
      }
    }
    pdx = dx;
    pdy = dy;
  }
  if (sampled.length >= 2) {
    const first = sampled[0];
    const last = sampled[sampled.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < step * 0.4) {
      sampled.pop();
    }
  }
  const k = sampled.length;
  if (k < 3) return [];
  const out: Array<{ pt: Point; inNormal: Point }> = [];
  for (let i = 0; i < k; i++) {
    const prev = sampled[(i + k - 1) % k];
    const nxt = sampled[(i + 1) % k];
    const tx = nxt.x - prev.x;
    const ty = nxt.y - prev.y;
    const tl = Math.hypot(tx, ty);
    out.push({
      pt: sampled[i],
      inNormal: tl > 1e-6 ? { x: ty / tl, y: -tx / tl } : { x: 0, y: 0 },
    });
  }
  return out;
}

function chamferBoundaryDistance(
  mask: Uint8Array,
  w: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
): Uint16Array {
  const bw = right - left + 1;
  const bh = bottom - top + 1;
  const dist = new Uint16Array(bw * bh);
  dist.fill(0xffff);
  const q = new Int32Array(bw * bh);
  let head = 0;
  let tail = 0;
  for (let ly = 0; ly < bh; ly++) {
    for (let lx = 0; lx < bw; lx++) {
      const idx = (top + ly) * w + (left + lx);
      if (mask[idx] <= 8) continue;
      const x = left + lx;
      const y = top + ly;
      const touchesOut =
        lx === 0 ||
        ly === 0 ||
        lx + 1 === bw ||
        ly + 1 === bh ||
        mask[y * w + (x - 1)] <= 8 ||
        mask[y * w + (x + 1)] <= 8 ||
        mask[(y - 1) * w + x] <= 8 ||
        mask[(y + 1) * w + x] <= 8;
      if (touchesOut) {
        const dIdx = ly * bw + lx;
        dist[dIdx] = 10;
        q[tail++] = dIdx;
      }
    }
  }
  const OFF = [
    [-1, 0, 10],
    [1, 0, 10],
    [0, -1, 10],
    [0, 1, 10],
    [-1, -1, 14],
    [1, -1, 14],
    [-1, 1, 14],
    [1, 1, 14],
  ] as const;
  while (head < tail) {
    const cur = q[head++];
    const cx = cur % bw;
    const cy = (cur - cx) / bw;
    const curD = dist[cur];
    for (const [dx, dy, cost] of OFF) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
      if (mask[(top + ny) * w + (left + nx)] <= 8) continue;
      const nd = curD + cost;
      const nIdx = ny * bw + nx;
      if (nd < dist[nIdx]) {
        dist[nIdx] = nd;
        q[tail++] = nIdx;
      }
    }
  }
  return dist;
}

/**
 * B4: the ArtMesh outline sits this many pixels (Chebyshev) outside every texel with alpha > 0
 * (Rust `core::MESH_SUPPORT_RADIUS`), so anti-aliased edges keep their bilinear falloff.
 */
export const MESH_SUPPORT_RADIUS = 2;

function dilateChebyshev(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r === 0 || w === 0 || h === 0) return src.slice();
  const rows = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const lo = Math.max(0, x - r);
      const hi = Math.min(w - 1, x + r);
      for (let xx = lo; xx <= hi; xx++) {
        if (src[y * w + xx]) {
          rows[y * w + x] = 1;
          break;
        }
      }
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const lo = Math.max(0, y - r);
    const hi = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      for (let yy = lo; yy <= hi; yy++) {
        if (rows[yy * w + x]) {
          out[y * w + x] = 1;
          break;
        }
      }
    }
  }
  return out;
}

/** B4: alpha > 0 (visible + hidden, AA edges included) grown by `MESH_SUPPORT_RADIUS`, as 0 / 255. */
export function meshSupportMask(mask: Uint8Array, w: number, h: number): Uint8Array {
  const base = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) base[i] = mask[i] > 0 ? 1 : 0;
  const d = dilateChebyshev(base, w, h, MESH_SUPPORT_RADIUS);
  for (let i = 0; i < d.length; i++) d[i] = d[i] ? 255 : 0;
  return d;
}

/** B4: pixel centres a rest ArtMesh must cover — alpha > 0 texels and their 8-neighbours. */
function meshCoverageTarget(mask: Uint8Array, w: number, h: number): Uint8Array {
  const base = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) base[i] = mask[i] > 0 ? 1 : 0;
  return dilateChebyshev(base, w, h, 1);
}

const RASTER_SUBPIXEL = 256;
const roundAway = (v: number) => Math.sign(v) * Math.round(Math.abs(v));

/**
 * Pixel-centre coverage with the top-left fill rule on a 1/256 px integer grid — the same rule as
 * Rust `rig::raster::rasterize_triangle` (and the GPU), so a pixel centre on an edge shared by two
 * triangles belongs to exactly one. Calls `f(x, y)` for each covered pixel inside `w × h`.
 */
export function rasterizeTriangleTopLeft(
  p0: Point,
  p1: Point,
  p2: Point,
  w: number,
  h: number,
  f: (x: number, y: number) => void,
): void {
  if (w <= 0 || h <= 0) return;
  for (const p of [p0, p1, p2]) if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
  const sub = RASTER_SUBPIXEL;
  const v = [p0, p1, p2].map((p) => [roundAway(p.x * sub), roundAway(p.y * sub)]);
  const edge = (a: number[], b: number[], px: number, py: number) =>
    (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
  let area = edge(v[0], v[1], v[2][0], v[2][1]);
  if (area === 0) return;
  if (area < 0) {
    const t = v[1];
    v[1] = v[2];
    v[2] = t;
    area = -area;
  }
  const minX = Math.min(v[0][0], v[1][0], v[2][0]);
  const maxX = Math.max(v[0][0], v[1][0], v[2][0]);
  const minY = Math.min(v[0][1], v[1][1], v[2][1]);
  const maxY = Math.max(v[0][1], v[1][1], v[2][1]);
  const half = sub / 2;
  const x0 = Math.max(0, Math.floor((minX - half) / sub));
  const x1 = Math.min(w - 1, Math.floor((maxX - half) / sub) + 1);
  const y0 = Math.max(0, Math.floor((minY - half) / sub));
  const y1 = Math.min(h - 1, Math.floor((maxY - half) / sub) + 1);
  if (x0 > x1 || y0 > y1) return;
  const edges = [
    [v[1], v[2]],
    [v[2], v[0]],
    [v[0], v[1]],
  ];
  const bias = edges.map(([a, b]) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    return (dy === 0 && dx > 0) || dy < 0 ? 0 : -1;
  });
  for (let y = y0; y <= y1; y++) {
    const cy = y * sub + half;
    for (let x = x0; x <= x1; x++) {
      const cx = x * sub + half;
      let inside = true;
      for (let k = 0; k < 3; k++) {
        if (edge(edges[k][0], edges[k][1], cx, cy) + bias[k] < 0) {
          inside = false;
          break;
        }
      }
      if (inside) f(x, y);
    }
  }
}

/** Delaunay triangulation with the ArtMesh sliver / hole filter (Rust `triangulate_filtered`). */
function triangulateFiltered(
  points: Point[],
  valid: (x: number, y: number) => boolean,
  span: number,
  ringStep: number,
): { tris: number[]; keep: boolean[] } {
  const d = Delaunator.from(
    points,
    (p) => p.x,
    (p) => p.y,
  );
  const tris = Array.from(d.triangles);
  const thinPart = points.length < 40;
  const maxEdge = thinPart
    ? Math.max(18, span * 0.9)
    : Math.max(18, ringStep * 2.75);
  const minCov = thinPart ? 52 : 68;
  const keep: boolean[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    const a = points[tris[t]],
      b = points[tris[t + 1]],
      c = points[tris[t + 2]];
    keep.push(triangleKept(a, b, c, valid, thinPart, maxEdge, minCov));
  }
  return { tris, keep };
}

function triangleKept(
  a: Point,
  b: Point,
  c: Point,
  valid: (x: number, y: number) => boolean,
  thinPart: boolean,
  maxEdge: number,
  minCov: number,
): boolean {
  const edgeLen = Math.max(
    Math.hypot(a.x - b.x, a.y - b.y),
    Math.hypot(a.x - c.x, a.y - c.y),
    Math.hypot(b.x - c.x, b.y - c.y),
  );
  if (edgeLen > maxEdge) return false;
  const minAspect = thinPart ? 0.025 : 0.048;
  const cross = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  if (cross < minAspect * edgeLen * edgeLen) return false;
  const cx = (a.x + b.x + c.x) / 3,
    cy = (a.y + b.y + c.y) / 3;
  if (
    !valid(cx, cy) ||
    !valid(a.x * 0.5 + b.x * 0.25 + c.x * 0.25, a.y * 0.5 + b.y * 0.25 + c.y * 0.25) ||
    !valid(a.x * 0.25 + b.x * 0.5 + c.x * 0.25, a.y * 0.25 + b.y * 0.5 + c.y * 0.25) ||
    !valid(a.x * 0.25 + b.x * 0.25 + c.x * 0.5, a.y * 0.25 + b.y * 0.25 + c.y * 0.5)
  )
    return false;
  const steps = 4;
  let total = 0,
    validSamples = 0;
  for (let u = 0; u <= steps; u++)
    for (let v = 0; v <= steps - u; v++) {
      total++;
      const x = a.x + ((b.x - a.x) * u) / steps + ((c.x - a.x) * v) / steps,
        y = a.y + ((b.y - a.y) * u) / steps + ((c.y - a.y) * v) / steps;
      if (valid(x, y)) validSamples++;
    }
  return validSamples * 100 >= total * minCov;
}

/** B4: coverage-target pixels inside the box that no kept triangle covers (Rust `uncovered_target_pixels`). */
function uncoveredTargetPixels(
  points: Point[],
  tris: number[],
  keep: boolean[],
  target: Uint8Array,
  box: { left: number; right: number; top: number; bottom: number },
  w: number,
  h: number,
): Uint8Array {
  const covered = new Uint8Array(w * h);
  for (let t = 0; t < keep.length; t++) {
    if (!keep[t]) continue;
    rasterizeTriangleTopLeft(
      points[tris[t * 3]],
      points[tris[t * 3 + 1]],
      points[tris[t * 3 + 2]],
      w,
      h,
      (x, y) => {
        covered[y * w + x] = 1;
      },
    );
  }
  const missed = new Uint8Array(w * h);
  for (let y = box.top; y <= box.bottom; y++)
    for (let x = box.left; x <= box.right; x++) {
      const i = y * w + x;
      missed[i] = target[i] && !covered[i] ? 1 : 0;
    }
  return missed;
}

/**
 * Builds an ArtMesh over the B4 support of `alphaMask` (alpha > 0 grown by `MESH_SUPPORT_RADIUS`);
 * mirrors Rust `core::build_art_mesh` including the coverage refinement, so the rest mesh covers
 * every alpha > 0 texel.
 */
function buildArtMesh(
  alphaMask: Uint8Array,
  w: number,
  h: number,
  density: number,
  role: ArtMeshRole,
  lm?: Landmarks,
  anchors: Point[] = [],
): Mesh {
  const target = meshCoverageTarget(alphaMask, w, h);
  const mask = meshSupportMask(alphaMask, w, h);
  const box = bounds(mask, w, h);
  if (!box) return { vertices: [], triangles: [], uv: [] };
  const left = box.left;
  const right = box.left + box.width - 1;
  const top = box.top;
  const bottom = box.top + box.height - 1;
  const bw = box.width;
  const bh = box.height;
  const span = Math.max(bw, bh);
  const dClamped = clamp(density, 6, 32);
  let ringStep: number;
  let contourStep: number;
  if (
    role === "eyelid" ||
    role === "iris" ||
    role === "eyeAperture" ||
    role === "linearBrowOrLip"
  ) {
    ringStep = clamp(span / (dClamped * 1.15), 2.2, 14);
    contourStep = clamp(ringStep * 0.6, 1.8, 8.5);
  } else if (role === "hair" || role === "face") {
    ringStep = clamp(span / dClamped, 3, 22);
    contourStep = clamp(ringStep * 0.52, 2.4, 12);
  } else {
    ringStep = clamp(span / dClamped, 3, 28);
    contourStep = clamp(ringStep * 0.48, 2.8, 13);
  }

  const valid = (x: number, y: number) => {
    const px = x + 1e-6;
    const py = y + 1e-6;
    return (
      px >= 0 &&
      py >= 0 &&
      Math.floor(px) < w &&
      Math.floor(py) < h &&
      mask[Math.floor(py) * w + Math.floor(px)] > 8
    );
  };

  const points: Point[] = [];
  const vertNormals: Array<Point | null> = [];
  const pushIfFar = (
    candX: number,
    candY: number,
    minSq: number,
    inN: Point | null,
  ) => {
    if (!valid(candX, candY)) return;
    for (let i = 0; i < points.length; i++) {
      const v = points[i];
      const dx = v.x - candX;
      const dy = v.y - candY;
      const distSq = dx * dx + dy * dy;
      const nb = vertNormals[i];
      const allowedSq =
        inN && nb && inN.x * nb.x + inN.y * nb.y < 0
          ? Math.min(minSq, 0.42 * 0.42)
          : minSq;
      if (distSq < allowedSq) return;
    }
    points.push({ x: candX, y: candY });
    vertNormals.push(inN);
  };

  const rawLoops = traceContourLoops(mask, w, left, right, top, bottom);
  const contourMinSq = clamp(contourStep * 0.46, 1.2, 8) ** 2;
  const insetMinSq = Math.max(1.5, ringStep * 0.42) ** 2;
  const insetCandidates: Array<{ pt: Point; inN: Point }> = [];

  for (const loop of rawLoops) {
    const resampled = smoothAndResampleLoop(loop.pts, contourStep, valid);
    for (const { pt, inNormal } of resampled) {
      pushIfFar(pt.x, pt.y, contourMinSq, inNormal);
      if (
        loop.isOuter &&
        inNormal.x * inNormal.x + inNormal.y * inNormal.y > 0.5
      ) {
        insetCandidates.push({
          pt: {
            x: pt.x + inNormal.x * ringStep * 0.55,
            y: pt.y + inNormal.y * ringStep * 0.55,
          },
          inN: inNormal,
        });
      }
    }
  }
  for (const { pt, inN } of insetCandidates) {
    pushIfFar(pt.x, pt.y, insetMinSq, inN);
  }

  const guideMinSq = Math.max(1.4, ringStep * 0.4) ** 2;
  const distMap = chamferBoundaryDistance(mask, w, left, right, top, bottom);

  if (role === "eyelid") {
    const cols = Math.round(clamp(bw / (ringStep * 0.55), 7, 15));
    for (let c = 0; c < cols; c++) {
      const x = Math.round(
        left + (c / (cols - 1)) * Math.max(0, bw - 1),
      );
      let yt = -1;
      let y1 = 0;
      for (let y = top; y <= bottom; y++) {
        if (mask[y * w + x] > 8) {
          if (yt < 0) yt = y;
          y1 = y;
        }
      }
      if (yt >= 0) {
        const spanY = y1 - yt;
        if (spanY >= 2) {
          for (const frac of [0.22, 0.5, 0.78]) {
            pushIfFar(x + 0.5, yt + 0.5 + spanY * frac, guideMinSq * 0.75, null);
          }
        } else {
          pushIfFar(x + 0.5, (yt + y1) * 0.5 + 0.5, guideMinSq * 0.75, null);
        }
      }
    }
  } else if (role === "iris") {
    let sx = 0,
      sy = 0,
      cnt = 0;
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        if (mask[y * w + x] > 8) {
          sx += x + 0.5;
          sy += y + 0.5;
          cnt++;
        }
      }
    }
    if (cnt > 0) {
      const cx = sx / cnt;
      const cy = sy / cnt;
      const rx = Math.max(1, bw * 0.5);
      const ry = Math.max(1, bh * 0.5);
      pushIfFar(cx, cy, guideMinSq * 0.5, null);
      const sectors = 12;
      for (const rFrac of [0.36, 0.68]) {
        for (let s = 0; s < sectors; s++) {
          const ang = (s / sectors) * Math.PI * 2;
          pushIfFar(
            cx + rx * rFrac * Math.cos(ang),
            cy + ry * rFrac * Math.sin(ang),
            guideMinSq * 0.65,
            null,
          );
        }
      }
    }
  } else if (role === "eyeAperture") {
    const cx = (left + right) * 0.5 + 0.5;
    const cy = (top + bottom) * 0.5 + 0.5;
    const rx = Math.max(1, bw * 0.5);
    const ry = Math.max(1, bh * 0.5);
    pushIfFar(cx, cy, guideMinSq * 0.5, null);
    for (let s = 0; s < 10; s++) {
      const ang = (s / 10) * Math.PI * 2;
      pushIfFar(
        cx + rx * 0.5 * Math.cos(ang),
        cy + ry * 0.5 * Math.sin(ang),
        guideMinSq * 0.7,
        null,
      );
    }
  } else if (role === "linearBrowOrLip") {
    const cols = Math.round(clamp(bw / (ringStep * 0.55), 7, 13));
    for (let c = 0; c < cols; c++) {
      const x = Math.round(left + (c / (cols - 1)) * Math.max(0, bw - 1));
      let sumY = 0,
        yCnt = 0,
        minY = bottom,
        maxY = top;
      for (let y = top; y <= bottom; y++) {
        if (mask[y * w + x] > 8) {
          sumY += y + 0.5;
          yCnt++;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      if (yCnt > 0) {
        pushIfFar(x + 0.5, sumY / yCnt, guideMinSq * 0.6, null);
        if (maxY > minY + 3) {
          for (const frac of [0.25, 0.75]) {
            pushIfFar(
              x + 0.5,
              minY + 0.5 + (maxY - minY) * frac,
              guideMinSq * 0.75,
              null,
            );
          }
        }
      }
    }
  } else if (role === "hair") {
    let y = top + ringStep * 0.5;
    const rootCutoff = top + bh * 0.36;
    while (y <= bottom) {
      const iy = clamp(Math.round(y), top, bottom);
      const rowStep = y < rootCutoff ? ringStep * 1.12 : ringStep * 0.68;
      let x = left;
      while (x <= right) {
        if (mask[iy * w + x] <= 8) {
          x++;
          continue;
        }
        const segStart = x;
        while (x + 1 <= right && mask[iy * w + x + 1] > 8) x++;
        const segW = x - segStart + 1;
        const fracs =
          segW >= ringStep * 2.2
            ? [0.2, 0.4, 0.6, 0.8]
            : segW >= ringStep * 1.2
              ? [0.25, 0.5, 0.75]
              : [0.5];
        const rowMinSq = Math.max(1.6, rowStep * 0.48) ** 2;
        for (const f of fracs) {
          pushIfFar(segStart + 0.5 + (segW - 1) * f, iy + 0.5, rowMinSq, null);
        }
        x++;
      }
      y += rowStep;
    }
  } else if (role === "face" && lm) {
    const midX = (lm.eyeL.x + lm.eyeR.x) * 0.5;
    const eyeD = Math.max(8, Math.abs(lm.eyeL.x - lm.eyeR.x));
    const steps = Math.round(clamp(bh / (ringStep * 0.65), 5, 18));
    for (let s = 1; s < steps; s++) {
      const fy = top + (s / steps) * bh;
      const t = clamp(
        (fy - lm.crown.y) / Math.max(1, lm.chin.y - lm.crown.y),
        0,
        1,
      );
      pushIfFar(
        midX + (lm.chin.x - midX) * t,
        fy,
        guideMinSq * 0.75,
        null,
      );
    }
    for (const pt of [lm.chin, lm.mouth, lm.eyeL, lm.eyeR, lm.crown]) {
      pushIfFar(pt.x, pt.y, guideMinSq * 0.5, null);
    }
    for (const c of [lm.eyeR, lm.eyeL, lm.mouth]) {
      const r = Math.max(eyeD * 0.22, ringStep * 0.7);
      for (let s = 0; s < 6; s++) {
        const ang = (s / 6) * Math.PI * 2;
        pushIfFar(
          c.x + r * Math.cos(ang),
          c.y + r * 0.75 * Math.sin(ang),
          guideMinSq * 0.75,
          null,
        );
      }
    }
  } else if (role === "structuralBody" && lm) {
    const midX = (lm.eyeL.x + lm.eyeR.x) * 0.5;
    const steps = Math.round(clamp(bh / (ringStep * 0.75), 4, 16));
    for (let s = 1; s < steps; s++) {
      pushIfFar(midX, top + (s / steps) * bh, guideMinSq * 0.75, null);
    }
  } else if (role === "generic") {
    for (const a of anchors) pushIfFar(a.x, a.y, guideMinSq * 0.5, null);
  }

  let maxD = 10;
  for (let i = 0; i < distMap.length; i++) {
    if (distMap[i] !== 0xffff && distMap[i] > maxD) maxD = distMap[i];
  }
  const maxDPx = maxD / 10;
  const bandGap = Math.max(2, ringStep * 0.866);
  let bandD = Math.max(2.5, ringStep * 1.15);
  let bandIdx = 0;
  const stride = Math.max(1, Math.floor(ringStep * 0.45));
  while (bandD <= maxDPx + 0.5) {
    const loD = Math.floor(Math.max(0.5, bandD - 0.65) * 10);
    const hiD = Math.floor((bandD + 0.65) * 10);
    const stagger = bandIdx % 2 === 1 ? (0.5 * ringStep) % 1 : 0;
    for (let ly = 0; ly < bh; ly += stride) {
      for (let lx = 0; lx < bw; lx += stride) {
        const dVal = distMap[ly * bw + lx];
        if (dVal !== 0xffff && dVal >= loD && dVal <= hiD) {
          pushIfFar(
            left + lx + 0.5 + stagger,
            top + ly + 0.5,
            guideMinSq,
            null,
          );
        }
      }
    }
    bandD += bandGap;
    bandIdx++;
  }

  const fillStride = Math.max(2, Math.round(ringStep * 0.85));
  let rowI = 0;
  for (let y = top + Math.floor(fillStride / 2); y <= bottom; y += fillStride) {
    const xOff = rowI % 2 === 1 ? Math.floor(fillStride / 2) : 0;
    for (let x = left + xOff; x <= right; x += fillStride) {
      if (mask[y * w + x] > 8) {
        pushIfFar(x + 0.5, y + 0.5, guideMinSq, null);
      }
    }
    rowI++;
  }

  if (points.length < 3) {
    return { vertices: [], triangles: [], uv: [] };
  }
  let { tris: allTris, keep } = triangulateFiltered(points, valid, span, ringStep);
  // B4 refinement (Rust `build_art_mesh`): add raw contour points near missed coverage-target
  // pixels and triangulate again; at most two rounds.
  const box4 = { left, right, top, bottom };
  for (let round = 0; round < 2; round++) {
    const missed = uncoveredTargetPixels(points, allTris, keep, target, box4, w, h);
    if (!missed.some((m) => m)) break;
    const near = dilateChebyshev(missed, w, h, 3);
    const before = points.length;
    for (const loop of rawLoops) {
      for (const pt of loop.pts) {
        if (near[Math.floor(pt.y) * w + Math.floor(pt.x)]) pushIfFar(pt.x, pt.y, 0.6 * 0.6, null);
      }
    }
    if (points.length === before) break;
    ({ tris: allTris, keep } = triangulateFiltered(points, valid, span, ringStep));
  }
  // Last resort: keep the Delaunay triangle owning a still-uncovered target pixel centre.
  const missed = uncoveredTargetPixels(points, allTris, keep, target, box4, w, h);
  if (missed.some((m) => m)) {
    for (let t = 0; t < keep.length; t++) {
      if (keep[t]) continue;
      let owns = false;
      rasterizeTriangleTopLeft(
        points[allTris[t * 3]],
        points[allTris[t * 3 + 1]],
        points[allTris[t * 3 + 2]],
        w,
        h,
        (x, y) => {
          if (missed[y * w + x]) owns = true;
        },
      );
      if (owns) keep[t] = true;
    }
  }
  const tris: number[] = [];
  for (let t = 0; t < keep.length; t++) {
    if (keep[t]) tris.push(allTris[t * 3], allTris[t * 3 + 1], allTris[t * 3 + 2]);
  }

  const remap = new Int32Array(points.length).fill(-1);
  const compactVerts: Point[] = [];
  for (let i = 0; i < tris.length; i++) {
    const old = tris[i];
    if (remap[old] === -1) {
      remap[old] = compactVerts.length;
      compactVerts.push(points[old]);
    }
    tris[i] = remap[old];
  }
  return {
    vertices: compactVerts,
    triangles: tris,
    uv: compactVerts.map((p) => ({ x: p.x / w, y: p.y / h })),
  };
}

/** Contour- and landmark-aware Delaunay ArtMesh matching Rust `core::mesh_for_with_anchors`. */
export function meshFor(
  mask: Uint8Array,
  w: number,
  h: number,
  density = 14,
  anchors: Point[] = [],
): Mesh {
  return buildArtMesh(mask, w, h, density, "generic", undefined, anchors);
}

export function meshForPart(
  mask: Uint8Array,
  w: number,
  h: number,
  density = 14,
  lm?: Landmarks,
  part?: Pick<Part, "id" | "role"> | string,
): Mesh {
  const partId = typeof part === "string" ? part : (part?.id ?? "face");
  return buildArtMesh(
    mask,
    w,
    h,
    density,
    classifyArtMeshRole(partId),
    lm,
    [],
  );
}

export interface MeshQualityReport {
  partId: string;
  triangleCount: number;
  holeCrossings: number;
  longTriangles: number;
  flippedAtExtremes: number;
  extremePosesTested: number;
  warnings: string[];
}

function triCross(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

export function checkMeshQuality(
  mesh: Mesh,
  alphaMask: Uint8Array,
  w: number,
  h: number,
  part: Pick<Part, "id">,
  lm: Landmarks,
): MeshQualityReport {
  const triCount = Math.floor(mesh.triangles.length / 3);
  const hasPixels = alphaMask.some((a) => a > 0);
  if (!triCount || !mesh.vertices.length) {
    return {
      partId: part.id,
      triangleCount: 0,
      holeCrossings: 0,
      longTriangles: 0,
      flippedAtExtremes: 0,
      extremePosesTested: 0,
      warnings: hasPixels
        ? [`${part.id}: 유효한 메쉬 삼각형이 생성되지 않았습니다.`]
        : [],
    };
  }
  // B4: hole crossings are judged against the mesh support (Rust `check_mesh_quality`).
  const mask = meshSupportMask(alphaMask, w, h);
  const validPx = (x: number, y: number) => {
    const px = x + 1e-6,
      py = y + 1e-6;
    return (
      px >= 0 &&
      py >= 0 &&
      Math.floor(px) < w &&
      Math.floor(py) < h &&
      mask[Math.floor(py) * w + Math.floor(px)] > 8
    );
  };
  const maxEdges: number[] = [],
    restCrosses: number[] = [];
  let holeCrossings = 0;
  for (let t = 0; t < triCount; t++) {
    const a = mesh.vertices[mesh.triangles[t * 3]],
      b = mesh.vertices[mesh.triangles[t * 3 + 1]],
      c = mesh.vertices[mesh.triangles[t * 3 + 2]];
    maxEdges.push(
      Math.max(
        Math.hypot(a.x - b.x, a.y - b.y),
        Math.hypot(a.x - c.x, a.y - c.y),
        Math.hypot(b.x - c.x, b.y - c.y),
      ),
    );
    restCrosses.push(triCross(a, b, c));
    const cx = (a.x + b.x + c.x) / 3,
      cy = (a.y + b.y + c.y) / 3;
    const ok =
      validPx(cx, cy) &&
      validPx(a.x * 0.5 + b.x * 0.25 + c.x * 0.25, a.y * 0.5 + b.y * 0.25 + c.y * 0.25) &&
      validPx(a.x * 0.25 + b.x * 0.5 + c.x * 0.25, a.y * 0.25 + b.y * 0.5 + c.y * 0.25) &&
      validPx(a.x * 0.25 + b.x * 0.25 + c.x * 0.5, a.y * 0.25 + b.y * 0.25 + c.y * 0.5);
    if (!ok) holeCrossings++;
  }
  const sorted = [...maxEdges].sort((x, y) => x - y);
  const longThreshold = Math.max(48, sorted[Math.floor(sorted.length / 2)] * 3.2);
  const longTriangles = maxEdges.filter((e) => e > longThreshold).length;
  const zero: Parameters = { ...REST };
  const extremePoses: Parameters[] = [
    { ...zero, angleX: -30, angleY: -30, angleZ: -30 },
    { ...zero, angleX: 30, angleY: 30, angleZ: 30 },
    { ...zero, angleX: -30, angleY: 30, angleZ: 15, bodyAngleX: -10, bodyAngleZ: -10 },
    { ...zero, angleX: 30, angleY: -30, angleZ: -15, bodyAngleX: 10, bodyAngleZ: 10 },
    { ...zero, eyeL: 0, eyeR: 0, eyeLSmile: 1, eyeRSmile: 1, eyeBallX: -1, eyeBallY: 1 },
    { ...zero, eyeL: 1.2, eyeR: 1.2, eyeBallX: 1, eyeBallY: -1 },
    { ...zero, mouth: 0, mouthForm: -1, browLY: -1, browLForm: -1, browRY: -1, browRForm: -1 },
    { ...zero, mouth: 1, mouthForm: 1, browLY: 1, browLForm: 1, browRY: 1, browRForm: 1 },
    { ...zero, hair: -1, hairSide: -1, hairBack: -1 },
    { ...zero, hair: 1, hairSide: 1, hairBack: 1, breath: 1 },
    {
      ...zero,
      angleX: 30,
      angleY: -30,
      angleZ: 30,
      eyeL: 0,
      eyeR: 0,
      mouth: 1,
      mouthForm: 1,
      bodyAngleX: 10,
      bodyAngleY: -10,
      bodyAngleZ: 10,
      breath: 1,
      hair: -1,
      hairSide: -1,
      hairBack: -1,
    },
    {
      ...zero,
      angleX: -30,
      angleY: 30,
      angleZ: -30,
      eyeL: 0,
      eyeR: 0,
      mouth: 1,
      mouthForm: -1,
      bodyAngleX: -10,
      bodyAngleY: 10,
      bodyAngleZ: -10,
      breath: 0,
      hair: 1,
      hairSide: 1,
      hairBack: 1,
    },
  ];
  const flipped = new Uint8Array(triCount);
  for (const pose of extremePoses) {
    const deformed = mesh.vertices.map((v) => deform(v, part, lm, pose));
    for (let t = 0; t < triCount; t++) {
      if (flipped[t] || Math.abs(restCrosses[t]) < 1e-6) continue;
      const pc = triCross(
        deformed[mesh.triangles[t * 3]],
        deformed[mesh.triangles[t * 3 + 1]],
        deformed[mesh.triangles[t * 3 + 2]],
      );
      // T10: a triangle collapsing to a sliver on the curved closing eye line is not a visible
      // inversion; only a signed area below -5% of the rest area counts (Rust `check_mesh_quality`).
      const r = restCrosses[t];
      if (pc * Math.sign(r) < -EXTREME_FLIP_COLLAPSE_RATIO * Math.abs(r)) flipped[t] = 1;
    }
  }
  const flippedAtExtremes = flipped.reduce((s, b) => s + b, 0);
  const warnings: string[] = [];
  if (holeCrossings > 0)
    warnings.push(`${part.id}: 빈 구멍(hole) 횡단 삼각형 ${holeCrossings}개`);
  if (longTriangles > 0)
    warnings.push(`${part.id}: 과도하게 긴 삼각형 ${longTriangles}개`);
  if (flippedAtExtremes > 0)
    warnings.push(`${part.id}: 극단 포즈에서 뒤집히는 삼각형 ${flippedAtExtremes}개`);
  return {
    partId: part.id,
    triangleCount: triCount,
    holeCrossings,
    longTriangles,
    flippedAtExtremes,
    extremePosesTested: extremePoses.length,
    warnings,
  };
}
function hairSwayProfile(part: Pick<Part, "id" | "role">): [number, number] {
  const role = inferPartRole(part.id, part.role);
  const match = /_(\d+)$/.exec(part.id);
  const strandIdx = Math.max(1, match ? Number(match[1]) : 1);
  const strandBoost = 1 + Math.min(4, Math.max(0, strandIdx - 1)) * 0.1;
  if (role === "hair_side_L" || role === "hair_side_R") {
    return [1.22 * strandBoost, 0.15];
  }
  if (role === "hair_back") {
    return [0.85 * strandBoost, 0.1];
  }
  return [1.0 * strandBoost, 0.0];
}

function applyBodySway(
  x: number,
  y: number,
  bodyPivotX: number,
  bodyPivotY: number,
  headH: number,
  params: Parameters,
  scale: number,
): Point {
  if (
    params.bodyAngleX === 0 &&
    params.bodyAngleY === 0 &&
    params.bodyAngleZ === 0 &&
    params.breath === 0
  ) {
    return { x, y };
  }
  const liftWeight = clamp((bodyPivotY - y) / (headH * 1.35), 0, 1.35);
  const sx = x + params.bodyAngleX * headH * 0.0022 * liftWeight * scale;
  const sy =
    y +
    (params.bodyAngleY * headH * 0.0014 - params.breath * headH * 0.015) *
      liftWeight *
      scale;
  const angle = ((params.bodyAngleZ * 0.45 * scale) * Math.PI) / 180;
  const dx = sx - bodyPivotX;
  const dy = sy - bodyPivotY;
  return {
    x: bodyPivotX + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: bodyPivotY + dx * Math.sin(angle) + dy * Math.cos(angle),
  };
}

export interface PartOverlapMargins {
  neckCollarX: number;
  neckCollarY: number;
  neckChinY: number;
  faceScalpMargin: number;
  eyeGazeX: number;
  eyeGazeY: number;
  hairSideFrontSeam: number;
  hairHatRoot: number;
  hairBackUnderlap: number;
  clothesHairUnderlap: number;
}

/**
 * FALLBACK ONLY (T13a): closed-form underlap budgets matching Rust `core::part_overlap_margins`,
 * used when only landmarks are known and no seam exists (e.g. the manual fill radius before parts
 * are stacked). Template hidden-area generation uses per-seam requirements measured from the real
 * `deform` over the shared pose envelope (`src-tauri/src/rig/seams.rs`, `POSE_ENVELOPE`). Do not
 * extend this formula; extend the envelope or the seam contract instead.
 */
export function partOverlapMargins(
  lm: Landmarks,
  w: number,
  h: number,
): PartOverlapMargins {
  const hf = buildHeadFrame(lm, w, h);
  const hh = Math.max(12, hf.hh);
  const eyeDist = Math.max(8, hf.eyeDist);
  const headDxMax = 30 * hh * 0.0025;
  const headDyMax = 30 * hh * 0.0018;
  const bodyDxMax = (10 * 0.0022 * 1.15 + (10 * 0.45 * Math.PI) / 180) * hh;
  const bodyDyMax = (10 * 0.0014 + 0.015) * 1.15 * hh;
  const headTiltSin = Math.sin((30 * Math.PI) / 180);
  const neckRotSin = Math.sin((30 * 0.78 * 0.5 * Math.PI) / 180);

  return {
    neckCollarX: Math.ceil(
      Math.max(
        eyeDist * 0.22,
        0.55 * headDxMax + 0.35 * hh * neckRotSin + 0.55 * bodyDxMax + 4,
      ),
    ),
    neckCollarY: Math.ceil(
      Math.max(
        eyeDist * 0.18,
        headDyMax + 0.55 * bodyDyMax + eyeDist * 0.27 * headTiltSin + 4,
      ),
    ),
    neckChinY: Math.ceil(
      Math.max(
        eyeDist * 0.18,
        headDyMax + eyeDist * 0.28 * headTiltSin + hh * 0.04 + 4,
      ),
    ),
    faceScalpMargin: Math.ceil(Math.max(eyeDist * 0.14, 0.08 * hh + 4)),
    eyeGazeX: Math.ceil(eyeDist * 0.065 + 3),
    eyeGazeY: Math.ceil(eyeDist * 0.055 + 3),
    hairSideFrontSeam: Math.ceil(Math.max(eyeDist * 0.15, 0.082 * hh + 4)),
    hairHatRoot: Math.ceil(Math.max(eyeDist * 0.13, 0.068 * hh + 4)),
    hairBackUnderlap: Math.ceil(
      Math.max(
        eyeDist * 0.3,
        headDxMax + hh * 0.04 * 0.85 * 1.5 * 1.8 + hh * 0.06 + 4,
      ),
    ),
    clothesHairUnderlap: Math.ceil(
      Math.max(eyeDist * 0.22, 1.5 * hh * 0.04 * 1.22 * 1.8 + 4),
    ),
  };
}

/**
 * Within the `eye` role, white/iris sublayers are occluded by lids/brows and need gaze-travel
 * underlap; lids/lashes are occluders and use the generic radius. Mirrors Rust
 * `core::is_eye_occluded_sublayer`.
 */
function isEyeOccludedSublayer(id: string): boolean {
  return id.endsWith("_white") || id.endsWith("_iris");
}

/**
 * Returns the motion-proportional manual/fallback occlusion fill radius for a part, dispatched by
 * its role (explicit `part.role`, else `inferPartRole`), identically to Rust
 * `core::recommended_fill_radius` (guarded by `tests/fixtures/fill-radius-parity.json`).
 */
export function recommendedFillRadius(
  part: Pick<Part, "id" | "role">,
  lm: Landmarks,
  w: number,
  h: number,
): number {
  const m = partOverlapMargins(lm, w, h);
  const hf = buildHeadFrame(lm, w, h);
  const generic = Math.max(6, Math.ceil(Math.max(8, hf.eyeDist) * 0.08));
  switch (inferPartRole(part.id, part.role)) {
    case "hair_back":
      return m.hairBackUnderlap;
    case "hair_front":
    case "hair_side_L":
    case "hair_side_R":
      return Math.max(m.hairSideFrontSeam, m.hairHatRoot);
    case "neck":
      return Math.max(m.neckCollarX, m.neckCollarY, m.neckChinY);
    case "face":
      return m.faceScalpMargin;
    case "body":
    case "clothes":
    case "hands":
      return m.clothesHairUnderlap;
    case "eye":
      return isEyeOccludedSublayer(part.id)
        ? Math.max(m.eyeGazeX, m.eyeGazeY)
        : generic;
    default:
      return generic;
  }
}

export interface RegionDeformParams {
  width: number;
  roundnessDelta: number;
  corner: number;
  upperCurveDelta: number;
  lowerCurveDelta: number;
  offsetX: number;
  offsetY: number;
}

export interface ShapeDeformInput {
  eyeL?: RegionDeformParams;
  eyeR?: RegionDeformParams;
  mouth?: RegionDeformParams;
}

// -------------------------------------------------------------------------------------------------
// T10 sealed eye rig — mirrors Rust `core::deform_eye` / `core::derive_eye_frames` (see the comment
// block there). All non-substitute eye layers of one side share one vertical field per head-local
// column: above the rest lash line the upper-lid map, below the lower line the lower-lid map, and a
// linear interpolation across the aperture. White/iris texels outside the aperture fold onto the lid
// edge, so at `eye = 0` the interior has zero height under the closed lid.
// -------------------------------------------------------------------------------------------------

export const EYE_FRAME_BINS = 16;
export const EYE_FRAME_REACH_ED = 0.9;
export const EYE_LID_REACH_ED = 0.2;
export const EYE_LID_RAMP_ED = 0.12;
export const EYE_LOWER_CLOSED_SCALE = 0.4;
export const EYE_INTERIOR_TUCK_ED = 0.01;
export const EYE_FOLD_ONSET_CLOSE = 0.05;
export const EYE_LASH_KEEP_ED = 0.03;
/** Extreme-pose flip threshold as a fraction of the rest area (Rust `EXTREME_FLIP_COLLAPSE_RATIO`). */
export const EXTREME_FLIP_COLLAPSE_RATIO = 0.05;

/** One aperture column sample in head-local coordinates (`toHeadLocal`). */
export interface EyeFrameSample {
  u: number;
  lash: number;
  lower: number;
}

export interface EyeFrames {
  L?: EyeFrameSample[];
  R?: EyeFrameSample[];
}

/** One torso attachment column sample in world canvas coordinates relative to `HeadFrame.originX`. */
export interface TorsoFrameSample {
  /** Horizontal offset from `hf.originX` (`x - cx`, canvas pixels). */
  u: number;
  /** Smoothed top canvas Y of the torso (`body`/`clothes`/`hands`) layers in this column. */
  top: number;
}

export interface MouthFrame {
  /** True when `mouth_inner` is a pre-drawn full-height cavity covered by `mouth_upper`/`mouth_lower`. */
  coverStyle: boolean;
  /** True when `mouth_inner` has visible (`mask >= 16`) pixels at rest. */
  restVisible: boolean;
  /** Head-local horizontal center and half-width of the mouth. */
  centerU: number;
  halfW: number;
  /** Head-local vertical extent of `mouth_inner` effective mask (`innerTopV <= innerBotV`). */
  innerTopV: number;
  innerBotV: number;
  /** Head-local seam line where `mouth_upper` and `mouth_lower` meet at rest. */
  lipSeamV: number;
  /** Head-local upward travel of `mouth_upper` at `mouth = 1.0`. */
  upperOpenSpan: number;
  /** Head-local downward travel of `mouth_lower` at `mouth = 1.0`. */
  lowerOpenSpan: number;
}

/**
 * Landmarks plus the derived eye aperture lines, B2 torso attachment line, and B3 mouth rig frame.
 * Never stored in the project (`project.landmarks` stays the five points); renderers derive it with
 * `rigLandmarks`.
 */
export type RigLandmarks = Landmarks & {
  eyeFrames?: EyeFrames;
  torsoFrame?: TorsoFrameSample[];
  mouthFrame?: MouthFrame;
};

export function eyeLayerSide(id: string): "L" | "R" | null {
  if (id.startsWith("eyeL")) return "L";
  if (id.startsWith("eyeR")) return "R";
  return null;
}

/** White or iris layer of an eye, including numbered extras (`eyeL_iris_2`). */
export function isEyeInteriorLayer(id: string): boolean {
  return /^eye[LR]_(white|iris)(_\d+)?$/.test(id);
}

export function isEyeIrisLayer(id: string): boolean {
  return isEyeInteriorLayer(id) && id.includes("_iris");
}

/** Rest aperture lines per eye from the visible white/iris masks (alpha ≥ 128). */
export function deriveEyeFrames(
  lm: Landmarks,
  parts: ReadonlyArray<Pick<Part, "id" | "mask">>,
  w: number,
  h: number,
): EyeFrames {
  const hf = buildHeadFrame(lm, 0, 0);
  const dist = hf.eyeDist;
  const sideFrame = (side: "L" | "R"): EyeFrameSample[] | undefined => {
    const eye = side === "L" ? lm.eyeL : lm.eyeR;
    const [eu, ev] = toHeadLocal(hf, eye.x, eye.y);
    const reach = dist * EYE_FRAME_REACH_ED;
    // Visible white ∪ iris near the eye; only the largest 8-connected component defines the
    // aperture (isolated specks inside the lash wing would make the corner samples falsely tall).
    const sel = new Uint8Array(w * h);
    for (const part of parts) {
      if (eyeLayerSide(part.id) !== side || !isEyeInteriorLayer(part.id) || !part.mask) continue;
      const m = part.mask;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (m[y * w + x] < 128) continue;
          const [u, v] = toHeadLocal(hf, x + 0.5, y + 0.5);
          if (Math.abs(u - eu) <= reach && Math.abs(v - ev) <= reach) sel[y * w + x] = 1;
        }
      }
    }
    let best: number[] = [];
    const seen = new Uint8Array(w * h);
    for (let start = 0; start < w * h; start++) {
      if (!sel[start] || seen[start]) continue;
      const comp = [start];
      seen[start] = 1;
      for (let k = 0; k < comp.length; k++) {
        const i = comp[k];
        const x = i % w;
        const y = (i - x) / w;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const j = ny * w + nx;
            if (sel[j] && !seen[j]) {
              seen[j] = 1;
              comp.push(j);
            }
          }
        }
      }
      if (comp.length > best.length) best = comp;
    }
    const us: number[] = [];
    const vs: number[] = [];
    for (const i of best) {
      const [u, v] = toHeadLocal(hf, (i % w) + 0.5, Math.floor(i / w) + 0.5);
      us.push(u);
      vs.push(v);
    }
    if (us.length < 8) return undefined;
    let umin = Infinity;
    let umax = -Infinity;
    for (const u of us) {
      umin = Math.min(umin, u);
      umax = Math.max(umax, u);
    }
    const span = umax - umin;
    if (span < 1) return undefined;
    const k = EYE_FRAME_BINS;
    const lash = new Array<number>(k).fill(Infinity);
    const lower = new Array<number>(k).fill(-Infinity);
    for (let i = 0; i < us.length; i++) {
      const b = Math.min(k - 1, Math.floor(((us[i] - umin) / span) * k));
      lash[b] = Math.min(lash[b], vs[i] - 0.5);
      lower[b] = Math.max(lower[b], vs[i] + 0.5);
    }
    // Conservative lines: each sample takes the extreme over its neighbouring bins, so the
    // piecewise-linear line never cuts a visible aperture pixel (rest pose stays exact).
    const out: EyeFrameSample[] = [];
    for (let b = 0; b < k; b++) {
      if (!Number.isFinite(lash[b])) continue;
      const a = Math.max(0, b - 1);
      const c = Math.min(k - 1, b + 1);
      const top = Math.min(lash[a], lash[b], lash[c]);
      const bottom = Math.max(lower[a], lower[b], lower[c]);
      out.push({
        u: umin + ((b + 0.5) * span) / k,
        lash: top,
        lower: Math.max(bottom, top + 1),
      });
    }
    return out;
  };
  const out: EyeFrames = {};
  const l = sideFrame("L");
  const r = sideFrame("R");
  if (l) out.L = l;
  if (r) out.R = r;
  return out;
}

/** Aperture used when no frame could be derived (landmarks only). */
export function defaultEyeFrame(eyeU: number, eyeV: number, dist: number): EyeFrameSample[] {
  return [-1, -0.5, 0, 0.5, 1].map((t) => {
    const k = 1 - 0.6 * t * t;
    return {
      u: eyeU + t * 0.3 * dist,
      lash: eyeV - 0.2 * dist * k,
      lower: eyeV + 0.13 * dist * k,
    };
  });
}

/** `[lash, lower]` at head-local column `u` (piecewise linear, constant beyond the ends). */
export function eyeLinesAt(samples: readonly EyeFrameSample[], u: number): [number, number] {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (u <= first.u) return [first.lash, first.lower];
  if (u >= last.u) return [last.lash, last.lower];
  for (let i = 0; i + 1 < samples.length; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    if (u <= b.u) {
      const t = b.u > a.u ? (u - a.u) / (b.u - a.u) : 0;
      return [a.lash + (b.lash - a.lash) * t, a.lower + (b.lower - a.lower) * t];
    }
  }
  return [last.lash, last.lower];
}

const rigLandmarksCache = new WeakMap<
  object,
  { landmarks: Landmarks; width: number; height: number; value: RigLandmarks }
>();

/** `project.landmarks` with eye frames and torso frame derived from the project's masks (memoised). */
export function rigLandmarks(project: {
  landmarks: Landmarks;
  parts: ReadonlyArray<Pick<Part, "id" | "mask"> & Partial<Pick<Part, "role" | "fillMask">>>;
  width: number;
  height: number;
}): RigLandmarks {
  const key = project.parts as object;
  const hit = rigLandmarksCache.get(key);
  if (
    hit &&
    hit.landmarks === project.landmarks &&
    hit.width === project.width &&
    hit.height === project.height
  ) {
    return hit.value;
  }
  const value: RigLandmarks = {
    ...project.landmarks,
    eyeFrames: deriveEyeFrames(project.landmarks, project.parts, project.width, project.height),
    torsoFrame: deriveTorsoFrame(project.landmarks, project.parts, project.width, project.height),
    mouthFrame: deriveMouthFrame(project.landmarks, project.parts, project.width, project.height),
  };
  rigLandmarksCache.set(key, {
    landmarks: project.landmarks,
    width: project.width,
    height: project.height,
    value,
  });
  return value;
}

/** Static eye-shape vertical warp at posed column `pu` (Rust `eye_shape_v`). */
function eyeShapeV(
  pv0: number,
  pu: number,
  eyeU: number,
  eyeV: number,
  dist: number,
  isLeft: boolean,
  shape: RegionDeformParams,
  isIris: boolean,
  legacy?: { skipUpper: boolean; fullUpper: boolean; fullLower: boolean },
): number {
  let pv = pv0;
  const nx = (pu - eyeU) / Math.max(1, dist * 0.24);
  const centerArch = Math.max(0, 1 - nx * nx);
  const eyeSign = isLeft ? 1 : -1;
  const outerSigned = clamp(nx * eyeSign, -0.4, 1.2);
  pv -= shape.corner * dist * 0.045 * outerSigned;
  if (legacy?.fullUpper) {
    pv -= shape.upperCurveDelta * dist * 0.055 * centerArch;
  } else if (!legacy?.skipUpper) {
    const upperMask = clamp((eyeV + dist * 0.06 - pv) / Math.max(1, dist * 0.14), 0, 1);
    pv -= shape.upperCurveDelta * dist * 0.055 * centerArch * upperMask;
  }
  const lowerMask = legacy?.fullLower
    ? 1
    : clamp((pv - (eyeV - dist * 0.02)) / Math.max(1, dist * 0.14), 0, 1);
  pv += shape.lowerCurveDelta * dist * 0.045 * centerArch * lowerMask;
  if (!isIris) {
    pv = eyeV + (pv - eyeV) * (1 + shape.roundnessDelta * 0.32 * centerArch);
  }
  return pv;
}

/** Eye block of `deformUncoupled` (Rust `deform_eye`): head-local `(pu, pv)` in → out. */
function deformEye(
  pu0: number,
  pv0: number,
  id: string,
  lm: RigLandmarks,
  hf: HeadFrame,
  params: Parameters,
  shapeDeform?: ShapeDeformInput,
): [number, number] {
  const dist = hf.eyeDist;
  const isLeft = id.startsWith("eyeL");
  const side = isLeft ? "L" : "R";
  const eye = lm[`eye${side}`];
  const [eyeU, eyeV] = toHeadLocal(hf, eye.x, eye.y);
  const open = params[`eye${side}`];
  const smile = params[`eye${side}Smile`];
  const shape = isLeft ? shapeDeform?.eyeL : shapeDeform?.eyeR;
  const isIris = id.endsWith("_iris") || isEyeIrisLayer(id);
  let pu = pu0;
  let pv = pv0;
  if (id.includes("_sub_")) {
    // Substitute layers keep the pre-T10 static shape warp only.
    if (shape) {
      pu += shape.offsetX * dist * 0.14;
      pv += shape.offsetY * dist * 0.12;
      const ws = isIris ? 1 + (shape.width - 1) * 0.45 : shape.width;
      pu = eyeU + (pu - eyeU) * ws;
      pv = eyeShapeV(pv, pu, eyeU, eyeV, dist, isLeft, shape, isIris, {
        skipUpper: id.endsWith("_upper"),
        fullUpper: id.endsWith("_sub_lid"),
        fullLower: id.endsWith("_lower"),
      });
    }
    return [pu, pv];
  }
  const offX = shape?.offsetX ?? 0;
  const offY = shape?.offsetY ?? 0;
  const width = shape?.width ?? 1;
  if (shape) {
    pu += offX * dist * 0.14;
    pv += offY * dist * 0.12;
    const ws = isIris ? 1 + (width - 1) * 0.45 : width;
    pu = eyeU + (pu - eyeU) * ws;
    pv = eyeShapeV(pv, pu, eyeU, eyeV, dist, isLeft, shape, isIris);
  }
  if (isIris) {
    pu += params.eyeBallX * dist * 0.045;
    pv -= params.eyeBallY * dist * 0.025;
  }
  const close = clamp(1 - open, 0, 1);
  const widen = clamp(open - 1, 0, 0.3);
  const curveDelta = shape?.upperCurveDelta ?? 0;
  const posCurve = Math.max(0, curveDelta);
  const negCurve = Math.max(0, -curveDelta);
  const nxC = (pu - eyeU) / Math.max(1, dist * 0.25);
  const arch = Math.max(0, 1 - nxC * nxC);
  // Rest column of the aperture lines under this posed column (inverse of the white's width map).
  let uRest = pu;
  if (shape && Math.abs(width) > 1e-6) {
    uRest = eyeU + (pu - eyeU) / width - offX * dist * 0.14;
  }
  const frame = lm.eyeFrames?.[side];
  const samples = frame && frame.length > 0 ? frame : defaultEyeFrame(eyeU, eyeV, dist);
  const [lashR, lowerR] = eyeLinesAt(samples, uRest);
  const interior = isEyeInteriorLayer(id) || id.endsWith("_white") || isIris;
  const warp = (v: number) =>
    shape ? eyeShapeV(v + offY * dist * 0.12, pu, eyeU, eyeV, dist, isLeft, shape, false) : v;
  const la = warp(lashR);
  const ba = Math.max(warp(lowerR), la + 0.5);
  const dA = warp(eyeV) - eyeV;
  // Closing line: the pre-T10 full-closure seam at the eye-centre column, kept as the same fraction
  // λ of the aperture height across the eye (corners barely move), plus expression curvature and the
  // pre-T10 sad (∪) lid drop (no expression's lash travel shrinks); never above the lash line.
  const [lashC, lowerC] = eyeLinesAt(samples, eyeU);
  const lambda = clamp((eyeV + dist * 0.022 - lashC) / Math.max(1, lowerC - lashC), 0, 1);
  const s1 = Math.max(
    la +
      lambda * (ba - la) -
      (smile * 0.032 + posCurve * 0.028) * dist * arch +
      negCurve * (0.045 * arch - 0.018 * (1 - arch)) * dist +
      negCurve * ((0.04 + 0.055) * arch - 0.025 * (1 - arch)) * dist,
    la,
  );
  const liftOpen = smile * 0.045 * dist * arch;
  const target = s1 - smile * 0.018 * dist * arch;
  const sigma = clamp(
    0.22 + clamp(0.14 * smile + 0.12 * posCurve - 0.03 * negCurve, -0.03, 0.2) * arch,
    0.2,
    0.42,
  );
  const reach = dist * EYE_LID_REACH_ED;
  const ramp = Math.max(1, dist * EYE_LID_RAMP_ED);
  const lowerSmile = smile * 0.025 * dist * arch;
  // Closed-lid band: the lash stroke nearest the lid edge keeps its thickness; only the eyelid
  // skin above it is compressed by σ (a squashed thin stroke aliases into a dotted line).
  const keep = dist * EYE_LASH_KEEP_ED;
  const closedOffset = (x: number) => (x >= -keep ? x : -keep + (x + keep) * sigma);
  const mLid = (v: number) => {
    const aw = clamp((v - (la - reach - ramp)) / ramp, 0, 1);
    let r = v + aw * (close * (target + closedOffset(v - la) - v) - (1 - close) * liftOpen);
    if (widen > 0) r -= aw * Math.max(0, eyeV + dA - v) * 0.28 * widen;
    return r;
  };
  const mLo = (v: number) => {
    const aw = clamp((ba + reach + ramp - v) / ramp, 0, 1);
    return (
      v + aw * (close * (target + (v - ba) * EYE_LOWER_CLOSED_SCALE - v) - (1 - close) * lowerSmile)
    );
  };
  // White/iris texels outside the rest aperture fold onto the lid edge (never pulled into view).
  // Tuck the collapsing white/iris and the lower lid glued to it into the closed upper-lid band
  // (zero at rest; the upper lid is not shifted).
  const tuck = EYE_INTERIOR_TUCK_ED * dist * close * close;
  const lowerAw = (v: number) => clamp((ba + reach + ramp - v) / ramp, 0, 1);
  const interp = (v: number) => {
    const lo = mLid(la);
    const hi = mLo(ba);
    return lo + ((v - la) / (ba - la)) * (hi - lo);
  };
  const shared = (v: number) => (v <= la ? mLid(v) : v >= ba ? mLo(v) : interp(v));
  if (interior) {
    // Outside the aperture, white/iris fold onto the lid edge once the eye moves (identity at rest).
    const folded = pv <= la ? mLid(la) : pv >= ba ? mLo(ba) : interp(pv);
    const unfolded = shared(pv);
    const shapeMag = shape
      ? Math.max(
          Math.abs(shape.width - 1),
          Math.abs(shape.roundnessDelta),
          Math.abs(shape.corner),
          Math.abs(shape.upperCurveDelta),
          Math.abs(shape.lowerCurveDelta),
          Math.abs(shape.offsetX),
          Math.abs(shape.offsetY),
        )
      : 0;
    // Gaze moves only the iris; the white folds with lid motion alone.
    const gaze = isIris ? Math.max(Math.abs(params.eyeBallX), Math.abs(params.eyeBallY)) : 0;
    const motion = Math.max(
      close,
      gaze,
      Math.abs(smile),
      widen,
      shapeMag,
    );
    const k = Math.min(1, motion / EYE_FOLD_ONSET_CLOSE);
    pv = unfolded + (folded - unfolded) * k - tuck;
  } else if (id.includes("_upper")) {
    // Corner-wing texels below the lash line translate with the lash (no collapse, no line break).
    pv = pv <= la ? mLid(pv) : pv + (mLid(la) - la);
  } else if (id.includes("_lower")) {
    pv = pv >= ba ? mLo(pv) - tuck * lowerAw(pv) : pv + (mLo(ba) - ba) - tuck;
  } else {
    pv = shared(pv);
  }
  return [pu, pv];
}

// -------------------------------------------------------------------------------------------------
// T13b coupled seam deformation — mirrors Rust `core::deform_with_shapes` (see the comment block
// there). `coupled(x) = own(x) + c(x)·(partner(x) − own(x))`; `c` is 1 on the seam line and exactly 0
// beyond the falloff, so points far from seams keep their full motion. No parameter range or
// coefficient changes.
// -------------------------------------------------------------------------------------------------

/** Neck head-follow span below the chin (head heights); shared by the neck weight and coupling. */
export const NECK_SPAN_HH = 0.42;
/** Neck-top ↔ head coupling falloff below the chin line (head heights). */
export const NECK_HEAD_COUPLING_FALLOFF_HH = 0.06;
/** Hair-root ↔ scalp coupling band below each strand's sway root (head heights). */
export const HAIR_ROOT_COUPLING_BAND_HH = 0.25;
/** Collar column: full coupling within this |u| (eye distances) of the head axis… */
export const COLLAR_COUPLING_INNER_ED = 0.35;
/** …fading to none at this |u|. */
export const COLLAR_COUPLING_OUTER_ED = 0.6;
/** B2 torso frame column width (eye distances). */
export const TORSO_FRAME_BIN_ED = 0.125;
/** B2 maximum slope |d(top)/dx| of the smoothed torso top line. */
export const TORSO_FRAME_MAX_SLOPE = 0.5;
/** B2 minimum hair → body vertical transition band (head heights). */
export const HAIR_BODY_MIN_BAND_HH = 0.22;
/** B2 lateral scaling of the hair → body transition band (`band >= ratio · |x - cx|`). */
export const HAIR_BODY_BAND_X_RATIO = 1.15;
/** B2 outside the face (`|pu| ≥ inner·ed` → `outer·ed`), floor rises from `mouth_v` to `eye_mid_v`. */
export const HAIR_BODY_OUTER_START_INNER_ED = 0.7;
export const HAIR_BODY_OUTER_START_OUTER_ED = 1.1;
/** B2 `hair_back` directly behind the neck blends toward `neck`, fading to `clothes`. */
export const HAIR_BACK_NECK_INNER_ED = 0.45;
export const HAIR_BACK_NECK_OUTER_ED = 0.65;
export const HAIR_BACK_NECK_MAX_SHARE = 0.75;

/** B2: smoothed top line of the torso layers (roles `body` / `clothes` / `hands`, effective alpha
 * ≥ 128, canvas `y ≥ mouth.y`) per `TORSO_FRAME_BIN_ED`-wide column relative to `hf.originX`.
 * Mirrors Rust `core::derive_torso_frame`. */
export function deriveTorsoFrame(
  lm: Landmarks,
  parts: ReadonlyArray<Pick<Part, "id" | "mask"> & Partial<Pick<Part, "role" | "fillMask">>>,
  w: number,
  h: number,
): TorsoFrameSample[] | undefined {
  const hf = buildHeadFrame(lm, 0, 0);
  const bin = hf.eyeDist * TORSO_FRAME_BIN_ED;
  const cx = hf.originX;
  const minY = lm.mouth.y;
  const tops = new Map<number, number>();
  for (const part of parts) {
    const role = inferPartRole(part.id, part.role);
    if (role !== "body" && role !== "clothes" && role !== "hands") continue;
    const m = part.mask;
    const f = part.fillMask;
    if (!m && !f) continue;
    for (let y = 0; y < h; y++) {
      if (y + 0.5 < minY) continue;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const idx = row + x;
        const eff = Math.max(m ? m[idx] : 0, f ? f[idx] : 0);
        if (eff < 128) continue;
        const dx = x + 0.5 - cx;
        const k = Math.floor(dx / bin);
        const prev = tops.get(k);
        if (prev === undefined || y < prev) tops.set(k, y);
      }
    }
  }
  if (tops.size === 0) return undefined;
  const keys = Array.from(tops.keys()).sort((a, b) => a - b);
  const k0 = keys[0];
  const k1 = keys[keys.length - 1];
  const n = k1 - k0 + 1;
  const raw = new Float64Array(n);
  let ki = 0;
  for (let i = 0; i < n; i++) {
    const k = k0 + i;
    const hit = tops.get(k);
    if (hit !== undefined) {
      raw[i] = hit;
      while (ki < keys.length && keys[ki] <= k) ki++;
    } else {
      const ka = keys[ki - 1];
      const kb = keys[ki];
      const ta = tops.get(ka)!;
      const tb = tops.get(kb)!;
      raw[i] = ta + ((tb - ta) * (k - ka)) / (kb - ka);
    }
  }
  const maxStep = TORSO_FRAME_MAX_SLOPE * bin;
  for (let i = 1; i < n; i++) {
    raw[i] = Math.min(raw[i], raw[i - 1] + maxStep);
  }
  for (let i = n - 2; i >= 0; i--) {
    raw[i] = Math.min(raw[i], raw[i + 1] + maxStep);
  }
  for (let pass = 0; pass < 2; pass++) {
    const prev = Float64Array.from(raw);
    for (let i = 0; i < n; i++) {
      const a = prev[Math.max(0, i - 1)];
      const c = prev[Math.min(n - 1, i + 1)];
      raw[i] = 0.25 * a + 0.5 * prev[i] + 0.25 * c;
    }
  }
  const out: TorsoFrameSample[] = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = { u: (k0 + i + 0.5) * bin, top: raw[i] };
  }
  return out;
}

/** Torso top at column offset `u = x - cx` (piecewise linear, constant beyond ends). Mirrors Rust
 * `core::torso_top_at`. */
export function torsoTopAt(samples: readonly TorsoFrameSample[], u: number): number {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (u <= first.u) return first.top;
  if (u >= last.u) return last.top;
  for (let i = 0; i + 1 < samples.length; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    if (u <= b.u) {
      const t = b.u > a.u ? (u - a.u) / (b.u - a.u) : 0;
      return a.top + (b.top - a.top) * t;
    }
  }
  return last.top;
}

/**
 * Derives a `MouthFrame` from the visible and effective (`mask ∪ fillMask`) masks of
 * `mouth_inner`, `mouth_upper`, and `mouth_lower`. Mirrors Rust `core::derive_mouth_frame`.
 */
export function deriveMouthFrame(
  lm: Landmarks,
  parts: readonly Pick<Part, "id" | "mask" | "fillMask">[],
  w: number,
  h: number,
): MouthFrame | undefined {
  if (w <= 0 || h <= 0) return undefined;
  const n = w * h;
  const innerPart = parts.find((p) => p.id === "mouth_inner");
  if (!innerPart || innerPart.mask.length !== n) return undefined;
  const upperPart = parts.find((p) => p.id === "mouth_upper");
  const lowerPart = parts.find((p) => p.id === "mouth_lower");

  const innerEff = effectiveMask(innerPart);
  const innerVis = innerPart.mask;
  const upperEff =
    upperPart && upperPart.mask.length === n ? effectiveMask(upperPart) : undefined;
  const lowerEff =
    lowerPart && lowerPart.mask.length === n ? effectiveMask(lowerPart) : undefined;

  const hf = buildHeadFrame(lm, w, h);
  const hh = hf.hh;
  const dist = hf.eyeDist;
  const [, mouthV] = toHeadLocal(hf, lm.mouth.x, lm.mouth.y);

  let innerEffPx = 0;
  let innerCoveredPx = 0;
  let innerVisPx = 0;
  let innerMinU = Infinity;
  let innerMaxU = -Infinity;
  let innerTopV = Infinity;
  let innerBotV = -Infinity;

  let upperPx = 0;
  let upperBotV = -Infinity;

  let lowerPx = 0;
  let lowerTopV = Infinity;
  let lowerBotV = -Infinity;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const ie = innerEff[idx];
      const ue = upperEff ? upperEff[idx] : 0;
      const le = lowerEff ? lowerEff[idx] : 0;
      if (innerVis[idx] >= 16) innerVisPx++;
      if (ie < 64 && ue < 64 && le < 64) continue;
      const [u, v] = toHeadLocal(hf, x + 0.5, y + 0.5);
      if (ie >= 64) {
        innerEffPx++;
        if (ue >= 64 || le >= 64) innerCoveredPx++;
        if (u < innerMinU) innerMinU = u;
        if (u > innerMaxU) innerMaxU = u;
        if (v < innerTopV) innerTopV = v;
        if (v > innerBotV) innerBotV = v;
      }
      if (ue >= 64) {
        upperPx++;
        if (v > upperBotV) upperBotV = v;
      }
      if (le >= 64) {
        lowerPx++;
        if (v < lowerTopV) lowerTopV = v;
        if (v > lowerBotV) lowerBotV = v;
      }
    }
  }

  if (innerEffPx < 16) return undefined;

  const coverRatio = innerCoveredPx / innerEffPx;
  const innerH = Math.max(0, innerBotV - innerTopV);
  const lowerH = lowerPx > 0 ? Math.max(0, lowerBotV - lowerTopV) : 0;
  const coverStyle =
    (upperPx > 0 || lowerPx > 0) &&
    coverRatio >= 0.45 &&
    innerH >= Math.max(hh * 0.055, 12.0) &&
    lowerH >= innerH * 0.4;
  const restVisible = innerVisPx > 0;
  const centerU = 0.5 * (innerMinU + innerMaxU);
  const halfW = Math.max(0.5 * (innerMaxU - innerMinU), dist * 0.08);
  const lipSeamV = upperPx > 0 && lowerPx > 0 ? 0.5 * (upperBotV + lowerTopV) : mouthV;
  const upperOpenSpan = clamp(
    Math.max(lipSeamV - innerTopV, hh * 0.012) * 0.65,
    hh * 0.012,
    hh * 0.045,
  );
  const chinMargin = Math.max((hf.chinV - lipSeamV) * 0.55, hh * 0.03);
  const lowerOpenSpan = Math.min(
    Math.min(Math.max(innerBotV - lipSeamV, hh * 0.03), chinMargin),
    hh * 0.11,
  );

  return {
    coverStyle,
    restVisible,
    centerU,
    halfW,
    innerTopV,
    innerBotV,
    lipSeamV,
    upperOpenSpan,
    lowerOpenSpan,
  };
}

function smoothstep01(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface SeamCouplingWeights {
  neckHead: number;
  neckBody: number;
  collar: number;
  hairRoot: number;
  hairBody: number;
}

type CouplingClass = "neck" | "collar" | "hair" | "none";

function couplingClass(part: Pick<Part, "id" | "role">): CouplingClass {
  const role = inferPartRole(part.id, part.role);
  if (role === "neck") return "neck";
  if (isHairPart(part)) return "hair";
  if (role === "body" || role === "clothes") return "collar";
  return "none";
}

function neckCoupling(hf: HeadFrame, pv: number): [number, number] {
  return [
    1 - smoothstep01(hf.chinV, hf.chinV + hf.hh * NECK_HEAD_COUPLING_FALLOFF_HH, pv),
    smoothstep01(hf.chinV, hf.chinV + hf.hh * NECK_SPAN_HH, pv),
  ];
}

/** Coupling weights `deform` uses for a layer at a rest point (pose independent). Mirrors Rust
 * `core::seam_coupling_weights`. */
export function seamCouplingWeights(
  p: Point,
  part: Pick<Part, "id" | "role">,
  lm: RigLandmarks,
): SeamCouplingWeights {
  const hf = buildHeadFrame(lm, 0, 0);
  const [pu, pv] = toHeadLocal(hf, p.x, p.y);
  const out: SeamCouplingWeights = { neckHead: 0, neckBody: 0, collar: 0, hairRoot: 0, hairBody: 0 };
  const cls = couplingClass(part);
  if (cls === "neck") {
    [out.neckHead, out.neckBody] = neckCoupling(hf, pv);
  }
  if (cls === "collar") {
    // Only the neck-base (body-side) component; the neck-top ↔ head weight stays 0.
    const [, neckBody] = neckCoupling(hf, pv);
    const column =
      1 -
      smoothstep01(
        hf.eyeDist * COLLAR_COUPLING_INNER_ED,
        hf.eyeDist * COLLAR_COUPLING_OUTER_ED,
        Math.abs(pu),
      );
    out.neckBody = neckBody;
    out.collar = column * neckBody;
  }
  if (cls === "hair") {
    const [, rootOffset] = hairSwayProfile(part);
    const rootY = lm.crown.y + hf.hh * rootOffset;
    const t = (p.y - rootY) / hf.hh;
    out.hairRoot = 1 - smoothstep01(0, HAIR_ROOT_COUPLING_BAND_HH, t);
    out.hairBody = hairBodyWeight(hf, lm, p);
  }
  return out;
}

function hairBodyBand(hf: HeadFrame, lm: RigLandmarks, p: Point): [number, number] | null {
  const frame = lm.torsoFrame;
  if (!frame || frame.length === 0) return null;
  const [pu] = toHeadLocal(hf, p.x, p.y);
  const [, mouthV] = toHeadLocal(hf, lm.mouth.x, lm.mouth.y);
  const [, eyeLV] = toHeadLocal(hf, lm.eyeL.x, lm.eyeL.y);
  const [, eyeRV] = toHeadLocal(hf, lm.eyeR.x, lm.eyeR.y);
  const eyeMidV = (eyeLV + eyeRV) * 0.5;
  const outerT = smoothstep01(
    hf.eyeDist * HAIR_BODY_OUTER_START_INNER_ED,
    hf.eyeDist * HAIR_BODY_OUTER_START_OUTER_ED,
    Math.abs(pu),
  );
  const vFloor = mouthV + (eyeMidV - mouthV) * outerT;
  const yFloor = hf.originY + pu * hf.exY + vFloor * hf.eyY;
  const dx = p.x - hf.originX;
  const minBand = Math.max(hf.hh * HAIR_BODY_MIN_BAND_HH, Math.abs(dx) * HAIR_BODY_BAND_X_RATIO);
  const top = torsoTopAt(frame, dx);
  const y0 = Math.max(top - minBand, yFloor);
  const y1 = Math.max(top, y0 + minBand);
  return [y0, y1];
}

function hairBodyWeight(hf: HeadFrame, lm: RigLandmarks, p: Point): number {
  const band = hairBodyBand(hf, lm, p);
  if (!band) return 0;
  return smoothstep01(band[0], band[1], p.y);
}

function hairBackNeckShare(hf: HeadFrame, part: Pick<Part, "id" | "role">, p: Point): number {
  if (inferPartRole(part.id, part.role) !== "hair_back") return 0;
  const absDx = Math.abs(p.x - hf.originX);
  return (
    HAIR_BACK_NECK_MAX_SHARE *
    (1 -
      smoothstep01(
        hf.eyeDist * HAIR_BACK_NECK_INNER_ED,
        hf.eyeDist * HAIR_BACK_NECK_OUTER_ED,
        absDx,
      ))
  );
}

function coupledNeckField(
  p: Point,
  rawNeck: Point,
  wts: SeamCouplingWeights,
  lm: Landmarks,
  params: Parameters,
): Point {
  let x = rawNeck.x;
  let y = rawNeck.y;
  if (wts.neckHead > 0) {
    const head = deformUncoupled(p, { id: "face" }, lm, params);
    x += (head.x - x) * wts.neckHead;
    y += (head.y - y) * wts.neckHead;
  }
  if (wts.neckBody > 0) {
    const body = deformUncoupled(p, { id: "body" }, lm, params);
    x += (body.x - x) * wts.neckBody;
    y += (body.y - y) * wts.neckBody;
  }
  return { x, y };
}

export function deform(
  p: Point,
  part: Pick<Part, "id" | "role">,
  lm: RigLandmarks,
  params: Parameters,
  shapeDeform?: ShapeDeformInput,
): Point {
  const raw = deformUncoupled(p, part, lm, params, shapeDeform);
  const cls = couplingClass(part);
  if (cls === "none") return raw;
  const wts = seamCouplingWeights(p, part, lm);
  if (cls === "neck") return coupledNeckField(p, raw, wts, lm, params);
  if (cls === "collar") {
    if (wts.collar <= 0) return raw;
    // Neck-base field: raw neck blended toward the body (no neck-top ↔ head term).
    const rawNeck = deformUncoupled(p, { id: "neck" }, lm, params);
    const base = coupledNeckField(p, rawNeck, wts, lm, params);
    return {
      x: raw.x + (base.x - raw.x) * wts.collar,
      y: raw.y + (base.y - raw.y) * wts.collar,
    };
  }
  if (wts.hairRoot <= 0 && wts.hairBody <= 0) return raw;
  const head = deformUncoupled(p, { id: "face" }, lm, params);
  let x = raw.x + (head.x - raw.x) * wts.hairRoot;
  let y = raw.y + (head.y - raw.y) * wts.hairRoot;
  if (wts.hairBody > 0) {
    let torso = deform(p, { id: "clothes" }, lm, params);
    const hf = buildHeadFrame(lm, 0, 0);
    const neckShare = hairBackNeckShare(hf, part, p);
    if (neckShare > 0) {
      const neck = deform(p, { id: "neck" }, lm, params);
      torso = {
        x: torso.x + (neck.x - torso.x) * neckShare,
        y: torso.y + (neck.y - torso.y) * neckShare,
      };
    }
    x += (torso.x - head.x) * wts.hairBody;
    y += (torso.y - head.y) * wts.hairBody;
  }
  return { x, y };
}

/** T13b uncoupled per-layer field (the pre-T13b `deform`); mirrors Rust `core::deform_uncoupled`.
 * Kept for before/after measurements and the parity fixture; rendering uses `deform`. */
export function deformUncoupled(
  p: Point,
  part: Pick<Part, "id" | "role">,
  lm: RigLandmarks,
  params: Parameters,
  shapeDeform?: ShapeDeformInput,
): Point {
  const hf = buildHeadFrame(lm, 0, 0);
  const cx = hf.originX,
    headH = hf.hh,
    eyeDist = hf.eyeDist,
    bodyPivotX = cx,
    bodyPivotY = lm.chin.y + headH * 1.15;
  const role = inferPartRole(part.id, part.role);
  if (
    part.id === "body" ||
    role === "clothes" ||
    role === "hands" ||
    part.id.startsWith("clothes") ||
    part.id === "hands" ||
    part.id.startsWith("hands_")
  ) {
    return applyBodySway(p.x, p.y, bodyPivotX, bodyPivotY, headH, params, 1);
  }
  let [pu, pv] = toHeadLocal(hf, p.x, p.y);
  const [mouthU, mouthV] = toHeadLocal(hf, lm.mouth.x, lm.mouth.y);
  const [, eyeLV] = toHeadLocal(hf, lm.eyeL.x, lm.eyeL.y);
  const [, eyeRV] = toHeadLocal(hf, lm.eyeR.x, lm.eyeR.y);
  const eyeMidV = (eyeLV + eyeRV) * 0.5;
  const isSubLayer = part.id.includes("_sub_");
  if (part.id.startsWith("eye")) {
    [pu, pv] = deformEye(pu, pv, part.id, lm, hf, params, shapeDeform);
  }
  if (part.id.startsWith("brow")) {
    const isL = part.id.startsWith("browL");
    const browY = isL ? params.browLY : params.browRY;
    const browForm = isL ? params.browLForm : params.browRForm;
    pv -= browY * headH * 0.045;
    const innerFactor = 1 - clamp(Math.abs(pu) / (eyeDist * 0.65), 0, 1);
    pv -= browForm * headH * 0.028 * innerFactor;
  }
  if (part.id.startsWith("mouth")) {
    const mShape = shapeDeform?.mouth;
    const coverMf = !isSubLayer && lm.mouthFrame?.coverStyle ? lm.mouthFrame : undefined;
    if (coverMf) {
      const open = clamp(params.mouth, 0, 1);
      const form = params.mouthForm;
      const shapeOffsetY = mShape ? mShape.offsetY * headH * 0.04 : 0;
      if (mShape) {
        pu += mShape.offsetX * eyeDist * 0.12;
        pu = coverMf.centerU + (pu - coverMf.centerU) * mShape.width;
      }
      const mdx = pu - coverMf.centerU;
      pu += mdx * form * 0.14;
      const mnx = (pu - coverMf.centerU) / Math.max(1, coverMf.halfW);
      const mCenter = Math.max(0, 1 - mnx * mnx);
      const cornerW = clamp(Math.abs(mnx), 0, 1.2);
      let cornerDv = -form * headH * 0.016 * cornerW * cornerW;
      let upperCurveDv = 0;
      let lowerCurveDv = 0;
      if (mShape) {
        cornerDv -= mShape.corner * headH * 0.028 * cornerW * cornerW;
        upperCurveDv -= mShape.upperCurveDelta * headH * 0.024 * mCenter;
        lowerCurveDv += mShape.lowerCurveDelta * headH * 0.026 * mCenter;
      }
      const upperDv =
        cornerDv - open * coverMf.upperOpenSpan * (0.45 + 0.55 * mCenter) + upperCurveDv;
      const lowerDv =
        cornerDv + open * coverMf.lowerOpenSpan * (0.35 + 0.65 * mCenter) + lowerCurveDv;
      if (part.id === "mouth_upper") {
        pv += shapeOffsetY + upperDv;
        if (mShape) {
          pv =
            coverMf.lipSeamV +
            (pv - coverMf.lipSeamV) * (1 + mShape.roundnessDelta * 0.3 * mCenter);
        }
      } else if (part.id === "mouth_lower") {
        pv += shapeOffsetY + lowerDv;
        if (mShape) {
          pv =
            coverMf.lipSeamV +
            (pv - coverMf.lipSeamV) * (1 + mShape.roundnessDelta * 0.3 * mCenter);
        }
      } else if (part.id === "mouth_inner") {
        if (open > 1e-5 || Math.abs(form) > 1e-5 || mShape) {
          pv += shapeOffsetY + cornerDv * 0.35;
          const apTop = coverMf.lipSeamV + upperDv + shapeOffsetY - 2.0;
          const apBot = coverMf.lipSeamV + lowerDv + shapeOffsetY + 2.0;
          if (apBot < apTop) {
            pv = 0.5 * (apTop + apBot);
          } else {
            pv = clamp(pv, apTop, apBot);
          }
        }
      } else {
        pv += shapeOffsetY + cornerDv;
      }
    } else {
      if (mShape) {
        pu += mShape.offsetX * eyeDist * 0.12;
        pv += mShape.offsetY * headH * 0.04;
        pu = mouthU + (pu - mouthU) * mShape.width;
        const mnx = (pu - mouthU) / Math.max(1, eyeDist * 0.16);
        const mCenter = Math.max(0, 1 - mnx * mnx);
        const mCornerW = clamp(Math.abs(mnx), 0, 1.2);
        pv -= mShape.corner * headH * 0.028 * mCornerW * mCornerW;
        pv = mouthV + (pv - mouthV) * (1 + mShape.roundnessDelta * 0.3 * mCenter);
        const upperW =
          part.id === "mouth_upper" || part.id === "mouth_sub_lip"
            ? 1
            : clamp((mouthV + headH * 0.02 - pv) / Math.max(1, headH * 0.04), 0, 1);
        const lowerW =
          part.id === "mouth_lower" || part.id === "mouth_sub_lip"
            ? 1
            : clamp((pv - (mouthV - headH * 0.02)) / Math.max(1, headH * 0.04), 0, 1);
        pv -= mShape.upperCurveDelta * headH * 0.024 * mCenter * upperW;
        pv += mShape.lowerCurveDelta * headH * 0.026 * mCenter * lowerW;
      }
      if (!isSubLayer) {
        const mdx = pu - mouthU;
        const cornerW = clamp(Math.abs(mdx) / Math.max(1, eyeDist * 0.18), 0, 1.2);
        pu += mdx * params.mouthForm * 0.14;
        pv -= params.mouthForm * headH * 0.016 * cornerW * cornerW;
        if (part.id === "mouth_upper") pv -= params.mouth * headH * 0.012;
        if (part.id === "mouth_lower") pv += params.mouth * headH * 0.045;
        if (part.id === "mouth_inner")
          pv = mouthV + (pv - mouthV) * (1 + params.mouth * 2);
      }
    }
  }
  const weight =
    part.id === "neck"
      ? clamp((hf.chinV + headH * NECK_SPAN_HH - pv) / (headH * NECK_SPAN_HH), 0, 1)
      : 1;
  pu +=
    params.angleX *
    headH *
    0.0025 *
    weight *
    (1 - Math.abs(pv - eyeMidV) / (headH * 2));
  pv += params.angleY * headH * 0.0018 * weight;
  let [x, y] = toHeadWorld(hf, pu, pv);
  if (isHairPart(part)) {
    const [amp, rootOffset] = hairSwayProfile(part);
    const roleParam =
      role === "hair_side_L" || role === "hair_side_R"
        ? params.hairSide
        : role === "hair_back"
          ? params.hairBack
          : 0;
    const swayParam = clamp(params.hair + roleParam, -1.5, 1.5);
    const rootY = lm.crown.y + headH * rootOffset;
    x +=
      swayParam *
      headH *
      0.04 *
      amp *
      clamp((y - rootY) / headH, 0, 1.8);
  } else if (role === "hat" || part.id.startsWith("hat")) {
    const swayParam = clamp(params.hair, -1.5, 1.5);
    const rootY = lm.crown.y + headH * 0.45;
    x +=
      swayParam *
      headH *
      0.04 *
      0.18 *
      clamp((y - rootY) / headH, 0, 1.8);
  } else if (
    part.id === "acc_hairpin" ||
    part.id === "acc_ribbon" ||
    part.id.startsWith("acc_ribbon")
  ) {
    const swayParam = clamp(params.hair, -1.5, 1.5);
    x +=
      swayParam *
      headH *
      0.04 *
      0.45 *
      clamp((y - lm.crown.y) / headH, 0, 1.8);
  }
  const rotWeight = part.id === "neck" ? weight * 0.78 : weight;
  const angle = ((params.angleZ * Math.PI) / 180) * rotWeight,
    dx = x - cx,
    dy = y - lm.chin.y;
  const headX = cx + dx * Math.cos(angle) - dy * Math.sin(angle);
  const headY = lm.chin.y + dx * Math.sin(angle) + dy * Math.cos(angle);
  const bodyFollow = part.id === "neck" ? 0.45 + 0.55 * weight : 1;
  return applyBodySway(
    headX,
    headY,
    bodyPivotX,
    bodyPivotY,
    headH,
    params,
    bodyFollow,
  );
}

/**
 * T13a: maximum relative displacement `|deform(upper)(b) − deform(lower)(b)|` of seam boundary
 * points over the shared pose envelope, using this file's `deform` only (no copied coefficients).
 * Mirrors Rust `rig::seams::max_relative_displacement`; parity is asserted against
 * `tests/fixtures/seam-envelope-parity.json`.
 */
export function maxSeamRelativeDisplacement(
  points: readonly Point[],
  upper: Pick<Part, "id" | "role">,
  lower: Pick<Part, "id" | "role">,
  lm: RigLandmarks,
  poses: readonly EnvelopePose[] = POSE_ENVELOPE,
  deformFn: typeof deform = deform,
): { maxPx: number; worstPose: string | null } {
  let maxPx = 0;
  let worstPose: string | null = null;
  for (const pose of poses) {
    for (const b of points) {
      const u = deformFn(b, upper, lm, pose.params, pose.shape);
      const l = deformFn(b, lower, lm, pose.params, pose.shape);
      const r = Math.hypot(u.x - l.x, u.y - l.y);
      if (r > maxPx + 1e-12) {
        maxPx = r;
        worstPose = pose.name;
      }
    }
  }
  return { maxPx, worstPose };
}

/** Local neighbor pixel expansion keeping `visibleMask` separated from `fillMask`.
 * Erodes 2px inward before sampling colors so outermost lineart/hair shadows do not bleed outward. */
export function expandFillSeparated(
  source: Uint8ClampedArray,
  visibleMask: Uint8Array,
  w: number,
  h: number,
  radius: number,
  partId?: string,
) {
  const n = w * h,
    out = source.slice(),
    fillMask = new Uint8Array(n),
    combinedMask = visibleMask.slice();
  let filledPixels = 0;

  // 1. Inward boundary depth (0 = outer rim touching unowned pixel)
  const depth = new Uint8Array(n);
  depth.fill(255);
  const erodeQ: number[] = [];
  for (let i = 0; i < n; i++) {
    if (visibleMask[i] > 0) {
      const x = i % w;
      if (
        (x > 0 && visibleMask[i - 1] === 0) ||
        (x + 1 < w && visibleMask[i + 1] === 0) ||
        (i >= w && visibleMask[i - w] === 0) ||
        (i < n - w && visibleMask[i + w] === 0)
      ) {
        depth[i] = 0;
        erodeQ.push(i);
      }
    }
  }
  for (let head = 0; head < erodeQ.length; head++) {
    const i = erodeQ[head];
    const nextD = depth[i] + 1;
    if (nextD > 2) continue;
    const x = i % w;
    for (const j of [
      x > 0 ? i - 1 : -1,
      x + 1 < w ? i + 1 : -1,
      i >= w ? i - w : -1,
      i + w < n ? i + w : -1,
    ]) {
      if (j >= 0 && visibleMask[j] > 0 && depth[j] === 255) {
        depth[j] = nextD;
        erodeQ.push(j);
      }
    }
  }

  // 2. Pick deepest available interior (>=2 -> >=1 -> >=0) and propagate clean RGB to visible rim
  let minSeedDepth = 0;
  for (const candidate of [2, 1, 0]) {
    let found = false;
    for (let i = 0; i < n; i++) {
      if (visibleMask[i] > 0 && depth[i] >= candidate) {
        found = true;
        break;
      }
    }
    if (found) {
      minSeedDepth = candidate;
      break;
    }
  }
  const sampleRgb = new Uint8Array(n * 3);
  const seedReady = new Uint8Array(n);
  const seedQ: number[] = [];
  for (let i = 0; i < n; i++) {
    if (visibleMask[i] > 0 && depth[i] >= minSeedDepth) {
      sampleRgb[i * 3] = source[i * 4];
      sampleRgb[i * 3 + 1] = source[i * 4 + 1];
      sampleRgb[i * 3 + 2] = source[i * 4 + 2];
      seedReady[i] = 1;
      seedQ.push(i);
    }
  }
  for (let head = 0; head < seedQ.length; head++) {
    const i = seedQ[head];
    const x = i % w;
    for (const j of [
      x > 0 ? i - 1 : -1,
      x + 1 < w ? i + 1 : -1,
      i >= w ? i - w : -1,
      i + w < n ? i + w : -1,
    ]) {
      if (j >= 0 && visibleMask[j] > 0 && !seedReady[j]) {
        sampleRgb[j * 3] = sampleRgb[i * 3];
        sampleRgb[j * 3 + 1] = sampleRgb[i * 3 + 1];
        sampleRgb[j * 3 + 2] = sampleRgb[i * 3 + 2];
        seedReady[j] = 1;
        seedQ.push(j);
      }
    }
  }

  // 3. BFS outward from visible rim into fillMask using clean interior sampleRgb
  let frontier: number[] = [];
  for (let i = 0; i < n; i++)
    if (visibleMask[i]) {
      const x = i % w;
      if (
        (x > 0 && !visibleMask[i - 1]) ||
        (x + 1 < w && !visibleMask[i + 1]) ||
        (i >= w && !visibleMask[i - w]) ||
        (i < n - w && !visibleMask[i + w])
      )
        frontier.push(i);
    }
  const maxR = Math.min(256, Math.max(0, radius));
  for (let r = 0; r < maxR; r++) {
    const next: number[] = [];
    for (const i of frontier)
      for (const j of [
        i % w > 0 ? i - 1 : -1,
        i % w < w - 1 ? i + 1 : -1,
        i - w,
        i + w,
      ]) {
        if (j < 0 || j >= n || combinedMask[j]) continue;
        combinedMask[j] = 255;
        fillMask[j] = 255;
        filledPixels++;
        let sr = 0,
          sg = 0,
          sb = 0,
          cnt = 0;
        for (const nb of [
          j % w > 0 ? j - 1 : -1,
          j % w < w - 1 ? j + 1 : -1,
          j - w,
          j + w,
        ]) {
          if (nb < 0 || nb >= n || nb === j) continue;
          if (visibleMask[nb] > 0 || (fillMask[nb] > 0 && out[nb * 4 + 3] > 0)) {
            if (seedReady[nb]) {
              sr += sampleRgb[nb * 3];
              sg += sampleRgb[nb * 3 + 1];
              sb += sampleRgb[nb * 3 + 2];
            } else {
              sr += out[nb * 4];
              sg += out[nb * 4 + 1];
              sb += out[nb * 4 + 2];
            }
            cnt++;
          }
        }
        const pr = cnt
          ? (sr / cnt) | 0
          : seedReady[i]
            ? sampleRgb[i * 3]
            : out[i * 4];
        const pg = cnt
          ? (sg / cnt) | 0
          : seedReady[i]
            ? sampleRgb[i * 3 + 1]
            : out[i * 4 + 1];
        const pb = cnt
          ? (sb / cnt) | 0
          : seedReady[i]
            ? sampleRgb[i * 3 + 2]
            : out[i * 4 + 2];
        sampleRgb[j * 3] = pr;
        sampleRgb[j * 3 + 1] = pg;
        sampleRgb[j * 3 + 2] = pb;
        seedReady[j] = 1;
        out[j * 4] = pr;
        out[j * 4 + 1] = pg;
        out[j * 4 + 2] = pb;
        out[j * 4 + 3] = 255;
        next.push(j);
      }
    if (!next.length) break;
    frontier = next;
  }
  const hiddenFeature =
    !!partId &&
    (partId.startsWith("eye") ||
      partId.startsWith("mouth") ||
      partId.startsWith("hair"));
  return {
    data: out,
    fillMask,
    combinedMask,
    filledPixels,
    fillKind: "neighbor" as const,
    // T9: browser fallback = neighbour diffusion draft; the region type is not classified here
    // (palette / local-field synthesis is Rust-only).
    fillSynth: "diffusion" as const,
    // T15: no line layer in the browser fallback (colour-only diffusion draft).
    fillLines: "none" as const,
    warning: hiddenFeature
      ? "경계 2px 침식 내삽(neighbor)으로 외곽선 번짐을 줄였으나 가려진 눈·입·머리카락 내부 디테일은 자동 복원되지 않습니다."
      : undefined,
  };
}

/** Local color diffusion only; provides small hidden-area drafts, not generative inpainting. */
export function expandFill(
  source: Uint8ClampedArray,
  mask: Uint8Array,
  w: number,
  h: number,
  radius: number,
) {
  const res = expandFillSeparated(source, mask, w, h, radius);
  return { data: res.data, mask: res.combinedMask };
}

/**
 * Cleanly subtracts `claimedMask` from a sibling part mask without leaving 1px AA halos
 * or tiny disconnected seam-ring fragments around the subtracted perimeter.
 */
export function cleanSubtractedSiblingMask(
  siblingMask: Uint8Array,
  claimedMask: Uint8Array,
  w: number,
  h: number,
): { mask: Uint8Array; changed: boolean } {
  const n = w * h;
  const out = siblingMask.slice();
  const claimed = new Uint8Array(n);
  let changed = false;

  for (let i = 0; i < n; i++) {
    if (claimedMask[i] >= 64) {
      claimed[i] = 1;
      if (out[i] > 0) {
        out[i] = 0;
        changed = true;
      }
    }
  }
  if (!changed) return { mask: siblingMask, changed: false };

  // Strip 1px soft anti-aliased halo bordering claimed pixels.
  const haloClear: number[] = [];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (out[i] === 0 || out[i] >= 220) continue;
      if (
        (x > 0 && claimed[i - 1]) ||
        (x + 1 < w && claimed[i + 1]) ||
        (y > 0 && claimed[i - w]) ||
        (y + 1 < h && claimed[i + w])
      ) {
        haloClear.push(i);
      }
    }
  }
  for (const i of haloClear) out[i] = 0;

  let remaining = 0;
  for (let i = 0; i < n; i++) if (out[i] > 8) remaining++;
  const maxSliverArea = Math.min(160, Math.max(48, Math.floor(remaining * 0.015)));

  // Drop tiny disconnected fragments: <= 8px noise anywhere, or < maxSliverArea touching claimed seam.
  const visited = new Uint8Array(n);
  const stack: number[] = [];
  for (let start = 0; start < n; start++) {
    if (visited[start] || out[start] <= 8) continue;
    visited[start] = 1;
    stack.length = 0;
    stack.push(start);
    const comp: number[] = [];
    let touchesClaimed = false;
    while (stack.length > 0) {
      const cur = stack.pop()!;
      comp.push(cur);
      const cx = cur % w;
      const cy = (cur / w) | 0;
      const nbs = [
        cx > 0 ? cur - 1 : -1,
        cx + 1 < w ? cur + 1 : -1,
        cy > 0 ? cur - w : -1,
        cy + 1 < h ? cur + w : -1,
      ];
      for (const nb of nbs) {
        if (nb < 0) continue;
        if (claimed[nb]) touchesClaimed = true;
        if (!visited[nb] && out[nb] > 8) {
          visited[nb] = 1;
          stack.push(nb);
        }
      }
    }
    if (comp.length <= 8 || (touchesClaimed && comp.length < maxSliverArea)) {
      for (const idx of comp) out[idx] = 0;
    }
  }

  return { mask: out, changed: true };
}
