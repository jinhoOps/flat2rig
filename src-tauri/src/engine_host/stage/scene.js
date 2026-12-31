// A short scene around a character: brush strokes, butterflies, petals, close-ups in brushed frames and still
// drawings of the whole figure, from a list a pack brings along (`f2r-fx.json`, see docs/outfit-toggle.md).
//
// Everything here is a function of the picture number, so a skipped or repeated picture changes nothing.
// Places are in stage units: the middle of the view is 0,0 and it is 1000 high; `wide` views spread x a little.

export const FPS = 24;

const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const smooth = (t) => t * t * (3 - 2 * t);
const out = (t) => 1 - (1 - t) ** 3;
/** There at once, then drifting on. */
const rush = (t) => 0.86 * (1 - (1 - t) ** 7) + 0.14 * t;
const span = (v, a, b) => clamp((v - a) / (b - a));

/** The same number for the same names. */
export function noise(...names) {
  let h = 2166136261;
  for (const n of names) h = Math.imul(h ^ (Math.round(n * 97) + 0x9e37), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const wave = (seed, x) => {
  const i = Math.floor(x);
  return lerp(noise(seed, i), noise(seed, i + 1), smooth(x - i)) * 2 - 1;
};

/** `[[picture, ...values], ...]` at a picture. */
export function track(keys, f) {
  const i = keys.findIndex(([t]) => t > f);
  if (i < 1) return (i ? keys[keys.length - 1] : keys[0]).slice(1);
  const [a, b] = [keys[i - 1], keys[i]];
  const t = smooth((f - a[0]) / (b[0] - a[0]));
  return a.slice(1).map((v, k) => lerp(v, b[k + 1], t));
}

// ---- Brush strokes ----

const STEPS = 44;

/** Points along a curve through `path`, evenly spaced, with the direction at each. */
export function curve(path, steps = STEPS) {
  const at = (i) => path[clamp(i, 0, path.length - 1)];
  const dense = [];
  for (let i = 0; i < path.length - 1; i++)
    for (let k = 0; k < 24; k++) {
      const [t, a, b, c, d] = [k / 24, at(i - 1), at(i), at(i + 1), at(i + 2)];
      dense.push([0, 1].map((n) => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t ** 3)));
    }
  dense.push(path[path.length - 1]);
  const length = [0];
  for (let i = 1; i < dense.length; i++) length.push(length[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const total = length[length.length - 1];
  const points = [];
  for (let s = 0, i = 0; s <= steps; s++) {
    const to = (s / steps) * total;
    while (i < dense.length - 2 && length[i + 1] < to) i++;
    const t = clamp((to - length[i]) / (length[i + 1] - length[i] || 1));
    points.push([lerp(dense[i][0], dense[i + 1][0], t), lerp(dense[i][1], dense[i + 1][1], t)]);
  }
  return points.map((p, i) => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(steps, i + 1)]];
    return [...p, Math.atan2(b[1] - a[1], b[0] - a[0])];
  });
}

/** One hair of the brush: the outline of a shape that swells and runs out, `off` beside the curve. */
function hair(line, { from, to, off, half, curl = 0, seed, rough = 0.25, step = 0 }) {
  const [left, right] = [[], []];
  const n = 22;
  let bent = null;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const t = lerp(from, to, u);
    const at = clamp(t) * (line.length - 1);
    const k = Math.min(Math.floor(at), line.length - 2);
    let [x, y, a] = [lerp(line[k][0], line[k + 1][0], at - k), lerp(line[k][1], line[k + 1][1], at - k), line[k][2]];
    const side = off * (0.35 + 0.65 * Math.sin(Math.PI * clamp(t * 0.86 + 0.12)));
    x -= Math.sin(a) * side;
    y += Math.cos(a) * side;
    // The end rolls up on its own.
    if (curl && u > 0.72) {
      if (!bent) bent = { x, y, a, d: 0 };
      else {
        const d = Math.hypot(line[1][0] - line[0][0], line[1][1] - line[0][1]) * (line.length - 1) * ((to - from) / n);
        bent.a += curl * (u - 0.72) * 3.4;
        bent.x += Math.cos(bent.a) * d;
        bent.y += Math.sin(bent.a) * d;
        [x, y, a] = [bent.x, bent.y, bent.a];
      }
    }
    const w = half * Math.sin(Math.PI * Math.pow(u, 0.72)) ** 0.75 * (1 + rough * wave(seed + step * 7, u * 7));
    left.push([x + Math.sin(a) * w, y - Math.cos(a) * w]);
    right.push([x - Math.sin(a) * w, y + Math.cos(a) * w]);
  }
  return left.concat(right.reverse());
}

function shape(ctx, points) {
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
  ctx.closePath();
}

const TONES = ["#1b1230", "#6a4bb8", "#b9a3f2", "#e9f4ff"];

/**
 * A stroke as wide as a body: dark rim, two or three flat tones, a grain that runs along it, split and curling ends.
 * `grown` 0..1 how much of it is drawn, `gone` 0..1 how far it has broken up, `lit` 0..1 how bright, `step`: its shape changes with it, `old` 0..1 how far it has stepped back behind newer ones.
 */
export function stroke(ctx, { line, w, tones = TONES, seed = 1, rim = 4 }, { grown = 1, tail = 0, gone = 0, old = 0, lit = 0, step = 0 }) {
  if (grown <= tail || gone >= 1) return;
  const thin = (1 - gone) ** 1.4 * (1 - 0.5 * old);
  const place = (t) => lerp(tail, grown, t);
  const spread = 1 + gone * 0.7;
  const hairs = (n, name, make) => Array.from({ length: n }, (_, i) => hair(line, { seed: seed * 31 + i * 5 + name, step, ...make(i, (k) => noise(seed, name, i, k)) }));
  const body = hairs(9, 1, (i, r) => ({
    from: place(r(1) * 0.16), to: place(0.8 + r(2) * 0.2), off: (i / 8 - 0.5) * 1.5 * w * 0.62 * spread, half: w * (0.13 + r(3) * 0.12) * thin, curl: r(4) > 0.45 ? (i / 8 - 0.5) * 5 * r(5) : 0, rough: 0.3 }));
  const loose = hairs(3, 2, (i, r) => ({
    from: place(0.1 + r(1) * 0.5), to: place(0.62 + r(2) * 0.38), off: (i % 2 ? 1 : -1) * w * (0.62 + r(3) * 0.35) * spread, half: w * (0.02 + r(4) * 0.035) * thin, curl: (r(5) - 0.5) * 6 }));
  const fill = (list, colour) => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    for (const h of list) shape(ctx, h);
    ctx.fill();
  };
  ctx.lineJoin = "round";
  ctx.strokeStyle = tones[0];
  ctx.lineWidth = rim * 2 * thin;
  ctx.beginPath();
  for (const h of [...body, ...loose]) shape(ctx, h);
  ctx.stroke();
  fill(body, lit > 0.5 ? tones[2] : tones[1]);
  const flow = (i) => ((step * 0.09 + i * 0.37) % 1) * 0.5;
  fill(hairs(4, 3, (i, r) => ({ from: place(flow(i) * r(1)), to: place(0.5 + flow(i) + r(2) * 0.1), off: (-0.5 + i * 0.24 + r(3) * 0.1) * w * spread, half: w * (0.05 + r(4) * 0.07) * thin })), lit > 0.5 ? tones[3] : tones[2]);
  fill(hairs(3, 4, (i, r) => ({ from: place(flow(i + 3)), to: place(0.45 + flow(i + 3) + r(2) * 0.2), off: (-0.5 + r(3) * 0.75) * w * 0.9 * spread, half: w * (0.012 + r(4) * 0.03) * thin })), tones[3]);
  fill(loose, tones[2]);
  if (lit < 0.5) fill(hairs(1, 5, (i, r) => ({ from: place(r(1) * 0.3), to: place(0.55 + r(2) * 0.4), off: (0.1 + r(3) * 0.4) * w * spread, half: w * 0.022 * thin })), tones[0]);
}

/**
 * The wake of a wide swing: a crescent, nearly white along its smooth inner edge and deep outside, where it is torn.
 * Its light is in its own colours and a soft edge, so that it shows on a light picture as on a dark one. Takes what `stroke` takes.
 */
export function trail(ctx, { line, w, tones = ["#8e0f55", "#f23d97", "#ff9fd0", "#fff3fa"], seed = 1, flip }, { grown = 1, tail = 0, gone = 0, old = 0, lit = 0, step = 0 }) {
  if (grown <= tail || gone >= 1) return;
  const thin = (1 - gone) ** 1.2 * (1 - 0.45 * old);
  const n = 64;
  const way = flip ? -1 : 1;
  /** From `near` to `far` (parts of its width, inside to outside), the outer edge torn by `tear`. */
  const band = (near, far, tear, from = 0, to = 1) => {
    const [a, b] = [[], []];
    for (let i = 0; i <= n; i++) {
      const u = lerp(from, to, i / n);
      const at = lerp(tail, grown, u) * (line.length - 1);
      const k = Math.min(Math.floor(at), line.length - 2);
      const [x, y, turn] = [lerp(line[k][0], line[k + 1][0], at - k), lerp(line[k][1], line[k + 1][1], at - k), line[k][2]];
      const wide = w * thin * Math.sin(Math.PI * clamp(u) ** 0.8) ** 0.85 * Math.sin(Math.PI * clamp((u - from) / (to - from))) ** 0.25;
      // Teeth like a dry brush, longer towards the end, running along with the swing.
      const teeth = Math.max(0, wave(seed + 3, u * 26 - step * 0.8)) ** 2 * 0.9 + 0.35 * wave(seed + 9, u * 61 + step);
      const out = far + tear * teeth * (0.35 + 0.9 * u) * (1 + gone * 3);
      const put = (v) => [x - Math.sin(turn) * v * wide * way, y + Math.cos(turn) * v * wide * way];
      a.push(put(near));
      b.push(put(out));
    }
    return a.concat(b.reverse());
  };
  const fill = (points, colour, alpha = 1) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = colour;
    ctx.beginPath();
    shape(ctx, points);
    ctx.fill();
    ctx.globalAlpha = 1;
  };
  for (const [near, far, alpha] of [[-0.3, 1.32, 0.13], [-0.18, 1.18, 0.2]]) fill(band(near, far, 0.1), tones[1], alpha * (1 + lit));
  fill(band(-0.06, 1, 0.3), tones[0]);
  fill(band(-0.03, 0.9, 0.28), tones[1]);
  fill(band(-0.01, 0.66 + 0.16 * lit, 0.24), tones[2]);
  fill(band(0, 0.4 + 0.3 * lit, 0.16), tones[3]);
  // Streaks beside each other in the coloured part, and loose ones outside.
  for (let i = 0; i < 6; i++) {
    const r = (k) => noise(seed, 21, i, k);
    const from = r(1) * 0.5;
    const v = 0.52 + r(2) * (i < 4 ? 0.36 : 0.75);
    fill(band(v, v + 0.025 + 0.03 * r(3), 0.03, from, Math.min(1, from + 0.3 + 0.4 * r(4))), tones[i % 3 ? 3 : 0]);
  }
}

/** Many thin lines side by side, as a quick blade leaves them: closed in the middle, open at both ends. */
export function streaks(ctx, { line, w, tones = ["#8e0f55", "#f23d97", "#ff9fd0", "#fff3fa"], seed = 1 }, { grown = 1, tail = 0 }) {
  if (grown <= tail) return;
  const rows = Math.max(6, Math.round(w / 5));
  // What is left of it at its end is a thin line, not a short piece as wide as it was.
  const slim = tail > 0 ? clamp((grown - tail) / 0.55) ** 0.9 : 1;
  for (let i = 0; i < rows * 2; i++) {
    const r = (k) => noise(seed, 33, i, k);
    // First the ground of it, then lighter lines over that.
    const over = i >= rows;
    const v = ((i % rows) + 0.5) / rows - 0.5;
    const edge = Math.abs(v) * 2;
    const from = lerp(tail, grown, 0.02 + (0.1 + 0.22 * edge) * r(1) + (over ? 0.3 * r(5) : 0));
    const to = lerp(tail, grown, 1 - (0.06 + 0.26 * edge) * r(2) - (over ? 0.25 * r(6) : 0));
    if (to - from < 0.03) continue;
    const half = (over ? 0.2 + 0.32 * r(3) : 0.72) * (w / rows);
    const [a, b] = [[], []];
    for (let k = 0; k <= 26; k++) {
      const at = lerp(from, to, k / 26) * (line.length - 1);
      const n = Math.min(Math.floor(at), line.length - 2);
      const [x, y, turn] = [lerp(line[n][0], line[n + 1][0], at - n), lerp(line[n][1], line[n + 1][1], at - n), line[n][2]];
      const wide = slim * (0.35 + 0.65 * Math.sin(Math.PI * clamp(at / (line.length - 1))) ** 0.7);
      const h = slim * half * Math.sin(Math.PI * (k / 26)) ** 0.45;
      for (const [list, side] of [[a, -1], [b, 1]]) list.push([x - Math.sin(turn) * (v * w * wide + side * h), y + Math.cos(turn) * (v * w * wide + side * h)]);
    }
    ctx.fillStyle = tones[over ? (r(4) < 0.25 ? 0 : r(4) < 0.6 ? 2 : 3) : edge > 0.72 ? 0 : 1];
    ctx.beginPath();
    shape(ctx, a.concat(b.reverse()));
    ctx.fill();
  }
}

