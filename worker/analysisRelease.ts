import { effectiveTest, testWrites, releaseStats } from "./releaseRounds";
import { readGroupKey, type GroupKeyReview } from "./gradeReadiness";
import { verifiedAnswers, type GradingKey } from "./evaluation";
import { optionError } from "./questions";
import { regradeBlock } from "./regradeGuard";
import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { orderedDocuments, firestore, type ReadScope } from "./groups";
import { isId } from "./draft";
import {
  isArchivedAttempt,
  isCurrentAttempt,
  readAttemptId,
} from "./attemptId";
import {
  currentGrade,
  validGrade,
  versionOf,
  type GradeDoc as Doc,
} from "./grades";
import { reviewRevision, testDocuments } from "./manualResults";
import { isReleased } from "./resultRelease";
import { permissionState } from "./permissions";
import { analysisLocked, analysisModeOf } from "./analysisPolicy";
import { questionConflicts } from "./questionConflicts";
import {
  questionsOf,
  questionText,
  readUsageDocs,
  savedQuestions,
  usageChange,
  usageGate,
} from "./questionUsage";

const fail = (error: string, status = 409) =>
  Response.json({ error }, { status });
const stale =
  "Test, urinishlar yoki ruxsatlar o‘zgardi. Natijalarni yangilab tekshiring.";
const keyUnavailable =
  "Javob kalitini tekshirib bo‘lmadi. Natijalarni yangilang.";
type Database = Env & ServiceEnv;
const publicArchive = (doc: Doc) =>
  doc.fields.releasedAtArchive?.booleanValue === true;

// Faqat ochish tasdiqlanganda javoblarni kichik qismlarda o‘qiymiz.
// Hisobotdagi baho va javoblar bir tranzaksiyaga tegishli.
async function verifySheets(
  env: Database,
  test: Doc,
  sheets: Doc[],
  key: GradingKey,
  transaction: string,
) {
  const root = test.name.slice(0, test.name.lastIndexOf("/tests/") + 1);
  for (let start = 0; start < sheets.length; start += 25) {
    const batch = sheets.slice(start, start + 25);
    const paths = batch.map((doc) => doc.name.slice(root.length));
    const answers = await readUsageDocs(
      env,
      paths,
      ["order", "answers", "answerRevisions"],
      { transaction },
    );
    for (const [i, doc] of batch.entries()) {
      const sheet = currentGrade(test.fields, doc.fields);
      const details = answers.get(paths[i]);
      if (
        !details ||
        !verifiedAnswers(test.fields, key, { ...sheet, ...details })
      )
        return false;
    }
  }
  return true;
}

