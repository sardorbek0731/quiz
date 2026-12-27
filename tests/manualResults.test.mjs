import test from "node:test";
import assert from "node:assert/strict";
import { ok, req, setup } from "./quiz.mjs";
import { env } from "./firestore.mjs";
const { handleResults } = await import("../worker/results.ts");

async function submit(f, id, uid = "a", answer = true) {
  await ok(await f.start(id, uid));
  if (answer) await ok(await f.answer(id, uid));
  const result = await ok(await f.finish(id, uid));
  assert.equal(result.score, null);
  assert.equal(result.waitingFor, "manual");
}

async function score(f, id, uid = "a") {
  return (await ok(await f.start(id, uid, "&result=1"))).score;
}

async function ready(t) {
  const f = await setup(t, "manual");
  const id = await f.make("full");
  f.at("10:10");
  await submit(f, id);
  f.at("11:00");
  return { f, id };
}

async function blocked(f, id) {
  const review = await f.review(id);
  assert.equal(review.canPublish, false);
  assert.ok(review.manual.reason);
  assert.equal(review.manual.revision, null);
  assert.equal((await f.release(id, "stale")).ok, false);
  return review.manual;
}

test("manual release is blocked before opening, during entry and after an empty test", async (t) => {
  const f = await setup(t, "manual");
  const id = await f.make("fixed");
  const empty = await f.make("fixed");
  await blocked(f, id);
  f.at("10:15");
  await submit(f, id);
  assert.equal((await blocked(f, id)).pending, 1);
  assert.equal(await score(f, id), null);
  f.at("11:00");
  const review = await blocked(f, empty);
  assert.equal(review.pending, 0);
  assert.equal(review.absent, 3);
  assert.equal((await f.review(id)).canPublish, true);
});

test("only the owner with a fresh review can release graded results including zero scores", async (t) => {
  const f = await setup(t, "manual");
  const id = await f.make("full");
  f.at("10:20");
  await submit(f, id);
  await submit(f, id, "b", false);
  await ok(await f.edit(id));
  await ok(await f.retake(id, "c"));
  const { canPublish, manual } = await f.review(id);
  assert.equal(canPublish, true);
  const { groupSize, absent, graded, pending, active, ungraded, revision } =
    manual;
  assert.deepEqual(
    [groupSize, absent, graded, pending, active, ungraded],
    [3, 1, 2, 2, 0, 0],
  );
  assert.ok(revision);
  assert.equal(
    (await handleResults(req(id, { revision }), env, "someoneElse")).status,
    404,
  );
  assert.equal((await handleResults(req(id), env, "owner")).ok, false);
  assert.equal((await f.release(id, "invalid")).status, 409);
  assert.equal(await score(f, id), null);
  assert.equal((await ok(await f.release(id, revision))).published, 2);
  assert.equal(await score(f, id), 1);
  assert.equal(await score(f, id, "b"), 0);
  assert.equal((await blocked(f, id)).pending, 0);
  assert.equal((await f.release(id, revision)).ok, false);
  assert.equal(f.db.get("tests/" + id).fields.resultsRound.integerValue, "1");
});

test("manual release waits for full time and other tests are independent", async (t) => {
  const f = await setup(t, "manual");
  const id = await f.make("full");
  const other = await f.make("full");
  f.at("10:55");
  await submit(f, id);
  await ok(await f.start(id, "b"));
  await ok(await f.start(other, "a"));
  f.at("11:00");
  const review = await blocked(f, id);
  assert.equal(review.active, 1);
  assert.equal(review.graded, 1);
  assert.equal(await score(f, id), null);
  f.at("11:05");
  await ok(await f.finish(id, "b"));
  await ok(await f.release(id));
  assert.equal(await score(f, id), 1);
});

test("personal extra time, grace, and grading of an offline student are respected", async (t) => {
  const f = await setup(t, "manual");
  const id = await f.make("fixed");
  f.at("10:45");
  await submit(f, id, "b");
  await ok(await f.start(id));
  await ok(await f.answer(id));
  await ok(await f.extra(id, 10));
  f.at("11:10", 5000);
  assert.equal((await blocked(f, id)).active, 1);
  f.at("11:10", 5001);
  assert.equal((await f.release(id, "old")).ok, false);
  assert.equal(
    f.db.get("attempts/" + id + "_a").fields.status.stringValue,
    "active",
  );
  const review = await f.review(id);
  assert.equal(review.manual.pending, 2);
  assert.equal(review.students[0].score, 1);
  assert.equal(await score(f, id), null);
  await ok(await f.release(id, review.manual.revision));
  assert.equal(await score(f, id), 1);
});

