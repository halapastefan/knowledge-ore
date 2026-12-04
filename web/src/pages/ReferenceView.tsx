import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  api,
  figureUrl,
  type ChunkRow,
  type ChunkStats,
  type FormulaEngine,
  type FormulaStatus,
  type FormulaTestPage,
  type ParsedPage,
} from "../api";
import { ErrorBox, Md, Spinner } from "../components/ui";

const FORMULA = "<!-- formula-not-decoded -->";
const IMAGE = "<!-- image -->";

const SKIP_LABEL: Record<NonNullable<ChunkRow["skip"]>, string> = {
  contents: "Table of contents",
  index: "Index",
  bibliography: "Bibliography",
};

const FIGURE = /^!\[([^\]]*)\]\((fig-\d+\.(?:png|jpe?g))\)$/;

/**
 * Make the parser's hidden placeholders visible in rendered Markdown, and point the figure links
 * at the server.
 */
const showPlaceholders = (md: string, refId: string) =>
  md
    .replaceAll(FORMULA, "`⚠ formula not converted`")
    .replaceAll(IMAGE, "`🖼 image not saved`")
    .replace(/^\[Page (\d+)\]$/gm, "`— page $1 —`")
    .replace(/!\[([^\]]*)\]\((fig-\d+\.(?:png|jpe?g))\)/g, (_m, label, file) => `![${label}](${figureUrl(refId, file)})`);

/** Raw text with the placeholders and page markers marked in colour, and a small copy of each figure. */
function RawText({ text, refId }: { text: string; refId: string }) {
  const parts = text.split(/(<!-- formula-not-decoded -->|<!-- image -->|\[Page \d+\]|!\[[^\]]*\]\(fig-\d+\.(?:png|jpe?g)\))/g);
  return (
    <pre className="raw-text">
      {parts.map((p, i) => {
        const fig = p.match(FIGURE);
        if (fig)
          return (
            <span key={i} className="raw-fig">
              <mark className="ph-figure">{p}</mark>
              <a href={figureUrl(refId, fig[2])} target="_blank" rel="noreferrer">
                <img src={figureUrl(refId, fig[2])} alt={fig[1] || "Figure"} loading="lazy" />
              </a>
            </span>
          );
        return p === FORMULA ? (
          <mark key={i} className="ph-formula">
            {p}
          </mark>
        ) : p === IMAGE ? (
          <mark key={i} className="ph-image">
            {p}
          </mark>
        ) : /^\[Page \d+\]$/.test(p) ? (
          <mark key={i} className="ph-page">
            {p}
          </mark>
        ) : (
          p
        );
      })}
    </pre>
  );
}

/**
 * How a reference PDF was parsed: the chunks that lessons search, and each page as the parser wrote it
 * next to the PDF page itself.
 */
