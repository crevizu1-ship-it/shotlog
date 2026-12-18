import { useEffect } from "react";
import { api } from "../api";
import { useBoxDrag } from "./boxDrag";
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
  const [open, setOpen] = usePersisted<boolean>(`src.${n.asset.id}`, n.sources.length <= 3);
  return (
    <div className="src-item">
      {n.sources.length > 0 && open && <Sources nodes={n.sources} />}
      {n.sources.length > 0 && (
        <button type="button" className="src-toggle" data-no-pan onClick={() => setOpen(!open)} title={open ? "출처 접기" : "출처 펼치기"}>
          {open ? "▸ 접기" : `◂ 재료 ${n.sources.length}개`}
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

function Member({ m, h = H, tag }: { m: Group["members"][number]; h?: number; tag?: string }) {
  const [open, setOpen] = usePersisted<boolean>(`src.${m.id}`, m.sources.length <= 3);
  return (
    <div className="asset-member">
      {m.sources.length > 0 && open && <Sources nodes={m.sources} />}
      {m.sources.length > 0 && (
        <button type="button" className="src-toggle" data-no-pan onClick={() => setOpen(!open)} title={open ? "만든 재료 접기" : "만든 재료 펼치기"}>
          {open ? "▸ 접기" : `◂ 재료 ${m.sources.length}개`}
        </button>
      )}
      <figure>
        <Pic a={m} h={h} />
        <figcaption style={{ maxWidth: Math.max(ratioW(m, h), 80) }}>
          {tag && <b>{tag} · </b>}
          {m.label ?? m.path?.split("/").pop()}</figcaption>
      </figure>
    </div>
  );
}

const BIG = 8; // bundles with more files than this start folded
const PEEK = 6;

function AssetGroup({ g, highlight, onPlace }: { g: Group; highlight: boolean; onPlace: (g: Group, x: number, y: number) => void }) {
  const [open, setOpen] = usePersisted<boolean>(`assetGroup.${g.id}`, g.members.length <= BIG);
  const { drag, down } = useBoxDrag({ onClick: () => setOpen((o) => !o), onPlace: (x, y) => onPlace(g, x, y) });
  // Jumping to a bundle from a take opens it.
  useEffect(() => {
    if (highlight) setOpen(true);
  }, [highlight]);

  // The decided (fixed) file stands for the bundle, else the newest; it comes first.
  const cover = g.members.find((m) => m.id === g.cover_id);
  const members = cover ? [cover, ...g.members.filter((m) => m !== cover)] : g.members;
  const tag = cover && g.members.length > 1 ? (g.cover_fixed ? "★ 픽스" : "최신") : undefined;

  const placed = g.ax != null && g.ay != null;
  return (
    <section
      id={`group-${g.id}`}
      className={`asset-group kind-${g.kind}${highlight ? " hl" : ""}${open ? "" : " folded"}${placed ? " placed" : ""}${drag ? " dragging" : ""}`}
      style={placed ? { left: g.ax!, top: g.ay! } : undefined}
    >
      <button
        type="button"
        className="asset-group-head"
        data-no-pan
        aria-expanded={open}
        onPointerDown={down}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(!open))}
        title="누르면 접기/펼치기 · 끌면 옮기기 (격자에 맞춰짐)"
      >
        <span aria-hidden="true">{open ? "▾" : "▸"}</span> ◆ <strong>{g.name}</strong>
        <span className="dim">
          {groupKindName(g.kind)} · 파일 {g.members.length} · 사용 {g.runs}회
        </span>
      </button>
      {open ? (
        <div className="asset-files">
          {members.map((m) => (
            <Member key={m.id} m={m} h={g.members.length > BIG ? 72 : H} tag={m === cover ? tag : undefined} />
          ))}
          {!g.members.length && <span className="dim">비어 있음</span>}
        </div>
      ) : (
        <div className="asset-peek" onClick={() => setOpen(true)} data-no-pan title="펼치기">
          {cover && (
            <span className="cover-wrap">
              <img className="asset-pic" src={cover.thumbUrl ?? undefined} alt="" style={{ height: 110, width: ratioW(cover, 110) }} draggable={false} />
              {tag && <span className={`cover-tag${g.cover_fixed ? " fixed" : ""}`}>{tag}</span>}
            </span>
          )}
          {members.slice(cover ? 1 : 0, PEEK).map((m) => (
            <img key={m.id} className="asset-pic" src={m.thumbUrl ?? undefined} alt="" style={{ height: 48, width: ratioW(m, 48) }} draggable={false} />
          ))}
          {g.members.length > PEEK && <span className="more">+{g.members.length - PEEK}</span>}
        </div>
      )}
    </section>
  );
}

/**
 * Reference bundles on the canvas, left of the timeline (pan and zoom with it). Boxes not yet moved
 * stack in a column; a box dragged by its title bar stays where it was dropped (saved in the project).
 */
export function AssetArea({ groups, highlight, top, moved, onChanged }: {
  groups: Group[];
  highlight: number | null;
  top: number;
  /** Some record node was moved too (the reset covers both). */
  moved: boolean;
  onChanged: () => void;
}) {
  const sorted = [...groups].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, "ko"));
  const auto = sorted.filter((g) => g.ax == null || g.ay == null);
  const placed = sorted.filter((g) => g.ax != null && g.ay != null);
  const place = async (g: Group, x: number, y: number) => {
    await api.placeGroup(g.id, x, y);
    onChanged();
  };
  const reset = async () => {
    if (!confirm("옮겨 둔 상자(에셋·기록)를 모두 처음 자리(타임라인 왼쪽)로 돌릴까요?")) return;
    await api.resetGroupPlaces();
    onChanged();
  };
  return (
    <>
      <div className="asset-area" style={{ left: -ASSET_AREA_W - 80, top, width: ASSET_AREA_W }}>
        <div className="board-title">
          에셋 <span className="dim">· 캐릭터·배경·소품 {groups.length}묶음 · 제목을 끌면 옮겨져요</span>
          {(placed.length > 0 || moved) && (
            <button type="button" className="btn ghost reset" data-no-pan onClick={reset}>
              정렬 초기화
            </button>
          )}
        </div>
        {!groups.length && <p className="dim">아직 묶음이 없어요. Claude에게 create_group 을 부탁하세요.</p>}
        {auto.map((g) => (
          <AssetGroup key={g.id} g={g} highlight={highlight === g.id} onPlace={place} />
        ))}
      </div>
      {placed.map((g) => (
        <AssetGroup key={g.id} g={g} highlight={highlight === g.id} onPlace={place} />
      ))}
    </>
  );
}
