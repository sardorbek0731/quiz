import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, req, ok, newQuestionRequest } from "./quiz.mjs";
const { createTest, handleTest } = await import("../worker/tests.ts");
const { createQuestion, listQuestions } = await import(
  "../worker/questions.ts"
);
const { saveAnswer } = await import("../worker/attempts.ts");
const { default: worker } = await import("../worker/index.ts");

const put = (id, draft) => createTest(req(id, draft, "PUT"), env, "owner");
const view = (f, id, uid = "a") => f.start(id, uid, "&result=1").then(ok);
const teacher = async (f, id, uid = "a") =>
  (await f.results(id)).find((s) => s.uid === uid);
async function submit(f, id, correct = true, uid = "a") {
  await ok(await f.start(id, uid));
  if (correct) await ok(await f.answer(id, uid));
  return ok(await f.finish(id, uid));
}

test("new tests default to best, a reviewed change persists, publishing locks it even on a stale edit or schedule change", async (t) => {
  const f = await setup(t);
  const { id } = await ok(await f.save("fixed"));
  const draft = await ok(await f.draft(id));
  assert.equal(draft.scorePolicy, "best");
  assert.equal((await ok(await f.all()))[0].scorePolicy, "best");
  await ok(await put(id, { ...draft, scorePolicy: "latest" }));
  const stale = req(id);
  stale.headers.set("X-Draft-Revision", draft.revision);
  assert.equal((await handleTest(stale, env, "owner")).status, 409);
  const update = await ok(await f.draft(id));
  assert.equal(update.scorePolicy, "latest");
  delete update.scorePolicy;
  await ok(await put(id, { ...update, title: "Changed" }));
  const saved = await ok(await f.draft(id));
  assert.equal(saved.scorePolicy, "latest");
  await ok(await f.publish(id));
  assert.equal((await put(id, { ...saved, scorePolicy: "best" })).ok, false);
  await ok(await f.edit(id, "12:00"));
  assert.equal((await f.review(id)).scorePolicy, "latest");
  assert.equal((await f.list())[0].scorePolicy, "latest");
  f.at("10:00");
  assert.equal(
    (await ok(await f.start(id, "a", "&preview=1"))).scorePolicy,
    "latest",
  );
  assert.equal((await ok(await f.start(id))).scorePolicy, "latest");
});

test("invalid policies cannot be saved or published", async (t) => {
  const f = await setup(t);
  const { id } = await ok(await f.save("full"));
  const draft = await ok(await f.draft(id));
  for (const scorePolicy of [
    null,
    "",
    false,
    "average",
    "BEST",
    ["best"],
    1,
    {},
  ]) {
    assert.equal((await put(id, { ...draft, scorePolicy })).status, 400);
    assert.equal(
      (await createTest(req("", { title: "T", scorePolicy }), env, "owner"))
        .status,
      400,
    );
  }
  assert.deepEqual(await ok(await f.draft(id)), draft);
  f.db.get("tests/" + id).fields.scorePolicy = { stringValue: "average" };
  assert.equal((await f.publish(id)).status, 400);
});

test("pre-policy drafts and published tests keep latest without a data migration", async (t) => {
  const f = await setup(t, "instant");
  const { id } = await ok(await f.save("fixed"));
  const path = "tests/" + id;
  delete f.db.get(path).fields.scorePolicy;
  assert.equal((await ok(await f.draft(id))).scorePolicy, "latest");
  await ok(await f.publish(id));
  assert.equal(f.db.get(path).fields.scorePolicy.stringValue, "latest");
  delete f.db.get(path).fields.scorePolicy;
  f.at("10:00");
  assert.equal((await f.list())[0].scorePolicy, "latest");
  const first = await submit(f, id);
  await ok(await f.retake(id, "a"));
  assert.equal(
    (await ok(await f.start(id))).finalResult.attemptId,
    first.attemptId,
  );
  const second = await ok(await f.finish(id));
  assert.equal(second.scorePolicy, "latest");
  assert.equal(second.finalResult.score, 0);
  assert.equal(second.finalResult.attemptId, second.attemptId);
  assert.deepEqual((await teacher(f, id)).finalResult, second.finalResult);
  assert.equal(f.db.get(path).fields.scorePolicy, undefined);
});

