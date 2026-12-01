import { useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { CatStill } from "./CatProgress";

export interface DoneNotice {
  id: number;
  title: string;
  detail?: string;
  action?: { label: string; onSelect: () => void };
}

const SHOW_MS = 8000;

/** Closing moment of a finished job: what was made and the one thing to do next. */
export default function DoneToast({ notice, onClose }: { notice: DoneNotice; onClose: () => void }) {
  const [held, setHeld] = useState(false);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (held) return;
    const t = setTimeout(() => close.current(), SHOW_MS);
    return () => clearTimeout(t);
  }, [notice.id, held]);
  return (
    <div
      className="done-toast"
      role="group"
      aria-label={notice.title}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span className="dt-cat" aria-hidden="true">
        <CatStill />
        <i>
          <Check size={11} strokeWidth={3} />
        </i>
      </span>
      <span className="dt-text">
        <strong>{notice.title}</strong>
        {notice.detail && <small>{notice.detail}</small>}
      </span>
      {notice.action && (
        <button
          type="button"
          className="dt-action"
          onClick={() => {
            const run = notice.action!.onSelect;
            onClose();
            run();
          }}
        >
          {notice.action.label}
        </button>
      )}
      <button type="button" className="icon-button" aria-label="알림 닫기" onClick={onClose}>
        <X size={15} />
      </button>
    </div>
  );
}