// ---- A blade like a ribbon ----

/** A band with two faces through places [x, y, depth] (behind the figure below 0), `u` 0..1 along it. */
function bandOf(points, steps = 240) {
  const at = (i) => points[clamp(i, 0, points.length - 1)];
  const dense = [];
  for (let i = 0; i < points.length - 1; i++)
    for (let k = 0; k < 16; k++) {
      const t = k / 16;
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      dense.push([0, 1, 2].map((j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3)));
    }
  dense.push(points[points.length - 1]);
  const far = [0];
  for (let i = 1; i < dense.length; i++) far.push(far[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const line = [];
  for (let k = 0, i = 0; k <= steps; k++) {
    const to = (far[far.length - 1] * k) / steps;
    while (i < far.length - 2 && far[i + 1] < to) i++;
    const t = clamp((to - far[i]) / (far[i + 1] - far[i] || 1));
    line.push([0, 1, 2].map((j) => lerp(dense[i][j], dense[i + 1][j], t)));
  }
  line.long = far[far.length - 1];
  return line;
}

const STEEL = ["#1b1220", "#3b2a44", "#e8388c", "#ff86c0", "#ffe6f3"];

function ribbon(ctx, points, { w, turns, phase, wave: [high, waves, speed] = [0, 0, 0], window: [from, to] = [0, 1], taper = 0, root = 1, tones = STEEL, side }, f) {
  const line = bandOf(points);
  const n = line.length - 1;
  const seen = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    if (u < from - 1e-6 || u > to + 1e-6) continue;
    const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(n, i + 1)]];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, ny] = [-(b[1] - a[1]) / d, (b[0] - a[0]) / d];
    // The wave starts at the hand and grows on its way to the end.
    const off = high * Math.min(1, u * 1.6) * Math.sin(6.2832 * (u * waves - f * speed));
    const turn = Math.cos(6.2832 * (turns * u) + phase * Math.min(1, u * 4));
    const v = (u - from) / (to - from);
    const point = clamp((1 - v) / Math.min(0.12, (w * 3.2) / Math.max(1, line.long * (to - from)))) ** 0.7;
    const start = from > 0 ? clamp(v / 0.1) ** 0.7 : 1;
    seen.push({ x: line[i][0] + nx * off, y: line[i][1] + ny * off, nx, ny, z: line[i][2], u, v, half: (w / 2) * (1 - taper * u) * lerp(root, 1, smooth(clamp(u / 0.13))) * Math.max(Math.abs(turn) ** 0.4, 0.38) * point * start, slant: 0, face: turn >= 0 });
  }
  // Where it turns over it is folded: the line between its two faces lies aslant, not straight across.
  const gap = line.long / n;
  const reach = Math.max(gap * 3, w * 0.62);
  seen.forEach((p, i) => {
    if (!i || seen[i - 1].face === p.face) return;
    const far = Math.ceil((reach * 2) / gap);
    for (let k = Math.max(0, i - far); k <= Math.min(seen.length - 1, i + far); k++) {
      const more = 1.05 * Math.exp(-((((k - i + 0.5) * gap) / reach) ** 2));
      if (more > Math.abs(seen[k].slant)) seen[k].slant = more;
    }
  });
  for (const p of seen) [p.nx, p.ny] = [p.nx + p.ny * p.slant, p.ny - p.nx * p.slant];
  // Pieces of one face on one side of the figure, each reaching a step into the next.
  const pieces = [];
  seen.forEach((p, i) => {
    const last = pieces[pieces.length - 1];
    const behind = p.z < 0;
    if (last && last.face === p.face && last.behind === behind) last.list.push(p);
    else {
      if (last) last.list.push(p);
      pieces.push({ face: p.face, behind, list: [p] });
    }
  });
  const strip = (list, v0, v1) => list.map((p) => { const v = typeof v0 === "function" ? v0(p) : v0; return [p.x + p.nx * p.half * v, p.y + p.ny * p.half * v]; })
    .concat([...list].reverse().map((p) => { const v = typeof v1 === "function" ? v1(p) : v1; return [p.x + p.nx * p.half * v, p.y + p.ny * p.half * v]; }));
  const mine = pieces.filter((p) => p.behind === (side === "back") && p.list.length > 1);
  // Its rim lies along the two edges only: no line across where it turns over or passes behind the figure.
  for (const [colour, width] of [[tones[4], Math.min(16, w * 0.09 + 1.6)], [tones[0], Math.min(9, w * 0.05 + 0.9)]]) {
    ctx.fillStyle = colour;
    const out = (p) => 1 + (width * Math.min(1, 0.25 + p.half / (w * 0.22))) / Math.max(0.5, p.half);
    for (const { list } of mine) {
      ctx.beginPath();
      shape(ctx, strip(list, (p) => -out(p), out));
      ctx.fill();
    }
  }
  const fill = (points, colour) => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    shape(ctx, points);
    ctx.fill();
  };
  const long = line.long / Math.max(1, w);
  for (const { face, list } of mine) {
    if (face) {
      fill(strip(list, -1, 1), tones[0]);
      const shine = list.filter((p) => Math.sin(p.u * long * 0.55 - f * 0.5) > 0.55);
      if (shine.length > 1 && shine[shine.length - 1].u - shine[0].u < shine.length / n + 0.02) {
        const glow = (p) => 0.34 * Math.sqrt(clamp((Math.sin(p.u * long * 0.55 - f * 0.5) - 0.55) / 0.45));
        fill(strip(shine, (p) => -0.45 - glow(p), (p) => -0.45 + glow(p)), tones[1]);
      }
      // The edge like small waves.
      const edge = (p) => 0.18 + 0.2 * Math.sin(p.u * long * 1.5) + 0.07 * Math.sin(p.u * long * 3.7);
      fill(strip(list, edge, 1), tones[2]);
      fill(strip(list, (p) => 0.36 + edge(p) * 0.7, 1), tones[3]);
      fill(strip(list, 0.84, 1), tones[4]);
    } else {
      fill(strip(list, -1, 1), tones[2]);
      fill(strip(list, -0.7, 0.35), tones[3]);
      fill(strip(list, -0.5, -0.2), tones[4]);
    }
    const tip = list.filter((p) => p.v > 1 - Math.min(0.14, (w * 5) / Math.max(1, line.long * (to - from))));
    if (tip.length > 1) {
      // The point is lighter; the light starts as a wedge.
      const wedge = (p) => clamp((p.v - tip[0].v) / Math.max(1e-3, 1 - tip[0].v) * 2.2);
      fill(strip(tip, (p) => 0.5 - 1.5 * wedge(p), (p) => 0.5 + 0.5 * wedge(p)), tones[3]);
      fill(strip(tip, (p) => 0.5 - 0.4 * wedge(p), (p) => 0.5 + 0.4 * wedge(p)), tones[4]);
    }
  }
}

const FLAT = { rim: "#8a7596", ink: "#2a2032", back: "#231a2c", flame: "#cf2c74", edge: "#ee7bae", pale: "#ffc4dc", mark: "#fff6fb" };

/**
 * A flat blade or band with one picture on it from the hilt to the end: a dark back and an edge like flames, the same whether it is
 * hard or soft. It keeps its width and only its end is pointed: `soft` 0 cut aslant like a sword, 1 like a ribbon. Where it turns over
 * it is narrow and the edge comes out on the other side. Where it crosses itself the part nearer the hand is on top.
 */
