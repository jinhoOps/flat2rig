// @vitest-environment jsdom
/**
 * The owner's rule: the raw camera picture is never visible anywhere. A stream that shows the
 * streamer's real face by accident cannot be undone.
 */
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARM_MAX, LOST_MS } from "../src/cast/arms";

const getUserMedia = vi.fn(async () => fakeStream());
const fakeStream = () =>
  ({ active: true, getVideoTracks: () => [{ label: "fake camera" }], getTracks: () => [] }) as unknown as MediaStream;
let report: ((r: unknown) => void) | undefined;

vi.mock("../src/cast/api", () => ({
  onTracker: async (handler: (r: unknown) => void) => ((report = handler), () => {}),
  openTracker: async () => {},
  closeTracker: async () => {},
}));
const engineAgentState = vi.hoisted(() => vi.fn(async (_body: Record<string, unknown>) => ({})));
vi.mock("../src/cast/hotkeys", () => ({ holdHotkeys: async () => [], releaseHotkeys: async () => {} }));
vi.mock("../src/engineHost", () => ({
  engineStatus: async () => ({ state: "running", port: 17431, baseUrl: "http://127.0.0.1:17431", installDir: "x" }),
  engineListPacks: async () => [{ id: "f2r-a", name: "a", smile: true, blush: false, arms: false }],
  enginePackPreview: async () => ({ avatar: null, rig: null }),
  engineAgentStatus: async () => ({ clients: [] }),
  engineAgentState,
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

  it("with arms on, it shows text only and passes numbers to the engine", async () => {
    localStorage.setItem("flat2rig.cast", JSON.stringify({ arms: true }));
    const { default: CastScreen } = await import("../src/cast/CastScreen");
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<CastScreen />));
    await act(async () => report!({ camera: "on", face: true, fps: 30, points: [] }));
    // Right arm raised beside the head.
    const pose = [
      [0.65, 0.5, 1],
      [0.35, 0.5, 1],
      [0.737, 0.75, 1],
      [0.2, 0.35, 1],
      [0.807, 0.95, 1],
      [0.2, 0.15, 1],
    ];
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 80));
    for (let i = 0; i < 30; i++) await act(async () => report!({ pose, aspect: 4 / 3 }));
    clock.mockRestore();
    // Requests are spaced out; the newest values go last.
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(host.textContent).toContain("팔 찾음");
    // This character's arms are drawn into its body.
    expect(host.textContent).toContain("팔이 움직이지 않아요");
    expect(engineAgentState).toHaveBeenLastCalledWith({ params: { ParamArmL: ARM_MAX, ParamArmR: 0 } });
    expect(host.querySelectorAll("video, canvas")).toHaveLength(0);
    expect(getUserMedia).not.toHaveBeenCalled();
    // The camera going off lets the arms go.
    await act(async () => report!({ camera: "off" }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(engineAgentState).toHaveBeenLastCalledWith({ params: null });
    await act(async () => root.unmount());
    localStorage.clear();
  });

  it("draws the arms as dots and lines beside the face, only while they are followed", async () => {
    localStorage.setItem("flat2rig.cast", JSON.stringify({ arms: true }));
    const { default: CastScreen } = await import("../src/cast/CastScreen");
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<CastScreen />));
    await act(async () => report!({ camera: "on", face: true, fps: 30, points: [[0.25, 0.5]] }));
    const svg = () => host.querySelector("svg.cast-dots")!;
    const all = (selector: string) => [...svg().querySelectorAll(selector)];
    const dots = () => all(".cast-arm circle").map((c) => [+c.getAttribute("cx")!, +c.getAttribute("cy")!]);
    const whole = [
      [0.75, 0.5, 1],
      [0.25, 0.5, 1],
      [0.8, 0.75, 1],
      [0.2, 0.75, 1],
      [0.9, 0.9, 1],
      [0.1, 0.9, 1],
    ];
    const send = (pose: number[][]) => act(async () => report!({ pose, aspect: 4 / 3 }));

    await send(whole);
    expect(svg().getAttribute("aria-label")).toBe("얼굴·팔 점 그림");
    // Face and arms share the frame and the mirror: the face dot sits where the right shoulder does.
    expect(all(":scope > circle").map((c) => [+c.getAttribute("cx")!, +c.getAttribute("cy")!])).toEqual([[240, 120]]);
    expect(dots()).toHaveLength(6);
    expect(dots()[0]).toEqual([80, 120]);
    expect(dots()[1]).toEqual([240, 120]);
    expect(all(".cast-arm line")).toHaveLength(5);

    // Left elbow unseen, right wrist below the picture.
    const part = whole.map((p) => [...p]);
    part[2][2] = 0.4;
    part[5][1] = 1.2;
    await send(part);
    expect(dots()).toHaveLength(4);
    // Only shoulder–shoulder and the right upper arm have both ends.
    expect(all(".cast-arm line").map((l) => [l.getAttribute("x1"), l.getAttribute("x2")].map(Number))).toEqual([
      [80, 240],
      [240, 256],
    ]);
    // A wrist is a guess when its elbow is outside the picture.
    const off = whole.map((p) => [...p]);
    off[2][0] = 1.2;
    await send(off);
    expect(dots()).toHaveLength(4);
    expect(host.querySelectorAll("video, canvas, img, image, foreignObject")).toHaveLength(0);
    expect([...svg().querySelectorAll("*")].every((el) => ["circle", "line", "g"].includes(el.tagName))).toBe(true);

    // No body at all.
    await send([]);
    expect(dots()).toHaveLength(0);
    expect(svg().getAttribute("aria-label")).toBe("얼굴 점 그림");

    // Reports stop: the points go after a moment.
    await send(whole);
    expect(dots()).toHaveLength(6);
    await act(() => new Promise((resolve) => setTimeout(resolve, LOST_MS + 100)));
    expect(dots()).toHaveLength(0);

    // Elbows gone for longer than the hold: the arm is lost, shoulders go too.
    await send(whole);
    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + LOST_MS * 4);
    await send(whole.map((p, i) => (i < 2 ? p : [p[0], p[1], 0])));
    clock.mockRestore();
    expect(dots()).toHaveLength(0);

    // Switched off.
    await send(whole);
    expect(dots()).toHaveLength(6);
    await act(async () => host.querySelector<HTMLInputElement>('input[data-setting="arms"]')!.click());
    // The camera window reopens without the body model.
    await act(async () => report!({ camera: "on", face: true, fps: 30, points: [[0.25, 0.5]] }));
    expect(dots()).toHaveLength(0);
    expect(all(":scope > circle")).toHaveLength(1);
    expect(getUserMedia).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    localStorage.clear();
  });

  it("is offered for the webcam only", async () => {
    localStorage.setItem("flat2rig.cast", JSON.stringify({ tracking: "iphone", arms: true }));
    const { default: CastScreen } = await import("../src/cast/CastScreen");
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<CastScreen />));
    const box = host.querySelector<HTMLInputElement>('input[data-setting="arms"]')!;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    expect(host.textContent).toContain("아이폰은 얼굴만 보내서");
    await act(async () => root.unmount());
    localStorage.clear();
  });

  it("the body pose step reports six points as numbers and creates nothing that could paint", async () => {
    vi.useFakeTimers();
    const point = (i: number) => ({ x: i / 100, y: 0.5, z: 9, visibility: 0.9 });
    const detectForVideo = vi.fn(() => ({ landmarks: [Array.from({ length: 33 }, (_, i) => point(i))] }));
    const win = window as unknown as Record<string, unknown>;
    win.__F2R_TRACKER__ = { origin: location.origin, arms: true };
    win.__F2R_VISION__ = async () => ({
      FilesetResolver: { forVisionTasks: async () => ({}) },
      PoseLandmarker: { createFromOptions: async () => ({ detectForVideo }) },
    });
    const script = readFileSync("src-tauri/src/cast/tracker.js", "utf8");
    const wanted = /sha256: "([0-9a-f]{64})"/.exec(script)![1];
    vi.stubGlobal("caches", {
      open: async () => ({ match: async () => new Response(new Uint8Array([1])), put: async () => {}, delete: async () => {} }),
    });
    const digest = vi.spyOn(crypto.subtle, "digest").mockResolvedValue(Uint8Array.from(Buffer.from(wanted, "hex")).buffer);
    // The face tracker's canvas, which the script watches for the first step.
    class Context {
      canvas = document.querySelector("canvas");
      arc() {}
      clearRect() {}
    }
    vi.stubGlobal("CanvasRenderingContext2D", Context);
    document.body.innerHTML = "<section><video></video><canvas></canvas></section>";
    let time = 0;
    Object.defineProperties(document.querySelector("video")!, {
      srcObject: { value: fakeStream() },
      readyState: { value: 4 },
      videoWidth: { value: 640 },
      videoHeight: { value: 480 },
      currentTime: { get: () => (time += 0.033) },
    });
    const titles: string[] = [];
    Object.defineProperty(document, "title", { configurable: true, get: () => titles.at(-1) ?? "", set: (v) => titles.push(v) });

    new Function(script)();
    const created = vi.spyOn(document, "createElement");
    window.dispatchEvent(new Event("DOMContentLoaded"));
    new Context().clearRect();
    await vi.advanceTimersByTimeAsync(1000);

    const poses = titles.map((t) => JSON.parse(t.slice(4))).filter((r) => r.pose);
    expect(poses.length).toBeGreaterThan(5);
    expect(Object.keys(poses[0]).sort()).toEqual(["aspect", "pose", "seq"]);
    expect(poses[0].pose).toEqual([11, 12, 13, 14, 15, 16].map((i) => [i / 100, 0.5, 0.9]));
    expect(created).not.toHaveBeenCalled();
    expect(painted(document)).toEqual([]);
    expect(script).not.toMatch(/toDataURL|toBlob|drawImage|getImageData|captureStream|MediaRecorder|ImageCapture/);
    Reflect.deleteProperty(document, "title");
    delete win.__F2R_VISION__;
    digest.mockRestore();
    created.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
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
