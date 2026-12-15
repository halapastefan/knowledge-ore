import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { PDF_DIR, REF_DIR, checkpoint } from "./db.ts";
import { checkEvidence, evidenceProblems, type CitedDoc } from "./evidence.ts";
import * as library from "./library.ts";
import * as llm from "./llm.ts";
import * as formulas from "./formulas.ts";
import { doclingPython, pdfText, stopParsers, type ParserName } from "./pdf.ts";
import * as repo from "./repo.ts";

const app = new Hono();
const pdfPath = (id: string) => path.join(PDF_DIR, `${id}.pdf`);
const refPath = (id: string) => path.join(REF_DIR, `${id}.pdf`);
const refFigureDir = (id: string) => path.join(REF_DIR, id);
const refTextPath = (id: string) => path.join(REF_DIR, `${id}.txt`);
const readRefText = (id: string) => (fs.existsSync(refTextPath(id)) ? fs.readFileSync(refTextPath(id), "utf8") : null);

/**
 * KO_FORMULA_PASS: "auto" (default) starts the formula pass after a parse that left formula
 * placeholders, and continues a stopped pass when the server starts. "manual": only the button.
 */
const FORMULA_PASS_AUTO = (process.env.KO_FORMULA_PASS ?? "auto") !== "manual";

/** Start (or continue) the second pass that converts the formulas of a ready reference. */
async function startFormulaPass(id: string): Promise<boolean> {
  const text = readRefText(id);
  if (!text) return false;
  return formulas.startFormulaPass({
    refId: id,
    python: doclingPython(),
    pdfPath: refPath(id),
    text,
    figureDir: refFigureDir(id),
    onFinish: (next) => {
      fs.writeFileSync(refTextPath(id), next);
      library.saveChunks(id, next);
    },
  });
}
/** The paper's folder: figures saved by the parser (fig-N.*, figures.json). */
const paperFigureDir = (id: string) => path.join(PDF_DIR, id);

/** The paper's parsed text (parsed and cached on first use), as the model gets it. */
async function readPaper(id: string): Promise<string> {
  const used = { parser: null as ParserName | null };
  const text = await pdfText(pdfPath(id), { figureDir: paperFigureDir(id), onParser: (p) => (used.parser = p) });
  if (used.parser) repo.setSourceParser(id, used.parser);
  return library.textForModel(text);
}

/** "Parse again" of a paper: the current text stays in use until the new parse succeeds. */
interface PaperParse {
  running: boolean;
  parser: ParserName | null;
  done: number;
  total: number;
  startedAt: number;
  error: string | null;
}
const paperParse = new Map<string, PaperParse>();

async function reparsePaper(id: string) {
  const state: PaperParse = { running: true, parser: null, done: 0, total: 0, startedAt: Date.now(), error: null };
  paperParse.set(id, state);
  const figureDir = paperFigureDir(id);
  const newFigures = `${figureDir}.new`;
  fs.rmSync(newFigures, { recursive: true, force: true });
  try {
    await pdfText(pdfPath(id), {
      fresh: true,
      fallback: false,
      figureDir: newFigures,
      onParser: (p) => Object.assign(state, { parser: p, done: 0, total: 0 }),
      onProgress: (done, total) => Object.assign(state, { done, total }),
    });
    fs.rmSync(figureDir, { recursive: true, force: true });
    if (fs.existsSync(newFigures)) fs.renameSync(newFigures, figureDir);
    if (state.parser) repo.setSourceParser(id, state.parser);
    paperParse.delete(id);
  } catch (err) {
    fs.rmSync(newFigures, { recursive: true, force: true });
    Object.assign(state, { running: false, error: parseErrorMessage(err) });
    console.error(`Parse again failed for paper ${id}:`, err);
  }
}
const isUuid = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

app.onError((err, c) => {
  console.error(err);
  if (err instanceof llm.MissingKeyError) return c.json({ error: err.message }, 500);
  if (err instanceof OpenAI.AuthenticationError)
    return c.json({ error: "The OpenRouter API key is invalid. Check OPENROUTER_API_KEY in .env." }, 500);
  if (err instanceof OpenAI.RateLimitError) return c.json({ error: "Rate limited by OpenRouter. Try again soon." }, 429);
  if (err instanceof OpenAI.APIError && err.status === 402)
    return c.json({ error: "Your OpenRouter account has no credits left." }, 402);
  if (err instanceof OpenAI.APIError) return c.json({ error: `OpenRouter error ${err.status}: ${err.message}` }, 502);
  return c.json({ error: err.message }, 500);
});

