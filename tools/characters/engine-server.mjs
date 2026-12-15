// Start the user's LangCore checkout (unmodified) on 127.0.0.1 and stop it again. Black box: only its CLI is used.
import { spawn } from "node:child_process";
import path from "node:path";

export async function startEngine(dir, url) {
  const u = new URL(url);
  const probe = () => fetch(url).then((r) => r.ok, () => false);
  if (await probe()) throw new Error(`something already listens on ${url}; stop it first (new rig.json files need a restart)`);
  const child = spawn(
    process.execPath,
    [path.join("node_modules", "vite", "bin", "vite.js"), "--config", "config/vite.config.ts", "--host", "127.0.0.1", "--port", u.port, "--strictPort"],
    { cwd: dir, stdio: "ignore" },
  );
  for (let i = 0; i < 120; i++) {
    if (await probe()) return { stop: () => child.kill() };
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error("engine did not start");
}
