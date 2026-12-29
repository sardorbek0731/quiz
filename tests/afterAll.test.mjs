import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, req } from "./quiz.mjs";
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { runGrading } = await import("../worker/grading.ts");
const { handleResults } = await import("../worker/results.ts");
const { openAnalysis } = await import("../worker/analysisRelease.ts");

test("history short-circuits on a live peer without accessing grade pages or the answer key", async (t) => {
  const f = await prepare(t);
  f.at("10:55");
  await ok(await f.retake(f.id, "a"));
  await ok(await f.start(f.id, "a"));
  await f.submit("b");
  f.at("11:00");
  const send = globalThis.fetch;
  const queries = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (
      url.endsWith(":runAggregationQuery") ||
      body.documents?.some((d) => d.includes("/testKeys/"))
    )
      queries.push("unexpected");
    if (body.structuredQuery?.from[0].collectionId === "attempts")
      queries.push(body.structuredQuery.limit);
    return send(url, init);
  });
  assert.equal((await f.history("b")).items[0].score, null);
  assert.deepEqual(queries, [1]);
  assert.equal(f.record(), undefined);
});

test("a missing compound index needs a complete independent check at the same snapshot", async (t) => {
  const f = await prepare(t);
  await f.submit("b");
  f.at("11:00");
  const send = globalThis.fetch;
  const snapshots = [];
  const fallback = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const q = body.structuredAggregationQuery?.structuredQuery;
    if (q?.where.compositeFilter) {
      snapshots.push(body.transaction ?? body.readTime);
      return Response.json(
        {
          error: {
            status: "FAILED_PRECONDITION",
            message: "The query requires an index.",
          },
        },
        { status: 400 },
      );
    }
    if (
      body.structuredQuery?.orderBy &&
      body.structuredQuery?.from[0].collectionId === "attempts"
    )
      fallback.push(body.transaction ?? body.readTime);
    return send(url, init);
  });
  delete f.fields("b").score;
  assert.equal((await f.history()).items[0].score, null);
  assert.equal((await f.view()).score, null);
  assert.equal(f.record(), undefined);
  f.fields("b").score = { integerValue: "0" };
  assert.equal((await f.view()).score, 1);
  assert.equal(snapshots.length, 3);
  assert.deepEqual(fallback, snapshots);
});

async function prepare(t, mode = "afterAll") {
  const f = await setup(t, mode, "best", "full");
  const id = await f.make("fixed");
  const path = (uid) => "attempts/" + id + "_" + uid;
  const fields = (uid) => f.db.get(path(uid)).fields;
  const testFields = () => f.db.get("tests/" + id).fields;
  const record = (i = 1) => f.db.get("resultReleases/" + id + "_" + i);
  const view = (uid = "a") => f.start(id, uid, "&result=1").then(ok);
  const history = (uid = "a") =>
    attemptHistory(
      req(id, undefined, "GET", "", f.activeId(id, uid)),
      env,
      "student",
      uid,
    ).then(ok);
  const submit = async (uid = "a") => {
    await ok(await f.start(id, uid));
    await ok(await f.answer(id, uid));
    return ok(await f.finish(id, uid));
  };
  const hidden = async (uid = "a") => {
    const h = await history(uid);
    assert.equal(h.items[0].score, null, "history");
    assert.equal(h.finalResult, null, "history final");
    const student = await view(uid);
    assert.equal(student.score, null, "result");
    assert.equal(student.finalResult, null, "result final");
    assert.equal(student.analysis, undefined);
    const teacher = await f.review(id);
    const row = teacher.students.find((s) => s.uid === uid);
    assert.equal(row.released, false, "teacher");
    assert.equal(row.finalResult, null, "teacher final");
    assert.equal(teacher.analysis.revision, null);
  };
  f.at("10:40");
  await submit();
  return {
    ...f,
    id,
    fields,
    path,
    testFields,
    view,
    history,
    submit,
    record,
    hidden,
  };
}

