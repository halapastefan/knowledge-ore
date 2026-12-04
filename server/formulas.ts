import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { mineruAvailable, mineruPages } from "./mineru.ts";

/**
 * The formula pass: a second run that converts only the pages whose formulas the first parse left
 * as "<!-- formula-not-decoded -->". The reference stays usable while it runs.
 *
 * Engine: MinerU when its server answers (about 1 s per page; the whole page is converted again,
 * formulas as LaTeX), else Docling with formula enrichment (scripts/formula_pages.py, about 20 s
 * per formula).
 *
 * Progress is the file <figureDir>/formulas.jsonl (one line per finished page), so a stopped
 * pass continues where it stopped. At the end the new pages replace the old ones in the parsed
 * text, and the caller makes the chunks again.
 */

const SCRIPT = path.resolve("scripts/formula_pages.py");
const FORMULA = "<!-- formula-not-decoded -->";
const IMAGE = "<!-- image -->";
const FIGURE_LINK = /!\[[^\]]*\]\(fig-\d+\.(?:png|jpe?g)\)/g;

export type Engine = "mineru" | "docling";

interface Job {
  /** "pass": all pages, applied at the end. "preview": a test of some pages, applied on request. */
  kind: "pass" | "preview";
  engine: Engine;
  pages: number[];
  startedAt: number;
  stop: () => void;
}

const jobs = new Map<string, Job>();
/** References whose job is starting (between the engine check and the job). */
const starting = new Set<string>();
const lastError = new Map<string, string>();

export interface FormulaStatus {
  state: "none" | "pending" | "running" | "failed";
  /** The engine of the running job, else null. */
  engine: Engine | null;
  /** Pages with formulas that are not converted, in the parsed text now. */
  pages: number;
  /** Formulas not converted, in the parsed text now. */
  formulas: number;
  /** Pages finished by the current or stopped pass. */
  done: number;
  total: number;
  startedAt: number | null;
  error: string | null;
  /** A test of some pages: running, or finished and waiting to be applied or discarded. */
  test: {
    state: "running" | "ready";
    engine: Engine;
    pages: number[];
    done: number;
    startedAt: number | null;
  } | null;
}

/** The pages of a parsed text, by page number. */
function splitPages(text: string): Map<number, string> {
  const pages = new Map<number, string>();
  for (const part of text.split(/(?=^\[Page \d+\]$)/m)) {
    const m = part.match(/^\[Page (\d+)\]\n?/);
    if (m) pages.set(Number(m[1]), part.slice(m[0].length).trim());
  }
  return pages;
}

const joinPages = (pages: Map<number, string>) =>
  [...pages.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([n, md]) => `[Page ${n}]\n${md}`)
    .join("\n\n");

/** Pages that still contain formula placeholders. */
export function formulaPages(text: string): number[] {
  return [...splitPages(text).entries()].filter(([, md]) => md.includes(FORMULA)).map(([n]) => n);
}

interface Row {
  markdown: string;
  engine: Engine;
}

function readProgress(file: string): Map<number, Row> {
  const out = new Map<number, Row>();
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    try {
      const row = JSON.parse(line) as { page: number; markdown: string; engine?: Engine };
      // Lines from formula_pages.py have no engine: they are Docling lines.
      out.set(row.page, { markdown: row.markdown, engine: row.engine ?? "docling" });
    } catch {
      // empty or cut-off line
    }
  }
  return out;
}

/** The figure links of the old page go into the "<!-- image -->" places of the new page, in order. */
function keepFigures(old: string, md: string): string {
  const links = old.match(FIGURE_LINK) ?? [];
  let i = 0;
  return md.replaceAll(IMAGE, () => links[i++] ?? IMAGE);
}

/**
 * Put the converted pages into the parsed text. A MinerU page replaces the old page when it is not
 * empty. A Docling page replaces it only when it has fewer formula placeholders.
 */
export function splicePages(text: string, converted: Map<number, Row>): { text: string; replaced: number } {
  const pages = splitPages(text);
  let replaced = 0;
  for (const [n, { markdown: md, engine }] of converted) {
    const old = pages.get(n);
    if (old === undefined || !md.trim()) continue;
    if (engine === "docling" && md.split(FORMULA).length >= old.split(FORMULA).length) continue;
    pages.set(n, keepFigures(old, md));
    replaced++;
  }
  return { text: joinPages(pages), replaced };
}

const PASS_FILE = "formulas.jsonl";
const PREVIEW_FILE = "preview.jsonl";

