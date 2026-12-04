import { execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { extractText, getDocumentProxy } from "unpdf";
import { mineruAvailable, mineruText } from "./mineru.ts";

const run = promisify(execFile);
const SCRIPT = path.resolve("scripts/pdf_to_markdown.py");

/**
 * PDF parser choice (KO_PDF_PARSER):
 *   auto    (default) MinerU when its server answers (KO_MINERU_URL), else Docling if it is
 *           installed, else unpdf
 *   mineru  MinerU only: LaTeX formulas (inline too), figures, no page headers; needs `mineru-api`
 *   docling Docling only: Markdown with headings, tables, reading order, OCR for scans
 *   unpdf   plain text layer only, no Python needed
 */
const PARSER = (process.env.KO_PDF_PARSER ?? "auto") as "auto" | "mineru" | "docling" | "unpdf";

export type ParserName = "mineru" | "docling" | "unpdf";

/**
 * Convert a PDF to text with a "[Page N]" marker before each page, so the model can cite pages.
 * The result is cached next to the PDF. With figureDir (MinerU and Docling), the pictures are saved
 * there and the text links them as ![Figure 1.3](fig-N.jpg).
 *
 * opts.fresh: parse even when a cached text exists. The cache is replaced only on success.
 * opts.fallback: false = when the chosen parser fails, throw instead of trying a weaker parser
 * (a new parse must not replace a good text with a worse one).
 * opts.onParser: the parser that is used now. opts.onProgress: pages done (MinerU only).
 */
export async function pdfText(
  pdfPath: string,
  opts: {
    figureDir?: string;
    fresh?: boolean;
    fallback?: boolean;
    onParser?: (name: ParserName) => void;
    onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<string> {
  const cache = pdfPath.replace(/\.pdf$/, ".txt");
  if (!opts.fresh && fs.existsSync(cache)) return fs.readFileSync(cache, "utf8");

  let text: string | null = null;
  if (PARSER === "mineru" || (PARSER === "auto" && (await mineruAvailable()))) {
    opts.onParser?.("mineru");
    try {
      text = await mineruText(pdfPath, await pageCount(pdfPath), opts);
    } catch (err) {
      if (PARSER === "mineru" || opts.fallback === false) throw err;
      console.warn(`MinerU failed, trying Docling: ${(err as Error).message.split("\n")[0]}`);
    }
  }
  if (text === null) {
    const python = PARSER === "unpdf" ? null : doclingPython();
    if (python) {
      opts.onParser?.("docling");
      try {
        text = await withDocling(python, pdfPath, opts.figureDir);
      } catch (err) {
        if (PARSER === "docling" || opts.fallback === false) throw err;
        console.warn(`Docling failed, falling back to unpdf: ${(err as Error).message.split("\n")[0]}`);
      }
    } else if (PARSER === "docling")
      throw new Error("Docling is not installed. Install it (pipx install docling) or set KO_DOCLING_PYTHON.");
  }
  if (text === null) {
    opts.onParser?.("unpdf");
    text = await withUnpdf(pdfPath);
  }

  if (text.replace(/\[Page \d+\]/g, "").trim().length < 200)
    throw new Error("The PDF contains almost no readable text.");
  fs.writeFileSync(cache, text);
  return text;
}

async function pageCount(pdfPath: string): Promise<number> {
  const doc = await getDocumentProxy(new Uint8Array(fs.readFileSync(pdfPath)));
  return doc.numPages;
}

/** Running Docling processes, so the server can stop them when it stops. */
const parsers = new Set<ChildProcess>();

export function stopParsers() {
  for (const child of parsers) child.kill("SIGTERM");
}

async function withDocling(python: string, pdfPath: string, figureDir?: string): Promise<string> {
  // -I: isolated mode, so nothing in the working directory can shadow Docling's modules.
  const minutes = Number(process.env.KO_DOCLING_TIMEOUT_MIN ?? 60); // textbooks take long
  const started = Date.now();
  const pending = run(python, ["-I", SCRIPT, pdfPath, ...(figureDir ? [figureDir] : [])], {
    maxBuffer: 256 * 1024 * 1024,
    timeout: minutes * 60 * 1000,
  });
  parsers.add(pending.child);
  try {
    return (await pending).stdout;
  } catch (err) {
    if ((err as { killed?: boolean }).killed && Date.now() - started >= minutes * 60 * 1000 - 1000)
      throw new Error(`The parser took longer than ${minutes} minutes. Set KO_DOCLING_TIMEOUT_MIN higher in .env.`);
    throw err;
  } finally {
    parsers.delete(pending.child);
  }
}

async function withUnpdf(pdfPath: string): Promise<string> {
  const doc = await getDocumentProxy(new Uint8Array(fs.readFileSync(pdfPath)));
  const { text } = await extractText(doc, { mergePages: false });
  return text
    .map((page, i) => `[Page ${i + 1}]\n${page.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()}`)
    .join("\n\n");
}

let cachedPython: string | null | undefined;

/** The Python that has Docling: KO_DOCLING_PYTHON, or the interpreter in the `docling` command's shebang. */
export function doclingPython(): string | null {
  if (cachedPython !== undefined) return cachedPython;
  cachedPython = process.env.KO_DOCLING_PYTHON ?? null;
  if (!cachedPython) {
    for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
      const bin = path.join(dir, "docling");
      if (!fs.existsSync(bin)) continue;
      const first = fs.readFileSync(bin, "utf8").split("\n", 1)[0];
      if (first.startsWith("#!")) cachedPython = first.slice(2).trim().split(/\s+/)[0];
      break;
    }
  }
  console.log(cachedPython ? `PDF parser: Docling (${cachedPython})` : "PDF parser: unpdf (Docling not found)");
  return cachedPython;
}
