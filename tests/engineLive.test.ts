import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineStatus } from "../src/engineHost";
import type { Project } from "../src/types";
import {
  controlParams,
  explainError,
  latestOnly,
  nodeProblem,
  packSources,
  pickCharacter,
  sameSources,
  setupView,
  stagePointer,
  statusExpressions,
  talkClip,
  clipFrom,
  keyframesAt,
  motionPlace,
  motionSeconds,
} from "../src/engine-live/logic";
import * as store from "../src/engine-live/store";
import { ARM_MAX } from "../src/cast/arms";

const host = vi.hoisted(() => ({
  engineStatus: vi.fn(),
  engineInstall: vi.fn(),
  engineCancel: vi.fn(async () => {}),
  engineStart: vi.fn(),
  engineBridge: vi.fn(async (): Promise<unknown> => ({})),
  engineStop: vi.fn(),
  engineUninstall: vi.fn(),
  engineInstallPack: vi.fn(),
  engineListPacks: vi.fn(async (): Promise<unknown[]> => []),
  engineImportPacks: vi.fn(),
  engineAgentStatus: vi.fn(),
  engineAgentState: vi.fn(async () => ({})),
  engineAgentPerform: vi.fn(async () => ({})),
  engineAgentInterrupt: vi.fn(async () => ({})),
}));
vi.mock("../src/engineHost", () => host);
vi.mock("../src/native", () => ({
  base64: () => "AA==",
  listenTaskProgress: () => () => {},
  closePetWindow: async () => ({ open: false }),
}));
const pack = vi.hoisted(() => ({ buildEnginePack: vi.fn() }));
vi.mock("../src/engine-pack", () => pack);

const tool = { found: true, version: "24.0.0", supported: true };
const status = (patch: Partial<EngineStatus> = {}): EngineStatus => ({
  state: "installed",
  installDir: "C:/engine",
  installedCommit: null,
  pinnedCommit: "x",
  managed: true,
  node: tool,
  npm: tool,
  port: null,
  baseUrl: null,
  license: { code: "AGPL-3.0", characters: "", sourceUrl: "" },
  ...patch,
});
const running = status({ state: "running", port: 17431, baseUrl: "http://127.0.0.1:17431" });
const clients = (...ids: string[]) => ({
  clients: ids.map((clientId) => ({ clientId, expressions: ["default", "happy"] })),
});
const project = { name: "p", parts: [], landmarks: {}, width: 1, height: 1 } as unknown as Project;

beforeEach(() => {
  vi.clearAllMocks();
  store.resetEngineStore();
});

describe("setup screen state", () => {
  it("maps the engine status to one screen", () => {
    expect(setupView(null, false)).toBe("checking");
    expect(setupView(null, true)).toBe("installing");
    expect(setupView(status({ state: "not_installed" }), false)).toBe("install");
    expect(setupView(status(), false)).toBe("ready");
    expect(setupView(running, false)).toBe("running");
    expect(setupView(status({ state: "incomplete" }), false)).toBe("broken");
    expect(setupView(status({ state: "incomplete", managed: false }), false)).toBe("external-broken");
    const old = { found: true, version: "20.1.0", supported: false };
    expect(setupView(status({ state: "not_installed", node: old }), false)).toBe("node");
    expect(nodeProblem(status({ node: old }))).toContain("20.1.0");
    expect(nodeProblem(status({ node: { found: false, version: null, supported: false } }))).toContain(
      "Node.js가 없습니다",
    );
  });

  it("shows the short reason first and keeps the log for details", () => {
    expect(explainError("npm ci가 실패했습니다.\nline 1\nline 2")).toEqual({
      summary: "npm ci가 실패했습니다.",
      detail: "line 1\nline 2",
    });
    const long = explainError(`엔진에 요청할 수 없습니다: ${"x".repeat(200)}`);
    expect(long.summary).toBe("엔진에 요청할 수 없습니다");
    expect(long.detail).toHaveLength(200);
    expect(explainError(new Error("x".repeat(300))).summary.length).toBeLessThanOrEqual(140);
  });
});

