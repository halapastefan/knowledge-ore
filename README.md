# Knowledge Ore

A local-first web app that helps you digest a research paper from a field you do not know.

You drop in a PDF. The app maps the paper's concepts and their prerequisites, finds the gaps in your
knowledge, teaches those gaps in dependency order, supports you while you read, and checks your
understanding by making you explain ideas in your own words. Every concept goes into a personal
knowledge graph, so each new paper attaches to what you already know.

## Why it works this way

The design follows a few well-supported findings from learning science:

| Finding | What the app does |
|---|---|
| New knowledge attaches to prior knowledge (schema theory) | Builds a prerequisite graph; lessons use analogies from **your** background (Profile page). |
| Working memory is small (cognitive load theory) | Teaches the missing prerequisites **before** you read the paper. One concept at a time. |
| Generating beats reading (generation effect) | Asks you to predict before each lesson and before each section. |
| Explaining exposes gaps (self-explanation, Feynman) | "Explain it back" after every lesson; the model grades understanding, not fluency. |
| Recall beats rereading, spaced over time | Concepts you explain enter a spaced review queue. |
| Fluent AI summaries create an illusion of understanding | The AI scaffolds and checks; **your** explanations and summaries are what the graph stores. |
| A model's memory is not a source | Lessons cite the paper and your reference library with exact quotes; the server checks each quote and labels each part by origin. |

## The flow for one paper

1. **Map**: the model reads the paper's text and gives a summary, problem, contribution, structure, concepts.
2. **Diagnose**: rate each concept: new / heard of it / can explain it.
3. **Learn**: a learning path of your gaps, in prerequisite order. Predict → layered lesson → explain back → feedback.
   Each lesson gets the full paper text and the best excerpts from your **References**, and cites them.
4. **Read**: the parsed paper (formulas as LaTeX, figures in place; "Open the PDF" shows the original) next to a section guide. Predict the answer to a guiding question, ask for a plain or precise explanation, or ask the paper questions.
5. **Consolidate**: write a summary from memory; the model compares it with the paper and asks a critical question.

The **Graph** page shows all concepts across papers, coloured by mastery. **Review** shows concepts due for recall.
**Progress** shows what the app believes you know (per concept), predicted recall and the next review time.
**References** holds textbooks, notes and surveys that lessons search and cite (see below).

## Grounded lessons

A lesson must not depend on what the model remembers about a paper: for a paper from an unfamiliar field,
the model may not know it, and you cannot spot an invented detail.

- A lesson has a **general part** (shared by all papers, stored on the `Concept` node) and a **paper part**
  for each paper ("In this paper" and an example in the paper's notation, stored on the paper's `USES`
  relationship). Opening a concept from a second paper makes only the paper part for that paper.
- The lesson call receives the **full paper text**. The paper part may use only that text; when the paper
  does not state something, the lesson says so. The general part must not contain facts about one paper.
- It also receives the 5 best **reference excerpts** for the concept (BM25 keyword search over your
  reference library). General facts come from them where they cover the point. The search skips the
  table of contents, the index and the bibliography (`skipReason()` in `server/library.ts`): they list
  many concept names but explain nothing. The References page ("View parsing") marks these chunks.
- **Figures and formulas in references.** The parser saves each picture of a reference as a PNG
  (`data/references/<id>/fig-N.png`, listed in `figures.json`); the text links it in place. A lesson
  shows the figures from the pages of its verified reference quotes. Formulas that the first parse
  left as placeholders are converted by a second pass on only those pages: with a running MinerU
  server, MinerU converts each of these pages again (about 1–3 s per page); else Docling's formula
  model converts the formulas (`scripts/formula_pages.py`, about 20 s per formula). It runs in the
  background, the reference stays usable, and a stopped pass continues where it stopped. "Test
  MinerU" (or "Test formulas" with Docling) on a chunk or a page shows the result next to the PDF
  first; "Use the new version" applies only the pages that you looked at. `KO_FORMULA_PASS=manual` turns off the automatic start
  after a parse; then use "Convert formulas" in the parse viewer. "Parse again" keeps the current
  text until the new parse succeeds.
- Every sourced statement carries a marker (`[cN]` for references, `[pN]` for the paper) and an exact quote.
- The server **checks each quote mechanically** (`server/evidence.ts`): it reduces the quote and the
  source to letters and digits, searches for the quote, and takes the page from the `[Page N]` markers.
  No model is involved in the check. If quotes fail (or one quote is reused), the model gets the list of
  failed citations once and must correct them; after that the result is saved with the failures marked.
- The UI shows each citation in green (found) or red with "?" (not found), a source list with
  "Open" links to the PDF page, and an origin label on each part: *From the paper*, *From a reference*,
  or *Model knowledge, not checked*.

