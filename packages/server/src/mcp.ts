// shotlog MCP server (stdio). Registered by the plugin's .mcp.json so any
// Claude Code session can log generations, read takes and write notes.
// Opt-in per project (see registry.ts): the tool's `project` argument (a
// registered name or folder), else SHOTLOG_PROJECT, else the current folder if
// it has .shotlog/. Anything else returns "not activated" and writes nothing.
// stdout carries the MCP protocol: all logging goes to stderr.
import { cutMap, resolveCut, type CutMap } from "./cuts.js";
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { dataPaths, type Config } from "./config.js";
import { openDb, type DB } from "./db.js";
import { writeAndIngest } from "./ingest.js";
import { checkInputs } from "./inspect.js";
import { addMember, createGroup, GROUP_KINDS, linkSources, removeMember, unlinkSources, updateGroup } from "./groups.js";
import {
  addAnnotation,
  assetSources,
  assignRun,
  createTakeGroup,
  deleteTakeGroup,
  getAsset,
  getGroupView,
  findTake,
  listCuts,
  listGroups,
  listTakeGroups,
  listTakes,
  setConti,
  setFixed,
  setTakeGroup,
  insertCut,
  setScene,
  linkRecord,
  moveCut,
  removeCut,
  blockCut,
  updateTakeGroup,
  type TakeView,
} from "./query.js";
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

