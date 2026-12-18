import type { DB } from "./db.js";

/**
 * Cut names, read leniently. Any name with a cut number in it is that cut, whatever the project prefix,
 * separators or case: cut_001, c01, C1, shot01, 컷01, s1c01, exit_c01. One or two letters after the
 * number make a sub-cut (c02a); anything longer, or "v" for a version, makes a record that belongs to the
 * cut (c02_air, c02v).
 */
export interface CutName {
  /** Project prefix ("exit" in exit_c01), lower case; "" when there is none. */
  series: string;
  scene: number;
  num: number;
  /** Sub-cut letters ("a"), lower case. */
  sub: string;
  /** What the record is about when the name goes on ("air" in c02_air); "" for a plain cut. */
  rest: string;
}

export function parseCutName(id: string): CutName | null {
  const s = id.trim().toLowerCase();
  const m = /^(?:(.*?)(?:^|[\s_.-]|(?<=\d)))?(?:cut|shot|c|컷)[\s_.-]*(\d{1,4})(?!\d)(.*)$/.exec(s) ?? /^()(\d{1,4})([a-z]{0,2})$/.exec(s);
  if (!m) return null;
  const tail = m[3];
  let series = (m[1] ?? "").replace(/[\s_.-]+$/, "");
  let scene = 0;
  const sc = /(?:^|[\s_.-])(?:s|sc|scene|씬)[\s_.-]*(\d+)$/.exec(series);
  if (sc) {
    scene = Number(sc[1]);
    series = series.slice(0, sc.index).replace(/[\s_.-]+$/, "");
  }
  const plain = /^[\s_.-]?([a-z]{1,2})$/.exec(tail);
  if (plain?.[1] === "v") return { series, scene, num: Number(m[2]), sub: "", rest: "v" };
  if (!tail || plain) return { series, scene, num: Number(m[2]), sub: plain?.[1] ?? "", rest: "" };
  const lead = /^v\d/.test(tail) ? "" : (/^([a-z]{1,2})(?![a-z])/.exec(tail)?.[1] ?? "");
  return { series, scene, num: Number(m[2]), sub: lead, rest: tail.slice(lead.length).replace(/^[\s_.-]+/, "") };
}

export function cutNameLabel(n: CutName): string {
  return `${n.scene ? `s${n.scene}_` : ""}cut_${String(n.num).padStart(3, "0")}${n.sub}`;
}

