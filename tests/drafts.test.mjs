import test from "node:test";
import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";
import {
  newDraftRequest,
  newQuestionRequest,
  publishReviewed,
  reviewedRequest,
  transferAttempt,
} from "./quiz.mjs";

const { createTest, handleTest, listTests } = await import(
  "../worker/tests.ts"
);
const { createQuestion, deleteQuestion, checkQuestionDeletion, listQuestions } =
  await import("../worker/questions.ts");
const { listStudentTests } = await import("../worker/studentTests.ts");
const { startAttempt, saveAnswer, finishAttempt } = await import(
  "../worker/attempts.ts"
);

const teacher = "teacher1";
const student = "student1";
const groupId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const str = (stringValue) => ({ stringValue });
const request = (method, id, body, revision) =>
  new Request("https://quiz.invalid/?id=" + id, {
    method,
    headers: revision ? { "X-Question-Revision": revision } : {},
    body: JSON.stringify(body),
  });
const save = (body, id) =>
  createTest(
    id ? request("PUT", id, body) : newDraftRequest(body),
    env,
    teacher,
  );
const draft = (id) => handleTest(request("GET", id), env, teacher);
const openForm = (id, owner = teacher) =>
  handleTest(request("GET", id + "&selected=1"), env, owner);
const publish = async (id) =>
  publishReviewed(id, (await ok(await draft(id))).revision, teacher);

async function ok(response) {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

async function versions() {
  const bank = await ok(await listQuestions(env, teacher));
  return Object.fromEntries(bank.map((q) => [q.id, q.version]));
}

async function setup(t) {
  const db = mockFirestore(t);
  db.put("groups/" + groupId, { teacherId: str(teacher), name: str("Guruh") });
  db.put("groups/" + groupId + "/members/" + student, {
    status: str("approved"),
  });
  db.put("users/" + student, {
    groupIds: { arrayValue: { values: [str(groupId)] } },
  });
  const questionIds = [];
  for (const text of ["Birinchi", "Ikkinchi"]) {
    const question = {
      topic: "Algebra",
      text,
      type: "single",
      options: ["A", "B"],
      correct: [1],
    };
    const { id } = await ok(
      await createQuestion(newQuestionRequest(question), env, teacher),
    );
    questionIds.push(id);
  }
  const body = {
    title: "Nazorat",
    groupId,
    duration: 30,
    questionIds,
    questionVersions: await versions(),
    opensAt: new Date(Date.now() - 60000).toISOString(),
    closesAt: new Date(Date.now() + 3600000).toISOString(),
    results: "afterClose",
    shuffle: false,
  };
  return { db, body };
}

const edit = (id, revision, text = "Updated", owner = teacher) =>
  createQuestion(
    request(
      "PUT",
      id,
      {
        text,
        topic: "Algebra",
        type: "single",
        options: ["A", "B"],
        correct: [0],
      },
      revision,
    ),
    env,
    owner,
  );
const remove = (id, revision, owner = teacher) =>
  deleteQuestion(request("DELETE", id, undefined, revision), env, owner);

test("parallel deletes and a lost reply confirm one tombstone without another write", async (t) => {
  const { db, body } = await setup(t);
  const [id] = body.questionIds,
    revision = body.questionVersions[id];
  const check = () =>
    checkQuestionDeletion(
      request("GET", id, undefined, revision),
      env,
      teacher,
    );
  assert.equal((await ok(await check())).ok, false);
  const results = await Promise.all(
    [remove(id, revision), remove(id, revision)].map(async (r) => ok(await r)),
  );
  assert.equal(results.filter((r) => r.resumed).length, 1);
  const marker = structuredClone(db.get("questions/" + id));
  assert.deepEqual(marker.fields, { removedBy: str(teacher) });
  assert.equal(db.get("answerKeys/" + id), undefined);
  assert.deepEqual(await ok(await check()), { ok: true, id, resumed: true });
  assert.equal((await ok(await remove(id, revision))).resumed, true);
  assert.equal((await remove(id, revision, "other")).status, 404);
  assert.deepEqual(db.get("questions/" + id), marker);
  assert.equal((await remove(crypto.randomUUID(), revision)).status, 404);
  db.put("answerKeys/" + id, { teacherId: str(teacher) });
  assert.equal((await check()).status, 503);
  assert.equal((await remove(id, revision)).status, 503);
});

for (const lost of ["before", "after"]) {
  test(
    "lost delete response " +
      lost +
      " commit is checked without a second commit",
    async (t) => {
      const { db, body } = await setup(t);
      const [id] = body.questionIds;
      const send = globalThis.fetch;
      let writes = 0;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!url.endsWith(":commit")) return send(url, init);
        writes++;
        if (lost === "after") await send(url, init);
        throw Error("offline");
      });
      const response = await remove(id, body.questionVersions[id]);
      assert.equal(response.status, lost === "after" ? 200 : 503);
      assert.equal(writes, 1);
      assert.equal(
        !!db.get("questions/" + id).fields.removedBy,
        lost === "after",
      );
      assert.equal(!!db.get("answerKeys/" + id), lost === "before");
    },
  );
}

