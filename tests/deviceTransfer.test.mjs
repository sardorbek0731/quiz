import { leaveEvent } from "./quiz.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { ok, req, setup, minute, transferAttempt } from "./quiz.mjs";
import { studentEntry } from "../src/features/student/studentEntry.ts";

const { startAttempt, saveAnswer, finishAttempt } = await import(
  "../worker/attempts.ts"
);
const { recordLeave } = await import("../worker/flags.ts");

async function session(t) {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:10");
  const initial = await ok(await f.start(id));
  const { attemptId } = initial;
  const doc = () => f.db.get("attempts/" + id + "_a");
  function open(device, windowId, revision, query = "&resume=1") {
    const r = req(id, undefined, "POST", query, attemptId);
    r.headers.set("X-Device", device);
    if (windowId) r.headers.set("X-Attempt-Window", windowId);
    if (revision !== undefined) r.headers.set("X-Transfer-Revision", revision);
    return startAttempt(r, env, "a");
  }
  async function review(device = "laptop") {
    const response = await open(device, crypto.randomUUID());
    assert.equal(response.status, 409);
    const preview = await response.json();
    assert.equal(preview.code, "CONFIRM_TRANSFER");
    assert.equal(preview.testId, id);
    assert.equal(preview.attemptId, attemptId);
    assert.equal(preview.remaining, 30 * minute);
    assert.doesNotMatch(
      JSON.stringify(preview),
      /answers|question|deviceId|windowId|phone/i,
    );
    return preview;
  }
  return { ...f, id, initial, doc, open, review, attemptId };
}

test("review is read-only, only a fresh confirmation transfers an active attempt with its answers and original deadline", async (t) => {
  const f = await session(t);
  const initial = structuredClone(f.doc());
  const empty = await f.review();
  assert.equal(empty.answered, 0);
  assert.deepEqual(f.doc(), initial);
  await ok(await f.answer(f.id));
  const saved = structuredClone(f.doc());
  const info = await f.review();
  assert.equal(info.answered, 1);
  assert.notEqual(info.revision, empty.revision);
  const next = crypto.randomUUID();
  for (const revision of ["", empty.revision, "bad"]) {
    assert.equal((await f.open("laptop", next, revision)).status, 412);
  }
  assert.equal((await f.open("tablet", next, info.revision)).status, 412);
  for (const query of [
    "",
    "&resume=1&sync=1",
    "&sync=1",
    "&result=1",
    "&preview=1",
  ]) {
    assert.equal(
      (await f.open("laptop", next, info.revision, query)).status,
      412,
    );
  }
  assert.deepEqual(f.doc(), saved);
  f.at("10:18");
  const confirmed = () => f.open("laptop", next, info.revision);
  const moved = await ok(await confirmed());
  assert.equal(moved.remaining, 22 * minute);
  assert.equal(moved.attemptId, f.attemptId);
  assert.deepEqual(moved.questions, f.initial.questions);
  assert.deepEqual(moved.answers[f.initial.questions[0].id], ["b"]);
  const current = structuredClone(f.doc());
  assert.equal(moved.deviceSession, next);
  assert.deepEqual(current.fields.deadline, initial.fields.deadline);
  assert.deepEqual(await ok(await confirmed()), moved);
  assert.deepEqual(f.doc(), current);
  assert.equal(
    (await f.open("laptop", crypto.randomUUID(), info.revision)).status,
    412,
  );
  await ok(await transferAttempt(f.id, f.attemptId, "phone"));
  assert.equal((await confirmed()).status, 412);
  assert.equal(f.doc().fields.deviceId.stringValue, "phone");
});

test("an old device cannot update a transferred attempt even with the current window ID", async (t) => {
  const f = await session(t);
  const active = await ok(await transferAttempt(f.id, f.attemptId, "laptop"));
  const before = structuredClone(f.doc());
  const stale = (method, body) => {
    const r = req(f.id, body, method, "", f.attemptId);
    r.headers.set("X-Attempt-Window", active.windowId);
    return r;
  };
  for (const response of [
    await f.open("phone", active.windowId, undefined, ""),
    await f.open("phone", active.windowId, undefined, "&sync=1"),
    await f.open("phone", active.windowId),
    await f.open("phone", undefined),
    await saveAnswer(
      stale("PUT", { questionId: f.initial.questions[0].id, optionIds: ["b"] }),
      env,
      "a",
    ),
    await finishAttempt(stale("PATCH"), env, "a"),
    await recordLeave(stale("POST"), env, "a"),
  ]) {
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "DEVICE_CHANGED");
  }
  assert.deepEqual(f.doc(), before);
  assert.equal((await f.results(f.id))[0].leaves, 0);
});

test("when two devices confirm the same version only the winning device can keep control", async (t) => {
  const f = await session(t);
  const devices = ["laptop", "tablet"];
  const previews = await Promise.all(devices.map((device) => f.review(device)));
  const moves = previews.map(({ revision }, i) => {
    const windowId = crypto.randomUUID();
    return () => f.open(devices[i], windowId, revision);
  });
  const pair = await Promise.all(moves.map((move) => move()));
  assert.equal(pair.filter((r) => r.ok).length, 1);
  const winner = pair.findIndex((r) => r.ok);
  const stamp = f.doc().updateTime;
  assert.equal(f.doc().fields.deviceId.stringValue, devices[winner]);
  assert.equal((await moves[1 - winner]()).status, 412);
  assert.equal(f.doc().updateTime, stamp);
});