// ---------- Profile ----------

app.get("/api/profile", (c) => c.json(repo.getProfile()));
app.put("/api/profile", async (c) => {
  const { background } = await c.req.json<{ background: string }>();
  repo.setProfile(String(background ?? ""));
  return c.json({ ok: true });
});

// ---------- Sources ----------

async function processSource(id: string) {
  try {
    const extraction = await llm.extractPaper(await readPaper(id), repo.listConceptNames());
    repo.saveExtraction(id, extraction);
  } catch (err) {
    console.error(`Extraction failed for ${id}:`, err);
    repo.markSourceFailed(id, err instanceof Error ? err.message : String(err));
  }
}

app.get("/api/sources", (c) => c.json(repo.listSources()));

app.post("/api/sources", async (c) => {
  const body = await c.req.parseBody();
  const file = body.file;
  if (!(file instanceof File)) return c.json({ error: "Send a PDF in the 'file' field." }, 400);
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf"))
    return c.json({ error: "Only PDF files are supported." }, 400);
  const id = repo.createSource(file.name);
  fs.writeFileSync(pdfPath(id), Buffer.from(await file.arrayBuffer()));
  void processSource(id); // runs in the background; the client polls the status
  return c.json({ id });
});

app.post("/api/sources/:id/retry", (c) => {
  const id = c.req.param("id");
  repo.deleteSourceContent(id);
  void processSource(id);
  return c.json({ ok: true });
});

app.get("/api/sources/:id", (c) => {
  const data = repo.getSource(c.req.param("id"));
  if (!data) return c.json({ error: "Not found" }, 404);
  return c.json({ ...data, path: learningPath(data.concepts) });
});

app.get("/api/sources/:id/pdf", (c) => {
  const file = pdfPath(c.req.param("id"));
  if (!fs.existsSync(file)) return c.json({ error: "Not found" }, 404);
  return c.body(fs.readFileSync(file), 200, { "Content-Type": "application/pdf" });
});

/** The parsed text of a paper (with figure links), for the Read step. */
app.get("/api/sources/:id/text", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id) || !fs.existsSync(pdfPath(id))) return c.json({ error: "Not found" }, 404);
  const parse = paperParse.get(id) ?? null;
  const cache = pdfPath(id).replace(/\.pdf$/, ".txt");
  if (!fs.existsSync(cache)) return c.json({ error: "The paper is not parsed yet." }, 409);
  const text = fs.readFileSync(cache, "utf8");
  const parser = (repo.getSource(id)?.source.parser as string | undefined) ?? null;
  return c.json({ text, parser, parse });
});

app.post("/api/sources/:id/reparse", (c) => {
  const id = c.req.param("id");
  if (!isUuid(id) || !fs.existsSync(pdfPath(id))) return c.json({ error: "Not found" }, 404);
  if (paperParse.get(id)?.running) return c.json({ error: "The paper is being parsed now." }, 409);
  void reparsePaper(id);
  return c.json({ parse: paperParse.get(id) ?? null });
});

app.get("/api/sources/:id/figures/:file", (c) => {
  const id = c.req.param("id");
  const file = c.req.param("file");
  if (!isUuid(id) || !/^fig-\d+\.(png|jpe?g)$/.test(file)) return c.json({ error: "Not found" }, 404);
  const full = path.join(paperFigureDir(id), file);
  if (!fs.existsSync(full)) return c.json({ error: "Not found" }, 404);
  return c.body(fs.readFileSync(full), 200, {
    "Content-Type": file.endsWith(".png") ? "image/png" : "image/jpeg",
    "Cache-Control": "no-cache",
  });
});

app.delete("/api/sources/:id", (c) => {
  const id = c.req.param("id");
  repo.deleteSource(id);
  fs.rmSync(pdfPath(id), { force: true });
  fs.rmSync(pdfPath(id).replace(/\.pdf$/, ".txt"), { force: true });
  fs.rmSync(paperFigureDir(id), { recursive: true, force: true });
  return c.json({ ok: true });
});

