/** Looks over the assembled layers before export and says what a user would see wrong, in Korean. */
import type { Layer } from "./assemble";
import type { Face } from "./face";
import { TURN } from "./pack";
import { alphaMask, and, area, colorDistance, components, createMask, createRaster, drawOver, erode, luminance, maskFrom, or, subtract, type Mask, type Raster } from "./raster";

export interface Finding {
  level: "problem" | "warning" | "ok";
  text: string;
  layer?: string;
  value?: number;
}

const NAMES: [RegExp, string][] = [
  [/^hair_back_low$/, "뒷머리 아래"],
  [/^hair_back$/, "뒷머리"],
  [/^hair_side_L$/, "옆머리(화면 오른쪽)"],
  [/^hair_side_R$/, "옆머리(화면 왼쪽)"],
  [/^hair$/, "앞머리"],
  [/^neck$/, "목"],
  [/^clothes$/, "몸통"],
  [/^arm_L$/, "팔(화면 오른쪽)"],
  [/^arm_R$/, "팔(화면 왼쪽)"],
  [/^face$/, "얼굴"],
  [/^hat$/, "머리 장식"],
  [/^acc_glasses$/, "안경"],
];
export const layerName = (id: string) => NAMES.find(([re]) => re.test(id))?.[1] ?? id;

const BIG = /^(hair|neck|clothes|arm|face|hat)/;

function translated(m: Mask, dx: number): Mask {
  const out = createMask(m.width, m.height);
  const shift = Math.round(dx);
  for (let y = 0; y < m.height; y++) {
    const row = y * m.width;
    for (let x = Math.max(0, shift); x < Math.min(m.width, m.width + shift); x++) out.data[row + x] = m.data[row + x - shift];
  }
  return out;
}

/** How far each layer travels sideways at head X = 1 (x ±20 is about two thirds), in eye distances. */
function travel(id: string): number {
  if (/^hair$|^brow|^eye|^mouth|^hat|^acc_/.test(id)) return 0.16;
  if (/^hair_side/.test(id)) return 0.13;
  if (/^face|^blush$|^nose$/.test(id)) return 0.12;
  if (/^hair_back$/.test(id)) return -0.04;
  return 0;
}

/**
 * Gap estimate for a turned head without the engine: each layer is slid by its share of the turn and
 * the holes that open inside the figure are measured, in eye distances squared.
 */
export function turnGaps(layers: readonly Layer[], face: Face, turn: number): number {
  const shown = layers.filter((l) => !l.state);
  const rest = shown.map((l) => alphaMask(l.image, 100));
  const union = (masks: Mask[]) => masks.reduce((a, b) => or(a, b));
  const before = union(rest);
  const after = union(rest.map((m, i) => (travel(shown[i].id) ? translated(m, travel(shown[i].id) * turn * face.g) : m)));
  const holes = subtract(erode(before, face.g * 0.14), after);
  // Only what is around the head and shoulders can open by turning.
  const zone = createMask(holes.width, holes.height);
  const bottom = Math.min(holes.height, Math.round(face.chin.y + face.g));
  zone.data.fill(255, 0, bottom * holes.width);
  return area(and(holes, zone)) / (face.g * face.g);
}

/** Longest straight horizontal or vertical run of a layer's edge that no other layer covers. */
export function straightCut(layers: readonly Layer[], index: number): number {
  const layer = layers[index];
  const { width, height } = layer.image;
  const own = alphaMask(layer.image, 127);
  const others = layers
    .filter((l, i) => i !== index && !l.state)
    .reduce((m, l) => or(m, alphaMask(l.image, 127)), createMask(width, height));
  // Edges inside the figure (covered by nothing above but not on the silhouette) show as cuts; so do
  // ruler-straight silhouette ends, which drawings never have.
  const d = layer.image.data;
  const bare = (i: number) => !others.data[i];
  // A drawn edge has its line: a cut through cloth or hair is light right at the boundary.
  const unlined = (i: number) => 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2] > 110;
  let longest = 0;
  const scan = (outer: number, inner: number, at: (o: number, n: number) => number, step: number) => {
    for (let o = 1; o < outer - 1; o++)
      for (const side of [-step, step]) {
        let run = 0;
        for (let n = 0; n < inner; n++) {
          const i = at(o, n);
          const edge = own.data[i] && !own.data[i + side] && bare(i + side) && unlined(i);
          run = edge ? run + 1 : 0;
          if (run > longest) longest = run;
        }
      }
  };
  // Rows: the bottom canvas edge is where a bust ends and does not count.
  scan(height - 2, width, (y, x) => y * width + x, width);
  scan(width, height, (x, y) => y * width + x, 1);
  return longest;
}

/** The head turn strength the check renders at: the pack's cap (see `pack.ts`) at X ±20. */
export const CHECK_TURN = (2 / 3) * TURN.full;

export interface TurnSigns {
  /** Background seen inside the figure, in eye distances squared. */
  holes: number;
  /** Pieces that came loose from the figure, in eye distances squared. */
  islands: number;
  /** New unlined layer edges ending in cloth, in eye distances of length. */
  seams: number;
}

export const TEARS: TurnSigns = { holes: 0.02, islands: 0.02, seams: 1 };

