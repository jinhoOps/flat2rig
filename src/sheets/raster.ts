/** Small image operations for the automatic character steps. Rasters are straight RGBA; masks are 0..255. */
import type { Raster } from "../engine-pack/textures";

export type { Raster } from "../engine-pack/textures";

export interface Mask {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Rgb = [number, number, number];

export const createRaster = (width: number, height: number): Raster => ({
  data: new Uint8ClampedArray(width * height * 4),
  width,
  height,
});

export const createMask = (width: number, height: number): Mask => ({
  data: new Uint8Array(width * height),
  width,
  height,
});

export function maskFrom(width: number, height: number, test: (i: number, x: number, y: number) => boolean): Mask {
  const out = createMask(width, height);
  let i = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++, i++) if (test(i, x, y)) out.data[i] = 255;
  return out;
}

/** Pixels whose alpha is above `min`. */
export function alphaMask(r: Raster, min = 127): Mask {
  const out = createMask(r.width, r.height);
  for (let i = 0; i < out.data.length; i++) if (r.data[i * 4 + 3] > min) out.data[i] = 255;
  return out;
}

export function area(m: Mask): number {
  let n = 0;
  for (let i = 0; i < m.data.length; i++) if (m.data[i] > 127) n++;
  return n;
}

export function maskBounds(m: Mask): Rect | undefined {
  let x0 = m.width,
    y0 = m.height,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < m.height; y++)
    for (let x = 0; x < m.width; x++) {
      if (m.data[y * m.width + x] <= 127) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  return x1 < 0 ? undefined : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

const combine = (a: Mask, b: Mask, f: (x: number, y: number) => number): Mask => {
  const out = createMask(a.width, a.height);
  for (let i = 0; i < out.data.length; i++) out.data[i] = f(a.data[i], b.data[i]);
  return out;
};
export const and = (a: Mask, b: Mask) => combine(a, b, (x, y) => Math.min(x, y));
export const or = (a: Mask, b: Mask) => combine(a, b, (x, y) => Math.max(x, y));
export const subtract = (a: Mask, b: Mask) => combine(a, b, (x, y) => Math.min(x, 255 - y));
export const invert = (a: Mask): Mask => ({ ...a, data: a.data.map((v) => 255 - v) });

// --- distance and morphology --------------------------------------------------------------------

/** One-dimensional squared distance transform (Felzenszwalb and Huttenlocher). */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

const FAR = 1e12;

/** Euclidean distance from every pixel to the nearest pixel of `m`. */
export function distanceTo(m: Mask): Float32Array {
  const { width: w, height: h } = m;
  const n = Math.max(w, h);
  const f = new Float64Array(n),
    d = new Float64Array(n),
    z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  const grid = new Float64Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = m.data[y * w + x] > 127 ? 0 : FAR;
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]);
  }
  return out;
}

export function dilate(m: Mask, radius: number): Mask {
  if (radius <= 0) return m;
  const d = distanceTo(m);
  return { ...m, data: Uint8Array.from(d, (v) => (v <= radius ? 255 : 0)) };
}

export function erode(m: Mask, radius: number): Mask {
  if (radius <= 0) return m;
  return invert(dilate(invert(m), radius));
}

export const close = (m: Mask, radius: number) => erode(dilate(m, radius), radius);
export const open = (m: Mask, radius: number) => dilate(erode(m, radius), radius);

// --- connected components -----------------------------------------------------------------------

export interface Component {
  label: number;
  size: number;
  bounds: Rect;
  cx: number;
  cy: number;
}

/** 4-connected components of `m`; `labels` is 0 outside the mask. Largest first. */
export function components(m: Mask): { labels: Int32Array; list: Component[] } {
  const { width: w, height: h } = m;
  const labels = new Int32Array(w * h);
  const list: Component[] = [];
  const stack = new Int32Array(w * h);
  for (let start = 0; start < labels.length; start++) {
    if (labels[start] || m.data[start] <= 127) continue;
    const label = list.length + 1;
    let top = 0,
      size = 0,
      sx = 0,
      sy = 0,
      x0 = w,
      y0 = h,
      x1 = 0,
      y1 = 0;
    stack[top++] = start;
    labels[start] = label;
    while (top) {
      const i = stack[--top];
      const x = i % w,
        y = (i - x) / w;
      size++;
      sx += x;
      sy += y;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const push = (j: number) => {
        if (!labels[j] && m.data[j] > 127) {
          labels[j] = label;
          stack[top++] = j;
        }
      };
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (y > 0) push(i - w);
      if (y < h - 1) push(i + w);
    }
    list.push({ label, size, bounds: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, cx: sx / size, cy: sy / size });
  }
  list.sort((a, b) => b.size - a.size);
  return { labels, list };
}

