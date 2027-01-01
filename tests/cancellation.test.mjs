import test from "node:test";
import assert from "node:assert/strict";
import { setup, req, ok, iso } from "./quiz.mjs";
import { env } from "./firestore.mjs";

const { controlTest } = await import("../worker/testControl.ts");
const { handleResults } = await import("../worker/results.ts");
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { permissionHistory } = await import("../worker/permissionHistory.ts");
const { handleMembers } = await import("../worker/members.ts");
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const { handleKey } = await import("../worker/answerKey.ts");

const owner = "owner";
const doc = (f, id) => f.db.get("tests/" + id);
const send = (id, fields, uid = owner) =>
  controlTest(req(id, { action: "cancel", ...fields }, "PATCH"), env, uid);
const preview = (f, id) =>
  send(id, { preview: true, revision: doc(f, id).updateTime }).then(ok);
const confirm = (
  f,
  id,
  { confirmation },
  reason = "Guruh noto‘g‘ri tanlangan",
) => send(id, { revision: doc(f, id).updateTime, confirmation, reason });
const summary = (id) =>
  handleResults(
    req(id, undefined, "POST", "&summary=1&confirmRelease=1"),
    env,
    owner,
  ).then(ok);
const history = (f, id, uid = "a") =>
  attemptHistory(
    req(
      id,
      undefined,
      "POST",
      "&studentId=" + uid + "&confirmRelease=1",
      f.activeId(id, uid),
    ),
    env,
    "teacher",
    owner,
  ).then(ok);
const events = async (f, id, uid = "a") => {
  const { revision } = await history(f, id, uid);
  return ok(
    await attemptHistory(
      req(
        id,
        undefined,
        "GET",
        "&studentId=" +
          uid +
          "&events=1&revision=" +
          encodeURIComponent(revision),
        f.activeId(id, uid),
      ),
      env,
      "teacher",
      owner,
    ),
  );
};
const permissions = (id, row) =>
  permissionHistory(
    req(
      id,
      undefined,
      "GET",
      "&studentId=" +
        row.uid +
        "&revision=" +
        encodeURIComponent(row.permissionRevision),
    ),
    env,
    owner,
  );
async function submit(f, id, uid = "a") {
  await ok(await f.start(id, uid));
  await ok(await f.answer(id, uid));
  await ok(await f.finish(id, uid));
}

test("cancellation binds the preview to the owner, test and version and records a required private reason atomically", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  const other = await f.make("full");
  const original = doc(f, id);
  const revision = original.updateTime;
  const sendDb = globalThis.fetch,
    commits = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(":commit")) commits.push(JSON.parse(init.body));
    return sendDb(url, init);
  });
  assert.equal(
    (await send(id, { preview: true, revision }, "stranger")).status,
    404,
  );
  assert.equal((await send(id, {})).status, 409);
  assert.equal((await send(id, { revision, reason: "x" })).status, 409);
  const details = await preview(f, id);
  assert.equal(details.groupName, "G");
  assert.equal(details.active, 0);
  assert.equal((await confirm(f, other, details)).status, 409);
  assert.equal(
    (await confirm(f, id, { confirmation: details.confirmation + "x" })).status,
    409,
  );
  for (const reason of [" ", "\n", null, {}, "x".repeat(501)]) {
    assert.equal((await confirm(f, id, details, reason)).status, 400);
  }
  assert.equal(commits.length, 0);
  assert.deepEqual(doc(f, id), original);
  f.at("09:25");
  await ok(await confirm(f, id, details, "  Ichki sabab  "));
  assert.equal(commits.length, 1);
  assert.ok(commits[0].transaction);
  assert.equal(commits[0].writes.length, 3);
  assert.deepEqual(commits[0].writes[1].updateMask.fieldPaths, [
    "scheduleRevision",
  ]);
  const audit = commits[0].writes[2].update.fields;
  const { fields } = doc(f, id);
  assert.equal(fields.cancelReason.stringValue, "Ichki sabab");
  assert.equal(fields.cancelledBy.stringValue, owner);
  assert.equal(fields.cancelledAt.timestampValue, iso("09:25"));
  assert.equal(fields.closesAt.timestampValue, iso("11:00"));
  assert.equal(audit.action.stringValue, "test:cancel");
  assert.deepEqual(audit.at, fields.cancelledAt);
  assert.deepEqual(audit.reason, fields.cancelReason);
  assert.equal((await confirm(f, id, details)).ok, false);
  assert.equal(commits.length, 1);
  assert.equal((await f.review(id)).cancelReason, "Ichki sabab");
  assert.equal(
    (await ok(await f.all())).find((x) => x.id === id).cancelledAt,
    iso("09:25"),
  );
  assert.equal(JSON.stringify(await f.list()).includes("Ichki sabab"), false);
});

