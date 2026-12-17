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

  // This window is never seen, yet the studio draws the whole character in it on every frame. Its draw
  // calls into canvases of the page are dropped; detached canvases (the face and body models' own GPU
  // work) draw as before, and what goes to OBS is parameter values, computed apart from the drawing.
  for (const name of ["WebGLRenderingContext", "WebGL2RenderingContext"]) {
    const gl = window[name]?.prototype;
    if (!gl) continue;
    for (const draw of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
      const real = gl[draw];
      if (!real) continue;
      gl[draw] = function (...args) {
        if (!this.canvas?.isConnected) return real.apply(this, args);
      };
    }
  }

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
  let tracking = false;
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
        tracking = true;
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
  // 팔 따라하기: a body model on the same frames. Six points per step leave the window, nothing else.
  // The model is downloaded once into this window's own profile and checked before every use.
  const POSE_MODEL = {
    url: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
    sha256: "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a",
  };
  const POSE_MS = 80;
  const poseModel = async () => {
    const cache = await caches.open("f2r-pose");
    const kept = await cache.match(POSE_MODEL.url);
    const response = kept ?? (await fetch(POSE_MODEL.url));
    if (!response.ok) throw new Error(`model ${response.status}`);
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))];
    if (hash.map((b) => b.toString(16).padStart(2, "0")).join("") !== POSE_MODEL.sha256) {
      await cache.delete(POSE_MODEL.url);
      throw new Error("model checksum");
    }
    if (!kept) await cache.put(POSE_MODEL.url, response);
    return bytes;
  };
  // The engine's own copy of MediaPipe, as its dev server serves it. (A test puts its own here.)
  const vision =
    window.__F2R_VISION__ ?? (() => import(`${location.origin}/node_modules/@mediapipe/tasks-vision/vision_bundle.mjs`));
  const createPose = async () => {
    const { FilesetResolver, PoseLandmarker } = await vision();
    const fileset = await FilesetResolver.forVisionTasks("./mediapipe/wasm");
    const model = await poseModel();
    const create = (delegate) =>
      PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model.slice(), delegate },
        runningMode: "VIDEO",
        numPoses: 1,
      });
    try {
      return await create("GPU");
    } catch {
      return await create("CPU");
    }
  };

  let landmarker = null;
  let seq = 0;
  let videoTime = -1;
  const thousandth = (v) => Math.round(v * 1000) / 1000 || 0;
  const send = (report) => {
    document.title = `f2r:${JSON.stringify({ ...report, seq: seq++ })}`;
  };
  const poseStep = () => {
    const video = document.querySelector("video");
    if (video?.srcObject?.active && video.readyState >= 2 && video.currentTime !== videoTime) {
      videoTime = video.currentTime;
      try {
        const body = landmarker.detectForVideo(video, performance.now()).landmarks?.[0];
        // Shoulders, elbows, wrists.
        const pose = body
          ? [11, 12, 13, 14, 15, 16].map((i) => [body[i].x, body[i].y, body[i].visibility ?? 0].map(thousandth))
          : [];
        send({ pose, aspect: thousandth(video.videoWidth / video.videoHeight || 4 / 3) });
      } catch {
        /* this frame only */
      }
    }
    setTimeout(poseStep, POSE_MS);
  };
  // After the face tracker has taken a step: both load the same wasm runtime, one after the other.
  const startPose = async () => {
    if (!tracking) return void setTimeout(startPose, 300);
    try {
      landmarker = await createPose();
      poseStep();
    } catch {
      send({ poseError: true });
    }
  };

  window.addEventListener("DOMContentLoaded", () => {
    setTimeout(tick, 500);
    if (config.arms) void startPose();
  });
})();
