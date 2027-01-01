import {
  attemptIdOf,
  checkOwner,
  isCurrentAttempt,
  matchesAttempt,
  staleAttempt,
} from "./attemptId";
import type { ServiceEnv } from "./google";
import { firestore, orderedDocuments } from "./groups";
import { studentCommit } from "./members";
import type { GradeDoc } from "./grades";
import type { Env } from "./auth";
import { attemptDeadline, attemptTimingFields } from "./timing";
import { effectiveTest } from "./releaseRounds";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export async function recordLeave(
  request: Request,
  env: Env & ServiceEnv,
  uid: string,
) {
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!/^[0-9a-f-]{36}$/.test(testId)) return fail("Test topilmadi", 404);

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const attemptPath = `${root}/attempts/${testId}_${uid}`;
  const id = request.headers.get("X-Attempt-Id");
  if (!id || !/^[^/]{1,256}$/.test(id)) return staleAttempt();
  const flagId = id.startsWith("legacy-")
    ? id.slice(id.lastIndexOf("_") + 1)
    : id;
  if (!/^[0-9a-f-]+$/.test(flagId)) return staleAttempt();
  const flagPath = `${root}/attemptFlags/${testId}_${uid}_${flagId}`;
  const testPath = `${root}/tests/${testId}`;
  const found = await firestore(env, "batchGet", {
    documents: [testPath],
    mask: {
      fieldPaths: [
        "status",
        "groupId",
        "teacherId",
        "duration",
        "timingMode",
        "closesAt",
        "workClosures",
        "closedThrough",
        "earlierClosings",
        "scheduleBoundary",
      ],
    },
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await found.json()) as { found?: GradeDoc }[];
  const checked = orderedDocuments([testPath], rows);
  if (!checked) return fail("Test holatini tekshirib bo‘lmadi.", 503);
  const test = effectiveTest(checked[0].found);
  if (test?.fields.status?.stringValue !== "published")
    return fail("Test topilmadi", 404);
  const saved = await studentCommit(env, test, uid, {
    attemptPath,
    flagPath,
    fieldPaths: [
      "attemptId",
      "deviceId",
      "windowId",
      "testId",
      "teacherId",
      "studentId",
      ...attemptTimingFields,
      "lastWindow",
      "lastSequence",
      "lastExit",
    ],
    prepare(doc, flag) {
      if (
        !doc ||
        !isCurrentAttempt(doc, test) ||
        !matchesAttempt(request, doc.fields)
      )
        return staleAttempt();
      const attempt = doc.fields;
      const denied = checkOwner(request, attempt);
      if (denied) return denied;
      if (attempt.status.stringValue !== "active")
        return fail("Faol urinish yo'q");
      if (!(Date.now() < attemptDeadline(test.fields, attempt)))
        return fail("Test vaqti tugagan.", 410);

      // Oyna ID va tartib raqami birgalikda hodisani aniqlaydi.
      // Har bir paket shu oynadagi barcha oldingi yashirishlarni ham qamraydi.
      const raw = request.headers.get("X-Leave-Sequence");
      const kind = request.headers.get("X-Leave-Kind");
      if (
        !raw ||
        !/^[1-9]\d{0,5}$/.test(raw) ||
        (kind !== "exit" && kind !== "hidden")
      )
        return fail("Chiqish hodisasi noto‘g‘ri.");
      const sequence = Number(raw);
      const windowId = attempt.windowId?.stringValue ?? "legacy";
      const prior =
        flag?.fields.lastWindow?.stringValue === windowId
          ? flag.fields
          : undefined;
      const previous = Number(prior?.lastSequence?.integerValue ?? 0);
      if (sequence <= previous || prior?.lastExit?.booleanValue)
        return Response.json({ ok: true });
      const exit = kind === "exit";
      const hidden = sequence - previous - Number(exit);

      const startedAt = attempt.startedAt.timestampValue!;
      const attemptId = attemptIdOf(attempt);
      return [
        {
          update: {
            name: flagPath,
            fields: {
              lastWindow: { stringValue: windowId },
              lastSequence: { integerValue: String(sequence) },
              lastExit: { booleanValue: exit },
              attemptId: { stringValue: attemptId },
              testId: { stringValue: testId },
              studentId: { stringValue: uid },
              startedAt: { stringValue: startedAt },
            },
          },
          updateMask: {
            fieldPaths: [
              "testId",
              "studentId",
              "startedAt",
              "attemptId",
              "lastWindow",
              "lastSequence",
              "lastExit",
            ],
          },
          updateTransforms: [
            {
              fieldPath: "leaves",
              increment: { integerValue: String(hidden) },
            },
            ...(exit
              ? [{ fieldPath: "exits", increment: { integerValue: "1" } }]
              : []),
          ],
        },
      ];
    },
  });
  return saved.ok ? Response.json({ ok: true }) : saved;
}
