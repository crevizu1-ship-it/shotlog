import { useEffect, useRef, useState } from "react";
import { api, type Cut } from "../api";
import type { ClipLayout } from "../layout";
import { cutLabel } from "../util";

const no = (c: Cut | undefined) => c?.scene?.no ?? "";
const sceneText = (c: Cut) => (c.scene ? `S${c.scene.no}${c.scene.name ? ` ${c.scene.name}` : ""}` : "");

/** Neighbouring cuts of the same scene, around cut i. */
function runOf(cuts: Cut[], i: number): [number, number] {
  let a = i;
  let b = i;
  while (a > 0 && no(cuts[a - 1]) === no(cuts[i])) a--;
  while (b < cuts.length - 1 && no(cuts[b + 1]) === no(cuts[i])) b++;
  return [a, b];
}

/** A number for a new scene that starts after scene `prev`: the next one if free, else 1A, 1B … */
function nextNo(cuts: Cut[], prev: string): string {
  const used = new Set(cuts.map(no));
  const n = parseInt(prev, 10) || 0;
  if (!used.has(String(n + 1))) return String(n + 1);
  for (let i = 0; i < 26; i++) {
    const id = `${n}${String.fromCharCode(65 + i)}`;
    if (!used.has(id)) return id;
  }
  return "";
}

type Scope = "all" | "from" | "one";