for (const fault of [
  "partial",
  "duplicate",
  "question time",
  "key time",
  "foreign key",
  "owner missing",
]) {
  test(
    "deletion blocks " + fault + " without changing either document",
    async (t) => {
      const { db, body } = await setup(t);
      const [id] = body.questionIds;
      const send = globalThis.fetch;
      let writes = 0;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (url.endsWith(":commit")) writes++;
        const response = await send(url, init);
        if (!url.endsWith(":batchGet")) return response;
        const rows = await response.json();
        const question = rows.find((r) =>
          r.found.name.includes("/questions/"),
        ).found;
        const key = rows.find((r) =>
          r.found.name.includes("/answerKeys/"),
        ).found;
        if (fault === "partial")
          rows.splice(
            rows.findIndex((r) => r.found === question),
            1,
          );
        if (fault === "duplicate") rows.push(rows[0]);
        if (fault === "question time") delete question.updateTime;
        if (fault === "key time") key.updateTime = "invalid";
        if (fault === "foreign key") key.fields.teacherId = str("other");
        if (fault === "owner missing") delete question.fields.teacherId;
        return Response.json(rows);
      });
      assert.equal(
        (await remove(id, body.questionVersions[id])).status,
        fault === "foreign key" ? 404 : 503,
      );
      assert.equal(writes, 0);
      assert.equal(
        db.get("questions/" + id).fields.text.stringValue,
        "Birinchi",
      );
      assert.ok(db.get("answerKeys/" + id));
    },
  );
}

test("old tabs cannot overwrite or delete a saved question, or recreate a deleted one", async (t) => {
  const { body } = await setup(t);
  const [id] = body.questionIds;
  const before = body.questionVersions[id];
  await ok(await edit(id, before));
  for (const revision of [before, undefined]) {
    assert.equal((await edit(id, revision, "Stale")).status, 409);
    assert.equal((await remove(id, revision)).status, 409);
  }
  const current = (await ok(await listQuestions(env, teacher))).find(
    (q) => q.id === id,
  );
  assert.equal(current.text, "Updated");
  assert.deepEqual(current.correct, ["a"]);
  assert.notEqual(current.revision, before);
  assert.equal(
    (await edit(id, current.revision, "Other", "other")).status,
    404,
  );
  assert.equal((await remove(id, current.revision, "other")).status, 404);
  await ok(await remove(id, current.revision));
  assert.equal((await edit(id, current.revision)).status, 404);
  assert.equal((await versions())[id], undefined);
});

test("lost edit reply can be checked without writing, even after another edit", async (t) => {
  const { body } = await setup(t);
  const [id] = body.questionIds,
    before = body.questionVersions[id];
  const send = globalThis.fetch;
  let commits = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const result = await send(url, init);
    if (url.endsWith(":commit") && ++commits === 1) throw Error("lost");
    return result;
  });
  const check = () => {
    const req = request(
      "PUT",
      id,
      {
        topic: "Algebra",
        text: "Updated",
        type: "single",
        options: ["A", "B"],
        correct: [0],
      },
      before,
    );
    req.headers.set("X-Check-Only", "1");
    return createQuestion(req, env, teacher);
  };
  assert.equal((await check()).status, 503);
  assert.equal(commits, 0);
  assert.equal((await edit(id, before)).status, 503);
  assert.equal((await ok(await check())).resumed, true);
  assert.equal((await ok(await edit(id, before))).resumed, true);
  assert.equal(commits, 1);
  await ok(await edit(id, (await versions())[id], "Later"));
  assert.equal((await check()).status, 409);
  assert.equal(commits, 2);
});

test("a no-op preserves draft approval and each edit changes only the affected document", async (t) => {
  const { body } = await setup(t);
  const [id] = body.questionIds;
  const before = body.questionVersions[id];
  const { id: testId } = await ok(await save(body));
  const put = (revision, text, correct) =>
    createQuestion(
      request(
        "PUT",
        id,
        {
          topic: "Algebra",
          type: "single",
          text,
          options: ["A", "B"],
          correct,
        },
        revision,
      ),
      env,
      teacher,
    );
  assert.equal((await ok(await put(before, " Birinchi ", [1]))).resumed, true);
  assert.equal((await versions())[id], before);
  await ok(await put(before, "Birinchi", [0]));
  const keyOnly = (await versions())[id];
  assert.equal(keyOnly.split("|")[0], before.split("|")[0]);
  assert.notEqual(keyOnly, before);
  assert.equal((await publish(testId)).status, 409);
  await ok(await edit(id, keyOnly));
  const textOnly = (await versions())[id];
  assert.equal(textOnly.split("|")[1], keyOnly.split("|")[1]);
  assert.notEqual(textOnly, keyOnly);
  assert.equal((await publish(testId)).status, 409);
});

test("reordered correct selections do not invalidate a multiple choice question", async (t) => {
  await setup(t);
  const data = {
    topic: "Numbers",
    text: "Even",
    type: "multiple",
    options: ["2", "4", "5"],
    correct: [0, 1],
  };
  const { id } = await ok(
    await createQuestion(newQuestionRequest(data), env, teacher),
  );
  const before = (await versions())[id];
  const result = await ok(
    await createQuestion(
      request("PUT", id, { ...data, correct: [1, 0] }, before),
      env,
      teacher,
    ),
  );
  assert.equal(result.resumed, true);
  assert.equal((await versions())[id], before);
});

for (const fault of [
  "partial",
  "question time",
  "key time",
  "duplicate",
  "transaction",
]) {
  test("edit refuses an incomplete read: " + fault, async (t) => {
    const { body } = await setup(t);
    const [id] = body.questionIds;
    const send = globalThis.fetch;
    let commits = 0;
    t.mock.method(globalThis, "fetch", async (url, init) => {
      if (url.endsWith(":commit")) commits++;
      const response = await send(url, init);
      if (!url.endsWith(":batchGet")) return response;
      const rows = await response.json();
      if (fault === "partial") rows.pop();
      else if (fault === "duplicate") rows.push(rows[1]);
      else if (fault === "transaction") rows.shift();
      else
        delete rows.find((r) =>
          r.found?.name.includes(
            fault === "key time" ? "/answerKeys/" : "/questions/",
          ),
        ).found.updateTime;
      return Response.json(rows);
    });
    assert.equal((await edit(id, body.questionVersions[id])).status, 503);
    assert.equal(commits, 0);
  });
}

