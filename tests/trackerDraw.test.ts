// @vitest-environment jsdom
/** The camera window is never seen: its page's canvases are not drawn, the models' own GPU work is. */
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("drops draw calls into canvases of the page only", () => {
  const drawn: unknown[] = [];
  class Context {
    constructor(readonly canvas: unknown) {}
    drawArrays() {
      drawn.push(this.canvas);
    }
    drawElements() {
      drawn.push(this.canvas);
    }
  }
  vi.stubGlobal("WebGL2RenderingContext", Context);
  (window as unknown as { __F2R_TRACKER__: unknown }).__F2R_TRACKER__ = { origin: location.origin };
  new Function(readFileSync("src-tauri/src/cast/tracker.js", "utf8"))();

  const stage = document.body.appendChild(document.createElement("canvas"));
  const model = document.createElement("canvas");
  const offscreen = {}; // an OffscreenCanvas has no isConnected
  for (const canvas of [stage, model, offscreen]) {
    new Context(canvas).drawArrays();
    new Context(canvas).drawElements();
  }
  expect(drawn).toEqual([model, model, offscreen, offscreen]);
});
