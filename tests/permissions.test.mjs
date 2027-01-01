import test from "node:test";
import assert from "node:assert/strict";
import { setup, ok, req, iso, minute } from "./quiz.mjs";
import { env } from "./firestore.mjs";
const { handleResults } = await import("../worker/results.ts");
const { permissionHistory } = await import("../worker/permissionHistory.ts");
const { startAttempt } = await import("../worker/attempts.ts");
const { handleMembers } = await import("../worker/members.ts");
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const { default: worker } = await import("../worker/index.ts");

async function fixture(t, mode = "manual") {
  const f = await setup(t, mode);
  const id = await f.make("fixed");
  const slot = () => f.db.get("permissions/" + id + "_a")?.fields;
  const current = () => f.db.get("attempts/" + id + "_a")?.fields;
  const grant = (options = {}) => f.retake(id, "a", options);
  const revoke = (options = {}) =>
    grant({ action: "revoke", reason: "Jadval almashdi", ...options });
  const view = (uid = "a") => f.start(id, uid, "&result=1").then(ok);
  const row = async () => (await f.results(id)).find((s) => s.uid === "a");
  const preview = () => f.start(id, "a", "&preview=1").then(ok);
  const start = (preview, device = "phone") => {
    const r = req(id);
    r.headers.set("X-Device", device);
    r.headers.set("X-Start-Revision", preview.startRevision);
    return startAttempt(r, env, "a");
  };
  const submit = async (uid = "a", correct = true) => {
    await ok(await f.start(id, uid));
    if (correct) await ok(await f.answer(id, uid));
    return ok(await f.finish(id, uid));
  };
  return {
    ...f,
    id,
    slot,
    current,
    grant,
    revoke,
    view,
    row,
    preview,
    startPreview: start,
    submit,
  };
}

const remove = (f, group, uid = "b") =>
  handleMembers(
    req(
      "",
      {
        action: "remove",
        uid,
        revision: f.db.get("groups/" + group + "/members/" + uid).updateTime,
      },
      "POST",
      "&groupId=" + group,
    ),
    env,
    "owner",
  );

const summary = (id) =>
  handleResults(
    req(id, undefined, "POST", "&summary=1&confirmRelease=1"),
    env,
    "owner",
  ).then(ok);
const changeFromReport = (id, row, snapshot, action = "grant") => {
  const request = req(
    id,
    {
      action,
      type: row.canGrant,
      permissionId: row.permission?.permissionId,
      reason: "Teacher decision",
    },
    "POST",
    "&studentId=" + row.uid,
    row.attemptId ?? "none",
  );
  if (row.membershipId)
    request.headers.set("X-Membership-Id", row.membershipId);
  if (snapshot) request.headers.set("X-Results-Snapshot", snapshot);
  return handleResults(request, env, "owner");
};
const page = (id, revision, cursor, studentId = "a", teacherId = "owner") =>
  permissionHistory(
    req(
      id,
      undefined,
      "GET",
      "&" +
        new URLSearchParams({
          studentId,
          revision,
          ...(cursor && { cursor }),
        }),
    ),
    env,
    teacherId,
  );

async function grantSeries(t, count) {
  const f = await fixture(t);
  f.at("11:01");
  for (let i = 0; i < count; i++) {
    if (i) await ok(await f.revoke());
    await ok(await f.grant({ reason: "Grant " + i }));
  }
  return f;
}

for (const policy of ["instant", "afterAll", "manual", "afterClose"]) {
  test(
    "permission updates agree with a fresh " + policy + " report and history",
    async (t) => {
      const f = await fixture(t, policy);
      f.at("10:10");
      await f.submit();
      f.at("11:05");
      const report = await summary(f.id);
      assert.ok(report.permissionSnapshot);
      for (const index of [0, 1]) {
        const row = report.students[index];
        assert.equal(row.canGrant, index ? "makeup" : "retake");
        for (const [action, count] of [
          ["grant", 0],
          ["revoke", 1],
          ["grant", 1],
        ]) {
          const change = await ok(
            await changeFromReport(
              f.id,
              row,
              report.permissionSnapshot,
              action,
            ),
          );
          assert.ok(change.update);
          const { checkedAt, ...update } = change.update;
          assert.equal(checkedAt, Date.now());
          delete row.canGrant;
          Object.assign(row, update);
          const actual = await summary(f.id);
          assert.deepEqual(actual, report);
          const history = await ok(
            await page(f.id, row.permissionRevision, null, row.uid),
          );
          assert.equal(history.items.length, count);
          assert.equal(
            row.permission.permissionId,
            change.permission.permissionId,
          );
        }
      }
      if (policy === "manual")
        await ok(await f.release(f.id, report.manual.revision));
    },
  );
}

test("a stable permission change checks only the test, slot and attempt marker after commit", async (t) => {
  const f = await fixture(t, "instant");
  f.at("11:01");
  const report = await summary(f.id);
  const calls = [];
  let committed = false;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (committed) calls.push({ url, body: JSON.parse(init.body) });
    const response = await send(url, init);
    if (url.endsWith(":commit") && response.ok) committed = true;
    return response;
  });
  const row = report.students[0];
  for (const action of ["grant", "revoke"]) {
    committed = false;
    calls.length = 0;
    const saved = await ok(
      await changeFromReport(f.id, row, report.permissionSnapshot, action),
    );
    assert.ok(saved.update);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith(":batchGet"));
    assert.deepEqual(
      calls[0].body.documents
        .map((name) => name.split("/documents/")[1])
        .sort(),
      ["attemptChanges/" + f.id, "permissions/" + f.id + "_a", "tests/" + f.id],
    );
    row.permission = saved.update.permission;
  }
});

test("a permission never bypasses pending grading or opening analysis after the last revoke", async (t) => {
  const f = await setup(t, "instant", "best", "full");
  const id = await f.make("fixed");
  f.at("10:10");
  await ok(await f.start(id));
  assert.equal((await summary(id)).permissionSnapshot, undefined);
  await ok(await f.finish(id));
  f.at("11:05");
  const ready = await summary(id);
  assert.ok(ready.analysis.revision);
  assert.equal(ready.permissionSnapshot, undefined);
  const grant = await ok(
    await changeFromReport(id, ready.students[0], ready.permissionSnapshot),
  );
  assert.equal(grant.update, undefined);
  const waiting = await summary(id);
  assert.equal(waiting.analysis.revision, null);
  const revoke = await ok(
    await changeFromReport(
      id,
      waiting.students[0],
      waiting.permissionSnapshot,
      "revoke",
    ),
  );
  assert.equal(revoke.update, undefined);
  assert.ok((await summary(id)).analysis.revision);
});

