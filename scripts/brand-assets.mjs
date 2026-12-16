import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// public/logo.svg is the only source: it gives the transparent marks and the art the mascot animates.
const logo = readFileSync(resolve("public/logo.svg"), "utf8");

const transparent = logo
  .replace('width="512" height="512"', 'width="80" height="80"')
  .replace(/<title>[\s\S]*?<\/title>/, "<title>flat2rig character mark</title>")
  .replace(/\s*<desc>[\s\S]*?<\/desc>/, "")
  .replace(/\s*<defs>[\s\S]*?<\/defs>/, "")
  .replace(/\s*<rect x="12" y="12" width="1000" height="1000" rx="210"[^>]*\/>/, "");
const reverse = transparent
  .replaceAll("#17151b", "#f6f7fa")
  .replaceAll("#ffffff", "#161920")
  .replaceAll("#2456d6", "#8eafff")
  .replace("<title>flat2rig character mark</title>", "<title>flat2rig reverse character mark</title>");
writeFileSync(resolve("public/brand/mark.svg"), transparent);
writeFileSync(resolve("public/brand/mark-reverse.svg"), reverse);

/** Subpaths of a logo group, moved into logo coordinates. */
function subpaths(id) {
  const [, dx, dy, scale, d] = logo.match(
    new RegExp(`<g id="${id}" transform="translate\\((\\S+) (\\S+)\\) scale\\((\\S+)\\)"[^>]*>\\s*<path d="([^"]+)"`),
  );
  return d
    .split(/(?=M)/)
    .filter((s) => s.trim())
    .map((sub) => {
      const box = [1e9, 1e9, -1e9, -1e9];
      let axis = 0;
      const moved = sub
        .trim()
        .replace(/,/g, " ")
        .replace(/-?\d+(?:\.\d+)?/g, (n) => {
          const v = Number(n) * Number(scale) + Number(axis ? dy : dx);
          box[axis] = Math.min(box[axis], v);
          box[axis + 2] = Math.max(box[axis + 2], v);
          axis = 1 - axis;
          return v.toFixed(1);
        });
      return { d: moved.replace(/\s+/g, " "), box };
    });
}

// The mascot draws its own eyes and mouth, so leave those out of its line art.
const FEATURES = [
  [370, 310, 445, 418],
  [522, 302, 602, 412],
  [442, 424, 528, 486],
];
const lines = subpaths("lineart").filter(
  ({ box }) => !FEATURES.some(([x0, y0, x1, y1]) => box[0] > x0 && box[1] > y0 && box[2] < x1 && box[3] < y1),
);
writeFileSync(
  resolve("src/brand/characterArt.ts"),
  `// Generated from public/logo.svg by scripts/brand-assets.mjs. Do not edit.
export const SILHOUETTE =
  "${subpaths("silhouette").map((s) => s.d).join(" ")}";
export const LINES =
  "${lines.map((s) => s.d).join(" ")}";
`,
);
console.log("Generated the brand marks and src/brand/characterArt.ts from public/logo.svg");
