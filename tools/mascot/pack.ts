/**
 * The logo character (Chloe) as an engine pack. Every shape comes from `characterRig.ts`; nothing new
 * is drawn. Coordinates below are the logo's own units.
 */
import { createCanvas, Path2D, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";
import {
  ART,
  BANG,
  BANG_SPOT,
  BODY,
  brush,
  EYES,
  INK,
  LASH_OPEN,
  LASH_SHUT,
  LINE,
  mouthShape,
  PAPER,
  PARTING,
  smooth,
  VIEW,
} from "../../src/brand/characterRig";
import { buildPackJson, buildRig, chinHeight, derivePivots, rigScale, type RigPartSpec } from "../../src/engine-pack/rig";
import type { EngineGroup } from "../../src/engine-pack/ids";

export const PACK_ID = "f2r-chloe";
/** Raise whenever the pack changes: the app replaces an installed copy with a lower one. */
export const PACK_VERSION = 1;

/** Texture pixels per logo unit: the longer side of the visible area is 2048 px. */
const SCALE = 2048 / VIEW.h;
const WIDTH = Math.round(VIEW.w * SCALE);
const HEIGHT = 2048;

type Pt = [number, number];
type Poly = Float32Array;

/** Points read off a 2x render of the logo (x from VIEW.x). */
const read = (...points: Pt[]): Pt[] => points.map(([x, y]) => [x / 2 + VIEW.x, y / 2]);

const LEGS = read([606, 1584], [896, 1570], [946, 1540], [1146, 1510], [1146, 1960], [546, 1960], [546, 1584]);
const SKIRT = read([522, 1364], [946, 1364], [1036, 1480], [986, 1570], [896, 1584], [606, 1584], [456, 1510]);
const TORSO = read(
  [410, 960], [520, 930], [640, 990], [900, 990], [960, 940], [1080, 960], [1084, 1060], [1060, 1140],
  [1000, 1250], [900, 1320], [944, 1376], [750, 1424], [540, 1376], [560, 1270], [470, 1226], [426, 1130],
);
/** The chin and jaw line, which belongs to the face; the hair crosses the rest of it. */
const CHIN = read([462, 862], [472, 912], [512, 956], [600, 990], [700, 1002], [800, 990], [900, 954], [960, 914], [984, 862]);
const FACE = read(
  [440, 620], [560, 500], [720, 470], [900, 500], [1000, 640], [990, 860], [960, 926], [860, 982], [700, 1004],
  [560, 984], [474, 924], [446, 860],
);
const BROW_R = read([416, 530], [564, 528], [566, 548], [440, 580], [416, 574]);
const BROW_L = read([784, 516], [850, 510], [904, 536], [900, 552], [784, 548]);

const trace = (path: InstanceType<typeof Path2D>, poly: ArrayLike<number>, closed = true) => {
  for (let i = 0; i < poly.length; i += 2) i ? path.lineTo(poly[i], poly[i + 1]) : path.moveTo(poly[i], poly[i + 1]);
  if (closed) path.closePath();
};
const pathOf = (polys: ArrayLike<number>[], closed = true) => {
  const path = new Path2D();
  for (const poly of polys) trace(path, poly, closed);
  return path;
};
const region = (points: Pt[]) => pathOf([points.flat()]);

function layer(draw: (c: SKRSContext2D) => void): Canvas {
  const canvas = createCanvas(WIDTH, HEIGHT);
  const c = canvas.getContext("2d");
  c.setTransform(SCALE, 0, 0, SCALE, -VIEW.x * SCALE, 0);
  c.lineJoin = "round";
  c.lineCap = "round";
  draw(c);
  return canvas;
}

/** Keeps (or removes) what lies inside `path`, grown by `grow` units. */
function cut(c: SKRSContext2D, mode: "keep" | "remove", paths: InstanceType<typeof Path2D>[], grow = 0) {
  const mask = layer((m) => {
    m.fillStyle = "#000";
    m.strokeStyle = "#000";
    for (const path of paths) {
      m.fill(path);
      if (grow) {
        m.lineWidth = grow * 2;
        m.stroke(path);
      }
    }
  });
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalCompositeOperation = mode === "keep" ? "destination-in" : "destination-out";
  c.drawImage(mask, 0, 0);
  c.restore();
}

const body = pathOf(BODY);
/** White silhouette with the sticker edge, as the browser draws it. */
const sticker = (c: SKRSContext2D) => {
  c.strokeStyle = PAPER;
  c.fillStyle = PAPER;
  c.lineWidth = 26;
  c.stroke(body);
  c.fill(body);
};
const halfPlane = (y0: number, y1: number) => pathOf([[0, y0, 1024, y0, 1024, y1, 0, y1]]);

/** The static line art, without what the eyes' white patches cover. */
function lineArt(c: SKRSContext2D) {
  c.fillStyle = INK;
  c.fill(pathOf(ART), "evenodd");
  c.fillStyle = PAPER;
  c.fill(pathOf([BANG_SPOT]));
  c.strokeStyle = INK;
  c.lineWidth = LINE;
  c.stroke(pathOf([PARTING, BANG], false));
  cut(c, "remove", [pathOf(EYES.map((e) => e.patch))]);
}

interface Spec {
  id: string;
  name: string;
  group: EngineGroup;
  draw: (c: SKRSContext2D) => void;
}

/** How far two neighbouring pieces overlap, so that moving apart shows no seam. */
const OVERLAP = 4;
const REGIONS = [LEGS, SKIRT, TORSO].map(region);
const chin = () => smooth(CHIN);
const chinBand = (width: number) => (m: SKRSContext2D) => {
  m.strokeStyle = "#000";
  m.lineWidth = width;
  m.stroke(pathOf([chin()], false));
};

/** Lines of one region. */
const linesIn = (points: Pt[]) => (c: SKRSContext2D) => {
  lineArt(c);
  cut(c, "keep", [region(points)], OVERLAP);
};

/** Everything that is neither body, chin nor brow: the hair, and the outline around it. */
function hairLines(c: SKRSContext2D) {
  lineArt(c);
  cut(c, "remove", [...REGIONS, region(UNDER_HAIR), region(BROW_L), region(BROW_R)]);
  c.save();
  c.globalCompositeOperation = "destination-out";
  chinBand(12)(c);
  c.restore();
}
/**
 * All of the hair is one piece for the engine: a split anywhere would break the logo's long strokes,
 * since its front and back hair move differently.
 */
const HAIR_END = 712;
/** Below the skirt's waist the silhouette is the skirt's and legs', not the hair's. */
const UNDER_HAIR: Pt[] = [
  [406, 668],
  [628, 668],
  [676, 722],
  [712, 1000],
  [344, 1000],
  [384, 718],
];
/** Draws a finished layer at its place (the context is in logo units). */
const paste = (c: SKRSContext2D, canvas: Canvas) =>
  c.drawImage(canvas, 0, 0, WIDTH, HEIGHT, VIEW.x, 0, WIDTH / SCALE, HEIGHT / SCALE);

/** Keeps only what `draw` covers. */
function inside(c: SKRSContext2D, draw: (m: SKRSContext2D) => void) {
  const mask = layer(draw);
  c.save();
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalCompositeOperation = "destination-in";
  c.drawImage(mask, 0, 0);
  c.restore();
}

/* ---------- eyes ---------- */

/** Character's left is the viewer's right. */
const SIDES = [
  ["L", 1],
  ["R", 0],
] as const;

/** y of a polyline at x, held at its ends. */
function yAt(line: Poly, x: number): number {
  const points: Pt[] = [];
  for (let i = 0; i < line.length; i += 2) points.push([line[i], line[i + 1]]);
  points.sort((a, b) => a[0] - b[0]);
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i];
    if (x <= x1) {
      const [x0, y0] = points[i - 1];
      return x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return points[points.length - 1][1];
}

const LID_GAP = 8;
/** How far the lid guide rises above the lash in its middle: what bends the shut eye into a curve. */
const LID_RISE = 35;
const EYE_BOTTOM = 440;

/**
 * The engine shuts an eye by lowering the upper lash along the top edge of `eye_*_sclera`, keeping
 * 0.38 of the lash's distance below that edge. An edge raised in the middle therefore leaves the shut
 * lash curved like the logo's. The guide is white on the white face, so it is never seen.
 */
function lidGuide(index: number): number[] {
  const open = smooth(EYES[index].open);
  const xs = [...EYES[index].open, ...EYES[index].flick].map((p) => p[0]);
  const x0 = Math.min(...xs) - 3,
    x1 = Math.max(...xs) + 2;
  const top: number[] = [];
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    top.push(x, yAt(open, x) - LID_GAP - LID_RISE * Math.sin(Math.PI * t) ** 0.8);
  }
  return [...top, x1, EYE_BOTTOM, x0, EYE_BOTTOM];
}

