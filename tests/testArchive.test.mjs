import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, req, iso } from "./quiz.mjs";

const { handleTest, listTests } = await import("../worker/tests.ts");
const { controlTest } = await import("../worker/testControl.ts");
const { handleResults } = await import("../worker/results.ts");
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const { studentAnalysis } = await import("../worker/studentAnalysis.ts");
const { handleKey } = await import("../worker/answerKey.ts");
const { listQuestions, questionHistory } = await import(
  "../worker/questions.ts"
);

const teacher = "owner";
const text = (stringValue) => ({ stringValue });
const stored = (f, id) => f.db.get("tests/" + id);
const move = (
  f,
  id,
  action = "archive",
  revision = stored(f, id).updateTime,
  owner = teacher,
) => controlTest(req(id, { action, revision }, "PATCH"), env, owner);
const remove = (f, id, owner = teacher) => {
  const request = req(id, undefined, "DELETE");
  request.headers.set("X-Draft-Revision", stored(f, id).updateTime);
  return handleTest(request, env, owner);
};
const archive = async (after = "", owner = teacher) =>
  ok(
    await listTests(
      env,
      owner,
      new URLSearchParams("archive=1" + (after ? "&after=" + after : "")),
    ),
  );
const report = (id) =>
  handleResults(
    req(id, undefined, "POST", "&summary=1&confirmRelease=1"),
    env,
    teacher,
  ).then(ok);
async function submit(f, id) {
  await ok(await f.start(id));
  await ok(await f.answer(id));
  return ok(await f.finish(id));
}
const result = (f, id) => f.start(id, "a", "&result=1").then(ok);

test("only an owned draft can be deleted; publication, cancellation and archiving never re-enable deletion", async (t) => {
  const f = await setup(t);
  const { id } = await ok(await f.save("fixed"));
  assert.equal((await remove(f, id, "other")).status, 404);
  assert.equal((await move(f, id)).status, 409);
  await ok(await remove(f, id));
  assert.equal(stored(f, id), undefined);
  const published = await f.make("fixed");
  assert.equal((await remove(f, published)).status, 409);
  await ok(await f.cancel(published));
  assert.equal((await remove(f, published)).status, 409);
  await ok(await move(f, published));
  assert.equal((await remove(f, published)).status, 409);
  await ok(await move(f, published, "restore"));
  assert.equal(stored(f, published).fields.status.stringValue, "cancelled");
  assert.ok(f.db.get("testContent/" + published));
  assert.ok(f.db.get("testKeys/" + published));
});

for (const policy of ["instant", "afterClose", "manual", "afterAll"]) {
  test(
    policy +
      " keeps the student's released score and cannot be published by archiving",
    async (t) => {
      const f = await setup(t, policy, "best", "full");
      const id = await f.make("fixed");
      f.at("10:15");
      await submit(f, id);
      f.at("11:00");
      if (policy === "manual" || policy === "afterAll") {
        const old = structuredClone(stored(f, id));
        assert.equal((await move(f, id)).status, 409);
        assert.deepEqual(stored(f, id), old);
        if (policy === "manual") await ok(await f.release(id));
        else await report(id);
      }
      const before = await result(f, id);
      const attempts = structuredClone(f.db.get("attempts/" + id + "_a"));
      const list = await f.list();
      const fields = structuredClone(stored(f, id).fields);
      await ok(await move(f, id));
      assert.deepEqual(await ok(await f.all()), []);
      const page = await archive();
      assert.equal(page.items[0].id, id);
      assert.equal(page.items[0].phase, "archived");
      assert.equal(page.items[0].archivedAt, iso("11:00"));
      assert.deepEqual(await f.list(), list);
      assert.deepEqual(await result(f, id), before);
      const review = await report(id);
      assert.equal(review.archived, true);
      assert.equal(review.students[0].score, 1);
      assert.equal(review.analysis.revision, null);
      assert.equal(review.canPublish, false);
      assert.equal(review.permissionSnapshot, undefined);
      assert.deepEqual(f.db.get("attempts/" + id + "_a"), attempts);
      await ok(await move(f, id, "restore"));
      assert.deepEqual(stored(f, id).fields, {
        ...fields,
        scheduleCount: {
          integerValue: String(Number(fields.scheduleCount.integerValue) + 2),
        },
      });
      assert.equal((await ok(await f.all()))[0].phase, "finished");
      assert.deepEqual(await result(f, id), before);
      assert.equal((await archive()).items.length, 0);
    },
  );
}

