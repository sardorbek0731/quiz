import test from "node:test";
import assert from "node:assert/strict";
import { bearer, env, mockFirestore } from "./firestore.mjs";
import { iso, ok } from "./quiz.mjs";
const { default: worker } = await import("../worker/index.ts");

test("Worker routes keep roles, membership, question versions and manual release consistent end to end", async (t) => {
  const db = mockFirestore(t);
  let now = Date.parse(iso("09:00"));
  t.mock.method(Date, "now", () => now);
  for (const role of ["teacher", "student", "admin"])
    db.put("users/" + role, {
      role: { stringValue: role },
      name: { stringValue: role },
      login: { stringValue: role },
    });
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.includes("/accounts:lookup")) {
      const token = JSON.parse(init.body).idToken;
      const uid = ["teacher", "student", "admin"].find(
        (id) => bearer(id) === "Bearer " + token,
      );
      assert.ok(uid);
      return Response.json({ users: [{ localId: uid, validSince: "1" }] });
    }
    if (url.includes("/documents/users/"))
      return Response.json(db.get("users/" + url.split("/").at(-1)));
    return send(url, init);
  });
  const service = {
    ...env,
    JOIN_LIMIT: { limit: async () => ({ success: true }) },
  };
  const call = (uid, path, method = "GET", body, headers = {}) =>
    worker.fetch(
      new Request("https://quiz.invalid/api/" + path, {
        method,
        headers: {
          Authorization: bearer(uid),
          "Content-Type": "application/json",
          "X-Device": "phone",
          ...headers,
        },
        body: JSON.stringify(body),
      }),
      service,
    );
  const as =
    (role) =>
    async (path, ...args) =>
      ok(await call(role, role + "/" + path, ...args));
  const teach = as("teacher"),
    study = as("student");
  assert.equal((await call("teacher", "admin/users")).status, 401);
  assert.equal((await call("admin", "student/groups")).status, 401);
  assert.equal((await call("student", "teacher/questions")).status, 401);
  const group = await teach("groups", "POST", {
    name: "Math",
    requestId: crypto.randomUUID(),
  });
  await study("groups", "POST", {
    code: group.code,
    requestId: crypto.randomUUID(),
  });
  const roster = "members?groupId=" + group.id;
  const {
    members: [member],
  } = await teach(roster + "&page=1");
  assert.equal(member.status, "pending");
  await teach(roster, "POST", {
    action: "approve",
    uid: member.uid,
    revision: member.revision,
  });
  await teach(
    "questions",
    "POST",
    {
      topic: "Math",
      text: "1+1",
      type: "single",
      options: ["1", "2"],
      correct: [1],
    },
    { "X-Question-Request": crypto.randomUUID() },
  );
  const {
    questions: [q],
  } = await teach("questions?summary=1");
  const { id } = await teach(
    "tests",
    "POST",
    {
      title: "Quiz",
      groupId: group.id,
      results: "manual",
      timingMode: "fixed",
      duration: 30,
      opensAt: iso("10:00"),
      closesAt: iso("11:00"),
      questionIds: [q.id],
      questionVersions: { [q.id]: q.version },
    },
    { "X-Draft-Request": crypto.randomUUID() },
  );
  const draft = "test?id=" + id;
  const headers = { "X-Draft-Revision": (await teach(draft)).revision };
  const review = await teach(
    draft + "&publishReview=1",
    "GET",
    undefined,
    headers,
  );
  await teach(draft, "POST", undefined, {
    ...headers,
    "X-Publish-Revision": review.revision,
  });
  now = Date.parse(iso("10:05"));
  const path = "attempt?testId=" + id;
  const preview = await study(path + "&preview=1", "POST");
  assert.ok(preview.startRevision);
  const windowId = crypto.randomUUID();
  const attempt = await study(path, "POST", undefined, {
    "X-Attempt-Window": windowId,
    "X-Start-Revision": preview.startRevision,
  });
  assert.equal(attempt.windowId, windowId);
  assert.equal(attempt.questions[0].id, q.id);
  assert.equal(attempt.questions[0].correct, undefined);
  const active = {
    "X-Attempt-Id": attempt.attemptId,
    "X-Attempt-Window": windowId,
  };
  await study("leave?testId=" + id, "POST", undefined, {
    ...active,
    "X-Leave-Kind": "hidden",
    "X-Leave-Sequence": "1",
  });
  const changeId = crypto.randomUUID();
  const saved = await study(
    path,
    "PUT",
    { questionId: q.id, optionIds: ["b"], changeId, baseRevision: null },
    active,
  );
  assert.equal(saved.revision, changeId);
  const finish = await study(
    path,
    "PATCH",
    { answerRevisions: { [q.id]: saved.revision } },
    active,
  );
  assert.equal(finish.score, null);
  now = Date.parse(iso("11:00"));
  const results = "results?testId=" + id;
  const report = await teach(results);
  assert.equal(report.manual.pending, 1);
  const view = () => study(path + "&result=1", "POST", undefined, active);
  assert.equal((await view()).score, null);
  await teach(results, "POST", { revision: report.manual.revision });
  assert.equal((await view()).score, 1);
  const history = await study("history?testId=" + id, "GET", undefined, active);
  assert.equal(history.items[0].score, 1);
  assert.equal(history.items[0].answers, undefined);
  const seen = await call(
    "student",
    "student/result-view?testId=" + id,
    "POST",
    { kind: "result", resultId: attempt.attemptId, version: 1 },
    active,
  );
  assert.ok(seen.ok);
  const answers = await teach(
    "answers?testId=" + id + "&studentId=student",
    "GET",
    undefined,
    active,
  );
  assert.deepEqual(answers[0].chosen, ["b"]);
});
