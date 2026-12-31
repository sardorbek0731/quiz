import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, req, iso } from "./quiz.mjs";
const { attemptHistory } = await import("../worker/attemptHistory.ts");
const { runGrading } = await import("../worker/grading.ts");

async function fixture(t, mode = "afterAll", timing = "full") {
  const f = await setup(t, mode, "best");
  const id = await f.make(timing);
  const submit = async (uid = "a") => {
    await ok(await f.start(id, uid));
    await ok(await f.answer(id, uid));
    return ok(await f.finish(id, uid));
  };
  const view = async (uid = "a") => ok(await f.start(id, uid, "&result=1"));
  const history = async (uid = "a") =>
    ok(
      await attemptHistory(
        req(id, undefined, "GET", "", f.activeId(id, uid)),
        env,
        "student",
        uid,
      ),
    );
  const row = async (uid = "a") =>
    (await f.results(id)).find((s) => s.uid === uid);
  const fields = () => f.db.get("tests/" + id).fields;
  const record = (n = 1) => f.db.get("resultReleases/" + id + "_" + n)?.fields;
  const verify = async (visible, uid = "a") => {
    const teacher = await row(uid);
    const h = await history(uid);
    const student = await view(uid);
    assert.equal(teacher.released, visible, "teacher list");
    assert.equal(h.items[0].state, visible ? "released" : "pending", "history");
    assert.equal(student.score, visible ? 1 : null, "result");
    for (const reader of [teacher, h, student])
      assert.equal(reader.finalResult?.score ?? null, visible ? 1 : null);
  };
  const duringEdit = (action) => {
    const send = globalThis.fetch;
    let changed = false;
    t.mock.method(globalThis, "fetch", async (url, init) => {
      if (
        !changed &&
        url.endsWith(":commit") &&
        JSON.parse(init.body).writes.some((w) => w.update?.fields?.closesAt)
      ) {
        changed = true;
        await action();
      }
      return send(url, init);
    });
    return () => assert.ok(changed);
  };
  f.at("10:15");
  await submit();
  return {
    ...f,
    id,
    fields,
    record,
    view,
    history,
    row,
    verify,
    duringEdit,
    submit,
  };
}

for (const mode of ["afterClose", "afterAll"]) {
  for (const offset of [-1, 0, 1]) {
    test(
      mode +
        " schedule change committed " +
        offset +
        " ms from cutoff preserves exactly the eligible scores",
      async (t) => {
        const f = await fixture(t, mode);
        await f.submit("b");
        f.at("10:59", 59998);
        const raced = f.duringEdit(async () => {
          f.at("11:00", offset);
          if (mode === "afterClose")
            assert.equal((await f.view()).score, offset < 0 ? null : 1);
          else
            assert.equal(
              (await f.history()).items[0].score,
              offset < 0 ? null : 1,
            );
        });
        const extension = await f.edit(f.id, "12:00");
        raced();
        if (offset < 0) await ok(extension);
        else {
          assert.equal(extension.status, 409);
          assert.equal(f.fields().closesAt.timestampValue, iso("11:00"));
          assert.equal((await f.start(f.id, "c")).ok, false);
          assert.equal(f.record(), undefined);
          await ok(await f.edit(f.id, "12:00"));
        }
        assert.equal(
          f.fields().resultsRound?.integerValue,
          offset >= 0 ? "1" : undefined,
        );
        assert.equal(
          f.record()?.cause.stringValue,
          offset >= 0 ? "reopen" : undefined,
        );
        if (offset >= 0) {
          assert.equal(f.record().closesAt.timestampValue, iso("11:00"));
          assert.equal(
            Date.parse(f.db.get("resultReleases/" + f.id + "_1").updateTime),
            Date.parse(iso("11:00")) + offset,
          );
        }
        f.at("11:05");
        await f.verify(offset >= 0);
        await f.verify(offset >= 0, "b");
        await f.submit("c");
        await f.verify(false, "c");
        f.at("12:01");
        await f.verify(true, "c");
      },
    );
  }
}
for (const surface of ["history", "result", "teacher"]) {
  test(
    surface +
      " cannot release from a stale schedule when a response crosses the old cutoff",
    async (t) => {
      const f = await fixture(t, "afterClose");
      f.at("11:00", -2);
      const send = globalThis.fetch;
      let changed = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const response = await send(url, init);
        const docs = init.body ? JSON.parse(init.body).documents : undefined;
        if (
          !changed &&
          docs?.includes(f.db.get("tests/" + f.id).name) &&
          (surface !== "result" || docs.length === 2)
        ) {
          changed = true;
          f.at("11:00", -1);
          await ok(await f.edit(f.id, "12:00"));
          f.at("11:00", 1);
        }
        return response;
      });
      if (surface === "result") assert.equal((await f.view()).score, null);
      if (surface === "history")
        assert.equal((await f.history()).items[0].score, null);
      if (surface === "teacher") assert.equal((await f.row()).released, false);
      assert.ok(changed);
      await f.verify(false);
    },
  );
}