for (const [mode, at, released] of [
  ["afterClose", "10:16", false],
  ["afterClose", "11:00", true],
  ["afterAll", "10:16", false],
  ["afterAll", "11:00", true],
  ["instant", "10:16", true],
  ["manual", "11:00", false],
]) {
  test(
    mode +
      " cancelled at " +
      at +
      " freezes the teacher report, events and final grade without any later publication",
    async (t) => {
      const f = await setup(t, mode, "latest", "full");
      const id = await f.make("fixed");
      f.at("10:15");
      await submit(f, id);
      f.at(at);
      const before = await preview(f, id);
      assert.equal(before.released, Number(released));
      assert.equal(before.hidden, Number(!released));
      await ok(await confirm(f, id, before));
      const revision = doc(f, id).updateTime;
      for (const when of [at, "11:05", "17:30"]) {
        f.at(when);
        const data = await summary(id);
        assert.equal(data.cancelled, true);
        assert.equal(data.canPublish, false);
        if (mode === "manual") {
          assert.equal(data.manual.revision, null);
          assert.equal(data.manual.pending, 0);
          assert.equal(data.manual.reason, "Test bekor qilingan.");
        } else assert.equal(data.manual, undefined);
        assert.equal(data.analysis.revision, null);
        assert.equal(data.students[0].released, released);
        assert.equal(data.students[0].score, 1);
        assert.equal(
          data.students[0].finalResult?.score ?? null,
          released ? 1 : null,
        );
        assert.equal(
          (await history(f, id)).items[0].state,
          released ? "released" : "unreleased",
        );
        const log = await events(f, id);
        assert.equal(log.items.length, Number(released));
        if (released)
          assert.equal(
            log.items[0].releasedAt,
            iso(mode === "instant" ? "10:15" : "11:00"),
          );
        assert.equal((await f.finish(id)).status, 404);
        assert.deepEqual(await f.list(), []);
        assert.equal(doc(f, id).updateTime, revision);
      }
    },
  );
}

test("active, extra time and expired sheets stop without overwriting answers, even after the grading deadline", async (t) => {
  const f = await setup(t, "afterAll");
  const id = await f.make("full");
  f.at("10:05");
  await ok(await f.start(id, "b"));
  f.at("10:40");
  await ok(await f.start(id));
  await ok(await f.extra(id, 15));
  await submit(f, id, "c");
  f.at("11:01");
  const details = await preview(f, id);
  assert.equal(details.active, 1);
  assert.equal(details.expired, 1);
  assert.equal(details.hidden, 1);
  await ok(await f.answer(id));
  const path = "attempts/" + id + "_a";
  const last = f.db.get(path);
  await ok(await confirm(f, id, details));
  for (const when of ["11:02", "15:00"]) {
    f.at(when);
    const data = await summary(id);
    assert.equal(data.gradingDeferred, false);
    for (const uid of ["a", "b"]) {
      const row = data.students.find((s) => s.uid === uid);
      assert.equal(row.state, "cancelled");
      assert.equal(row.score, null);
      assert.equal(row.timeRevision, undefined);
      assert.equal((await history(f, id, uid)).items[0].state, "cancelled");
    }
    assert.equal(data.students.find((s) => s.uid === "c").released, false);
  }
  assert.equal((await f.answer(id)).status, 404);
  assert.equal((await f.start(id)).status, 404);
  assert.equal((await f.extra(id, 5)).ok, false);
  assert.equal((await f.edit(id, "16:00")).ok, false);
  assert.deepEqual(f.db.get(path), last);
});