export function keepComponents(m: Mask, keep: (c: Component, index: number) => boolean): Mask {
  const { labels, list } = components(m);
  const ok = new Uint8Array(list.length + 1);
  list.forEach((c, i) => (ok[c.label] = keep(c, i) ? 1 : 0));
  return { ...m, data: Uint8Array.from(labels, (l) => (ok[l] ? 255 : 0)) };
}

/** Fills enclosed holes (up to `maxArea` pixels each, all of them by default). */
export function fillHoles(m: Mask, maxArea = Infinity): Mask {
  const { labels, list } = components(invert(m));
  const hole = new Uint8Array(list.length + 1);
  for (const c of list) {
    const b = c.bounds;
    const outside = b.x === 0 || b.y === 0 || b.x + b.w === m.width || b.y + b.h === m.height;
    hole[c.label] = !outside && c.size <= maxArea ? 1 : 0;
  }
  return { ...m, data: Uint8Array.from(m.data, (v, i) => (hole[labels[i]] ? 255 : v)) };
}

// --- shapes -------------------------------------------------------------------------------------

export interface Pt {
  x: number;
  y: number;
}

/** Even-odd polygon fill (pixel centres). */
export function polygonMask(width: number, height: number, points: readonly Pt[]): Mask {
  const out = createMask(width, height);
  const xs: number[] = [];
  for (let y = 0; y < height; y++) {
    const cy = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i],
        b = points[(i + 1) % points.length];
      if (a.y <= cy !== b.y <= cy) xs.push(a.x + ((cy - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil(xs[k] - 0.5)),
        to = Math.min(width - 1, Math.floor(xs[k + 1] - 0.5));
      if (to >= from) out.data.fill(255, y * width + from, y * width + to + 1);
    }
  }
  return out;
}

export function ellipseMask(width: number, height: number, c: Pt, rx: number, ry: number): Mask {
  const out = createMask(width, height);
  for (let y = Math.max(0, Math.floor(c.y - ry)); y <= Math.min(height - 1, Math.ceil(c.y + ry)); y++)
    for (let x = Math.max(0, Math.floor(c.x - rx)); x <= Math.min(width - 1, Math.ceil(c.x + rx)); x++) {
      const dx = (x + 0.5 - c.x) / rx,
        dy = (y + 0.5 - c.y) / ry;
      if (dx * dx + dy * dy <= 1) out.data[y * width + x] = 255;
    }
  return out;
}

