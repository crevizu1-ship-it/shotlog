// Reference bundles ("nodes"): named boxes on the canvas that hold the
// character sheets, backgrounds and props a generation keeps attaching.
// A run that uses a bundle stores its members as inputs (frozen at that
// moment) plus a run_group row, so later edits to the bundle never rewrite history.
import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.js";
import { now, type DB } from "./db.js";
import { thumbnailAssets } from "./ingest.js";
import { kindOf, sha256File } from "./media.js";
import type { AssetRow, Origin, Role } from "./types.js";

export const GROUP_KINDS = ["character", "background", "prop", "other"] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];

/** Role given to bundle members when the sidecar input does not say. */
export const DEFAULT_ROLE: Record<GroupKind, Role> = {
  character: "character_ref",
  background: "style_ref",
  prop: "style_ref",
  other: "style_ref",
};

/** Origin recorded for a file first seen as a bundle member. */
const MEMBER_ORIGIN: Record<GroupKind, Origin> = {
  character: "character_sheet",
  background: "source_frame",
  prop: "source_frame",
  other: "source_frame",
};

export class GroupError extends Error {}

export interface GroupRow {
  id: number;
  name: string;
  kind: GroupKind;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  /** Position of the box on the viewer canvas, set by dragging; null = placed automatically. */
  ax: number | null;
  ay: number | null;
  created_at: string;
  updated_at: string;
}

export interface MemberRow extends AssetRow {
  group_id: number;
  ord: number;
  label: string | null;
}

/** Find a bundle by numeric id or exact name. */
export function findGroup(db: DB, ref: string | number): GroupRow | null {
  const key = String(ref).trim();
  if (/^\d+$/.test(key)) {
    const byId = db.prepare("SELECT * FROM ref_group WHERE id = ?").get(Number(key)) as GroupRow | undefined;
    if (byId) return byId;
  }
  return groupByName(db, key);
}

function groupByName(db: DB, name: string): GroupRow | null {
  return (db.prepare("SELECT * FROM ref_group WHERE name = ?").get(name) as GroupRow | undefined) ?? null;
}

export function groupMembers(db: DB, groupId: number): MemberRow[] {
  return db
    .prepare(
      `SELECT a.*, m.group_id, m.ord, m.label FROM ref_group_member m JOIN asset a ON a.id = m.asset_id
       WHERE m.group_id = ? ORDER BY m.ord, a.id`,
    )
    .all(groupId) as unknown as MemberRow[];
}

export function listGroupRows(db: DB): GroupRow[] {
  return db.prepare("SELECT * FROM ref_group ORDER BY kind, name").all() as unknown as GroupRow[];
}

/** How many runs used each bundle. */
export function groupUsage(db: DB): Map<number, number> {
  const m = new Map<number, number>();
  for (const r of db.prepare("SELECT group_id, COUNT(*) AS n FROM run_group GROUP BY group_id").all() as { group_id: number; n: number }[])
    m.set(r.group_id, r.n);
  return m;
}

type Box = { x?: number | null; y?: number | null; w?: number | null; h?: number | null };

function checkBox(b: Box) {
  for (const k of ["x", "y", "w", "h"] as const) {
    const v = b[k];
    if (v != null && (typeof v !== "number" || !Number.isFinite(v))) throw new GroupError(`${k} must be a number`);
  }
  for (const k of ["w", "h"] as const) if (b[k] != null && b[k]! <= 0) throw new GroupError(`${k} must be > 0`);
}

