import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import {
  newDraftRequest,
  newQuestionRequest,
  saveReviewedQuestion,
  setup,
  req,
  ok,
  iso,
} from "./quiz.mjs";

const { createTest, handleTest } = await import("../worker/tests.ts");
const { listQuestions, createQuestion } = await import(
  "../worker/questions.ts"
);
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const teacher = "owner";
const str = (stringValue) => ({ stringValue });

async function fixture(t) {
  const f = await setup(t, "instant", "latest", "full");
  const { id } = await ok(await f.save("fixed"));
  const draft = await ok(await f.draft(id));
  const testDoc = () => f.db.get("tests/" + id);
  const review = (revision = testDoc().updateTime) => {
    const r = req(id, undefined, "GET", "&publishReview=1");
    r.headers.set("X-Draft-Revision", revision);
    return handleTest(r, env, teacher);
  };
  const confirm = (token, revision = testDoc().updateTime, copies = false) => {
    const r = req(id);
    r.headers.set("X-Draft-Revision", revision);
    if (token) r.headers.set("X-Publish-Revision", token);
    if (copies) r.headers.set("X-Confirm-Duplicates", "1");
    return handleTest(r, env, teacher);
  };
  const intact = () => {
    assert.equal(testDoc().fields.status.stringValue, "draft");
    assert.equal(f.db.get("testContent/" + id), undefined);
    assert.equal(f.db.get("testKeys/" + id), undefined);
  };
  const add = async (text, options, correct, type = "single") =>
    (
      await ok(
        await saveReviewedQuestion(
          newQuestionRequest({ topic: "Other", text, options, correct, type }),
          env,
          teacher,
        ),
      )
    ).id;
  const select = async (questionIds, testKind = draft.testKind) => {
    const bank = await ok(await listQuestions(env, teacher));
    return createTest(
      req(
        id,
        {
          ...draft,
          testKind,
          revision: testDoc().updateTime,
          questionIds,
          questionVersions: Object.fromEntries(
            bank.map((q) => [q.id, q.version]),
          ),
        },
        "PUT",
      ),
      env,
      teacher,
    );
  };
  return {
    ...f,
    id,
    original: draft,
    q: draft.questionIds[0],
    reviewDraft: review,
    confirm,
    intact,
    add,
    select,
  };
}

test("bank, draft and frozen history agree across accent, exponent, apostrophe and order variants", async () => {
  const { copyGroups } = await import("../src/shared/questionCopies.ts");
  const { questionPrint } = await import("../worker/questionUsage.ts");
  const print = (q) =>
    questionPrint(
      {
        text: str(q.text),
        options: {
          arrayValue: {
            values: q.options.map((t) => ({
              mapValue: { fields: { text: str(t) } },
            })),
          },
        },
      },
      "snapshot",
    );
  const options = ["G'isht", "X", "x", "A\u0301", "2²", "22"];
  const base = {
    number: 1,
    text: "O'zbekiston?",
    options,
    answers: ["G'isht", "X"],
  };
  const original = await print(base);
  assert.ok(original);
  for (const a of ["'", "‘", "’", "ʻ", "ʼ"]) {
    for (const mark of [
      "",
      "\ufe0f",
      "\u200b",
      "\u200c",
      "\u200d\ufe0f",
      "\ufe0f\u200d",
      "\u2066",
    ]) {
      for (let i = 0; i < options.length; i++) {
        const rotated = options
          .slice(i)
          .concat(options.slice(0, i))
          .map((x) => x.replace("'", a) + mark);
        const copy = {
          number: 2,
          text: "O" + a + "zbekiston?" + mark,
          options: rotated,
          answers: ["X", "G" + a + "isht"],
        };
        assert.equal(await print(copy), original);
        assert.deepEqual(copyGroups([base, copy]).duplicates, [[1, 2]]);
        assert.deepEqual(
          copyGroups([base, { ...copy, answers: ["x", "G" + a + "isht"] }])
            .conflicts,
          [[1, 2]],
        );
      }
    }
  }
});

