import test from "node:test";
import assert from "node:assert/strict";
import { bearer, env, mockFirestore } from "./firestore.mjs";
import { req, ok } from "./quiz.mjs";
import { recoverPassword } from "../src/features/auth/recovery.ts";
const { handleMembers } = await import("../worker/members.ts");
const { default: worker } = await import("../worker/index.ts");
const text = (stringValue) => ({ stringValue });

function fixture(t) {
  const db = mockFirestore(t);
  let time = 1800000000000;
  t.mock.method(Date, "now", () => time);
  const add = (uid, role, login) =>
    db.put("users/" + uid, {
      name: text(uid),
      role: text(role),
      login: text(login),
    });
  add("student", "student", "ali1");
  add("teacher", "teacher", "teacher@example.com");
  add("admin", "admin", "admin@example.com");
  const groups = ["teacher", "second"].map((owner) => {
    const id = crypto.randomUUID();
    db.put("groups/" + id, { teacherId: text(owner) });
    db.put("groups/" + id + "/members/student", {
      status: text("approved"),
      login: text("ali1"),
    });
    return id;
  });
  const profile = (uid = "student") => db.get("users/" + uid);
  const auth = {
    student: {
      localId: "student",
      email: "ali1@student.quiz.local",
      validSince: "1",
    },
    teacher: {
      localId: "teacher",
      email: "teacher@example.com",
      validSince: "1",
    },
  };
  const control = { issues: 0, updates: 0 };
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.includes("/accounts:lookup?")) {
      const uid = JSON.parse(
        Buffer.from(JSON.parse(init.body).idToken.split(".")[1], "base64url"),
      ).sub;
      return Response.json({ users: [{ localId: uid, validSince: "1" }] });
    }
    if (url.endsWith("/accounts:lookup")) {
      return Response.json({
        users: JSON.parse(init.body)
          .localId.map((id) => auth[id])
          .filter(Boolean),
      });
    }
    if (url.endsWith("/accounts:update")) {
      control.updates++;
      return Response.json({});
    }
    if (url.endsWith("/accounts:sendOobCode")) {
      control.issues++;
      control.body = JSON.parse(init.body);
      control.during?.();
      if (control.lost) throw Error("offline");
      if (control.direct) return Response.json({ oobCode: "secret-test-code" });
      const oobLink =
        control.link ??
        "https://demo-quiz.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=secret-test-code";
      return Response.json({ oobLink });
    }
    if (url.includes("/documents/users/"))
      return Response.json(profile(url.split("/").at(-1)));
    return send(url, init);
  });
  function request(
    i = 0,
    owner = i === 0 ? "teacher" : "second",
    action = "requestReset",
  ) {
    const group = groups[i];
    const revision = db.get("groups/" + group + "/members/student").updateTime;
    return handleMembers(
      req(
        "",
        { action, uid: "student", revision },
        "POST",
        "&groupId=" + group,
      ),
      env,
      owner,
    );
  }
  function admin(body, actor = "admin", age = 0) {
    return worker.fetch(
      new Request("https://quiz.invalid/api/admin/users", {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: bearer(actor, Math.floor(time / 1000) - age),
        },
        body: JSON.stringify(body),
      }),
      env,
    );
  }
  const issue = (uid = "student", extra = {}, actor, age) =>
    admin(
      {
        uid,
        action: "issueReset",
        validSince: "1",
        revision: profile(uid).updateTime,
        login: profile(uid).fields.login.stringValue,
        ...extra,
      },
      actor,
      age,
    );
  return {
    request,
    admin,
    issue,
    auth,
    control,
    db,
    profile,
    groups,
    advance: (ms) => (time += ms),
  };
}

test("two teachers can only notify once, without a password or a reset code", async (t) => {
  const f = fixture(t);
  assert.equal((await f.request(0, "second")).status, 404);
  assert.equal((await f.request(0, "teacher", "password")).status, 400);
  assert.deepEqual(await ok(await f.request()), { ok: true });
  const previous = f.profile().updateTime;
  assert.deepEqual(await ok(await f.request(1)), { ok: true });
  assert.equal(f.profile().updateTime, previous);
  const pending = async () =>
    (await ok(await f.admin())).find((u) => u.uid === "student").resetRequested;
  assert.equal(await pending(), true);
  assert.equal(f.control.issues, 0);
  assert.equal(f.control.updates, 0);
  f.advance(86400001);
  assert.equal(await pending(), false);
});
for (const mode of ["pending", "wrong role", "different login"]) {
  test("request refused for " + mode, async (t) => {
    const f = fixture(t);
    if (mode === "wrong role")
      f.db.put("users/student", { ...f.profile().fields, role: text("admin") });
    else
      f.db.put("groups/" + f.groups[0] + "/members/student", {
        status: text(mode === "pending" ? "pending" : "approved"),
        login: text(mode === "pending" ? "ali1" : "other"),
      });
    assert.equal((await f.request()).status, 404);
    assert.equal(f.profile().fields.resetRequestedAt, undefined);
  });
}
test("the admin must have fresh authentication and a current unblocked target", async (t) => {
  const f = fixture(t);
  assert.equal((await f.issue("student", {}, "teacher")).status, 401);
  assert.equal((await f.issue("student", {}, "admin", 301)).status, 403);
  assert.equal((await f.issue("admin")).status, 404);
  for (const extra of [
    { login: "other" },
    { revision: "old" },
    { validSince: "0" },
  ])
    assert.equal((await f.issue("student", extra)).status, 409);
  f.auth.student.disabled = true;
  assert.equal((await f.issue()).status, 403);
  assert.equal(f.auth.student.disabled, true);
  f.auth.student.disabled = false;
  f.auth.student.email = "other@student.quiz.local";
  assert.equal((await f.issue()).status, 409);
  assert.equal(f.control.issues, 0);
});
for (const role of ["student", "teacher"])
  test(
    "only one concurrent " +
      role +
      " code is handed out and no secrets persist",
    async (t) => {
      const f = fixture(t);
      await ok(await f.request());
      f.control.direct = role === "teacher";
      const replies = await Promise.all([f.issue(role), f.issue(role)]);
      const success = replies.filter((r) => r.ok);
      assert.equal(success.length, 1);
      assert.equal(success[0].headers.get("cache-control"), "no-store");
      assert.deepEqual(await success[0].json(), { code: "secret-test-code" });
      assert.equal(f.control.issues, 1);
      assert.deepEqual(f.control.body, {
        email: f.auth[role].email,
        requestType: "PASSWORD_RESET",
        targetProjectId: env.VITE_FIREBASE_PROJECT_ID,
        returnOobLink: true,
      });
      assert.equal(f.control.updates, 0);
      assert.equal(f.profile(role).fields.resetRequestedAt.integerValue, "0");
      assert.doesNotMatch(
        JSON.stringify(f.profile(role)),
        /secret-test-code|password/i,
      );
      assert.equal((await f.issue(role)).status, 429);
    },
  );
