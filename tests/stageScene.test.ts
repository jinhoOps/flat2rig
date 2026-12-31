import { describe, expect, it } from "vitest";
// @ts-expect-error plain page script, not part of the app's own code
import { armAt, createCover, createScene, curve, noise, ray, track, whip } from "../src-tauri/src/engine_host/stage/scene.js";

/** A 2D context that writes down what is drawn. */
function canvas(width: number, height: number, log: string[] = []) {
  const c: Record<string, unknown> = { width, height };
  const values: Record<string, unknown> = { canvas: c };
  const ctx = new Proxy(values, {
    get: (all, name: string) => {
      if (name in all) return all[name];
      if (name === "getImageData") return (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) });
      return (...args: unknown[]) => {
        if (/^(fill|stroke|drawImage|lineTo|translate)$/.test(name)) log.push(name + args.filter((a) => typeof a === "number").map((a) => (a as number).toFixed(2)));
        return { addColorStop() {} };
      };
    },
    set: (all, name: string, value) => ((all[name] = value), true),
  });
  return Object.assign(c, { getContext: () => ctx }) as { getContext(): unknown };
}

const data = {
  length: 48, tones: ["#000", "#111", "#222", "#333"], images: {},
  live: [[0, 12], [40, 49]], view: [[0, 1, 0, 0], [12, 1.2, 0, 40], [40, 1, 0, 0]], still: [24, 30],
  play: [
    { k: "stroke", at: 12, path: [[-300, 0], [0, 50], [300, 0]], w: 100, burst: 32, until: 40 },
    { k: "swarm", at: 11, until: 40, count: 12, from: "figure", out: [50, 200], size: [10, 40] },
    { k: "blade", at: [14, 20], from: [-100, 0], to: [200, 100], w: [20, 200] },
  ],
};

function drawn(f: number, before: number[] = []) {
  const log: string[] = [];
  const scene = createScene(data, {}, (w: number, h: number) => canvas(w, h, log));
  const out = canvas(720, 1080, log);
  const view = { width: 720, height: 1080, live: canvas(720, 1080), Path: class { moveTo() {} lineTo() {} closePath() {} } };
  // The figure is looked at once, shortly before it breaks up.
  for (const n of [10, ...before]) scene.draw(out.getContext(), n, view);
  log.length = 0;
  scene.draw(out.getContext(), f, view);
  return log;
}

describe("a character's scene", () => {
  it("draws a picture the same whatever was shown before it, so skipped pictures change nothing", () => {
    const first = drawn(18, [16]); // the butterfly itself is drawn once and kept
    const placed = (log: string[]) => log.filter((l) => l.startsWith("translate"));
    expect(placed(first).length).toBeGreaterThan(5);
    expect(placed(drawn(18, [12, 13, 14, 15, 16, 17]))).toEqual(placed(first));
    expect(placed(drawn(19, [16]))).not.toEqual(placed(first));
  });

  it("holds the effects still for the time it says and shows the character at both ends", () => {
    const scene = createScene(data, {}, canvas);
    expect(drawn(24)).toEqual(drawn(29));
    expect([0, 11, 12, 39, 40, 48].map((f) => !!scene.live(f))).toEqual([true, true, false, false, true, true]);
    // Exactly the engine's own picture at the first and the last moment.
    expect([scene.live(0), scene.live(47)]).toEqual([[1, 0, 0], [1, 0, 0]]);
  });

  it("keeps its numbers", () => {
    expect(noise(1, 2)).toBe(noise(1, 2));
    expect(noise(1, 2)).not.toBe(noise(2, 1));
    expect(track([[0, 1], [10, 3]], 5)).toEqual([2]);
    const line = curve([[0, 0], [100, 0]], 10);
    expect(line.map(([x]: number[]) => Math.round(x))).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  });
});

