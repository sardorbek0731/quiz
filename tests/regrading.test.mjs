import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { ok, setup, req } from "./quiz.mjs";
const { handleKey } = await import("../worker/answerKey.ts");
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const { studentAnswers } = await import("../worker/studentAnswers.ts");
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { saveAnswer, startAttempt } = await import("../worker/attempts.ts");
const { default: worker } = await import("../worker/index.ts");
const tick = () =>
  worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, env);
const reason = "Savol kalitini tekshirib, xatoni tuzatdik.";
const { recordResultView } = await import("../worker/resultViews.ts");
const { scoreTimeline } = await import("../src/shared/scoreTimeline.ts");

async function publicEvents(f) {
  const id = f.activeId(f.id);
  const read = (query) =>
    attemptHistory(req(f.id, undefined, "GET", query, id), env, "student", "a");
  const page = await ok(await read(""));
  return read("&events=1&revision=" + encodeURIComponent(page.revision));
}
function acknowledge(f, version, kind = "result") {
  const resultId = f.activeId(f.id);
  return recordResultView(
    req(f.id, { kind, resultId, version }, "POST", "", resultId),
    env,
    "a",
  );
}
test("public changes survive repeated regrades, version races and stale acknowledgements", async (t) => {
  const f = await prepare(t);
  await ok(await acknowledge(f, 1));
  const job = await f.preview();
  await ok(await f.confirm(job));
  await ok(await f.advance(job));
  assert.equal((await f.list())[0].notices, undefined);
  assert.deepEqual((await ok(await publicEvents(f))).items[0].changes, []);
  f.at("11:03");
  await f.complete(await ok(await f.advance(job)));
  assert.equal((await acknowledge(f, 1)).status, 412);
  assert.deepEqual((await f.list())[0].notices, ["grade"]);
  await ok(await acknowledge(f, 2));
  assert.equal((await f.list())[0].notices, undefined);
  f.at("11:18");
  await f.run(
    await f.preview({ revision: (await f.read()).revision, correct: ["b"] }),
  );
  const history = await ok(await publicEvents(f));
  assert.doesNotMatch(
    JSON.stringify(history),
    /reason|jobId|auditLog|teacherId|correct|studentId|tuzatdik|answers|keyVersion/,
  );
  assert.equal(history.items[0].score, 1);
  assert.deepEqual(
    history.items[0].changes.map((c) => [
      c.version,
      c.before,
      c.after,
      c.at.slice(11, 16),
    ]),
    [
      [2, 1, 0, "11:03"],
      [3, 0, 1, "11:18"],
    ],
  );
  assert.deepEqual((await f.list())[0].notices, ["grade"]);
  assert.equal((await acknowledge(f, 2)).status, 412);
  const saved = (await f.read()).history.find((r) => r.version === 2);
  assert.notEqual(saved.at, saved.finishedAt);
  await ok(await acknowledge(f, 3));
  assert.equal((await f.list())[0].notices, undefined);
  assert.deepEqual((await ok(await publicEvents(f))).items, history.items);
});

test("a correction before manual publication never leaks the first grade or triggers a changed-grade notice", async (t) => {
  const f = await prepare(t, "manual");
  await f.run(await f.preview());
  assert.deepEqual((await ok(await publicEvents(f))).items, []);
  assert.equal((await f.list())[0].notices, undefined);
  await ok(await f.release(f.id));
  assert.deepEqual((await f.list())[0].notices, ["result"]);
  const [row] = (await ok(await publicEvents(f))).items;
  assert.equal(row.score, 0);
  assert.deepEqual(row.changes, []);
  assert.equal(row.version, 2);
});

test("a changed archived grade is signalled independently even under latest and survives a result-only view", async (t) => {
  const f = await prepare(t, "instant", true, "latest");
  await ok(await f.retake(f.id, "a"));
  await f.answer("a", null);
  await ok(await acknowledge(f, 1));
  await f.run(await f.preview());
  const history = await ok(await publicEvents(f));
  const timeline = scoreTimeline(
    history.items,
    "latest",
    (await f.view()).finalResult,
  );
  assert.ok(timeline.known);
  const last = timeline.events.at(-1);
  assert.deepEqual(last.before, last.after);
  assert.deepEqual(
    last.changes.map((c) => c.number),
    [1],
  );
  assert.deepEqual((await f.list())[0].notices, ["history"]);
  await ok(await acknowledge(f, 2));
  assert.deepEqual((await f.list())[0].notices, ["history"]);
  await ok(await acknowledge(f, 2, "history"));
  assert.equal((await f.list())[0].notices, undefined);
});

test("one activation changes the winning attempt atomically even if the winning score is the same", async (t) => {
  const f = await prepare(t, "instant", true, "best");
  await ok(await f.retake(f.id, "a"));
  await f.answer("a", "a");
  await ok(await acknowledge(f, 1));
  await f.run(await f.preview());
  const { items } = await ok(await publicEvents(f));
  const timeline = scoreTimeline(items, "best", (await f.view()).finalResult);
  assert.ok(timeline.known);
  assert.equal(timeline.events.length, 3);
  const last = timeline.events.at(-1);
  assert.equal(last.changes.length, 2);
  assert.deepEqual(
    [
      last.before.number,
      last.before.score,
      last.after.number,
      last.after.score,
    ],
    [1, 1, 2, 1],
  );
  assert.deepEqual((await f.list())[0].notices, ["grade", "history", "source"]);
  await ok(await acknowledge(f, 2));
  assert.deepEqual((await f.list())[0].notices, ["history"]);
  await ok(await acknowledge(f, 2, "history"));
  assert.equal((await f.list())[0].notices, undefined);
  assert.equal(scoreTimeline(items, "best", null).known, false);
});