for (const action of [
  "expired",
  "finished",
  "cancelled",
  "removed",
  "extra time",
]) {
  test("confirmation is invalid after " + action, async (t) => {
    const f = await session(t);
    const { revision } = await f.review();
    if (action === "expired") f.at("10:40");
    if (action === "finished") await ok(await f.finish(f.id));
    if (action === "cancelled") await ok(await f.cancel(f.id));
    if (action === "extra time") await ok(await f.extra(f.id, 5));
    if (action === "removed") {
      const group = f.db.get("tests/" + f.id).fields.groupId.stringValue;
      f.db.get("groups/" + group + "/members/a").fields.status.stringValue =
        "removed";
    }
    const before = structuredClone(f.doc());
    assert.ok(
      [404, 412].includes(
        (await f.open("laptop", crypto.randomUUID(), revision)).status,
      ),
    );
    assert.deepEqual(f.doc(), before);
  });
}

test("a slow membership check cannot transfer control during the last-answer grace period", async (t) => {
  const f = await session(t);
  const { revision } = await f.review();
  const original = structuredClone(f.doc());
  const send = globalThis.fetch;
  let delayed = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":batchGet") && JSON.parse(init.body).newTransaction) {
      delayed = true;
      f.at("10:40", 1000);
    }
    return send(url, init);
  });
  const response = await f.open("laptop", crypto.randomUUID(), revision);
  assert.ok(delayed);
  assert.equal(response.status, 412);
  assert.deepEqual(f.doc(), original);
  await ok(await f.answer(f.id));
});

for (const operation of ["leave", "answer", "finish", "transfer"]) {
  test(
    "a concurrent " + operation + " cannot overwrite the winning transaction",
    async (t) => {
      const f = await session(t);
      const { revision } = await f.review();
      const move = () => f.open("laptop", crypto.randomUUID(), revision);
      const send = globalThis.fetch;
      let changed = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!changed && url.endsWith(":commit")) {
          changed = true;
          await ok(await (operation === "transfer" ? f.answer(f.id) : move()));
        }
        return send(url, init);
      });
      const pending = {
        leave: () =>
          recordLeave(
            leaveEvent(req(f.id, undefined, "POST", "", f.attemptId)),
            env,
            "a",
          ),
        answer: () => f.answer(f.id),
        finish: () => f.finish(f.id),
        transfer: move,
      };
      const response = await pending[operation]();
      assert.ok(changed);
      assert.equal(response.ok, false);
      assert.equal(f.doc().fields.status.stringValue, "active");
      assert.equal(
        f.doc().fields.deviceId.stringValue,
        operation === "transfer" ? "phone" : "laptop",
      );
      assert.equal(
        Object.keys(f.doc().fields.answers.mapValue.fields).length,
        operation === "transfer" ? 1 : 0,
      );
      assert.equal((await f.results(f.id))[0].leaves, 0);
    },
  );
}

for (const failure of ["lost", "malformed", "not received", "moved again"]) {
  test(
    "transfer reply " + failure + " triggers only a read of the same window",
    async (t) => {
      const f = await session(t);
      const calls = [];
      const entry = studentEntry(async (path, init) => {
        const r = new Request("https://quiz.invalid" + path, init);
        r.headers.set("X-Device", "laptop");
        calls.push(r);
        const transfer = r.headers.has("X-Transfer-Revision");
        if (transfer && failure === "not received") throw new Error("offline");
        const response = await startAttempt(r, env, "a");
        if (!transfer) return response;
        assert.equal(response.status, 200);
        if (failure === "malformed")
          return Response.json({
            ...(await response.json()),
            deviceSession: "wrong",
          });
        if (failure === "moved again")
          await ok(await transferAttempt(f.id, f.attemptId, "tablet"));
        throw new Error("lost");
      });
      const [row] = await f.list();
      const first = await entry.resume(row, crypto.randomUUID());
      assert.equal(first.transfer.answered, 0);
      assert.equal(f.doc().fields.deviceId.stringValue, "phone");
      const w = crypto.randomUUID();
      const result = await entry.resume(row, w, first.transfer);
      assert.equal(calls.length, 3);
      assert.ok(!calls[2].url.includes("resume"));
      assert.ok(!calls[2].headers.has("X-Transfer-Revision"));
      assert.equal(calls[2].headers.get("X-Attempt-Window"), w);
      if (failure === "not received" || failure === "moved again") {
        assert.ok(result.error);
        assert.equal(
          f.doc().fields.deviceId.stringValue,
          failure === "not received" ? "phone" : "tablet",
        );
      } else {
        assert.equal(result.data.deviceSession, w);
        assert.equal(result.data.attemptId, f.attemptId);
        assert.equal(f.doc().fields.windowId.stringValue, w);
      }
    },
  );
}
