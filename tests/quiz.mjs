import assert from "node:assert/strict";
import { env, mockFirestore } from "./firestore.mjs";

const { createTest, handleTest, listTests } = await import(
  "../worker/tests.ts"
);
const { createQuestion, listQuestions } = await import(
  "../worker/questions.ts"
);
const { startAttempt, saveAnswer, finishAttempt } = await import(
  "../worker/attempts.ts"
);
const { listStudentTests } = await import("../worker/studentTests.ts");
const { controlTest } = await import("../worker/testControl.ts");
const { effectiveTest } = await import("../worker/releaseRounds.ts");
const { addTime } = await import("../worker/extraTime.ts");
const { handleResults } = await import("../worker/results.ts");

export const minute = 60_000;
export const iso = (time) => "2032-10-05T" + time + ":00.000Z";
const str = (stringValue) => ({ stringValue });
export const req = (id, body, method = "POST", query = "", attemptId) =>
  new Request("https://quiz.invalid/?testId=" + id + "&id=" + id + query, {
    method,
    headers: {
      "X-Device": "phone",
      ...(attemptId && { "X-Attempt-Id": attemptId }),
    },
    body: JSON.stringify(body),
  });
export function newQuestionRequest(body, requestId = crypto.randomUUID()) {
  const request = req("", body);
  request.headers.set("X-Question-Request", requestId);
  return request;
}
// Fixture builders explicitly opt into creating a second bank record.
export async function saveReviewedQuestion(request, env, teacher) {
  const original = request.clone();
  const response = await createQuestion(request, env, teacher);
  if (response.status !== 409) return response;
  const warning = await response.clone().json();
  if (warning.code !== "BANK_COPY") return response;
  assert.ok(warning.token);
  return createQuestion(
    new Request(original.url, {
      method: original.method,
      headers: original.headers,
      body: JSON.stringify({
        ...(await original.json()),
        copyConsent: warning.token,
      }),
    }),
    env,
    teacher,
  );
}

export function newDraftRequest(body, requestId = crypto.randomUUID()) {
  const request = req("", body);
  request.headers.set("X-Draft-Request", requestId);
  return request;
}

