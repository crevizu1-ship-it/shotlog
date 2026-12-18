import { now, type DB } from "./db.js";
import { cutMap, cutNameLabel, refreshHomes, resolveCut, sceneNo, type CutMap } from "./cuts.js";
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
  producedTake: { cut: string | null; take_no: number | null; shown_in: string | null } | null;
}

type Produced = { run_id: number; cut: string | null; take_no: number | null; shown_in: string | null };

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
      `SELECT o.asset_id, o.run_id, o.take_no, r.cut,
              COALESCE((SELECT ra.cut FROM run_assign ra WHERE ra.run_id = r.id), r.cut) AS shown_in
       FROM run_output o JOIN run r ON r.id = o.run_id
       WHERE o.run_id = (SELECT MIN(run_id) FROM run_output WHERE asset_id = o.asset_id)`,
    )
    .all() as { asset_id: number; run_id: number; take_no: number | null; cut: string | null; shown_in: string | null }[];
  for (const r of rows) if (!m.has(r.asset_id)) m.set(r.asset_id, { run_id: r.run_id, cut: r.cut, take_no: r.take_no, shown_in: r.shown_in });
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
    producedTake: p ? { cut: p.cut, take_no: p.take_no, shown_in: p.shown_in } : null,
  };
}

/** Where a run was put: its assignment if any, else the name it was recorded under. */
const PUT = "COALESCE((SELECT ra.cut FROM run_assign ra WHERE ra.run_id = r.id), r.cut)";
/** Effective cut of a run: PUT, or the cut that record belongs to (call refreshHomes first). */
const EFF = `COALESCE((SELECT h.cut FROM temp.cut_home h WHERE h.id = ${PUT}), ${PUT})`;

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
  if (f.cut) {
    refreshHomes(db);
    where.push(`${EFF} = ?`);
    args.push(f.cut);
  }
  for (const k of ["model", "provider", "stage"] as const) {
    if (f[k]) {
      where.push(`${k} = ?`);
      args.push(f[k]!);
    }
  }
  let sql = `SELECT * FROM run r ${where.length ? "WHERE " + where.join(" AND ") : ""}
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
  /** Set when the take was recorded under another name and is shown in this cut (run.cut stays as recorded). */
  origin: { cut: string; reason: string | null; confidence: string | null } | null;
  /** The take box it sits in, if any. */
  group: { id: number; label: string; color: string | null; collapsed: boolean; record?: string } | null;
  annotations: AnnotationView[];
}

function naturalCompare(a: string, b: string) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/** The video's cuts in order, giving every one a place so the order can be edited. */
function videoOrder(db: DB): string[] {
  const out = new Set((db.prepare("SELECT id FROM cut WHERE removed_at IS NOT NULL").all() as { id: string }[]).map((c) => c.id));
  const ids = cutMap(db).main.filter((id) => !out.has(id));
  const set = db.prepare("UPDATE cut SET pos = ? WHERE id = ?");
  ids.forEach((id, i) => set.run((i + 1) * 10, id));
  return ids;
}

/**
 * Put cuts in a scene by hand ("" = no scene, null = back to what their names or notes say). `name` renames
 * that scene. Cut names do not change.
 */
export function setScene(db: DB, cuts: string[], scene: string | null, name?: string | null) {
  const map = cutMap(db);
  const ids = cuts.map((c) => resolveCut(db, c, map));
  for (const [i, id] of ids.entries()) if (!map.main.includes(id)) throw new ValidationError(`no cut ${cuts[i]} in the video`);
  const no = scene == null ? null : sceneNo(scene);
  if (no && no.length > 12) throw new ValidationError("scene number is too long");
  db.exec("BEGIN");
  try {
    const set = db.prepare("UPDATE cut SET scene = ? WHERE id = ?");
    for (const id of ids) set.run(no, id);
    if (name !== undefined && no) db.prepare("INSERT INTO scene (no, name) VALUES (?, ?) ON CONFLICT (no) DO UPDATE SET name = excluded.name").run(no, name?.trim() ?? "");
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { cuts: ids, scene: no };
}

/** Show a record inside a cut, keep it out of the video (cut null), or go back to the name rule. */
export function linkRecord(db: DB, record: string, to: { cut: string | null } | "auto") {
  if (!db.prepare("SELECT 1 FROM cut WHERE id = ?").get(record)) throw new ValidationError(`no record ${record}`);
  if (to === "auto") return void db.prepare("DELETE FROM cut_link WHERE id = ?").run(record);
  let home: string | null = null;
  if (to.cut != null) {
    const map = cutMap(db);
    home = resolveCut(db, to.cut, map);
    home = map.home.get(home)?.cut ?? home;
    if (!map.main.includes(home)) throw new ValidationError(`no cut ${to.cut} in the video`);
    if (home === record) throw new ValidationError("a cut cannot be attached to itself");
  }
  db.prepare("INSERT INTO cut_link (id, home, created_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET home = excluded.home").run(record, home, now());
}

/**
 * Put a new empty cut into the video, after `after` (or before the first cut when null). Cut names never
 * change, so records keep pointing at the right cut: the new one is named after the cut before it with a
 * letter (cut_003 → cut_003a, then cut_003b; before the first cut: cut_000a).
 */
export function insertCut(db: DB, after: string | null, title?: string | null): string {
  db.exec("BEGIN");
  try {
    const order = videoOrder(db);
    const i = after == null ? -1 : order.indexOf(after);
    if (after != null && i < 0) throw new ValidationError(`no cut ${after} in the video`);
    const base = (after ?? order[0]?.replace(/\d+[\s_.-]?[a-z]*$/i, (d) => "0".repeat(/^\d+/.exec(d)![0].length)) ?? "cut_000").replace(/[\s_.-]?[a-z]+$/i, "");
    const taken = new Set((db.prepare("SELECT id FROM cut").all() as { id: string }[]).map((c) => c.id.toLowerCase()));
    let id = "";
    for (let n = 0; !id || /\dv$/.test(id) || taken.has(id.toLowerCase()); n++) id = base + letters(n); // "v" means a version
    const prev = i < 0 ? 0 : (i + 1) * 10;
    const next = i + 1 < order.length ? (i + 2) * 10 : prev + 20;
    // It joins the scene of the cut before it (the first cut's when it goes to the front).
    const scene = cutMap(db).scenes.get(after ?? order[0] ?? "")?.no || null;
    db.prepare("INSERT INTO cut (id, title, created_at, pos, scene) VALUES (?, ?, ?, ?, ?)").run(id, title ?? null, new Date().toISOString(), (prev + next) / 2, scene);
    db.exec("COMMIT");
    return id;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** a, b, … z, aa, ab … */
function letters(n: number): string {
  let s = "";
  n += 1;
  while (n > 0) {
    n -= 1;
    s = String.fromCharCode(97 + (n % 26)) + s;
    n = Math.floor(n / 26);
  }
  return s;
}

/** Move a cut so it comes right after `after` (null = first). */
export function moveCut(db: DB, cut: string, after: string | null) {
  if (cut === after) throw new ValidationError("a cut cannot go after itself");
  db.exec("BEGIN");
  try {
    const order = videoOrder(db).filter((c) => c !== cut);
    if (!db.prepare("SELECT 1 FROM cut WHERE id = ? AND removed_at IS NULL").get(cut)) throw new ValidationError(`no cut ${cut} in the video`);
    const i = after == null ? -1 : order.indexOf(after);
    if (after != null && i < 0) throw new ValidationError(`no cut ${after} in the video`);
    order.splice(i + 1, 0, cut);
    const set = db.prepare("UPDATE cut SET pos = ? WHERE id = ?");
    order.forEach((c, j) => set.run((j + 1) * 10, c));
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** Mark a cut "not used for now" (or use it again). It keeps its place and everything in it. */
export function blockCut(db: DB, cut: string, blocked = true) {
  const r = db.prepare("UPDATE cut SET blocked_at = ? WHERE id = ?").run(blocked ? new Date().toISOString() : null, cut);
  if (!Number(r.changes)) throw new ValidationError(`no cut ${cut}`);
}

/** Take a cut out of the video (or put it back). Nothing is deleted: its takes and files stay. */
export function removeCut(db: DB, cut: string, removed = true) {
  if (removed) {
    // An empty cut someone just inserted has nothing to keep: drop it outright.
    const used = db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM run r WHERE r.cut = :c OR EXISTS (SELECT 1 FROM run_assign ra WHERE ra.run_id = r.id AND ra.cut = :c))
              + (SELECT COUNT(*) FROM pin WHERE cut = :c) + (SELECT COUNT(*) FROM conti WHERE cut = :c) AS n`,
      )
      .get({ c: cut }) as { n: number };
    if (!used.n && db.prepare("DELETE FROM cut WHERE id = ?").run(cut).changes) return;
  }
  const r = db.prepare("UPDATE cut SET removed_at = ? WHERE id = ?").run(removed ? new Date().toISOString() : null, cut);
  if (!Number(r.changes)) throw new ValidationError(`no cut ${cut}`);
  if (!removed) videoOrder(db); // back in at its old place
}

