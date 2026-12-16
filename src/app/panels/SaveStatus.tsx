import { useEffect, useState } from "react";
import { ago } from "../../library/dates";
import "./recent-projects.css";

/** "저장됨 · 방금" next to the project name; the desktop app saves by itself. */
export default function SaveStatus({ saving, dirty, savedAt }: { saving: boolean; dirty: boolean; savedAt: string | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [savedAt]);
  const text = saving ? "저장 중…" : dirty ? "저장 안 됨" : savedAt ? `저장됨 · ${ago(savedAt, now)}` : "저장됨";
  return (
    <span className={`save-status${dirty && !saving ? " is-unsaved" : ""}`} data-testid="save-status">
      {text}
    </span>
  );
}
