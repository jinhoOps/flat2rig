#!/usr/bin/env node
// Builds the signed Windows MSI on this PC and writes the in-app updater's latest.json beside it.
// The signing key stays on this PC (~/.tauri/flat2rig.key); it is never committed or uploaded.
//
//   node tools/release/build-local.mjs <notes.md>
//
// Upload afterwards: the .msi, its .msi.sig and latest.json, to the release tagged v<version>.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const version = conf.version;
const keyPath = process.env.FLAT2RIG_SIGNING_KEY ?? join(homedir(), ".tauri", "flat2rig.key");
if (!existsSync(keyPath)) throw new Error(`No signing key at ${keyPath}`);
const notesPath = process.argv[2];
const notes = notesPath ? readFileSync(notesPath, "utf8").trim() : `flat2rig ${version}`;

execFileSync(
  process.execPath,
  [join(root, "node_modules/@tauri-apps/cli/tauri.js"), "build", "--bundles", "msi", "--config", JSON.stringify({ bundle: { createUpdaterArtifacts: true } })],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath, "utf8"),
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
    },
  },
);

const dir = join(root, "src-tauri/target/release/bundle/msi");
const msi = `${conf.productName}_${version}_x64_en-US.msi`;
const signature = readFileSync(join(dir, `${msi}.sig`), "utf8").trim();
const latest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature,
      url: `https://github.com/jinhoOps/flat2rig/releases/download/v${version}/${msi}`,
    },
  },
};
writeFileSync(join(dir, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
console.log(`\nUpload from ${dir}:\n  ${msi}\n  ${msi}.sig\n  latest.json`);