for (const policy of ["best", "latest"]) {
  test(
    policy + " resolves 25, 28, 19 out of 30 without losing the last attempt",
    async (t) => {
      const f = await setup(t, "instant", policy);
      const { id } = await ok(await f.save("full"));
      const draft = await ok(await f.draft(id));
      for (let i = 2; i <= 30; i++) {
        await ok(
          await createQuestion(
            newQuestionRequest({
              topic: "Test",
              text: "Q" + i,
              type: "single",
              options: ["A", "B"],
              correct: [1],
            }),
            env,
            "owner",
          ),
        );
      }
      const bank = await ok(await listQuestions(env, "owner"));
      assert.equal(bank.length, 30);
      await ok(
        await put(id, {
          ...draft,
          questionIds: bank.map((q) => q.id),
          questionVersions: Object.fromEntries(
            bank.map((q) => [q.id, q.version]),
          ),
        }),
      );
      await ok(await f.publish(id));
      f.at("10:15");
      const ids = [];
      for (const n of [25, 28, 19]) {
        if (ids.length) await ok(await f.retake(id, "a"));
        const session = await ok(await f.start(id));
        ids.push(session.attemptId);
        for (const q of session.questions.slice(0, n))
          await ok(
            await saveAnswer(
              req(
                id,
                { questionId: q.id, optionIds: ["b"] },
                "PUT",
                "",
                session.attemptId,
              ),
              env,
              "a",
            ),
          );
        const result = await ok(await f.finish(id));
        assert.equal(result.score, n);
        assert.equal(result.total, 30);
        assert.equal(result.scorePolicy, policy);
        assert.equal(
          result.finalResult.score,
          policy === "best" && n === 19 ? 28 : n,
        );
        assert.deepEqual(
          (await teacher(f, id)).finalResult,
          result.finalResult,
        );
        assert.deepEqual(await view(f, id), result);
      }
      const row = await teacher(f, id);
      assert.equal(row.score, 19);
      assert.equal(row.attemptId, ids[2]);
      assert.equal(row.finalResult.attemptId, ids[policy === "best" ? 1 : 2]);
      assert.equal(row.finalResult.total, 30);
      await ok(await f.retake(id, "a"));
      const next = await ok(await f.start(id));
      assert.equal(next.previousResult.score, 19);
      assert.deepEqual(next.finalResult, row.finalResult);
      assert.deepEqual((await teacher(f, id)).finalResult, row.finalResult);
    },
  );
}

for (const policy of ["best", "latest"]) {
  test(
    policy +
      " resolves simultaneous ties by submission order, never UUID order",
    async (t) => {
      const f = await setup(t, "instant", policy);
      const id = await f.make("full");
      f.at("10:10");
      const first = await submit(f, id, false);
      assert.equal(first.finalResult.score, 0);
      await ok(await f.retake(id, "a"));
      const second = await submit(f, id, false);
      assert.equal(
        second.finalResult.attemptId,
        policy === "best" ? first.attemptId : second.attemptId,
      );
      await ok(await f.retake(id, "a"));
      const third = await submit(f, id, true);
      await ok(await f.retake(id, "a"));
      const last = await submit(f, id, true);
      assert.equal(
        last.finalResult.attemptId,
        policy === "best" ? third.attemptId : last.attemptId,
      );
      assert.deepEqual((await teacher(f, id)).finalResult, last.finalResult);
    },
  );

  test(
    policy +
      " manual results ignore a hidden higher and a hidden lower grade until publication",
    async (t) => {
      const f = await setup(t, "manual", policy);
      const id = await f.make("fixed");
      f.at("10:05");
      const hidden = await submit(f, id, false);
      assert.equal(hidden.finalResult, null);
      assert.equal((await teacher(f, id)).finalResult, null);
      f.at("11:00");
      await ok(await f.release(id));
      let current = (await view(f, id)).finalResult;
      assert.equal(current.score, 0);
      for (const correct of [true, false]) {
        await ok(await f.retake(id, "a"));
        const pending = await submit(f, id, correct);
        assert.equal(pending.score, null);
        assert.equal(pending.keyVersion, undefined);
        assert.equal(pending.correction, undefined);
        assert.deepEqual(pending.finalResult, current);
        assert.deepEqual((await view(f, id)).finalResult, current);
        const row = await teacher(f, id);
        assert.equal(row.score, Number(correct));
        assert.equal(row.released, false);
        assert.deepEqual(row.finalResult, current);
        await ok(await f.release(id));
        const published = await view(f, id);
        assert.equal(published.score, Number(correct));
        current = published.finalResult;
        assert.equal(current.score, policy === "best" ? 1 : Number(correct));
        assert.deepEqual((await teacher(f, id)).finalResult, current);
      }
    },
  );
}

