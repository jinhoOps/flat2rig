// @vitest-environment jsdom
/** The three start cards, the wrong-folder way out, and managing our own characters. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnginePackSummary } from "../src/engineHost";
import type { Workspace } from "../src/app/useWorkspace";
import { makePackId } from "../src/engine-pack/ids";
import { folderKind } from "../src/engine-live/folderKind";
import { packDate, packGroups, splitPacks, versionLabel } from "../src/engine-live/characters";
import * as store from "../src/engine-live/store";
import { useSheets } from "../src/app/useSheets";
import { requestMode } from "../src/app/mode";
import WelcomeScreen from "../src/app/panels/WelcomeScreen";
import WrongFolderModal from "../src/app/modals/WrongFolderModal";
import EngineModal from "../src/engine-live/EngineModal";

const host = vi.hoisted(() => ({
  packs: [] as unknown[],
  engineStatus: vi.fn(),
  engineListPacks: vi.fn(),
  engineImportPacks: vi.fn(),
  engineCharacterSources: vi.fn(),
  engineInstallPack: vi.fn(),
  engineRemovePack: vi.fn(),
  engineRestoreChloe: vi.fn(),
  engineStart: vi.fn(),
  engineAgentStatus: vi.fn(async () => ({ clients: [] })),
  engineAgentState: vi.fn(async (_body: Record<string, unknown>) => ({})),
  engineBridge: vi.fn(async () => ({})),
  enginePackPreview: vi.fn(async () => ({ avatar: null, rig: null })),
}));
vi.mock("../src/engineHost", () => ({ ...host, ENGINE_DESKTOP_ONLY: "desktop only" }));
vi.mock("../src/native", () => ({
  desktop: true,
  base64: () => "AA==",
  listenTaskProgress: () => () => {},
  closePetWindow: async () => ({ open: false }),
  openPetWindow: async () => ({ open: true }),
  getPetWindowState: async () => ({ open: false }),
  getAppVersion: async () => "9.9.9",
}));
vi.mock("../src/app/mode", async (original) => ({ ...(await original()), requestMode: vi.fn() }));
vi.mock("../src/brand/Character", () => ({ default: () => null }));
const clipboard = vi.hoisted(() => ({ readClipboardPath: vi.fn(async (path: string) => new File(["x"], path.split("/").at(-1)!)) }));
vi.mock("../src/clipboard", () => clipboard);
const dialog = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);
vi.mock("../src/cast/api", () => ({ onTracker: async () => () => {}, openTracker: async () => {}, closeTracker: async () => {}, onTray: async () => () => {} }));
vi.mock("../src/cast/hotkeys", () => ({ holdHotkeys: async () => [], releaseHotkeys: async () => {} }));
const enginePack = vi.hoisted(() => ({ buildEnginePack: vi.fn() }));
vi.mock("../src/engine-pack", () => enginePack);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pack = (id: string, name: string | null = null, modified = 0): EnginePackSummary => ({
  id,
  name,
  modified,
  hasManifest: true,
  hasRig: true,
  partCount: 1,
  smile: false,
  blush: false,
});
const status = {
  state: "installed",
  installDir: "C:/engine",
  installedCommit: null,
  managed: true,
  node: { found: true, version: "24", supported: true },
  npm: { found: true, version: "11", supported: true },
  baseUrl: null,
  port: null,
};
let installed: EnginePackSummary[] = [];
let root: Root | null = null;
let page: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  store.resetEngineStore();
  installed = [pack("f2r-test-a", "테스트 A", 1_800_000_000_000), pack("f2r-test-b", "테스트 B")];
  host.engineStatus.mockImplementation(async () => status);
  host.engineCharacterSources.mockResolvedValue({ flat2rig: null, psd: null });
  host.engineListPacks.mockImplementation(async () => installed);
  host.engineRemovePack.mockImplementation(async (id: string) => {
    installed = installed.filter((p) => p.id !== id);
    return status;
  });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function show(node: React.ReactNode) {
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
  await act(async () => root!.render(node));
}
const q = <T extends Element = HTMLButtonElement>(selector: string) => page.querySelector<T>(selector)!;
const click = async (el: Element) => act(async () => void (el as HTMLElement).click());
const byText = (text: string, scope: ParentNode = page) =>
  [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;

/** A file as a folder input hands it out. */
function inFolder(path: string, content = "{}"): File {
  const file = new File([content], path.split("/").at(-1)!);
  Object.defineProperty(file, "webkitRelativePath", { value: `picked/${path}` });
  return file;
}
const packFiles = (id: string, base = "") => [
  inFolder(`${base}src/characters/${id}/pack.json`),
  inFolder(`${base}public/characters/${id}/rig.json`),
  inFolder(`${base}public/characters/${id}/parts/face_base.png`, "png"),
  inFolder(`${base}public/characters/${id}/notes.txt`),
];

