// shotlog MCP server (stdio). Registered by the plugin's .mcp.json so any
// Claude Code session can log generations, read takes and write notes.
// Opt-in per project (see registry.ts): the tool's `project` argument (a
// registered name or folder), else SHOTLOG_PROJECT, else the current folder if
// it has .shotlog/. Anything else returns "not activated" and writes nothing.
// stdout carries the MCP protocol: all logging goes to stderr.
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { dataPaths, type Config } from "./config.js";
import { openDb, type DB } from "./db.js";
import { writeAndIngest } from "./ingest.js";
import { checkInputs } from "./inspect.js";
import { addMember, createGroup, GROUP_KINDS, removeMember, updateGroup } from "./groups.js";
import { addAnnotation, getAsset, getGroupView, getTake, listCuts, listGroups, listTakes, setFixed, type TakeView } from "./query.js";
import { ORIGINS, PROVIDERS, ROLES, STAGES } from "./types.js";
import { openBrowser, startViewer } from "./viewer.js";
import { NotActivated, readRegistry, registerProject, registryFile, resolveProject } from "./registry.js";

const open = new Map<string, { cfg: Config; db: DB }>();

function project(p?: string) {
  const root = resolveProject(p);
  let hit = open.get(root);
  if (!hit) {
    if (!fs.existsSync(root)) throw new Error(`project folder does not exist: ${root}`);
    const cfg: Config = { project: root, dataDir: path.join(root, ".shotlog"), host: "127.0.0.1", port: 0 };
    hit = { cfg, db: openDb(dataPaths(cfg).db) };
    open.set(root, hit);
  }
  return hit;
}

const ok = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const err = (e: unknown) =>
  e instanceof NotActivated
    ? { content: [{ type: "text" as const, text: e.message }] }
    : { content: [{ type: "text" as const, text: `Error: ${(e as Error).message}` }], isError: true };

function wrap<A>(fn: (a: A) => unknown | Promise<unknown>) {
  return async (a: A) => {
    try {
      return ok(await fn(a));
    } catch (e) {
      return err(e);
    }
  };
}

/** Compact take for lists (full detail via get_take). */
function takeSummary(t: TakeView) {
  return {
    take: t.take_no,
    stage: t.stage,
    provider: t.provider,
    model: t.model,
    seed: t.seed,
    bundles: t.groups.map((g) => g.name),
    file: t.asset.path,
    depth: t.asset.depth,
    duration_sec: t.asset.duration_sec,
    refeed: t.refeed,
    fixedFor: t.fixedFor,
    prompt: t.prompt,
    notes: t.annotations.filter((a) => a.kind === "note").map((a) => ({ text: a.text, time_sec: a.time_sec, author: a.author })),
    markups: t.annotations.filter((a) => a.kind === "markup").length,
    started_at: t.started_at ?? t.created_at,
  };
}

const projectArg = z
  .string()
  .optional()
  .describe("shotlog project: a registered name (see list_projects) or its folder. Omit only in a folder where shotlog is set up.");

/** Every tool says when not to use it: shotlog is opt-in per project. */
const OPT_IN =
  "Use only when the current project's instructions (or the user) name a shotlog project, and pass that name as `project`; otherwise do not call. ";

const server = new McpServer({ name: "shotlog", version: "0.0.1" });

server.registerTool(
  "log_run",
  {
    description:
      OPT_IN + "Record one AI generation (image or video) in shotlog. Paths are relative to the project folder. Keep the prompt exactly as sent to the generator, including @refs. Outputs become new takes of the cut.",
    inputSchema: {
      project: projectArg,
      provider: z.enum(PROVIDERS),
      model: z.string().optional(),
      job_id: z.string().optional().describe("Provider job id; the same provider + job_id is only logged once"),
      cut: z.string().optional(),
      stage: z.enum(STAGES).optional(),
      prompt: z.string().optional(),
      negative: z.string().optional(),
      settings: z.record(z.string(), z.unknown()).optional().describe("Generator settings incl. seed"),
      inputs: z
        .array(
          z.object({
            group: z.string().optional().describe("Reference bundle name: attaches all its members (see list_groups)"),
            path: z.string().optional(),
            sha256: z.string().optional(),
            media_id: z.string().optional(),
            role: z.enum(ROLES).optional().describe("Required for files; for a bundle defaults by its kind"),
            name: z.string().optional().describe("@mention name used in the prompt"),
            origin: z.enum(ORIGINS).optional(),
            parent: z.string().optional().describe("For crop/hand_edit: the file it was made from"),
          }),
        )
        .optional(),
      outputs: z.array(z.object({ path: z.string() })).min(1),
      cost: z.object({ amount: z.number(), unit: z.string().optional() }).optional(),
      started_at: z.string().optional(),
      note: z.string().optional(),
      created_by: z.string().optional(),
    },
  },
  wrap(async ({ project: p, ...sidecar }) => {
    const { cfg, db } = project(p);
    const slug = `${sidecar.provider}_${(sidecar.job_id ?? "run").replace(/[^\w.-]+/g, "_")}`;
    const r = await writeAndIngest(cfg, db, { ...sidecar, created_by: sidecar.created_by ?? "claude" }, `${slug}.json`);
    if (!r.ok) throw new Error(r.error);
    const takes = sidecar.cut ? listTakes(db, sidecar.cut).filter((t) => t.run_id === r.runId).map((t) => t.take_no) : [];
    return { run_id: r.runId, duplicate: r.duplicate, cut: sidecar.cut ?? null, takes };
  }),
);

