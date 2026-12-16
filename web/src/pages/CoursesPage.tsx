import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { courseApi, type CourseListItem } from "../api";
import CardReview from "../components/CardReview";
import { ErrorBox } from "../components/ui";

export default function CoursesPage() {
  const [courses, setCourses] = useState<CourseListItem[] | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    courseApi.list().then(setCourses).catch((e) => setError(e.message));
  }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const { id } = await courseApi.create(title, description);
      navigate(`/courses/${id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const due = courses?.reduce((n, c) => n + c.due, 0) ?? 0;

  return (
    <div className="page">
      <form className="card new-course" onSubmit={create}>
        <h4>New course</h4>
        <input placeholder="Title, e.g. MIT 6.006 Introduction to Algorithms" value={title} onChange={(e) => setTitle(e.target.value)} />
        <textarea
          rows={2}
          placeholder="What is the course about? (optional)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <div className="row">
          <button className="primary" disabled={!title.trim()}>
            Create the course
          </button>
          <span className="muted small">Then add YouTube lectures. You take notes while you watch; the app writes review questions from the captions.</span>
        </div>
      </form>
      <ErrorBox error={error} />

      <div className="row between">
        <h2>Your courses</h2>
        {due > 0 && (
          <Link className="button primary" to="/courses/review">
            Review all due questions ({due})
          </Link>
        )}
      </div>
      {courses?.length === 0 && <p className="muted">No courses yet.</p>}
      <div className="grid">
        {courses?.map((c) => (
          <Link key={c.id} to={`/courses/${c.id}`} className="card source-card">
            <h3>{c.title}</h3>
            {c.description && <p className="small">{c.description}</p>}
            <div className="row muted small">
              <span>
                {c.lectures} lecture{c.lectures === 1 ? "" : "s"}
              </span>
              <span>·</span>
              <span>
                {c.cards} question{c.cards === 1 ? "" : "s"}
              </span>
              {c.due > 0 && <span className="badge s-processing">{c.due} due</span>}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

/** Review the due questions of all courses. */
export function AllCoursesReview() {
  const load = useCallback(() => courseApi.due(), []);
  return (
    <div className="page narrow">
      <p className="muted small">
        <Link to="/courses">Courses</Link> / Review
      </p>
      <h1>Due questions</h1>
      <CardReview load={load} />
    </div>
  );
}