describe("controls", () => {
  it("holds only what the user is driving", () => {
    expect(controlParams("auto", { headX: 10 }, { x: 1, y: 1 })).toBeNull();
    expect(controlParams("manual", {}, null)).toBeNull();
    expect(controlParams("manual", { headX: 10, eyes: 0 }, null)).toEqual({
      ParamAngleX: 10,
      ParamEyeLOpen: 0,
      ParamEyeROpen: 0,
    });
    expect(controlParams("mouse", {}, null)).toBeNull();
    expect(controlParams("mouse", {}, { x: 1, y: -2 })).toMatchObject({
      ParamAngleX: 30,
      ParamAngleY: 30,
      ParamEyeBallX: 1,
      ParamEyeBallY: 1,
    });
    expect(stagePointer(150, 50, { left: 100, top: 0, width: 100, height: 100 })).toEqual({
      x: 0,
      y: 0,
    });
    const talk = talkClip().keyframes;
    expect(talk.at(-1)?.params.ParamMouthOpenY).toBe(0);
    expect(talk.at(-1)?.t).toBeGreaterThan(4.5);
    expect(talk.at(-1)?.t).toBeLessThan(5.5);
    expect(new Set(talk.map((k) => JSON.stringify(k.params))).size).toBeGreaterThan(4);
    expect(talk.every((k, i) => !i || k.t > talk[i - 1].t)).toBe(true);
    expect(statusExpressions(clients("a", "b"))).toEqual(["default", "happy"]);
  });

  it("sends only the newest value while a request is in flight", async () => {
    const sent: number[] = [];
    let release = () => {};
    const send = latestOnly(async (v: number) => {
      sent.push(v);
      await new Promise<void>((resolve) => (release = resolve));
    }, 0);
    send(1);
    send(2);
    send(3);
    release();
    await vi.waitFor(() => expect(sent).toEqual([1, 3]));
    release();
  });

  it("knows when a project no longer matches its pack", () => {
    const before = packSources(project);
    expect(sameSources(before, packSources({ ...project, activeExpressionId: "b" }))).toBe(true);
    expect(sameSources(before, packSources({ ...project, parts: [] }))).toBe(false);
  });
});

describe("the streamer's arms", () => {
  const sent = () => (host.engineAgentState.mock.calls as unknown as [{ params: unknown }][]).map(([body]) => body.params);

  it("sends a movement, not the tremble of a held arm, and always the way back to 0", async () => {
    vi.useFakeTimers();
    const set = async (ParamArmL: number, ParamArmR: number) => {
      store.setArms({ ParamArmL, ParamArmR });
      await vi.advanceTimersByTimeAsync(100);
    };
    await set(0.2, 0.01);
    await set(0.21, 0.01);
    await set(0.2, 0.02);
    expect(sent()).toEqual([{ ParamArmL: 0.2, ParamArmR: 0.01 }]);
    await set(0.22, 0.01);
    await set(0.22, 0);
    expect(sent().slice(1)).toEqual([
      { ParamArmL: 0.22, ParamArmR: 0.01 },
      { ParamArmL: 0.22, ParamArmR: 0 },
    ]);
    for (const limit of [ARM_MAX, -ARM_MAX]) {
      const near = limit - Math.sign(limit) * 0.01;
      await set(near, 0);
      await set(limit, 0);
      await set(near, 0);
      expect(sent().at(-1)).toEqual({ ParamArmL: limit, ParamArmR: 0 });
    }
    store.setArms(null);
    await vi.advanceTimersByTimeAsync(100);
    expect(sent().at(-1)).toBeNull();
    vi.useRealTimers();
  });
});

