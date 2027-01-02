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
  let revision = 0;
  const change = (expectedCode, expectedOpen, patch) =>
    updateGroup(
      req(
        id,
        {
          expectedCode,
          expectedOpen,
          revision,
          requestId: crypto.randomUUID(),
          ...patch,
        },
        "PATCH",
      ),
      env,
      "owner",
    );
  assert.equal((await change(code, true, { joinOpen: false })).status, 200);
  assert.equal((await change(code, true, { newCode: true })).status, 409);
  revision = 1;
  const rotated = await change(code, false, { newCode: true });
  assert.equal(rotated.status, 200);
  const next = (await rotated.json()).code;
  assert.notEqual(next, code);
  assert.equal(db.get("codes/" + code).fields.retired.booleanValue, true);
  assert.equal(db.get("codes/" + next).fields.groupId.stringValue, id);
  assert.equal((await change(code, false, { joinOpen: true })).status, 409);
  revision = 2;
  assert.equal((await change(next, false, { joinOpen: true })).status, 200);
  const rows = await (await listGroups(env, "owner")).json();
  assert.deepEqual(rows, [
    { id, code: next, name: "Sinf", joinOpen: true, revision: 3 },
  ]);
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
      req("", { code: "ABC234", requestId: crypto.randomUUID() }),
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
  assert.equal(
    f.db.get("groups/" + a.id).fields.scopedActivity.booleanValue,
    true,
  );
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
    req(
      id,
      {
        expectedCode: code,
        expectedOpen: true,
        newCode: true,
        revision: 0,
        requestId: crypto.randomUUID(),
      },
      "PATCH",
    ),
    env,
    "owner",
  );
  const next = (await rotate.json()).code;
  assert.ok(
    (
      await updateGroup(
        req(
          id,
          {
            expectedCode: next,
            expectedOpen: true,
            joinOpen: false,
            revision: 1,
            requestId: crypto.randomUUID(),
          },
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
    revision: 2,
    joinOpen: false,
    resumed: true,
  });
  assert.equal(f.db.get("codes/" + code).fields.retired.booleanValue, true);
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

async function management(t) {
  const f = creation(t),
    group = await (await f.create()).json();
  const command = (patch = { newCode: true }) => ({
    expectedCode: group.code,
    expectedOpen: true,
    revision: 0,
    requestId: crypto.randomUUID(),
    ...patch,
  });
  const send = (body, owner = "owner") =>
    updateGroup(req(group.id, body, "PATCH"), env, owner);
  return { ...f, group, command, send };
}
test("renaming preserves enrollment, schedule and creation receipt across a lost reply", async (t) => {
  const f = await management(t);
  const path = "groups/" + f.group.id;
  const code = f.db.get("codes/" + f.group.code);
  f.db.put(path, {
    ...f.db.get(path).fields,
    scheduleRevision: { stringValue: "same" },
  });
  const rename = f.command({ name: " Sinf 👩‍🏫 " });
  assert.equal((await f.send(rename, "other")).status, 404);
  const send = globalThis.fetch;
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const result = await send(url, init);
    if (url.endsWith(":commit")) {
      writes++;
      throw Error("lost reply");
    }
    return result;
  });
  const first = await f.send(rename);
  assert.equal(first.status, 200);
  const next = await first.json();
  assert.equal(next.name, "Sinf 👩‍🏫");
  assert.equal(next.revision, 1);
  assert.deepEqual(await (await f.send(rename)).json(), next);
  assert.equal((await f.send({ ...rename, name: "Other" })).status, 409);
  assert.equal((await f.send(f.command())).status, 409);
  assert.equal(
    (await f.send(f.command({ revision: 1, name: next.name }))).status,
    400,
  );
  assert.equal(writes, 1);
  assert.deepEqual(f.db.get("codes/" + f.group.code), code);
  assert.equal(f.db.get(path).fields.scheduleRevision.stringValue, "same");
  assert.deepEqual(await f.list(), [
    { ...f.group, name: next.name, revision: 1 },
  ]);
  assert.equal((await (await f.create()).json()).name, next.name);
});

