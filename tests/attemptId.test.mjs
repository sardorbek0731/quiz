import { leaveEvent } from "./quiz.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { ok, setup, req, transferAttempt } from "./quiz.mjs";
const { startAttempt, saveAnswer, finishAttempt } = await import(
  "../worker/attempts.ts"
);
const { handleResults } = await import("../worker/results.ts");
const { studentAnswers } = await import("../worker/studentAnswers.ts");
const { addTime } = await import("../worker/extraTime.ts");
const { recordLeave } = await import("../worker/flags.ts");
const { firestore, queryRows } = await import("../worker/groups.ts");
const { default: worker } = await import("../worker/index.ts");
test("one incomplete legacy identity does not stop a valid scheduled grade", async (t) => {
  const f = await current(t);
  await ok(await f.start(f.id, "b"));
  const b = f.db.get("attempts/" + f.id + "_b").fields;
  delete b.attemptId;
  delete b.startedAt;
  f.at("11:01");
  await tick();
  assert.equal(f.doc().fields.status.stringValue, "submitted");
  assert.equal(
    f.db.get("attempts/" + f.id + "_b").fields.status.stringValue,
    "active",
  );
});
const tick = () =>
  worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, env);

test("granting to a student with no attempt conflicts if the student starts while the teacher is confirming", async (t) => {
  const f = await setup(t, "instant"),
    id = await f.make("fixed");
  f.at("11:15");
  const send = globalThis.fetch;
  let session;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !session &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) =>
        w.update?.name.includes("/permissions/"),
      )
    ) {
      await ok(await f.edit(id, "12:00"));
      session = await ok(await f.start(id));
    }
    return send(url, init);
  });
  await stale(await f.retake(id, "a"));
  assert.equal(f.activeId(id), session.attemptId);
  assert.equal(f.db.get("permissions/" + id + "_a"), undefined);
});

test("an expired retake preview cannot silently start a shorter ordinary test", async (t) => {
  const f = await setup(t, "instant"),
    id = await f.make("fixed");
  f.at("10:40");
  f.db.put("permissions/" + id + "_a", {
    expiresAt: { timestampValue: "2032-10-05T10:41:00.000Z" },
  });
  const preview = await ok(await f.start(id, "a", "&preview=1"));
  assert.equal(preview.retake, true);
  f.at("10:42");
  const r = req(id);
  r.headers.set("X-Start-Revision", preview.startRevision);
  await stale(await startAttempt(r, env, "a"));
  assert.equal(f.activeId(id), undefined);
});

test("regrading stores original attempt identifiers for the current and archived grade changes", async (t) => {
  const f = await current(t);
  const { handleKey } = await import("../worker/answerKey.ts");
  const second = await f.retake();
  await ok(await f.finish(f.id));
  f.at("11:10");
  const key = await ok(
    await handleKey(req(f.id, undefined, "GET"), env, "owner"),
  );
  const act = (body) => handleKey(req(f.id, body), env, "owner").then(ok);
  const job = await act({
    action: "preview",
    revision: key.revision,
    questionId: key.questions[0].id,
    correct: ["a"],
    reason: "Kalitdagi xato",
  });
  const next = () => act({ action: "advance", jobId: job.id });
  const ready = await next();
  await act({ action: "confirm", jobId: job.id, revision: ready.revision });
  await next();
  assert.equal((await next()).phase, "done");
  const entries = await f.collect("gradeChanges");
  assert.deepEqual(
    entries.map((row) => row.attemptId.stringValue).sort(),
    [f.first.attemptId, second.attemptId].sort(),
  );
  assert.equal(
    (await ok(await f.actions(second.attemptId).result())).attemptId,
    second.attemptId,
  );
  await stale(await f.firstActions.result());
});

