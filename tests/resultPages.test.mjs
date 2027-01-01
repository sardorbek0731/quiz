import test from "node:test";
import assert from "node:assert/strict";
import { env } from "./firestore.mjs";
import { setup, req, ok, iso } from "./quiz.mjs";
const { handleResults } = await import("../worker/results.ts");

const str = (stringValue) => ({ stringValue });
const int = (n) => ({ integerValue: String(n) });
const open = (id) =>
  handleResults(
    req(id, undefined, "POST", "&summary=1&confirmRelease=1"),
    env,
    "owner",
  ).then(ok);
const page = (id, cursor, owner = "owner", method = "GET") => {
  const request = req(id, undefined, method, "&summary=1&page=1");
  request.headers.set("X-Results-Page", encodeURIComponent(cursor));
  return handleResults(request, env, owner);
};

async function group(
  t,
  size,
  rounds,
  policy = "best",
  mode = "instant",
  analysis = "closed",
  submit = true,
) {
  const f = await setup(t, mode, policy, analysis);
  const id = await f.make("full");
  const { db } = f;
  const groupId = db.get("tests/" + id).fields.groupId.stringValue;
  f.at("10:05");
  await ok(await f.start(id));
  await ok(await f.answer(id));
  if (submit) await ok(await f.finish(id));
  const base = db.get("attempts/" + id + "_a").fields;
  const ids = Array.from(
    { length: size },
    (_, j) => ["a", "b", "c"][j] ?? "p" + String(j).padStart(4, "0"),
  );
  const member = (uid) => "groups/" + groupId + "/members/" + uid;
  const current = (uid) => db.get("attempts/" + id + "_" + uid).fields;
  for (const uid of ids) {
    db.put("users/" + uid, {
      role: str("student"),
      login: str("user_" + uid),
      name: str("Name " + uid),
    });
    db.put(member(uid), {
      name: str("Name " + uid),
      login: str(uid),
      status: str("approved"),
    });
    let previous;
    for (let k = 1; k <= rounds; k++) {
      const attemptId = str(crypto.randomUUID());
      const sheet = {
        ...base,
        studentId: str(uid),
        attemptId,
        attemptNumber: int(k),
        ...(previous && {
          previousAttemptId: previous,
          previousReleasedId: previous,
        }),
      };
      if (k === rounds) db.put("attempts/" + id + "_" + uid, sheet);
      else
        db.put("attemptHistory/" + attemptId.stringValue, {
          ...sheet,
          releasedAtArchive: { booleanValue: true },
        });
      db.put("attemptFlags/" + id + "_" + uid + "_" + attemptId.stringValue, {
        testId: str(id),
        studentId: str(uid),
        attemptId,
        leaves: int(k),
      });
      previous = attemptId;
    }
  }
  f.at("11:01");
  return { ...f, id, ids, member, current };
}

for (const [mode, failedIndex, graded] of [
  ["manual", 200, 200],
  ["afterAll", 110, 151],
  ["instant", 0, 151],
  ["afterClose", 200, 200],
]) {
  test(
    mode + " report refreshes every page after partial grading",
    async (t) => {
      const f = await group(t, 201, 1, "best", mode, "full", false);
      const target = "/attempts/" + f.id + "_" + f.ids[failedIndex];
      f.db.snapshot(iso("11:01"));
      const send = globalThis.fetch;
      const reads = [];
      const written = new Set();
      let failures = 0;
      const blocked = t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body || "{}");
        if (body.structuredQuery?.from[0].collectionId === "attempts")
          reads.push(body.readTime);
        if (!body.writes) return send(url, init);
        f.at("11:02");
        if (body.writes.some((w) => w.update.name.endsWith(target))) {
          failures++;
          return Response.json({}, { status: 409 });
        }
        const response = await send(url, init);
        if (response.ok)
          for (const w of body.writes) {
            assert.ok(w.update.fields.score);
            assert.ok(!written.has(w.update.name));
            written.add(w.update.name);
          }
        return response;
      });
      const report = await open(f.id);
      assert.equal(written.size, graded);
      assert.equal(report.gradingDeferred, true);
      assert.equal(report.canPublish, false);
      assert.equal(report.analysis.revision, null);
      assert.equal(report.permissionSnapshot, undefined);
      assert.equal(f.db.get("resultReleases/" + f.id + "_1"), undefined);
      const students = [...report.students];
      for (const cursor of report.pagination.more)
        students.push(...(await ok(await page(f.id, cursor))).students);
      assert.equal(students.length, 201);
      assert.equal(students.filter((s) => s.score === 1).length, graded);
      assert.equal(students[failedIndex].state, "expired");
      const released = mode === "instant" || mode === "afterClose";
      assert.equal(
        students.filter((s) => s.released).length,
        released ? graded : 0,
      );
      if (mode === "manual") {
        assert.equal(report.manual.graded, graded);
        assert.equal(report.manual.ungraded, 201 - graded);
      }
      assert.deepEqual(reads, [iso("11:01"), iso("11:02")]);
      assert.equal(failures, failedIndex === 200 ? 2 : 3);
      blocked.mock.restore();
      f.at("11:03");
      const recovered = await open(f.id);
      assert.equal(recovered.gradingDeferred, false);
      assert.equal(recovered.canPublish, mode === "manual");
      assert.equal(recovered.students[0].released, mode !== "manual");
      assert.ok(
        f.ids.every((uid) => f.current(uid).score.integerValue === "1"),
      );
    },
  );
}

