import { now, type DB } from "./db.js";
import { diffSettings, diffWords } from "./diff.js";
import type { AssetRow, RunRow } from "./types.js";

export interface AssetView {
  id: number;
  sha256: string | null;
  media_id: string | null;
  path: string | null;
  kind: string;
  origin: string;
  depth: number;
  parent_id: number | null;
  width: number | null;
  height: number | null;
  thumbUrl: string | null;
  fileUrl: string | null;
  /** Earliest run that produced this asset, if any. */
  producedBy: number | null;
}

export interface RunView extends Omit<RunRow, "settings"> {
  settings: Record<string, unknown> | null;
  inputs: (AssetView & { role: string; order: number; mention: string | null })[];
  outputs: (AssetView & { index: number })[];
  maxInputDepth: number;
  /** Stage ref_image fed with something that is itself generated (depth >= 1). */
  refeed: boolean;
}

function assetView(a: AssetRow, producedBy: Map<number, number>): AssetView {
  return {
    id: a.id,
    sha256: a.sha256,
    media_id: a.media_id,
    path: a.path,
    kind: a.kind,
    origin: a.origin,
    depth: a.depth,
    parent_id: a.parent_id,
    width: a.width,
    height: a.height,
    thumbUrl: a.thumb ? `/api/thumbs/${a.id}` : null,
    fileUrl: a.path ? `/api/files/${a.id}` : null,
    producedBy: producedBy.get(a.id) ?? null,
  };
}

export interface RunFilter {
  cut?: string;
  model?: string;
  provider?: string;
  stage?: string;
  limit?: number;
}

/** Runs newest first, with inputs/outputs/depth/thumb URLs. */
export function listRuns(db: DB, f: RunFilter = {}): RunView[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  for (const k of ["cut", "model", "provider", "stage"] as const) {
    if (f[k]) {
      where.push(`${k} = ?`);
      args.push(f[k]!);
    }
  }
  let sql = `SELECT * FROM run ${where.length ? "WHERE " + where.join(" AND ") : ""}
             ORDER BY COALESCE(started_at, created_at) DESC, id DESC`;
  if (f.limit) {
    sql += " LIMIT ?";
    args.push(f.limit);
  }
  const runs = db.prepare(sql).all(...args) as unknown as RunRow[];
  return attach(db, runs);
}

export function getRun(db: DB, id: number): RunView | null {
  const r = db.prepare("SELECT * FROM run WHERE id = ?").get(id) as RunRow | undefined;
  return r ? attach(db, [r])[0] : null;
}

function attach(db: DB, runs: RunRow[]): RunView[] {
  if (!runs.length) return [];
  const ids = runs.map((r) => r.id);
  const ph = ids.map(() => "?").join(",");
  const producedBy = new Map<number, number>();
  for (const row of db.prepare("SELECT asset_id, MIN(run_id) AS run_id FROM run_output GROUP BY asset_id").all() as {
    asset_id: number;
    run_id: number;
  }[])
    producedBy.set(row.asset_id, row.run_id);

  const ins = db
    .prepare(
      `SELECT ri.run_id, ri.role, ri.ord, ri.mention, a.* FROM run_input ri JOIN asset a ON a.id = ri.asset_id
       WHERE ri.run_id IN (${ph}) ORDER BY ri.ord`,
    )
    .all(...ids) as unknown as (AssetRow & { run_id: number; role: string; ord: number; mention: string | null })[];
  const outs = db
    .prepare(
      `SELECT ro.run_id, ro.idx, a.* FROM run_output ro JOIN asset a ON a.id = ro.asset_id
       WHERE ro.run_id IN (${ph}) ORDER BY ro.idx`,
    )
    .all(...ids) as unknown as (AssetRow & { run_id: number; idx: number })[];

  return runs.map((r) => {
    const inputs = ins
      .filter((i) => i.run_id === r.id)
      .map((i) => ({ ...assetView(i, producedBy), role: i.role, order: i.ord, mention: i.mention }));
    const outputs = outs.filter((o) => o.run_id === r.id).map((o) => ({ ...assetView(o, producedBy), index: o.idx }));
    const maxInputDepth = inputs.reduce((m, a) => Math.max(m, a.depth), 0);
    return {
      ...r,
      settings: r.settings ? (JSON.parse(r.settings) as Record<string, unknown>) : null,
      inputs,
      outputs,
      maxInputDepth,
      refeed: r.stage === "ref_image" && maxInputDepth >= 1,
    };
  });
}

export function getAsset(db: DB, id: number): AssetRow | null {
  return (db.prepare("SELECT * FROM asset WHERE id = ?").get(id) as AssetRow | undefined) ?? null;
}

export function setNote(db: DB, runId: number, note: string | null): boolean {
  return db.prepare("UPDATE run SET note = ? WHERE id = ?").run(note, runId).changes > 0;
}

export interface PinRow {
  id: number;
  cut: string;
  stage: string;
  asset_id: number;
  pinned_at: string;
  reason: string | null;
}

export function addPin(db: DB, p: { cut: string; stage: string; asset_id: number; reason?: string | null }): PinRow {
  if (!getAsset(db, p.asset_id)) throw new Error(`unknown asset ${p.asset_id}`);
  db.prepare("INSERT OR IGNORE INTO cut (id, created_at) VALUES (?, ?)").run(p.cut, now());
  const r = db
    .prepare("INSERT INTO pin (cut, stage, asset_id, pinned_at, reason) VALUES (?, ?, ?, ?, ?)")
    .run(p.cut, p.stage, p.asset_id, now(), p.reason ?? null);
  return db.prepare("SELECT * FROM pin WHERE id = ?").get(Number(r.lastInsertRowid)) as unknown as PinRow;
}

/** Current pin per (cut, stage) = latest row; with history=true every row, newest first. */
export function listPins(db: DB, opts: { cut?: string; history?: boolean } = {}): PinRow[] {
  const args: string[] = [];
  const cutWhere = opts.cut ? "WHERE cut = ?" : "";
  if (opts.cut) args.push(opts.cut);
  if (opts.history) return db.prepare(`SELECT * FROM pin ${cutWhere} ORDER BY pinned_at DESC, id DESC`).all(...args) as unknown as PinRow[];
  return db
    .prepare(
      `SELECT p.* FROM pin p
       WHERE p.id = (SELECT p2.id FROM pin p2 WHERE p2.cut = p.cut AND p2.stage = p.stage ORDER BY p2.pinned_at DESC, p2.id DESC LIMIT 1)
       ${opts.cut ? "AND p.cut = ?" : ""}
       ORDER BY p.cut, p.stage`,
    )
    .all(...args) as unknown as PinRow[];
}

export function listCuts(db: DB) {
  return db
    .prepare(
      `SELECT c.id, c.title, c.created_at, COUNT(r.id) AS runs
       FROM cut c LEFT JOIN run r ON r.cut = c.id GROUP BY c.id ORDER BY c.id`,
    )
    .all();
}

/** Prompt word diff + changed settings between two runs (a = base). */
export function compareRuns(db: DB, a: number, b: number) {
  const ra = getRun(db, a);
  const rb = getRun(db, b);
  if (!ra || !rb) return null;
  const pick = (r: RunView) => ({ provider: r.provider, model: r.model, seed: r.seed, stage: r.stage, cost: r.cost });

  return {
    a,
    b,
    prompt: diffWords(ra.prompt ?? "", rb.prompt ?? ""),
    negative: diffWords(ra.negative ?? "", rb.negative ?? ""),
    fields: diffSettings(pick(ra), pick(rb)),
    settings: diffSettings(ra.settings ?? {}, rb.settings ?? {}),
  };
}
