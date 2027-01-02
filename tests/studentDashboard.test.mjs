import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { watchStudentDashboard } from "../src/features/student/studentDashboard.ts";
import { env } from "./firestore.mjs";
import { iso, ok, req, setup } from "./quiz.mjs";

const { handleMembers } = await import("../worker/members.ts");
const { handleStudentGroups } = await import("../worker/studentGroups.ts");
const { listStudentTests } = await import("../worker/studentTests.ts");
const { handleResults } = await import("../worker/results.ts");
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
  const change = (action, revision = f.db.get(member)?.updateTime) =>
    handleMembers(
      req("", { uid: "a", action, revision }, "POST", "&groupId=" + group),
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
  const join = () =>
    handleStudentGroups(
      req("", { code: "ABC234", requestId: crypto.randomUUID() }),
      env,
      "a",
    );
  return { ...f, id, group, member, profile, revision, change, join };
}

test("a name-only change refreshes test labels once without touching an active attempt", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  const before = await dashboard();
  const path = "groups/" + f.group;
  const attempt = f.db.get("attempts/" + f.id + "_a");
  assert.ok(attempt);
  f.db.put(path, { ...f.db.get(path).fields, name: str("New") });
  const after = await dashboard(before.memberships);
  assert.equal(after.groups[0].name, "New");
  assert.deepEqual(
    after.tests,
    before.tests.map((row) => ({ ...row, groupName: "New" })),
  );
  assert.equal((await dashboard(after.memberships)).unchanged, true);
  assert.deepEqual(f.db.get("attempts/" + f.id + "_a"), attempt);
});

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
  assert.equal((await f.join()).status, 200);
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
  const history = await ok(await decisions(f));
  assert.deepEqual(
    history.events.map((event) => event.action),
    ["remove"],
  );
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

for (const outage of ["tests", "attempts", "timeout"]) {
  test(
    "an outage in another group's " + outage + " preserves healthy deadlines",
    async (t) => {
      const f = await fixture(t);
      const other = crypto.randomUUID();
      const second = await f.make("fixed");
      f.db.get("tests/" + second).fields.groupId = str(other);
      f.db.put("groups/" + other, { name: str("G"), teacherId: str("other") });
      f.db.put("groups/" + other + "/members/a", { status: str("approved") });
      f.profile().groupIds.arrayValue.values.push(str(other));
      const before = await dashboard();
      const send = globalThis.fetch;
      t.mock.method(console, "error", () => {});
      const controllers = new Map();
      t.mock.method(AbortSignal, "timeout", () => {
        const controller = new AbortController();
        controllers.set(controller.signal, controller);
        return controller.signal;
      });
      const interrupted = t.mock.method(globalThis, "fetch", (url, init) => {
        const body = JSON.parse(init.body);
        if (
          outage === "timeout" &&
          body.structuredQuery?.where?.fieldFilter?.value.stringValue === other
        ) {
          if (!init.signal) return send(url, init);
          controllers.get(init.signal).abort();
          return Promise.reject(init.signal.reason);
        }
        const fail =
          outage === "tests"
            ? body.structuredQuery?.where?.fieldFilter?.value.stringValue ===
              other
            : outage === "attempts" &&
              body.documents?.some((path) =>
                path.endsWith("/attempts/" + second + "_a"),
              );
        return fail ? Response.json({}, { status: 503 }) : send(url, init);
      });
      const partial = await dashboard();
      assert.equal(
        [...controllers.keys()].filter((signal) => signal.aborted).length,
        outage === "timeout" ? 1 : 0,
      );
      assert.deepEqual(
        partial.tests,
        before.tests.filter((row) => row.id === f.id),
      );
      assert.deepEqual(partial.failedGroups, [other]);
      assert.equal(partial.memberships, "");
      interrupted.mock.restore();
      const recovered = await dashboard(partial.memberships);
      assert.deepEqual(recovered.tests, before.tests);
      assert.equal((await dashboard(recovered.memberships)).unchanged, true);
    },
  );
}