test("unusable legacy bank text stays editable but cannot be published", async (t) => {
  const f = await fixture(t);
  const fields = f.db.get("questions/" + f.q).fields;
  for (const field of [
    fields.topic,
    fields.text,
    fields.options.arrayValue.values[0].mapValue.fields.text,
  ]) {
    const original = field.stringValue;
    field.stringValue = "\u2800";
    assert.equal((await ok(await listQuestions(env, teacher))).length, 1);
    assert.equal((await f.reviewDraft()).ok, false);
    f.intact();
    field.stringValue = original;
  }
  const review = await ok(await f.reviewDraft());
  await ok(await f.confirm(review.revision));
});

test("publication review is read-only, complete and bound to this teacher's exact draft", async (t) => {
  const f = await fixture(t);
  const check = await f.reviewDraft();
  assert.match(check.headers.get("Cache-Control"), /no-store/);
  const review = await ok(check);
  assert.equal(review.groupName, "G");
  assert.equal(review.groupId, f.original.groupId);
  assert.equal(review.title, f.original.title);
  assert.equal(review.questionCount, 1);
  assert.equal(review.opensNow, false);
  assert.equal(review.opensAt, iso("10:00"));
  assert.equal(review.closesAt, iso("11:00"));
  for (const k of [
    "duration",
    "testKind",
    "timingMode",
    "results",
    "analysisMode",
    "scorePolicy",
    "shuffleQuestions",
    "shuffleOptions",
  ])
    assert.equal(review[k], f.original[k]);
  assert.deepEqual(review.duplicates, []);
  assert.deepEqual(review.sources, []);
  assert.ok(
    !(
      "answers" in review ||
      "questionVersions" in review ||
      "questionIds" in review
    ),
  );
  assert.equal((await f.reviewDraft("stale")).status, 409);
  assert.equal((await f.confirm()).status, 409);
  assert.equal((await f.confirm("wrong")).status, 409);
  const other = await ok(
    await createTest(newDraftRequest(f.original), env, teacher),
  );
  const copy = req(other.id);
  copy.headers.set(
    "X-Draft-Revision",
    f.db.get("tests/" + other.id).updateTime,
  );
  copy.headers.set("X-Publish-Revision", review.revision);
  assert.equal((await handleTest(copy, env, teacher)).status, 409);
  assert.deepEqual(await f.list(), []);
  f.intact();
  await ok(await f.confirm(review.revision));
  assert.equal((await f.list()).length, 1);
  assert.equal((await f.confirm(review.revision)).ok, false);
});

test("a duplicate ID cannot silently change the test length", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.select([f.q, f.q])).status, 400);
  const path = "tests/" + f.id;
  f.db.put(path, {
    ...f.db.get(path).fields,
    questionIds: { arrayValue: { values: [str(f.q), str(f.q)] } },
  });
  assert.equal((await f.reviewDraft()).status, 400);
  f.intact();
});

test("partial confirmation reads never create a snapshot or publish the test", async (t) => {
  const f = await fixture(t);
  const review = await ok(await f.reviewDraft());
  const send = globalThis.fetch;
  const active = new Set();
  let streamError = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (url.endsWith(":rollback"))
      active.delete(JSON.parse(init.body).transaction);
    if (!url.endsWith(":batchGet") || !JSON.parse(init.body).newTransaction)
      return response;
    const rows = await response.json();
    active.add(rows[0].transaction);
    if (streamError) rows.push({ error: { status: "UNAVAILABLE" } });
    else rows.pop();
    return Response.json(rows);
  });
  assert.equal((await f.confirm(review.revision)).status, 503);
  assert.equal(active.size, 0);
  streamError = true;
  assert.equal((await f.confirm(review.revision)).status, 503);
  assert.equal(active.size, 0);
  f.intact();
});

test("legacy invisible group names and titles cannot pass final publication review", async (t) => {
  const f = await fixture(t);
  const review = await ok(await f.reviewDraft());
  for (const [path, field] of [
    ["groups/" + f.original.groupId, "name"],
    ["tests/" + f.id, "title"],
  ]) {
    const fields = f.db.get(path).fields;
    f.db.put(path, { ...fields, [field]: str("\u200b") });
    assert.equal((await f.reviewDraft()).ok, false);
    assert.equal((await f.confirm(review.revision)).ok, false);
    f.intact();
    f.db.put(path, fields);
  }
  await ok(await f.reviewDraft());
});

