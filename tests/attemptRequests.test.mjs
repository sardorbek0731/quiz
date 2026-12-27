import test from "node:test";
import assert from "node:assert/strict";
import { attemptRequests } from "../src/features/student/attemptRequests.ts";
import { pendingAnswers } from "../src/features/student/pendingAnswers.ts";
import { setImmediate } from "node:timers/promises";

function lastAnswer(t, remaining = 2550) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const requests = attemptRequests((path, init) => {
    const reply = Promise.withResolvers();
    calls.push({ ...reply, path, ...init });
    return reply.promise;
  });
  const save = (changeId) =>
    requests.run(
      "q",
      async (read) => {
        const { data } = await read(
          "/attempt",
          { method: "PUT", body: JSON.stringify({ changeId, optionIds: ["b"] }) },
          { changeId, remaining },
        );
        assert.equal(data.revision, changeId);
      },
      3000,
    );
  const tick = async (ms) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  return { calls, requests, save, tick };
}

test("a stalled final PUT gets one identical retry before the fixed cutoff", async (t) => {
  const { calls, save, tick } = lastAnswer(t);
  const changeId = crypto.randomUUID();
  const saving = save(changeId);
  await tick(999);
  assert.equal(calls.length, 1);
  await tick(1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body, calls[0].body);
  assert.equal(calls[1].path, calls[0].path);
  assert.equal(calls[0].signal.aborted, false);
  await tick(1200);
  assert.equal(calls.length, 2);
  calls[1].resolve(Response.json({ revision: changeId }));
  await saving;
  assert.equal(calls[0].signal.aborted, true);
});

test("a failed retry cannot discard a successful original PUT", async (t) => {
  const { calls, save, tick } = lastAnswer(t, 800);
  const saving = save("last");
  await tick(400);
  assert.equal(calls.length, 2);
  calls[1].resolve(Response.json({}, { status: 503 }));
  await tick(100);
  assert.equal(calls[0].signal.aborted, false);
  calls[0].resolve(Response.json({ revision: "last" }));
  await saving;
});

test("replacing a final answer cancels both copies and ignores their late replies", async (t) => {
  const { calls, save, tick } = lastAnswer(t);
  const original = save("old");
  await tick(1000);
  const latest = save("latest");
  assert.equal(calls.length, 3);
  for (const call of calls.slice(0, 2)) {
    assert.equal(call.signal.aborted, true);
    call.resolve(Response.json({ revision: "old" }));
  }
  calls[2].resolve(Response.json({ revision: "latest" }));
  await Promise.all([original, latest]);
  await tick(3000);
  assert.equal(calls.length, 3);
});

test("two stalled copies release the queue on timeout", async (t) => {
  const { calls, requests, save, tick } = lastAnswer(t);
  const saving = save("last");
  await tick(1000);
  const timeout = assert.rejects(saving, { name: "TimeoutError" });
  await tick(2000);
  await timeout;
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.signal.aborted));
  const retried = [];
  await requests.replay(["q"], (id) => retried.push(id));
  assert.deepEqual(retried, ["q"]);
});

test("fast, replaced, cancelled and non-urgent saves do not send extra PUTs", async (t) => {
  const { requests, calls, save, tick } = lastAnswer(t);
  const old = save("old");
  const latest = save("latest");
  calls[1].resolve(Response.json({ revision: "latest" }));
  await Promise.all([old, latest]);
  const cancelled = save("cancelled");
  requests.cancel();
  await cancelled;
  for (const remaining of [0, 10000]) {
    const pending = requests.run("q", async (read) => {
      await read("/attempt", { method: "PUT" }, { changeId: "q", remaining });
    });
    await tick(2700);
    calls.at(-1).resolve(Response.json({ revision: "q" }));
    await pending;
  }
  assert.equal(calls.length, 5);
});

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