test("missing batch index falls back to the selected student's visible attempts only", async (t) => {
  const f = await prepare(t, "instant", true, "best");
  await ok(await f.retake(f.id, "a"));
  await f.answer("a", "a");
  await f.run(await f.preview());
  const expected = await ok(await publicEvents(f));
  const send = globalThis.fetch;
  let single = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { structuredQuery: q, readTime } = JSON.parse(init.body);
    if (q?.from[0].collectionId === "gradeChanges") {
      const filters = q.where.compositeFilter.filters.map((f) => f.fieldFilter);
      assert.ok(readTime);
      assert.equal(
        filters.find((f) => f.field.fieldPath === "studentId").value
          .stringValue,
        "a",
      );
      if (filters.some((f) => f.op === "IN"))
        return Response.json(
          {
            error: {
              status: "FAILED_PRECONDITION",
              message: "This query requires an index.",
            },
          },
          { status: 400 },
        );
      single++;
    }
    return send(url, init);
  });
  assert.deepEqual(await ok(await publicEvents(f)), expected);
  assert.equal(single, 2);
});

test("a key activation between receipt read and commit cannot acknowledge the newer grade", async (t) => {
  const f = await prepare(t);
  const job = await f.preview();
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (
      !raced &&
      body.writes?.some((w) => w.update?.name.includes("/resultViews/"))
    ) {
      raced = true;
      await f.run(job);
    }
    return send(url, init);
  });
  assert.equal((await acknowledge(f, 1)).status, 412);
  assert.equal(raced, true);
  assert.equal(f.db.get("resultViews/" + f.id + "_a"), undefined);
  assert.deepEqual((await f.list())[0].notices, ["result", "grade"]);
});

test("an unchanged regrade adds no badge and no fictitious public change", async (t) => {
  const f = await prepare(t, "instant", false);
  await f.answer("a", null);
  f.at("11:01");
  await ok(await acknowledge(f, 1));
  await f.run(await f.preview());
  assert.equal((await f.list())[0].notices, undefined);
  assert.deepEqual((await ok(await publicEvents(f))).items[0].changes, []);
});

test("an incomplete grade chain has no partial public timeline and can be retried", async (t) => {
  const f = await prepare(t);
  await f.run(await f.preview());
  const send = globalThis.fetch;
  const hook = t.mock.method(globalThis, "fetch", async (url, init) => {
    const q = JSON.parse(init.body).structuredQuery;
    if (q?.from[0].collectionId === "gradeChanges") return Response.json([]);
    return send(url, init);
  });
  assert.equal((await publicEvents(f)).status, 503);
  const review = await ok(
    await attemptHistory(
      req(f.id, undefined, "GET", "&studentId=a&detail=1", f.activeId(f.id)),
      env,
      "teacher",
      "owner",
    ),
  );
  assert.equal(review.historyUnavailable, true);
  assert.equal((await f.view()).score, 0);
  hook.mock.restore();
  assert.equal((await ok(await publicEvents(f))).items[0].changes.length, 1);
});

test("the first afterAll result view during a regrade sees the current version and does not invalidate it", async (t) => {
  const f = await prepare(t, "afterAll");
  const job = await f.preview();
  await ok(await f.confirm(job));
  await ok(await f.advance(job));
  assert.equal((await f.view()).score, 1);
  assert.equal((await ok(await f.advance(job))).phase, "done");
  const grade = await f.view();
  assert.equal(grade.score, 0);
  assert.equal(grade.correction.before, 1);
});

test("teacher reads the key and its audit at the same snapshot during activation", async (t) => {
  const f = await prepare(t);
  const job = await f.preview();
  const send = globalThis.fetch;
  let running = false;
  const hook = t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (!running && body.structuredQuery?.from[0].collectionId === "auditLog") {
      running = true;
      if (body.readTime) f.db.snapshot(body.readTime);
      f.at("11:15");
      await f.run(job);
    }
    return send(url, init);
  });
  const key = await f.read();
  hook.mock.restore();
  assert.equal(key.version, 1);
  assert.equal(key.history.length, 0);
  assert.equal((await f.read()).version, 2);
});

test("partial audit and change streams keep the grade but report an unavailable history", async (t) => {
  const f = await prepare(t);
  await f.run(await f.preview());
  const send = globalThis.fetch;
  const detail = () =>
    attemptHistory(
      req(f.id, undefined, "GET", "&studentId=a&detail=1", f.activeId(f.id)),
      env,
      "teacher",
      "owner",
    ).then(ok);
  const hook = t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const res = await send(url, init);
    if (
      ["auditLog", "gradeChanges"].includes(
        body.structuredQuery?.from[0].collectionId,
      )
    ) {
      const rows = await res.json();
      return Response.json([...rows, { error: { status: "UNAVAILABLE" } }]);
    }
    return res;
  });
  const key = await f.read();
  assert.equal(key.version, 2);
  assert.equal(key.historyUnavailable, true);
  assert.deepEqual(key.history, []);
  assert.equal((await detail()).historyUnavailable, true);
  hook.mock.restore();
  const missing = t.mock.method(globalThis, "fetch", async (url, init) => {
    const docs = JSON.parse(init.body).documents;
    if (docs?.some((p) => p.includes("/auditLog/")))
      return Response.json(docs.map((name) => ({ missing: name })));
    return send(url, init);
  });
  assert.equal((await detail()).historyUnavailable, true);
  missing.mock.restore();
  assert.equal((await detail()).regrades.length, 1);
  assert.equal((await f.view()).score, 0);
});

test("a cancelled preview never runs, even on a cron tick", async (t) => {
  const f = await prepare(t);
  const job = await f.preview();
  await ok(await f.post({ action: "cancel", jobId: job.id }));
  f.at("12:01");
  await tick();
  assert.equal((await f.read()).job, undefined);
  assert.equal((await f.confirm(job)).status, 409);
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.read()).history.length, 0);
});

