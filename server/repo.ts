import { randomUUID } from "node:crypto";
import { q, q1, tx } from "./db.ts";
import type { Critique, Extraction, Grade } from "./llm.ts";
import { buildTermIndex, mentionedKeys } from "../shared/terms.ts";
import * as tracker from "./tracker.ts";

/**
 * Knowledge graph model
 *
 *   (:Source)-[:HAS_SECTION]->(:Section)
 *   (:Source)-[:USES {importance, lesson}]->(:Concept)
 *   (:Lecture)-[:USES {importance, t}]->(:Concept)        (server/courses.ts)
 *   (:Concept)-[:PREREQUISITE_OF]->(:Concept)
 *   (:Concept)-[:RELATED {type}]->(:Concept)
 *   (:Note {kind})-[:ABOUT]->(:Concept | :Source)
 *
 * Concepts are shared across sources (merged by `key`), so every new paper
 * attaches to what the learner already knows.
 */

export type Mastery = tracker.Mastery;
export const MASTERY_ORDER: Mastery[] = ["unknown", "familiar", "understood", "mastered"];

export function conceptKey(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/ /g, "-");
}

const now = () => new Date().toISOString();

// ---------- Profile ----------

export function getProfile() {
  return q1<{ background: string }>("MATCH (p:Profile {id: 'me'}) RETURN p.background AS background") ?? {
    background: "",
  };
}

export function setProfile(background: string) {
  q("MATCH (p:Profile {id: 'me'}) SET p.background = $background", { background });
}

// ---------- Sources ----------

export function createSource(filename: string): string {
  const id = randomUUID();
  q("CREATE (:Source {id: $id, filename: $filename, title: $filename, status: 'processing', addedAt: $at})", {
    id,
    filename,
    at: now(),
  });
  return id;
}

/** The parser that made the paper's text (mineru, docling, unpdf). */
export function setSourceParser(id: string, parser: string) {
  q("MATCH (s:Source {id: $id}) SET s.parser = $parser", { id, parser });
}

export function markSourceFailed(id: string, error: string) {
  q("MATCH (s:Source {id: $id}) SET s.status = 'failed', s.error = $error", { id, error });
}

export function saveExtraction(sourceId: string, ex: Extraction) {
  tx(() => {
    q(
      `MATCH (s:Source {id: $id})
       SET s.title = $title, s.authors = $authors, s.year = $year, s.field = $field, s.tldr = $tldr,
           s.problem = $problem, s.contribution = $contribution, s.whyItMatters = $whyItMatters,
           s.status = 'ready', s.error = null`,
      {
        id: sourceId,
        title: ex.title,
        authors: ex.authors,
        year: ex.year,
        field: ex.field,
        tldr: ex.tldr,
        problem: ex.problem,
        contribution: ex.contribution,
        whyItMatters: ex.whyItMatters,
      },
    );

    q(
      `MATCH (s:Source {id: $id})
       UNWIND $sections AS sec
       CREATE (s)-[:HAS_SECTION]->(:Section {id: sec.id, idx: sec.idx, title: sec.title, pages: sec.pages,
                                             gist: sec.gist, guidingQuestion: sec.guidingQuestion})`,
      { id: sourceId, sections: ex.sections.map((s, idx) => ({ ...s, idx, id: randomUUID() })) },
    );

    linkConcepts("Source", sourceId, ex.concepts);
  });
}

type ExtractedConcept = Extraction["concepts"][number];

/**
 * Merge extracted concepts into the shared graph and link them to their owner (a paper or a
 * lecture): (owner)-[:USES {importance, ...}]->(:Concept), plus prerequisite and related edges
 * between concepts of the list. Call it inside a transaction. `extra` adds properties to USES.
 */
