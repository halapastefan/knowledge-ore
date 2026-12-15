import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  api,
  evidenceUrl,
  figureUrl,
  type ConceptDetail,
  type Evidence,
  type Grade,
  type Lesson,
  type LessonFigure,
  type PaperPart,
  type Readiness,
} from "../api";
import { TermExclude } from "./terms";
import { ConceptChip, ErrorBox, LevelBadge, List, MasteryBadge, Md, Spinner, TrackingLine } from "./ui";

/** Citation lists: [cN] markers point to the general part's sources, [pN] markers to the paper part's. */
interface Cites {
  general?: Evidence[];
  paper?: Evidence[];
}

/** Turn "[cN]" and "[pN]" markers into links to their source list; an unverified quote gets a "?". */
function cite(text: string, ev: Cites, paperAnchor = "pcite"): string {
  return text.replace(/\[([cp])(\d+)\]/g, (_, kind: string, n: string) => {
    const list = kind === "p" ? ev.paper : ev.general;
    const e = list?.find((x) => x.n === Number(n));
    const label = `${kind === "p" ? "P" : ""}${n}${e?.verified ? "" : "?"}`;
    return `[[${label}]](#${kind === "p" ? paperAnchor : "cite"}-${n})`;
  });
}

/** Where the facts in one part of the lesson come from, judged only by its verified citations. */
function Origin({ texts, ev }: { texts: string[]; ev: Cites }) {
  if (!ev.general && !ev.paper) return null;
  const cited = (kind: "c" | "p") =>
    new Set(texts.flatMap((t) => [...t.matchAll(new RegExp(`\\[${kind}(\\d+)\\]`, "g"))].map((m) => Number(m[1]))));
  const c = cited("c");
  const p = cited("p");
  const verified = [
    ...(ev.general ?? []).filter((e) => c.has(e.n) && e.verified),
    ...(ev.paper ?? []).filter((e) => p.has(e.n) && e.verified),
  ];
  const kinds = new Set(verified.map((e) => e.kind));
  const label =
    kinds.has("paper") && kinds.has("reference")
      ? "Paper + reference"
      : kinds.has("paper")
        ? "From the paper"
        : kinds.has("reference")
          ? "From a reference"
          : "Model knowledge, not checked";
  return <span className={`origin ${kinds.size ? "checked" : "unchecked"}`}>{label}</span>;
}

/** Figures from the reference pages that the lesson cites: words and a picture together. */
function Figures({ figures }: { figures: LessonFigure[] | undefined }) {
  if (!figures?.length) return null;
  return (
    <section className="lesson-figures">
      <h4>
        Figures from your references{" "}
        <span className="muted small">on the cited pages</span>
      </h4>
      {figures.map((f) => (
        <figure key={`${f.refId}/${f.file}`}>
          <a href={figureUrl(f.refId, f.file)} target="_blank" rel="noreferrer">
            <img src={figureUrl(f.refId, f.file)} alt={f.label || "Figure"} loading="lazy" />
          </a>
          <figcaption className="small">
            {f.caption ? <Md>{f.caption}</Md> : <span className="muted">{f.label || "Picture"} (no caption)</span>}
            <span className="muted">
              {f.refTitle}, p. {f.page} · cited in{" "}
              {f.cites.map((n, i) => (
                <span key={n}>
                  {i > 0 && ", "}
                  <a href={`#cite-${n}`}>[{n}]</a>
                </span>
              ))}{" "}
              ·{" "}
              <a href={evidenceUrl({ kind: "reference", docId: f.refId, page: f.page }) ?? "#"} target="_blank" rel="noreferrer">
                Open the page
              </a>
            </span>
          </figcaption>
        </figure>
      ))}
    </section>
  );
}

