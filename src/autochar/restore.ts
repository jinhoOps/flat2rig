/**
 * What the original shows stays the original's: after assembly every visible pixel of the rest
 * composite is written back from the master into the layer that shows it. Drawings only supply what
 * the master hides. Features the face would swallow (lashes, brows, mouth line) go to their own layer.
 */
import { eyeOpening, hairLike, type Layer } from "./assemble";
import type { Face } from "./face";
import {
  components,
  createRaster,
  dilate,
  drawOver,
  luminance,
  ellipseMask,
  maskFrom,
  or,
  polygonMask,
  type Mask,
  type Raster,
  type Rgb,
} from "./raster";

/** Below this a layer only tints the pixel; the layer under it is the one that shows. */
const SHOWS = 48;

export interface RestoreInput {
  figure: Raster;
  face: Face;
  /** The bald face without features: what differs from it is a feature, not skin. */
  bare: Raster;
  hair: Mask;
  /** The hair in front of the body and face. */
  front: Mask;
  colors: readonly Rgb[];
}

/** For every pixel within `radius` of a layer of the group, which of them is nearest; -1 elsewhere. */
function nearest(group: readonly Layer[], radius: number, width: number, height: number): Int8Array {
  const owner = new Int8Array(width * height).fill(-1);
  let edge: number[] = [];
  group.forEach((layer, n) => {
    for (let i = 0; i < owner.length; i++)
      if (owner[i] < 0 && layer.image.data[i * 4 + 3] >= SHOWS) {
        owner[i] = n;
        edge.push(i);
      }
  });
  for (let step = 0; step < radius && edge.length; step++) {
    const next: number[] = [];
    for (const i of edge)
      for (const j of neighbours(i, width, height))
        if (owner[j] < 0) {
          owner[j] = owner[i];
          next.push(j);
        }
    edge = next;
  }
  return owner;
}

function neighbours(i: number, width: number, height: number): number[] {
  const x = i % width,
    out: number[] = [];
  if (x > 0) out.push(i - 1);
  if (x < width - 1) out.push(i + 1);
  if (i >= width) out.push(i - width);
  if (i < width * (height - 1)) out.push(i + width);
  return out;
}

/** Nothing the layer had painted around here looks like the original's pixel. */
function foreign(figure: Raster, painted: Uint8ClampedArray, i: number, step: number): boolean {
  const { width, height, data } = figure;
  const k = i * 4,
    x = i % width,
    y = (i - x) / width;
  for (let dy = -2; dy <= 2; dy++)
    for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx * step,
        yy = y + dy * step;
      if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
      const j = (yy * width + xx) * 4;
      if (painted[j + 3] < SHOWS) continue;
      if (Math.hypot(data[k] - painted[j], data[k + 1] - painted[j + 1], data[k + 2] - painted[j + 2]) < 28) return false;
    }
  return true;
}

