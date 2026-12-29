import test from "node:test";
import assert from "node:assert/strict";
import { ok, setup, req } from "./quiz.mjs";
import { env } from "./firestore.mjs";
const { createTest } = await import("../worker/tests.ts");

async function submit(f, id, uid = "a") {
  await ok(await f.start(id, uid));
  await ok(await f.answer(id, uid));
  return ok(await f.finish(id, uid));
}
async function view(f, id, uid = "a") {
  return ok(await f.start(id, uid, "&result=1"));
}

test("new drafts default to afterAll", async (t) => {
  const f = await setup(t);
  const { id } = await ok(await f.save("fixed"));
  assert.equal((await ok(await f.draft(id))).results, "afterAll");
  assert.equal((await ok(await f.all()))[0].results, "afterAll");
});

test("reopening preserves an eligible but unviewed score and waits if someone is active", async (t) => {
  const f = await setup(t);
  const ready = await f.make("full");
  const waiting = await f.make("full");
  f.at("10:40");
  await submit(f, ready);
  await submit(f, waiting);
  await ok(await f.start(waiting, "b"));
  f.at("11:01");
  await ok(await f.edit(ready, "11:45"));
  await ok(await f.edit(waiting, "11:45"));
  assert.equal((await view(f, ready)).score, 1);
  assert.equal((await view(f, waiting)).score, null);
});

test("the same teacher's other tests never block a group release", async (t) => {
  const f = await setup(t);
  const ready = await f.make("fixed");
  const other = await f.make("full");
  f.at("10:59");
  await submit(f, ready);
  await ok(await f.start(other, "b"));
  f.at("11:00");
  assert.equal((await view(f, ready)).score, 1);
  assert.equal((await ok(await f.start(other, "b"))).remaining, 29 * 60000);
});
test("unknown modes are rejected", async (t) => {
  const f = await setup(t, "invalid");
  assert.equal((await f.save("fixed")).status, 400);
});

test("editing an older draft without a mode in the request preserves its setting", async (t) => {
  const f = await setup(t, "afterClose");
  const { id } = await ok(await f.save("fixed"));
  const draft = await ok(await f.draft(id));
  delete draft.results;
  await ok(
    await createTest(
      req(id, { ...draft, title: "Renamed" }, "PUT"),
      env,
      "owner",
    ),
  );
  assert.equal((await ok(await f.draft(id))).results, "afterClose");
});

test("a legacy test without a stored mode keeps its original afterClose behavior", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  delete f.db.get("tests/" + id).fields.results;
  assert.equal((await ok(await f.all()))[0].results, "afterClose");
  f.at("10:55");
  await ok(await f.start(id, "b"));
  assert.equal((await submit(f, id)).score, null);
  f.at("11:00");
  assert.equal((await view(f, id)).score, 1);
});

test("a stale result button cannot take over a retake or cut short the network grace period", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  f.at("10:30");
  await submit(f, id);
  await ok(await f.retake(id, "a"));
  f.at("10:55");
  await ok(await f.start(id));
  const { startAttempt } = await import("../worker/attempts.ts");
  const check = () =>
    startAttempt(
      new Request("https://quiz.invalid/?testId=" + id + "&result=1", {
        method: "POST",
        headers: { "X-Device": "desktop", "X-Attempt-Id": f.activeId(id) },
      }),
      env,
      "a",
    );
  assert.equal((await check()).ok, false);
  f.at("11:25", 4000);
  assert.equal((await check()).ok, false);
  await ok(await f.answer(id));
  f.at("11:25", 5001);
  assert.equal((await ok(await check())).score, 1);
  assert.equal(
    f.db.get("attempts/" + id + "_a").fields.deviceId.stringValue,
    "phone",
  );
});

test("a result refresh cannot start or end a live attempt", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:15");
  const refresh = () => f.start(id, "a", "&result=1");
  assert.equal((await refresh()).ok, false);
  assert.equal(f.db.get("attempts/" + id + "_a"), undefined);
  await ok(await f.start(id));
  assert.equal((await refresh()).ok, false);
  await ok(await f.answer(id));
  await ok(await f.finish(id));
  assert.equal((await ok(await refresh())).score, null);
  f.at("11:00");
  assert.equal((await ok(await refresh())).score, 1);
});

test("a simultaneous release by two students returns both scores and one publication", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:15");
  await submit(f, id);
  await submit(f, id, "b");
  f.at("11:00");
  const [first, second] = await Promise.all([view(f, id), view(f, id, "b")]);
  assert.deepEqual([first.score, second.score], [1, 1]);
  assert.equal(f.db.get("tests/" + id).fields.resultsRound.integerValue, "1");
});

