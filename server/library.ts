import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { REF_DIR, q, q1, tx } from "./db.ts";

/**
 * Reference library: textbooks, lecture notes and surveys that ground the general part of a lesson.
 *
 *   (:Reference)-[:HAS_CHUNK]->(:Chunk {idx, heading, pageStart, pageEnd, text})
 *
 * References are not mapped into concepts. They are only split into chunks and searched
 * with BM25 (keyword search, in memory), so a lesson can cite them.
 */

export interface Chunk {
  id: string;
  refId: string;
  refTitle: string;
  idx: number;
  heading: string;
  pageStart: number | null;
  pageEnd: number | null;
  text: string;
}

// ---------- Storage ----------

export function createReference(filename: string): string {
  const id = randomUUID();
  q(
    "CREATE (:Reference {id: $id, filename: $filename, title: $title, status: 'processing', addedAt: $at, chunks: 0})",
    { id, filename, title: filename.replace(/\.pdf$/i, ""), at: new Date().toISOString() },
  );
  return id;
}

export function listReferences() {
  return q(
    `MATCH (r:Reference)
     RETURN r.id AS id, r.title AS title, r.filename AS filename, r.status AS status, r.error AS error,
            r.chunks AS chunks, r.pages AS pages, r.addedAt AS addedAt,
            coalesce(r.parsing, false) AS parsing, r.parseError AS parseError, r.parseStartedAt AS parseStartedAt,
            r.parser AS parser
     ORDER BY r.addedAt DESC`,
  );
}

export function getReference(id: string) {
  return q1<{ id: string; title: string; status: string }>(
    "MATCH (r:Reference {id: $id}) RETURN r.id AS id, r.title AS title, r.status AS status",
    { id },
  );
}

export function markReferenceProcessing(id: string) {
  q("MATCH (r:Reference {id: $id}) SET r.status = 'processing', r.error = null", { id });
  index = null;
  figureCache.delete(id);
}

export function markReferenceFailed(id: string, error: string) {
  q("MATCH (r:Reference {id: $id}) SET r.status = 'failed', r.error = $error, r.parsing = false", { id, error });
}

/**
 * A new parse of a ready reference. The status stays 'ready', so the search keeps using the
 * current chunks until the new text replaces them.
 */
export function markReparsing(id: string) {
  q("MATCH (r:Reference {id: $id}) SET r.parsing = true, r.parseError = null, r.parseStartedAt = $at", {
    id,
    at: new Date().toISOString(),
  });
}

/** A new parse failed: the reference keeps its current text and chunks. */
export function markReparseFailed(id: string, error: string) {
  q("MATCH (r:Reference {id: $id}) SET r.parsing = false, r.parseError = $error", { id, error });
}

/**
 * At server start no parse can be running: the parser processes stopped with the old server.
 * A first parse becomes 'failed' (Retry shows again); a new parse of a ready reference ends and
 * the reference keeps its current text.
 */
export function resetInterruptedParses(): number {
  const first = q<{ id: string }>(
    `MATCH (r:Reference {status: 'processing'})
     SET r.status = 'failed', r.error = 'Stopped: the server restarted during parsing.', r.parsing = false
     RETURN r.id AS id`,
  );
  const again = q<{ id: string }>(
    `MATCH (r:Reference {parsing: true})
     SET r.parsing = false, r.parseError = 'Stopped: the server restarted during parsing. The previous text is still in use.'
     RETURN r.id AS id`,
  );
  return first.length + again.length;
}

/** parser: the parser that made this text; null keeps the stored one (a new chunking of the same text). */
export function saveChunks(refId: string, text: string, parser: string | null = null) {
  const chunks = chunkText(text);
  if (!chunks.length) throw new Error("The PDF contains no text that the app can split into chunks.");
  const pages = Math.max(0, ...[...text.matchAll(/\[Page (\d+)\]/g)].map((m) => Number(m[1])));
  tx(() => {
    q("MATCH (:Reference {id: $id})-[:HAS_CHUNK]->(c:Chunk) DETACH DELETE c", { id: refId });
    q(
      `MATCH (r:Reference {id: $id})
       UNWIND $chunks AS ch
       CREATE (r)-[:HAS_CHUNK]->(:Chunk {id: ch.id, idx: ch.idx, heading: ch.heading,
                                         pageStart: ch.pageStart, pageEnd: ch.pageEnd, text: ch.text})`,
      { id: refId, chunks: chunks.map((c, idx) => ({ ...c, id: randomUUID(), idx })) },
    );
    q(
      `MATCH (r:Reference {id: $id})
       SET r.status = 'ready', r.error = null, r.chunks = $n, r.pages = $pages, r.parsing = false, r.parseError = null,
           r.parser = coalesce($parser, r.parser)`,
      { id: refId, n: chunks.length, pages, parser },
    );
  });
  index = null;
  figureCache.delete(refId);
}

