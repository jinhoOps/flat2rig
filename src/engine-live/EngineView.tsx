/** The engine's page, framed for one character. It must sit in a positioned, clipping box. */
import { useEffect, useRef, useState } from "react";
import { placeFrame, type FrameData, type Framing } from "./framing";
import { stageUrl } from "./logic";

export default function EngineView({
  baseUrl,
  title,
  data,
  framing,
  character,
}: {
  baseUrl: string;
  title: string;
  /** Null shows the character as the engine fits it. */
  data: FrameData | null;
  framing: Framing;
  /** Loaded with the page (`char`), so the engine's own default character is never drawn first. */
  character?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setView({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The address is fixed for the life of the frame: a new one would reload the engine page.
  const [src] = useState(() => stageUrl(baseUrl, true, character));
  const placed = data && view.width && view.height ? placeFrame(data, framing, view, window.devicePixelRatio) : null;
  return (
    <div ref={box} className="engine-view-box">
      <iframe
        title={title}
        src={src}
        style={{
          // A matching color scheme keeps the engine page's background transparent.
          colorScheme: "light",
          ...(placed && {
            left: placed.left,
            top: placed.top,
            width: placed.width,
            height: placed.height,
            transform: placed.stretch === 1 ? undefined : `scale(${placed.stretch})`,
          }),
        }}
      />
    </div>
  );
}
