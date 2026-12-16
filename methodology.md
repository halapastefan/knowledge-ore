# Learning methodology

The app is built on findings from learning science about how people learn a new field. A paper goes through 5 steps: **Map → Diagnose → Learn → Read → Consolidate**. A **Review** loop runs after that.

## The main principles

| Principle | What it says | Where the app uses it |
|---|---|---|
| **Schema theory** | You understand new knowledge only when it connects to knowledge you already have. | The concept map, the prerequisites, the 3D graph |
| **Cognitive load** | Working memory is small, and a dense paper overloads it. An undefined term adds load. | The learning path, step-by-step lessons, in-place explanations of unknown terms, and term definitions on hover |
| **Generation effect** | You remember more when you produce an answer than when you only read one. | The guesses, predictions and summaries |
| **Self-explanation (Feynman)** | When you explain an idea in your own words, you find your gaps. | "Explain it back" with grading |
| **Retrieval practice** | Recall from memory makes knowledge stronger than rereading does. | The summary from memory and the reviews |
| **Spacing** | Reviews with longer and longer intervals stop you from forgetting. | The review schedule, belief decay, the Progress page |
| **Illusion of understanding** | Text that feels clear is not always understood. | The grading checks evidence, not only your feeling |
| **Trusted sources** | You cannot check facts in a field that is new to you. | Lessons cite the paper and your references; the app checks each quote |

## How each step works

### 1. Map (schema first)

The model reads the full paper. It extracts the problem, the contribution, the sections, and the concepts. Each concept gets a definition, an importance level and prerequisites. The app sorts the concepts into a learning path: background, then supporting, then core. Concepts merge across papers, so you learn "Residual connection" one time only.

### 2. Diagnose (prior knowledge)

You rate each concept: New, Familiar, Understood or Mastered. The app then skips what you know and focuses on your gaps. Your profile background also adjusts the explanations.

### 3. Learn (the study loop for one concept)

1. **Priming question.** You guess an answer before the lesson starts. A wrong guess also helps, because it prepares your memory for the correct answer.
2. **Intuition and analogy.** You get the simple idea first, with a familiar comparison.
3. **Precise version and example.** You get the formal definition, a worked example, and the role of the concept in this paper.
4. **Misconceptions.** The lesson names the common errors directly.
5. **Sources.** A lesson has a general part, shared by all papers, and a part for each paper ("In this paper" and an example in the notation of the paper). The lesson gets the full paper text and the best excerpts from your reference library (textbooks, notes, surveys). Each fact from a source has a citation with an exact quote. The server checks that each quote occurs in the source and finds its page. Each part of the lesson shows its origin: "From the paper", "From a reference", or "Model knowledge, not checked".
6. **Unknown terms.** The lesson gets your vocabulary from the graph: the concepts that you know, the concepts that you only heard of, and the concepts that you do not know yet (with the ones that come later in your path). The model must explain an unknown term in plain words in the same sentence, or not use it. A term that comes later gets only a short explanation and the note "you study it later" (the pre-training principle). In all texts, the app also marks each concept name from your graph with a dotted underline in its mastery colour. On hover or click, a box shows its definition and a link "Study this first".
7. **"In this paper" opens when you are ready (hard lock).** The paper part uses many other concepts. With many unknown concepts, it is mostly explanations of other terms and teaches little. So it opens only when you understand **80%** of the concepts that it uses: the related concepts that this paper uses, and every concept that its text mentions. "Understood" comes from an explain-back grade of "Solid" or better, or from your own rating in Diagnose. Until then, a locked card shows your share and the concepts to study first. The app does not write a paper part while it is locked. When you know clearly more than at the time of writing, the app offers to rewrite the part. This follows mastery learning: the parts before the whole. "In this paper" becomes the integration step at the end, and the return visit is also spaced repetition.
8. **Explain it back.** You write your own explanation. The model grades it as missing, partial, solid or excellent. It shows what is correct, your gaps, your misconceptions, a model answer and a follow-up question. When you study for a paper, the grader also checks each of your statements about the paper against the paper text, with verified quotes.

### 4. Read (guided reading)

Each section has a summary and a guiding question, so you read with a purpose. Before the app explains a section, you predict its content. You can then ask for a plain or a precise explanation. "Ask the paper" answers your questions from the paper text. The PDF opens next to the guide on the correct page.

### 5. Consolidate (retrieval)

You write a summary of the paper from memory. The model compares it with the paper. It lists your strengths, gaps and errors, and gives you one challenge question.

### Knowledge tracking (belief and spacing)

The app keeps a **belief** for each concept: P, the probability that you know it. Every graded answer goes into an append-only attempt log. The belief is derived from the log, so the app can rebuild it at any time (`POST /api/progress/rebuild`). The **Progress** page shows the belief, the predicted recall and the next due time for each concept, with its attempt log.

