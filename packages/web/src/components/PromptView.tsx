import { useState } from "react";
import type { Take } from "../api";

/**
 * The prompt split into numbered lines for reading. The original string is
 * never changed: "원문 복사" copies it exactly, @refs included.
 */
export function PromptView({ take, onJumpGroup }: { take: Take; onJumpGroup: (groupId: number) => void }) {
  const [copied, setCopied] = useState(false);
  const lines = take.promptParts.sentences.flatMap((s) => s.clauses).filter((c) => c.text.trim());
  const byMention = new Map(take.inputs.filter((i) => i.group_id == null && i.mention).map((i) => [i.mention!.toLowerCase(), i]));
  const groupByName = new Map(take.groups.flatMap((g) => [[(g.mention ?? g.name).toLowerCase(), g] as const, [g.name.toLowerCase(), g] as const]));
  const copy = async () => {
    await navigator.clipboard.writeText(take.prompt ?? "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  if (!take.prompt) return <p className="dim">프롬프트 없음</p>;
  return (
    <div>
      <div className="sub">
        프롬프트 (원문 그대로, 보기만 나눔) ·{" "}
        <button type="button" className="link" onClick={copy}>
          {copied ? "복사됨" : "원문 복사"}
        </button>
      </div>
      <ol className="prompt">
        {lines.map((c, i) => (
          <li key={i}>
            {c.tokens.map((t, j) => {
              if (t.type === "text") return <span key={j}>{t.text}</span>;
              const key = t.name.toLowerCase();
              const g = groupByName.get(key);
              if (g)
                return (
                  <button key={j} type="button" className={`node inline kind-${g.kind}`} onClick={() => onJumpGroup(g.id)}>
                    ◆ {t.text}
                  </button>
                );
              const inp = byMention.get(key);
              return (
                <span key={j} className="chip" tabIndex={0}>
                  {inp?.thumbUrl && <img src={inp.thumbUrl} alt="" />}
                  {t.text}
                  {inp && <span className={`depth-mini${inp.depth >= 1 ? " warn" : ""}`}>d{inp.depth}</span>}
                  {inp?.thumbUrl && (
                    <span className="chip-preview" role="tooltip">
                      <img src={inp.thumbUrl} alt={inp.path ?? ""} />
                      <span>
                        {inp.role} · depth {inp.depth}
                        <br />
                        {inp.path}
                      </span>
                    </span>
                  )}
                </span>
              );
            })}
          </li>
        ))}
      </ol>
      {take.negative && <p className="neg">negative: {take.negative}</p>}
    </div>
  );
}