test("cron never confirms an unapproved preview and cannot cancel a running correction", async (t) => {
  const f = await prepare(t);
  const job = await f.preview();
  f.at("12:01");
  await tick();
  assert.equal((await f.read()).job.phase, "ready");
  await ok(await f.confirm(job));
  assert.equal((await f.post({ action: "cancel", jobId: job.id })).status, 409);
  assert.equal((await f.post(f.draft)).status, 409);
  assert.equal((await f.view()).score, 1);
});
const sheet = (id, uid = "a") => "attempts/" + id + "_" + uid;

test("invisible correction reasons cannot start a job", async (t) => {
  const f = await prepare(t);
  for (const reason of ["\u200b", "\u2800", "\u0301"])
    assert.equal((await f.post({ ...f.draft, reason })).status, 400);
  assert.equal((await f.read()).job, undefined);
});

test("multiple answers compare by option IDs, ignoring order but not missing choices", async (t) => {
  const f = await prepare(t, "instant", false);
  const content = f.db.get("testContent/" + f.id).fields;
  content.questions.arrayValue.values[0].mapValue.fields.type.stringValue =
    "multiple";
  await ok(await f.start(f.id));
  await ok(
    await saveAnswer(
      req(
        f.id,
        { questionId: f.questionId, optionIds: ["a", "b"] },
        "PUT",
        "",
        f.activeId(f.id),
      ),
      env,
      "a",
    ),
  );
  assert.equal((await ok(await f.finish(f.id))).score, 0);
  await f.answer("b", "b");
  f.at("11:01");
  assert.equal((await f.post(f.draft)).status, 400);
  assert.equal((await f.post({ ...f.draft, correct: ["b", "a"] })).status, 400);
  const job = await f.preview({ correct: ["b", "a"], confirmException: true });
  assert.equal(job.report.increased, 1);
  assert.equal(job.report.decreased, 1);
  await f.run(job);
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.view("b")).score, 0);
  const key = await f.read();
  const correction = await f.preview({
    correct: ["a"],
    revision: key.revision,
    confirmException: true,
  });
  assert.equal(correction.phase, "ready");
  assert.equal(
    (await f.post({ ...f.draft, correct: ["a", "b"], revision: key.revision }))
      .status,
    400,
  );
});

test("a failure at the final switch preserves the previous key, audit status and all public scores until retry", async (t) => {
  const f = await prepare(t);
  const job = await f.preview();
  await ok(await f.confirm(job));
  await ok(await f.advance(job));
  const send = globalThis.fetch;
  const unavailable = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) return Response.json({}, { status: 503 });
    return send(url, init);
  });
  await assert.rejects(f.advance(job), /saqlanmadi/);
  unavailable.mock.restore();
  const old = await f.read();
  assert.equal(old.version, 1);
  assert.equal(old.history[0].status, "running");
  assert.equal((await f.view()).score, 1);
  assert.equal(f.db.get("keyVersions/" + f.id + "_2"), undefined);
  await ok(await f.advance(job));
  assert.equal((await f.view()).score, 0);
  assert.equal((await f.read()).history[0].status, "done");
});

test("retakes can invalidate a preview but must wait for a confirmed correction", async (t) => {
  const f = await prepare(t);
  const first = await f.preview();
  await ok(await f.retake(f.id, "a"));
  await f.answer("a", "b");
  assert.equal((await f.confirm(first)).status, 409);
  const next = await f.preview();
  await ok(await f.confirm(next));
  await ok(await f.advance(next));
  await ok(await f.retake(f.id, "a"));
  assert.equal((await f.start(f.id)).status, 409);
  assert.equal((await ok(await f.advance(next))).phase, "done");
  const row = (await f.results(f.id))[0];
  assert.equal(row.score, 0);
  assert.deepEqual(row.previous, ["0/1"]);
  assert.equal((await f.answer("a", "a")).score, 1);
  assert.deepEqual((await f.results(f.id))[0].previous, ["0/1", "0/1"]);
});

async function prepare(
  t,
  mode = "instant",
  submit = true,
  scorePolicy,
  analysisMode,
) {
  const f = await setup(t, mode, scorePolicy, analysisMode);
  const id = await f.make("full");
  const get = (uid = "owner") => handleKey(req(id, undefined, "GET"), env, uid);
  const read = async () => ok(await get());
  const post = (body, uid = "owner") => handleKey(req(id, body), env, uid);
  const old = await read();
  const questionId = old.questions[0].id;
  const data = (uid) => f.db.get(sheet(id, uid)).fields;
  const answer = async (uid = "a", chosen = "b") => {
    await ok(await f.start(id, uid));
    if (chosen)
      await ok(
        await saveAnswer(
          req(
            id,
            { questionId, optionIds: [chosen] },
            "PUT",
            "",
            f.activeId(id, uid),
          ),
          env,
          uid,
        ),
      );
    return ok(await f.finish(id, uid));
  };
  const view = async (uid = "a") => ok(await f.start(id, uid, "&result=1"));
  const draft = {
    action: "preview",
    revision: old.revision,
    questionId,
    correct: ["a"],
    reason,
  };
  const advance = (job) => post({ action: "advance", jobId: job.id });
  const complete = async (job) => {
    for (
      let i = 0;
      i < 150 && ["previewing", "running"].includes(job.phase);
      i++
    )
      job = await ok(await advance(job));
    assert.ok(["ready", "done"].includes(job.phase));
    return job;
  };
  const preview = async (args = {}) =>
    complete(await ok(await post({ ...draft, ...args })));
  const confirm = (job) =>
    post({ action: "confirm", jobId: job.id, revision: job.revision });
  const run = async (job) => complete(await ok(await confirm(job)));
  const details = async () =>
    ok(
      await studentAnswers(
        req(id, undefined, "GET", "&studentId=a", f.activeId(id)),
        env,
        "owner",
      ),
    );
  f.at("10:20");
  if (submit) {
    await answer();
    f.at("11:01");
  }
  return {
    ...f,
    id,
    get,
    read,
    post,
    old,
    questionId,
    data,
    answer,
    view,
    draft,
    advance,
    complete,
    preview,
    confirm,
    run,
    details,
  };
}

