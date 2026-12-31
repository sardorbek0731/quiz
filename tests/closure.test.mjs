import test from "node:test";
import assert from "node:assert/strict";
import { setup, req, ok, minute, iso } from "./quiz.mjs";
import { env } from "./firestore.mjs";
const { runGrading } = await import("../worker/grading.ts");
const { controlTest } = await import("../worker/testControl.ts");
const { attemptHistory } = await import("../worker/attemptHistory.ts");

async function fixture(t, mode = "fixed", results = "instant") {
  const f = await setup(t, results);
  const id = await f.make(mode);
  const doc = () => f.db.get("tests/" + id);
  const sheet = (uid = "a") => f.db.get("attempts/" + id + "_" + uid);
  const review = () => f.reviewClose(id).then(ok);
  const confirm = (view, mode) =>
    f.close(id, { mode, confirmation: view[mode] });
  const sync = (uid = "a") => f.start(id, uid, "&sync=1").then(ok);
  const phase = async () =>
    (await ok(await f.all())).find((row) => row.id === id);
  f.at("10:50");
  return { ...f, id, doc, sheet, reviewClose: review, confirm, sync, phase };
}

for (const mode of ["fixed", "full"]) {
  test(
    mode +
      " entry-only closure preserves the original deadline through reopening",
    async (t) => {
      const f = await fixture(t, mode);
      await ok(await f.start(f.id));
      const before = structuredClone(f.sheet());
      f.at("10:55");
      const view = await f.reviewClose();
      assert.equal(view.ordinary, 1);
      assert.equal(view.students[0].name, "a");
      assert.equal(view.students[0].reason, "ordinary");
      assert.equal(
        view.students[0].deadline,
        Date.parse(iso(mode === "fixed" ? "11:00" : "11:20")),
      );
      await ok(await f.confirm(view, "entry"));
      assert.deepEqual(f.sheet(), before);
      assert.equal((await f.phase()).canFinish, true);
      assert.equal((await f.start(f.id, "b")).ok, false);
      await ok(await f.answer(f.id));
      assert.equal(
        (await f.sync()).remaining,
        (mode === "fixed" ? 5 : 25) * minute,
      );
      f.at("10:56");
      await ok(await f.edit(f.id, "12:00"));
      assert.equal(
        (await f.sync()).remaining,
        (mode === "fixed" ? 4 : 24) * minute,
      );
      assert.equal((await ok(await f.start(f.id, "b"))).remaining, 30 * minute);
      f.at("11:00");
      assert.equal((await f.answer(f.id)).ok, mode === "full");
      assert.equal((await f.sync("b")).remaining, 26 * minute);
    },
  );

  test(
    mode +
      " finish protects extra time, personal permissions and the last saved answer",
    async (t) => {
      const f = await fixture(t, mode);
      for (const uid of ["a", "b", "c"]) await ok(await f.start(f.id, uid));
      await ok(await f.extra(f.id, 10));
      await ok(await f.finish(f.id, "c"));
      await ok(await f.retake(f.id, "c"));
      await ok(await f.start(f.id, "c"));
      f.at("10:52");
      const view = await f.reviewClose();
      assert.deepEqual(
        view.students.map((s) => s.reason),
        ["extra", "ordinary", "permission"],
      );
      const a = await f.sync(),
        c = await f.sync("c");
      await ok(await f.answer(f.id, "b"));
      await ok(await f.confirm(view, "finish"));
      assert.equal((await f.phase()).canFinish, false);
      assert.equal((await f.sync()).remaining, a.remaining);
      assert.equal((await f.sync("c")).remaining, c.remaining);
      assert.equal((await f.sync("b")).remaining, 0);
      assert.equal((await f.answer(f.id, "b")).status, 410);
      assert.equal((await f.finish(f.id, "b")).status, 425);
      assert.equal((await f.list("b"))[0].finalizing, true);
      const history = await ok(
        await attemptHistory(
          req(f.id, undefined, "GET", "", f.activeId(f.id, "b")),
          env,
          "student",
          "b",
        ),
      );
      assert.equal(history.items[0].state, "finalizing");
      f.at("10:52", 4999);
      await runGrading(env);
      assert.equal(f.sheet("b").fields.status.stringValue, "active");
      f.at("10:52", 5000);
      await runGrading(env);
      assert.equal(f.sheet("b").fields.score.integerValue, "1");
      assert.equal(
        f.sheet("b").fields.submittedAt.timestampValue,
        iso("10:52"),
      );
      for (const uid of ["a", "c"]) {
        await ok(await f.answer(f.id, uid));
        assert.equal((await ok(await f.finish(f.id, uid))).score, 1);
      }
    },
  );

  test(
    mode +
      " finishing later leaves the entry cutoff and released scores intact",
    async (t) => {
      const f = await fixture(t, mode, "afterClose");
      await ok(await f.start(f.id));
      await ok(await f.start(f.id, "b"));
      await ok(await f.answer(f.id, "b"));
      await ok(await f.finish(f.id, "b"));
      f.at("10:52");
      await ok(await f.closeAs(f.id, "entry"));
      assert.equal((await ok(await f.start(f.id, "b", "&result=1"))).score, 1);
      f.at("10:54");
      const view = await f.reviewClose();
      assert.equal(view.open, false);
      assert.equal(view.entry, undefined);
      await ok(await f.confirm(view, "finish"));
      assert.equal(f.doc().fields.closesAt.timestampValue, iso("10:52"));
      assert.equal((await f.sync()).remaining, 0);
      await ok(await f.edit(f.id, "12:00"));
      assert.equal((await f.sync()).remaining, 0);
      assert.equal((await ok(await f.start(f.id, "c"))).remaining, 30 * minute);
      assert.equal((await ok(await f.start(f.id, "b", "&result=1"))).score, 1);
    },
  );

  test(
    mode + " extra time after an early stop grants only the requested minutes",
    async (t) => {
      const f = await fixture(t, mode);
      await ok(await f.start(f.id));
      f.at("10:51");
      await ok(await f.closeAs(f.id, "finish"));
      await ok(await f.extra(f.id, 2));
      assert.equal((await f.sync()).remaining, 2 * minute);
      f.at("10:52");
      await runGrading(env);
      await ok(await f.answer(f.id));
      assert.equal((await f.sync()).remaining, minute);
      assert.equal((await f.phase()).canFinish, false);
    },
  );
}

