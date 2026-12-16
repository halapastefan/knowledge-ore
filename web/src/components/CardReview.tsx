import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { clock, courseApi, intervalLabel, type DueCard, type Rating } from "../api";
import { ErrorBox, Md, Spinner } from "./ui";

const RATINGS: { rating: Rating; label: string; hint: string }[] = [
  { rating: "again", label: "Again", hint: "I did not know it" },
  { rating: "hard", label: "Hard", hint: "I knew it with effort" },
  { rating: "good", label: "Good", hint: "I knew it" },
  { rating: "easy", label: "Easy", hint: "I knew it at once" },
];

/**
 * A review session over due question cards. The learner answers from memory first
 * (generation beats recognition), then sees the answer and rates their recall.
 * Keys: Enter shows the answer (Ctrl/Cmd+Enter in the text box), 1–4 rate it.
 */
export default function CardReview({
  load,
  onSeek,
  onChange,
}: {
  /** Loads the due cards of this session (all, a course, or a lecture). */
  load: () => Promise<DueCard[]>;
  /** In the lecture page: jump the player to the card's timestamp. Else the card links to the lecture. */
  onSeek?: (card: DueCard) => void;
  /** Called after each rating, e.g. to update due counts. */
  onChange?: () => void;
}) {
  const [queue, setQueue] = useState<DueCard[] | null>(null);
  const [answer, setAnswer] = useState("");
  const [shown, setShown] = useState(false);
  const [done, setDone] = useState(0);
  const [again, setAgain] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    setError(null);
    load()
      .then((cards) => {
        setQueue(cards);
        setAgain(0);
      })
      .catch((e) => setError(e.message));
  }, [load]);
  useEffect(reload, [reload]);

  const card = queue?.[0];

  const rate = useCallback(
    async (rating: Rating) => {
      if (!card || busy) return;
      setBusy(true);
      try {
        await courseApi.review(card.id, rating, answer);
        setQueue((q) => q?.slice(1) ?? null);
        setDone((n) => n + 1);
        if (rating === "again") setAgain((n) => n + 1);
        setAnswer("");
        setShown(false);
        onChange?.();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [card, answer, busy, onChange],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement;
      if (!shown && e.key === "Enter" && (!typing || e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setShown(true);
      } else if (shown && !typing && /^[1-4]$/.test(e.key)) {
        e.preventDefault();
        void rate(RATINGS[Number(e.key) - 1].rating);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown, rate]);

  if (error) return <ErrorBox error={error} />;
  if (!queue) return <Spinner label="Loading the due questions…" />;
  if (!card)
    return (
      <div className="card soft">
        {done ? (
          <>
            <strong>Session done: {done} question{done === 1 ? "" : "s"} reviewed.</strong>
            {again > 0 && (
              <p className="small">
                {again} question{again === 1 ? "" : "s"} you rated "Again" come{again === 1 ? "s" : ""} back in 10 minutes.{" "}
                <button className="link" onClick={reload}>
                  Check again
                </button>
              </p>
            )}
          </>
        ) : (
          <>Nothing is due. New questions are due at once; reviewed ones come back when their interval ends.</>
        )}
      </div>
    );

  return (
    <div className="review-card">
      <div className="row between">
        <span className="muted small">
          {queue.length} left{done ? ` · ${done} done` : ""}
          {card.reps === 0 && card.lapses === 0 ? " · new" : ""}
        </span>
        <span className="muted small">{card.lectureTitle}</span>
      </div>
      <div className="card explain">
        <Md>{card.question}</Md>
      </div>
      {!shown ? (
        <>
          <textarea
            rows={3}
            placeholder="Answer from memory (optional, but it helps you remember). Ctrl+Enter shows the answer."
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            autoFocus
          />
          <div className="row">
            <button className="primary" onClick={() => setShown(true)}>
              Show the answer
            </button>
          </div>
        </>
      ) : (
        <>
          {answer.trim() && (
            <div className="your-guess">
              <span>Your answer:</span> {answer}
            </div>
          )}
          <div className="card feedback">
            <Md>{card.answer}</Md>
            {card.quote && (
              <blockquote className="quote small">
                “{card.quote}”{" "}
                {card.t !== null &&
                  (onSeek ? (
                    <button className="link" onClick={() => onSeek(card)}>
                      ▶ {clock(card.t)}
                    </button>
                  ) : (
                    <Link to={`/lecture/${card.lectureId}?t=${Math.floor(card.t)}`}>▶ {clock(card.t)}</Link>
                  ))}
              </blockquote>
            )}
          </div>
          <div className="ratings">
            {RATINGS.map((r, i) => (
              <button key={r.rating} className={`rate r-${r.rating}`} disabled={busy} onClick={() => rate(r.rating)} title={r.hint}>
                <strong>{r.label}</strong>
                <span>
                  {intervalLabel(card.intervals[r.rating])} · {i + 1}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