test("a late start between the last batch check and commit invalidates both grading and release", async (t) => {
  const f = await prepare(t);
  await ok(await f.start(f.id, "b"));
  f.at("11:00", 5000);
  await ok(await f.retake(f.id, "c"));
  const send = globalThis.fetch;
  let entered = false;
  const intercept = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !entered &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) =>
        w.update?.name.endsWith("/resultReleases/" + f.id + "_1"),
      )
    ) {
      entered = true;
      assert.equal(f.fields("b").status.stringValue, "active");
      await ok(await f.start(f.id, "c"));
      assert.equal((await f.history()).items[0].score, null);
    }
    return send(url, init);
  });
  const during = await f.view();
  intercept.mock.restore();
  assert.ok(entered);
  assert.equal(during.score, null);
  assert.equal(f.fields("b").status.stringValue, "active");
  assert.equal(f.fields("c").status.stringValue, "active");
  assert.equal(f.record(), undefined);
  await f.hidden();
  assert.equal(f.fields("b").score.integerValue, "0");
  const last = await ok(await f.finish(f.id, "c"));
  assert.equal(last.score, 0);
  assert.equal((await f.view()).score, 1);
  assert.equal(f.record().fields.cause.stringValue, "afterAll");
  assert.equal(f.record(2), undefined);
});

function interruptKey(t, id, failure) {
  const send = globalThis.fetch;
  return t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      url.endsWith(":batchGet") &&
      JSON.parse(init.body).documents.some((name) =>
        name.endsWith("/testKeys/" + id),
      )
    )
      return failure();
    return send(url, init);
  });
}

const openReport = (f) =>
  handleResults(
    req(f.id, undefined, "POST", "&summary=1&confirmRelease=1"),
    env,
    "owner",
  ).then(ok);
const openHistory = (f, uid = "a") =>
  attemptHistory(
    req(f.id, undefined, "POST", "&confirmRelease=1", f.activeId(f.id, uid)),
    env,
    "student",
    uid,
  ).then(ok);

for (const first of ["history", "report", "analysis"]) {
  test(
    "first opening " +
      first +
      " preserves a verified round through a key outage",
    async (t) => {
      const f = await prepare(t);
      f.at("11:00");
      if (first === "history")
        assert.equal((await openHistory(f)).items[0].score, 1);
      if (first === "report")
        assert.equal(
          (await openReport(f)).students.find((s) => s.uid === "a").released,
          true,
        );
      if (first === "analysis")
        await ok(
          await openAnalysis(
            req(f.id, (await f.review(f.id)).analysis),
            env,
            "owner",
          ),
        );
      assert.equal(f.record().fields.cause.stringValue, "afterAll");
      const saved = structuredClone(f.record());
      const outage = interruptKey(t, f.id, () =>
        Response.json({}, { status: 503 }),
      );
      for (const history of [await f.history(), await openHistory(f)]) {
        assert.equal(history.items[0].state, "released");
        assert.equal(history.items[0].score, 1);
        assert.equal(history.finalResult.score, 1);
      }
      assert.equal(
        (await openReport(f)).students.find((s) => s.uid === "a").released,
        true,
      );
      assert.equal((await f.view()).score, 1);
      outage.mock.restore();
      await openReport(f);
      assert.deepEqual(f.record(), saved);
      assert.equal(f.record(2), undefined);
    },
  );
}

test("an unverified first round reports the interruption and stays private until recovery", async (t) => {
  const f = await prepare(t);
  f.at("11:00");
  const outage = interruptKey(t, f.id, () =>
    Response.json({}, { status: 503 }),
  );
  for (const history of [await f.history(), await openHistory(f)]) {
    assert.equal(history.items[0].state, "unavailable");
    assert.equal(history.items[0].score, null);
    assert.equal(history.finalUnavailable, true);
  }
  const row = (await openReport(f)).students.find((s) => s.uid === "a");
  assert.equal(row.score, 1);
  assert.equal(row.releaseUnavailable, true);
  assert.equal(row.finalResult, null);
  assert.equal(f.record(), undefined);
  outage.mock.restore();
  assert.equal((await openHistory(f)).items[0].score, 1);
  assert.ok(f.record());
});

test("opening history never submits peers and a stale or unauthorized request cannot publish", async (t) => {
  const f = await prepare(t);
  await ok(await f.start(f.id, "b"));
  f.at("11:00", 5000);
  assert.equal((await openHistory(f)).items[0].state, "pending");
  assert.equal(f.fields("b").status.stringValue, "active");
  assert.equal(f.record(), undefined);
  await runGrading(env);
  const stale = req(f.id, undefined, "POST", "&confirmRelease=1", "wrong");
  assert.equal((await attemptHistory(stale, env, "student", "a")).status, 412);
  assert.equal(
    (
      await handleResults(
        req(f.id, undefined, "POST", "&summary=1&confirmRelease=1"),
        env,
        "other",
      )
    ).status,
    404,
  );
  assert.equal(f.record(), undefined);
  const [history, report] = await Promise.all([openHistory(f), openReport(f)]);
  assert.equal(history.items[0].score, 1);
  assert.equal(report.students.find((s) => s.uid === "a").released, true);
  assert.ok(f.record());
  assert.equal(f.record(2), undefined);
});

