import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

const FIXTURE = path.resolve(import.meta.dirname, "../../../fixtures/sample-project");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "shotlog-hub-"));
process.env.SHOTLOG_REGISTRY = path.join(tmp, "projects.json");

const { Hub } = await import("../src/hub.js");
const { createServer } = await import("../src/server.js");
const { registerProject } = await import("../src/registry.js");
const { createGroup, addMember } = await import("../src/groups.js");

const a = path.join(tmp, "video_a");
const b = path.join(tmp, "video b");
const c = path.join(tmp, "unregistered");
let hub: InstanceType<typeof Hub>;
let server: ReturnType<typeof createServer>;
let base = "";

before(async () => {
  for (const d of [a, b, c]) fs.cpSync(FIXTURE, d, { recursive: true });
  registerProject("영상 A", a);
  registerProject("video b", b);
  hub = new Hub("127.0.0.1", 0);
  hub.defaultKey = hub.add(a).key;
  server = createServer(hub);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server?.close();
  hub?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const get = async (u: string) => (await fetch(base + u)).json();

test("one viewer lists every registered project and keeps their data apart", async () => {
  const list = await get("/api/projects");
  assert.deepEqual(
    list.projects.map((p: { name: string }) => p.name),
    ["영상 A", "video b"],
  );
  assert.equal(list.default, list.projects[0].key);
  const kb = list.projects[1].key as string;
  assert.ok(!/\s/.test(kb), "keys are safe in a URL");

  // A bundle made in project A only shows in A, and its links point at A's own routes.
  const ctxA = hub.ctx(list.projects[0].key)!;
  createGroup(ctxA.db, { name: "미나", kind: "character" });
  await addMember(ctxA.cfg, ctxA.db, "미나", { path: "source/mina_sheet.png" });
  const ga = await get(`/p/${encodeURIComponent(list.projects[0].key)}/api/groups`);
  assert.equal(ga.length, 1);
  assert.match(ga[0].members[0].thumbUrl, new RegExp(`^/p/${encodeURIComponent(list.projects[0].key)}/api/thumbs/\\d+$`));
  assert.equal((await fetch(base + ga[0].members[0].thumbUrl)).status, 200);
  assert.deepEqual(await get(`/p/${encodeURIComponent(kb)}/api/groups`), []);
  // Plain /api/ is the default project, as before.
  assert.equal((await get("/api/groups")).length, 1);
  assert.equal((await get(`/p/${encodeURIComponent(kb)}/api/project`)).name, "video b");
  assert.equal((await fetch(base + "/p/nope/api/cuts")).status, 404);
});

test("a launcher adds another folder; web pages cannot", async () => {
  const blocked = await fetch(base + "/api/projects/open", { method: "POST", body: JSON.stringify({ folder: c }) });
  assert.notEqual(blocked.status, 200);
  const open = async () =>
    (
      await fetch(base + "/api/projects/open", {
        method: "POST",
        headers: { "content-type": "application/json", "x-shotlog": "open" },
        body: JSON.stringify({ folder: c }),
      })
    ).json();
  const p = await open();
  assert.equal(p.name, "unregistered");
  assert.equal((await open()).key, p.key, "opening again changes nothing");
  assert.equal((await get("/api/projects")).projects.length, 3);
  assert.deepEqual(await get(`/p/${p.key}/api/cuts`), []);
  assert.ok(fs.existsSync(path.join(c, ".shotlog", "shotlog.db")));
});
