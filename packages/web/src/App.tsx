import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, PROJECT, type Cut, type Group, type RecordNode, type Take } from "./api";
import { Canvas, type CanvasHandle, type View } from "./components/Canvas";
import { Compare } from "./components/Compare";
import { CutClip } from "./components/CutClip";
import { CutPanel, type PickMode } from "./components/CutPanel";
import { AssetArea } from "./components/AssetPanel";
import { RecordNodes, recordsLeft } from "./components/RecordNodes";
import { ProjectPicker } from "./components/ProjectPicker";
import { ContiTable } from "./components/ContiTable";
import { SceneBands } from "./components/Scenes";
import { Ruler } from "./components/Ruler";
import { usePersisted } from "./hooks";
import { CLIP_TOTAL_H, clipFixed, layoutClips, TAKES_Y, totalSeconds, type TimelineMode } from "./layout";
import { clamp, clock, setCutLabels } from "./util";

const RULER_H = 30;

interface Data {
  project: string;
  cuts: Cut[];
  groups: Group[];
  records: RecordNode[];
  credits: number;
  takes: Record<string, Take[]>;
}

export function App() {
  const [mode, setMode] = usePersisted<TimelineMode>("mode", "equal");
  const [page, setPage] = usePersisted<"timeline" | "conti">("page", "timeline");
  const [hlCut, setHlCut] = useState<string | null>(null);
  /** 콘티 rows whose take history is open beside them. */
  const [history, setHistory] = usePersisted<string[]>("contiHistory", []);
  /** Record nodes whose history is open (by node key). */
  const [nodesOpen, setNodesOpen] = usePersisted<string[]>("nodesOpen", []);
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

  const nodeCuts = (data?.records ?? []).filter((n) => nodesOpen.includes(n.key)).flatMap((n) => n.cuts);
  const wanted = useMemo(
    () => [...new Set([...expanded, ...nodeCuts, ...(page === "conti" ? history : []), ...[...selected.values()].map((s) => s.cut)])],
    [expanded, history, page, selected, nodeCuts.join("|")],
  );
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;
  const dataRef = useRef(data);
  dataRef.current = data;
  const pageRef = useRef(page);
  pageRef.current = page;

  const [oldServer, setOldServer] = useState(false);
  const load = useCallback(async () => {
    try {
      const [p, rawCuts, groups, runs, found] = await Promise.all([
        api.project(),
        api.cuts(),
        api.groups(),
        api.runs(),
        // A viewer started before this version has no records list: keep the page usable and say so.
        api.records().catch((e: Error) => {
          if (/not found/.test(e.message)) return null;
          throw e;
        }),
      ]);
      setOldServer(!found);
      const records = found ?? [];
      const cuts = found ? rawCuts : rawCuts.map(fromOldServer);
      setCutLabels(cuts);
      const known = new Set(cuts.map((c) => c.id));
      const ids = wantedRef.current.filter((c) => known.has(c));
      const lists = await Promise.all(ids.map((c) => api.takes(c)));
      const credits = runs.filter((r) => (r.cost_unit ?? "credits").startsWith("credit")).reduce((s, r) => s + (r.cost ?? 0), 0);
      setData({
        project: p.project.split(/[\\/]/).filter(Boolean).pop() ?? p.project,
        cuts,
        groups,
        records,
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
      requestAnimationFrame(() => {
        canvas.current?.fit();
        // A long video would come out too small to read: start at its beginning instead, records in sight.
        setView((v) => (v.k < 0.22 ? { k: 0.22, x: 380, y: 60 } : v));
      });
    }
  }, [data]);

  // The server decides which names are cuts of the video; those go on the timeline, other records are nodes beside it.
  const mainCuts = useMemo(() => (data?.cuts ?? []).filter((c) => c.main && !c.removed), [data?.cuts]);
  const removedCuts = useMemo(() => (data?.cuts ?? []).filter((c) => c.main && c.removed), [data?.cuts]);
  const takesTop = TAKES_Y + (removedCuts.length ? 44 : 0);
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
      // Where that take is listed: its cut (which may hold the record it was made under), or its node.
      const d = dataRef.current;
      const home = d?.cuts.find((c) => c.main && !c.removed && (c.id === panel || c.records.includes(panel)))?.id;
      const node = d?.records.find((n) => n.cuts.includes(panel))?.key;
      const add = (id: string) => (x: string[]) => (x.includes(id) ? x : [...x, id]);
      if (home && pageRef.current === "conti") setHistory(add(home));
      else if (home) setExpanded(add(home));
      else if (node) setNodesOpen(add(node));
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
  }, [setExpanded, setHistory, setNodesOpen]);

  // Opening a cut puts its take list right under it (or its storyboard row in 콘티) and brings that into sight.
  const toggleCut = (id: string) => {
    const conti = page === "conti";
    const list = conti ? history : expanded;
    const opening = !list.includes(id);
    (conti ? setHistory : setExpanded)((e) => (e.includes(id) ? e.filter((x) => x !== id) : [...e, id]));
    if (!opening) return;
    let tries = 0;
    const show = () => {
      const target = conti ? `conti-${id}` : `panel-${id}`;
      if (!document.getElementById(target)) return void (tries++ < 20 && setTimeout(show, 100));
      canvas.current?.reveal(target);
    };
    setTimeout(show, 60);
  };
  // Measured heights of the open take lists, to stack ones that would overlap.
  const [panelH, setPanelH] = useState<Record<string, number>>({});
  const panelsBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = panelsBox.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const next: Record<string, number> = {};
      for (const c of Array.from(el.children) as HTMLElement[]) if (c.dataset.cut) next[c.dataset.cut] = c.offsetHeight / 1;
      setPanelH((h) => (Object.keys(next).length === Object.keys(h).length && Object.entries(next).every(([k, v]) => h[k] === v) ? h : next));
    });
    for (const c of Array.from(el.children)) ro.observe(c);
    return () => ro.disconnect();
  });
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
      // A take may be listed under another cut than the name it was recorded under.
      return Object.values(data?.takes ?? {}).flat().find((t) => t.cut === cut && t.take_no === Number(n));
    })
    .filter((t): t is Take => !!t)
    .slice(0, 4);
  // Each open list sits under its own cut. Where lists would overlap, the one opened last stays right under
  // its cut and the earlier ones move down.
  const PANEL_W = 1320;
  const panels: { id: string; x: number; y: number }[] = [];
  for (const id of [...expanded].reverse()) {
    const clip = layout.find((l) => l.cut.id === id);
    if (!clip) continue;
    const x = clip.x;
    let y = 0;
    for (const p of panels) if (p.x < x + PANEL_W + 18 && x < p.x + PANEL_W + 18) y = Math.max(y, p.y + (panelH[p.id] ?? 400) + 18);
    panels.push({ id, x, y });
  }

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
      {oldServer && !error && <div className="error">새 버전이 있어요. shotlog.bat을 한 번 다시 실행하면 씬·그룹 노드까지 모두 나와요.</div>}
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
        <AssetArea groups={data?.groups ?? []} highlight={hlGroup} top={0} moved={!!data?.records.some((r) => r.ax != null)} onChanged={() => void load()} />
        <RecordNodes
          nodes={data?.records ?? []}
          open={nodesOpen}
          left={recordsLeft(!!data?.groups.length)}
          top={data?.groups.length ? 0 : 90}
          onToggle={(k) => setNodesOpen((o) => (o.includes(k) ? o.filter((x) => x !== k) : [...o, k]))}
          onChanged={() => void load()}
          history={(n) => (
            <CutPanel
              cut={n.cuts[0]}
              title={n.cuts.length > 1 ? n.label : undefined}
              takes={n.cuts.every((c) => data?.takes[c]) ? n.cuts.flatMap((c) => data!.takes[c]) : undefined}
              selected={new Set(selected.keys())}
              onSelect={select}
              onChanged={load}
              onJumpGroup={jumpGroup}
              onClose={() => setNodesOpen((o) => o.filter((x) => x !== n.key))}
            />
          )}
        />
        <div className="timeline" style={{ height: CLIP_TOTAL_H, width: layout.length ? layout[layout.length - 1].x + layout[layout.length - 1].w : 400 }}>
          <SceneBands layout={layout} onChanged={() => void load()} />
          {layout.map((item) => (
            <CutClip
              key={item.cut.id}
              item={item}
              mode={mode}
              pxPerSec={pps}
              expanded={(page === "conti" ? history : expanded).includes(item.cut.id)}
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
            top={CLIP_TOTAL_H + (removedCuts.length ? 60 : 24)}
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
        {removedCuts.length > 0 && (
          <div className="other-strip" style={{ top: CLIP_TOTAL_H + 14, left: 0 }} role="group" aria-label="뺀 컷">
            <span className="dim">뺀 컷:</span>
            {removedCuts.map((c) => (
              <button type="button" key={c.id} className="chip restore" onClick={() => void api.cutAction(c.id, "restore").then(load)} title="영상에 다시 넣기 (원래 자리로)">
                ↩ {c.label} 되살리기
              </button>
            ))}
          </div>
        )}
        {page === "timeline" && panels.length > 0 && (
          <div className="panels" ref={panelsBox} style={{ top: takesTop }}>
            {panels.map((c) => (
              <div key={c.id} className="panel-slot" data-cut={c.id} style={{ left: c.x, top: c.y }}>
              <CutPanel
                cut={c.id}
                takes={data?.takes[c.id]}
                selected={new Set(selected.keys())}
                onSelect={select}
                onChanged={load}
                onJumpGroup={jumpGroup}
                onClose={() => toggleCut(c.id)}
              />
              </div>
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

/** Cuts as an older viewer lists them, with the parts this page needs filled in. */
function fromOldServer(c: Cut): Cut {
  const f = clipFixed(c);
  return {
    ...c,
    label: c.id,
    main: /^cut_\d{3}[a-z]?$/.test(c.id),
    scene: null,
    records: [],
    cover: f ? { cut: c.id, take_no: f.take_no, asset_id: f.asset_id, kind: f.kind ?? "image", width: f.width, height: f.height, fixed: true } : null,
  };
}
