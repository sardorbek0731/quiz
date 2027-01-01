import { isCurrentAttempt, readAttemptId } from "./attemptId";
import type { ServiceEnv } from "./google";
import { checkAccess, type Env } from "./auth";
import { orderedDocuments, firestore, firestoreRows } from "./groups";
import { allGradesReady } from "./gradeReadiness";
import { evaluateAnswers, gradingKey, type GradingKey } from "./evaluation";
import { attemptDeadline, gradingDue } from "./timing";
import {
  round,
  resultReleased,
  releaseStats,
  effectiveTest,
  firstWriteTime,
  testWrites,
} from "./releaseRounds";
import {
  currentGrade,
  validGrade,
  versionOf,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";

export type GradingDoc = Doc;
export type Waiting = "close" | "attempts" | "manual" | "retry" | undefined;

// Faqat e’lon qilinmagani tekshirilgan urinish uchun.
export function pendingRelease(test: Fields, now: number) {
  const mode = test.results?.stringValue ?? "afterClose";
  if (mode !== "afterClose" && mode !== "afterAll") return "manual";
  return now >= Date.parse(test.closesAt.timestampValue!)
    ? "attempts"
    : "close";
}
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
  const cancelled = test.status?.stringValue === "cancelled";
  const at = cancelled
    ? Date.parse(test.cancelledAt?.timestampValue ?? "")
    : now;
  return (
    resultReleased(test, attempt) ||
    (at >= Date.parse(test.closesAt.timestampValue!) &&
      (mode === "afterClose" || (!cancelled && allGraded)))
  );
}

function attemptsQuery(testId: string, limit: number, pendingRound?: number) {
  const equals = (fieldPath: string, value: Fields[string]) => ({
    fieldFilter: { field: { fieldPath }, op: "EQUAL", value },
  });
  const filters = [
    equals("testId", { stringValue: testId }),
    equals("status", {
      stringValue: pendingRound === undefined ? "active" : "submitted",
    }),
  ];
  // Birinchi davrga raqamsiz eski baholar ham kiradi.
  if (pendingRound)
    filters.push(
      equals("resultsRound", { integerValue: String(pendingRound) }),
    );
  return {
    from: [{ collectionId: "attempts" }],
    where: { compositeFilter: { op: "AND", filters } },
    limit,
  };
}

async function hasAttempt(
  env: Env & ServiceEnv,
  testId: string,
  snapshot: { transaction?: string; readTime?: string },
  pendingRound?: number,
) {
  const response = await firestore(env, "runQuery", {
    ...snapshot,
    structuredQuery: {
      ...attemptsQuery(testId, 1, pendingRound),
      select: { fields: [{ fieldPath: "status" }] },
    },
  });
  const rows = await firestoreRows<{ document?: Doc }>(response);
  return rows.some((row) => row.document);
}

// Faol urinish bor paytda tarix uchun barcha baholarni tekshirish shart emas.
export async function readyAt(
  env: Env & ServiceEnv,
  testId: string,
  test: Fields,
  readTime: string,
) {
  const snapshot = { readTime };
  if (await hasAttempt(env, testId, snapshot)) return false;
  return allGradesReady(env, testId, test, snapshot);
}

// Faqat ko‘rilgan natijalarni emas, ochilish sharti bajarilgan butun davrni
// saqlaymiz. Yangi urinish yoki baho bo‘lmasa, yana raqam bermaymiz.
export const retryRelease =
  "Natijalarni tekshirib bo‘lmadi. Qayta urinib ko‘ring.";
