import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { clock, courseApi, type CardJob, type Captions, type Cue, type LectureConcept, type LectureDetail, type LectureNote, type Mastery, type StudyCard, type VideoStatus } from "../api";
import CardReview from "../components/CardReview";
import { ConceptChip, ErrorBox, Md, Spinner } from "../components/ui";
import YouTubePlayer, { type PlayerHandle } from "../components/YouTubePlayer";
import ExternalPlayer from "../components/ExternalPlayer";
import LocalPlayer from "../components/LocalPlayer";

type Tab = "notes" | "concepts" | "transcript" | "questions" | "review";
const PAUSE_KEY = "ko.pauseWhileNoting";
const LOCAL_KEY = "ko.useLocalVideo";

export default function LecturePage() {
  const { id = "" } = useParams();
  const [search] = useSearchParams();
  const [data, setData] = useState<LectureDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [tab, setTab] = useState<Tab>("notes");
  /** Set when the video cannot play in the page: the app then uses a YouTube window and a clock. */
  const [blocked, setBlocked] = useState<{ lecture: string; code: number } | null>(null);
  /** Play the local copy (yt-dlp) when there is one. */
  const [useLocal, setUseLocal] = useState(() => localStorage.getItem(LOCAL_KEY) !== "0");
  /** The time to start at after a switch between the local copy and YouTube. */
  const [resumeAt, setResumeAt] = useState<number | null>(null);
  const player = useRef<PlayerHandle>(null);
  const lastSaved = useRef(0);
  const navigate = useNavigate();

  const load = useCallback(
    () =>
      courseApi
        .lecture(id)
        .then((d) => {
          setData(d);
          setError(null);
        })
        .catch((e) => setError(e.message)),
    [id],
  );
  useEffect(() => {
    setData(null);
    setResumeAt(null);
    load();
  }, [load]);

  // Start at ?t= (a link from a question), else where the learner stopped.
  const start = useMemo(() => {
    if (resumeAt !== null) return resumeAt;
    const t = Number(search.get("t"));
    if (Number.isFinite(t) && t > 0) return t;
    return Math.max(0, (data?.lecture.watchedSec ?? 0) - 3);
  }, [search, data?.lecture.id, resumeAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const onTime = useCallback(
    (sec: number) => {
      setNow(sec);
      if (Math.abs(sec - lastSaved.current) >= 15) {
        lastSaved.current = sec;
        courseApi.progress(id, sec).catch(() => {});
      }
    },
    [id],
  );

  // Poll while questions are being written in the background.
  // Poll while questions are written or the video downloads in the background.
  const writing = !!data?.cardJob?.running || !!data?.mapJob?.running;
  const downloading = !!data?.video.job?.running;
  useEffect(() => {
    if (!writing && !downloading) return;
    const t = setInterval(load, downloading ? 1500 : 3000);
    return () => clearInterval(t);
  }, [writing, downloading, load]);

  const chooseLocal = useCallback((local: boolean) => {
    setResumeAt(player.current?.time() ?? null);
    setUseLocal(local);
    localStorage.setItem(LOCAL_KEY, local ? "1" : "0");
  }, []);

  const seek = useCallback((t: number) => {
    player.current?.seek(t);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  if (!data) return error ? <ErrorBox error={error} /> : <Spinner label="Loading the lecture…" />;
  const { lecture, course, lectures } = data;
  const pos = lectures.findIndex((l) => l.id === lecture.id);
  const prev = lectures[pos - 1];
  const next = lectures[pos + 1];
  const playLocal = data.video.local && useLocal;
  const external = !playLocal && blocked?.lecture === lecture.id;
  const dueHere = data.cards.filter((k) => k.nextReview <= new Date().toISOString()).length;

  return (
    <div className="page">
      <p className="muted small">
        <Link to="/courses">Courses</Link> / <Link to={`/courses/${course.id}`}>{course.title}</Link> / Lecture {pos + 1} of{" "}
        {lectures.length}
      </p>
      <div className="watch">
        <div className="watch-main">
          {playLocal ? (
            <LocalPlayer key={`local-${lecture.id}`} ref={player} src={courseApi.videoUrl(lecture.id)} start={start} onTime={onTime} />
          ) : external ? (
            <ExternalPlayer
              key={lecture.id}
              ref={player}
              videoId={lecture.videoId}
              start={start}
              onTime={onTime}
              reason={
                blocked.code === 100
                  ? "YouTube cannot find this video in an embedded player."
                  : "The owner of this video does not allow playback on other websites."
              }
            />
          ) : (
            <YouTubePlayer
              key={lecture.id}
              ref={player}
              videoId={lecture.videoId}
              start={start}
              onTime={onTime}
              onBlocked={(code) => setBlocked({ lecture: lecture.id, code })}
            />
          )}
          <VideoSource
            lectureId={lecture.id}
            video={data.video}
            blocked={blocked?.lecture === lecture.id}
            playLocal={playLocal}
            onChoose={chooseLocal}
            onChange={load}
          />
          <div className="row between watch-title">
            <h2>{lecture.title}</h2>
            <div className="row">
              <button disabled={!prev} onClick={() => navigate(`/lecture/${prev.id}`)}>
                ← Previous
              </button>
              <button disabled={!next} onClick={() => navigate(`/lecture/${next.id}`)}>
                Next →
              </button>
            </div>
          </div>
          <NoteComposer
            lectureId={lecture.id}
            player={player}
            now={now}
            canPause={!external}
            onSaved={() => {
              load();
              setTab("notes");
            }}
          />
        </div>
        <div className="watch-side">
          <div className="tabs">
            {(
              [
                ["notes", `Notes (${data.notes.length})`],
                ["concepts", data.mapJob?.running ? "Concepts (mapping…)" : `Concepts${data.map ? ` (${data.map.concepts.length})` : ""}`],
                ["transcript", "Transcript"],
                ["questions", data.cardJob?.running ? "Questions (writing…)" : `Questions (${data.cards.length})`],
                ["review", `Review${dueHere ? ` (${dueHere})` : ""}`],
              ] as [Tab, string][]
            ).map(([t, label]) => (
              <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
                {label}
              </button>
            ))}
          </div>
          <div className="tab-body">
            {tab === "notes" && <NotesList notes={data.notes} now={now} onSeek={seek} onChange={load} />}
            {tab === "concepts" && (
              <Concepts lectureId={lecture.id} data={data} onSeek={seek} onChange={load} />
            )}
            {tab === "transcript" && (
              <Transcript lectureId={lecture.id} captions={data.captions} reason={lecture.captionError} now={now} onSeek={seek} onChange={load} />
            )}
            {tab === "questions" && (
              <Questions lectureId={lecture.id} cards={data.cards} job={data.cardJob} hasCaptions={!!data.captions} player={player} onSeek={seek} onChange={load} />
            )}
            {tab === "review" && <LectureReview lectureId={lecture.id} courseId={course.id} onSeek={seek} onChange={load} />}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- Concepts ----------

const RATINGS: { mastery: Mastery; label: string }[] = [
  { mastery: "unknown", label: "New to me" },
  { mastery: "familiar", label: "Heard of it" },
  { mastery: "understood", label: "I can explain it" },
];
const IMPORTANCE: Record<LectureConcept["importance"], string> = {
  background: "assumed background",
  supporting: "supporting",
  core: "core idea",
};

/**
 * The learning map of the lecture, made the same way as for a paper: a summary, the chapters, and
 * the concepts in learning order (prerequisites first). Concepts join the shared knowledge graph,
 * so a concept from a paper and from a lecture is one concept with one mastery.
 */
function Concepts({
  lectureId,
  data,
  onSeek,
  onChange,
}: {
  lectureId: string;
  data: LectureDetail;
  onSeek: (t: number) => void;
  onChange: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const job = data.mapJob;
  const map = data.map;
  const start = () => {
    setError(null);
    courseApi.mapConcepts(lectureId).then(onChange, (e) => setError(e.message));
  };
  const rate = (key: string, mastery: Mastery) =>
    courseApi.rateConcepts(lectureId, [{ key, mastery }]).then(onChange, (e) => setError(e.message));

  if (job?.running)
    return <Spinner label="The app maps the concepts of the lecture. This takes one to two minutes…" />;
  if (!map)
    return (
      <div>
        <ErrorBox error={error || job?.error || null} />
        {data.captions ? (
          <>
            <p className="muted">Map the lecture: its parts, and the concepts you need, in the order to learn them.</p>
            <button className="primary" onClick={start}>
              {job?.error ? "Try again" : "Map the concepts"}
            </button>
          </>
        ) : (
          <p className="muted">The lecture has no captions. Paste a transcript in the Transcript tab first.</p>
        )}
      </div>
    );

  const byKey = new Map(map.concepts.map((c) => [c.key, c]));
  const known = map.concepts.filter((c) => c.mastery === "understood" || c.mastery === "mastered").length;
  return (
    <div className="lecture-map">
      <ErrorBox error={error} />
      <div className="card tldr">
        <Md>{map.tldr}</Md>
      </div>
      {map.goals && (
        <>
          <h4>After this lecture you can</h4>
          <Md>{map.goals}</Md>
        </>
      )}

      <h4>Parts of the lecture</h4>
      <ol className="chapters">
        {map.chapters.map((ch, i) => (
          <li key={i}>
            <button className="link ts" onClick={() => onSeek(ch.start)}>
              ▶ {clock(ch.start)}
            </button>{" "}
            <strong>{ch.title}</strong>
            <div className="small">{ch.gist}</div>
            <div className="small muted">Question: {ch.guidingQuestion}</div>
          </li>
        ))}
      </ol>

      <h4>
        Concepts, in learning order{" "}
        <span className="muted small">
          ({known} of {map.concepts.length} you can explain)
        </span>
      </h4>
      <p className="small muted">
        Rate each concept. Open a concept to learn it: the lesson is the same one that papers use.
      </p>
      <div className="lecture-concepts">
        {map.path.map((k) => {
          const c = byKey.get(k)!;
          const rating = c.mastery === "mastered" ? "understood" : c.mastery;
          return (
            <div key={k} className="diag-row">
              <div>
                <ConceptChip k={c.key} name={c.name} mastery={c.mastery} />{" "}
                <span className="muted small">{IMPORTANCE[c.importance]}</span>
                {c.t !== null && (
                  <button className="link ts small" onClick={() => onSeek(c.t!)}>
                    ▶ {clock(c.t)}
                  </button>
                )}
                <div className="small muted">{c.definition}</div>
              </div>
              <div className="seg">
                {RATINGS.map((r) => (
                  <button key={r.mastery} className={rating === r.mastery ? "on" : ""} onClick={() => rate(c.key, r.mastery)}>
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <button
        className="link"
        onClick={() => {
          if (confirm("Map the concepts of this lecture again? Your ratings of the concepts stay.")) start();
        }}
      >
        Map again
      </button>
    </div>
  );
}

// ---------- Local copy of the video ----------

/**
 * Download the video with yt-dlp, and choose where it plays from. This is for the learner's own
 * use, mainly for videos whose owner turned off embedding.
 */
function VideoSource({
  lectureId,
  video,
  blocked,
  playLocal,
  onChoose,
  onChange,
}: {
  lectureId: string;
  video: VideoStatus;
  blocked: boolean;
  playLocal: boolean;
  onChoose: (local: boolean) => void;
  onChange: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const job = video.job;

  const download = () => {
    setError(null);
    courseApi.downloadVideo(lectureId).then(onChange, (e) => setError(e.message));
  };
  const remove = () => {
    if (!confirm("Delete the local copy of this video? You can download it again later.")) return;
    courseApi.removeVideo(lectureId).then(onChange, (e) => setError(e.message));
  };

  if (job?.running) {
    return (
      <div className="video-source">
        <Spinner label={`Downloading the video${job.part > 1 ? " (audio)" : ""}… ${job.percent.toFixed(0)}%`} />
        <progress max={100} value={job.percent} />
      </div>
    );
  }
  if (video.local) {
    return (
      <div className="video-source">
        <span className="muted">Play from:</span>
        <span className="seg">
          <button className={playLocal ? "on" : ""} onClick={() => !playLocal && onChoose(true)}>
            Local copy
          </button>
          <button className={playLocal ? "" : "on"} onClick={() => playLocal && onChoose(false)}>
            YouTube
          </button>
        </span>
        <button className="link" onClick={remove}>
          Delete the local copy ({(video.size / 1e6).toFixed(0)} MB)
        </button>
        {error && <span className="error-text">{error}</span>}
      </div>
    );
  }
  return (
    <div className="video-source">
      <button className={blocked ? "primary" : "link"} onClick={download}>
        {job?.error ? "Try the download again" : "Download the video with yt-dlp"}
      </button>
      <span className="muted">For your own use. YouTube's terms do not allow downloads.</span>
      {(error || job?.error) && <span className="error-text">{error || job?.error}</span>}
    </div>
  );
}

// ---------- Notes ----------

/**
 * Write a note while the video plays. The timestamp is taken when the learner starts
 * typing, so the note points to the moment that made them write it.
 */
function NoteComposer({
  lectureId,
  player,
  now,
  canPause,
  onSaved,
}: {
  lectureId: string;
  player: React.RefObject<PlayerHandle | null>;
  now: number;
  /** False when the video plays in a YouTube window, which the app cannot pause. */
  canPause: boolean;
  onSaved: () => void;
}) {
  const [text, setText] = useState("");
  const [t, setT] = useState<number | null>(null);
  const [pause, setPause] = useState(() => localStorage.getItem(PAUSE_KEY) !== "0");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pausedByUs = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);

  // "n" anywhere on the page (outside text fields) starts a note.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === "n" && !e.metaKey && !e.ctrlKey && !e.altKey && !["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) {
        e.preventDefault();
        box.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function begin() {
    if (t !== null) return;
    setT(player.current?.time() ?? now);
    if (canPause && pause && player.current?.playing()) {
      player.current.pause();
      pausedByUs.current = true;
    }
  }

  async function save() {
    if (!text.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      await courseApi.addNote(lectureId, t ?? now, text);
      setText("");
      setT(null);
      if (pausedByUs.current) player.current?.play();
      pausedByUs.current = false;
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="composer">
      <textarea
        ref={box}
        rows={3}
        placeholder="Write a note (press n to start). It gets the time when you start typing. Ctrl+Enter saves. Markdown and $math$ work."
        value={text}
        onChange={(e) => {
          if (e.target.value && !text) begin();
          if (!e.target.value) setT(null);
          setText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void save();
          }
          if (e.key === "Escape") {
            setText("");
            setT(null);
            if (pausedByUs.current) player.current?.play();
            pausedByUs.current = false;
            box.current?.blur();
          }
        }}
      />
      <div className="row between">
        <div className="row small muted">
          {t !== null ? (
            <>
              <span>
                Note at <strong>{clock(t)}</strong>
              </span>
              <button className="link" onClick={() => setT((x) => Math.max(0, (x ?? 0) - 5))}>
                −5 s
              </button>
              <button className="link" onClick={() => setT(player.current?.time() ?? now)}>
                Use the current time
              </button>
            </>
          ) : (
            <span>Now at {clock(now)}</span>
          )}
          {canPause && (
          <label className="check">
            <input
              type="checkbox"
              checked={pause}
              onChange={(e) => {
                setPause(e.target.checked);
                localStorage.setItem(PAUSE_KEY, e.target.checked ? "1" : "0");
              }}
            />
            Pause the video while I write
          </label>
          )}
        </div>
        <button className="primary" disabled={!text.trim() || saving} onClick={save}>
          Save the note
        </button>
      </div>
      <ErrorBox error={error} />
    </div>
  );
}

function NotesList({
  notes,
  now,
  onSeek,
  onChange,
}: {
  notes: LectureNote[];
  now: number;
  onSeek: (t: number) => void;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const current = useMemo(() => {
    let id: string | null = null;
    for (const n of notes) if (n.t <= now) id = n.id;
    return id;
  }, [notes, now]);

  if (!notes.length)
    return (
      <p className="muted small">
        No notes yet. Write in the box below the video while you watch. Each note keeps its time, so you can jump back to it.
        The question writer also uses your notes.
      </p>
    );

  return (
    <div className="notes">
      {notes.map((n) => (
        <div key={n.id} className={`note ${current === n.id ? "current" : ""}`}>
          <div className="row between">
            <button className="link stamp" onClick={() => onSeek(n.t)}>
              ▶ {clock(n.t)}
            </button>
            {editing !== n.id && (
              <div className="row">
                <button
                  className="link"
                  onClick={() => {
                    setEditing(n.id);
                    setDraft(n.text);
                  }}
                >
                  Edit
                </button>
                <button
                  className="link danger"
                  onClick={async () => {
                    if (!confirm("Delete this note?")) return;
                    await courseApi.removeNote(n.id);
                    onChange();
                  }}
                >
                  Delete
                </button>
              </div>
            )}
          </div>
          {editing === n.id ? (
            <>
              <textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
              <div className="row">
                <button
                  className="primary"
                  disabled={!draft.trim()}
                  onClick={async () => {
                    await courseApi.updateNote(n.id, draft);
                    setEditing(null);
                    onChange();
                  }}
                >
                  Save
                </button>
                <button onClick={() => setEditing(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <Md>{n.text}</Md>
          )}
        </div>
      ))}
    </div>
  );
}

// ---------- Transcript ----------

/** Cues joined into paragraphs of about 20 seconds, for reading and jumping. */
function paragraphs(cues: Cue[]): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  let cur: { start: number; end: number; text: string } | null = null;
  for (const c of cues) {
    if (!cur || c.start - cur.start >= 20) {
      cur = { start: c.start, end: c.start + c.dur, text: c.text };
      out.push(cur);
    } else {
      cur.text += ` ${c.text}`;
      cur.end = Math.max(cur.end, c.start + c.dur);
    }
  }
  for (let i = 0; i < out.length - 1; i++) out[i].end = out[i + 1].start;
  return out;
}

function Transcript({
  lectureId,
  captions,
  reason,
  now,
  onSeek,
  onChange,
}: {
  lectureId: string;
  captions: Captions | null;
  reason: string | null;
  now: number;
  onSeek: (t: number) => void;
  onChange: () => void;
}) {
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState("");
  const [paste, setPaste] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paras = useMemo(() => (captions ? paragraphs(captions.cues) : []), [captions]);
  const active = paras.findIndex((p) => now >= p.start && now < p.end);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!follow || filter || active < 0) return;
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [active, follow, filter]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!captions)
    return (
      <div>
        <div className="error">{reason ?? "This lecture has no captions."}</div>
        <button disabled={busy} onClick={() => run(() => courseApi.refreshCaptions(lectureId))}>
          Try YouTube again
        </button>
        <h4 style={{ marginTop: "1rem" }}>Or paste the transcript</h4>
        <p className="muted small">
          On YouTube, open "… More" → "Show transcript", select all of it and paste it here. SRT and VTT files work too.
        </p>
        <textarea rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={"0:00\nWelcome to the lecture…"} />
        <div className="row">
          <button className="primary" disabled={!paste.trim() || busy} onClick={() => run(() => courseApi.pasteCaptions(lectureId, paste))}>
            Save the transcript
          </button>
        </div>
        <ErrorBox error={error} />
      </div>
    );

  const q = filter.trim().toLowerCase();
  return (
    <div className="transcript-wrap">
      <div className="row">
        <input placeholder="Search the transcript" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ flex: 1, width: "auto" }} />
        <label className="check small">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          Follow
        </label>
      </div>
      <p className="muted small">
        {captions.kind === "auto" ? "Automatic captions: expect recognition errors." : captions.kind === "pasted" ? "Pasted transcript." : "Captions by the uploader."}{" "}
        Click a paragraph to jump there.
      </p>
      <div className="transcript" ref={list}>
        {paras.map((p, i) =>
          q && !p.text.toLowerCase().includes(q) ? null : (
            <p key={i} data-i={i} className={i === active ? "current" : ""} onClick={() => onSeek(p.start)}>
              <span className="stamp">{clock(p.start)}</span> {p.text}
            </p>
          ),
        )}
      </div>
    </div>
  );
}

// ---------- Questions ----------

function Questions({
  lectureId,
  cards,
  job,
  hasCaptions,
  player,
  onSeek,
  onChange,
}: {
  lectureId: string;
  cards: StudyCard[];
  job: CardJob | null;
  hasCaptions: boolean;
  player: React.RefObject<PlayerHandle | null>;
  onSeek: (t: number) => void;
  onChange: () => void;
}) {
  const [count, setCount] = useState("");
  const [focus, setFocus] = useState("");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const busy = starting || !!job?.running;
  const error = startError ?? job?.error ?? null;
  const [editing, setEditing] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [a, setA] = useState("");
  const [adding, setAdding] = useState(false);

  async function generate() {
    setStarting(true);
    setStartError(null);
    try {
      await courseApi.generateCards(lectureId, { count: count ? Number(count) : undefined, focus });
      onChange();
    } catch (e) {
      setStartError((e as Error).message);
    } finally {
      setStarting(false);
    }
  }

  async function saveEdit(id: string) {
    await courseApi.updateCard(id, q, a);
    setEditing(null);
    onChange();
  }

  async function addManual() {
    await courseApi.addCard(lectureId, q, a, player.current?.time());
    setAdding(false);
    setQ("");
    setA("");
    onChange();
  }

  return (
    <div>
      <div className="side-block">
        <h4>Write questions from the captions</h4>
        {!hasCaptions ? (
          <p className="muted small">The lecture has no captions. Paste a transcript in the Transcript tab first.</p>
        ) : (
          <>
            <div className="row">
              <input
                type="number"
                min={3}
                max={40}
                placeholder="How many (auto)"
                value={count}
                onChange={(e) => setCount(e.target.value)}
                style={{ width: "9rem" }}
              />
              <input placeholder="Focus (optional), e.g. the proofs" value={focus} onChange={(e) => setFocus(e.target.value)} style={{ flex: 1, width: "auto" }} />
            </div>
            <div className="row">
              <button className="primary" disabled={busy} onClick={generate}>
                {cards.length ? "Write more questions" : "Write questions"}
              </button>
            </div>
            {busy && (
              <Spinner label="Reading the captions and your notes, writing questions (up to a few minutes for a long lecture)… You can keep watching." />
            )}
            <p className="muted small">
              The app writes the first questions automatically when a lecture gets captions. Each question cites the
              transcript; the app finds the quote to link the question to its moment in the video. New questions are due at once.
            </p>
          </>
        )}
        <ErrorBox error={error} />
      </div>

      <div className="row between" style={{ margin: "0.75rem 0 0.25rem" }}>
        <h4 style={{ margin: 0 }}>{cards.length} questions</h4>
        <button
          className="link"
          onClick={() => {
            setAdding(true);
            setEditing(null);
            setQ("");
            setA("");
          }}
        >
          + Add one by hand
        </button>
      </div>
      {adding && (
        <div className="card">
          <textarea rows={2} placeholder="Question" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <textarea rows={2} placeholder="Answer" value={a} onChange={(e) => setA(e.target.value)} style={{ marginTop: "0.4rem" }} />
          <div className="row">
            <button className="primary" disabled={!q.trim() || !a.trim()} onClick={addManual}>
              Add at the current time
            </button>
            <button onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </div>
      )}
      <div className="qcards">
        {cards.map((k) => (
          <div key={k.id} className="qcard">
            <div className="row between">
              <div className="row small">
                {k.t !== null ? (
                  <button className="link stamp" onClick={() => onSeek(k.t!)}>
                    ▶ {clock(k.t)}
                  </button>
                ) : null}
                <span className="badge m-unknown">{k.kind}</span>
                {!k.verified && k.kind !== "manual" && (
                  <span className="badge s-failed" title="The cited words were not found in the captions. Check this question.">
                    Quote not found
                  </span>
                )}
              </div>
              {editing !== k.id && (
                <div className="row small">
                  <button
                    className="link"
                    onClick={() => {
                      setEditing(k.id);
                      setAdding(false);
                      setQ(k.question);
                      setA(k.answer);
                    }}
                  >
                    Edit
                  </button>
                  <button
                    className="link danger"
                    onClick={async () => {
                      await courseApi.removeCard(k.id);
                      onChange();
                    }}
                  >
                    Delete
                  </button>
                </div>
              )}
            </div>
            {editing === k.id ? (
              <>
                <textarea rows={2} value={q} onChange={(e) => setQ(e.target.value)} />
                <textarea rows={3} value={a} onChange={(e) => setA(e.target.value)} style={{ marginTop: "0.4rem" }} />
                <div className="row">
                  <button className="primary" disabled={!q.trim() || !a.trim()} onClick={() => saveEdit(k.id)}>
                    Save
                  </button>
                  <button onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </>
            ) : (
              <>
                <Md>{k.question}</Md>
                <details>
                  <summary>Answer</summary>
                  <Md>{k.answer}</Md>
                  {k.quote && <blockquote className="quote small">“{k.quote}”</blockquote>}
                </details>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- Review ----------

function LectureReview({
  lectureId,
  courseId,
  onSeek,
  onChange,
}: {
  lectureId: string;
  courseId: string;
  onSeek: (t: number) => void;
  onChange: () => void;
}) {
  const load = useCallback(
    () => courseApi.due(courseId).then((cards) => cards.filter((k) => k.lectureId === lectureId)),
    [courseId, lectureId],
  );
  return <CardReview load={load} onSeek={(k) => k.t !== null && onSeek(k.t)} onChange={onChange} />;
}
