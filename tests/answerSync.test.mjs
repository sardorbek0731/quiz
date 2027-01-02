import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, req, newQuestionRequest } from "./quiz.mjs";
import { pendingAnswers } from "../src/features/student/pendingAnswers.ts";
const { saveAnswer, finishAttempt, startAttempt } = await import(
  "../worker/attempts.ts"
);
const { createQuestion, listQuestions } = await import(
  "../worker/questions.ts"
);
const { createTest } = await import("../worker/tests.ts");

async function fixture(t, start = "10:05") {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at(start);
  const session = await ok(await f.start(id));
  const questionId = session.questions[0].id;
  const put = (
    optionIds,
    baseRevision = null,
    changeId = crypto.randomUUID(),
  ) =>
    saveAnswer(
      req(
        id,
        { questionId, optionIds, baseRevision, changeId },
        "PUT",
        "",
        session.attemptId,
      ),
      env,
      "a",
    );
  const finish = (answerRevisions) =>
    finishAttempt(
      req(id, { answerRevisions }, "PATCH", "", session.attemptId),
      env,
      "a",
    );
  const sync = () => f.start(id, "a", "&sync=1").then(ok);
  const doc = () => f.db.get("attempts/" + id + "_a");
  return { f, id, session, questionId, put, finish, sync, doc };
}

async function conflict(response) {
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "ANSWER_CHANGED");
}

test("timer sync skips question content and unchanged answers, but rechecks time and access", async (t) => {
  const { f, id, session, questionId, put, sync } = await fixture(t);
  const read = globalThis.fetch;
  const reads = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(":batchGet")) reads.push(JSON.parse(init.body));
    return read(url, init);
  });
  const first = await sync();
  assert.equal(first.questions, undefined);
  assert.deepEqual(first.answers, {});
  assert.ok(first.attemptVersion);
  assert.equal(reads.length, 2);
  assert.equal(reads.flatMap((r) => r.documents).length, 3);
  assert.ok(reads.every((r) => r.mask && !r.mask.fieldPaths.includes("order")));
  assert.ok(reads[1].readTime);
  const poll = (version, device = "phone") => {
    const request = req(id, undefined, "POST", "&sync=1", session.attemptId);
    request.headers.set("X-Attempt-Version", version);
    request.headers.set("X-Device", device);
    return startAttempt(request, env, "a");
  };
  f.at("10:06");
  const next = await ok(await poll(first.attemptVersion));
  assert.equal(next.remaining, first.remaining - 60000);
  assert.equal(next.answers, undefined);
  assert.equal(next.answerRevisions, undefined);
  assert.equal(next.questions, undefined);
  assert.equal(next.attemptId, session.attemptId);
  assert.equal((await poll(first.attemptVersion, "other")).status, 409);

  const { revision } = await ok(await put(["b"]));
  const changed = await ok(await poll(first.attemptVersion));
  assert.notEqual(changed.attemptVersion, first.attemptVersion);
  assert.deepEqual(changed.answers[questionId], ["b"]);
  assert.equal(changed.answerRevisions[questionId], revision);
  assert.equal(
    (await ok(await poll(changed.attemptVersion))).answers,
    undefined,
  );
  assert.deepEqual((await sync()).answers, changed.answers);
  const resumed = await ok(await f.start(id));
  assert.deepEqual(resumed.questions, session.questions);
  const group = f.db.get("tests/" + id).fields.groupId.stringValue;
  f.db.put("groups/" + group + "/members/a", {
    status: { stringValue: "pending" },
  });
  assert.equal((await poll(changed.attemptVersion)).status, 404);
});