test("old and current attempts keep their analysis and question bank history through archive and restore", async (t) => {
  const f = await setup(t, "instant", "best", "full");
  const id = await f.make("fixed");
  f.at("10:05");
  const first = await submit(f, id);
  await ok(await f.retake(id, "a"));
  const second = await submit(f, id);
  f.at("11:30");
  await ok(
    await openAnalysis(req(id, (await f.review(id)).analysis), env, teacher),
  );
  const history = async () =>
    (
      await ok(
        await attemptHistory(req(id, undefined, "GET"), env, "student", "a"),
      )
    ).items;
  const read = (attemptId) =>
    studentAnalysis(
      req(id, undefined, "GET", "&version=1", attemptId),
      env,
      "a",
    ).then(ok);
  const before = await history();
  const analyses = await Promise.all([
    read(first.attemptId),
    read(second.attemptId),
  ]);
  for (const action of ["archive", "restore"]) {
    await ok(await move(f, id, action));
    assert.deepEqual(await history(), before);
    assert.deepEqual(
      await Promise.all([read(first.attemptId), read(second.attemptId)]),
      analyses,
    );
    assert.equal((await result(f, id)).finalResult.attemptId, first.attemptId);
    const {
      questions: [q],
      snapshot,
    } = await ok(await listQuestions(env, teacher, true));
    const request = req("", undefined, "GET", "&history=" + q.id);
    request.headers.set("X-Question-Revision", q.revision);
    request.headers.set("X-Usage-Snapshot", encodeURIComponent(snapshot));
    const [source] = (await ok(await questionHistory(request, env, teacher)))
      .items;
    assert.equal(source.status, "published");
    assert.equal(source.testId, id);
    assert.ok(source.openedAt);
    assert.equal((await f.edit(id, "12:00")).status, 409);
  }
});

test("cancelled sessions and permissions stay cancelled, even after restore", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("full");
  f.at("10:45");
  await ok(await f.start(id));
  f.at("11:01");
  await ok(await f.retake(id, "b"));
  await ok(await f.cancel(id, "Bekor qilish sababi"));
  const before = await f.review(id);
  for (const action of ["archive", "restore"]) {
    await ok(await move(f, id, action));
    assert.deepEqual(await f.list(), []);
    const current = await f.review(id);
    assert.equal(current.cancelled, true);
    assert.equal(current.cancelReason, before.cancelReason);
    assert.deepEqual(current.students, before.students);
    assert.equal((await f.start(id, "b")).status, 404);
  }
});

test("scheduled, open, still running and pending grading tests cannot move", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("full");
  for (const time of ["09:00", "10:50"]) {
    f.at(time);
    assert.equal((await move(f, id)).status, 409);
  }
  await ok(await f.start(id));
  for (const time of ["11:00", "11:21"]) {
    f.at(time);
    assert.equal((await move(f, id)).status, 409);
    assert.equal(stored(f, id).fields.status.stringValue, "published");
  }
  await f.review(id);
  await ok(await move(f, id));
});

test("an unused permission blocks archiving until it expires, including legacy permissions", async (t) => {
  const f = await setup(t, "afterClose");
  const id = await f.make("fixed");
  f.at("11:01");
  await ok(await f.retake(id, "a"));
  const path = "permissions/" + id + "_a";
  assert.equal((await move(f, id)).status, 409);
  const slot = f.db.get(path).fields;
  delete slot.permissionId;
  delete slot.status;
  assert.equal((await move(f, id)).status, 409);
  f.at("11:01", 86400000);
  await ok(await move(f, id));
  assert.equal((await f.list())[0].state, "missed");
});

