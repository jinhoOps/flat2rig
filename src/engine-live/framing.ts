/**
 * 전신 · 상반신 · 얼굴 framing of the engine stage. The engine is left alone: its page fits the rig
 * canvas inside its viewport, so the app gives the iframe the canvas's own shape, draws it at the
 * size the framing needs and moves it behind a clipping frame.
 */

export type Framing = "full" | "upper" | "face";
export type Surface = "stage" | "pet" | "cast";

export const FRAMINGS: { id: Framing; label: string }[] = [
  { id: "full", label: "전신" },
  { id: "upper", label: "상반신" },
  { id: "face", label: "얼굴" },
];

/** A rectangle in rig canvas units. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What the framings of one character need, taken from its `rig.json`. */
export interface FrameData {
  width: number;
  height: number;
  /** Enough below the chin that the head would be small when the whole art is shown. */
  fullBody: boolean;
  /** The art runs off the bottom of its canvas, so it should sit on the bottom of the frame. */
  cut: boolean;
  full: Box;
  upper: Box;
  face: Box;
}

export interface Placement {
  /** Size of the iframe: the engine draws its canvas at this size. */
  width: number;
  height: number;
  /** Position of the iframe's top left corner in the frame. */
  left: number;
  top: number;
  /** Stretch on top of the drawn size; 1 unless the drawing would be too large. */
  stretch: number;
}

/** Longest side of the engine's canvas in device pixels; beyond it the last part is stretched. */
const MAX_RENDER = 4800;
/** Room left around a framing so that sway and head turns stay inside. */
const FILL = 0.95;

interface Rig {
  canvasWidth: number;
  canvasHeight: number;
  eyeLCenter: [number, number];
  eyeRCenter: [number, number];
  headPivot: [number, number];
  neckPivot: [number, number];
  /** `framed: false`: a picture seen only for a moment (a drawn sword), which must not make her smaller all the time. */
  parts: { id: string; bounds: { x: number; y: number; w: number; h: number }; framed?: boolean }[];
}

export function frameData(rig: Rig): FrameData | null {
  const boxes = rig.parts.filter((p) => p.framed !== false).map(({ bounds: b }) => ({ x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h }));
  if (!boxes.length || !rig.canvasWidth || !rig.canvasHeight) return null;
  const union = (list: Box[]): Box => ({
    x0: Math.max(0, Math.min(...list.map((b) => b.x0))),
    y0: Math.max(0, Math.min(...list.map((b) => b.y0))),
    x1: Math.min(rig.canvasWidth, Math.max(...list.map((b) => b.x1))),
    y1: Math.min(rig.canvasHeight, Math.max(...list.map((b) => b.y1))),
  });
  const full = union(boxes);
  const eyes = Math.hypot(rig.eyeLCenter[0] - rig.eyeRCenter[0], rig.eyeLCenter[1] - rig.eyeRCenter[1]);
  const midX = (rig.eyeLCenter[0] + rig.eyeRCenter[0]) / 2;
  const eyeY = (rig.eyeLCenter[1] + rig.eyeRCenter[1]) / 2;
  // The pivots sit at equal distances above and below the chin.
  const chin = (rig.headPivot[1] + rig.neckPivot[1]) / 2;

  // About the waist: five eye distances under the chin, less for short, large-headed art.
  const upperBottom = chin + Math.min(eyes * 5, (full.y1 - chin) * 0.55);
  const above = boxes.filter((b) => b.y0 < upperBottom);
  const upper = { ...union(above.length ? above : boxes), y0: full.y0, y1: upperBottom };

  const face = rig.parts.find((p) => p.id === "face_base")?.bounds;
  const half = Math.max(eyes * 1.6, face ? face.w * 0.65 : 0);
  return {
    width: rig.canvasWidth,
    height: rig.canvasHeight,
    fullBody: full.y1 - chin > eyes * 4.5,
    cut: full.y1 >= rig.canvasHeight - 2,
    full,
    upper,
    face: {
      x0: midX - half,
      x1: midX + half,
      // A tall ahoge or hat must not shrink the face.
      y0: Math.max(full.y0, eyeY - eyes * 3),
      y1: chin + eyes * 0.45,
    },
  };
}

export function defaultFraming(data: FrameData, surface: Surface): Framing {
  return surface !== "pet" && data.fullBody ? "upper" : "full";
}

export function placeFrame(
  data: FrameData,
  framing: Framing,
  view: { width: number; height: number },
  devicePixelRatio = 1,
): Placement {
  const box = data[framing];
  const scale = FILL * Math.min(view.width / (box.x1 - box.x0), view.height / (box.y1 - box.y0));
  const dpr = Math.min(2, Math.max(1, devicePixelRatio));
  const drawn = Math.min(scale, MAX_RENDER / (Math.max(data.width, data.height) * dpr));
  const left = view.width / 2 - ((box.x0 + box.x1) / 2) * scale;
  let top = view.height / 2 - ((box.y0 + box.y1) / 2) * scale;
  // Art cut off by its canvas would otherwise show the straight cut floating in the frame.
  if (framing === "full" && data.cut && (box.y1 - box.y0) * scale < view.height)
    top = view.height - box.y1 * scale;
  return {
    width: data.width * drawn,
    height: data.height * drawn,
    left,
    top,
    stretch: scale / drawn,
  };
}

// ---- Stored for both windows ----

const DATA_PREFIX = "flat2rig.engineFraming:";
export const framingKey = (surface: Surface) => `flat2rig.${surface}Framing`;

export function saveFrameData(characterId: string, rigJson: string) {
  try {
    const data = frameData(JSON.parse(rigJson) as Rig);
    if (data) window.localStorage.setItem(DATA_PREFIX + characterId, JSON.stringify(data));
  } catch {
    /* without it the character is shown as the engine fits it */
  }
}

export function forgetFrameData(characterId: string) {
  try {
    window.localStorage.removeItem(DATA_PREFIX + characterId);
  } catch {
    /* nothing stored */
  }
}

/** Null for a character this app did not build. */
export function readFrameData(characterId: string | null | undefined): FrameData | null {
  if (!characterId) return null;
  try {
    const raw = window.localStorage.getItem(DATA_PREFIX + characterId);
    return raw ? (JSON.parse(raw) as FrameData) : null;
  } catch {
    return null;
  }
}

export function readFraming(surface: Surface): Framing | null {
  try {
    const raw = window.localStorage.getItem(framingKey(surface));
    return FRAMINGS.some((f) => f.id === raw) ? (raw as Framing) : null;
  } catch {
    return null;
  }
}

export function writeFraming(surface: Surface, framing: Framing) {
  try {
    window.localStorage.setItem(framingKey(surface), framing);
  } catch {
    /* a convenience only */
  }
}
