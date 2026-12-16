import { describe, expect, it, vi } from "vitest";
import { closeDecision, saveThenClose } from "../src/app/closeGuard";

describe("closing with work open", () => {
  it("asks only when something is unsaved", () => {
    expect(closeDecision(true)).toBe("ask");
    expect(closeDecision(false)).toBe("close");
    // On air: the window hides and everything keeps running, saved or not.
    expect(closeDecision(true, true)).toBe("tray");
    expect(closeDecision(false, true)).toBe("tray");
  });

  it("closes after a save, and stays open after a cancelled or failed one", async () => {
    const close = vi.fn(async () => {});
    await saveThenClose(async () => false, close);
    expect(close).not.toHaveBeenCalled();
    await expect(saveThenClose(async () => Promise.reject(new Error("disk")), close)).rejects.toThrow("disk");
    expect(close).not.toHaveBeenCalled();
    await saveThenClose(async () => true, close);
    expect(close).toHaveBeenCalledOnce();
  });
});
