import type { Take } from "../api";
import { usePersisted } from "../hooks";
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
  const [order, setOrder] = usePersisted<"old" | "new">("takeOrder", "old");
  const t0 = (t: Take) => Date.parse(t.started_at ?? t.created_at) || 0;
  const sorted = takes && [...takes].sort((a, b) => (order === "old" ? 1 : -1) * (t0(a) - t0(b) || a.take_no - b.take_no));
  return (
    <section className="cut-panel" aria-label={`${cutLabel(cut)} 테이크 목록`} id={`panel-${cut}`}>
      <header>
        <h2>
          {cutLabel(cut)} · 테이크 {takes?.length ?? "…"}개
        </h2>
        <span className="dim">체크해서 비교 · 펼치면 프롬프트와 설정</span>
        <div className="spacer" />
        <div role="group" aria-label="테이크 정렬" className="seg-group">
          <button type="button" className={`seg${order === "old" ? " on" : ""}`} aria-pressed={order === "old"} onClick={() => setOrder("old")}>
            오래된 순
          </button>
          <button type="button" className={`seg${order === "new" ? " on" : ""}`} aria-pressed={order === "new"} onClick={() => setOrder("new")}>
            최신 순
          </button>
        </div>
        <button type="button" className="btn ghost" onClick={onClose}>
          닫기
        </button>
      </header>
      {!takes && <p className="dim">불러오는 중…</p>}
      {takes?.length === 0 && <p className="dim">아직 테이크가 없습니다.</p>}
      {sorted?.map((t) => (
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