app.post("/api/sources/:id/mastery", async (c) => {
  const { ratings } = await c.req.json<{ ratings: { key: string; mastery: repo.Mastery }[] }>();
  repo.setMastery(ratings.filter((r) => repo.MASTERY_ORDER.includes(r.mastery)));
  return c.json({ ok: true });
});

app.post("/api/sources/:id/sections/:sectionId/explain", async (c) => {
  const id = c.req.param("id");
  const data = repo.getSource(id);
  const section = data?.sections.find((s) => (s as { id: string }).id === c.req.param("sectionId")) as
    | { title: string; pages: string; gist: string }
    | undefined;
  if (!section) return c.json({ error: "Not found" }, 404);
  const { level, prediction } = await c.req.json<{ level: "plain" | "precise"; prediction: string }>();
  const text = await llm.explainSection({
    paperText: await readPaper(id),
    section,
    level: level === "precise" ? "precise" : "plain",
    prediction: prediction ?? "",
    background: repo.getProfile().background,
  });
  return c.json({ text });
});

app.post("/api/sources/:id/ask", async (c) => {
  const { history } = await c.req.json<{ history: { role: "user" | "assistant"; content: string }[] }>();
  const text = await llm.askPaper({
    paperText: await readPaper(c.req.param("id")),
    history,
    background: repo.getProfile().background,
  });
  return c.json({ text });
});

app.post("/api/sources/:id/summary", async (c) => {
  const id = c.req.param("id");
  const { summary } = await c.req.json<{ summary: string }>();
  if (!summary?.trim()) return c.json({ error: "Write a summary first." }, 400);
  const critique = await llm.critiqueSummary({ paperText: await readPaper(id), summary });
  repo.saveSummary(id, summary, critique);
  return c.json(critique);
});

// ---------- Concepts ----------

/** The text of a paper part that the readiness lock checks for mentioned concepts. */
/** Add the figures from the cited reference pages to a lesson (not stored: computed on read). */
const withFigures = <T,>(lesson: T): T =>
  lesson && typeof lesson === "object" && Array.isArray((lesson as { evidence?: unknown }).evidence)
    ? { ...lesson, figures: library.lessonFigures((lesson as unknown as { evidence: Parameters<typeof library.lessonFigures>[0] }).evidence) }
    : lesson;

const partText = (p: { inThisPaper?: string; paperExample?: string } | null) =>
  p ? `${p.inThisPaper ?? ""}\n${p.paperExample ?? ""}` : undefined;

app.get("/api/concepts/:key", (c) => {
  const key = c.req.param("key");
  const requested = c.req.query("sourceId") || undefined;
  const sourceId = requested && repo.sourceUsesConcept(key, requested) ? requested : undefined;
  const data = repo.getConcept(key, sourceId);
  if (!data) return c.json({ error: "Not found" }, 404);
  data.concept.lesson = withFigures(data.concept.lesson);
  if (!sourceId) return c.json({ ...data, readiness: null });
  // Hard lock: a locked paper part is not sent at all.
  const readiness = repo.readiness(key, sourceId, partText(data.paperPart));
  return c.json({
    ...data,
    readiness,
    paperPartExists: !!data.paperPart,
    paperPart: readiness.ready ? data.paperPart : null,
  });
});

/**
 * Make a lesson.
 *   scope "full"  (default): the general part, plus the paper part when a paper is given.
 *   scope "paper": only the paper part, reusing the general part from an earlier lesson.
 */
