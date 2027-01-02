import test from "node:test";
import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";
import { req, ok, newQuestionRequest, saveReviewedQuestion } from "./quiz.mjs";
const { createQuestion, deleteQuestion, listQuestions } = await import(
  "../worker/questions.ts"
);

const body = {
  topic: "T",
  text: "Q",
  type: "multiple",
  options: ["A", "B", "C"],
  correct: [2, 0],
};
const bank = async (owner = "owner") => ok(await listQuestions(env, owner));
function save(key, fields = {}, owner = "owner") {
  const request = req("", { ...body, ...fields });
  if (key !== undefined) request.headers.set("X-Question-Request", key);
  return createQuestion(request, env, owner);
}

test("a copy needs consent bound to the request, content and current key", async (t) => {
  const db = mockFirestore(t);
  const first = await ok(
    await save(crypto.randomUUID(), { text: "O'zbekiston" }),
  );
  const key = crypto.randomUUID();
  const copy = {
    text: "Oʻzbekiston",
    topic: "New",
    options: ["C", "A", "B"],
    correct: [0, 1],
  };
  const warning = await save(key, copy);
  assert.equal(warning.status, 409);
  const data = await warning.json();
  assert.equal(data.code, "BANK_COPY");
  assert.equal(data.identical, true);
  assert.equal(data.sameAnswer, true);
  assert.equal(data.question.id, first.id);
  const accepted = { ...copy, copyConsent: data.token };
  assert.equal((await save(crypto.randomUUID(), accepted)).status, 409);
  assert.equal(
    (await save(key, { ...accepted, topic: "changed" })).status,
    409,
  );
  assert.equal((await bank()).length, 1);
  const path = "answerKeys/" + first.id;
  db.put(path, {
    ...db.get(path).fields,
    correct: {
      arrayValue: { values: [{ stringValue: "a" }, { stringValue: "b" }] },
    },
  });
  const next = await save(key, accepted);
  assert.equal(next.status, 409);
  const review = await next.json();
  assert.equal(review.sameAnswer, false);
  const created = await ok(
    await save(key, { ...copy, copyConsent: review.token }),
  );
  assert.notEqual(created.id, first.id);
  assert.equal((await ok(await save(key, copy))).id, created.id);
  assert.equal((await bank()).length, 2);
  assert.equal((await save(crypto.randomUUID(), copy, "other")).status, 201);
});

test("an edit excludes itself and cannot reuse consent after a concurrent edit", async (t) => {
  mockFirestore(t);
  const { id } = await ok(
    await save(crypto.randomUUID(), { text: "original" }),
  );
  const [before] = await bank();
  await ok(await save(crypto.randomUUID()));
  const edit = (fields) => {
    const r = req(id, { ...body, ...fields }, "PUT");
    r.headers.set("X-Question-Revision", before.revision);
    return createQuestion(r, env, "owner");
  };
  const attempt = await edit({});
  assert.equal(attempt.status, 409);
  const { token, question } = await attempt.json();
  assert.notEqual(question.id, id);
  await ok(await edit({ text: "original", topic: "updated" }));
  assert.equal((await edit({ copyConsent: token })).status, 409);
  assert.equal((await bank()).find((q) => q.id === id).topic, "updated");
});

test("a legacy candidate is verified by owner and content without rewriting draft revisions", async (t) => {
  const db = mockFirestore(t);
  const { id } = await ok(await save(crypto.randomUUID()));
  const old = db.get("questions/" + id);
  delete old.fields.copyExact;
  delete old.fields.copyStem;
  const before = structuredClone(old);
  const exact = await save(crypto.randomUUID());
  assert.equal(exact.status, 409);
  assert.equal((await exact.json()).identical, true);
  const warning = await save(crypto.randomUUID(), { text: "Ｑ", copyHint: id });
  assert.equal(warning.status, 409);
  assert.equal((await warning.json()).identical, true);
  assert.equal(
    (await save(crypto.randomUUID(), { text: "Other", copyHint: id })).status,
    201,
  );
  assert.deepEqual(old, before);
});

