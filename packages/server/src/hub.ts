// One viewer serves every project: the registered ones (~/.shotlog/projects.json)
// plus any folder a launcher asks it to open. Each project keeps its own
// .shotlog/ data; databases open on first use.
import fs from "node:fs";
import path from "node:path";
import { dataPaths, type Config } from "./config.js";
import { openDb, type DB } from "./db.js";
import { backfillDurations, watchInbox } from "./ingest.js";
import { readRegistry } from "./registry.js";

export interface ProjectInfo {
  /** Short id used in URLs (the registered name, else the folder name). */
  key: string;
  name: string;
  folder: string;
}

export interface ProjectCtx extends ProjectInfo {
  cfg: Config;
  db: DB;
}

const norm = (p: string) => path.resolve(p).replaceAll("\\", "/");
const same = (a: string, b: string) => norm(a).toLowerCase() === norm(b).toLowerCase();

export class Hub {
  private list: ProjectInfo[] = [];
  private open = new Map<string, ProjectCtx & { stop: () => void }>();
  /** Project shown when a request names none (the one the viewer was started for). */
  defaultKey = "";

  constructor(
    private host: string,
    private port: number,
  ) {}

  /** Registered projects whose folder still exists, plus folders added this session. */
  projects(): ProjectInfo[] {
    for (const [name, folder] of Object.entries(readRegistry())) {
      if (!fs.existsSync(folder) || this.list.some((p) => same(p.folder, folder))) continue;
      this.list.push({ key: this.freeKey(name), name, folder: norm(folder) });
    }
    return this.list.filter((p) => fs.existsSync(p.folder));
  }

  /** Add a project folder (idempotent); returns its entry. */
  add(folder: string): ProjectInfo {
    const root = path.resolve(folder);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`folder does not exist: ${root}`);
    this.projects();
    const known = this.list.find((p) => same(p.folder, root));
    if (known) return known;
    const name = path.basename(root);
    const p = { key: this.freeKey(name), name, folder: norm(root) };
    this.list.push(p);
    return p;
  }

  find(key: string | undefined): ProjectInfo | undefined {
    const all = this.projects();
    const k = key ?? this.defaultKey;
    return all.find((p) => p.key === k) ?? all.find((p) => p.name.toLowerCase() === k.toLowerCase());
  }

  /** Open (once) the database of a project and start watching its inbox. */
  ctx(key: string | undefined): ProjectCtx | undefined {
    const p = this.find(key);
    if (!p) return undefined;
    const hit = this.open.get(p.key);
    if (hit) return hit;
    const cfg: Config = { project: path.resolve(p.folder), dataDir: path.join(path.resolve(p.folder), ".shotlog"), host: this.host, port: this.port };
    const paths = dataPaths(cfg);
    for (const d of [paths.thumbs, paths.inbox, paths.processed, paths.failed]) fs.mkdirSync(d, { recursive: true });
    const db = openDb(paths.db);
    void backfillDurations(cfg, db);
    const stop = watchInbox(cfg, db);
    const c = { ...p, cfg, db, stop };
    this.open.set(p.key, c);
    return c;
  }

  close() {
    for (const c of this.open.values()) {
      c.stop();
      c.db.close();
    }
    this.open.clear();
  }

  private freeKey(name: string) {
    const base = name.trim().replace(/[\\/?#%&"<>\s]+/g, "_") || "project";
    let k = base;
    for (let i = 2; this.list.some((p) => p.key === k); i++) k = `${base}-${i}`;
    return k;
  }
}