export function renameReference(id: string, title: string) {
  q("MATCH (r:Reference {id: $id}) SET r.title = $title", { id, title });
}

export function deleteReference(id: string) {
  tx(() => {
    q(
      `MATCH (r:Reference {id: $id})
       OPTIONAL MATCH (r)-[:HAS_CHUNK]->(c:Chunk)
       DETACH DELETE c, r`,
      { id },
    );
  });
  index = null;
  figureCache.delete(id);
}

// ---------- Chunking ----------

const MAX_CHUNK = 2400;
const MIN_SECTION = 500;

/**
 * Split parsed Markdown into chunks: one per heading section, long sections cut at paragraph
 * borders, very short sections joined to the next one. "[Page N]" markers stay in the text,
 * so a quote can be traced to its page.
 */
export function chunkText(text: string): Omit<Chunk, "id" | "refId" | "refTitle" | "idx">[] {
  type Section = { heading: string; paras: string[]; pageStart: number | null };
  const sections: Section[] = [];
  let page: number | null = null;
  let cur: Section = { heading: "", paras: [], pageStart: null };

  for (const block of text.split(/\n\s*\n/)) {
    const trimmed = block.trim();
    if (!trimmed || trimmed === "<!-- image -->") continue;
    const marker = trimmed.match(/^\[Page (\d+)\]\s*/);
    let body = trimmed;
    if (marker) {
      page = Number(marker[1]);
      cur.paras.push(`[Page ${page}]`);
      body = trimmed.slice(marker[0].length).trim();
      if (!body) continue;
    }
    const heading = body.match(/^#{1,6}\s+(.+)$/m);
    if (heading && body.startsWith("#")) {
      if (cur.paras.some((p) => !p.startsWith("[Page "))) sections.push(cur);
      const carry = cur.paras.filter((p) => p.startsWith("[Page ")).slice(-1);
      cur = { heading: heading[1].trim(), paras: [...carry, body], pageStart: page };
      continue;
    }
    cur.pageStart ??= page;
    // Very long blocks (big tables, lists without blank lines): split them at line ends.
    if (body.length > MAX_CHUNK * 1.5) {
      let piece = "";
      for (const line of body.split("\n")) {
        if (piece && piece.length + line.length > MAX_CHUNK) {
          cur.paras.push(piece);
          piece = "";
        }
        piece += (piece ? "\n" : "") + line;
      }
      if (piece) cur.paras.push(piece);
    } else cur.paras.push(body);
  }
  if (cur.paras.some((p) => !p.startsWith("[Page "))) sections.push(cur);

  // Join short sections to the next one.
  const merged: Section[] = [];
  for (const s of sections) {
    const prev = merged[merged.length - 1];
    if (prev && prev.paras.join("\n\n").length < MIN_SECTION) {
      prev.paras.push(...s.paras);
      prev.heading = prev.heading || s.heading;
    } else merged.push({ ...s, paras: [...s.paras] });
  }

  const out: Omit<Chunk, "id" | "refId" | "refTitle" | "idx">[] = [];
  for (const s of merged) {
    let buf: string[] = [];
    let start = s.pageStart;
    let last = s.pageStart;
    const flush = () => {
      const body = buf.join("\n\n").trim();
      if (body.replace(/\[Page \d+\]/g, "").trim().length > 80)
        out.push({ heading: s.heading, pageStart: start, pageEnd: last, text: body });
      buf = [];
      start = last;
    };
    for (const p of s.paras) {
      const m = p.match(/^\[Page (\d+)\]$/);
      if (m) last = Number(m[1]);
      if (buf.join("\n\n").length + p.length > MAX_CHUNK && buf.length) {
        flush();
        if (!m && last !== null) buf.push(`[Page ${last}]`);
      }
      buf.push(p);
    }
    flush();
  }
  return out;
}

// ---------- Figures ----------

/** A saved picture in the parsed text: ![Figure 1.3](fig-12.png). */
const FIGURE_LINK = /!\[([^\]]*)\]\((fig-\d+\.(?:png|jpe?g))\)/g;

export interface Figure {
  file: string;
  page: number;
  label: string;
  caption: string;
  width: number;
  height: number;
}

const figureCache = new Map<string, Figure[]>();

/** The pictures that the parser saved for a reference (data/references/<id>/figures.json). */
export function referenceFigures(refId: string): Figure[] {
  let figs = figureCache.get(refId);
  if (!figs) {
    const file = path.join(REF_DIR, refId, "figures.json");
    try {
      figs = fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Figure[]) : [];
    } catch {
      figs = [];
    }
    figureCache.set(refId, figs);
  }
  return figs;
}

