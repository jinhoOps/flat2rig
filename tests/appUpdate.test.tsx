// @vitest-environment jsdom
/** A failed update says why in the update dialog and can be tried again. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import UpdatesModal from "../src/app/modals/UpdatesModal";
import { useAppUpdate } from "../src/app/useAppUpdate";
import type { Workspace } from "../src/app/useWorkspace";

const native = vi.hoisted(() => ({
  checkAppUpdate: vi.fn(),
  installAppUpdate: vi.fn(),
}));
const openLink = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../src/native", () => ({ ...native, desktop: true, getAppVersion: async () => "0.5.4", relaunchApp: async () => {} }));
vi.mock("../src/engineHost", () => ({ engineOpenLink: openLink }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLElement;
const setError = vi.fn();
const saveFirst = vi.fn(async () => true);

function Harness() {
  const update = useAppUpdate({ notify: vi.fn(), setError } as never, { setModal: vi.fn() } as never, saveFirst);
  return <UpdatesModal ws={{ ...update, setModal: vi.fn(), dirty: false } as unknown as Workspace} />;
}
const button = (label: string) => [...box.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
const click = (label: string) => act(async () => button(label)!.click());

beforeEach(async () => {
  vi.clearAllMocks();
  native.checkAppUpdate.mockResolvedValue({
    status: "available",
    currentVersion: "0.5.4",
    latestVersion: "0.5.5",
    signed: true,
    endpointUsed: "",
    releaseUrl: "",
    message: "",
  });
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  await act(async () => root.render(<Harness />));
  await click("다시 확인");
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});

it("shows the reason and the download page, then installs on the second try", async () => {
  native.installAppUpdate.mockRejectedValueOnce("새 버전을 받지 못했습니다. (network)").mockResolvedValueOnce(undefined);
  expect(button("다운로드 페이지 열기")).toBeUndefined();
  await click("지금 설치");
  expect(box.querySelector('[role="alert"]')?.textContent).toContain("network");
  await click("다운로드 페이지 열기");
  expect(openLink).toHaveBeenCalledWith("releases");
  await click("다시 설치");
  expect(native.installAppUpdate).toHaveBeenCalledTimes(2);
  expect(box.querySelector('[role="alert"]')).toBeNull();
  expect(button("다시 열어 새 버전 쓰기")).toBeDefined();
});

it("says in the dialog that the open work could not be saved", async () => {
  saveFirst.mockResolvedValueOnce(false);
  await click("지금 설치");
  expect(box.querySelector('[role="alert"]')?.textContent).toContain("저장하지 못해");
  expect(native.installAppUpdate).not.toHaveBeenCalled();
});
