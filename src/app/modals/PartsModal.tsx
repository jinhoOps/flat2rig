import { ImagePlus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { loadImage, pixels, pixelsCanvas } from "../../images";
import { pngDataUrl } from "../../layerProject";
import { characterOf, editedProject, editFrom, faceBox, PROJECT_NAMES, stacked, viewOf, type Drawn, type Edit, type View } from "../../sheets/apply";
import { replaceFromBoxes, type Box, type BoxKind } from "../../sheets/boxes";
import { crop, type Raster, type Rect } from "../../sheets/raster";
import type { Project } from "../../types";
import { rasterOf } from "../useSheets";
import type { Workspace } from "../useWorkspace";

const KINDS: { kind: BoxKind; label: string; view: View; hint: string }[] = [
  { kind: "eyes_open", label: "뜬 눈", view: "rest", hint: "속눈썹까지, 두 눈을 한 상자에" },
  { kind: "brows", label: "눈썹", view: "rest", hint: "두 눈썹을 한 상자에" },
  { kind: "eyes_smile", label: "눈웃음", view: "eyes", hint: "두 눈을 한 상자에" },
  { kind: "eyes_closed", label: "감은 눈", view: "eyes", hint: "두 눈을 한 상자에" },
  { kind: "mouth_talk", label: "말하는 입", view: "talk", hint: "" },
  { kind: "mouth_rest", label: "다문 입", view: "rest", hint: "" },
  { kind: "mouth_round", label: "동그란 입", view: "round", hint: "" },
];
const info = (kind: BoxKind) => KINDS.find((k) => k.kind === kind)!;

/** Every drawing of the project as a full-canvas picture. */
async function drawings(project: Project) {
  const { width, height } = project;
  const whole = async (url: string) => {
    const image = await loadImage(url);
    return { data: pixels(image, width, height), width, height };
  };
  const source = await whole(project.source);
  const images = new Map<string, Raster>();
  for (const part of project.parts) {
    if (part.texture) images.set(part.id, await whole(part.texture));
    else {
      const data = source.data.slice();
      for (let i = 0; i < part.mask.length; i++) data[i * 4 + 3] = part.mask[i];
      images.set(part.id, { data, width, height });
    }
  }
  for (const state of project.stateLayers ?? []) images.set(state.id, await whole(state.texture));
  return images;
}

function Face({ image, box, label }: { image: Raster; box: Rect; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const own = crop(image, box);
    ref.current!.getContext("2d")!.drawImage(pixelsCanvas(own.data, own.width, own.height), 0, 0);
  }, [image, box]);
  return (
    <figure>
      <canvas ref={ref} width={box.w} height={box.h} />
      <figcaption>{label}</figcaption>
    </figure>
  );
}

type Preview = { edit: Edit; notes: string[]; views: { label: string; before: Raster; after: Raster }[] };

