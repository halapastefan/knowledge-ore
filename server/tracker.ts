/**
 * Knowledge tracker: what the learner knows about each concept, and when to review it.
 *
 * Pure functions, no database. The attempt log is the source of truth; a belief is derived from it
 * by `replay`, so any belief can be rebuilt after a parameter change.
 *
 *   mastery   Bayesian knowledge tracing: P(known) updated by Bayes' rule after each graded answer,
 *             then a learning step.
 *   decay     P moves back to the prior between visits (time constant τ, or the concept's stability).
 *   review    A mastered concept has a stability S (days). Recall R = exp(-t / S). It is due when R < 0.85.
 *
 * Defaults come from the spec (Adaptive learning engine spec) and are starting values. Refit them on real data.
 */

export type Mastery = "unknown" | "familiar" | "understood" | "mastered";
export type Level = "missing" | "partial" | "solid" | "excellent";

export const PARAMS = {
  /** P before any evidence */
  prior: 0.3,
  /** wrong answer although known */
  slip: 0.1,
  /** right answer although unknown */
  guess: 0.2,
  /** chance of learning on each attempt */
  learn: 0.15,
  /** P at which a concept counts as mastered */
  masteryBar: 0.9,
  /** P at which a concept counts as understood */
  understoodBar: 0.6,
  /** time constant of belief decay, days */
  tauDays: 30,
  /** stability when a concept first reaches mastery, days */
  initialStability: 8,
  /** a review is due when predicted recall falls below this */
  recallBar: 0.85,
  /** first-try review score that doubles the stability */
  reviewPass: 0.8,
  /** review score below which the stability halves */
  reviewFail: 0.5,
  minStability: 1,
  /** days until a concept that is not mastered is practised again */
  retryDays: { weak: 0.25, other: 1 },
  /** a score below this counts as weak */
  weakScore: 0.25,
} as const;

/** How well an explain-back answer scored, 0 to 1. */
export const LEVEL_SCORE: Record<Level, number> = { missing: 0, partial: 0.4, solid: 0.8, excellent: 1 };

/** P that a self-rating from Diagnose stands for. It is a claim, not evidence, so "mastered" stays under the bar. */
export const RATING_P: Record<Mastery, number> = { unknown: PARAMS.prior, familiar: 0.5, understood: 0.75, mastered: 0.85 };

export type Belief = {
  /** P(known) as of `at`, before decay */
  p: number;
  /** graded attempts so far */
  n: number;
  /** time of the last event */
  at: string | null;
  masteredAt: string | null;
  /** days; set once the concept has reached mastery */
  stability: number | null;
  /** time and score of the last graded attempt */
  lastAttemptAt: string | null;
  lastScore: number | null;
  selfRated: boolean;
  mastery: Mastery;
};

export type TrackEvent =
  | { kind: "attempt"; at: string; score: number }
  | { kind: "rating"; at: string; mastery: Mastery };

export const newBelief = (): Belief => ({
  p: PARAMS.prior,
  n: 0,
  at: null,
  masteredAt: null,
  stability: null,
  lastAttemptAt: null,
  lastScore: null,
  selfRated: false,
  mastery: "unknown",
});

const DAY = 86_400_000;
const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const daysBetween = (from: string, to: string) => Math.max(0, (Date.parse(to) - Date.parse(from)) / DAY);

/** Time constant for decay: a well-reviewed concept keeps its evidence for longer. */
const tau = (b: Pick<Belief, "stability">) => Math.max(PARAMS.tauDays, b.stability ?? 0);

/** P after `days` without evidence: it moves back toward the prior. */
export function decay(p: number, days: number, tauDays: number): number {
  return PARAMS.prior + (p - PARAMS.prior) * Math.exp(-days / tauDays);
}

/** P(known) now, after decay. Use it for readiness and for display, not for the stored belief. */
export function pNow(b: Belief, now: string): number {
  return b.at ? decay(b.p, daysBetween(b.at, now), tau(b)) : b.p;
}

/** Bayes' rule for one answer with score x (1 = right, 0 = wrong; between = a blend), then the learning step. */
export function bayes(p: number, x: number): number {
  const { slip, guess, learn } = PARAMS;
  const ifRight = (p * (1 - slip)) / (p * (1 - slip) + (1 - p) * guess);
  const ifWrong = (p * slip) / (p * slip + (1 - p) * (1 - guess));
  const post = x * ifRight + (1 - x) * ifWrong;
  return post + (1 - post) * learn;
}

function labelFor(p: number, masteredAt: string | null): Mastery {
  if (masteredAt) return "mastered";
  return p >= PARAMS.understoodBar ? "understood" : "familiar";
}

/** Apply one event to a belief. Events must come in time order. */
export function apply(b: Belief, e: TrackEvent): Belief {
  if (e.kind === "rating") {
    return {
      ...b,
      p: RATING_P[e.mastery],
      at: e.at,
      masteredAt: null,
      selfRated: true,
      mastery: e.mastery,
    };
  }

  // Bayes' rule starts from the decayed P.
  const start = pNow(b, e.at);
  const x = clamp(e.score);
  const p = bayes(start, x);

  // An attempt on a mastered concept is a review: it changes the stability.
  const isReview = !!b.masteredAt;
  let stability = b.stability;
  let masteredAt = b.masteredAt;
  if (isReview && stability != null) {
    if (x >= PARAMS.reviewPass) stability *= 2;
    else if (x < PARAMS.reviewFail) {
      stability = Math.max(PARAMS.minStability, stability / 2);
      // Only a failed review can clear mastery: a pass keeps it, although decay lowered P before the update.
      if (p < PARAMS.masteryBar) masteredAt = null;
    }
  } else if (p >= PARAMS.masteryBar) {
    masteredAt = e.at;
    stability = stability ?? PARAMS.initialStability;
  }

  return {
    p,
    n: b.n + 1,
    at: e.at,
    masteredAt,
    stability,
    lastAttemptAt: e.at,
    lastScore: x,
    selfRated: false,
    mastery: labelFor(p, masteredAt),
  };
}

/** Rebuild a belief from the full event list. */
export function replay(events: TrackEvent[]): Belief {
  return [...events].sort((a, b) => a.at.localeCompare(b.at)).reduce(apply, newBelief());
}

/** Predicted recall of a mastered concept. Null when the concept has no stability yet. */
export function recall(b: Belief, now: string): number | null {
  if (!b.masteredAt || b.stability == null || !b.lastAttemptAt) return null;
  return Math.exp(-daysBetween(b.lastAttemptAt, now) / b.stability);
}

export type Due = { at: string; kind: "review" | "practice" };

/**
 * When the concept is due again.
 *   review    mastered: recall falls below the bar.
 *   practice  attempted but not mastered: try again soon (6 hours after a failed answer, else 1 day).
 * A concept that has no graded attempt, or only a self-rating, is never due.
 */
export function due(b: Belief): Due | null {
  if (!b.lastAttemptAt || b.selfRated) return null;
  if (b.masteredAt && b.stability != null) {
    const days = -b.stability * Math.log(PARAMS.recallBar);
    return { at: new Date(Date.parse(b.lastAttemptAt) + days * DAY).toISOString(), kind: "review" };
  }
  const days = (b.lastScore ?? 0) < PARAMS.weakScore ? PARAMS.retryDays.weak : PARAMS.retryDays.other;
  return { at: new Date(Date.parse(b.lastAttemptAt) + days * DAY).toISOString(), kind: "practice" };
}
