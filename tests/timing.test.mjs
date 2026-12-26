import test from "node:test";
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

const minute = 60_000;
const iso = (time) => "2032-10-05T" + time + ":00.000Z";
const str = (stringValue) => ({ stringValue });
const req = (id, body, method = "POST", query = "") =>
  new Request("https://quiz.invalid/?testId=" + id + "&id=" + id + query, {
    method,
    headers: { "X-Device": "phone" },
    body: JSON.stringify(body),
  });
async function ok(response) {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

async function setup(t) {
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
  return {
    db,
    at,
    save,
    publish,
    make,
    draft: (id) => handleTest(req(id, undefined, "GET"), env, teacher),
    all: () => listTests(env, teacher),
    results: async (id) =>
      (await ok(await handleResults(req(id, undefined, "GET"), env, teacher)))
        .students,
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

test("automatic grading rechecks the deadline if the teacher just added time", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:55");
  await ok(await f.start(id));
  f.at("11:01");
  await ok(await f.extra(id, 10));
  const stale = await finishAttempt(req(id), env, "a", "expired");
  assert.equal(stale.status, 400);
  assert.equal((await ok(await f.start(id))).remaining, 10 * minute);
});

test("closing before opening blocks the scheduled start", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  await ok(await f.edit(id));
  assert.equal((await f.list())[0].state, "missed");
  f.at("10:00");
  assert.equal((await f.start(id)).status, 400);
});

test("a stale result or sync request cannot start a new attempt", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:10");
  for (const query of ["&resume=1", "&sync=1"]) {
    assert.equal((await f.start(id, "a", query)).ok, false);
    assert.equal(f.db.get("attempts/" + id + "_a"), undefined);
  }
});

test("the teacher and student see the same deadline after changing the schedule", async (t) => {
  const f = await setup(t);
  const fixed = await f.make("fixed");
  const full = await f.make("full");
  assert.equal((await f.edit(fixed, "10:15")).status, 400);
  f.at("10:41");
  for (const id of [fixed, full]) {
    await ok(await f.start(id));
    await ok(await f.answer(id));
    await ok(await f.edit(id, "10:50"));
  }
  f.at("10:50");
  assert.equal((await f.answer(fixed)).status, 410);
  assert.equal((await f.results(fixed))[0].state, "checked");
  assert.equal((await f.results(fixed))[0].score, 1);
  assert.equal((await f.results(full))[0].state, "active");
  assert.equal((await ok(await f.start(full))).remaining, 21 * minute);
});

test("reopening immediately cannot let an old answer slip through the network grace period", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:55");
  await ok(await f.start(id));
  f.at("11:00", 1000);
  await ok(await f.edit(id, "11:30"));
  assert.equal((await f.answer(id)).status, 410);
  assert.equal((await f.list())[0].state, "done");
});

test("fixed is the default, unknown modes fail and only full permits a short window", async (t) => {
  const f = await setup(t);
  assert.equal((await f.save("unknown")).status, 400);
  const { id } = await ok(await f.save(undefined, "10:15"));
  assert.equal((await ok(await f.draft(id))).timingMode, "fixed");
  assert.equal((await f.publish(id)).status, 400);
  const full = await f.make("full", "10:15");
  assert.equal(
    (await ok(await f.all())).find((row) => row.id === full).timingMode,
    "full",
  );
  f.at("10:14");
  assert.equal((await ok(await f.start(full))).remaining, 30 * minute);
});

for (const mode of ["fixed", "full"]) {
  test(
    mode +
      " respects exact boundaries, previews without starting, and resumes consistently",
    async (t) => {
      const f = await setup(t);
      const id = await f.make(mode);
      f.at("09:59");
      assert.equal((await f.start(id)).status, 400);
      f.at("10:00");
      assert.equal((await ok(await f.start(id, "c"))).remaining, 30 * minute);
      f.at("10:55");
      const preview = await ok(await f.start(id, "a", "&preview=1"));
      assert.equal(preview.availableMs, (mode === "full" ? 30 : 5) * minute);
      assert.equal(f.db.get("attempts/" + id + "_a"), undefined);
      assert.equal((await f.list())[0].timingMode, mode);
      f.at("10:59");
      assert.equal(
        (await ok(await f.start(id))).remaining,
        (mode === "full" ? 30 : 1) * minute,
      );
      f.at("11:00");
      assert.equal((await f.start(id, "b")).status, 400);
      assert.equal(
        (await f.list())[0].state,
        mode === "full" ? "resume" : "done",
      );
      assert.equal((await f.answer(id)).ok, mode === "full");
      const resumed = await ok(await f.start(id));
      if (mode === "fixed") assert.equal(resumed.finished, true);
      else {
        assert.equal(resumed.remaining, 29 * minute);
        assert.equal((await ok(await f.finish(id))).score, 1);
      }
    },
  );
  test(mode + " handles manual closure while students work", async (t) => {
    const f = await setup(t);
    const id = await f.make(mode);
    f.at("10:00");
    await ok(await f.start(id));
    f.at("10:10");
    await ok(await f.edit(id));
    f.at("10:11");
    assert.equal((await f.start(id, "b")).status, 400);
    assert.equal((await f.answer(id)).ok, mode === "full");
    assert.equal(
      (await f.list())[0].state,
      mode === "full" ? "resume" : "done",
    );
    const synced = await ok(await f.start(id, "a", "&sync=1"));
    if (mode === "fixed") assert.equal(synced.finished, true);
    else assert.equal(synced.remaining, 19 * minute);
  });
}

test("extension restores only the unused duration and reopening does not revive expired attempts", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  const expired = await f.make("fixed");
  f.at("10:55");
  await ok(await f.start(id));
  await ok(await f.start(expired));
  f.at("10:56");
  await ok(await f.edit(id, "11:30"));
  assert.equal((await ok(await f.start(id))).remaining, 29 * minute);
  f.at("11:01");
  await ok(await f.edit(expired, "11:30"));
  assert.equal((await ok(await f.start(expired))).finished, true);
  assert.equal((await ok(await f.start(expired, "b"))).remaining, 29 * minute);
  assert.equal((await f.answer(id)).ok, true);
  f.at("11:25");
  assert.equal((await ok(await f.start(id))).finished, true);
});

test("individual minutes and explicit retakes remain exceptions to the fixed cutoff", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:55");
  await ok(await f.start(id));
  await ok(await f.extra(id, 10));
  f.at("11:03");
  assert.equal((await ok(await f.start(id))).remaining, 7 * minute);
  await ok(await f.answer(id));
  f.db.put("permissions/" + id + "_b", {
    expiresAt: { timestampValue: iso("11:05") },
  });
  const preview = await ok(await f.start(id, "b", "&preview=1"));
  assert.equal(preview.retake, true);
  assert.equal((await ok(await f.start(id, "b"))).remaining, 30 * minute);
  f.at("11:09");
  assert.equal((await ok(await f.start(id, "b"))).remaining, 24 * minute);
});

test("legacy tests default to fixed while existing personal deadlines are honored", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  delete f.db.get("tests/" + id).fields.timingMode;
  f.at("10:55");
  assert.equal((await ok(await f.start(id))).remaining, 5 * minute);
  const fields = f.db.get("attempts/" + id + "_a").fields;
  delete fields.timingMode;
  fields.deadline = { timestampValue: iso("11:12") };
  f.at("11:01");
  assert.equal((await ok(await f.start(id))).remaining, 11 * minute);
});