function Sources({ evidence, anchor, label }: { evidence: Evidence[] | undefined; anchor: string; label: string }) {
  const ev = evidence ?? [];
  if (!ev.length) return null;
  const ok = ev.filter((e) => e.verified).length;
  return (
    <section className="sources">
      <h4>
        {label}{" "}
        <span className="muted small">
          {ok} of {ev.length} quotes found in the source
        </span>
      </h4>
      <ol>
        {[...ev]
          .sort((a, b) => a.n - b.n)
          .map((e) => {
            const url = evidenceUrl(e);
            return (
              <li key={e.n} id={`${anchor}-${e.n}`} value={e.n} className={e.verified ? "ok" : "bad"}>
                <span className="src-head">
                  <span className={`badge ${e.verified ? "verified" : "unverified"}`}>
                    {e.verified ? "Verified" : "Not found"}
                  </span>{" "}
                  {e.kind === "unknown" ? `Unknown source "${e.source}"` : e.title}
                  {e.page && <>, p. {e.page}</>}
                  {url && (
                    <>
                      {" "}
                      <a href={url} target="_blank" rel="noreferrer">
                        Open
                      </a>
                    </>
                  )}
                </span>
                <q>{e.quote}</q>
              </li>
            );
          })}
      </ol>
      {ok < ev.length && (
        <p className="small muted">
          A quote that is "Not found" does not occur in the cited source. Treat the statement before it with care.
        </p>
      )}
    </section>
  );
}

/**
 * Hard lock on "In this paper": with too many unknown concepts, the paper part is mostly
 * explanations of other terms. It opens when the learner understands enough of them.
 */
function PaperLock({ readiness, paperTitle, exists }: { readiness: Readiness; paperTitle?: string; exists: boolean }) {
  const pct = Math.round(readiness.share * 100);
  const need = Math.max(0, Math.ceil(readiness.threshold * readiness.total) - readiness.known);
  const missing = readiness.required.filter((r) => r.mastery !== "understood" && r.mastery !== "mastered");
  return (
    <div className="paper-lock">
      <h3>
        <span className="lock-icon" aria-hidden>
          🔒
        </span>{" "}
        In this paper: not ready yet
      </h3>
      {paperTitle && <p className="small muted">{paperTitle}</p>}
      <p>
        The role of this concept in the paper uses {readiness.total} other concepts. You understand {readiness.known} of
        them ({pct}%). This part opens at {Math.round(readiness.threshold * 100)}%: study {need} more.
        {exists ? " The part is already written; it stays hidden until then." : ""}
      </p>
      <div className="lock-bar" title={`${pct}% of ${Math.round(readiness.threshold * 100)}%`}>
        <div style={{ width: `${Math.min(100, pct)}%` }} />
        <span style={{ left: `${readiness.threshold * 100}%` }} />
      </div>
      <h4>Study these first</h4>
      <div className="chips">
        {missing.map((r) => (
          <ConceptChip key={r.key} k={r.key} name={r.later ? `${r.name} · later` : r.name} mastery={r.mastery} />
        ))}
      </div>
      <p className="small muted">
        A concept counts when it is "Understood" or "Mastered": from an explain-back grade of "Solid" or better, or
        from your own rating in Diagnose. "Familiar" does not count.
      </p>
    </div>
  );
}

/**
 * The core learning loop for one concept:
 *   1. predict (generation effect) -> 2. layered lesson -> 3. explain back (Feynman) -> 4. feedback + follow-up.
 * In review mode the lesson stays hidden until the learner tries to recall the idea first.
 */