test("lookalike choices are rejected, emoji, notation and case stay distinct", async (t) => {
  mockFirestore(t);
  for (const pair of [
    ["Toshkent", "Toshkent\ufe0f"],
    ["G‘isht", "G'isht"],
    ["4", "4\ufe0f"],
    ["A", "A\u034f"],
  ]) {
    assert.equal(
      (await save(crypto.randomUUID(), { options: [...pair, "C"] })).status,
      400,
    );
  }
  for (const [i, pair] of [
    ["❤", "❤️"],
    ["x²", "x2"],
    ["X", "x"],
    ["1️⃣", "1"],
    ["漢", "漢\ufe00"],
  ].entries()) {
    await ok(
      await save(crypto.randomUUID(), {
        text: "Test " + i,
        options: [...pair, "C"],
      }),
    );
  }
});

test("a bank lookup failure cannot silently create a copy", async (t) => {
  mockFirestore(t);
  const send = globalThis.fetch;
  const mock = t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":runQuery") ? Response.json([]) : send(url, init),
  );
  assert.equal((await save(crypto.randomUUID())).status, 503);
  mock.mock.restore();
  assert.deepEqual(await bank(), []);
});

test("saving and refreshing one question does not scan the bank or expose another owner", async (t) => {
  const db = mockFirestore(t);
  const { id } = await ok(await save(crypto.randomUUID()));
  const { bankKeys } = await import("../worker/bankCopies.ts");
  for (let i = 1; i < 1000; i++) {
    const other = crypto.randomUUID();
    db.put("questions/" + other, {
      ...db.get("questions/" + id).fields,
      text: { stringValue: "Other " + i },
      ...(await bankKeys("owner", "Other " + i, body.options)),
    });
    db.put("answerKeys/" + other, db.get("answerKeys/" + id).fields);
  }
  const send = globalThis.fetch;
  const queries = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    const query = JSON.parse(init.body).structuredQuery;
    if (
      query &&
      ["questions", "answerKeys"].includes(query.from[0].collectionId)
    )
      queries.push(query);
    return send(url, init);
  });
  const result = await ok(await save(crypto.randomUUID(), { text: "Unique" }));
  assert.ok(queries.length > 0 && queries.length <= 3);
  for (const q of queries) assert.equal(q.limit, 2);
  const count = queries.length;
  const saved = await ok(await listQuestions(env, "owner", true, result.id));
  assert.deepEqual(
    saved.questions.map((q) => q.id),
    [result.id],
  );
  assert.ok(saved.snapshot);
  assert.equal(
    (await listQuestions(env, "other", true, result.id)).status,
    404,
  );
  assert.equal(queries.length, count);
  const match = await save(crypto.randomUUID(), { text: "OTHER 999?" });
  assert.equal(match.status, 409);
  const warning = await match.json();
  assert.equal(warning.identical, false);
  assert.equal(warning.question.text, "Other 999");
});

test("consent cannot create an orphan copy after the reviewed question is deleted", async (t) => {
  mockFirestore(t);
  const { id } = await ok(await save(crypto.randomUUID()));
  const key = crypto.randomUUID();
  const { token } = await (await save(key)).json();
  assert.ok(token);
  const remove = req(id, undefined, "DELETE");
  remove.headers.set("X-Question-Revision", (await bank())[0].revision);
  await ok(await deleteQuestion(remove, env, "owner"));
  const result = await save(key, { copyConsent: token });
  assert.equal(result.status, 409);
  assert.equal((await result.json()).code, "COPY_CHANGED");
  assert.deepEqual(await bank(), []);
});

test("a lost reply and overlapping retries leave one unchanged question and key", async (t) => {
  const db = mockFirestore(t);
  // A retry issued after a deployment must still resolve the original path.
  const key = "5bb45a0d-0680-42af-b834-113ce35937f0";
  await save(key);
  const before = await bank();
  assert.equal(before[0].id, "3916dfb6-f390-8fcb-abc0-6451999f8212");
  const results = await Promise.all([
    save(key),
    save(key, { text: " Q ", correct: [0, 2] }),
  ]);
  assert.deepEqual(await bank(), before);
  assert.equal(before.length, 1);
  for (const response of results) {
    assert.equal(response.status, 200);
    assert.equal((await ok(response)).id, before[0].id);
  }
  assert.ok(db.get("answerKeys/" + before[0].id));
});