/** Current fixed take per cut and stage, counting the records shown inside the cut. */
function currentPins(db: DB, map: CutMap): (PinRow & { home: string })[] {
  const best = new Map<string, PinRow & { home: string }>();
  for (const p of listPins(db)) {
    const home = map.home.get(p.cut)?.cut ?? p.cut;
    const k = `${home}|${p.stage}`;
    const b = best.get(k);
    if (!b || p.pinned_at > b.pinned_at) best.set(k, { ...p, home });
  }
  return [...best.values()];
}

/**
 * The take someone means by "cut 3 take 2": recorded under that very name, else the one numbered so in that
 * cut's list (takes recorded under another name keep their own numbers).
 */
export function findTake(db: DB, cut: string, takeNo: number): TakeView {
  const exact = getTake(db, cut.trim(), takeNo);
  if (exact) return exact;
  const id = resolveCut(db, cut);
  const hits = listTakes(db, id).filter((t) => t.take_no === takeNo);
  const own = hits.filter((t) => t.group?.record == null);
  const pick = own.length === 1 ? own : hits;
  if (!pick.length) throw new Error(`no take ${takeNo} in cut ${cut}`);
  if (pick.length > 1) throw new Error(`several takes ${takeNo} in ${cut}; say which: ${pick.map((t) => `${t.cut} take ${t.take_no}`).join(", ")}`);
  return pick[0];
}

