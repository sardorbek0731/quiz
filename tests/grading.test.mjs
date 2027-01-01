import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, iso, req, minute } from "./quiz.mjs";
const { saveAnswer } = await import("../worker/attempts.ts");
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

for (const mode of ["fixed", "full"]) {
  test(
    mode + " manual submit, timer and scheduled grading share one result",
    async (t) => {
      const { f, id } = await start(t, mode, "instant");
      const attemptId = f.activeId(id);
      const time = mode === "fixed" ? "11:00" : "11:25";
      const wait = mode === "fixed" ? 5000 : 5001;
      const sync = () => f.start(id, "a", "&sync=1");
      const send = globalThis.fetch;
      let grades = 0;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const result = await send(url, init);
        if (
          result.ok &&
          url.endsWith(":commit") &&
          JSON.parse(init.body).writes.some((w) => w.update?.fields.score)
        )
          grades++;
        return result;
      });
      for (const offset of [0, wait - 1]) {
        f.at(time, offset);
        const [manual, clock] = await Promise.all([
          f.finish(id),
          sync(),
          tick(),
        ]);
        assert.equal(manual.status, 425);
        const message = await manual.json();
        assert.equal(message.code, "FINALIZING");
        assert.equal(message.attemptId, attemptId);
        assert.equal((await ok(clock)).remaining, 0);
        for (const response of [manual, clock])
          assert.equal(
            response.headers.get("X-Grading-Wait-Ms"),
            String(wait - offset),
          );
        assert.equal(grades, 0);
      }
      f.at(time, wait);
      const [manual, clock] = await Promise.all([f.finish(id), sync(), tick()]);
      const result = await ok(manual);
      assert.equal(result.score, 1);
      assert.equal(result.attemptId, attemptId);
      assert.deepEqual(await ok(clock), result);
      assert.deepEqual(await ok(await f.finish(id)), result);
      assert.equal(grades, 1);
    },
  );
}

