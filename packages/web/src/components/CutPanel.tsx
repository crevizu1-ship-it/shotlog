import { useRef, useState } from "react";
import { api, type Take } from "../api";
import { usePersisted } from "../hooks";
import { cutLabel, shortTime } from "../util";
import { TakeRow } from "./TakeRow";

/** Box colours for take groups (Blueprint comment style). */
export const GROUP_COLORS = ["#3FB8A9", "#E8A04A", "#8C7BFF", "#5A9BEF", "#E0697A", "#8FBF5A"];
const DEFAULT_COLOR = GROUP_COLORS[0];

export type PickMode = "only" | "toggle" | "add" | "clear";

type Row = { take: Take } | { group: NonNullable<Take["group"]>; takes: Take[] };

/** The takes of one cut in one time-ordered list; related takes sit in labeled boxes placed at their first take. */
export function CutPanel({ cut, title, takes, selected, onSelect, onChanged, onJumpGroup, onClose }: {
  cut: string;
  /** Several records shown as one list (a node): its name. */
  title?: string;
  takes: Take[] | undefined;
  selected: Set<string>;
  onSelect: (ts: Take[], mode: PickMode) => void;
  onChanged: () => void;
  onJumpGroup: (id: number) => void;
  onClose: () => void;
}) {
  const anchor = useRef<string | null>(null);
  const [order, setOrder] = usePersisted<"old" | "new">("takeOrder", "old");
  const t0 = (t: Take) => Date.parse(t.started_at ?? t.created_at) || 0;
  // Show only images or only videos: one choice for every list; take numbers stay as they are.
  const [kind, setKind] = usePersisted<"all" | "image" | "video">("takeKind", "all");
  const isVideo = (t: Take) => t.asset.kind === "video";
  const counts = { all: takes?.length ?? 0, video: takes?.filter(isVideo).length ?? 0, image: takes?.filter((t) => !isVideo(t)).length ?? 0 };
  const shown = takes?.filter((t) => kind === "all" || (kind === "video") === isVideo(t));
  const sorted = shown && [...shown].sort((a, b) => (order === "old" ? 1 : -1) * (t0(a) - t0(b) || a.run_id - b.run_id || a.index - b.index));
  const rows: Row[] = [];
  const boxes = new Map<number, Row & { takes: Take[] }>();
  for (const t of sorted ?? []) {
    if (!t.group) {
      rows.push({ take: t });
      continue;
    }
    const box = boxes.get(t.group.id);
    if (box) box.takes.push(t);
    else {
      const b = { group: t.group, takes: [t] };
      boxes.set(t.group.id, b);
      rows.push(b);
    }
  }
  const keyOf = (t: Take) => `${t.run_id}-${t.index}`;
  const pick = (t: Take, how: "only" | "toggle" | "shift") => {
    const list = sorted ?? [];
    const a = anchor.current ? list.findIndex((x) => keyOf(x) === anchor.current) : -1;
    const b = list.findIndex((x) => keyOf(x) === keyOf(t));
    if (how === "shift" && a >= 0 && b >= 0) return onSelect(list.slice(Math.min(a, b), Math.max(a, b) + 1), "add");
    anchor.current = keyOf(t);
    onSelect([t], how === "shift" ? "add" : how);
  };
  const mine = (sorted ?? []).filter((t) => selected.has(`${t.cut}/${t.take_no}`));
  const row = (t: Take) => (
    <TakeRow
      key={`${t.run_id}-${t.index}`}
      take={t}
      showOrigin={t.cut !== cut}
      checked={selected.has(`${t.cut}/${t.take_no}`)}
      onPick={(how) => pick(t, how)}
      onChanged={onChanged}
      onJumpGroup={onJumpGroup}
    />
  );
  return (
    <section className="cut-panel" aria-label={`${cutLabel(cut)} 테이크 목록`} id={`panel-${cut}`}>
      <header>
        <h2>
          {title ?? cutLabel(cut)} · 테이크 {takes?.length ?? "…"}개
        </h2>
        <span className="dim">클릭 = 하나 선택 · Shift = 범위 추가 · Ctrl = 하나씩 더하기/빼기 · 상자 머리를 누르면 접힘</span>
        <div className="spacer" />
        <div role="group" aria-label="종류" className="seg-group">
          {(["all", "image", "video"] as const).map((k) => (
            <button key={k} type="button" className={`seg${kind === k ? " on" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === "all" ? "전체" : k === "image" ? "이미지" : "영상"} {counts[k]}
            </button>
          ))}
        </div>
        <div role="group" aria-label="테이크 정렬" className="seg-group">
          <button type="button" className={`seg${order === "old" ? " on" : ""}`} aria-pressed={order === "old"} onClick={() => setOrder("old")}>
            오래된 순
          </button>
          <button type="button" className={`seg${order === "new" ? " on" : ""}`} aria-pressed={order === "new"} onClick={() => setOrder("new")}>
            최신 순
          </button>
        </div>
        {!title && <button
          type="button"
          className="btn ghost"
          disabled={!mine.length}
          title={mine.length ? "" : "테이크를 체크한 뒤 누르세요"}
          onClick={async () => {
            const label = prompt("상자 이름", "새 그룹");
            if (!label?.trim()) return;
            await api.createTakeGroup(cut, label.trim(), DEFAULT_COLOR, mine.map((t) => ({ cut: t.cut, take_no: t.take_no })));
            onSelect(mine, "clear");
            onChanged();
          }}
        >
          ＋ 선택한 것 묶기{mine.length ? ` (${mine.length})` : ""}
        </button>}
        <button type="button" className="btn ghost" onClick={onClose}>
          닫기
        </button>
      </header>
      {!takes && <p className="dim">불러오는 중…</p>}
      {takes?.length === 0 && <p className="dim">아직 테이크가 없습니다.</p>}
      {!!takes?.length && !sorted?.length && <p className="dim">{kind === "video" ? "영상" : "이미지"} 테이크가 없습니다.</p>}
      {rows.map((r) => ("take" in r ? row(r.take) : <GroupBox key={`g${r.group.id}`} group={r.group} takes={r.takes} cut={cut} onChanged={onChanged} row={row} />))}
    </section>
  );
}

function GroupBox({ group, takes, cut, onChanged, row }: {
  group: NonNullable<Take["group"]>;
  takes: Take[];
  cut: string;
  onChanged: () => void;
  row: (t: Take) => React.ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(group.collapsed);
  const [menu, setMenu] = useState(false);
  const color = group.color ?? DEFAULT_COLOR;
  const times = takes.map((t) => t.started_at ?? t.created_at).sort();
  const [first, last] = [shortTime(times[0]), shortTime(times[times.length - 1])];
  const sameDay = first.split(" ")[0] === last.split(" ")[0];
  const span = !times.length ? "" : first === last ? first : `${first}~${sameDay ? last.split(" ")[1] : last}`;
  const origins = [...new Set(takes.filter((t) => t.cut !== cut).map((t) => t.cut))];
  const toggle = async () => {
    setCollapsed(!collapsed);
    if (group.record) return; // a box made by the name rule has nothing stored
    await api.updateTakeGroup(group.id, { collapsed: !collapsed });
  };
  return (
    <section className="take-box" style={{ ["--box" as string]: color }} aria-label={`그룹 ${group.label}`}>
      <header>
        <button type="button" className="box-toggle" aria-expanded={!collapsed} onClick={toggle}>
          <span aria-hidden="true">{collapsed ? "▸" : "▾"}</span> <strong>{group.label}</strong>
          <span className="box-meta">
            테이크 {takes.length}개 · {span}
          </span>
        </button>
        <div className="spacer" />
        {origins.length > 0 && <span className="box-origin">원래 이름: {origins.join(", ")}</span>}
        <button type="button" className="box-edit" aria-label="그룹 이름·색 바꾸기" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          ⋯
        </button>
        {menu && group.record && (
          <div className="box-menu" role="dialog" aria-label="기록 편집">
            <button
              type="button"
              className="btn ghost"
              onClick={async () => {
                await api.linkRecords([group.record!], "detach");
                onChanged();
              }}
            >
              컷에서 떼기
            </button>
          </div>
        )}
        {menu && !group.record && (
          <div className="box-menu" role="dialog" aria-label="그룹 편집">
            <button
              type="button"
              className="btn ghost"
              onClick={async () => {
                const label = prompt("상자 이름", group.label);
                if (!label?.trim()) return;
                await api.updateTakeGroup(group.id, { label: label.trim() });
                setMenu(false);
                onChanged();
              }}
            >
              이름 바꾸기
            </button>
            <div className="swatches" role="group" aria-label="색">
              {GROUP_COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  className={`swatch${c === color ? " on" : ""}`}
                  style={{ background: c }}
                  aria-label={`색 ${c}`}
                  aria-pressed={c === color}
                  onClick={async () => {
                    await api.updateTakeGroup(group.id, { color: c });
                    onChanged();
                  }}
                />
              ))}
            </div>
            <button
              type="button"
              className="btn ghost"
              onClick={async () => {
                if (!confirm(`'${group.label}' 상자를 풉니다. 테이크는 그대로 남아요.`)) return;
                await api.deleteTakeGroup(group.id);
                onChanged();
              }}
            >
              묶음 풀기
            </button>
          </div>
        )}
      </header>
      {!collapsed && <div className="box-body">{takes.map(row)}</div>}
    </section>
  );
}
