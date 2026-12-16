import OpenAI from "openai";
import * as z from "zod/v4";

/**
 * LLM access through OpenRouter (OpenAI-compatible API).
 * Default model: DeepSeek V4.1 Flash. Change it with KO_MODEL.
 */
const MODEL = process.env.KO_MODEL ?? "deepseek/deepseek-v4.1-flash";

let client: OpenAI | undefined;
function llm(): OpenAI {
  if (!process.env.OPENROUTER_API_KEY) throw new MissingKeyError();
  client ??= new OpenAI({
    baseURL: process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1",
    apiKey: process.env.OPENROUTER_API_KEY,
    defaultHeaders: { "X-Title": "Knowledge Ore" },
  });
  return client;
}

export class MissingKeyError extends Error {
  constructor() {
    super("OPENROUTER_API_KEY is not set. Add it to .env and restart the server.");
  }
}

type Effort = "low" | "medium" | "high";
type Msg = OpenAI.Chat.ChatCompletionMessageParam;

/**
 * The tutor's stance. Stable text first, so providers with prefix caching can reuse it.
 * The main rule: the learner does the thinking; the model scaffolds and checks.
 */
const TUTOR_SYSTEM = `You are the tutor inside "Knowledge Ore", a personal tool for digesting research papers from fields the learner does not know.

Principles you follow (from learning science):
- New knowledge must attach to what the learner already knows. Use their stated background for analogies.
- Working memory is small. Introduce one idea at a time. Define every term before you use it.
- The learner learns by generating: predicting, explaining, recalling. Prefer prompting them to think over handing them conclusions.
- Be precise. Do not oversimplify to the point of being wrong; say where an analogy breaks.
- Name misconceptions explicitly and kindly.
- Write in clear, plain English with short sentences. Use Markdown. Use LaTeX ($...$) only when a formula is essential, and always explain each symbol.`;

/** ~4 chars per token; stay well inside the model's 1M-token context. */
const MAX_PAPER_CHARS = 2_500_000;

/** The paper goes first in the user message, so repeated calls about one paper share a prefix. */
function paperBlock(paperText: string): string {
  if (paperText.length > MAX_PAPER_CHARS)
    throw new Error("The paper text is too long for the model context. Split the PDF into parts.");
  return `<paper>\nThe paper was converted from PDF to Markdown. "[Page N]" marks the start of page N.\n\n${paperText}\n</paper>\n\n`;
}

async function complete(messages: Msg[], effort: Effort, responseFormat?: OpenAI.ResponseFormatJSONSchema) {
  const res = await llm().chat.completions.create({
    model: MODEL,
    max_tokens: 32000,
    reasoning_effort: effort,
    messages: [{ role: "system", content: TUTOR_SYSTEM }, ...messages],
    ...(responseFormat && {
      response_format: responseFormat,
      // OpenRouter: route only to providers that honour response_format.
      provider: { require_parameters: true },
    }),
  } as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming);
  const choice = res.choices[0];
  if (!choice) throw new Error("The model returned no answer.");
  if (choice.finish_reason === "length") throw new Error("The response was too long and was cut off.");
  if (choice.finish_reason === "content_filter") throw new Error("The provider blocked this response.");
  return choice.message.content ?? "";
}

function parseJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced ? fenced[1] : raw).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  return JSON.parse(start >= 0 && end > start ? body.slice(start, end + 1) : body);
}

/**
 * Ask for JSON that matches a Zod schema. The schema goes both in `response_format`
 * (structured outputs) and in the prompt, and the result is validated with Zod.
 * Up to two retries with the validation error, because smaller models sometimes slip.
 * Empty required text fields count as invalid: some providers return a schema-valid object of "".
 */