function takesFromRuns(db: DB, cut: string, runs: RunView[]): TakeView[] {
  const map = cutMap(db);
  const pins = currentPins(db, map);
  const rowid = db.prepare("SELECT rowid AS n FROM cut WHERE id = ?");
  // A record that belongs to a cut by name shows there as a labeled box.
  const recordBox = (name: string): TakeView["group"] => {
    const h = map.home.get(name);
    if (!h?.label) return null;
    return { id: -(rowid.get(name) as { n: number }).n, label: h.label, color: null, collapsed: false, record: name };
  };
  const assign = db.prepare("SELECT cut, reason, confidence FROM run_assign WHERE run_id = ?");
  const grp = db.prepare(
    "SELECT g.id, g.label, g.color, g.collapsed FROM take_group_member m JOIN take_group g ON g.id = m.group_id WHERE m.run_id = ? AND m.idx = ?",
  );
  const out: TakeView[] = [];
  for (const r of runs) {
    const own = r.cut ?? cut;
    const a = assign.get(r.id) as { cut: string; reason: string | null; confidence: string | null } | undefined;
    const put = a?.cut ?? own;
    const shown = map.home.get(put)?.cut ?? put;
    for (const o of r.outputs) {
      if (o.take_no == null) continue;
      const { index, take_no, ...asset } = o;
      const g = grp.get(r.id, index) as { id: number; label: string; color: string | null; collapsed: number } | undefined;
      out.push({
        cut: own,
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
        fixedFor: pins.filter((p) => p.home === shown && p.asset_id === asset.id).map((p) => p.stage),
        annotations: listAnnotations(db, asset.id),
        origin: own !== cut ? { cut: own, reason: a?.reason ?? null, confidence: a?.confidence ?? null } : null,
        group: g ? { id: g.id, label: g.label, color: g.color, collapsed: !!g.collapsed } : recordBox(put),
      });
    }
  }
  const t = (x: TakeView) => x.started_at ?? x.created_at;
  return out.sort((a, b) => (a.cut === b.cut ? a.take_no - b.take_no : t(a) < t(b) ? -1 : t(a) > t(b) ? 1 : a.run_id - b.run_id));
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
  /** Name it was recorded under (a record inside the cut keeps its own name and numbers). */
  cut: string;
  stage: string;
  take_no: number | null;
  asset_id: number;
  pinned_at: string;
  reason: string | null;
  /** The fixed file itself, for the storyboard picture. */
  kind: string | null;
  width: number | null;
  height: number | null;
  /** Prompt and note of the run that made the fixed file (null if not made by a recorded run). */
  prompt: string | null;
  run_note: string | null;
}

