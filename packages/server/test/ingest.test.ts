import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { dataPaths, type Config } from "../src/config.js";
import { openDb, type DB } from "../src/db.js";
import { diffSettings, diffWords } from "../src/diff.js";
import { ingestSidecar, scanInbox } from "../src/ingest.js";
import { addPin, compareRuns, listPins, listRuns } from "../src/query.js";

const FIXTURE = path.resolve(import.meta.dirname, "../../../fixtures/sample-project");

let cfg: Config;
let db: DB;
let tmp: string;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shotlog-test-"));
  fs.cpSync(FIXTURE, tmp, { recursive: true });
  cfg = { project: tmp, dataDir: path.join(tmp, ".shotlog"), host: "127.0.0.1", port: 0 };
  const p = dataPaths(cfg);
  fs.mkdirSync(p.inbox, { recursive: true });
  for (const f of fs.readdirSync(path.join(tmp, "sidecars"))) {
    const dest = path.join(p.inbox, f);
    fs.copyFileSync(path.join(tmp, "sidecars", f), dest);
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(dest, old, old);
  }
  db = openDb(p.db);
});

after(() => {
  db?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("scanInbox ingests good sidecars and moves bad ones to failed/", async () => {
  const results = await scanInbox(cfg, db);
  assert.equal(results.length, 6);
  assert.equal(results.filter((r) => r.ok).length, 5);
  const p = dataPaths(cfg);
  assert.deepEqual(fs.readdirSync(p.failed).sort(), ["06_broken.json", "06_broken.json.error.txt"]);
  assert.match(fs.readFileSync(path.join(p.failed, "06_broken.json.error.txt"), "utf8"), /provider/);
  assert.equal(fs.readdirSync(p.processed).length, 5);
  assert.equal(fs.readdirSync(p.inbox).filter((f) => f.endsWith(".json")).length, 0);
});

test("runs are listed newest first with depth and re-feed flags", () => {
  const runs = listRuns(db);
  assert.deepEqual(
    runs.map((r) => r.job_id),
    ["comfy-prompt-9f1c", "hf-job-0004", "hf-job-0003", "hf-job-0002", "hf-job-0001"],
  );
  const byJob = Object.fromEntries(runs.map((r) => [r.job_id, r]));

  const v1 = byJob["hf-job-0001"];
  assert.deepEqual(v1.inputs.map((i) => [i.mention, i.origin, i.depth]), [
    ["frame", "source_frame", 0],
    ["mina", "crop", 0],
  ]);
  assert.equal(v1.outputs[0].depth, 1);
  assert.equal(v1.refeed, false);
  assert.equal(v1.seed, "1111");

  const v3 = byJob["hf-job-0003"];
  assert.equal(v3.inputs[0].depth, 1);
  assert.equal(v3.inputs[0].producedBy, byJob["hf-job-0002"].id);
  assert.equal(v3.outputs[0].depth, 2);
  assert.equal(v3.refeed, true);

  const vid = byJob["hf-job-0004"];
  assert.equal(vid.stage, "video");
  assert.equal(vid.refeed, false, "re-feed warning only applies to ref_image stage");
  assert.equal(vid.outputs[0].kind, "video");
  assert.equal(vid.outputs[0].depth, 2);
  assert.equal(vid.inputs[1].media_id, "hf-media-motion-42");
  assert.equal(vid.inputs[1].fileUrl, null);

  const comfy = byJob["comfy-prompt-9f1c"];
  assert.equal(comfy.outputs.length, 2);
  assert.equal(comfy.settings?.steps, 28);
});

test("same file = same asset (sha256 identity)", () => {
  const n = db.prepare("SELECT COUNT(*) AS n FROM asset WHERE path = 'source/cut01_frame.png'").get() as { n: number };
  assert.equal(n.n, 1);
  const crop = db.prepare("SELECT a.depth, p.path AS parent FROM asset a JOIN asset p ON p.id = a.parent_id WHERE a.path = 'source/mina_face_crop.png'").get() as {
    depth: number;
    parent: string;
  };
  assert.deepEqual({ ...crop }, { depth: 0, parent: "source/mina_sheet.png" });
});

test("thumbnails are created for images and video", () => {
  const rows = db.prepare("SELECT path, thumb FROM asset WHERE path IS NOT NULL").all() as { path: string; thumb: string | null }[];
  for (const r of rows) assert.ok(r.thumb, `thumb for ${r.path}`);
});

test("duplicate job_id is skipped", async () => {
  const raw = JSON.parse(fs.readFileSync(path.join(tmp, "sidecars/01_cut01_ref_v1.json"), "utf8"));
  const r = await ingestSidecar(cfg, db, raw);
  assert.equal(r.duplicate, true);
  assert.equal(listRuns(db).length, 5);
});

test("a failing sidecar writes nothing", async () => {
  const before = listRuns(db).length;
  await assert.rejects(
    ingestSidecar(cfg, db, {
      provider: "manual",
      inputs: [{ path: "source/cut01_frame.png", role: "base_frame" }],
      outputs: [{ path: "renders/missing.png" }],
    }),
    /file not found/,
  );
  assert.equal(listRuns(db).length, before);
});

test("pins keep history and the latest one wins", () => {
  const runs = listRuns(db, { cut: "cut01" });
  const [a, b] = [runs[3].outputs[0].id, runs[2].outputs[0].id];
  addPin(db, { cut: "cut01", stage: "ref_image", asset_id: a, reason: "first pick" });
  addPin(db, { cut: "cut01", stage: "ref_image", asset_id: b });
  const current = listPins(db, { cut: "cut01" });
  assert.equal(current.length, 1);
  assert.equal(current[0].asset_id, b);
  assert.equal(listPins(db, { cut: "cut01", history: true }).length, 2);
});

test("compare: word diff and changed settings", () => {
  const runs = listRuns(db);
  const v1 = runs.find((r) => r.job_id === "hf-job-0001")!;
  const v2 = runs.find((r) => r.job_id === "hf-job-0002")!;
  const c = compareRuns(db, v1.id, v2.id)!;
  assert.ok(c.prompt.some((o) => o.op === "add" && o.text.includes("windy")));
  assert.ok(c.prompt.some((o) => o.op === "del" && o.text.includes("dusk")));
  assert.deepEqual(c.settings.map((s) => s.key), ["resolution", "seed"]);
  assert.deepEqual(c.fields.map((s) => s.key), ["cost", "seed"]);
});

test("diff utilities", () => {
  assert.deepEqual(diffWords("a red car", "a blue car"), [
    { op: "same", text: "a " },
    { op: "del", text: "red" },
    { op: "add", text: "blue" },
    { op: "same", text: " car" },
  ]);
  assert.deepEqual(diffSettings({ x: 1, y: [1] }, { x: 1, y: [2], z: true }), [
    { key: "y", a: [1], b: [2] },
    { key: "z", a: undefined, b: true },
  ]);
});
