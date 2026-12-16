import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * YouTube lectures: video id, title and captions (closed captions, "CC").
 *
 * Captions come from YouTube's player API with a mobile client (the web client needs a
 * proof-of-origin token for captions). When that fails and yt-dlp is installed, yt-dlp is used.
 * When both fail, the learner can paste the transcript ("Show transcript" on YouTube).
 */

export interface Cue {
  /** Start, in seconds. */
  start: number;
  /** Duration, in seconds. */
  dur: number;
  text: string;
}

export interface VideoInfo {
  title: string;
  channel: string | null;
  durationSec: number | null;
}

export interface Captions {
  language: string;
  /** "manual" captions were written by a person; "auto" captions are speech recognition. */
  kind: "manual" | "auto" | "pasted";
  via: "youtube" | "yt-dlp" | "pasted";
  cues: Cue[];
}

/** Preferred caption language (KO_CAPTION_LANG, default "en"). */
const LANG = process.env.KO_CAPTION_LANG ?? "en";

/** The 11-character video id from a YouTube URL (watch, youtu.be, shorts, embed, live) or a bare id. */
export function parseVideoId(input: string): string | null {
  const s = input.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, "");
  let id: string | null = null;
  if (host === "youtu.be") id = url.pathname.slice(1).split("/")[0];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    id = url.searchParams.get("v");
    const m = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/);
    if (!id && m) id = m[1];
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** Start time from a URL ("t=90", "t=1m30s", "start=90"), in seconds. */
export function parseStartTime(input: string): number {
  try {
    const url = new URL(/^https?:\/\//.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
    const t = url.searchParams.get("t") ?? url.searchParams.get("start");
    if (!t) return 0;
    if (/^\d+$/.test(t)) return Number(t);
    const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
    return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
  } catch {
    return 0;
  }
}

interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
  name?: { simpleText?: string; runs?: { text: string }[] };
}

interface PlayerResponse {
  playabilityStatus?: { status?: string; reason?: string };
  videoDetails?: { title?: string; author?: string; lengthSeconds?: string };
  captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] } };
}

/** Clients that the player API answers with caption tracks that need no extra token. */
const CLIENTS = [
  { clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 30 },
  { clientName: "IOS", clientVersion: "20.10.4", deviceModel: "iPhone16,2" },
];

async function player(videoId: string): Promise<PlayerResponse | null> {
  for (const client of CLIENTS) {
    try {
      const res = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: { client: { ...client, hl: "en" } }, videoId }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as PlayerResponse;
      if (data.videoDetails?.title) return data;
    } catch {
      // try the next client
    }
  }
  return null;
}

/** Title and channel from oEmbed: works for every public video, also when the player API fails. */
async function oembed(videoId: string): Promise<VideoInfo | null> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`,
      { signal: AbortSignal.timeout(10_000) },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { title?: string; author_name?: string };
    return data.title ? { title: data.title, channel: data.author_name ?? null, durationSec: null } : null;
  } catch {
    return null;
  }
}

/** The best track: a manual track in the preferred language, then auto, then any manual, then any. */
function pickTrack(tracks: CaptionTrack[]): CaptionTrack | undefined {
  const lang = (t: CaptionTrack) => t.languageCode.split("-")[0] === LANG;
  const manual = (t: CaptionTrack) => t.kind !== "asr";
  return (
    tracks.find((t) => lang(t) && manual(t)) ??
    tracks.find(lang) ??
    tracks.find(manual) ??
    tracks[0]
  );
}

interface Json3 {
  events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string }[] }[];
}

function cuesFromJson3(data: Json3): Cue[] {
  const cues: Cue[] = [];
  for (const e of data.events ?? []) {
    if (!e.segs) continue;
    const text = e.segs
      .map((s) => s.utf8 ?? "")
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    cues.push({ start: (e.tStartMs ?? 0) / 1000, dur: (e.dDurationMs ?? 0) / 1000, text });
  }
  return cleanCues(cues);
}

/**
 * Auto captions repeat text in rolling lines, and both kinds may contain "[Music]" tags.
 * Remove the tags, drop empty cues and remove a repeated prefix from the next cue.
 */
function cleanCues(cues: Cue[]): Cue[] {
  const out: Cue[] = [];
  for (const c of cues) {
    let text = c.text.replace(/\[(?:music|applause|laughter|silence)\]/gi, "").replace(/\s+/g, " ").trim();
    const prev = out[out.length - 1];
    if (prev && text.startsWith(prev.text)) text = text.slice(prev.text.length).trim();
    if (!text) continue;
    out.push({ ...c, text: decodeEntities(text) });
  }
  return out;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

async function captionsFromPlayer(data: PlayerResponse): Promise<Captions | null> {
  const tracks = data.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
  const track = pickTrack(tracks);
  if (!track) return null;
  const url = `${track.baseUrl.replace(/&fmt=[^&]*/, "")}&fmt=json3`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return null;
  const text = await res.text();
  if (!text.trim()) return null;
  const cues = cuesFromJson3(JSON.parse(text) as Json3);
  if (!cues.length) return null;
  return { language: track.languageCode, kind: track.kind === "asr" ? "auto" : "manual", via: "youtube", cues };
}

/** Captions through yt-dlp, when it is installed (KO_YTDLP sets the path). */
async function captionsFromYtDlp(videoId: string): Promise<Captions | null> {
  const bin = process.env.KO_YTDLP ?? "yt-dlp";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ko-subs-"));
  try {
    await new Promise<void>((resolve, reject) =>
      execFile(
        bin,
        [
          "--skip-download",
          "--write-subs",
          "--write-auto-subs",
          "--sub-langs",
          `${LANG}.*,${LANG}`,
          "--sub-format",
          "json3",
          "-o",
          path.join(dir, "%(id)s.%(ext)s"),
          `https://www.youtube.com/watch?v=${videoId}`,
        ],
        { timeout: 120_000 },
        (err) => (err ? reject(err) : resolve()),
      ),
    );
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json3"));
    if (!files.length) return null;
    const file = files.find((f) => !f.includes("-orig")) ?? files[0];
    const cues = cuesFromJson3(JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as Json3);
    const language = file.split(".").slice(-2, -1)[0] ?? LANG;
    return cues.length ? { language, kind: "auto", via: "yt-dlp", cues } : null;
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Video info and captions. Captions are null when no source has them. */
export async function fetchVideo(videoId: string): Promise<{ info: VideoInfo; captions: Captions | null; reason: string | null }> {
  const data = await player(videoId);
  const info: VideoInfo = data?.videoDetails?.title
    ? {
        title: data.videoDetails.title,
        channel: data.videoDetails.author ?? null,
        durationSec: data.videoDetails.lengthSeconds ? Number(data.videoDetails.lengthSeconds) : null,
      }
    : ((await oembed(videoId)) ?? { title: `YouTube video ${videoId}`, channel: null, durationSec: null });

  let captions: Captions | null = null;
  try {
    if (data) captions = await captionsFromPlayer(data);
  } catch (err) {
    console.warn(`[youtube] captions for ${videoId} failed:`, err instanceof Error ? err.message : err);
  }
  captions ??= await captionsFromYtDlp(videoId);
  const status = data?.playabilityStatus;
  const reason = captions
    ? null
    : status?.status && status.status !== "OK"
      ? `YouTube says: ${status.reason ?? status.status}`
      : "This video has no captions that the app can read.";
  return { info, captions, reason };
}