test("overlapping cron invocations consume one attempt once", async (t) => {
  const { f, id } = await start(t);
  await tick();
  f.at("11:00", 5000);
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
  assert.equal(graded(), 0);
  f.at("11:00", 5000);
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
  f.at("10:58", 4999);
  await tick();
  assert.ok(students.every((get) => !get().score));
  f.at("10:58", 5000);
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
  f.at("11:00", 5000);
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
      f.at("11:00", 5000);
      const extendedDeadline = new Date(Date.now() + 10 * minute).toISOString();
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
        assert.equal(data(f, id).submittedAt.timestampValue, extendedDeadline);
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
  f.at("11:00", 5000);
  await tick();
  assert.equal(data(f, id).status.stringValue, "active");
  assert.equal(data(f, other).score.integerValue, "1");
  f.db.put(keyPath, original);
  f.at("11:01", 4999);
  await tick();
  assert.equal(data(f, id).score, undefined);
  f.at("11:01", 5000);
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
  f.at("11:00", 5000);
  await tick();
  assert.equal(data(f, id).score.integerValue, "1");
  assert.equal(data(f, id, "b").score, undefined);
  assert.equal(
    data(f, id, "b").nextGradeAt.timestampValue,
    new Date(Date.now() + minute).toISOString(),
  );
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

for (const source of [
  "sync",
  "scheduler",
  "legacy queue",
  "teacher",
  "afterAll",
]) {
  test(
    source + " waits for an in-flight answer at the fixed cutoff",
    async (t) => {
      const peer = source === "afterAll";
      const f = await setup(t, peer ? "afterAll" : "instant");
      const id = await f.make("fixed");
      f.at("10:59");
      if (peer) {
        await ok(await f.start(id, "b"));
        await ok(await f.finish(id, "b"));
      }
      const session = await ok(await f.start(id));
      const questionId = session.questions[0].id;
      const put = (option, baseRevision = null) =>
        saveAnswer(
          req(
            id,
            {
              questionId,
              optionIds: [option],
              baseRevision,
              changeId: crypto.randomUUID(),
            },
            "PUT",
            "",
            session.attemptId,
          ),
          env,
          "a",
        );
      const first = await ok(await put("a"));
      const attempt = () => data(f, id);
      // Existing attempts may have been queued for the exact closing time.
      if (source === "legacy queue")
        attempt().nextGradeAt.timestampValue = iso("11:00");
      const check = async () => {
        if (source === "scheduler" || source === "legacy queue") return tick();
        if (source === "teacher") return f.review(id);
        if (peer) return view(f, id, "b");
        return ok(await f.start(id, "a", "&sync=1"));
      };
      const send = globalThis.fetch;
      let intercepted = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (
          !intercepted &&
          url.endsWith(":commit") &&
          JSON.parse(init.body).writes.some((w) => w.update?.fields?.answers)
        ) {
          intercepted = true;
          for (const offset of [0, 4999]) {
            f.at("11:00", offset);
            const result = await check();
            assert.equal(attempt().score, undefined);
            assert.equal(attempt().status.stringValue, "active");
            assert.equal(attempt().needsGradeReview, undefined);
            if (source === "sync")
              assert.deepEqual(result, {
                remaining: 0,
                attemptId: session.attemptId,
              });
            if (source === "teacher")
              assert.equal(
                result.students.find((s) => s.uid === "a").score,
                null,
              );
            if (peer) {
              assert.equal(result.score, null);
              assert.equal(result.waitingFor, "attempts");
              assert.equal(f.db.get("resultReleases/" + id + "_1"), undefined);
            }
            assert.equal((await put("b", first.revision)).status, 410);
          }
        }
        return send(url, init);
      });
      f.at("11:00", -300);
      const last = await ok(await put("b", first.revision));
      assert.ok(intercepted);
      assert.equal(
        Date.parse(attempt().nextGradeAt.timestampValue),
        Date.parse(iso("11:00")) + 5000,
      );
      assert.equal(
        attempt().answerRevisions.mapValue.fields[questionId].stringValue,
        last.revision,
      );
      assert.equal(attempt().score, undefined);
      f.at("11:00", 5000);
      const result = await check();
      assert.equal(attempt().score.integerValue, "1");
      assert.equal(attempt().submittedAt.timestampValue, iso("11:00"));
      assert.equal(
        attempt().gradedAt.timestampValue,
        new Date(Date.now()).toISOString(),
      );
      assert.equal(attempt().nextGradeAt, undefined);
      if (peer) assert.equal(result.score, 0);
      const revision = f.db.get(path(id)).updateTime;
      assert.equal((await view(f, id)).score, 1);
      assert.equal((await put("a", last.revision)).status, 410);
      assert.equal(f.db.get(path(id)).updateTime, revision);
    },
  );
}

test("a stalled answer cannot replace a grade already committed after the five-second wait", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:59");
  const session = await ok(await f.start(id));
  const send = globalThis.fetch;
  let graded;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !graded &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) => w.update?.fields?.answers)
    ) {
      f.at("11:00", 5000);
      await tick();
      graded = structuredClone(f.db.get(path(id)));
      f.at("11:00", 5001);
    }
    return send(url, init);
  });
  f.at("11:00", -1);
  const answer = await saveAnswer(
    req(
      id,
      {
        questionId: session.questions[0].id,
        optionIds: ["b"],
        changeId: crypto.randomUUID(),
      },
      "PUT",
      "",
      session.attemptId,
    ),
    env,
    "a",
  );
  assert.equal(answer.status, 410);
  assert.equal(graded.fields.score.integerValue, "0");
  assert.deepEqual(f.db.get(path(id)), graded);
});

