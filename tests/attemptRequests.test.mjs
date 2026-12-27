import test from "node:test";
import assert from "node:assert/strict";
import { attemptRequests } from "../src/features/student/attemptRequests.ts";
import { pendingAnswers } from "../src/features/student/pendingAnswers.ts";

for (const first of ["sync", "q"]) {
  test(
    "a stalled " + first + " cannot delay or undo the last choice",
    async () => {
      const delayed = Promise.withResolvers();
      const sent = [];
      const applied = [];
      const requests = attemptRequests(async (path) => {
        sent.push(path);
        return path === "B" ? Response.json("B") : delayed.promise;
      });
      const run = (key, path) =>
        requests.run(key, async (read) => {
          const { data } = await read(path, {});
          applied.push(data);
        });
      const old = run(first, "A");
      await run("q", "B");
      assert.deepEqual(sent, ["A", "B"]);
      assert.deepEqual(applied, ["B"]);
      delayed.resolve(Response.json("A"));
      await old;
      assert.deepEqual(applied, ["B"]);
    },
  );
}

test("a stalled response body does not block another question or survive timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const body = Promise.withResolvers();
  const requests = attemptRequests(async (path) =>
    path === "slow" ? { json: () => body.promise } : Response.json(path),
  );
  const applied = [];
  const run = (key) =>
    requests.run(key, async (read) => {
      applied.push((await read(key, {})).data);
    });
  const slow = run("slow");
  await run("fast");
  await run("sync");
  assert.deepEqual(applied, ["fast"]);
  t.mock.timers.tick(15000);
  await assert.rejects(slow, { name: "TimeoutError" });
  body.resolve("late");
  await run("sync");
  assert.deepEqual(applied, ["fast", "sync"]);
});

test("reconnection drains the backlog once and gives priority to live edits", async () => {
  const requests = attemptRequests(async (path) => Response.json(path));
  const ids = Array.from({ length: 100 }, (_, i) => String(i));
  const waiting = Promise.withResolvers();
  const order = [];
  const save = (key) =>
    requests.run(key, async (read) => {
      order.push((await read(key, {})).data);
      if (key === "0") await waiting.promise;
    });
  const replay = requests.replay(ids, save);
  await requests.replay(ids, save);
  await save("live");
  assert.deepEqual(order, ["0", "live"]);
  waiting.resolve();
  await replay;
  assert.deepEqual(order, ["0", "live", ...ids.slice(1)]);
});

test("conflict recovery only refreshes the affected question", () => {
  const state = { answers: {}, answerRevisions: {}, questions: [] };
  const buffer = pendingAnswers(state);
  buffer.choose("q", ["a"]);
  const first = buffer.prepare("q");
  buffer.choose("q", ["b"]);
  buffer.choose("other", ["a"]);
  const other = buffer.prepare("other");
  buffer.confirm(other);
  buffer.sync(
    {
      answers: { q: ["a"] },
      answerRevisions: { q: first.changeId },
    },
    "q",
  );
  assert.equal(buffer.prepare("q").baseRevision, first.changeId);
  assert.deepEqual(buffer.view().answers, { q: ["b"], other: ["a"] });
  assert.equal(buffer.view().answerRevisions.other, other.changeId);
});