const workspace = (patch: Record<string, unknown> = {}) =>
  ({
    busy: "",
    psdInput: { current: { click: vi.fn() } },
    projectInput: { current: null },
    sheetsInput: { current: null },
    input: { current: null },
    setModal: vi.fn(),
    ...patch,
  }) as unknown as Workspace;

describe("start screen cards", () => {
  it("groups the buttons by what the user has", async () => {
    await show(<WelcomeScreen ws={workspace()} />);
    const cards = [...page.querySelectorAll(".welcome-card")];
    expect(cards.map((c) => c.querySelector("h2")!.textContent)).toEqual([
      "레이어 PSD가 있어요",
      "그림부터 시작해요",
      "완성된 캐릭터가 있어요",
    ]);
    const actions = (card: Element) => [...card.querySelectorAll("[data-action]")].map((b) => b.getAttribute("data-action"));
    expect(actions(cards[0])).toEqual(["open-psd", "open-project"]);
    expect(actions(cards[1])).toEqual(["ai-parts", "open-sheets", "open-seethrough"]);
    expect(actions(cards[2])).toEqual(["import-pack"]);
    expect([...cards[1].querySelectorAll(".welcome-steps li > span")].map((s) => s.textContent)).toEqual(["1단계", "2단계"]);
    // Automatic separation is experimental: folded away.
    const folded = cards[1].querySelector("details")!;
    expect(folded.open).toBe(false);
    // Ming decomposition is turned off: no entry on the start screen.
    expect(page.querySelector('[data-action="open-ming"]')).toBeNull();
    expect(page.textContent).not.toContain("Ming");
    expect(folded.querySelector('[data-action="open-seethrough"]')).toBeNull();
    expect(page.textContent).toContain("어떤 그림을 준비해야 하나요?");
  });

  it("imports a pack folder and leads to the broadcast screen", async () => {
    dialog.open.mockResolvedValue("C:/packs");
    host.engineImportPacks.mockResolvedValue(["f2r-test-c"]);
    await show(<WelcomeScreen ws={workspace()} />);
    await click(q('[data-action="import-pack"]'));
    expect(host.engineImportPacks).toHaveBeenCalledWith("C:/packs", undefined);
    expect(page.textContent).toContain("방송하기에서 고르세요");
    await click(q('[data-action="go-cast"]'));
    expect(requestMode).toHaveBeenCalledWith("cast");
  });

  it("offers to edit what came with the folder, the project before the PSD", async () => {
    dialog.open.mockResolvedValue("C:/final-v1");
    host.engineImportPacks.mockResolvedValue(["f2r-test-c"]);
    host.engineCharacterSources.mockResolvedValue({ flat2rig: "C:/final-v1/c.flat2rig", psd: "C:/final-v1/psd/c.psd" });
    const ws = workspace({ openIncomingFile: vi.fn(), setError: vi.fn() });
    await show(<WelcomeScreen ws={ws} />);
    expect(q('[data-action="import-pack"]').textContent).toBe("캐릭터 폴더 열기");
    await click(q('[data-action="import-pack"]'));
    expect(dialog.open).toHaveBeenCalledWith(expect.objectContaining({ title: "캐릭터 폴더 선택 (받은 결과 폴더를 그대로 고르세요)" }));
    await click(q('[data-action="edit-character"]'));
    await vi.waitFor(() => expect(ws.openIncomingFile).toHaveBeenCalled());
    expect(clipboard.readClipboardPath).toHaveBeenCalledWith("C:/final-v1/c.flat2rig");

    host.engineCharacterSources.mockResolvedValue({ flat2rig: null, psd: "C:/final-v1/c.psd" });
    await click(q('[data-action="import-pack"]'));
    await click(q('[data-action="edit-character"]'));
    expect(clipboard.readClipboardPath).toHaveBeenLastCalledWith("C:/final-v1/c.psd");

    host.engineCharacterSources.mockResolvedValue({ flat2rig: null, psd: null });
    await click(q('[data-action="import-pack"]'));
    expect(page.querySelector('[data-action="go-cast"]')).not.toBeNull();
    expect(page.querySelector('[data-action="edit-character"]')).toBeNull();
  });

  it("shows why an import failed, with the way to the engine setup", async () => {
    dialog.open.mockResolvedValue("C:/packs");
    host.engineImportPacks.mockRejectedValue("엔진이 설치되어 있지 않습니다: C:/engine");
    const ws = workspace();
    await show(<WelcomeScreen ws={ws} />);
    await click(q('[data-action="import-pack"]'));
    expect(page.textContent).toContain("엔진이 설치되어 있지 않습니다");
    expect(page.querySelector('[data-action="go-cast"]')).toBeNull();
    await click(q('[data-action="engine-setup"]'));
    expect(ws.setModal).toHaveBeenCalledWith("engine");
  });
});

