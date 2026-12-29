/**
 * LangCore Live2D Studio (AGPL-3.0, installed by the user, never shipped with flat2rig): typed
 * wrappers for `src-tauri/src/engine_host`. Install progress arrives as `task-progress` events
 * with the given job id (`listenTaskProgress` in `native.ts`).
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { PackWear } from "./engine-live/wear";

export type EngineState = "not_installed" | "incomplete" | "installed" | "running";

export interface EngineTool {
  found: boolean;
  version: string | null;
  supported: boolean;
}

export interface EngineStatus {
  state: EngineState;
  installDir: string;
  installedCommit: string | null;
  pinnedCommit: string;
  /** Installed by flat2rig; only then can it be uninstalled. */
  managed: boolean;
  node: EngineTool;
  npm: EngineTool;
  port: number | null;
  baseUrl: string | null;
  license: { code: string; characters: string; sourceUrl: string };
}

export interface EnginePackFile {
  /** `src/characters/<id>/pack.json` or `public/characters/<id>/{rig.json,avatar.png,parts/*.png}`. */
  path: string;
  base64: string;
}

/** One step of a pack's motion: a `/api/agent/perform` clip, with the arm drawings it starts with. */
export interface PackMotionClip {
  /** The character's own sides; an arm left out is clasped. */
  arms?: { L?: "rest" | "clasped" | "open"; R?: "rest" | "clasped" | "open" };
  keyframes: { t: number; ease?: "linear" | "easeIn" | "easeOut" | "easeInOut"; params: Record<string, number> }[];
}

/** A movement of a pack's own, played through the engine without a camera. */
export interface PackMotion {
  id: string;
  name: string;
  /** Plays again from the start until stopped. */
  loop: boolean;
  clips: PackMotionClip[];
}

export interface EnginePackSummary {
  id: string;
  name: string | null;
  hasManifest: boolean;
  hasRig: boolean;
  partCount: number;
  /** It draws a smiling eye. */
  smile: boolean;
  /** It has cheek colour of its own. */
  blush: boolean;
  /** Has arm parts of its own, which arm tracking can move. */
  arms?: boolean;
  /** Has both open-arm drawings (`arm_L_open`, `arm_R_open`). */
  openArms?: boolean;
  /** Has both arms-down drawings (`arm_L_rest`, `arm_R_rest`). */
  restArms?: boolean;
  /** Has the hoodie's side sleeves as parts of their own, which hide while that arm is raised. */
  sleeveParts?: boolean;
  /** The angles (degrees, 0 straight down) its arm drawings are drawn at: `flat2rig.armPoses`. */
  armPoseDeg?: { rest?: number; clasped?: number; open?: { angle?: number; min?: number; max?: number; ref?: number } };
  /** How far its arms may turn; without it the app's default. */
  armMax?: number;
  /** Movements to play without a camera (`flat2rig.motions`). */
  motions?: PackMotion[];
  /** The ids of its rig's parts. */
  parts?: string[];
  /** Those of them its rig starts without (`visible: false`). */
  hidden?: string[];
  /** Accessories and clothes to switch while live (`flat2rig.wear`). */
  wear?: PackWear;
  /** When the pack was put in (ms since the epoch). */
  modified?: number | null;
}

/** JSON the engine's agent API answers with. */
export type EngineAgentReply = Record<string, unknown>;

export const ENGINE_DESKTOP_ONLY = "LangCore 엔진은 데스크톱 앱에서 쓸 수 있습니다.";

function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) return Promise.reject(new Error(ENGINE_DESKTOP_ONLY));
  return invoke<T>(command, args);
}

export function engineStatus(installDir?: string): Promise<EngineStatus> {
  return call("engine_status", { installDir: installDir ?? null });
}

