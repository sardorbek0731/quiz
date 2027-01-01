import { bearer } from "./firestore.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { setup, iso, ok, req, reviewedRequest } from "./quiz.mjs";
import { env } from "./firestore.mjs";
const { scheduleHistory } = await import("../worker/scheduleHistory.ts");
const { handleTest } = await import("../worker/tests.ts");

const teacher = "owner";
const text = (stringValue) => ({ stringValue });
const time = (hm) => ({ timestampValue: iso(hm) });
const stored = (f, id) => f.db.get("tests/" + id);
const rev = (f, id) => stored(f, id).updateTime;
const record = (f, id, n) => f.db.get("auditLog/schedule_" + id + "_" + n);
const history = (f, id, before, owner = teacher, revision = rev(f, id)) => {
  const query = new URLSearchParams({ revision });
  if (before !== undefined) query.set("before", String(before));
  return scheduleHistory(req(id, undefined, "GET", "&" + query), env, owner);
};
const page = async (f, id, before) => ok(await history(f, id, before));
const move = (f, id, action) =>
  f.schedule(id, { action, revision: rev(f, id) });
const reviewed = async (f, id, action = "extend", close = "11:30") => {
  const body = {
    action,
    window: "open",
    revision: rev(f, id),
    closesAt: iso(close),
  };
  const { confirmation } = await ok(
    await f.schedule(id, { ...body, preview: true }),
  );
  return { ...body, confirmation };
};
const legacy = async (t) => {
  const f = await setup(t, "instant");
  const { id } = await ok(await f.save("fixed"));
  stored(f, id).fields.status = text("published");
  const add = (action, extra = {}) =>
    f.db.put("auditLog/" + crypto.randomUUID(), {
      testId: text(id),
      teacherId: text(teacher),
      action: text("test:" + action),
      at: time("10:05"),
      ...extra,
    });
  return { f, id, add };
};

test("publication stores the reviewed schedule only on success, with content, keys and test in one commit", async (t) => {
  const f = await setup(t, "instant");
  const { id } = await ok(await f.save("fixed"));
  const request = await reviewedRequest(id, rev(f, id), teacher);
  assert.equal(record(f, id, 1), undefined);
  assert.equal((await history(f, id)).status, 404);
  const send = globalThis.fetch;
  const block = t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(":commit")) {
      const { transaction, writes } = JSON.parse(init.body);
      assert.ok(transaction);
      for (const path of [
        "tests/" + id,
        "testContent/" + id,
        "testKeys/" + id,
        "auditLog/schedule_" + id + "_1",
      ])
        assert.ok(
          writes.some((w) => w.update?.name.endsWith("/" + path)),
          path,
        );
      return Response.json({}, { status: 409 });
    }
    return send(url, init);
  });
  assert.equal((await handleTest(request, env, teacher)).status, 409);
  assert.equal(record(f, id, 1), undefined);
  assert.equal(stored(f, id).fields.scheduleCount, undefined);
  block.mock.restore();
  await ok(await f.publish(id));
  const response = await history(f, id);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.deepEqual(await ok(response), {
    items: [
      {
        action: "publish",
        at: iso("09:00"),
        opensAt: iso("10:00"),
        closesAt: iso("11:00"),
      },
    ],
    next: null,
    legacy: false,
  });
});