test("group, schedule phase and deadline changes invalidate an open confirmation", async (t) => {
  const f = await fixture(t);
  const review = await ok(await f.reviewDraft());
  f.db.put("groups/" + f.original.groupId, {
    teacherId: str(teacher),
    name: str("Renamed"),
  });
  const renamed = await f.confirm(review.revision);
  assert.equal(renamed.status, 409);
  const details = await renamed.json();
  assert.equal(details.groupName, "Renamed");
  assert.notEqual(details.revision, review.revision);
  f.at("10:00");
  const live = await f.confirm(details.revision);
  assert.equal(live.status, 409);
  const now = await live.json();
  assert.equal(now.opensNow, true);
  f.at("11:00");
  assert.equal((await f.confirm(now.revision)).status, 400);
  f.intact();
});

test("a changed key cannot be confirmed with the preceding review", async (t) => {
  const f = await fixture(t);
  const review = await ok(await f.reviewDraft());
  f.db.put("answerKeys/" + f.q, {
    teacherId: str(teacher),
    correct: { arrayValue: { values: [str("a")] } },
  });
  const blocked = await f.confirm(review.revision);
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /1-savol/);
  f.intact();
});

test("apostrophes and stray variation selectors cannot hide conflicting keys", async (t) => {
  const f = await fixture(t);
  const a = await f.add("O'zbekiston?", ["Toshkent", "Samarqand"], [0]);
  const b = await f.add(
    "O‘zbekiston?\ufe0f",
    ["Samarqand", "Toshkent\ufe0f"],
    [0],
  );
  for (const kind of ["practice", "control"]) {
    await ok(await f.select([a, b], kind));
    const result = await f.reviewDraft();
    assert.equal(result.status, 409);
    assert.match((await result.json()).error, /1- va 2-savollar/);
    assert.equal((await f.confirm("wrong", undefined, true)).status, 409);
    f.intact();
  }
});

test("near matches group only one representative per actual duplicate set", async (t) => {
  const f = await fixture(t);
  const a = await f.add("Bog‘", ["C", "D"], [0]);
  const b = await f.add("Bog'", ["D", "C"], [1]);
  const c = await f.add("bogʻ?", ["C", "E"], [1]);
  await ok(await f.select([a, b, c]));
  const review = await ok(await f.reviewDraft());
  assert.deepEqual(review.duplicates, [[1, 2]]);
  assert.deepEqual(review.similar, [[1, 3]]);
});

test("practice copies keep their own points after normal publication review", async (t) => {
  const f = await fixture(t);
  const b = await f.add("Q\ufe0f", ["B", "A"], [0]);
  await ok(await f.select([f.q, b], "practice"));
  const review = await ok(await f.reviewDraft());
  assert.deepEqual(review.duplicates, [[1, 2]]);
  assert.deepEqual(review.similar, []);
  assert.equal((await f.confirm()).status, 409);
  await ok(await f.confirm(review.revision));
  f.at("10:10");
  await ok(await f.start(f.id));
  assert.equal((await ok(await f.finish(f.id))).total, 2);
});

test("similar wording warns without linking independent grading keys", async (t) => {
  const { handleKey } = await import("../worker/answerKey.ts");
  const f = await fixture(t);
  const b = await f.add("q?", ["A", "B"], [0]);
  const c = await f.add("Q", ["A", "C"], [1]);
  await ok(await f.select([f.q, b, c]));
  const review = await ok(await f.reviewDraft());
  assert.deepEqual(review.similar, [[1, 2, 3]]);
  assert.deepEqual(review.duplicates, []);
  await ok(await f.confirm(review.revision));
  f.at("11:01");
  const key = async (body) =>
    ok(await handleKey(req(f.id, body, body ? "POST" : "GET"), env, teacher));
  const job = await key({
    action: "preview",
    questionId: f.q,
    correct: ["a"],
    revision: (await key()).revision,
    reason: "Correction",
  });
  const ready = await key({ action: "advance", jobId: job.id });
  assert.deepEqual(ready.copies, []);
});

