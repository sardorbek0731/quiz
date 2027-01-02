import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { ok, req, setup } from "./quiz.mjs";
const { handleMembers } = await import("../worker/members.ts");
const { handleStudentGroups } = await import("../worker/studentGroups.ts");
const str = (stringValue) => ({ stringValue });
async function fixture(t) {
  const f = await setup(t, "instant"),
    id = await f.make("fixed");
  f.at("10:05");
  const group = f.db.get("tests/" + id).fields.groupId.stringValue,
    path = "groups/" + group,
    member = path + "/members/a";
  const roster = () =>
    handleMembers(req("", undefined, "GET", "&groupId=" + group), env, "owner");
  const change = (action, identity) =>
    handleMembers(
      req(
        "",
        { action, identity, uid: "a", revision: f.db.get(member).updateTime },
        "POST",
        "&groupId=" + group,
      ),
      env,
      "owner",
    );
  const patch = (key, fields) =>
    f.db.put(key, { ...f.db.get(key).fields, ...fields });
  const row = async () =>
    (await f.review(id)).students.find((s) => s.uid === "a");
  return { ...f, id, group, path, member, roster, change, patch, row };
}
function memberPage(group, token, teacher = "owner") {
  const request = req("", undefined, "GET", "&page=1&groupId=" + group);
  if (token) request.headers.set("X-Members-Page", encodeURIComponent(token));
  return handleMembers(request, env, teacher);
}

test("member pages prioritize pending applications and resolve only visible profiles at one snapshot", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 97; i++) {
    const uid = "p" + i;
    f.db.put(f.path + "/members/" + uid, {
      status: str(i === 0 ? "pending" : "approved"),
    });
    f.db.put("users/" + uid, {
      role: str("student"),
      name: str(uid),
      login: str("login" + uid),
    });
  }
  f.db.snapshot(new Date(Date.now()).toISOString());
  const send = globalThis.fetch;
  let profiles = 0,
    members = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (url.endsWith(":batchGet"))
      profiles += JSON.parse(init.body).documents.filter((p) =>
        p.includes("/users/"),
      ).length;
    if (url.includes("/members?"))
      members += (await response.clone().json()).documents.length;
    return response;
  });
  const first = await ok(await memberPage(f.group));
  assert.equal(members, 25);
  assert.equal(profiles, 25);
  assert.equal(first.members.length, 25);
  assert.equal(first.members[0].uid, "p0");
  assert.ok(first.next);
  f.db.put(f.path + "/members/p0", { status: str("approved") });
  f.patch("users/a", { name: str("New") });
  const all = [...first.members];
  let cursor = first.next;
  for (let i = 0; i < 3; i++) {
    const page = await ok(await memberPage(f.group, cursor));
    all.push(...page.members);
    cursor = page.next;
  }
  assert.ok(!cursor);
  assert.equal(members, 100);
  assert.equal(profiles, 100);
  assert.equal(new Set(all.map((m) => m.uid)).size, 100);
  assert.equal(all.find((m) => m.uid === "a").name, "a");
  assert.equal((await memberPage(f.group, first.next, "other")).status, 404);
  const other = crypto.randomUUID();
  f.db.put("groups/" + other, { teacherId: str("owner") });
  assert.equal((await memberPage(other, first.next)).status, 409);
  f.at("11:45");
  assert.equal((await memberPage(f.group, first.next)).status, 409);
});

test("roster, report and closing preview follow the current profile by UID", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  f.patch("users/a", { name: str("Ali"), login: str("ali1") });
  f.patch("users/b", { name: str("Ali") });
  const list = await ok(await f.roster());
  assert.deepEqual(
    list
      .filter((s) => s.name === "Ali")
      .map((s) => s.login)
      .sort(),
    ["ali1", "user_b"],
  );
  assert.equal((await f.row()).login, "ali1");
  assert.equal((await ok(await f.reviewClose(f.id))).students[0].name, "Ali");
  assert.equal(f.db.get(f.member).fields.name.stringValue, "a");
});
test("rename preserves the roster, published score, draft selection and report", async (t) => {
  const { updateGroup } = await import("../worker/groups.ts");
  const f = await fixture(t);
  const { id } = await ok(await f.save("fixed"));
  f.patch(f.path, { code: str("ABC234"), joinOpen: { booleanValue: true } });
  f.db.put("codes/ABC234", { groupId: str(f.group) });
  await ok(await f.start(f.id));
  await ok(await f.answer(f.id));
  await ok(await f.finish(f.id));
  const result = await f.row();
  assert.equal(result.score, 1);
  const roster = await ok(await f.roster());
  const draft = await ok(await f.draft(id));
  const before = await f.list();
  const change = req(
    f.group,
    {
      name: "New",
      expectedCode: "ABC234",
      expectedOpen: true,
      revision: 0,
      requestId: crypto.randomUUID(),
    },
    "PATCH",
  );
  await ok(await updateGroup(change, env, "owner"));
  assert.deepEqual(await f.row(), result);
  assert.deepEqual(await ok(await f.roster()), roster);
  assert.deepEqual(await ok(await f.draft(id)), draft);
  assert.deepEqual(
    await f.list(),
    before.map((row) => ({ ...row, groupName: "New" })),
  );
});

