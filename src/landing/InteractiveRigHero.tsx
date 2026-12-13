import { useEffect, useRef, useState } from "react";
import { Grid3X3, RotateCcw } from "lucide-react";
import {
  createDefaultStudioParams,
  createGridMesh,
  createZeroPhysicsOutputs,
  deformStudioPartMesh,
  OneEuroFilterBank,
  StudioPhysicsEngine,
  type GridMesh,
  type StudioParameters,
  type StudioPartRole,
  type StudioRigPivots,
} from "../studio";

type DemoPresetId = "neutral" | "smile" | "surprised" | "wink";

interface HeroPartDef {
  id: string;
  role: StudioPartRole;
  grid: GridMesh;
  fill: string;
  stroke: string;
  opacity?: number;
}

const W = 400;
const H = 360;

const HERO_PIVOTS: StudioRigPivots = {
  headPivot: [200, 212],
  neckPivot: [200, 246],
  eyeLCenter: [228, 152],
  eyeRCenter: [172, 152],
  mouthCenter: [200, 186],
  collarTopY: 229,
  bust: {
    left: [226, 286],
    right: [174, 286],
    radius: [32, 28],
    amount: 1,
  },
};

const HERO_PARTS: HeroPartDef[] = [
  {
    id: "back_hair",
    role: "back_hair",
    grid: createGridMesh({ x: 118, y: 58, w: 164, h: 220 }, 6, 7),
    fill: "rgba(36, 86, 214, 0.08)",
    stroke: "rgba(22, 25, 32, 0.35)",
  },
  {
    id: "body_inner",
    role: "body_inner",
    grid: createGridMesh({ x: 136, y: 208, w: 128, h: 124 }, 5, 8),
    fill: "rgba(255, 255, 255, 0.90)",
    stroke: "rgba(22, 25, 32, 0.72)",
  },
  {
    id: "ear_R",
    role: "ear_R",
    grid: createGridMesh({ x: 130, y: 140, w: 16, h: 32 }, 2, 2),
    fill: "rgba(255, 255, 255, 0.88)",
    stroke: "rgba(22, 25, 32, 0.65)",
  },
  {
    id: "ear_L",
    role: "ear_L",
    grid: createGridMesh({ x: 254, y: 140, w: 16, h: 32 }, 2, 2),
    fill: "rgba(255, 255, 255, 0.88)",
    stroke: "rgba(22, 25, 32, 0.65)",
  },
  {
    id: "face_base",
    role: "face_base",
    grid: createGridMesh({ x: 140, y: 84, w: 120, h: 132 }, 6, 6),
    fill: "rgba(255, 255, 255, 0.96)",
    stroke: "#161920",
  },
  {
    id: "eye_R_sclera",
    role: "eye_sclera_R",
    grid: createGridMesh({ x: 158, y: 143, w: 28, h: 18 }, 3, 2),
    fill: "#FFFFFF",
    stroke: "rgba(22, 25, 32, 0.55)",
  },
  {
    id: "eye_L_sclera",
    role: "eye_sclera_L",
    grid: createGridMesh({ x: 214, y: 143, w: 28, h: 18 }, 3, 2),
    fill: "#FFFFFF",
    stroke: "rgba(22, 25, 32, 0.55)",
  },
  {
    id: "eye_R_iris",
    role: "eye_iris_R",
    grid: createGridMesh({ x: 165, y: 145, w: 14, h: 14 }, 2, 2),
    fill: "#2456D6",
    stroke: "#1B47BA",
  },
  {
    id: "eye_L_iris",
    role: "eye_iris_L",
    grid: createGridMesh({ x: 221, y: 145, w: 14, h: 14 }, 2, 2),
    fill: "#2456D6",
    stroke: "#1B47BA",
  },
  {
    id: "brow_R",
    role: "brow_R",
    grid: createGridMesh({ x: 156, y: 131, w: 32, h: 5 }, 3, 1),
    fill: "#161920",
    stroke: "#161920",
  },
  {
    id: "brow_L",
    role: "brow_L",
    grid: createGridMesh({ x: 212, y: 131, w: 32, h: 5 }, 3, 1),
    fill: "#161920",
    stroke: "#161920",
  },
  {
    id: "mouth_lip_open",
    role: "mouth_lip_open",
    grid: createGridMesh({ x: 186, y: 182, w: 28, h: 9 }, 4, 2),
    fill: "rgba(201, 55, 44, 0.20)",
    stroke: "#161920",
  },
  {
    id: "hair_side_R",
    role: "side_hair_R",
    grid: createGridMesh({ x: 118, y: 92, w: 28, h: 146 }, 3, 6),
    fill: "rgba(36, 86, 214, 0.16)",
    stroke: "#2456D6",
  },
  {
    id: "hair_side_L",
    role: "side_hair_L",
    grid: createGridMesh({ x: 254, y: 92, w: 28, h: 146 }, 3, 6),
    fill: "rgba(36, 86, 214, 0.16)",
    stroke: "#2456D6",
  },
  {
    id: "hair_bangs",
    role: "bangs",
    grid: createGridMesh({ x: 138, y: 74, w: 124, h: 56 }, 5, 4),
    fill: "rgba(36, 86, 214, 0.14)",
    stroke: "#2456D6",
  },
  {
    id: "ahoge",
    role: "ahoge",
    grid: createGridMesh({ x: 194, y: 40, w: 14, h: 36 }, 2, 4),
    fill: "rgba(36, 86, 214, 0.24)",
    stroke: "#2456D6",
  },
];