test("opening a report or history never publishes a manual score", async (t) => {
  const f = await prepare(t, "manual");
  f.at("11:00");
  const report = await openReport(f);
  assert.equal(report.students.find((s) => s.uid === "a").released, false);
  assert.equal((await openHistory(f)).items[0].score, null);
  assert.equal(f.record(), undefined);
  await ok(await f.release(f.id, report.manual.revision));
  assert.equal((await openHistory(f)).items[0].score, 1);
  assert.equal(f.record().fields.cause.stringValue, "manual");
});

test("a failed journal write keeps a first view private and recoverable", async (t) => {
  const f = await prepare(t);
  f.at("11:00");
  const send = globalThis.fetch;
  const outage = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) return Response.json({}, { status: 503 });
    return send(url, init);
  });
  const history = await openHistory(f);
  assert.equal(history.items[0].state, "unavailable");
  assert.equal(history.items[0].score, null);
  assert.equal(
    (await openReport(f)).students.find((s) => s.uid === "a")
      .releaseUnavailable,
    true,
  );
  assert.equal(f.record(), undefined);
  outage.mock.restore();
  assert.equal(
    (await openReport(f)).students.find((s) => s.uid === "a").released,
    true,
  );
  assert.ok(f.record());
});

test("teacher results stay available during a key outage without publishing another round", async (t) => {
  const f = await prepare(t);
  f.at("11:00");
  assert.equal((await f.view()).score, 1);
  await ok(await f.edit(f.id, "12:00"));
  await f.submit("b");
  f.at("12:00");
  const preview = (await f.review(f.id)).analysis;
  assert.ok(preview.revision);
  const outage = interruptKey(t, f.id, () =>
    Response.json({}, { status: 503 }),
  );
  const review = await f.review(f.id);
  const a = review.students.find((s) => s.uid === "a");
  const b = review.students.find((s) => s.uid === "b");
  assert.equal(a.released, true);
  assert.equal(a.finalResult.score, 1);
  assert.equal(b.score, 1);
  assert.equal(b.released, false);
  assert.equal(b.finalResult, null);
  assert.equal(review.analysis.revision, null);
  assert.match(review.analysis.reason, /tekshirib bo‘lmadi/i);
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.view("b")).score, null);
  assert.equal((await f.history("b")).items[0].score, null);
  const blocked = await openAnalysis(req(f.id, preview), env, "owner");
  assert.equal(blocked.status, 503);
  assert.equal((await blocked.json()).error, review.analysis.reason);
  assert.equal(f.testFields().analysisOpenedAt, undefined);
  assert.equal(f.db.get("auditLog/analysis_" + f.id), undefined);
  assert.equal(f.record(2), undefined);
  outage.mock.restore();
  assert.equal((await f.view("b")).score, 1);
  assert.equal(f.record(2).fields.resultsRound.integerValue, "2");
  const fresh = (await f.review(f.id)).analysis;
  assert.ok(fresh.revision);
  await ok(await openAnalysis(req(f.id, fresh), env, "owner"));
});

test("the teacher summary defers expired attempts when the key is unreachable", async (t) => {
  const f = await prepare(t);
  await ok(await f.start(f.id, "b"));
  f.at("11:00", 5000);
  const summary = () =>
    handleResults(req(f.id, undefined, "GET", "&summary=1"), env, "owner").then(
      ok,
    );
  const outage = interruptKey(t, f.id, () => {
    throw new TypeError("offline");
  });
  const before = await summary();
  assert.equal(before.students.find((s) => s.uid === "b").state, "expired");
  assert.equal(f.fields("b").status.stringValue, "active");
  assert.equal(before.students.find((s) => s.uid === "a").released, false);
  assert.equal(f.record(), undefined);
  outage.mock.restore();
  const recovered = await summary();
  assert.equal(recovered.students.find((s) => s.uid === "b").score, 0);
  assert.equal(recovered.students.find((s) => s.uid === "a").released, true);
});

