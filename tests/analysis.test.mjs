import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, req, iso } from "./quiz.mjs";
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const { studentAnalysis } = await import("../worker/studentAnalysis.ts");
const { createTest } = await import("../worker/tests.ts");
const { saveAnswer, startAttempt } = await import("../worker/attempts.ts");
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { handleKey } = await import("../worker/answerKey.ts");
const { default: worker } = await import("../worker/index.ts");

async function fixture(t, mode = "full", results = "instant") {
  const f = await setup(t, results, "best", mode);
  const id = await f.make("full");
  f.at("10:15");
  const submit = async (uid = "a", option = "b") => {
    const session = await ok(await f.start(id, uid));
    if (option)
      await ok(
        await saveAnswer(
          req(
            id,
            { questionId: session.questions[0].id, optionIds: [option] },
            "PUT",
            "",
            session.attemptId,
          ),
          env,
          uid,
        ),
      );
    return ok(await f.finish(id, uid));
  };
  const review = async () => (await f.review(id)).analysis;
  const open = async (preview, owner = "owner") =>
    openAnalysis(req(id, preview ?? (await review())), env, owner);
  const read = (attempt = f.activeId(id), uid = "a", version = 1, query = "") =>
    studentAnalysis(
      req(id, undefined, "GET", "&version=" + version + query, attempt),
      env,
      uid,
    );
  const history = () =>
    attemptHistory(req(id, undefined, "GET"), env, "student", "a").then(ok);
  const view = () => f.start(id, "a", "&result=1").then(ok);
  const audit = () => f.db.get("auditLog/analysis_" + id)?.fields;
  const fields = () => f.db.get("tests/" + id).fields;
  return { ...f, id, submit, review, open, read, history, view, audit, fields };
}

test("draft defaults closed, refuses invalid modes and preserves the selected mode independently of score and release settings", async (t) => {
  const f = await setup(t, "manual", "latest");
  const { id } = await ok(await f.save("fixed"));
  const draft = () => f.draft(id).then(ok);
  assert.equal((await draft()).analysisMode, "closed");
  const edit = async (analysisMode) =>
    createTest(
      req(id, { ...(await draft()), analysisMode }, "PUT"),
      env,
      "owner",
    );
  for (const invalid of ["", null, 0, true, "test", ["full"]])
    assert.equal((await edit(invalid)).status, 400);
  await ok(await edit("full"));
  await ok(await edit(undefined));
  assert.equal((await draft()).analysisMode, "full");
  await ok(await edit("mistakes"));
  const beforePublish = await draft();
  await ok(await f.publish(id));
  assert.equal(
    (
      await createTest(
        req(id, { ...beforePublish, analysisMode: "full" }, "PUT"),
        env,
        "owner",
      )
    ).status,
    400,
  );
  const [published] = await ok(await f.all());
  assert.equal(published.analysisMode, "mistakes");
  assert.equal(published.scorePolicy, "latest");
  assert.equal(published.results, "manual");
  assert.equal(published.analysisOpenedAt, undefined);
});

test("closed, old and unknown modes never expose answers, never lock another grant and cannot be enabled by a forged request", async (t) => {
  const f = await fixture(t, "closed");
  await f.submit();
  f.at("11:00");
  for (const mode of ["closed", undefined, "unknown"]) {
    if (mode) f.fields().analysisMode = { stringValue: mode };
    else delete f.fields().analysisMode;
    assert.equal((await f.review()).revision, null);
    assert.equal((await f.open({ mode: "full", revision: "x" })).status, 409);
    assert.equal((await f.read()).status, 404);
    assert.equal((await f.view()).analysis, undefined);
    assert.equal((await f.history()).items[0].analysis, undefined);
  }
  assert.equal(f.audit(), undefined);
  await ok(await f.retake(f.id, "a"));
});

