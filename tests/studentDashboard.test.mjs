import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { watchStudentDashboard } from "../src/features/student/studentDashboard.ts";
import { env } from "./firestore.mjs";
import { iso, ok, req, setup } from "./quiz.mjs";

const { handleMembers } = await import("../worker/members.ts");
const { handleStudentGroups } = await import("../worker/studentGroups.ts");
const { listStudentTests } = await import("../worker/studentTests.ts");
const str = (stringValue) => ({ stringValue });
const dashboard = async (knownMemberships = null) =>
  ok(await listStudentTests(env, "a", true, { knownMemberships }));

async function fixture(t) {
  const f = await setup(t, "instant");
  const id = await f.make("fixed");
  f.at("10:10");
  const group = f.db.get("tests/" + id).fields.groupId.stringValue;
  const path = "groups/" + group;
  const member = path + "/members/a";
  const profile = () => f.db.get("users/a").fields;
  const revision = () => profile().membershipRevision?.stringValue;
  const change = (action) =>
    handleMembers(
      req("", { uid: "a", action }, "POST", "&groupId=" + group),
      env,
      "owner",
    );
  f.db.put("users/a", { ...profile(), role: str("student"), name: str("A") });
  f.db.put(path, {
    ...f.db.get(path).fields,
    code: str("ABC234"),
    joinOpen: { booleanValue: true },
  });
  f.db.put("codes/ABC234", { groupId: str(group) });
  const join = () => handleStudentGroups(req("", { code: "ABC234" }), env, "a");
  return { ...f, id, group, member, profile, revision, change, join };
}

test("removal, joining and approval notify the profile in the same commit, including reapproval", async (t) => {
  const f = await fixture(t);
  const first = await dashboard();
  assert.equal(first.membershipRevision, undefined);
  assert.deepEqual(first.tests, await f.list());
  assert.doesNotMatch(
    JSON.stringify(first),
    /ABC234|teacherId|questionIds|answerKeys/,
  );
  await ok(await f.change("remove"));
  const removed = await dashboard(first.memberships);
  assert.deepEqual(removed.groups, []);
  assert.deepEqual(removed.tests, []);
  assert.ok(removed.membershipRevision);
  const joined = await ok(await f.join());
  assert.equal(joined.membershipRevision, f.revision());
  assert.notEqual(joined.membershipRevision, removed.membershipRevision);
  assert.equal((await f.join()).status, 400);
  assert.equal(joined.membershipRevision, f.revision());
  const pending = await dashboard(removed.memberships);
  assert.equal(pending.unchanged, true);
  assert.equal(pending.groups[0].status, "pending");
  assert.deepEqual((await dashboard(first.memberships)).tests, []);
  assert.equal((await f.start(f.id)).status, 404);
  await ok(await f.change("approve"));
  const approved = await dashboard(first.memberships);
  assert.notEqual(approved.membershipRevision, joined.membershipRevision);
  assert.notEqual(approved.memberships, first.memberships);
  assert.deepEqual(approved.groups, [
    { id: f.group, name: "G", status: "approved" },
  ]);
  assert.equal(approved.tests[0].state, "open");
  assert.equal(f.profile().role.stringValue, "student");
  assert.equal(f.profile().name.stringValue, "A");
  assert.deepEqual(f.profile().groupIds.arrayValue.values, [str(f.group)]);
  await ok(await f.change("approve"));
  assert.equal(f.revision(), approved.membershipRevision);
  assert.deepEqual(
    await ok(await handleStudentGroups(req("", undefined, "GET"), env, "a")),
    approved.groups,
  );
});

test("a failed approval cannot change either the profile revision or access to tests", async (t) => {
  const f = await fixture(t);
  await ok(await f.change("remove"));
  const joined = await ok(await f.join());
  const send = globalThis.fetch;
  const rejected = t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":commit")
      ? Response.json({}, { status: 409 })
      : send(url, init),
  );
  assert.equal((await f.change("approve")).status, 409);
  const writes = rejected.mock.calls.find(({ arguments: [url] }) =>
    url.endsWith(":commit"),
  );
  const commit = JSON.parse(writes.arguments[1].body);
  assert.ok(commit.transaction);
  assert.ok(commit.writes.some((w) => w.update?.fields.membershipRevision));
  rejected.mock.restore();
  assert.equal(f.revision(), joined.membershipRevision);
  assert.equal(f.db.get(f.member).fields.status.stringValue, "pending");
  assert.deepEqual((await dashboard()).tests, []);
});

test("group order and pending applications do not trigger more test, attempt or permission reads", async (t) => {
  const f = await fixture(t);
  const first = await dashboard();
  const other = crypto.randomUUID();
  f.db.put("groups/" + other, { name: str("G") });
  f.db.put("groups/" + other + "/members/a", { status: str("pending") });
  f.db.put("users/a", {
    ...f.profile(),
    groupIds: { arrayValue: { values: [str(other), str(f.group)] } },
  });
  const before = fetch.mock.calls.length;
  const next = await dashboard(first.memberships);
  assert.equal(next.unchanged, true);
  assert.equal(next.tests, undefined);
  assert.equal(next.groups.length, 2);
  const reads = fetch.mock.calls.slice(before);
  assert.equal(reads.length, 2);
  assert.ok(reads.every(({ arguments: [url] }) => url.endsWith(":batchGet")));
  assert.equal(JSON.parse(reads[1].arguments[1].body).documents.length, 4);
  f.db.put("groups/" + other + "/members/a", { status: str("approved") });
  const both = await dashboard(first.memberships);
  assert.deepEqual(both.tests, first.tests);
  f.profile().groupIds.arrayValue.values.reverse();
  assert.equal((await dashboard(both.memberships)).unchanged, true);
});

