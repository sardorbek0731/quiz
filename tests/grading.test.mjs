import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, iso } from "./quiz.mjs";
const { default: worker } = await import("../worker/index.ts");
const tick = () =>
  worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, env);
const path = (id, uid = "a") => "attempts/" + id + "_" + uid;
const data = (f, id, uid) => f.db.get(path(id, uid)).fields;
const view = async (f, id, uid = "a") =>
  ok(await f.start(id, uid, "&result=1"));

test("an early student view grades disconnected peers without releasing while someone still works", async (t) => {
  const f = await setup(t, "afterAll");
  const id = await f.make("full");
  f.at("10:10");
  await ok(await f.start(id));
  await ok(await f.finish(id));
  await ok(await f.start(id, "b"));
  f.at("10:55");
  await ok(await f.start(id, "c"));
  f.at("11:00");
  assert.equal((await view(f, id)).score, null);
  assert.equal(data(f, id, "b").submittedAt.timestampValue, iso("10:40"));
  assert.equal(data(f, id, "c").status.stringValue, "active");
  assert.equal(f.db.get("tests/" + id).fields.resultsRound, undefined);
  await ok(await f.finish(id, "c"));
  assert.equal((await view(f, id)).score, 0);
});

test("overlapping cron invocations consume one attempt once", async (t) => {
  const { f, id } = await start(t);
  await tick();
  f.at("11:00");
  let commits = 0;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const result = await send(url, init);
    if (
      result.ok &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) => w.update?.fields.score)
    )
      commits++;
    return result;
  });
  await Promise.all([tick(), tick()]);
  assert.equal(commits, 1);
  assert.equal(data(f, id).score.integerValue, "1");
});

async function start(t, mode = "fixed", results = "manual") {
  const f = await setup(t, results);
  const id = await f.make(mode);
  f.at("10:55");
  await ok(await f.start(id));
  await ok(await f.answer(id));
  return { f, id };
}

function copyStudents(f, id, count) {
  const ids = ["a"];
  for (let i = 1; i < count; i++) {
    const uid = "u" + String(i).padStart(4, "0");
    ids.push(uid);
    f.db.put(path(id, uid), {
      ...data(f, id),
      studentId: { stringValue: uid },
    });
  }
  return ids.map((uid) => () => data(f, id, uid));
}

test("305 offline students are graded over two ticks and idle checks skip answer sheets", async (t) => {
  const { f, id } = await start(t);
  const students = copyStudents(f, id, 305);
  const graded = () => students.filter((get) => get().score).length;
  f.at("11:00");
  await tick();
  assert.equal(graded(), 300);
  f.at("11:01");
  await tick();
  assert.equal(graded(), 305);
  const send = globalThis.fetch,
    reads = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith(":runQuery")) reads.push(body.structuredQuery);
    else assert.ok(!body.documents?.some((doc) => doc.includes("/attempts/")));
    return send(url, init);
  });
  await tick();
  assert.deepEqual(
    reads.map((q) => q.where.fieldFilter.field.fieldPath).sort(),
    ["dueAt", "nextGradeAt", "resumeAt"],
  );
  assert.ok(
    reads.every(
      (q) => q.where.fieldFilter.op === "LESS_THAN_OR_EQUAL" && q.limit,
    ),
  );
});

test("one-time legacy backfill paginates and schedules old attempts with no timing mode", async (t) => {
  const { f, id } = await start(t, "full");
  delete data(f, id).nextGradeAt;
  delete data(f, id).timingMode;
  const students = copyStudents(f, id, 115);
  await tick();
  assert.equal(students.filter((get) => get().nextGradeAt).length, 100);
  f.at("10:57");
  await tick();
  assert.ok(students.every((get) => get().nextGradeAt));
  assert.ok(f.db.get("gradingState/legacy").fields.done.booleanValue);
  f.at("11:26");
  await tick();
  assert.ok(students.every((get) => get().score?.integerValue === "1"));
});

test("a shortened fixed window scans large classes without shortening retakes", async (t) => {
  const { f, id } = await start(t);
  const students = copyStudents(f, id, 104);
  await ok(await f.start(id, "b"));
  await ok(await f.finish(id, "b"));
  await ok(await f.retake(id, "b"));
  await ok(await f.start(id, "b"));
  f.at("10:56");
  await tick();
  await ok(await f.edit(id, "10:58"));
  f.at("10:57");
  await tick();
  assert.ok(students.every((get) => !get().score));
  f.at("10:58");
  await tick();
  f.at("10:59");
  await tick();
  assert.ok(
    students.every((get) => get().submittedAt?.timestampValue === iso("10:58")),
  );
  assert.equal(data(f, id, "b").status.stringValue, "active");
  f.at("11:26");
  await tick();
  assert.equal(data(f, id, "b").submittedAt.timestampValue, iso("11:25"));
});

