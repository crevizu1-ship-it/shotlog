import { useState } from "react";
import { api, type Take } from "../api";

/**
 * Notes for a take: no heading, a column to the right of the take. Notes come
 * mostly from Claude (MCP add_note) but can also be typed here.
 */
export function NotesCell({ take, onChanged }: { take: Take; onChanged: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const notes = take.annotations.filter((a) => a.kind === "note");
  const markups = take.annotations.filter((a) => a.kind === "markup").length;
  const save = async () => {
    const t = text.trim();
    if (!t) return;
    setBusy(true);
    try {
      await api.addNote(take.asset.id, t);
      setText("");
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="notes">
      {take.run_note && <p className="note run-note">{take.run_note}</p>}
      {notes.map((n) => (
        <p key={n.id} className="note">
          {n.time_sec != null && <span className="t-chip">{n.time_sec.toFixed(1)}초</span>}
          {n.text}
          {n.author === "claude" && <span className="by">Claude</span>}
        </p>
      ))}
      {markups > 0 && <p className="dim small">펜슬 마킹 {markups}개</p>}
      <textarea
        aria-label={`테이크 ${take.take_no} 메모 추가`}
        placeholder="메모 추가 (Enter)"
        value={text}
        rows={1}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void save();
          }
        }}
      />
    </div>
  );
}
