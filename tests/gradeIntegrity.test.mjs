import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, req } from "./quiz.mjs";

const { runGrading } = await import("../worker/grading.ts");
const { studentAnswers } = await import("../worker/studentAnswers.ts");
const { studentAnalysis } = await import("../worker/studentAnalysis.ts");
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const { handleKey } = await import("../worker/answerKey.ts");
const { handleResults } = await import("../worker/results.ts");

const str = (stringValue) => ({ stringValue });

async function fixture(t, mode = "instant") {
  const f = await setup(t, mode, "best", "full");
  const id = await f.make("fixed");
  f.at("10:50");
  const started = await ok(await f.start(id));
  const q = started.questions[0].id;
  await ok(await f.answer(id));
  const sheet = (uid = "a") => f.db.get("attempts/" + id + "_" + uid)?.fields;
  const key = f.db.get("testKeys/" + id).fields;
  const order = sheet().order.arrayValue.values[0].mapValue.fields;
  const request = (query) =>
    req(id, undefined, "GET", query, started.attemptId);
  const open = async () => {
    const review = await f.review(id);
    await ok(await openAnalysis(req(id, review.analysis), env, "owner"));
  };
  return {
    ...f,
    id,
    q,
    sheet,
    key,
    order,
    open,
    selected: sheet().answers.mapValue.fields[q].arrayValue.values,
    correct: key.answers.mapValue.fields[q].arrayValue.values,
    grade: () => f.start(id, "a", "&result=1"),
    details: () => studentAnswers(request("&studentId=a"), env, "owner"),
    history: () => attemptHistory(request(""), env, "student", "a"),
    reviewSheet: () =>
      attemptHistory(request("&studentId=a&detail=1"), env, "teacher", "owner"),
    analysis: () => studentAnalysis(request("&version=1"), env, "a"),
  };
}

for (const [problem, damage] of [
  ["missing answer map", (f) => delete f.sheet().answers],
  [
    "unreadable selection",
    (f) => (f.sheet().answers.mapValue.fields[f.q] = {}),
  ],
  [
    "unknown question",
    (f) => (f.sheet().answers.mapValue.fields.other = { arrayValue: {} }),
  ],
  ["duplicate selection", (f) => f.selected.push(str("b"))],
  ["unknown selection", (f) => (f.selected[0] = str("other"))],
  ["duplicate option", (f) => f.order.options.arrayValue.values.fill(str("b"))],
  [
    "option missing from the published question",
    (f) => {
      f.order.options.arrayValue.values.find(
        (v) => v.stringValue === "a",
      ).stringValue = "other";
    },
  ],
  ["changed question type", (f) => (f.order.type = str("multiple"))],
  [
    "legacy single choice with two answers",
    (f) => {
      delete f.order.type;
      f.correct.push(str("a"));
      f.selected.push(str("a"));
    },
  ],
  [
    "a revision without its saved answer",
    (f) => {
      f.sheet().answerRevisions = {
        mapValue: { fields: { [f.q]: str(crypto.randomUUID()) } },
      };
      delete f.sheet().answers.mapValue.fields[f.q];
    },
  ],
  [
    "a different published question",
    (f) => {
      f.db.get("tests/" + f.id).fields.questionIds.arrayValue.values[0] = str(
        crypto.randomUUID(),
      );
    },
  ],
  ["duplicate key", (f) => f.correct.push(str("b"))],
  ["unknown key", (f) => (f.correct[0] = str("other"))],
  [
    "extra key",
    (f) =>
      (f.key.answers.mapValue.fields.other = {
        arrayValue: { values: [str("a")] },
      }),
  ],
  [
    "multiple selections for single choice",
    (f) => {
      f.selected.push(str("a"));
      f.correct.push(str("a"));
    },
  ],
]) {
  test("no grade is written for " + problem, async (t) => {
    const f = await fixture(t);
    damage(f);
    assert.equal((await f.finish(f.id)).ok, false);
    assert.equal(f.sheet().score, undefined);
    assert.equal(f.sheet().status.stringValue, "active");
    f.at("11:01");
    t.mock.method(console, "warn", () => {});
    await runGrading(env);
    assert.equal(f.sheet().score, undefined);
    assert.ok(f.sheet().nextGradeAt);
    assert.equal(f.sheet().needsGradeReview.booleanValue, true);
  });
}

