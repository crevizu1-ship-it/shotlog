// npm run demo: copy the sample project to .demo/, drop its sidecars into the
// inbox, build the web viewer and start the server on it.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "fixtures/sample-project");
const work = path.join(root, ".demo/sample-project");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

fs.rmSync(work, { recursive: true, force: true });
fs.cpSync(src, work, { recursive: true, filter: (p) => !p.includes(`${path.sep}.shotlog`) });
const inbox = path.join(work, ".shotlog/inbox");
fs.mkdirSync(inbox, { recursive: true });
for (const f of fs.readdirSync(path.join(work, "sidecars"))) fs.copyFileSync(path.join(work, "sidecars", f), path.join(inbox, f));

if (!process.argv.includes("--no-build")) {
  const b = spawnSync(npm, ["run", "build", "-w", "@shotlog/web"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

const server = spawn(
  process.execPath,
  ["--disable-warning=ExperimentalWarning", "--import", "tsx", "packages/server/src/index.ts", work],
  { cwd: root, stdio: "inherit" },
);
server.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => server.kill("SIGINT"));