test("same title, same clock and a close followed by a reopening preserve the exact sequence and private reasons", async (t) => {
  const f = await setup(t, "afterClose");
  const id = await f.make("fixed"),
    other = await f.make("fixed");
  f.at("10:20");
  const review = await reviewed(f, id);
  assert.equal((await page(f, id)).items.length, 1);
  const change = {
    ...review,
    reason: "  Sinfdagi uzilish  ",
    previousClose: iso("10:00"),
    teacherId: "other",
    at: iso("08:00"),
  };
  await ok(await f.schedule(id, change));
  assert.equal((await f.schedule(id, change)).status, 409);
  await ok(await f.edit(id, "11:15"));
  const close = await ok(await f.reviewClose(id));
  await ok(
    await f.close(id, {
      mode: "entry",
      confirmation: close.entry,
      reason: "  Dars tugadi ",
    }),
  );
  f.at("10:25");
  await ok(await f.edit(id, "12:00"));
  const { items } = await page(f, id);
  assert.deepEqual(
    items.map((e) => [e.action, e.previousClose, e.closesAt, e.reason]),
    [
      ["reopen", iso("10:20"), iso("12:00"), undefined],
      ["close", iso("11:15"), iso("10:20"), "Dars tugadi"],
      ["shorten", iso("11:30"), iso("11:15"), undefined],
      ["extend", iso("11:00"), iso("11:30"), "Sinfdagi uzilish"],
      ["publish", undefined, iso("11:00"), undefined],
    ],
  );
  assert.equal(items[3].at, iso("10:20"));
  assert.equal((await page(f, other)).items.length, 1);
  assert.equal((await history(f, id, undefined, "other")).status, 404);
  assert.equal((await history(f, "bad", undefined, teacher, "")).status, 404);
  for (const data of [
    await f.list(),
    await ok(await f.all()),
    await f.review(id),
  ])
    assert.doesNotMatch(
      JSON.stringify(data),
      /Sinfdagi|Dars tugadi|scheduleCount|scheduleNumber/,
    );
});

test("early finish and closing only admission keep their own counts without inventing a second deadline change", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("full");
  f.at("10:50");
  await ok(await f.start(id));
  f.at("10:55");
  await ok(await f.closeAs(id, "entry"));
  f.at("11:05");
  await ok(await f.closeAs(id, "finish"));
  const [finish, entry] = (await page(f, id)).items;
  assert.deepEqual(finish, {
    action: "finish",
    at: iso("11:05"),
    stopped: 1,
    continuing: 0,
  });
  assert.deepEqual(entry, {
    action: "close",
    at: iso("10:55"),
    previousClose: iso("11:00"),
    closesAt: iso("10:55"),
    stopped: 0,
    continuing: 1,
  });
  assert.equal(stored(f, id).fields.closesAt.timestampValue, iso("10:55"));
});

test("fixed deadlines count affected attempts, simultaneous closing and finishing is one event", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:50");
  await ok(await f.start(id));
  await ok(await f.edit(id, "11:20"));
  await ok(await f.closeAs(id, "finish"));
  const { items } = await page(f, id);
  assert.equal(items.length, 3);
  assert.equal(items[1].affected, 1);
  assert.equal(items[0].stopped, 1);
  assert.equal(items[0].previousClose, iso("11:20"));
  assert.equal(items[0].closesAt, iso("10:50"));
});

test("cancellation, archiving and restoration never claim to reopen or move the deadline", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  await ok(await f.cancel(id, "Boshqa guruh"));
  await ok(await move(f, id, "archive"));
  assert.equal((await page(f, id)).items[0].action, "archive");
  await ok(await move(f, id, "restore"));
  const { items } = await page(f, id);
  assert.deepEqual(
    items.map((e) => e.action),
    ["restore", "archive", "cancel", "publish"],
  );
  assert.equal(items[2].reason, "Boshqa guruh");
  assert.ok(items.slice(0, 3).every((e) => !e.previousClose && !e.closesAt));
  assert.equal(stored(f, id).fields.status.stringValue, "cancelled");
});

test("reason is optional and bounded for both schedule and close, invalid input creates no records", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:15");
  const body = await reviewed(f, id);
  const { entry } = await ok(await f.reviewClose(id));
  for (const reason of [null, {}, 123, "a".repeat(501)]) {
    assert.equal((await f.schedule(id, { ...body, reason })).status, 400);
    assert.equal(
      (await f.close(id, { mode: "entry", confirmation: entry, reason }))
        .status,
      400,
    );
  }
  assert.equal(record(f, id, 2), undefined);
  await ok(await f.schedule(id, { ...body, reason: "x".repeat(500) }));
  const close = await ok(await f.reviewClose(id));
  await ok(
    await f.close(id, {
      mode: "entry",
      confirmation: close.entry,
      reason: "   ",
    }),
  );
  const [closed, extended] = (await page(f, id)).items;
  assert.equal(closed.reason, undefined);
  assert.equal(extended.reason.length, 500);
});