/**
 * The text that the model gets: a figure link becomes "[Figure 1.3]". The model cannot see the
 * picture, and a file name in its input could end up in the lesson. The caption stays in the text.
 */
export const textForModel = (text: string) =>
  text.replace(FIGURE_LINK, (_m, label: string) => `[${label || "Picture"}]`);

export interface LessonFigure extends Figure {
  refId: string;
  refTitle: string;
  /** The citation numbers [cN] whose quote is on the figure's page or names the figure. */
  cites: number[];
}

/**
 * Figures for a lesson: the figures on the page of a verified reference quote, and figures that
 * a quote names ("Figure 6.3"). Computed when the lesson is read, so older lessons get figures
 * after a reference is parsed again.
 */
export function lessonFigures(
  evidence: { n: number; kind: string; docId: string | null; title: string | null; verified: boolean; page: number | null; quote: string }[],
  max = 3,
): LessonFigure[] {
  const out = new Map<string, LessonFigure>();
  for (const e of evidence) {
    if (!e.verified || e.kind !== "reference" || !e.docId) continue;
    const named = new Set([...e.quote.matchAll(/\b(?:Figure|Fig\.)\s*(\d+(?:\.\d+)*)/gi)].map((m) => m[1]));
    for (const f of referenceFigures(e.docId)) {
      const num = f.label.match(/(\d+(?:\.\d+)*)/)?.[1];
      if (f.page !== e.page && !(num && named.has(num))) continue;
      const key = `${e.docId}/${f.file}`;
      const hit = out.get(key) ?? { ...f, refId: e.docId, refTitle: e.title ?? "", cites: [] };
      if (!hit.cites.includes(e.n)) hit.cites.push(e.n);
      out.set(key, hit);
    }
  }
  // Figures with a caption first: a picture without one is often a part of a larger figure or decoration.
  return [...out.values()].sort((a, b) => Number(!!b.caption) - Number(!!a.caption) || a.cites[0] - b.cites[0]).slice(0, max);
}

// ---------- Front and back matter ----------

export type SkipReason = "contents" | "index" | "bibliography";

const SKIP_HEADING =
  /^(?:\d+(?:\.\d+)*\.?\s+)?(?:(table of )?contents|(?:subject |author )?index|bibliography|references|works cited)$/i;

/**
 * Chunks that only list names with page numbers or citations: the table of contents, the index
 * and the bibliography. They contain many concept names, so BM25 ranks them high, but they
 * explain nothing. The search skips them. The rule uses the heading and the content, so it also
 * finds a table of contents whose heading the parser lost.
 */
export function skipReason(heading: string, text: string): SkipReason | null {
  const h = heading.trim().match(SKIP_HEADING);
  if (h) {
    const w = h[0].toLowerCase();
    if (w.includes("content")) return "contents";
    if (w.includes("index")) return "index";
    return "bibliography";
  }
  const body = text.replace(/\[Page \d+\]/g, " ").replace(FIGURE_LINK, " ");
  // A bibliography: many "(2014)" or "(2014b)" citations in one chunk. Main text has a few at most.
  if ((body.match(/\(\d{4}[a-z]?\)/g) ?? []).length >= 8) return "bibliography";
  // A table of contents or an index: page numbers make a large share of the tokens.
  const tokens = body.match(/[A-Za-z]{2,}|\d+/g) ?? [];
  if (tokens.length >= 20 && tokens.filter((t) => /^\d/.test(t)).length / tokens.length >= 0.3) return "contents";
  return null;
}

// ---------- Search (BM25) ----------

const STOP = new Set(
  "a an and are as at be by for from has have in into is it its of on or that the this to was were which with we our their they these those can not than then also such may each one two used use using between where when how what".split(
    " ",
  ),
);

function stem(t: string): string {
  if (t.length > 4 && t.endsWith("ies")) return t.slice(0, -3) + "y";
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") && !t.endsWith("us") && !t.endsWith("is"))
    return t.slice(0, -1);
  return t;
}

