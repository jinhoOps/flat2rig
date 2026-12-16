// Runs before the engine's studio page in flat2rig's camera window. The page's files are not
// changed: this picks the devices, presses its own tracking buttons and reports numbers through the
// document title.
//
// RULE: the raw camera picture is never shown, anywhere. A stream that shows the streamer's real
// face by accident cannot be undone. So nothing of this page is painted (the video and every canvas
// are `display:none`), the window is off screen and excluded from capture (cast.rs), and what
// leaves it is landmark coordinates, never pixels.
(() => {
  const config = window.__F2R_TRACKER__;
  if (!config || window.top !== window || location.origin !== config.origin) return;

  const hide = () => {
    const style = document.createElement("style");
    style.setAttribute("data-f2r-hide", "");
    style.textContent = "video,canvas{display:none!important}body{visibility:hidden!important}";
    document.documentElement.append(style);
  };
  // Before the page has created anything.
  if (document.documentElement) hide();
  else
    new MutationObserver((_, observer) => {
      if (!document.documentElement) return;
      observer.disconnect();
      hide();
    }).observe(document, { childList: true });

  try {
    localStorage.setItem("live2d-studio-tracking-source", "webcam");
  } catch {
    /* the page's default is the webcam */
  }
  const media = navigator.mediaDevices;
  let error = "";
  if (media && media.getUserMedia) {
    const request = media.getUserMedia.bind(media);
    const pick = async (kind, label, wanted) => {
      if (!label || !wanted) return wanted;
      const found = (await media.enumerateDevices()).find((d) => d.kind === kind && d.label === label);
      if (!found) return wanted;
      const rest = typeof wanted === "object" ? { ...wanted } : {};
      delete rest.facingMode;
      return { ...rest, deviceId: { exact: found.deviceId } };
    };
    media.getUserMedia = async (constraints) => {
      try {
        return await request({
          ...constraints,
          video: await pick("videoinput", config.camera, constraints.video),
          audio: await pick("audioinput", config.mic, constraints.audio),
        });
      } catch (e) {
        if (constraints.video) error = e.name || String(e);
        throw e;
      }
    };
  }

  // The page draws its landmarks (lines and dots on an empty canvas) once per step. Their
  // coordinates say whether a face is found; a changed set is one tracked frame.
  const overlay = () => document.querySelector("video")?.parentElement?.querySelector("canvas");
  let dots = [];
  let points = [];
  let last = "";
  let frames = 0;
  let steps = 0;
  const context = window.CanvasRenderingContext2D?.prototype;
  if (context) {
    const { arc, clearRect } = context;
    const finish = () => {
      const key = dots.map((d) => `${d[0]},${d[1]}`).join(";");
      if (key && key !== last) frames++;
      last = key;
      points = dots;
      dots = [];
    };
    context.clearRect = function (...args) {
      if (this.canvas === overlay()) {
        finish();
        steps++;
      }
      return clearRect.apply(this, args);
    };
    context.arc = function (x, y, r, ...rest) {
      // The larger dots are the key points (eyes, mouth, nose).
      if (this.canvas === overlay() && r > 2)
        dots.push([Math.round((x / this.canvas.width) * 1000) / 1000, Math.round((y / this.canvas.height) * 1000) / 1000]);
      return arc.call(this, x, y, r, ...rest);
    };
  }

  let cameraPressed = 0;
  let micPressed = 0;
  let devices = [];
  let since = Date.now();
  let count = 0;

  const tick = async () => {
    const video = document.querySelector("video");
    const camera = document.querySelector("button[data-camera-panel]");
    const running = !!video?.srcObject?.active;
    const busy = camera?.getAttribute("aria-busy") === "true";
    if (running) error = "";
    // Pressed once; a refused or missing camera is reported, not retried.
    if (!running && !busy && !error && camera && cameraPressed < 1) {
      cameraPressed++;
      camera.click();
    }
    const mic = [...document.querySelectorAll("button[aria-pressed]")].find((b) =>
      b.querySelector("svg.lucide-mic, svg.lucide-mic-off"),
    );
    const micOn = mic?.getAttribute("aria-pressed") === "true";
    if (running && mic && micOn !== !!config.lipSync && micPressed < 1) {
      micPressed++;
      mic.click();
    }
    if (count++ % 4 === 0) {
      try {
        devices = await media.enumerateDevices();
      } catch {
        /* no list */
      }
    }
    const labels = (kind) => devices.filter((d) => d.kind === kind && d.label).map((d) => d.label);
    const seconds = (Date.now() - since) / 1000;
    const fps = seconds > 0 ? Math.round(frames / seconds) : 0;
    const tracked = steps > 0;
    frames = 0;
    steps = 0;
    since = Date.now();
    const report = {
      camera: running ? "on" : error ? "error" : "starting",
      error,
      // Unknown until the tracker has taken a step.
      face: running && tracked ? points.length > 0 : undefined,
      fps,
      points: running ? points : [],
      mic: micOn,
      device: video?.srcObject?.getVideoTracks?.()[0]?.label ?? "",
      cameras: labels("videoinput"),
      mics: labels("audioinput"),
    };
    const title = `f2r:${JSON.stringify(report)}`;
    if (document.title !== title) document.title = title;
    setTimeout(tick, 500);
  };
  window.addEventListener("DOMContentLoaded", () => setTimeout(tick, 500));
})();
