import test from "node:test";
import assert from "node:assert/strict";
import { pendingAnswers } from "../src/features/student/pendingAnswers.ts";

const attempt = {
  testId: "quiz",
  attemptId: "first",
  answers: { m: ["a"] },
  questions: ["s", "m"].map((id) => ({
    id,
    type: id === "s" ? "single" : "multiple",
    options: [{ id: "a" }, { id: "b" }],
  })),
};

function tab(t) {
  const items = new Map();
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage",
  );
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (k) => items.get(k) ?? null,
      setItem: (k, v) => items.set(k, v),
      removeItem: (k) => items.delete(k),
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else delete globalThis.sessionStorage;
  });
  return items;
}

test("reload restores unsent choices and deselections for this test and attempt only", (t) => {
  const items = tab(t);
  const draft = pendingAnswers(attempt);
  draft.choose("s", ["b"]);
  draft.choose("m", []);
  const resumed = pendingAnswers(attempt);
  assert.deepEqual(resumed.restored, { s: ["b"], m: [] });
  for (const edit of [{ testId: "other" }, { attemptId: "second" }])
    assert.deepEqual(pendingAnswers({ ...attempt, ...edit }).restored, {});
  resumed.confirm("s", resumed.restored.s);
  assert.deepEqual(pendingAnswers(attempt).restored, { m: [] });
  resumed.clear();
  assert.equal(items.size, 0);
});

test("a delayed confirmation keeps the latest choice and rebases it on the saved answer", (t) => {
  tab(t);
  const draft = pendingAnswers(attempt);
  const first = ["a"],
    last = ["b"];
  draft.choose("s", first);
  draft.choose("s", last);
  draft.confirm("s", first);
  const saved = { ...attempt, answers: { s: first } };
  assert.deepEqual(pendingAnswers(saved).restored, { s: last });
  draft.confirm("s", last);
  assert.deepEqual(pendingAnswers(saved).restored, {});
});

test("an acknowledged answer, a different server choice or invalid tab data is never replayed", (t) => {
  const items = tab(t);
  const draft = pendingAnswers(attempt);
  draft.choose("m", ["a", "b"]);
  for (const m of [["b"], ["a", "b"]])
    assert.deepEqual(
      pendingAnswers({ ...attempt, answers: { m } }).restored,
      {},
    );
  for (const invalid of [
    "{",
    JSON.stringify({ s: { base: [], choice: ["a", "b"] } }),
    JSON.stringify({ s: { base: [], choice: ["other"] } }),
  ]) {
    items.set([...items.keys()][0], invalid);
    assert.deepEqual(pendingAnswers(attempt).restored, {});
  }
});

test("the in-memory queue still works if tab storage is disabled", (t) => {
  tab(t);
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() {
      throw new Error("blocked");
    },
  });
  const draft = pendingAnswers(attempt);
  const choice = ["b"];
  draft.choose("s", choice);
  draft.confirm("s", choice);
  draft.clear();
});