export async function preserveRound(
  env: Env & ServiceEnv,
  testId: string,
  test: Fields,
  transaction: string,
  include?: (sheet: Fields) => void,
): Promise<boolean | "retry"> {
  const mode = test.results?.stringValue ?? "afterClose";
  if (mode !== "afterClose" && mode !== "afterAll") return false;
  try {
    // afterClose da faol urinishlardan biri jadval saqlanguncha baholanishi
    // mumkin. Keyin baholanganlar yangi davr raqamini oladi.
    if (await hasAttempt(env, testId, { transaction }))
      return mode === "afterClose";
    if (!(await hasAttempt(env, testId, { transaction }, round(test))))
      return false;
    return (
      mode === "afterClose" ||
      (await allGradesReady(
        env,
        testId,
        test,
        { transaction },
        undefined,
        include,
      ))
    );
  } catch {
    // Tekshiruv uzilganda oldingi davr yopiq deb taxmin qilmaymiz.
    return "retry";
  }
}

// Yakka va guruh bo'yicha baholashda bir xil javob kaliti va jadval tekshiriladi.
async function gradingData(
  env: Env & ServiceEnv,
  test: Doc,
  context: { transaction: string } | { member: string },
) {
  const keyName = test.name.replace(
    "/documents/tests/",
    "/documents/testKeys/",
  );
  const contentName = test.name.replace(
    "/documents/tests/",
    "/documents/testContent/",
  );
  const documents = [keyName, contentName, test.name];
  const session = "member" in context ? env.attemptSession : undefined;
  if ("member" in context) documents.push(context.member);
  if (session) documents.push(session.path);
  const response = await firestore(env, "batchGet", {
    ...("transaction" in context
      ? context
      : { newTransaction: { readWrite: {} } }),
    documents,
  });
  if (!response.ok) throw new Error("Test kaliti o'qilmadi");
  const rows = (await response.json().catch(() => null)) as
    | {
        found?: Doc;
        transaction?: string;
      }[]
    | null;
  // A partial stream is not evidence that a grading key is missing.
  const checked = rows && orderedDocuments(documents, rows);
  return {
    transaction:
      "transaction" in context ? context.transaction : rows?.[0]?.transaction,
    profile: session && checked?.[4].found,
    membershipId:
      "member" in context
        ? checked?.[3].found?.fields.membershipId?.stringValue
        : undefined,
    unchanged:
      !!checked &&
      checked[2].found?.updateTime === test.updateTime &&
      (!("member" in context) ||
        checked[3].found?.fields.status?.stringValue === "approved"),
    keys: checked
      ? gradingKey(
          test.fields,
          checked[0].found?.fields,
          checked[1].found?.fields,
        )
      : undefined,
  };
}