for (const mode of ["instant", "manual", "afterAll", "afterClose"])
  test(
    mode + " results survive a grading outage after the initial reads",
    async (t) => {
      const f = await prepare(t, mode);
      await ok(await f.start(f.id, "b"));
      await ok(await f.answer(f.id, "b"));
      const original = structuredClone(f.fields("b"));
      f.at("11:01");
      const send = globalThis.fetch;
      let interrupted = 0;
      const outage = t.mock.method(globalThis, "fetch", async (url, init) => {
        if (url.endsWith(":batchGet")) {
          const body = JSON.parse(init.body);
          if (
            body.newTransaction &&
            body.documents.some((d) => d.endsWith("/testKeys/" + f.id))
          ) {
            if (++interrupted === 1) return Response.json({}, { status: 503 });
            throw new TypeError("offline");
          }
        }
        return send(url, init);
      });
      for (const query of ["", "&summary=1"]) {
        const result = await ok(
          await handleResults(req(f.id, undefined, "GET", query), env, "owner"),
        );
        assert.equal(result.gradingDeferred, true);
        assert.equal(result.canPublish, false);
        assert.equal(result.analysis.revision, null);
        assert.equal(
          result.students.find((r) => r.uid === "a").released,
          mode === "instant" || mode === "afterClose",
        );
        const row = result.students.find((r) => r.uid === "b");
        assert.equal(row.state, "expired");
        assert.equal(row.score, null);
        assert.equal(row.finalResult, null);
        assert.deepEqual(f.fields("b"), original);
        assert.equal(f.record(), undefined);
      }
      assert.equal(interrupted, 2);
      outage.mock.restore();
      const fresh = await f.review(f.id);
      assert.ok(!fresh.gradingDeferred);
      assert.equal(fresh.students.find((r) => r.uid === "b").score, 1);
      assert.equal(fresh.canPublish, mode === "manual");
      assert.equal(f.fields("b").nextGradeAt, undefined);
    },
  );

test("a mismatched key blocks a new round even if every attempt is already submitted", async (t) => {
  const f = await prepare(t);
  const key = f.db.get("testKeys/" + f.id).fields;
  f.at("11:00");
  key.keyVersion.integerValue = "2";
  await f.hidden();
  assert.match((await f.review(f.id)).analysis.reason, /mos emas/);
  assert.equal(f.record(), undefined);
  key.keyVersion.integerValue = "1";
  key.gradeSet = { stringValue: "different" };
  await f.hidden();
  delete key.gradeSet;
  assert.equal((await f.view()).score, 1);
  key.keyVersion.integerValue = "2";
  assert.equal((await f.history()).items[0].score, 1);
  assert.equal((await f.view()).score, 1);
});

test("a stale grade after a partially completed batch blocks release without repeating completed work", async (t) => {
  const f = await prepare(t);
  await f.submit("b");
  const original = structuredClone(f.fields("b"));
  delete f.fields("b").score;
  await ok(await f.start(f.id, "c"));
  for (let i = 0; i < 100; i++) {
    const uid = "active" + i;
    f.db.put(f.path(uid), {
      ...f.fields("c"),
      studentId: { stringValue: uid },
      attemptId: { stringValue: crypto.randomUUID() },
    });
  }
  f.at("11:00", 5000);
  assert.equal((await f.view()).score, null);
  assert.equal(f.fields("c").score.integerValue, "0");
  assert.equal(f.fields("active99").score.integerValue, "0");
  assert.equal(f.record(), undefined);
  const revision = f.db.get(f.path("c")).updateTime;
  f.db.put(f.path("b"), original);
  assert.equal((await f.view()).score, 1);
  assert.equal(f.db.get(f.path("c")).updateTime, revision);
  assert.equal(f.testFields().resultsRound.integerValue, "1");
});

test("a departed student's unfinished or malformed grade still blocks afterAll", async (t) => {
  const f = await prepare(t);
  await f.submit("b");
  const g = f.testFields().groupId.stringValue;
  f.db.get("groups/" + g + "/members/b").fields.status.stringValue = "removed";
  delete f.fields("b").total;
  f.at("11:01");
  await f.hidden();
  f.fields("b").total = { integerValue: "1" };
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.start(f.id, "b", "&result=1")).status, 404);
});

