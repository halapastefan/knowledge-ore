import { randomUUID } from "node:crypto";
import { q, q1, tx } from "./db.ts";
import type { Critique, Extraction, Grade } from "./llm.ts";
import { buildTermIndex, mentionedKeys } from "../shared/terms.ts";

/**
 * Knowledge graph model
 *
 *   (:Source)-[:HAS_SECTION]->(:Section)
 *   (:Source)-[:MAKES]->(:Claim)-[:INVOLVES]->(:Concept)
 *   (:Source)-[:USES {importance, lesson}]->(:Concept)
 *   (:Concept)-[:PREREQUISITE_OF]->(:Concept)
 *   (:Concept)-[:RELATED {type}]->(:Concept)
 *   (:Note {kind})-[:ABOUT]->(:Concept | :Source)
 *
 * Concepts are shared across sources (merged by `key`), so every new paper
 * attaches to what the learner already knows.
 */

export type Mastery = "unknown" | "familiar" | "understood" | "mastered";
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
const daysFromNow = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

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
  const names = new Map(ex.concepts.map((c) => [conceptKey(c.name), c.name]));
  const keyOf = (name: string) => conceptKey(name);
  const known = (name: string) => names.has(keyOf(name));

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

    q(
      `MATCH (s:Source {id: $id})
       UNWIND $concepts AS it
       MERGE (c:Concept {key: it.key})
         ON CREATE SET c.name = it.name, c.definition = it.definition, c.mastery = 'unknown', c.createdAt = $at
       MERGE (s)-[u:USES]->(c)
       SET u.importance = it.importance`,
      {
        id: sourceId,
        at: now(),
        concepts: ex.concepts.map((c) => ({
          key: keyOf(c.name),
          name: c.name,
          definition: c.definition,
          importance: c.importance,
        })),
      },
    );

    const prereqs = ex.concepts.flatMap((c) =>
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

    const related = ex.concepts.flatMap((c) =>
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

    q(
      `MATCH (s:Source {id: $id})
       UNWIND $claims AS cl
       CREATE (s)-[:MAKES]->(c:Claim {id: cl.id, idx: cl.idx, text: cl.text, evidence: cl.evidence, strength: cl.strength})
       WITH c, cl
       UNWIND cl.concepts AS k
       MATCH (con:Concept {key: k})
       MERGE (c)-[:INVOLVES]->(con)`,
      {
        id: sourceId,
        claims: ex.claims.map((c, idx) => ({
          id: randomUUID(),
          idx,
          text: c.text,
          evidence: c.evidence,
          strength: c.strength,
          concepts: c.concepts.filter(known).map(keyOf),
        })),
      },
    );
  });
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
  const claims = q(
    `MATCH (:Source {id: $id})-[:MAKES]->(c:Claim)
     OPTIONAL MATCH (c)-[:INVOLVES]->(k:Concept)
     WITH c, collect(k.key) AS concepts
     RETURN c {.*, concepts: concepts} AS c ORDER BY c.idx`,
    { id },
  ).map((r) => r.c);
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
  return { source, sections, claims, concepts, notes };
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
    // Drop concepts that no source uses and the learner never worked on.
    q(
      `MATCH (c:Concept)
       WHERE NOT (c)<-[:USES]-(:Source) AND NOT (c)<-[:ABOUT]-(:Note) AND c.mastery = 'unknown'
       DETACH DELETE c`,
    );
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

export function setMastery(ratings: { key: string; mastery: Mastery }[]) {
  q(
    `UNWIND $ratings AS r
     MATCH (c:Concept {key: r.key})
     SET c.mastery = r.mastery, c.selfRated = true, c.updatedAt = $at`,
    { ratings, at: now() },
  );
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

/** Spaced repetition: a correct explanation pushes the next review further out. */
function schedule(level: Grade["level"], prevInterval: number) {
  switch (level) {
    case "excellent":
      return Math.max(3, Math.round(prevInterval * 3));
    case "solid":
      return Math.max(2, Math.round(prevInterval * 2));
    case "partial":
      return 1;
    case "missing":
      return 0.25;
  }
}

const MASTERY_FROM_GRADE: Record<Grade["level"], Mastery> = {
  missing: "familiar",
  partial: "familiar",
  solid: "understood",
  excellent: "mastered",
};

export function recordAttempt(key: string, prompt: string, answer: string, grade: Pick<Grade, "level"> & object) {
  const prev = q1<{ interval: number | null }>(
    "MATCH (c:Concept {key: $key}) RETURN c.reviewInterval AS interval",
    { key },
  );
  const interval = schedule(grade.level, prev?.interval ?? 1);
  tx(() => {
    q(
      `MATCH (c:Concept {key: $key})
       CREATE (n:Note {id: $id, kind: 'explanation', prompt: $prompt, text: $answer, grade: $grade, createdAt: $at})-[:ABOUT]->(c)
       SET c.mastery = $mastery, c.selfRated = false, c.reviewInterval = $interval, c.nextReview = $next,
           c.updatedAt = $at, c.explanation = CASE WHEN $good THEN $answer ELSE c.explanation END`,
      {
        key,
        id: randomUUID(),
        prompt,
        answer,
        grade: JSON.stringify(grade),
        at: now(),
        mastery: MASTERY_FROM_GRADE[grade.level],
        interval,
        next: daysFromNow(interval),
        good: grade.level === "solid" || grade.level === "excellent",
      },
    );
  });
}

export function dueReviews() {
  return q(
    `MATCH (c:Concept)
     WHERE c.nextReview IS NOT NULL AND c.nextReview <= $now
     RETURN c.key AS key, c.name AS name, c.definition AS definition, c.mastery AS mastery, c.nextReview AS nextReview
     ORDER BY nextReview`,
    { now: now() },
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
     OPTIONAL MATCH (s:Source)-[:USES]->(c)
     RETURN c.key AS id, c.name AS name, c.mastery AS mastery, count(s) AS sources`,
  );
  const sources = q("MATCH (s:Source {status: 'ready'}) RETURN s.id AS id, s.title AS name");
  const links = [
    ...q("MATCH (a:Concept)-[:PREREQUISITE_OF]->(b:Concept) RETURN a.key AS source, b.key AS target, 'prerequisite' AS type"),
    ...q("MATCH (a:Concept)-[:RELATED]->(b:Concept) RETURN a.key AS source, b.key AS target, 'related' AS type"),
    ...q(
      "MATCH (s:Source {status: 'ready'})-[u:USES]->(c:Concept) WHERE u.importance = 'core' RETURN s.id AS source, c.key AS target, 'uses' AS type",
    ),
  ];
  return {
    nodes: [
      ...concepts.map((c) => ({ ...c, kind: "concept" })),
      ...sources.map((s) => ({ ...s, kind: "source" })),
    ],
    links,
  };
}
