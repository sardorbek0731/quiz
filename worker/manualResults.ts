import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import { nextResultsRound, resultReleased } from "./resultRelease";
import { answersClosed } from "./timing";
import {
  currentGrade,
  historyGradeFields,
  versionOf,
  type GradeDoc,
  type GradeFields,
} from "./grades";

export type ResultFields = GradeFields;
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
    "attemptId",
    "testId",
    "studentId",
    "startedAt",
    "status",
    "timingMode",
    "deadline",
    "extraUntil",
    "score",
    "stagedGrade",
    "keyVersion",
    "total",
    "resultsRound",
    "previousReleasedId",
    "correction",
  ],
  attemptHistory: historyGradeFields,
  permissions: permissionFields,
  permissionHistory: permissionFields,
  attemptFlags: ["studentId", "startedAt", "attemptId", "leaves"],
};

export async function testDocuments(
  env: Env & ServiceEnv,
  testId: string,
  collectionId: keyof typeof resultFields,
  transaction?: string,
) {
  const response = await firestore(env, "runQuery", {
    transaction,
    structuredQuery: {
      from: [{ collectionId }],
      select: {
        fields: resultFields[collectionId].map((fieldPath) => ({ fieldPath })),
      },
      where: {
        fieldFilter: {
          field: { fieldPath: "testId" },
          op: "EQUAL",
          value: { stringValue: testId },
        },
      },
    },
  });
  if (!response.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await response.json()) as { document?: ResultDoc }[];
  return rows.flatMap(({ document }) => (document ? [document] : []));
}

export function hasGrade(fields: ResultFields) {
  const score = Number(fields.score?.integerValue);
  const total = Number(fields.total?.integerValue);
  return (
    fields.status?.stringValue === "submitted" &&
    Number.isInteger(score) &&
    Number.isInteger(total) &&
    total > 0 &&
    score >= 0 &&
    score <= total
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
export async function manualReview(test: ResultDoc, attempts: ResultDoc[]) {
  const fields = test.fields;
  const now = Date.now();
  let active = 0,
    ungraded = 0,
    graded = 0,
    pending = 0;
  for (const doc of attempts) {
    const attempt = currentGrade(fields, doc.fields);
    if (hasGrade(attempt) && versionOf(attempt) === versionOf(fields)) {
      graded++;
      if (!resultReleased(fields, attempt)) pending++;
    } else if (
      attempt.status?.stringValue === "active" &&
      !answersClosed(fields, attempt, now)
    ) {
      active++;
    } else ungraded++;
  }

  let reason: string | null = null;
  if (fields.status.stringValue !== "published")
    reason = "Test bekor qilingan.";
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
  const gate = await firestore(env, "batchGet", {
    newTransaction: { readWrite: {} },
    documents: [`${root}/attemptChanges/${testId}`],
  });
  const rows = gate.ok
    ? ((await gate.json()) as { transaction?: string }[])
    : [];
  const transaction = rows[0]?.transaction;
  if (!transaction)
    return Response.json(
      { error: "Urinishlarni tekshirib bo'lmadi." },
      { status: 503 },
    );
  let committed = false;
  try {
    const docs = await testDocuments(env, testId, "attempts", transaction);
    const review = await manualReview(test, docs);
    if (review.reason) return conflict(review.reason);
    if (review.revision !== body.revision) return conflict(stale);
    const saved = await firestore(env, "commit", {
      transaction,
      writes: [
        {
          update: {
            name: test.name,
            fields: { resultsRound: nextResultsRound(test.fields) },
          },
          updateMask: { fieldPaths: ["resultsRound"] },
          currentDocument: { updateTime: test.updateTime },
        },
      ],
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
