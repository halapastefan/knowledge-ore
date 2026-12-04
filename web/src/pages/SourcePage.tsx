import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router-dom";
import { api, type Critique, type Mastery, type SourceConcept, type SourceDetail } from "../api";
import ConceptStudy from "../components/ConceptStudy";
import PaperText from "../components/PaperText";
import { ConceptChip, ErrorBox, LevelBadge, List, MasteryBadge, Md, Spinner } from "../components/ui";

const STEPS = [
  { id: "map", label: "1 · Map", hint: "See the shape of the paper" },
  { id: "diagnose", label: "2 · Diagnose", hint: "Mark what you already know" },
  { id: "learn", label: "3 · Learn", hint: "Fill the gaps, in order" },
  { id: "read", label: "4 · Read", hint: "Read with support" },
  { id: "consolidate", label: "5 · Consolidate", hint: "Summarise in your own words" },
];

export default function SourcePage() {
  const params = useParams();
  const id = params.id!;
  const step = params["*"] || "map";
  const [data, setData] = useState<SourceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  const load = useCallback(() => api.source(id).then(setData).catch((e) => setError(e.message)), [id]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (data?.source.status !== "processing") return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [data, load]);

  if (error) return <ErrorBox error={error} />;
  if (!data) return <Spinner label="Loading…" />;
  const s = data.source;

  if (s.status === "processing")
    return (
      <div className="page narrow">
        <h1>{s.title}</h1>
        <Spinner label="The app parses the paper and maps its concepts. This takes one to three minutes…" />
      </div>
    );
  if (s.status === "failed")
    return (
      <div className="page narrow">
        <h1>{s.title}</h1>
        <ErrorBox error={s.error ?? "Mapping failed."} />
        <div className="row">
          <button className="primary" onClick={() => api.retry(id).then(load)}>
            Try again
          </button>
          <DeleteButton id={id} onDone={() => navigate("/")} />
        </div>
      </div>
    );

  return (
    <div className="page">
      <div className="source-head">
        <div>
          <div className="muted small">{[s.field, s.year, s.authors?.slice(0, 3).join(", ")].filter(Boolean).join(" · ")}</div>
          <h1>{s.title}</h1>
        </div>
        <DeleteButton id={id} onDone={() => navigate("/")} />
      </div>
      <nav className="steps">
        {STEPS.map((st) => (
          <NavLink key={st.id} to={`/source/${id}/${st.id === "map" ? "" : st.id}`} end className={step === st.id ? "active" : ""}>
            <strong>{st.label}</strong>
            <span>{st.hint}</span>
          </NavLink>
        ))}
      </nav>
      {step === "map" && <MapStep data={data} />}
      {step === "diagnose" && <DiagnoseStep data={data} onSaved={() => load().then(() => navigate(`/source/${id}/learn`))} />}
      {step === "learn" && <LearnStep data={data} reload={load} />}
      {step === "read" && <ReadStep data={data} />}
      {step === "consolidate" && <ConsolidateStep data={data} reload={load} />}
    </div>
  );
}

function DeleteButton({ id, onDone }: { id: string; onDone: () => void }) {
  return (
    <button
      className="link danger"
      onClick={() => {
        if (confirm("Delete this paper? Concepts you worked on stay in your graph.")) api.deleteSource(id).then(onDone);
      }}
    >
      Delete paper
    </button>
  );
}

function useConceptIndex(data: SourceDetail) {
  return useMemo(() => new Map(data.concepts.map((c) => [c.key, c])), [data]);
}

// ---------- 1. Map ----------

function MapStep({ data }: { data: SourceDetail }) {
  const s = data.source;
  const byKey = useConceptIndex(data);
  const groups: [string, SourceConcept["importance"]][] = [
    ["Assumed background", "background"],
    ["Supporting ideas", "supporting"],
    ["The paper's own ideas", "core"],
  ];
  return (
    <div className="two-col">
      <div className="main-col">
        <div className="card tldr">
          <Md>{s.tldr}</Md>
        </div>
        <div className="facts">
          <div>
            <h4>Problem</h4>
            <Md>{s.problem}</Md>
          </div>
          <div>
            <h4>Contribution</h4>
            <Md>{s.contribution}</Md>
          </div>
          <div>
            <h4>Why it matters</h4>
            <Md>{s.whyItMatters}</Md>
          </div>
        </div>
        <h3>Main claims</h3>
        {data.claims.map((c) => (
          <div key={c.id} className="card claim">
            <div className="row between">
              <strong>{c.text}</strong>
              <span className={`badge st-${c.strength}`}>{c.strength} evidence</span>
            </div>
            <p className="small muted">{c.evidence}</p>
            <div className="chips">
              {c.concepts.map((k) => {
                const con = byKey.get(k);
                return con ? <ConceptChip key={k} k={k} name={con.name} mastery={con.mastery} /> : null;
              })}
            </div>
          </div>
        ))}
        <h3>Structure</h3>
        <ol className="outline">
          {data.sections.map((sec) => (
            <li key={sec.id}>
              <strong>{sec.title}</strong> <span className="muted small">p. {sec.pages}</span>
              <div className="small">{sec.gist}</div>
            </li>
          ))}
        </ol>
      </div>
      <aside className="side-col">
        {groups.map(([title, imp]) => {
          const items = data.concepts.filter((c) => c.importance === imp);
          return items.length ? (
            <div key={imp} className="side-block">
              <h4>{title}</h4>
              <div className="chips">
                {items.map((c) => (
                  <ConceptChip key={c.key} k={c.key} name={c.name} mastery={c.mastery} />
                ))}
              </div>
            </div>
          ) : null;
        })}
        <Link className="button primary" to={`/source/${s.id}/diagnose`}>
          Next: check what you know
        </Link>
      </aside>
    </div>
  );
}