/** Storyboard (콘티) text of a cut. */
export interface Conti {
  /** 대사 혹은 설명 */
  dialogue: string | null;
  /** 비고 */
  note: string | null;
  updated_at: string;
}

function fixedRun(db: DB, assetId: number): { prompt: string | null; run_note: string | null } {
  const r = db
    .prepare(`SELECT r.prompt, r.note FROM run_output o JOIN run r ON r.id = o.run_id WHERE o.asset_id = ? ORDER BY (r.prompt IS NULL OR r.prompt = ''), o.run_id LIMIT 1`)
    .get(assetId) as { prompt: string | null; note: string | null } | undefined;
  return { prompt: r?.prompt ?? null, run_note: r?.note ?? null };
}

export function getConti(db: DB, cut: string): Conti | null {
  return (db.prepare("SELECT dialogue, note, updated_at FROM conti WHERE cut = ?").get(cut) as Conti | undefined) ?? null;
}

/** Set a cut's storyboard text. A field left undefined keeps its value; null or "" clears it. */
export function setConti(db: DB, cut: string, patch: { dialogue?: string | null; note?: string | null }): Conti | null {
  const id = String(cut ?? "").trim();
  if (!id) throw new ValidationError("cut is required");
  const cur = getConti(db, id);
  const pick = (v: string | null | undefined, old: string | null | undefined) => (v === undefined ? (old ?? null) : v?.trim() ? v : null);
  const dialogue = pick(patch.dialogue, cur?.dialogue);
  const note = pick(patch.note, cur?.note);
  if (dialogue == null && note == null) db.prepare("DELETE FROM conti WHERE cut = ?").run(id);
  else
    db.prepare(
      "INSERT INTO conti (cut, dialogue, note, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (cut) DO UPDATE SET dialogue = excluded.dialogue, note = excluded.note, updated_at = excluded.updated_at",
    ).run(id, dialogue, note, new Date().toISOString());
  return getConti(db, id);
}

/** The picture that stands for a take history: the decided take, else the newest. */
export interface Cover {
  cut: string;
  take_no: number | null;
  asset_id: number;
  kind: string;
  width: number | null;
  height: number | null;
  fixed: boolean;
}