/** The visible layer of every pixel and the composite's colours, with each layer slid by the turn. */
function slid(layers: readonly Layer[], face: Face, turn: number) {
  const shown = layers.filter((l) => !l.state);
  const { width, height } = shown[0].image;
  const top = new Int16Array(width * height).fill(-1);
  const colour = createRaster(width, height);
  shown.forEach((layer, n) => {
    const shift = Math.round(travel(layer.id) * turn * face.g);
    const d = layer.image.data;
    for (let y = 0; y < height; y++)
      for (let x = Math.max(0, shift); x < Math.min(width, width + shift); x++) {
        const from = (y * width + x - shift) * 4;
        const a = d[from + 3] / 255;
        if (!a) continue;
        const i = y * width + x,
          k = i * 4,
          under = colour.data[k + 3] / 255,
          alpha = a + under * (1 - a);
        for (let c = 0; c < 3; c++) colour.data[k + c] = (d[from + c] * a + colour.data[k + c] * under * (1 - a)) / alpha;
        colour.data[k + 3] = alpha * 255;
        if (a > 0.4) top[i] = n;
      }
  });
  return { top, colour, ids: shown.map((l) => l.id), width, height };
}

/** Where one layer stops on top of cloth with a colour step and no drawn line. */
function seamPixels({ top, colour, ids, width, height }: ReturnType<typeof slid>): number {
  const cloth = ids.map((id) => /^(clothes|neck|arm)/.test(id));
  let count = 0;
  for (let y = 0; y < height - 1; y++)
    for (let x = 0; x < width - 1; x++) {
      const i = y * width + x;
      for (const j of [i + 1, i + width]) {
        const a = top[i],
          b = top[j];
        if (a < 0 || b < 0 || a === b || !(cloth[a] || cloth[b])) continue;
        if (luminance(colour.data, i * 4) < 110 || luminance(colour.data, j * 4) < 110) continue;
        const step = colorDistance(colour.data, i * 4, [colour.data[j * 4], colour.data[j * 4 + 1], colour.data[j * 4 + 2]]);
        if (step > 14) count++;
      }
    }
  return count;
}

/** What a head turn of this size would show, measured on a flat parallax of the layers. */
export function turnSigns(layers: readonly Layer[], face: Face, turn: number): TurnSigns {
  const g = face.g;
  const rest = slid(layers, face, 0),
    turned = slid(layers, face, turn);
  const solid = (v: ReturnType<typeof slid>) => maskFrom(v.width, v.height, (i) => v.top[i] >= 0);
  const loose = (m: Mask) => components(m).list.slice(1).reduce((n, c) => n + c.size, 0);
  const after = solid(turned);
  return {
    holes: turnGaps(layers, face, turn),
    islands: Math.max(0, loose(after) - loose(solid(rest))) / (g * g),
    seams: Math.max(0, seamPixels(turned) - seamPixels(rest)) / g,
  };
}

export const tears = (s: TurnSigns) => s.holes > TEARS.holes || s.islands > TEARS.islands || s.seams > TEARS.seams;

export function selfCheck(layers: readonly Layer[], face: Face, notes: readonly string[]): Finding[] {
  const out: Finding[] = [];
  const g = face.g;
  const has = (id: string) => layers.some((l) => l.id === id);
  for (const note of notes) out.push({ level: "warning", text: note });
  if (has("eyeL_closed") && has("eyeR_closed")) out.push({ level: "ok", text: "감은 눈 그림이 있습니다." });
  else out.push({ level: "problem", text: "감은 눈 그림이 없어 눈을 감으면 어색합니다." });
  if (has("mouth_inner") || has("mouth_lip_open")) out.push({ level: "ok", text: "벌린 입 그림이 있습니다." });
  else out.push({ level: "problem", text: "벌린 입 그림이 없어 입이 벌어지지 않습니다." });
  for (const id of ["face", "hair", "hair_back", "clothes"])
    if (!has(id)) out.push({ level: "problem", text: `${layerName(id)} 레이어가 없습니다.`, layer: id });

  layers.forEach((layer, index) => {
    if (!BIG.test(layer.id) || layer.state) return;
    const pieces = components(alphaMask(layer.image, 40)).list.filter((c) => c.size > g * g * 0.012);
    const expected = /^(hair_back|hat|hair_side)/.test(layer.id) ? 3 : 2;
    if (pieces.length > expected)
      out.push({ level: "warning", text: `${layerName(layer.id)}가 ${pieces.length}조각으로 떨어져 있습니다.`, layer: layer.id, value: pieces.length });
    const cutRun = straightCut(layers, index) / g;
    if (cutRun > 0.3)
      out.push({ level: "warning", text: `${layerName(layer.id)} 끝에 곧게 잘린 선이 있습니다.`, layer: layer.id, value: Math.round(cutRun * 100) / 100 });
  });

  for (const [turn, side] of [
    [CHECK_TURN, "오른쪽"],
    [-CHECK_TURN, "왼쪽"],
  ] as const) {
    const signs = turnSigns(layers, face, turn);
    if (tears(signs)) {
      const value = `틈 ${signs.holes.toFixed(3)}, 떨어진 조각 ${signs.islands.toFixed(3)}, 이음새 ${signs.seams.toFixed(2)}`;
      out.push({ level: "warning", text: `고개를 화면 ${side}으로 돌리면 틈이 보일 수 있습니다 (${value}).`, value: Math.round(Math.max(signs.holes, signs.islands) * 1000) / 1000 });
    }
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