test("empty and unanswered choices are real zeroes, including legacy sheets", async (t) => {
  const f = await fixture(t);
  delete f.order.type;
  f.sheet().answers.mapValue.fields[f.q] = { arrayValue: {} };
  assert.equal((await ok(await f.finish(f.id))).score, 0);
  await ok(await f.start(f.id, "b"));
  assert.equal((await ok(await f.finish(f.id, "b"))).score, 0);
  assert.equal((await ok(await f.details()))[0].state, "blank");
});

test("review is idempotent and a repaired key clears the flag with the grade", async (t) => {
  const f = await fixture(t);
  const original = structuredClone(f.sheet());
  f.correct[0] = str("other");
  const first = await f.finish(f.id);
  assert.equal(first.status, 422);
  assert.equal((await first.json()).code, "GRADE_REVIEW");
  assert.deepEqual(f.sheet(), {
    ...original,
    needsGradeReview: { booleanValue: true },
  });
  const path = "attempts/" + f.id + "_a";
  const revision = f.db.get(path).updateTime;
  assert.equal((await f.finish(f.id)).status, 422);
  assert.equal(f.db.get(path).updateTime, revision);
  const row = async () => (await f.results(f.id)).find((r) => r.uid === "a");
  assert.equal((await row()).needsGradeReview, true);
  f.correct[0] = str("b");
  assert.equal((await ok(await f.finish(f.id))).score, 1);
  assert.equal(f.sheet().needsGradeReview, undefined);
  assert.equal(f.sheet().nextGradeAt, undefined);
  assert.equal((await row()).needsGradeReview, undefined);
  assert.equal((await ok(await f.grade())).score, 1);
});

test("a stale review write cannot overwrite a newer answer", async (t) => {
  const f = await fixture(t);
  f.selected[0] = str("other");
  const path = "attempts/" + f.id + "_a";
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      url.endsWith(":commit") &&
      !raced &&
      JSON.parse(init.body).writes.some(
        (w) => w.update?.fields?.needsGradeReview,
      )
    ) {
      raced = true;
      const latest = structuredClone(f.sheet());
      latest.answers.mapValue.fields[f.q].arrayValue.values = [str("b")];
      f.db.put(path, latest);
    }
    return send(url, init);
  });
  assert.equal((await f.finish(f.id)).status, 503);
  assert.ok(raced);
  assert.equal(f.sheet().needsGradeReview, undefined);
  assert.equal(f.sheet().score, undefined);
  assert.equal((await ok(await f.finish(f.id))).score, 1);
});

test("afterAll grades sound peers and waits for a damaged sheet to be repaired", async (t) => {
  const f = await fixture(t, "afterAll");
  await ok(await f.finish(f.id));
  for (const uid of ["b", "c"]) {
    await ok(await f.start(f.id, uid));
    await ok(await f.answer(f.id, uid));
  }
  const choice = () =>
    f.sheet("b").answers.mapValue.fields[f.q].arrayValue.values;
  choice()[0] = str("other");
  f.at("11:01");
  assert.equal((await ok(await f.grade())).score, null);
  assert.equal(f.sheet("b").score, undefined);
  assert.equal(f.sheet("b").needsGradeReview.booleanValue, true);
  assert.equal(f.sheet("c").score.integerValue, "1");
  assert.equal(f.db.get("resultReleases/" + f.id + "_1"), undefined);
  choice()[0] = str("b");
  assert.equal((await ok(await f.grade())).score, 1);
  assert.equal(f.sheet("b").score.integerValue, "1");
  assert.equal(f.sheet("b").needsGradeReview, undefined);
});

