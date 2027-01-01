import {
  attemptIdOf,
  matchesAttempt,
  matchesWindow,
  staleAttempt,
  windowChanged,
} from "./attemptId";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import { studentCommit } from "./members";
import type { GradeDoc } from "./grades";
import type { Env } from "./auth";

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
  const testPath = `${root}/tests/${testId}`;
  const found = await firestore(env, "batchGet", {
    documents: [attemptPath, testPath],
    mask: {
      fieldPaths: [
        "attemptId",
        "windowId",
        "testId",
        "studentId",
        "startedAt",
        "status",
        "groupId",
      ],
    },
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await found.json()) as { found?: GradeDoc }[];
  const test = rows.find((row) => row.found?.name === testPath)?.found;
  if (test?.fields.status?.stringValue !== "published")
    return fail("Test topilmadi", 404);
  const attempt = rows.find((row) => row.found?.name === attemptPath)?.found
    ?.fields;
  if (!attempt || !matchesAttempt(request, attempt)) return staleAttempt();
  if (!matchesWindow(request, attempt)) return windowChanged();
  if (attempt.status.stringValue !== "active") return fail("Faol urinish yo'q");

  const startedAt = attempt.startedAt.timestampValue!;
  const attemptId = attemptIdOf(attempt);
  const flagId = attemptId.startsWith("legacy-")
    ? Date.parse(startedAt)
    : attemptId;
  const saved = await studentCommit(env, test, uid, [
    {
      update: {
        name: `${root}/attemptFlags/${testId}_${uid}_${flagId}`,
        fields: {
          attemptId: { stringValue: attemptId },
          testId: { stringValue: testId },
          studentId: { stringValue: uid },
          startedAt: { stringValue: startedAt },
        },
      },
      updateMask: {
        fieldPaths: ["testId", "studentId", "startedAt", "attemptId"],
      },
      updateTransforms: [
        { fieldPath: "leaves", increment: { integerValue: "1" } },
      ],
    },
  ]);
  if (saved.status === 404) return fail("Test topilmadi", 404);
  if (!saved.ok) return fail("Saqlanmadi", 500);
  return Response.json({ ok: true });
}