export async function ok(response) {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

export async function transferAttempt(id, attemptId, device, uid = "a") {
  const request = req(id, undefined, "POST", "&resume=1", attemptId);
  request.headers.set("X-Device", device);
  request.headers.set("X-Attempt-Window", crypto.randomUUID());
  const review = await startAttempt(request, env, uid);
  assert.equal(review.status, 409);
  const info = await review.json();
  assert.equal(info.code, "CONFIRM_TRANSFER");
  assert.equal(info.attemptId, attemptId);
  request.headers.set("X-Transfer-Revision", info.revision);
  request.headers.set("X-Attempt-Window", crypto.randomUUID());
  return startAttempt(request, env, uid);
}

export async function reviewedRequest(id, revision, teacher) {
  const review = req(id, undefined, "GET", "&publishReview=1");
  review.headers.set("X-Draft-Revision", revision);
  const response = await handleTest(review, env, teacher);
  if (!response.ok) return response;
  const details = await response.json();
  const publish = req(id);
  publish.headers.set("X-Draft-Revision", revision);
  publish.headers.set("X-Publish-Revision", details.revision);
  if (details.duplicates?.length)
    publish.headers.set("X-Confirm-Duplicates", "1");
  return publish;
}

export async function publishReviewed(id, revision, teacher) {
  const request = await reviewedRequest(id, revision, teacher);
  return request instanceof Response
    ? request
    : handleTest(request, env, teacher);
}

export async function setup(t, results, scorePolicy, analysisMode) {
  const db = mockFirestore(t),
    groupId = crypto.randomUUID(),
    teacher = "owner";
  let now = Date.parse(iso("09:00"));
  t.mock.method(Date, "now", () => now);
  const at = (time, offset = 0) => {
    now = Date.parse(iso(time)) + offset;
  };
  db.put("groups/" + groupId, { teacherId: str(teacher), name: str("G") });
  for (const uid of ["a", "b", "c"]) {
    db.put("groups/" + groupId + "/members/" + uid, {
      name: str(uid),
      login: str("user_" + uid),
      status: str("approved"),
    });
    db.put("users/" + uid, {
      role: str("student"),
      name: str(uid),
      login: str("user_" + uid),
      groupIds: { arrayValue: { values: [str(groupId)] } },
    });
  }
  await ok(
    await createQuestion(
      newQuestionRequest({
        topic: "T",
        text: "Q",
        type: "single",
        options: ["A", "B"],
        correct: [1],
      }),
      env,
      teacher,
    ),
  );
  const [q] = await ok(await listQuestions(env, teacher));
  const save = (timingMode, close = "11:00") =>
    createTest(
      newDraftRequest({
        duration: 30,
        groupId,
        title: "Test",
        scorePolicy,
        analysisMode,
        results,
        timingMode,
        opensAt: iso("10:00"),
        closesAt: iso(close),
        questionIds: [q.id],
        questionVersions: { [q.id]: q.version },
      }),
      env,
      teacher,
    );
  const publish = (id) =>
    publishReviewed(id, db.get("tests/" + id).updateTime, teacher);
  const make = async (mode, close) => {
    const { id } = await ok(await save(mode, close));
    await ok(await publish(id));
    return id;
  };
  const review = async (id) =>
    ok(await handleResults(req(id, undefined, "GET"), env, teacher));
  const activeId = (id, uid = "a") =>
    db.get("attempts/" + id + "_" + uid)?.fields.attemptId?.stringValue;
  async function start(id, uid = "a", query = "") {
    if (query)
      return startAttempt(
        req(
          id,
          undefined,
          "POST",
          query,
          query.includes("preview") ? undefined : activeId(id, uid),
        ),
        env,
        uid,
      );
    const preview = await startAttempt(
      req(id, undefined, "POST", "&preview=1"),
      env,
      uid,
    );
    if (!preview.ok) return preview;
    const info = await preview.json();
    const request = req(
      id,
      undefined,
      "POST",
      info.alreadyStarted ? "&resume=1" : "",
      info.attemptId,
    );
    if (info.startRevision)
      request.headers.set("X-Start-Revision", info.startRevision);
    return startAttempt(request, env, uid);
  }
  const close = (id, options) =>
    controlTest(
      req(
        id,
        {
          action: "close",
          revision: db.get("tests/" + id)?.updateTime,
          ...options,
        },
        "PATCH",
      ),
      env,
      teacher,
    );
  const reviewClose = (id) => close(id, { preview: true });
  const schedule = (id, body) =>
    controlTest(req(id, body, "PATCH"), env, teacher);
  const editSchedule = async (id, close) => {
    const { fields, updateTime: revision } = effectiveTest(
      db.get("tests/" + id),
    );
    const opens = Date.parse(fields.opensAt.timestampValue);
    const previous = Date.parse(fields.closesAt.timestampValue);
    const window =
      previous <= opens || previous <= now
        ? "closed"
        : now < opens
          ? "scheduled"
          : "open";
    const closesAt = iso(close);
    const action =
      window === "closed"
        ? "reopen"
        : Date.parse(closesAt) < previous
          ? "shorten"
          : "extend";
    const body = { action, window, revision, closesAt };
    const preview = await schedule(id, { ...body, preview: true });
    if (!preview.ok) return preview;
    const { confirmation } = await preview.json();
    return schedule(id, { ...body, confirmation });
  };
  const closeAs = async (id, choice) => {
    const response = await reviewClose(id);
    if (!response.ok) return response;
    const details = await response.json();
    const mode =
      choice ??
      (db.get("tests/" + id).fields.timingMode?.stringValue !== "full" &&
      details.finish
        ? "finish"
        : "entry");
    return close(id, { mode, confirmation: details[mode] });
  };
  return {
    activeId,
    reviewClose,
    closeAs,
    close,
    db,
    at,
    save,
    publish,
    make,
    draft: (id) => handleTest(req(id, undefined, "GET"), env, teacher),
    all: () => listTests(env, teacher),
    review,
    release: async (id, revision) => {
      if (revision === undefined && results === "manual")
        revision = (await review(id)).manual?.revision;
      return handleResults(req(id, { revision }), env, teacher);
    },
    retake: (id, uid, options = {}) => {
      const request = req(
        id,
        {
          action: "grant",
          type: db.get("attempts/" + id + "_" + uid) ? "retake" : "makeup",
          reason: "Ustoz ruxsati",
          permissionId: db.get("permissions/" + id + "_" + uid)?.fields
            .permissionId?.stringValue,
          ...options,
        },
        "POST",
        "&studentId=" + uid,
        activeId(id, uid) ?? "none",
      );
      const membershipId = db.get("groups/" + groupId + "/members/" + uid)
        ?.fields.membershipId?.stringValue;
      if (membershipId) request.headers.set("X-Membership-Id", membershipId);
      return handleResults(request, env, teacher);
    },
    cancel: async (id, reason = "Test bekor qilindi") => {
      const body = {
        action: "cancel",
        revision: db.get("tests/" + id)?.updateTime,
      };
      const preview = await controlTest(
        req(id, { ...body, preview: true }, "PATCH"),
        env,
        teacher,
      );
      if (!preview.ok) return preview;
      const { confirmation } = await preview.json();
      return controlTest(
        req(id, { ...body, confirmation, reason }, "PATCH"),
        env,
        teacher,
      );
    },
    results: async (id) => (await review(id)).students,
    list: async (uid = "a") => ok(await listStudentTests(env, uid)),
    start,
    answer: (id, uid = "a") =>
      saveAnswer(
        req(
          id,
          { questionId: q.id, optionIds: ["b"] },
          "PUT",
          "",
          activeId(id, uid),
        ),
        env,
        uid,
      ),
    finish: (id, uid = "a") =>
      finishAttempt(
        req(id, undefined, "PATCH", "", activeId(id, uid)),
        env,
        uid,
      ),
    schedule,
    edit: (id, close) => (close ? editSchedule(id, close) : closeAs(id)),
    extra: (id, minutes) =>
      addTime(
        req(
          id,
          {
            minutes,
            timeRevision: Number(
              db.get("attempts/" + id + "_a")?.fields.timeRevision
                ?.integerValue ?? 0,
            ),
          },
          "POST",
          "&studentId=a",
          activeId(id),
        ),
        env,
        teacher,
      ),
  };
}

export function leaveEvent(request, sequence = 1, kind = "hidden") {
  request.headers.set("X-Leave-Sequence", String(sequence));
  request.headers.set("X-Leave-Kind", kind);
  return request;
}