for (const method of ["PUT", "DELETE"]) {
  for (const target of ["answerKeys", "questions"]) {
    test(
      method +
        " cannot race a change to " +
        target +
        " between reading and committing",
      async (t) => {
        const { db, body } = await setup(t);
        const [id] = body.questionIds;
        const path = target + "/" + id;
        const changed = {
          ...db.get(path).fields,
          ...(target === "questions"
            ? { text: str("Newer") }
            : { correct: { arrayValue: { values: [str("a")] } } }),
        };
        const send = globalThis.fetch;
        let raced = false;
        t.mock.method(globalThis, "fetch", async (url, init) => {
          if (!raced && url.endsWith(":commit")) {
            raced = true;
            db.put(path, changed);
          }
          return send(url, init);
        });
        const action = method === "PUT" ? edit : remove;
        const before = body.questionVersions[id];
        assert.equal((await action(id, before)).status, 409);
        assert.ok(raced);
        const after = (await versions())[id];
        assert.notEqual(before, after);
        assert.equal((await action(id, before)).status, 409);
        assert.deepEqual(db.get(path).fields, changed);
        assert.equal(
          db.get("questions/" + id).fields.text.stringValue,
          target === "questions" ? "Newer" : "Birinchi",
        );
        assert.equal(
          db.get("answerKeys/" + id).fields.correct.arrayValue.values[0]
            .stringValue,
          target === "answerKeys" ? "a" : "b",
        );
      },
    );
  }
}

test("a missing key can be repaired only from a fresh bank view", async (t) => {
  const { db, body } = await setup(t);
  const id = crypto.randomUUID();
  db.put("questions/" + id, db.get("questions/" + body.questionIds[0]).fields);
  const row = (await ok(await listQuestions(env, teacher))).find(
    (q) => q.id === id,
  );
  assert.equal(row.version, null);
  assert.ok(row.revision);
  assert.equal((await edit(id, undefined)).status, 409);
  await ok(await edit(id, row.revision));
  assert.ok((await versions())[id]);
  assert.equal((await remove(id, row.revision)).status, 409);
});

test("duplicate options are rejected before creating a question or replacing its key", async (t) => {
  const { db, body } = await setup(t);
  const id = body.questionIds[0];
  const before = await versions();
  for (const [method, type, options] of [
    ["POST", "single", ["4", "4"]],
    ["PUT", "multiple", ["A", "4  kg", "B", " 4\u00a0kg "]],
    ["POST", "single", ["café", "cafe\u0301"]],
    ["PUT", "single", ["4", "4\u200b"]],
  ]) {
    const response = await createQuestion(
      request(method, id, {
        topic: "T",
        text: "Q",
        type,
        options,
        correct: [0],
      }),
      env,
      teacher,
    );
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /bir xil/);
  }
  assert.deepEqual(await versions(), before);
  assert.equal(
    db.get("answerKeys/" + id).fields.correct.arrayValue.values[0].stringValue,
    "b",
  );
  await ok(
    await createQuestion(
      newQuestionRequest({
        topic: "T",
        text: "Symbols",
        type: "multiple",
        options: ["a", "A", "x²", "x2"],
        correct: [0, 2],
      }),
      env,
      teacher,
    ),
  );
});

test("a legacy duplicate blocks publication until the repaired question is reviewed", async (t) => {
  const { db, body } = await setup(t);
  const q = body.questionIds[1];
  const values = db.get("questions/" + q).fields.options.arrayValue.values;
  values[1].mapValue.fields.text = str(" A ");
  const { id } = await ok(await save(body));
  const blocked = await publish(id);
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /2-savol.*bir xil/);
  assert.equal(db.get("tests/" + id).fields.status.stringValue, "draft");
  assert.equal(db.get("testKeys/" + id), undefined);
  assert.equal(db.get("testContent/" + id), undefined);
  await ok(
    await createQuestion(
      request(
        "PUT",
        q,
        {
          topic: "Algebra",
          text: "Q",
          type: "single",
          options: ["A", "C"],
          correct: [1],
        },
        body.questionVersions[q],
      ),
      env,
      teacher,
    ),
  );
  assert.equal((await publish(id)).status, 409);
  const current = await ok(await draft(id));
  await ok(await save({ ...current, questionVersions: await versions() }, id));
  await ok(await publish(id));
});

test("invisible titles cannot create or replace a draft, legacy titles remain repairable", async (t) => {
  const db = mockFirestore(t);
  const title = "Matematika · 👩‍🏫 · س\u200cلام";
  const { id } = await ok(await save({ title }));
  const row = await ok(await draft(id));
  assert.equal(row.title, title);
  for (const bad of ["\u200b", "\u202e\u200d\ufe0f", "\u0301\u2800\u3164"]) {
    assert.equal((await save({ title: bad })).status, 400);
    assert.equal((await save({ ...row, title: bad }, id)).status, 400);
  }
  assert.deepEqual(await ok(await draft(id)), row);
  const path = "tests/" + id;
  db.put(path, { ...db.get(path).fields, title: str("\u200b") });
  const old = await ok(await draft(id));
  await ok(await save({ ...old, title }, id));
  assert.equal((await ok(await draft(id))).title, title);
});