/** What clips the iris: its own top edge at rest, so a half shut lid hides it from above. */
function irisOpening(index: number): number[] {
  const { center, radius } = EYES[index];
  return Array.from({ length: 48 }, (_, i) => {
    const a = (i / 48) * Math.PI * 2;
    return [center[0] + Math.cos(a) * (radius[0] + 4), center[1] + Math.sin(a) * (radius[1] + 3)];
  }).flat();
}

const solid = (c: SKRSContext2D, polys: Poly[]) => {
  c.fillStyle = INK;
  for (const poly of polys) c.fill(pathOf([poly]));
};

function eyeSpecs(): Spec[] {
  return SIDES.flatMap(([side, index]): Spec[] => {
    const eye = EYES[index];
    const white = (poly: ArrayLike<number>) => (c: SKRSContext2D) => {
      c.fillStyle = PAPER;
      c.fill(pathOf([poly]));
    };
    return [
      { id: `eye_${side}_sclera`, name: `눈 윤곽 ${side}`, group: "face", draw: white(lidGuide(index)) },
      { id: `eye_${side}_sclera_iris`, name: `홍채 가림 ${side}`, group: "face", draw: white(irisOpening(index)) },
      {
        id: `eye_${side}_iris`,
        name: `홍채 ${side}`,
        group: "face",
        draw: (c) => {
          const [cx, cy] = eye.center;
          const ring = Array.from({ length: 56 }, (_, k) => {
            const a = (k / 56) * Math.PI * 2;
            return [cx + Math.cos(a) * eye.radius[0], cy + Math.sin(a) * eye.radius[1]];
          }).flat();
          c.strokeStyle = INK;
          c.lineWidth = LINE + 0.6;
          c.stroke(pathOf([ring]));
        },
      },
      {
        id: `eye_${side}_lashes_upper`,
        name: `속눈썹 ${side}`,
        group: "face",
        draw: (c) => solid(c, [brush(eye.open, LASH_OPEN), brush(eye.flick, [6, 4, 0.5]), brush(eye.crease, [0.5, 2.6, 0.5])]),
      },
      // The engine shows this for a smiling eye; a blink bends the lash above instead.
      { id: `eye_${side}_closed`, name: `웃는 눈 ${side}`, group: "face", draw: (c) => solid(c, [brush(eye.smile, LASH_SHUT)]) },
    ];
  });
}