test("manual release waits for grading and preserves the original submission time", async (t) => {
  const { f, id } = await start(t);
  f.at("11:00", 4999);
  const pending = await f.review(id);
  assert.equal(pending.canPublish, false);
  assert.equal(pending.manual.ungraded, 1);
  assert.equal(pending.manual.graded, 0);
  assert.equal((await f.release(id, "old")).status, 409);
  assert.equal((await f.finish(id)).status, 425);
  assert.equal((await f.answer(id)).status, 410);
  assert.equal(data(f, id).score, undefined);
  f.at("11:00", 5000);
  const ready = await f.review(id);
  assert.equal(ready.canPublish, true);
  assert.equal(data(f, id).submittedAt.timestampValue, iso("11:00"));
  assert.equal((await view(f, id)).score, null);
  await ok(await f.release(id, ready.manual.revision));
  assert.equal((await view(f, id)).score, 1);
});

test("a personal deadline before the fixed cutoff keeps a single five-second buffer", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:05");
  await ok(await f.start(id));
  f.at("10:35", 5000);
  await tick();
  await ok(await f.answer(id));
  assert.equal(data(f, id).score, undefined);
  f.at("10:35", 5001);
  assert.equal((await f.answer(id)).status, 410);
  await tick();
  assert.equal(data(f, id).submittedAt.timestampValue, iso("10:35"));
  assert.equal(data(f, id).score.integerValue, "1");
});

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
  assert.equal((await f.start(id, "a", "&result=1")).status, 400);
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
  f.at("11:00", 5000);
  const info = await f.review(id);
  assert.equal(info.manual.graded, 30);
  assert.equal(info.canPublish, true);
  assert.equal(info.students.filter((s) => s.score === 1).length, 30);
  assert.equal((await view(f, id)).score, null);
});

test("scheduled grading races a student read without double grading", async (t) => {
  const { f, id } = await start(t, "fixed", "instant");
  f.at("11:00", 5000);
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

test("a failed backlog count cannot prevent grading or invent an empty queue", async (t) => {
  const { f, id } = await start(t);
  await tick();
  const students = copyStudents(f, id, 301);
  const send = globalThis.fetch;
  const log = queueLog(t);
  let counts = 0;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(":runAggregationQuery")) {
      counts++;
      return Response.json({}, { status: 503 });
    }
    return send(url, init);
  });
  f.at("11:01");
  await tick();
  assert.equal(counts, 1);
  assert.equal(log().ready, null);
  assert.equal(log().graded, 300);
  f.at("11:02");
  await tick();
  assert.equal(counts, 1);
  assert.ok(students.every((get) => get().score));
});

test("mixed tests cap content reads per transaction and keep unprocessed attempts queued", async (t) => {
  const { f, id } = await start(t);
  await tick();
  const ids = [id];
  for (let i = 1; i < 125; i++) {
    const other = crypto.randomUUID();
    for (const collection of ["tests", "testContent", "testKeys"]) {
      f.db.put(
        collection + "/" + other,
        f.db.get(collection + "/" + id).fields,
      );
    }
    f.db.put(path(other), {
      ...data(f, id),
      testId: { stringValue: other },
      attemptId: { stringValue: crypto.randomUUID() },
    });
    ids.push(other);
  }
  const send = globalThis.fetch;
  const sizes = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    const body = JSON.parse(init.body);
    if (body.newTransaction)
      sizes.push(
        body.documents.filter((name) => name.includes("/testContent/")).length,
      );
    return send(url, init);
  });
  f.at("11:01");
  await tick();
  assert.deepEqual(sizes, [20, 20, 20, 20, 20, 20]);
  assert.equal(ids.filter((id) => data(f, id).nextGradeAt).length, 5);
  f.at("11:02");
  await tick();
  assert.ok(ids.every((id) => data(f, id).score.integerValue === "1"));
});

test("separate shortened tests each get a page before any gets a second one", async (t) => {
  const f = await setup(t, "instant");
  const ids = [
    await f.make("fixed"),
    await f.make("fixed"),
    await f.make("fixed"),
  ];
  f.at("10:55");
  const groups = [];
  for (const id of ids) {
    await ok(await f.start(id));
    groups.push(copyStudents(f, id, 150));
  }
  await tick();
  f.at("10:56");
  for (const id of ids) await ok(await f.edit(id, "10:57"));
  f.at("10:58");
  await tick();
  for (const group of groups)
    assert.equal(group.filter((get) => get().score).length, 100);
  f.at("10:59");
  await tick();
  assert.ok(groups.flat().every((get) => get().score.integerValue === "0"));
});