for (const target of ["test", "attempt", "member"]) {
  test(
    "an interrupted " + target + " read keeps the last choice retryable",
    async (t) => {
      const { id, session, questionId, put, sync, finish, doc } =
        await fixture(t);
      const version = (await sync()).attemptVersion;
      const buffer = pendingAnswers(session);
      buffer.choose(questionId, ["b"]);
      const change = buffer.prepare(questionId);
      const before = structuredClone(doc());
      const send = globalThis.fetch;
      const segment = {
        test: "/tests/",
        attempt: "/attempts/",
        member: "/members/",
      }[target];
      let failure;
      const interrupted = t.mock.method(
        globalThis,
        "fetch",
        async (url, init) => {
          const response = await send(url, init);
          if (!url.endsWith(":batchGet")) return response;
          const rows = await response.json();
          const entry = rows.find((row) => row.found?.name.includes(segment));
          if (!entry) return Response.json(rows);
          const keep = rows.filter((row) => row !== entry);
          const error = { error: { status: "UNAVAILABLE" } };
          if (failure === "error") keep.push(error);
          if (failure === "trailing") return Response.json([...rows, error]);
          if (failure === "duplicate") return Response.json([...rows, entry]);
          if (failure === "missing") keep.push({ missing: entry.found.name });
          return Response.json(keep);
        },
      );
      for (failure of ["error", "short", "trailing", "duplicate", "missing"]) {
        const poll = req(id, undefined, "POST", "&sync=1", session.attemptId);
        poll.headers.set("X-Attempt-Version", version);
        const status =
          failure === "missing" ? (target === "attempt" ? 412 : 404) : 503;
        assert.equal(
          (await startAttempt(poll, env, "a")).status,
          status,
          failure,
        );
        assert.equal(
          (await put(change.optionIds, null, change.changeId)).status,
          status,
          failure,
        );
        assert.deepEqual(doc(), before);
      }
      interrupted.mock.restore();
      const saved = await ok(
        await put(change.optionIds, null, change.changeId),
      );
      assert.equal(saved.revision, change.changeId);
      buffer.sync(await sync());
      assert.deepEqual(buffer.view().waiting, []);
      assert.equal(
        (await ok(await finish(buffer.view().answerRevisions))).score,
        1,
      );
    },
  );
}

test("an interrupted final timer read cannot impersonate a missing attempt", async (t) => {
  const { f, id, session, put, sync, doc } = await fixture(t, "10:59");
  await ok(await put(["b"]));
  f.at("11:00", 5000);
  const send = globalThis.fetch;
  const interrupted = t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    const body = JSON.parse(init.body);
    if (!body.mask && body.documents?.length === 2) {
      const rows = await response.json();
      return Response.json(
        rows.filter((r) => r.found?.name.includes("/tests/")),
      );
    }
    return response;
  });
  assert.equal((await f.start(id, "a", "&sync=1")).status, 503);
  assert.equal(doc().fields.status.stringValue, "active");
  interrupted.mock.restore();
  assert.equal((await sync()).score, 1);
  assert.equal(
    (
      await startAttempt(
        req(id, undefined, "POST", "&sync=1", crypto.randomUUID()),
        env,
        "a",
      )
    ).status,
    412,
  );
  await ok(await f.cancel(id));
  assert.equal(
    (
      await startAttempt(
        req(id, undefined, "POST", "&sync=1", session.attemptId),
        env,
        "a",
      )
    ).status,
    404,
  );
});

for (const legacy of [false, true]) {
  test(
    "single choice rejects extra options without changing the saved revision, legacy=" +
      legacy,
    async (t) => {
      const { id, put, doc, sync, finish, session, questionId } =
        await fixture(t);
      const entry = doc().fields.order.arrayValue.values[0].mapValue.fields;
      if (legacy) delete entry.type;
      const first = await ok(await put(["b"]));
      const prior = structuredClone(doc());
      for (const options of [["a", "b"], ["b", "b"], [["a"]], ["other"]]) {
        assert.equal((await put(options, first.revision)).status, 400);
        assert.deepEqual(doc(), prior);
      }
      const unversioned = req(
        id,
        { questionId, type: "multiple", optionIds: ["a", "b"] },
        "PUT",
        "",
        session.attemptId,
      );
      assert.equal((await saveAnswer(unversioned, env, "a")).status, 400);
      assert.equal((await sync()).answerRevisions[questionId], first.revision);
      const cleared = await ok(await put([], first.revision));
      assert.deepEqual((await sync()).answers[questionId], []);
      await ok(await put(["b"], cleared.revision));
      assert.equal(
        (await ok(await finish((await sync()).answerRevisions))).score,
        1,
      );
    },
  );
}

