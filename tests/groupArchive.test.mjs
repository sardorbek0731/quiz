import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, ok, req } from "./quiz.mjs";
const { updateGroup, listGroups } = await import("../worker/groups.ts");
const { handleStudentGroups } = await import("../worker/studentGroups.ts");
const { handleMembers } = await import("../worker/members.ts");
const { listStudentTests } = await import("../worker/studentTests.ts");
const str = (stringValue) => ({ stringValue });
async function fixture(t, mode = "instant") {
  const f = await setup(t, mode);
  const draft = (await ok(await f.save("fixed"))).id;
  const group = (await ok(await f.draft(draft))).groupId;
  const path = "groups/" + group;
  const fields = () => f.db.get(path).fields;
  const code = "ABC234";
  f.db.put(path, {
    ...fields(),
    code: str(code),
    joinOpen: { booleanValue: true },
  });
  f.db.put("codes/" + code, { groupId: str(group) });
  const command = (change = { archived: true }) => ({
    requestId: crypto.randomUUID(),
    expectedCode: fields().code.stringValue,
    expectedOpen: fields().joinOpen.booleanValue,
    revision: Number(fields().managementRevision?.integerValue ?? 0),
    ...change,
  });
  const send = (body = command(), teacher = "owner") =>
    updateGroup(req(group, body, "PATCH"), env, teacher);
  const join = (code) =>
    handleStudentGroups(
      req("", { code, requestId: crypto.randomUUID() }),
      env,
      "new",
    );
  f.db.put("users/new", {
    name: str("New"),
    login: str("new1"),
    role: str("student"),
  });
  const dashboard = (knownMemberships) =>
    listStudentTests(env, "a", true, { knownMemberships }).then(ok);
  const restore = () => send(command({ archived: false }));
  return {
    ...f,
    draft,
    group,
    path,
    fields,
    command,
    send,
    join,
    code,
    dashboard,
    restore,
  };
}

test("archive retires the invitation and restores the same group closed with a fresh code", async (t) => {
  const f = await fixture(t);
  const before = await f.dashboard();
  const archive = f.command();
  assert.equal((await f.send(archive, "other")).status, 404);
  assert.equal((await f.restore()).status, 409);
  const saved = await ok(await f.send(archive));
  assert.equal(saved.archived, true);
  assert.equal(saved.joinOpen, false);
  assert.deepEqual(await ok(await f.send(archive)), saved);
  const [row] = await ok(await listGroups(env, "owner"));
  assert.equal(row.archived, true);
  assert.equal(row.id, f.group);
  const archived = await f.dashboard(before.memberships);
  assert.ok(archived.groups[0].archived);
  assert.equal((await f.join(f.code)).ok, false);
  for (const patch of [
    { name: "New" },
    { joinOpen: true },
    { newCode: true },
    { archived: true },
  ])
    assert.equal((await f.send(f.command(patch))).status, 409);
  assert.equal((await f.publish(f.draft)).status, 409);
  assert.equal((await f.save("fixed")).status, 409);
  const member = f.db.get(f.path + "/members/a");
  assert.equal(
    (
      await handleMembers(
        req(
          "",
          { action: "remove", uid: "a", revision: member.updateTime },
          "POST",
          "&groupId=" + f.group,
        ),
        env,
        "owner",
      )
    ).status,
    409,
  );
  const restore = f.command({ archived: false });
  const restored = await ok(await f.send(restore));
  assert.deepEqual(await ok(await f.send(restore)), restored);
  assert.equal(restored.joinOpen, false);
  assert.equal(restored.archived, false);
  assert.notEqual(restored.code, f.code);
  assert.equal(f.db.get("codes/" + f.code).fields.retired.booleanValue, true);
  assert.equal((await f.send(archive)).status, 409);
  assert.equal((await f.join(restored.code)).ok, false);
  await ok(await f.send(f.command({ joinOpen: true })));
  assert.equal((await f.join(f.code)).ok, false);
  await ok(await f.join(restored.code));
  assert.deepEqual(
    (await f.dashboard(archived.memberships)).groups,
    before.groups,
  );
  await ok(await f.publish(f.draft));
});

test("pending applications in this group must be resolved first", async (t) => {
  const f = await fixture(t);
  f.db.put("groups/other/members/new", { status: str("pending") });
  await ok(await f.join(f.code));
  assert.equal((await f.send()).status, 409);
  const revision = f.db.get(f.path + "/members/new").updateTime;
  await ok(
    await handleMembers(
      req(
        "",
        { action: "reject", uid: "new", revision },
        "POST",
        "&groupId=" + f.group,
      ),
      env,
      "owner",
    ),
  );
  await ok(await f.send());
});

test("future and open tests, then a full-time attempt after entry closes block archiving", async (t) => {
  const f = await fixture(t);
  const id = await f.make("full");
  assert.equal((await f.send()).status, 409);
  f.at("10:55");
  assert.equal((await f.send()).status, 409);
  await ok(await f.start(id));
  f.at("11:01");
  assert.equal((await f.send()).status, 409);
  await ok(await f.answer(id));
  await ok(await f.finish(id));
  const before = await f.results(id);
  await ok(await f.send());
  assert.deepEqual(await f.results(id), before);
  assert.equal((await ok(await f.start(id, "a", "&result=1"))).score, 1);
  assert.equal((await f.retake(id, "a")).status, 409);
  assert.equal((await f.edit(id, "12:00")).status, 409);
  await ok(await f.restore());
  await ok(await f.edit(id, "12:00"));
});