export function formulaStatus(refId: string, text: string | null, figureDir: string): FormulaStatus {
  const pending = text ? formulaPages(text) : [];
  const job = jobs.get(refId);
  const progress = readProgress(path.join(figureDir, PASS_FILE));
  const preview = readProgress(path.join(figureDir, PREVIEW_FILE));
  const error = lastError.get(refId) ?? null;
  const running = job?.kind === "pass";
  return {
    state: running ? "running" : error ? "failed" : pending.length ? "pending" : "none",
    engine: job?.engine ?? null,
    pages: pending.length,
    formulas: text ? text.split(FORMULA).length - 1 : 0,
    done: running
      ? job.pages.filter((p) => progress.has(p)).length
      : [...progress.keys()].filter((p) => pending.includes(p)).length,
    total: running ? job.pages.length : pending.length,
    startedAt: job?.startedAt ?? null,
    error,
    test:
      job?.kind === "preview"
        ? { state: "running", engine: job.engine, pages: job.pages, done: preview.size, startedAt: job.startedAt }
        : preview.size
          ? {
              state: "ready",
              engine: [...preview.values()][0].engine,
              pages: [...preview.keys()].sort((a, b) => a - b),
              done: preview.size,
              startedAt: null,
            }
          : null,
  };
}

export const isRunning = (refId: string) => jobs.has(refId) || starting.has(refId);
export const runningKind = (refId: string) => jobs.get(refId)?.kind ?? null;

/** The engine a new job uses: MinerU when its server answers, else Docling, else none. */
export async function chooseEngine(python: string | null): Promise<Engine | null> {
  if (await mineruAvailable()) return "mineru";
  return python ? "docling" : null;
}

interface JobArgs {
  refId: string;
  kind: Job["kind"];
  python: string | null;
  pdfPath: string;
  pages: number[];
  outFile: string;
  /** Runs after a normal end (not after a stop). */
  onDone: () => void;
}

function finish(refId: string, onDone: () => void) {
  try {
    onDone();
  } catch (err) {
    lastError.set(refId, (err as Error).message);
    console.error(`[formulas] ${refId}: could not save the result:`, err);
  }
}

/** Run formula_pages.py (Docling) on some pages. */
function runDocling(args: JobArgs & { python: string }) {
  const { refId, kind, python, pdfPath, pages, outFile, onDone } = args;
  // -I: isolated mode, so nothing in the working directory can shadow Docling's modules.
  const child = spawn(python, ["-I", SCRIPT, pdfPath, outFile, ...pages.map(String)], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  jobs.set(refId, { kind, engine: "docling", pages, startedAt: Date.now(), stop: () => child.kill("SIGTERM") });

  let tail = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-4000);
    const last = [...chunk.matchAll(/^PAGE (\d+) (\d+)\/(\d+)$/gm)].pop();
    if (last && kind === "pass" && Number(last[2]) % 10 === 0) console.log(`[formulas] ${refId}: ${last[2]}/${last[3]} pages`);
  });
  child.on("error", (err) => {
    jobs.delete(refId);
    lastError.set(refId, err.message);
  });
  child.on("exit", (code, signal) => {
    jobs.delete(refId);
    if (signal) {
      console.log(`[formulas] ${refId}: ${kind} stopped (${signal})`);
      return;
    }
    if (code !== 0) {
      const msg = tail.trim().split("\n").filter(Boolean).pop() ?? `exit code ${code}`;
      lastError.set(refId, msg);
      console.error(`[formulas] ${refId} ${kind} failed: ${msg}`);
      return;
    }
    finish(refId, onDone);
  });
}

/** Convert some pages with the MinerU server. Pages already in outFile are skipped (resume). */
function runMineru(args: JobArgs) {
  const { refId, kind, pdfPath, pages, outFile, onDone } = args;
  const controller = new AbortController();
  jobs.set(refId, { kind, engine: "mineru", pages, startedAt: Date.now(), stop: () => controller.abort() });
  const done = readProgress(outFile);
  const todo = pages.filter((p) => !done.has(p));
  void mineruPages(pdfPath, todo, {
    signal: controller.signal,
    onPage: (page, markdown) => {
      if (controller.signal.aborted) return; // stopped or discarded: write nothing more
      const formulas = (markdown.match(/\$\$/g) ?? []).length / 2;
      fs.appendFileSync(outFile, JSON.stringify({ page, markdown, formulas, engine: "mineru" }) + "\n");
    },
  }).then(
    () => {
      jobs.delete(refId);
      if (controller.signal.aborted) console.log(`[formulas] ${refId}: ${kind} stopped`);
      else finish(refId, onDone);
    },
    (err: Error) => {
      jobs.delete(refId);
      if (controller.signal.aborted) {
        console.log(`[formulas] ${refId}: ${kind} stopped`);
        return;
      }
      lastError.set(refId, err.message);
      console.error(`[formulas] ${refId} ${kind} failed: ${err.message}`);
    },
  );
}