const DEMO_EXPRESSIONS: Record<
  DemoPresetId,
  { label: string; patch: Partial<StudioParameters> }
> = {
  neutral: { label: "기본", patch: {} },
  smile: {
    label: "미소",
    patch: { eyeLSmile: 0.7, eyeRSmile: 0.7, mouthForm: 0.75, mouthOpenY: 0.25, browLY: 0.25, browRY: 0.25 },
  },
  surprised: {
    label: "놀람",
    patch: { eyeLOpen: 1.15, eyeROpen: 1.15, mouthOpenY: 0.85, mouthFunnel: 0.8, browLY: 0.8, browRY: 0.8 },
  },
  wink: {
    label: "윙크",
    patch: { eyeLOpen: 0.05, eyeLSmile: 0.9, eyeRSmile: 0.25, mouthForm: 0.65, mouthX: 0.3 },
  },
};

function drawGridOutline(
  ctx: CanvasRenderingContext2D,
  grid: GridMesh,
  xy: Float32Array,
  fill: string,
  stroke: string,
  wireframe: boolean,
) {
  const { cols, rows, indices } = grid;
  const stride = cols + 1;

  ctx.beginPath();
  // Top edge -> Right edge -> Bottom edge -> Left edge perimeter
  ctx.moveTo(xy[0], xy[1]);
  for (let c = 1; c <= cols; c++) {
    ctx.lineTo(xy[c * 2], xy[c * 2 + 1]);
  }
  for (let r = 1; r <= rows; r++) {
    const idx = (r * stride + cols) * 2;
    ctx.lineTo(xy[idx], xy[idx + 1]);
  }
  for (let c = cols - 1; c >= 0; c--) {
    const idx = (rows * stride + c) * 2;
    ctx.lineTo(xy[idx], xy[idx + 1]);
  }
  for (let r = rows - 1; r >= 0; r--) {
    const idx = r * stride * 2;
    ctx.lineTo(xy[idx], xy[idx + 1]);
  }
  ctx.closePath();

  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = stroke;
  ctx.stroke();

  if (wireframe) {
    ctx.beginPath();
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t] * 2;
      const b = indices[t + 1] * 2;
      const c = indices[t + 2] * 2;
      ctx.moveTo(xy[a], xy[a + 1]);
      ctx.lineTo(xy[b], xy[b + 1]);
      ctx.lineTo(xy[c], xy[c + 1]);
      ctx.lineTo(xy[a], xy[a + 1]);
    }
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = "rgba(36, 86, 214, 0.35)";
    ctx.stroke();
  }
}

/**
 * Interactive drafting-rig hero driven live by clean-room `StudioPhysicsEngine`,
 * `deformStudioPartMesh`, and `OneEuroFilterBank`.
 */