test("a retake needs a separate confirmation while the rest of the class stays visible", async (t) => {
  const { f, id } = await ready(t);
  await ok(await f.release(id));
  await ok(await f.retake(id, "b"));
  await ok(await f.start(id, "b"));
  assert.equal((await blocked(f, id)).active, 1);
  assert.equal(await score(f, id), 1);
  await ok(await f.finish(id, "b"));
  assert.equal(await score(f, id, "b"), null);
  const second = await f.review(id);
  assert.equal(second.manual.graded, 2);
  assert.equal(second.manual.pending, 1);
  await ok(await f.release(id, second.manual.revision));
  await ok(await f.retake(id, "b"));
  await submit(f, id, "b");
  assert.equal(await score(f, id), 1);
  assert.equal(await score(f, id, "b"), null);
  await ok(await f.release(id));
  assert.equal(await score(f, id, "b"), 1);
  assert.equal(f.db.get("tests/" + id).fields.resultsRound.integerValue, "3");
});

test("a legacy publication keeps its previously visible scores and stops exposing future grades", async (t) => {
  const { f, id } = await ready(t);
  const path = "tests/" + id;
  f.db.put(path, {
    ...f.db.get(path).fields,
    resultsPublished: { booleanValue: true },
  });
  delete f.db.get("attempts/" + id + "_a").fields.resultsRound;
  assert.equal(await score(f, id), 1);
  assert.equal((await blocked(f, id)).pending, 0);
  await ok(await f.edit(id, "12:00"));
  await submit(f, id, "b");
  assert.equal(await score(f, id), 1);
  await blocked(f, id);
  f.at("12:00");
  assert.equal((await f.review(id)).manual.pending, 1);
  await ok(await f.release(id));
  assert.equal(await score(f, id, "b"), 1);
});

test("an outdated confirmation cannot publish a replacement attempt even with identical counts", async (t) => {
  const { f, id } = await ready(t);
  const { manual } = await f.review(id);
  await ok(await f.retake(id, "a"));
  assert.equal((await f.review(id)).manual.revision, manual.revision);
  assert.equal((await f.review(id)).manual.absent, 2);
  await submit(f, id);
  assert.equal((await f.release(id, manual.revision)).status, 409);
  assert.equal(await score(f, id), null);
  await ok(await f.release(id));
});

test("an old confirmation cannot publish after reopening or cancellation", async (t) => {
  const { f, id } = await ready(t);
  const { manual } = await f.review(id);
  await ok(await f.edit(id, "12:00"));
  assert.equal((await f.release(id, manual.revision)).ok, false);
  f.at("12:00");
  assert.equal((await f.release(id, manual.revision)).ok, false);
  const fresh = await f.review(id);
  await ok(await f.cancel(id));
  assert.equal((await f.release(id, fresh.manual.revision)).ok, false);
  await blocked(f, id);
});

test("two concurrent confirmations publish the same results once", async (t) => {
  const { f, id } = await ready(t);
  const { manual } = await f.review(id);
  const responses = await Promise.all([
    f.release(id, manual.revision),
    f.release(id, manual.revision),
  ]);
  assert.equal(responses.filter((r) => r.ok).length, 1);
  assert.equal(f.db.get("tests/" + id).fields.resultsRound.integerValue, "1");
  assert.equal(await score(f, id), 1);
});

test("a submitted attempt with no usable grade blocks publication", async (t) => {
  const { f, id } = await ready(t);
  const attempt = f.db.get("attempts/" + id + "_a").fields;
  delete attempt.score;
  assert.equal((await blocked(f, id)).ungraded, 1);
  attempt.score = { integerValue: "2" };
  assert.equal((await blocked(f, id)).ungraded, 1);
});

test("manual release needs all grades even when a class exceeds the current grading batch", async (t) => {
  const { f, id } = await ready(t);
  await ok(await f.retake(id, "b"));
  await ok(await f.start(id, "b"));
  const path = "attempts/" + id + "_";
  const attempt = f.db.get(path + "b").fields;
  const group =
    "groups/" +
    f.db.get("tests/" + id).fields.groupId.stringValue +
    "/members/";
  for (let i = 0; i < 300; i++) {
    const uid = "extra" + i;
    f.db.put(group + uid, {
      name: { stringValue: uid },
      login: { stringValue: uid },
      status: { stringValue: "approved" },
    });
    f.db.put(path + uid, { ...attempt, studentId: { stringValue: uid } });
  }
  f.at("11:31");
  const review = await blocked(f, id);
  assert.equal(review.ungraded, 1);
  assert.equal(review.pending, 301);
  assert.equal(await score(f, id), null);
  const fresh = await f.review(id);
  assert.equal(fresh.manual.pending, 302);
  await ok(await f.release(id, fresh.manual.revision));
});

