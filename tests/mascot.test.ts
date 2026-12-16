// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildMascotPack, PACK_ID, PACK_VERSION } from "../tools/mascot/pack";
import { CHLOE_ID } from "../src/engine-live/logic";

const hashes = (files: Map<string, Buffer>) =>
  [...files].map(([path, bytes]) => `${path} ${createHash("sha256").update(bytes).digest("hex")}`);
const shipped = (path: string) => readFileSync(join(__dirname, "../src-tauri/resources/chloe", path));

describe("Chloe, the logo character pack", () => {
  const first = buildMascotPack();

  it("builds the same files from the same input", () => {
    expect(hashes(buildMascotPack().files)).toEqual(hashes(first.files));
  }, 60_000);

  it("matches what the app carries (run tools/mascot/build.mjs after a change)", () => {
    for (const [path, bytes] of first.files)
      if (path.endsWith(".json")) expect(shipped(path).toString()).toBe(bytes.toString());
      else expect(shipped(path).length).toBeGreaterThan(0);
  });

  it("has every face the engine needs, under a fixed id and version", () => {
    expect(PACK_ID).toBe(CHLOE_ID);
    const ids = first.layers.map((l) => l.id);
    for (const side of ["L", "R"])
      for (const piece of ["sclera", "iris", "lashes_upper", "closed"]) expect(ids).toContain(`eye_${side}_${piece}`);
    for (const mouth of ["closed", "cavity", "lip_open", "pout"]) expect(ids).toContain(`mouth_${mouth}`);
    const manifest = JSON.parse(first.files.get(`src/characters/${PACK_ID}/pack.json`)!.toString());
    expect(manifest.flat2rigVersion).toBe(PACK_VERSION);
    expect(manifest.i18n.ko.name).toBe("클로이");
    expect(manifest.i18n.en.name).toBe("Chloe");
    expect(readFileSync(join(__dirname, "../src-tauri/src/engine_host/chloe_files.rs"), "utf8")).toContain(
      `VERSION: u64 = ${PACK_VERSION};`,
    );
  });
});