async function stale(response) {
  assert.equal(response.status, 412);
  const error = await response.json();
  assert.equal(error.code, "STALE_ATTEMPT");
  assert.equal(error.score, undefined);
  assert.equal(error.attemptId, undefined);
}
async function current(t) {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:30");
  const preview = await ok(await f.start(id, "a", "&preview=1"));
  const path = "attempts/" + id + "_a";
  const first = await ok(await f.start(id));
  const questionId = first.questions[0].id;
  const send = (attemptId, method = "POST", query = "", body) =>
    req(id, body, method, query, attemptId);
  const actions = (attemptId) => {
    let sequence = 0;
    return {
      put: () =>
        saveAnswer(
          send(attemptId, "PUT", "", { questionId, optionIds: ["b"] }),
          env,
          "a",
        ),
      finish: () => finishAttempt(send(attemptId, "PATCH"), env, "a"),
      leave: () =>
        recordLeave(leaveEvent(send(attemptId), ++sequence), env, "a"),
      sync: () => startAttempt(send(attemptId, "POST", "&sync=1"), env, "a"),
      result: () =>
        startAttempt(send(attemptId, "POST", "&result=1"), env, "a"),
      resume: (device = "phone") => {
        const request = send(attemptId, "POST", "&resume=1");
        request.headers.set("X-Device", device);
        return startAttempt(request, env, "a");
      },
      extra: (timeRevision = 0, minutes = 5) =>
        addTime(
          send(attemptId, "POST", "&studentId=a", { minutes, timeRevision }),
          env,
          "owner",
        ),
      details: () =>
        studentAnswers(send(attemptId, "GET", "&studentId=a"), env, "owner"),
      grant: () =>
        handleResults(
          send(attemptId, "POST", "&studentId=a", {
            action: "grant",
            type: "retake",
            reason: "Tuzatish",
          }),
          env,
          "owner",
        ),
    };
  };
  const firstActions = actions(first.attemptId);
  const replay = () => {
    const r = req(id);
    r.headers.set("X-Start-Revision", preview.startRevision);
    return startAttempt(r, env, "a");
  };
  const collect = async (collectionId) => {
    const result = await queryRows(
      await firestore(env, "runQuery", {
        structuredQuery: { from: [{ collectionId }] },
      }),
    );
    return result.flatMap(({ document }) =>
      document ? [document.fields] : [],
    );
  };
  const retake = async () => {
    await ok(await firstActions.put());
    await ok(await firstActions.finish());
    await ok(await firstActions.grant());
    return ok(await f.start(id));
  };
  return {
    ...f,
    first,
    firstActions,
    actions,
    send,
    id,
    path,
    replay,
    collect,
    retake,
    doc: () => f.db.get(path),
  };
}

