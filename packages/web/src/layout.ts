import type { Cut } from "./api";
import { PLACEHOLDER_SEC } from "./util";

export type TimelineMode = "equal" | "time";

export interface ClipLayout {
  cut: Cut;
  /** Seconds used for layout (placeholder when unknown). */
  dur: number;
  estimated: boolean;
  /** Start time in seconds on the sequence. */
  start: number;
  x: number;
  w: number;
}

export const CLIP = {
  equalW: 200,
  equalGap: 12,
  labelH: 22,
  boxH: 84,
  footH: 34,
};
/** Height of a clip column: label + box + footer. */
export const CLIP_TOTAL_H = CLIP.labelH + 6 + CLIP.boxH + 6 + CLIP.footH;
/** World y where expanded take lists start. */
export const TAKES_Y = CLIP_TOTAL_H + 48;
/** World y of the reference board row (above the timeline). */
export const BOARD_Y = -210;

export function layoutClips(cuts: Cut[], mode: TimelineMode, pxPerSec: number): ClipLayout[] {
  let t = 0;
  let x = 0;
  return cuts.map((cut) => {
    const estimated = cut.duration_sec == null;
    const dur = cut.duration_sec ?? PLACEHOLDER_SEC;
    const w = mode === "time" ? dur * pxPerSec : CLIP.equalW;
    const item = { cut, dur, estimated, start: t, x, w };
    t += dur;
    x += mode === "time" ? w : w + CLIP.equalGap;
    return item;
  });
}

export function totalSeconds(l: ClipLayout[]): { total: number; estimated: boolean } {
  return { total: l.reduce((s, c) => s + c.dur, 0), estimated: l.some((c) => c.estimated) };
}

/** Which fixed take a timeline clip shows: final, then video, then reference image. */
export function clipFixed(cut: Cut) {
  return cut.fixed.final ?? cut.fixed.video ?? cut.fixed.ref_image ?? null;
}
