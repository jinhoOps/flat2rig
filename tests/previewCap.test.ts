/** `preview_cap.js`, which the app adds to its frames: 30 fps in the marked preview, nothing elsewhere. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { previewUrl } from "../src/cast/logic";

const script = ["preview_cap", "frame_cap"].map((name) => readFileSync(`src-tauri/src/cast/${name}.js`, "utf8")).join("");

/** A window with a hand-driven display; the plugin wraps the script in a function like this. */
function page(address: string, top = false) {
  let queue = new Map<number, (now: number) => void>();
  let ids = 0;
  const raf = (cb: (now: number) => void) => (queue.set(++ids, cb), ids);
  const window = { requestAnimationFrame: raf, cancelAnimationFrame: (id: number) => void queue.delete(id), top: {} as unknown };
  if (top) window.top = window;
  new Function("window", "location", script)(window, new URL(address));
  const refresh = (now: number) => {
    const due = queue;
    queue = new Map();
    due.forEach((cb) => cb(now));
  };
  return { window, raf, refresh };
}

const marked = previewUrl("http://127.0.0.1:17431/?obs=1&char=f2r-a");

it("draws every loop about 30 times a second on a 76 Hz display", () => {
  const { window, refresh } = page(marked);
  const drawn: number[][] = [[], []];
  drawn.forEach((times) => {
    const loop = (now: number) => (times.push(now), void window.requestAnimationFrame(loop));
    window.requestAnimationFrame(loop);
  });
  for (let i = 0; i < 760; i++) refresh((i * 1000) / 76);
  expect(drawn[0].length).toBeGreaterThanOrEqual(295);
  expect(drawn[0].length).toBeLessThanOrEqual(305);
  expect(drawn[1]).toEqual(drawn[0]);
});

it("cancels a callback that was put off to a later frame", () => {
  const { window, refresh } = page(marked);
  let calls = 0;
  window.requestAnimationFrame(() => {});
  refresh(1);
  const id = window.requestAnimationFrame(() => calls++);
  refresh(14); // skipped, asked for again
  window.cancelAnimationFrame(id);
  refresh(40);
  expect(calls).toBe(0);
});

it.each([
  ["an address without the mark (OBS, the camera window)", "http://127.0.0.1:17431/?obs=1", false],
  ["another origin", "http://example.com/?f2rPreview=1", false],
  ["the app's own page", "http://tauri.localhost/?f2rPreview=1", false],
  ["a top-level page", marked, true],
])("leaves %s alone", (_, address, top) => {
  const { window, raf } = page(address, top);
  expect(window.requestAnimationFrame).toBe(raf);
});