test("stale confirmations fail after a start, extension, submission, permission change, expiry, or automatic release", async (t) => {
  const f = await setup(t, "afterClose");
  const id = await f.make("fixed");
  f.at("10:05");
  const stale = async (change) => {
    const review = await preview(f, id);
    await change();
    assert.equal((await confirm(f, id, review)).status, 409);
    assert.equal(doc(f, id).fields.status.stringValue, "published");
  };
  await stale(() => f.start(id).then(ok));
  await stale(() => f.extra(id, 10).then(ok));
  await stale(() => f.finish(id).then(ok));
  await stale(() => f.retake(id, "a", { expiresAt: iso("10:30") }).then(ok));
  await stale(() => f.at("10:30"));
  await stale(() => f.at("11:00"));
  await stale(() => f.edit(id, "12:00").then(ok));
  const details = await preview(f, id);
  assert.equal(details.released, 1);
  await ok(await confirm(f, id, details));
  assert.equal((await events(f, id)).items[0].releasedAt, iso("11:00"));
  assert.equal(doc(f, id).fields.resultsRound.integerValue, "1");
});

test("permissions keep the cancellation-time status in the full report, summary and lazy history after removal", async (t) => {
  const f = await setup(t, "manual");
  const id = await f.make("full");
  f.at("11:01");
  for (const uid of ["a", "b", "c"])
    await ok(
      await f.retake(id, uid, {
        expiresAt: iso(uid === "b" ? "11:05" : "11:20"),
      }),
    );
  await ok(await f.retake(id, "c", { action: "revoke", reason: "Sabab" }));
  const old = (await summary(id)).students[0];
  f.at("11:05");
  const details = await preview(f, id);
  assert.equal(details.permissions, 1);
  const slot = "permissions/" + id + "_a";
  const original = f.db.get(slot);
  await ok(await confirm(f, id, details));
  assert.equal((await permissions(id, old)).status, 412);
  assert.equal((await f.start(id)).ok, false);
  assert.equal((await f.retake(id, "a")).ok, false);
  const group = doc(f, id).fields.groupId.stringValue;
  await ok(
    await handleMembers(
      req(
        "",
        {
          action: "remove",
          uid: "a",
          revision: f.db.get("groups/" + group + "/members/a").updateTime,
        },
        "POST",
        "&groupId=" + group,
      ),
      env,
      owner,
    ),
  );
  assert.deepEqual(f.db.get(slot), original);
  f.at("12:30");
  const data = await summary(id);
  assert.equal(data.nextExpiry, undefined);
  const full = await f.results(id);
  for (const [uid, status] of [
    ["a", "cancelled"],
    ["b", "expired"],
    ["c", "revoked"],
  ]) {
    const row = data.students.find((s) => s.uid === uid);
    assert.equal(row.permission.status, status);
    assert.equal(row.canGrant, undefined);
    assert.equal(full.find((s) => s.uid === uid).permission.status, status);
    const log = await ok(await permissions(id, row));
    assert.equal(log.items[0].status, status);
    assert.equal(log.items.length, 1);
  }
});

