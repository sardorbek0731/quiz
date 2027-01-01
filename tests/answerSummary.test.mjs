import assert from "node:assert/strict";
import test from "node:test";
import { answerSummary } from "../src/features/student/answerSummary.ts";

const questions = ["c", "a", "b"].map((id) => ({ id }));

test("missing answers and cleared selections use displayed question numbers", () => {
  assert.deepEqual(
    answerSummary(questions, { a: ["x", "y"], b: [], old: ["z"] }, [], {}),
    {
      total: 3,
      saved: 1,
      unanswered: [1, 3],
      pending: 0,
    },
  );
});

test("pending choices, conflicts and pending deselections are not confirmed answers", () => {
  assert.deepEqual(
    answerSummary(questions, { a: ["x"], b: [], c: ["y"] }, ["a", "b"], {
      c: [],
    }),
    {
      total: 3,
      saved: 0,
      unanswered: [3],
      pending: 3,
    },
  );
});

test("all blank and fully answered attempts are distinguished", () => {
  assert.deepEqual(answerSummary(questions, {}, [], {}).unanswered, [1, 2, 3]);
  assert.deepEqual(
    answerSummary(questions, { a: ["x"], b: ["y"], c: ["z"] }, [], {}),
    {
      total: 3,
      saved: 3,
      unanswered: [],
      pending: 0,
    },
  );
});