test("a lost grading confirmation is checked without writing the same grades twice", async (t) => {
  const f = await group(t, 3, 1, "latest", "manual", "closed", false);
  const send = globalThis.fetch;
  let commits = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    if (url.endsWith(":commit")) {
      commits++;
      assert.ok(response.ok);
      throw new TypeError("lost response");
    }
    return response;
  });
  const report = await open(f.id);
  assert.equal(commits, 1);
  assert.equal(report.manual.graded, 3);
  assert.equal(report.gradingDeferred, false);
  assert.equal(report.canPublish, true);
  assert.ok(report.students.every((s) => s.score === 1 && !s.released));
});

for (const offline of [false, true]) {
  test(
    "a failed second batch keeps the report readable, refresh offline=" +
      offline,
    async (t) => {
      const f = await group(t, 101, 1, "latest", "manual", "closed", false);
      const send = globalThis.fetch;
      let commits = 0;
      let reads = 0;
      t.mock.method(globalThis, "fetch", async (url, init) => {
        const body = JSON.parse(init.body || "{}");
        if (
          body.structuredQuery?.from[0].collectionId === "attempts" &&
          ++reads === 2 &&
          offline
        )
          throw new TypeError("offline");
        if (url.endsWith(":commit") && ++commits === 2)
          return Response.json({}, { status: 503 });
        return send(url, init);
      });
      const report = await f.review(f.id);
      assert.equal(commits, 2);
      assert.equal(reads, 2);
      assert.equal(report.manual.graded, offline ? 0 : 100);
      assert.equal(report.gradingDeferred, true);
      assert.equal(report.canPublish, false);
      assert.equal(f.ids.filter((uid) => f.current(uid).score).length, 100);
    },
  );
}

function observe(t) {
  const send = globalThis.fetch;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const response = await send(url, init);
    const body = init.body ? JSON.parse(init.body) : {};
    const rows = await response.clone().json();
    calls.push({
      url,
      body,
      docs: Array.isArray(rows)
        ? rows.flatMap((r) => r.found ?? r.document ?? [])
        : (rows.documents ?? []),
    });
    return response;
  });
  return {
    calls,
    count: (name) =>
      calls
        .flatMap((c) => c.docs)
        .filter((d) => d.name.split("/").at(-2) === name).length,
  };
}

