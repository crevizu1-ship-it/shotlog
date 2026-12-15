import { now, type DB } from "./db.js";
import { diffSettings, diffWords } from "./diff.js";
import { findGroup, groupMembers, groupUsage, listGroupRows, type GroupRow } from "./groups.js";
import { promptParts, type PromptParts } from "./prompt.js";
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
  /** Video length in seconds (null for images / unknown). */
  duration_sec: number | null;
  thumbUrl: string | null;
  fileUrl: string | null;
  /** Earliest run that produced this asset, if any. */
  producedBy: number | null;
  /** The take that file is (cut + take number), when it was generated here. */
  producedTake: { cut: string | null; take_no: number | null } | null;
}

type Produced = { run_id: number; cut: string | null; take_no: number | null };

export interface RunView extends Omit<RunRow, "settings"> {
  settings: Record<string, unknown> | null;
  /** Display split of the prompt; `prompt` itself stays exactly as received. */
  promptParts: PromptParts;
  /** Inputs as used; bundle members carry group_id (frozen at run time). */
  inputs: (AssetView & { role: string; order: number; mention: string | null; group_id: number | null })[];
  /** Reference bundles this run used (show as one node chip each). */
  groups: { id: number; name: string; kind: string; mention: string | null }[];
  outputs: (AssetView & { index: number; take_no: number | null })[];
  maxInputDepth: number;
  /** Stage ref_image fed with something that is itself generated (depth >= 1). */
  refeed: boolean;
}

function producedByMap(db: DB): Map<number, Produced> {
  const m = new Map<number, Produced>();
  const rows = db
    .prepare(
      `SELECT o.asset_id, o.run_id, o.take_no, r.cut FROM run_output o JOIN run r ON r.id = o.run_id
       WHERE o.run_id = (SELECT MIN(run_id) FROM run_output WHERE asset_id = o.asset_id)`,
    )
    .all() as { asset_id: number; run_id: number; take_no: number | null; cut: string | null }[];
  for (const r of rows) if (!m.has(r.asset_id)) m.set(r.asset_id, { run_id: r.run_id, cut: r.cut, take_no: r.take_no });
  return m;
}