test("unverified grades and unfinished key reviews stay on the main list", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:12");
  await submit(f, id);
  f.at("11:10");
  const sheet = f.db.get("attempts/" + id + "_a").fields;
  sheet.needsGradeReview = { booleanValue: true };
  assert.equal((await move(f, id)).status, 409);
  delete sheet.needsGradeReview;
  sheet.score.integerValue = "42";
  assert.equal((await move(f, id)).status, 409);
  sheet.score.integerValue = "1";
  for (const phase of ["previewing", "ready", "running", "unknown"]) {
    f.db.put("regradeJobs/" + id, { status: text(phase) });
    assert.equal((await move(f, id)).status, phase === "unknown" ? 503 : 409);
  }
  f.db.put("regradeJobs/" + id, { status: text("done") });
  await ok(await move(f, id));
});

test("an archive is read only, revision-bound and private to its teacher", async (t) => {
  const f = await setup(t, "instant", "latest", "full");
  const id = await f.make("fixed");
  f.at("10:10");
  await submit(f, id);
  f.at("11:10");
  const old = stored(f, id).updateTime;
  const preview = (await f.review(id)).analysis;
  assert.equal((await move(f, id, "archive", old, "other")).status, 404);
  assert.equal((await move(f, id, "archive", null)).status, 409);
  assert.equal((await move(f, id, "restore")).status, 409);
  await ok(await move(f, id));
  const archived = structuredClone(stored(f, id));
  assert.deepEqual(await archive("", "other"), { items: [], next: null });
  assert.equal(
    (await move(f, id, "restore", archived.updateTime, "other")).status,
    404,
  );
  assert.equal((await move(f, id, "restore", old)).status, 409);
  assert.equal((await move(f, id)).status, 409);
  assert.equal((await f.cancel(id)).status, 409);
  assert.equal((await f.edit(id, "12:00")).status, 409);
  assert.equal((await f.retake(id, "a")).status, 409);
  assert.equal((await f.retake(id, "b")).status, 409);
  assert.equal((await f.release(id)).status, 409);
  assert.equal(
    (await openAnalysis(req(id, preview), env, teacher)).status,
    409,
  );
  assert.equal(
    (await handleKey(req(id, { action: "preview" }), env, teacher)).status,
    409,
  );
  assert.equal(
    (await ok(await handleKey(req(id, undefined, "GET"), env, teacher)))
      .archived,
    true,
  );
  assert.equal((await f.start(id, "b")).status, 409);
  assert.deepEqual(stored(f, id), archived);
  await ok(await move(f, id, "restore"));
  assert.equal((await move(f, id, "archive", old)).status, 409);
  await ok(await f.retake(id, "b"));
});

test("a concurrent grant or a partial Firestore stream cannot leave a partially archived test", async (t) => {
  const f = await setup(t, "afterClose");
  const id = await f.make("fixed");
  f.at("11:10");
  const old = structuredClone(stored(f, id));
  const original = fetch;
  let mode = "fail";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (
      mode === "fail" &&
      body.structuredQuery?.from[0].collectionId === "permissions"
    )
      return Response.json([{ error: { code: 503 } }]);
    if (
      mode === "grant" &&
      body.writes?.some(
        (w) => w.update?.fields?.status?.stringValue === "archived",
      )
    ) {
      mode = "normal";
      await ok(await f.retake(id, "b"));
    }
    return original(url, init);
  });
  assert.equal((await move(f, id)).status, 503);
  mode = "grant";
  assert.equal((await move(f, id)).status, 409);
  assert.deepEqual(stored(f, id), old);
  assert.equal((await f.list("b"))[0].permissionType, "makeup");
});

