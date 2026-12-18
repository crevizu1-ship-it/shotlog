// Types mirror packages/server/src/query.ts (kept by hand; the server is the source of truth).

export interface Asset {
  id: number;
  sha256: string | null;
  media_id: string | null;
  path: string | null;
  kind: "image" | "video";
  origin: string;
  depth: number;
  width: number | null;
  height: number | null;
  duration_sec: number | null;
  thumbUrl: string | null;
  fileUrl: string | null;
  producedBy: number | null;
  producedTake: { cut: string | null; take_no: number | null; shown_in: string | null } | null;
}

export type PromptToken = { type: "text"; text: string } | { type: "ref"; text: string; name: string };
export interface PromptParts {
  sentences: { text: string; clauses: { text: string; tokens: PromptToken[] }[] }[];
  refs: string[];
}

export interface Annotation {
  id: number;
  asset_id: number;
  kind: "note" | "markup";
  text: string | null;
  strokes: Stroke[] | null;
  time_sec: number | null;
  author: "user" | "claude";
  created_at: string;
}
export interface Stroke {
  points: [number, number][];
  color?: string;
  width?: number;
}

export type Input = Asset & { role: string; order: number; mention: string | null; group_id: number | null };
export interface RunGroupRef {
  id: number;
  name: string;
  kind: string;
  mention: string | null;
}

export interface Take {
  cut: string;
  take_no: number;
  run_id: number;
  index: number;
  stage: string | null;
  provider: string;
  model: string | null;
  seed: string | null;
  cost: number | null;
  cost_unit: string | null;
  prompt: string | null;
  negative: string | null;
  promptParts: PromptParts;
  settings: Record<string, unknown> | null;
  started_at: string | null;
  created_at: string;
  run_note: string | null;
  refeed: boolean;
  asset: Asset;
  inputs: Input[];
  groups: RunGroupRef[];
  fixedFor: string[];
  origin: { cut: string; reason: string | null; confidence: string | null } | null;
  group: { id: number; label: string; color: string | null; collapsed: boolean; record?: string } | null;
  annotations: Annotation[];
}

export interface FixedTake {
  stage: string;
  take_no: number | null;
  asset_id: number;
  pinned_at: string;
  reason: string | null;
  kind: string | null;
  width: number | null;
  height: number | null;
  prompt: string | null;
  run_note: string | null;
}

export interface Conti {
  dialogue: string | null;
  note: string | null;
  updated_at: string;
}

export interface Cover {
  cut: string;
  take_no: number | null;
  asset_id: number;
  kind: string;
  width: number | null;
  height: number | null;
  fixed: boolean;
}

/** A record outside the video (thumbnail, costume, joins …), drawn as a node beside the timeline. */
export interface RecordNode {
  key: string;
  label: string;
  cuts: string[];
  takes: number;
  cover: Cover;
  removed: boolean;
  ax: number | null;
  ay: number | null;
}

export interface Cut {
  id: string;
  label: string;
  main: boolean;
  scene: { no: string; name: string | null } | null;
  records: string[];
  cover: Cover | null;
  title: string | null;
  created_at: string;
  takes: number;
  attempts: number;
  last_take: number | null;
  fixed: Record<string, FixedTake>;
  fixedTake: FixedTake | null;
  conti: Conti | null;
  pos: number | null;
  removed: boolean;
  blocked: boolean;
  duration_sec: number | null;
  duration_source: string | null;
  prev_duration_sec: number | null;
  start_sec: number;
}

export interface Group {
  id: number;
  name: string;
  kind: "character" | "background" | "prop" | "other";
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  ax: number | null;
  ay: number | null;
  members: (Asset & { order: number; label: string | null; sources: SourceNode[] })[];
  runs: number;
  cover_id: number | null;
  cover_fixed: boolean;
}

export interface SourceNode {
  asset: Asset;
  role: string;
  run_id: number | null;
  sources: SourceNode[];
}

export interface RunLite {
  id: number;
  cost: number | null;
  cost_unit: string | null;
}

export type DiffOp = { op: "same" | "add" | "del"; text: string };
export interface Comparison {
  a: number;
  b: number;
  prompt: DiffOp[];
  negative: DiffOp[];
  fields: { key: string; a: unknown; b: unknown }[];
  settings: { key: string; a: unknown; b: unknown }[];
}