server.registerTool(
  "list_cuts",
  { description: OPT_IN + "List cuts in order with their take counts and fixed (approved) takes.", inputSchema: { project: projectArg } },
  wrap(({ project: p }) => listCuts(project(p).db)),
);

server.registerTool(
  "list_takes",
  {
    description: OPT_IN + "List the takes of one cut (take 1 first) with model, prompt, depth, notes and fixed status.",
    inputSchema: { project: projectArg, cut: z.string() },
  },
  wrap(({ project: p, cut }) => listTakes(project(p).db, cut).map(takeSummary)),
);

server.registerTool(
  "get_take",
  {
    description: OPT_IN + "Full detail of one take: prompt (original and split into parts), settings, inputs with depth, annotations.",
    inputSchema: { project: projectArg, cut: z.string(), take: z.number().int().positive() },
  },
  wrap(({ project: p, cut, take }) => {
    const { cfg, db } = project(p);
    const t = getTake(db, cut, take);
    if (!t) throw new Error(`no take ${take} in cut ${cut}`);
    return { ...t, absolute_path: t.asset.path ? path.join(cfg.project, t.asset.path) : null };
  }),
);

server.registerTool(
  "add_note",
  {
    description:
      OPT_IN + "Add a note (비고) to a take, e.g. why it failed, written from what the user said. Use time_sec for a moment in a video. Pass strokes (normalized 0..1 points) to add pencil markup instead. Never modifies the original file.",
    inputSchema: {
      project: projectArg,
      cut: z.string().optional(),
      take: z.number().int().positive().optional(),
      asset_id: z.number().int().positive().optional().describe("Alternative to cut + take"),
      text: z.string().optional(),
      time_sec: z.number().min(0).optional(),
      strokes: z
        .array(z.object({ points: z.array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)])).min(1), color: z.string().optional(), width: z.number().positive().optional() }))
        .optional(),
      author: z.enum(["claude", "user"]).optional().describe("Default claude"),
    },
  },
  wrap(({ project: p, cut, take, asset_id, text, time_sec, strokes, author }) => {
    const { db } = project(p);
    let assetId = asset_id;
    if (assetId == null) {
      if (!cut || take == null) throw new Error("give cut + take, or asset_id");
      const t = getTake(db, cut, take);
      if (!t) throw new Error(`no take ${take} in cut ${cut}`);
      assetId = t.asset.id;
    } else if (!getAsset(db, assetId)) throw new Error(`unknown asset ${assetId}`);
    return addAnnotation(db, { asset_id: assetId, kind: strokes ? "markup" : "note", text, strokes, time_sec, author: author ?? "claude" });
  }),
);

server.registerTool(
  "set_fixed",
  {
    description: OPT_IN + "Mark a take as the fixed (approved) take of its cut. Earlier choices are kept as history.",
    inputSchema: {
      project: projectArg,
      cut: z.string(),
      take: z.number().int().positive(),
      stage: z.enum(STAGES).optional().describe("Defaults to the take's own stage"),
      reason: z.string().optional(),
    },
  },
  wrap(({ project: p, cut, take, stage, reason }) => setFixed(project(p).db, cut, take, { stage, reason })),
);

server.registerTool(
  "check_inputs",
  {
    description:
      OPT_IN + "Before generating, check files you plan to use as inputs: their depth (0 = original), whether they were generated, and a re-feed warning for depth >= 1.",
    inputSchema: { project: projectArg, paths: z.array(z.string()).min(1) },
  },
  wrap(({ project: p, paths }) => {
    const { cfg, db } = project(p);
    return checkInputs(cfg, db, paths);
  }),
);

