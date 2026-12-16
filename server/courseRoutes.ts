import { Hono } from "hono";
import * as courses from "./courses.ts";
import { learningPath } from "./learningPath.ts";
import * as llm from "./llm.ts";
import * as repo from "./repo.ts";
import * as video from "./videoDownload.ts";
import * as yt from "./youtube.ts";

/** HTTP API for courses of YouTube lectures: notes while watching, and question cards. */
export const courseApi = new Hono();

const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);
const RATINGS = new Set<courses.Rating>(["again", "hard", "good", "easy"]);

// ---------- Courses ----------

courseApi.get("/courses", (c) => c.json(courses.listCourses()));

courseApi.post("/courses", async (c) => {
  const { title, description } = await c.req.json<{ title?: string; description?: string }>();
  if (!title?.trim()) return c.json({ error: "Give the course a title." }, 400);
  return c.json({ id: courses.createCourse(title.trim(), String(description ?? "").trim()) });
});

courseApi.get("/courses/:id", (c) => {
  const data = courses.getCourse(c.req.param("id"));
  return data ? c.json(data) : c.json({ error: "Not found" }, 404);
});

courseApi.put("/courses/:id", async (c) => {
  const { title, description } = await c.req.json<{ title?: string; description?: string }>();
  if (!title?.trim()) return c.json({ error: "Give the course a title." }, 400);
  courses.updateCourse(c.req.param("id"), title.trim(), String(description ?? "").trim());
  return c.json({ ok: true });
});

courseApi.delete("/courses/:id", (c) => {
  courses.deleteCourse(c.req.param("id"));
  return c.json({ ok: true });
});