test("parallel rename and closing enrollment cannot overwrite one another", async (t) => {
  const f = await management(t);
  const actions = [f.command({ name: "New" }), f.command({ joinOpen: false })];
  const replies = await Promise.all(actions.map((a) => f.send(a)));
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  const [group] = await f.list();
  assert.equal(group.revision, 1);
  assert.equal(group.name, group.joinOpen ? "New" : "Sinf");
  const other = actions[replies.findIndex((r) => !r.ok)];
  assert.equal(
    (await f.send({ ...other, revision: 1, expectedOpen: group.joinOpen }))
      .status,
    200,
  );
  assert.deepEqual(await f.list(), [
    { ...f.group, name: "New", joinOpen: false, revision: 2 },
  ]);
});

test("creation and rename require visible group names and one action at a time", async (t) => {
  const f = await management(t);
  for (const name of [
    "\u200b\u2060\u00ad",
    " \u202e\u200d\ufe0f",
    "\u0301\u2800\u3164",
    "\u0000",
    "s".repeat(61),
    null,
    42,
  ]) {
    assert.equal(
      (await f.create(name, "owner", crypto.randomUUID())).status,
      400,
    );
    assert.equal((await f.send(f.command({ name }))).status, 400);
  }
  for (const change of [{ joinOpen: false }, { newCode: true }])
    assert.equal(
      (await f.send(f.command({ name: "New", ...change }))).status,
      400,
    );
  assert.deepEqual(await f.list(), [f.group]);
  const path = "groups/" + f.group.id;
  f.db.put(path, { ...f.db.get(path).fields, name: { stringValue: "\u200b" } });
  const name = "العَرَبِيَّة · O‘zbek · A\u0301";
  assert.equal((await f.send(f.command({ name }))).status, 200);
  assert.equal((await f.list())[0].name, name);
});

test("close and reopen rejects stale requests without invalidating unrelated schedules", async (t) => {
  const f = await management(t);
  const path = "groups/" + f.group.id;
  f.db.put(path, {
    ...f.db.get(path).fields,
    scheduleRevision: { stringValue: "keep" },
  });
  const close = f.command({ joinOpen: false });
  assert.equal((await f.send(close)).status, 200);
  assert.equal((await f.send(close)).status, 200);
  assert.equal(
    (
      await f.send(
        f.command({ expectedOpen: false, revision: 1, joinOpen: true }),
      )
    ).status,
    200,
  );
  assert.equal((await f.send(close)).status, 409);
  assert.equal((await f.send(f.command())).status, 409);
  assert.equal(f.db.get(path).fields.scheduleRevision.stringValue, "keep");
  assert.equal((await f.list())[0].revision, 2);
});
test("parallel rotations from the same revision have one winner and safe retries", async (t) => {
  const f = await management(t),
    requests = [f.command(), f.command()];
  const replies = await Promise.all(requests.map((body) => f.send(body)));
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  const i = replies.findIndex((r) => r.ok),
    result = await replies[i].json();
  assert.deepEqual(await (await f.send(requests[i])).json(), result);
  assert.equal((await f.send(requests[i], "other")).status, 404);
  assert.equal((await f.list())[0].code, result.code);
  const { inviteGroup } = await import("../worker/studentGroups.ts");
  const root = "projects/demo-quiz/databases/(default)/documents";
  assert.equal(await inviteGroup(env, root, f.group.code), undefined);
  assert.equal(await inviteGroup(env, root, result.code), f.group.id);
});
test("a rotation recovers a lost commit acknowledgement without another write", async (t) => {
  const f = await management(t),
    send = globalThis.fetch;
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const r = await send(url, init);
    if (url.endsWith(":commit")) {
      writes++;
      throw Error("offline");
    }
    return r;
  });
  const body = f.command(),
    reply = await f.send(body);
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), await (await f.send(body)).json());
  assert.equal(writes, 1);
});
test("wrong code mapping and incomplete reads leave both records untouched", async (t) => {
  const f = await management(t),
    path = "codes/" + f.group.code;
  f.db.put(path, { groupId: { stringValue: "other" } });
  assert.equal((await f.send(f.command())).status, 409);
  assert.equal(f.db.get(path).fields.groupId.stringValue, "other");
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) =>
    url.endsWith(":batchGet")
      ? Response.json([{ transaction: "x" }])
      : send(url, init),
  );
  assert.equal((await f.send(f.command())).status, 503);
  assert.equal((await f.list())[0].code, f.group.code);
});
test("collision retries are bounded and retired codes remain reserved", async (t) => {
  let i = 0;
  t.mock.method(crypto, "getRandomValues", (bytes) =>
    bytes.fill(Math.min(i++, 1)),
  );
  const f = await management(t);
  assert.equal((await f.send(f.command())).status, 200);
  t.mock.method(crypto, "getRandomValues", (bytes) => bytes.fill(0));
  const rotate = f.command({
    newCode: true,
    expectedCode: "BBBBBB",
    revision: 1,
  });
  assert.equal((await f.send(rotate)).status, 503);
  assert.equal(f.db.get("codes/AAAAAA").fields.retired.booleanValue, true);
  assert.equal((await f.list())[0].code, "BBBBBB");
  assert.equal(
    (await f.create("Other", "owner", crypto.randomUUID())).status,
    503,
  );
});

