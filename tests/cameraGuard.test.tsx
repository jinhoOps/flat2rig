// @vitest-environment jsdom
/**
 * The owner's rule: the raw camera picture is never visible anywhere. A stream that shows the
 * streamer's real face by accident cannot be undone.
 */
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const getUserMedia = vi.fn(async () => fakeStream());
const fakeStream = () =>
  ({ active: true, getVideoTracks: () => [{ label: "fake camera" }], getTracks: () => [] }) as unknown as MediaStream;
let report: ((r: unknown) => void) | undefined;

vi.mock("../src/cast/api", () => ({
  onTracker: async (handler: (r: unknown) => void) => ((report = handler), () => {}),
  openTracker: async () => {},
  closeTracker: async () => {},
}));
vi.mock("../src/cast/hotkeys", () => ({ holdHotkeys: async () => [], releaseHotkeys: async () => {} }));
vi.mock("../src/engineHost", () => ({
  engineStatus: async () => ({ state: "running", port: 17431, baseUrl: "http://127.0.0.1:17431", installDir: "x" }),
  engineListPacks: async () => [{ id: "f2r-a", name: "a", smile: true, blush: false }],
  enginePackPreview: async () => ({ avatar: null, rig: null }),
  engineAgentStatus: async () => ({ clients: [] }),
  engineAgentState: async () => ({}),
  engineBridge: async () => ({}),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(navigator, "mediaDevices", {
  configurable: true,
  value: { getUserMedia, enumerateDevices: async () => [] },
});

/** Anything that could paint camera pixels and is not switched off. */
function painted(root: ParentNode): Element[] {
  return [...root.querySelectorAll("video, canvas")].filter((el) => {
    for (let node: Element | null = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  });
}

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("the raw camera picture is never shown", () => {
  it("broadcast screen and tracking panel show text and dots only, and open no camera", async () => {
    const { default: CastScreen } = await import("../src/cast/CastScreen");
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<CastScreen />));
    await act(async () =>
      report!({ camera: "on", face: true, fps: 30, points: [[0.5, 0.5]], device: "fake camera" }),
    );
    expect(host.textContent).toContain("얼굴 찾음");
    expect(host.querySelectorAll(".cast-dots circle")).toHaveLength(1);
    expect(host.querySelectorAll("video, canvas")).toHaveLength(0);
    expect(host.querySelectorAll('iframe[allow*="camera"]')).toHaveLength(0);
    expect(host.textContent).not.toContain("미리보기");
    expect(host.textContent).not.toContain("스튜디오 열기");
    expect(getUserMedia).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it("the camera window's script paints neither the video nor any canvas", async () => {
    // The engine's studio page, reduced to what matters: a video and its landmark canvas, with
    // the inline styles that would show them.
    (window as unknown as { __F2R_TRACKER__: unknown }).__F2R_TRACKER__ = { origin: location.origin };
    new Function(readFileSync("src-tauri/src/cast/tracker.js", "utf8"))();
    document.body.innerHTML =
      '<section><video style="display:block;opacity:1"></video><canvas width="320" height="240" style="display:block"></canvas></section><canvas></canvas>';
    Object.defineProperty(document.querySelector("video")!, "srcObject", { value: fakeStream() });
    expect(document.querySelectorAll("video, canvas")).toHaveLength(3);
    expect(painted(document)).toEqual([]);
    // Added later, as React does: the rule still holds.
    document.body.appendChild(document.createElement("video"));
    expect(painted(document)).toEqual([]);
  });
});
