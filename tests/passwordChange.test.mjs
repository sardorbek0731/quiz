import test from "node:test";
import assert from "node:assert/strict";
import { bearer, env, mockFirestore } from "./firestore.mjs";
import {
  changePassword,
  withPasswordLock,
} from "../src/features/auth/passwordChange.ts";
const { default: worker } = await import("../worker/index.ts");

function form(current = "before123", next = "after456", repeat = next) {
  const data = new FormData();
  data.set("current", current);
  data.set("next", next);
  data.set("repeat", repeat);
  return data;
}
function flow() {
  const calls = [];
  let password = "before123";
  const actions = {
    current: () => true,
    verify: async (input) => {
      calls.push("verify");
      if (input !== password)
        throw Object.assign(Error(), { code: "auth/invalid-credential" });
    },
    save: async (input) => {
      calls.push("save");
      password = input;
    },
    sync: async () => {
      calls.push("sync");
      return true;
    },
  };
  return {
    actions,
    calls,
    run: (data = form()) => changePassword(data, actions),
    password: () => password,
  };
}

test("empty, short, repeated and mismatched passwords never reach Firebase", async () => {
  const f = flow();
  for (const values of [
    form(""),
    form(undefined, "short"),
    form(undefined, "before123"),
    form(undefined, undefined, "different"),
  ])
    assert.ok(await f.run(values));
  assert.deepEqual(f.calls, []);
});
test("verify first, preserve spaces and verify the new session before syncing", async () => {
  const f = flow();
  assert.match(await f.run(form(undefined, "  new  password  ")), /yangilandi/);
  assert.equal(f.password(), "  new  password  ");
  assert.deepEqual(f.calls, ["verify", "save", "verify", "sync"]);
});
for (const [code, message] of [
  ["wrong-password", /noto‘g‘ri/],
  ["invalid-credential", /noto‘g‘ri/],
  ["user-disabled", /bloklangan/],
  ["network-request-failed", /Internet/],
  ["too-many-requests", /Urinishlar/],
  ["user-token-expired", /qayta kiring/],
])
  test("reauthentication stops without writing on " + code, async () => {
    const f = flow();
    f.actions.verify = async () => {
      throw Object.assign(Error(), { code: "auth/" + code });
    };
    assert.match(await f.run(), message);
    assert.deepEqual(f.calls, []);
  });
test("a stale form cannot change a switched account", async () => {
  const f = flow();
  f.actions.verify = async () => {
    f.actions.current = () => false;
  };
  assert.match(await f.run(), /qayta kiring/);
  assert.deepEqual(f.calls, []);
});
for (const committed of [true, false])
  test(
    "a lost reply never repeats the password write, applied=" + committed,
    async () => {
      const f = flow();
      const save = f.actions.save;
      let writes = 0;
      f.actions.save = async (password) => {
        writes++;
        if (committed) await save(password);
        throw Object.assign(Error(), { code: "auth/network-request-failed" });
      };
      const result = await f.run();
      assert.match(result, committed ? /yangilandi/ : /Natija tasdiqlanmadi/);
      assert.equal(writes, 1);
      assert.equal(f.calls.includes("sync"), committed);
    },
  );
test("a policy rejection is final and does not test the rejected password", async () => {
  const f = flow();
  f.actions.save = async () => {
    throw Object.assign(Error(), {
      code: "auth/password-does-not-meet-requirements",
    });
  };
  assert.match(await f.run(), /Kuchliroq/);
  assert.deepEqual(f.calls, ["verify"]);
});
test("session or notification errors cannot reverse confirmed success", async () => {
  for (const point of ["verify", "sync"]) {
    const f = flow();
    const save = f.actions.save;
    f.actions.save = async (input) => {
      await save(input);
      f.actions[point] = async () => {
        throw Error("offline");
      };
    };
    assert.match(
      await f.run(),
      point === "verify"
        ? /yangilandi.*qayta kiring/
        : /yangilandi.*tasdiqlanmadi/,
    );
    assert.equal(f.password(), "after456");
  }
});