test("teacher extension and retake roll back when verification cannot complete", async (t) => {
  const f = await prepare(t);
  f.at("11:01");
  await ok(await f.retake(f.id, "a"));
  const before = f.activeId(f.id);
  const send = globalThis.fetch;
  const fail = t.mock.method(globalThis, "fetch", async (url, init) =>
    url.endsWith(":runAggregationQuery")
      ? Response.json({}, { status: 503 })
      : send(url, init),
  );
  assert.equal((await f.edit(f.id, "12:00")).status, 503);
  assert.equal((await f.start(f.id)).status, 503);
  assert.equal(f.record(), undefined);
  assert.equal(f.activeId(f.id), before);
  assert.equal(f.db.get("attemptHistory/" + before), undefined);
  assert.equal(
    f.db.get("permissions/" + f.id + "_a").fields.status.stringValue,
    "available",
  );
  fail.mock.restore();
  assert.equal((await ok(await f.start(f.id))).previousResult.score, 1);
  assert.equal(f.record().fields.cause.stringValue, "entry");
});
test("a retake during release must not expose the superseded attempt after a fresh round is published", async (t) => {
  const f = await prepare(t);
  const old = f.activeId(f.id);
  await ok(await f.retake(f.id, "a"));
  await ok(await f.start(f.id, "b"));
  f.at("11:00", 5000);
  const send = globalThis.fetch;
  let changed = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !changed &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) =>
        w.update?.name.endsWith("/resultReleases/" + f.id + "_1"),
      )
    ) {
      changed = true;
      await ok(await f.start(f.id, "a"));
      const result = await ok(await f.finish(f.id, "a"));
      assert.equal(result.score, 0);
      assert.equal(
        f.db.get("attemptHistory/" + old).fields.releasedAtArchive.booleanValue,
        false,
      );
    }
    return send(url, init);
  });
  const stale = await f.view();
  assert.ok(changed);
  assert.equal(stale.score, null);
  assert.equal(stale.finalResult, null);
  assert.equal((await f.view()).score, 0);
  assert.equal((await f.history()).items[1].score, null);
  assert.equal(f.record(2), undefined);
});

test("the last grade waits for the active key in both scheduled and on-demand grading", async (t) => {
  const f = await prepare(t);
  await ok(await f.start(f.id, "b"));
  await ok(await f.answer(f.id, "b"));
  f.at("11:00", 5000);
  const key = f.db.get("testKeys/" + f.id).fields;
  key.keyVersion.integerValue = "2";
  t.mock.method(console, "warn", () => {});
  await runGrading(env);
  assert.equal(f.fields("b").status.stringValue, "active");
  assert.equal((await f.view()).score, null);
  assert.equal(f.record(), undefined);
  key.keyVersion.integerValue = "1";
  assert.equal((await f.view()).score, 1);
  assert.equal(f.fields("b").score.integerValue, "1");
  assert.equal(f.record().fields.keyVersion.integerValue, "1");
});

test("active staged grades replace earlier scores, pending corrections do not count", async (t) => {
  const f = await prepare(t);
  await f.submit("b");
  f.at("11:00");
  const test = f.testFields();
  test.keyVersion = { integerValue: "2" };
  test.gradeSet = { stringValue: "active" };
  const key = f.db.get("testKeys/" + f.id).fields;
  key.keyVersion = test.keyVersion;
  key.gradeSet = test.gradeSet;
  const next = (set, score) => ({
    mapValue: {
      fields: {
        score: { integerValue: String(score) },
        keyVersion: { integerValue: "2" },
        gradeSet: { stringValue: set },
      },
    },
  });
  f.fields("a").stagedGrade = next("active", 0);
  f.fields("b").stagedGrade = next("not-active", 0);
  await f.hidden();
  f.fields("b").keyVersion = { integerValue: "2" };
  f.fields("b").stagedGrade = next("active", 2);
  await f.hidden();
  f.fields("b").stagedGrade = next("not-active", 2);
  assert.equal((await f.history()).items[0].score, 0);
  assert.equal((await f.view()).score, 0);
  assert.equal((await f.view("b")).score, 1);
  assert.equal(f.record().fields.keyVersion.integerValue, "2");
});

test("an overlapping staged and direct grade cannot mask a missing grade on another attempt", async (t) => {
  const f = await prepare(t);
  await f.submit("b");
  f.at("11:00");
  f.testFields().gradeSet = { stringValue: "same" };
  f.db.get("testKeys/" + f.id).fields.gradeSet = f.testFields().gradeSet;
  f.fields("a").stagedGrade = {
    mapValue: {
      fields: {
        gradeSet: { stringValue: "same" },
        score: { integerValue: "1" },
        keyVersion: { integerValue: "1" },
      },
    },
  };
  delete f.fields("b").score;
  await f.hidden();
  assert.equal(f.record(), undefined);
});

