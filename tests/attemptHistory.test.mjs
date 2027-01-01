import { leaveEvent } from "./quiz.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, req, minute, iso } from "./quiz.mjs";
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { reviewAnswers } = await import("../worker/studentAnswers.ts");
const { recordLeave } = await import("../worker/flags.ts");
const { finishAttempt, saveAnswer } = await import("../worker/attempts.ts");
const { handleResults } = await import("../worker/results.ts");
const { default: worker } = await import("../worker/index.ts");

const str = (stringValue) => ({ stringValue });
const current = (id) => "attempts/" + id + "_a";
const archive = (id) => "attemptHistory/" + id;
const student = (id, query = "", uid = "a", attemptId) =>
  attemptHistory(
    req(id, undefined, "GET", query, attemptId),
    env,
    "student",
    uid,
  );
const teacher = (id, query = "", attemptId, uid = "owner", studentId = "a") =>
  attemptHistory(
    req(id, undefined, "GET", "&studentId=" + studentId + query, attemptId),
    env,
    "teacher",
    uid,
  );
const detail = (id, row, revision) =>
  teacher(
    id,
    "&detail=1" +
      (row.archiveId ? "&archiveId=" + row.archiveId : "") +
      (revision ? "&revision=" + encodeURIComponent(revision) : ""),
    row.attemptId,
  );
const next = (page) =>
  "&" +
  new URLSearchParams({ cursor: page.nextCursor, revision: page.revision });
async function fixture(t, mode = "manual", policy = "best") {
  const f = await setup(t, mode, policy);
  const id = await f.make("full");
  f.at("10:10");
  const submit = async (correct = true, uid = "a") => {
    const opened = await ok(await f.start(id, uid));
    if (correct) await ok(await f.answer(id, uid));
    await ok(await f.finish(id, uid));
    return opened.attemptId;
  };
  return { ...f, id, submit };
}

const withResult = (id, attemptId) =>
  attemptHistory(
    req(id, undefined, "POST", "&confirmRelease=1&withResult=1", attemptId),
    env,
    "student",
    "a",
  );

for (const mode of ["instant", "afterClose", "afterAll", "manual"]) {
  test(
    mode +
      " returns a single matching result and history on opening and refresh",
    async (t) => {
      const f = await fixture(t, mode);
      const { id } = f;
      const first = await f.submit();
      const view = () => f.start(id, "a", "&result=1").then(ok);
      const check = async () => {
        const page = await ok(await withResult(id, first));
        assert.deepEqual(page.result, await view());
        assert.equal(page.result.score, page.items[0].score);
        assert.equal(page.result.attemptNumber, 1);
        assert.equal(page.result.analysisMode, "closed");
        return page.result;
      };
      const early = await check();
      if (mode !== "instant") {
        assert.equal(early.score, null);
        assert.equal(early.waitingFor, mode === "manual" ? "manual" : "close");
        if (early.waitingFor === "close")
          assert.equal(early.closesAt, iso("11:00"));
        assert.doesNotMatch(
          JSON.stringify(early),
          /keyVersion|correction|answers|reason|deviceId/,
        );
      }
      if (mode === "afterAll") {
        f.at("10:55");
        await ok(await f.start(id, "b"));
      }
      f.at("11:01");
      if (mode === "manual") await ok(await f.release(id));
      if (mode === "afterAll") {
        assert.equal((await check()).waitingFor, "attempts");
        await ok(await f.finish(id, "b"));
      }
      const published = await check();
      assert.equal(published.score, 1);
      assert.equal(published.finalResult.attemptNumber, 1);
      assert.equal((await ok(await student(id))).result, undefined);
      await ok(await f.retake(id, "a"));
      await f.submit(false);
      assert.equal((await withResult(id, first)).status, 412);
    },
  );
}

test("a pending retake keeps the numbered winner outside the current page and hides its own score", async (t) => {
  const f = await fixture(t);
  const { id } = f;
  const first = await f.submit();
  f.at("11:01");
  await ok(await f.release(id));
  for (let n = 2; n <= 11; n++) {
    await ok(await f.retake(id, "a"));
    await f.submit(false);
    if (n < 11) await ok(await f.release(id));
  }
  const page = await ok(await withResult(id, f.activeId(id)));
  assert.equal(page.items.length, 1);
  assert.equal(page.result.attemptNumber, 11);
  assert.equal(page.result.score, null);
  assert.equal(page.result.keyVersion, undefined);
  assert.equal(page.result.finalResult.attemptId, first);
  assert.equal(page.result.finalResult.attemptNumber, 1);
  assert.equal(page.result.previousResult.attemptNumber, 10);
  assert.equal(page.finalAttemptNumber, 1);
  assert.deepEqual(page.result, await ok(await f.start(id, "a", "&result=1")));
  assert.equal((await ok(await student(id, next(page)))).result, undefined);
});