test("a cancelled retake retains the manual release and the original grade in the archive", async (t) => {
  const f = await setup(t, "manual", "best");
  const id = await f.make("full");
  f.at("10:15");
  await submit(f, id);
  f.at("11:01");
  await ok(await f.release(id));
  await ok(await f.retake(id, "a"));
  await ok(await f.start(id));
  await ok(await f.cancel(id));
  const report = await summary(id);
  assert.equal(report.manual.active, 0);
  assert.equal(report.manual.ungraded, 0);
  const row = report.students[0];
  assert.equal(row.permission.status, "used");
  assert.equal(row.state, "cancelled");
  assert.equal(row.finalResult.score, 1);
  const log = await history(f, id);
  assert.equal(log.cancelled, true);
  assert.deepEqual(
    log.items.map((r) => r.state),
    ["cancelled", "released"],
  );
  assert.equal((await events(f, id)).items[0].number, 1);
  assert.equal(
    (await attemptHistory(req(id, undefined, "GET"), env, "student", "a"))
      .status,
    404,
  );
});

test("cancellation after analysis keeps the exposure record and read-only key, without restoring student access", async (t) => {
  const f = await setup(t, "instant", "latest", "full");
  const id = await f.make("fixed");
  f.at("10:15");
  await submit(f, id);
  f.at("11:01");
  const { mode, revision } = (await f.review(id)).analysis;
  await ok(await openAnalysis(req(id, { mode, revision }), env, owner));
  const details = await preview(f, id);
  assert.equal(details.analysisOpened, true);
  await ok(await confirm(f, id, details));
  const data = await summary(id);
  assert.equal(data.analysis.openedAt, iso("11:01"));
  assert.equal(data.analysis.revision, null);
  assert.equal(data.students[0].released, true);
  const key = await ok(await handleKey(req(id, undefined, "GET"), env, owner));
  assert.equal(key.cancelled, true);
  assert.ok(key.blocked);
  assert.deepEqual(await f.list(), []);
});

for (const change of ["start", "grant", "submit", "storage"]) {
  test(
    "cancellation commits neither status nor audit after a concurrent " +
      change,
    async (t) => {
      const f = await setup(t, "afterClose");
      const id = await f.make("fixed");
      f.at("10:10");
      await submit(f, id);
      if (change === "submit") await ok(await f.start(id, "b"));
      const details = await preview(f, id);
      const original = doc(f, id);
      const sendDb = globalThis.fetch;
      let log;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!log && url.endsWith(":commit")) {
          const body = JSON.parse(init.body);
          assert.ok(body.transaction);
          log = body.writes.at(-1).update.name.split("/documents/")[1];
          if (change === "start") await ok(await f.start(id, "b"));
          if (change === "grant") await ok(await f.retake(id, "a"));
          if (change === "submit") await ok(await f.finish(id, "b"));
          if (change === "storage") return Response.json({}, { status: 503 });
        }
        return sendDb(url, init);
      });
      const response = await confirm(f, id, details);
      assert.equal(response.status, change === "storage" ? 500 : 409);
      assert.ok(log);
      assert.equal(f.db.get(log), undefined);
      assert.deepEqual(doc(f, id), original);
    },
  );
}

test("an interrupted list cannot confirm cancellation or publish a partial group", async (t) => {
  const f = await setup(t, "afterAll");
  const id = await f.make("fixed");
  f.at("10:00");
  await submit(f, id);
  f.at("11:02");
  const details = await preview(f, id);
  const sendDb = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const result = await sendDb(url, init);
    if (
      url.endsWith(":runQuery") &&
      JSON.parse(init.body).structuredQuery.from[0].collectionId === "attempts"
    )
      return Response.json([
        ...(await result.json()),
        { error: { status: "UNAVAILABLE" } },
      ]);
    return result;
  });
  assert.equal((await confirm(f, id, details)).status, 503);
  assert.equal(doc(f, id).fields.status.stringValue, "published");
  assert.equal(f.db.get("resultReleases/" + id + "_1"), undefined);
});

