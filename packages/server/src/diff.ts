export type DiffOp = { op: "same" | "add" | "del"; text: string };

/** Split into words and the whitespace/punctuation between them, keeping everything. */
export function tokenize(s: string): string[] {
  return s.match(/\s+|[\p{L}\p{N}_@'-]+|[^\s\p{L}\p{N}_@'-]/gu) ?? [];
}

/**
 * Word-level diff of prompt a -> b (LCS). Whitespace tokens are matched like
 * any other token; consecutive ops of the same kind are merged.
 */
export function diffWords(a: string, b: string): DiffOp[] {
  const x = tokenize(a ?? "");
  const y = tokenize(b ?? "");
  const n = x.length;
  const m = y.length;
  const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops: DiffOp[] = [];
  const push = (op: DiffOp["op"], text: string) => {
    const last = ops[ops.length - 1];
    if (last && last.op === op) last.text += text;
    else ops.push({ op, text });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      push("same", x[i]);
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) push("del", x[i++]);
    else push("add", y[j++]);
  }
  while (i < n) push("del", x[i++]);
  while (j < m) push("add", y[j++]);
  return ops;
}

export interface SettingChange {
  key: string;
  a: unknown;
  b: unknown;
}

/** Keys whose values differ between two settings objects (flat, JSON-compared). */
export function diffSettings(a: Record<string, unknown> = {}, b: Record<string, unknown> = {}): SettingChange[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  const out: SettingChange[] = [];
  for (const key of keys) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) out.push({ key, a: a[key], b: b[key] });
  }
  return out;
}
