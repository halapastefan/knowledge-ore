import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, q, q1, tx } from "./db.ts";
import type { LectureMap } from "./llm.ts";
import { dropUnusedConcepts, linkConcepts, type Mastery } from "./repo.ts";
import type { Captions, Cue } from "./youtube.ts";

/**
 * Courses of YouTube lectures, timestamped notes, and question cards for spaced repetition.
 *
 *   (:Course)-[:HAS_LECTURE]->(:Lecture {idx, videoId, captions})
 *   (:LectureNote {t, text})-[:ON]->(:Lecture)
 *   (:Card {question, answer, quote, t, ease, interval, reps, lapses, nextReview})-[:FROM]->(:Lecture)
 *   (:Lecture {tldr, goals, chapters})-[:USES {importance, t}]->(:Concept)   the learning map, as for a paper
 *
 * The captions of a lecture are a file (data/lectures/<id>.json), because a long lecture
 * has hundreds of kilobytes of text.
 */

export const LECTURE_DIR = path.join(DATA_DIR, "lectures");
fs.mkdirSync(LECTURE_DIR, { recursive: true });

for (const stmt of [
  "CREATE CONSTRAINT course_id IF NOT EXISTS FOR (n:Course) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT lecture_id IF NOT EXISTS FOR (n:Lecture) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT lecture_note_id IF NOT EXISTS FOR (n:LectureNote) REQUIRE n.id IS UNIQUE",
  "CREATE CONSTRAINT card_id IF NOT EXISTS FOR (n:Card) REQUIRE n.id IS UNIQUE",
])
  q(stmt);

const now = () => new Date().toISOString();
const daysFromNow = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const captionPath = (id: string) => path.join(LECTURE_DIR, `${id}.json`);

// ---------- Courses ----------

export function listCourses() {
  return q(
    `MATCH (c:Course)
     OPTIONAL MATCH (c)-[:HAS_LECTURE]->(l:Lecture)
     OPTIONAL MATCH (k:Card)-[:FROM]->(l)
     WITH c, count(DISTINCT l) AS lectures, count(k) AS cards,
          sum(CASE WHEN k.nextReview <= $now THEN 1 ELSE 0 END) AS due
     RETURN c.id AS id, c.title AS title, c.description AS description, c.createdAt AS createdAt,
            lectures, cards, due
     ORDER BY createdAt DESC`,
    { now: now() },
  );
}

export function createCourse(title: string, description: string): string {
  const id = randomUUID();
  q("CREATE (:Course {id: $id, title: $title, description: $description, createdAt: $at})", {
    id,
    title,
    description,
    at: now(),
  });
  return id;
}

export function updateCourse(id: string, title: string, description: string) {
  q("MATCH (c:Course {id: $id}) SET c.title = $title, c.description = $description", { id, title, description });
}

export function getCourse(id: string) {
  const course = q1<{ c: Record<string, unknown> }>("MATCH (c:Course {id: $id}) RETURN c {.*} AS c", { id })?.c;
  if (!course) return undefined;
  const lectures = q(
    `MATCH (:Course {id: $id})-[:HAS_LECTURE]->(l:Lecture)
     OPTIONAL MATCH (n:LectureNote)-[:ON]->(l)
     WITH l, count(n) AS notes
     OPTIONAL MATCH (k:Card)-[:FROM]->(l)
     WITH l, notes, count(k) AS cards, sum(CASE WHEN k.nextReview <= $now THEN 1 ELSE 0 END) AS due
     RETURN l.id AS id, l.idx AS idx, l.title AS title, l.videoId AS videoId, l.channel AS channel,
            l.durationSec AS durationSec, l.captions AS captions, l.captionError AS captionError,
            l.watchedSec AS watchedSec, l.autoCards AS autoCards, l.conceptMap AS conceptMap, notes, cards, due
     ORDER BY idx`,
    { id, now: now() },
  );
  return { course, lectures };
}

export function deleteCourse(id: string) {
  const lectures = q<{ id: string }>("MATCH (:Course {id: $id})-[:HAS_LECTURE]->(l:Lecture) RETURN l.id AS id", { id });
  tx(() => {
    q(
      `MATCH (c:Course {id: $id})
       OPTIONAL MATCH (c)-[:HAS_LECTURE]->(l:Lecture)
       OPTIONAL MATCH (x)-[:ON|FROM]->(l)
       DETACH DELETE x, l, c`,
      { id },
    );
    dropUnusedConcepts();
  });
  for (const l of lectures) fs.rmSync(captionPath(l.id), { force: true });
}