test("a failed commit is retried next minute with the original deadline and answers", async (t) => {
  const { f, id } = await start(t);
  await tick();
  f.at("11:00");
  const send = globalThis.fetch;
  const failure = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) return Response.json({}, { status: 503 });
    return send(url, init);
  });
  await assert.rejects(tick, AggregateError);
  assert.equal(data(f, id).status.stringValue, "active");
  assert.ok(data(f, id).nextGradeAt);
  failure.mock.restore();
  f.at("11:01");
  await tick();
  assert.equal(data(f, id).score.integerValue, "1");
  assert.equal(data(f, id).submittedAt.timestampValue, iso("11:00"));
  assert.equal(data(f, id).gradedAt.timestampValue, iso("11:01"));
});

for (const change of ["extra", "cancel"]) {
  test(
    "a simultaneous " + change + " prevents an obsolete automatic grade",
    async (t) => {
      const { f, id } = await start(t);
      await tick();
      f.at("11:00");
      const send = globalThis.fetch;
      let changed = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (
          !changed &&
          url.endsWith(":commit") &&
          JSON.parse(init.body).writes.some((w) => w.update?.fields.score)
        ) {
          changed = true;
          await ok(await (change === "extra" ? f.extra(id, 10) : f.cancel(id)));
        }
        return send(url, init);
      });
      await tick();
      assert.ok(changed);
      assert.equal(data(f, id).score, undefined);
      f.at("11:01");
      await tick();
      assert.equal(data(f, id).score, undefined);
      f.at("11:11");
      await tick();
      if (change === "extra")
        assert.equal(data(f, id).submittedAt.timestampValue, iso("11:10"));
      else assert.equal(data(f, id).score, undefined);
    },
  );
}

test("a missing key does not hold up other tests and can be restored for the next tick", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed"),
    other = await f.make("fixed");
  f.at("10:55");
  for (const testId of [id, other]) {
    await ok(await f.start(testId));
    await ok(await f.answer(testId));
  }
  const keyPath = "testKeys/" + id;
  const original = f.db.get(keyPath).fields;
  f.db.put(keyPath, {});
  f.at("11:00");
  await tick();
  assert.equal(data(f, id).status.stringValue, "active");
  assert.equal(data(f, other).score.integerValue, "1");
  f.db.put(keyPath, original);
  f.at("11:01");
  await tick();
  assert.equal(data(f, id).score.integerValue, "1");
});

test("the afterAll fallback records the same completion metadata and clears the job", async (t) => {
  const { f, id } = await start(t, "fixed", "afterAll");
  await ok(await f.start(id, "b"));
  await ok(await f.finish(id));
  f.at("12:00");
  assert.equal((await view(f, id)).score, 1);
  const b = data(f, id, "b");
  assert.equal(b.submittedAt.timestampValue, iso("11:00"));
  assert.equal(b.gradedAt.timestampValue, iso("12:00"));
  assert.equal(b.finishReason.stringValue, "expired");
  assert.equal(b.nextGradeAt, undefined);
  await tick();
  assert.deepEqual(data(f, id, "b"), b);
});

test("one malformed answer sheet cannot prevent grading other students", async (t) => {
  const { f, id } = await start(t);
  await ok(await f.start(id, "b"));
  data(f, id, "b").order.arrayValue.values = [{}];
  f.at("11:00");
  await tick();
  assert.equal(data(f, id).score.integerValue, "1");
  assert.equal(data(f, id, "b").score, undefined);
  assert.equal(data(f, id, "b").nextGradeAt.timestampValue, iso("11:01"));
});

for (const mode of ["instant", "afterClose", "afterAll", "manual"]) {
  test(
    mode +
      " grades offline students without any page view and respects visibility",
    async (t) => {
      const { f, id } = await start(t, "fixed", mode);
      await ok(await f.start(id, "b"));
      f.at("10:59");
      await tick();
      assert.equal(data(f, id).status.stringValue, "active");
      f.at("14:00");
      await tick();
      const a = data(f, id);
      assert.equal(a.status.stringValue, "submitted");
      assert.equal(a.score.integerValue, "1");
      assert.equal(data(f, id, "b").score.integerValue, "0");
      assert.equal(a.submittedAt.timestampValue, iso("11:00"));
      assert.equal(a.gradedAt.timestampValue, iso("14:00"));
      assert.equal(a.finishReason.stringValue, "expired");
      assert.equal(a.nextGradeAt, undefined);
      assert.equal((await view(f, id)).score, mode === "manual" ? null : 1);
      const rev = f.db.get(path(id)).updateTime;
      f.at("15:00");
      await tick();
      assert.equal(f.db.get(path(id)).updateTime, rev);
      if (mode === "manual") {
        await ok(await f.release(id));
        assert.equal((await view(f, id)).score, 1);
      }
    },
  );
}

