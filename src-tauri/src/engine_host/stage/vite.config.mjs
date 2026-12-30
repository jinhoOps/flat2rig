// Starts the engine with its own configuration, unchanged, and one more thing: its broadcast address (`/?obs=1&…`)
// answers with our page (`public/f2r/index.html`), which shows the engine's page as it is in a frame.
import { readFileSync } from "node:fs";
import engine from "../config/vite.config.ts";

const stage = {
  name: "flat2rig-stage",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const { pathname, searchParams } = new URL(req.url ?? "/", "http://localhost");
      if (pathname !== "/" || searchParams.get("obs") !== "1" || searchParams.has("f2rInner")) return next();
      try {
        const page = readFileSync("public/f2r/index.html");
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(page);
      } catch {
        next();
      }
    });
  },
};

export default { ...engine, plugins: [stage, ...(engine.plugins ?? [])] };
