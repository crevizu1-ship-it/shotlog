import { BASE } from "../api";
import type { ClipLayout, TimelineMode } from "../layout";
import { CLIP, clipFixed } from "../layout";
import { cutLabel, secs } from "../util";

interface Props {
  item: ClipLayout;
  mode: TimelineMode;
  pxPerSec: number;
  expanded: boolean;
  onToggle: () => void;
  /** 콘티 view: lit with its storyboard row; a click shows that row. */
  highlight?: boolean;
  onPick?: () => void;
}

/**
 * One cut on the main timeline. Everything here is a fixed take, so no fix
 * marker; a cut without one shows an empty "픽스 없음" placeholder.
 */
export function CutClip({ item, mode, pxPerSec, expanded, onToggle, highlight, onPick }: Props) {
  const { cut } = item;
  const fixed = clipFixed(cut);
  const thumb = fixed ? `${BASE}/api/thumbs/${fixed.asset_id}` : null;
  const label = cutLabel(cut.id);
  const prev = mode === "time" && cut.prev_duration_sec != null ? cut.prev_duration_sec : null;
  return (
    <div
      id={`clip-${cut.id}`}
      className={`clip ${mode}${highlight ? " hl" : ""}${onPick ? " pickable" : ""}${cut.blocked ? " blocked" : ""}`}
      style={{ left: item.x, width: item.w }}
      data-cut={cut.id}
      onClick={onPick ? (e) => !(e.target as HTMLElement).closest("button") && onPick() : undefined}
    >
      <div className="clip-label" style={{ height: CLIP.labelH }} title={`${label} · 테이크 ${cut.takes}개`}>
        <strong>{label}</strong> <span className="count">({cut.takes})</span>
      </div>
      <div className={`clip-box${expanded ? " open" : ""}`} style={{ height: CLIP.boxH }}>
        {thumb ? (
          <div
            className={`clip-media${mode === "time" ? " strip" : ""}`}
            style={{
              backgroundImage: `url(${thumb})`,
              backgroundSize: mode === "time" ? `${Math.max(40, (CLIP.boxH * 16) / 9)}px 100%` : "cover",
            }}
            role="img"
            aria-label={`${label} 픽스 테이크 ${fixed?.take_no ?? ""}`}
          />
        ) : (
          <div className="clip-empty">픽스 없음</div>
        )}
        {item.estimated && mode === "time" && <span className="clip-est">길이 미정</span>}
        {cut.blocked && <span className="clip-blocked">안 씀</span>}
        {prev != null && (
          <>
            <span className="clip-prev" style={{ width: Math.max(4, prev * pxPerSec - 3) }} />
            <span className="clip-change">
              {prev.toFixed(1)}→{(cut.duration_sec ?? 0).toFixed(1)}초
            </span>
          </>
        )}
      </div>
      <div className="clip-foot" style={{ height: CLIP.footH }}>
        <span className="clip-dur">{item.estimated ? `~${secs(item.dur)}` : secs(item.dur)}</span>
        <button
          type="button"
          className={`icon-btn${expanded ? " on" : ""}`}
          aria-label={`${label} 테이크 ${expanded ? "접기" : "펼치기"}`}
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {expanded ? "▲" : "▼"}
        </button>
      </div>
    </div>
  );
}
