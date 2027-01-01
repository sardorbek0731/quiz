import test from "node:test";
import assert from "node:assert/strict";
import { pendingAnswers } from "../src/features/student/pendingAnswers.ts";
import {
  answerStorage,
  pruneAnswers,
} from "../src/features/student/answerStorage.ts";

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

function tab(t, name = "sessionStorage") {
  const items = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: {
      get length() {
        return items.size;
      },
      key: (index) => [...items.keys()][index],
      getItem: (k) => items.get(k) ?? null,
      setItem: (k, v) => items.set(k, v),
      removeItem: (k) => items.delete(k),
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  });
  return items;
}

test("after closing a tab only the same student, test and attempt restore the latest choices", (t) => {
  const local = tab(t, "localStorage"),
    session = tab(t);
  const original = pendingAnswers(attempt, "student");
  original.choose("s", ["a"]);
  const first = original.prepare("s");
  original.choose("s", ["b"]);
  original.choose("m", []);
  assert.equal(original.view().durable, true);
  session.clear();
  for (const [data, user] of [
    [attempt, "other"],
    [{ ...attempt, testId: "other" }, "student"],
    [{ ...attempt, attemptId: "second" }, "student"],
  ]) {
    const other = pendingAnswers(data, user);
    assert.deepEqual(other.view().waiting, []);
    other.clear();
  }
  const restored = pendingAnswers(
    {
      ...attempt,
      answers: { s: ["a"], m: ["a"] },
      answerRevisions: { s: first.changeId },
    },
    "student",
  );
  assert.deepEqual(restored.view().answers, { s: ["b"], m: [] });
  assert.equal(restored.prepare("s").baseRevision, first.changeId);
  restored.confirm(restored.prepare("s"));
  assert.deepEqual(pendingAnswers(attempt, "student").view().waiting, ["m"]);
  restored.confirm(restored.prepare("m"));
  assert.equal(local.size, 0);
});

test("a lost acknowledgement is reconciled and a device change prevents unattended replay", (t) => {
  tab(t);
  const local = tab(t, "localStorage");
  const original = pendingAnswers(attempt, "student");
  original.choose("s", ["b"]);
  const sent = original.prepare("s");
  const next = pendingAnswers(
    { ...attempt, deviceSession: crypto.randomUUID() },
    "student",
  );
  assert.deepEqual(next.view().conflicts, { s: [] });
  assert.equal(next.prepare("s"), undefined);
  const confirmed = pendingAnswers(
    {
      ...attempt,
      answers: { s: ["b"] },
      answerRevisions: { s: sent.changeId },
    },
    "student",
  );
  confirmed.persist();
  assert.equal(local.size, 0);
});

test("quota failure removes a superseded copy and falls back to this tab", (t) => {
  const session = tab(t),
    local = tab(t, "localStorage");
  const draft = pendingAnswers(attempt, "a");
  draft.choose("s", ["a"]);
  t.mock.method(localStorage, "setItem", () => {
    throw new Error("quota");
  });
  draft.choose("s", ["b"]);
  assert.equal(draft.view().durable, false);
  assert.equal(local.size, 0);
  assert.equal(session.size, 1);
  assert.deepEqual(pendingAnswers(attempt, "a").view().answers.s, ["b"]);
  session.clear();
  assert.deepEqual(pendingAnswers(attempt, "a").view().waiting, []);
});

test("legacy choices migrate once, expired and corrupt drafts are pruned without touching other storage", (t) => {
  const session = tab(t),
    local = tab(t, "localStorage");
  pendingAnswers(attempt).choose("s", ["b"]);
  const draft = pendingAnswers(attempt, "a");
  draft.persist();
  assert.equal(session.size, 0);
  assert.equal(local.size, 1);
  local.set("deviceId", "keep");
  local.set("quiz:pending:v2:broken", "{");
  pruneAnswers();
  assert.equal(local.size, 2);
  t.mock.method(Date, "now", () => Number.MAX_SAFE_INTEGER);
  pruneAnswers();
  assert.deepEqual([...local], [["deviceId", "keep"]]);
});

