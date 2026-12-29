import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { firestore, firestoreRows } from "./groups";
import { isCurrentAttempt } from "./attemptId";
import { analysisModeOf } from "./analysisPolicy";
import { gradingKey, type GradingKey } from "./evaluation";
import {
  gradeRequirements,
  currentGrade,
  validGrade,
  type GradeDoc as Doc,
  type GradeFields as Fields,
} from "./grades";

type Database = Env & ServiceEnv;
type Snapshot = { transaction: string } | { readTime: string | undefined };
const int = (n: number) => ({ integerValue: String(n) });
const equals = (fieldPath: string, value: Fields[string]) => ({
  fieldFilter: { field: { fieldPath }, op: "EQUAL", value },
});
const from = [{ collectionId: "attempts" }];
class MissingIndex extends Error {}

// Yangi e’lon va tahlil uchun versiya bilan birga kalitning o‘zini ham
// nashr qilingan savollarga solishtiramiz. O‘quvchi javoblari yuklanmaydi.
export type GroupKeyReview = {
  ready: boolean;
  key?: Doc;
  content?: Doc;
  questions?: GradingKey;
};

export async function readGroupKey(
  env: Database,
  testId: string,
  test: Fields,
  snapshot: Snapshot,
): Promise<GroupKeyReview> {
  if (
    test.results?.stringValue !== "afterAll" &&
    test.results?.stringValue !== "manual" &&
    analysisModeOf(test) === "closed"
  )
    return { ready: true };
  if ("readTime" in snapshot && !snapshot.readTime) return { ready: false };
  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const key = `${root}/testKeys/${testId}`;
  const content = `${root}/testContent/${testId}`;
  const response = await firestore(env, "batchGet", {
    ...snapshot,
    documents: [key, content],
    mask: { fieldPaths: ["keyVersion", "gradeSet", "answers", "questions"] },
  });
  const rows = await firestoreRows<{ found?: Doc }>(response);
  const get = (name: string) =>
    rows.find((row) => row.found?.name === name)?.found;
  const keyDoc = get(key);
  const contentDoc = get(content);
  const questions = gradingKey(test, keyDoc?.fields, contentDoc?.fields);
  return { ready: !!questions, key: keyDoc, content: contentDoc, questions };
}

export async function groupKeyReady(...args: Parameters<typeof readGroupKey>) {
  return (await readGroupKey(...args)).ready;
}

