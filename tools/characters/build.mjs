// One command: drawing + cached model layers -> LangCore pack (installed into the engine) + layered PSD.
//   node tools/characters/build.mjs --char sutteang --drawing <png> [--matte <cutout.png>] --ming <run dir>
//     [--fused <psd>] [--crop name=<run dir>]... --out <c1 dir> [--engine <engine dir>] [--python <python>]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..");
const { values: a } = parseArgs({
  options: {
    char: { type: "string" },
    drawing: { type: "string" },
    matte: { type: "string" },
    ming: { type: "string" },
    fused: { type: "string" },
    crop: { type: "string", multiple: true, default: [] },
    out: { type: "string" },
    engine: { type: "string" },
    python: { type: "string", default: "python" },
  },
});
if (!a.char || !a.drawing || !a.out || !(a.ming || a.fused)) {
  console.error("usage: --char NAME --drawing PNG (--ming DIR | --fused PSD) --out DIR [--matte PNG] [--crop name=DIR] [--engine DIR] [--python EXE]");
  process.exit(2);
}

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status ?? r.error})`);
};

const config = path.join(here, "config", `${a.char}.json`);
const { id } = JSON.parse(fs.readFileSync(config, "utf8"));
const work = path.join(a.out, "work", id);
let fused = a.fused;
if (!fused) {
  fused = path.join(work, "fused.psd");
  run(process.execPath, [path.join(repo, "tools/evaluation/v3_ming_fuse.mjs"), "--ming-dir", a.ming, "--image", a.drawing, "--out", fused]);
}
run(process.execPath, [path.join(here, "psd.mjs"), "extract", fused, path.join(work, "fused")]);
run(a.python, ["-B", path.join(here, "build.py"), "--config", config, "--drawing", a.drawing, ...(a.matte ? ["--matte", a.matte] : []),
  "--fused", path.join(work, "fused"), ...a.crop.flatMap((c) => ["--crop", c]), "--out", a.out]);
run(process.execPath, [path.join(here, "psd.mjs"), "write", path.join(work, "psd.json"), path.join(a.out, "psd", `${id}.psd`)]);

if (a.engine) {
  for (const sub of ["src", "public"]) {
    const dest = path.join(a.engine, sub, "characters", id);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(path.join(a.out, "packs", id, sub, "characters", id), dest, { recursive: true });
  }
  console.log(`installed ${id} into ${a.engine} (restart the engine dev server)`);
}