test("the review is read-only and cannot authorize another test, teacher or mode", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  const saved = structuredClone(f.doc());
  const view = await f.reviewClose();
  assert.deepEqual(saved, f.doc());
  assert.equal(view.students[0].attemptId, undefined);
  assert.equal(view.students[0].answers, undefined);
  assert.equal((await f.close(f.id, {})).status, 409);
  assert.equal(
    (await f.close(f.id, { preview: true, revision: "other" })).status,
    409,
  );
  assert.equal(
    (await f.close(f.id, { mode: "finish", confirmation: view.entry })).status,
    409,
  );
  const other = await f.make("fixed");
  await ok(await f.start(other));
  assert.equal(
    (await f.close(other, { mode: "finish", confirmation: view.finish }))
      .status,
    409,
  );
  const request = req(
    f.id,
    { action: "close", preview: true, revision: saved.updateTime },
    "PATCH",
  );
  assert.equal((await controlTest(request, env, "another")).status, 404);
  assert.deepEqual(f.doc(), saved);
  await ok(await f.confirm(view, "entry"));
  assert.equal((await f.confirm(view, "finish")).status, 409);
});

for (const change of ["start", "finish", "expire", "extra", "schedule"]) {
  test("confirmation must be repeated after " + change, async (t) => {
    const f = await fixture(t, "full");
    await ok(await f.start(f.id));
    const review = await f.reviewClose();
    if (change === "start") await ok(await f.start(f.id, "b"));
    if (change === "finish") await ok(await f.finish(f.id));
    if (change === "expire") f.at("11:20");
    if (change === "extra") await ok(await f.extra(f.id, 5));
    if (change === "schedule") await ok(await f.edit(f.id, "11:15"));
    const before = structuredClone(f.doc());
    assert.equal((await f.confirm(review, "finish")).status, 409);
    assert.deepEqual(f.doc(), before);
  });
}

for (const change of ["start", "extra"]) {
  test(
    "a concurrent " +
      change +
      " before close commit prevents every close write",
    async (t) => {
      const f = await fixture(t);
      await ok(await f.start(f.id));
      f.at("10:52");
      const view = await f.reviewClose();
      const send = globalThis.fetch;
      let raced = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!raced && url.endsWith(":commit")) {
          raced = true;
          await ok(
            change === "start"
              ? await f.start(f.id, "b")
              : await f.extra(f.id, 10),
          );
        }
        return send(url, init);
      });
      assert.equal((await f.confirm(view, "finish")).status, 409);
      assert.ok(raced);
      assert.equal(f.doc().fields.workClosures, undefined);
      assert.equal(f.doc().fields.closesAt.timestampValue, iso("11:00"));
      assert.equal(
        (await f.sync()).remaining,
        (change === "start" ? 8 : 18) * minute,
      );
    },
  );
}