/** Start a job with MinerU (when its server answers) or Docling. False when it cannot start. */
async function runJob(args: JobArgs, before?: () => void): Promise<boolean> {
  const { refId, kind, pages, outFile } = args;
  if (isRunning(refId) || !pages.length) return false;
  starting.add(refId);
  try {
    const engine = await chooseEngine(args.python);
    if (!engine) return false;
    before?.();
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    lastError.delete(refId);
    console.log(`[formulas] ${refId}: ${kind === "preview" ? "test of" : "converting"} ${pages.length} pages with ${engine}`);
    if (engine === "mineru") runMineru(args);
    else runDocling({ ...args, python: args.python! });
    return true;
  } finally {
    starting.delete(refId);
  }
}

/**
 * Start (or continue) the formula pass on all pages with placeholders. onFinish gets the new
 * parsed text; it must save it and make the chunks again.
 */
export function startFormulaPass(args: {
  refId: string;
  python: string | null;
  pdfPath: string;
  text: string;
  figureDir: string;
  onFinish: (text: string, replaced: number) => void;
}): Promise<boolean> {
  const { refId, python, pdfPath, text, figureDir, onFinish } = args;
  const progressFile = path.join(figureDir, PASS_FILE);
  return runJob({
    refId,
    kind: "pass",
    python,
    pdfPath,
    pages: formulaPages(text),
    outFile: progressFile,
    onDone: () => {
      const { text: next, replaced } = splicePages(text, readProgress(progressFile));
      onFinish(next, replaced);
      fs.rmSync(progressFile, { force: true });
      console.log(`[formulas] ${refId}: done, ${replaced} pages replaced`);
    },
  });
}

/** The most pages that one test may convert: a test should take minutes, not hours. */
export const MAX_TEST_PAGES = 6;

/**
 * Test the conversion on some pages. The result is only a preview (preview.jsonl): the text
 * changes only when the learner applies it.
 */
export function startPreview(args: {
  refId: string;
  python: string | null;
  pdfPath: string;
  figureDir: string;
  pages: number[];
}): Promise<boolean> {
  const file = path.join(args.figureDir, PREVIEW_FILE);
  const pages = [...new Set(args.pages)].sort((a, b) => a - b).slice(0, MAX_TEST_PAGES);
  return runJob({ ...args, kind: "preview", pages, outFile: file, onDone: () => {} }, () =>
    fs.rmSync(file, { force: true }),
  );
}

export interface PreviewPage {
  page: number;
  engine: Engine;
  before: string;
  after: string;
  formulasBefore: number;
  formulasAfter: number;
}

/** The tested pages, with the current text of each page next to the converted one. */
export function previewPages(text: string, figureDir: string): PreviewPage[] {
  const pages = splitPages(text);
  const converted = readProgress(path.join(figureDir, PREVIEW_FILE));
  return [...converted.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([page, { markdown, engine }]) => {
      const before = pages.get(page) ?? "";
      const after = keepFigures(before, markdown);
      return {
        page,
        engine,
        before,
        after,
        formulasBefore: before.split(FORMULA).length - 1,
        formulasAfter: after.split(FORMULA).length - 1,
      };
    });
}

/**
 * Put the tested pages into the text. Returns null when there is no finished test, and "changed"
 * when the finished test has other pages than the learner saw (a new test replaced it).
 */
export function applyPreview(
  text: string,
  figureDir: string,
  seen: number[],
): { text: string; replaced: number } | null | "changed" {
  const file = path.join(figureDir, PREVIEW_FILE);
  const converted = readProgress(file);
  if (!converted.size) return null;
  const pages = [...converted.keys()].sort((a, b) => a - b);
  if (pages.join(",") !== [...seen].sort((a, b) => a - b).join(",")) return "changed";
  const result = splicePages(text, converted);
  fs.rmSync(file, { force: true });
  return result;
}

export function discardPreview(refId: string, figureDir: string) {
  const job = jobs.get(refId);
  if (job?.kind === "preview") job.stop();
  fs.rmSync(path.join(figureDir, PREVIEW_FILE), { force: true });
}

/** Stop a pass. Its finished pages stay in formulas.jsonl for the next start. */
export function stopFormulaPass(refId: string): boolean {
  const job = jobs.get(refId);
  if (!job) return false;
  job.stop();
  return true;
}

/** Stop all jobs (when the server stops), so no Python process stays behind. */
export function stopAll() {
  for (const job of jobs.values()) job.stop();
}

/** References with a stopped pass (a progress file), to continue at server start. */
export function stoppedPasses(refDir: string): string[] {
  if (!fs.existsSync(refDir)) return [];
  return fs
    .readdirSync(refDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(refDir, d.name, "formulas.jsonl")))
    .map((d) => d.name);
}