test("concurrent first saves agree on one ID, fresh requests and other owners remain independent", async (t) => {
  mockFirestore(t);
  const key = crypto.randomUUID();
  const results = await Promise.all(Array.from({ length: 6 }, () => save(key)));
  assert.deepEqual(
    results.map((r) => r.status).sort(),
    [200, 200, 200, 200, 200, 201],
  );
  const ids = await Promise.all(results.map(async (r) => (await ok(r)).id));
  assert.equal(new Set(ids).size, 1);
  assert.notEqual((await ok(await save(key, {}, "other"))).id, ids[0]);
  assert.notEqual(
    (
      await ok(
        await saveReviewedQuestion(newQuestionRequest(body), env, "owner"),
      )
    ).id,
    ids[0],
  );
  assert.equal((await bank()).length, 2);
  assert.equal((await bank("other")).length, 1);
});

test("create and edit reject invisible or overlong content without changing the saved pair", async (t) => {
  mockFirestore(t);
  await ok(await save(crypto.randomUUID()));
  const before = await bank();
  const edit = (fields) => {
    const request = req(before[0].id, { ...body, ...fields }, "PUT");
    request.headers.set("X-Question-Revision", before[0].revision);
    return createQuestion(request, env, "owner");
  };
  for (const [field, max] of [
    ["topic", 60],
    ["text", 1000],
    ["options", 300],
  ]) {
    for (const value of [
      "\u200b",
      "\u2800",
      "\u0301\u2060",
      "\u0000",
      "x".repeat(max + 1),
    ]) {
      const patch = {
        [field]: field === "options" ? ["A", value, "C"] : value,
      };
      assert.equal((await save(crypto.randomUUID(), patch)).status, 400, field);
      assert.equal((await edit(patch)).status, 400, field);
    }
  }
  assert.deepEqual(await bank(), before);
  const valid = {
    topic: "O‘zbek tili".padEnd(60, "а"),
    text: "می‌روم".padEnd(1000, "字"),
    options: ["👩‍🏫", "A\u0301", "x".repeat(300)],
  };
  await ok(await edit(valid));
  await ok(
    await saveReviewedQuestion(
      newQuestionRequest({ ...body, ...valid }),
      env,
      "owner",
    ),
  );
  const items = await bank();
  assert.equal(items.length, 2);
  for (const q of items) {
    assert.equal(q.topic, valid.topic);
    assert.equal(q.text, valid.text);
    assert.deepEqual(
      q.options.map((o) => o.text),
      valid.options,
    );
  }
});

test("a missing or malformed request ID never creates a question", async (t) => {
  mockFirestore(t);
  for (const key of [undefined, "", "abc", "-".repeat(36)])
    assert.equal((await save(key)).status, 400);
  assert.deepEqual(await bank(), []);
});

test("multiple keys require two answers and explicit all-answer consent on create and edit", async (t) => {
  mockFirestore(t);
  const key = crypto.randomUUID();
  for (const correct of [[0], [1, 1], [0, 3], [0, "1"], [0, 1, 2]])
    assert.equal((await save(key, { correct })).status, 400);
  assert.deepEqual(await bank(), []);
  const all = { correct: [0, 1, 2], confirmAll: true };
  await ok(await save(key, all));
  const [q] = await bank();
  const edit = (fields) => {
    const r = req(q.id, { ...body, ...fields }, "PUT");
    r.headers.set("X-Question-Revision", q.revision);
    return createQuestion(r, env, "owner");
  };
  assert.equal((await edit({ correct: [1], confirmAll: true })).status, 400);
  assert.equal((await edit({ ...all, confirmAll: "true" })).status, 400);
  assert.deepEqual(await bank(), [q]);
  assert.equal((await ok(await save(key, { ...all }))).resumed, true);
  await ok(await edit({ ...all, text: "New" }));
});