for (const at of ["10:20", "11:02"]) {
  test(
    "legacy cancellation at " +
      at +
      " uses the audit time, even after a later index update",
    async (t) => {
      const f = await setup(t, "afterClose");
      const id = await f.make("fixed");
      f.at("10:15");
      await submit(f, id);
      await ok(await f.retake(id, "a", { expiresAt: iso("10:45") }));
      f.at(at);
      const fields = doc(f, id).fields;
      f.db.put("auditLog/" + crypto.randomUUID(), {
        action: { stringValue: "test:cancel" },
        teacherId: fields.teacherId,
        testId: { stringValue: id },
        at: { timestampValue: iso(at) },
      });
      f.at("13:00");
      f.db.put("tests/" + id, {
        ...fields,
        status: { stringValue: "cancelled" },
      });
      const data = await summary(id);
      assert.equal(data.cancelledAt, iso(at));
      assert.equal(data.cancelReason, undefined);
      const row = data.students[0];
      const released = at === "11:02";
      assert.equal(row.released, released);
      assert.equal(row.permission.status, released ? "expired" : "cancelled");
      assert.equal(
        (await ok(await permissions(id, row))).items[0].status,
        row.permission.status,
      );
      assert.equal((await events(f, id)).items.length, Number(released));
      assert.equal(doc(f, id).fields.cancelledAt, undefined);
    },
  );
}

test("afterAll does not infer a new release from repaired data after cancellation", async (t) => {
  const f = await setup(t, "afterAll");
  const id = await f.make("fixed");
  f.at("10:15");
  await submit(f, id);
  const path = "testKeys/" + id;
  const key = f.db.get(path);
  f.db.put(path, { ...key.fields, keyVersion: { integerValue: "2" } });
  f.at("11:05");
  const details = await preview(f, id);
  assert.equal(details.hidden, 1);
  await ok(await confirm(f, id, details));
  f.db.put(path, key.fields);
  assert.equal((await summary(id)).students[0].released, false);
  assert.deepEqual((await events(f, id)).items, []);
});

test("cancellation of a large group invalidates old pages, with no per-student writes or history reads", async (t) => {
  const f = await setup(t, "afterClose");
  const id = await f.make("full");
  f.at("10:15");
  await ok(await f.start(id));
  const group = doc(f, id).fields.groupId.stringValue;
  const template = f.db.get("attempts/" + id + "_a").fields;
  for (let i = 1; i <= 100; i++) {
    const uid = "p" + i;
    f.db.put("groups/" + group + "/members/" + uid, {
      name: { stringValue: uid },
      login: { stringValue: uid },
      status: { stringValue: "approved" },
    });
    f.db.put("attempts/" + id + "_" + uid, {
      ...template,
      studentId: { stringValue: uid },
      attemptId: { stringValue: crypto.randomUUID() },
    });
  }
  const page = (token) => {
    const r = req(id, undefined, "GET", "&summary=1&page=1");
    r.headers.set("X-Results-Page", encodeURIComponent(token));
    return handleResults(r, env, owner);
  };
  const old = (await summary(id)).pagination.more[0];
  const sendDb = globalThis.fetch;
  const queries = [],
    writes = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    const { structuredQuery, writes: batch } = JSON.parse(init.body ?? "{}");
    if (structuredQuery) queries.push(structuredQuery);
    if (batch) writes.push(...batch);
    return sendDb(url, init);
  });
  const details = await preview(f, id);
  assert.equal(details.active, 101);
  await ok(await confirm(f, id, details));
  assert.equal(writes.length, 3);
  assert.equal(
    writes.filter((w) => w.update.fields.scheduleRevision).length,
    1,
  );
  assert.equal(queries.length, 4);
  for (const query of queries) {
    assert.ok(["attempts", "permissions"].includes(query.from[0].collectionId));
    assert.ok(
      query.select.fields.every(
        (f) => !["answers", "order"].includes(f.fieldPath),
      ),
    );
  }
  assert.equal((await page(old)).status, 412);
  f.at("13:15");
  const data = await summary(id);
  const next = await ok(await page(data.pagination.more[0]));
  assert.equal(next.students.length, 25);
  assert.ok(next.students.every((row) => row.state === "cancelled"));
  assert.equal(writes.length, 3);
});