// ---------- Lectures ----------

export interface LectureInput {
  videoId: string;
  title: string;
  channel: string | null;
  durationSec: number | null;
  captions: Captions | null;
  captionError: string | null;
}

export function addLecture(courseId: string, input: LectureInput): string {
  const id = randomUUID();
  const next = q1<{ n: number | null }>(
    "MATCH (:Course {id: $courseId})-[:HAS_LECTURE]->(l:Lecture) RETURN max(l.idx) AS n",
    { courseId },
  );
  if (input.captions) fs.writeFileSync(captionPath(id), JSON.stringify(input.captions));
  q(
    `MATCH (c:Course {id: $courseId})
     CREATE (c)-[:HAS_LECTURE]->(:Lecture {id: $id, idx: $idx, videoId: $videoId, title: $title, channel: $channel,
            durationSec: $durationSec, captions: $captions, captionError: $captionError, watchedSec: 0, addedAt: $at})`,
    {
      courseId,
      id,
      idx: (next?.n ?? -1) + 1,
      videoId: input.videoId,
      title: input.title,
      channel: input.channel,
      durationSec: input.durationSec,
      captions: input.captions ? `${input.captions.kind}:${input.captions.language}` : null,
      captionError: input.captionError,
      at: now(),
    },
  );
  return id;
}

export function getLecture(id: string) {
  const row = q1<{ l: Record<string, unknown>; courseId: string; courseTitle: string }>(
    `MATCH (c:Course)-[:HAS_LECTURE]->(l:Lecture {id: $id})
     RETURN l {.*} AS l, c.id AS courseId, c.title AS courseTitle`,
    { id },
  );
  if (!row) return undefined;
  const siblings = q<{ id: string; idx: number; title: string }>(
    "MATCH (:Course {id: $courseId})-[:HAS_LECTURE]->(l:Lecture) RETURN l.id AS id, l.idx AS idx, l.title AS title ORDER BY idx",
    { courseId: row.courseId },
  );
  return { lecture: row.l, course: { id: row.courseId, title: row.courseTitle }, lectures: siblings };
}

export function readCaptions(id: string): Captions | null {
  const file = captionPath(id);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Captions) : null;
}

export function saveCaptions(id: string, captions: Captions) {
  fs.writeFileSync(captionPath(id), JSON.stringify(captions));
  q("MATCH (l:Lecture {id: $id}) SET l.captions = $captions, l.captionError = null", {
    id,
    captions: `${captions.kind}:${captions.language}`,
  });
}

/** The automatic question run of a lecture: started, done or failed (it runs once). */
export function setAutoCards(id: string, state: "started" | "done" | "failed") {
  q("MATCH (l:Lecture {id: $id}) SET l.autoCards = $state", { id, state });
}

/** The automatic concept map run of a lecture: started, done or failed (it runs once). */
export function setConceptMap(id: string, state: "started" | "done" | "failed") {
  q("MATCH (l:Lecture {id: $id}) SET l.conceptMap = $state", { id, state });
}

export interface Chapter {
  title: string;
  start: number;
  gist: string;
  guidingQuestion: string;
}

/**
 * Store the learning map of a lecture: the summary and chapters on the Lecture node, the concepts
 * in the shared graph (the same merge as for a paper). A new map replaces the old links.
 */
export function saveLectureMap(
  id: string,
  map: LectureMap,
  chapters: Chapter[],
  timeOf: (c: LectureMap["concepts"][number]) => number | null,
) {
  tx(() => {
    q(
      `MATCH (l:Lecture {id: $id})
       SET l.field = $field, l.tldr = $tldr, l.goals = $goals, l.whyItMatters = $whyItMatters, l.chapters = $chapters`,
      { id, field: map.field, tldr: map.tldr, goals: map.goals, whyItMatters: map.whyItMatters, chapters: JSON.stringify(chapters) },
    );
    q("MATCH (:Lecture {id: $id})-[u:USES]->(:Concept) DELETE u", { id });
    linkConcepts("Lecture", id, map.concepts, (c) => ({ t: timeOf(c as LectureMap["concepts"][number]) }));
    dropUnusedConcepts();
  });
}

export interface LectureConcept {
  key: string;
  name: string;
  definition: string;
  mastery: Mastery;
  importance: "core" | "supporting" | "background";
  prerequisites: string[];
  t: number | null;
  hasLesson: boolean;
}