for (const mode of ["afterAll", "afterClose", "manual"])
  test(
    mode +
      " teacher report never combines the old schedule with later submissions",
    async (t) => {
      const f = await fixture(t, mode);
      f.at("10:45");
      await ok(await f.start(f.id, "b"));
      await ok(await f.answer(f.id, "b"));
      f.at("11:00");
      f.db.snapshot(iso("11:00"));
      const path = "groups/" + f.fields().groupId.stringValue + "/members/b";
      const send = globalThis.fetch;
      let changed = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const res = await send(url, init);
        if (
          !changed &&
          url.endsWith(":batchGet") &&
          JSON.parse(init.body).documents[0].endsWith("/tests/" + f.id)
        ) {
          changed = true;
          f.at("11:00", 100);
          await ok(await f.edit(f.id, "12:00"));
          f.at("11:00", 250);
          await ok(await f.finish(f.id, "b"));
          f.db.put(path, {
            ...f.db.get(path).fields,
            name: { stringValue: "updated" },
          });
        }
        return res;
      });
      const initial = await f.review(f.id);
      assert.ok(changed);
      const b = initial.students.find((r) => r.uid === "b");
      assert.equal(b.state, "active");
      assert.equal(b.name, "b");
      assert.equal(b.finalResult, null);
      assert.equal(initial.canPublish, false);
      const fresh = await f.row("b");
      assert.equal(fresh.name, "updated");
      assert.equal(fresh.state, "submitted");
      await f.verify(false, "b");
    },
  );

test("on-demand grading refreshes the entire teacher report at a new snapshot", async (t) => {
  const f = await fixture(t, "afterAll", "fixed");
  f.at("10:55");
  await ok(await f.start(f.id, "b"));
  f.at("11:00", 5000);
  f.db.snapshot(new Date(Date.now()).toISOString());
  let changed = false;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const res = await send(url, init);
    if (
      !changed &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) => w.update?.fields.score)
    ) {
      changed = true;
      f.at("11:01");
      await ok(await f.edit(f.id, "12:00"));
      await f.submit("c");
    }
    return res;
  });
  const rows = await f.results(f.id);
  assert.ok(changed);
  assert.equal(rows.find((r) => r.uid === "b").score, 0);
  const c = rows.find((r) => r.uid === "c");
  assert.equal(c.state, "submitted");
  assert.equal(c.released, false);
  assert.equal(c.finalResult, null);
  await f.verify(false, "c");
});

test("crossing the cutoff during a teacher read cannot enable publication or analysis", async (t) => {
  const f = await setup(t, "manual", "best", "full");
  const id = await f.make("fixed");
  f.at("10:05");
  await ok(await f.start(id));
  await ok(await f.finish(id));
  f.at("11:00", -10);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const res = await send(url, init);
    if (
      url.endsWith(":batchGet") &&
      JSON.parse(init.body).documents[0].endsWith("/tests/" + id)
    )
      f.at("11:00", 10);
    return res;
  });
  const first = await f.review(id);
  assert.equal(first.manual.revision, null);
  assert.match(first.analysis.reason, /yopilishini/);
  assert.ok((await f.review(id)).manual.revision);
});

test("failed schedule commit leaves the old time and journal intact", async (t) => {
  const f = await fixture(t);
  f.at("11:01");
  const send = globalThis.fetch;
  const offline = t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":commit")
      ? Response.json({}, { status: 503 })
      : send(url, init),
  );
  assert.equal((await f.edit(f.id, "12:00")).status, 500);
  assert.equal(f.fields().closesAt.timestampValue, iso("11:00"));
  assert.equal(f.record(), undefined);
  assert.equal(f.fields().resultsRound, undefined);
  offline.mock.restore();
  await ok(await f.edit(f.id, "12:00"));
  await f.verify(true);
  assert.equal(f.record().resultsRound.integerValue, "1");
});

