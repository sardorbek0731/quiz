import test from "node:test";
import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";
import { ok, req, newQuestionRequest } from "./quiz.mjs";
const { searchFields, prepareSearch } = await import("../worker/bankSearch.ts");
const { listQuestions, createQuestion, deleteQuestion, questionHistory } =
  await import("../worker/questions.ts");
const str = (stringValue) => ({ stringValue });
const id = (i) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
const request = (params = {}, cursor, selected = []) => {
  const r = new Request(
    "https://quiz.test/api/teacher/questions?" + new URLSearchParams(params),
  );
  if (cursor) r.headers.set("X-Bank-Page", encodeURIComponent(cursor));
  if (selected.length) r.headers.set("X-Bank-Selected", selected.join(","));
  return r;
};
const page = (params, cursor, selected, owner = "owner") =>
  listQuestions(env, owner, true, null, request(params, cursor, selected));
function seed(
  db,
  i,
  {
    owner = "owner",
    topic = "Algebra",
    text = "Savol " + i,
    type = "single",
    legacy = false,
  } = {},
) {
  db.put("questions/" + id(i), {
    teacherId: str(owner),
    topic: str(topic),
    text: str(text),
    type: str(type),
    options: {
      arrayValue: {
        values: ["A", "B"].map((v, j) => ({
          mapValue: { fields: { id: str(j ? "b" : "a"), text: str(v) } },
        })),
      },
    },
    ...(!legacy && searchFields(owner, topic, text, type)),
  });
  db.put("answerKeys/" + id(i), {
    teacherId: str(owner),
    correct: { arrayValue: { values: [str("a")] } },
  });
}
for (const size of [1000, 10000])
  test(
    "bank reads only a page and its keys for " + size + " questions",
    async (t) => {
      const db = mockFirestore(t);
      for (let i = 1; i <= size; i++)
        seed(db, i, {
          text: i === size ? "O‘zbekiston mustaqilligi" : "Savol",
        });
      const send = globalThis.fetch;
      let reads = 0,
        keys = 0;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body);
        const r = await send(url, init);
        if (body.structuredQuery?.from[0].collectionId === "questions")
          reads += (await r.clone().json()).filter(
            (row) => row.document,
          ).length;
        keys +=
          body.documents?.filter((p) => p.includes("/answerKeys/")).length ?? 0;
        return r;
      });
      const first = await ok(await page());
      assert.equal(first.questions.length, 15);
      assert.equal(first.needsSearchIndex, false);
      assert.equal(reads, 16);
      assert.equal(keys, 15);
      const last = await ok(
        await page({ q: "MuStAqi o'zB", topic: "  ALGEBRA ", type: "single" }),
      );
      assert.deepEqual(
        last.questions.map((q) => q.id),
        [id(size)],
      );
      assert.equal(reads, 17);
      assert.equal(keys, 16);
    },
  );