- **Grading** ("Explain it back") also gets the paper text and the lesson. The grader checks each
  statement you make about the paper against the paper, cites it with `[pN]`, and shows the result as
  "Checked against the paper". The same quote check and correction round apply. In Review mode the
  grading has no paper, because a review tests the concept, not one paper.

Lessons made before this feature show a "Regenerate with sources" button.

## Readiness lock on "In this paper"

A paper part that uses many unknown concepts is mostly in-place explanations of other terms. It is
therefore **hard-locked** until the learner understands `READY_SHARE` = 80% of the concepts it uses
(`repo.readiness`): the concept's graph neighbours that the paper uses, plus every concept that the
part's text mentions (the same matcher as the term linking, `shared/terms.ts`). Known = `understood` or
`mastered` (from a grade, or a Diagnose self-rating).

- While locked, `GET /api/concepts/:key?sourceId=` does not send the paper part, and
  `POST /api/concepts/:key/lesson` with `scope: "paper"` answers 409. A full lesson then writes only
  the general part and does not read the paper.
- The UI shows the share, a progress bar with the 80% mark, and the missing concepts (not-known first,
  prerequisites before later concepts).
- A part stores `readinessAtWrite`; when the share has grown by 15 points or more, the UI offers
  "Rewrite it for what you know now".

## Unknown terms

An undefined term in a lesson costs working memory. Two mechanisms handle it:

- **Prevention (prompt).** Lessons, paper parts and grading get the learner's vocabulary from the graph
  (`repo.vocabulary`): known concepts (understood, mastered), partly known (familiar), and not known yet,
  with their definitions and a flag for concepts that come later in the learning path. The model must
  explain an unknown term in the same sentence or avoid it; a later concept gets only a short explanation
  and "you study it later". `GET /api/concepts/:key/vocabulary` shows what the model receives.
- **Help in the UI.** `web/src/components/terms.tsx` is a rehype plugin: it marks the first occurrence of
  each concept name from the graph (also plurals, hyphen/space forms, the name without a generic last word
  such as "architecture", and abbreviations in parentheses with exact case) with a dotted underline in the
  mastery colour. Hover or click shows the definition and "Study this first". Code, links, headings and
  formulas are not marked; the concept of the current lesson is not marked in its own lesson.

## Courses of YouTube lectures

The **Courses** page holds courses made of YouTube lectures (`server/courses.ts`, `server/courseRoutes.ts`).

- **Add lectures**: paste YouTube links, one per line. The server reads the title, length and captions
  (`server/youtube.ts`): YouTube's player API with a mobile client, else `yt-dlp` when installed
  (`KO_YTDLP`). It prefers captions by the uploader in `KO_CAPTION_LANG` (default `en`), then automatic
  captions. Without captions, paste the transcript ("Show transcript" on YouTube, or SRT/VTT).
- **Notes while watching**: a note gets the video time when you start typing (press `n` to start,
  Ctrl+Enter saves). The video can pause while you write. Click a note's time to jump back.
- **Videos that cannot be embedded**: the app opens a YouTube window and keeps a clock for note times.
  Or click "Download the video with yt-dlp" (`server/videoDownload.ts`, needs `yt-dlp` and `ffmpeg`):
  the file goes to `data/videos/<videoId>.mp4` (720p at most, `KO_VIDEO_HEIGHT`) and plays in the page.
  This is for your own use only; YouTube's terms do not allow downloads.
- **Questions**: when a lecture gets captions, the server writes question cards in the background;
  "Write more questions" adds more. The model gets the captions (and your notes) and writes
  one-idea question cards. Each card quotes the transcript; the server finds the quote in the captions
  (no model involved) and takes the card's timestamp from it. A card whose quote is not found is marked.
- **Concepts**: the same learning map as for a paper. The model reads the captions and lists the
  lecture's parts (with start times) and its concepts with prerequisites and relations
  (`extractLecture()`); they merge into the shared concept graph (`linkConcepts()`), so a concept
  from a paper and from a lecture is one node with one mastery. It runs once, when a lecture gets
  captions; "Map again" replaces it. The Concepts tab lists them in learning order, with ratings.
- **Spaced repetition**: answer from memory, show the answer, rate Again / Hard / Good / Easy (keys 1–4).
  Scheduling is SM-2 style (`nextState()`); new cards are due at once.

```
(:Course)-[:HAS_LECTURE]->(:Lecture {idx, videoId})      captions in data/lectures/<id>.json
(:LectureNote {t, text})-[:ON]->(:Lecture)
(:Card {question, answer, quote, t, ease, interval, reps, nextReview})-[:FROM]->(:Lecture)
(:Lecture {tldr, goals, chapters})-[:USES {importance, t}]->(:Concept)
```

## Setup

