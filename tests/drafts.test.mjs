import test from "node:test";
import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";

const { createTest, handleTest, listTests } = await import(
  "../worker/tests.ts"
);
const { createQuestion, deleteQuestion, listQuestions } = await import(
  "../worker/questions.ts"
);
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
  createTest(request(id ? "PUT" : "POST", id, body), env, teacher);
const draft = (id) => handleTest(request("GET", id), env, teacher);
const publish = (id) => handleTest(request("POST", id), env, teacher);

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
      await createQuestion(request("POST", "", question), env, teacher),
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
      request("POST", "", {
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
  await ok(await save({ ...body, questionVersions: await versions() }, id));
  await ok(await publish(id));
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
  await ok(await save({ title: body.title, duration: null, opensAt: "" }, id));
  const cleared = await ok(await draft(id));
  assert.equal(cleared.groupId, "");
  assert.equal(cleared.opensAt, "");
  await ok(await save(body, id));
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
  await ok(await save(expired, id));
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
  await ok(await save({ ...body, title: "New title" }, id));
  for (const method of ["POST", "DELETE"]) {
    const req = request(method, id);
    req.headers.set("X-Draft-Revision", old.revision);
    assert.equal((await handleTest(req, env, teacher)).status, 409);
  }
  assert.equal(db.get("tests/" + id).fields.status.stringValue, "draft");
  assert.equal((await ok(await draft(id))).title, "New title");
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
  await ok(await save({ ...body, title: "Renamed" }, id));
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
      const { questions } = await begin(id, "phone");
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
      assert.deepEqual((await begin(id, "desktop")).questions, questions);
    });
  }
}

test("grading follows option IDs after both shuffles and a device change", async (t) => {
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
  const req = (device, answer) =>
    new Request("https://quiz.invalid/?testId=" + id, {
      method: "POST",
      headers: { "X-Device": device, "X-Attempt-Id": attemptId },
      body: JSON.stringify(answer),
    });
  const { questions, attemptId } = await begin(id, "phone");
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
  const resumed = await begin(id, "desktop");
  assert.deepEqual(resumed.answers[first.id], ["b"]);
  await ok(
    await saveAnswer(
      req("desktop", {
        questionId: second.id,
        optionIds: [second.options[0].id],
      }),
      env,
      student,
    ),
  );
  const result = await ok(await finishAttempt(req("desktop"), env, student));
  assert.equal(result.total, 2);
  assert.equal(result.score, 2);
});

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