export interface CutView {
  id: string;
  /** Name to show: cut_001, cut_002a … for the video's cuts whatever they were recorded as. */
  label: string;
  /** A cut of the video (not a join, test or other record). */
  main: boolean;
  /** Scene (씬) the cut is in, or null. */
  scene: { no: string; name: string | null } | null;
  /** Records shown inside this cut because of their name or by hand. */
  records: string[];
  cover: Cover | null;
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
  /** Storyboard text (콘티북), if any. */
  conti: Conti | null;
  /** Place in the video once cuts were inserted or moved (null = ordered by name). */
  pos: number | null;
  /** Taken out of the video; its takes stay and it can be put back. */
  removed: boolean;
  /** Kept in place but not used for now (일단 안 씀). */
  blocked: boolean;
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

function coverOf(db: DB, cut: string, fixed: Record<string, FixedTake>): Cover | null {
  const f = fixed.final ?? fixed.video ?? Object.values(fixed).sort((a, b) => (a.pinned_at < b.pinned_at ? 1 : -1))[0];
  if (f) return { cut: f.cut, take_no: f.take_no, asset_id: f.asset_id, kind: f.kind ?? "image", width: f.width, height: f.height, fixed: true };
  const r = db
    .prepare(
      `SELECT r.cut, ro.take_no, a.id, a.kind, a.width, a.height FROM run_output ro JOIN run r ON r.id = ro.run_id JOIN asset a ON a.id = ro.asset_id
       WHERE ${EFF} = ? ORDER BY COALESCE(r.started_at, r.created_at) DESC, r.id DESC, ro.idx DESC LIMIT 1`,
    )
    .get(cut) as { cut: string; take_no: number | null; id: number; kind: string; width: number | null; height: number | null } | undefined;
  return r ? { cut: r.cut, take_no: r.take_no, asset_id: r.id, kind: r.kind, width: r.width, height: r.height, fixed: false } : null;
}

/** The video's cuts in order, then the other records, with take counts and fixed takes. */
export function listCuts(db: DB): CutView[] {
  const map = refreshHomes(db);
  const at = new Map(map.main.map((id, i) => [id, i]));
  const cuts = db
    .prepare(
      `SELECT c.id, c.title, c.created_at, c.pos, c.removed_at, c.blocked_at,
              (SELECT COUNT(*) FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE ${EFF} = c.id) AS takes,
              (SELECT COUNT(*) FROM run r WHERE ${EFF} = c.id) AS attempts,
              (SELECT MAX(ro.take_no) FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = c.id) AS last_take,
              (SELECT COUNT(*) FROM run r WHERE r.cut = c.id) AS recorded,
              (SELECT COUNT(*) FROM pin p WHERE p.cut = c.id) AS pinned
       FROM cut c`,
    )
    .all() as {
    id: string;
    title: string | null;
    created_at: string;
    takes: number;
    attempts: number;
    last_take: number | null;
    recorded: number;
    pinned: number;
    pos: number | null;
    removed_at: string | null;
    blocked_at: string | null;
  }[];
  const pins = currentPins(db, map);
  const sceneNames = new Map<string, string>();
  for (const s of map.scenes.values()) if (s.name && !sceneNames.has(s.no)) sceneNames.set(s.no, s.name);
  for (const s of db.prepare("SELECT no, name FROM scene").all() as { no: string; name: string | null }[]) sceneNames.set(s.no, s.name ?? "");
  const sceneOf = (cut: string) => {
    const no = map.scenes.get(cut)?.no;
    return no ? { no, name: sceneNames.get(no) || null } : null;
  };
  const aliases = (cut: string) => [...map.home].filter(([, h]) => h.cut === cut && h.label === "").map(([id]) => id);
  return cuts
    // Shown inside another cut.
    .filter((c) => !map.home.has(c.id))
    // A name whose records were all shown elsewhere has nothing left to show.
    .filter((c) => !(c.recorded > 0 && c.attempts === 0 && c.pinned === 0))
    .map(({ recorded: _r, pinned: _p, removed_at, blocked_at, ...c }) => ({ ...c, removed: removed_at != null, blocked: blocked_at != null }))
    .sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity) || naturalCompare(a.id, b.id))
    .map((c) => {
      const fixed: Record<string, FixedTake> = {};
      let latest: FixedTake | null = null;
      for (const p of pins.filter((p) => p.home === c.id)) {
        const a = getAsset(db, p.asset_id);
        const f = {
          cut: p.cut,
          stage: p.stage,
          take_no: takeNoOf(db, p.cut, p.asset_id),
          asset_id: p.asset_id,
          pinned_at: p.pinned_at,
          reason: p.reason,
          kind: a?.kind ?? null,
          width: a?.width ?? null,
          height: a?.height ?? null,
          ...fixedRun(db, p.asset_id),
        };
        fixed[p.stage] = f;
        if (!latest || f.pinned_at > latest.pinned_at) latest = f;
      }
      const main = at.has(c.id);
      return {
        ...c,
        label: main ? cutNameLabel(map.names.get(c.id)!) : c.id,
        main,
        scene: main ? sceneOf(c.id) : null,
        records: [...map.home].filter(([, h]) => h.cut === c.id).map(([id]) => id),
        cover: coverOf(db, c.id, fixed),
        fixed,
        fixedTake: latest, conti: getConti(db, c.id) ?? aliases(c.id).map((id) => getConti(db, id)).find(Boolean) ?? null, ...cutDuration(db, c.id, fixed.video?.asset_id ?? null),
      };
    })
    .map((c, i, all) => {
      const start_sec = all.slice(0, i).reduce((s, x) => s + (x.duration_sec ?? 0), 0);
      return { ...c, start_sec: Math.round(start_sec * 1000) / 1000 };
    });
}

