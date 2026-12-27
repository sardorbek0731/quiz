import { effectiveTest } from "./releaseRounds";
import { attemptIdOf, matchesAttempt, staleAttempt } from "./attemptId";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import { attemptDeadline, nextGradeAt } from "./timing";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

export async function addTime(
  request: Request,
  env: Env & ServiceEnv,
  teacherId: string,
) {
  const params = new URL(request.url).searchParams;
  const testId = params.get("testId") ?? "";
  const studentId = params.get("studentId") ?? "";
  if (
    !/^[0-9a-f-]{36}$/.test(testId) ||
    !/^[A-Za-z0-9]{1,128}$/.test(studentId)
  ) {
    return fail("Urinish topilmadi", 404);
  }

  const body = (await request.json().catch(() => null)) as {
    minutes?: unknown;
  } | null;
  const minutes = Number(body?.minutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) {
    return fail("1 dan 180 gacha daqiqa kiriting");
  }

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const attemptName = `${root}/attempts/${testId}_${studentId}`;
  const testName = `${root}/tests/${testId}`;
  const found = await firestore(env, "batchGet", {
    documents: [attemptName, testName],
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await found.json()) as {
    found?: {
      name: string;
      updateTime: string;
      fields: Record<
        string,
        { stringValue?: string; timestampValue?: string; integerValue?: string }
      >;
    };
  }[];
  const attempt = rows.find((row) => row.found?.name === attemptName)?.found;
  const test = effectiveTest(
    rows.find((row) => row.found?.name === testName)?.found,
  )?.fields;
  if (
    test?.teacherId.stringValue !== teacherId ||
    test.status.stringValue !== "published"
  ) {
    return fail("Faol test topilmadi", 404);
  }
  if (!attempt) return staleAttempt();
  if (attempt.fields.teacherId.stringValue !== teacherId)
    return fail("Urinish topilmadi", 404);
  if (!matchesAttempt(request, attempt.fields)) return staleAttempt();
  if (attempt.fields.status.stringValue !== "active")
    return fail("Urinish yakunlangan");

  const current = attemptDeadline(test, attempt.fields);
  const field =
    attempt.fields.timingMode?.stringValue === "fixed"
      ? "extraUntil"
      : "deadline";
  const deadline = new Date(
    Math.max(current, Date.now()) + minutes * 60_000,
  ).toISOString();

  const changes = { [field]: { timestampValue: deadline } };
  const saved = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name: attempt.name,
          fields: {
            ...changes,
            nextGradeAt: nextGradeAt(test, { ...attempt.fields, ...changes }),
          },
        },
        updateMask: { fieldPaths: [field, "nextGradeAt"] },
        currentDocument: { updateTime: attempt.updateTime },
      },
      {
        update: {
          name: `${root}/auditLog/${crypto.randomUUID()}`,
          fields: {
            action: { stringValue: "addTime" },
            attemptId: { stringValue: attemptIdOf(attempt.fields) },
            minutes: { integerValue: String(minutes) },
            teacherId: { stringValue: teacherId },
            testId: { stringValue: testId },
            studentId: { stringValue: studentId },
            at: { timestampValue: new Date().toISOString() },
          },
        },
      },
    ],
  });
  if (!saved.ok) return fail("Vaqt qo'shilmadi, qayta urinib ko'ring", 500);
  return Response.json({ ok: true });
}
