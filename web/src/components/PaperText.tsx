import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type SourceText } from "../api";
import { ErrorBox, Md, Spinner } from "./ui";

const PARSER_NAME = { mineru: "MinerU", docling: "Docling", unpdf: "the plain text extractor" } as const;
const FIGURE_LINK = /!\[([^\]]*)\]\((fig-\d+\.(?:png|jpe?g))\)/g;

/** The pages of a parsed text: "[Page N]" starts each page. */
function splitPages(text: string): { page: number; md: string }[] {
  const out: { page: number; md: string }[] = [];
  for (const part of text.split(/(?=^\[Page \d+\]$)/m)) {
    const m = part.match(/^\[Page (\d+)\]\n?/);
    if (m) out.push({ page: Number(m[1]), md: part.slice(m[0].length).trim() });
  }
  return out;
}

/** Figure links point at the server; the parser's hidden placeholders become visible notes. */
const forDisplay = (md: string, id: string) =>
  md
    .replace(FIGURE_LINK, (_m, label: string, file: string) => `![${label || "Figure"}](/api/sources/${id}/figures/${file})`)
    .replaceAll("<!-- formula-not-decoded -->", "*[A formula that the parser did not convert: see the PDF]*")
    .replaceAll("<!-- image -->", "*[A picture: see the PDF]*");

/**
 * The paper as the parser converted it (Markdown with LaTeX formulas and figures), page by page.
 * The view scrolls to `page` when it changes.
 */
export default function PaperText({ id, page }: { id: string; page: number }) {
  const [data, setData] = useState<SourceText | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(
    () =>
      api
        .sourceText(id)
        .then((d) => {
          setData(d);
          setError(null);
        })
        .catch((e) => setError((e as Error).message)),
    [id],
  );
  useEffect(() => {
    load();
  }, [load]);
  const running = !!data?.parse?.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [running, load]);

  const pages = useMemo(() => (data ? splitPages(data.text) : []), [data?.text]);
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`#paper-page-${page}`);
    if (box.current && el) box.current.scrollTop = el.offsetTop;
  }, [page, pages]);

  async function reparse() {
    setError(null);
    try {
      await api.reparseSource(id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const parse = data?.parse;
  return (
    <div className="paper">
      <div className="paper-bar small">
        {parse?.running ? (
          <span>
            Parsing again{parse.parser ? ` with ${PARSER_NAME[parse.parser]}` : ""}
            {parse.total > 0 ? `: ${parse.done} of ${parse.total} pages` : "…"} The current text stays until the new
            parse is finished.
          </span>
        ) : (
          <span className="muted">
            {data?.parser ? `Parsed with ${PARSER_NAME[data.parser]}` : "Parsed text"} · {pages.length} pages
          </span>
        )}
        <span className="row">
          <a href={`/api/sources/${id}/pdf#page=${page}`} target="_blank" rel="noreferrer">
            Open the PDF
          </a>
          <button
            className="link"
            onClick={reparse}
            disabled={!data || running}
            aria-label="Parse again"
            title="Parses the PDF again (MinerU when its server runs). Lessons and the map stay as they are."
          >
            Parse again
          </button>
        </span>
      </div>
      {parse?.error && <ErrorBox error={`Parse again failed: ${parse.error}`} />}
      <ErrorBox error={error} />
      <div className="paper-text" ref={box}>
        {!data && !error && <Spinner label="Loading the paper…" />}
        {pages.map((p) => (
          <section key={p.page} id={`paper-page-${p.page}`} className="paper-page">
            <div className="page-no">
              Page {p.page} ·{" "}
              <a href={`/api/sources/${id}/pdf#page=${p.page}`} target="_blank" rel="noreferrer">
                PDF
              </a>
            </div>
            <Md>{forDisplay(p.md, id)}</Md>
          </section>
        ))}
      </div>
    </div>
  );
}
