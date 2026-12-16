import { useEffect, useRef } from "react";
import { useWindowAway } from "../windowAway";
import "./brand.css";
import { CharacterRig, VIEW, type Expression } from "./characterRig";

/** The logo character, alive: follows the pointer, blinks, and hops when clicked. */
export default function Character({
  expression = "neutral",
  mesh = false,
  className,
}: {
  expression?: Expression;
  mesh?: boolean;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rigRef = useRef<CharacterRig>(undefined as unknown as CharacterRig);
  rigRef.current ??= new CharacterRig();
  const renderRef = useRef<() => void>(() => {});
  const restartRef = useRef<() => void>(() => {});
  const away = useWindowAway();
  const awayRef = useRef(away);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const rig = rigRef.current;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = 0;
    let visible = true;

    const render = () => {
      if (still.matches) rig.settle();
      const scale = canvas.width / VIEW.w;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(scale, 0, 0, scale, -VIEW.x * scale, -VIEW.y * scale);
      rig.draw(ctx, scale);
    };
    renderRef.current = render;
    const tick = (now: number) => {
      rig.step(last ? (now - last) / 1000 : 0);
      last = now;
      render();
      frame = requestAnimationFrame(tick);
    };
    const restart = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (still.matches) render();
      else if (visible && !awayRef.current) frame = requestAnimationFrame(tick);
    };
    restartRef.current = restart;

    const resize = new ResizeObserver(() => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio));
      canvas.height = Math.max(1, Math.round((canvas.width * VIEW.h) / VIEW.w));
      render();
    });
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      restart();
    });
    const look = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      const reach = Math.max(box.width, 360) * 0.75;
      const clamp = (v: number) => Math.max(-1, Math.min(1, v));
      rig.look = {
        x: clamp((e.clientX - box.left - box.width / 2) / reach),
        y: clamp((e.clientY - box.top - box.height * 0.43) / reach),
      };
    };
    const release = () => (rig.look = null);
    const releaseTouch = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") release();
    };

    resize.observe(canvas);
    seen.observe(canvas);
    window.addEventListener("pointermove", look);
    window.addEventListener("pointerup", releaseTouch);
    window.addEventListener("pointercancel", release);
    document.documentElement.addEventListener("pointerleave", release);
    still.addEventListener("change", restart);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      seen.disconnect();
      window.removeEventListener("pointermove", look);
      window.removeEventListener("pointerup", releaseTouch);
      window.removeEventListener("pointercancel", release);
      document.documentElement.removeEventListener("pointerleave", release);
      still.removeEventListener("change", restart);
    };
  }, []);

  useEffect(() => {
    awayRef.current = away;
    restartRef.current();
  }, [away]);

  useEffect(() => {
    rigRef.current.expression = expression;
    rigRef.current.mesh = mesh;
    renderRef.current();
  }, [expression, mesh]);

  return (
    <canvas
      ref={canvasRef}
      className={["brand-character", className].filter(Boolean).join(" ")}
      role="img"
      aria-label="커서를 따라 움직이는 flat2rig 로고 캐릭터"
      onClick={() => rigRef.current.poke()}
    />
  );
}