test("a server UUID survives list, resume, answer, extension, device transfer, grading and result refresh", async (t) => {
  const f = await current(t);
  const id = f.first.attemptId;
  assert.match(
    id,
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  const a = f.firstActions;
  assert.equal((await f.list())[0].attemptId, id);
  assert.equal((await f.results(f.id))[0].attemptId, id);
  assert.equal((await ok(await a.sync())).attemptId, id);
  await ok(await a.put());
  await ok(await a.extra());
  assert.equal(
    (await f.collect("auditLog")).find(
      (x) => x.action.stringValue === "addTime",
    ).attemptId.stringValue,
    id,
  );
  assert.equal((await a.resume("desktop")).status, 409);
  const desktop = await ok(await transferAttempt(f.id, id, "desktop"));
  assert.equal(desktop.attemptId, id);
  assert.deepEqual(desktop.answers[f.first.questions[0].id], ["b"]);
  assert.equal((await a.sync()).status, 409);
  assert.equal((await a.put()).status, 409);
  const phone = await ok(await transferAttempt(f.id, id, "phone"));
  assert.equal(phone.attemptId, id);
  const finish = () => {
    const request = f.send(id, "PATCH");
    request.headers.set("X-Attempt-Window", phone.windowId);
    return finishAttempt(request, env, "a");
  };
  const result = await ok(await finish());
  assert.equal(result.attemptId, id);
  assert.equal(result.score, 1);
  assert.deepEqual(await ok(await finish()), result);
  assert.equal((await ok(await a.result())).attemptId, id);
  assert.equal((await f.list())[0].attemptId, id);
  assert.equal((await f.results(f.id))[0].attemptId, id);
});

test("one time grant survives a replay, another deliberate grant and a late duplicate", async (t) => {
  const f = await current(t);
  const a = f.firstActions;
  const revision = async () =>
    (await f.results(f.id)).find((s) => s.uid === "a").timeRevision;
  const initial = await revision();
  assert.equal(initial, 0);
  await ok(await a.put());
  await ok(await a.extra(initial));
  const first = structuredClone(f.doc());
  await ok(await a.extra(initial));
  assert.deepEqual(f.doc(), first);
  assert.equal((await ok(await a.sync())).remaining, 35 * 60000);
  assert.equal((await a.extra(initial, 10)).status, 412);
  assert.equal((await a.extra(2)).status, 412);
  assert.equal(await revision(), 1);
  await ok(await a.extra(await revision()));
  await ok(await a.extra(initial));
  assert.equal((await ok(await a.sync())).remaining, 40 * 60000);
  assert.equal(await revision(), 2);
  const grants = (await f.collect("auditLog")).filter(
    (x) => x.action.stringValue === "addTime",
  );
  assert.equal(grants.length, 2);
  assert.equal(
    Date.parse(f.doc().fields.nextGradeAt.timestampValue),
    Date.now() + 40 * 60000 + 5001,
  );
});

test("parallel time grants for one revision update the deadline and audit only once", async (t) => {
  const f = await current(t);
  const a = f.firstActions;
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      await ok(await a.extra());
    }
    return send(url, init);
  });
  await ok(await a.extra());
  assert.ok(raced);
  assert.equal((await ok(await a.sync())).remaining, 35 * 60000);
  assert.equal(
    (await f.collect("auditLog")).filter(
      (x) => x.action.stringValue === "addTime",
    ).length,
    1,
  );
});

test("a lost time grant acknowledgement is safe to repeat in a full-duration attempt", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("full");
  f.at("10:55");
  const session = await ok(await f.start(id));
  const grant = (timeRevision) =>
    addTime(
      req(
        id,
        { minutes: 5, timeRevision },
        "POST",
        "&studentId=a",
        session.attemptId,
      ),
      env,
      "owner",
    );
  for (const bad of [undefined, null, -1, "0", 1.5, Number.MAX_SAFE_INTEGER])
    assert.equal((await grant(bad)).status, 412);
  const send = globalThis.fetch;
  let lost = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const result = await send(url, init);
    if (url.endsWith(":commit")) {
      assert.equal(result.ok, true);
      if (++lost === 2) throw new Error("Response lost after commit");
      return Response.json({}, { status: 503 });
    }
    return result;
  });
  await ok(await grant(0));
  assert.equal(lost, 1);
  await ok(await grant(0));
  assert.equal(
    (await ok(await f.start(id, "a", "&sync=1"))).remaining,
    35 * 60000,
  );
  await ok(await grant(1));
  await ok(await grant(1));
  assert.equal(lost, 2);
  assert.equal(
    (await ok(await f.start(id, "a", "&sync=1"))).remaining,
    40 * 60000,
  );
});

