// Local byte-for-byte regression check for behaviour-preserving changes.
//   node scripts/regression.mjs record   # run the release CLI and store the hashes
//   node scripts/regression.mjs check    # run it again and compare
// Inputs are private artwork under artifacts/ and ref/, so this never runs in CI; a job whose input
// is missing is reported as skipped. Only run-dependent `elapsedMs` values in stats.json are ignored.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const cli = resolve(root, "src-tauri/target/release/flat2rig-cli.exe");
const home = resolve(root, "artifacts/regression");
const manifestPath = join(home, "manifest.json");

const layers = (name) => `artifacts/v03-t12/layers/${name}`;
const himikan = "artifacts/v1/himikan-composite.png";
const ritteang = "artifacts/w2-eval/inputs/default-ritteang.png";
const sd2 = "ref/sutteang/no-use/sd/2_1788090415376.png";
const fromLayers = (name, ...flags) => ({
  input: layers(name),
  args: [...flags, "--pose-renders", "--from-layers", layers(name)],
});
const single = (input, ...flags) => ({ input, args: [...flags, input] });

const jobs = {
  "layers-haru": fromLayers("haru-psd", "--eval-holdout"),
  "layers-himikan": fromLayers("himikan-b1"),
  "layers-himikan-plain": fromLayers("himikan-b1", "--no-auto-glue"),
  "layers-himikan-uncoupled": fromLayers("himikan-b1", "--uncoupled"),
  "layers-himikan-legacy-eye": fromLayers("himikan-b1", "--legacy-eye"),
  "layers-himikan-no-hair-body": fromLayers("himikan-b1", "--no-hair-body"),
  "layers-st-himikan": fromLayers("st-himikan-b5"),
  "layers-st-sutteang": fromLayers("st-sutteang-b5"),
  "layers-sutteang": fromLayers("sutteang-psd"),
  "single-himikan": single(himikan, "--pose-renders", "--eval-holdout"),
  "single-ritteang": single(ritteang, "--pose-renders"),
  "single-sd2": single(sd2, "--pose-renders"),
  "single-sd2-no-lineart": single(sd2, "--no-lineart"),
  "single-sd2-no-rest-gate": single(sd2, "--lineart-no-rest-gate"),
  "single-sd2-legacy-eye": single(sd2, "--legacy-eye"),
  "single-sd2-uncoupled": single(sd2, "--uncoupled"),
  "single-sd2-hair-stage": single(sd2, "--stage", "hair_overlay"),
};

const withoutTimes = (v) =>
  Array.isArray(v)
    ? v.map(withoutTimes)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([k]) => k !== "elapsedMs")
            .map(([k, x]) => [k, withoutTimes(x)]),
        )
      : v;

function hashes(dir) {
  const out = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const bytes = readFileSync(path);
    const data =
      entry.name === "stats.json" ? JSON.stringify(withoutTimes(JSON.parse(bytes.toString()))) : bytes;
    out[path.slice(dir.length + 1).replaceAll("\\", "/")] = createHash("sha256")
      .update(data)
      .digest("hex");
  }
  return out;
}

const [mode, only] = process.argv.slice(2);
if (mode !== "record" && mode !== "check") {
  console.error("Usage: node scripts/regression.mjs record|check [job-name-substring]");
  process.exit(2);
}
mkdirSync(home, { recursive: true });
const known = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
let bad = 0;
for (const [name, { input, args }] of Object.entries(jobs)) {
  if (only && !name.includes(only)) continue;
  if (!existsSync(resolve(root, input))) {
    console.log(`SKIP ${name}: ${input} is missing`);
    continue;
  }
  const dir = join(home, "runs", name);
  rmSync(dir, { recursive: true, force: true });
  const t0 = Date.now();
  // The output directory is relative so that it cannot leak into the recorded files.
  const run = spawnSync(cli, [...args, `artifacts/regression/runs/${name}`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  const seconds = ((Date.now() - t0) / 1000).toFixed(1);
  // The CLI may exit non-zero after writing every file (failed gate): the code is part of the record.
  const now = { exit: run.status, files: existsSync(dir) ? hashes(dir) : {} };
  if (mode === "record") {
    known[name] = now;
    console.log(`REC  ${name} ${seconds}s exit ${now.exit}, ${Object.keys(now.files).length} files`);
    if (!Object.keys(now.files).length) {
      bad += 1;
      console.log(run.stderr.slice(-400));
    }
    continue;
  }
  const was = known[name];
  const names = was ? [...new Set([...Object.keys(was.files), ...Object.keys(now.files)])] : [];
  const diff = names.filter((f) => was.files[f] !== now.files[f]);
  const ok = was && was.exit === now.exit && diff.length === 0;
  if (!ok) bad += 1;
  console.log(
    `${ok ? "OK  " : "DIFF"} ${name} ${seconds}s${was ? "" : " (no record)"} exit ${now.exit}` +
      (diff.length ? `\n  ${diff.slice(0, 12).join("\n  ")}${diff.length > 12 ? `\n  … ${diff.length} files` : ""}` : ""),
  );
  if (run.status !== 0 && was?.exit !== run.status) console.log(run.stderr.slice(-600));
}
if (mode === "record") writeFileSync(manifestPath, JSON.stringify(known, null, 1));
process.exit(bad ? 1 : 0);