/** Replaces single parts with drawings boxed on any picture. */
export default function PartsModal({ ws }: { ws: Workspace }) {
  const { project, commit, setModal, notify } = ws;
  const [current, setCurrent] = useState<Map<string, Raster>>();
  const [picture, setPicture] = useState<{ url: string; raster: Raster }>();
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [drag, setDrag] = useState<{ x: number; y: number; rect?: Rect }>();
  const [pending, setPending] = useState<Rect>();
  const [preview, setPreview] = useState<Preview>();
  const [problem, setProblem] = useState("");
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let gone = false;
    if (project) void drawings(project).then((images) => !gone && setCurrent(images), (e) => setProblem(String(e)));
    return () => {
      gone = true;
    };
  }, [project]);
  useEffect(() => () => void (picture && URL.revokeObjectURL(picture.url)), [picture]);

  useEffect(() => {
    setPreview(undefined);
    setProblem("");
    if (!project || !current || !picture || !boxes.length) return;
    // A moment's pause lets the screen show the new box before the cutting starts.
    const timer = setTimeout(() => {
      try {
        const { width, height } = project;
        const before = stacked(project, (id) => current.get(id));
        const replacement = replaceFromBoxes(picture.raster, boxes, characterOf(project, before), PROJECT_NAMES);
        const edit = editFrom(replacement, boxes.map((b) => b.kind), width, height);
        const next = editedProject(project, edit, () => "");
        const after: Drawn[] = stacked(next, (id) => edit.images.get(id) ?? current.get(id));
        const views = [...new Set(boxes.map((b) => info(b.kind).view))].map((view) => ({
          label: boxes.filter((b) => info(b.kind).view === view).map((b) => info(b.kind).label).join(" · "),
          before: viewOf(before, view, width, height),
          after: viewOf(after, view, width, height),
        }));
        setPreview({ edit, notes: replacement.notes, views });
      } catch (e) {
        setProblem(e instanceof Error ? e.message : String(e));
      }
    }, 60);
    return () => clearTimeout(timer);
  }, [project, current, picture, boxes]);

  if (!project) return null;
  const face = faceBox(project);

  const choose = async (chosen?: File) => {
    if (!chosen) return;
    try {
      setPicture({ url: URL.createObjectURL(chosen), raster: await rasterOf(chosen) });
      setBoxes([]);
      setPending(undefined);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };
  /** A pointer position in the picture's own pixels. */
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const { width, height } = picture!.raster;
    return {
      x: Math.max(0, Math.min(width, Math.round(((e.clientX - r.left) / r.width) * width))),
      y: Math.max(0, Math.min(height, Math.round(((e.clientY - r.top) / r.height) * height))),
    };
  };
  const between = (a: { x: number; y: number }, b: { x: number; y: number }): Rect => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  });
  const style = (rect: Rect) => ({
    left: `${(rect.x / picture!.raster.width) * 100}%`,
    top: `${(rect.y / picture!.raster.height) * 100}%`,
    width: `${(rect.w / picture!.raster.width) * 100}%`,
    height: `${(rect.h / picture!.raster.height) * 100}%`,
  });
  const apply = () => {
    if (!preview) return;
    commit(editedProject(project, preview.edit, (r) => pngDataUrl(r.data, r.width, r.height)));
    setModal(null);
    notify("파츠를 바꿨습니다. 실행 취소(Ctrl+Z)로 되돌릴 수 있습니다.");
  };

  return (
    <>
      <h2>파츠 바꾸기</h2>
      <p>그림에서 바꿀 부분을 끌어 상자를 그리고, 무엇인지 고르세요. 앱은 그림을 잘라 옮길 뿐 새로 그리지 않습니다. 가려진 곳만 주변 색으로 채웁니다.</p>
      <input
        aria-label="파츠 그림 입력"
        ref={file}
        type="file"
        hidden
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          void choose(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <div className="parts-layout">
        <div>
          <button onClick={() => file.current?.click()}>
            <ImagePlus size={14} />
            {picture ? "다른 그림 고르기" : "그림 고르기"}
          </button>
          {picture && (
            <div className="parts-picture-scroll">
              <div
                className="parts-picture"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setPending(undefined);
                  setDrag(at(e));
                }}
                onPointerMove={(e) => drag && setDrag({ ...drag, rect: between(drag, at(e)) })}
                onPointerUp={(e) => {
                  const rect = drag && between(drag, at(e));
                  setDrag(undefined);
                  if (rect && rect.w > 8 && rect.h > 8) setPending(rect);
                }}
              >
                <img src={picture.url} alt="고른 그림" draggable={false} />
                {boxes.map((b) => (
                  <span key={b.kind} className="parts-box" style={style(b.rect)}>
                    <b>{info(b.kind).label}</b>
                  </span>
                ))}
                {(drag?.rect ?? pending) && <span className="parts-box is-new" style={style((drag?.rect ?? pending)!)} />}
              </div>
            </div>
          )}
        </div>
        <div>
          {pending && (
            <div className="parts-kinds" role="group" aria-label="상자 안의 그림">
              <span>이 상자는 무엇인가요?</span>
              {KINDS.map((k) => (
                <button
                  key={k.kind}
                  title={k.hint}
                  onClick={() => {
                    setBoxes((list) => [...list.filter((b) => b.kind !== k.kind), { kind: k.kind, rect: pending }]);
                    setPending(undefined);
                  }}
                >
                  {k.label}
                </button>
              ))}
              <small>눈과 눈썹은 양쪽을 한 상자에 담아 주세요. 뜬 눈은 속눈썹까지 담습니다.</small>
            </div>
          )}
          {boxes.length > 0 && (
            <ul className="parts-list">
              {boxes.map((b) => (
                <li key={b.kind}>
                  {info(b.kind).label}
                  <button className="icon-button" aria-label={`${info(b.kind).label} 상자 지우기`} onClick={() => setBoxes((list) => list.filter((x) => x !== b))}>
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {problem && <p className="parts-problem">{problem}</p>}
          {boxes.length > 0 && !preview && !problem && <p>잘라 맞추는 중…</p>}
          {preview?.views.map((v) => (
            <div key={v.label} className="parts-faces">
              <Face image={v.before} box={face} label={`${v.label} · 지금`} />
              <Face image={v.after} box={face} label={`${v.label} · 바꾼 뒤`} />
            </div>
          ))}
          {preview?.notes.map((n) => (
            <p key={n} className="parts-note">
              {n}
            </p>
          ))}
          <div className="two-buttons">
            <button className="primary" disabled={!preview?.edit.images.size} onClick={apply}>
              적용
            </button>
            <button onClick={() => setModal(null)}>취소</button>
          </div>
        </div>
      </div>
    </>
  );
}
