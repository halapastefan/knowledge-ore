/**
 * Mechanical check of the quotes that a lesson cites. It does not use the model:
 * a quote is "verified" only when its words occur, in order, in the cited text.
 */

export interface CitedDoc {
  /** "P" for the paper, "R1", "R2", … for reference excerpts. */
  tag: string;
  kind: "paper" | "reference";
  /** Source id (paper) or reference id. */
  docId: string;
  title: string;
  /** Text with "[Page N]" markers. */
  text: string;
  /** Page of the first character, for excerpts that start without a marker. */
  firstPage?: number;
}

export interface Evidence {
  n: number;
  source: string;
  quote: string;
}

export interface CheckedEvidence extends Evidence {
  kind: "paper" | "reference" | "unknown";
  docId: string | null;
  title: string | null;
  verified: boolean;
  page: number | null;
}

/** Quotes shorter than this (in letters and digits) can match by accident. */
const MIN_QUOTE_CHARS = 15;

/**
 * Reduce text to lowercase letters and digits, and remember where each kept character
 * came from. This ignores spacing, punctuation, hyphenation and Markdown differences.
 */
function normalize(text: string): { norm: string; pos: number[] } {
  const decoded = text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  let norm = "";
  const pos: number[] = [];
  for (let i = 0; i < decoded.length; i++) {
    const chars = decoded[i].normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const ch of chars) {
      norm += ch;
      pos.push(i);
    }
  }
  return { norm, pos };
}

function pageAt(text: string, offset: number, firstPage?: number): number | null {
  let page = firstPage ?? null;
  for (const m of text.slice(0, offset).matchAll(/\[Page (\d+)\]/g)) page = Number(m[1]);
  return page;
}

/** Strip the citation markers that a model sometimes copies into the quote. */
const cleanQuote = (q: string) => q.replace(/\[c\d+\]/g, "").replace(/^["'“”\s]+|["'“”\s]+$/g, "");

export function checkEvidence(items: Evidence[], docs: CitedDoc[]): CheckedEvidence[] {
  const normDocs = new Map(docs.map((d) => [d.tag.toUpperCase(), { doc: d, ...normalize(d.text) }]));
  return items.map((item) => {
    const entry = normDocs.get(item.source.trim().toUpperCase());
    const quote = cleanQuote(item.quote);
    if (!entry) return { ...item, quote, kind: "unknown", docId: null, title: null, verified: false, page: null };
    const q = normalize(quote).norm;
    const at = q.length >= MIN_QUOTE_CHARS ? entry.norm.indexOf(q) : -1;
    const { doc } = entry;
    return {
      ...item,
      quote,
      kind: doc.kind,
      docId: doc.docId,
      title: doc.title,
      verified: at >= 0,
      page: at >= 0 ? pageAt(doc.text, entry.pos[at], doc.firstPage) : null,
    };
  });
}

/**
 * Describe the citations that fail the check, for a correction request to the model.
 * Returns null when every quote is found and no quote is reused.
 */
export function evidenceProblems(groups: { marker: string; items: Evidence[]; docs: CitedDoc[] }[]): string | null {
  const lines: string[] = [];
  for (const g of groups) {
    const checked = checkEvidence(g.items, g.docs);
    const seen = new Map<string, number>();
    for (const e of checked) {
      const key = normalize(e.quote).norm;
      if (seen.has(key)) lines.push(`[${g.marker}${e.n}] reuses the quote of [${g.marker}${seen.get(key)}]. Give each citation its own quote.`);
      else seen.set(key, e.n);
      if (!e.verified)
        lines.push(`[${g.marker}${e.n}] "${e.quote.slice(0, 120)}${e.quote.length > 120 ? "…" : ""}" does not occur in source "${e.source}".`);
    }
  }
  if (!lines.length) return null;
  return `Some citations fail the quote check:\n- ${lines.join("\n- ")}\nEach quote must be ONE contiguous passage (one or two sentences, at most 300 characters) that occurs word for word in the cited source. Do not join sentences from different places. If you cannot find a real quote for a statement, remove the statement or its citation.`;
}
