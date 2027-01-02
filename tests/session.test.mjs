import test from "node:test";
import assert from "node:assert/strict";
import { bearer, env } from "./firestore.mjs";
import { monitorSession } from "../src/features/auth/session.ts";
const { default: worker } = await import("../worker/index.ts");

const probe = (token = bearer("a")) =>
  worker.fetch(
    new Request("https://quiz.invalid/api/session", {
      headers: { Authorization: token },
    }),
    env,
  );

test("Firebase auth_time, not a newer token issue time, determines revocation", async (t) => {
  let user = { localId: "a", validSince: "101" };
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ users: [user] }),
  );
  const rejected = await probe();
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers.get("X-Session-State"), "expired");
  assert.equal((await probe(bearer("a", 101))).status, 204);
  assert.equal((await probe(bearer("a", 102))).status, 204);
  assert.equal((await probe(bearer("other", 102))).status, 401);
  assert.equal((await probe("Bearer malformed")).status, 401);
  user = { ...user, disabled: true };
  assert.equal((await probe()).headers.get("X-Session-State"), "blocked");
});
test("missing metadata requires authoritative lookup of exactly the same account", async (t) => {
  let result = { localId: "a", validSince: "105" };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.includes("/projects/")) {
      assert.deepEqual(JSON.parse(init.body), { localId: ["a"] });
      return Response.json({ users: [result] });
    }
    return Response.json({ users: [{ localId: "a" }] });
  });
  assert.equal((await probe()).headers.get("X-Session-State"), "expired");
  result = { localId: "a", validSince: "1" };
  assert.equal((await probe()).status, 204);
  for (const bad of [
    { localId: "b", validSince: "1" },
    { localId: "a" },
    { localId: "a", validSince: "bad" },
  ]) {
    result = bad;
    assert.equal((await probe()).status, 503);
  }
});
test("a failed lookup is not a confirmed logout", async (t) => {
  for (const reply of [
    () => {
      throw Error("offline");
    },
    () => new Response("bad"),
    () => Response.json({ users: [] }),
    () => Response.json({}, { status: 429 }),
    () => Response.json({}, { status: 500 }),
  ]) {
    const mock = t.mock.method(globalThis, "fetch", reply);
    const response = await probe();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("X-Session-State"), null);
    mock.mock.restore();
  }
});
test("only confirmed Firebase denials signal a session ending", async (t) => {
  for (const [message, state] of [
    ["USER_DISABLED", "blocked"],
    ["TOKEN_EXPIRED", "expired"],
    ["INVALID_ID_TOKEN", "expired"],
    ["INVALID_API_KEY", null],
  ]) {
    const mock = t.mock.method(globalThis, "fetch", () =>
      Response.json({ error: { message } }, { status: 400 }),
    );
    const response = await probe();
    assert.equal(response.status, state ? 401 : 503);
    assert.equal(response.headers.get("X-Session-State"), state);
    mock.mock.restore();
  }
});