async function structured<S extends z.ZodType>(
  name: string,
  schema: S,
  prompt: string,
  opts: {
    effort?: Effort;
    mayBeEmpty?: string[];
    /**
     * A content check after validation, e.g. "are the quotes real?". When it reports a problem,
     * the model gets one chance to correct it; after that the result is accepted as it is.
     */
    check?: (out: z.infer<S>) => string | null;
  } = {},
): Promise<z.infer<S>> {
  const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  const messages: Msg[] = [
    {
      role: "user",
      content: `${prompt}\n\nRespond with one JSON object only, no prose, that matches this JSON Schema. Fill every text field with real content. When a list has nothing to report, return an empty list; do not add an item that says "none":\n${JSON.stringify(jsonSchema)}`,
    },
  ];
  const format: OpenAI.ResponseFormatJSONSchema = {
    type: "json_schema",
    json_schema: { name, schema: jsonSchema, strict: true },
  };
  let lastError = "";
  let corrected = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = await complete(messages, opts.effort ?? "medium", format);
    try {
      const parsed = schema.parse(parseJson(raw)) as Record<string, unknown>;
      const empty = Object.entries(parsed)
        .filter(([k, v]) => typeof v === "string" && !v.trim() && !opts.mayBeEmpty?.includes(k))
        .map(([k]) => k);
      if (empty.length) throw new Error(`These fields are empty: ${empty.join(", ")}. Write real content for each.`);
      const problem = !corrected && attempt < 2 ? opts.check?.(parsed as z.infer<S>) : null;
      if (problem) {
        corrected = true;
        console.warn(`[llm] ${name}: content check failed, asking for a correction: ${problem.slice(0, 300)}`);
        messages.push(
          { role: "assistant", content: raw },
          { role: "user", content: `${problem}\nReturn the whole corrected JSON object only.` },
        );
        continue;
      }
      return parsed as z.infer<S>;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.warn(`[llm] ${name}: invalid output (attempt ${attempt + 1}): ${lastError.slice(0, 200)}`);
      messages.push(
        { role: "assistant", content: raw },
        { role: "user", content: `That JSON is invalid: ${lastError.slice(0, 2000)}\nReturn the corrected JSON object only.` },
      );
    }
  }
  throw new Error(`The model returned JSON that does not match the expected format: ${lastError.slice(0, 300)}`);
}

async function text(messages: Msg[], opts: { effort?: Effort } = {}): Promise<string> {
  return complete(messages, opts.effort ?? "medium");
}

function backgroundLine(background: string) {
  return background.trim()
    ? `Learner background (use it for analogies): ${background.trim()}`
    : "Learner background: not stated. Assume a curious, technically literate adult.";
}

// ---------- 1. Map the paper ----------

export const ExtractionSchema = z.object({
  title: z.string(),
  authors: z.array(z.string()),
  year: z.string().describe("Publication year, or empty string if unknown"),
  field: z.string().describe("The research field, in plain words"),
  tldr: z.string().describe("One or two plain-language sentences a newcomer understands"),
  problem: z.string().describe("What problem the paper addresses and why it is hard"),
  contribution: z.string().describe("What the paper claims to add that is new"),
  whyItMatters: z.string(),
  sections: z.array(
    z.object({
      title: z.string(),
      pages: z.string().describe("Page range, e.g. '3-5'"),
      gist: z.string().describe("Two or three plain sentences: what this section does"),
      guidingQuestion: z.string().describe("A question the reader should be able to answer after this section"),
    }),
  ),
  concepts: z.array(
    z.object({
      name: z.string().describe("Canonical, general name (e.g. 'gradient descent', not 'our GD variant')"),
      definition: z.string().describe("One or two precise sentences, no undefined jargon"),
      importance: z
        .enum(["core", "supporting", "background"])
        .describe("core = the paper's own ideas; supporting = used heavily; background = assumed prior knowledge"),
      prerequisites: z.array(z.string()).describe("Names of other concepts in this list that one must know first"),
      related: z.array(
        z.object({
          name: z.string(),
          type: z.enum(["is_a", "part_of", "contrasts_with", "used_with"]),
        }),
      ),
    }),
  ),
});
export type Extraction = z.infer<typeof ExtractionSchema>;

export async function extractPaper(paperText: string, knownConcepts: string[]): Promise<Extraction> {
  const known = knownConcepts.length
    ? `The learner's knowledge graph already contains these concepts. Reuse these exact names when the paper uses the same idea:\n${knownConcepts.join("; ")}`
    : "The learner's knowledge graph is empty.";
  return structured(
    "paper_map",
    ExtractionSchema,
    `${paperBlock(paperText)}Build a learning map of this paper for a newcomer to its field.

Concepts: list every concept a newcomer must understand to follow the paper's main argument (typically 12-30). Include the background concepts the authors assume but never explain; those are what newcomers lack. Prerequisites must form a DAG and refer only to names in the list.

Sections: follow the paper's real structure. Use the [Page N] markers for page ranges.

${known}`,
    { effort: "high", mayBeEmpty: ["year"] },
  );
}