/* ---------- mouth ---------- */

/** The open mouth is drawn taller than at rest: the engine shows it scaled from 0.24 upwards. */
const OPEN_DRAWN = 1.55;
/** The rounded mouth is drawn a little wide: the engine narrows it. */
const POUT_WIDTH = 0.62;

const fillMouth = (poly: Poly) => (c: SKRSContext2D) => {
  c.fillStyle = PAPER;
  c.fill(pathOf([poly]));
};
const lineMouth = (poly: Poly) => (c: SKRSContext2D) => {
  c.strokeStyle = INK;
  c.lineWidth = LINE + 0.8;
  c.stroke(pathOf([poly]));
};
const both = (poly: Poly) => (c: SKRSContext2D) => (fillMouth(poly)(c), lineMouth(poly)(c));

/** Bottom first. */
function specs(): Spec[] {
  return [
    {
      // The white behind the hips, which stays with the body so no gap opens there.
      id: "body_back",
      name: "허리 바탕",
      group: "body",
      draw: (c) => {
        sticker(c);
        cut(c, "keep", [halfPlane(640, 770)]);
        cut(c, "keep", [region(UNDER_HAIR)], 20);
      },
    },
    {
      // The white under the hair's lines, moving exactly as they do.
      id: "hair_bangs_back",
      name: "머리 바탕",
      group: "hair",
      draw: (c) => {
        sticker(c);
        cut(c, "remove", [region(UNDER_HAIR), halfPlane(HAIR_END, 1100)]);
      },
    },
    {
      id: "leg_both",
      name: "다리",
      group: "body",
      draw: (c) => {
        sticker(c);
        cut(c, "keep", [halfPlane(752, 1000)]);
        paste(c, layer(linesIn(LEGS)));
      },
    },
    {
      id: "skirt_main",
      name: "치마",
      group: "body",
      draw: (c) => {
        sticker(c);
        cut(c, "keep", [region(SKIRT)], 16);
        cut(c, "remove", [region(LEGS)]);
        paste(c, layer(linesIn(SKIRT)));
      },
    },
    {
      id: "jacket_torso",
      name: "몸통과 주먹",
      group: "body",
      draw: (c) => {
        c.fillStyle = PAPER;
        c.fill(body);
        cut(c, "keep", [region(TORSO)]);
        paste(c, layer(linesIn(TORSO)));
        paste(
          c,
          layer((m) => {
            lineArt(m);
            cut(m, "keep", [region(UNDER_HAIR)], OVERLAP);
            cut(m, "remove", [region(SKIRT), region(LEGS)]);
          }),
        );
      },
    },
    {
      id: "face_base",
      name: "얼굴",
      group: "head",
      draw: (c) => {
        c.fillStyle = PAPER;
        c.fill(region(FACE));
      },
    },
    {
      // Holds the engine's cheek colour, which it otherwise paints pink on the face. White on white.
      id: "blush_L",
      name: "볼",
      group: "face",
      draw: (c) => {
        c.fillStyle = PAPER;
        c.fillRect(493, 415, 4, 4);
      },
    },
    ...eyeSpecs(),
    {
      id: "face_detail",
      name: "턱선",
      group: "face",
      draw: (c) => {
        lineArt(c);
        cut(c, "remove", REGIONS.slice(0, 2));
        inside(c, chinBand(12 + OVERLAP));
      },
    },
    { id: "mouth_closed", name: "다문 입", group: "face", draw: both(mouthShape(1, 1, 0)) },
    { id: "mouth_cavity", name: "벌린 입 안", group: "face", draw: fillMouth(mouthShape(OPEN_DRAWN, 1, 0)) },
    { id: "mouth_lip_open", name: "벌린 입술", group: "face", draw: lineMouth(mouthShape(OPEN_DRAWN, 1, 0)) },
    { id: "mouth_pout", name: "오므린 입", group: "face", draw: both(mouthShape(0.86, POUT_WIDTH, 1)) },
    { id: "brow_L", name: "눈썹 L", group: "face", draw: linesIn(BROW_L) },
    { id: "brow_R", name: "눈썹 R", group: "face", draw: linesIn(BROW_R) },
    {
      id: "hair_bangs",
      name: "앞머리",
      group: "hair",
      draw: (c) => {
        hairLines(c);
        cut(c, "keep", [halfPlane(0, HAIR_END)]);
      },
    },
  ];
}

