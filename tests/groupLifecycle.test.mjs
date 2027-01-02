import test from "node:test";
import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";
import {
  setup,
  req,
  ok,
  iso,
  newDraftRequest,
  newQuestionRequest,
  publishReviewed,
} from "./quiz.mjs";

const { createGroup, updateGroup, listGroups } = await import(
  "../worker/groups.ts"
);
const { deleteGroup } = await import("../worker/groupDeletion.ts");
const { handleMembers } = await import("../worker/members.ts");
const { handleStudentGroups } = await import("../worker/studentGroups.ts");
const { listStudentTests } = await import("../worker/studentTests.ts");
const { createQuestion, listQuestions } = await import(
  "../worker/questions.ts"
);
const { createTest } = await import("../worker/tests.ts");
const { startAttempt, saveAnswer, finishAttempt } = await import(
  "../worker/attempts.ts"
);
const { addTime } = await import("../worker/extraTime.ts");
const { handleResults } = await import("../worker/results.ts");
const str = (stringValue) => ({ stringValue });
const dashboard = (knownMemberships = null) =>
  listStudentTests(env, "a", true, { knownMemberships }).then(ok);
const join = (code, requestId = crypto.randomUUID()) =>
  handleStudentGroups(req("", { code, requestId }), env, "a");
const decide = (id, teacher, action, revision) =>
  handleMembers(
    req("", { uid: "a", action, revision }, "POST", "&groupId=" + id),
    env,
    teacher,
  );

test("a late shortening without a receipt must not allow removal before the real deadline", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  const group = f.db.get("tests/" + id).fields.groupId.stringValue;
  const member = "groups/" + group + "/members/a";
  f.at("10:45");
  await ok(await f.start(id));
  const send = globalThis.fetch;
  const lost = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!url.endsWith(":commit")) return send(url, init);
    f.at("10:50");
    const saved = await send(url, init);
    assert.ok(saved.ok);
    return Response.json({});
  });
  assert.equal((await f.edit(id, "10:50")).status, 503);
  lost.mock.restore();
  f.at("10:55");
  const [row] = await f.list();
  assert.equal(row.state, "resume");
  assert.equal(row.closesAt, iso("11:00"));
  const remove = () =>
    decide(group, "owner", "remove", f.db.get(member).updateTime);
  assert.equal((await remove()).status, 409);
  await ok(await f.answer(id));
  f.at("11:00", 4999);
  assert.equal((await remove()).status, 409);
  f.at("11:00", 5000);
  await ok(await remove());
});

test("a timely shortening still uses the new deadline for membership changes", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  const groupId = f.db.get("tests/" + id).fields.groupId.stringValue;
  f.at("10:45");
  await ok(await f.start(id));
  await ok(await f.edit(id, "10:50"));
  const revision = f.db.get("groups/" + groupId + "/members/a").updateTime;
  f.at("10:50", 4999);
  assert.equal(
    (await decide(groupId, "owner", "remove", revision)).status,
    409,
  );
  f.at("10:50", 5000);
  await ok(await decide(groupId, "owner", "remove", revision));
});

test("a teacher with no groups and a failed group list read are distinguishable", async (t) => {
  mockFirestore(t);
  assert.deepEqual(await ok(await listGroups(env, "owner")), []);
  t.mock.method(globalThis, "fetch", async () => Response.json([]));
  assert.equal((await listGroups(env, "owner")).status, 503);
});

async function group(db, teacher) {
  const creation = { name: "Algebra", requestId: crypto.randomUUID() };
  const create = () => createGroup(req("", creation), env, teacher);
  const initial = await ok(await create());
  const { id } = initial;
  let current = initial;
  const command = (change) => ({
    requestId: crypto.randomUUID(),
    revision: current.revision,
    expectedOpen: current.joinOpen,
    expectedCode: current.code,
    ...change,
  });
  const send = (body) => updateGroup(req(id, body, "PATCH"), env, teacher);
  const change = async (patch) => {
    current = { ...current, ...(await ok(await send(command(patch)))) };
    return current;
  };
  const remove = () =>
    deleteGroup(
      req(id, command({ confirmDelete: id }), "DELETE"),
      env,
      teacher,
    );
  const members = async (query = "") =>
    ok(
      await handleMembers(
        req("", undefined, "GET", "&groupId=" + id + query),
        env,
        teacher,
      ),
    );
  const student = async () =>
    (await members("&page=1")).members.find((m) => m.uid === "a");
  const act = async (action, old) =>
    decide(id, teacher, action, (old ?? (await student())).revision);
  const publish = async () => {
    await ok(
      await createQuestion(
        newQuestionRequest({
          topic: "Math",
          text: "1+1",
          type: "single",
          options: ["1", "2"],
          correct: [1],
        }),
        env,
        teacher,
      ),
    );
    const [q] = await ok(await listQuestions(env, teacher));
    const { id: testId } = await ok(
      await createTest(
        newDraftRequest({
          title: "Quiz",
          groupId: id,
          results: "instant",
          timingMode: "fixed",
          duration: 30,
          opensAt: iso("10:00"),
          closesAt: iso("11:00"),
          questionIds: [q.id],
          questionVersions: { [q.id]: q.version },
        }),
        env,
        teacher,
      ),
    );
    await ok(
      await publishReviewed(
        testId,
        db.get("tests/" + testId).updateTime,
        teacher,
      ),
    );
    return { testId, questionId: q.id };
  };
  return {
    id,
    initial,
    create,
    command,
    send,
    change,
    remove,
    student,
    act,
    publish,
    members,
  };
}

