import test from "node:test";
import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";
import { req } from "./quiz.mjs";
const { createGroup, updateGroup, listGroups } = await import(
  "../worker/groups.ts"
);

test("a stale teacher page cannot rotate a new code or reopen enrollment", async (t) => {
  const db = mockFirestore(t);
  const { id, code } = await (
    await createGroup(req("", { name: "Sinf" }), env, "owner")
  ).json();
  const change = (expectedCode, expectedOpen, patch) =>
    updateGroup(
      req(id, { expectedCode, expectedOpen, ...patch }, "PATCH"),
      env,
      "owner",
    );
  assert.equal((await change(code, true, { joinOpen: false })).status, 200);
  assert.equal((await change(code, true, { newCode: true })).status, 409);
  const rotated = await change(code, false, { newCode: true });
  assert.equal(rotated.status, 200);
  const next = (await rotated.json()).code;
  assert.notEqual(next, code);
  assert.equal(db.get("codes/" + code), undefined);
  assert.equal(db.get("codes/" + next).fields.groupId.stringValue, id);
  assert.equal((await change(code, false, { joinOpen: true })).status, 409);
  assert.equal((await change(next, false, { joinOpen: true })).status, 200);
  const rows = await (await listGroups(env, "owner")).json();
  assert.deepEqual(rows, [{ id, code: next, name: "Sinf", joinOpen: true }]);
});
const { createTeacher } = await import("../worker/users.ts");
const { registerStudent } = await import("../worker/students.ts");
const { handleStudentGroups } = await import("../worker/studentGroups.ts");

function enrollment(t, registration, change) {
  const db = mockFirestore(t);
  const id = crypto.randomUUID(),
    path = "groups/" + id,
    text = (stringValue) => ({ stringValue });
  db.put("codes/ABC234", { groupId: text(id) });
  const group = { code: text("ABC234"), joinOpen: { booleanValue: true } };
  db.put(path, group);
  if (!registration)
    db.put("users/a", {
      name: text("Ali"),
      login: text("ali1"),
      role: text("student"),
    });
  const send = globalThis.fetch;
  let created = 0,
    deleted = 0,
    writes = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/accounts")) {
      created++;
      return Response.json({ localId: "a" });
    }
    if (url.endsWith(":delete")) {
      deleted++;
      return Response.json({});
    }
    if (url.endsWith(":commit")) {
      writes++;
      if (change === "close")
        db.put(path, { ...group, joinOpen: { booleanValue: false } });
      if (change === "rotate") db.put(path, { ...group, code: text("NEW234") });
    }
    const res = await send(url, init);
    if (url.endsWith(":commit") && change === "lost")
      throw new Error("lost reply");
    if (url.endsWith(":commit") && change === "unavailable")
      return new Response(null, { status: 503 });
    if (writes && url.endsWith(":batchGet") && change === "unavailable")
      return Response.json([{ error: {} }]);
    return res;
  });
  const apply = () => {
    const r = req("", {
      name: "Ali",
      login: "ali1",
      password: "local-test",
      code: "ABC234",
    });
    return registration
      ? registerStudent(r, env)
      : handleStudentGroups(r, env, "a");
  };
  return { db, id, path, apply, stats: () => [created, deleted, writes] };
}
for (const registration of [true, false]) {
  const name = registration ? "registration" : "existing profile";
  for (const change of ["close", "rotate"])
    test(
      name + " rejects invite change during commit: " + change,
      async (t) => {
        const f = enrollment(t, registration, change);
        assert.equal((await f.apply()).status, 409);
        assert.equal(f.db.get(f.path + "/members/a"), undefined);
        assert.equal(f.db.get("users/a")?.fields.groupIds, undefined);
        assert.deepEqual(f.stats(), registration ? [1, 1, 1] : [0, 0, 1]);
      },
    );
  test(name + " stores one pending request with its profile", async (t) => {
    const f = enrollment(t, registration);
    assert.equal((await f.apply()).status, 201);
    assert.equal(
      f.db.get(f.path + "/members/a").fields.status.stringValue,
      "pending",
    );
    assert.equal(
      f.db.get("users/a").fields.groupIds.arrayValue.values[0].stringValue,
      f.id,
    );
    assert.deepEqual(f.stats(), registration ? [1, 0, 1] : [0, 0, 1]);
  });
  test(name + " rejects a stale code mapping before writing", async (t) => {
    const f = enrollment(t, registration);
    f.db.put(f.path, {
      ...f.db.get(f.path).fields,
      code: { stringValue: "NEW234" },
    });
    assert.equal((await f.apply()).status, 400);
    assert.deepEqual(f.stats(), [0, 0, 0]);
  });
}
for (const role of ["teacher", "student"]) {
  for (const mode of ["lost", "unavailable"])
    test(
      role +
        " account is kept when the profile write response is lost: " +
        mode,
      async (t) => {
        const f = enrollment(t, true, mode);
        const response =
          role === "student"
            ? await f.apply()
            : await createTeacher(
                req("", {
                  name: "Teacher",
                  email: "teacher@example.com",
                  password: "local-test",
                }),
                env,
              );
        assert.equal(response.status, mode === "lost" ? 201 : 503);
        assert.deepEqual(f.stats(), [1, 0, 1]);
        assert.equal(f.db.get("users/a").fields.role.stringValue, role);
      },
    );
}
