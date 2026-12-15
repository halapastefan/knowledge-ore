export type Mastery = "unknown" | "familiar" | "understood" | "mastered";
export type Level = "missing" | "partial" | "solid" | "excellent";

export interface SourceListItem {
  id: string;
  title: string;
  authors: string[] | null;
  year: string | null;
  field: string | null;
  tldr: string | null;
  status: "processing" | "ready" | "failed";
  error: string | null;
  total: number;
  understood: number;
}

export interface Section {
  id: string;
  idx: number;
  title: string;
  pages: string;
  gist: string;
  guidingQuestion: string;
}

export interface Claim {
  id: string;
  text: string;
  evidence: string;
  strength: "strong" | "moderate" | "weak";
  concepts: string[];
}

export interface SourceConcept {
  key: string;
  name: string;
  definition: string;
  mastery: Mastery;
  importance: "core" | "supporting" | "background";
  prerequisites: string[];
  hasLesson: boolean;
}

export interface Critique {
  level: Level;
  strengths: string[];
  gaps: string[];
  errors: string[];
  challenge: string;
}

/** A "Parse again" of a paper: running, or failed (then error is set). */
export interface PaperParse {
  running: boolean;
  parser: "mineru" | "docling" | "unpdf" | null;
  done: number;
  total: number;
  startedAt: number;
  error: string | null;
}

/** The parsed text of a paper, with "[Page N]" markers and figure links ![Figure 2](fig-N.jpg). */
export interface SourceText {
  text: string;
  parser: "mineru" | "docling" | "unpdf" | null;
  parse: PaperParse | null;
}

export interface SourceDetail {
  source: {
    id: string;
    title: string;
    filename: string;
    authors?: string[];
    year?: string;
    field?: string;
    tldr?: string;
    problem?: string;
    contribution?: string;
    whyItMatters?: string;
    status: SourceListItem["status"];
    error?: string | null;
  };
  sections: Section[];
  claims: Claim[];
  concepts: SourceConcept[];
  notes: { id: string; kind: string; text: string; critique?: string; createdAt: string }[];
  path: string[];
}

export interface Lesson {
  primingQuestion: string;
  intuition: string;
  analogy: string;
  precise: string;
  example: string;
  misconceptions: string[];
  checkQuestion: string;
  /** Missing on lessons made before source checking. */
  evidence?: Evidence[];
  grounded?: boolean;
  referencesSearched?: number;
  /** Figures on the pages of the verified reference quotes (computed by the server on read). */
  figures?: LessonFigure[];
}

export interface LessonFigure {
  refId: string;
  refTitle: string;
  file: string;
  page: number;
  label: string;
  caption: string;
  width: number;
  height: number;
  cites: number[];
}

/** The part of a lesson that belongs to one paper. */
export interface PaperPart {
  inThisPaper: string;
  paperExample: string;
  evidence: Evidence[];
  grounded: boolean;
  sourceId: string;
  /** Readiness share when the part was written (missing on older parts). */
  readinessAtWrite?: number;
}

/** The lock on "In this paper": the share of its concepts that the learner understands. */
export interface Readiness {
  required: { key: string; name: string; mastery: Mastery; later: boolean }[];
  known: number;
  total: number;
  share: number;
  threshold: number;
  ready: boolean;
}

export interface Evidence {
  n: number;
  source: string;
  quote: string;
  kind: "paper" | "reference" | "unknown";
  docId: string | null;
  title: string | null;
  verified: boolean;
  page: number | null;
}

export interface Term {
  key: string;
  name: string;
  definition: string;
  mastery: Mastery;
}

export interface ReferenceItem {
  id: string;
  title: string;
  filename: string;
  status: "processing" | "ready" | "failed";
  error: string | null;
  chunks: number;
  pages: number | null;
  /** A new parse runs; the current chunks stay in use until it succeeds. */
  parsing: boolean;
  /** Why the last new parse failed; the previous text is still in use. */
  parseError: string | null;
  parseStartedAt: string | null;
  /** The parser that made the current text (missing on older references). */
  parser: "mineru" | "docling" | "unpdf" | null;
  /** A running parse: its parser and pages done (pages only with MinerU). */
  progress: { parser: "mineru" | "docling" | "unpdf" | null; done: number; total: number } | null;
}

export interface ChunkRow {
  idx: number;
  heading: string;
  pageStart: number | null;
  pageEnd: number | null;
  text: string;
  chars: number;
  formulas: number;
  figures: number;
  /** Why the search skips this chunk: it only lists names with pages or citations. */
  skip: "contents" | "index" | "bibliography" | null;
}