app.post("/api/concepts/:key/lesson", async (c) => {
  const key = c.req.param("key");
  const data = repo.getConcept(key);
  if (!data) return c.json({ error: "Not found" }, 404);
  const body = await c.req
    .json<{ sourceId?: string; scope?: "full" | "paper" }>()
    .catch(() => ({}) as { sourceId?: string; scope?: "full" | "paper" });
  const sourceId = body.sourceId && repo.sourceUsesConcept(key, body.sourceId) ? body.sourceId : undefined;
  // Readiness before writing: a locked paper part is not generated (and the paper is not even read).
  const before = sourceId ? repo.readiness(key, sourceId) : null;
  if (body.scope === "paper" && before && !before.ready)
    return c.json(
      {
        error: `This part opens when you understand ${Math.round(before.threshold * 100)}% of its concepts. Now: ${before.known} of ${before.total}.`,
        readiness: before,
      },
      409,
    );
  const record = sourceId && before?.ready ? repo.getSourceRecord(sourceId) : undefined;
  const paper = record && sourceId ? { id: sourceId, title: record.title, text: await readPaper(sourceId) } : undefined;
  const name = String(data.concept.name);
  const definition = String(data.concept.definition);
  const common = {
    name,
    definition,
    background: repo.getProfile().background,
    vocab: repo.vocabulary(key, sourceId),
  };
  const paperDoc = (p: NonNullable<typeof paper>): CitedDoc => ({
    tag: "P",
    kind: "paper",
    docId: p.id,
    title: p.title,
    text: p.text,
  });
  const checkPaperPart = (part: llm.PaperPart, p: NonNullable<typeof paper>) => ({
    inThisPaper: part.inThisPaper,
    paperExample: part.paperExample,
    evidence: checkEvidence(
      part.paperEvidence.map((e) => ({ ...e, source: "P" })),
      [paperDoc(p)],
    ),
    grounded: true,
    sourceId: p.id,
    createdAt: new Date().toISOString(),
    readinessAtWrite: 0,
  });
  /** Save a new paper part and report the lock again, now with the concepts its text mentions. */
  const savePart = (part: ReturnType<typeof checkPaperPart>, p: NonNullable<typeof paper>) => {
    const after = repo.readiness(key, p.id, partText(part));
    part.readinessAtWrite = after.share;
    log(`paper part (${p.title})`, part.evidence, `, readiness ${after.known}/${after.total}`);
    repo.savePaperPart(key, p.id, part);
    return { paperPart: after.ready ? part : null, readiness: after, paperPartExists: true };
  };
  const log = (what: string, ev: { verified: boolean }[], extra = "") =>
    console.log(`[lesson] ${name} ${what}: ${ev.filter((e) => e.verified).length}/${ev.length} quotes verified${extra}`);

  // Only the paper part.
  if (body.scope === "paper" && data.concept.lesson && paper) {
    const part = await llm.teachPaperPart({
      ...common,
      generalPrecise: String(data.concept.lesson.precise ?? ""),
      paper,
      check: (out) =>
        evidenceProblems([{ marker: "p", items: out.paperEvidence.map((e) => ({ ...e, source: "P" })), docs: [paperDoc(paper)] }]),
    });
    return c.json({ lesson: withFigures(data.concept.lesson), ...savePart(checkPaperPart(part, paper), paper) });
  }

  // The whole lesson.
  const chunks = library.searchChunks(name, definition, 5);
  const references: llm.ReferenceExcerpt[] = chunks.map((ch, i) => ({
    tag: `R${i + 1}`,
    title: ch.refTitle,
    heading: ch.heading || "(no heading)",
    pages: ch.pageStart === ch.pageEnd ? `${ch.pageStart}` : `${ch.pageStart}-${ch.pageEnd}`,
    text: library.textForModel(ch.text),
  }));
  const refDocs: CitedDoc[] = chunks.map((ch, i) => ({
    tag: `R${i + 1}`,
    kind: "reference",
    docId: ch.refId,
    title: ch.refTitle,
    text: library.textForModel(ch.text),
    firstPage: ch.pageStart ?? undefined,
  }));
  const { general, paperPart: part } = await llm.teachConcept({
    ...common,
    paper,
    references,
    check: (out) =>
      evidenceProblems([
        { marker: "c", items: out.evidence, docs: refDocs },
        ...(paper && out.paperEvidence
          ? [{ marker: "p", items: out.paperEvidence.map((e) => ({ ...e, source: "P" })), docs: [paperDoc(paper)] }]
          : []),
      ]),
  });
  const lesson = {
    ...general,
    evidence: checkEvidence(general.evidence, refDocs),
    grounded: true,
    referencesSearched: chunks.length,
  };
  log("general part", lesson.evidence, `, ${chunks.length} reference excerpts`);
  repo.saveLesson(key, lesson, sourceId ?? null);
  if (part && paper) return c.json({ lesson: withFigures(lesson), ...savePart(checkPaperPart(part, paper), paper) });
  const existing = sourceId ? repo.getPaperPart(key, sourceId) : null;
  const readiness = sourceId ? repo.readiness(key, sourceId, partText(existing)) : null;
  return c.json({
    lesson: withFigures(lesson),
    paperPart: readiness?.ready ? existing : null,
    readiness,
    paperPartExists: !!existing,
  });
});