for (const policy of ["best", "latest"])
  test(
    "25-row " +
      policy +
      " summary matches the full report, with bounded archive and flag reads",
    async (t) => {
      const f = await group(t, 53, 5, policy);
      const full = await f.review(f.id);
      const { calls, count } = observe(t);
      const first = await open(f.id);
      assert.equal(first.students.length, 25);
      assert.equal(first.pagination.total, 53);
      assert.equal(first.pagination.size, 25);
      assert.equal(first.pagination.more.length, 2);
      assert.equal(count("attemptHistory"), policy === "best" ? 100 : 0);
      assert.equal(count("attemptFlags"), 25);
      assert.equal(count("users"), 25);
      assert.equal(count("attempts"), 53);
      const rows = [...first.students];
      for (const cursor of first.pagination.more) {
        calls.length = 0;
        const next = await ok(await page(f.id, cursor));
        rows.push(...next.students);
        assert.equal(count("attempts"), next.students.length);
        assert.equal(
          count("attemptHistory"),
          policy === "best" ? 4 * next.students.length : 0,
        );
        assert.equal(count("attemptFlags"), next.students.length);
        assert.equal(count("users"), next.students.length);
        assert.ok(
          calls.every(
            (c) =>
              !c.url.endsWith(":commit") &&
              !c.url.includes("/members?") &&
              !c.url.endsWith(":runAggregationQuery"),
          ),
        );
      }
      assert.deepEqual(
        rows,
        full.students.map(({ previous, permissionHistory, ...row }) => row),
      );
    },
  );

test("read-only continuation stays on the snapshot, validates scope and expires", async (t) => {
  const f = await group(t, 26, 2);
  const first = await open(f.id);
  const cursor = first.pagination.more[0];
  f.db.snapshot(iso("11:01"));
  const last = f.ids.at(-1);
  f.current(last).score = int(0);
  f.db.get(f.member(last)).fields.name = str("Stale copy");
  f.db.get("users/" + last).fields.name = str("Changed");
  f.at("11:05");
  const data = await ok(await page(f.id, cursor));
  assert.equal(data.students[0].score, 1);
  assert.equal(data.students[0].name, "Name " + last);
  assert.equal((await f.review(f.id)).students.at(-1).name, "Changed");
  assert.equal((await page(f.id, cursor, "other")).status, 404);
  assert.equal((await page(f.id, cursor + "x")).status, 412);
  assert.equal((await page(f.id, cursor, "owner", "POST")).status, 400);
  f.at("12:01");
  assert.equal((await page(f.id, cursor)).status, 412);
  f.at("11:10");
  f.db.put("tests/" + f.id, f.db.get("tests/" + f.id).fields);
  assert.equal((await page(f.id, cursor)).status, 412);
});

test("a misplaced attempt on the next page is not an absence or a new makeup opportunity", async (t) => {
  const f = await group(t, 26, 1, "latest", "manual");
  f.current(f.ids.at(-1)).studentId = str("a");
  const first = await open(f.id);
  assert.equal(first.manual.absent, 0);
  assert.equal(first.manual.ungraded, 1);
  assert.equal(first.canPublish, false);
  const [last] = (await ok(await page(f.id, first.pagination.more[0])))
    .students;
  assert.equal(last.state, "ungraded");
  assert.equal(last.canGrant, undefined);
  assert.equal(last.score, null);
});

for (const mode of ["manual", "afterAll"])
  test(
    "an active removed student beyond the first page blocks " +
      mode +
      " and page turns never grade or publish",
    async (t) => {
      const f = await group(t, 26, 1, "latest", mode);
      const last = f.ids.at(-1);
      f.db.get(f.member(last)).fields.status = str("removed");
      const attempt = f.current(last);
      attempt.status = str("active");
      attempt.startedAt = { timestampValue: iso("10:59") };
      attempt.deadline = { timestampValue: iso("11:29") };
      delete attempt.score;
      delete attempt.total;
      delete attempt.submittedAt;
      const first = await open(f.id);
      assert.ok(
        first.students.every((r) => r.state === "submitted" && !r.released),
      );
      assert.equal(first.canPublish, false);
      assert.equal(first.permissionSnapshot, undefined);
      if (mode === "manual") {
        assert.equal(first.manual.groupSize, 25);
        assert.equal(first.manual.graded, 25);
        assert.equal(first.manual.active, 1);
        assert.equal(first.manual.removed, 1);
      }
      f.db.snapshot(iso("11:01"));
      f.at("11:32");
      const { calls } = observe(t);
      const next = await ok(await page(f.id, first.pagination.more[0]));
      assert.equal(next.students[0].state, "active");
      assert.equal(next.students[0].removed, true);
      assert.ok(calls.every((c) => !c.url.endsWith(":commit")));
      const refreshed = await open(f.id);
      assert.ok(calls.some((c) => c.url.endsWith(":commit")));
      assert.equal(refreshed.canPublish, mode === "manual");
      assert.equal(refreshed.students[0].released, mode === "afterAll");
      if (mode === "manual") assert.equal(refreshed.manual.pending, 26);
    },
  );