for (const timing of ["fixed", "full"]) {
  test(
    timing +
      " shows finalization consistently without shortening the answer window",
    async (t) => {
      const f = await setup(t, "instant");
      const id = await f.make(timing);
      f.at("10:50");
      await ok(await f.start(id));
      const end = timing === "fixed" ? "11:00" : "11:20";
      f.at(end, 500);
      assert.equal((await f.list())[0].finalizing, true);
      assert.equal((await ok(await student(id))).items[0].state, "finalizing");
      const pending = await f.start(id, "a", "&result=1");
      assert.equal(pending.ok, false);
      assert.match((await pending.json()).error, /Oxirgi javoblar/);
      assert.equal(f.db.get(current(id)).fields.status.stringValue, "active");
      f.at(end, 5001);
      assert.equal((await ok(await f.start(id, "a", "&result=1"))).score, 0);
      assert.ok(!(await f.list())[0].finalizing);
    },
  );
}

for (const policy of ["best", "latest"]) {
  test(
    policy +
      " keeps the prior confirmed score visible during a failed release and recovers",
    async (t) => {
      const f = await fixture(t, "afterAll", policy);
      const { id } = f;
      const first = await f.submit();
      f.at("11:01");
      await ok(await withResult(id, first));
      await ok(await f.retake(id, "a"));
      const send = globalThis.fetch;
      const outage = t.mock.method(globalThis, "fetch", async (url, init) => {
        if (
          url.endsWith(":commit") &&
          JSON.parse(init.body).writes.some((w) =>
            w.update?.name.includes("/resultReleases/"),
          )
        )
          return Response.json({}, { status: 503 });
        return send(url, init);
      });
      const second = await f.submit(false);
      const page = await ok(await withResult(id, second));
      assert.equal(page.finalResult.attemptId, first);
      assert.equal(page.result.finalResult.score, 1);
      assert.ok(!page.finalUnavailable);
      assert.equal(page.result.waitingFor, "retry");
      assert.equal(page.result.score, null);
      assert.equal(page.items[0].state, "unavailable");
      assert.equal(page.items[0].score, null);
      outage.mock.restore();
      const refreshed = await ok(await withResult(id, second));
      assert.equal(refreshed.result.score, 0);
      assert.equal(
        refreshed.result.finalResult.score,
        policy === "best" ? 1 : 0,
      );
      assert.equal(refreshed.result.waitingFor, undefined);
    },
  );
}

test("legacy numbers and incomplete correction notes are not guessed in the student result", async (t) => {
  const f = await fixture(t, "instant");
  const first = await f.submit();
  const fields = f.db.get(current(f.id)).fields;
  delete fields.attemptNumber;
  fields.correction = {
    mapValue: {
      fields: { before: { integerValue: "0" }, reason: str("private note") },
    },
  };
  const page = await ok(await withResult(f.id, first));
  assert.equal(page.result.score, 1);
  assert.equal(page.result.attemptNumber, undefined);
  assert.equal(page.result.finalResult.attemptNumber, undefined);
  assert.doesNotMatch(JSON.stringify(page.result), /correction|private note/);
  assert.deepEqual(
    page.result,
    await ok(await f.start(f.id, "a", "&result=1")),
  );
});

