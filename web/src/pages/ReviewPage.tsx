import { useEffect, useState } from "react";
import { api, type Mastery } from "../api";
import ConceptStudy from "../components/ConceptStudy";
import { MasteryBadge } from "../components/ui";

export default function ReviewPage() {
  const [due, setDue] = useState<{ key: string; name: string; mastery: Mastery; kind?: "review" | "practice" | null; due?: boolean }[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    api.review(showAll).then((d) => {
      setDue(d);
      setCurrent((cur) => (cur && d.some((c) => c.key === cur) ? cur : d[0]?.key ?? null));
    });
  }, [showAll]);

  if (!due) return null;
  return (
    <div className="page two-col">
      <aside className="side-col left">
        <h4>{showAll ? "All concepts" : "Due for review"} ({due.length})</h4>
        <label className="muted small">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show all concepts, not only due ones
        </label>
        <p className="muted small">
          Recall beats rereading. Explain each concept from memory. A mastered concept comes back when its predicted recall
          falls under 85%; a correct review pushes the next one further out. A concept you have not mastered comes back for practice.
        </p>
        {due.map((c) => (
          <button key={c.key} className={`path-item ${current === c.key ? "active" : ""}`} onClick={() => setCurrent(c.key)}>
            <span>
              {c.name}
              {c.kind === "practice" && <span className="muted small"> · practice</span>}
              {showAll && !c.due && <span className="muted small"> · not due</span>}
            </span>
            <MasteryBadge mastery={c.mastery} />
          </button>
        ))}
      </aside>
      <div className="main-col">
        {current ? (
          <ConceptStudy key={current} conceptKey={current} mode="review" />
        ) : (
          <p className="muted">Nothing is due. Concepts enter this queue after you explain them once. See all of them on the Progress page.</p>
        )}
      </div>
    </div>
  );
}
