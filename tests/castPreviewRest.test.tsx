// @vitest-environment jsdom
/** The broadcast screen's own preview rests while the window is put away, without being reloaded. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const window_ = vi.hoisted(() => ({ away: false, changed: () => {} }));
vi.mock("../src/windowAway", async () => {
  const { useEffect, useState } = await import("react");
  return {
    useWindowAway: () => {
      const [, set] = useState(0);
      useEffect(() => void (window_.changed = () => set((n) => n + 1)), []);
      return window_.away;
    },
  };
});
vi.mock("../src/cast/api", () => ({ onTracker: async () => () => {}, openTracker: async () => {}, closeTracker: async () => {} }));
vi.mock("../src/cast/hotkeys", () => ({ holdHotkeys: async () => [], releaseHotkeys: async () => {} }));
vi.mock("../src/engineHost", () => ({
  engineStatus: async () => ({ state: "running", port: 17431, baseUrl: "http://127.0.0.1:17431", installDir: "x" }),
  engineListPacks: async () => [{ id: "f2r-a", name: "a", smile: true, blush: false, arms: false }],
  enginePackPreview: async () => ({ avatar: null, rig: null }),
  engineAgentStatus: async () => ({ clients: [] }),
  engineAgentState: async () => ({}),
  engineBridge: async () => ({}),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("hides the preview frame while the window is away and keeps the same frame", async () => {
  const { default: CastScreen } = await import("../src/cast/CastScreen");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<CastScreen />));
  const frame = host.querySelector(".cast-view iframe");
  expect(frame).not.toBeNull();
  // Only the app's own preview carries the 30 fps mark, not the address given to OBS.
  expect(new URL(frame!.getAttribute("src")!).searchParams.get("f2rPreview")).toBe("1");
  expect(host.querySelector<HTMLInputElement>('input[aria-label="OBS 주소"]')!.value).not.toContain("f2rPreview");
  expect(host.querySelector(".cast-view.is-resting")).toBeNull();
  for (const away of [true, false]) {
    window_.away = away;
    await act(async () => window_.changed());
    expect(host.querySelector(".cast-view.is-resting") !== null).toBe(away);
    expect(host.querySelector(".cast-view iframe")).toBe(frame);
  }
  await act(async () => root.unmount());
});

it("shows the note about saving CPU until it is closed, and not again", async () => {
  const { default: CastScreen } = await import("../src/cast/CastScreen");
  const { readSettings } = await import("../src/cast/logic");
  // Off until asked for.
  expect(readSettings().limitCamera).toBe(false);
  const open = async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => root.render(<CastScreen />));
    return { host, root };
  };
  const first = await open();
  expect(first.host.querySelector(".cast-hint")?.textContent).toContain("OBS 화면은 그대로");
  await act(async () => first.host.querySelector<HTMLButtonElement>('[data-action="cast-hint-close"]')!.click());
  expect(first.host.querySelector(".cast-hint")).toBeNull();
  await act(async () => first.root.unmount());
  const again = await open();
  expect(again.host.querySelector(".cast-view iframe")).not.toBeNull();
  expect(again.host.querySelector(".cast-hint")).toBeNull();
  await act(async () => again.root.unmount());
});
