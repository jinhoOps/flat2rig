#!/usr/bin/env node
// node layout.mjs <out folder> [green|magenta|blue]
// Draws the blank guide pictures for face.png and extra.png: the background colour with a darker
// patch where each item goes. No lines and no text, so nothing of the guide can end up in the art.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUNDS, GRIDS, PAIRS } from "./format.mjs";
import { writePng } from "./png.mjs";

const args = process.argv.slice(2);
const usage = "사용법: node layout.mjs <캐릭터 폴더> [green|magenta|blue]";
if (!args.length || args.some((a) => a.startsWith("-"))) {
  console.log(usage);
  process.exit(args.includes("--help") || args.includes("-h") ? 0 : 2);
}
const [out, colour = "green"] = args;
if (!BACKGROUNDS[colour]) throw new Error(`배경색은 ${Object.keys(BACKGROUNDS).join(", ")} 중 하나입니다`);
const rgb = [1, 3, 5].map((i) => parseInt(BACKGROUNDS[colour].slice(i, i + 2), 16));
const patch = rgb.map((v) => Math.round(v * 0.65));
const width = 1024, height = 1536;
mkdirSync(out, { recursive: true });
for (const [name, grid] of Object.entries(GRIDS)) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...rgb, 255], i * 4);
  const cw = width / grid.cols, ch = height / grid.rows;
  const oval = (cx, cy, rx, ry) => {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++)
      for (let x = Math.floor(cx - rx); x <= cx + rx; x++)
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) data.set([...patch, 255], (y * width + x) * 4);
  };
  grid.cells.forEach((cell, i) => {
    const cx = ((i % grid.cols) + 0.5) * cw, cy = (Math.floor(i / grid.cols) + 0.5) * ch;
    // The two eyes of a pair sit 0.44 cell widths apart in every pair cell: that is the sheet's scale.
    if (PAIRS.includes(cell)) for (const side of [-1, 1]) oval(cx + side * cw * 0.22, cy, cw * 0.15, ch * 0.18);
    else if (cell.startsWith("mouth")) oval(cx, cy, cw * 0.07, ch * 0.08);
    else oval(cx, cy, cw * 0.3, ch * 0.3);
  });
  const file = join(out, `layout-${name}.png`);
  writeFileSync(file, writePng({ width, height, data }));
  console.log(file);
}
