import { Check, Copy, FolderOpen } from "lucide-react";
import { useState } from "react";
import type { Workspace } from "../useWorkspace";

export const AI_PROMPT =
  "https://github.com/jinhoOps/flat2rig 를 클론하고 skills/live2d-character/SKILL.md 의 skill을 그대로 따라 캐릭터를 만드세요. 입 모양이 과하게 커지거나 눈웃음이 과하면 어색하니 주의하세요.";

/** The prompt for the user's own image AI. */
export default function AiPartsModal({ ws }: { ws: Workspace }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(AI_PROMPT);
      setCopied(true);
    } catch {
      ws.setError("복사하지 못했습니다. 글을 직접 선택해 복사해 주세요.");
    }
  };
  return (
    <>
      <h2>AI로 파츠 그림 만들기</h2>
      <p>그림을 그릴 수 있는 AI 에이전트에 아래 글을 붙여 넣으세요. 끝나면 만들어진 폴더를 여기서 여세요.</p>
      <p className="sheet-prompt">{AI_PROMPT}</p>
      <p>앱은 그림을 잘라 옮길 뿐 새로 그리지 않습니다. 가려진 곳만 주변 색으로 채웁니다.</p>
      <div className="two-buttons">
        <button className="primary" onClick={() => void copy()}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? "복사했습니다" : "글 복사"}
        </button>
        <button disabled={!!ws.busy} onClick={() => ws.sheetsInput.current?.click()}>
          <FolderOpen size={14} />
          파츠 시트 열기
        </button>
      </div>
    </>
  );
}
