import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, BASE, type Cut } from "../api";
import { clipFixed, type ClipLayout } from "../layout";
import { cutLabel, secs } from "../util";
import { SceneActions, SceneCell } from "./Scenes";

export const CONTI_W = 1564;
const HIST_W = 1320;
const HIST_GAP = 18;
const PIC_W = 150;
const PIC_H = 200; // tall (9:16) pictures stop here

function clock(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
}

/** Fixed take as the storyboard picture: its own aspect ratio; a video plays on hover. */
function Picture({ cut }: { cut: Cut }) {
  const f = cut.cover; // the decided take, else the newest
  const vid = useRef<HTMLVideoElement>(null);
  if (!f) return <div className="conti-nopic">테이크 없음</div>;
  const ratio = f.width && f.height ? f.width / f.height : 16 / 9;
  const w = Math.min(PIC_W, Math.round(PIC_H * ratio));
  const h = Math.round(w / ratio);
  const thumb = `${BASE}/api/thumbs/${f.asset_id}`;
  if (f.kind === "video")
    return (
      <video
        ref={vid}
        className="conti-pic"
        src={`${BASE}/api/files/${f.asset_id}`}
        poster={thumb}
        muted
        loop
        playsInline
        preload="none"
        style={{ width: w, height: h }}
        onMouseEnter={() => void vid.current?.play().catch(() => {})}
        onMouseLeave={() => vid.current?.pause()}
        onClick={(e) => {
          const v = e.currentTarget;
          if (v.paused) void v.play().catch(() => {});
          else v.pause();
        }}
        title={`테이크 ${f.take_no ?? ""} · 마우스를 올리면 재생`}
      />
    );
  return <img className="conti-pic" src={thumb} alt={`${cutLabel(cut.id)} 테이크 ${f.take_no ?? ""}`} style={{ width: w, height: h }} draggable={false} />;
}

/** Click to write; Ctrl+Enter or clicking away saves, Esc cancels. */
function TextCell({ value, placeholder, onSave }: { value: string | null; placeholder: string; onSave: (v: string) => Promise<void> }) {
  const [edit, setEdit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (edit != null) box.current?.focus();
  }, [edit != null]);
  const save = async () => {
    if (edit == null) return;
    if (edit === (value ?? "")) return setEdit(null);
    setBusy(true);
    try {
      await onSave(edit);
      setEdit(null);
    } finally {
      setBusy(false);
    }
  };
  if (edit != null)
    return (
      <textarea
        ref={box}
        className="conti-edit"
        value={edit}
        disabled={busy}
        onChange={(e) => setEdit(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Escape") setEdit(null);
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void save();
        }}
        data-no-pan
      />
    );
  return (
    <button type="button" className={`conti-text${value ? "" : " empty"}`} onClick={() => setEdit(value ?? "")} data-no-pan title="눌러서 쓰기">
      {value || placeholder}
    </button>
  );
}

/** The border between rows (over the cut and image columns only): hover shows (+); a click inserts a cut there. */
function InsertLine({ after, onChanged }: { after: string | null; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="conti-insert"
      data-no-pan
      disabled={busy}
      title={after ? `${cutLabel(after)} 다음에 컷 넣기` : "맨 앞에 컷 넣기"}
      aria-label={after ? `${cutLabel(after)} 다음에 컷 넣기` : "맨 앞에 컷 넣기"}
      onClick={async () => {
        setBusy(true);
        try {
          await api.insertCut(after);
          onChanged();
        } finally {
          setBusy(false);
        }
      }}
    >
      <span className="plus">+</span>
    </button>
  );
}

/** Prompt of the fixed take: two lines, ▸ shows all of it. */
function PromptCell({ cut }: { cut: Cut }) {
  const [open, setOpen] = useState(false);
  const p = clipFixed(cut)?.prompt?.trim();
  if (!p) return <span className="conti-none">—</span>;
  return (
    <div className={`conti-prompt${open ? " open" : ""}`}>
      <button type="button" className="conti-more" onClick={() => setOpen(!open)} data-no-pan aria-expanded={open} title={open ? "줄이기" : "전부 보기"}>
        {open ? "▾" : "▸"}
      </button>
      <p>{p}</p>
    </div>
  );
}

