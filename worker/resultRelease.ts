import { readAttemptId } from "./attemptId";
import type { ServiceEnv } from "./google";
import type { Env } from "./auth";
import { firestore } from "./groups";
import { answersClosed, attemptDeadline } from "./timing";
import {
  calculateScore,
  versionOf,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";

export type GradingDoc = Doc;
type Waiting = "close" | "attempts" | "manual" | "retry" | undefined;
// Eski qo'lda e'lon qilingan testning mavjud ballari 0-bosqichga tegishli.
// Yangi baholar 1-bosqichdan boshlanadi va yana tasdiq talab qiladi.
const round = (fields: Fields) =>
  Number(
    fields.resultsRound?.integerValue ??
      (fields.results?.stringValue === "manual" &&
      fields.resultsPublished?.booleanValue
        ? 1
        : 0),
  );
export const resultReleased = (test: Fields, attempt: Fields) =>
  round(attempt) < round(test);

// Joriy natija ochiqligini guruh ro‘yxati, arxiv va o‘quvchi uchun bir xil aniqlaymiz.
export function isReleased(
  test: Fields,
  attempt: Fields,
  now: number,
  allGraded: boolean,
) {
  const mode = test.results?.stringValue ?? "afterClose";
  if (mode === "instant") return true;
  if (mode === "manual") return resultReleased(test, attempt);
  if (mode !== "afterClose" && mode !== "afterAll") return false;
  return (
    resultReleased(test, attempt) ||
    (now >= Date.parse(test.closesAt.timestampValue!) &&
      (mode === "afterClose" || allGraded))
  );
}

export const nextResultsRound = (fields: Fields) => ({
  integerValue: String(round(fields) + 1),
});

function activeAttempts(testId: string, limit: number) {
  const equals = (fieldPath: string, stringValue: string) => ({
    fieldFilter: { field: { fieldPath }, op: "EQUAL", value: { stringValue } },
  });
  return {
    from: [{ collectionId: "attempts" }],
    where: {
      compositeFilter: {
        op: "AND",
        filters: [equals("testId", testId), equals("status", "active")],
      },
    },
    limit,
  };
}

// O'quvchilar sahifani hali ochmagan bo'lsa ham, tayyor ballar qayta yashirilmaydi.
export async function releasedBeforeReopening(
  env: Env & ServiceEnv,
  testId: string,
  test: Fields,
  transaction?: string,
  readTime?: string,
) {
  const mode = test.results?.stringValue ?? "afterClose";
  if (mode === "afterClose") return true;
  if (mode !== "afterAll") return false;
  const response = await firestore(env, "runQuery", {
    transaction,
    readTime,
    structuredQuery: activeAttempts(testId, 1),
  });
  if (!response.ok) throw new Error("Urinishlarni tekshirib bo'lmadi");
  const rows = (await response.json()) as { document?: Doc }[];
  return !rows.some((row) => row.document);
}

// Yakka va guruh bo'yicha baholashda bir xil javob kaliti va jadval tekshiriladi.
async function gradingData(
  env: Env & ServiceEnv,
  test: Doc,
  transaction?: string,
) {
  const keyName = test.name.replace(
    "/documents/tests/",
    "/documents/testKeys/",
  );
  const response = await firestore(env, "batchGet", {
    ...(transaction ? { transaction } : { newTransaction: { readWrite: {} } }),
    documents: [keyName, test.name],
  });
  if (!response.ok) throw new Error("Test kaliti o'qilmadi");
  const rows = (await response.json()) as {
    found?: Doc;
    transaction?: string;
  }[];
  const current = rows.find((row) => row.found?.name === test.name)?.found;
  const keys = rows.find((row) => row.found?.name === keyName)?.found?.fields
    .answers?.mapValue?.fields;
  return {
    transaction: transaction ?? rows[0]?.transaction,
    unchanged: current?.updateTime === test.updateTime,
    keys,
  };
}

export function gradeAttempt(
  attempt: Doc,
  keys: Fields,
  test: Fields,
  manualAt?: number,
) {
  const now = Date.now();
  if (
    test.status.stringValue !== "published" ||
    attempt.fields.status.stringValue !== "active"
  )
    return;
  const deadline = attemptDeadline(test, attempt.fields);
  if (
    !Number.isFinite(deadline) ||
    (manualAt === undefined
      ? !answersClosed(test, attempt.fields, now)
      : manualAt >= deadline)
  )
    return;
  const attemptId = readAttemptId(attempt.fields);
  const grade = calculateScore(attempt.fields, keys);
  if (!attemptId || !grade) return;
  const fields = {
    attemptId: { stringValue: attemptId },
    status: { stringValue: "submitted" },
    score: { integerValue: String(grade.score) },
    total: { integerValue: String(grade.total) },
    keyVersion: { integerValue: String(versionOf(test)) },
    deadline: { timestampValue: new Date(deadline).toISOString() },
    submittedAt: {
      timestampValue: new Date(manualAt ?? deadline).toISOString(),
    },
    gradedAt: { timestampValue: new Date(now).toISOString() },
    finishReason: {
      stringValue: manualAt === undefined ? "expired" : "manual",
    },
    resultsRound: { integerValue: String(round(test)) },
  };
  return {
    update: { name: attempt.name, fields },
    updateMask: { fieldPaths: [...Object.keys(fields), "nextGradeAt"] },
    currentDocument: { updateTime: attempt.updateTime },
  };
}

export async function saveGrade(
  env: Env & ServiceEnv,
  test: Doc,
  attempt: Doc,
  manualAt?: number,
) {
  const { transaction, unchanged, keys } = await gradingData(env, test);
  if (!transaction) return;
  let committed = false;
  try {
    if (!unchanged || !keys) return;
    const write = gradeAttempt(attempt, keys, test.fields, manualAt);
    if (!write) return;
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [write],
    });
    committed = saved.ok;
    if (committed) return write.update.fields;
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}

