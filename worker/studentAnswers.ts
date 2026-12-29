import { belongsTo, matchesAttempt, staleAttempt } from "./attemptId";
import { gradingKey, verifiedAnswers } from "./evaluation";
import type { ServiceEnv } from "./google";
import { firestore } from "./groups";
import type { Env } from "./auth";
import {
  currentGrade,
  type GradeFields as Fields,
  type GradeDoc as Doc,
} from "./grades";
const fail = (error: string, status = 400) =>
  Response.json({ error }, { status });

// Faqat urinishda saqlangan savol va variantlar tartibini ko‘rsatamiz.
export function reviewAnswers(
  content: Fields | undefined,
  key: Fields | undefined,
  attempt: Fields,
  test: Fields,
) {
  const questions = gradingKey(test, key, content);
  if (!questions) return null;
  const rows = verifiedAnswers(test, questions, attempt);
  if (!rows) return null;
  return rows.map(({ id, choices, chosen, question, state }) => ({
    id,
    text: question.text,
    chosen,
    correct: question.correct,
    options: choices.map((id) => ({ id, text: question.options.get(id)! })),
    state,
  }));
}

export async function studentAnswers(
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

  const root = `projects/${env.VITE_FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const paths = [
    `tests/${testId}`,
    `testContent/${testId}`,
    `testKeys/${testId}`,
    `attempts/${testId}_${studentId}`,
  ];
  const response = await firestore(env, "batchGet", {
    documents: paths.map((path) => `${root}/${path}`),
  });
  if (!response.ok) throw new Error("Firestore o'qilmadi");
  const rows = (await response.json()) as { found?: Doc }[];
  const docs = new Map(
    rows.flatMap(({ found }) =>
      found ? [[found.name, found.fields] as const] : [],
    ),
  );
  const [test, content, key, attempt] = paths.map((path) =>
    docs.get(`${root}/${path}`),
  );

  if (
    test?.teacherId.stringValue !== teacherId ||
    !attempt ||
    !belongsTo(attempt, testId, studentId, teacherId) ||
    !content ||
    !key
  ) {
    return fail("Urinish topilmadi", 404);
  }
  if (!matchesAttempt(request, attempt)) return staleAttempt();
  if (attempt.status.stringValue !== "submitted")
    return fail("Urinish hali yakunlanmagan");

  const grade = currentGrade(test, attempt);
  const answers = reviewAnswers(content, key, grade, test);
  return answers
    ? Response.json(answers)
    : fail("Baho va javoblar mosligini tekshirib bo‘lmadi.", 409);
}
