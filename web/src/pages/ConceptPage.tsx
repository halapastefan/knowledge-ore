import { useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, clock, type ConceptDetail } from "../api";
import ConceptStudy from "../components/ConceptStudy";
import { ConceptChip, LevelBadge } from "../components/ui";

export default function ConceptPage() {
  const { key = "" } = useParams();
  const [detail, setDetail] = useState<ConceptDetail | null>(null);
  const [params, setParams] = useSearchParams();
  const reload = useCallback(() => api.concept(key).then(setDetail).catch(() => {}), [key]);
  useEffect(() => {
    reload();
  }, [reload]);

  // The paper whose part of the lesson is shown: from the URL, else the paper the lesson was made for.
  const paperId =
    (detail?.sources.some((s) => s.id === params.get("paper")) && params.get("paper")) ||
    detail?.concept.lessonSource ||
    detail?.sources[0]?.id;

  return (
    <div className="page two-col">
      <div className="main-col">
        {detail && detail.sources.length > 1 && (
          <label className="paper-select small">
            Study it for the paper{" "}
            <select value={paperId ?? ""} onChange={(e) => setParams({ paper: e.target.value }, { replace: true })}>
              {detail.sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                  {s.hasPaperPart ? "" : " (no paper part yet)"}
                </option>
              ))}
            </select>
          </label>
        )}
        {detail && <ConceptStudy conceptKey={key} sourceId={paperId} onChange={reload} />}
      </div>
      {detail && (
        <aside className="side-col">
          <Links title="Builds on" items={detail.prerequisites} />
          <Links title="Leads to" items={detail.dependents} />
          <Links title="Related" items={detail.related} />
          {detail.sources.length > 0 && (
            <div className="side-block">
              <h4>Appears in</h4>
              {detail.sources.map((s) => (
                <div key={s.id}>
                  <Link to={`/source/${s.id}`}>{s.title}</Link> <span className="muted small">({s.importance})</span>
                  {s.hasPaperPart && <span className="muted small"> · has a paper part</span>}
                </div>
              ))}
            </div>
          )}
          {detail.lectures?.length > 0 && (
            <div className="side-block">
              <h4>In lectures</h4>
              {detail.lectures.map((l) => (
                <div key={l.id}>
                  <Link to={`/lecture/${l.id}${l.t !== null ? `?t=${l.t}` : ""}`}>{l.title}</Link>{" "}
                  <span className="muted small">
                    ({l.importance}
                    {l.t !== null ? ` · at ${clock(l.t)}` : ""})
                  </span>
                </div>
              ))}
            </div>
          )}
          {detail.attempts.length > 0 && (
            <div className="side-block">
              <h4>Your explanations</h4>
              {detail.attempts.map((a) => (
                <details key={a.id} className="attempt">
                  <summary>
                    <LevelBadge level={a.grade.level} />{" "}
                    <span className="muted small">{new Date(a.createdAt).toLocaleDateString()}</span>
                  </summary>
                  <p className="small muted">{a.prompt}</p>
                  <p className="small">{a.text}</p>
                </details>
              ))}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

function Links({ title, items }: { title: string; items: ConceptDetail["prerequisites"] }) {
  if (!items.length) return null;
  return (
    <div className="side-block">
      <h4>{title}</h4>
      <div className="chips">
        {items.map((c) => (
          <ConceptChip key={c.key} k={c.key} name={c.type ? `${c.name} (${c.type.replace("_", " ")})` : c.name} mastery={c.mastery} />
        ))}
      </div>
    </div>
  );
}
