/**
 * Clean-room local privacy face tracking, cursor-follow mapping, ARKit 52 blendshape
 * mapping, and One-Euro multi-channel smoothing.
 *
 * Respects `AGENTS.md §1`: character L = screen right (+X), character R = screen left (-X).
 */
import type { Parameters } from "../types";
import { clampNumber } from "./bezierWarp";
import { OneEuroFilterBank } from "./oneEuroFilter";
import { MicLipSyncController } from "./audioLipSync";

export type TrackingMode = "auto" | "cursor" | "mic" | "webcam";

export interface TrackingConfig {
  mode: TrackingMode;
  privacyMode: boolean;
  mirror: boolean;
  sensitivity: number;
  micGain: number;
}

export const DEFAULT_TRACKING_CONFIG: TrackingConfig = {
  mode: "auto",
  privacyMode: true,
  mirror: true,
  sensitivity: 1,
  micGain: 1.4,
};

/**
 * Maps normalized viewport pointer position `normX, normY ∈ [-1, 1]` to character-relative
 * head/eye/body offsets. Positive `normX` (cursor on right) makes character look right (+angleX, +eyeBallX).
 */
export function computeCursorFollowOffsets(
  normX: number,
  normY: number,
  sensitivity = 1,
): Partial<Parameters> {
  const s = clampNumber(sensitivity, 0.2, 2.5);
  const nx = clampNumber(normX, -1, 1);
  const ny = clampNumber(normY, -1, 1);

  return {
    angleX: clampNumber(nx * 22 * s, -30, 30),
    angleY: clampNumber(-ny * 16 * s, -30, 30),
    angleZ: clampNumber(nx * 7 * s, -30, 30),
    eyeBallX: clampNumber(nx * 0.9 * s, -1, 1),
    eyeBallY: clampNumber(-ny * 0.85 * s, -1, 1),
    bodyAngleX: clampNumber(nx * 5.5 * s, -10, 10),
    bodyAngleZ: clampNumber(nx * 2.5 * s, -10, 10),
  };
}

/**
 * Extracts `{ pitch, yaw, roll }` in degrees from a column-major 4×4 rotation matrix.
 */
export function matrixToEulerDeg(m: ArrayLike<number>): {
  pitch: number;
  yaw: number;
  roll: number;
} {
  if (m.length < 11) return { pitch: 0, yaw: 0, roll: 0 };
  const r00 = m[0] ?? 1;
  const r10 = m[1] ?? 0;
  const r20 = m[2] ?? 0;
  const r21 = m[6] ?? 0;
  const r22 = m[10] ?? 1;
  const sy = Math.hypot(r00, r10);
  const singular = sy < 1e-6;
  const pitch = singular ? 0 : Math.atan2(r21, r22);
  const yaw = Math.atan2(-r20, sy);
  const roll = singular ? 0 : Math.atan2(r10, r00);
  const toDeg = 180 / Math.PI;
  return {
    pitch: clampNumber(pitch * toDeg, -45, 45) || 0,
    yaw: clampNumber(yaw * toDeg, -45, 45) || 0,
    roll: clampNumber(roll * toDeg, -45, 45) || 0,
  };
}

/**
 * Maps ARKit-52 blendshape weights + head Euler angles into `flat2rig` `Parameters`.
 * With `mirror = true` (selfie webcam), user's right blink maps to screen-right (`eyeL`, character left).
 */
