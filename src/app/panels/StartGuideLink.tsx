import { BookOpen } from "lucide-react";
import { engineOpenLink } from "../../engineHost";
import { desktop } from "../../native";

/** 「처음이라면 시작하기」: the setup page, in the default browser. */
export default function StartGuideLink() {
  const label = (
    <>
      <BookOpen size={14} />
      처음이라면 시작하기
    </>
  );
  return desktop ? (
    <button type="button" className="text-button guide-link-btn" data-action="start-guide" onClick={() => void engineOpenLink("guide")}>
      {label}
    </button>
  ) : (
    <a className="text-button guide-link-btn" data-action="start-guide" href="./start.html" target="_blank" rel="noreferrer">
      {label}
    </a>
  );
}