export function restoreVisible(layers: Layer[], input: RestoreInput): Layer[] {
  const { figure, face, bare, hair, front, colors } = input;
  const { width, height } = figure;
  const { g, mid, chin } = face;
  const out = [...layers];
  const openings = {
    L: polygonMask(width, height, eyeOpening(face, "L", 1.6)),
    R: polygonMask(width, height, eyeOpening(face, "R", 1.6)),
  };
  const brows = {
    L: polygonMask(width, height, eyeOpening(face, "L", 1.7).map((p) => ({ x: p.x, y: p.y - g * 0.34 }))),
    R: polygonMask(width, height, eyeOpening(face, "R", 1.7).map((p) => ({ x: p.x, y: p.y - g * 0.34 }))),
  };
  const mouth = ellipseMask(width, height, face.mouth, g * 0.34, g * 0.22);

  /** The layer called `id`, added where its kind belongs when the assembly had none. */
  const need = (id: string): Layer => {
    let layer = out.find((l) => l.id === id && !l.state);
    if (layer) return layer;
    layer = { id, image: createRaster(width, height) };
    const after = id === "mouth_closed" ? out.findIndex((l) => l.id === "face") : -1;
    if (after >= 0) out.splice(after + 1, 0, layer);
    else out.push(layer);
    return layer;
  };
  const rest = () => out.filter((l) => !l.state);
  let stack = rest();

  // What moves takes its soft edges and stray strands with it, so they are not left behind on the
  // layers underneath; those keep what was painted there.
  const hairs = stack.filter((l) => l.id === "hair" || l.id.startsWith("hair_side"));
  const arms = stack.filter((l) => l.id.startsWith("arm_"));
  const nearHair = nearest(hairs, Math.round(g * 0.08), width, height);
  const nearArm = nearest(arms, Math.round(g * 0.12), width, height);
  const painted = new Map(
    stack.filter((l) => ["face", "neck", "clothes"].includes(l.id)).map((l) => [l.id, l.image.data.slice()]),
  );
  const step = Math.max(1, Math.round(g * 0.02));
  const beside = dilate(front, g * 0.03);
  const nearNeck = nearest(stack.filter((l) => l.id === "neck"), Math.round(g * 0.15), width, height);

  const known: Layer[] = [];
  const owner = new Int16Array(width * height).fill(-1);
  const write = (i: number, target: Layer) => {
    let n = known.indexOf(target);
    if (n < 0) n = known.push(target) - 1;
    owner[i] = n;
    target.image.data.set(figure.data.subarray(i * 4, i * 4 + 4), i * 4);
  };
  let orphans: number[] = [];

  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        k = i * 4;
      if (figure.data[k + 3] <= 8) {
        for (const l of stack) l.image.data[k + 3] = 0;
        continue;
      }
      let top = stack.length - 1;
      while (top >= 0 && stack[top].image.data[k + 3] < SHOWS) top--;
      for (let j = top + 1; j < stack.length; j++) stack[j].image.data[k + 3] = 0;
      if (top < 0) {
        orphans.push(i);
        continue;
      }
      let target = stack[top];
      let feature: string | undefined;
      if (target.id === "face" && !hair.data[i]) {
        const b = bare.data;
        if (
          b[k + 3] > 127 &&
          Math.hypot(figure.data[k] - b[k], figure.data[k + 1] - b[k + 1], figure.data[k + 2] - b[k + 2]) > 22
        ) {
          const side = x >= mid.x ? "L" : "R";
          feature = openings[side].data[i]
            ? `eye${side}_upper`
            : brows[side].data[i]
              ? `brow${side}`
              : mouth.data[i]
                ? "mouth_closed"
                : undefined;
        }
      }
      const under = painted.get(target.id);
      if (feature) {
        target = need(feature);
        stack = rest();
      } else if (under && foreign(figure, under, i, step)) {
        // On skin whatever differs beside the hair is the hair's; on clothes only hair colour and lines.
        const strand = target.id !== "clothes" || hairLike(figure, k, colors) || luminance(figure.data, k) < 160;
        if (beside.data[i] && nearHair[i] >= 0 && strand)
          target = hairs[nearHair[i]];
        else if (target.id === "clothes" && nearArm[i] >= 0) target = arms[nearArm[i]];
      }
      // Skin that only the back hair reaches is the neck's or shoulders', just outside their drawing.
      if (target.id === "hair_back" && figure.data[k] - figure.data[k + 2] > 12 && !hairLike(figure, k, colors)) {
        const neck = stack.find((l) => l.id === "neck");
        if (neck && nearNeck[i] >= 0) target = neck;
      }
      write(i, target);
    }

  // Pixels no layer reaches (soft rims, a drawing that fell short) join what is next to them.
  const waiting = new Set(orphans);
  let edge = orphans.filter((i) => neighbours(i, width, height).some((j) => owner[j] >= 0));
  while (edge.length) {
    const taken = edge.map((i) => owner[neighbours(i, width, height).find((j) => owner[j] >= 0)!]);
    edge.forEach((i, n) => write(i, known[taken[n]]));
    edge = [...new Set(edge.flatMap((i) => neighbours(i, width, height)))].filter(
      (i) => owner[i] < 0 && figure.data[i * 4 + 3] > 8,
    );
    // Only pixels nothing showed: the others were settled above.
    edge = edge.filter((i) => waiting.has(i));
  }
  orphans = orphans.filter((i) => owner[i] < 0);
  for (const i of orphans) {
    const y = Math.floor(i / width);
    write(i, need(hair.data[i] ? "hair_back" : y > chin.y ? "clothes" : "face"));
  }
  return out;
}

export interface RestDifference {
  /** Mean colour difference (0..255) between the rest composite and the master over the figure. */
  mean: number;
  /** The largest patch that differs clearly: its size in eye distances squared and where it is. */
  worst: { area: number; x: number; y: number; place: string } | null;
}

export function restDifference(layers: readonly Layer[], figure: Raster, face: Face): RestDifference {
  const { width, height } = figure;
  const composite = createRaster(width, height);
  for (const layer of layers) if (!layer.state) drawOver(composite, layer.image);
  const grey = (r: Raster, k: number, c: number) => (r.data[k + c] * r.data[k + 3] + 128 * (255 - r.data[k + 3])) / 255;
  let sum = 0,
    n = 0;
  const far = maskFrom(width, height, (i) => {
    const k = i * 4;
    if (figure.data[k + 3] <= 8 && composite.data[k + 3] <= 8) return false;
    let worst = 0,
      total = 0;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(grey(figure, k, c) - grey(composite, k, c));
      total += d;
      worst = Math.max(worst, d);
    }
    sum += total / 3;
    n++;
    return worst > 24;
  });
  const [patch] = components(or(far, far)).list;
  const g2 = face.g * face.g;
  return {
    mean: Math.round((sum / Math.max(1, n)) * 1000) / 1000,
    worst: patch
      ? {
          area: Math.round((patch.size / g2) * 10000) / 10000,
          x: Math.round(patch.cx),
          y: Math.round(patch.cy),
          place: patch.cy > face.chin.y + face.g * 0.3 ? "몸" : Math.abs(patch.cx - face.mid.x) < face.g && patch.cy > face.eyeL.y - face.g * 0.6 ? "얼굴" : "머리",
        }
      : null,
  };
}