test("saved question and option order are used for multiple choices with partial and full matches", () => {
  const ids = (items) => ({ arrayValue: { values: items.map(str) } });
  const entries = (items) => ({
    arrayValue: { values: items.map((fields) => ({ mapValue: { fields } })) },
  });
  const options = entries(
    ["a", "b", "c"].map((id) => ({ id: str(id), text: str(id.toUpperCase()) })),
  );
  const content = {
    questions: entries(
      ["q1", "q2"].map((id) => ({
        id: str(id),
        text: str(id),
        type: str("multiple"),
        options,
      })),
    ),
  };
  const key = {
    answers: {
      mapValue: { fields: { q1: ids(["a", "c"]), q2: ids(["a", "b"]) } },
    },
  };
  const sheet = {
    status: str("submitted"),
    score: { integerValue: "1" },
    total: { integerValue: "2" },
    order: entries(
      ["q2", "q1"].map((id) => ({
        id: str(id),
        options: ids(["c", "b", "a"]),
      })),
    ),
    answers: { mapValue: { fields: { q1: ids(["c"]), q2: ids(["b", "a"]) } } },
  };
  const rows = reviewAnswers(content, key, sheet, {});
  assert.deepEqual(
    rows.map((r) => [r.id, r.state]),
    [
      ["q2", "correct"],
      ["q1", "wrong"],
    ],
  );
  assert.deepEqual(
    rows[0].options.map((o) => o.text),
    ["C", "B", "A"],
  );
  delete sheet.order.arrayValue.values[0].mapValue.fields.options;
  assert.equal(reviewAnswers(content, key, sheet, {}), null);
});

test("list and detail each pin all subsequent database reads to the first server snapshot", async (t) => {
  const f = await fixture(t, "afterAll");
  const { id } = f;
  const old = await f.submit();
  await ok(await f.retake(id, "a"));
  await f.submit(false);
  f.at("11:00");
  const send = globalThis.fetch;
  let reads = 0,
    snapshot;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    assert.ok(
      url.endsWith(":batchGet") ||
        url.endsWith(":runQuery") ||
        url.endsWith(":runAggregationQuery"),
    );
    const response = await send(url, init);
    if (body.documents?.[0].endsWith("/tests/" + id)) {
      assert.equal(body.readTime, undefined);
      snapshot = iso(reads === 0 ? "11:00" : "11:01");
      const rows = await response.json();
      rows[0].readTime = snapshot;
      return Response.json(rows);
    }
    assert.ok(snapshot);
    assert.equal(body.readTime, snapshot);
    reads++;
    return response;
  });
  const list = await ok(await teacher(id));
  assert.equal(list.items[1].attemptId, old);
  assert.equal(
    (await ok(await detail(id, list.items[1], list.revision))).attemptId,
    old,
  );
  assert.ok(reads >= 7);
  assert.equal(snapshot, iso("11:01"));
});

test("a manual round never publishes a hidden archive or leaks private fields in student history", async (t) => {
  const f = await fixture(t);
  const { id } = f;
  const first = await f.submit();
  const initial = await ok(await student(id));
  assert.deepEqual(initial.items, [
    { attemptId: first, number: 1, state: "pending", score: null },
  ]);
  assert.equal(initial.finalResult, null);
  f.at("11:00");
  await ok(await f.retake(id, "a", { reason: "maxfiy sabab" }));
  const second = await f.submit(false);
  await ok(await f.release(id));
  await ok(await f.retake(id, "a"));
  const third = await f.submit();
  const raw = f.db.get(current(id)).fields;
  raw.correction = {
    mapValue: {
      fields: {
        before: { integerValue: "0" },
        after: { integerValue: "1" },
        reason: str("maxfiy tuzatish"),
      },
    },
  };
  const response = await student(id);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  const visible = await ok(response);
  assert.deepEqual(visible.items, [
    { number: 3, attemptId: third, state: "pending", score: null },
    { number: 2, attemptId: second, state: "released", score: 0, total: 1 },
    { number: 1, attemptId: first, state: "unreleased", score: null },
  ]);
  assert.deepEqual(visible.finalResult, {
    attemptId: second,
    score: 0,
    total: 1,
  });
  assert.doesNotMatch(
    JSON.stringify(visible),
    /maxfiy|correction|answers|correct|keyVersion|reason|permission|leaves|archiveId|stagedGrade|deviceId/i,
  );
  const review = await ok(await teacher(id));
  assert.deepEqual(
    review.items.map((i) => i.score),
    [1, 0, 1],
  );
  assert.deepEqual(review.finalResult, visible.finalResult);
  assert.equal(
    (await ok(await detail(id, review.items[2]))).answers[0].state,
    "correct",
  );
  await ok(await f.release(id));
  const updated = await ok(await student(id));
  assert.equal(updated.finalResult.attemptId, third);
  assert.equal(updated.items[2].score, null);
});