test("changed attempts, schedule or regrading require a fresh report without losing the saved grant", async (t) => {
  const f = await fixture(t);
  f.at("10:10");
  await f.submit();
  f.at("10:15");
  const before = await summary(f.id);
  assert.ok(before.permissionSnapshot);
  f.at("10:20");
  await f.submit("b");
  f.at("10:21");
  const saved = await ok(
    await changeFromReport(f.id, before.students[0], before.permissionSnapshot),
  );
  assert.equal(saved.update, undefined);
  const during = await summary(f.id);
  assert.ok(during.permissionSnapshot);
  f.at("11:00");
  const revoked = await ok(
    await changeFromReport(
      f.id,
      during.students[0],
      during.permissionSnapshot,
      "revoke",
    ),
  );
  assert.equal(revoked.update, undefined);
  const after = await summary(f.id);
  f.at("11:01");
  f.db.put("regradeJobs/" + f.id, { status: { stringValue: "running" } });
  const grant = await ok(
    await changeFromReport(f.id, after.students[0], after.permissionSnapshot),
  );
  assert.equal(grant.update, undefined);
  assert.equal(
    f.slot().permissionId.stringValue,
    grant.permission.permissionId,
  );
  assert.equal((await summary(f.id)).permissionSnapshot, undefined);
});

for (const event of [
  "used",
  "unavailable",
  "incomplete",
  "expired",
  "test changed",
]) {
  test(
    "permission save succeeds once but requires a refresh when " + event,
    async (t) => {
      const f = await fixture(t, "instant");
      f.at("11:05");
      const report = await summary(f.id);
      const send = globalThis.fetch;
      let checks = 0;
      let grants = 0;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = init.body && JSON.parse(init.body);
        if (
          url.endsWith(":commit") &&
          body.writes.some(
            (w) => w.update?.fields?.status?.stringValue === "available",
          )
        )
          grants++;
        if (
          url.endsWith(":batchGet") &&
          body.mask?.fieldPaths.includes("permissionId") &&
          body.documents.some((n) => n.endsWith("/attemptChanges/" + f.id))
        ) {
          checks++;
          if (event === "unavailable")
            return Response.json({}, { status: 503 });
          if (event === "incomplete")
            return Response.json(
              (await (await send(url, init)).json()).filter(
                (row) => !row.missing,
              ),
            );
          if (event === "expired") f.at("11:05", 24 * 60 * minute);
          if (event === "test changed")
            f.db.put("tests/" + f.id, f.db.get("tests/" + f.id).fields);
          if (event === "used") await ok(await f.start(f.id));
        }
        return send(url, init);
      });
      const saved = await ok(
        await changeFromReport(
          f.id,
          report.students[0],
          report.permissionSnapshot,
        ),
      );
      assert.equal(checks, 1);
      assert.equal(grants, 1);
      assert.equal(saved.update, undefined);
      assert.equal(
        f.slot().permissionId.stringValue,
        saved.permission.permissionId,
      );
      const row = (await summary(f.id)).students[0];
      assert.equal(
        row.permission.status,
        ["used", "expired"].includes(event) ? event : "available",
      );
    },
  );
}

test("a manual release between the report and the grant invalidates the earlier snapshot", async (t) => {
  const f = await fixture(t);
  f.at("10:15");
  await f.submit();
  f.at("11:01");
  const report = await summary(f.id);
  assert.ok(report.permissionSnapshot);
  await ok(await f.release(f.id, report.manual.revision));
  const saved = await ok(
    await changeFromReport(f.id, report.students[0], report.permissionSnapshot),
  );
  assert.equal(saved.update, undefined);
  const fresh = await summary(f.id);
  assert.equal(fresh.students[0].released, true);
  assert.equal(
    fresh.students[0].permission.permissionId,
    saved.permission.permissionId,
  );
});

test("summary skips the entire permission archive and history failures stay local", async (t) => {
  const f = await grantSeries(t, 4);
  let reads = 0;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      url.endsWith(":runQuery") &&
      JSON.parse(init.body).structuredQuery.from[0].collectionId ===
        "permissionHistory"
    ) {
      reads++;
      return Response.json({}, { status: 503 });
    }
    return send(url, init);
  });
  const data = await summary(f.id);
  const row = data.students.find((s) => s.uid === "a");
  assert.equal(reads, 0);
  assert.equal(row.permission.reason, "Grant 3");
  assert.equal(row.permissionHistory, undefined);
  assert.ok(!JSON.stringify(data).includes("Grant 2"));
  assert.equal((await page(f.id, row.permissionRevision)).status, 503);
  assert.equal(reads, 1);
  assert.equal((await summary(f.id)).students.length, 3);
  await ok(await f.revoke());
  const next = (await summary(f.id)).students[0];
  assert.equal(next.permission.status, "revoked");
  assert.equal(next.permission.reason, undefined);
  assert.equal(next.permission.revokeReason, undefined);
});

for (const active of [true, false]) {
  test(
    "permission pages do not skip or duplicate equal timestamps, active=" +
      active,
    async (t) => {
      const f = await grantSeries(t, 24);
      if (!active) await ok(await f.revoke());
      const row = (await summary(f.id)).students[0];
      const ids = new Set();
      let cursor;
      const sizes = [];
      do {
        const response = await page(f.id, row.permissionRevision, cursor);
        assert.match(response.headers.get("Cache-Control"), /no-store/);
        const result = await ok(response);
        sizes.push(result.items.length);
        for (const item of result.items) {
          assert.equal(item.status, "revoked");
          assert.ok(!ids.has(item.permissionId));
          ids.add(item.permissionId);
        }
        cursor = result.nextCursor;
        assert.ok(sizes.length <= 3);
      } while (cursor);
      assert.deepEqual(sizes, [10, 10, active ? 3 : 4]);
      assert.equal(ids.has(row.permission.permissionId), !active);
      assert.equal(ids.size, active ? 23 : 24);
    },
  );
}

