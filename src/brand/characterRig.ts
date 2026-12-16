import { LINES, SILHOUETTE } from "./characterArt";

/**
 * The flat2rig mascot: the line art of public/logo.svg bent by one smooth warp, with eyes and mouth
 * drawn on top so they can move. The landing page, welcome screen and pet window animate it.
 */
export type Expression = "neutral" | "smile" | "wink" | "surprised";

type Pt = [x: number, y: number];
type Poly = Float32Array;
type Warp = (x: number, y: number, out: Pt) => void;

/** Visible part of the logo's 1024 x 1024 space. `.brand-character` has the same aspect ratio. */
export const VIEW = { x: 127, y: 0, w: 770, h: 980 };

export const INK = "#17151b";
export const PAPER = "#ffffff";
const MESH = "#2456d6";
/** Width of the logo's inner lines. */
export const LINE = 3.6;

/* ---------- geometry ---------- */

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const ramp = (from: number, to: number, v: number) => {
  const t = clamp01((v - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/** Flatten absolute M / L / C path data, finely enough to bend without visible corners. */
export function flatten(d: string): Poly[] {
  return d
    .split(/(?=M)/)
    .filter((s) => s.trim())
    .map((sub) => {
      const out: number[] = [];
      let x = 0;
      let y = 0;
      for (const [, command, args] of sub.matchAll(/([MLC])([^MLC]*)/g)) {
        const n = args.trim().split(/\s+/).map(Number);
        const size = command === "C" ? 6 : 2;
        for (let i = 0; i + size <= n.length; i += size) {
          const ex = n[i + size - 2];
          const ey = n[i + size - 1];
          if (command === "M" && i === 0) {
            out.push(ex, ey);
          } else {
            const steps = Math.max(1, Math.ceil(Math.hypot(ex - x, ey - y) / (size === 6 ? 5 : 12)));
            for (let s = 1; s <= steps; s++) {
              const t = s / steps;
              const u = 1 - t;
              if (size === 6) {
                const a = 3 * u * u * t;
                const b = 3 * u * t * t;
                out.push(
                  u ** 3 * x + a * n[i] + b * n[i + 2] + t ** 3 * ex,
                  u ** 3 * y + a * n[i + 1] + b * n[i + 3] + t ** 3 * ey,
                );
              } else {
                out.push(x + (ex - x) * t, y + (ey - y) * t);
              }
            }
          }
          x = ex;
          y = ey;
        }
      }
      return new Float32Array(out);
    });
}

/** Catmull-Rom through the points. */
export function smooth(pts: Pt[], closed = false): Poly {
  const out: number[] = [];
  const n = pts.length;
  const at = (i: number) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < 8; s++) {
      const t = s / 8;
      for (const k of [0, 1] as const) {
        out.push(
          0.5 *
            (2 * b[k] +
              (c[k] - a[k]) * t +
              (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t +
              (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t),
        );
      }
    }
  }
  if (!closed) out.push(pts[n - 1][0], pts[n - 1][1]);
  return new Float32Array(out);
}

/** Outline of a stroke whose width follows `widths`, given at the same points as the centre line. */
export function brush(pts: Pt[], widths: number[]): Poly {
  const center = smooth(pts);
  const n = center.length / 2;
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const p = Math.max(0, i - 1) * 2;
    const q = Math.min(n - 1, i + 1) * 2;
    const dx = center[q] - center[p];
    const dy = center[q + 1] - center[p + 1];
    const len = Math.hypot(dx, dy) || 1;
    const at = (i / (n - 1)) * (widths.length - 1);
    const k = Math.min(widths.length - 2, Math.floor(at));
    const w = (widths[k] + (widths[k + 1] - widths[k]) * (at - k)) / 2;
    const j = (2 * n - 1 - i) * 2;
    out[i * 2] = center[i * 2] - (dy / len) * w;
    out[i * 2 + 1] = center[i * 2 + 1] + (dx / len) * w;
    out[j] = center[i * 2] + (dy / len) * w;
    out[j + 1] = center[i * 2 + 1] - (dx / len) * w;
  }
  return out;
}

/* ---------- artwork ---------- */

export const BODY = flatten(SILHOUETTE);
export const ART = flatten(LINES);

/** The hand corrections of the logo's #retouch group: the hair parting and one bang. */
export const PARTING = smooth([[485.6, 210], [495, 192], [511, 179], [536, 185], [557.5, 204]]);
export const BANG_SPOT = flatten("M409 273.8 L413 268 L424 268 L428 273 L424 279 L413 280 Z")[0];
export const BANG = smooth([[407.6, 283.4], [418.5, 273.2], [427.6, 261.8]]);

interface Eye {
  /** Covers the drawn lashes; the animated ones go on top. */
  patch: Poly;
  center: Pt;
  radius: Pt;
  open: Pt[];
  flick: Pt[];
  crease: Pt[];
  shut: Pt[];
  smile: Pt[];
}

/** Lash points run from the nose side outwards. */
export const EYES: Eye[] = [
  {
    patch: flatten(
      "M348 337 L368 326 L398 317.5 L420 324 L437 340 L439 352 L436 412 L385 414 L368 401 L361 391 L355 375 L349.5 358 Z",
    )[0],
    center: [408, 371.5],
    radius: [25.5, 36],
    open: [[433, 345], [419, 332], [399, 325.5], [378, 332], [363, 347], [360, 364], [366, 387]],
    flick: [[370, 339], [360, 341], [350, 337.5]],
    crease: [[402, 314.5], [416, 317], [429, 323]],
    shut: [[434, 381], [421, 389], [404, 392], [388, 390], [374, 384], [367, 378], [360, 369]],
    smile: [[436, 385], [424, 371], [407, 364], [390, 367], [377, 376], [370, 385], [366, 392]],
  },
  {
    patch: flatten(
      "M516 331 L520 312 L538 303 L558 303 L566 308.5 L590 316 L612 323 L622 326.5 L624.5 348 L621 371 L612 389 L604 412 L530 410 L520 350 Z",
    )[0],
    center: [563.5, 364.5],
    radius: [28, 36.5],
    open: [[523, 338], [540, 324], [562, 317], [584, 323], [602, 339], [609, 357], [608, 380]],
    flick: [[600, 332], [609, 333], [617.5, 327.5]],
    crease: [[525, 318], [537, 310], [553, 307]],
    shut: [[536, 375], [549, 383], [567, 386], [585, 384], [599, 378], [607, 371], [614, 362]],
    smile: [[533, 380], [546, 365], [564, 358], [582, 361], [596, 370], [603, 379], [607, 386]],
  },
];
export const LASH_OPEN = [2, 8, 10, 11, 12, 10, 1.5];
export const LASH_SHUT = [2.5, 5, 6.5, 7, 6.5, 5, 1.5];

/** The mouth outline: closed to open with `open`, narrowed by `width`, rounded towards an O by `r`. */
export function mouthShape(open: number, width: number, r: number): Poly {
  const at = (x: number, y: number): Pt => {
    const a = Math.atan2(y - 0.5, x);
    const mx = x + (Math.cos(a) - x) * r;
    const my = y + (0.5 + Math.sin(a) * 0.5 - y) * r;
    return [485 + mx * 34 * width, 432 + my * 46 * open - x * 1.5];
  };
  return smooth(
    [at(-1, 0.14), at(-0.6, 0.03), at(0, 0), at(0.6, 0.02), at(1, 0.1), at(0.88, 0.5), at(0.5, 0.88), at(0, 1), at(-0.52, 0.86), at(-0.88, 0.5)],
    true,
  );
}

/* ---------- pose ---------- */

interface Face {
  openL: number;
  openR: number;
  smileEye: number;
  mouthOpen: number;
  mouthWidth: number;
  mouthRound: number;
}

export const FACES: Record<Expression, Face> = {
  neutral: { openL: 1, openR: 1, smileEye: 0, mouthOpen: 1, mouthWidth: 1, mouthRound: 0 },
  smile: { openL: 0, openR: 0, smileEye: 1, mouthOpen: 1.12, mouthWidth: 1.12, mouthRound: 0 },
  wink: { openL: 1, openR: 0, smileEye: 1, mouthOpen: 1, mouthWidth: 1.06, mouthRound: 0 },
  surprised: { openL: 1.1, openR: 1.1, smileEye: 0, mouthOpen: 0.86, mouthWidth: 0.5, mouthRound: 1 },
};

interface Spring {
  x: number;
  v: number;
}

const spring = (): Spring => ({ x: 0, v: 0 });
function follow(s: Spring, target: number, stiffness: number, damping: number, dt: number) {
  s.v += ((target - s.x) * stiffness - s.v * damping) * dt;
  s.x += s.v * dt;
}

const HAIR_NODES = 4;

export class CharacterRig {
  /** Where the character looks, each axis in -1..1. Null lets it look around by itself. */
  look: { x: number; y: number } | null = null;
  expression: Expression = "neutral";
  mesh = false;

  private t = 0;
  private turnX = spring();
  private turnY = spring();
  private gazeX = spring();
  private gazeY = spring();
  private hop = spring();
  private wave = spring();
  private waveUntil = 0;
  private hair = Array.from({ length: HAIR_NODES }, spring);
  private face: Face = { ...FACES.neutral };
  private nextBlink = 2.4;
  private blinkAt = -1;

  /** Little hop and cheer when the character is clicked. */
  poke() {
    this.hop.v = -430;
    this.waveUntil = this.t + 1.4;
  }

  step(elapsed: number) {
    let left = Math.min(0.1, elapsed);
    while (left > 1e-4) {
      const dt = Math.min(1 / 120, left);
      this.integrate(dt);
      left -= dt;
    }
  }

  /** Jump to the resting pose of the current expression (reduced motion). */
  settle() {
    this.face = { ...FACES[this.expression] };
  }

  private integrate(dt: number) {
    const t = (this.t += dt);
    const lookX = this.look?.x ?? Math.sin(t * 0.8) * 0.55;
    const lookY = this.look?.y ?? Math.sin(t * 0.57 + 1) * 0.3;
    follow(this.turnX, lookX, 46, 11, dt);
    follow(this.turnY, lookY, 46, 11, dt);
    follow(this.gazeX, lookX, 160, 24, dt);
    follow(this.gazeY, lookY, 160, 24, dt);
    follow(this.hop, 0, 130, 11, dt);
    follow(this.wave, t < this.waveUntil ? 0.5 + Math.sin(t * 15) * 0.5 : 0, 190, 20, dt);
    let lead = this.turnX.x;
    for (const node of this.hair) {
      follow(node, lead, 62, 6.5, dt);
      lead = node.x;
    }
    const target = FACES[this.expression];
    const k = 1 - Math.exp(-dt * 16);
    for (const key of Object.keys(target) as (keyof Face)[]) {
      this.face[key] += (target[key] - this.face[key]) * k;
    }
    if (t > this.nextBlink) {
      this.blinkAt = t;
      this.nextBlink = t + 2.2 + Math.random() * 3;
    }
  }

  private blink() {
    const p = (this.t - this.blinkAt) / 0.2;
    return this.blinkAt < 0 || p >= 1 ? 1 : Math.abs(p * 2 - 1) ** 1.5;
  }

  /** One continuous deformation of the whole drawing, weighted by region. */
  private warp(): Warp {
    const t = this.t;
    const tx = this.turnX.x;
    const ty = this.turnY.x;
    const bob = Math.sin(t * 1.7) * 3.5 + this.hop.x;
    const tilt = tx * 0.06;
    const lean = tx * 0.022;
    const kick = Math.sin(t * 1.7 + 1.4) * 0.07 + tx * 0.05 - this.hop.v * 0.0004;
    const lift = this.wave.x * 24 + Math.sin(t * 3.4) * 1.5;

    return (x, y, o) => {
      let px = x;
      let py = y;

      // Raised leg, from the hip.
      const leg = ramp(515, 585, x) * ramp(770, 815, y) * kick;
      if (leg) {
        const dx = px - 535;
        const dy = py - 790;
        px += dx * (Math.cos(leg) - 1) - dy * Math.sin(leg);
        py += dx * Math.sin(leg) + dy * (Math.cos(leg) - 1);
      }
      // Skirt hem.
      const hem = ramp(690, 790, y) * (1 - ramp(800, 850, y));
      px += hem * ((this.hair[1].x - tx) * 16 + Math.sin(t * 1.7 + x * 0.02) * 1.6);
      // Fists.
      const left = 1 - ramp(28, 96, Math.hypot(x - 362, (y - 520) * 0.9));
      const right = 1 - ramp(28, 96, Math.hypot(x - 638, (y - 518) * 0.9));
      px += (left - right) * lift * 0.2;
      py -= (left + right) * lift;

      // Head: turns like a ball, so its middle slides further than its rim.
      // The fists stay with the body, or the falloff at the neck would squash them.
      const fist = Math.min(Math.hypot(x - 362, y - 528), Math.hypot(x - 638, y - 528));
      const head = (1 - ramp(478, 560, y)) * ramp(30, 74, fist);
      if (head) {
        const u = clamp01(Math.abs(x - 495) / 270);
        const v = clamp01(Math.abs(y - 340) / 290);
        const dx = px - 495 + tx * 24 * (1 - u * u * 0.8) * (1 - v * v * 0.5);
        const dy = py - 505 + ty * 15 * (1 - v * v * 0.8);
        px += head * (495 + dx * Math.cos(tilt) - dy * Math.sin(tilt) - px);
        py += head * (505 + dx * Math.sin(tilt) + dy * Math.cos(tilt) - py);
      }
      // Long hair trails behind the head, later towards the tips.
      const side = ramp(118, 190, Math.abs(x - 500)) * ramp(330, 660, y) * (1 - ramp(690, 760, y));
      if (side) {
        const f = clamp01((y - 330) / 350) * (HAIR_NODES - 1);
        const i = Math.min(HAIR_NODES - 2, Math.floor(f));
        const node = this.hair[i].x + (this.hair[i + 1].x - this.hair[i].x) * (f - i);
        px += side * ((node - tx) * 52 + Math.sin(t * 1.5 - y * 0.011 + (x < 500 ? 0 : 0.6)) * 7);
        py -= side * this.hop.v * 0.035;
      }
      // Whole body leans and breathes from the standing foot.
      const ground = clamp01((945 - y) / 420);
      const dx = px - 475;
      const dy = (py - 945) * (1 + Math.sin(t * 1.7 - 0.6) * 0.004 * ground);
      const a = lean * ground;
      o[0] = 475 + dx * Math.cos(a) - dy * Math.sin(a);
      o[1] = 945 + dx * Math.sin(a) + dy * Math.cos(a) + bob * 0.4 * ground + Math.min(0, this.hop.x) * 0.9;
    };
  }

  /** `scale` is canvas pixels per drawing unit; small sizes get slightly heavier lines. */
  draw(ctx: CanvasRenderingContext2D, scale = 1) {
    const warp = this.warp();
    const p: Pt = [0, 0];
    const add = (poly: Poly, closed = true) => {
      for (let i = 0; i < poly.length; i += 2) {
        warp(poly[i], poly[i + 1], p);
        if (i) ctx.lineTo(p[0], p[1]);
        else ctx.moveTo(p[0], p[1]);
      }
      if (closed) ctx.closePath();
    };
    const trace = (polys: Poly[], closed = true) => {
      ctx.beginPath();
      for (const poly of polys) add(poly, closed);
    };
    const extra = Math.min(3.5, Math.max(0, 2.2 / scale - LINE));
    const stroke = (width: number, color = INK) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    };
    const solid = (poly: Poly) => {
      trace([poly]);
      ctx.fillStyle = INK;
      ctx.fill();
      if (extra) stroke(extra);
    };

    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // White sticker edge, so the dark line art also reads on dark backgrounds.
    trace(BODY);
    stroke(26, PAPER);
    ctx.fillStyle = PAPER;
    ctx.fill();
    if (this.mesh) this.wires(ctx, warp);

    trace(ART);
    ctx.fillStyle = INK;
    ctx.fill("evenodd");
    if (extra) stroke(extra);
    trace([BANG_SPOT]);
    ctx.fillStyle = PAPER;
    ctx.fill();
    trace([PARTING, BANG], false);
    stroke(LINE + extra);

    const blink = this.blink();
    EYES.forEach((eye, i) => {
      const open = Math.max(0, (i ? this.face.openR : this.face.openL) * blink);
      trace([eye.patch]);
      ctx.fillStyle = PAPER;
      ctx.fill();
      if (this.mesh) this.wires(ctx, warp, true);

      const lash = eye.open.map(([x, y], k): Pt => {
        const s = this.face.smileEye;
        const shutX = eye.shut[k][0] + (eye.smile[k][0] - eye.shut[k][0]) * s;
        const shutY = eye.shut[k][1] + (eye.smile[k][1] - eye.shut[k][1]) * s;
        return [shutX + (x - shutX) * open, shutY + (y - shutY) * open];
      });
      if (open > 0.12) {
        // The lid squashes the iris towards the bottom of the eye.
        const squash = Math.min(1, open);
        const [cx, cy] = eye.center;
        const ry = eye.radius[1] * squash * (open > 1 ? 1.04 : 1);
        const x = cx + this.gazeX.x * 5;
        const y = cy + (eye.radius[1] - ry) * 0.75 + this.gazeY.x * 4 * squash;
        const ring = Array.from({ length: 28 }, (_, k): Pt => {
          const a = (k / 28) * Math.PI * 2;
          return [x + Math.cos(a) * eye.radius[0], y + Math.sin(a) * ry];
        });
        trace([new Float32Array(ring.flat())]);
        stroke(LINE + 0.6 + extra);
      }
      const k = clamp01(open);
      solid(brush(lash, LASH_SHUT.map((w, j) => w + (LASH_OPEN[j] - w) * k)));
      if (k > 0.5) {
        solid(brush(eye.flick, [6, 4, 0.5]));
        solid(brush(eye.crease, [0.5, 2.6, 0.5]));
      }
    });

    const { mouthOpen, mouthWidth, mouthRound: r } = this.face;
    const mouth = mouthShape(mouthOpen, mouthWidth, r);
    trace([mouth]);
    ctx.fillStyle = PAPER;
    ctx.fill();
    stroke(LINE + 0.8 + extra);
  }

  /** The deformation grid, shown inside the current outline or, for the eye patches, the current path. */
  private wires(ctx: CanvasRenderingContext2D, warp: Warp, patch = false) {
    const p: Pt = [0, 0];
    const step = 34;
    const [x0, y0, x1, y1] = patch ? [331, 309, 637, 445] : [229, 71, 807, 955];
    ctx.save();
    ctx.clip();
    ctx.beginPath();
    const seg = (ax: number, ay: number, bx: number, by: number) => {
      warp(ax, ay, p);
      ctx.moveTo(p[0], p[1]);
      warp(bx, by, p);
      ctx.lineTo(p[0], p[1]);
    };
    for (let y = y0; y < y1; y += step) {
      for (let x = x0; x < x1; x += step) {
        seg(x, y, x + step, y);
        seg(x, y, x, y + step);
        seg(x, y, x + step, y + step);
      }
    }
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = MESH;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
  }
}
