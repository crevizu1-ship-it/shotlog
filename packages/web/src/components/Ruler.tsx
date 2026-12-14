import type { ClipLayout } from "../layout";
import { clock } from "../util";
import type { View } from "./Canvas";

const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];

/**
 * Time ruler pinned to the top of the canvas (screen space). It follows the
 * canvas pan/zoom horizontally, runs 0 -> total, and draws cuts whose length
 * is still unknown with a dashed baseline.
 */
export function Ruler({ view, layout, pxPerSec, total, estimated }: {
  view: View;
  layout: ClipLayout[];
  pxPerSec: number;
  total: number;
  estimated: boolean;
}) {
  const pxSec = pxPerSec * view.k;
  const step = STEPS.find((s) => s * pxSec >= 64) ?? 600;
  const ticks: number[] = [];
  for (let t = 0; t <= total + 1e-6; t += step) ticks.push(t);
  const X = (sec: number) => view.x + sec * pxSec;
  const endX = X(total);
  return (
    <div className="ruler" aria-label={`시퀀스 길이 ${clock(total)}${estimated ? " (추정)" : ""}`}>
      {ticks.map((t) => (
        <span key={t} className="tick" style={{ left: X(t) }}>
          {t < total - step / 3 ? clock(t) : ""}
        </span>
      ))}
      {layout.map((c) => (
        <span key={c.cut.id} className={`ruler-seg${c.estimated ? " est" : ""}`} style={{ left: X(c.start), width: c.dur * pxSec }} />
      ))}
      <span className="ruler-end" style={{ left: `min(${endX}px, calc(100% - 72px))` }}>
        {estimated ? "~" : ""}
        {clock(total)}
      </span>
    </div>
  );
}
