/**
 * Full-canvas straight-RGBA textures: the part textures flat2rig renders (`mask` + `fillMask`),
 * shape-asset drawings, downscaling, cropping and the avatar. No DOM: PNG is decoded and encoded
 * directly so the same code runs in the webview and in tests.
 */
import { compositePartTexture } from "../engine";
import { compositeStraight } from "../layerParts";
import { decodePngRgba } from "../projectReimport";
import type { Part, Project, ShapeSubstituteAsset, ShapeSubstituteLayer } from "../types";

export interface Raster {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function decodeDataUrlPng(url: string): Raster {
  const comma = url.indexOf(",");
  if (!url.startsWith("data:image/png") || comma < 0) throw new Error("PNG data URL이 아닙니다.");
  const text = atob(url.slice(comma + 1));
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return decodePngRgba(bytes);
}

export function decodeFullCanvas(url: string, project: Project, what: string): Uint8ClampedArray {
  const png = decodeDataUrlPng(url);
  if (png.width !== project.width || png.height !== project.height)
    throw new Error(`${what} 크기가 캔버스(${project.width}x${project.height})와 다릅니다.`);
  return png.data;
}

/** The texture the app renders for `part`; `source` is read only for parts that need it. */
export function partTexture(project: Project, part: Part, source: () => Uint8ClampedArray): Uint8ClampedArray {
  const texture = part.texture ? decodeFullCanvas(part.texture, project, `파츠 ${part.id} 텍스처`) : undefined;
  const needsSource = !texture || part.fillKind !== "external";
  // `compositePartTexture` never reads the source on the external path.
  return compositePartTexture(part, needsSource ? source() : texture, texture);
}

export function sourcePixelsLoader(project: Project): () => Uint8ClampedArray {
  let cached: Uint8ClampedArray | undefined;
  return () => (cached ??= decodeFullCanvas(project.source, project, "원화"));
}

/** Straight-alpha composite, bottom → top. */
export function compositeRasters(layers: readonly Uint8ClampedArray[], width: number, height: number): Uint8ClampedArray {
  if (layers.length === 1) return layers[0];
  return compositeStraight(layers, width * height);
}

function layerRaster(layer: ShapeSubstituteLayer): Uint8ClampedArray | undefined {
  const { width, height } = layer.bounds;
  if (!layer.pngBytes) return undefined;
  const png = decodePngRgba(layer.pngBytes);
  if (png.width !== width || png.height !== height) return undefined;
  if (layer.mask && layer.mask.length === width * height) {
    for (let i = 0; i < layer.mask.length; i++) {
      const covered = Math.max(layer.mask[i], layer.fillMask?.[i] ?? 0);
      png.data[i * 4 + 3] = Math.min(png.data[i * 4 + 3], covered);
    }
  }
  return png.data;
}

/** The chosen layers of a shape asset placed on the canvas, or undefined when none has pixels. */
export function assetRaster(
  asset: ShapeSubstituteAsset,
  pick: (layer: ShapeSubstituteLayer) => boolean,
  width: number,
  height: number,
): Uint8ClampedArray | undefined {
  const layers: Uint8ClampedArray[] = [];
  for (const layer of asset.layers) {
    if (!pick(layer)) continue;
    const pixels = layerRaster(layer);
    if (!pixels) continue;
    const { left, top, width: w, height: h } = layer.bounds;
    const full = new Uint8ClampedArray(width * height * 4);
    for (let y = Math.max(0, -top); y < h && y + top < height; y++) {
      for (let x = Math.max(0, -left); x < w && x + left < width; x++) {
        const from = (y * w + x) * 4;
        full.set(pixels.subarray(from, from + 4), ((y + top) * width + x + left) * 4);
      }
    }
    layers.push(full);
  }
  return layers.length ? compositeRasters(layers, width, height) : undefined;
}

/** Area-averaged resize in premultiplied alpha (no dark or light fringes). */
export function resizeRaster(src: Raster, width: number, height: number): Raster {
  if (width === src.width && height === src.height) return src;
  const out = new Uint8ClampedArray(width * height * 4);
  const fx = src.width / width,
    fy = src.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = y * fy,
      y1 = y0 + fy;
    for (let x = 0; x < width; x++) {
      const x0 = x * fx,
        x1 = x0 + fx;
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        area = 0;
      for (let sy = Math.floor(y0); sy < Math.min(src.height, Math.ceil(y1)); sy++) {
        const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
        for (let sx = Math.floor(x0); sx < Math.min(src.width, Math.ceil(x1)); sx++) {
          const weight = wy * (Math.min(x1, sx + 1) - Math.max(x0, sx));
          const i = (sy * src.width + sx) * 4;
          const alpha = src.data[i + 3] * weight;
          r += src.data[i] * alpha;
          g += src.data[i + 1] * alpha;
          b += src.data[i + 2] * alpha;
          a += alpha;
          area += weight;
        }
      }
      if (!a) continue;
      const o = (y * width + x) * 4;
      out[o] = r / a;
      out[o + 1] = g / a;
      out[o + 2] = b / a;
      out[o + 3] = a / area;
    }
  }
  return { data: out, width, height };
}

/** Alpha this low cannot be seen. Cut-out tools leave such specks far from the part, even in the corners. */
const FAINT_ALPHA = 8;

/**
 * Tight box of the visible pixels, or undefined when there are none. The engine shapes its motion
 * from these bounds, so a speck in a corner would distort the whole part when the head turns.
 */
export function alphaBounds({ data, width, height }: Raster): Bounds | undefined {
  let x0 = width,
    y0 = height,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= FAINT_ALPHA) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return x1 < 0 ? undefined : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Crops to `box`; areas outside the raster stay transparent. */
export function cropRaster(src: Raster, box: Bounds): Raster {
  const data = new Uint8ClampedArray(box.w * box.h * 4);
  const x0 = Math.max(0, box.x),
    x1 = Math.min(src.width, box.x + box.w);
  for (let y = Math.max(0, box.y); y < Math.min(src.height, box.y + box.h); y++) {
    if (x1 <= x0) break;
    data.set(src.data.subarray((y * src.width + x0) * 4, (y * src.width + x1) * 4), ((y - box.y) * box.w + x0 - box.x) * 4);
  }
  return { data, width: box.w, height: box.h };
}

/** Alpha-weighted mean colour as `#RRGGBB`. */
export function meanColor({ data }: Raster): string | undefined {
  let r = 0,
    g = 0,
    b = 0,
    a = 0;
  for (let i = 0; i < data.length; i += 4) {
    r += data[i] * data[i + 3];
    g += data[i + 1] * data[i + 3];
    b += data[i + 2] * data[i + 3];
    a += data[i + 3];
  }
  if (!a) return undefined;
  const hex = (v: number) => Math.round(v / a).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`.toUpperCase();
}

/** Square head crop from the chin and crown, resized to `size`. */
export function avatarRaster(
  composite: Raster,
  chin: { x: number; y: number },
  crown: { x: number; y: number },
  size = 256,
): Raster {
  const head = Math.max(16, Math.hypot(chin.x - crown.x, chin.y - crown.y));
  const side = Math.round(head * 1.3);
  const box = {
    x: Math.round((chin.x + crown.x) / 2 - side / 2),
    y: Math.round((chin.y + crown.y) / 2 - side / 2),
    w: side,
    h: side,
  };
  return resizeRaster(cropRaster(composite, box), size, size);
}