Requirements: Node 20+, an [OpenRouter](https://openrouter.ai) API key, and (recommended)
[Docling](https://github.com/docling-project/docling) for PDF parsing:

```bash
pipx install docling   # optional; without it the app uses a plain text extractor
```

Best results for books and papers with math: run a [MinerU](https://github.com/opendatalab/MinerU)
server next to the app. The app uses it automatically when it answers at `KO_MINERU_URL`
(default `http://127.0.0.1:8000`):

```bash
mineru-api --host 127.0.0.1 --port 8000   # MinerU 4.x; keep it running
```

```bash
npm install
cp .env.example .env   # then set OPENROUTER_API_KEY
npm run dev            # web on http://localhost:5173, API on :8787
```

Production-style run (one process on `KO_API_PORT`, default 8787):

```bash
npm run build && npm start
```

## Architecture

```
web/        React + Vite frontend
server/
  index.ts  Hono HTTP API, learning-path ordering
  llm.ts       LLM calls via OpenRouter (JSON-schema outputs validated with Zod), tutor prompt
  pdf.ts       PDF → Markdown with [Page N] markers: MinerU, else Docling, else unpdf
  mineru.ts    MinerU server client (task API, page batches, figures, LaTeX formulas)
  repo.ts      Knowledge graph queries (Cypher)
  tracker.ts   Knowledge tracking: belief (Bayesian knowledge tracing), decay, review schedule. Pure; `npm test`
  library.ts   Reference library: chunking and BM25 search
  evidence.ts  Mechanical check of cited quotes
  db.ts        RelateDB connection and schema
scripts/
  pdf_to_markdown.py  Docling conversion, called by the server
data/       knowledge.rl (graph database) + pdfs/ and references/ (PDF + extracted .txt) — git-ignored, all local
```

- **Database**: [RelateDB](https://relatedb.ai/), an embedded graph database with Cypher. One file: `data/knowledge.rl`.
- **Model**: `deepseek/deepseek-v4.1-flash` through OpenRouter (1M-token context). Change it with `KO_MODEL`;
  any OpenRouter model that supports `response_format` works.
- **PDF handling**: the server converts the PDF locally into Markdown with `[Page N]` markers.
  With a running MinerU server it uses MinerU (about 1 s per page: formulas as LaTeX, inline math
  included, figures with captions, no page headers or page numbers; `KO_MINERU_TIER`, default
  `standard`). Else it uses Docling (headings, tables, reading order, OCR for scans), and if Docling
  is not installed or fails, unpdf (text layer only). `KO_PDF_PARSER` (`auto`, `mineru`, `docling`,
  `unpdf`) forces a parser; the result is cached as `data/pdfs/<id>.txt`, and the figures of a paper
  go to `data/pdfs/<id>/`. "Parse again" in the Read step parses a paper again; the current text
  stays until the new parse succeeds, and the map and lessons do not change. The first Docling run
  downloads its models and takes longer.
- **Caching**: the paper text goes first in each prompt, so providers with prefix caching can reuse it
  across questions about one paper.
- **Structured output**: each task has a Zod schema. The request sends it as a strict JSON schema and also
  in the prompt; the answer is validated, with one automatic retry on invalid JSON.
- **Privacy**: your PDFs and graph stay on disk. The extracted paper text goes to OpenRouter and the model provider.

### Graph model

```
(:Source)-[:HAS_SECTION]->(:Section)
(:Source)-[:USES {importance, lesson}]->(:Concept)   lesson = the paper part of the lesson (JSON)
(:Concept)-[:PREREQUISITE_OF]->(:Concept)
(:Concept)-[:RELATED {type}]->(:Concept)
(:Note {kind: explanation|summary})-[:ABOUT]->(:Concept|:Source)
(:Attempt {kind: attempt|rating, at, score, level})-[:ON]->(:Concept)   append-only log; the belief on the Concept is derived from it
(:Reference)-[:HAS_CHUNK]->(:Chunk {heading, pageStart, pageEnd, text})
```

Concepts merge across papers by a normalised name (`key`). The extraction prompt receives the names
already in your graph, so the model reuses them when a new paper uses the same idea.

Mastery levels: `unknown → familiar → understood → mastered`, derived from the belief P (see methodology.md). Self-ratings from Diagnose are marked
as unchecked until you explain the concept back.

## Ideas for later

- Embeddings for reference search and concept merging (RelateDB stores vectors; its docs show no vector
  index, so the search would run in Node.js).
- Web articles as sources, not only PDFs.
- Highlighting in the PDF, with notes linked to concepts.
- Streaming responses in the UI.
- Knowledge tracking, next steps from the spec: a next-concept selector that logs its scores, credit and blame for prerequisites, item difficulty per bucket, a per-learner learning rate, and a simulator gate for tracker changes.