for (const byId of [false, true]) {
  test(
    "interrupted permission history rejects partial pages and retries the same cursor, byId=" +
      byId,
    async (t) => {
      const f = await grantSeries(t, 17);
      const before = (await summary(f.id)).students;
      const revision = before[0].permissionRevision;
      const send = globalThis.fetch;
      let interrupt = true;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const query = JSON.parse(init.body || "{}").structuredQuery;
        if (query?.from[0].collectionId !== "permissionHistory")
          return send(url, init);
        if (byId && query.orderBy[0].field.fieldPath === "grantedAt")
          return Response.json(
            {
              error: {
                status: "FAILED_PRECONDITION",
                message: "The query requires an index.",
              },
            },
            { status: 400 },
          );
        const response = await send(url, init);
        if (!interrupt) return response;
        interrupt = false;
        const [first] = await response.json();
        assert.ok(first.document);
        return Response.json([first, { error: { status: "UNAVAILABLE" } }]);
      });
      const ids = new Set();
      let cursor;
      for (const size of [10, 6]) {
        interrupt = true;
        const failed = await page(f.id, revision, cursor);
        assert.equal(failed.status, 503);
        assert.equal((await failed.json()).items, undefined);
        const retry = await ok(await page(f.id, revision, cursor));
        assert.equal(retry.items.length, size);
        assert.equal(retry.byId, byId);
        retry.items.forEach((p) => ids.add(p.permissionId));
        cursor = retry.nextCursor;
        assert.equal(!!cursor, size === 10);
      }
      assert.equal(ids.size, 16);
      assert.deepEqual((await summary(f.id)).students, before);
    },
  );
}

test("permission history distinguishes interrupted lookups from a missing legacy record", async (t) => {
  const f = await grantSeries(t, 2);
  const revision = (await summary(f.id)).students[0].permissionRevision;
  const send = globalThis.fetch;
  let failure;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const [path] = JSON.parse(init.body || "{}").documents ?? [];
    if (failure === "slot" && path?.includes("/permissions/"))
      return Response.json([{ error: { status: "UNAVAILABLE" } }]);
    if (failure === "legacy" && path?.includes("/permissionHistory/legacy-"))
      return Response.json([]);
    return send(url, init);
  });
  for (failure of ["slot", "legacy"])
    assert.equal((await page(f.id, revision)).status, 503, failure);
  failure = undefined;
  const retry = await ok(await page(f.id, revision));
  assert.equal(retry.items.length, 1);
  assert.equal(retry.nextCursor, null);
});

test("permission history reads only the selected test and student, newest first and bounded", async (t) => {
  const f = await grantSeries(t, 1);
  for (let i = 1; i <= 20; i++) {
    f.at("11:01", i * minute);
    await ok(await f.revoke());
    await ok(await f.grant({ reason: "Grant " + i }));
  }
  const row = (await summary(f.id)).students[0];
  for (const [testId, studentId] of [
    [f.id, "b"],
    [crypto.randomUUID(), "a"],
  ]) {
    const id = crypto.randomUUID();
    f.db.put("permissionHistory/" + id, {
      ...f.slot(),
      testId: { stringValue: testId },
      studentId: { stringValue: studentId },
      permissionId: { stringValue: id },
      reason: { stringValue: "Unrelated" },
    });
    assert.equal(
      (await page(f.id, row.permissionRevision, "date:" + id)).status,
      412,
    );
  }
  const reads = [];
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery")) reads.push(JSON.parse(init.body));
    return send(url, init);
  });
  const first = await ok(await page(f.id, row.permissionRevision));
  const next = await ok(
    await page(f.id, row.permissionRevision, first.nextCursor),
  );
  assert.equal(first.items.length, 10);
  assert.equal(next.nextCursor, null);
  assert.deepEqual(
    [...first.items, ...next.items].map((p) => p.reason),
    Array.from({ length: 20 }, (_, i) => "Grant " + (19 - i)),
  );
  assert.equal(reads.length, 2);
  for (const { readTime, structuredQuery: q } of reads) {
    assert.equal(readTime, new Date(Date.now()).toISOString());
    assert.equal(q.from[0].collectionId, "permissionHistory");
    assert.equal(q.limit, 11);
    assert.deepEqual(
      Object.fromEntries(
        q.where.compositeFilter.filters.map(({ fieldFilter: f }) => [
          f.field.fieldPath,
          f.value.stringValue,
        ]),
      ),
      { testId: f.id, studentId: "a" },
    );
  }
  await ok(await f.revoke());
  await ok(await f.grant());
  assert.equal(
    (await page(f.id, row.permissionRevision, first.nextCursor)).status,
    412,
  );
});

test("permission history requires the teacher, a matching revision and a valid cursor", async (t) => {
  const f = await grantSeries(t, 1);
  const revision = (await summary(f.id)).students[0].permissionRevision;
  const url =
    "https://quiz.invalid/api/teacher/permission-history?testId=" + f.id;
  assert.equal((await worker.fetch(new Request(url), env)).status, 401);
  assert.equal(
    (await page(f.id, revision, undefined, "a", "another")).status,
    404,
  );
  assert.equal((await page(f.id, revision, undefined, "a/b")).status, 404);
  assert.equal((await page(f.id, revision, undefined, "b")).status, 404);
  assert.equal((await page(f.id, revision, "date:missing")).status, 412);
  assert.equal((await page(f.id, revision, "date:../bad")).status, 412);
  assert.deepEqual((await ok(await page(f.id, revision))).items, []);
  await ok(await f.retake(f.id, "b"));
  assert.equal((await page(f.id, revision, undefined, "b")).status, 412);
  f.db.get("tests/" + f.id).fields.status.stringValue = "draft";
  assert.equal((await page(f.id, revision)).status, 404);
});

test("an active permission expiring without a write moves into history on refresh", async (t) => {
  const f = await fixture(t);
  f.at("11:01");
  await ok(await f.grant({ expiresAt: iso("11:02") }));
  const active = (await summary(f.id)).students[0];
  f.at("11:02");
  assert.equal((await page(f.id, active.permissionRevision)).status, 412);
  const expired = (await summary(f.id)).students[0];
  const result = await ok(await page(f.id, expired.permissionRevision));
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].status, "expired");
  assert.equal(result.items[0].permissionId, active.permission.permissionId);
  assert.equal(result.nextCursor, null);
});

test("an undated legacy permission stays visible after ten newer archived permissions", async (t) => {
  const f = await fixture(t);
  f.at("11:01");
  f.db.put("permissions/" + f.id + "_a", {
    testId: { stringValue: f.id },
    studentId: { stringValue: "a" },
    expiresAt: { timestampValue: iso("11:00") },
  });
  const legacy = (await summary(f.id)).students[0].permission;
  await ok(await f.grant({ permissionId: legacy.permissionId }));
  for (let i = 0; i < 10; i++) {
    await ok(await f.revoke());
    await ok(await f.grant());
  }
  const row = (await summary(f.id)).students[0];
  const first = await ok(await page(f.id, row.permissionRevision));
  assert.equal(first.items.length, 10);
  assert.ok(first.nextCursor);
  const last = await ok(
    await page(f.id, row.permissionRevision, first.nextCursor),
  );
  assert.deepEqual(
    last.items.map((p) => p.permissionId),
    [legacy.permissionId],
  );
  assert.equal(last.nextCursor, null);
});

