import type { ReactNode } from "react";
import { api, BASE, type Cover, type RecordNode } from "../api";
import { cutLabel } from "../util";
import { ASSET_AREA_W } from "./AssetPanel";
import { useBoxDrag } from "./boxDrag";

const RECORD_AREA_W = 1320;

/** Left edge of the records: beside the bundles, or in their place when there are none. */
export const recordsLeft = (hasGroups: boolean) => -80 - RECORD_AREA_W - (hasGroups ? ASSET_AREA_W + 60 : 0);

/** Cover picture of a take history at its own ratio: the fixed take, else the newest one. */
function CoverPic({ c }: { c: Cover }) {
  const r = c.width && c.height ? c.width / c.height : 16 / 9;
  const w = Math.min(228, Math.round(150 * r));
  return (
    <span className="cover-wrap">
      <img className="asset-pic" src={`${BASE}/api/thumbs/${c.asset_id}`} alt="" style={{ width: w, height: Math.round(w / r) }} draggable={false} />
      <span className={`cover-tag${c.fixed ? " fixed" : ""}`}>{c.fixed ? "★ 픽스" : "최신"}</span>
    </span>
  );
}

function Node({ n, open, onToggle, onChanged, children }: {
  n: RecordNode;
  open: boolean;
  onToggle: () => void;
  onChanged: () => void;
  children: ReactNode;
}) {
  const attach = async (cut: string) => {
    const what = n.cuts.length > 1 ? `${n.label}의 기록 ${n.cuts.length}개` : n.label;
    if (!confirm(`컷 ${cutLabel(cut)} 히스토리에 붙일까요?\n\n${what}\n\n컷 안에서 상자로 보이고, 언제든 '컷에서 떼기'로 되돌릴 수 있어요.`)) return;
    try {
      await api.linkRecords(n.cuts, "attach", cut);
    } catch (e) {
      alert(`붙이지 못했어요: ${(e as Error).message}`);
    }
    onChanged();
  };
  const { drag, down } = useBoxDrag({
    onClick: onToggle,
    onPlace: async (x, y) => {
      await api.placeRecord(n.key, x, y);
      onChanged();
    },
    onDropCut: n.removed ? undefined : (cut) => void attach(cut),
  });
  const placed = n.ax != null && n.ay != null;
  return (
    <section
      className={`asset-group record-node${open ? " open" : " folded"}${placed ? " placed" : ""}${drag ? " dragging" : ""}`}
      data-record={n.key}
      style={placed ? { left: n.ax!, top: n.ay! } : undefined}
    >
      <div className="record-head">
        <button
          type="button"
          className="asset-group-head"
          data-no-pan
          aria-expanded={open}
          onPointerDown={down}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onToggle())}
          title={`${n.cuts.join(", ")}\n누르면 히스토리 · 끌면 옮기기 · 컷 위에 놓으면 그 컷에 붙이기`}
        >
          <span aria-hidden="true">{open ? "▾" : "▸"}</span> <strong>{n.label}</strong>
          <span className="dim">{n.takes}</span>
        </button>
        {!n.removed && (
          <button
            type="button"
            className="node-link"
            data-no-pan
            title="이 기록을 컷 히스토리 안에 보이게 하기"
            onClick={() => {
              const cut = prompt("어느 컷에 붙일까요? 컷 번호만 써도 돼요 (예: 2, 2a)");
              if (cut?.trim()) void attach(cut.trim());
            }}
          >
            컷에 붙이기
          </button>
        )}
      </div>
      {open ? (
        children
      ) : (
        <div className="node-cover" data-no-pan onClick={onToggle} title="히스토리 펼치기">
          <CoverPic c={n.cover} />
        </div>
      )}
    </section>
  );
}

/** Records that are not cuts, as nodes left of the timeline; each folds, moves, and can be put into a cut. */
export function RecordNodes({ nodes, open, left, top, onToggle, onChanged, history }: {
  nodes: RecordNode[];
  open: string[];
  left: number;
  top: number;
  onToggle: (key: string) => void;
  onChanged: () => void;
  history: (n: RecordNode) => ReactNode;
}) {
  const item = (n: RecordNode) => (
    <Node key={n.key} n={n} open={open.includes(n.key)} onToggle={() => onToggle(n.key)} onChanged={onChanged}>
      {open.includes(n.key) && history(n)}
    </Node>
  );
  if (!nodes.length) return null;
  return (
    <>
      <div className="record-area" style={{ left, top, width: RECORD_AREA_W }}>
        <div className="board-title">
          컷이 아닌 기록 <span className="dim">· {nodes.length}묶음 · 제목을 끌면 옮겨지고, 컷 위에 놓으면 그 컷에 붙어요</span>
        </div>
        {nodes.filter((n) => n.ax == null).map(item)}
      </div>
      {nodes.filter((n) => n.ax != null).map(item)}
    </>
  );
}