for (const collection of ["members", "tests", "attempts", "permissions"]) {
  test(
    "archive fails closed when the " + collection + " query loses its result",
    async (t) => {
      const db = mockFirestore(t);
      let now = Date.parse(iso("09:00"));
      t.mock.method(Date, "now", () => now);
      const g = await group(db, "owner");
      await g.publish();
      now = Date.parse(iso("11:30"));
      const send = globalThis.fetch;
      t.mock.method(globalThis, "fetch", (url, init) =>
        url.endsWith(":runQuery") &&
        JSON.parse(init.body).structuredQuery.from[0].collectionId ===
          collection
          ? Response.json([])
          : send(url, init),
      );
      assert.equal((await g.send(g.command({ archived: true }))).status, 503);
      assert.equal(db.get("groups/" + g.id).fields.joinOpen.booleanValue, true);
    },
  );
}

test("a missing activity response cannot turn an active student into a former member", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  const groupId = f.db.get("tests/" + id).fields.groupId.stringValue;
  f.at("10:05");
  await ok(await f.start(id));
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":runQuery") &&
    JSON.parse(init.body).structuredQuery.from[0].collectionId === "attempts"
      ? Response.json([{}])
      : send(url, init),
  );
  const revision = f.db.get("groups/" + groupId + "/members/a").updateTime;
  assert.equal(
    (await decide(groupId, "owner", "remove", revision)).status,
    503,
  );
  await ok(await f.answer(id));
});