/* ---------- pack ---------- */

interface Crop {
  canvas: Canvas;
  x: number;
  y: number;
  w: number;
  h: number;
}

function crop(full: Canvas, id: string, also: Canvas[] = []): Crop {
  const data = full.getContext("2d").getImageData(0, 0, WIDTH, HEIGHT).data.slice();
  for (const other of also) {
    const more = other.getContext("2d").getImageData(0, 0, WIDTH, HEIGHT).data;
    for (let i = 3; i < data.length; i += 4) data[i] = Math.max(data[i], more[i]);
  }
  let x0 = WIDTH,
    y0 = HEIGHT,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++)
      if (data[(y * WIDTH + x) * 4 + 3] > 8) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
  if (x1 < 0) throw new Error(`빈 레이어가 있습니다: ${id}`);
  x0 = Math.max(0, x0 - 2);
  y0 = Math.max(0, y0 - 2);
  const w = Math.min(WIDTH, x1 + 3) - x0,
    h = Math.min(HEIGHT, y1 + 3) - y0;
  const canvas = createCanvas(w, h);
  canvas.getContext("2d").drawImage(full, -x0, -y0);
  return { canvas, x: x0, y: y0, w, h };
}

const json = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

export interface MascotPack {
  /** Engine-folder path → bytes. */
  files: Map<string, Buffer>;
  /** Full-canvas layers, bottom first, for inspection. */
  layers: { id: string; canvas: Canvas }[];
}

