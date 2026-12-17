/**
 * 얼굴 따라가기: webcam or iPhone, and whether it works.
 *
 * RULE: the raw camera picture is never shown, in any window. A stream that shows the streamer's
 * real face by accident cannot be undone. No `<video>` and no canvas with camera pixels belongs
 * here; the tracking state is text and a diagram of landmark dots (tests/cameraGuard.test.tsx).
 */
import { useEffect, useRef, useState } from "react";
import * as host from "../engineHost";
import { setArms } from "../engine-live/store";
import { closeTracker, onTracker, openTracker } from "./api";
import { createArms } from "./arms";
import { trackingText, type CastSettings, type TrackerReport } from "./logic";

interface Phone {
  connected: boolean;
  receiving: boolean;
  pcIps: string[];
}

const PHONE_POLL_MS = 1500;

function Dots({ points }: { points: [number, number][] }) {
  return (
    <svg className="cast-dots" viewBox="0 0 320 240" role="img" aria-label="얼굴 점 그림">
      {points.map(([x, y], i) => (
        // Mirrored, as in a mirror.
        <circle key={i} cx={(1 - x) * 320} cy={y * 240} r="3" />
      ))}
    </svg>
  );
}

export default function TrackingPanel({
  running,
  character,
  fixedArms,
  settings,
  save,
  onError,
}: {
  running: boolean;
  character: string | undefined;
  /** The character's arms are part of its body picture, so there is nothing to turn. */
  fixedArms?: boolean;
  settings: CastSettings;
  save: (patch: Partial<CastSettings>) => void;
  onError: (error: unknown) => void;
}) {
  const [tracker, setTracker] = useState<TrackerReport>({ camera: "off" });
  const [devices, setDevices] = useState<{ cameras: string[]; mics: string[] }>({ cameras: [], mics: [] });
  const [phone, setPhone] = useState<Phone | null>(null);
  const [arm, setArm] = useState<"" | "found" | "missing" | "error">("");
  const arms = useRef(createArms());
  const following = running && settings.tracking === "webcam" && settings.arms && tracker.camera === "on";
  const followingRef = useRef(following);
  followingRef.current = following;

  useEffect(() => {
    if (following) return;
    arms.current = createArms();
    setArm("");
    setArms(null);
  }, [following]);

  useEffect(() => {
    const listening = onTracker((next) => {
      if (next.poseError) return setArm("error");
      if (next.pose) {
        if (!followingRef.current) return;
        const { values, seen } = arms.current.step(next.pose, performance.now(), next.aspect);
        setArm(seen ? "found" : "missing");
        setArms(values);
        return;
      }
      setTracker(next);
      if (next.cameras?.length || next.mics?.length) setDevices({ cameras: next.cameras ?? [], mics: next.mics ?? [] });
    });
    return () => {
      void listening.then((off) => off());
      setArms(null);
      // The camera goes off with the broadcast screen.
      void closeTracker().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!running) setTracker({ camera: "off" });
  }, [running]);

  useEffect(() => {
    setPhone(null);
    if (!running || settings.tracking !== "iphone") return;
    let alive = true;
    const poll = async () => {
      const st = await host.engineBridge("iphone-status").catch(() => null);
      if (alive && st)
        setPhone({ connected: !!st.connected, receiving: !!st.receiving, pcIps: (st.pcIps as string[]) ?? [] });
    };
    void poll();
    const timer = window.setInterval(() => void poll(), PHONE_POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [running, settings.tracking]);

  const camera = async (on: boolean, patch: Partial<CastSettings> = {}) => {
    const s = { ...settings, ...patch };
    try {
      if (!on) {
        setTracker({ camera: "off" });
        await closeTracker();
        return;
      }
      setTracker({ camera: "starting" });
      await openTracker({
        camera: s.camera || null,
        mic: s.mic || null,
        lipSync: s.lipSync,
        arms: s.arms,
        character: character ?? null,
      });
    } catch (e) {
      setTracker({ camera: "off" });
      onError(e);
    }
  };
  /** A device choice takes effect at once when the camera is on. */
  const choose = (patch: Partial<CastSettings>) => {
    save(patch);
    if (tracker.camera !== "off") void camera(true, patch);
  };
  const track = async (tracking: CastSettings["tracking"]) => {
    save({ tracking });
    if (tracking === "iphone") await camera(false);
    else if (running) await host.engineBridge("iphone-disconnect").catch(() => {});
  };
  const connectPhone = async () => {
    try {
      await host.engineBridge("iphone-connect", { ip: settings.iphoneIp.trim(), port: 21412 });
    } catch (e) {
      onError(String(e).includes("INVALID_IPV4") ? "iPhone 주소는 192.168.0.12 같은 모양이어야 해요." : e);
    }
  };

  const cameraOn = tracker.camera === "on" || tracker.camera === "starting";
  const options = (list: string[], chosen: string) =>
    [...new Set([...list, chosen].filter(Boolean))].map((label) => <option key={label}>{label}</option>);

  return (
    <section className="cast-card" aria-label="얼굴 따라가기">
      <div className="seg" role="group" aria-label="얼굴 따라가기">
        {(["webcam", "iphone"] as const).map((id) => (
          <button
            key={id}
            type="button"
            data-tracking={id}
            className={settings.tracking === id ? "active" : ""}
            onClick={() => void track(id)}
          >
            {id === "webcam" ? "웹캠" : "아이폰"}
          </button>
        ))}
      </div>
      {settings.tracking === "webcam" ? (
        <>
          <select aria-label="카메라" value={settings.camera} onChange={(e) => choose({ camera: e.target.value })}>
            <option value="">기본 카메라</option>
            {options(devices.cameras, settings.camera)}
          </select>
          <button
            type="button"
            className={cameraOn ? "active" : "primary"}
            data-action="cast-camera"
            disabled={!running}
            onClick={() => void camera(!cameraOn)}
          >
            {cameraOn ? "카메라 끄기" : "카메라 켜기"}
          </button>
          <div className="cast-track" aria-label="추적 상태">
            <p className={`cast-dot${tracker.face ? " is-on" : ""}`} role="status" data-camera={tracker.camera}>
              {running ? trackingText(tracker) : "엔진을 먼저 켜 주세요."}
              {following && arm === "found" && " · 팔 찾음"}
              {following && arm === "missing" && " · 팔 못 찾음"}
            </p>
            {tracker.camera === "on" && <Dots points={tracker.points ?? []} />}
          </div>
          {following && arm === "error" && (
            <p className="tiny cast-warn" role="alert">
              팔 인식 모델을 불러오지 못했어요. 처음 한 번은 인터넷이 필요해요.
            </p>
          )}
          <p className="tiny muted">카메라 화면은 어디에도 띄우지 않아요.</p>
          <label className="engine-consent">
            <input type="checkbox" data-setting="arms" checked={settings.arms} onChange={(e) => choose({ arms: e.target.checked })} />
            팔 따라하기
          </label>
          {settings.arms && fixedArms && (
            <p className="tiny cast-warn">이 캐릭터는 팔 그림이 따로 없어서 팔이 움직이지 않아요.</p>
          )}
          <label className="engine-consent">
            <input type="checkbox" checked={settings.lipSync} onChange={(e) => choose({ lipSync: e.target.checked })} />
            마이크 립싱크
          </label>
          {settings.lipSync && (
            <select aria-label="마이크" value={settings.mic} onChange={(e) => choose({ mic: e.target.value })}>
              <option value="">기본 마이크</option>
              {options(devices.mics, settings.mic)}
            </select>
          )}
        </>
      ) : (
        <>
          <ol className="cast-steps">
            <li>iPhone에 VTube Studio 설치</li>
            <li>설정 → 3rd Party PC Clients 켜기</li>
            <li>PC와 같은 Wi-Fi{phone?.pcIps.length ? ` (이 PC ${phone.pcIps[0]})` : ""}</li>
            <li>Windows 방화벽에서 Node.js 허용 (UDP)</li>
          </ol>
          <label className="engine-consent">
            <input type="checkbox" data-setting="arms" checked={false} disabled />
            팔 따라하기
          </label>
          <p className="tiny muted">아이폰은 얼굴만 보내서 팔은 웹캠에서만 돼요.</p>
          <div className="engine-row">
            <input
              aria-label="iPhone IP 주소"
              placeholder="iPhone IP (화면에 표시)"
              value={settings.iphoneIp}
              onChange={(e) => save({ iphoneIp: e.target.value })}
            />
            <button type="button" className="primary" disabled={!running || !settings.iphoneIp.trim()} onClick={() => void connectPhone()}>
              연결
            </button>
          </div>
          <p className={`tiny cast-dot${phone?.receiving ? " is-on" : ""}`} role="status">
            {phone?.receiving ? "받는 중" : phone?.connected ? "기다리는 중" : running ? "연결 전" : "엔진을 먼저 켜 주세요."}
          </p>
        </>
      )}
    </section>
  );
}
