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
    await createGroup(
      req("", { name: "Sinf", requestId: crypto.randomUUID() }),
      env,
      "owner",
    )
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

function enrollment(t, registration, change, proof) {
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
  let identity;
  const requestId = crypto.randomUUID();
  let created = 0,
    deleted = 0,
    writes = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/accounts")) {
      if (identity) return Response.json({}, { status: 400 });
      created++;
      const { localId, email, displayName } = JSON.parse(init.body);
      identity = { localId, email, displayName };
      if (change === "lostAuth") throw new Error("lost Auth reply");
      return Response.json(identity);
    }
    if (url.includes("/accounts:signInWithPassword?")) {
      if (!proof) return Response.json({}, { status: 400 });
      return proof(identity, JSON.parse(init.body));
    }
    if (url.endsWith(":lookup")) {
      return Response.json({ users: identity ? [identity] : [] });
    }
    if (url.endsWith(":delete")) {
      assert.equal(JSON.parse(init.body).localId, identity.localId);
      deleted++;
      return Response.json({});
    }
    if (url.endsWith(":commit")) {
      if (
        JSON.parse(init.body).writes[0]?.update?.fields.state?.stringValue ===
        "cancelled"
      )
        return send(url, init);
      writes++;
      if (change === "offline" && writes === 1) throw new Error("offline");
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
  const apply = (extra = {}) => {
    const r = req("", {
      name: "Ali",
      login: "ali1",
      password: "local-test",
      code: "ABC234",
      requestId,
      ...extra,
    });
    return registration
      ? registerStudent(r, env)
      : handleStudentGroups(r, env, "a");
  };
  return {
    db,
    id,
    path,
    apply,
    requestId,
    uid: () => identity?.localId ?? "a",
    stats: () => [created, deleted, writes],
  };
}
for (const registration of [true, false]) {
  const name = registration ? "registration" : "existing profile";
  for (const change of ["close", "rotate"])
    test(
      name + " rejects invite change during commit: " + change,
      async (t) => {
        const f = enrollment(t, registration, change);
        assert.equal((await f.apply()).status, 409);
        assert.equal(f.db.get(f.path + "/members/" + f.uid()), undefined);
        assert.equal(f.db.get("users/" + f.uid())?.fields.groupIds, undefined);
        assert.deepEqual(f.stats(), registration ? [1, 1, 1] : [0, 0, 1]);
      },
    );
  test(name + " stores one pending request with its profile", async (t) => {
    const f = enrollment(t, registration);
    assert.equal((await f.apply()).status, 201);
    assert.equal(
      f.db.get(f.path + "/members/" + f.uid()).fields.status.stringValue,
      "pending",
    );
    assert.equal(
      f.db.get("users/" + f.uid()).fields.groupIds.arrayValue.values[0]
        .stringValue,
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
        assert.equal(
          f.db.get("users/" + f.uid()).fields.role.stringValue,
          role,
        );
      },
    );
}

for (const role of ["student", "teacher"]) {
  for (const mode of ["lostAuth", "offline", "parallel"]) {
    test(role + " resumes only its own creation: " + mode, async (t) => {
      const f = enrollment(t, true, mode);
      const submit = (extra = {}) =>
        role === "student"
          ? f.apply(extra)
          : createTeacher(
              req("", {
                name: "Teacher",
                email: "Teacher@example.com",
                password: "local-test",
                requestId: f.requestId,
                ...extra,
              }),
              env,
            );
      const first = await Promise.all(
        mode === "parallel" ? [submit(), submit()] : [submit()],
      );
      assert.deepEqual(
        first.map((r) => r.status),
        mode === "offline" ? [503] : mode === "parallel" ? [201, 201] : [201],
      );
      if (mode === "offline")
        assert.equal(f.db.get("users/" + f.uid()), undefined);
      assert.equal(
        (await submit({ requestId: crypto.randomUUID() })).status,
        400,
      );
      assert.equal((await submit({ name: "Different" })).status, 400);
      assert.equal((await submit()).status, 201);
      const profile = f.db.get("users/" + f.uid());
      assert.equal(profile.fields.role.stringValue, role);
      const receipt = f.db.get("accountCreations/" + f.uid());
      assert.equal(receipt.fields.state.stringValue, "saved");
      assert.doesNotMatch(
        JSON.stringify([profile, receipt]),
        new RegExp(f.requestId + "|local-test"),
      );
      if (role === "student") {
        const member = f.path + "/members/" + f.uid();
        assert.equal(f.db.get(member).fields.status.stringValue, "pending");
        f.db.put(member, { status: { stringValue: "approved" } });
        f.db.put(f.path, {
          ...f.db.get(f.path).fields,
          joinOpen: { booleanValue: false },
        });
        assert.equal((await submit()).status, 201);
        assert.equal(f.db.get(member).fields.status.stringValue, "approved");
      }
      assert.equal((await submit()).status, 201);
      assert.equal(f.db.get("users/" + f.uid()).updateTime, profile.updateTime);
      assert.deepEqual(f.stats().slice(0, 2), [1, 0]);
    });
  }
}
test("a cancelled invitation cannot be completed by an older in-flight write", async (t) => {
  const f = enrollment(t, true, "offline");
  const send = globalThis.fetch;
  let late;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":commit") && JSON.parse(init.body).transaction)
      late = JSON.parse(init.body).writes;
    return send(url, init);
  });
  assert.equal((await f.apply()).status, 503);
  f.db.put(f.path, {
    ...f.db.get(f.path).fields,
    joinOpen: { booleanValue: false },
  });
  assert.equal((await f.apply()).status, 409);
  assert.equal(
    f.db.get("accountCreations/" + f.uid()).fields.state.stringValue,
    "cancelled",
  );
  const res = await send(
    "https://firestore.googleapis.com/v1/documents:commit",
    { body: JSON.stringify({ writes: late }) },
  );
  assert.equal(res.status, 409);
  assert.equal(f.db.get("users/" + f.uid()), undefined);
  assert.deepEqual(f.stats().slice(0, 2), [1, 1]);
});

