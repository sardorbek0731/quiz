import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";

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
  const found = await firestore(env, "batchGet", {
    documents: [`${root}/attempts/${testId}_${studentId}`],
  });
  if (!found.ok) throw new Error("Firestore o'qilmadi");
  const [row] = (await found.json()) as {
    found?: {
      name: string;
      updateTime: string;
      fields: Record<string, { stringValue?: string; timestampValue?: string }>;
    };
  }[];
  const attempt = row.found;
  if (attempt?.fields.teacherId.stringValue !== teacherId)
    return fail("Urinish topilmadi", 404);
  if (attempt.fields.status.stringValue !== "active")
    return fail("Urinish yakunlangan");

  const current = Date.parse(attempt.fields.deadline.timestampValue!);
  const deadline = new Date(
    Math.max(current, Date.now()) + minutes * 60_000,
  ).toISOString();

  const saved = await firestore(env, "commit", {
    writes: [
      {
        update: {
          name: attempt.name,
          fields: { deadline: { timestampValue: deadline } },
        },
        updateMask: { fieldPaths: ["deadline"] },
        currentDocument: { updateTime: attempt.updateTime },
      },
      {
        update: {
          name: `${root}/auditLog/${crypto.randomUUID()}`,
          fields: {
            action: { stringValue: "addTime" },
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
