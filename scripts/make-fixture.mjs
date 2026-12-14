// Regenerates the small images/video in fixtures/sample-project.
// Usage: node scripts/make-fixture.mjs   (needs sharp; ffmpeg optional for the video)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve(import.meta.dirname, "../fixtures/sample-project");

function svg(w, h, bg1, bg2, title, sub) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient></defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
  <circle cx="${w * 0.5}" cy="${h * 0.42}" r="${Math.min(w, h) * 0.18}" fill="rgba(255,255,255,0.35)"/>
  <text x="50%" y="${h * 0.78}" font-family="Arial, sans-serif" font-size="${Math.round(w / 14)}" fill="#fff" text-anchor="middle" font-weight="bold">${title}</text>
  <text x="50%" y="${h * 0.88}" font-family="Arial, sans-serif" font-size="${Math.round(w / 26)}" fill="#fff" text-anchor="middle">${sub}</text>
</svg>`);
}

const images = [
  ["source/cut01_frame.png", 480, 270, "#1d3557", "#457b9d", "CUT01 source frame", "depth 0"],
  ["source/cut02_frame.png", 480, 270, "#2d6a4f", "#95d5b2", "CUT02 source frame", "depth 0"],
  ["source/mina_sheet.png", 360, 360, "#6d597a", "#e56b6f", "Mina character sheet", "depth 0"],
  ["renders/cut01_ref_v1.png", 480, 270, "#3a0ca3", "#4cc9f0", "cut01 ref v1", "nano-banana seed 1111"],
  ["renders/cut01_ref_v2.png", 480, 270, "#7209b7", "#4cc9f0", "cut01 ref v2", "nano-banana seed 2222"],
  ["renders/cut01_ref_v3_refeed.png", 480, 270, "#b5179e", "#f72585", "cut01 ref v3 (re-feed)", "input was v2: depth 2"],
  ["renders/cut02_comfy_00001.png", 480, 270, "#264653", "#e9c46a", "cut02 comfy 00001", "flux seed 42"],
  ["renders/cut02_comfy_00002.png", 480, 270, "#264653", "#f4a261", "cut02 comfy 00002", "flux seed 43"],
  ["source/cut03_frame.png", 480, 270, "#432818", "#bb9457", "CUT03 source frame", "depth 0"],
  ["source/alley_day.png", 480, 270, "#495057", "#adb5bd", "alley (day)", "background"],
  ["source/alley_night.png", 480, 270, "#14213d", "#3a506b", "alley (night)", "background"],
  ["source/mina_side.png", 360, 360, "#6d597a", "#b56576", "Mina side view", "character"],
  ["source/glove_crop.png", 240, 240, "#e5e5e5", "#a3a3a3", "white mitten", "prop"],
  ["renders/cut03_ref_v1.png", 480, 270, "#5f0f40", "#9a031e", "cut03 ref v1", "bundles"],
  ["renders/cut03_ref_v2.png", 480, 270, "#5f0f40", "#fb8b24", "cut03 ref v2", "bundles"],
];

for (const [rel, w, h, a, b, t, s] of images) {
  const out = path.join(root, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  await sharp(svg(w, h, a, b, t, s)).png({ compressionLevel: 9 }).toFile(out);
}

// Mina face crop, cut out of the character sheet (crop keeps the sheet's depth 0).
await sharp(path.join(root, "source/mina_sheet.png"))
  .extract({ left: 110, top: 70, width: 140, height: 140 })
  .toFile(path.join(root, "source/mina_face_crop.png"));

// Tiny videos (first frame from a ref image) if ffmpeg exists.
function video(from, out, seconds) {
  const r = spawnSync("ffmpeg", [
    "-y", "-loglevel", "error", "-loop", "1", "-i", path.join(root, from),
    "-vf", `zoompan=z='min(zoom+0.01,1.3)':d=${12 * seconds}:s=320x180,format=yuv420p`, "-t", String(seconds), "-r", "12",
    "-c:v", "libx264", "-crf", "35", path.join(root, out),
  ]);
  console.log(r.status === 0 ? `video ok: ${out}` : `ffmpeg missing or failed: ${out} skipped`);
}
video("renders/cut01_ref_v2.png", "renders/cut01_video_v1.mp4", 1);
video("renders/cut01_ref_v2.png", "renders/cut01_video_v2.mp4", 2);
video("renders/cut03_ref_v2.png", "renders/cut03_video_v1.mp4", 3);
console.log("fixture images written to", root);