test("retry keys survive reload and are cleared after confirmation", async (t) => {
  const storage = new Map();
  const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "sessionStorage", old);
    else delete globalThis.sessionStorage;
  });
  const initial = await import("../src/shared/creationRequest.ts");
  const first = initial.creationRequest("student:Ali1");
  const reload = await import("../src/shared/creationRequest.ts?reload");
  const retry = reload.creationRequest("student:ali1");
  assert.equal(retry.requestId, first.requestId);
  assert.notEqual(
    reload.creationRequest("teacher:ali1").requestId,
    first.requestId,
  );
  const group = initial.creationRequest("group:Owner:Sinf", true);
  const resumed = reload.creationRequest("group:Owner:Sinf", true);
  assert.equal(resumed.requestId, group.requestId);
  assert.notEqual(
    reload.creationRequest("group:owner:Sinf", true).requestId,
    group.requestId,
  );
  assert.notEqual(
    reload.creationRequest("group:Owner:sinf", true).requestId,
    group.requestId,
  );
  resumed.finish();
  assert.notEqual(
    reload.creationRequest("group:Owner:Sinf", true).requestId,
    group.requestId,
  );
  retry.finish();
  assert.notEqual(
    reload.creationRequest("student:ali1").requestId,
    first.requestId,
  );
});

test("a retry never replaces a teacher's original password", async (t) => {
  const f = enrollment(t, true, "offline");
  const submit = (password) =>
    createTeacher(
      req("", {
        name: "Teacher",
        email: "teacher@example.com",
        requestId: f.requestId,
        password,
      }),
      env,
    );
  assert.equal((await submit("original")).status, 503);
  const retry = await submit("different");
  assert.deepEqual(await retry.json(), { uid: f.uid(), resumed: true });
  assert.deepEqual(f.stats(), [1, 0, 2]);
});

