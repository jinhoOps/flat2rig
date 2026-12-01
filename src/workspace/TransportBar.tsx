import { Pause, Play, RotateCcw, SkipBack, SkipForward } from "lucide-react";

export interface TransportBarProps {
  playing: boolean;
  busy: boolean;
  expression: string;
  index: number;
  count: number;
  onTogglePlay: () => void;
  onStep: (delta: 1 | -1) => void;
  onReset: () => void;
}

/** Playback controls directly under the canvas: one large play button, expressions on either side. */
export default function TransportBar(props: TransportBarProps) {
  const { playing, busy, expression, index, count } = props;
  return (
    <div className="ws-transport" role="toolbar" aria-label="재생 제어">
      <span className="tr-side">
        <button type="button" className="tr-reset" disabled={busy} onClick={props.onReset} title="기본 상태로 복귀 (1)">
          <RotateCcw size={15} />
          기본 상태
        </button>
      </span>
      <button
        type="button"
        className="tr-step"
        disabled={busy}
        onClick={() => props.onStep(-1)}
        aria-label="이전 표정"
        title="이전 표정"
      >
        <SkipBack size={18} />
      </button>
      <button
        type="button"
        className="tr-play"
        data-action="toggle-play"
        disabled={busy}
        onClick={props.onTogglePlay}
        title={playing ? "일시정지 (Space)" : "라이브 재생 시작 (Space)"}
      >
        {playing ? <Pause size={18} /> : <Play size={18} />}
        {playing ? "일시정지" : "라이브 재생 시작"}
      </button>
      <button
        type="button"
        className="tr-step"
        disabled={busy}
        onClick={() => props.onStep(1)}
        aria-label="다음 표정"
        title="다음 표정"
      >
        <SkipForward size={18} />
      </button>
      <span className="tr-side tr-now" aria-live="polite">
        <strong>{expression}</strong>
        <small>
          표정 {index + 1} / {count}
        </small>
      </span>
    </div>
  );
}