**Mastery (Bayesian knowledge tracing).** An answer has a score: missing 0, partial 0.4, solid 0.8, excellent 1. After each answer, Bayes' rule updates P, and then a learning step adds a small gain. Defaults (from the spec; refit them on real data): prior 0.30, slip 0.10, guess 0.20, learn 0.15, mastery bar 0.90. One excellent answer takes P from 0.30 to 0.71; two take it to 0.93, which is mastery. A concept counts as Understood at P of 0.60 or more.

**Self-ratings.** A rating in Diagnose sets a starting belief (New 0.30, Familiar 0.50, Understood 0.75, Mastered 0.85). It is a claim, not evidence, and never counts as mastery. The first graded answer replaces it.

**Forgetting.** Before each update, and when the app shows P, P moves back toward the prior with a time constant of 30 days (longer for a concept with a high stability). A mastered concept stays mastered until a failed review.

**Review schedule.** A mastered concept has a stability S in days; predicted recall is exp(−t / S). The concept is due when recall is under 85% (about 0.16 × S days after the last answer). S starts at 8 days, doubles after a correct review (score 0.8 or more), and halves after a failed review (score under 0.5, minimum 1 day). A failed review that leaves P under 0.90 also removes the mastery. This gives review gaps of about 1.3, 2.6, 5 and 10 days.

A concept that is not mastered comes back for **practice** after 6 hours (failed answer) or 1 day.

| Grade | Score | Effect |
|---|---|---|
| missing | 0 | P falls; practise again in 6 hours |
| partial | 0.4 | P rises a little; practise again in 1 day |
| solid | 0.8 | P rises; Understood; a correct review doubles S |
| excellent | 1 | P rises most; two in a row give mastery |

In review mode, the app hides the lesson until you try to recall the concept.

## Evidence for each step

The references come from the memory of the author and are not checked by a tool. Check a source before you rely on it. The strength column is a rough guide.

| Step | Research | Strength |
|---|---|---|
| **Map** | Advance organizers (Ausubel, 1960; meta-analyses by Luiten et al., 1980, and Stone, 1983). Schema and context before text (Bartlett, 1932; Bransford and Johnson, 1972). Pre-training principle (Mayer). Concept maps (Nesbit and Adesope, 2006). | Small to moderate. It helps novices most. |
| **Diagnose** | Expertise reversal effect (Kalyuga et al., 2003): guidance that helps a novice can hinder an expert. | Moderate |
| **Learn: priming question** | Pretesting effect (Richland, Kornell and Kao, 2009). A wrong guess before the lesson helps later learning. | Moderate |
| **Learn: generation** | Generation effect (Slamecka and Graf, 1978). | Strong |
| **Learn: explain back** | Self-explanation (Chi et al., 1994). Illusion of explanatory depth (Rozenblit and Keil, 2002). | Moderate to strong |
| **Learn: unknown terms** | Cognitive load (Sweller, 1988). Pre-training principle (Mayer). | Moderate |
| **Learn: hard lock** | Mastery learning (Bloom, 1968; Kulik et al., 1990). | Moderate. The 80% limit is a design choice, not a research result. |
| **Read** | Questions before and during reading (Rothkopf, 1970). | Small to moderate |
| **Consolidate** | Retrieval practice (Roediger and Karpicke, 2006). | Strong |
| **Review** | Spacing effect (Cepeda et al., 2006). | Strong. The exact intervals in the table are a design choice. |

Retrieval practice and spacing have the strongest evidence. The Map step has the weakest evidence, so do not expect large gains from it alone.

## Known limits

1. ~~The lesson does not get the paper text.~~ Fixed: the lesson gets the full paper text and cites it (see "Sources" in step 3).
2. ~~The lesson does not get the prerequisites or your mastery of them.~~ Fixed: the lesson and the grading get your vocabulary (known, partly known, and not known yet, with the path order). See "Unknown terms" in step 3.
3. ~~There is one lesson for each concept, for all papers.~~ Fixed: a lesson has a general part, shared by all papers, and a paper part for each paper. On the concept page, you select the paper.
4. **There is no adaptation after a failed attempt.** The app does not give a different explanation when you fail.
5. ~~The grading does not get the paper text.~~ Fixed: the grader checks your statements about the paper against the paper text, with verified quotes.
6. **The quote check proves that a quote exists, not that it supports the statement.** A real quote can still be used for a wrong claim.
7. **The map has no check.** The model writes the concepts and the definitions in the Map step, and the app does not check them against the paper. A wrong concept would mislead the learner at the start. Research shows that concept maps help most when the learner builds them.