export function mapBlendshapesToParameters(
  blendshapes: Readonly<Record<string, number>>,
  headEulerDeg: { pitch: number; yaw: number; roll: number },
  mirror = true,
  sensitivity = 1,
): Partial<Parameters> {
  const s = clampNumber(sensitivity, 0.2, 2.5);
  const w = (name: string) => clampNumber(blendshapes[name] ?? 0, 0, 1);

  const yawSign = mirror ? -1 : 1;
  const rollSign = mirror ? -1 : 1;

  // In selfie mirror mode, viewer's left eye is user's left ("eyeBlinkLeft") -> maps to character R ("eyeR")
  const blinkCharL = mirror ? w("eyeBlinkRight") : w("eyeBlinkLeft");
  const blinkCharR = mirror ? w("eyeBlinkLeft") : w("eyeBlinkRight");
  const smileCharL = mirror ? w("mouthSmileRight") : w("mouthSmileLeft");
  const smileCharR = mirror ? w("mouthSmileLeft") : w("mouthSmileRight");
  const browUpL = mirror ? w("browOuterUpRight") : w("browOuterUpLeft");
  const browUpR = mirror ? w("browOuterUpLeft") : w("browOuterUpRight");
  const browDownL = mirror ? w("browDownRight") : w("browDownLeft");
  const browDownR = mirror ? w("browDownLeft") : w("browDownRight");

  const gazeRawX =
    (w("eyeLookOutLeft") - w("eyeLookInLeft") + w("eyeLookInRight") - w("eyeLookOutRight")) * 0.5;
  const gazeRawY =
    (w("eyeLookUpLeft") + w("eyeLookUpRight") - w("eyeLookDownLeft") - w("eyeLookDownRight")) * 0.5;

  const jawOpen = w("jawOpen");
  const pucker = w("mouthPucker");
  const smileAvg = (smileCharL + smileCharR) * 0.5;

  return {
    angleX: clampNumber(headEulerDeg.yaw * yawSign * s, -30, 30),
    angleY: clampNumber(headEulerDeg.pitch * s, -30, 30),
    angleZ: clampNumber(headEulerDeg.roll * rollSign * s, -30, 30),
    eyeL: clampNumber(1 - blinkCharL * 1.15 - 1, -1, 0),
    eyeR: clampNumber(1 - blinkCharR * 1.15 - 1, -1, 0),
    eyeLSmile: clampNumber(smileCharL, 0, 1),
    eyeRSmile: clampNumber(smileCharR, 0, 1),
    eyeBallX: clampNumber(gazeRawX * yawSign * 1.3 * s, -1, 1),
    eyeBallY: clampNumber(gazeRawY * 1.3 * s, -1, 1),
    browLY: clampNumber((browUpL - browDownL + w("browInnerUp") * 0.6) * s, -1, 1),
    browRY: clampNumber((browUpR - browDownR + w("browInnerUp") * 0.6) * s, -1, 1),
    browLForm: clampNumber((browUpL - browDownL) * 0.8, -1, 1),
    browRForm: clampNumber((browUpR - browDownR) * 0.8, -1, 1),
    mouth: clampNumber(jawOpen * 1.25 * s, 0, 1),
    mouthForm: clampNumber((smileAvg - pucker) * 0.9, -1, 1),
  };
}

type TrackedParamKey =
  | "angleX"
  | "angleY"
  | "angleZ"
  | "eyeL"
  | "eyeR"
  | "eyeLSmile"
  | "eyeRSmile"
  | "eyeBallX"
  | "eyeBallY"
  | "browLY"
  | "browRY"
  | "browLForm"
  | "browRForm"
  | "mouth"
  | "mouthForm"
  | "bodyAngleX"
  | "bodyAngleZ";

/**
 * Coordinates smoothed cursor-follow, local mic audio lip-sync, and local privacy webcam tracking.
 */
export class LocalTrackingController {
  private readonly filterBank = new OneEuroFilterBank<TrackedParamKey>({
    minCutoff: 1.4,
    beta: 0.05,
    dCutoff: 1.0,
  });
  private readonly mic = new MicLipSyncController();
  private cursorTarget: { x: number; y: number } = { x: 0, y: 0 };
  private webcamStream: MediaStream | null = null;
  private webcamVideo: HTMLVideoElement | null = null;
  private webcamDetector: { detect: (img: HTMLVideoElement) => Promise<Array<{ boundingBox: DOMRectReadOnly }>> } | null = null;
  private webcamBusy = false;
  private lastWebcamOffsets: Partial<Parameters> = {};

  setCursorNormalized(normX: number, normY: number): void {
    this.cursorTarget = {
      x: clampNumber(normX, -1, 1),
      y: clampNumber(normY, -1, 1),
    };
  }