test("sync and submit cannot close the five-second network buffer early", async (t) => {
  const { f, id } = await start(t, "full");
  f.at("11:25", 1000);
  const sync = await ok(await f.start(id, "a", "&sync=1"));
  assert.equal(sync.remaining, 0);
  assert.equal(sync.finished, undefined);
  assert.equal((await f.finish(id)).ok, false);
  await tick();
  f.at("11:25", 5000);
  await ok(await f.answer(id));
  assert.equal((await f.start(id, "a", "&result=1")).ok, false);
  f.at("11:25", 5001);
  assert.equal((await f.answer(id)).status, 410);
  assert.equal((await ok(await f.start(id, "a", "&sync=1"))).finished, true);
  assert.equal(data(f, id).submittedAt.timestampValue, iso("11:25"));
  assert.equal(data(f, id).finishReason.stringValue, "expired");
});

test("manual completion captures actual submit time, removes work and cannot be extended", async (t) => {
  const { f, id } = await start(t);
  f.at("10:56");
  await ok(await f.finish(id));
  const a = data(f, id);
  assert.equal(a.finishReason.stringValue, "manual");
  assert.equal(a.submittedAt.timestampValue, iso("10:56"));
  assert.equal(a.gradedAt.timestampValue, iso("10:56"));
  assert.equal(a.nextGradeAt, undefined);
  assert.equal((await f.extra(id, 10)).ok, false);
});

test("scheduled grading honors extensions, individual time and the grace period", async (t) => {
  const { f, id } = await start(t);
  f.at("10:56");
  await ok(await f.edit(id, "11:45"));
  f.at("11:00");
  await tick();
  assert.equal(data(f, id).status.stringValue, "active");
  await ok(await f.extra(id, 10));
  f.at("11:35", 5000);
  await tick();
  assert.equal(data(f, id).status.stringValue, "active");
  f.at("11:35", 5001);
  await tick();
  assert.equal(data(f, id).submittedAt.timestampValue, iso("11:35"));
  assert.equal((await f.extra(id, 10)).ok, false);
});

test("an early close wakes fixed attempts even after reopening and leaves full time intact", async (t) => {
  const f = await setup(t);
  const fixed = await f.make("fixed"),
    full = await f.make("full");
  f.at("10:15");
  for (const id of [fixed, full]) await ok(await f.start(id));
  await tick();
  f.at("10:18");
  for (const id of [fixed, full]) await ok(await f.edit(id));
  f.at("10:19");
  await ok(await f.edit(fixed, "11:30"));
  await tick();
  assert.equal(data(f, fixed).submittedAt.timestampValue, iso("10:18"));
  assert.equal(data(f, full).status.stringValue, "active");
});

test("cancelled tests are excluded from grading", async (t) => {
  const { f, id } = await start(t);
  await ok(await f.cancel(id));
  f.at("11:01");
  await tick();
  const a = data(f, id);
  assert.equal(a.score, undefined);
  assert.equal(a.nextGradeAt, undefined);
});

test("teacher fallback returns current scores for a whole class in the first view", async (t) => {
  const { f, id } = await start(t);
  const group = f.db.get("tests/" + id).fields.groupId.stringValue;
  for (let i = 0; i < 29; i++) {
    const uid = "p" + i;
    f.db.put("groups/" + group + "/members/" + uid, {
      name: { stringValue: uid },
      login: { stringValue: uid },
      status: { stringValue: "approved" },
    });
    f.db.put(path(id, uid), {
      ...data(f, id),
      studentId: { stringValue: uid },
    });
  }
  f.at("11:00");
  const info = await f.review(id);
  assert.equal(info.manual.graded, 30);
  assert.equal(info.canPublish, true);
  assert.equal(info.students.filter((s) => s.score === 1).length, 30);
  assert.equal((await view(f, id)).score, null);
});

test("scheduled grading races a student read without double grading", async (t) => {
  const { f, id } = await start(t, "fixed", "instant");
  f.at("11:00");
  const send = globalThis.fetch;
  let rev;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      url.endsWith(":commit") &&
      !rev &&
      JSON.parse(init.body).writes.some((w) => w.update?.fields?.score)
    ) {
      rev = "in-progress";
      await view(f, id);
      rev = f.db.get(path(id)).updateTime;
    }
    return send(url, init);
  });
  await tick();
  assert.ok(rev);
  assert.equal(f.db.get(path(id)).updateTime, rev);
  assert.equal(data(f, id).score.integerValue, "1");
});