test("an already stored legacy extension with an interrupted journal survives history reads and a subsequent release", async (t) => {
  const f = await fixture(t);
  f.at("11:00", 1);
  f.db.put("tests/" + f.id, {
    ...f.fields(),
    closesAt: { timestampValue: iso("12:00") },
    scheduleBoundary: {
      mapValue: {
        fields: {
          closesAt: { timestampValue: iso("11:00") },
          nextRound: { integerValue: "1" },
        },
      },
    },
  });
  const send = globalThis.fetch;
  let writes = 0;
  const offline = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) {
      writes++;
      throw new Error("connection lost");
    }
    return send(url, init);
  });
  assert.equal(f.record(), undefined);
  assert.equal(
    f.fields().scheduleBoundary.mapValue.fields.nextRound.integerValue,
    "1",
  );
  await f.verify(true);
  assert.equal(writes, 0);
  offline.mock.restore();
  await f.submit("b");
  await f.verify(false, "b");
  f.at("12:00");
  assert.equal((await f.view("b")).score, 1);
  assert.equal(f.fields().scheduleBoundary, undefined);
  assert.equal(f.fields().resultsRound.integerValue, "2");
  assert.equal(f.record().closesAt.timestampValue, iso("11:00"));
  assert.equal(
    Date.parse(f.record().scheduleChangedAt.timestampValue),
    Date.parse(iso("11:00")) + 1,
  );
  assert.equal(f.record(2).closesAt.timestampValue, iso("12:00"));
  assert.equal(f.record(2).cause.stringValue, "afterAll");
});

test("later edits cannot turn a timely extension into a publication", async (t) => {
  const f = await fixture(t);
  f.at("11:00", -1);
  await ok(await f.edit(f.id, "12:00"));
  f.at("11:01");
  await ok(await f.edit(f.id, "13:00"));
  f.at("12:01");
  await f.verify(false);
  assert.equal(f.record(), undefined);
  assert.equal(f.fields().closedThrough, undefined);
  await ok(await f.edit(f.id, "12:30"));
  await f.verify(false);
  assert.equal(
    f.fields().scheduleBoundary.mapValue.fields.validBefore.timestampValue,
    iso("12:30"),
  );
  f.at("12:30");
  await f.verify(true);
  assert.equal(f.fields().scheduleBoundary, undefined);
  assert.equal(f.record().closesAt.timestampValue, iso("12:30"));
});

test("a crossing never revives an already expired fixed attempt or releases a still waiting group", async (t) => {
  const f = await fixture(t, "afterAll", "fixed");
  f.at("10:59");
  await ok(await f.start(f.id, "b"));
  const raced = f.duringEdit(() => f.at("11:00"));
  assert.equal((await f.edit(f.id, "12:00")).status, 409);
  raced();
  assert.equal((await f.start(f.id, "c")).ok, false);
  await ok(await f.edit(f.id, "12:00"));
  assert.equal((await f.answer(f.id, "b")).status, 410);
  assert.equal((await f.list("b"))[0].state, "done");
  assert.equal(f.fields().closedThrough.timestampValue, iso("11:00"));
  assert.equal((await f.view()).score, null);
  assert.equal(f.record(), undefined);
  await runGrading(env);
  assert.equal(f.db.get("attempts/" + f.id + "_b").fields.score, undefined);
  f.at("11:00", 5000);
  await runGrading(env);
  assert.equal((await f.view("b")).score, null);
  f.at("12:00");
  await f.verify(true);
  assert.equal((await f.view("b")).score, 0);
});
for (const mode of ["afterClose", "afterAll"]) {
  test(
    mode +
      " keeps unviewed legacy grades over ten reopenings without duplicate publications",
    async (t) => {
      const f = await fixture(t, mode);
      const legacy = f.db.get("attempts/" + f.id + "_a").fields;
      delete legacy.resultsRound;
      if (mode === "afterClose") delete f.fields().results;
      for (let i = 0; i < 10; i++) {
        f.at(11 + i + ":00");
        await ok(await f.edit(f.id, 12 + i + ":00"));
        assert.equal(f.fields().resultsRound.integerValue, "1");
        assert.equal(f.record().mode.stringValue, mode);
        assert.equal(f.record().closesAt.timestampValue, iso("11:00"));
        assert.equal(f.record(2), undefined);
      }
      await f.verify(true);
      await f.submit("b");
      await f.verify(false, "b");
      f.at("21:00");
      await ok(await f.edit(f.id, "22:00"));
      await f.verify(true);
      await f.verify(true, "b");
      assert.equal(f.record(2).closesAt.timestampValue, iso("21:00"));
    },
  );
}

