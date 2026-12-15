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
          에셋에서 보기 ↗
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