test("only legacy multi-select saves need the immutable question snapshot", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  const content = f.db.get("testContent/" + id).fields;
  content.questions.arrayValue.values[0].mapValue.fields.type.stringValue =
    "multiple";
  f.at("10:10");
  const session = await ok(await f.start(id));
  const questionId = session.questions[0].id;
  const doc = () => f.db.get("attempts/" + id + "_a");
  const save = (optionIds, baseRevision = null) =>
    saveAnswer(
      req(
        id,
        { questionId, optionIds, baseRevision, changeId: crypto.randomUUID() },
        "PUT",
        "",
        session.attemptId,
      ),
      env,
      "a",
    );
  const send = globalThis.fetch;
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      url.endsWith(":batchGet") &&
      JSON.parse(init.body).documents.some((name) =>
        name.endsWith("/testContent/" + id),
      )
    ) {
      if (++reads === 2) return Response.json({}, { status: 503 });
    }
    return send(url, init);
  });
  const first = await ok(await save(["a", "b"]));
  assert.equal(reads, 0);
  delete doc().fields.order.arrayValue.values[0].mapValue.fields.type;
  const next = await ok(await save(["b", "a"], first.revision));
  assert.equal(reads, 1);
  const prior = structuredClone(doc());
  assert.equal((await save(["a", "b"], next.revision)).status, 503);
  assert.deepEqual(doc(), prior);
  await ok(await save(["b"], next.revision));
  assert.equal(reads, 2);
});

test("an old tab cannot retry over a newer answer or submit an unseen change", async (t) => {
  const { put, sync, finish, session, questionId, doc } = await fixture(t);
  const other = await sync();
  const { revision } = await ok(await put(["b"]));
  const saved = doc().updateTime;
  await conflict(await put(["a"], other.answerRevisions?.[questionId]));
  await conflict(await finish(session.answerRevisions ?? {}));
  assert.equal(doc().updateTime, saved);
  const current = await sync();
  assert.equal(current.answerRevisions[questionId], revision);
  assert.deepEqual(current.answers[questionId], ["b"]);
  assert.equal((await ok(await finish(current.answerRevisions))).score, 1);
});

test("a lost acknowledgement is idempotent, including after selecting and clearing again", async (t) => {
  const { put, sync, doc, questionId } = await fixture(t);
  const first = crypto.randomUUID();
  const ack = await ok(await put(["a"], null, first));
  assert.equal(ack.revision, first);
  const saved = doc().updateTime;
  assert.deepEqual(await ok(await put(["a"], null, first)), ack);
  assert.equal(doc().updateTime, saved);
  await conflict(await put(["b"], null, first));
  const next = await ok(await put([], first));
  await conflict(await put(["a"], null, first));
  const current = await sync();
  assert.deepEqual(current.answers[questionId], []);
  assert.equal(current.answerRevisions[questionId], next.revision);
});

test("a concurrent answer between the initial read and commit cannot be overwritten by retry", async (t) => {
  const { put, sync, questionId } = await fixture(t);
  let raced = false;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      await ok(await put(["b"]));
    }
    return send(url, init);
  });
  await conflict(await put(["a"]));
  assert.equal(raced, true);
  await conflict(await put(["a"]));
  assert.deepEqual((await sync()).answers[questionId], ["b"]);
});

test("empty PATCH streams can finish an unversioned attempt but never skip revision checks", async (t) => {
  const { f, id, session, put, finish, sync } = await fixture(t);
  const empty = (uid, attemptId) =>
    finishAttempt(
      new Request("https://quiz.invalid/?testId=" + id, {
        method: "PATCH",
        headers: { "X-Device": "phone", "X-Attempt-Id": attemptId },
        body: new Uint8Array(0),
      }),
      env,
      uid,
    );
  const other = await ok(await f.start(id, "b"));
  assert.equal((await ok(await empty("b", other.attemptId))).score, 0);
  await ok(await put(["b"]));
  assert.equal((await empty("a", session.attemptId)).status, 412);
  assert.equal(
    (await ok(await finish((await sync()).answerRevisions))).score,
    1,
  );
});

