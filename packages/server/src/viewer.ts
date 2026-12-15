// Start (or find) the web viewer for a project folder, from the MCP server.
// One viewer per project on ports 7420-7439; it keeps running after the MCP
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

const builds: Record<number, string | null> = {};
async function probe(port: number): Promise<string | null | "?"> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/project`, { signal: AbortSignal.timeout(800) });
    if (!r.ok) return "?";
    const j = (await r.json()) as { project?: string; build?: string };
    builds[port] = j.build ?? null;
    return j.project ?? "?";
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

export async function startViewer(project: string): Promise<{ url: string; started: boolean }> {
  const entry = serverEntry();
  const st = fs.statSync(entry);
  const current = `${st.size}-${Math.round(st.mtimeMs)}`;
  let free = 0;
  for (let p = 7420; p < 7440; p++) {
    let who = await probe(p);
    if (who && who !== "?" && same(who, project)) {
      if (builds[p] === current) return { url: `http://127.0.0.1:${p}`, started: false };
      // An older viewer of this project: ask it to stop so the current one takes its place.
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
    env: { ...process.env, SHOTLOG_PORT: String(free), SHOTLOG_PROJECT: project },
    windowsHide: true,
  });
  child.unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const who = await probe(free);
    if (who && who !== "?") return { url: `http://127.0.0.1:${free}`, started: true };
  }
  throw new Error("viewer did not start");
}