test("a published, rescheduled, closed, reopened or cancelled test invalidates only its group's cached list", async (t) => {
  const f = await setup(t, "instant");
  const { id } = await ok(await f.save("fixed"));
  const path = "groups/" + f.db.get("tests/" + id).fields.groupId.stringValue;
  const original = structuredClone(f.db.get(path).fields);
  const initial = await dashboard();
  assert.deepEqual(initial.tests, []);
  await ok(await f.publish(id));
  const listed = await dashboard(initial.memberships);
  assert.equal(listed.tests[0].state, "upcoming");
  assert.equal((await dashboard(listed.memberships)).unchanged, true);
  f.at("10:15");
  await ok(await f.edit(id, "11:15"));
  const extended = await dashboard(listed.memberships);
  assert.equal(extended.tests[0].closesAt, iso("11:15"));
  await ok(await f.edit(id, "10:50"));
  const shortened = await dashboard(extended.memberships);
  assert.equal(shortened.tests[0].closesAt, iso("10:50"));
  await ok(await f.closeAs(id, "entry"));
  const closed = await dashboard(shortened.memberships);
  assert.equal(closed.tests[0].state, "missed");
  await ok(await f.edit(id, "11:20"));
  const reopened = await dashboard(closed.memberships);
  assert.equal(reopened.tests[0].state, "open");
  await ok(await f.cancel(id));
  const cancelled = await dashboard(reopened.memberships);
  assert.deepEqual(cancelled.tests, []);
  const { scheduleRevision, ...rest } = f.db.get(path).fields;
  assert.ok(scheduleRevision.stringValue);
  assert.deepEqual(rest, original);
  assert.doesNotMatch(
    JSON.stringify(cancelled),
    /scheduleRevision|cancelReason/,
  );
});

test("reviewing a closure and a rejected transaction leave the list revision intact", async (t) => {
  const f = await fixture(t);
  const first = await dashboard();
  const preview = await ok(await f.reviewClose(f.id));
  assert.equal((await dashboard(first.memberships)).unchanged, true);
  const send = globalThis.fetch;
  const rejected = t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":commit")
      ? Response.json({}, { status: 409 })
      : send(url, init),
  );
  assert.equal(
    (await f.close(f.id, { mode: "entry", confirmation: preview.entry }))
      .status,
    409,
  );
  rejected.mock.restore();
  assert.equal((await dashboard(first.memberships)).unchanged, true);
  assert.equal((await f.list())[0].state, "open");
});

test("personal extra time and grant/revoke refresh the affected student's panel only", async (t) => {
  const f = await fixture(t);
  const other = (knownMemberships = null) =>
    listStudentTests(env, "b", true, { knownMemberships }).then(ok);
  await ok(await f.start(f.id));
  f.at("10:45");
  const before = await dashboard(),
    peer = await other();
  assert.equal(before.tests[0].state, "done");
  await ok(await f.extra(f.id, 5));
  const resumed = await dashboard(before.memberships);
  assert.equal(resumed.tests[0].state, "resume");
  assert.equal(resumed.tests[0].refreshInMs, 5 * 60000);
  assert.equal((await other(peer.memberships)).unchanged, true);
  f.at("11:01");
  const mine = await dashboard();
  const { permission } = await ok(await f.retake(f.id, "b"));
  const granted = await other(peer.memberships);
  assert.equal(granted.tests[0].permissionId, permission.permissionId);
  await ok(
    await handleResults(
      req(
        f.id,
        {
          action: "revoke",
          permissionId: permission.permissionId,
          reason: "Xato",
        },
        "POST",
        "&studentId=b",
        "none",
      ),
      env,
      "owner",
    ),
  );
  assert.equal((await other(granted.memberships)).tests[0].state, "missed");
  assert.equal((await dashboard(mine.memberships)).unchanged, true);
});

test("the server expires an unchanged list at opening, closing, personal deadlines and grading", async (t) => {
  const f = await fixture(t);
  f.at("09:50");
  const upcoming = await dashboard();
  f.at("10:00", -1);
  assert.equal((await dashboard(upcoming.memberships)).unchanged, true);
  f.at("10:00");
  const open = await dashboard(upcoming.memberships);
  assert.equal(open.tests[0].state, "open");
  const other = await listStudentTests(env, "b", true, {
    knownMemberships: null,
  }).then(ok);
  await ok(await f.start(f.id));
  const running = await dashboard();
  f.at("10:30");
  const finalizing = await dashboard(running.memberships);
  assert.equal(finalizing.tests[0].finalizing, true);
  f.at("10:30", 5001);
  const done = await dashboard(finalizing.memberships);
  assert.equal(done.tests[0].state, "done");
  assert.ok(!done.tests[0].finalizing);
  f.at("11:00");
  const closed = await listStudentTests(env, "b", true, {
    knownMemberships: other.memberships,
  }).then(ok);
  assert.equal(closed.tests[0].state, "missed");
});