for (const mode of ["instant", "afterClose", "afterAll"]) {
  test(
    mode +
      " history checks the time and group without submitting or publishing on read",
    async (t) => {
      const f = await fixture(t, mode);
      const { id } = f;
      await f.submit();
      f.at("10:55");
      await ok(await f.start(id, "b"));
      const testDoc = structuredClone(f.db.get("tests/" + id));
      const peer = structuredClone(f.db.get("attempts/" + id + "_b"));
      const score = async () => (await ok(await student(id))).items[0].score;
      assert.equal(await score(), mode === "instant" ? 1 : null);
      f.at("11:00");
      assert.equal(await score(), mode === "afterAll" ? null : 1);
      assert.deepEqual(f.db.get("tests/" + id), testDoc);
      assert.deepEqual(f.db.get("attempts/" + id + "_b"), peer);
      await ok(await f.finish(id, "b"));
      assert.equal(await score(), 1);
      assert.deepEqual(
        (await ok(await teacher(id))).finalResult,
        (await ok(await student(id))).finalResult,
      );
    },
  );
}

test("a teacher sees the selected sheet's order, manual time, flags, extensions and used permission, never the next grant", async (t) => {
  const f = await fixture(t, "instant");
  const { id } = f;
  const first = await f.submit();
  await ok(await f.retake(id, "a", { reason: "Ikkinchi imkoniyat" }));
  const opened = await ok(await f.start(id));
  const second = opened.attemptId;
  const q = opened.questions[0];
  for (let i = 0; i < 2; i++)
    await ok(
      await recordLeave(
        leaveEvent(req(id, undefined, "POST", "", second), i + 1),
        env,
        "a",
      ),
    );
  await ok(
    await recordLeave(
      leaveEvent(req(id, undefined, "POST", "", second), 3, "exit"),
      env,
      "a",
    ),
  );
  await ok(await f.extra(id, 6));
  await ok(await f.extra(id, 4));
  await ok(
    await saveAnswer(
      req(id, { questionId: q.id, optionIds: ["a"] }, "PUT", "", second),
      env,
      "a",
    ),
  );
  f.at("10:18", 301);
  await ok(await f.finish(id));
  await ok(await f.retake(id, "a", { reason: "Uchinchi imkoniyat" }));
  const third = await f.submit(false);
  const summary = await ok(
    await handleResults(req(id, undefined, "GET", "&summary=1"), env, "owner"),
  );
  assert.equal(summary.students[0].historyCount, 3);
  assert.equal(summary.students[0].previous, undefined);
  const page = await ok(await teacher(id));
  assert.deepEqual(
    page.items.map((r) => r.attemptId),
    [third, second, first],
  );
  assert.equal(page.finalResult.attemptId, first);
  const row = page.items[1];
  assert.equal(row.startedAt, iso("10:10"));
  assert.equal(row.submittedAt, "2032-10-05T10:18:00.301Z");
  assert.equal(row.elapsedMs, 8 * minute + 301);
  assert.equal(row.finishReason, "manual");
  assert.equal(row.answers, undefined);
  const data = await ok(await detail(id, row, page.revision));
  assert.equal(data.attemptId, second);
  assert.equal(data.leaves, 2);
  assert.equal(data.exits, 1);
  assert.equal(data.extraMinutes, 10);
  assert.equal(data.permissionReason, "Ikkinchi imkoniyat");
  assert.equal(data.permissionType, "retake");
  assert.deepEqual(data.answers[0].options, q.options);
  assert.deepEqual(data.answers[0].correct, ["b"]);
  assert.deepEqual(data.answers[0].chosen, ["a"]);
  assert.equal(data.answers[0].state, "wrong");
  const latest = await ok(await detail(id, page.items[0]));
  assert.equal(latest.answers[0].state, "blank");
  assert.equal(latest.permissionReason, "Uchinchi imkoniyat");
  assert.equal(latest.extraMinutes, null);
  assert.equal(latest.leaves, null);
  assert.equal(latest.exits, null);
  assert.equal(
    (await ok(await detail(id, page.items[2]))).permissionReason,
    undefined,
  );
});