test("two teachers, same names: the entire membership and archive lifecycle stays isolated", async (t) => {
  const db = mockFirestore(t);
  let now = Date.parse(iso("09:00"));
  t.mock.method(Date, "now", () => now);
  db.put("users/a", {
    name: str("Ali"),
    login: str("ali1"),
    role: str("student"),
  });
  const a = await group(db, "first"),
    b = await group(db, "second");
  assert.equal((await ok(await a.create())).id, a.id);
  const oldCode = a.initial.code;
  const { code } = await a.change({ newCode: true });
  assert.equal((await join(oldCode)).ok, false);
  const key = crypto.randomUUID();
  await Promise.all([join(code, key).then(ok), join(b.initial.code).then(ok)]);
  const pending = await a.student();
  assert.equal(
    (await decide(a.id, "second", "approve", pending.revision)).status,
    404,
  );
  await ok(await a.act("reject", pending));
  assert.equal((await join(code, key)).status, 409);
  await ok(await join(code));
  assert.equal((await a.act("approve", pending)).status, 409);
  await ok(await a.act("approve"));
  await ok(await b.act("approve"));
  const firstPeriod = await a.student();
  const { testId: id, questionId } = await a.publish();
  const { testId: other } = await b.publish();
  const send = globalThis.fetch;
  const error = t.mock.method(console, "error", () => {});
  const outage = t.mock.method(globalThis, "fetch", (url, init) => {
    const query = JSON.parse(init.body).structuredQuery;
    if (
      query?.from[0].collectionId === "tests" &&
      query.where?.fieldFilter?.value?.stringValue === a.id
    )
      return Response.json([]);
    return send(url, init);
  });
  const partial = await dashboard();
  outage.mock.restore();
  error.mock.restore();
  assert.deepEqual(partial.failedGroups, [a.id]);
  assert.deepEqual(
    partial.tests.map((row) => row.id),
    [other],
  );
  const both = await dashboard(partial.memberships);
  assert.deepEqual(
    new Set(both.tests.map((row) => row.groupId)),
    new Set([a.id, b.id]),
  );
  assert.ok(
    both.tests.every(
      (row) => row.state === "upcoming" && row.groupName === "Algebra",
    ),
  );
  now = Date.parse(iso("10:47"));
  const preview = async (testId) =>
    ok(
      await startAttempt(
        req(testId, undefined, "POST", "&preview=1"),
        env,
        "a",
      ),
    );
  const start = async (testId, details) => {
    const request = req(testId);
    request.headers.set("X-Start-Revision", details.startRevision);
    return startAttempt(request, env, "a");
  };
  const { attemptId } = await ok(await start(id, await preview(id)));
  const stale = a.command({ joinOpen: false });
  await a.change({ name: "Algebra A" });
  assert.equal((await a.send(stale)).status, 409);
  const renamed = await dashboard(both.memberships);
  assert.equal(
    renamed.tests.find((row) => row.id === id).groupName,
    "Algebra A",
  );
  assert.equal(
    renamed.tests.find((row) => row.id === other).groupName,
    "Algebra",
  );
  await ok(
    await addTime(
      req(
        id,
        { minutes: 10, timeRevision: 0 },
        "POST",
        "&studentId=a",
        attemptId,
      ),
      env,
      "first",
    ),
  );
  now = Date.parse(iso("11:01"));
  const grant = (testId, teacher, member, target = "none") => {
    const request = req(
      testId,
      {
        action: "grant",
        type: target === "none" ? "makeup" : "retake",
        reason: "Extra",
      },
      "POST",
      "&studentId=a",
      target,
    );
    request.headers.set("X-Membership-Id", member.membershipId);
    return handleResults(request, env, teacher);
  };
  await ok(await grant(other, "second", await b.student()));
  const otherPreview = await preview(other);
  const blocked = await a.act("remove");
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, "ACTIVE_ATTEMPT");
  assert.equal((await a.send(a.command({ archived: true }))).status, 409);
  await ok(
    await saveAnswer(
      req(id, { questionId, optionIds: ["b"] }, "PUT", "", attemptId),
      env,
      "a",
    ),
  );
  await ok(
    await finishAttempt(req(id, undefined, "PATCH", "", attemptId), env, "a"),
  );
  const grade = () =>
    startAttempt(req(id, undefined, "POST", "&result=1", attemptId), env, "a");
  assert.equal((await ok(await grade())).score, 1);
  await ok(await grant(id, "first", firstPeriod, attemptId));
  const oldEntry = await preview(id);
  const removed = await a.student();
  await ok(await a.act("remove", removed));
  assert.equal((await grade()).status, 404);
  const remaining = await dashboard(renamed.memberships);
  assert.deepEqual(
    remaining.tests.map((r) => r.id),
    [other],
  );
  assert.equal(remaining.tests[0].permissionType, "makeup");
  await ok(await join(code));
  await ok(await a.act("approve"));
  assert.notEqual((await a.student()).membershipId, firstPeriod.membershipId);
  assert.equal((await a.act("remove", removed)).status, 409);
  assert.equal((await start(id, oldEntry)).ok, false);
  assert.equal((await ok(await grade())).score, 1);
  const before = await dashboard();
  assert.equal(before.tests.find((row) => row.id === id).state, "done");
  assert.equal((await b.send(b.command({ archived: true }))).status, 409);
  const lost = t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (url.endsWith(":commit") && response.ok)
      throw Error("lost archive confirmation");
    return response;
  });
  await a.change({ archived: true });
  lost.mock.restore();
  const archived = await dashboard(before.memberships);
  assert.equal(archived.groups.find((g) => g.id === a.id).archived, true);
  assert.equal((await a.remove()).status, 409);
  assert.equal((await ok(await grade())).score, 1);
  const restored = await a.change({ archived: false });
  assert.equal(restored.joinOpen, false);
  assert.notEqual(restored.code, code);
  assert.equal((await ok(await grade())).score, 1);
  assert.equal((await a.members("&history=1")).events.length, 4);
  assert.equal((await b.members("&history=1")).events.length, 1);
  await ok(await start(other, otherPreview));
  const empty = await group(db, "second");
  await empty.change({ archived: true });
  await ok(await empty.remove());
  assert.equal((await empty.create()).status, 409);
  assert.deepEqual(
    (await ok(await listGroups(env, "second"))).map((g) => g.id),
    [b.id],
  );
  assert.equal(
    (await dashboard()).tests.find((row) => row.id === other).state,
    "resume",
  );
});