for (const results of ["instant", "afterClose", "afterAll", "manual"]) {
  test(
    results +
      " keeps publishing and analysis separate with a single irreversible, audited teacher action",
    async (t) => {
      const f = await fixture(t, "full", results);
      const { id } = f;
      const result = await f.submit();
      assert.equal(result.analysis, undefined);
      assert.equal(result.analysisMode, "full");
      const combined = () =>
        attemptHistory(
          req(
            id,
            undefined,
            "POST",
            "&confirmRelease=1&withResult=1",
            f.activeId(id),
          ),
          env,
          "student",
          "a",
        ).then(ok);
      assert.equal((await combined()).result.analysis, undefined);
      assert.equal((await f.read()).status, 404);
      assert.equal((await f.review()).revision, null);
      f.at("11:00");
      if (results === "manual") {
        assert.equal((await f.review()).revision, null);
        assert.equal((await f.view()).score, null);
        await ok(await f.release(id));
      }
      assert.equal((await f.view()).score, 1);
      assert.equal((await f.read()).status, 404);
      assert.equal(f.audit(), undefined);
      const preview = await f.review();
      assert.ok(preview.revision);
      assert.equal((await f.open(preview, "other")).status, 404);
      assert.equal(
        (await f.open({ ...preview, mode: "mistakes" })).status,
        409,
      );
      assert.equal(
        (await f.open({ ...preview, revision: "stale" })).status,
        409,
      );
      const opened = await ok(await f.open(preview));
      assert.equal(opened.openedAt, iso("11:00"));
      assert.equal(f.audit().action.stringValue, "openAnalysis");
      assert.equal(f.audit().teacherId.stringValue, "owner");
      assert.equal(f.audit().mode.stringValue, "full");
      assert.equal(f.audit().at.timestampValue, opened.openedAt);
      const audit = structuredClone(f.audit());
      assert.equal((await f.open(preview)).status, 409);
      const expected = { mode: "full", version: 1 };
      assert.deepEqual((await f.view()).analysis, expected);
      const page = await combined();
      assert.deepEqual(page.result.analysis, expected);
      assert.deepEqual(page.result.analysis, page.items[0].analysis);
      assert.doesNotMatch(
        JSON.stringify(page.result),
        /options|answers|teacherId|openedBy/,
      );
      assert.deepEqual((await f.history()).items[0].analysis, expected);
      const response = await f.read();
      assert.match(response.headers.get("Cache-Control"), /no-store/);
      const data = await ok(response);
      assert.equal(data.questions[0].state, "correct");
      assert.equal(
        data.questions[0].options.find((o) => o.text === "B").chosen,
        true,
      );
      assert.equal((await f.review()).revision, null);
      assert.equal((await f.edit(id, "12:00")).status, 409);
      assert.equal((await f.retake(id, "a")).status, 409);
      assert.equal((await f.retake(id, "b")).status, 409);
      assert.equal((await f.start(id, "b")).ok, false);
      assert.equal(
        (await f.results(id)).every((s) => !s.canGrant),
        true,
      );
      assert.deepEqual(f.audit(), audit);
    },
  );
}

test("mistakes returns only missed question numbers, texts and states, including blanks but excluding correct answers", async (t) => {
  const f = await fixture(t, "mistakes");
  const wrong = await f.submit("a", "a");
  const blank = await f.submit("b", null);
  const perfect = await f.submit("c", "b");
  f.at("11:00");
  await ok(await f.open());
  for (const [attempt, uid, state] of [
    [wrong, "a", "wrong"],
    [blank, "b", "blank"],
    [perfect, "c", null],
  ]) {
    const data = await ok(
      await f.read(attempt.attemptId, uid, 1, "&mode=full"),
    );
    assert.deepEqual(data, {
      mode: "mistakes",
      version: 1,
      attemptId: attempt.attemptId,
      questions: state ? [{ number: 1, text: "Q", state }] : [],
    });
    assert.doesNotMatch(
      JSON.stringify(data),
      /options|chosen|correct|answers|reason|deviceId|teacherId/,
    );
  }
  assert.equal((await f.retake(f.id, "a")).status, 409);
  assert.equal((await f.edit(f.id, "12:00")).status, 409);
});

