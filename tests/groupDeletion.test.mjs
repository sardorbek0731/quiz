import test from "node:test";
import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";
import { req, ok, newDraftRequest } from "./quiz.mjs";
const { createGroup, listGroups, updateGroup } = await import(
  "../worker/groups.ts"
);
const { deleteGroup } = await import("../worker/groupDeletion.ts");
const { createTest } = await import("../worker/tests.ts");
const str = (stringValue) => ({ stringValue });
async function fixture(t, archive = true) {
  const db = mockFirestore(t);
  const creation = { name: "Algebra", requestId: crypto.randomUUID() };
  const create = (body = creation) => createGroup(req("", body), env, "owner");
  const initial = await ok(await create());
  const id = initial.id,
    path = "groups/" + id;
  const change = (row, archived) =>
    updateGroup(
      req(
        id,
        {
          archived,
          requestId: crypto.randomUUID(),
          revision: row.revision,
          expectedCode: row.code,
          expectedOpen: row.joinOpen,
        },
        "PATCH",
      ),
      env,
      "owner",
    );
  const row = archive ? await ok(await change(initial, true)) : initial;
  const command = {
    expectedCode: row.code,
    expectedOpen: false,
    revision: row.revision,
    requestId: crypto.randomUUID(),
    confirmDelete: id,
  };
  const remove = (patch = {}, owner = "owner") =>
    deleteGroup(req(id, { ...command, ...patch }, "DELETE"), env, owner);
  const draft = () =>
    createTest(newDraftRequest({ title: "D", groupId: id }), env, "owner");
  return { db, id, path, create, initial, change, row, command, remove, draft };
}
test("only the archived empty group is deleted, codes stay retired and creation cannot replay", async (t) => {
  const f = await fixture(t);
  const other = await ok(
    await f.create({ name: "Algebra", requestId: crypto.randomUUID() }),
  );
  const result = await ok(await f.remove());
  assert.deepEqual(result, { deleted: f.id, requestId: f.command.requestId });
  assert.deepEqual(await ok(await f.remove()), result);
  assert.equal((await f.remove({}, "other")).status, 404);
  assert.equal(
    (await f.remove({ requestId: crypto.randomUUID() })).status,
    404,
  );
  assert.ok(!f.db.get(f.path));
  for (const code of [f.initial.code, f.row.code]) {
    const fields = f.db.get("codes/" + code).fields;
    assert.equal(fields.retired.booleanValue, true);
    assert.ok(!fields.groupId);
  }
  assert.equal((await f.create()).status, 409);
  assert.equal((await f.change(f.row, false)).status, 404);
  assert.equal((await f.draft()).status, 404);
  assert.deepEqual(
    (await ok(await listGroups(env, "owner"))).map((g) => g.id),
    [other.id],
  );
});
test("deletion requires exact confirmation, ownership and current archived revision", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.remove({}, "other")).status, 404);
  for (const patch of [
    { confirmDelete: crypto.randomUUID() },
    { archived: false },
    { expectedOpen: true },
    { requestId: null },
    { revision: 0 },
  ])
    assert.equal((await f.remove(patch)).status, 400);
  for (const patch of [{ revision: 2 }, { expectedCode: f.initial.code }])
    assert.equal((await f.remove(patch)).status, 409);
  const active = await ok(await f.change(f.row, false));
  assert.equal((await f.remove({ revision: active.revision })).status, 409);
  await ok(await f.change(active, true));
  assert.equal((await f.remove()).status, 409);
  assert.ok(f.db.get(f.path));
});
for (const collection of [
  "members",
  "events",
  "tests",
  "groupApplications",
  "users",
  "attempts",
  "permissions",
]) {
  test("deletion preserves " + collection + " dependencies", async (t) => {
    const f = await fixture(t);
    const path =
      (["members", "events"].includes(collection) ? f.path + "/" : "") +
      collection +
      "/one";
    f.db.put(
      path,
      collection === "users"
        ? { groupIds: { arrayValue: { values: [str(f.id)] } } }
        : { groupId: str(f.id), status: str("approved") },
    );
    assert.equal((await f.remove()).status, 409);
    assert.ok(f.db.get(f.path) && f.db.get(path));
    assert.equal(
      f.db.get("codes/" + f.row.code).fields.groupId.stringValue,
      f.id,
    );
  });
}
test("a real draft prevents deletion even after archive", async (t) => {
  const f = await fixture(t, false);
  const draft = await ok(await f.draft());
  const row = await ok(await f.change(f.initial, true));
  assert.equal(
    (await f.remove({ revision: row.revision, expectedCode: row.code })).status,
    409,
  );
  assert.ok(f.db.get("tests/" + draft.id));
});
test("incomplete dependency check fails closed", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":runQuery") ? Response.json([]) : send(url, init),
  );
  assert.equal((await f.remove()).status, 503);
  assert.ok(f.db.get(f.path));
});
test("unknown legacy activity or publication history prevents deletion", async (t) => {
  const f = await fixture(t);
  const fields = f.db.get(f.path).fields;
  for (const change of [
    { scopedActivity: { booleanValue: false } },
    { scheduleRevision: str("past") },
  ]) {
    f.db.put(f.path, { ...fields, ...change });
    assert.equal((await f.remove()).status, 409);
  }
});
test("lost deletion confirmation is recovered without another write", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (url.endsWith(":commit")) {
      writes++;
      throw Error("lost");
    }
    return response;
  });
  await ok(await f.remove());
  assert.equal(writes, 1);
});
test("a missing transaction marker prevents a grouped draft write", async (t) => {
  const f = await fixture(t, false);
  const send = globalThis.fetch;
  let commits = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit")) commits++;
    const response = await send(url, init);
    if (url.endsWith(":batchGet") && JSON.parse(init.body).newTransaction)
      return Response.json((await response.json()).slice(1));
    return response;
  });
  assert.equal((await f.draft()).status, 503);
  assert.equal(commits, 0);
});

