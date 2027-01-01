import test from "node:test";
import assert from "node:assert/strict";
import { bearer, env } from "./firestore.mjs";
import { setup, ok, req } from "./quiz.mjs";
const { default: worker } = await import("../worker/index.ts");

test("registration through grading keeps one student across recovery, access changes and history", async (t) => {
  const f = await setup(t, "instant");
  const id = await f.make("fixed"),
    db = f.db;
  const groupId = db.get("tests/" + id).fields.groupId.stringValue,
    group = "groups/" + groupId;
  const str = (stringValue) => ({ stringValue });
  db.put("codes/ABC234", { groupId: str(groupId) });
  db.put(group, {
    ...db.get(group).fields,
    code: str("ABC234"),
    joinOpen: { booleanValue: true },
  });
  db.put("users/owner", { role: str("teacher"), name: str("Teacher") });
  db.put("users/admin", { role: str("admin") });
  const seconds = () => Math.floor(Date.now() / 1000);
  const send = globalThis.fetch;
  let account;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/accounts")) {
      const { localId, email } = JSON.parse(init.body);
      account = { localId, email, validSince: String(seconds()) };
      return Response.json({ localId });
    }
    if (url.includes("/accounts:lookup?")) {
      const uid = JSON.parse(
        Buffer.from(JSON.parse(init.body).idToken.split(".")[1], "base64url"),
      ).sub;
      return Response.json({
        users: [
          uid === account.localId ? account : { localId: uid, validSince: "1" },
        ],
      });
    }
    if (url.endsWith("/accounts:lookup"))
      return Response.json({ users: [account] });
    if (url.endsWith("/accounts:update")) {
      const body = JSON.parse(init.body);
      assert.equal(body.localId, account.localId);
      account.disabled = body.disableUser;
      account.validSince = body.validSince;
      return Response.json({ localId: account.localId });
    }
    if (url.endsWith("/accounts:sendOobCode"))
      return Response.json({ email: account.email, oobCode: "example" });
    if (url.includes("/documents/users/"))
      return Response.json(db.get("users/" + url.split("/").at(-1)));
    return send(url, init);
  });
  const limit = { limit: async () => ({ success: true }) };
  function call(path, user, request, time = seconds()) {
    if (user) request.headers.set("Authorization", bearer(user, time));
    return worker.fetch(
      new Request(request.url.replace("/?", "/api/" + path + "?"), request),
      { ...env, REGISTER_IP: limit, REGISTER_LOGIN: limit },
    );
  }
  await ok(
    await call(
      "register",
      null,
      req("", {
        login: "ali1",
        name: "Ali",
        password: "local-test",
        code: "ABC234",
        requestId: crypto.randomUUID(),
      }),
    ),
  );
  const uid = account.localId;
  const member = (action) =>
    call(
      "teacher/members",
      "owner",
      req(
        "",
        {
          uid,
          action,
          identity: { name: "Ali", login: "ali1" },
          revision: db.get(group + "/members/" + uid).updateTime,
        },
        "POST",
        "&groupId=" + groupId,
      ),
    );
  const admin = (action) =>
    call(
      "admin/users",
      "admin",
      req("", {
        uid,
        action,
        login: "ali1",
        validSince: account.validSince,
        revision: db.get("users/" + uid).updateTime,
      }),
    );
  await ok(await member("approve"));
  await ok(await member("requestReset"));
  assert.equal((await ok(await admin("issueReset"))).code, "example");
  f.at("10:05");
  account.validSince = String(seconds());
  assert.equal((await call("session", uid, req(""))).status, 204);
  const login = seconds();
  const attempt = (r, time) => call("student/attempt", uid, r, time);
  const preview = await ok(
    await attempt(req(id, undefined, "POST", "&preview=1")),
  );
  const start = req(id);
  start.headers.set("X-Start-Revision", preview.startRevision);
  const first = await ok(await attempt(start));
  const answer = req(
    id,
    { questionId: first.questions[0].id, optionIds: ["b"] },
    "PUT",
    "",
    first.attemptId,
  );
  await ok(await attempt(answer));
  f.at("10:06");
  await ok(await admin("block"));
  const resume = () => req(id, undefined, "POST", "&resume=1", first.attemptId);
  assert.equal(
    (await attempt(resume(), login)).headers.get("X-Session-State"),
    "blocked",
  );
  f.at("10:07");
  await ok(await admin("unblock"));
  assert.equal(
    (await attempt(resume(), login)).headers.get("X-Session-State"),
    "expired",
  );
  const resumed = await ok(await attempt(resume()));
  assert.equal(resumed.attemptId, first.attemptId);
  assert.deepEqual(resumed.answers[first.questions[0].id], ["b"]);
  await ok(await attempt(req(id, undefined, "PATCH", "", first.attemptId)));
  const report = await ok(
    await call("teacher/results", "owner", req(id, undefined, "GET")),
  );
  const row = report.students.find((s) => s.uid === uid);
  assert.deepEqual([row.login, row.name, row.score], ["ali1", "Ali", 1]);
  const history = await ok(
    await call(
      "admin/users",
      "admin",
      req("", undefined, "GET", "&history=" + uid),
    ),
  );
  assert.deepEqual(history.events.map((e) => e.action).sort(), [
    "block",
    "issueReset",
    "requestReset",
    "unblock",
  ]);
  assert.ok(history.events.every((e) => e.confirmed));
});