test("a scheduled batch reads the published snapshot once and retries only the damaged sheet", async (t) => {
  const f = await fixture(t, "manual");
  for (const uid of ["b", "c"]) await ok(await f.start(f.id, uid));
  f.selected[0] = str("other");
  const send = globalThis.fetch;
  let snapshots = 0;
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":batchGet"))
      snapshots += JSON.parse(init.body).documents.filter((d) =>
        d.endsWith("/testContent/" + f.id),
      ).length;
    return send(url, init);
  });
  f.at("11:01");
  await runGrading(env);
  assert.equal(snapshots, 1);
  assert.equal(f.sheet().score, undefined);
  assert.equal(f.sheet("b").score.integerValue, "0");
  assert.equal(f.sheet("c").score.integerValue, "0");
  const pending = await f.review(f.id);
  assert.equal(pending.canPublish, false);
  assert.equal(pending.manual.ungraded, 1);
  assert.equal(
    pending.students.find((r) => r.uid === "a").needsGradeReview,
    true,
  );
  const other = structuredClone(f.db.get("attempts/" + f.id + "_b"));
  f.sheet().answers.mapValue.fields[f.q].arrayValue.values[0] = str("b");
  f.at("11:02");
  await runGrading(env);
  assert.deepEqual(f.db.get("attempts/" + f.id + "_b"), other);
  assert.equal(f.sheet().score.integerValue, "1");
  assert.equal(f.sheet().needsGradeReview, undefined);
  assert.equal((await f.review(f.id)).canPublish, true);
});

for (const mode of ["manual", "afterAll"]) {
  test(
    mode +
      " checks the actual key before a new release and keeps valid published scores",
    async (t) => {
      const f = await fixture(t, mode);
      await ok(await f.finish(f.id));
      f.at("11:01");
      const revision = (await f.review(f.id)).manual?.revision;
      f.correct[0] = str("unknown");
      if (mode === "manual") {
        assert.equal((await f.release(f.id, revision)).status, 409);
        assert.equal((await f.review(f.id)).canPublish, false);
      }
      assert.equal((await ok(await f.grade())).score, null);
      assert.equal((await ok(await f.history())).items[0].score, null);
      assert.equal(f.db.get("resultReleases/" + f.id + "_1"), undefined);
      f.correct[0] = str("b");
      if (mode === "manual") await ok(await f.release(f.id));
      assert.equal((await ok(await f.grade())).score, 1);
      const analysis = (await f.review(f.id)).analysis;
      assert.ok(analysis.revision);
      f.correct[0] = str("unknown");
      assert.equal(
        (await openAnalysis(req(f.id, analysis), env, "owner")).status,
        409,
      );
      assert.equal((await ok(await f.grade())).score, 1);
      assert.equal((await ok(await f.history())).items[0].score, 1);
      assert.equal((await f.details()).status, 409);
    },
  );
}

test("a different active key set invalidates a manual confirmation", async (t) => {
  const f = await fixture(t, "manual");
  await ok(await f.finish(f.id));
  f.at("11:01");
  const { revision } = (await f.review(f.id)).manual;
  assert.ok(revision);
  f.key.gradeSet = str("another");
  assert.equal((await f.review(f.id)).canPublish, false);
  assert.equal((await f.release(f.id, revision)).status, 409);
  assert.equal((await ok(await f.grade())).score, null);
  delete f.key.gradeSet;
  await ok(await f.release(f.id));
  assert.equal((await ok(await f.grade())).score, 1);
});

for (const field of ["studentId", "testId", "teacherId"]) {
  test(
    "a mismatched " + field + " cannot move a grade to a different pupil",
    async (t) => {
      const f = await fixture(t);
      await ok(await f.finish(f.id));
      f.sheet()[field] = str(field === "studentId" ? "b" : crypto.randomUUID());
      assert.equal((await f.grade()).ok, false);
      assert.equal((await f.history()).ok, false);
      assert.equal((await f.details()).ok, false);
      assert.equal((await f.reviewSheet()).ok, false);
      const rows = await f.results(f.id);
      assert.ok(rows.every((r) => r.score === null && !r.finalResult));
      assert.equal((await f.retake(f.id, "a")).ok, false);
    },
  );
}