test("a released archive keeps its saved choices and order, and a hidden archive never becomes available", async (t) => {
  const f = await fixture(t, "full", "manual");
  const { id } = f;
  const first = await f.submit("a", "a");
  const original = structuredClone(f.db.get("attempts/" + id + "_a"));
  f.at("11:00");
  await ok(await f.release(id));
  await ok(await f.retake(id, "a"));
  const hidden = await f.submit("a", null);
  await ok(await f.retake(id, "a"));
  await f.submit();
  await ok(await f.release(id));
  await ok(await f.open());
  const page = await f.history();
  assert.deepEqual(
    page.items.map((row) => row.analysis?.mode),
    ["full", undefined, "full"],
  );
  assert.equal((await f.read(hidden.attemptId)).status, 404);
  const review = await ok(await f.read(first.attemptId));
  const q = review.questions[0];
  assert.deepEqual(
    q.options.map((o) => o.text),
    original.fields.order.arrayValue.values[0].mapValue.fields.options.arrayValue.values.map(
      (o) => o.stringValue.toUpperCase(),
    ),
  );
  assert.deepEqual(
    q.options.find((o) => o.chosen),
    { text: "A", chosen: true, correct: false },
  );
  assert.deepEqual(
    q.options.find((o) => o.correct),
    { text: "B", chosen: false, correct: true },
  );
  assert.doesNotMatch(
    JSON.stringify(review),
    /permission|leaves|reason|teacherId|score|deviceId/,
  );
  assert.equal((await f.read(first.attemptId, "b")).status, 404);
  assert.equal(
    (await f.read(first.attemptId, "a", 1, "&studentId=b")).status,
    404,
  );
});

test("open analysis never releases a pending manual score or its questions", async (t) => {
  const f = await fixture(t, "full", "manual");
  await f.submit("a");
  await f.submit("b");
  f.at("11:00");
  await ok(await f.release(f.id));
  await ok(await f.retake(f.id, "a"));
  await f.submit("a", "a");
  await ok(await f.open());
  assert.equal((await f.read()).status, 404);
  assert.equal((await f.view()).analysis, undefined);
  assert.equal((await f.view()).score, null);
  assert.equal((await f.history()).items[0].analysis, undefined);
  await ok(await f.release(f.id));
  assert.equal((await ok(await f.read())).questions[0].state, "wrong");
});

test("active attempts, even for former members, and unused makeup and retake slots delay opening", async (t) => {
  const f = await fixture(t);
  const { id } = f;
  await f.submit();
  f.at("10:55");
  await ok(await f.start(id, "b"));
  f.at("11:00");
  const member = f.db.get(
    "groups/" + f.fields().groupId.stringValue + "/members/b",
  ).fields;
  member.status = { stringValue: "removed" };
  assert.equal((await f.review()).revision, null);
  member.status = { stringValue: "approved" };
  await ok(await f.finish(id, "b"));
  const old = await f.review();
  await ok(await f.retake(id, "c", { hours: 1 }));
  assert.equal((await f.review()).revision, null);
  assert.equal((await f.open(old)).status, 409);
  f.at("12:00");
  const preview = await f.review();
  assert.ok(preview.revision);
  await ok(await f.retake(id, "a"));
  const original = f.activeId(id);
  const start = await ok(await f.start(id, "a", "&preview=1"));
  assert.equal((await f.review()).revision, null);
  await ok(await f.retake(id, "a", { action: "revoke" }));
  assert.equal((await f.open(preview)).status, 409);
  await ok(await f.open());
  const stale = req(id);
  stale.headers.set("X-Start-Revision", start.startRevision);
  assert.equal((await startAttempt(stale, env, "a")).ok, false);
  assert.equal(f.activeId(id), original);
});

