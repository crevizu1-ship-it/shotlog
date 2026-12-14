import { useEffect, useRef, useState } from "react";
import { api, type Comparison, type Stroke, type Take } from "../api";
import { clamp, cutLabel } from "../util";

type Mode = "side" | "swipe" | "flicker" | "diff";
const MODES: [Mode, string][] = [
  ["side", "나란히"],
  ["swipe", "스와이프"],
  ["flicker", "깜빡이 (Space)"],
  ["diff", "차이"],
];

/**
 * Compare popup for 2–4 takes. Zoom and drag move every take together;
 * videos play in sync. Pencil marks are saved as annotations on top of the
 * take (the original file is never touched).
 */
export function Compare({ takes, onClose, onChanged }: { takes: Take[]; onClose: () => void; onChanged: () => void }) {
  const [mode, setMode] = useState<Mode>("side");
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [swipe, setSwipe] = useState(50);
  const [flick, setFlick] = useState(0);
  const [pencil, setPencil] = useState(false);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [diffs, setDiffs] = useState<(Comparison | null)[]>([]);
  const videos = useRef<(HTMLVideoElement | null)[]>([]);
  const hasVideo = takes.some((t) => t.asset.kind === "video");
  const maxDur = Math.max(0, ...takes.map((t) => t.asset.duration_sec ?? 0));
  const pair = takes.slice(0, 2);

  useEffect(() => {
    const base = takes[0];
    Promise.all(takes.slice(1).map((t) => api.compare(base.run_id, t.run_id).catch(() => null))).then(setDiffs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takes.map((t) => t.run_id).join(",")]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      if (e.key === "Escape") onClose();
      if (e.key === " ") {
        e.preventDefault();
        setMode("flicker");
        setFlick((i) => (i + 1) % takes.length);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [takes.length, onClose]);

  const vids = () => videos.current.filter((v): v is HTMLVideoElement => !!v);
  const playAll = () => {
    const vs = vids();
    if (playing) {
      vs.forEach((v) => v.pause());
      setPlaying(false);
      return;
    }
    // Start together; restart from 0 once the longest one has finished.
    const start = time >= maxDur - 0.05 ? 0 : time;
    vs.forEach((v) => {
      v.currentTime = Math.min(start, v.duration || start);
      void v.play().catch(() => {});
    });
    setPlaying(true);
  };
  const seekAll = (t: number) => {
    vids().forEach((v) => (v.currentTime = Math.min(t, v.duration || t)));
    setTime(t);
  };

  const onWheel = (e: React.WheelEvent) => {
    const factor = Math.exp(-e.deltaY * 0.0015);
    setView((v) => {
      const k = clamp(v.k * factor, 1, 12);
      return { k, x: (v.x * k) / v.k, y: (v.y * k) / v.k };
    });
  };
  const onPanStart = (e: React.PointerEvent) => {
    if (pencil || e.button !== 0 || (e.target as HTMLElement).closest("button, input")) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const v0 = view;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setView({ ...v0, x: v0.x + ev.clientX - sx, y: v0.y + ev.clientY - sy });
    const el = e.currentTarget as HTMLElement;
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  const transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
  const layer = (t: Take, i: number, extra?: React.CSSProperties) => (
    <MediaLayer
      key={`${t.cut}/${t.take_no}`}
      take={t}
      style={extra}
      pencil={pencil && mode !== "diff"}
      hideMarkup={mode === "diff"}
      time={time}
      videoRef={(el) => (videos.current[i] = el)}
      onTime={t.asset.duration_sec === maxDur ? setTime : undefined}
      onEnded={t.asset.duration_sec === maxDur ? () => setPlaying(false) : undefined}
      onSaved={onChanged}
    />
  );
  const aspect = (t: Take) => (t.asset.width && t.asset.height ? `${t.asset.width} / ${t.asset.height}` : "16 / 9");

  return (
    <div className="modal-backdrop" role="presentation" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="compare" role="dialog" aria-modal="true" aria-label="테이크 비교">
        <div className="compare-bar">
          <h2>
            {cutLabel(takes[0].cut)} 비교 · {takes.map((t) => (t.cut === takes[0].cut ? `T${t.take_no}` : `${cutLabel(t.cut)} T${t.take_no}`)).join(" / ")}
          </h2>
          <div role="group" aria-label="비교 모드" className="seg-group">
            {MODES.map(([m, label]) => (
              <button key={m} type="button" className={`seg${mode === m ? " on" : ""}`} onClick={() => setMode(m)} aria-pressed={mode === m}>
                {label}
              </button>
            ))}
          </div>
          <span className="sync-pill">확대 {Math.round(view.k * 100)}% · 드래그 동기화</span>
          <div className="spacer" />
          <button type="button" className={`btn${pencil ? " on" : ""}`} onClick={() => setPencil(!pencil)} aria-pressed={pencil}>
            펜슬 마킹{pencil ? " 켜짐" : ""}
          </button>
          <button type="button" className="btn ghost" onClick={() => setView({ x: 0, y: 0, k: 1 })}>
            맞춤
          </button>
          <button type="button" className="icon-btn" aria-label="닫기" onClick={onClose}>
            ✕
          </button>
        </div>

        {mode === "side" && (
          <div className="compare-grid" style={{ gridTemplateColumns: `repeat(${takes.length}, minmax(0, 1fr))` }}>
            {takes.map((t, i) => (
              <div key={`${t.cut}/${t.take_no}`} className="panel">
                <div className="stage" onWheel={onWheel} onPointerDown={onPanStart}>
                  <div className="frame" style={{ aspectRatio: aspect(t) }}>
                    <div className="zoom" style={{ transform }}>
                      {layer(t, i)}
                    </div>
                  </div>
                  <span className="badge tl">
                    T{t.take_no} · {t.model ?? t.provider}
                  </span>
                  <span className={`badge br pill${t.refeed ? " warn" : ""}`}>depth {t.asset.depth}</span>
                </div>
                <PanelNotes take={t} />
              </div>
            ))}
          </div>
        )}

        {mode !== "side" && (
          <div className="panel single">
            <div className="stage big" onWheel={onWheel} onPointerDown={onPanStart}>
              <div className="frame" style={{ aspectRatio: aspect(takes[0]) }}>
                <div className="zoom" style={{ transform }}>
                  {mode === "flicker" && layer(takes[flick % takes.length], flick % takes.length)}
                  {mode === "swipe" && (
                    <>
                      {layer(pair[0], 0)}
                      {pair[1] && layer(pair[1], 1, { position: "absolute", inset: 0, clipPath: `inset(0 0 0 ${swipe}%)` })}
                      <span className="swipe-line" style={{ left: `${swipe}%` }} />
                    </>
                  )}
                  {mode === "diff" && (
                    <>
                      {layer(pair[0], 0)}
                      {pair[1] && layer(pair[1], 1, { position: "absolute", inset: 0, mixBlendMode: "difference" })}
                    </>
                  )}
                </div>
              </div>
              <span className="badge tl">
                {mode === "flicker"
                  ? `T${takes[flick % takes.length].take_no} · Space로 전환`
                  : mode === "diff"
                    ? `T${pair[0].take_no} ↔ T${pair[1]?.take_no ?? "-"} 차이`
                    : `왼쪽 T${pair[0].take_no} / 오른쪽 T${pair[1]?.take_no ?? "-"}`}
              </span>
            </div>
            {mode === "swipe" && (
              <input className="swipe-range" type="range" min={0} max={100} value={swipe} onChange={(e) => setSwipe(Number(e.target.value))} aria-label="스와이프 위치" />
            )}
            {mode === "diff" && <p className="dim small">두 테이크가 겹쳐서 다른 부분만 밝게 보입니다 (앞의 2개).</p>}
          </div>
        )}

        {hasVideo && (
          <div className="video-bar">
            <button type="button" className="btn" onClick={playAll}>
              {playing ? "일시정지" : "동시 재생"}
            </button>
            <div className="timebar">
              <input type="range" min={0} max={maxDur || 1} step={0.01} value={time} onChange={(e) => seekAll(Number(e.target.value))} aria-label="재생 위치" />
              {takes.flatMap((t) =>
                t.annotations
                  .filter((a) => a.time_sec != null)
                  .map((a) => <span key={a.id} className="marker" style={{ left: `${((a.time_sec ?? 0) / (maxDur || 1)) * 100}%` }} title={`T${t.take_no}: ${a.text ?? "마킹"}`} />),
              )}
            </div>
            <span className="dim small">{time.toFixed(2)}초 · 빨간 마커 = 메모/마킹 위치</span>
          </div>
        )}

        <div className="diffs">
          {takes.slice(1).map((t, i) => {
            const d = diffs[i];
            return (
              <div key={`${t.cut}/${t.take_no}`} className="diff">
                <div className="sub">
                  프롬프트 차이 (T{takes[0].take_no} → T{t.take_no})
                </div>
                {!d && <p className="dim small">불러오는 중…</p>}
                {d && (
                  <>
                    <p className="diff-text">
                      {d.prompt.every((o) => o.op === "same") ? (
                        <span className="dim">프롬프트 같음</span>
                      ) : (
                        d.prompt.map((o, j) => (
                          <span key={j} className={o.op}>
                            {o.text}
                          </span>
                        ))
                      )}
                    </p>
                    <div className="changed">
                      {[...d.fields, ...d.settings.filter((s) => s.key !== "seed")].map((c) => (
                        <span key={c.key}>
                          {c.key}: {fmt(c.a)} → {fmt(c.b)}
                        </span>
                      ))}
                      {!d.fields.length && !d.settings.length && <span className="dim">설정 같음</span>}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const fmt = (v: unknown) => (v === undefined || v === null ? "없음" : typeof v === "object" ? JSON.stringify(v) : String(v));

function PanelNotes({ take }: { take: Take }) {
  const notes = take.annotations.filter((a) => a.kind === "note");
  return (
    <div className="panel-notes">
      {take.fixedFor.length > 0 && <span className="pill status fix">★ 픽스</span>}
      {notes.map((n) => (
        <span key={n.id}>
          {n.time_sec != null ? `${n.time_sec.toFixed(1)}초 ` : ""}
          {n.text}
        </span>
      ))}
    </div>
  );
}

/** The image or video of a take plus its pencil markup overlay (normalized 0..1 strokes). */
function MediaLayer({ take, style, pencil, hideMarkup, time, videoRef, onTime, onEnded, onSaved }: {
  onEnded?: () => void;
  take: Take;
  hideMarkup?: boolean;
  style?: React.CSSProperties;
  pencil: boolean;
  time: number;
  videoRef: (el: HTMLVideoElement | null) => void;
  onTime?: (t: number) => void;
  onSaved: () => void;
}) {
  const a = take.asset;
  const svg = useRef<SVGSVGElement>(null);
  const [draft, setDraft] = useState<[number, number][] | null>(null);
  const local = useRef<HTMLVideoElement | null>(null);
  const isVideo = a.kind === "video";
  const visible = hideMarkup ? [] : take.annotations.filter(
    (n) => n.kind === "markup" && n.strokes && (!isVideo || n.time_sec == null || Math.abs(n.time_sec - time) < 0.6),
  );
  const pt = (e: React.PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)];
  };
  const down = (e: React.PointerEvent) => {
    if (!pencil) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setDraft([pt(e)]);
  };
  const move = (e: React.PointerEvent) => draft && setDraft([...draft, pt(e)]);
  const up = async () => {
    if (!draft) return;
    const pts = draft.length === 1 ? [draft[0], draft[0]] : draft;
    setDraft(null);
    const stroke: Stroke = { points: pts.map(([x, y]) => [round(x), round(y)]), color: "#FF5A4A", width: 3 };
    await api.addMarkup(a.id, [stroke], isVideo ? (local.current?.currentTime ?? time) : null);
    onSaved();
  };
  const path = (p: [number, number][]) => p.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join(" ");
  return (
    <div className="media-layer" style={style}>
      {isVideo && a.fileUrl ? (
        <video
          ref={(el) => {
            local.current = el;
            videoRef(el);
          }}
          src={a.fileUrl}
          muted
          playsInline
          preload="auto"
          onTimeUpdate={onTime ? (e) => onTime((e.target as HTMLVideoElement).currentTime) : undefined}
          onEnded={onEnded}
        />
      ) : a.fileUrl ? (
        <img src={a.fileUrl} alt={a.path ?? ""} draggable={false} />
      ) : (
        <div className="thumb none">파일 없음</div>
      )}
      <svg
        ref={svg}
        className={`markup${pencil ? " drawing" : ""}`}
        viewBox="0 0 1 1"
        preserveAspectRatio="none"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        aria-hidden="true"
      >
        {visible.flatMap((n) =>
          (n.strokes ?? []).map((s, i) => <path key={`${n.id}-${i}`} d={path(s.points)} stroke={s.color ?? "#FF5A4A"} strokeWidth={s.width ?? 3} />),
        )}
        {draft && <path d={path(draft)} stroke="#FF5A4A" strokeWidth={3} />}
      </svg>
    </div>
  );
}

const round = (n: number) => Math.round(n * 10000) / 10000;