export function linkConcepts(
  label: "Source" | "Lecture",
  ownerId: string,
  concepts: ExtractedConcept[],
  extra: (c: ExtractedConcept) => Record<string, unknown> = () => ({}),
) {
  const keyOf = (name: string) => conceptKey(name);
  const names = new Set(concepts.map((c) => keyOf(c.name)));
  const known = (name: string) => names.has(keyOf(name));
  q(
    `MATCH (s:${label} {id: $id})
     UNWIND $concepts AS it
     MERGE (c:Concept {key: it.key})
       ON CREATE SET c.name = it.name, c.definition = it.definition, c.mastery = 'unknown', c.createdAt = $at
     MERGE (s)-[u:USES]->(c)
     SET u += it.props`,
    {
      id: ownerId,
      at: now(),
      concepts: concepts.map((c) => ({
        key: keyOf(c.name),
        name: c.name,
        definition: c.definition,
        props: { importance: c.importance, ...extra(c) },
      })),
    },
  );

  const prereqs = concepts.flatMap((c) =>
    c.prerequisites
      .filter((p) => known(p) && keyOf(p) !== keyOf(c.name))
      .map((p) => ({ from: keyOf(p), to: keyOf(c.name) })),
  );
  q(
    `UNWIND $edges AS e
     MATCH (a:Concept {key: e.from}), (b:Concept {key: e.to})
     MERGE (a)-[:PREREQUISITE_OF]->(b)`,
    { edges: prereqs },
  );

  const related = concepts.flatMap((c) =>
    c.related
      .filter((r) => known(r.name) && keyOf(r.name) !== keyOf(c.name))
      .map((r) => ({ from: keyOf(c.name), to: keyOf(r.name), type: r.type })),
  );
  q(
    `UNWIND $edges AS e
     MATCH (a:Concept {key: e.from}), (b:Concept {key: e.to})
     MERGE (a)-[r:RELATED]->(b)
     SET r.type = e.type`,
    { edges: related },
  );
}

/** Drop concepts that no paper or lecture uses and the learner never worked on. */
export function dropUnusedConcepts() {
  q(
    `MATCH (c:Concept)
     WHERE NOT (c)<-[:USES]-() AND NOT (c)<-[:ABOUT]-(:Note) AND c.mastery = 'unknown'
     DETACH DELETE c`,
  );
}

export function listSources() {
  return q(
    `MATCH (s:Source)
     OPTIONAL MATCH (s)-[:USES]->(c:Concept)
     WITH s, count(c) AS total,
          sum(CASE WHEN c.mastery IN ['understood', 'mastered'] THEN 1 ELSE 0 END) AS understood
     RETURN s.id AS id, s.title AS title, s.authors AS authors, s.year AS year, s.field AS field,
            s.tldr AS tldr, s.status AS status, s.error AS error, s.addedAt AS addedAt,
            total, understood
     ORDER BY addedAt DESC`,
  );
}

export function getSourceRecord(id: string) {
  return q1<{ id: string; filename: string; title: string; tldr: string; status: string }>(
    "MATCH (s:Source {id: $id}) RETURN s.id AS id, s.filename AS filename, s.title AS title, s.tldr AS tldr, s.status AS status",
    { id },
  );
}

export function getSource(id: string) {
  const source = q1<{ s: Record<string, unknown> }>("MATCH (s:Source {id: $id}) RETURN s {.*} AS s", { id })?.s;
  if (!source) return undefined;
  const sections = q(
    "MATCH (:Source {id: $id})-[:HAS_SECTION]->(x:Section) RETURN x {.*} AS x ORDER BY x.idx",
    { id },
  ).map((r) => r.x);
  const concepts = q<{
    key: string;
    name: string;
    definition: string;
    mastery: Mastery;
    importance: "core" | "supporting" | "background";
    prerequisites: string[];
    hasLesson: boolean;
  }>(
    `MATCH (:Source {id: $id})-[u:USES]->(c:Concept)
     OPTIONAL MATCH (p:Concept)-[:PREREQUISITE_OF]->(c)
     WITH c, u, collect(p.key) AS prerequisites
     RETURN c.key AS key, c.name AS name, c.definition AS definition, c.mastery AS mastery,
            u.importance AS importance, prerequisites, c.lesson IS NOT NULL AS hasLesson`,
    { id },
  );
  const notes = q(
    `MATCH (n:Note)-[:ABOUT]->(:Source {id: $id})
     RETURN n {.*} AS n ORDER BY n.createdAt DESC`,
    { id },
  ).map((r) => r.n);
  return { source, sections, concepts, notes };
}

