import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, type ChunkHit, type ReferenceItem } from "../api";
import { ErrorBox } from "../components/ui";

const PARSER_NAME = { mineru: "MinerU", docling: "Docling", unpdf: "plain text (unpdf)" } as const;

/** "Parsing with MinerU: 150 of 801 pages" while a parse runs. */
function progressText(p: ReferenceItem["progress"]) {
  if (!p?.parser) return "";
  return ` with ${PARSER_NAME[p.parser]}${p.total ? `: ${p.done} of ${p.total} pages` : ""}`;
}

/**
 * The reference library: textbooks, lecture notes and surveys. Lessons search it and cite it
 * for the general part of a concept, so less of the lesson depends on the model's memory.
 */
export default function ReferencesPage() {
  const [refs, setRefs] = useState<ReferenceItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ChunkHit[] | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(() => api.references().then(setRefs).catch((e) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);

  // Poll while a reference is being parsed.
  useEffect(() => {
    if (!refs?.some((r) => r.status === "processing" || r.parsing)) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [refs, load]);

  async function act(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    await act(async () => {
      for (const f of Array.from(files)) await api.uploadReference(f);
    });
    setUploading(false);
  }

  async function search(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    await act(async () => setHits(await api.searchReferences(query)));
  }

  return (
    <div className="page">
      <h2>References</h2>
      <p className="muted">
        Add textbooks, lecture notes or survey papers for the fields that you study. When you start a lesson, the app
        searches them and cites them. Each statement then shows where it comes from: the paper, a reference, or the
        model's own knowledge.
      </p>

      <div
        className={`dropzone ${drag ? "drag" : ""}`}
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          upload(e.dataTransfer.files);
        }}
      >
        <input ref={input} type="file" accept="application/pdf" multiple hidden onChange={(e) => upload(e.target.files)} />
        <strong>{uploading ? "Uploading…" : "Drop a reference (PDF) here"}</strong>
        <span>A long book can take many minutes to parse. You can keep working while it runs.</span>
      </div>
      <ErrorBox error={error} />

      {refs?.length === 0 && <p className="muted">No references yet.</p>}
      <div className="ref-list">
        {refs?.map((r) => (
          <div key={r.id} className="card ref-row">
            <div>
              <strong>{r.title}</strong>
              <div className="small muted">
                {r.status === "ready" &&
                  `${r.pages ?? "?"} pages · ${r.chunks} chunks${r.parser ? ` · parsed with ${PARSER_NAME[r.parser]}` : ""}`}
                {r.status === "processing" && `Parsing${progressText(r.progress)}…`}
                {r.status === "failed" && <span className="error-text">Failed: {r.error}</span>}
                {r.parsing && (
                  <div>
                    Parsing again{progressText(r.progress)}
                    {r.parseStartedAt && <> (since {new Date(r.parseStartedAt).toLocaleTimeString()})</>}… Lessons use
                    the current text until the new one is ready.
                  </div>
                )}
                {!r.parsing && r.parseError && (
                  <div className="error-text">The last new parse failed: {r.parseError}. The previous text is still in use.</div>
                )}
              </div>
            </div>
            <div className="row">
              {r.status === "ready" && (
                <>
                  <Link className="button primary" to={`/references/${r.id}`}>
                    View parsing
                  </Link>
                  <a className="button" href={`/api/references/${r.id}/pdf`} target="_blank" rel="noreferrer">
                    Open PDF
                  </a>
                </>
              )}
              <button
                onClick={() => {
                  const title = prompt("Title of this reference", r.title);
                  if (title?.trim()) act(() => api.renameReference(r.id, title));
                }}
              >
                Rename
              </button>
              {r.status !== "processing" && !r.parsing && (
                <button
                  onClick={() => {
                    if (
                      r.status === "failed" ||
                      confirm(
                        "Parse this PDF again? Lessons keep using the current text until the new parse succeeds. A long book can take more than 30 minutes.",
                      )
                    )
                      act(() => api.retryReference(r.id));
                  }}
                >
                  {r.status === "failed" ? "Retry" : "Parse again"}
                </button>
              )}
              <button
                onClick={() => {
                  if (confirm(`Remove "${r.title}" from your references?`)) act(() => api.deleteReference(r.id));
                }}
              >
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>

      {refs?.some((r) => r.status === "ready") && (
        <>
          <h3>Test the search</h3>
          <p className="small muted">Type a concept name. These are the excerpts that a lesson about it would get.</p>
          <form className="row" onSubmit={search}>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. residual connection" />
            <button className="primary" type="submit">
              Search
            </button>
          </form>
          {hits?.length === 0 && <p className="muted">No excerpt contains this name.</p>}
          {hits?.map((h) => (
            <div key={h.id} className="card hit">
              <div className="small muted">
                {h.refTitle} · {h.heading || "(no heading)"} · p. {h.pageStart}
                {h.pageEnd !== h.pageStart && `–${h.pageEnd}`} · score {h.score.toFixed(1)}
              </div>
              <p className="small">{h.preview}…</p>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
