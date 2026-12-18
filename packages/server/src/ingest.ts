import { resolveCut } from "./cuts.js";
import fs from "node:fs";
import path from "node:path";
import { dataPaths, type Config } from "./config.js";
import { now, type DB } from "./db.js";
import { DEFAULT_ROLE, findGroup, groupMembers } from "./groups.js";
import { kindOf, makeThumb, sha256File, videoDuration } from "./media.js";
import {
  ORIGINS,
  PROVIDERS,
  ROLES,
  STAGES,
  type AssetRow,
  type Origin,
  type Sidecar,
  type SidecarInput,
} from "./types.js";

export class SidecarError extends Error {}

/** Origins whose depth is inherited from the parent file instead of reset to 0. */
const INHERITS_PARENT: Origin[] = ["crop", "hand_edit", "composite"];

function fail(msg: string): never {
  throw new SidecarError(msg);
}

export function validateSidecar(raw: unknown): Sidecar {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("sidecar must be a JSON object");
  const s = raw as Record<string, unknown>;
  if (!PROVIDERS.includes(s.provider as never)) fail(`provider must be one of ${PROVIDERS.join(", ")}`);
  if (s.stage != null && !STAGES.includes(s.stage as never)) fail(`stage must be one of ${STAGES.join(", ")}`);
  if (!Array.isArray(s.outputs) || s.outputs.length === 0) fail("outputs must be a non-empty array");
  s.outputs.forEach((o, i) => {
    if (!o || typeof (o as { path?: unknown }).path !== "string") fail(`outputs[${i}].path is required`);
  });
  if (s.inputs != null && !Array.isArray(s.inputs)) fail("inputs must be an array");
  ((s.inputs as unknown[]) ?? []).forEach((v, i) => {
    const inp = v as SidecarInput;
    if (!inp || typeof inp !== "object") fail(`inputs[${i}] must be an object`);
    if (!inp.path && !inp.sha256 && !inp.media_id && !inp.group) fail(`inputs[${i}] needs path, sha256, media_id or group`);
    if (inp.group != null && typeof inp.group !== "string" && typeof inp.group !== "number") fail(`inputs[${i}].group must be a bundle name`);
    if (!(inp.group != null && inp.role == null) && !ROLES.includes(inp.role)) fail(`inputs[${i}].role must be one of ${ROLES.join(", ")}`);
    if (inp.origin != null && !ORIGINS.includes(inp.origin)) fail(`inputs[${i}].origin must be one of ${ORIGINS.join(", ")}`);
  });
  if (s.settings != null && (typeof s.settings !== "object" || Array.isArray(s.settings))) fail("settings must be an object");
  if (s.cost != null && typeof (s.cost as { amount?: unknown }).amount !== "number") fail("cost.amount must be a number");
  return s as unknown as Sidecar;
}

interface Ctx {
  cfg: Config;
  db: DB;
  /** Assets created during this ingest that still need a thumbnail. */
  fresh: AssetRow[];
  /** Files hashed before the transaction, keyed by the path as written in the sidecar. */
  hashed: Map<string, Hashed>;
}

interface Hashed {
  abs: string;
  kind: "image" | "video";
  sha: string;
}

function rel(cfg: Config, abs: string): string {
  return path.relative(cfg.project, abs).split(path.sep).join("/");
}

function getAsset(db: DB, where: string, value: unknown): AssetRow | undefined {
  return db.prepare(`SELECT * FROM asset WHERE ${where} = ?`).get(value as string) as AssetRow | undefined;
}