/** Remove extracted content (for a retry), but keep the source node and the learner's notes. */
export function deleteSourceContent(id: string) {
  tx(() => {
    q(
      `MATCH (s:Source {id: $id})
       SET s.status = 'processing', s.error = null
       WITH s
       OPTIONAL MATCH (s)-[:HAS_SECTION|MAKES]->(x)
       DETACH DELETE x`,
      { id },
    );
    q("MATCH (:Source {id: $id})-[u:USES]->(:Concept) DELETE u", { id });
  });
}

export function deleteSource(id: string) {
  tx(() => {
    q(
      `MATCH (s:Source {id: $id})
       OPTIONAL MATCH (s)-[:HAS_SECTION|MAKES]->(x)
       OPTIONAL MATCH (n:Note)-[:ABOUT]->(s)
       DETACH DELETE x, n, s`,
      { id },
    );
    dropUnusedConcepts();
  });
}

// ---------- Concepts ----------

export function listConceptNames(): string[] {
  return q<{ name: string }>("MATCH (c:Concept) RETURN c.name AS name ORDER BY name").map((r) => r.name);
}

export interface Vocabulary {
  /** Understood or mastered: the lesson can use these terms freely. */
  known: string[];
  /** Familiar: heard of, not yet checked. Use with a short reminder. */
  partial: string[];
  /** Not known yet, with the definition from the graph. `later` = comes after this concept in the path. */
  unknown: { name: string; definition: string; later: boolean }[];
}

/**
 * What the learner knows, for one concept (and paper): the terms a lesson about it can use freely,
 * the terms it must explain in place, and which of those come later in the learning path.
 */
export function vocabulary(key: string, sourceId?: string): Vocabulary {
  const later = new Set(
    q<{ key: string }>(
      "MATCH (:Concept {key: $key})-[:PREREQUISITE_OF*1..4]->(d:Concept) RETURN DISTINCT d.key AS key",
      { key },
    ).map((r) => r.key),
  );
  // Nearby concepts: the paper's concepts, plus this concept's graph neighbours.
  const nearby = q<{ key: string; name: string; definition: string; mastery: Mastery }>(
    `MATCH (c:Concept)
     WHERE c.key <> $key AND (
       ($sourceId IS NOT NULL AND (:Source {id: $sourceId})-[:USES]->(c))
       OR (c)-[:PREREQUISITE_OF|RELATED]-(:Concept {key: $key})
       OR c.key IN $later)
     RETURN DISTINCT c.key AS key, c.name AS name, c.definition AS definition, c.mastery AS mastery
     ORDER BY name`,
    { key, sourceId: sourceId ?? null, later: [...later] },
  );
  return {
    known: q<{ name: string }>(
      "MATCH (c:Concept) WHERE c.mastery IN ['understood', 'mastered'] RETURN c.name AS name ORDER BY name",
    ).map((r) => r.name),
    partial: nearby.filter((c) => c.mastery === "familiar").map((c) => c.name),
    unknown: nearby
      .filter((c) => c.mastery === "unknown")
      .map((c) => ({ name: c.name, definition: c.definition, later: later.has(c.key) })),
  };
}

/** The paper part of a lesson opens only when the learner understands this share of the concepts it uses. */
export const READY_SHARE = 0.8;

export interface Readiness {
  /** The concepts the paper part uses: graph neighbours in this paper, plus the ones its text mentions. */
  required: { key: string; name: string; mastery: Mastery; later: boolean }[];
  known: number;
  total: number;
  share: number;
  threshold: number;
  ready: boolean;
}

/**
 * Hard lock for "In this paper": with many unknown concepts, a paper part is mostly in-place
 * explanations and teaches little (mastery learning: the parts before the whole). Before the part
 * exists, the app counts the concept's neighbours that this paper uses; after, it also counts every
 * concept that the text mentions. Known = understood or mastered.
 */