export async function analysisReview(
  env: Database,
  test: Doc,
  attempts: Doc[],
  archives: Doc[],
  slots: Doc[],
  regradeReason: string | undefined,
  key: GroupKeyReview | null,
  scope: ReadScope,
) {
  const fields = test.fields;
  const mode = analysisModeOf(fields);
  const openedAt = fields.analysisOpenedAt?.timestampValue;
  const now = "readTime" in scope ? Date.parse(scope.readTime) : Date.now();
  const testId = test.name.split("/").pop()!;
  const released = archives.filter(publicArchive);
  function blocked() {
    if (fields.archive) return "Avval testni arxivdan qaytaring.";
    if (fields.status?.stringValue !== "published") return "Test faol emas.";
    if (analysisLocked(fields)) return "Tahlil allaqachon ochilgan.";
    if (mode === "closed") return "Test uchun javoblar tahlili yopiq.";
    if (!(Date.parse(fields.closesAt?.timestampValue ?? "") <= now))
      return "Testga kirish yopilishini kuting.";
    if (regradeReason) return regradeReason;
    if (!key) return keyUnavailable;
    if (
      !key.ready ||
      !fields.keyVersion ||
      !key.key?.fields.keyVersion ||
      !key.content
    )
      return "Javob kaliti savollarga yoki baholar versiyasiga mos emas.";
    const grades = attempts.map((doc) => currentGrade(fields, doc.fields));
    if (grades.some((f) => f.status?.stringValue === "active"))
      return "Barcha urinishlar yakunlanishini kuting.";
    if (
      grades.some(
        (f, i) =>
          !isCurrentAttempt(attempts[i], test) || !validGrade(fields, f),
      )
    )
      return "Baholanmagan urinishlar bor.";
    const byStudent = new Map(grades.map((f) => [f.studentId?.stringValue, f]));
    for (const { fields: slot } of slots) {
      const uid = slot.studentId?.stringValue;
      if (
        !uid ||
        permissionState(slot, testId, uid, byStudent.get(uid), now).status
          .stringValue === "available"
      )
        return "Ishlatilmagan ruxsatlar bor. Ularning muddati tugashini kuting yoki bekor qiling.";
    }
    if (!grades.length) return "Yakunlangan urinishlar yo‘q.";
    if (!grades.some((f) => isReleased(fields, f, now, true)))
      return "Avval natijalarni e’lon qiling.";
    if (
      released.some(
        (doc) =>
          !isArchivedAttempt(doc, test) ||
          !doc.name.endsWith("/attemptHistory/" + readAttemptId(doc.fields)) ||
          !byStudent.has(doc.fields.studentId.stringValue) ||
          !validGrade(fields, currentGrade(fields, doc.fields)),
      )
    )
      return "E’lon qilingan eski urinishni tekshirish kerak.";
    return null;
  }
  let reason = blocked();
  let conflicts: Awaited<ReturnType<typeof questionConflicts>> = [];
  const { questions, content, key: keyDoc } = key ?? {};
  if (!reason && questions && content && keyDoc) {
    try {
      const saved = await savedQuestions(questionsOf(fields), content.fields);
      if (
        [...questions.values()].some(
          (q) => !questionText(q.text) || optionError([...q.options.values()]),
        )
      )
        reason = "Savol matni yoki variantlarini tekshirish kerak.";
      else conflicts = await questionConflicts(env, test, scope, now, saved);
    } catch {
      // Boshqa test tekshirilmasa ham o‘qituvchi ballarni ko‘ra oladi.
      reason =
        "Savollar nusxasi yoki takrorlangan savollarni tekshirib bo‘lmadi. Natijalarni yangilang.";
    }
  }
  if (conflicts.length)
    reason =
      "Ayrim savollar boshqa nazorat testlarida ishlatilmoqda. Ular yakunlangach natijalarni yangilang.";
  return {
    conflicts,
    mode,
    openedAt,
    reason,
    revision:
      reason || !keyDoc || !content
        ? null
        : await reviewRevision(
            test,
            [keyDoc, content, ...attempts, ...released, ...slots],
            "openAnalysis",
          ),
  };
}