test("a newly resumed legacy answer is editable, but a tab without revisions cannot replace it", async (t) => {
  const { id, questionId, session, sync, put, finish } = await fixture(t);
  const legacy = (optionIds) =>
    saveAnswer(
      req(id, { questionId, optionIds }, "PUT", "", session.attemptId),
      env,
      "a",
    );
  await ok(await legacy(["a"]));
  const previous = (await sync()).answerRevisions[questionId];
  assert.equal(previous, "legacy");
  assert.equal((await legacy(["b"])).status, 412);
  await ok(await put(["b"], previous));
  assert.equal((await legacy(["a"])).status, 412);
  assert.equal(
    (
      await finishAttempt(
        req(id, undefined, "PATCH", "", session.attemptId),
        env,
        "a",
      )
    ).status,
    412,
  );
  assert.equal(
    (await ok(await finish((await sync()).answerRevisions))).score,
    1,
  );
});

test("a lost response and changed selection are reconciled without grading the older answer", async (t) => {
  const { session, put, sync, questionId, finish } = await fixture(t);
  const buffer = pendingAnswers(session);
  const send = () => {
    const change = buffer.prepare(questionId);
    return put(change.optionIds, change.baseRevision, change.changeId);
  };
  buffer.choose(questionId, ["a"]);
  await ok(await send());
  buffer.choose(questionId, ["b"]);
  await conflict(await send());
  buffer.sync(await sync());
  const latest = buffer.prepare(questionId);
  assert.equal((await ok(await send())).revision, latest.changeId);
  buffer.confirm(latest);
  assert.equal(
    (await ok(await finish(buffer.view().answerRevisions))).score,
    1,
  );
});

for (const delayedFirst of [true, false]) {
  test(
    "a recovered B → A → B grades the last B, middle write arrives first=" +
      delayedFirst,
    async (t) => {
      const { id, session, questionId, sync, finish } = await fixture(t);
      const buffer = pendingAnswers(session);
      const pick = (option) => {
        buffer.choose(questionId, [option]);
        return buffer.prepare(questionId);
      };
      const send = (body) =>
        saveAnswer(req(id, body, "PUT", "", session.attemptId), env, "a");
      const first = pick("b");
      const delayed = pick("a");
      const last = pick("b");
      await ok(await send(first));
      buffer.sync(await sync());
      assert.deepEqual(buffer.view().waiting, [questionId]);
      const replay = buffer.prepare(questionId);
      if (delayedFirst) await ok(await send(delayed));
      assert.equal((await ok(await send(replay))).revision, last.changeId);
      buffer.confirm(replay);
      if (!delayedFirst) await conflict(await send(delayed));
      const saved = await sync();
      assert.equal(saved.answerRevisions[questionId], last.changeId);
      assert.deepEqual(saved.answers[questionId], ["b"]);
      const result = await ok(await finish(buffer.view().answerRevisions));
      assert.equal(result.score, 1);
    },
  );
}

test("an answer changed during submission keeps the attempt open for review", async (t) => {
  const { doc, put, finish, sync, questionId } = await fixture(t);
  const first = await ok(await put(["a"]));
  const snapshot = await sync();
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      await ok(await put(["b"], first.revision));
    }
    return send(url, init);
  });
  assert.equal((await finish(snapshot.answerRevisions)).ok, false);
  assert.ok(raced);
  assert.equal(doc().fields.status.stringValue, "active");
  await conflict(await finish(snapshot.answerRevisions));
  const current = await sync();
  assert.deepEqual(current.answers[questionId], ["b"]);
  assert.equal((await ok(await finish(current.answerRevisions))).score, 1);
});

test("retries cannot cross the fixed deadline or skip a membership check", async (t) => {
  const { f, id, put, doc } = await fixture(t);
  const sent = crypto.randomUUID();
  await ok(await put(["b"], null, sent));
  const saved = doc().updateTime;
  const member =
    "groups/" +
    f.db.get("tests/" + id).fields.groupId.stringValue +
    "/members/a";
  const original = f.db.get(member).fields;
  f.db.put(member, { ...original, status: { stringValue: "pending" } });
  assert.equal((await put(["b"], null, sent)).status, 404);
  assert.equal((await put(["a"])).status, 404);
  f.db.put(member, original);
  f.at("11:00");
  assert.equal((await put(["a"], sent)).status, 410);
  assert.equal(doc().updateTime, saved);
});

