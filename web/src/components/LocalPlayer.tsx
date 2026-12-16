import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { PlayerHandle } from "./YouTubePlayer";

/** Plays the local copy of a lecture video (downloaded with yt-dlp) in an HTML video element. */
const LocalPlayer = forwardRef<PlayerHandle, { src: string; start?: number; onTime?: (sec: number) => void }>(
  function LocalPlayer({ src, start = 0, onTime }, ref) {
    const video = useRef<HTMLVideoElement>(null);
    const onTimeRef = useRef(onTime);
    onTimeRef.current = onTime;

    useImperativeHandle(ref, () => ({
      time: () => video.current?.currentTime ?? 0,
      seek: (sec, play = true) => {
        const v = video.current;
        if (!v) return;
        v.currentTime = Math.max(0, sec);
        if (play) v.play().catch(() => {});
      },
      play: () => void video.current?.play().catch(() => {}),
      pause: () => video.current?.pause(),
      playing: () => !!video.current && !video.current.paused && !video.current.ended,
    }));

    useEffect(() => {
      const t = setInterval(() => {
        if (video.current) onTimeRef.current?.(video.current.currentTime);
      }, 500);
      return () => clearInterval(t);
    }, []);

    // "k" (outside text fields) plays or pauses, like YouTube's own key.
    useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
        const el = e.target as HTMLElement;
        const v = video.current;
        if (!v || e.key !== "k" || e.metaKey || e.ctrlKey || e.altKey || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
        e.preventDefault();
        if (v.paused) v.play().catch(() => {});
        else v.pause();
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, []);

    return (
      <div className="yt-frame">
        <video
          ref={video}
          src={src}
          controls
          preload="metadata"
          onLoadedMetadata={(e) => {
            if (start > 0) e.currentTarget.currentTime = start;
          }}
        />
      </div>
    );
  },
);

export default LocalPlayer;
