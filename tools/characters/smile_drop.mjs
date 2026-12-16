// Put the smiling eyes (eye_L_closed / eye_R_closed) where a closed upper lid lands: a fraction of the open eye's height below
// where they are drawn. The open eye is measured in the pack itself (the opaque rows of its white), so the drop follows
// whatever eyes the pack was built with. Only moves; the drawing keeps its shape and size.
//   node tools/characters/smile_drop.mjs --root <pack root> --from <id> --to <id> [--drop 0.3] [--out <pack root>] [--name "..."]
// Also usable from swap_eyes.mjs (--smile-drop) and as `dropSmile(dir, fraction)` on a pack folder already copied to its new id.
import fs from "node:fs";
import { PNG } from "pngjs";

const round2 = (n) => Math.round(n * 100) / 100;

/** Opaque rows of a part's png in canvas px: [top, bottom]. */
function opaqueRows(dir, part, threshold = 40) {
  const png = PNG.sync.read(fs.readFileSync(`${dir}/parts/${part.id}.png`));
  const k = png.height / part.bounds.h;
  let top = -1, bottom = -1;
  for (let y = 0; y < png.height; y++) {
    let any = false;
    for (let x = 0; x < png.width && !any; x++) any = png.data[(y * png.width + x) * 4 + 3] > threshold;
    if (any) { if (top < 0) top = y; bottom = y + 1; }
  }
  return [part.bounds.y + top / k, part.bounds.y + bottom / k];
}

/** Moves each side's smiling eye down by fraction x that side's open-eye height. Returns the drops in canvas px. */
export function dropSmile(dir, fraction) {
  const rig = JSON.parse(fs.readFileSync(`${dir}/rig.json`, "utf8"));
  const out = {};
  for (const side of ["L", "R"]) {
    const white = rig.parts.find((p) => p.id === `eye_${side}_sclera`);
    const shut = rig.parts.find((p) => p.id === `eye_${side}_closed`);
    if (!white || !shut) continue;
    const [top, bottom] = opaqueRows(dir, white);
    const drop = round2((bottom - top) * fraction);
    shut.bounds.y = round2(shut.bounds.y + drop);
    shut.pivot = [shut.pivot[0], round2(shut.pivot[1] + drop)];
    out[side] = { open: round2(bottom - top), drop };
  }
  fs.writeFileSync(`${dir}/rig.json`, JSON.stringify(rig, null, 1));
  return out;
}

if (process.argv[1]?.endsWith("smile_drop.mjs")) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, a) => (v.startsWith("--") ? [...acc, [v.slice(2), a[i + 1]]] : acc), []));
  const { root, from, to } = args;
  const out = args.out ?? root;
  const pub = `${out}/public/characters/${to}`, src = `${out}/src/characters/${to}`;
  if (from !== to) {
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
    for (const p of rig.parts) p.src = p.src.replace(from, to);
    rig.modelName = rig.modelName?.replace(from, to);
    fs.writeFileSync(`${pub}/rig.json`, JSON.stringify(rig, null, 1));
  }
  console.log(`smile of ${to}:`, JSON.stringify(dropSmile(pub, Number(args.drop ?? 0.3))));
}
