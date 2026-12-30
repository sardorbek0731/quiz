import test from "node:test";
import assert from "node:assert/strict";
import { setup, ok, req, iso, minute } from "./quiz.mjs";
import { env } from "./firestore.mjs";

const { controlTest } = await import("../worker/testControl.ts");
const row = (f, id) => f.db.get("tests/" + id);
const change = (f, id, action, time, window = "open") => ({
  action,
  revision: row(f, id).updateTime,
  window,
  closesAt: iso(time),
});
const preview = (f, id, body) =>
  f.schedule(id, { ...body, preview: true }).then(ok);
async function reviewed(f, id, ...args) {
  const body = change(f, id, ...args);
  const { confirmation } = await preview(f, id, body);
  return { ...body, confirmation };
}
async function fixture(t, timing = "fixed", results = "afterClose") {
  const f = await setup(t, results);
  const id = await f.make(timing);
  f.at("10:15");
  return { f, id };
}

test("an older tab cannot replace a later deadline, even if its proposal is still an extension", async (t) => {
  const { f, id } = await fixture(t);
  const old = change(f, id, "extend", "11:15");
  const earlier = await reviewed(f, id, "extend", "11:15");
  const longer = await reviewed(f, id, "extend", "13:00");
  await ok(await f.edit(id, "12:00"));
  const saved = row(f, id);
  for (const request of [
    { ...old, preview: true },
    earlier,
    longer,
    { ...earlier, action: "shorten", revision: saved.updateTime },
  ]) {
    assert.equal((await f.schedule(id, request)).status, 409);
    assert.deepEqual(row(f, id), saved);
  }
  assert.equal(saved.fields.closesAt.timestampValue, iso("12:00"));
});

test("a stale edit cannot undo a teacher closure, and reopening needs a new explicit decision", async (t) => {
  const { f, id } = await fixture(t);
  const stale = await reviewed(f, id, "extend", "12:00");
  await ok(await f.closeAs(id, "entry"));
  const current = change(f, id, "reopen", "12:00", "closed");
  for (const request of [
    stale,
    { action: "extend", closesAt: iso("12:00") },
    { ...current, action: "extend", preview: true },
    current,
    { ...current, confirmation: stale.confirmation },
  ]) {
    assert.equal((await f.schedule(id, request)).status, 409);
    assert.equal((await f.start(id)).ok, false);
  }
  const reopen = await reviewed(f, id, "reopen", "12:00", "closed");
  assert.equal((await f.start(id)).ok, false);
  await ok(await f.schedule(id, reopen));
  assert.equal((await f.schedule(id, reopen)).status, 409);
  await ok(await f.start(id));
});

test("time passing alone invalidates scheduled and open confirmations without a document revision change", async (t) => {
  const f = await setup(t);
  const id = await f.make("full");
  const original = row(f, id);
  const early = await reviewed(f, id, "shorten", "10:20", "scheduled");
  f.at("10:00");
  assert.equal((await f.schedule(id, early)).status, 409);
  const open = await reviewed(f, id, "extend", "11:45");
  f.at("11:00");
  assert.equal((await f.schedule(id, open)).status, 409);
  assert.equal((await f.schedule(id, { ...open, preview: true })).status, 409);
  assert.deepEqual(row(f, id), original);
  assert.equal((await f.list())[0].state, "missed");
});

test("owner, revision, operation, exact target and preview must agree before writing a schedule", async (t) => {
  const { f, id } = await fixture(t);
  const other = await f.make("fixed");
  const saved = row(f, id);
  const body = await reviewed(f, id, "extend", "11:30");
  assert.equal(
    (
      await controlTest(
        req(id, { ...body, preview: true }, "PATCH"),
        env,
        "other",
      )
    ).status,
    404,
  );
  for (const patch of [
    { revision: null },
    { window: "scheduled" },
    { action: "reopen" },
    { action: "shorten", closesAt: iso("10:45") },
    { confirmation: "invalid" },
    { closesAt: iso("11:31") },
    { confirmation: undefined },
  ])
    assert.equal((await f.schedule(id, { ...body, ...patch })).status, 409);
  assert.equal(
    (await f.schedule(other, { ...body, revision: row(f, other).updateTime }))
      .status,
    409,
  );
  const close = await ok(await f.reviewClose(id));
  assert.equal(
    (await f.schedule(id, { ...body, confirmation: close.entry })).status,
    409,
  );
  assert.deepEqual(row(f, id), saved);
  await ok(await f.schedule(id, body));
  assert.equal((await f.schedule(id, body)).status, 409);
});