test("different payloads racing on one request ID cannot mix a question and key", async (t) => {
  mockFirestore(t);
  const key = crypto.randomUUID();
  const responses = await Promise.all([
    save(key, { text: "First", correct: [0, 2] }),
    save(key, { text: "Second", correct: [1, 2] }),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  const questions = await bank();
  assert.equal(questions.length, 1);
  const first = responses[0].status === 201;
  assert.equal(questions[0].text, first ? "First" : "Second");
  assert.deepEqual(questions[0].correct, first ? ["a", "c"] : ["b", "c"]);
});

test("a changed payload, later edit or deletion cannot be undone by an old create", async (t) => {
  mockFirestore(t);
  const key = crypto.randomUUID();
  const { id } = await ok(await save(key));
  const original = await bank();
  for (const change of [
    { topic: "New" },
    { text: "Q2" },
    { options: ["B", "A", "C"] },
    { correct: [1, 2] },
    { type: "single", correct: [0] },
  ])
    assert.equal((await save(key, change)).status, 409);
  assert.deepEqual(await bank(), original);
  const edit = req(id, { ...body, correct: [1, 2] }, "PUT");
  edit.headers.set("X-Question-Revision", original[0].revision);
  await ok(await createQuestion(edit, env, "owner"));
  const edited = await bank();
  assert.equal((await save(key)).status, 409);
  assert.deepEqual(await bank(), edited);
  const remove = req(id, undefined, "DELETE");
  remove.headers.set("X-Question-Revision", edited[0].revision);
  await ok(await deleteQuestion(remove, env, "owner"));
  assert.equal((await save(key)).status, 409);
  assert.deepEqual(await bank(), []);
});

test("a lost Firestore commit reply is verified, incomplete reads stay unconfirmed", async (t) => {
  mockFirestore(t);
  const key = crypto.randomUUID();
  const send = globalThis.fetch;
  let incomplete = false;
  const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (url.endsWith(":commit")) throw Error("reply lost");
    if (incomplete && url.endsWith(":batchGet"))
      return Response.json((await response.json()).slice(0, 1));
    return response;
  });
  const { id } = await ok(await save(key));
  incomplete = true;
  assert.equal((await save(key)).status, 503);
  mock.mock.restore();
  assert.equal((await ok(await save(key))).id, id);
  assert.equal((await bank()).length, 1);
});

test("failure before commit can safely be retried", async (t) => {
  mockFirestore(t);
  const key = crypto.randomUUID();
  const send = globalThis.fetch;
  const mock = t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":commit")
      ? Response.json({}, { status: 503 })
      : send(url, init),
  );
  assert.equal((await save(key)).status, 503);
  mock.mock.restore();
  assert.deepEqual(await bank(), []);
  assert.equal((await save(key)).status, 201);
});

test("reload reuses only the teacher's pending ID and a late reply cannot clear a new save", async (t) => {
  mockFirestore(t);
  const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const storage = new Map();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "sessionStorage", old);
    else delete globalThis.sessionStorage;
  });
  const tab = await import("../src/shared/creationRequest.ts");
  const first = tab.creationRequest("question:Owner", true);
  await save(first.requestId);
  assert.deepEqual([...storage.values()], [first.requestId]);
  const reload = await import("../src/shared/creationRequest.ts?question");
  const retry = reload.creationRequest("question:Owner", true);
  assert.notEqual(
    reload.creationRequest("question:owner", true).requestId,
    first.requestId,
  );
  assert.equal(retry.requestId, first.requestId);
  assert.equal((await save(retry.requestId)).status, 200);
  retry.finish();
  const next = reload.creationRequest("question:Owner", true);
  first.finish();
  retry.finish();
  assert.notEqual(next.requestId, retry.requestId);
  assert.equal(storage.get("quiz:create:question:Owner"), next.requestId);
  assert.equal(
    reload.creationRequest("question:Owner", true).requestId,
    next.requestId,
  );
  assert.equal(
    (
      await saveReviewedQuestion(
        newQuestionRequest(body, next.requestId),
        env,
        "owner",
      )
    ).status,
    201,
  );
  assert.equal((await bank()).length, 2);
});

test("a partial pair or mismatched owner cannot confirm a save or rewrite a document", async (t) => {
  const db = mockFirestore(t);
  const key = crypto.randomUUID();
  const { id } = await ok(await save(key));
  const path = "answerKeys/" + id;
  const original = db.get(path).fields;
  db.put(path, { ...original, teacherId: { stringValue: "other" } });
  assert.equal((await save(key)).status, 503);
  assert.equal(db.get(path).fields.teacherId.stringValue, "other");
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (!url.endsWith(":batchGet")) return response;
    return Response.json(
      (await response.json()).map((row) =>
        row.found?.name.endsWith(path) ? { missing: row.found.name } : row,
      ),
    );
  });
  assert.equal((await save(key)).status, 503);
});
