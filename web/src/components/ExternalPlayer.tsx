import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { clock } from "../api";
import type { PlayerHandle } from "./YouTubePlayer";

/**
 * For a video whose owner turned off embedding: the video plays in a YouTube window, and the
 * app keeps a clock that the learner starts and pauses with the video. Notes take their time
 * from this clock. Jumping to a time opens the YouTube window at that time and sets the clock.
 */
const ExternalPlayer = forwardRef<
  PlayerHandle,
  { videoId: string; start?: number; onTime?: (sec: number) => void; reason: string }
>(function ExternalPlayer({ videoId, start = 0, onTime, reason }, ref) {
  // The clock: "base" seconds at the moment "since" (ms), running or not.
  const [base, setBase] = useState(start);
  const [since, setSince] = useState<number | null>(null);
  const [, tick] = useState(0);
  const [edit, setEdit] = useState<string | null>(null);
  const win = useRef<Window | null>(null);
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;

  const time = () => (since === null ? base : base + (Date.now() - since) / 1000);
  const timeRef = useRef(time);
  timeRef.current = time;

  const set = (sec: number, running: boolean) => {
    setBase(Math.max(0, sec));
    setSince(running ? Date.now() : null);
  };

  /** Open (or move) the YouTube window at a time. It reuses one named window. */
  const open = (sec: number) => {
    win.current = window.open(
      `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(sec)}s`,
      "ko-youtube",
      "popup,width=960,height=600",
    );
  };

  useImperativeHandle(ref, () => ({
    time: () => timeRef.current(),
    seek: (sec, play = true) => {
      set(sec, play);
      open(sec);
    },
    play: () => set(timeRef.current(), true),
    pause: () => set(timeRef.current(), false),
    playing: () => since !== null,
  }));

  useEffect(() => {
    const t = setInterval(() => {
      tick((n) => n + 1);
      onTimeRef.current?.(timeRef.current());
    }, 500);
    return () => clearInterval(t);
  }, []);

  // "k" (outside text fields) starts or pauses the clock, like YouTube's own key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== "k" || e.metaKey || e.ctrlKey || e.altKey || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      e.preventDefault();
      set(timeRef.current(), since === null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [since]);

  function applyEdit() {
    const m = edit?.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$|^(\d+)$/);
    if (m) set(m[4] ? Number(m[4]) : Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]), since !== null);
    setEdit(null);
  }

  const now = time();
  return (
    <div className="yt-frame external" style={{ backgroundImage: `url(https://i.ytimg.com/vi/${videoId}/hqdefault.jpg)` }}>
      <div className="external-body">
        <p className="small">{reason} The video plays in a YouTube window. Keep the app's clock in step with the video.</p>
        <div className="row">
          <button className="primary" onClick={() => { open(now); set(now, true); }}>
            ▶ Open on YouTube at {clock(now)}
          </button>
        </div>
        <div className="external-clock">
          {edit !== null ? (
            <input
              autoFocus
              value={edit}
              onChange={(e) => setEdit(e.target.value)}
              onBlur={applyEdit}
              onKeyDown={(e) => e.key === "Enter" && applyEdit()}
              placeholder="m:ss"
            />
          ) : (
            <button className="clock" title="Click to type the time that YouTube shows" onClick={() => setEdit(clock(now))}>
              {clock(now)}
            </button>
          )}
          <button onClick={() => set(now, since === null)}>{since === null ? "Start the clock" : "Pause the clock"}</button>
          <button onClick={() => set(now - 5, since !== null)}>−5 s</button>
          <button onClick={() => set(now + 5, since !== null)}>+5 s</button>
        </div>
        <p className="small muted-light">
          Press k to start or pause the clock. Click the time to type the time that YouTube shows. A click on a note's time
          moves the YouTube window there.
        </p>
      </div>
    </div>
  );
});

export default ExternalPlayer;
