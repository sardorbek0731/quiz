import test from "node:test";
import assert from "node:assert/strict";
import { env, bearer } from "./firestore.mjs";
import { setup, ok, req } from "./quiz.mjs";
const { default: worker } = await import("../worker/index.ts");
const { handleUsers } = await import("../worker/adminUsers.ts");
const { runGrading } = await import("../worker/grading.ts");

async function fixture(t) {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:05");
  const profile = () => f.db.get("users/a");
  f.db.put("users/a", {
    ...profile().fields,
    role: { stringValue: "student" },
  });
  const first = await ok(await f.start(id));
  const account = { localId: "a", disabled: false, validSince: "1" };
  const send = globalThis.fetch;
  const controls = { updates: 0 };
  const update = (action, validSince) =>
    handleUsers(req("", { uid: "a", action, validSince }), env, "admin");
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.includes("/accounts:lookup"))
      return Response.json({ users: [account] });
    if (url.endsWith("/accounts:update")) {
      controls.updates++;
      const { disableUser, validSince } = JSON.parse(init.body);
      if (controls.reject) return Response.json({}, { status: 503 });
      account.disabled = disableUser;
      account.validSince = validSince;
      if (controls.lost) throw Error("lost");
      return Response.json({ localId: "a" });
    }
    if (url.endsWith("/users/a")) return Response.json(profile());
    if (
      url.endsWith(":commit") &&
      controls.beforeCommit &&
      JSON.parse(init.body).transaction
    ) {
      controls.beforeCommit = false;
      await ok(await update("block"));
    }
    if (
      url.endsWith(":commit") &&
      controls.profileDown &&
      JSON.parse(init.body).writes[0].update?.name === profile().name &&
      JSON.parse(init.body).writes[0].update?.fields.blocked
    )
      throw Error("offline");
    if (
      url.endsWith(":batchGet") &&
      controls.interrupt &&
      JSON.parse(init.body).newTransaction
    ) {
      controls.interrupt = false;
      await ok(await update("block"));
    }
    return send(url, init);
  });
  const seconds = () => Math.floor(Date.now() / 1000);
  const original = seconds();
  function request(method, time = original, query = "") {
    const body =
      method === "PUT"
        ? { questionId: first.questions[0].id, optionIds: ["b"] }
        : undefined;
    const r = req(id, body, method, query, first.attemptId);
    r.headers.set("Authorization", bearer("a", time));
    return worker.fetch(
      new Request(r.url.replace("/?", "/api/student/attempt?"), r),
      env,
    );
  }
  return {
    ...f,
    id,
    account,
    first,
    controls,
    profile,
    update,
    request,
    seconds,
    attempt: () => f.db.get("attempts/" + id + "_a"),
  };
}

test("blocking preserves answers and only a fresh login resumes the original deadline", async (t) => {
  const f = await fixture(t);
  await ok(await f.request("PUT"));
  const saved = f.attempt();
  f.at("10:06");
  f.controls.lost = true;
  await ok(await f.update("block", "1"));
  await ok(await f.update("block", "1"));
  assert.equal(f.controls.updates, 1);
  for (const method of ["PUT", "PATCH", "POST"]) {
    const r = await f.request(method);
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("X-Session-State"), "blocked");
  }
  assert.equal(f.attempt().updateTime, saved.updateTime);
  assert.equal((await f.update("unblock", "1")).status, 409);
  f.at("10:10");
  await ok(await f.update("unblock", f.account.validSince));
  assert.equal(
    (await f.request("PUT")).headers.get("X-Session-State"),
    "expired",
  );
  const resumed = await ok(await f.request("POST", f.seconds(), "&resume=1"));
  assert.equal(resumed.attemptId, f.first.attemptId);
  assert.equal(resumed.remaining, f.first.remaining - 5 * 60000);
  assert.deepEqual(resumed.answers[f.first.questions[0].id], ["b"]);
  await ok(await f.request("PATCH", f.seconds()));
  assert.equal(f.attempt().fields.status.stringValue, "submitted");
});

for (const method of ["PUT", "PATCH"])
  test("block after authentication fences a late " + method, async (t) => {
    const f = await fixture(t);
    const before = f.attempt().updateTime;
    f.controls.interrupt = true;
    const response = await f.request(method);
    assert.equal(response.status, 401);
    assert.equal(f.attempt().updateTime, before);
    assert.equal(f.account.disabled, true);
  });

