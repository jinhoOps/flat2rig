/**
 * 얼굴 따라가기: webcam or iPhone, and whether it works.
 *
 * RULE: the raw camera picture is never shown, in any window. A stream that shows the streamer's
 * real face by accident cannot be undone. No `<video>` and no canvas with camera pixels belongs
 * here; the tracking state is text and a diagram of landmark dots (tests/cameraGuard.test.tsx).
 */
import { useEffect, useRef, useState } from "react";
import * as host from "../engineHost";
import { setArms, setFaceFollowed } from "../engine-live/store";
import { closeTracker, onTracker, openTracker } from "./api";
import { createArms, drawnPoints, LOST_MS, type ArmPose, type ArmSetup, type Pose } from "./arms";
import { armHeld, createHeld } from "./swing";
import { armPoseText, trackingText, type CastSettings, type TrackerReport } from "./logic";

interface Phone {
  connected: boolean;
  receiving: boolean;
  pcIps: string[];
}

const PHONE_POLL_MS = 1500;

/** Shoulder to shoulder, then shoulder–elbow–wrist on each side (indices into a pose). */
const BONES = [[0, 1], [0, 2], [2, 4], [1, 3], [3, 5]];

/** Mirrored, as in a mirror. */
const place = ([x, y]: readonly number[]) => ({ x: (1 - x) * 320, y: y * 240 });

function Dots({ points, pose }: { points: [number, number][]; pose: Pose | null }) {
  const body = pose ? drawnPoints(pose) : [];
  const arms = body.some(Boolean);
  return (
    <svg className="cast-dots" viewBox="0 0 320 240" role="img" aria-label={arms ? "얼굴·팔 점 그림" : "얼굴 점 그림"}>
      {points.map((p, i) => (
        <circle key={i} cx={place(p).x} cy={place(p).y} r="3" />
      ))}
      {arms && (
        <g className="cast-arm">
          {BONES.map(([a, b]) => {
            const from = body[a];
            const to = body[b];
            if (!from || !to) return null;
            return <line key={`${a}-${b}`} x1={place(from).x} y1={place(from).y} x2={place(to).x} y2={place(to).y} />;
          })}
          {body.map((p, i) => p && <circle key={i} cx={place(p).x} cy={place(p).y} r="5" />)}
        </g>
      )}
    </svg>
  );
}

export default function TrackingPanel({
  running,
  character,
  fixedArms,
  openArms,
  restArms,
  armDeg,
  armMax,
  settings,
  save,
  onError,
}: {
  running: boolean;
  character: string | undefined;
  /** The character's arms are part of its body picture, so there is nothing to turn. */
  fixedArms?: boolean;
  /** The character has a drawing with its hands raised apart, and one with its arms hanging. */
  openArms?: boolean;
  restArms?: boolean;
  /** The angles its arm drawings are drawn at. */
  armDeg?: ArmSetup;
  /** How far this character's arms may turn. */
  armMax?: number;
  settings: CastSettings;
  save: (patch: Partial<CastSettings>) => void;
  onError: (error: unknown) => void;
}) {
  const [tracker, setTracker] = useState<TrackerReport>({ camera: "off" });
  const [devices, setDevices] = useState<{ cameras: string[]; mics: string[] }>({ cameras: [], mics: [] });
  const [phone, setPhone] = useState<Phone | null>(null);
  const [arm, setArm] = useState<"" | "found" | "missing" | "error">("");
  const make = () => createArms(armMax, { open: openArms, rest: restArms }, armDeg);
  const arms = useRef(make());
  const held = useRef(createHeld());
  const made = useRef(make);
  const setup = JSON.stringify([armMax, openArms, restArms, armDeg]);
  const limit = useRef(setup);
  made.current = make;
  if (limit.current !== setup) {
    limit.current = setup;
    arms.current = make();
  }
  const [poses, setPoses] = useState<[ArmPose, ArmPose] | null>(null);
  /** The newest body points, only while an arm is being followed. */
  const [body, setBody] = useState<Pose | null>(null);
  const following = running && settings.tracking === "webcam" && settings.arms && tracker.camera === "on";
  const followingRef = useRef(following);
  followingRef.current = following;

  useEffect(() => {
    if (following) return;
    arms.current = made.current();
    held.current = createHeld();
    setPoses(null);
    setArm("");
    setBody(null);
    setArms(null);
  }, [following]);

  // Reports that stop coming must not leave old points on screen.
  useEffect(() => {
    if (!body) return;
    const timer = window.setTimeout(() => setBody(null), LOST_MS);
    return () => window.clearTimeout(timer);
  }, [body]);

  useEffect(() => {
    const listening = onTracker((next) => {
      if (next.poseError) return setArm("error");
      if (next.pose) {
        if (!followingRef.current) return;
        const { values, seen, poses } = arms.current.step(next.pose, performance.now(), next.aspect);
        setPoses(seen ? poses : null);
        setArm(seen ? "found" : "missing");
        setBody(seen ? next.pose : null);
        setArms(values, poses, held.current(armHeld(next.pose), performance.now()));
        return;
      }
      setTracker(next);
      setFaceFollowed(next.camera === "on");
      if (next.cameras?.length || next.mics?.length) setDevices({ cameras: next.cameras ?? [], mics: next.mics ?? [] });
    });
    return () => {
      void listening.then((off) => off());
      setFaceFollowed(false);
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
      // A motion that plays goes on: the face moves what the motion leaves alone, the arms are followed over it.
      setTracker({ camera: "starting" });
      await openTracker({
        camera: s.camera || null,
        mic: s.mic || null,
        lipSync: s.lipSync,
        arms: s.arms,
        character: character ?? null,
        limitFps: s.limitCamera,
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
              {following && (openArms || restArms) && poses && ` · 팔 ${armPoseText(poses)}`}
              {following && arm === "missing" && " · 팔 못 찾음"}
            </p>
            {tracker.camera === "on" && <Dots points={tracker.points ?? []} pose={following ? body : null} />}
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
          <label className="engine-consent">
            <input type="checkbox" data-setting="limit-camera" checked={settings.limitCamera} onChange={(e) => choose({ limitCamera: e.target.checked })} />
            카메라 30fps로 줄이기
          </label>
          <p className="tiny muted">한 대로 게임과 방송을 같이 할 때 부하를 줄입니다. OBS를 60fps로 쓰면 조금 덜 부드러울 수 있습니다.</p>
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