test("a title alone survives listing and editing, but cannot be published", async (t) => {
  const db = mockFirestore(t);
  const { id } = await ok(await save({ title: " Algebra " }));
  const row = await ok(await draft(id));
  assert.equal(row.title, "Algebra");
  assert.equal(row.duration, null);
  assert.equal(row.groupId, "");
  assert.equal(row.opensAt, "");
  assert.deepEqual(row.questionIds, []);
  const [summary] = await ok(await listTests(env, teacher));
  assert.equal(summary.duration, null);
  assert.equal(summary.opensAt, "");
  const blocked = await publish(id);
  assert.equal(blocked.status, 400);
  const { error } = await blocked.json();
  for (const part of ["guruh", "davomiylik", "ochilish", "yopilish", "savol"]) {
    assert.ok(error.toLowerCase().includes(part), error);
  }
  assert.equal(db.get("tests/" + id).fields.status.stringValue, "draft");
  assert.equal(db.get("testContent/" + id), undefined);
  assert.equal(db.get("testKeys/" + id), undefined);
});

test("optional fields are validated when present", async (t) => {
  mockFirestore(t);
  for (const values of [
    { title: "  " },
    { title: "a".repeat(101) },
    { duration: 0 },
    { duration: false },
    { duration: 301 },
    { duration: 1.5 },
    { groupId: "invalid" },
    { opensAt: "bad" },
    { closesAt: "bad" },
    { opensAt: "123" },
    { closesAt: "2030-02-30T11:00:00Z" },
    { shuffleQuestions: 1 },
    { shuffleOptions: "false" },
    { opensAt: "2030-02-01T00:00:00Z", closesAt: "2030-01-01T00:00:00Z" },
    { results: "other" },
    { questionIds: ["wrong"] },
    { questionIds: Array.from({ length: 101 }, () => crypto.randomUUID()) },
  ]) {
    const response = await save({ title: "Test", ...values });
    assert.equal(response.status, 400, JSON.stringify(values));
  }
});

test("an incomplete draft stays private and can be completed, cleared and published", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(
    await save({ title: body.title, groupId, opensAt: body.opensAt }),
  );
  assert.deepEqual(await ok(await listStudentTests(env, student)), []);
  const { revision } = await ok(await draft(id));
  await ok(
    await save(
      { revision, title: body.title, duration: null, opensAt: "" },
      id,
    ),
  );
  const cleared = await ok(await draft(id));
  assert.equal(cleared.groupId, "");
  assert.equal(cleared.opensAt, "");
  await ok(await save({ ...body, revision: cleared.revision }, id));
  await ok(await publish(id));
  assert.equal(db.get("tests/" + id).fields.status.stringValue, "published");
  assert.equal(
    db.get("testContent/" + id).fields.questions.arrayValue.values.length,
    2,
  );
  assert.equal((await ok(await listStudentTests(env, student)))[0].id, id);
  assert.equal((await save(body, id)).status, 400);
});

test("draft validation keeps ownership and date restrictions", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  assert.equal(
    (await handleTest(request("GET", id), env, "other")).status,
    404,
  );
  db.put("groups/" + groupId, { teacherId: str("other") });
  assert.equal((await save(body)).status, 404);
  assert.equal((await publish(id)).status, 404);
  db.put("groups/" + groupId, { teacherId: str(teacher) });
  const expired = {
    ...body,
    opensAt: "2020-01-01T01:00:00Z",
    closesAt: "2020-01-01T02:00:00Z",
  };
  await ok(
    await save(
      { ...expired, revision: (await ok(await draft(id))).revision },
      id,
    ),
  );
  assert.equal((await publish(id)).status, 400);
});

test("question or key changes require explicit review, even after renaming", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  const [first, second] = body.questionIds;
  for (const [path, change] of [
    ["questions/" + first, { text: str("New text") }],
    [
      "answerKeys/" + second,
      { correct: { arrayValue: { values: [str("a")] } } },
    ],
  ]) {
    db.put(path, { ...db.get(path).fields, ...change });
    const before = await ok(await draft(id));
    await ok(await save({ ...before, title: "Renamed" }, id));
    const pending = await ok(await draft(id));
    assert.deepEqual(pending.questionVersions, before.questionVersions);
    assert.equal((await publish(id)).status, 409);
    assert.equal(db.get("testKeys/" + id), undefined);
    await ok(
      await save({ ...pending, questionVersions: await versions() }, id),
    );
  }
  await ok(await publish(id));
  db.put("questions/" + first, { text: str("Later edit") });
  const published = db.get("testContent/" + id).fields.questions.arrayValue
    .values;
  assert.equal(published[0].mapValue.fields.text.stringValue, "New text");
  assert.equal(
    db.get("testKeys/" + id).fields.answers.mapValue.fields[second].arrayValue
      .values[0].stringValue,
    "a",
  );
});

test("a key change during publication leaves the entire draft intact", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  const path = "answerKeys/" + body.questionIds[0];
  const before = await ok(await draft(id));
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(":commit") && JSON.parse(init.body).transaction) {
      db.put(path, {
        ...db.get(path).fields,
        correct: { arrayValue: { values: [str("a")] } },
      });
    }
    return send(url, init);
  });
  assert.equal((await publish(id)).status, 409);
  assert.deepEqual(await ok(await draft(id)), before);
  assert.equal(db.get("testContent/" + id), undefined);
  assert.equal(db.get("testKeys/" + id), undefined);
});

test("a missing key does not break the bank or allow publication", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  const [first] = body.questionIds;
  db.put("answerKeys/" + first, { teacherId: str(teacher) });
  const bank = await ok(await listQuestions(env, teacher));
  assert.equal(bank.length, 2);
  assert.deepEqual(bank.find((q) => q.id === first).correct, []);
  assert.equal((await publish(id)).status, 409);
  assert.equal(db.get("tests/" + id).fields.status.stringValue, "draft");
});

