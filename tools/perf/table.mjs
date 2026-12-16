// Prints every artifacts/perf-out/*.json as a markdown table: node table.mjs [dir]
import fs from "node:fs";
const dir = process.argv[2] ?? new URL("../../artifacts/perf-out/", import.meta.url);
const at = (f) => new URL(f, dir instanceof URL ? dir : `file:///${dir.replace(/\\/g, "/")}/`);
console.log("| case | CPU % | GPU % | RAM MB | CPU by group | GPU by group | page fps | system CPU % |\n|---|---|---|---|---|---|---|---|");
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
  const r = JSON.parse(fs.readFileSync(at(f), "utf8").replace(/^\uFEFF/, ""));
  const by = (k) => Object.entries(r.groups).filter(([, g]) => g[k] >= 0.05).map(([n, g]) => `${n} ${g[k]}`).join(", ");
  const fps = Object.entries(r.after ?? {}).map(([n, p]) => `${n} ${p.fps}`).join(", ") || "–";
  console.log(`| ${r.case} | ${r.cpuTotalPct} | ${r.gpuTotalPct} | ${r.ramTotalMB} | ${by("cpuPct")} | ${by("gpuPct")} | ${fps} | ${r.sysCpuPct} |`);
}
