import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { dataPaths, type Config } from "../src/config.js";
import { openDb, type DB } from "../src/db.js";
import { ingestSidecar } from "../src/ingest.js";
import { checkInputs } from "../src/inspect.js";
import { promptParts } from "../src/prompt.js";
import {
  addAnnotation,
  assignRun,
  createTakeGroup,
  deleteTakeGroup,
  getTake,
  listCuts,
  listTakes,
  setConti,
  insertCut,
  moveCut,
  removeCut,
  blockCut,
  setFixed,
  updateTakeGroup,
  ValidationError,
} from "../src/query.js";

const FIXTURE = path.resolve(import.meta.dirname, "../../../fixtures/sample-project");
const SERVER_DIR = path.resolve(import.meta.dirname, "..");

let cfg: Config;
let db: DB;
let tmp: string;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shotlog-takes-"));
  fs.cpSync(FIXTURE, tmp, { recursive: true });
  cfg = { project: tmp, dataDir: path.join(tmp, ".shotlog"), host: "127.0.0.1", port: 0 };
  db = openDb(dataPaths(cfg).db);
  for (const f of fs.readdirSync(path.join(tmp, "sidecars")).sort()) {
    if (f.includes("broken")) continue;
    await ingestSidecar(cfg, db, JSON.parse(fs.readFileSync(path.join(tmp, "sidecars", f), "utf8")), f);
  }
});

