import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { ok, setup, req, minute, leaveEvent } from "./quiz.mjs";
import { env } from "./firestore.mjs";
import { testWindow } from "../src/features/student/testWindow.ts";
import { studentEntry } from "../src/features/student/studentEntry.ts";

const { startAttempt, saveAnswer, finishAttempt } = await import(
  "../worker/attempts.ts"
);
const { recordLeave } = await import("../worker/flags.ts");

test("a second tab never queues an automatic start and other tests and students are independent", async (t) => {
  const held = new Set();
  const locks = {
    async request(name, options, use) {
      assert.equal(options.ifAvailable, true);
      if (held.has(name)) return use(null);
      held.add(name);
      try {
        await use({ name });
      } finally {
        held.delete(name);
      }
    },
  };
  t.mock.getter(globalThis, "navigator", () => ({ locks }));
  const a = testWindow("student"),
    b = testWindow("student"),
    c = testWindow("other");
  const first = await a.acquire("math");
  assert.ok(a.owns(first.id));
  assert.match((await b.acquire("math")).error, /boshqa oynada/);
  assert.ok((await b.acquire("biology")).id);
  assert.ok((await c.acquire("math")).id);
  assert.equal(held.size, 3);
  b.release();
  c.release();
  a.release();
  await setImmediate();
  assert.equal(held.size, 0);
  assert.ok(!b.held());
  const next = await b.acquire("math");
  assert.ok(next.id && next.id !== first.id);
  b.release();
});

test("a lock failure or unmount during acquisition leaves no usable window", async (t) => {
  const reply = Promise.withResolvers();
  const locks = {
    request: async (_, options, use) => use(await reply.promise),
  };
  t.mock.getter(globalThis, "navigator", () => ({ locks }));
  const access = testWindow("student");
  const pending = access.acquire("math");
  access.release();
  reply.resolve({});
  assert.equal(await pending, undefined);
  locks.request = () => Promise.reject(new Error("unavailable"));
  assert.ok((await access.acquire("math")).error);
  assert.ok(!access.held());
});

async function session(t) {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:10");
  const preview = await ok(await f.start(id, "a", "&preview=1"));
  const original = crypto.randomUUID(),
    key = crypto.randomUUID();
  const create = (check = false) => {
    const r = req(id, undefined, "POST", check ? "&checkStart=1" : "");
    r.headers.set("X-Start-Request", key);
    r.headers.set("X-Attempt-Window", original);
    if (!check) r.headers.set("X-Start-Revision", preview.startRevision);
    return startAttempt(r, env, "a");
  };
  const attempt = await ok(await create());
  const request = (windowId, body, method = "POST", query = "") => {
    const r = req(id, body, method, query, attempt.attemptId);
    if (windowId) r.headers.set("X-Attempt-Window", windowId);
    return r;
  };
  const resume = (windowId, previous = original, device = "phone") => {
    const r = request(windowId, undefined, "POST", "&resume=1");
    r.headers.set("X-Previous-Window", previous);
    r.headers.set("X-Device", device);
    return startAttempt(r, env, "a");
  };
  const sync = (w) =>
    startAttempt(request(w, undefined, "POST", "&sync=1"), env, "a");
  const answer = (w) =>
    saveAnswer(
      request(
        w,
        {
          questionId: attempt.questions[0].id,
          optionIds: ["b"],
          baseRevision: null,
          changeId: crypto.randomUUID(),
        },
        "PUT",
      ),
      env,
      "a",
    );
  const finish = (w, answerRevisions = {}) =>
    finishAttempt(request(w, { answerRevisions }, "PATCH"), env, "a");
  const leave = (w, n, kind) =>
    recordLeave(leaveEvent(request(w), n, kind), env, "a");
  const doc = () => f.db.get("attempts/" + id + "_a");
  return {
    ...f,
    id,
    original,
    attempt,
    doc,
    create,
    resume,
    checkFinish(next, previous = original, device = "phone") {
      const r = request(next, undefined, "POST", "&sync=1&checkFinish=1");
      r.headers.set("X-Previous-Window", previous);
      r.headers.set("X-Device", device);
      return startAttempt(r, env, "a");
    },
    sync,
    answer,
    finish,
    leave,
  };
}

