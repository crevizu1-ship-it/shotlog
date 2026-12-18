import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, PROJECT, type Cut, type Group, type Take } from "./api";
import { Canvas, type CanvasHandle, type View } from "./components/Canvas";
import { Compare } from "./components/Compare";
import { CutClip } from "./components/CutClip";
import { CutPanel, type PickMode } from "./components/CutPanel";
import { AssetArea } from "./components/AssetPanel";
import { ProjectPicker } from "./components/ProjectPicker";
import { ContiTable } from "./components/ContiTable";
import { Ruler } from "./components/Ruler";
import { usePersisted } from "./hooks";
import { CLIP_TOTAL_H, layoutClips, TAKES_Y, totalSeconds, type TimelineMode } from "./layout";
import { clamp, clock } from "./util";

const RULER_H = 30;

interface Data {
  project: string;
  cuts: Cut[];
  groups: Group[];
  credits: number;
  takes: Record<string, Take[]>;
}

export function App() {
  const [mode, setMode] = usePersisted<TimelineMode>("mode", "equal");
  const [page, setPage] = usePersisted<"timeline" | "conti">("page", "timeline");
  const [hlCut, setHlCut] = useState<string | null>(null);
  /** 콘티 rows whose take history is open beside them. */
  const [history, setHistory] = usePersisted<string[]>("contiHistory", []);
  const [pps, setPps] = usePersisted("pxPerSec", 60);
  const [expanded, setExpanded] = usePersisted<string[]>("expanded", []);
  const [view, setView] = useState<View>({ x: 40, y: 120, k: 1 });
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Map<string, { cut: string; take_no: number }>>(new Map());
  const [comparing, setComparing] = useState(false);
  const [hlGroup, setHlGroup] = useState<number | null>(null);
  const canvas = useRef<CanvasHandle>(null);
  const fitted = useRef(false);

  const wanted = useMemo(
    () => [...new Set([...expanded, ...(page === "conti" ? history : []), ...[...selected.values()].map((s) => s.cut)])],
    [expanded, history, page, selected],
  );
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;

  const load = useCallback(async () => {
    try {
      const [p, cuts, groups, runs] = await Promise.all([api.project(), api.cuts(), api.groups(), api.runs()]);
      const known = new Set(cuts.map((c) => c.id));
      const ids = wantedRef.current.filter((c) => known.has(c));
      const lists = await Promise.all(ids.map((c) => api.takes(c)));
      const credits = runs.filter((r) => (r.cost_unit ?? "credits").startsWith("credit")).reduce((s, r) => s + (r.cost ?? 0), 0);
      setData({
        project: p.project.split(/[\\/]/).filter(Boolean).pop() ?? p.project,
        cuts,
        groups,
        credits,
        takes: Object.fromEntries(ids.map((c, i) => [c, lists[i]])),
      });
      setError(null);
    } catch (e) {
      // The project picked last time is gone: show the viewer's default instead.
      if (PROJECT && /no project/.test((e as Error).message)) {
        localStorage.removeItem("shotlog.project");
        location.replace(location.pathname);
        return;
      }
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    void load();
  }, [wanted.join("|"), load]);

  // When the viewer is rebuilt, reload the page so an open tab never keeps running old code.
  useEffect(() => {
    const mine = (document.querySelector('script[src*="/assets/index-"]') as HTMLScriptElement | null)?.src.split("/").pop();
    if (!mine) return;
    const id = setInterval(async () => {
      if (document.activeElement?.closest("input[type=text], textarea")) return; // not while typing
      const html = await fetch("/", { cache: "no-store" }).then((r) => r.text(), () => "");
      const now = html.match(/assets\/(index-[^"]+\.js)/)?.[1];
      if (now && now !== mine) location.reload();
    }, 10000);
    return () => clearInterval(id);
  }, []);

  // Frame everything once the first data is drawn.
  useEffect(() => {
    if (data && !fitted.current) {
      fitted.current = true;
      requestAnimationFrame(() => canvas.current?.fit());
    }
  }, [data]);

  // Only the cuts of the video (cut_001 …) go on the main timeline; other records sit in a strip below it.
  const mainCuts = useMemo(() => (data?.cuts ?? []).filter((c) => isMainCut(c.id) && !c.removed), [data?.cuts]);
  const otherCuts = useMemo(() => (data?.cuts ?? []).filter((c) => !isMainCut(c.id) || c.removed), [data?.cuts]);
  const takesTop = TAKES_Y + (otherCuts.length ? 44 : 0);
  const layout = useMemo(() => layoutClips(mainCuts, mode, pps), [mainCuts, mode, pps]);
  const { estimated } = totalSeconds(layout);
  // Length of the video: cuts marked "안 씀" don't count.
  const total = layout.filter((l) => !l.cut.blocked).reduce((s, l) => s + l.dur, 0);
  const takeCount = mainCuts.reduce((s, c) => s + c.takes, 0);

  // Bundles without a saved spot are laid out in a row above the timeline.

  const onAltWheel = (factor: number, mx: number) => {
    if (mode !== "time") return;
    const next = clamp(pps * factor, 6, 800);
    // Keep the moment under the cursor in place.
    setView((v) => {
      const t = (mx - v.x) / v.k / pps;
      return { ...v, x: mx - t * next * v.k };
    });
    setPps(next);
  };

  // A reference chip asks to show another take: open its cut if needed, then pan it to the middle.
  useEffect(() => {
    const onFocus = (e: Event) => {
      const { cut, take_no, panel = cut } = (e as CustomEvent<{ cut: string; take_no: number; panel?: string }>).detail;
      setExpanded((x) => (x.includes(panel) ? x : [...x, panel]));
      let tries = 0;
      const go = () => {
        const el = document.getElementById(`take-${cut}-${take_no}`);
        if (!el) return void (tries++ < 40 && setTimeout(go, 100)); // the cut's takes may still be loading
        const r = el.getBoundingClientRect();
        const box = (el.closest(".canvas") ?? document.body).getBoundingClientRect();
        setView((v) => {
          const k = Math.max(v.k, 0.75); // zoom in far enough to read the row
          const wx = (r.left - box.left - v.x) / v.k;
          const wy = (r.top - box.top - v.y) / v.k;
          const ww = r.width / v.k;
          const wh = r.height / v.k;
          return { k, x: box.width / 2 - Math.min(ww * k, box.width * 0.9) / 2 - wx * k, y: box.height / 2 - (wh * k) / 2 - wy * k };
        });
        el.classList.add("flash");
        setTimeout(() => el.classList.remove("flash"), 1400);
      };
      requestAnimationFrame(go);
    };
    window.addEventListener("shotlog:focus-take", onFocus);
    return () => window.removeEventListener("shotlog:focus-take", onFocus);
  }, [setExpanded]);

  const toggleCut = (id: string) => setExpanded((e) => (e.includes(id) ? e.filter((x) => x !== id) : [...e, id]));
  /** Click picks one take (others cleared); Ctrl toggles one; Shift adds a range; "clear" drops the given takes. */
  const select = (ts: Take[], mode: PickMode) =>
    setSelected((m) => {
      const key = (t: Take) => `${t.cut}/${t.take_no}`;
      if (mode === "only") {
        const t = ts[0];
        if (m.size === 1 && m.has(key(t))) return new Map();
        return new Map([[key(t), { cut: t.cut, take_no: t.take_no }]]);
      }
      const n = new Map(m);
      for (const t of ts) {
        if (mode === "clear" || (mode === "toggle" && n.has(key(t)))) n.delete(key(t));
        else n.set(key(t), { cut: t.cut, take_no: t.take_no });
      }
      return n;
    });
  // 콘티: a row and its timeline clip light up together; clicking one shows the other.
  const pickCut = (id: string, show: "row" | "clip") => {
    setHlCut(id);
    canvas.current?.centerOn(show === "row" ? `conti-${id}` : `clip-${id}`);
  };
  const jumpGroup = (id: number) => {
    canvas.current?.centerOn(`group-${id}`);
    setHlGroup(id);
    setTimeout(() => setHlGroup((h) => (h === id ? null : h)), 2500);
  };

  const compareTakes = [...selected.keys()]
    .map((k) => {
      const [cut, n] = k.split("/");
      return data?.takes[cut]?.find((t) => t.take_no === Number(n));
    })
    .filter((t): t is Take => !!t)
    .slice(0, 4);
  const panels = data?.cuts.filter((c) => expanded.includes(c.id)) ?? [];

  return (
    <div className="app">
      <header className="topbar">
        <strong className="logo">shotlog</strong>
        <span className="dim">
          <ProjectPicker current={data?.project ?? "…"} /> · {estimated ? "~" : ""}
          {clock(total)} · 컷 {mainCuts.length} · 테이크 {takeCount}
          {data?.credits ? ` · 크레딧 ${data.credits}` : ""}
        </span>
        <div className="spacer" />
        <div role="group" aria-label="타임라인 모드" className="seg-group">
          <button type="button" className={`seg${mode === "equal" ? " on" : ""}`} aria-pressed={mode === "equal"} onClick={() => setMode("equal")}>
            균등 연결
          </button>
          <button type="button" className={`seg${mode === "time" ? " on" : ""}`} aria-pressed={mode === "time"} onClick={() => setMode("time")}>
            시간 비례
          </button>
        </div>
        <div role="group" aria-label="보기" className="seg-group">
          <button type="button" className={`seg${page === "timeline" ? " on" : ""}`} aria-pressed={page === "timeline"} onClick={() => setPage("timeline")}>
            타임라인
          </button>
          <button type="button" className={`seg${page === "conti" ? " on" : ""}`} aria-pressed={page === "conti"} onClick={() => setPage("conti")}>
            콘티
          </button>
        </div>
      </header>
      {error && <div className="error">서버에 연결할 수 없습니다: {error}</div>}
      <Canvas
        ref={canvas}
        view={view}
        setView={setView}
        topInset={mode === "time" ? RULER_H : 0}
        onAltWheel={mode === "time" ? onAltWheel : undefined}
        disabledKeys={comparing}
        overlay={
          mode === "time" && layout.length ? <Ruler view={view} layout={layout} pxPerSec={pps} total={total} estimated={estimated} /> : null
        }
      >
        <AssetArea groups={data?.groups ?? []} highlight={hlGroup} top={0} onChanged={() => void load()} />
        <div className="timeline" style={{ height: CLIP_TOTAL_H, width: layout.length ? layout[layout.length - 1].x + layout[layout.length - 1].w : 400 }}>
          {layout.map((item) => (
            <CutClip
              key={item.cut.id}
              item={item}
              mode={mode}
              pxPerSec={pps}
              expanded={expanded.includes(item.cut.id)}
              onToggle={() => toggleCut(item.cut.id)}
              highlight={hlCut === item.cut.id}
              onPick={page === "conti" ? () => pickCut(item.cut.id, "row") : undefined}
            />
          ))}
          {!layout.length && data && <p className="dim">아직 기록된 컷이 없습니다. .shotlog/inbox 에 사이드카를 넣거나 Claude에게 log_run 을 부탁하세요.</p>}
        </div>
        {page === "conti" && (
          <ContiTable
            layout={layout}
            top={CLIP_TOTAL_H + (otherCuts.some((c) => c.removed) ? 60 : 24)}
            view={view}
            highlight={hlCut}
            onPick={(c) => pickCut(c, "clip")}
            onChanged={() => void load()}
            open={history}
            onToggle={(c) => setHistory((h) => (h.includes(c) ? h.filter((x) => x !== c) : [...h, c]))}
            history={(c) => (
              <CutPanel
                cut={c}
                takes={data?.takes[c]}
                selected={new Set(selected.keys())}
                onSelect={select}
                onChanged={load}
                onJumpGroup={jumpGroup}
                onClose={() => setHistory((h) => h.filter((x) => x !== c))}
              />
            )}
          />
        )}
        {page === "conti" && otherCuts.some((c) => c.removed) && (
          <div className="other-strip" style={{ top: CLIP_TOTAL_H + 14, left: 0 }} role="group" aria-label="뺀 컷">
            <span className="dim">뺀 컷:</span>
            {otherCuts
              .filter((c) => c.removed)
              .map((c) => (
                <button type="button" key={c.id} className="chip restore" onClick={() => void api.cutAction(c.id, "restore").then(load)} title="영상에 다시 넣기 (원래 자리로)">
                  ↩ {c.id} 되살리기
                </button>
              ))}
          </div>
        )}
        {page === "timeline" && otherCuts.length > 0 && (
          <div className="other-strip" style={{ top: CLIP_TOTAL_H + 14, left: 0 }} role="group" aria-label="메인 타임라인 밖 기록">
            <span className="dim">타임라인 밖 기록 (연결본·테스트 등):</span>
            {otherCuts.map((c) => (
              <button
                type="button"
                key={c.id}
                className={`chip${expanded.includes(c.id) ? " on" : ""}`}
                aria-pressed={expanded.includes(c.id)}
                onClick={() => toggleCut(c.id)}
              >
                {c.id} ({c.takes}){c.removed ? " · 뺀 컷" : ""}
              </button>
            ))}
            {otherCuts
              .filter((c) => c.removed)
              .map((c) => (
                <button type="button" key={`r-${c.id}`} className="chip restore" onClick={() => void api.cutAction(c.id, "restore").then(load)} title="영상에 다시 넣기 (원래 자리로)">
                  ↩ {c.id} 되살리기
                </button>
              ))}
          </div>
        )}
        {page === "timeline" && panels.length > 0 && (
          <div className="panels" style={{ top: takesTop }}>
            {panels.map((c) => (
              <CutPanel
                key={c.id}
                cut={c.id}
                takes={data?.takes[c.id]}
                selected={new Set(selected.keys())}
                onSelect={select}
                onChanged={load}
                onJumpGroup={jumpGroup}
                onClose={() => toggleCut(c.id)}
              />
            ))}
          </div>
        )}
      </Canvas>
      {selected.size > 0 && (
        <div className="float-compare">
          <button type="button" className="btn ghost" onClick={() => setSelected(new Map())}>
            선택 해제
          </button>
          <button type="button" className="btn primary" disabled={compareTakes.length < 2} onClick={() => setComparing(true)}>
            비교하기 · {selected.size}개 선택됨{selected.size > 4 ? " (앞 4개)" : ""}
          </button>
        </div>
      )}
      {comparing && compareTakes.length >= 2 && <Compare takes={compareTakes} onClose={() => setComparing(false)} onChanged={load} />}
    </div>
  );
}

/** A cut of the finished video: cut_001, cut01, cut1 … (not join_*, t01_* or misc). */
function isMainCut(id: string): boolean {
  return /^cut_?\d+[a-z]*$/i.test(id);
}
