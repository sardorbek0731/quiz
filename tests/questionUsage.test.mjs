import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import {
  setup,
  ok,
  req,
  iso,
  newDraftRequest,
  newQuestionRequest,
  saveReviewedQuestion,
} from "./quiz.mjs";
const { createTest, handleTest } = await import("../worker/tests.ts");
const { createQuestion, listQuestions } = await import(
  "../worker/questions.ts"
);
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const { studentAnalysis } = await import("../worker/studentAnalysis.ts");
const { handleKey } = await import("../worker/answerKey.ts");

const teacher = "owner";
const str = (stringValue) => ({ stringValue });

async function fixture(t, kind = "control", mode = "full") {
  const f = await setup(t, "instant", "best", mode);
  const { id } = await ok(await f.save("full"));
  const draft = async (key) => ok(await f.draft(key));
  const template = await draft(id);
  delete template.revision;
  const revision = (key) => f.db.get("tests/" + key).updateTime;
  const write = (key, body) =>
    createTest(
      key
        ? req(key, { revision: revision(key), ...body }, "PUT")
        : newDraftRequest(body),
      env,
      teacher,
    );
  const save = async (overrides = {}) =>
    (await ok(await write("", { ...template, title: "Other", ...overrides })))
      .id;
  const publish = async (key, token, rev) => {
    const r = req(key);
    if (token) r.headers.set("X-Publish-Revision", token);
    r.headers.set("X-Draft-Revision", rev ?? revision(key));
    const result = await handleTest(r, env, teacher);
    if (token || result.status !== 409) return result;
    const review = await result.clone().json();
    if (review.code !== "PUBLISH_REVIEW" || review.duplicates.length)
      return result;
    r.headers.set("X-Publish-Revision", review.revision);
    return handleTest(r, env, teacher);
  };
  const make = async (overrides = {}) => {
    const key = await save(overrides);
    await ok(await publish(key));
    return key;
  };
  const qid = template.questionIds[0];
  const bank = async () => ok(await listQuestions(env, teacher));
  const editQuestion = async (
    text,
    options = ["A", "B"],
    key = qid,
    correct = [1],
  ) => {
    const body = { text, topic: "More", options, type: "single", correct };
    const request = key ? req(key, body, "PUT") : newQuestionRequest(body);
    if (key) {
      const current = (await bank()).find((q) => q.id === key);
      request.headers.set("X-Question-Revision", current.revision);
    }
    const result = await ok(await saveReviewedQuestion(request, env, teacher));
    const q = (await bank()).find((q) => q.id === result.id);
    return { questionIds: [q.id], questionVersions: { [q.id]: q.version } };
  };
  const submit = async (key) => {
    await ok(await f.start(key));
    await ok(await f.answer(key));
    await ok(await f.finish(key));
  };
  const preview = async (key = id) => (await f.review(key)).analysis;
  const open = async (key = id, review) =>
    openAnalysis(req(key, review ?? (await preview(key))), env, teacher);
  const fields = (key = id) => f.db.get("tests/" + key).fields;
  await ok(await write(id, { ...template, testKind: kind }));
  await ok(await publish(id));
  f.at("10:15");
  await submit(id);
  f.at("11:00");
  return {
    ...f,
    id,
    template,
    qid,
    bank,
    fields,
    editQuestion,
    write,
    save,
    make,
    publish,
    draft,
    preview,
    open,
    submit,
  };
}
const future = { opensAt: iso("12:00"), closesAt: iso("13:00") };
const running = { closesAt: iso("12:00") };

test("kind defaults to control, is validated, retained on partial edits and frozen at publication", async (t) => {
  const f = await fixture(t);
  const id = await f.save(future);
  assert.equal((await f.draft(id)).testKind, "control");
  for (const testKind of ["other", null, [], true])
    assert.equal(
      (await f.write(id, { ...f.template, ...future, testKind })).status,
      400,
    );
  await ok(
    await f.write(id, { ...f.template, ...future, testKind: "practice" }),
  );
  await ok(
    await f.write(id, { ...f.template, ...future, testKind: undefined }),
  );
  assert.equal((await f.draft(id)).testKind, "practice");
  await ok(await f.publish(id));
  assert.equal(
    (await f.write(id, { ...f.template, ...future, testKind: "control" }))
      .status,
    400,
  );
  assert.equal(
    (await f.list()).find((test) => test.id === id).testKind,
    "practice",
  );
  assert.equal(
    (await ok(await f.all())).find((test) => test.id === id).testKind,
    "practice",
  );
});

for (const [kind, mode] of [
  ["control", "full"],
  ["practice", "mistakes"],
  ["practice", "full"],
]) {
  test(
    kind +
      " " +
      mode +
      " protects current and future control groups, but ignores drafts and cancelled tests",
    async (t) => {
      const f = await fixture(t, kind, mode);
      const before = await f.preview();
      const groupId = crypto.randomUUID();
      f.db.put("groups/" + groupId, {
        teacherId: str(teacher),
        name: str("B guruh"),
      });
      const draftId = await f.save(future);
      const other = await f.make({ ...future, title: "B testi", groupId });
      const current = await f.make({ ...running, title: "A testi" });
      const review = await f.preview();
      assert.equal(review.revision, null);
      assert.deepEqual(
        review.conflicts.map((c) => [c.group, c.title, c.state, c.questions]),
        [
          ["B guruh", "B testi", "future", [{ number: 1, text: "Q" }]],
          ["G", "A testi", "open", [{ number: 1, text: "Q" }]],
        ],
      );
      assert.equal((await f.open(f.id, before)).status, 409);
      assert.equal(f.fields().analysisOpenedAt, undefined);
      assert.equal(f.db.get("auditLog/analysis_" + f.id), undefined);
      await ok(await f.cancel(other));
      assert.equal((await f.preview()).conflicts.length, 1);
      await ok(await f.edit(current));
      assert.ok((await f.preview()).revision);
      await ok(await f.open());
      const [question] = await f.bank();
      assert.equal(
        question.usage.find((u) => u.testId === draftId).status,
        "draft",
      );
      assert.equal(
        question.usage.find((u) => u.testId === other).status,
        "cancelled",
      );
      assert.equal(question.usage.find((u) => u.testId === f.id).mode, mode);
      const data = await ok(
        await studentAnalysis(
          req(f.id, undefined, "GET", "&version=1", f.activeId(f.id)),
          env,
          "a",
        ),
      );
      assert.doesNotMatch(
        JSON.stringify(data),
        /B guruh|B testi|conflicts|usage/,
      );
    },
  );
}

test("practice targets may overlap and a protected test can still reveal analysis when only practices remain", async (t) => {
  const f = await fixture(t, "practice");
  const practice = await f.make({ ...running, testKind: "practice" });
  assert.deepEqual((await f.preview()).conflicts, []);
  await ok(await f.open());
  await ok(await f.start(practice, "b"));
  assert.equal((await f.retake(f.id, "b")).status, 409);
});

