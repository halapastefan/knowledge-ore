import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { api, type Mastery, type Term } from "../api";
import { buildTermIndex, findTerms, type TermIndex as SharedIndex } from "../../../shared/terms";

/**
 * Term linking: every concept name from the learner's graph that appears in a text gets a dotted
 * underline in its mastery colour, and a small box with its definition. Only the first occurrence
 * in each text is marked, so the text stays readable. The match is mechanical: no model call.
 */

type TermIndex = SharedIndex<Term>;

const TermsContext = createContext<TermIndex>({ regex: null, byVariant: new Map(), exactCase: new Map() });
/** The concept that the page teaches: it is not marked in its own lesson. */
export const TermExclude = createContext<string | null>(null);

const buildIndex = (terms: Term[]) => buildTermIndex(terms);

export function TermsProvider({ children }: { children: ReactNode }) {
  const [terms, setTerms] = useState<Term[]>([]);
  const location = useLocation();
  // Reload on navigation: mastery changes as the learner studies.
  useEffect(() => {
    api.terms().then(setTerms).catch(() => {});
  }, [location.pathname]);
  const index = useMemo(() => buildIndex(terms), [terms]);
  return <TermsContext.Provider value={index}>{children}</TermsContext.Provider>;
}

// ---------- rehype plugin ----------

type HNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HNode[];
};

const SKIP_TAGS = new Set(["a", "code", "pre", "h1", "h2", "h3", "h4", "h5", "h6"]);

function isSkipped(node: HNode): boolean {
  if (node.type !== "element") return false;
  if (SKIP_TAGS.has(node.tagName ?? "")) return true;
  const cls = node.properties?.className;
  const list = Array.isArray(cls) ? cls.map(String) : typeof cls === "string" ? cls.split(" ") : [];
  return list.some((c) => c.startsWith("katex") || c === "term");
}

/** Wrap the first occurrence of each known term in <span class="term" data-key=…>. */
export function rehypeTerms(index: TermIndex, exclude: string | null) {
  return () => (tree: HNode) => {
    if (!index.regex) return;
    const seen = new Set<string>(exclude ? [exclude] : []);
    const walk = (node: HNode) => {
      if (!node.children || isSkipped(node)) return;
      const out: HNode[] = [];
      for (const child of node.children) {
        if (child.type !== "text" || !child.value) {
          walk(child);
          out.push(child);
          continue;
        }
        const text = child.value;
        let last = 0;
        for (const m of findTerms(text, index)) {
          if (seen.has(m.term.key)) continue;
          seen.add(m.term.key);
          if (m.start > last) out.push({ type: "text", value: text.slice(last, m.start) });
          out.push({
            type: "element",
            tagName: "span",
            properties: { className: ["term"], dataKey: m.term.key },
            children: [{ type: "text", value: m.text }],
          });
          last = m.end;
        }
        if (last === 0) out.push(child);
        else if (last < text.length) out.push({ type: "text", value: text.slice(last) });
      }
      node.children = out;
    };
    walk(tree);
  };
}

export function useTermPlugin() {
  const index = useContext(TermsContext);
  const exclude = useContext(TermExclude);
  return { plugin: useMemo(() => rehypeTerms(index, exclude), [index, exclude]), index };
}

// ---------- the marked term ----------

const LABEL: Record<Mastery, string> = { unknown: "New", familiar: "Familiar", understood: "Understood", mastered: "Mastered" };

export function TermSpan({ termKey, children }: { termKey: string; children: ReactNode }) {
  const { index } = useTermPlugin();
  const term = useMemo(() => [...index.byVariant.values()].find((t) => t.key === termKey), [index, termKey]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  // Close on a click outside (touch screens have no hover).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  if (!term) return <>{children}</>;
  const known = term.mastery === "understood" || term.mastery === "mastered";
  return (
    <span
      ref={ref}
      className={`term m-${term.mastery}`}
      tabIndex={0}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onClick={() => setOpen((o) => !o)}
      onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
    >
      {children}
      {open && (
        <span className="term-pop" role="tooltip">
          <span className="term-pop-head">
            <strong>{term.name}</strong> <span className={`badge m-${term.mastery}`}>{LABEL[term.mastery]}</span>
          </span>
          <span className="term-pop-def">{term.definition}</span>
          <Link to={`/concept/${encodeURIComponent(term.key)}`} onClick={() => setOpen(false)}>
            {known ? "Open the concept" : "Study this first"} →
          </Link>
        </span>
      )}
    </span>
  );
}