/** The learning map of a lecture, or null before it exists. */
export function lectureMap(id: string) {
  const l = q1<{ l: Record<string, unknown> }>("MATCH (l:Lecture {id: $id}) RETURN l {.*} AS l", { id })?.l;
  if (!l?.chapters) return null;
  const concepts = q<LectureConcept>(
    `MATCH (:Lecture {id: $id})-[u:USES]->(c:Concept)
     OPTIONAL MATCH (p:Concept)-[:PREREQUISITE_OF]->(c)
     WITH c, u, collect(p.key) AS prerequisites
     RETURN c.key AS key, c.name AS name, c.definition AS definition, c.mastery AS mastery,
            u.importance AS importance, prerequisites, u.t AS t, c.lesson IS NOT NULL AS hasLesson`,
    { id },
  );
  return {
    field: String(l.field ?? ""),
    tldr: String(l.tldr ?? ""),
    goals: String(l.goals ?? ""),
    whyItMatters: String(l.whyItMatters ?? ""),
    chapters: JSON.parse(String(l.chapters)) as Chapter[],
    concepts,
  };
}

/** The lectures that use a concept, for the concept page. */
export function lecturesUsing(key: string) {
  return q<{ id: string; title: string; courseTitle: string; importance: string; t: number | null }>(
    `MATCH (co:Course)-[:HAS_LECTURE]->(l:Lecture)-[u:USES]->(:Concept {key: $key})
     RETURN l.id AS id, l.title AS title, co.title AS courseTitle, u.importance AS importance, u.t AS t
     ORDER BY courseTitle, l.idx`,
    { key },
  );
}

export function setWatched(id: string, sec: number) {
  q("MATCH (l:Lecture {id: $id}) SET l.watchedSec = $sec", { id, sec });
}