app.post("/api/concepts/:key/explain", async (c) => {
  const key = c.req.param("key");
  const data = repo.getConcept(key);
  if (!data) return c.json({ error: "Not found" }, 404);
  const { prompt, answer, sourceId: requested } = await c.req.json<{
    prompt: string;
    answer: string;
    sourceId?: string;
  }>();
  if (!answer?.trim()) return c.json({ error: "Write an explanation first." }, 400);
  // Grade against the paper only when the learner studies the concept for that paper.
  const sourceId = requested && repo.sourceUsesConcept(key, requested) ? requested : undefined;
  const record = sourceId ? repo.getSourceRecord(sourceId) : undefined;
  const paper = record && sourceId ? { id: sourceId, title: record.title, text: await readPaper(sourceId) } : undefined;
  const paperDocs: CitedDoc[] = paper ? [{ tag: "P", kind: "paper", docId: paper.id, title: paper.title, text: paper.text }] : [];
  const asP = (items: llm.Grade["paperEvidence"]) => items.map((e) => ({ ...e, source: "P" }));
  const general = data.concept.lesson as { precise?: string } | null;
  const part = sourceId ? (repo.getPaperPart(key, sourceId) as { inThisPaper?: string } | null) : null;

  const { paperEvidence, ...grade } = await llm.gradeExplanation({
    name: String(data.concept.name),
    definition: String(data.concept.definition),
    prompt,
    answer,
    background: repo.getProfile().background,
    vocab: repo.vocabulary(key, sourceId),
    lesson: general?.precise ? { precise: general.precise, inThisPaper: part?.inThisPaper } : undefined,
    paper,
    check: paper ? (out) => evidenceProblems([{ marker: "p", items: asP(out.paperEvidence), docs: paperDocs }]) : undefined,
  });
  const checked = { ...grade, evidence: paper ? checkEvidence(asP(paperEvidence), paperDocs) : [], sourceId: sourceId ?? null };
  if (paper) {
    const ok = checked.evidence.filter((e) => e.verified).length;
    console.log(`[grade] ${data.concept.name} (${paper.title}): ${grade.level}, ${ok}/${checked.evidence.length} quotes verified`);
  }
  const tracking = repo.recordAttempt(key, prompt, answer, checked);
  return c.json({ ...checked, tracking });
});

// ---------- Reference library ----------

/**
 * Parse a reference PDF into chunks.
 *
 * again = a new parse of a ready reference: the parser writes to a new text and a new figure
 * folder, and the current ones are replaced only on success. Docling must succeed (no unpdf
 * fallback), so a failure never replaces a good text with plain text.
 */
/** A short reason for a failed parse, without the full command line. */
function parseErrorMessage(err: unknown): string {
  const e = err as Error & { signal?: string | null; killed?: boolean; stderr?: string };
  if (e.signal) return `The parser was stopped (${e.signal}).`;
  const last = e.stderr?.trim().split("\n").filter(Boolean).pop();
  return last ?? (e.message ?? String(err)).split("\n")[0];
}

/** The parser and page progress of running reference parses (shown on the References page). */
const parseState = new Map<string, { parser: ParserName | null; done: number; total: number }>();

async function processReference(id: string, again = false) {
  const figureDir = refFigureDir(id);
  const newFigures = `${figureDir}.new`;
  fs.rmSync(newFigures, { recursive: true, force: true });
  const state = { parser: null as ParserName | null, done: 0, total: 0 };
  parseState.set(id, state);
  try {
    const text = await pdfText(refPath(id), {
      figureDir: newFigures,
      fresh: again,
      fallback: !again,
      onParser: (name) => {
        state.parser = name;
        state.done = state.total = 0;
      },
      onProgress: (done, total) => Object.assign(state, { done, total }),
    });
    if (fs.existsSync(newFigures)) {
      fs.rmSync(figureDir, { recursive: true, force: true });
      fs.renameSync(newFigures, figureDir);
    }
    library.saveChunks(id, text, state.parser);
    if (FORMULA_PASS_AUTO) void startFormulaPass(id);
  } catch (err) {
    fs.rmSync(newFigures, { recursive: true, force: true });
    const msg = parseErrorMessage(err);
    console.error(`Reference ${again ? "new parse" : "import"} failed for ${id}:`, err);
    if (again) library.markReparseFailed(id, msg);
    else library.markReferenceFailed(id, msg);
  } finally {
    parseState.delete(id);
  }
}

