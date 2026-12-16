import { requestMode, type AppMode } from "./mode";

export default function ModeSwitch({ mode }: { mode: AppMode }) {
  return (
    <div className="seg mode-switch" role="group" aria-label="용도">
      {(["work", "cast"] as const).map((id) => (
        <button
          key={id}
          type="button"
          data-mode={id}
          className={mode === id ? "active" : ""}
          aria-pressed={mode === id}
          onClick={() => requestMode(id)}
        >
          {id === "work" ? "만들기" : "방송하기"}
        </button>
      ))}
    </div>
  );
}