export default function InteractiveRigHero() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [preset, setPreset] = useState<DemoPresetId>("neutral");
  const [wireframe, setWireframe] = useState(true);
  const pointerRef = useRef({ x: 0, y: 0, active: false });
  const presetRef = useRef<DemoPresetId>("neutral");
  const wireRef = useRef(true);
  presetRef.current = preset;
  wireRef.current = wireframe;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const physics = new StudioPhysicsEngine();
    const filter = new OneEuroFilterBank<"ax" | "ay" | "az" | "gx" | "gy">({
      minCutoff: 1.5,
      beta: 0.04,
      dCutoff: 1.0,
    });
    const buffers = HERO_PARTS.map((p) => new Float32Array(p.grid.vertexCount * 2));
    const start = performance.now();
    let prevTime = start;
    let rafId = 0;

    const tick = (now: number) => {
      const tSec = (now - start) / 1000;
      const dt = Math.min(0.05, Math.max(1 / 120, (now - prevTime) / 1000));
      prevTime = now;

      const ptr = pointerRef.current;
      const targetAx = ptr.active ? ptr.x * 26 : Math.sin(tSec * 0.9) * 10;
      const targetAy = ptr.active ? -ptr.y * 18 : Math.sin(tSec * 0.65) * 6;
      const targetAz = ptr.active ? ptr.x * 9 : Math.sin(tSec * 0.45) * 4;
      const targetGx = ptr.active ? ptr.x * 0.85 : Math.sin(tSec * 0.7) * 0.35;
      const targetGy = ptr.active ? -ptr.y * 0.75 : Math.sin(tSec * 1.1) * 0.2;

      const params: StudioParameters = {
        ...createDefaultStudioParams(),
        ...DEMO_EXPRESSIONS[presetRef.current].patch,
        angleX: filter.filter("ax", targetAx, tSec),
        angleY: filter.filter("ay", targetAy, tSec),
        angleZ: filter.filter("az", targetAz, tSec),
        eyeBallX: filter.filter("gx", targetGx, tSec),
        eyeBallY: filter.filter("gy", targetGy, tSec),
        bodyAngleX: filter.filter("ax", targetAx, tSec) * 0.2,
        bodyAngleZ: filter.filter("az", targetAz, tSec) * 0.22,
        breath: 0.5 + 0.5 * Math.sin(tSec * 1.5),
      };

      const physOut = physics.step(params, dt) ?? createZeroPhysicsOutputs();

      ctx.clearRect(0, 0, W, H);
      for (let i = 0; i < HERO_PARTS.length; i++) {
        const part = HERO_PARTS[i];
        const xy = buffers[i];
        deformStudioPartMesh(
          { role: part.role },
          part.grid,
          HERO_PIVOTS,
          params,
          physOut,
          W,
          H,
          xy,
        );
        drawGridOutline(ctx, part.grid, xy, part.fill, part.stroke, wireRef.current);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="hero-rig-card">
      <div className="hero-rig-head">
        <span className="hero-rig-title">실시간 스튜디오 엔진 데모 · StudioPhysicsEngine</span>
        <div className="hero-rig-actions">
          <button
            type="button"
            className={wireframe ? "is-on" : ""}
            onClick={() => setWireframe((v) => !v)}
            title="메쉬 와이어프레임 보기"
          >
            <Grid3X3 size={14} />
            메쉬
          </button>
          <button
            type="button"
            onClick={() => {
              pointerRef.current = { x: 0, y: 0, active: false };
              setPreset("neutral");
            }}
            title="기본 포즈로 초기화"
          >
            <RotateCcw size={14} />
          </button>
        </div>
      </div>

      <div
        className="hero-rig-canvas-wrap"
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          pointerRef.current = {
            x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
            y: ((e.clientY - rect.top) / rect.height) * 2 - 1,
            active: true,
          };
        }}
        onPointerLeave={() => {
          pointerRef.current = { x: 0, y: 0, active: false };
        }}
      >
        <canvas
          ref={canvasRef}
          width={W}
          height={H}
          aria-label="커서를 따라 움직이는 실시간 47파츠 리깅 데모 캔버스"
        />
        <span className="hero-rig-hint">커서를 움직여 시선 · 4×4 머리카락 물리 반응을 확인하세요</span>
      </div>

      <div className="hero-rig-pills">
        {(Object.keys(DEMO_EXPRESSIONS) as DemoPresetId[]).map((id) => (
          <button
            key={id}
            type="button"
            className={preset === id ? "active" : ""}
            onClick={() => setPreset(id)}
          >
            {DEMO_EXPRESSIONS[id].label}
          </button>
        ))}
      </div>
    </div>
  );
}
