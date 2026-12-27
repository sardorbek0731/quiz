import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, req } from "./quiz.mjs";
const { saveAnswer, finishAttempt } = await import("../worker/attempts.ts");
const { createQuestion, listQuestions } = await import(
  "../worker/questions.ts"
);
const { createTest } = await import("../worker/tests.ts");

async function fixture(t) {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:05");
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
  const { pendingAnswers } = await import(
    "../src/features/student/pendingAnswers.ts"
  );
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

test("two tabs can edit different questions without losing either revision", async (t) => {
  const f = await setup(t, "instant");
  await ok(
    await createQuestion(
      req("", {
        topic: "T",
        text: "Q2",
        type: "multiple",
        options: ["A", "B"],
        correct: [0, 1],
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
  f.at("10:05");
  const first = await ok(await f.start(id));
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
