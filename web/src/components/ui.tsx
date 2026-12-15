import { createElement, Fragment, useMemo, type ReactNode } from "react";
import { TermSpan, useTermPlugin } from "./terms";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Link } from "react-router-dom";
import type { Level, Mastery, Tracking } from "../api";

/** Citation links ("#cite-N") get their own style: green when the quote is verified, red when not. */
const mdComponents = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => {
    if (href && /^#[a-z]*cite-/.test(href)) {
      const bad = String(children).includes("?");
      return (
        <a href={href} className={`cite ${bad ? "bad" : "ok"}`} title={bad ? "Quote not found in the source" : "Quote verified in the source"}>
          {children}
        </a>
      );
    }
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  },
};

/** Marked terms (see terms.tsx) render as a span with a definition box. */
function SpanOrTerm(props: { node?: { properties?: Record<string, unknown> }; className?: string; children?: ReactNode }) {
  const { node, children, ...rest } = props;
  const key = node?.properties?.dataKey;
  if (typeof key === "string" && String(props.className ?? "").includes("term"))
    return <TermSpan termKey={key}>{children}</TermSpan>;
  return <span {...rest}>{children}</span>;
}

const components = { ...mdComponents, span: SpanOrTerm };

/** An HTML table in Markdown text (MinerU writes tables with merged cells as HTML). */
const HTML_TABLE = /(<table[\s>][\s\S]*?<\/table>)/i;
/** The only tags that an HTML table may render; other tags keep only their text. */
const TABLE_TAGS = new Set(["table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "sup", "sub", "b", "strong", "i", "em", "br"]);
/** Tags in which React does not accept whitespace text. */
const NO_TEXT = new Set(["table", "thead", "tbody", "tfoot", "tr"]);

/** Text of a table cell: inline math ($…$) renders with KaTeX. */
function CellText({ text }: { text: string }) {
  if (!text.includes("$")) return <>{text}</>;
  return (
    <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]} components={{ p: ({ children }) => <>{children}</> }}>
      {text}
    </ReactMarkdown>
  );
}

/** A DOM node as React elements, with the allowed tags and attributes only (no raw HTML). */
function tableNode(node: Node, key: number, parentTag: string): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? "";
    if (NO_TEXT.has(parentTag) && !text.trim()) return null;
    return <CellText key={key} text={text} />;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  const kids = [...el.childNodes].map((c, i) => tableNode(c, i, TABLE_TAGS.has(tag) ? tag : parentTag));
  if (!TABLE_TAGS.has(tag)) return <Fragment key={key}>{kids}</Fragment>;
  if (tag === "br") return <br key={key} />;
  const props: Record<string, unknown> = { key };
  if (tag === "td" || tag === "th") {
    const rows = Number(el.getAttribute("rowspan"));
    const cols = Number(el.getAttribute("colspan"));
    if (rows > 1) props.rowSpan = Math.min(rows, 100);
    if (cols > 1) props.colSpan = Math.min(cols, 100);
  }
  return createElement(tag, props, ...kids);
}

function HtmlTable({ html }: { html: string }) {
  const table = useMemo(() => new DOMParser().parseFromString(html, "text/html").querySelector("table"), [html]);
  if (!table) return null;
  return <div className="table-wrap">{tableNode(table, 0, "")}</div>;
}

export function Md({ children }: { children: string | undefined | null }) {
  const { plugin } = useTermPlugin();
  if (!children) return null;
  const markdown = (text: string, key?: number) => (
    <ReactMarkdown key={key} remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex, plugin]} components={components}>
      {text}
    </ReactMarkdown>
  );
  const parts = children.split(HTML_TABLE);
  return (
    <div className="md">
      {parts.length === 1
        ? markdown(children)
        : parts.map((part, i) => (i % 2 ? <HtmlTable key={i} html={part} /> : part.trim() ? markdown(part, i) : null))}
    </div>
  );
}

export const MASTERY_LABEL: Record<Mastery, string> = {
  unknown: "New",
  familiar: "Familiar",
  understood: "Understood",
  mastered: "Mastered",
};

export function MasteryBadge({ mastery, selfRated }: { mastery: Mastery; selfRated?: boolean }) {
  return (
    <span className={`badge m-${mastery}`} title={selfRated ? "Self-rated: not yet checked" : undefined}>
      {MASTERY_LABEL[mastery]}
      {selfRated && mastery !== "unknown" ? " ?" : ""}
    </span>
  );
}

export function ConceptChip({ k, name, mastery }: { k: string; name: string; mastery: Mastery }) {
  return (
    <Link to={`/concept/${encodeURIComponent(k)}`} className={`chip m-${mastery}`}>
      {name}
    </Link>
  );
}

export const LEVEL_LABEL: Record<Level, string> = {
  missing: "Not yet",
  partial: "Partly there",
  solid: "Solid",
  excellent: "Excellent",
};

export function LevelBadge({ level }: { level: Level }) {
  return <span className={`badge l-${level}`}>{LEVEL_LABEL[level]}</span>;
}

export const pct = (p: number) => `${Math.round(p * 100)}%`;

/** "now", "in 6 h", "in 1.3 days" for a due time; "overdue" is not needed: a past time is "now". */
export function whenDue(iso: string | null | undefined): string {
  if (!iso) return "–";
  const hours = (Date.parse(iso) - Date.now()) / 3_600_000;
  if (hours <= 0) return "now";
  if (hours < 24) return `in ${Math.max(1, Math.round(hours))} h`;
  const days = hours / 24;
  return `in ${days < 10 ? days.toFixed(1).replace(/\.0$/, "") : Math.round(days)} days`;
}

/** What one answer did to the belief about the concept. */
export function TrackingLine({ t }: { t: Tracking }) {
  const next = t.dueKind === "review" ? "next review" : "practise again";
  return (
    <p className="muted small tracking-line">
      {t.wasReview ? "Review. " : ""}Knowledge {pct(t.pBefore)} → <strong>{pct(t.p)}</strong>
      {t.mastered ? " · mastered" : ""}
      {t.dueAt ? ` · ${next} ${whenDue(t.dueAt)}` : ""}
    </p>
  );
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="error">{error}</div> : null;
}

export function Spinner({ label }: { label: string }) {
  return (
    <div className="spinner">
      <span className="dot" />
      {label}
    </div>
  );
}

export function List({ title, items, tone }: { title: string; items: string[]; tone?: "good" | "warn" | "bad" }) {
  if (!items.length) return null;
  return (
    <div className={`list ${tone ?? ""}`}>
      <h4>{title}</h4>
      <ul>
        {items.map((it, i) => (
          <li key={i}>
            <Md>{it}</Md>
          </li>
        ))}
      </ul>
    </div>
  );
}