/** Write a scene's number and name, for the whole scene, from this cut on, or this cut only. */
export function SceneEditor({ cuts, index, scope: first = "all", onClose, onChanged }: {
  cuts: Cut[];
  index: number;
  scope?: Scope;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [a, b] = runOf(cuts, index);
  const cur = no(cuts[index]);
  const names = new Map(cuts.flatMap((c) => (c.scene ? [[c.scene.no, c.scene.name ?? ""] as const] : [])));
  const start = (s: Scope) => (s === "all" ? cur || nextNo(cuts, no(cuts[a - 1])) : nextNo(cuts, cur || no(cuts[a - 1])));
  const [scope, setScope] = useState<Scope>(first);
  const [num, setNum] = useState(() => start(first));
  const [name, setName] = useState(() => (first === "all" ? (names.get(cur) ?? "") : ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLFormElement>(null);

  useEffect(() => {
    box.current?.querySelector("input")?.select();
    const out = (e: PointerEvent) => !box.current?.contains(e.target as Node) && onClose();
    document.addEventListener("pointerdown", out, true);
    return () => document.removeEventListener("pointerdown", out, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ids = cuts.slice(scope === "all" ? a : index, scope === "one" ? index + 1 : b + 1).map((c) => c.id);
  const pickScope = (s: Scope) => {
    setScope(s);
    setNum(start(s));
    setName(s === "all" ? (names.get(cur) ?? "") : "");
  };
  const send = async (scene: string | null) => {
    setBusy(true);
    try {
      await api.setScene(ids, scene, scene ? name : undefined);
      onChanged();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const label = (s: Scope) =>
    s === "all" ? `${cur ? "이 씬" : "씬 없는 이 구간"} 전체 (${b - a + 1}컷)` : s === "from" ? `${cutLabel(cuts[index].id)}부터 (${b - index + 1}컷)` : `${cutLabel(cuts[index].id)}만`;
  return (
    <form
      ref={box}
      className="scene-edit"
      data-no-pan
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") onClose();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void send(num.trim());
      }}
    >
      <div className="scene-fields">
        <label>
          씬
          <input
            type="text"
            value={num}
            size={4}
            placeholder="없음"
            onChange={(e) => {
              const v = e.target.value;
              setNum(v);
              // An existing scene keeps its name.
              const known = names.get(v.trim().toUpperCase());
              if (known != null) setName(known);
            }}
          />
        </label>
        <label>
          이름
          <input type="text" value={name} placeholder="예: 공연장" onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <div className="scene-scope" role="radiogroup" aria-label="어디에 적용할까요">
        {(["all", "from", "one"] as const).map((s) => (
          <label key={s}>
            <input type="radio" name="scope" checked={scope === s} onChange={() => pickScope(s)} />
            {label(s)}
          </label>
        ))}
      </div>
      {error && <p className="scene-error">{error}</p>}
      <div className="scene-actions">
        <button type="submit" className="btn primary" disabled={busy}>
          저장
        </button>
        <button type="button" className="btn ghost" onClick={onClose}>
          취소
        </button>
        <button type="button" className="btn ghost" disabled={busy} title="손으로 정한 것을 지우고, 컷 이름(s1c01)이나 비고의 '#1 장소'에서 읽은 씬으로" onClick={() => void send(null)}>
          자동으로
        </button>
      </div>
    </form>
  );
}

/** The S cell of a storyboard row; neighbouring cuts of one scene read as one tall cell. */
export function SceneCell({ cuts, index, onChanged }: { cuts: Cut[]; index: number; onChanged: () => void }) {
  const [edit, setEdit] = useState<Scope | null>(null);
  const cut = cuts[index];
  const head = index === 0 || no(cuts[index - 1]) !== no(cut);
  return (
    <div role="cell" className={`conti-scene${head ? "" : " cont"}${edit ? " editing" : ""}`} data-no-pan onClick={() => setEdit("all")} title={cut.scene ? `${sceneText(cut)} · 눌러서 수정` : "눌러서 씬 적기"}>
      {head && cut.scene ? (
        <>
          <strong>S{cut.scene.no}</strong>
          {cut.scene.name && <span>{cut.scene.name}</span>}
        </>
      ) : (
        !cut.scene && <span className="add">+ 씬</span>
      )}
      {edit && <SceneEditor cuts={cuts} index={index} scope={edit} onClose={() => setEdit(null)} onChanged={onChanged} />}
    </div>
  );
}

/** Quick scene changes on a row: start a new scene here, or join the one above. */
export function SceneActions({ cuts, index, onChanged }: { cuts: Cut[]; index: number; onChanged: () => void }) {
  const [edit, setEdit] = useState(false);
  const cut = cuts[index];
  const prev = cuts[index - 1];
  const head = index === 0 || no(prev) !== no(cut);
  const [, end] = runOf(cuts, index);
  return (
    <span className={`scene-quick${edit ? " editing" : ""}`} data-no-pan>
      {(!head || !cut.scene) && (
        <button type="button" onClick={() => setEdit(true)}>
          여기서 새 씬 시작
        </button>
      )}
      {head && prev?.scene && (
        <button
          type="button"
          title={`${sceneText(prev)}에 넣기`}
          onClick={async () => {
            await api.setScene(cuts.slice(index, end + 1).map((c) => c.id), prev.scene!.no);
            onChanged();
          }}
        >
          앞 씬에 합치기
        </button>
      )}
      {edit && <SceneEditor cuts={cuts} index={index} scope="from" onClose={() => setEdit(false)} onChanged={onChanged} />}
    </span>
  );
}

/** Thin labeled strips above the timeline, one per scene; click to edit. */
export function SceneBands({ layout, onChanged }: { layout: ClipLayout[]; onChanged: () => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  const cuts = layout.map((l) => l.cut);
  const out = [];
  for (let i = 0; i < cuts.length; ) {
    const [a, b] = runOf(cuts, i);
    i = b + 1;
    const cut = cuts[a];
    if (!cut.scene) continue;
    const left = layout[a].x;
    out.push(
      <div key={cut.id} className="scene-band" style={{ left, width: layout[b].x + layout[b].w - left }}>
        <button type="button" data-no-pan title={`${sceneText(cut)} · 컷 ${b - a + 1}개 · 눌러서 수정`} onClick={() => setEdit(cut.id)}>
          <strong>S{cut.scene.no}</strong> {cut.scene.name}
        </button>
        {edit === cut.id && <SceneEditor cuts={cuts} index={a} onClose={() => setEdit(null)} onChanged={onChanged} />}
      </div>,
    );
  }
  return <>{out}</>;
}