test("active permissions block archiving, revoked grants do not, manual grades remain releasable", async (t) => {
  const f = await fixture(t, "manual");
  const id = await f.make("fixed");
  f.at("10:10");
  await ok(await f.start(id));
  await ok(await f.finish(id));
  f.at("11:10");
  await ok(await f.retake(id, "b"));
  assert.equal((await f.send()).status, 409);
  await ok(await f.retake(id, "b", { action: "revoke" }));
  await ok(await f.send());
  await ok(await f.release(id));
  assert.equal((await ok(await f.start(id, "a", "&result=1"))).score, 0);
});

test("a cancelled test does not keep the group active", async (t) => {
  const f = await fixture(t);
  const id = await f.make("fixed");
  f.at("10:10");
  await ok(await f.start(id));
  await ok(await f.cancel(id));
  await ok(await f.send());
  await ok(await f.restore());
  assert.equal(f.db.get("tests/" + id).fields.status.stringValue, "cancelled");
});

test("archive is owner-only, exclusive and retryable after a lost commit response", async (t) => {
  const f = await fixture(t);
  for (const change of [
    { archived: null },
    { archived: "true" },
    { archived: true, name: "N" },
    { archived: true, joinOpen: false },
    { archived: true, newCode: true },
  ])
    assert.equal((await f.send(f.command(change))).status, 400);
  const command = f.command();
  const send = globalThis.fetch;
  let commits = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (url.endsWith(":commit")) {
      commits++;
      throw Error("lost");
    }
    return response;
  });
  const saved = await ok(await f.send(command));
  assert.deepEqual(await ok(await f.send(command)), saved);
  assert.equal((await f.send({ ...command, archived: false })).status, 409);
  assert.equal(commits, 1);
});

test("an unavailable archive check cannot hide the group or retire the invitation", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":runQuery")
      ? Response.json([{ error: {} }])
      : send(url, init),
  );
  assert.equal((await f.send()).status, 503);
  assert.equal(f.fields().joinOpen.booleanValue, true);
  assert.equal(f.db.get("codes/" + f.code).fields.groupId.stringValue, f.group);
});

for (const action of ["join", "grant"]) {
  test(
    "archive wins a race against a pending " + action + " commit",
    async (t) => {
      const f = await fixture(t);
      const id = await f.make("fixed");
      f.at("11:10");
      const send = globalThis.fetch;
      let raced = false;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        if (!raced && url.endsWith(":commit")) {
          raced = true;
          await ok(await f.send());
        }
        return send(url, init);
      });
      const response = await (action === "join"
        ? f.join(f.code)
        : f.retake(id, "b"));
      assert.equal(raced, true);
      assert.equal(response.ok, false);
      assert.equal(f.fields().archived.booleanValue, true);
      assert.ok(!f.db.get(f.path + "/members/new"));
      assert.ok(!f.db.get("permissions/" + id + "_b"));
    },
  );
}

test("expired grants do not prevent archive and restore never renews them", async (t) => {
  const f = await fixture(t);
  const id = await f.make("fixed");
  f.at("11:10");
  await ok(
    await f.retake(id, "b", {
      expiresAt: new Date(Date.now() + 600000).toISOString(),
    }),
  );
  f.at("11:21");
  await ok(await f.send());
  await ok(await f.restore());
  assert.equal((await f.start(id, "b")).ok, false);
});

test("broken code mapping prevents archiving and preserves the other group", async (t) => {
  const f = await fixture(t);
  f.db.put("codes/" + f.code, { groupId: str("other") });
  assert.equal((await f.send()).status, 409);
  assert.equal(f.fields().joinOpen.booleanValue, true);
  assert.equal(f.db.get("codes/" + f.code).fields.groupId.stringValue, "other");
});

test("legacy permissions in the second batch are checked only for this group", async (t) => {
  const f = await fixture(t);
  const id = await f.make("fixed");
  const fields = f.db.get("tests/" + id).fields;
  for (let i = 0; i < 29; i++) f.db.put("tests/" + crypto.randomUUID(), fields);
  const last = crypto.randomUUID(),
    other = crypto.randomUUID();
  f.db.put("tests/" + last, fields);
  f.db.put("tests/" + other, { ...fields, groupId: str(crypto.randomUUID()) });
  f.at("11:10");
  for (const testId of [last, other])
    f.db.put("permissions/" + testId + "_b", {
      testId: str(testId),
      studentId: str("b"),
      expiresAt: {
        timestampValue: new Date(Date.now() + 600000).toISOString(),
      },
    });
  assert.equal((await f.send()).status, 409);
  f.db.put("attempts/" + last + "_b", {
    testId: str(last),
    studentId: str("b"),
    status: str("submitted"),
  });
  await ok(await f.send());
});
