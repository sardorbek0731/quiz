import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { newDraftRequest, ok, req, setup } from "./quiz.mjs";
import {
  entrySchedule,
  groupLabels,
  idLabels,
  questionCountLabel,
  sourceLabels,
  testLabels,
} from "../src/shared/testIdentity.ts";

const { createTest } = await import("../worker/tests.ts");
const { listQuestions, questionHistory } = await import(
  "../worker/questions.ts"
);
const teacher = "owner";
const str = (stringValue) => ({ stringValue });
const first = "12345678-1111-4111-8111-111111111111";
const second = "12345678-2222-4222-8222-222222222222";
const third = "abcdef01-3333-4333-8333-333333333333";

test("equal prefixes expand only for distinct IDs, independent of order", () => {
  assert.equal(idLabels([first, first])(first), "12345678");
  for (const ids of [
    [first, second, third, first],
    [third, second, first],
  ]) {
    const label = idLabels(ids);
    assert.equal(label(first), first);
    assert.equal(label(second), second);
    assert.equal(label(third), "abcdef01");
    const group = groupLabels(ids);
    assert.notEqual(group(first, "G"), group(second, "G"));
    const identify = testLabels(ids, ids);
    const info = { groupId: first, groupName: "G" };
    assert.notEqual(identify(first, info), identify(second, info));
    assert.ok(identify(first, info).includes(group(first, "G")));
  }
});

test("missing group, unassigned draft, partial schedule and unknown count stay distinct", () => {
  const group = groupLabels([first]);
  assert.equal(group(""), "Guruh tanlanmagan");
  assert.equal(group(first, "\u200b"), group(first));
  assert.match(
    sourceLabels([])({ testId: first, title: "\u200b" }),
    /Test nomi topilmadi/,
  );
  assert.match(group(first), /topilmadi.*12345678/);
  assert.equal(questionCountLabel(0), "0 ta savol");
  assert.match(questionCountLabel(), /noma’lum/);
  assert.match(entrySchedule("", ""), /belgilanmagan/);
  assert.match(entrySchedule("2032-01-01T10:00:00Z", ""), /dan$/);
  assert.match(entrySchedule("bad", "2032-01-01T10:00:00Z"), /gacha$/);
  assert.doesNotMatch(entrySchedule("bad", ""), /Invalid Date/);
});

async function sameNames(t) {
  const f = await setup(t, "instant");
  const a = await f.make("fixed");
  const saved = await ok(await f.save("fixed"));
  const draft = await ok(await f.draft(saved.id));
  const groupId = draft.groupId;
  f.db.put("groups/" + second, {
    teacherId: str(teacher),
    name: str("G"),
    code: str("SECRET"),
  });
  f.db.put(
    "groups/" + second + "/members/a",
    f.db.get("groups/" + groupId + "/members/a").fields,
  );
  f.db.put("users/a", {
    groupIds: { arrayValue: { values: [str(groupId), str(second)] } },
  });
  const { id: b } = await ok(
    await createTest(
      newDraftRequest({ ...draft, groupId: second }),
      env,
      teacher,
    ),
  );
  await ok(await f.publish(b));
  f.at("10:15");
  return { f, a, b, groupId };
}

test("same title, schedule and group name keep their own test and membership IDs", async (t) => {
  const { f, a, b, groupId } = await sameNames(t);
  const before = fetch.mock.calls.length;
  const teacherRows = await ok(await f.all());
  const reads = fetch.mock.calls.slice(before);
  assert.equal(reads.length, 1);
  assert.ok(reads[0].arguments[0].endsWith(":runQuery"));
  assert.equal(teacherRows.length, 3);
  assert.ok(teacherRows.every((row) => row.questionCount === 1));
  assert.equal(teacherRows.find((row) => row.id === b).groupId, second);
  const rows = await f.list();
  assert.equal(rows.length, 2);
  assert.ok(
    rows.every(
      (row) =>
        row.groupName === "G" &&
        row.title === "Test" &&
        row.questionCount === 1,
    ),
  );
  assert.equal(rows.find((row) => row.id === a).groupId, groupId);
  assert.equal(rows.find((row) => row.id === b).groupId, second);
  assert.doesNotMatch(
    JSON.stringify(rows),
    /SECRET|questionIds|questionVersions|teacherId|answerKeys/,
  );
  assert.deepEqual(
    (await f.list("b")).map((row) => row.id),
    [a],
  );
  await ok(await f.start(b));
  const after = await f.list();
  assert.equal(after.find((row) => row.id === a).state, "open");
  assert.equal(after.find((row) => row.id === b).state, "resume");
});

test("question history returns matching owned group IDs and omits foreign group details", async (t) => {
  const { f, a, b, groupId } = await sameNames(t);
  async function history() {
    const {
      questions: [q],
      snapshot,
    } = await ok(await listQuestions(env, teacher, true));
    const request = req("", undefined, "GET", "&history=" + q.id);
    request.headers.set("X-Question-Revision", q.revision);
    request.headers.set("X-Usage-Snapshot", encodeURIComponent(snapshot));
    return (await ok(await questionHistory(request, env, teacher))).items;
  }
  const items = await history();
  assert.equal(items.find((row) => row.testId === a).groupId, groupId);
  assert.equal(items.find((row) => row.testId === b).groupId, second);
  assert.equal(new Set(items.map(sourceLabels(items))).size, 3);
  f.db.put("groups/" + second, {
    teacherId: str(teacher),
    name: str("Renamed"),
  });
  const updated = (await history()).find((row) => row.testId === b);
  assert.equal(updated.group, "Renamed");
  assert.equal(updated.groupId, second);
  f.db.put("groups/" + second, {
    teacherId: str("other"),
    name: str("private"),
  });
  const row = (await history()).find((row) => row.testId === b);
  assert.equal(row.group, undefined);
  assert.equal(row.groupId, undefined);
});

test("an empty draft has zero questions and older tests without a list keep an unknown count", async (t) => {
  const f = await setup(t);
  const { id } = await ok(
    await createTest(newDraftRequest({ title: "Test" }), env, teacher),
  );
  const published = await f.make("fixed");
  const path = "tests/" + published;
  const legacy = { ...f.db.get(path).fields };
  delete legacy.questionIds;
  f.db.put(path, legacy);
  const rows = await ok(await f.all());
  assert.equal(rows.find((row) => row.id === id).questionCount, 0);
  assert.equal(
    rows.find((row) => row.id === published).questionCount,
    undefined,
  );
  assert.equal((await f.list())[0].questionCount, undefined);
});