test("a grant racing a forced stop cannot bring back the previous deadline", async (t) => {
  const f = await fixture(t, "full");
  await ok(await f.start(f.id));
  f.at("10:52");
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      await ok(await f.closeAs(f.id, "finish"));
    }
    return send(url, init);
  });
  assert.equal((await f.extra(f.id, 5)).ok, false);
  assert.equal((await f.sync()).remaining, 0);
  await ok(await f.extra(f.id, 5));
  assert.equal((await f.sync()).remaining, 5 * minute);
});

for (const legacy of [false, true])
  test(
    "a previously checked answer survives a full-time forced finish, legacy=" +
      legacy,
    async (t) => {
      const f = await fixture(t, "full");
      const start = await ok(await f.start(f.id));
      const { saveAnswer } = await import("../worker/attempts.ts");
      const put = () =>
        saveAnswer(
          req(
            f.id,
            {
              questionId: start.questions[0].id,
              optionIds: ["b"],
              ...(!legacy && {
                changeId: crypto.randomUUID(),
                baseRevision: null,
              }),
            },
            "PUT",
            "",
            start.attemptId,
          ),
          env,
          "a",
        );
      const send = globalThis.fetch;
      let closed = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body);
        if (
          !closed &&
          url.endsWith(":batchGet") &&
          body.newTransaction &&
          body.documents.some((p) => p.endsWith("/members/a"))
        ) {
          closed = true;
          f.at("10:55");
          await ok(await f.closeAs(f.id, "finish"));
        }
        return send(url, init);
      });
      f.at("10:55", -150);
      await ok(await put());
      assert.ok(closed);
      assert.equal((await put()).status, 410);
      f.at("10:55", 5000);
      await runGrading(env);
      assert.equal(f.sheet().fields.score.integerValue, "1");
    },
  );

test("a retried legacy save cannot overwrite a newer answer", async (t) => {
  const f = await fixture(t);
  const start = await ok(await f.start(f.id));
  const { saveAnswer } = await import("../worker/attempts.ts");
  const send = globalThis.fetch;
  let other = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!other && url.endsWith(":commit")) {
      other = true;
      await ok(
        await saveAnswer(
          req(
            f.id,
            {
              questionId: start.questions[0].id,
              optionIds: ["a"],
              changeId: crypto.randomUUID(),
              baseRevision: null,
            },
            "PUT",
            "",
            start.attemptId,
          ),
          env,
          "a",
        ),
      );
    }
    return send(url, init);
  });
  assert.equal((await f.answer(f.id)).status, 412);
  assert.deepEqual((await f.sync()).answers[start.questions[0].id], ["a"]);
});

test("permission not yet used survives the decision and supports a full-duration retake", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  await ok(await f.finish(f.id));
  await ok(await f.retake(f.id, "a"));
  await ok(await f.start(f.id, "b"));
  f.at("10:53");
  await ok(await f.closeAs(f.id, "finish"));
  assert.equal((await ok(await f.start(f.id))).remaining, 30 * minute);
  assert.equal((await f.sync("b")).remaining, 0);
  assert.equal((await f.phase()).canFinish, false);
});

test("full-time attempts can be ended after natural entry closure without moving it", async (t) => {
  const f = await fixture(t, "full");
  await ok(await f.start(f.id));
  f.at("11:01");
  await ok(await f.closeAs(f.id, "finish"));
  assert.equal(f.doc().fields.closesAt.timestampValue, iso("11:00"));
  assert.equal((await f.sync()).remaining, 0);
  f.at("11:01", 5000);
  await runGrading(env);
  assert.equal(f.sheet().fields.submittedAt.timestampValue, iso("11:01"));
});

test("interrupted participant or membership reads fail closed", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  const view = await f.reviewClose();
  const before = structuredClone(f.doc());
  const send = globalThis.fetch;
  let fault = "attempts";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const response = await send(url, init);
    if (
      fault === "attempts" &&
      body.structuredQuery?.from[0].collectionId === "attempts"
    )
      return Response.json([
        ...(await response.json()),
        { error: { status: "UNAVAILABLE" } },
      ]);
    if (
      fault === "members" &&
      body.documents?.some((p) => p.endsWith("/members/a"))
    )
      return Response.json((await response.json()).slice(1));
    return response;
  });
  for (fault of ["attempts", "members"]) {
    assert.equal((await f.confirm(view, "finish")).status, 503);
    assert.deepEqual(f.doc(), before);
  }
});

