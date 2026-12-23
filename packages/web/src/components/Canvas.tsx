import { forwardRef, useEffect, useImperativeHandle, useRef, type ReactNode } from "react";
import { clamp } from "../util";

export interface View {
  x: number;
  y: number;
  k: number;
}

export interface CanvasHandle {
  /** Frame everything inside the world (F key). */
  fit: () => void;
  /** Pan so the element with this id is centered. */
  centerOn: (elementId: string) => void;
  /** Pan (no zoom) just enough that the element's top left part is in sight. */
  reveal: (elementId: string) => void;
  el: () => HTMLDivElement | null;
}

interface Props {
  view: View;
  setView: (v: View | ((v: View) => View)) => void;
  /** Alt+wheel: horizontal time stretch around screen x (time mode only). */
  onAltWheel?: (factor: number, screenX: number) => void;
  /** Space kept free at the top of the screen (pinned ruler). */
  topInset?: number;
  /** Drawn above the world in screen space (ruler etc.). */
  overlay?: ReactNode;
  disabledKeys?: boolean;
  children: ReactNode;
}

const MIN_K = 0.08;
const MAX_K = 4;
/** Graph-paper step in world units; asset boxes snap to it. */
export const GRID = 40;
const NO_PAN = "button, input, textarea, select, a, label, video, [data-no-pan]";

/**
 * Infinite canvas: drag empty space (or middle mouse anywhere) to pan, wheel
 * to zoom at the cursor, F to fit. No scrollbars.
 */
export const Canvas = forwardRef<CanvasHandle, Props>(function Canvas(
  { view, setView, onAltWheel, topInset = 0, overlay, disabledKeys, children },
  ref,
) {
  const box = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const altRef = useRef(onAltWheel);
  altRef.current = onAltWheel;

  const fit = () => {
    const b = box.current;
    const w = world.current;
    if (!b || !w) return;
    const v = viewRef.current;
    const br = b.getBoundingClientRect();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of Array.from(w.children) as HTMLElement[]) {
      const r = c.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      minX = Math.min(minX, (r.left - br.left - v.x) / v.k);
      minY = Math.min(minY, (r.top - br.top - v.y) / v.k);
      maxX = Math.max(maxX, (r.right - br.left - v.x) / v.k);
      maxY = Math.max(maxY, (r.bottom - br.top - v.y) / v.k);
    }
    if (!Number.isFinite(minX)) return;
    const pad = 40;
    const availW = br.width - pad * 2;
    const availH = br.height - topInset - pad * 2;
    const k = clamp(Math.min(availW / (maxX - minX), availH / (maxY - minY)), MIN_K, 1.25);
    setView({ k, x: pad - minX * k + (availW - (maxX - minX) * k) / 2, y: topInset + pad - minY * k });
  };

  const centerOn = (id: string) => {
    const b = box.current;
    const el = document.getElementById(id);
    if (!b || !el) return;
    const br = b.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const dx = br.left + br.width / 2 - (r.left + r.width / 2);
    const dy = br.top + topInset + (br.height - topInset) / 2 - (r.top + r.height / 2);
    setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
  };

  const reveal = (id: string) => {
    const b = box.current;
    const el = document.getElementById(id);
    if (!b || !el) return;
    const br = b.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const pad = 40;
    const top = br.top + topInset;
    const dx = r.left < br.left + pad || r.left > br.right - 300 ? br.left + pad - r.left : 0;
    const dy = r.top < top + pad || r.top > br.bottom - 220 ? top + Math.min(br.height * 0.3, 260) - r.top : 0;
    if (dx || dy) setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
  };

  useImperativeHandle(ref, () => ({ fit, centerOn, reveal, el: () => box.current }));

  // Focusing a control off-screen makes the browser scroll this overflow:hidden
  // box; turn that scroll into a pan so the canvas never has a scroll offset.
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const b = e.currentTarget;
    const dx = b.scrollLeft;
    const dy = b.scrollTop;
    if (!dx && !dy) return;
    b.scrollLeft = 0;
    b.scrollTop = 0;
    setView((v) => ({ ...v, x: v.x - dx, y: v.y - dy }));
  };

  // Wheel must be non-passive to stop page zoom/scroll.
  useEffect(() => {
    const b = box.current;
    if (!b) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest("[data-scroll]")) return;
      e.preventDefault();
      const r = b.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
      if (e.altKey && altRef.current) {
        altRef.current(factor, mx);
        return;
      }
      setView((v) => {
        const k = clamp(v.k * factor, MIN_K, MAX_K);
        return { k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k };
      });
    };
    b.addEventListener("wheel", onWheel, { passive: false });
    return () => b.removeEventListener("wheel", onWheel);
  }, [setView]);

  useEffect(() => {
    if (disabledKeys) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        fit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onPointerDown = (e: React.PointerEvent) => {
    const middle = e.button === 1;
    if (!middle && (e.button !== 0 || (e.target as HTMLElement).closest(NO_PAN))) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y };
    const el = e.currentTarget as HTMLElement;
    // Capture only once it is a drag, so a plain click still reaches what is under it (e.g. a take row).
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) return;
        dragging = true;
        el.setPointerCapture(e.pointerId);
        el.classList.add("panning");
      }
      setView((v) => ({ ...v, x: start.vx + ev.clientX - start.x, y: start.vy + ev.clientY - start.y }));
    };
    const up = () => {
      el.classList.remove("panning");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <div
      className="canvas"
      ref={box}
      onPointerDown={onPointerDown}
      onScroll={onScroll}
      style={{ "--gs": `${GRID * view.k}px`, "--gx": `${view.x}px`, "--gy": `${view.y}px` } as React.CSSProperties}
    >
      <div className="world" ref={world} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        {children}
      </div>
      {overlay}
      <div className="zoom-badge" aria-live="polite">
        {Math.round(view.k * 100)}% · 드래그 이동 · 휠 확대 · F 전체 보기
      </div>
    </div>
  );
});