describe("an arm that swings a ribbon blade", () => {
  const swing = {
    lean: { feet: 900, keys: [[0, 0, 1], [10, 0.1, 1]] },
    arms: { right: { shoulder: [190, 440], fist: [106, 353], blade: -59, grip: 18, keys: [[0, 0, 0], [10, 0, 0], [13, -80, 0], [30, -80, 0]] } },
  };
  const blade = { arm: "right", at: [0, 30], long: [[0, 400]], lag: [[0, 6]], drive: [[0, -90], [10, -90], [13, -250], [30, -250]] };
  const far = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  it("keeps the root in the hand and lets the end come after it", () => {
    const chain = whip(swing, blade);
    const { guard } = armAt(swing.arms.right, 13);
    const [x, y] = [guard[0] + 0.1 * (900 - guard[1]), guard[1]];
    expect(far(chain.at(13)[0], [x, y])).toBeLessThan(0.01);
    // While the hand is already still the end is yet to go most of its way.
    expect(far(chain.at(13)[0], chain.at(30)[0])).toBeLessThan(0.01);
    expect(far(chain.at(13).at(-1), chain.at(30).at(-1))).toBeGreaterThan(150);
  });

  it("lies along the form it is given, from the hand on, and is a straight blade before", () => {
    const path = [[0, 0], [0, 200], [200, 300], [400, 200], [200, 100], [-100, 150]];
    const formed = { ...blade, stem: 10, long: [[0, 200], [5, 200], [10, 900]], soft: [[0, 0], [5, 0], [10, 1]], sway: undefined, form: { path, held: [[0, 0], [5, 0], [6, 1]] } };
    const chain = whip(swing, formed);
    const ends = (p: number[][]) => far(p[0], p.at(-1)!);
    expect(ends(chain.at(4))).toBeGreaterThan(198);
    // Gone round, its end is much nearer to the hand than it is long.
    expect(ends(chain.at(20))).toBeLessThan(450);
  });

  it("stays one line in the hand while it changes from one way about her to the next", () => {
    const round = [[0, 0], [0, 200], [300, 260], [500, 100], [300, 0, -1], [0, 60, -1], [-60, 200]];
    const wide = [[0, 0], [-60, 200], [200, 400], [560, 200], [300, -200]];
    const about = whip(swing, { ...blade, wrap: { paths: { round, wide }, held: [[0, 0], [8, 0], [10, 1]], pulse: [[14, 18, 40]],
      keys: [[8, "round", 0.4], [14, "round", 1], [17, "wide", 1]] } });
    for (let f = 10; f < 24; f += 0.5) {
      const line = about.at(f);
      const { guard } = armAt(swing.arms.right, f);
      expect(far(line[0], [guard[0] + 0.1 * (900 - guard[1]), guard[1]])).toBeLessThan(6);
      const steps = line.slice(1).map((p: number[], i: number) => far(p, line[i]));
      expect(Math.max(...steps)).toBeLessThan(90);
    }
    // Behind her only where the line says so.
    expect(about.at(14).some((p: number[]) => p[2] < 0)).toBe(true);
    expect(about.at(20).every((p: number[]) => p[2] > 0)).toBe(true);
  });

  it("can be asked for any picture in any order", () => {
    const chain = whip(swing, blade);
    const late = chain.at(20.5);
    chain.at(3);
    expect(chain.at(20.5)).toEqual(late);
  });

  it("stops everything of the effects as often as it is told to", () => {
    const twice = { ...data, still: [[14, 17], [20, 23]] };
    const at = (f: number) => {
      const log: string[] = [];
      const scene = createScene(twice, {}, (w: number, h: number) => canvas(w, h, log));
      const view = { width: 720, height: 1080, live: canvas(720, 1080), Path: class {} };
      scene.draw(canvas(720, 1080).getContext(), 10, view);
      log.length = 0;
      scene.draw(canvas(720, 1080).getContext(), f, view);
      return log;
    };
    expect(at(14)).toEqual(at(17));
    expect(at(20)).toEqual(at(23));
    expect(at(17)).not.toEqual(at(19));
  });
});

describe("a change of her drawing behind a cover", () => {
  const covers = [{ from: 5, to: 7, swap: 6 }, { from: 20, to: 21 }];
  /** Pictures `gap` ms apart (24 a second is 1000/24), the app's message heard at `sent`; which are drawn. */
  const play = (gap: number, sent = 6 * (1000 / 24), stall: [number, number] = [1e9, 0]) => {
    const cover = createCover(covers);
    const drawn: { f: number; now: number; early: boolean }[] = [];
    for (let k = 0; k < 40; k++) {
      let now = k * gap + 28;
      if (now > stall[0]) now += stall[1];
      drawn.push({ now, ...cover(((now - 28) * 24) / 1000, now, () => (now >= sent ? { at: sent, ticks: 9 } : null)) });
    }
    return drawn;
  };
  const hides = (f: number, k: number) => f >= covers[k].from && f < covers[k].to;

  it("changes nothing where every picture is drawn in time", () => {
    play(1000 / 24).forEach((p, k) => expect(p.f).toBeCloseTo(k, 6));
  });

  it("draws every cover before what comes after it, at any pace and after a stop", () => {
    for (const gap of [1000 / 60, 1000 / 30, 1000 / 20, 1000 / 15, 200])
      for (const from of [1e9, 50, 150, 190, 240, 780, 820]) {
        const drawn = play(gap, undefined, [from, 200]);
        for (const k of [0, 1]) {
          const after = drawn.findIndex((p) => p.f >= covers[k].to);
          if (after >= 0) expect(drawn.slice(0, after).some((p) => hides(p.f, k))).toBe(true);
        }
      }
  });

  it("waits behind the cover for a change that comes late, but not for ever", () => {
    const late = play(1000 / 24, 420);
    for (const p of late) if (p.now < 450 && p.f >= 7) throw Error(`seen at ${p.now}`);
    expect(play(1000 / 24, 1e9).some((p) => p.f >= 7)).toBe(true);
  });

  it("shows her as she was when the change comes before its cover", () => {
    const drawn = play(1000 / 24, 100);
    expect(drawn.filter((p) => p.f < 5 && p.now >= 100).every((p) => p.early)).toBe(true);
    expect(drawn.filter((p) => p.f >= 5).some((p) => p.early)).toBe(false);
  });
});