describe("a character's own arm limit and open arms", () => {
  const bodies = () => (host.engineAgentState.mock.calls as unknown as [Record<string, unknown>][]).map(([b]) => b);
  const props = () => bodies().filter((b) => b.props).map((b) => b.props);
  const open = { arm_L: false, arm_R: false, arm_L_open: true, arm_R_open: true };
  const clasped = { arm_L: true, arm_R: true, arm_L_open: false, arm_R_open: false };
  const rest = { ParamArmL: 0, ParamArmR: 0 };
  const still = ["rest", "rest"] as const;
  const opened = ["open", "open"] as const;
  const tick = (ms = 100) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(async () => {
    vi.useFakeTimers();
    host.engineStatus.mockResolvedValue(running);
    host.engineListPacks.mockResolvedValue([
      { id: "f2r-open", openArms: true, armMax: 0.8 },
      { id: "f2r-other", openArms: true },
      { id: "f2r-three", openArms: true, restArms: true },
      { id: "f2r-rest", restArms: true },
      { id: "f2r-plain" },
    ]);
    await store.refreshStatus();
    store.selectCharacter("f2r-open");
  });
  afterEach(() => vi.useRealTimers());

  it("reaches the character's limit exactly, not the default one", async () => {
    const sent = () => bodies().at(-1)?.params;
    store.setArms({ ParamArmL: 0.79, ParamArmR: 0 });
    await tick();
    store.setArms({ ParamArmL: 0.8, ParamArmR: 0 });
    await tick();
    expect(sent()).toEqual({ ParamArmL: 0.8, ParamArmR: 0 });
    store.setArms({ ParamArmL: 0.79, ParamArmR: 0 });
    await tick();
    expect(sent()).toEqual({ ParamArmL: 0.8, ParamArmR: 0 });
  });

  it("switches at once on a change and repeats it", async () => {
    store.setArms(rest);
    await tick();
    expect(props()).toEqual([]);
    store.setArms(rest, [...opened]);
    await tick();
    expect(props()).toEqual([open]);
    await tick(store.PROPS_MS);
    expect(props()).toEqual([open, open]);
    store.setArms(rest, [...still]);
    await tick();
    expect(props().at(-1)).toEqual(clasped);
    await tick(store.PROPS_MS);
    expect(props()).toHaveLength(4);
  });

  it("puts the clasped arms back when following stops, once more a moment later, and nothing after", async () => {
    store.setArms(rest, [...opened]);
    await tick();
    store.setArms(null);
    await tick();
    expect(props()).toEqual([open, clasped]);
    // The engine's pages put back what they mirrored from the closed camera window.
    await tick(store.PROPS_MS * 3);
    expect(props()).toEqual([open, clasped, clasped]);
    // Letting go again without following sends nothing.
    store.setArms(null);
    await tick(store.PROPS_MS * 2);
    expect(props()).toHaveLength(3);
  });

  it("does not put the clasped arms back over arms followed again", async () => {
    store.setArms(rest, [...opened]);
    await tick();
    store.setArms(null);
    await tick();
    store.setArms(rest, [...opened]);
    await tick(store.PROPS_MS + 100);
    expect(props().at(-1)).toEqual(open);
  });

  it("puts the clasped arms back before another character is shown", async () => {
    store.setArms(rest, [...opened]);
    await tick();
    host.engineAgentState.mockClear();
    await store.castCharacter("f2r-plain");
    expect(bodies().slice(0, 2)).toEqual([{ props: clasped }, { characterId: "f2r-plain" }]);
    await tick(store.PROPS_MS * 2);
    expect(props()).toEqual([clasped]);
    // Back again, still holding the hands apart.
    await store.castCharacter("f2r-open");
    await tick(store.PROPS_MS);
    expect(props().at(-1)).toEqual(open);
  });

  it("switches each arm's three drawings and repeats them", async () => {
    store.selectCharacter("f2r-three");
    const L = (p: Record<string, boolean>) => [p.arm_L, p.arm_L_open, p.arm_L_rest];
    const R = (p: Record<string, boolean>) => [p.arm_R, p.arm_R_open, p.arm_R_rest];
    store.setArms(rest, ["rest", "open"]);
    await tick();
    const sent = props().at(-1) as Record<string, boolean>;
    expect(L(sent)).toEqual([false, false, true]);
    expect(R(sent)).toEqual([false, true, false]);
    store.setArms(rest, ["clasped", "clasped"]);
    await tick();
    const clasp = props().at(-1) as Record<string, boolean>;
    expect([L(clasp), R(clasp)]).toEqual([[true, false, false], [true, false, false]]);
    await tick(store.PROPS_MS);
    expect(props().at(-1)).toEqual(clasp);
    // Exactly one part per arm, always.
    for (const p of props() as Record<string, boolean>[]) {
      expect(L(p).filter(Boolean)).toHaveLength(1);
      expect(R(p).filter(Boolean)).toHaveLength(1);
    }
  });

  it("falls back to the clasped arms for a drawing the pack does not have", async () => {
    // Open arms only: rest shows the clasped arms.
    store.setArms(rest, ["open", "rest"]);
    await tick();
    expect(props().at(-1)).toEqual({ arm_L: false, arm_R: true, arm_L_open: true, arm_R_open: false });
    // Rest arms only: open shows the clasped arms, rest the rest ones.
    store.selectCharacter("f2r-rest");
    store.setArms(rest, ["open", "rest"]);
    await tick(store.PROPS_MS);
    expect(props().at(-1)).toEqual({ arm_L: true, arm_R: false, arm_L_rest: false, arm_R_rest: true });
  });

  it("sends a pack with rest arms its rest drawings at once, not only after a change", async () => {
    store.selectCharacter("f2r-three");
    store.setArms(rest, [...still]);
    await tick();
    expect(props().at(-1)).toMatchObject({ arm_L_rest: true, arm_R_rest: true, arm_L: false });
  });

  it("puts the clasped arms back when following stops, whatever drawing was shown", async () => {
    store.selectCharacter("f2r-three");
    store.setArms(rest, [...still]);
    await tick();
    store.setArms(null);
    await tick(store.PROPS_MS * 2);
    expect(props().at(-1)).toEqual({
      arm_L: true, arm_R: true, arm_L_open: false, arm_R_open: false, arm_L_rest: false, arm_R_rest: false,
    });
  });

  it("never sends props for a character without extra arm drawings", async () => {
    store.selectCharacter("f2r-plain");
    store.setArms(rest, [...opened]);
    await tick(store.PROPS_MS * 2);
    store.setArms(rest, [...still]);
    store.setArms(null);
    await tick();
    await store.castCharacter("f2r-plain");
    expect(props()).toEqual([]);
  });
});

