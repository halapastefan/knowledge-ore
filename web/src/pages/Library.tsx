import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, type SourceListItem } from "../api";
import { ErrorBox } from "../components/ui";

export default function Library() {
  const [sources, setSources] = useState<SourceListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [hasProfile, setHasProfile] = useState(true);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(() => api.sources().then(setSources).catch((e) => setError(e.message)), []);

  useEffect(() => {
    load();
    api.profile().then((p) => setHasProfile(!!p.background.trim())).catch(() => {});
  }, [load]);

  // Poll while a paper is being mapped.
  useEffect(() => {
    if (!sources?.some((s) => s.status === "processing")) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [sources, load]);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    setError(null);
    try {
      for (const f of Array.from(files)) await api.upload(f);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="page">
      {!hasProfile && (
        <div className="card soft">
          Tell the app what you already know. <Link to="/profile">Set your background</Link> so that lessons use
          analogies from your field.
        </div>
      )}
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
        <strong>{uploading ? "Uploading…" : "Drop a paper (PDF) here"}</strong>
        <span>or click to choose a file. The app maps its concepts and builds your learning path.</span>
      </div>
      <ErrorBox error={error} />

      <h2>Your papers</h2>
      {sources?.length === 0 && <p className="muted">No papers yet.</p>}
      <div className="grid">
        {sources?.map((s) => (
          <Link key={s.id} to={`/source/${s.id}`} className="card source-card">
            <div className="row between">
              <span className="muted small">{[s.field, s.year].filter(Boolean).join(" · ")}</span>
              {s.status !== "ready" && <span className={`badge s-${s.status}`}>{s.status === "processing" ? "Mapping…" : "Failed"}</span>}
            </div>
            <h3>{s.title}</h3>
            {s.tldr && <p className="small">{s.tldr.replace(/[*_`#]/g, "")}</p>}
            {s.status === "failed" && <p className="small error-text">{s.error}</p>}
            {s.status === "ready" && (
              <div className="progress" title={`${s.understood} of ${s.total} concepts understood`}>
                <div style={{ width: `${s.total ? (100 * s.understood) / s.total : 0}%` }} />
                <span>
                  {s.understood}/{s.total} concepts
                </span>
              </div>
            )}
          </Link>
        ))}
      </div>
    </div>
  );
}
