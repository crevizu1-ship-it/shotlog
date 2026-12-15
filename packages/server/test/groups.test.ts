import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { dataPaths, type Config } from "../src/config.js";
import { openDb, type DB } from "../src/db.js";
import { addMember, createGroup, GroupError, linkSources, placeGroup, removeMember, resetGroupPlaces, unlinkSources, updateGroup } from "../src/groups.js";
import { ingestSidecar } from "../src/ingest.js";
import { getGroupView, getTake, listGroups } from "../src/query.js";

const FIXTURE = path.resolve(import.meta.dirname, "../../../fixtures/sample-project");

let cfg: Config;
let db: DB;
let tmp: string;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shotlog-groups-"));
  fs.cpSync(FIXTURE, tmp, { recursive: true });
  cfg = { project: tmp, dataDir: path.join(tmp, ".shotlog"), host: "127.0.0.1", port: 0 };
  db = openDb(dataPaths(cfg).db);
});

after(() => {
  db?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("create bundles, add members, move the box", async () => {
  const g = createGroup(db, { name: "미나", kind: "character", x: 0, y: 0, w: 300, h: 200 });
  assert.equal(g.kind, "character");
  await addMember(cfg, db, "미나", { path: "source/mina_sheet.png", label: "시트" });
  await addMember(cfg, db, g.id, { path: "source/mina_face_crop.png", label: "얼굴" });
  const v = getGroupView(db, "미나")!;
  assert.deepEqual(v.members.map((m) => [m.label, m.origin, m.depth, !!m.thumbUrl]), [
    ["시트", "character_sheet", 0, true],
    ["얼굴", "character_sheet", 0, true],
  ]);
  const moved = updateGroup(db, "미나", { x: 500, y: 40 });
  assert.deepEqual([moved.x, moved.y, moved.w], [500, 40, 300]);
  createGroup(db, { name: "옥상", kind: "background" });
  await addMember(cfg, db, "옥상", { path: "source/cut01_frame.png" });
  assert.throws(() => createGroup(db, { name: "미나" }), GroupError);
  assert.throws(() => createGroup(db, { name: "x", kind: "car" }), /kind/);
  await assert.rejects(addMember(cfg, db, "없음", { path: "source/cut01_frame.png" }), /no bundle/);
});

test("a bundle input expands to its members and is recorded on the run", async () => {
  const r = await ingestSidecar(cfg, db, {
    provider: "higgsfield",
    model: "nano-banana-pro",
    cut: "cut01",
    stage: "ref_image",
    prompt: "@미나 on @옥상 at night",
    inputs: [
      { group: "미나", name: "미나" },
      { group: "옥상", name: "옥상", role: "base_frame" },
    ],
    outputs: [{ path: "renders/cut01_ref_v1.png" }],
  });
  const t = getTake(db, "cut01", 1)!;
  assert.equal(t.run_id, r.runId);
  assert.deepEqual(t.groups.map((g) => [g.name, g.kind, g.mention]), [
    ["미나", "character", "미나"],
    ["옥상", "background", "옥상"],
  ]);
  assert.deepEqual(t.inputs.map((i) => [i.role, i.mention, i.group_id != null]), [
    ["character_ref", "시트", true],
    ["character_ref", "얼굴", true],
    ["base_frame", null, true],
  ]);
  assert.equal(t.asset.depth, 1);
  assert.equal(listGroups(db).find((g) => g.name === "미나")!.runs, 1);
});

test("editing a bundle later does not rewrite runs that used it", async () => {
  await removeMember(cfg, db, "미나", { path: "source/mina_face_crop.png" });
  assert.equal(getGroupView(db, "미나")!.members.length, 1);
  assert.equal(getTake(db, "cut01", 1)!.inputs.length, 3);
});

test("bad bundle inputs fail the whole sidecar", async () => {
  createGroup(db, { name: "빈 묶음" });
  await assert.rejects(
    ingestSidecar(cfg, db, { provider: "manual", inputs: [{ group: "빈 묶음" }], outputs: [{ path: "renders/cut01_ref_v2.png" }] }),
    /no members/,
  );
  await assert.rejects(
    ingestSidecar(cfg, db, { provider: "manual", inputs: [{ group: "없는 묶음" }], outputs: [{ path: "renders/cut01_ref_v2.png" }] }),
    /no reference bundle/,
  );
  await assert.rejects(
    ingestSidecar(cfg, db, { provider: "manual", inputs: [{ path: "source/cut01_frame.png" }], outputs: [{ path: "renders/cut01_ref_v2.png" }] }),
    /role/,
  );
});

test("a bundle member shows the files it was made from", async () => {
  // renders/cut01_ref_v1.png was made from 미나's sheet on 옥상's frame (test above); put it in a bundle.
  createGroup(db, { name: "미나 완성", kind: "character" });
  await addMember(cfg, db, "미나 완성", { path: "renders/cut01_ref_v1.png" });
  const m = getGroupView(db, "미나 완성")!.members[0];
  assert.deepEqual(
    m.sources.map((s) => [s.role, s.asset.path?.split("/").pop(), s.sources.length]),
    [
      ["character_ref", "mina_sheet.png", 0],
      ["character_ref", "mina_face_crop.png", 0],
      ["base_frame", "cut01_frame.png", 0],
    ],
  );
  assert.deepEqual(getGroupView(db, "옥상")!.members[0].sources, []);
});

test("sources stated by the user: link, repeat, unlink", async () => {
  const sheet = { path: "source/mina_sheet.png" };
  await linkSources(cfg, db, sheet, [{ path: "source/mina_face_crop.png", note: "얼굴" }, { path: "source/cut01_frame.png" }]);
  await linkSources(cfg, db, sheet, [{ path: "source/mina_face_crop.png" }]); // again: no duplicate, note kept
  const src = () => getGroupView(db, "미나")!.members[0].sources.map((s) => [s.role, s.asset.path?.split("/").pop()]);
  assert.deepEqual(src(), [
    ["얼굴", "mina_face_crop.png"],
    ["source", "cut01_frame.png"],
  ]);
  await unlinkSources(cfg, db, sheet, [{ path: "source/cut01_frame.png" }]);
  assert.deepEqual(src(), [["얼굴", "mina_face_crop.png"]]);
  await assert.rejects(linkSources(cfg, db, sheet, [sheet]), /own source/);
  await unlinkSources(cfg, db, sheet);
  assert.deepEqual(src(), []);
});

test("a bundle box keeps where it was dragged until the layout is reset", () => {
  assert.deepEqual([getGroupView(db, "미나")!.ax, getGroupView(db, "미나")!.ay], [null, null]);
  placeGroup(db, "미나", -1200, 360);
  placeGroup(db, "옥상", -800, 0);
  assert.deepEqual([getGroupView(db, "미나")!.ax, getGroupView(db, "미나")!.ay], [-1200, 360]);
  assert.throws(() => placeGroup(db, "미나", 5, null), /both/);
  assert.throws(() => placeGroup(db, "없음", 0, 0), /no bundle/);
  assert.equal(resetGroupPlaces(db), 2);
  assert.equal(getGroupView(db, "옥상")!.ax, null);
});
