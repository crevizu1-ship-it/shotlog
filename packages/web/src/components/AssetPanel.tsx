import { useEffect, useState } from "react";
import { api } from "../api";
import { GRID } from "./Canvas";
import type { Asset, Group, SourceNode } from "../api";
import { usePersisted } from "../hooks";
import { groupKindName } from "../util";

const KIND_ORDER: Group["kind"][] = ["character", "background", "prop", "other"];
const H = 150; // thumbnail height on the canvas; width follows the file's own ratio
const SRC_H = 90;
export const ASSET_AREA_W = 760;

const ROLE: Record<string, string> = {
  parent: "원본 파일", source: "재료", base_frame: "베이스", character_ref: "캐릭터", crop_ref: "크롭", mask: "마스크",
  first_frame: "첫 프레임", last_frame: "끝 프레임", motion_ref: "모션", style_ref: "스타일",
};

function ratioW(a: Asset, h: number) {
  return a.width && a.height ? Math.round((h * a.width) / a.height) : h;
}

/** Image at its own aspect ratio (no crop). */
function Pic({ a, h, title }: { a: Asset; h: number; title?: string }) {
  const w = ratioW(a, h);
  return a.thumbUrl ? (
    <a href={a.fileUrl ?? undefined} target="_blank" rel="noreferrer" title={title ?? a.path ?? ""} data-no-pan>
      <img className="asset-pic" src={a.thumbUrl} alt={title ?? a.path ?? ""} style={{ height: h, width: w }} draggable={false} />
    </a>
  ) : (
    <span className="asset-pic none" style={{ height: h, width: w }} title={a.path ?? a.media_id ?? ""}>
      {a.media_id ? "원격" : "?"}
    </span>
  );
}

/** The files an asset was made from, drawn to its left and joined by a line; each level folds. */
function Sources({ nodes }: { nodes: SourceNode[] }) {
  return (
    <div className="src-col">
      {nodes.map((n, i) => (
        <SourceItem key={i} n={n} />
      ))}
    </div>
  );
}
function SourceItem({ n }: { n: SourceNode }) {
  const [open, setOpen] = usePersisted<boolean>(`src.${n.asset.id}`, n.sources.length <= 3);
  return (
    <div className="src-item">
      {n.sources.length > 0 && open && <Sources nodes={n.sources} />}
      {n.sources.length > 0 && (
        <button type="button" className="src-toggle" data-no-pan onClick={() => setOpen(!open)} title={open ? "출처 접기" : "출처 펼치기"}>
          {open ? "▸ 접기" : `◂ 재료 ${n.sources.length}개`}
        </button>
      )}
      <figure>
        <Pic a={n.asset} h={SRC_H} />
        <figcaption>
          {ROLE[n.role] ?? n.role}
          {n.run_id != null && <span className="dim"> · 실행 {n.run_id}</span>}
        </figcaption>
      </figure>
      <span className="src-line" aria-hidden="true" />
    </div>
  );
}

function Member({ m, h = H }: { m: Group["members"][number]; h?: number }) {
  const [open, setOpen] = usePersisted<boolean>(`src.${m.id}`, m.sources.length <= 3);
  return (
    <div className="asset-member">
      {m.sources.length > 0 && open && <Sources nodes={m.sources} />}
      {m.sources.length > 0 && (
        <button type="button" className="src-toggle" data-no-pan onClick={() => setOpen(!open)} title={open ? "만든 재료 접기" : "만든 재료 펼치기"}>
          {open ? "▸ 접기" : `◂ 재료 ${m.sources.length}개`}
        </button>
      )}
      <figure>
        <Pic a={m} h={h} />
        <figcaption style={{ maxWidth: Math.max(ratioW(m, h), 80) }}>{m.label ?? m.path?.split("/").pop()}</figcaption>
      </figure>
    </div>
  );
}

const BIG = 8; // bundles with more files than this start folded
const PEEK = 6;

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
  const others = Array.from(document.querySelectorAll(".asset-group, .timeline, .cut-panel")).filter((e) => e !== self && !self.contains(e)).map(worldBox);
  let gx = Math.round(x / GRID) * GRID;
  let gy = Math.round(y / GRID) * GRID;
  const hits = (ax: number, ay: number) => others.some((o) => ax < o.x + o.w + 8 && ax + me.w + 8 > o.x && ay < o.y + o.h + 8 && ay + me.h + 8 > o.y);
  for (let i = 0; i < 400 && hits(gx, gy); i++) gy += GRID;
  return { x: gx, y: gy };
}

