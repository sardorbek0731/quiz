import test from "node:test";
import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";

const { createTest, handleTest, listTests } = await import("../worker/tests.ts");
const { createQuestion, deleteQuestion, listQuestions } = await import("../worker/questions.ts");
const { listStudentTests } = await import("../worker/studentTests.ts");

const teacher = "teacher1";
const student = "student1";
const groupId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const str = (stringValue) => ({ stringValue });
const request = (method, id, body) => new Request("https://quiz.invalid/?id=" + id, {
  method, body: JSON.stringify(body),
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
  return Object.fromEntries(bank.map(q => [q.id, q.version]));
}

async function setup(t) {
  const db = mockFirestore(t);
  db.put("groups/" + groupId, { teacherId: str(teacher), name: str("Guruh") });
  db.put("groups/" + groupId + "/members/" + student, { status: str("approved") });
  db.put("users/" + student, { groupIds: { arrayValue: { values: [str(groupId)] } } });
  const questionIds = [];
  for (const text of ["Birinchi", "Ikkinchi"]) {
    const question = { topic: "Algebra", text, type: "single", options: ["A", "B"], correct: [1] };
    const { id } = await ok(await createQuestion(request("POST", "", question), env, teacher));
    questionIds.push(id);
  }
  const body = {
    title: "Nazorat", groupId, duration: 30, questionIds,
    questionVersions: await versions(),
    opensAt: new Date(Date.now() - 60000).toISOString(),
    closesAt: new Date(Date.now() + 3600000).toISOString(),
    results: "afterClose", shuffle: false,
  };
  return { db, body };
}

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
    { title: "  " }, { title: "a".repeat(101) }, { duration: 0 }, { duration: false },
    { duration: 301 }, { duration: 1.5 }, { groupId: "invalid" },
    { opensAt: "bad" }, { closesAt: "bad" },
    { opensAt: "2030-02-01T00:00:00Z", closesAt: "2030-01-01T00:00:00Z" },
    { results: "other" }, { questionIds: ["wrong"] },
    { questionIds: Array.from({ length: 101 }, () => crypto.randomUUID()) },
  ]) {
    const response = await save({ title: "Test", ...values });
    assert.equal(response.status, 400, JSON.stringify(values));
  }
});

test("an incomplete draft stays private and can be completed, cleared and published", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save({ title: body.title, groupId, opensAt: body.opensAt }));
  assert.deepEqual(await ok(await listStudentTests(env, student)), []);
  await ok(await save({ title: body.title, duration: null, opensAt: "" }, id));
  const cleared = await ok(await draft(id));
  assert.equal(cleared.groupId, "");
  assert.equal(cleared.opensAt, "");
  await ok(await save(body, id));
  await ok(await publish(id));
  assert.equal(db.get("tests/" + id).fields.status.stringValue, "published");
  assert.equal(db.get("testContent/" + id).fields.questions.arrayValue.values.length, 2);
  assert.equal((await ok(await listStudentTests(env, student)))[0].id, id);
  assert.equal((await save(body, id)).status, 400);
});

test("draft validation keeps ownership and date restrictions", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  assert.equal((await handleTest(request("GET", id), env, "other")).status, 404);
  db.put("groups/" + groupId, { teacherId: str("other") });
  assert.equal((await save(body)).status, 404);
  assert.equal((await publish(id)).status, 404);
  db.put("groups/" + groupId, { teacherId: str(teacher) });
  const expired = { ...body, opensAt: "2020-01-01T01:00:00Z", closesAt: "2020-01-01T02:00:00Z" };
  await ok(await save(expired, id));
  assert.equal((await publish(id)).status, 400);
});

test("question or key changes require explicit review, even after renaming", async (t) => {
  const { db, body } = await setup(t);
  const { id } = await ok(await save(body));
  const [first, second] = body.questionIds;
  for (const [path, change] of [
    ["questions/" + first, { text: str("New text") }],
    ["answerKeys/" + second, { correct: { arrayValue: { values: [str("a")] } } }],
  ]) {
    db.put(path, { ...db.get(path).fields, ...change });
    const before = await ok(await draft(id));
    await ok(await save({ ...before, title: "Renamed" }, id));
    const pending = await ok(await draft(id));
    assert.deepEqual(pending.questionVersions, before.questionVersions);
    assert.equal((await publish(id)).status, 409);
    assert.equal(db.get("testKeys/" + id), undefined);
    await ok(await save({ ...pending, questionVersions: await versions() }, id));
  }
  await ok(await publish(id));
  db.put("questions/" + first, { text: str("Later edit") });
  const published = db.get("testContent/" + id).fields.questions.arrayValue.values;
  assert.equal(published[0].mapValue.fields.text.stringValue, "New text");
  assert.equal(db.get("testKeys/" + id).fields.answers.mapValue.fields[second].arrayValue.values[0].stringValue, "a");
});

test("deleted questions keep their slot until the teacher removes them", async (t) => {
  const { body } = await setup(t);
  const { id } = await ok(await save(body));
  await ok(await deleteQuestion(request("DELETE", body.questionIds[0]), env, teacher));
  await ok(await save({ ...body, title: "Renamed" }, id));
  const pending = await ok(await draft(id));
  assert.deepEqual(pending.questionIds, body.questionIds);
  assert.equal((await publish(id)).status, 409);
  await ok(await save({ ...pending, questionIds: body.questionIds.slice(1) }, id));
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