test("preview shows the exact impact, changes nothing, and a versioned confirmation changes all readers", async (t) => {
  const f = await prepare(t, "instant", false);
  await f.answer();
  await f.answer("b", "a");
  await f.answer("c", null);
  f.at("11:00");
  const job = await f.preview();
  assert.deepEqual(job.report, {
    total: 3,
    increased: 1,
    decreased: 1,
    unchanged: 1,
    released: 3,
    history: 0,
  });
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.read()).version, 1);
  assert.equal(f.data().stagedGrade, undefined);
  assert.deepEqual((await f.details())[0].correct, ["b"]);
  assert.equal((await f.confirm({ ...job, revision: "bad" })).status, 409);
  const running = await ok(await f.confirm(job));
  assert.equal((await f.confirm(job)).status, 409);
  const partial = await ok(await f.advance(running));
  assert.equal(partial.phase, "running");
  assert.equal(f.data().stagedGrade.mapValue.fields.score.integerValue, "0");
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.view()).correction, undefined);
  assert.deepEqual(
    (await f.results(f.id)).map((a) => a.score),
    [1, 0, 0],
  );
  assert.deepEqual((await f.details())[0].correct, ["b"]);
  assert.equal((await f.complete(partial)).phase, "done");
  const key = await f.read();
  assert.equal(key.version, 2);
  assert.deepEqual(key.questions[0].correct, ["a"]);
  assert.deepEqual(
    (await f.results(f.id)).map((a) => a.score),
    [0, 1, 0],
  );
  assert.deepEqual((await f.details())[0].correct, ["a"]);
  const student = await f.view();
  assert.equal(student.score, 0);
  assert.equal(student.keyVersion, 2);
  assert.deepEqual(student.correction, {
    before: 1,
    after: 0,
    version: 2,
  });
  assert.ok(!JSON.stringify(student).includes(reason));
  assert.equal((await f.view("b")).score, 1);
  assert.equal((await f.view("c")).correction, undefined);
  assert.equal(key.history.length, 1);
  assert.equal(key.history[0].status, "done");
  assert.equal(key.history[0].reason, reason);
  assert.equal(key.history[0].count, "3");
  const audit = f.db.get("auditLog/" + job.id).fields;
  assert.equal(audit.teacherId.stringValue, "owner");
  assert.deepEqual(audit.before.arrayValue.values, [{ stringValue: "b" }]);
  assert.deepEqual(audit.after.arrayValue.values, [{ stringValue: "a" }]);
  const change = f.db.get(
    "gradeChanges/" + job.id + "_attempts_" + f.id + "_a",
  ).fields;
  assert.equal(change.before.integerValue, "1");
  assert.equal(change.after.integerValue, "0");
  for (const [v, value] of [
    [1, "b"],
    [2, "a"],
  ])
    assert.equal(
      f.db.get("keyVersions/" + f.id + "_" + v).fields.answers.mapValue.fields[
        f.questionId
      ].arrayValue.values[0].stringValue,
      value,
    );
  assert.equal((await f.confirm(job)).status, 409);
  assert.equal((await f.post(f.draft)).status, 409);
});

test("the teacher must own the test and give a valid change, reason, preview and explicit confirmation", async (t) => {
  const f = await prepare(t);
  assert.equal((await f.get("other")).status, 404);
  assert.equal((await f.post(f.draft, "other")).status, 404);
  for (const update of [
    { action: undefined },
    { reason: "  " },
    { reason: "x".repeat(501) },
    { correct: [] },
    { correct: ["a", "b"] },
    { correct: ["z"] },
    { correct: ["b"] },
    { correct: ["a", "a"] },
    { questionId: "missing" },
    { revision: "wrong" },
  ]) {
    assert.equal((await f.post({ ...f.draft, ...update })).ok, false);
  }
  const preview = await ok(await f.post(f.draft));
  assert.equal((await f.confirm(preview)).status, 409);
  const ready = await f.complete(preview);
  assert.equal(
    (
      await f.post(
        { action: "confirm", jobId: ready.id, revision: ready.revision },
        "other",
      )
    ).status,
    404,
  );
  const second = await f.preview({ reason: "Ikkinchi tekshiruv" });
  assert.equal((await f.confirm(ready)).status, 409);
  assert.equal((await f.read()).job.id, second.id);
  assert.equal((await f.view()).score, 1);
});

test("entry, active and ungraded sheets, cancelled tests and invalid keys block changes", async (t) => {
  const f = await prepare(t, "manual", false);
  await f.answer();
  assert.equal((await f.post(f.draft)).status, 409);
  f.at("10:55");
  await ok(await f.start(f.id, "b"));
  f.at("11:00");
  assert.equal((await f.post(f.draft)).status, 409);
  f.at("12:00");
  assert.equal((await f.post(f.draft)).status, 409);
  await tick();
  const b = f.data("b");
  const original = b.score;
  delete b.score;
  assert.equal((await f.post(f.draft)).status, 409);
  b.score = original;
  const ready = await f.preview();
  await ok(await f.cancel(f.id));
  assert.equal((await f.confirm(ready)).status, 409);
  assert.equal((await f.post(f.draft)).status, 409);
  assert.equal((await f.read()).version, 1);
});

