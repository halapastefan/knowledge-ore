import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type AttemptLogRow, type ProgressRow } from "../api";
import { LevelBadge, MasteryBadge, pct, whenDue } from "../components/ui";

const MASTERY_BAR = 0.9;

/** P now (after decay) as a bar; the pale part is P at the last answer, the line is the mastery bar. */
function PBar({ row }: { row: ProgressRow }) {
  return (
    <span className="pbar" title={`Now ${pct(row.pNow)} · at the last answer ${pct(row.p)}`}>
      <i className="ghost" style={{ width: pct(row.p) }} />
      <i className={row.pNow >= MASTERY_BAR ? "now" : ""} style={{ width: pct(row.pNow) }} />
      <b style={{ left: pct(MASTERY_BAR) }} />
    </span>
  );
}

function AttemptLog({ conceptKey }: { conceptKey: string }) {
  const [rows, setRows] = useState<AttemptLogRow[] | null>(null);
  useEffect(() => {
    api.attemptLog(conceptKey).then(setRows);
  }, [conceptKey]);
  if (!rows) return null;
  return (
    <div className="attempt-log">
      {rows.map((r) => (
        <div key={r.id}>
          <span className="muted">{new Date(r.at).toLocaleString()}</span>
          {r.kind === "rating" ? (
            <span>Self-rated: {r.mastery}</span>
          ) : (
            <>
              {r.level && <LevelBadge level={r.level} />}
              <span>{r.review ? "review" : "answer"}</span>
            </>
          )}
          {r.pAfter != null && <span className="muted">knowledge after: {pct(r.pAfter)}</span>}
        </div>
      ))}
    </div>
  );
}

export default function ProgressPage() {
  const [rows, setRows] = useState<ProgressRow[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    api.progress().then(setRows);
  }, []);

  if (!rows) return null;
  const now = Date.now();
  const mastered = rows.filter((r) => r.mastery === "mastered" && !r.selfRated).length;
  const due = rows.filter((r) => r.dueAt && Date.parse(r.dueAt) <= now).length;
  const sorted = [...rows].sort(
    (a, b) => (a.dueAt ? Date.parse(a.dueAt) : Infinity) - (b.dueAt ? Date.parse(b.dueAt) : Infinity) || a.name.localeCompare(b.name),
  );

  return (
    <div className="page">
      <h2>Progress</h2>
      <p className="muted small">
        The app updates its belief about each concept after every graded answer (Bayes' rule). Belief fades toward the prior
        when you do not use a concept, and a mastered concept returns for review when its predicted recall falls under 85%.
        Self-ratings set a starting belief only; answers are evidence.
      </p>
      <div className="stat-row">
        <div className="stat"><strong>{rows.length}</strong><span className="muted small">tracked concepts</span></div>
        <div className="stat"><strong>{mastered}</strong><span className="muted small">mastered</span></div>
        <div className="stat"><strong>{due}</strong><span className="muted small">due now</span></div>
      </div>
      {rows.length === 0 ? (
        <p className="muted">Nothing is tracked yet. Explain a concept in your own words, or rate your concepts in Diagnose.</p>
      ) : (
        <table className="progress-table">
          <thead>
            <tr>
              <th>Concept</th>
              <th>Level</th>
              <th>Knowledge now</th>
              <th>Answers</th>
              <th>Recall</th>
              <th>Stability</th>
              <th>Next</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <Fragment key={r.key}>
                <tr className="expandable" onClick={() => setOpen(open === r.key ? null : r.key)}>
                  <td>
                    <Link to={`/concept/${encodeURIComponent(r.key)}`} onClick={(e) => e.stopPropagation()}>
                      {r.name}
                    </Link>
                  </td>
                  <td><MasteryBadge mastery={r.mastery} selfRated={r.selfRated} /></td>
                  <td className="num"><PBar row={r} /> {pct(r.pNow)}</td>
                  <td className="num">{r.attempts}</td>
                  <td className="num">{r.recall != null ? pct(r.recall) : "–"}</td>
                  <td className="num">{r.stability != null ? `${r.stability.toFixed(1).replace(/\.0$/, "")} days` : "–"}</td>
                  <td className="num">
                    {whenDue(r.dueAt)}
                    {r.dueKind === "practice" && <span className="muted small"> · practice</span>}
                  </td>
                </tr>
                {open === r.key && (
                  <tr>
                    <td colSpan={7}><AttemptLog conceptKey={r.key} /></td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