test("opening an expired attempt during group grading returns the saved score once", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:40");
  await submit(f, id);
  await ok(await f.start(id, "b"));
  await ok(await f.answer(id, "b"));
  f.at("11:00", 5000);
  const send = globalThis.fetch;
  let released = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (
      !released &&
      url.endsWith(":commit") &&
      body.writes[0].update?.name.endsWith(id + "_b")
    ) {
      released = true;
      assert.equal((await view(f, id)).score, 1);
    }
    return send(url, init);
  });
  assert.equal((await view(f, id, "b")).score, 1);
  assert.equal(released, true);
  assert.equal(f.db.get("tests/" + id).fields.resultsRound.integerValue, "1");
});

test("a missing answer key cannot turn a blank answer into a point or release the class", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:40");
  await submit(f, id);
  await ok(await f.start(id, "b"));
  f.at("11:00", 5000);
  const path = "testKeys/" + id;
  const original = f.db.get(path).fields;
  f.db.put(path, { answers: { mapValue: { fields: {} } } });
  const result = await view(f, id);
  assert.equal(result.score, null);
  assert.equal(result.waitingFor, "retry");
  assert.equal(
    f.db.get("attempts/" + id + "_b").fields.status.stringValue,
    "active",
  );
  f.db.put(path, original);
  assert.equal((await view(f, id)).score, 1);
  assert.equal((await view(f, id, "b")).score, 0);
});

async function offlineClass(t, count) {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:30");
  await submit(f, id);
  await ok(await f.start(id, "b"));
  const example = f.db.get("attempts/" + id + "_b").fields;
  for (let i = 0; i < count - 1; i++) {
    f.db.put("attempts/" + id + "_user" + i, {
      ...example,
      studentId: { stringValue: "user" + i },
    });
  }
  f.at("11:00", 5000);
  return { f, id };
}

test("a large offline class is graded in batches and prior results stay hidden until completion", async (t) => {
  const { f, id } = await offlineClass(t, 201);
  const send = globalThis.fetch;
  let batches = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith(":commit") && body.transaction) {
      if (batches++ < 2)
        assert.ok(
          !body.writes.some(
            (w) =>
              w.update?.fields?.resultsRound &&
              w.update.name.endsWith("tests/" + id),
          ),
        );
    }
    return send(url, init);
  });
  assert.equal((await view(f, id)).score, 1);
  assert.equal(batches, 3);
  for (let i = 0; i < 200; i++)
    assert.equal(
      f.db.get("attempts/" + id + "_user" + i).fields.score.integerValue,
      "0",
    );
});

test("a result request stops after three batches and the next one completes release", async (t) => {
  const { f, id } = await offlineClass(t, 301);
  assert.equal((await view(f, id)).score, null);
  assert.equal(f.db.get("tests/" + id).fields.resultsRound, undefined);
  assert.equal((await view(f, id)).score, 1);
  assert.equal(f.db.get("tests/" + id).fields.resultsRound.integerValue, "1");
});

test("reopening during submission prevents use of the old afterClose deadline", async (t) => {
  const f = await setup(t, "afterClose");
  const id = await f.make("full");
  f.at("10:55");
  await ok(await f.start(id));
  await ok(await f.answer(id));
  f.at("11:00");
  const send = globalThis.fetch;
  let reopened = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!reopened && url.endsWith(":commit")) {
      reopened = true;
      await ok(await f.edit(id, "12:00"));
    }
    return send(url, init);
  });
  assert.equal((await f.finish(id)).ok, false);
  assert.equal(reopened, true);
  assert.equal((await ok(await f.finish(id))).score, null);
  f.at("12:00");
  assert.equal((await view(f, id)).score, 1);
});

test("a concurrent extra-time grant stops both automatic grading and release", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:40");
  await ok(await f.start(id));
  await submit(f, id, "b");
  f.at("11:00", 5000);
  const send = globalThis.fetch;
  let extended = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !extended &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).transaction
    ) {
      extended = true;
      await ok(await f.extra(id, 10));
    }
    return send(url, init);
  });
  assert.equal((await view(f, id, "b")).score, null);
  assert.equal(extended, true);
  assert.equal(
    f.db.get("attempts/" + id + "_a").fields.status.stringValue,
    "active",
  );
  assert.equal((await ok(await f.start(id))).remaining, 10 * 60_000);
  assert.equal((await view(f, id, "b")).score, null);
});

test("an unavailable result check must not show a score or lose the submission", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:50");
  await ok(await f.start(id));
  await ok(await f.answer(id));
  f.at("11:00", 5000);
  const send = globalThis.fetch;
  const failure = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery")) return Response.json({}, { status: 503 });
    return send(url, init);
  });
  const blocked = await ok(await f.finish(id));
  assert.equal(blocked.score, null);
  assert.equal(blocked.waitingFor, "retry");
  assert.equal(
    f.db.get("attempts/" + id + "_a").fields.status.stringValue,
    "submitted",
  );
  failure.mock.restore();
  assert.equal((await view(f, id)).score, 1);
});