async function twoQuestions(t, start = "10:05") {
  const f = await setup(t, "instant");
  await ok(
    await createQuestion(
      newQuestionRequest({
        topic: "T",
        text: "Q2",
        type: "multiple",
        options: ["A", "B"],
        correct: [0, 1],
        confirmAll: true,
      }),
      env,
      "owner",
    ),
  );
  const bank = await ok(await listQuestions(env, "owner"));
  const { id } = await ok(await f.save("fixed"));
  await ok(
    await createTest(
      req(
        id,
        {
          ...(await ok(await f.draft(id))),
          questionIds: bank.map((q) => q.id),
          questionVersions: Object.fromEntries(
            bank.map((q) => [q.id, q.version]),
          ),
        },
        "PUT",
      ),
      env,
      "owner",
    ),
  );
  await ok(await f.publish(id));
  f.at(start);
  const first = await ok(await f.start(id));
  return { f, id, bank, first };
}

test("two tabs can edit different questions without losing either revision", async (t) => {
  const { f, id, bank, first } = await twoQuestions(t);
  const second = await ok(await f.start(id));
  const expected = {};
  for (const question of bank) {
    const { id: questionId, correct } = question;
    const tab = question.type === "single" ? first : second;
    const changeId = crypto.randomUUID();
    await ok(
      await saveAnswer(
        req(
          id,
          {
            questionId,
            optionIds: correct,
            changeId,
            baseRevision: tab.answerRevisions[questionId] ?? null,
          },
          "PUT",
          "",
          tab.attemptId,
        ),
        env,
        "a",
      ),
    );
    expected[questionId] = changeId;
  }
  const updated = await ok(await f.start(id, "a", "&sync=1"));
  assert.deepEqual(updated.answerRevisions, expected);
  const result = await ok(
    await finishAttempt(
      req(id, { answerRevisions: expected }, "PATCH", "", updated.attemptId),
      env,
      "a",
    ),
  );
  assert.equal(result.score, 2);
});

for (const same of [false, true]) {
  test(
    "a timely last choice survives an overlapping write at the fixed cutoff, same question=" +
      same,
    async (t) => {
      const { f, id, bank, first } = await twoQuestions(t, "10:59");
      const one = bank.find((q) => q.type === "single");
      const two = same ? one : bank.find((q) => q.type === "multiple");
      const buffer = pendingAnswers(first);
      const send = (body) =>
        saveAnswer(req(id, body, "PUT", "", first.attemptId), env, "a");
      buffer.choose(one.id, same ? ["a"] : one.correct);
      const earlier = buffer.prepare(one.id);
      buffer.choose(two.id, two.correct);
      const latest = buffer.prepare(two.id);
      const db = globalThis.fetch;
      let raced = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!raced && url.endsWith(":commit")) {
          raced = true;
          await ok(await send(earlier));
          f.at("11:00");
        }
        return db(url, init);
      });
      f.at("11:00", -500);
      assert.equal((await ok(await send(latest))).revision, latest.changeId);
      assert.equal(raced, true);
      assert.equal((await send(earlier)).status, 410);
      const waiting = await ok(await f.start(id, "a", "&sync=1"));
      assert.equal(waiting.remaining, 0);
      assert.equal(waiting.finished, undefined);
      f.at("11:00", 5000);
      const result = await ok(await f.start(id, "a", "&sync=1"));
      assert.equal(result.score, same ? 1 : 2);
      const saved = f.db.get("attempts/" + id + "_a").fields;
      assert.equal(
        saved.answerRevisions.mapValue.fields[two.id].stringValue,
        latest.changeId,
      );
    },
  );
}

