// What the broadcast address (`/?obs=1&char=…`) shows when a character has a scene: the engine's own page in a frame,
// untouched, and a canvas over it that shows only while a move of the clothes is played.
//
// During the move the canvas takes the place of the engine's page: it draws the engine's picture, the strokes and the
// close-ups together, 24 (or 30) times a second, so that everything seen changes at once. The engine goes on at full
// speed underneath and is seen again the moment the move is over, is cut off, or anything here goes wrong.
import { createCover, createScene, FPS, prepare } from "./scene.js";

/** Shown this much late, so that what the app sends for a picture has arrived. */
const LATE_MS = 28;
/** A page opened in the middle of a move leaves that one out. */
const BEGIN_MS = 600;

const query = new URLSearchParams(location.search);
const frame = document.createElement("iframe");
frame.allow = "autoplay";
query.set("f2rInner", "1");
frame.src = `/?${query}`;
const canvas = document.createElement("canvas");
const ctx = canvas.getContext("2d");
const makeCanvas = (width, height) => Object.assign(document.createElement("canvas"), { width, height });

const scenes = new Map();
/** When the scene of a character was last asked for. */
const asked = new Map();
const AGAIN_MS = 5000;
let character = query.get("char");
let move = null;
/** Which parts are switched on and off, as the app says: the accessories of a drawn figure follow. */
let props = {};
/** Where the address puts the character. */
const placed = Object.fromEntries(["zoom", "panX", "panY"].filter((k) => query.has(k)).map((k) => [k, Number(query.get(k))]));
const stats = { pictures: 0, ms: 0, worst: 0, times: [] };

/** The scene of a character with its pictures, ready before it is needed; null without one. */
async function load(id) {
  // One that was not to be had, as while the engine is still starting, is asked for again after a while.
  if (!id || scenes.get(id) || performance.now() - (asked.get(id) ?? -Infinity) < AGAIN_MS) return;
  asked.set(id, performance.now());
  try {
    const home = `/characters/${encodeURIComponent(id)}`;
    const response = await fetch(`${home}/f2r-fx.json`);
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("json")) return;
    const data = await response.json();
    const images = {};
    await Promise.all(
      Object.keys(data.images ?? {}).map(async (name) => {
        const image = new Image();
        image.src = `${home}/parts/f2r_${name}.png`;
        await image.decode();
        images[name] = await createImageBitmap(image);
      }),
    );
    prepare(data);
    scenes.set(id, { data, images });
  } catch (error) {
    console.warn("flat2rig: no scene for", id, error);
  }
}

/** The app names its messages `f2r-skill:<place in the move, ms>:<ms played>` (`:c` while a camera is followed) and `f2r-skill:end`. */
function heard(message) {
  if (typeof message.characterId === "string" && message.characterId !== character) {
    character = message.characterId;
    props = {};
    stop();
    void load(character);
  }
  if (message.props) props = { ...props, ...message.props };
  const [tag, at, played, camera] = String(message.requestId ?? "").split(":");
  if (tag !== "f2r-skill") return;
  if (at === "end") return stop();
  const began = performance.now() - Number(played);
  if (!move) {
    const scene = scenes.get(character);
    if (!scene) void load(character);
    if (!scene || !(Number(at) < BEGIN_MS)) return;
    const fps = Number(query.get("fps")) || scene.data.fps || FPS;
    move = { scene: createScene(scene.data, scene.images, makeCanvas), length: scene.data.length ?? 5 * FPS, gap: 1000 / fps, shown: -1, began, cover: createCover(scene.data.covers), changes: [] };
  }
  // The message that was held up least tells best when it began.
  move.began = Math.min(move.began, began);
  Object.assign(move, { place: Number(at), placeAt: Number(played) });
  if (message.props) move.changes.push({ place: Number(at), at: performance.now(), tick: ticks, camera: camera === "c" });
}

/** The engine's picture as it was last shown. */
const kept = makeCanvas(0, 0);
function keep(live) {
  if (kept.width !== live.width || kept.height !== live.height) Object.assign(kept, { width: live.width, height: live.height });
  const pen = kept.getContext("2d");
  pen.clearRect(0, 0, kept.width, kept.height);
  pen.drawImage(live, 0, 0);
}

/** The engine's own canvas with the character. */
const engineCanvas = () => [...(frame.contentDocument?.querySelectorAll("canvas") ?? [])].sort((a, b) => b.width * b.height - a.width * a.height)[0];

/** Whether the engine shows her: right after the app is started, or this page opened, it is still loading. */
const probe = makeCanvas(32, 32);
function onStage(live) {
  if (!live?.width || !live.height) return false;
  const pen = probe.getContext("2d", { willReadFrequently: true });
  pen.clearRect(0, 0, 32, 32);
  pen.drawImage(live, 0, 0, 32, 32);
  return pen.getImageData(0, 0, 32, 32).data.some((v, i) => i % 4 === 3 && v > 128);
}

function stop() {
  move = null;
  kept.width = 0;
  canvas.style.display = "none";
  frame.style.opacity = "";
}

/** How often the page has been drawn. */
let ticks = 0;

function tick() {
  requestAnimationFrame(tick);
  ticks++;
  if (!move) return;
  const played = performance.now() - move.began - LATE_MS;
  const n = Math.floor((move.place + played - move.placeAt) / move.gap);
  if (n < 0 || n === move.shown) return;
  // Without her there would be a sword and an arm in the air. Asked again with the next message while it has just begun.
  if (move.shown < 0 && !onStage(engineCanvas())) return stop();
  move.shown = n;
  const due = (n * move.gap * FPS) / 1000;
  if (due >= move.length) return stop();
  const began = performance.now();
  const { changes } = move;
  const { f, early, soon } = move.cover(due, began, (swap) => {
    const change = changes.find(({ place }) => place >= (swap * 1000) / FPS - 1);
    return change ? { at: change.at, ticks: ticks - change.tick, camera: change.camera } : null;
  });
  try {
    const [width, height] = [Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio)];
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    const live = engineCanvas();
    if (live && soon && !early) keep(live);
    move.scene.draw(ctx, f, { width, height, live: early && kept.width === live?.width ? kept : live, props, Path: Path2D, ...placed });
    canvas.style.display = "block";
    frame.style.opacity = "0";
  } catch (error) {
    // Whatever it is, she must not be gone.
    console.warn("flat2rig: scene stopped", error);
    stop();
  }
  const took = performance.now() - began;
  stats.pictures++;
  stats.ms += took;
  stats.worst = Math.max(stats.worst, took);
  stats.times.push(began);
}

document.body.append(frame, canvas);
// By our own way and not the engine's: that one is closed to this page while a camera is followed.
new EventSource("/f2r/said").onmessage = (e) => heard(JSON.parse(e.data));
window.f2rStage = { stats, get playing() { return !!move; } };
void load(character);
requestAnimationFrame(tick);
