import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { newQuestionRequest, ok, req, setup } from "./quiz.mjs";

const { listQuestions, createQuestion, deleteQuestion } = await import(
  "../worker/questions.ts"
);
const { prepareSearch } = await import("../worker/bankSearch.ts");
const { createTest, handleTest } = await import("../worker/tests.ts");
const { saveAnswer } = await import("../worker/attempts.ts");
const { handleKey } = await import("../worker/answerKey.ts");
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const { studentAnalysis } = await import("../worker/studentAnalysis.ts");

const teacher = "owner";
const openDraft = async (id) =>
  ok(await handleTest(req(id, undefined, "GET", "&selected=1"), env, teacher));
const make = (n) => ({
  topic: "Oʻzbek tili",
  text: "Savol " + n,
  type: "single",
  options: ["A", "B"],
  correct: [1],
});
const save = (body, rid) =>
  createQuestion(newQuestionRequest(body, rid), env, teacher);
const modify = (q, body) => {
  const r = req(q.id, body, body ? "PUT" : "DELETE");
  r.headers.set("X-Question-Revision", q.revision);
  return (body ? createQuestion : deleteQuestion)(r, env, teacher);
};
async function bank(cursor) {
  const r = new Request(
    "https://quiz.invalid/?q=Sav&topic=" + encodeURIComponent("O'zbek tili"),
  );
  if (cursor) r.headers.set("X-Bank-Page", encodeURIComponent(cursor));
  return ok(await listQuestions(env, teacher, true, null, r));
}

for (const size of [1, 100])
  test(
    "bank to student analysis with " + size + " questions and a stale draft",
    async (t) => {
      const f = await setup(t, "instant", "best", "full");
      const { id } = await ok(await f.save("full"));
      const questionIds = [];
      for (let i = 1; i <= size; i++) {
        const rid = crypto.randomUUID();
        const row = await ok(await save(make(i), rid));
        if (i === 1)
          assert.equal((await ok(await save(make(i), rid))).id, row.id);
        questionIds.push(row.id);
      }
      const pages = [];
      let cursor;
      do {
        const page = await bank(cursor);
        pages.push(...page.questions);
        cursor = page.next;
      } while (cursor);
      questionIds.sort();
      assert.deepEqual(
        pages.map((q) => q.id),
        questionIds,
      );
      const target = pages.at(-1);
      const versions = Object.fromEntries(pages.map((q) => [q.id, q.version]));
      const update = async () =>
        createTest(
          req(
            id,
            {
              ...(await ok(await f.draft(id))),
              questionIds,
              questionVersions: versions,
            },
            "PUT",
          ),
          env,
          teacher,
        );
      await ok(await update());

      // A technical migration must not force another approval or invalidate the edit token.
      const fields = f.db.get("questions/" + target.id).fields;
      delete fields.bankSearch;
      delete fields.copyExact;
      let after = "";
      do {
        const batch = await ok(
          await prepareSearch(
            req("", undefined, "POST", "&after=" + after),
            env,
            teacher,
          ),
        );
        after = batch.next;
      } while (after);
      assert.deepEqual((await ok(await update())).review, []);
      const edited = { ...make(size), text: "Savol qayta tekshirildi" };
      await ok(await modify(target, edited));
      assert.equal((await modify(target)).status, 409);
      assert.equal((await f.publish(id)).status, 409);
      assert.equal(f.db.get("testContent/" + id), undefined);
      const latest = (
        await ok(await listQuestions(env, teacher, true, target.id))
      ).questions[0];
      assert.notEqual(latest.version, target.version);
      versions[target.id] = latest.version;
      assert.deepEqual((await ok(await update())).review, []);
      if (size === 100) {
        // Remove one approved question in a different tab, then replace only that position.
        const removed = pages[50];
        await ok(await modify(removed));
        const changed = await openDraft(id);
        assert.deepEqual(changed.questionIds, questionIds);
        assert.equal(changed.selected.length, 99);
        assert.deepEqual((await ok(await update())).review, [51]);
        assert.equal((await f.publish(id)).status, 409);
        const replacement = await ok(await save(make(101)));
        const row = (
          await ok(await listQuestions(env, teacher, true, replacement.id))
        ).questions[0];
        questionIds[50] = row.id;
        delete versions[removed.id];
        versions[row.id] = row.version;
        assert.deepEqual((await ok(await update())).review, []);
        assert.deepEqual(
          (await openDraft(id)).selected.map((q) => q.id),
          questionIds,
        );
      }
      await ok(await f.publish(id));
      const frozen = structuredClone(f.db.get("testContent/" + id));
      f.at("10:15");
      const session = await ok(await f.start(id));
      assert.equal(session.questions.length, size);
      assert.equal(
        session.questions.find((q) => q.id === target.id).text,
        edited.text,
      );
      await ok(await modify(latest));
      if (size > 1)
        await ok(await modify(pages[0], { ...make(0), correct: [0] }));
      for (const questionId of questionIds) {
        await ok(
          await saveAnswer(
            req(
              id,
              { questionId, optionIds: ["b"] },
              "PUT",
              "",
              session.attemptId,
            ),
            env,
            "a",
          ),
        );
      }
      await ok(await f.finish(id));
      const result = async () => ok(await f.start(id, "a", "&result=1"));
      assert.equal((await result()).score, size);
      f.at("11:01");
      const review = await f.review(id);
      const key = await ok(
        await handleKey(req(id, undefined, "GET"), env, teacher),
      );
      const act = async (body) =>
        ok(await handleKey(req(id, body), env, teacher));
      const job = await act({
        action: "preview",
        revision: key.revision,
        questionId: target.id,
        correct: ["a"],
        reason: "Kalitni tekshirdik",
      });
      const advance = () => act({ action: "advance", jobId: job.id });
      const ready = await advance();
      await act({ action: "confirm", jobId: job.id, revision: ready.revision });
      await advance();
      assert.equal((await result()).score, size);
      assert.equal((await advance()).phase, "done");
      assert.equal((await result()).score, size - 1);
      const history = async (query) =>
        ok(
          await attemptHistory(
            req(id, undefined, "GET", query, session.attemptId),
            env,
            "student",
            "a",
          ),
        );
      const changes = await history(
        "&events=1&revision=" +
          encodeURIComponent((await history("")).revision),
      );
      assert.deepEqual(
        changes.items[0].changes.map((c) => [c.version, c.before, c.after]),
        [[2, size, size - 1]],
      );
      assert.equal(
        (await openAnalysis(req(id, review.analysis), env, teacher)).status,
        409,
      );
      await ok(
        await openAnalysis(
          req(id, (await f.review(id)).analysis),
          env,
          teacher,
        ),
      );
      const read = (v) =>
        studentAnalysis(
          req(id, undefined, "GET", "&version=" + v, session.attemptId),
          env,
          "a",
        );
      assert.equal((await read(1)).status, 412);
      const analysis = await ok(await read(2));
      assert.equal(analysis.questions.length, size);
      assert.deepEqual(
        analysis.questions
          .filter((q) => q.state === "wrong")
          .map((q) => q.text),
        [edited.text],
      );
      assert.equal(
        analysis.questions.filter((q) => q.state === "correct").length,
        size - 1,
      );
      assert.deepEqual(f.db.get("testContent/" + id), frozen);
      const copy = await ok(
        await save({ ...edited, options: ["B", "A"], correct: [0] }),
      );
      const q = (await ok(await listQuestions(env, teacher, true, copy.id)))
        .questions[0];
      assert.equal(q.usage.exposed, 1);
      assert.equal(q.usage.full, true);
    },
  );