export default function ReferenceView() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "pages" ? "pages" : "chunks";
  const [data, setData] = useState<{ title: string; chunks: ChunkRow[]; stats: ChunkStats } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api
        .referenceChunks(id)
        .then((d) => setData({ title: d.reference.title, chunks: d.chunks, stats: d.stats }))
        .catch((e) => setError(e.message)),
    [id],
  );
  useEffect(() => {
    load();
  }, [load]);

  // The formula conversion: the full pass and tests of some pages share one status.
  const [fst, setFst] = useState<FormulaStatus | null>(null);
  const [fError, setFError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => api.formulaStatus(id).then(setFst).catch((e) => setFError(e.message)), [id]);
  useEffect(() => {
    refresh();
  }, [refresh]);
  const busy = fst?.state === "running" || fst?.test?.state === "running";
  const wasPass = useRef(false);
  useEffect(() => {
    if (!busy) {
      // A full pass finished: the chunks changed.
      if (wasPass.current) {
        load();
        setVersion((v) => v + 1);
      }
      wasPass.current = false;
      return;
    }
    wasPass.current = fst?.state === "running";
    const t = setInterval(refresh, 4000);
    return () => clearInterval(t);
  }, [busy, fst?.state, refresh, load]);

  async function act(fn: () => Promise<FormulaStatus>, changesText = false) {
    setFError(null);
    try {
      setFst(await fn());
      if (changesText) {
        await load();
        setVersion((v) => v + 1);
      }
    } catch (e) {
      setFError((e as Error).message);
    }
  }
  const formulaTools: FormulaTools = {
    canTest: !!fst?.available && !busy,
    engine: fst?.engine ?? null,
    busy,
    test: (pages) => act(() => api.testFormulas(id, pages)),
  };

  if (!data) return <div className="page">{error ? <ErrorBox error={error} /> : <Spinner label="Loading the parse…" />}</div>;
  const s = data.stats;
  const setTab = (t: string, extra: Record<string, string> = {}) => setParams({ tab: t, ...extra });

  return (
    <div className="page wide">
      <p className="small">
        <Link to="/references">← References</Link>
      </p>
      <h2>{data.title}</h2>
      <div className="parse-stats">
        <Stat label="Chunks" value={s.chunks} />
        <Stat label="Sections" value={s.headings} />
        <Stat
          label="Searched by lessons"
          value={s.chunks - s.skipped}
          hint={`${s.skipped} skipped: contents, index, bibliography`}
        />
        <Stat label="Chunk size (median)" value={`${s.medianChars} chars`} hint={`${s.minChars}–${s.maxChars}`} />
        <Stat
          label="Figures saved"
          value={s.figures}
          hint={s.figures ? "pictures with their captions" : "parse again to save them"}
          tone={s.figures ? undefined : "warn"}
        />
        <Stat
          label="Formulas not converted"
          value={s.formulas}
          hint={`in ${s.chunksWithFormulas} chunks`}
          tone={s.formulas ? "warn" : undefined}
        />
      </div>
      {fst && <FormulaPass id={id} st={fst} act={act} />}
      {fst?.test && (
        <FormulaTest
          id={id}
          st={fst}
          onApply={(pages) => act(() => api.applyFormulaTest(id, pages), true)}
          onDiscard={() => act(() => api.discardFormulaTest(id))}
        />
      )}
      <ErrorBox error={fError} />

      <div className="tabs">
        <button className={tab === "chunks" ? "active" : ""} onClick={() => setTab("chunks")}>
          Chunks
        </button>
        <button className={tab === "pages" ? "active" : ""} onClick={() => setTab("pages")}>
          Pages: PDF and parsed text
        </button>
      </div>

      {tab === "chunks" ? (
        <ChunkBrowser
          refId={id}
          chunks={data.chunks}
          tools={formulaTools}
          onPage={(p) => setTab("pages", { page: String(p) })}
        />
      ) : (
        <PageCompare
          id={id}
          page={Number(params.get("page") ?? 1)}
          version={version}
          tools={formulaTools}
          onPage={(p) => setTab("pages", { page: String(p) })}
        />
      )}
    </div>
  );
}

