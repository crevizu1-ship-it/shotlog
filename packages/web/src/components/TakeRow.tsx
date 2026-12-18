import { useRef, useState } from "react";
import { api, type Take } from "../api";
import { providerName, shortTime } from "../util";
import { NotesCell } from "./NotesCell";
import { PromptView } from "./PromptView";
import { fitBox, RefNode, Thumb } from "./RefNode";

interface Props {
  take: Take;
  checked: boolean;
  /** Select this take: plain click = only this, Ctrl = toggle, Shift = range. */
  onPick: (how: "only" | "toggle" | "shift") => void;
  onChanged: () => void;
  onJumpGroup: (groupId: number) => void;
  /** Show the name it was recorded under (it was traced to this cut). */
  showOrigin?: boolean;
}

/** One take of a cut (row in the take list). Reusable by a later vertical 콘티북 view. */
export function TakeRow({ take, checked, onPick, onChanged, onJumpGroup, showOrigin }: Props) {
  const down = useRef<{ x: number; y: number } | null>(null);
  const how = (e: React.MouseEvent): "only" | "toggle" | "shift" => (e.shiftKey ? "shift" : e.ctrlKey || e.metaKey ? "toggle" : "only");
  // A click on the row itself (not a button, link, field or a drag of the canvas) selects it.
  const rowClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t.closest("button, a, input, textarea, select, label, .take-detail, .notes")) return;
    if (down.current && Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) > 4) return;
    if (window.getSelection()?.toString()) return;
    onPick(how(e));
  };
  const [open, setOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<number[]>([]);
  const fixed = take.fixedFor.length > 0;
  const a = take.asset;
  const markers = take.annotations.filter((n) => n.time_sec != null && a.duration_sec);
  const singles = take.inputs.filter((i) => i.group_id == null);
  const toggleGroup = (id: number) => setOpenGroups((g) => (g.includes(id) ? g.filter((x) => x !== id) : [...g, id]));
  const [day, hm] = shortTime(take.started_at ?? take.created_at).split(" ");
  const pic = fitBox(a.thumbUrl ? a : {}, 208, a.thumbUrl ? 150 : 117);
  const isVideo = a.kind === "video";
  const meta = [
    take.cost != null ? `${take.cost}${take.cost_unit === "credits" ? "cr" : ` ${take.cost_unit ?? ""}`}` : null,
    take.seed ? `seed ${take.seed}` : null,
    a.kind === "video" && a.duration_sec ? `${a.duration_sec.toFixed(1)}초` : null,
  ].filter(Boolean);

  return (
    <div
      className={`take${fixed ? " fixed" : ""}${checked ? " checked" : ""}`}
      id={`take-${take.cut}-${take.take_no}`}
      onPointerDown={(e) => (down.current = { x: e.clientX, y: e.clientY })}
      onClick={rowClick}
    >
      <time className="take-when" dateTime={take.started_at ?? take.created_at}>
        <span>{day}</span>
        <strong>{hm}</strong>
      </time>
      <label className="take-check">
        <input
          type="checkbox"
          checked={checked}
          onChange={() => {}}
          onClick={(e) => {
            e.preventDefault();
            onPick(how(e));
          }}
          onKeyDown={(e) => {
            if (e.key === " ") {
              e.preventDefault();
              onPick(e.shiftKey ? "shift" : "toggle");
            }
          }}
          aria-label={`테이크 ${take.take_no} 선택 (Shift 범위, Ctrl 추가)`}
        />
      </label>
      <div className="take-thumb" style={{ width: pic.w, height: pic.h }}>
        <Thumb asset={a} w={pic.w} h={pic.h} title={a.path ?? undefined} />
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
          <KindIcon video={isVideo} />
          <strong>
            {fixed ? "★ " : ""}테이크 {take.take_no}
          </strong>
          {showOrigin && (
            <span
              className="pill origin"
              title={`원래 '${take.cut}'으로 기록됨${take.origin?.reason ? " · " + take.origin.reason : ""}${take.origin?.confidence ? " · 확신도 " + take.origin.confidence : ""}`}
            >
              {take.cut}
            </span>
          )}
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
          {singles.map((i) => {
            const own = i.producedTake;
            const src = own && !(own.cut === take.cut && own.take_no === take.take_no) ? own : null;
            const tip = `${i.mention ? "@" + i.mention + " · " : ""}${ROLE[i.role] ?? i.role} · depth ${i.depth}`;
            const inner = (
              <>
                <Thumb asset={i} w={64} h={38} />
                {i.depth >= 1 && <span className="depth-mini warn">d{i.depth}</span>}
                {src?.take_no != null && (
                  <span className="ref-src">
                    {src.cut !== take.cut ? `${src.cut} ` : ""}T{src.take_no}
                  </span>
                )}
              </>
            );
            return src?.take_no != null ? (
              <button
                type="button"
                key={i.order}
                className="ref-single link"
                title={`${tip} · 테이크 ${src.take_no}로 이동`}
                onClick={() => window.dispatchEvent(new CustomEvent("shotlog:focus-take", { detail: { cut: src.cut, take_no: src.take_no, panel: src.shown_in ?? src.cut } }))}
              >
                {inner}
              </button>
            ) : (
              <span key={i.order} className="ref-single" title={tip}>
                {inner}
              </span>
            );
          })}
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

const ROLE: Record<string, string> = {
  first_frame: "첫 프레임",
  last_frame: "끝 프레임",
  mid_frame: "중간 프레임",
  base_frame: "기준 프레임",
  character_ref: "캐릭터",
  motion_ref: "모션",
};

function KindIcon({ video }: { video: boolean }) {
  return (
    <span className={`kind-icon ${video ? "video" : "image"}`} role="img" aria-label={video ? "영상" : "이미지"} title={video ? "영상" : "이미지"}>
      {video ? (
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <rect x="1.5" y="3" width="13" height="10" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M6.5 5.8v4.4l3.8-2.2z" fill="currentColor" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="5.5" cy="6.2" r="1.3" fill="currentColor" />
          <path d="M2.5 12l3.8-3.8 2.4 2.4 2-2 2.8 2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      )}
    </span>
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
