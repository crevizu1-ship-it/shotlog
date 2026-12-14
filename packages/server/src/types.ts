export const PROVIDERS = ["higgsfield", "comfyui", "local_script", "manual"] as const;
export const STAGES = ["ref_image", "video", "final"] as const;
export const ORIGINS = ["source_frame", "character_sheet", "crop", "generated", "hand_edit", "composite"] as const;
export const ROLES = [
  "base_frame",
  "character_ref",
  "crop_ref",
  "mask",
  "first_frame",
  "last_frame",
  "motion_ref",
  "style_ref",
] as const;
export const KINDS = ["image", "video"] as const;

export type Provider = (typeof PROVIDERS)[number];
export type Stage = (typeof STAGES)[number];
export type Origin = (typeof ORIGINS)[number];
export type Role = (typeof ROLES)[number];
export type Kind = (typeof KINDS)[number];

/** Inbox sidecar file format (paths are relative to the project root). */
export interface Sidecar {
  provider: Provider;
  model?: string;
  job_id?: string;
  cut?: string;
  stage?: Stage;
  prompt?: string;
  negative?: string;
  settings?: Record<string, unknown> & { seed?: number | string };
  inputs?: SidecarInput[];
  outputs: { path: string }[];
  cost?: { amount: number; unit?: string };
  started_at?: string;
  finished_at?: string;
  status?: string;
  note?: string;
  created_by?: string;
}

export interface SidecarInput {
  /** Reference bundle name (or id): expands to the bundle's members. */
  group?: string;
  path?: string;
  sha256?: string;
  media_id?: string;
  /** Required except for bundle inputs (default by bundle kind). */
  role: Role;
  /** Name used for @mentions in the prompt. */
  name?: string;
  /** Origin to record when this input is first seen (default source_frame). */
  origin?: Origin;
  /** For crop / hand_edit: the parent file it was made from (path relative to project). */
  parent?: string;
}

export interface AssetRow {
  id: number;
  sha256: string | null;
  media_id: string | null;
  path: string | null;
  kind: Kind;
  origin: Origin;
  depth: number;
  parent_id: number | null;
  thumb: string | null;
  width: number | null;
  height: number | null;
  duration_sec: number | null;
  created_at: string;
}

export interface RunRow {
  id: number;
  provider: Provider;
  model: string | null;
  prompt: string | null;
  negative: string | null;
  settings: string | null;
  seed: string | null;
  cost: number | null;
  cost_unit: string | null;
  job_id: string | null;
  cut: string | null;
  stage: Stage | null;
  started_at: string | null;
  finished_at: string | null;
  status: string | null;
  note: string | null;
  created_by: string | null;
  sidecar: string | null;
  created_at: string;
}