test("concurrent viewers publish once and late starts keep the earlier round", async (t) => {
  const f = await fixture(t);
  await f.submit("b");
  f.at("11:00");
  const scores = await Promise.all([f.view(), f.view("b"), f.view()]);
  assert.deepEqual(
    scores.map((r) => r.score),
    [1, 1, 1],
  );
  assert.equal(f.record().cause.stringValue, "afterAll");
  const original = structuredClone(f.record());
  await ok(await f.retake(f.id, "c"));
  await ok(await f.start(f.id, "c"));
  assert.equal(f.record(2), undefined);
  await f.verify(true);
  await ok(await f.edit(f.id, "12:00"));
  await ok(await f.answer(f.id, "c"));
  await ok(await f.finish(f.id, "c"));
  await f.verify(false, "c");
  f.at("12:00");
  await ok(await f.retake(f.id, "a"));
  await ok(await f.start(f.id, "a"));
  const ar = await f.history();
  assert.equal(ar.items[1].state, "released");
  assert.equal(ar.finalResult.score, 1);
  assert.equal(f.record(2).cause.stringValue, "entry");
  assert.deepEqual(f.record(), original);
  await f.verify(true, "c");
  assert.equal(f.record(3), undefined);
});

test("manual publication records only approved batches while reopening and regrading preserve previous visibility", async (t) => {
  const f = await fixture(t, "manual");
  f.at("11:00");
  await ok(await f.release(f.id));
  assert.equal(f.record().cause.stringValue, "manual");
  assert.equal(f.record().count.integerValue, "1");
  const original = structuredClone(f.record());
  await ok(await f.edit(f.id, "12:00"));
  await f.verify(true);
  await f.submit("b");
  f.at("12:00");
  await f.verify(false, "b");
  const { handleKey } = await import("../worker/answerKey.ts");
  const key = await ok(
    await handleKey(req(f.id, undefined, "GET"), env, "owner"),
  );
  const act = async (body) =>
    ok(await handleKey(req(f.id, body), env, "owner"));
  const job = await act({
    action: "preview",
    questionId: key.questions[0].id,
    revision: key.revision,
    correct: ["a"],
    reason: "Kalit tuzatildi",
  });
  const advance = () => act({ action: "advance", jobId: job.id });
  const ready = await advance();
  await act({ action: "confirm", jobId: job.id, revision: ready.revision });
  await advance();
  await advance();
  assert.equal((await f.view()).score, 0);
  assert.equal((await f.history()).finalResult.score, 0);
  assert.equal((await f.view("b")).score, null);
  assert.equal(f.record(2), undefined);
  await ok(await f.release(f.id));
  assert.equal(f.record(2).count.integerValue, "1");
  assert.equal(f.record(2).keyVersion.integerValue, "2");
  assert.deepEqual(f.record(), original);
});