/** "S01", "씬 1", "#1" and "1" are scene "1"; "1a" is "1A". Empty = no scene. */
export function sceneNo(v: string | number | null | undefined): string {
  const s = String(v ?? "").trim().replace(/^(?:scene|sc|s|씬)?\s*[#_.-]*\s*(?=\d)/i, "");
  return s.replace(/^0+(?=\d)/, "").toUpperCase();
}

const keyOf = (n: { scene: number; num: number; sub: string }) => `${n.scene}|${n.num}|${n.sub}`;

function cmpName(a: CutName, b: CutName) {
  return a.scene - b.scene || a.num - b.num || a.sub.length - b.sub.length || (a.sub < b.sub ? -1 : a.sub > b.sub ? 1 : 0);
}

export interface CutMap {
  /** The video's cuts in order (taken-out ones included). */
  main: string[];
  /** Records shown inside a cut: record name -> cut and the box label it gets there ("" = no box). */
  home: Map<string, { cut: string; label: string; by: "rule" | "user" }>;
  /** Records kept out of the video by hand. */
  detached: Set<string>;
  /** Project prefix of the video's own cuts. */
  series: string;
  names: Map<string, CutName | null>;
  /** Scene of each of the video's cuts ("" = none), with a name found in the storyboard note if any. */
  scenes: Map<string, { no: string; name: string | null }>;
  byKey: Map<string, string>;
}

/** The cut with this number: in the same scene, or the only one with that number when one side names no scene. */
function find(byKey: Map<string, string>, names: CutMap["names"], n: CutName): string | undefined {
  const same = byKey.get(keyOf(n));
  if (same) return same;
  const hits = [...new Set(byKey.values())].filter((id) => {
    const x = names.get(id)!;
    return x.num === n.num && x.sub === n.sub && (!n.scene || !x.scene);
  });
  return hits.length === 1 ? hits[0] : undefined;
}

/** Work out which names are cuts of the video, which records belong to one, and the cuts' order. */
export function cutMap(db: DB): CutMap {
  const rows = db
    .prepare("SELECT c.id, c.pos, c.created_at, c.scene, (SELECT note FROM conti WHERE cut = c.id) AS conti, (SELECT COUNT(*) FROM run r WHERE r.cut = c.id) AS runs FROM cut c ORDER BY c.created_at, c.id")
    .all() as { id: string; pos: number | null; created_at: string; scene: string | null; conti: string | null; runs: number }[];
  const links = new Map((db.prepare("SELECT id, home FROM cut_link").all() as { id: string; home: string | null }[]).map((l) => [l.id, l.home]));
  const names = new Map(rows.map((r) => [r.id, parseCutName(r.id)]));

  // Two videos can be logged in one project (cut_001 and exit_c01): the prefix with most records is this
  // project's own; names without a prefix always count as its own too.
  const weight = new Map<string, number>();
  for (const r of rows) {
    const n = names.get(r.id);
    if (n && !n.rest) weight.set(n.series, (weight.get(n.series) ?? 0) + r.runs);
  }
  let series = "";
  for (const [s, w] of weight) if (w > (weight.get(series) ?? 0)) series = s;
  const ours = (n: CutName) => n.series === "" || n.series === series;

  const byKey = new Map<string, string>();
  const home: CutMap["home"] = new Map();
  const detached = new Set<string>();
  for (const r of rows) {
    const n = names.get(r.id);
    if (links.has(r.id)) {
      if (links.get(r.id) == null) detached.add(r.id);
      continue;
    }
    if (!n || n.rest || !ours(n)) continue;
    // The same cut written another way (exit_c01, cut_001) is one cut: the name without a prefix stands for
    // it, else the first one used.
    const first = byKey.get(keyOf(n));
    if (!first || (names.get(first)!.series !== "" && n.series === "")) byKey.set(keyOf(n), r.id);
  }
  // Scene of one name: set by hand, else in the name (s1c01), else a script heading in the storyboard note ("#1 공연장 …").
  const byId = new Map(rows.map((r) => [r.id, r]));
  const sceneOf = (id: string): { no: string; name: string | null; set: boolean } | null => {
    const r = byId.get(id)!;
    if (r.scene != null) return { no: r.scene, name: null, set: true };
    const n = names.get(id);
    const h = /^\s*(?:s#|#|씬)\s*(\d+[a-z]?)(?![\da-z])[.):\s]*([^·\n]*)/i.exec(r.conti ?? "");
    if (n?.scene) return { no: String(n.scene), name: h && sceneNo(h[1]) === String(n.scene) ? h[2].trim() || null : null, set: false };
    return h ? { no: sceneNo(h[1]), name: h[2].trim() || null, set: false } : null;
  };
  // Cut numbers normally run through the whole video, so s01_c003 and cut_003 are one cut, unless the number
  // is used in several scenes (s1c01, s2c01) or the cut is known to be in another scene.
  for (const [key, id] of [...byKey]) {
    const n = names.get(id)!;
    if (!n.scene) continue;
    const plain = byKey.get(keyOf({ ...n, scene: 0 }));
    const twins = [...byKey.values()].filter((x) => names.get(x)!.scene && names.get(x)!.num === n.num && names.get(x)!.sub === n.sub);
    const known = plain && sceneOf(plain);
    if (plain && twins.length === 1 && (!known || known.no === String(n.scene))) byKey.set(key, plain);
  }
  for (const r of rows) {
    const n = names.get(r.id);
    if (links.has(r.id) || !n || n.rest || !ours(n)) continue;
    const cut = byKey.get(keyOf(n))!;
    if (cut !== r.id) home.set(r.id, { cut, label: "", by: "rule" });
  }
  for (const r of rows) {
    const n = names.get(r.id);
    if (links.has(r.id) || !n?.rest || !ours(n)) continue;
    const own = find(byKey, names, n);
    const cut = own ?? find(byKey, names, { ...n, sub: "" });
    if (cut) home.set(r.id, { cut, label: own ? n.rest : [n.sub, n.rest].filter(Boolean).join("_"), by: "rule" });
  }
  const isMain = new Set(byKey.values());
  for (const [id, to] of links) {
    if (to == null) continue;
    const cut = home.get(to)?.cut ?? to;
    if (cut !== id && isMain.has(cut)) home.set(id, { cut, label: id, by: "user" });
  }

  // Cuts someone placed keep that order; the others go after the nearest smaller number.
  const posOf = new Map(rows.map((r) => [r.id, r.pos]));
  for (const r of rows) {
    const h = home.get(r.id);
    if (h?.label === "" && posOf.get(h.cut) == null) posOf.set(h.cut, r.pos);
  }
  const all = rows.filter((r) => isMain.has(r.id)).map((r) => ({ id: r.id, pos: posOf.get(r.id) ?? null }));
  const order = all.filter((r) => r.pos != null).sort((a, b) => a.pos! - b.pos!).map((r) => r.id);
  for (const r of all.filter((r) => r.pos == null).sort((a, b) => cmpName(names.get(a.id)!, names.get(b.id)!))) {
    let at = 0;
    order.forEach((id, i) => {
      if (cmpName(names.get(id)!, names.get(r.id)!) < 0) at = i + 1;
    });
    order.splice(at, 0, r.id);
  }
  const scenes: CutMap["scenes"] = new Map();
  for (const id of order) {
    const all = [id, ...[...home].filter(([, h]) => h.cut === id && h.label === "").map(([x]) => x)].map(sceneOf).filter((s) => s != null);
    const s = all.find((x) => x.set) ?? all[0];
    scenes.set(id, { no: s?.no ?? "", name: s?.name ?? null });
  }
  return { main: order, home, detached, series, names, byKey, scenes };
}

/** The cut someone means by a name ("cut_2", "2a", "c02"): an existing name as is, else the video's cut with that number. */
export function resolveCut(db: DB, name: string, map = cutMap(db)): string {
  const id = name.trim();
  const same = map.home.get(id);
  if (same?.label === "") return same.cut;
  if (map.names.has(id)) return id;
  const n = parseCutName(id);
  if (!n || n.rest || (n.series !== "" && n.series !== map.series)) return id;
  const cut = find(map.byKey, map.names, n);
  // "s2_c01" is not the cut_001 that is known to be in scene 1.
  const scene = cut && map.scenes.get(cut)?.no;
  return cut && !(n.scene && scene && scene !== String(n.scene)) ? cut : id;
}

/** Refresh the connection's lookup of records shown inside a cut (used by the take queries). */
export function refreshHomes(db: DB): CutMap {
  const map = cutMap(db);
  db.exec("CREATE TEMP TABLE IF NOT EXISTS cut_home (id TEXT PRIMARY KEY, cut TEXT NOT NULL)");
  db.exec("DELETE FROM temp.cut_home");
  const ins = db.prepare("INSERT INTO temp.cut_home (id, cut) VALUES (?, ?)");
  for (const [id, h] of map.home) ins.run(id, h.cut);
  return map;
}
