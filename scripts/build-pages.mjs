import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const distDir = path.join(root, "dist");
const outDir = path.join(root, "dist-pages");

execSync("npm run build", { cwd: root, stdio: "inherit" });

fs.rmSync(outDir, { recursive: true, force: true });
fs.cpSync(distDir, outDir, { recursive: true });

const appHtml = path.join(outDir, "index.html");
const studioHtml = path.join(outDir, "studio.html");
const landingHtml = path.join(outDir, "landing.html");

if (!fs.existsSync(appHtml) || !fs.existsSync(landingHtml)) {
  throw new Error("Expected dist/index.html and dist/landing.html after vite build");
}

fs.renameSync(appHtml, studioHtml);
fs.renameSync(landingHtml, appHtml);
// GitHub serves 404.html at whatever path was asked for, so its relative links need a base.
const notFound = fs.readFileSync(appHtml, "utf8").replace("<head>", '<head>\n    <base href="/flat2rig/" />');
fs.writeFileSync(path.join(outDir, "404.html"), notFound);
fs.writeFileSync(path.join(outDir, ".nojekyll"), "");

console.log("GitHub Pages bundle ready at dist-pages/ (index.html = landing, studio.html = web studio, start.html = setup guide, brand.html = brand)");