export function createGroup(db: DB, g: { name: string; kind?: string } & Box): GroupRow {
  const name = (g.name ?? "").trim();
  if (!name) throw new GroupError("name is required");
  const kind = (g.kind ?? "other") as GroupKind;
  if (!GROUP_KINDS.includes(kind)) throw new GroupError(`kind must be one of ${GROUP_KINDS.join(", ")}`);
  checkBox(g);
  if (groupByName(db, name)) throw new GroupError(`a bundle named "${name}" already exists`);
  const t = now();
  const r = db
    .prepare("INSERT INTO ref_group (name, kind, x, y, w, h, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(name, kind, g.x ?? null, g.y ?? null, g.w ?? null, g.h ?? null, t, t);
  return findGroup(db, Number(r.lastInsertRowid))!;
}

export function updateGroup(db: DB, ref: string | number, patch: { name?: string; kind?: string } & Box): GroupRow {
  const g = findGroup(db, ref);
  if (!g) throw new GroupError(`no bundle ${ref}`);
  const next = { ...g };
  if (patch.name !== undefined) {
    const name = String(patch.name).trim();
    if (!name) throw new GroupError("name cannot be empty");
    const other = groupByName(db, name);
    if (other && other.id !== g.id) throw new GroupError(`a bundle named "${name}" already exists`);
    next.name = name;
  }
  if (patch.kind !== undefined) {
    if (!GROUP_KINDS.includes(patch.kind as GroupKind)) throw new GroupError(`kind must be one of ${GROUP_KINDS.join(", ")}`);
    next.kind = patch.kind as GroupKind;
  }
  checkBox(patch);
  for (const k of ["x", "y", "w", "h"] as const) if (patch[k] !== undefined) next[k] = patch[k] ?? null;
  db.prepare("UPDATE ref_group SET name = ?, kind = ?, x = ?, y = ?, w = ?, h = ?, updated_at = ? WHERE id = ?").run(
    next.name,
    next.kind,
    next.x,
    next.y,
    next.w,
    next.h,
    now(),
    g.id,
  );
  return findGroup(db, g.id)!;
}

/** Add a file (path relative to the project) or a known asset to a bundle. Re-adding updates label/order. */
/** A file by path (relative to the project, or absolute) or a known asset id; an unseen file is registered. */
export async function resolveAsset(cfg: Config, db: DB, m: { path?: string; asset_id?: number }, origin: Origin): Promise<AssetRow> {
  let asset: AssetRow | undefined;
  if (m.asset_id != null) {
    asset = db.prepare("SELECT * FROM asset WHERE id = ?").get(m.asset_id) as AssetRow | undefined;
    if (!asset) throw new GroupError(`unknown asset ${m.asset_id}`);
    return asset;
  }
  if (!m.path) throw new GroupError("give path or asset_id");
  const abs = path.resolve(cfg.project, m.path);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new GroupError(`file not found: ${m.path}`);
  const kind = kindOf(abs);
  if (!kind) throw new GroupError(`not an image or video: ${m.path}`);
  const sha = await sha256File(abs);
  asset = db.prepare("SELECT * FROM asset WHERE sha256 = ?").get(sha) as AssetRow | undefined;
  if (!asset) {
    const r = db
      .prepare("INSERT INTO asset (sha256, path, kind, origin, depth, created_at) VALUES (?, ?, ?, ?, 0, ?)")
      .run(sha, path.relative(cfg.project, abs).split(path.sep).join("/"), kind, origin, now());
    asset = db.prepare("SELECT * FROM asset WHERE id = ?").get(Number(r.lastInsertRowid)) as unknown as AssetRow;
    await thumbnailAssets(cfg, db, [asset]);
  }
  return asset;
}

type FileRef = { path?: string; asset_id?: number };

/**
 * Record what a file was made from, when no logged run says so (e.g. a character sheet made by hand
 * or elsewhere). Linking again is a no-op; `replace` drops the old list first.
 */
export async function linkSources(cfg: Config, db: DB, target: FileRef, sources: (FileRef & { note?: string })[], replace = false) {
  if (!sources.length && !replace) throw new GroupError("give at least one source");
  const a = await resolveAsset(cfg, db, target, "character_sheet");
  const resolved = [];
  for (const s of sources) resolved.push({ asset: await resolveAsset(cfg, db, s, "source_frame"), note: s.note ?? null });
  if (resolved.some((s) => s.asset.id === a.id)) throw new GroupError("a file cannot be its own source");
  db.exec("BEGIN");
  try {
    if (replace) db.prepare("DELETE FROM asset_source WHERE asset_id = ?").run(a.id);
    let ord = (db.prepare("SELECT COALESCE(MAX(ord), -1) AS m FROM asset_source WHERE asset_id = ?").get(a.id) as { m: number }).m;
    const ins = db.prepare(
      "INSERT INTO asset_source (asset_id, source_id, note, ord, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (asset_id, source_id) DO UPDATE SET note = COALESCE(excluded.note, note)",
    );
    for (const s of resolved) ins.run(a.id, s.asset.id, s.note, ++ord, now());
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return a;
}

/** Remove recorded sources of a file: the ones given, or all of them. */
export async function unlinkSources(cfg: Config, db: DB, target: FileRef, sources?: FileRef[]) {
  const a = await resolveAsset(cfg, db, target, "character_sheet");
  if (!sources?.length) db.prepare("DELETE FROM asset_source WHERE asset_id = ?").run(a.id);
  else for (const s of sources) db.prepare("DELETE FROM asset_source WHERE asset_id = ? AND source_id = ?").run(a.id, (await resolveAsset(cfg, db, s, "source_frame")).id);
  return a;
}

/** Put a bundle's box at a canvas position (null, null = back to automatic placement). */
export function placeGroup(db: DB, ref: string | number, ax: number | null, ay: number | null): GroupRow {
  const g = findGroup(db, ref);
  if (!g) throw new GroupError(`no bundle ${ref}`);
  for (const v of [ax, ay]) if (v != null && (typeof v !== "number" || !Number.isFinite(v))) throw new GroupError("position must be numbers");
  if ((ax == null) !== (ay == null)) throw new GroupError("give both ax and ay, or neither");
  db.prepare("UPDATE ref_group SET ax = ?, ay = ?, updated_at = ? WHERE id = ?").run(ax, ay, now(), g.id);
  return findGroup(db, g.id)!;
}

/** Forget every dragged position: all boxes go back to automatic placement. */
export function resetGroupPlaces(db: DB): number {
  return Number(db.prepare("UPDATE ref_group SET ax = NULL, ay = NULL WHERE ax IS NOT NULL OR ay IS NOT NULL").run().changes);
}

export async function addMember(
  cfg: Config,
  db: DB,
  ref: string | number,
  m: { path?: string; asset_id?: number; label?: string | null; order?: number },
): Promise<MemberRow[]> {
  const g = findGroup(db, ref);
  if (!g) throw new GroupError(`no bundle ${ref}`);
  const asset = await resolveAsset(cfg, db, m, MEMBER_ORIGIN[g.kind]);

  const order =
    m.order ??
    ((db.prepare("SELECT ord FROM ref_group_member WHERE group_id = ? AND asset_id = ?").get(g.id, asset.id) as { ord: number } | undefined)?.ord ??
      (db.prepare("SELECT COALESCE(MAX(ord), -1) + 1 AS n FROM ref_group_member WHERE group_id = ?").get(g.id) as { n: number }).n);
  db.prepare(
    `INSERT INTO ref_group_member (group_id, asset_id, ord, label) VALUES (?, ?, ?, ?)
     ON CONFLICT (group_id, asset_id) DO UPDATE SET ord = excluded.ord, label = COALESCE(excluded.label, label)`,
  ).run(g.id, asset.id, order, m.label ?? null);
  db.prepare("UPDATE ref_group SET updated_at = ? WHERE id = ?").run(now(), g.id);
  return groupMembers(db, g.id);
}

export async function removeMember(cfg: Config, db: DB, ref: string | number, m: { path?: string; asset_id?: number }): Promise<MemberRow[]> {
  const g = findGroup(db, ref);
  if (!g) throw new GroupError(`no bundle ${ref}`);
  let assetId = m.asset_id;
  if (assetId == null && m.path) {
    const abs = path.resolve(cfg.project, m.path);
    const sha = fs.existsSync(abs) ? await sha256File(abs) : null;
    const rel = path.relative(cfg.project, abs).split(path.sep).join("/");
    const a = (sha && (db.prepare("SELECT id FROM asset WHERE sha256 = ?").get(sha) as { id: number } | undefined)) ||
      (db.prepare("SELECT id FROM asset WHERE path = ?").get(rel) as { id: number } | undefined);
    assetId = a?.id;
  }
  if (assetId == null) throw new GroupError("member not found");
  const r = db.prepare("DELETE FROM ref_group_member WHERE group_id = ? AND asset_id = ?").run(g.id, assetId);
  if (r.changes === 0) throw new GroupError("member not found");
  db.prepare("UPDATE ref_group SET updated_at = ? WHERE id = ?").run(now(), g.id);
  return groupMembers(db, g.id);
}