function flatBand(ctx, points, { w, turns = 0, phase = 0, soft = 0, wide = 1, flip = 1, line = 1.6, rim = 0, letters = "", tones = FLAT, side }) {
  const long = points.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) : 0), 0);
  if (long < 1) return;
  const band = bandOf(points, Math.round(clamp(long / 2.5, 60, 900)));
  const n = band.length - 1;
  const period = w * 2.1;
  const all = band.map(([x, y, z], i) => {
    const [a, b] = [band[Math.max(0, i - 1)], band[Math.min(n, i + 1)]];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const s = (band.long * i) / n;
    const left = band.long - s;
    const turn = Math.cos(6.2832 * turns * (i / n) + phase * Math.min(1, s / 160));
    const half = (w / 2) * lerp(1, wide, smooth(clamp(s / 150))) * flip * (Math.abs(turn) < 0.16 ? (turn < 0 ? -0.16 : 0.16) : turn);
    const slim = clamp(left / (w * 4.5)) ** 0.75;
    const cut = lerp(-1, 1, clamp(left / (w * 1.5)) ** 0.6);
    // One tongue of the flame after another, none as long as the one before.
    const at = s / period + 0.32 * Math.sin((s / period) * 1.7);
    const q = at - Math.floor(at);
    const tongue = (q < 0.72 ? smooth(q / 0.72) ** 1.6 : 1 - smooth((q - 0.72) / 0.28)) * (0.65 + 0.35 * noise(5, Math.floor(at)));
    return { x, y, z, s, turn, half, nx: -(b[1] - a[1]) / d, ny: (b[0] - a[0]) / d, from: lerp(-1, -slim, soft), to: lerp(cut, slim, soft), flame: 0.22 - 0.5 * tongue };
  });
  const place = (p, v, more = 0) => {
    const off = p.half * clamp(v, p.from, p.to) + more;
    return [p.x + p.nx * off, p.y + p.ny * off];
  };
  const strip = (list, a, b, more, colour) => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    shape(ctx, list.map((p) => place(p, a(p), -more)).concat([...list].reverse().map((p) => place(p, b(p), more))));
    ctx.fill();
  };
  const each = Math.max(6, Math.round((w * 1.4 * n) / band.long));
  for (let i = Math.floor((n - 1) / each) * each; i >= 0; i -= each) {
    const list = all.slice(i, i + each + 2);
    if (list.length < 2 || list[0].z < 0 !== (side === "back")) continue;
    if (rim) {
      // Along its dark back only, so that it is seen on a dark picture.
      ctx.fillStyle = tones.rim;
      ctx.beginPath();
      shape(ctx, list.map((p) => place(p, -1, -Math.sign(p.half) * (line + rim))).concat([...list].reverse().map((p) => place(p, 0))));
      ctx.fill();
    }
    // Its outline does not cross over where it turns.
    strip(list, (p) => -Math.sign(p.half), (p) => Math.sign(p.half), line, tones.ink);
    strip(list, () => -1, () => 1, 0, tones.back);
    strip(list, (p) => p.flame, () => 1, 0, tones.flame);
    strip(list, (p) => Math.max(0.42, p.flame * 0.5 + 0.5), () => 1, 0, tones.edge);
    strip(list, () => 0.82, () => 1, 0, tones.pale);
  }
  if (side === "back") return;
  const size = w * 0.6;
  [...letters].forEach((letter, k) => {
    const p = all[Math.round(((w * 0.7 + (letters.length - 1 - k + 0.5) * size * 1.12) / band.long) * n)];
    if (!p || p.turn < 0.7) return;
    const [x, y] = place(p, -0.3);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(-p.nx, p.ny) + Math.PI / 2);
    ctx.font = `600 ${size}px serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = tones.mark;
    ctx.fillText(letter, 0, 0);
    ctx.restore();
  });
}

/**
 * A long thin blade that only shines where it moves and bends: `heat` 0..1 how bright the running end is.
 * Under it lies a thin deep line, so that it is seen on a light picture too.
 */
function thread(ctx, points, { w, window: [from, to], turns, phase, heat, tones = ["#5c0f3c", "#e23a8e", "#ff9ccd", "#fff4fa"], side }, f) {
  if (to - from < 1e-3) return;
  const line = bandOf(points, 900);
  const n = line.length - 1;
  const seen = [];
  for (let i = Math.floor(from * n); i <= Math.min(n, Math.ceil(to * n)); i++) {
    const [a, b] = [line[Math.max(0, i - 4)], line[Math.min(n, i + 4)]];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const u = i / n;
    const v = clamp((u - from) / (to - from));
    const left = (to - u) * line.long;
    const turn = Math.abs(Math.cos(6.2832 * turns * u + phase));
    // Bright at the running end and where it bends round.
    const bend = Math.abs(Math.atan2(b[1] - line[i][1], b[0] - line[i][0]) - Math.atan2(line[i][1] - a[1], line[i][0] - a[0]));
    const bright = heat * Math.max(Math.exp(-((left / 190) ** 2)), clamp((Math.min(bend, 6.2832 - bend) * 60) / line.long * n / 60 - 0.35) * 0.9);
    const ends = clamp(left / 60) ** 0.6 * clamp((v * (to - from) * line.long) / 90) ** 0.6;
    seen.push({ x: line[i][0], y: line[i][1], nx: -(b[1] - a[1]) / d, ny: (b[0] - a[0]) / d, z: line[i][2], half: (w / 2) * (0.4 + 0.6 * turn) * (0.75 + 0.45 * bright) * ends, bright, ends });
  }
  const pieces = [];
  for (const p of seen) {
    const last = pieces[pieces.length - 1];
    if (last && last.behind === p.z < 0) last.list.push(p);
    else {
      if (last) last.list.push(p);
      pieces.push({ behind: p.z < 0, list: [p] });
    }
  }
  const mine = pieces.filter((p) => p.behind === (side === "back") && p.list.length > 1);
  const strip = (list, half, colour, alpha = 1) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = colour;
    ctx.beginPath();
    shape(ctx, [...list.map((p) => [p.x + p.nx * half(p), p.y + p.ny * half(p)]), ...[...list].reverse().map((p) => [p.x - p.nx * half(p), p.y - p.ny * half(p)])]);
    ctx.fill();
  };
  for (const [far, alpha] of [[13, 0.07], [8, 0.1], [4.5, 0.16]]) for (const { list } of mine) strip(list, (p) => (p.half + far * (0.5 + p.bright)) * p.ends, tones[1], alpha);
  for (const { list } of mine) strip(list, (p) => p.half + 1.3 * p.ends, tones[0]);
  for (const { list } of mine) strip(list, (p) => p.half, tones[1]);
  for (const { list } of mine) strip(list, (p) => p.half * 0.45 * Math.max(0.35, clamp(p.bright * 2)), tones[2]);
  for (const { list } of mine) strip(list, (p) => p.half * 0.95 * clamp((p.bright - 0.25) / 0.5), tones[3]);
  ctx.globalAlpha = 1;
}

/** What one swing leaves: a thin crescent of light, white inside, deep along its rim, `glow` how far it shines. Takes what `stroke` takes. */
export function light(ctx, { line, w, glow = 1, tones = ["#8e0f55", "#f8419c", "#ffb3d9", "#ffffff"] }, { grown = 1, tail = 0, gone = 0 }) {
  if (grown <= tail || gone >= 1) return;
  const n = 60;
  const lens = (k, more, colour, alpha) => {
    const [a, b] = [[], []];
    for (let i = 0; i <= n; i++) {
      const at = lerp(tail, grown, i / n) * (line.length - 1);
      const j = Math.min(Math.floor(at), line.length - 2);
      const [x, y, turn] = [lerp(line[j][0], line[j + 1][0], at - j), lerp(line[j][1], line[j + 1][1], at - j), line[j][2]];
      const swell = Math.sin(Math.PI * (i / n) ** 1.5) ** 0.9;
      const half = ((w / 2) * k + more) * swell * (1 - gone) ** 1.3;
      a.push([x - Math.sin(turn) * half, y + Math.cos(turn) * half]);
      b.push([x + Math.sin(turn) * half, y - Math.cos(turn) * half]);
    }
    ctx.globalAlpha = alpha * (1 - gone * 0.4);
    ctx.fillStyle = colour;
    ctx.beginPath();
    shape(ctx, a.concat(b.reverse()));
    ctx.fill();
  };
  for (const [far, alpha] of [[34, 0.06], [24, 0.09], [15, 0.14], [8, 0.22]]) if (glow) lens(1, far * glow, tones[1], alpha);
  lens(1, 2.5, tones[0], 0.9);
  lens(1, 0, tones[1], 1);
  lens(0.72, 0, tones[2], 1);
  lens(0.46, 0, tones[3], 1);
  ctx.globalAlpha = 1;
}

/** Thin light clear enough to see through: `list` of places [x, y, nx, ny, half]; its broad part lets `clear` of itself be seen. */
function clearBand(ctx, list, tones, clear) {
  const strip = (a, b, more, colour, alpha) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = colour;
    ctx.beginPath();
    shape(ctx, list.map((p) => [p.x + p.nx * (p.half * a), p.y + p.ny * (p.half * a)]).concat([...list].reverse().map((p) => [p.x + p.nx * (p.half * b + more), p.y + p.ny * (p.half * b + more)])));
    ctx.fill();
  };
  strip(-1, -0.88, 0, tones[0], 0.86);
  strip(0.88, 1, 0, tones[0], 0.86);
  strip(-0.88, 0.88, 0, tones[1], clear);
  strip(-0.5, 0.36, 0, tones[2], clear);
  strip(-0.24, 0.06, 0.8, tones[3], 0.94);
  // One or two loose lines beside it.
  strip(1.35, 1.43, 0.4, tones[1], 0.7);
  strip(-1.6, -1.53, 0.4, tones[1], 0.6);
  ctx.globalAlpha = 1;
}

/** The line a quick point leaves across the view: long, thin, pointed at both ends. Takes what `stroke` takes. */
export function ray(ctx, { line, w, tones = ["#c21f70", "#f55aa6", "#ffc6e0", "#fff6fb"], clear = 0.68 }, { grown = 1, tail = 0 }) {
  if (grown - tail < 0.02) return;
  const n = 80;
  const list = Array.from({ length: n + 1 }, (_, i) => {
    const at = lerp(tail, grown, i / n) * (line.length - 1);
    const j = Math.min(Math.floor(at), line.length - 2);
    const [x, y, turn] = [lerp(line[j][0], line[j + 1][0], at - j), lerp(line[j][1], line[j + 1][1], at - j), line[j][2]];
    return { x, y, nx: -Math.sin(turn), ny: Math.cos(turn), half: (w / 2) * clamp((grown - tail) / 0.5) ** 0.8 * Math.sin((Math.PI * i) / n) ** 1.5 };
  });
  clearBand(ctx, list, tones, clear);
}

// ---- Small things that fly ----

function winged(ctx, tones) {
  const wing = (k, colour, rim) => {
    ctx.beginPath();
    ctx.moveTo(0, 0.05);
    ctx.bezierCurveTo(0.1 * k, -0.7 * k, 0.7 * k, -1.02 * k, 1 * k, -0.68 * k);
    ctx.bezierCurveTo(1.05 * k, -0.3 * k, 0.72 * k, -0.02, 0.34 * k, 0.06);
    ctx.bezierCurveTo(0.8 * k, 0.12 * k, 0.76 * k, 0.6 * k, 0.56 * k, 0.72 * k);
    ctx.lineTo(0.5 * k, 0.98 * k);
    ctx.lineTo(0.4 * k, 0.74 * k);
    ctx.bezierCurveTo(0.2 * k, 0.7 * k, 0.06, 0.42 * k, 0, 0.05);
    if (rim) {
      ctx.strokeStyle = tones[0];
      ctx.lineWidth = 0.12;
      ctx.stroke();
    }
    ctx.fillStyle = colour;
    ctx.fill();
  };
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side, 1);
    wing(1, tones[1], true);
    ctx.translate(0.07, 0);
    wing(0.8, tones[2]);
    ctx.translate(0.05, 0);
    wing(0.46, tones[3]);
    ctx.fillStyle = tones[3];
    for (const [x, y, r] of [[0.8, -0.72, 0.06], [0.88, -0.5, 0.05], [0.55, 0.62, 0.05]]) {
      ctx.beginPath();
      ctx.arc(x - 0.12, y, r, 0, 7);
      ctx.fill();
    }
    ctx.restore();
  }
}

function petal(ctx, tones) {
  const one = (k) => {
    ctx.beginPath();
    ctx.moveTo(0, 0.8 * k);
    ctx.bezierCurveTo(-0.95 * k, 0.25 * k, -0.7 * k, -0.75 * k, -0.16 * k, -0.8 * k);
    ctx.lineTo(0, -0.56 * k);
    ctx.lineTo(0.16 * k, -0.8 * k);
    ctx.bezierCurveTo(0.7 * k, -0.75 * k, 0.95 * k, 0.25 * k, 0, 0.8 * k);
  };
  one(1);
  ctx.strokeStyle = tones[0];
  ctx.lineWidth = 0.16;
  ctx.stroke();
  ctx.fillStyle = tones[1];
  ctx.fill();
  one(0.8);
  ctx.fillStyle = tones[2];
  ctx.fill();
  one(0.4);
  ctx.fillStyle = tones[3];
  ctx.fill();
}

function shard(ctx, tones) {
  ctx.beginPath();
  ctx.moveTo(-0.9, 0.12);
  ctx.lineTo(-0.1, -0.3);
  ctx.lineTo(1, -0.05);
  ctx.lineTo(0.1, 0.28);
  ctx.closePath();
  ctx.strokeStyle = tones[0];
  ctx.lineWidth = 0.2;
  ctx.stroke();
  ctx.fillStyle = tones[3];
  ctx.fill();
}

/** A lick of flame torn off, its thin end trailing. */
function flame(ctx, tones) {
  const one = (k, x) => {
    ctx.beginPath();
    ctx.moveTo(1.1 * k + x, 0);
    ctx.bezierCurveTo(0.8 * k + x, -0.62 * k, 0.1 * k + x, -0.6 * k, -0.35 * k + x, -0.24 * k);
    ctx.lineTo(-1.05 * k + x, -0.42 * k);
    ctx.lineTo(-0.62 * k + x, 0.02 * k);
    ctx.lineTo(-1.1 * k + x, 0.34 * k);
    ctx.bezierCurveTo(-0.3 * k + x, 0.3 * k, 0.4 * k + x, 0.74 * k, 1.1 * k + x, 0);
  };
  one(1, 0);
  ctx.fillStyle = tones[1];
  ctx.fill();
  one(0.68, 0.12);
  ctx.fillStyle = tones[2];
  ctx.fill();
  one(0.4, 0.24);
  ctx.fillStyle = tones[3];
  ctx.fill();
}

const FLYING = { butterfly: winged, petal, shard, flame };

// ---- An arm that swings a blade ----

/** Leaning about the feet: how a place on her moves. `lean` [[picture, sideways for each unit above the feet, height]]. */
const leaning = (data, f) => {
  if (!data.lean) return null;
  const [k, tall = 1] = track(data.lean.keys, f);
  const low = data.lean.feet;
  return [1, 0, -k * tall, tall, k * low * tall, low * (1 - tall)];
};
const through = (m, [x, y]) => (m ? [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] : [x, y]);
const RAD = Math.PI / 180;
/** Between two keys always at one speed. */
const straight = (keys, f) => {
  const i = clamp(keys.findIndex(([t]) => t > f), 0, keys.length - 1) || (f < keys[0][0] ? 1 : keys.length - 1);
  const [a, b] = [keys[i - 1], keys[i]];
  return lerp(a[1], b[1], clamp((f - a[0]) / (b[0] - a[0])));
};
/** Keys that may jump: straight from one picture to the next, so that a swing is as sudden as it is written. */
const sharp = (keys, f) => {
  const i = keys.findIndex(([t]) => t > f);
  if (i < 1) return (i ? keys[keys.length - 1] : keys[0]).slice(1);
  const [a, b] = [keys[i - 1], keys[i]];
  const t = (f - a[0]) / (b[0] - a[0]);
  return a.slice(1).map((v, k) => lerp(v, b[k + 1], b[0] - a[0] > 2 ? smooth(t) : t));
};

/** Acting changes only every few pictures where it is slow: `poses` [[from, pictures], ...]. */
const posed = (data, f) => {
  const now = data.poses?.findLast(([from]) => f >= from);
  return now && now[1] > 1 ? now[0] + Math.floor((f - now[0]) / now[1] + 1e-6) * now[1] : f;
};

/** Where the arm is: `turn` and `wrist` in degrees, the guard of the sword and the way the blade leaves it (on her, before she leans). */
export function armAt(arm, f) {
  const [turn, wrist] = sharp(arm.keys, f);
  const [c, s] = [Math.cos(turn * RAD), Math.sin(turn * RAD)];
  const spin = ([x, y]) => [arm.shoulder[0] + c * (x - arm.shoulder[0]) - s * (y - arm.shoulder[1]), arm.shoulder[1] + s * (x - arm.shoulder[0]) + c * (y - arm.shoulder[1])];
  const fist = spin(arm.fist);
  const way = (arm.blade + wrist + turn) * RAD;
  return { turn, wrist, fist, way, guard: [fist[0] + Math.cos(way) * arm.grip, fist[1] + Math.sin(way) * arm.grip] };
}

/**
 * The ribbon of that arm as a chain whose root is held: each link turns after the one before it, so what the hand does runs
 * along it to the end. `drive` [[picture, degrees]] the way it leaves the hilt; `lag` how many pictures the end is behind,
 * `fall` how much its end hangs, `curl` [[picture, degrees]] how far it is rolled of itself,
 * `sway` [[picture, degrees, waves]] waves that go from the hand to the end (`flow` of them in a picture),
 * `soft` [[picture, 0..1]] how much of it, from the hand on, is a ribbon already: the rest is a straight blade,
 * `bow` how many degrees that is bent from the hilt to its end. `form` `{ path, held: [[picture, 0..1]] }` a way it lies along from the
 * hand on, and how much it does. `stem` how far it leaves the hilt straight (else `stiff`, in links).
 * `wrap` `{ paths: { name: [[x, y, behind her below 0], ...] }, keys: [[picture, name, how much of it from the hand on], ...], held, pulse: [[from, to, how high]] }`
 * whole lines about her which it goes along and changes between, always one line from the hand; a pulse is a wave that runs to its end. Places are on the ground she stands on (leaning is in it). Always worked out from the
 * beginning in the same steps, so any picture can be asked for.
 */
export function whip(data, w) {
  const arm = data.arms[w.arm];
  const [first, last] = [Math.floor(w.at[0]), Math.ceil(w.at[1])];
  const count = w.links ?? 44;
  const steps = 24;
  const kept = 12;
  const stiff = w.stiff ?? 8;
  const root = (f) => sharp(w.drive, f)[0] * RAD;
  const curl = (f) => (w.curl ? (track(w.curl, f)[0] * RAD) / (count - 1) : 0);
  const angles = Array.from({ length: count }, (_, i) => root(first) + i * curl(first));
  // The way of its form by how far it is from the hand, without a jump where it goes round.
  const formed = w.form && bandOf(w.form.path, 160);
  const turned = [];
  for (let i = 0; formed && i < formed.length - 1; i++) {
    const a = Math.atan2(formed[i + 1][1] - formed[i][1], formed[i + 1][0] - formed[i][0]);
    turned.push(i ? turned[i - 1] + Math.atan2(Math.sin(a - turned[i - 1]), Math.cos(a - turned[i - 1])) : a);
  }
  const ways = Object.fromEntries(Object.entries(w.wrap?.paths ?? {}).map(([name, path]) => [name, bandOf(path.map(([x, y, z = 1]) => [x, y, z]), 200)]));
  const on = (line, u) => {
    const x = clamp(u) * (line.length - 1);
    const i = Math.min(Math.floor(x), line.length - 2);
    return line[i].map((v, k) => lerp(v, line[i + 1][k], x - i));
  };
  /** The line about her at `f` from `hand`, which it leaves the way the hilt points. */
  const wrapped = (f, hand, way) => {
    const { keys, pulse = [], sway: [high, waves, flow] = [0, 1, 0] } = w.wrap;
    const i = clamp(keys.findIndex(([t]) => t > f) < 0 ? keys.length : keys.findIndex(([t]) => t > f), 1, keys.length - 1);
    const [[f0, a, part0], [f1, b, part1]] = [keys[i - 1], keys[i]];
    const t = clamp((f - f0) / (f1 - f0));
    const at = (u) => {
      if (a === b) return on(ways[a], u * lerp(part0, part1, t));
      const [p, q] = [on(ways[a], u * part0), on(ways[b], u * part1)];
      return p.map((v, k) => lerp(v, q[k], smooth(t)));
    };
    const [sx, sy] = at(0);
    const list = Array.from({ length: count }, (_, k) => at(k / (count - 1)));
    const line = list.map(([x, y, z], k) => {
      const u = k / (count - 1);
      const [p, q] = [list[Math.max(0, k - 1)], list[Math.min(count - 1, k + 1)]];
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      let off = high * smooth(clamp(u * 3)) * Math.sin(6.2832 * (u * waves - f * flow));
      for (const [from, to, far] of pulse) {
        const run = ((f - from) / (to - from)) * 1.2 - 0.1;
        if (run > -0.1 && run < 1.1) off += far * Math.exp(-(((u - run) / 0.055) ** 2)) * Math.cos((u - run) * 26) * smooth(clamp(u * 8));
      }
      const near = (1 - u) ** 2;
      return [x + (hand[0] - sx) * near - ((q[1] - p[1]) / d) * off, y + (hand[1] - sy) * near + ((q[0] - p[0]) / d) * off, z];
    });
    let gone = 0;
    return line.map((p, k) => {
      if (k) gone += Math.hypot(p[0] - line[k - 1][0], p[1] - line[k - 1][1]);
      const t = smooth(clamp((gone - 24) / 90));
      return [lerp(hand[0] + Math.cos(way) * gone, p[0], t), lerp(hand[1] + Math.sin(way) * gone, p[1], t), p[2]];
    });
  };
  const place = (f) => {
    const { guard, way } = armAt(arm, f);
    const about = w.wrap ? track(w.wrap.held, f)[0] : 0;
    if (about >= 1) return wrapped(f, through(leaning(data, f), guard), way);
    const link = track(w.long, f)[0] / (count - 1);
    const points = [through(leaning(data, f), guard)];
    const loose = w.soft ? track(w.soft, f)[0] * (count - 1) : count;
    const [high, waves] = w.sway ? track(w.sway, f) : [0, 0];
    const held = formed ? track(w.form.held, f)[0] : 0;
    const round = formed ? Math.round((way - turned[0]) / 6.283185307) * 6.283185307 : 0;
    const bow = w.bow ? track(w.bow, f)[0] * RAD : 0;
    for (let i = 1; i < count; i++) {
      const at = Math.min(i, loose);
      const u = at / (count - 1);
      let own = lerp(angles[Math.floor(at)], angles[Math.min(count - 1, Math.ceil(at))], at % 1);
      if (held > 0) own = lerp(own, turned[Math.min(turned.length - 1, Math.round(((at * link) / formed.long) * turned.length))] + round, held);
      own += high * RAD * smooth(clamp(u * 2.2)) * Math.sin(6.2832 * (u * waves - f * (w.flow ?? 0.05)));
      // Out of the hilt the way that points, then its own.
      const a = lerp(way, own, smooth(clamp(w.stem === undefined ? (at - 1) / stiff : (at * link - w.stem) / (w.stem * 1.5)))) + bow * (i / (count - 1));
      const [x, y] = points[i - 1];
      points.push([x + Math.cos(a) * link, y + Math.sin(a) * link]);
    }
    if (about > 0) {
      const to = wrapped(f, points[0], way);
      return points.map((p, i) => [lerp(p[0], to[i][0], about), lerp(p[1], to[i][1], about), to[i][2]]);
    }
    return points;
  };
  const all = [place(first)];
  for (let s = 1; s <= (last - first) * steps; s++) {
    const t = first + s / steps;
    const pull = Math.min(0.9, count / track(w.lag, t)[0] / steps);
    const fall = track(w.fall ?? [[0, 0]], t)[0] / steps;
    const roll = curl(t);
    angles[0] = root(t);
    for (let i = count - 1; i > 0; i--) {
      const u = i / (count - 1);
      const drift = ((w.gust ?? 0.02) * u * Math.sin(t * 0.21 + u * 5)) / steps;
      angles[i] += (angles[i - 1] + roll - angles[i]) * pull + fall * u * u * Math.cos(angles[i]) + drift;
    }
    if (s % (steps / kept) === 0) all.push(place(t));
  }
  return { first, at: (f) => {
    const x = clamp((f - first) * kept, 0, all.length - 1);
    const i = Math.min(Math.floor(x), all.length - 2);
    return all[i].map((p, k) => p.map((v, n) => lerp(v, all[i + 1][k][n] ?? v, x - i)));
  } };
}

const chains = new WeakMap();
const chainOf = (data, e) => {
  if (!chains.has(e)) chains.set(e, whip(data, e));
  return chains.get(e);
};

/** Works out beforehand what would hold up a picture in the middle of the move. */
export function prepare(data) {
  for (const e of data.play ?? []) if (e.k === "whip") chainOf(data, e);
}

/**
 * How long after the app's message the engine shows what it says, and how many times the page is drawn until then; how long a
 * cover waits for one that does not come.
 */
const SETTLE_MS = 30;
const SETTLE_TICKS = 2;
/** While a camera is followed it comes by way of the page that follows it. */
const CAMERA_SETTLE_MS = 90;
const WAIT_MS = 400;

/**
 * Her drawing changes only behind a picture that hides it, however slowly pictures are drawn. `covers`
 * `[{ from, to, swap }]` in their order: the pictures that hide the change, and the one at which the app sends it (left out
 * where only the scene itself changes). Asked with the picture that is due, says which to draw: a cover passed over comes first,
 * and stays until the change has arrived. `heard(swap)` `{ at, ticks, camera }`: when that was (ms) and how often the page was drawn since, or null. `early`: it has arrived too soon, she is
 * still to be shown as she was; `soon`: that may come.
 */
export function createCover(covers = []) {
  let i = 0;
  let since = null;
  return (f, now, heard) => {
    for (; i < covers.length; i++, since = null) {
      const { from, to, swap } = covers[i];
      const came = swap === undefined ? { at: -Infinity, ticks: Infinity } : heard(swap);
      if (f < from) return { f, early: swap !== undefined && came !== null, soon: swap !== undefined && f > from - 12 };
      if (since !== null && f >= to && ((came && now - came.at >= (came.camera ? CAMERA_SETTLE_MS : SETTLE_MS) && came.ticks >= SETTLE_TICKS) || now - since > WAIT_MS)) continue;
      since ??= now;
      return { f: f < to ? f : (from + to) / 2, early: false };
    }
    return { f, early: false };
  };
}

/** Drawn once at a good size, then only placed. */
function sprite(cache, make, kind, tones) {
  const key = kind + tones;
  if (!cache.has(key)) {
    const canvas = make(160, 160);
    const ctx = canvas.getContext("2d");
    ctx.translate(80, 80);
    ctx.scale(66, 66);
    FLYING[kind](ctx, tones);
    cache.set(key, canvas);
  }
  return cache.get(key);
}

// ---- The scene ----

/**
 * `images`: the pack's pictures by name; `makeCanvas(w, h)`. `draw(ctx, f, { width, height, live })` draws picture `f`
 * (at 24 a second) into a context of that size; `live` is the engine's canvas as it is now, `props` which parts are switched on.
 */
export function createScene(data, images, makeCanvas) {
  const sprites = new Map();
  const lines = new Map();
  const layers = {};
  const silhouettes = new Map();
  const curved = (e) => {
    if (!lines.has(e)) lines.set(e, curve(e.path));
    return lines.get(e);
  };
  const layer = (name, w, h) => {
    const c = (layers[name] ??= makeCanvas(w, h));
    if (c.width !== w || c.height !== h) [c.width, c.height] = [w, h];
    const ctx = (c.ctx ??= c.getContext("2d"));
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    return ctx;
  };

  /** Between two pictures nothing of the effects moves: `still` [from, to], or a list of those. */
  const stills = !data.still ? [] : Array.isArray(data.still[0]) ? data.still : [data.still];
  /** `time` [[picture, time of the scene], ...]: slower and quicker for everything of the scene; the engine's figure keeps her own. */
  const effectTime = (f) => data.time ? straight(data.time, f) : f - stills.reduce((all, [from, to]) => all + clamp(f - from, 0, to - from), 0);
  /** Where the figure is drawn, to start butterflies from. */
  const outline = (e, canvas) => {
    if (!silhouettes.has(e)) {
      const [w, h] = [48, 64];
      const small = makeCanvas(w, h);
      const ctx = small.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(canvas, 0, 0, w, h);
      const { data: pixels } = ctx.getImageData(0, 0, w, h);
      const places = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (pixels[(y * w + x) * 4 + 3] > 100) places.push([x / w - 0.5, y / h - 0.5]);
      silhouettes.set(e, places);
    }
    return silhouettes.get(e);
  };

  /** One of the pack's pictures as a flat shape. */
  const shadow = (name, colour) => {
    const key = `${name} ${colour}`;
    if (!sprites.has(key)) {
      const c = makeCanvas(images[name].width, images[name].height);
      const ctx = c.getContext("2d");
      ctx.drawImage(images[name], 0, 0);
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, c.width, c.height);
      sprites.set(key, c);
    }
    return sprites.get(key);
  };

  /** One of the pack's pictures without its colours, as if inked. */
  const inked = (name) => {
    const key = `${name} inked`;
    if (!sprites.has(key)) {
      const c = makeCanvas(images[name].width, images[name].height);
      const ctx = c.getContext("2d");
      ctx.filter = "grayscale(1) contrast(1.18) brightness(.97)";
      ctx.drawImage(images[name], 0, 0);
      sprites.set(key, c);
    }
    return sprites.get(key);
  };

  const kinds = {
    /**
     * A blot of a broad brush, ragged at every end and always inside the view, so that no straight edge shows on a transparent picture.
     * `size` [[picture, part of the view across, height]], `tones` [its rim, itself, dry streaks in it].
     */
    ink(ctx, e, f, view) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const [across, high] = track(e.size, f);
      if (across < 0.01 || high < 1) return;
      const [rim, body, dry] = e.tones ?? ["#d8d4e0", "#0a090d", "#3a3742"];
      const a = ((e.tilt ?? -9) * Math.PI) / 180;
      const [cx, cy] = [e.x ?? 0, e.y ?? 0];
      const reach = (view.w / 2 - 12) * across;
      const rows = 19;
      const seed = e.seed ?? 4;
      const row = (v, l, r, thick) => {
        const q = [];
        const at = (u, w) => [clamp(cx + Math.cos(a) * u - Math.sin(a) * w, 10 - view.w / 2, view.w / 2 - 10), clamp(cy + Math.sin(a) * u + Math.cos(a) * w, -488, 488)];
        for (let k = 0; k <= 14; k++) q.push(at(lerp(l, r, k / 14), v - thick * (k % 14 ? 1 : 0.1) + wave(seed + v, k * 1.1) * 4));
        for (let k = 14; k >= 0; k--) q.push(at(lerp(l, r, k / 14), v + thick * (k % 14 ? 1 : 0.1) + wave(seed + v + 9, k * 1.1) * 4));
        return q;
      };
      const all = new view.Path();
      for (let i = 0; i < rows; i++) {
        const v = ((i + 0.5) / rows - 0.5) * 2;
        const round = Math.sqrt(1 - Math.abs(v) ** 2.6 * 0.8);
        const [l, r] = [1, 2].map((k) => reach * round * (1 - 0.24 * noise(seed, i, k)));
        shape(all, row((v * high) / 2, -l, r, (high / rows) * 0.72));
      }
      ctx.lineJoin = "round";
      ctx.strokeStyle = rim;
      ctx.lineWidth = 9;
      ctx.stroke(all);
      ctx.fillStyle = body;
      ctx.fill(all);
      if (!dry) return;
      ctx.fillStyle = dry;
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const [v, m, long] = [(noise(seed, i, 5) - 0.5) * high * 0.88, (noise(seed, i, 6) - 0.5) * reach, reach * (0.15 + 0.3 * noise(seed, i, 7))];
        shape(ctx, row(v, m - long, m + long, 0.8 + 2.4 * noise(seed, i, 8) ** 2));
      }
      ctx.fill();
    },
    card(ctx, e, f) {
      const { image, w, h, k = 1, ...marks } = { ...data.images[e.card], image: images[e.card] };
      if (!image) return;
      const t = span(f, e.at[0], Math.max(e.at[0] + 1, e.at[1] - 1));
      const [x, y] = e.to ? [lerp(e.x, e.to[0], rush(t)), lerp(e.y, e.to[1], rush(t))] : [e.x, e.y];
      const [ax, ay] = marks[e.by ?? "pel"] ?? [w / 2, h / 2];
      const scale = (e.scale * (1 + (e.grow ?? 0) * t)) / k;
      const place = (dx, dy, alpha) => {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(x + dx, y + dy);
        ctx.scale(e.flip ? -scale : scale, scale);
        ctx.rotate(((e.turn ?? 0) * Math.PI) / 180);
        ctx.drawImage(e.dark ? shadow(e.card, e.dark) : image, -ax, -ay);
        ctx.restore();
      };
      place(0, 0, 1);
    },
    stroke(ctx, e, f, view) {
      const end = e.until ?? 1e9;
      if (f < e.at || f >= end) return;
      const broken = e.burst ?? 1e9;
      const lit = e.lit && f >= e.lit ? 1 : 0;
      const old = e.old ? smooth(span(f, e.old, e.old + 5)) * (lit ? 0.45 : 1) : 0;
      const target = old ? layer("old", view.width, view.height) : ctx;
      if (old) target.setTransform(...view.unit);
      (e.look === "trail" ? trail : e.look === "light" ? light : e.look === "streaks" ? streaks : e.look === "ray" ? ray : stroke)(target, { line: curved(e), w: e.w, flip: e.flip, tones: e.tones ?? (e.look ? undefined : data.tones), seed: e.seed ?? e.at, rim: e.rim, glow: e.glow, clear: e.clear }, {
        grown: clamp((f - e.at + 1) / (e.grow ?? 2)), tail: e.fade ? span(f, e.fades ?? e.at + (e.grow ?? 2), e.fade) * 0.98 : 0.45 * old,
        gone: f >= broken ? clamp((f - broken + 1) / (e.breaks ?? 6)) : 0, lit, old, step: Math.floor((f - e.at) / 2) });
      if (old) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1 - 0.5 * old;
        ctx.drawImage(target.canvas, 0, 0);
        ctx.restore();
      }
    },
    /** `clear` [x, y, how far around] or ["face", how far around]: kept free. `from`: "figure" (where she is drawn), or [x, y, how far around]; `path`: swept along behind what goes that way. */
    swarm(ctx, e, f, view) {
      if (f < e.at || f >= e.until) return;
      const image = sprite(sprites, makeCanvas, e.what ?? "butterfly", e.tones ?? data.tones);
      const places = e.from === "figure" ? outline(e, view.figure) : null;
      const end = e.until - 2.5;
      for (let i = 0; i < e.count; i++) {
        const r = (k) => noise(e.seed ?? e.at, i, k);
        const along = e.path && curved(e)[Math.floor(r(1) * STEPS)];
        const born = e.at + r(1) * (e.over ?? 1);
        const age = f - born;
        const life = lerp(...(e.life ?? [200, 200]), r(2));
        if (age < 0 || age > life) continue;
        let [x, y] = places ? places[Math.floor(r(3) * places.length)] ?? [0, 0] : [0, 0];
        if (along) [x, y] = [along[0] + (r(3) - 0.5) * 90, along[1] + (r(4) - 0.5) * 90];
        else if (places) [x, y] = [x * view.w, y * 1000];
        else [x, y] = [e.from[0] + Math.cos(r(3) * 6.283) * e.from[2] * r(4), e.from[1] + Math.sin(r(3) * 6.283) * e.from[2] * r(4)];
        const angle = along ? along[2] + (r(5) - 0.5) * 1.3 : e.aim ? ((e.aim[0] + (r(5) - 0.5) * 2 * e.aim[1]) * Math.PI) / 180 : r(5) * 6.283;
        const far = lerp(...e.out, r(6) ** 1.4);
        // Thrown out fast, then only drifting.
        const go = e.gather ? -(1 - out(clamp(age / e.gather))) : 1 - Math.exp(-age / (e.slow ?? 5));
        x += Math.cos(angle) * far * go + Math.sin(age * 0.33 + r(7) * 6) * 11 * Math.min(1, age / 6);
        y += Math.sin(angle) * far * go * 1.1 - (e.rise ?? 4) * age + Math.cos(age * 0.45 + r(8) * 6) * 8 * Math.min(1, age / 6);
        if (e.clear) {
          // Never over the face for long.
          const [cx, cy, near] = e.clear[0] === "face" ? [...(view.face ?? [0, -1e4]), e.clear[1]] : e.clear;
          const [dx, dy] = [x - cx, y - cy];
          const d = Math.hypot(dx, dy) || 1;
          const push = Math.max(0, near - d) * clamp((age - 2) / 6);
          [x, y] = [x + (dx / d) * push * (Math.abs(dx) < 20 ? 1.2 : 1), y + (dy / d) * push];
        }
        const size = lerp(...e.size, r(9) ** 2.2) * clamp((age + 1.1) / 1.6) * clamp((life - age) / 3) * (f > end ? 1 - (f - end) / 3 : 1);
        if (size < 1) continue;
        const aimed = e.what === "shard" || e.what === "flame";
        const flap = aimed ? 1 : 0.22 + 0.78 * Math.abs(Math.cos((Math.floor(age / 1.5) * 1.5) * (0.55 + r(10) * 0.25) + r(11) * 3));
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(aimed ? angle : (r(12) - 0.5) * 1.8 + Math.sin(age * 0.2 + r(7) * 6) * 0.35);
        ctx.scale(size / 66, (size / 66) * 1);
        ctx.scale(flap, 1);
        ctx.drawImage(image, -80, -80);
        ctx.restore();
      }
    },
    /**
     * A blade that unrolls: `shapes` [[picture, [[x, y, depth], ...]], ...] with as many places in each, `turns` how often it
     * turns over along its length, `root` how wide it leaves the hand (1: as wide as it is), `window` [[picture, from, to]] the part of the way it is on. `on: "rig"`: places on the character.
     */
    ribbon(ctx, e, f, view, side) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const next = e.shapes.findIndex(([t]) => t > f);
      const [a, b] = next < 0 ? [e.shapes[e.shapes.length - 1], e.shapes[e.shapes.length - 1]] : [e.shapes[Math.max(0, next - 1)], e.shapes[next]];
      const t = b[0] === a[0] ? 0 : clamp((f - a[0]) / (b[0] - a[0]));
      let points = a[1].map((p, i) => p.map((v, k) => lerp(v, b[1][i][k], t)));
      let k = 1;
      if (e.on === "rig") {
        k = view.rig.scale;
        points = points.map(([x, y, z]) => [...view.rig.place(x, y), z]);
      }
      const now = (keys, normal) => (keys ? track(keys, f) : normal);
      ribbon(ctx, points, { w: now(e.w, [10])[0] * k, turns: now(e.turns, [0])[0], phase: now(e.phase, [0])[0], wave: e.wave && [now(e.wave, [0, 0])[0] * k, now(e.wave, [0, 0])[1], e.speed ?? 0.05], window: now(e.window, [0, 1]), taper: e.taper, root: e.root, tones: e.tones, side }, f);
    },
    /** A thin long blade along `path` ([x, y, depth]); `window` as with `ribbon`, `heat` [[picture, how bright its running end is]]. */
    thread(ctx, e, f, view, side) {
      if (f < e.at[0] || f >= e.at[1]) return;
      thread(ctx, e.path, { w: track(e.w, f)[0], window: track(e.window, f), turns: e.turns ?? 5, phase: f * (e.speed ?? 0.12), heat: e.heat ? track(e.heat, f)[0] : 1, tones: e.tones, side }, f);
    },
    /** Light that opens and is gone: `keys` [[picture, how far, how strong]]. Nothing of it reaches further than that. */
    bloom(ctx, e, f) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const [far, strong] = track(e.keys, f);
      if (far < 1 || strong < 0.01) return;
      const [a, b, c] = e.tones ?? ["255,250,253", "255,140,200", "240,50,145"];
      const g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, far);
      const full = e.full ?? 0;
      for (const [at, colour, alpha] of [[0, a, 1], [full, a, 1], [lerp(full, 1, 0.22), b, 0.8], [lerp(full, 1, 0.5), c, 0.32], [lerp(full, 1, 0.75), c, 0.1], [1, c, 0]]) g.addColorStop(at, `rgba(${colour},${alpha})`);
      ctx.globalAlpha = strong;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(e.x, e.y, far, 0, 7);
      ctx.fill();
      ctx.globalAlpha = 1;
    },
    /**
     * An arm of pictures turned about the shoulder as one piece (`data.arms`), its hand round the hilt. `smear`: pictures in
     * which it goes so far that it is drawn as the sweep it makes. Nothing of it lies over what is right of `behind`.
     */
    arm(ctx, e, f) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const arm = data.arms[e.arm];
      f = posed(data, f);
      const lean = leaning(data, f);
      const { turn, wrist } = armAt(arm, f);
      const before = armAt(arm, f - 1).turn;
      const way = turn - before;
      ctx.save();
      if (lean) ctx.transform(...lean);
      ctx.beginPath();
      shape(ctx, [...arm.behind, [arm.behind[arm.behind.length - 1][0], 3000], [-3000, 3000], [-3000, -3000], [arm.behind[0][0], -3000]]);
      ctx.clip();
      const [sx, sy] = arm.shoulder;
      if (e.smear && Math.abs(way) > e.smear && (!e.smears || e.smears.some(([a, b]) => f >= a && f <= b))) {
        // What it swept over: clear and thinner the longer ago, to a point.
        const back = Math.sign(-way);
        const far = Math.min(Math.abs(way), 62) * RAD;
        const lead = (arm.toward + turn) * RAD;
        const at = (r, a) => [sx + Math.cos(lead + back * a) * r, sy + Math.sin(lead + back * a) * r];
        const wedge = (r0, r1, end) => {
          const to = lerp(r0, r1, 0.7);
          const edge = (r) => Array.from({ length: 13 }, (_, k) => at(lerp(r, to, (k / 12) ** 1.4), (end * k) / 12));
          ctx.beginPath();
          shape(ctx, edge(r0).concat(edge(r1).reverse()));
          ctx.fill();
        };
        for (const [r0, r1, [base, shade]] of arm.sweep) {
          ctx.fillStyle = base;
          ctx.globalAlpha = 0.3;
          for (const end of [1, 0.8, 0.62, 0.45, 0.3]) wedge(r0, r1, far * end);
          ctx.fillStyle = shade;
          ctx.globalAlpha = 0.5;
          for (const [v, end] of [[0.25, 0.5], [0.55, 0.72], [0.82, 0.6]]) wedge(lerp(r0, r1, v), lerp(r0, r1, v) + 2.6, far * end);
        }
        ctx.globalAlpha = 1;
      }
      ctx.translate(sx, sy);
      ctx.rotate(turn * RAD);
      ctx.translate(-sx, -sy);
      const put = (name) => images[name] && ctx.drawImage(images[name], ...arm.box[name]);
      put(arm.cards[0]);
      ctx.save();
      const [hx, hy] = arm.fist;
      ctx.translate(hx, hy);
      ctx.rotate((arm.blade + wrist) * RAD);
      ctx.translate(arm.grip, 0);
      put(arm.cards[1]);
      ctx.restore();
      put(arm.cards[2]);
      ctx.restore();
    },
    /**
     * Light that stays where the blade of the scene's `whip` was at `of`: thin, long and pointed at both ends, clear enough to see her
     * through. `span` which part of it from the hand on; it runs out from `fades` to `fade`.
     */
    after(ctx, e, f, view, side) {
      if (f < e.at || f >= e.fade) return;
      const own = data.play.find((p) => p.k === "whip");
      if (!lines.has(e)) {
        const [hx, hy, rx, ry] = own.head;
        const free = (x, y) => ((x - hx) / rx) ** 2 + ((y - hy) / ry) ** 2 >= 1;
        const places = chainOf(data, own).at(e.of);
        lines.set(e, bandOf(places.slice(Math.round(e.span[0] * (places.length - 1)), Math.round(e.span[1] * (places.length - 1)) + 1).map(([x, y, z = 1]) => [x, y, z < 0 || !free(x, y) ? -1 : 1]), 160));
      }
      const line = lines.get(e);
      const n = line.length - 1;
      const [from, to] = [span(f, e.fades, e.fade), clamp((f - e.at + 1) / (e.grow ?? 2))];
      if (to - from < 0.02) return;
      const slim = clamp((to - from) / 0.5) ** 0.8;
      const seen = [];
      for (let i = Math.floor(from * n); i <= Math.ceil(to * n); i++) {
        const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(n, i + 1)]];
        const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const t = clamp((i / n - from) / (to - from));
        seen.push({ x: line[i][0], y: line[i][1], nx: -(b[1] - a[1]) / d, ny: (b[0] - a[0]) / d, back: line[i][2] < 0, half: (e.w / 2) * slim * Math.sin(Math.PI * t) ** 1.5 });
      }
      const tones = e.tones ?? ["#c21f70", "#f55aa6", "#ffc6e0", "#fff6fb"];
      const clear = e.clear ?? 0.68;
      const runs = [];
      for (const p of seen) {
        const last = runs[runs.length - 1];
        if (last && last.back === p.back) last.list.push(p);
        else {
          // No gap where it goes behind her.
          last?.list.push(p);
          runs.push({ back: p.back, list: [p] });
        }
      }
      for (const { back, list } of runs) if (back === (side === "back") && list.length > 1) clearBand(ctx, list, tones, clear);
    },
    /** The blade of an `arm` as a ribbon that follows the hand; `wake` [[picture, how much of its way stays in the air]]. */
    whip(ctx, e, f, view, side) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const chain = chainOf(data, e);
      const pose = posed(data, f);
      const lean = leaning(data, pose);
      const [hx, hy] = through(lean, e.head);
      const [rx, ry] = e.head.slice(2);
      const within = ([x, y]) => ((x - hx) / rx) ** 2 + ((y - hy) / ry) ** 2 < 1;
      // The ribbon itself goes on smoothly; only its root stays in the hand.
      const [hand, held] = [chain.at(f)[0], chain.at(pose)[0]];
      const places = chain.at(f).map(([x, y, z = 1], i, all) => [x + (held[0] - hand[0]) * (1 - i / (all.length - 1)), y + (held[1] - hand[1]) * (1 - i / (all.length - 1)), z]);
      // From the hand it comes before the head; once it is past the edge of that it only goes by behind. All of it is before it where `before` says so.
      const free = places.findIndex((p) => !within(p));
      const before = e.before && track(e.before, f)[0] > 0.5;
      const points = places.map((p, i) => [p[0], p[1], p[2] < 0 || (!before && i > Math.min(free < 0 ? 0 : free, e.near ?? 14) && within(p)) ? -1 : 1]);
      const strong = e.wake ? track(e.wake, f)[0] : 0;
      if (strong > 0.02) {
        // What the blade has swept over in the last pictures: each place of it draws its own way.
        const past = Array.from({ length: 13 }, (_, k) => chain.at(f - (k / 12) * (e.lasts ?? 3)));
        const inside = ([x, y]) => ((x - hx) / rx) ** 2 + ((y - hy) / ry) ** 2 < 1.04;
        const n = points.length;
        const tones = e.wakes ?? ["#8e0f55", "#f23d97", "#ff9fd0", "#fff3fa"];
        for (let i = 4; i < n - 1; i++) {
          if ((points[i][2] < 0) !== (side === "back")) continue;
          const u = i / (n - 1);
          for (let j = 0; j < 3; j++) {
            const r = (k) => noise(71, i, j, k);
            const k1 = Math.max(2, Math.round(12 * strong * (0.35 + 0.65 * r(1))));
            const on = past.slice(0, k1 + 1).map((p) => [lerp(p[i][0], p[i + 1][0], j / 3), lerp(p[i][1], p[i + 1][1], j / 3)]);
            // Never over the face, and no piece of it left over beside the head.
            const cut = side === "back" ? -1 : on.findIndex(inside);
            if (cut >= 0 || on.length < 3) continue;
            const way = on.reduce((sum, p, k) => (k ? sum + Math.hypot(p[0] - on[k - 1][0], p[1] - on[k - 1][1]) : 0), 0);
            if (way < 26) continue;
            const half = lerp(5.2, 2.4, u) * (0.7 + 0.6 * r(2));
            const [left, right] = [[], []];
            on.forEach((p, k) => {
              const [a, b] = [on[Math.max(0, k - 1)], on[Math.min(on.length - 1, k + 1)]];
              const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
              const h = half * (1 - k / (on.length - 1)) ** 0.8;
              left.push([p[0] - ((b[1] - a[1]) / d) * h, p[1] + ((b[0] - a[0]) / d) * h]);
              right.push([p[0] + ((b[1] - a[1]) / d) * h, p[1] - ((b[0] - a[0]) / d) * h]);
            });
            ctx.globalAlpha = 0.9;
            ctx.fillStyle = tones[Math.min(3, Math.floor(r(3) * 1.6 + u * 2.4))];
            ctx.beginPath();
            shape(ctx, [...left, ...right.reverse()]);
            ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
      }
      const now = (keys, normal) => (keys ? track(keys, f)[0] : normal);
      if (e.flat) return flatBand(ctx, points, { ...e.flat, w: e.flat.w ?? 14, wide: now(e.flat.wide, 1), turns: now(e.turns, 0), phase: now(e.phase, 0), soft: now(e.soft, 1), side });
      ribbon(ctx, points, { w: now(e.w, 14), turns: now(e.turns, 3), phase: now(e.phase, 0), window: e.window ? track(e.window, f) : [0, 1], taper: now(e.taper?.length ? e.taper : null, e.taper ?? 0.75), root: e.root ?? 1, tones: e.tones, side }, f);
    },
    /** Straight strokes of speed, from everywhere towards a place or along one direction. */
    lines(ctx, e, f) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const step = Math.floor(f);
      for (let i = 0; i < (e.count ?? 26); i++) {
        const r = (k) => noise(e.seed ?? 3, step, i, k);
        const angle = e.along === undefined ? r(1) * 6.283 : (e.along * Math.PI) / 180;
        const [cx, cy] = [e.x ?? 0, e.y ?? 0];
        const [side, near, long, half] = e.along === undefined
          ? [0, lerp(...e.reach, r(2)), 160 + 260 * r(3), 2 + 7 * r(4)]
          : [(r(1) - 0.5) * 2 * e.reach[1], (r(2) - 0.7) * 1100, 200 + 420 * r(3), 1.5 + 5 * r(4)];
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        const p = (u, v) => [cx + c * u - s * (v + side), cy + s * u + c * (v + side)];
        ctx.fillStyle = (e.tones ?? ["#dfeaff", "#8d7fd0"])[i % 2];
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        shape(ctx, [p(near, 0), p(near + long * 0.7, -half), p(near + long, 0), p(near + long * 0.7, half)]);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    },
    /**
     * Speed about the rim of the view, for as long as nobody is to be seen: thin wedges that run outwards, the middle left free.
     * Each lives a few pictures and a third of them changes at a time, so that it runs and does not flicker. Pointed at both ends.
     */
    rush(ctx, e, f, view) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const count = e.count ?? 60;
      const lives = 4;
      const strong = e.strong ? track(e.strong, f)[0] : 1;
      const [cx, cy] = [e.x ?? 0, e.y ?? 0];
      for (let i = 0; i < count; i++) {
        const step = Math.floor(f) + i % lives;
        const age = (step % lives) / lives;
        const r = (k) => noise(e.seed ?? 6, Math.floor(step / lives), i, k);
        const a = ((i + r(1)) / count) * 6.2832;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        // To the edge of the view that way, however it is shaped.
        const edge = Math.min(((c > 0 ? 1 : -1) * view.w / 2 - cx) / (c || 1e-6), ((s > 0 ? 1 : -1) * 500 - cy) / (s || 1e-6));
        const from = edge * lerp(e.free ?? 0.6, 0.86, r(2) * 0.7 + age * 0.3);
        const to = edge * lerp(0.93, 1.06, r(3) * 0.5 + age * 0.5);
        const half = (1.4 + 5.6 * r(4) ** 2) * strong;
        if (to - from < 20 || half < 0.4) continue;
        const p = (d, v) => [cx + c * d - s * v, cy + s * d + c * v];
        const wedge = (more, colour) => {
          ctx.fillStyle = colour;
          ctx.beginPath();
          shape(ctx, [p(from - more * 5, 0), p(lerp(from, to, 0.86), -half - more), p(to + more, 0), p(lerp(from, to, 0.86), half + more)]);
          ctx.fill();
        };
        const tones = e.tones ?? ["#17141d", "#ffffff", "#a9a4b4"];
        wedge(1.1, tones[0]);
        wedge(0, tones[1 + (i % 3 === 0 ? 1 : 0)]);
      }
    },
    /** A blade seen with too much depth: a band from `from` to `to`, `w` wide at each end, its shine running along. */
    blade(ctx, e, f) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const g = out(clamp((f - e.at[0] + 1) / (e.grow ?? 2)));
      const at = (k) => (e.keys ? track(e.keys, f)[k] : null);
      const [x0, y0, x1, y1, w0, w1, bow] = e.keys ? [0, 1, 2, 3, 4, 5, 6].map(at) : [...e.from, ...e.to, ...e.w, e.bow ?? 0];
      const line = curve([[x0, y0], [lerp(x0, x1, 0.5 * g) - (y1 - y0) * bow, lerp(y0, y1, 0.5 * g) + (x1 - x0) * bow], [lerp(x0, x1, g), lerp(y0, y1, g)]], 30);
      const tones = e.tones ?? ["#0d0918", "#2b2540", "#8a63e6", "#efe6ff"];
      const half = (u) => lerp(w0, w1, u ** (e.near ?? 1.75)) / 2;
      const p = (i, v) => { const [x, y, a] = line[i]; const h = half(i / 30) * v; return [x - Math.sin(a) * h, y + Math.cos(a) * h]; };
      const strip = (a, b, v0, v1, colour) => {
        const [i0, i1] = [Math.round(clamp(a) * 30), Math.round(clamp(b) * 30)];
        if (i1 <= i0) return;
        const q = [];
        for (let i = i0; i <= i1; i++) q.push(p(i, v0));
        for (let i = i1; i >= i0; i--) q.push(p(i, v1));
        ctx.fillStyle = colour;
        ctx.beginPath();
        shape(ctx, q);
        ctx.fill();
      };
      const last = line[30];
      // The end as drawn on the sheet of the pack, in halves of its width: a hook of bright steel.
      const end = (u, v) => [last[0] + (Math.cos(last[2]) * u - Math.sin(last[2]) * v) * (w1 / 2), last[1] + (Math.sin(last[2]) * u + Math.cos(last[2]) * v) * (w1 / 2)];
      const top = [[-0.5, -1], [0.7, -1.02], [1.7, -1.12], [2.5, -1.5]];
      const belly = [[2.15, -0.62], [1.6, 0.18], [0.9, 0.82], [0.2, 1.24], [-0.36, 1.42], [-0.2, 1.02]];
      ctx.beginPath();
      shape(ctx, [...line.map((_, i) => p(i, -1)), ...(e.open ? [] : [...top, ...belly].map(([u, v]) => end(u, v))), ...line.map((_, i) => p(30 - i, 1))]);
      ctx.lineJoin = "round";
      ctx.strokeStyle = tones[3];
      ctx.lineWidth = 14;
      ctx.stroke();
      ctx.strokeStyle = tones[0];
      ctx.lineWidth = 9;
      ctx.stroke();
      ctx.fillStyle = tones[1];
      ctx.fill();
      // Two faces: the one to the light, and the one turned away.
      strip(0, 1, 0.12, 1, tones[0]);
      strip(0, 1, -1, -0.45, tones[4] ?? tones[1]);
      // The bands of light run to the point.
      const run = (f - e.at[0]) * 0.19;
      for (const [a, long, colour] of [[0.0, 0.2, tones[2]], [0.05, 0.05, tones[3]], [0.42, 0.13, tones[2]], [0.7, 0.05, tones[2]]]) {
        const s = ((a + run) % 1.15) - 0.1;
        strip(s, s + long, -0.94, 0.94, colour);
      }
      strip(0, 1, -0.98, -0.86, tones[3]);
      if (!e.open) {
        const part = (points, colour) => {
          ctx.fillStyle = colour;
          ctx.beginPath();
          shape(ctx, points.map(([u, v]) => end(u, v)));
          ctx.fill();
        };
        part([[-0.12, -0.9], ...top.slice(1), ...belly.slice(0, 5), [-0.05, 0.86], [0.12, 0.2]], "#dfe3f4");
        part([[0.5, 0.5], [1.5, -0.3], [2.5, -1.5], ...belly.slice(0, 5), [-0.05, 0.98]], "#a9aecb");
        part([[0.1, -0.86], [0.7, -0.9], [1.7, -1.02], [2.4, -1.44], [1.5, -0.8], [0.4, -0.62]], "#ffffff");
      }
    },
    /** A glint: a hard star with one long ray along the edge it lies on. */
    glint(ctx, e, f) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const t = span(f, e.at[0], e.at[1] - 1);
      const [x, y] = [lerp(e.from[0], e.to[0], t), lerp(e.from[1], e.to[1], t)];
      const angle = Math.atan2(e.to[1] - e.from[1], e.to[0] - e.from[0]);
      const size = e.size * (0.45 + 0.55 * Math.sin(Math.PI * clamp(t * 0.9 + 0.08)));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      for (const [k, colour] of [[1.35, e.tones?.[0] ?? "#2b5bff"], [1, e.tones?.[1] ?? "#8fc4ff"], [0.62, "#ffffff"]]) {
        ctx.fillStyle = colour;
        ctx.beginPath();
        shape(ctx, [[-size * k * 1.5, 0], [-size * 0.13 * k, -size * 0.09 * k], [0, -size * 0.5 * k], [size * 0.13 * k, -size * 0.09 * k], [size * k * 1.5, 0], [size * 0.13 * k, size * 0.09 * k], [0, size * 0.5 * k], [-size * 0.13 * k, size * 0.09 * k]]);
        ctx.fill();
      }
      ctx.restore();
    },
    /** A picture turning quickly about a point of it, with the arcs it leaves. */
    spin(ctx, e, f) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const image = images[e.card];
      const info = data.images[e.card];
      const t = span(f, e.at[0], e.at[1] - 1);
      const angle = lerp(e.turn[0], e.turn[1], e.even ? t : out(t));
      const before = lerp(e.turn[0], e.turn[1], e.even ? span(f - 1, e.at[0], e.at[1] - 1) : out(span(f - 1, e.at[0], e.at[1] - 1)));
      const [scale, x, y] = e.view ? track(e.view, f) : [e.scale, e.x, e.y];
      ctx.save();
      ctx.translate(x, y);
      const [a0, a1] = [(before * Math.PI) / 180, (angle * Math.PI) / 180];
      const way = Math.min(Math.abs(a1 - a0), 2.4) * Math.sign(a1 - a0);
      if (Math.abs(way) > 0.25)
        for (const base of [0, Math.PI])
          for (let i = 0; i < 9; i++) {
            const r = scale * (150 + i * 74 + 30 * noise(i, Math.floor(f)));
            ctx.strokeStyle = ["#e9f4ff", "#8d7fd0", "#4a9c94"][i % 3];
            ctx.lineWidth = scale * (8 + 26 * noise(i, 7, Math.floor(f)));
            ctx.beginPath();
            ctx.arc(0, 0, r, base + a1 - way * (0.55 + 0.45 * noise(i, 3, Math.floor(f))), base + a1 - way * 0.12, way < 0);
            ctx.stroke();
          }
      ctx.rotate(a1);
      ctx.scale(scale, scale);
      ctx.drawImage(image, -info.mid[0], -info.mid[1]);
      ctx.restore();
    },
    /** A picture filling a frame, moved by a track of [scale, x, y]. */
    picture(ctx, e, f) {
      if (f < e.at[0] || f >= e.at[1] || !images[e.card]) return;
      const [scale, x, y, more = 0] = track(e.view, f);
      const info = data.images[e.card];
      const [ax, ay] = info.mid ?? [info.w / 2, info.h / 2];
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(e.flip ? -scale : scale, scale);
      ctx.rotate((((e.turn ?? 0) + more) * Math.PI) / 180);
      ctx.drawImage(images[e.card], -ax, -ay);
      ctx.restore();
    },
    /**
     * A figure of layers (`data.dolls`) that never stands quite still: each breathes, sways and trails in its own time.
     * `grey` [[picture, 0..1]]: how far it is a drawing in black and white, in which only the eyes keep their colour.
     * `eyes`: tracks for `spark` (their usual shine), `glow`, `dark` and `lid` (1 is open); `brow`: [down, turn]; `life`: how much of it moves.
     */
    doll(ctx, e, f, view) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const doll = data.dolls[e.doll];
      const [scale, x, y, more = 0] = track(e.view, f);
      if (e.dark) {
        // Only its shape, in one colour.
        const c = layer("doll", view.width, view.height);
        c.setTransform(ctx.getTransform());
        kinds.doll(c, { ...e, dark: null }, f, view);
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalCompositeOperation = "source-in";
        c.fillStyle = e.dark;
        c.fillRect(0, 0, view.width, view.height);
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(c.canvas, 0, 0);
        ctx.restore();
        return;
      }
      const life = Array.isArray(e.life) ? track(e.life, f)[0] : e.life ?? 1;
      const brow = Array.isArray(e.brow?.[0]) ? track(e.brow, f) : e.brow;
      const swing = (every, late) => Math.sin(6.2832 * (f / every + late)) * 0.8 + Math.sin(6.2832 * (f / (every * 0.43) + late * 3)) * 0.2;
      const grey = e.grey ? track(e.grey, f)[0] : 0;
      const eyes = (name, normal) => (e.eyes?.[name] ? track(e.eyes[name], f)[0] : normal);
      const [spark, glow, dark, lid] = [eyes("spark", 1), eyes("glow", 0), eyes("dark", 0), eyes("lid", 1)];
      // Eyes are never still: small starts that hold for a moment.
      const start = (k) => (noise(17, Math.floor(f / 3), k) - 0.5) * 0.7 * life;
      const [mx, my] = e.mid ?? doll.pel;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);
      ctx.rotate((((e.turn ?? 0) + more) * Math.PI) / 180);
      ctx.translate(-mx, -my);
      const breath = 1 + 0.0035 * life * swing(doll.breath.every, 0);
      ctx.translate(0, doll.breath.at[1]);
      ctx.scale(1, breath);
      ctx.translate(0, -doll.breath.at[1]);
      for (const part of doll.layers) {
        const image = images[part.card];
        // An accessory that is switched off is not in the drawing either; `off`: one that is not worn unless it is switched on.
        const worn = view.props?.[part.item] ?? !part.off;
        if ((part.item && !worn) || e.without?.includes(part.card)) continue;
        if (!image || (part.mouth && part.mouth !== (e.mouth ?? "closed"))) continue;
        const [bx, by, bw, bh] = doll.box[part.card];
        const alpha = part.is === "spark" ? spark : part.is === "sub" ? 0.35 + 0.65 * spark : part.is === "glow" ? glow : part.is === "dark" ? dark : 1;
        if (alpha <= 0.01) continue;
        ctx.save();
        ctx.globalAlpha *= clamp(alpha);
        if (part.head) {
          const { at, to, turn } = doll.head;
          ctx.translate(to[0] + 0.9 * life * swing(43, 0.1), to[1] + 0.5 * life * swing(31, 0.35));
          ctx.rotate(((turn + 0.75 * life * swing(37, 0.28)) * Math.PI) / 180);
          ctx.translate(-at[0], -at[1]);
        }
        const { turn = 0, lean = 0, at = [0, 0], every = 30, late = 0 } = part.sway ?? {};
        if (turn || lean) {
          const k = swing(every, late) * life;
          ctx.translate(...at);
          if (turn) ctx.rotate((turn * k * Math.PI) / 180);
          // Blown a little to one side, and swinging about that.
          if (lean) ctx.transform(1, 0, lean * (k + 0.5 * life), 1, 0, 0);
          ctx.translate(-at[0], -at[1]);
        }
        if (part.brow && brow) {
          ctx.translate(bx + bw / 2, by + bh / 2 + brow[0]);
          ctx.rotate((part.brow * brow[1] * Math.PI) / 180);
          ctx.translate(-bx - bw / 2, -by - bh / 2);
        }
        if (part.eye) {
          const [, low] = doll.eye[part.eye];
          if (part.is === "crease") ctx.translate(0, (1 - lid) * 14);
          else {
            ctx.translate(0, low + (part.is === "lash" ? 0.25 * life * swing(23, 0.6) : 0));
            ctx.scale(1, lid);
            ctx.translate(0, -low);
          }
          if (["iris", "spark", "sub", "glow", "dark"].includes(part.is)) ctx.translate(start(1), start(2) * 0.5);
          if (part.is === "spark") {
            const size = 0.6 + 0.4 * spark;
            ctx.translate(bx + bw / 2, by + bh / 2);
            ctx.scale(size, size);
            ctx.translate(-bx - bw / 2, -by - bh / 2);
          }
        }
        if (part.is === "dark") ctx.globalCompositeOperation = "multiply";
        ctx.drawImage(image, bx, by, bw, bh);
        // All but the light of the eyes loses its colour.
        if (grey > 0.01 && !["iris", "spark", "sub", "glow", "dark"].includes(part.is)) {
          ctx.globalAlpha *= grey;
          ctx.drawImage(inked(part.card), bx, by, bw, bh);
        }
        ctx.restore();
      }
      ctx.restore();
    },
    /** Shadow falling over a close-up from above. */
    shade(ctx, e, f) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const g = ctx.createLinearGradient(0, e.from, 0, e.to);
      g.addColorStop(0, e.colour ?? "rgba(24,14,58,.8)");
      g.addColorStop(1, "rgba(24,14,58,0)");
      ctx.fillStyle = g;
      ctx.fillRect(-1000, -1000, 2000, 2000);
    },
    /** A close-up in a frame like one broad stroke of a dark brush. It opens and closes in a picture or two. */
    panel(ctx, e, f, view) {
      if (f < e.at[0] || f >= e.at[1]) return;
      const open = Math.min((f - e.at[0] + 1) / (e.opens ?? 2), (e.at[1] - f) / (e.closes ?? 2), 1);
      const c = layer("panel", view.width, view.height);
      const half = (e.high / 2) * (0.25 + 0.75 * open);
      const [cx, cy] = [e.x ?? 0, e.y ?? 0];
      if (e.on === "face" && view.face) {
        // Over the face it shows, wherever that is in this view.
        const [x, y] = [clamp(view.face[0] - cx, -60, 60), Math.max(view.face[1] - cy, -500 + e.high * 0.62 - cy)];
        view = { ...view, unit: [view.unit[0], 0, 0, view.unit[3], view.unit[4] + x * view.unit[0], view.unit[5] + y * view.unit[3]], face: null };
        ctx.setTransform(...view.unit);
      }
      const reach = view.w / 2 - 14;
      const a = ((e.tilt ?? -8) * Math.PI) / 180;
      const point = (u, v) => [cx + Math.cos(a) * u - Math.sin(a) * v, cy + Math.sin(a) * u + Math.cos(a) * v];
      const seed = e.seed ?? e.at[0];
      const step = Math.floor(f / 2) % 3;
      // Hairs of different lengths side by side: the ends stay inside the view, ragged.
      const rows = 15;
      const mask = new view.Path();
      for (let i = 0; i < rows; i++) {
        const v = ((i + 0.5) / rows - 0.5) * 2 * half;
        const short = (k) => reach * (0.02 + 0.2 * noise(seed, i, k) + (Math.abs(i / (rows - 1) - 0.5) > 0.42 ? 0.16 : 0));
        const [l, r] = [-reach + short(1), reach - short(2)];
        const b = (half / rows) * 1.32;
        const q = [];
        for (let k = 0; k <= 10; k++) q.push(point(lerp(l, r, k / 10), v - b * (k % 10 ? 1 : 0.15) + wave(seed + i + step, k * 1.3) * 3));
        for (let k = 10; k >= 0; k--) q.push(point(lerp(l, r, k / 10), v + b * (k % 10 ? 1 : 0.15) + wave(seed + i + 40 + step, k * 1.3) * 3));
        shape(mask, q);
      }
      c.setTransform(...view.unit);
      c.fillStyle = e.back?.[0] ?? "#120c22";
      c.fill(mask);
      c.globalCompositeOperation = "source-atop";
      const g = c.createLinearGradient(...point(0, -half), ...point(0, half));
      (e.back ?? ["#120c22", "#2a2050", "#0d0a1a"]).forEach((colour, i, all) => g.addColorStop(i / (all.length - 1), colour));
      c.fillStyle = g;
      c.fillRect(-1500, -1500, 3000, 3000);
      // Everything of it is drawn beside, then only where the frame is.
      const inner = layer("inner", view.width, view.height);
      inner.setTransform(...view.unit);
      for (const part of e.inside) kinds[part.k](inner, part, f, view);
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(inner.canvas, 0, 0);
      ctx.save();
      // Light and dark rim: seen over any picture behind.
      ctx.lineJoin = "round";
      ctx.strokeStyle = e.rim ?? "#d9ccff";
      ctx.lineWidth = 13;
      ctx.stroke(mask);
      ctx.strokeStyle = "#0b0716";
      ctx.lineWidth = 7;
      ctx.stroke(mask);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(c.canvas, 0, 0);
      ctx.restore();
    },
  };

  /**
   * Holes like butterflies that open all over the view, `t` 0..1, from the middle outwards until nothing is left between them:
   * where she is gone (`data.away`) she comes back through them, and what lies `under` everything goes.
   */
  const windows = (t, { width, height, w, unit }) => {
    const holes = layer("holes", width, height);
    holes.setTransform(...unit);
    const image = sprite(sprites, makeCanvas, "butterfly", ["#000", "#000", "#000", "#000"]);
    const [cols, rows] = [7, 10];
    for (let i = 0; i < cols * rows; i++) {
      const r = (k) => noise(91, i, k);
      const [x, y] = [(((i % cols) + 0.5) / cols - 0.5) * w + (r(1) - 0.5) * 50, ((Math.floor(i / cols) + 0.5) / rows - 0.5) * 1000 + (r(2) - 0.5) * 50];
      const late = clamp(Math.hypot(x / 330, (y - 20) / 500) * 0.34 + r(3) * 0.14, 0, 0.44);
      const open = clamp((t - late) / 0.42);
      if (!open) continue;
      holes.save();
      holes.translate(x, y - 26 * open);
      holes.rotate((r(4) - 0.5) * 1.6);
      const size = 105 * open ** 0.8;
      holes.save();
      holes.scale((size / 66) * (0.55 + 0.45 * Math.abs(Math.cos(open * 5 + r(5) * 3))), size / 66);
      holes.drawImage(image, -80, -80);
      holes.restore();
      if (open > 0.35) {
        holes.beginPath();
        holes.arc(0, 26 * open, 130 * ((open - 0.35) / 0.65), 0, 7);
        holes.fill();
      }
      holes.restore();
    }
    return holes.canvas;
  };

  return {
    /** Where the engine's own picture is to be seen, and how: [scale, x, y] or null. */
    live: (f) => ((data.live ?? []).some(([a, b]) => f >= a && f < b) ? (data.view ? track(data.view, f) : [1, 0, 0]) : null),
    draw(ctx, f, { width, height, live, props, Path, zoom = 1, panX = 0, panY = 0 }) {
      const s = height / 1000;
      const wide = clamp(width / height / (720 / 1080), 1, 1.3);
      const shake = (data.shake ?? []).reduce((all, [at, long, far]) => {
        if (f < at || f >= at + long) return all;
        const k = far * (1 - (f - at) / long);
        return [all[0] + (noise(Math.floor(f), 1) - 0.5) * 2 * k, all[1] + (noise(Math.floor(f), 2) - 0.5) * 2 * k];
      }, [0, 0]);
      const unit = [s * wide, 0, 0, s, width / 2 + shake[0] * s, height / 2 + shake[1] * s];
      // Figures and close-ups keep their shape; only the space around them is wider.
      const view = { width, height, w: width / s / wide, unit, Path, props, figure: null };
      const at = effectTime(f);
      let shown = this.live(f);
      if (data.rig && (shown || data.follow)) {
        // The engine fits the rig's canvas into the view, scales it and moves it in halves of the view, up being +.
        const { width: w, height: h, face } = data.rig;
        let [size, moveX, moveY] = shown ?? [1, 0, 0];
        const [model, seen] = [w / h, width / height];
        const [sx, sy] = seen > model ? [model / seen, 1] : [1, seen / model];
        const place = (px, py) => {
          const x = ((px / w) * 2 - 1) * sx * zoom + panX;
          const y = (1 - (py / h) * 2) * sy * zoom + panY;
          return [(x * (width / s / 2) * size + moveX) / wide, -y * 500 * size + moveY];
        };
        const rig = { place, scale: (1000 / h) * sy * zoom * size };
        if (data.follow) {
          // Places on the drawn figure, which steps back until it stands exactly where the engine draws her.
          const { view: keys, mid, settle } = data.follow;
          const t = smooth(span(f, ...settle));
          const [k, x, y] = track(keys, f);
          const [rx, ry] = place(0, 0);
          view.follow = [lerp(k, rig.scale, t) / wide, 0, 0, lerp(k, rig.scale, t), lerp(x - (mid[0] * k) / wide, rx, t), lerp(y - mid[1] * k, ry, t)];
          // The engine's picture takes over in the middle of that and goes the rest of the way.
          if (shown && f >= settle[0] && t < 1) {
            const more = view.follow[3] / rig.scale;
            shown = [size, moveX, moveY] = [size * more, (view.follow[4] - rx * more) * wide + moveX * more, view.follow[5] - ry * more + moveY * more];
            rig.scale *= more;
          }
        }
        if (shown) {
          [view.face, view.rig] = [place(...face), rig];
          rig.unit = [rig.scale / wide, 0, 0, rig.scale, ...place(0, 0)];
        }
      }
      const back = layer("back", width, height);
      const front = layer("front", width, height);
      const under = layer("under", width, height);
      // Behind a close-up she is only a dark shape: one face at a time.
      const dim = Math.max(0, ...(data.dim ?? []).map(([a, b]) => Math.min(span(f, a - 1, a + 1), span(f, b + 1, b - 1))));
      const darken = (c) => {
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalCompositeOperation = "source-atop";
        c.globalAlpha = dim * 0.93;
        c.fillStyle = data.dark ?? "#1c1436";
        c.fillRect(0, 0, width, height);
        c.globalAlpha = 1;
        c.globalCompositeOperation = "source-over";
      };
      const paint = (target, side) => {
        target.setTransform(...unit);
        for (const e of data.play) {
          if (["panel", "card", "doll", "impact"].includes(e.k) || (!["ribbon", "thread", "whip", "after"].includes(e.k) && (e.side ?? "front") !== side)) continue;
          if (e.on === "rig" && !view.rig) continue;
          // Places on her: where the engine draws her, or where the drawn figure is.
          const own = e.on === "follow" ? view.follow : e.on === "rig" && e.k !== "ribbon" ? view.rig.unit : null;
          if (dim && (e.k === "arm" || e.k === "whip")) {
            // Her arm and what it holds are as dark as she is.
            const held = layer("held", width, height);
            held.setTransform(...unit);
            if (own) held.transform(...own);
            kinds[e.k](held, e, at, view, side);
            darken(held);
            target.setTransform(1, 0, 0, 1, 0, 0);
            target.drawImage(held.canvas, 0, 0);
            target.setTransform(...unit);
            continue;
          }
          if (own) target.transform(...own);
          kinds[e.k](target, e, e.clock === "real" ? f : at, view, side);
          if (own) target.setTransform(...unit);
        }
      };
      const figure = layer("figure", width, height);
      if (shown && live) {
        const [scale, x, y] = shown;
        figure.setTransform(scale, 0, 0, scale, width / 2 + (x + shake[0]) * s, height / 2 + (y + shake[1]) * s);
        const lean = view.rig && leaning(data, posed(data, at));
        if (lean) {
          // She leans as she is drawn on the view: the same places as for what is `on: "rig"`, about the feet.
          const [k, tall] = [-lean[2], lean[3]];
          const low = (view.rig.place(0, data.lean.feet)[1] - y) * (s / scale);
          figure.transform(1, 0, -k, tall, k * low, low * (1 - tall));
        }
        figure.drawImage(live, -width / 2, -height / 2, width, height);
        if (dim) darken(figure);
      }
      const { from: leaves = Infinity, back: returns = 0, over: opens = 1 } = data.away ?? {};
      const holes = f >= Math.max(leaves, returns) && f < returns + opens ? windows((f - returns + 1) / opens, view) : null;
      const cut = (c, how, by) => {
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalAlpha = 1;
        c.globalCompositeOperation = how;
        c.drawImage(by, 0, 0);
        c.globalCompositeOperation = "source-over";
      };
      if (f >= leaves && f < returns) {
        figure.setTransform(1, 0, 0, 1, 0, 0);
        figure.clearRect(0, 0, width, height);
      } else if (holes) cut(figure, "destination-in", holes);
      const cards = layer("cards", width, height);
      cards.setTransform(...unit);
      for (const e of data.play) if ((e.k === "card" || e.k === "doll") && f >= e.at[0] && f < e.at[1]) {
        cards.save();
        const x = e.k === "doll" ? track(e.view, f)[1] : e.x;
        if (e.on === "follow") cards.transform(...view.follow);
        else cards.transform(1 / wide, 0, 0, 1, x * (1 - 1 / wide), 0);
        kinds[e.k](cards, e, f, view);
        cards.restore();
      }
      // The first picture of a swarm from the figure needs it even when it is not shown any more.
      view.figure = shown && live ? figure.canvas : cards.canvas;
      if (shown && live) for (const e of data.play) if (e.from === "figure" && f >= e.at - 3) outline(e, view.figure);
      paint(under, "under");
      if (holes) cut(under, "destination-out", holes);
      paint(back, "back");
      paint(front, "front");
      front.setTransform(...unit);
      for (const e of data.play) if (e.k === "panel") {
        kinds.panel(front, e, f, view);
        front.setTransform(...unit);
      }
      // What is ours runs out before the edge of the view: no straight cut shows where the picture ends.
      for (const c of [under, back, cards, front]) {
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.globalCompositeOperation = "destination-out";
        const m = Math.round(26 * s);
        for (const [x, y, w, h, gx, gy] of [[0, 0, m, height, m, 0], [width - m, 0, m, height, -m, 0], [0, 0, width, m, 0, m], [0, height - m, width, m, 0, -m]]) {
          const g = c.createLinearGradient(gx < 0 ? width : 0, gy < 0 ? height : 0, gx < 0 ? width - m : gx, gy < 0 ? height - m : gy);
          g.addColorStop(0, "#000");
          g.addColorStop(1, "transparent");
          c.fillStyle = g;
          c.fillRect(x, y, w, h);
        }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const hit = data.play.find((e) => e.k === "impact" && f >= e.at[0] && f < e.at[1]);
      for (const c of [under, back, figure, cards, front]) if (!hit) ctx.drawImage(c.canvas, 0, 0);
      if (hit) {
        // One drawing in black and white: the figure and the strokes as light in a dark, torn patch.
        const all = layer("all", width, height);
        for (const c of [back, figure, cards, front]) all.drawImage(c.canvas, 0, 0);
        const dark = layer("dark", width, height);
        dark.setTransform(...unit);
        // A dark burst with torn ends, inside the view on every side.
        const spikes = (seed, size, colour) => {
          const q = [];
          for (let i = 0; i < 88; i++) {
            const a = (i / 88) * 6.283;
            const k = size * (i % 2 ? 0.97 - 0.05 * noise(seed, i) : 0.92 - 0.3 * noise(seed, i));
            const edge = Math.min((view.w / 2 - 8) / Math.max(1e-3, Math.abs(Math.cos(a))), 492 / Math.max(1e-3, Math.abs(Math.sin(a))));
            q.push([Math.cos(a) * edge * k, Math.sin(a) * edge * k]);
          }
          dark.fillStyle = colour;
          dark.beginPath();
          shape(dark, q);
          dark.fill();
        };
        spikes(1, 1, "#08050f");
        for (let i = 0; i < 46; i++) {
          const a = noise(5, i) * 6.283;
          const [near, far, half] = [lerp(240, 350, noise(6, i)), 640, lerp(2, 9, noise(7, i) ** 2)];
          const q = (d, v) => [hit.x + Math.cos(a) * d - Math.sin(a) * v, hit.y + (Math.sin(a) * d + Math.cos(a) * v) * 1.2];
          dark.globalCompositeOperation = "source-atop";
          dark.fillStyle = "#fff";
          dark.beginPath();
          shape(dark, [q(near, 0), q(far, -half), q(far, half)]);
          dark.fill();
        }
        const flat = layer("flat", width, height);
        flat.drawImage(cards.canvas, 0, 0);
        flat.drawImage(figure.canvas, 0, 0);
        flat.globalCompositeOperation = "source-in";
        flat.fillStyle = "#fff";
        flat.fillRect(0, 0, width, height);
        flat.globalCompositeOperation = "source-over";
        // Her own dark lines come back into the white shape.
        const ink = layer("ink", width, height);
        ink.filter = "grayscale(1) brightness(.84) contrast(9)";
        ink.drawImage(cards.canvas, 0, 0);
        ink.drawImage(figure.canvas, 0, 0);
        ink.filter = "none";
        flat.globalCompositeOperation = "multiply";
        flat.drawImage(ink.canvas, 0, 0);
        flat.globalCompositeOperation = "source-over";
        const glow = layer("glow", width, height);
        glow.drawImage(back.canvas, 0, 0);
        glow.globalCompositeOperation = "source-in";
        glow.fillStyle = "#4a3a86";
        glow.fillRect(0, 0, width, height);
        dark.setTransform(1, 0, 0, 1, 0, 0);
        dark.globalCompositeOperation = "source-atop";
        dark.globalAlpha = 0.55;
        dark.drawImage(glow.canvas, 0, 0);
        dark.globalAlpha = 1;
        ctx.drawImage(dark.canvas, 0, 0);
        ctx.drawImage(flat.canvas, 0, 0);
      }
    },
  };
}