for (const failure of ["offline", "truncated", "noCount", "duplicate"]) {
  test(
    "a " +
      failure +
      " readiness response cannot publish, and recovery uses the original submission",
    async (t) => {
      const f = await prepare(t);
      await f.submit("b");
      f.at("11:00");
      const original = f.activeId(f.id);
      const send = globalThis.fetch;
      const broken = t.mock.method(globalThis, "fetch", async (url, init) => {
        if (url.endsWith(":runAggregationQuery")) {
          if (failure === "offline") return Response.json({}, { status: 503 });
          if (failure === "truncated") return new Response("[");
          if (failure === "noCount")
            return Response.json([{ readTime: "2032-10-05T11:00:00Z" }]);
          const rows = await (await send(url, init)).json();
          return Response.json([...rows, ...rows]);
        }
        return send(url, init);
      });
      const pending = await f.view();
      assert.equal(pending.score, null);
      assert.equal(pending.waitingFor, "retry");
      assert.equal((await f.history()).items[0].score, null);
      assert.equal(f.testFields().resultsRound, undefined);
      assert.equal(f.record(), undefined);
      broken.mock.restore();
      assert.equal((await f.view()).score, 1);
      assert.equal(f.activeId(f.id), original);
      assert.equal(f.record(2), undefined);
    },
  );
}

test("one thousand grades stay in Firestore, owners are read once only when all scores are ready", async (t) => {
  const f = await prepare(t);
  const test = f.testFields();
  const ids = test.questionIds.arrayValue.values;
  const questions = f.db.get("testContent/" + f.id).fields.questions.arrayValue
    .values;
  const keys = f.db.get("testKeys/" + f.id).fields.answers.mapValue.fields;
  const first = questions[0].mapValue.fields;
  for (let i = 1; i < 100; i++) {
    const id = { stringValue: crypto.randomUUID() };
    ids.push(id);
    questions.push({ mapValue: { fields: { ...first, id } } });
    keys[id.stringValue] = keys[first.id.stringValue];
  }
  f.fields("a").total.integerValue = "100";
  for (let i = 1; i < 1000; i++) {
    const uid = "s" + i;
    f.db.put(f.path(uid), {
      ...f.fields("a"),
      attemptId: { stringValue: crypto.randomUUID() },
      studentId: { stringValue: uid },
      score: { integerValue: String(i % 101) },
    });
  }
  const order = f.fields("a").order;
  const template = order.arrayValue.values[0].mapValue.fields;
  order.arrayValue.values = ids.map((id) => ({
    mapValue: { fields: { ...template, id } },
  }));
  // Each peer has the same question set and the first N answers correct.
  for (let i = 1; i < 1000; i++) {
    const sheet = f.fields("s" + i);
    sheet.order = order;
    sheet.answers = {
      mapValue: {
        fields: Object.fromEntries(
          ids
            .slice(0, i === 999 ? 100 : i % 101)
            .map(({ stringValue: id }) => [id, keys[id]]),
        ),
      },
    };
  }
  f.at("11:00");
  const send = globalThis.fetch;
  let counts = 0;
  const ownership = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const response = await send(url, init);
    if (url.endsWith(":runAggregationQuery")) counts++;
    if (body.structuredQuery?.from[0].collectionId === "attempts") {
      const rows = await response.clone().json();
      const docs = rows.filter((r) => r.document);
      if (docs.length)
        ownership.push({
          query: body.structuredQuery,
          transaction: body.transaction,
          docs,
        });
    }
    return response;
  });
  delete f.fields("s999").score;
  assert.equal((await f.view()).score, null);
  assert.equal(f.record(), undefined);
  assert.equal(ownership.length, 0);
  f.fields("s999").score = { integerValue: "100" };
  const before = counts;
  assert.equal((await f.view()).score, 1);
  assert.ok(counts > before && counts - before <= 9);
  const saved = counts;
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.history()).items[0].score, 1);
  assert.equal(counts, saved);
  assert.equal(ownership.length, 10);
  assert.ok(ownership[0].transaction);
  const names = new Set();
  for (const { query, transaction, docs } of ownership) {
    assert.equal(transaction, ownership[0].transaction);
    assert.equal(query.limit, 100);
    assert.deepEqual(query.select.fields.map((f) => f.fieldPath).sort(), [
      "attemptId",
      "gradedAt",
      "resultsRound",
      "startedAt",
      "studentId",
      "teacherId",
      "testId",
    ]);
    for (const { document } of docs) names.add(document.name);
  }
  assert.equal(names.size, 1000);
});