test("parallel applications to one group share a single pending membership", async (t) => {
  const f = enrollment(t, false);
  const replies = await Promise.all([
    f.apply(),
    f.apply(),
    f.apply({ requestId: crypto.randomUUID() }),
  ]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 200, 201]);
  const data = await Promise.all(replies.map((r) => r.json()));
  assert.equal(new Set(data.map((d) => d.membershipRevision)).size, 1);
  assert.deepEqual(f.db.get("users/a").fields.groupIds.arrayValue.values, [
    { stringValue: f.id },
  ]);
});
for (const decision of ["reject", "remove"]) {
  test(
    "a second window cannot replay its application after " + decision,
    async (t) => {
      const f = enrollment(t, false, "lost");
      const second = { requestId: crypto.randomUUID() };
      const member = f.path + "/members/a";
      const { handleMembers } = await import("../worker/members.ts");
      const decide = (action) =>
        handleMembers(
          req(
            "",
            { uid: "a", action, revision: f.db.get(member).updateTime },
            "POST",
            "&groupId=" + f.id,
          ),
          env,
          "owner",
        );
      f.db.put(f.path, {
        ...f.db.get(f.path).fields,
        teacherId: { stringValue: "owner" },
      });
      assert.equal((await f.apply()).status, 200);
      const revision = f.db.get(member).updateTime;
      assert.equal((await f.apply(second)).status, 200);
      assert.equal(f.db.get(member).updateTime, revision);
      // The reply to each commit was lost, including the teacher's decision.
      if (decision === "remove") {
        await decide("approve");
        assert.equal((await (await f.apply(second)).json()).status, "approved");
      }
      await decide(decision);
      assert.equal(f.db.get(member), undefined);
      assert.equal((await f.apply(second)).status, 409);
      assert.equal((await f.apply()).status, 409);
      assert.equal(f.db.get(member), undefined);
      assert.ok((await f.apply({ requestId: crypto.randomUUID() })).ok);
      assert.equal((await f.apply(second)).status, 409);
      assert.equal((await f.apply({ ...second, code: "XYZ234" })).status, 409);
    },
  );
}
test("eight independent applications preserve one profile and all group IDs", async (t) => {
  const f = enrollment(t, false);
  const ids = [],
    requests = [];
  for (let i = 0; i < 8; i++) {
    const code = "OTHER" + String.fromCharCode(65 + i);
    const id = crypto.randomUUID();
    ids.push(id);
    f.db.put("groups/" + id, {
      teacherId: { stringValue: "owner" + i },
      code: { stringValue: code },
      joinOpen: { booleanValue: true },
    });
    f.db.put("codes/" + code, { groupId: { stringValue: id } });
    requests.push({ requestId: crypto.randomUUID(), code });
  }
  const results = await Promise.all(requests.map(f.apply));
  assert.deepEqual(
    results.map((r) => r.status),
    Array(8).fill(201),
  );
  assert.ok(
    (await Promise.all(requests.map(f.apply))).every((r) => r.status === 200),
  );
  const profile = f.db.get("users/a").fields;
  assert.equal(profile.name.stringValue, "Ali");
  assert.deepEqual(
    profile.groupIds.arrayValue.values.map((v) => v.stringValue).sort(),
    ids.sort(),
  );
  for (const id of ids)
    assert.equal(
      f.db.get("groups/" + id + "/members/a").fields.status.stringValue,
      "pending",
    );
});
test("simultaneous applications to different teachers keep both memberships", async (t) => {
  const f = enrollment(t, false);
  const second = await (
    await createGroup(
      req("", { name: "Other", requestId: crypto.randomUUID() }),
      env,
      "other",
    )
  ).json();
  const replies = await Promise.all([
    f.apply(),
    f.apply({ code: second.code, requestId: crypto.randomUUID() }),
  ]);
  assert.ok(replies.every((r) => r.status === 201));
  assert.deepEqual(
    f.db
      .get("users/a")
      .fields.groupIds.arrayValue.values.map((v) => v.stringValue)
      .sort(),
    [f.id, second.id].sort(),
  );
});
test("a lost reply survives code rotation but cannot recreate a rejected application", async (t) => {
  const f = enrollment(t, false, "lost");
  const result = await f.apply();
  assert.equal(result.status, 200);
  const member = f.path + "/members/a";
  f.db.put(f.path, {
    ...f.db.get(f.path).fields,
    code: { stringValue: "XYZ234" },
    joinOpen: { booleanValue: false },
  });
  assert.equal((await f.apply()).status, 200);
  const { firestore } = await import("../worker/groups.ts");
  await firestore(env, "commit", {
    writes: [{ delete: f.db.get(member).name }],
  }).catch(() => null);
  assert.equal((await f.apply()).status, 409);
  assert.equal(f.db.get(member), undefined);
});
test("retrying after approval returns the decision and after removal needs a new key", async (t) => {
  const f = enrollment(t, false);
  f.db.put(f.path, {
    ...f.db.get(f.path).fields,
    teacherId: { stringValue: "owner" },
  });
  const { handleMembers } = await import("../worker/members.ts");
  const path = f.path + "/members/a";
  const change = (action) =>
    handleMembers(
      req(
        "",
        { uid: "a", action, revision: f.db.get(path).updateTime },
        "POST",
        "&groupId=" + f.id,
      ),
      env,
      "owner",
    );
  assert.equal((await f.apply()).status, 201);
  assert.ok((await change("approve")).ok);
  const before = f.db.get(path).updateTime;
  assert.equal((await (await f.apply()).json()).status, "approved");
  assert.equal(f.db.get(path).updateTime, before);
  assert.ok((await change("remove")).ok);
  assert.equal((await f.apply()).status, 409);
  assert.equal((await f.apply({ requestId: crypto.randomUUID() })).status, 201);
  assert.equal((await f.apply()).status, 409);
});
test("an old receipt and a new alias survive rotation without rewriting the profile", async (t) => {
  const f = enrollment(t, false);
  await f.apply();
  const original = f.db.get("groupApplications/a_" + f.requestId).fields;
  delete original.applicationId;
  const user = structuredClone(f.db.get("users/a"));
  const alias = { requestId: crypto.randomUUID() };
  assert.equal((await f.apply(alias)).status, 200);
  f.db.put(f.path, {
    ...f.db.get(f.path).fields,
    code: { stringValue: "XYZ234" },
    joinOpen: { booleanValue: false },
  });
  assert.equal((await f.apply(alias)).status, 200);
  assert.equal((await f.apply()).status, 200);
  assert.equal((await f.apply({ requestId: crypto.randomUUID() })).status, 400);
  assert.deepEqual(f.db.get("users/a"), user);
});
test("an orphaned group index grants no access and permits a fresh application", async (t) => {
  const f = enrollment(t, false);
  f.db.put("users/a", {
    ...f.db.get("users/a").fields,
    groupIds: { arrayValue: { values: [{ stringValue: f.id }] } },
  });
  assert.equal((await f.apply()).status, 201);
  assert.equal(
    f.db.get(f.path + "/members/a").fields.status.stringValue,
    "pending",
  );
  assert.equal(f.db.get("users/a").fields.groupIds.arrayValue.values.length, 1);
});
test("an approved membership repairs a missing index without touching its revision", async (t) => {
  const f = enrollment(t, false);
  const path = f.path + "/members/a";
  f.db.put(path, { status: { stringValue: "approved" } });
  const before = f.db.get(path).updateTime;
  const r = await f.apply();
  assert.equal(r.status, 200);
  assert.equal((await r.json()).status, "approved");
  assert.equal(f.db.get(path).updateTime, before);
  assert.equal(
    f.db.get("users/a").fields.groupIds.arrayValue.values[0].stringValue,
    f.id,
  );
});
test("unconfirmed write without evidence returns a retryable failure", async (t) => {
  const f = enrollment(t, false, "offline");
  assert.equal((await f.apply()).status, 503);
  assert.equal(f.db.get(f.path + "/members/a"), undefined);
  assert.equal((await f.apply()).status, 201);
});
