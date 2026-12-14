import type { Take } from "../api";
import { cutLabel } from "../util";
import { TakeRow } from "./TakeRow";

/** The takes of one cut, oldest first, opened from the timeline's ▼. */
export function CutPanel({ cut, takes, selected, onSelect, onChanged, onJumpGroup, onClose }: {
  cut: string;
  takes: Take[] | undefined;
  selected: Set<string>;
  onSelect: (t: Take, v: boolean) => void;
  onChanged: () => void;
  onJumpGroup: (id: number) => void;
  onClose: () => void;
}) {
  return (
    <section className="cut-panel" aria-label={`${cutLabel(cut)} 테이크 목록`} id={`panel-${cut}`}>
      <header>
        <h2>
          {cutLabel(cut)} · 테이크 {takes?.length ?? "…"}개
        </h2>
        <span className="dim">시간순 · 체크해서 비교 · 펼치면 프롬프트와 설정</span>
        <div className="spacer" />
        <button type="button" className="btn ghost" onClick={onClose}>
          닫기
        </button>
      </header>
      {!takes && <p className="dim">불러오는 중…</p>}
      {takes?.length === 0 && <p className="dim">아직 테이크가 없습니다.</p>}
      {takes?.map((t) => (
        <TakeRow
          key={`${t.run_id}-${t.index}`}
          take={t}
          checked={selected.has(`${t.cut}/${t.take_no}`)}
          onCheck={(v) => onSelect(t, v)}
          onChanged={onChanged}
          onJumpGroup={onJumpGroup}
        />
      ))}
    </section>
  );
}