test("old numbering and archive-only former students survive pagination", async (t) => {
  const f = await group(t, 26, 2, "latest", "manual");
  const orphan = str(crypto.randomUUID());
  f.db.put("attemptHistory/" + orphan.stringValue, {
    ...f.current("a"),
    attemptId: orphan,
    studentId: str("former"),
    releasedAtArchive: { booleanValue: true },
  });
  f.db.put("users/former", {
    name: str("Former"),
    login: str("former"),
    role: str("student"),
  });
  f.db.put(f.member("absent"), {
    name: str("New"),
    login: str("New"),
    status: str("approved"),
  });
  for (const legacy of [false, true]) {
    if (legacy) delete f.current("a").attemptNumber;
    const first = await open(f.id);
    assert.equal(first.students[0].historyCount, 2);
    assert.equal(first.manual.groupSize, 27);
    assert.equal(first.manual.absent, 1);
    assert.equal(first.manual.removed, 0);
    assert.equal(first.pagination.total, 28);
    const { students } = await ok(await page(f.id, first.pagination.more[0]));
    assert.equal(students.at(-1).name, "Former");
    assert.equal(students.at(-1).removed, true);
    assert.equal(students.at(-1).historyCount, 1);
  }
});

test("unreleased current scores load just the last released grade and reject a foreign link", async (t) => {
  const f = await group(t, 26, 4, "latest", "manual");
  f.current("b").previousReleasedId = f.current("c").previousReleasedId;
  const { count } = observe(t);
  const first = await open(f.id);
  assert.equal(count("attemptHistory"), 24);
  assert.equal(
    first.students[0].finalResult.attemptId,
    f.current("a").previousReleasedId.stringValue,
  );
  assert.equal(first.students[0].released, false);
  assert.ok(first.students[1].finalUnavailable);
  assert.equal(first.students[1].finalResult, null);
  assert.equal(first.permissionSnapshot, undefined);
});

test("off-page archive integrity still guards analysis and permission updates", async (t) => {
  const f = await group(t, 26, 2, "best", "instant", "full");
  const last = f.current(f.ids.at(-1));
  const old = f.db.get(
    "attemptHistory/" + last.previousReleasedId.stringValue,
  ).fields;
  assert.ok((await open(f.id)).analysis.revision);
  old.teacherId = str("different");
  const invalid = await open(f.id);
  assert.equal(invalid.analysis.revision, null);
  assert.match(invalid.analysis.reason, /eski urinish/);
  f.db.get("tests/" + f.id).fields.analysisMode = str("closed");
  const first = await open(f.id);
  assert.equal(first.permissionSnapshot, undefined);
  const next = await ok(await page(f.id, first.pagination.more[0]));
  assert.ok(next.students[0].finalUnavailable);
  assert.equal(next.students[0].finalResult, null);
});

test("permission expiry on an unseen page still invalidates a partial update", async (t) => {
  const f = await group(t, 26, 1, "latest");
  const uid = f.ids.at(-1);
  await ok(await f.retake(f.id, uid));
  const first = await open(f.id);
  assert.ok(first.permissionSnapshot);
  const row = (await ok(await page(f.id, first.pagination.more[0])))
    .students[0];
  assert.equal(row.permission.status, "available");
  assert.equal(first.nextExpiry, Date.parse(row.permission.expiresAt));
  assert.equal(row.uid, uid);
});

test("missing compound indexes use the same snapshot and still filter every page", async (t) => {
  const f = await group(t, 28, 3);
  const initial = await open(f.id);
  const next = await ok(await page(f.id, initial.pagination.more[0]));
  const send = globalThis.fetch;
  const reads = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith(":runQuery")) {
      const body = JSON.parse(init.body);
      reads.push(body.readTime);
      if (body.structuredQuery.where?.compositeFilter) {
        return Response.json(
          {
            error: {
              status: "FAILED_PRECONDITION",
              message: "The query requires an index.",
            },
          },
          { status: 400 },
        );
      }
    }
    return send(url, init);
  });
  const again = await open(f.id);
  f.at("11:03");
  assert.deepEqual(again.students, initial.students);
  assert.deepEqual(await ok(await page(f.id, again.pagination.more[0])), next);
  assert.ok(reads.length > 6);
  assert.ok(reads.every((time) => time === iso("11:01")));
});

