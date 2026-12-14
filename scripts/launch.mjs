// shotlog.bat runs this: build if needed, start the viewer for a project
// folder, open the browser. One server per project; ports 7420-7439.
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
    return r.ok ? ((await r.json()).project ?? "?") : "?";
  } catch (e) {
    return e?.cause?.code === "ECONNREFUSED" || e?.name === "TimeoutError" ? null : "?";
  }
}

function open(url) {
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

let port = Number(process.env.SHOTLOG_PORT) || 0;
if (!port) {
  for (let p = 7420; p < 7440; p++) {
    const who = await probe(p);
    if (who && who !== "?" && same(who, project)) {
      console.log(`[shotlog] 이미 실행 중: http://127.0.0.1:${p}`);
      open(`http://127.0.0.1:${p}`);
      process.exit(0);
    }
    if (who === null) {
      port = p;
      break;
    }
  }
}
if (!port) {
  console.error("[shotlog] 빈 포트(7420-7439)가 없습니다.");
  process.exit(1);
}

const url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(root, "packages/server/dist/index.js"), project], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, SHOTLOG_PORT: String(port), SHOTLOG_PROJECT: project },
});
server.on("exit", (code) => process.exit(code ?? 0));
for (let i = 0; i < 50; i++) {
  await sleep(200);
  if ((await probe(port)) && (await probe(port)) !== "?") break;
}
console.log(`[shotlog] ${url}  (이 창을 닫으면 꺼집니다)`);
open(url);