/** `acceptedLicense` must come from an explicit user consent; the Rust side refuses otherwise. */
export function engineInstall(options: {
  acceptedLicense: boolean;
  jobId: number;
  installDir?: string;
}): Promise<EngineStatus> {
  return call("engine_install", {
    installDir: options.installDir ?? null,
    acceptedLicense: options.acceptedLicense,
    jobId: options.jobId,
  });
}

export function engineCancel(jobId: number): Promise<void> {
  return call("engine_cancel", { jobId });
}

export function engineStart(installDir?: string): Promise<EngineStatus> {
  return call("engine_start", { installDir: installDir ?? null });
}

export function engineStop(): Promise<EngineStatus> {
  return call("engine_stop");
}

export function engineUninstall(installDir?: string): Promise<EngineStatus> {
  return call("engine_uninstall", { installDir: installDir ?? null });
}

/** Writes an `f2r-` pack, replacing an older version, and restarts a running engine. */
export function engineInstallPack(
  packId: string,
  files: EnginePackFile[],
  installDir?: string,
): Promise<EngineStatus> {
  return call("engine_install_pack", { packId, files, installDir: installDir ?? null });
}

export function engineRemovePack(packId: string, installDir?: string): Promise<EngineStatus> {
  return call("engine_remove_pack", { packId, installDir: installDir ?? null });
}

/** Adds Chloe again after the user deleted her. */
export function engineRestoreChloe(installDir?: string): Promise<EngineStatus> {
  return call("engine_restore_chloe", { installDir: installDir ?? null });
}

export function engineListPacks(installDir?: string): Promise<EnginePackSummary[]> {
  return call("engine_list_packs", { installDir: installDir ?? null });
}

/** Installs every `f2r-` pack in a folder with the engine layout; returns their ids. */
export function engineImportPacks(folder: string, installDir?: string): Promise<string[]> {
  return call("engine_import_packs", { folder, installDir: installDir ?? null });
}

/** The files of a result folder that the editor can open again (its top and `psd/`). */
export function engineCharacterSources(folder: string): Promise<{ flat2rig: string | null; psd: string | null }> {
  return call("engine_character_sources", { folder });
}

/** Sections of the setup page that the app may open; the Rust side has the same list. */
export const GUIDE_ANCHORS = ["node", "engine", "broadcast", "faq"] as const;
export type GuideAnchor = (typeof GUIDE_ANCHORS)[number];

/** Fixed pages only: the Node.js installer, the LangCore source, the running studio, our setup page, or our latest release. */
export function engineOpenLink(target: "nodejs" | "source" | "studio" | "releases"): Promise<void>;
export function engineOpenLink(target: "guide", anchor?: GuideAnchor): Promise<void>;
export function engineOpenLink(target: string, anchor?: GuideAnchor): Promise<void> {
  return call("engine_open_link", anchor ? { target, anchor } : { target });
}

export function engineAgentStatus(): Promise<EngineAgentReply> {
  return call("engine_agent_status");
}

export function engineAgentState(body: Record<string, unknown>): Promise<EngineAgentReply> {
  return call("engine_agent_state", { body });
}

export function engineAgentPerform(body: Record<string, unknown>): Promise<EngineAgentReply> {
  return call("engine_agent_perform", { body });
}

export function engineAgentInterrupt(
  body: Record<string, unknown> = {},
): Promise<EngineAgentReply> {
  return call("engine_agent_interrupt", { body });
}

export type EngineBridge = "obs-status" | "iphone-status" | "iphone-connect" | "iphone-disconnect" | "iphone-control";

/** The engine's OBS and iPhone bridges. */
export function engineBridge(target: EngineBridge, body?: Record<string, unknown>): Promise<EngineAgentReply> {
  return call("engine_bridge", { target, body: body ?? null });
}

/** Avatar (base64 PNG) and rig of an installed pack. */
export function enginePackPreview(packId: string, installDir?: string): Promise<{ avatar: string | null; rig: string | null }> {
  return call("engine_pack_preview", { packId, installDir: installDir ?? null });
}