test("blocking cannot postpone grading and unblocking cannot reopen a finished attempt", async (t) => {
  const f = await fixture(t);
  await ok(await f.request("PUT"));
  await ok(await f.update("block"));
  f.at("11:05");
  await runGrading(env);
  assert.equal(f.attempt().fields.status.stringValue, "submitted");
  const saved = f.attempt().updateTime;
  await ok(await f.update("unblock"));
  assert.equal((await f.request("PUT", f.seconds())).status, 410);
  assert.equal(f.attempt().updateTime, saved);
});

test("failed Auth change does not alter the profile and a failed notification can be repaired", async (t) => {
  const f = await fixture(t);
  f.controls.reject = true;
  assert.equal((await f.update("block")).status, 503);
  assert.equal(f.profile().fields.blocked, undefined);
  f.controls.reject = false;
  f.controls.profileDown = true;
  const partial = await ok(await f.update("block"));
  assert.ok(partial.warning);
  assert.equal((await f.request("PUT")).status, 401);
  f.controls.profileDown = false;
  await ok(await f.update("sync"));
  assert.equal(f.profile().fields.blocked.booleanValue, true);
  assert.equal(f.controls.updates, 2);
});

test("a block between the transaction read and answer commit also stops its internal retry", async (t) => {
  const f = await fixture(t);
  const before = f.attempt().updateTime;
  f.controls.beforeCommit = true;
  assert.equal((await f.request("PUT")).status, 401);
  assert.equal(f.attempt().updateTime, before);
  assert.equal(f.account.disabled, true);
});

test("a student blocked after preview cannot consume a new attempt", async (t) => {
  const f = await fixture(t);
  f.at("09:10");
  const id = await f.make("fixed");
  f.at("10:07");
  const preview = await ok(await f.start(id, "a", "&preview=1"));
  const r = req(id, undefined, "POST");
  r.headers.set("Authorization", bearer("a", f.seconds()));
  r.headers.set("X-Start-Revision", preview.startRevision);
  f.controls.interrupt = true;
  const response = await worker.fetch(
    new Request(r.url.replace("/?", "/api/student/attempt?"), r),
    env,
  );
  assert.equal(response.status, 401);
  assert.equal(f.account.disabled, true);
  assert.equal(f.db.get("attempts/" + id + "_a"), undefined);
});

const history = async (cursor = "") =>
  ok(
    await handleUsers(
      req("", undefined, "GET", "&history=a&cursor=" + cursor),
      env,
      "admin",
    ),
  );
test("only confirmed Auth transitions count, even on retry or failed profile sync", async (t) => {
  const f = await fixture(t);
  f.controls.reject = true;
  assert.equal((await f.update("block")).status, 503);
  f.at("10:06");
  f.controls.reject = false;
  f.controls.profileDown = true;
  assert.ok((await ok(await f.update("block"))).warning);
  f.controls.profileDown = false;
  f.at("10:07");
  await ok(await f.update("sync"));
  await ok(await f.update("block"));
  f.at("10:08");
  await ok(await f.update("unblock"));
  assert.deepEqual(
    (await history()).events.map((e) => [e.action, e.confirmed]),
    [
      ["unblock", true],
      ["syncBlocked", true],
      ["block", true],
      ["block", false],
    ],
  );
});
test("history is read ten at a time without repeating events", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 12; i++)
    await ok(await f.update(i % 2 ? "unblock" : "block"));
  const first = await history();
  assert.equal(first.events.length, 10);
  const second = await history(first.next);
  assert.equal(second.events.length, 2);
  assert.equal(
    new Set([...first.events, ...second.events].map((e) => e.id)).size,
    12,
  );
  assert.equal(second.next, undefined);
});
test("audit storage outage prevents an untracked Auth write", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":commit")
      ? Response.json({}, { status: 503 })
      : send(url, init),
  );
  assert.equal((await f.update("block")).status, 503);
  assert.equal(f.controls.updates, 0);
});