test("simultaneous ticks in one worker share the queue and independent workers cannot grade twice", async (t) => {
  const { f, id } = await start(t);
  await tick();
  f.at("11:01");
  const send = globalThis.fetch;
  let reads = 0,
    saved = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.structuredQuery?.from[0].collectionId === "attempts") reads++;
    const response = await send(url, init);
    if (response.ok && body.writes?.some((w) => w.update?.fields.score))
      saved++;
    return response;
  });
  await Promise.all([
    tick(),
    tick(),
    worker.scheduled(
      { cron: "* * * * *", scheduledTime: Date.now() },
      { ...env },
    ),
  ]);
  assert.equal(reads, 2);
  assert.equal(saved, 1);
  assert.equal(data(f, id).score.integerValue, "1");
});

for (const failure of ["temporary", "lost confirmation", "partial read"]) {
  test(
    "a fresh transaction recovers a " +
      failure +
      " without duplicating the grade",
    async (t) => {
      const { f, id } = await start(t);
      await tick();
      f.at("11:01");
      const send = globalThis.fetch;
      const log = queueLog(t);
      let disturbed = false,
        writes = 0;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body);
        if (!disturbed && body.newTransaction && failure === "partial read") {
          disturbed = true;
          const rows = await (await send(url, init)).json();
          return Response.json(rows.slice(0, -1));
        }
        if (!body.writes?.some((w) => w.update?.fields.score))
          return send(url, init);
        if (!disturbed) {
          disturbed = true;
          if (failure === "lost confirmation") {
            assert.ok((await send(url, init)).ok);
            writes++;
            throw new TypeError("disconnected");
          }
          return Response.json({}, { status: 503 });
        }
        writes++;
        return send(url, init);
      });
      await tick();
      assert.ok(disturbed);
      assert.equal(log().retries, 1);
      assert.equal(writes, 1);
      assert.equal(data(f, id).score.integerValue, "1");
      assert.equal(data(f, id).submittedAt.timestampValue, iso("11:00"));
    },
  );
}

test("persistent contention is bounded and does not stop the later pages", async (t) => {
  const { f, id } = await start(t);
  const students = copyStudents(f, id, 201);
  await tick();
  f.at("11:01");
  const log = queueLog(t);
  const send = globalThis.fetch;
  const blocked = t.mock.method(globalThis, "fetch", (url, init) => {
    if (
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) =>
        w.update?.name.endsWith(path(id)),
      )
    )
      return Response.json({}, { status: 409 });
    return send(url, init);
  });
  await assert.rejects(tick, AggregateError);
  assert.equal(log().splits, 1);
  assert.equal(log().retries, 1);
  assert.equal(log().failures, 1);
  assert.equal(students.filter((get) => get().score).length, 151);
  assert.equal((await f.review(id)).gradingDeferred, true);
  blocked.mock.restore();
  f.at("11:02");
  await tick();
  assert.ok(students.every((get) => get().score?.integerValue === "1"));
});

test("the saved scan cursor survives a lost response without skipping any attempt", async (t) => {
  const { f, id } = await start(t);
  const students = copyStudents(f, id, 130);
  await tick();
  f.at("10:56");
  await ok(await f.edit(id, "10:57"));
  f.at("10:58");
  const send = globalThis.fetch;
  let lost = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const result = await send(url, init);
    if (
      !lost &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) =>
        w.update?.name.includes("/gradingScans/"),
      )
    ) {
      lost = true;
      assert.ok(result.ok);
      return Response.json({}, { status: 503 });
    }
    return result;
  });
  await tick();
  assert.ok(lost);
  const first = f.db.get(path(id)).updateTime;
  f.at("10:59");
  await tick();
  assert.equal(f.db.get(path(id)).updateTime, first);
  assert.ok(
    students.every((get) => get().submittedAt.timestampValue === iso("10:57")),
  );
});

