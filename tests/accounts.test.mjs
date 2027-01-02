import { bearer } from "./firestore.mjs";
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
  const list = () => handleUsers(req("", undefined, "GET"), env, "admin");
  const update = (uid, action) =>
    handleUsers(req("", { uid, action }), env, "admin");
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
      const { localId, disableUser, validSince } = JSON.parse(init.body);
      if (validSince) accounts.get(localId).validSince = validSince;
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
  assert.equal(s.identityMismatch, true);
  f.accounts.get("s").email = "logins@student.quiz.local";
  assert.equal(
    (await (await f.list()).json()).find((u) => u.uid === "s").identityMismatch,
    false,
  );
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
test("admin changes student state, cannot modify admins, and cannot set passwords directly", async (t) => {
  const f = fixture(t);
  assert.equal((await f.update("admin", "block")).status, 404);
  assert.equal((await f.update("s", "unblock")).status, 200);
  assert.equal(f.accounts.get("s").disabled, false);
  assert.equal((await f.update("s", "block")).status, 200);
  const reset = await f.update("s", "password");
  assert.equal(reset.status, 400);
  assert.equal((await reset.json()).password, undefined);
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
          return Response.json({ users: [{ localId: "s", validSince: "1" }] });
        });
        const r = new Request("https://quiz.invalid/api/student/tests", {
          headers: { Authorization: bearer("s") },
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
    for (const values of [
      { name: ["Name"] },
      { name: "\u200b\u200d" },
      { password: {} },
    ]) {
      assert.equal(
        (await method(req("", { ...valid, ...values }), env)).status,
        400,
      );
    }
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("login normalization, legacy email compatibility and safe error messages", async () => {
  const { signInAddress, loginError } = await import(
    "../src/shared/identity.ts"
  );
  assert.equal(signInAddress("  Ali.01 "), "ali.01@student.quiz.local");
  assert.equal(signInAddress(" Teacher@Example.COM "), "teacher@example.com");
  assert.equal(
    signInAddress("a_b@student.quiz.local"),
    "a_b@student.quiz.local",
  );
  for (const value of ["", "abc", "ali a", "a".repeat(31)])
    assert.equal(signInAddress(value), null);
  const message = (code) => loginError({ code: "auth/" + code });
  assert.equal(message("user-not-found"), message("wrong-password"));
  assert.equal(
    new Set(
      [
        "network-request-failed",
        "user-disabled",
        "invalid-credential",
        "too-many-requests",
      ].map(message),
    ).size,
    4,
  );
});

test("teacher creation rejects reserved domain, invalid email and long names before Auth", async (t) => {
  const { createTeacher } = await import("../worker/users.ts");
  const send = t.mock.method(globalThis, "fetch", () => {
    throw new Error("unexpected fetch");
  });
  for (const values of [
    { email: " ALI@STUDENT.QUIZ.LOCAL " },
    { email: "ali@bad email.com" },
    { email: "a@@b.com" },
    { name: "a".repeat(61) },
  ]) {
    assert.equal(
      (
        await createTeacher(
          req("", {
            name: "Ali",
            email: "a@example.com",
            password: "password",
            ...values,
          }),
          env,
        )
      ).status,
      400,
    );
  }
  assert.equal(send.mock.callCount(), 0);
});

test("100 students sharing an IP can register while repeated login and invalid invite attempts remain limited", async (t) => {
  const { readFile } = await import("node:fs/promises");
  const { ratelimits } = JSON.parse(
    await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"),
  );
  const limits = Object.fromEntries(
    ratelimits.map(({ name, simple }) => {
      const counts = new Map();
      return [
        name,
        {
          async limit({ key }) {
            counts.set(key, (counts.get(key) ?? 0) + 1);
            return { success: counts.get(key) <= simple.limit };
          },
        },
      ];
    }),
  );
  const db = mockFirestore(t);
  const id = crypto.randomUUID();
  db.put("codes/ABC234", { groupId: { stringValue: id } });
  db.put("groups/" + id, {
    code: { stringValue: "ABC234" },
    joinOpen: { booleanValue: true },
  });
  const send = globalThis.fetch;
  const users = new Map();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/accounts")) {
      const { localId, email, displayName } = JSON.parse(init.body);
      if (users.has(email)) return Response.json({}, { status: 400 });
      users.set(email, { localId, email, displayName });
      return Response.json({ localId });
    }
    if (url.endsWith(":lookup")) {
      const user = users.get(JSON.parse(init.body).email[0]);
      return Response.json({ users: user ? [user] : [] });
    }
    return send(url, init);
  });
  const apply = (login, ip = "school", code = "ABC234") =>
    worker.fetch(
      new Request("https://quiz.invalid/api/register", {
        method: "POST",
        headers: { "CF-Connecting-IP": ip },
        body: JSON.stringify({
          name: "Ali",
          login,
          code,
          password: "local-test",
          requestId: crypto.randomUUID(),
        }),
      }),
      { ...env, ...limits },
    );
  const batch = await Promise.all(
    Array.from({ length: 100 }, (_, i) => apply("user" + i)),
  );
  assert.ok(batch.every((r) => r.status === 201));
  assert.equal(users.size, 100);
  for (const { localId } of users.values())
    assert.equal(
      db.get("groups/" + id + "/members/" + localId).fields.status.stringValue,
      "pending",
    );
  for (let i = 0; i < 5; i++)
    assert.equal((await apply(" USER0 ")).status, 400);
  const limited = await apply("user0");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "60");
  assert.equal((await apply("nextuser")).status, 201);
  for (let i = 0; i < 40; i++)
    assert.equal((await apply("other" + i, "school2", "XYZ234")).status, 400);
  assert.equal((await apply("other40", "school2", "XYZ234")).status, 429);
  assert.equal((await apply("other41", "school2")).status, 201);
  for (let i = 0; i < 13; i++) await apply("bad" + i, "school", "XYZ234");
  assert.equal((await apply("finaluser")).status, 429);
});

