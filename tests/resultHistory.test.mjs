import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, req, ok, iso } from "./quiz.mjs";
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { recordResultView } = await import("../worker/resultViews.ts");
const { openAnalysis } = await import("../worker/analysisRelease.ts");
const { listStudentTests } = await import("../worker/studentTests.ts");
const { resultReceipt } = await import("../src/shared/scorePolicy.ts");

async function fixture(t, mode = "manual", policy = "latest") {
  const f = await setup(t, mode, policy, "full");
  const id = await f.make("full");
  f.at("10:15");
  const submit = async (uid = "a") => {
    await ok(await f.start(id, uid));
    await ok(await f.answer(id, uid));
    return ok(await f.finish(id, uid));
  };
  const first = await submit();
  const current = () => f.activeId(id);
  const read = (
    query = "",
    role = "student",
    uid = role === "teacher" ? "owner" : "a",
  ) =>
    attemptHistory(req(id, undefined, "GET", query, current()), env, role, uid);
  const open = () =>
    attemptHistory(
      req(id, undefined, "POST", "&confirmRelease=1", current()),
      env,
      "student",
      "a",
    ).then(ok);
  const events = async (role = "student", page, extra = "") => {
    const student = role === "teacher" ? "&studentId=a" : "";
    page ??= await ok(await read(student, role));
    return read(
      student +
        "&events=1&revision=" +
        encodeURIComponent(page.revision) +
        extra,
      role,
    );
  };
  const view = (
    kind = "result",
    resultId = current(),
    version = 1,
    attempt = current(),
    uid = "a",
  ) =>
    recordResultView(
      req(id, { kind, resultId, version }, "POST", "", attempt),
      env,
      uid,
    );
  const notices = async () => (await f.list())[0].notices ?? [];
  const stored = () => f.db.get("resultViews/" + id + "_a");
  const rounds = (more = "") => read("&releases=1" + more, "teacher").then(ok);
  return {
    ...f,
    id,
    current,
    submit,
    first,
    read,
    open,
    events,
    view,
    notices,
    stored,
    rounds,
  };
}

for (const mode of ["instant", "manual", "afterAll", "afterClose"])
  test(
    mode +
      " separates grading, access, round recording and first successful display",
    async (t) => {
      const f = await fixture(t, mode);
      const instant = mode === "instant";
      assert.deepEqual(await f.notices(), instant ? ["result"] : []);
      if (!instant) {
        assert.equal((await f.view()).status, 412);
        assert.deepEqual((await ok(await f.events())).items, []);
      }
      f.at("11:05");
      if (mode === "manual") await ok(await f.release(f.id));
      assert.deepEqual(await f.notices(), ["result"]);
      assert.equal(f.stored(), undefined);
      await f.open();
      assert.equal(f.stored(), undefined);
      if (mode === "afterClose" || mode === "afterAll") {
        f.at("11:23");
        await ok(await f.edit(f.id, "12:00"));
      }
      const { items, seen } = await ok(await f.events());
      assert.equal(seen, undefined);
      assert.equal(items.length, 1);
      assert.equal(items[0].gradedAt, iso("10:15"));
      const when = instant ? "10:15" : mode === "manual" ? "11:05" : "11:00";
      assert.equal(Date.parse(items[0].releasedAt), Date.parse(iso(when)));
      const rounds = await f.rounds();
      assert.equal(rounds.mode, mode);
      assert.equal(rounds.items.length, instant ? 0 : 1);
      if (!instant) {
        assert.equal(
          Date.parse(rounds.items[0].releasedAt),
          Date.parse(iso(when)),
        );
        if (mode !== "afterClose") assert.equal(rounds.items[0].count, 1);
      }
      f.at("11:30");
      await ok(await f.view());
      assert.deepEqual(await f.notices(), []);
      const saved = f.stored();
      f.at("11:31");
      await ok(await f.view());
      assert.deepEqual(f.stored(), saved);
      assert.equal((await ok(await f.events("teacher"))).seen.at, iso("11:30"));
      assert.equal((await ok(await f.events())).seen, undefined);
      assert.deepEqual((await ok(await f.events())).items, items);
    },
  );