test("same-millisecond retake retains the archived ID and rejects delayed student and teacher requests", async (t) => {
  const f = await current(t);
  const old = f.firstActions;
  const delayed = f.send(f.first.attemptId, "PATCH");
  const second = await f.retake();
  const [archive] = await f.collect("attemptHistory");
  assert.equal(archive.attemptId.stringValue, f.first.attemptId);
  assert.equal(
    archive.startedAt.timestampValue,
    f.doc().fields.startedAt.timestampValue,
  );
  assert.notEqual(second.attemptId, f.first.attemptId);
  const copy = structuredClone(f.doc());
  await stale(await finishAttempt(delayed, env, "a"));
  for (const task of [
    old.put,
    old.finish,
    old.sync,
    old.result,
    old.leave,
    old.extra,
    old.grant,
    () => old.resume("desktop"),
    f.replay,
  ])
    await stale(await task());
  assert.deepEqual(f.doc(), copy);
  assert.deepEqual(await f.collect("attemptFlags"), []);
  const fresh = f.actions(second.attemptId);
  assert.equal((await ok(await fresh.finish())).score, 0);
  await stale(await old.details());
  await stale(await old.grant());
  await stale(await old.finish());
  await stale(await old.result());
  assert.equal((await ok(await fresh.result())).score, 0);
  assert.deepEqual((await ok(await fresh.details()))[0].chosen, []);
  assert.equal((await f.collect("attemptHistory")).length, 1);
});

for (const kind of ["missing", "other student", "other test"]) {
  test(
    "no attempt-specific operation accepts an ID that is " + kind,
    async (t) => {
      const f = await current(t);
      const foreign =
        kind === "missing"
          ? undefined
          : kind === "other student"
            ? (await ok(await f.start(f.id, "b"))).attemptId
            : (await ok(await f.start(await f.make("full")))).attemptId;
      const wrong = f.actions(foreign);
      const copy = structuredClone(f.doc());
      for (const task of [
        wrong.put,
        wrong.finish,
        wrong.sync,
        wrong.resume,
        wrong.result,
        wrong.extra,
        wrong.leave,
        wrong.grant,
      ])
        await stale(await task());
      assert.deepEqual(f.doc(), copy);
      await ok(await f.firstActions.finish());
      await stale(await wrong.details());
      await stale(await wrong.grant());
      assert.equal(f.doc().fields.attemptId.stringValue, f.first.attemptId);
    },
  );
}

test("an unused permission cannot be consumed by old starts, resumes, finishes or results", async (t) => {
  const f = await current(t);
  const old = f.firstActions;
  await ok(await old.finish());
  await ok(await old.grant());
  for (const task of [old.resume, old.sync, old.result, old.finish]) {
    assert.equal((await ok(await task())).attemptId, f.first.attemptId);
  }
  assert.equal((await old.put()).status, 410);
  assert.equal((await old.leave()).status, 400);
  await stale(await old.grant());
  await stale(await f.replay());
  await stale(await startAttempt(req(f.id), env, "a"));
  assert.equal(f.activeId(f.id), f.first.attemptId);
  assert.deepEqual(await f.collect("attemptHistory"), []);
  const next = await ok(await f.start(f.id));
  assert.notEqual(next.attemptId, f.first.attemptId);
});

test("two submissions of a start preview create one attempt with one identity", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  f.at("10:30");
  const preview = await ok(await f.start(id, "a", "&preview=1"));
  assert.equal(preview.attemptId, undefined);
  assert.equal(f.activeId(id), undefined);
  const create = () => {
    const r = req(id);
    r.headers.set("X-Start-Revision", preview.startRevision);
    return startAttempt(r, env, "a");
  };
  const pair = await Promise.all([create(), create()]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 412]);
  const winner = await ok(pair.find((r) => r.ok));
  assert.equal(winner.attemptId, f.activeId(id));
  assert.equal((await ok(await f.start(id))).attemptId, winner.attemptId);
});

test("a start raced by a permission update cannot consume the new opportunity", async (t) => {
  const f = await current(t);
  await ok(await f.firstActions.finish());
  await ok(await f.firstActions.grant());
  const send = globalThis.fetch;
  let changed = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !changed &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) => w.update?.fields.attemptId)
    ) {
      changed = true;
      const path = "permissions/" + f.id + "_a";
      f.db.put(path, {
        ...f.db.get(path).fields,
        revision: { stringValue: "new" },
      });
    }
    return send(url, init);
  });
  await stale(await f.start(f.id));
  assert.ok(changed);
  assert.equal(f.activeId(f.id), f.first.attemptId);
  await ok(await f.start(f.id));
});

