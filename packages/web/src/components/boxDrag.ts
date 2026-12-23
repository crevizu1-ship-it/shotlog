import { useState } from "react";
import { GRID } from "./Canvas";

/** Position of an element in world units (the canvas's own coordinates). */
function worldBox(el: Element) {
  const w = document.querySelector(".world")!;
  const wr = w.getBoundingClientRect();
  const k = new DOMMatrixReadOnly(getComputedStyle(w).transform).a || 1; // the world has no size of its own; read its scale
  const r = el.getBoundingClientRect();
  return { x: (r.left - wr.left) / k, y: (r.top - wr.top) / k, w: r.width / k, h: r.height / k, k };
}

/** Snap to the grid, then step down cell by cell until the box no longer covers another box or the timeline. */
function freeSpot(self: HTMLElement, x: number, y: number) {
  const me = worldBox(self);
  const others = Array.from(document.querySelectorAll(".asset-group, .timeline, .panel-slot, .conti")).filter((e) => e !== self && !self.contains(e)).map(worldBox);
  let gx = Math.round(x / GRID) * GRID;
  let gy = Math.round(y / GRID) * GRID;
  const hits = (ax: number, ay: number) => others.some((o) => ax < o.x + o.w + 8 && ax + me.w + 8 > o.x && ay < o.y + o.h + 8 && ay + me.h + 8 > o.y);
  for (let i = 0; i < 400 && hits(gx, gy); i++) gy += GRID;
  return { x: gx, y: gy };
}

/**
 * Drag a box on the canvas by its title bar (snaps to the grid); a click without moving calls onClick.
 * With onDropCut, letting go over a cut of the timeline or storyboard hands over that cut instead.
 */
export function useBoxDrag(opts: { onClick: () => void; onPlace: (x: number, y: number) => void; onDropCut?: (cut: string) => void }) {
  const [drag, setDrag] = useState(false);
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const head = e.currentTarget as HTMLElement;
    const box = head.closest(".asset-group") as HTMLElement;
    const sx = e.clientX;
    const sy = e.clientY;
    const start = worldBox(box);
    let moved = false;
    let over: HTMLElement | null = null;
    const cutAt = (ev: PointerEvent): HTMLElement | null => {
      if (!opts.onDropCut) return null;
      for (const el of document.elementsFromPoint(ev.clientX, ev.clientY)) {
        const cut = box.contains(el) ? null : el.closest<HTMLElement>("[data-cut]");
        if (cut) return cut;
      }
      return null;
    };
    const mark = (el: HTMLElement | null) => {
      if (over === el) return;
      over?.classList.remove("drop-on");
      el?.classList.add("drop-on");
      over = el;
    };
    head.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / start.k;
      const dy = (ev.clientY - sy) / start.k;
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 5) return;
      if (!moved) {
        moved = true;
        setDrag(true);
      }
      // Show where it will land: snapped to the grid while moving.
      const sxw = Math.round((start.x + dx) / GRID) * GRID - start.x;
      const syw = Math.round((start.y + dy) / GRID) * GRID - start.y;
      box.style.translate = `${sxw}px ${syw}px`;
      mark(cutAt(ev));
    };
    const up = (ev: PointerEvent) => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      head.removeEventListener("pointercancel", up);
      mark(null);
      const done = ev.type === "pointerup";
      if (!moved) {
        if (done) opts.onClick();
        return;
      }
      const cut = done ? cutAt(ev)?.dataset.cut : undefined;
      const spot = freeSpot(box, start.x + (ev.clientX - sx) / start.k, start.y + (ev.clientY - sy) / start.k);
      box.style.translate = "";
      setDrag(false);
      if (!done) return;
      if (cut) opts.onDropCut!(cut);
      else opts.onPlace(spot.x, spot.y);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
  };
  return { drag, down };
}