test("checking an uncertain submission fences delayed requests once and preserves the deadline", async (t) => {
  const f = await session(t);
  const next = crypto.randomUUID();
  const { revision } = await ok(await f.answer(f.original));
  f.at("10:29");
  const recovered = await ok(await f.checkFinish(next));
  assert.equal(recovered.remaining, 11 * minute);
  assert.equal(recovered.windowId, next);
  assert.deepEqual(recovered.answers[f.attempt.questions[0].id], ["b"]);
  assert.equal(recovered.answerRevisions[f.attempt.questions[0].id], revision);
  const stamp = f.doc().updateTime;
  assert.deepEqual(await ok(await f.checkFinish(next)), recovered);
  await blocked(await f.finish(f.original, recovered.answerRevisions));
  await blocked(await f.answer(f.original));
  assert.equal(f.doc().updateTime, stamp);
  assert.equal(
    (await ok(await f.finish(next, recovered.answerRevisions))).score,
    1,
  );
});

test("lost finish acknowledgement returns the result without writing again", async (t) => {
  const f = await session(t);
  const result = await ok(await f.finish(f.original));
  const stamp = f.doc().updateTime;
  assert.deepEqual(await ok(await f.checkFinish(crypto.randomUUID())), result);
  assert.equal(f.doc().updateTime, stamp);
});

test("recovery cannot replace another window, switch devices or claim expired time", async (t) => {
  const f = await session(t);
  const next = crypto.randomUUID(),
    stamp = f.doc().updateTime;
  assert.equal((await f.checkFinish(next, f.original, "tablet")).status, 409);
  assert.equal((await f.checkFinish(next, "bad")).status, 412);
  assert.equal((await f.checkFinish(f.original)).status, 412);
  await blocked(await f.checkFinish(next, crypto.randomUUID()));
  f.at("10:40", 1000);
  assert.equal((await f.checkFinish(next)).status, 425);
  assert.equal(f.doc().updateTime, stamp);
  await ok(await f.answer(f.original));
  f.at("10:41");
  assert.equal((await ok(await f.checkFinish(next))).score, 1);
});

async function blocked(response) {
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, "WINDOW_CHANGED");
  assert.equal(body.answers, undefined);
  assert.equal(body.questions, undefined);
}

test("after handoff old requests cannot change answers, submit, count leaves, sync or recover the start", async (t) => {
  const f = await session(t);
  assert.equal(f.attempt.windowId, f.original);
  assert.equal((await f.list())[0].windowId, f.original);
  assert.equal((await ok(await f.create(true))).windowId, f.original);
  f.at("10:13");
  const next = crypto.randomUUID();
  const active = await ok(await f.resume(next));
  assert.equal(active.attemptId, f.attempt.attemptId);
  assert.equal(active.remaining, 27 * minute);
  assert.deepEqual(active.questions, f.attempt.questions);
  const stamp = f.doc().updateTime;
  for (const w of [f.original, undefined]) {
    await blocked(await f.sync(w));
    await blocked(await f.answer(w));
    await blocked(await f.finish(w));
    await blocked(await f.leave(w));
  }
  await blocked(await f.create(true));
  await blocked(await f.create());
  await blocked(await f.resume(crypto.randomUUID(), f.original));
  assert.equal(f.doc().updateTime, stamp);
  assert.equal(f.doc().fields.windowId.stringValue, next);
  const path = "attemptFlags/" + f.id + "_a_" + active.attemptId;
  assert.equal(f.db.get(path), undefined);
  await ok(await f.leave(next));
  assert.equal(f.db.get(path).fields.leaves.integerValue, "1");
  await ok(await f.answer(next));
  const current = await ok(await f.sync(next));
  assert.equal(
    (await ok(await f.finish(next, current.answerRevisions))).score,
    1,
  );
  assert.equal((await ok(await f.start(f.id, "a", "&result=1"))).score, 1);
  assert.equal((await f.list())[0].windowId, undefined);
});

test("resuming in a different window does not grant extra time while waiting for the write", async (t) => {
  const f = await session(t);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) f.at("10:39", 59000);
    return send(url, init);
  });
  const active = await ok(await f.resume(crypto.randomUUID()));
  assert.equal(active.remaining, 1000);
  assert.equal(active.attemptId, f.attempt.attemptId);
});

