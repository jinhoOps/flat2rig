// Put another pack's eye parts into a finished pack, keeping the eyes' size and place on the canvas.
//   node tools/characters/swap_eyes.mjs --root <pack root> --from <id> --eyes <pack dir with rig.json, parts/> --to <id> [--smile-drop 0.3] [--out <pack root>] [--name "수땡 (원본 눈)"]
// --smile-drop moves the smiling eyes (eye_*_closed) down by that fraction of the open eye's height (smile_drop.mjs): the owner's
// smiling drawings sit at the upper lash, a closed lid lands lower.
// <pack root> holds public/characters/<id>/ and src/characters/<id>/. Every `eye_*` part of the pack is replaced by the eye
// parts of --eyes (white, iris, highlights, lashes, crease, closed eye, starry). The two canvases have the same eye spacing, so
// the eyes only move by the offset between the two left eye centres. Textures keep their own resolution.
import fs from "node:fs";
import { dropSmile } from "./smile_drop.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, a) => (v.startsWith("--") ? [...acc, [v.slice(2), a[i + 1]]] : acc), []));
const { root, from, eyes: eyeDir, to } = args;
const out = args.out ?? root;
const pub = `${out}/public/characters/${to}`, src = `${out}/src/characters/${to}`;
fs.rmSync(pub, { recursive: true, force: true });
fs.rmSync(src, { recursive: true, force: true });
fs.cpSync(`${root}/public/characters/${from}`, pub, { recursive: true });
fs.mkdirSync(src, { recursive: true });
const pack = JSON.parse(fs.readFileSync(`${root}/src/characters/${from}/pack.json`, "utf8"));
pack.id = to;
pack.assetBase = `./characters/${to}`;
if (args.name) pack.i18n.ko.name = args.name;
fs.writeFileSync(`${src}/pack.json`, JSON.stringify(pack, null, 1));

const rig = JSON.parse(fs.readFileSync(`${pub}/rig.json`, "utf8"));
const theirs = JSON.parse(fs.readFileSync(`${eyeDir}/rig.json`, "utf8"));
const dx = rig.eyeLCenter[0] - theirs.eyeLCenter[0], dy = rig.eyeLCenter[1] - theirs.eyeLCenter[1];
const move = (n, d) => Math.round((n + d) * 100) / 100;
for (const p of rig.parts) if (p.id.startsWith("eye_")) fs.rmSync(`${pub}/parts/${p.id}.png`, { force: true });
const eyes = theirs.parts.filter((p) => p.id.startsWith("eye_")).map((p) => ({
  ...p,
  src: `./characters/${to}/parts/${p.id}.png`,
  pivot: [move(p.pivot[0], dx), move(p.pivot[1], dy)],
  bounds: { x: move(p.bounds.x, dx), y: move(p.bounds.y, dy), w: p.bounds.w, h: p.bounds.h },
}));
for (const p of eyes) fs.copyFileSync(`${eyeDir}/parts/${p.id}.png`, `${pub}/parts/${p.id}.png`);

const over = (p) => /_(lashes_upper|closed)$/.test(p.id); // drawn above the bangs
const rest = rig.parts.filter((p) => !p.id.startsWith("eye_"));
const at = rest.findIndex((p) => p.id === "nose") + 1;
rig.parts = [...rest.slice(0, at), ...eyes.filter((p) => !over(p)), ...rest.slice(at), ...eyes.filter(over)].map((p, i) => ({ ...p, src: p.src.replace(from, to), zIndex: i }));
rig.modelName = rig.modelName?.replace(from, to);
fs.writeFileSync(`${pub}/rig.json`, JSON.stringify(rig, null, 1));
if (args["smile-drop"]) console.log("smile drop", JSON.stringify(dropSmile(pub, Number(args["smile-drop"]))));
console.log(`eyes of ${eyeDir} -> ${to}: shift ${dx.toFixed(2)} ${dy.toFixed(2)}, ${rig.parts.length} parts`);
