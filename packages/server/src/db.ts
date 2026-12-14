import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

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
  PRIMARY KEY (run_id, ord)
);
CREATE INDEX IF NOT EXISTS run_input_asset ON run_input(asset_id);

CREATE TABLE IF NOT EXISTS run_output (
  run_id   INTEGER NOT NULL REFERENCES run(id) ON DELETE CASCADE,
  asset_id INTEGER NOT NULL REFERENCES asset(id),
  idx      INTEGER NOT NULL,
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
`;

export type DB = DatabaseSync;

export function openDb(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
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