test("closing the window does not bypass a personal deadline, extra time, an unused slot or a late entry", async (t) => {
  const f = await fixture(t);
  f.at("10:20");
  const other = await f.make();
  f.at("10:55");
  await ok(await f.start(other));
  await ok(await f.extra(other, 10));
  f.at("11:00");
  const state = async () => (await f.preview()).conflicts[0]?.state;
  assert.equal(await state(), "attempts");
  await ok(await f.finish(other));
  assert.equal(await state(), undefined);
  await ok(await f.retake(other, "a", { hours: 1 }));
  assert.equal(await state(), "permissions");
  await ok(await f.retake(other, "a", { action: "revoke" }));
  assert.equal(await state(), undefined);
  await ok(await f.retake(other, "b", { hours: 1 }));
  assert.equal(await state(), "permissions");
  f.at("11:59");
  await ok(await f.start(other, "b"));
  f.at("12:00");
  assert.equal(await state(), "attempts");
  await ok(await f.finish(other, "b"));
  await ok(await f.retake(other, "c", { hours: 1 }));
  f.at("13:00");
  assert.equal(await state(), undefined);
  await ok(await f.open());
  assert.equal((await f.retake(other, "c")).status, 409);
  assert.equal((await f.edit(other, "14:00")).status, 409);
});

test("corrected keys, option permutations and copied questions still match, but materially changed versions do not", async (t) => {
  const f = await fixture(t);
  const keyOnly = await f.editQuestion("Q", ["A", "B"], f.qid, [0]);
  await f.make({ ...future, ...keyOnly });
  const permutation = await f.editQuestion("Q", ["B", "A"]);
  await f.make({ ...future, ...permutation });
  const copy = await f.editQuestion(" Q ", ["A", "B"], null);
  await f.make({ ...future, ...copy });
  const changed = await f.editQuestion("Different question");
  const differentId = await f.make({ ...future, ...changed });
  const review = await f.preview();
  assert.equal(review.conflicts.length, 3);
  assert.ok(!review.conflicts.some((c) => c.testId === differentId));
  const questions = await f.bank();
  const relation = (id) =>
    questions.find((q) => q.id === id).usage.find((u) => u.testId === f.id)
      ?.relation;
  assert.equal(relation(f.qid), "different");
  assert.equal(relation(copy.questionIds[0]), "identical");
  f.at("13:00");
  await ok(await f.open());
  await f.make({ ...changed, opensAt: iso("14:00"), closesAt: iso("15:00") });
});

test("invisible formatting in a copied question or option cannot disclose a future answer", async (t) => {
  const f = await fixture(t);
  const previous = await f.preview();
  const body = await f.editQuestion("Q\u200b", ["B", "A"], null);
  const option = await f.editQuestion("Ｑ", ["A", "\u2060B\u200b"], null);
  const peer = await f.make({ ...future, ...body });
  const other = await f.make({ ...future, ...option });
  for (const legacy of [false, true]) {
    if (legacy) {
      // Old fingerprints differ even though the saved questions look identical.
      for (const [id, value] of [
        [f.id, "a"],
        [peer, "b"],
        [other, "c"],
      ]) {
        const prints = f.fields(id).questionPrints.mapValue.fields;
        prints[Object.keys(prints)[0]] = str(value.repeat(64));
      }
      await f.editQuestion("Changed in bank", ["A", "B"], body.questionIds[0]);
    }
    const review = await f.preview();
    assert.equal(review.revision, null);
    assert.deepEqual(
      review.conflicts.map((c) => c.testId).sort(),
      [peer, other].sort(),
    );
    assert.equal((await f.open(f.id, previous)).status, 409);
    assert.equal(f.fields().analysisOpenedAt, undefined);
  }
  f.at("13:00");
  await ok(await f.open());
  const next = await f.save({
    ...option,
    opensAt: iso("14:00"),
    closesAt: iso("15:00"),
  });
  assert.equal((await f.publish(next)).status, 409);
});

test("direction marks in copied text and options cannot bypass current or v2 controls", async (t) => {
  const f = await fixture(t);
  const old = await f.preview();
  const body = await f.editQuestion("\u2066Q\u200e\u2069", ["B", "A"], null);
  const choice = await f.editQuestion("Q", ["\u061cA", "B\u200f"], null);
  const first = await f.make({ ...future, ...body });
  const second = await f.make({ ...future, ...choice });
  const content = f.db.get("testContent/" + first).fields;
  const original = structuredClone(content);
  for (const id of [null, first, f.id]) {
    if (id) {
      const prints = f.fields(id).questionPrints.mapValue.fields;
      prints[Object.keys(prints)[0]] = str("v2:" + "a".repeat(64));
    }
    const review = await f.preview();
    assert.deepEqual(
      review.conflicts.map((c) => c.testId).sort(),
      [first, second].sort(),
    );
    assert.equal((await f.open(f.id, old)).status, 409);
    assert.equal(f.fields().analysisOpenedAt, undefined);
  }
  assert.deepEqual(content, original);
  assert.equal(
    content.questions.arrayValue.values[0].mapValue.fields.text.stringValue,
    "\u2066Q\u200e\u2069",
  );
  f.at("13:00");
  await ok(await f.open());
  const next = await f.save({
    ...choice,
    opensAt: iso("14:00"),
    closesAt: iso("15:00"),
  });
  assert.equal((await f.publish(next)).status, 409);
  assert.equal((await f.retake(first, "b")).status, 409);
  assert.equal((await f.edit(second, "15:00")).status, 409);
});

test("question comparison preserves meaningful joiners, mathematical notation and scripts", async (t) => {
  await setup(t, "instant");
  const save = (text, options) =>
    saveReviewedQuestion(
      newQuestionRequest({
        topic: "T",
        text,
        options,
        type: "single",
        correct: [0],
      }),
      env,
      teacher,
    );
  for (const mark of [
    "\u061c",
    "\u200e",
    "\u200f",
    "\u202a\u202c",
    "\u2067\u2069",
    "\u200c",
    "\u200d",
  ]) {
    assert.equal((await save(mark, ["A", "B"])).status, 400);
    assert.equal((await save("Q", ["A", "A" + mark])).status, 400);
  }
  for (const options of [
    ["x₁", "x1"],
    ["2²", "22"],
    ["a\u2062b", "ab"],
    ["می\u200cروم", "میروم"],
    ["👩‍💻", "👩💻"],
  ])
    await ok(await save("Q", options));
});

test("superscripts remain significant even with colliding legacy fingerprints", async (t) => {
  const f = await fixture(t);
  const squared = await f.editQuestion("2² = ?", ["4", "22"], null, [0]);
  const plain = await f.editQuestion("22 = ?", ["4", "22"], null);
  f.at("10:20");
  const first = await f.make(squared);
  const second = await f.make({ ...future, ...plain });
  await ok(await f.start(first));
  await ok(await f.finish(first));
  f.at("11:00");
  assert.deepEqual((await f.preview(first)).conflicts, []);
  for (const id of [first, second]) {
    const prints = f.fields(id).questionPrints.mapValue.fields;
    prints[Object.keys(prints)[0]] = str("a".repeat(64));
  }
  await ok(await f.open(first));
  const save = (text, options) =>
    saveReviewedQuestion(
      newQuestionRequest({
        topic: "T",
        text,
        options,
        type: "single",
        correct: [0],
      }),
      env,
      teacher,
    );
  assert.equal((await save("\u200b", ["A", "B"])).status, 400);
  assert.equal((await save("Q", ["Ａ", "A\u200b"])).status, 400);
  await ok(await save("Q", ["2²", "22"]));
});