test("an old extra deadline survives a full-time forced finish even with no time revision", async (t) => {
  const f = await fixture(t, "full");
  await ok(await f.start(f.id));
  await ok(await f.start(f.id, "b"));
  f.sheet().fields.deadline = { timestampValue: iso("11:32") };
  const view = await f.reviewClose();
  assert.deepEqual(
    view.students.map((s) => s.reason),
    ["extra", "ordinary"],
  );
  f.at("10:55");
  await ok(await f.confirm(view, "finish"));
  assert.equal((await f.sync()).remaining, 37 * minute);
  assert.equal((await f.sync("b")).remaining, 0);
});

test("the teacher loses the finish action at the last ordinary deadline, not at a protected deadline", async (t) => {
  const f = await fixture(t, "full");
  await ok(await f.start(f.id));
  await ok(await f.start(f.id, "b"));
  await ok(await f.extra(f.id, 10));
  f.at("11:00");
  assert.equal((await f.phase()).canFinish, true);
  assert.equal((await f.phase()).refreshInMs, 20 * minute);
  f.at("11:20");
  assert.equal((await f.phase()).canFinish, false);
  assert.equal((await f.phase()).refreshInMs, 10 * minute);
  assert.equal((await f.close(f.id, { preview: true })).status, 409);
});

test("closing entry immediately after a natural cutoff and reopening keeps the two windows separate", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  f.at("11:00");
  await ok(await f.edit(f.id, "12:00"));
  await ok(await f.start(f.id, "b"));
  await ok(await f.closeAs(f.id, "entry"));
  assert.equal((await f.sync()).remaining, 0);
  assert.equal((await f.answer(f.id)).status, 410);
  assert.equal((await f.sync("b")).remaining, 30 * minute);
  f.at("11:00", 5000);
  await runGrading(env);
  assert.equal(f.sheet().fields.submittedAt.timestampValue, iso("11:00"));
  assert.equal(f.sheet("b").fields.status.stringValue, "active");
});

test("two decisions in a single millisecond do not revive or terminate the wrong cohort", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  await ok(await f.closeAs(f.id, "finish"));
  await ok(await f.edit(f.id, "11:30"));
  await ok(await f.start(f.id, "b"));
  assert.equal((await f.sync()).remaining, 0);
  assert.equal((await f.sync("b")).remaining, 30 * minute);
  await ok(await f.closeAs(f.id, "entry"));
  f.at("10:51");
  assert.equal((await f.sync("b")).remaining, 29 * minute);
  await ok(await f.closeAs(f.id, "finish"));
  assert.equal((await f.sync("b")).remaining, 0);
});

test("a large review reads only timing and identity, then commits without rewriting any answer", async (t) => {
  const f = await fixture(t, "full");
  await ok(await f.start(f.id));
  const group = "groups/" + f.doc().fields.groupId.stringValue + "/members/";
  for (let i = 1; i < 120; i++) {
    const uid = "s" + i;
    f.db.put(group + uid, {
      name: { stringValue: uid },
      status: { stringValue: "approved" },
    });
    f.db.put("attempts/" + f.id + "_" + uid, {
      ...f.sheet().fields,
      studentId: { stringValue: uid },
      attemptId: { stringValue: crypto.randomUUID() },
    });
  }
  const send = globalThis.fetch;
  const reads = [],
    writes = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.structuredQuery) reads.push(body.structuredQuery);
    if (body.writes) writes.push(body.writes);
    return send(url, init);
  });
  const view = await f.reviewClose();
  assert.equal(view.ordinary, 120);
  assert.equal(writes.length, 0);
  await ok(await f.confirm(view, "finish"));
  assert.equal(reads.length, 2);
  for (const query of reads)
    assert.ok(
      query.select.fields.every(
        ({ fieldPath }) => !["answers", "order", "score"].includes(fieldPath),
      ),
    );
  assert.equal(writes.length, 1);
  assert.equal(writes[0].length, 4);
  assert.equal(
    writes[0].filter((w) => w.update.fields.scheduleRevision).length,
    1,
  );
  assert.equal(
    writes[0].some((w) => w.update.name.includes("/attempts/")),
    false,
  );
  assert.equal(
    writes[0].find((w) => w.update.name.includes("/auditLog/")).update.fields
      .stopped.integerValue,
    "120",
  );
});