// ---------- 2. Diagnose ----------

const RATINGS: { mastery: Mastery; label: string }[] = [
  { mastery: "unknown", label: "New to me" },
  { mastery: "familiar", label: "Heard of it" },
  { mastery: "understood", label: "I can explain it" },
];

function DiagnoseStep({ data, onSaved }: { data: SourceDetail; onSaved: () => void }) {
  const byKey = useConceptIndex(data);
  const [ratings, setRatings] = useState<Record<string, Mastery>>(() =>
    Object.fromEntries(data.concepts.map((c) => [c.key, c.mastery === "mastered" ? "understood" : c.mastery])),
  );
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="page narrow">
      <p className="muted">
        Rate each concept honestly. This finds your knowledge frontier: the app teaches only what you lack. A claim of
        “I can explain it” gets checked later, when you explain it back.
      </p>
      <div className="diagnose">
        {data.path.map((k) => {
          const c = byKey.get(k)!;
          return (
            <div key={k} className="diag-row">
              <div>
                <strong>{c.name}</strong> <span className="muted small">{c.importance}</span>
                <div className="small muted">{c.definition}</div>
              </div>
              <div className="seg">
                {RATINGS.map((r) => (
                  <button
                    key={r.mastery}
                    className={ratings[k] === r.mastery ? "on" : ""}
                    onClick={() => setRatings({ ...ratings, [k]: r.mastery })}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <ErrorBox error={error} />
      <button
        className="primary"
        onClick={() =>
          api
            .setMastery(
              data.source.id,
              Object.entries(ratings)
                .filter(([k, m]) => byKey.get(k)?.mastery !== m && !(byKey.get(k)?.mastery === "mastered" && m === "understood"))
                .map(([key, mastery]) => ({ key, mastery })),
            )
            .then(onSaved)
            .catch((e) => setError(e.message))
        }
      >
        Save and build my learning path
      </button>
    </div>
  );
}

// ---------- 3. Learn ----------

function LearnStep({ data, reload }: { data: SourceDetail; reload: () => void }) {
  const byKey = useConceptIndex(data);
  const gaps = data.path.filter((k) => {
    const m = byKey.get(k)!.mastery;
    return m === "unknown" || m === "familiar";
  });
  const [current, setCurrent] = useState<string | null>(gaps[0] ?? null);
  const [showAll, setShowAll] = useState(false);
  const list = showAll ? data.path : gaps;

  return (
    <div className="two-col">
      <aside className="side-col left">
        <h4>Your learning path</h4>
        <p className="muted small">
          Ordered so that each concept comes after the concepts it builds on. {gaps.length} of {data.path.length} left.
        </p>
        {list.map((k, i) => {
          const c = byKey.get(k)!;
          const blocked = c.prerequisites.some((p) => {
            const pm = byKey.get(p)?.mastery;
            return pm === "unknown" || pm === "familiar";
          });
          return (
            <button key={k} className={`path-item ${current === k ? "active" : ""}`} onClick={() => setCurrent(k)}>
              <span>
                <span className="muted small">{i + 1}.</span> {c.name}
                {blocked && <span className="muted small" title="A prerequisite is not understood yet"> ⚠</span>}
              </span>
              <MasteryBadge mastery={c.mastery} />
            </button>
          );
        })}
        <button className="link" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show only gaps" : "Show all concepts"}
        </button>
        {gaps.length === 0 && (
          <div className="card soft small">
            You have no gaps left. <Link to={`/source/${data.source.id}/read`}>Read the paper</Link>.
          </div>
        )}
      </aside>
      <div className="main-col">
        {current ? (
          <ConceptStudy key={current} conceptKey={current} sourceId={data.source.id} onChange={reload} />
        ) : (
          <p className="muted">Select a concept.</p>
        )}
      </div>
    </div>
  );
}

// ---------- 4. Read ----------

function ReadStep({ data }: { data: SourceDetail }) {
  const id = data.source.id;
  const [sectionId, setSectionId] = useState(data.sections[0]?.id);
  const section = data.sections.find((s) => s.id === sectionId);
  const [prediction, setPrediction] = useState("");
  const [explanation, setExplanation] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chat, setChat] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [question, setQuestion] = useState("");
  const page = section?.pages.match(/\d+/)?.[0] ?? "1";

  async function explain(level: "plain" | "precise") {
    if (!section) return;
    setBusy("Explaining this section…");
    setError(null);
    try {
      setExplanation((await api.explainSection(id, section.id, level, prediction)).text);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function ask() {
    const history = [...chat, { role: "user" as const, content: question }];
    setChat(history);
    setQuestion("");
    setBusy("Thinking…");
    setError(null);
    try {
      const { text } = await api.ask(id, history);
      setChat([...history, { role: "assistant", content: text }]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="read">
      <PaperText id={id} page={Number(page)} />
      <div className="read-panel">
        <select
          value={sectionId}
          onChange={(e) => {
            setSectionId(e.target.value);
            setExplanation(null);
            setPrediction("");
          }}
        >
          {data.sections.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title} (p. {s.pages})
            </option>
          ))}
        </select>
        {section && (
          <>
            <p className="small muted">{section.gist}</p>
            <div className="card prime">
              <h4>Read with a question</h4>
              <p>{section.guidingQuestion}</p>
              <textarea
                rows={3}
                value={prediction}
                onChange={(e) => setPrediction(e.target.value)}
                placeholder="Before you read: predict the answer. After you read: write the answer. Then ask for an explanation."
              />
              <div className="row">
                <button onClick={() => explain("plain")} disabled={!!busy}>
                  Explain in plain words
                </button>
                <button onClick={() => explain("precise")} disabled={!!busy}>
                  Explain precisely
                </button>
              </div>
            </div>
            {explanation && (
              <div className="card">
                <Md>{explanation}</Md>
              </div>
            )}
          </>
        )}
        <div className="chat">
          <h4>Ask the paper</h4>
          {chat.map((m, i) => (
            <div key={i} className={`msg ${m.role}`}>
              <Md>{m.content}</Md>
            </div>
          ))}
          <div className="row">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && question.trim() && !busy && ask()}
              placeholder="What does the paper mean by…?"
            />
            <button onClick={ask} disabled={!question.trim() || !!busy}>
              Ask
            </button>
          </div>
        </div>
        {busy && <Spinner label={busy} />}
        <ErrorBox error={error} />
      </div>
    </div>
  );
}

// ---------- 5. Consolidate ----------

function ConsolidateStep({ data, reload }: { data: SourceDetail; reload: () => void }) {
  const [summary, setSummary] = useState("");
  const [critique, setCritique] = useState<Critique | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const previous = data.notes.filter((n) => n.kind === "summary");

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      setCritique(await api.summary(data.source.id, summary));
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page narrow">
      <p className="muted">
        Close the paper. Write, from memory, what problem it solves, what it claims, how it supports the claim, and
        what its weak points are. The app compares your summary with the paper.
      </p>
      <textarea rows={10} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="In my own words, this paper…" />
      <button className="primary" onClick={submit} disabled={busy || !summary.trim()}>
        Compare with the paper
      </button>
      {busy && <Spinner label="Comparing your summary with the paper…" />}
      <ErrorBox error={error} />
      {critique && <CritiqueView critique={critique} />}
      {previous.length > 0 && (
        <>
          <h3>Earlier summaries</h3>
          {previous.map((n) => (
            <details key={n.id} className="card">
              <summary>{new Date(n.createdAt).toLocaleString()}</summary>
              <p>{n.text}</p>
              {n.critique && <CritiqueView critique={JSON.parse(n.critique)} />}
            </details>
          ))}
        </>
      )}
    </div>
  );
}

function CritiqueView({ critique }: { critique: Critique }) {
  return (
    <div className="card feedback">
      <div className="row between">
        <h4>Feedback</h4>
        <LevelBadge level={critique.level} />
      </div>
      <List title="Strengths" items={critique.strengths} tone="good" />
      <List title="Missing" items={critique.gaps} tone="warn" />
      <List title="Errors" items={critique.errors} tone="bad" />
      <div className="followup">
        <h4>Think critically</h4>
        <p>{critique.challenge}</p>
      </div>
    </div>
  );
}