test("a stale list cannot publish or delete a newer revision", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  const [old] = await ok(await listTests(env, teacher));
  await ok(
    await save({ ...body, revision: old.revision, title: "New title" }, id),
  );
  for (const method of ["POST", "DELETE"]) {
    const req = request(method, id);
    req.headers.set("X-Draft-Revision", old.revision);
    assert.equal((await handleTest(req, env, teacher)).status, 409);
  }
  assert.equal(db.get("tests/" + id).fields.status.stringValue, "draft");
  assert.equal((await ok(await draft(id))).title, "New title");
});

test("a draft revision is required to update, delete or publish", async (t) => {
  const { body } = await setup(t);
  const { id } = await ok(await save(body));
  const before = await ok(await draft(id));
  for (const revision of [undefined, "", "old"]) {
    const update = await save({ ...body, revision, title: "Old tab" }, id);
    assert.equal(update.status, 409);
    assert.deepEqual((await update.json()).differences, ["test nomi"]);
    for (const method of ["DELETE", "POST"]) {
      const req = request(method, id);
      if (revision !== undefined) req.headers.set("X-Draft-Revision", revision);
      assert.equal((await handleTest(req, env, teacher)).status, 409);
    }
    assert.deepEqual(await ok(await draft(id)), before);
  }
});

test("a lost edit response can be distinguished from a conflicting draft without another write", async (t) => {
  const { body } = await setup(t);
  const { id } = await ok(await save(body));
  const local = { ...(await ok(await draft(id))), title: "Edited" };
  await ok(await save(local, id));
  const stored = await ok(await draft(id));
  const retry = await save(local, id);
  assert.equal(retry.status, 409);
  assert.deepEqual((await retry.json()).differences, []);
  const changed = await save(
    {
      ...local,
      duration: local.duration + 1,
      questionIds: [...local.questionIds].reverse(),
    },
    id,
  );
  assert.equal(changed.status, 409);
  const conflict = await changed.json();
  assert.equal(conflict.code, "DRAFT_CONFLICT");
  assert.deepEqual(conflict.differences, [
    "davomiylik",
    "savollar yoki ularning tartibi",
  ]);
  const changedVersion = await save(
    {
      ...local,
      questionVersions: {
        ...local.questionVersions,
        [local.questionIds[0]]: "previous",
      },
    },
    id,
  );
  assert.deepEqual((await changedVersion.json()).differences, [
    "savollarning tasdiqlangan versiyalari",
  ]);
  assert.deepEqual(await ok(await draft(id)), stored);
});

for (const method of ["PUT", "DELETE", "POST"]) {
  test(
    "a simultaneous draft change stops " + method + " at commit",
    async (t) => {
      const { db, body } = await setup(t);
      const { id } = await ok(await save(body));
      const before = await ok(await draft(id));
      const path = "tests/" + id;
      const send = globalThis.fetch;
      let raced = false;
      t.mock.method(globalThis, "fetch", (url, init) => {
        if (!raced && url.endsWith(":commit")) {
          raced = true;
          db.put(path, { ...db.get(path).fields, title: str("Winner") });
        }
        return send(url, init);
      });
      const req =
        method === "POST"
          ? await reviewedRequest(id, before.revision, teacher)
          : request(method, id, method === "PUT" ? before : undefined);
      req.headers.set("X-Draft-Revision", before.revision);
      const action = method === "PUT" ? createTest : handleTest;
      const result = await action(req, env, teacher);
      assert.equal(result.status, 409);
      if (method === "PUT")
        assert.deepEqual((await result.json()).differences, ["test nomi"]);
      assert.ok(raced);
      assert.equal((await ok(await draft(id))).title, "Winner");
      assert.equal(db.get("testKeys/" + id), undefined);
      assert.equal(db.get("testContent/" + id), undefined);
    },
  );
}

test("only a Firestore precondition error is treated as a stale edit", async (t) => {
  const { body } = await setup(t);
  const { id } = await ok(await save(body));
  const before = await ok(await draft(id));
  const send = globalThis.fetch;
  let status;
  t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":commit")
      ? Response.json({ error: { status } }, { status: 400 })
      : send(url, init),
  );
  status = "FAILED_PRECONDITION";
  assert.equal((await save(before, id)).status, 409);
  status = "INVALID_ARGUMENT";
  assert.equal((await save(before, id)).status, 500);
});

test("create retries share one draft per teacher, intentional copies stay independent", async (t) => {
  mockFirestore(t);
  const key = crypto.randomUUID();
  const body = { title: "Test" };
  const create = (owner = teacher) =>
    createTest(newDraftRequest(body, key), env, owner);
  for (const invalid of [undefined, "", "bad/key"]) {
    const req = request("POST", "", body);
    if (invalid !== undefined) req.headers.set("X-Draft-Request", invalid);
    assert.equal((await createTest(req, env, teacher)).status, 400);
  }
  const [a, b] = await Promise.all([create(), create()]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  const { id } = await ok(a);
  assert.equal((await ok(b)).id, id);
  assert.equal((await ok(await listTests(env, teacher))).length, 1);
  assert.notEqual((await ok(await create("other"))).id, id);
  assert.notEqual((await ok(await save(body))).id, id);
  const before = await ok(await draft(id));
  await ok(await save({ ...before, title: "Changed" }, id));
  assert.equal((await create()).status, 409);
  const current = await ok(await draft(id));
  assert.equal(current.title, "Changed");
  const del = request("DELETE", id);
  del.headers.set("X-Draft-Revision", current.revision);
  await ok(await handleTest(del, env, teacher));
  assert.equal((await create()).status, 409);
  assert.equal((await draft(id)).status, 404);
  assert.equal((await ok(await listTests(env, teacher))).length, 1);
});

test("lost create response does not duplicate a complete or published test", async (t) => {
  const { db, body } = await setup(t);
  const key = crypto.randomUUID();
  const create = (overrides = {}) =>
    createTest(newDraftRequest({ ...body, ...overrides }, key), env, teacher);
  const { id } = await ok(await create());
  const doc = db.get("tests/" + id);
  const versions = doc.fields.questionVersions.mapValue;
  versions.fields = Object.fromEntries(
    Object.entries(versions.fields).reverse(),
  );
  assert.equal((await ok(await create())).id, id);
  assert.equal((await create({ title: "Changed" })).status, 409);
  assert.equal(db.get("tests/" + id).updateTime, doc.updateTime);
  await ok(await publish(id));
  assert.equal((await create()).status, 409);
  const list = await ok(await listTests(env, teacher));
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "published");
});

