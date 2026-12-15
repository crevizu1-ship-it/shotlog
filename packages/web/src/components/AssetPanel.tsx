import { useState } from "react";
import type { Asset, Group, SourceNode } from "../api";
import { usePersisted } from "../hooks";
import { groupKindName } from "../util";

const KIND_ORDER: Group["kind"][] = ["character", "background", "prop", "other"];
const H = 150; // thumbnail height on the canvas; width follows the file's own ratio
const SRC_H = 90;
export const ASSET_AREA_W = 760;

const ROLE: Record<string, string> = {
  parent: "원본 파일", source: "재료", base_frame: "베이스", character_ref: "캐릭터", crop_ref: "크롭", mask: "마스크",
  first_frame: "첫 프레임", last_frame: "끝 프레임", motion_ref: "모션", style_ref: "스타일",
};

function ratioW(a: Asset, h: number) {
  return a.width && a.height ? Math.round((h * a.width) / a.height) : h;
}

/** Image at its own aspect ratio (no crop). */
function Pic({ a, h, title }: { a: Asset; h: number; title?: string }) {
  const w = ratioW(a, h);
  return a.thumbUrl ? (
    <a href={a.fileUrl ?? undefined} target="_blank" rel="noreferrer" title={title ?? a.path ?? ""} data-no-pan>
      <img className="asset-pic" src={a.thumbUrl} alt={title ?? a.path ?? ""} style={{ height: h, width: w }} draggable={false} />
    </a>
  ) : (
    <span className="asset-pic none" style={{ height: h, width: w }} title={a.path ?? a.media_id ?? ""}>
      {a.media_id ? "원격" : "?"}
    </span>
  );
}

/** The files an asset was made from, drawn to its left and joined by a line; each level folds. */
function Sources({ nodes }: { nodes: SourceNode[] }) {
  return (
    <div className="src-col">
      {nodes.map((n, i) => (
        <SourceItem key={i} n={n} />
      ))}
    </div>
  );
}
function SourceItem({ n }: { n: SourceNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="src-item">
      {n.sources.length > 0 && open && <Sources nodes={n.sources} />}
      {n.sources.length > 0 && (
        <button type="button" className="src-toggle" data-no-pan onClick={() => setOpen(!open)} title={open ? "출처 접기" : "출처 펼치기"}>
          {open ? "▸" : "◂"} {n.sources.length}
        </button>
      )}
      <figure>
        <Pic a={n.asset} h={SRC_H} />
        <figcaption>
          {ROLE[n.role] ?? n.role}
          {n.run_id != null && <span className="dim"> · 실행 {n.run_id}</span>}
        </figcaption>
      </figure>
      <span className="src-line" aria-hidden="true" />
    </div>
  );
}

function Member({ m }: { m: Group["members"][number] }) {
  const [open, setOpen] = usePersisted<boolean>(`src.${m.id}`, true);
  return (
    <div className="asset-member">
      {m.sources.length > 0 && open && <Sources nodes={m.sources} />}
      {m.sources.length > 0 && (
        <button type="button" className="src-toggle" data-no-pan onClick={() => setOpen(!open)} title={open ? "만든 재료 접기" : "만든 재료 펼치기"}>
          {open ? "▸" : "◂"} 재료 {m.sources.length}
        </button>
      )}
      <figure>
        <Pic a={m} h={H} />
        <figcaption>{m.label ?? m.path?.split("/").pop()}</figcaption>
      </figure>
    </div>
  );
}

/** Reference bundles on the canvas, to the left of the timeline (pans and zooms with it). */
export function AssetArea({ groups, highlight, top }: { groups: Group[]; highlight: number | null; top: number }) {
  const sorted = [...groups].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, "ko"));
  return (
    <div className="asset-area" style={{ left: -ASSET_AREA_W - 80, top, width: ASSET_AREA_W }}>
      <div className="board-title">
        에셋 <span className="dim">· 캐릭터·배경·소품 {groups.length}묶음</span>
      </div>
      {!groups.length && <p className="dim">아직 묶음이 없어요. Claude에게 create_group 을 부탁하세요.</p>}
      {sorted.map((g) => (
        <section key={g.id} id={`group-${g.id}`} className={`asset-group kind-${g.kind}${highlight === g.id ? " hl" : ""}`}>
          <header>
            ◆ <strong>{g.name}</strong>
            <span className="dim">
              {groupKindName(g.kind)} · 파일 {g.members.length} · 사용 {g.runs}회
            </span>
          </header>
          <div className="asset-files">
            {g.members.map((m) => (
              <Member key={m.id} m={m} />
            ))}
            {!g.members.length && <span className="dim">비어 있음</span>}
          </div>
        </section>
      ))}
    </div>
  );
}
