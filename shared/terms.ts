/**
 * Find concept names from the learner's graph in a text. Used by the UI (term linking) and by the
 * server (which concepts a paper part mentions, for the readiness lock). The match is mechanical.
 *
 * A concept matches by its full name, its name without a generic last word ("Encoder-decoder
 * architecture" -> "encoder-decoder"), and its short form in parentheses ("Mean average precision
 * (mAP)" -> "mAP"). Plurals and hyphen/space forms match too. Abbreviations match only with the
 * exact case, so "maps" is not "mAP".
 */

export interface TermLike {
  key: string;
  name: string;
}

export interface TermIndex<T extends TermLike> {
  regex: RegExp | null;
  byVariant: Map<string, T>;
  exactCase: Map<string, string>;
}

const GENERIC_TAIL = /\s+(architecture|mechanism|approach|method|technique|algorithm|function|benchmark)$/i;

const isAbbreviation = (v: string) => !/\s/.test(v) && v.length <= 6 && (v.match(/[A-Z]/g)?.length ?? 0) >= 2;

export function variants(name: string): string[] {
  const out = new Set<string>();
  const paren = name.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  const base = paren ? paren[1] : name;
  out.add(base);
  if (paren && paren[2].length >= 2) out.add(paren[2]);
  const short = base.replace(GENERIC_TAIL, "");
  // Keep the short form only when it is still specific (a hyphen, a space, or a long word).
  if (short !== base && (short.includes("-") || short.includes(" ") || short.length >= 8)) out.add(short);
  return [...out].filter((v) => v.trim().length >= 3);
}

const norm = (s: string) => s.toLowerCase().replace(/[\s-]+/g, " ").replace(/(es|s)$/, "");

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[-\s]+/g, "[\\s\\-]+");

export function buildTermIndex<T extends TermLike>(terms: T[]): TermIndex<T> {
  const byVariant = new Map<string, T>();
  const exactCase = new Map<string, string>();
  for (const t of terms)
    for (const v of variants(t.name)) {
      if (byVariant.has(norm(v))) continue;
      byVariant.set(norm(v), t);
      if (isAbbreviation(v)) exactCase.set(norm(v), v);
    }
  const all = [...new Set(terms.flatMap((t) => variants(t.name)))].sort((a, b) => b.length - a.length);
  if (!all.length) return { regex: null, byVariant, exactCase };
  // Longest names first, so "multi-head attention" wins over "attention". Plurals are allowed.
  const regex = new RegExp(`(?<![\\w-])(${all.map(escape).join("|")})(?:e?s)?(?![\\w-])`, "gi");
  return { regex, byVariant, exactCase };
}

export interface TermMatch<T> {
  term: T;
  start: number;
  end: number;
  text: string;
}

/** Every occurrence of a known term in the text, in order. */
export function findTerms<T extends TermLike>(text: string, index: TermIndex<T>): TermMatch<T>[] {
  if (!index.regex) return [];
  const out: TermMatch<T>[] = [];
  const re = new RegExp(index.regex.source, "gi");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const key = norm(m[1]);
    const term = index.byVariant.get(key);
    const exact = index.exactCase.get(key);
    if (!term || (exact && m[0] !== exact && m[0] !== `${exact}s`)) continue;
    out.push({ term, start: m.index, end: m.index + m[0].length, text: m[0] });
  }
  return out;
}

/** The keys of the concepts that a text mentions. Formulas ($…$) and inline code are ignored. */
export function mentionedKeys<T extends TermLike>(text: string, index: TermIndex<T>): Set<string> {
  const plain = text.replace(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$|`[^`]*`/g, " ");
  return new Set(findTerms(plain, index).map((m) => m.term.key));
}
