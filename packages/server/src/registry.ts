// Project registry: which folders have shotlog switched on, by name.
// %USERPROFILE%\.shotlog\projects.json  { "projects": { "my_video": "D:/projects/my_video" } }
// SHOTLOG_REGISTRY overrides the file (tests).
//
// shotlog is opt-in per project: the MCP server only reads or writes a folder
// that is registered here, named by SHOTLOG_PROJECT (a per-project .mcp.json),
// or already has a .shotlog/ folder. Anything else is "not activated" and
// nothing is written.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const registryFile = () => process.env.SHOTLOG_REGISTRY ?? path.join(os.homedir(), ".shotlog", "projects.json");

export function readRegistry(): Record<string, string> {
  try {
    const j = JSON.parse(fs.readFileSync(registryFile(), "utf8")) as { projects?: Record<string, string> };
    return j.projects ?? {};
  } catch {
    return {};
  }
}

const NAME = /^[\p{L}\p{N}_ .-]{1,64}$/u;

export function registerProject(name: string, folder: string) {
  const n = name.trim();
  if (!NAME.test(n)) throw new Error("project name: 1-64 letters, digits, space, _ . -");
  const root = path.resolve(folder);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`folder does not exist: ${root}`);
  const projects = readRegistry();
  projects[n] = root.replaceAll("\\", "/");
  const file = registryFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ projects }, null, 2) + "\n");
  fs.renameSync(tmp, file);
  fs.mkdirSync(path.join(root, ".shotlog", "inbox"), { recursive: true });
  return { name: n, folder: projects[n] };
}

export class NotActivated extends Error {}

/** A folder set up for shotlog: has .shotlog/ (but not the registry's own folder in the home dir). */
function isSetUp(root: string) {
  const data = path.join(root, ".shotlog");
  return fs.existsSync(data) && !same(data, path.dirname(registryFile()));
}

const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/**
 * Folder for a tool call. `p` is a registered name or a folder path. Without
 * one: SHOTLOG_PROJECT, else the current folder if it has .shotlog/.
 */
export function resolveProject(p?: string): string {
  const reg = readRegistry();
  const arg = p?.trim();
  if (arg) {
    const byName = Object.entries(reg).find(([n]) => n.toLowerCase() === arg.toLowerCase());
    if (byName) return path.resolve(byName[1]);
    const root = path.resolve(arg);
    const known = Object.values(reg).some((f) => same(f, root)) || isSetUp(root);
    if (fs.existsSync(root) && known) return root;
    throw new NotActivated(
      `shotlog is not activated for "${arg}". Registered projects: ${Object.keys(reg).join(", ") || "none"}. Ask the user before calling register_project.`,
    );
  }
  if (process.env.SHOTLOG_PROJECT) return path.resolve(process.env.SHOTLOG_PROJECT);
  if (isSetUp(process.cwd())) return process.cwd();
  throw new NotActivated(
    "shotlog is not activated for this project: pass `project` (a registered name). Nothing was recorded.",
  );
}