test("permission history stays bounded and keeps its cursor order when a date index is unavailable", async (t) => {
  const f = await grantSeries(t, 21);
  const row = (await summary(f.id)).students[0];
  const send = globalThis.fetch;
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery")) {
      const q = JSON.parse(init.body).structuredQuery;
      requests.push([q.orderBy[0].field.fieldPath, q.limit]);
      if (requests.length === 1)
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
    return send(url, init);
  });
  const first = await ok(await page(f.id, row.permissionRevision));
  assert.ok(first.byId);
  const last = await ok(
    await page(f.id, row.permissionRevision, first.nextCursor),
  );
  assert.equal(last.nextCursor, null);
  assert.deepEqual(requests, [
    ["grantedAt", 11],
    ["__name__", 11],
    ["__name__", 11],
  ]);
  const ids = [...first.items, ...last.items].map((p) => p.permissionId);
  assert.deepEqual(ids, [...new Set(ids)].sort());
  assert.equal(ids.length, 20);
});

for (const kind of ["makeup", "retake"]) {
  test(
    "removal revokes a 48-hour " +
      kind +
      " without hiding scores or blocking analysis",
    async (t) => {
      const f = await setup(t, "instant", "best", "full");
      const id = await f.make("fixed");
      const group = f.db.get("tests/" + id).fields.groupId.stringValue;
      const member = "groups/" + group + "/members/b";
      const prior = f.db.get(member).fields;
      f.at("10:10");
      for (const uid of kind === "retake" ? ["a", "b"] : ["a"]) {
        await ok(await f.start(id, uid));
        await ok(await f.answer(id, uid));
        await ok(await f.finish(id, uid));
      }
      f.at("11:02");
      const grant = (await ok(await f.retake(id, "b", { hours: 48 })))
        .permission;
      assert.equal(grant.type, kind);
      assert.equal((await f.review(id)).analysis.revision, null);
      await ok(await remove(f, group));
      assert.equal(f.db.get(member), undefined);
      assert.deepEqual(
        f.db.get("users/b").fields.groupIds.arrayValue.values,
        [],
      );
      assert.equal((await f.start(id, "b")).status, 404);
      const report = await f.review(id);
      const row = report.students.find((s) => s.uid === "b");
      assert.equal(row.removed, true);
      assert.equal(row.permission.permissionId, grant.permissionId);
      assert.equal(row.permission.status, "revoked");
      assert.equal(row.permission.revokedBy, "system");
      assert.equal(row.permission.revokedAt, iso("11:02"));
      assert.equal(row.score, kind === "retake" ? 1 : null);
      assert.ok(report.analysis.revision);
      f.db.put(member, prior);
      const preview = await f.start(id, "b", "&preview=1");
      if (kind === "retake")
        assert.equal((await ok(preview)).alreadyStarted, true);
      else assert.equal(preview.ok, false);
      await ok(await openAnalysis(req(id, report.analysis), env, "owner"));
    },
  );
}

test("removal leaves other groups, used grants and other students untouched", async (t) => {
  const f = await fixture(t);
  const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  const second = await f.make("full");
  const other = await f.make("full");
  f.at("11:01");
  await ok(await f.grant());
  await ok(await f.retake(second, "a"));
  await ok(await f.retake(other, "a"));
  await ok(await f.retake(second, "b"));
  await ok(await f.start(f.id));
  f.db.get("tests/" + other).fields.groupId = {
    stringValue: crypto.randomUUID(),
  };
  assert.equal((await remove(f, group, "a")).status, 409);
  assert.equal(
    f.db.get("permissions/" + second + "_a").fields.status.stringValue,
    "available",
  );
  await ok(await f.finish(f.id));
  await ok(await remove(f, group, "a"));
  const slot = (id, uid) =>
    f.db.get("permissions/" + id + "_" + uid).fields.status.stringValue;
  assert.equal(slot(f.id, "a"), "used");
  assert.equal(slot(second, "a"), "revoked");
  assert.equal(slot(second, "b"), "available");
  assert.equal(slot(other, "a"), "available");
});

for (const scoped of [true, false]) {
  test(
    "a concurrent revocation in another group does not block removal, scoped=" +
      scoped,
    async (t) => {
      const f = await fixture(t);
      const group = crypto.randomUUID();
      const path = "groups/" + group;
      f.db.put(path, {
        teacherId: { stringValue: "owner" },
        ...(scoped && { scopedActivity: { booleanValue: true } }),
      });
      f.db.put(path + "/members/a", { status: { stringValue: "approved" } });
      f.db
        .get("users/a")
        .fields.groupIds.arrayValue.values.push({ stringValue: group });
      const active = await f.make("full");
      const local = await f.make("fixed");
      f.db.get("tests/" + local).fields.groupId.stringValue = group;
      f.at("10:55");
      await ok(await f.start(active));
      f.at("11:01");
      await ok(await f.grant());
      await ok(await f.retake(local, "a"));
      const localSlot = () => f.db.get("permissions/" + local + "_a").fields;
      if (!scoped) delete localSlot().groupId;
      const send = globalThis.fetch;
      let raced = false;
      const seen = [];
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body);
        if (!raced && body.writes?.some((w) => w.delete)) {
          raced = true;
          await ok(await f.revoke());
        }
        const response = await send(url, init);
        if (
          !raced &&
          (url.endsWith(":runQuery") || url.endsWith(":batchGet"))
        ) {
          for (const row of await response.clone().json()) {
            const doc = row.document ?? row.found;
            if (doc) seen.push(doc.name);
          }
        }
        return response;
      });
      assert.equal((await remove(f, group, "a")).status, 200);
      assert.equal(raced, true);
      assert.equal(f.db.get(path + "/members/a"), undefined);
      assert.equal(f.slot().status.stringValue, "revoked");
      assert.equal(localSlot().status.stringValue, "revoked");
      assert.ok(
        !seen.some((name) => name.includes(f.id) || name.includes(active)),
      );
      await ok(await f.answer(active));
    },
  );
}

