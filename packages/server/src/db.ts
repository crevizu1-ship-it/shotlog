import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS asset (
  id         INTEGER PRIMARY KEY,
  sha256     TEXT UNIQUE,
  media_id   TEXT UNIQUE,
  path       TEXT,
  kind       TEXT NOT NULL CHECK (kind IN ('image','video')),
  origin     TEXT NOT NULL CHECK (origin IN ('source_frame','character_sheet','crop','generated','hand_edit','composite')),
  depth      INTEGER NOT NULL DEFAULT 0,
  parent_id  INTEGER REFERENCES asset(id),
  thumb      TEXT,
  width      INTEGER,
  height     INTEGER,
  duration_sec REAL,  -- video length (ffprobe); NULL for images or when unknown
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cut (
  id         TEXT PRIMARY KEY,
  title      TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS run (
  id          INTEGER PRIMARY KEY,
  provider    TEXT NOT NULL CHECK (provider IN ('higgsfield','comfyui','local_script','manual')),
  model       TEXT,
  prompt      TEXT,
  negative    TEXT,
  settings    TEXT,
  seed        TEXT,
  cost        REAL,
  cost_unit   TEXT,
  job_id      TEXT,
  cut         TEXT REFERENCES cut(id),
  stage       TEXT CHECK (stage IS NULL OR stage IN ('ref_image','video','final')),
  started_at  TEXT,
  finished_at TEXT,
  status      TEXT,
  note        TEXT,
  created_by  TEXT,
  sidecar     TEXT,
  created_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS run_provider_job ON run(provider, job_id) WHERE job_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS run_input (
  run_id   INTEGER NOT NULL REFERENCES run(id) ON DELETE CASCADE,
  asset_id INTEGER NOT NULL REFERENCES asset(id),
  role     TEXT NOT NULL CHECK (role IN ('base_frame','character_ref','crop_ref','mask','first_frame','last_frame','motion_ref','style_ref')),
  ord      INTEGER NOT NULL,
  mention  TEXT,
  -- Set when this input came from a reference bundle (members are frozen per run).
  group_id INTEGER REFERENCES ref_group(id),
  PRIMARY KEY (run_id, ord)
);
CREATE INDEX IF NOT EXISTS run_input_asset ON run_input(asset_id);

CREATE TABLE IF NOT EXISTS run_output (
  run_id   INTEGER NOT NULL REFERENCES run(id) ON DELETE CASCADE,
  asset_id INTEGER NOT NULL REFERENCES asset(id),
  idx      INTEGER NOT NULL,
  -- Take number within the run's cut (1, 2, 3... in ingest order); NULL when the run has no cut.
  take_no  INTEGER,
  PRIMARY KEY (run_id, idx)
);
CREATE INDEX IF NOT EXISTS run_output_asset ON run_output(asset_id);

-- Pins keep history: the current pin for (cut, stage) is the latest row.
CREATE TABLE IF NOT EXISTS pin (
  id        INTEGER PRIMARY KEY,
  cut       TEXT NOT NULL,
  stage     TEXT NOT NULL,
  asset_id  INTEGER NOT NULL REFERENCES asset(id),
  pinned_at TEXT NOT NULL,
  reason    TEXT
);
CREATE INDEX IF NOT EXISTS pin_cut_stage ON pin(cut, stage, pinned_at);

-- Reference bundles: characters / backgrounds / props kept together as a node box on the canvas.
CREATE TABLE IF NOT EXISTS ref_group (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL CHECK (kind IN ('character','background','prop','other')),
  x          REAL,
  y          REAL,
  w          REAL,
  h          REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ref_group_member (
  group_id INTEGER NOT NULL REFERENCES ref_group(id) ON DELETE CASCADE,
  asset_id INTEGER NOT NULL REFERENCES asset(id),
  ord      INTEGER NOT NULL,
  label    TEXT,
  PRIMARY KEY (group_id, asset_id)
);

-- Which bundles a run used (its members are expanded into run_input with group_id).
CREATE TABLE IF NOT EXISTS run_group (
  run_id   INTEGER NOT NULL REFERENCES run(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES ref_group(id),
  ord      INTEGER NOT NULL,
  mention  TEXT,
  PRIMARY KEY (run_id, group_id)
);

-- Notes and pencil markup on an asset. Originals are never modified.
CREATE TABLE IF NOT EXISTS annotation (
  id         INTEGER PRIMARY KEY,
  asset_id   INTEGER NOT NULL REFERENCES asset(id),
  kind       TEXT NOT NULL CHECK (kind IN ('note','markup')),
  text       TEXT,
  strokes    TEXT,  -- JSON [{points:[[x,y],...], color?, width?}], x/y normalized 0..1
  time_sec   REAL,  -- video only
  author     TEXT NOT NULL CHECK (author IN ('user','claude')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS annotation_asset ON annotation(asset_id, created_at);

-- Which cut a run is shown in when that differs from run.cut (run.cut itself is never changed).
-- A record name shown inside a cut (home) or kept out of the video (home NULL), set by hand; wins over the name rule.
CREATE TABLE IF NOT EXISTS cut_link (
  id         TEXT PRIMARY KEY,
  home       TEXT,
  created_at TEXT NOT NULL
);

-- Scene names (씬); which scene a cut is in sits on the cut (cut.scene).
CREATE TABLE IF NOT EXISTS scene (
  no   TEXT PRIMARY KEY,
  name TEXT
);

-- Where a record node (by its key) was dragged on the canvas.
CREATE TABLE IF NOT EXISTS node_place (
  key TEXT PRIMARY KEY,
  ax  REAL NOT NULL,
  ay  REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS conti (
  cut        TEXT PRIMARY KEY,
  dialogue   TEXT,
  note       TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS asset_source (
  asset_id  INTEGER NOT NULL REFERENCES asset(id),
  source_id INTEGER NOT NULL REFERENCES asset(id),
  note      TEXT,
  ord       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (asset_id, source_id),
  CHECK (asset_id <> source_id)
);
CREATE TABLE IF NOT EXISTS run_assign (
  run_id     INTEGER PRIMARY KEY REFERENCES run(id),
  cut        TEXT NOT NULL,
  reason     TEXT,
  confidence TEXT CHECK (confidence IN ('high','medium','low')),
  created_at TEXT NOT NULL
);

-- A labeled box around related takes in one cut's list (like a Blueprint comment box).
CREATE TABLE IF NOT EXISTS take_group (
  id         INTEGER PRIMARY KEY,
  cut        TEXT NOT NULL,
  label      TEXT NOT NULL,
  color      TEXT,
  collapsed  INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL CHECK (created_by IN ('user','claude','auto')),
  created_at TEXT NOT NULL
);
-- A take (one output of a run) is in at most one group.
CREATE TABLE IF NOT EXISTS take_group_member (
  group_id INTEGER NOT NULL REFERENCES take_group(id) ON DELETE CASCADE,
  run_id   INTEGER NOT NULL REFERENCES run(id),
  idx      INTEGER NOT NULL,
  PRIMARY KEY (run_id, idx)
);
`;

/** Columns added after the first schema; applied to existing databases. */
function migrate(db: DatabaseSync) {
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
  if (!cols("run_input").includes("group_id")) db.exec("ALTER TABLE run_input ADD COLUMN group_id INTEGER REFERENCES ref_group(id)");
  if (!cols("cut").includes("pos")) {
    // Order of the video's cuts once someone inserts or moves one (null = by name), and cuts taken out.
    db.exec("ALTER TABLE cut ADD COLUMN pos REAL");
    db.exec("ALTER TABLE cut ADD COLUMN removed_at TEXT");
  }
  // "일단 안 씀": the cut keeps its place but is left out of the video for now.
  if (!cols("cut").includes("blocked_at")) db.exec("ALTER TABLE cut ADD COLUMN blocked_at TEXT");
  // Scene set by hand: NULL = read it from the cut's name or storyboard note, '' = none.
  if (!cols("cut").includes("scene")) db.exec("ALTER TABLE cut ADD COLUMN scene TEXT");
  if (!cols("ref_group").includes("ax")) {
    // Where the user dragged the bundle's box among the assets on the canvas (null = automatic place).
    db.exec("ALTER TABLE ref_group ADD COLUMN ax REAL");
    db.exec("ALTER TABLE ref_group ADD COLUMN ay REAL");
  }
  if (!cols("asset").includes("duration_sec")) db.exec("ALTER TABLE asset ADD COLUMN duration_sec REAL");
  if (!cols("run_output").includes("take_no")) {
    db.exec("ALTER TABLE run_output ADD COLUMN take_no INTEGER");
    renumberAllTakes(db);
  }
}

/** Number every take chronologically per cut (used once when migrating). */
function renumberAllTakes(db: DatabaseSync) {
  const rows = db
    .prepare(
      `SELECT ro.run_id, ro.idx, r.cut FROM run_output ro JOIN run r ON r.id = ro.run_id
       WHERE r.cut IS NOT NULL ORDER BY r.cut, COALESCE(r.started_at, r.created_at), r.id, ro.idx`,
    )
    .all() as { run_id: number; idx: number; cut: string }[];
  const upd = db.prepare("UPDATE run_output SET take_no = ? WHERE run_id = ? AND idx = ?");
  const n = new Map<string, number>();
  for (const r of rows) {
    const k = (n.get(r.cut) ?? 0) + 1;
    n.set(r.cut, k);
    upd.run(k, r.run_id, r.idx);
  }
}

export type DB = DatabaseSync;

export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function now(): string {
  return new Date().toISOString();
}

/** Run fn inside a transaction; rolls back on throw. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
