import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";

const { createTest, handleTest, listTests } = await import(
  "../worker/tests.ts"
);
const { createQuestion, listQuestions } = await import(
  "../worker/questions.ts"
);
const { startAttempt, saveAnswer, finishAttempt } = await import(
  "../worker/attempts.ts"
);
const { listStudentTests } = await import("../worker/studentTests.ts");
const { controlTest } = await import("../worker/testControl.ts");
const { addTime } = await import("../worker/extraTime.ts");
const { handleResults } = await import("../worker/results.ts");

export const minute = 60_000;
export const iso = (time) => "2032-10-05T" + time + ":00.000Z";
const str = (stringValue) => ({ stringValue });
export const req = (id, body, method = "POST", query = "") =>
  new Request("https://quiz.invalid/?testId=" + id + "&id=" + id + query, {
    method,
    headers: { "X-Device": "phone" },
    body: JSON.stringify(body),
  });
export async function ok(response) {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

export async function setup(t, results) {
  const db = mockFirestore(t),
    groupId = crypto.randomUUID(),
    teacher = "owner";
  let now = Date.parse(iso("09:00"));
  t.mock.method(Date, "now", () => now);
  const at = (time, offset = 0) => {
    now = Date.parse(iso(time)) + offset;
  };
  db.put("groups/" + groupId, { teacherId: str(teacher), name: str("G") });
  for (const uid of ["a", "b", "c"]) {
    db.put("groups/" + groupId + "/members/" + uid, {
      name: str(uid),
      login: str(uid),
      status: str("approved"),
    });
    db.put("users/" + uid, {
      groupIds: { arrayValue: { values: [str(groupId)] } },
    });
  }
  await ok(
    await createQuestion(
      req("", {
        topic: "T",
        text: "Q",
        type: "single",
        options: ["A", "B"],
        correct: [1],
      }),
      env,
      teacher,
    ),
  );
  const [q] = await ok(await listQuestions(env, teacher));
  const save = (timingMode, close = "11:00") =>
    createTest(
      req("", {
        duration: 30,
        groupId,
        title: "Test",
        results,
        timingMode,
        opensAt: iso("10:00"),
        closesAt: iso(close),
        questionIds: [q.id],
        questionVersions: { [q.id]: q.version },
      }),
      env,
      teacher,
    );
  const publish = (id) => handleTest(req(id), env, teacher);
  const make = async (mode, close) => {
    const { id } = await ok(await save(mode, close));
    await ok(await publish(id));
    return id;
  };
  const review = async (id) =>
    ok(await handleResults(req(id, undefined, "GET"), env, teacher));
  return {
    db,
    at,
    save,
    publish,
    make,
    draft: (id) => handleTest(req(id, undefined, "GET"), env, teacher),
    all: () => listTests(env, teacher),
    review,
    release: async (id, revision) => {
      if (revision === undefined && results === "manual")
        revision = (await review(id)).manual?.revision;
      return handleResults(req(id, { revision }), env, teacher);
    },
    retake: (id, uid) =>
      handleResults(
        req(id, undefined, "POST", "&studentId=" + uid),
        env,
        teacher,
      ),
    cancel: (id) =>
      controlTest(req(id, { action: "cancel" }, "PATCH"), env, teacher),
    results: async (id) => (await review(id)).students,
    list: async (uid = "a") => ok(await listStudentTests(env, uid)),
    start: (id, uid = "a", query = "") =>
      startAttempt(req(id, undefined, "POST", query), env, uid),
    answer: (id, uid = "a") =>
      saveAnswer(
        req(id, { questionId: q.id, optionIds: ["b"] }, "PUT"),
        env,
        uid,
      ),
    finish: (id, uid = "a") =>
      finishAttempt(req(id, undefined, "PATCH"), env, uid),
    edit: (id, close) =>
      controlTest(
        req(
          id,
          close
            ? { action: "extend", closesAt: iso(close) }
            : { action: "close" },
          "PATCH",
        ),
        env,
        teacher,
      ),
    extra: (id, minutes) =>
      addTime(req(id, { minutes }, "POST", "&studentId=a"), env, teacher),
  };
}