function queueLog(t) {
  const logs = [];
  t.mock.method(console, "info", (s) => logs.push(JSON.parse(s)));
  return () => logs.findLast((row) => row.event === "grading_queue");
}

test("an extension during the first commit does not delay the other 299 grades", async (t) => {
  const { f, id } = await start(t);
  const students = copyStudents(f, id, 300);
  await tick();
  f.at("11:01");
  const log = queueLog(t);
  const send = globalThis.fetch;
  let extended = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!extended && url.endsWith(":commit")) {
      extended = true;
      await ok(await f.extra(id, 10));
    }
    return send(url, init);
  });
  await tick();
  assert.equal(students[0]().status.stringValue, "active");
  assert.ok(
    students.slice(1).every((get) => get().score?.integerValue === "1"),
  );
  assert.equal(log().graded, 299);
  assert.equal(log().conflicts, 1);
});

test("a bad schedule stays under review without blocking another test", async (t) => {
  const f = await setup(t, "manual");
  const ids = [
    await f.make("fixed"),
    await f.make("fixed"),
    await f.make("fixed"),
  ];
  f.at("10:55");
  for (const id of ids) await ok(await f.start(id));
  delete f.db.get("tests/" + ids[0]).fields.duration;
  f.db.get("tests/" + ids[1]).fields.scheduleBoundary = {
    mapValue: { fields: {} },
  };
  f.at("11:01");
  await tick();
  for (const id of ids.slice(0, 2)) {
    assert.equal(data(f, id).needsGradeReview.booleanValue, true);
    assert.equal(data(f, id).score, undefined);
  }
  assert.equal(data(f, ids[2]).score.integerValue, "0");
});

test("review retries back off, report reads do not postpone them and a repair grades immediately", async (t) => {
  const { f, id } = await start(t);
  const order = data(f, id).order;
  delete data(f, id).order;
  let at = 1;
  for (const delay of [1, 5, 15, 60, 60]) {
    f.at("11:00", at * minute);
    await tick();
    const doc = f.db.get(path(id));
    at += delay;
    assert.equal(
      Date.parse(doc.fields.nextGradeAt.timestampValue),
      Date.parse(iso("11:00")) + at * minute,
    );
    f.at("11:00", at * minute - 1);
    await tick();
    const report = await f.review(id);
    assert.equal(report.manual.ungraded, 1);
    assert.equal(f.db.get(path(id)).updateTime, doc.updateTime);
  }
  data(f, id).order = order;
  const report = await f.review(id);
  assert.equal(report.manual.graded, 1);
  const sheet = data(f, id);
  assert.equal(sheet.score.integerValue, "1");
  for (const key of ["needsGradeReview", "gradeRetry", "nextGradeAt"])
    assert.equal(sheet[key], undefined);
});

test("a shortened window can use three pages in a single tick", async (t) => {
  const { f, id } = await start(t);
  const students = copyStudents(f, id, 305);
  await tick();
  f.at("10:56");
  await ok(await f.edit(id, "10:57"));
  f.at("10:58");
  await tick();
  assert.equal(students.filter((get) => get().score).length, 300);
  f.at("10:59");
  await tick();
  assert.ok(
    students.every((get) => get().submittedAt.timestampValue === iso("10:57")),
  );
});

test("a wave of 1000 logs queue depth and oldest delay without loading every sheet", async (t) => {
  const { f, id } = await start(t);
  await tick();
  const students = copyStudents(f, id, 1000);
  const log = queueLog(t);
  for (let i = 1; i <= 4; i++) {
    f.at("11:00", i * minute);
    await tick();
    assert.equal(log().ready, 1000 - (i - 1) * 300);
    assert.equal(log().oldestReadyMs, i * minute - 5000);
    assert.equal(log().graded, i === 4 ? 100 : 300);
    assert.ok(!JSON.stringify(log()).includes(id));
  }
  assert.ok(students.every((get) => get().score?.integerValue === "1"));
});
