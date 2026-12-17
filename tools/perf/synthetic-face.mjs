// Draws a shaded mannequin (head, shoulders, arms; no photo of any person) that MediaPipe's models pick up, so
// tracking does its full work on the fake camera:  node synthetic-face.mjs out.png
import { createCanvas } from "@napi-rs/canvas";
import fs from "node:fs";

const c = createCanvas(640, 480), g = c.getContext("2d");
const oval = (x, y, rx, ry, fill) => {
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  g.fillStyle = fill;
  g.fill();
};
const soft = (x, y, r, color) => {
  const s = g.createRadialGradient(x, y, 0, x, y, r);
  s.addColorStop(0, color);
  s.addColorStop(1, color.replace(/[\d.]+\)$/, "0)"));
  oval(x, y, r, r, s);
};
g.fillStyle = "#b9bfc6";
g.fillRect(0, 0, 640, 480);
// Body: torso, then the arms hanging a little apart from it.
g.lineCap = "round";
g.lineJoin = "round";
const limb = (points, width, color) => {
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
};
g.fillStyle = "#41506a";
g.beginPath();
g.roundRect(230, 265, 180, 230, 60);
g.fill();
for (const m of [-1, 1]) {
  limb([[320 + m * 85, 300], [320 + m * 140, 390], [320 + m * 150, 462]], 44, "#41506a");
  oval(320 + m * 150, 468, 20, 22, "#c79a7d");
}
g.save();
// The head, drawn large and shrunk onto the shoulders.
g.translate(320, 150);
g.scale(0.66, 0.66);
g.translate(-320, -230);
g.fillStyle = "#c79a7d";
g.fillRect(272, 320, 96, 110);
oval(320, 200, 142, 180, "#3a2a20"); // hair
const skin = g.createRadialGradient(305, 200, 30, 320, 230, 190);
skin.addColorStop(0, "#f1cdb2");
skin.addColorStop(1, "#c2906f");
oval(320, 228, 118, 158, skin);
oval(320, 100, 116, 46, "#3a2a20"); // fringe
for (const x of [270, 370]) {
  soft(x, 206, 46, "rgba(120,75,55,0.55)"); // socket
  oval(x, 210, 25, 12, "#f4efec");
  oval(x, 210, 11, 11, "#5b3d2a");
  oval(x, 210, 5, 5, "#120c08");
  oval(x - 4, 206, 2.5, 2.5, "#ffffff");
  g.strokeStyle = "#4a2f22";
  g.lineWidth = 3;
  g.beginPath();
  g.ellipse(x, 211, 26, 13, 0, Math.PI * 1.05, Math.PI * 1.95);
  g.stroke();
  g.lineWidth = 8;
  g.beginPath();
  g.moveTo(x - 30, 184);
  g.quadraticCurveTo(x, 170, x + 30, 184);
  g.stroke();
}
soft(320, 250, 26, "rgba(255,228,208,0.9)"); // nose bridge and tip
soft(302, 268, 18, "rgba(130,80,60,0.6)");
soft(338, 268, 18, "rgba(130,80,60,0.6)");
oval(308, 275, 7, 4, "#7a4a38");
oval(332, 275, 7, 4, "#7a4a38");
g.fillStyle = "#a9544f";
g.beginPath();
g.moveTo(278, 318);
g.quadraticCurveTo(305, 303, 320, 310);
g.quadraticCurveTo(335, 303, 362, 318);
g.quadraticCurveTo(320, 344, 278, 318);
g.fill();
g.strokeStyle = "#6e2f2e";
g.lineWidth = 2.5;
g.beginPath();
g.moveTo(278, 318);
g.quadraticCurveTo(320, 322, 362, 318);
g.stroke();
soft(320, 362, 30, "rgba(245,210,190,0.7)");
g.restore();
fs.writeFileSync(process.argv[2], c.toBuffer("image/png"));