for (const mode of ["instant", "afterClose", "afterAll", "manual"]) {
  test(
    mode + " is persisted and only manual accepts the teacher release action",
    async (t) => {
      const f = await setup(t, mode);
      const id = await f.make("full");
      assert.equal((await ok(await f.all()))[0].results, mode);
      f.at("10:15");
      const result = await submit(f, id);
      assert.equal(result.score, mode === "instant" ? 1 : null);
      assert.equal((await f.results(id))[0].score, 1);
      f.at("11:01");
      assert.equal((await view(f, id)).score, mode === "manual" ? null : 1);
      assert.equal((await f.release(id)).ok, mode === "manual");
      assert.equal((await view(f, id)).score, 1);
    },
  );
}
test("afterClose and afterAll differ while someone still has full time", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  f.at("10:10");
  const early = await submit(f, id);
  assert.equal(early.score, null);
  assert.equal(early.waitingFor, "close");
  f.at("10:55");
  await ok(await f.start(id, "b"));
  f.at("11:00");
  const waiting = await view(f, id);
  assert.equal(waiting.score, null);
  assert.equal(waiting.waitingFor, "attempts");
  assert.equal((await f.release(id)).ok, false);
  assert.equal((await view(f, id)).score, null);
  f.at("11:05");
  assert.equal((await ok(await f.finish(id, "b"))).score, 0);
  assert.equal((await view(f, id)).score, 1);
});

test("extension after close never hides a released afterClose result or reveals a new one", async (t) => {
  const f = await setup(t, "afterClose");
  const id = await f.make("full");
  f.at("10:10");
  await submit(f, id);
  f.at("10:55");
  await ok(await f.start(id, "b"));
  f.at("11:00");
  assert.equal((await view(f, id)).score, 1);
  f.at("11:01");
  await ok(await f.edit(id, "12:00"));
  assert.equal((await view(f, id)).score, 1);
  f.at("11:02");
  assert.equal((await ok(await f.finish(id, "b"))).score, null);
  f.at("12:00");
  assert.equal((await view(f, id, "b")).score, 0);
});

test("afterAll waits for personal extra time, not unused permissions or absent students", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:30");
  await submit(f, id, "b");
  f.at("10:55");
  await ok(await f.start(id));
  await ok(await f.extra(id, 10));
  f.at("11:00");
  await ok(await f.retake(id, "c"));
  assert.equal((await view(f, id, "b")).score, null);
  f.at("11:10", 4000);
  assert.equal((await view(f, id, "b")).score, null);
  f.at("11:10", 5001);
  assert.equal((await view(f, id, "b")).score, 1);
  assert.equal(
    f.db.get("attempts/" + id + "_a").fields.score.integerValue,
    "0",
  );
});

test("afterAll grades disconnected students before release, even without teacher views", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:30");
  await submit(f, id);
  for (const uid of ["b", "c"]) {
    await ok(await f.start(id, uid));
    await ok(await f.answer(id, uid));
  }
  f.at("11:00", 5000);
  assert.equal((await view(f, id)).score, 1);
  for (const uid of ["b", "c"]) {
    const data = f.db.get("attempts/" + id + "_" + uid).fields;
    assert.equal(data.status.stringValue, "submitted");
    assert.equal(data.score.integerValue, "1");
  }
});

test("afterAll preserves an entire released group during a retake and reopening", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:15");
  await submit(f, id);
  await submit(f, id, "b");
  await submit(f, id, "c");
  f.at("11:00");
  assert.equal((await view(f, id)).score, 1);
  f.at("11:01");
  await ok(await f.retake(id, "c"));
  await ok(await f.start(id, "c"));
  assert.equal((await view(f, id, "b")).score, 1);
  await ok(await f.edit(id, "12:00"));
  assert.equal((await view(f, id)).score, 1);
  f.at("11:05");
  assert.equal((await ok(await f.finish(id, "c"))).score, null);
  f.at("12:00");
  assert.equal((await view(f, id, "c")).score, 0);
});

test("an approved retake already being worked on delays the first release", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:10");
  await submit(f, id);
  await submit(f, id, "b");
  f.at("10:55");
  await ok(await f.retake(id, "b"));
  await ok(await f.start(id, "b"));
  f.at("11:00");
  assert.equal((await view(f, id)).score, null);
  f.at("11:10");
  await ok(await f.finish(id, "b"));
  assert.equal((await view(f, id)).score, 1);
});

test("cancelled tests cannot release a result through the teacher or student paths", async (t) => {
  const f = await setup(t, "manual");
  const id = await f.make("fixed");
  f.at("10:15");
  await submit(f, id);
  await ok(await f.cancel(id));
  assert.equal((await f.release(id)).ok, false);
  assert.equal((await f.finish(id)).status, 404);
});