export function moveLecture(id: string, dir: -1 | 1) {
  const row = getLecture(id);
  if (!row) return;
  const list = row.lectures;
  const i = list.findIndex((l) => l.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  tx(() => list.forEach((l, idx) => q("MATCH (l:Lecture {id: $id}) SET l.idx = $idx", { id: l.id, idx })));
}

export function deleteLecture(id: string) {
  tx(() => {
    q(
      `MATCH (l:Lecture {id: $id})
       OPTIONAL MATCH (x)-[:ON|FROM]->(l)
       DETACH DELETE x, l`,
      { id },
    );
    dropUnusedConcepts();
  });
  fs.rmSync(captionPath(id), { force: true });
}

// ---------- Notes ----------

export function listNotes(lectureId: string) {
  return q(
    `MATCH (n:LectureNote)-[:ON]->(:Lecture {id: $lectureId})
     RETURN n.id AS id, n.t AS t, n.text AS text, n.createdAt AS createdAt, n.updatedAt AS updatedAt
     ORDER BY t`,
    { lectureId },
  );
}

export function addNote(lectureId: string, t: number, text: string): string {
  const id = randomUUID();
  q(
    `MATCH (l:Lecture {id: $lectureId})
     CREATE (:LectureNote {id: $id, t: $t, text: $text, createdAt: $at, updatedAt: $at})-[:ON]->(l)`,
    { lectureId, id, t, text, at: now() },
  );
  return id;
}

export function updateNote(id: string, text: string, t?: number) {
  q(
    `MATCH (n:LectureNote {id: $id})
     SET n.text = $text, n.t = CASE WHEN $t IS NULL THEN n.t ELSE $t END, n.updatedAt = $at`,
    { id, text, t: t ?? null, at: now() },
  );
}

export function deleteNote(id: string) {
  q("MATCH (n:LectureNote {id: $id}) DETACH DELETE n", { id });
}

// ---------- Cards and spaced repetition ----------

export type Rating = "again" | "hard" | "good" | "easy";

export interface CardRow {
  id: string;
  lectureId: string;
  lectureTitle: string;
  videoId: string;
  question: string;
  answer: string;
  quote: string;
  t: number | null;
  verified: boolean;
  kind: string;
  interval: number;
  ease: number;
  reps: number;
  lapses: number;
  nextReview: string;
  lastReview: string | null;
  createdAt: string;
}

const CARD_FIELDS = `k.id AS id, l.id AS lectureId, l.title AS lectureTitle, l.videoId AS videoId,
  k.question AS question, k.answer AS answer, k.quote AS quote, k.t AS t, k.verified AS verified, k.kind AS kind,
  k.interval AS interval, k.ease AS ease, k.reps AS reps, k.lapses AS lapses,
  k.nextReview AS nextReview, k.lastReview AS lastReview, k.createdAt AS createdAt`;

export function listCards(lectureId: string): CardRow[] {
  return q<CardRow>(
    `MATCH (k:Card)-[:FROM]->(l:Lecture {id: $lectureId}) RETURN ${CARD_FIELDS} ORDER BY t`,
    { lectureId },
  );
}

/** Due cards of one course, or of all courses; oldest due first, then lecture order. */
export function dueCards(courseId?: string): CardRow[] {
  return q<CardRow>(
    `MATCH (c:Course)-[:HAS_LECTURE]->(l:Lecture)<-[:FROM]-(k:Card)
     WHERE k.nextReview <= $now AND ($courseId IS NULL OR c.id = $courseId)
     RETURN ${CARD_FIELDS}, l.idx AS idx
     ORDER BY nextReview, idx, t`,
    { now: now(), courseId: courseId ?? null },
  );
}

export function dueCardCount(): number {
  return q1<{ n: number }>("MATCH (k:Card) WHERE k.nextReview <= $now RETURN count(k) AS n", { now: now() })?.n ?? 0;
}

export function addCards(
  lectureId: string,
  cards: { question: string; answer: string; quote: string; t: number | null; verified: boolean; kind: string }[],
) {
  const at = now();
  tx(() => {
    for (const c of cards)
      q(
        `MATCH (l:Lecture {id: $lectureId})
         CREATE (:Card {id: $id, question: $question, answer: $answer, quote: $quote, t: $t, verified: $verified,
                 kind: $kind, interval: 0, ease: 2.5, reps: 0, lapses: 0, nextReview: $at, lastReview: null,
                 createdAt: $at})-[:FROM]->(l)`,
        { lectureId, id: randomUUID(), ...c, at },
      );
  });
}

export function updateCard(id: string, question: string, answer: string) {
  q("MATCH (k:Card {id: $id}) SET k.question = $question, k.answer = $answer", { id, question, answer });
}

export function deleteCard(id: string) {
  q("MATCH (k:Card {id: $id}) DETACH DELETE k", { id });
}

/** Ten minutes, in days: the step for a card that the learner forgot. */
const RELEARN = 10 / 1440;

/**
 * SM-2 style scheduling with four ratings. The interval is in days; "ease" grows with
 * easy answers and shrinks with hard ones and lapses (minimum 1.3).
 */
export function nextState(card: Pick<CardRow, "interval" | "ease" | "reps" | "lapses">, rating: Rating) {
  let { interval, ease, reps, lapses } = card;
  switch (rating) {
    case "again":
      lapses += 1;
      reps = 0;
      ease = Math.max(1.3, ease - 0.2);
      interval = RELEARN;
      break;
    case "hard":
      ease = Math.max(1.3, ease - 0.15);
      interval = reps === 0 ? 0.5 : Math.max(1, interval * 1.2);
      reps += 1;
      break;
    case "good":
      interval = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(interval + 1, interval * ease);
      reps += 1;
      break;
    case "easy":
      ease += 0.15;
      interval = reps === 0 ? 4 : Math.max(interval + 2, interval * ease * 1.3);
      reps += 1;
      break;
  }
  return { interval: Math.round(interval * 1000) / 1000, ease: Math.round(ease * 100) / 100, reps, lapses };
}

export function previewIntervals(card: Pick<CardRow, "interval" | "ease" | "reps" | "lapses">) {
  return Object.fromEntries(
    (["again", "hard", "good", "easy"] as Rating[]).map((r) => [r, nextState(card, r).interval]),
  ) as Record<Rating, number>;
}

export function reviewCard(id: string, rating: Rating, answer: string) {
  const card = q1<CardRow>(
    "MATCH (k:Card {id: $id}) RETURN k.interval AS interval, k.ease AS ease, k.reps AS reps, k.lapses AS lapses",
    { id },
  );
  if (!card) return null;
  const next = nextState(card, rating);
  q(
    `MATCH (k:Card {id: $id})
     SET k.interval = $interval, k.ease = $ease, k.reps = $reps, k.lapses = $lapses,
         k.nextReview = $next, k.lastReview = $at, k.lastRating = $rating, k.lastAnswer = $answer`,
    { id, ...next, next: daysFromNow(next.interval), at: now(), rating, answer },
  );
  return next;
}

export type { Cue };