// Bir marta ochilgan natijalar keyingi kirish va qayta urinishlardan mustaqil.
export async function resultWait(
  env: Env & ServiceEnv,
  testId: string,
  test: Doc,
  attempt: Fields,
): Promise<Waiting> {
  const fields = test.fields;
  const mode = fields.results?.stringValue ?? "afterClose";
  const now = Date.now();
  if (isReleased(fields, attempt, now, false)) return;
  if (mode !== "afterClose" && mode !== "afterAll") return "manual";
  if (!(now >= Date.parse(fields.closesAt.timestampValue!))) return "close";
  // Server bir so'rovda ko'pi bilan 300 ta qolgan urinishni tekshiradi.
  try {
    for (let i = 0; i < 3; i++) {
      const state = await releaseNextBatch(env, testId, test);
      if (state === "released") return;
      if (state === "waiting") return "attempts";
      if (state === "retry") return "retry";
      if (state === "conflict") {
        // Boshqa o'quvchi ham xuddi shu paytda natijasini so'ragan bo'lishi mumkin.
        const latest = await firestore(env, "batchGet", {
          documents: [test.name],
        });
        if (!latest.ok) return "retry";
        const [row] = (await latest.json()) as { found?: Doc }[];
        const current = row.found?.fields;
        return current?.status.stringValue === "published" &&
          round(current) > round(attempt)
          ? undefined
          : "retry";
      }
    }
    return "attempts";
  } catch {
    // Javob saqlangan. Tekshiruvdagi uzilish natijani oshkor qilmasin.
    return "retry";
  }
}

// Faqat boshlangan, hali baholanmagan urinishlarni o'qiymiz.
// Yopilgan oynadan qolgan urinishlar ham o'sha baholash qoidasidan o'tadi.
const batchSize = 100;
async function releaseNextBatch(
  env: Env & ServiceEnv,
  testId: string,
  test: Doc,
) {
  const response = await firestore(env, "runQuery", {
    newTransaction: { readWrite: {} },
    structuredQuery: activeAttempts(testId, batchSize + 1),
  });
  if (!response.ok) return "retry";
  const rows = (await response.json()) as {
    document?: Doc;
    transaction?: string;
  }[];
  const transaction = rows[0]?.transaction;
  if (!transaction) return "retry";
  const pending = rows.flatMap((row) => (row.document ? [row.document] : []));
  let committed = false;
  try {
    const now = Date.now();
    const expired = pending.filter((doc) =>
      answersClosed(test.fields, doc.fields, now),
    );
    const waiting = expired.length !== pending.length;
    if (waiting && !expired.length) return "waiting";
    const writes: unknown[] = [];
    if (expired.length) {
      const { unchanged, keys } = await gradingData(env, test, transaction);
      if (!unchanged) return "conflict";
      if (!keys) return "retry";
      for (const doc of expired.slice(0, batchSize)) {
        const write = gradeAttempt(doc, keys, test.fields);
        if (!write) return "retry";
        writes.push(write);
      }
    }
    const complete = !waiting && pending.length <= batchSize;
    if (complete) {
      writes.push({
        update: {
          name: test.name,
          fields: { resultsRound: nextResultsRound(test.fields) },
        },
        updateMask: { fieldPaths: ["resultsRound"] },
        currentDocument: { updateTime: test.updateTime },
      });
    }
    const saved = await firestore(env, "commit", { transaction, writes });
    committed = saved.ok;
    if (!committed) return "conflict";
    if (waiting) return "waiting";
    return complete ? "released" : "more";
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}
