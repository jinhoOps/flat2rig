/** A short notice with "다시 보지 않기". */
import { useState, type ReactNode } from "react";
import "./cast.css";

const key = (id: string) => `flat2rig.guide.${id}`;

export function guideDismissed(id: string): boolean {
  try {
    return window.localStorage.getItem(key(id)) === "1";
  } catch {
    return false;
  }
}

export default function GuideDialog({
  id,
  title,
  children,
  onClose,
}: {
  id: string;
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const [never, setNever] = useState(() => guideDismissed(id));
  const close = () => {
    try {
      if (never) window.localStorage.setItem(key(id), "1");
      else window.localStorage.removeItem(key(id));
    } catch {
      /* it will be shown again */
    }
    onClose();
  };
  return (
    <div className="guide-scrim">
      <div className="guide" role="dialog" aria-modal="true" aria-label={title} data-guide={id}>
        <h2>{title}</h2>
        {children}
        <div className="guide-foot">
          <label>
            <input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} />
            다시 보지 않기
          </label>
          <button type="button" className="primary" autoFocus onClick={close}>
            확인
          </button>
        </div>
      </div>
    </div>
  );
}