for (const scoped of [false, true]) {
  test(
    "removal protects active work and revokes the last grant, scoped=" + scoped,
    async (t) => {
      const f = await fixture(t);
      const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
      if (scoped)
        f.db.get("groups/" + group).fields.scopedActivity = {
          booleanValue: true,
        };
      // Both an active attempt and a grant in the second legacy query window.
      for (let i = 0; i < 30; i++)
        f.db.put(
          "tests/" + crypto.randomUUID(),
          f.db.get("tests/" + f.id).fields,
        );
      const last = await f.make("fixed");
      f.at("10:05");
      await ok(await f.start(last));
      const attempt = f.db.get("attempts/" + last + "_a").fields;
      assert.equal(attempt.groupId.stringValue, group);
      if (!scoped) delete attempt.groupId;
      assert.equal(
        (await (await remove(f, group, "a")).json()).code,
        "ACTIVE_ATTEMPT",
      );
      await ok(await f.finish(last));
      await ok(await f.retake(last, "a"));
      const slot = () => f.db.get("permissions/" + last + "_a").fields;
      assert.equal(slot().groupId.stringValue, group);
      if (!scoped) delete slot().groupId;
      await ok(await remove(f, group, "a"));
      assert.equal(slot().status.stringValue, "revoked");
    },
  );
}

test("inconsistent activity in a scoped group stops a membership decision", async (t) => {
  const f = await fixture(t);
  const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  f.db.get("groups/" + group).fields.scopedActivity = { booleanValue: true };
  f.at("10:05");
  await ok(await f.start(f.id));
  f.db.get("tests/" + f.id).fields.groupId = {
    stringValue: crypto.randomUUID(),
  };
  assert.equal((await remove(f, group, "a")).status, 503);
  assert.ok(f.db.get("groups/" + group + "/members/a"));
});

test("a racing grant cannot survive a successful removal", async (t) => {
  const f = await fixture(t);
  f.at("11:00");
  const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !raced &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) => w.delete)
    ) {
      raced = true;
      await ok(await f.grant());
    }
    return send(url, init);
  });
  assert.equal((await remove(f, group, "a")).status, 409);
  assert.equal(f.slot().status.stringValue, "available");
  assert.ok(f.db.get("groups/" + group + "/members/a"));
  await ok(await remove(f, group, "a"));
  assert.equal(f.slot().status.stringValue, "revoked");
});

test("only the owner can revoke an orphan left by an earlier removal", async (t) => {
  const f = await fixture(t);
  f.at("11:00");
  const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  await ok(await f.grant());
  const slot = structuredClone(f.slot());
  await ok(await remove(f, group, "a"));
  f.db.put("permissions/" + f.id + "_a", slot);
  assert.equal((await f.grant()).status, 404);
  assert.equal((await f.revoke({ permissionId: "old" })).status, 412);
  const request = req(
    f.id,
    {
      action: "revoke",
      permissionId: slot.permissionId.stringValue,
      reason: "Old",
    },
    "POST",
    "&studentId=a",
    "none",
  );
  assert.equal((await handleResults(request, env, "other")).status, 404);
  await ok(await f.revoke());
  assert.equal(f.slot().status.stringValue, "revoked");
});

async function rejoining(t, kind) {
  const f = await fixture(t, "instant");
  if (kind === "retake") {
    f.at("10:10");
    await f.submit();
  }
  f.at("11:01");
  const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  const member = "groups/" + group + "/members/a";
  const grant = (await ok(await f.grant())).permission;
  const preview = await f.preview();
  // Older removals left the permission behind when a new application arrived.
  f.db.put(member, {
    name: { stringValue: "a" },
    login: { stringValue: "a" },
    status: { stringValue: "pending" },
  });
  const approve = () =>
    handleMembers(
      req(
        "",
        { uid: "a", action: "approve", revision: f.db.get(member).updateTime },
        "POST",
        "&groupId=" + group,
      ),
      env,
      "owner",
    );
  return { ...f, member, approve, grantId: grant.permissionId, preview };
}

for (const kind of ["makeup", "retake"]) {
  test(
    "the owner can revoke an old " + kind + " while rejoining is pending",
    async (t) => {
      const f = await rejoining(t, kind);
      assert.equal((await f.grant()).status, 404);
      assert.equal((await f.revoke({ permissionId: "stale" })).status, 412);
      await ok(await f.revoke());
      assert.equal(f.slot().revokedBy.stringValue, "owner");
      assert.equal(f.db.get(f.member).fields.status.stringValue, "pending");
      await ok(await f.approve());
      assert.equal(f.slot().revokedBy.stringValue, "owner");
      assert.equal((await f.row()).permission.status, "revoked");
    },
  );

  test(
    "approving a rejoin cannot restore an unused " +
      kind +
      " or revoke a subsequent grant",
    async (t) => {
      const f = await rejoining(t, kind);
      const prior = structuredClone(f.current());
      await ok(await f.approve());
      assert.equal(f.db.get(f.member).fields.status.stringValue, "approved");
      assert.equal(f.slot().status.stringValue, "revoked");
      assert.equal(f.slot().revokedBy.stringValue, "system");
      assert.equal((await f.startPreview(f.preview)).status, 412);
      assert.deepEqual(f.current(), prior);
      assert.equal(
        (await f.list()).find((test) => test.id === f.id).permissionId,
        undefined,
      );
      const fresh = (await ok(await f.grant())).permission;
      await ok(await f.approve());
      assert.notEqual(fresh.permissionId, f.grantId);
      assert.equal(f.slot().status.stringValue, "available");
      assert.equal(
        (await f.row()).permissionHistory[0].permissionId,
        f.grantId,
      );
      await ok(await f.start(f.id));
      assert.equal(f.slot().status.stringValue, "used");
    },
  );
}

test("approval fails atomically when previous permissions cannot be read", async (t) => {
  const f = await rejoining(t, "makeup");
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) =>
    url.endsWith(":runQuery")
      ? Response.json({}, { status: 503 })
      : send(url, init),
  );
  assert.equal((await f.approve()).status, 503);
  assert.equal(f.db.get(f.member).fields.status.stringValue, "pending");
  assert.equal(f.slot().status.stringValue, "available");
});

test("a permission read outage cannot leave a half-removed member", async (t) => {
  const f = await fixture(t);
  f.at("11:00");
  const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  await ok(await f.grant());
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery")) return Response.json({}, { status: 503 });
    return send(url, init);
  });
  assert.equal((await remove(f, group, "a")).status, 503);
  assert.ok(f.db.get("groups/" + group + "/members/a"));
  assert.equal(
    f.db.get("users/a").fields.groupIds.arrayValue.values[0].stringValue,
    group,
  );
  assert.equal(f.slot().status.stringValue, "available");
});