test("legacy version-one sheets use narrow pages, incomplete pages keep the round closed", async (t) => {
  const f = await prepare(t);
  delete f.fields("a").keyVersion;
  for (let i = 1; i <= 205; i++) {
    const uid = "old" + String(i).padStart(3, "0");
    f.db.put(f.path(uid), {
      ...f.fields("a"),
      studentId: { stringValue: uid },
      attemptId: { stringValue: crypto.randomUUID() },
    });
  }
  f.at("11:00");
  const send = globalThis.fetch;
  let pages = 0;
  let truncated = true;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body),
      q = body.structuredQuery;
    if (q?.from[0].collectionId === "attempts" && q.orderBy) {
      pages++;
      assert.ok(q.limit <= 100);
      assert.ok(
        q.select.fields.every(
          (c) => !["answers", "order", "answerRevisions"].includes(c.fieldPath),
        ),
      );
      if (truncated && q.startAt) return Response.json([]);
    }
    return send(url, init);
  });
  assert.equal((await f.view()).score, null);
  assert.equal(pages, 2);
  truncated = false;
  delete f.fields("old205").score;
  assert.equal((await f.history()).items[0].score, null);
  assert.equal((await f.view()).score, null);
  f.fields("old205").score = { integerValue: "0" };
  assert.equal((await f.view()).score, 1);
  assert.equal(f.record().fields.resultsRound.integerValue, "1");
});

for (const [label, damage] of [
  ["score missing", (d) => delete d.score],
  ["negative score", (d) => (d.score.integerValue = "-1")],
  ["score greater than total", (d) => (d.score.integerValue = "2")],
  ["fractional score", (d) => (d.score.integerValue = "0.5")],
  ["missing total", (d) => delete d.total],
  ["unexpected question count", (d) => (d.total.integerValue = "2")],
  ["invalid status", (d) => (d.status.stringValue = "unknown")],
  ["different key version", (d) => (d.keyVersion.integerValue = "2")],
]) {
  test(
    "afterAll blocks every new result for " + label + " and recovers on repair",
    async (t) => {
      const f = await prepare(t);
      await f.submit("b");
      const original = structuredClone(f.fields("b"));
      damage(f.fields("b"));
      f.at("11:00");
      await f.hidden();
      assert.equal(f.record(), undefined);
      assert.equal(f.testFields().resultsRound, undefined);
      f.db.put(f.path("b"), original);
      assert.equal((await f.history()).items[0].score, 1);
      assert.equal((await f.view()).score, 1);
      assert.equal((await f.view("b")).score, 1);
      assert.equal(f.testFields().resultsRound.integerValue, "1");
    },
  );
}
for (const [issue, damage] of [
  [
    "different student",
    (s) => {
      s.studentId.stringValue = "c";
    },
  ],
  [
    "different teacher",
    (s) => {
      s.teacherId.stringValue = "elsewhere";
    },
  ],
  [
    "missing student",
    (s) => {
      delete s.studentId;
    },
  ],
  [
    "unidentifiable attempt",
    (s) => {
      delete s.attemptId;
      delete s.startedAt;
    },
  ],
  [
    "misplaced legacy grade",
    (s) => {
      delete s.keyVersion;
      delete s.teacherId;
      s.studentId.stringValue = "c";
    },
  ],
]) {
  test(
    "afterAll verifies ownership before the first release: " + issue,
    async (t) => {
      const f = await prepare(t);
      await f.submit("b");
      const original = structuredClone(f.fields("b"));
      damage(f.fields("b"));
      f.at("11:01");
      const report = await openReport(f);
      assert.equal(report.students.find((s) => s.uid === "a").released, false);
      assert.equal(report.analysis.revision, null);
      assert.equal((await openHistory(f)).items[0].score, null);
      await f.hidden();
      assert.equal(f.record(), undefined);
      assert.equal(f.testFields().resultsRound, undefined);
      f.db.put(f.path("b"), original);
      assert.equal((await f.view()).score, 1);
      assert.equal((await f.history("b")).items[0].score, 1);
      assert.equal(f.testFields().resultsRound.integerValue, "1");
    },
  );
}

