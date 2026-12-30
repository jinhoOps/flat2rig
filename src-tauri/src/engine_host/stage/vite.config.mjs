// Starts the engine with its own configuration, unchanged, and one more thing: its broadcast address (`/?obs=1&…`)
// answers with our page (`public/f2r/index.html`), which shows the engine's page as it is in a frame.
// That page also has to know what the app says to `/api/agent/state`. The engine tells its broadcast page only while no
// camera is followed, so what is said is passed on here (`/f2r/said`, an event stream); the request itself goes on untouched.
import { readFileSync } from "node:fs";
import engine from "../config/vite.config.ts";

const pages = new Set();
/** Who is shown and what was last said of every part, for a page that is opened later. */
let now = { props: {} };

/** Sees the body of a request while the engine reads it. */
function overhear(req) {
  const chunks = [];
  const emit = req.emit;
  req.emit = function (event, ...args) {
    if (event === "data") chunks.push(Buffer.from(args[0]));
    if (event === "end") said(Buffer.concat(chunks).toString("utf8"));
    return emit.call(this, event, ...args);
  };
}

function said(text) {
  try {
    const { requestId, characterId, props: switched } = JSON.parse(text);
    if (characterId && characterId !== now.characterId) now = { characterId, props: {} };
    if (switched) now.props = { ...now.props, ...switched };
    if (!switched && !characterId && !String(requestId ?? "").startsWith("f2r-skill")) return;
    const line = `data: ${JSON.stringify({ requestId, characterId, props: switched })}\n\n`;
    for (const page of pages) page.write(line);
  } catch {
    // Not for us; the engine answers it.
  }
}

const stage = {
  name: "flat2rig-stage",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const { pathname, searchParams } = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "POST" && pathname === "/api/agent/state") {
        overhear(req);
        return next();
      }
      if (pathname === "/f2r/said") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
        res.write(`data: ${JSON.stringify(now)}\n\n`);
        pages.add(res);
        req.on("close", () => pages.delete(res));
        return;
      }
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
