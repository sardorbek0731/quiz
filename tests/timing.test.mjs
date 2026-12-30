import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { iso, minute, req, ok, setup } from "./quiz.mjs";

const { finishAttempt } = await import("../worker/attempts.ts");
const { runGrading } = await import("../worker/grading.ts");
const { attemptHistory } = await import("../worker/attemptHistory.ts");

test("automatic grading rechecks the deadline if the teacher just added time", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:55");
  await ok(await f.start(id));
  f.at("11:01");
  await ok(await f.extra(id, 10));
  const stale = await finishAttempt(
    req(id, undefined, "POST", "", f.activeId(id)),
    env,
    "a",
    "expired",
  );
  assert.equal(stale.status, 400);
  assert.equal((await ok(await f.start(id))).remaining, 10 * minute);
});

test("closing before opening cannot remove a student's chance to start", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  const before = structuredClone(f.db.get("tests/" + id));
  f.at("09:30");
  assert.equal((await f.edit(id)).status, 409);
  assert.deepEqual(f.db.get("tests/" + id), before);
  assert.equal((await f.list())[0].state, "upcoming");
  f.at("10:00");
  assert.equal((await f.edit(id)).status, 409);
  assert.deepEqual(f.db.get("tests/" + id), before);
  await ok(await f.start(id));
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
  const waiting = (await f.results(fixed))[0];
  assert.equal(waiting.state, "expired");
  assert.equal(waiting.score, null);
  assert.equal((await f.results(full))[0].state, "active");
  assert.equal((await ok(await f.start(full))).remaining, 21 * minute);
  f.at("10:50", 5000);
  assert.equal((await f.results(fixed))[0].state, "submitted");
  assert.equal((await f.results(fixed))[0].score, 1);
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
      if (mode === "fixed") {
        assert.equal((await f.start(id)).status, 425);
        assert.equal((await f.finish(id)).status, 425);
        assert.equal((await f.start(id, "a", "&result=1")).status, 425);
        f.at("11:00", 5000);
      }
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
  f.at("11:25", 5001);
  assert.equal((await ok(await f.start(id))).finished, true);
});

test("delayed grading keeps each closing time and elapsed duration across repeated reopenings", async (t) => {
  const f = await setup(t, "afterAll", "best");
  const id = await f.make("fixed");
  f.at("10:55");
  await ok(await f.start(id));
  await ok(await f.answer(id));
  f.at("11:00");
  await ok(await f.edit(id, "11:02"));
  await ok(await f.start(id, "b"));
  f.at("11:02");
  await ok(await f.edit(id, "11:10"));
  f.at("11:03");
  await ok(await f.start(id, "c"));
  f.at("11:10");
  await ok(await f.edit(id, "12:00"));
  assert.equal((await f.answer(id)).status, 410);
  await runGrading(env);
  assert.equal(f.db.get("attempts/" + id + "_c").fields.score, undefined);
  f.at("11:10", 5000);
  await runGrading(env);
  for (const [uid, close, minutes] of [
    ["a", "11:00", 5],
    ["b", "11:02", 2],
    ["c", "11:10", 7],
  ]) {
    const attempt = f.db.get("attempts/" + id + "_" + uid).fields;
    assert.equal(attempt.deadline.timestampValue, iso(close));
    const history = await ok(
      await attemptHistory(
        req(id, undefined, "GET", "&studentId=" + uid),
        env,
        "teacher",
        "owner",
      ),
    );
    const [row] = history.items;
    assert.equal(row.submittedAt, iso(close));
    assert.equal(row.elapsedMs, minutes * minute);
    assert.equal(row.finishReason, "expired");
    assert.equal(row.score, uid === "a" ? 1 : 0);
    assert.equal((await ok(await f.start(id, uid, "&result=1"))).score, null);
  }
  f.at("12:00");
  assert.equal((await ok(await f.start(id, "a", "&result=1"))).score, 1);
});

test("timely extensions still count, while later reopenings cannot move a manual cutoff", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:55");
  await ok(await f.start(id));
  f.at("10:59");
  await ok(await f.edit(id, "11:30"));
  f.at("11:04");
  await ok(await f.answer(id));
  await ok(await f.edit(id));
  f.at("11:05");
  await ok(await f.edit(id, "11:10"));
  f.at("11:10");
  await ok(await f.edit(id, "12:00"));
  assert.equal((await f.results(id)).find((row) => row.uid === "a").score, 1);
  const attempt = f.db.get("attempts/" + id + "_a").fields;
  assert.equal(attempt.submittedAt.timestampValue, iso("11:04"));
});

test("later reopenings do not replace extra time or truncate full-duration attempts", async (t) => {
  const f = await setup(t);
  const fixed = await f.make("fixed");
  const full = await f.make("full");
  f.at("10:55");
  for (const id of [fixed, full]) await ok(await f.start(id));
  await ok(await f.extra(fixed, 10));
  f.at("11:00");
  for (const id of [fixed, full]) await ok(await f.edit(id, "11:15"));
  f.at("11:09");
  await ok(await f.answer(fixed));
  f.at("11:15");
  for (const id of [fixed, full]) await ok(await f.edit(id, "12:00"));
  assert.equal((await ok(await f.start(full))).remaining, 10 * minute);
  assert.equal((await ok(await f.start(fixed))).finished, true);
  assert.equal(
    f.db.get("attempts/" + fixed + "_a").fields.submittedAt.timestampValue,
    iso("11:10"),
  );
});

test("a late extension cannot reopen a second window even with interrupted cleanup and a later edit", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:55");
  await ok(await f.start(id));
  f.at("11:00");
  await ok(await f.edit(id, "11:02"));
  await ok(await f.start(id, "b"));
  f.at("11:02", -1);
  const send = globalThis.fetch;
  let commits = 0;
  const interrupted = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) {
      if (++commits === 1) f.at("11:02", 1);
      else return Response.json({}, { status: 503 });
    }
    return send(url, init);
  });
  t.mock.method(console, "warn", () => {});
  assert.equal((await f.edit(id, "11:10")).status, 409);
  interrupted.mock.restore();
  assert.equal(commits, 2);
  assert.equal((await ok(await f.all()))[0].closesAt, iso("11:02"));
  assert.equal((await f.start(id, "c")).ok, false);
  assert.equal((await f.answer(id, "b")).status, 410);
  await ok(await f.edit(id, "11:30"));
  f.at("11:02", 5000);
  await runGrading(env);
  for (const [uid, close] of [
    ["a", "11:00"],
    ["b", "11:02"],
  ]) {
    assert.equal(
      f.db.get("attempts/" + id + "_" + uid).fields.submittedAt.timestampValue,
      iso(close),
    );
  }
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
