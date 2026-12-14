import { useState } from "react";
import { api, type Take } from "../api";
import { providerName, shortTime } from "../util";
import { NotesCell } from "./NotesCell";
import { PromptView } from "./PromptView";
import { RefNode, Thumb } from "./RefNode";

interface Props {
  take: Take;
  checked: boolean;
  onCheck: (v: boolean) => void;
  onChanged: () => void;
  onJumpGroup: (groupId: number) => void;
}

/** One take of a cut (row in the take list). Reusable by a later vertical 콘티북 view. */
export function TakeRow({ take, checked, onCheck, onChanged, onJumpGroup }: Props) {
  const [open, setOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<number[]>([]);
  const fixed = take.fixedFor.length > 0;
  const a = take.asset;
  const markers = take.annotations.filter((n) => n.time_sec != null && a.duration_sec);
  const singles = take.inputs.filter((i) => i.group_id == null);
  const toggleGroup = (id: number) => setOpenGroups((g) => (g.includes(id) ? g.filter((x) => x !== id) : [...g, id]));
  const meta = [
    shortTime(take.started_at ?? take.created_at),
    take.cost != null ? `${take.cost}${take.cost_unit === "credits" ? "cr" : ` ${take.cost_unit ?? ""}`}` : null,
    take.seed ? `seed ${take.seed}` : null,
    a.kind === "video" && a.duration_sec ? `${a.duration_sec.toFixed(1)}초` : null,
  ].filter(Boolean);

  return (
    <div className={`take${fixed ? " fixed" : ""}${checked ? " checked" : ""}`} id={`take-${take.cut}-${take.take_no}`}>
      <label className="take-check">
        <input type="checkbox" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={`테이크 ${take.take_no} 비교 선택`} />
      </label>
      <div className="take-thumb">
        <Thumb asset={a} w={208} h={117} title={a.path ?? undefined} />
        <span className="badge tl">T{take.take_no}</span>
        <span className="badge br">{take.model ?? take.provider}</span>
        {a.kind === "video" && (
          <div className="scrub" aria-label="영상 마커">
            {markers.map((m) => (
              <span key={m.id} className="marker" style={{ left: `${((m.time_sec ?? 0) / (a.duration_sec || 1)) * 100}%` }} title={m.text ?? "마킹"} />
            ))}
          </div>
        )}
      </div>
      <div className="take-main">
        <div className="take-title">
          <strong>
            {fixed ? "★ " : ""}테이크 {take.take_no}
          </strong>
          <span className="src">
            {providerName(take.provider)} · {take.model ?? "모델 미상"}
          </span>
          <span className="dim">{meta.join(" · ")}</span>
          <span className={`pill${take.refeed ? " warn" : ""}`} title={take.refeed ? "생성된 이미지를 다시 레퍼런스로 넣음" : "생성 단계"}>
            depth {a.depth}
            {take.refeed ? " · 재투입" : ""}
          </span>
          <span className={`pill status${fixed ? " fix" : ""}`}>{fixed ? "★ 픽스" : "후보"}</span>
        </div>
        <div className="refs">
          <span className="dim">레퍼런스</span>
          {take.groups.map((g) => (
            <RefNode
              key={g.id}
              group={g}
              members={take.inputs.filter((i) => i.group_id === g.id)}
              open={openGroups.includes(g.id)}
              onToggle={() => toggleGroup(g.id)}
              onJump={() => onJumpGroup(g.id)}
            />
          ))}
          {singles.map((i) => (
            <span key={i.order} className="ref-single" title={`${i.mention ? "@" + i.mention + " · " : ""}${i.role} · depth ${i.depth}`}>
              <Thumb asset={i} w={44} h={26} />
              {i.depth >= 1 && <span className="depth-mini warn">d{i.depth}</span>}
            </span>
          ))}
          {!take.groups.length && !singles.length && <span className="dim">없음</span>}
        </div>
      </div>
      <NotesCell take={take} onChanged={onChanged} />
      <div className="take-actions">
        <button type="button" className="btn" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "접기 ▲" : "펼치기 ▼"}
        </button>
        {!fixed && (
          <button
            type="button"
            className="btn ghost"
            onClick={async () => {
              await api.setFixed(take.cut, take.take_no);
              onChanged();
            }}
          >
            ★ 픽스로
          </button>
        )}
      </div>
      {open && (
        <div className="take-detail">
          <div className="detail-prompt">
            <PromptView take={take} onJumpGroup={onJumpGroup} />
          </div>
          <div className="detail-settings">
            <div className="sub">설정</div>
            <dl>
              <dt>플랫폼</dt>
              <dd>{providerName(take.provider)}</dd>
              <dt>모델</dt>
              <dd>{take.model ?? "-"}</dd>
              <dt>단계</dt>
              <dd>{take.stage ?? "-"}</dd>
              {Object.entries(take.settings ?? {}).map(([k, v]) => (
                <Setting key={k} k={k} v={v} />
              ))}
              {take.cost != null && (
                <>
                  <dt>비용</dt>
                  <dd>
                    {take.cost} {take.cost_unit ?? ""}
                  </dd>
                </>
              )}
              {take.asset.path && (
                <>
                  <dt>파일</dt>
                  <dd>
                    <a href={take.asset.fileUrl ?? "#"} target="_blank" rel="noreferrer">
                      {take.asset.path}
                    </a>
                  </dd>
                </>
              )}
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}

const LABEL: Record<string, string> = { seed: "시드", aspect_ratio: "비율", resolution: "해상도", duration: "길이", steps: "스텝", cfg: "CFG" };
function Setting({ k, v }: { k: string; v: unknown }) {
  return (
    <>
      <dt>{LABEL[k] ?? k}</dt>
      <dd>{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
    </>
  );
}
