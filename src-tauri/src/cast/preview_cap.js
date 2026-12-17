// Added by the app to every frame of its own windows (`cast::preview_cap`); it acts only in the
// broadcast screen's preview: a sub-frame on the local engine whose address carries `f2rPreview=1`.
// OBS runs its own browser, and the camera and pet windows have no such mark. Draws at 30 fps.
if (window === window.top || location.protocol !== "http:" || location.hostname !== "127.0.0.1") return;
if (new URLSearchParams(location.search).get("f2rPreview") !== "1") return;

const GAP = 1000 / 30;
const raf = window.requestAnimationFrame.bind(window);
const caf = window.cancelAnimationFrame.bind(window);
// Our own ids: a callback put off to a later frame must still be cancellable by the id it was given.
const pending = new Map();
let last = 0;
let next = 0;
let frame = -1;
let draw = false;
window.requestAnimationFrame = (callback) => {
  const id = ++last;
  const tick = (now) => {
    // Decided once per frame, so that all loops draw in the same ones.
    if (now !== frame) {
      frame = now;
      draw = now >= next - 2;
      if (draw) next = Math.max(next + GAP, now);
    }
    if (!draw) return void pending.set(id, raf(tick));
    pending.delete(id);
    callback(now);
  };
  pending.set(id, raf(tick));
  return id;
};
window.cancelAnimationFrame = (id) => {
  caf(pending.get(id));
  pending.delete(id);
};