function AssetGroup({ g, highlight, onPlace }: { g: Group; highlight: boolean; onPlace: (g: Group, x: number, y: number) => void }) {
  const [open, setOpen] = usePersisted<boolean>(`assetGroup.${g.id}`, g.members.length <= BIG);
  const [drag, setDrag] = useState(false);
  // Jumping to a bundle from a take opens it.
  useEffect(() => {
    if (highlight) setOpen(true);
  }, [highlight]);

  // Drag the title bar to move the box (snaps to the grid); a click without moving folds it.
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const head = e.currentTarget as HTMLElement;
    const box = head.closest(".asset-group") as HTMLElement;
    const sx = e.clientX;
    const sy = e.clientY;
    const start = worldBox(box);
    const canvas = document.querySelector(".canvas");
    let moved = false;
    head.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / start.k;
      const dy = (ev.clientY - sy) / start.k;
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 5) return;
      if (!moved) {
        moved = true;
        setDrag(true);
        canvas?.classList.add("snapping");
      }
      // Show where it will land: snapped to the grid while moving.
      const sxw = Math.round((start.x + dx) / GRID) * GRID - start.x;
      const syw = Math.round((start.y + dy) / GRID) * GRID - start.y;
      box.style.translate = `${sxw}px ${syw}px`;
    };
    const up = (ev: PointerEvent) => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      head.removeEventListener("pointercancel", up);
      canvas?.classList.remove("snapping");
      if (!moved) {
        setOpen((o) => !o);
        return;
      }
      const spot = freeSpot(box, start.x + (ev.clientX - sx) / start.k, start.y + (ev.clientY - sy) / start.k);
      box.style.translate = "";
      setDrag(false);
      onPlace(g, spot.x, spot.y);
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
    head.addEventListener("pointercancel", up);
  };

  const placed = g.ax != null && g.ay != null;
  return (
    <section
      id={`group-${g.id}`}
      className={`asset-group kind-${g.kind}${highlight ? " hl" : ""}${open ? "" : " folded"}${placed ? " placed" : ""}${drag ? " dragging" : ""}`}
      style={placed ? { left: g.ax!, top: g.ay! } : undefined}
    >
      <button
        type="button"
        className="asset-group-head"
        data-no-pan
        aria-expanded={open}
        onPointerDown={down}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(!open))}
        title="누르면 접기/펼치기 · 끌면 옮기기 (격자에 맞춰짐)"
      >
        <span aria-hidden="true">{open ? "▾" : "▸"}</span> ◆ <strong>{g.name}</strong>
        <span className="dim">
          {groupKindName(g.kind)} · 파일 {g.members.length} · 사용 {g.runs}회
        </span>
      </button>
      {open ? (
        <div className="asset-files">
          {g.members.map((m) => (
            <Member key={m.id} m={m} h={g.members.length > BIG ? 72 : H} />
          ))}
          {!g.members.length && <span className="dim">비어 있음</span>}
        </div>
      ) : (
        <div className="asset-peek" onClick={() => setOpen(true)} data-no-pan title="펼치기">
          {g.members.slice(0, PEEK).map((m) => (
            <img key={m.id} className="asset-pic" src={m.thumbUrl ?? undefined} alt="" style={{ height: 48, width: ratioW(m, 48) }} draggable={false} />
          ))}
          {g.members.length > PEEK && <span className="more">+{g.members.length - PEEK}</span>}
        </div>
      )}
    </section>
  );
}

/**
 * Reference bundles on the canvas, left of the timeline (pan and zoom with it). Boxes not yet moved
 * stack in a column; a box dragged by its title bar stays where it was dropped (saved in the project).
 */
export function AssetArea({ groups, highlight, top, onChanged }: { groups: Group[]; highlight: number | null; top: number; onChanged: () => void }) {
  const sorted = [...groups].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, "ko"));
  const auto = sorted.filter((g) => g.ax == null || g.ay == null);
  const placed = sorted.filter((g) => g.ax != null && g.ay != null);
  const place = async (g: Group, x: number, y: number) => {
    await api.placeGroup(g.id, x, y);
    onChanged();
  };
  const reset = async () => {
    if (!confirm("옮겨 둔 에셋 상자를 모두 처음 자리(타임라인 왼쪽 세로 줄)로 돌릴까요?")) return;
    await api.resetGroupPlaces();
    onChanged();
  };
  return (
    <>
      <div className="asset-area" style={{ left: -ASSET_AREA_W - 80, top, width: ASSET_AREA_W }}>
        <div className="board-title">
          에셋 <span className="dim">· 캐릭터·배경·소품 {groups.length}묶음 · 제목을 끌면 옮겨져요</span>
          {placed.length > 0 && (
            <button type="button" className="btn ghost reset" data-no-pan onClick={reset}>
              정렬 초기화
            </button>
          )}
        </div>
        {!groups.length && <p className="dim">아직 묶음이 없어요. Claude에게 create_group 을 부탁하세요.</p>}
        {auto.map((g) => (
          <AssetGroup key={g.id} g={g} highlight={highlight === g.id} onPlace={place} />
        ))}
      </div>
      {placed.map((g) => (
        <AssetGroup key={g.id} g={g} highlight={highlight === g.id} onPlace={place} />
      ))}
    </>
  );
}