describe("a folder opened as sheets that is something else", () => {
  it("finds a pack at the top or in pack/, and PSD files", () => {
    for (const base of ["", "pack/"]) {
      const kind = folderKind(packFiles("f2r-test-a", base));
      expect(kind.packs.map((p) => p.id)).toEqual(["f2r-test-a"]);
      expect(kind.packs[0].files.map((f) => f.path)).toEqual([
        "src/characters/f2r-test-a/pack.json",
        "public/characters/f2r-test-a/rig.json",
        "public/characters/f2r-test-a/parts/face_base.png",
      ]);
    }
    // Half a pack, and a pack two folders down, are not offered.
    expect(folderKind([inFolder("src/characters/f2r-x/pack.json")]).packs).toEqual([]);
    expect(folderKind(packFiles("f2r-x", "a/b/")).packs).toEqual([]);
    expect(folderKind([inFolder("art/Hero.PSD")]).psd.map((f) => f.name)).toEqual(["Hero.PSD"]);
  });

  it("points to a character further down, and to saved projects", async () => {
    const deep = folderKind(packFiles("f2r-x", "hero/pack/"));
    expect(deep.nested).toBe("hero");
    await show(<WrongFolderModal ws={workspace({ wrongFolder: deep })} />);
    expect(page.textContent).toContain("캐릭터 폴더 열기를 쓰세요");
    expect(page.textContent).toContain("「hero」 폴더");
    await act(async () => root!.unmount());
    const click_ = vi.fn();
    const ws = workspace({ wrongFolder: folderKind([inFolder("hero.flat2rig")]), projectInput: { current: { click: click_ } } });
    await show(<WrongFolderModal ws={ws} />);
    await click(q('[data-action="wrong-folder-project"]'));
    expect(click_).toHaveBeenCalled();
  });

  it("imports the pack from the files it already holds", async () => {
    host.engineInstallPack.mockResolvedValue(status);
    await show(<WrongFolderModal ws={workspace({ wrongFolder: folderKind(packFiles("f2r-test-c", "pack/")) })} />);
    expect(page.textContent).not.toContain("PSD 파일이 있어요");
    await click(q('[data-action="import-found-pack"]'));
    await vi.waitFor(() => expect(page.textContent).toContain("방송하기에서 고르세요"));
    const [id, files] = host.engineInstallPack.mock.calls[0];
    expect(id).toBe("f2r-test-c");
    expect(files).toHaveLength(3);
    expect(store.getEngineState().character).toBe("f2r-test-c");
  });

  it("sends PSD files to the PSD opener", async () => {
    const ws = workspace({ wrongFolder: folderKind([inFolder("hero.psd")]) });
    await show(<WrongFolderModal ws={ws} />);
    expect(page.textContent).toContain("레이어 PSD 열기로 여세요");
    expect(page.querySelector('[data-action="import-found-pack"]')).toBeNull();
    await click(q('[data-action="wrong-folder-psd"]'));
    expect(ws.psdInput.current!.click).toHaveBeenCalled();
    expect(ws.setModal).toHaveBeenCalledWith(null);
  });
});