function assetView(a: AssetRow, producedBy: Map<number, Produced>): AssetView {
  const p = producedBy.get(a.id);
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
    duration_sec: a.duration_sec ?? null,
    thumbUrl: a.thumb ? `/api/thumbs/${a.id}` : null,
    fileUrl: a.path ? `/api/files/${a.id}` : null,
    producedBy: p?.run_id ?? null,
    producedTake: p ? { cut: p.cut, take_no: p.take_no } : null,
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
  const producedBy = producedByMap(db);

  const ins = db
    .prepare(
      `SELECT ri.run_id, ri.role, ri.ord, ri.mention, ri.group_id, a.* FROM run_input ri JOIN asset a ON a.id = ri.asset_id
       WHERE ri.run_id IN (${ph}) ORDER BY ri.ord`,
    )
    .all(...ids) as unknown as (AssetRow & { run_id: number; role: string; ord: number; mention: string | null; group_id: number | null })[];
  const grps = db
    .prepare(
      `SELECT rg.run_id, rg.mention, g.id, g.name, g.kind FROM run_group rg JOIN ref_group g ON g.id = rg.group_id
       WHERE rg.run_id IN (${ph}) ORDER BY rg.ord`,
    )
    .all(...ids) as { run_id: number; mention: string | null; id: number; name: string; kind: string }[];
  const outs = db
    .prepare(
      `SELECT ro.run_id, ro.idx, ro.take_no, a.* FROM run_output ro JOIN asset a ON a.id = ro.asset_id
       WHERE ro.run_id IN (${ph}) ORDER BY ro.idx`,
    )
    .all(...ids) as unknown as (AssetRow & { run_id: number; idx: number; take_no: number | null })[];

  return runs.map((r) => {
    const inputs = ins
      .filter((i) => i.run_id === r.id)
      .map((i) => ({ ...assetView(i, producedBy), role: i.role, order: i.ord, mention: i.mention, group_id: i.group_id }));
    const groups = grps.filter((g) => g.run_id === r.id).map(({ id, name, kind, mention }) => ({ id, name, kind, mention }));
    const outputs = outs.filter((o) => o.run_id === r.id).map((o) => ({ ...assetView(o, producedBy), index: o.idx, take_no: o.take_no }));
    const maxInputDepth = inputs.reduce((m, a) => Math.max(m, a.depth), 0);
    return {
      ...r,
      settings: r.settings ? (JSON.parse(r.settings) as Record<string, unknown>) : null,
      promptParts: promptParts(r.prompt),
      inputs,
      groups,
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

// ---------------------------------------------------------------- takes & cuts

/** A take = one output of a run inside a cut. */
export interface TakeView {
  cut: string;
  take_no: number;
  run_id: number;
  index: number;
  stage: string | null;
  provider: string;
  model: string | null;
  seed: string | null;
  cost: number | null;
  cost_unit: string | null;
  prompt: string | null;
  negative: string | null;
  promptParts: PromptParts;
  settings: Record<string, unknown> | null;
  started_at: string | null;
  created_at: string;
  run_note: string | null;
  refeed: boolean;
  asset: AssetView;
  inputs: RunView["inputs"];
  groups: RunView["groups"];
  /** Stages for which this take is the current fixed (approved) one. */
  fixedFor: string[];
  annotations: AnnotationView[];
}

function naturalCompare(a: string, b: string) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

function takesFromRuns(db: DB, cut: string, runs: RunView[]): TakeView[] {
  const pins = listPins(db, { cut });
  const out: TakeView[] = [];
  for (const r of runs) {
    for (const o of r.outputs) {
      if (o.take_no == null) continue;
      const { index, take_no, ...asset } = o;
      out.push({
        cut,
        take_no,
        run_id: r.id,
        index,
        stage: r.stage,
        provider: r.provider,
        model: r.model,
        seed: r.seed,
        cost: r.cost,
        cost_unit: r.cost_unit,
        prompt: r.prompt,
        negative: r.negative,
        promptParts: r.promptParts,
        settings: r.settings,
        started_at: r.started_at,
        created_at: r.created_at,
        run_note: r.note,
        refeed: r.refeed,
        asset,
        inputs: r.inputs,
        groups: r.groups,
        fixedFor: pins.filter((p) => p.asset_id === asset.id).map((p) => p.stage),
        annotations: listAnnotations(db, asset.id),
      });
    }
  }
  return out.sort((a, b) => a.take_no - b.take_no);
}

/** All takes of a cut, take 1 first. */
export function listTakes(db: DB, cut: string): TakeView[] {
  return takesFromRuns(db, cut, listRuns(db, { cut }));
}

export function getTake(db: DB, cut: string, takeNo: number): TakeView | null {
  const row = db
    .prepare("SELECT ro.run_id FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = ? AND ro.take_no = ?")
    .get(cut, takeNo) as { run_id: number } | undefined;
  if (!row) return null;
  const run = getRun(db, row.run_id)!;
  return takesFromRuns(db, cut, [run]).find((t) => t.take_no === takeNo) ?? null;
}

export interface FixedTake {
  stage: string;
  take_no: number | null;
  asset_id: number;
  pinned_at: string;
  reason: string | null;
}

export interface CutView {
  id: string;
  title: string | null;
  created_at: string;
  /** Number of takes (outputs) in the cut. */
  takes: number;
  /** Number of generation attempts (runs) in the cut; a run with several outputs counts once. */
  attempts: number;
  /** Highest take number (the badge shown on the shot box, e.g. "T7"). */
  last_take: number | null;
  /** Current fixed take per stage. */
  fixed: Record<string, FixedTake>;
  /** Most recently fixed take of any stage, or null. */
  fixedTake: FixedTake | null;
  /**
   * Length for the proportional (Premiere-style) timeline: the fixed video
   * take's length, else the latest video take's, else the `duration` setting
   * of the latest video run. null = unknown (UI picks a placeholder width).
   */
  duration_sec: number | null;
  duration_source: "fixed_video" | "latest_video" | "setting" | null;
  /** Length of the previously fixed video take when it differs (the cut changed length). */
  prev_duration_sec: number | null;
  /** Sum of the known durations of the cuts before this one (unknown count as 0). */
  start_sec: number;
}

function takeNoOf(db: DB, cut: string, assetId: number): number | null {
  const r = db
    .prepare(
      "SELECT MIN(ro.take_no) AS n FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = ? AND ro.asset_id = ?",
    )
    .get(cut, assetId) as { n: number | null };
  return r.n;
}

/** Cuts in natural order (cut2 before cut10) with take counts and fixed takes. */
export function listCuts(db: DB): CutView[] {
  const cuts = db
    .prepare(
      `SELECT c.id, c.title, c.created_at,
              (SELECT COUNT(*) FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = c.id) AS takes,
              (SELECT COUNT(*) FROM run r WHERE r.cut = c.id) AS attempts,
              (SELECT MAX(ro.take_no) FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = c.id) AS last_take
       FROM cut c`,
    )
    .all() as { id: string; title: string | null; created_at: string; takes: number; attempts: number; last_take: number | null }[];
  const pins = listPins(db);
  return cuts
    .sort((a, b) => naturalCompare(a.id, b.id))
    .map((c) => {
      const fixed: Record<string, FixedTake> = {};
      let latest: FixedTake | null = null;
      for (const p of pins.filter((p) => p.cut === c.id)) {
        const f = { stage: p.stage, take_no: takeNoOf(db, c.id, p.asset_id), asset_id: p.asset_id, pinned_at: p.pinned_at, reason: p.reason };
        fixed[p.stage] = f;
        if (!latest || f.pinned_at > latest.pinned_at) latest = f;
      }
      return { ...c, fixed, fixedTake: latest, ...cutDuration(db, c.id, fixed.video?.asset_id ?? null) };
    })
    .map((c, i, all) => {
      const start_sec = all.slice(0, i).reduce((s, x) => s + (x.duration_sec ?? 0), 0);
      return { ...c, start_sec: Math.round(start_sec * 1000) / 1000 };
    });
}

function cutDuration(
  db: DB,
  cut: string,
  fixedVideoAsset: number | null,
): Pick<CutView, "duration_sec" | "duration_source" | "prev_duration_sec"> {
  if (fixedVideoAsset != null) {
    const a = getAsset(db, fixedVideoAsset);
    if (a?.duration_sec) {
      // Previous video pin of this cut with a different length, if any.
      const prev = (
        db
          .prepare(
            `SELECT a.duration_sec FROM pin p JOIN asset a ON a.id = p.asset_id
             WHERE p.cut = ? AND p.stage = 'video' AND p.asset_id != ? AND a.duration_sec IS NOT NULL
             ORDER BY p.pinned_at DESC, p.id DESC LIMIT 1`,
          )
          .get(cut, fixedVideoAsset) as { duration_sec: number } | undefined
      )?.duration_sec;
      return {
        duration_sec: a.duration_sec,
        duration_source: "fixed_video",
        prev_duration_sec: prev != null && Math.abs(prev - a.duration_sec) > 0.01 ? prev : null,
      };
    }
  }
  const latest = db
    .prepare(
      `SELECT a.duration_sec, r.settings FROM run_output ro JOIN run r ON r.id = ro.run_id JOIN asset a ON a.id = ro.asset_id
       WHERE r.cut = ? AND a.kind = 'video' ORDER BY ro.take_no DESC LIMIT 1`,
    )
    .get(cut) as { duration_sec: number | null; settings: string | null } | undefined;
  if (latest?.duration_sec) return { duration_sec: latest.duration_sec, duration_source: "latest_video", prev_duration_sec: null };
  const setting = latest?.settings ? Number((JSON.parse(latest.settings) as { duration?: unknown }).duration) : NaN;
  if (Number.isFinite(setting) && setting > 0) return { duration_sec: setting, duration_source: "setting", prev_duration_sec: null };
  return { duration_sec: null, duration_source: null, prev_duration_sec: null };
}

/** Fix (approve) a take for its cut. Stage defaults to the take's run stage. */
export function setFixed(db: DB, cut: string, takeNo: number, opts: { stage?: string; reason?: string | null } = {}) {
  const t = getTake(db, cut, takeNo);
  if (!t) throw new Error(`no take ${takeNo} in cut ${cut}`);
  const stage = opts.stage ?? t.stage;
  if (!stage) throw new Error("this take has no stage; pass stage explicitly");
  return addPin(db, { cut, stage, asset_id: t.asset.id, reason: opts.reason });
}

// ---------------------------------------------------------------- annotations

export interface Stroke {
  points: [number, number][];
  color?: string;
  width?: number;
}

export interface AnnotationView {
  id: number;
  asset_id: number;
  kind: "note" | "markup";
  text: string | null;
  strokes: Stroke[] | null;
  time_sec: number | null;
  author: "user" | "claude";
  created_at: string;
}

interface AnnotationRow extends Omit<AnnotationView, "strokes"> {
  strokes: string | null;
}

function annotationView(r: AnnotationRow): AnnotationView {
  return { ...r, strokes: r.strokes ? (JSON.parse(r.strokes) as Stroke[]) : null };
}

export function listAnnotations(db: DB, assetId: number): AnnotationView[] {
  return (
    db.prepare("SELECT * FROM annotation WHERE asset_id = ? ORDER BY created_at, id").all(assetId) as unknown as AnnotationRow[]
  ).map(annotationView);
}

export class ValidationError extends Error {}

function validateStrokes(v: unknown): Stroke[] {
  if (!Array.isArray(v)) throw new ValidationError("strokes must be an array");
  return v.map((s, i) => {
    const st = s as Stroke;
    if (!st || !Array.isArray(st.points) || st.points.length === 0) throw new ValidationError(`strokes[${i}].points must be a non-empty array`);
    for (const pt of st.points) {
      if (!Array.isArray(pt) || pt.length !== 2 || pt.some((n) => typeof n !== "number" || n < 0 || n > 1))
        throw new ValidationError(`strokes[${i}].points must be [x, y] pairs normalized to 0..1`);
    }
    const out: Stroke = { points: st.points.map(([x, y]) => [x, y]) };
    if (st.color != null) out.color = String(st.color);
    if (st.width != null) {
      if (typeof st.width !== "number" || st.width <= 0) throw new ValidationError(`strokes[${i}].width must be a positive number`);
      out.width = st.width;
    }
    return out;
  });
}

export function addAnnotation(
  db: DB,
  a: { asset_id: number; kind?: string; text?: string | null; strokes?: unknown; time_sec?: number | null; author?: string },
): AnnotationView {
  if (!getAsset(db, a.asset_id)) throw new ValidationError(`unknown asset ${a.asset_id}`);
  const kind = a.kind ?? (a.strokes ? "markup" : "note");
  if (kind !== "note" && kind !== "markup") throw new ValidationError("kind must be note or markup");
  const author = a.author ?? "user";
  if (author !== "user" && author !== "claude") throw new ValidationError("author must be user or claude");
  const text = a.text == null || a.text === "" ? null : String(a.text);
  const strokes = a.strokes == null ? null : validateStrokes(a.strokes);
  if (kind === "note" && !text) throw new ValidationError("a note needs text");
  if (kind === "markup" && !strokes) throw new ValidationError("markup needs strokes");
  if (a.time_sec != null && (typeof a.time_sec !== "number" || a.time_sec < 0)) throw new ValidationError("time_sec must be >= 0");
  const r = db
    .prepare("INSERT INTO annotation (asset_id, kind, text, strokes, time_sec, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(a.asset_id, kind, text, strokes ? JSON.stringify(strokes) : null, a.time_sec ?? null, author, now());
  return annotationView(db.prepare("SELECT * FROM annotation WHERE id = ?").get(Number(r.lastInsertRowid)) as unknown as AnnotationRow);
}

export function deleteAnnotation(db: DB, id: number): boolean {
  return db.prepare("DELETE FROM annotation WHERE id = ?").run(id).changes > 0;
}

// ---------------------------------------------------------------- reference bundles

export interface GroupView extends GroupRow {
  members: (AssetView & { order: number; label: string | null })[];
  /** Number of runs that used this bundle. */
  runs: number;
}

export function groupView(db: DB, g: GroupRow, usage = groupUsage(db), producedBy = producedByMap(db)): GroupView {
  return {
    ...g,
    members: groupMembers(db, g.id).map((m) => ({ ...assetView(m, producedBy), order: m.ord, label: m.label })),
    runs: usage.get(g.id) ?? 0,
  };
}

export function listGroups(db: DB): GroupView[] {
  const usage = groupUsage(db);
  const producedBy = producedByMap(db);
  return listGroupRows(db).map((g) => groupView(db, g, usage, producedBy));
}

export function getGroupView(db: DB, ref: string | number): GroupView | null {
  const g = findGroup(db, ref);
  return g ? groupView(db, g) : null;
}