// ---------- 2. Teach one concept ----------

/**
 * A lesson has two parts:
 * - the general part, shared by every paper that uses the concept (stored on the Concept node);
 * - the paper part, one for each paper (stored on the paper's USES relationship to the concept).
 * General parts cite reference excerpts with [cN]; paper parts cite the paper with [pN].
 */
const refEvidence = z
  .array(
    z.object({
      n: z.number().describe("The citation number N, as used in the [cN] markers"),
      source: z.string().describe('The id of a reference excerpt, such as "R2"'),
      quote: z
        .string()
        .max(400)
        .describe("An exact copy of one or two sentences from that excerpt, at most 300 characters, no ellipses"),
    }),
  )
  .describe("One item for each [cN] marker in the general part");

const paperFields = {
  inThisPaper: z
    .string()
    .describe("Markdown, 2-4 short paragraphs. The role of the concept in this paper, only from the paper text, with [pN] citations"),
  paperExample: z
    .string()
    .describe("Markdown. A short worked example in the paper's own setting, notation and symbols, with [pN] citations"),
  paperEvidence: z
    .array(
      z.object({
        n: z.number().describe("The citation number N, as used in the [pN] markers"),
        quote: z
          .string()
          .max(400)
          .describe("An exact copy of one or two sentences from the paper, at most 300 characters, no ellipses"),
      }),
    )
    .describe("One item for each [pN] marker in the paper part"),
};

export const GeneralLessonSchema = z.object({
  primingQuestion: z
    .string()
    .describe("A question to ask BEFORE the lesson, so the learner predicts or recalls first"),
  intuition: z.string().describe("Markdown. The core idea in plain words, in 2-4 short paragraphs"),
  analogy: z.string().describe("Markdown. An analogy from the learner's background, and where the analogy breaks"),
  precise: z.string().describe("Markdown. The precise, general version, with the terms an expert uses"),
  example: z.string().describe("Markdown. A small worked, concrete example, independent of any one paper"),
  misconceptions: z.array(z.string()),
  checkQuestion: z.string().describe("An explain-back prompt: ask the learner to explain the idea in their own words"),
  evidence: refEvidence,
});
export const FullLessonSchema = GeneralLessonSchema.extend(paperFields);
export const PaperPartSchema = z.object(paperFields);

export type GeneralLesson = z.infer<typeof GeneralLessonSchema>;
export type FullLesson = z.infer<typeof FullLessonSchema>;
export type PaperPart = z.infer<typeof PaperPartSchema>;

export interface ReferenceExcerpt {
  tag: string;
  title: string;
  heading: string;
  pages: string;
  text: string;
}