describe("our characters", () => {
  it("splits ours from the engine's and dates them", () => {
    const { mine, builtin } = splitPacks([pack("hiyori"), pack("f2r-test-a")]);
    expect(mine.map((p) => p.id)).toEqual(["f2r-test-a"]);
    expect(builtin.map((p) => p.id)).toEqual(["hiyori"]);
    expect(packDate(new Date(new Date().getFullYear(), 2, 4, 5, 6).getTime())).toBe("3월 4일 05:06");
    expect(packDate(null)).toBe("");
  });

  it("tells characters of one name apart by where their ids part, and groups them", () => {
    const at = (id: string, name: string, modified: number) => ({ ...pack(id, name), modified });
    const packs = [at("f2r-rritteang-v10", "리땡", 1), at("f2r-rritteang-sd2", "리땡", 3), at("f2r-rritteang-v1", "리땡", 2), at("f2r-sutteang", "수땡", 1)];
    expect(packs.map((p) => versionLabel(p, packs))).toEqual(["v10", "sd2", "v1", ""]);
    expect(packGroups(packs).map((g) => g.map((p) => p.id))).toEqual([
      ["f2r-rritteang-sd2", "f2r-rritteang-v1", "f2r-rritteang-v10"],
      ["f2r-sutteang"],
    ]);
  });

  it("folds the engine's characters and gives them no delete button", async () => {
    installed = [pack("hiyori", "Hiyori"), ...installed];
    await show(<EngineModal onShowStage={() => {}} />);
    const folded = q<HTMLDetailsElement>("details.pack-builtin");
    expect(folded.open).toBe(false);
    // Samples are hidden until asked for.
    expect(folded.textContent).not.toContain("Hiyori");
    expect(page.textContent).not.toContain("Hiyori");
    await click(folded.querySelector("input")!);
    expect(folded.textContent).toContain("Hiyori");
    expect(JSON.parse(localStorage.getItem("flat2rig.cast") ?? "{}").showSamples).toBe(true);
    await click(folded.querySelector("input")!);
    expect(page.textContent).not.toContain("Hiyori");
    expect(folded.querySelector(".pack-remove")).toBeNull();
    const rows = [...page.querySelectorAll(".engine-packs > li")];
    expect(rows.map((li) => !!li.querySelector(".pack-remove"))).toEqual([true, true]);
    // The date stays out of the row, behind the name.
    expect(rows[0].textContent).not.toContain("2027년");
    expect(rows[0].querySelector("span")?.title).toContain("2027년");
  });

  it("asks before deleting, then hands the broadcast to the first one left", async () => {
    store.selectCharacter("f2r-test-a");
    const { default: CastScreen } = await import("../src/cast/CastScreen");
    await show(<CastScreen />);
    await click(q('[aria-label="테스트 A 삭제"]'));
    // A dialog over the whole window, not inside the list.
    const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(page.contains(dialog())).toBe(false);
    expect(dialog().closest(".modal-backdrop")?.parentElement).toBe(document.body);
    expect(dialog().textContent).toContain("엔진에서만 지워요. PSD와 프로젝트 파일은 그대로예요");
    expect(dialog().textContent).toContain("f2r-test-a");
    await click(byText("그만두기", dialog()));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(host.engineRemovePack).not.toHaveBeenCalled();

    await click(q('[aria-label="테스트 A 삭제"]'));
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();

    await click(q('[aria-label="테스트 A 삭제"]'));
    await click(byText("삭제", dialog()));
    expect(host.engineRemovePack).toHaveBeenCalledWith("f2r-test-a", undefined);
    await vi.waitFor(() => expect(store.getEngineState().character).toBe("f2r-test-b"));
    expect(page.textContent).not.toContain("테스트 A");
    expect(q(".cast-pick.active").textContent).toContain("테스트 B");
  });

  it("lists one card per name with its versions inside, and the app version in the bar", async () => {
    installed = [pack("f2r-rritteang-v10", "리땡", 1), pack("f2r-rritteang-sd2", "리땡", 2), pack("f2r-test-b", "테스트 B")];
    store.selectCharacter("f2r-rritteang-v10");
    const { default: CastScreen } = await import("../src/cast/CastScreen");
    await show(<CastScreen />);
    await vi.waitFor(() => expect(page.querySelectorAll(".cast-characters > .cast-character")).toHaveLength(2));
    const card = q(".cast-character");
    expect(card.querySelector(".cast-name")?.textContent).toBe("리땡");
    // Newest first; the one on air is marked, and the id stays out of sight.
    expect([...card.querySelectorAll(".cast-versions button")].map((b) => b.textContent)).toEqual(["sd2", "v10"]);
    expect(card.querySelector(".cast-versions .active")?.textContent).toBe("v10");
    expect(card.textContent).not.toContain("f2r-");
    await click(byText("sd2", card));
    expect(store.getEngineState().character).toBe("f2r-rritteang-sd2");
    expect(q('[aria-label="리땡 · sd2 삭제"]')).toBeTruthy();
    await vi.waitFor(() => expect(q(".cast-appver").textContent).toBe("flat2rig v9.9.9"));
  });

  it("keeps the choice when another is deleted, and clears it with the last one", async () => {
    await store.refreshStatus();
    store.selectCharacter("f2r-test-a");
    await store.removeCharacter("f2r-test-b");
    expect(store.getEngineState().character).toBe("f2r-test-a");
    await store.removeCharacter("f2r-test-a");
    expect(store.getEngineState().character).toBeUndefined();
    expect(localStorage.getItem(store.CHARACTER_KEY)).toBeNull();
  });
});