after(() => {
  db?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("takes are numbered per cut in order", () => {
  const cut01 = listTakes(db, "cut01");
  assert.deepEqual(cut01.map((t) => [t.take_no, t.asset.path]), [
    [1, "renders/cut01_ref_v1.png"],
    [2, "renders/cut01_ref_v2.png"],
    [3, "renders/cut01_ref_v3_refeed.png"],
    [4, "renders/cut01_video_v1.mp4"],
  ]);
  const cut02 = listTakes(db, "cut02");
  assert.deepEqual(cut02.map((t) => [t.take_no, t.index]), [
    [1, 0],
    [2, 1],
  ]);
  assert.equal(getTake(db, "cut01", 3)?.refeed, true);
  assert.equal(getTake(db, "cut01", 9), null);
});

test("a take shown in another cut keeps its recorded name; take boxes", () => {
  const t = getTake(db, "cut02", 1)!;
  const before = listCuts(db).find((c) => c.id === "cut02")!.takes;
  assignRun(db, t.run_id, "cut01", "test", "high");
  const shown = listTakes(db, "cut01").filter((x) => x.origin);
  assert.ok(shown.length >= 1);
  assert.equal(shown[0].cut, "cut02");
  assert.equal(shown[0].origin?.cut, "cut02");
  assert.equal(getTake(db, "cut02", 1)?.cut, "cut02");
  assert.ok((listCuts(db).find((c) => c.id === "cut02")?.takes ?? 0) < before);

  const g = createTakeGroup(db, { cut: "cut01", label: "손 수정 시도", takes: [{ cut: "cut01", take_no: 1 }, { cut: "cut01", take_no: 2 }] });
  assert.equal(g.takes.length, 2);
  assert.equal(listTakes(db, "cut01").find((x) => x.cut === "cut01" && x.take_no === 2)?.group?.label, "손 수정 시도");
  assert.equal(updateTakeGroup(db, g.id, { collapsed: true })?.collapsed, true);
  assert.throws(() => createTakeGroup(db, { cut: "cut01", label: " " }));

  deleteTakeGroup(db, g.id);
  assignRun(db, t.run_id, null);
  assert.equal(listTakes(db, "cut01").filter((x) => x.origin).length, 0);
  assert.equal(listTakes(db, "cut01").find((x) => x.take_no === 2)?.group, null);
});

test("cuts come in natural order with their fixed take", () => {
  assert.deepEqual(listCuts(db).map((c) => [c.id, c.takes, c.fixedTake]), [
    ["cut01", 4, null],
    ["cut02", 2, null],
  ]);
  setFixed(db, "cut01", 1, { reason: "first" });
  setFixed(db, "cut01", 2, { reason: "hands ok" });
  setFixed(db, "cut01", 4);
  const c = listCuts(db)[0];
  assert.equal(c.fixed.ref_image.take_no, 2);
  assert.equal(c.fixed.video.take_no, 4);
  assert.equal(c.fixedTake?.take_no, 4);
  assert.deepEqual(getTake(db, "cut01", 2)?.fixedFor, ["ref_image"]);
  assert.throws(() => setFixed(db, "cut01", 99), /no take 99/);
});

test("cut durations for the proportional timeline", () => {
  const [c1, c2] = listCuts(db);
  assert.deepEqual([c1.takes, c1.attempts, c1.last_take], [4, 4, 4]);
  assert.deepEqual([c2.takes, c2.attempts, c2.last_take], [2, 1, 2]);
  assert.equal(getTake(db, "cut01", 4)!.asset.duration_sec, 1);
  assert.deepEqual([c1.duration_sec, c1.duration_source, c1.start_sec], [1, "fixed_video", 0]);
  assert.deepEqual([c2.duration_sec, c2.duration_source, c2.start_sec], [null, null, 1]);
});

test("prompt parts keep the original text exactly", () => {
  const p = "@image1 girl on a rooftop, @Mina face. Wind 1.5x stronger!\n두번째 문장, @캐릭터_2 표정";
  const parts = promptParts(p);
  const joined = parts.sentences.map((s) => s.clauses.map((c) => c.tokens.map((t) => t.text).join("")).join("")).join("");
  assert.equal(joined, p);
  assert.deepEqual(parts.refs, ["image1", "Mina", "캐릭터_2"]);
  assert.equal(parts.sentences.length, 3);
  assert.equal(parts.sentences[0].clauses.length, 2);
  assert.deepEqual(parts.sentences[0].clauses[1].tokens[0], { type: "ref", text: "@Mina", name: "Mina" });
  assert.equal(listTakes(db, "cut01")[0].prompt, "@frame girl standing on a rooftop at dusk, @mina face, soft rim light, 35mm film still");
});

test("annotations: notes and validated markup", () => {
  const t = getTake(db, "cut01", 4)!;
  addAnnotation(db, { asset_id: t.asset.id, text: "왼손 손가락이 6개", time_sec: 1.2, author: "claude" });
  addAnnotation(db, { asset_id: t.asset.id, strokes: [{ points: [[0.1, 0.2], [0.3, 0.4]], color: "#f00", width: 3 }] });
  assert.throws(() => addAnnotation(db, { asset_id: t.asset.id, strokes: [{ points: [[1.5, 0]] }] }), ValidationError);
  assert.throws(() => addAnnotation(db, { asset_id: t.asset.id, kind: "note" }), /needs text/);
  const anns = getTake(db, "cut01", 4)!.annotations;
  assert.deepEqual(anns.map((a) => [a.kind, a.author, a.time_sec]), [
    ["note", "claude", 1.2],
    ["markup", "user", null],
  ]);
  assert.deepEqual(anns[1].strokes?.[0].points, [[0.1, 0.2], [0.3, 0.4]]);
});

test("check_inputs reports depth and re-feed warnings", async () => {
  const r = await checkInputs(cfg, db, ["source/cut01_frame.png", "renders/cut01_ref_v2.png", "nope.png"]);
  assert.deepEqual(r.map((x) => [x.known, x.depth, !!x.warning]), [
    [true, 0, false],
    [true, 1, true],
    [false, null, true],
  ]);
  assert.deepEqual(r[1].takes, [{ cut: "cut01", take_no: 2 }]);
});

test("existing databases get take numbers on upgrade", () => {
  const file = path.join(tmp, "old.db");
  const old = openDb(file);
  old.exec("UPDATE run_output SET take_no = NULL");
  old.exec("ALTER TABLE run_output DROP COLUMN take_no");
  old.close();
  const copy = openDb(dataPaths(cfg).db); // sanity: reopening a current db is a no-op
  copy.close();
  const reopened = openDb(file);
  const cols = (reopened.prepare("PRAGMA table_info(run_output)").all() as { name: string }[]).map((c) => c.name);
  assert.ok(cols.includes("take_no"));
  reopened.close();
});

test("MCP server over stdio: log_run, list_takes, add_note, set_fixed", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--disable-warning=ExperimentalWarning", "--import", "tsx", "src/mcp.ts"],
    cwd: SERVER_DIR,
    env: { ...(process.env as Record<string, string>), SHOTLOG_PROJECT: tmp },
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(tools, [
      "add_group_member",
      "add_note",
      "check_inputs",
      "create_group",
      "edit_cut",
      "get_take",
      "link_sources",
      "list_cuts",
      "list_groups",
      "list_projects",
      "list_takes",
      "log_run",
      "open_viewer",
      "register_project",
      "remove_group_member",
      "set_conti",
      "set_fixed",
      "show_in_cut",
      "take_group",
      "update_group",
    ]);

    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      if (r.isError) throw new Error(r.content[0].text);
      return JSON.parse(r.content[0].text);
    };

    const logged = await call("log_run", {
      provider: "manual",
      model: "photoshop",
      cut: "cut02",
      stage: "ref_image",
      prompt: "@base retouched",
      inputs: [{ path: "renders/cut02_comfy_00001.png", role: "base_frame", name: "base" }],
      outputs: [{ path: "source/cut01_frame.png" }],
    });
    assert.deepEqual(logged.takes, [3]);

    const takes = await call("list_takes", { cut: "cut02" });
    assert.equal(takes.length, 3);

    const note = await call("add_note", { cut: "cut02", take: 1, text: "안개가 너무 진함" });
    assert.equal(note.author, "claude");
    const fixed = await call("set_fixed", { cut: "cut02", take: 2, reason: "best fog" });
    assert.equal(fixed.stage, "ref_image");
    const cuts = await call("list_cuts", {});
    assert.equal(cuts.find((c: { id: string }) => c.id === "cut02").fixedTake.take_no, 2);
    const take = await call("get_take", { cut: "cut02", take: 1 });
    assert.equal(take.annotations[0].text, "안개가 너무 진함");
    await call("create_group", { name: "캐릭터 C", kind: "character", x: 10, y: 20, w: 200, h: 150 });
    const g = await call("add_group_member", { group: "캐릭터 C", path: "source/mina_sheet.png", label: "sheet" });
    assert.equal(g.members.length, 1);
    const viaGroup = await call("log_run", {
      provider: "higgsfield",
      cut: "cut03",
      stage: "ref_image",
      prompt: "@C smiling",
      inputs: [{ group: "캐릭터 C", name: "C" }],
      outputs: [{ path: "renders/cut01_ref_v1.png" }],
    });
    assert.deepEqual(viaGroup.takes, [1]);
    const t = await call("list_takes", { cut: "cut03" });
    assert.deepEqual(t[0].bundles, ["캐릭터 C"]);
    const bad = (await client.callTool({ name: "get_take", arguments: { cut: "cut02", take: 50 } })) as { isError?: boolean };
    assert.equal(bad.isError, true);
  } finally {
    await client.close();
  }
});