test("unchanged, wrongly directed, past, invalid or impossibly short deadlines never produce a confirmation", async (t) => {
  const { f, id } = await fixture(t);
  const original = row(f, id);
  for (const [action, closesAt] of [
    ["extend", iso("11:00")],
    ["extend", iso("10:35")],
    ["shorten", iso("11:30")],
    ["shorten", iso("10:15")],
    ["shorten", iso("10:29")],
    ["extend", null],
    ["extend", "2032-11-31T10:00:00Z"],
    ["extend", "2032-10-05T14:00:00+03:00"],
    ["extend", "9999-12-31T23:59:59-05:00"],
  ])
    assert.equal(
      (
        await f.schedule(id, {
          ...change(f, id, action, "12:00"),
          closesAt,
          preview: true,
        })
      ).status,
      400,
    );
  assert.deepEqual(row(f, id), original);
  await ok(await f.edit(id, "10:30"));
});

test("a reviewed fixed deadline tracks affected attempts, but not answer text or answer saves", async (t) => {
  const { f, id } = await fixture(t);
  f.at("10:41");
  await ok(await f.start(id));
  const body = change(f, id, "shorten", "10:50");
  const details = await preview(f, id, body);
  assert.equal(details.affected, 1);
  assert.equal(details.previousClose, iso("11:00"));
  assert.equal(details.groupName, "G");
  assert.equal(JSON.stringify(details).includes(f.activeId(id)), false);
  await ok(await f.start(id, "b"));
  assert.equal(
    (await f.schedule(id, { ...body, confirmation: details.confirmation }))
      .status,
    409,
  );
  const both = await preview(f, id, body);
  assert.equal(both.affected, 2);
  await ok(await f.extra(id, 10));
  assert.equal(
    (await f.schedule(id, { ...body, confirmation: both.confirmation })).status,
    409,
  );
  const last = await preview(f, id, body);
  assert.equal(last.affected, 1);
  await ok(await f.answer(id, "b"));
  await ok(await f.schedule(id, { ...body, confirmation: last.confirmation }));
  f.at("10:50");
  assert.equal((await f.answer(id, "b")).status, 410);
  assert.equal((await ok(await f.start(id))).remaining, 20 * minute);
});

test("the same number of affected students cannot substitute a different attempt", async (t) => {
  const { f, id } = await fixture(t);
  f.at("10:45");
  await ok(await f.start(id));
  const change = await reviewed(f, id, "extend", "11:30");
  await ok(await f.finish(id));
  await ok(await f.start(id, "b"));
  assert.equal((await f.schedule(id, change)).status, 409);
  assert.equal(row(f, id).fields.closesAt.timestampValue, iso("11:00"));
});

test("full-time work survives shortening, reopening and a later extension; every action is distinguishable in the audit", async (t) => {
  const { f, id } = await fixture(t, "full");
  f.at("10:41");
  await ok(await f.start(id));
  const send = globalThis.fetch;
  const log = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(":commit")) {
      const { writes, transaction } = JSON.parse(init.body);
      for (const w of writes)
        if (w.update?.name.includes("/auditLog/")) {
          assert.ok(transaction);
          const { action, previousClose, closesAt, affected } = w.update.fields;
          log.push([
            action.stringValue,
            previousClose.timestampValue,
            closesAt.timestampValue,
            affected.integerValue,
          ]);
        }
    }
    return send(url, init);
  });
  await ok(await f.edit(id, "10:45"));
  f.at("10:46");
  await ok(await f.edit(id, "11:15"));
  await ok(await f.edit(id, "11:30"));
  assert.deepEqual(log, [
    ["test:shorten", iso("11:00"), iso("10:45"), "0"],
    ["test:reopen", iso("10:45"), iso("11:15"), "0"],
    ["test:extend", iso("11:15"), iso("11:30"), "0"],
  ]);
  assert.equal((await ok(await f.start(id))).remaining, 25 * minute);
});

test("a concurrent start after the final review prevents shortening, even with no students in the preview", async (t) => {
  const { f, id } = await fixture(t);
  f.at("10:40");
  const request = await reviewed(f, id, "shorten", "10:50");
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      await ok(await f.start(id));
    }
    return send(url, init);
  });
  assert.equal((await f.schedule(id, request)).status, 409);
  assert.ok(raced);
  assert.equal(row(f, id).fields.closesAt.timestampValue, iso("11:00"));
  assert.equal((await ok(await f.start(id))).remaining, 20 * minute);
});

test("an interrupted impact check leaves the test and previous grades unchanged", async (t) => {
  const { f, id } = await fixture(t);
  const body = await reviewed(f, id, "shorten", "10:45");
  const saved = row(f, id);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery"))
      return Response.json([{ error: { status: "UNAVAILABLE" } }]);
    return send(url, init);
  });
  assert.equal((await f.schedule(id, body)).status, 503);
  assert.deepEqual(row(f, id), saved);
});