/** Records outside the video, as the viewer's nodes: versions of one thing (…_v1, …_v2) and the cuts of another video share a node. */
export interface RecordNode {
  key: string;
  label: string;
  cuts: string[];
  takes: number;
  cover: Cover | null;
  removed: boolean;
  ax: number | null;
  ay: number | null;
}

export function listRecords(db: DB, cuts = listCuts(db)): RecordNode[] {
  const map = cutMap(db);
  const places = new Map((db.prepare("SELECT key, ax, ay FROM node_place").all() as { key: string; ax: number; ay: number }[]).map((p) => [p.key, p]));
  const nodes = new Map<string, CutView[]>();
  for (const c of cuts) {
    if ((c.main && !c.removed) || !c.cover) continue;
    const n = map.names.get(c.id);
    const version = /^(.+?)[\s_.-]*v\d+$/i.exec(c.id)?.[1];
    const family = c.removed || map.detached.has(c.id) ? c.id : n && n.series && n.series !== map.series ? `${n.series}_*` : version ? `${version}_v*` : c.id;
    nodes.set(family, [...(nodes.get(family) ?? []), c]);
  }
  return [...nodes].map(([family, cs]) => {
    const key = cs.length > 1 ? family : cs[0].id;
    // Decided take first; else the newest version (v11 over v2), else the newest take.
    const decided = cs.filter((c) => c.cover!.fixed).sort((a, b) => (a.fixedTake!.pinned_at < b.fixedTake!.pinned_at ? 1 : -1))[0];
    const p = places.get(key);
    return {
      key,
      label: cs.length > 1 ? family.replace(/_(v?)\*$/, (_m, v) => (v ? ` (버전 ${cs.length}개)` : ` (컷 ${cs.length}개)`)) : cs[0].id,
      cuts: cs.map((c) => c.id),
      takes: cs.reduce((s, c) => s + c.takes, 0),
      cover: (decided ?? cs[cs.length - 1]).cover,
      removed: cs[0].removed,
      ax: p?.ax ?? null,
      ay: p?.ay ?? null,
    };
  });
}

export function placeRecord(db: DB, key: string, ax: number | null, ay: number | null) {
  if (ax == null || ay == null) return void db.prepare("DELETE FROM node_place WHERE key = ?").run(key);
  if (!key || !Number.isFinite(ax) || !Number.isFinite(ay)) throw new ValidationError("key, ax and ay are required");
  db.prepare("INSERT INTO node_place (key, ax, ay) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET ax = excluded.ax, ay = excluded.ay").run(key, ax, ay);
}

export function resetRecordPlaces(db: DB): number {
  return Number(db.prepare("DELETE FROM node_place").run().changes);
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
  // A take put in another cut by hand decides that cut.
  const put = db.prepare("SELECT cut FROM run_assign WHERE run_id = ?").get(t.run_id) as { cut: string } | undefined;
  return addPin(db, { cut: put?.cut ?? cut, stage, asset_id: t.asset.id, reason: opts.reason });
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
  members: (AssetView & { order: number; label: string | null; sources: SourceNode[] })[];
  /** Number of runs that used this bundle. */
  runs: number;
  /** The file that stands for the bundle: the decided (fixed) one, else the newest. */
  cover_id: number | null;
  cover_fixed: boolean;
}

