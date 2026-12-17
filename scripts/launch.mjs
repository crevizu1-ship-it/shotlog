// shotlog.bat runs this: build if needed, then open the project in the one shared viewer
// (starting it if none runs). Ports 7420-7439 are picked automatically.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";

const root = path.resolve(import.meta.dirname, "..");
const win = process.platform === "win32";
const npm = win ? "npm.cmd" : "npm";
const run = (args) => spawnSync(npm, args, { cwd: root, stdio: "inherit", shell: win }).status === 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pickProject() {
  let p = process.argv[2] || process.env.SHOTLOG_PROJECT || process.cwd();
  p = path.resolve(p.replace(/^"|"$/g, ""));
  while (path.relative(root, p) === "" || !fs.existsSync(p) || !fs.statSync(p).isDirectory()) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question("프로젝트 폴더 경로를 입력하세요 (폴더를 이 창에 끌어다 놓아도 됩니다): ")).trim();
    rl.close();
    if (!a) process.exit(1);
    p = path.resolve(a.replace(/^"|"$/g, ""));
  }
  return p;
}

const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

async function probe(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/project`, { signal: AbortSignal.timeout(800) });
    if (!r.ok) return "?";
    const j = await r.json();
    return j.project ? { project: j.project, build: j.build ?? null, hub: !!j.hub } : "?";
  } catch (e) {
    return e?.cause?.code === "ECONNREFUSED" || e?.name === "TimeoutError" ? null : "?";
  }
}

async function openIn(port, folder) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/projects/open`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-shotlog": "open" },
      body: JSON.stringify({ folder }),
    });
    if (!r.ok) return null;
    const j = await r.json();
    return `http://127.0.0.1:${port}/?project=${encodeURIComponent(j.key)}`;
  } catch {
    return null;
  }
}

function open(url) {
  if (process.env.SHOTLOG_NO_OPEN) return console.log(`[shotlog] (브라우저 열기 생략) ${url}`);
  if (win) spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
  else spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
}

const project = await pickProject();
console.log(`[shotlog] 프로젝트: ${project}`);

if (!fs.existsSync(path.join(root, "node_modules"))) {
  console.log("[shotlog] 처음 실행: 패키지 설치 중…");
  if (!run(["install"])) process.exit(1);
}
const built = ["packages/server/dist/index.js", "packages/server/dist/mcp.js", "packages/web/dist/index.html"].every((f) =>
  fs.existsSync(path.join(root, f)),
);
if (!built || process.argv.includes("--build")) {
  console.log("[shotlog] 빌드 중…");
  if (!run(["run", "build"])) process.exit(1);
}

const entry = path.join(root, "packages/server/dist/index.js");
const st = fs.statSync(entry);
const current = `${st.size}-${Math.round(st.mtimeMs)}`;

// One viewer serves every project: reuse a running current one, replace older ones (keeping their projects).
const keep = [];
// SHOTLOG_PORTS=7450-7469 moves the range (for trying things out next to a running viewer).
const [FROM, TO] = (process.env.SHOTLOG_PORTS ?? "7420-7439").split("-").map(Number);
let port = Number(process.env.SHOTLOG_PORT) || 0;
if (!port) {
  for (let p = FROM; p <= TO; p++) {
    let who = await probe(p);
    if (who && who !== "?") {
      if (who.hub && who.build === current) {
        const url = await openIn(p, project);
        if (url) {
          console.log("[shotlog] 이미 켜진 화면에 이 프로젝트를 열었습니다.");
          open(url);
          process.exit(0);
        }
      }
      console.log("[shotlog] 예전 버전 화면을 새 버전으로 바꿉니다.");
      if (who.hub) {
        const list = await fetch(`http://127.0.0.1:${p}/api/projects`).then((r) => r.json()).catch(() => null);
        for (const x of list?.projects ?? []) keep.push(x.folder);
      } else keep.push(who.project);
      await fetch(`http://127.0.0.1:${p}/api/shutdown`, { method: "POST", headers: { "x-shotlog": "shutdown" } }).catch(() => {});
      for (let i = 0; i < 15 && who; i++) {
        await sleep(200);
        who = await probe(p);
      }
      if (who) {
        console.log("[shotlog] 예전 화면 창이 스스로 꺼지지 않아요. 그 검은 창은 닫아도 됩니다.");
        continue;
      }
    }
    if (who === null && !port) port = p;
  }
}
if (!port) {
  console.error("[shotlog] 화면을 띄울 자리가 없습니다 (7420-7439 모두 사용 중).");
  process.exit(1);
}

const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(root, "packages/server/dist/index.js"), project], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    SHOTLOG_PORT: String(port),
    SHOTLOG_PROJECT: project,
    SHOTLOG_ALSO: keep.filter((k) => !same(k, project)).join("|"),
  },
});
server.on("exit", (code) => process.exit(code ?? 0));
let url = `http://127.0.0.1:${port}`;
for (let i = 0; i < 50; i++) {
  await sleep(200);
  const who = await probe(port);
  if (who && who !== "?") {
    url = (await openIn(port, project)) ?? url;
    break;
  }
}
console.log("[shotlog] 화면을 열었습니다. 다른 프로젝트의 shotlog.bat도 이 화면에 함께 열립니다. (이 창을 닫으면 꺼집니다)");
open(url);
