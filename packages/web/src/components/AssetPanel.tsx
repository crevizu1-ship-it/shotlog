import { useEffect, useRef, useState } from "react";
import type { Group } from "../api";
import { usePersisted } from "../hooks";
import { clamp, groupKindName } from "../util";
import { Thumb } from "./RefNode";

const KIND_ORDER: Group["kind"][] = ["character", "background", "prop", "other"];

/** Reference bundles (characters, backgrounds, props) in a panel docked to the left edge. */
export function AssetPanel({ groups, highlight }: { groups: Group[]; highlight: number | null }) {
  const [open, setOpen] = usePersisted("assetsOpen", true);
  const [width, setWidth] = usePersisted("assetsWidth", 300);
  const [closed, setClosed] = usePersisted<number[]>("assetsClosed", []);
  const list = useRef<HTMLDivElement>(null);
  const [flash, setFlash] = useState<number | null>(null);

  // A ◆ chip on a take asks to show its bundle: open the panel and that section, scroll to it.
  useEffect(() => {
    if (highlight == null) return;
    setOpen(true);
    setClosed((c) => c.filter((x) => x !== highlight));
    setFlash(highlight);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => document.getElementById(`group-${highlight}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" })),
    );
    const t = setTimeout(() => setFlash(null), 2500);
    return () => clearTimeout(t);
  }, [highlight]);

  const resize = (e: React.PointerEvent) => {
    e.preventDefault();
    const sx = e.clientX;
    const sw = width;
    const move = (ev: PointerEvent) => setWidth(clamp(sw + ev.clientX - sx, 200, 640));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  if (!open)
    return (
      <aside className="assets collapsed" aria-label="에셋">
        <button type="button" className="assets-toggle" onClick={() => setOpen(true)} aria-expanded={false} title="에셋 열기">
          ▸<span>에셋 {groups.length}</span>
        </button>
      </aside>
    );

  const sorted = [...groups].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, "ko"));
  return (
    <aside className="assets" style={{ width }} aria-label="에셋">
      <header>
        <strong>에셋</strong>
        <span className="dim">캐릭터·배경·소품 묶음 {groups.length}개</span>
        <div className="spacer" />
        <button type="button" className="btn ghost" onClick={() => setOpen(false)} aria-expanded title="에셋 닫기">
          ◂
        </button>
      </header>
      <div className="assets-list" ref={list}>
        {!groups.length && <p className="dim">아직 묶음이 없어요. Claude에게 create_group 을 부탁하세요.</p>}
        {sorted.map((g) => {
          const shut = closed.includes(g.id);
          return (
            <section key={g.id} id={`group-${g.id}`} className={`asset-group kind-${g.kind}${flash === g.id ? " hl" : ""}`}>
              <button
                type="button"
                className="asset-head"
                aria-expanded={!shut}
                onClick={() => setClosed((c) => (shut ? c.filter((x) => x !== g.id) : [...c, g.id]))}
              >
                <span aria-hidden="true">{shut ? "▸" : "▾"}</span> ◆ <strong>{g.name}</strong>
                <span className="dim">
                  {groupKindName(g.kind)} · {g.members.length}개 · 사용 {g.runs}회
                </span>
              </button>
              {!shut && (
                <div className="asset-files">
                  {g.members.map((m) => (
                    <figure key={m.id}>
                      <a href={m.fileUrl ?? undefined} target="_blank" rel="noreferrer" title={m.path ?? ""}>
                        <Thumb asset={m} w={g.kind === "background" ? 124 : 76} h={76} />
                      </a>
                      <figcaption>{m.label ?? m.path?.split("/").pop()}</figcaption>
                    </figure>
                  ))}
                  {!g.members.length && <span className="dim">비어 있음</span>}
                </div>
              )}
            </section>
          );
        })}
      </div>
      <div className="assets-resize" onPointerDown={resize} role="separator" aria-orientation="vertical" aria-label="에셋 폭 조절" />
    </aside>
  );
}