test("an expired active attempt is read-only until graded and the review uses the real deadline, not grading time", async (t) => {
  const f = await fixture(t, "instant");
  const { id } = f;
  const first = await f.submit();
  await ok(await f.retake(id, "a"));
  const active = await ok(await f.start(id));
  await ok(await f.extra(id, 5));
  const row = (await ok(await teacher(id))).items[0];
  assert.equal(row.state, "active");
  assert.equal(row.canReview, false);
  assert.equal((await detail(id, row)).status, 409);
  const result = await ok(await student(id));
  assert.equal(result.finalResult.attemptId, first);
  assert.equal(result.items[0].score, null);
  f.at("11:45");
  const late = await ok(await teacher(id));
  assert.equal(late.items[0].state, "expired");
  assert.equal(f.db.get(current(id)).fields.status.stringValue, "active");
  await ok(await f.finish(id));
  const after = (await ok(await teacher(id))).items[0];
  assert.equal(after.attemptId, active.attemptId);
  assert.equal(after.finishReason, "expired");
  assert.equal(after.submittedAt, iso("10:45"));
  assert.equal(after.elapsedMs, 35 * minute);
  assert.equal((await detail(id, after, late.revision)).status, 412);
});

test("roles, ownership, membership, path, attempt identity and the read-only boundary are enforced", async (t) => {
  const f = await fixture(t, "instant");
  const { id } = f;
  const old = await f.submit();
  await ok(await f.retake(id, "a"));
  const fresh = await f.submit(false);
  await f.submit(true, "b");
  const before = structuredClone(f.db.get(archive(old)));
  const raw = "&detail=1&archiveId=" + old;
  assert.equal((await student(id, "&studentId=a", "b")).status, 404);
  assert.equal((await student(id, raw, "a", old)).status, 404);
  assert.equal((await student(id, "", "b", fresh)).status, 412);
  assert.equal((await teacher(id, raw, old, "stranger")).status, 404);
  assert.equal((await teacher(id, raw, old, "owner", "b")).status, 404);
  assert.equal((await teacher(id, raw)).status, 412);
  assert.equal((await teacher(id, raw, fresh)).status, 412);
  assert.equal((await teacher(id, "&detail=1", old)).status, 412);
  assert.equal(
    (await teacher(id, "&detail=1&archiveId=..%2FtestKeys%2F" + id, old))
      .status,
    404,
  );
  f.at("09:00");
  const other = await f.make("full");
  assert.equal((await teacher(other, raw, old)).status, 404);
  f.at("10:12");
  assert.equal(
    (await finishAttempt(req(id, undefined, "PATCH", raw, old), env, "a"))
      .status,
    412,
  );
  assert.equal(
    (await saveAnswer(req(id, {}, "PUT", raw, old), env, "a")).status,
    412,
  );
  for (const role of ["teacher", "student"]) {
    const url = "https://quiz.invalid/api/" + role + "/history?testId=" + id;
    assert.equal((await worker.fetch(new Request(url), env)).status, 401);
    assert.equal(
      (await worker.fetch(new Request(url, { method: "POST" }), env)).status,
      404,
    );
  }
  const group = f.db.get("tests/" + id).fields.groupId.stringValue;
  f.db.get("groups/" + group + "/members/a").fields.status = str("removed");
  assert.equal((await student(id)).status, 404);
  assert.equal((await teacher(id, raw, old)).status, 200);
  assert.deepEqual(f.db.get(archive(old)), before);
  f.db.get("groups/" + group + "/members/a").fields.status = str("approved");
  await ok(await f.cancel(id));
  assert.equal((await student(id)).status, 404);
  assert.equal((await teacher(id, raw, old)).status, 200);
});

