// Start (or find) the web viewer for a project folder, from the MCP server.
// One viewer for all projects (ports 7420-7439); it keeps running after the MCP
// session ends, like shotlog.bat.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** server.mjs in the plugin bundle, else the compiled dist/index.js. */
function serverEntry(): string {
  for (const f of [path.join(HERE, "server.mjs"), path.join(HERE, "index.js"), path.resolve(HERE, "../dist/index.js")])
    if (fs.existsSync(f)) return f;
  throw new Error("viewer server not built (run npm run build)");
}

interface Live {
  project: string;
  build: string | null;
  hub: boolean;
}
async function probe(port: number): Promise<Live | null | "?"> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/project`, { signal: AbortSignal.timeout(800) });
    if (!r.ok) return "?";
    const j = (await r.json()) as { project?: string; build?: string; hub?: boolean };
    return j.project ? { project: j.project, build: j.build ?? null, hub: !!j.hub } : "?";
  } catch (e) {
    const code = (e as { cause?: { code?: string } })?.cause?.code;
    return code === "ECONNREFUSED" || (e as Error)?.name === "TimeoutError" ? null : "?";
  }
}

export function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  spawn(cmd, args as string[], { detached: true, stdio: "ignore" }).unref();
}

async function openIn(port: number, project: string): Promise<string | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/projects/open`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-shotlog": "open" },
      body: JSON.stringify({ folder: project }),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { key: string };
    return `http://127.0.0.1:${port}/?project=${encodeURIComponent(j.key)}`;
  } catch {
    return null;
  }
}

/**
 * One viewer serves every project. Reuse a running current one (adding this project to it);
 * replace older viewers, keeping their projects; otherwise start one on the first free port.
 */
export async function startViewer(project: string): Promise<{ url: string; started: boolean }> {
  const entry = serverEntry();
  const st = fs.statSync(entry);
  const current = `${st.size}-${Math.round(st.mtimeMs)}`;
  const keep: string[] = [];
  // SHOTLOG_PORTS=7450-7469 moves the range (for trying things out next to a running viewer).
  const [from, to] = (process.env.SHOTLOG_PORTS ?? "7420-7439").split("-").map(Number);
  let free = 0;
  for (let p = from; p <= to; p++) {
    let who = await probe(p);
    if (who && who !== "?") {
      if (who.hub && who.build === current) {
        const url = await openIn(p, project);
        if (url) return { url, started: false };
      }
      // An older viewer: note its projects, ask it to stop, and start the current one instead.
      if (who.hub) {
        const list = await fetch(`http://127.0.0.1:${p}/api/projects`).then((r) => r.json() as Promise<{ projects: { folder: string }[] }>).catch(() => null);
        for (const x of list?.projects ?? []) keep.push(x.folder);
      } else keep.push(who.project);
      await fetch(`http://127.0.0.1:${p}/api/shutdown`, { method: "POST", headers: { "x-shotlog": "shutdown" } }).catch(() => {});
      for (let i = 0; i < 15 && who; i++) {
        await new Promise((r) => setTimeout(r, 200));
        who = await probe(p);
      }
    }
    if (who === null && !free) free = p;
  }
  if (!free) throw new Error("no free port in 7420-7439");
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", entry, project], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, SHOTLOG_PORT: String(free), SHOTLOG_PROJECT: project, SHOTLOG_ALSO: keep.filter((k) => !same(k, project)).join("|") },
    windowsHide: true,
  });
  child.unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const who = await probe(free);
    if (who && who !== "?") return { url: (await openIn(free, project)) ?? `http://127.0.0.1:${free}`, started: true };
  }
  throw new Error("viewer did not start");
}
