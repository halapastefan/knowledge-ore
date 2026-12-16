import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { DATA_DIR } from "./db.ts";

/**
 * A local copy of a lecture video, downloaded with yt-dlp, for videos whose owner turned off
 * embedding. This is a personal option: it is off until the learner clicks "Download", and
 * YouTube's terms do not allow downloads, so the learner decides for each video.
 *
 * The file is data/videos/<videoId>.mp4 (one file for each video, so two lectures with the same
 * video share it). yt-dlp merges video and audio with ffmpeg. KO_YTDLP sets the yt-dlp path,
 * KO_VIDEO_HEIGHT the largest height (default 720).
 */

export const VIDEO_DIR = path.join(DATA_DIR, "videos");
const BIN = process.env.KO_YTDLP ?? "yt-dlp";
const HEIGHT = Number(process.env.KO_VIDEO_HEIGHT) || 720;

export type VideoJob = { running: boolean; percent: number; part: number; startedAt: string; error: string | null };
export type VideoStatus = { local: boolean; size: number; job: VideoJob | null };

const jobs = new Map<string, VideoJob>();
const validId = (videoId: string) => /^[\w-]{11}$/.test(videoId);
const filePath = (videoId: string) => path.join(VIDEO_DIR, `${videoId}.mp4`);

export function videoStatus(videoId: string): VideoStatus {
  const file = filePath(videoId);
  const local = validId(videoId) && fs.existsSync(file);
  return { local, size: local ? fs.statSync(file).size : 0, job: jobs.get(videoId) ?? null };
}

/** Start a download in the background. It does nothing when the file exists or a download runs. */
export function startDownload(videoId: string): VideoStatus {
  if (!validId(videoId)) throw new Error("This is not a YouTube video id.");
  if (jobs.get(videoId)?.running || fs.existsSync(filePath(videoId))) return videoStatus(videoId);
  fs.mkdirSync(VIDEO_DIR, { recursive: true });
  const job: VideoJob = { running: true, percent: 0, part: 1, startedAt: new Date().toISOString(), error: null };
  jobs.set(videoId, job);

  const args = [
    "-f",
    `bv*[height<=${HEIGHT}][ext=mp4]+ba[ext=m4a]/b[height<=${HEIGHT}][ext=mp4]/bv*[height<=${HEIGHT}]+ba/b`,
    "--merge-output-format",
    "mp4",
    "--no-playlist",
    "--newline",
    "--no-part",
    "-o",
    path.join(VIDEO_DIR, `${videoId}.dl.%(ext)s`),
    `https://www.youtube.com/watch?v=${videoId}`,
  ];
  let child;
  try {
    child = spawn(BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    job.running = false;
    job.error = (e as Error).message;
    return videoStatus(videoId);
  }
  let lastPercent = 0;
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    for (const line of chunk.split("\n")) {
      const m = line.match(/^\[download\]\s+([\d.]+)%/);
      if (!m) continue;
      const p = Number(m[1]);
      // Video and audio download one after the other; the percent starts again for the second part.
      if (p + 20 < lastPercent) job.part += 1;
      lastPercent = p;
      job.percent = p;
    }
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.on("error", (e: NodeJS.ErrnoException) => {
    job.running = false;
    job.error = e.code === "ENOENT" ? `yt-dlp is not installed. Install it (brew install yt-dlp) or set KO_YTDLP.` : e.message;
  });
  child.on("close", (code) => {
    if (!job.running) return;
    job.running = false;
    const done = path.join(VIDEO_DIR, `${videoId}.dl.mp4`);
    if (code === 0 && fs.existsSync(done)) {
      fs.renameSync(done, filePath(videoId));
      job.percent = 100;
    } else {
      const last = stderr.split("\n").filter((l) => l.includes("ERROR")).pop() ?? stderr.trim().split("\n").pop();
      job.error = last?.replace(/^ERROR:\s*/, "") || `yt-dlp stopped with code ${code}.`;
    }
    cleanPartials(videoId);
  });
  return videoStatus(videoId);
}

function cleanPartials(videoId: string) {
  for (const f of fs.existsSync(VIDEO_DIR) ? fs.readdirSync(VIDEO_DIR) : []) {
    if (f.startsWith(`${videoId}.dl.`)) fs.rmSync(path.join(VIDEO_DIR, f), { force: true });
  }
}

export function deleteVideo(videoId: string) {
  if (!validId(videoId) || jobs.get(videoId)?.running) return;
  fs.rmSync(filePath(videoId), { force: true });
  jobs.delete(videoId);
}

/** The file as an HTTP response, with Range support so that the player can seek. */
export function videoResponse(videoId: string, range: string | undefined): Response {
  const file = filePath(videoId);
  if (!validId(videoId) || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
  const size = fs.statSync(file).size;
  const headers: Record<string, string> = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes" };
  const m = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) {
    headers["Content-Length"] = String(size);
    return new Response(Readable.toWeb(fs.createReadStream(file)) as ReadableStream, { headers });
  }
  let start = m[1] ? Number(m[1]) : size - Number(m[2]);
  let end = m[1] && m[2] ? Number(m[2]) : size - 1;
  start = Math.max(0, start);
  end = Math.min(end, size - 1);
  if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  headers["Content-Length"] = String(end - start + 1);
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream, { status: 206, headers });
}
