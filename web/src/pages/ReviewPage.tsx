import { useEffect, useState } from "react";
import { api, type Mastery } from "../api";
import ConceptStudy from "../components/ConceptStudy";
import { MasteryBadge } from "../components/ui";

export default function ReviewPage() {
  const [due, setDue] = useState<{ key: string; name: string; mastery: Mastery }[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    api.review().then((d) => {
      setDue(d);
      setCurrent(d[0]?.key ?? null);
    });
  }, []);

  if (!due) return null;
  return (
    <div className="page two-col">
      <aside className="side-col left">
        <h4>Due for review ({due.length})</h4>
        <p className="muted small">
          Recall beats rereading. Explain each concept from memory. Correct answers push the next review further out.
        </p>
        {due.map((c) => (
          <button key={c.key} className={`path-item ${current === c.key ? "active" : ""}`} onClick={() => setCurrent(c.key)}>
            <span>{c.name}</span>
            <MasteryBadge mastery={c.mastery} />
          </button>
        ))}
      </aside>
      <div className="main-col">
        {current ? (
          <ConceptStudy key={current} conceptKey={current} mode="review" />
        ) : (
          <p className="muted">Nothing is due. Concepts enter the review queue after you explain them once.</p>
        )}
      </div>
    </div>
  );
}
