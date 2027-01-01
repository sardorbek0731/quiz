import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import {
  orderedDocuments,
  firestore,
  firestoreRows,
  type ReadScope,
} from "./groups";
import { resultReleased, testWrites } from "./releaseRounds";
import { regradeBlock, regradePath } from "./regradeGuard";
import { answersClosed, attemptTimingFields } from "./timing";
import { isCurrentAttempt } from "./attemptId";
import { groupKeyReady } from "./gradeReadiness";
import {
  currentGrade,
  historyGradeFields,
  validGrade,
  type GradeDoc,
  type GradeFields,
} from "./grades";

export type ResultDoc = GradeDoc;

// Ro'yxat va e'lon uchun savollar tartibi yoki o'quvchi javoblarini yuklamaymiz.
const permissionFields = [
  "permissionId",
  "type",
  "studentId",
  "testId",
  "reason",
  "status",
  "grantedBy",
  "grantedAt",
  "expiresAt",
  "usedAt",
  "attemptId",
  "revokedAt",
  "revokedBy",
  "revokeReason",
];
const resultFields = {
  attempts: [
    "membershipId",
    "attemptId",
    "attemptNumber",
    "previousAttemptId",
    "testId",
    "studentId",
    "teacherId",
    "status",
    ...attemptTimingFields,
    "needsGradeReview",
    "score",
    "stagedGrade",
    "keyVersion",
    "total",
    "resultsRound",
    "gradedAt",
    "previousReleasedId",
    "correction",
  ],
  attemptHistory: historyGradeFields,
  permissions: permissionFields,
  permissionHistory: permissionFields,
  attemptFlags: ["studentId", "startedAt", "attemptId", "leaves", "exits"],
};

const testFilter = (testId: string) => ({
  fieldFilter: {
    field: { fieldPath: "testId" },
    op: "EQUAL",
    value: { stringValue: testId },
  },
});

export async function testDocuments(
  env: Env & ServiceEnv,
  testId: string,
  collectionId: keyof typeof resultFields,
  scope: ReadScope,
  page?: {
    field: "studentId" | "attemptId";
    ids: string[];
    releasedOnly?: boolean;
  },
): Promise<ResultDoc[]> {
  if (page && !page.ids.length) return [];
  // Buzilgan studentId filtrlashda yo‘qolib, egasi "boshlamagan" bo‘lib
  // qolmasin. Egani natija qatorida hujjat manzili bilan solishtiramiz.
  if (page && collectionId === "attempts") {
    const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
    const documents = page.ids.map(
      (uid) => `${root}/attempts/${testId}_${uid}`,
    );
    const response = await firestore(env, "batchGet", {
      ...scope,
      documents,
      mask: { fieldPaths: resultFields.attempts },
    });
    const rows = orderedDocuments(documents, await firestoreRows(response));
    if (!rows) throw new Error("Urinishlar to‘liq olinmadi.");
    return rows.flatMap((r) => r.found ?? []);
  }
  const match = testFilter(testId);
  const filters = page && [
    match,
    {
      fieldFilter: {
        field: { fieldPath: page.field },
        op: "IN",
        value: {
          arrayValue: {
            values: page.ids.map((stringValue) => ({ stringValue })),
          },
        },
      },
    },
    ...(page.releasedOnly
      ? [
          {
            fieldFilter: {
              field: { fieldPath: "releasedAtArchive" },
              op: "EQUAL",
              value: { booleanValue: true },
            },
          },
        ]
      : []),
  ];
  const response = await firestore(env, "runQuery", {
    ...scope,
    structuredQuery: {
      from: [{ collectionId }],
      select: {
        fields: resultFields[collectionId].map((fieldPath) => ({ fieldPath })),
      },
      where: filters ? { compositeFilter: { op: "AND", filters } } : match,
    },
  });
  if (page && response.status === 400) {
    const { error } = (await response.json()) as {
      error?: { status?: string; message?: string };
    };
    if (
      error?.status === "FAILED_PRECONDITION" &&
      /requires an index/i.test(error.message ?? "")
    ) {
      const all = await testDocuments(env, testId, collectionId, scope);
      const ids = new Set(page.ids);
      return all.filter(
        ({ fields }) =>
          ids.has(fields[page.field]?.stringValue ?? "") &&
          (!page.releasedOnly || fields.releasedAtArchive?.booleanValue),
      );
    }
  }
  const rows = await firestoreRows<{ document?: ResultDoc }>(response);
  return rows.flatMap(({ document }) => (document ? [document] : []));
}

// Arxivda joriy urinishi yo‘q o‘quvchi yoki eski yozuv bo‘lishi mumkin.
// Raqamlar va hujjatlar soni mos kelmasa to‘liq ro‘yxatga qaytamiz.
export async function numberedHistory(
  env: Env & ServiceEnv,
  test: ResultDoc,
  attempts: ResultDoc[],
  readTime: string,
) {
  const size = Number(test.fields.historyPageSize?.integerValue);
  if (!Number.isSafeInteger(size) || size <= 0) return false;
  let expected = 0;
  for (const doc of attempts) {
    const n = Number(doc.fields.attemptNumber?.integerValue);
    const hasPrevious = !!doc.fields.previousAttemptId?.stringValue;
    if (
      !isCurrentAttempt(doc, test) ||
      !Number.isSafeInteger(n) ||
      n < 1 ||
      (hasPrevious ? n <= 1 : n !== 1) ||
      (n === 1 && doc.fields.previousReleasedId)
    )
      return false;
    expected += n - 1;
  }
  if (!Number.isSafeInteger(expected)) return false;
  const response = await firestore(env, "runAggregationQuery", {
    readTime,
    structuredAggregationQuery: {
      structuredQuery: {
        from: [{ collectionId: "attemptHistory" }],
        where: testFilter(test.name.split("/").pop()!),
      },
      aggregations: [{ alias: "archives", count: {} }],
    },
  });
  if (!response.ok) return false;
  const rows = await firestoreRows<{
    result?: { aggregateFields?: GradeFields };
  }>(response);
  const totals = rows.filter((r) => r.result);
  return (
    totals.length === 1 &&
    totals[0].result?.aggregateFields?.archives?.integerValue ===
      String(expected)
  );
}