test("a legacy early closure or permission cannot enable entry before the scheduled opening", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.grant()).ok, false);
  assert.equal((await f.edit(f.id)).status, 409);
  const path = "tests/" + f.id;
  f.db.put(path, {
    ...f.db.get(path).fields,
    closesAt: { timestampValue: iso("09:00") },
  });
  assert.equal((await f.grant()).ok, false);
  f.db.put("permissions/" + f.id + "_b", {
    expiresAt: { timestampValue: iso("12:00") },
  });
  assert.equal((await f.list("b"))[0].state, "unopened");
  assert.equal((await f.start(f.id, "b")).ok, false);
  assert.equal((await f.row()).canGrant, undefined);
  f.at("10:00");
  assert.equal((await f.row()).canGrant, "makeup");
  assert.equal((await f.grant({ type: "retake" })).ok, false);
  await ok(await f.grant());
  assert.equal((await f.preview()).permissionType, "makeup");
});

test("a retake needs a graded attempt, even after expiry and when a submitted grade is malformed", async (t) => {
  const f = await fixture(t);
  f.at("10:00");
  assert.equal((await f.grant()).ok, false);
  await ok(await f.start(f.id));
  assert.equal((await f.grant()).ok, false);
  f.at("10:32");
  assert.equal((await f.grant()).ok, false);
  await ok(await f.finish(f.id));
  assert.equal((await f.grant({ type: "makeup" })).ok, false);
  const a = f.current();
  delete a.score;
  assert.equal((await f.grant()).ok, false);
  a.score = { integerValue: "0" };
  assert.equal((await f.row()).canGrant, "retake");
  assert.equal((await ok(await f.grant())).permission.type, "retake");
});

test("grant and revoke require an owner, a published test, approved membership, reason and a valid duration", async (t) => {
  const f = await fixture(t);
  f.at("11:00");
  const request = () =>
    req(
      f.id,
      { action: "grant", reason: "Dars", type: "makeup" },
      "POST",
      "&studentId=a",
      "none",
    );
  assert.equal((await handleResults(request(), env, "other")).status, 404);
  for (const options of [
    { reason: " " },
    { reason: 42 },
    { reason: "z".repeat(501) },
    { action: "other" },
    { hours: 2 },
    { hours: "1" },
    { hours: null },
    { expiresAt: "2032-02-30T12:00:00Z" },
    { expiresAt: iso("11:00") },
    { expiresAt: iso("10:00") },
    { expiresAt: iso("15:00"), hours: 1 },
    { expiresAt: "2032-10-06T09:00" },
  ])
    assert.equal((await f.grant(options)).ok, false, JSON.stringify(options));
  assert.equal(f.slot(), undefined);
  const member =
    "groups/" +
    f.db.get("tests/" + f.id).fields.groupId.stringValue +
    "/members/a";
  const status = () => f.db.get(member).fields.status;
  status().stringValue = "pending";
  assert.equal((await f.grant()).status, 404);
  status().stringValue = "approved";
  const p = (await ok(await f.grant({ reason: "  Dars  " }))).permission;
  assert.equal(p.reason, "Dars");
  assert.equal(p.grantedBy, "owner");
  assert.equal(Date.parse(p.expiresAt) - Date.now(), 24 * 60 * minute);
  assert.equal((await f.revoke({ reason: " " })).ok, false);
  const preview = await f.preview();
  status().stringValue = "removed";
  assert.equal((await f.revoke()).status, 404);
  assert.equal((await f.startPreview(preview)).status, 404);
  status().stringValue = "approved";
  await ok(await f.cancel(f.id));
  assert.equal((await f.startPreview(preview)).status, 404);
  assert.equal((await f.revoke()).ok, false);
  assert.equal((await f.grant()).ok, false);
  assert.equal(f.slot().status.stringValue, "available");
});

test("one live grant, no silent extension or stale replacement, complete audit of revocations and expiry", async (t) => {
  const f = await fixture(t);
  f.at("11:00");
  const calls = await Promise.all([f.grant(), f.grant()]);
  assert.equal(calls.filter((r) => r.ok).length, 1);
  const first = await f.preview();
  const saved = structuredClone(f.slot());
  f.at("11:01");
  assert.equal((await f.grant()).ok, false);
  assert.deepEqual(f.slot(), saved);
  await ok(await f.revoke());
  assert.equal((await f.revoke()).ok, false);
  assert.equal((await f.grant({ permissionId: undefined })).status, 412);
  const revoked = (await f.row()).permission;
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.revokedAt, iso("11:01"));
  assert.equal(revoked.revokedBy, "owner");
  assert.equal(revoked.revokeReason, "Jadval almashdi");
  const ids = new Set([revoked.permissionId]);
  for (const hours of [1, 3, 6, 12, 24, 48]) {
    const p = (await ok(await f.grant({ hours }))).permission;
    ids.add(p.permissionId);
    assert.equal(Date.parse(p.expiresAt) - Date.now(), hours * 60 * minute);
    assert.equal((await f.startPreview(first)).status, 412);
    assert.equal(
      (await f.revoke({ permissionId: first.permissionId })).status,
      412,
    );
    await ok(await f.revoke());
  }
  assert.equal(ids.size, 7);
  await ok(await f.grant({ expiresAt: iso("11:02") }));
  const stale = await f.preview();
  f.at("11:02");
  assert.equal((await f.row()).permission.status, "expired");
  assert.equal((await f.list())[0].state, "missed");
  assert.equal((await f.startPreview(stale)).status, 412);
  assert.equal((await f.revoke()).ok, false);
  await ok(await f.grant());
  const history = (await f.row()).permissionHistory;
  assert.equal(history.length, 8);
  assert.equal(history.filter((p) => p.status === "expired").length, 1);
  assert.equal(f.current(), undefined);
});