test("opening the dashboard never grades an active peer or records a view", async (t) => {
  const f = await fixture(t, "afterAll");
  const dashboard = () => listStudentTests(env, "a", true).then(ok);
  const record = () => f.db.get("resultReleases/" + f.id + "_1");
  f.at("10:55");
  await ok(await f.start(f.id, "b"));
  f.at("11:02");
  assert.equal((await dashboard())[0].notices, undefined);
  assert.equal(record(), undefined);
  assert.equal(
    f.db.get("attempts/" + f.id + "_b").fields.status.stringValue,
    "active",
  );
  await ok(await f.finish(f.id, "b"));
  assert.equal(record().fields.count.integerValue, "2");
  assert.equal(f.stored(), undefined);
});

test("only the first dashboard opening confirms a ready afterAll round", async (t) => {
  const f = await fixture(t, "afterAll");
  const dashboard = () => listStudentTests(env, "a", true).then(ok);
  const record = () => f.db.get("resultReleases/" + f.id + "_1");
  await f.submit("b");
  f.at("11:02");
  assert.deepEqual(await f.notices(), ["result"]);
  assert.equal(record(), undefined);
  let checked = 0;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const q = JSON.parse(init.body).structuredQuery;
    if (q?.from[0].collectionId === "attempts" && q.orderBy) checked++;
    return send(url, init);
  });
  assert.deepEqual((await dashboard())[0].notices, ["result"]);
  assert.equal(checked, 1);
  assert.equal(record().fields.count.integerValue, "2");
  assert.deepEqual((await dashboard())[0].notices, ["result"]);
  assert.equal(checked, 1);
  assert.equal(f.stored(), undefined);
});

test("afterAll waits for peers and records the last grade rather than a later read", async (t) => {
  const f = await fixture(t, "afterAll");
  f.at("10:55");
  await ok(await f.start(f.id, "b"));
  f.at("11:02");
  assert.deepEqual(await f.notices(), []);
  f.at("11:07");
  await ok(await f.finish(f.id, "b"));
  f.at("11:20");
  await f.open();
  const [row] = (await f.rounds()).items;
  assert.equal(row.releasedAt, iso("11:07"));
  assert.equal(row.count, 2);
  assert.equal((await ok(await f.events())).items[0].releasedAt, iso("11:07"));
});

test("a result, an analysis and concurrent receipts have independent markers", async (t) => {
  const f = await fixture(t, "instant");
  assert.equal((await f.view("analysis")).status, 404);
  f.at("11:02");
  await ok(
    await openAnalysis(
      req(f.id, (await f.review(f.id)).analysis),
      env,
      "owner",
    ),
  );
  assert.deepEqual(await f.notices(), ["result", "analysis"]);
  const both = await Promise.all([f.view(), f.view("analysis")]);
  for (const res of both) await ok(res);
  assert.deepEqual(await f.notices(), []);
  assert.ok(f.stored().fields.analysisViewedAt);
  assert.ok(f.stored().fields.viewedAt);
});

test("an old device cannot clear a retake or another student's notice", async (t) => {
  const f = await fixture(t, "instant");
  const first = f.current();
  await ok(await f.view());
  f.at("11:01");
  await ok(await f.retake(f.id, "a"));
  await f.submit();
  assert.deepEqual(await f.notices(), ["result", "source"]);
  assert.equal((await f.view("result", first, 1, first)).status, 412);
  assert.equal((await f.view("result", first)).status, 412);
  assert.equal(
    (await f.view("result", f.current(), 1, f.current(), "b")).status,
    404,
  );
  assert.deepEqual(await f.notices(), ["result", "source"]);
  assert.equal((await f.read("&releases=1")).status, 404);
  assert.equal((await f.read("&releases=1", "teacher", "another")).status, 404);
  assert.equal((await f.read("&events=1&studentId=b&revision=x")).status, 404);
  const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  f.db.get("groups/" + group + "/members/a").fields.status.stringValue =
    "blocked";
  assert.equal((await f.view()).status, 404);
  assert.equal((await f.read()).status, 404);
  assert.equal(f.stored().fields.resultId.stringValue, first);
});

test("a late manual release doesn't acknowledge the next result or disclose an unreleased archive", async (t) => {
  const f = await fixture(t);
  f.at("11:02");
  await ok(await f.retake(f.id, "a"));
  await f.submit();
  await ok(await f.release(f.id));
  const second = f.current();
  await ok(await f.retake(f.id, "a"));
  await f.submit();
  const h = await f.open();
  assert.equal(h.receipt.resultId, second);
  const { items } = await ok(await f.events());
  assert.deepEqual(
    items.map((i) => i.number),
    [2],
  );
  assert.equal((await f.view()).status, 412);
  await ok(await f.view("result", second));
  assert.deepEqual(await f.notices(), []);
  await ok(await f.release(f.id));
  assert.equal((await f.view("result", second)).status, 412);
  assert.equal((await f.events("student", h)).status, 412);
  assert.deepEqual(await f.notices(), ["result", "source"]);
  assert.deepEqual(
    (await ok(await f.events())).items.map((i) => i.round),
    [2, 1],
  );
});

