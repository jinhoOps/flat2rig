#!/usr/bin/env node
// Replaces parts of an exported engine pack with boxed drawings from any picture.
//   node scripts/sheet-replace.mjs <pack dir> <picture> <boxes.json> <out dir> --id <new pack id>
// <pack dir> holds public/characters/<id> and src/characters/<id>. boxes.json is a list of
// {"kind": "eyes_smile" | "eyes_closed" | "mouth_talk" | "mouth_rest" | "mouth_round",
//  "rect": {"x", "y", "w", "h"}} in the picture's pixels.
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadImage, createCanvas } from "@napi-rs/canvas";
import { createServer } from "vite";

const args = process.argv.slice(2);
const at = args.indexOf("--id");
const newId = at < 0 ? undefined : args.splice(at, 2)[1];
const [packArg, pictureArg, boxesArg, outArg] = args;
if (!outArg || !newId) throw new Error("Usage: node scripts/sheet-replace.mjs <pack dir> <picture> <boxes.json> <out dir> --id <id>");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pack = resolve(packArg),
  out = resolve(outArg);
const oldId = readdirSync(join(pack, "public/characters"))[0];

const vite = await createServer({ root, configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
try {
  const { replaceFromBoxes } = await vite.ssrLoadModule("/src/sheets/boxes.ts");
  const { encodePngRgba } = await vite.ssrLoadModule("/src/layerProject.ts");
  const picture = await loadImage(readFileSync(pictureArg));
  const canvas = createCanvas(picture.width, picture.height);
  canvas.getContext("2d").drawImage(picture, 0, 0);
  const sheet = { data: canvas.getContext("2d").getImageData(0, 0, picture.width, picture.height).data, width: picture.width, height: picture.height };
  const rig = JSON.parse(readFileSync(join(pack, "public/characters", oldId, "rig.json"), "utf8"));
  const point = ([x, y]) => ({ x, y });
  const character = { eyeL: point(rig.eyeLCenter), eyeR: point(rig.eyeRCenter), parts: new Map(rig.parts.map((p) => [p.id, { bounds: p.bounds }])) };
  const glasses = character.parts.get("glasses");
  if (glasses) {
    const image = await loadImage(readFileSync(join(pack, "public/characters", oldId, "parts", "glasses.png")));
    const c = createCanvas(image.width, image.height);
    c.getContext("2d").drawImage(image, 0, 0);
    character.glasses = { bounds: glasses.bounds, image: { data: c.getContext("2d").getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height } };
  }
  const result = replaceFromBoxes(sheet, JSON.parse(readFileSync(boxesArg, "utf8")), character);

  for (const side of ["public", "src"]) {
    const to = join(out, side, "characters", newId);
    if (existsSync(to)) rmSync(to, { recursive: true });
    cpSync(join(pack, side, "characters", oldId), to, { recursive: true });
  }
  const folder = join(out, "public/characters", newId);
  for (const [id, part] of result.parts) {
    let entry = rig.parts.find((p) => p.id === id);
    if (!entry) throw new Error(`이 캐릭터에는 ${id} 파츠가 없어 넣을 수 없습니다.`);
    const round = (v) => Math.round(v * 100) / 100;
    const centre = ({ x, y, w, h }) => [x + w / 2, y + h / 2];
    // The pivot moves with the part, keeping its offset from the middle.
    if (entry.pivot) {
      const was = centre(entry.bounds),
        now = centre(part.bounds);
      entry.pivot = entry.pivot.map((v, i) => round(v - was[i] + now[i]));
    }
    entry.bounds = Object.fromEntries(Object.entries(part.bounds).map(([k, v]) => [k, round(v)]));
    writeFileSync(join(folder, "parts", `${id}.png`), encodePngRgba(part.image.data, part.image.width, part.image.height));
  }
  for (const id of result.removed) writeFileSync(join(folder, "parts", `${id}.png`), encodePngRgba(new Uint8ClampedArray(4), 1, 1));
  for (const side of ["public", "src"]) {
    const dir = join(out, side, "characters", newId);
    for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
      const file = join(dir, name);
      const text = name === "rig.json" ? JSON.stringify(rig, null, 1) : readFileSync(file, "utf8");
      writeFileSync(file, text.replaceAll(oldId, newId));
    }
  }
  for (const note of result.notes) console.log(note);
  console.log(`파츠 ${[...result.parts.keys()].join(", ")} · 그림 픽셀/단위 ${result.perUnit.toFixed(2)}`);
} finally {
  await vite.close();
}
