import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Kind } from "./types.js";

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif"]);
const VIDEO_EXT = new Set([".mp4", ".mov", ".webm", ".mkv", ".m4v", ".avi"]);

export function kindOf(file: string): Kind | null {
  const ext = path.extname(file).toLowerCase();
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  return null;
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    fs.createReadStream(file)
      .on("data", (d) => h.update(d))
      .on("error", reject)
      .on("end", () => resolve(h.digest("hex")));
  });
}

type Sharp = typeof import("sharp");
let sharpMod: Sharp | null | undefined;
async function getSharp(): Promise<Sharp | null> {
  if (sharpMod === undefined) {
    try {
      sharpMod = (await import("sharp")).default as unknown as Sharp;
    } catch {
      console.warn("[shotlog] sharp not available: thumbnails via ffmpeg if it is on PATH");
      sharpMod = null;
    }
  }
  return sharpMod;
}

let ffmpegOk: boolean | undefined;
export function hasFfmpeg(): boolean {
  if (ffmpegOk === undefined) {
    const r = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
    ffmpegOk = r.status === 0;
    if (!ffmpegOk) console.warn("[shotlog] ffmpeg not on PATH: video thumbnails disabled");
  }
  return ffmpegOk;
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

function runOut(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}`))));
  });
}

/** Video length in seconds via ffprobe; null when ffprobe is missing or fails. */
export async function videoDuration(abs: string): Promise<number | null> {
  if (!hasFfmpeg()) return null;
  try {
    const out = await runOut("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", abs]);
    const n = Number.parseFloat(out.trim());
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : null;
  } catch {
    return null;
  }
}

export interface ThumbResult {
  /** File name inside thumbs/ */
  thumb: string | null;
  width: number | null;
  height: number | null;
  duration_sec: number | null;
}

const THUMB_SIZE = 320;

/**
 * Make a thumbnail for an image or video. Never throws: missing tools or
 * unreadable files give a null thumb.
 */
export async function makeThumb(abs: string, kind: Kind, sha: string, thumbsDir: string): Promise<ThumbResult> {
  const out: ThumbResult = { thumb: null, width: null, height: null, duration_sec: null };
  try {
    fs.mkdirSync(thumbsDir, { recursive: true });
    const sharp = await getSharp();
    let source = abs;
    let tmp: string | null = null;
    if (kind === "video") {
      if (!hasFfmpeg()) return out;
      out.duration_sec = await videoDuration(abs);
      tmp = path.join(thumbsDir, `${sha}.frame.png`);
      await run("ffmpeg", ["-y", "-loglevel", "error", "-i", abs, "-frames:v", "1", tmp]);
      source = tmp;
    }
    try {
      if (!sharp && hasFfmpeg()) {
        // No sharp (e.g. the zero-install plugin bundle): scale with ffmpeg.
        const dims = await runOut("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", source]).catch(() => "");
        const m = /(\d+)x(\d+)/.exec(dims);
        if (m) {
          out.width = Number(m[1]);
          out.height = Number(m[2]);
        }
        const name = `${sha}.jpg`;
        const scale = `scale='min(${THUMB_SIZE},iw)':'min(${THUMB_SIZE},ih)':force_original_aspect_ratio=decrease`;
        await run("ffmpeg", ["-y", "-loglevel", "error", "-i", source, "-frames:v", "1", "-vf", scale, "-q:v", "4", path.join(thumbsDir, name)]);
        out.thumb = name;
        return out;
      }
      if (!sharp) {
        // Video frame can still serve as a (full size) thumb without sharp.
        if (tmp) {
          const name = `${sha}.png`;
          fs.renameSync(tmp, path.join(thumbsDir, name));
          tmp = null;
          out.thumb = name;
        }
        return out;
      }
      const meta = await sharp(source).metadata();
      out.width = meta.width ?? null;
      out.height = meta.height ?? null;
      const name = `${sha}.webp`;
      await sharp(source)
        .resize(THUMB_SIZE, THUMB_SIZE, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 80 })
        .toFile(path.join(thumbsDir, name));
      out.thumb = name;
    } finally {
      if (tmp) fs.rmSync(tmp, { force: true });
    }
  } catch (e) {
    console.warn(`[shotlog] thumbnail failed for ${abs}: ${(e as Error).message}`);
  }
  return out;
}
