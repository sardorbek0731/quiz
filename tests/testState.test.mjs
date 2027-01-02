import test from "node:test";
import assert from "node:assert/strict";
import { setup, ok, iso, minute } from "./quiz.mjs";
import { scheduleTestRefresh } from "../src/shared/testRefresh.ts";

test("a distant teacher refresh respects browser timer limits and can be cancelled on navigation", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0,
    calls = 0;
  t.mock.method(performance, "now", () => now);
  const prior = globalThis.window;
  globalThis.window = { setTimeout, clearTimeout };
  t.after(() => {
    if (prior === undefined) delete globalThis.window;
    else globalThis.window = prior;
  });
  const tick = (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
  const refresh = () => calls++;
  assert.equal(
    scheduleTestRefresh([{}, { refreshInMs: 0 }], refresh),
    undefined,
  );
  const max = 2_147_483_647;
  const cancel = scheduleTestRefresh(
    [{ refreshInMs: max + 100 }, { refreshInMs: max + 17 }],
    refresh,
  );
  tick(max);
  tick(16);
  assert.equal(calls, 0);
  tick(1);
  assert.equal(calls, 1);
  cancel();
  const stop = scheduleTestRefresh([{ refreshInMs: 1000 }], refresh);
  stop();
  tick(1000);
  assert.equal(calls, 1);
});

const summary = async (f, id) =>
  (await ok(await f.all())).find((row) => row.id === id);
const str = (stringValue) => ({ stringValue });
const time = (hm) => ({ timestampValue: iso(hm) });

test("teacher and student share the opening and closing boundaries without changing the stored test", async (t) => {
  const f = await setup(t);
  const { id } = await ok(await f.save("fixed"));
  assert.equal((await summary(f, id)).phase, "draft");
  await ok(await f.publish(id));
  const before = structuredClone(f.db.get("tests/" + id));
  for (const [at, offset, teacher, student, refresh] of [
    ["10:00", -1, "scheduled", "upcoming", 1],
    ["10:00", 0, "open", "open", 60 * minute],
    ["11:00", -1, "open", "open", 1],
    ["11:00", 0, "finished", "missed", undefined],
  ]) {
    f.at(at, offset);
    const row = await summary(f, id);
    const [pupil] = await f.list();
    assert.equal(row.status, "published");
    assert.equal(row.phase, teacher);
    assert.equal(pupil.state, student);
    assert.equal(row.refreshInMs, refresh);
    assert.equal(pupil.refreshInMs, refresh);
  }
  assert.equal((await f.edit(id)).status, 409);
  assert.deepEqual(f.db.get("tests/" + id), before);
  await ok(await f.edit(id, "12:00"));
  assert.equal((await summary(f, id)).phase, "open");
  await ok(await f.cancel(id));
  assert.equal((await summary(f, id)).phase, "cancelled");
  assert.deepEqual(await f.list(), []);
});

test("a scheduled test can still be cancelled without rewriting its schedule", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  await ok(await f.cancel(id));
  const row = await summary(f, id);
  assert.equal(row.phase, "cancelled");
  assert.equal(row.refreshInMs, undefined);
  assert.equal(row.closesAt, iso("11:00"));
  assert.equal((await f.edit(id)).ok, false);
});

test("a test that never opened cannot mark students absent, even after the planned start", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  const path = "tests/" + id;
  for (const close of ["09:30", "10:00"]) {
    f.db.put(path, { ...f.db.get(path).fields, closesAt: time(close) });
    for (const at of ["09:45", "10:01"]) {
      f.at(at);
      assert.equal((await summary(f, id)).phase, "unopened");
      assert.equal((await f.list())[0].state, "unopened");
      assert.equal((await f.start(id)).ok, false);
    }
  }
  await ok(await f.retake(id, "a"));
  await ok(await f.start(id));
  assert.equal((await summary(f, id)).phase, "closed");
  assert.equal((await f.list())[0].state, "resume");
  assert.equal((await f.list("b"))[0].state, "unopened");
});

test("a missing schedule cannot open a test or blame a student", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:15");
  delete f.db.get("tests/" + id).fields.closesAt;
  assert.equal((await summary(f, id)).phase, "invalid");
  assert.equal((await f.list())[0].state, "invalid");
  assert.equal((await f.start(id)).ok, false);
  assert.equal((await f.edit(id)).ok, false);
});

