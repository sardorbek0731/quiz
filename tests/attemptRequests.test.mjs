import test from "node:test";
import assert from "node:assert/strict";
import { attemptRequests } from "../src/features/student/attemptRequests.ts";
import { watchAttempt } from "../src/features/student/attemptSchedule.ts";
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
          {
            method: "PUT",
            body: JSON.stringify({ changeId, optionIds: ["b"] }),
          },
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

test("a fast failure never retries a denial, a replaced answer or a late timer", async (t) => {
  const { calls, requests, tick } = lastAnswer(t);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  for (const status of [400, 404, 409, 410, 412, 503]) {
    const count = calls.length;
    const run = requests.run("q", async (read) => {
      const reply = await read(
        "/attempt",
        { method: "PUT" },
        {
          changeId: "last",
          remaining: 400,
        },
      );
      assert.equal(reply.response.status, status);
    });
    calls[count].resolve(Response.json({}, { status }));
    await tick(0);
    if (status === 503) now += 401;
    await tick(250);
    await run;
    assert.equal(calls.length, count + 1);
  }
  const run = requests.run("q", async (read) => {
    await read(
      "/attempt",
      { method: "PUT" },
      { changeId: "old", remaining: 400 },
    );
  });
  calls.at(-1).reject(new Error("offline"));
  await tick(0);
  const count = calls.length;
  await requests.run("q", async () => {});
  assert.equal(await run, false);
  await tick(250);
  assert.equal(calls.length, count);
});

test("a failed retry cannot discard a successful original PUT", async (t) => {
  const { calls, requests, save, tick } = lastAnswer(t, 800);
  const saving = save("last");
  await tick(400);
  assert.equal(calls.length, 2);
  calls[1].resolve(Response.json({}, { status: 503 }));
  await tick(100);
  await requests.replay(["q"], () => save("last"));
  await tick(0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].signal.aborted, false);
  calls[0].resolve(Response.json({ revision: "last" }));
  await saving;
});

for (const failure of [
  "503",
  "offline",
  "408",
  "missing revision",
  "wrong revision",
]) {
  function fail(call) {
    if (failure === "offline") call.reject(new TypeError("Failed to fetch"));
    else if (failure === "wrong revision")
      call.resolve(Response.json({ revision: "old" }));
    else call.resolve(Response.json({}, { status: Number(failure) || 200 }));
  }

  test(
    "a fast " + failure + " still gets a retry in the last 400 ms",
    async (t) => {
      const { calls, save, tick } = lastAnswer(t, 400);
      let elapsed = 0;
      t.mock.method(performance, "now", () => elapsed);
      const saving = save("last");
      const outcome = saving.catch((error) => error);
      elapsed = 50;
      await tick(50);
      fail(calls[0]);
      await tick(0);
      elapsed = 200;
      await tick(150);
      assert.equal(calls.length, 2);
      assert.equal(calls[1].body, calls[0].body);
      calls[1].resolve(Response.json({ revision: "last" }));
      assert.equal(await outcome, true);
      await tick(1000);
      assert.equal(calls.length, 2);
    },
  );

  test(
    "a slow " + failure + " does not cost the next retry before cutoff",
    async (t) => {
      const { calls, requests, save, tick } = lastAnswer(t, 2500);
      const id = crypto.randomUUID();
      const saving = save(id);
      await tick(1000);
      assert.equal(calls.length, 2);
      await tick(250);
      fail(calls[0]);
      await tick(750);
      const replay = requests.replay(["q"], () => save(id));
      await tick(0);
      assert.equal(calls.length, 3);
      assert.equal(calls[2].body, calls[0].body);
      assert.equal(calls[1].signal.aborted, false);
      await tick(250);
      fail(calls[1]);
      calls[2].resolve(Response.json({ revision: id }));
      await Promise.all([saving, replay]);
      await tick(1000);
      assert.equal(calls.length, 3);
    },
  );
}

test("a queued save can recover once without replacing a valid backup", async (t) => {
  const { calls, requests, save, tick } = lastAnswer(t);
  const replay = () => requests.replay(["q"], () => save("last"));
  const saving = replay();
  await tick(1000);
  await replay();
  await tick(0);
  assert.equal(calls.length, 2);
  calls[0].resolve(Response.json({}, { status: 503 }));
  await tick(500);
  await replay();
  await tick(0);
  assert.equal(calls.length, 3);
  calls[2].resolve(Response.json({}, { status: 503 }));
  await tick(500);
  await replay();
  await tick(0);
  assert.equal(calls.length, 3);
  calls[1].resolve(Response.json({ revision: "last" }));
  await saving;
});

