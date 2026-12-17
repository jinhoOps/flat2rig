// @vitest-environment jsdom
/** The 30 fps camera setting takes effect at once: a camera that is on gets a new window. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import TrackingPanel from "../src/cast/TrackingPanel";
import { readSettings } from "../src/cast/logic";

const tracker = vi.hoisted(() => ({ report: (_: { camera: string }) => {}, open: vi.fn(async (_: { limitFps: boolean }) => {}) }));
vi.mock("../src/cast/api", () => ({
  onTracker: async (handler: (report: { camera: string }) => void) => ((tracker.report = handler), () => {}),
  openTracker: tracker.open,
  closeTracker: async () => {},
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("reopens a running camera window with the limit", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(<TrackingPanel running character="f2r-a" settings={readSettings(undefined)} save={() => {}} onError={() => {}} />),
  );
  const box = () => host.querySelector<HTMLInputElement>('[data-setting="limit-camera"]')!;
  expect(box().checked).toBe(false);
  await act(async () => tracker.report({ camera: "on" }));
  await act(async () => box().click());
  expect(tracker.open).toHaveBeenCalledWith(expect.objectContaining({ limitFps: true }));
  await act(async () => root.unmount());
});
