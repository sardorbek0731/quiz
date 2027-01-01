import test from "node:test";
import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";
import { req } from "./quiz.mjs";
const { default: worker } = await import("../worker/index.ts");
const { handleUsers } = await import("../worker/adminUsers.ts");

function fixture(t) {
  const db = mockFirestore(t),
    text = (stringValue) => ({ stringValue });
  const accounts = new Map();
  function add(uid, role, disabled = false) {
    db.put("users/" + uid, {
      name: text(uid),
      role: text(role),
      login: text("login" + uid),
      blocked: { booleanValue: !disabled },
    });
    accounts.set(uid, { localId: uid, email: uid + "@example.com", disabled });
  }
  add("admin", "admin");
  add("s", "student", true);
  add("t", "teacher");
  const send = globalThis.fetch;
  const list = () => handleUsers(req("", undefined, "GET"), env);
  const update = (uid, action) => handleUsers(req("", { uid, action }), env);
  const pages = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/accounts:lookup")) {
      const { localId } = JSON.parse(init.body);
      pages.push(localId.length);
      return Response.json({
        users: localId
          .map((id) => accounts.get(id))
          .filter(Boolean)
          .reverse(),
      });
    }
    if (url.endsWith("/accounts:update")) {
      const { localId, disableUser } = JSON.parse(init.body);
      if (disableUser !== undefined)
        accounts.get(localId).disabled = disableUser;
      return Response.json({ localId });
    }
    return send(url, init);
  });
  return { db, accounts, add, list, update, pages };
}
test("admin sees the actual sign-in state across batches, including stale profile flags", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 100; i++) f.add("u" + i, "student");
  const users = await (await f.list()).json();
  assert.equal(users.length, 102);
  assert.deepEqual(f.pages, [100, 2]);
  assert.ok(!users.find((u) => u.uid === "admin"));
  const s = users.find((u) => u.uid === "s"),
    teacher = users.find((u) => u.uid === "t");
  assert.equal(s.login, "logins");
  assert.equal(s.blocked, true);
  assert.equal(teacher.login, "t@example.com");
  assert.equal(teacher.blocked, false);
});
test("a missing identity cannot be mistaken for an enabled account", async (t) => {
  const f = fixture(t);
  f.accounts.delete("s");
  const users = await (await f.list()).json();
  assert.equal(users.find((u) => u.uid === "s").unavailable, true);
});
test("admin changes student state, cannot modify admins, and a password reset preserves the block", async (t) => {
  const f = fixture(t);
  assert.equal((await f.update("admin", "block")).status, 404);
  assert.equal((await f.update("s", "unblock")).status, 200);
  assert.equal(f.accounts.get("s").disabled, false);
  assert.equal((await f.update("s", "block")).status, 200);
  const reset = await f.update("s", "password");
  assert.equal((await reset.json()).password.length, 10);
  assert.equal(f.accounts.get("s").disabled, true);
  assert.equal(f.db.get("users/s").fields.blocked.booleanValue, true);
});
for (const status of [429, 503, 401]) {
  test(
    "temporary sign-in and profile outages are distinct from rejected sessions: " +
      status,
    async (t) => {
      for (const target of ["lookup", "profile"]) {
        const mock = t.mock.method(globalThis, "fetch", async (url) => {
          const login = url.startsWith(
            "https://identitytoolkit.googleapis.com/",
          );
          if (login === (target === "lookup"))
            return Response.json({}, { status });
          return Response.json({ users: [{ localId: "s" }] });
        });
        const r = new Request("https://quiz.invalid/api/student/tests", {
          headers: { Authorization: "Bearer local" },
        });
        const res = await worker.fetch(r, env);
        mock.mock.restore();
        assert.equal(res.status, status === 401 ? 401 : 503);
      }
    },
  );
}

test("invalid account fields cannot be silently converted into names and passwords", async (t) => {
  const { createTeacher } = await import("../worker/users.ts");
  const { registerStudent } = await import("../worker/students.ts");
  const valid = {
    name: "Teacher",
    email: "test@example.com",
    password: "12345678",
    login: "test",
    code: "ABC234",
  };
  const fetchMock = t.mock.method(globalThis, "fetch", () => {
    throw new Error("unexpected account request");
  });
  for (const method of [createTeacher, registerStudent]) {
    for (const values of [{ name: ["Name"] }, { password: {} }]) {
      assert.equal(
        (await method(req("", { ...valid, ...values }), env)).status,
        400,
      );
    }
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});
