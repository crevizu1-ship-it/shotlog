// install-project.bat <folder>: hook a video project folder up to shotlog.
//  - <folder>/shotlog.bat     opens the viewer for that folder
//  - <folder>/.mcp.json       adds the "shotlog" MCP server (merged, other servers kept)
//  - <folder>/.shotlog/inbox  created
// Nothing else in the folder is touched. A file it changes is backed up first
// as <name>.bak-<timestamp>.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const win = process.platform === "win32";
const arg = process.argv[2];
if (!arg) {
  console.error("사용법: install-project.bat \"D:\\경로\\프로젝트폴더\"");
  process.exit(1);
}
const dir = path.resolve(arg.replace(/^"|"$/g, ""));
if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
  console.error(`폴더가 없습니다: ${dir}`);
  process.exit(1);
}

const need = ["packages/server/dist/mcp.js", "packages/server/dist/index.js", "packages/web/dist/index.html"];
if (!need.every((f) => fs.existsSync(path.join(root, f)))) {
  const ok = spawnSync(win ? "npm.cmd" : "npm", ["run", "build"], { cwd: root, stdio: "inherit", shell: win }).status === 0;
  if (!ok) process.exit(1);
}

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
const backup = (f) => {
  if (fs.existsSync(f)) {
    const b = `${f}.bak-${stamp}`;
    fs.copyFileSync(f, b);
    return b;
  }
  return null;
};
const changed = [];

// 1. launcher
const bat = path.join(dir, "shotlog.bat");
const batText = `@echo off\r\nrem Opens the shotlog viewer for this folder.\r\ncall "${path.join(root, "shotlog.bat")}" "%~dp0."\r\n`;
if (!fs.existsSync(bat) || fs.readFileSync(bat, "utf8") !== batText) {
  const b = backup(bat);
  fs.writeFileSync(bat, batText);
  changed.push(`shotlog.bat${b ? ` (이전 파일 백업: ${path.basename(b)})` : ""}`);
}

// 2. .mcp.json (merge)
const mcpFile = path.join(dir, ".mcp.json");
let mcp = {};
if (fs.existsSync(mcpFile)) {
  try {
    mcp = JSON.parse(fs.readFileSync(mcpFile, "utf8"));
  } catch (e) {
    console.error(`.mcp.json 을 읽을 수 없어 건드리지 않았습니다: ${e.message}`);
    process.exit(1);
  }
}
const entry = {
  command: "node",
  args: ["--disable-warning=ExperimentalWarning", path.join(root, "packages/server/dist/mcp.js").replaceAll("\\", "/")],
  env: { SHOTLOG_PROJECT: dir.replaceAll("\\", "/") },
};
mcp.mcpServers ??= {};
if (JSON.stringify(mcp.mcpServers.shotlog) !== JSON.stringify(entry)) {
  const b = backup(mcpFile);
  mcp.mcpServers.shotlog = entry;
  fs.writeFileSync(mcpFile, JSON.stringify(mcp, null, 2) + "\n");
  changed.push(`.mcp.json${b ? ` (다른 서버 설정 유지, 백업: ${path.basename(b)})` : ""}`);
}

// 3. data folder
const inbox = path.join(dir, ".shotlog", "inbox");
if (!fs.existsSync(inbox)) {
  fs.mkdirSync(inbox, { recursive: true });
  changed.push(".shotlog/");
}

console.log(`[shotlog] ${dir}`);
console.log(changed.length ? changed.map((c) => `  + ${c}`).join("\n") : "  이미 설치되어 있습니다.");
console.log("  Claude Code를 이 폴더에서 새로 열면 shotlog 도구를 쓸 수 있습니다 (처음 한 번 MCP 서버 사용을 허용).");
console.log("  화면: 이 폴더의 shotlog.bat 더블클릭.");
