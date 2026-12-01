import { isPreservedPart } from "../../io";
import type { Workspace } from "../useWorkspace";

/** Confirm a new single-image draft. */
export default function RegenerateModal({ ws }: { ws: Workspace }) {
  const { project, generate, setModal } = ws;
  return (() => {
    const hasPreservedParts = project?.parts.some((t) => isPreservedPart(t)) ?? false;
    return (
      <>
        <h2>파츠 초안을 다시 만들까요?</h2>
        <p>
          {hasPreservedParts
            ? "수동 편집하거나 확인함으로 표시한 파츠와 추가 머리카락은 유지한 채 나머지 파츠만 다시 생성하거나, 전체를 새로 초기화할 수 있습니다."
            : "현재 마스크와 파츠 보완 이미지가 새 초안으로 바뀝니다. 작업 후 실행 취소로 복원할 수 있습니다."}
        </p>
        {hasPreservedParts && (
          <button
            className="primary full"
            style={{ marginBottom: 10 }}
            onClick={() => generate(undefined, undefined, true, "full")}
          >
            수정·확인 파츠 유지 후 다시 생성
          </button>
        )}
        <div className="two-buttons">
          <button onClick={() => setModal(null)}>돌아가기</button>
          <button
            className={hasPreservedParts ? "" : "primary"}
            onClick={() => generate(undefined, undefined, false, "full")}
          >
            {hasPreservedParts ? "전체 초기화" : "다시 생성"}
          </button>
        </div>
      </>
    );
  })();
}
