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
  armPoseText,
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
  it("defaults to Alt+Shift+Q..U in button order and Alt+Shift+I to clear", () => {
    const keys = defaultHotkeys();
    expect([keys.smile, keys.laugh, keys.happy, keys.shy, keys.surprised, keys.clear]).toEqual([
      "Alt+Shift+KeyQ",
      "Alt+Shift+KeyW",
      "Alt+Shift+KeyE",
      "Alt+Shift+KeyU",
      "",
      "Alt+Shift+KeyI",
    ]);
    expect(hotkeyText(keys.smile)).toBe("Alt+Shift+Q");
  });

  it("gives the character's two motions Alt+Shift+O and P, and keeps them for older saved keys", () => {
    expect([defaultHotkeys().motion1, defaultHotkeys().motion2]).toEqual(["Alt+Shift+KeyO", "Alt+Shift+KeyP"]);
    const saved = { ...defaultHotkeys(), smug: "Alt+Shift+KeyO", v: 2 } as Record<string, unknown>;
    delete saved.motion1;
    delete saved.motion2;
    const keys = readHotkeys({ getItem: () => JSON.stringify(saved) });
    // The user's own key wins over the new default.
    expect([keys.smug, keys.motion1, keys.motion2]).toEqual(["Alt+Shift+KeyO", "", "Alt+Shift+KeyP"]);
    expect(assignHotkey(keys, "motion1", "Alt+Shift+KeyQ").smile).toBe("");
  });

  it("plays the move of the clothes with Alt+V, and lets the user choose another key", () => {
    expect(hotkeyText(defaultHotkeys().skill)).toBe("Alt+V");
    const saved = { ...defaultHotkeys(), v: 2 } as Record<string, unknown>;
    delete saved.skill; // saved by a version without it
    expect(readHotkeys({ getItem: () => JSON.stringify(saved) }).skill).toBe("Alt+KeyV");
    expect(readHotkeys({ getItem: () => JSON.stringify({ ...saved, smug: "Alt+KeyV" }) }).skill).toBe("");
    expect(assignHotkey(defaultHotkeys(), "skill", "F8").skill).toBe("F8");
  });

  it("round-trips a pressed Alt+Shift letter", () => {
    const press = acceleratorFromKey({ code: "KeyQ", ctrlKey: false, altKey: true, shiftKey: true, metaKey: false });
    expect(press).toBe(defaultHotkeys().smile);
  });

  it("persists a change, giving a taken key to its new face only", () => {
    writeHotkeys(assignHotkey(readHotkeys(storage), "smug", "Alt+Shift+KeyQ"), storage);
    const keys = readHotkeys(storage);
    expect(keys.smug).toBe("Alt+Shift+KeyQ");
    expect(keys.smile).toBe("");
    expect(keys.laugh).toBe("Alt+Shift+KeyW");
  });

  describe("moving from the old Ctrl+digit defaults", () => {
    const old = { smile: "Control+Digit1", laugh: "Control+Digit2", happy: "Control+Digit3", focused: "Control+Digit4", amused: "Control+Digit5", sleepy: "Control+Digit6", shy: "Control+Digit7", surprised: "", smug: "", clear: "Control+Digit0" };
    const from = (record: object) => readHotkeys({ getItem: () => JSON.stringify(record) });

    it("starts fresh with the new defaults", () => {
      expect(readHotkeys({ getItem: () => null })).toEqual(defaultHotkeys());
    });

    it("moves saved old defaults to the new ones", () => {
      expect(from(old)).toEqual(defaultHotkeys());
    });

    it("keeps custom keys and moves only slots still on their own old default", () => {
      const keys = from({ ...old, smile: "F9", laugh: "Control+Digit5", clear: "" });
      expect(keys.smile).toBe("F9");
      expect(keys.laugh).toBe("Control+Digit5");
      expect(keys.clear).toBe("");
      expect(keys.happy).toBe("Alt+Shift+KeyE");
    });

    it("leaves a default slot empty when the user already uses that key elsewhere", () => {
      const keys = from({ ...old, smug: "Alt+Shift+KeyQ" });
      expect(keys.smug).toBe("Alt+Shift+KeyQ");
      expect(keys.smile).toBe("");
      expect(Object.values(keys).filter((k) => k === "Alt+Shift+KeyQ")).toHaveLength(1);
    });

    it("is idempotent, and a later pick of an old key sticks", () => {
      const once = from(old);
      const store: Record<string, string> = {};
      writeHotkeys(once, { setItem: (k, v) => void (store[k] = v) });
      const again = readHotkeys({ getItem: (k) => store[k] ?? null });
      expect(again).toEqual(once);
      writeHotkeys(assignHotkey(again, "smile", "Control+Digit1"), { setItem: (k, v) => void (store[k] = v) });
      expect(readHotkeys({ getItem: (k) => store[k] ?? null }).smile).toBe("Control+Digit1");
    });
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

  it("says each arm's pose, as the picture is seen", () => {
    expect(armPoseText(["rest", "rest"])).toBe("차렷");
    expect(armPoseText(["clasped", "clasped"])).toBe("모음");
    // The character's left arm is on the right of the picture.
    expect(armPoseText(["open", "rest"])).toBe("차렷/활짝");
  });

  it("says in words whether the face is found", () => {
    expect(trackingText({ camera: "on" })).toBe("카메라 선택됨");
    expect(trackingText({ camera: "on", face: true, fps: 29 })).toBe("얼굴 찾음 · 29fps");
    expect(trackingText({ camera: "on", face: false })).toBe("얼굴 못 찾음");
    expect(trackingText({ camera: "error", error: "NotFoundError" })).toContain("카메라를 찾지 못");
  });
});
