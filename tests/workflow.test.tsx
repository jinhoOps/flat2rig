import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import StepNav, { StepFooter } from "../src/workspace/StepNav";
import {
  groupTargets,
  missingExpressionParts,
  nextStep,
  nextUnreviewed,
  stepDone,
  unreviewedCount,
} from "../src/workspace/workflow";
import { mappingTargetOptions } from "../src/psdLayers";
import type { WorkTab } from "../src/workspace/OptionsBar";
import { resolveShortcut, type ShortcutContext } from "../src/workspace/shortcuts";

const noop = () => {};
const p = (id: string, status: "draft" | "approved" | "missing" = "draft", visible = true) => ({
  id,
  status,
  visible,
});

describe("work steps", () => {
  it("marks steps from what happened, never from position", () => {
    const fresh = { hasParts: true, visited: new Set<WorkTab>(), delivered: false };
    expect(stepDone("prepare", fresh)).toBe(true);
    expect(stepDone("expressions", fresh)).toBe(false);
    expect(stepDone("adjust", { ...fresh, visited: new Set<WorkTab>(["adjust"]) })).toBe(true);
    // Opening the play tab is not a result; saving or exporting is.
    expect(stepDone("play", { ...fresh, visited: new Set<WorkTab>(["play"]) })).toBe(false);
    expect(stepDone("play", { ...fresh, delivered: true })).toBe(true);
    expect(stepDone("prepare", { ...fresh, hasParts: false })).toBe(false);
  });

  it("orders prepare → expressions → adjust → play and stops there", () => {
    expect(nextStep("prepare")).toBe("expressions");
    expect(nextStep("adjust")).toBe("play");
    expect(nextStep("play")).toBeNull();
    expect(nextStep("advanced")).toBeNull();
  });

  it("offers exactly one primary action per step and none without parts", () => {
    const footer = (tab: WorkTab, hasParts = true) =>
      renderToStaticMarkup(
        <StepFooter tab={tab} hasParts={hasParts} busy={false} onTab={noop} onExport={noop} onSave={noop} />,
      );
    for (const tab of ["prepare", "expressions", "adjust", "play"] as const) {
      expect(footer(tab).match(/class="primary"/g)).toHaveLength(1);
    }
    expect(footer("play")).toContain("내보내기");
    expect(footer("advanced")).toBe("");
    expect(footer("prepare", false)).toBe("");
  });

  it("keeps every step reachable as a tab", () => {
    const html = renderToStaticMarkup(
      <StepNav
        tab="expressions"
        ctx={{ hasParts: true, visited: new Set<WorkTab>(["expressions"]), delivered: false }}
        busy={false}
        onTab={noop}
      />,
    );
    expect(html.match(/role="tab"/g)).toHaveLength(5);
    expect(html.match(/is-done/g)).toHaveLength(2);
  });
});

describe("part review order", () => {
  const parts = [p("a"), p("b", "approved"), p("c"), p("d", "missing")];
  it("goes to the next undecided part and wraps", () => {
    expect(nextUnreviewed(parts, "a")).toBe("c");
    expect(nextUnreviewed(parts, "c")).toBe("a");
    expect(nextUnreviewed(parts, "nope")).toBe("a");
    expect(unreviewedCount(parts)).toBe(2);
  });
  it("is null when only the selected part is left", () => {
    expect(nextUnreviewed([p("a"), p("b", "approved")], "a")).toBeNull();
    expect(nextUnreviewed([], "a")).toBeNull();
  });
});

describe("missingExpressionParts", () => {
  it("accepts merged layers and reports hidden or absent regions", () => {
    expect(missingExpressionParts([p("eyeL_all"), p("eyeR_white"), p("mouth_all")])).toEqual([]);
    expect(
      missingExpressionParts([p("eyeL_white", "missing"), p("eyeR_white", "draft", false), p("mouth_upper")]).map(
        (m) => m.id,
      ),
    ).toEqual(["eyeL_white", "eyeR_white"]);
  });
});

describe("groupTargets", () => {
  it("keeps every mapping target exactly once", () => {
    const ids = mappingTargetOptions(["hair_front_2", "eye{S}_white", "prop_x"]);
    const grouped = groupTargets(ids).flatMap((g) => g.ids);
    expect([...grouped].sort()).toEqual([...ids].sort());
    expect(groupTargets(["eyeL_white", "mouth_all"]).map((g) => g.label)).toEqual(["눈 · 눈썹", "입"]);
  });
});

describe("common shortcuts", () => {
  afterEach(() => vi.unstubAllGlobals());
  const ctx: ShortcutContext = {
    busy: false,
    hasProject: true,
    hasParts: true,
    editTools: true,
    rigStage: false,
    modal: false,
  };
  const k = (key: string, c = ctx) => resolveShortcut({ key, ctrlKey: true, target: null }, c);
  it("opens, exports and zooms, and stays quiet behind a dialog", () => {
    vi.stubGlobal("HTMLElement", class {});
    vi.stubGlobal("HTMLSelectElement", class {});
    expect(k("o")).toEqual({ type: "open" });
    expect(k("o", { ...ctx, hasProject: false, hasParts: false })).toEqual({ type: "open" });
    expect(k("e")).toEqual({ type: "export" });
    expect(k("e", { ...ctx, hasParts: false })).toBeNull();
    expect(k("0")).toEqual({ type: "zoom", step: 0 });
    expect(k("=")).toEqual({ type: "zoom", step: 1 });
    expect(k("-")).toEqual({ type: "zoom", step: -1 });
    expect(k("o", { ...ctx, modal: true })).toBeNull();
    expect(k("o", { ...ctx, busy: true })).toBeNull();
  });
});