test("a shortening that arrives at its new deadline cannot cut off work, publish early, or force grading", async (t) => {
  const { f, id } = await fixture(t);
  f.at("10:42");
  await ok(await f.start(id));
  await ok(await f.start(id, "b"));
  await ok(await f.finish(id, "b"));
  const command = await reviewed(f, id, "shorten", "10:50");
  const send = globalThis.fetch;
  let commits = 0;
  const mock = t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(":commit")) {
      if (++commits === 1) f.at("10:50");
      else return Response.json({}, { status: 503 });
    }
    return send(url, init);
  });
  t.mock.method(console, "warn", () => {});
  assert.equal((await f.schedule(id, command)).status, 409);
  mock.mock.restore();
  assert.equal(commits, 2);
  assert.equal((await ok(await f.all()))[0].phase, "open");
  assert.equal((await f.list("c"))[0].state, "open");
  assert.equal(
    (await ok(await f.start(id, "a", "&sync=1"))).remaining,
    10 * minute,
  );
  f.at("10:51");
  const { runGrading } = await import("../worker/grading.ts");
  await runGrading(env);
  assert.equal(
    (await f.results(id)).find((s) => s.uid === "b").released,
    false,
  );
  await ok(await f.answer(id));
  await ok(await f.edit(id, "11:15"));
  assert.equal((await ok(await f.start(id))).remaining, 21 * minute);
});

test("the commit timestamp protects a scheduled test even if it opens while the change is saving", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:00", -2);
  const body = await reviewed(f, id, "extend", "12:00", "scheduled");
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(":commit")) f.at("10:00");
    return send(url, init);
  });
  assert.equal((await f.schedule(id, body)).status, 409);
  assert.equal(row(f, id).fields.closesAt.timestampValue, iso("11:00"));
  assert.equal((await f.list())[0].state, "open");
});

test("a lost write receipt cannot grant entry after a late extension, even before cleanup", async (t) => {
  const { f, id } = await fixture(t);
  f.at("10:59");
  const command = await reviewed(f, id, "extend", "12:00");
  const send = globalThis.fetch;
  const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) {
      f.at("11:00");
      const saved = await send(url, init);
      assert.ok(saved.ok);
      return Response.json({});
    }
    return send(url, init);
  });
  assert.equal((await f.schedule(id, command)).status, 503);
  mock.mock.restore();
  assert.equal((await f.start(id)).ok, false);
  const [test] = await ok(await f.all());
  assert.equal(test.phase, "finished");
  assert.equal(test.closesAt, iso("11:00"));
  await ok(await f.edit(id, "12:00"));
  await ok(await f.start(id));
});

test("a previously unopened legacy schedule can only be restored explicitly and still observes opening time", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.db.put("tests/" + id, {
    ...row(f, id).fields,
    closesAt: { timestampValue: iso("09:00") },
  });
  const changeRequest = change(f, id, "extend", "11:00", "scheduled");
  assert.equal(
    (await f.schedule(id, { ...changeRequest, preview: true })).status,
    409,
  );
  const body = change(f, id, "reopen", "11:00", "closed");
  const review = await preview(f, id, body);
  assert.equal(review.upcoming, true);
  await ok(
    await f.schedule(id, { ...body, confirmation: review.confirmation }),
  );
  assert.equal((await f.list())[0].state, "upcoming");
  assert.equal((await f.start(id)).ok, false);
  f.at("10:00");
  await ok(await f.start(id));
});

for (const late of [false, true]) {
  test(
    "indexing an older test keeps the effective deadline after a " +
      (late ? "late" : "timely") +
      " schedule write",
    async (t) => {
      const { prepareQuestionIndex } = await import("../worker/questions.ts");
      const { f, id } = await fixture(t);
      delete row(f, id).fields.questionLookupKeys;
      const body = await reviewed(f, id, "extend", "12:00");
      const send = globalThis.fetch;
      const interrupted = t.mock.method(
        globalThis,
        "fetch",
        async (url, init) => {
          if (!url.endsWith(":commit")) return send(url, init);
          if (late) f.at("11:00");
          const saved = await send(url, init);
          return late ? Response.json({}) : saved;
        },
      );
      assert.equal((await f.schedule(id, body)).status, late ? 503 : 200);
      interrupted.mock.restore();
      f.at("11:05");
      const result = await ok(
        await prepareQuestionIndex(req(""), env, "owner"),
      );
      assert.equal(result.prepared, 1);
      assert.equal(result.skipped, 0);
      assert.ok(row(f, id).fields.questionLookupKeys);
      assert.equal(row(f, id).fields.scheduleBoundary, undefined);
      assert.equal(
        row(f, id).fields.closesAt.timestampValue,
        iso(late ? "11:00" : "12:00"),
      );
      assert.equal((await f.list())[0].state, late ? "missed" : "open");
    },
  );
}