export function gradeAttempt(
  attempt: Doc,
  keys: GradingKey,
  testDoc: Doc,
  manualAt?: number,
) {
  const test = testDoc.fields;
  const now = Date.now();
  if (
    test.status?.stringValue !== "published" ||
    attempt.fields.status?.stringValue !== "active" ||
    !isCurrentAttempt(attempt, testDoc)
  )
    return;
  const deadline = attemptDeadline(test, attempt.fields);
  if (
    !Number.isFinite(deadline) ||
    (manualAt === undefined
      ? !gradingDue(test, attempt.fields, now)
      : manualAt >= deadline)
  )
    return;
  const attemptId = readAttemptId(attempt.fields);
  const grade = evaluateAnswers(attempt.fields, keys);
  if (!attemptId || !grade) return;
  const fields = {
    attemptId: { stringValue: attemptId },
    status: { stringValue: "submitted" },
    score: { integerValue: String(grade.score) },
    total: { integerValue: String(grade.total) },
    keyVersion: { integerValue: String(versionOf(test)) },
    initialKeyVersion: { integerValue: String(versionOf(test)) },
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
  if (!validGrade(test, fields)) return;
  return {
    update: { name: attempt.name, fields },
    updateMask: {
      fieldPaths: [
        ...Object.keys(fields),
        "nextGradeAt",
        ...(attempt.fields.needsGradeReview ? ["needsGradeReview"] : []),
        ...(attempt.fields.gradeRetry ? ["gradeRetry"] : []),
      ],
    },
    currentDocument: { updateTime: attempt.updateTime },
  };
}

// Tekshiruv belgisi javoblarni va urinish muddatini o‘zgartirmaydi.
// Muvaffaqiyatli baho yozilganda belgi ham o‘sha tranzaksiyada o‘chadi.
const retryMinutes = [1, 5, 15, 60];
export function markGradeReview(attempt: Doc, now?: number) {
  const retry = Number(attempt.fields.gradeRetry?.integerValue ?? 0);
  const step = Object.hasOwn(retryMinutes, retry) ? retry : 0;
  const fields = {
    needsGradeReview: { booleanValue: true },
    ...(now !== undefined && {
      gradeRetry: {
        integerValue: String(Math.min(step + 1, retryMinutes.length - 1)),
      },
      nextGradeAt: {
        timestampValue: new Date(
          now + retryMinutes[step] * 60_000,
        ).toISOString(),
      },
    }),
  };
  return {
    update: { name: attempt.name, fields },
    updateMask: { fieldPaths: Object.keys(fields) },
    currentDocument: { updateTime: attempt.updateTime },
  };
}

export async function saveGrade(
  env: Env & ServiceEnv,
  test: Doc,
  attempt: Doc,
  member: string,
  manualAt?: number,
) {
  const { transaction, unchanged, keys, profile, membershipId } =
    await gradingData(env, test, {
      member,
    });
  if (!transaction) return;
  let committed = false;
  try {
    checkAccess(env.attemptSession, profile);
    if (
      !unchanged ||
      (manualAt !== undefined &&
        membershipId !== attempt.fields.membershipId?.stringValue)
    )
      return;
    const write = keys && gradeAttempt(attempt, keys, test, manualAt);
    if (!write && attempt.fields.needsGradeReview?.booleanValue)
      return "review";
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [write ?? markGradeReview(attempt)],
    });
    committed = saved.ok;
    if (!committed) return;
    if (!write) return "review";
    return {
      fields: write.update.fields,
      updateTime: await firstWriteTime(saved),
    };
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}

type Selected = Pick<Doc, "name" | "fields">;
function sameSubmission(
  selected: Selected,
  rows: { found?: Doc }[],
  test: Doc,
) {
  const doc = rows.find((row) => row.found?.name === selected.name)?.found;
  return doc?.fields.status?.stringValue === "submitted" &&
    isCurrentAttempt(doc, test) &&
    readAttemptId(doc.fields) === readAttemptId(selected.fields)
    ? doc.fields
    : undefined;
}

