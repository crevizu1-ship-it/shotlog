import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.js";
import type { DB } from "./db.js";
import { kindOf, sha256File } from "./media.js";
import type { AssetRow } from "./types.js";

export interface InputCheck {
  path: string;
  exists: boolean;
  known: boolean;
  /** Depth the file has (known) or would get as a fresh source input (0). */
  depth: number | null;
  origin: string | null;
  asset_id: number | null;
  producedBy: number | null;
  takes: { cut: string; take_no: number }[];
  /** Set when feeding this file into a ref_image run would be a re-feed (depth >= 1). */
  warning: string | null;
}

/** Look up files by content hash and report their depth before they are used as inputs. */
export async function checkInputs(cfg: Config, db: DB, paths: string[]): Promise<InputCheck[]> {
  const out: InputCheck[] = [];
  for (const p of paths) {
    const abs = path.resolve(cfg.project, p);
    const base: InputCheck = { path: p, exists: false, known: false, depth: null, origin: null, asset_id: null, producedBy: null, takes: [], warning: null };
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile() || !kindOf(abs)) {
      out.push({ ...base, warning: fs.existsSync(abs) ? "not an image or video" : "file not found" });
      continue;
    }
    const sha = await sha256File(abs);
    const a = db.prepare("SELECT * FROM asset WHERE sha256 = ?").get(sha) as AssetRow | undefined;
    if (!a) {
      out.push({ ...base, exists: true, depth: 0, origin: null });
      continue;
    }
    const produced = db.prepare("SELECT MIN(run_id) AS r FROM run_output WHERE asset_id = ?").get(a.id) as { r: number | null };
    const takes = db
      .prepare(
        "SELECT r.cut, ro.take_no FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE ro.asset_id = ? AND ro.take_no IS NOT NULL ORDER BY r.cut, ro.take_no",
      )
      .all(a.id) as { cut: string; take_no: number }[];
    out.push({
      ...base,
      exists: true,
      known: true,
      depth: a.depth,
      origin: a.origin,
      asset_id: a.id,
      producedBy: produced.r,
      takes: takes.map((t) => ({ ...t })),
      warning: a.depth >= 1 ? `generated image (depth ${a.depth}): using it as a ref_image input is a re-feed` : null,
    });
  }
  return out;
}