for (const action of ["close", "reopen", "cancel"]) {
  test(
    "a schedule change during the last answer rechecks the test: " + action,
    async (t) => {
      const { f, id, put, sync, doc, questionId } = await fixture(t, "10:55");
      const old = await ok(await put(["a"]));
      const cutoff = action === "reopen" ? "11:00" : "10:59";
      const send = globalThis.fetch;
      let changed = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body);
        if (
          !changed &&
          url.endsWith(":batchGet") &&
          body.newTransaction &&
          body.documents.some((name) => name.endsWith("/members/a"))
        ) {
          changed = true;
          f.at(cutoff);
          if (action === "cancel") await ok(await f.cancel(id));
          else
            await ok(
              await f.edit(id, action === "reopen" ? "11:30" : undefined),
            );
        }
        return send(url, init);
      });
      f.at(cutoff, -300);
      const result = await put(["b"], old.revision);
      assert.ok(changed);
      if (action === "cancel") {
        assert.equal(result.status, 404);
        assert.equal(
          doc().fields.answerRevisions.mapValue.fields[questionId].stringValue,
          old.revision,
        );
        return;
      }
      const saved = await ok(result);
      assert.equal((await put(["a"], saved.revision)).status, 410);
      assert.equal((await sync()).remaining, 0);
      f.at(cutoff, 5000);
      assert.equal((await sync()).score, 1);
    },
  );
}

test("only preceding writes from this question may be superseded, including a lost acknowledgement", async (t) => {
  const { id, session, questionId, sync } = await fixture(t);
  const send = (body) =>
    saveAnswer(req(id, body, "PUT", "", session.attemptId), env, "a");
  const tab = pendingAnswers(session);
  const other = pendingAnswers(session);
  const pick = (page, value) => {
    page.choose(questionId, [value]);
    return page.prepare(questionId);
  };
  const a = pick(tab, "a");
  const b = pick(tab, "b");
  const c = pick(tab, "a");
  const external = pick(other, "b");
  await ok(await send(a));
  await ok(await send(c));
  await conflict(await send(b));
  await conflict(await send(external));
  const remote = { ...external, baseRevision: c.changeId };
  await ok(await send(remote));
  await conflict(await send(pick(tab, "a")));
  assert.equal((await sync()).answerRevisions[questionId], remote.changeId);
});

test("malformed predecessors cannot bypass legacy or current answer checks", async (t) => {
  const { id, session, questionId, doc } = await fixture(t);
  const send = (body) =>
    saveAnswer(
      req(
        id,
        { questionId, optionIds: ["a"], ...body },
        "PUT",
        "",
        session.attemptId,
      ),
      env,
      "a",
    );
  await ok(await send({}));
  const old = structuredClone(doc());
  for (const supersedes of [
    "legacy",
    ["legacy"],
    [null],
    Array(33).fill(crypto.randomUUID()),
  ]) {
    assert.equal(
      (
        await send({
          changeId: crypto.randomUUID(),
          supersedes,
          optionIds: ["b"],
        })
      ).status,
      400,
    );
  }
  assert.deepEqual(doc(), old);
});

test("server retries are bounded and recheck the attempt, membership, device and submission", async (t) => {
  const { f, id, put, doc } = await fixture(t);
  const path = "attempts/" + id + "_a";
  const member =
    "groups/" +
    f.db.get("tests/" + id).fields.groupId.stringValue +
    "/members/a";
  const db = globalThis.fetch;
  let interfere, count;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) {
      count++;
      if (interfere) return interfere();
    }
    return db(url, init);
  });
  const failure = () =>
    Response.json(
      { error: { status: "FAILED_PRECONDITION" } },
      { status: 400 },
    );
  const original = structuredClone(doc().fields);
  for (const [status, fields] of [
    [412, { attemptId: { stringValue: crypto.randomUUID() } }],
    [409, { deviceId: { stringValue: "new" } }],
    [410, { status: { stringValue: "submitted" } }],
    [404, null],
  ]) {
    count = 0;
    const prior = f.db.get(member).fields;
    interfere = () => {
      if (fields) f.db.put(path, { ...original, ...fields });
      else f.db.put(member, { ...prior, status: { stringValue: "pending" } });
      return failure();
    };
    assert.equal((await put(["b"])).status, status);
    assert.equal(count, 1);
    assert.deepEqual(doc().fields.answers, original.answers);
    f.db.put(member, prior);
    f.db.put(path, original);
  }
  count = 0;
  interfere = failure;
  await conflict(await put(["b"]));
  assert.equal(count, 3);
  count = 0;
  interfere = () =>
    Response.json({ error: { status: "INVALID_ARGUMENT" } }, { status: 400 });
  assert.equal((await put(["b"])).status, 503);
  assert.equal(count, 1);
  assert.deepEqual(doc().fields, original);
});
