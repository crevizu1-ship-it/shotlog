import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

// Bare list that proves the API works. The real UI (timeline / storyboard
// canvas views) replaces this once the UI spec is settled.

interface Asset {
  id: number;
  kind: string;
  origin: string;
  depth: number;
  path: string | null;
  media_id: string | null;
  thumbUrl: string | null;
  fileUrl: string | null;
  producedBy: number | null;
}
interface Run {
  id: number;
  provider: string;
  model: string | null;
  prompt: string | null;
  seed: string | null;
  cost: number | null;
  cost_unit: string | null;
  cut: string | null;
  stage: string | null;
  started_at: string | null;
  created_at: string;
  note: string | null;
  refeed: boolean;
  inputs: (Asset & { role: string; mention: string | null })[];
  outputs: (Asset & { take_no: number | null })[];
}

const box: React.CSSProperties = { border: "1px solid #ccc", borderRadius: 6, padding: 10, margin: "10px 0" };

function Thumb({ a, size }: { a: Asset; size: number }) {
  if (!a.thumbUrl) return <span style={{ fontSize: 12, color: "#888" }}>[{a.media_id ?? a.path ?? "no file"}]</span>;
  return <img src={a.thumbUrl} alt={a.path ?? ""} title={a.path ?? ""} style={{ maxWidth: size, maxHeight: size, verticalAlign: "middle" }} />;
}

function RunItem({ run, onSaved }: { run: Run; onSaved: () => void }) {
  const [note, setNote] = useState(run.note ?? "");
  useEffect(() => setNote(run.note ?? ""), [run.note]);
  const save = async () => {
    await fetch(`/api/runs/${run.id}/note`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ note }) });
    onSaved();
  };
  return (
    <div style={box} id={`run-${run.id}`}>
      <div>
        <b>#{run.id}</b> {run.provider} · {run.model ?? "?"}
        {run.seed && ` · seed ${run.seed}`}
        {run.cost != null && ` · ${run.cost} ${run.cost_unit ?? ""}`} · {run.cut ?? "컷 없음"} / {run.stage ?? "-"} ·{" "}
        {new Date(run.started_at ?? run.created_at).toLocaleString("ko-KR")}
        {run.refeed && <b style={{ color: "#c00" }}> · 재투입 경고 (depth ≥ 1 입력)</b>}
      </div>
      <div style={{ margin: "6px 0" }}>{run.prompt}</div>
      <div>
        결과:{" "}
        {run.outputs.map((o) => (
          <span key={o.id} style={{ marginRight: 8 }}>
            <Thumb a={o} size={200} /> {o.take_no != null && `테이크 ${o.take_no} · `}d{o.depth}
          </span>
        ))}
      </div>
      <div style={{ marginTop: 6 }}>
        입력:{" "}
        {run.inputs.map((i, k) => (
          <span key={k} style={{ marginRight: 10, fontSize: 13 }}>
            <Thumb a={i} size={60} /> {i.mention ? `@${i.mention} ` : ""}
            {i.role} · {i.origin} · d{i.depth}
            {i.producedBy && <a href={`#run-${i.producedBy}`}> (#{i.producedBy})</a>}
          </span>
        ))}
      </div>
      <div style={{ marginTop: 6 }}>
        비고: <input value={note} onChange={(e) => setNote(e.target.value)} style={{ width: 300 }} /> <button onClick={save}>저장</button>
      </div>
    </div>
  );
}

function App() {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    fetch("/api/runs")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: Run[]) => {
        setRuns(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, []);
  return (
    <div style={{ fontFamily: "system-ui, sans-serif", maxWidth: 1000, margin: "0 auto", padding: 16 }}>
      <h1>shotlog</h1>
      <p style={{ color: "#666" }}>임시 목록 화면 (API 확인용). 최신 생성이 위에 옵니다.</p>
      {error && <p style={{ color: "#c00" }}>서버 오류: {error}</p>}
      {runs?.length === 0 && <p>아직 기록이 없습니다. .shotlog/inbox 에 사이드카 JSON을 넣어 보세요.</p>}
      {runs?.map((r) => <RunItem key={r.id} run={r} onSaved={load} />)}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