/** Tell the recording AI how its cut name was read, when that is not what it wrote. */
function cutHint(asked: string, cut: string, map: CutMap, isNew: boolean): string | null {
  const said = asked !== cut ? `"${asked}" was recorded as ${cut}. ` : "";
  const home = map.home.get(cut);
  if (home)
    return `${said}${cut} is not a cut of its own: it shows inside ${home.cut}${home.label ? ` in a box "${home.label}"` : ""}. Next time use cut: "${home.cut}"${home.label ? `, tag: "${home.label}"` : ""}.`;
  if (map.main.includes(cut)) return isNew ? `${said}${cut} is a new cut of the video. If you meant an existing one: ${map.main.slice(0, 60).join(", ")}.` : said || null;
  return `${said}No cut of this video matches "${cut}", so it shows as a node beside the timeline. Fine for a thumbnail or costume; if it belongs to a cut, use attach_record and next time cut: "cut_NNN" + tag.`;
}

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
      cut: z
        .string()
        .optional()
        .describe(
          "The cut it is for: cut_NNN (cut_002); a sub-cut adds a letter (cut_002a); with a scene, s01_c003 also works (or use set_scene). Only the cut goes here: put a variant or purpose in `tag` (cut cut_002 + tag \"air\", not cut_002_air). " +
            "Unsure which cut → call list_cuts first and reuse an existing one. Not for one cut (thumbnail, costume, logo) → a short name without a cut number (thumb_v3).",
        ),
      tag: z.string().optional().describe("Variant or purpose within the cut (\"air\", \"손 수정\"): the takes go in a box with this label in the cut's history"),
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
  wrap(async ({ project: p, tag, ...sidecar }) => {
    const { cfg, db } = project(p);
    const asked = sidecar.cut;
    const known = asked ? cutMap(db).names : null;
    if (asked) sidecar.cut = resolveCut(db, asked);
    const slug = `${sidecar.provider}_${(sidecar.job_id ?? "run").replace(/[^\w.-]+/g, "_")}`;
    const r = await writeAndIngest(cfg, db, { ...sidecar, created_by: sidecar.created_by ?? "claude" }, `${slug}.json`);
    if (!r.ok) throw new Error(r.error);
    const cut = sidecar.cut;
    if (!cut) return { run_id: r.runId, duplicate: r.duplicate, cut: null, takes: [], hint: "No cut given: this shows nowhere on the timeline. If it is for a cut, log with cut: cut_NNN." };
    const map = cutMap(db);
    const home = map.home.get(cut);
    const mine = listTakes(db, home?.cut ?? cut).filter((t) => t.run_id === r.runId);
    if (tag?.trim() && mine.length && !r.duplicate) {
      const box = listTakeGroups(db, home?.cut ?? cut).find((g) => g.label === tag.trim());
      const ts = mine.map((t) => ({ cut: t.cut, take_no: t.take_no }));
      if (box) setTakeGroup(db, ts, box.id);
      else createTakeGroup(db, { cut: home?.cut ?? cut, label: tag, created_by: "claude", takes: ts });
    }
    const hint = cutHint(asked!, cut, map, !known!.has(cut));
    return { run_id: r.runId, duplicate: r.duplicate, cut, takes: mine.map((t) => t.take_no), ...(hint ? { hint } : {}) };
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
  wrap(({ project: p, cut }) => {
    const { db } = project(p);
    return listTakes(db, resolveCut(db, cut)).map(takeSummary);
  }),
);

const takeRef = z.object({ cut: z.string().describe("The cut the take was recorded under"), take: z.number().int().positive() });

server.registerTool(
  "take_group",
  {
    description:
      OPT_IN +
      "Boxes that group related takes inside one cut's list (like comment boxes in a node editor), e.g. \"손 수정 시도\". " +
      "action list | create (cut, label, color?, takes?) | update (id, label?, color?, collapsed?) | add (id, takes) | remove (takes: out of any box) | delete (id; the takes stay). " +
      "Create or change boxes only when the user asks.",
    inputSchema: {
      project: projectArg,
      action: z.enum(["list", "create", "update", "add", "remove", "delete"]),
      id: z.number().int().positive().optional(),
      cut: z.string().optional(),
      label: z.string().optional(),
      color: z.string().optional().describe("CSS colour, e.g. #4a7fd6"),
      collapsed: z.boolean().optional(),
      takes: z.array(takeRef).optional(),
    },
  },
  wrap(({ project: p, action, id, cut, label, color, collapsed, takes }) => {
    const { db } = project(p);
    const ts = (takes ?? []).map((t) => findTake(db, t.cut, t.take)).map((t) => ({ cut: t.cut, take_no: t.take_no }));
    const need = <T,>(v: T | undefined, n: string): T => {
      if (v === undefined) throw new Error(`${n} is required for ${action}`);
      return v;
    };
    switch (action) {
      case "list":
        return listTakeGroups(db, cut);
      case "create":
        return createTakeGroup(db, { cut: resolveCut(db, need(cut, "cut")), label: need(label, "label"), color, created_by: "claude", takes: ts });
      case "update":
        return updateTakeGroup(db, need(id, "id"), { label, color, collapsed });
      case "add":
        return { moved: setTakeGroup(db, ts, need(id, "id")) };
      case "remove":
        return { moved: setTakeGroup(db, ts, null) };
      case "delete":
        return { deleted: deleteTakeGroup(db, need(id, "id")) };
    }
  }),
);

server.registerTool(
  "show_in_cut",
  {
    description:
      OPT_IN +
      "Show a take recorded under one name (e.g. join_part1) in a cut's list (e.g. cut_001), or back where it was recorded with cut omitted. " +
      "The recorded name is kept and shown as a tag. Use only when the user asks or confirms which cut it belongs to.",
    inputSchema: {
      project: projectArg,
      take: takeRef,
      to_cut: z.string().optional(),
      reason: z.string().optional(),
      confidence: z.enum(["high", "medium", "low"]).optional(),
    },
  },
  wrap(({ project: p, take, to_cut, reason, confidence }) => {
    const { db } = project(p);
    const t = findTake(db, take.cut, take.take);
    assignRun(db, t.run_id, to_cut ? resolveCut(db, to_cut) : null, reason, confidence);
    return { run_id: t.run_id, recorded_as: t.cut, shown_in: to_cut ?? t.cut };
  }),
);

server.registerTool(
  "get_take",
  {
    description: OPT_IN + "Full detail of one take: prompt (original and split into parts), settings, inputs with depth, annotations.",
    inputSchema: { project: projectArg, cut: z.string(), take: z.number().int().positive() },
  },
  wrap(({ project: p, cut, take }) => {
    const { cfg, db } = project(p);
    const t = findTake(db, cut, take);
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
      const t = findTake(db, cut, take);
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
  wrap(({ project: p, cut, take, stage, reason }) => {
    const { db } = project(p);
    const t = findTake(db, cut, take);
    return setFixed(db, t.cut, t.take_no, { stage, reason });
  }),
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
  "set_scene",
  {
    description:
      OPT_IN +
      "Put cuts in a scene (씬), shown in the S column of the 콘티 table and above the timeline, when the user says which scene they are in. " +
      "Also renames a scene. By itself a cut's scene is read from its name (s1c01) or a \"#1 장소\" heading in its storyboard note; what is set here wins. Cut names do not change.",
    inputSchema: {
      project: projectArg,
      cuts: z.array(z.string()).min(1).describe("Cuts to put in the scene"),
      scene: z.string().nullable().describe("Scene number, e.g. \"1\" or \"1A\"; \"\" = no scene; null = back to automatic"),
      name: z.string().optional().describe("Scene name, e.g. 공연장; omit to leave it"),
    },
  },
  wrap(({ project: p, cuts, scene, name }) => setScene(project(p).db, cuts, scene, name)),
);

server.registerTool(
  "attach_record",
  {
    description:
      OPT_IN +
      "Where a record name shows in the viewer, when the name rule got it wrong or the user says so. By rule, a name with a cut number is that cut (c01, exit_c01, shot01), " +
      "a longer name after the number shows inside the cut (exit_c02_air → box \"air\" in cut_002), and a name without a number is a node beside the timeline. " +
      "attach: show `record` inside `cut`. detach: keep it out of the video, as a node. auto: back to the rule. Nothing is renamed or deleted.",
    inputSchema: {
      project: projectArg,
      action: z.enum(["attach", "detach", "auto"]),
      record: z.string().describe("The name it was recorded under, e.g. exit_runup"),
      cut: z.string().optional().describe("attach: the cut, e.g. cut_002"),
    },
  },
  wrap(({ project: p, action, record, cut }) => {
    const { db } = project(p);
    if (action === "attach" && !cut) throw new Error("cut is required");
    linkRecord(db, record, action === "auto" ? "auto" : { cut: action === "attach" ? cut! : null });
    return { ok: true, record, shown_in: cutMap(db).home.get(record)?.cut ?? null };
  }),
);

server.registerTool(
  "edit_cut",
  {
    description:
      OPT_IN +
      "Change the video's list of cuts, only when the user asks. insert: a new empty cut after `after` (omit for before the first cut); " +
      "it is named after the cut before it with a letter (cut_003 → cut_003a) so existing cut names and their records never change. " +
      "move: put `cut` right after `after`. remove / restore: take a cut out of the video or put it back (its takes and files stay; it shows under 뺀 컷). " +
      "block / unblock: 일단 안 씀 — the cut keeps its place, dimmed, and is left out of the video's length.",
    inputSchema: {
      project: projectArg,
      action: z.enum(["insert", "move", "remove", "restore", "block", "unblock"]),
      cut: z.string().optional().describe("The cut to change (not for insert)"),
      after: z.string().optional().describe("insert/move: the cut it comes after; omit to put it first"),
      title: z.string().optional().describe("insert: optional title"),
    },
  },
  wrap(async ({ project: p, action, cut, after, title }) => {
    const { db } = project(p);
    after = after && resolveCut(db, after);
    cut = cut && resolveCut(db, cut);
    if (action === "insert") return { inserted: insertCut(db, after ?? null, title) };
    if (!cut) throw new Error("cut is required");
    if (action === "move") moveCut(db, cut, after ?? null);
    else if (action === "remove" || action === "restore") removeCut(db, cut, action === "remove");
    else blockCut(db, cut, action === "block");
    return { ok: true, cut, action };
  }),
);

server.registerTool(
  "set_conti",
  {
    description:
      OPT_IN +
      "Write a cut's storyboard (콘티북) text, shown in the viewer's 콘티북 table under the timeline: dialogue = 대사 혹은 설명 (lines, or what happens), " +
      "note = 비고 (remarks). Use the user's own words. A field you leave out keeps its text; an empty string clears it.",
    inputSchema: {
      project: projectArg,
      cut: z.string().describe("Cut id, e.g. cut_003"),
      dialogue: z.string().optional(),
      note: z.string().optional(),
    },
  },
  wrap(async ({ project: p, cut, dialogue, note }) => {
    const { db } = project(p);
    cut = resolveCut(db, cut);
    return { cut, conti: setConti(db, cut, { dialogue, note }) };
  }),
);

const fileRef = z.object({ path: z.string().optional(), asset_id: z.number().int().positive().optional() });

server.registerTool(
  "link_sources",
  {
    description:
      OPT_IN +
      "Record which files a file was made from, when no logged run says so — e.g. the user says 'character A's sheet was made from these files in character/a'. " +
      "The viewer then draws them beside the file on the canvas. Paths are relative to the project or absolute. Linking the same pair again changes nothing. " +
      "action 'unlink' removes the given sources, or all of them if none are given. Only record links the user stated or confirmed; do not guess.",
    inputSchema: {
      project: projectArg,
      action: z.enum(["link", "unlink"]).default("link"),
      file: fileRef.describe("The file that was made, e.g. the character sheet"),
      sources: z.array(fileRef.extend({ note: z.string().optional().describe("Short label shown under it, e.g. 'face', 'outfit'") })).default([]),
      replace: z.boolean().default(false).describe("link: drop the file's previous sources first"),
    },
  },
  wrap(async ({ project: p, action, file, sources, replace }) => {
    const { cfg, db } = project(p);
    const a = action === "unlink" ? await unlinkSources(cfg, db, file, sources) : await linkSources(cfg, db, file, sources, replace);
    return { file: a.path ?? a.id, sources: assetSources(db, a.id) };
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