test("history refuses mixed account pages and reports storage errors", async (t) => {
  await fixture(t);
  const send = globalThis.fetch;
  let down = false;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (!url.includes("/accountHistory/")) return send(url, init);
    if (down) throw Error("offline");
    return Response.json({
      documents: [
        {
          name: "projects/demo/databases/(default)/documents/accountHistory/b/events/1",
          fields: {
            actor: { stringValue: "admin" },
            action: { stringValue: "block" },
            confirmed: { booleanValue: true },
            at: { timestampValue: new Date().toISOString() },
          },
        },
      ],
    });
  });
  const load = () =>
    handleUsers(req("", undefined, "GET", "&history=a"), env, "admin");
  assert.equal((await load()).status, 503);
  down = true;
  assert.equal((await load()).status, 503);
});

for (const method of ["PUT", "PATCH"])
  test(
    "a changed role between authentication and the " +
      method +
      " transaction stops the write",
    async (t) => {
      const f = await fixture(t);
      const before = f.attempt().updateTime;
      const send = globalThis.fetch;
      t.mock.method(globalThis, "fetch", (url, init) => {
        if (url.endsWith(":batchGet") && JSON.parse(init.body).newTransaction)
          f.db.put("users/a", {
            ...f.profile().fields,
            role: { stringValue: "teacher" },
          });
        return send(url, init);
      });
      const result = await f.request(method);
      assert.equal(result.status, 401);
      assert.equal(result.headers.get("X-Session-State"), "expired");
      assert.equal(f.attempt().updateTime, before);
    },
  );
test("an interrupted batch at submission cannot mark the attempt for review", async (t) => {
  const f = await fixture(t);
  const before = f.attempt().updateTime;
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const res = await send(url, init);
    if (url.endsWith(":batchGet") && JSON.parse(init.body).newTransaction) {
      const rows = await res.json();
      return Response.json(
        rows.filter((row) => !row.found?.name.includes("/testKeys/")),
      );
    }
    return res;
  });
  assert.equal((await f.request("PATCH")).status, 503);
  assert.equal(f.attempt().updateTime, before);
});

test("two administrators acting on the same revision initiate a single block", async (t) => {
  const f = await fixture(t);
  const revision = f.profile().updateTime;
  const change = (actor) =>
    handleUsers(
      req("", { uid: "a", action: "block", revision, validSince: "1" }),
      env,
      actor,
    );
  const replies = await Promise.all([change("first"), change("second")]);
  assert.equal(f.controls.updates, 1);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  const page = await history();
  assert.equal(page.events.length, 1);
  assert.equal(page.events[0].confirmed, true);
});

test("an interrupted claim expires and a lost acknowledgement never duplicates a block", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  let lose = true;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const r = await send(url, init);
    if (lose && url.endsWith(":commit")) {
      lose = false;
      throw Error("lost claim confirmation");
    }
    return r;
  });
  assert.equal((await f.update("block")).status, 503);
  assert.equal((await f.update("block")).status, 409);
  assert.equal(f.controls.updates, 0);
  f.at("10:06");
  await ok(await f.update("block"));
  assert.equal(f.controls.updates, 1);
  assert.deepEqual(
    (await history()).events.map((e) => e.confirmed),
    [true, false],
  );
});
test("a concurrent membership update survives a block and does not create another event", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/accounts:update"))
      f.db.put("users/a", {
        ...f.profile().fields,
        membershipRevision: { stringValue: "new" },
      });
    return send(url, init);
  });
  await ok(await f.update("block"));
  assert.equal(f.profile().fields.membershipRevision.stringValue, "new");
  assert.equal(f.profile().fields.blocked.booleanValue, true);
  assert.equal((await history()).events.length, 1);
});

test("a slow claim advances the cutoff through the actual block second", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const r = await send(url, init);
    if (
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes[0].update?.fields.accessPendingUntil
        ?.integerValue > 0
    )
      f.at("10:05", 2500);
    return r;
  });
  await ok(await f.update("block"));
  assert.equal(Number(f.account.validSince), f.seconds() + 1);
});
test("a lost final profile reply needs no second history write", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  let commits = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const r = await send(url, init);
    if (url.endsWith(":commit") && ++commits === 2) throw Error("lost reply");
    return r;
  });
  await ok(await f.update("block"));
  assert.equal(commits, 2);
  assert.equal((await history()).events[0].confirmed, true);
});