for (const role of ["teacher", "student"]) {
  test(
    role + " can recover after closing the browser only with Firebase proof",
    async (t) => {
      let calls = 0;
      const f = enrollment(t, true, "offline", (identity, body) => {
        calls++;
        if (body.password !== "local-test")
          return Response.json({}, { status: 400 });
        return Response.json({ ...identity, idToken: "session" });
      });
      const submit = (requestId, password = "local-test", name = "Ali") =>
        role === "student"
          ? f.apply({ requestId, password, name })
          : createTeacher(
              req("", {
                name,
                email: "teacher@example.com",
                password,
                requestId,
              }),
              env,
            );
      assert.equal((await submit(f.requestId)).status, 503);
      const retry = crypto.randomUUID();
      assert.equal((await submit(retry, "local-test", "Other")).status, 400);
      assert.equal(calls, 0);
      assert.equal((await submit(retry, "wrong-password")).status, 400);
      assert.equal(f.db.get("users/" + f.uid()), undefined);
      const recovered = await submit(retry);
      assert.equal(recovered.status, 201);
      assert.doesNotMatch(await recovered.text(), /session|local-test/);
      assert.equal(f.db.get("users/" + f.uid()).fields.role.stringValue, role);
      assert.equal((await submit(crypto.randomUUID())).status, 400);
      assert.equal(calls, 2);
      assert.deepEqual(f.stats(), [1, 0, 2]);
    },
  );
}
for (const [mode, status] of [
  ["wrong uid", 400],
  ["wrong email", 400],
  ["missing token", 400],
  ["outage", 503],
]) {
  test("incomplete registration stays untouched on " + mode, async (t) => {
    const f = enrollment(t, true, "offline", (identity) => {
      if (mode === "outage") throw new Error("offline");
      return Response.json({
        localId: mode === "wrong uid" ? "different" : identity.localId,
        email: mode === "wrong email" ? "other@example.com" : identity.email,
        idToken: mode === "missing token" ? undefined : "session",
      });
    });
    assert.equal((await f.apply()).status, 503);
    assert.equal(
      (await f.apply({ requestId: crypto.randomUUID() })).status,
      status,
    );
    assert.equal(f.db.get("users/" + f.uid()), undefined);
    assert.deepEqual(f.stats(), [1, 0, 1]);
  });
}
test("recovery requires a current invitation and can use a rotated code", async (t) => {
  const f = enrollment(t, true, "offline", (identity) =>
    Response.json({ ...identity, idToken: "session" }),
  );
  assert.equal((await f.apply()).status, 503);
  const requestId = crypto.randomUUID();
  f.db.put(f.path, {
    ...f.db.get(f.path).fields,
    code: { stringValue: "NEW234" },
  });
  f.db.put("codes/NEW234", { groupId: { stringValue: f.id } });
  assert.equal((await f.apply({ requestId })).status, 400);
  assert.deepEqual(f.stats(), [1, 0, 1]);
  assert.equal((await f.apply({ requestId, code: "NEW234" })).status, 201);
  assert.equal(
    f.db.get(f.path + "/members/" + f.uid()).fields.status.stringValue,
    "pending",
  );
});

for (const role of ["student", "teacher"])
  test(
    role +
      " recovery survives a second lost reply without repeating the profile write",
    async (t) => {
      const f = enrollment(t, true, "offline", (identity) =>
        Response.json({ ...identity, idToken: "session" }),
      );
      const submit = (requestId) =>
        role === "student"
          ? f.apply({ requestId })
          : createTeacher(
              req("", {
                name: "Ali",
                email: "teacher@example.com",
                password: "local-test",
                requestId,
              }),
              env,
            );
      assert.equal((await submit(f.requestId)).status, 503);
      const retry = crypto.randomUUID();
      assert.equal((await submit(retry)).status, 201);
      if (role === "student")
        f.db.put(f.path, {
          ...f.db.get(f.path).fields,
          joinOpen: { booleanValue: false },
        });
      assert.equal((await submit(retry)).status, 201);
      assert.equal((await submit(crypto.randomUUID())).status, 400);
      assert.equal((await submit(f.requestId)).status, 201);
      assert.ok(
        !JSON.stringify(f.db.get("accountCreations/" + f.uid())).includes(
          retry,
        ),
      );
      assert.deepEqual(f.stats(), [1, 0, 2]);
    },
  );