export default function ConceptStudy({
  conceptKey,
  sourceId,
  mode = "learn",
  onChange,
}: {
  conceptKey: string;
  sourceId?: string;
  mode?: "learn" | "review";
  onChange?: () => void;
}) {
  const [detail, setDetail] = useState<ConceptDetail | null>(null);
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [paperPart, setPaperPart] = useState<PaperPart | null>(null);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [partExists, setPartExists] = useState(false);
  const [stage, setStage] = useState<"start" | "prime" | "intuition" | "deep">("start");
  const [guess, setGuess] = useState("");
  const [prompt, setPrompt] = useState("");
  const [answer, setAnswer] = useState("");
  const [grade, setGrade] = useState<Grade | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDetail(null);
    setGrade(null);
    setAnswer("");
    setGuess("");
    setError(null);
    api
      .concept(conceptKey, sourceId)
      .then((d) => {
        setDetail(d);
        setLesson(d.concept.lesson);
        setPaperPart(d.paperPart);
        setReadiness(d.readiness);
        setPartExists(!!d.paperPartExists);
        setStage(d.concept.lesson ? "deep" : "start");
        setPrompt(
          mode === "learn" && d.concept.lesson
            ? d.concept.lesson.checkQuestion
            : `Explain "${d.concept.name}" in your own words, as if to a colleague: what it is, why it matters, and one example.`,
        );
      })
      .catch((e) => setError(e.message));
  }, [conceptKey, mode, sourceId]);

  async function run<T>(label: string, fn: () => Promise<T>) {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function startLesson() {
    const r = await run("Preparing a lesson for you…", () => api.lesson(conceptKey, sourceId));
    if (r) {
      setLesson(r.lesson);
      setPaperPart(r.paperPart);
      setReadiness(r.readiness);
      setPartExists(!!r.paperPartExists);
      setStage("prime");
      setPrompt(r.lesson.checkQuestion);
      onChange?.();
    }
  }

  /** Keep the general lesson; add (or redo) only the part for the current paper. */
  async function makePaperPart() {
    const r = await run("Reading the paper for this concept…", () => api.lesson(conceptKey, sourceId, "paper"));
    if (r) {
      setPaperPart(r.paperPart);
      setReadiness(r.readiness);
      setPartExists(!!r.paperPartExists);
      onChange?.();
    }
  }

  async function submitExplanation() {
    const g = await run("Checking your explanation…", () => api.explain(conceptKey, prompt, answer, mode === "learn" ? sourceId : undefined));
    if (g) {
      setGrade(g);
      onChange?.();
      api.concept(conceptKey, sourceId).then(setDetail);
    }
  }

  if (!detail) return error ? <ErrorBox error={error} /> : <Spinner label="Loading…" />;
  const c = detail.concept;
  const showLesson = lesson && (mode === "learn" || grade);
  const ev: Cites = { general: lesson?.evidence, paper: paperPart?.evidence };
  const paperTitle = detail.sources.find((s) => s.id === sourceId)?.title;

  return (
    <TermExclude.Provider value={conceptKey}>
    <div className="study">
      <div className="study-head">
        <h2>{c.name}</h2>
        <MasteryBadge mastery={c.mastery} selfRated={c.selfRated} />
      </div>
      {mode === "learn" && <p className="definition">{c.definition}</p>}

      {/* 1. Lesson, with a prediction step first */}
      {mode === "learn" && stage === "start" && (
        <div className="card soft">
          <p>
            You have no lesson for this concept yet. The lesson uses your background and the concepts you already
            know.
          </p>
          <button className="primary" onClick={startLesson} disabled={!!busy}>
            Start lesson
          </button>
        </div>
      )}

      {showLesson && stage === "prime" && (
        <div className="card prime">
          <h4>First, predict</h4>
          <p>{lesson.primingQuestion}</p>
          <textarea
            rows={3}
            value={guess}
            onChange={(e) => setGuess(e.target.value)}
            placeholder="Write your best guess. A wrong guess is fine: it prepares your memory for the answer."
          />
          <button className="primary" onClick={() => setStage("intuition")}>
            {guess.trim() ? "Compare with the lesson" : "Skip and show the lesson"}
          </button>
        </div>
      )}

      {showLesson && (stage === "intuition" || stage === "deep") && (
        <div className="lesson">
          {guess.trim() && (
            <div className="your-guess">
              <span>Your guess:</span> {guess}
            </div>
          )}
          {!lesson.grounded && mode === "learn" && (
            <div className="card warn-card small">
              This lesson is from before source checking. Its facts come from the model's memory.{" "}
              <button className="link" onClick={startLesson} disabled={!!busy}>
                Regenerate with sources
              </button>
            </div>
          )}
          <section>
            <h4>The idea</h4>
            <Md>{cite(lesson.intuition, ev)}</Md>
          </section>
          <section>
            <h4>Analogy</h4>
            <Md>{cite(lesson.analogy, ev)}</Md>
          </section>
          {stage === "intuition" ? (
            <button onClick={() => setStage("deep")}>Go deeper: precise version and example</button>
          ) : (
            <>
              <section>
                <h4>
                  Precisely <Origin texts={[lesson.precise]} ev={ev} />
                </h4>
                <Md>{cite(lesson.precise, ev)}</Md>
              </section>
              <section>
                <h4>
                  Example <Origin texts={[lesson.example]} ev={ev} />
                </h4>
                <Md>{cite(lesson.example, ev)}</Md>
              </section>
              <Figures figures={lesson.figures} />
              <List title="Common misconceptions" items={lesson.misconceptions.map((m) => cite(m, ev))} tone="warn" />
              <Sources evidence={lesson.evidence} anchor="cite" label="Sources" />
              {lesson.grounded && lesson.referencesSearched === 0 && (
                <p className="small muted">
                  No reference in your library covers this concept, so the general parts come from the model.{" "}
                  <Link to="/references">Add a textbook or notes</Link>.
                </p>
              )}

              {/* The part for the paper that the learner reads now */}
              {mode === "learn" && sourceId && paperPart && (
                <div className="paper-part">
                  <h3>
                    In this paper <Origin texts={[paperPart.inThisPaper, paperPart.paperExample]} ev={ev} />
                  </h3>
                  {paperTitle && <p className="small muted">{paperTitle}</p>}
                  {readiness &&
                    paperPart.grounded &&
                    readiness.share - (paperPart.readinessAtWrite ?? 0) >= 0.15 && (
                      <div className="card soft small">
                        You know more of this paper's concepts now than when the app wrote this part.{" "}
                        <button className="link" onClick={makePaperPart} disabled={!!busy}>
                          Rewrite it for what you know now
                        </button>
                      </div>
                    )}
                  {!paperPart.grounded && (
                    <div className="card warn-card small">
                      This part is from before source checking. It can contain details from the model's memory.{" "}
                      <button className="link" onClick={makePaperPart} disabled={!!busy}>
                        Redo it from the paper
                      </button>
                    </div>
                  )}
                  <Md>{cite(paperPart.inThisPaper, ev)}</Md>
                  {paperPart.paperExample && (
                    <section>
                      <h4>Example in the paper's notation</h4>
                      <Md>{cite(paperPart.paperExample, ev)}</Md>
                    </section>
                  )}
                  <Sources evidence={paperPart.evidence} anchor="pcite" label="Sources in the paper" />
                </div>
              )}
              {mode === "learn" && sourceId && readiness && !readiness.ready && (
                <PaperLock readiness={readiness} paperTitle={paperTitle} exists={partExists} />
              )}
              {mode === "learn" && sourceId && !paperPart && readiness?.ready !== false && (
                <div className="card soft paper-part-missing">
                  <p>
                    This lesson does not cover the paper{paperTitle ? <> "{paperTitle}"</> : ""} yet. The app can read the
                    paper and explain the role of the concept in it. The general lesson above stays the same.
                  </p>
                  <button className="primary" onClick={makePaperPart} disabled={!!busy}>
                    Explain its role in this paper
                  </button>
                </div>
              )}
              {mode === "learn" && (
                <button className="link" onClick={startLesson} disabled={!!busy}>
                  Regenerate lesson
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* 2. Explain back */}
      {(mode === "review" || stage === "deep") && (
        <div className="card explain">
          <h4>{mode === "review" ? "Recall from memory" : "Explain it back"}</h4>
          <p className="prompt">{prompt}</p>
          <textarea
            rows={6}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder="Use your own words. Do not look at the lesson. Gaps that show up here are the point."
          />
          <div className="row">
            <button className="primary" onClick={submitExplanation} disabled={!!busy || !answer.trim()}>
              Check my explanation
            </button>
          </div>
        </div>
      )}

      {busy && <Spinner label={busy} />}
      <ErrorBox error={error} />

      {grade && (
        <div className="card feedback">
          <div className="row between">
            <h4>Feedback</h4>
            <LevelBadge level={grade.level} />
          </div>
          {grade.tracking && <TrackingLine t={grade.tracking} />}
          <Md>{grade.whatIsRight}</Md>
          <List title="Gaps" items={grade.gaps.map((g) => cite(g, { paper: grade.evidence }, "gcite"))} tone="warn" />
          <List
            title="Misconceptions"
            items={grade.misconceptions.map((m) => cite(m, { paper: grade.evidence }, "gcite"))}
            tone="bad"
          />
          {grade.paperCheck?.trim() && (
            <section className="paper-check">
              <h4>
                Checked against the paper <Origin texts={[grade.paperCheck]} ev={{ paper: grade.evidence }} />
              </h4>
              <Md>{cite(grade.paperCheck, { paper: grade.evidence }, "gcite")}</Md>
              <Sources evidence={grade.evidence} anchor="gcite" label="Sources in the paper" />
            </section>
          )}
          <details>
            <summary>Show a model answer</summary>
            <Md>{grade.modelAnswer}</Md>
          </details>
          <div className="followup">
            <h4>Next step</h4>
            <Md>{cite(grade.followUp, { paper: grade.evidence }, "gcite")}</Md>
            <button
              onClick={() => {
                setPrompt(grade.followUp);
                setAnswer("");
                setGrade(null);
              }}
            >
              Answer this question
            </button>
          </div>
        </div>
      )}
    </div>
    </TermExclude.Provider>
  );
}