function insertAsset(ctx: Ctx, a: Omit<AssetRow, "id" | "thumb" | "width" | "height" | "duration_sec" | "created_at">): AssetRow {
  const r = ctx.db
    .prepare(
      `INSERT INTO asset (sha256, media_id, path, kind, origin, depth, parent_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(a.sha256, a.media_id, a.path, a.kind, a.origin, a.depth, a.parent_id, now());
  const row = getAsset(ctx.db, "id", Number(r.lastInsertRowid))!;
  ctx.fresh.push(row);
  return row;
}

async function hashExisting(cfg: Config, p: string, what: string): Promise<Hashed> {
  const abs = path.resolve(cfg.project, p);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) fail(`${what}: file not found: ${p}`);
  const kind = kindOf(abs);
  if (!kind) fail(`${what}: not an image or video: ${p}`);
  return { abs, kind, sha: await sha256File(abs) };
}

/** Find or create the asset for a file that was not produced by a logged run. */
function sourceAsset(ctx: Ctx, p: string, origin: Origin, parent: AssetRow | null, mediaId: string | null): AssetRow {
  const { abs, kind, sha } = ctx.hashed.get(p)!;
  const existing = getAsset(ctx.db, "sha256", sha);
  if (existing) {
    if (mediaId && !existing.media_id) ctx.db.prepare("UPDATE asset SET media_id = ? WHERE id = ?").run(mediaId, existing.id);
    return existing;
  }
  let depth = 0;
  if (INHERITS_PARENT.includes(origin) && parent) depth = parent.depth;
  else if (origin === "generated") depth = 1; // generated elsewhere, history unknown
  return insertAsset(ctx, {
    sha256: sha,
    media_id: mediaId,
    path: rel(ctx.cfg, abs),
    kind,
    origin,
    depth,
    parent_id: parent?.id ?? null,
  });
}

function resolveInput(ctx: Ctx, inp: SidecarInput, i: number): AssetRow {
  const what = `inputs[${i}]`;
  const mediaId = inp.media_id ?? null;
  if (inp.path) {
    const parent = inp.parent ? sourceAsset(ctx, inp.parent, "source_frame", null, null) : null;
    return sourceAsset(ctx, inp.path, inp.origin ?? "source_frame", parent, mediaId);
  }
  if (inp.sha256) {
    const a = getAsset(ctx.db, "sha256", inp.sha256.toLowerCase());
    if (!a) fail(`${what}: no known asset with sha256 ${inp.sha256}`);
    return a;
  }
  const byMedia = getAsset(ctx.db, "media_id", mediaId);
  if (byMedia) return byMedia;
  // Remote-only reference (e.g. Higgsfield media id): placeholder with no local file.
  return insertAsset(ctx, {
    sha256: null,
    media_id: mediaId,
    path: null,
    kind: "image",
    origin: inp.origin ?? "source_frame",
    depth: 0,
    parent_id: null,
  });
}

export interface IngestResult {
  runId: number;
  duplicate: boolean;
}

/** Ingest one parsed sidecar. All DB writes happen in one transaction. */
export async function ingestSidecar(cfg: Config, db: DB, raw: unknown, sidecarName?: string): Promise<IngestResult> {
  const s = validateSidecar(raw);
  if (s.job_id) {
    const dup = db.prepare("SELECT id FROM run WHERE provider = ? AND job_id = ?").get(s.provider, s.job_id) as
      | { id: number }
      | undefined;
    if (dup) return { runId: dup.id, duplicate: true };
  }
  const ctx: Ctx = { cfg, db, fresh: [], hashed: new Map() };

  // Hash every file before opening the transaction (async work), then write synchronously.
  for (const [i, inp] of (s.inputs ?? []).entries()) {
    if (inp.path) ctx.hashed.set(inp.path, await hashExisting(cfg, inp.path, `inputs[${i}]`));
    if (inp.path && inp.parent) ctx.hashed.set(inp.parent, await hashExisting(cfg, inp.parent, `inputs[${i}].parent`));
  }
  const outputs: Hashed[] = [];
  for (const [i, o] of s.outputs.entries()) outputs.push(await hashExisting(cfg, o.path, `outputs[${i}]`));

  db.exec("BEGIN");
  let runId: number;
  try {
    // Each sidecar input becomes one run_input row; a bundle input expands to its members.
    const rows: { asset: AssetRow; role: string; mention: string | null; group_id: number | null }[] = [];
    const usedGroups: { group_id: number; mention: string | null }[] = [];
    for (const [i, inp] of (s.inputs ?? []).entries()) {
      if (inp.group != null) {
        const g = findGroup(db, inp.group);
        if (!g) fail(`inputs[${i}]: no reference bundle "${inp.group}"`);
        const members = groupMembers(db, g.id);
        if (!members.length) fail(`inputs[${i}]: bundle "${g.name}" has no members`);
        if (usedGroups.some((u) => u.group_id === g.id)) continue;
        usedGroups.push({ group_id: g.id, mention: inp.name ?? null });
        for (const m of members) rows.push({ asset: m, role: inp.role ?? DEFAULT_ROLE[g.kind], mention: m.label, group_id: g.id });
      } else rows.push({ asset: resolveInput(ctx, inp, i), role: inp.role, mention: inp.name ?? null, group_id: null });
    }
    const outDepth = rows.reduce((m, r) => Math.max(m, r.asset.depth), 0) + 1;

    // c1, 컷01, cut_1 … for a cut that is already here: record under the name it has.
    if (s.cut) s.cut = resolveCut(db, s.cut);
    if (s.cut) db.prepare("INSERT OR IGNORE INTO cut (id, created_at) VALUES (?, ?)").run(s.cut, now());
    const seed = s.settings?.seed;
    const r = db
      .prepare(
        `INSERT INTO run (provider, model, prompt, negative, settings, seed, cost, cost_unit, job_id, cut, stage,
                          started_at, finished_at, status, note, created_by, sidecar, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        s.provider,
        s.model ?? null,
        s.prompt ?? null,
        s.negative ?? null,
        s.settings ? JSON.stringify(s.settings) : null,
        seed == null ? null : String(seed),
        s.cost?.amount ?? null,
        s.cost?.unit ?? null,
        s.job_id ?? null,
        s.cut ?? null,
        s.stage ?? null,
        s.started_at ?? null,
        s.finished_at ?? null,
        s.status ?? "done",
        s.note ?? null,
        s.created_by ?? null,
        sidecarName ?? null,
        now(),
      );
    runId = Number(r.lastInsertRowid);

    const insIn = db.prepare("INSERT INTO run_input (run_id, asset_id, role, ord, mention, group_id) VALUES (?, ?, ?, ?, ?, ?)");
    rows.forEach((r, i) => insIn.run(runId, r.asset.id, r.role, i, r.mention, r.group_id));
    const insGroup = db.prepare("INSERT INTO run_group (run_id, group_id, ord, mention) VALUES (?, ?, ?, ?)");
    usedGroups.forEach((g, i) => insGroup.run(runId, g.group_id, i, g.mention));

    // Takes are numbered per cut in ingest order (1, 2, 3...).
    const lastTake = s.cut
      ? (db
          .prepare("SELECT COALESCE(MAX(ro.take_no), 0) AS n FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = ?")
          .get(s.cut) as { n: number }).n
      : null;
    const insOut = db.prepare("INSERT INTO run_output (run_id, asset_id, idx, take_no) VALUES (?, ?, ?, ?)");
    outputs.forEach((o, i) => {
      const asset =
        getAsset(db, "sha256", o.sha) ??
        insertAsset(ctx, {
          sha256: o.sha,
          media_id: null,
          path: rel(cfg, o.abs),
          kind: o.kind,
          origin: "generated",
          depth: outDepth,
          parent_id: null,
        });
      insOut.run(runId, asset.id, i, lastTake == null ? null : lastTake + i + 1);
    });
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }

  await thumbnailAssets(cfg, db, ctx.fresh);
  return { runId, duplicate: false };
}