test("a new grant invisible to the initial query invalidates an in-flight opening, even when the other pupil never started", async (t) => {
  const f = await fixture(t);
  await f.submit();
  f.at("11:00");
  const preview = await f.review();
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !raced &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some(
        (w) => w.update?.fields.analysisOpenedAt,
      )
    ) {
      raced = true;
      await ok(await f.retake(f.id, "b"));
    }
    return send(url, init);
  });
  assert.equal((await f.open(preview)).status, 409);
  assert.ok(raced);
  assert.equal(f.audit(), undefined);
  assert.equal((await f.read()).status, 404);
  assert.equal((await f.review()).revision, null);
  await ok(await f.start(f.id, "b"));
});

for (const action of ["grant", "reopen"]) {
  test(
    "opening first rejects a racing " + action + " transaction",
    async (t) => {
      const f = await fixture(t);
      await f.submit();
      f.at("11:00");
      const preview = await f.review();
      const send = globalThis.fetch;
      let raced = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!raced && url.endsWith(":commit")) {
          raced = true;
          await ok(await f.open(preview));
        }
        return send(url, init);
      });
      const response =
        action === "grant"
          ? await f.retake(f.id, "b")
          : await f.edit(f.id, "12:00");
      assert.equal(response.ok, false);
      assert.ok(raced);
      assert.equal(f.db.get("permissions/" + f.id + "_b"), undefined);
      assert.equal(f.fields().closesAt.timestampValue, iso("11:00"));
      await ok(await f.read());
    },
  );
}

test("an incomplete permission read cannot disclose answers after a new makeup grant", async (t) => {
  const f = await fixture(t);
  await f.submit();
  f.at("11:00");
  const preview = await f.review();
  assert.ok(preview.revision);
  await ok(await f.retake(f.id, "c", { hours: 1 }));
  const original = globalThis.fetch;
  let incomplete;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (
      incomplete &&
      url.endsWith(":runQuery") &&
      JSON.parse(init.body).structuredQuery.from[0].collectionId ===
        "permissions"
    )
      return Response.json(incomplete);
    return original(url, init);
  });
  for (incomplete of [[], [{}], [{ document: {} }]]) {
    assert.equal((await f.open(preview)).status, 503);
    assert.equal(f.fields().analysisOpenedAt, undefined);
    assert.equal(f.audit(), undefined);
  }
  incomplete = null;
  assert.equal((await f.open(preview)).status, 409);
  f.at("12:00");
  await ok(await f.open());
});