test("membership and tests use the same snapshot even when approval changes between reads", async (t) => {
  const f = await fixture(t);
  f.db.put(f.member, { status: str("pending") });
  f.db.snapshot(iso("10:10"));
  await ok(await f.change("approve"));
  const pending = await dashboard();
  assert.equal(pending.groups[0].status, "pending");
  assert.deepEqual(pending.tests, []);
  f.at("10:11");
  const approved = await dashboard(pending.memberships);
  assert.equal(approved.groups[0].status, "approved");
  assert.equal(approved.tests[0].id, f.id);
});

test("incomplete group reads fail and a test outage cannot look like an empty list", async (t) => {
  await fixture(t);
  const send = globalThis.fetch;
  const partial = t.mock.method(globalThis, "fetch", async (url, init) => {
    const res = await send(url, init);
    return JSON.parse(init.body).documents?.length === 2
      ? Response.json((await res.json()).slice(1))
      : res;
  });
  await assert.rejects(dashboard(), /to‘liq/);
  partial.mock.restore();
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":runQuery")
      ? Response.json([{ error: { status: "UNAVAILABLE" } }])
      : send(url, init),
  );
  const result = await dashboard();
  assert.equal(result.groups[0].status, "approved");
  assert.equal(result.tests, null);
});

function browser(t) {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.window = Object.assign(new EventTarget(), {
    setTimeout,
    clearTimeout,
  });
  globalThis.document = new EventTarget();
  navigator.onLine = true;
  const calls = [],
    updates = [];
  const panel = watchStudentDashboard(
    (path, { headers, signal, method }) =>
      new Promise((resolve) => {
        calls.push({
          path,
          method,
          signal,
          known: headers?.["X-Test-Memberships"],
          reply: (data, status = 200) =>
            resolve(Response.json(data, { status })),
        });
      }),
    (groups, tests) => updates.push({ groups, tests }),
    () => updates.push("failed"),
  );
  t.after(() => {
    panel.stop();
    delete globalThis.window;
    delete globalThis.document;
    delete navigator.onLine;
  });
  const tick = async (ms = 0) => {
    now += ms;
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  return { panel, calls, updates, tick };
}

const approved = {
  groups: [{ id: "g", name: "G", status: "approved" }],
  membershipRevision: "approved",
  memberships: "key",
};

test("the initial load and repeated join notifications coalesce, stale replies cannot replace approval", async (t) => {
  const { panel, calls, updates, tick } = browser(t);
  panel.changed();
  panel.changed("joined");
  panel.changed("joined");
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].path, /confirmRelease=1&dashboard=1/);
  panel.changed("approved");
  await tick();
  assert.ok(calls[0].signal.aborted);
  calls[1].reply({ ...approved, tests: [{ id: "t" }] });
  await tick();
  calls[0].reply({ groups: [], memberships: "old", tests: [] });
  panel.changed("approved");
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(updates, [
    { groups: approved.groups, tests: [{ id: "t" }] },
  ]);
});

test("visibility checks preserve the schedule and cannot downgrade a scheduled full refresh", async (t) => {
  const { panel, calls, updates, tick } = browser(t);
  panel.changed();
  await tick();
  calls[0].reply({ ...approved, tests: [{ refreshInMs: 1000 }] });
  await tick();
  await tick(400);
  document.hidden = true;
  const visible = () => document.dispatchEvent(new Event("visibilitychange"));
  visible();
  await tick();
  assert.equal(calls.length, 1);
  document.hidden = false;
  visible();
  window.dispatchEvent(new Event("online"));
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].known, "key");
  calls[1].reply({ ...approved, unchanged: true });
  await tick();
  assert.equal(updates[1].tests, undefined);
  await tick(600);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].known, undefined);
  panel.changed("another");
  await tick();
  assert.ok(calls[2].signal.aborted);
  assert.equal(calls[3].known, undefined);
});

test("a partial or failed load forces the next group check to reload tests", async (t) => {
  const { panel, calls, updates, tick } = browser(t);
  panel.changed();
  await tick();
  calls[0].reply({ ...approved, tests: null });
  await tick();
  assert.equal(updates[0].tests, null);
  void panel.refresh();
  await tick();
  assert.equal(calls[1].known, undefined);
  calls[1].reply({ ...approved, tests: [] });
  await tick();
  void panel.refresh();
  await tick();
  assert.equal(calls[2].known, "key");
  calls[2].reply({}, 503);
  await tick();
  assert.equal(updates[2], "failed");
  window.dispatchEvent(new Event("online"));
  await tick();
  assert.equal(calls[3].known, undefined);
});

test("leaving for a test or result discards late replies, timers and wake events", async (t) => {
  const { panel, calls, updates, tick } = browser(t);
  panel.changed();
  await tick();
  calls[0].reply({ ...approved, tests: [{ refreshInMs: 100 }] });
  await tick();
  void panel.refresh();
  await tick();
  panel.stop();
  calls[1].reply({}, 503);
  window.dispatchEvent(new Event("online"));
  document.dispatchEvent(new Event("visibilitychange"));
  await tick(200);
  assert.ok(calls[1].signal.aborted);
  assert.equal(calls.length, 2);
  assert.equal(updates.length, 1);
});