/**
 * Which project this tab shows: ?project= in the address, else the last one picked, else the viewer's
 * default. Its data comes from /p/<key>/api/….
 */
export const PROJECT: string | null = new URLSearchParams(location.search).get("project") ?? localStorage.getItem("shotlog.project");
export const BASE = PROJECT ? `/p/${encodeURIComponent(PROJECT)}` : "";

export interface ProjectEntry {
  key: string;
  name: string;
  folder: string;
}

export function openProject(key: string) {
  localStorage.setItem("shotlog.project", key);
  const u = new URL(location.href);
  u.searchParams.set("project", key);
  location.assign(u.toString());
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  // Viewer-wide routes stay as they are; project data goes to this tab's project.
  if (url.startsWith("/api/") && !url.startsWith("/api/projects")) url = BASE + url;
  const r = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try {
      msg = ((await r.json()) as { error?: string }).error ?? msg;
    } catch {}
    throw new Error(msg);
  }
  return (await r.json()) as T;
}

export const api = {
  project: () => req<{ project: string; key?: string; name?: string }>("GET", "/api/project"),
  projects: () => req<{ default: string; projects: ProjectEntry[] }>("GET", "/api/projects"),
  cuts: () => req<Cut[]>("GET", "/api/cuts"),
  records: () => req<RecordNode[]>("GET", "/api/records"),
  placeRecord: (key: string, ax: number | null, ay: number | null) => req("POST", "/api/records/place", { key, ax, ay }),
  linkRecords: (records: string[], action: "attach" | "detach" | "auto", cut?: string) => req("POST", "/api/records/link", { records, action, cut }),
  /** Scene of cuts: "1", "" = none, null = read it from names and notes. */
  setScene: (cuts: string[], scene: string | null, name?: string) => req("POST", "/api/scenes", { cuts, scene, name }),
  insertCut: (after: string | null) => req<{ id: string }>("POST", "/api/cuts/insert", { after }),
  cutAction: (cut: string, action: "remove" | "restore" | "block" | "unblock" | "move", after?: string | null) =>
    req<{ ok: true }>("POST", `/api/cuts/${encodeURIComponent(cut)}/${action}`, action === "move" ? { after: after ?? null } : {}),
  setConti: (cut: string, patch: { dialogue?: string; note?: string }) =>
    req<Conti>("PUT", `/api/cuts/${encodeURIComponent(cut)}/conti`, patch),
  takes: (cut: string) => req<Take[]>("GET", `/api/cuts/${encodeURIComponent(cut)}/takes`),
  runs: () => req<RunLite[]>("GET", "/api/runs"),
  groups: () => req<Group[]>("GET", "/api/groups"),
  moveGroup: (id: number, box: { x: number; y: number }) => req<Group>("PATCH", `/api/groups/${id}`, box),
  placeGroup: (id: number, ax: number | null, ay: number | null) => req<Group>("PATCH", `/api/groups/${id}/place`, { ax, ay }),
  resetGroupPlaces: () => req<{ reset: number }>("POST", `/api/groups/reset-places`, {}),
  setFixed: (cut: string, take_no: number) => req("POST", `/api/cuts/${encodeURIComponent(cut)}/fixed`, { take_no }),
  addNote: (assetId: number, text: string, time_sec?: number | null) =>
    req<Annotation>("POST", `/api/assets/${assetId}/annotations`, { kind: "note", text, time_sec: time_sec ?? null, author: "user" }),
  addMarkup: (assetId: number, strokes: Stroke[], time_sec?: number | null) =>
    req<Annotation>("POST", `/api/assets/${assetId}/annotations`, { kind: "markup", strokes, time_sec: time_sec ?? null, author: "user" }),
  deleteAnnotation: (id: number) => req("DELETE", `/api/annotations/${id}`),
  createTakeGroup: (cut: string, label: string, color: string, takes: { cut: string; take_no: number }[]) =>
    req("POST", "/api/take-groups", { cut, label, color, takes }),
  updateTakeGroup: (id: number, p: { label?: string; color?: string; collapsed?: boolean }) => req("PATCH", `/api/take-groups/${id}`, p),
  deleteTakeGroup: (id: number) => req("DELETE", `/api/take-groups/${id}`),
  compare: (a: number, b: number) => req<Comparison>("GET", `/api/compare?a=${a}&b=${b}`),
};