test("manual release never leaks hidden scores or a correction notice for unpublished results", async (t) => {
  const f = await prepare(t, "manual");
  await ok(await f.release(f.id));
  await ok(await f.retake(f.id, "b"));
  await f.answer("b", "a");
  const previous = (await f.review(f.id)).manual.revision;
  const job = await f.preview();
  assert.equal(job.report.released, 1);
  await f.run(job);
  const hidden = await f.view("b");
  assert.equal(hidden.score, null);
  assert.equal(hidden.finalResult, null);
  assert.equal(hidden.correction, undefined);
  assert.equal(hidden.keyVersion, undefined);
  assert.equal((await f.view()).correction.after, 0);
  assert.equal((await f.release(f.id, previous)).status, 409);
  const updated = await f.review(f.id);
  assert.deepEqual(
    updated.students.map((s) => s.score),
    [0, 1, null],
  );
  assert.equal(updated.manual.pending, 1);
  await ok(await f.release(f.id, updated.manual.revision));
  assert.equal((await f.view("b")).score, 1);
  assert.equal((await f.view("b")).correction, undefined);
});

test("current and archived grades never send private correction notes, including older records", async (t) => {
  const f = await prepare(t, "manual");
  await ok(await f.release(f.id));
  const note = "Internal note: Q = A";
  await f.run(await f.preview({ reason: note }));
  assert.equal((await f.read()).history[0].reason, note);
  const staged = f.db.get("attempts/" + f.id + "_a").fields.stagedGrade.mapValue
    .fields;
  assert.equal(staged.correction.mapValue.fields.reason, undefined);
  staged.correction.mapValue.fields.reason = { stringValue: note };
  const latest = await f.view();
  assert.deepEqual(latest.correction, { before: 1, after: 0, version: 2 });
  assert.deepEqual(latest.finalResult.correction, latest.correction);
  assert.ok(!JSON.stringify(latest).includes(note));
  await ok(await f.retake(f.id, "a"));
  const hidden = await f.answer("a", "b");
  assert.deepEqual(hidden.previousResult.correction, latest.correction);
  assert.ok(!JSON.stringify(hidden).includes(note));
  assert.ok(!JSON.stringify(await f.view()).includes(note));
});

test("an unused grant keeps the reviewed grade valid, the released archive follows corrections while the retake stays hidden", async (t) => {
  const f = await prepare(t, "manual");
  await ok(await f.release(f.id));
  const job = await f.preview();
  await ok(await f.retake(f.id, "a"));
  await f.run(job);
  assert.equal((await f.view()).score, 0);
  const hidden = await f.answer("a", "a");
  assert.equal(hidden.score, null);
  assert.equal(hidden.previousResult.score, 0);
  assert.equal(hidden.previousResult.correction.before, 1);
  const next = await f.preview({
    revision: (await f.read()).revision,
    correct: ["b"],
  });
  assert.equal(next.report.history, 1);
  assert.equal(next.report.released, 0);
  await f.run(next);
  const result = await f.view();
  assert.equal(result.score, null);
  assert.equal(result.correction, undefined);
  assert.deepEqual(result.finalResult, result.previousResult);
  assert.equal(result.previousResult.score, 1);
  assert.equal(result.previousResult.keyVersion, 3);
  assert.equal(result.previousResult.correction.before, 0);
  assert.equal(result.previousResult.correction.after, 1);
  await ok(await f.release(f.id));
  assert.equal((await f.view()).score, 0);
  assert.equal((await f.view()).previousResult, undefined);
  assert.deepEqual((await f.view()).finalResult, result.finalResult);
});

for (const policy of ["best", "latest"]) {
  test(
    policy +
      " switches final grades only when regrading activates, including a new winner from history",
    async (t) => {
      const f = await prepare(t, "instant", true, policy);
      const first = f.activeId(f.id);
      await ok(await f.retake(f.id, "a"));
      const second = await f.answer("a", "a");
      const check = async (keyVersion, attemptId, score) => {
        const current = await f.view();
        const row = (await f.results(f.id))[0];
        assert.equal(current.finalResult.keyVersion, keyVersion);
        assert.equal(current.finalResult.score, score);
        assert.equal(current.finalResult.attemptId, attemptId);
        assert.equal(current.attemptId, second.attemptId);
        assert.deepEqual(row.finalResult, current.finalResult);
        assert.equal(row.score, current.score);
      };
      const expected = policy === "best" ? first : second.attemptId;
      const job = await f.preview();
      await ok(await f.confirm(job));
      await ok(await f.advance(job));
      await check(1, expected, policy === "best" ? 1 : 0);
      await ok(await f.advance(job));
      await check(2, second.attemptId, 1);
      const restore = await f.preview({
        revision: (await f.read()).revision,
        correct: ["b"],
      });
      await f.run(restore);
      await check(3, expected, policy === "best" ? 1 : 0);
      const updated = await f.view();
      assert.equal(
        updated.finalResult.correction.after,
        updated.finalResult.score,
      );
      assert.equal(updated.correction.after, 0);
      assert.equal(updated.finalResult.correction.version, 3);
    },
  );
}

test("a corrected archived best is explained even if the latest attempt and new winner did not change", async (t) => {
  const f = await prepare(t, "instant", false, "best");
  const first = await f.answer("a", null);
  f.at("11:01");
  await ok(await f.retake(f.id, "a"));
  const second = await f.answer();
  await ok(await f.retake(f.id, "a"));
  const third = await f.answer("a", null);
  assert.equal(third.finalResult.attemptId, second.attemptId);
  await f.run(await f.preview());
  const result = await f.view();
  assert.equal(result.finalResult.attemptId, first.attemptId);
  assert.equal(result.finalResult.score, 0);
  assert.equal(result.correction, undefined);
  assert.equal(result.finalResult.correction, undefined);
  assert.equal(result.adjustedResult.attemptNumber, 2);
  assert.deepEqual(result.adjustedResult.correction, {
    before: 1,
    after: 0,
    version: 2,
  });
  const page = await ok(
    await attemptHistory(
      req(
        f.id,
        undefined,
        "POST",
        "&confirmRelease=1&withResult=1",
        third.attemptId,
      ),
      env,
      "student",
      "a",
    ),
  );
  assert.deepEqual(page.result, result);
  assert.ok(!JSON.stringify(page).includes(reason));
});