test("a failed commit leaves no audit or exposure, parallel confirmations succeed once", async (t) => {
  const f = await fixture(t);
  await f.submit();
  f.at("11:00");
  const preview = await f.review();
  const send = globalThis.fetch;
  const offline = t.mock.method(globalThis, "fetch", async (url, init) =>
    url.endsWith(":commit")
      ? Response.json({}, { status: 503 })
      : send(url, init),
  );
  assert.equal((await f.open(preview)).status, 503);
  offline.mock.restore();
  assert.equal(f.fields().analysisOpenedAt, undefined);
  assert.equal(f.audit(), undefined);
  assert.equal((await f.read()).status, 404);
  const both = await Promise.all([f.open(preview), f.open(preview)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(f.audit().mode.stringValue, "full");
});

test("scope is restricted to active membership, one learner, one test and a matching complete grade", async (t) => {
  const f = await fixture(t);
  const { id } = f;
  await f.submit();
  const other = await f.submit("b");
  f.at("11:00");
  await ok(await f.open());
  assert.equal((await f.read(other.attemptId)).status, 404);
  assert.equal((await f.read("../testKeys")).status, 404);
  assert.equal((await f.read(crypto.randomUUID())).status, 404);
  assert.equal((await f.read(f.activeId(id), "a", 2)).status, 412);
  const member = f.db.get(
    "groups/" + f.fields().groupId.stringValue + "/members/a",
  ).fields;
  member.status = { stringValue: "removed" };
  assert.equal((await f.read()).status, 404);
  member.status = { stringValue: "approved" };
  const a = f.db.get("attempts/" + id + "_a").fields;
  a.score.integerValue = "0";
  assert.equal((await f.read()).status, 409);
  a.score.integerValue = "1";
  const order = a.order;
  delete a.order;
  assert.equal((await f.read()).status, 409);
  a.order = order;
  await ok(await f.cancel(id));
  assert.equal((await f.read()).status, 404);
  for (const [role, method] of [
    ["teacher", "POST"],
    ["student", "GET"],
  ]) {
    const url = "https://quiz.invalid/api/" + role + "/analysis?testId=" + id;
    assert.equal(
      (await worker.fetch(new Request(url, { method }), env)).status,
      401,
    );
    assert.equal(
      (await worker.fetch(new Request(url, { method: "PATCH" }), env)).status,
      404,
    );
  }
});

for (const [problem, damage] of [
  ["missing test version", ({ test }) => delete test.keyVersion],
  ["missing key version", ({ key }) => delete key.keyVersion],
  [
    "changed key",
    ({ key, q }) =>
      (key.answers.mapValue.fields[
        q.id.stringValue
      ].arrayValue.values[0].stringValue = "a"),
  ],
  ["changed text", ({ q }) => (q.text.stringValue = "Replaced")],
  ["blank question", ({ q }) => (q.text.stringValue = " ")],
  [
    "duplicate labels",
    ({ q }) =>
      (q.options.arrayValue.values[0].mapValue.fields.text.stringValue = "B"),
  ],
  ["mismatched grade", ({ sheet }) => (sheet.score.integerValue = "0")],
  ["missing order", ({ sheet }) => delete sheet.order],
  ["missing stored answer", ({ sheet }) => delete sheet.answers],
]) {
  test(
    "opening refuses " +
      problem +
      " without locking retakes or hiding a healthy grade",
    async (t) => {
      const f = await fixture(t);
      await f.submit();
      await f.submit("b");
      f.at("11:00");
      const before = await f.review();
      const sheet = f.db.get("attempts/" + f.id + "_b").fields;
      const key = f.db.get("testKeys/" + f.id).fields;
      const q = f.db.get("testContent/" + f.id).fields.questions.arrayValue
        .values[0].mapValue.fields;
      damage({ test: f.fields(), sheet, key, q });
      assert.equal((await f.open(before)).status, 409);
      assert.equal(f.fields().analysisOpenedAt, undefined);
      assert.equal(f.audit(), undefined);
      assert.equal((await f.view()).score, 1);
      assert.equal((await f.read()).status, 404);
      await ok(await f.retake(f.id, "a"));
    },
  );
}

for (const released of [true, false]) {
  test(
    "analysis checks only accessible archives, released=" + released,
    async (t) => {
      const f = await fixture(t, "mistakes", "manual");
      const first = await f.submit();
      f.at("11:00");
      if (released) await ok(await f.release(f.id));
      await ok(await f.retake(f.id, "a"));
      await f.submit();
      await ok(await f.release(f.id));
      const archive = f.db.get("attemptHistory/" + first.attemptId).fields;
      const order = archive.order;
      delete archive.order;
      const opened = await f.open();
      assert.equal(opened.status, released ? 409 : 200);
      if (released) {
        assert.equal(f.audit(), undefined);
        archive.order = order;
        await ok(await f.open());
      }
      assert.equal(
        (await f.read(first.attemptId)).status,
        released ? 200 : 404,
      );
    },
  );
}

test("changing even a valid snapshot or key invalidates an older analysis confirmation", async (t) => {
  const f = await fixture(t);
  await f.submit();
  f.at("11:00");
  for (const collection of ["testKeys", "testContent"]) {
    const before = await f.review();
    const path = collection + "/" + f.id;
    f.db.put(path, f.db.get(path).fields);
    assert.equal((await f.open(before)).status, 409);
    assert.equal(f.audit(), undefined);
  }
  await ok(await f.open());
  assert.equal((await f.read()).status, 200);
});

test("analysis checks the last batch on confirmation and rolls back an interrupted read", async (t) => {
  const f = await fixture(t);
  await f.submit();
  f.at("11:00");
  const original = f.db.get("attempts/" + f.id + "_a").fields;
  for (let i = 1; i <= 50; i++) {
    f.db.put("attempts/" + f.id + "_student" + i, {
      ...original,
      attemptId: { stringValue: crypto.randomUUID() },
      studentId: { stringValue: "student" + i },
    });
  }
  let batches = 0;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!url.endsWith(":batchGet")) return send(url, init);
    const body = JSON.parse(init.body);
    if (body.mask?.fieldPaths.includes("order")) {
      assert.ok(body.transaction);
      assert.ok(body.documents.length <= 25);
      if (++batches === 2) return Response.json({}, { status: 503 });
    }
    return send(url, init);
  });
  const preview = await f.review();
  assert.equal(batches, 0);
  assert.equal((await f.open(preview)).status, 503);
  assert.equal(f.audit(), undefined);
  const last = f.db.get("attempts/" + f.id + "_student50").fields;
  last.score.integerValue = "0";
  assert.equal((await f.open(preview)).status, 409);
  assert.equal(f.fields().analysisOpenedAt, undefined);
  last.score.integerValue = "1";
  await ok(await f.open(preview));
  assert.equal((await f.read()).status, 200);
});

