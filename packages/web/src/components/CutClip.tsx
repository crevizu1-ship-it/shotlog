import { BASE } from "../api";
import type { ClipLayout, TimelineMode } from "../layout";
import { CLIP } from "../layout";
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
 * marker; a cut without one shows its newest take, faded and marked "최신 · 픽스 전".
 */
export function CutClip({ item, mode, pxPerSec, expanded, onToggle, highlight, onPick }: Props) {
  const { cut } = item;
  const fixed = cut.cover; // the decided take, else the newest
  const thumb = fixed ? `${BASE}/api/thumbs/${fixed.asset_id}` : null;
  // Always the whole picture: once when the clip is wide or equal, repeated like a film strip by length.
  const ratio = fixed?.width && fixed.height ? fixed.width / fixed.height : 16 / 9;
  const tile = Math.round(CLIP.boxH * ratio);
  const strip = mode === "time" && tile * 2 <= item.w;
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
      <div className="clip-label" style={{ height: CLIP.labelH }} title={`${label} · 테이크 ${cut.takes}개${cut.records.length ? `\n들어 있는 기록: ${cut.records.join(", ")}` : ""}`}>
        <strong>{label}</strong> <span className="count">({cut.takes})</span>
      </div>
      <div className={`clip-box${expanded ? " open" : ""}`} style={{ height: CLIP.boxH }}>
        {thumb ? (
          <div
            className={`clip-media${strip ? " strip" : ""}${fixed?.fixed ? "" : " unfixed"}`}
            style={{
              backgroundImage: `url(${thumb})`,
              backgroundSize: strip ? `${tile}px 100%` : "contain",
            }}
            role="img"
            aria-label={`${label} ${fixed?.fixed ? "픽스" : "최신"} 테이크 ${fixed?.take_no ?? ""}`}
          />
        ) : (
          <div className="clip-empty">테이크 없음</div>
        )}
        {item.estimated && mode === "time" && <span className="clip-est">길이 미정</span>}
        {fixed && !fixed.fixed && <span className="clip-latest">최신 · 픽스 전</span>}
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