test("history joins only completed corrections by attempt ID before and after archival, including unpublished grades", async (t) => {
  const f = await prepare(t, "manual");
  const { id } = f;
  const old = f.activeId(id);
  const history = async (role = "teacher", query = "", attemptId) =>
    ok(
      await attemptHistory(
        req(
          id,
          undefined,
          "GET",
          (role === "teacher" ? "&studentId=a" : "") + query,
          attemptId,
        ),
        env,
        role,
        role === "teacher" ? "owner" : "a",
      ),
    );
  const job = await f.preview();
  await ok(await f.confirm(job));
  await ok(await f.advance(job));
  const staged = await history("teacher", "&detail=1", old);
  assert.deepEqual(staged.regrades, []);
  assert.equal(staged.answers[0].state, "correct");
  await ok(await f.advance(job));
  assert.equal((await history()).items[0].score, 0);
  await ok(await f.retake(id, "a"));
  await f.answer("a", "a");
  const archived = () => history("teacher", "&detail=1&archiveId=" + old, old);
  assert.equal((await archived()).answers[0].state, "wrong");
  await f.run(
    await f.preview({ revision: (await f.read()).revision, correct: ["b"] }),
  );
  const review = await archived();
  assert.equal(review.keyVersion, 3);
  assert.equal(review.answers[0].state, "correct");
  assert.deepEqual(
    review.regrades.map((c) => [c.version, c.before, c.after, c.reason]),
    [
      [2, 1, 0, reason],
      [3, 0, 1, reason],
    ],
  );
  const latest = await history("teacher", "&detail=1", f.activeId(id));
  assert.deepEqual(
    latest.regrades.map((c) => [c.version, c.before, c.after]),
    [[3, 1, 0]],
  );
  const studentPage = await history("student");
  assert.deepEqual(
    studentPage.items.map((row) => row.score),
    [null, null],
  );
  assert.equal(studentPage.finalResult, null);
  assert.doesNotMatch(
    JSON.stringify(studentPage),
    /tuzatdik|regrades|correct|answers|keyVersion|correction/,
  );
});

test("retakes, archived grades, future grading and multiple successive versions stay consistent", async (t) => {
  const f = await prepare(t);
  await f.run(await f.preview());
  await ok(await f.retake(f.id, "a"));
  assert.equal((await f.results(f.id))[0].score, 0);
  f.at("11:05");
  const newResult = await f.answer("a", "a");
  assert.deepEqual((await f.results(f.id))[0].previous, ["0/1"]);
  assert.equal(newResult.keyVersion, 2);
  assert.equal(newResult.score, 1);
  assert.equal(newResult.correction, undefined);
  const job = await f.preview({
    revision: (await f.read()).revision,
    correct: ["b"],
  });
  assert.deepEqual(job.report, {
    total: 2,
    increased: 1,
    decreased: 1,
    unchanged: 0,
    released: 1,
    history: 1,
  });
  await f.run(job);
  const row = (await f.results(f.id))[0];
  assert.equal(row.score, 0);
  assert.deepEqual(row.previous, ["1/1"]);
  assert.equal((await f.view()).keyVersion, 3);
  assert.equal((await f.view()).correction.before, 1);
  await f.run(await f.preview({ revision: (await f.read()).revision }));
  assert.equal((await f.view()).keyVersion, 4);
  assert.equal((await f.view()).correction.after, 1);
  assert.deepEqual((await f.results(f.id))[0].previous, ["0/1"]);
  assert.equal((await f.read()).history.length, 3);
});
test("501 attempts, second page storage failure, safe restart via cron with no duplicate grade changes", async (t) => {
  const f = await prepare(t);
  for (let i = 0; i < 500; i++)
    f.db.put(sheet(f.id, "u" + i), {
      ...f.data(),
      studentId: { stringValue: "u" + i },
    });
  const job = await f.preview();
  assert.equal(job.report.total, 501);
  const running = await ok(await f.confirm(job));
  await ok(await f.advance(running));
  const send = globalThis.fetch;
  const failure = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) return Response.json({}, { status: 503 });
    return send(url, init);
  });
  await assert.rejects(f.advance(running), /saqlanmadi/);
  failure.mock.restore();
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.read()).job.processed, 100);
  assert.equal((await f.read()).version, 1);
  for (let i = 0; i < 6; i++) {
    f.at("11:0" + (i + 2));
    await tick();
    if (i < 5) assert.equal((await f.view()).score, 1);
  }
  assert.equal((await f.view()).score, 0);
  assert.equal((await f.read()).job.phase, "done");
  assert.equal((await f.read()).job.processed, 501);
  for (let i = 0; i < 500; i++)
    assert.equal(
      f.data("u" + i).stagedGrade.mapValue.fields.gradeSet.stringValue,
      job.id,
    );
  assert.equal((await f.advance(running)).status, 409);
});

