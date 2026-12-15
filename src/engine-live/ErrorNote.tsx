import type { EngineError } from "./logic";

/** The short reason first; the log stays behind "자세히". */
export default function ErrorNote({ error }: { error: EngineError }) {
  return (
    <div className="engine-error" role="alert">
      <p>{error.summary}</p>
      {error.detail && (
        <details>
          <summary>자세히</summary>
          <pre>{error.detail}</pre>
        </details>
      )}
    </div>
  );
}