test("removing membership blocks live student actions and cron keeps the last saved answer", async (t) => {
  const f = await current(t);
  await ok(await f.firstActions.put());
  const member =
    "groups/" +
    f.db.get("tests/" + f.id).fields.groupId.stringValue +
    "/members/a";
  const memberDoc = f.db.get(member);
  await ok(
    await firestore(env, "commit", { writes: [{ delete: memberDoc.name }] }),
  );
  const original = f.doc();
  const change = await saveAnswer(
    f.send(f.first.attemptId, "PUT", "", {
      questionId: f.first.questions[0].id,
      optionIds: ["a"],
    }),
    env,
    "a",
  );
  assert.equal(change.status, 404);
  for (const action of ["finish", "resume", "sync", "leave", "result"])
    assert.equal((await f.firstActions[action]()).status, 404, action);
  assert.equal(f.doc().updateTime, original.updateTime);
  f.at("11:01");
  await tick();
  assert.equal(f.doc().fields.score.integerValue, "1");
  assert.equal((await f.firstActions.finish()).status, 404);
  const row = (await f.results(f.id)).find((s) => s.uid === "a");
  assert.ok(row.removed);
  assert.equal(row.score, 1);
});
for (const action of ["put", "finish", "leave"])
  test(
    "membership change during " + action + " prevents the write",
    async (t) => {
      const f = await current(t);
      const path =
        "groups/" +
        f.db.get("tests/" + f.id).fields.groupId.stringValue +
        "/members/a";
      const original = f.doc().updateTime;
      const send = globalThis.fetch;
      let changed = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!changed && url.endsWith(":commit")) {
          changed = true;
          f.db.put(path, {
            ...f.db.get(path).fields,
            status: { stringValue: "pending" },
          });
        }
        return send(url, init);
      });
      const response = await f.firstActions[action]();
      assert.ok(changed);
      assert.ok(!response.ok);
      assert.equal(f.doc().updateTime, original);
      assert.deepEqual(await f.collect("attemptFlags"), []);
      assert.equal((await f.firstActions[action]()).status, 404);
    },
  );

test("retake flags are separate even when both starts have exactly the same timestamp", async (t) => {
  const f = await current(t);
  await ok(await f.firstActions.leave());
  await ok(await f.firstActions.leave());
  assert.equal((await f.results(f.id))[0].leaves, 2);
  const second = await f.retake();
  assert.equal((await f.results(f.id))[0].leaves, 0);
  await ok(await f.actions(second.attemptId).leave());
  await stale(await f.firstActions.leave());
  assert.equal((await f.results(f.id))[0].leaves, 1);
  assert.equal((await f.collect("attemptFlags")).length, 2);
});

test("old active documents and flag counters work after reopening without creating another attempt", async (t) => {
  const f = await current(t);
  const fields = f.doc().fields;
  delete fields.attemptId;
  const start = fields.startedAt.timestampValue;
  f.db.put("attemptFlags/" + f.id + "_a_" + Date.parse(start), {
    studentId: fields.studentId,
    testId: fields.testId,
    startedAt: { stringValue: start },
    leaves: { integerValue: "2" },
  });
  const id = (await f.list())[0].attemptId;
  assert.match(id, /^legacy-/);
  const row = (await f.results(f.id))[0];
  assert.equal(row.attemptId, id);
  assert.equal(row.leaves, 2);
  const a = f.actions(id);
  await stale(await f.actions(undefined).finish());
  assert.equal((await ok(await a.resume())).attemptId, id);
  assert.equal(f.activeId(f.id), id);
  await ok(await a.leave());
  assert.equal((await f.results(f.id))[0].leaves, 3);
  await ok(await a.put());
  await ok(await a.finish());
  await ok(await a.grant());
  const fresh = await ok(await f.start(f.id));
  assert.equal(
    (await f.collect("attemptHistory"))[0].attemptId.stringValue,
    id,
  );
  assert.notEqual(fresh.attemptId, id);
  await stale(await a.finish());
  assert.equal((await f.results(f.id))[0].leaves, 0);
});

