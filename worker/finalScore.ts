import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { firestore, orderedDocuments, firestoreRows } from "./groups";
import { attemptIdOf, belongsTo } from "./attemptId";
import {
  attemptNumberOf,
  currentGrade,
  integer,
  validGrade,
  historyGradeFields,
  scorePolicyOf,
  versionOf,
  type GradeFields as Fields,
  type GradeDoc as Doc,
} from "./grades";

export function gradeDetails(fields: Fields) {
  // Eski tuzatishlarda o‘qituvchining ichki izohi ham saqlangan bo‘lishi mumkin.
  const correction = fields.correction?.mapValue?.fields;
  const before = integer(correction?.before);
  const after = integer(correction?.after);
  const version = integer(correction?.keyVersion);
  const score = Number(fields.score.integerValue);
  const keyVersion = versionOf(fields);
  return {
    score,
    keyVersion,
    ...(Number.isSafeInteger(version) &&
      version > 0 &&
      version <= keyVersion &&
      Number.isSafeInteger(before) &&
      before >= 0 &&
      before <= Number(fields.total.integerValue) &&
      after === score &&
      before !== after && { correction: { before, after, version } }),
  };
}

function publicGrade(test: Fields, sheet: Fields) {
  const grade = currentGrade(test, sheet);
  if (!validGrade(test, grade)) return;
  return {
    attemptId: attemptIdOf(grade),
    attemptNumber: attemptNumberOf(grade),
    total: Number(grade.total.integerValue),
    ...gradeDetails(grade),
  };
}

type Grade = NonNullable<ReturnType<typeof publicGrade>>;
export type Scores = {
  finalResult: Grade | null;
  previousResult?: Grade;
  adjustedResult?: Grade;
  finalUnavailable?: boolean;
};
const unavailable: Scores = { finalResult: null, finalUnavailable: true };

// Joriy urinishdan boshlab faqat e'lon qilingan urinishlar bo'ylab orqaga yuramiz.
// Teng ballarda oldinroq topshirilgan urinish tanlanadi, hatto vaqtlar bir xil bo'lsa ham.
export function finalScores(
  test: Fields,
  attempt: Fields,
  released: boolean,
  history: Fields[],
): Scores {
  const latest = scorePolicyOf(test) === "latest";
  let winner = released ? publicGrade(test, attempt) : undefined;
  if (released && !winner) return unavailable;
  if (latest && winner) return { finalResult: winner };

  const archived = new Map(
    history.map((row) => [row.attemptId?.stringValue, row]),
  );
  let id = attempt.previousReleasedId?.stringValue;
  let previousResult: Grade | undefined;
  let adjusted: Grade | undefined;
  while (id) {
    const row = archived.get(id);
    if (
      !row?.releasedAtArchive?.booleanValue ||
      !belongsTo(
        row,
        attempt.testId.stringValue!,
        attempt.studentId.stringValue!,
        test.teacherId?.stringValue,
      )
    )
      return { ...unavailable, previousResult };
    archived.delete(id);
    const grade = publicGrade(test, row);
    if (!grade || (winner && grade.total !== winner.total))
      return { ...unavailable, previousResult };
    if (!released && !previousResult) previousResult = grade;
    // Eski yuqori ball pasayganda yangi g‘olibda tuzatish bo‘lmasligi
    // mumkin. Faqat ochiq arxivdan, mavjud o‘qishlar davomida tanlaymiz.
    if (
      !latest &&
      grade.correction &&
      grade.correction.before > grade.score &&
      grade.correction.before >= (adjusted?.correction?.before ?? 0)
    )
      adjusted = grade;
    if (!winner || grade.score >= winner.score) winner = grade;
    if (latest) break;
    id = row.previousReleasedId?.stringValue;
  }
  return {
    finalResult: winner ?? null,
    previousResult,
    ...(adjusted?.correction &&
      winner &&
      adjusted.attemptId !== winner.attemptId &&
      adjusted.correction.before >= winner.score && {
        adjustedResult: adjusted,
      }),
  };
}

export async function releasedHistory(
  env: Env & ServiceEnv,
  root: string,
  test: Fields,
  attempt: Fields,
  justArchived?: Fields,
  readTime?: string,
  all = false,
) {
  const id = attempt.previousReleasedId?.stringValue;
  if (!id) return [];
  const latest = !all && scorePolicyOf(test) === "latest";
  if (
    justArchived &&
    attemptIdOf(justArchived) === id &&
    (latest || !justArchived.previousReleasedId)
  ) {
    // Bu havola hozirgina muvaffaqiyatli yakunlangan tranzaksiyada yaratildi.
    return [
      {
        ...justArchived,
        attemptId: { stringValue: id },
        releasedAtArchive: { booleanValue: true },
      },
    ];
  }
  if (latest) {
    const response = await firestore(env, "batchGet", {
      documents: [root + "/attemptHistory/" + id],
      readTime,
      mask: { fieldPaths: historyGradeFields },
    });
    if (!response.ok) throw new Error("Arxiv o‘qilmadi");
    const row = orderedDocuments(
      [root + "/attemptHistory/" + id],
      await firestoreRows(response),
    )?.[0];
    if (!row) throw new Error("Arxiv to‘liq olinmadi.");
    return row.found ? [row.found.fields] : [];
  }
  const filter = (fieldPath: string, value: Fields[string]) => ({
    fieldFilter: { field: { fieldPath }, op: "EQUAL", value },
  });
  const response = await firestore(env, "runQuery", {
    readTime,
    structuredQuery: {
      from: [{ collectionId: "attemptHistory" }],
      select: {
        fields: historyGradeFields.map((fieldPath) => ({ fieldPath })),
      },
      where: {
        compositeFilter: {
          op: "AND",
          filters: [
            filter("testId", attempt.testId),
            filter("studentId", attempt.studentId),
            filter("releasedAtArchive", { booleanValue: true }),
          ],
        },
      },
    },
  });
  const rows = await firestoreRows<{ document?: Doc }>(response);
  return rows.flatMap((row) => (row.document ? [row.document.fields] : []));
}

export async function studentScores(
  env: Env & ServiceEnv,
  root: string,
  test: Fields,
  attempt: Fields,
  released: boolean,
  justArchived?: Fields,
  readTime?: string,
) {
  let history: Fields[] = [];
  if (
    attempt.previousReleasedId &&
    !(released && scorePolicyOf(test) === "latest")
  ) {
    try {
      history = await releasedHistory(
        env,
        root,
        test,
        attempt,
        justArchived,
        readTime,
      );
    } catch {
      // Arxiv vaqtincha ishlamasa, joriy ballni eng yuqori deb ko‘rsatmaymiz.
      return unavailable;
    }
  }
  return finalScores(test, attempt, released, history);
}