function fixture(t) {
  const db = mockFirestore(t);
  const now = 1700000000;
  t.mock.method(Date, "now", () => now * 1000);
  const user = { localId: "a", validSince: String(now - 1) };
  const profile = {
    role: { stringValue: "student" },
    membershipRevision: { stringValue: "keep" },
  };
  db.put("users/a", profile);
  db.put("users/b", profile);
  const send = globalThis.fetch;
  const state = { writes: 0 };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.startsWith("https://identitytoolkit.googleapis.com/"))
      return Response.json({ users: [user] });
    if (url.endsWith(":commit")) {
      state.writes++;
      state.before?.();
      const result = await send(url, init);
      if (state.lost) throw Error("lost response");
      return result;
    }
    return send(url, init);
  });
  const call = (time = now, method = "POST") =>
    worker.fetch(
      new Request("https://quiz.invalid/api/session", {
        method,
        headers: { Authorization: bearer("a", time) },
        body:
          method === "POST"
            ? JSON.stringify({ uid: "b", sessionFloor: now + 1000 })
            : undefined,
      }),
      env,
    );
  return { now, call, user, db, state, profile };
}
test("only Firebase supplies the UID and cutoff, repeat and lost replies are idempotent", async (t) => {
  const f = fixture(t);
  f.state.lost = true;
  assert.equal((await f.call()).status, 204);
  assert.equal((await f.call()).status, 204);
  assert.equal(f.state.writes, 1);
  assert.deepEqual(f.db.get("users/a").fields, {
    ...f.profile,
    sessionFloor: { integerValue: f.user.validSince },
  });
  assert.deepEqual(f.db.get("users/b").fields, f.profile);
  const stale = await f.call(f.now - 2, "GET");
  assert.equal(stale.status, 401);
  assert.equal(stale.headers.get("X-Session-State"), "expired");
  assert.equal((await f.call(f.now, "GET")).status, 204);
});
test("expired, blocked and old logins cannot publish a cutoff", async (t) => {
  const f = fixture(t);
  assert.equal((await f.call(f.now - 2)).status, 401);
  f.user.validSince = "1";
  assert.equal((await f.call(f.now - 301)).status, 403);
  f.user.disabled = true;
  assert.equal((await f.call()).status, 401);
  assert.equal(f.state.writes, 0);
});
test("a concurrent block cannot be overwritten by a late notification", async (t) => {
  const f = fixture(t);
  const blocked = {
    ...f.profile,
    blocked: { booleanValue: true },
    sessionFloor: { integerValue: String(f.now + 1) },
  };
  f.state.before = () => f.db.put("users/a", blocked);
  assert.equal((await f.call()).status, 401);
  assert.deepEqual(f.db.get("users/a").fields, blocked);
});
test("a concurrent membership change survives a cutoff retry", async (t) => {
  const f = fixture(t);
  f.state.before = () => {
    f.state.before = undefined;
    f.db.put("users/a", {
      ...f.profile,
      membershipRevision: { stringValue: "changed" },
    });
  };
  assert.equal((await f.call()).status, 204);
  assert.equal(f.state.writes, 2);
  assert.equal(
    f.db.get("users/a").fields.membershipRevision.stringValue,
    "changed",
  );
});

test("an occupied tab lock never queues a second write, unsupported browsers still work", async () => {
  let count = 0;
  const run = async () => {
    count++;
    return "ok";
  };
  const locks = {
    request: (key, options, callback) => {
      assert.equal(key, "quiz:password:a");
      assert.equal(options.ifAvailable, true);
      return callback(null);
    },
  };
  assert.match(await withPasswordLock("a", run, locks), /boshqa oynada/);
  assert.equal(count, 0);
  assert.equal(await withPasswordLock("a", run), "ok");
  assert.equal(count, 1);
});

test("a stale Firebase cutoff cannot be reported as a successful change notification", async (t) => {
  const f = fixture(t);
  f.user.validSince = String(f.now - 3600);
  assert.equal((await f.call()).status, 503);
  assert.equal(f.state.writes, 0);
});
