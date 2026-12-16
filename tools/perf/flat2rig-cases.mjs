// Cases A (live view), A-minimized, AC (live view + pet), C (pet, welcome screen shown) and C-minimized for one flat2rig exe:
//   node flat2rig-cases.mjs <flat2rig.exe> <suffix>
// Uses its own WebView2 profile, so another running flat2rig and the user's settings are left alone, and drives
// the window through `orca computer` (the engine must be installed and hold the PERF_CHARACTER pack).
import { execFileSync, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const [exe, suffix] = process.argv.slice(2);
const character = (process.env.PERF_CHARACTER || "sori").replace(/^f2r-f2r-/, "f2r-");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = spawn(path.resolve(exe), [], {
  stdio: "ignore",
  env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: path.join(os.tmpdir(), "f2r-perf-profile") },
});
const orca = (args) => execFileSync(`orca computer ${args} --app pid:${app.pid}`, { shell: true, encoding: "utf8" });
let main = "";
const inMain = () => (main ? `--window-id ${main}` : "");
const tree = () => orca(`get-app-state --no-screenshot ${inMain()}`).split("\n");
/** Index of the first element named `name`, looking from the line that contains `after`. */
async function find(name, after = "") {
  for (let i = 0; i < 30; i++) {
    const lines = tree();
    const from = after ? lines.findIndex((l) => l.includes(after)) : 0;
    const hit = from >= 0 && lines.slice(from).map((l) => l.trim().match(/^(\d+) (.*?)(, .*)?$/)).find((m) => m && m[2] === name);
    if (hit) return hit[1];
    await sleep(1000);
  }
  throw new Error(`no element "${name}" in:\n${orca("list-windows")}${tree().join("\n").slice(-1500)}`);
}
const click = async (name, after) => orca(`click --no-screenshot ${inMain()} --element-index ${await find(name, after)}`);
function measure(label, seconds = 60, front = true) {
  const out = path.resolve(here, "../../artifacts/perf-out", `${label}-${suffix}.json`);
  execFileSync("powershell", ["-NoProfile", "-File", path.join(here, "measure.ps1"), "-Case", `${label}-${suffix}`,
    "-Roots", `f2r=${app.pid}`, "-Seconds", String(seconds), "-Warmup", "8", "-Out", out,
    ...(front ? ["-TopmostPid", String(app.pid)] : [])], { stdio: ["ignore", "ignore", "inherit"] });
  console.log("done", label);
}
try {
  await sleep(6000);
  main = orca("list-windows").match(/id:(\d+) "flat2rig" /)[1];
  const view = await find("메뉴 항목 보기");
  orca(`perform-secondary-action --no-screenshot ${inMain()} --element-index ${view} --action Expand`);
  await click("메뉴 항목 라이브 엔진 (LangCore)…");
  await click("단추 무대에서 보기", `목록 항목 ${character}무대`);
  await sleep(30000);
  measure("A");
  await click("button 최소화");
  await sleep(5000);
  measure("A-minimized", 40, false);
  // The window stays minimized from here on; its buttons still work.
  await click("단추 데스크톱 펫으로 띄우기");
  await sleep(20000);
  measure("AC");
  await click("단추 닫기", "그룹 root");
  await sleep(3000);
  measure("C");
  await click("button 최소화");
  await sleep(5000);
  measure("C-minimized", 40, false);
} finally {
  app.kill();
}