test("storyboard text per cut, and the fixed take's picture and prompt for it", () => {
  setConti(db, "cut01", { dialogue: "미나: 안녕?", note: "밤" });
  setConti(db, "cut01", { note: "밤, 비" }); // dialogue kept
  const c = listCuts(db).find((x) => x.id === "cut01")!;
  assert.deepEqual([c.conti?.dialogue, c.conti?.note], ["미나: 안녕?", "밤, 비"]);
  setFixed(db, "cut01", 1);
  const f = listCuts(db).find((x) => x.id === "cut01")!.fixedTake!;
  assert.ok(f.kind && f.prompt, "fixed take carries its kind and prompt");
  setConti(db, "cut01", { dialogue: "", note: "" });
  assert.equal(listCuts(db).find((x) => x.id === "cut01")!.conti, null);
  assert.throws(() => setConti(db, " ", { note: "x" }), ValidationError);
});

test("insert, move, take out and block cuts without renaming any", () => {
  const order = () => listCuts(db).filter((c) => !c.removed).map((c) => c.id);
  const before = order();
  const a = insertCut(db, "cut01");
  assert.equal(a, "cut01a");
  assert.equal(insertCut(db, "cut01"), "cut01b");
  const first = insertCut(db, null);
  assert.equal(first, "cut00a");
  let o = order();
  assert.deepEqual(o.slice(0, 4), ["cut00a", "cut01", "cut01b", "cut01a"]);
  moveCut(db, "cut01a", "cut01");
  assert.deepEqual(order().slice(1, 4), ["cut01", "cut01a", "cut01b"]);
  // A cut with takes taken out keeps them, and comes back to its place.
  const takes = listTakes(db, "cut02").length;
  removeCut(db, "cut02");
  assert.ok(!order().includes("cut02"));
  assert.ok(listCuts(db).find((c) => c.id === "cut02")!.removed);
  assert.equal(listTakes(db, "cut02").length, takes);
  removeCut(db, "cut02", false);
  o = order();
  assert.ok(o.indexOf("cut02") > o.indexOf("cut01b"));
  blockCut(db, "cut01");
  assert.ok(listCuts(db).find((c) => c.id === "cut01")!.blocked);
  blockCut(db, "cut01", false);
  assert.throws(() => insertCut(db, "nope"), ValidationError);
  for (const c of ["cut00a", "cut01a", "cut01b"]) removeCut(db, c);
  assert.ok(!listCuts(db).some((c) => c.id === "cut01a"), "an empty inserted cut is simply dropped");
  assert.deepEqual(order(), before);
});