for (const interruption of ["count", "owners", "short"]) {
  test(
    "afterAll never releases with an incomplete ownership check: " +
      interruption,
    async (t) => {
      const f = await prepare(t);
      await f.submit("b");
      f.at("11:00");
      const send = globalThis.fetch;
      const hook = t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body);
        const response = await send(url, init);
        const q = body.structuredQuery;
        if (
          interruption === "count"
            ? url.endsWith(":runAggregationQuery")
            : q?.from[0].collectionId === "attempts" && q.orderBy
        ) {
          const rows = await response.json();
          return Response.json(
            interruption === "short"
              ? rows.slice(0, 1)
              : [...rows, { error: { status: "UNAVAILABLE" } }],
          );
        }
        return response;
      });
      assert.equal((await f.view()).score, null);
      assert.equal((await f.history()).items[0].score, null);
      assert.equal(f.record(), undefined);
      hook.mock.restore();
      assert.equal((await f.view()).score, 1);
      assert.equal(f.testFields().resultsRound.integerValue, "1");
    },
  );
}

test("a wrong owner on a later page blocks the next round without hiding an earlier one", async (t) => {
  const f = await prepare(t);
  f.at("11:00");
  assert.equal((await f.view()).score, 1);
  const journal = structuredClone(f.record());
  await ok(await f.edit(f.id, "12:00"));
  await f.submit("b");
  for (let i = 0; i < 105; i++) {
    const uid = "z" + String(i).padStart(3, "0");
    f.db.put(f.path(uid), {
      ...f.fields("b"),
      studentId: { stringValue: uid },
      attemptId: { stringValue: crypto.randomUUID() },
    });
  }
  f.fields("z104").studentId.stringValue = "z103";
  f.at("12:01");
  await f.hidden("b");
  assert.equal((await f.view()).score, 1);
  assert.deepEqual(f.record(), journal);
  assert.equal(f.record(2), undefined);
  f.fields("z104").studentId.stringValue = "z104";
  assert.equal((await f.view("b")).score, 1);
  assert.equal(f.testFields().resultsRound.integerValue, "2");
});

test("opening history checks owners once, inside the release transaction only", async (t) => {
  const f = await prepare(t);
  await f.submit("b");
  delete f.fields("b").teacherId;
  delete f.fields("b").attemptId;
  f.at("11:01");
  const checks = [];
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const q = body.structuredQuery;
    if (q?.from[0].collectionId === "attempts" && q.orderBy)
      checks.push(body.transaction);
    return send(url, init);
  });
  assert.equal((await openHistory(f)).items[0].score, 1);
  assert.equal((await openHistory(f)).items[0].score, 1);
  assert.equal(checks.length, 1);
  assert.ok(checks[0]);
  assert.equal(f.record(2), undefined);
});

test("the requester cannot release its own invalid score", async (t) => {
  const f = await prepare(t);
  f.fields("a").score.integerValue = "3";
  f.at("11:00");
  assert.equal((await f.start(f.id, "a", "&result=1")).status, 503);
  assert.equal(f.record(), undefined);
});
for (const action of ["reopen", "retake", "makeup"]) {
  test(
    "a damaged peer grade cannot release a group via " + action,
    async (t) => {
      const f = await prepare(t);
      await f.submit("b");
      delete f.fields("b").score;
      f.at("11:01");
      if (action === "reopen") await ok(await f.edit(f.id, "12:00"));
      else {
        const who = action === "retake" ? "a" : "c";
        const old = f.activeId(f.id, who);
        await ok(await f.retake(f.id, who));
        const started = await ok(await f.start(f.id, who));
        assert.equal(started.previousResult, undefined);
        if (old)
          assert.equal(
            f.db.get("attemptHistory/" + old).fields.releasedAtArchive
              .booleanValue,
            false,
          );
      }
      assert.equal(f.record(), undefined);
      assert.equal(f.testFields().resultsRound, undefined);
      assert.equal((await f.history()).finalResult, null);
    },
  );
}
test("release before a late start is permanent, a damaged later grade only blocks the next round", async (t) => {
  const f = await prepare(t);
  f.at("11:00");
  await ok(await f.retake(f.id, "c"));
  assert.equal((await f.view()).score, 1);
  const before = structuredClone(f.record());
  await ok(await f.start(f.id, "c"));
  await ok(await f.edit(f.id, "12:00"));
  await ok(await f.finish(f.id, "c"));
  await f.submit("b");
  delete f.fields("c").score;
  f.at("12:00");
  await f.hidden("b");
  assert.equal((await f.history()).items[0].score, 1);
  assert.equal((await f.view()).score, 1);
  assert.deepEqual(f.record(), before);
  assert.equal(f.record(2), undefined);
});