test("overlaps report the original question positions and only the owner's group details", async (t) => {
  const f = await fixture(t);
  f.at("10:25");
  const unique = await f.editQuestion("Another question", ["C", "D"], null);
  const source = await f.make({
    questionIds: [...unique.questionIds, f.qid],
    questionVersions: {
      ...unique.questionVersions,
      ...f.template.questionVersions,
    },
  });
  await f.submit(source);
  f.at("11:00");
  const peer = await f.make(future);
  f.db.put("tests/" + crypto.randomUUID(), {
    ...f.fields(peer),
    teacherId: str("someone"),
    title: str("Private"),
  });
  const review = await f.preview(source);
  assert.equal(review.conflicts.length, 1);
  assert.deepEqual(review.conflicts[0].questions, [{ number: 2, text: "Q" }]);
  assert.doesNotMatch(JSON.stringify(await f.bank()), /Private/);
});

test("older tests with no kind or fingerprints protect their saved version and ignore later edits in the bank", async (t) => {
  const f = await fixture(t);
  const other = await f.make(future);
  for (const id of [other, f.id]) {
    delete f.fields(id).testKind;
    delete f.fields(id).questionPrints;
    delete f.fields(id).questionVersions;
  }
  await f.editQuestion("Changed later");
  const review = await f.preview();
  assert.equal(review.revision, null);
  assert.equal(review.conflicts[0].questions[0].text, "Q");
  assert.equal((await f.bank())[0].usage[0].relation, "different");
});

for (const field of ["text", "option"]) {
  test(
    "invisible-only legacy " +
      field +
      " does not block unrelated publications, grants or reopening",
    async (t) => {
      const f = await fixture(t);
      f.at("10:30");
      const different = await f.editQuestion("Different", ["X", "Y"], null);
      const target = await f.make(different);
      f.at("11:01");
      await ok(await f.open());
      const content = f.db.get("testContent/" + f.id).fields;
      const question = content.questions.arrayValue.values[0].mapValue.fields;
      if (field === "text") question.text = str("\u200b");
      else
        question.options.arrayValue.values[0].mapValue.fields.text =
          str("\u00ad");
      delete f.fields().questionPrints;
      const original = structuredClone(content);
      const next = await f.save({ ...future, ...different });
      await ok(await f.publish(next));
      await ok(await f.retake(target, "b"));
      await ok(await f.edit(target, "12:30"));
      assert.deepEqual(f.db.get("testContent/" + f.id).fields, original);
      assert.equal((await ok(await f.start(f.id, "a", "&result=1"))).score, 1);
      const invalid = await createQuestion(
        newQuestionRequest({
          text: field === "text" ? "\u200b" : "Test",
          topic: "T",
          type: "single",
          options: field === "option" ? ["\u00ad", "B"] : ["A", "B"],
          correct: [1],
        }),
        env,
        teacher,
      );
      assert.equal(invalid.status, 400);
    },
  );
}

test("a legacy invisible label does not hide a second, reused question in the same snapshot", async (t) => {
  const f = await fixture(t);
  f.at("10:30");
  const copy = await f.editQuestion("Hidden", ["C", "D"], null);
  const source = await f.make({
    questionIds: [...copy.questionIds, f.qid],
    questionVersions: {
      ...copy.questionVersions,
      ...f.template.questionVersions,
    },
  });
  await f.submit(source);
  f.at("11:01");
  await ok(await f.open(source));
  delete f.fields(source).questionPrints;
  f.db.get(
    "testContent/" + source,
  ).fields.questions.arrayValue.values[0].mapValue.fields.text = str("\u2060");
  const peer = await f.editQuestion("Q\u200b", ["B", "A"], null);
  const draft = await f.save({ ...future, ...peer });
  const warning = await f.publish(draft);
  assert.equal(warning.status, 409);
  assert.equal((await warning.json()).sources[0].testId, source);
  assert.equal((await f.retake(f.id, "b")).status, 409);
  assert.equal((await f.edit(f.id, "12:30")).status, 409);
});

test("missing archived question text defers publication, permission and reopen without partial changes", async (t) => {
  const f = await fixture(t);
  f.at("10:30");
  const target = await f.make();
  f.at("11:01");
  await ok(await f.open());
  delete f.fields().questionPrints;
  delete f.db.get("testContent/" + f.id).fields.questions.arrayValue.values[0]
    .mapValue.fields.text;
  const draft = await f.save(future);
  assert.equal((await f.publish(draft)).status, 503);
  assert.equal((await f.retake(target, "b")).status, 503);
  assert.equal((await f.edit(target, "12:30")).status, 503);
  assert.equal(f.fields(draft).status.stringValue, "draft");
  assert.equal(f.db.get("permissions/" + target + "_b"), undefined);
  assert.equal(f.fields(target).closesAt.timestampValue, iso("11:00"));
});

test("publication requires explicit acknowledgement of the current exposure, even after the source test is cancelled", async (t) => {
  const f = await fixture(t);
  const next = await f.save(future);
  await ok(await f.open());
  await ok(await f.cancel(f.id));
  const first = await f.publish(next);
  assert.equal(first.status, 409);
  const message = await first.json();
  assert.equal(message.code, "REUSED_QUESTIONS");
  assert.equal(message.sources[0].testId, f.id);
  assert.equal(message.sources[0].mode, "full");
  assert.deepEqual(message.sources[0].numbers, [1]);
  assert.equal(f.fields(next).status.stringValue, "draft");
  assert.equal(f.db.get("testContent/" + next), undefined);
  assert.equal((await f.publish(next, "stale")).status, 409);
  const other = await f.save(future);
  assert.equal((await f.publish(other, message.revision)).status, 409);
  await ok(await f.publish(next, message.revision));
  assert.ok(f.fields(next).acceptedExposure);
  f.at("13:10");
  await ok(await f.retake(next, "b"));
  assert.equal((await f.bank())[0].usage.filter((u) => u.openedAt).length, 1);
});

test("only activation of the source key invalidates draft warnings and existing acknowledgements", async (t) => {
  const f = await fixture(t);
  await ok(await f.open());
  const next = await f.save(future);
  const approved = await f.save(future);
  const first = await (await f.publish(next)).json();
  const accepted = await (await f.publish(approved)).json();
  await ok(await f.publish(approved, accepted.revision));
  const key = await ok(
    await handleKey(req(f.id, undefined, "GET"), env, teacher),
  );
  const act = (body) => handleKey(req(f.id, body), env, teacher).then(ok);
  const job = await act({
    action: "preview",
    questionId: f.qid,
    revision: key.revision,
    correct: ["a"],
    reason: "Kalit yangilandi",
  });
  const advance = () => act({ action: "advance", jobId: job.id });
  const ready = await advance();
  await act({ action: "confirm", jobId: job.id, revision: ready.revision });
  await advance();
  assert.equal((await (await f.publish(next)).json()).revision, first.revision);
  await advance();
  const retry = await f.publish(next, first.revision);
  assert.equal(retry.status, 409);
  const current = await retry.json();
  assert.equal(current.code, "REUSED_QUESTIONS");
  assert.notEqual(current.revision, first.revision);
  assert.equal(f.db.get("testContent/" + next), undefined);
  await ok(await f.publish(next, current.revision));
  f.at("13:10");
  assert.equal((await f.retake(approved, "b")).status, 409);
  assert.equal((await f.edit(approved, "14:00")).status, 409);
  assert.equal(f.fields(approved).closesAt.timestampValue, iso("13:00"));
  assert.equal(f.db.get("permissions/" + approved + "_b"), undefined);
  await ok(await f.retake(next, "b"));
  await ok(await f.edit(next, "14:00"));
});

