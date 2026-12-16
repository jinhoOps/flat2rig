import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as engine from "../src/engineHost";

const tauri = vi.hoisted(() => ({
  desktop: true,
  invoke: vi.fn(async (_command: string, _args?: unknown) => ({})),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: tauri.invoke,
  isTauri: () => tauri.desktop,
}));

beforeEach(() => {
  tauri.desktop = true;
  tauri.invoke.mockClear();
});

describe("engine host wrappers", () => {
  it("sends each command with camelCase arguments", async () => {
    const files = [{ path: "src/characters/f2r-a/pack.json", base64: "e30=" }];
    const body = { params: { ParamAngleX: 25 } };
    await engine.engineStatus();
    await engine.engineInstall({ acceptedLicense: true, jobId: 3 });
    await engine.engineCancel(3);
    await engine.engineStart("C:/engine");
    await engine.engineStop();
    await engine.engineUninstall();
    await engine.engineInstallPack("f2r-a", files);
    await engine.engineRemovePack("f2r-a", "C:/engine");
    await engine.engineListPacks();
    await engine.engineRestoreChloe();
    await engine.engineImportPacks("C:/packs");
    await engine.engineOpenLink("source");
    await engine.engineAgentStatus();
    await engine.engineAgentState(body);
    await engine.engineAgentPerform(body);
    await engine.engineAgentInterrupt();
    expect(tauri.invoke.mock.calls).toEqual([
      ["engine_status", { installDir: null }],
      ["engine_install", { installDir: null, acceptedLicense: true, jobId: 3 }],
      ["engine_cancel", { jobId: 3 }],
      ["engine_start", { installDir: "C:/engine" }],
      ["engine_stop", undefined],
      ["engine_uninstall", { installDir: null }],
      ["engine_install_pack", { packId: "f2r-a", files, installDir: null }],
      ["engine_remove_pack", { packId: "f2r-a", installDir: "C:/engine" }],
      ["engine_list_packs", { installDir: null }],
      ["engine_restore_chloe", { installDir: null }],
      ["engine_import_packs", { folder: "C:/packs", installDir: null }],
      ["engine_open_link", { target: "source" }],
      ["engine_agent_status", undefined],
      ["engine_agent_state", { body }],
      ["engine_agent_perform", { body }],
      ["engine_agent_interrupt", { body: {} }],
    ]);
  });

  it("opens the setup page only at the listed sections", async () => {
    expect(engine.GUIDE_ANCHORS).toEqual(["node", "engine", "broadcast", "faq"]);
    for (const anchor of engine.GUIDE_ANCHORS) await engine.engineOpenLink("guide", anchor);
    expect(tauri.invoke.mock.calls).toEqual(
      engine.GUIDE_ANCHORS.map((anchor) => ["engine_open_link", { target: "guide", anchor }]),
    );
  });

  it("has a section on the setup page for every anchor the app opens", () => {
    const page = readFileSync("src/start/StartApp.tsx", "utf8");
    for (const anchor of engine.GUIDE_ANCHORS) expect(page).toContain(`<Step id="${anchor}"`);
  });

  it("refuses outside the desktop app", async () => {
    tauri.desktop = false;
    await expect(engine.engineStatus()).rejects.toThrow(engine.ENGINE_DESKTOP_ONLY);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });
});