app.get("/api/references", (c) =>
  c.json(library.listReferences().map((r) => ({ ...r, progress: parseState.get(String(r.id)) ?? null }))),
);

app.post("/api/references", async (c) => {
  const body = await c.req.parseBody();
  const file = body.file;
  if (!(file instanceof File)) return c.json({ error: "Send a PDF in the 'file' field." }, 400);
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf"))
    return c.json({ error: "Only PDF files are supported." }, 400);
  const id = library.createReference(file.name);
  fs.writeFileSync(refPath(id), Buffer.from(await file.arrayBuffer()));
  void processReference(id);
  return c.json({ id });
});

app.get("/api/references/search", (c) => {
  const query = c.req.query("q") ?? "";
  return c.json(
    library.searchChunks(query, "", 8).map(({ text, ...ch }) => ({
      ...ch,
      preview: text.replace(/\[Page \d+\]/g, " ").replace(/#+\s/g, "").replace(/\s+/g, " ").slice(0, 400),
    })),
  );
});

app.get("/api/references/:id/chunks", (c) => {
  const id = c.req.param("id");
  const ref = isUuid(id) ? library.getReference(id) : undefined;
  if (!ref) return c.json({ error: "Not found" }, 404);
  return c.json({ reference: ref, ...library.referenceChunks(id) });
});

app.get("/api/references/:id/page/:page", async (c) => {
  const id = c.req.param("id");
  const page = Number(c.req.param("page"));
  if (!isUuid(id) || !library.getReference(id) || !Number.isInteger(page) || page < 1)
    return c.json({ error: "Not found" }, 404);
  const cache = refPath(id).replace(/\.pdf$/, ".txt");
  if (!fs.existsSync(cache)) return c.json({ error: "The parsed text is not available yet." }, 404);
  return c.json(library.parsedPage(fs.readFileSync(cache, "utf8"), page));
});

app.put("/api/references/:id", async (c) => {
  const { title } = await c.req.json<{ title: string }>();
  if (!title?.trim()) return c.json({ error: "Write a title." }, 400);
  library.renameReference(c.req.param("id"), title.trim());
  return c.json({ ok: true });
});

app.post("/api/references/:id/retry", (c) => {
  const id = c.req.param("id");
  if (!isUuid(id) || !library.getReference(id)) return c.json({ error: "Not found" }, 404);
  const ref = library.listReferences().find((r) => r.id === id) as { status: string; parsing: boolean } | undefined;
  if (ref?.status === "processing" || ref?.parsing) return c.json({ error: "This reference is being parsed now." }, 409);
  // A new parse replaces the text that a formula pass works on: stop the pass.
  formulas.stopFormulaPass(id);
  // A ready reference with a parsed text: parse into a new text and keep the current one in use.
  if (ref?.status === "ready" && fs.existsSync(refPath(id).replace(/\.pdf$/, ".txt"))) {
    library.markReparsing(id);
    void processReference(id, true);
    return c.json({ ok: true });
  }
  fs.rmSync(refPath(id).replace(/\.pdf$/, ".txt"), { force: true });
  library.markReferenceProcessing(id);
  void processReference(id);
  return c.json({ ok: true });
});

/**
 * The formula pass: status, start (or continue), stop. engine: the engine of the running job, else
 * the engine a new job would use (MinerU when its server answers, else Docling).
 */
async function formulaStatus(id: string) {
  const st = formulas.formulaStatus(id, readRefText(id), refFigureDir(id));
  const next = st.engine ?? (await formulas.chooseEngine(doclingPython()));
  return { ...st, engine: next, available: next !== null };
}

app.get("/api/references/:id/formulas", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id) || !library.getReference(id)) return c.json({ error: "Not found" }, 404);
  return c.json(await formulaStatus(id));
});