function browser(t) {
  let now = 0;
  let wallOffset = 0;
  t.mock.method(Date, "now", () => now + wallOffset);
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
    (groups, tests, failures) =>
      updates.push({ groups, tests, ...(failures && { failures }) }),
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
  return {
    panel,
    calls,
    updates,
    tick,
    sleep: (ms) => {
      wallOffset += ms;
    },
  };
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

test("a partial dashboard never caches the failure or misses the next healthy deadline", async (t) => {
  const { panel, calls, updates, tick } = browser(t);
  panel.changed();
  await tick();
  calls[0].reply({
    ...approved,
    groups: [...approved.groups, { id: "b", name: "B", status: "approved" }],
    memberships: "",
    failedGroups: ["b"],
    tests: [{ refreshInMs: 500 }],
  });
  await tick();
  assert.deepEqual(updates[0].failures, ["b"]);
  await tick(500);
  assert.equal(calls[1].known, undefined);
  calls[1].reply({
    ...approved,
    tests: [],
    failedGroups: ["g"],
    memberships: "",
  });
  await tick();
  await tick(5000);
  assert.equal(calls[2].known, undefined);
  calls[2].reply({ ...approved, tests: [] });
  await tick();
  void panel.refresh();
  await tick();
  assert.equal(calls[3].known, "key");
});

test("a persistent outage in one group does not stop checks of healthy groups", async (t) => {
  const { panel, calls, tick } = browser(t);
  panel.changed();
  await tick();
  for (const delay of [2000, 5000, 15000, 30000, 60000, 300000]) {
    const previous = calls.length;
    calls.at(-1).reply({
      groups: [...approved.groups, { id: "b", name: "B", status: "approved" }],
      memberships: "",
      failedGroups: ["b"],
      tests: null,
    });
    await tick();
    await tick(delay);
    assert.equal(calls.length, previous + 1);
    assert.equal(calls.at(-1).known, undefined);
  }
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

test("a delayed response does not move the earliest boundary, including a response after it", async (t) => {
  const { panel, calls, tick } = browser(t);
  panel.changed();
  await tick(0);
  await tick(700);
  calls[0].reply({
    ...approved,
    tests: [{ refreshInMs: 60000 }, { refreshInMs: 1000 }],
  });
  await tick();
  await tick(299);
  assert.equal(calls.length, 1);
  await tick(1);
  assert.equal(calls[1].known, undefined);
  await tick(1400);
  calls[1].reply({ ...approved, tests: [{ refreshInMs: 1200 }] });
  await tick();
  await tick(250);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].known, undefined);
});

test("a scheduled load retries transient failures with bounded delays then returns to normal timing", async (t) => {
  const { panel, calls, tick, updates } = browser(t);
  panel.changed();
  await tick();
  calls[0].reply({ ...approved, tests: [{ refreshInMs: 1000 }] });
  await tick();
  await tick(1000);
  for (const delay of [2000, 5000, 15000, 30000, 60000]) {
    const n = calls.length;
    calls.at(-1).reply({}, 503);
    await tick();
    await tick(delay - 1);
    assert.equal(calls.length, n);
    await tick(1);
    assert.equal(calls.length, n + 1);
    assert.equal(calls.at(-1).known, undefined);
  }
  calls.at(-1).reply({ ...approved, tests: [{ refreshInMs: 400 }] });
  await tick();
  assert.equal(updates.filter((x) => x === "failed").length, 5);
  await tick(400);
  calls.at(-1).reply({ ...approved, tests: null });
  await tick();
  const n = calls.length;
  await tick(2000);
  assert.equal(calls.length, n + 1);
  assert.equal(calls.at(-1).known, undefined);
});

test("retries stop on permanent errors or repeated outages, manual retry stays available", async (t) => {
  const { panel, calls, tick } = browser(t);
  panel.changed();
  await tick();
  calls[0].reply({}, 403);
  await tick();
  await tick(600000);
  assert.equal(calls.length, 1);
  void panel.refresh(true);
  await tick();
  for (let n = 0; n < 6; n++) {
    calls.at(-1).reply({}, 503);
    await tick();
    await tick(60000);
  }
  await tick(600000);
  assert.equal(calls.length, 7);
  void panel.refresh(true);
  await tick();
  assert.equal(calls.length, 8);
});

test("an unresponsive request times out, its late reply cannot overwrite the successful retry", async (t) => {
  const { panel, calls, tick, updates } = browser(t);
  panel.changed();
  await tick();
  await tick(15000);
  assert.ok(calls[0].signal.aborted);
  await tick(2000);
  calls[1].reply({ ...approved, tests: [{ state: "open" }] });
  await tick();
  calls[0].reply({ ...approved, tests: [{ state: "upcoming" }] });
  await tick();
  assert.equal(updates.length, 2);
  assert.equal(updates[1].tests[0].state, "open");
});

test("visible approved groups check even an empty list, slow down when idle and stop without approval", async (t) => {
  const { panel, calls, tick } = browser(t);
  panel.changed();
  await tick();
  calls[0].reply({ ...approved, tests: [] });
  await tick();
  for (let n = 1; n <= 5; n++) {
    await tick(60000);
    assert.equal(calls[n].known, "key");
    calls[n].reply({ ...approved, unchanged: true });
    await tick();
  }
  await tick(299999);
  assert.equal(calls.length, 6);
  await tick(1);
  calls[6].reply({
    groups: [{ id: "x", status: "pending" }],
    memberships: "pending",
    tests: [],
  });
  await tick();
  await tick(900000);
  assert.equal(calls.length, 7);
});

test("the opening deadline preempts a slow periodic check and survives repeated wake events", async (t) => {
  const { panel, calls, tick } = browser(t);
  panel.changed();
  await tick();
  calls[0].reply({ ...approved, tests: [{ refreshInMs: 61500 }] });
  await tick();
  await tick(60000);
  assert.equal(calls[1].known, "key");
  await tick(1500);
  assert.ok(calls[1].signal.aborted);
  assert.equal(calls[2].known, undefined);
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("online"));
  await tick();
  assert.equal(calls.length, 3);
});

