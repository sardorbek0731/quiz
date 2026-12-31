import test from "node:test";
import assert from "node:assert/strict";
import { iso, minute, ok, req, setup } from "./quiz.mjs";
import { env } from "./firestore.mjs";
import {
  matchesPreview,
  previewTime,
} from "../src/features/student/startPreview.ts";

const { startAttempt } = await import("../worker/attempts.ts");
const preview = (f, id) => f.start(id, "a", "&preview=1").then(ok);
function confirm(id, terms) {
  const request = req(id);
  request.headers.set("X-Start-Revision", terms.startRevision);
  return startAttempt(request, env, "a");
}

for (const [results, score, analysis] of [
  ["instant", "best", "full"],
  ["afterClose", "latest", "closed"],
  ["afterAll", "best", "mistakes"],
  ["manual", "latest", "full"],
]) {
  test(
    results + " preview exposes only the student's terms and makes no writes",
    async (t) => {
      const f = await setup(t, results, score, analysis);
      const id = await f.make("fixed");
      f.at("10:10");
      const [row] = await f.list();
      const before = fetch.mock.calls.length;
      const response = await f.start(id, "a", "&preview=1");
      assert.match(response.headers.get("Cache-Control"), /no-store/);
      const info = await ok(response);
      assert.ok(matchesPreview(row, info));
      assert.deepEqual(info, {
        testId: id,
        groupId: row.groupId,
        title: "Test",
        testKind: "control",
        questionCount: 1,
        duration: 30,
        shuffleQuestions: true,
        shuffleOptions: true,
        results,
        analysisMode: analysis,
        scorePolicy: score,
        timingMode: "fixed",
        closesAt: iso("11:00"),
        availableMs: 30 * minute,
        entryRemainingMs: 50 * minute,
        retake: false,
        startRevision: info.startRevision,
      });
      const reads = fetch.mock.calls
        .slice(before)
        .flatMap(({ arguments: [url, init] }) => {
          assert.ok(url.endsWith(":batchGet"));
          return JSON.parse(init.body).documents.map(
            (path) => path.split("/documents/")[1],
          );
        });
      assert.deepEqual(reads.sort(), [
        "attempts/" + id + "_a",
        "groups/" + row.groupId + "/members/a",
        "permissions/" + id + "_a",
        "tests/" + id,
      ]);
      assert.equal(f.activeId(id), undefined);
    },
  );
}

for (const mode of ["fixed", "full"]) {
  test(
    mode + " separates time to enter from time to work while reading the terms",
    async (t) => {
      const f = await setup(t);
      const id = await f.make(mode);
      f.at("10:10");
      const info = await preview(f, id);
      assert.equal(previewTime(info, 15 * minute).available, 30 * minute);
      const later = previewTime(info, 49 * minute);
      assert.equal(later.entry, minute);
      assert.equal(later.available, mode === "full" ? 30 * minute : minute);
      assert.equal(previewTime(info, 50 * minute).entry, 0);
      f.at("10:59");
      assert.equal(
        (await ok(await confirm(id, info))).remaining,
        later.available,
      );
    },
  );
}

for (const type of ["retake", "makeup"]) {
  test(
    type +
      " uses the personal entry deadline and consumes permission only upon confirmation",
    async (t) => {
      const f = await setup(t, "manual");
      const id = await f.make("fixed");
      f.at("10:05");
      if (type === "retake") {
        await ok(await f.start(id));
        await ok(await f.finish(id));
      }
      const previous = f.activeId(id);
      f.at("11:10");
      await ok(await f.retake(id, "a", { hours: 1 }));
      const path = "permissions/" + id + "_a";
      const slot = f.db.get(path);
      f.at("12:09");
      const info = await preview(f, id);
      assert.equal(info.permissionType, type);
      assert.equal(info.previousAttemptId, previous);
      assert.equal(info.timingMode, "full");
      assert.equal(info.expiresAt, iso("12:10"));
      assert.equal(info.entryRemainingMs, minute);
      assert.equal(previewTime(info, 59000).available, 30 * minute);
      assert.doesNotMatch(
        JSON.stringify(info),
        /Ustoz ruxsati|"answers"|"score"|"questions"/,
      );
      const [row] = await f.list();
      assert.ok(matchesPreview(row, info));
      assert.ok(!matchesPreview({ ...row, permissionId: "other" }, info));
      assert.ok(!matchesPreview({ ...row, attemptId: "other" }, info));
      assert.equal(f.activeId(id), previous);
      assert.equal(f.db.get(path).updateTime, slot.updateTime);
      assert.equal(slot.fields.status.stringValue, "available");
      f.at("12:09", 59000);
      const attempt = await ok(await confirm(id, info));
      assert.equal(attempt.remaining, 30 * minute);
      assert.equal(f.db.get(path).fields.status.stringValue, "used");
      assert.notEqual(attempt.attemptId, previous);
    },
  );
}

test("stale, unrelated or incomplete terms cannot be used to start a test", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  f.at("10:20");
  const [row] = await f.list();
  const info = await preview(f, id);
  assert.ok(
    matchesPreview({ ...row, refreshInMs: 1, notices: ["result"] }, info),
  );
  assert.ok(!matchesPreview(undefined, info));
  for (const change of [
    { state: "done" },
    { id: "other" },
    { groupId: "other" },
    { duration: 60 },
    { questionCount: 2 },
    { timingMode: "full" },
    { analysisMode: "full" },
  ])
    assert.ok(!matchesPreview({ ...row, ...change }, info));
  for (const change of [
    { startRevision: "" },
    { results: "unknown" },
    { entryRemainingMs: 0 },
    { availableMs: null },
    { shuffleOptions: undefined },
  ])
    assert.ok(!matchesPreview(row, { ...info, ...change }));
  await ok(await f.edit(id, "11:15"));
  const [updated] = await f.list();
  assert.ok(!matchesPreview(updated, info));
  assert.equal((await confirm(id, info)).status, 412);
  assert.equal(f.activeId(id), undefined);
  assert.ok(matchesPreview(updated, await preview(f, id)));
});

test("legacy settings match the worker defaults without fetching question content", async (t) => {
  const f = await setup(t);
  const id = await f.make("fixed");
  const fields = f.db.get("tests/" + id).fields;
  for (const key of [
    "results",
    "analysisMode",
    "scorePolicy",
    "questionIds",
    "shuffleQuestions",
    "shuffleOptions",
  ])
    delete fields[key];
  fields.shuffle = { booleanValue: false };
  f.at("10:00");
  const info = await preview(f, id);
  assert.ok(matchesPreview((await f.list())[0], info));
  assert.equal(info.questionCount, undefined);
  assert.equal(info.results, "afterClose");
  assert.equal(info.analysisMode, "closed");
  assert.equal(info.scorePolicy, "latest");
  assert.equal(info.shuffleQuestions, false);
  assert.equal(info.shuffleOptions, false);
});
