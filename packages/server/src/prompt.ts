// Splits a prompt into display parts WITHOUT changing it: joining every
// part's text in order gives back the original string exactly. The original
// prompt (including Higgsfield-style @refs) is always stored and returned as is.

export type PromptToken = { type: "text"; text: string } | { type: "ref"; text: string; name: string };

export interface PromptClause {
  /** Clause text including its trailing comma/space. */
  text: string;
  tokens: PromptToken[];
}

export interface PromptSentence {
  text: string;
  clauses: PromptClause[];
}

export interface PromptParts {
  sentences: PromptSentence[];
  /** Unique @ref names in order of first appearance. */
  refs: string[];
}

/** @name, @image1, @Mina_v2, @캐릭터 ... (letters, digits, _ and -) */
const REF = /@([\p{L}\p{N}_][\p{L}\p{N}_-]*)/gu;

/** Sentence end: . ! ? 。 or a line break, plus any following whitespace. Decimals like 1.5 are not split. */
const SENTENCE = /(?<!\d)[.!?。]+(?!\d)\s*|\n+\s*/gu;
/** Clause end: , ， ; 、 plus following whitespace. */
const CLAUSE = /[,，;、]\s*/gu;

function splitKeep(s: string, re: RegExp): string[] {
  const out: string[] = [];
  let last = 0;
  for (const m of s.matchAll(re)) {
    const end = m.index! + m[0].length;
    if (end > last) out.push(s.slice(last, end));
    last = end;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

export function tokenizeRefs(s: string): PromptToken[] {
  const out: PromptToken[] = [];
  let last = 0;
  for (const m of s.matchAll(REF)) {
    if (m.index! > last) out.push({ type: "text", text: s.slice(last, m.index) });
    out.push({ type: "ref", text: m[0], name: m[1] });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ type: "text", text: s.slice(last) });
  return out;
}

export function promptParts(prompt: string | null | undefined): PromptParts {
  const p = prompt ?? "";
  const sentences = splitKeep(p, SENTENCE).map((text) => ({
    text,
    clauses: splitKeep(text, CLAUSE).map((c) => ({ text: c, tokens: tokenizeRefs(c) })),
  }));
  const refs = [...new Set([...p.matchAll(REF)].map((m) => m[1]))];
  return { sentences, refs };
}