// Bir marta ochilgan natijalar keyingi kirish va qayta urinishlardan mustaqil.
export async function resultWait(
  env: Env & ServiceEnv,
  testId: string,
  test: Doc,
  selected: Selected,
  now: number,
  allowGrading = true,
): Promise<Waiting> {
  const fields = test.fields;
  const attempt = selected.fields;
  if (fields.status?.stringValue === "cancelled") return "retry";
  if (isReleased(fields, attempt, now, false)) return;
  const wait = pendingRelease(fields, now);
  if (wait !== "attempts") return wait;
  // Server bir so'rovda ko'pi bilan 300 ta qolgan urinishni tekshiradi.
  try {
    for (let i = 0; i < 3; i++) {
      const state = await releaseNextBatch(
        env,
        testId,
        test,
        selected,
        allowGrading,
      );
      if (state === "released") return;
      if (state === "waiting") return "attempts";
      if (state === "retry") return "retry";
      if (state === "conflict") {
        // Boshqa o'quvchi ham xuddi shu paytda natijasini so'ragan bo'lishi mumkin.
        const latest = await firestore(env, "batchGet", {
          documents: [test.name, selected.name],
        });
        if (!latest.ok) return "retry";
        const rows = await firestoreRows<{ found?: Doc }>(latest);
        const current = effectiveTest(
          rows.find((row) => row.found?.name === test.name)?.found,
        )?.fields;
        const sheet = sameSubmission(selected, rows, test);
        if (
          !sheet ||
          current?.status.stringValue !== "published" ||
          current.gradeSet?.stringValue !== fields.gradeSet?.stringValue ||
          !validGrade(current, attempt) ||
          !resultReleased(current, sheet)
        )
          return "retry";
        const latestGrade = currentGrade(current, sheet);
        return validGrade(current, latestGrade) &&
          latestGrade.score.integerValue === attempt.score.integerValue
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

// So‘rov natijasida hali yo‘q urinishni ham kuzatamiz. Yangi urinish
// boshlanishi attemptChanges ni o‘zgartirib, eski e’lonni bekor qiladi.
const batchSize = 100;
async function releaseNextBatch(
  env: Env & ServiceEnv,
  testId: string,
  test: Doc,
  selected: Selected,
  allowGrading: boolean,
) {
  const gate = test.name.replace(
    "/documents/tests/",
    "/documents/attemptChanges/",
  );
  const response = await firestore(env, "batchGet", {
    newTransaction: { readWrite: {} },
    documents: [test.name, gate, selected.name],
    mask: {
      fieldPaths: [
        "status",
        "revision",
        "attemptId",
        "startedAt",
        "testId",
        "studentId",
        "teacherId",
      ],
    },
  });
  if (!response.ok) return "retry";
  const rows = (await response.json()) as {
    found?: Doc;
    missing?: string;
    transaction?: string;
  }[];
  const transaction = rows[0]?.transaction;
  if (!transaction) return "retry";
  let committed = false;
  try {
    if (!orderedDocuments([test.name, gate, selected.name], rows))
      return "retry";
    const current = rows.find((r) => r.found?.name === test.name)?.found;
    if (
      current?.updateTime !== test.updateTime ||
      current.fields.status?.stringValue !== "published"
    )
      return "conflict";
    if (!rows.some((r) => r.found?.name === gate || r.missing === gate))
      return "retry";
    if (!sameSubmission(selected, rows, test)) return "retry";
    // Tarix va hisobotga bitta faol urinishning holati kifoya.
    let pending: Doc[] = [];
    if (!allowGrading) {
      if (await hasAttempt(env, testId, { transaction })) return "waiting";
    } else {
      const active = await firestore(env, "runQuery", {
        transaction,
        structuredQuery: attemptsQuery(testId, batchSize + 1),
      });
      const attempts = await firestoreRows<{ document?: Doc }>(active);
      pending = attempts.flatMap((r) => r.document ?? []);
    }
    const now = Date.now();
    const expired = pending.filter((doc) =>
      gradingDue(test.fields, doc.fields, now),
    );
    const waiting = expired.length !== pending.length;
    if (waiting && !expired.length) return "waiting";
    const writes: unknown[] = [];
    const finishing = new Set<string>();
    const stats = releaseStats(test.fields);
    if (expired.length) {
      const { unchanged, keys } = await gradingData(env, test, { transaction });
      if (!unchanged) return "conflict";
      if (!keys) return "retry";
      for (const doc of expired.slice(0, batchSize)) {
        const write = gradeAttempt(doc, keys, test);
        if (!write) {
          if (!doc.fields.needsGradeReview?.booleanValue)
            writes.push(markGradeReview(doc));
          continue;
        }
        finishing.add(doc.name);
        stats.include(write.update.fields);
        writes.push(write);
      }
    }
    // Faqat yoziladigan baholarni tugallangan deb sanaymiz.
    const complete = !waiting && finishing.size === pending.length;
    const ready =
      complete &&
      (await allGradesReady(
        env,
        testId,
        test.fields,
        { transaction },
        finishing,
        stats.include,
      ));
    if (ready) {
      writes.push(
        ...testWrites(test, {}, { cause: "afterAll", stats: stats.data }),
      );
    }
    if (!writes.length) return "retry";
    const saved = await firestore(env, "commit", { transaction, writes });
    committed = saved.ok;
    if (!committed) return "conflict";
    if (waiting) return "waiting";
    if (!complete) return pending.length > batchSize ? "more" : "retry";
    return ready ? "released" : "retry";
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}