export function buildMascotPack(): MascotPack {
  const px = (x: number, y: number) => ({ x: (x - VIEW.x) * SCALE, y: y * SCALE });
  const landmarks = {
    eyeL: px(...EYES[1].center),
    eyeR: px(...EYES[0].center),
    mouth: px(485, 455),
    chin: px(495, 500),
    crown: px(495, 80),
  };
  const manual = { eyeL: "manual", eyeR: "manual", mouth: "manual", chin: "manual", crown: "manual" } as const;
  const source = { landmarks, landmarkProvenance: manual };
  const k = rigScale(Math.hypot(landmarks.eyeL.x - landmarks.eyeR.x, landmarks.eyeL.y - landmarks.eyeR.y));
  const units = (v: number) => Math.round(v * k * 100) / 100;

  const root = `public/characters/${PACK_ID}`;
  const files = new Map<string, Buffer>();
  const layers: MascotPack["layers"] = [];
  const parts: RigPartSpec[] = [];
  const rest: { canvas: Canvas }[] = [];
  const drawn = specs().map((spec) => ({ spec, full: layer(spec.draw) }));
  // The head's lines and their white share one box: the engine then bends both alike.
  const head = drawn.filter((d) => d.spec.id.startsWith("hair_bangs")).map((d) => d.full);
  for (const { spec, full } of drawn) {
    layers.push({ id: spec.id, canvas: full });
    if (!/^(eye_[LR]_(closed|sclera_iris)|mouth_(cavity|lip_open|pout))/.test(spec.id)) rest.push({ canvas: full });
    const piece = crop(full, spec.id, spec.id.startsWith("hair_bangs") ? head : []);
    files.set(`${root}/parts/${spec.id}.png`, piece.canvas.toBuffer("image/png"));
    parts.push({
      id: spec.id,
      name: spec.name,
      group: spec.group,
      bounds: { x: units(piece.x), y: units(piece.y), w: units(piece.w), h: units(piece.h) },
    });
  }
  for (const [side] of SIDES) parts.find((p) => p.id === `eye_${side}_iris`)!.clipBy = `eye_${side}_sclera_iris`;

  const rig = buildRig({
    packId: PACK_ID,
    modelName: "Chloe",
    canvasWidth: Math.round(WIDTH * k),
    canvasHeight: Math.round(HEIGHT * k),
    pivots: derivePivots(source, k),
    chinHeight: chinHeight(source),
    // Line art has nothing painted behind it, so the head turns gently.
    turnStrength: 0.3,
    parts,
  });
  const pack = buildPackJson({ packId: PACK_ID, name: "Chloe", accent: "#2456D6", scale: 1 });
  pack.i18n.ko.name = "클로이";
  pack.i18n.ko.studioTitle = "클로이 스튜디오";
  pack.i18n.ko.tagline = "flat2rig 로고 캐릭터";
  pack.license = "MIT (flat2rig)";
  // A shadow under line art reads as stray strokes.
  pack.render.bangsShadow.alpha = 0;

  // The avatar is the resting head.
  const avatar = createCanvas(256, 256);
  const a = avatar.getContext("2d");
  const side = 440 * SCALE;
  for (const { canvas } of rest) a.drawImage(canvas, (495 - 220 - VIEW.x) * SCALE, 70 * SCALE, side, side, 0, 0, 256, 256);

  files.set(`src/characters/${PACK_ID}/pack.json`, json({ ...pack, flat2rigVersion: PACK_VERSION }));
  files.set(`${root}/rig.json`, json(rig));
  files.set(`${root}/avatar.png`, avatar.toBuffer("image/png"));
  return { files, layers };
}