test("returning from a different device requires a choice before replay, including unanswered questions", (t) => {
  tab(t);
  const original = pendingAnswers(attempt);
  original.choose("s", ["b"]);
  original.choose("m", []);
  const sent = original.prepare("m");
  const moved = {
    ...attempt,
    deviceSession: crypto.randomUUID(),
    answerRevisions: { m: sent.changeId },
  };
  const review = pendingAnswers(moved);
  const conflicts = { s: [], m: ["a"] };
  assert.deepEqual(review.view().conflicts, conflicts);
  assert.deepEqual(review.view().waiting, []);
  assert.equal(review.prepare("s"), undefined);
  review.sync(moved);
  const fresh = pendingAnswers(moved);
  assert.deepEqual(fresh.view().conflicts, conflicts);
  fresh.keepLocal("s");
  fresh.useServer("m");
  const after = pendingAnswers(moved);
  assert.deepEqual(after.prepare("s").optionIds, ["b"]);
  assert.equal(after.prepare("m"), undefined);
  assert.deepEqual(after.view().answers.m, ["a"]);
  const back = pendingAnswers({
    ...moved,
    deviceSession: crypto.randomUUID(),
    answers: { ...moved.answers, s: ["b"] },
  });
  assert.deepEqual(back.view().conflicts, {});
  assert.deepEqual(back.view().waiting, []);
});

for (const pageOpen of [true, false]) {
  test(
    "finished offline attempt keeps only the warning across reloads, page open=" +
      pageOpen,
    (t) => {
      const local = tab(t, "localStorage");
      tab(t);
      const draft = pendingAnswers(attempt, "a");
      draft.choose("m", []);
      draft.choose("s", ["b"]);
      const expected = { unconfirmed: [1, 2] };
      assert.deepEqual(
        pageOpen ? draft.complete() : answerStorage(attempt, "a").complete(),
        expected,
      );
      assert.equal(local.size, 1);
      assert.doesNotMatch(
        [...local.values()][0],
        /choice|changeId|baseRevision/,
      );
      assert.deepEqual(answerStorage(attempt, "a").complete(), expected);
      assert.deepEqual(answerStorage(attempt, "b").complete(), {});
      assert.deepEqual(
        answerStorage({ ...attempt, attemptId: "next" }, "a").complete(),
        {},
      );
      assert.deepEqual(pendingAnswers(attempt, "a").view().waiting, []);
      t.mock.method(Date, "now", () => Number.MAX_SAFE_INTEGER);
      pruneAnswers();
      assert.equal(local.size, 0);
    },
  );
}

test("reload restores unsent choices and deselections for this test and attempt only", (t) => {
  const items = tab(t);
  const draft = pendingAnswers(attempt);
  draft.choose("s", ["b"]);
  draft.choose("m", []);
  const resumed = pendingAnswers(attempt);
  assert.deepEqual(resumed.view().answers, { s: ["b"], m: [] });
  for (const edit of [{ testId: "other" }, { attemptId: "second" }])
    assert.deepEqual(
      pendingAnswers({ ...attempt, ...edit }).view().waiting,
      [],
    );
  resumed.confirm(resumed.prepare("s"));
  assert.deepEqual(pendingAnswers(attempt).view().waiting, ["m"]);
  resumed.clear();
  assert.equal(items.size, 0);
});

for (const lost of [false, true]) {
  test(
    "the latest choice survives reload after a " +
      (lost ? "lost" : "delayed") +
      " confirmation",
    (t) => {
      tab(t);
      const draft = pendingAnswers(attempt);
      draft.choose("s", ["a"]);
      const first = draft.prepare("s");
      draft.choose("s", ["b"]);
      if (!lost) draft.confirm(first);
      const saved = {
        ...attempt,
        answers: { s: ["a"] },
        answerRevisions: { s: first.changeId },
      };
      const restored = pendingAnswers(saved);
      assert.deepEqual(restored.view().waiting, ["s"]);
      const last = restored.prepare("s");
      assert.deepEqual(last.optionIds, ["b"]);
      assert.equal(last.baseRevision, first.changeId);
      restored.confirm(last);
      assert.deepEqual(restored.view().waiting, []);
      assert.equal(restored.view().answerRevisions.s, last.changeId);
      assert.deepEqual(pendingAnswers(saved).view().waiting, []);
    },
  );
}

