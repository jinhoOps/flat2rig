// flat2rig's own idle cost, no engine: the welcome screen shown, then minimized.  node idle-case.mjs <flat2rig.exe> <suffix>
import { execFileSync, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [exe, suffix] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = spawn(path.resolve(exe), [], {
  stdio: "ignore",
  env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: path.join(os.tmpdir(), "f2r-perf-profile") },
});
const orca = (args) => execFileSync(`orca computer ${args} --app pid:${app.pid}`, { shell: true, encoding: "utf8" });
function measure(label, front) {
  execFileSync("powershell", ["-NoProfile", "-File", path.join(here, "measure.ps1"), "-Case", `${label}-${suffix}`,
    "-Roots", `f2r=${app.pid}`, "-Seconds", "40", "-Warmup", "5", "-Out", path.resolve(here, "../../artifacts/perf-out", `${label}-${suffix}.json`),
    ...(front ? ["-TopmostPid", String(app.pid)] : [])], { stdio: ["ignore", "ignore", "inherit"] });
}
try {
  await sleep(6000);
  measure("idle", true);
  const button = orca("get-app-state --no-screenshot").match(/^\s*(\d+) button 최소화/m)[1];
  orca(`click --no-screenshot --element-index ${button}`);
  await sleep(5000);
  measure("idle-minimized", false);
} finally {
  app.kill();
}