export async function thumbnailAssets(cfg: Config, db: DB, assets: AssetRow[]) {
  const { thumbs } = dataPaths(cfg);
  const upd = db.prepare("UPDATE asset SET thumb = ?, width = ?, height = ?, duration_sec = ? WHERE id = ?");
  for (const a of assets) {
    if (!a.path || !a.sha256) continue;
    const t = await makeThumb(path.resolve(cfg.project, a.path), a.kind, a.sha256, thumbs);
    upd.run(t.thumb, t.width, t.height, t.duration_sec, a.id);
  }
}

/** Fill in video lengths for assets logged before duration_sec existed. */
export async function backfillDurations(cfg: Config, db: DB) {
  const rows = db
    .prepare("SELECT id, path FROM asset WHERE kind = 'video' AND path IS NOT NULL AND duration_sec IS NULL")
    .all() as { id: number; path: string }[];
  const upd = db.prepare("UPDATE asset SET duration_sec = ? WHERE id = ?");
  for (const r of rows) {
    const d = await videoDuration(path.resolve(cfg.project, r.path));
    if (d != null) upd.run(d, r.id);
  }
}

function uniqueTarget(dir: string, name: string): string {
  fs.mkdirSync(dir, { recursive: true });
  let target = path.join(dir, name);
  if (fs.existsSync(target)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    target = path.join(dir, `${stamp}_${name}`);
  }
  return target;
}