for (const lost of [true, false]) {
  test(
    "a late write never appears as an accepted change even after cleanup or a later edit, lost reply=" +
      lost,
    async (t) => {
      const f = await setup(t, "afterClose");
      const id = await f.make("fixed");
      f.at("10:50");
      const change = await reviewed(f, id);
      const send = globalThis.fetch;
      const delay = t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!url.endsWith(":commit")) return send(url, init);
        f.at("11:00");
        const response = await send(url, init);
        return lost ? Response.json({}) : response;
      });
      assert.equal((await f.schedule(id, change)).status, lost ? 503 : 409);
      delay.mock.restore();
      const result = (await page(f, id)).items[0];
      assert.equal(result.action, "late");
      assert.equal(result.previousClose, iso("11:00"));
      assert.equal(result.closesAt, undefined);
      f.at("11:05");
      await ok(await f.edit(id, "12:00"));
      const { items } = await page(f, id);
      assert.deepEqual(
        items.map((e) => e.action),
        ["reopen", "late", "publish"],
      );
      assert.equal(items[0].previousClose, iso("11:00"));
    },
  );
}

test("the list does not read history, numbered pages only read the requested test and up to ten events each", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:05");
  const deadlines = [iso("11:00")];
  for (let i = 1; i <= 21; i++) {
    const close = "11:" + String(i).padStart(2, "0");
    await ok(await f.edit(id, close));
    deadlines.push(iso(close));
  }
  const send = globalThis.fetch;
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    requests.push(JSON.parse(init.body));
    return send(url, init);
  });
  await ok(await f.all());
  assert.doesNotMatch(JSON.stringify(requests), /auditLog/);
  requests.length = 0;
  const first = await page(f, id);
  const second = await page(f, id, first.next);
  const third = await page(f, id, second.next);
  assert.deepEqual([first.next, second.next, third.next], [13, 3, null]);
  assert.deepEqual(
    [...first.items, ...second.items, ...third.items].map((i) => i.closesAt),
    deadlines.reverse(),
  );
  assert.deepEqual(
    requests.map((r) => r.documents.length),
    [1, 10, 1, 10, 1, 2],
  );
  for (const r of [requests[1], requests[3], requests[5]]) {
    assert.equal(r.readTime, iso("10:05"));
    assert.ok(
      r.documents.every((s) => s.includes("/auditLog/schedule_" + id + "_")),
    );
  }
  for (const invalid of [0, 1, "", 2.5, "...", "02", 23]) {
    assert.equal((await history(f, id, invalid)).status, 400);
  }
  const old = rev(f, id);
  await ok(await f.edit(id, "11:32"));
  assert.equal((await history(f, id, first.next, teacher, old)).status, 409);
});

test("concurrent confirmations cannot overwrite a sibling event or advance the counter twice", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:01");
  const body = await reviewed(f, id);
  const responses = await Promise.all(
    ["one", "two"].map((reason) => f.schedule(id, { ...body, reason })),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const { items } = await page(f, id);
  assert.equal(items.length, 2);
  assert.equal(items[0].reason, responses[0].ok ? "one" : "two");
  assert.equal(record(f, id, 3), undefined);
});

test("legacy history only includes the owner's schedule records, keeps known dates and never guesses publication or change direction", async (t) => {
  const { f, id, add } = await legacy(t);
  f.at("10:05");
  assert.deepEqual(await page(f, id), { items: [], legacy: true, next: null });
  add("extend");
  add("close", {
    closeMode: text("finish"),
    stopped: { integerValue: "2" },
    continuing: { integerValue: "1" },
  });
  add("cancel", { teacherId: text("other"), reason: text("secret") });
  add("cancel", { testId: text(crypto.randomUUID()), reason: text("wrong") });
  add("other", { reason: text("ignored") });
  add("shorten", {
    at: time("10:05"),
    previousClose: time("11:15"),
    closesAt: time("11:00"),
    validBefore: time("11:00"),
    affected: { integerValue: "2" },
    answers: text("hidden"),
  });
  f.at("10:10");
  await ok(await f.edit(id, "11:30"));
  const result = await page(f, id);
  assert.equal(result.legacy, true);
  assert.deepEqual(
    result.items.map((e) => e.action),
    ["extend", "shorten", "legacyClose", "change"],
  );
  assert.deepEqual(result.items[1], {
    action: "shorten",
    at: iso("10:05"),
    previousClose: iso("11:15"),
    closesAt: iso("11:00"),
    affected: 2,
  });
  assert.equal(result.items[2].stopped, 2);
  assert.equal(result.items[2].continuing, 1);
  assert.equal(result.items[2].previousClose, undefined);
  assert.equal(result.items[3].previousClose, undefined);
  assert.doesNotMatch(
    JSON.stringify(result),
    /secret|wrong|ignored|hidden|teacherId|testId/,
  );
});