/** Add lectures: one YouTube URL (or video id) per line. Captions are fetched now. */
courseApi.post("/courses/:id/lectures", async (c) => {
  const courseId = c.req.param("id");
  if (!courses.getCourse(courseId)) return c.json({ error: "Not found" }, 404);
  const { urls } = await c.req.json<{ urls?: string }>();
  const lines = String(urls ?? "")
    .split(/[\n\s]+/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return c.json({ error: "Paste at least one YouTube link." }, 400);
  const bad = lines.filter((l) => !yt.parseVideoId(l));
  if (bad.length) return c.json({ error: `These are not YouTube video links: ${bad.join(", ")}` }, 400);

  const added: { id: string; title: string; captions: boolean; reason: string | null }[] = [];
  for (const line of lines) {
    const videoId = yt.parseVideoId(line)!;
    const { info, captions, reason } = await yt.fetchVideo(videoId);
    const id = courses.addLecture(courseId, { videoId, ...info, captions, captionError: reason });
    added.push({ id, title: info.title, captions: !!captions, reason });
    if (captions) autoCards(id);
  }
  return c.json({ added });
});

// ---------- Lectures ----------

courseApi.get("/lectures/:id", (c) => {
  const id = c.req.param("id");
  if (!courses.getLecture(id)) return c.json({ error: "Not found" }, 404);
  autoCards(id);
  const data = courses.getLecture(id)!;
  return c.json({
    ...data,
    cardJob: cardJobs.get(id) ?? null,
    mapJob: mapJobs.get(id) ?? null,
    map: withPath(courses.lectureMap(id)),
    video: video.videoStatus(String(data.lecture.videoId)),
    captions: courses.readCaptions(id),
    notes: courses.listNotes(id),
    cards: courses.listCards(id),
  });
});

// A local copy of the video (yt-dlp), for videos that cannot play embedded.
courseApi.post("/lectures/:id/video/download", (c) => {
  const data = courses.getLecture(c.req.param("id"));
  if (!data) return c.json({ error: "Not found" }, 404);
  try {
    return c.json(video.startDownload(String(data.lecture.videoId)));
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});

courseApi.get("/lectures/:id/video", (c) => {
  const data = courses.getLecture(c.req.param("id"));
  if (!data) return c.json({ error: "Not found" }, 404);
  return video.videoResponse(String(data.lecture.videoId), c.req.header("range"));
});

courseApi.delete("/lectures/:id/video", (c) => {
  const data = courses.getLecture(c.req.param("id"));
  if (!data) return c.json({ error: "Not found" }, 404);
  video.deleteVideo(String(data.lecture.videoId));
  return c.json(video.videoStatus(String(data.lecture.videoId)));
});

courseApi.delete("/lectures/:id", (c) => {
  courses.deleteLecture(c.req.param("id"));
  return c.json({ ok: true });
});

courseApi.post("/lectures/:id/move", async (c) => {
  const { dir } = await c.req.json<{ dir: number }>();
  courses.moveLecture(c.req.param("id"), dir < 0 ? -1 : 1);
  return c.json({ ok: true });
});

/** Fetch the captions again (e.g. after the uploader added them). */
courseApi.post("/lectures/:id/captions/refresh", async (c) => {
  const id = c.req.param("id");
  const data = courses.getLecture(id);
  if (!data) return c.json({ error: "Not found" }, 404);
  const { captions, reason } = await yt.fetchVideo(String(data.lecture.videoId));
  if (!captions) return c.json({ error: reason ?? "No captions found." }, 404);
  courses.saveCaptions(id, captions);
  autoCards(id);
  return c.json({ captions });
});

/** A transcript that the learner pasted, when YouTube gives no captions. */
courseApi.put("/lectures/:id/captions", async (c) => {
  const id = c.req.param("id");
  if (!courses.getLecture(id)) return c.json({ error: "Not found" }, 404);
  const { text } = await c.req.json<{ text?: string }>();
  const cues = yt.parsePastedTranscript(String(text ?? ""));
  if (!cues.length) return c.json({ error: "The transcript is empty." }, 400);
  const captions: yt.Captions = { language: "?", kind: "pasted", via: "pasted", cues };
  courses.saveCaptions(id, captions);
  autoCards(id);
  return c.json({ captions });
});

courseApi.put("/lectures/:id/progress", async (c) => {
  const { sec } = await c.req.json<{ sec: number }>();
  if (Number.isFinite(sec) && sec >= 0) courses.setWatched(c.req.param("id"), Math.floor(sec));
  return c.json({ ok: true });
});

// ---------- Notes ----------

courseApi.post("/lectures/:id/notes", async (c) => {
  const id = c.req.param("id");
  if (!courses.getLecture(id)) return c.json({ error: "Not found" }, 404);
  const { t, text } = await c.req.json<{ t?: number; text?: string }>();
  if (!text?.trim()) return c.json({ error: "The note is empty." }, 400);
  const at = Number.isFinite(t) && t! >= 0 ? Math.floor(t!) : 0;
  return c.json({ id: courses.addNote(id, at, text.trim()) });
});

courseApi.put("/notes/:id", async (c) => {
  const { text, t } = await c.req.json<{ text?: string; t?: number }>();
  if (!text?.trim()) return c.json({ error: "The note is empty." }, 400);
  courses.updateNote(c.req.param("id"), text.trim(), Number.isFinite(t) ? Math.floor(t!) : undefined);
  return c.json({ ok: true });
});

courseApi.delete("/notes/:id", (c) => {
  courses.deleteNote(c.req.param("id"));
  return c.json({ ok: true });
});

// ---------- Cards ----------

/**
 * Write question cards from the captions. The model cites the transcript; the server finds
 * each quote in the captions, which gives the card its timestamp. Cards whose quote is not
 * found get one correction round, then are kept and marked as not verified.
 */
async function writeCards(id: string, opts: { count?: number; focus?: string } = {}) {
  const data = courses.getLecture(id);
  const captions = courses.readCaptions(id);
  if (!data || !captions?.cues.length) throw new Error("This lecture has no captions yet. Paste a transcript first.");
  const minutes = (captions.cues.at(-1)!.start + captions.cues.at(-1)!.dur) / 60;
  const n = Math.min(40, Math.max(3, Math.round(opts.count ?? Math.min(25, Math.max(6, minutes / 3)))));

  const set = await llm.generateCards({
    title: String(data.lecture.title),
    courseTitle: data.course.title,
    transcript: yt.transcriptForModel(captions.cues),
    count: n,
    focus: opts.focus,
    notes: courses.listNotes(id).map((x) => ({ t: yt.clock(Number(x.t)), text: String(x.text) })),
    existing: courses.listCards(id).map((k) => k.question),
    background: repo.getProfile().background,
    check: (out) => {
      const missing = out.cards
        .map((k, i) => ({ i, k }))
        .filter(({ k }) => yt.locateQuote(captions.cues, k.quote) === null);
      if (!missing.length) return null;
      return `These quotes do not occur in the transcript:\n${missing
        .map(({ i, k }) => `- card ${i + 1}: "${k.quote.slice(0, 120)}"`)
        .join("\n")}\nCopy each quote word for word from ONE place in the transcript, without [m:ss] markers. If you cannot, remove the card.`;
    },
  });

  courses.addCards(
    id,
    set.cards.map((k) => {
      const t = yt.locateQuote(captions.cues, k.quote);
      return { question: k.question, answer: k.answer, quote: k.quote, t, verified: t !== null, kind: k.kind };
    }),
  );
}

/** Question writing runs in the background; the client polls the lecture for its state. */
interface CardJob {
  running: boolean;
  startedAt: number;
  error: string | null;
}
const cardJobs = new Map<string, CardJob>();

function startCardJob(id: string, opts: { count?: number; focus?: string } = {}): CardJob {
  const current = cardJobs.get(id);
  if (current?.running) return current;
  const job: CardJob = { running: true, startedAt: Date.now(), error: null };
  cardJobs.set(id, job);
  courses.setAutoCards(id, "started");
  writeCards(id, opts)
    .then(() => {
      courses.setAutoCards(id, "done");
      cardJobs.delete(id);
    })
    .catch((err) => {
      console.error(`Writing questions failed for lecture ${id}:`, err);
      courses.setAutoCards(id, "failed");
      Object.assign(job, { running: false, error: err instanceof Error ? err.message : String(err) });
    });
  return job;
}

/**
 * Write the first questions automatically: when a lecture gets captions, and when a lecture
 * with captions and no questions is opened and no automatic run happened yet.
 */
function autoCards(id: string) {
  autoMap(id);
  const row = courses.getLecture(id);
  // "started" without a running job means a server stop interrupted it: run it again.
  if (!row || row.lecture.autoCards === "done" || row.lecture.autoCards === "failed" || cardJobs.get(id)?.running) return;
  if (!courses.readCaptions(id)?.cues.length || courses.listCards(id).length) return;
  startCardJob(id);
}

// ---------- Concept map ----------

/** "m:ss" or "h:mm:ss" to seconds; null when it is not a time. */
function parseClock(s: string): number | null {
  const m = s.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

function withPath(map: ReturnType<typeof courses.lectureMap>) {
  return map && { ...map, path: learningPath(map.concepts) };
}

/**
 * Map the concepts of a lecture, the same way as for a paper: the model reads the captions and
 * lists the concepts with prerequisites and relations; they merge into the shared graph.
 */
async function mapLecture(id: string) {
  const data = courses.getLecture(id);
  const captions = courses.readCaptions(id);
  if (!data || !captions?.cues.length) throw new Error("This lecture has no captions yet. Paste a transcript first.");
  const end = captions.cues.at(-1)!.start + captions.cues.at(-1)!.dur;
  const inRange = (t: number | null) => t !== null && t >= 0 && t <= end + 5;

  const map = await llm.extractLecture({
    title: String(data.lecture.title),
    courseTitle: data.course.title,
    transcript: yt.transcriptForModel(captions.cues),
    knownConcepts: repo.listConceptNames(),
    check: (out) => {
      const bad = out.chapters.filter((ch) => !inRange(parseClock(ch.start))).map((ch) => `chapter "${ch.title}": "${ch.start}"`);
      if (!bad.length) return null;
      return `These start times are not times of the lecture (it ends at ${yt.clock(end)}):\n${bad.join("\n")}\nUse times from the [m:ss] markers.`;
    },
  });
  const chapters = map.chapters
    .map((ch) => ({ title: ch.title, start: parseClock(ch.start) ?? 0, gist: ch.gist, guidingQuestion: ch.guidingQuestion }))
    .sort((a, b) => a.start - b.start);
  courses.saveLectureMap(id, map, chapters, (c) => {
    const t = parseClock(c.introducedAt);
    return inRange(t) ? t : null;
  });
}

interface MapJob {
  running: boolean;
  startedAt: number;
  error: string | null;
}
const mapJobs = new Map<string, MapJob>();

function startMapJob(id: string): MapJob {
  const current = mapJobs.get(id);
  if (current?.running) return current;
  const job: MapJob = { running: true, startedAt: Date.now(), error: null };
  mapJobs.set(id, job);
  courses.setConceptMap(id, "started");
  mapLecture(id)
    .then(() => {
      courses.setConceptMap(id, "done");
      mapJobs.delete(id);
    })
    .catch((err) => {
      console.error(`Mapping concepts failed for lecture ${id}:`, err);
      courses.setConceptMap(id, "failed");
      Object.assign(job, { running: false, error: err instanceof Error ? err.message : String(err) });
    });
  return job;
}

/** Map the concepts automatically once, when the lecture has captions and no map. */
function autoMap(id: string) {
  const row = courses.getLecture(id);
  const state = row?.lecture.conceptMap;
  if (!row || state === "done" || state === "failed" || mapJobs.get(id)?.running) return;
  if (!courses.readCaptions(id)?.cues.length || row.lecture.chapters) return;
  startMapJob(id);
}

courseApi.post("/lectures/:id/concepts/map", (c) => {
  const id = c.req.param("id");
  if (!courses.getLecture(id)) return c.json({ error: "Not found" }, 404);
  if (!courses.readCaptions(id)?.cues.length)
    return c.json({ error: "This lecture has no captions yet. Paste a transcript first." }, 409);
  return c.json({ job: startMapJob(id) });
});

/** Self-ratings from the lecture's concept list (the same as Diagnose for a paper). */
courseApi.post("/lectures/:id/mastery", async (c) => {
  const { ratings } = await c.req.json<{ ratings: { key: string; mastery: repo.Mastery }[] }>();
  repo.setMastery((ratings ?? []).filter((r) => repo.MASTERY_ORDER.includes(r.mastery)));
  return c.json({ ok: true });
});

courseApi.post("/lectures/:id/cards/generate", async (c) => {
  const id = c.req.param("id");
  if (!courses.getLecture(id)) return c.json({ error: "Not found" }, 404);
  if (!courses.readCaptions(id)?.cues.length)
    return c.json({ error: "This lecture has no captions yet. Paste a transcript first." }, 409);
  const { count, focus } = await c.req.json<{ count?: number; focus?: string }>().catch(() => ({}) as { count?: number; focus?: string });
  return c.json({ job: startCardJob(id, { count, focus }) });
});

courseApi.put("/cards/:id", async (c) => {
  const { question, answer } = await c.req.json<{ question?: string; answer?: string }>();
  if (!question?.trim() || !answer?.trim()) return c.json({ error: "A card needs a question and an answer." }, 400);
  courses.updateCard(c.req.param("id"), question.trim(), answer.trim());
  return c.json({ ok: true });
});

courseApi.delete("/cards/:id", (c) => {
  courses.deleteCard(c.req.param("id"));
  return c.json({ ok: true });
});

/** Add a card by hand (e.g. from a note). */
courseApi.post("/lectures/:id/cards", async (c) => {
  const id = c.req.param("id");
  if (!courses.getLecture(id)) return c.json({ error: "Not found" }, 404);
  const { question, answer, t } = await c.req.json<{ question?: string; answer?: string; t?: number }>();
  if (!question?.trim() || !answer?.trim()) return c.json({ error: "A card needs a question and an answer." }, 400);
  courses.addCards(id, [
    {
      question: question.trim(),
      answer: answer.trim(),
      quote: "",
      t: Number.isFinite(t) ? Math.floor(t!) : null,
      verified: false,
      kind: "manual",
    },
  ]);
  return c.json({ cards: courses.listCards(id) });
});

/** Due cards (of one course with ?courseId=), each with the next interval for each rating. */
courseApi.get("/cards/due", (c) => {
  const courseId = c.req.query("courseId");
  const due = courses.dueCards(courseId && isUuid(courseId) ? courseId : undefined);
  return c.json(due.map((k) => ({ ...k, intervals: courses.previewIntervals(k) })));
});

courseApi.get("/cards/due/count", (c) => c.json({ count: courses.dueCardCount() }));

courseApi.post("/cards/:id/review", async (c) => {
  const { rating, answer } = await c.req.json<{ rating?: courses.Rating; answer?: string }>();
  if (!rating || !RATINGS.has(rating)) return c.json({ error: "Rate the card: again, hard, good or easy." }, 400);
  const next = courses.reviewCard(c.req.param("id"), rating, String(answer ?? ""));
  return next ? c.json(next) : c.json({ error: "Not found" }, 404);
});
