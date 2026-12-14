import type { Group, Input, RunGroupRef } from "../api";
import { groupKindName } from "../util";

/**
 * A reference bundle used by a take, shown as one node ("◆ 미나 3 ▸").
 * Clicking it opens the files that were attached in that run.
 */
export function RefNode({ group, members, open, onToggle, onJump }: {
  group: RunGroupRef;
  /** The run's inputs that came from this bundle (frozen at run time). */
  members: Input[];
  open: boolean;
  onToggle: () => void;
  onJump: () => void;
}) {
  if (!open)
    return (
      <button type="button" className={`node kind-${group.kind}`} onClick={onToggle} aria-expanded={false}>
        ◆ {group.name} <span className="dim">{members.length}</span> ▸
      </button>
    );
  return (
    <div className={`node-open kind-${group.kind}`}>
      <div className="node-head">
        <button type="button" className="node-title" onClick={onToggle} aria-expanded>
          ◆ {group.name} ▾
        </button>
        <span className="dim">
          {groupKindName(group.kind)} · {members.length}개
        </span>
        <button type="button" className="link" onClick={onJump}>
          보드에서 보기 ↗
        </button>
      </div>
      <div className="node-files">
        {members.map((m) => (
          <figure key={`${m.id}-${m.order}`}>
            <Thumb asset={m} w={64} h={72} />
            <figcaption>{m.mention ?? m.path?.split("/").pop()}</figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}

export function Thumb({ asset, w, h, title }: { asset: { thumbUrl: string | null; path: string | null; media_id?: string | null }; w: number; h: number; title?: string }) {
  return asset.thumbUrl ? (
    <img className="thumb" src={asset.thumbUrl} alt={title ?? asset.path ?? ""} title={title ?? asset.path ?? ""} style={{ width: w, height: h }} draggable={false} />
  ) : (
    <span className="thumb none" style={{ width: w, height: h }} title={title ?? asset.media_id ?? asset.path ?? ""}>
      {asset.media_id ? "원격" : "?"}
    </span>
  );
}

/** Board box for a bundle, placed on the canvas at its saved position. */
export function GroupBox({ group, highlight, onDragEnd }: {
  group: Group;
  highlight: boolean;
  onDragEnd: (dx: number, dy: number) => void;
}) {
  const startDrag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const el = (e.currentTarget as HTMLElement).parentElement!;
    const sx = e.clientX;
    const sy = e.clientY;
    // Scale of the world transform, so screen deltas map to world units.
    const k = el.getBoundingClientRect().width / el.offsetWidth || 1;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      el.style.translate = `${(ev.clientX - sx) / k}px ${(ev.clientY - sy) / k}px`;
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      el.style.translate = "";
      const dx = (ev.clientX - sx) / k;
      const dy = (ev.clientY - sy) / k;
      if (Math.abs(dx) + Math.abs(dy) > 2) onDragEnd(dx, dy);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div id={`group-${group.id}`} className={`group-box kind-${group.kind}${highlight ? " hl" : ""}`} style={{ left: group.x ?? 0, top: group.y ?? 0 }}>
      <div className="group-head" onPointerDown={startDrag} data-no-pan title="끌어서 옮기기">
        ◆ {group.name} <span className="dim">{groupKindName(group.kind)} · 사용 {group.runs}회</span>
      </div>
      <div className="group-files">
        {group.members.map((m) => (
          <figure key={m.id}>
            <Thumb asset={m} w={group.kind === "background" ? 128 : 72} h={72} />
            <figcaption>{m.label ?? m.path?.split("/").pop()}</figcaption>
          </figure>
        ))}
        {!group.members.length && <span className="dim">비어 있음</span>}
      </div>
    </div>
  );
}