test("manual publication waits for the active key even when analysis is disabled", async (t) => {
  const f = await prepare(t, "manual");
  const job = await f.preview();
  const { revision } = (await f.review(f.id)).manual;
  assert.ok(revision);
  await ok(await f.confirm(job));
  for (const staged of [false, true]) {
    if (staged) await ok(await f.advance(job));
    const report = await f.review(f.id);
    assert.equal(report.canPublish, false);
    assert.equal(report.manual.revision, null);
    assert.match(report.manual.reason, /qayta baholash/i);
    assert.equal(report.manual.pending, 1);
    assert.equal((await f.release(f.id, revision)).status, 409);
    assert.equal((await f.view()).score, null);
    assert.equal(f.db.get("resultReleases/" + f.id + "_1"), undefined);
  }
  f.at("11:03");
  await tick();
  assert.equal((await f.read()).job.phase, "done");
  assert.equal((await f.release(f.id, revision)).status, 409);
  await ok(await f.release(f.id));
  assert.equal((await f.view()).score, 0);
});

test("an unavailable regrade check keeps the report readable but blocks new publication", async (t) => {
  const f = await prepare(t, "manual");
  const job = await f.preview();
  const { revision } = (await f.review(f.id)).manual;
  await ok(await f.confirm(job));
  const send = globalThis.fetch;
  let truncate = false;
  const fault = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":batchGet")) {
      const body = JSON.parse(init.body);
      if (body.documents.some((d) => d.includes("/regradeJobs/"))) {
        if (!truncate) return Response.json({}, { status: 503 });
        const rows = await (await send(url, init)).json();
        return Response.json(
          rows.filter((r) => !r.found?.name.includes("/regradeJobs/")),
        );
      }
    }
    return send(url, init);
  });
  for (truncate of [false, true]) {
    const report = await f.review(f.id);
    assert.equal(report.students[0].score, 1);
    assert.equal(report.canPublish, false);
    assert.equal(report.manual.revision, null);
    assert.ok(report.manual.reason);
    assert.equal((await f.release(f.id, revision)).status, 503);
    assert.equal((await f.view()).score, null);
  }
  fault.mock.restore();
  await f.complete(await ok(await f.advance(job)));
  await ok(await f.release(f.id));
  assert.equal((await f.view()).score, 0);
});

test("opening analysis invalidates an earlier preview even on the first afterAll release", async (t) => {
  const f = await prepare(t, "afterAll", true, "best", "full");
  const job = await f.preview();
  const { analysis } = await f.review(f.id);
  await ok(await openAnalysis(req(f.id, analysis), env, "owner"));
  assert.equal((await f.confirm(job)).status, 409);
  assert.equal((await f.view()).score, 1);
  await f.run(await f.preview());
  assert.equal((await f.view()).score, 0);
});

test("grants can be issued and revoked but only used after regrading", async (t) => {
  const f = await prepare(t);
  const id = f.id;
  await ok(await f.retake(id, "a"));
  const start = await ok(await f.start(id, "a", "&preview=1"));
  const first = f.activeId(id);
  const job = await f.preview();
  await ok(await f.confirm(job));
  await ok(await f.retake(id, "b"));
  await ok(await f.retake(id, "c"));
  await ok(await f.retake(id, "c", { action: "revoke" }));
  const old = req(id);
  old.headers.set("X-Start-Revision", start.startRevision);
  assert.equal((await startAttempt(old, env, "a")).status, 409);
  for (const uid of ["a", "b"]) {
    const response = await f.start(id, uid, "&preview=1");
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /qayta baholash/i);
    const slot = f.db.get("permissions/" + id + "_" + uid);
    assert.equal(slot.fields.status.stringValue, "available");
  }
  assert.equal(f.activeId(id), first);
  assert.equal(f.activeId(id, "b"), undefined);
  assert.equal(f.db.get("attemptHistory/" + first), undefined);
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.edit(id, "12:00")).status, 409);
  await f.complete(await ok(await f.advance(job)));
  assert.equal((await f.view()).score, 0);
  await ok(await f.start(id, "a"));
  await ok(await f.start(id, "b"));
  assert.equal((await f.start(id, "c")).ok, false);
  await ok(await f.edit(id, "12:00"));
});

test("a confirmed correction only blocks actions on the selected test", async (t) => {
  const f = await prepare(t, "manual", false);
  const other = await f.make("full");
  await f.answer();
  await ok(await f.start(other));
  await ok(await f.finish(other));
  f.at("11:01");
  const job = await f.preview();
  await ok(await f.confirm(job));
  await ok(await f.release(other));
  assert.equal((await ok(await f.start(other, "a", "&result=1"))).score, 0);
  await ok(await f.edit(other, "12:00"));
  await ok(await f.start(other, "b"));
  assert.equal((await f.view()).score, null);
  assert.equal((await f.review(f.id)).canPublish, false);
  await f.complete(await ok(await f.advance(job)));
  assert.equal((await f.review(f.id)).canPublish, true);
});

// Pause the outer operation just before its write. Whichever commits
// first must invalidate the competing operation's earlier read.
for (const action of ["release", "reopen", "retake", "makeup", "analysis"]) {
  for (const first of ["confirm", "action"]) {
    test(
      "confirmation racing " + action + ", " + first + " wins",
      async (t) => {
        const mode = action === "release" ? "manual" : "instant";
        const f = await prepare(t, mode, true, "best", "full");
        const id = f.id;
        const uid = action === "retake" ? "a" : "b";
        if (action === "retake" || action === "makeup")
          await ok(await f.retake(id, uid));
        const job = await f.preview();
        const review = await f.review(id);
        const act = () => {
          if (action === "release")
            return f.release(id, review.manual.revision);
          if (action === "reopen") return f.edit(id, "12:00");
          if (action === "analysis")
            return openAnalysis(req(id, review.analysis), env, "owner");
          return f.start(id, uid);
        };
        const confirm = () => f.confirm(job);
        const [winner, loser] =
          first === "confirm" ? [confirm, act] : [act, confirm];
        const send = globalThis.fetch;
        let injected = false;
        t.mock.method(globalThis, "fetch", async (url, init) => {
          if (!injected && url.endsWith(":commit")) {
            injected = true;
            await ok(await winner());
          }
          return send(url, init);
        });
        const response = await loser();
        assert.ok(injected);
        assert.ok([409, 412].includes(response.status));
        if (first === "confirm") {
          await f.complete(await ok(await f.advance(job)));
          assert.equal((await f.read()).version, 2);
          assert.equal((await f.view()).score, mode === "manual" ? null : 0);
        } else {
          const key = await f.read();
          assert.equal(key.job.phase, "ready");
          assert.equal(key.history.length, 0);
          assert.equal((await f.confirm(job)).status, 409);
        }
      },
    );
  }
}