/** What an asset was made from: the inputs of the run that produced it, followed back up to `depth` steps. */
export interface SourceNode {
  asset: AssetView;
  role: string;
  run_id: number | null;
  sources: SourceNode[];
}

export function assetSources(db: DB, assetId: number, producedBy = producedByMap(db), depth = 4, seen = new Set<number>()): SourceNode[] {
  if (depth <= 0 || seen.has(assetId)) return [];
  seen.add(assetId);
  const linked = db
    .prepare(`SELECT a.*, s.note FROM asset_source s JOIN asset a ON a.id = s.source_id WHERE s.asset_id = ? ORDER BY s.ord`)
    .all(assetId) as unknown as (AssetRow & { note: string | null })[];
  if (linked.length)
    return linked.map((a) => ({ asset: assetView(a, producedBy), role: a.note ?? "source", run_id: null, sources: assetSources(db, a.id, producedBy, depth - 1, seen) }));
  const p = producedBy.get(assetId);
  if (!p) {
    // Not made by a recorded run: a derived file (crop, edit) still points at the file it came from.
    const parent = db.prepare(`SELECT p.* FROM asset a JOIN asset p ON p.id = a.parent_id WHERE a.id = ?`).get(assetId) as AssetRow | undefined;
    return parent ? [{ asset: assetView(parent, producedBy), role: "parent", run_id: null, sources: assetSources(db, parent.id, producedBy, depth - 1, seen) }] : [];
  }
  const rows = db
    .prepare(`SELECT a.*, i.role FROM run_input i JOIN asset a ON a.id = i.asset_id WHERE i.run_id = ? ORDER BY i.rowid`)
    .all(p.run_id) as unknown as (AssetRow & { role: string })[];
  return rows.map((a) => ({
    asset: assetView(a, producedBy),
    role: a.role,
    run_id: p.run_id,
    sources: assetSources(db, a.id, producedBy, depth - 1, seen),
  }));
}