describe("the live controls' character select", () => {
  const options = () => [...q<HTMLSelectElement>('[aria-label="캐릭터 선택"]').options].map((o) => o.value);

  it("lists engine samples only when asked to, or when one is chosen", async () => {
    installed = [pack("f2r-test-a"), pack("hiyori"), pack("other")];
    await store.refreshStatus();
    store.selectCharacter("f2r-test-a");
    const { default: LiveControls } = await import("../src/engine-live/LiveControls");
    await show(
      <>
        <EngineModal onShowStage={() => {}} />
        <LiveControls />
      </>,
    );
    expect(options()).toEqual(["f2r-test-a"]);

    // The dialog's checkbox reaches the select behind it.
    await click(q("details.pack-builtin input"));
    expect(options()).toEqual(["f2r-test-a", "hiyori", "other"]);
    await click(q("details.pack-builtin input"));
    await act(async () => store.selectCharacter("hiyori"));
    expect(options()).toEqual(["f2r-test-a", "hiyori"]);
  });
});

describe("Chloe, the app's own character", () => {
  const chloe = () => pack("f2r-chloe", "클로이");

  it("is chosen first when nothing is, and labelled as the default character", async () => {
    installed = [pack("hiyori"), pack("f2r-test-a", "테스트 A"), chloe()];
    const { default: CastScreen } = await import("../src/cast/CastScreen");
    await show(<CastScreen />);
    expect(store.getEngineState().character).toBe("f2r-chloe");
    const names = [...document.querySelectorAll(".cast-pick > span:last-child")].map((n) => n.textContent);
    expect(names).toEqual(["테스트 A", "클로이 (기본 캐릭터)"]);
    expect(document.body.textContent).not.toContain("클로이 다시 넣기");
  });

  it("keeps a chosen engine sample listed while samples are hidden, but not the others", async () => {
    installed = [pack("hiyori"), pack("other"), pack("f2r-test-a", "테스트 A"), chloe()];
    store.selectCharacter("hiyori");
    const { default: CastScreen } = await import("../src/cast/CastScreen");
    await show(<CastScreen />);
    const names = [...document.querySelectorAll(".cast-pick > span:last-child")].map((n) => n.textContent);
    expect(names).toEqual(["테스트 A", "클로이 (기본 캐릭터)", "hiyori"]);
  });

  it("can be added back from the default characters after being deleted", async () => {
    host.engineRestoreChloe.mockImplementation(async () => {
      installed = [...installed, chloe()];
      return status;
    });
    await show(<EngineModal onShowStage={() => {}} />);
    const add = [...document.querySelectorAll<HTMLButtonElement>("details.pack-builtin button")].find(
      (b) => b.textContent === "클로이 다시 넣기",
    )!;
    await act(async () => add.click());
    expect(host.engineRestoreChloe).toHaveBeenCalled();
    expect(store.getEngineState().character).toBe("f2r-chloe");
  });
});