test("paging binds filters, owner and snapshot while retaining selected rows", async (t) => {
  const db = mockFirestore(t);
  for (let i = 1; i <= 43; i++) seed(db, i);
  seed(db, 44, { owner: "other" });
  const first = await ok(await page({ q: "sav" }));
  db.snapshot(JSON.parse(first.next.slice(45)).readTime);
  seed(db, 0);
  const second = await ok(
    await page({ q: "SAV" }, first.next, [id(1), id(21), id(44)]),
  );
  assert.equal(second.questions[0].id, id(16));
  assert.deepEqual(
    second.pinned.map((q) => q.id),
    [id(1)],
  );
  const last = await ok(await page({ q: "sav" }, second.next));
  assert.equal(last.questions.length, 13);
  assert.equal(last.next, null);
  assert.equal(
    new Set(
      [...first.questions, ...second.questions, ...last.questions].map(
        (q) => q.id,
      ),
    ).size,
    43,
  );
  for (const r of [
    await page({ q: "other" }, first.next),
    await page({ q: "sav" }, first.next + "x"),
    await page({ q: "sav" }, first.next, [], "other"),
  ])
    assert.equal(r.status, 412);
  assert.equal((await page({ type: "unknown" })).status, 400);
  assert.equal(
    (
      await page(
        {},
        null,
        Array.from({ length: 101 }, (_, i) => id(i)),
      )
    ).status,
    400,
  );
});
test("legacy search continues after an empty range and preserves versions through repair, edit and deletion", async (t) => {
  const db = mockFirestore(t);
  for (let i = 1; i <= 65; i++)
    seed(db, i, { legacy: true, topic: i === 65 ? "Oʻzbek   tili" : "T" });
  const filter = { topic: "o'ZBEK tili" };
  const first = await ok(await page(filter));
  assert.equal(first.needsSearchIndex, true);
  assert.equal(first.questions.length, 0);
  assert.ok(first.next);
  const before = (await ok(await page(filter, first.next))).questions[0];
  const step = await ok(await prepareSearch(request(), env, "owner"));
  assert.equal(step.prepared, 50);
  assert.equal(
    (await ok(await prepareSearch(request({ after: step.next }), env, "owner")))
      .prepared,
    15,
  );
  const bank = await ok(await page(filter));
  assert.equal(bank.needsSearchIndex, false);
  assert.equal(bank.questions[0].version, before.version);
  assert.equal(
    (await ok(await prepareSearch(request(), env, "owner"))).prepared,
    0,
  );
  const history = request({ history: before.id });
  history.headers.set("X-Question-Revision", before.version);
  history.headers.set("X-Usage-Snapshot", encodeURIComponent(bank.snapshot));
  assert.equal((await questionHistory(history, env, "owner")).status, 200);
  const edit = req(
    before.id,
    {
      topic: "New",
      text: "Other",
      type: "single",
      options: ["A", "B"],
      correct: [0],
    },
    "PUT",
  );
  edit.headers.set("X-Question-Revision", before.revision);
  await ok(await createQuestion(edit, env, "owner"));
  const changed = (await ok(await page({ q: "oth" }))).questions[0];
  assert.notEqual(changed.version, before.version);
  assert.equal((await ok(await page(filter))).questions.length, 0);
  const del = req(changed.id, undefined, "DELETE");
  del.headers.set("X-Question-Revision", changed.revision);
  await ok(await deleteQuestion(del, env, "owner"));
  assert.equal((await ok(await page({ q: "oth" }))).questions.length, 0);
});

test("100 selected rows retain versions even when a different topic is shown", async (t) => {
  const db = mockFirestore(t);
  for (let i = 1; i <= 115; i++) seed(db, i, { topic: i <= 100 ? "A" : "B" });
  const ids = Array.from({ length: 100 }, (_, i) => id(100 - i));
  const result = await ok(await page({ topic: "b" }, null, ids));
  assert.equal(result.questions.length, 15);
  assert.deepEqual(
    result.pinned.map((q) => q.id),
    ids,
  );
  assert.ok(result.pinned.every((q) => q.version && q.correct.length === 1));
  const missing = id(23);
  db.put("questions/" + missing, { removedBy: str("owner") });
  const next = await ok(await page({ topic: "b" }, null, ids));
  assert.deepEqual(
    next.pinned.map((q) => q.id),
    ids.filter((i) => i !== missing),
  );
});

test("an old off-page copy must be indexed before a new save and then requires review", async (t) => {
  const db = mockFirestore(t);
  for (let i = 1; i <= 23; i++) seed(db, i, { legacy: true });
  const draft = {
    text: "Ｓavol 23",
    topic: "Other",
    type: "single",
    options: ["B", "A"],
    correct: [1],
  };
  const save = () => createQuestion(newQuestionRequest(draft), env, "owner");
  const pending = await save();
  assert.equal(pending.status, 409);
  assert.equal((await pending.json()).code, "BANK_INDEX");
  await ok(await prepareSearch(request(), env, "owner"));
  const warning = await save();
  assert.equal(warning.status, 409);
  assert.equal((await warning.json()).code, "BANK_COPY");
});

test("index preparation cannot overwrite a concurrent edit", async (t) => {
  const db = mockFirestore(t);
  seed(db, 1, { legacy: true });
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) seed(db, 1, { text: "Changed" });
    return send(url, init);
  });
  assert.equal((await prepareSearch(request(), env, "owner")).status, 503);
  const bank = await ok(await page({ q: "chang" }));
  assert.equal(bank.questions[0].text, "Changed");
});