for (const mode of ["lost", "changed account", "changed role", "invalid link"])
  test("no code released on " + mode, async (t) => {
    const f = fixture(t);
    await ok(await f.request());
    if (mode === "lost") f.control.lost = true;
    if (mode === "changed account")
      f.control.during = () => {
        f.auth.student.disabled = true;
      };
    if (mode === "changed role")
      f.control.during = () =>
        f.db.put("users/student", {
          ...f.profile().fields,
          role: text("admin"),
        });
    if (mode === "invalid link")
      f.control.link = "https://example.com/?mode=verifyEmail&oobCode=bad";
    const reply = await f.issue();
    assert.equal(reply.ok, false);
    assert.equal((await reply.json()).code, undefined);
    assert.ok(Number(f.profile().fields.resetRequestedAt.integerValue) > 0);
    assert.equal(f.control.updates, 0);
    if (mode === "lost") {
      f.control.lost = false;
      f.advance(61000);
      assert.equal((await f.issue()).status, 200);
    }
  });

test("the owner selects the password only after Firebase verifies the matching login", async () => {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    login: " Ali1 ",
    password: "12345678",
    repeat: "bad",
    code: " code ",
  }))
    form.set(key, value);
  let checks = 0,
    changes = 0;
  const verify = async (code) => {
    checks++;
    assert.equal(code, "code");
    return "ali1@student.quiz.local";
  };
  const confirm = async (code, password) => {
    changes++;
    assert.equal(code, "code");
    assert.equal(password, "12345678");
  };
  await recoverPassword(form, verify, confirm);
  assert.equal(checks, 0);
  form.set("repeat", "12345678");
  await recoverPassword(form, async () => "other@example.com", confirm);
  await recoverPassword(
    form,
    async () => {
      throw { code: "auth/expired-action-code" };
    },
    confirm,
  );
  assert.equal(changes, 0);
  assert.match(await recoverPassword(form, verify, confirm), /yangilandi/);
  assert.equal(changes, 1);
  assert.match(
    await recoverPassword(form, verify, async () => {
      throw Error("lost");
    }),
    /Avval yangi parol/,
  );
});

test("history is admin-only, scopes by UID and omits recovery credentials", async (t) => {
  const f = fixture(t);
  const history = (uid, actor = "admin") =>
    worker.fetch(
      new Request("https://quiz.invalid/api/admin/users?history=" + uid, {
        headers: { Authorization: bearer(actor, 1800000000) },
      }),
      env,
    );
  await ok(await f.request());
  await ok(await f.request(1));
  f.advance(1000);
  await ok(await f.issue());
  assert.equal((await history("student", "teacher")).status, 401);
  assert.equal((await history("student", "student")).status, 401);
  assert.equal((await history("../student")).status, 400);
  assert.deepEqual((await ok(await history("teacher"))).events, []);
  const r = await history("student");
  assert.match(r.headers.get("cache-control"), /no-store/);
  const { events } = await ok(r);
  assert.deepEqual(
    events.map((e) => [e.actor, e.action, e.confirmed]),
    [
      ["admin", "issueReset", true],
      ["teacher", "requestReset", true],
    ],
  );
  for (const e of events) {
    const fields = f.db.get("accountHistory/student/events/" + e.id).fields;
    assert.deepEqual(Object.keys(fields).sort(), [
      "action",
      "actor",
      "at",
      "confirmed",
    ]);
    assert.doesNotMatch(JSON.stringify(fields), /secret-test-code|ali1|@/);
  }
});
test("losing the reset reply never records a confirmed code", async (t) => {
  const f = fixture(t);
  f.control.lost = true;
  assert.equal((await f.issue()).status, 503);
  const response = await worker.fetch(
    new Request("https://quiz.invalid/api/admin/users?history=student", {
      headers: { Authorization: bearer("admin", 1800000000) },
    }),
    env,
  );
  const { events } = await ok(response);
  assert.deepEqual(
    events.map((e) => [e.action, e.confirmed]),
    [["issueReset", false]],
  );
});