test("a makeup preview is free, one of two devices starts at 17:59 for a full 30 minutes, cron grades it once", async (t) => {
  const f = await fixture(t, "instant");
  f.at("11:00");
  const { permission } = await ok(await f.grant({ expiresAt: iso("18:00") }));
  const listed = (await f.list())[0];
  assert.equal(listed.permissionType, "makeup");
  assert.equal(listed.expiresAt, iso("18:00"));
  assert.equal(listed.reason, undefined);
  const preview = await f.preview();
  assert.equal(preview.permissionId, permission.permissionId);
  assert.equal(f.slot().status.stringValue, "available");
  assert.equal(f.current(), undefined);
  f.at("17:59");
  const pair = await Promise.all([
    f.startPreview(preview),
    f.startPreview(preview, "laptop"),
  ]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 412]);
  const session = await ok(pair.find((r) => r.ok));
  assert.equal(session.remaining, 30 * minute);
  assert.equal(f.current().permissionId.stringValue, permission.permissionId);
  assert.equal(f.slot().attemptId.stringValue, session.attemptId);
  assert.equal(f.slot().usedAt.timestampValue, iso("17:59"));
  assert.equal(f.slot().status.stringValue, "used");
  assert.equal(f.current().deadline.timestampValue, iso("18:29"));
  assert.equal((await f.revoke()).ok, false);
  f.at("18:01");
  assert.equal((await f.list())[0].state, "resume");
  assert.equal((await ok(await f.start(f.id))).remaining, 28 * minute);
  f.at("18:30");
  await worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, env);
  assert.equal((await f.view()).score, 0);
  assert.equal((await f.row()).permission.status, "used");
  assert.equal((await f.startPreview(preview)).status, 412);
  assert.equal((await f.row()).canGrant, "retake");
});

test("manual publication survives grant, revocation and expiry, and a pending grade can be released without a re-review", async (t) => {
  const f = await fixture(t);
  f.at("10:15");
  await f.submit();
  f.at("11:00");
  const before = structuredClone(f.current());
  const review = (await f.review(f.id)).manual;
  await ok(await f.grant());
  assert.deepEqual(f.current(), before);
  assert.deepEqual((await f.review(f.id)).manual, review);
  assert.equal((await f.view()).score, null);
  const preview = await f.preview();
  await ok(await f.release(f.id, review.revision));
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.startPreview(preview)).status, 412);
  const listed = (await f.list())[0];
  assert.equal(listed.state, "open");
  assert.equal(listed.attemptId, before.attemptId.stringValue);
  assert.equal(listed.permissionType, "retake");
  assert.equal((await f.row()).released, true);
  await ok(await f.revoke());
  assert.equal((await f.list())[0].state, "done");
  assert.equal((await f.view()).score, 1);
  await ok(await f.grant({ hours: 1 }));
  f.at("12:00");
  assert.equal((await f.list())[0].state, "done");
  assert.equal((await f.view()).score, 1);
  assert.deepEqual(f.current(), before);
  assert.deepEqual((await f.row()).previous, []);
});

test("an open zero stays visible over two hidden attempts until a new manual release, never leaking the new score", async (t) => {
  const f = await fixture(t);
  f.at("10:15");
  await f.submit("a", false);
  f.at("11:00");
  await ok(await f.release(f.id));
  const initial = f.activeId(f.id);
  for (let i = 1; i <= 2; i++) {
    await ok(await f.grant());
    const preview = await f.preview();
    assert.equal(preview.previousResult, undefined);
    const pair = await Promise.all([
      f.startPreview(preview),
      f.startPreview(preview),
    ]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [200, 412]);
    const session = await ok(pair.find((r) => r.ok));
    assert.equal(session.previousResult.attemptId, initial);
    assert.equal(session.previousResult.score, 0);
    assert.equal(session.previousResult.total, 1);
    assert.equal((await ok(await f.start(f.id))).previousResult.score, 0);
    assert.equal((await f.row()).previous.length, i);
    await ok(await f.answer(f.id));
    const hidden = await ok(await f.finish(f.id));
    assert.equal(hidden.previousResult.score, 0);
    assert.equal(hidden.score, null);
    assert.equal(hidden.keyVersion, undefined);
    assert.equal(hidden.correction, undefined);
    assert.equal(hidden.waitingFor, "manual");
    assert.deepEqual(await f.view(), hidden);
    const row = await f.row();
    assert.equal(row.score, 1);
    assert.equal(row.permission.status, "used");
    assert.equal(row.permission.attemptId, session.attemptId);
    assert.equal(row.permissionHistory.length, i - 1);
  }
  await ok(await f.release(f.id));
  assert.equal((await f.view()).score, 1);
  assert.equal((await f.view()).previousResult, undefined);
});

for (const mode of ["afterAll", "afterClose", "instant"]) {
  test(
    mode + " preserves a released but never viewed grade when a retake starts",
    async (t) => {
      const f = await fixture(t, mode);
      f.at("10:15");
      await f.submit();
      await f.submit("b");
      f.at("11:00");
      await ok(await f.grant());
      const second = await ok(await f.start(f.id));
      assert.equal(second.previousResult.score, 1);
      assert.equal((await f.view("b")).score, 1);
      assert.equal((await ok(await f.finish(f.id))).score, 0);
      assert.equal((await f.view()).previousResult, undefined);
    },
  );
}
for (const mode of ["manual", "afterAll", "afterClose"]) {
  test(
    mode + " never exposes a previously hidden grade through a retake",
    async (t) => {
      const f = await fixture(t, mode);
      f.at("10:15");
      await f.submit();
      const old = f.activeId(f.id);
      await ok(await f.grant());
      assert.equal((await f.view()).score, null);
      assert.equal((await ok(await f.start(f.id))).previousResult, undefined);
      assert.equal(
        f.db.get("attemptHistory/" + old).fields.releasedAtArchive.booleanValue,
        false,
      );
      const result = await ok(await f.finish(f.id));
      assert.equal(result.score, null);
      assert.equal(result.previousResult, undefined);
    },
  );
}

test("a lost race with revoke or a failed commit leaves the original score, archive and permission consistent", async (t) => {
  const f = await fixture(t, "instant");
  f.at("10:15");
  await f.submit();
  const original = structuredClone(f.current());
  await ok(await f.grant());
  const send = globalThis.fetch;
  let mode = "failure";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) =>
        w.update?.name.includes("/attemptHistory/"),
      )
    ) {
      if (mode === "failure") return Response.json({}, { status: 503 });
      if (mode === "race") await ok(await f.revoke());
    }
    return send(url, init);
  });
  assert.equal((await f.start(f.id)).status, 503);
  assert.equal(f.slot().status.stringValue, "available");
  mode = "race";
  assert.equal((await f.start(f.id)).status, 412);
  assert.equal(f.slot().status.stringValue, "revoked");
  assert.deepEqual(f.current(), original);
  assert.deepEqual((await f.row()).previous, []);
  assert.equal((await f.view()).score, 1);
  mode = "success";
  await ok(await f.grant());
  await ok(await f.start(f.id));
  assert.equal((await f.row()).previous.length, 1);
});

