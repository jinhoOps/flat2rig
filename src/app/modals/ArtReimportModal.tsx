import ArtPsdReimportModal from "../../workspace/ArtPsdReimportModal";
import type { Workspace } from "../useWorkspace";

/** Review of an externally edited PSD. */
export default function ArtReimportModal({ ws }: { ws: Workspace }) {
  const { pendingArtReimport, busy, confirmArtPsdReimport, setPendingArtReimport, setModal } = ws;
  if (!pendingArtReimport) return null;
  return (
    <>
      <h2>수정된 PSD 다시 가져오기</h2>
      <ArtPsdReimportModal
        fileName={pendingArtReimport.fileName}
        report={pendingArtReimport.report}
        busy={!!busy}
        onApply={confirmArtPsdReimport}
        onCancel={() => {
          setPendingArtReimport(null);
          setModal(null);
        }}
      />
    </>
  );
}
