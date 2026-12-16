import { beforeEach, describe, expect, it } from "vitest";
import { frameData, type FrameData } from "../src/engine-live/framing";
import { MODE_KEY, readMode, rememberMode } from "../src/app/mode";
import {
  acceleratorFromKey,
  assignHotkey,
  defaultHotkeys,
  hotkeyText,
  obsUrl,
  obsView,
  OBS_SIZES,
  readHotkeys,
  readSettings,
  trackingText,
  writeHotkeys,
  writeSettings,
} from "../src/cast/logic";

const memory = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
};
let storage = memory();
beforeEach(() => {
  storage = memory();
});

describe("mode memory", () => {
  it("opens the last use again, and the start screen at first", () => {
    expect(readMode(storage)).toBe("home");
    rememberMode("cast", storage);
    expect(readMode(storage)).toBe("cast");
    // Looking at the start screen is not a choice.
    rememberMode("home", storage);
    expect(readMode(storage)).toBe("cast");
    storage.setItem(MODE_KEY, "nonsense");
    expect(readMode(storage)).toBe("home");
  });
});

describe("hotkeys", () => {
  it("defaults to Ctrl+1..7 in button order and Ctrl+0 to clear", () => {
    const keys = defaultHotkeys();
    expect([keys.smile, keys.laugh, keys.happy, keys.shy, keys.surprised, keys.clear]).toEqual([
      "Control+Digit1",
      "Control+Digit2",
      "Control+Digit3",
      "Control+Digit7",
      "",
      "Control+Digit0",
    ]);
  });

  it("persists a change, giving a taken key to its new face only", () => {
    writeHotkeys(assignHotkey(readHotkeys(storage), "smug", "Control+Digit1"), storage);
    const keys = readHotkeys(storage);
    expect(keys.smug).toBe("Control+Digit1");
    expect(keys.smile).toBe("");
    expect(keys.laugh).toBe("Control+Digit2");
  });

  it("falls back to the defaults on a broken record", () => {
    expect(readHotkeys({ getItem: () => "{" })).toEqual(defaultHotkeys());
  });

  it("takes modified keys and function keys, not typing", () => {
    const press = (code: string, mod: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) =>
      acceleratorFromKey({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mod });
    expect(press("Digit3", { ctrlKey: true, shiftKey: true })).toBe("Control+Shift+Digit3");
    expect(press("F9")).toBe("F9");
    expect(press("KeyA")).toBeNull();
    expect(press("KeyA", { shiftKey: true })).toBeNull();
    expect(press("ControlLeft", { ctrlKey: true })).toBeNull();
    expect(hotkeyText("Control+Alt+KeyA")).toBe("Ctrl+Alt+A");
    expect(hotkeyText("")).toBe("없음");
  });
});

describe("OBS address", () => {
  const data = frameData({
    canvasWidth: 1000,
    canvasHeight: 2000,
    eyeLCenter: [560, 400],
    eyeRCenter: [440, 400],
    headPivot: [500, 520],
    neckPivot: [500, 560],
    parts: [{ id: "body", bounds: { x: 100, y: 100, w: 800, h: 1900 } }],
  }) as FrameData;

  it("is a transparent page for the character that never asks for a camera", () => {
    const url = new URL(obsUrl("http://127.0.0.1:17431", "f2r-a", { zoom: 2, panX: 0, panY: -0.5 }));
    expect(url.origin).toBe("http://127.0.0.1:17431");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      obs: "1",
      char: "f2r-a",
      lockView: "1",
      zoom: "2.000",
      panX: "0.000",
      panY: "-0.500",
    });
    expect(url.searchParams.get("source")).toBeNull();
    expect(obsUrl("http://h", undefined, null)).toBe("http://h/?obs=1");
  });

  it("frames the chosen box inside the source", () => {
    for (const framing of ["full", "upper", "face"] as const) {
      const size = OBS_SIZES[framing];
      const view = obsView(data, framing, size);
      // Project the box's corners as the engine's vertex shader does.
      const model = data.width / data.height;
      const aspect = size.width / size.height;
      const sx = aspect > model ? model / aspect : 1;
      const sy = aspect > model ? 1 : aspect / model;
      const box = data[framing];
      const x = (v: number) => ((v / data.width) * 2 - 1) * sx * view.zoom + view.panX;
      const y = (v: number) => -((v / data.height) * 2 - 1) * sy * view.zoom + view.panY;
      expect(x(box.x0)).toBeGreaterThanOrEqual(-1.001);
      expect(x(box.x1)).toBeLessThanOrEqual(1.001);
      expect(y(box.y0)).toBeLessThanOrEqual(1.001);
      expect(y(box.y1)).toBeGreaterThanOrEqual(-1.001);
      // One of the two sides fills the source.
      expect(Math.max(x(box.x1) - x(box.x0), y(box.y0) - y(box.y1))).toBeCloseTo(1.9, 2);
    }
  });
});

describe("saved choices and tracking state", () => {
  it("keeps the broadcast choices", () => {
    writeSettings({ ...readSettings(storage), tracking: "iphone", camera: "usb video" }, storage);
    expect(readSettings(storage)).toMatchObject({ tracking: "iphone", camera: "usb video", lipSync: false });
  });

  it("says in words whether the face is found", () => {
    expect(trackingText({ camera: "on" })).toBe("카메라 선택됨");
    expect(trackingText({ camera: "on", face: true, fps: 29 })).toBe("얼굴 찾음 · 29fps");
    expect(trackingText({ camera: "on", face: false })).toBe("얼굴 못 찾음");
    expect(trackingText({ camera: "error", error: "NotFoundError" })).toContain("카메라를 찾지 못");
  });
});