test("one thousand completed sheets require no per-student rewrite or read of every grade", async (t) => {
  const f = await fixture(t);
  const sheet = f.db.get("attempts/" + f.id + "_a").fields;
  for (let i = 1; i < 1000; i++) {
    const student = "student" + i;
    f.db.put("attempts/" + f.id + "_" + student, {
      ...sheet,
      studentId: { stringValue: student },
      attemptId: { stringValue: crypto.randomUUID() },
    });
  }
  f.at("11:01");
  const send = globalThis.fetch;
  const writes = [];
  let ownerPages = 0;
  const monitor = t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith(":commit")) writes.push(...body.writes);
    const q = body.structuredQuery;
    if (q?.from[0].collectionId === "attempts") {
      if (q.orderBy) {
        ownerPages++;
        assert.ok(body.transaction);
        assert.equal(q.limit, 100);
        assert.deepEqual(q.select.fields.map((f) => f.fieldPath).sort(), [
          "attemptId",
          "gradedAt",
          "resultsRound",
          "startedAt",
          "studentId",
          "teacherId",
          "testId",
        ]);
      } else {
        assert.equal(q.limit, 1);
        assert.deepEqual(q.select.fields, [{ fieldPath: "status" }]);
      }
    }
    return send(url, init);
  });
  await ok(await f.edit(f.id, "12:00"));
  monitor.mock.restore();
  assert.equal(ownerPages, 10);
  assert.equal(f.record().count.integerValue, "1000");
  assert.equal(f.record().releasedAt.timestampValue, iso("11:00"));
  assert.equal(writes.length, 5);
  assert.equal(
    writes.filter((w) => w.update.fields.scheduleRevision).length,
    1,
  );
  assert.ok(!writes.some((w) => w.update.name.includes("/attempts/")));
  assert.equal(f.fields().resultsRound.integerValue, "1");
  assert.equal((await f.view()).score, 1);
});

test("afterClose keeps the first score even if another attempt stays active while it is graded during reopening", async (t) => {
  const f = await setup(t, "afterClose", "latest");
  const id = await f.make("full");
  f.at("10:55");
  await ok(await f.start(id, "a"));
  await ok(await f.start(id, "b"));
  f.at("11:00");
  let raced = false;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      assert.equal((await ok(await f.finish(id, "b"))).score, 0);
    }
    return send(url, init);
  });
  const edit = await f.edit(id, "12:00");
  assert.ok(raced);
  if (edit.status === 409) await ok(await f.edit(id, "12:00"));
  else await ok(edit);
  assert.equal((await ok(await f.start(id, "b", "&result=1"))).score, 0);
  assert.equal((await ok(await f.finish(id, "a"))).score, null);
});

test("the first result after a successful submission uses the time the grade was saved", async (t) => {
  const f = await fixture(t, "afterClose");
  f.at("10:59");
  await ok(await f.start(f.id, "b"));
  f.at("11:00", -1);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) f.at("11:00");
    return send(url, init);
  });
  assert.equal((await ok(await f.finish(f.id, "b"))).score, 0);
  await ok(await f.edit(f.id, "12:00"));
  assert.equal((await f.view("b")).score, 0);
});

test("history-only publication never requires a write and an immutable journal entry blocks a conflicting edit", async (t) => {
  const f = await fixture(t);
  f.at("11:00");
  const send = globalThis.fetch;
  const reader = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.ok(
      url.endsWith(":batchGet") ||
        url.endsWith(":runQuery") ||
        url.endsWith(":runAggregationQuery"),
    );
    return send(url, init);
  });
  assert.equal((await f.history()).items[0].score, 1);
  assert.equal(f.fields().resultsRound, undefined);
  assert.equal(f.record(), undefined);
  reader.mock.restore();
  const previous = { cause: { stringValue: "manual" } };
  f.db.put("resultReleases/" + f.id + "_1", previous);
  assert.equal((await f.edit(f.id, "12:00")).status, 409);
  assert.deepEqual(f.record(), previous);
  assert.equal(f.fields().closesAt.timestampValue, iso("11:00"));
  assert.equal(f.fields().resultsRound, undefined);
});

test("an extension cannot overwrite another teacher request or publish a grade early", async (t) => {
  const f = await fixture(t);
  f.at("11:00", -2);
  const raced = f.duringEdit(async () => {
    await ok(await f.edit(f.id, "13:00"));
    f.at("11:00", 1);
  });
  assert.equal((await f.edit(f.id, "12:00")).status, 409);
  raced();
  assert.equal(f.fields().closesAt.timestampValue, iso("13:00"));
  await f.verify(false);
  assert.equal(f.record(), undefined);
});

test("afterAll preserves a history-only release when the last automatic grade races reopening", async (t) => {
  const f = await fixture(t);
  f.at("10:55");
  await ok(await f.start(f.id, "b"));
  f.at("11:26");
  const raced = f.duringEdit(async () => {
    await runGrading(env);
    assert.equal((await f.history()).items[0].state, "released");
  });
  const edit = await f.edit(f.id, "12:00");
  raced();
  if (edit.status === 409) await ok(await f.edit(f.id, "12:00"));
  else await ok(edit);
  await f.verify(true);
  assert.equal((await f.view("b")).score, 0);
});