test("a delayed application cannot join after archive and deletion", async (t) => {
  const { handleStudentGroups } = await import("../worker/studentGroups.ts");
  const f = await fixture(t, false);
  f.db.put("users/new", {
    name: str("New"),
    login: str("new1"),
    role: str("student"),
  });
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      const row = await ok(await f.change(f.initial, true));
      await ok(
        await f.remove({ revision: row.revision, expectedCode: row.code }),
      );
    }
    return send(url, init);
  });
  const response = await handleStudentGroups(
    req("", { code: f.initial.code, requestId: crypto.randomUUID() }),
    env,
    "new",
  );
  assert.ok(raced);
  assert.equal(response.ok, false);
  assert.ok(!f.db.get(f.path) && !f.db.get(f.path + "/members/new"));
  assert.ok(!f.db.get("users/new").fields.groupIds);
});

test("a mismatched invitation and a mixed restore/delete request leave both records alone", async (t) => {
  const f = await fixture(t);
  const mixed = req(f.id, { ...f.command, archived: false }, "PATCH");
  assert.equal((await updateGroup(mixed, env, "owner")).status, 400);
  const path = "codes/" + f.row.code;
  f.db.put(path, { groupId: str("other") });
  assert.equal((await f.remove()).status, 409);
  assert.equal(f.db.get(path).fields.groupId.stringValue, "other");
  assert.equal(f.db.get(f.path).fields.archived.booleanValue, true);
});

test("restore beats a concurrent deletion", async (t) => {
  const f = await fixture(t);
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      await ok(await f.change(f.row, false));
    }
    return send(url, init);
  });
  assert.equal((await f.remove()).status, 409);
  assert.equal(f.db.get(f.path).fields.archived.booleanValue, false);
});
test("delayed draft commit cannot recreate a link after archive and deletion", async (t) => {
  const f = await fixture(t, false);
  const send = globalThis.fetch;
  let raced = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!raced && url.endsWith(":commit")) {
      raced = true;
      const row = await ok(await f.change(f.initial, true));
      await ok(
        await f.remove({ revision: row.revision, expectedCode: row.code }),
      );
    }
    return send(url, init);
  });
  const result = await f.draft();
  assert.ok(raced);
  assert.equal(result.ok, false);
  assert.ok(!f.db.get(f.path));
});