export interface ChunkStats {
  chunks: number;
  headings: number;
  noHeading: number;
  minChars: number;
  medianChars: number;
  maxChars: number;
  formulas: number;
  chunksWithFormulas: number;
  skipped: number;
  figures: number;
}

export type FormulaEngine = "mineru" | "docling";

/** The second pass that converts the pages that still have formula placeholders (MinerU, else Docling). */
export interface FormulaStatus {
  state: "none" | "pending" | "running" | "failed";
  /** The engine of the running job, else the engine a new job would use; null when none is available. */
  engine: FormulaEngine | null;
  pages: number;
  formulas: number;
  done: number;
  total: number;
  startedAt: number | null;
  error: string | null;
  /** False when neither a MinerU server nor Docling is available: the pass cannot run. */
  available: boolean;
  /** A test of some pages: running, or finished and waiting to be applied or discarded. */
  test: {
    state: "running" | "ready";
    engine: FormulaEngine;
    pages: number[];
    done: number;
    startedAt: number | null;
  } | null;
}

/** One tested page: the current text next to the text with converted formulas. */
export interface FormulaTestPage {
  page: number;
  engine: FormulaEngine;
  before: string;
  after: string;
  formulasBefore: number;
  formulasAfter: number;
}

export interface ParsedPage {
  page: number;
  pages: number;
  markdown: string | null;
  formulas: number;
  images: number;
}

export interface ChunkHit {
  id: string;
  refId: string;
  refTitle: string;
  heading: string;
  pageStart: number | null;
  pageEnd: number | null;
  score: number;
  preview: string;
}

/** What one answer did to the belief about the concept (server/tracker.ts). */
export interface Tracking {
  pBefore: number;
  p: number;
  mastery: Mastery;
  mastered: boolean;
  wasReview: boolean;
  dueAt: string | null;
  dueKind: "review" | "practice" | null;
}

/** One concept with evidence: the belief now, predicted recall and the next due time. */
export interface ProgressRow {
  key: string;
  name: string;
  mastery: Mastery;
  selfRated: boolean;
  attempts: number;
  /** P(known) at the last event */
  p: number;
  /** P(known) now, after decay */
  pNow: number;
  /** predicted recall of a mastered concept */
  recall: number | null;
  /** days */
  stability: number | null;
  masteredAt: string | null;
  lastAttemptAt: string | null;
  dueAt: string | null;
  dueKind: "review" | "practice" | null;
}

export interface AttemptLogRow {
  id: string;
  kind: "attempt" | "rating";
  at: string;
  score: number | null;
  level: Level | null;
  mastery: Mastery | null;
  pAfter: number | null;
  review: boolean | null;
  sourceId: string | null;
}

export interface Grade {
  level: Level;
  /** Only in the answer of the explain call. */
  tracking?: Tracking;
  whatIsRight: string;
  gaps: string[];
  misconceptions: string[];
  followUp: string;
  modelAnswer: string;
  /** Only when the answer was graded against a paper. */
  paperCheck?: string;
  evidence?: Evidence[];
  sourceId?: string | null;
}

export interface ConceptLink {
  key: string;
  name: string;
  mastery: Mastery;
  type?: string;
}

export interface ConceptDetail {
  concept: {
    key: string;
    name: string;
    definition: string;
    mastery: Mastery;
    explanation?: string;
    nextReview?: string;
    selfRated?: boolean;
    lesson: Lesson | null;
    lessonSource?: string | null;
  };
  prerequisites: ConceptLink[];
  dependents: ConceptLink[];
  related: ConceptLink[];
  sources: { id: string; title: string; importance: string; hasPaperPart: boolean }[];
  paperPart: PaperPart | null;
  readiness: Readiness | null;
  paperPartExists?: boolean;
  attempts: { id: string; prompt: string; text: string; grade: Grade; createdAt: string }[];
}