test("replay does not duplicate a conflict or a closed attempt", async (t) => {
  const { calls, requests, save, tick } = lastAnswer(t);
  for (const status of [404, 409, 410, 412]) {
    const count = calls.length;
    const saving = save("last");
    await tick(1000);
    calls[count].resolve(Response.json({}, { status }));
    await tick(250);
    await requests.replay(["q"], () => save("last"));
    await tick(0);
    assert.equal(calls.length, count + 2);
    calls[count + 1].resolve(Response.json({ revision: "last" }));
    await saving;
  }
});

test("the normal retry cannot replace a failed copy after the deadline", async (t) => {
  const { calls, requests, save, tick } = lastAnswer(t, 1500);
  const now = t.mock.method(performance, "now", () => 0);
  const saving = save("last");
  await tick(750);
  calls[0].resolve(Response.json({}, { status: 503 }));
  await tick(750);
  now.mock.mockImplementation(() => 1500);
  await requests.replay(["q"], () => save("last"));
  await tick(0);
  assert.equal(calls.length, 2);
  calls[1].resolve(Response.json({ revision: "last" }));
  await saving;
});

test("a late network error can still use the final replay before cutoff", async (t) => {
  const { calls, requests, save, tick } = lastAnswer(t, 2500);
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const saving = save("last");
  for (elapsed of [1000, 2000]) {
    await tick(1000);
    await requests.replay(["q"], () => save("last"));
    await tick(0);
    assert.equal(calls.length, 2);
  }
  elapsed = 2250;
  await tick(250);
  calls[1].reject(new TypeError("Failed to fetch"));
  await tick(0);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].signal.aborted, false);
  calls[2].resolve(Response.json({ revision: "last" }));
  await saving;
});

test("a late temporary failure cannot reopen an already rejected save", async (t) => {
  const { calls, requests, tick } = lastAnswer(t);
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  const saving = requests.run("q", async (read) => {
    const { response } = await read(
      "/attempt",
      { method: "PUT" },
      { changeId: "last", remaining: 2500 },
    );
    assert.equal(response.status, 409);
  });
  elapsed = 1000;
  await tick(1000);
  calls[0].resolve(Response.json({ code: "ANSWER_CHANGED" }, { status: 409 }));
  elapsed = 2000;
  await tick(1000);
  await requests.replay(["q"], () => assert.fail("already saving"));
  calls[1].resolve(Response.json({}, { status: 503 }));
  await tick(0);
  assert.equal(calls.length, 2);
  await saving;
});