test("reordered equivalent choices warn once and keep all question positions after confirmation", async (t) => {
  const f = await fixture(t);
  const copy = await f.add(" Ｑ ", ["Ｂ", "A"], [0]);
  const extra = await f.add("Unrelated", ["A", "B"], [0]);
  const last = await f.add("Q\u200b", ["A", "B"], [1]);
  await ok(await f.select([f.q, extra, copy, last]));
  const review = await ok(await f.reviewDraft());
  assert.deepEqual(review.duplicates, [[1, 3, 4]]);
  assert.equal((await f.confirm()).status, 409);
  f.intact();
  assert.equal((await f.confirm(review.revision)).status, 409);
  f.intact();
  await ok(await f.confirm(review.revision, undefined, true));
  f.at("10:10");
  const attempt = await ok(await f.start(f.id));
  assert.equal(attempt.questions.length, 4);
  assert.equal((await ok(await f.finish(f.id))).total, 4);
});

test("duplicate corrections follow option text, report both copies and activate together", async (t) => {
  const { handleKey } = await import("../worker/answerKey.ts");
  const f = await fixture(t);
  const copy = await f.add("Ｑ", ["B", "A"], [0]);
  await ok(await f.select([f.q, copy]));
  await ok(await f.publish(f.id));
  f.at("10:10");
  const attempt = await ok(await f.start(f.id));
  const { saveAnswer } = await import("../worker/attempts.ts");
  for (const [questionId, option] of [
    [f.q, "b"],
    [copy, "a"],
  ])
    await ok(
      await saveAnswer(
        req(
          f.id,
          { questionId, optionIds: [option] },
          "PUT",
          "",
          attempt.attemptId,
        ),
        env,
        "a",
      ),
    );
  assert.equal((await ok(await f.finish(f.id))).score, 2);
  f.at("11:01");
  const key = async (body) =>
    ok(await handleKey(req(f.id, body, body ? "POST" : "GET"), env, teacher));
  const job = await key({
    action: "preview",
    questionId: f.q,
    correct: ["a"],
    revision: (await key()).revision,
    reason: "Correction",
  });
  const advance = () => key({ action: "advance", jobId: job.id });
  const ready = await advance();
  assert.deepEqual(ready.copies, [copy]);
  assert.equal((await key()).version, 1);
  await key({ action: "confirm", jobId: job.id, revision: ready.revision });
  await advance();
  await advance();
  const updated = await key();
  assert.deepEqual(
    updated.questions.map((q) => q.correct),
    [["a"], ["b"]],
  );
  assert.deepEqual(updated.history[0].copies, [copy]);
  assert.equal((await ok(await f.start(f.id, "a", "&result=1"))).score, 0);
});

test("all-correct questions are flagged on the signed review and score only exact answers", async (t) => {
  const f = await fixture(t);
  const { id } = await ok(
    await createQuestion(
      newQuestionRequest({
        type: "multiple",
        topic: "T",
        text: "Both",
        options: ["A", "B"],
        correct: [0, 1],
        confirmAll: true,
      }),
      env,
      teacher,
    ),
  );
  await ok(await f.select([f.q, id]));
  const review = await ok(await f.reviewDraft());
  assert.deepEqual(review.allCorrect, [2]);
  assert.equal((await f.confirm()).status, 409);
  await ok(await f.confirm(review.revision));
  f.at("10:10");
  const { saveAnswer } = await import("../worker/attempts.ts");
  for (const [uid, optionIds, score] of [
    ["a", ["b", "a"], 1],
    ["b", ["a"], 0],
  ]) {
    const attempt = await ok(await f.start(f.id, uid));
    assert.equal(attempt.questions.find((q) => q.id === id).correct, undefined);
    assert.equal(attempt.allCorrect, undefined);
    await ok(
      await saveAnswer(
        req(f.id, { questionId: id, optionIds }, "PUT", "", attempt.attemptId),
        env,
        uid,
      ),
    );
    assert.equal((await ok(await f.finish(f.id, uid))).score, score);
  }
});