export interface GraphData {
  nodes: { id: string; name: string; kind: "concept" | "source"; mastery?: Mastery; sources?: number }[];
  links: { source: string; target: string; type: "prerequisite" | "related" | "uses" }[];
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  let res = await fetch(url, init);
  // In dev, Vite answers 502 until the API server has started: wait for it briefly.
  for (let i = 0; res.status === 502 && i < 10; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    res = await fetch(url, init);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  profile: () => call<{ background: string }>("GET", "/api/profile"),
  saveProfile: (background: string) => call("PUT", "/api/profile", { background }),
  sources: () => call<SourceListItem[]>("GET", "/api/sources"),
  upload: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return call<{ id: string }>("POST", "/api/sources", fd);
  },
  source: (id: string) => call<SourceDetail>("GET", `/api/sources/${id}`),
  retry: (id: string) => call("POST", `/api/sources/${id}/retry`),
  sourceText: (id: string) => call<SourceText>("GET", `/api/sources/${id}/text`),
  reparseSource: (id: string) => call<{ parse: PaperParse | null }>("POST", `/api/sources/${id}/reparse`),
  deleteSource: (id: string) => call("DELETE", `/api/sources/${id}`),
  setMastery: (id: string, ratings: { key: string; mastery: Mastery }[]) =>
    call("POST", `/api/sources/${id}/mastery`, { ratings }),
  explainSection: (id: string, sectionId: string, level: "plain" | "precise", prediction: string) =>
    call<{ text: string }>("POST", `/api/sources/${id}/sections/${sectionId}/explain`, { level, prediction }),
  ask: (id: string, history: { role: "user" | "assistant"; content: string }[]) =>
    call<{ text: string }>("POST", `/api/sources/${id}/ask`, { history }),
  summary: (id: string, summary: string) => call<Critique>("POST", `/api/sources/${id}/summary`, { summary }),
  concept: (key: string, sourceId?: string) =>
    call<ConceptDetail>(
      "GET",
      `/api/concepts/${encodeURIComponent(key)}${sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : ""}`,
    ),
  lesson: (key: string, sourceId?: string, scope: "full" | "paper" = "full") =>
    call<{ lesson: Lesson; paperPart: PaperPart | null; readiness: Readiness | null; paperPartExists?: boolean }>("POST", `/api/concepts/${encodeURIComponent(key)}/lesson`, {
      sourceId,
      scope,
    }),
  explain: (key: string, prompt: string, answer: string, sourceId?: string) =>
    call<Grade>("POST", `/api/concepts/${encodeURIComponent(key)}/explain`, { prompt, answer, sourceId }),
  review: () =>
    call<{ key: string; name: string; definition: string; mastery: Mastery; nextReview?: string; kind?: "review" | "practice" }[]>(
      "GET",
      "/api/review",
    ),
  progress: () => call<ProgressRow[]>("GET", "/api/progress"),
  attemptLog: (key: string) => call<AttemptLogRow[]>("GET", `/api/progress/${encodeURIComponent(key)}/attempts`),
  graph: () => call<GraphData>("GET", "/api/graph"),
  terms: () => call<Term[]>("GET", "/api/terms"),
  references: () => call<ReferenceItem[]>("GET", "/api/references"),
  uploadReference: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return call<{ id: string }>("POST", "/api/references", fd);
  },
  renameReference: (id: string, title: string) => call("PUT", `/api/references/${id}`, { title }),
  retryReference: (id: string) => call("POST", `/api/references/${id}/retry`),
  formulaStatus: (id: string) => call<FormulaStatus>("GET", `/api/references/${id}/formulas`),
  startFormulas: (id: string) => call<FormulaStatus>("POST", `/api/references/${id}/formulas`),
  stopFormulas: (id: string) => call<FormulaStatus>("DELETE", `/api/references/${id}/formulas`),
  testFormulas: (id: string, pages: number[]) =>
    call<FormulaStatus>("POST", `/api/references/${id}/formulas/test`, { pages }),
  formulaTest: (id: string) => call<FormulaTestPage[]>("GET", `/api/references/${id}/formulas/test`),
  /** pages: the tested pages that the learner saw; the server refuses when the test changed since. */
  applyFormulaTest: (id: string, pages: number[]) =>
    call<FormulaStatus & { replaced: number }>("POST", `/api/references/${id}/formulas/test/apply`, { pages }),
  discardFormulaTest: (id: string) => call<FormulaStatus>("DELETE", `/api/references/${id}/formulas/test`),
  deleteReference: (id: string) => call("DELETE", `/api/references/${id}`),
  referenceChunks: (id: string) =>
    call<{ reference: { id: string; title: string; status: string }; chunks: ChunkRow[]; stats: ChunkStats }>(
      "GET",
      `/api/references/${id}/chunks`,
    ),
  referencePage: (id: string, page: number) => call<ParsedPage>("GET", `/api/references/${id}/page/${page}`),
  searchReferences: (q: string) => call<ChunkHit[]>("GET", `/api/references/search?q=${encodeURIComponent(q)}`),
};

/** URL of a figure that the parser saved for a reference. */
export const figureUrl = (refId: string, file: string) => `/api/references/${refId}/figures/${file}`;

/** URL that opens a cited document at a page in the browser's PDF viewer. */
export function evidenceUrl(e: Pick<Evidence, "kind" | "docId" | "page">): string | null {
  if (!e.docId) return null;
  const base = e.kind === "paper" ? `/api/sources/${e.docId}/pdf` : `/api/references/${e.docId}/pdf`;
  return e.page ? `${base}#page=${e.page}` : base;
}
