import { describe, expect, it } from "vitest";
// @ts-expect-error plain page script, not part of the app's own code
import { createScene, curve, noise, track } from "../src-tauri/src/engine_host/stage/scene.js";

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