export function groupView(db: DB, g: GroupRow, usage = groupUsage(db), producedBy = producedByMap(db)): GroupView {
  const cover = db
    .prepare(
      `SELECT a.id, (SELECT MAX(p.pinned_at) FROM pin p WHERE p.asset_id = a.id
                       AND p.id = (SELECT p2.id FROM pin p2 WHERE p2.cut = p.cut AND p2.stage = p.stage ORDER BY p2.pinned_at DESC, p2.id DESC LIMIT 1)) AS pinned
       FROM ref_group_member m JOIN asset a ON a.id = m.asset_id WHERE m.group_id = ?
       ORDER BY pinned IS NULL, pinned DESC, a.created_at DESC, a.id DESC LIMIT 1`,
    )
    .get(g.id) as { id: number; pinned: string | null } | undefined;
  return {
    ...g,
    cover_id: cover?.id ?? null,
    cover_fixed: cover?.pinned != null,
    members: groupMembers(db, g.id).map((m) => ({ ...assetView(m, producedBy), order: m.ord, label: m.label, sources: assetSources(db, m.id, producedBy) })),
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

// ---- take groups and cut assignments ----

export interface TakeGroupView {
  id: number;
  cut: string;
  label: string;
  color: string | null;
  collapsed: boolean;
  created_by: string;
  created_at: string;
  takes: { cut: string; take_no: number | null; run_id: number; index: number }[];
}

export function listTakeGroups(db: DB, cut?: string): TakeGroupView[] {
  const gs = db
    .prepare(`SELECT * FROM take_group ${cut ? "WHERE cut = ?" : ""} ORDER BY id`)
    .all(...(cut ? [cut] : [])) as { id: number; cut: string; label: string; color: string | null; collapsed: number; created_by: string; created_at: string }[];
  const mem = db.prepare(
    `SELECT r.cut, ro.take_no, m.run_id, m.idx FROM take_group_member m JOIN run r ON r.id = m.run_id
     LEFT JOIN run_output ro ON ro.run_id = m.run_id AND ro.idx = m.idx WHERE m.group_id = ? ORDER BY COALESCE(r.started_at, r.created_at), m.run_id, m.idx`,
  );
  return gs.map((g) => ({
    ...g,
    collapsed: !!g.collapsed,
    takes: (mem.all(g.id) as { cut: string; take_no: number | null; run_id: number; idx: number }[]).map((t) => ({
      cut: t.cut,
      take_no: t.take_no,
      run_id: t.run_id,
      index: t.idx,
    })),
  }));
}

/** (run_id, idx) of a take named by its recorded cut and take number. */
function takeKey(db: DB, cut: string, takeNo: number): { run_id: number; idx: number } {
  const r = db
    .prepare("SELECT ro.run_id, ro.idx FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = ? AND ro.take_no = ?")
    .get(cut, takeNo) as { run_id: number; idx: number } | undefined;
  if (!r) throw new Error(`no take ${takeNo} in ${cut}`);
  return r;
}

export function createTakeGroup(
  db: DB,
  g: { cut: string; label: string; color?: string | null; created_by?: "user" | "claude" | "auto"; takes?: { cut: string; take_no: number }[] },
): TakeGroupView {
  const label = g.label.trim();
  if (!label) throw new Error("label is empty");
  const id = Number(
    db
      .prepare("INSERT INTO take_group (cut, label, color, created_by, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(g.cut, label, g.color ?? null, g.created_by ?? "claude", now()).lastInsertRowid,
  );
  if (g.takes?.length) setTakeGroup(db, g.takes, id);
  return listTakeGroups(db).find((x) => x.id === id)!;
}

export function updateTakeGroup(db: DB, id: number, p: { label?: string; color?: string | null; collapsed?: boolean }): TakeGroupView | null {
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  if (p.label !== undefined) {
    if (!p.label.trim()) throw new Error("label is empty");
    sets.push("label = ?");
    args.push(p.label.trim());
  }
  if (p.color !== undefined) {
    sets.push("color = ?");
    args.push(p.color);
  }
  if (p.collapsed !== undefined) {
    sets.push("collapsed = ?");
    args.push(p.collapsed ? 1 : 0);
  }
  if (sets.length) db.prepare(`UPDATE take_group SET ${sets.join(", ")} WHERE id = ?`).run(...args, id);
  return listTakeGroups(db).find((x) => x.id === id) ?? null;
}

/** Put takes in a group (or take them out with groupId null). */
export function setTakeGroup(db: DB, takes: { cut: string; take_no: number }[], groupId: number | null): number {
  if (groupId != null && !db.prepare("SELECT 1 FROM take_group WHERE id = ?").get(groupId)) throw new Error(`no take group ${groupId}`);
  let n = 0;
  for (const t of takes) {
    const k = takeKey(db, t.cut, t.take_no);
    db.prepare("DELETE FROM take_group_member WHERE run_id = ? AND idx = ?").run(k.run_id, k.idx);
    if (groupId != null) db.prepare("INSERT INTO take_group_member (group_id, run_id, idx) VALUES (?, ?, ?)").run(groupId, k.run_id, k.idx);
    n++;
  }
  return n;
}

export function deleteTakeGroup(db: DB, id: number): boolean {
  db.prepare("DELETE FROM take_group_member WHERE group_id = ?").run(id);
  return db.prepare("DELETE FROM take_group WHERE id = ?").run(id).changes > 0;
}

/** Show a run in another cut's list (null = back to where it was recorded). run.cut is not changed. */
export function assignRun(db: DB, runId: number, cut: string | null, reason?: string | null, confidence?: "high" | "medium" | "low" | null) {
  if (!db.prepare("SELECT 1 FROM run WHERE id = ?").get(runId)) throw new Error(`no run ${runId}`);
  if (cut == null) return void db.prepare("DELETE FROM run_assign WHERE run_id = ?").run(runId);
  db.prepare("INSERT OR IGNORE INTO cut (id, created_at) VALUES (?, ?)").run(cut, now());
  db.prepare(
    `INSERT INTO run_assign (run_id, cut, reason, confidence, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET cut = excluded.cut, reason = excluded.reason, confidence = excluded.confidence`,
  ).run(runId, cut, reason ?? null, confidence ?? null, now());
}