test("first warning becomes stale when another source is disclosed", async (t) => {
  const f = await fixture(t);
  f.at("10:30");
  const second = await f.make({ testKind: "practice" });
  await f.submit(second);
  f.at("11:00");
  await ok(await f.open());
  const next = await f.save(future);
  const message = await (await f.publish(next)).json();
  await ok(await f.open(second));
  const retried = await f.publish(next, message.revision);
  assert.equal(retried.status, 409);
  const fresh = await retried.json();
  assert.equal(fresh.sources.length, 2);
  assert.notEqual(fresh.revision, message.revision);
  await ok(await f.publish(next, fresh.revision));
});

test("a confirmation expires if the draft is edited, including clients without a draft header", async (t) => {
  const f = await fixture(t);
  await ok(await f.open());
  const next = await f.save(future);
  const first = await (await f.publish(next)).json();
  await ok(
    await f.write(next, { ...(await f.draft(next)), title: "Updated title" }),
  );
  const retry = await f.publish(next, first.revision);
  assert.equal(retry.status, 409);
  const second = await retry.json();
  assert.equal(second.code, "REUSED_QUESTIONS");
  assert.notEqual(second.revision, first.revision);
  await ok(await f.publish(next, second.revision));
});

test("a legacy control with a copied question cannot reopen after a disclosure", async (t) => {
  const f = await fixture(t);
  f.at("10:30");
  const copy = await f.editQuestion("Q", ["B", "A"], null);
  const peer = await f.make({ ...copy, analysisMode: "closed" });
  delete f.fields(peer).questionPrints;
  delete f.fields(peer).questionVersions;
  delete f.fields(peer).testKind;
  f.at("11:00");
  await ok(await f.open());
  assert.equal((await f.edit(peer, "14:00")).status, 409);
  assert.equal((await f.retake(peer, "c")).status, 409);
});

test("grant checks only its own group and the owner's disclosed tests", async (t) => {
  const f = await fixture(t);
  f.at("10:30");
  const other = await f.make(
    await f.editQuestion("Unrelated", ["A", "B"], null),
  );
  await ok(await f.start(other));
  await ok(await f.finish(other));
  f.at("11:01");
  await ok(await f.open(other));
  const source = f.fields(other);
  f.db.put("tests/" + crypto.randomUUID(), {
    ...source,
    teacherId: str("another"),
  });
  for (let i = 0; i < 100; i++)
    f.db.put("tests/" + crypto.randomUUID(), f.fields());
  const send = globalThis.fetch;
  const queries = [],
    groups = [],
    commits = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const response = await send(url, init);
    if (body.structuredQuery?.from[0].collectionId === "tests") {
      const rows = await response.clone().json();
      queries.push({
        query: body.structuredQuery,
        transaction: body.transaction,
        ids: rows.flatMap((r) =>
          r.document ? [r.document.name.split("/").pop()] : [],
        ),
      });
    }
    for (const path of body.documents ?? []) {
      if (!/\/groups\/[^/]+$/.test(path)) continue;
      const [first] = await response.clone().json();
      groups.push([path.split("/").pop(), first.transaction]);
    }
    if (url.endsWith(":commit")) commits.push(body.transaction);
    return response;
  });
  await ok(await f.retake(f.id, "a"));
  await ok(await f.retake(f.id, "b"));
  assert.equal(queries.length, 2);
  assert.equal(commits.length, 2);
  assert.deepEqual(
    groups,
    commits.map((tx) => [f.fields().groupId.stringValue, tx]),
  );
  for (const [i, { query, transaction, ids }] of queries.entries()) {
    assert.ok(transaction);
    assert.equal(transaction, commits[i]);
    // The unrelated disclosure is excluded by the question index.
    assert.deepEqual(ids, []);
    const lookup = query.where.compositeFilter.filters[1].fieldFilter;
    assert.equal(lookup.op, "ARRAY_CONTAINS_ANY");
    assert.equal(lookup.field.fieldPath, "questionLookupKeys");
    const terms = lookup.value.arrayValue.values.map((v) => v.stringValue);
    assert.equal(terms.length, 2);
    assert.match(terms[0], /^print:/);
    assert.equal(terms[1], "backup:" + terms[0]);
    assert.deepEqual(query.orderBy, [
      { field: { fieldPath: "analysisOpenedAt" }, direction: "ASCENDING" },
    ]);
    assert.equal(query.limit, undefined);
    assert.ok(!query.select.fields.some((f) => f.fieldPath === "groupId"));
  }
  await ok(await f.retake(f.id, "b", { action: "revoke" }));
  assert.equal(queries.length, 2);
  const bank = await f.bank();
  assert.ok(
    bank
      .find((q) => q.id === f.qid)
      .usage.some((u) => u.testId === f.id && u.group === "G"),
  );
});

for (const missingIndex of [false, true]) {
  test(
    "a cancelled practice with a legacy disclosure still blocks grants, missing index=" +
      missingIndex,
    async (t) => {
      const f = await fixture(t);
      const id = crypto.randomUUID();
      const source = {
        ...f.fields(),
        status: str("cancelled"),
        testKind: str("practice"),
        analysisOpenedAt: { timestampValue: iso("11:00") },
      };
      delete source.questionPrints;
      delete source.questionLookupKeys;
      f.db.put("tests/" + id, source);
      f.db.put("testContent/" + id, f.db.get("testContent/" + f.id).fields);
      const calls = [];
      const send = globalThis.fetch;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body);
        if (body.structuredQuery?.from[0].collectionId === "tests") {
          calls.push(body);
          if (missingIndex && body.structuredQuery.orderBy)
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
      assert.equal((await f.retake(f.id, "b")).status, 409);
      assert.equal(f.db.get("permissions/" + f.id + "_b"), undefined);
      assert.equal(calls.length, missingIndex ? 2 : 1);
      assert.ok(calls[0].structuredQuery.orderBy);
      if (missingIndex) {
        assert.equal(calls[1].structuredQuery.orderBy, undefined);
        assert.equal(calls[1].transaction, calls[0].transaction);
      }
    },
  );
}

test("an interrupted disclosure query cannot be mistaken for an empty history", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery"))
      return Response.json([
        { readTime: iso("11:00") },
        { error: { status: "UNAVAILABLE" } },
      ]);
    return send(url, init);
  });
  assert.equal((await f.retake(f.id, "b")).status, 503);
  assert.equal(f.db.get("permissions/" + f.id + "_b"), undefined);
});

test("failed disclosure reads never grant permission or retry unrelated errors as a full scan", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  let queries = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery")) {
      queries++;
      return Response.json(
        {
          error: {
            status: "FAILED_PRECONDITION",
            message: "Transaction expired.",
          },
        },
        { status: 400 },
      );
    }
    return send(url, init);
  });
  assert.equal((await f.retake(f.id, "b")).status, 503);
  assert.equal(queries, 1);
  assert.equal(f.db.get("permissions/" + f.id + "_b"), undefined);
});