export type FileOutcome = { file: string; ok: true; runId: number; duplicate: boolean } | { file: string; ok: false; error: string };

/**
 * Ingest one sidecar file in inbox/ and move it to processed/ or failed/.
 * The file is first claimed by renaming it into inbox/.claimed/, so two
 * processes (web server and MCP server) never ingest the same sidecar.
 * Returns null when another process already took it.
 */
export async function ingestFile(cfg: Config, db: DB, inboxFile: string): Promise<FileOutcome | null> {
  const p = dataPaths(cfg);
  const name = path.basename(inboxFile);
  const claimDir = path.join(p.inbox, ".claimed");
  fs.mkdirSync(claimDir, { recursive: true });
  const file = path.join(claimDir, `${process.pid}-${Date.now()}-${name}`);
  try {
    fs.renameSync(inboxFile, file);
  } catch {
    return null;
  }
  return ingestClaimed(cfg, db, file, name);
}

/** Write a sidecar straight into the claimed area and ingest it (used by the MCP log_run tool). */
export async function writeAndIngest(cfg: Config, db: DB, sidecar: unknown, name: string): Promise<FileOutcome> {
  const claimDir = path.join(dataPaths(cfg).inbox, ".claimed");
  fs.mkdirSync(claimDir, { recursive: true });
  const file = path.join(claimDir, `${process.pid}-${Date.now()}-${name}`);
  fs.writeFileSync(file, JSON.stringify(sidecar, null, 2));
  return ingestClaimed(cfg, db, file, name);
}

async function ingestClaimed(cfg: Config, db: DB, file: string, name: string): Promise<FileOutcome> {
  const p = dataPaths(cfg);
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const r = await ingestSidecar(cfg, db, raw, name);
    fs.renameSync(file, uniqueTarget(p.processed, name));
    return { file: name, ok: true, ...r };
  } catch (e) {
    const msg = e instanceof SyntaxError ? `invalid JSON: ${e.message}` : (e as Error).message;
    const target = uniqueTarget(p.failed, name);
    fs.renameSync(file, target);
    fs.writeFileSync(`${target}.error.txt`, `${msg}\n`);
    return { file: name, ok: false, error: msg };
  }
}

/** Files are only picked up once they have not changed for this long (still being written otherwise). */
const SETTLE_MS = 500;

export async function scanInbox(cfg: Config, db: DB): Promise<FileOutcome[]> {
  const { inbox } = dataPaths(cfg);
  fs.mkdirSync(inbox, { recursive: true });
  const results: FileOutcome[] = [];
  const files = fs
    .readdirSync(inbox, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith(".json"))
    .map((d) => path.join(inbox, d.name))
    .filter((f) => Date.now() - fs.statSync(f).mtimeMs >= SETTLE_MS)
    .sort();
  for (const f of files) {
    const r = await ingestFile(cfg, db, f);
    if (!r) continue;
    console.error(r.ok ? `[shotlog] ingested ${r.file} -> run ${r.runId}${r.duplicate ? " (duplicate job_id, skipped)" : ""}` : `[shotlog] FAILED ${r.file}: ${r.error}`);
    results.push(r);
  }
  return results;
}

/** Poll the inbox (fs.watch is unreliable on network drives / Windows). */
export function watchInbox(cfg: Config, db: DB, intervalMs = 1500, onChange?: () => void) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const r = await scanInbox(cfg, db);
      if (r.length && onChange) onChange();
    } catch (e) {
      console.error("[shotlog] inbox scan error", e);
    } finally {
      busy = false;
    }
  };
  void tick();
  const t = setInterval(tick, intervalMs);
  return () => clearInterval(t);
}

