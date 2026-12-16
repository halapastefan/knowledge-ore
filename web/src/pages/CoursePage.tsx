import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { clock, courseApi, type CourseDetail } from "../api";
import CardReview from "../components/CardReview";
import { ErrorBox, Spinner } from "../components/ui";

export default function CoursePage() {
  const { id = "" } = useParams();
  const [data, setData] = useState<CourseDetail | null>(null);
  const [urls, setUrls] = useState("");
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const navigate = useNavigate();

  const load = useCallback(() => courseApi.get(id).then(setData).catch((e) => setError(e.message)), [id]);
  useEffect(() => {
    load();
  }, [load]);
  // Poll while the app writes the first questions of a lecture.
  const writing = !!data?.lectures.some((l) => (l.autoCards === "started" && l.cards === 0) || l.conceptMap === "started");
  useEffect(() => {
    if (!writing) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [writing, load]);
  const loadDue = useCallback(() => courseApi.due(id), [id]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setAdding(true);
    setError(null);
    setNotice(null);
    try {
      const { added } = await courseApi.addLectures(id, urls);
      const missing = added.filter((a) => !a.captions);
      setNotice(
        `Added ${added.length} lecture${added.length === 1 ? "" : "s"}.` +
          (missing.length ? ` ${missing.length} without captions: open the lecture to paste a transcript.` : ""),
      );
      setUrls("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAdding(false);
    }
  }

  async function saveCourse() {
    try {
      await courseApi.update(id, title, description);
      setEditing(false);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function removeCourse() {
    if (!data || !confirm(`Delete the course "${data.course.title}" with all its notes and questions? You cannot undo this.`)) return;
    await courseApi.remove(id);
    navigate("/courses");
  }

  async function removeLecture(lectureId: string, lectureTitle: string) {
    if (!confirm(`Remove "${lectureTitle}" with its notes and questions?`)) return;
    await courseApi.removeLecture(lectureId);
    await load();
  }

  async function move(lectureId: string, dir: -1 | 1) {
    await courseApi.moveLecture(lectureId, dir);
    await load();
  }

  if (!data) return error ? <ErrorBox error={error} /> : <Spinner label="Loading the course…" />;
  const { course, lectures } = data;
  const due = lectures.reduce((n, l) => n + l.due, 0);
  const cards = lectures.reduce((n, l) => n + l.cards, 0);

  return (
    <div className="page">
      <p className="muted small">
        <Link to="/courses">Courses</Link>
      </p>
      {editing ? (
        <div className="card">
          <input value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} style={{ marginTop: "0.5rem" }} />
          <div className="row">
            <button className="primary" onClick={saveCourse} disabled={!title.trim()}>
              Save
            </button>
            <button onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="source-head">
          <div>
            <h1>{course.title}</h1>
            {course.description && <p className="muted">{course.description}</p>}
          </div>
          <div className="row">
            <button
              className="link"
              onClick={() => {
                setTitle(course.title);
                setDescription(course.description);
                setEditing(true);
              }}
            >
              Edit
            </button>
            <button className="link danger" onClick={removeCourse}>
              Delete
            </button>
          </div>
        </div>
      )}
      <ErrorBox error={error} />

      <div className="two-col">
        <div className="main-col">
          {reviewing ? (
            <>
              <div className="row between">
                <h2>Review</h2>
                <button className="link" onClick={() => setReviewing(false)}>
                  Back to the lectures
                </button>
              </div>
              <CardReview load={loadDue} onChange={load} />
            </>
          ) : (
            <>
              <h2>Lectures</h2>
              {lectures.length === 0 && <p className="muted">No lectures yet. Add YouTube links on the right.</p>}
              <ol className="lectures">
                {lectures.map((l, i) => (
                  <li key={l.id} className="lecture-row">
                    <Link to={`/lecture/${l.id}`} className="lecture-thumb">
                      <img src={`https://i.ytimg.com/vi/${l.videoId}/mqdefault.jpg`} alt="" loading="lazy" />
                      {l.durationSec ? <span>{clock(l.durationSec)}</span> : null}
                      {l.durationSec && l.watchedSec ? (
                        <i style={{ width: `${Math.min(100, (100 * l.watchedSec) / l.durationSec)}%` }} />
                      ) : null}
                    </Link>
                    <div className="lecture-info">
                      <Link to={`/lecture/${l.id}`}>
                        <strong>
                          {i + 1}. {l.title}
                        </strong>
                      </Link>
                      <div className="row muted small">
                        {l.channel && <span>{l.channel}</span>}
                        <span>
                          {l.notes} note{l.notes === 1 ? "" : "s"} · {l.cards} question{l.cards === 1 ? "" : "s"}
                        </span>
                        {l.due > 0 && <span className="badge s-processing">{l.due} due</span>}
                        {l.autoCards === "started" && l.cards === 0 && <span className="badge m-unknown">Writing questions…</span>}
                        {l.conceptMap === "started" && <span className="badge m-unknown">Mapping concepts…</span>}
                        {!l.captions && (
                          <span className="badge s-failed" title={l.captionError ?? undefined}>
                            No captions
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="lecture-actions">
                      <button className="link" disabled={i === 0} onClick={() => move(l.id, -1)} title="Move up">
                        ↑
                      </button>
                      <button className="link" disabled={i === lectures.length - 1} onClick={() => move(l.id, 1)} title="Move down">
                        ↓
                      </button>
                      <button className="link danger" onClick={() => removeLecture(l.id, l.title)} title="Remove">
                        ✕
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
        <aside className="side-col">
          <div className="side-block">
            <h4>Spaced review</h4>
            <p className="small">
              {cards} question{cards === 1 ? "" : "s"} in this course. <strong>{due}</strong> due now.
            </p>
            <button className="primary" disabled={!due || reviewing} onClick={() => setReviewing(true)}>
              Review due questions
            </button>
          </div>
          <form className="side-block" onSubmit={add}>
            <h4>Add lectures</h4>
            <textarea
              rows={4}
              placeholder={"YouTube links, one per line\nhttps://www.youtube.com/watch?v=…"}
              value={urls}
              onChange={(e) => setUrls(e.target.value)}
            />
            <div className="row">
              <button className="primary" disabled={!urls.trim() || adding}>
                {adding ? "Adding…" : "Add"}
              </button>
            </div>
            {adding && <Spinner label="Reading titles and captions…" />}
            {notice && <p className="small">{notice}</p>}
          </form>
        </aside>
      </div>
    </div>
  );
}