test("a control attempt in flight at the exact cutoff cannot commit after disclosure", async (t) => {
  const f = await fixture(t);
  const target = await f.make(running);
  f.at("11:59");
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      f.at("12:00");
      await ok(await f.open());
    }
    return send(url, init);
  });
  const start = await f.start(target, "b");
  assert.ok(raced);
  assert.equal(start.status, 412);
  assert.equal(f.activeId(target, "b"), undefined);
  assert.ok(f.fields().analysisOpenedAt);
});

test("a failed history lookup rolls back publication without creating content", async (t) => {
  const f = await fixture(t);
  const draft = await f.save(future);
  const send = globalThis.fetch;
  let rolledBack = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery")) return Response.json({}, { status: 503 });
    if (url.endsWith(":rollback")) rolledBack = true;
    return send(url, init);
  });
  assert.equal((await f.publish(draft)).status, 503);
  assert.ok(rolledBack);
  assert.equal(f.fields(draft).status.stringValue, "draft");
  assert.equal(f.db.get("testContent/" + draft), undefined);
});

for (const action of ["grant", "reopen", "publish"]) {
  for (const winner of ["analysis", "other"]) {
    test(
      "racing " + action + " against disclosure commits only " + winner,
      async (t) => {
        const f = await fixture(t);
        f.at("10:20");
        const target =
          action === "publish"
            ? await f.save(future)
            : await f.make({ analysisMode: "closed" });
        f.at("11:00");
        const preview = await f.preview();
        assert.ok(preview.revision);
        const open = () => f.open(f.id, preview);
        const other = () =>
          action === "grant"
            ? f.retake(target, "b")
            : action === "publish"
              ? f.publish(target)
              : f.edit(target, "12:00");
        const send = globalThis.fetch;
        let raced = false;
        t.mock.method(globalThis, "fetch", async (url, init) => {
          if (!raced && url.endsWith(":commit")) {
            raced = true;
            await ok(await (winner === "analysis" ? open() : other()));
          }
          return send(url, init);
        });
        const losing = await (winner === "analysis" ? other() : open());
        assert.ok(raced);
        if (winner === "analysis" && action === "grant") {
          assert.equal(losing.status, 412);
          assert.equal((await losing.json()).code, "STALE_ATTEMPT");
        } else assert.equal(losing.status, 409);
        assert.equal(!!f.fields().analysisOpenedAt, winner === "analysis");
        if (winner === "other")
          assert.equal((await f.preview()).revision, null);
        else {
          assert.equal(f.db.get("permissions/" + target + "_b"), undefined);
          if (action === "publish")
            assert.equal(f.fields(target).status.stringValue, "draft");
          else
            assert.equal(
              f.fields(target).closesAt.timestampValue,
              iso("11:00"),
            );
        }
      },
    );
  }
}

test("a full 100-question test warns about a copy in the last position only", async (t) => {
  const f = await fixture(t);
  await ok(await f.open());
  const question = f.db.get("questions/" + f.qid).fields;
  const key = f.db.get("answerKeys/" + f.qid).fields;
  const questionIds = [];
  for (let i = 1; i <= 100; i++) {
    const id = crypto.randomUUID();
    questionIds.push(id);
    f.db.put("questions/" + id, {
      ...question,
      text: str(i === 100 ? "  Ｑ  " : "Unique " + i),
    });
    f.db.put("answerKeys/" + id, key);
  }
  const bank = await f.bank();
  const questionVersions = Object.fromEntries(
    bank.map((q) => [q.id, q.version]),
  );
  const draft = await f.save({ ...future, questionIds, questionVersions });
  const warning = await f.publish(draft);
  assert.equal(warning.status, 409);
  const { revision, sources } = await warning.json();
  assert.deepEqual(
    sources.map((s) => s.numbers),
    [[100]],
  );
  await ok(await f.publish(draft, revision));
  assert.equal(
    Object.keys(f.fields(draft).questionPrints.mapValue.fields).length,
    100,
  );
  const history = (await f.bank()).find(
    (q) => q.id === questionIds.at(-1),
  ).usage;
  assert.equal(history.length, 2);
  assert.equal(history.find((h) => h.testId === f.id).relation, "identical");
  assert.equal(history.find((h) => h.testId === draft).relation, "same");
});

test("legacy permissions block until consumed and do not block again after submission", async (t) => {
  const f = await fixture(t);
  f.at("10:30");
  const peer = await f.make();
  f.at("11:00");
  f.db.put("permissions/" + peer + "_b", {
    testId: str(peer),
    studentId: str("b"),
    expiresAt: { timestampValue: iso("12:00") },
  });
  assert.equal((await f.preview()).conflicts[0].state, "permissions");
  await ok(await f.start(peer, "b"));
  assert.equal((await f.preview()).conflicts[0].state, "attempts");
  await ok(await f.finish(peer, "b"));
  // Older records kept their initial slot even after use.
  f.db.put("permissions/" + peer + "_b", {
    testId: str(peer),
    studentId: str("b"),
    expiresAt: { timestampValue: iso("12:00") },
  });
  assert.ok((await f.preview()).revision);
});

test("missing published snapshots cannot authorize disclosure or hide student scores", async (t) => {
  const f = await fixture(t);
  const old = await f.preview();
  const peer = await f.make(future);
  delete f.fields(peer).questionPrints;
  f.db.put("testContent/" + peer, {});
  assert.ok((await f.bank())[0].usage.some((u) => u.testId === peer));
  const { analysis, students } = await f.review(f.id);
  assert.equal(students.find((s) => s.uid === "a").score, 1);
  assert.equal(analysis.revision, null);
  assert.match(analysis.reason, /tekshirib/);
  assert.equal((await f.open(f.id, old)).status, 409);
  assert.equal(f.fields().analysisOpenedAt, undefined);
  assert.equal(f.db.get("auditLog/analysis_" + f.id), undefined);
});

test("control analysis does not wait for an ongoing practice and does not lock that practice", async (t) => {
  const f = await fixture(t);
  const practice = await f.make({ ...running, testKind: "practice" });
  await ok(await f.open());
  await ok(await f.start(practice, "b"));
  await ok(await f.finish(practice, "b"));
  await ok(await f.retake(practice, "b"));
  f.at("12:10");
  await ok(await f.edit(practice, "13:00"));
});

test("the last test in a second batch still blocks the release and a query failure never publishes it", async (t) => {
  const f = await fixture(t);
  let other;
  for (let i = 0; i < 32; i++) {
    other = crypto.randomUUID();
    f.db.put("tests/" + other, {
      ...f.fields(),
      title: str(String(i)),
      analysisMode: str("closed"),
    });
  }
  const review = await f.preview();
  assert.ok(review.revision);
  await ok(await f.retake(other, "b"));
  const conflicts = (await f.preview()).conflicts;
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].testId, other);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      url.endsWith(":runQuery") &&
      JSON.parse(init.body).structuredQuery.where.fieldFilter?.op === "IN"
    )
      return Response.json({}, { status: 503 });
    return send(url, init);
  });
  const unavailable = await f.preview();
  assert.equal(unavailable.revision, null);
  assert.match(unavailable.reason, /tekshirib/);
  assert.equal((await f.open(f.id, review)).status, 409);
  assert.equal(f.fields().analysisOpenedAt, undefined);
  assert.equal(f.db.get("auditLog/analysis_" + f.id), undefined);
});