describe("accessories of a drawn figure", () => {
  const box = [0, 0, 10, 10];
  const doll = { layers: [{ card: "hat", item: "hat" }, { card: "specs", item: "specs", off: true }], box: { hat: box, specs: box }, pel: [0, 0], head: { at: [0, 0], to: [0, 0], turn: 0 }, eye: {}, breath: { at: [0, 0], every: 40 } };
  const scene = { length: 10, tones: data.tones, images: {}, dolls: { her: doll }, live: [], view: [[0, 1, 0, 0]], play: [{ k: "doll", at: [0, 10], doll: "her", view: [[0, 1, 0, 0]] }] };
  const shown = (props: Record<string, boolean>) => {
    const log: string[] = [];
    const out = canvas(100, 100, log);
    createScene(scene, { hat: canvas(1, 1), specs: canvas(1, 1) }, (w: number, h: number) => canvas(w, h, log)).draw(out.getContext(), 2, { width: 100, height: 100, live: canvas(100, 100), props, Path: class {} });
    return log.filter((l) => l === "drawImage0.00,0.00,10.00,10.00").length;
  };
  it("follow what is switched on; what is not worn by itself stays off until then", () => {
    expect(shown({})).toBe(1);
    expect(shown({ hat: false })).toBe(0);
    expect(shown({ hat: false, specs: true })).toBe(1);
    expect(shown({ specs: true })).toBe(2);
  });
});

describe("a ray", () => {
  const line = [[0, 0, 0], [50, 0, 0], [100, 0, 0]];
  const ends = (state: object) => {
    const log: string[] = [];
    ray((canvas(100, 100, log).getContext()), { line, w: 20 }, state);
    const x = log.filter((l) => l.startsWith("lineTo")).map((l) => Number(l.slice(6).split(",")[0]));
    return x.length ? [Math.min(...x), Math.max(...x)] : null;
  };
  it("runs out from where it began", () => {
    expect(ends({ grown: 1 })![1]).toBeCloseTo(100, 0);
    expect(ends({ grown: 1, tail: 0.6 })![0]).toBeGreaterThan(59);
    expect(ends({ grown: 1, tail: 0.99 })).toBeNull();
  });
});

describe("while she is away", () => {
  const long = { length: 60, tones: data.tones, images: {}, live: [[0, 60]], away: { from: 10, back: 40, over: 10 }, play: [{ k: "ink", side: "under", at: [5, 50], size: [[0, 1, 800]] }, { k: "rush", at: [10, 50] }] };
  /** Whether the engine's picture of her is drawn, and how often something is cut out or in with the holes. */
  const seen = (f: number) => {
    const did: string[] = [];
    const make = (w: number, h: number) => {
      const c = canvas(w, h);
      const ctx = c.getContext() as Record<string, unknown>;
      return Object.assign(c, { getContext: () => new Proxy(ctx, { get: (all, name: string) => name === "drawImage" ? () => did.push(String(all.globalCompositeOperation)) : all[name], set: (all, name: string, v) => ((all[name] = v), true) }) });
    };
    createScene(long, {}, make).draw(canvas(720, 1080).getContext(), f, { width: 720, height: 1080, live: canvas(720, 1080), Path: class { moveTo() {} lineTo() {} closePath() {} } });
    return { inside: did.includes("destination-in"), outside: did.includes("destination-out") };
  };
  it("comes back through holes that take away what lay under her", () => {
    expect(seen(20)).toEqual({ inside: false, outside: false });
    expect(seen(44)).toEqual({ inside: true, outside: true });
    expect(seen(50)).toEqual({ inside: false, outside: false });
  });
  it("speed about the rim leaves the middle free, stays by the edge and lives on from picture to picture", () => {
    const wedges = (f: number) => {
      const log: string[] = [];
      createScene({ ...long, live: [], away: undefined, play: [{ k: "rush", at: [0, 60], free: 0.6 }] }, {}, (w: number, h: number) => canvas(w, h, log)).draw(canvas(720, 1080).getContext(), f, { width: 720, height: 1080, Path: class {} });
      return log.filter((l) => l.startsWith("lineTo")).map((l) => l.slice(6).split(",").map(Number));
    };
    for (const f of [0, 1, 2, 3]) {
      const places = wedges(f);
      expect(places.length).toBeGreaterThan(60);
      expect(Math.min(...places.map(([x, y]) => Math.max(Math.abs(x) / 333, Math.abs(y) / 500)))).toBeGreaterThan(0.55);
    }
    expect(wedges(1)).not.toEqual(wedges(0));
    expect(wedges(1)).toEqual(wedges(1));
  });
});