test("a running regrade blocks opening, completed regrades invalidate older requests and reveal only the active key", async (t) => {
  const f = await fixture(t);
  const { id } = f;
  await f.submit();
  f.at("11:00");
  async function change(option) {
    const key = await ok(
      await handleKey(req(id, undefined, "GET"), env, "owner"),
    );
    const act = async (body) =>
      ok(await handleKey(req(id, body), env, "owner"));
    const job = await act({
      action: "preview",
      questionId: key.questions[0].id,
      revision: key.revision,
      correct: [option],
      reason: "Tekshiruv",
    });
    const advance = () => act({ action: "advance", jobId: job.id });
    const ready = await advance();
    await act({ action: "confirm", jobId: job.id, revision: ready.revision });
    await advance();
    return advance;
  }
  const preview = await f.review();
  const activate = await change("a");
  assert.equal((await f.review()).revision, null);
  assert.equal((await f.open(preview)).status, 409);
  await activate();
  assert.equal((await f.open(preview)).status, 409);
  await ok(await f.open());
  assert.equal((await f.read()).status, 412);
  const read = async (version) =>
    ok(await f.read(f.activeId(id), "a", version));
  assert.equal((await read(2)).questions[0].state, "wrong");
  const activateAgain = await change("b");
  assert.equal((await read(2)).questions[0].state, "wrong");
  await activateAgain();
  assert.equal((await f.read(f.activeId(id), "a", 2)).status, 412);
  assert.equal((await read(3)).questions[0].state, "correct");
  assert.equal((await f.view()).analysis.version, 3);
  assert.equal((await f.retake(id, "b")).status, 409);
});

test("opening analysis refreshes an existing dashboard even after the deadline", async (t) => {
  const { listStudentTests } = await import("../worker/studentTests.ts");
  const f = await fixture(t);
  await f.submit();
  f.at("11:05");
  const panel = (knownMemberships) =>
    listStudentTests(env, "a", true, { knownMemberships }).then(ok);
  const first = await panel(null);
  assert.deepEqual(first.tests[0].notices, ["result"]);
  await ok(await f.open());
  const fresh = await panel(first.memberships);
  assert.deepEqual(fresh.tests[0].notices, ["result", "analysis"]);
  assert.equal((await panel(fresh.memberships)).unchanged, true);
});