test("two concurrent resumes can only replace the same window once", async (t) => {
  const f = await session(t);
  const pair = await Promise.all([
    f.resume(crypto.randomUUID()),
    f.resume(crypto.randomUUID()),
  ]);
  assert.equal(pair.filter((r) => r.ok).length, 1);
  const active = await ok(pair.find((r) => r.ok));
  assert.equal(active.windowId, f.doc().fields.windowId.stringValue);
  assert.equal(f.doc().fields.attemptId.stringValue, f.attempt.attemptId);
  assert.equal((await f.resume("invalid")).status, 412);
});

for (const operation of ["answer", "finish"]) {
  test(
    "an old " +
      operation +
      " racing the window switch cannot commit afterwards",
    async (t) => {
      const f = await session(t);
      const next = crypto.randomUUID();
      const send = globalThis.fetch;
      let switched = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (
          !switched &&
          url.endsWith(":commit") &&
          JSON.parse(init.body).writes.some((w) =>
            w.update?.name.includes("/attempts/"),
          )
        ) {
          switched = true;
          await ok(await f.resume(next));
        }
        return send(url, init);
      });
      const result = await f[operation](f.original);
      assert.ok(switched);
      assert.ok(!result.ok);
      const current = await ok(await f.sync(next));
      assert.deepEqual(current.answers, {});
      assert.equal(f.doc().fields.status.stringValue, "active");
      assert.equal(f.doc().fields.windowId.stringValue, next);
    },
  );
}

test("a stale dashboard can refresh the previous window only on the same device", async (t) => {
  const f = await session(t);
  const opened = crypto.randomUUID();
  await ok(await f.resume(opened));
  const other = await f.resume(crypto.randomUUID(), f.original, "laptop");
  assert.equal(other.status, 409);
  assert.equal((await other.json()).currentWindow, undefined);
  const calls = [];
  const entry = studentEntry((path, init) => {
    const r = new Request("https://quiz.invalid" + path, init);
    r.headers.set("X-Device", "phone");
    calls.push(r.headers.get("X-Previous-Window"));
    return startAttempt(r, env, "a");
  });
  const next = crypto.randomUUID();
  const result = await entry.resume(
    { id: f.id, attemptId: f.attempt.attemptId, windowId: f.original },
    next,
  );
  assert.equal(result.data.windowId, next);
  assert.deepEqual(calls, [f.original, opened]);
  assert.equal(f.doc().fields.windowId.stringValue, next);
});

test("only distinct active window events count, including a delayed batch and explicit exit", async (t) => {
  const f = await session(t),
    w = f.original;
  for (const n of [0, -1, 1.2, 1000000])
    assert.equal((await f.leave(w, n)).status, 400);
  assert.equal((await f.leave(w, 1, "blur")).status, 400);
  for (const n of [1, 1, 3, 2]) await ok(await f.leave(w, n));
  await ok(await f.leave(w, 6, "exit"));
  await ok(await f.leave(w, 6, "exit"));
  await ok(await f.leave(w, 5));
  const [row] = await f.results(f.id);
  assert.equal(row.leaves, 5);
  assert.equal(row.exits, 1);
});
test("leave tracking stops at the work deadline even before grading", async (t) => {
  const f = await session(t);
  f.at("10:40");
  assert.equal((await f.leave(f.original, 1)).status, 410);
});