test("older events remain available without a combined Firestore index, partial streams are rejected", async (t) => {
  const { f, id, add } = await legacy(t);
  f.at("10:05");
  add("extend");
  add("cancel", { reason: text("Izoh") });
  const send = globalThis.fetch;
  let fail = false,
    attempts = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery")) {
      const { structuredQuery: q, readTime } = JSON.parse(init.body);
      assert.equal(readTime, iso("10:05"));
      attempts++;
      const filters = q.where.compositeFilter.filters;
      if (filters.some((x) => x.fieldFilter.op === "IN"))
        return Response.json(
          {
            error: {
              status: "FAILED_PRECONDITION",
              message: "The query requires an index",
            },
          },
          { status: 400 },
        );
      if (fail) return Response.json([{ error: { code: 13 } }]);
    }
    return send(url, init);
  });
  const { items } = await page(f, id);
  assert.equal(items.length, 2);
  assert.ok(attempts > 1);
  fail = true;
  assert.equal((await history(f, id)).status, 503);
});

test("a missing, unrelated, corrupted or partial page is never served as complete", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  await ok(await f.edit(id, "11:22"));
  const doc = record(f, id, 2);
  const original = structuredClone(doc.fields);
  for (const bad of [
    { teacherId: text("other") },
    { testId: text("wrong") },
    { action: text("test:other") },
    { scheduleNumber: { integerValue: "99" } },
    { closesAt: time("10:55") },
    { validBefore: time("n/a") },
    { affected: text("invalid") },
  ]) {
    doc.fields = { ...original, ...bad };
    assert.equal((await history(f, id)).status, 503);
  }
  doc.fields = original;
  const send = globalThis.fetch;
  const interrupt = t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (!JSON.parse(init.body).documents?.some((p) => p.includes("/auditLog/")))
      return response;
    const rows = await response.json();
    return Response.json(rows.slice(1));
  });
  assert.equal((await history(f, id)).status, 503);
  interrupt.mock.restore();
  stored(f, id).fields.scheduleCount = { integerValue: "3" };
  assert.equal((await history(f, id)).status, 503);
});

test("a corrupt counter or occupied slot cannot overwrite history or apply a partial edit", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:05");
  const body = await reviewed(f, id);
  const test = stored(f, id);
  const original = structuredClone(record(f, id, 1));
  for (const value of ["0", "bad", "9007199254740991"]) {
    test.fields.scheduleCount = { integerValue: value };
    assert.equal((await f.schedule(id, body)).status, 503);
    assert.equal(stored(f, id).fields.closesAt.timestampValue, iso("11:00"));
  }
  delete test.fields.scheduleCount;
  assert.equal((await history(f, id)).status, 503);
  assert.equal((await f.schedule(id, body)).status, 409);
  assert.deepEqual(record(f, id, 1), original);
  assert.equal(stored(f, id).fields.closesAt.timestampValue, iso("11:00"));
  assert.equal(record(f, id, 2), undefined);
});

test("schedule history route requires the owning teacher even with the correct revision", async (t) => {
  const { default: worker } = await import("../worker/index.ts");
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  const url =
    "https://quiz.invalid/api/teacher/schedule-history?" +
    new URLSearchParams({ id, revision: rev(f, id) });
  let uid = "a",
    role = "student";
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (path, init) => {
    if (path.startsWith("https://identitytoolkit.googleapis.com/"))
      return Response.json({ users: [{ localId: uid, validSince: "1" }] });
    if (path.endsWith("/users/" + uid))
      return Response.json({ fields: { role: text(role) } });
    return send(path, init);
  });
  const load = () =>
    worker.fetch(
      new Request(url, { headers: { Authorization: bearer(uid) } }),
      env,
    );
  assert.equal((await worker.fetch(new Request(url), env)).status, 401);
  assert.equal((await load()).status, 401);
  role = "teacher";
  assert.equal((await load()).status, 404);
  uid = teacher;
  assert.equal((await ok(await load())).items[0].action, "publish");
});