test("a change from another tab stops retries and preserves both choices until resolution", (t) => {
  tab(t);
  const draft = pendingAnswers(attempt);
  draft.choose("s", ["a"]);
  draft.prepare("s");
  const other = {
    ...attempt,
    answers: { s: ["b"] },
    answerRevisions: { s: crypto.randomUUID() },
  };
  draft.sync(other);
  for (const buffer of [draft, pendingAnswers(other)]) {
    const view = buffer.view();
    assert.deepEqual(view.waiting, []);
    assert.deepEqual(view.answers.s, ["a"]);
    assert.deepEqual(view.conflicts, { s: ["b"] });
    assert.equal(buffer.prepare("s"), undefined);
  }
  draft.keepLocal("s");
  const action = draft.prepare("s");
  assert.equal(action.baseRevision, other.answerRevisions.s);
  assert.deepEqual(action.optionIds, ["a"]);
  draft.sync({
    ...other,
    answers: { s: [] },
    answerRevisions: { s: crypto.randomUUID() },
  });
  assert.deepEqual(draft.view().conflicts, { s: [] });
  draft.useServer("s");
  assert.deepEqual(draft.view().answers.s, []);
  assert.deepEqual(draft.view().conflicts, {});
  assert.deepEqual(draft.view().waiting, []);
});

test("reload keeps a repeated choice pending until its own revision is saved", (t) => {
  tab(t);
  for (const [id, choice, middle] of [
    ["s", ["b"], ["a"]],
    ["s", ["a"], ["b"]],
    ["m", [], ["a"]],
    ["m", ["b", "a"], ["b"]],
  ]) {
    const draft = pendingAnswers(attempt);
    const send = (values) => {
      draft.choose(id, values);
      return draft.prepare(id);
    };
    const first = send(choice);
    const delayed = send(middle);
    const last = send(choice);
    const snapshot = {
      ...attempt,
      answers: { [id]: choice.toReversed() },
      answerRevisions: { [id]: first.changeId },
    };
    const restored = pendingAnswers(snapshot);
    assert.deepEqual(restored.view().waiting, [id]);
    assert.deepEqual(restored.view().conflicts, {});
    const replay = restored.prepare(id);
    assert.equal(replay.changeId, last.changeId);
    assert.equal(replay.baseRevision, first.changeId);
    assert.deepEqual(replay.supersedes, [delayed.changeId]);
    assert.deepEqual(replay.optionIds, choice);
    restored.sync({
      ...snapshot,
      answerRevisions: { [id]: last.changeId },
    });
    assert.deepEqual(restored.view().waiting, []);
    assert.deepEqual(pendingAnswers(snapshot).view().waiting, []);
  }
});

test("sync adopts remote changes to other questions and never replays an already saved selection", (t) => {
  tab(t);
  const draft = pendingAnswers(attempt);
  draft.choose("s", ["a"]);
  const sent = draft.prepare("s");
  draft.sync({
    ...attempt,
    answers: { s: ["a"], m: ["b"] },
    answerRevisions: { s: sent.changeId, m: crypto.randomUUID() },
  });
  assert.deepEqual(draft.view().answers, { s: ["a"], m: ["b"] });
  assert.deepEqual(draft.view().waiting, []);
  assert.deepEqual(draft.view().conflicts, {});
});

test("legacy tab data is restored only if still current, and invalid choices are ignored", (t) => {
  const items = tab(t);
  const key = "quiz:pending:quiz:first";
  items.set(key, JSON.stringify({ s: { base: [], choice: ["b"] } }));
  assert.deepEqual(pendingAnswers(attempt).view().waiting, ["s"]);
  assert.deepEqual(
    pendingAnswers({ ...attempt, answers: { s: ["a"] } }).view().conflicts,
    { s: ["a"] },
  );
  for (const invalid of [
    "{",
    JSON.stringify({ s: { base: [], choice: ["a", "b"] } }),
    JSON.stringify({ s: { base: [], choice: ["other"] } }),
  ]) {
    items.set(key, invalid);
    assert.deepEqual(pendingAnswers(attempt).view().waiting, []);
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
  draft.confirm(draft.prepare("s"));
  draft.clear();
});