function interruptStream(t, match) {
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = init?.body && JSON.parse(init.body);
    if (match(body, body?.structuredQuery?.from[0].collectionId)) {
      return Response.json([
        { readTime: iso("11:00") },
        { error: { status: "UNAVAILABLE" } },
      ]);
    }
    return send(url, init);
  });
}

test("an interrupted history cannot silently publish a copy or reopen a control", async (t) => {
  const f = await fixture(t);
  f.at("10:30");
  const target = await f.make();
  f.at("11:01");
  await ok(await f.open());
  const next = await f.save(future);
  interruptStream(t, (_, collection) => collection === "tests");
  assert.equal((await f.publish(next)).status, 503);
  assert.equal((await f.edit(target, "12:00")).status, 503);
  assert.equal((await f.retake(target, "b")).status, 503);
  assert.equal(f.fields(next).status.stringValue, "draft");
  assert.equal(f.db.get("testContent/" + next), undefined);
  assert.equal(f.fields(target).closesAt.timestampValue, iso("11:00"));
  assert.equal(f.db.get("permissions/" + target + "_b"), undefined);
});

for (const collection of ["tests", "attempts", "permissions"]) {
  test(
    "an interrupted " +
      collection +
      " conflict check blocks analysis even with an earlier confirmation",
    async (t) => {
      const f = await fixture(t);
      const old = await f.preview();
      assert.ok(old.revision);
      f.at("10:20");
      const other = await f.make(collection === "tests" ? future : {});
      f.at("10:59");
      if (collection === "attempts") await ok(await f.start(other, "b"));
      f.at("11:01");
      if (collection === "permissions") await ok(await f.retake(other, "b"));
      assert.equal((await f.preview()).conflicts.length, 1);
      interruptStream(
        t,
        (body, name) =>
          name === collection &&
          (name === "tests" ||
            JSON.stringify(body.structuredQuery.where).includes('"IN"')),
      );
      const report = await f.review(f.id);
      assert.equal(report.students[0].score, 1);
      assert.equal(report.analysis.revision, null);
      assert.equal((await f.open(f.id, old)).status, 409);
      assert.equal(f.fields().analysisOpenedAt, undefined);
      assert.equal(f.db.get("auditLog/analysis_" + f.id), undefined);
    },
  );
}

test("v3 history is compared from the frozen test even after an edit, before and after reindexing", async (t) => {
  const f = await fixture(t);
  const fields = f.fields();
  const snapshot = structuredClone(f.db.get("testContent/" + f.id));
  const key = structuredClone(f.db.get("testKeys/" + f.id));
  const old = "v3:" + "a".repeat(64);
  fields.questionPrints.mapValue.fields[f.qid] = str(old);
  fields.questionLookupKeys.arrayValue.values = [
    str("lookup:v3:1"),
    str("id:" + f.qid),
    str("print:" + old),
  ];
  await f.editQuestion("Changed in bank");
  const copy = await f.editQuestion("Q\ufe0f", ["B", "A"], null, [0]);
  const peer = await f.make({ ...future, ...copy });
  const { prepareQuestionIndex } = await import("../worker/questions.ts");
  const before = await ok(await listQuestions(env, teacher, true));
  assert.equal(before.needsIndex, true);
  assert.equal(
    (await f.preview()).conflicts.some((c) => c.testId === peer),
    true,
  );
  await ok(await prepareQuestionIndex(req(""), env, teacher));
  assert.match(
    f.fields().questionPrints.mapValue.fields[f.qid].stringValue,
    /^v4:/,
  );
  assert.equal(
    (await f.preview()).conflicts.some((c) => c.testId === peer),
    true,
  );
  assert.deepEqual(f.db.get("testContent/" + f.id), snapshot);
  assert.deepEqual(f.db.get("testKeys/" + f.id), key);
});

test("a truncated current print is rebuilt from the published copy, not the edited bank", async (t) => {
  const f = await fixture(t);
  const copy = await f.editQuestion("Q", ["B", "A"], null, [0]);
  f.at("10:20");
  const peer = await f.make(copy);
  f.at("11:01");
  await ok(await f.open());
  await f.editQuestion("Changed after publication");
  f.fields().questionPrints.mapValue.fields[f.qid] = str("v4:incomplete");
  const draft = await f.save({ ...future, ...copy });
  const row = (await f.bank()).find((q) => q.id === copy.questionIds[0]);
  assert.equal(row.usage.find((u) => u.testId === f.id)?.relation, "identical");
  assert.equal((await f.publish(draft)).status, 409);
  assert.equal((await f.retake(peer, "b")).status, 409);
  assert.equal((await f.edit(peer, "12:00")).status, 409);
  delete f.db.get("testContent/" + f.id).fields.questions;
  assert.equal((await f.publish(draft)).status, 503);
});

const { questionHistory, prepareQuestionIndex } = await import(
  "../worker/questions.ts"
);
const briefBank = async () => ok(await listQuestions(env, teacher, true));
const historyPage = (q, snapshot, after, actor = teacher) => {
  const request = req(
    q.id,
    undefined,
    "GET",
    "&history=" + q.id + (after ? "&after=" + after : ""),
  );
  request.headers.set("X-Question-Revision", q.revision);
  request.headers.set("X-Usage-Snapshot", encodeURIComponent(snapshot));
  return questionHistory(request, env, actor);
};
const prepare = (after = "") =>
  prepareQuestionIndex(
    req("", undefined, "POST", after ? "&after=" + after : ""),
    env,
    teacher,
  );

test("the bank keeps warnings immediately, loads 10 rows from one snapshot and never fetches another teacher's usage", async (t) => {
  const f = await fixture(t);
  await ok(await f.open());
  const copy = await f.editQuestion("Q", ["B", "A"], null, [0]);
  const copied = copy.questionIds[0];
  for (let i = 0; i < 22; i++) {
    const id = crypto.randomUUID();
    f.db.put("tests/" + id, {
      ...f.fields(),
      title: str("Past " + i),
      status: str(i % 2 ? "cancelled" : "published"),
    });
  }
  f.db.put("tests/" + crypto.randomUUID(), {
    ...f.fields(),
    teacherId: str("someone"),
    title: str("PRIVATE"),
  });
  const send = globalThis.fetch,
    queries = [],
    groups = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.structuredQuery?.from[0].collectionId === "tests")
      queries.push(body);
    if (body.documents)
      groups.push(...body.documents.filter((p) => p.includes("/groups/")));
    return send(url, init);
  });
  const bank = await briefBank();
  assert.equal(groups.length, 0);
  assert.equal(bank.incomplete, false);
  assert.equal(bank.needsIndex, false);
  const q = bank.questions.find((q) => q.id === copied);
  assert.deepEqual(q.usage, {
    count: 23,
    exposed: 23,
    full: true,
    published: 12,
    cancelled: 11,
    draft: 0,
    previous: 0,
    uncertain: 0,
    incomplete: false,
  });
  assert.doesNotMatch(JSON.stringify(bank), /Past |PRIVATE/);
  f.db.snapshot(iso("11:00"));
  f.at("11:03");
  f.db.put("tests/" + crypto.randomUUID(), {
    ...f.fields(),
    title: str("New"),
  });
  let after;
  const all = [];
  for (const size of [10, 10, 3]) {
    const r = await ok(await historyPage(q, bank.snapshot, after));
    assert.equal(r.items.length, size);
    assert.equal(r.incomplete, false);
    assert.ok(
      r.items.every((v) => v.relation === "identical" && v.group === "G"),
    );
    all.push(...r.items);
    after = r.next;
    const body = queries.at(-1);
    assert.equal(body.readTime, iso("11:00"));
    assert.equal(body.structuredQuery.limit, 11);
    assert.equal(
      body.structuredQuery.where.compositeFilter.filters[1].fieldFilter.op,
      "ARRAY_CONTAINS_ANY",
    );
  }
  assert.equal(after, null);
  assert.equal(new Set(all.map((v) => v.testId)).size, 23);
  assert.doesNotMatch(JSON.stringify(all), /PRIVATE|New/);
  assert.equal((await historyPage(q, bank.snapshot, "bad")).status, 404);
  assert.equal((await historyPage(q, bank.snapshot + "x")).status, 412);
  assert.equal(
    (await historyPage(q, bank.snapshot, null, "other")).status,
    404,
  );
  f.at("12:00");
  assert.equal((await historyPage(q, bank.snapshot)).status, 412);
});