/**
 * The storyboard: one row per cut of the video, attached under the timeline and running down like a
 * spreadsheet (no pages). The column titles stay at the top of the screen while you move down.
 */
export function ContiTable({
  layout,
  top,
  view,
  highlight,
  onPick,
  onChanged,
  open,
  onToggle,
  history,
}: {
  layout: ClipLayout[];
  top: number;
  view: { y: number; k: number };
  highlight: string | null;
  onPick: (cut: string) => void;
  onChanged: () => void;
  open: string[];
  onToggle: (cut: string) => void;
  history: (cut: string) => ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  // A history opens beside its row and hangs down over the rows below without changing their height.
  // Histories that would overlap go in further columns to the right.
  const [cols, setCols] = useState<Record<string, number>>({});
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const place = () => {
      const ends: number[] = [];
      const next: Record<string, number> = {};
      for (const h of Array.from(el.querySelectorAll<HTMLElement>(".conti-history"))) {
        const line = h.parentElement!;
        const top = line.offsetTop;
        let c = ends.findIndex((e) => e + HIST_GAP <= top);
        if (c < 0) c = ends.length;
        ends[c] = top + h.offsetHeight;
        next[line.dataset.cut!] = c;
      }
      setCols((o) => (JSON.stringify(o) === JSON.stringify(next) ? o : next));
    };
    place();
    const ro = new ResizeObserver(place);
    el.querySelectorAll(".conti-history").forEach((h) => ro.observe(h));
    return () => ro.disconnect();
  });
  // Times on the finished video: cuts marked "안 씀" take no time.
  const cuts = layout.map((l) => l.cut);
  const startOf = new Map<string, number>();
  let t = 0;
  for (const l of layout) {
    startOf.set(l.cut.id, t);
    if (!l.cut.blocked) t += l.dur;
  }
  // Where the top of the screen is, in canvas units, relative to the table.
  const below = -view.y / view.k - top;
  const maxShift = Math.max(0, (body.current?.offsetHeight ?? 0) - 40);
  const shift = Math.min(Math.max(0, below), maxShift);
  return (
    <div className="conti" ref={body} style={{ top, left: 0 }} role="table" aria-label="콘티">
      <div className="conti-line conti-headline" style={shift ? { transform: `translateY(${shift}px)` } : undefined}>
      <div className="conti-row conti-head" role="row" style={{ width: CONTI_W }}>
        <div role="columnheader">씬</div>
        <div role="columnheader">컷 (시간)</div>
        <div role="columnheader">이미지</div>
        <div role="columnheader">대사·설명</div>
        <div role="columnheader">비고</div>
        <div role="columnheader">프롬프트</div>
        <div role="columnheader" aria-label="히스토리" />
      </div>
      </div>
      <InsertLine after={null} onChanged={onChanged} />
      {layout.map(({ cut, dur, estimated }, i) => {
        const f = clipFixed(cut);
        const newScene = i > 0 && (cuts[i - 1].scene?.no ?? "") !== (cut.scene?.no ?? "");
        const start = startOf.get(cut.id) ?? 0;
        return (
          <div key={cut.id} data-cut={cut.id} className={`conti-line${cut.blocked ? " blocked" : ""}`}>
          <div id={`conti-${cut.id}`} className={`conti-row${highlight === cut.id ? " hl" : ""}${newScene ? " new-scene" : ""}`} role="row" style={{ width: CONTI_W }}>
            <SceneCell cuts={cuts} index={i} onChanged={onChanged} />
            <button type="button" className="conti-cut" onClick={() => onPick(cut.id)} data-no-pan title="타임라인에서 보기">
              <strong>{cutLabel(cut.id)}</strong>
              {cut.blocked ? (
                <span className="conti-blocked-tag">안 씀</span>
              ) : (
                <span className="dim">
                  {clock(start)}–{clock(start + dur)}
                </span>
              )}
              <span>{estimated ? `~${secs(dur)}` : secs(dur)}</span>
              {f?.take_no != null && <span className="dim">픽스 테이크 {f.take_no}</span>}
            </button>
            <SceneActions cuts={cuts} index={i} onChanged={onChanged} />
            <button
              type="button"
              className="conti-remove"
              data-no-pan
              title="영상에서 빼기 (지우지 않음)"
              aria-label={`${cutLabel(cut.id)} 영상에서 빼기`}
              onClick={async () => {
                const msg = cut.takes
                  ? `${cutLabel(cut.id)}을(를) 영상에서 뺄까요?\n테이크와 파일은 지우지 않아요. '뺀 컷'에 남고 언제든 되살릴 수 있어요.`
                  : `비어 있는 ${cutLabel(cut.id)}을(를) 없앨까요?`;
                if (!confirm(msg)) return;
                await api.cutAction(cut.id, "remove");
                onChanged();
              }}
            >
              ×
            </button>
            <div className="conti-picture" role="cell" onClick={() => onPick(cut.id)}>
              <Picture cut={cut} />
              {cut.cover && !cut.cover.fixed && <span className="conti-latest">최신 · 픽스 전</span>}
              <button
                type="button"
                className={`conti-block${cut.blocked ? " on" : ""}`}
                data-no-pan
                aria-pressed={cut.blocked}
                title={cut.blocked ? "다시 쓰기" : "일단 안 씀 (지우지 않음)"}
                onClick={async (e) => {
                  e.stopPropagation();
                  await api.cutAction(cut.id, cut.blocked ? "unblock" : "block");
                  onChanged();
                }}
              >
                ⊘
              </button>
            </div>
            <div role="cell">
              <TextCell
                value={cut.conti?.dialogue ?? null}
                placeholder="대사 혹은 설명"
                onSave={async (v) => {
                  await api.setConti(cut.id, { dialogue: v });
                  onChanged();
                }}
              />
            </div>
            <div role="cell">
              <TextCell
                value={cut.conti?.note ?? null}
                placeholder="비고"
                onSave={async (v) => {
                  await api.setConti(cut.id, { note: v });
                  onChanged();
                }}
              />
              {f?.run_note && <p className="conti-runnote" title="픽스 테이크에 적힌 비고">테이크 비고: {f.run_note}</p>}
            </div>
            <div role="cell">
              <PromptCell cut={cut} />
            </div>
            <div role="cell" className="conti-hist-cell">
              <button
                type="button"
                className={`conti-hist${open.includes(cut.id) ? " on" : ""}`}
                onClick={() => onToggle(cut.id)}
                aria-expanded={open.includes(cut.id)}
                data-no-pan
                title={open.includes(cut.id) ? "히스토리 닫기" : `${cutLabel(cut.id)} 히스토리 보기 (테이크 ${cut.takes}개)`}
              >
                {open.includes(cut.id) ? "◀" : "▶"}
                <span>{cut.takes}</span>
              </button>
            </div>
          </div>
          {open.includes(cut.id) && (
            <div className="conti-history" style={{ left: CONTI_W + HIST_GAP + (cols[cut.id] ?? 0) * (HIST_W + HIST_GAP), width: HIST_W }}>
              {history(cut.id)}
            </div>
          )}
          <InsertLine after={cut.id} onChanged={onChanged} />
          </div>
        );
      })}
      {!layout.length && <p className="conti-empty" style={{ width: CONTI_W }}>아직 컷이 없어요. 컷 번호가 든 이름(cut_001, c01, exit_c01 …)으로 기록하면 여기에 나와요.</p>}
    </div>
  );
}