export function readiness(key: string, sourceId: string, partText?: string): Readiness {
  const keys = new Set(
    q<{ key: string }>(
      `MATCH (:Concept {key: $key})-[:PREREQUISITE_OF|RELATED]-(n:Concept)<-[:USES]-(:Source {id: $sourceId})
       RETURN DISTINCT n.key AS key`,
      { key, sourceId },
    ).map((r) => r.key),
  );
  if (partText) for (const k of mentionedKeys(partText, buildTermIndex(allTerms()))) keys.add(k);
  keys.delete(key);
  const later = new Set(
    q<{ key: string }>(
      "MATCH (:Concept {key: $key})-[:PREREQUISITE_OF*1..4]->(d:Concept) RETURN DISTINCT d.key AS key",
      { key },
    ).map((r) => r.key),
  );
  const rows = q<{ key: string; name: string; mastery: Mastery }>(
    "MATCH (c:Concept) WHERE c.key IN $keys RETURN c.key AS key, c.name AS name, c.mastery AS mastery",
    { keys: [...keys] },
  );
  const isKnown = (m: Mastery) => m === "understood" || m === "mastered";
  const required = rows
    .map((r) => ({ ...r, later: later.has(r.key) }))
    // Not-known first, then prerequisites before later concepts, then by name.
    .sort((a, b) => +isKnown(a.mastery) - +isKnown(b.mastery) || +a.later - +b.later || a.name.localeCompare(b.name));
  const known = required.filter((r) => isKnown(r.mastery)).length;
  const share = required.length ? known / required.length : 1;
  return { required, known, total: required.length, share, threshold: READY_SHARE, ready: share >= READY_SHARE };
}

/** All concepts, for term linking in the UI. */
export function allTerms() {
  return q<{ key: string; name: string; definition: string; mastery: Mastery }>(
    "MATCH (c:Concept) RETURN c.key AS key, c.name AS name, c.definition AS definition, c.mastery AS mastery",
  );
}

export function understoodConceptNames(): string[] {
  return q<{ name: string }>(
    "MATCH (c:Concept) WHERE c.mastery IN ['understood', 'mastered'] RETURN c.name AS name ORDER BY name",
  ).map((r) => r.name);
}

/**
 * The general lesson lives on the Concept node (shared by all papers). The paper part of a lesson
 * ("in this paper", an example in the paper's notation, paper citations) lives on the paper's
 * USES relationship, one for each paper.
 */
export function getConcept(key: string, sourceId?: string) {
  const concept = q1<{ c: { name: string; definition: string; lesson?: string } & Record<string, unknown> }>(
    "MATCH (c:Concept {key: $key}) RETURN c {.*} AS c",
    { key },
  )?.c;
  if (!concept) return undefined;
  const link = (cypher: string) => q(cypher, { key });
  return {
    concept: { ...concept, lesson: concept.lesson ? JSON.parse(String(concept.lesson)) : null },
    prerequisites: link(
      "MATCH (p:Concept)-[:PREREQUISITE_OF]->(:Concept {key: $key}) RETURN p.key AS key, p.name AS name, p.mastery AS mastery ORDER BY name",
    ),
    dependents: link(
      "MATCH (:Concept {key: $key})-[:PREREQUISITE_OF]->(d:Concept) RETURN d.key AS key, d.name AS name, d.mastery AS mastery ORDER BY name",
    ),
    related: link(
      `MATCH (:Concept {key: $key})-[r:RELATED]-(o:Concept)
       RETURN DISTINCT o.key AS key, o.name AS name, o.mastery AS mastery, r.type AS type ORDER BY name`,
    ),
    sources: link(
      `MATCH (s:Source)-[u:USES]->(:Concept {key: $key})
       RETURN s.id AS id, s.title AS title, u.importance AS importance, u.lesson IS NOT NULL AS hasPaperPart
       ORDER BY title`,
    ),
    paperPart: sourceId ? getPaperPart(key, sourceId) : null,
    attempts: link(
      `MATCH (n:Note {kind: 'explanation'})-[:ABOUT]->(:Concept {key: $key})
       RETURN n {.*} AS n ORDER BY n.createdAt DESC`,
    ).map((r) => ({ ...(r.n as Record<string, unknown>), grade: JSON.parse(String((r.n as { grade: string }).grade)) })),
  };
}