export const rectMask = (width: number, height: number, r: Rect) =>
  maskFrom(width, height, (_, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);

// --- colour -------------------------------------------------------------------------------------

export const luminance = (d: Uint8ClampedArray, i: number) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

export const colorDistance = (d: Uint8ClampedArray, i: number, c: Rgb) =>
  Math.hypot(d[i] - c[0], d[i + 1] - c[1], d[i + 2] - c[2]);

/** Per-channel median of the pixels in `m` (alpha above 200), or undefined when there are none. */
export function medianColor(r: Raster, m?: Mask): Rgb | undefined {
  const hist = [new Int32Array(256), new Int32Array(256), new Int32Array(256)];
  let n = 0;
  for (let i = 0; i < r.width * r.height; i++) {
    if ((m && m.data[i] <= 127) || r.data[i * 4 + 3] <= 200) continue;
    for (let c = 0; c < 3; c++) hist[c][r.data[i * 4 + c]]++;
    n++;
  }
  if (!n) return undefined;
  return hist.map((h) => {
    let sum = 0;
    for (let v = 0; v < 256; v++) if ((sum += h[v]) * 2 >= n) return v;
    return 255;
  }) as Rgb;
}

// --- compositing and resampling -----------------------------------------------------------------

/** Straight-alpha `top` over `bottom`, written into `bottom`. */
export function drawOver(bottom: Raster, top: Raster): Raster {
  const b = bottom.data,
    t = top.data;
  for (let i = 0; i < t.length; i += 4) {
    const ta = t[i + 3] / 255;
    if (!ta) continue;
    const ba = b[i + 3] / 255;
    const a = ta + ba * (1 - ta);
    for (let c = 0; c < 3; c++) b[i + c] = (t[i + c] * ta + b[i + c] * ba * (1 - ta)) / a;
    b[i + 3] = a * 255;
  }
  return bottom;
}

export function onColor(r: Raster, color: Rgb): Raster {
  const out = createRaster(r.width, r.height);
  for (let i = 0; i < out.data.length; i += 4) {
    const a = r.data[i + 3] / 255;
    for (let c = 0; c < 3; c++) out.data[i + c] = r.data[i + c] * a + color[c] * (1 - a);
    out.data[i + 3] = 255;
  }
  return out;
}

/** A copy of `r` with its alpha limited by `m` (and softened by `feather` pixels when given). */
export function cut(r: Raster, m: Mask, feather = 0): Raster {
  const out = createRaster(r.width, r.height);
  const d = feather > 0 ? distanceTo(invert(m)) : undefined;
  for (let i = 0; i < m.data.length; i++) {
    const limit = d ? Math.min(255, (d[i] / feather) * 255) : m.data[i];
    const a = Math.min(r.data[i * 4 + 3], limit);
    if (!a) continue;
    out.data.set(r.data.subarray(i * 4, i * 4 + 3), i * 4);
    out.data[i * 4 + 3] = a;
  }
  return out;
}

/** Output pixel = source pixel * `scale` + (`dx`, `dy`). Bilinear in premultiplied alpha. */
export interface Placement {
  scale: number;
  dx: number;
  dy: number;
}

export function place(src: Raster, p: Placement, width: number, height: number, clip?: Rect): Raster {
  const out = createRaster(width, height);
  const { data, width: sw, height: sh } = src;
  const r = clip ?? { x: 0, y: 0, w: width, h: height };
  const inv = 1 / p.scale;
  for (let y = Math.max(0, r.y); y < Math.min(height, r.y + r.h); y++) {
    const v = (y + 0.5 - p.dy) * inv - 0.5;
    if (v <= -1 || v >= sh) continue;
    const v0 = Math.floor(v),
      fv = v - v0;
    for (let x = Math.max(0, r.x); x < Math.min(width, r.x + r.w); x++) {
      const u = (x + 0.5 - p.dx) * inv - 0.5;
      if (u <= -1 || u >= sw) continue;
      const u0 = Math.floor(u),
        fu = u - u0;
      let red = 0,
        green = 0,
        blue = 0,
        alpha = 0;
      for (let k = 0; k < 4; k++) {
        const sx = u0 + (k & 1),
          sy = v0 + (k >> 1);
        if (sx < 0 || sy < 0 || sx >= sw || sy >= sh) continue;
        const i = (sy * sw + sx) * 4;
        const w = (k & 1 ? fu : 1 - fu) * (k >> 1 ? fv : 1 - fv) * data[i + 3];
        red += data[i] * w;
        green += data[i + 1] * w;
        blue += data[i + 2] * w;
        alpha += w;
      }
      if (!alpha) continue;
      const o = (y * width + x) * 4;
      out.data[o] = red / alpha;
      out.data[o + 1] = green / alpha;
      out.data[o + 2] = blue / alpha;
      out.data[o + 3] = alpha;
    }
  }
  return out;
}

/** Box of `r` (may reach outside: those pixels are transparent). */
export function crop(r: Raster, box: Rect): Raster {
  return place(r, { scale: 1, dx: -box.x, dy: -box.y }, box.w, box.h);
}

/** Separable Lanczos-3 resize in premultiplied alpha; for enlarging (`resizeRaster` is for reducing). */
export function enlarge(src: Raster, width: number, height: number): Raster {
  const kernel = (x: number) => {
    if (!x) return 1;
    if (x <= -3 || x >= 3) return 0;
    const p = Math.PI * x;
    return (3 * Math.sin(p) * Math.sin(p / 3)) / (p * p);
  };
  const taps = (from: number, to: number) => {
    const out: { start: number; weights: number[] }[] = [];
    for (let i = 0; i < to; i++) {
      const centre = ((i + 0.5) * from) / to - 0.5;
      const start = Math.floor(centre) - 2;
      const weights = Array.from({ length: 6 }, (_, k) => kernel(centre - (start + k)));
      const sum = weights.reduce((a, b) => a + b, 0);
      out.push({ start, weights: weights.map((w) => w / sum) });
    }
    return out;
  };
  const tx = taps(src.width, width),
    ty = taps(src.height, height);
  const rows = new Float32Array(width * src.height * 4);
  for (let y = 0; y < src.height; y++)
    for (let x = 0; x < width; x++) {
      const { start, weights } = tx[x];
      const o = (y * width + x) * 4;
      for (let k = 0; k < 6; k++) {
        const sx = Math.min(src.width - 1, Math.max(0, start + k));
        const i = (y * src.width + sx) * 4;
        const wa = weights[k] * src.data[i + 3];
        rows[o] += src.data[i] * wa;
        rows[o + 1] += src.data[i + 1] * wa;
        rows[o + 2] += src.data[i + 2] * wa;
        rows[o + 3] += wa;
      }
    }
  const out = createRaster(width, height);
  for (let y = 0; y < height; y++) {
    const { start, weights } = ty[y];
    for (let x = 0; x < width; x++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      for (let k = 0; k < 6; k++) {
        const sy = Math.min(src.height - 1, Math.max(0, start + k));
        const i = (sy * width + x) * 4;
        r += rows[i] * weights[k];
        g += rows[i + 1] * weights[k];
        b += rows[i + 2] * weights[k];
        a += rows[i + 3] * weights[k];
      }
      if (a <= 1) continue;
      const o = (y * width + x) * 4;
      out.data[o] = r / a;
      out.data[o + 1] = g / a;
      out.data[o + 2] = b / a;
      out.data[o + 3] = a;
    }
  }
  return out;
}