test("a partial Firestore response cannot stand in for a complete list or draft", async (t) => {
  mockFirestore(t);
  const { id } = await ok(await save({ title: "Test" }));
  await ok(await save({ title: "Other" }));
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const [first] = await (await send(url, init)).json();
    return Response.json([first, { error: { status: "UNAVAILABLE" } }]);
  });
  await assert.rejects(listTests(env, teacher), /Firestore/);
  await assert.rejects(draft(id), /Firestore/);
});

test("a deletion before the first save preserves the slot, other answers and retries", async (t) => {
  const { db, body } = await setup(t);
  const [first, second] = body.questionIds;
  await ok(await remove(first, body.questionVersions[first]));
  assert.deepEqual(db.get("questions/" + first).fields, {
    removedBy: str(teacher),
  });
  assert.equal(db.get("answerKeys/" + first), undefined);
  assert.deepEqual(
    (await ok(await listQuestions(env, teacher, true))).questions.map(
      (q) => q.id,
    ),
    [second],
  );
  const key = crypto.randomUUID();
  const create = () => createTest(newDraftRequest(body, key), env, teacher);
  const result = await ok(await create());
  assert.deepEqual(result.review, [1]);
  assert.deepEqual(await ok(await create()), result);
  const opened = await ok(await openForm(result.id));
  assert.deepEqual(opened.questionIds, body.questionIds);
  assert.deepEqual(opened.questionVersions, body.questionVersions);
  assert.equal(opened.duration, body.duration);
  assert.equal(opened.groupId, groupId);
  assert.deepEqual(
    opened.selected.map((q) => q.id),
    [second],
  );
  assert.equal((await publish(result.id)).status, 409);
  assert.equal(db.get("testContent/" + result.id), undefined);
  assert.equal(db.get("testKeys/" + result.id), undefined);
  assert.deepEqual(await ok(await listStudentTests(env, student)), []);
  const added = await ok(await save({ title: "Started without questions" }));
  const original = await ok(await draft(added.id));
  const edited = await ok(
    await save({ ...body, revision: original.revision }, added.id),
  );
  assert.deepEqual(edited.review, [1]);
  assert.deepEqual(
    (await ok(await draft(added.id))).questionIds,
    body.questionIds,
  );
});

test("missing and foreign IDs cannot be used as a teacher's deleted selection", async (t) => {
  const { body } = await setup(t);
  const [first] = body.questionIds;
  const select = (id) =>
    createTest(
      newDraftRequest({
        title: "Other",
        questionIds: [id],
        questionVersions: { [id]: body.questionVersions[first] },
      }),
      env,
      "other",
    );
  assert.equal((await select(first)).status, 404);
  await ok(await remove(first, body.questionVersions[first]));
  assert.equal((await select(first)).status, 404);
  assert.equal((await select(crypto.randomUUID())).status, 404);
  assert.deepEqual(await ok(await listTests(env, "other")), []);
});

test("only the selected questions and keys are read in draft order, with no history scan", async (t) => {
  const { db, body } = await setup(t);
  const [a, b] = body.questionIds;
  for (let n = 2; n < 100; n++) {
    const id = crypto.randomUUID();
    db.put("questions/" + id, db.get("questions/" + a).fields);
    db.put("answerKeys/" + id, db.get("answerKeys/" + a).fields);
  }
  const { id } = await ok(await save({ ...body, questionIds: [b] }));
  const empty = await ok(await save({ title: "Empty" }));
  const send = globalThis.fetch;
  const reads = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    assert.ok(url.endsWith(":batchGet"));
    reads.push(
      ...JSON.parse(init.body).documents.map(
        (name) => name.split("/documents/")[1],
      ),
    );
    return send(url, init);
  });
  const opened = await ok(await openForm(id));
  assert.deepEqual(reads, ["tests/" + id, "questions/" + b, "answerKeys/" + b]);
  assert.deepEqual(
    opened.selected.map((q) => q.id),
    [b],
  );
  assert.equal(opened.selected[0].version, body.questionVersions[b]);
  assert.equal(opened.selected[0].text, "Ikkinchi");
  reads.length = 0;
  assert.deepEqual((await ok(await openForm(empty.id))).selected, []);
  assert.deepEqual(reads, ["tests/" + empty.id]);
  reads.length = 0;
  assert.equal((await openForm(id, "other")).status, 404);
  assert.deepEqual(reads, ["tests/" + id]);
});