app.post("/api/references/:id/formulas", async (c) => {
  const id = c.req.param("id");
  const ref = isUuid(id) ? library.listReferences().find((r) => r.id === id) : undefined;
  if (!ref) return c.json({ error: "Not found" }, 404);
  if (ref.status !== "ready" || ref.parsing) return c.json({ error: "Wait until the parse is finished." }, 409);
  if (!(await formulas.chooseEngine(doclingPython())))
    return c.json({ error: "Start the MinerU server (mineru-api) or install Docling." }, 400);
  if (formulas.runningKind(id) === "preview") return c.json({ error: "A test of some pages runs now. Wait for it." }, 409);
  if (!formulas.isRunning(id) && !(await startFormulaPass(id))) return c.json({ error: "No formulas to convert." }, 400);
  return c.json(await formulaStatus(id));
});

app.delete("/api/references/:id/formulas", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  formulas.stopFormulaPass(id);
  return c.json(await formulaStatus(id));
});

/** A test of the formula conversion on some pages: start, read the result, apply, discard. */
app.post("/api/references/:id/formulas/test", async (c) => {
  const id = c.req.param("id");
  const ref = isUuid(id) ? library.listReferences().find((r) => r.id === id) : undefined;
  if (!ref) return c.json({ error: "Not found" }, 404);
  const { pages } = await c.req.json<{ pages?: number[] }>().catch(() => ({ pages: undefined }));
  const wanted = (pages ?? []).filter((p) => Number.isInteger(p) && p >= 1);
  if (!wanted.length) return c.json({ error: "Give the pages to test." }, 400);
  if (ref.status !== "ready" || ref.parsing) return c.json({ error: "Wait until the parse is finished." }, 409);
  if (formulas.isRunning(id)) return c.json({ error: "A formula conversion runs now. Stop it first." }, 409);
  const python = doclingPython();
  if (!(await formulas.chooseEngine(python)))
    return c.json({ error: "Start the MinerU server (mineru-api) or install Docling." }, 400);
  await formulas.startPreview({ refId: id, python, pdfPath: refPath(id), figureDir: refFigureDir(id), pages: wanted });
  return c.json(await formulaStatus(id));
});

app.get("/api/references/:id/formulas/test", (c) => {
  const id = c.req.param("id");
  const text = isUuid(id) ? readRefText(id) : null;
  if (!text) return c.json({ error: "Not found" }, 404);
  return c.json(formulas.previewPages(text, refFigureDir(id)));
});

app.post("/api/references/:id/formulas/test/apply", async (c) => {
  const id = c.req.param("id");
  const text = isUuid(id) ? readRefText(id) : null;
  if (!text) return c.json({ error: "Not found" }, 404);
  if (formulas.isRunning(id)) return c.json({ error: "Wait until the conversion is finished." }, 409);
  const { pages } = await c.req.json<{ pages?: number[] }>().catch(() => ({ pages: undefined }));
  if (!Array.isArray(pages)) return c.json({ error: "Give the tested pages that you looked at." }, 400);
  const result = formulas.applyPreview(text, refFigureDir(id), pages);
  if (!result) return c.json({ error: "There is no finished test to apply." }, 400);
  if (result === "changed")
    return c.json({ error: "A new test replaced the result that you looked at. Look at the new result first." }, 409);
  fs.writeFileSync(refTextPath(id), result.text);
  library.saveChunks(id, result.text);
  return c.json({ replaced: result.replaced, ...(await formulaStatus(id)) });
});

app.delete("/api/references/:id/formulas/test", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  formulas.discardPreview(id, refFigureDir(id));
  return c.json(await formulaStatus(id));
});

/** Make the chunks again from the parsed text on disk, without running the parser. */
app.post("/api/references/:id/rechunk", (c) => {
  const id = c.req.param("id");
  const cache = refPath(id).replace(/\.pdf$/, ".txt");
  if (!isUuid(id) || !library.getReference(id) || !fs.existsSync(cache)) return c.json({ error: "Not found" }, 404);
  library.saveChunks(id, fs.readFileSync(cache, "utf8"));
  return c.json({ ok: true });
});

