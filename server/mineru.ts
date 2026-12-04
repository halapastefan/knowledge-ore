import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

/**
 * PDF parsing with a MinerU server (`mineru-api`, MinerU 4.x task API).
 *
 * MinerU converts formulas to LaTeX (inline math too), removes page headers and page numbers,
 * and saves figures with their captions. The server keeps its models loaded, so a page takes
 * about one second.
 *
 * The book is sent in batches of pages (page_range), so the app can show progress. The result
 * of each batch (structured_content.json) becomes our text format: "[Page N]" before each page,
 * Markdown headings, $$…$$ formulas, and figure links ![Figure 1.3](fig-N.jpg).
 *
 * Environment:
 *   KO_MINERU_URL   server address (default http://127.0.0.1:8000)
 *   KO_MINERU_TIER  flash | basic | standard (default) | advanced
 *   KO_MINERU_BATCH pages per request (default 50)
 */

const run = promisify(execFile);
export const MINERU_URL = (process.env.KO_MINERU_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");
const TIER = process.env.KO_MINERU_TIER ?? "standard";
const BATCH = Math.max(1, Number(process.env.KO_MINERU_BATCH ?? 50));
const BATCH_TIMEOUT_MS = 30 * 60 * 1000;

/** True when a MinerU server answers at KO_MINERU_URL. */
export async function mineruAvailable(): Promise<boolean> {
  try {
    const res = await fetch(`${MINERU_URL}/v1/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok && ((await res.json()) as { status?: string }).status === "ok";
  } catch {
    return false;
  }
}

interface Block {
  type: string;
  content?: string;
  level?: number;
  sub_type?: string;
  image_source?: string;
  captions?: { content?: string }[];
  footnotes?: { content?: string }[];
}

interface StructuredContent {
  pages: { page_idx: number; blocks: Block[] }[];
}

/** Blocks that repeat on every page and carry no content. */
const SKIP = new Set(["header", "footer", "page_header", "page_footer", "page_number"]);
const LABEL = /^((?:Figure|Fig\.|Table|Algorithm|Plate)\s*[\dA-Z]+(?:[.\-]\d+)*)/i;

async function call(method: string, url: string, body?: BodyInit, headers: Record<string, string> = {}) {
  const res = await fetch(url.startsWith("http") ? url : `${MINERU_URL}${url}`, {
    method,
    body,
    headers,
    signal: AbortSignal.timeout(BATCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`MinerU ${method} ${new URL(res.url).pathname}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}

/** Run one MinerU task on a page range and unpack its result into dir. */
async function parseRange(pdf: Buffer, range: string, dir: string, signal?: AbortSignal): Promise<StructuredContent> {
  const created = (await (
    await call(
      "POST",
      "/v1/tasks",
      JSON.stringify({ tier: TIER, page_range: range, files: [{ file_name: "document.pdf", bytes: pdf.length }] }),
      { "Content-Type": "application/json" },
    )
  ).json()) as { task_id: string; files: { upload: { url: string; headers?: Record<string, string> } }[] };
  const upload = created.files[0].upload;
  await call("PUT", upload.url, new Uint8Array(pdf), { ...upload.headers, "Content-Type": "application/octet-stream" });

  const started = Date.now();
  for (;;) {
    if (signal?.aborted) {
      await call("POST", `/v1/tasks/${created.task_id}/cancel`).catch(() => undefined);
      throw new Error("The parse was stopped.");
    }
    const task = (await (await call("GET", `/v1/tasks/${created.task_id}`)).json()) as {
      status: string;
      error?: { message?: string } | null;
      files: { result_url?: string | null; error?: { message?: string } | null }[];
    };
    if (task.status === "completed") {
      const zip = Buffer.from(await (await call("GET", task.files[0].result_url!)).arrayBuffer());
      const zipPath = path.join(dir, "result.zip");
      fs.writeFileSync(zipPath, zip);
      await run("unzip", ["-o", "-q", zipPath, "-d", dir]);
      return JSON.parse(fs.readFileSync(path.join(dir, "structured_content.json"), "utf8")) as StructuredContent;
    }
    if (["failed", "canceled", "partial"].includes(task.status)) {
      const why = task.files[0]?.error?.message ?? task.error?.message ?? task.status;
      throw new Error(`MinerU could not parse pages ${range}: ${why}`);
    }
    if (Date.now() - started > BATCH_TIMEOUT_MS) throw new Error(`MinerU took more than 30 minutes for pages ${range}.`);
    await new Promise((r) => setTimeout(r, 700));
  }
}

/** A simple HTML table (MinerU writes tables as HTML) as a Markdown table; other HTML stays as it is. */
export function htmlTableToMarkdown(html: string): string {
  if (!/^\s*<table[\s>]/i.test(html) || /\b(rowspan|colspan)=/i.test(html)) return html;
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) =>
    [...r[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) =>
      c[1]
        .replace(/<br\s*\/?>/gi, " ")
        .replace(/<[^>]+>/g, "")
        .replace(/\|/g, "\\|")
        .replace(/\s+/g, " ")
        .trim(),
    ),
  );
  if (!rows.length || !rows[0].length) return html;
  const width = Math.max(...rows.map((r) => r.length));
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
  return [line(rows[0]), `| ${Array(width).fill("---").join(" | ")} |`, ...rows.slice(1).map(line)].join("\n");
}

/** One page of MinerU blocks as Markdown. Figures are copied into figureDir. */
function pageMarkdown(
  blocks: Block[],
  page: number,
  resultDir: string,
  figureDir: string | undefined,
  figures: FigureRecord[],
): string {
  const out: string[] = [];
  for (const b of blocks) {
    if (SKIP.has(b.type)) continue;
    const text = (b.content ?? "").trim();
    const captions = (b.captions ?? []).map((c) => (c.content ?? "").trim()).filter(Boolean);
    const footnotes = (b.footnotes ?? []).map((c) => (c.content ?? "").trim()).filter(Boolean);
    switch (b.type) {
      case "title":
        if (text) out.push(`# ${text}`);
        break;
      case "paragraph_title":
        if (text) out.push(`${"#".repeat(Math.min(6, Math.max(2, b.level ?? 2)))} ${text}`);
        break;
      case "equation":
        if (text) out.push(`$$\n${text}\n$$`);
        break;
      case "image":
      case "chart": {
        const caption = captions.join(" ");
        const label = caption.match(LABEL)?.[1].replace(/[.:]$/, "") ?? "";
        const src = b.image_source ? path.join(resultDir, b.image_source) : null;
        if (figureDir && src && fs.existsSync(src)) {
          const file = `fig-${figures.length + 1}${path.extname(src).toLowerCase() || ".jpg"}`;
          fs.copyFileSync(src, path.join(figureDir, file));
          figures.push({ file, page, label, caption, width: 0, height: 0 });
          out.push(`![${label}](${file})`);
        } else out.push("<!-- image -->");
        out.push(...captions, ...footnotes);
        break;
      }
      case "table":
        out.push(...captions);
        if (text) out.push(htmlTableToMarkdown(text));
        out.push(...footnotes);
        break;
      case "code":
        out.push(...captions);
        if (text)
          out.push(
            b.sub_type === "algorithm"
              ? // An algorithm has LaTeX in it: keep its lines, but let the math render.
                text
                  .split("\n")
                  .map((l) => l.replace(/^\s+/, (s) => " ".repeat(s.length)))
                  .join("  \n")
              : `\`\`\`\n${text}\n\`\`\``,
          );
        out.push(...footnotes);
        break;
      default:
        // text, list, index, ref_text, footnote, aside, …
        if (text) out.push(text);
        out.push(...captions, ...footnotes);
    }
  }
  return out.join("\n\n");
}

export interface FigureRecord {
  file: string;
  page: number;
  label: string;
  caption: string;
  width: number;
  height: number;
}

/**
 * Convert a PDF with MinerU. Returns the text with "[Page N]" markers. With figureDir, figures are
 * saved there with figures.json (the same format as the Docling parse).
 */
export async function mineruText(
  pdfPath: string,
  pageCount: number,
  opts: { figureDir?: string; onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<string> {
  const pdf = fs.readFileSync(pdfPath);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "ko-mineru-"));
  const figures: FigureRecord[] = [];
  const pages = new Map<number, string>();
  if (opts.figureDir) {
    fs.rmSync(opts.figureDir, { recursive: true, force: true });
    fs.mkdirSync(opts.figureDir, { recursive: true });
  }
  try {
    opts.onProgress?.(0, pageCount);
    for (let start = 1; start <= pageCount; start += BATCH) {
      const end = Math.min(pageCount, start + BATCH - 1);
      const dir = path.join(work, `${start}`);
      fs.mkdirSync(dir);
      const result = await parseRange(pdf, `${start}-${end}`, dir, opts.signal);
      for (const p of result.pages) {
        const page = p.page_idx + 1; // page_idx counts from the start of the PDF, from 0
        pages.set(page, pageMarkdown(p.blocks, page, dir, opts.figureDir, figures));
      }
      fs.rmSync(dir, { recursive: true, force: true });
      opts.onProgress?.(end, pageCount);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (opts.figureDir) fs.writeFileSync(path.join(opts.figureDir, "figures.json"), JSON.stringify(figures, null, 1));
  return Array.from({ length: pageCount }, (_, i) => `[Page ${i + 1}]\n${(pages.get(i + 1) ?? "").trim()}`).join("\n\n");
}

/** Page numbers as a MinerU page_range: [3, 4, 5, 9] → "3-5,9". */
function toRange(pages: number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < pages.length; ) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    parts.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j + 1;
  }
  return parts.join(",");
}

/**
 * Convert some pages of a PDF with MinerU (for the formula test and the formula pass). Figures are
 * not saved: each picture becomes "<!-- image -->", and the caller keeps the old figure links.
 * onPage runs after each batch for each of its pages ("" when MinerU gave nothing for a page).
 */
export async function mineruPages(
  pdfPath: string,
  pages: number[],
  opts: { onPage: (page: number, markdown: string) => void; signal?: AbortSignal },
): Promise<void> {
  const pdf = fs.readFileSync(pdfPath);
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const size = Math.min(BATCH, 20); // small batches, so progress shows
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "ko-mineru-"));
  try {
    for (let i = 0; i < sorted.length; i += size) {
      const batch = sorted.slice(i, i + size);
      const dir = path.join(work, `${i}`);
      fs.mkdirSync(dir);
      const result = await parseRange(pdf, toRange(batch), dir, opts.signal);
      const byPage = new Map(result.pages.map((p) => [p.page_idx + 1, p.blocks]));
      for (const page of batch) {
        const blocks = byPage.get(page);
        opts.onPage(page, blocks ? pageMarkdown(blocks, page, dir, undefined, []) : "");
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
