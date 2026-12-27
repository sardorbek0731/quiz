import test from "node:test";
import assert from "node:assert/strict";
import { setup, ok, req, iso, minute } from "./quiz.mjs";
import { env } from "./firestore.mjs";
const { handleResults } = await import("../worker/results.ts");
const { startAttempt } = await import("../worker/attempts.ts");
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

test("makeup is available after closing only, with no early entry even on a legacy grant or early close", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.grant()).ok, false);
  await ok(await f.edit(f.id));
  assert.equal((await f.grant()).ok, false);
  f.db.put("permissions/" + f.id + "_b", {
    expiresAt: { timestampValue: iso("12:00") },
  });
  assert.notEqual((await f.list("b"))[0].state, "open");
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
  const status = f.db.get(member).fields.status;
  status.stringValue = "pending";
  assert.equal((await f.grant()).status, 404);
  status.stringValue = "approved";
  const p = (await ok(await f.grant({ reason: "  Dars  " }))).permission;
  assert.equal(p.reason, "Dars");
  assert.equal(p.grantedBy, "owner");
  assert.equal(Date.parse(p.expiresAt) - Date.now(), 24 * 60 * minute);
  assert.equal((await f.revoke({ reason: " " })).ok, false);
  const preview = await f.preview();
  status.stringValue = "removed";
  assert.equal((await f.revoke()).status, 404);
  assert.equal((await f.startPreview(preview)).status, 404);
  status.stringValue = "approved";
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
  await ok(await f.grant({ permissionId: row.permission.permissionId }));
  assert.equal((await f.row()).permissionHistory[0].status, "used");
  assert.equal((await ok(await f.start(f.id))).previousResult.score, 1);
});
