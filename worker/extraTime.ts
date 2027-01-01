import { effectiveTest } from "./releaseRounds";
import {
  attemptIdOf,
  isCurrentAttempt,
  matchesAttempt,
  staleAttempt,
} from "./attemptId";
import type { ServiceEnv } from "./google";
import { orderedDocuments, firestore, scheduleChange } from "./groups";
import { readUsageDocs } from "./questionUsage";
import type { Env } from "./auth";
import { attemptDeadline, nextGradeAt, stoppedEarly } from "./timing";
import type { GradeDoc, GradeFields } from "./grades";

const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });
const staleTime = () =>
  fail("Vaqt o‘zgargan. Natijalarni yangilab tekshiring.", 412);
export const timeRevision = (fields: GradeFields) =>
  fields.timeRevision ? Number(fields.timeRevision.integerValue) : 0;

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
    timeRevision?: unknown;
  } | null;
  const minutes = body?.minutes;
  if (
    typeof minutes !== "number" ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > 180
  ) {
    return fail("1 dan 180 gacha daqiqa kiriting");
  }

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const attemptName = `${root}/attempts/${testId}_${studentId}`;
  const testName = `${root}/tests/${testId}`;
  const found = await firestore(env, "batchGet", {
    documents: [attemptName, testName],
    newTransaction: { readWrite: {} },
  });
  if (!found.ok) return fail("Vaqtni tekshirib bo‘lmadi.", 503);
  const rows = (await found.json().catch(() => null)) as {
    found?: GradeDoc;
    transaction?: string;
  }[];
  const transaction = rows?.[0]?.transaction;
  if (!transaction) return fail("Vaqtni tekshirib bo‘lmadi.", 503);
  let committed = false;
  try {
    if (!orderedDocuments([attemptName, testName], rows))
      return fail("Vaqtni tekshirib bo‘lmadi.", 503);
    const attempt = rows.find((row) => row.found?.name === attemptName)?.found;
    const testDoc = effectiveTest(
      rows.find((row) => row.found?.name === testName)?.found,
    );
    const test = testDoc?.fields;
    if (
      !testDoc ||
      test?.teacherId?.stringValue !== teacherId ||
      test.status?.stringValue !== "published" ||
      test.archive
    ) {
      return fail("Faol test topilmadi", 404);
    }
    if (!attempt) return staleAttempt();
    if (
      attempt.fields.teacherId?.stringValue !== teacherId ||
      !isCurrentAttempt(attempt, testDoc)
    )
      return fail("Urinish topilmadi", 404);
    if (!matchesAttempt(request, attempt.fields)) return staleAttempt();
    const revision = body?.timeRevision;
    if (
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      revision >= Number.MAX_SAFE_INTEGER
    )
      return staleTime();
    const attemptId = attemptIdOf(attempt.fields);
    const auditName = `${root}/auditLog/addTime_${attemptId}_${revision}`;
    const success = () => Response.json({ ok: true });
    // Muddat va audit birga yoziladi. Tasdiq yo‘qolganda yoki parallel
    // so‘rov yutganda ayni amalni qayta bajarmasdan tekshiramiz.
    async function receipt() {
      const response = await firestore(env, "batchGet", {
        documents: [auditName],
      }).catch(() => null);
      if (!response?.ok)
        return fail("Vaqt qo‘shilganini tekshirib bo‘lmadi.", 503);
      const [row] = (await response.json()) as { found?: GradeDoc }[];
      const saved = row?.found?.fields;
      if (!saved) return;
      return saved.action?.stringValue === "addTime" &&
        saved.attemptId?.stringValue === attemptId &&
        saved.studentId?.stringValue === studentId &&
        saved.testId?.stringValue === testId &&
        saved.teacherId?.stringValue === teacherId &&
        saved.minutes?.integerValue === String(minutes)
        ? success()
        : staleTime();
    }
    const latest = timeRevision(attempt.fields);
    if (revision !== latest)
      return revision < latest
        ? ((await receipt()) ?? staleTime())
        : staleTime();
    if (attempt.fields.status.stringValue !== "active")
      return fail("Urinish yakunlangan");

    // Yopilgan urinishga qo‘shimcha vaqt berilsa, ro‘yxatda yana
    // “Davom ettirish” chiqadi. Chiqarilgan a’zoni qayta yaratmaymiz.
    const member = `groups/${test.groupId.stringValue}/members/${studentId}`;
    const members = await readUsageDocs(
      env,
      [member],
      ["status", "membershipId"],
      {
        transaction,
      },
    ).catch(() => null);
    if (!members) return fail("A’zolikni tekshirib bo‘lmadi.", 503);
    if (members.get(member)?.status?.stringValue !== "approved")
      return fail("O‘quvchi guruh a’zosi emas. Hisobotni yangilang.", 409);

    if (
      members.get(member)?.membershipId?.stringValue !==
      attempt.fields.membershipId?.stringValue
    )
      return fail("Oldingi a’zolikdagi urinishga vaqt qo‘shib bo‘lmaydi.", 412);
    const current = attemptDeadline(test, attempt.fields);
    const field =
      attempt.fields.timingMode?.stringValue === "fixed"
        ? "extraUntil"
        : "deadline";
    const deadline = new Date(
      Math.max(current, Date.now()) + minutes * 60_000,
    ).toISOString();

    const changes: GradeFields = {
      [field]: { timestampValue: deadline },
      timeRevision: { integerValue: String(revision + 1) },
    };
    if (field === "extraUntil" && stoppedEarly(test, attempt.fields))
      changes.extraAfterStop = { booleanValue: true };
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [
        {
          update: {
            name: attempt.name,
            fields: {
              ...changes,
              nextGradeAt: nextGradeAt(test, { ...attempt.fields, ...changes }),
            },
          },
          updateMask: { fieldPaths: [...Object.keys(changes), "nextGradeAt"] },
          currentDocument: { updateTime: attempt.updateTime },
        },
        scheduleChange(`${root}/${member}`),
        {
          update: {
            name: auditName,
            fields: {
              action: { stringValue: "addTime" },
              attemptId: { stringValue: attemptId },
              minutes: { integerValue: String(minutes) },
              teacherId: { stringValue: teacherId },
              testId: { stringValue: testId },
              studentId: { stringValue: studentId },
              at: { timestampValue: new Date(Date.now()).toISOString() },
            },
          },
          currentDocument: { exists: false },
        },
      ],
    }).catch(() => null);
    if (saved?.ok) {
      committed = true;
      return success();
    }
    return (
      (await receipt()) ??
      fail("Vaqt qo‘shilganini tasdiqlab bo‘lmadi. Natijalarni yangilang.", 503)
    );
  } finally {
    if (!committed)
      await firestore(env, "rollback", { transaction }).catch(() => null);
  }
}