test("legacy mixed copies cannot bypass single-answer consent", async (t) => {
  const { handleKey } = await import("../worker/answerKey.ts");
  const f = await fixture(t);
  const copy = await f.add("Q", ["B", "A"], [0]);
  await ok(await f.select([f.q, copy]));
  await ok(await f.publish(f.id));
  f.db.get(
    "testContent/" + f.id,
  ).fields.questions.arrayValue.values[1].mapValue.fields.type =
    str("multiple");
  f.at("11:01");
  const { revision } = await ok(
    await handleKey(req(f.id, undefined, "GET"), env, teacher),
  );
  const change = (questionId, correct, confirmException) =>
    handleKey(
      req(f.id, {
        action: "preview",
        revision,
        questionId,
        correct,
        confirmException,
        reason: "Review",
      }),
      env,
      teacher,
    );
  assert.equal((await change(f.q, ["a"])).status, 409);
  assert.equal((await change(copy, ["b"])).status, 400);
  assert.equal((await change(copy, ["a", "b"], true)).status, 409);
  assert.deepEqual((await ok(await change(copy, ["b"], true))).copies, [f.q]);
});

test("legacy one-answer multiple stays in bank but cannot be newly published", async (t) => {
  const f = await fixture(t);
  f.db.get("questions/" + f.q).fields.type = str("multiple");
  assert.equal((await f.reviewDraft()).status, 409);
  f.intact();
});

test("identical visible questions with opposing answers cannot be overridden", async (t) => {
  const f = await fixture(t);
  const copy = await f.add("Q", ["B", "A"], [1]);
  await ok(await f.select([f.q, copy]));
  for (const response of [await f.reviewDraft(), await f.confirm("override")]) {
    assert.equal(response.status, 409);
    const error = await response.json();
    assert.match(error.error, /1- va 2-savollar/);
    assert.equal(error.revision, undefined);
  }
  f.intact();
});

test("multiple choice compares the complete correct set independently of option order", async (t) => {
  const f = await fixture(t);
  const a = await f.add("Q", ["A", "B", "C"], [0, 2], "multiple");
  const b = await f.add("Q", ["C", "A", "B"], [0, 1], "multiple");
  const c = await f.add("Q", ["C", "A", "B"], [0, 2], "multiple");
  await ok(await f.select([a, b]));
  const review = await ok(await f.reviewDraft());
  assert.deepEqual(review.duplicates, [[1, 2]]);
  await ok(await f.select([a, b, c]));
  const stale = await f.confirm(review.revision);
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).error, /1- va 3-savollar/);
  f.intact();
});

test("previous disclosure and duplicates appear in the same review", async (t) => {
  const f = await fixture(t);
  const source = await f.make("fixed");
  const copy = await f.add("Q", ["B", "A"], [0]);
  await ok(await f.select([f.q, copy]));
  f.at("10:10");
  await ok(await f.start(source));
  await ok(await f.answer(source));
  await ok(await f.finish(source));
  await ok(await f.edit(source));
  const first = await ok(await f.reviewDraft());
  const preview = (await f.review(source)).analysis;
  await ok(await openAnalysis(req(source, preview), env, teacher));
  const blocked = await f.confirm(first.revision);
  assert.equal(blocked.status, 409);
  const review = await blocked.json();
  assert.deepEqual(review.duplicates, [[1, 2]]);
  assert.deepEqual(review.sources[0].numbers, [1, 2]);
  assert.equal(review.sources[0].testId, source);
  f.intact();
  await ok(await f.confirm(review.revision, undefined, true));
  assert.ok(f.db.get("tests/" + f.id).fields.acceptedExposure);
});

test("even a freshly approved legacy question must be gradable", async (t) => {
  const f = await fixture(t);
  const q = f.db.get("questions/" + f.q).fields;
  const key = f.db.get("answerKeys/" + f.q).fields;
  for (const change of [
    (_, k) => (k.correct.arrayValue.values = [str("z")]),
    (_, k) => (k.correct.arrayValue.values = [str("a"), str("a")]),
    (_, k) => (k.correct.arrayValue.values = [str("a"), str("b")]),
    (question) => (question.type = str("invalid")),
    (question) =>
      (question.options.arrayValue.values[1].mapValue.fields.id = str("a")),
  ]) {
    const [question, answer] = structuredClone([q, key]);
    change(question, answer);
    f.db.put("questions/" + f.q, question);
    f.db.put("answerKeys/" + f.q, answer);
    await ok(await f.select([f.q]));
    const blocked = await f.reviewDraft();
    assert.equal(blocked.status, 409);
    assert.match((await blocked.json()).error, /1-savol/);
    f.intact();
  }
});
