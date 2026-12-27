import { attemptIdOf, matchesAttempt, staleAttempt } from "./attemptId";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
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
  const found = await firestore(env, "batchGet", {
    documents: [`${root}/attempts/${testId}_${uid}`],
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const [row] = (await found.json()) as {
    found?: {
      fields: Record<string, { stringValue?: string; timestampValue?: string }>;
    };
  }[];
  const attempt = row.found?.fields;
  if (!attempt || !matchesAttempt(request, attempt)) return staleAttempt();
  if (attempt.status.stringValue !== "active") return fail("Faol urinish yo'q");

  const startedAt = attempt.startedAt.timestampValue!;
  const attemptId = attemptIdOf(attempt);
  const flagId = attemptId.startsWith("legacy-")
    ? Date.parse(startedAt)
    : attemptId;
  const saved = await firestore(env, "commit", {
    writes: [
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
    ],
  });
  if (!saved.ok) return fail("Saqlanmadi", 500);
  return Response.json({ ok: true });
}