for (const fault of [
  "missing type",
  "one answer in multiple choice",
  "unknown option",
  "duplicate option text",
  "invisible topic",
])
  test(
    fault + " stays repairable without being approved in a draft",
    async (t) => {
      const f = await setup(t, "instant", "best", "full");
      const { id } = await ok(await f.save("full"));
      const draft = await ok(await f.draft(id));
      const qid = draft.questionIds[0];
      const question = f.db.get("questions/" + qid).fields;
      const key = f.db.get("answerKeys/" + qid).fields;
      if (fault === "missing type") delete question.type;
      if (fault === "one answer in multiple choice")
        question.type.stringValue = "multiple";
      if (fault === "unknown option")
        key.correct.arrayValue.values[0].stringValue = "z";
      if (fault === "duplicate option text")
        question.options.arrayValue.values[1].mapValue.fields.text.stringValue =
          "A";
      if (fault === "invisible topic") question.topic.stringValue = "\u200b";
      const data = await ok(
        await listQuestions(
          env,
          teacher,
          true,
          null,
          req("", undefined, "GET"),
        ),
      );
      const row = data.questions[0];
      const result = await ok(
        await createTest(req(id, draft, "PUT"), env, teacher),
      );
      assert.equal((await f.publish(id)).status, 409);
      assert.deepEqual(result.review, [1]);
      assert.ok(row.issue);
      assert.equal((await openDraft(id)).selected[0].issue, row.issue);
      await ok(await modify(row, make(1)));
      const repaired = (await bank()).questions[0];
      assert.equal(repaired.issue, undefined);
      assert.equal((await f.publish(id)).status, 409);
      const fresh = await ok(await f.draft(id));
      fresh.questionVersions[qid] = repaired.version;
      assert.deepEqual(
        (await ok(await createTest(req(id, fresh, "PUT"), env, teacher)))
          .review,
        [],
      );
      await ok(await f.publish(id));
    },
  );