app.get("/api/references/:id/pdf", (c) => {
  const id = c.req.param("id");
  const file = refPath(id);
  if (!isUuid(id) || !fs.existsSync(file)) return c.json({ error: "Not found" }, 404);
  return c.body(fs.readFileSync(file), 200, { "Content-Type": "application/pdf" });
});

app.get("/api/references/:id/figures/:file", (c) => {
  const id = c.req.param("id");
  const file = c.req.param("file");
  if (!isUuid(id) || !/^fig-\d+\.(png|jpe?g)$/.test(file)) return c.json({ error: "Not found" }, 404);
  const full = path.join(refFigureDir(id), file);
  if (!fs.existsSync(full)) return c.json({ error: "Not found" }, 404);
  return c.body(fs.readFileSync(full), 200, {
    "Content-Type": file.endsWith(".png") ? "image/png" : "image/jpeg",
    "Cache-Control": "private, max-age=3600",
  });
});

app.delete("/api/references/:id", (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "Not found" }, 404);
  formulas.stopFormulaPass(id);
  library.deleteReference(id);
  fs.rmSync(refPath(id), { force: true });
  fs.rmSync(refFigureDir(id), { recursive: true, force: true });
  fs.rmSync(refPath(id).replace(/\.pdf$/, ".txt"), { force: true });
  return c.json({ ok: true });
});

app.get("/api/review", (c) => c.json(repo.dueReviews()));

// Knowledge tracking: the belief for each concept with evidence, and the attempt log behind it.
app.get("/api/progress", (c) => c.json(repo.progress()));
app.get("/api/progress/:key/attempts", (c) => c.json(repo.attemptLog(c.req.param("key"))));
app.post("/api/progress/rebuild", (c) => c.json({ rebuilt: repo.rebuildBeliefs() }));
app.get("/api/terms", (c) => c.json(repo.allTerms()));
// What a lesson about this concept is told about the learner's vocabulary (for inspection).
app.get("/api/concepts/:key/vocabulary", (c) =>
  c.json(repo.vocabulary(c.req.param("key"), c.req.query("sourceId") || undefined)),
);
app.get("/api/graph", (c) => c.json(repo.fullGraph()));

// ---------- Learning path ----------

type PathConcept = { key: string; name: string; mastery: string; importance: string; prerequisites: string[] };

/**
 * Order the paper's concepts so that every prerequisite comes before the concepts that need it
 * (a topological sort). Background concepts come first inside each level, core ideas last.
 */
function learningPath(concepts: PathConcept[]) {
  const byKey = new Map(concepts.map((c) => [c.key, c]));
  const rank = { background: 0, supporting: 1, core: 2 } as Record<string, number>;
  const ordered: PathConcept[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (c: PathConcept) => {
    if (state.get(c.key)) return; // "visiting" means a cycle: skip the back edge
    state.set(c.key, "visiting");
    for (const p of c.prerequisites) {
      const pc = byKey.get(p);
      if (pc) visit(pc);
    }
    state.set(c.key, "done");
    ordered.push(c);
  };
  [...concepts].sort((a, b) => (rank[a.importance] ?? 1) - (rank[b.importance] ?? 1)).forEach(visit);
  return ordered.map((c) => c.key);
}

// ---------- Static frontend (production) ----------

if (process.env.NODE_ENV === "production") {
  app.use("/*", serveStatic({ root: "./dist" }));
  app.get("*", serveStatic({ path: "./dist/index.html" }));
}

repo.migrateLessons();
repo.backfillAttempts();
const interrupted = library.resetInterruptedParses();
if (interrupted) console.log(`Marked ${interrupted} interrupted reference parse(s) as stopped.`);
// Continue formula passes that a server stop interrupted.
if (FORMULA_PASS_AUTO)
  for (const id of formulas.stoppedPasses(REF_DIR))
    if (library.listReferences().some((r) => r.id === id && r.status === "ready" && !r.parsing)) void startFormulaPass(id);

const port = Number(process.env.KO_API_PORT ?? 8787);
serve({ fetch: app.fetch, port }, () => console.log(`Knowledge Ore API on http://localhost:${port}`));

for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    stopParsers();
    formulas.stopAll();
    checkpoint();
    process.exit(0);
  });