// O‘qituvchi ko‘rgan holatni bitta tranzaksiyada takroran tekshiramiz.
// Yangi urinish va yangi ruxsat avvalgi so‘rovga tushmagan bo‘lishi mumkin.
export async function openAnalysis(
  request: Request,
  env: Database,
  teacherId: string,
) {
  if (request.method !== "POST") return fail("So‘rov usuli noto‘g‘ri.", 405);
  const testId = new URL(request.url).searchParams.get("testId") ?? "";
  if (!isId(testId)) return fail("Test topilmadi.", 404);
  const body = (await request.json().catch(() => null)) as {
    revision?: unknown;
    mode?: unknown;
  } | null;
  if (!body || typeof body.revision !== "string" || !body.revision)
    return fail(stale);
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const paths = [
    "tests",
    "attemptChanges",
    "permissionChanges",
    "regradeJobs",
  ].map((collection) => root + "/" + collection + "/" + testId);
  paths.push(usageGate(root, teacherId));
  const response = await firestore(env, "batchGet", {
    documents: paths,
    newTransaction: { readWrite: {} },
  });
  if (!response.ok) return fail("Tahlilni tekshirib bo‘lmadi.", 503);
  const rows = (await response.json()) as {
    found?: Doc;
    transaction?: string;
  }[];
  const transaction = rows[0]?.transaction;
  if (!transaction) return fail("Tahlilni tekshirib bo‘lmadi.", 503);
  let committed = false;
  try {
    if (!orderedDocuments(paths, rows))
      return fail("Tahlilni tekshirib bo‘lmadi.", 503);
    const test = effectiveTest(
      rows.find((row) => row.found?.name === paths[0])?.found,
    );
    if (!test || test.fields.teacherId?.stringValue !== teacherId)
      return fail("Test topilmadi.", 404);
    if (test.fields.archive) return fail("Avval testni arxivdan qaytaring.");
    if (
      analysisModeOf(test.fields) === "closed" ||
      analysisModeOf(test.fields) !== body.mode ||
      analysisLocked(test.fields)
    )
      return fail(stale);
    const block = regradeBlock(rows, paths[3]);
    if (block) return fail(block.error, block.status);
    const key = await readGroupKey(env, testId, test.fields, {
      transaction,
    }).catch(() => null);
    if (!key) return fail(keyUnavailable, 503);
    const scope = { transaction };
    const documents = await Promise.all([
      testDocuments(env, testId, "attempts", scope),
      testDocuments(env, testId, "attemptHistory", scope),
      testDocuments(env, testId, "permissions", scope),
    ]).catch(() => null);
    if (!documents) return fail("Tahlilni tekshirib bo‘lmadi.", 503);
    const [attempts, archives, permissions] = documents;
    const review = await analysisReview(
      env,
      test,
      attempts,
      archives,
      permissions,
      undefined,
      key,
      scope,
    );
    if (review.reason) return fail(review.reason);
    if (body.revision !== review.revision) return fail(stale);
    if (!key.questions) return fail(keyUnavailable);
    const verified = await verifySheets(
      env,
      test,
      [...attempts, ...archives.filter(publicArchive)],
      key.questions,
      transaction,
    ).catch(() => null);
    if (verified === null)
      return fail("Javoblarni tekshirib bo‘lmadi. Qayta urinib ko‘ring.", 503);
    if (!verified)
      return fail("Javoblar va baholar mos emas. Urinishlarni tekshiring.");
    const at = { timestampValue: new Date(Date.now()).toISOString() };
    const teacher = { stringValue: teacherId };
    const fields = { analysisOpenedAt: at, analysisOpenedBy: teacher };
    // Tahlil ham barcha natijalar ochilganining birinchi tasdig‘i bo‘lishi mumkin.
    const confirm =
      test.fields.results?.stringValue === "afterAll" &&
      attempts.some(
        (doc) => !isReleased(test.fields, doc.fields, Date.now(), false),
      );
    const stats = releaseStats(test.fields);
    if (confirm) for (const doc of attempts) stats.include(doc.fields);
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [
        usageChange(root, teacherId),
        ...testWrites(
          test,
          fields,
          confirm ? { cause: "afterAll", stats: stats.data } : undefined,
        ),
        {
          update: {
            name: root + "/auditLog/analysis_" + testId,
            fields: {
              action: { stringValue: "openAnalysis" },
              teacherId: teacher,
              testId: { stringValue: testId },
              at,
              mode: { stringValue: review.mode },
              keyVersion: { integerValue: String(versionOf(test.fields)) },
            },
          },
          currentDocument: { exists: false },
        },
      ],
    });
    committed = saved.ok;
    if (!committed)
      return saved.status === 409 || saved.status === 400
        ? fail(stale)
        : fail("Tahlil ochilmadi. Natijalarni yangilang.", 503);
    return Response.json({ ok: true, openedAt: at.timestampValue });
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}
