import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, BASE, type Cut } from "../api";
import { clipFixed, type ClipLayout } from "../layout";
import { cutLabel, secs } from "../util";

export const CONTI_W = 1500;
const PIC_W = 300;

function clock(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
}

/** Fixed take as the storyboard picture: its own aspect ratio; a video plays on hover. */
function Picture({ cut }: { cut: Cut }) {
  const f = clipFixed(cut);
  const vid = useRef<HTMLVideoElement>(null);
  if (!f) return <div className="conti-nopic">픽스 없음</div>;
  const h = f.width && f.height ? Math.round((PIC_W * f.height) / f.width) : Math.round((PIC_W * 9) / 16);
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
        style={{ width: PIC_W, height: h }}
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
  return <img className="conti-pic" src={thumb} alt={`${cutLabel(cut.id)} 테이크 ${f.take_no ?? ""}`} style={{ width: PIC_W, height: h }} draggable={false} />;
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
  // Where the top of the screen is, in canvas units, relative to the table.
  const below = -view.y / view.k - top;
  const maxShift = Math.max(0, (body.current?.offsetHeight ?? 0) - 40);
  const shift = Math.min(Math.max(0, below), maxShift);
  return (
    <div className="conti" ref={body} style={{ top, left: 0 }} role="table" aria-label="콘티">
      <div className="conti-line conti-headline" style={shift ? { transform: `translateY(${shift}px)` } : undefined}>
      <div className="conti-row conti-head" role="row" style={{ width: CONTI_W }}>
        <div role="columnheader">컷 (시간)</div>
        <div role="columnheader">이미지</div>
        <div role="columnheader">대사·설명</div>
        <div role="columnheader">비고</div>
        <div role="columnheader">프롬프트</div>
        <div role="columnheader" aria-label="히스토리" />
      </div>
      </div>
      {layout.map(({ cut, dur, estimated }) => {
        const f = clipFixed(cut);
        return (
          <div key={cut.id} className="conti-line">
          <div id={`conti-${cut.id}`} className={`conti-row${highlight === cut.id ? " hl" : ""}`} role="row" style={{ width: CONTI_W }}>
            <button type="button" className="conti-cut" onClick={() => onPick(cut.id)} data-no-pan title="타임라인에서 보기">
              <strong>{cutLabel(cut.id)}</strong>
              <span className="dim">
                {clock(cut.start_sec)}–{clock(cut.start_sec + dur)}
              </span>
              <span>{estimated ? `~${secs(dur)}` : secs(dur)}</span>
              {f?.take_no != null && <span className="dim">픽스 테이크 {f.take_no}</span>}
            </button>
            <div className="conti-picture" role="cell" onClick={() => onPick(cut.id)}>
              <Picture cut={cut} />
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
          {open.includes(cut.id) && <div className="conti-history">{history(cut.id)}</div>}
          </div>
        );
      })}
      {!layout.length && <p className="conti-empty" style={{ width: CONTI_W }}>아직 영상에 들어갈 컷(cut_001 …)이 없어요.</p>}
    </div>
  );
}