  async startMode(
    mode: TrackingMode,
    privacyMode = true,
  ): Promise<{ ok: boolean; note?: string }> {
    if (mode !== "mic" && this.mic.isRunning) {
      this.mic.stop();
    }
    if (mode !== "webcam" && this.webcamStream) {
      this.stopWebcam();
    }

    if (mode === "mic") {
      const res = await this.mic.start();
      return res.ok
        ? { ok: true, note: "로컬 마이크 음량 · 스펙트럼 립싱크 동작 중" }
        : { ok: false, note: res.error };
    }

    if (mode === "webcam") {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        return { ok: false, note: "이 환경에서는 웹캠 입력을 사용할 수 없습니다." };
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        });
        this.webcamStream = stream;
        if (typeof document !== "undefined") {
          const video = document.createElement("video");
          video.muted = true;
          video.playsInline = true;
          video.srcObject = stream;
          await video.play().catch(() => {});
          this.webcamVideo = video;
        }
        const win = globalThis as unknown as {
          FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
            detect: (img: HTMLVideoElement) => Promise<Array<{ boundingBox: DOMRectReadOnly }>>;
          };
        };
        if (win.FaceDetector) {
          this.webcamDetector = new win.FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
          return {
            ok: true,
            note: privacyMode
              ? "프라이버시 모드 켜짐 (카메라 영상 비표시 · 로컬 얼굴 위치 추적)"
              : "로컬 웹캠 얼굴 위치 추적 동작 중",
          };
        }
        return {
          ok: true,
          note:
            (privacyMode ? "프라이버시 모드 · " : "") +
            "브라우저 내장 FaceDetector 미지원 환경(커서 폴백/외부 VTS 브리지 권장)",
        };
      } catch (err) {
        this.stopWebcam();
        return {
          ok: false,
          note: err instanceof Error ? err.message : "웹캠 권한을 가져오지 못했습니다.",
        };
      }
    }

    return { ok: true };
  }

  sampleOffsets(tSec: number, config: TrackingConfig): Partial<Parameters> {
    if (config.mode === "auto") {
      return {};
    }

    let raw: Partial<Parameters> = {};
    if (config.mode === "cursor") {
      raw = computeCursorFollowOffsets(
        this.cursorTarget.x,
        this.cursorTarget.y,
        config.sensitivity,
      );
    } else if (config.mode === "mic") {
      const est = this.mic.sample(config.micGain);
      raw = {
        mouth: est.mouthOpen,
        mouthForm: est.mouthForm,
      };
    } else if (config.mode === "webcam") {
      this.pollWebcamAsync(config);
      raw = this.lastWebcamOffsets;
    }

    const smoothed: Partial<Parameters> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        const key = k as TrackedParamKey;
        smoothed[key] = this.filterBank.filter(key, v, tSec);
      }
    }
    return smoothed;
  }

  private pollWebcamAsync(config: TrackingConfig): void {
    if (this.webcamBusy || !this.webcamDetector || !this.webcamVideo) return;
    if (this.webcamVideo.readyState < 2) return;
    this.webcamBusy = true;
    const vw = Math.max(1, this.webcamVideo.videoWidth || 640);
    const vh = Math.max(1, this.webcamVideo.videoHeight || 480);
    void this.webcamDetector
      .detect(this.webcamVideo)
      .then((faces) => {
        if (faces.length === 0) return;
        const b = faces[0].boundingBox;
        const cx = ((b.x + b.width * 0.5) / vw) * 2 - 1;
        const cy = ((b.y + b.height * 0.5) / vh) * 2 - 1;
        const dir = config.mirror ? -1 : 1;
        this.lastWebcamOffsets = computeCursorFollowOffsets(
          cx * dir,
          cy,
          config.sensitivity,
        );
      })
      .catch(() => {})
      .finally(() => {
        this.webcamBusy = false;
      });
  }

  stopWebcam(): void {
    if (this.webcamStream) {
      for (const t of this.webcamStream.getTracks()) t.stop();
      this.webcamStream = null;
    }
    this.webcamVideo = null;
    this.webcamDetector = null;
    this.lastWebcamOffsets = {};
  }

  dispose(): void {
    this.mic.stop();
    this.stopWebcam();
    this.filterBank.reset();
  }
}