function duration(ms: number) {
  const min = Math.round(ms / 60000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** What the chunk and page views need to start a formula test. */
interface FormulaTools {
  canTest: boolean;
  /** The engine a test uses: MinerU converts any page; Docling only pages with formula placeholders. */
  engine: FormulaEngine | null;
  busy: boolean;
  test: (pages: number[]) => void;
}

/** Pages of a chunk text that still contain formula placeholders. */
function formulaPagesIn(text: string, firstPage: number | null): number[] {
  const out = new Set<number>();
  let page = firstPage;
  for (const part of text.split(/(\[Page \d+\])/)) {
    const m = part.match(/^\[Page (\d+)\]$/);
    if (m) page = Number(m[1]);
    else if (page && part.includes(FORMULA)) out.add(page);
  }
  return [...out];
}

const ENGINE_NAME: Record<FormulaEngine, string> = { mineru: "MinerU", docling: "Docling" };

/** The pages from first to last (at most 6, the server's limit for one test). */
const pageRange = (first: number | null, last: number | null) =>
  first ? Array.from({ length: Math.min(6, Math.max(1, (last ?? first) - first + 1)) }, (_, i) => first + i) : [];

/**
 * A button that converts some pages again as a test. With MinerU it converts the given pages; with
 * Docling only the pages that have formula placeholders (formulaPages).
 */
function TestFormulasButton({
  pages,
  formulaPages,
  tools,
  where,
}: {
  pages: number[];
  formulaPages: number[];
  tools: FormulaTools;
  where: "chunk" | "page";
}) {
  const mineru = tools.engine === "mineru";
  const shown = (mineru ? pages : formulaPages).slice(0, 6);
  if (!shown.length) return null;
  const label = mineru ? `Test MinerU on this ${where}` : where === "page" ? "Test formulas on this page" : "Test formulas";
  const list = `page${shown.length > 1 ? "s" : ""} ${shown.join(", ")}`;
  return (
    <button
      onClick={() => tools.test(shown)}
      disabled={!tools.canTest}
      aria-label={label}
      title={
        tools.busy
          ? "A formula conversion runs now."
          : mineru
            ? `Converts ${list} again with MinerU. About 1 to 3 seconds for each page.`
            : `Converts the formulas on ${list} with Docling. About 20 seconds for each formula.`
      }
    >
      {label}
    </button>
  );
}

/** The second parser pass: convert the formulas that the first pass left as placeholders. */
function FormulaPass({
  id,
  st,
  act,
}: {
  id: string;
  st: FormulaStatus;
  act: (fn: () => Promise<FormulaStatus>) => void;
}) {
  if (st.state === "none") return null;
  const mineru = st.engine === "mineru";
  const elapsed = st.startedAt ? Date.now() - st.startedAt : 0;
  const left = st.state === "running" && st.done > 0 ? (elapsed / st.done) * (st.total - st.done) : null;

  return (
    <div className="card warn-card small formula-pass">
      {st.state === "running" ? (
        <>
          <div className="row between">
            <strong>
              Converting formulas with {ENGINE_NAME[st.engine ?? "docling"]}: {st.done} of {st.total} pages
            </strong>
            <button onClick={() => act(() => api.stopFormulas(id))}>Stop</button>
          </div>
          <progress max={st.total} value={st.done} />
          <div className="muted">
            Running for {duration(elapsed)}
            {left !== null && <>, about {duration(left)} left</>}. You can keep working: lessons use the current text
            until the pass finishes. A stopped pass continues from its last page.
          </div>
        </>
      ) : (
        <>
          <div>
            The parser wrote <strong>{st.formulas}</strong> formulas on {st.pages} pages as placeholders, so lessons
            cannot quote or use them.{" "}
            {mineru ? (
              <>
                A second pass converts only these pages again with MinerU (formulas as LaTeX). It runs in the background
                and takes about 1 to 3 seconds for each page. To see the result first, use "Test MinerU" on a chunk or a
                page.
              </>
            ) : (
              <>
                A second pass converts the formulas on only these pages with Docling. It runs in the background and can
                take a long time (about 20 seconds for each formula). To see the result first, use "Test formulas" on a
                chunk or a page.
              </>
            )}
            {st.done > 0 && (
              <>
                {" "}
                A stopped pass finished {st.done} {st.done === 1 ? "page" : "pages"} already; it continues from there.
              </>
            )}
          </div>
          {st.state === "failed" && <div className="error-text">The last conversion failed: {st.error}</div>}
          {st.available ? (
            <button
              className="primary"
              disabled={st.test?.state === "running"}
              onClick={() => act(() => api.startFormulas(id))}
            >
              {st.done > 0 ? "Continue converting all formulas" : "Convert all formulas"}
            </button>
          ) : (
            <div className="muted">
              Start the MinerU server (mineru-api) or install Docling to convert the formulas.
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** A test of the formula conversion on some pages: progress, then each page before and after. */
function FormulaTest({
  id,
  st,
  onApply,
  onDiscard,
}: {
  id: string;
  st: FormulaStatus;
  onApply: (pages: number[]) => void;
  onDiscard: () => void;
}) {
  const test = st.test!;
  const mineru = test.engine === "mineru";
  const engine = ENGINE_NAME[test.engine];
  const [pages, setPages] = useState<FormulaTestPage[] | null>(null);
  const [raw, setRaw] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (test.state !== "ready") return setPages(null);
    api.formulaTest(id).then(setPages).catch(() => setPages([]));
  }, [id, test.state, test.pages.join(",")]);
  useEffect(() => {
    if (test.state !== "running") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [test.state]);

  if (test.state === "running")
    return (
      <div className="card formula-test small">
        <div className="row between">
          <strong>
            Testing {engine} on page{test.pages.length > 1 ? "s" : ""} {test.pages.join(", ")}:{" "}
            {test.done} of {test.pages.length} done
          </strong>
          <button onClick={onDiscard}>Cancel</button>
        </div>
        <progress max={test.pages.length} value={test.done} />
        <div className="muted">
          Running for {Math.round((now - (test.startedAt ?? now)) / 1000)} s.{" "}
          {mineru ? "Each page takes about 1 to 3 seconds." : "Each formula takes about 20 seconds."} The text does not
          change until you apply the result.
        </div>
      </div>
    );

  const before = pages?.reduce((a, p) => a + p.formulasBefore, 0) ?? 0;
  const after = pages?.reduce((a, p) => a + p.formulasAfter, 0) ?? 0;
  return (
    <div className="card formula-test small">
      <div className="row between">
        <strong>
          {engine} test: page{test.pages.length > 1 ? "s" : ""} {test.pages.join(", ")} · {before - after} of {before}{" "}
          formula placeholders converted
        </strong>
        <div className="row">
          <button onClick={() => setRaw(!raw)}>{raw ? "Show rendered" : "Show raw text"}</button>
          <button className="primary" onClick={() => onApply(pages!.map((p) => p.page))} disabled={!pages?.length || (!mineru && before === after)}>
            Use the new version
          </button>
          <button onClick={onDiscard}>Discard</button>
        </div>
      </div>
      <p className="muted">
        {mineru
          ? "MinerU converts the whole page again: compare the text and the formulas with the PDF. "
          : "Compare the converted formulas with the PDF. "}
        "Use the new version" puts these pages into the text that lessons use; the full pass then skips them.
      </p>
      {!pages ? (
        <Spinner label="Loading…" />
      ) : (
        pages.map((p) => (
          <div key={p.page} className="test-page">
            <h4>
              Page {p.page}{" "}
              <span className="muted small">
                {p.formulasBefore - p.formulasAfter} of {p.formulasBefore} converted
              </span>
            </h4>
            <div className="test-compare">
              <iframe title={`PDF page ${p.page}`} src={`/api/references/${id}/pdf#page=${p.page}&view=FitH`} />
              <div>
                <div className="test-label">Now</div>
                {raw ? <RawText text={p.before} refId={id} /> : <Md>{showPlaceholders(p.before, id)}</Md>}
              </div>
              <div>
                <div className="test-label">{mineru ? "New (MinerU)" : "With converted formulas"}</div>
                {raw ? <RawText text={p.after} refId={id} /> : <Md>{showPlaceholders(p.after, id)}</Md>}
              </div>
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: string | number; hint?: string; tone?: "warn" }) {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </div>
  );
}

function ChunkBrowser({
  refId,
  chunks,
  tools,
  onPage,
}: {
  refId: string;
  chunks: ChunkRow[];
  tools: FormulaTools;
  onPage: (p: number) => void;
}) {
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState(0);
  const [raw, setRaw] = useState(true);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? chunks.filter((c) => c.heading.toLowerCase().includes(f) || c.text.toLowerCase().includes(f)) : chunks;
  }, [chunks, filter]);
  const current = shown.find((c) => c.idx === selected) ?? shown[0];

  return (
    <div className="chunk-browser">
      <div className="chunk-list">
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by heading or text…" />
        <div className="small muted">{shown.length} chunks</div>
        <ol>
          {shown.slice(0, 400).map((c) => (
            <li key={c.idx}>
              <button className={`${current?.idx === c.idx ? "active" : ""} ${c.skip ? "skipped" : ""}`} onClick={() => setSelected(c.idx)}>
                <span className="chunk-head">
                  #{c.idx} {c.heading || "(no heading)"}
                </span>
                <span className="chunk-meta">
                  p. {c.pageStart}
                  {c.pageEnd !== c.pageStart && `–${c.pageEnd}`} · {c.chars} chars
                  {c.figures > 0 && <span> · 🖼 {c.figures}</span>}
                  {c.formulas > 0 && <span className="ph-count"> · ⚠ {c.formulas}</span>}
                  {c.skip && <span className="skip-tag"> · not searched</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
        {shown.length > 400 && <div className="small muted">Showing the first 400. Use the filter.</div>}
      </div>
      <div className="chunk-detail">
        {current ? (
          <>
            <div className="row between">
              <div>
                <strong>
                  #{current.idx} {current.heading}
                </strong>
                <div className="small muted">
                  Pages {current.pageStart}–{current.pageEnd} · {current.chars} characters · {current.formulas} formulas not
                  converted
                </div>
              </div>
              <div className="row">
                <button onClick={() => setRaw(!raw)}>{raw ? "Show rendered" : "Show raw text"}</button>
                {current.pageStart && <button onClick={() => onPage(current.pageStart!)}>Compare with the PDF</button>}
                <TestFormulasButton
                  pages={pageRange(current.pageStart, current.pageEnd)}
                  formulaPages={formulaPagesIn(current.text, current.pageStart)}
                  tools={tools}
                  where="chunk"
                />
              </div>
            </div>
            {current.skip ? (
              <p className="small skip-note">
                Not searched: this chunk is part of the {SKIP_LABEL[current.skip].toLowerCase()}. It only lists names
                with pages or citations, so a lesson never gets it.
              </p>
            ) : (
              <p className="small muted">
                This is exactly the text that a lesson receives when the search picks this chunk.
              </p>
            )}
            {raw ? <RawText text={current.text} refId={refId} /> : <Md>{showPlaceholders(current.text, refId)}</Md>}
          </>
        ) : (
          <p className="muted">No chunk matches the filter.</p>
        )}
      </div>
    </div>
  );
}

function PageCompare({
  id,
  page,
  version,
  tools,
  onPage,
}: {
  id: string;
  page: number;
  version: number;
  tools: FormulaTools;
  onPage: (p: number) => void;
}) {
  const [parsed, setParsed] = useState<ParsedPage | null>(null);
  const [raw, setRaw] = useState(true);
  const [input, setInput] = useState(String(page));
  useEffect(() => {
    setParsed(null);
    setInput(String(page));
    api.referencePage(id, page).then(setParsed).catch(() => setParsed({ page, pages: 0, markdown: null, formulas: 0, images: 0 }));
  }, [id, page, version]);
  const max = parsed?.pages || page;

  return (
    <div>
      <div className="row page-nav">
        <button onClick={() => onPage(Math.max(1, page - 1))} disabled={page <= 1}>
          ← Previous
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const n = Number(input);
            if (Number.isInteger(n) && n >= 1) onPage(n);
          }}
        >
          Page <input value={input} onChange={(e) => setInput(e.target.value)} size={4} /> of {max}
        </form>
        <button onClick={() => onPage(page + 1)} disabled={!!parsed?.pages && page >= parsed.pages}>
          Next →
        </button>
        <button onClick={() => setRaw(!raw)}>{raw ? "Show rendered" : "Show raw text"}</button>
        {parsed && (
          <TestFormulasButton
            pages={[page]}
            formulaPages={parsed.formulas > 0 ? [page] : []}
            tools={tools}
            where="page"
          />
        )}
        {parsed && (
          <span className="small muted">
            {parsed.formulas} formulas not converted · {parsed.images} images
          </span>
        )}
      </div>
      <div className="page-compare">
        {/* key: the PDF viewer ignores a changed #page on the same URL, so remount it */}
        <iframe key={page} title="PDF page" src={`/api/references/${id}/pdf#page=${page}&view=FitH`} />
        <div className="parsed-page">
          {!parsed ? (
            <Spinner label="Loading…" />
          ) : parsed.markdown === null ? (
            <p className="muted">The parser wrote no text for this page.</p>
          ) : raw ? (
            <RawText text={parsed.markdown} refId={id} />
          ) : (
            <Md>{showPlaceholders(parsed.markdown, id)}</Md>
          )}
        </div>
      </div>
    </div>
  );
}