test("reopening uses the ordinary entry rules and cannot turn a makeup into a second attempt", async (t) => {
  const f = await fixture(t);
  f.at("11:00");
  await ok(await f.grant());
  const old = await f.preview();
  await ok(await f.edit(f.id, "11:10"));
  assert.equal((await f.startPreview(old)).status, 412);
  assert.equal((await f.list())[0].permissionId, undefined);
  assert.equal((await ok(await f.start(f.id))).remaining, 10 * minute);
  assert.equal(f.slot().status.stringValue, "revoked");
  assert.equal(f.slot().revokedBy.stringValue, "system");
  await ok(await f.finish(f.id));
  f.at("11:15");
  assert.equal((await f.list())[0].state, "done");
  assert.equal((await f.preview()).alreadyStarted, true);
});

test("a late first start also preserves the closed group's unviewed results", async (t) => {
  const f = await fixture(t, "afterAll");
  f.at("10:15");
  await f.submit("b");
  f.at("11:00");
  await ok(await f.grant());
  const opened = await ok(await f.start(f.id));
  assert.equal(opened.previousResult, undefined);
  assert.equal((await f.view("b")).score, 1);
  assert.equal((await f.row()).state, "active");
  assert.equal((await f.row()).previous.length, 0);
});

test("a broken archive lookup never stops the current attempt or reveals another student's grade", async (t) => {
  const f = await fixture(t);
  f.at("10:15");
  await f.submit();
  f.at("11:00");
  await ok(await f.release(f.id));
  const old = f.activeId(f.id);
  await ok(await f.grant());
  const send = globalThis.fetch;
  let failures = 0;
  const offline = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      (url.endsWith(":batchGet") &&
        JSON.parse(init.body).documents.some((path) =>
          path.includes("/attemptHistory/"),
        )) ||
      (url.endsWith(":runQuery") &&
        JSON.parse(init.body).structuredQuery.from[0].collectionId ===
          "attemptHistory")
    ) {
      failures++;
      throw new Error("offline");
    }
    return send(url, init);
  });
  const opened = await ok(await f.start(f.id));
  assert.equal(opened.previousResult.score, 1);
  assert.equal(failures, 0);
  assert.equal((await ok(await f.start(f.id))).attemptId, opened.attemptId);
  const result = await ok(await f.finish(f.id));
  assert.equal(result.score, null);
  assert.equal(result.previousResult, undefined);
  assert.equal(failures, 2);
  offline.mock.restore();
  assert.equal((await f.view()).previousResult.score, 1);
  const archived = f.db.get("attemptHistory/" + old).fields;
  archived.studentId.stringValue = "b";
  assert.equal((await f.view()).previousResult, undefined);
  archived.studentId.stringValue = "a";
  archived.releasedAtArchive.booleanValue = false;
  assert.equal((await f.view()).previousResult, undefined);
});

test("a legacy permission next to a finished sheet cannot be reused", async (t) => {
  const f = await fixture(t, "instant");
  f.at("10:10");
  await f.submit();
  const legacy = {
    testId: { stringValue: f.id },
    studentId: { stringValue: "a" },
    grantedAt: { timestampValue: iso("10:00") },
    expiresAt: { timestampValue: iso("12:00") },
  };
  f.db.put("permissions/" + f.id + "_a", legacy);
  assert.equal((await f.preview()).alreadyStarted, true);
  const row = await f.row();
  assert.equal(row.permission.status, "used");
  assert.equal(row.permission.attemptId, f.activeId(f.id));
  const compact = (await summary(f.id)).students[0];
  const old = await ok(await page(f.id, compact.permissionRevision));
  assert.deepEqual(old.items, [row.permission]);
  await ok(await f.grant({ permissionId: row.permission.permissionId }));
  assert.equal((await f.row()).permissionHistory[0].status, "used");
  const renewed = (await summary(f.id)).students[0];
  assert.deepEqual(
    (await ok(await page(f.id, renewed.permissionRevision))).items,
    old.items,
  );
  assert.equal((await ok(await f.start(f.id))).previousResult.score, 1);
});

test("a partial permission stream cannot remove a member and leave a valid grant behind", async (t) => {
  const f = await fixture(t);
  f.at("11:00");
  await ok(await f.grant());
  const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (
      url.endsWith(":runQuery") &&
      JSON.parse(init.body).structuredQuery.from[0].collectionId ===
        "permissions"
    )
      return Response.json([{ error: { status: "UNAVAILABLE" } }]);
    return send(url, init);
  });
  assert.equal((await remove(f, group, "a")).status, 503);
  assert.ok(f.db.get("groups/" + group + "/members/a"));
  assert.equal(f.slot().status.stringValue, "available");
});
test("a missing transaction row cannot be treated as an absent attempt when granting", async (t) => {
  const f = await fixture(t);
  f.at("11:00");
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const result = await send(url, init);
    if (url.endsWith(":batchGet") && JSON.parse(init.body).newTransaction) {
      return Response.json(
        (await result.json()).filter((r) => !r.missing?.includes("/attempts/")),
      );
    }
    return result;
  });
  assert.equal((await f.grant()).status, 503);
  assert.equal(f.slot(), undefined);
});

test("reapproval invalidates a normal start preview and a teacher report even without any prior permission", async (t) => {
  const f = await fixture(t);
  const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  const path = "groups/" + group + "/members/a";
  async function rejoin() {
    await ok(await remove(f, group, "a"));
    f.db.put(path, { status: { stringValue: "pending" } });
    await ok(
      await handleMembers(
        req(
          "",
          { uid: "a", action: "approve", revision: f.db.get(path).updateTime },
          "POST",
          "&groupId=" + group,
        ),
        env,
        "owner",
      ),
    );
  }
  f.at("10:10");
  const preview = await f.preview();
  await rejoin();
  assert.equal((await f.startPreview(preview)).status, 412);
  assert.equal(f.current(), undefined);
  f.at("11:01");
  const old = await f.row();
  assert.ok(old.membershipId);
  await rejoin();
  assert.equal((await changeFromReport(f.id, old)).status, 412);
  assert.equal(f.slot(), undefined);
  const fresh = await f.row();
  assert.notEqual(fresh.membershipId, old.membershipId);
  await ok(await changeFromReport(f.id, fresh));
  assert.equal(f.slot().membershipId.stringValue, fresh.membershipId);
  assert.ok((await f.list()).find((x) => x.id === f.id).permissionId);
  const grant = structuredClone(f.slot());
  await rejoin();
  f.db.put("permissions/" + f.id + "_a", grant);
  assert.equal(
    (await f.list()).find((x) => x.id === f.id).permissionId,
    undefined,
  );
  assert.equal((await f.start(f.id)).ok, false);
  assert.equal(f.current(), undefined);
});