for (const mode of ["hidden", "offline"]) {
  test(
    mode +
      " panels suspend reads and recheck a missed deadline even when the monotonic clock slept",
    async (t) => {
      const { panel, calls, tick, sleep } = browser(t);
      panel.changed();
      await tick();
      calls[0].reply({ ...approved, tests: [{ refreshInMs: 60000 }] });
      await tick();
      const pause = (yes) => {
        if (mode === "hidden") {
          document.hidden = yes;
          document.dispatchEvent(new Event("visibilitychange"));
        } else {
          navigator.onLine = !yes;
          window.dispatchEvent(new Event(yes ? "offline" : "online"));
        }
      };
      pause(true);
      sleep(90000);
      await tick(500);
      assert.equal(calls.length, 1);
      pause(false);
      await tick();
      assert.equal(calls.length, 2);
      assert.equal(calls[1].known, undefined);
      calls[1].reply({ ...approved, tests: [] });
      await tick();
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
      await tick();
      assert.equal(calls.length, 2);
    },
  );
}

test("a decision on a previous application cannot approve or delete the new one", async (t) => {
  const f = await fixture(t);
  await ok(await f.change("remove"));
  await ok(await f.join());
  const response = await handleMembers(
    req("", undefined, "GET", "&groupId=" + f.group),
    env,
    "owner",
  );
  const { revision } = (await ok(response)).find((m) => m.uid === "a");
  assert.ok(revision);
  await ok(await f.change("reject"));
  await ok(await f.join());
  for (const action of ["approve", "remove"])
    assert.equal((await f.change(action, revision)).status, 409);
  assert.equal(f.db.get(f.member).fields.status.stringValue, "pending");
  await ok(await f.change("approve"));
  assert.equal((await f.change("requestReset", revision)).status, 409);
  assert.equal((await f.change("remove", revision)).status, 409);
  assert.equal(f.db.get(f.member).fields.status.stringValue, "approved");
});

for (const mode of ["manual", "afterClose", "afterAll"]) {
  test(
    "a submitted " +
      mode +
      " result becomes visible to an already open dashboard",
    async (t) => {
      const f = await setup(t, mode);
      const id = await f.make("fixed");
      f.at("10:10");
      await ok(await f.start(id));
      await ok(await f.finish(id));
      const first = await dashboard();
      assert.equal(first.tests[0].notices, undefined);
      assert.equal((await dashboard(first.memberships)).unchanged, true);
      f.at("11:01");
      if (mode === "manual") await ok(await f.release(id));
      const next = await dashboard(first.memberships);
      assert.deepEqual(next.tests?.[0].notices, ["result"]);
    },
  );
}

