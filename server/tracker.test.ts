import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, bayes, decay, due, LEVEL_SCORE, newBelief, pNow, PARAMS, recall, replay, type TrackEvent } from "./tracker.ts";

const T0 = "2026-01-01T00:00:00.000Z";
const after = (days: number, from = T0) => new Date(Date.parse(from) + days * 86_400_000).toISOString();
const near = (a: number, b: number, eps = 0.005) => assert.ok(Math.abs(a - b) < eps, `${a} is not near ${b}`);

test("spec example: prior 0.30 reaches 0.71 after one correct answer and 0.93 after two", () => {
  const one = bayes(PARAMS.prior, 1);
  near(one, 0.71);
  near(bayes(one, 1), 0.93);
});

test("a wrong answer lowers P", () => {
  assert.ok(bayes(0.7, 0) < 0.7);
});

test("two excellent answers master a concept; one does not", () => {
  const one = apply(newBelief(), { kind: "attempt", at: T0, score: 1 });
  assert.equal(one.mastery, "understood");
  assert.equal(one.masteredAt, null);
  const two = apply(one, { kind: "attempt", at: after(0.1), score: 1 });
  assert.equal(two.mastery, "mastered");
  assert.equal(two.stability, PARAMS.initialStability);
});

test("a missing answer still counts as familiar", () => {
  const b = apply(newBelief(), { kind: "attempt", at: T0, score: LEVEL_SCORE.missing });
  assert.equal(b.mastery, "familiar");
});

test("decay moves P to the prior; the spec's 0.93 falls under 0.90 in about 1.5 days", () => {
  near(decay(0.93, 1.5, PARAMS.tauDays), 0.9, 0.002);
  assert.equal(decay(PARAMS.prior, 100, PARAMS.tauDays), PARAMS.prior);
});

test("review gaps run about 1.3, 2.6, 5 and 10 days after correct reviews", () => {
  let b = replay([
    { kind: "attempt", at: T0, score: 1 },
    { kind: "attempt", at: after(0.01), score: 1 },
  ]);
  const gaps: number[] = [];
  for (let i = 0; i < 4; i++) {
    const d = due(b)!;
    assert.equal(d.kind, "review");
    gaps.push((Date.parse(d.at) - Date.parse(b.lastAttemptAt!)) / 86_400_000);
    b = apply(b, { kind: "attempt", at: d.at, score: 1 });
  }
  near(gaps[0], 1.3, 0.05);
  near(gaps[1], 2.6, 0.1);
  near(gaps[2], 5.2, 0.2);
  near(gaps[3], 10.4, 0.4);
});

test("a failed review halves the stability (floor 1 day) and can clear mastery", () => {
  let b = replay([
    { kind: "attempt", at: T0, score: 1 },
    { kind: "attempt", at: after(0.01), score: 1 },
  ]);
  b = apply(b, { kind: "attempt", at: after(2), score: 0 });
  assert.equal(b.stability, PARAMS.initialStability / 2);
  assert.equal(b.masteredAt, null);
  assert.notEqual(b.mastery, "mastered");
  for (let i = 0; i < 5; i++) b = apply(b, { kind: "attempt", at: after(3 + i), score: 0 });
  assert.ok(b.stability! >= PARAMS.minStability);
});

test("a passed review keeps mastery even when decay had lowered P under the bar", () => {
  let b = replay([
    { kind: "attempt", at: T0, score: 1 },
    { kind: "attempt", at: after(0.01), score: 1 },
  ]);
  b = apply(b, { kind: "attempt", at: after(2), score: LEVEL_SCORE.solid });
  assert.equal(b.mastery, "mastered");
  assert.equal(b.stability, PARAMS.initialStability * 2);
});

test("an in-between review score leaves the stability unchanged", () => {
  let b = replay([
    { kind: "attempt", at: T0, score: 1 },
    { kind: "attempt", at: after(0.01), score: 1 },
  ]);
  b = apply(b, { kind: "attempt", at: after(1), score: 0.6 });
  assert.equal(b.stability, PARAMS.initialStability);
});

test("a long stability slows decay", () => {
  const fast = { ...newBelief(), p: 0.95, at: T0, stability: null };
  const slow = { ...fast, stability: 120 };
  assert.ok(pNow(slow, after(60)) > pNow(fast, after(60)));
});

test("recall falls to 0.85 at 0.16 times the stability", () => {
  const b = replay([
    { kind: "attempt", at: T0, score: 1 },
    { kind: "attempt", at: T0, score: 1 },
  ]);
  near(recall(b, after(0.1625 * 8))!, 0.85, 0.001);
  assert.equal(recall(newBelief(), T0), null);
});

test("a concept that is not mastered is due for practice: 6 hours after a failure, else 1 day", () => {
  const failed = apply(newBelief(), { kind: "attempt", at: T0, score: 0 });
  assert.equal(due(failed)?.kind, "practice");
  assert.equal(due(failed)?.at, after(0.25));
  const partial = apply(newBelief(), { kind: "attempt", at: T0, score: 0.4 });
  assert.equal(due(partial)?.at, after(1));
});

test("a self-rating sets P and the label, is not mastery, and is never due", () => {
  const b = apply(newBelief(), { kind: "rating", at: T0, mastery: "mastered" });
  assert.equal(b.mastery, "mastered");
  assert.equal(b.selfRated, true);
  assert.equal(b.masteredAt, null);
  assert.equal(due(b), null);
  assert.ok(b.p < PARAMS.masteryBar);
  // The next graded answer replaces the claim with evidence.
  const g = apply(b, { kind: "attempt", at: after(1), score: 1 });
  assert.equal(g.selfRated, false);
});

test("replay equals applying events one by one, whatever the input order", () => {
  const events: TrackEvent[] = [
    { kind: "rating", at: T0, mastery: "familiar" },
    { kind: "attempt", at: after(1), score: 0.8 },
    { kind: "attempt", at: after(2), score: 1 },
    { kind: "attempt", at: after(5), score: 0 },
  ];
  const stepwise = events.reduce(apply, newBelief());
  assert.deepEqual(replay([...events].reverse()), stepwise);
});