test("a partial selection read is not treated as deletion or a new approval", async (t) => {
  const { body } = await setup(t);
  const { id } = await ok(await save(body));
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const res = await send(url, init);
    if (
      !url.endsWith(":batchGet") ||
      JSON.parse(init.body).documents.length < 2
    )
      return res;
    // Preserve a leading transaction marker and drop an actual document.
    const rows = await res.json();
    rows.splice(rows[0].transaction ? 1 : 0, 1);
    return Response.json(rows);
  });
  const form = await ok(await openForm(id));
  assert.equal(form.selected, null);
  assert.deepEqual(form.questionIds, body.questionIds);
  assert.deepEqual(form.questionVersions, body.questionVersions);
  await assert.rejects(save({ ...form, title: "Incomplete" }, id), /to‘liq/);
  assert.equal((await ok(await draft(id))).title, body.title);
});

test("an edited question and a changed key require independent review before publication", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  const before = await ok(await openForm(id));
  const [a, b] = body.questionIds;
  await ok(await edit(a, body.questionVersions[a]));
  db.put("answerKeys/" + b, {
    teacherId: str(teacher),
    correct: { arrayValue: { values: [str("a")] } },
  });
  const renamed = await ok(await save({ ...before, title: "Keep me" }, id));
  assert.deepEqual(renamed.review, [1, 2]);
  const after = await ok(await openForm(id));
  assert.deepEqual(after.questionVersions, body.questionVersions);
  assert.deepEqual(
    after.selected.map((q) => q.id),
    [a, b],
  );
  assert.equal(after.selected[0].text, "Updated");
  assert.deepEqual(after.selected[1].correct, ["a"]);
  const approved = {
    ...after.questionVersions,
    [a]: after.selected[0].version,
  };
  assert.deepEqual(
    (await ok(await save({ ...after, questionVersions: approved }, id))).review,
    [2],
  );
  const blocked = await publish(id);
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /2-savol/);
  const last = await ok(await draft(id));
  approved[b] = after.selected[1].version;
  assert.deepEqual(
    (await ok(await save({ ...last, questionVersions: approved }, id))).review,
    [],
  );
  await ok(await publish(id));
});

test("a draft never returns another teacher's question or key", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  const [a, b] = body.questionIds;
  db.put("questions/" + a, {
    ...db.get("questions/" + a).fields,
    teacherId: str("other"),
  });
  db.put("answerKeys/" + b, {
    ...db.get("answerKeys/" + b).fields,
    teacherId: str("other"),
  });
  const form = await ok(await openForm(id));
  assert.deepEqual(
    form.selected.map((q) => q.id),
    [b],
  );
  assert.equal(form.selected[0].version, null);
  assert.deepEqual(form.selected[0].correct, []);
  assert.equal((await publish(id)).status, 409);
});

test("a legacy missing question remains in its original draft until removed", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  const path = "tests/" + id;
  const fields = db.get(path).fields;
  const missing = crypto.randomUUID();
  db.put(path, {
    ...fields,
    questionIds: {
      arrayValue: { values: [str(missing), ...body.questionIds.map(str)] },
    },
  });
  const form = await ok(await openForm(id));
  assert.equal(form.questionIds[0], missing);
  assert.deepEqual(
    form.selected.map((q) => q.id),
    body.questionIds,
  );
  const edited = await ok(await save({ ...form, title: "Renamed" }, id));
  assert.deepEqual(edited.review, [1]);
  assert.equal((await publish(id)).status, 409);
  const next = await ok(await draft(id));
  assert.deepEqual(next.questionIds, form.questionIds);
  await ok(await save({ ...next, questionIds: body.questionIds }, id));
  await ok(await publish(id));
});

test("removing a bank question leaves the published copy and answer key unchanged", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  await ok(await publish(id));
  const content = structuredClone(db.get("testContent/" + id));
  const keys = structuredClone(db.get("testKeys/" + id));
  const first = body.questionIds[0];
  await ok(await remove(first, body.questionVersions[first]));
  assert.deepEqual(db.get("testContent/" + id), content);
  assert.deepEqual(db.get("testKeys/" + id), keys);
  const started = await begin(id, "phone");
  assert.deepEqual(
    started.questions.map((q) => q.id),
    body.questionIds,
  );
});

test("deleted questions keep their slot until the teacher removes them", async (t) => {
  const { body } = await setup(t);
  const { id } = await ok(await save(body));
  await ok(
    await remove(
      body.questionIds[0],
      body.questionVersions[body.questionIds[0]],
    ),
  );
  await ok(
    await save({ ...(await ok(await draft(id))), title: "Renamed" }, id),
  );
  const pending = await ok(await draft(id));
  assert.deepEqual(pending.questionIds, body.questionIds);
  assert.equal((await publish(id)).status, 409);
  await ok(
    await save({ ...pending, questionIds: body.questionIds.slice(1) }, id),
  );
  await ok(await publish(id));
});

test("legacy drafts need a first review, stale editors cannot overwrite it", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  const path = "tests/" + id;
  delete db.get(path).fields.questionVersions;
  const legacy = await ok(await draft(id));
  assert.deepEqual(legacy.questionVersions, {});
  assert.equal((await publish(id)).status, 409);
  await ok(await save({ ...legacy, questionVersions: await versions() }, id));
  assert.equal((await save(legacy, id)).status, 409);
  await ok(await publish(id));
});

const begin = async (id, device) => {
  const info = await ok(
    await startAttempt(
      new Request("https://quiz.invalid/?testId=" + id + "&preview=1", {
        method: "POST",
      }),
      env,
      student,
    ),
  );
  return ok(
    await startAttempt(
      new Request("https://quiz.invalid/?testId=" + id, {
        method: "POST",
        headers: {
          "X-Device": device,
          ...(info.attemptId
            ? { "X-Attempt-Id": info.attemptId }
            : { "X-Start-Revision": info.startRevision }),
        },
      }),
      env,
      student,
    ),
  );
};