export function tokenize(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(FIGURE_LINK, " ")
    .toLowerCase()
    .replace(/\[page \d+\]/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map(stem);
}

const squash = (s: string) => tokenize(s).join(" ");

interface Index {
  chunks: Chunk[];
  tf: Map<string, number>[];
  len: number[];
  df: Map<string, number>;
  avg: number;
  squashed: string[];
  headings: string[];
}

let index: Index | null = null;

function buildIndex(): Index {
  const chunks = q<Chunk>(
    `MATCH (r:Reference {status: 'ready'})-[:HAS_CHUNK]->(c:Chunk)
     RETURN c.id AS id, r.id AS refId, r.title AS refTitle, c.idx AS idx, c.heading AS heading,
            c.pageStart AS pageStart, c.pageEnd AS pageEnd, c.text AS text`,
  ).filter((c) => !skipReason(c.heading, c.text));
  const df = new Map<string, number>();
  const tf = chunks.map((c) => {
    const m = new Map<string, number>();
    for (const t of tokenize(`${c.heading} ${c.text}`)) m.set(t, (m.get(t) ?? 0) + 1);
    for (const t of m.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    return m;
  });
  const len = tf.map((m) => [...m.values()].reduce((a, b) => a + b, 0));
  return {
    chunks,
    tf,
    len,
    df,
    avg: len.reduce((a, b) => a + b, 0) / Math.max(1, len.length),
    squashed: chunks.map((c) => ` ${squash(c.text)} `),
    headings: chunks.map((c) => ` ${squash(c.heading)} `),
  };
}

/**
 * Find the chunks that explain a concept. The concept name counts three times as much as the
 * words of its definition, a chunk must contain at least one word of the name, and a chunk that
 * contains the whole name as a phrase (in the text or in its heading) gets a bonus.
 */
export function searchChunks(name: string, context = "", limit = 5): (Chunk & { score: number })[] {
  index ??= buildIndex();
  const ix = index;
  if (!ix.chunks.length) return [];
  const nameTerms = [...new Set(tokenize(name))];
  if (!nameTerms.length) return [];
  const weights = new Map<string, number>();
  for (const t of nameTerms) weights.set(t, 3);
  for (const t of tokenize(context)) if (!weights.has(t)) weights.set(t, 1);
  const phrase = ` ${nameTerms.length > 1 ? squash(name) : nameTerms[0]} `;

  const N = ix.chunks.length;
  const k1 = 1.2;
  const b = 0.75;
  const scored = ix.chunks.map((c, i) => {
    const tf = ix.tf[i];
    if (!nameTerms.some((t) => tf.has(t))) return { ...c, score: 0 };
    let score = 0;
    for (const [t, w] of weights) {
      const f = tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (N - (ix.df.get(t) ?? 0) + 0.5) / ((ix.df.get(t) ?? 0) + 0.5));
      score += w * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * ix.len[i]) / ix.avg)));
    }
    if (ix.squashed[i].includes(phrase)) score *= 1.5;
    if (ix.headings[i].includes(phrase)) score *= 1.5;
    return { ...c, score };
  });
  return scored
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

// ---------- Inspection (the parse viewer) ----------

const FORMULA = "<!-- formula-not-decoded -->";
const IMAGE = "<!-- image -->";

/** All chunks of one reference, in order, with simple quality counts. */
export function referenceChunks(refId: string) {
  const chunks = q<{ idx: number; heading: string; pageStart: number | null; pageEnd: number | null; text: string }>(
    `MATCH (:Reference {id: $id})-[:HAS_CHUNK]->(c:Chunk)
     RETURN c.idx AS idx, c.heading AS heading, c.pageStart AS pageStart, c.pageEnd AS pageEnd, c.text AS text
     ORDER BY idx`,
    { id: refId },
  );
  const count = (s: string, part: string) => s.split(part).length - 1;
  const rows = chunks.map((c) => ({
    ...c,
    chars: c.text.replace(/\[Page \d+\]/g, "").trim().length,
    formulas: count(c.text, FORMULA),
    figures: (c.text.match(FIGURE_LINK) ?? []).length,
    skip: skipReason(c.heading, c.text),
  }));
  const sizes = rows.map((r) => r.chars).sort((a, b) => a - b);
  return {
    chunks: rows,
    stats: {
      chunks: rows.length,
      headings: new Set(rows.map((r) => r.heading)).size,
      noHeading: rows.filter((r) => !r.heading).length,
      minChars: sizes[0] ?? 0,
      medianChars: sizes[Math.floor(sizes.length / 2)] ?? 0,
      maxChars: sizes[sizes.length - 1] ?? 0,
      formulas: rows.reduce((a, r) => a + r.formulas, 0),
      chunksWithFormulas: rows.filter((r) => r.formulas > 0).length,
      skipped: rows.filter((r) => r.skip).length,
      figures: rows.reduce((a, r) => a + r.figures, 0),
    },
  };
}

/** The parsed Markdown of one page, as Docling (or unpdf) wrote it, from the cached text file. */
export function parsedPage(text: string, page: number) {
  const parts = text.split(/(?=^\[Page \d+\]$)/m);
  const found = parts.find((p) => p.startsWith(`[Page ${page}]`));
  const pages = parts.length;
  if (!found) return { page, pages, markdown: null, formulas: 0, images: 0 };
  const markdown = found.replace(/^\[Page \d+\]\n?/, "");
  return {
    page,
    pages,
    markdown,
    formulas: markdown.split(FORMULA).length - 1,
    images: markdown.split(IMAGE).length - 1 + (markdown.match(FIGURE_LINK) ?? []).length,
  };
}