/** Self-ratings from Diagnose. Each one is logged as a rating event and sets the belief (a claim, not evidence). */
export function setMastery(ratings: { key: string; mastery: Mastery }[]) {
  tx(() => {
    for (const r of ratings) {
      const at = now();
      const row = beliefRow(r.key);
      if (!row) continue;
      const belief = tracker.apply(toBelief(row), { kind: "rating", at, mastery: r.mastery });
      q(
        "MATCH (c:Concept {key: $key}) CREATE (:Attempt {id: $id, kind: 'rating', at: $at, mastery: $mastery, pAfter: $p})-[:ON]->(c)",
        { key: r.key, id: randomUUID(), at, mastery: r.mastery, p: belief.p },
      );
      saveBelief(r.key, belief);
    }
  });
}

export function getPaperPart(key: string, sourceId: string) {
  const row = q1<{ lesson: string | null }>(
    "MATCH (:Source {id: $sourceId})-[u:USES]->(:Concept {key: $key}) RETURN u.lesson AS lesson",
    { key, sourceId },
  );
  return row?.lesson ? JSON.parse(row.lesson) : null;
}

export function sourceUsesConcept(key: string, sourceId: string): boolean {
  return !!q1("MATCH (:Source {id: $sourceId})-[:USES]->(:Concept {key: $key}) RETURN 1 AS x", { key, sourceId });
}

export function savePaperPart(key: string, sourceId: string, part: object) {
  q("MATCH (:Source {id: $sourceId})-[u:USES]->(:Concept {key: $key}) SET u.lesson = $lesson", {
    key,
    sourceId,
    lesson: JSON.stringify(part),
  });
}

/**
 * One-time move of lessons made before the split: "inThisPaper" and its paper citations go to the
 * USES relationship of the paper the lesson was made for. The rest stays on the Concept node.
 * Citations to the paper inside the general text keep their [cN] markers and their link to that paper.
 */
export function migrateLessons() {
  const rows = q<{ key: string; lesson: string; src: string | null }>(
    "MATCH (c:Concept) WHERE c.lesson IS NOT NULL RETURN c.key AS key, c.lesson AS lesson, c.lessonSource AS src",
  );
  let moved = 0;
  for (const r of rows) {
    const lesson = JSON.parse(r.lesson) as Record<string, unknown> & {
      inThisPaper?: string;
      evidence?: { n: number; kind: string }[];
    };
    if (!("inThisPaper" in lesson)) continue;
    const { inThisPaper = "", ...general } = lesson;
    tx(() => {
      if (r.src && inThisPaper.trim() && sourceUsesConcept(r.key, r.src)) {
        const paperNs = new Set((lesson.evidence ?? []).filter((e) => e.kind === "paper").map((e) => e.n));
        savePaperPart(r.key, r.src, {
          inThisPaper: inThisPaper.replace(/\[c(\d+)\]/g, (m, n: string) => (paperNs.has(Number(n)) ? `[p${n}]` : m)),
          paperExample: "",
          evidence: (lesson.evidence ?? []).filter((e) => e.kind === "paper"),
          grounded: !!lesson.grounded,
          sourceId: r.src,
          createdAt: now(),
        });
      }
      q("MATCH (c:Concept {key: $key}) SET c.lesson = $lesson", { key: r.key, lesson: JSON.stringify(general) });
    });
    moved++;
  }
  if (moved) console.log(`Moved the paper part of ${moved} lessons to their papers.`);
}

export function saveLesson(key: string, lesson: object, sourceId: string | null) {
  q(
    `MATCH (c:Concept {key: $key})
     SET c.lesson = $lesson, c.lessonSource = $sourceId,
         c.mastery = CASE WHEN c.mastery = 'unknown' THEN 'familiar' ELSE c.mastery END`,
    { key, lesson: JSON.stringify(lesson), sourceId },
  );
}

// ---------- Knowledge tracking (see tracker.ts) ----------
//
//   (:Attempt {kind: attempt|rating, at, score, level, mastery, pAfter, noteId, sourceId})-[:ON]->(:Concept)
//
// The Attempt log is the source of truth. The belief on the Concept (pKnown, obs, beliefAt, masteredAt,
// stability, lastAttemptAt, lastScore, dueAt, dueKind, mastery) is derived and can be rebuilt with rebuildBeliefs().