describe("pack ids", () => {
  it("never doubles the prefix", () => {
    expect(makePackId("f2r-rin-v9")).toBe("f2r-rin-v9");
    expect(makePackId("F2R-f2r-rin")).toBe("f2r-rin");
    expect(makePackId("rin")).toBe("f2r-rin");
    expect(makePackId("f2r-린")).toBe(makePackId("린"));
  });

  it("says so when building overwrites a character", async () => {
    host.engineStart.mockResolvedValue({ ...status, state: "running", baseUrl: "http://127.0.0.1:17431" });
    host.engineInstallPack.mockResolvedValue(status);
    const project = { name: "test-a", parts: [], landmarks: {}, width: 1, height: 1 } as never;
    enginePack.buildEnginePack.mockResolvedValue({ packId: "f2r-test-a", files: [{ path: "x", bytes: new Uint8Array() }], issues: [] });
    await store.goLive(project);
    expect(store.getEngineState().live.replaced).toBe(true);
    enginePack.buildEnginePack.mockResolvedValue({ packId: "f2r-new", files: [{ path: "x", bytes: new Uint8Array() }], issues: [] });
    await store.goLive(project);
    expect(store.getEngineState().live.replaced).toBe(false);
  });
});

describe("「파츠 시트 열기」 on a folder without sheets.json", () => {
  async function pick(files: File[]) {
    const runner = { setError: vi.fn(), analysisJobSeq: { current: 0 } };
    const view = { setModal: vi.fn() };
    let sheets!: ReturnType<typeof useSheets>;
    function Probe() {
      sheets = useSheets(runner as never, {} as never, view as never, {} as never);
      return null;
    }
    await show(<Probe />);
    await act(async () => sheets.openSheets(files));
    return { error: runner.setError.mock.calls[0][0] as string, modal: view.setModal.mock.calls[0]?.[0], sheets };
  }

  it.each([
    ["a result folder", () => [...packFiles("f2r-x", "pack/"), inFolder("x.flat2rig")]],
    ["the folder above it", () => packFiles("f2r-x", "x/pack/")],
  ])("points %s to 「캐릭터 폴더 열기」", async (_, files) => {
    const got = await pick(files());
    expect(got.error).toContain("캐릭터 폴더 열기");
    expect(got.modal).toBe("wrongFolder");
  });

  it("leads any other picture folder to step 1", async () => {
    const got = await pick([inFolder("a.png", "png")]);
    expect(got.error).toContain("1단계");
    expect(got.modal).toBeUndefined();
  });
});
