import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataPaths } from "./config.js";
import type { Hub, ProjectCtx } from "./hub.js";
import { scanInbox } from "./ingest.js";
import { addMember, createGroup, GroupError, placeGroup, removeMember, resetGroupPlaces, updateGroup } from "./groups.js";
import { checkInputs } from "./inspect.js";
import {
  addAnnotation,
  addPin,
  compareRuns,
  deleteAnnotation,
  getAsset,
  getGroupView,
  getRun,
  getTake,
  listAnnotations,
  listCuts,
  listGroups,
  listPins,
  listRuns,
  listTakes,
  listTakeGroups,
  updateTakeGroup,
  createTakeGroup,
  setTakeGroup,
  deleteTakeGroup,
  setConti,
  setFixed,
  setNote,
  insertCut,
  setScene,
  linkRecord,
  listRecords,
  placeRecord,
  resetRecordPlaces,
  moveCut,
  removeCut,
  blockCut,
  ValidationError,
} from "./query.js";

/** Identifies the server code that is running, so a launcher can tell an old viewer from a current one. */
export function buildStamp(file: string): string {
  try {
    const st = fs.statSync(file);
    return `${st.size}-${Math.round(st.mtimeMs)}`;
  } catch {
    return "unknown";
  }
}
const BUILD = buildStamp(process.argv[1] ?? "");
import { STAGES } from "./types.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".ico": "image/x-icon",
};

/**
 * Built web viewer: SHOTLOG_WEB_DIR, else web/ next to this file (plugin
 * bundle), else packages/web/dist (same relative spot from src/ and dist/).
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST =
  [process.env.SHOTLOG_WEB_DIR, path.join(HERE, "web"), path.resolve(HERE, "../../web/dist")].find(
    (d): d is string => !!d && fs.existsSync(path.join(d, "index.html")),
  ) ?? path.resolve(HERE, "../../web/dist");

class HttpError extends Error {
  constructor(
    public status: number,
    msg: string,
  ) {
    super(msg);
  }
}

function json(res: http.ServerResponse, status: number, body: unknown) {
  sendJson(res, status, body, "");
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, prefix: string) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  let text = JSON.stringify(body);
  if (prefix) text = text.replace(/"\/api\/(thumbs|files)\//g, `"${prefix}/api/$1/`);
  res.end(text);
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, "body too large");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, "body must be a JSON object");
  }
}

/** Serve a file with HTTP Range support (needed for video seeking). */
function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, cache = "no-cache") {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error();
  } catch {
    throw new HttpError(404, "file not found");
  }
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : stat.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, stat.size - 1);
    if (start > end) {
      res.writeHead(416, { "content-range": `bytes */${stat.size}` }).end();
      return;
    }
    res.writeHead(206, {
      "content-type": type,
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${stat.size}`,
      "accept-ranges": "bytes",
      "cache-control": cache,
    });
    if (req.method === "HEAD") return void res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "content-type": type, "content-length": stat.size, "accept-ranges": "bytes", "cache-control": cache });
  if (req.method === "HEAD") return void res.end();
  fs.createReadStream(file).pipe(res);
}

function intParam(v: string | undefined, name: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${name} must be a positive integer`);
  return n;
}

/**
 * One viewer for every project. Project data lives under /p/<key>/api/…; plain /api/… means the
 * viewer's default project. /api/projects lists them; a launcher adds a folder with POST /api/projects/open.
 */
