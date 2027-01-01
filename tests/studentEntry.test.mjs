import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { env } from "./firestore.mjs";
import { minute, ok, req, setup, transferAttempt } from "./quiz.mjs";
import { studentEntry } from "../src/features/student/studentEntry.ts";

const { startAttempt } = await import("../worker/attempts.ts");

async function fixture(t, kind = "ordinary") {
  const f = await setup(t, "instant", "best");
  const id = await f.make("fixed");
  f.at("10:05");
  if (kind === "retake") {
    await ok(await f.start(id));
    await ok(await f.answer(id));
    await ok(await f.finish(id));
  }
  const previous = f.activeId(id);
  if (kind !== "ordinary") {
    f.at("11:00");
    await ok(await f.retake(id, "a", { hours: 1 }));
    f.at("11:59");
  }
  const preview = await ok(await f.start(id, "a", "&preview=1"));
  const requestId = crypto.randomUUID();
  const send = (options = {}) => {
    const {
      check,
      key = requestId,
      device = "phone",
      revision = preview.startRevision,
      query = "",
    } = options;
    const request = req(
      id,
      undefined,
      "POST",
      query + (check ? "&checkStart=1" : ""),
    );
    request.headers.set("X-Start-Request", key);
    request.headers.set("X-Device", device);
    if (!check) request.headers.set("X-Start-Revision", revision);
    return startAttempt(request, env, "a");
  };
  const attempt = () => f.db.get("attempts/" + id + "_a");
  const slot = () => f.db.get("permissions/" + id + "_a");
  return { ...f, id, previous, preview, requestId, send, attempt, slot };
}

for (const kind of ["ordinary", "makeup", "retake"]) {
  test(
    kind +
      " concurrent confirmations share one attempt, one deadline and one permission use",
    async (t) => {
      const f = await fixture(t, kind);
      assert.equal((await f.send({ check: true })).status, 412);
      assert.equal(f.activeId(f.id), f.previous);
      const replies = await Promise.all([f.send(), f.send()]);
      for (const r of replies) {
        assert.equal(r.headers.get("X-Start-Request"), f.requestId);
        assert.match(r.headers.get("Cache-Control"), /no-store/);
      }
      const [first, duplicate] = await Promise.all(replies.map(ok));
      assert.deepEqual(duplicate, first);
      assert.equal(first.attemptNumber, f.previous ? 2 : 1);
      assert.equal(first.attemptId, f.activeId(f.id));
      assert.equal(first.remaining, 30 * minute);
      if (f.previous) {
        assert.equal(first.previousResult.attemptId, f.previous);
        assert.equal(first.previousResult.score, 1);
        assert.equal(
          f.db.get("attemptHistory/" + f.previous).fields.retakePermissionId
            .stringValue,
          f.preview.permissionId,
        );
      }
      if (kind !== "ordinary") {
        assert.equal(f.slot().fields.status.stringValue, "used");
        assert.equal(f.slot().fields.attemptId.stringValue, first.attemptId);
      }

      await ok(await f.answer(f.id));
      f.at(kind === "ordinary" ? "10:08" : "12:02");
      const stamp = f.attempt().updateTime;
      const used = f.slot()?.updateTime;
      const before = fetch.mock.calls.length;
      for (const check of [false, true]) {
        const current = await ok(await f.send({ check }));
        assert.equal(current.attemptId, first.attemptId);
        assert.equal(current.remaining, 27 * minute);
        assert.deepEqual(current.questions, first.questions);
        assert.deepEqual(current.answers[first.questions[0].id], ["b"]);
        assert.deepEqual(current.finalResult, first.finalResult);
      }
      assert.ok(
        fetch.mock.calls
          .slice(before)
          .every(({ arguments: [url] }) => !url.endsWith(":commit")),
      );
      assert.equal(f.attempt().updateTime, stamp);
      assert.equal(f.slot()?.updateTime, used);
    },
  );
}

test("recovery cannot take over another device, a different start, or a removed membership", async (t) => {
  const f = await fixture(t);
  await ok(await f.send());
  for (const options of [
    { key: crypto.randomUUID() },
    { revision: "wrong" },
    { check: true, key: crypto.randomUUID() },
    { key: "" },
    { device: "" },
    { query: "&preview=1" },
    { query: "&resume=1" },
    { query: "&checkStart=1" },
    { query: "&result=1" },
    { query: "&sync=1" },
  ])
    assert.equal((await f.send(options)).status, 412);
  assert.equal((await f.send({ device: "laptop" })).status, 409);
  assert.equal(f.attempt().fields.deviceId.stringValue, "phone");
  const move = req(f.id, undefined, "POST", "&resume=1", f.activeId(f.id));
  move.headers.set("X-Device", "laptop");
  assert.equal((await startAttempt(move, env, "a")).status, 409);
  await ok(await transferAttempt(f.id, f.activeId(f.id), "laptop"));
  assert.equal((await f.send({ check: true })).status, 409);
  assert.equal((await f.send()).status, 409);
  assert.equal(f.attempt().fields.deviceId.stringValue, "laptop");
  f.db.get(
    "groups/" + f.preview.groupId + "/members/a",
  ).fields.status.stringValue = "removed";
  assert.equal((await f.send({ check: true, device: "laptop" })).status, 404);
});