// Bir xil sondagi urinishlar almashishi yoki ball o'zgarishi ham tasdiqni eskirtiradi.
export async function reviewRevision(
  test: ResultDoc,
  attempts: ResultDoc[],
  action?: "openAnalysis",
) {
  const versions = attempts
    .map((a) => [a.name, a.updateTime])
    .sort(([a], [b]) => a.localeCompare(b));
  const data = JSON.stringify([
    ...(action ? [action] : []),
    test.name,
    test.updateTime,
    versions,
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(data),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

// Ko'rib chiqish va e'lon qilishda aynan bir xil shartlar ishlaydi.
export async function manualReview(
  test: ResultDoc,
  attempts: ResultDoc[],
  now = Date.now(),
  blockedReason?: string,
) {
  const fields = test.fields;
  const cancelled = fields.status.stringValue === "cancelled";
  let active = 0,
    ungraded = 0,
    graded = 0,
    pending = 0;
  for (const doc of attempts) {
    const attempt = currentGrade(fields, doc.fields);
    if (!isCurrentAttempt(doc, test)) ungraded++;
    else if (validGrade(fields, attempt)) {
      graded++;
      if (!cancelled && !resultReleased(fields, attempt)) pending++;
    } else if (attempt.status?.stringValue === "active") {
      if (cancelled) continue;
      if (answersClosed(fields, attempt, now)) ungraded++;
      else active++;
    } else ungraded++;
  }

  let reason: string | null = null;
  if (fields.status.stringValue !== "published")
    reason = "Test bekor qilingan.";
  else if (blockedReason) reason = blockedReason;
  else if (!(Date.parse(fields.closesAt?.timestampValue ?? "") <= now))
    reason = "Natijalarni testga kirish yopilgach e'lon qilish mumkin.";
  else if (active)
    reason = "Barcha boshlangan urinishlar yakunlanishini kuting.";
  else if (ungraded)
    reason = "Baholanmagan urinishlar bor. Natijalarni yangilang.";
  else if (!pending)
    reason = graded
      ? "Barcha joriy natijalar e'lon qilingan."
      : "E'lon qilish uchun natija yo'q.";

  return {
    active,
    ungraded,
    graded,
    pending,
    reason,
    revision: reason ? null : await reviewRevision(test, attempts),
  };
}

const conflict = (error: string) => Response.json({ error }, { status: 409 });
const stale =
  "Natijalar yoki test shartlari o'zgardi. Ro'yxatni yangilab, qayta tekshiring.";

export async function publishManualResults(
  request: Request,
  env: Env & ServiceEnv,
  test: ResultDoc,
  testId: string,
) {
  if (
    test.fields.status.stringValue !== "published" ||
    test.fields.results?.stringValue !== "manual"
  )
    return Response.json(
      {
        error:
          "Faqat faol testning qo'lda e'lon qilish rejimida ruxsat beriladi.",
      },
      { status: 400 },
    );

  const body = (await request.json().catch(() => null)) as {
    revision?: unknown;
  } | null;
  if (typeof body?.revision !== "string" || !body.revision)
    return conflict(stale);

  // So'rovga hali tushmagan yangi urinish ham tekshiruvni eskirtiradi.
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const jobName = regradePath(root, testId);
  const documents = [root + "/attemptChanges/" + testId, jobName];
  const gate = await firestore(env, "batchGet", {
    newTransaction: { readWrite: {} },
    documents,
    mask: { fieldPaths: ["status"] },
  });
  const rows = gate.ok
    ? ((await gate.json()) as { transaction?: string; found?: GradeDoc }[])
    : [];
  const transaction = rows[0]?.transaction;
  if (!transaction)
    return Response.json(
      { error: "Urinishlarni tekshirib bo'lmadi." },
      { status: 503 },
    );
  let committed = false;
  try {
    if (!orderedDocuments(documents, rows))
      return Response.json(
        { error: "Urinishlar to‘liq tekshirilmadi." },
        { status: 503 },
      );
    const block = regradeBlock(rows, jobName);
    if (block)
      return Response.json({ error: block.error }, { status: block.status });
    const keyReady = await groupKeyReady(env, testId, test.fields, {
      transaction,
    }).catch(() => null);
    if (keyReady === null)
      return Response.json(
        { error: "Javob kalitini tekshirib bo‘lmadi." },
        { status: 503 },
      );
    if (!keyReady) return conflict(stale);
    const docs = await testDocuments(env, testId, "attempts", { transaction });
    const review = await manualReview(test, docs);
    if (review.reason) return conflict(review.reason);
    if (review.revision !== body.revision) return conflict(stale);
    const saved = await firestore(env, "commit", {
      transaction,
      writes: testWrites(test, {}, { cause: "manual", count: review.pending }),
    });
    committed = saved.ok;
    if (!committed) {
      if (saved.status === 409 || saved.status === 400) return conflict(stale);
      return Response.json(
        { error: "E'lon qilishni tasdiqlab bo'lmadi. Natijalarni yangilang." },
        { status: 503 },
      );
    }
    return Response.json({ ok: true, published: review.pending });
  } finally {
    if (!committed) await firestore(env, "rollback", { transaction });
  }
}