for (const shuffleQuestions of [true, false]) {
  for (const shuffleOptions of [true, false]) {
    test(`shuffle questions=${shuffleQuestions}, options=${shuffleOptions} survives resume`, async (t) => {
      const { body } = await setup(t);
      const order = [...body.questionIds].reverse();
      const { id } = await ok(
        await save({
          ...body,
          shuffleQuestions,
          shuffleOptions,
          questionIds: order,
        }),
      );
      const stored = await ok(await draft(id));
      assert.equal(stored.shuffleQuestions, shuffleQuestions);
      assert.equal(stored.shuffleOptions, shuffleOptions);
      assert.deepEqual(stored.questionIds, order);
      await ok(await publish(id));
      // With two items a zero draw swaps them. No probability-based assertions.
      const random = t.mock.method(Math, "random", () => 0);
      const { questions, attemptId } = await begin(id, "phone");
      assert.deepEqual(
        questions.map((q) => q.id),
        shuffleQuestions ? body.questionIds : order,
      );
      for (const q of questions) {
        assert.deepEqual(
          q.options.map((o) => o.id),
          shuffleOptions ? ["b", "a"] : ["a", "b"],
        );
        assert.ok(!("correct" in q));
      }
      random.mock.mockImplementation(() => {
        throw new Error("Unexpected reshuffle");
      });
      assert.deepEqual((await begin(id, "phone")).questions, questions);
      const desktop = await ok(
        await transferAttempt(id, attemptId, "desktop", student),
      );
      assert.deepEqual(desktop.questions, questions);
    });
  }
}

for (const change of ["edit", "delete"])
  test(
    "grading follows option IDs after both shuffles, bank " +
      change +
      " and a device change",
    async (t) => {
      const { body } = await setup(t);
      const { id } = await ok(
        await save({
          ...body,
          shuffleOptions: true,
          shuffleQuestions: true,
          results: "instant",
        }),
      );
      await ok(await publish(id));
      t.mock.method(Math, "random", () => 0);
      const req = (device, answer, windowId) =>
        new Request("https://quiz.invalid/?testId=" + id, {
          method: "POST",
          headers: {
            "X-Device": device,
            "X-Attempt-Id": attemptId,
            ...(windowId && { "X-Attempt-Window": windowId }),
          },
          body: JSON.stringify(answer),
        });
      const { questions, attemptId } = await begin(id, "phone");
      for (const q of body.questionIds)
        await ok(
          change === "edit"
            ? await edit(q, body.questionVersions[q], "Changed " + q)
            : await remove(q, body.questionVersions[q]),
        );
      const [first, second] = questions;
      assert.equal(first.options[0].text, "B");
      await ok(
        await saveAnswer(
          req("phone", {
            questionId: first.id,
            optionIds: [first.options[0].id],
          }),
          env,
          student,
        ),
      );
      const resumed = await ok(
        await transferAttempt(id, attemptId, "desktop", student),
      );
      assert.deepEqual(resumed.answers[first.id], ["b"]);
      await ok(
        await saveAnswer(
          req(
            "desktop",
            {
              questionId: second.id,
              optionIds: [second.options[0].id],
            },
            resumed.windowId,
          ),
          env,
          student,
        ),
      );
      const result = await ok(
        await finishAttempt(
          req("desktop", undefined, resumed.windowId),
          env,
          student,
        ),
      );
      assert.equal(result.total, 2);
      assert.equal(result.score, 2);
    },
  );

test("a full 100-question draft keeps its order through publication", async (t) => {
  const { db, body } = await setup(t);
  const ids = body.questionIds;
  while (ids.length < 100) {
    const id = crypto.randomUUID();
    for (const collection of ["questions/", "answerKeys/"]) {
      db.put(collection + id, db.get(collection + ids[0]).fields);
    }
    ids.push(id);
  }
  const { id } = await ok(
    await save({
      ...body,
      questionVersions: await versions(),
      questionIds: ids,
    }),
  );
  await ok(await publish(id));
  const { questions } = await begin(id, "phone");
  assert.deepEqual(
    questions.map((q) => q.id),
    ids,
  );
});

test("old published tests use their original single shuffle setting", async (t) => {
  const { db, body } = await setup(t);
  t.mock.method(Math, "random", () => 0);
  for (const shuffle of [true, false]) {
    const { id } = await ok(await save(body));
    const fields = db.get("tests/" + id).fields;
    delete fields.shuffleQuestions;
    delete fields.shuffleOptions;
    fields.shuffle = { booleanValue: shuffle };
    const legacy = await ok(await draft(id));
    assert.equal(legacy.shuffleQuestions, shuffle);
    assert.equal(legacy.shuffleOptions, shuffle);
    await ok(await publish(id));
    const { questions } = await begin(id, "phone");
    assert.equal(questions[0].id, body.questionIds[shuffle ? 1 : 0]);
    assert.equal(questions[0].options[0].id, shuffle ? "b" : "a");
  }
});

test("malformed question values cannot become a different grading key", async (t) => {
  mockFirestore(t);
  const question = {
    topic: "T",
    text: "Q",
    options: ["A", "B"],
    correct: [1],
    type: "single",
  };
  for (const bad of [
    { correct: [null] },
    { correct: ["0"] },
    { correct: [false] },
    { correct: [[]] },
    { correct: [1, 1] },
    { text: {} },
    { topic: ["T"] },
  ]) {
    const result = await createQuestion(
      newQuestionRequest({ ...question, ...bad }),
      env,
      teacher,
    );
    assert.equal(result.status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(await ok(await listQuestions(env, teacher)), []);
});