for (const policy of ["best", "latest"]) {
  test(
    policy +
      " stays consistent over three pages of same-millisecond attempts, stale cursors are rejected",
    async (t) => {
      const f = await fixture(t, "instant", policy);
      const { id } = f;
      const ids = [];
      for (let i = 0; i < 24; i++) {
        if (i) await ok(await f.retake(id, "a"));
        ids.push(await f.submit(i < 2));
      }
      const queries = [];
      const send = globalThis.fetch;
      const spy = t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body);
        if (body.structuredQuery) queries.push(body.structuredQuery);
        return send(url, init);
      });
      const first = await ok(await student(id));
      assert.equal(first.count, 24);
      assert.equal(
        first.finalResult.attemptId,
        policy === "best" ? ids[0] : ids.at(-1),
      );
      const second = await ok(await student(id, next(first)));
      const third = await ok(await student(id, next(second)));
      assert.equal(third.nextCursor, null);
      const rows = [...first.items, ...second.items, ...third.items];
      assert.equal(rows.length, 24);
      assert.deepEqual(
        rows.map((r) => r.attemptId),
        ids.reverse(),
      );
      assert.deepEqual(
        rows.map((r) => r.number),
        Array.from({ length: 24 }, (_, i) => 24 - i),
      );
      assert.equal(queries.filter((q) => q.limit === 11).length, 3);
      assert.equal(
        queries.filter((q) => !q.limit).length,
        policy === "best" ? 1 : 0,
      );
      for (const query of queries)
        assert.ok(
          !query.select.fields.some((f) =>
            ["answers", "order", "deviceId"].includes(f.fieldPath),
          ),
        );
      spy.mock.restore();
      const teacherPage = await ok(await teacher(id));
      const previous = await ok(await teacher(id, next(teacherPage)));
      assert.equal(previous.items[0].number, 20);
      assert.equal(
        (await ok(await detail(id, previous.items[0], teacherPage.revision)))
          .attemptId,
        ids[4],
      );
      assert.equal((await student(id, "&cursor=0")).status, 412);
      assert.equal(
        (await student(id, next(first).replace("cursor=1", "cursor=99")))
          .status,
        412,
      );
      await ok(await f.retake(id, "a"));
      await ok(await f.start(id));
      assert.equal((await student(id, next(first))).status, 412);
      assert.equal(
        (await detail(id, previous.items[0], teacherPage.revision)).status,
        412,
      );
    },
  );
}

test("legacy archives with no current sheet, release marker, saved order or timestamps are never reconstructed from guesses", async (t) => {
  const f = await fixture(t);
  const { id } = f;
  delete f.db.get("tests/" + id).fields.historyPageSize;
  const old = {
    testId: str(id),
    studentId: str("a"),
    status: str("submitted"),
    score: { integerValue: "1" },
    total: { integerValue: "1" },
  };
  f.db.put("attemptHistory/old-one", old);
  f.db.put("attemptHistory/old-two", old);
  const page = await ok(await teacher(id));
  assert.equal(page.count, 2);
  for (const row of page.items) {
    assert.equal(row.attemptId, "history-" + row.archiveId);
    assert.equal(row.elapsedMs, null);
    assert.equal(row.number, null);
    assert.equal(row.finishReason, null);
    assert.equal(row.state, "unknown");
    assert.equal(row.score, 1);
    const data = await ok(await detail(id, row));
    assert.equal(data.answers, null);
    assert.equal(data.keyVersion, null);
    assert.equal(data.leaves, null);
    assert.equal(data.extraMinutes, null);
  }
  assert.equal((await f.results(id))[0].historyCount, 2);
  await f.submit(false);
  f.at("11:00");
  await ok(await f.release(id));
  const visible = await ok(await student(id));
  assert.deepEqual(
    visible.items.map((i) => i.score),
    [0, null, null],
  );
  assert.equal(visible.finalResult.score, 0);
});

test("a pre-numbering test respects the archive chain across equal dates and unrecorded releases stay hidden", async (t) => {
  const f = await fixture(t, "instant");
  const { id } = f;
  delete f.db.get("tests/" + id).fields.historyPageSize;
  const one = await f.submit();
  await ok(await f.retake(id, "a"));
  const two = await f.submit(false);
  await ok(await f.retake(id, "a"));
  const three = await f.submit();
  const page = await ok(await student(id));
  assert.deepEqual(
    page.items.map((i) => i.attemptId),
    [three, two, one],
  );
  assert.equal(page.finalResult.attemptId, one);
  delete f.db.get(archive(one)).fields.releasedAtArchive;
  const broken = await ok(await student(id));
  assert.equal(broken.finalUnavailable, true);
  assert.equal(broken.finalResult, null);
  assert.equal(broken.items[2].state, "unknown");
  assert.equal(broken.items[2].score, null);
});

test("a mismatched key version hides stale scores, corrections and teacher answer comparisons", async (t) => {
  const f = await fixture(t, "instant");
  const { id } = f;
  await f.submit();
  f.db.get("tests/" + id).fields.keyVersion = { integerValue: "2" };
  const page = await ok(await student(id));
  assert.equal(page.finalUnavailable, true);
  assert.equal(page.finalResult, null);
  assert.equal(page.items[0].score, null);
  const row = (await ok(await teacher(id))).items[0];
  assert.equal((await ok(await detail(id, row))).answers, null);
});