test("a stale session cannot enroll after its revocation reaches the profile", async (t) => {
  const f = enrollment(t, false);
  const user = f.db.get("users/a");
  f.db.put("users/a", {
    ...user.fields,
    sessionFloor: { integerValue: "101" },
  });
  await assert.rejects(
    handleStudentGroups(
      req("", { code: "ABC234" }),
      {
        ...env,
        attemptSession: { path: user.name, role: "student", time: 100 },
      },
      "a",
    ),
    { reason: "expired" },
  );
  assert.equal(f.db.get(f.path + "/members/a"), undefined);
});

function creation(t) {
  const db = mockFirestore(t),
    requestId = crypto.randomUUID();
  const create = (name = "Sinf", owner = "owner", key = requestId) =>
    createGroup(req("", { name, requestId: key }), env, owner);
  const list = async () => (await listGroups(env, "owner")).json();
  return { db, requestId, create, list };
}
test("parallel group creation and repeated confirmation resolve one receipt scoped to the owner", async (t) => {
  const f = creation(t);
  const replies = await Promise.all([f.create(), f.create(" Sinf ")]);
  const [a, b] = await Promise.all(replies.map((r) => r.json()));
  assert.ok(a.id);
  assert.equal(a.id, b.id);
  assert.equal(a.code, b.code);
  assert.equal((await f.create("Other")).status, 409);
  assert.notEqual((await (await f.create("Sinf", "second")).json()).id, a.id);
  assert.equal((await f.list()).length, 1);
  assert.equal(
    (await f.create("Sinf", "owner", crypto.randomUUID())).status,
    201,
  );
  assert.equal((await f.list()).length, 2);
});
test("replaying a creation after code rotation and closure returns live settings", async (t) => {
  const f = creation(t);
  const { id, code } = await (await f.create()).json();
  const rotate = await updateGroup(
    req(id, { expectedCode: code, expectedOpen: true, newCode: true }, "PATCH"),
    env,
    "owner",
  );
  const next = (await rotate.json()).code;
  assert.ok(
    (
      await updateGroup(
        req(
          id,
          { expectedCode: next, expectedOpen: true, joinOpen: false },
          "PATCH",
        ),
        env,
        "owner",
      )
    ).ok,
  );
  assert.deepEqual(await (await f.create()).json(), {
    id,
    name: "Sinf",
    code: next,
    joinOpen: false,
    resumed: true,
  });
  assert.equal(f.db.get("codes/" + code), undefined);
});
for (const lost of ["before", "after", "both"])
  test("interrupted group creation: " + lost, async (t) => {
    const f = creation(t),
      send = globalThis.fetch;
    const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
      if (lost === "before") throw Error("offline");
      const response = await send(url, init);
      if (lost === "both" || url.endsWith(":commit")) throw Error("reply lost");
      return response;
    });
    const first = await f.create();
    assert.equal(first.status, lost === "after" ? 201 : 503);
    mock.mock.restore();
    const retry = await (await f.create()).json();
    assert.equal((await f.list()).length, 1);
    assert.equal(
      f.db.get("codes/" + retry.code).fields.groupId.stringValue,
      retry.id,
    );
  });
test("invalid keys cannot create groups and a code conflict cannot overwrite another group", async (t) => {
  const f = creation(t);
  for (const key of [null, 123, "bad", false])
    assert.equal((await f.create("Sinf", "owner", key)).status, 400);
  f.db.put("codes/AAAAAA", { groupId: { stringValue: "other" } });
  let i = 0;
  t.mock.method(crypto, "getRandomValues", (bytes) => bytes.fill(i++));
  const group = await (await f.create()).json();
  assert.equal(group.code, "BBBBBB");
  assert.equal(f.db.get("codes/AAAAAA").fields.groupId.stringValue, "other");
  assert.equal((await f.list()).length, 1);
});