test("a higher result archived before its release never participates in best, even after later publication", async (t) => {
  const f = await setup(t, "manual");
  const id = await f.make("full");
  f.at("10:00");
  await submit(f, id, false);
  f.at("11:00");
  await ok(await f.release(id));
  const first = (await view(f, id)).finalResult;
  await ok(await f.retake(id, "a"));
  const neverReleased = await submit(f, id, true);
  await ok(await f.retake(id, "a"));
  const last = await submit(f, id, false);
  assert.equal(last.score, null);
  assert.deepEqual(last.finalResult, first);
  await ok(await f.release(id));
  const result = await view(f, id);
  assert.equal(result.score, 0);
  assert.deepEqual(result.finalResult, first);
  assert.equal(JSON.stringify(result).includes(neverReleased.attemptId), false);
  assert.deepEqual((await teacher(f, id)).finalResult, first);
});

for (const mode of ["afterClose", "afterAll"]) {
  test(
    mode +
      " preserves the earlier grade through reopening and only counts an eligible retake",
    async (t) => {
      const f = await setup(t, mode);
      const id = await f.make("full");
      f.at("10:10");
      const first = await submit(f, id, false);
      assert.equal(first.finalResult, null);
      f.at("11:00");
      await ok(await f.edit(id, "12:00"));
      await ok(await f.retake(id, "a"));
      const next = await ok(await f.start(id));
      assert.equal(next.finalResult.attemptId, first.attemptId);
      await ok(await f.answer(id));
      const waiting = await ok(await f.finish(id));
      assert.equal(waiting.score, null);
      assert.equal(waiting.finalResult.score, 0);
      f.at("11:59");
      await ok(await f.start(id, "b"));
      f.at("12:00");
      const expected = mode === "afterClose" ? 1 : 0;
      assert.equal((await teacher(f, id)).finalResult.score, expected);
      assert.equal((await view(f, id)).finalResult.score, expected);
      f.at("12:30");
      await worker.scheduled(
        { cron: "* * * * *", scheduledTime: Date.now() },
        env,
      );
      const result = await view(f, id);
      assert.equal(result.finalResult.score, 1);
      assert.equal(result.finalResult.attemptId, next.attemptId);
      assert.deepEqual((await teacher(f, id)).finalResult, result.finalResult);
      assert.equal((await view(f, id, "b")).finalResult.score, 0);
    },
  );
}

test("a broken, cyclic, foreign or mismatched archive cannot be used as a final grade", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:15");
  const first = await submit(f, id, true);
  await ok(await f.retake(id, "a"));
  await submit(f, id, false);
  const path = "attemptHistory/" + first.attemptId;
  const original = structuredClone(f.db.get(path).fields);
  for (const changes of [
    { previousReleasedId: { stringValue: first.attemptId } },
    { previousReleasedId: { stringValue: crypto.randomUUID() } },
    { studentId: { stringValue: "b" } },
    { testId: { stringValue: crypto.randomUUID() } },
    { releasedAtArchive: { booleanValue: false } },
    { keyVersion: { integerValue: "2" } },
    { total: { integerValue: "2" } },
    { score: { integerValue: "-1" } },
  ]) {
    f.db.put(path, { ...original, ...changes });
    const unavailable = await view(f, id);
    assert.equal(unavailable.score, 0);
    assert.equal(unavailable.finalUnavailable, true);
    assert.equal(unavailable.finalResult, null);
  }
  f.db.put(path, original);
  assert.equal((await view(f, id)).finalResult.score, 1);
});

test("a failed archive query does not mark a lower current grade as best and does not repeat submission", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:10");
  await submit(f, id);
  await ok(await f.retake(id, "a"));
  const second = await ok(await f.start(id));
  const send = globalThis.fetch;
  const outage = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      url.endsWith(":runQuery") &&
      JSON.parse(init.body).structuredQuery.from[0].collectionId ===
        "attemptHistory"
    )
      return Response.json({}, { status: 503 });
    return send(url, init);
  });
  const result = await ok(await f.finish(id));
  assert.equal(result.score, 0);
  assert.equal(result.finalResult, null);
  assert.equal(result.finalUnavailable, true);
  outage.mock.restore();
  const recovered = await view(f, id);
  assert.equal(recovered.attemptId, second.attemptId);
  assert.equal(recovered.finalResult.score, 1);
  assert.equal(recovered.finalUnavailable, undefined);
});

test("a cancelled test never returns a final grade to a student", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:05");
  await submit(f, id);
  await ok(await f.cancel(id));
  assert.equal((await f.start(id, "a", "&result=1")).status, 404);
  assert.deepEqual(await f.list(), []);
});