for (const field of ["studentId", "testId", "teacherId", "identity"]) {
  test(
    "one attempt with invalid " +
      field +
      " cannot hide the other tests or offer controls",
    async (t) => {
      const f = await fixture(t);
      const other = await f.make("fixed");
      await ok(await f.start(f.id));
      const sheet = f.db.get("attempts/" + f.id + "_a").fields;
      if (field === "identity") {
        delete sheet.attemptId;
        delete sheet.startedAt;
      } else sheet[field] = str("other");
      const { tests } = await dashboard();
      assert.equal(tests?.length, 2);
      assert.equal(tests.find((test) => test.id === other).state, "open");
      const bad = tests.find((test) => test.id === f.id);
      assert.equal(bad.state, "unavailable");
      assert.equal(bad.attemptId, undefined);
      assert.equal(bad.windowId, undefined);
      assert.equal(bad.notices, undefined);
    },
  );
}
test("the dashboard does not load answer bodies or question order for each attempt", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  const send = globalThis.fetch;
  let checked = 0;
  t.mock.method(globalThis, "fetch", (url, init) => {
    if (url.endsWith(":batchGet")) {
      const body = JSON.parse(init.body);
      if (body.documents.some((p) => p.includes("/attempts/"))) {
        checked++;
        assert.ok(body.mask?.fieldPaths.includes("attemptId"));
        assert.ok(
          !body.mask.fieldPaths.some((k) =>
            ["answers", "order", "answerRevisions", "reason"].includes(k),
          ),
        );
      }
    }
    return send(url, init);
  });
  assert.equal((await dashboard()).tests?.[0].state, "resume");
  assert.equal(checked, 1);
});

const decisions = (f, actor = "owner", cursor = "") =>
  handleMembers(
    req(
      "",
      undefined,
      "GET",
      "&groupId=" + f.group + "&history=1&cursor=" + encodeURIComponent(cursor),
    ),
    env,
    actor,
  );
test("decisions are state-specific, replayable and limited to the group owner", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.change("reject")).status, 409);
  const old = f.db.get(f.member).updateTime;
  await ok(await f.change("remove"));
  await ok(await f.change("remove", old));
  await ok(await f.join());
  assert.equal((await f.change("remove")).status, 409);
  const pending = f.db.get(f.member).updateTime;
  await ok(await f.change("reject"));
  await ok(await f.change("reject", pending));
  assert.equal((await f.change("approve", pending)).status, 409);
  await ok(await f.join());
  assert.equal((await f.change("reject", pending)).status, 409);
  const next = f.db.get(f.member).updateTime;
  await ok(await f.change("approve"));
  const rev = f.revision();
  await ok(await f.change("approve", next));
  assert.equal(f.revision(), rev);
  assert.equal((await decisions(f, "other")).status, 404);
  const { events } = await ok(await decisions(f));
  assert.deepEqual(events.map((e) => e.action).sort(), [
    "approve",
    "reject",
    "remove",
  ]);
  assert.ok(
    events.every((e) => e.actor === "owner" && e.uid === "a" && e.name === "A"),
  );
});
test("parallel opposite decisions write one outcome and history pages do not overlap", async (t) => {
  const f = await fixture(t);
  await ok(await f.change("remove"));
  for (let i = 0; i < 9; i++) {
    await ok(await f.join());
    await ok(await f.change("reject"));
  }
  await ok(await f.join());
  const replies = await Promise.all([f.change("reject"), f.change("approve")]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  assert.equal(!!f.db.get(f.member), replies[1].ok);
  const page = await ok(await decisions(f));
  assert.equal(page.events.length, 10);
  assert.ok(page.next);
  const rest = await ok(await decisions(f, "owner", page.next));
  assert.equal(rest.events.length, 1);
  assert.equal(
    new Set([...page.events, ...rest.events].map((e) => e.id)).size,
    11,
  );
});

test("removal protects unfinished work and retains the submitted grade through rejoining", async (t) => {
  const f = await fixture(t);
  const previous = f.db.get(f.member).updateTime;
  await ok(await f.start(f.id));
  await ok(await f.answer(f.id));
  assert.equal((await f.change("remove", previous)).status, 409);
  const blocked = await f.change("remove");
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, "ACTIVE_ATTEMPT");
  assert.deepEqual((await ok(await decisions(f))).events, []);
  await ok(await f.finish(f.id));
  const path = "attempts/" + f.id + "_a";
  const submitted = structuredClone(f.db.get(path));
  assert.equal(submitted.fields.status.stringValue, "submitted");
  await ok(await f.change("remove"));
  assert.equal((await f.start(f.id)).status, 404);
  await ok(await f.join());
  await ok(await f.change("approve"));
  assert.deepEqual(f.db.get(path), submitted);
});
test("removal waits through the last-answer buffer but does not depend on the grading queue", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  f.at("10:40", 5000);
  assert.equal((await f.change("remove")).status, 409);
  f.at("10:40", 5001);
  await ok(await f.change("remove"));
  const attempt = f.db.get("attempts/" + f.id + "_a");
  const before = attempt.updateTime;
  assert.equal((await f.extra(f.id, 10)).status, 409);
  await ok(await f.join());
  assert.equal((await f.extra(f.id, 10)).status, 409);
  assert.equal(f.db.get("attempts/" + f.id + "_a").updateTime, before);
});
test("starting after the removal query invalidates its commit", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      !raced &&
      url.endsWith(":commit") &&
      JSON.parse(init.body).writes.some((w) => w.delete)
    ) {
      raced = true;
      await ok(await f.start(f.id));
    }
    return send(url, init);
  });
  assert.equal((await f.change("remove")).status, 409);
  assert.ok(raced);
  assert.ok(f.db.get(f.member));
  await ok(await f.answer(f.id));
});
test("cancelled and unrelated attempts do not prevent removal", async (t) => {
  const f = await fixture(t);
  const other = await f.make("full");
  await ok(await f.start(f.id));
  await ok(await f.start(other));
  f.db.get("tests/" + other).fields.groupId = str(crypto.randomUUID());
  f.db.get("tests/" + f.id).fields.status = str("cancelled");
  await ok(await f.change("remove"));
});