test("closed entry lasts until the last personal deadline, not until the grading job runs", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  f.at("10:50");
  await ok(await f.start(id));
  f.at("10:55");
  await ok(await f.start(id, "b"));
  f.at("11:00");
  const row = await summary(f, id);
  assert.equal(row.phase, "closed");
  assert.equal(row.refreshInMs, 25 * minute);
  assert.equal((await f.list())[0].refreshInMs, 20 * minute);
  assert.equal((await f.list("c"))[0].state, "missed");
  await ok(await f.finish(id, "b"));
  assert.equal((await summary(f, id)).refreshInMs, 20 * minute);
  f.at("11:20");
  assert.equal(
    f.db.get("attempts/" + id + "_a").fields.status.stringValue,
    "active",
  );
  assert.equal((await summary(f, id)).phase, "finished");
  const [pupil] = await f.list();
  assert.equal(pupil.finalizing, true);
  assert.equal(pupil.refreshInMs, 5001);
});

test("manual cutoff respects fixed mode, extra time and makeup attempts across reopening", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:55");
  await ok(await f.start(id));
  f.at("10:56");
  await ok(await f.edit(id));
  assert.equal((await summary(f, id)).phase, "finished");
  assert.equal((await f.list())[0].refreshInMs, 5000);
  await ok(await f.extra(id, 10));
  assert.equal((await summary(f, id)).refreshInMs, 10 * minute);
  assert.equal((await f.list())[0].state, "resume");
  await ok(await f.retake(id, "b"));
  await ok(await f.start(id, "b"));
  assert.equal((await summary(f, id)).refreshInMs, 30 * minute);
  f.at("10:57");
  await ok(await f.edit(id, "11:15"));
  assert.equal((await summary(f, id)).phase, "open");
  await ok(await f.finish(id, "b"));
  f.at("11:15");
  assert.equal((await summary(f, id)).phase, "finished");
  assert.equal((await f.list())[0].state, "done");
});

test("only closed tests need batched active deadline checks at the original read time", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  const base = f.db.get("tests/" + id).fields;
  for (let i = 0; i < 30; i++) f.db.put("tests/" + crypto.randomUUID(), base);
  f.db.put("tests/" + crypto.randomUUID(), {
    ...base,
    teacherId: str("other"),
  });
  f.db.put("tests/" + crypto.randomUUID(), {
    ...base,
    status: str("cancelled"),
  });
  const send = globalThis.fetch;
  const queries = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const q = body.structuredQuery;
    if (q?.from[0].collectionId === "attempts") queries.push(body);
    return send(url, init);
  });
  assert.equal((await ok(await f.all())).length, 32);
  f.at("10:50");
  await ok(await f.all());
  assert.equal(queries.length, 0);
  f.at("11:00");
  const list = await ok(await f.all());
  assert.equal(list.filter((row) => row.phase === "finished").length, 31);
  assert.equal(queries.length, 2);
  const ids = [];
  for (const { structuredQuery: q, readTime } of queries) {
    assert.equal(readTime, iso("11:00"));
    assert.ok(
      q.select.fields.every(
        ({ fieldPath }) =>
          !["score", "answers", "questions"].includes(fieldPath),
      ),
    );
    const [tests, state] = q.where.compositeFilter.filters.map(
      (x) => x.fieldFilter,
    );
    assert.equal(state.value.stringValue, "active");
    ids.push(...tests.value.arrayValue.values.map((v) => v.stringValue));
  }
  assert.deepEqual(
    ids.sort(),
    list
      .filter((r) => r.status === "published")
      .map((r) => r.id)
      .sort(),
  );
});

test("an interrupted or inconsistent active-attempt read never reports a finished test", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  f.at("10:55");
  await ok(await f.start(id));
  f.at("11:00");
  const send = globalThis.fetch;
  const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (
      JSON.parse(init.body).structuredQuery?.from[0].collectionId !== "attempts"
    )
      return response;
    return Response.json([
      ...(await response.json()),
      { error: { status: "UNAVAILABLE" } },
    ]);
  });
  assert.equal((await summary(f, id)).phase, "unverified");
  mock.mock.restore();
  assert.equal((await summary(f, id)).phase, "closed");
  f.db.get("attempts/" + id + "_a").fields.teacherId = str("other");
  assert.equal((await summary(f, id)).phase, "unverified");
});