function referencesBlock(refs: ReferenceExcerpt[]): string {
  if (!refs.length) return "";
  return `<references>
Excerpts from the learner's reference library (textbooks, notes, surveys). "[Page N]" marks the start of page N.
${refs
  .map((r) => `<reference id="${r.tag}" title="${r.title.replace(/"/g, "'")}" section="${r.heading.replace(/"/g, "'")}" pages="${r.pages}">\n${r.text}\n</reference>`)
  .join("\n")}
</references>

`;
}

const QUOTE_RULE =
  'Each "quote" must be copied character for character from the cited source: one or two sentences, at most 300 characters, no ellipses, no formulas, no text you changed. A quote that is not in the source counts as an error.';

const PAPER_RULES = `Rules for the paper part ("inThisPaper", "paperExample", "paperEvidence"):
- Use ONLY the paper text above, never your memory of this or any other paper. Cite each statement with [pN] directly after it, for example "The authors scale the scores [p2]."
- When the paper does not state something the learner would expect (a value, a reason, a design choice), write that the paper does not say it. Do not fill the gap from memory.
- Keep it short: "inThisPaper" is 2-4 short paragraphs about the role of the concept in the paper's argument, not a summary of the paper. "paperExample" is one small example.
- "paperExample" uses the paper's symbols and setting. If you invent numbers for illustration, say so.
- Every [pN] needs exactly one item in "paperEvidence". ${QUOTE_RULE}`;

function generalRules(refs: ReferenceExcerpt[]) {
  const ids = refs.map((r) => `"${r.tag}" = ${r.title}, ${r.heading}`).join("; ");
  return `Rules for the general part (all other fields):
- It must be true for the concept in general, not only in one paper. Do not put facts about a specific paper in it.
- ${refs.length ? `Reference excerpts you can cite: ${ids}. When an excerpt covers a point, base the point on it and cite it with [cN] directly after the statement.` : "No reference excerpts are available: leave \"evidence\" empty and use no [cN] markers."}
- When no excerpt covers a point, you may use your general knowledge, but do not add a citation for it.
- "intuition" and "analogy" are your own teaching. Cite only when you state a fact from an excerpt.
- Every [cN] needs exactly one item in "evidence". ${QUOTE_RULE}`;
}

export interface Vocabulary {
  known: string[];
  partial: string[];
  unknown: { name: string; definition: string; later: boolean }[];
}

/**
 * What the learner knows. An undefined term costs working memory (extraneous load), so the model
 * must explain an unknown term where it first uses it, or avoid it (the pre-training principle).
 */
function vocabularyBlock(v: Vocabulary): string {
  const unknown = v.unknown
    .map((u) => `  - ${u.name}${u.later ? " [comes LATER in the learner's path]" : ""}: ${u.definition}`)
    .join("\n");
  return `The learner's vocabulary:
- Known (use freely, do not re-teach): ${v.known.join("; ") || "none recorded"}.
- Partly known (heard of it, not yet checked; add a short reminder the first time you use it): ${v.partial.join("; ") || "none"}.
- Not known yet:
${unknown || "  (none listed)"}
Vocabulary rules:
- Avoid a term that is not known when you can say the same thing in plain words.
- When you must use it, explain it in plain words in the same sentence, the first time you use it. Example: "the encoder-decoder shape (one part reads the input sentence, a second part writes the output)".
- For a term that comes LATER in the learner's path, give only that short explanation and say that the learner studies it later. Do not teach it here.
- The same rules apply to every other technical term that is not in the known list, also to notation and abbreviations.`;
}

function learnerLines(background: string, vocab: Vocabulary) {
  return `${backgroundLine(background)}
${vocabularyBlock(vocab)}`;
}

/** The whole lesson: the general part, plus the paper part when a paper is given. */
export async function teachConcept(args: {
  name: string;
  definition: string;
  background: string;
  vocab: Vocabulary;
  paper?: { title: string; text: string };
  references: ReferenceExcerpt[];
  check?: (out: { evidence: GeneralLesson["evidence"]; paperEvidence?: PaperPart["paperEvidence"] }) => string | null;
}): Promise<{ general: GeneralLesson; paperPart: PaperPart | null }> {
  const prompt = (paper: string, rules: string) =>
    `${paper}${referencesBlock(args.references)}Teach the concept "${args.name}" (working definition: ${args.definition}).

${learnerLines(args.background, args.vocab)}

${rules}`;
  if (!args.paper) {
    const general = await structured("lesson", GeneralLessonSchema, prompt("", generalRules(args.references)), {
      check: args.check,
    });
    return { general, paperPart: null };
  }
  const full = await structured(
    "lesson",
    FullLessonSchema,
    prompt(
      paperBlock(args.paper.text),
      `The learner studies the concept in order to read the paper above: "${args.paper.title}".

${generalRules(args.references)}

${PAPER_RULES}`,
    ),
    { check: args.check },
  );
  const { inThisPaper, paperExample, paperEvidence, ...general } = full;
  return { general, paperPart: { inThisPaper, paperExample, paperEvidence } };
}

/** Only the paper part, for a concept that already has a general lesson from another paper. */
export async function teachPaperPart(args: {
  name: string;
  definition: string;
  background: string;
  vocab: Vocabulary;
  generalPrecise: string;
  paper: { title: string; text: string };
  check?: (out: { paperEvidence: PaperPart["paperEvidence"] }) => string | null;
}): Promise<PaperPart> {
  return structured(
    "paper_part",
    PaperPartSchema,
    `${paperBlock(args.paper.text)}The learner already had a general lesson on the concept "${args.name}" (working definition: ${args.definition}).
Its precise part said:
"""
${args.generalPrecise}
"""

Now the learner reads the paper above: "${args.paper.title}". Explain how THIS paper uses the concept: its role, the paper's own notation, and any way the paper's use differs from the general definition.

${learnerLines(args.background, args.vocab)}

${PAPER_RULES}`,
    { check: args.check },
  );
}

// ---------- 3. Check an explanation (explain-back / Feynman) ----------

export const GradeSchema = z.object({
  level: z
    .enum(["missing", "partial", "solid", "excellent"])
    .describe("missing = wrong or empty; partial = has gaps; solid = correct core; excellent = correct and connected"),
  whatIsRight: z.string().describe("Markdown. What the learner got right, specifically"),
  gaps: z.array(z.string()).describe("Important things missing from the explanation"),
  misconceptions: z.array(z.string()).describe("Things the learner stated that are wrong"),
  paperCheck: z
    .string()
    .describe(
      "Markdown. Only when a paper is given: check each statement the learner makes about the paper against the paper text, with [pN] citations. Empty when no paper is given or the learner says nothing about the paper",
    ),
  paperEvidence: z
    .array(
      z.object({
        n: z.number().describe("The citation number N, as used in the [pN] markers"),
        quote: z
          .string()
          .max(400)
          .describe("An exact copy of one or two sentences from the paper, at most 300 characters, no ellipses"),
      }),
    )
    .describe("One item for each [pN] marker in paperCheck, gaps, misconceptions or followUp"),
  followUp: z.string().describe("One question that pushes the learner one step further"),
  modelAnswer: z.string().describe("Markdown. A short, excellent explanation for comparison"),
});
export type Grade = z.infer<typeof GradeSchema>;

/**
 * Grade an explain-back answer. With a paper, the grader also checks the learner's statements
 * about the paper against the paper text and cites it, so a wrong claim about the paper is caught
 * even when it sounds like a correct general statement.
 */
export async function gradeExplanation(args: {
  name: string;
  definition: string;
  prompt: string;
  answer: string;
  background: string;
  vocab?: Vocabulary;
  lesson?: { precise: string; inThisPaper?: string };
  paper?: { title: string; text: string };
  check?: (out: { paperEvidence: Grade["paperEvidence"] }) => string | null;
}): Promise<Grade> {
  const lesson = args.lesson
    ? `The lesson the learner had said (use it as the reference answer, but the paper text wins where they differ):
"""
${args.lesson.precise}
${args.lesson.inThisPaper ? `\nIn this paper:\n${args.lesson.inThisPaper}` : ""}
"""
`
    : "";
  const paperRules = args.paper
    ? `The learner studies the concept for the paper above: "${args.paper.title}".
- Check every statement the learner makes about the paper (what it does, its values, its reasons) against the paper text only. Put the result in "paperCheck": which statements the paper supports and which it contradicts or does not state, each with a [pN] citation.
- A statement about the paper that the paper contradicts is a misconception. A statement the paper does not make is a gap or a misconception, never a strength.
- You may also cite the paper with [pN] in "gaps", "misconceptions" and "followUp".
- Every [pN] needs exactly one item in "paperEvidence". Each "quote" must be copied character for character from the paper: ONE contiguous passage, one or two sentences, at most 300 characters, no ellipses, no formulas.`
    : `No paper is given: leave "paperCheck" empty and "paperEvidence" empty.`;
  return structured(
    "grade",
    GradeSchema,
    `${args.paper ? paperBlock(args.paper.text) : ""}The learner explains the concept "${args.name}" (reference definition: ${args.definition}).

${lesson}
Prompt they answered: ${args.prompt}

Their explanation:
"""
${args.answer}
"""

${args.vocab ? learnerLines(args.background, args.vocab) : backgroundLine(args.background)}
Your feedback follows the vocabulary rules too: the learner must understand every term in it.
Assess their understanding honestly. Do not reward vague or fluent-sounding text that lacks substance. Judge understanding, not writing style.

${paperRules}`,
    { effort: "medium", mayBeEmpty: ["whatIsRight", "paperCheck"], check: args.check },
  );
}

// ---------- 4. Reading support ----------

export async function explainSection(args: {
  paperText: string;
  section: { title: string; pages: string; gist: string };
  level: "plain" | "precise";
  prediction: string;
  background: string;
}): Promise<string> {
  return text([
    {
      role: "user",
      content: `${paperBlock(args.paperText)}Explain the section "${args.section.title}" (pages ${args.section.pages}) of this paper.
Level: ${args.level === "plain" ? "plain language for a newcomer, all jargon translated" : "precise, keep the field's terms but define each one"}.
${backgroundLine(args.background)}
${args.prediction.trim() ? `Before reading, the learner predicted: "${args.prediction.trim()}". Start by telling them, briefly, where their prediction was right and where it was off.` : ""}
Go paragraph by paragraph where it helps. Quote short key phrases from the paper and cite page numbers. End with what the reader should carry into the next section.`,
    },
  ]);
}

export async function askPaper(args: {
  paperText: string;
  history: { role: "user" | "assistant"; content: string }[];
  background: string;
}): Promise<string> {
  const [first, ...rest] = args.history;
  if (!first || first.role !== "user") throw new Error("The conversation must start with a question.");
  return text([
    {
      role: "user",
      content: `${paperBlock(args.paperText)}${backgroundLine(args.background)}
The learner reads this paper and asks you questions. Answer from the paper and cite page numbers. When the learner asks for a conclusion they could reach themselves, give a hint or a guiding question first, then the answer. Keep answers short.

Question: ${first.content}`,
    },
    ...rest.map((m) => ({ role: m.role, content: m.content })),
  ]);
}

// ---------- 5. Consolidate: critique the learner's own summary ----------

export const CritiqueSchema = z.object({
  level: z.enum(["missing", "partial", "solid", "excellent"]),
  strengths: z.array(z.string()),
  gaps: z.array(z.string()).describe("Key ideas or caveats from the paper the summary misses"),
  errors: z.array(z.string()).describe("Statements that misrepresent the paper"),
  challenge: z.string().describe("One critical-thinking question: what would weaken or break the paper's main claim?"),
});
export type Critique = z.infer<typeof CritiqueSchema>;

export async function critiqueSummary(args: { paperText: string; summary: string }): Promise<Critique> {
  return structured(
    "summary_critique",
    CritiqueSchema,
    `${paperBlock(args.paperText)}The learner wrote this summary of the paper in their own words:
"""
${args.summary}
"""
Compare it with the paper. Be specific and honest.`,
    { effort: "medium" },
  );
}

// ---------- 6. Lectures: question cards from the captions ----------

export const CardSetSchema = z.object({
  cards: z
    .array(
      z.object({
        kind: z
          .enum(["definition", "why", "how", "compare", "example", "apply"])
          .describe("definition = what is X; why = reason or motivation; how = mechanism or steps; compare = difference between two ideas; example = a concrete case from the lecture; apply = use the idea on a new case"),
        question: z.string().describe("Markdown. One clear question that tests one idea. Answerable from memory without the video"),
        answer: z.string().describe("Markdown. The answer the lecture supports, in 1-3 short sentences"),
        quote: z
          .string()
          .max(400)
          .describe("An exact copy of the transcript words that support the answer: ONE contiguous passage of 10-40 words, no timestamps, no ellipses"),
      }),
    )
    .describe("The question cards, in the order of the lecture"),
});
export type CardSet = z.infer<typeof CardSetSchema>;

/**
 * Write spaced-repetition questions from a lecture transcript. Each card cites the transcript;
 * the server finds the quote in the captions (mechanically) to get its timestamp.
 */
export async function generateCards(args: {
  title: string;
  courseTitle: string;
  transcript: string;
  count: number;
  focus?: string;
  notes: { t: string; text: string }[];
  existing: string[];
  background: string;
  check?: (out: CardSet) => string | null;
}): Promise<CardSet> {
  const notes = args.notes.length
    ? `The learner took these notes while watching (timestamp: note). Points they noted are important to them: cover them, and correct a note in your answer where the lecture says something different:
${args.notes.map((n) => `- [${n.t}] ${n.text}`).join("\n")}
`
    : "";
  const existing = args.existing.length
    ? `These questions exist already. Do not repeat them or ask the same thing in other words:
${args.existing.map((q) => `- ${q}`).join("\n")}
`
    : "";
  return structured(
    "lecture_cards",
    CardSetSchema,
    `<transcript>
The captions of the lecture "${args.title}" (course: "${args.courseTitle}"). "[m:ss]" marks the time. Automatic captions can contain recognition errors: read past them, and write terms correctly in questions and answers.

${args.transcript}
</transcript>

${notes}${existing}Write about ${args.count} question cards for spaced repetition about the lecture's content.
${args.focus?.trim() ? `The learner asks you to focus on: ${args.focus.trim()}\n` : ""}
Rules for good cards (minimum information principle):
- Each card tests ONE idea. Split a list or a long explanation into several cards.
- Test understanding, not wording: prefer "why" and "how" over trivia. Include a few "apply" or "compare" cards when the lecture supports them.
- Cover the important ideas of the whole lecture, in order. Skip greetings, jokes, logistics and sponsor messages.
- The question must make sense alone, months later, without the video: name the topic in the question. Do not write "in this video" or "the speaker".
- The answer may use only what the lecture says. Do not add facts from your own knowledge.
- "quote" is copied word for word from the transcript (ignore the [m:ss] markers): one contiguous passage, 10-40 words.

${backgroundLine(args.background)}`,
    { effort: "medium", check: args.check },
  );
}

// ---------- 7. Lectures: a learning map from the captions ----------

const conceptItem = ExtractionSchema.shape.concepts.element;

export const LectureMapSchema = z.object({
  field: z.string().describe("The field of the lecture, in plain words"),
  tldr: z.string().describe("One or two plain-language sentences a newcomer understands: what the lecture teaches"),
  goals: z.string().describe("Markdown list: what the learner can explain or do after the lecture (3-6 items)"),
  whyItMatters: z.string(),
  chapters: z
    .array(
      z.object({
        title: z.string(),
        start: z.string().describe('The time the chapter starts, from the [m:ss] markers, e.g. "12:30" or "1:02:05"'),
        gist: z.string().describe("Two or three plain sentences: what this part of the lecture does"),
        guidingQuestion: z.string().describe("A question the learner should be able to answer after this part"),
      }),
    )
    .describe("The parts of the lecture, in order"),
  concepts: z.array(
    conceptItem.extend({
      introducedAt: z
        .string()
        .describe('The time the lecture first explains or uses this concept, from the [m:ss] markers; "" for background it never names'),
    }),
  ),
});
export type LectureMap = z.infer<typeof LectureMapSchema>;

/** The same learning map as for a paper (concepts, prerequisites, relations), from a lecture transcript. */
export async function extractLecture(args: {
  title: string;
  courseTitle: string;
  transcript: string;
  knownConcepts: string[];
  check?: (out: LectureMap) => string | null;
}): Promise<LectureMap> {
  const known = args.knownConcepts.length
    ? `The learner's knowledge graph already contains these concepts. Reuse these exact names when the lecture uses the same idea:\n${args.knownConcepts.join("; ")}`
    : "The learner's knowledge graph is empty.";
  return structured(
    "lecture_map",
    LectureMapSchema,
    `<transcript>
The captions of the lecture "${args.title}" (course: "${args.courseTitle}"). "[m:ss]" marks the time. Automatic captions can contain recognition errors: read past them, and write terms correctly.

${args.transcript}
</transcript>

Build a learning map of this lecture for a newcomer to its field.

Concepts: list every concept a newcomer must understand to follow the lecture's main line (typically 10-30). Include the background concepts the lecturer assumes but never explains; those are what newcomers lack. Use canonical, general names. Prerequisites must form a DAG and refer only to names in the list. Skip logistics, jokes and course administration.

Chapters: follow the lecture's real structure (typically one part for each 5-15 minutes). Take the start times from the [m:ss] markers.

${known}`,
    { effort: "high", mayBeEmpty: ["introducedAt"], check: args.check },
  );
}