describe("our smiling faces", () => {
  const shut = { ParamEyeLOpen: 0, ParamEyeROpen: 0, ParamEyeLSmile: 3, ParamEyeRSmile: 3 };
  const open = { ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeLSmile: 0, ParamEyeRSmile: 0 };
  const smile = { id: "smile", blush: false } as const;
  // A laugh pins the mouth shape, or face tracking puckers the open mouth.
  const laughMouth = { ParamMouthOpenY: 1, ParamMouthForm: 0, ParamMouthFunnel: 0, ParamMouthPucker: 0 };
  const sent = () => (host.engineAgentState.mock.calls as unknown as [{ params: unknown }][]).map((c) => c[0].params);

  it("lie over every movement mode, and take the eyes from the eye slider", () => {
    expect(controlParams("auto", {}, null, smile)).toEqual(shut);
    expect(controlParams("mouse", {}, { x: 1, y: 0 }, smile)).toMatchObject({ ...shut, ParamAngleX: 30 });
    expect(controlParams("manual", { eyes: 0.5, headX: 10 }, null, smile)).toEqual({ ...shut, ParamAngleX: 10 });
    const laugh = controlParams("manual", { mouth: 0.2, headZ: 5 }, null, { id: "laugh", blush: false });
    expect(laugh).toEqual({ ...shut, ...laughMouth, ParamAngleZ: -7 });
    expect(controlParams("auto", {}, null, { id: "laugh", blush: true })).toMatchObject({ ParamCheek: 1 });
  });

  it("open the eyes once when switched off, then hand the parameters back", async () => {
    vi.useFakeTimers();
    try {
      await store.toggleSmile("smile");
      await vi.advanceTimersByTimeAsync(100);
      await store.toggleSmile("smile");
      await vi.advanceTimersByTimeAsync(store.BACK_MS + 100);
      expect(sent()).toEqual([shut, open, null]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bring a laughing mouth and head back to rest before letting go", async () => {
    vi.useFakeTimers();
    try {
      await store.toggleSmile("laugh");
      await vi.advanceTimersByTimeAsync(100);
      await store.toggleSmile("laugh");
      await vi.advanceTimersByTimeAsync(store.BACK_MS + 100);
      expect(sent()).toEqual([
        { ...shut, ...laughMouth, ParamAngleZ: -7 },
        { ...open, ParamMouthOpenY: 0, ParamAngleZ: 0 },
        null,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("give way to an engine expression and replace it", async () => {
    await store.setExpression("happy");
    await store.toggleSmile("laugh");
    expect(store.getEngineState()).toMatchObject({ smile: "laugh", expression: "default" });
    expect(host.engineAgentState).toHaveBeenLastCalledWith({ expression: "default", params: expect.objectContaining(shut) });
    await store.setExpression("happy");
    expect(store.getEngineState()).toMatchObject({ smile: null, expression: "happy" });
    expect(host.engineAgentState).toHaveBeenLastCalledWith({
      expression: "happy",
      params: { ...open, ParamMouthOpenY: 0, ParamAngleZ: 0 },
    });
    store.closeStage();
  });
});

describe("live pipeline", () => {
  const built = { packId: "f2r-p", files: [{ path: "a", bytes: new Uint8Array() }], issues: [] };

  it("sends the user to setup when the engine is not installed", async () => {
    host.engineStatus.mockResolvedValue(status({ state: "not_installed" }));
    expect(await store.goLive(project)).toBe("setup");
    expect(pack.buildEnginePack).not.toHaveBeenCalled();
    expect(store.getEngineState().live.phase).toBe("off");
  });

  it("stops at errors in the pack and keeps warnings", async () => {
    host.engineStatus.mockResolvedValue(status());
    pack.buildEnginePack.mockResolvedValue({
      packId: "f2r-p",
      files: [],
      issues: [{ severity: "error", code: "no_face", message: "얼굴 파츠가 없습니다." }],
    });
    expect(await store.goLive(project)).toBe("failed");
    expect(store.getEngineState().live).toMatchObject({ phase: "failed", step: "build" });
    expect(store.getEngineState().live.issues).toHaveLength(1);
    expect(host.engineInstallPack).not.toHaveBeenCalled();
  });

  it("installs the pack, opens the stage, selects the character and notices a dead engine", async () => {
    host.engineStatus.mockResolvedValue(status());
    host.engineStart.mockResolvedValue(running);
    host.engineListPacks.mockResolvedValue([{ id: "f2r-p" }]);
    host.engineAgentStatus.mockRejectedValueOnce("엔진이 실행 중이 아닙니다.");
    pack.buildEnginePack.mockResolvedValue(built);

    expect(await store.goLive(project)).toBe("live");
    expect(host.engineInstallPack).toHaveBeenCalledWith(
      "f2r-p",
      [{ path: "a", base64: "AA==" }],
      undefined,
    );
    expect(store.getEngineState().live).toMatchObject({
      phase: "working",
      step: "stage",
      stageKey: 1,
      baseUrl: running.baseUrl,
    });

    host.engineAgentStatus.mockResolvedValueOnce(clients()).mockResolvedValue(clients("studio-1"));
    await store.connectStage({ pollMs: 1 });
    expect(host.engineAgentState).toHaveBeenNthCalledWith(1, { characterId: "f2r-p" });
    expect(host.engineAgentState).toHaveBeenNthCalledWith(2, { expression: "default", params: null });
    expect(store.getEngineState()).toMatchObject({
      character: "f2r-p",
      expressions: ["default", "happy"],
      live: { phase: "live" },
    });

    host.engineAgentStatus.mockRejectedValue("엔진이 실행 중이 아닙니다.");
    await store.checkAlive();
    expect(store.getEngineState().live.phase).toBe("failed");
    expect(store.getEngineState().live.error?.summary).toBe("엔진이 꺼졌습니다.");
  });

  it("waits through requests that time out while the engine bundles", async () => {
    host.engineStatus.mockResolvedValue(running);
    host.engineStart.mockResolvedValue(running);
    host.engineAgentStatus.mockResolvedValue(clients());
    await store.showCharacter("f2r-a");
    host.engineAgentStatus
      .mockRejectedValueOnce("엔진에 요청할 수 없습니다: timeout: global")
      .mockResolvedValue(clients("studio-9"));
    await store.connectStage({ pollMs: 1 });
    expect(store.getEngineState().live.phase).toBe("live");

    host.engineAgentStatus.mockRejectedValueOnce("timeout").mockResolvedValue(clients("studio-9"));
    await store.checkAlive();
    expect(store.getEngineState().live.phase).toBe("live");
  });

  it("gives up on a stage that never connects", async () => {
    host.engineStatus.mockResolvedValue(running);
    host.engineStart.mockResolvedValue(running);
    host.engineAgentStatus.mockResolvedValue(clients());
    await store.showCharacter("f2r-a");
    await store.connectStage({ pollMs: 1, timeoutMs: 5 });
    expect(store.getEngineState().live.phase).toBe("failed");
  });

  it("reports a cancelled install as a notice, not an error", async () => {
    host.engineStatus.mockResolvedValue(status({ state: "not_installed" }));
    host.engineInstall.mockRejectedValue("엔진 설치를 취소했습니다.");
    await store.installEngine();
    expect(store.getEngineState()).toMatchObject({
      install: null,
      error: null,
      notice: "설치를 취소했습니다.",
    });
  });
});

describe("pickCharacter: Chloe is the default, never an engine built-in", () => {
  const ids = (...list: string[]) => list.map((id) => ({ id }));
  it("keeps the saved character while it is installed", () => {
    expect(pickCharacter(ids("ai-claude", "f2r-chloe", "f2r-mine"), "f2r-mine")).toBe("f2r-mine");
  });
  it("falls back to Chloe when nothing or a missing id was saved", () => {
    const packs = ids("ai-claude", "f2r-a", "f2r-chloe", "langcore");
    expect(pickCharacter(packs, undefined)).toBe("f2r-chloe");
    expect(pickCharacter(packs, "f2r-gone")).toBe("f2r-chloe");
  });
  it("without Chloe takes one of the user's own, not an engine character", () => {
    expect(pickCharacter(ids("ai-claude", "f2r-mine", "kuroha"), undefined)).toBe("f2r-mine");
  });
  it("leaves the choice open when only engine characters exist", () => {
    expect(pickCharacter(ids("ai-claude", "langcore"), "f2r-gone")).toBeUndefined();
  });
});

describe("the engine is told Chloe when the saved character is gone", () => {
  it("sends Chloe, not the engine default, for a stale saved id", async () => {
    host.engineStatus.mockResolvedValue(running);
    host.engineListPacks.mockResolvedValue([{ id: "ai-claude" }, { id: "f2r-chloe" }, { id: "f2r-mine" }]);
    await store.refreshStatus();
    store.selectCharacter("f2r-deleted");
    expect(store.shownCharacter()).toBe("f2r-chloe");
    store.selectCharacter("f2r-mine");
    expect(store.shownCharacter()).toBe("f2r-mine");
  });
});

describe("engine samples are hidden by default", () => {
  const p = (id: string) => ({ id }) as never;
  it("lists no sample unless shown, except the chosen one", async () => {
    const { listedSamples } = await import("../src/engine-live/characters");
    const samples = [p("ai-claude"), p("kuroha")];
    expect(listedSamples(samples, false, "f2r-chloe")).toEqual([]);
    expect(listedSamples(samples, false, "kuroha")).toEqual([p("kuroha")]);
    expect(listedSamples(samples, true, "f2r-chloe")).toEqual(samples);
  });
  it("is off in the saved cast settings by default", async () => {
    const { readSettings } = await import("../src/cast/logic");
    expect(readSettings({ getItem: () => null }).showSamples).toBe(false);
  });
});

describe("the character is set in the engine before a page can load", () => {
  it("sends it to the control state when chosen and when the stage opens", async () => {
    host.engineStatus.mockResolvedValue(running);
    host.engineStart.mockResolvedValue(running);
    host.engineListPacks.mockResolvedValue([{ id: "f2r-chloe" }]);
    await store.showCharacter("f2r-chloe");
    expect(host.engineBridge).toHaveBeenCalledWith("iphone-control", { characterId: "f2r-chloe" });
    expect(store.getEngineState().live.phase).toBe("working");
  });
});

describe("a pack's own motions, played without a camera", () => {
  const performed = () => (host.engineAgentPerform.mock.calls as unknown as [Record<string, unknown>][]).map(([b]) => b);
  const props = () =>
    (host.engineAgentState.mock.calls as unknown as [Record<string, unknown>][]).map(([b]) => b).filter((b) => b.props);
  const kf = (t: number, params: Record<string, number>) => ({ t, params });
  const idle = { id: "idle", name: "대기", loop: true, clips: [{ keyframes: [kf(0, { ParamAngleX: 0 }), kf(8, { ParamAngleX: 0 })] }] };
  const greet = {
    id: "greet",
    name: "인사",
    loop: false,
    clips: [
      { arms: { R: "open" as const }, keyframes: [kf(0, { ParamArmR: 0 }), kf(2, { ParamArmR: -0.5 })] },
      { keyframes: [kf(0, { ParamArmR: 0 }), kf(0.5, { ParamArmR: 0 })] },
    ],
  };
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(async () => {
    vi.useFakeTimers();
    host.engineStatus.mockResolvedValue(running);
    host.engineListPacks.mockResolvedValue([
      { id: "f2r-m", openArms: true, restArms: true, sleeveParts: true, motions: [idle, greet] },
      { id: "f2r-plain" },
    ]);
    await store.refreshStatus();
    store.selectCharacter("f2r-m");
  });
  afterEach(() => vi.useRealTimers());

  it("knows how long a round plays", () => {
    expect(motionSeconds(greet)).toBe(2.5);
  });

  it("says where a motion is and what each parameter is there", () => {
    expect(motionPlace(greet, 2200)).toMatchObject({ round: 0, clip: 1 });
    expect(motionPlace(greet, 2200)!.t).toBeCloseTo(0.2);
    expect(motionPlace(greet, 2600)).toBeNull();
    expect(motionPlace(idle, 8000 * 2 + 500)).toMatchObject({ round: 2, clip: 0, into: 0.5 });
    // Each parameter between its own keyframes, held past its last one.
    const keys = [kf(0, { ParamAngleX: 0, ParamBreath: 0 }), { t: 1, ease: "linear", params: { ParamAngleX: 10 } }, kf(2, { ParamBreath: 1 })];
    expect(keyframesAt(keys, 0.5)).toEqual({ ParamAngleX: 5, ParamBreath: 0.125 });
    expect(keyframesAt(keys, 1.5).ParamAngleX).toBe(10);
    const rest = clipFrom(keys, 0.5);
    expect(rest.map((k) => k.t)).toEqual([0, 0.5, 1.5]);
    expect(rest[0].params).toEqual({ ParamAngleX: 5, ParamBreath: 0.125 });
  });

  it("plays the clips in order, the first one replacing what was playing, with the arm drawings", async () => {
    await store.playMotion("greet");
    expect(store.getEngineState().motion).toBe("greet");
    const [first, second] = performed();
    expect([first.mode, second.mode]).toEqual(["interrupt", "queue"]);
    expect(first.keyframes).toEqual(greet.clips[0].keyframes);
    expect(first.props).toMatchObject({ arm_R: false, arm_R_open: true, jacket_torso_sleeve_R: false, arm_L: true });
    expect(second.props).toMatchObject({ arm_R: true, arm_R_open: false, jacket_torso_sleeve_R: true });
    await tick(2600);
    expect(store.getEngineState().motion).toBeNull();
    // It ended clasped: nothing else to put back.
    expect(props()).toEqual([]);
  });

  it("sends no arm props for a motion that does not move the arms", async () => {
    await store.playMotion("idle");
    expect(performed()[0]).not.toHaveProperty("props");
  });

  it("queues each next round of a looping motion before the last ends, without drifting", async () => {
    await store.playMotion("idle");
    expect(performed()).toHaveLength(1);
    await tick(8000 - store.MOTION_LEAD_MS - 10);
    expect(performed()).toHaveLength(1);
    await tick(20);
    expect(performed().map((b) => b.mode)).toEqual(["interrupt", "queue"]);
    await tick(8000 * 3);
    expect(performed()).toHaveLength(5);
  });

  it("stops on a second press: no more rounds, the engine eases back, open arms are put back", async () => {
    await store.playMotion("greet");
    await tick(500);
    await store.playMotion("greet");
    expect(store.getEngineState().motion).toBeNull();
    expect(host.engineAgentInterrupt).toHaveBeenCalledWith({ target: "all" });
    expect(props().at(-1)?.props).toMatchObject({ arm_R: true, arm_R_open: false });
    await store.playMotion("idle");
    await store.stopMotion();
    host.engineAgentPerform.mockClear();
    await tick(8000 * 2);
    expect(performed()).toEqual([]);
  });

  it("switches from one motion to another and stops when the character changes", async () => {
    await store.playMotion("idle");
    await store.playMotion("greet");
    expect(store.getEngineState().motion).toBe("greet");
    expect(performed().at(-2)?.mode).toBe("interrupt");
    await store.castCharacter("f2r-plain");
    expect(store.getEngineState().motion).toBeNull();
    // A character without motions plays nothing.
    await store.playMotion("idle");
    expect(store.getEngineState().motion).toBeNull();
  });

  it("waits out a moment with no page to play on, and gives up after a while", async () => {
    const noPage = new Error('엔진이 요청을 거부했습니다(503 Service Unavailable): {"ok":false,"error":"NO_CONNECTED_CLIENT"}');
    await store.playMotion("idle");
    host.engineAgentPerform.mockRejectedValueOnce(noPage);
    // The next round finds no page: the motion stays on and is sent again from where it is.
    await tick(8000);
    expect(store.getEngineState().motion).toBe("idle");
    host.engineAgentPerform.mockClear();
    await tick(store.MOTION_RETRY_MS);
    const [again] = performed();
    expect(again.mode).toBe("interrupt");
    expect(store.getEngineState().motion).toBe("idle");
    // Never a page again: it stops and says why.
    host.engineAgentPerform.mockRejectedValue(noPage);
    await tick(store.MOTION_GIVE_UP_MS + 8000 * 2);
    expect(store.getEngineState().motion).toBeNull();
    host.engineAgentPerform.mockReset();
    host.engineAgentPerform.mockResolvedValue({});
    await tick(200);
  });

  it("gives way to the test mouth movement", async () => {
    await store.playMotion("idle");
    await store.talk();
    expect(store.getEngineState().motion).toBeNull();
    expect(store.getEngineState().talking).toBe(true);
  });

  describe("while the streamer's arms are followed", () => {
    const held = () =>
      (host.engineAgentState.mock.calls as unknown as [Record<string, unknown>][])
        .map(([b]) => b.params as Record<string, number> | null | undefined)
        .filter((p) => p !== undefined);
    const sway = {
      id: "idle",
      name: "대기",
      loop: true,
      clips: [{ keyframes: [kf(0, { ParamAngleX: 0, ParamEyeLOpen: 1 }), kf(4, { ParamAngleX: 6, ParamEyeLOpen: 1 }), kf(8, { ParamAngleX: 0, ParamEyeLOpen: 1 })] }],
    };
    beforeEach(async () => {
      host.engineListPacks.mockResolvedValue([{ id: "f2r-m", openArms: true, restArms: true, motions: [sway, greet] }]);
      await store.refreshStatus();
      store.selectCharacter("f2r-m");
    });
    const flush = () => tick(0);
    // The parameter sender waits between requests on the fake clock: let it finish before the clock goes.
    afterEach(async () => {
      store.setArms(null);
      await store.stopMotion();
      await tick(200);
    });

    it("goes on, held frame by frame with the arms over it, when arms are followed after it started", async () => {
      await store.playMotion("idle");
      await tick(1000);
      host.engineAgentInterrupt.mockClear();
      store.setArms({ ParamArmL: 0.3, ParamArmR: -0.2 }, ["clasped", "open"]);
      await flush();
      // The performance gives way; the engine holds nothing while it plays.
      expect(host.engineAgentInterrupt).toHaveBeenCalledWith({ target: "all" });
      const first = held().at(-1)!;
      expect(first).toMatchObject({ ParamArmL: 0.3, ParamArmR: -0.2 });
      expect(first.ParamAngleX).toBeGreaterThan(0.5);
      // The followed face blinks for itself.
      expect(first).not.toHaveProperty("ParamEyeLOpen");
      await tick(2000);
      expect(held().at(-1)!.ParamAngleX).toBeGreaterThan(first.ParamAngleX);
      expect(held().at(-1)).toMatchObject({ ParamArmL: 0.3 });
      // Round after round, with no performance sent.
      host.engineAgentPerform.mockClear();
      await tick(8000);
      expect(store.getEngineState().motion).toBe("idle");
      expect(performed()).toEqual([]);
    });

    it("is performed again from where it is when the arms are let go, the arms easing back", async () => {
      store.setArms({ ParamArmL: 0.3, ParamArmR: -0.2 }, ["clasped", "clasped"]);
      await store.playMotion("idle");
      // Started while arms are followed: held from the start.
      expect(performed()).toEqual([]);
      await tick(2000);
      store.setArms(null);
      await flush();
      const [again] = performed();
      expect(again.mode).toBe("interrupt");
      const keyframes = again.keyframes as { t: number; params: Record<string, number> }[];
      expect(keyframes[0].t).toBe(0);
      expect(keyframes[0].params.ParamAngleX).toBeCloseTo(3, 1);
      expect(keyframes[0].params).toMatchObject({ ParamArmL: 0.3, ParamArmR: -0.2 });
      expect(keyframes.find((k) => k.t === store.ARMS_BACK_SEC)?.params).toEqual({ ParamArmL: 0, ParamArmR: 0 });
      // The rest of the round, then the next ones as before.
      expect(keyframes.at(-1)!.t).toBeCloseTo(6, 1);
      // Nothing of it is held any more.
      await tick(100);
      expect(held().at(-1)).toBeNull();
      await tick(6000 - store.MOTION_LEAD_MS - 50);
      expect(performed().map((b) => b.mode)).toEqual(["interrupt", "queue"]);
      expect((performed()[1].keyframes as unknown[]).length).toBe(3);
    });

    it("ends a one-off motion by itself and leaves the arm drawings to the streamer", async () => {
      store.setArms({ ParamArmL: 0, ParamArmR: -0.4 }, ["clasped", "open"]);
      await flush();
      await store.playMotion("greet");
      await tick(1000);
      // The streamer's arm, not the motion's.
      expect(held().at(-1)).toMatchObject({ ParamArmR: -0.4 });
      await tick(1600);
      expect(store.getEngineState().motion).toBeNull();
      expect(held().at(-1)).toEqual({ ParamArmL: 0, ParamArmR: -0.4 });
      // Only the streamer's drawings were ever sent.
      expect(props().every((b) => (b.props as Record<string, boolean>).arm_R_open)).toBe(true);
    });
  });
});
