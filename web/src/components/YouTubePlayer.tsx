import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

/** The part of the YouTube IFrame Player API that the app uses. */
interface YTPlayer {
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  seekTo(sec: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  destroy(): void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement,
        opts: {
          videoId: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: () => void;
            onStateChange?: (e: { data: number }) => void;
            onError?: (e: { data: number }) => void;
          };
        },
      ) => YTPlayer;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiReady: Promise<void> | null = null;
function loadApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  apiReady ??= new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  });
  return apiReady;
}

export interface PlayerHandle {
  time(): number;
  seek(sec: number, play?: boolean): void;
  play(): void;
  pause(): void;
  playing(): boolean;
}

/** YouTube player with a handle for the current time, seeking and pausing. */
const YouTubePlayer = forwardRef<
  PlayerHandle,
  {
    videoId: string;
    start?: number;
    onTime?: (sec: number) => void;
    /** The video cannot play in this page (the owner turned off embedding, or it was removed). */
    onBlocked?: (code: number) => void;
  }
>(function YouTubePlayer({ videoId, start = 0, onTime, onBlocked }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const ready = useRef(false);
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;
  const onBlockedRef = useRef(onBlocked);
  onBlockedRef.current = onBlocked;

  useImperativeHandle(ref, () => ({
    time: () => (ready.current ? player.current!.getCurrentTime() : start),
    seek: (sec, play = true) => {
      if (!ready.current) return;
      player.current!.seekTo(Math.max(0, sec), true);
      if (play) player.current!.playVideo();
    },
    play: () => ready.current && player.current!.playVideo(),
    pause: () => ready.current && player.current!.pauseVideo(),
    playing: () => ready.current && player.current!.getPlayerState() === 1,
  }));

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    loadApi().then(() => {
      if (cancelled || !host.current) return;
      const el = document.createElement("div");
      host.current.replaceChildren(el);
      player.current = new window.YT!.Player(el, {
        videoId,
        playerVars: { start: Math.floor(start), rel: 0, modestbranding: 1, playsinline: 1, cc_load_policy: 1 },
        events: {
          onReady: () => {
            ready.current = true;
            timer = setInterval(() => onTimeRef.current?.(player.current!.getCurrentTime()), 500);
          },
          // 101 and 150: embedding turned off by the owner; 152/153: refused for this page; 100: not found.
          onError: (e) => {
            if ([100, 101, 150, 152, 153].includes(e.data)) onBlockedRef.current?.(e.data);
          },
        },
      });
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      ready.current = false;
      player.current?.destroy();
      player.current = null;
    };
    // The start time only matters when the video loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  return <div className="yt-frame" ref={host} />;
});

export default YouTubePlayer;