/**
 * A transcript that the learner pasted. Accepts YouTube's "Show transcript" text
 * ("0:00" on one line, the text on the next, or both on one line), SRT/VTT, or plain text.
 */
export function parsePastedTranscript(raw: string): Cue[] {
  const lines = raw
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && l !== "WEBVTT" && !/^\d+$/.test(l));
  const ts = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,]\d+)?/;
  const toSec = (m: RegExpMatchArray) => Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  const cues: Cue[] = [];
  let start: number | null = null;
  for (const line of lines) {
    const m = line.match(ts);
    if (m) {
      start = toSec(m);
      // "00:00:01,000 --> 00:00:04,000" (SRT/VTT) or "0:00 text"
      const rest = line.replace(/^.*-->\s*\S+\s*/, "").replace(ts, "").trim();
      if (rest && !line.includes("-->")) cues.push({ start, dur: 0, text: rest });
      continue;
    }
    const last = cues[cues.length - 1];
    if (last && last.start === (start ?? 0)) last.text += ` ${line}`;
    else cues.push({ start: start ?? 0, dur: 0, text: line });
  }
  for (let i = 0; i < cues.length - 1; i++) cues[i].dur = Math.max(0, cues[i + 1].start - cues[i].start);
  return cleanCues(cues);
}

/** "1:02:03" or "2:03". */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/**
 * The transcript as the model gets it: cues joined into paragraphs of about 30 seconds,
 * each with its start time, e.g. "[12:34] text".
 */
export function transcriptForModel(cues: Cue[]): string {
  const paras: string[] = [];
  let buf: string[] = [];
  let at = 0;
  for (const c of cues) {
    if (!buf.length) at = c.start;
    buf.push(c.text);
    if (c.start + c.dur - at >= 30) {
      paras.push(`[${clock(at)}] ${buf.join(" ")}`);
      buf = [];
    }
  }
  if (buf.length) paras.push(`[${clock(at)}] ${buf.join(" ")}`);
  return paras.join("\n");
}

/** Lowercase letters and digits only, with the cue index of each kept character. */
function normalizeCues(cues: Cue[]): { norm: string; cue: number[] } {
  let norm = "";
  const cue: number[] = [];
  cues.forEach((c, i) => {
    for (const ch of c.text.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "")) {
      norm += ch;
      cue.push(i);
    }
  });
  return { norm, cue };
}

const normText = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Find a quote in the captions, ignoring case, spacing and punctuation.
 * Returns the start time of the cue where it starts, or null when the quote is not there.
 */
export function locateQuote(cues: Cue[], quote: string): number | null {
  const q = normText(quote.replace(/\[\d+(?::\d+){1,2}\]/g, ""));
  if (q.length < 15) return null;
  const { norm, cue } = normalizeCues(cues);
  const at = norm.indexOf(q);
  return at >= 0 ? cues[cue[at]].start : null;
}