export function createServer(hub: Hub) {
  async function route(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    let parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const method = req.method ?? "GET";
    let key: string | undefined;
    if (parts[0] === "p" && parts[1] && parts[2] === "api") {
      key = parts[1];
      parts = parts.slice(2);
    }
    if (parts[0] !== "api") return serveWeb(req, res, url.pathname);
    const [, a, b] = parts;

    if (method === "GET" && a === "health") return json(res, 200, { ok: true, name: "shotlog" });
    // Lets a launcher find, reuse or replace this viewer. The custom header keeps web pages from calling the
    // changing routes (they would need CORS).
    if (method === "POST" && a === "shutdown" && req.headers["x-shotlog"] === "shutdown") {
      json(res, 200, { ok: true });
      setTimeout(() => process.exit(0), 100);
      return;
    }
    if (!key && a === "projects") {
      if (method === "GET" && !b) return json(res, 200, { default: hub.defaultKey, projects: hub.projects() });
      if (method === "POST" && b === "open" && req.headers["x-shotlog"] === "open") {
        const body = await readBody(req);
        if (typeof body.folder !== "string") throw new HttpError(400, "folder is required");
        try {
          return json(res, 200, hub.add(body.folder));
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
    }
    const ctx = hub.ctx(key);
    if (!ctx) throw new HttpError(404, `no project ${key ?? ""}`);
    return projectRoute(ctx, key ? `/p/${encodeURIComponent(ctx.key)}` : "", req, res, url, parts, method);
  }

  async function projectRoute(
    ctx: ProjectCtx,
    prefix: string,
    req: http.IncomingMessage,
    res0: http.ServerResponse,
    url: URL,
    parts: string[],
    method: string,
  ) {
    const { cfg, db } = ctx;
    const paths = dataPaths(cfg);
    const q = (k: string) => url.searchParams.get(k) ?? undefined;
    const [, a, b, c] = parts;
    // File and thumbnail links in answers point at this project's own routes.
    const res = res0;
    const json = (r: http.ServerResponse, status: number, body: unknown) => sendJson(r, status, body, prefix);

    if (method === "GET" && a === "project")
      return json(res, 200, { project: cfg.project, dataDir: cfg.dataDir, build: BUILD, hub: true, key: ctx.key, name: ctx.name });

    if (a === "runs") {
      if (method === "GET" && !b) {
        const limit = q("limit") ? intParam(q("limit"), "limit") : undefined;
        return json(res, 200, listRuns(db, { cut: q("cut"), model: q("model"), provider: q("provider"), stage: q("stage"), limit }));
      }
      const id = intParam(b, "run id");
      if (method === "GET" && !c) {
        const run = getRun(db, id);
        return run ? json(res, 200, run) : json(res, 404, { error: "run not found" });
      }
      if ((method === "PUT" || method === "POST") && c === "note") {
        const body = await readBody(req);
        const note = body.note == null || body.note === "" ? null : String(body.note);
        if (!setNote(db, id, note)) throw new HttpError(404, "run not found");
        return json(res, 200, getRun(db, id));
      }
    }

    if (method === "GET" && a === "compare") {
      const out = compareRuns(db, intParam(q("a"), "a"), intParam(q("b"), "b"));
      return out ? json(res, 200, out) : json(res, 404, { error: "run not found" });
    }

    // { cuts: [...], scene: "1" | "" | null, name? }
    if (a === "scenes" && method === "POST") {
      const body = await readBody(req);
      const cuts = (Array.isArray(body.cuts) ? body.cuts : []).map(String);
      if (!cuts.length || body.scene === undefined) throw new HttpError(400, "cuts and scene are required");
      try {
        return json(res, 200, setScene(db, cuts, body.scene == null ? null : String(body.scene), body.name === undefined ? undefined : body.name == null ? null : String(body.name)));
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }

    if (a === "records") {
      if (method === "GET" && !b) return json(res, 200, listRecords(db));
      if (method === "POST" && b === "place") {
        const body = await readBody(req);
        const num = (v: unknown) => (v == null ? null : Number(v));
        placeRecord(db, String(body.key ?? ""), num(body.ax), num(body.ay));
        return json(res, 200, { ok: true });
      }
      // { records: [...], action: attach | detach | auto, cut? }
      if (method === "POST" && b === "link") {
        const body = await readBody(req);
        const records = (Array.isArray(body.records) ? body.records : []).map(String);
        if (!records.length || !["attach", "detach", "auto"].includes(String(body.action))) throw new HttpError(400, "records and action are required");
        if (body.action === "attach" && !body.cut) throw new HttpError(400, "cut is required");
        try {
          for (const r of records) linkRecord(db, r, body.action === "auto" ? "auto" : { cut: body.action === "attach" ? String(body.cut) : null });
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
        return json(res, 200, { ok: true });
      }
    }

    if (a === "cuts") {
      if (method === "GET" && !b) return json(res, 200, listCuts(db));
      if (method === "POST" && b === "insert") {
        const body = await readBody(req);
        try {
          const id = insertCut(db, body.after == null ? null : String(body.after), body.title == null ? null : String(body.title));
          return json(res, 201, { id });
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      if (method === "POST" && b && ["remove", "restore", "block", "unblock", "move"].includes(c ?? "")) {
        const body = c === "move" ? await readBody(req) : {};
        try {
          if (c === "remove" || c === "restore") removeCut(db, b, c === "remove");
          else if (c === "block" || c === "unblock") blockCut(db, b, c === "block");
          else moveCut(db, b, body.after == null ? null : String(body.after));
          return json(res, 200, { ok: true });
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      if ((method === "PUT" || method === "PATCH") && c === "conti") {
        const body = await readBody(req);
        const field = (k: string) => (body[k] === undefined ? undefined : body[k] == null ? null : String(body[k]));
        try {
          return json(res, 200, setConti(db, b, { dialogue: field("dialogue"), note: field("note") }) ?? {});
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
      }
      if (method === "GET" && c === "takes" && !parts[4]) return json(res, 200, listTakes(db, b));
      if (method === "GET" && c === "takes") {
        const t = getTake(db, b, intParam(parts[4], "take number"));
        return t ? json(res, 200, t) : json(res, 404, { error: "take not found" });
      }
      if (method === "POST" && c === "fixed") {
        const body = await readBody(req);
        try {
          const pin = setFixed(db, b, intParam(String(body.take_no), "take_no"), {
            stage: typeof body.stage === "string" ? body.stage : undefined,
            reason: body.reason == null ? null : String(body.reason),
          });
          return json(res, 201, pin);
        } catch (e) {
          throw new HttpError(404, (e as Error).message);
        }
      }
    }

    if (a === "assets" && c === "annotations") {
      const assetId = intParam(b, "asset id");
      if (method === "GET") return json(res, 200, listAnnotations(db, assetId));
      if (method === "POST") {
        const body = await readBody(req);
        try {
          return json(
            res,
            201,
            addAnnotation(db, {
              asset_id: assetId,
              kind: body.kind as string | undefined,
              text: body.text as string | undefined,
              strokes: body.strokes,
              time_sec: body.time_sec as number | undefined,
              author: body.author as string | undefined,
            }),
          );
        } catch (e) {
          if (e instanceof ValidationError) throw new HttpError(400, e.message);
          throw e;
        }
      }
    }
    if (method === "DELETE" && a === "annotations") {
      if (!deleteAnnotation(db, intParam(b, "annotation id"))) throw new HttpError(404, "annotation not found");
      return json(res, 200, { ok: true });
    }

    if (a === "take-groups") {
      if (method === "GET" && !b) return json(res, 200, listTakeGroups(db, url.searchParams.get("cut") ?? undefined));
      const takesOf = (body: Record<string, unknown>) =>
        (Array.isArray(body.takes) ? body.takes : []).map((t) => {
          const o = t as { cut?: unknown; take_no?: unknown };
          return { cut: String(o.cut), take_no: Number(o.take_no) };
        });
      if (method === "POST" && !b) {
        const body = await readBody(req);
        const g = createTakeGroup(db, {
          cut: String(body.cut ?? ""),
          label: String(body.label ?? ""),
          color: body.color == null ? null : String(body.color),
          created_by: "user",
          takes: takesOf(body),
        });
        return json(res, 201, g);
      }
      if (method === "POST" && b === "ungroup") {
        const body = await readBody(req);
        return json(res, 200, { moved: setTakeGroup(db, takesOf(body), null) });
      }
      if (method === "POST" && b && c === "takes") {
        const body = await readBody(req);
        return json(res, 200, { moved: setTakeGroup(db, takesOf(body), intParam(b, "take group id")) });
      }
      if (method === "DELETE" && b && !c) return json(res, 200, { deleted: deleteTakeGroup(db, intParam(b, "take group id")) });
      if ((method === "PATCH" || method === "PUT") && b && !c) {
        const body = await readBody(req);
        const g = updateTakeGroup(db, intParam(b, "take group id"), {
          label: typeof body.label === "string" ? body.label : undefined,
          color: body.color === undefined ? undefined : body.color == null ? null : String(body.color),
          collapsed: typeof body.collapsed === "boolean" ? body.collapsed : undefined,
        });
        return g ? json(res, 200, g) : json(res, 404, { error: "take group not found" });
      }
    }

    if (a === "groups") {
      try {
        if (method === "GET" && !b) return json(res, 200, listGroups(db));
        if (method === "POST" && b === "reset-places") return json(res, 200, { reset: resetGroupPlaces(db) + resetRecordPlaces(db) });
        if ((method === "PATCH" || method === "PUT") && c === "place") {
          const body = await readBody(req);
          const num = (v: unknown) => (v == null ? null : Number(v));
          placeGroup(db, b, num(body.ax), num(body.ay));
          return json(res, 200, getGroupView(db, b));
        }
        if (method === "POST" && !b) {
          const body = await readBody(req);
          const g = createGroup(db, body as Parameters<typeof createGroup>[1]);
          return json(res, 201, getGroupView(db, g.id));
        }
        if (method === "GET" && !c) {
          const g = getGroupView(db, b);
          return g ? json(res, 200, g) : json(res, 404, { error: "bundle not found" });
        }
        if ((method === "PATCH" || method === "PUT") && !c) {
          const body = await readBody(req);
          const g = updateGroup(db, b, body as Parameters<typeof updateGroup>[2]);
          return json(res, 200, getGroupView(db, g.id));
        }
        if (method === "POST" && c === "members") {
          const body = await readBody(req);
          await addMember(cfg, db, b, {
            path: typeof body.path === "string" ? body.path : undefined,
            asset_id: body.asset_id == null ? undefined : Number(body.asset_id),
            label: body.label == null ? undefined : String(body.label),
            order: body.order == null ? undefined : Number(body.order),
          });
          return json(res, 200, getGroupView(db, b));
        }
        if (method === "DELETE" && c === "members") {
          await removeMember(cfg, db, b, { asset_id: intParam(parts[4], "asset id") });
          return json(res, 200, getGroupView(db, b));
        }
      } catch (e) {
        if (e instanceof GroupError) throw new HttpError(/^no bundle|not found/.test(e.message) ? 404 : 400, e.message);
        throw e;
      }
    }

    if (method === "POST" && a === "check-inputs") {
      const body = await readBody(req);
      if (!Array.isArray(body.paths) || body.paths.some((p) => typeof p !== "string")) throw new HttpError(400, "paths must be an array of strings");
      return json(res, 200, await checkInputs(cfg, db, body.paths as string[]));
    }

    if (a === "pins") {
      if (method === "GET") return json(res, 200, listPins(db, { cut: q("cut"), history: q("history") === "1" }));
      if (method === "POST") {
        const body = await readBody(req);
        const cut = typeof body.cut === "string" && body.cut ? body.cut : null;
        const stage = typeof body.stage === "string" ? body.stage : null;
        if (!cut) throw new HttpError(400, "cut is required");
        if (!stage || !STAGES.includes(stage as never)) throw new HttpError(400, `stage must be one of ${STAGES.join(", ")}`);
        const assetId = intParam(String(body.asset_id), "asset_id");
        if (!getAsset(db, assetId)) throw new HttpError(404, "asset not found");
        return json(res, 201, addPin(db, { cut, stage, asset_id: assetId, reason: body.reason == null ? null : String(body.reason) }));
      }
    }

    if ((method === "GET" || method === "HEAD") && (a === "thumbs" || a === "files")) {
      const asset = getAsset(db, intParam(b, "asset id"));
      if (!asset) throw new HttpError(404, "asset not found");
      if (a === "thumbs") {
        if (!asset.thumb) throw new HttpError(404, "no thumbnail");
        return sendFile(req, res, path.join(paths.thumbs, asset.thumb), "public, max-age=31536000, immutable");
      }
      if (!asset.path) throw new HttpError(404, "asset has no local file");
      return sendFile(req, res, path.resolve(cfg.project, asset.path));
    }

    if (method === "POST" && a === "ingest") return json(res, 200, await scanInbox(cfg, db));

    throw new HttpError(404, "not found");
  }

  function serveWeb(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    if (!fs.existsSync(WEB_DIST)) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("shotlog server is running. Web viewer not built: run `npm run build -w @shotlog/web` (or use `npm run dev:web`).\n");
      return;
    }
    const file = path.resolve(WEB_DIST, "." + pathname);
    const inside = file.startsWith(WEB_DIST + path.sep) || file === WEB_DIST;
    if (inside && fs.existsSync(file) && fs.statSync(file).isFile()) return sendFile(req, res, file);
    return sendFile(req, res, path.join(WEB_DIST, "index.html")); // SPA fallback
  }

  return http.createServer((req, res) => {
    route(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error("[shotlog]", e);
      if (!res.headersSent) json(res, status, { error: (e as Error).message });
      else res.end();
    });
  });
}
