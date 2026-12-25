// @vitest-environment jsdom
/** After an installer that did not finish, the next start says so. */
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FailedUpdateNotice from "../src/app/panels/FailedUpdateNotice";

const core = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: () => true }));
const openLink = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@tauri-apps/api/core", () => core);
vi.mock("../src/engineHost", () => ({ engineOpenLink: openLink }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLElement;
const show = () => act(async () => root.render(<StrictMode><FailedUpdateNotice /></StrictMode>));
const click = (label: string) =>
  act(async () => [...box.querySelectorAll("button")].find((b) => b.textContent === label)!.click());

beforeEach(() => {
  vi.clearAllMocks();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});

it("names the version, opens the download page and closes", async () => {
  // Strict mode asks twice; the note is gone after the first answer.
  core.invoke.mockResolvedValueOnce("0.5.6").mockResolvedValue(null);
  await show();
  expect(box.textContent).toContain("v0.5.6 업데이트가 설치되지 않았어요");
  await click("다운로드 페이지 열기");
  expect(openLink).toHaveBeenCalledWith("releases");
  await click("닫기");
  expect(box.textContent).toBe("");
});

it("stays quiet when nothing failed", async () => {
  core.invoke.mockResolvedValue(null);
  await show();
  expect(box.textContent).toBe("");
});