test("an invisible profile cannot verify a student's identity or change a result", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  await ok(await f.answer(f.id));
  await ok(await f.finish(f.id));
  const before = await f.row();
  f.patch("users/a", { name: str("\u200b") });
  const after = await f.row();
  assert.equal(after.profileUnavailable, true);
  assert.equal(after.score, before.score);
  assert.equal((await f.change("requestReset")).status, 404);
});

test("an invalid profile cannot replace a grade or authorize a password request", async (t) => {
  const f = await fixture(t);
  await ok(await f.start(f.id));
  await ok(await f.answer(f.id));
  await ok(await f.finish(f.id));
  const before = await f.row();
  assert.equal(typeof before.score, "number");
  f.patch("users/a", { role: str("teacher"), name: str("Private") });
  const after = await f.row();
  assert.equal(after.score, before.score);
  assert.equal(after.profileUnavailable, true);
  assert.equal(after.login, undefined);
  assert.notEqual(after.name, "Private");
  assert.equal((await f.change("requestReset")).status, 404);
  assert.equal((await f.change("approve")).status, 409);
});
test("approval rejects outdated identity then repairs the member copy and index together", async (t) => {
  const f = await fixture(t);
  f.patch(f.member, { status: str("pending") });
  f.patch("users/a", {
    groupIds: { arrayValue: {} },
    name: str("Ali"),
    login: str("ali1"),
  });
  assert.equal(
    (await f.change("approve", { name: "a", login: "user_a" })).status,
    409,
  );
  assert.equal(f.db.get(f.member).fields.status.stringValue, "pending");
  await ok(await f.change("approve", { name: "Ali", login: "ali1" }));
  assert.equal(f.db.get(f.member).fields.login.stringValue, "ali1");
  assert.equal(f.db.get(f.member).fields.name.stringValue, "Ali");
  assert.deepEqual(f.db.get("users/a").fields.groupIds.arrayValue.values, [
    str(f.group),
  ]);
});
test("a profile edit during enrollment forces a clean retry", async (t) => {
  const f = await fixture(t);
  await ok(await f.change("remove"));
  f.patch(f.path, { code: str("ABC234"), joinOpen: { booleanValue: true } });
  f.db.put("codes/ABC234", { groupId: str(f.group) });
  const send = globalThis.fetch;
  let once = true;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit") && once) {
      once = false;
      f.patch("users/a", { name: str("Ali") });
    }
    return send(url, init);
  });
  const join = () =>
    handleStudentGroups(
      req("", { code: "ABC234", requestId: crypto.randomUUID() }),
      env,
      "a",
    );
  assert.equal((await join()).status, 409);
  assert.equal(f.db.get(f.member), undefined);
  await ok(await join());
  assert.equal(f.db.get(f.member).fields.name.stringValue, "Ali");
});

test("incomplete profile reads cannot silently substitute stale member data", async (t) => {
  const f = await fixture(t);
  const { handleResults } = await import("../worker/results.ts");
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (
      url.endsWith(":batchGet") &&
      JSON.parse(init.body).documents.every((p) => p.includes("/users/"))
    )
      return Response.json([]);
    return send(url, init);
  });
  assert.equal((await f.roster()).status, 503);
  assert.equal(
    (await handleResults(req(f.id, undefined, "GET"), env, "owner")).status,
    503,
  );
});
test("removal from an unresolved row requires review if the profile recovers", async (t) => {
  const f = await fixture(t);
  f.patch("users/a", { name: str(" ") });
  assert.equal(
    (await ok(await f.roster())).find((s) => s.uid === "a").profileUnavailable,
    true,
  );
  f.patch("users/a", { name: str("Ali") });
  assert.equal((await f.change("remove", null)).status, 409);
  assert.ok(f.db.get(f.member));
});