test("history is marked incomplete if a lookup is interrupted or legacy content is unavailable", async (t) => {
  const f = await fixture(t);
  delete f.fields().questionPrints;
  delete f.fields().questionLookupKeys;
  f.db.put("testContent/" + f.id, {});
  const bank = await briefBank();
  assert.equal(bank.incomplete, true);
  assert.equal(bank.needsIndex, true);
  assert.equal(bank.questions[0].usage.count, 1);
  assert.equal((await ok(await prepare())).skipped, 1);
  assert.equal(f.fields().questionLookupKeys, undefined);
  interruptStream(t, (_, collection) => collection === "tests");
  const interrupted = await briefBank();
  assert.equal(interrupted.incomplete, true);
  assert.equal(interrupted.questions[0].usage.incomplete, true);
  assert.equal(interrupted.questions[0].usage.count, 0);
  assert.equal(
    (await historyPage(bank.questions[0], bank.snapshot)).status,
    503,
  );
});

test("untagged legacy and cancelled tests remain visible before and after bounded index preparation", async (t) => {
  const f = await fixture(t);
  await ok(await f.open());
  const copy = await f.editQuestion("Q", ["B", "A"], null, [0]);
  const draft = await f.save({ ...future, ...copy });
  const frozen = structuredClone(f.db.get("testContent/" + f.id));
  const before = structuredClone(f.fields());
  delete f.fields().questionLookupKeys;
  delete f.fields().questionPrints;
  const old = [];
  for (let i = 0; i < 21; i++) {
    const id = crypto.randomUUID();
    old.push(id);
    f.db.put("tests/" + id, { ...f.fields(), status: str("cancelled") });
    f.db.put("testContent/" + id, frozen.fields);
  }
  const foreign = crypto.randomUUID();
  f.db.put("tests/" + foreign, { ...f.fields(), teacherId: str("outsider") });
  const warning = await f.publish(draft);
  assert.equal(warning.status, 409);
  const expected = await warning.json();
  assert.equal(expected.sources.length, 22);
  const bank = await briefBank();
  assert.equal(bank.needsIndex, true);
  const q = bank.questions.find((q) => q.id === copy.questionIds[0]);
  assert.equal(q.usage.exposed, 22);
  const first = await ok(await historyPage(q, bank.snapshot));
  assert.equal(first.items.length, 10);
  const second = await ok(await historyPage(q, bank.snapshot, first.next));
  assert.equal(second.items.length, 10);
  assert.equal(
    new Set([...first.items, ...second.items].map((v) => v.testId)).size,
    20,
  );
  let cursor,
    total = 0;
  do {
    const step = await ok(await prepare(cursor));
    assert.ok(step.prepared <= 20);
    total += step.prepared;
    cursor = step.next;
  } while (cursor);
  assert.equal(total, 22);
  assert.equal(
    f.db.get("tests/" + foreign).fields.questionLookupKeys,
    undefined,
  );
  assert.equal((await briefBank()).needsIndex, false);
  assert.deepEqual(f.db.get("testContent/" + f.id), frozen);
  assert.deepEqual(f.fields(), before);
  assert.deepEqual(await (await f.publish(draft)).json(), expected);
  assert.equal((await ok(await prepare())).prepared, 0);
});

test("concurrent updates cannot be overwritten by an index repair", async (t) => {
  const f = await fixture(t);
  delete f.fields().questionLookupKeys;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit"))
      f.db.put("tests/" + f.id, { ...f.fields(), title: str("New title") });
    return send(url, init);
  });
  assert.equal((await prepare()).status, 409);
  assert.equal(f.fields().title.stringValue, "New title");
  assert.equal(f.fields().questionLookupKeys, undefined);
});

test("index preparation preserves unsettled schedules and regrading in progress", async (t) => {
  const f = await fixture(t);
  delete f.fields().questionLookupKeys;
  const ids = [];
  for (const state of ["running", "previewing", "ready", "boundary", "done"]) {
    const id = crypto.randomUUID();
    ids.push(id);
    const fields = { ...f.fields() };
    if (state === "boundary")
      fields.scheduleBoundary = { mapValue: { fields: {} } };
    else f.db.put("regradeJobs/" + id, { status: str(state) });
    f.db.put("tests/" + id, fields);
    f.db.put("testContent/" + id, f.db.get("testContent/" + f.id).fields);
  }
  const versions = ids.map((id) => f.db.get("tests/" + id).updateTime);
  const step = await ok(await prepare());
  assert.equal(step.skipped, 4);
  assert.equal(step.prepared, 2);
  for (const [i, id] of ids.slice(0, 4).entries()) {
    assert.equal(f.db.get("tests/" + id).updateTime, versions[i]);
    assert.equal(f.fields(id).questionLookupKeys, undefined);
  }
  assert.ok(f.fields(ids[4]).questionLookupKeys);
  assert.ok(f.fields().questionLookupKeys);
});

test("a regrade started between preparation and commit cannot lose its test revision", async (t) => {
  const f = await fixture(t);
  delete f.fields().questionLookupKeys;
  const version = f.db.get("tests/" + f.id).updateTime;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit"))
      f.db.put("regradeJobs/" + f.id, { status: str("running") });
    return send(url, init);
  });
  assert.equal((await prepare()).status, 409);
  assert.equal(f.db.get("tests/" + f.id).updateTime, version);
  assert.equal(f.fields().questionLookupKeys, undefined);
});

