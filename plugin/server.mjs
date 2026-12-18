import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);

// packages/server/src/index.ts
import fs9 from "node:fs";

// packages/server/src/config.ts
import path from "node:path";
function loadConfig(argv = process.argv.slice(2)) {
  const arg = argv.find((a) => !a.startsWith("-"));
  const base = process.env.INIT_CWD ?? process.cwd();
  const project = path.resolve(base, arg ?? process.env.SHOTLOG_PROJECT ?? ".");
  return {
    project,
    dataDir: path.join(project, ".shotlog"),
    host: process.env.SHOTLOG_HOST ?? "127.0.0.1",
    port: Number(process.env.SHOTLOG_PORT ?? 7420)
  };
}
function dataPaths(cfg2) {
  const inbox = path.join(cfg2.dataDir, "inbox");
  return {
    db: path.join(cfg2.dataDir, "shotlog.db"),
    thumbs: path.join(cfg2.dataDir, "thumbs"),
    inbox,
    processed: path.join(inbox, "processed"),
    failed: path.join(inbox, "failed")
  };
}

// packages/server/src/hub.ts
import fs6 from "node:fs";
import path7 from "node:path";

// packages/server/src/db.ts
import fs from "node:fs";
import path2 from "node:path";
import { DatabaseSync } from "node:sqlite";
var SCHEMA = `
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

-- Scene names (\uC52C); which scene a cut is in sits on the cut (cut.scene).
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
function migrate(db) {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!cols("run_input").includes("group_id")) db.exec("ALTER TABLE run_input ADD COLUMN group_id INTEGER REFERENCES ref_group(id)");
  if (!cols("cut").includes("pos")) {
    db.exec("ALTER TABLE cut ADD COLUMN pos REAL");
    db.exec("ALTER TABLE cut ADD COLUMN removed_at TEXT");
  }
  if (!cols("cut").includes("blocked_at")) db.exec("ALTER TABLE cut ADD COLUMN blocked_at TEXT");
  if (!cols("cut").includes("scene")) db.exec("ALTER TABLE cut ADD COLUMN scene TEXT");
  if (!cols("ref_group").includes("ax")) {
    db.exec("ALTER TABLE ref_group ADD COLUMN ax REAL");
    db.exec("ALTER TABLE ref_group ADD COLUMN ay REAL");
  }
  if (!cols("asset").includes("duration_sec")) db.exec("ALTER TABLE asset ADD COLUMN duration_sec REAL");
  if (!cols("run_output").includes("take_no")) {
    db.exec("ALTER TABLE run_output ADD COLUMN take_no INTEGER");
    renumberAllTakes(db);
  }
}
function renumberAllTakes(db) {
  const rows = db.prepare(
    `SELECT ro.run_id, ro.idx, r.cut FROM run_output ro JOIN run r ON r.id = ro.run_id
       WHERE r.cut IS NOT NULL ORDER BY r.cut, COALESCE(r.started_at, r.created_at), r.id, ro.idx`
  ).all();
  const upd = db.prepare("UPDATE run_output SET take_no = ? WHERE run_id = ? AND idx = ?");
  const n = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const k = (n.get(r.cut) ?? 0) + 1;
    n.set(r.cut, k);
    upd.run(k, r.run_id, r.idx);
  }
}
function openDb(file) {
  if (file !== ":memory:") fs.mkdirSync(path2.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}
function now() {
  return (/* @__PURE__ */ new Date()).toISOString();
}

// packages/server/src/cuts.ts
function parseCutName(id) {
  const s = id.trim().toLowerCase();
  const m = /^(?:(.*?)(?:^|[\s_.-]|(?<=\d)))?(?:cut|shot|c|컷)[\s_.-]*(\d{1,4})(?!\d)(.*)$/.exec(s) ?? /^()(\d{1,4})([a-z]{0,2})$/.exec(s);
  if (!m) return null;
  const tail = m[3];
  let series = (m[1] ?? "").replace(/[\s_.-]+$/, "");
  let scene = 0;
  const sc = /(?:^|[\s_.-])(?:s|sc|scene|씬)[\s_.-]*(\d+)$/.exec(series);
  if (sc) {
    scene = Number(sc[1]);
    series = series.slice(0, sc.index).replace(/[\s_.-]+$/, "");
  }
  const plain = /^[\s_.-]?([a-z]{1,2})$/.exec(tail);
  if (plain?.[1] === "v") return { series, scene, num: Number(m[2]), sub: "", rest: "v" };
  if (!tail || plain) return { series, scene, num: Number(m[2]), sub: plain?.[1] ?? "", rest: "" };
  const lead = /^v\d/.test(tail) ? "" : /^([a-z]{1,2})(?![a-z])/.exec(tail)?.[1] ?? "";
  return { series, scene, num: Number(m[2]), sub: lead, rest: tail.slice(lead.length).replace(/^[\s_.-]+/, "") };
}
function cutNameLabel(n) {
  return `${n.scene ? `s${n.scene}_` : ""}cut_${String(n.num).padStart(3, "0")}${n.sub}`;
}
function sceneNo(v) {
  const s = String(v ?? "").trim().replace(/^(?:scene|sc|s|씬)?\s*[#_.-]*\s*(?=\d)/i, "");
  return s.replace(/^0+(?=\d)/, "").toUpperCase();
}
var keyOf = (n) => `${n.scene}|${n.num}|${n.sub}`;
function cmpName(a, b) {
  return a.scene - b.scene || a.num - b.num || a.sub.length - b.sub.length || (a.sub < b.sub ? -1 : a.sub > b.sub ? 1 : 0);
}
function find(byKey, names, n) {
  const same2 = byKey.get(keyOf(n));
  if (same2) return same2;
  const hits = [...new Set(byKey.values())].filter((id) => {
    const x = names.get(id);
    return x.num === n.num && x.sub === n.sub && (!n.scene || !x.scene);
  });
  return hits.length === 1 ? hits[0] : void 0;
}
function cutMap(db) {
  const rows = db.prepare("SELECT c.id, c.pos, c.created_at, c.scene, (SELECT note FROM conti WHERE cut = c.id) AS conti, (SELECT COUNT(*) FROM run r WHERE r.cut = c.id) AS runs FROM cut c ORDER BY c.created_at, c.id").all();
  const links = new Map(db.prepare("SELECT id, home FROM cut_link").all().map((l) => [l.id, l.home]));
  const names = new Map(rows.map((r) => [r.id, parseCutName(r.id)]));
  const weight = /* @__PURE__ */ new Map();
  for (const r of rows) {
    const n = names.get(r.id);
    if (n && !n.rest) weight.set(n.series, (weight.get(n.series) ?? 0) + r.runs);
  }
  let series = "";
  for (const [s, w] of weight) if (w > (weight.get(series) ?? 0)) series = s;
  const ours = (n) => n.series === "" || n.series === series;
  const byKey = /* @__PURE__ */ new Map();
  const home = /* @__PURE__ */ new Map();
  const detached = /* @__PURE__ */ new Set();
  for (const r of rows) {
    const n = names.get(r.id);
    if (links.has(r.id)) {
      if (links.get(r.id) == null) detached.add(r.id);
      continue;
    }
    if (!n || n.rest || !ours(n)) continue;
    const first = byKey.get(keyOf(n));
    if (!first || names.get(first).series !== "" && n.series === "") byKey.set(keyOf(n), r.id);
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  const sceneOf = (id) => {
    const r = byId.get(id);
    if (r.scene != null) return { no: r.scene, name: null, set: true };
    const n = names.get(id);
    const h = /^\s*(?:s#|#|씬)\s*(\d+[a-z]?)(?![\da-z])[.):\s]*([^·\n]*)/i.exec(r.conti ?? "");
    if (n?.scene) return { no: String(n.scene), name: h && sceneNo(h[1]) === String(n.scene) ? h[2].trim() || null : null, set: false };
    return h ? { no: sceneNo(h[1]), name: h[2].trim() || null, set: false } : null;
  };
  for (const [key, id] of [...byKey]) {
    const n = names.get(id);
    if (!n.scene) continue;
    const plain = byKey.get(keyOf({ ...n, scene: 0 }));
    const twins = [...byKey.values()].filter((x) => names.get(x).scene && names.get(x).num === n.num && names.get(x).sub === n.sub);
    const known = plain && sceneOf(plain);
    if (plain && twins.length === 1 && (!known || known.no === String(n.scene))) byKey.set(key, plain);
  }
  for (const r of rows) {
    const n = names.get(r.id);
    if (links.has(r.id) || !n || n.rest || !ours(n)) continue;
    const cut = byKey.get(keyOf(n));
    if (cut !== r.id) home.set(r.id, { cut, label: "", by: "rule" });
  }
  for (const r of rows) {
    const n = names.get(r.id);
    if (links.has(r.id) || !n?.rest || !ours(n)) continue;
    const own = find(byKey, names, n);
    const cut = own ?? find(byKey, names, { ...n, sub: "" });
    if (cut) home.set(r.id, { cut, label: own ? n.rest : [n.sub, n.rest].filter(Boolean).join("_"), by: "rule" });
  }
  const isMain = new Set(byKey.values());
  for (const [id, to] of links) {
    if (to == null) continue;
    const cut = home.get(to)?.cut ?? to;
    if (cut !== id && isMain.has(cut)) home.set(id, { cut, label: id, by: "user" });
  }
  const posOf = new Map(rows.map((r) => [r.id, r.pos]));
  for (const r of rows) {
    const h = home.get(r.id);
    if (h?.label === "" && posOf.get(h.cut) == null) posOf.set(h.cut, r.pos);
  }
  const all = rows.filter((r) => isMain.has(r.id)).map((r) => ({ id: r.id, pos: posOf.get(r.id) ?? null }));
  const order = all.filter((r) => r.pos != null).sort((a, b) => a.pos - b.pos).map((r) => r.id);
  for (const r of all.filter((r2) => r2.pos == null).sort((a, b) => cmpName(names.get(a.id), names.get(b.id)))) {
    let at = 0;
    order.forEach((id, i) => {
      if (cmpName(names.get(id), names.get(r.id)) < 0) at = i + 1;
    });
    order.splice(at, 0, r.id);
  }
  const scenes = /* @__PURE__ */ new Map();
  for (const id of order) {
    const all2 = [id, ...[...home].filter(([, h]) => h.cut === id && h.label === "").map(([x]) => x)].map(sceneOf).filter((s2) => s2 != null);
    const s = all2.find((x) => x.set) ?? all2[0];
    scenes.set(id, { no: s?.no ?? "", name: s?.name ?? null });
  }
  return { main: order, home, detached, series, names, byKey, scenes };
}
function resolveCut(db, name, map = cutMap(db)) {
  const id = name.trim();
  const same2 = map.home.get(id);
  if (same2?.label === "") return same2.cut;
  if (map.names.has(id)) return id;
  const n = parseCutName(id);
  if (!n || n.rest || n.series !== "" && n.series !== map.series) return id;
  const cut = find(map.byKey, map.names, n);
  const scene = cut && map.scenes.get(cut)?.no;
  return cut && !(n.scene && scene && scene !== String(n.scene)) ? cut : id;
}
function refreshHomes(db) {
  const map = cutMap(db);
  db.exec("CREATE TEMP TABLE IF NOT EXISTS cut_home (id TEXT PRIMARY KEY, cut TEXT NOT NULL)");
  db.exec("DELETE FROM temp.cut_home");
  const ins = db.prepare("INSERT INTO temp.cut_home (id, cut) VALUES (?, ?)");
  for (const [id, h] of map.home) ins.run(id, h.cut);
  return map;
}

// packages/server/src/ingest.ts
import fs4 from "node:fs";
import path5 from "node:path";

// packages/server/src/groups.ts
import fs3 from "node:fs";
import path4 from "node:path";

// packages/server/src/media.ts
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs2 from "node:fs";
import path3 from "node:path";
var IMAGE_EXT = /* @__PURE__ */ new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif"]);
var VIDEO_EXT = /* @__PURE__ */ new Set([".mp4", ".mov", ".webm", ".mkv", ".m4v", ".avi"]);
function kindOf(file) {
  const ext = path3.extname(file).toLowerCase();
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  return null;
}
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = createHash("sha256");
    fs2.createReadStream(file).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex")));
  });
}
var sharpMod;
async function getSharp() {
  if (sharpMod === void 0) {
    try {
      sharpMod = (await import("sharp")).default;
    } catch {
      console.warn("[shotlog] sharp not available: thumbnails via ffmpeg if it is on PATH");
      sharpMod = null;
    }
  }
  return sharpMod;
}
var ffmpegOk;
function hasFfmpeg() {
  if (ffmpegOk === void 0) {
    const r = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
    ffmpegOk = r.status === 0;
    if (!ffmpegOk) console.warn("[shotlog] ffmpeg not on PATH: video thumbnails disabled");
  }
  return ffmpegOk;
}
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.on("error", reject);
    p.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`)));
  });
}
function runOut(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d) => out += d);
    p.on("error", reject);
    p.on("exit", (code) => code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}`)));
  });
}
async function videoDuration(abs) {
  if (!hasFfmpeg()) return null;
  try {
    const out = await runOut("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", abs]);
    const n = Number.parseFloat(out.trim());
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1e3) / 1e3 : null;
  } catch {
    return null;
  }
}
var THUMB_SIZE = 320;
async function makeThumb(abs, kind, sha, thumbsDir) {
  const out = { thumb: null, width: null, height: null, duration_sec: null };
  try {
    fs2.mkdirSync(thumbsDir, { recursive: true });
    const sharp = await getSharp();
    let source = abs;
    let tmp = null;
    if (kind === "video") {
      if (!hasFfmpeg()) return out;
      out.duration_sec = await videoDuration(abs);
      tmp = path3.join(thumbsDir, `${sha}.frame.png`);
      await run("ffmpeg", ["-y", "-loglevel", "error", "-i", abs, "-frames:v", "1", tmp]);
      source = tmp;
    }
    try {
      if (!sharp && hasFfmpeg()) {
        const dims = await runOut("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", source]).catch(() => "");
        const m = /(\d+)x(\d+)/.exec(dims);
        if (m) {
          out.width = Number(m[1]);
          out.height = Number(m[2]);
        }
        const name2 = `${sha}.jpg`;
        const scale = `scale='min(${THUMB_SIZE},iw)':'min(${THUMB_SIZE},ih)':force_original_aspect_ratio=decrease`;
        await run("ffmpeg", ["-y", "-loglevel", "error", "-i", source, "-frames:v", "1", "-vf", scale, "-q:v", "4", path3.join(thumbsDir, name2)]);
        out.thumb = name2;
        return out;
      }
      if (!sharp) {
        if (tmp) {
          const name2 = `${sha}.png`;
          fs2.renameSync(tmp, path3.join(thumbsDir, name2));
          tmp = null;
          out.thumb = name2;
        }
        return out;
      }
      const meta = await sharp(source).metadata();
      out.width = meta.width ?? null;
      out.height = meta.height ?? null;
      const name = `${sha}.webp`;
      await sharp(source).resize(THUMB_SIZE, THUMB_SIZE, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toFile(path3.join(thumbsDir, name));
      out.thumb = name;
    } finally {
      if (tmp) fs2.rmSync(tmp, { force: true });
    }
  } catch (e) {
    console.warn(`[shotlog] thumbnail failed for ${abs}: ${e.message}`);
  }
  return out;
}

// packages/server/src/groups.ts
var GROUP_KINDS = ["character", "background", "prop", "other"];
var DEFAULT_ROLE = {
  character: "character_ref",
  background: "style_ref",
  prop: "style_ref",
  other: "style_ref"
};
var MEMBER_ORIGIN = {
  character: "character_sheet",
  background: "source_frame",
  prop: "source_frame",
  other: "source_frame"
};
var GroupError = class extends Error {
};
function findGroup(db, ref) {
  const key = String(ref).trim();
  if (/^\d+$/.test(key)) {
    const byId = db.prepare("SELECT * FROM ref_group WHERE id = ?").get(Number(key));
    if (byId) return byId;
  }
  return groupByName(db, key);
}
function groupByName(db, name) {
  return db.prepare("SELECT * FROM ref_group WHERE name = ?").get(name) ?? null;
}
function groupMembers(db, groupId) {
  return db.prepare(
    `SELECT a.*, m.group_id, m.ord, m.label FROM ref_group_member m JOIN asset a ON a.id = m.asset_id
       WHERE m.group_id = ? ORDER BY m.ord, a.id`
  ).all(groupId);
}
function listGroupRows(db) {
  return db.prepare("SELECT * FROM ref_group ORDER BY kind, name").all();
}
function groupUsage(db) {
  const m = /* @__PURE__ */ new Map();
  for (const r of db.prepare("SELECT group_id, COUNT(*) AS n FROM run_group GROUP BY group_id").all())
    m.set(r.group_id, r.n);
  return m;
}
function checkBox(b) {
  for (const k of ["x", "y", "w", "h"]) {
    const v = b[k];
    if (v != null && (typeof v !== "number" || !Number.isFinite(v))) throw new GroupError(`${k} must be a number`);
  }
  for (const k of ["w", "h"]) if (b[k] != null && b[k] <= 0) throw new GroupError(`${k} must be > 0`);
}
function createGroup(db, g) {
  const name = (g.name ?? "").trim();
  if (!name) throw new GroupError("name is required");
  const kind = g.kind ?? "other";
  if (!GROUP_KINDS.includes(kind)) throw new GroupError(`kind must be one of ${GROUP_KINDS.join(", ")}`);
  checkBox(g);
  if (groupByName(db, name)) throw new GroupError(`a bundle named "${name}" already exists`);
  const t = now();
  const r = db.prepare("INSERT INTO ref_group (name, kind, x, y, w, h, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(name, kind, g.x ?? null, g.y ?? null, g.w ?? null, g.h ?? null, t, t);
  return findGroup(db, Number(r.lastInsertRowid));
}
function updateGroup(db, ref, patch) {
  const g = findGroup(db, ref);
  if (!g) throw new GroupError(`no bundle ${ref}`);
  const next = { ...g };
  if (patch.name !== void 0) {
    const name = String(patch.name).trim();
    if (!name) throw new GroupError("name cannot be empty");
    const other = groupByName(db, name);
    if (other && other.id !== g.id) throw new GroupError(`a bundle named "${name}" already exists`);
    next.name = name;
  }
  if (patch.kind !== void 0) {
    if (!GROUP_KINDS.includes(patch.kind)) throw new GroupError(`kind must be one of ${GROUP_KINDS.join(", ")}`);
    next.kind = patch.kind;
  }
  checkBox(patch);
  for (const k of ["x", "y", "w", "h"]) if (patch[k] !== void 0) next[k] = patch[k] ?? null;
  db.prepare("UPDATE ref_group SET name = ?, kind = ?, x = ?, y = ?, w = ?, h = ?, updated_at = ? WHERE id = ?").run(
    next.name,
    next.kind,
    next.x,
    next.y,
    next.w,
    next.h,
    now(),
    g.id
  );
  return findGroup(db, g.id);
}
async function resolveAsset(cfg2, db, m, origin) {
  let asset;
  if (m.asset_id != null) {
    asset = db.prepare("SELECT * FROM asset WHERE id = ?").get(m.asset_id);
    if (!asset) throw new GroupError(`unknown asset ${m.asset_id}`);
    return asset;
  }
  if (!m.path) throw new GroupError("give path or asset_id");
  const abs = path4.resolve(cfg2.project, m.path);
  if (!fs3.existsSync(abs) || !fs3.statSync(abs).isFile()) throw new GroupError(`file not found: ${m.path}`);
  const kind = kindOf(abs);
  if (!kind) throw new GroupError(`not an image or video: ${m.path}`);
  const sha = await sha256File(abs);
  asset = db.prepare("SELECT * FROM asset WHERE sha256 = ?").get(sha);
  if (!asset) {
    const r = db.prepare("INSERT INTO asset (sha256, path, kind, origin, depth, created_at) VALUES (?, ?, ?, ?, 0, ?)").run(sha, path4.relative(cfg2.project, abs).split(path4.sep).join("/"), kind, origin, now());
    asset = db.prepare("SELECT * FROM asset WHERE id = ?").get(Number(r.lastInsertRowid));
    await thumbnailAssets(cfg2, db, [asset]);
  }
  return asset;
}
function placeGroup(db, ref, ax, ay) {
  const g = findGroup(db, ref);
  if (!g) throw new GroupError(`no bundle ${ref}`);
  for (const v of [ax, ay]) if (v != null && (typeof v !== "number" || !Number.isFinite(v))) throw new GroupError("position must be numbers");
  if (ax == null !== (ay == null)) throw new GroupError("give both ax and ay, or neither");
  db.prepare("UPDATE ref_group SET ax = ?, ay = ?, updated_at = ? WHERE id = ?").run(ax, ay, now(), g.id);
  return findGroup(db, g.id);
}
function resetGroupPlaces(db) {
  return Number(db.prepare("UPDATE ref_group SET ax = NULL, ay = NULL WHERE ax IS NOT NULL OR ay IS NOT NULL").run().changes);
}
async function addMember(cfg2, db, ref, m) {
  const g = findGroup(db, ref);
  if (!g) throw new GroupError(`no bundle ${ref}`);
  const asset = await resolveAsset(cfg2, db, m, MEMBER_ORIGIN[g.kind]);
  const order = m.order ?? (db.prepare("SELECT ord FROM ref_group_member WHERE group_id = ? AND asset_id = ?").get(g.id, asset.id)?.ord ?? db.prepare("SELECT COALESCE(MAX(ord), -1) + 1 AS n FROM ref_group_member WHERE group_id = ?").get(g.id).n);
  db.prepare(
    `INSERT INTO ref_group_member (group_id, asset_id, ord, label) VALUES (?, ?, ?, ?)
     ON CONFLICT (group_id, asset_id) DO UPDATE SET ord = excluded.ord, label = COALESCE(excluded.label, label)`
  ).run(g.id, asset.id, order, m.label ?? null);
  db.prepare("UPDATE ref_group SET updated_at = ? WHERE id = ?").run(now(), g.id);
  return groupMembers(db, g.id);
}
async function removeMember(cfg2, db, ref, m) {
  const g = findGroup(db, ref);
  if (!g) throw new GroupError(`no bundle ${ref}`);
  let assetId = m.asset_id;
  if (assetId == null && m.path) {
    const abs = path4.resolve(cfg2.project, m.path);
    const sha = fs3.existsSync(abs) ? await sha256File(abs) : null;
    const rel2 = path4.relative(cfg2.project, abs).split(path4.sep).join("/");
    const a = sha && db.prepare("SELECT id FROM asset WHERE sha256 = ?").get(sha) || db.prepare("SELECT id FROM asset WHERE path = ?").get(rel2);
    assetId = a?.id;
  }
  if (assetId == null) throw new GroupError("member not found");
  const r = db.prepare("DELETE FROM ref_group_member WHERE group_id = ? AND asset_id = ?").run(g.id, assetId);
  if (r.changes === 0) throw new GroupError("member not found");
  db.prepare("UPDATE ref_group SET updated_at = ? WHERE id = ?").run(now(), g.id);
  return groupMembers(db, g.id);
}

// packages/server/src/types.ts
var PROVIDERS = ["higgsfield", "comfyui", "local_script", "manual"];
var STAGES = ["ref_image", "video", "final"];
var ORIGINS = ["source_frame", "character_sheet", "crop", "generated", "hand_edit", "composite"];
var ROLES = [
  "base_frame",
  "character_ref",
  "crop_ref",
  "mask",
  "first_frame",
  "last_frame",
  "motion_ref",
  "style_ref"
];

// packages/server/src/ingest.ts
var SidecarError = class extends Error {
};
var INHERITS_PARENT = ["crop", "hand_edit", "composite"];
function fail(msg) {
  throw new SidecarError(msg);
}
function validateSidecar(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("sidecar must be a JSON object");
  const s = raw;
  if (!PROVIDERS.includes(s.provider)) fail(`provider must be one of ${PROVIDERS.join(", ")}`);
  if (s.stage != null && !STAGES.includes(s.stage)) fail(`stage must be one of ${STAGES.join(", ")}`);
  if (!Array.isArray(s.outputs) || s.outputs.length === 0) fail("outputs must be a non-empty array");
  s.outputs.forEach((o, i) => {
    if (!o || typeof o.path !== "string") fail(`outputs[${i}].path is required`);
  });
  if (s.inputs != null && !Array.isArray(s.inputs)) fail("inputs must be an array");
  (s.inputs ?? []).forEach((v, i) => {
    const inp = v;
    if (!inp || typeof inp !== "object") fail(`inputs[${i}] must be an object`);
    if (!inp.path && !inp.sha256 && !inp.media_id && !inp.group) fail(`inputs[${i}] needs path, sha256, media_id or group`);
    if (inp.group != null && typeof inp.group !== "string" && typeof inp.group !== "number") fail(`inputs[${i}].group must be a bundle name`);
    if (!(inp.group != null && inp.role == null) && !ROLES.includes(inp.role)) fail(`inputs[${i}].role must be one of ${ROLES.join(", ")}`);
    if (inp.origin != null && !ORIGINS.includes(inp.origin)) fail(`inputs[${i}].origin must be one of ${ORIGINS.join(", ")}`);
  });
  if (s.settings != null && (typeof s.settings !== "object" || Array.isArray(s.settings))) fail("settings must be an object");
  if (s.cost != null && typeof s.cost.amount !== "number") fail("cost.amount must be a number");
  return s;
}
function rel(cfg2, abs) {
  return path5.relative(cfg2.project, abs).split(path5.sep).join("/");
}
function getAsset(db, where, value) {
  return db.prepare(`SELECT * FROM asset WHERE ${where} = ?`).get(value);
}
function insertAsset(ctx, a) {
  const r = ctx.db.prepare(
    `INSERT INTO asset (sha256, media_id, path, kind, origin, depth, parent_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(a.sha256, a.media_id, a.path, a.kind, a.origin, a.depth, a.parent_id, now());
  const row = getAsset(ctx.db, "id", Number(r.lastInsertRowid));
  ctx.fresh.push(row);
  return row;
}
async function hashExisting(cfg2, p, what) {
  const abs = path5.resolve(cfg2.project, p);
  if (!fs4.existsSync(abs) || !fs4.statSync(abs).isFile()) fail(`${what}: file not found: ${p}`);
  const kind = kindOf(abs);
  if (!kind) fail(`${what}: not an image or video: ${p}`);
  return { abs, kind, sha: await sha256File(abs) };
}
function sourceAsset(ctx, p, origin, parent, mediaId) {
  const { abs, kind, sha } = ctx.hashed.get(p);
  const existing = getAsset(ctx.db, "sha256", sha);
  if (existing) {
    if (mediaId && !existing.media_id) ctx.db.prepare("UPDATE asset SET media_id = ? WHERE id = ?").run(mediaId, existing.id);
    return existing;
  }
  let depth = 0;
  if (INHERITS_PARENT.includes(origin) && parent) depth = parent.depth;
  else if (origin === "generated") depth = 1;
  return insertAsset(ctx, {
    sha256: sha,
    media_id: mediaId,
    path: rel(ctx.cfg, abs),
    kind,
    origin,
    depth,
    parent_id: parent?.id ?? null
  });
}
function resolveInput(ctx, inp, i) {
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
  return insertAsset(ctx, {
    sha256: null,
    media_id: mediaId,
    path: null,
    kind: "image",
    origin: inp.origin ?? "source_frame",
    depth: 0,
    parent_id: null
  });
}
async function ingestSidecar(cfg2, db, raw, sidecarName) {
  const s = validateSidecar(raw);
  if (s.job_id) {
    const dup = db.prepare("SELECT id FROM run WHERE provider = ? AND job_id = ?").get(s.provider, s.job_id);
    if (dup) return { runId: dup.id, duplicate: true };
  }
  const ctx = { cfg: cfg2, db, fresh: [], hashed: /* @__PURE__ */ new Map() };
  for (const [i, inp] of (s.inputs ?? []).entries()) {
    if (inp.path) ctx.hashed.set(inp.path, await hashExisting(cfg2, inp.path, `inputs[${i}]`));
    if (inp.path && inp.parent) ctx.hashed.set(inp.parent, await hashExisting(cfg2, inp.parent, `inputs[${i}].parent`));
  }
  const outputs = [];
  for (const [i, o] of s.outputs.entries()) outputs.push(await hashExisting(cfg2, o.path, `outputs[${i}]`));
  db.exec("BEGIN");
  let runId;
  try {
    const rows = [];
    const usedGroups = [];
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
    const outDepth = rows.reduce((m, r2) => Math.max(m, r2.asset.depth), 0) + 1;
    if (s.cut) s.cut = resolveCut(db, s.cut);
    if (s.cut) db.prepare("INSERT OR IGNORE INTO cut (id, created_at) VALUES (?, ?)").run(s.cut, now());
    const seed = s.settings?.seed;
    const r = db.prepare(
      `INSERT INTO run (provider, model, prompt, negative, settings, seed, cost, cost_unit, job_id, cut, stage,
                          started_at, finished_at, status, note, created_by, sidecar, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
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
      now()
    );
    runId = Number(r.lastInsertRowid);
    const insIn = db.prepare("INSERT INTO run_input (run_id, asset_id, role, ord, mention, group_id) VALUES (?, ?, ?, ?, ?, ?)");
    rows.forEach((r2, i) => insIn.run(runId, r2.asset.id, r2.role, i, r2.mention, r2.group_id));
    const insGroup = db.prepare("INSERT INTO run_group (run_id, group_id, ord, mention) VALUES (?, ?, ?, ?)");
    usedGroups.forEach((g, i) => insGroup.run(runId, g.group_id, i, g.mention));
    const lastTake = s.cut ? db.prepare("SELECT COALESCE(MAX(ro.take_no), 0) AS n FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = ?").get(s.cut).n : null;
    const insOut = db.prepare("INSERT INTO run_output (run_id, asset_id, idx, take_no) VALUES (?, ?, ?, ?)");
    outputs.forEach((o, i) => {
      const asset = getAsset(db, "sha256", o.sha) ?? insertAsset(ctx, {
        sha256: o.sha,
        media_id: null,
        path: rel(cfg2, o.abs),
        kind: o.kind,
        origin: "generated",
        depth: outDepth,
        parent_id: null
      });
      insOut.run(runId, asset.id, i, lastTake == null ? null : lastTake + i + 1);
    });
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  await thumbnailAssets(cfg2, db, ctx.fresh);
  return { runId, duplicate: false };
}
async function thumbnailAssets(cfg2, db, assets) {
  const { thumbs } = dataPaths(cfg2);
  const upd = db.prepare("UPDATE asset SET thumb = ?, width = ?, height = ?, duration_sec = ? WHERE id = ?");
  for (const a of assets) {
    if (!a.path || !a.sha256) continue;
    const t = await makeThumb(path5.resolve(cfg2.project, a.path), a.kind, a.sha256, thumbs);
    upd.run(t.thumb, t.width, t.height, t.duration_sec, a.id);
  }
}
async function backfillDurations(cfg2, db) {
  const rows = db.prepare("SELECT id, path FROM asset WHERE kind = 'video' AND path IS NOT NULL AND duration_sec IS NULL").all();
  const upd = db.prepare("UPDATE asset SET duration_sec = ? WHERE id = ?");
  for (const r of rows) {
    const d = await videoDuration(path5.resolve(cfg2.project, r.path));
    if (d != null) upd.run(d, r.id);
  }
}
function uniqueTarget(dir, name) {
  fs4.mkdirSync(dir, { recursive: true });
  let target = path5.join(dir, name);
  if (fs4.existsSync(target)) {
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    target = path5.join(dir, `${stamp}_${name}`);
  }
  return target;
}
async function ingestFile(cfg2, db, inboxFile) {
  const p = dataPaths(cfg2);
  const name = path5.basename(inboxFile);
  const claimDir = path5.join(p.inbox, ".claimed");
  fs4.mkdirSync(claimDir, { recursive: true });
  const file = path5.join(claimDir, `${process.pid}-${Date.now()}-${name}`);
  try {
    fs4.renameSync(inboxFile, file);
  } catch {
    return null;
  }
  return ingestClaimed(cfg2, db, file, name);
}
async function ingestClaimed(cfg2, db, file, name) {
  const p = dataPaths(cfg2);
  try {
    const raw = JSON.parse(fs4.readFileSync(file, "utf8"));
    const r = await ingestSidecar(cfg2, db, raw, name);
    fs4.renameSync(file, uniqueTarget(p.processed, name));
    return { file: name, ok: true, ...r };
  } catch (e) {
    const msg = e instanceof SyntaxError ? `invalid JSON: ${e.message}` : e.message;
    const target = uniqueTarget(p.failed, name);
    fs4.renameSync(file, target);
    fs4.writeFileSync(`${target}.error.txt`, `${msg}
`);
    return { file: name, ok: false, error: msg };
  }
}
var SETTLE_MS = 500;
async function scanInbox(cfg2, db) {
  const { inbox } = dataPaths(cfg2);
  fs4.mkdirSync(inbox, { recursive: true });
  const results = [];
  const files = fs4.readdirSync(inbox, { withFileTypes: true }).filter((d) => d.isFile() && d.name.toLowerCase().endsWith(".json")).map((d) => path5.join(inbox, d.name)).filter((f) => Date.now() - fs4.statSync(f).mtimeMs >= SETTLE_MS).sort();
  for (const f of files) {
    const r = await ingestFile(cfg2, db, f);
    if (!r) continue;
    console.error(r.ok ? `[shotlog] ingested ${r.file} -> run ${r.runId}${r.duplicate ? " (duplicate job_id, skipped)" : ""}` : `[shotlog] FAILED ${r.file}: ${r.error}`);
    results.push(r);
  }
  return results;
}
function watchInbox(cfg2, db, intervalMs = 1500, onChange) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const r = await scanInbox(cfg2, db);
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

// packages/server/src/registry.ts
import fs5 from "node:fs";
import os from "node:os";
import path6 from "node:path";
var registryFile = () => process.env.SHOTLOG_REGISTRY ?? path6.join(os.homedir(), ".shotlog", "projects.json");
function readRegistry() {
  try {
    const j = JSON.parse(fs5.readFileSync(registryFile(), "utf8"));
    return j.projects ?? {};
  } catch {
    return {};
  }
}

// packages/server/src/hub.ts
var norm = (p) => path7.resolve(p).replaceAll("\\", "/");
var same = (a, b) => norm(a).toLowerCase() === norm(b).toLowerCase();
var Hub = class {
  constructor(host, port) {
    this.host = host;
    this.port = port;
  }
  host;
  port;
  list = [];
  open = /* @__PURE__ */ new Map();
  /** Project shown when a request names none (the one the viewer was started for). */
  defaultKey = "";
  /** Registered projects whose folder still exists, plus folders added this session. */
  projects() {
    for (const [name, folder] of Object.entries(readRegistry())) {
      if (!fs6.existsSync(folder) || this.list.some((p) => same(p.folder, folder))) continue;
      this.list.push({ key: this.freeKey(name), name, folder: norm(folder) });
    }
    return this.list.filter((p) => fs6.existsSync(p.folder));
  }
  /** Add a project folder (idempotent); returns its entry. */
  add(folder) {
    const root = path7.resolve(folder);
    if (!fs6.existsSync(root) || !fs6.statSync(root).isDirectory()) throw new Error(`folder does not exist: ${root}`);
    this.projects();
    const known = this.list.find((p2) => same(p2.folder, root));
    if (known) return known;
    const name = path7.basename(root);
    const p = { key: this.freeKey(name), name, folder: norm(root) };
    this.list.push(p);
    return p;
  }
  find(key) {
    const all = this.projects();
    const k = key ?? this.defaultKey;
    return all.find((p) => p.key === k) ?? all.find((p) => p.name.toLowerCase() === k.toLowerCase());
  }
  /** Open (once) the database of a project and start watching its inbox. */
  ctx(key) {
    const p = this.find(key);
    if (!p) return void 0;
    const hit = this.open.get(p.key);
    if (hit) return hit;
    const cfg2 = { project: path7.resolve(p.folder), dataDir: path7.join(path7.resolve(p.folder), ".shotlog"), host: this.host, port: this.port };
    const paths = dataPaths(cfg2);
    for (const d of [paths.thumbs, paths.inbox, paths.processed, paths.failed]) fs6.mkdirSync(d, { recursive: true });
    const db = openDb(paths.db);
    void backfillDurations(cfg2, db);
    const stop = watchInbox(cfg2, db);
    const c = { ...p, cfg: cfg2, db, stop };
    this.open.set(p.key, c);
    return c;
  }
  close() {
    for (const c of this.open.values()) {
      c.stop();
      c.db.close();
    }
    this.open.clear();
  }
  freeKey(name) {
    const base = name.trim().replace(/[\\/?#%&"<>\s]+/g, "_") || "project";
    let k = base;
    for (let i = 2; this.list.some((p) => p.key === k); i++) k = `${base}-${i}`;
    return k;
  }
};

// packages/server/src/server.ts
import fs8 from "node:fs";
import http from "node:http";
import path9 from "node:path";
import { fileURLToPath } from "node:url";

// packages/server/src/inspect.ts
import fs7 from "node:fs";
import path8 from "node:path";
async function checkInputs(cfg2, db, paths) {
  const out = [];
  for (const p of paths) {
    const abs = path8.resolve(cfg2.project, p);
    const base = { path: p, exists: false, known: false, depth: null, origin: null, asset_id: null, producedBy: null, takes: [], warning: null };
    if (!fs7.existsSync(abs) || !fs7.statSync(abs).isFile() || !kindOf(abs)) {
      out.push({ ...base, warning: fs7.existsSync(abs) ? "not an image or video" : "file not found" });
      continue;
    }
    const sha = await sha256File(abs);
    const a = db.prepare("SELECT * FROM asset WHERE sha256 = ?").get(sha);
    if (!a) {
      out.push({ ...base, exists: true, depth: 0, origin: null });
      continue;
    }
    const produced = db.prepare("SELECT MIN(run_id) AS r FROM run_output WHERE asset_id = ?").get(a.id);
    const takes = db.prepare(
      "SELECT r.cut, ro.take_no FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE ro.asset_id = ? AND ro.take_no IS NOT NULL ORDER BY r.cut, ro.take_no"
    ).all(a.id);
    out.push({
      ...base,
      exists: true,
      known: true,
      depth: a.depth,
      origin: a.origin,
      asset_id: a.id,
      producedBy: produced.r,
      takes: takes.map((t) => ({ ...t })),
      warning: a.depth >= 1 ? `generated image (depth ${a.depth}): using it as a ref_image input is a re-feed` : null
    });
  }
  return out;
}

// packages/server/src/diff.ts
function tokenize(s) {
  return s.match(/\s+|[\p{L}\p{N}_@'-]+|[^\s\p{L}\p{N}_@'-]/gu) ?? [];
}
function diffWords(a, b) {
  const x = tokenize(a ?? "");
  const y = tokenize(b ?? "");
  const n = x.length;
  const m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i2 = n - 1; i2 >= 0; i2--)
    for (let j2 = m - 1; j2 >= 0; j2--)
      L[i2][j2] = x[i2] === y[j2] ? L[i2 + 1][j2 + 1] + 1 : Math.max(L[i2 + 1][j2], L[i2][j2 + 1]);
  const ops = [];
  const push = (op, text) => {
    const last = ops[ops.length - 1];
    if (last && last.op === op) last.text += text;
    else ops.push({ op, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      push("same", x[i]);
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) push("del", x[i++]);
    else push("add", y[j++]);
  }
  while (i < n) push("del", x[i++]);
  while (j < m) push("add", y[j++]);
  return ops;
}
function diffSettings(a = {}, b = {}) {
  const keys = [.../* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  const out = [];
  for (const key of keys) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) out.push({ key, a: a[key], b: b[key] });
  }
  return out;
}

// packages/server/src/prompt.ts
var REF = /@([\p{L}\p{N}_][\p{L}\p{N}_-]*)/gu;
var SENTENCE = /(?<!\d)[.!?。]+(?!\d)\s*|\n+\s*/gu;
var CLAUSE = /[,，;、]\s*/gu;
function splitKeep(s, re) {
  const out = [];
  let last = 0;
  for (const m of s.matchAll(re)) {
    const end = m.index + m[0].length;
    if (end > last) out.push(s.slice(last, end));
    last = end;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
function tokenizeRefs(s) {
  const out = [];
  let last = 0;
  for (const m of s.matchAll(REF)) {
    if (m.index > last) out.push({ type: "text", text: s.slice(last, m.index) });
    out.push({ type: "ref", text: m[0], name: m[1] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ type: "text", text: s.slice(last) });
  return out;
}
function promptParts(prompt) {
  const p = prompt ?? "";
  const sentences = splitKeep(p, SENTENCE).map((text) => ({
    text,
    clauses: splitKeep(text, CLAUSE).map((c) => ({ text: c, tokens: tokenizeRefs(c) }))
  }));
  const refs = [...new Set([...p.matchAll(REF)].map((m) => m[1]))];
  return { sentences, refs };
}

// packages/server/src/query.ts
function producedByMap(db) {
  const m = /* @__PURE__ */ new Map();
  const rows = db.prepare(
    `SELECT o.asset_id, o.run_id, o.take_no, r.cut,
              COALESCE((SELECT ra.cut FROM run_assign ra WHERE ra.run_id = r.id), r.cut) AS shown_in
       FROM run_output o JOIN run r ON r.id = o.run_id
       WHERE o.run_id = (SELECT MIN(run_id) FROM run_output WHERE asset_id = o.asset_id)`
  ).all();
  for (const r of rows) if (!m.has(r.asset_id)) m.set(r.asset_id, { run_id: r.run_id, cut: r.cut, take_no: r.take_no, shown_in: r.shown_in });
  return m;
}
function assetView(a, producedBy) {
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
    producedTake: p ? { cut: p.cut, take_no: p.take_no, shown_in: p.shown_in } : null
  };
}
var PUT = "COALESCE((SELECT ra.cut FROM run_assign ra WHERE ra.run_id = r.id), r.cut)";
var EFF = `COALESCE((SELECT h.cut FROM temp.cut_home h WHERE h.id = ${PUT}), ${PUT})`;
function listRuns(db, f = {}) {
  const where = [];
  const args = [];
  if (f.cut) {
    refreshHomes(db);
    where.push(`${EFF} = ?`);
    args.push(f.cut);
  }
  for (const k of ["model", "provider", "stage"]) {
    if (f[k]) {
      where.push(`${k} = ?`);
      args.push(f[k]);
    }
  }
  let sql = `SELECT * FROM run r ${where.length ? "WHERE " + where.join(" AND ") : ""}
             ORDER BY COALESCE(started_at, created_at) DESC, id DESC`;
  if (f.limit) {
    sql += " LIMIT ?";
    args.push(f.limit);
  }
  const runs = db.prepare(sql).all(...args);
  return attach(db, runs);
}
function getRun(db, id) {
  const r = db.prepare("SELECT * FROM run WHERE id = ?").get(id);
  return r ? attach(db, [r])[0] : null;
}
function attach(db, runs) {
  if (!runs.length) return [];
  const ids = runs.map((r) => r.id);
  const ph = ids.map(() => "?").join(",");
  const producedBy = producedByMap(db);
  const ins = db.prepare(
    `SELECT ri.run_id, ri.role, ri.ord, ri.mention, ri.group_id, a.* FROM run_input ri JOIN asset a ON a.id = ri.asset_id
       WHERE ri.run_id IN (${ph}) ORDER BY ri.ord`
  ).all(...ids);
  const grps = db.prepare(
    `SELECT rg.run_id, rg.mention, g.id, g.name, g.kind FROM run_group rg JOIN ref_group g ON g.id = rg.group_id
       WHERE rg.run_id IN (${ph}) ORDER BY rg.ord`
  ).all(...ids);
  const outs = db.prepare(
    `SELECT ro.run_id, ro.idx, ro.take_no, a.* FROM run_output ro JOIN asset a ON a.id = ro.asset_id
       WHERE ro.run_id IN (${ph}) ORDER BY ro.idx`
  ).all(...ids);
  return runs.map((r) => {
    const inputs = ins.filter((i) => i.run_id === r.id).map((i) => ({ ...assetView(i, producedBy), role: i.role, order: i.ord, mention: i.mention, group_id: i.group_id }));
    const groups = grps.filter((g) => g.run_id === r.id).map(({ id, name, kind, mention }) => ({ id, name, kind, mention }));
    const outputs = outs.filter((o) => o.run_id === r.id).map((o) => ({ ...assetView(o, producedBy), index: o.idx, take_no: o.take_no }));
    const maxInputDepth = inputs.reduce((m, a) => Math.max(m, a.depth), 0);
    return {
      ...r,
      settings: r.settings ? JSON.parse(r.settings) : null,
      promptParts: promptParts(r.prompt),
      inputs,
      groups,
      outputs,
      maxInputDepth,
      refeed: r.stage === "ref_image" && maxInputDepth >= 1
    };
  });
}
function getAsset2(db, id) {
  return db.prepare("SELECT * FROM asset WHERE id = ?").get(id) ?? null;
}
function setNote(db, runId, note) {
  return db.prepare("UPDATE run SET note = ? WHERE id = ?").run(note, runId).changes > 0;
}
function addPin(db, p) {
  if (!getAsset2(db, p.asset_id)) throw new Error(`unknown asset ${p.asset_id}`);
  db.prepare("INSERT OR IGNORE INTO cut (id, created_at) VALUES (?, ?)").run(p.cut, now());
  const r = db.prepare("INSERT INTO pin (cut, stage, asset_id, pinned_at, reason) VALUES (?, ?, ?, ?, ?)").run(p.cut, p.stage, p.asset_id, now(), p.reason ?? null);
  return db.prepare("SELECT * FROM pin WHERE id = ?").get(Number(r.lastInsertRowid));
}
function listPins(db, opts = {}) {
  const args = [];
  const cutWhere = opts.cut ? "WHERE cut = ?" : "";
  if (opts.cut) args.push(opts.cut);
  if (opts.history) return db.prepare(`SELECT * FROM pin ${cutWhere} ORDER BY pinned_at DESC, id DESC`).all(...args);
  return db.prepare(
    `SELECT p.* FROM pin p
       WHERE p.id = (SELECT p2.id FROM pin p2 WHERE p2.cut = p.cut AND p2.stage = p.stage ORDER BY p2.pinned_at DESC, p2.id DESC LIMIT 1)
       ${opts.cut ? "AND p.cut = ?" : ""}
       ORDER BY p.cut, p.stage`
  ).all(...args);
}
function compareRuns(db, a, b) {
  const ra = getRun(db, a);
  const rb = getRun(db, b);
  if (!ra || !rb) return null;
  const pick = (r) => ({ provider: r.provider, model: r.model, seed: r.seed, stage: r.stage, cost: r.cost });
  return {
    a,
    b,
    prompt: diffWords(ra.prompt ?? "", rb.prompt ?? ""),
    negative: diffWords(ra.negative ?? "", rb.negative ?? ""),
    fields: diffSettings(pick(ra), pick(rb)),
    settings: diffSettings(ra.settings ?? {}, rb.settings ?? {})
  };
}
function naturalCompare(a, b) {
  return a.localeCompare(b, void 0, { numeric: true, sensitivity: "base" });
}
function videoOrder(db) {
  const out = new Set(db.prepare("SELECT id FROM cut WHERE removed_at IS NOT NULL").all().map((c) => c.id));
  const ids = cutMap(db).main.filter((id) => !out.has(id));
  const set = db.prepare("UPDATE cut SET pos = ? WHERE id = ?");
  ids.forEach((id, i) => set.run((i + 1) * 10, id));
  return ids;
}
function setScene(db, cuts, scene, name) {
  const map = cutMap(db);
  const ids = cuts.map((c) => resolveCut(db, c, map));
  for (const [i, id] of ids.entries()) if (!map.main.includes(id)) throw new ValidationError(`no cut ${cuts[i]} in the video`);
  const no = scene == null ? null : sceneNo(scene);
  if (no && no.length > 12) throw new ValidationError("scene number is too long");
  db.exec("BEGIN");
  try {
    const set = db.prepare("UPDATE cut SET scene = ? WHERE id = ?");
    for (const id of ids) set.run(no, id);
    if (name !== void 0 && no) db.prepare("INSERT INTO scene (no, name) VALUES (?, ?) ON CONFLICT (no) DO UPDATE SET name = excluded.name").run(no, name?.trim() ?? "");
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return { cuts: ids, scene: no };
}
function linkRecord(db, record, to) {
  if (!db.prepare("SELECT 1 FROM cut WHERE id = ?").get(record)) throw new ValidationError(`no record ${record}`);
  if (to === "auto") return void db.prepare("DELETE FROM cut_link WHERE id = ?").run(record);
  let home = null;
  if (to.cut != null) {
    const map = cutMap(db);
    home = resolveCut(db, to.cut, map);
    home = map.home.get(home)?.cut ?? home;
    if (!map.main.includes(home)) throw new ValidationError(`no cut ${to.cut} in the video`);
    if (home === record) throw new ValidationError("a cut cannot be attached to itself");
  }
  db.prepare("INSERT INTO cut_link (id, home, created_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET home = excluded.home").run(record, home, now());
}
function insertCut(db, after, title) {
  db.exec("BEGIN");
  try {
    const order = videoOrder(db);
    const i = after == null ? -1 : order.indexOf(after);
    if (after != null && i < 0) throw new ValidationError(`no cut ${after} in the video`);
    const base = (after ?? order[0]?.replace(/\d+[\s_.-]?[a-z]*$/i, (d) => "0".repeat(/^\d+/.exec(d)[0].length)) ?? "cut_000").replace(/[\s_.-]?[a-z]+$/i, "");
    const taken = new Set(db.prepare("SELECT id FROM cut").all().map((c) => c.id.toLowerCase()));
    let id = "";
    for (let n = 0; !id || /\dv$/.test(id) || taken.has(id.toLowerCase()); n++) id = base + letters(n);
    const prev = i < 0 ? 0 : (i + 1) * 10;
    const next = i + 1 < order.length ? (i + 2) * 10 : prev + 20;
    const scene = cutMap(db).scenes.get(after ?? order[0] ?? "")?.no || null;
    db.prepare("INSERT INTO cut (id, title, created_at, pos, scene) VALUES (?, ?, ?, ?, ?)").run(id, title ?? null, (/* @__PURE__ */ new Date()).toISOString(), (prev + next) / 2, scene);
    db.exec("COMMIT");
    return id;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
function letters(n) {
  let s = "";
  n += 1;
  while (n > 0) {
    n -= 1;
    s = String.fromCharCode(97 + n % 26) + s;
    n = Math.floor(n / 26);
  }
  return s;
}
function moveCut(db, cut, after) {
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
function blockCut(db, cut, blocked = true) {
  const r = db.prepare("UPDATE cut SET blocked_at = ? WHERE id = ?").run(blocked ? (/* @__PURE__ */ new Date()).toISOString() : null, cut);
  if (!Number(r.changes)) throw new ValidationError(`no cut ${cut}`);
}
function removeCut(db, cut, removed = true) {
  if (removed) {
    const used = db.prepare(
      `SELECT (SELECT COUNT(*) FROM run r WHERE r.cut = :c OR EXISTS (SELECT 1 FROM run_assign ra WHERE ra.run_id = r.id AND ra.cut = :c))
              + (SELECT COUNT(*) FROM pin WHERE cut = :c) + (SELECT COUNT(*) FROM conti WHERE cut = :c) AS n`
    ).get({ c: cut });
    if (!used.n && db.prepare("DELETE FROM cut WHERE id = ?").run(cut).changes) return;
  }
  const r = db.prepare("UPDATE cut SET removed_at = ? WHERE id = ?").run(removed ? (/* @__PURE__ */ new Date()).toISOString() : null, cut);
  if (!Number(r.changes)) throw new ValidationError(`no cut ${cut}`);
  if (!removed) videoOrder(db);
}
function currentPins(db, map) {
  const best = /* @__PURE__ */ new Map();
  for (const p of listPins(db)) {
    const home = map.home.get(p.cut)?.cut ?? p.cut;
    const k = `${home}|${p.stage}`;
    const b = best.get(k);
    if (!b || p.pinned_at > b.pinned_at) best.set(k, { ...p, home });
  }
  return [...best.values()];
}
function takesFromRuns(db, cut, runs) {
  const map = cutMap(db);
  const pins = currentPins(db, map);
  const rowid = db.prepare("SELECT rowid AS n FROM cut WHERE id = ?");
  const recordBox = (name) => {
    const h = map.home.get(name);
    if (!h?.label) return null;
    return { id: -rowid.get(name).n, label: h.label, color: null, collapsed: false, record: name };
  };
  const assign = db.prepare("SELECT cut, reason, confidence FROM run_assign WHERE run_id = ?");
  const grp = db.prepare(
    "SELECT g.id, g.label, g.color, g.collapsed FROM take_group_member m JOIN take_group g ON g.id = m.group_id WHERE m.run_id = ? AND m.idx = ?"
  );
  const out = [];
  for (const r of runs) {
    const own = r.cut ?? cut;
    const a = assign.get(r.id);
    const put = a?.cut ?? own;
    const shown = map.home.get(put)?.cut ?? put;
    for (const o of r.outputs) {
      if (o.take_no == null) continue;
      const { index, take_no, ...asset } = o;
      const g = grp.get(r.id, index);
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
        group: g ? { id: g.id, label: g.label, color: g.color, collapsed: !!g.collapsed } : recordBox(put)
      });
    }
  }
  const t = (x) => x.started_at ?? x.created_at;
  return out.sort((a, b) => a.cut === b.cut ? a.take_no - b.take_no : t(a) < t(b) ? -1 : t(a) > t(b) ? 1 : a.run_id - b.run_id);
}
function listTakes(db, cut) {
  return takesFromRuns(db, cut, listRuns(db, { cut }));
}
function getTake(db, cut, takeNo) {
  const row = db.prepare("SELECT ro.run_id FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = ? AND ro.take_no = ?").get(cut, takeNo);
  if (!row) return null;
  const run2 = getRun(db, row.run_id);
  return takesFromRuns(db, cut, [run2]).find((t) => t.take_no === takeNo) ?? null;
}
function fixedRun(db, assetId) {
  const r = db.prepare(`SELECT r.prompt, r.note FROM run_output o JOIN run r ON r.id = o.run_id WHERE o.asset_id = ? ORDER BY (r.prompt IS NULL OR r.prompt = ''), o.run_id LIMIT 1`).get(assetId);
  return { prompt: r?.prompt ?? null, run_note: r?.note ?? null };
}
function getConti(db, cut) {
  return db.prepare("SELECT dialogue, note, updated_at FROM conti WHERE cut = ?").get(cut) ?? null;
}
function setConti(db, cut, patch) {
  const id = String(cut ?? "").trim();
  if (!id) throw new ValidationError("cut is required");
  const cur = getConti(db, id);
  const pick = (v, old) => v === void 0 ? old ?? null : v?.trim() ? v : null;
  const dialogue = pick(patch.dialogue, cur?.dialogue);
  const note = pick(patch.note, cur?.note);
  if (dialogue == null && note == null) db.prepare("DELETE FROM conti WHERE cut = ?").run(id);
  else
    db.prepare(
      "INSERT INTO conti (cut, dialogue, note, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (cut) DO UPDATE SET dialogue = excluded.dialogue, note = excluded.note, updated_at = excluded.updated_at"
    ).run(id, dialogue, note, (/* @__PURE__ */ new Date()).toISOString());
  return getConti(db, id);
}
function takeNoOf(db, cut, assetId) {
  const r = db.prepare(
    "SELECT MIN(ro.take_no) AS n FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = ? AND ro.asset_id = ?"
  ).get(cut, assetId);
  return r.n;
}
function coverOf(db, cut, fixed) {
  const f = fixed.final ?? fixed.video ?? Object.values(fixed).sort((a, b) => a.pinned_at < b.pinned_at ? 1 : -1)[0];
  if (f) return { cut: f.cut, take_no: f.take_no, asset_id: f.asset_id, kind: f.kind ?? "image", width: f.width, height: f.height, fixed: true };
  const r = db.prepare(
    `SELECT r.cut, ro.take_no, a.id, a.kind, a.width, a.height FROM run_output ro JOIN run r ON r.id = ro.run_id JOIN asset a ON a.id = ro.asset_id
       WHERE ${EFF} = ? ORDER BY COALESCE(r.started_at, r.created_at) DESC, r.id DESC, ro.idx DESC LIMIT 1`
  ).get(cut);
  return r ? { cut: r.cut, take_no: r.take_no, asset_id: r.id, kind: r.kind, width: r.width, height: r.height, fixed: false } : null;
}
function listCuts(db) {
  const map = refreshHomes(db);
  const at = new Map(map.main.map((id, i) => [id, i]));
  const cuts = db.prepare(
    `SELECT c.id, c.title, c.created_at, c.pos, c.removed_at, c.blocked_at,
              (SELECT COUNT(*) FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE ${EFF} = c.id) AS takes,
              (SELECT COUNT(*) FROM run r WHERE ${EFF} = c.id) AS attempts,
              (SELECT MAX(ro.take_no) FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = c.id) AS last_take,
              (SELECT COUNT(*) FROM run r WHERE r.cut = c.id) AS recorded,
              (SELECT COUNT(*) FROM pin p WHERE p.cut = c.id) AS pinned
       FROM cut c`
  ).all();
  const pins = currentPins(db, map);
  const sceneNames = /* @__PURE__ */ new Map();
  for (const s of map.scenes.values()) if (s.name && !sceneNames.has(s.no)) sceneNames.set(s.no, s.name);
  for (const s of db.prepare("SELECT no, name FROM scene").all()) sceneNames.set(s.no, s.name ?? "");
  const sceneOf = (cut) => {
    const no = map.scenes.get(cut)?.no;
    return no ? { no, name: sceneNames.get(no) || null } : null;
  };
  const aliases = (cut) => [...map.home].filter(([, h]) => h.cut === cut && h.label === "").map(([id]) => id);
  return cuts.filter((c) => !map.home.has(c.id)).filter((c) => !(c.recorded > 0 && c.attempts === 0 && c.pinned === 0)).map(({ recorded: _r, pinned: _p, removed_at, blocked_at, ...c }) => ({ ...c, removed: removed_at != null, blocked: blocked_at != null })).sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity) || naturalCompare(a.id, b.id)).map((c) => {
    const fixed = {};
    let latest = null;
    for (const p of pins.filter((p2) => p2.home === c.id)) {
      const a = getAsset2(db, p.asset_id);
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
        ...fixedRun(db, p.asset_id)
      };
      fixed[p.stage] = f;
      if (!latest || f.pinned_at > latest.pinned_at) latest = f;
    }
    const main = at.has(c.id);
    return {
      ...c,
      label: main ? cutNameLabel(map.names.get(c.id)) : c.id,
      main,
      scene: main ? sceneOf(c.id) : null,
      records: [...map.home].filter(([, h]) => h.cut === c.id).map(([id]) => id),
      cover: coverOf(db, c.id, fixed),
      fixed,
      fixedTake: latest,
      conti: getConti(db, c.id) ?? aliases(c.id).map((id) => getConti(db, id)).find(Boolean) ?? null,
      ...cutDuration(db, c.id, fixed.video?.asset_id ?? null)
    };
  }).map((c, i, all) => {
    const start_sec = all.slice(0, i).reduce((s, x) => s + (x.duration_sec ?? 0), 0);
    return { ...c, start_sec: Math.round(start_sec * 1e3) / 1e3 };
  });
}
function listRecords(db, cuts = listCuts(db)) {
  const map = cutMap(db);
  const places = new Map(db.prepare("SELECT key, ax, ay FROM node_place").all().map((p) => [p.key, p]));
  const nodes = /* @__PURE__ */ new Map();
  for (const c of cuts) {
    if (c.main && !c.removed || !c.cover) continue;
    const n = map.names.get(c.id);
    const version = /^(.+?)[\s_.-]*v\d+$/i.exec(c.id)?.[1];
    const family = c.removed || map.detached.has(c.id) ? c.id : n && n.series && n.series !== map.series ? `${n.series}_*` : version ? `${version}_v*` : c.id;
    nodes.set(family, [...nodes.get(family) ?? [], c]);
  }
  return [...nodes].map(([family, cs]) => {
    const key = cs.length > 1 ? family : cs[0].id;
    const decided = cs.filter((c) => c.cover.fixed).sort((a, b) => a.fixedTake.pinned_at < b.fixedTake.pinned_at ? 1 : -1)[0];
    const p = places.get(key);
    return {
      key,
      label: cs.length > 1 ? family.replace(/_(v?)\*$/, (_m, v) => v ? ` (\uBC84\uC804 ${cs.length}\uAC1C)` : ` (\uCEF7 ${cs.length}\uAC1C)`) : cs[0].id,
      cuts: cs.map((c) => c.id),
      takes: cs.reduce((s, c) => s + c.takes, 0),
      cover: (decided ?? cs[cs.length - 1]).cover,
      removed: cs[0].removed,
      ax: p?.ax ?? null,
      ay: p?.ay ?? null
    };
  });
}
function placeRecord(db, key, ax, ay) {
  if (ax == null || ay == null) return void db.prepare("DELETE FROM node_place WHERE key = ?").run(key);
  if (!key || !Number.isFinite(ax) || !Number.isFinite(ay)) throw new ValidationError("key, ax and ay are required");
  db.prepare("INSERT INTO node_place (key, ax, ay) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET ax = excluded.ax, ay = excluded.ay").run(key, ax, ay);
}
function resetRecordPlaces(db) {
  return Number(db.prepare("DELETE FROM node_place").run().changes);
}
function cutDuration(db, cut, fixedVideoAsset) {
  if (fixedVideoAsset != null) {
    const a = getAsset2(db, fixedVideoAsset);
    if (a?.duration_sec) {
      const prev = db.prepare(
        `SELECT a.duration_sec FROM pin p JOIN asset a ON a.id = p.asset_id
             WHERE p.cut = ? AND p.stage = 'video' AND p.asset_id != ? AND a.duration_sec IS NOT NULL
             ORDER BY p.pinned_at DESC, p.id DESC LIMIT 1`
      ).get(cut, fixedVideoAsset)?.duration_sec;
      return {
        duration_sec: a.duration_sec,
        duration_source: "fixed_video",
        prev_duration_sec: prev != null && Math.abs(prev - a.duration_sec) > 0.01 ? prev : null
      };
    }
  }
  const latest = db.prepare(
    `SELECT a.duration_sec, r.settings FROM run_output ro JOIN run r ON r.id = ro.run_id JOIN asset a ON a.id = ro.asset_id
       WHERE r.cut = ? AND a.kind = 'video' ORDER BY ro.take_no DESC LIMIT 1`
  ).get(cut);
  if (latest?.duration_sec) return { duration_sec: latest.duration_sec, duration_source: "latest_video", prev_duration_sec: null };
  const setting = latest?.settings ? Number(JSON.parse(latest.settings).duration) : NaN;
  if (Number.isFinite(setting) && setting > 0) return { duration_sec: setting, duration_source: "setting", prev_duration_sec: null };
  return { duration_sec: null, duration_source: null, prev_duration_sec: null };
}
function setFixed(db, cut, takeNo, opts = {}) {
  const t = getTake(db, cut, takeNo);
  if (!t) throw new Error(`no take ${takeNo} in cut ${cut}`);
  const stage = opts.stage ?? t.stage;
  if (!stage) throw new Error("this take has no stage; pass stage explicitly");
  const put = db.prepare("SELECT cut FROM run_assign WHERE run_id = ?").get(t.run_id);
  return addPin(db, { cut: put?.cut ?? cut, stage, asset_id: t.asset.id, reason: opts.reason });
}
function annotationView(r) {
  return { ...r, strokes: r.strokes ? JSON.parse(r.strokes) : null };
}
function listAnnotations(db, assetId) {
  return db.prepare("SELECT * FROM annotation WHERE asset_id = ? ORDER BY created_at, id").all(assetId).map(annotationView);
}
var ValidationError = class extends Error {
};
function validateStrokes(v) {
  if (!Array.isArray(v)) throw new ValidationError("strokes must be an array");
  return v.map((s, i) => {
    const st = s;
    if (!st || !Array.isArray(st.points) || st.points.length === 0) throw new ValidationError(`strokes[${i}].points must be a non-empty array`);
    for (const pt of st.points) {
      if (!Array.isArray(pt) || pt.length !== 2 || pt.some((n) => typeof n !== "number" || n < 0 || n > 1))
        throw new ValidationError(`strokes[${i}].points must be [x, y] pairs normalized to 0..1`);
    }
    const out = { points: st.points.map(([x, y]) => [x, y]) };
    if (st.color != null) out.color = String(st.color);
    if (st.width != null) {
      if (typeof st.width !== "number" || st.width <= 0) throw new ValidationError(`strokes[${i}].width must be a positive number`);
      out.width = st.width;
    }
    return out;
  });
}
function addAnnotation(db, a) {
  if (!getAsset2(db, a.asset_id)) throw new ValidationError(`unknown asset ${a.asset_id}`);
  const kind = a.kind ?? (a.strokes ? "markup" : "note");
  if (kind !== "note" && kind !== "markup") throw new ValidationError("kind must be note or markup");
  const author = a.author ?? "user";
  if (author !== "user" && author !== "claude") throw new ValidationError("author must be user or claude");
  const text = a.text == null || a.text === "" ? null : String(a.text);
  const strokes = a.strokes == null ? null : validateStrokes(a.strokes);
  if (kind === "note" && !text) throw new ValidationError("a note needs text");
  if (kind === "markup" && !strokes) throw new ValidationError("markup needs strokes");
  if (a.time_sec != null && (typeof a.time_sec !== "number" || a.time_sec < 0)) throw new ValidationError("time_sec must be >= 0");
  const r = db.prepare("INSERT INTO annotation (asset_id, kind, text, strokes, time_sec, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(a.asset_id, kind, text, strokes ? JSON.stringify(strokes) : null, a.time_sec ?? null, author, now());
  return annotationView(db.prepare("SELECT * FROM annotation WHERE id = ?").get(Number(r.lastInsertRowid)));
}
function deleteAnnotation(db, id) {
  return db.prepare("DELETE FROM annotation WHERE id = ?").run(id).changes > 0;
}
function assetSources(db, assetId, producedBy = producedByMap(db), depth = 4, seen = /* @__PURE__ */ new Set()) {
  if (depth <= 0 || seen.has(assetId)) return [];
  seen.add(assetId);
  const linked = db.prepare(`SELECT a.*, s.note FROM asset_source s JOIN asset a ON a.id = s.source_id WHERE s.asset_id = ? ORDER BY s.ord`).all(assetId);
  if (linked.length)
    return linked.map((a) => ({ asset: assetView(a, producedBy), role: a.note ?? "source", run_id: null, sources: assetSources(db, a.id, producedBy, depth - 1, seen) }));
  const p = producedBy.get(assetId);
  if (!p) {
    const parent = db.prepare(`SELECT p.* FROM asset a JOIN asset p ON p.id = a.parent_id WHERE a.id = ?`).get(assetId);
    return parent ? [{ asset: assetView(parent, producedBy), role: "parent", run_id: null, sources: assetSources(db, parent.id, producedBy, depth - 1, seen) }] : [];
  }
  const rows = db.prepare(`SELECT a.*, i.role FROM run_input i JOIN asset a ON a.id = i.asset_id WHERE i.run_id = ? ORDER BY i.rowid`).all(p.run_id);
  return rows.map((a) => ({
    asset: assetView(a, producedBy),
    role: a.role,
    run_id: p.run_id,
    sources: assetSources(db, a.id, producedBy, depth - 1, seen)
  }));
}
function groupView(db, g, usage = groupUsage(db), producedBy = producedByMap(db)) {
  const cover = db.prepare(
    `SELECT a.id, (SELECT MAX(p.pinned_at) FROM pin p WHERE p.asset_id = a.id
                       AND p.id = (SELECT p2.id FROM pin p2 WHERE p2.cut = p.cut AND p2.stage = p.stage ORDER BY p2.pinned_at DESC, p2.id DESC LIMIT 1)) AS pinned
       FROM ref_group_member m JOIN asset a ON a.id = m.asset_id WHERE m.group_id = ?
       ORDER BY pinned IS NULL, pinned DESC, a.created_at DESC, a.id DESC LIMIT 1`
  ).get(g.id);
  return {
    ...g,
    cover_id: cover?.id ?? null,
    cover_fixed: cover?.pinned != null,
    members: groupMembers(db, g.id).map((m) => ({ ...assetView(m, producedBy), order: m.ord, label: m.label, sources: assetSources(db, m.id, producedBy) })),
    runs: usage.get(g.id) ?? 0
  };
}
function listGroups(db) {
  const usage = groupUsage(db);
  const producedBy = producedByMap(db);
  return listGroupRows(db).map((g) => groupView(db, g, usage, producedBy));
}
function getGroupView(db, ref) {
  const g = findGroup(db, ref);
  return g ? groupView(db, g) : null;
}
function listTakeGroups(db, cut) {
  const gs = db.prepare(`SELECT * FROM take_group ${cut ? "WHERE cut = ?" : ""} ORDER BY id`).all(...cut ? [cut] : []);
  const mem = db.prepare(
    `SELECT r.cut, ro.take_no, m.run_id, m.idx FROM take_group_member m JOIN run r ON r.id = m.run_id
     LEFT JOIN run_output ro ON ro.run_id = m.run_id AND ro.idx = m.idx WHERE m.group_id = ? ORDER BY COALESCE(r.started_at, r.created_at), m.run_id, m.idx`
  );
  return gs.map((g) => ({
    ...g,
    collapsed: !!g.collapsed,
    takes: mem.all(g.id).map((t) => ({
      cut: t.cut,
      take_no: t.take_no,
      run_id: t.run_id,
      index: t.idx
    }))
  }));
}
function takeKey(db, cut, takeNo) {
  const r = db.prepare("SELECT ro.run_id, ro.idx FROM run_output ro JOIN run r ON r.id = ro.run_id WHERE r.cut = ? AND ro.take_no = ?").get(cut, takeNo);
  if (!r) throw new Error(`no take ${takeNo} in ${cut}`);
  return r;
}
function createTakeGroup(db, g) {
  const label = g.label.trim();
  if (!label) throw new Error("label is empty");
  const id = Number(
    db.prepare("INSERT INTO take_group (cut, label, color, created_by, created_at) VALUES (?, ?, ?, ?, ?)").run(g.cut, label, g.color ?? null, g.created_by ?? "claude", now()).lastInsertRowid
  );
  if (g.takes?.length) setTakeGroup(db, g.takes, id);
  return listTakeGroups(db).find((x) => x.id === id);
}
function updateTakeGroup(db, id, p) {
  const sets = [];
  const args = [];
  if (p.label !== void 0) {
    if (!p.label.trim()) throw new Error("label is empty");
    sets.push("label = ?");
    args.push(p.label.trim());
  }
  if (p.color !== void 0) {
    sets.push("color = ?");
    args.push(p.color);
  }
  if (p.collapsed !== void 0) {
    sets.push("collapsed = ?");
    args.push(p.collapsed ? 1 : 0);
  }
  if (sets.length) db.prepare(`UPDATE take_group SET ${sets.join(", ")} WHERE id = ?`).run(...args, id);
  return listTakeGroups(db).find((x) => x.id === id) ?? null;
}
function setTakeGroup(db, takes, groupId) {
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
function deleteTakeGroup(db, id) {
  db.prepare("DELETE FROM take_group_member WHERE group_id = ?").run(id);
  return db.prepare("DELETE FROM take_group WHERE id = ?").run(id).changes > 0;
}

// packages/server/src/server.ts
function buildStamp(file) {
  try {
    const st = fs8.statSync(file);
    return `${st.size}-${Math.round(st.mtimeMs)}`;
  } catch {
    return "unknown";
  }
}
var BUILD = buildStamp(process.argv[1] ?? "");
var MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".ico": "image/x-icon"
};
var HERE = path9.dirname(fileURLToPath(import.meta.url));
var WEB_DIST = [process.env.SHOTLOG_WEB_DIR, path9.join(HERE, "web"), path9.resolve(HERE, "../../web/dist")].find(
  (d) => !!d && fs8.existsSync(path9.join(d, "index.html"))
) ?? path9.resolve(HERE, "../../web/dist");
var HttpError = class extends Error {
  constructor(status, msg) {
    super(msg);
    this.status = status;
  }
  status;
};
function json(res, status, body) {
  sendJson(res, status, body, "");
}
function sendJson(res, status, body, prefix) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  let text = JSON.stringify(body);
  if (prefix) text = text.replace(/"\/api\/(thumbs|files)\//g, `"${prefix}/api/$1/`);
  res.end(text);
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1e6) throw new HttpError(413, "body too large");
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, "body must be a JSON object");
  }
}
function sendFile(req, res, file, cache = "no-cache") {
  let stat;
  try {
    stat = fs8.statSync(file);
    if (!stat.isFile()) throw new Error();
  } catch {
    throw new HttpError(404, "file not found");
  }
  const type = MIME[path9.extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : stat.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, stat.size - 1);
    if (start > end) {
      res.writeHead(416, { "content-range": `bytes */${stat.size}` }).end();
      return;
    }
    res.writeHead(206, {
      "content-type": type,
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${stat.size}`,
      "accept-ranges": "bytes",
      "cache-control": cache
    });
    if (req.method === "HEAD") return void res.end();
    fs8.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "content-type": type, "content-length": stat.size, "accept-ranges": "bytes", "cache-control": cache });
  if (req.method === "HEAD") return void res.end();
  fs8.createReadStream(file).pipe(res);
}
function intParam(v, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${name} must be a positive integer`);
  return n;
}
function createServer(hub2) {
  async function route(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    let parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const method = req.method ?? "GET";
    let key;
    if (parts[0] === "p" && parts[1] && parts[2] === "api") {
      key = parts[1];
      parts = parts.slice(2);
    }
    if (parts[0] !== "api") return serveWeb(req, res, url.pathname);
    const [, a, b] = parts;
    if (method === "GET" && a === "health") return json(res, 200, { ok: true, name: "shotlog" });
    if (method === "POST" && a === "shutdown" && req.headers["x-shotlog"] === "shutdown") {
      json(res, 200, { ok: true });
      setTimeout(() => process.exit(0), 100);
      return;
    }
    if (!key && a === "projects") {
      if (method === "GET" && !b) return json(res, 200, { default: hub2.defaultKey, projects: hub2.projects() });
      if (method === "POST" && b === "open" && req.headers["x-shotlog"] === "open") {
        const body = await readBody(req);
        if (typeof body.folder !== "string") throw new HttpError(400, "folder is required");
        try {
          return json(res, 200, hub2.add(body.folder));
        } catch (e) {
          throw new HttpError(400, e.message);
        }
      }
    }
    const ctx = hub2.ctx(key);
    if (!ctx) throw new HttpError(404, `no project ${key ?? ""}`);
    return projectRoute(ctx, key ? `/p/${encodeURIComponent(ctx.key)}` : "", req, res, url, parts, method);
  }
  async function projectRoute(ctx, prefix, req, res0, url, parts, method) {
    const { cfg: cfg2, db } = ctx;
    const paths = dataPaths(cfg2);
    const q = (k) => url.searchParams.get(k) ?? void 0;
    const [, a, b, c] = parts;
    const res = res0;
    const json2 = (r, status, body) => sendJson(r, status, body, prefix);
    if (method === "GET" && a === "project")
      return json2(res, 200, { project: cfg2.project, dataDir: cfg2.dataDir, build: BUILD, hub: true, key: ctx.key, name: ctx.name });
    if (a === "runs") {
      if (method === "GET" && !b) {
        const limit = q("limit") ? intParam(q("limit"), "limit") : void 0;
        return json2(res, 200, listRuns(db, { cut: q("cut"), model: q("model"), provider: q("provider"), stage: q("stage"), limit }));
      }
      const id = intParam(b, "run id");
      if (method === "GET" && !c) {
        const run2 = getRun(db, id);
        return run2 ? json2(res, 200, run2) : json2(res, 404, { error: "run not found" });
      }
      if ((method === "PUT" || method === "POST") && c === "note") {
        const body = await readBody(req);
        const note = body.note == null || body.note === "" ? null : String(body.note);
        if (!setNote(db, id, note)) throw new HttpError(404, "run not found");
        return json2(res, 200, getRun(db, id));
      }
    }
    if (method === "GET" && a === "compare") {
      const out = compareRuns(db, intParam(q("a"), "a"), intParam(q("b"), "b"));
      return out ? json2(res, 200, out) : json2(res, 404, { error: "run not found" });
    }
    if (a === "scenes" && method === "POST") {
      const body = await readBody(req);
      const cuts = (Array.isArray(body.cuts) ? body.cuts : []).map(String);
      if (!cuts.length || body.scene === void 0) throw new HttpError(400, "cuts and scene are required");
      try {
        return json2(res, 200, setScene(db, cuts, body.scene == null ? null : String(body.scene), body.name === void 0 ? void 0 : body.name == null ? null : String(body.name)));
      } catch (e) {
        throw new HttpError(400, e.message);
      }
    }
    if (a === "records") {
      if (method === "GET" && !b) return json2(res, 200, listRecords(db));
      if (method === "POST" && b === "place") {
        const body = await readBody(req);
        const num = (v) => v == null ? null : Number(v);
        placeRecord(db, String(body.key ?? ""), num(body.ax), num(body.ay));
        return json2(res, 200, { ok: true });
      }
      if (method === "POST" && b === "link") {
        const body = await readBody(req);
        const records = (Array.isArray(body.records) ? body.records : []).map(String);
        if (!records.length || !["attach", "detach", "auto"].includes(String(body.action))) throw new HttpError(400, "records and action are required");
        if (body.action === "attach" && !body.cut) throw new HttpError(400, "cut is required");
        try {
          for (const r of records) linkRecord(db, r, body.action === "auto" ? "auto" : { cut: body.action === "attach" ? String(body.cut) : null });
        } catch (e) {
          throw new HttpError(400, e.message);
        }
        return json2(res, 200, { ok: true });
      }
    }
    if (a === "cuts") {
      if (method === "GET" && !b) return json2(res, 200, listCuts(db));
      if (method === "POST" && b === "insert") {
        const body = await readBody(req);
        try {
          const id = insertCut(db, body.after == null ? null : String(body.after), body.title == null ? null : String(body.title));
          return json2(res, 201, { id });
        } catch (e) {
          throw new HttpError(400, e.message);
        }
      }
      if (method === "POST" && b && ["remove", "restore", "block", "unblock", "move"].includes(c ?? "")) {
        const body = c === "move" ? await readBody(req) : {};
        try {
          if (c === "remove" || c === "restore") removeCut(db, b, c === "remove");
          else if (c === "block" || c === "unblock") blockCut(db, b, c === "block");
          else moveCut(db, b, body.after == null ? null : String(body.after));
          return json2(res, 200, { ok: true });
        } catch (e) {
          throw new HttpError(400, e.message);
        }
      }
      if ((method === "PUT" || method === "PATCH") && c === "conti") {
        const body = await readBody(req);
        const field = (k) => body[k] === void 0 ? void 0 : body[k] == null ? null : String(body[k]);
        try {
          return json2(res, 200, setConti(db, b, { dialogue: field("dialogue"), note: field("note") }) ?? {});
        } catch (e) {
          throw new HttpError(400, e.message);
        }
      }
      if (method === "GET" && c === "takes" && !parts[4]) return json2(res, 200, listTakes(db, b));
      if (method === "GET" && c === "takes") {
        const t = getTake(db, b, intParam(parts[4], "take number"));
        return t ? json2(res, 200, t) : json2(res, 404, { error: "take not found" });
      }
      if (method === "POST" && c === "fixed") {
        const body = await readBody(req);
        try {
          const pin = setFixed(db, b, intParam(String(body.take_no), "take_no"), {
            stage: typeof body.stage === "string" ? body.stage : void 0,
            reason: body.reason == null ? null : String(body.reason)
          });
          return json2(res, 201, pin);
        } catch (e) {
          throw new HttpError(404, e.message);
        }
      }
    }
    if (a === "assets" && c === "annotations") {
      const assetId = intParam(b, "asset id");
      if (method === "GET") return json2(res, 200, listAnnotations(db, assetId));
      if (method === "POST") {
        const body = await readBody(req);
        try {
          return json2(
            res,
            201,
            addAnnotation(db, {
              asset_id: assetId,
              kind: body.kind,
              text: body.text,
              strokes: body.strokes,
              time_sec: body.time_sec,
              author: body.author
            })
          );
        } catch (e) {
          if (e instanceof ValidationError) throw new HttpError(400, e.message);
          throw e;
        }
      }
    }
    if (method === "DELETE" && a === "annotations") {
      if (!deleteAnnotation(db, intParam(b, "annotation id"))) throw new HttpError(404, "annotation not found");
      return json2(res, 200, { ok: true });
    }
    if (a === "take-groups") {
      if (method === "GET" && !b) return json2(res, 200, listTakeGroups(db, url.searchParams.get("cut") ?? void 0));
      const takesOf = (body) => (Array.isArray(body.takes) ? body.takes : []).map((t) => {
        const o = t;
        return { cut: String(o.cut), take_no: Number(o.take_no) };
      });
      if (method === "POST" && !b) {
        const body = await readBody(req);
        const g = createTakeGroup(db, {
          cut: String(body.cut ?? ""),
          label: String(body.label ?? ""),
          color: body.color == null ? null : String(body.color),
          created_by: "user",
          takes: takesOf(body)
        });
        return json2(res, 201, g);
      }
      if (method === "POST" && b === "ungroup") {
        const body = await readBody(req);
        return json2(res, 200, { moved: setTakeGroup(db, takesOf(body), null) });
      }
      if (method === "POST" && b && c === "takes") {
        const body = await readBody(req);
        return json2(res, 200, { moved: setTakeGroup(db, takesOf(body), intParam(b, "take group id")) });
      }
      if (method === "DELETE" && b && !c) return json2(res, 200, { deleted: deleteTakeGroup(db, intParam(b, "take group id")) });
      if ((method === "PATCH" || method === "PUT") && b && !c) {
        const body = await readBody(req);
        const g = updateTakeGroup(db, intParam(b, "take group id"), {
          label: typeof body.label === "string" ? body.label : void 0,
          color: body.color === void 0 ? void 0 : body.color == null ? null : String(body.color),
          collapsed: typeof body.collapsed === "boolean" ? body.collapsed : void 0
        });
        return g ? json2(res, 200, g) : json2(res, 404, { error: "take group not found" });
      }
    }
    if (a === "groups") {
      try {
        if (method === "GET" && !b) return json2(res, 200, listGroups(db));
        if (method === "POST" && b === "reset-places") return json2(res, 200, { reset: resetGroupPlaces(db) + resetRecordPlaces(db) });
        if ((method === "PATCH" || method === "PUT") && c === "place") {
          const body = await readBody(req);
          const num = (v) => v == null ? null : Number(v);
          placeGroup(db, b, num(body.ax), num(body.ay));
          return json2(res, 200, getGroupView(db, b));
        }
        if (method === "POST" && !b) {
          const body = await readBody(req);
          const g = createGroup(db, body);
          return json2(res, 201, getGroupView(db, g.id));
        }
        if (method === "GET" && !c) {
          const g = getGroupView(db, b);
          return g ? json2(res, 200, g) : json2(res, 404, { error: "bundle not found" });
        }
        if ((method === "PATCH" || method === "PUT") && !c) {
          const body = await readBody(req);
          const g = updateGroup(db, b, body);
          return json2(res, 200, getGroupView(db, g.id));
        }
        if (method === "POST" && c === "members") {
          const body = await readBody(req);
          await addMember(cfg2, db, b, {
            path: typeof body.path === "string" ? body.path : void 0,
            asset_id: body.asset_id == null ? void 0 : Number(body.asset_id),
            label: body.label == null ? void 0 : String(body.label),
            order: body.order == null ? void 0 : Number(body.order)
          });
          return json2(res, 200, getGroupView(db, b));
        }
        if (method === "DELETE" && c === "members") {
          await removeMember(cfg2, db, b, { asset_id: intParam(parts[4], "asset id") });
          return json2(res, 200, getGroupView(db, b));
        }
      } catch (e) {
        if (e instanceof GroupError) throw new HttpError(/^no bundle|not found/.test(e.message) ? 404 : 400, e.message);
        throw e;
      }
    }
    if (method === "POST" && a === "check-inputs") {
      const body = await readBody(req);
      if (!Array.isArray(body.paths) || body.paths.some((p) => typeof p !== "string")) throw new HttpError(400, "paths must be an array of strings");
      return json2(res, 200, await checkInputs(cfg2, db, body.paths));
    }
    if (a === "pins") {
      if (method === "GET") return json2(res, 200, listPins(db, { cut: q("cut"), history: q("history") === "1" }));
      if (method === "POST") {
        const body = await readBody(req);
        const cut = typeof body.cut === "string" && body.cut ? body.cut : null;
        const stage = typeof body.stage === "string" ? body.stage : null;
        if (!cut) throw new HttpError(400, "cut is required");
        if (!stage || !STAGES.includes(stage)) throw new HttpError(400, `stage must be one of ${STAGES.join(", ")}`);
        const assetId = intParam(String(body.asset_id), "asset_id");
        if (!getAsset2(db, assetId)) throw new HttpError(404, "asset not found");
        return json2(res, 201, addPin(db, { cut, stage, asset_id: assetId, reason: body.reason == null ? null : String(body.reason) }));
      }
    }
    if ((method === "GET" || method === "HEAD") && (a === "thumbs" || a === "files")) {
      const asset = getAsset2(db, intParam(b, "asset id"));
      if (!asset) throw new HttpError(404, "asset not found");
      if (a === "thumbs") {
        if (!asset.thumb) throw new HttpError(404, "no thumbnail");
        return sendFile(req, res, path9.join(paths.thumbs, asset.thumb), "public, max-age=31536000, immutable");
      }
      if (!asset.path) throw new HttpError(404, "asset has no local file");
      return sendFile(req, res, path9.resolve(cfg2.project, asset.path));
    }
    if (method === "POST" && a === "ingest") return json2(res, 200, await scanInbox(cfg2, db));
    throw new HttpError(404, "not found");
  }
  function serveWeb(req, res, pathname) {
    if (!fs8.existsSync(WEB_DIST)) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("shotlog server is running. Web viewer not built: run `npm run build -w @shotlog/web` (or use `npm run dev:web`).\n");
      return;
    }
    const file = path9.resolve(WEB_DIST, "." + pathname);
    const inside = file.startsWith(WEB_DIST + path9.sep) || file === WEB_DIST;
    if (inside && fs8.existsSync(file) && fs8.statSync(file).isFile()) return sendFile(req, res, file);
    return sendFile(req, res, path9.join(WEB_DIST, "index.html"));
  }
  return http.createServer((req, res) => {
    route(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error("[shotlog]", e);
      if (!res.headersSent) json(res, status, { error: e.message });
      else res.end();
    });
  });
}

// packages/server/src/index.ts
var cfg = loadConfig();
if (!fs9.existsSync(cfg.project)) {
  console.error(`[shotlog] project folder does not exist: ${cfg.project}`);
  process.exit(1);
}
var hub = new Hub(cfg.host, cfg.port);
hub.defaultKey = hub.add(cfg.project).key;
for (const extra of (process.env.SHOTLOG_ALSO ?? "").split("|").filter(Boolean)) {
  try {
    hub.add(extra);
  } catch {
  }
}
hub.ctx(hub.defaultKey);
var server = createServer(hub);
server.listen(cfg.port, cfg.host, () => {
  console.log(`[shotlog] projects ${hub.projects().map((p) => p.name).join(", ")}`);
  console.log(`[shotlog] server   http://${cfg.host}:${cfg.port}`);
});
function shutdown() {
  hub.close();
  server.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