test("the teacher can still revoke the exact unused permission on a mismatched sheet", async (t) => {
  const f = await fixture(t);
  await ok(await f.finish(f.id));
  await ok(await f.retake(f.id, "a"));
  f.sheet().studentId = str("b");
  const original = structuredClone(f.sheet());
  const row = (await f.results(f.id)).find((r) => r.uid === "a");
  assert.equal(row.state, "ungraded");
  assert.equal(row.attemptId, undefined);
  assert.equal(row.canGrant, undefined);
  const revoke = (permissionId) =>
    handleResults(
      req(
        f.id,
        {
          action: "revoke",
          permissionId,
          reason: "Stop this retake",
        },
        "POST",
        "&studentId=a",
        row.attemptId ?? "none",
      ),
      env,
      "owner",
    );
  assert.equal((await revoke("outdated")).status, 412);
  await ok(await revoke(row.permission.permissionId));
  assert.equal(
    f.db.get("permissions/" + f.id + "_a").fields.status.stringValue,
    "revoked",
  );
  assert.deepEqual(f.sheet(), original);
  assert.equal((await f.retake(f.id, "a")).status, 409);
});

test("one stale grade keeps manual release closed without hiding a healthy peer", async (t) => {
  const f = await fixture(t, "manual");
  await ok(await f.finish(f.id));
  await ok(await f.start(f.id, "b"));
  await ok(await f.finish(f.id, "b"));
  f.at("11:01");
  f.sheet("b").keyVersion.integerValue = "2";
  const report = await f.review(f.id);
  assert.equal(report.students.find((r) => r.uid === "a").score, 1);
  const stale = report.students.find((r) => r.uid === "b");
  assert.equal(stale.state, "ungraded");
  assert.equal(stale.score, null);
  assert.equal(report.canPublish, false);
  assert.equal(report.analysis.revision, null);
});

test("a wrong owner blocks publication and regrading while valid manual grades stay visible", async (t) => {
  const f = await fixture(t, "manual");
  await ok(await f.finish(f.id));
  f.at("11:01");
  await ok(await f.release(f.id));
  await ok(await f.retake(f.id, "b"));
  await ok(await f.start(f.id, "b"));
  await ok(await f.finish(f.id, "b"));
  const { revision } = (await f.review(f.id)).manual;
  f.sheet("b").studentId = str("c");
  const report = await f.review(f.id);
  assert.equal(report.canPublish, false);
  assert.equal(report.analysis.revision, null);
  assert.equal((await f.release(f.id, revision)).status, 409);
  assert.equal((await ok(await f.grade())).score, 1);
  const key = await ok(
    await handleKey(req(f.id, undefined, "GET"), env, "owner"),
  );
  const preview = await handleKey(
    req(f.id, {
      action: "preview",
      revision: key.revision,
      questionId: f.q,
      correct: ["a"],
      reason: "Correction",
    }),
    env,
    "owner",
  );
  assert.equal(preview.status, 409);
});

for (const [problem, damage] of [
  ["grade outside range", (f) => (f.sheet().score.integerValue = "2")],
  ["invalid integer", (f) => (f.sheet().score.integerValue = " ")],
  ["incorrect total", (f) => (f.sheet().total.integerValue = "2")],
  ["score disagrees with answers", (f) => (f.sheet().score.integerValue = "0")],
  ["unrelated key set", (f) => (f.key.gradeSet = str("other"))],
  ["duplicate key option", (f) => f.correct.push(str("b"))],
]) {
  test("teacher and student comparisons agree on " + problem, async (t) => {
    const f = await fixture(t);
    await ok(await f.finish(f.id));
    f.at("11:01");
    await f.open();
    damage(f);
    assert.equal((await f.details()).status, 409);
    assert.equal((await ok(await f.reviewSheet())).answers, null);
    assert.equal((await f.analysis()).ok, false);
  });
}