test("a missing lookup index preserves the complete warning in the publication transaction", async (t) => {
  const f = await fixture(t);
  await ok(await f.open());
  const copy = await f.editQuestion("Q", ["B", "A"], null, [0]);
  const draft = await f.save({ ...future, ...copy });
  const expected = await f.publish(draft);
  assert.equal(expected.status, 409);
  const send = globalThis.fetch,
    checks = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const query =
      body.structuredQuery ?? body.structuredAggregationQuery?.structuredQuery;
    if (query?.from[0].collectionId === "tests") {
      checks.push(body.transaction);
      if (JSON.stringify(query).includes("ARRAY_CONTAINS_ANY"))
        return Response.json(
          [
            {
              error: {
                status: "FAILED_PRECONDITION",
                message: "The query requires an index.",
              },
            },
          ],
          { status: 400 },
        );
    }
    return send(url, init);
  });
  const warning = await f.publish(draft);
  assert.equal(warning.status, 409);
  assert.deepEqual(await warning.json(), await expected.json());
  assert.equal(checks.length, 4);
  assert.ok(checks[0] && checks.every((tr) => tr === checks[0]));
  assert.equal(f.db.get("testContent/" + draft), undefined);
});

test("an interrupted final lookup batch never authorizes publication", async (t) => {
  const f = await fixture(t);
  await ok(await f.open());
  const questionIds = [],
    questionVersions = {};
  for (let i = 0; i < 16; i++) {
    const id = crypto.randomUUID();
    questionIds.push(id);
    f.db.put("questions/" + id, {
      ...f.db.get("questions/" + f.qid).fields,
      text: str(i === 15 ? "Q" : "Unique " + i),
    });
    f.db.put("answerKeys/" + id, f.db.get("answerKeys/" + f.qid).fields);
  }
  for (const q of await f.bank()) questionVersions[q.id] = q.version;
  const draft = await f.save({ ...future, questionIds, questionVersions });
  let batches = 0;
  interruptStream(
    t,
    (body, name) =>
      name === "tests" &&
      JSON.stringify(body.structuredQuery).includes("ARRAY_CONTAINS_ANY") &&
      ++batches === 2,
  );
  assert.equal((await f.publish(draft)).status, 503);
  assert.equal(batches, 2);
  assert.equal(f.fields(draft).status.stringValue, "draft");
  assert.equal(f.db.get("testContent/" + draft), undefined);
  const warning = await f.publish(draft);
  assert.equal(warning.status, 409);
  assert.deepEqual(
    (await warning.json()).sources.map((x) => x.numbers),
    [[16]],
  );
});

test("the analysis transaction requires complete current attempts, archives and permissions", async (t) => {
  const f = await fixture(t);
  const review = await f.preview();
  assert.ok(review.revision);
  let collection;
  interruptStream(t, (body, name) => !!body.transaction && name === collection);
  for (collection of ["permissions", "attemptHistory", "attempts"]) {
    assert.equal((await f.open(f.id, review)).status, 503, collection);
    assert.equal(f.fields().analysisOpenedAt, undefined);
    assert.equal(f.db.get("auditLog/analysis_" + f.id), undefined);
  }
});

test("a partial coverage count cannot be used as proof of complete indexing", async (t) => {
  const f = await fixture(t);
  await ok(await f.open());
  const draft = await f.save(future);
  interruptStream(t, (body) =>
    JSON.stringify(body.structuredAggregationQuery ?? {}).includes(
      "ARRAY_CONTAINS",
    ),
  );
  assert.equal((await f.publish(draft)).status, 503);
  assert.equal(f.fields(draft).status.stringValue, "draft");
  assert.equal((await briefBank()).incomplete, true);
});

test("history rejects a changed key even if the selected question text still matches", async (t) => {
  const f = await fixture(t);
  const bank = await briefBank();
  const key = "answerKeys/" + f.qid;
  f.db.put(key, {
    ...f.db.get(key).fields,
    correct: { arrayValue: { values: [str("a")] } },
  });
  assert.equal(
    (await historyPage(bank.questions[0], bank.snapshot)).status,
    412,
  );
  const fresh = await briefBank();
  const page = await ok(await historyPage(fresh.questions[0], fresh.snapshot));
  assert.equal(page.items[0].relation, "identical");
});

test("a missing content lookup term cannot hide a disclosed copy or bypass review", async (t) => {
  const f = await fixture(t);
  await ok(await f.open());
  const copy = await f.editQuestion("Q", ["B", "A"], null, [0]);
  const id = copy.questionIds[0];
  const keys = f.fields().questionLookupKeys.arrayValue;
  keys.values = keys.values.filter((v) => !v.stringValue.startsWith("print:"));
  const bank = await ok(await listQuestions(env, teacher, true, id));
  const q = bank.questions[0];
  assert.equal(q.usage.exposed, 1);
  assert.equal(bank.needsIndex, true);
  assert.equal(
    (await ok(await historyPage(q, bank.snapshot))).items[0].relation,
    "identical",
  );
  const draft = await f.save({ ...future, ...copy });
  const review = await f.publish(draft);
  assert.equal(review.status, 409);
  assert.equal((await review.json()).code, "REUSED_QUESTIONS");
  assert.equal((await ok(await prepare())).prepared, 1);
  assert.equal((await briefBank()).needsIndex, false);
});

test("history retries an incomplete question/key read instead of invalidating a valid bank page", async (t) => {
  const f = await fixture(t);
  const bank = await briefBank();
  const row = bank.questions[0];
  const read = () => historyPage(row, bank.snapshot);
  const send = globalThis.fetch;
  let mode;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (
      !mode ||
      !JSON.parse(init.body).documents?.some((path) =>
        path.endsWith("/questions/" + f.qid),
      )
    )
      return response;
    const rows = await response.json();
    if (mode === "duplicate") rows.push(rows[0]);
    else if (mode === "time") delete rows[0].readTime;
    else rows.splice(mode === "question" ? 1 : 0, 1);
    return Response.json(rows);
  });
  for (mode of ["question", "key", "duplicate", "time"])
    assert.equal((await read()).status, 503, mode);
  mode = null;
  assert.equal((await ok(await read())).items[0].testId, f.id);
});

test("practice disclosures, previous content and draft links have separate counts", async (t) => {
  const f = await fixture(t, "practice");
  await ok(await f.open());
  const changed = await f.editQuestion("Different");
  await f.save({ ...future, ...changed });
  const bank = await briefBank();
  const q = bank.questions[0];
  assert.deepEqual(q.usage, {
    count: 2,
    draft: 1,
    published: 1,
    cancelled: 0,
    previous: 1,
    exposed: 0,
    full: false,
    uncertain: 0,
    incomplete: false,
  });
  const page = await ok(await historyPage(q, bank.snapshot));
  assert.equal(page.items.find((i) => i.testId === f.id).kind, "practice");
  delete f.fields().questionPrints;
  f.db.put("testContent/" + f.id, {});
  const partial = (await briefBank()).questions[0].usage;
  assert.equal(partial.incomplete, true);
  assert.equal(partial.uncertain, 1);
  assert.equal(partial.previous, 0);
  assert.equal(partial.exposed, 0);
});

test("a draft with a missing ID term stays discoverable and repairable", async (t) => {
  const f = await fixture(t);
  const different = await f.editQuestion("Other", ["X", "Y"], null);
  const draft = await f.save({ ...future, ...different });
  const keys = f.fields(draft).questionLookupKeys.arrayValue;
  keys.values = keys.values.filter((v) => !v.stringValue.startsWith("id:"));
  const bank = await briefBank();
  assert.equal(bank.needsIndex, true);
  assert.equal(
    bank.questions.find((q) => q.id === different.questionIds[0]).usage.draft,
    1,
  );
  assert.equal((await ok(await prepare())).prepared, 1);
  assert.equal((await briefBank()).needsIndex, false);
});