test("a late start cannot submit, reuse a fresh permission or reopen an archived attempt", async (t) => {
  const f = await fixture(t);
  const first = await ok(await f.send());
  await ok(await f.finish(f.id));
  await ok(await f.retake(f.id, "a"));
  for (const check of [true, false])
    assert.equal((await f.send({ check })).status, 409);
  assert.equal(f.slot().fields.status.stringValue, "available");
  const second = await ok(await f.start(f.id));
  assert.notEqual(second.attemptId, first.attemptId);
  for (const check of [true, false])
    assert.equal((await f.send({ check })).status, 412);
  assert.equal(f.activeId(f.id), second.attemptId);
});

test("a check after the deadline neither resets the timer nor triggers grading", async (t) => {
  const f = await fixture(t);
  await ok(await f.send());
  f.at("10:45");
  const stamp = f.attempt().updateTime;
  assert.equal((await f.send({ check: true })).status, 409);
  assert.equal(f.attempt().updateTime, stamp);
  assert.equal(f.attempt().fields.status.stringValue, "active");
});

test("a lost start reply triggers only a read of the same confirmation", async (t) => {
  const f = await fixture(t, "retake");
  const calls = [];
  const entry = studentEntry(async (path, init) => {
    const request = new Request("https://quiz.invalid" + path, init);
    request.headers.set("X-Device", "phone");
    calls.push(request);
    const response = await startAttempt(request, env, "a");
    if (calls.length > 1) return response;
    await ok(response);
    f.at("12:01");
    throw new Error("response lost");
  });
  const checking = t.mock.fn();
  const result = await entry.confirm(f.preview, checking);
  assert.equal(checking.mock.callCount(), 1);
  assert.equal(calls.length, 2);
  assert.equal(
    calls[0].headers.get("X-Start-Request"),
    calls[1].headers.get("X-Start-Request"),
  );
  assert.equal(calls[1].headers.has("X-Start-Revision"), false);
  assert.match(calls[1].url, /checkStart=1/);
  assert.equal(result.data.attemptId, f.activeId(f.id));
  assert.equal(result.data.remaining, 28 * minute);
  assert.equal(result.data.previousResult.attemptId, f.previous);
});

test("a lost outbound request cannot create an attempt from the automatic check", async (t) => {
  const f = await fixture(t, "makeup");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const entry = studentEntry(async (path, init) => {
    if (++calls === 1) throw new Error("offline");
    const request = new Request("https://quiz.invalid" + path, init);
    request.headers.set("X-Device", "phone");
    return startAttempt(request, env, "a");
  });
  const starting = entry.confirm(f.preview, () => {});
  await setImmediate();
  assert.equal(calls, 2);
  t.mock.timers.tick(1000);
  const result = await starting;
  assert.match(result.error, /tasdiqlab bo‘lmadi/);
  assert.equal(result.uncertain, true);
  assert.equal(calls, 3);
  assert.equal(f.attempt(), undefined);
  assert.equal(f.slot().fields.status.stringValue, "available");
});

test("a late commit becomes visible on the second read without a second start", async (t) => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const entry = studentEntry(async (path, init) => {
    const request = new Request("https://quiz.invalid" + path, init);
    request.headers.set("X-Device", "phone");
    calls.push(request);
    if (calls.length === 1) throw new Error("connection closed");
    return startAttempt(request, env, "a");
  });
  const starting = entry.confirm(f.preview, () => {});
  await setImmediate();
  assert.equal(calls.length, 2);
  const original = await ok(await startAttempt(calls[0], env, "a"));
  t.mock.timers.tick(1000);
  assert.equal((await starting).data.attemptId, original.attemptId);
  assert.equal(calls.length, 3);
  assert.equal(
    calls.filter((r) => r.headers.has("X-Start-Revision")).length,
    1,
  );
});

test("a timeout includes token and body waits, and a late reply cannot replace the outcome", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = Promise.withResolvers();
  const calls = [];
  const entry = studentEntry(async (path, init) => {
    calls.push(init);
    if (calls.length === 1) return pending.promise;
    return { json: () => new Promise(() => {}) };
  });
  const starting = entry.confirm(
    { testId: "test", startRevision: "v1" },
    () => {},
  );
  t.mock.timers.tick(8000);
  await setImmediate();
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls.length, 2);
  pending.resolve(Response.json({}));
  t.mock.timers.tick(5000);
  assert.match((await starting).error, /Vaqt ketayotgan/);
  assert.equal(calls[1].signal.aborted, true);
  assert.equal(calls.length, 2);
});

test("closing the student session cancels an unresolved start without a follow-up request", async () => {
  const entry = studentEntry(() => new Promise(() => {}));
  const starting = entry.confirm({ testId: "test", startRevision: "v1" }, () =>
    assert.fail(),
  );
  entry.cancel();
  assert.equal(await starting, undefined);
});