test("repairing an outdated profile uses current Auth state without changing access", async (t) => {
  const f = fixture(t);
  const users = await (await f.list()).json();
  assert.equal(users.find((u) => u.uid === "s").needsSync, true);
  await f.update("s", "sync");
  await f.update("t", "sync");
  assert.equal(f.db.get("users/s").fields.blocked.booleanValue, true);
  assert.equal(f.db.get("users/t").fields.blocked.booleanValue, false);
  assert.ok((await (await f.list()).json()).every((u) => !u.needsSync));
  f.accounts.delete("s");
  assert.equal((await f.update("s", "unblock")).status, 404);
});

test("admin can resync an outdated session cutoff even if both block flags match", async (t) => {
  const f = fixture(t);
  f.accounts.get("t").validSince = "100";
  f.db.put("users/t", {
    ...f.db.get("users/t").fields,
    blocked: { booleanValue: false },
    sessionFloor: { integerValue: "42" },
  });
  const teacher = async () =>
    (await (await f.list()).json()).find((u) => u.uid === "t");
  assert.equal((await teacher()).needsSync, true);
  assert.ok((await f.update("t", "sync")).ok);
  assert.equal(f.db.get("users/t").fields.sessionFloor.integerValue, "100");
  assert.equal((await teacher()).needsSync, false);
});
test("a block from an outdated profile must not change Auth", async (t) => {
  const f = fixture(t);
  const revision = f.db.get("users/t").updateTime;
  f.db.put("users/t", {
    ...f.db.get("users/t").fields,
    name: { stringValue: "Other" },
  });
  const r = await handleUsers(
    req("", { uid: "t", action: "block", revision, validSince: "0" }),
    env,
    "admin",
  );
  assert.equal(r.status, 409);
  assert.equal(f.accounts.get("t").disabled, false);
});

test("a mixed or duplicate Auth batch cannot be displayed as a consistent account list", async (t) => {
  const f = fixture(t);
  const send = globalThis.fetch;
  let users = [f.accounts.get("s"), f.accounts.get("s")];
  t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith("/accounts:lookup")
      ? Response.json({ users })
      : send(url, init),
  );
  assert.equal((await f.list()).status, 503);
  users = [f.accounts.get("admin")];
  assert.equal((await f.list()).status, 503);
});

test("a missing profile cutoff is only overdue after a revocation, not at creation", async (t) => {
  const f = fixture(t);
  const account = f.accounts.get("t");
  account.validSince = "100";
  account.createdAt = "100010";
  f.db.put("users/t", {
    ...f.db.get("users/t").fields,
    blocked: { booleanValue: false },
  });
  const teacher = async () =>
    (await (await f.list()).json()).find((u) => u.uid === "t");
  assert.equal((await teacher()).needsSync, false);
  account.validSince = "101";
  assert.equal((await teacher()).needsSync, true);
});
