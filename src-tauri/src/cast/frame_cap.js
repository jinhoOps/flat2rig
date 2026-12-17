// Draws at 30 fps: the body shared by the preview (`preview_cap.js` guards it) and, when the user
// asks for it, the camera window (`cast.rs`). Always wrapped in a function.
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
