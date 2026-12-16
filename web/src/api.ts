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
  /** The lectures that use the concept; t = where the lecture first explains it. */
  lectures: { id: string; title: string; courseTitle: string; importance: string; t: number | null }[];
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
  review: (all = false) =>
    call<{ key: string; name: string; definition: string; mastery: Mastery; nextReview?: string | null; kind?: "review" | "practice" | null; due?: boolean }[]>(
      "GET",
      `/api/review${all ? "?all=1" : ""}`,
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

// ---------- Courses of YouTube lectures ----------

export interface Cue {
  start: number;
  dur: number;
  text: string;
}

export interface Captions {
  language: string;
  kind: "manual" | "auto" | "pasted";
  via: "youtube" | "yt-dlp" | "pasted";
  cues: Cue[];
}

export interface CourseListItem {
  id: string;
  title: string;
  description: string;
  createdAt: string;
  lectures: number;
  cards: number;
  due: number;
}

export interface LectureListItem {
  id: string;
  idx: number;
  title: string;
  videoId: string;
  channel: string | null;
  durationSec: number | null;
  /** "kind:language", e.g. "auto:en"; null when the lecture has no captions. */
  captions: string | null;
  captionError: string | null;
  watchedSec: number | null;
  autoCards: "started" | "done" | "failed" | null;
  conceptMap: "started" | "done" | "failed" | null;
  notes: number;
  cards: number;
  due: number;
}

export interface CourseDetail {
  course: { id: string; title: string; description: string; createdAt: string };
  lectures: LectureListItem[];
}

export interface LectureNote {
  id: string;
  t: number;
  text: string;
  createdAt: string;
  updatedAt: string;
}

export type Rating = "again" | "hard" | "good" | "easy";

export interface StudyCard {
  id: string;
  lectureId: string;
  lectureTitle: string;
  videoId: string;
  question: string;
  answer: string;
  quote: string;
  /** Where the answer is in the video (seconds); null when the quote was not found. */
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

export interface DueCard extends StudyCard {
  /** The next interval (days) for each rating. */
  intervals: Record<Rating, number>;
}

export interface LectureDetail {
  lecture: {
    id: string;
    idx: number;
    title: string;
    videoId: string;
    channel: string | null;
    durationSec: number | null;
    captions: string | null;
    captionError: string | null;
    watchedSec: number | null;
  };
  course: { id: string; title: string };
  lectures: { id: string; idx: number; title: string }[];
  captions: Captions | null;
  notes: LectureNote[];
  cards: StudyCard[];
  /** The background run that writes questions; null when none runs or failed. */
  cardJob: CardJob | null;
  /** The background run that maps the lecture's concepts; null when none runs or failed. */
  mapJob: CardJob | null;
  /** The learning map (as for a paper); null before it exists. */
  map: LectureMap | null;
  /** The local copy of the video (yt-dlp). */
  video: VideoStatus;
}

export interface LectureConcept {
  key: string;
  name: string;
  definition: string;
  mastery: Mastery;
  importance: "core" | "supporting" | "background";
  prerequisites: string[];
  /** Where the lecture first explains the concept, in seconds; null for unnamed background. */
  t: number | null;
  hasLesson: boolean;
}

export interface LectureMap {
  field: string;
  tldr: string;
  goals: string;
  whyItMatters: string;
  chapters: { title: string; start: number; gist: string; guidingQuestion: string }[];
  concepts: LectureConcept[];
  /** Concept keys in learning order: prerequisites first. */
  path: string[];
}

export interface VideoStatus {
  local: boolean;
  size: number;
  job: { running: boolean; percent: number; part: number; startedAt: string; error: string | null } | null;
}

export interface CardJob {
  running: boolean;
  startedAt: number;
  error: string | null;
}

export const courseApi = {
  list: () => call<CourseListItem[]>("GET", "/api/courses"),
  create: (title: string, description: string) => call<{ id: string }>("POST", "/api/courses", { title, description }),
  get: (id: string) => call<CourseDetail>("GET", `/api/courses/${id}`),
  update: (id: string, title: string, description: string) => call("PUT", `/api/courses/${id}`, { title, description }),
  remove: (id: string) => call("DELETE", `/api/courses/${id}`),
  addLectures: (id: string, urls: string) =>
    call<{ added: { id: string; title: string; captions: boolean; reason: string | null }[] }>(
      "POST",
      `/api/courses/${id}/lectures`,
      { urls },
    ),
  lecture: (id: string) => call<LectureDetail>("GET", `/api/lectures/${id}`),
  removeLecture: (id: string) => call("DELETE", `/api/lectures/${id}`),
  moveLecture: (id: string, dir: -1 | 1) => call("POST", `/api/lectures/${id}/move`, { dir }),
  refreshCaptions: (id: string) => call<{ captions: Captions }>("POST", `/api/lectures/${id}/captions/refresh`),
  pasteCaptions: (id: string, text: string) => call<{ captions: Captions }>("PUT", `/api/lectures/${id}/captions`, { text }),
  mapConcepts: (id: string) => call<{ job: CardJob }>("POST", `/api/lectures/${id}/concepts/map`),
  rateConcepts: (id: string, ratings: { key: string; mastery: Mastery }[]) =>
    call("POST", `/api/lectures/${id}/mastery`, { ratings }),
  downloadVideo: (id: string) => call<VideoStatus>("POST", `/api/lectures/${id}/video/download`),
  removeVideo: (id: string) => call<VideoStatus>("DELETE", `/api/lectures/${id}/video`),
  videoUrl: (id: string) => `/api/lectures/${id}/video`,
  progress: (id: string, sec: number) => call("PUT", `/api/lectures/${id}/progress`, { sec }),
  addNote: (lectureId: string, t: number, text: string) =>
    call<{ id: string }>("POST", `/api/lectures/${lectureId}/notes`, { t, text }),
  updateNote: (id: string, text: string, t?: number) => call("PUT", `/api/notes/${id}`, { text, t }),
  removeNote: (id: string) => call("DELETE", `/api/notes/${id}`),
  generateCards: (lectureId: string, opts: { count?: number; focus?: string }) =>
    call<{ job: CardJob }>("POST", `/api/lectures/${lectureId}/cards/generate`, opts),
  addCard: (lectureId: string, question: string, answer: string, t?: number) =>
    call<{ cards: StudyCard[] }>("POST", `/api/lectures/${lectureId}/cards`, { question, answer, t }),
  updateCard: (id: string, question: string, answer: string) => call("PUT", `/api/cards/${id}`, { question, answer }),
  removeCard: (id: string) => call("DELETE", `/api/cards/${id}`),
  due: (courseId?: string) =>
    call<DueCard[]>("GET", `/api/cards/due${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ""}`),
  dueCount: () => call<{ count: number }>("GET", "/api/cards/due/count"),
  review: (id: string, rating: Rating, answer: string) =>
    call<{ interval: number }>("POST", `/api/cards/${id}/review`, { rating, answer }),
};

/** "1:02:03" or "2:03". */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

/** A review interval in days, as "10 min", "5 h", "3 d", "2 mo". */
export function intervalLabel(days: number): string {
  if (days < 1 / 24) return `${Math.max(1, Math.round(days * 1440))} min`;
  if (days < 1) return `${Math.round(days * 24)} h`;
  if (days < 30) return `${Math.round(days)} d`;
  if (days < 365) return `${Math.round(days / 30)} mo`;
  return `${(days / 365).toFixed(1)} y`;
}