test("unknown grading time stays unknown, even with a later round timestamp", async (t) => {
  const f = await fixture(t, "afterAll");
  delete f.db.get("attempts/" + f.id + "_a").fields.gradedAt;
  f.at("11:05");
  await f.open();
  const [row] = (await ok(await f.events())).items;
  assert.equal(row.gradedAt, undefined);
  assert.equal(row.releasedAt, undefined);
  const [record] = (await f.rounds()).items;
  assert.equal(record.releasedAt, undefined);
  assert.ok(record.recordedAt);
});

test("a pending retake does not acknowledge a different, unseen grade when the first attempt still wins", async (t) => {
  const f = await fixture(t, "manual", "best");
  f.at("11:01");
  await ok(await f.release(f.id));
  await ok(await f.retake(f.id, "a"));
  await ok(await f.start(f.id));
  const second = await ok(await f.finish(f.id));
  assert.deepEqual(resultReceipt(second), {
    resultId: f.first.attemptId,
    version: 1,
  });
  await ok(await f.release(f.id));
  await ok(await f.retake(f.id, "a"));
  const third = await f.submit();
  assert.equal(third.score, null);
  assert.equal(third.finalResult.attemptId, f.first.attemptId);
  assert.equal(third.previousResult.attemptId, second.attemptId);
  assert.equal(resultReceipt(third), undefined);
  assert.deepEqual(await f.notices(), ["result"]);
  const page = await f.open();
  assert.equal(page.receipt.resultId, second.attemptId);
  assert.equal(
    page.items.find((row) => row.attemptId === second.attemptId).score,
    0,
  );
  await ok(await f.view("result", page.receipt.resultId));
  assert.deepEqual(await f.notices(), []);
  await ok(await f.release(f.id));
  const latest = await ok(await f.start(f.id, "a", "&result=1"));
  assert.deepEqual(resultReceipt(latest), {
    resultId: third.attemptId,
    version: 1,
  });
});

test("a past view never reads as a confirmation of a new release", async (t) => {
  const f = await fixture(t, "instant");
  await ok(await f.view());
  assert.equal((await ok(await f.events("teacher"))).seen.current, true);
  f.at("11:01");
  await ok(await f.retake(f.id, "a"));
  await f.submit();
  const previous = (await ok(await f.events("teacher"))).seen;
  assert.equal(previous.current, false);
  assert.equal(previous.attemptId, f.first.attemptId);
  await ok(await f.view());
  const latest = (await ok(await f.events("teacher"))).seen;
  assert.equal(latest.current, true);
  assert.equal(latest.attemptId, f.current());
});

test("round and attempt pages are bounded and pinned to a revision", async (t) => {
  const f = await fixture(t);
  f.at("11:01");
  await ok(await f.release(f.id));
  for (let i = 2; i <= 12; i++) {
    f.at("11:" + String(i).padStart(2, "0"));
    await ok(await f.retake(f.id, "a"));
    await f.submit();
    await ok(await f.release(f.id));
  }
  const h = await f.open();
  const first = await ok(await f.events("student", h));
  assert.equal(first.nextCursor, "0");
  assert.deepEqual(
    first.items.map((r) => r.round),
    [12, 11],
  );
  const second = await ok(await f.events("student", h, "&cursor=0"));
  assert.equal(second.nextCursor, null);
  assert.equal(second.items.length, 10);
  const periods = await f.rounds();
  assert.equal(periods.items.length, 10);
  const more =
    "&cursor=" +
    periods.nextCursor +
    "&revision=" +
    encodeURIComponent(periods.revision);
  assert.deepEqual(
    (await f.rounds(more)).items.map((i) => i.number),
    [2, 1],
  );
  await ok(await f.retake(f.id, "a"));
  await f.submit();
  await ok(await f.release(f.id));
  assert.equal((await f.read("&releases=1" + more, "teacher")).status, 412);
  assert.equal((await f.events("student", h, "&cursor=0")).status, 412);
});