function fixture(t) {
  const events = [],
    listeners = [];
  const source = {
    online: () => true,
    check: async () => true,
    show: (view) => events.push(view),
    listen(snapshot, failed) {
      const record = { snapshot, failed, closed: false };
      listeners.push(record);
      return () => {
        record.closed = true;
      };
    },
  };
  const monitor = monitorSession(source);
  t.after(() => monitor.stop());
  return { events, source, monitor, listeners, last: () => events.at(-1) };
}
const student = { role: "student", name: "Ali" };
test("cache cannot grant access or report a missing profile", async (t) => {
  const f = fixture(t);
  await f.monitor.retry();
  const { snapshot } = f.listeners[0];
  snapshot(student, true);
  assert.equal(f.last().profile, null);
  snapshot(undefined, true);
  assert.equal(f.last().issue, "retrying");
  snapshot(undefined, false);
  assert.equal(f.last().issue, "missing");
  snapshot({ role: "unknown" }, false);
  assert.equal(f.last().issue, "invalid");
  snapshot(student, false);
  assert.deepEqual(f.last(), { profile: student });
});
test("offline and listener failures keep the current test mounted, stale updates are ignored", async (t) => {
  const f = fixture(t);
  await f.monitor.retry();
  const old = f.listeners[0];
  old.snapshot(student, false);
  f.source.online = () => false;
  f.monitor.offline();
  assert.ok(old.closed);
  old.snapshot(undefined, false);
  assert.deepEqual(f.last(), { profile: student, issue: "offline" });
  f.source.online = () => true;
  await f.monitor.retry();
  f.listeners[1].failed({ code: "unavailable" });
  assert.deepEqual(f.last(), { profile: student, issue: "retrying" });
  await f.monitor.retry();
  f.listeners[2].snapshot(student, false);
  old.failed({ code: "permission-denied" });
  assert.deepEqual(f.last(), { profile: student });
  f.listeners[2].failed({ code: "permission-denied" });
  assert.deepEqual(f.last(), { profile: null, issue: "denied" });
});
test("retries back off and stop after successful reconnect or rejection", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  let count = 0;
  f.source.check = async () => ++count >= 3;
  await f.monitor.retry();
  t.mock.timers.tick(1000);
  await Promise.resolve();
  t.mock.timers.tick(1999);
  assert.equal(count, 2);
  t.mock.timers.tick(1);
  await Promise.resolve();
  f.listeners[0].snapshot(student, false);
  t.mock.timers.tick(60000);
  assert.equal(count, 3);
  f.monitor.reject("expired");
  f.listeners[0].snapshot(student, false);
  await f.monitor.retry();
  assert.equal(count, 3);
  assert.deepEqual(f.last(), { profile: null, issue: "expired" });
});
test("an old account's pending check cannot open a profile after sign out", async (t) => {
  const f = fixture(t);
  const pending = Promise.withResolvers();
  f.source.check = () => pending.promise;
  const work = f.monitor.retry();
  f.monitor.stop();
  pending.resolve(true);
  await work;
  assert.equal(f.listeners.length, 0);
  assert.equal(f.events.length, 0);
});

test("profile changes recheck Auth, stale flags cannot block a valid session", async (t) => {
  const f = fixture(t);
  let checks = 0;
  f.source.check = async () => {
    checks++;
    return true;
  };
  await f.monitor.retry();
  f.listeners[0].snapshot(student, false);
  const stale = { ...student, blocked: true, sessionFloor: 10 };
  f.listeners[0].snapshot(stale, true);
  assert.equal(checks, 1);
  f.listeners[0].snapshot(stale, false);
  await Promise.resolve();
  assert.equal(checks, 2);
  f.listeners[1].snapshot(stale, false);
  assert.equal(checks, 2);
  assert.deepEqual(f.last(), { profile: student });
  f.source.check = async () => {
    f.monitor.reject("blocked");
    return false;
  };
  f.listeners[1].snapshot({ ...stale, sessionFloor: 11 }, false);
  await Promise.resolve();
  assert.deepEqual(f.last(), { profile: null, issue: "blocked" });
  f.monitor.resume();
  await f.monitor.retry();
  assert.equal(f.listeners.length, 2);
});

test("a malformed disabled flag cannot be interpreted as a confirmed block", async (t) => {
  t.mock.method(globalThis, "fetch", () =>
    Response.json({
      users: [{ localId: "a", validSince: "1", disabled: "false" }],
    }),
  );
  const r = await probe();
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("X-Session-State"), null);
});
test("a profile with a broken display name cannot crash the active test", async (t) => {
  const f = fixture(t);
  await f.monitor.retry();
  const { snapshot } = f.listeners[0];
  snapshot(student, false);
  snapshot({ ...student, name: { bad: true } }, false);
  assert.equal(f.last().issue, "invalid");
  assert.equal(typeof f.last().profile?.name, "string");
  snapshot({ ...student, name: "\u200b\u200d" }, false);
  assert.equal(f.last().issue, "invalid");
  assert.equal(f.last().profile.name, "Ism aniqlanmadi");
  snapshot(student, false);
  assert.deepEqual(f.last(), { profile: student });
});

test("a disabled record for a different UID is not a rejection of this session", async (t) => {
  t.mock.method(globalThis, "fetch", (url) =>
    Response.json({
      users: [
        url.includes("/projects/")
          ? { localId: "b", disabled: true }
          : { localId: "a" },
      ],
    }),
  );
  const r = await probe();
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("X-Session-State"), null);
});

test("invalid access metadata prompts an Auth check without ending an active test", async (t) => {
  const f = fixture(t);
  await f.monitor.retry();
  f.listeners[0].snapshot(student, false);
  const invalid = {
    ...student,
    blocked: "false",
    membershipRevision: { bad: true },
  };
  f.listeners[0].snapshot(invalid, false);
  await Promise.resolve();
  f.listeners[1].snapshot(invalid, false);
  assert.deepEqual(f.last(), { profile: student, issue: "invalid" });
});