// E’lon qilish va tarix uchun bir xil vaqtdagi urinishlarni tekshiramiz.
// Oxirgi paketning hali yozilmagan, lekin tekshirilgan baholari alohida
// hisoblanadi. Ular tranzaksiya o‘qigan paytda hali "active" holatida.
export async function allGradesReady(
  env: Database,
  testId: string,
  test: Fields,
  snapshot: Snapshot,
  finishing: ReadonlySet<string> = new Set(),
  include?: (sheet: Fields) => void,
) {
  const { total, version } = gradeRequirements(test);
  if (!Number.isSafeInteger(version) || version < 1 || total === 0)
    return false;
  // Tugatilayotgan urinishlar uchun kalit shu tranzaksiyada tekshirilgan.
  if (!finishing.size && !(await groupKeyReady(env, testId, test, snapshot)))
    return false;
  const matchTest = equals("testId", { stringValue: testId });
  const count = async (filters: unknown[]) => {
    const response = await firestore(env, "runAggregationQuery", {
      ...snapshot,
      structuredAggregationQuery: {
        structuredQuery: {
          from,
          where: filters.length
            ? {
                compositeFilter: {
                  op: "AND",
                  filters: [matchTest, ...filters],
                },
              }
            : matchTest,
        },
        aggregations: [{ alias: "sheets", count: {} }],
      },
    });
    if (!response.ok) {
      if (response.status === 400 && filters.length) {
        const failure = (await response.json()) as {
          error?: { status?: string; message?: string };
        };
        if (
          failure.error?.status === "FAILED_PRECONDITION" &&
          /requires an index/i.test(failure.error.message ?? "")
        )
          throw new MissingIndex();
      }
      throw new Error("Baholar soni tekshirilmadi.");
    }
    const rows = await firestoreRows<{
      result?: { aggregateFields?: Fields };
    }>(response);
    const results = rows.filter((row) => row.result);
    const value = results[0]?.result?.aggregateFields?.sheets?.integerValue;
    if (
      results.length !== 1 ||
      !value ||
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value))
    )
      throw new Error("Baholar soni aniq emas.");
    return Number(value);
  };

  // Ro‘yxatga kirmaganlar va ishlatilmagan ruxsatlar bu yerga tushmaydi.
  const size = await count([]);
  if (size === 0 || size < finishing.size) return false;
  const testDoc = { name: "tests/" + testId, fields: test };
  const fallback = () =>
    checkPages(
      env,
      matchTest,
      testDoc,
      snapshot,
      finishing,
      size,
      "grades",
      include,
    );
  if (total === undefined || total > 100) return fallback();
  try {
    const baseVersion = equals("keyVersion", int(version));
    const gradeSet = test.gradeSet?.stringValue;
    const activeSet =
      gradeSet && equals("stagedGrade.gradeSet", { stringValue: gradeSet });
    // Joriy va qayta hisoblangan baholar bir urinishni ikki marta sanamasin.
    if (activeSet && (await count([baseVersion, activeSet]))) return fallback();

    const submitted = equals("status", { stringValue: "submitted" });
    const common = [submitted, equals("total", int(total))];
    // Ballar 0 dan savollar sonigacha. IN qiymatlarini kichik bo‘laklarga
    // ajratamiz, hatto 6 shartli so‘rov ham 100 ta filtrdan oshmaydi.
    const span = 15;
    const validScores = async (fieldPath: string, filters: unknown[]) => {
      let sum = 0;
      for (let start = 0; start <= total; start += span) {
        const values = Array.from(
          { length: Math.min(span, total + 1 - start) },
          (_, i) => int(start + i),
        );
        sum += await count([
          ...common,
          ...filters,
          {
            fieldFilter: {
              field: { fieldPath },
              op: "IN",
              value: { arrayValue: { values } },
            },
          },
        ]);
      }
      return sum;
    };
    let graded = await validScores("score", [baseVersion]);
    if (activeSet)
      graded += await validScores("stagedGrade.score", [
        activeSet,
        equals("stagedGrade.keyVersion", int(version)),
      ]);
    if (graded + finishing.size === size) {
      // Sanash baholarni tekshiradi, lekin studentId va hujjat manzilini
      // solishtirmaydi. Tugatilayotgan urinishlarni gradeAttempt tekshirgan.
      if (!graded) return true;
      return checkPages(
        env,
        matchTest,
        testDoc,
        snapshot,
        finishing,
        size,
        "owners",
        include,
      );
    }
    // 1-versiya belgisi yo‘q eski urinishlarni boshqa xatolardan ajratamiz.
    if (
      version === 1 &&
      (await count([submitted, baseVersion])) + finishing.size < size
    )
      return fallback();
    return false;
  } catch (error) {
    // Murakkab indeks mavjud bo‘lmasa, o‘sha tranzaksiyada har bir
    // bahoni tekshiramiz. Boshqa uzilishlar uchun e’lon qilinmaydi.
    if (error instanceof MissingIndex) return fallback();
    throw error;
  }
}

// Odatda faqat urinish egasi va identifikatori kerak. Eski testlar yoki
// indeks yetishmaganda baholar ham shu sahifada tekshiriladi.
async function checkPages(
  env: Database,
  where: ReturnType<typeof equals>,
  test: Pick<Doc, "name" | "fields">,
  snapshot: Snapshot,
  finishing: ReadonlySet<string>,
  size: number,
  check: "owners" | "grades",
  include?: (sheet: Fields) => void,
) {
  const limit = 100;
  const fields = ["testId", "studentId", "teacherId", "attemptId", "startedAt"];
  if (include) fields.push("resultsRound", "gradedAt");
  if (check === "grades")
    fields.push("status", "score", "total", "keyVersion", "stagedGrade");
  const select = { fields: fields.map((fieldPath) => ({ fieldPath })) };
  let cursor: string | undefined;
  let seen = 0;
  while (seen < size) {
    const response = await firestore(env, "runQuery", {
      ...snapshot,
      structuredQuery: {
        from,
        where,
        select,
        orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
        ...(cursor && {
          startAt: { values: [{ referenceValue: cursor }], before: false },
        }),
        limit,
      },
    });
    const rows = await firestoreRows<{ document?: Doc }>(response);
    const docs = rows.flatMap((r) => (r.document ? [r.document] : []));
    if (docs.length !== Math.min(size - seen, limit))
      throw new Error("Baholar sahifasi to‘liq emas.");
    for (const doc of docs) {
      if (
        !doc.name ||
        (cursor && doc.name <= cursor) ||
        !isCurrentAttempt(doc, test)
      )
        return false;
      if (
        check === "grades" &&
        (finishing.has(doc.name)
          ? doc.fields.status?.stringValue !== "active"
          : !validGrade(test.fields, currentGrade(test.fields, doc.fields)))
      )
        return false;
      if (!finishing.has(doc.name)) include?.(doc.fields);
      cursor = doc.name;
    }
    seen += docs.length;
  }
  return seen === size;
}