test("the review counts the whole group beyond the first page and excludes unapproved members", async (t) => {
  const { f, id } = await ready(t);
  const group =
    "groups/" +
    f.db.get("tests/" + id).fields.groupId.stringValue +
    "/members/";
  for (let i = 0; i < 301; i++) {
    const uid = "extra" + i;
    f.db.put(group + uid, {
      name: { stringValue: uid },
      login: { stringValue: uid },
      status: { stringValue: i ? "approved" : "pending" },
    });
  }
  const { manual, students } = await f.review(id);
  assert.equal(students.length, 303);
  assert.equal(manual.groupSize, 303);
  assert.equal(manual.absent, 302);
  assert.equal(manual.removed, 0);
  assert.equal(manual.pending, 1);
});

test("a removed member's active attempt still delays release", async (t) => {
  const { f, id } = await ready(t);
  await ok(await f.retake(id, "b"));
  await ok(await f.start(id, "b"));
  const group =
    "groups/" +
    f.db.get("tests/" + id).fields.groupId.stringValue +
    "/members/";
  f.db.put(group + "b", {
    name: { stringValue: "b" },
    login: { stringValue: "b" },
    status: { stringValue: "removed" },
  });
  const review = await blocked(f, id);
  assert.equal(review.groupSize, 2);
  assert.equal(review.removed, 1);
  assert.equal(review.active, 1);
  f.at("11:31");
  const fresh = await f.review(id);
  assert.equal(fresh.manual.pending, 2);
  assert.equal(fresh.students.find((s) => s.uid === "b").removed, true);
});

test("the teacher sees previously published and pending scores separately", async (t) => {
  const { f, id } = await ready(t);
  await ok(await f.release(id));
  await ok(await f.retake(id, "b"));
  await submit(f, id, "b");
  const { students, manual } = await f.review(id);
  assert.equal(manual.pending, 1);
  assert.deepEqual(
    students.map((s) => s.released),
    [true, false, undefined],
  );
});

test("a failed review transaction preserves hidden scores and can be retried", async (t) => {
  const { f, id } = await ready(t);
  const { manual } = await f.review(id);
  const send = globalThis.fetch;
  const failure = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":batchGet") && JSON.parse(init.body).newTransaction)
      return Response.json({}, { status: 503 });
    return send(url, init);
  });
  assert.equal((await f.release(id, manual.revision)).status, 503);
  assert.equal(await score(f, id), null);
  failure.mock.restore();
  await ok(await f.release(id, manual.revision));
  assert.equal(await score(f, id), 1);
});

test("a release revision is tied to the specific test even for identical scores", async (t) => {
  const f = await setup(t, "manual");
  const first = await f.make("full");
  const second = await f.make("full");
  f.at("10:30");
  await submit(f, first);
  await submit(f, second);
  f.at("11:00");
  const { manual } = await f.review(first);
  assert.equal((await f.release(second, manual.revision)).status, 409);
  await ok(await f.release(first, manual.revision));
  assert.equal(await score(f, first), 1);
  assert.equal(await score(f, second), null);
});

for (const change of ["grade", "start", "cancel", "storage"]) {
  test(
    "manual release fails safely on concurrent change: " + change,
    async (t) => {
      const { f, id } = await ready(t);
      await ok(await f.retake(id, "c"));
      const { manual } = await f.review(id);
      const send = globalThis.fetch;
      let triggered = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body);
        if (
          !triggered &&
          url.endsWith(":commit") &&
          body.writes[0].update?.name.endsWith("tests/" + id)
        ) {
          triggered = true;
          if (change === "grade") {
            const path = "attempts/" + id + "_a";
            f.db.put(path, {
              ...f.db.get(path).fields,
              score: { integerValue: "0" },
            });
          }
          if (change === "start") await ok(await f.start(id, "c"));
          if (change === "cancel") await ok(await f.cancel(id));
          if (change === "storage") return Response.json({}, { status: 503 });
        }
        return send(url, init);
      });
      assert.equal((await f.release(id, manual.revision)).ok, false);
      assert.ok(triggered);
      assert.equal(f.db.get("tests/" + id).fields.resultsRound, undefined);
      if (change !== "cancel") assert.equal(await score(f, id), null);
    },
  );
}
