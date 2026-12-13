import { useEffect, useState } from "react";
import { Lock, Move, Unlock, X } from "lucide-react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { listen } from "@tauri-apps/api/event";
import Character from "../brand/Character";
import {
  closePetWindow,
  desktop,
  setPetPassthrough,
  type BridgeSnapshot,
} from "../native";

/**
 * Chromeless transparent desktop pet / OBS stage window (`?mode=pet` or `?mode=obs`).
 * Renders a minimal stage driven by the local Rust bridge without browser/editor chrome.
 */
export default function PetModeApp({ mode }: { mode: "pet" | "obs" }) {
  const [passthrough, setPassthrough] = useState(false);
  const [snapshot, setSnapshot] = useState<BridgeSnapshot | null>(null);

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    document.body.style.overflow = "hidden";
    let unlisten: (() => void) | undefined;
    if (desktop) {
      void listen<BridgeSnapshot>("bridge-update", (ev) => {
        setSnapshot(ev.payload);
      }).then((fn) => {
        unlisten = fn;
      });
    }
    const timer = window.setInterval(() => {
      void fetch("http://127.0.0.1:17420/api/state")
        .then((r) => (r.ok ? r.json() : null))
        .then((data: BridgeSnapshot | null) => {
          if (data) setSnapshot(data);
        })
        .catch(() => {});
    }, 500);
    return () => {
      window.clearInterval(timer);
      unlisten?.();
    };
  }, []);

  const startDrag = () => {
    if (!desktop || passthrough) return;
    void getCurrentWebviewWindow().startDragging().catch(() => {});
  };

  const togglePassthrough = () => {
    const next = !passthrough;
    setPassthrough(next);
    if (desktop) void setPetPassthrough(next);
  };

  return (
    <div
      style={{
        position: "relative",
        width: "100vw",
        height: "100vh",
        display: "grid",
        placeItems: "center",
        background: "transparent",
        userSelect: "none",
      }}
    >
      {mode === "pet" && (
        <div
          style={{
            position: "fixed",
            top: 8,
            right: 8,
            display: "flex",
            gap: 6,
            padding: "5px 8px",
            borderRadius: 999,
            background: "rgba(255, 255, 255, 0.85)",
            border: "1px solid rgba(15, 23, 42, 0.12)",
            backdropFilter: "blur(14px)",
            zIndex: 10,
          }}
        >
          <button
            type="button"
            title="창 이동 (드래그)"
            onPointerDown={startDrag}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              border: 0,
              background: "transparent",
              color: "#161920",
              cursor: "grab",
              fontSize: 12,
            }}
          >
            <Move size={13} />
          </button>
          <button
            type="button"
            title={passthrough ? "클릭 통과 해제" : "클릭 통과 켜기"}
            onClick={togglePassthrough}
            style={{
              display: "inline-flex",
              alignItems: "center",
              border: 0,
              background: "transparent",
              color: passthrough ? "#2456D6" : "#161920",
              cursor: "pointer",
            }}
          >
            {passthrough ? <Lock size={13} /> : <Unlock size={13} />}
          </button>
          <button
            type="button"
            title="펫 창 닫기"
            onClick={() => void closePetWindow()}
            style={{
              display: "inline-flex",
              alignItems: "center",
              border: 0,
              background: "transparent",
              color: "#C9372C",
              cursor: "pointer",
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      <div
        onPointerDown={startDrag}
        style={{
          display: "grid",
          placeItems: "center",
          gap: 8,
          cursor: mode === "pet" && !passthrough ? "grab" : "default",
        }}
      >
        <div style={{ width: "min(300px, 90vw)" }}><Character /></div>
        {snapshot && (
          <div
            style={{
              padding: "4px 10px",
              borderRadius: 999,
              background: "rgba(255, 255, 255, 0.82)",
              border: "1px solid rgba(15, 23, 42, 0.1)",
              color: "#161920",
              fontSize: 12,
              fontFamily: "var(--font-mono, monospace)",
            }}
          >
            {snapshot.agentState} · {snapshot.expression}
          </div>
        )}
      </div>
    </div>
  );
}
