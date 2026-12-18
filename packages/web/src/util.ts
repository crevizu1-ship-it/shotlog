let labels = new Map<string, string>();
/** The server decides how each cut is shown (exit_c01 -> cut_001); App passes that on here. */
export function setCutLabels(cuts: { id: string; label: string }[]) {
  labels = new Map(cuts.map((c) => [c.id, c.label]));
}
/** Name to show for a cut; other records keep the name they were recorded under. */
export function cutLabel(id: string): string {
  return labels.get(id) ?? id;
}

/** Seconds -> "0:07" or "1:02:05". */
export function clock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** Seconds -> "2.0초" */
export function secs(sec: number): string {
  return `${sec.toFixed(1)}초`;
}

export function shortTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const PROVIDER: Record<string, string> = {
  higgsfield: "Higgsfield",
  comfyui: "로컬 ComfyUI",
  local_script: "로컬 스크립트",
  manual: "수작업",
};
export const providerName = (p: string) => PROVIDER[p] ?? p;

const KIND: Record<string, string> = { character: "캐릭터", background: "배경", prop: "소품", other: "기타" };
export const groupKindName = (k: string) => KIND[k] ?? k;

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Placeholder length for cuts whose length is not known yet. */
export const PLACEHOLDER_SEC = 3;