test("an unavailable archive count uses actual history, even for released latest grades", async (t) => {
  const f = await group(t, 26, 3, "latest");
  const send = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, init) =>
    url.endsWith(":runAggregationQuery")
      ? Response.json({ error: "retry" }, { status: 503 })
      : send(url, init),
  );
  const { count } = observe(t);
  const first = await open(f.id);
  assert.equal(count("attemptHistory"), 52);
  const last = await ok(await page(f.id, first.pagination.more[0]));
  assert.equal(last.students[0].historyCount, 3);
  assert.equal(last.students[0].finalResult.score, 1);
});

test("an absent-only page adds one bounded identity batch to the ownership checks", async (t) => {
  const f = await group(t, 25, 1, "latest", "manual");
  for (let i = 0; i < 25; i++) {
    f.db.put(f.member("u" + i), {
      name: str("O‘quvchi " + i),
      login: str("u" + i),
      status: str("approved"),
    });
  }
  const first = await open(f.id);
  assert.equal(first.manual.absent, 25);
  assert.equal(first.manual.pending, 25);
  const { calls } = observe(t);
  const cursor = first.pagination.more[0];
  const response = await page(f.id, cursor);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const last = await ok(response);
  assert.equal(last.students[0].name, "O‘quvchi 0");
  assert.ok(
    last.students.every(
      (row) => row.state === "notStarted" && row.historyCount === 0,
    ),
  );
  assert.equal(calls.length, 3);
  assert.equal(
    calls.filter(
      (c) =>
        c.body.documents?.length === 25 &&
        c.body.documents.every((p) => p.includes("/users/")),
    ).length,
    1,
  );
  const groupId = f.db.get("tests/" + f.id).fields.groupId.stringValue;
  f.db.get("groups/" + groupId).fields.teacherId = str("other");
  assert.equal((await page(f.id, cursor)).status, 404);
});

test("best skips hidden grades, resolves old ties and applies the active regrade on a later page", async (t) => {
  const f = await group(t, 26, 4);
  const last = f.current(f.ids.at(-1));
  const older = (sheet) =>
    f.db.get("attemptHistory/" + sheet.previousReleasedId.stringValue).fields;
  const third = older(last),
    second = older(third),
    first = older(second);
  last.score = int(0);
  second.releasedAtArchive = { booleanValue: false };
  third.previousReleasedId = first.attemptId;
  const report = await open(f.id);
  const { count } = observe(t);
  const [tie] = (await ok(await page(f.id, report.pagination.more[0])))
    .students;
  assert.equal(count("attemptHistory"), 2);
  assert.equal(tie.finalResult.attemptId, first.attemptId.stringValue);
  f.db.get("tests/" + f.id).fields.gradeSet = str("regrade");
  first.stagedGrade = {
    mapValue: {
      fields: { gradeSet: str("regrade"), keyVersion: int(1), score: int(0) },
    },
  };
  const updated = await open(f.id);
  const [regraded] = (await ok(await page(f.id, updated.pagination.more[0])))
    .students;
  assert.equal(regraded.finalResult.attemptId, third.attemptId.stringValue);
  assert.equal(regraded.historyCount, 4);
});

test("later report pages retain the original membership, even across reapproval", async (t) => {
  const f = await group(t, 26, 1);
  const uid = f.ids.at(-1);
  const path = f.member(uid);
  f.db.put(path, { ...f.db.get(path).fields, membershipId: str("prior") });
  const report = await open(f.id);
  f.db.put(path, { ...f.db.get(path).fields, membershipId: str("current") });
  const next = await ok(await page(f.id, report.pagination.more[0]));
  assert.equal(next.students[0].membershipId, "prior");
  const fresh = await open(f.id);
  assert.equal(
    (await ok(await page(f.id, fresh.pagination.more[0]))).students[0]
      .membershipId,
    "current",
  );
});