const BELIEF_COLS = `c.pKnown AS pKnown, c.obs AS obs, c.beliefAt AS beliefAt, c.masteredAt AS masteredAt,
  c.stability AS stability, c.lastAttemptAt AS lastAttemptAt, c.lastScore AS lastScore,
  c.selfRated AS selfRated, c.mastery AS mastery`;

type BeliefRow = {
  pKnown: number | null;
  obs: number | null;
  beliefAt: string | null;
  masteredAt: string | null;
  stability: number | null;
  lastAttemptAt: string | null;
  lastScore: number | null;
  selfRated: boolean | null;
  mastery: Mastery;
};

const beliefRow = (key: string) => q1<BeliefRow>(`MATCH (c:Concept {key: $key}) RETURN ${BELIEF_COLS}`, { key });

/** A concept without a stored belief has no evidence yet. */
function toBelief(r: BeliefRow): tracker.Belief {
  if (r.pKnown == null) return tracker.newBelief();
  return {
    p: r.pKnown,
    n: r.obs ?? 0,
    at: r.beliefAt,
    masteredAt: r.masteredAt,
    stability: r.stability,
    lastAttemptAt: r.lastAttemptAt,
    lastScore: r.lastScore,
    selfRated: !!r.selfRated,
    mastery: r.mastery,
  };
}

function saveBelief(key: string, b: tracker.Belief) {
  const due = tracker.due(b);
  q(
    `MATCH (c:Concept {key: $key})
     SET c.pKnown = $p, c.obs = $n, c.beliefAt = $at, c.masteredAt = $masteredAt, c.stability = $stability,
         c.lastAttemptAt = $lastAttemptAt, c.lastScore = $lastScore, c.selfRated = $selfRated,
         c.mastery = $mastery, c.dueAt = $dueAt, c.dueKind = $dueKind, c.updatedAt = $at`,
    {
      key,
      p: b.p,
      n: b.n,
      at: b.at,
      masteredAt: b.masteredAt,
      stability: b.stability,
      lastAttemptAt: b.lastAttemptAt,
      lastScore: b.lastScore,
      selfRated: b.selfRated,
      mastery: b.mastery,
      dueAt: due?.at ?? null,
      dueKind: due?.kind ?? null,
    },
  );
}

/** Log an explain-back answer and update the belief. Returns the belief before and after. */
export function recordAttempt(
  key: string,
  prompt: string,
  answer: string,
  grade: Pick<Grade, "level"> & { sourceId?: string | null },
) {
  const row = beliefRow(key);
  const before = row ? toBelief(row) : tracker.newBelief();
  const at = now();
  const score = tracker.LEVEL_SCORE[grade.level];
  const after = tracker.apply(before, { kind: "attempt", at, score });
  const noteId = randomUUID();
  tx(() => {
    q(
      `MATCH (c:Concept {key: $key})
       CREATE (n:Note {id: $id, kind: 'explanation', prompt: $prompt, text: $answer, grade: $grade, createdAt: $at})-[:ABOUT]->(c)
       SET c.explanation = CASE WHEN $good THEN $answer ELSE c.explanation END`,
      {
        key,
        id: noteId,
        prompt,
        answer,
        grade: JSON.stringify(grade),
        at,
        good: grade.level === "solid" || grade.level === "excellent",
      },
    );
    q(
      `MATCH (c:Concept {key: $key})
       CREATE (:Attempt {id: $id, kind: 'attempt', at: $at, score: $score, level: $level, pAfter: $p,
                         noteId: $noteId, sourceId: $sourceId, review: $review})-[:ON]->(c)`,
      {
        key,
        id: randomUUID(),
        at,
        score,
        level: grade.level,
        p: after.p,
        noteId,
        sourceId: grade.sourceId ?? null,
        review: !!before.masteredAt,
      },
    );
    saveBelief(key, after);
  });
  const due = tracker.due(after);
  return { pBefore: before.p, p: after.p, mastery: after.mastery, mastered: !!after.masteredAt, wasReview: !!before.masteredAt, dueAt: due?.at ?? null, dueKind: due?.kind ?? null };
}