for (const change of ["start", "cancel", "reopen", "archive", "release"]) {
  test(
    "activation only yields to cancellation, concurrent " + change,
    async (t) => {
      const f = await prepare(t, change === "release" ? "manual" : "instant");
      await ok(await f.retake(f.id, "b"));
      const job = await f.preview();
      const running = await ok(await f.confirm(job));
      await ok(await f.advance(running));
      const send = globalThis.fetch;
      let changed = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (
          !changed &&
          url.endsWith(":commit") &&
          JSON.parse(init.body).writes.some((w) =>
            w.update?.name.endsWith("/testKeys/" + f.id),
          )
        ) {
          changed = true;
          if (change === "start")
            assert.equal((await f.start(f.id, "b")).status, 409);
          if (change === "cancel") await ok(await f.cancel(f.id));
          if (change === "reopen")
            assert.equal((await f.edit(f.id, "12:00")).status, 409);
          if (change === "archive") {
            await ok(await f.retake(f.id, "a"));
            assert.equal((await f.start(f.id, "a")).status, 409);
          }
          if (change === "release")
            assert.equal((await f.release(f.id)).status, 409);
        }
        return send(url, init);
      });
      const result = await f.advance(running);
      assert.ok(changed);
      if (change !== "cancel") {
        assert.equal((await ok(result)).phase, "done");
        const row = (await f.results(f.id))[0];
        assert.equal(row.score, 0);
        assert.deepEqual(row.previous, []);
        assert.equal((await f.view()).score, change === "release" ? null : 0);
        return;
      }
      assert.equal(result.status, 409);
      assert.equal((await f.advance(running)).status, 409);
      const key = await f.read();
      assert.equal(key.job.phase, "stale");
      assert.equal(key.version, 1);
      assert.equal(key.history[0].status, "stale");
      const row = (await f.results(f.id))[0];
      assert.equal(row.score, 1);
    },
  );
}

test("the same number of attempts with updated revisions cannot pass an old preview", async (t) => {
  const f = await prepare(t);
  const job = await f.preview();
  f.db.put(sheet(f.id), {
    ...f.data(),
    deviceId: { stringValue: "different" },
  });
  const running = await ok(await f.confirm(job));
  await ok(await f.advance(running));
  assert.equal((await f.advance(running)).status, 409);
  assert.equal((await f.view()).score, 1);
  const next = await f.preview();
  await f.run(next);
  assert.equal((await f.view()).score, 0);
});

test("two workers on the same page can only advance once", async (t) => {
  const f = await prepare(t);
  const job = await f.preview();
  await ok(await f.confirm(job));
  const responses = await Promise.all([f.advance(job), f.advance(job)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await f.view()).score, 1);
  await ok(await f.advance(job));
  assert.equal((await f.view()).score, 0);
  assert.equal((await f.read()).history.length, 1);
});

test("a legacy test without version markers keeps its original answers as version one", async (t) => {
  const f = await prepare(t, "afterClose");
  for (const path of ["tests/" + f.id, "testKeys/" + f.id, sheet(f.id)])
    delete f.db.get(path).fields.keyVersion;
  await f.run(await f.preview());
  assert.equal((await f.view()).score, 0);
  assert.equal((await f.view()).keyVersion, 2);
  assert.equal(
    f.db.get("keyVersions/" + f.id + "_1").fields.keyVersion.integerValue,
    "1",
  );
});

test("empty closed tests can be corrected, new retakes use the active version", async (t) => {
  const f = await prepare(t, "afterAll", false);
  f.at("11:01");
  const job = await f.preview();
  assert.equal(job.report.total, 0);
  await f.run(job);
  await ok(await f.retake(f.id, "a"));
  assert.equal((await f.answer("a", "a")).score, 1);
  assert.equal((await f.view()).keyVersion, 2);
});

test("an interrupted attempt stream cannot produce a partial regrading preview", async (t) => {
  const f = await prepare(t);
  const send = globalThis.fetch;
  let interrupt = true;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      interrupt &&
      url.endsWith(":runQuery") &&
      JSON.parse(init.body).structuredQuery.from[0].collectionId === "attempts"
    ) {
      interrupt = false;
      return Response.json([{ error: { status: "UNAVAILABLE" } }]);
    }
    return send(url, init);
  });
  const res = await f.post(f.draft);
  assert.equal(res.status, 503);
  assert.equal(f.db.get("regradeJobs/" + f.id), undefined);
  assert.equal((await f.preview()).phase, "ready");
});

test("only activated corrections invalidate the student dashboard", async (t) => {
  const { listStudentTests } = await import("../worker/studentTests.ts");
  const f = await prepare(t);
  await ok(await acknowledge(f, 1));
  const panel = (knownMemberships) =>
    listStudentTests(env, "a", true, { knownMemberships }).then(ok);
  const first = await panel(null);
  const job = await f.preview();
  assert.equal((await panel(first.memberships)).unchanged, true);
  await f.run(job);
  assert.deepEqual((await panel(first.memberships)).tests[0].notices, [
    "grade",
  ]);
});
