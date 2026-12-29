import type { Env } from "./auth";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import { attemptIdOf, belongsTo } from "./attemptId";
import {
  currentGrade,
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
  return {
    score: Number(fields.score.integerValue),
    keyVersion: versionOf(fields),
    ...(correction && {
      correction: {
        before: Number(correction.before.integerValue),
        after: Number(correction.after.integerValue),
        version: versionOf(correction),
      },
    }),
  };
}

function publicGrade(test: Fields, sheet: Fields) {
  const grade = currentGrade(test, sheet);
  if (!validGrade(test, grade)) return;
  return {
    attemptId: attemptIdOf(grade),
    total: Number(grade.total.integerValue),
    ...gradeDetails(grade),
  };
}

type Grade = NonNullable<ReturnType<typeof publicGrade>>;
type Scores = {
  finalResult: Grade | null;
  previousResult?: Grade;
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
    if (!winner || grade.score >= winner.score) winner = grade;
    if (latest) break;
    id = row.previousReleasedId?.stringValue;
  }
  return { finalResult: winner ?? null, previousResult };
}

async function releasedHistory(
  env: Env & ServiceEnv,
  root: string,
  test: Fields,
  attempt: Fields,
  justArchived?: Fields,
  readTime?: string,
) {
  const id = attempt.previousReleasedId?.stringValue;
  if (!id) return [];
  const latest = scorePolicyOf(test) === "latest";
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
    const [row] = (await response.json()) as { found?: Doc }[];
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
  if (!response.ok) throw new Error("Arxiv o‘qilmadi");
  const rows = (await response.json()) as { document?: Doc }[];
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
