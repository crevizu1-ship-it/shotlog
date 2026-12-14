// npm run demo: copy the sample project to .demo/, drop its sidecars into the
// inbox, build the web viewer and start the server on it. Once the first
// sidecars are in, it creates reference bundles, logs the later generations
// that use them, fixes takes and adds notes, all through the HTTP API.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "fixtures/sample-project");
const work = path.join(root, ".demo/sample-project");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const port = Number(process.env.SHOTLOG_PORT ?? 7420);
const base = `http://127.0.0.1:${port}`;

fs.rmSync(work, { recursive: true, force: true });
fs.cpSync(src, work, { recursive: true, filter: (p) => !p.includes(`${path.sep}.shotlog`) });
const inbox = path.join(work, ".shotlog/inbox");
fs.mkdirSync(inbox, { recursive: true });
const drop = (dir) => {
  for (const f of fs.readdirSync(path.join(work, dir))) fs.copyFileSync(path.join(work, dir, f), path.join(inbox, f));
};
drop("sidecars");

if (!process.argv.includes("--no-build")) {
  const b = spawnSync(npm, ["run", "build", "-w", "@shotlog/web"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

const server = spawn(
  process.execPath,
  ["--disable-warning=ExperimentalWarning", "--import", "tsx", "packages/server/src/index.ts", work],
  { cwd: root, stdio: "inherit", env: { ...process.env, SHOTLOG_PORT: String(port) } },
);
server.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => server.kill("SIGINT"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, url, body) {
  const r = await fetch(base + url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${await r.text()}`);
  return r.json();
}
const inboxEmpty = () => fs.readdirSync(inbox).filter((f) => f.endsWith(".json")).length === 0;

async function seed() {
  for (let i = 0; i < 100; i++) {
    try {
      await api("GET", "/api/health");
      if (inboxEmpty()) break;
    } catch {}
    await sleep(300);
  }
  const s = JSON.parse(fs.readFileSync(path.join(work, "demo-seed.json"), "utf8"));
  const existing = new Set((await api("GET", "/api/groups")).map((g) => g.name));
  for (const g of s.groups) {
    if (existing.has(g.name)) continue;
    await api("POST", "/api/groups", { name: g.name, kind: g.kind });
    for (const [p, label] of g.members) await api("POST", `/api/groups/${encodeURIComponent(g.name)}/members`, { path: p, label });
  }
  drop("sidecars-later");
  for (let i = 0; i < 100 && !inboxEmpty(); i++) await sleep(300);
  for (const f of s.fixed) await api("POST", `/api/cuts/${f.cut}/fixed`, { take_no: f.take, reason: f.reason });
  for (const n of s.notes) {
    const t = await api("GET", `/api/cuts/${n.cut}/takes/${n.take}`);
    await api("POST", `/api/assets/${t.asset.id}/annotations`, { text: n.text, time_sec: n.time_sec, author: n.author });
  }
  console.log(`[demo] seeded bundles, fixed takes and notes. Open ${base}`);
}
seed().catch((e) => console.error("[demo] seeding failed:", e.message));