test("a previously unnumbered sheet gets the same stable identity from cron and the student list", async (t) => {
  const f = await current(t);
  delete f.doc().fields.attemptId;
  const id = (await f.list())[0].attemptId;
  f.at("11:20");
  await tick();
  assert.equal(f.activeId(f.id), id);
  assert.equal((await ok(await f.actions(id).result())).attemptId, id);
});

for (const command of ["put", "finish", "resume", "extra"]) {
  test(
    command +
      " cannot write through a concurrent replacement of the current attempt",
    async (t) => {
      const f = await current(t);
      const send = globalThis.fetch;
      let next;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (
          !next &&
          url.endsWith(":commit") &&
          JSON.parse(init.body).writes.some((w) =>
            w.update?.name.endsWith("/" + f.path),
          )
        ) {
          next = {
            ...f.doc().fields,
            attemptId: { stringValue: crypto.randomUUID() },
            deviceId: { stringValue: "new" },
          };
          f.db.put(f.path, next);
        }
        return send(url, init);
      });
      const response =
        command === "resume"
          ? await transferAttempt(f.id, f.first.attemptId, "desktop")
          : await f.firstActions[command]();
      assert.equal(response.ok, false);
      assert.ok(next);
      assert.deepEqual(f.doc().fields, next);
    },
  );
}

test("a competing submission of a different attempt at the same millisecond is never returned as a successful finish", async (t) => {
  const f = await current(t);
  const send = globalThis.fetch;
  let changed = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !changed &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) => w.update?.fields.score)
    ) {
      changed = true;
      f.db.put(f.path, {
        ...f.doc().fields,
        status: { stringValue: "submitted" },
        score: { integerValue: "1" },
        total: { integerValue: "1" },
        attemptId: { stringValue: crypto.randomUUID() },
      });
    }
    return send(url, init);
  });
  await stale(await f.firstActions.finish());
  assert.ok(changed);
});

test("expired result refresh cannot finalize a newer retake", async (t) => {
  const f = await current(t);
  const second = await f.retake();
  f.at("11:10");
  await stale(await f.firstActions.sync());
  await stale(await f.firstActions.result());
  await stale(await f.firstActions.finish());
  assert.equal(f.doc().fields.status.stringValue, "active");
  const result = await ok(await f.actions(second.attemptId).result());
  assert.equal(result.finished, true);
  assert.equal(result.attemptId, second.attemptId);
});

test("a queued grading candidate is skipped when the document is now a different attempt", async (t) => {
  const f = await current(t);
  await tick();
  f.at("11:10");
  const send = globalThis.fetch;
  let changed = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const res = await send(url, init);
    if (
      !changed &&
      url.endsWith(":runQuery") &&
      JSON.parse(init.body).structuredQuery.from[0].collectionId === "attempts"
    ) {
      changed = true;
      f.db.put(f.path, {
        ...f.doc().fields,
        attemptId: { stringValue: crypto.randomUUID() },
      });
    }
    return res;
  });
  await tick();
  assert.ok(changed);
  assert.equal(f.doc().fields.status.stringValue, "active");
  await tick();
  assert.equal(f.doc().fields.status.stringValue, "submitted");
});

test("time extensions require minutes as an integer, not a coerced value", async (t) => {
  const f = await current(t);
  const before = structuredClone(f.doc());
  for (const value of [true, [5], "1e2"]) {
    assert.equal((await f.firstActions.extra(0, value)).status, 400);
  }
  assert.deepEqual(f.doc(), before);
});