test("old work cannot be extended after reapproval, a new attempt belongs to the new membership", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  f.at("10:41");
  await ok(await f.change("remove"));
  await ok(await f.join());
  await ok(await f.change("approve"));
  assert.equal((await f.extra(f.id, 5)).status, 412);
  const second = await f.make("full");
  await ok(await f.start(second));
  const id = f.db.get(f.member).fields.membershipId.stringValue;
  assert.ok(id);
  assert.equal(
    f.db.get("attempts/" + second + "_a").fields.membershipId.stringValue,
    id,
  );
  await ok(await f.extra(second, 5));
  await ok(await f.answer(second));
  await ok(await f.finish(second));
});
test("legacy unfinished work cannot be resumed through a new application", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  f.db.put(f.member, { status: str("pending") });
  assert.equal((await f.change("approve")).status, 409);
  assert.equal(f.db.get(f.member).fields.status.stringValue, "pending");
  f.at("10:41");
  await ok(await f.change("approve"));
  assert.equal((await f.extra(f.id, 5)).status, 412);
});

test("a mismatched active attempt cannot be resumed, changed or submitted by a later membership", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  const path = "attempts/" + f.id + "_a";
  const before = structuredClone(f.db.get(path));
  f.db.put(f.member, {
    ...f.db.get(f.member).fields,
    membershipId: str("next"),
  });
  assert.equal((await f.list())[0].state, "unavailable");
  assert.equal((await f.start(f.id, "a", "&resume=1")).ok, false);
  assert.equal((await f.answer(f.id)).status, 404);
  assert.equal((await f.finish(f.id)).ok, false);
  assert.deepEqual(f.db.get(path), before);
});

test("rejoining preserves a grade and requires a fresh grant to start a second attempt", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  await ok(await f.answer(f.id));
  await ok(await f.finish(f.id));
  const path = "attempts/" + f.id + "_a";
  const first = f.db.get(path).fields;
  await ok(await f.change("remove"));
  await ok(await f.join());
  await ok(await f.change("approve"));
  assert.equal((await f.list())[0].state, "done");
  assert.equal(
    (await ok(await f.start(f.id, "a", "&preview=1"))).alreadyStarted,
    true,
  );
  await ok(await f.retake(f.id, "a"));
  assert.equal((await f.list())[0].retake, true);
  await ok(await f.start(f.id));
  const next = f.db.get(path).fields;
  assert.equal(next.previousAttemptId.stringValue, first.attemptId.stringValue);
  assert.equal(
    next.membershipId.stringValue,
    f.db.get(f.member).fields.membershipId.stringValue,
  );
  assert.deepEqual(
    f.db.get("attemptHistory/" + first.attemptId.stringValue).fields.score,
    first.score,
  );
});