/** Concepts that are due: mastered concepts whose predicted recall is under the bar, and concepts to practise again. */
export function dueReviews() {
  return q(
    `MATCH (c:Concept)
     WHERE c.dueAt IS NOT NULL AND c.dueAt <= $now
     RETURN c.key AS key, c.name AS name, c.definition AS definition, c.mastery AS mastery,
            c.dueAt AS nextReview, c.dueKind AS kind
     ORDER BY nextReview`,
    { now: now() },
  );
}

/** Every concept: the due ones first (oldest first), then the others by next due time, then those without one. */
export function allReviews() {
  const at = now();
  const rows = q<{ key: string; name: string; definition: string; mastery: string; nextReview: string | null; kind: string | null }>(
    `MATCH (c:Concept)
     RETURN c.key AS key, c.name AS name, c.definition AS definition, c.mastery AS mastery,
            c.dueAt AS nextReview, c.dueKind AS kind`,
  );
  const rank = (r: { nextReview: string | null }) => (r.nextReview == null ? 2 : r.nextReview <= at ? 0 : 1);
  return rows
    .map((r) => ({ ...r, due: r.nextReview != null && r.nextReview <= at }))
    .sort((a, b) => rank(a) - rank(b) || (a.nextReview ?? "").localeCompare(b.nextReview ?? "") || a.name.localeCompare(b.name));
}

/** Rebuild the belief of each concept (or of the given concepts) from its attempt log. Returns the count. */
export function rebuildBeliefs(only?: Set<string>): number {
  const rows = q<{ key: string; kind: "attempt" | "rating"; at: string; score: number | null; mastery: Mastery | null }>(
    `MATCH (a:Attempt)-[:ON]->(c:Concept)
     RETURN c.key AS key, a.kind AS kind, a.at AS at, a.score AS score, a.mastery AS mastery
     ORDER BY at`,
  );
  const byKey = new Map<string, tracker.TrackEvent[]>();
  for (const r of rows) {
    if (only && !only.has(r.key)) continue;
    const list = byKey.get(r.key) ?? [];
    list.push(
      r.kind === "rating"
        ? { kind: "rating", at: r.at, mastery: r.mastery ?? "unknown" }
        : { kind: "attempt", at: r.at, score: r.score ?? 0 },
    );
    byKey.set(r.key, list);
  }
  tx(() => {
    for (const [key, events] of byKey) saveBelief(key, tracker.replay(events));
  });
  return byKey.size;
}

/**
 * One-time move of data made before the tracker: each graded explanation (Note) becomes an Attempt,
 * and a self-rating that is still the latest word becomes a rating. Then the belief is rebuilt.
 */
export function backfillAttempts() {
  const have = new Set(q<{ key: string }>("MATCH (:Attempt)-[:ON]->(c:Concept) RETURN DISTINCT c.key AS key").map((r) => r.key));
  const notes = q<{ key: string; id: string; at: string; grade: string; sourceId: string | null }>(
    `MATCH (n:Note {kind: 'explanation'})-[:ABOUT]->(c:Concept)
     RETURN c.key AS key, n.id AS id, n.createdAt AS at, n.grade AS grade`,
  );
  const rated = q<{ key: string; mastery: Mastery; at: string | null }>(
    "MATCH (c:Concept) WHERE c.selfRated = true RETURN c.key AS key, c.mastery AS mastery, c.updatedAt AS at",
  );
  const touched = new Set<string>();
  tx(() => {
    for (const n of notes) {
      if (have.has(n.key)) continue;
      const g = JSON.parse(n.grade) as { level?: tracker.Level; sourceId?: string | null };
      if (!g.level || !(g.level in tracker.LEVEL_SCORE)) continue;
      q(
        `MATCH (c:Concept {key: $key})
         CREATE (:Attempt {id: $id, kind: 'attempt', at: $at, score: $score, level: $level, noteId: $noteId, sourceId: $sourceId})-[:ON]->(c)`,
        { key: n.key, id: randomUUID(), at: n.at, score: tracker.LEVEL_SCORE[g.level], level: g.level, noteId: n.id, sourceId: g.sourceId ?? null },
      );
      touched.add(n.key);
    }
    for (const r of rated) {
      if (have.has(r.key)) continue;
      q("MATCH (c:Concept {key: $key}) CREATE (:Attempt {id: $id, kind: 'rating', at: $at, mastery: $mastery})-[:ON]->(c)", {
        key: r.key,
        id: randomUUID(),
        at: r.at ?? now(),
        mastery: r.mastery,
      });
      touched.add(r.key);
    }
  });
  if (touched.size) {
    rebuildBeliefs(touched);
    console.log(`Built the knowledge belief of ${touched.size} concepts from their answers.`);
  }
}

