// @vitest-environment jsdom
/** The project library: when auto-save writes, and how projects get their place in it. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutoSaver } from "../src/library/autoSave";
import { newLibraryId, saveFrame } from "../src/library/api";
import { shortDate } from "../src/library/dates";
import { useTaskRunner } from "../src/app/useTaskRunner";
import { useProjectStore } from "../src/app/useProjectStore";
import { useDocument, type Document } from "../src/app/useDocument";

vi.mock("../src/io", async (original) => ({
  ...(await original<typeof import("../src/io")>()),
  loadProject: () => ({ name: "파일 속 이름", width: 4, height: 4, source: "data:,", parts: [], revision: 0 }),
}));
vi.mock("../src/images", () => ({ loadImage: async () => ({}), pixels: () => null, readImage: vi.fn() }));
vi.mock("../src/library/api", async (original) => ({
  ...(await original<typeof import("../src/library/api")>()),
  loadFromLibrary: async () => new Uint8Array(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("auto-save", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const setup = () => {
    const state = { dirty: false, free: true, writes: 0, fail: false, hold: null as null | (() => void), slow: false };
    const onError = vi.fn();
    const saver = createAutoSaver({
      isDirty: () => state.dirty,
      canSave: () => state.free,
      write: async () => {
        state.writes++;
        if (state.fail) throw new Error("disk");
        // Cleared first: a change made while the write is held sets it again.
        state.dirty = false;
        if (state.slow) await new Promise<void>((resolve) => (state.hold = resolve));
      },
      onSaving: () => {},
      onError,
    });
    const edit = () => {
      state.dirty = true;
      saver.change();
    };
    return { state, saver, edit, onError };
  };
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it("writes once, three seconds after the last of several changes", async () => {
    const { state, edit } = setup();
    edit();
    await wait(2000);
    edit();
    await wait(2999);
    expect(state.writes).toBe(0);
    await wait(1);
    expect(state.writes).toBe(1);
    await wait(60_000);
    expect(state.writes).toBe(1);
  });

  it("waits while a drag or a task is going on", async () => {
    const { state, edit } = setup();
    state.free = false;
    edit();
    await wait(10_000);
    expect(state.writes).toBe(0);
    state.free = true;
    await wait(500);
    expect(state.writes).toBe(1);
  });

  it("writes once more for a change made during a write, never two at once", async () => {
    const { state, edit } = setup();
    state.slow = true;
    edit();
    await wait(3000);
    edit();
    await wait(10_000);
    expect(state.writes).toBe(1);
    state.slow = false;
    state.hold!();
    await wait(3000);
    expect(state.writes).toBe(2);
    expect(state.dirty).toBe(false);
  });

  it("reports a failure once until a write succeeds, and flush says it failed", async () => {
    const { state, saver, edit, onError } = setup();
    state.fail = true;
    edit();
    await wait(3000);
    edit();
    await wait(3000);
    expect(state.writes).toBe(2);
    expect(onError).toHaveBeenCalledOnce();
    expect(await saver.flush()).toBe(false);
    state.fail = false;
    expect(await saver.flush()).toBe(true);
    expect(state.dirty).toBe(false);
  });

  it("flush writes at once, and only unsaved work unless forced", async () => {
    const { state, saver, edit } = setup();
    expect(await saver.flush()).toBe(true);
    expect(state.writes).toBe(0);
    edit();
    expect(await saver.flush()).toBe(true);
    await wait(10_000);
    expect(state.writes).toBe(1);
    await saver.flush(true);
    expect(state.writes).toBe(2);
  });
});

describe("a project's place in the library", () => {
  const flush = vi.fn(async () => true);
  let doc: Document;
  let store: ReturnType<typeof useProjectStore>;
  let root: ReturnType<typeof createRoot>;
  const setModal = vi.fn();

  function Harness() {
    const runner = useTaskRunner();
    store = useProjectStore(runner);
    const noop = () => {};
    const library = { available: true, openId: store.bindingRef.current?.id ?? null, flush, noteSaved: noop };
    doc = useDocument(
      runner,
      store,
      { resetView: noop, setPlaying: noop, setModal, changeTab: noop } as never,
      { resetRig: noop } as never,
      { resetPrompts: noop } as never,
      { loadSettings: noop } as never,
      library as never,
    );
    return null;
  }
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 60))));
  const file = () => new File([new Uint8Array([1])], "밖.flat2rig");

  beforeEach(() => {
    flush.mockClear();
    setModal.mockClear();
    root = createRoot(document.createElement("div"));
    act(() => root.render(<Harness />));
  });
  afterEach(() => act(() => root.unmount()));

  it("imports a file from disk under a new id each time, to be saved", async () => {
    act(() => doc.openProjectFile(file()));
    await settle();
    const first = store.bindingRef.current!;
    expect(first.id).toMatch(/^[a-z0-9]{12}$/);
    expect(first.source).toBe("file");
    expect(store.dirtyRef.current).toBe(true);
    // Unsaved work is written before the next file replaces it, without a question.
    act(() => doc.openProjectFile(file()));
    await settle();
    expect(flush).toHaveBeenCalledOnce();
    expect(setModal).not.toHaveBeenCalled();
    expect(store.bindingRef.current!.id).not.toBe(first.id);
  });

  it("asks only when the save before switching failed", async () => {
    act(() => doc.openProjectFile(file()));
    await settle();
    const first = store.bindingRef.current!.id;
    flush.mockResolvedValueOnce(false);
    act(() => doc.openProjectFile(file()));
    await settle();
    expect(setModal).toHaveBeenCalledWith("replaceWorkspace");
    expect(store.bindingRef.current!.id).toBe(first);
  });

  it("keeps the id and the list's name for a project opened from the library", async () => {
    const meta = { id: "abc123def456", name: "바꾼 이름", source: "psd", updatedAt: "", createdAt: "", width: 4, height: 4 };
    act(() => doc.openFromLibrary(meta));
    await settle();
    expect(store.bindingRef.current).toEqual({ id: meta.id, source: "psd" });
    expect(store.projectRef.current?.name).toBe("바꾼 이름");
    expect(store.dirtyRef.current).toBe(false);
  });
});

describe("library client", () => {
  it("makes ids Rust accepts and frames a save as header, thumbnail, project", () => {
    expect(newLibraryId()).toMatch(/^[a-z0-9]{12}$/);
    expect(newLibraryId()).not.toBe(newLibraryId());
    const meta = { id: "abc123def456", name: "이름", createdAt: "a", updatedAt: "b", width: 1, height: 2, source: "psd" };
    const frame = saveFrame(meta, new Uint8Array([9, 9]), new Uint8Array([7]));
    const length = new DataView(frame.buffer).getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(frame.subarray(4, 4 + length)));
    expect(header).toEqual({ id: meta.id, meta, thumbLen: 1 });
    expect([...frame.subarray(4 + length)]).toEqual([7, 9, 9]);
  });

  it("writes dates short", () => {
    const now = new Date(2026, 11, 17, 18);
    expect(shortDate(new Date(2026, 11, 17, 14, 32).toISOString(), now)).toBe("오늘 14:32");
    expect(shortDate(new Date(2026, 11, 15).toISOString(), now)).toBe("12월 15일");
    expect(shortDate(new Date(2025, 0, 2).toISOString(), now)).toBe("2025년 1월 2일");
  });
});