const boxShape = {
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().positive().optional(),
  h: z.number().positive().optional(),
};

server.registerTool(
  "list_groups",
  {
    description:
      OPT_IN + "List reference bundles (characters, backgrounds, props) with their member files and how many runs used them. Use a bundle in log_run with inputs: [{ group: name }].",
    inputSchema: { project: projectArg },
  },
  wrap(({ project: p }) =>
    listGroups(project(p).db).map((g) => ({
      id: g.id,
      name: g.name,
      kind: g.kind,
      box: { x: g.x, y: g.y, w: g.w, h: g.h },
      runs: g.runs,
      members: g.members.map((m) => ({ asset_id: m.id, path: m.path, label: m.label, depth: m.depth })),
    })),
  ),
);

server.registerTool(
  "create_group",
  {
    description: OPT_IN + "Create a reference bundle (a node box on the canvas), e.g. a character with its sheet and face crops.",
    inputSchema: { project: projectArg, name: z.string().min(1), kind: z.enum(GROUP_KINDS).optional(), ...boxShape },
  },
  wrap(({ project: p, ...g }) => {
    const { db } = project(p);
    return getGroupView(db, createGroup(db, g).id);
  }),
);

server.registerTool(
  "update_group",
  {
    description: OPT_IN + "Rename a bundle, change its kind, or move/resize its box on the canvas.",
    inputSchema: { project: projectArg, group: z.string().describe("Bundle name or id"), name: z.string().optional(), kind: z.enum(GROUP_KINDS).optional(), ...boxShape },
  },
  wrap(({ project: p, group, ...patch }) => {
    const { db } = project(p);
    return getGroupView(db, updateGroup(db, group, patch).id);
  }),
);

server.registerTool(
  "add_group_member",
  {
    description: OPT_IN + "Add a file (path relative to the project) or a known asset to a bundle. Label is the name shown for it, e.g. 'front', 'face crop'.",
    inputSchema: {
      project: projectArg,
      group: z.string().describe("Bundle name or id"),
      path: z.string().optional(),
      asset_id: z.number().int().positive().optional(),
      label: z.string().optional(),
      order: z.number().int().min(0).optional(),
    },
  },
  wrap(async ({ project: p, group, ...m }) => {
    const { cfg, db } = project(p);
    await addMember(cfg, db, group, m);
    return getGroupView(db, group);
  }),
);

server.registerTool(
  "remove_group_member",
  {
    description: OPT_IN + "Remove a file from a bundle. Runs that already used the bundle keep the files they used.",
    inputSchema: { project: projectArg, group: z.string(), path: z.string().optional(), asset_id: z.number().int().positive().optional() },
  },
  wrap(async ({ project: p, group, ...m }) => {
    const { cfg, db } = project(p);
    await removeMember(cfg, db, group, m);
    return getGroupView(db, group);
  }),
);

await server.connect(new StdioServerTransport());
server.registerTool(
  "open_viewer",
  {
    description:
      OPT_IN +
      "Start (or reuse) the local web viewer for the project and open it in the browser. Returns the URL. The viewer keeps running in the background.",
    inputSchema: { project: projectArg, open: z.boolean().optional().describe("Open the browser (default true)") },
  },
  wrap(async ({ project: p, open: o }) => {
    const { cfg } = project(p);
    const v = await startViewer(cfg.project);
    if (o !== false) openBrowser(v.url);
    return { ...v, project: cfg.project };
  }),
);

server.registerTool(
  "list_projects",
  {
    description:
      "List the projects where shotlog is switched on (name -> folder). Use to find the name to pass as `project` when the current project's instructions mention shotlog.",
    inputSchema: {},
  },
  wrap(() => ({ registry: registryFile(), projects: readRegistry() })),
);

server.registerTool(
  "register_project",
  {
    description:
      "Switch shotlog on for a project folder under a name. Call only when the user asks to activate shotlog for a project; never on your own.",
    inputSchema: { name: z.string().min(1), folder: z.string().min(1).describe("Absolute folder path") },
  },
  wrap(({ name, folder }) => registerProject(name, folder)),
);

console.error(
  `[shotlog] MCP server ready (${process.env.SHOTLOG_PROJECT ? `project ${path.resolve(process.env.SHOTLOG_PROJECT)}` : `registry ${registryFile()}`})`,
);