/** Every concept with evidence, with its belief now (after decay), recall and next due time. */
export function progress() {
  const rows = q<BeliefRow & { key: string; name: string; dueAt: string | null; dueKind: string | null }>(
    `MATCH (c:Concept) WHERE c.pKnown IS NOT NULL
     RETURN c.key AS key, c.name AS name, c.dueAt AS dueAt, c.dueKind AS dueKind, ${BELIEF_COLS}`,
  );
  const at = now();
  return rows.map((r) => {
    const b = toBelief(r);
    return {
      key: r.key,
      name: r.name,
      mastery: b.mastery,
      selfRated: b.selfRated,
      attempts: b.n,
      p: b.p,
      pNow: tracker.pNow(b, at),
      recall: tracker.recall(b, at),
      stability: b.stability,
      masteredAt: b.masteredAt,
      lastAttemptAt: b.lastAttemptAt,
      dueAt: r.dueAt,
      dueKind: r.dueKind,
    };
  });
}

/** The attempt log of one concept, newest first. */
export function attemptLog(key: string) {
  return q(
    `MATCH (a:Attempt)-[:ON]->(:Concept {key: $key})
     RETURN a.id AS id, a.kind AS kind, a.at AS at, a.score AS score, a.level AS level,
            a.mastery AS mastery, a.pAfter AS pAfter, a.review AS review, a.sourceId AS sourceId
     ORDER BY at DESC`,
    { key },
  );
}

export function saveSummary(sourceId: string, summary: string, critique: Critique) {
  q(
    `MATCH (s:Source {id: $sourceId})
     CREATE (:Note {id: $id, kind: 'summary', text: $summary, critique: $critique, createdAt: $at})-[:ABOUT]->(s)`,
    { sourceId, id: randomUUID(), summary, critique: JSON.stringify(critique), at: now() },
  );
}

// ---------- Whole graph ----------

export function fullGraph() {
  const concepts = q(
    `MATCH (c:Concept)
     OPTIONAL MATCH (s)-[:USES]->(c)
     RETURN c.key AS id, c.name AS name, c.mastery AS mastery, count(s) AS sources`,
  );
  // Papers, and lectures with a concept map ("lecture:<id>", so the page can open the lecture).
  const sources = [
    ...q("MATCH (s:Source {status: 'ready'}) RETURN s.id AS id, s.title AS name"),
    ...q<{ id: string; name: string }>("MATCH (l:Lecture)-[:USES]->(:Concept) RETURN DISTINCT l.id AS id, l.title AS name").map(
      (l) => ({ ...l, id: `lecture:${l.id}` }),
    ),
  ];
  const links = [
    ...q("MATCH (a:Concept)-[:PREREQUISITE_OF]->(b:Concept) RETURN a.key AS source, b.key AS target, 'prerequisite' AS type"),
    ...q("MATCH (a:Concept)-[:RELATED]->(b:Concept) RETURN a.key AS source, b.key AS target, 'related' AS type"),
    ...q(
      "MATCH (s:Source {status: 'ready'})-[u:USES]->(c:Concept) WHERE u.importance = 'core' RETURN s.id AS source, c.key AS target, 'uses' AS type",
    ),
    ...q<{ source: string; target: string; type: string }>(
      "MATCH (l:Lecture)-[u:USES]->(c:Concept) WHERE u.importance = 'core' RETURN l.id AS source, c.key AS target, 'uses' AS type",
    ).map((r) => ({ ...r, source: `lecture:${r.source}` })),
  ];
  return {
    nodes: [
      ...concepts.map((c) => ({ ...c, kind: "concept" })),
      ...sources.map((s) => ({ ...s, kind: "source" })),
    ],
    links,
  };
}