test("main list filters on the server, archive pages use a bounded cursor and stay separate by owner", async (t) => {
  const f = await setup(t);
  const { id } = await ok(await f.save("fixed"));
  const ids = Array.from({ length: 41 }, () => crypto.randomUUID()).sort();
  for (const archived of ids)
    f.db.put("tests/" + archived, {
      ...stored(f, id).fields,
      status: text("archived"),
      archive: {
        mapValue: {
          fields: {
            status: text("published"),
            at: { timestampValue: iso("11:00") },
          },
        },
      },
    });
  const before = fetch.mock.calls.length;
  assert.deepEqual(
    (await ok(await f.all())).map((r) => r.id),
    [id],
  );
  const first = await archive(),
    second = await archive(first.next),
    third = await archive(second.next);
  assert.deepEqual(
    [first.items.length, second.items.length, third.items.length],
    [20, 20, 1],
  );
  assert.deepEqual(
    [...first.items, ...second.items, ...third.items].map((t) => t.id),
    ids,
  );
  assert.equal(third.next, null);
  const queries = fetch.mock.calls
    .slice(before)
    .map((c) => JSON.parse(c.arguments[1].body).structuredQuery);
  assert.equal(queries.length, 4);
  assert.ok(
    queries[0].where.compositeFilter.filters.some(
      ({ fieldFilter }) =>
        fieldFilter.field.fieldPath === "status" && fieldFilter.op === "IN",
    ),
  );
  assert.ok(queries.slice(1).every((q) => q.limit === 21));
  assert.ok(
    queries[2].startAt.values[0].referenceValue.endsWith(
      "/tests/" + first.next,
    ),
  );
  for (const bad of ["archive=1&after=../users", "after=" + id, "archive=0"])
    assert.equal(
      (await listTests(env, teacher, new URLSearchParams(bad))).status,
      400,
    );
});

test("a missing IN index falls back to owner-scoped status queries at a single read time", async (t) => {
  const f = await setup(t, "instant");
  const { id: draft } = await ok(await f.save("fixed"));
  const open = await f.make("fixed"),
    other = await f.make("fixed"),
    cancelled = await f.make("fixed");
  await ok(await f.cancel(other));
  await ok(await move(f, other));
  await ok(await f.cancel(cancelled));
  const original = fetch,
    reads = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body),
      q = body.structuredQuery;
    if (q?.from[0].collectionId === "tests") {
      const filters = q.where.compositeFilter.filters.map((f) => f.fieldFilter);
      const status = filters.find((f) => f.field.fieldPath === "status");
      if (status.op === "IN")
        return Response.json(
          {
            error: {
              status: "FAILED_PRECONDITION",
              message: "The query requires an index",
            },
          },
          { status: 400 },
        );
      assert.equal(
        filters.find((f) => f.field.fieldPath === "teacherId").value
          .stringValue,
        teacher,
      );
      reads.push([status.value.stringValue, body.readTime]);
    }
    return original(url, init);
  });
  const rows = await ok(await f.all());
  assert.deepEqual(
    rows.map((r) => r.id).sort(),
    [draft, open, cancelled].sort(),
  );
  assert.deepEqual(reads, [
    ["draft", undefined],
    ["published", iso("09:00")],
    ["cancelled", iso("09:00")],
  ]);
});

test("a reviewed extension keeps its deadline and audit events across archive and restore", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:40");
  await ok(await f.edit(id, "12:00"));
  f.at("11:10");
  assert.equal((await move(f, id)).status, 409);
  f.at("12:01");
  const before = fetch.mock.calls.length;
  await ok(await move(f, id));
  await ok(await move(f, id, "restore"));
  const events = fetch.mock.calls
    .slice(before)
    .flatMap((call) => JSON.parse(call.arguments[1].body).writes ?? [])
    .filter((w) => w.update?.name.includes("/auditLog/"))
    .map((w) => w.update.fields);
  assert.deepEqual(
    events.map((e) => [
      e.action.stringValue,
      e.previousStatus.stringValue,
      e.nextStatus.stringValue,
    ]),
    [
      ["test:archive", "published", "archived"],
      ["test:restore", "archived", "published"],
    ],
  );
  assert.ok(
    events.every(
      (e) => e.testId.stringValue === id && e.teacherId.stringValue === teacher,
    ),
  );
  assert.equal(stored(f, id).fields.closesAt.timestampValue, iso("12:00"));
  assert.equal(stored(f, id).fields.scheduleBoundary, undefined);
  assert.equal((await ok(await f.all()))[0].phase, "finished");
});

test("a malformed live permission cannot be mistaken for an expired one", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("11:30");
  await ok(await f.retake(id, "a"));
  const slot = f.db.get("permissions/" + id + "_a").fields;
  delete slot.expiresAt;
  assert.equal((await move(f, id)).status, 503);
  assert.equal(stored(f, id).fields.status.stringValue, "published");
});