test("delayed actions from both windows of a completed attempt cannot affect a live retake", async (t) => {
  const f = await session(t);
  const last = crypto.randomUUID();
  await ok(await f.resume(last));
  await ok(await f.leave(last));
  await ok(await f.finish(last));
  await ok(await f.retake(f.id, "a"));

  const preview = await ok(await f.start(f.id, "a", "&preview=1"));
  const current = crypto.randomUUID();
  const start = req(f.id);
  start.headers.set("X-Start-Request", crypto.randomUUID());
  start.headers.set("X-Start-Revision", preview.startRevision);
  start.headers.set("X-Attempt-Window", current);
  const next = await ok(await startAttempt(start, env, "a"));
  assert.notEqual(next.attemptId, f.attempt.attemptId);
  const send = (method, body, query = "") => {
    const r = req(f.id, body, method, query, next.attemptId);
    r.headers.set("X-Attempt-Window", current);
    return r;
  };
  const questionId = next.questions[0].id;
  const changeId = crypto.randomUUID();
  await ok(
    await saveAnswer(
      send("PUT", {
        questionId,
        optionIds: ["b"],
        baseRevision: null,
        changeId,
      }),
      env,
      "a",
    ),
  );
  await ok(await recordLeave(leaveEvent(send("POST")), env, "a"));
  const before = structuredClone(f.doc());
  const flags = () =>
    [f.attempt, next].map(({ attemptId }) =>
      f.db.get("attemptFlags/" + f.id + "_a_" + attemptId),
    );
  const counts = structuredClone(flags());
  assert.deepEqual(
    counts.map((doc) => doc.fields.leaves.integerValue),
    ["1", "1"],
  );
  for (const w of [f.original, last, current]) {
    // Hatto oyna ID mos kelsa ham urinish ID alohida tekshiriladi.
    for (const response of [
      await f.sync(w),
      await f.resume(crypto.randomUUID(), w),
      await f.answer(w),
      await f.finish(w),
      await f.leave(w, 2, "exit"),
      await f.checkFinish(crypto.randomUUID(), w),
    ]) {
      assert.equal(response.status, 412);
      assert.equal((await response.json()).code, "STALE_ATTEMPT");
    }
  }
  assert.equal((await f.create(true)).status, 412);
  assert.equal((await f.create()).status, 412);
  assert.deepEqual(f.doc(), before);
  assert.deepEqual(flags(), counts);
  const result = await ok(
    await finishAttempt(
      send("PATCH", {
        answerRevisions: { [questionId]: changeId },
      }),
      env,
      "a",
    ),
  );
  assert.equal(result.attemptId, next.attemptId);
  assert.equal(result.score, 1);
});

for (const operation of [
  "answer",
  "finish",
  "leave",
  "resume",
  "checkFinish",
]) {
  test(
    "a retake starting during an old " + operation + " stays intact",
    async (t) => {
      const f = await session(t);
      const send = globalThis.fetch;
      let snapshot;
      let intercepted = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!intercepted && url.endsWith(":commit")) {
          intercepted = true;
          await ok(await f.finish(f.original));
          await ok(await f.retake(f.id, "a"));
          const next = await ok(await f.start(f.id));
          assert.notEqual(next.attemptId, f.attempt.attemptId);
          snapshot = structuredClone(f.doc());
        }
        return send(url, init);
      });
      const windowId = ["resume", "checkFinish"].includes(operation)
        ? crypto.randomUUID()
        : f.original;
      const response = await f[operation](windowId);
      assert.ok(snapshot);
      // Yozuv to‘qnashganda mijoz ayni hodisa yoki yakunlash tekshiruvini takrorlaydi.
      const retryStatus = { leave: 409, checkFinish: 503 }[operation];
      assert.equal(response.status, retryStatus ?? 412);
      const final = retryStatus ? await f[operation](windowId) : response;
      assert.equal(final.status, 412);
      assert.equal((await final.json()).code, "STALE_ATTEMPT");
      assert.deepEqual(f.doc(), snapshot);
      assert.equal(
        f.db.get("attemptFlags/" + f.id + "_a_" + f.attempt.attemptId),
        undefined,
      );
    },
  );
}

test("concurrent deliveries and a retry count a single exit", async (t) => {
  const f = await session(t);
  const exit = () => f.leave(f.original, 1, "exit");
  const responses = await Promise.all([exit(), exit()]);
  assert.ok(responses.some((response) => response.ok));
  assert.ok(
    responses.every((response) => response.ok || response.status === 409),
  );
  await ok(await exit());
  const [row] = await f.results(f.id);
  assert.equal(row.leaves, 0);
  assert.equal(row.exits, 1);
});

test("a deadline extension committed too late cannot extend the leave counter", async (t) => {
  const f = await session(t);
  f.at("10:21");
  const path = "tests/" + f.id;
  const closesAt = {
    timestampValue: new Date(Date.now() - 60000).toISOString(),
  };
  f.db.put(path, {
    ...f.db.get(path).fields,
    scheduleBoundary: {
      mapValue: { fields: { closesAt, validBefore: closesAt } },
    },
  });
  assert.equal((await f.leave(f.original)).status, 410);
});