test("a temporary failure cannot mask a conflict from the pending backup", async (t) => {
  const { calls, requests, tick } = lastAnswer(t);
  const saving = requests.run("q", async (read) => {
    const { response, data } = await read(
      "/attempt",
      { method: "PUT" },
      { changeId: "last", remaining: 2500 },
    );
    assert.equal(response.status, 409);
    assert.equal(data.code, "ANSWER_CHANGED");
  });
  await tick(1000);
  calls[0].reject(new TypeError("Failed to fetch"));
  await tick(1000);
  await requests.replay(["q"], () => assert.fail("already saving"));
  await tick(0);
  calls[2].resolve(Response.json({}, { status: 503 }));
  calls[1].resolve(Response.json({ code: "ANSWER_CHANGED" }, { status: 409 }));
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

test("urgent replay lets two answers reach the server before the cutoff", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const arrivals = [];
  const requests = attemptRequests(async (path) => {
    await new Promise((resolve) => setTimeout(resolve, 850));
    arrivals.push(path);
    return Response.json({ revision: path });
  });
  const save = (id) =>
    requests.run(id, async (read) => {
      await read(id, { method: "PUT" }, { changeId: id, remaining: 1500 });
    });
  const draining = requests.replay(["q1", "q2"], save, true);
  await requests.replay(["q1", "q2"], save, true);
  t.mock.timers.tick(850);
  await setImmediate();
  assert.deepEqual(arrivals, ["q1", "q2"]);
  await draining;
});

test("a running backlog can speed up once, without re-sending any question", async () => {
  const requests = attemptRequests(() => assert.fail());
  const ids = ["a", "b", "c", "d"];
  const gates = ids.map(() => Promise.withResolvers());
  const sent = [];
  const save = (id) =>
    requests.run(id, async () => {
      sent.push(id);
      await gates[ids.indexOf(id)].promise;
    });
  const regular = requests.replay(ids, save);
  assert.deepEqual(sent, ["a"]);
  const urgent = requests.replay(ids, save, true);
  await requests.replay(ids, save, true);
  assert.deepEqual(sent, ["a", "b"]);
  gates[1].resolve();
  await setImmediate();
  assert.deepEqual(sent, ["a", "b", "c"]);
  gates.forEach((gate) => gate.resolve());
  await Promise.all([regular, urgent]);
  assert.deepEqual(sent, ids);
});

test("a second reconnect can use a free slot while an older question is stalled", async () => {
  const requests = attemptRequests(() => assert.fail());
  const gate = Promise.withResolvers();
  const sent = [];
  const save = (id) =>
    requests.run(id, async () => {
      sent.push(id);
      if (id === "old") await gate.promise;
    });
  const first = requests.replay(["old"], save, true);
  await requests.replay(["old", "new"], save, true);
  assert.deepEqual(sent, ["old", "new"]);
  gate.resolve();
  await first;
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

function browserClock(t) {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  navigator.onLine = true;
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete navigator.onLine;
  });
  return async (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
    await setImmediate();
  };
}

test("waiting for grading lets pending answers retry without redundant result reads", async (t) => {
  const tick = browserClock(t);
  let grade = 5001,
    retries = 0;
  const checks = [];
  const stop = watchAttempt({
    remaining: () => 0,
    display() {},
    gradingAt: () => grade,
    replay() {
      retries++;
    },
    async sync() {
      grade = 0;
      checks.push(performance.now());
      return true;
    },
  });
  await tick(0);
  await tick(2000);
  window.dispatchEvent(new Event("online"));
  await tick(3000);
  assert.deepEqual(checks, []);
  assert.ok(retries >= 3);
  await tick(500);
  await tick(500);
  assert.deepEqual(checks, [5500]);
  stop();
});

test("a failed server check backs off and returns to the normal interval after recovery", async (t) => {
  const tick = browserClock(t);
  const calls = [];
  const stop = watchAttempt({
    remaining: () => 120000,
    display() {},
    replay() {},
    recovering: () => calls.length === 0,
    async sync() {
      calls.push(performance.now());
      if (calls.length <= 3) throw new Error("503");
      return true;
    },
  });
  for (const ms of [0, 500, 500, 1500, 500, 3500, 500, 29500, 500])
    await tick(ms);
  assert.deepEqual(calls, [0, 1000, 3000, 7000, 37000]);
  stop();
});

test("the clock runs offline and wakes up on every reconnect and visible tab", async (t) => {
  const tick = browserClock(t);
  const calls = [];
  let left;
  const stop = watchAttempt({
    remaining: () => 120000 - performance.now(),
    display: (ms) => {
      left = ms;
    },
    replay: (urgent) => calls.push(urgent ? "urgent" : "replay"),
    sync: async () => {
      calls.push("sync");
      return true;
    },
  });
  const reconnect = () => window.dispatchEvent(new Event("online"));
  const visibility = () =>
    document.dispatchEvent(new Event("visibilitychange"));
  navigator.onLine = false;
  await tick(90000);
  assert.equal(left, 30000);
  assert.deepEqual(calls, []);
  navigator.onLine = true;
  reconnect();
  await tick(0);
  assert.deepEqual(calls.splice(0), ["replay", "sync"]);
  document.hidden = true;
  visibility();
  navigator.onLine = false;
  await tick(28500);
  assert.deepEqual(calls, []);
  navigator.onLine = true;
  reconnect();
  await tick(0);
  assert.deepEqual(calls.splice(0), ["urgent", "sync"]);
  document.hidden = false;
  visibility();
  await tick(0);
  assert.deepEqual(calls.splice(0), ["urgent", "sync"]);
  await tick(1500);
  assert.equal(left, 0);
  assert.deepEqual(calls.splice(0), ["urgent", "sync"]);
  stop();
  reconnect();
  visibility();
  await tick(30000);
  assert.deepEqual(calls, []);
});

test("a busy or interrupted sync resumes once writes finish without waiting 30 seconds", async (t) => {
  const tick = browserClock(t);
  const blocked = Promise.withResolvers();
  const requests = attemptRequests(() => blocked.promise);
  let sent = 0;
  const stop = watchAttempt({
    remaining: () => 180000 - performance.now(),
    display() {},
    replay() {},
    sync: () =>
      requests.run("sync", async (read) => {
        if (++sent === 1) await read("slow", {});
      }),
  });
  await tick(29500);
  assert.equal(sent, 0);
  await tick(500);
  assert.equal(sent, 1);
  const writing = Promise.withResolvers();
  const save = requests.run("q", () => writing.promise);
  await tick(1000);
  assert.equal(sent, 1);
  writing.resolve();
  await save;
  await tick(500);
  assert.equal(sent, 2);
  await tick(5000);
  assert.equal(sent, 2);
  stop();
});
